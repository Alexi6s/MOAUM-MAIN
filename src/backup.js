// Backup engine: real AES-256-GCM encrypted archives with SHA-256 verification, off-site replication,
// retention, restore and a policy scheduler. Only real source data can create backup jobs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform, Writable, PassThrough } from 'node:stream';
import { uid, nowIso, formatBytes, HttpError, conflict } from './util.js';
import { log } from './log.js';

const scrypt = promisify(crypto.scrypt);
const MAGIC = Buffer.from('CRB1');
const HEADER_LEN = 32; // magic(4) + salt(16) + iv(12)
const TAG_LEN = 16;
export const SCHOOL_BACKUP_SETS = ['students','parents','parentStudentLinks','staff','staffInvitations','faculties','departments','courses','enrolments','enrolmentHistory','attendance','results','examSchedules','applications','schoolIds','issuedSchoolIds','invoices','payments','paymentReconciliations','notices','schoolEvents','messages','supportTickets','libraryItems','libraryLoans','hostelApplications','hostelAssignments','courseWaitlists','emailOutbox','profileChangeRequests','schoolSettings'];


export async function measureRepositoryBytes(root) {
  let usedBytes = 0; let fileCount = 0;
  async function walk(dir) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) {
        try { const stat = await fsp.lstat(full); if (stat.isFile()) { usedBytes += stat.size; fileCount++; } } catch { /* file removed during measurement */ }
      }
    }
  }
  await walk(root);
  return { usedBytes, fileCount };
}

export function createBackupService({ store, config, alerting, audit, notifier, snapshotProvider = null }) {
  const inflight = new Set();
  const runningAssets = new Set();
  let schedulerTimer = null;
  let repoCache = null;
  let passphrase = null;
  let keySource = 'env';

  // ---------------------------------------------------------------- key management
  function getPassphrase() {
    if (passphrase) return passphrase;
    if (config.backupKey) { passphrase = config.backupKey; keySource = 'env'; return passphrase; }
    const keyFile = path.join(config.dataDir, '.backup.key');
    try { passphrase = fs.readFileSync(keyFile, 'utf8').trim(); keySource = 'file'; if (passphrase) return passphrase; } catch { /* generate */ }
    passphrase = crypto.randomBytes(32).toString('base64');
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(keyFile, passphrase, { mode: 0o600 });
    keySource = 'file';
    log.warn(`Generated a backup encryption key at ${keyFile}. Store a copy somewhere safe: backups cannot be restored without it (or set BACKUP_ENCRYPTION_KEY).`);
    return passphrase;
  }
  const keyInfo = () => ({
    source: (getPassphrase(), keySource),
    fingerprint: crypto.createHash('sha256').update(getPassphrase()).digest('hex').slice(0, 12),
    algorithm: 'AES-256-GCM (scrypt-derived key per file)',
  });

  // ---------------------------------------------------------------- crypto primitives
  async function encryptToFile(input, outPath) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const key = await scrypt(getPassphrase(), salt, 32);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const hash = crypto.createHash('sha256');
    let plainBytes = 0;
    const tap = new Transform({ transform(chunk, _e, cb) { hash.update(chunk); plainBytes += chunk.length; cb(null, chunk); } });
    const tail = new Transform({ transform(c, _e, cb) { cb(null, c); }, flush(cb) { this.push(cipher.getAuthTag()); cb(); } });
    tail.push(Buffer.concat([MAGIC, salt, iv]));
    await fsp.mkdir(path.dirname(outPath), { recursive: true });
    const tmp = `${outPath}.partial`;
    try {
      await pipeline(input, tap, cipher, tail, fs.createWriteStream(tmp, { mode: 0o600 }));
      await fsp.rename(tmp, outPath);
    } catch (err) { await fsp.rm(tmp, { force: true }); throw err; }
    const { size } = await fsp.stat(outPath);
    try { await fsp.chmod(outPath, 0o400); } catch { /* best effort write protection */ }
    return { sha256: hash.digest('hex'), plainBytes, size };
  }

  /** Builds [fileStream, decipher] for a backup file. Plaintext = gzip bytes originally written. */
  async function openDecrypt(file) {
    const fh = await fsp.open(file, 'r');
    try {
      const st = await fh.stat();
      if (st.size < HEADER_LEN + TAG_LEN + 1) throw new Error('Backup file is truncated');
      const header = Buffer.alloc(HEADER_LEN);
      await fh.read(header, 0, HEADER_LEN, 0);
      const tag = Buffer.alloc(TAG_LEN);
      await fh.read(tag, 0, TAG_LEN, st.size - TAG_LEN);
      if (!header.subarray(0, 4).equals(MAGIC)) throw new Error('Not a CampusResilience backup file');
      const key = await scrypt(getPassphrase(), header.subarray(4, 20), 32);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.subarray(20, 32));
      decipher.setAuthTag(tag);
      return [fs.createReadStream(file, { start: HEADER_LEN, end: st.size - TAG_LEN - 1 }), decipher];
    } finally { await fh.close(); }
  }

  const hashSink = (hash) => new Writable({ write(c, _e, cb) { hash.update(c); cb(); } });
  const friendly = (err) => (/authenticate|Unsupported state|bad decrypt/i.test(err.message) ? 'Authentication failed: file is corrupted/tampered or the encryption key is wrong' : err.message);

  async function verifyFile(file, expectedSha) {
    try {
      const [rs, dec] = await openDecrypt(file);
      const hash = crypto.createHash('sha256');
      await pipeline(rs, dec, hashSink(hash));
      const got = hash.digest('hex');
      const want = String(expectedSha || '').replace(/^sha256:/, '');
      if (want && got !== want) return { ok: false, reason: 'Checksum mismatch after decryption' };
      return { ok: true, sha256: got };
    } catch (err) { return { ok: false, reason: friendly(err) }; }
  }

  // ---------------------------------------------------------------- sources
  function tarCreate(dir) {
    const child = spawn('tar', ['-czf', '-', '-C', dir, '.'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { if (stderr.length < 2000) stderr += d.toString(); });
    const done = new Promise((resolve, reject) => {
      child.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'The "tar" command is not available on this host' : e.message)));
      child.on('close', (code) => (code === 0 || code === 1 ? resolve() : reject(new Error(`tar exited with code ${code}: ${stderr.trim()}`))));
    });
    done.catch(() => {});
    return { stream: child.stdout, done };
  }

  async function restoreStream(file, expectedSha, sinks) {
    const [rs, dec] = await openDecrypt(file);
    const hash = crypto.createHash('sha256');
    const tap = new Transform({ transform(c, _e, cb) { hash.update(c); cb(null, c); } });
    await pipeline(rs, dec, tap, ...sinks);
    const got = hash.digest('hex');
    if (expectedSha && got !== String(expectedSha).replace(/^sha256:/, '')) throw new Error('Checksum mismatch after decryption');
  }

  // ---------------------------------------------------------------- repositories
  const repoDefs = () => [
    { id: 'repo-primary', role: 'PRIMARY', name: 'Primary Backup Repository', type: 'Encrypted directory (AES-256-GCM)', dir: config.backupDir },
    { id: 'repo-offsite', role: 'OFFSITE', name: config.offsiteIsDefault ? 'Off-site Mirror (same host - set OFFSITE_BACKUP_DIR)' : 'Off-site Mirror Repository', type: 'Encrypted directory (AES-256-GCM)', dir: config.offsiteDir },
  ];
  const repoDir = (id) => repoDefs().find((r) => r.id === id)?.dir;

  async function inspectRepo(def) {
    const jobs = store.data.backupJobs.filter((j) => (j.files || []).some((f) => f.repoId === def.id));
    const used = jobs.reduce((n, j) => n + j.files.filter((f) => f.repoId === def.id).reduce((m, f) => m + f.bytes, 0), 0);
    const out = {
      id: def.id, name: def.name, type: def.type, role: def.role, mode: 'REAL', path: def.dir,
      backupBytes: used, backupCount: jobs.length, immutable: false, writeProtectedFiles: true, lastAudit: null, warnings: [],
    };
    const verified = store.data.backupJobs.filter((j) => j.lastVerifiedAt && j.mode === 'REAL' && (j.files || []).some((f) => f.repoId === def.id)).map((j) => j.lastVerifiedAt).sort().pop();
    out.lastAudit = verified || null;
    try {
      await fsp.mkdir(def.dir, { recursive: true });
      const inventory = await measureRepositoryBytes(def.dir);
      out.backupBytes = inventory.usedBytes; out.fileCount = inventory.fileCount;
      const probe = path.join(def.dir, `.write-test-${process.pid}`);
      await fsp.writeFile(probe, 'ok'); await fsp.rm(probe, { force: true });
      const s = await fsp.statfs(def.dir);
      const total = s.blocks * s.bsize; const free = s.bavail * s.bsize;
      out.totalBytes = total; out.freeBytes = free; out.utilizationPercent = total ? Math.round((1 - free / total) * 1000) / 10 : 0;
      out.dev = (await fsp.stat(def.dir)).dev;
      out.status = out.utilizationPercent >= 95 ? 'DEGRADED' : 'HEALTHY';
      if (out.utilizationPercent >= 90) out.warnings.push(`Volume is ${out.utilizationPercent}% full`);
    } catch (err) {
      out.status = 'ERROR'; out.totalBytes = null; out.freeBytes = null; out.utilizationPercent = null; out.dev = null;
      out.warnings.push(`Repository not writable: ${err.code || err.message}`);
    }
    return out;
  }

  async function repositories({ includePath = false } = {}) {
    if (!repoCache || Date.now() - repoCache.at > 20000) {
      const real = await Promise.all(repoDefs().map(inspectRepo));
      const prim = real.find((r) => r.role === 'PRIMARY'); const off = real.find((r) => r.role === 'OFFSITE');
      if (prim?.dev != null && prim.dev === off?.dev) off.warnings.push('Same filesystem as the primary repository: this is not a true off-site copy.');
      repoCache = { at: Date.now(), list: real };
    }
    return repoCache.list.map(({ path: p, dev, ...r }) => ({ ...r, ...(includePath && p ? { path: p } : {}) }));
  }

  async function threeTwoOne() {
    const real = (await repositories()).filter((r) => r.mode === 'REAL');
    const healthy = real.filter((r) => r.status !== 'ERROR');
    const devs = new Set(repoCache.list.filter((r) => r.mode === 'REAL' && r.status !== 'ERROR').map((r) => r.dev));
    const prim = repoCache.list.find((r) => r.role === 'PRIMARY'); const off = repoCache.list.find((r) => r.role === 'OFFSITE');
    const offsiteCopy = !!(off && off.status !== 'ERROR' && prim && off.dev !== prim.dev && !config.offsiteIsDefault);
    const hints = [];
    if (devs.size < 2) hints.push('Primary and off-site repositories share one volume. Mount a second disk/NAS and set OFFSITE_BACKUP_DIR.');
    return { copies: 1 + (healthy.length > 1 ? healthy.length - 1 : 0), distinctMedia: devs.size, offsiteCopy, compliant: healthy.length >= 2 && devs.size >= 2 && offsiteCopy, hints };
  }

  // ---------------------------------------------------------------- policies / RPO
  const policies = () => store.data.backupPolicies;
  const jobs = () => store.data.backupJobs;
  const find = (id) => jobs().find((j) => j.id === id);

  function policyFor(asset) {
    if (asset.backupPolicyId) { const p = policies().find((x) => x.id === asset.backupPolicyId); if (p) return p; }
    return policies().find((p) => p.status === 'ACTIVE' && (p.targetTypes || []).includes(asset.type)) || null;
  }

  function lastSuccess(assetId) {
    return jobs().filter((j) => j.assetId === assetId && j.status === 'SUCCESS' && j.completedTime).sort((a, b) => b.completedTime.localeCompare(a.completedTime))[0] || null;
  }

  function rpoState(asset) {
    if (!asset.backupEnabled || !asset.backup || asset.backup.mode === 'NONE') return { status: 'NA', reason: 'Backups disabled' };
    if (!asset.rpoMinutes) return { status: 'NA', reason: 'No RPO defined' };
    const last = lastSuccess(asset.id);
    if (!last) {
      const young = asset.createdAt && Date.now() - Date.parse(asset.createdAt) < asset.rpoMinutes * 60000;
      return young ? { status: 'PENDING', ageMinutes: null, lastSuccess: null } : { status: 'VIOLATED', ageMinutes: null, lastSuccess: null };
    }
    const age = (Date.now() - Date.parse(last.completedTime)) / 60000;
    return { status: age <= asset.rpoMinutes ? 'COMPLIANT' : 'VIOLATED', ageMinutes: Math.round(age * 10) / 10, lastSuccess: last.completedTime, jobId: last.id };
  }

  function summary() {
    const since = Date.now() - 30 * 86400e3;
    const recent = jobs().filter((j) => j.status !== 'RUNNING' && Date.parse(j.startTime) >= since);
    const ok = recent.filter((j) => j.status === 'SUCCESS').length;
    const assets = store.data.assets.filter((a) => a.backupEnabled && a.backup?.mode !== 'NONE').map((a) => ({
      assetId: a.id, assetName: a.name, criticality: a.criticality, rpoMinutes: a.rpoMinutes ?? null, mode: a.backup?.mode, ...rpoState(a),
    }));
    const measurable = assets.filter((a) => ['COMPLIANT', 'VIOLATED'].includes(a.status));
    const compliant = measurable.filter((a) => a.status === 'COMPLIANT').length;
    return {
      successRate: recent.length ? Math.round((ok / recent.length) * 1000) / 10 : null,
      jobsLast30d: recent.length, failedLast30d: recent.length - ok,
      rpo: { compliant, measurable: measurable.length, percent: measurable.length ? Math.round((compliant / measurable.length) * 1000) / 10 : null, assets },
      running: jobs().filter((j) => j.status === 'RUNNING').length,
      encryption: keyInfo(),
    };
  }

  // ---------------------------------------------------------------- path safety
  const isInside = (parent, child) => { const rel = path.relative(parent, child); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

  async function assertBackupPathAllowed(p) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('must be an absolute directory path');
    let real;
    try { real = await fsp.realpath(p); const st = await fsp.stat(real); if (!st.isDirectory()) throw new Error('not a directory'); } catch { throw new Error('directory does not exist or is not readable by the server'); }
    if (isInside(real, config.backupDir) || isInside(real, config.offsiteDir) || isInside(config.backupDir, real) || isInside(config.offsiteDir, real)) throw new Error('must not overlap the backup repositories');
    if (config.backupAllowedRoots.length && !config.backupAllowedRoots.some((r) => isInside(r, real))) throw new Error(`must be inside one of: ${config.backupAllowedRoots.join(', ')}`);
    return real;
  }

  // ---------------------------------------------------------------- jobs
  const jobView = (j) => ({ ...j, sizeFormatted: formatBytes(j.sizeBytes ?? 0) });

  async function executeReal(job, asset, policy) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const rel = path.join(asset.id, `${stamp}_${job.id}.crb`);
    let src; let tarDone = null;
    if (asset.backup.mode === 'PLATFORM') {
      // Keep the primary portal archive close to the source JSON's real size; the offsite
      // replica is then independently recompressed at level 9 for space efficiency.
      const gz = zlib.createGzip({ level: zlib.constants.Z_NO_COMPRESSION });
      let snapshot;
      const monitoringSnapshot = typeof snapshotProvider === 'function' ? await snapshotProvider() : null;
      if (job.recordSets?.length) {
        const payload = { format: 'MOAUM-SCHOOL-BACKUP-1', createdAt: job.startTime, selectedRecordSets: job.recordSets, records: Object.fromEntries(job.recordSets.map((k) => [k, store.data[k] ?? (k === 'schoolSettings' ? {} : [])])), __moaumMonitoring: { format: 'MOAUM-MONITORING-SNAPSHOT-1', capturedAt: nowIso(), ...(monitoringSnapshot || {}) } };
        job.includesMonitoringSnapshot = true;
        job.monitoringSnapshotAt = payload.__moaumMonitoring.capturedAt;
        snapshot = JSON.stringify(payload);
      } else {
        const platformSnapshot = JSON.parse(store.snapshot());
        platformSnapshot.__moaumMonitoring = { format: 'MOAUM-MONITORING-SNAPSHOT-1', capturedAt: nowIso(), ...(monitoringSnapshot || {}) };
        job.includesMonitoringSnapshot = true;
        job.monitoringSnapshotAt = platformSnapshot.__moaumMonitoring.capturedAt;
        snapshot = JSON.stringify(platformSnapshot);
      }
      Readable.from([Buffer.from(snapshot)]).pipe(gz);
      src = gz;
    } else {
      const real = await assertBackupPathAllowed(asset.backup.path);
      const t = tarCreate(real); src = t.stream; tarDone = t.done;
    }
    const primaryFile = path.join(config.backupDir, rel);
    let res;
    try { res = await encryptToFile(src, primaryFile); if (tarDone) await tarDone; } catch (err) { await fsp.rm(primaryFile, { force: true }).catch(() => {}); throw err; }
    job.sizeBytes = res.size; job.plainBytes = res.plainBytes; job.checksum = `sha256:${res.sha256}`;
    job.files = [{ repoId: 'repo-primary', path: rel, bytes: res.size }];
    job.repository = repoDefs()[0].name;
    const v = await verifyFile(primaryFile, res.sha256);
    job.verificationStatus = v.ok ? 'VERIFIED' : 'FAILED';
    job.lastVerifiedAt = nowIso();
    if (!v.ok) throw new Error(`Post-backup verification failed: ${v.reason}`);
    job.offsiteStatus = 'SKIPPED';
    if (policy?.offsiteReplication !== false) {
      const offFile = path.join(config.offsiteDir, rel);
      try {
        await fsp.mkdir(path.dirname(offFile), { recursive: true });
        // Replicate independently through gzip before encryption. This preserves confidentiality
        // and integrity while avoiding a second byte-for-byte copy of a potentially less compact archive.
        const [primaryStream, primaryDecipher] = await openDecrypt(primaryFile);
        const recompressed = new PassThrough();
        const repack = pipeline(primaryStream, primaryDecipher, zlib.createGunzip(), zlib.createGzip({ level: zlib.constants.Z_BEST_COMPRESSION }), recompressed);
        const offResPromise = encryptToFile(recompressed, offFile);
        const [offRes] = await Promise.all([offResPromise, repack]);
        try { await fsp.chmod(offFile, 0o400); } catch { /* ignore */ }
        const ov = await verifyFile(offFile, offRes.sha256);
        if (!ov.ok) throw new Error(ov.reason);
        job.offsiteBytes = offRes.size;
        job.files.push({ repoId: 'repo-offsite', path: rel, bytes: offRes.size, checksum: `sha256:${offRes.sha256}` });
        job.repository = `${repoDefs()[0].name} + ${repoDefs()[1].name}`;
        job.offsiteStatus = 'REPLICATED';
      } catch (err) {
        job.offsiteStatus = 'FAILED';
        (job.warnings ||= []).push(`Off-site replication failed: ${err.message}`);
        await fsp.chmod(offFile, 0o600).catch(() => {});
        await fsp.rm(offFile, { force: true }).catch(() => {});
      }
    }
  }


  /** Creates a RUNNING job and executes it in the background. */
  function startBackup(asset, { trigger = 'MANUAL', by = 'system', recordSets = null } = {}) {
    if (!asset.backupEnabled || !asset.backup || asset.backup.mode === 'NONE') throw new HttpError(409, 'BACKUP_DISABLED', 'Backups are not enabled for this asset');
    if (!['PLATFORM', 'PATH'].includes(asset.backup.mode)) throw new HttpError(409, 'BACKUP_SOURCE_UNSUPPORTED', 'Only configured real platform or directory sources can be backed up.');
    if (runningAssets.has(asset.id)) throw conflict('A backup for this asset is already running');
    const policy = policyFor(asset);
    if (!['PLATFORM', 'PATH'].includes(asset.backup.mode)) throw new HttpError(409, 'BACKUP_SOURCE_UNSUPPORTED', 'Configure a real platform or directory backup source before starting a backup');
    const job = {
      id: uid('job'), assetId: asset.id, assetName: asset.name, policyId: policy?.id ?? null,
      policyName: policy?.name ?? 'Ad-hoc (no policy)', backupType: asset.type, trigger, triggeredBy: by,
      mode: 'REAL', source: asset.backup.mode, status: 'RUNNING', startTime: nowIso(), completedTime: null,
      sizeBytes: 0, checksum: null, verificationStatus: 'PENDING', repository: '-', files: [], offsiteStatus: 'PENDING',
      snapshotScope: asset.backup.mode === 'PLATFORM' ? (recordSets?.length ? 'SELECTED_RECORD_SETS' : 'FULL_PLATFORM') : 'SOURCE_PATH',
      ...(recordSets?.length ? { recordSets: [...new Set(recordSets)] } : {}),
    };
    jobs().unshift(job);
    runningAssets.add(asset.id);
    store.save();
    const p = (async () => {
      try {
        await executeReal(job, asset, policy);
        job.status = 'SUCCESS';
      } catch (err) {
        job.status = 'FAILED';
        job.error = friendly(err);
        job.verificationStatus = job.verificationStatus === 'VERIFIED' ? 'VERIFIED' : 'FAILED';
        audit.record({ user: 'system', role: 'SYSTEM', action: 'BACKUP_FAILED', resource: `Job ${job.id} (${asset.name})`, result: 'FAILURE', details: job.error });
        notifier.notify(`❌ Backup failed for ${asset.name}: ${job.error}`, { event: 'backup.failed', job: jobView(job) });
      } finally {
        job.completedTime = nowIso();
        runningAssets.delete(asset.id);
        repoCache = null;
        store.save();
      }
      if (job.status === 'SUCCESS') await applyRetention().catch((e) => log.error('retention failed', e));
      alerting.evaluateBackup(asset, rpoState(asset));
    })();
    inflight.add(p);
    p.finally(() => inflight.delete(p));
    return job;
  }

  async function deleteFiles(job) {
    for (const f of job.files || []) {
      const dir = repoDir(f.repoId);
      if (!dir) continue;
      const full = path.join(dir, f.path);
      if (!isInside(dir, full)) continue;
      try { await fsp.chmod(full, 0o600); } catch { /* ignore */ }
      await fsp.rm(full, { force: true }).catch(() => {});
    }
  }

  async function applyRetention() {
    const now = Date.now();
    const latestOk = new Map();
    for (const j of jobs()) {
      if (j.status !== 'SUCCESS' || j.expired) continue;
      const cur = latestOk.get(j.assetId);
      if (!cur || j.completedTime > cur.completedTime) latestOk.set(j.assetId, j);
    }
    let purged = 0;
    for (const j of jobs()) {
      if (j.mode !== 'REAL' || j.expired || j.status === 'RUNNING' || !j.files?.length) continue;
      const pol = policies().find((p) => p.id === j.policyId);
      const days = pol?.retentionDays ?? store.data.settings.retentionDaysDefault;
      if (now - Date.parse(j.completedTime || j.startTime) > days * 86400e3 && latestOk.get(j.assetId) !== j) {
        await deleteFiles(j); j.expired = true; j.files = []; purged++;
      }
    }
    while (jobs().length > 1000) { const old = jobs().pop(); await deleteFiles(old); }
    if (purged) { log.info(`Retention purged ${purged} backup file set(s)`); store.save(); repoCache = null; }
    return purged;
  }

  async function verifyJob(job) {
    if (job.status !== 'SUCCESS') throw conflict('Only successful backups can be verified');
    if (job.expired) throw conflict('This backup has expired and its files were purged by retention');
    const results = [];
    for (const f of job.files) {
      const dir = repoDir(f.repoId);
      const r = dir ? await verifyFile(path.join(dir, f.path), f.checksum || job.checksum) : { ok: false, reason: 'Unknown repository' };
      results.push({ repoId: f.repoId, ...r });
    }
    const ok = results.length > 0 && results.every((r) => r.ok);
    job.verificationStatus = ok ? 'VERIFIED' : 'FAILED';
    job.lastVerifiedAt = nowIso();
    store.save(); repoCache = null;
    if (!ok) notifier.notify(`⚠️ Backup verification FAILED for job ${job.id} (${job.assetName})`, { event: 'backup.verify_failed', job: jobView(job) });
    return { ok, checked: results.length, results, message: ok ? 'All copies decrypted and matched the recorded SHA-256 checksum.' : 'One or more copies failed verification.' };
  }

  async function restoreJob(job, { runId } = {}) {
    if (job.status !== 'SUCCESS') throw conflict('Only successful backups can be restored');
    if (job.expired) throw conflict('This backup has expired and its files were purged by retention');
    // try each copy until one restores
    let lastErr = null;
    for (const f of job.files) {
      const dir = repoDir(f.repoId);
      if (!dir) continue;
      const src = path.join(dir, f.path);
      const dest = path.join(config.restoreDir, runId || `${job.id}-${Date.now()}`);
      try {
        await fsp.mkdir(dest, { recursive: true });
        if (job.source === 'PLATFORM') {
          const out = path.join(dest, 'platform-db.json');
          await restoreStream(src, f.checksum || job.checksum, [zlib.createGunzip(), fs.createWriteStream(out, { mode: 0o600 })]);
          const { size } = await fsp.stat(out);
          return { restoredTo: out, bytes: size, copy: f.repoId, message: 'Platform database restored to an isolated location (live data untouched).' };
        }
        const child = spawn('tar', ['-xzf', '-', '-C', dest], { stdio: ['pipe', 'ignore', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (d) => { if (stderr.length < 2000) stderr += d.toString(); });
        const exited = new Promise((resolve, reject) => {
          child.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'The "tar" command is not available on this host' : e.message)));
          child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited with code ${code}: ${stderr.trim()}`))));
        });
        exited.catch(() => {});
        await restoreStream(src, f.checksum || job.checksum, [child.stdin]);
        await exited;
        let bytes = 0;
        const walk = async (d) => { for (const e of await fsp.readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else if (e.isFile()) bytes += (await fsp.stat(p)).size; } };
        await walk(dest);
        return { restoredTo: dest, bytes, copy: f.repoId, message: 'Files restored to an isolated location (live data untouched).' };
      } catch (err) { lastErr = err; await fsp.rm(dest, { recursive: true, force: true }).catch(() => {}); }
    }
    throw new HttpError(500, 'RESTORE_FAILED', `Restore failed: ${lastErr ? friendly(lastErr) : 'no backup copy available'}`);
  }

  async function readPlatformJob(job) {
    if (job.status !== 'SUCCESS' || job.expired || job.source !== 'PLATFORM') throw conflict('Only available platform backups can be viewed');
    let lastErr;
    for (const f of job.files || []) {
      const dir = repoDir(f.repoId); if (!dir) continue;
      try {
        const src = path.join(dir, f.path); const chunks = [];
        await restoreStream(src, f.checksum || job.checksum, [zlib.createGunzip(), new Writable({ write(c, _e, cb) { chunks.push(c); cb(); } })]);
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch (e) { lastErr = e; }
    }
    throw new HttpError(500, 'BACKUP_READ_FAILED', `Could not read backup contents: ${lastErr ? friendly(lastErr) : 'no available copy'}`);
  }

  async function restoreSchoolRecords(job, recordSets = null) {
    const data = await readPlatformJob(job);
    const rows = data.format === 'MOAUM-SCHOOL-BACKUP-1' ? data.records : data;
    const available = data.format === 'MOAUM-SCHOOL-BACKUP-1' ? data.selectedRecordSets : SCHOOL_BACKUP_SETS.filter((k) => Object.hasOwn(rows, k));
    const selected = recordSets?.length ? [...new Set(recordSets)] : available;
    if (selected.some((k) => !SCHOOL_BACKUP_SETS.includes(k) || !Object.hasOwn(rows, k))) throw new HttpError(400, 'INVALID_RECORD_SET', 'Backup does not contain one of the selected record sets');
    for (const k of selected) store.data[k] = rows[k];
    await store.flush();
    return { restoredSets: selected.map((key) => ({ key, rows: Array.isArray(rows[key]) ? rows[key].length : Object.keys(rows[key] || {}).length })), restoredAt: nowIso(), message: 'Selected school records restored into the portal.' };
  }

  function latestRestorable(assetId) {
    return jobs().filter((j) => j.assetId === assetId && j.status === 'SUCCESS' && !j.expired && (j.mode === 'REAL' && j.files?.length))
      .sort((a, b) => b.completedTime.localeCompare(a.completedTime))[0] || null;
  }

  // ---------------------------------------------------------------- scheduler
  function dueAssets() {
    const now = Date.now(); const out = [];
    for (const a of store.data.assets) {
      if (!a.backupEnabled || !a.backup || a.backup.mode === 'NONE' || runningAssets.has(a.id)) continue;
      const pol = policyFor(a);
      if (pol && pol.status !== 'ACTIVE') continue;
      const frequencyMinutes = pol?.frequencyMinutes ?? store.data.settings.backupScheduleMinutes ?? 2;
      const last = jobs().filter((j) => j.assetId === a.id && j.status !== 'RUNNING').sort((x, y) => (y.completedTime || y.startTime).localeCompare(x.completedTime || x.startTime))[0];
      if (!last) { out.push(a); continue; }
      const since = (now - Date.parse(last.completedTime || last.startTime)) / 60000;
      const wait = last.status === 'FAILED' ? Math.min(15, frequencyMinutes) : frequencyMinutes;
      if (since >= wait) out.push(a);
    }
    return out;
  }

  function tick() {
    let started = 0;
    for (const a of dueAssets()) {
      if (started >= 3) break;
      try { startBackup(a, { trigger: 'SCHEDULED', by: 'scheduler' }); started++; } catch (e) { log.warn(`scheduled backup skipped for ${a.id}: ${e.message}`); }
    }
  }

  function startScheduler() {
    if (!config.schedulerEnabled) return;
    const first = setTimeout(() => { tick(); schedulerTimer = setInterval(tick, 10000); schedulerTimer.unref?.(); }, config.schedulerStartDelayMs);
    first.unref?.();
    schedulerTimer = first;
    const daily = setInterval(() => applyRetention().catch(() => {}), 6 * 3600e3);
    daily.unref?.();
  }

  function init() {
    getPassphrase();
    for (const j of jobs()) if (j.status === 'RUNNING') { j.status = 'FAILED'; j.error = 'Interrupted by server restart'; j.completedTime = nowIso(); j.verificationStatus = 'FAILED'; }
    fs.mkdirSync(config.backupDir, { recursive: true });
    fs.mkdirSync(config.offsiteDir, { recursive: true });
  }

  const idle = async () => { while (inflight.size) await Promise.allSettled([...inflight]); };
  const stop = async () => { clearTimeout(schedulerTimer); clearInterval(schedulerTimer); await idle(); };

  return {
    init, startScheduler, tick, dueAssets, startBackup, verifyJob, restoreJob, readPlatformJob, restoreSchoolRecords, applyRetention, latestRestorable,
    policyFor, rpoState, summary, repositories, threeTwoOne, jobView, assertBackupPathAllowed, keyInfo, idle, stop, verifyFile,
    decryptToFile: async (file, out, { gunzip = true } = {}) => { const [rs, dec] = await openDecrypt(file); await pipeline(rs, dec, ...(gunzip ? [zlib.createGunzip()] : []), fs.createWriteStream(out, { mode: 0o600 })); },
  };
}

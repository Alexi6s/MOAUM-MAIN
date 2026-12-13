// REST API (v1). All state-changing actions are RBAC-guarded and written to the audit trail.
import {
  HttpError, badRequest, notFound, conflict, validate, httpUrl, uid, nowIso, csvCell, toCsv, formatBytes, formatMinutes, round,
} from './util.js';
import {
  ASSET_TYPES, ENVIRONMENTS, CRITICALITIES, SEVERITIES, INCIDENT_STATUSES, CHECK_TYPES, BACKUP_MODES, STEP_TYPES, CRIT_WEIGHT,
} from './constants.js';
import { ROLES, can, hashPassword, verifyPassword, assertPasswordStrength, publicUser } from './auth.js';
import { assetView, buildAsset } from './models.js';
import { parseHostPort } from './probes.js';
import { createRateLimiter } from './http.js';
import { SECURITY_HEADERS } from './http.js';
import { SCHOOL_BACKUP_SETS } from './backup.js';
import { buildOpsCopilot } from './ops-copilot.js';
import { groupAssetsByDomain, groupAssetsByPage } from './monitoring-analytics.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildNetworkReportHtml } from './network-report.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RANGES = { '1h': 60, '6h': 360, '24h': 1440 };

export function registerApi(app, ctx) {
  const { store, config, auth, audit, monitor, intelligence, alerting, backup, recovery, notifier, network, storage, offsite } = ctx;
  const d = () => store.data;
  const rec = (req, action, resource, details) => audit.record({ req, action, resource, details });
  const byId = (list, id, what) => list.find((x) => x.id === id) || (() => { throw notFound(what); })();
  const isAdmin = (req) => can(req.user?.role, 'config.write');
  const num = (v, def, min, max) => { const n = Number.parseInt(v ?? '', 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };

  const loginLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: config.env === 'test' ? 1000 : 20, message: 'Too many sign-in attempts. Try again later.' });
  const apiLimiter = createRateLimiter({ windowMs: 60 * 1000, max: config.env === 'test' ? 100000 : 600 });
  ctx.limiters = { loginLimiter, apiLimiter };

  const open = app.prefix('/api/v1', auth.sameOrigin);
  const authed = app.prefix('/api/v1', auth.sameOrigin, apiLimiter, auth.authenticate);
  const read = [auth.requirePerm('read')];
  const ops = [auth.requirePerm('ops.write')];
  const cfg = [auth.requirePerm('config.write')];
  const auditRead = [auth.requirePerm('audit.read')];
  const intelligenceRead = [auth.requirePerm('intelligence.read')];
  const intelligenceConfigure = [auth.requirePerm('intelligence.configure')];
  const intelligenceAcknowledge = [auth.requirePerm('intelligence.acknowledge')];
  const R = (guards, p, fn, method = 'get') => authed[method](p, ...guards, fn);

  // ------------------------------------------------------------------ health & public
  app.get('/healthz', async (req, res) => res.json({ status: 'ok', uptimeSeconds: Math.round(process.uptime()), version: config.version }));
  app.get('/readyz', async (req, res) => (store.data ? res.json({ status: 'ready' }) : res.json({ status: 'starting' }, 503)));
  open.get('/public/info', async (req, res) => res.json({ universityName: d().settings.universityName, version: config.version, demoData: false }));

  // ------------------------------------------------------------------ auth
  open.post('/auth/login', loginLimiter, async (req, res) => {
    const body = validate(req.body, { email: { type: 'string', required: true, max: 254 }, password: { type: 'string', required: true, max: 256 } });
    const user = await auth.login(req, res, body);
    res.json({ user });
  });
  open.post('/auth/logout', async (req, res) => {
    try { await auth.authenticate(req, res); rec(req, 'LOGOUT', 'Interactive sign-out'); } catch { /* already signed out */ }
    auth.logout(req, res);
    res.json({ ok: true });
  });
  R([], '/auth/me', async (req, res) => res.json({ user: req.user, permissions: ['read', 'audit.read', 'ops.write', 'config.write', 'intelligence.read', 'intelligence.configure', 'intelligence.acknowledge'].filter((p) => can(req.user.role, p)) }));
  R([], '/auth/change-password', async (req, res) => {
    const b = validate(req.body, { currentPassword: { type: 'string', required: true, max: 256 }, newPassword: { type: 'string', required: true, max: 256 } });
    const user = byId(auth.users(), req.user.id, 'User');
    if (!(await verifyPassword(b.currentPassword, user.passwordHash))) {
      rec(req, 'CHANGE_PASSWORD', `User ${user.email}`, 'wrong current password'); throw new HttpError(400, 'WRONG_PASSWORD', 'Current password is incorrect');
    }
    assertPasswordStrength(b.newPassword);
    if (b.newPassword === b.currentPassword) throw badRequest('Choose a different password', { newPassword: 'must differ from the current password' });
    user.passwordHash = await hashPassword(b.newPassword);
    user.mustChangePassword = false;
    auth.destroyUserSessions(user.id, req.sessionHash);
    rec(req, 'CHANGE_PASSWORD', `User ${user.email}`);
    store.save();
    res.json({ ok: true });
  }, 'post');

  // ------------------------------------------------------------------ users
  R(cfg, '/users', async (req, res) => res.json(auth.users().map(publicUser)));
  R(cfg, '/users', async (req, res) => {
    const b = validate(req.body, {
      email: { type: 'string', required: true, max: 254, lower: true, pattern: EMAIL, patternMessage: 'must be a valid email address' },
      name: { type: 'string', required: true, min: 2, max: 100 },
      role: { type: 'enum', values: ROLES, required: true }, password: { type: 'string', required: true, max: 256 },
    });
    if (auth.users().some((u) => u.email === b.email)) throw conflict('A user with this email already exists');
    assertPasswordStrength(b.password);
    const user = { id: uid('usr'), email: b.email, name: b.name, role: b.role, passwordHash: await hashPassword(b.password), disabled: false, createdAt: nowIso(), failedLogins: 0, lockedUntil: 0, mustChangePassword: true };
    auth.users().push(user);
    rec(req, 'CREATE_USER', `User ${user.email} (${user.role})`);
    store.save();
    res.json(publicUser(user), 201);
  }, 'post');

  const activeAdmins = () => auth.users().filter((u) => u.role === 'ADMIN' && !u.disabled);
  R(cfg, '/users/:id', async (req, res) => {
    const user = byId(auth.users(), req.params.id, 'User');
    const b = validate(req.body, { name: { type: 'string', min: 2, max: 100 }, role: { type: 'enum', values: ROLES }, disabled: { type: 'boolean' } }, { partial: true });
    const self = user.id === req.user.id;
    if (self && (b.disabled === true || (b.role && b.role !== 'ADMIN'))) throw conflict('You cannot disable or demote your own account');
    const losingAdmin = user.role === 'ADMIN' && !user.disabled && ((b.role && b.role !== 'ADMIN') || b.disabled === true);
    if (losingAdmin && activeAdmins().length <= 1) throw conflict('At least one active administrator is required');
    Object.assign(user, b);
    if (b.disabled) auth.destroyUserSessions(user.id);
    rec(req, 'UPDATE_USER', `User ${user.email}`, b);
    store.save();
    res.json(publicUser(user));
  }, 'put');
  R(cfg, '/users/:id/reset-password', async (req, res) => {
    const user = byId(auth.users(), req.params.id, 'User');
    const b = validate(req.body, { password: { type: 'string', required: true, max: 256 } });
    assertPasswordStrength(b.password);
    user.passwordHash = await hashPassword(b.password);
    user.mustChangePassword = user.id !== req.user.id;
    user.failedLogins = 0; user.lockedUntil = 0;
    auth.destroyUserSessions(user.id, user.id === req.user.id ? req.sessionHash : undefined);
    rec(req, 'RESET_PASSWORD', `User ${user.email}`);
    store.save();
    res.json({ ok: true });
  }, 'post');
  R(cfg, '/users/:id', async (req, res) => {
    const user = byId(auth.users(), req.params.id, 'User');
    if (user.id === req.user.id) throw conflict('You cannot delete your own account');
    if (user.role === 'ADMIN' && !user.disabled && activeAdmins().length <= 1) throw conflict('At least one active administrator is required');
    d().users = auth.users().filter((u) => u.id !== user.id);
    auth.destroyUserSessions(user.id);
    rec(req, 'DELETE_USER', `User ${user.email}`);
    store.save();
    res.json({ success: true });
  }, 'delete');

  // ------------------------------------------------------------------ assets
  const assetSchema = {
    name: { type: 'string', required: true, min: 2, max: 120 },
    type: { type: 'enum', values: ASSET_TYPES, default: 'SERVER' },
    environment: { type: 'enum', values: ENVIRONMENTS, default: 'PRODUCTION' },
    criticality: { type: 'enum', values: CRITICALITIES, default: 'MEDIUM' },
    ipAddress: { type: 'string', max: 64 }, hostname: { type: 'string', max: 253 }, location: { type: 'string', max: 160 },
    department: { type: 'string', max: 160 }, owner: { type: 'string', max: 120 },
    rpoMinutes: { type: 'int', min: 1, max: 525600, nullable: true }, rtoMinutes: { type: 'int', min: 1, max: 525600, nullable: true },
    monitoringEnabled: { type: 'boolean' }, backupEnabled: { type: 'boolean' }, backupPolicyId: { type: 'string', max: 40, nullable: true },
    dependencies: { type: 'stringArray', maxItems: 50 }, check: { type: 'any' }, backup: { type: 'any' },
  };

  async function normalizeCheck(check) {
    if (check == null || typeof check !== 'object') throw badRequest('Validation failed', { check: 'must be an object' });
    if (!CHECK_TYPES.includes(check.type)) throw badRequest('Validation failed', { check: `type must be one of: ${CHECK_TYPES.join(', ')}` });
    if (check.type === 'HTTP') { try { return { type: 'HTTP', target: httpUrl(String(check.target || '')) }; } catch (e) { throw badRequest('Validation failed', { 'check.target': e.message }); } }
    if (check.type === 'TCP') { if (!parseHostPort(check.target)) throw badRequest('Validation failed', { 'check.target': 'must be host:port' }); return { type: 'TCP', target: String(check.target).trim() }; }
    return { type: check.type };
  }
  async function normalizeBackup(b, existing) {
    if (b == null || typeof b !== 'object') throw badRequest('Validation failed', { backup: 'must be an object' });
    if (!BACKUP_MODES.includes(b.mode)) throw badRequest('Validation failed', { backup: `mode must be one of: ${BACKUP_MODES.join(', ')}` });
    if (b.mode === 'PLATFORM') { if (existing?.backup?.mode !== 'PLATFORM') throw badRequest('Validation failed', { backup: 'PLATFORM mode is reserved for the platform asset' }); return { mode: 'PLATFORM' }; }
    if (b.mode === 'PATH') {
      try { return { mode: 'PATH', path: await backup.assertBackupPathAllowed(String(b.path || '')) }; } catch (e) { throw badRequest('Validation failed', { 'backup.path': e.message }); }
    }
    return { mode: b.mode };
  }
  function checkDeps(deps, selfId) {
    for (const id of deps || []) {
      if (id === selfId) throw badRequest('Validation failed', { dependencies: 'an asset cannot depend on itself' });
      if (!d().assets.some((a) => a.id === id)) throw badRequest('Validation failed', { dependencies: `unknown asset id ${id}` });
    }
  }

  R(read, '/assets', async (req, res) => {
    const { type, environment, criticality, status, q } = req.query;
    let list = d().assets;
    if (type) list = list.filter((a) => a.type === type);
    if (environment) list = list.filter((a) => a.environment === environment);
    if (criticality) list = list.filter((a) => a.criticality === criticality);
    if (status) list = list.filter((a) => a.status === status);
    if (q) { const s = q.toLowerCase(); list = list.filter((a) => `${a.name} ${a.hostname} ${a.ipAddress} ${a.department} ${a.owner}`.toLowerCase().includes(s)); }
    res.json(list.map((a) => assetView(a, { admin: isAdmin(req) })));
  });

  R(read, '/assets/:id', async (req, res) => {
    const a = byId(d().assets, req.params.id, 'Asset');
    const pick = (id) => { const x = d().assets.find((y) => y.id === id); return x ? { id: x.id, name: x.name, status: x.status, criticality: x.criticality } : { id, name: 'Unknown asset', status: 'UNKNOWN' }; };
    res.json({
      ...assetView(a, { admin: isAdmin(req) }),
      alerts: d().alerts.filter((x) => x.assetId === a.id).sort((p, q) => q.timestamp.localeCompare(p.timestamp)).slice(0, 15),
      backups: d().backupJobs.filter((j) => j.assetId === a.id).slice(0, 10).map(backup.jobView),
      incidents: d().incidents.filter((i) => i.affectedAssetId === a.id).slice(0, 10),
      dependsOn: (a.dependencies || []).map(pick),
      dependents: alerting.dependentsOf(a.id).map((x) => pick(x.id)),
      rpoState: backup.rpoState(a),
      backupPolicy: (() => { const p = backup.policyFor(a); return p ? { id: p.id, name: p.name, frequencyMinutes: p.frequencyMinutes, retentionDays: p.retentionDays } : null; })(),
    });
  });

  R(cfg, '/assets', async (req, res) => {
    const b = validate(req.body, assetSchema);
    checkDeps(b.dependencies);
    if (b.backupPolicyId && !d().backupPolicies.some((p) => p.id === b.backupPolicyId)) throw badRequest('Validation failed', { backupPolicyId: 'unknown policy' });
    const check = b.check ? await normalizeCheck(b.check) : { type: 'NONE' };
    const bk = b.backup ? await normalizeBackup(b.backup) : { mode: 'NONE' };
    const asset = buildAsset({
      ...b, check, backup: bk, backupEnabled: bk.mode === 'NONE' ? false : (b.backupEnabled ?? true),
    });
    d().assets.push(asset);
    monitor.backfill(asset);
    rec(req, 'CREATE_ASSET', `Asset ${asset.name} (${asset.id})`);
    store.save();
    monitor.checkAsset(asset).then(() => store.save()).catch(() => {});
    res.json(assetView(asset, { admin: true }), 201);
  }, 'post');

  R(cfg, '/assets/:id', async (req, res) => {
    const a = byId(d().assets, req.params.id, 'Asset');
    const b = validate(req.body, assetSchema, { partial: true });
    const platform = a.id === 'ast-platform';
    if (platform && (b.check || b.backup)) throw conflict('The platform asset monitoring and backup source cannot be changed');
    if (b.dependencies) checkDeps(b.dependencies, a.id);
    if (b.backupPolicyId && !d().backupPolicies.some((p) => p.id === b.backupPolicyId)) throw badRequest('Validation failed', { backupPolicyId: 'unknown policy' });
    const { check, backup: bk, ...plain } = b;
    if (check) {
      const c = await normalizeCheck(check);
      a.check = c;
      delete a.sim;
      if (c.type === 'NONE') { a.status = 'UNKNOWN'; a.cpuUsage = a.memoryUsage = a.diskUsage = null; }
      monitor.backfill(a);
    }
    if (bk) {
      a.backup = await normalizeBackup(bk, a);
      a.backupEnabled = a.backup.mode === 'NONE' ? false : (plain.backupEnabled ?? true);
      delete plain.backupEnabled;
    } else if (plain.backupEnabled === true && a.backup?.mode === 'NONE') throw badRequest('Validation failed', { backupEnabled: 'choose a backup source first' });
    Object.assign(a, plain);
    rec(req, 'UPDATE_ASSET', `Asset ${a.name} (${a.id})`, Object.keys(b));
    store.save();
    monitor.checkAsset(a).then(() => store.save()).catch(() => {});
    res.json(assetView(a, { admin: true }));
  }, 'put');

  R(cfg, '/assets/:id', async (req, res) => {
    const a = byId(d().assets, req.params.id, 'Asset');
    if (a.id === 'ast-platform') throw conflict('The platform asset cannot be deleted');
    const plans = d().recoveryPlans.filter((p) => p.targetAssetId === a.id);
    if (plans.length) throw conflict(`Recovery plan "${plans[0].name}" targets this asset. Delete or retarget it first.`);
    if (d().backupJobs.some((j) => j.assetId === a.id && j.status === 'RUNNING')) throw conflict('A backup is running for this asset');
    d().assets = d().assets.filter((x) => x.id !== a.id);
    for (const o of d().assets) o.dependencies = (o.dependencies || []).filter((x) => x !== a.id);
    for (const al of d().alerts) if (al.assetId === a.id && al.status !== 'RESOLVED') { al.status = 'RESOLVED'; al.resolvedAt = nowIso(); al.resolvedBy = 'asset-removed'; }
    for (const inc of d().incidents) if (inc.affectedAssetId === a.id && inc.status !== 'RESOLVED') { inc.status = 'RESOLVED'; inc.resolvedAt = nowIso(); alerting.addTimeline(inc, 'Resolved automatically: asset was removed from monitoring.', req.user.email); }
    monitor.forget(a.id); alerting.forgetAsset(a.id);
    rec(req, 'DELETE_ASSET', `Asset ${a.name} (${a.id})`);
    store.save();
    res.json({ success: true, removed: assetView(a, { admin: true }) });
  }, 'delete');

  R(ops, '/assets/:id/check', async (req, res) => {
    const a = byId(d().assets, req.params.id, 'Asset');
    if (a.check?.type === 'NONE') throw conflict('No health check is configured for this asset');
    const sample = await monitor.checkAsset(a);
    store.save();
    rec(req, 'RUN_CHECK', `Asset ${a.name}`);
    res.json({ asset: assetView(a, { admin: isAdmin(req) }), sample });
  }, 'post');


  // ------------------------------------------------------------------ monitoring
  function systemStatus() {
    const monitored = d().assets.filter((a) => a.monitoringEnabled && a.status !== 'UNKNOWN');
    const count = (s) => d().assets.filter((a) => a.status === s).length;
    let wTotal = 0; let wScore = 0;
    for (const a of monitored) { const w = CRIT_WEIGHT[a.criticality] || 1; wTotal += w; wScore += w * (a.status === 'ONLINE' ? 1 : a.status === 'DEGRADED' ? 0.5 : 0); }
    const availability = wTotal ? (wScore / wTotal) * 100 : null;
    const bsum = backup.summary();
    const rpo = bsum.rpo.percent;
    const penalty = d().incidents.filter((i) => i.status !== 'RESOLVED').reduce((n, i) => n + (['CRITICAL', 'EMERGENCY'].includes(i.severity) ? 20 : i.severity === 'WARNING' ? 8 : 2), 0);
    const healthScore = availability == null || rpo == null ? null : Math.round(availability * 0.5 + rpo * 0.25 + Math.max(0, 100 - penalty) * 0.25);
    const rsum = recovery.summary();
    return {
      healthScore, status: healthScore == null ? 'UNKNOWN' : healthScore >= 90 ? 'HEALTHY' : healthScore >= 75 ? 'DEGRADED' : 'CRITICAL',
      totalAssets: d().assets.length, onlineAssets: count('ONLINE'), degradedAssets: count('DEGRADED'), offlineAssets: count('OFFLINE'), unknownAssets: count('UNKNOWN'),
      availabilityPercent: round(availability, 1),
      activeAlertsCount: d().alerts.filter((a) => a.status === 'ACTIVE').length,
      openAlertsCount: d().alerts.filter((a) => a.status !== 'RESOLVED').length,
      activeIncidentsCount: d().incidents.filter((i) => i.status !== 'RESOLVED').length,
      criticalIncidentsCount: d().incidents.filter((i) => i.status !== 'RESOLVED' && ['CRITICAL', 'EMERGENCY'].includes(i.severity)).length,
      backupSuccessRate: bsum.successRate, rpoCompliance: bsum.rpo.percent, rtoCompliance: rsum.rtoCompliance, runningBackups: bsum.running,
      maintenanceMode: !!d().settings.maintenanceMode, generatedAt: nowIso(), sampleIntervalSec: config.sampleIntervalSec,
    };
  }
  R(read, '/monitoring/status', async (req, res) => res.json(systemStatus()));
  R(read, '/monitoring/overview', async (req, res) => res.json(monitor.overview(RANGES[req.query.range] || 1440, 48)));
  R(intelligenceRead, '/monitoring/analytics', async (req, res) => {
    const range = ['1h', '6h', '24h', '7d'].includes(req.query.range) ? req.query.range : '1h';
    const minutes = ({ '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 })[range];
    const groups = groupAssetsByDomain(d().assets);
    const pageGroups = groupAssetsByPage(d().assets);
    const domainSeries = Object.fromEntries(groups.map((group) => [group.id, monitor.aggregate(group.assets.map((asset) => asset.id), minutes, 48)]));
    const pageSeries = Object.fromEntries(Object.entries(pageGroups).map(([id, group]) => [id, monitor.aggregate(group.assets.map((asset) => asset.id), minutes, 48, ['cpu', 'memory', 'disk', 'latency', 'availability'])]));
    let database = { engine: 'JSON document store', fileBytes: null, recordCount: null, collectionCount: null, lastModified: null };
    try {
      const stat = await fsp.stat(path.join(config.dataDir, 'db.json'));
      const collections = Object.entries(d()).filter(([key, value]) => !['sessions', 'databaseMetrics', 'users', 'auditLogs', 'auditMeta'].includes(key) && (Array.isArray(value) || (value && typeof value === 'object')));
      database = { ...database, fileBytes: stat.size, collectionCount: collections.length, recordCount: collections.reduce((sum, [, value]) => sum + (Array.isArray(value) ? value.length : Object.keys(value).length), 0), lastModified: stat.mtime.toISOString() };
    } catch { /* database file may not exist before first flush */ }
    res.json({ generatedAt: nowIso(), range, groups, pageGroups, series: { all: monitor.overview(minutes, 48), ...domainSeries, ...pageSeries }, application: intelligence.overview().application, requests: intelligence.history(range), hostNetwork: network.overview(), database, databaseHistory: monitor.databaseHistory(minutes, 48) });
  });
  R(read, '/database/overview', async (req, res) => {
    const range = ['1h', '6h', '24h', '7d'].includes(req.query.range) ? req.query.range : '24h';
    const minutes = ({ '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 })[range];
    const group = groupAssetsByPage(d().assets).database;
    const assets = group.assets.map((asset) => ({ id: asset.id, name: asset.name, type: asset.type, status: asset.status, criticality: asset.criticality, hostname: asset.hostname, ipAddress: asset.ipAddress, latencyMs: asset.latencyMs, lastChecked: asset.lastChecked, statusDetail: asset.statusDetail, telemetrySource: asset.telemetrySource, series: monitor.series(asset.id, minutes, 48).map(({ t, cpu, memory, disk, latency, availability, status }) => ({ t, cpu, memory, disk, latency, availability, status })) }));
    let database = { engine: 'JSON document store', fileBytes: null, recordCount: null, collectionCount: null, lastModified: null };
    try {
      const stat = await fsp.stat(path.join(config.dataDir, 'db.json'));
      const collections = Object.entries(d()).filter(([key, value]) => !['sessions', 'databaseMetrics', 'users', 'auditLogs', 'auditMeta'].includes(key) && (Array.isArray(value) || (value && typeof value === 'object')));
      database = { ...database, fileBytes: stat.size, collectionCount: collections.length, recordCount: collections.reduce((sum, [, value]) => sum + (Array.isArray(value) ? value.length : Object.keys(value).length), 0), lastModified: stat.mtime.toISOString() };
    } catch { /* database file may not exist before first flush */ }
    res.json({ generatedAt: nowIso(), range, database, databaseHistory: monitor.databaseHistory(minutes, 48), databaseSamples: monitor.databaseSamples(), assets, capabilities: { platformFileAndRecordMetrics: true, externalDatabaseCpuMemoryQueryMetrics: false, externalDatabaseReachabilityAndLatency: true } });
  });

  R(read, '/monitoring/metrics/:assetId', async (req, res) => {
    byId(d().assets, req.params.assetId, 'Asset');
    res.json(monitor.series(req.params.assetId, RANGES[req.query.range] || 1440, 48));
  });

  R(intelligenceRead, '/infrastructure/overview', async (req, res) => {
    const range = ['1h', '6h', '24h', '7d'].includes(req.query.range) ? req.query.range : '1h';
    const minutes = ({ '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 })[range];
    const rawGroup = groupAssetsByPage(d().assets).infrastructure;
    const group = { ...rawGroup, assets: rawGroup.assets.map(({ networkThroughputKBps, ...asset }) => asset) };
    const assetIds = new Set(group.assets.map((asset) => asset.id));
    const resources = intelligence.resources().filter((resource) => assetIds.has(resource.id)).map(({ networkKBps, ...resource }) => resource);
    const capacity = intelligence.capacity().filter((profile) => profile.resourceId === 'MOAUM_APPLICATION' || (assetIds.has(profile.resourceId) && profile.metric !== 'networkKBps'));
    const events = intelligence.listEvents({ status: 'OPEN', limit: 200 }).filter((event) => event.resourceId === 'MOAUM_APPLICATION' || assetIds.has(event.resourceId));
    const app = intelligence.overview().application;
    const alerts = d().alerts.filter((item) => item.status !== 'RESOLVED' && assetIds.has(item.affectedAssetId));
    const incidents = d().incidents.filter((item) => item.status !== 'RESOLVED' && assetIds.has(item.affectedAssetId));
    const riskRank = { INFO: 1, WARNING: 2, CRITICAL: 3, EMERGENCY: 4 };
    let highest = [...events, ...alerts, ...incidents].reduce((value, item) => Math.max(value, riskRank[item.severity] || 0), 0);
    for (const asset of group.assets) {
      if (asset.status === 'OFFLINE') highest = Math.max(highest, ['CRITICAL', 'HIGH'].includes(asset.criticality) ? 4 : 3);
      else if (asset.status === 'DEGRADED') highest = Math.max(highest, ['CRITICAL', 'HIGH'].includes(asset.criticality) ? 3 : 2);
    }
    const statuses = { HEALTHY: 0, DEGRADED: 0, OFFLINE: 0, UNKNOWN: 0 };
    for (const asset of group.assets) statuses[asset.status === 'ONLINE' ? 'HEALTHY' : asset.status === 'DEGRADED' ? 'DEGRADED' : asset.status === 'OFFLINE' ? 'OFFLINE' : 'UNKNOWN']++;
    const assetHistory = monitor.aggregate([...assetIds], minutes, 48, ['cpu', 'memory', 'disk', 'latency', 'availability']);
    res.json({ generatedAt: nowIso(), range, risk: highest >= 4 ? 'EMERGENCY' : highest === 3 ? 'CRITICAL' : highest === 2 ? 'WARNING' : 'NORMAL', activeEvents: events.length, activePlatformAlerts: alerts.length, activePlatformIncidents: incidents.length, application: app, resourceSummary: { total: group.total, ...statuses }, telemetry: { application: 'ACTIVE', server: resources.length ? 'ACTIVE' : 'NO_REGISTERED_ASSETS' }, policy: { mode: 'MONITOR_AND_ALERT_ONLY', automaticRemediation: false }, dataQuality: intelligence.overview().dataQuality, groups: group, resources, capacity, events, history: intelligence.history(range), assetHistory, capabilities: intelligence.capabilities() });
  });

  R(intelligenceRead, '/infrastructure/report.csv', async (req, res) => {
    const rawGroup = groupAssetsByPage(d().assets).infrastructure;
    const group = { ...rawGroup, assets: rawGroup.assets.map(({ networkThroughputKBps, ...asset }) => asset) };
    const assetIds = new Set(group.assets.map((asset) => asset.id));
    const rows = [
      ...intelligence.history('7d').map((sample) => ({ section: 'APPLICATION', timestamp: new Date(sample.t).toISOString(), resource: 'MOAUM Application', metric: 'requestsPerSecond', value: sample.requestsPerSecond, unit: 'requests/s', errorRatePercent: sample.errorRatePercent, averageLatencyMs: sample.averageLatencyMs })),
      ...intelligence.capacity().filter((profile) => profile.resourceId === 'MOAUM_APPLICATION' || (assetIds.has(profile.resourceId) && profile.metric !== 'networkKBps')).map((profile) => ({ section: 'CAPACITY', resource: profile.resourceName, metric: profile.metric, value: profile.currentValue, capacity: profile.testedCapacity, utilizationPercent: profile.utilizationPercent, state: profile.classification, unit: profile.unit })),
      ...group.assets.map((asset) => ({ section: 'ASSET', resource: asset.name, assetId: asset.id, type: asset.type, status: asset.status, latencyMs: asset.latencyMs, cpuPercent: asset.cpuUsage, memoryPercent: asset.memoryUsage, diskPercent: asset.diskUsage, lastChecked: asset.lastChecked })),
      ...group.assets.flatMap((asset) => monitor.history(asset.id).flatMap((sample) => [['cpu','percent'],['memory','percent'],['disk','percent'],['latency','ms'],['availability','percent']].filter(([metric]) => sample[metric] != null).map(([metric, unit]) => ({ section: 'ASSET_TELEMETRY', timestamp: new Date(sample.t).toISOString(), resource: asset.name, assetId: asset.id, type: asset.type, metric, value: sample[metric], unit, status: sample.status })))),
    ];
    const columns = ['section','timestamp','resource','assetId','type','metric','value','capacity','utilizationPercent','state','unit','errorRatePercent','averageLatencyMs','status','latencyMs','cpuPercent','memoryPercent','diskPercent','lastChecked'].map((key) => ({ header: key, value: key }));
    res.download('moaum-infrastructure-monitoring.csv', 'text/csv; charset=utf-8', toCsv(rows, columns));
  });

  // ------------------------------------------------------------------ Infrastructure upgrade: measured storage and network telemetry
  R(read, '/storage/overview', async (req, res) => res.json(await storage.overview()));
  R(intelligenceRead, '/ops-copilot/overview', async (req, res) => res.json(buildOpsCopilot({ networkOverview: network.overview(), storageOverview: await storage.overview(), peerStatus: offsite.publicStatus(), assets: d().assets }))); 
  R(intelligenceRead, '/network/overview', async (req, res) => { const minutes = ({ '1h': 60, '6h': 360, '24h': 1440 })[req.query.range] || 60; res.json(network.overview(minutes)); });
  R(intelligenceRead, '/network/interfaces', async (req, res) => res.json(await network.interfaces()));
  R(intelligenceRead, '/network/history', async (req, res) => { const minutes = ({ '1h': 60, '6h': 360, '24h': 1440 })[req.query.range] || 60; res.json(network.history(minutes)); });
  R(intelligenceRead, '/network/assets', async (req, res) => { const minutes = ({ '1h': 60, '6h': 360, '24h': 1440 })[req.query.range] || 60; const group = groupAssetsByPage(d().assets).network; res.json({ ...group, assets: group.assets.map((asset) => ({ id: asset.id, name: asset.name, type: asset.type, status: asset.status, criticality: asset.criticality, hostname: asset.hostname, ipAddress: asset.ipAddress, latencyMs: asset.latencyMs, lastChecked: asset.lastChecked, statusDetail: asset.statusDetail, telemetrySource: asset.telemetrySource, series: monitor.series(asset.id, minutes, 48).map(({ t, network, latency, availability, status }) => ({ t, network, latency, availability, status })) })) }); });
  R(intelligenceRead, '/network/report.html', async (req, res) => {
    const minutes = RANGES[req.query.range] || 1440;
    const range = Object.entries(RANGES).find(([, value]) => value === minutes)?.[0] || '24h';
    const [overview, interfaces] = await Promise.all([network.overview(minutes), network.interfaces()]);
    const devices = groupAssetsByPage(d().assets).network.assets;
    const html = buildNetworkReportHtml({ range, generatedAt: nowIso(), overview, interfaces, devices, history: network.history(minutes) });
    res.download(`moaum-network-monitoring-${range}.html`, 'text/html; charset=utf-8', html);
  });
  R(intelligenceRead, '/network/report.csv', async (req, res) => {
    const minutes = RANGES[req.query.range] || 1440;
    const history = network.history(minutes);
    const rows = [];
    for (const sample of history) {
      for (const [name, counters] of Object.entries(sample.interfaces || {})) rows.push({ source: 'HOST_INTERFACE', timestamp: sample.timestamp, interface: name, rxBytes: counters.rxBytes, txBytes: counters.txBytes, rxPackets: counters.rxPackets, txPackets: counters.txPackets, rxErrors: counters.rxErrors, txErrors: counters.txErrors, rxDrops: counters.rxDrops, txDrops: counters.txDrops, rxBytesPerSec: sample.rates?.[name]?.rxBytesPerSec, txBytesPerSec: sample.rates?.[name]?.txBytesPerSec, rxPacketsPerSec: sample.rates?.[name]?.rxPacketsPerSec, txPacketsPerSec: sample.rates?.[name]?.txPacketsPerSec });
    }
    const networkAssets = groupAssetsByPage(d().assets).network.assets;
    for (const asset of networkAssets) {
      rows.push({ source: 'REGISTERED_NETWORK_DEVICE', assetId: asset.id, assetName: asset.name, type: asset.type, status: asset.status, latencyMs: asset.latencyMs, lastChecked: asset.lastChecked, hostname: asset.hostname, ipAddress: asset.ipAddress });
      for (const sample of monitor.history(asset.id)) rows.push({ source: 'NETWORK_ASSET_TELEMETRY', timestamp: new Date(sample.t).toISOString(), assetId: asset.id, assetName: asset.name, type: asset.type, status: sample.status, metric: 'networkThroughput', value: sample.network, unit: 'KB/s', latencyMs: sample.latency, availability: sample.availability });
    }
    const columns = ['source','timestamp','interface','assetId','assetName','type','status','hostname','ipAddress','metric','value','unit','availability','rxBytes','txBytes','rxPackets','txPackets','rxErrors','txErrors','rxDrops','txDrops','rxBytesPerSec','txBytesPerSec','rxPacketsPerSec','txPacketsPerSec','latencyMs','lastChecked'].map((key) => ({ header: key, value: key }));
    res.download(`moaum-network-telemetry-${Object.entries(RANGES).find(([, value]) => value === minutes)?.[0] || '24h'}.csv`, 'text/csv; charset=utf-8', toCsv(rows, columns));
  });
  open.get('/offsite/peer/health', async (req, res) => {
    const expected = String(config.offsiteRestoreToken || '');
    const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (expected.length < 32) throw new HttpError(503, 'OFFSITE_PEER_NOT_CONFIGURED', 'The Site A off-site peer health credential is not configured.');
    const expectedHash = crypto.createHash('sha256').update(expected).digest();
    const suppliedHash = crypto.createHash('sha256').update(supplied).digest();
    if (!supplied || !crypto.timingSafeEqual(expectedHash, suppliedHash)) throw new HttpError(401, 'OFFSITE_PEER_UNAUTHENTICATED', 'A valid Site B health credential is required.');
    res.json({ siteId: 'MOAUM-SITE-A', status: 'ok', version: config.version, checkedAt: nowIso() });
  });
  R(intelligenceRead, '/offsite/connection', async (req, res) => res.json(offsite.publicStatus()));
  R(cfg, '/offsite/connection/test', async (req, res) => {
    const b = validate(req.body, { baseUrl: { type: 'string', required: true, max: 500 }, siteId: { type: 'string', required: true, max: 80 }, token: { type: 'string', required: true, max: 512 } });
    try { res.json(await offsite.test(b)); } catch (e) { throw badRequest(e.message); }
  }, 'post');
  R(cfg, '/offsite/connection', async (req, res) => {
    const b = validate(req.body, { baseUrl: { type: 'string', required: true, max: 500 }, siteId: { type: 'string', required: true, max: 80 }, token: { type: 'string', required: true, max: 512 } });
    try { const result = await offsite.save(b); rec(req, 'OFFSITE_PEER_CONNECT', 'Site B connection', { siteId: b.siteId, baseUrl: b.baseUrl }); res.json(result, 201); } catch (e) { throw badRequest(e.message); }
  }, 'post');
  R(cfg, '/offsite/connection', async (req, res) => { await offsite.disconnect(); rec(req, 'OFFSITE_PEER_DISCONNECT', 'Site B connection'); res.json(offsite.publicStatus()); }, 'delete');
  R(ops, '/offsite/replicate', async (req, res) => { try { const result = await offsite.replicateNow(); rec(req, 'OFFSITE_REPLICATION_COMPLETED', 'Site B snapshot', { snapshotId: result.snapshotId, kind: result.kind, compressedBytes: result.compressedBytes, chunks: result.chunkCount }); res.json({ ok: true, ...result }); } catch (e) { rec(req, 'OFFSITE_REPLICATION_FAILED', 'Site B snapshot', e.message); throw new HttpError(502, 'OFFSITE_REPLICATION_FAILED', e.message); } }, 'post');
  R(read, '/offsite/snapshots', async (req, res) => { try { res.json(await offsite.listSnapshots()); } catch (e) { throw new HttpError(502, 'OFFSITE_INVENTORY_FAILED', e.message); } });
  R(cfg, '/offsite/restore', async (req, res) => {
    const b = validate(req.body, { snapshotId: { type: 'string', required: true, max: 80 }, collections: { type: 'stringArray', required: true, maxItems: 100 } });
    if (req.body.confirmation !== 'RESTORE FROM SITE B') throw badRequest('Type RESTORE FROM SITE B to authorize this operation');
    const protectedKeys = new Set(['sessions','users','auditLogs','auditMeta','settings','tokens','secrets','databaseMetrics']);
    if (!b.collections.length || b.collections.some((k) => protectedKeys.has(k) || !Object.hasOwn(d(), k))) throw badRequest('Restore selection contains a protected or unavailable collection');
    let payload; try { payload = await offsite.fetchSnapshotExport(b.snapshotId); } catch (e) { throw new HttpError(502, 'OFFSITE_EXPORT_FAILED', e.message); }
    if (b.collections.some((k) => !Object.hasOwn(payload.data, k))) throw badRequest('One or more selected collections are not present in the recovery point');
    await fsp.mkdir(config.restoreDir, { recursive: true });
    const safetyFile = path.join(config.restoreDir, `pre-site-b-restore-${new Date().toISOString().replace(/[:.]/g,'-')}.json`);
    await fsp.writeFile(safetyFile, store.snapshot(), { mode: 0o600, flag: 'wx' });
    const previous = store.snapshot();
    try { for (const k of b.collections) d()[k] = payload.data[k]; await store.flush(); }
    catch (e) { store.data = JSON.parse(previous); await store.flush(); throw new HttpError(500, 'RESTORE_ROLLED_BACK', `Restore failed and the pre-restore state was reinstated: ${e.message}`); }
    rec(req, 'SITE_B_RESTORE_APPLIED', `Snapshot ${b.snapshotId}`, { collections: b.collections, safetyFile });
    await store.flush();
    res.json({ ok: true, snapshotId: b.snapshotId, restoredCollections: b.collections, safetyFile: path.basename(safetyFile), restoredAt: nowIso(), message: 'Selected collections restored from Site B after validation. A pre-restore safety snapshot was retained.' });
  }, 'post');

  // ------------------------------------------------------------------ MOAUM Network Intelligence (monitor and alert only)
  R(intelligenceRead, '/intelligence/overview', async (req, res) => res.json(intelligence.overview()));
  R(intelligenceRead, '/intelligence/resources', async (req, res) => res.json(intelligence.resources()));
  R(intelligenceRead, '/intelligence/capacity', async (req, res) => res.json(intelligence.capacity()));
  R(intelligenceRead, '/intelligence/capacity-profiles', async (req, res) => res.json(intelligence.capacity().map((p) => ({ id: p.id, resourceId: p.resourceId, resourceName: p.resourceName, metric: p.metric, testedCapacity: p.testedCapacity, unit: p.unit, warningPercent: p.warningPercent, criticalPercent: p.criticalPercent, saturationPercent: p.saturationPercent, updatedAt: p.updatedAt, updatedBy: p.updatedBy }))));
  R(intelligenceRead, '/intelligence/history', async (req, res) => {
    const range = ['1h', '6h', '24h', '7d'].includes(req.query.range) ? req.query.range : '24h';
    res.json(intelligence.history(range));
  });
  R(intelligenceRead, '/intelligence/events', async (req, res) => {
    const status = ['OPEN', 'RESOLVED', 'ALL'].includes(req.query.status) ? req.query.status : 'OPEN';
    res.json(intelligence.listEvents({ status, limit: num(req.query.limit, 100, 1, 200) }));
  });
  R(intelligenceRead, '/intelligence/capabilities', async (req, res) => res.json(intelligence.capabilities()));
  R(intelligenceRead, '/intelligence/reports.csv', async (req, res) => {
    const rows = [
      ...intelligence.capacity().map((p) => ({ section: 'CAPACITY', resource: p.resourceName, metric: p.metric, current: p.currentValue, capacity: p.testedCapacity, utilizationPercent: p.utilizationPercent, state: p.classification, secondsToCapacity: p.secondsToCapacity, unit: p.unit })),
      ...intelligence.history('7d').map((h) => ({ section: 'TRAFFIC', timestamp: new Date(h.t).toISOString(), metric: 'requestsPerSecond', current: h.requestsPerSecond, errorRatePercent: h.errorRatePercent, averageLatencyMs: h.averageLatencyMs, unit: 'requests/s' })),
      ...intelligence.listEvents({ status: 'ALL', limit: 200 }).map((e) => ({ section: 'EVENT', resource: e.resourceName, metric: e.metric, current: e.value, capacity: '', utilizationPercent: '', state: e.severity, secondsToCapacity: '', unit: e.unit, message: e.message, status: e.status, firstSeenAt: e.firstSeenAt, resolvedAt: e.resolvedAt })),
    ];
    const columns = ['section','resource','metric','current','capacity','utilizationPercent','state','secondsToCapacity','unit','timestamp','errorRatePercent','averageLatencyMs','message','status','firstSeenAt','resolvedAt'].map((key) => ({ header: key, value: key }));
    res.download('moaum-network-intelligence.csv', 'text/csv; charset=utf-8', toCsv(rows, columns));
  });
  R(intelligenceConfigure, '/intelligence/capacity-profiles', async (req, res) => {
    const body = validate(req.body, {
      resourceId: { type: 'string', required: true, min: 1, max: 100 },
      metric: { type: 'enum', required: true, values: ['cpuPercent', 'memoryPercent', 'diskPercent', 'networkKbps', 'requestsPerSecond'] },
      testedCapacity: { type: 'number', required: true, min: 0.000001, max: 1e15 },
      warningPercent: { type: 'number', min: 1, max: 98, default: 60 },
      criticalPercent: { type: 'number', min: 2, max: 99, default: 75 },
      saturationPercent: { type: 'number', min: 3, max: 100, default: 90 },
      unit: { type: 'string', max: 24 },
    });
    let profile;
    try { profile = intelligence.setCapacityProfile(body, { email: req.user.email, role: req.user.role }); }
    catch (err) { throw badRequest(err.message); }
    res.json(profile, 201);
  }, 'post');
  R(intelligenceAcknowledge, '/intelligence/events/:id/acknowledge', async (req, res) => {
    const event = intelligence.acknowledge(req.params.id, { email: req.user.email, role: req.user.role });
    if (!event) throw notFound('Intelligence event');
    res.json(event);
  }, 'post');

  // ------------------------------------------------------------------ alerts
  R(read, '/alerts', async (req, res) => {
    let list = d().alerts.slice().sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const s = req.query.status;
    if (s === 'OPEN') list = list.filter((a) => a.status !== 'RESOLVED');
    else if (s) list = list.filter((a) => a.status === s);
    res.json(list.slice(0, num(req.query.limit, 200, 1, 500)));
  });
  R(ops, '/alerts/:id/acknowledge', async (req, res) => {
    const al = byId(d().alerts, req.params.id, 'Alert');
    if (al.status === 'RESOLVED') throw conflict('Alert is already resolved');
    al.acknowledged = true; al.status = 'ACKNOWLEDGED'; al.acknowledgedBy = req.user.email; al.acknowledgedAt = nowIso();
    rec(req, 'ACKNOWLEDGE_ALERT', `Alert ${al.id} (${al.assetName}: ${al.metric})`);
    store.save();
    res.json(al);
  }, 'post');
  R(ops, '/alerts/:id/resolve', async (req, res) => {
    const al = byId(d().alerts, req.params.id, 'Alert');
    if (al.status === 'RESOLVED') throw conflict('Alert is already resolved');
    alerting.resolveAlert(al, req.user.email);
    rec(req, 'RESOLVE_ALERT', `Alert ${al.id} (${al.assetName}: ${al.metric})`);
    store.save();
    res.json(al);
  }, 'post');

  // ------------------------------------------------------------------ incidents
  const incidentList = () => d().incidents.slice().sort((a, b) => b.detectedAt.localeCompare(a.detectedAt));
  R(read, '/incidents', async (req, res) => {
    let list = incidentList();
    if (req.query.status === 'OPEN') list = list.filter((i) => i.status !== 'RESOLVED');
    else if (req.query.status) list = list.filter((i) => i.status === req.query.status);
    res.json(list);
  });
  R(read, '/incidents/:id', async (req, res) => res.json(byId(d().incidents, req.params.id, 'Incident')));
  R(ops, '/incidents', async (req, res) => {
    const b = validate(req.body, {
      title: { type: 'string', required: true, min: 3, max: 160 }, description: { type: 'string', max: 2000, default: '' },
      severity: { type: 'enum', values: SEVERITIES, default: 'WARNING' }, affectedAssetId: { type: 'string', max: 40 },
      assignedTo: { type: 'string', max: 120 }, impact: { type: 'string', max: 1000 },
    });
    const asset = b.affectedAssetId ? byId(d().assets, b.affectedAssetId, 'Asset') : null;
    const inc = {
      id: uid('inc'), title: b.title, description: b.description || '', severity: b.severity, status: 'OPEN',
      affectedAssetId: asset?.id || '', affectedAssetName: asset?.name || 'Not specified', detectedAt: nowIso(),
      assignedTo: b.assignedTo || req.user.name, rootCause: 'Under investigation', impact: b.impact || (asset ? alerting.impactText(asset) : 'Not assessed'), timeline: [],
    };
    alerting.addTimeline(inc, 'Incident opened manually.', req.user.email);
    d().incidents.unshift(inc);
    rec(req, 'CREATE_INCIDENT', `Incident ${inc.id}: ${inc.title}`);
    notifier.notify(`🔥 Incident ${inc.id}: ${inc.title} (${inc.severity})`, { event: 'incident.opened', incident: inc });
    store.save();
    res.json(inc, 201);
  }, 'post');
  const applyIncidentUpdate = (req, inc, b) => {
    const prev = inc.status;
    if (b.status && b.status !== prev) {
      inc.status = b.status;
      alerting.addTimeline(inc, `Status changed ${prev} -> ${b.status}.`, req.user.email);
      if (b.status === 'RESOLVED') { inc.resolvedAt = nowIso(); inc.resolvedBy = req.user.email; notifier.notify(`✅ Incident ${inc.id} resolved: ${inc.title}`, { event: 'incident.resolved', incident: inc }); }
      else if (prev === 'RESOLVED') delete inc.resolvedAt;
    }
    for (const k of ['rootCause', 'assignedTo', 'description', 'impact', 'severity', 'title']) {
      if (b[k] !== undefined && b[k] !== inc[k]) { if (k === 'rootCause') alerting.addTimeline(inc, `Root cause updated: ${b[k]}`, req.user.email); else if (k === 'assignedTo') alerting.addTimeline(inc, `Assigned to ${b[k]}.`, req.user.email); inc[k] = b[k]; }
    }
    rec(req, 'UPDATE_INCIDENT', `Incident ${inc.id}${b.status ? ` status -> ${b.status}` : ''}`);
    store.save();
    return inc;
  };
  R(ops, '/incidents/:id/status', async (req, res) => {
    const inc = byId(d().incidents, req.params.id, 'Incident');
    const b = validate(req.body, { status: { type: 'enum', values: INCIDENT_STATUSES, required: true }, rootCause: { type: 'string', max: 2000 } });
    res.json(applyIncidentUpdate(req, inc, b));
  }, 'put');
  R(ops, '/incidents/:id', async (req, res) => {
    const inc = byId(d().incidents, req.params.id, 'Incident');
    const b = validate(req.body, {
      status: { type: 'enum', values: INCIDENT_STATUSES }, rootCause: { type: 'string', max: 2000 }, assignedTo: { type: 'string', max: 120 },
      description: { type: 'string', max: 2000 }, impact: { type: 'string', max: 1000 }, severity: { type: 'enum', values: SEVERITIES }, title: { type: 'string', min: 3, max: 160 },
    }, { partial: true });
    res.json(applyIncidentUpdate(req, inc, b));
  }, 'put');
  R(ops, '/incidents/:id/notes', async (req, res) => {
    const inc = byId(d().incidents, req.params.id, 'Incident');
    const b = validate(req.body, { text: { type: 'string', required: true, min: 1, max: 2000 } });
    alerting.addTimeline(inc, b.text, req.user.email);
    rec(req, 'ADD_INCIDENT_NOTE', `Incident ${inc.id}`);
    store.save();
    res.json(inc, 201);
  }, 'post');

  // ------------------------------------------------------------------ backups
  R(read, '/backups/summary', async (req, res) => res.json({ ...backup.summary(), threeTwoOne: await backup.threeTwoOne() }));
  R(read, '/backups/policies', async (req, res) => res.json(d().backupPolicies));
  const policySchema = {
    name: { type: 'string', required: true, min: 3, max: 100 }, description: { type: 'string', max: 400 },
    targetTypes: { type: 'stringArray', maxItems: 20, default: [], custom: (v) => { if (v.some((t) => !ASSET_TYPES.includes(t))) throw new Error(`items must be one of: ${ASSET_TYPES.join(', ')}`); } },
    frequencyMinutes: { type: 'int', required: true, min: 1, max: 525600 }, retentionDays: { type: 'int', required: true, min: 1, max: 3650 },
    offsiteReplication: { type: 'boolean', default: true }, status: { type: 'enum', values: ['ACTIVE', 'PAUSED'], default: 'ACTIVE' },
  };
  R(cfg, '/backups/policies', async (req, res) => {
    const b = validate(req.body, policySchema);
    const p = { id: uid('pol'), encryption: 'AES-256-GCM', description: '', ...b };
    d().backupPolicies.push(p);
    rec(req, 'CREATE_POLICY', `Policy ${p.name}`);
    store.save();
    res.json(p, 201);
  }, 'post');
  R(cfg, '/backups/policies/:id', async (req, res) => {
    const p = byId(d().backupPolicies, req.params.id, 'Policy');
    Object.assign(p, validate(req.body, policySchema, { partial: true }));
    rec(req, 'UPDATE_POLICY', `Policy ${p.name}`);
    store.save();
    res.json(p);
  }, 'put');
  R(cfg, '/backups/policies/:id', async (req, res) => {
    const p = byId(d().backupPolicies, req.params.id, 'Policy');
    const used = d().assets.filter((a) => a.backupPolicyId === p.id);
    if (used.length) throw conflict(`Policy is assigned to ${used.length} asset(s), for example "${used[0].name}". Reassign them first.`);
    d().backupPolicies = d().backupPolicies.filter((x) => x.id !== p.id);
    rec(req, 'DELETE_POLICY', `Policy ${p.name}`);
    store.save();
    res.json({ success: true });
  }, 'delete');

  R(read, '/backups/jobs', async (req, res) => {
    let list = d().backupJobs;
    if (req.query.status) list = list.filter((j) => j.status === req.query.status);
    if (req.query.assetId) list = list.filter((j) => j.assetId === req.query.assetId);
    const limit = num(req.query.limit, 100, 1, 500); const offset = num(req.query.offset, 0, 0, 100000);
    res.setHeader('X-Total-Count', String(list.length));
    res.json(list.slice(offset, offset + limit).map(backup.jobView));
  });
  R(read, '/backups/jobs/:id', async (req, res) => res.json(backup.jobView(byId(d().backupJobs, req.params.id, 'Backup job'))));
  R(cfg, '/backups/school-record-sets', async (_req, res) => res.json(SCHOOL_BACKUP_SETS.map((key) => ({ key, label: key.replace(/[A-Z]/g, (m) => ` ${m}`).replace(/^./, (m) => m.toUpperCase()), rows: Array.isArray(d()[key]) ? d()[key].length : Object.keys(d()[key] || {}).length }))));
  R(cfg, '/backups/jobs/:id/contents', async (req, res) => {
    const job = byId(d().backupJobs, req.params.id, 'Backup job');
    const payload = await backup.readPlatformJob(job);
    const source = payload.records || payload;
    const records = Object.fromEntries(SCHOOL_BACKUP_SETS.filter((k) => Object.hasOwn(source, k)).map((k) => [k, source[k]]));
    const selectedRecordSets = (payload.selectedRecordSets || Object.keys(records)).filter((k) => Object.hasOwn(records, k));
    res.json({ format: payload.format || 'MOAUM-FULL-SNAPSHOT', createdAt: payload.createdAt || job.completedTime, selectedRecordSets, records, monitoring: payload.__moaumMonitoring || null });
  });
  R(cfg, '/backups/jobs/:id/monitoring', async (req, res) => {
    const job = byId(d().backupJobs, req.params.id, 'Backup job');
    const payload = await backup.readPlatformJob(job);
    const monitoring = payload.__moaumMonitoring || payload.monitoring || null;
    if (!monitoring) throw notFound('Monitoring snapshot in backup');
    res.json({ jobId: job.id, createdAt: payload.createdAt || job.completedTime, monitoring });
  });
  R(cfg, '/backups/jobs/:id/monitoring.csv', async (req, res) => {
    const job = byId(d().backupJobs, req.params.id, 'Backup job');
    const payload = await backup.readPlatformJob(job);
    const snapshot = payload.__moaumMonitoring || payload.monitoring;
    if (!snapshot) throw notFound('Monitoring snapshot in backup');
    const rows = [];
    const add = (timestamp, source, assetId, assetName, metric, value, unit = '', status = '') => { if (value != null && Number.isFinite(Number(value))) rows.push({ timestamp: timestamp ? new Date(timestamp).toISOString() : '', source, assetId: assetId || '', assetName: assetName || '', metric, value, unit, status: status || '' }); };
    for (const sample of snapshot.requestHistoryRaw || snapshot.requestHistory || []) {
      const at = sample.at ?? sample.t;
      add(at, 'APPLICATION', 'MOAUM_APPLICATION', 'MOAUM Application', 'requests', sample.count ?? sample.requestsPerSecond, sample.count != null ? 'requests/minute' : 'requests/second');
      add(at, 'APPLICATION', 'MOAUM_APPLICATION', 'MOAUM Application', 'errors', sample.errors ?? sample.errorRatePercent, sample.errors != null ? 'errors/minute' : 'percent');
      const latency = sample.latencyCount ? sample.latencyTotal / sample.latencyCount : sample.averageLatencyMs;
      add(at, 'APPLICATION', 'MOAUM_APPLICATION', 'MOAUM Application', 'averageLatencyMs', latency, 'ms');
    }
    for (const sample of snapshot.databaseSamples || []) {
      add(sample.t, 'DATABASE', 'MOAUM_DATABASE', 'MOAUM Database', 'fileBytes', sample.fileBytes, 'bytes');
      add(sample.t, 'DATABASE', 'MOAUM_DATABASE', 'MOAUM Database', 'recordCount', sample.recordCount, 'records');
      add(sample.t, 'DATABASE', 'MOAUM_DATABASE', 'MOAUM Database', 'collectionCount', sample.collectionCount, 'collections');
    }
    for (const sample of snapshot.hostNetwork?.history || []) {
      for (const [name, rate] of Object.entries(sample.rates || {})) {
        add(sample.timestamp, 'NETWORK', name, name, 'rxBytesPerSec', rate.rxBytesPerSec, 'bytes/second');
        add(sample.timestamp, 'NETWORK', name, name, 'txBytesPerSec', rate.txBytesPerSec, 'bytes/second');
        add(sample.timestamp, 'NETWORK', name, name, 'rxPacketsPerSec', rate.rxPacketsPerSec, 'packets/second');
        add(sample.timestamp, 'NETWORK', name, name, 'txPacketsPerSec', rate.txPacketsPerSec, 'packets/second');
      }
      for (const [name, counters] of Object.entries(sample.interfaces || {})) {
        for (const [metric, unit] of [['rxBytes','bytes'],['txBytes','bytes'],['rxPackets','packets'],['txPackets','packets'],['rxErrors','count'],['txErrors','count'],['rxDrops','count'],['txDrops','count']]) add(sample.timestamp, 'NETWORK', name, name, metric, counters[metric], unit);
      }
    }
    for (const asset of snapshot.assetTelemetry || []) {
      for (const sample of asset.history || asset.series || []) {
        const at = sample.t;
        for (const [metric, unit] of [['cpu','percent'],['memory','percent'],['disk','percent'],['network','KB/s'],['latency','ms'],['availability','percent']]) add(at, 'ASSET', asset.assetId, asset.name, metric, sample[metric], unit, sample.status);
      }
    }
    const columns = ['timestamp','source','assetId','assetName','metric','value','unit','status'].map((key) => ({ header: key, value: key }));
    rec(req, 'EXPORT_BACKUP_MONITORING', `Backup ${job.id}`, { rows: rows.length });
    res.download(`moaum-backup-${job.id}-monitoring.csv`, 'text/csv; charset=utf-8', toCsv(rows, columns));
  });

  R(cfg, '/backups/jobs/:id/contents/:set.csv', async (req, res) => {
    const job = byId(d().backupJobs, req.params.id, 'Backup job');
    const payload = await backup.readPlatformJob(job); const key = req.params.set;
    if (!SCHOOL_BACKUP_SETS.includes(key)) throw notFound('School record group in backup');
    const rows = (payload.records || payload)[key];
    if (rows === undefined) throw notFound('Record set in backup');
    const values = Array.isArray(rows) ? rows : [rows];
    const columns = [...new Set(values.flatMap((row) => Object.keys(row || {})))];
    const csv = columns.length ? toCsv(values, columns.map((header) => ({ header, value: (row) => row?.[header] }))) : 'value\r\n';
    rec(req, 'EXPORT_BACKUP_RECORDS', `Backup ${job.id}: ${key}`);
    res.download(`moaum-backup-${job.id}-${key}.csv`, 'text/csv; charset=utf-8', '\uFEFF' + csv);
  });
  R(ops, '/backups/jobs/trigger', async (req, res) => {
    const b = validate(req.body, { assetId: { type: 'string', required: true, max: 40 }, recordSets: { type: 'any', default: null, custom: (v) => { if (v != null && (!Array.isArray(v) || v.length > SCHOOL_BACKUP_SETS.length || v.some((k) => !SCHOOL_BACKUP_SETS.includes(k)))) throw new Error('contains an invalid school record group'); } } });
    const asset = byId(d().assets, b.assetId, 'Asset');
    if (b.recordSets?.length && asset.backup.mode !== 'PLATFORM') throw badRequest('School record selection is available for the University Portal platform asset only');
    const job = backup.startBackup(asset, { trigger: 'MANUAL', by: req.user.email, recordSets: b.recordSets?.length ? b.recordSets : null });
    rec(req, 'TRIGGER_BACKUP', `Backup ${job.id} for ${asset.name}`);
    res.json(backup.jobView(job), 202);
  }, 'post');
  R(ops, '/backups/jobs/:id/verify', async (req, res) => {
    const job = byId(d().backupJobs, req.params.id, 'Backup job');
    const r = await backup.verifyJob(job);
    rec(req, 'VERIFY_BACKUP', `Job ${job.id} (${job.assetName})`, { ok: r.ok });
    res.json({ ...r, job: backup.jobView(job) });
  }, 'post');
  R(cfg, '/backups/jobs/:id/restore', async (req, res) => {
    const job = byId(d().backupJobs, req.params.id, 'Backup job');
    const r = await backup.restoreJob(job);
    rec(req, 'RESTORE_BACKUP', `Job ${job.id} (${job.assetName})`, r.restoredTo ? { restoredTo: r.restoredTo } : undefined);
    res.json(r);
  }, 'post');
  R(cfg, '/backups/jobs/:id/restore-records', async (req, res) => {
    const job = byId(d().backupJobs, req.params.id, 'Backup job');
    const sets = req.body?.recordSets;
    if (sets != null && (!Array.isArray(sets) || sets.some((k) => !SCHOOL_BACKUP_SETS.includes(k)))) throw badRequest('Invalid school record selection');
    const r = await backup.restoreSchoolRecords(job, sets);
    rec(req, 'RESTORE_SCHOOL_RECORDS', `Job ${job.id}`, { recordSets: r.restoredSets.map((x) => x.key) });
    res.json(r);
  }, 'post');
  R(read, '/backups/repositories', async (req, res) => res.json(await backup.repositories({ includePath: isAdmin(req) })));

  // ------------------------------------------------------------------ recovery
  R(read, '/recovery/plans', async (req, res) => res.json(d().recoveryPlans.map(recovery.planView)));
  const planSchema = {
    name: { type: 'string', required: true, min: 3, max: 140 }, targetAssetId: { type: 'string', required: true, max: 40 },
    scenario: { type: 'string', max: 500, default: '' },
    steps: { type: 'any', required: true, custom: (steps) => {
      if (!Array.isArray(steps) || steps.length < 1 || steps.length > 20) throw new Error('must contain 1 to 20 steps');
      return steps.map((s, i) => {
        if (!s || !STEP_TYPES.includes(s.type)) throw new Error(`step ${i + 1}: type must be one of ${STEP_TYPES.join(', ')}`);
        const title = String(s.title || '').trim();
        if (title.length < 2 || title.length > 140) throw new Error(`step ${i + 1}: title must be 2-140 characters`);
        const out = { id: `s${i + 1}`, type: s.type, title, description: String(s.description || '').slice(0, 400) };
        if (s.webhookUrl) { if (s.type !== 'FAILOVER') throw new Error(`step ${i + 1}: only FAILOVER steps accept a webhook`); try { out.webhookUrl = httpUrl(String(s.webhookUrl)); } catch (e) { throw new Error(`step ${i + 1}: webhookUrl ${e.message}`); } }
        return out;
      });
    } },
  };
  R(cfg, '/recovery/plans', async (req, res) => {
    const b = validate(req.body, planSchema);
    byId(d().assets, b.targetAssetId, 'Target asset');
    const p = { id: uid('plan'), createdAt: nowIso(), ...b };
    d().recoveryPlans.push(p);
    rec(req, 'CREATE_RECOVERY_PLAN', `Plan ${p.name}`);
    store.save();
    res.json(recovery.planView(p), 201);
  }, 'post');
  R(cfg, '/recovery/plans/:id', async (req, res) => {
    const p = byId(d().recoveryPlans, req.params.id, 'Recovery plan');
    const b = validate(req.body, planSchema, { partial: true });
    if (b.targetAssetId) byId(d().assets, b.targetAssetId, 'Target asset');
    Object.assign(p, b);
    rec(req, 'UPDATE_RECOVERY_PLAN', `Plan ${p.name}`);
    store.save();
    res.json(recovery.planView(p));
  }, 'put');
  R(cfg, '/recovery/plans/:id', async (req, res) => {
    const p = byId(d().recoveryPlans, req.params.id, 'Recovery plan');
    if (d().recoveryRuns.some((r) => r.planId === p.id && r.status === 'RUNNING')) throw conflict('This plan is currently running');
    d().recoveryPlans = d().recoveryPlans.filter((x) => x.id !== p.id);
    rec(req, 'DELETE_RECOVERY_PLAN', `Plan ${p.name}`);
    store.save();
    res.json({ success: true });
  }, 'delete');
  R(ops, '/recovery/execute', async (req, res) => {
    const b = validate(req.body, { planId: { type: 'string', required: true, max: 40 }, reason: { type: 'string', max: 500 }, mode: { type: 'enum', values: ['DRILL', 'LIVE'], default: 'DRILL' } });
    if (b.mode === 'LIVE' && !isAdmin(req)) throw new HttpError(403, 'FORBIDDEN', 'Only administrators can run a LIVE recovery');
    const run = recovery.execute(b.planId, { reason: b.reason, mode: b.mode, by: req.user.email });
    rec(req, b.mode === 'LIVE' ? 'EXECUTE_RECOVERY_LIVE' : 'EXECUTE_RECOVERY_DRILL', `Plan ${run.planName} (run ${run.id})`, b.reason ? { reason: b.reason } : undefined);
    res.json(run, 202);
  }, 'post');
  R(read, '/recovery/runs', async (req, res) => res.json(d().recoveryRuns.slice(0, num(req.query.limit, 50, 1, 200))));
  R(read, '/recovery/runs/:id', async (req, res) => res.json(byId(d().recoveryRuns, req.params.id, 'Recovery run')));
  R(read, '/recovery/summary', async (req, res) => res.json(recovery.summary()));

  // ------------------------------------------------------------------ audit
  R(auditRead, '/audit', async (req, res) => {
    const r = audit.list({ limit: num(req.query.limit, 100, 1, 500), offset: num(req.query.offset, 0, 0, 1e6), action: req.query.action, user: req.query.user, result: req.query.result, q: req.query.q });
    res.json({ ...r, actions: audit.actions() });
  });
  R(auditRead, '/audit/verify', async (req, res) => res.json(audit.verify()));

  // ------------------------------------------------------------------ reports
  const minutes = (a, b) => (Date.parse(b) - Date.parse(a)) / 60000;
  R(read, '/reports/summary', async (req, res) => {
    const st = systemStatus(); const bs = backup.summary(); const rs = recovery.summary();
    const since = Date.now() - 30 * 86400e3;
    const inc30 = d().incidents.filter((i) => Date.parse(i.detectedAt) >= since);
    const resolved = inc30.filter((i) => i.resolvedAt);
    const mttr = resolved.length ? round(resolved.reduce((n, i) => n + minutes(i.detectedAt, i.resolvedAt), 0) / resolved.length, 1) : null;
    const monitored = d().assets.filter((a) => a.monitoringEnabled && a.check?.type !== 'NONE');
    res.json({
      generatedAt: nowIso(), universityName: d().settings.universityName, generatedBy: req.user.email, status: st,
      availability: { averageUptimePercent: monitored.some((a) => Number.isFinite(a.uptime)) ? round(monitored.filter((a) => Number.isFinite(a.uptime)).reduce((n, a) => n + a.uptime, 0) / monitored.filter((a) => Number.isFinite(a.uptime)).length, 3) : null, perAsset: monitored.map((a) => ({ id: a.id, name: a.name, criticality: a.criticality, status: a.status, uptime: a.uptime })) },
      incidents: { last30d: inc30.length, open: d().incidents.filter((i) => i.status !== 'RESOLVED').length, resolvedLast30d: resolved.length, mttrMinutes: mttr, openList: d().incidents.filter((i) => i.status !== 'RESOLVED').map((i) => ({ id: i.id, title: i.title, severity: i.severity, status: i.status, detectedAt: i.detectedAt })) },
      backups: { successRate: bs.successRate, jobsLast30d: bs.jobsLast30d, failedLast30d: bs.failedLast30d, rpo: bs.rpo, threeTwoOne: await backup.threeTwoOne(), encryption: bs.encryption },
      recovery: { ...rs, plans: d().recoveryPlans.map(recovery.planView).map((p) => ({ id: p.id, name: p.name, target: p.targetAssetName, rto: p.targetRto, lastTested: p.lastTested, successRate: p.successRate })) },
    });
  });

  const CSV = {
    assets: { cols: [['id', 'id'], ['name', 'name'], ['type', 'type'], ['environment', 'environment'], ['criticality', 'criticality'], ['status', 'status'], ['ipAddress', 'ipAddress'], ['hostname', 'hostname'], ['owner', 'owner'], ['department', 'department'], ['rpoMinutes', 'rpoMinutes'], ['rtoMinutes', 'rtoMinutes'], ['uptimePercent', 'uptime'], ['cpuUsage', 'cpuUsage'], ['memoryUsage', 'memoryUsage'], ['diskUsage', 'diskUsage'], ['lastChecked', 'lastChecked'], ['monitoringEnabled', 'monitoringEnabled'], ['backupEnabled', 'backupEnabled']], rows: () => d().assets },
    incidents: { cols: [['id', 'id'], ['title', 'title'], ['severity', 'severity'], ['status', 'status'], ['affectedAsset', 'affectedAssetName'], ['detectedAt', 'detectedAt'], ['resolvedAt', 'resolvedAt'], ['assignedTo', 'assignedTo'], ['rootCause', 'rootCause'], ['impact', 'impact']], rows: incidentList },
    alerts: { cols: [['id', 'id'], ['asset', 'assetName'], ['metric', 'metric'], ['severity', 'severity'], ['status', 'status'], ['message', 'message'], ['timestamp', 'timestamp'], ['resolvedAt', 'resolvedAt']], rows: () => d().alerts },
    backups: { cols: [['id', 'id'], ['asset', 'assetName'], ['policy', 'policyName'], ['mode', 'mode'], ['trigger', 'trigger'], ['status', 'status'], ['startTime', 'startTime'], ['completedTime', 'completedTime'], ['sizeBytes', 'sizeBytes'], ['checksum', 'checksum'], ['verification', 'verificationStatus'], ['offsite', 'offsiteStatus'], ['error', 'error']], rows: () => d().backupJobs },
    recovery: { cols: [['id', 'id'], ['plan', 'planName'], ['targetAsset', 'targetAsset'], ['mode', 'mode'], ['status', 'status'], ['startTime', 'startTime'], ['durationSeconds', 'durationSeconds'], ['rtoMinutes', 'rtoMinutes'], ['rtoMet', 'rtoMet'], ['executedBy', 'executedBy'], ['reason', 'reason']], rows: () => d().recoveryRuns },
    audit: { perm: 'audit.read', cols: [['seq', 'seq'], ['timestamp', 'timestamp'], ['user', 'user'], ['role', 'role'], ['action', 'action'], ['resource', 'resource'], ['ipAddress', 'ipAddress'], ['result', 'result'], ['hash', 'hash']], rows: () => d().auditLogs.slice().reverse() },
  };
  R(read, '/reports/:file', async (req, res) => {
    const m = /^([a-z]+)\.csv$/.exec(req.params.file);
    const def = m && CSV[m[1]];
    if (!def) throw notFound('Report');
    if (def.perm && !can(req.user.role, def.perm)) throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to export this report');
    const csv = toCsv(def.rows(), def.cols.map(([header, value]) => ({ header, value })));
    rec(req, 'EXPORT_REPORT', `${m[1]}.csv`);
    res.download(`campusresilience-${m[1]}-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv; charset=utf-8', '﻿' + csv);
  });

  // ------------------------------------------------------------------ settings
  const settingsView = (req) => { const { webhookUrl, ...rest } = d().settings; return { ...rest, webhookConfigured: !!webhookUrl, ...(isAdmin(req) ? { webhookUrl } : {}) }; };
  R(read, '/settings', async (req, res) => res.json(settingsView(req)));
  const tz = (v) => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return v; } catch { throw new Error('must be a valid IANA time zone, e.g. Africa/Lagos'); } };
  const thr = { type: 'number', min: 1, max: 100 };
  R(cfg, '/settings', async (req, res) => {
    const b = validate(req.body, {
      universityName: { type: 'string', min: 2, max: 120 }, timeZone: { type: 'string', max: 64, custom: tz },
      notificationEmail: { type: 'string', max: 254, pattern: EMAIL, patternMessage: 'must be a valid email address' },
      webhookUrl: { type: 'string', max: 500, custom: (v) => (v ? httpUrl(v) : v) }, autoRemediationEnabled: { type: 'boolean' }, maintenanceMode: { type: 'boolean' },
      maintenanceWindow: { type: 'string', max: 120 }, retentionDaysDefault: { type: 'int', min: 1, max: 3650 }, backupScheduleMinutes: { type: 'int', min: 1, max: 1440 }, thresholds: { type: 'any' },
    }, { partial: true });
    if ('webhookUrl' in req.body && req.body.webhookUrl === '') b.webhookUrl = '';
    if ('notificationEmail' in req.body && req.body.notificationEmail === '') b.notificationEmail = '';
    if (b.thresholds) {
      const t = validate(req.body.thresholds, { cpuWarn: thr, cpuCrit: thr, memWarn: thr, memCrit: thr, diskWarn: thr, diskCrit: thr, slowResponseMs: { type: 'int', min: 100, max: 60000 } }, { partial: true });
      const m = { ...d().settings.thresholds, ...t };
      for (const k of ['cpu', 'mem', 'disk']) if (m[`${k}Warn`] >= m[`${k}Crit`]) throw badRequest('Validation failed', { thresholds: `${k} warning must be lower than critical` });
      b.thresholds = m;
    }
    const changed = Object.keys(b);
    Object.assign(d().settings, b);
    rec(req, 'UPDATE_SETTINGS', 'System settings', changed);
    store.save();
    res.json(settingsView(req));
  }, 'put');
  R(cfg, '/settings/test-webhook', async (req, res) => {
    try { await notifier.test(); } catch (e) { rec(req, 'TEST_WEBHOOK', 'Notification webhook', e.message); throw new HttpError(502, 'WEBHOOK_FAILED', `Webhook test failed: ${e.message}`); }
    rec(req, 'TEST_WEBHOOK', 'Notification webhook');
    res.json({ ok: true });
  }, 'post');

  // ------------------------------------------------------------------ system
  R(read, '/system/info', async (req, res) => {
    const warnings = [];
    const repos = await backup.repositories();
    const t = await backup.threeTwoOne();
    if (t.hints.length) warnings.push(...t.hints);
    for (const r of repos.filter((x) => x.mode === 'REAL')) for (const w of r.warnings) warnings.push(`${r.name}: ${w}`);

    if (!d().settings.webhookUrl) warnings.push('No notification webhook configured: alerts are visible in the UI only.');
    const info = {
      version: config.version, node: process.version, uptimeSeconds: Math.round(process.uptime()), sampleIntervalSec: config.sampleIntervalSec,
      environment: config.env, warnings, counts: { assets: d().assets.length, users: auth.users().length, auditEntries: d().auditLogs.length },
    };
    if (isAdmin(req)) info.admin = { dataDir: config.dataDir, backupKey: backup.keyInfo(), securityHeaders: Object.keys(SECURITY_HEADERS).length };
    res.json(info);
  });
}

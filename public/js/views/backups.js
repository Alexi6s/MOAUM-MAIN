import { esc, icon, badge, statusBadge, bar, fmtBytes, fmtMinutes, fmtDateTime, fmtDuration, timeAgo, fmtPct, empty, openModal, confirmDialog, toast, errMsg, formData, busy } from '../ui.js';
import { can } from '../state.js';
import { areaChart, legend } from '../charts.js';

const TYPES = ['SERVER', 'DATABASE', 'APPLICATION', 'WEBSITE', 'API', 'FIREWALL', 'STORAGE', 'ROUTER'];
const PORTAL_GROUPS = {
  STUDENTS: ['students','applications','issuedSchoolIds','enrolments','enrolmentHistory','attendance','results','examSchedules','courses','invoices','payments','paymentReconciliations','hostelApplications','hostelAssignments','libraryLoans'],
  STAFF: ['staff','staffInvitations','courses','examSchedules','messages','emailOutbox'],
  PARENTS: ['parents','parentStudentLinks','messages'],
};
let status = ''; let limit = 50; let total = 0; let storage = null; let databaseMonitoring = null; let backupChartStops = [];

const dur = (j) => (j.completedTime ? fmtDuration((Date.parse(j.completedTime) - Date.parse(j.startTime)) / 1000) : '...');
const verTone = (v) => (v === 'VERIFIED' ? 'ok' : v === 'FAILED' ? 'crit' : 'neutral');

export default {
  pollMs: 5000,
  async load({ D, api }) {
    const [sumR, policiesR, reposR, jobsR, assetsR, setsR, storageR, databaseR, peerR] = await Promise.allSettled([
      api.get('/backups/summary'), api.get('/backups/policies'), api.get('/backups/repositories'),
      api.getWithTotal(`/backups/jobs?limit=${limit}${status ? `&status=${status}` : ''}`), api.get('/assets'), can('config.write') ? api.get('/backups/school-record-sets') : Promise.resolve([]), api.get('/storage/overview'), api.get('/database/overview?range=24h').catch(() => null), api.get('/offsite/connection'),
    ]);
    const val = (r, fallback) => r.status === 'fulfilled' ? r.value : fallback;
    const sum = val(sumR, { successRate: null, jobsLast30d: 0, failedLast30d: 0, running: 0, encryption: { fingerprint: 'Unavailable', source: 'unknown' }, rpo: { percent: null, compliant: 0, measurable: 0, assets: [] }, threeTwoOne: { compliant: false, copies: 0, distinctMedia: 0, offsiteCopy: false, hints: [] } });
    sum.rpo ||= { percent: null, compliant: 0, measurable: 0, assets: [] }; sum.rpo.assets ||= [];
    sum.threeTwoOne ||= { compliant: false, copies: 0, distinctMedia: 0, offsiteCopy: false, hints: [] }; sum.threeTwoOne.hints ||= [];
    const jobs = val(jobsR, { rows: [], total: 0 });
    Object.assign(D, { bsum: sum, policies: val(policiesR, []), repos: val(reposR, []), jobs: jobs.rows || [], assets: val(assetsR, []), schoolRecordSets: val(setsR, []), offsitePeer: val(peerR, { status: 'NOT_CONNECTED' }) }); storage = val(storageR, null); databaseMonitoring = val(databaseR, null); total = jobs.total || 0;
  },

  render({ D }) {
    const s = D.bsum; const t = s.threeTwoOne;
    const mark = (ok) => (ok ? `<span class="ok">${icon('checkCircle', 16)}</span>` : `<span class="warn">${icon('alert', 16)}</span>`);
    return `<div class="page-head"><div><h1>Database & Backup Recovery</h1><p>Database health and historical metrics, encrypted backups, repository inventory, verification and recovery operations</p></div>
      <div class="actions">${can('ops.write') ? `<button class="btn primary" data-action="backup-now">${icon('play')} Back up now</button>` : ''}${can('ops.write') && D.offsitePeer?.status !== 'NOT_CONNECTED' ? `<button class="btn" data-action="replicate-offsite">${icon('refresh')} Replicate now</button>` : ''}<button class="btn" data-action="export">${icon('download')} Export CSV</button></div></div>

    <div class="card"><div class="card-head"><div><h2>Measured dual-site storage</h2><p>Live filesystem capacity and actual encrypted backup usage. Planned and virtual storage targets have been removed.</p></div>${badge(storage?.siteB?.status === 'CONNECTED' ? 'SITE B VERIFIED' : 'SITE B NOT CONNECTED', storage?.siteB?.status === 'CONNECTED' ? 'ok' : 'warn')}</div>
      <div class="grid c2"><div><div class="fw6 small">Site A physical filesystem</div>${storage?.physical?.totalBytes ? `<div class="mono mt-1">${esc(fmtBytes(storage.physical.usedBytes))} used / ${esc(fmtBytes(storage.physical.totalBytes))} total</div><div class="tiny muted">${storage.physical.utilizationPercent}% utilization · ${esc(fmtBytes(storage.physical.availableBytes))} available</div>${bar(storage.physical.utilizationPercent, storage.physical.state==='CRITICAL'?'crit':storage.physical.state==='WARNING'?'warn':'cyan')}` : '<div class="tiny muted">Physical capacity measurement unavailable</div>'}</div><div><div class="fw6 small">Site B physical filesystem</div><div class="mono mt-1">${storage?.siteB?.physical?.totalBytes ? `${esc(fmtBytes(storage.siteB.physical.usedBytes))} used / ${esc(fmtBytes(storage.siteB.physical.totalBytes))} total` : 'NOT CONNECTED — no authenticated measurement'}</div><div class="tiny muted">${esc(storage?.offsite?.status || 'NOT_CONNECTED')} · Last sync: ${storage?.siteB?.lastSyncAt ? esc(fmtDateTime(storage.siteB.lastSyncAt)) : 'unknown'} · Recovery points: ${storage?.siteB?.recoveryPoints ?? 'unknown'}</div></div></div>
      <div class="grid c3 mt-3"><div class="item"><div class="tiny muted fw6">SITE A BACKUP DATA STORED</div><div class="mono h-sm fw6 mt-1">${esc(fmtBytes(storage?.backupUsage?.siteA?.usedBytes ?? 0))}</div><div class="tiny muted">${storage?.backupUsage?.siteA?.backupCount ?? 0} repository jobs · measured primary repository</div></div><div class="item"><div class="tiny muted fw6">SITE B REPORTED USAGE</div><div class="mono h-sm fw6 mt-1">${storage?.siteB?.status === 'CONNECTED' && storage?.siteB?.usedBytes != null ? esc(fmtBytes(storage.siteB.usedBytes)) : 'UNKNOWN'}</div><div class="tiny muted">Authenticated Site B object repository measurement</div></div><div class="item"><div class="tiny muted fw6">SAME-HOST MIRROR DATA</div><div class="mono h-sm fw6 mt-1">${storage?.backupUsage?.localMirror?.usedBytes == null ? '—' : esc(fmtBytes(storage.backupUsage.localMirror.usedBytes))}</div><div class="tiny muted">Local mirror only; not a separate failure domain</div></div></div>
      <div class="tiny muted mt-2">Physical capacity is measured from the actual filesystem. The Site B figures are shown only after authenticated peer reporting. A same-host mirror is not represented as off-site protection.</div></div>

    <div class="card"><div class="card-head"><div><h2>Database monitoring</h2><p>Database footprint, record growth and registered database endpoint health. Database monitoring is managed on this page.</p></div>${badge('DATABASE WORKSPACE', 'ok')}</div>
      <div class="grid c4"><div class="item"><div class="tiny muted fw6">MOAUM DATABASE FILE</div><div class="mono h-sm fw6 mt-1">${databaseMonitoring?.database?.fileBytes == null ? '—' : esc(fmtBytes(databaseMonitoring.database.fileBytes))}</div><div class="tiny muted">Measured file size</div></div><div class="item"><div class="tiny muted fw6">DATABASE RECORDS</div><div class="mono h-sm fw6 mt-1">${databaseMonitoring?.database?.recordCount ?? '—'}</div><div class="tiny muted">Across ${databaseMonitoring?.database?.collectionCount ?? '—'} collections</div></div><div class="item"><div class="tiny muted fw6">DATABASE ASSETS</div><div class="mono h-sm fw6 mt-1">${databaseMonitoring?.assets?.length ?? 0}</div><div class="tiny muted">Registered external database endpoints</div></div><div class="item"><div class="tiny muted fw6">LAST DATABASE UPDATE</div><div class="mono small fw6 mt-1">${databaseMonitoring?.database?.lastModified ? esc(fmtDateTime(databaseMonitoring.database.lastModified)) : '—'}</div><div class="tiny muted">Latest measured file modification</div></div></div>
      <div class="grid c2 mt-3"><div><h3 class="small">Database file size history</h3><div id="database-size-chart" class="chart"></div></div><div><h3 class="small">Database record growth</h3><div id="database-records-chart" class="chart"></div></div></div>
      <section class="card flush mt-3"><div class="card-head"><div><h3>Registered database endpoints</h3><p>Availability and response latency from configured database probes.</p></div></div><div class="table-wrap"><table><thead><tr><th>Database</th><th>Health</th><th>CPU</th><th>Memory</th><th>Disk</th><th>Latency</th><th>Last sample</th></tr></thead><tbody>${(databaseMonitoring?.assets || []).map((asset) => `<tr><td><div class="fw6">${esc(asset.name)}</div><div class="tiny muted">${esc(asset.hostname || asset.ipAddress || 'No endpoint configured')} · ${esc(asset.telemetrySource || 'NONE')}</div></td><td>${statusBadge(asset.status)}</td><td class="mono">${asset.cpuUsage == null ? '—' : `${Number(asset.cpuUsage).toFixed(1)}%`}</td><td class="mono">${asset.memoryUsage == null ? '—' : `${Number(asset.memoryUsage).toFixed(1)}%`}</td><td class="mono">${asset.diskUsage == null ? '—' : `${Number(asset.diskUsage).toFixed(1)}%`}</td><td class="mono">${asset.latencyMs == null ? '—' : `${Number(asset.latencyMs).toFixed(0)} ms`}</td><td class="tiny muted">${asset.lastChecked ? esc(timeAgo(asset.lastChecked)) : 'No sample'}</td></tr>`).join('') || `<tr><td colspan="7">${empty('No registered database endpoints', 'Register a DATABASE asset in Infrastructure Assets to monitor its availability and latency here.')}</td></tr>`}</tbody></table></div></section>
      <div class="grid c1 mt-3"><div><h3 class="small">Database endpoint latency history</h3><div id="database-asset-latency-chart" class="chart"></div></div></div>
      <p class="tiny muted mt-2">The platform database file and record metrics are measured directly. External database CPU, memory, query rate, locks and connection-pool metrics require a configured database exporter/agent; TCP probes provide reachability and connection latency only. Full-platform backups preserve database and all other retained monitoring history in the encrypted archive.</p></div>

    <div class="grid c4">
      <div class="card"><div class="tiny muted fw6">SUCCESS RATE (30 DAYS)</div><div class="mono h-md fw6 mt-2 ${s.successRate == null ? '' : s.successRate >= 95 ? 'ok' : s.successRate >= 80 ? 'warn' : 'crit'}">${esc(fmtPct(s.successRate))}</div><div class="tiny muted">${s.jobsLast30d} jobs, ${s.failedLast30d} failed</div></div>
      <div class="card"><div class="tiny muted fw6">RPO COMPLIANCE</div><div class="mono h-md fw6 mt-2 ${s.rpo.percent == null ? '' : s.rpo.percent >= 95 ? 'ok' : 'warn'}">${esc(fmtPct(s.rpo.percent))}</div><div class="tiny muted">${s.rpo.compliant} of ${s.rpo.measurable} assets within RPO</div></div>
      <div class="card"><div class="tiny muted fw6">RUNNING NOW</div><div class="mono h-md fw6 mt-2">${s.running}</div><div class="tiny muted">${s.running ? 'Auto-refreshing' : 'Scheduler checks every 10 seconds'}</div></div>
      <div class="card"><div class="tiny muted fw6">ENCRYPTION KEY</div><div class="mono fw6 mt-2">${esc(s.encryption.fingerprint)}</div><div class="tiny muted">Source: ${esc(s.encryption.source === 'env' ? 'environment variable' : 'data/.backup.key')}. Keep a copy safe.</div></div></div>

    <div class="card"><div class="card-head"><div><h2>3-2-1 backup rule</h2><p>Three copies, two media, one off-site. Evaluated on real repositories only.</p></div>${t.compliant ? badge('COMPLIANT', 'ok') : badge('ACTION NEEDED', 'warn')}</div>
      <div class="grid c3"><div class="item"><div class="flex between center"><span class="muted small">Copies of each backup</span><span class="mono fw6">${t.copies}</span></div>${mark(t.copies >= 3)}</div>
      <div class="item"><div class="flex between center"><span class="muted small">Distinct storage volumes</span><span class="mono fw6">${t.distinctMedia}</span></div>${mark(t.distinctMedia >= 2)}</div>
      <div class="item"><div class="flex between center"><span class="muted small">Off-site copy</span><span class="mono fw6">${t.offsiteCopy ? 'Yes' : 'No'}</span></div>${mark(t.offsiteCopy)}</div></div>
      ${t.hints.length ? `<div class="stack mt-3">${t.hints.map((h) => `<div class="banner warn">${icon('info')} ${esc(h)}</div>`).join('')}</div>` : ''}</div>

    <div><h2 class="h-sm mb-2">Backup repositories</h2><div class="grid c3">${D.repos.map((r) => `<div class="card stack">
      <div class="flex between center wrap gap-2"><span class="fw6 small">${esc(r.name)}</span><span>${statusBadge(r.status)}</span></div>
      <div class="kv"><div><span class="k">Type</span><span class="v small">${esc(r.type)}</span></div><div><span class="k">Mode</span><span class="v">${badge(r.mode)}</span></div>
      <div><span class="k">Stored</span><span class="v mono">${esc(fmtBytes(r.backupBytes))} (${r.backupCount} jobs)</span></div>
      <div><span class="k">Volume free</span><span class="v mono">${r.freeBytes != null ? esc(fmtBytes(r.freeBytes)) + ' / ' + esc(fmtBytes(r.totalBytes)) : '-'}</span></div></div>
      <div><div class="flex between tiny muted"><span>Volume utilisation</span><span class="mono">${r.utilizationPercent ?? '-'}%</span></div>${bar(r.utilizationPercent ?? 0, (r.utilizationPercent ?? 0) >= 90 ? 'crit' : 'cyan')}</div>
      ${r.path ? `<div class="code">${esc(r.path)}</div>` : ''}
      ${(r.warnings || []).map((w) => `<div class="tiny warn">${icon('alert', 12)} ${esc(w)}</div>`).join('')}
      <div class="tiny muted">Immutable (WORM): ${r.immutable ? 'yes' : 'no, files are write-protected'} - last verified ${esc(r.lastAudit ? timeAgo(r.lastAudit) : 'never')}</div></div>`).join('')}</div></div>

    <div class="card flush"><div class="card-head"><h2>Backup policies</h2>${can('config.write') ? `<button class="btn sm" data-action="policy-new">${icon('plus', 14)} New policy</button>` : ''}</div>
      <div class="table-wrap"><table><thead><tr><th>Policy</th><th>Applies to</th><th>Frequency</th><th>Retention</th><th>Off-site</th><th>Status</th><th></th></tr></thead><tbody>
      ${D.policies.map((p) => `<tr><td><div class="fw6">${esc(p.name)}</div><div class="sub">${esc(p.description || '')}</div></td><td class="small">${(p.targetTypes || []).length ? esc(p.targetTypes.join(', ')) : '<span class="muted">Explicit assignment only</span>'}</td><td class="nowrap">Every ${esc(fmtMinutes(p.frequencyMinutes))}</td><td>${p.retentionDays} d</td><td>${p.offsiteReplication ? badge('YES', 'ok') : badge('NO', 'neutral')}</td><td>${badge(p.status)}</td>
      <td class="right nowrap">${can('config.write') ? `<button class="btn sm ghost" data-action="policy-edit" data-id="${esc(p.id)}" aria-label="Edit">${icon('edit', 14)}</button><button class="btn sm ghost" data-action="policy-del" data-id="${esc(p.id)}" aria-label="Delete">${icon('trash', 14)}</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>

    <div class="card flush"><div class="card-head"><h2>RPO status per asset</h2></div><div class="table-wrap"><table><thead><tr><th>Asset</th><th>Source</th><th>Target RPO</th><th>Last successful backup</th><th>Status</th></tr></thead><tbody>
      ${s.rpo.assets.length ? s.rpo.assets.map((r) => `<tr><td class="fw6">${esc(r.assetName)}</td><td>${badge(r.mode)}</td><td>${esc(fmtMinutes(r.rpoMinutes))}</td><td>${r.lastSuccess ? esc(fmtDateTime(r.lastSuccess)) + ` <span class="sub">(${esc(timeAgo(r.lastSuccess))})</span>` : 'never'}</td><td>${r.status === 'NA' ? badge('N/A', 'neutral') : badge(r.status)}</td></tr>`).join('') : `<tr><td colspan="5">${empty('No backup-enabled assets', 'Enable a backup source on an asset to start protecting it.')}</td></tr>`}</tbody></table></div></div>

    <div class="card flush"><div class="card-head"><h2>Backup runs & verification</h2><select data-filter="status" aria-label="Filter by status"><option value="">All statuses</option>${['SUCCESS', 'FAILED', 'RUNNING'].map((x) => `<option ${status === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
      <div class="table-wrap"><table><thead><tr><th>Asset / job</th><th>Backup scope</th><th>Policy</th><th>Mode</th><th>Started</th><th>Size</th><th>Off-site copy</th><th>Monitoring snapshot</th><th>Verification</th><th>Status</th></tr></thead><tbody>
      ${D.jobs.length ? D.jobs.map((j) => { const offsite = (j.files || []).some((f) => f.repoId === 'repo-offsite'); const scope = j.snapshotScope === 'FULL_PLATFORM' ? 'FULL PLATFORM' : j.snapshotScope === 'SELECTED_RECORD_SETS' ? 'SELECTED PORTAL DATA' : j.backupType; return `<tr class="click" data-action="job" data-id="${esc(j.id)}"><td><div class="fw6">${esc(j.assetName)}</div><div class="sub mono">${esc(j.id)} - ${esc(j.trigger)}</div></td><td>${badge(scope, j.snapshotScope === 'FULL_PLATFORM' ? 'ok' : 'neutral')}</td><td class="small">${esc(j.policyName)}</td><td>${badge(j.mode)}</td><td class="nowrap small">${esc(fmtDateTime(j.startTime))}<div class="sub">${esc(dur(j))}</div></td><td class="mono small">${esc(j.sizeFormatted)}</td><td>${offsite ? badge('IN REPOSITORY', 'ok') : j.offsiteStatus === 'FAILED' ? badge('FAILED', 'crit') : badge(j.offsiteStatus || 'NOT PLACED', 'neutral')}</td><td>${j.includesMonitoringSnapshot ? badge('INCLUDED', 'ok') : badge('SOURCE ONLY', 'neutral')}</td><td>${badge(j.expired ? 'EXPIRED' : j.verificationStatus, j.expired ? 'neutral' : verTone(j.verificationStatus))}</td><td>${j.status === 'RUNNING' ? '<span class="badge info"><span class="spinner sm"></span>RUNNING</span>' : badge(j.status)}</td></tr>`; }).join('') : `<tr><td colspan="10">${empty('No backup runs match')}</td></tr>`}</tbody></table></div>
      ${D.jobs.length < total ? `<div class="card-head"><span class="muted small">Showing ${D.jobs.length} of ${total}</span><button class="btn sm" data-action="more">Load more</button></div>` : ''}</div>`;
  },

  mount(root) {
    backupChartStops.forEach((stop) => stop?.()); backupChartStops = [];
    const history = databaseMonitoring?.databaseHistory || [];
    const assets = databaseMonitoring?.assets || [];
    const fmtX = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    const sizeEl = root.querySelector('#database-size-chart');
    const recordsEl = root.querySelector('#database-records-chart');
    const latencyEl = root.querySelector('#database-asset-latency-chart');
    if (sizeEl) backupChartStops.push(areaChart(sizeEl, { data: history, series: [{ key: 'fileSizeMB', label: 'Database file' }], unit: ' MB', decimals: 3, xFormat: fmtX }));
    if (recordsEl) backupChartStops.push(areaChart(recordsEl, { data: history, series: [{ key: 'recordCount', label: 'Records' }], unit: ' records', decimals: 0, xFormat: fmtX }));
    if (latencyEl) {
      const rows = assets.flatMap((asset) => (asset.series || []).map((sample) => ({ ...sample, assetId: asset.id, assetName: asset.name })));
      const grouped = new Map();
      for (const row of rows) { const key = row.t; const bucket = grouped.get(key) || { t: key, latency: [], }; if (row.latency != null) bucket.latency.push(row.latency); grouped.set(key, bucket); }
      const chartRows = [...grouped.values()].sort((a,b) => a.t-b.t).map((row) => ({ t: row.t, latency: row.latency.length ? row.latency.reduce((sum,v)=>sum+v,0)/row.latency.length : null }));
      backupChartStops.push(areaChart(latencyEl, { data: chartRows, series: [{ key: 'latency', label: 'Database endpoint latency' }], unit: ' ms', decimals: 0, xFormat: fmtX }));
    }
  },
  unmount() { backupChartStops.forEach((stop) => stop?.()); backupChartStops = []; },

  change(el, e, ctx) { if (el.dataset.filter === 'status') { status = el.value; limit = 50; ctx.reload(); } },

  async click(action, el, e, ctx) {
    const { D } = ctx;
    if (action === 'more') { limit += 50; ctx.reload(); }
    if (action === 'export') { try { await ctx.api.download('/reports/backups.csv'); } catch (x) { toast(errMsg(x), 'err'); } }
    if (action === 'backup-now') backupNow(ctx);
    if (action === 'replicate-offsite') { try { const r = await busy(el, () => ctx.api.post('/offsite/replicate')); toast(`Site B verified ${r.snapshotId} · ${r.kind} · ${r.chunkCount} chunks`); ctx.reload(); } catch (x) { toast(errMsg(x), 'err'); } }
    if (action === 'job') {
      const job = D.jobs.find((j) => j.id === el.dataset.id);
      if (job?.source === 'PLATFORM' && job.status === 'SUCCESS' && !job.expired && can('config.write')) viewJobContents(job, ctx);
      else jobDetail(job, ctx);
    }
    if (action === 'policy-new') policyForm(null, ctx);
    if (action === 'policy-edit') policyForm(D.policies.find((p) => p.id === el.dataset.id), ctx);
    if (action === 'policy-del') {
      const p = D.policies.find((x) => x.id === el.dataset.id);
      if (await confirmDialog({ title: 'Delete policy?', message: `"${p.name}" will be removed.`, confirmText: 'Delete', danger: true })) {
        try { await ctx.api.del(`/backups/policies/${p.id}`); toast('Policy deleted'); ctx.reload(); } catch (x) { toast(errMsg(x), 'err'); }
      }
    }
  },
};

function backupNow(ctx) {
  const list = (ctx.D.assets || []).filter((a) => a.backupEnabled && a.backup?.mode !== 'NONE').sort((a, b) => Number(b.backup?.mode === 'PLATFORM') - Number(a.backup?.mode === 'PLATFORM'));
  const school = (ctx.D.schoolRecordSets || []);
  openModal({
    title: 'Run an on-demand backup',
    body: list.length ? `<div class="field"><label for="bn-asset">1. Choose backup scope</label><select id="bn-asset">${list.some((a) => a.backup.mode === 'PLATFORM') ? `<option value="__FULL_PLATFORM__" data-mode="FULL_PLATFORM">Full platform backup — all MOAUM records + complete monitoring history</option>` : ''}${list.map((a) => `<option value="${esc(a.id)}" data-mode="${esc(a.backup.mode)}">${a.backup.mode === 'PLATFORM' ? 'Selected University Portal record groups' : `${esc(a.name)} (${esc(a.backup.mode === 'SIMULATED' ? 'simulated' : 'real')})`}</option>`).join('')}</select></div><div id="bn-school"><div class="field mt-3"><label for="bn-group">2. Choose portal records</label><select id="bn-group"><option value="ALL">All University Portal data</option><option value="STUDENTS">Student data</option><option value="STAFF">Staff data</option><option value="PARENTS">Parent data</option><option value="CUSTOM">Choose specific records…</option></select><span class="hint">Student data includes attendance, courses, results, exams and student finance. Parent data includes guardian accounts and links.</span></div><details id="bn-custom" class="mt-2"><summary class="fw6">Select individual record groups</summary><div class="form-grid mt-2">${school.map((x) => `<label class="check-row"><input type="checkbox" class="bn-set" value="${esc(x.key)}"><span>${esc(x.label)} <span class="muted">(${x.rows} records)</span></span></label>`).join('')}</div></details><p class="small muted">Portal backup is encrypted and verified. Its contents can be viewed before restoring.</p></div><p class="small muted">The offsite copy is compressed and encrypted; its actual stored size depends on the records.</p>` : empty('No backup-enabled assets', 'Enable a backup source on an asset first.'),
    footer: list.length ? '<button class="btn" data-modal-close>Cancel</button><button class="btn primary" data-action="go">Start backup</button>' : '<button class="btn" data-modal-close>Close</button>',
    onMount: (ctl) => {
      const select = ctl.$('#bn-asset'); const group = ctl.$('#bn-group');
      const update = () => { const mode = select?.selectedOptions[0]?.dataset.mode; const platform = mode === 'PLATFORM'; ctl.$('#bn-school')?.classList.toggle('hidden', !platform); ctl.$('#bn-custom')?.toggleAttribute('open', group?.value === 'CUSTOM'); };
      select?.addEventListener('change', update); group?.addEventListener('change', update); update();
    },
    onAction: async (a, el, e, ctl) => {
      if (a === 'toggle-all') { const boxes = [...ctl.el.querySelectorAll('.bn-set')]; const check = boxes.some((b) => !b.checked); boxes.forEach((b) => { b.checked = check; }); return; }
      if (a !== 'go') return;
      await busy(el, async () => { try {
        const selected = ctl.$('#bn-asset').value; const platformAsset = list.find((x) => x.backup.mode === 'PLATFORM'); const asset = selected === '__FULL_PLATFORM__' ? platformAsset : list.find((x) => x.id === selected); let recordSets = [];
        if (asset?.backup.mode === 'PLATFORM' && selected !== '__FULL_PLATFORM__') {
          const choice = ctl.$('#bn-group')?.value || 'ALL';
          if (choice === 'ALL') recordSets = school.map((x) => x.key);
          else if (PORTAL_GROUPS[choice]) recordSets = PORTAL_GROUPS[choice].filter((k) => school.some((x) => x.key === k));
          else recordSets = [...ctl.el.querySelectorAll('.bn-set:checked')].map((b) => b.value);
          if (!recordSets.length) throw new Error('Portal record groups are not available. Restart the updated portal server and try again.');
        }
        await ctx.api.post('/backups/jobs/trigger', { assetId: asset?.id, recordSets }); toast('Backup started', 'info'); ctl.close(); ctx.reload();
      } catch (x) { toast(errMsg(x), 'err'); } });
    },
  });
}

// Portal backup rows open their verified record viewer directly. Keep this
// separate from the general job detail modal so the click path never relies
// on an unimplemented helper or a modal-close race.
async function viewJobContents(job, ctx) {
  try {
    const payload = await ctx.api.get(`/backups/jobs/${encodeURIComponent(job.id)}/contents`);
    recordViewer(job, payload, ctx);
  } catch (x) {
    toast(`Could not load backed-up portal data: ${errMsg(x)}`, 'err');
  }
}

function jobDetail(j, ctx) {
  if (!j) return;
  const body = (x) => `<div class="chip-row">${badge(x.status)}${badge(x.mode)}${badge(x.expired ? 'EXPIRED' : x.verificationStatus, x.expired ? 'neutral' : verTone(x.verificationStatus))}${x.offsiteStatus && x.offsiteStatus !== 'N/A' ? badge('OFF-SITE ' + x.offsiteStatus, x.offsiteStatus === 'REPLICATED' ? 'ok' : 'warn') : ''}</div>
  ${x.error ? `<div class="form-error">${esc(x.error)}</div>` : ''}${(x.warnings || []).map((w) => `<div class="banner warn">${icon('alert')} ${esc(w)}</div>`).join('')}
  <dl class="kv"><div><span class="k">Job ID</span><span class="v mono">${esc(x.id)}</span></div><div><span class="k">Asset</span><span class="v">${esc(x.assetName)}</span></div><div><span class="k">Backup scope</span><span class="v">${esc(x.snapshotScope || (x.recordSets?.length ? 'SELECTED_RECORD_SETS' : 'SOURCE_BACKUP'))}</span></div>
  <div><span class="k">Policy</span><span class="v">${esc(x.policyName)}</span></div><div><span class="k">Trigger</span><span class="v">${esc(x.trigger)} by ${esc(x.triggeredBy || '-')}</span></div>
  <div><span class="k">Started</span><span class="v">${esc(fmtDateTime(x.startTime))}</span></div><div><span class="k">Duration</span><span class="v">${esc(dur(x))}</span></div>
  <div><span class="k">Stored size</span><span class="v mono">${esc(x.sizeFormatted)}</span></div><div><span class="k">Repository</span><span class="v">${esc(x.repository)}</span></div>
  <div><span class="k">SHA-256 (of archive)</span><span class="v mono small">${esc(x.checksum || 'N/A')}</span></div><div><span class="k">Last verified</span><span class="v">${esc(x.lastVerifiedAt ? fmtDateTime(x.lastVerifiedAt) : 'never')}</span></div></dl>
  ${x.files?.length ? `<div><div class="tiny muted fw6 mb-2">STORED COPIES</div><div class="stack">${x.files.map((f) => `<div class="code">${esc(f.repoId)}: ${esc(f.path)} (${esc(fmtBytes(f.bytes))})</div>`).join('')}</div></div>` : ''}
  ${x.recordSets?.length ? `<div class="banner info">University Portal record backup: ${x.recordSets.map(esc).join(', ')}</div>` : ''}${x.includesMonitoringSnapshot ? `<div class="banner ok">Monitoring snapshot included${x.monitoringSnapshotAt ? ` · ${esc(fmtDateTime(x.monitoringSnapshotAt))}` : ''}: database, infrastructure, network and application telemetry history.</div>` : ''}<div id="job-result"></div>`;
  const foot = (x) => `${can('config.write') && x.includesMonitoringSnapshot && x.status === 'SUCCESS' && !x.expired ? `<button class="btn left" data-action="view-monitoring">${icon('chart-no-axes-combined')} View monitoring history</button>` : ''}${can('config.write') && x.status === 'SUCCESS' && !x.expired && x.source !== 'PLATFORM' ? `<button class="btn" data-action="restore">${icon('refresh')} Restore to isolated folder</button>` : ''}${can('ops.write') && x.status === 'SUCCESS' && !x.expired ? `<button class="btn" data-action="verify">${icon('shieldCheck')} Verify now</button>` : ''}<button class="btn primary" data-modal-close>Close</button>`;
  openModal({
    title: `Backup ${j.id}`, size: 'wide', body: body(j), footer: foot(j),
    onMount: async (ctl) => {
      if (j.source !== 'PLATFORM' || j.status !== 'SUCCESS' || j.expired || !can('config.write')) return;
      try { const payload = await ctx.api.get(`/backups/jobs/${encodeURIComponent(j.id)}/contents`); ctl.close(); recordViewer(j, payload, ctx); }
      catch (x) { const out = ctl.$('#job-result'); if (out) out.innerHTML = `<div class="form-error">Could not load the backup contents: ${esc(errMsg(x))}. Portal records are kept unavailable for restore until they can be previewed.</div>`; }
    },
    onAction: async (a, el, e, ctl) => {
      const out = ctl.$('#job-result');
      await busy(el, async () => {
        try {
          if (a === 'verify') { const r = await ctx.api.post(`/backups/jobs/${j.id}/verify`); out.innerHTML = `<div class="banner ${r.ok ? 'ok' : 'crit'}">${icon(r.ok ? 'checkCircle' : 'xCircle')} ${esc(r.message)}</div>`; ctx.reload(); }
          if (a === 'view-records') { const data = await ctx.api.get(`/backups/jobs/${j.id}/contents`); recordViewer(j, data, ctx); }
          if (a === 'view-monitoring') { const data = await ctx.api.get(`/backups/jobs/${encodeURIComponent(j.id)}/monitoring`); monitoringSnapshotViewer(j, data.monitoring, ctx); }
          if (a === 'restore') {
            if (!(await confirmDialog({ title: 'Restore this backup?', message: 'The backup is decrypted, checksum-verified and restored into an isolated folder on the server. Live data is not touched.', confirmText: 'Restore' }))) return;
            const r = await ctx.api.post(`/backups/jobs/${j.id}/restore`);
            out.innerHTML = `<div class="banner ok">${icon('checkCircle')} <div>${esc(r.message)}${r.restoredTo ? `<div class="code mt-2">${esc(r.restoredTo)}</div>` : ''}</div></div>`;
          }
        } catch (x) { out.innerHTML = `<div class="form-error">${esc(errMsg(x))}</div>`; }
      });
    },
  });
}

function monitoringSnapshotViewer(job, snapshot, ctx) {
  if (!snapshot) { toast('This backup does not contain a monitoring snapshot', 'err'); return; }
  const assets = snapshot.assetTelemetry || [];
  const requestRows = (snapshot.requestHistoryRaw?.length ? snapshot.requestHistoryRaw : snapshot.requestHistory || []).map((sample) => ({
    t: sample.at ?? sample.t,
    requestsPerSecond: sample.count != null ? sample.count / 60 : sample.requestsPerSecond,
    errorRatePercent: sample.count ? (sample.errors || 0) / sample.count * 100 : sample.errorRatePercent,
  })).filter((row) => Number.isFinite(row.t));
  const databaseRows = (snapshot.databaseSamples || []).map((sample) => ({ t: sample.t, fileSizeMB: Number.isFinite(sample.fileBytes) ? sample.fileBytes / (1024 * 1024) : null, recordCount: sample.recordCount }));
  const networkRows = (snapshot.hostNetwork?.history || []).map((sample) => {
    const rates = Object.values(sample.rates || {});
    return { t: Date.parse(sample.timestamp), rx: rates.reduce((sum, row) => sum + Number(row.rxBytesPerSec || 0), 0) / 1024, tx: rates.reduce((sum, row) => sum + Number(row.txBytesPerSec || 0), 0) / 1024 };
  }).filter((row) => Number.isFinite(row.t));
  const capturedAt = snapshot.capturedAt || snapshot.capturedAtUtc || job.monitoringSnapshotAt || job.completedTime;
  const selectedAsset = assets[0]?.assetId || '';
  const fmtX = (t) => new Date(t).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  let stops = [];
  const stopCharts = () => { stops.forEach((stop) => stop?.()); stops = []; };
  const draw = (ctl, assetId = selectedAsset) => {
    stopCharts();
    const requestEl = ctl.$('#archive-requests');
    const dbEl = ctl.$('#archive-database');
    const netEl = ctl.$('#archive-network');
    const assetEl = ctl.$('#archive-asset');
    if (requestEl) stops.push(areaChart(requestEl, { data: requestRows, series: [{ key: 'requestsPerSecond', label: 'Requests / second' }], unit: ' req/s', decimals: 3, xFormat: fmtX }));
    if (dbEl) stops.push(areaChart(dbEl, { data: databaseRows, series: [{ key: 'fileSizeMB', label: 'File size' }, { key: 'recordCount', label: 'Records' }], unit: '', decimals: 1, xFormat: fmtX }));
    if (netEl) stops.push(areaChart(netEl, { data: networkRows, series: [{ key: 'rx', label: 'Receive' }, { key: 'tx', label: 'Transmit' }], unit: ' KiB/s', decimals: 1, xFormat: fmtX }));
    const asset = assets.find((row) => row.assetId === assetId) || assets[0];
    const assetRows = asset?.history?.length ? asset.history : asset?.series || [];
    if (assetEl) stops.push(areaChart(assetEl, { data: assetRows, series: [{ key: 'cpu', label: 'CPU' }, { key: 'memory', label: 'Memory' }, { key: 'disk', label: 'Disk' }], unit: '%', decimals: 1, xFormat: fmtX }));
  };
  openModal({
    title: `Monitoring history · ${job.id}`,
    size: 'wide',
    body: `<div class="chip-row">${badge(job.snapshotScope || 'FULL_PLATFORM', 'ok')}${badge(`${assets.length} monitored assets`)}${badge(`${snapshot.databaseSamples?.length || 0} database samples`)}${badge(`${snapshot.hostNetwork?.history?.length || 0} network samples`)}</div><p class="small muted mt-2">Captured ${capturedAt ? esc(fmtDateTime(capturedAt)) : 'timestamp unavailable'}. Charts are reconstructed from the encrypted archive, not from current live telemetry.</p><div class="grid c2 mt-3"><section class="card"><div class="card-head"><h3>Application request history</h3></div><div id="archive-requests" class="chart"></div></section><section class="card"><div class="card-head"><h3>Database footprint and records</h3></div><div id="archive-database" class="chart"></div></section><section class="card"><div class="card-head"><h3>Host network throughput</h3></div><div id="archive-network" class="chart"></div></section><section class="card"><div class="card-head"><h3>Infrastructure asset history</h3></div><div class="field"><label for="archive-asset-select">Monitored asset</label><select id="archive-asset-select">${assets.map((asset) => `<option value="${esc(asset.assetId)}">${esc(asset.name)} (${esc(asset.type)})${asset.simulated ? ' · SIMULATED' : ''}</option>`).join('')}</select></div><div id="archive-asset" class="chart"></div></section></div><div class="tiny muted mt-2">Capture window: ${esc(snapshot.captureWindow?.assetTelemetry || 'retained asset samples')} · ${esc(snapshot.captureWindow?.databaseTelemetry || 'retained database samples')} · ${esc(snapshot.captureWindow?.hostNetworkTelemetry || 'retained network samples')} · ${esc(snapshot.captureWindow?.applicationTelemetry || 'retained application samples')}</div>`,
    footer: `<button class="btn left" data-action="download">${icon('download')} Download monitoring dataset (CSV)</button><button class="btn primary" data-modal-close>Close</button>`,
    onMount: (ctl) => {
      draw(ctl);
      ctl.$('#archive-asset-select')?.addEventListener('change', (event) => draw(ctl, event.target.value));
    },
    onClose: stopCharts,
    onAction: async (action, el) => {
      if (action === 'download') { try { await ctx.api.download(`/backups/jobs/${encodeURIComponent(job.id)}/monitoring.csv`); } catch (err) { toast(errMsg(err), 'err'); } }
    },
  });
}

function recordViewer(job, payload, ctx) {
  const records = payload.records || {};
  const sets = payload.selectedRecordSets || Object.keys(records);
  let current = sets.find((k) => Array.isArray(records[k]) && records[k].length) || sets[0];
  const label = (k) => (k || '').replace(/[A-Z]/g, (m) => ` ${m}`).replace(/^./, (m) => m.toUpperCase());
  const table = (key) => {
    const raw = records[key]; const rows = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r || {})))];
    if (!rows.length) return empty('This record group is empty');
    const val = (v) => v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return `<div class="tiny muted mb-2">${rows.length} records · ${columns.length} columns</div><div class="table-wrap" style="max-height:55vh;overflow:auto"><table><thead><tr>${columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${columns.map((c) => `<td class="small">${esc(val(r?.[c]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  };
  openModal({
    title: `Backed-up portal records · ${job.id}`, size: 'wide',
    body: `<p class="small muted">Decrypted and checksum-verified from the stored backup. Select a record group to view every row and column.</p><div class="field"><label for="bv-set">Record group to view</label><select id="bv-set">${sets.map((k) => `<option value="${esc(k)}">${esc(label(k))} (${Array.isArray(records[k]) ? records[k].length : 1} rows)</option>`).join('')}</select></div><div id="bv-table">${table(current)}</div>${can('config.write') ? `<details class="mt-3" open><summary class="fw6">Choose record groups to restore</summary><label class="check-row mt-2"><input type="checkbox" id="bv-select-all"><span><strong>Select all ${sets.length} record groups</strong></span></label><div class="form-grid mt-2">${sets.map((k) => `<label class="check-row"><input type="checkbox" class="bv-restore-set" value="${esc(k)}"><span>${esc(label(k))} (${Array.isArray(records[k]) ? records[k].length : 1} rows)</span></label>`).join('')}</div></details>` : ''}<div id="bv-message" class="mt-2"></div>${payload.monitoring ? `<div class="banner info mt-3">This archive also contains historical monitoring telemetry and charts.</div>` : ''}`,
    footer: `${payload.monitoring ? `<button class="btn left" data-action="monitoring">${icon('chart-no-axes-combined')} View monitoring charts & dataset</button>` : ''}${can('config.write') ? `<button class="btn" data-action="restore-archive">Restore full archive to isolated folder</button><button class="btn" data-action="restore-selected">Restore selected record groups into portal</button>` : ''}<button class="btn" data-action="csv">Export this group as CSV</button><button class="btn primary" data-modal-close>Close</button>`,
    onMount: (ctl) => {
      ctl.$('#bv-set')?.addEventListener('change', (e) => { current = e.target.value; ctl.$('#bv-table').innerHTML = table(current); });
      const all = ctl.$('#bv-select-all');
      const boxes = [...ctl.el.querySelectorAll('.bv-restore-set')];
      const syncAll = () => {
        if (!all) return;
        const count = boxes.filter((b) => b.checked).length;
        all.checked = boxes.length > 0 && count === boxes.length;
        all.indeterminate = count > 0 && count < boxes.length;
      };
      all?.addEventListener('change', () => { boxes.forEach((b) => { b.checked = all.checked; }); all.indeterminate = false; });
      boxes.forEach((b) => b.addEventListener('change', syncAll));
    },
    onAction: async (action, el, e, ctl) => {
      await busy(el, async () => {
        try {
          if (action === 'csv') await ctx.api.download(`/backups/jobs/${encodeURIComponent(job.id)}/contents/${encodeURIComponent(current)}.csv`);
          if (action === 'monitoring') { const result = await ctx.api.get(`/backups/jobs/${encodeURIComponent(job.id)}/monitoring`); monitoringSnapshotViewer(job, result.monitoring, ctx); }
          if (action === 'restore-archive') {
            const confirmed = await confirmDialog({ title: 'Restore full archive to isolated folder?', message: 'The encrypted archive will be decrypted, checksum-verified and written to a separate recovery folder. The live database and live portal records will not be overwritten.', confirmText: 'Restore to isolated folder' });
            if (!confirmed) return;
            const result = await ctx.api.post(`/backups/jobs/${encodeURIComponent(job.id)}/restore`);
            ctl.$('#bv-message').innerHTML = `<div class="banner ok">${esc(result.message)}<div class="code mt-2">${esc(result.restoredTo || '')}</div></div>`;
          }
          if (action === 'restore-selected') {
            const chosen = [...ctl.el.querySelectorAll('.bv-restore-set:checked')].map((b) => b.value);
            if (!chosen.length) { toast('Select at least one record group to restore', 'err'); return; }
            const checked = await confirmDialog({ title: 'Restore portal records?', message: `This replaces ${chosen.length} selected record group(s) in the live portal with the verified contents of backup ${job.id}. This cannot be automatically undone.`, confirmText: 'Restore selected data', danger: true });
            if (!checked) return;
            const result = await ctx.api.post(`/backups/jobs/${encodeURIComponent(job.id)}/restore-records`, { recordSets: chosen });
            ctl.$('#bv-message').innerHTML = `<div class="banner ok">${esc(result.message)} ${result.restoredSets.map((x) => `${esc(label(x.key))}: ${x.rows} rows`).join(' · ')}</div>`;
            ctx.reload();
          }
        } catch (x) { ctl.$('#bv-message').innerHTML = `<div class="form-error">${esc(errMsg(x))}</div>`; }
      });
    },
  });
}

function policyForm(p, ctx) {
  const edit = !!p;
  openModal({
    title: edit ? `Edit policy: ${p.name}` : 'New backup policy',
    body: `<form id="pol-form" class="stack" novalidate><div id="pf-err" class="form-error hidden" role="alert"></div><div class="form-grid">
    <div class="field full"><label>Name *</label><input name="name" type="text" required value="${esc(p?.name || '')}"></div>
    <div class="field full"><label>Description</label><input name="description" type="text" value="${esc(p?.description || '')}"></div>
    <div class="field"><label>Frequency (minutes) *</label><input name="frequencyMinutes" type="number" min="1" required value="${esc(p?.frequencyMinutes ?? 2)}"><span class="hint">2 = every two minutes; 60 = hourly; 1440 = daily. The Back Up Now button starts an immediate manual run.</span></div>
    <div class="field"><label>Retention (days) *</label><input name="retentionDays" type="number" min="1" required value="${esc(p?.retentionDays ?? 30)}"></div>
    <div class="field"><label>Status</label><select name="status"><option ${p?.status !== 'PAUSED' ? 'selected' : ''}>ACTIVE</option><option ${p?.status === 'PAUSED' ? 'selected' : ''}>PAUSED</option></select></div>
    <div class="field"><span class="lbl">Replication</span><label class="check"><input type="checkbox" name="offsiteReplication" ${p?.offsiteReplication === false ? '' : 'checked'}> Replicate to off-site repository</label></div>
    <div class="field full"><span class="lbl">Applies automatically to asset types</span><div class="checks">${TYPES.map((t) => `<label class="check"><input type="checkbox" data-multi="1" name="targetTypes" value="${t}" ${p?.targetTypes?.includes(t) ? 'checked' : ''}> ${t}</label>`).join('')}</div></div></div></form>`,
    footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn primary" data-action="save">${edit ? 'Save' : 'Create policy'}</button>`,
    onSubmit: (f, e, ctl) => ctl.$('[data-action=save]').click(),
    onAction: async (a, el, e, ctl) => {
      if (a !== 'save') return;
      const d = formData(ctl.$('#pol-form')); const err = ctl.$('#pf-err'); err.classList.add('hidden');
      const payload = { name: d.name, description: d.description, frequencyMinutes: Number(d.frequencyMinutes), retentionDays: Number(d.retentionDays), status: d.status, offsiteReplication: !!d.offsiteReplication, targetTypes: d.targetTypes || [] };
      await busy(el, async () => {
        try { if (edit) await ctx.api.put(`/backups/policies/${p.id}`, payload); else await ctx.api.post('/backups/policies', payload); toast('Policy saved'); ctl.close(); ctx.reload(); } catch (x) { err.textContent = errMsg(x); err.classList.remove('hidden'); }
      });
    },
  });
}

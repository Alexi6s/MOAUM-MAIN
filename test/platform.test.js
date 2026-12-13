import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPlatform } from '../src/app.js';
import { seedSchoolDemo } from '../src/school.js';

const PW = 'Str0ng!Passw0rd#1';
let p; let base; let dir; let cookie = '';

async function call(method, url, body, { cookieOverride } = {}) {
  const res = await fetch(`${base}/api/v1${url}`, {
    method, headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookieOverride ?? cookie }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body: json, headers: res.headers, text };
}
async function login(email, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ email, password }) });
  return { status: res.status, cookie: (res.headers.get('set-cookie') || '').split(';')[0], body: await res.json().catch(() => null) };
}
const list = (b) => b?.items || b?.data || b;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-test-'));
  p = await createPlatform({ DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', QUIET: 'true', NODE_ENV: 'test', ADMIN_EMAIL: 'admin@univ.edu', ADMIN_PASSWORD: PW, OFFSITE_RESTORE_TOKEN: 'site-a-restore-test-token-0123456789abcdef0123456789abcdef', SEED_SCHOOL_DEMO_DATA: 'false', DISABLE_SCHEDULER: 'true', SIMULATED_STEP_DELAY: 'false' });
  await p.start();
  base = `http://127.0.0.1:${p.server.address().port}`;
  cookie = (await login('admin@univ.edu', PW)).cookie;
});
after(async () => { await p.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

test('system health remains unknown until real availability and RPO evidence exist', async () => {
  const status = await call('GET', '/monitoring/status');
  assert.equal(status.status, 200, status.text);
  assert.equal(status.body.healthScore, null);
  assert.equal(status.body.status, 'UNKNOWN');
  assert.equal(status.body.availabilityPercent == null || Number.isFinite(status.body.availabilityPercent), true);
});

test('health endpoints are public', async () => {
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  assert.equal((await fetch(`${base}/readyz`)).status, 200);
});

test('API requires authentication', async () => {
  assert.equal((await call('GET', '/assets', null, { cookieOverride: '' })).status, 401);
});

test('Site B peer health endpoint requires its separate restore-channel bearer credential', async () => {
  const denied = await call('GET', '/offsite/peer/health', null, { cookieOverride: '' });
  assert.equal(denied.status, 401);
  const response = await fetch(`${base}/api/v1/offsite/peer/health`, { headers: { Authorization: 'Bearer site-a-restore-test-token-0123456789abcdef0123456789abcdef' } });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.siteId, 'MOAUM-SITE-A');
  assert.equal(body.status, 'ok');
});

test('wrong password rejected; CSP header present; frontend served', async () => {
  assert.equal((await login('admin@univ.edu', 'nope-nope-nope')).status, 401);
  const h = await fetch(`${base}/`);
  assert.match(h.headers.get('content-security-policy') || '', /default-src 'self'/);
  assert.ok(p.intelligence.overview().application.requestsLastMinute > 0, 'ordinary website document requests are counted');
  assert.match(await h.text(), /id="app"/);
  const mainModule = await fetch(`${base}/js/main.js`);
  const mainSource = await mainModule.text();
  assert.match(mainSource, /id === 'monitoring' \? 'intelligence' : id === 'intelligence' \? 'network'/);
  assert.match(mainSource, /Database & Backup Recovery/);
  const networkModule = await fetch(`${base}/js/views/network.js`);
  assert.equal(networkModule.status, 200);
  const networkSource = await networkModule.text();
  assert.match(networkSource, /Host network interfaces/);
  assert.match(networkSource, /Router and firewall inventory/);
  assert.match(networkSource, /network-throughput/);
  assert.doesNotMatch(networkSource, /Database monitoring|MOAUM database footprint|Application request rate/);
  assert.doesNotMatch(networkSource, /Start capture|Wireshark|TShark|dumpcap/);
  const settingsModule = await fetch(`${base}/js/views/settings.js`);
  const settingsSource = await settingsModule.text();
  assert.match(settingsSource, /peer-site-id/);
  assert.match(settingsSource, /peer-url/);
  assert.match(settingsSource, /test-offsite/);
  assert.match(settingsSource, /connect-offsite/);
  assert.match(settingsSource, /disconnect-offsite/);
  const intelligenceModule = await fetch(`${base}/js/views/intelligence.js`);
  assert.equal(intelligenceModule.status, 200);
  assert.match(await intelligenceModule.text(), /Infrastructure Monitoring/);
  const backupModule = await fetch(`${base}/js/views/backups.js`);
  const backupSource = await backupModule.text();
  assert.match(backupSource, /Full platform backup — all MOAUM records \+ complete monitoring history/);
  assert.match(backupSource, /View monitoring charts & dataset/);
  assert.match(backupSource, /Restore full archive to isolated folder/);
});

test('asset CRUD with validation', async () => {
  assert.equal((await call('POST', '/assets', { name: '' })).status, 400);
  const c = await call('POST', '/assets', { name: 'Test DB', type: 'DATABASE', environment: 'PRODUCTION', criticality: 'HIGH' });
  assert.equal(c.status, 201, c.text);
  const id = c.body.id;
  const u = await call('PUT', `/assets/${id}`, { department: 'IT' });
  assert.equal(u.status, 200, u.text);
  assert.equal(u.body.department, 'IT');
  assert.equal((await call('DELETE', `/assets/${id}`)).status, 200);
  assert.equal((await call('GET', `/assets/${id}`)).status, 404);
  const simulatedProbe = await call('POST', '/assets', { name: 'Rejected simulated probe', check: { type: 'SIMULATED' } });
  assert.equal(simulatedProbe.status, 400, 'synthetic health probes must not be configurable');
  const simulatedBackup = await call('POST', '/assets', { name: 'Rejected simulated backup', backup: { mode: 'SIMULATED' } });
  assert.equal(simulatedBackup.status, 400, 'synthetic backup sources must not be configurable');
});

test('monitoring analytics groups registered assets and exposes request and database metrics', async () => {
  const created = await call('POST', '/assets', { name: 'Analytics DB', type: 'DATABASE', ipAddress: '127.0.0.1', check: { type: 'TCP', target: '127.0.0.1:1' } });
  assert.equal(created.status, 201, created.text);
  const result = await call('GET', '/monitoring/analytics?range=1h');
  assert.equal(result.status, 200, result.text);
  assert.ok(result.body.groups.some((group) => group.id === 'database' && group.assets.some((asset) => asset.id === created.body.id)));
  assert.ok(Array.isArray(result.body.requests));
  assert.equal(result.body.database.engine, 'JSON document store');
  assert.ok(Array.isArray(result.body.databaseHistory));
  await p.monitor.sampleDatabase();
  const refreshed = await call('GET', '/monitoring/analytics?range=1h');
  assert.ok(refreshed.body.databaseHistory.some((sample) => sample.fileSizeMB != null));
  assert.ok(Object.hasOwn(result.body.series, 'database'));
  await call('DELETE', `/assets/${created.body.id}`);
});

test('dedicated monitoring endpoints enforce page ownership', async () => {
  const db = await call('POST', '/assets', { name: 'Page DB', type: 'DATABASE', ipAddress: '127.0.0.1', check: { type: 'TCP', target: '127.0.0.1:1' } });
  const router = await call('POST', '/assets', { name: 'Page Router', type: 'ROUTER', ipAddress: '127.0.0.1', check: { type: 'TCP', target: '127.0.0.1:1' } });
  const server = await call('POST', '/assets', { name: 'Page Server', type: 'SERVER', ipAddress: '127.0.0.1', check: { type: 'TCP', target: '127.0.0.1:1' } });
  for (const result of [db, router, server]) assert.equal(result.status, 201, result.text);
  const infra = await call('GET', '/infrastructure/overview?range=1h');
  const network = await call('GET', '/network/assets?range=1h');
  const database = await call('GET', '/database/overview?range=24h');
  assert.equal(infra.status, 200, infra.text);
  assert.equal(network.status, 200, network.text);
  assert.equal(database.status, 200, database.text);
  assert.ok(infra.body.resources.some((asset) => asset.id === server.body.id));
  assert.ok(!infra.body.resources.some((asset) => [db.body.id, router.body.id].includes(asset.id)));
  assert.deepEqual(network.body.assets.map((asset) => asset.id), [router.body.id]);
  assert.ok(!Object.hasOwn(network.body.assets[0], 'cpuUsage'));
  assert.ok(!Object.hasOwn(network.body.assets[0].series[0] || {}, 'cpu'));
  assert.deepEqual(database.body.assets.map((asset) => asset.id), [db.body.id]);
  assert.ok(!Object.hasOwn(database.body.assets[0], 'networkThroughputKBps'));
  assert.ok(!Object.hasOwn(database.body.assets[0].series[0] || {}, 'network'));
  const networkCsv = await call('GET', '/network/report.csv');
  assert.equal(networkCsv.status, 200, networkCsv.text);
  assert.match(networkCsv.text, /REGISTERED_NETWORK_DEVICE/);
  assert.doesNotMatch(networkCsv.text, /Page DB|DATABASE/);
  const infrastructureCsv = await call('GET', '/infrastructure/report.csv');
  assert.equal(infrastructureCsv.status, 200, infrastructureCsv.text);
  assert.match(infrastructureCsv.text, /Page Server/);
  assert.doesNotMatch(infrastructureCsv.text, /Page DB|Page Router|networkKBps/);
  for (const id of [db.body.id, router.body.id, server.body.id]) await call('DELETE', `/assets/${id}`);
});

test('real backup, verification and restore of the platform database', async () => {
  const t = await call('POST', '/backups/jobs/trigger', { assetId: 'ast-platform' });
  assert.ok(t.status < 300, t.text);
  await p.backup.idle();
  const job = list((await call('GET', '/backups/jobs')).body).find((j) => j.assetId === 'ast-platform');
  assert.equal(job.status, 'SUCCESS');
  assert.equal(job.mode, 'REAL');
  assert.equal(job.snapshotScope, 'FULL_PLATFORM');
  assert.ok(job.files.some((file) => file.repoId === 'repo-offsite'), 'manual full-platform archive is present in the off-site repository inventory');
  assert.equal(job.offsiteStatus, 'REPLICATED');
  assert.equal(job.verificationStatus, 'VERIFIED');
  assert.equal((await call('POST', `/backups/jobs/${job.id}/verify`)).status, 200);
  const contents = await call('GET', `/backups/jobs/${job.id}/contents`);
  assert.equal(contents.status, 200, contents.text); assert.ok(contents.body.selectedRecordSets.includes('attendance'));
  assert.ok(!Object.hasOwn(contents.body.records, 'users'), 'account data stays outside the school record viewer');
  assert.equal(contents.body.monitoring?.format, 'MOAUM-MONITORING-SNAPSHOT-1');
  assert.ok(Array.isArray(contents.body.monitoring?.requestHistory));
  assert.ok(Array.isArray(contents.body.monitoring?.assetTelemetry));
  assert.ok(Array.isArray(contents.body.monitoring?.databaseHistory));
  assert.equal(contents.body.monitoring?.snapshotVersion, 2);
  assert.ok(Array.isArray(contents.body.monitoring?.databaseSamples));
  assert.ok(Array.isArray(contents.body.monitoring?.assetTelemetry?.[0]?.history));
  const monitoring = await call('GET', `/backups/jobs/${job.id}/monitoring`);
  assert.equal(monitoring.status, 200, monitoring.text);
  assert.equal(monitoring.body.monitoring.snapshotVersion, 2);
  const monitoringCsv = await call('GET', `/backups/jobs/${job.id}/monitoring.csv`);
  assert.equal(monitoringCsv.status, 200, monitoringCsv.text);
  assert.match(monitoringCsv.text, /timestamp,source,assetId,assetName,metric,value,unit,status/);
  const r = await call('POST', `/backups/jobs/${job.id}/restore`);
  assert.equal(r.status, 200, r.text);
});

test('selected university portal backup can be inspected, CSV exported and restored to live records', async () => {
  const originalStudents = p.store.data.students.slice();
  const source = { id: 'bk-student-1', name: 'Backup Record Example', matricNumber: 'MOAUM/BK/1' };
  p.store.data.students.push(source); await p.store.flush();
  const sets = await call('GET', '/backups/school-record-sets');
  assert.equal(sets.status, 200); assert.ok(sets.body.some((x) => x.key === 'attendance'));
  const started = await call('POST', '/backups/jobs/trigger', { assetId: 'ast-platform', recordSets: ['students', 'attendance'] });
  assert.ok(started.status < 300, started.text); await p.backup.idle();
  const job = p.store.data.backupJobs.find((x) => x.id === started.body.id);
  assert.ok(job, `job not found: ${JSON.stringify({ started: started.body, jobs: p.store.data.backupJobs.map((x) => x.id) })}`);
  assert.equal(job.status, 'SUCCESS', JSON.stringify(job)); assert.equal(job.snapshotScope, 'SELECTED_RECORD_SETS'); assert.equal(job.recordSets?.length, 2, JSON.stringify({ job, trigger: started.body }));
  const contents = await call('GET', `/backups/jobs/${job.id}/contents`);
  assert.equal(contents.status, 200, contents.text); assert.equal(contents.body.records.students[0].id, source.id);
  assert.ok(contents.body.records.attendance);
  assert.equal(contents.body.monitoring?.format, 'MOAUM-MONITORING-SNAPSHOT-1', 'manual selected-record backups also include monitoring telemetry');
  assert.ok(Array.isArray(contents.body.monitoring?.databaseHistory));
  assert.equal(contents.body.monitoring?.snapshotVersion, 2);
  assert.ok(Array.isArray(contents.body.monitoring?.databaseSamples));
  assert.ok(Array.isArray(contents.body.monitoring?.assetTelemetry?.[0]?.history));
  const monitoring = await call('GET', `/backups/jobs/${job.id}/monitoring`);
  assert.equal(monitoring.status, 200, monitoring.text);
  assert.equal(monitoring.body.monitoring.snapshotVersion, 2);
  const monitoringCsv = await call('GET', `/backups/jobs/${job.id}/monitoring.csv`);
  assert.equal(monitoringCsv.status, 200, monitoringCsv.text);
  assert.match(monitoringCsv.text, /timestamp,source,assetId,assetName,metric,value,unit,status/);
  const csv = await call('GET', `/backups/jobs/${job.id}/contents/students.csv`);
  assert.equal(csv.status, 200); assert.match(csv.text, /matricNumber/); assert.match(csv.text, /MOAUM\/BK\/1/);
  p.store.data.students = []; await p.store.flush();
  const restored = await call('POST', `/backups/jobs/${job.id}/restore-records`, { recordSets: ['students'] });
  assert.equal(restored.status, 200, restored.text); assert.equal(p.store.data.students[0].id, source.id);
  assert.equal(p.store.data.attendance.length, 0, 'unselected record groups remain unchanged');
  assert.equal((await call('POST', '/backups/jobs/trigger', { assetId: 'ast-platform', recordSets: ['users'] })).status, 400);
  p.store.data.students = originalStudents; await p.store.flush();
});

test('recovery drill executes', async () => {
  const plans = list((await call('GET', '/recovery/plans')).body);
  const ex = await call('POST', '/recovery/execute', { planId: plans[0].id, mode: 'DRILL', reason: 'test' });
  assert.ok(ex.status < 300, ex.text);
});

test('RBAC: viewer is read-only, forced password change works', async () => {
  const c = await call('POST', '/users', { email: 'v@univ.edu', name: 'View Er', role: 'VIEWER', password: 'Another!Str0ngPass9' });
  assert.equal(c.status, 201, c.text);
  const l = await login('v@univ.edu', 'Another!Str0ngPass9');
  assert.equal(l.status, 200);
  const blocked = await call('GET', '/assets', null, { cookieOverride: l.cookie });
  assert.ok(blocked.status >= 400, `expected block, got ${blocked.status}`);
  const ch = await call('POST', '/auth/change-password', { currentPassword: 'Another!Str0ngPass9', newPassword: 'Brand!New#Passw0rd77' }, { cookieOverride: l.cookie });
  assert.equal(ch.status, 200, ch.text);
  const l2 = await login('v@univ.edu', 'Brand!New#Passw0rd77');
  assert.equal((await call('GET', '/assets', null, { cookieOverride: l2.cookie })).status, 200);
  assert.equal((await call('POST', '/assets', { name: 'x' }, { cookieOverride: l2.cookie })).status, 403);
  assert.equal((await call('GET', '/audit', null, { cookieOverride: l2.cookie })).status, 403);
});


test('infrastructure upgrade exposes measured storage, host network telemetry and read-only copilot', async () => {
  const storage = await call('GET', '/storage/overview');
  assert.equal(storage.status, 200, storage.text);
  assert.equal(storage.body.logical, undefined);
  assert.ok(storage.body.physical);
  assert.equal(storage.body.siteB.status, 'NOT_CONNECTED');
  const network = await call('GET', '/network/overview');
  assert.equal(network.status, 200, network.text);
  assert.ok(network.body.latest);
  assert.ok(storage.body.backupUsage);
  assert.equal(typeof storage.body.backupUsage.siteA.usedBytes, 'number');
  assert.equal(network.body.capabilities, undefined);
  assert.equal((await call('POST', '/network/capture/start', { interfaceId: '1' })).status, 404);
  assert.equal((await call('GET', '/network/interfaces')).status, 200);
  const copilot = await call('GET', '/ops-copilot/overview');
  assert.equal(copilot.status, 200, copilot.text);
  assert.equal(copilot.body.agents.length, 8);
  assert.equal(copilot.body.autonomy, 'READ_ONLY');
  const connection = await call('GET', '/offsite/connection');
  assert.equal(connection.status, 200);
  assert.equal(connection.body.status, 'NOT_CONNECTED');
  const insecurePeer = await call('POST', '/offsite/connection', { baseUrl: 'http://offsite.example.com', siteId: 'MOAUM-SITE-B', token: 'never-save-this' });
  assert.equal(insecurePeer.status, 400, insecurePeer.text);
  const viewer = await call('POST', '/users', { email: 'network-viewer@univ.edu', name: 'Network Viewer', role: 'VIEWER', password: 'Another!Str0ngPass9' });
  assert.equal(viewer.status, 201);
  const session = await login('network-viewer@univ.edu', 'Another!Str0ngPass9');
  assert.equal((await call('GET', '/network/overview', null, { cookieOverride: session.cookie })).status, 403);
});

test('Infrastructure capacity analytics exposes application telemetry and enforces capacity configuration permissions', async () => {
  const overview = await call('GET', '/intelligence/overview');
  assert.equal(overview.status, 200, overview.text);
  assert.equal(overview.body.policy.mode, 'MONITOR_AND_ALERT_ONLY');
  assert.equal(overview.body.policy.automaticRemediation, false);
  assert.equal(overview.body.telemetry.networkDevices, 'NOT_CONFIGURED');
  assert.ok(overview.body.application.requestsLastMinute > 0, 'API instrumentation should have recorded prior application requests');

  const saved = await call('POST', '/intelligence/capacity-profiles', {
    resourceId: 'MOAUM_APPLICATION', metric: 'requestsPerSecond', testedCapacity: 250,
    warningPercent: 60, criticalPercent: 75, saturationPercent: 90,
  });
  assert.equal(saved.status, 201, saved.text);
  assert.equal(saved.body.testedCapacity, 250);
  assert.equal((await call('GET', '/intelligence/capacity')).body.length, 1);
  assert.equal((await call('GET', '/intelligence/capabilities')).body.automaticRemediation, false);
  const csv = await call('GET', '/intelligence/reports.csv');
  assert.equal(csv.status, 200, csv.text);
  assert.match(csv.text, /section,resource,metric/);

  const invalid = await call('POST', '/intelligence/capacity-profiles', {
    resourceId: 'MOAUM_APPLICATION', metric: 'requestsPerSecond', testedCapacity: 250,
    warningPercent: 90, criticalPercent: 80, saturationPercent: 95,
  });
  assert.equal(invalid.status, 400);

  const created = await call('POST', '/users', { email: 'intelligence-viewer@univ.edu', name: 'Intelligence Viewer', role: 'VIEWER', password: 'Another!Str0ngPass9' });
  assert.equal(created.status, 201, created.text);
  const session = await login('intelligence-viewer@univ.edu', 'Another!Str0ngPass9');
  assert.equal(session.status, 200);
  assert.equal((await call('POST', '/auth/change-password', { currentPassword: 'Another!Str0ngPass9', newPassword: 'Viewer!NewPassw0rd22' }, { cookieOverride: session.cookie })).status, 200);
  const viewerIntel = await call('GET', '/intelligence/overview', null, { cookieOverride: session.cookie });
  assert.equal(viewerIntel.status, 200, JSON.stringify({ role: session.body?.user?.role, permissions: session.body?.permissions, response: viewerIntel.body }));
  assert.equal((await call('POST', '/intelligence/capacity-profiles', { resourceId: 'MOAUM_APPLICATION', metric: 'requestsPerSecond', testedCapacity: 10 }, { cookieOverride: session.cookie })).status, 403);
});

test('Management role can read Network Intelligence without infrastructure write access', async () => {
  const created = await call('POST', '/users', { email: 'management@univ.edu', name: 'Management User', role: 'MANAGEMENT', password: 'Another!Str0ngPass9' });
  assert.equal(created.status, 201, created.text);
  const session = await login('management@univ.edu', 'Another!Str0ngPass9');
  assert.equal(session.status, 200);
  assert.equal((await call('POST', '/auth/change-password', { currentPassword: 'Another!Str0ngPass9', newPassword: 'Manager!NewPassw0rd22' }, { cookieOverride: session.cookie })).status, 200);
  const managementIntel = await call('GET', '/intelligence/overview', null, { cookieOverride: session.cookie });
  assert.equal(managementIntel.status, 200, JSON.stringify({ role: session.body?.user?.role, permissions: session.body?.permissions, response: managementIntel.body }));
  assert.equal((await call('GET', '/assets', null, { cookieOverride: session.cookie })).status, 403);
});

test('network monitoring HTML export contains self-contained charts and selected-range telemetry', async () => {
  await p.network.sample();
  const report = await call('GET', '/network/report.html?range=1h');
  assert.equal(report.status, 200, report.text);
  assert.match(report.headers.get('content-type') || '', /text\/html/);
  assert.match(report.headers.get('content-disposition') || '', /moaum-network-monitoring-1h\.html/);
  assert.match(report.text, /Network Monitoring Report/);
  assert.match(report.text, /Receive throughput/);
  assert.match(report.text, /<canvas/);
  assert.match(report.text, /Download CSV dataset/);
  assert.match(report.text, /View complete JSON dataset/);
});

test('CSV export neutralises spreadsheet formulas', async () => {
  await call('POST', '/assets', { name: '=HYPERLINK("http://x")', type: 'SERVER', environment: 'TEST', criticality: 'LOW' });
  const r = await call('GET', '/reports/assets.csv');
  assert.equal(r.status, 200);
  assert.ok(!/(^|,|\n)"?=HYPERLINK/.test(r.text));
});

test('settings validation and update', async () => {
  assert.equal((await call('PUT', '/settings', { thresholds: { cpuWarn: 99, cpuCrit: 90 } })).status, 400);
  const ok = await call('PUT', '/settings', { maintenanceWindow: 'Sat 01:00', backupScheduleMinutes: 60 });
  assert.equal(ok.body.maintenanceWindow, 'Sat 01:00');
  assert.equal(ok.body.backupScheduleMinutes, 60);
});

test('school IDs are issued, registration awaits approval, and matric number is generated on approval', async () => {
  const issued = await call('POST', '/school/issued-ids', { schoolId: 'A1B2C' });
  assert.equal(issued.status, 201, issued.text);
  const catalog = await call('GET', '/school/catalog');
  const dept = catalog.body.departments.find((x) => x.code === 'CMP');
  const pending = await call('POST', '/school/register/student', { email:'student@demo.moaum.test', password:'Student!StrongPass2', fullName:'Demo Student', dateOfBirth:'2005-01-02', schoolId:'a1b2c', yearOfEntry:2026, departmentId:dept.id });
  assert.equal(pending.status, 201, pending.text);
  assert.equal((await login('student@demo.moaum.test','Student!StrongPass2')).status, 401);
  const record = p.store.data.students.find(x=>x.userId===p.store.data.users.find(u=>u.email==='student@demo.moaum.test').id);
  const approved = await call('POST', `/school/students/${record.id}/approve`, {});
  assert.equal(approved.status, 200, approved.text);
  assert.equal(approved.body.matricNumber, 'MOAUM/SC/CMP/2026/A1B2C');
  const studentSession = await login('student@demo.moaum.test','Student!StrongPass2');
  assert.equal(studentSession.status, 200);
  const own = await call('GET','/school/students',null,{cookieOverride:studentSession.cookie});
  assert.equal(own.status,200); assert.equal(own.body.total,1);
  assert.equal((await call('GET','/assets',null,{cookieOverride:studentSession.cookie})).status,403);
  assert.equal((await call('POST','/school/issued-ids',{schoolId:'A1B2C'})).status,409);
});

test('school roles cannot access infrastructure API', async () => {
  const created=await call('POST','/users',{email:'lecturer@moaum.test',name:'Test Lecturer',role:'LECTURER',password:'Lecture!StrongPass5'});
  assert.equal(created.status,201,created.text);
  const session=await login('lecturer@moaum.test','Lecture!StrongPass5');
  assert.equal(session.status,200);
  await call('POST','/auth/change-password',{currentPassword:'Lecture!StrongPass5',newPassword:'Lecture!NewStrongPass7'},{cookieOverride:session.cookie});
  const fresh=await login('lecturer@moaum.test','Lecture!NewStrongPass7');
  assert.equal((await call('GET','/assets',null,{cookieOverride:fresh.cookie})).status,403);
  assert.equal((await call('GET','/school/summary',null,{cookieOverride:fresh.cookie})).status,200);
});

test('school admission decisions, course enrollment, parent access and audit activity', async () => {
  const app=await call('POST','/school/applications',{fullName:'New Applicant',email:'applicant@moaum.test',dateOfBirth:'2006-05-04',departmentId:p.store.data.departments[0].id,qualifications:'Demo'});
  assert.equal(app.status,201,app.text);
  const appId=p.store.data.applications.find(x=>x.email==='applicant@moaum.test').id;
  assert.equal((await call('POST',`/school/applications/${appId}/decision`,{decision:'WAITLIST'})).status,200);
  const student=p.store.data.students.find(x=>x.status==='ACTIVE');
  const studentUser=p.store.data.users.find(x=>x.id===student.userId);
  const parent=await call('POST','/school/register/parent',{fullName:'Guardian Example',email:'guardian@moaum.test',dateOfBirth:student.dateOfBirth,matricNumber:student.matricNumber,password:'Guardian!StrongPass7'});
  assert.equal(parent.status,201,parent.text);
  assert.equal(parent.body.status,'PENDING_CONFIRMATION');
  assert.equal((await call('POST',`/school/parent-links/${parent.body.linkId}/confirm`,{})).status,200);
  const parentSession=await login('guardian@moaum.test','Guardian!StrongPass7');
  assert.equal(parentSession.status,200);
  const visible=await call('GET','/school/students',null,{cookieOverride:parentSession.cookie});
  assert.equal(visible.status,200);assert.ok(visible.body.items.some(x=>x.id===student.id));
  const course=await call('POST','/school/courses',{code:'TST101',title:'Portal Test Course',departmentId:student.departmentId,credits:3,capacity:20,level:100,schedule:[{day:'MON',start:'09:00',end:'10:00'}]});
  assert.equal(course.status,201,course.text);
  const enrolled=await call('POST','/school/enrolments',{studentId:student.id,courseId:course.body.id});
  assert.equal(enrolled.status,201,enrolled.text);
  const marked=await call('POST','/school/attendance',{studentId:student.id,courseId:course.body.id,date:'2026-10-01',status:'PRESENT'});
  assert.equal(marked.status,201,marked.text);
  const grade=await call('POST','/school/results',{studentId:student.id,courseId:course.body.id,score:88,semester:'2026-1'});
  assert.equal(grade.status,201,grade.text);
  const invoice=await call('POST','/school/invoices',{studentId:student.id,description:'Test tuition',amount:1000});
  assert.equal(invoice.status,201,invoice.text);
  const payment=await call('POST','/school/payments',{invoiceId:invoice.body.id,amount:1000,method:'BANK_TRANSFER',reference:'TEST-001'});
  assert.equal(payment.status,201,payment.text);
  assert.equal((await call('POST','/school/notices',{title:'Test notice',body:'Test notice content'})).status,201);
  const portalMetrics=await call('GET','/school/monitoring');
  assert.equal(portalMetrics.status,200,portalMetrics.text);
  assert.ok(portalMetrics.body.totals.students>=1&&portalMetrics.body.totals.payments>=1);
  const conflict=await call('POST','/school/enrolments',{studentId:student.id,courseId:course.body.id});
  assert.equal(conflict.status,409);
  const book=await call('POST','/school/library/items',{title:'Portal Test Book',copies:2,author:'Test Author'});
  assert.equal(book.status,201,book.text);
  const studentSession=await login(studentUser.email,'Student!StrongPass2');
  assert.equal(studentSession.status,200);
  const ownSummary=await call('GET','/school/summary',null,{cookieOverride:studentSession.cookie});
  assert.equal(ownSummary.body.students,1);assert.equal(ownSummary.body.parents,0);assert.equal(ownSummary.body.staff,0);
  const catalogue=await call('GET','/school/courses',null,{cookieOverride:studentSession.cookie});
  assert.ok(catalogue.body.items.some(x=>x.id===course.body.id),'students can browse open courses before enrolling');
  assert.equal((await call('GET','/school/monitoring',null,{cookieOverride:studentSession.cookie})).status,403);
  const parentCatalogue=await call('GET','/school/courses',null,{cookieOverride:parentSession.cookie});
  assert.ok(parentCatalogue.body.items.some(x=>x.id===course.body.id),'parents see the courses of their confirmed linked student');
  const parentUser=p.store.data.users.find(x=>x.email==='guardian@moaum.test');
  const sent=await call('POST','/school/messages',{toUserId:parentUser.id,subject:'Student question',body:'I need help with my registered course.'},{cookieOverride:studentSession.cookie});
  assert.equal(sent.status,201,sent.text);
  assert.ok((await call('GET','/school/messages',null,{cookieOverride:parentSession.cookie})).body.items.some(x=>x.id===sent.body.id));
  assert.ok((await call('GET','/school/results',null,{cookieOverride:parentSession.cookie})).body.items.some(x=>x.id===grade.body.id));
  assert.ok((await call('GET','/school/invoices',null,{cookieOverride:parentSession.cookie})).body.items.some(x=>x.id===invoice.body.id));
  assert.ok((await call('GET','/school/timetable',null,{cookieOverride:parentSession.cookie})).body.some(x=>x.courseId===course.body.id));
  const loan=await call('POST','/school/library/loans',{itemId:book.body.id},{cookieOverride:studentSession.cookie});
  assert.equal(loan.status,201,loan.text);
  const hostel=await call('POST','/school/accommodation',{roomPreference:'Single'} ,{cookieOverride:studentSession.cookie});
  assert.equal(hostel.status,201,hostel.text);
  const hostelDecision=await call('POST',`/school/accommodation/${hostel.body.id}/decision`,{decision:'APPROVE',building:'North Hall',room:'N-12'});
  assert.equal(hostelDecision.status,200,hostelDecision.text);
  const feed=await call('GET','/school/activity?limit=100');
  assert.equal(feed.status,200,feed.text);
  assert.ok(feed.body.items.some(x=>x.action==='COURSE_ENROLLED'));
  assert.ok(feed.body.items.every(x=>!('details'in x)&&!('user'in x)&&!('ipAddress'in x)));
  assert.equal((await call('GET','/school/activity',null,{cookieOverride:studentSession.cookie})).status,403);
  const edited=await call('PUT',`/school/students/${student.id}`,{phone:'08012345678',address:'Updated demo address'});
  assert.equal(edited.status,200,edited.text);assert.equal(edited.body.phone,'08012345678');
  assert.equal(studentUser.role,'STUDENT');
});

test('synthetic demo seeding includes current portal workflows', async () => {
  const result=await seedSchoolDemo(p.store,'Demo!StrongPass77');
  assert.equal(result.students,100);
  assert.ok(p.store.data.courses.some(x=>x.isDemo&&x.status==='OPEN'&&x.credits));
  assert.ok(p.store.data.applications.some(x=>x.isDemo));
  assert.ok(p.store.data.libraryItems.some(x=>x.isDemo));
  assert.ok(p.store.data.hostelApplications.some(x=>x.isDemo));
  assert.ok(p.store.data.payments.some(x=>x.isDemo));
  assert.ok(p.store.data.courses.filter(x=>x.isDemo).every(x=>x.schedule?.length&&x.credits));
  assert.ok(p.store.data.enrolments.filter(x=>x.isDemo).every(x=>p.store.data.courses.some(c=>c.id===x.courseId&&c.departmentId===p.store.data.students.find(s=>s.id===x.studentId)?.departmentId)));
  assert.ok(p.store.data.examSchedules.some(x=>x.isDemo));
  assert.ok(p.store.data.messages.some(x=>x.isDemo));
  assert.ok(p.store.data.supportTickets.some(x=>x.isDemo));
  assert.ok(p.store.data.payments.every(x=>{const inv=p.store.data.invoices.find(i=>i.id===x.invoiceId);return inv&&inv.studentId===x.studentId;}));
});

test('audit chain verifies, then detects tampering', async () => {
  assert.equal((await call('GET', '/audit/verify')).body.valid, true);
  p.store.data.auditLogs[1].action = 'TAMPERED';
  assert.equal((await call('GET', '/audit/verify')).body.valid, false);
});

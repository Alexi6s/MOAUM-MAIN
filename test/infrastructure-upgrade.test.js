import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLinuxNetDev, calculateRates } from '../src/network-monitor.js';
import { logicalStorageModel, classifyCapacity } from '../src/storage.js';
import { validatePeerUrl, maskSecret } from '../src/offsite.js';

test('virtual storage targets are removed and only measured physical capacity is exposed', () => {
  const model = logicalStorageModel({ physical: { totalBytes: 1000, usedBytes: 400, availableBytes: 600 }, siteB: null });
  assert.equal(model.logical, null);
  assert.equal(model.physical.totalBytes, 1000);
  assert.equal(model.siteB.status, 'NOT_CONNECTED');
});

test('capacity classification uses actual measurements only', () => {
  assert.equal(classifyCapacity(91), 'CRITICAL');
  assert.equal(classifyCapacity(82), 'WARNING');
  assert.equal(classifyCapacity(null), 'UNKNOWN');
});

test('Linux interface counters parse bytes and packets', () => {
  const parsed = parseLinuxNetDev('Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n eth0: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0');
  assert.equal(parsed.eth0.rxBytes, 1000);
  assert.equal(parsed.eth0.txPackets, 20);
});

test('interface rates never report negative counter rollover', () => {
  const rates = calculateRates({ rxBytes: 100, txBytes: 200, rxPackets: 1, txPackets: 2 }, { rxBytes: 500, txBytes: 1000, rxPackets: 5, txPackets: 10 }, 1000);
  assert.equal(rates.rxBytesPerSec, 0);
  assert.equal(rates.txBytesPerSec, 0);
});

test('off-site peer URLs require HTTPS except loopback development URLs', () => {
  assert.equal(validatePeerUrl('http://127.0.0.1:3000').hostname, '127.0.0.1');
  assert.throws(() => validatePeerUrl('http://example.com'));
  assert.equal(maskSecret('abcdef012345'), '••••••••2345');
});

test('operations copilot exposes eight read-only specialist roles and never claims autonomous remediation', async () => {
  const { buildOpsCopilot } = await import('../src/ops-copilot.js');
  const result = buildOpsCopilot({ networkOverview: { latest: { source: 'UNAVAILABLE' }, history: [] }, storageOverview: { physical: {} }, peerStatus: { status: 'NOT_CONNECTED' } });
  assert.equal(result.agents.length, 8);
  assert.equal(result.autonomy, 'READ_ONLY');
  assert.equal(result.modelConnected, false);
  assert.ok(result.insights.some(x => x.title === 'Network counters unavailable'));
  assert.ok(result.agents.every(x => x.permissions.includes('READ_ONLY')));
});

test('Site B credential is encrypted at rest and never returned by the public status object', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { createOffsiteService } = await import('../src/offsite.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'moaum-peer-'));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/api/v1/peer/identity')) return new Response(JSON.stringify({ siteId: 'MOAUM-SITE-B', role: 'OFFSITE', apiVersion: 'v1', capabilities: ['storage.read'] }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ usedBytes: 10, physical: { totalBytes: 100, usedBytes: 10 }, storagePoolHealth: 'HEALTHY' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const peer = createOffsiteService({ config: { dataDir: dir } });
    await peer.init();
    const result = await peer.save({ baseUrl: 'http://127.0.0.1:3000', siteId: 'MOAUM-SITE-B', token: 'secret-peer-token-123' });
    assert.equal(result.status, 'CONNECTED');
    assert.equal(result.credential, 'STORED (masked)');
    assert.equal(JSON.stringify(result).includes('secret-peer-token-123'), false);
    const encrypted = await fs.readFile(path.join(dir, 'offsite-peer.enc'), 'utf8');
    assert.equal(encrypted.includes('secret-peer-token-123'), false);
    const restarted = createOffsiteService({ config: { dataDir: dir } });
    await restarted.init();
    assert.equal(restarted.publicStatus().status, 'CONFIGURED_NOT_VERIFIED');
    assert.equal((await restarted.storageSnapshot()).authenticated, true);
  } finally { globalThis.fetch = originalFetch; await fs.rm(dir, { recursive: true, force: true }); }
});


test('registered assets are grouped by infrastructure domain without inventing telemetry', async () => {
  const { groupAssetsByDomain } = await import('../src/monitoring-analytics.js');
  const groups = groupAssetsByDomain([
    { id: 'db1', name: 'Primary DB', type: 'DATABASE', monitoringEnabled: true, status: 'ONLINE', latencyMs: 8 },
    { id: 'web1', name: 'Portal', type: 'WEBSITE', monitoringEnabled: true, status: 'OFFLINE' },
    { id: 'off', name: 'Disabled', type: 'SERVER', monitoringEnabled: false, status: 'ONLINE' },
  ]);
  assert.equal(groups.find((group) => group.id === 'database').online, 1);
  assert.equal(groups.find((group) => group.id === 'database').assets[0].cpuUsage, null);
  assert.equal(groups.find((group) => group.id === 'web').offline, 1);
  assert.equal(groups.some((group) => group.assets.some((asset) => asset.id === 'off')), false);
});

test('domain series aggregates only observed numeric samples', async () => {
  const { aggregateSeries } = await import('../src/monitoring-analytics.js');
  const result = aggregateSeries([
    [{ t: 1000, latency: 10, cpu: null }],
    [{ t: 1000, latency: 20, cpu: 50 }],
  ]);
  assert.equal(result[0].latency, 15);
  assert.equal(result[0].cpu, 50);
});


test('line chart axis scales preserve small request rates and low-bandwidth peaks', async () => {
  const { niceChartMax, chartAxisDecimals } = await import('../public/js/charts.js');
  assert.equal(niceChartMax([0.12, 0.23, 0.31]), 0.5);
  assert.equal(chartAxisDecimals(0.5), 1);
  assert.equal(niceChartMax([14, 18, 21]), 25);
  assert.equal(niceChartMax([1, 2], 100), 100);
});

test('page ownership groups infrastructure, network and database assets into separate workspaces', async () => {
  const { groupAssetsByPage } = await import('../src/monitoring-analytics.js');
  const pages = groupAssetsByPage([
    { id: 'db', name: 'Primary DB', type: 'DATABASE', monitoringEnabled: true, status: 'ONLINE' },
    { id: 'router', name: 'Edge Router', type: 'ROUTER', monitoringEnabled: true, status: 'ONLINE' },
    { id: 'web', name: 'Admissions API', type: 'API', monitoringEnabled: true, status: 'DEGRADED' },
    { id: 'server', name: 'App Server', type: 'SERVER', monitoringEnabled: true, status: 'ONLINE' },
  ]);
  assert.deepEqual(pages.infrastructure.assets.map((asset) => asset.id).sort(), ['server', 'web']);
  assert.deepEqual(pages.network.assets.map((asset) => asset.id), ['router']);
  assert.deepEqual(pages.database.assets.map((asset) => asset.id), ['db']);
});

test('Infrastructure Monitoring renders infrastructure graphs without database or network panels', async () => {
  const view = (await import('../public/js/views/intelligence.js')).default;
  const now = Date.now();
  const payload = {
    generatedAt: new Date(now).toISOString(), range: '1h', risk: 'NORMAL', activeEvents: 0,
    application: { requestsPerSecond: 0.25, p95LatencyMs: 80, errorRatePercent: 0 },
    resourceSummary: { total: 1, HEALTHY: 1, DEGRADED: 0, OFFLINE: 0, UNKNOWN: 0 },
    groups: { assets: [{ id: 'web-1', name: 'Admissions API', type: 'API' }] },
    resources: [{ id: 'web-1', name: 'Admissions API', type: 'API', status: 'ONLINE', cpuPercent: 20, memoryPercent: 40, diskPercent: 50, latencyMs: 12, lastChecked: new Date(now).toISOString() }],
    capacity: [], events: [], history: [{ t: now, requestsPerSecond: 0.25 }],
    assetHistory: [{ t: now, cpu: 20, memory: 40, disk: 50, latency: 12, availability: 100 }],
    capabilities: { applicationInstrumentation: true, serverInstrumentation: true },
  };
  await view.load({ api: { get: async () => payload } });
  const html = view.render();
  assert.match(html, /Infrastructure Monitoring/);
  assert.match(html, /infra-resources/);
  assert.match(html, /infra-availability/);
  assert.match(html, /Admissions API/);
  assert.doesNotMatch(html, /MOAUM DATABASE FILE|Database monitoring|Host network interfaces|Network throughput/);
});

test('Network Intelligence renders network interfaces and devices without database or infrastructure health', async () => {
  const view = (await import('../public/js/views/network.js')).default;
  const now = new Date().toISOString();
  await view.load({ api: { get: async (url) => {
    if (url.startsWith('/network/overview')) return { latest: { source: 'OS interface counters', timestamp: now, rates: { eth0: { rxBytesPerSec: 100, txBytesPerSec: 200, rxPacketsPerSec: 2, txPacketsPerSec: 3 } } } };
    if (url === '/network/interfaces') return [{ name: 'eth0', addresses: ['192.0.2.10'], family: ['IPv4'], countersAvailable: true, counters: { rxBytes: 1000, txBytes: 2000 } }];
    if (url.startsWith('/network/assets')) return { assets: [{ id: 'router-1', name: 'Edge Router', type: 'ROUTER', status: 'ONLINE', latencyMs: 5, telemetrySource: 'TCP' }] };
    if (url.startsWith('/network/history')) return [{ timestamp: now, rates: { eth0: { rxBytesPerSec: 100, txBytesPerSec: 200, rxPacketsPerSec: 2, txPacketsPerSec: 3 } }, interfaces: { eth0: { rxErrors: 0, txErrors: 0, rxDrops: 0, txDrops: 0 } } }];
    throw new Error(`Unexpected endpoint ${url}`);
  } } });
  const html = view.render();
  assert.match(html, /Network Intelligence/);
  assert.match(html, /Host network interfaces/);
  assert.match(html, /Router and firewall inventory/);
  assert.match(html, /Edge Router/);
  assert.doesNotMatch(html, /Database|CPU|Memory|Disk|Application request rate/);
});

test('Database & Backup Recovery renders database metrics without application or network panels', async () => {
  const view = (await import('../public/js/views/backups.js')).default;
  const now = Date.now();
  const D = {};
  const summary = { successRate: 100, jobsLast30d: 2, failedLast30d: 0, running: 0, encryption: { fingerprint: 'abcd1234', source: 'env' }, rpo: { percent: 100, compliant: 1, measurable: 1, assets: [] }, threeTwoOne: { compliant: false, copies: 1, distinctMedia: 1, offsiteCopy: false, hints: [] } };
  const api = {
    get: async (url) => {
      if (url === '/backups/summary') return summary;
      if (url === '/backups/policies' || url === '/backups/repositories' || url === '/assets' || url === '/backups/school-record-sets') return [];
      if (url === '/storage/overview') return null;
      if (url.startsWith('/database/overview')) return { database: { fileBytes: 2048, recordCount: 20, collectionCount: 4, lastModified: new Date(now).toISOString() }, databaseHistory: [{ t: now, fileSizeMB: 0.002, recordCount: 20 }], assets: [{ id: 'db-1', name: 'Primary Database', type: 'DATABASE', status: 'ONLINE', latencyMs: 4, cpuUsage: null, memoryUsage: null, diskUsage: null, lastChecked: new Date(now).toISOString(), series: [{ t: now, latency: 4 }] }] };
      if (url === '/offsite/connection') return { status: 'NOT_CONNECTED' };
      throw new Error(`Unexpected endpoint ${url}`);
    },
    getWithTotal: async () => ({ rows: [], total: 0 }),
  };
  await view.load({ D, api });
  const html = view.render({ D });
  assert.match(html, /Database & Backup Recovery/);
  assert.match(html, /Database monitoring/);
  assert.match(html, /database-size-chart/);
  assert.match(html, /Primary Database/);
  assert.doesNotMatch(html, /Host network throughput|Website request rate|WEBSITE REQUESTS \/ SEC/);
});

test('Site A performs a gzip-compressed, resumable chunk replication to the authenticated Site B peer', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const zlib = await import('node:zlib');
  const { createOffsiteService } = await import('../src/offsite.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'moaum-replication-'));
  const originalFetch = globalThis.fetch;
  let manifest; let transferred = 0; let committed = false; const parts = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/api/v1/peer/identity')) return new Response(JSON.stringify({ siteId: 'MOAUM-SITE-B', role: 'OFFSITE', apiVersion: 'v1', capabilities: ['incremental-chunks'] }), { status: 200 });
    if (path.endsWith('/snapshots/init')) { manifest = JSON.parse(options.body); return new Response(JSON.stringify({ transferId: 'XFR-TEST', missingChunks: manifest.chunks.map(x => x.id) }), { status: 201 }); }
    if (path.includes('/chunks/')) { const part = Buffer.from(options.body); parts.push(part); transferred += part.length; return new Response(JSON.stringify({ remaining: 0 }), { status: 200 }); }
    if (path.endsWith('/commit')) { committed = true; return new Response(JSON.stringify({ snapshotId: 'SNP-12345678-1234-1234-1234-123456789012', kind: 'FULL', compressedBytes: manifest.totalBytes, chunkCount: manifest.chunks.length, receivedAt: new Date().toISOString() }), { status: 201 }); }
    throw new Error(`Unexpected peer request: ${path}`);
  };
  try {
    const store = { snapshot: () => JSON.stringify({ assets: [{ id: 'asset-1' }], users: [] }) };
    const peer = createOffsiteService({ config: { dataDir: dir, version: '3.5.0' }, store });
    await peer.init();
    await peer.save({ baseUrl: 'http://127.0.0.1:3100', siteId: 'MOAUM-SITE-B', token: 'secret-peer-token-12345678901234567890' });
    const result = await peer.replicateNow();
    assert.equal(committed, true);
    assert.equal(result.kind, 'FULL');
    assert.equal(transferred, manifest.totalBytes);
    const decoded = JSON.parse(zlib.gunzipSync(Buffer.concat(parts)).toString());
    assert.equal(decoded.siteId, 'MOAUM-SITE-A');
    assert.equal(Object.hasOwn(decoded.data, 'sessions'), false);
    assert.equal(decoded.data.assets[0].id, 'asset-1');
  } finally { globalThis.fetch = originalFetch; await fs.rm(dir, { recursive: true, force: true }); }
});

test('off-site replication includes the monitoring snapshot in Site B contract format', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const zlib = await import('node:zlib');
  const { createOffsiteService } = await import('../src/offsite.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'moaum-monitoring-replication-'));
  const originalFetch = globalThis.fetch;
  let manifest; const parts = [];
  globalThis.fetch = async (url, options = {}) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname.endsWith('/api/v1/peer/identity')) return new Response(JSON.stringify({ siteId: 'MOAUM-SITE-B', role: 'OFFSITE', apiVersion: 'v1' }), { status: 200 });
    if (pathname.endsWith('/snapshots/init')) { manifest = JSON.parse(options.body); return new Response(JSON.stringify({ transferId: 'XFR-MONITORING', missingChunks: manifest.chunks.map((x) => x.id) }), { status: 201 }); }
    if (pathname.includes('/chunks/')) { parts.push(Buffer.from(options.body)); return new Response('{}', { status: 200 }); }
    if (pathname.endsWith('/commit')) return new Response(JSON.stringify({ snapshotId: 'SNP-12345678-1234-1234-1234-123456789012', kind: 'FULL', receivedAt: new Date().toISOString() }), { status: 201 });
    throw new Error(`Unexpected peer request: ${pathname}`);
  };
  try {
    const monitoring = { format: 'MOAUM-MONITORING-SNAPSHOT-1', capturedAt: new Date().toISOString(), databaseSamples: [{ t: 1, connections: 2 }], hostNetwork: { history: [{ timestamp: new Date().toISOString() }] } };
    const peer = createOffsiteService({ config: { dataDir: dir, version: '3.7.1' }, store: { snapshot: () => JSON.stringify({ assets: [], backupJobs: [], users: [] }) }, monitoringSnapshotProvider: async () => monitoring });
    await peer.init();
    await peer.save({ baseUrl: 'http://127.0.0.1:3100', siteId: 'MOAUM-SITE-B', token: 'secret-peer-token-12345678901234567890' });
    await peer.replicateNow();
    const decoded = JSON.parse(zlib.gunzipSync(Buffer.concat(parts)).toString('utf8'));
    assert.deepEqual(decoded.__moaumMonitoring, monitoring);
  } finally { globalThis.fetch = originalFetch; await fs.rm(dir, { recursive: true, force: true }); }
});

test('network HTML report is self-contained and includes accessible interactive charts and source data', async () => {
  const { buildNetworkReportHtml } = await import('../src/network-report.js');
  const html = buildNetworkReportHtml({
    range: '1h', generatedAt: '2026-12-04T10:00:00.000Z',
    overview: { latest: { timestamp: '2026-12-04T10:00:00.000Z', source: 'OS interface counters' } },
    interfaces: [{ name: 'Ethernet', addresses: ['192.0.2.10'], countersAvailable: true, counters: { rxBytes: 1024, txBytes: 2048 } }],
    devices: [{ name: 'Core Router', type: 'ROUTER', status: 'ONLINE', latencyMs: 4, telemetrySource: 'TCP' }],
    history: [{ timestamp: '2026-12-04T10:00:00.000Z', source: 'OS interface counters', interfaces: { Ethernet: { rxErrors: 1, txErrors: 0, rxDrops: 0, txDrops: 0 } }, rates: { Ethernet: { rxBytesPerSec: 1024, txBytesPerSec: 2048, rxPacketsPerSec: 2, txPacketsPerSec: 3 } } }],
  });
  assert.match(html, /Network Monitoring Report/);
  assert.match(html, /<canvas/);
  assert.match(html, /aria-label=/);
  assert.match(html, /Ethernet/);
  assert.match(html, /Core Router/);
  assert.match(html, /Receive throughput/);
  assert.match(html, /Download CSV dataset/);
  assert.doesNotMatch(html, /https:\/\//);
});

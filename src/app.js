// Application factory: wires the store, engines and HTTP layer together.
import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildConfig } from './config.js';
import { setQuiet, log } from './log.js';
import { Store } from './store.js';
import { createApp } from './http.js';
import { createAudit } from './audit.js';
import { createAuth } from './auth.js';
import { createNotifier } from './notifier.js';
import { createAlerting } from './alerting.js';
import { createMonitor } from './monitor.js';
import { createIntelligence } from './intelligence/engine.js';
import { createBackupService } from './backup.js';
import { createRecovery } from './recovery.js';
import { createNetworkMonitor } from './network-monitor.js';
import { createStorageService } from './storage.js';
import { createOffsiteService } from './offsite.js';
import { ensureShape, seed } from './seed.js';
import { registerApi } from './api.js';
import { registerSchoolApi, ensureSchoolShape, seedSchoolDemo } from './school.js';
import { registerSchoolExtras, ensureSchoolExtras } from './school-extras.js';

export async function createPlatform(overrides = {}) {
  const config = buildConfig(overrides);
  setQuiet(config.quiet);

  const store = new Store(config.dataDir);
  store.acquireLock();
  store.load();
  ensureShape(store);
  ensureSchoolShape(store);
  ensureSchoolExtras(store);
  const audit = createAudit(store);
  if (store.isNew) { seed(store, config, audit); log.info(`Initialised new data directory at ${config.dataDir}`); }

  const auth = createAuth({ store, config, audit });
  const bootstrap = await auth.bootstrapAdmin();
  if (config.seedSchoolDemoData && store.isNew) await seedSchoolDemo(store, process.env.DEMO_PASSWORD, audit);
  const notifier = createNotifier({ store });
  const alerting = createAlerting({ store, notifier, audit, config });
  const intelligence = createIntelligence({ store, config, notifier, audit });
  const monitor = createMonitor({ store, config, alerting, onSample: intelligence.recordAssetSample });
  let network = null;
  const monitoringSnapshotProvider = async () => {
    let database = { engine: 'JSON document store', fileBytes: null, lastModified: null };
    try { const stat = await fsp.stat(path.join(config.dataDir, 'db.json')); database = { ...database, fileBytes: stat.size, lastModified: stat.mtime.toISOString() }; } catch { /* initial database file may not have flushed */ }
    const assets = store.data.assets.filter((asset) => asset.monitoringEnabled !== false);
    const applicationObservability = intelligence.snapshot();
    return {
      format: 'MOAUM-MONITORING-SNAPSHOT-1',
      snapshotVersion: 2,
      capturedAt: new Date().toISOString(),
      captureWindow: { assetTelemetry: 'all retained samples (approximately 24 hours)', databaseTelemetry: 'all retained samples', hostNetworkTelemetry: 'all retained samples (up to 24 hours)', applicationTelemetry: 'retained minute buckets (up to 7 days)' },
      requestHistory: intelligence.history('7d'),
      requestHistoryRaw: applicationObservability.requestBuckets,
      requestOverview: intelligence.overview().application,
      applicationObservability,
      database,
      databaseHistory: monitor.databaseHistory(1440, 48),
      databaseSamples: monitor.databaseSamples(),
      hostNetwork: network?.snapshot?.() || null,
      assetTelemetry: assets.map((asset) => ({ assetId: asset.id, name: asset.name, type: asset.type, status: asset.status, lastChecked: asset.lastChecked, telemetrySource: asset.check?.type || 'NONE', series: monitor.series(asset.id, 1440, 48), history: monitor.history(asset.id) })),
    };
  };
  const backup = createBackupService({ store, config, alerting, audit, notifier, snapshotProvider: monitoringSnapshotProvider });
  const recovery = createRecovery({ store, config, backup, monitor, alerting, audit, notifier });
  const offsite = createOffsiteService({ config, store, monitoringSnapshotProvider });
  await offsite.init();
  const storage = createStorageService({ config, offsite, backup });
  network = createNetworkMonitor({ config });
  await network.init();
  monitor.hooks.getRpoState = (a) => backup.rpoState(a);
  backup.init();
  recovery.init();
  await store.flush();

  const app = createApp({ trustProxy: config.trustProxy, publicDir: path.join(config.root, 'public'), quiet: config.quiet, onRequestMetric: intelligence.recordRequest });
  const ctx = { store, config, auth, audit, monitor, intelligence, alerting, backup, recovery, notifier, network, storage, offsite };
  registerApi(app, ctx);
  registerSchoolApi(app, ctx);
  registerSchoolExtras(app, ctx);

  const server = http.createServer(app.handle);
  server.requestTimeout = 60000;
  server.headersTimeout = 15000;
  server.keepAliveTimeout = 65000;

  let started = false;
  async function start() {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(config.port, config.host, resolve); });
    started = true;
    monitor.start();
    intelligence.start();
    network.start();
    backup.startScheduler();
    offsite.startScheduler();
    const addr = server.address();
    log.info(`CampusResilience v${config.version} listening on http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${addr.port}`);
    return addr.port;
  }

  async function stop() {
    if (started) await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
    await monitor.stop();
    intelligence.stop();
    await network.stop();
    offsite.stopScheduler();
    await backup.stop();
    await recovery.idle();
    auth.stop();
    await store.flush();
    store.releaseLock();
  }

  return { config, store, server, app, start, stop, bootstrap, ...ctx };
}

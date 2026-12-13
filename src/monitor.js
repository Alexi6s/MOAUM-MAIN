// Sampling engine: probes every monitored asset, stores time series, drives alert evaluation.
import { LocalProbe, probeHttp, probeTcp, probeHost, resolveAssetHost } from './probes.js';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { clamp, round, nowIso } from './util.js';
import { log } from './log.js';
import { aggregateSeries } from './monitoring-analytics.js';

const STATUS_CODE = { ONLINE: 0, DEGRADED: 1, OFFLINE: 2, UNKNOWN: 3 };
// point layout: [t, cpu, mem, disk, net, latency, statusCode]
const P = { t: 0, cpu: 1, mem: 2, disk: 3, net: 4, lat: 5, st: 6 };

export function createMonitor({ store, config, alerting, onSample = null }) {
  const metrics = new Map(Object.entries(store.loadMetrics()));
  const local = new LocalProbe(config.dataDir);
  const hooks = { getRpoState: null };
  const maxPoints = Math.min(20000, Math.ceil((86400 / config.sampleIntervalSec) * 1.1) + 30);
  let timer = null; let persistTimer = null; let running = false;
  const th = () => store.data.settings.thresholds;


  async function measure(asset) {
    const check = asset.check || { type: 'NONE' };
    const nulls = { cpu: null, mem: null, disk: null, net: null };
    try {
      switch (check.type) {
        case 'LOCAL': return { status: 'ONLINE', ...(await local.sample()), detail: 'Local host metrics' };
        case 'HTTP': {
          const r = await probeHttp(check.target, 5000);
          const slow = r.status === 'ONLINE' && r.latencyMs > th().slowResponseMs;
          return { status: slow ? 'DEGRADED' : r.status, ...nulls, latency: r.latencyMs, detail: slow ? `${r.detail}, slow response (${r.latencyMs} ms)` : r.detail };
        }
        case 'TCP': {
          const r = await probeTcp(check.target, 4000);
          const slow = r.status === 'ONLINE' && r.latencyMs > th().slowResponseMs;
          return { status: slow ? 'DEGRADED' : r.status, ...nulls, latency: r.latencyMs, detail: slow ? `${r.detail}, slow connect (${r.latencyMs} ms)` : r.detail };
        }
        case 'SIMULATED': return { status: 'UNKNOWN', ...nulls, latency: null, detail: 'Legacy simulated probe disabled. Configure a real LOCAL, HTTP or TCP check.' };
        default: { const host = resolveAssetHost(asset); if (host) { const r = await probeHost(host); return { status: r.status, ...nulls, latency: r.latencyMs, detail: r.detail }; } return { status: 'UNKNOWN', ...nulls, latency: null, detail: 'No address or hostname configured for automatic reachability monitoring' }; }
      }
    } catch (err) {
      log.error(`probe failed for ${asset.id}`, err);
      return { status: 'UNKNOWN', ...nulls, latency: null, detail: `Probe error: ${err.message}` };
    }
  }

  function apply(asset, m) {
    const prev = asset.status;
    const previousAt = asset.lastChecked ? Date.parse(asset.lastChecked) : NaN;
    asset.status = m.status;
    asset.cpuUsage = m.cpu; asset.memoryUsage = m.mem; asset.diskUsage = m.disk;
    asset.networkThroughputKBps = m.net ?? null;
    asset.latencyMs = m.latency ?? null;
    asset.statusDetail = m.detail;
    asset.lastChecked = nowIso();
    if (prev !== m.status) asset.statusSince = nowIso();
    if (m.status !== 'UNKNOWN') {
      const elapsed = Number.isFinite(previousAt) ? Math.max(0, Math.min(Date.now() - previousAt, config.sampleIntervalSec * 2000)) : 0;
      asset.uptimeObservedMs = (asset.uptimeObservedMs || 0) + elapsed;
      if (prev !== 'OFFLINE' && prev !== 'UNKNOWN') asset.uptimeUpMs = (asset.uptimeUpMs || 0) + elapsed;
      asset.uptime = asset.uptimeObservedMs > 0
        ? round((asset.uptimeUpMs / asset.uptimeObservedMs) * 100, 3)
        : null;
    }
    let arr = metrics.get(asset.id);
    if (!arr) { arr = []; metrics.set(asset.id, arr); }
    arr.push([Date.now(), m.cpu, m.mem, m.disk, m.net, m.latency ?? null, STATUS_CODE[m.status] ?? 3]);
    if (arr.length > maxPoints) arr.splice(0, arr.length - maxPoints);
  }

  /** Probe one asset now, update it and evaluate alerts. */
  async function checkAsset(asset) {
    const m = await measure(asset);
    apply(asset, m);
    try { onSample?.(asset, m); } catch (err) { log.error(`intelligence sample hook failed for ${asset.id}`, err); }
    alerting.evaluate(asset, m);
    return m;
  }

  function evaluateBackups() {
    if (!hooks.getRpoState) return;
    for (const a of store.data.assets) {
      if (!a.backupEnabled || a.backup?.mode === 'NONE') continue;
      alerting.evaluateBackup(a, hooks.getRpoState(a));
    }
  }

  async function sampleDatabase() {
    try {
      const stat = await fsp.stat(path.join(config.dataDir, 'db.json'));
      const collections = Object.entries(store.data).filter(([key, value]) => !['sessions', 'databaseMetrics', 'users', 'auditLogs', 'auditMeta'].includes(key) && (Array.isArray(value) || (value && typeof value === 'object')));
      const samples = store.data.databaseMetrics ||= [];
      samples.push({ t: Date.now(), fileBytes: stat.size, recordCount: collections.reduce((sum, [, value]) => sum + (Array.isArray(value) ? value.length : Object.keys(value).length), 0), collectionCount: collections.length });
      if (samples.length > 8640) samples.splice(0, samples.length - 8640);
    } catch (err) {
      if (err.code !== 'ENOENT') log.warn(`database telemetry sample unavailable: ${err.message}`);
    }
  }

  async function sampleAll() {
    if (running) return;
    running = true;
    try {
      const list = store.data.assets.filter((a) => a.monitoringEnabled !== false);
      for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map((a) => checkAsset(a)));
      evaluateBackups();
      await sampleDatabase();
      store.save();
    } catch (err) { log.error('sample cycle failed', err); } finally { running = false; }
  }

  // Historical synthetic backfill is intentionally disabled. Charts only show observed samples.
  function backfill() { return false; }

  function bucketize(points, from, to, buckets) {
    const size = (to - from) / buckets;
    const acc = Array.from({ length: buckets }, () => ({ n: 0, up: 0, v: { cpu: [0, 0], mem: [0, 0], disk: [0, 0], net: [0, 0], lat: [0, 0] } }));
    for (const p of points) {
      if (p[P.t] < from || p[P.t] > to) continue;
      const b = acc[Math.min(buckets - 1, Math.floor((p[P.t] - from) / size))];
      for (const [k, i] of [['cpu', P.cpu], ['mem', P.mem], ['disk', P.disk], ['net', P.net], ['lat', P.lat]]) {
        if (p[i] != null) { b.v[k][0] += p[i]; b.v[k][1]++; }
      }
      if (p[P.st] !== 3) { b.n++; if (p[P.st] !== 2) b.up++; }
    }
    return acc.map((b, i) => {
      const avg = (k) => (b.v[k][1] ? round(b.v[k][0] / b.v[k][1], 1) : null);
      return { t: Math.round(from + size * (i + 0.5)), cpu: avg('cpu'), memory: avg('mem'), disk: avg('disk'), network: avg('net'), latency: avg('lat'), availability: b.n ? round((b.up / b.n) * 100, 2) : null };
    });
  }

  function series(assetId, rangeMin = 1440, buckets = 48) {
    const to = Date.now(); const from = to - rangeMin * 60000;
    return bucketize(metrics.get(assetId) || [], from, to, buckets);
  }

  function aggregate(assetIds = [], rangeMin = 60, buckets = 48, keys = ['cpu', 'memory', 'latency', 'network', 'availability']) {
    const to = Date.now(); const from = to - rangeMin * 60000;
    const perAsset = assetIds.map((id) => metrics.has(id) ? bucketize(metrics.get(id), from, to, buckets) : [] ).filter((rows) => rows.length);
    return aggregateSeries(perAsset, keys);
  }

  // Full retained telemetry is used only by encrypted backup snapshots and authorised exports.
  function history(assetId) {
    const rows = metrics.get(assetId) || [];
    return rows.map((point) => ({
      t: point[P.t], cpu: point[P.cpu], memory: point[P.mem], disk: point[P.disk],
      network: point[P.net], latency: point[P.lat],
      availability: point[P.st] === STATUS_CODE.OFFLINE ? 0 : point[P.st] === STATUS_CODE.UNKNOWN ? null : 100,
      status: Object.keys(STATUS_CODE).find((key) => STATUS_CODE[key] === point[P.st]) || 'UNKNOWN',
    }));
  }

  function databaseSamples() { return (store.data.databaseMetrics || []).map((sample) => ({ ...sample })); }

  function overview(rangeMin = 1440, buckets = 48) {
    const to = Date.now(); const from = to - rangeMin * 60000;
    const per = store.data.assets.filter((a) => metrics.has(a.id)).map((a) => bucketize(metrics.get(a.id), from, to, buckets));
    return Array.from({ length: buckets }, (_, i) => {
      const t = per[0]?.[i]?.t ?? Math.round(from + ((to - from) / buckets) * (i + 0.5));
      const mean = (k) => { const v = per.map((s) => s[i][k]).filter((x) => x != null); return v.length ? round(v.reduce((a, b) => a + b, 0) / v.length, 1) : null; };
      return { t, cpu: mean('cpu'), memory: mean('memory'), disk: mean('disk'), latency: mean('latency'), network: mean('network'), availability: mean('availability') };
    });
  }

  function databaseHistory(rangeMin = 60, buckets = 48) {
    const to = Date.now(); const from = to - rangeMin * 60000; const size = (to - from) / buckets;
    const acc = Array.from({ length: buckets }, () => ({ fileBytes: 0, fileCount: 0, records: 0, recordCount: 0 }));
    for (const sample of store.data.databaseMetrics || []) {
      if (sample.t < from || sample.t > to) continue;
      const index = Math.min(buckets - 1, Math.floor((sample.t - from) / size)); const bucket = acc[index];
      if (Number.isFinite(sample.fileBytes)) { bucket.fileBytes += sample.fileBytes; bucket.fileCount++; }
      if (Number.isFinite(sample.recordCount)) { bucket.records += sample.recordCount; bucket.recordCount++; }
    }
    return acc.map((bucket, index) => ({
      t: Math.round(from + size * (index + 0.5)),
      fileSizeMB: bucket.fileCount ? round(bucket.fileBytes / bucket.fileCount / (1024 * 1024), 3) : null,
      recordCount: bucket.recordCount ? round(bucket.records / bucket.recordCount, 1) : null,
    }));
  }

  const forget = (assetId) => { metrics.delete(assetId); };
  const persist = () => store.writeMetrics(Object.fromEntries(metrics)).catch((e) => log.error('metrics persist failed', e));

  function start() {
    timer = setInterval(() => { sampleAll(); }, config.sampleIntervalSec * 1000);
    timer.unref?.();
    persistTimer = setInterval(persist, 120000);
    persistTimer.unref?.();
    setTimeout(() => { sampleAll(); }, 500).unref?.();
  }

  async function stop() {
    clearInterval(timer); clearInterval(persistTimer);
    await persist();
  }

  return { start, stop, sampleAll, sampleDatabase, checkAsset, series, aggregate, overview, databaseHistory, databaseSamples, history, backfill, forget, hooks, persist };
}

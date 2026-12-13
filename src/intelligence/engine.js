import { uid, nowIso, round } from '../util.js';
import { calculateUtilization, classifyCapacity, estimateTimeToCapacity, percentile, rollingStats } from './analytics.js';

const MAX_BUCKETS = 60 * 24 * 7;
const MAX_EVENTS = 500;
const MAX_REQUEST_SAMPLES = 20000;
const METRIC_LABELS = {
  cpuPercent: 'CPU utilisation', memoryPercent: 'Memory utilisation', diskPercent: 'Disk utilisation',
  networkKBps: 'Network throughput', requestsPerSecond: 'Application request rate',
};
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const minuteKey = (at) => Math.floor(at / 60000) * 60000;

function ensureState(store) {
  const root = store.data.intelligence ||= {};
  root.capacityProfiles = Array.isArray(root.capacityProfiles) ? root.capacityProfiles.filter((p) => p && typeof p.resourceId === 'string' && typeof p.metric === 'string') : [];
  root.events = Array.isArray(root.events) ? root.events.filter((e) => e && typeof e.id === 'string' && typeof e.key === 'string') : [];
  root.requestBuckets = Array.isArray(root.requestBuckets) ? root.requestBuckets.filter((b) => b && finite(b.at) && finite(b.count)) : [];
  root.lastEvaluated = root.lastEvaluated && typeof root.lastEvaluated === 'object' && !Array.isArray(root.lastEvaluated) ? root.lastEvaluated : {};
  root.updatedAt ||= nowIso();
  return root;
}

export function createIntelligence({ store, config, notifier, audit }) {
  const state = ensureState(store);
  const requestSamples = [];
  const bucketIndex = new Map(state.requestBuckets.map((b) => [b.at, b]));
  const resourceSamples = new Map();
  let persistTimer = null;

  function save() {
    state.updatedAt = nowIso();
    store.save();
  }

  function bucketFor(at) {
    const key = minuteKey(at);
    let bucket = bucketIndex.get(key);
    if (!bucket) {
      bucket = { at: key, count: 0, errors: 0, latencyTotal: 0, latencyCount: 0, latencyMax: 0, methods: {} };
      state.requestBuckets.push(bucket);
      bucketIndex.set(key, bucket);
      state.requestBuckets.sort((a, b) => a.at - b.at);
      if (state.requestBuckets.length > MAX_BUCKETS) {
        const removed = state.requestBuckets.splice(0, state.requestBuckets.length - MAX_BUCKETS);
        for (const old of removed) bucketIndex.delete(old.at);
      }
    }
    return bucket;
  }

  function recordRequest({ method, path, statusCode, durationMs, at = Date.now() } = {}) {
    if (!finite(at) || !finite(statusCode) || !finite(durationMs)) return;
    if (typeof path === 'string' && (/^\/api\/v1\/(?:intelligence|monitoring|network|ops-copilot)(?:\/|$)/.test(path) || ['/healthz', '/readyz'].includes(path))) return;
    const sample = { at, status: statusCode, durationMs: Math.max(0, durationMs), method: String(method || 'GET').toUpperCase().slice(0, 8) };
    requestSamples.push(sample);
    const cutoff = at - 15 * 60 * 1000;
    while (requestSamples.length && (requestSamples.length > MAX_REQUEST_SAMPLES || requestSamples[0].at < cutoff)) requestSamples.shift();
    const b = bucketFor(at);
    b.count++;
    if (statusCode >= 500) b.errors++;
    b.latencyTotal += sample.durationMs;
    b.latencyCount++;
    b.latencyMax = Math.max(b.latencyMax, sample.durationMs);
    b.methods[sample.method] = (b.methods[sample.method] || 0) + 1;
  }

  function requestWindow(windowMs = 60000, at = Date.now()) {
    const rows = requestSamples.filter((s) => s.at > at - windowMs && s.at <= at);
    const stats = rollingStats(rows);
    return {
      ...stats,
      requestsPerSecond: round(stats.count / (windowMs / 1000), 3),
      p95LatencyMs: percentile(rows.map((r) => r.durationMs), 0.95),
      windowSeconds: windowMs / 1000,
    };
  }

  function requestTrend(at = Date.now()) {
    const current = requestWindow(5 * 60000, at);
    const previous = requestWindow(5 * 60000, at - 5 * 60000);
    const increasePerSecond = current.requestsPerSecond == null || previous.requestsPerSecond == null
      ? null : round((current.requestsPerSecond - previous.requestsPerSecond) / 300, 6);
    return { currentRate: current.requestsPerSecond, previousRate: previous.requestsPerSecond, increasePerSecond };
  }

  function profileKey(resourceId, metric) { return `${resourceId}:${metric}`; }
  function getProfile(resourceId, metric) { return state.capacityProfiles.find((p) => p.resourceId === resourceId && p.metric === metric) || null; }

  function pushEvent({ key, resourceId, resourceName, metric, severity, value, unit, message, at = nowIso() }) {
    let event = state.events.find((e) => e.key === key && e.status === 'OPEN');
    if (event) {
      const ranks = { INFO: 1, WARNING: 2, CRITICAL: 3, EMERGENCY: 4 };
      const previousSeverity = event.severity;
      event.lastSeenAt = at;
      event.severity = severity;
      event.value = value;
      event.message = message;
      event.occurrences++;
      if ((ranks[severity] || 0) > (ranks[previousSeverity] || 0)) {
        notifier?.notify?.(`MOAUM Network Intelligence: escalation to ${severity} - ${message}`, { eventId: event.id, resourceId, metric });
        audit?.record?.({ user: 'system', role: 'SYSTEM', action: 'INTELLIGENCE_EVENT_ESCALATED', resource: `${resourceName || resourceId}: ${metric}`, details: { previousSeverity, severity, value, unit } });
      }
      return event;
    }
    event = {
      id: uid('nie'), key, resourceId, resourceName, metric, metricLabel: METRIC_LABELS[metric] || metric,
      severity, value, unit, message, status: 'OPEN', occurrences: 1,
      firstSeenAt: at, lastSeenAt: at, acknowledgedAt: null, acknowledgedBy: null, resolvedAt: null,
    };
    state.events.unshift(event);
    if (state.events.length > MAX_EVENTS) state.events.length = MAX_EVENTS;
    notifier?.notify?.(`MOAUM Network Intelligence: ${severity} - ${message}`, { eventId: event.id, resourceId, metric });
    audit?.record?.({ user: 'system', role: 'SYSTEM', action: 'INTELLIGENCE_EVENT_OPENED', resource: `${resourceName || resourceId}: ${metric}`, details: { severity, value, unit } });
    return event;
  }

  function resolveEvent(key) {
    const event = state.events.find((e) => e.key === key && e.status === 'OPEN');
    if (!event) return;
    event.status = 'RESOLVED';
    event.resolvedAt = nowIso();
    event.message = `${event.message} (condition cleared)`;
    audit?.record?.({ user: 'system', role: 'SYSTEM', action: 'INTELLIGENCE_EVENT_RESOLVED', resource: `${event.resourceName || event.resourceId}: ${event.metric}` });
  }

  function evaluateResourceMetric(asset, metric, value, unit) {
    const key = profileKey(asset.id, metric);
    const profile = getProfile(asset.id, metric);
    const isPercentMetric = ['cpuPercent', 'memoryPercent', 'diskPercent'].includes(metric);
    const capacity = profile?.testedCapacity ?? (isPercentMetric ? 100 : null);
    if (!finite(value) || !finite(capacity) || capacity <= 0) return;
    const utilization = calculateUtilization(value, capacity);
    const thresholds = profile ? {
      warning: profile.warningPercent, critical: profile.criticalPercent, saturation: profile.saturationPercent,
    } : { warning: metric === 'diskPercent' ? 85 : 85, critical: 95, saturation: 98 };
    const classification = classifyCapacity(utilization, thresholds);
    const previous = state.lastEvaluated[key];
    const samples = previous?.classification === classification ? (previous.samples || 0) + 1 : 1;
    const active = state.events.find((e) => e.key === key && e.status === 'OPEN');
    state.lastEvaluated[key] = { classification, samples, updatedAt: nowIso() };
    if (['WARNING', 'CRITICAL', 'SATURATION_RISK'].includes(classification) && (classification === 'SATURATION_RISK' || samples >= 2)) {
      const severity = classification === 'WARNING' ? 'WARNING' : classification === 'CRITICAL' ? 'CRITICAL' : 'EMERGENCY';
      pushEvent({ key, resourceId: asset.id, resourceName: asset.name, metric, severity, value, unit,
        message: `${asset.name}: ${METRIC_LABELS[metric]} is ${round(value, 1)} ${unit} (${utilization}% of tested capacity).` });
    } else if (classification === 'NORMAL' && active) {
      const clearBelow = Math.max(0, (thresholds.warning ?? 85) - 3);
      const clearSamples = previous?.classification === 'CLEAR' ? (previous.samples || 0) + 1 : 1;
      state.lastEvaluated[key] = { classification: 'CLEAR', samples: clearSamples, updatedAt: nowIso() };
      if (utilization <= clearBelow && clearSamples >= 2) resolveEvent(key);
    } else if (classification === 'UNKNOWN') {
      // Missing telemetry must not clear an existing incident.
      return;
    }
  }

  function recordAssetSample(asset, measurement) {
    if (!asset?.id || !measurement || typeof measurement !== 'object') return;
    const at = Date.now();
    const metrics = {
      cpuPercent: measurement.cpu, memoryPercent: measurement.mem, diskPercent: measurement.disk,
      networkKBps: measurement.net, latencyMs: measurement.latency,
    };
    let rows = resourceSamples.get(asset.id);
    if (!rows) { rows = []; resourceSamples.set(asset.id, rows); }
    rows.push({ at, ...metrics });
    if (rows.length > 180) rows.splice(0, rows.length - 180);
    evaluateResourceMetric(asset, 'cpuPercent', metrics.cpuPercent, '%');
    evaluateResourceMetric(asset, 'memoryPercent', metrics.memoryPercent, '%');
    evaluateResourceMetric(asset, 'diskPercent', metrics.diskPercent, '%');
    evaluateResourceMetric(asset, 'networkKBps', metrics.networkKBps, 'KB/s');
  }

  function setCapacityProfile(input, actor = 'system') {
    const { resourceId, metric, testedCapacity, warningPercent = 60, criticalPercent = 75, saturationPercent = 90, unit = null } = input || {};
    const supported = ['cpuPercent', 'memoryPercent', 'diskPercent', 'networkKBps', 'requestsPerSecond'];
    if (typeof resourceId !== 'string' || !resourceId.trim() || !supported.includes(metric)) throw new Error('A valid resourceId and supported metric are required');
    if (!finite(testedCapacity) || testedCapacity <= 0) throw new Error('testedCapacity must be a positive number established by capacity testing');
    if (['cpuPercent', 'memoryPercent', 'diskPercent'].includes(metric) && testedCapacity > 100) throw new Error('Percentage metrics must use a tested capacity no greater than 100');
    if (![warningPercent, criticalPercent, saturationPercent].every(finite) || warningPercent < 1 || saturationPercent > 100 || !(warningPercent < criticalPercent && criticalPercent < saturationPercent)) throw new Error('Thresholds must be ordered percentages between 1 and 100');
    const resourceExists = resourceId === 'MOAUM_APPLICATION' || (store.data.assets || []).some((a) => a.id === resourceId && a.monitoringEnabled);
    if (!resourceExists) throw new Error('Unknown monitored resource');
    let profile = getProfile(resourceId, metric);
    const created = !profile;
    if (!profile) { profile = { id: uid('cap'), resourceId, metric }; state.capacityProfiles.push(profile); }
    const actorEmail = typeof actor === 'string' ? actor : (actor?.email || 'system');
    const actorRole = typeof actor === 'object' ? (actor?.role || 'SYSTEM') : 'SYSTEM';
    Object.assign(profile, { testedCapacity, warningPercent, criticalPercent, saturationPercent, unit: unit || (metric.endsWith('Percent') ? '%' : metric === 'networkKBps' ? 'KB/s' : 'requests/s'), updatedAt: nowIso(), updatedBy: actorEmail });
    audit?.record?.({ user: actorEmail, role: actorRole, action: created ? 'INTELLIGENCE_CAPACITY_PROFILE_CREATED' : 'INTELLIGENCE_CAPACITY_PROFILE_UPDATED', resource: `${resourceId}:${metric}`, details: { testedCapacity, warningPercent, criticalPercent, saturationPercent } });
    save();
    return { ...profile };
  }

  function evaluateApplication() {
    const current = requestWindow(60000);
    const profile = getProfile('MOAUM_APPLICATION', 'requestsPerSecond');
    if (profile) {
      const utilization = calculateUtilization(current.requestsPerSecond, profile.testedCapacity);
      const classification = classifyCapacity(utilization, { warning: profile.warningPercent, critical: profile.criticalPercent, saturation: profile.saturationPercent });
      const key = profileKey('MOAUM_APPLICATION', 'requestsPerSecond');
      if (['WARNING', 'CRITICAL', 'SATURATION_RISK'].includes(classification)) {
        const severity = classification === 'WARNING' ? 'WARNING' : classification === 'CRITICAL' ? 'CRITICAL' : 'EMERGENCY';
        pushEvent({ key, resourceId: 'MOAUM_APPLICATION', resourceName: 'MOAUM Application', metric: 'requestsPerSecond', severity, value: current.requestsPerSecond, unit: 'requests/s', message: `MOAUM request rate is ${current.requestsPerSecond} requests/s (${utilization}% of tested sustainable capacity).` });
      } else resolveEvent(key);
    }
    const errorKey = 'MOAUM_APPLICATION:errorRate';
    if (current.count >= 10 && current.errorRatePercent >= 5) {
      pushEvent({ key: errorKey, resourceId: 'MOAUM_APPLICATION', resourceName: 'MOAUM Application', metric: 'errorRate', severity: current.errorRatePercent >= 20 ? 'EMERGENCY' : 'CRITICAL', value: current.errorRatePercent, unit: '%', message: `MOAUM HTTP 5xx error rate is ${current.errorRatePercent}% over the last minute.` });
    } else resolveEvent(errorKey);
    const latencyKey = 'MOAUM_APPLICATION:latency';
    if (current.count >= 10 && current.p95LatencyMs != null && current.p95LatencyMs >= 2000) {
      pushEvent({ key: latencyKey, resourceId: 'MOAUM_APPLICATION', resourceName: 'MOAUM Application', metric: 'latency', severity: current.p95LatencyMs >= 5000 ? 'EMERGENCY' : 'WARNING', value: current.p95LatencyMs, unit: 'ms', message: `MOAUM application p95 latency is ${current.p95LatencyMs} ms over the last minute.` });
    } else resolveEvent(latencyKey);

    const recentMinute = state.requestBuckets.filter((b) => b.at >= Date.now() - 60000 && b.at <= Date.now());
    const baseline = state.requestBuckets.filter((b) => b.at >= Date.now() - 61 * 60000 && b.at < Date.now() - 60000 && b.count > 0);
    if (baseline.length >= 10 && current.count >= 20) {
      const rates = baseline.map((b) => b.count / 60);
      const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
      const variance = rates.reduce((a, b) => a + ((b - mean) ** 2), 0) / rates.length;
      const deviation = Math.sqrt(variance);
      const currentRate = recentMinute.reduce((n, b) => n + b.count, 0) / 60;
      const anomaly = currentRate > Math.max(mean * 1.5, mean + (3 * deviation));
      const anomalyKey = 'MOAUM_APPLICATION:trafficAnomaly';
      if (anomaly) pushEvent({ key: anomalyKey, resourceId: 'MOAUM_APPLICATION', resourceName: 'MOAUM Application', metric: 'trafficAnomaly', severity: 'WARNING', value: currentRate, unit: 'requests/s', message: `MOAUM request rate is unusually high compared with its recent baseline (${round(mean, 2)} requests/s).` });
      else resolveEvent(anomalyKey);
    } else resolveEvent('MOAUM_APPLICATION:trafficAnomaly');
  }

  function tick() {
    evaluateApplication();
    const cutoff = Date.now() - 7 * 86400 * 1000;
    state.requestBuckets = state.requestBuckets.filter((b) => b.at >= cutoff);
    for (const [at] of bucketIndex) if (at < cutoff) bucketIndex.delete(at);
    save();
  }

  function overview() {
    const now = Date.now();
    const appNow = requestWindow(60000, now);
    const appFive = requestWindow(5 * 60000, now);
    const assets = store.data.assets || [];
    const monitored = assets.filter((a) => a.monitoringEnabled);
    const activeEvents = state.events.filter((e) => e.status === 'OPEN');
    const activeAlerts = (store.data.alerts || []).filter((e) => e.status !== 'RESOLVED');
    const activeIncidents = (store.data.incidents || []).filter((e) => e.status !== 'RESOLVED');
    let highest = activeEvents.reduce((s, e) => Math.max(s, e.severity === 'EMERGENCY' ? 4 : e.severity === 'CRITICAL' ? 3 : e.severity === 'WARNING' ? 2 : 1), 0);
    for (const a of activeAlerts) highest = Math.max(highest, a.severity === 'EMERGENCY' ? 4 : a.severity === 'CRITICAL' ? 3 : a.severity === 'WARNING' ? 2 : 1);
    for (const i of activeIncidents) highest = Math.max(highest, i.severity === 'EMERGENCY' ? 4 : i.severity === 'CRITICAL' ? 3 : i.severity === 'WARNING' ? 2 : 1);
    for (const a of monitored) {
      if (a.status === 'OFFLINE') highest = Math.max(highest, ['CRITICAL', 'HIGH'].includes(a.criticality) ? 4 : 3);
      else if (a.status === 'DEGRADED') highest = Math.max(highest, ['CRITICAL', 'HIGH'].includes(a.criticality) ? 3 : 2);
    }
    const risk = highest >= 4 ? 'EMERGENCY' : highest === 3 ? 'CRITICAL' : highest === 2 ? 'WARNING' : 'NORMAL';
    const appProfile = getProfile('MOAUM_APPLICATION', 'requestsPerSecond');
    const appUtilization = appProfile ? calculateUtilization(appNow.requestsPerSecond, appProfile.testedCapacity) : null;
    const trend = requestTrend(now);
    const forecastSeconds = appProfile ? estimateTimeToCapacity(trend.currentRate, appProfile.testedCapacity, trend.increasePerSecond) : null;
    const statuses = { HEALTHY: 0, DEGRADED: 0, OFFLINE: 0, UNKNOWN: 0 };
    for (const a of monitored) statuses[a.status === 'ONLINE' ? 'HEALTHY' : a.status === 'DEGRADED' ? 'DEGRADED' : a.status === 'OFFLINE' ? 'OFFLINE' : 'UNKNOWN']++;
    return {
      generatedAt: nowIso(), risk, activeEvents: activeEvents.length, activePlatformAlerts: activeAlerts.length, activePlatformIncidents: activeIncidents.length,
      resources: { total: monitored.length, ...statuses },
      application: {
        requestsLastMinute: appNow.count, requestsPerSecond: appNow.requestsPerSecond,
        requestsPerSecondFiveMinute: appFive.requestsPerSecond,
        averageLatencyMs: appNow.averageLatencyMs, p95LatencyMs: appNow.p95LatencyMs,
        errorRatePercent: appNow.errorRatePercent, maxLatencyMs: appNow.maxLatencyMs,
        testedCapacity: appProfile?.testedCapacity ?? null, capacityUtilizationPercent: appUtilization,
        forecastSecondsToCapacity: forecastSeconds,
        trend: { currentFiveMinuteRate: trend.currentRate, previousFiveMinuteRate: trend.previousRate, increasePerSecond: trend.increasePerSecond },
      },
      telemetry: { application: 'ACTIVE', server: 'ACTIVE_IF_LOCAL_PROBE_CONFIGURED', networkInterface: 'ACTIVE_IF_OS_COUNTERS_AVAILABLE', networkDevices: 'NOT_CONFIGURED', database: 'NOT_CONFIGURED' },
      policy: { mode: 'MONITOR_AND_ALERT_ONLY', automaticRemediation: false },
      dataQuality: { requestSamplesInMemory: requestSamples.length, lastPersistedAt: state.updatedAt },
    };
  }

  function capacity() {
    const assets = new Map((store.data.assets || []).map((a) => [a.id, a]));
    const app = requestWindow(60000);
    return state.capacityProfiles.map((p) => {
      const asset = assets.get(p.resourceId);
      const current = p.resourceId === 'MOAUM_APPLICATION' ? app.requestsPerSecond : ({ cpuPercent: asset?.cpuUsage, memoryPercent: asset?.memoryUsage, diskPercent: asset?.diskUsage, networkKBps: asset?.networkThroughputKBps ?? null })[p.metric];
      const utilization = calculateUtilization(current, p.testedCapacity);
      const classification = classifyCapacity(utilization, { warning: p.warningPercent, critical: p.criticalPercent, saturation: p.saturationPercent });
      const rows = resourceSamples.get(p.resourceId) || [];
      if (p.resourceId === 'MOAUM_APPLICATION' && p.metric === 'requestsPerSecond') {
        const trend = requestTrend();
        return { ...p, resourceName: 'MOAUM Application', currentValue: finite(current) ? current : null, utilizationPercent: utilization, classification, secondsToCapacity: estimateTimeToCapacity(trend.currentRate, p.testedCapacity, trend.increasePerSecond) };
      }
      const recent = rows.filter((r) => r.at > Date.now() - 5 * 60000).map((r) => ({ at: r.at, value: r[p.metric === 'cpuPercent' ? 'cpuPercent' : p.metric === 'memoryPercent' ? 'memoryPercent' : p.metric === 'diskPercent' ? 'diskPercent' : 'networkKBps'] })).filter((r) => finite(r.value));
      let secondsToCapacity = null;
      if (recent.length >= 2) {
        const first = recent[0]; const last = recent[recent.length - 1];
        const perSecond = (last.value - first.value) / ((last.at - first.at) / 1000);
        secondsToCapacity = estimateTimeToCapacity(current, p.testedCapacity, perSecond);
      }
      return { ...p, resourceName: p.resourceId === 'MOAUM_APPLICATION' ? 'MOAUM Application' : asset?.name || p.resourceId, currentValue: finite(current) ? current : null, utilizationPercent: utilization, classification, secondsToCapacity };
    });
  }

  function resources() {
    return (store.data.assets || []).filter((a) => a.monitoringEnabled).map((a) => ({
      id: a.id, name: a.name, type: a.type, criticality: a.criticality, status: a.status,
      cpuPercent: a.cpuUsage ?? null, memoryPercent: a.memoryUsage ?? null, diskPercent: a.diskUsage ?? null,
      latencyMs: a.latencyMs ?? null, networkKBps: a.networkThroughputKBps ?? null, lastChecked: a.lastChecked ?? null, checkType: a.check?.type || 'NONE',
    }));
  }

  function history(range = '24h') {
    const durations = { '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 };
    const minutes = durations[range] || 1440;
    const from = Date.now() - minutes * 60000;
    const rows = state.requestBuckets.filter((b) => b.at >= from);
    const bucketSize = minutes <= 60 ? 1 : minutes <= 360 ? 5 : minutes <= 1440 ? 15 : 60;
    const groups = new Map();
    for (const row of rows) {
      const at = Math.floor(row.at / (bucketSize * 60000)) * bucketSize * 60000;
      const g = groups.get(at) || { at, requests: 0, errors: 0, latencyTotal: 0, latencyCount: 0 };
      g.requests += row.count; g.errors += row.errors; g.latencyTotal += row.latencyTotal; g.latencyCount += row.latencyCount;
      groups.set(at, g);
    }
    return [...groups.values()].sort((a, b) => a.at - b.at).map((g) => ({
      t: g.at, requestsPerSecond: round(g.requests / (bucketSize * 60), 3),
      errorRatePercent: g.requests ? round(g.errors / g.requests * 100, 2) : 0,
      averageLatencyMs: g.latencyCount ? round(g.latencyTotal / g.latencyCount, 1) : null,
    }));
  }

  function acknowledge(id, actor) {
    const event = state.events.find((e) => e.id === id);
    if (!event) return null;
    if (event.status === 'OPEN' && !event.acknowledgedAt) {
      const actorEmail = typeof actor === 'string' ? actor : (actor?.email || 'system');
      const actorRole = typeof actor === 'object' ? (actor?.role || 'SYSTEM') : 'SYSTEM';
      event.acknowledgedAt = nowIso(); event.acknowledgedBy = actorEmail; save();
      audit?.record?.({ user: actorEmail, role: actorRole, action: 'INTELLIGENCE_EVENT_ACKNOWLEDGED', resource: event.id });
    }
    return { ...event };
  }

  function listEvents({ status = 'OPEN', limit = 100 } = {}) {
    return state.events.filter((e) => status === 'ALL' || e.status === status).slice(0, Math.max(1, Math.min(200, limit))).map((e) => ({ ...e }));
  }

  function start() {
    if (persistTimer) return;
    persistTimer = setInterval(tick, Math.max(10000, Math.min(30000, (config.sampleIntervalSec || 30) * 1000)));
    persistTimer.unref?.();
    tick();
  }
  function stop() { clearInterval(persistTimer); persistTimer = null; save(); }

  function capabilities() {
    return { applicationInstrumentation: true, serverInstrumentation: true, hostNetworkCounters: true, networkDeviceCollectors: false, databaseMetricCollectors: false, predictiveForecasting: 'STATISTICAL_BASELINE_READY', automaticRemediation: false, maximumInitialResources: 250 };
  }

  function snapshot() {
    return { requestBuckets: state.requestBuckets.map((bucket) => structuredClone(bucket)), capacityProfiles: state.capacityProfiles.map((profile) => ({ ...profile })), events: state.events.map((event) => ({ ...event })) };
  }

  return { start, stop, tick, recordRequest, recordAssetSample, overview, capacity, resources, history, listEvents, acknowledge, setCapacityProfile, capabilities, snapshot };
}

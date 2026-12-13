// Threshold evaluation, alert lifecycle and automatic incident creation.
import { uid, nowIso, formatMinutes } from './util.js';
import { log } from './log.js';

const SAMPLE_METRICS = ['service_availability', 'service_degraded', 'cpu_usage_percent', 'memory_usage_percent', 'disk_usage_percent'];
const HYSTERESIS = 3; // percentage points below threshold required before a threshold alert clears
const SEV_RANK = { INFO: 0, WARNING: 1, CRITICAL: 2, EMERGENCY: 3 };
const MAX_ALERTS = 500;

export function createAlerting({ store, notifier, audit, config }) {
  const streaks = new Map();
  const hooks = { onIncidentCreated: null };
  const alerts = () => store.data.alerts;
  const incidents = () => store.data.incidents;
  const confirm = config.alertConfirmSamples ?? 2;

  const openAlert = (assetId, metric) => alerts().find((a) => a.assetId === assetId && a.metric === metric && a.status !== 'RESOLVED');

  function dependentsOf(assetId) {
    return store.data.assets.filter((a) => (a.dependencies || []).includes(assetId));
  }

  function impactText(asset) {
    const deps = dependentsOf(asset.id);
    const base = `${asset.criticality} criticality ${asset.type.toLowerCase()}.`;
    return deps.length ? `${base} Downstream services at risk: ${deps.map((d) => d.name).join(', ')}.` : `${base} No dependent services registered.`;
  }

  function addTimeline(incident, text, by = 'system') {
    (incident.timeline ||= []).push({ at: nowIso(), by, text });
  }

  function ensureIncident(asset, alert) {
    const existing = incidents().find((i) => i.affectedAssetId === asset.id && i.status !== 'RESOLVED');
    if (existing) { addTimeline(existing, `Alert re-confirmed: ${alert.message}`); return existing; }
    const inc = {
      id: uid('inc'), title: `${asset.name} is unavailable`,
      description: alert.message, severity: 'CRITICAL', status: 'OPEN',
      affectedAssetId: asset.id, affectedAssetName: asset.name, detectedAt: nowIso(),
      assignedTo: asset.owner || 'Unassigned', rootCause: 'Under investigation', impact: impactText(asset),
      autoCreated: true, timeline: [],
    };
    addTimeline(inc, 'Incident opened automatically by monitoring (service availability alert).');
    incidents().unshift(inc);
    audit.record({ user: 'system', role: 'SYSTEM', action: 'AUTO_CREATE_INCIDENT', resource: `Incident ${inc.id} for ${asset.name}` });
    notifier.notify(`🔥 Incident ${inc.id}: ${inc.title}. ${inc.impact}`, { event: 'incident.opened', incident: inc });
    try { hooks.onIncidentCreated?.(inc, asset); } catch (e) { log.error('onIncidentCreated hook failed', e); }
    return inc;
  }

  function createAlert(asset, c) {
    const a = {
      id: uid('alt'), assetId: asset.id, assetName: asset.name, metric: c.metric, severity: c.severity, message: c.message,
      value: c.value ?? null, status: 'ACTIVE', acknowledged: false, timestamp: nowIso(), lastSeen: nowIso(),
    };
    alerts().unshift(a);
    if (alerts().length > MAX_ALERTS) {
      const idx = alerts().map((x) => x.status === 'RESOLVED').lastIndexOf(true);
      if (idx >= 0) alerts().splice(idx, 1); else alerts().pop();
    }
    notifier.notify(`🚨 [${a.severity}] ${a.assetName}: ${a.message}`, { event: 'alert.opened', alert: a });
    if (a.severity === 'CRITICAL' && a.metric === 'service_availability') ensureIncident(asset, a);
    return a;
  }

  function resolveAlert(alert, by = 'auto') {
    alert.status = 'RESOLVED';
    alert.resolvedAt = nowIso();
    alert.resolvedBy = by;
    if (alert.metric === 'service_availability' && by === 'auto') {
      for (const inc of incidents().filter((i) => i.affectedAssetId === alert.assetId && i.status !== 'RESOLVED')) {
        addTimeline(inc, 'Monitoring confirms the service is reachable again.');
        if (['OPEN', 'INVESTIGATING'].includes(inc.status)) { inc.status = 'RECOVERY'; addTimeline(inc, 'Status moved to RECOVERY automatically; an operator should confirm and resolve.'); }
      }
    }
    notifier.notify(`✅ Resolved: ${alert.assetName} – ${alert.metric.replace(/_/g, ' ')}`, { event: 'alert.resolved', alert });
  }

  function breach(asset, c) {
    const key = `${asset.id}:${c.metric}`;
    const st = streaks.get(key) || { b: 0, o: 0 };
    st.b++; st.o = 0; streaks.set(key, st);
    const existing = openAlert(asset.id, c.metric);
    if (!existing) { if (st.b >= confirm) createAlert(asset, c); return; }
    if ((SEV_RANK[c.severity] ?? 0) > (SEV_RANK[existing.severity] ?? 0) && existing.status === 'ACKNOWLEDGED') {
      existing.status = 'ACTIVE'; existing.acknowledged = false;
    }
    existing.severity = c.severity; existing.message = c.message; existing.value = c.value ?? null; existing.lastSeen = nowIso();
    if (c.severity === 'CRITICAL' && c.metric === 'service_availability') ensureIncident(asset, existing);
  }

  function clear(asset, metric) {
    const key = `${asset.id}:${metric}`;
    const st = streaks.get(key) || { b: 0, o: 0 };
    st.o++; st.b = 0; streaks.set(key, st);
    const existing = openAlert(asset.id, metric);
    if (existing && st.o >= confirm) resolveAlert(existing);
  }

  function conditionsFor(asset, s, th) {
    const breaching = [];
    const holding = new Set();
    if (s.status === 'OFFLINE') {
      breaching.push({ metric: 'service_availability', severity: 'CRITICAL', message: `${asset.name} is unreachable (${s.detail || 'no response'}).` });
      return { breaching, holding };
    }
    if (s.status === 'DEGRADED') breaching.push({ metric: 'service_degraded', severity: 'WARNING', message: `${asset.name} is degraded (${s.detail || 'errors or slow responses'}).` });
    const rules = [
      ['cpu_usage_percent', s.cpu, th.cpuWarn, th.cpuCrit, 'CPU usage'],
      ['memory_usage_percent', s.mem, th.memWarn, th.memCrit, 'Memory usage'],
      ['disk_usage_percent', s.disk, th.diskWarn, th.diskCrit, 'Disk usage'],
    ];
    for (const [metric, val, warn, crit, label] of rules) {
      if (val == null) continue;
      if (val >= crit) breaching.push({ metric, severity: 'CRITICAL', value: val, message: `${label} critical at ${val}% (threshold ${crit}%).` });
      else if (val >= warn) breaching.push({ metric, severity: 'WARNING', value: val, message: `${label} high at ${val}% (threshold ${warn}%).` });
      else if (val >= warn - HYSTERESIS) holding.add(metric);
    }
    return { breaching, holding };
  }

  /** Evaluate one fresh sample for an asset. */
  function evaluate(asset, sample) {
    const th = store.data.settings.thresholds;
    if (sample.status === 'UNKNOWN') return;
    const { breaching, holding } = conditionsFor(asset, sample, th);
    const present = new Set(breaching.map((b) => b.metric));
    for (const c of breaching) breach(asset, c);
    for (const metric of SAMPLE_METRICS) {
      if (present.has(metric) || holding.has(metric)) continue;
      if (openAlert(asset.id, metric) || streaks.has(`${asset.id}:${metric}`)) clear(asset, metric);
    }
  }

  /** Evaluate backup freshness (RPO) for an asset. */
  function evaluateBackup(asset, rpo) {
    if (!rpo || rpo.status === 'NA') { const ex = openAlert(asset.id, 'backup_rpo'); if (ex) resolveAlert(ex); return; }
    if (rpo.status === 'VIOLATED') {
      const age = rpo.ageMinutes == null ? 'no successful backup on record' : `last successful backup ${formatMinutes(Math.round(rpo.ageMinutes))} ago`;
      breach(asset, {
        metric: 'backup_rpo',
        severity: asset.criticality === 'CRITICAL' && (rpo.ageMinutes == null || rpo.ageMinutes > 2 * asset.rpoMinutes) ? 'CRITICAL' : 'WARNING',
        message: `Backup RPO violated: ${age} (target ${formatMinutes(asset.rpoMinutes)}).`,
      });
    } else clear(asset, 'backup_rpo');
  }

  function forgetAsset(assetId) {
    for (const k of [...streaks.keys()]) if (k.startsWith(`${assetId}:`)) streaks.delete(k);
  }

  return { evaluate, evaluateBackup, resolveAlert, openAlert, addTimeline, impactText, dependentsOf, forgetAsset, hooks };
}

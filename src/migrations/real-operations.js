/**
 * Removes infrastructure-only demonstration artefacts without touching school portal
 * records, user identities, credentials, audit history, backup payloads or encryption keys.
 */
export function buildRealOperationsMigration(data, metrics = {}) {
  const next = structuredClone(data || {});
  const demoAssetIds = new Set((next.assets || [])
    .filter((asset) => asset?.check?.type === 'SIMULATED' || asset?.sim)
    .map((asset) => asset.id));

  const before = {
    assets: (next.assets || []).length,
    alerts: (next.alerts || []).length,
    incidents: (next.incidents || []).length,
    backupJobs: (next.backupJobs || []).length,
    recoveryPlans: (next.recoveryPlans || []).length,
    recoveryRuns: (next.recoveryRuns || []).length,
    simulatedRepositories: (next.simRepos || []).length,
  };

  const removedPlanIds = new Set((next.recoveryPlans || [])
    .filter((plan) => demoAssetIds.has(plan.targetAssetId) || /historical demo|simulat/i.test(plan.scenario || ''))
    .map((plan) => plan.id));

  next.assets = (next.assets || []).filter((asset) => !demoAssetIds.has(asset.id));
  next.alerts = (next.alerts || []).filter((alert) => !demoAssetIds.has(alert.assetId));
  next.incidents = (next.incidents || []).filter((incident) => !demoAssetIds.has(incident.affectedAssetId));
  next.backupJobs = (next.backupJobs || []).filter((job) =>
    !demoAssetIds.has(job.assetId) && job.mode !== 'SIMULATED' && job.source !== 'SIMULATED'
  );
  next.recoveryPlans = (next.recoveryPlans || []).filter((plan) => !removedPlanIds.has(plan.id));
  next.recoveryRuns = (next.recoveryRuns || []).filter((run) =>
    !removedPlanIds.has(run.planId) && !/historical demo|simulat/i.test(run.reason || '') &&
    !(run.steps || []).some((step) => step.simulated === true)
  );
  delete next.simRepos;

  // Legacy simulated modes are never allowed to be interpreted as live configuration.
  for (const asset of next.assets) {
    if (asset.check?.type === 'SIMULATED') {
      asset.check = { type: 'NONE' };
      asset.status = 'UNKNOWN';
      asset.statusDetail = 'Legacy simulated probe disabled. Configure a real health check.';
      asset.cpuUsage = asset.memoryUsage = asset.diskUsage = null;
      asset.networkThroughputKBps = asset.latencyMs = null;
      delete asset.sim;
    }
    if (asset.backup?.mode === 'SIMULATED') {
      asset.backup = { mode: 'NONE' };
      asset.backupEnabled = false;
    }
    delete asset.sim;
  }

  const cleanMetrics = { ...(metrics || {}) };
  for (const id of demoAssetIds) delete cleanMetrics[id];

  const after = {
    assets: next.assets.length,
    alerts: next.alerts.length,
    incidents: next.incidents.length,
    backupJobs: next.backupJobs.length,
    recoveryPlans: next.recoveryPlans.length,
    recoveryRuns: next.recoveryRuns.length,
    simulatedRepositories: 0,
  };
  return {
    data: next,
    metrics: cleanMetrics,
    demoAssetIds: [...demoAssetIds],
    counts: Object.fromEntries(Object.keys(before).map((key) => [key, before[key] - after[key]])),
    before,
    after,
  };
}

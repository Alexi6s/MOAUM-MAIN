// Disaster-recovery runbook executor. Steps run sequentially; real where the target supports it
// (backup verification, restore to an isolated directory, health probes, webhooks).
import { uid, nowIso, formatBytes, formatMinutes, HttpError, conflict, notFound } from './util.js';
import { log } from './log.js';

export function createRecovery({ store, config, backup, monitor, alerting, audit, notifier }) {
  const inflight = new Set();
  const plans = () => store.data.recoveryPlans;
  const runs = () => store.data.recoveryRuns;
  const assetOf = (id) => store.data.assets.find((a) => a.id === id);

  function planView(p) {
    const a = assetOf(p.targetAssetId);
    const mine = runs().filter((r) => r.planId === p.id && r.status !== 'RUNNING');
    const ok = mine.filter((r) => r.status === 'COMPLETED').length;
    return {
      ...p, stepsCount: p.steps.length, targetAssetName: a?.name || p.targetAssetName || 'Deleted asset',
      targetRpo: a?.rpoMinutes ? formatMinutes(a.rpoMinutes) : 'N/A', targetRto: a?.rtoMinutes ? formatMinutes(a.rtoMinutes) : 'N/A',
      targetRpoMinutes: a?.rpoMinutes ?? null, targetRtoMinutes: a?.rtoMinutes ?? null,
      lastTested: mine[0]?.completedTime || null, lastRunStatus: mine[0]?.status || null, runCount: mine.length,
      successRate: mine.length ? Math.round((ok / mine.length) * 100) : null, running: runs().some((r) => r.planId === p.id && r.status === 'RUNNING'),
    };
  }

  function summary() {
    const done = runs().filter((r) => r.status !== 'RUNNING');
    const completed = done.filter((r) => r.status === 'COMPLETED');
    const rtoRuns = done.filter((r) => r.rtoMet !== null && r.rtoMet !== undefined);
    return {
      runs: done.length,
      avgDurationSeconds: completed.length ? Math.round((completed.reduce((n, r) => n + r.durationSeconds, 0) / completed.length) * 10) / 10 : null,
      rtoCompliance: rtoRuns.length ? Math.round((rtoRuns.filter((r) => r.rtoMet).length / rtoRuns.length) * 1000) / 10 : null,
      drillSuccessRate: done.length ? Math.round((completed.length / done.length) * 1000) / 10 : null,
      lastRunAt: done[0]?.completedTime || null,
    };
  }

  const hostOf = (u) => { try { return new URL(u).host; } catch { return 'invalid-url'; } };

  async function execStep(step, ctx) {
    const { asset, mode, run, plan } = ctx;
    switch (step.type) {
      case 'PREFLIGHT': {
        if (!asset) throw new Error('The target asset no longer exists');
        const repos = (await backup.repositories()).filter((r) => r.mode === 'REAL');
        const usable = repos.filter((r) => r.status !== 'ERROR');
        const job = backup.latestRestorable(asset.id);
        if (!job) throw new Error('No restorable backup exists for the target asset');
        if (usable.length === 0) throw new Error('No healthy backup repository is reachable');
        if (job.mode !== 'REAL' || !job.files?.length) throw new Error('The latest backup is not a real restorable backup.');
        ctx.job = job;
        return { output: `Latest restorable backup ${job.id} (${job.completedTime}, ${formatBytes(job.sizeBytes)}). ${usable.length}/${repos.length} backup repositories healthy.` };
      }
      case 'VERIFY_BACKUP': {
        const job = ctx.job || backup.latestRestorable(asset?.id);
        if (!job) throw new Error('No backup available to verify');
        ctx.job = job;
        const v = await backup.verifyJob(job);
        if (!v.ok || v.simulated) throw new Error(v.message || 'Backup verification did not execute against real backup data');
        return { output: `${v.message} (job ${job.id})` };
      }
      case 'RESTORE': {
        const job = ctx.job || backup.latestRestorable(asset?.id);
        if (!job) throw new Error('No backup available to restore');
        const r = await backup.restoreJob(job, { runId: `${run.id}` });
        if (r.simulated || !r.restoredTo) throw new Error('Restore did not produce a real isolated recovery artifact');
        return { output: `${r.message} ${formatBytes(r.bytes)} written to ${r.restoredTo}` };
      }
      case 'FAILOVER': {
        if (mode === 'DRILL') return { skipped: true, output: 'Failover was not executed: drill mode deliberately does not change live traffic.' };
        if (!step.webhookUrl) throw new Error('Failover is not configured. Add an authenticated orchestrator webhook before running LIVE recovery.');
        await notifier.post(step.webhookUrl, { event: 'recovery.failover', planId: plan.id, runId: run.id, assetId: asset?.id, assetName: asset?.name, mode, reason: run.reason });
        return { output: `Webhook ${hostOf(step.webhookUrl)} accepted the failover request.` };
      }
      case 'HEALTH_CHECK': {
        if (!asset) throw new Error('The target asset no longer exists');
        if (asset.check?.type === 'NONE' || asset.check?.type === 'SIMULATED') throw new Error('A real health check is not configured for this asset.');
        const m = await monitor.checkAsset(asset);
        if (m.status === 'OFFLINE' || m.status === 'UNKNOWN') throw new Error(`Health probe did not confirm service health: ${m.detail}`);
        return { output: `Health probe result: ${m.status} (${m.detail})` };
      }
      case 'NOTIFY': {
        if (!store.data.settings.webhookUrl) return { skipped: true, output: 'Stakeholder notification skipped: no notification webhook is configured.' };
        notifier.notify(`🛠️ Recovery plan "${plan.name}" (${mode}) for ${asset?.name || 'unknown asset'}: run ${run.id} in progress/complete.`, { event: 'recovery.notify', runId: run.id }, { force: true });
        return { output: 'Notification sent to the configured webhook.' };
      }
      default: throw new Error(`Unknown step type ${step.type}`);
    }
  }

  async function runPlan(run, plan) {
    const asset = assetOf(plan.targetAssetId);
    const ctx = { run, plan, asset, mode: run.mode, job: null };
    const t0 = Date.now();
    let failed = false;
    for (const st of run.steps) {
      if (failed) { st.status = 'SKIPPED'; continue; }
      st.status = 'RUNNING'; st.startedAt = nowIso(); store.save();
      const s0 = Date.now();
      try {
        const def = plan.steps.find((x) => x.id === st.id) || st;
        const r = await execStep(def, ctx);
        st.status = r.skipped ? 'SKIPPED' : 'SUCCESS'; st.output = r.output;
      } catch (err) {
        st.status = 'FAILED'; st.output = err.message; failed = true;
      }
      st.durationMs = Date.now() - s0;
      store.save();
    }
    run.completedTime = nowIso();
    run.durationSeconds = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
    const skipped = run.steps.some((step) => step.status === 'SKIPPED');
    run.status = failed ? 'FAILED' : skipped ? 'PARTIAL' : 'COMPLETED';
    run.rtoMet = run.rtoMinutes ? run.durationSeconds <= run.rtoMinutes * 60 : null;
    const successful = run.steps.filter((s) => s.status === 'SUCCESS').length;
    run.verificationResult = failed
      ? `Run failed at step "${run.steps.find((s) => s.status === 'FAILED')?.title}".`
      : skipped ? `${successful} real steps passed; ${run.steps.length - successful} steps were skipped and did not execute.`
        : `All ${successful} steps completed against real services and backup data.`;
    if (asset) for (const inc of store.data.incidents.filter((i) => i.affectedAssetId === asset.id && i.status !== 'RESOLVED')) {
      alerting.addTimeline(inc, `Recovery plan "${plan.name}" (${run.mode}) ${run.status} - run ${run.id}.`, run.executedBy);
    }
    audit.record({ user: 'system', role: 'SYSTEM', action: 'RECOVERY_RUN_FINISHED', resource: `Run ${run.id} (${plan.name}) ${run.status}`, result: failed ? 'FAILURE' : 'SUCCESS' });
    if (failed) notifier.notify(`❌ Recovery run ${run.id} FAILED for plan "${plan.name}"`, { event: 'recovery.failed', run });
    store.save();
  }

  function execute(planId, { reason, mode = 'DRILL', by = 'system' } = {}) {
    const plan = plans().find((p) => p.id === planId);
    if (!plan) throw notFound('Recovery plan');
    if (runs().some((r) => r.planId === plan.id && r.status === 'RUNNING')) throw conflict('This plan is already running');
    const asset = assetOf(plan.targetAssetId);
    const run = {
      id: uid('run'), planId: plan.id, planName: plan.name, targetAssetId: plan.targetAssetId, targetAsset: asset?.name || plan.targetAssetName,
      mode, reason: reason || (mode === 'LIVE' ? 'Live recovery' : 'Routine disaster recovery drill'), executedBy: by,
      startTime: nowIso(), completedTime: null, status: 'RUNNING', durationSeconds: null, rtoMinutes: asset?.rtoMinutes ?? null, rtoMet: null,
      steps: plan.steps.map((s) => ({ id: s.id, title: s.title, type: s.type, status: 'PENDING', startedAt: null, durationMs: null, output: '' })),
    };
    runs().unshift(run);
    if (runs().length > 200) runs().length = 200;
    store.save();
    const p = runPlan(run, plan).catch((err) => {
      log.error('recovery run crashed', err);
      run.status = 'FAILED'; run.completedTime = nowIso(); run.verificationResult = `Internal error: ${err.message}`; store.save();
    });
    inflight.add(p); p.finally(() => inflight.delete(p));
    return run;
  }

  /** Auto-remediation: when enabled, a new availability incident triggers a LIVE run of a matching plan. */
  function onIncidentCreated(incident, asset) {
    if (!store.data.settings.autoRemediationEnabled) return;
    const plan = plans().find((p) => p.targetAssetId === asset.id);
    if (!plan) return;
    try {
      const run = execute(plan.id, { reason: `Auto-remediation for incident ${incident.id}`, mode: 'LIVE', by: 'auto-remediation' });
      alerting.addTimeline(incident, `Auto-remediation started: plan "${plan.name}" (run ${run.id}).`);
      audit.record({ user: 'system', role: 'SYSTEM', action: 'AUTO_REMEDIATION', resource: `Plan ${plan.name} for incident ${incident.id}` });
    } catch (e) { log.warn(`auto-remediation skipped: ${e.message}`); }
  }
  alerting.hooks.onIncidentCreated = onIncidentCreated;

  function init() {
    for (const r of runs()) if (r.status === 'RUNNING') {
      r.status = 'FAILED'; r.completedTime = nowIso(); r.verificationResult = 'Interrupted by server restart';
      for (const s of r.steps) if (['RUNNING', 'PENDING'].includes(s.status)) s.status = 'SKIPPED';
    }
  }

  const idle = async () => { while (inflight.size) await Promise.allSettled([...inflight]); };
  return { planView, summary, execute, init, idle, assetOf };
}

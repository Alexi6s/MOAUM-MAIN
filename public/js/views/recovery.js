import { esc, icon, badge, statusBadge, fmtDateTime, fmtDuration, fmtPct, timeAgo, empty, openModal, confirmDialog, toast, errMsg, formData, busy, $, $$ } from '../ui.js';
import { can } from '../state.js';

const STEP_TYPES = [['PREFLIGHT', 'Pre-flight checks'], ['VERIFY_BACKUP', 'Verify backup integrity'], ['RESTORE', 'Restore backup'], ['FAILOVER', 'Failover / traffic switch'], ['HEALTH_CHECK', 'Health check'], ['NOTIFY', 'Notify stakeholders']];
const TYPE_LABEL = Object.fromEntries(STEP_TYPES);

export default {
  pollMs: 6000,
  async load({ D, api }) {
    const [plans, runs, sum, assets] = await Promise.all([api.get('/recovery/plans'), api.get('/recovery/runs?limit=30'), api.get('/recovery/summary'), api.get('/assets')]);
    Object.assign(D, { plans, runs, rsum: sum, assets });
  },

  render({ D }) {
    const s = D.rsum;
    return `<div class="page-head"><div><h1>Disaster recovery & RPO/RTO</h1><p>Runbooks executed step by step: verify the backup, restore it, fail over, validate health</p></div>
      <div class="actions">${can('config.write') ? `<button class="btn primary" data-action="plan-new">${icon('plus')} New recovery plan</button>` : ''}<button class="btn" data-action="export">${icon('download')} Export runs CSV</button></div></div>
    <div class="grid c4">
      <div class="card"><div class="tiny muted fw6">AVG RECOVERY DURATION</div><div class="mono h-md fw6 mt-2">${s.avgDurationSeconds != null ? esc(fmtDuration(s.avgDurationSeconds)) : 'N/A'}</div><div class="tiny muted">${s.runs} completed or failed runs</div></div>
      <div class="card"><div class="tiny muted fw6">RTO MET</div><div class="mono h-md fw6 mt-2 ${s.rtoCompliance == null ? '' : s.rtoCompliance >= 95 ? 'ok' : 'warn'}">${esc(fmtPct(s.rtoCompliance))}</div><div class="tiny muted">Runs finishing within target RTO</div></div>
      <div class="card"><div class="tiny muted fw6">DRILL SUCCESS RATE</div><div class="mono h-md fw6 mt-2 ${s.drillSuccessRate == null ? '' : s.drillSuccessRate >= 90 ? 'ok' : 'warn'}">${esc(fmtPct(s.drillSuccessRate))}</div><div class="tiny muted">All plan executions</div></div>
      <div class="card"><div class="tiny muted fw6">LAST EXERCISED</div><div class="mono h-md fw6 mt-2">${esc(s.lastRunAt ? timeAgo(s.lastRunAt) : 'never')}</div><div class="tiny muted">Untested plans are not plans</div></div></div>
    <div class="banner info">${icon('info')} <span>Recovery drills perform real backup verification and restore to an isolated workspace. LIVE mode (administrators only) may call configured failover webhooks. Missing integrations are explicitly skipped or failed, never simulated.</span></div>
    <div class="stack">${D.plans.length ? D.plans.map((p) => `<div class="card stack" id="plan-${esc(p.id)}">
      <div class="flex between wrap gap-2"><div class="grow"><div class="chip-row">${badge(p.id, 'accent')}<span class="mono small muted">Target: ${esc(p.targetAssetName)}</span>${p.running ? '<span class="badge info"><span class="spinner sm"></span>RUNNING</span>' : ''}</div>
        <h2 class="mt-2">${esc(p.name)}</h2><p class="muted small mt-1">${esc(p.scenario || '')}</p>
        <div class="flex wrap gap-2 mono small mt-2"><span class="info">RPO ${esc(p.targetRpo)}</span><span class="warn">RTO ${esc(p.targetRto)}</span><span class="muted">${p.stepsCount} steps</span><span class="muted">Last tested: ${esc(p.lastTested ? timeAgo(p.lastTested) : 'never')}</span><span class="muted">Success: ${esc(fmtPct(p.successRate, 0))}</span></div></div>
        <div class="actions">${can('ops.write') ? `<button class="btn primary" data-action="run" data-mode="DRILL" data-id="${esc(p.id)}" ${p.running ? 'disabled' : ''}>${icon('play')} Run drill</button>` : ''}${can('config.write') ? `<button class="btn danger" data-action="run" data-mode="LIVE" data-id="${esc(p.id)}" ${p.running ? 'disabled' : ''}>${icon('zap')} Run LIVE</button><button class="btn ghost sm" data-action="plan-edit" data-id="${esc(p.id)}" aria-label="Edit plan">${icon('edit', 14)}</button><button class="btn ghost sm" data-action="plan-del" data-id="${esc(p.id)}" aria-label="Delete plan">${icon('trash', 14)}</button>` : ''}</div></div>
      <div class="chip-row">${p.steps.map((st, i) => `<span class="badge neutral">${i + 1}. ${esc(TYPE_LABEL[st.type] || st.type)}${st.webhookUrl ? ' (webhook)' : ''}</span>`).join('')}</div></div>`).join('') : `<div class="card">${empty('No recovery plans', 'Create a plan for each critical asset.')}</div>`}</div>
    <div class="card flush"><div class="card-head"><h2>Run history</h2></div><div class="table-wrap"><table><thead><tr><th>Plan</th><th>Mode</th><th>Started</th><th>Duration</th><th>RTO</th><th>By</th><th>Status</th></tr></thead><tbody>
      ${D.runs.length ? D.runs.map((r) => `<tr class="click" data-action="run-view" data-id="${esc(r.id)}"><td><div class="fw6">${esc(r.planName)}</div><div class="sub mono">${esc(r.id)}</div></td><td>${badge(r.mode)}</td><td class="small nowrap">${esc(fmtDateTime(r.startTime))}</td><td class="mono small">${esc(fmtDuration(r.durationSeconds))}</td><td>${r.rtoMet == null ? '-' : r.rtoMet ? badge('MET', 'ok') : badge('MISSED', 'crit')}</td><td class="small">${esc(r.executedBy)}</td><td>${r.status === 'RUNNING' ? '<span class="badge info"><span class="spinner sm"></span>RUNNING</span>' : badge(r.status)}</td></tr>`).join('') : `<tr><td colspan="7">${empty('No runs yet', 'Run a drill to validate a plan.')}</td></tr>`}</tbody></table></div></div>`;
  },

  mount(root, ctx) {
    const id = ctx.consumeParam();
    const el = id && root.querySelector(`#plan-${CSS.escape(id)}`);
    if (el) { el.classList.add('hl'); el.scrollIntoView({ block: 'center' }); }
  },

  async click(action, el, e, ctx) {
    const { D } = ctx;
    if (action === 'export') { try { await ctx.api.download('/reports/recovery.csv'); } catch (x) { toast(errMsg(x), 'err'); } }
    if (action === 'plan-new') planForm(null, ctx);
    if (action === 'plan-edit') planForm(D.plans.find((p) => p.id === el.dataset.id), ctx);
    if (action === 'plan-del') {
      const p = D.plans.find((x) => x.id === el.dataset.id);
      if (await confirmDialog({ title: 'Delete recovery plan?', message: `"${p.name}" will be removed. Past runs are kept.`, confirmText: 'Delete', danger: true })) {
        try { await ctx.api.del(`/recovery/plans/${p.id}`); toast('Plan deleted'); ctx.reload(); } catch (x) { toast(errMsg(x), 'err'); }
      }
    }
    if (action === 'run-view') runModal(el.dataset.id, ctx);
    if (action === 'run') {
      const p = D.plans.find((x) => x.id === el.dataset.id); const mode = el.dataset.mode;
      const reasonId = 'run-reason';
      const answer = await confirmDialog({
        title: mode === 'LIVE' ? 'Run LIVE recovery?' : 'Run recovery drill?',
        message: mode === 'LIVE' ? `LIVE mode will call configured failover webhooks and attempt to recover "${p.targetAssetName}". Use it during a real incident.` : `The drill validates backups and restores into an isolated folder for "${p.targetAssetName}". Live services are not changed.`,
        confirmText: mode === 'LIVE' ? 'Run LIVE recovery' : 'Start drill', danger: mode === 'LIVE',
        extra: `<div class="field mt-3"><label for="${reasonId}">Reason (recorded in the audit trail)</label><input id="${reasonId}" type="text" maxlength="500" placeholder="${mode === 'LIVE' ? 'Incident reference or reason' : 'Quarterly DR drill'}"></div>`,
      });
      if (!answer) return;
      const reason = answer[reasonId] || undefined;
      try { const run = await ctx.api.post('/recovery/execute', { planId: p.id, mode, reason }); ctx.reload(); runModal(run.id, ctx); } catch (x) { toast(errMsg(x), 'err'); }
    }
  },
};

function runBody(r) {
  return `<div class="chip-row">${badge(r.mode)}${r.status === 'RUNNING' ? '<span class="badge info"><span class="spinner sm"></span>RUNNING</span>' : badge(r.status)}${r.rtoMet == null ? '' : r.rtoMet ? badge('RTO MET', 'ok') : badge('RTO MISSED', 'crit')}</div>
  <dl class="kv"><div><span class="k">Plan</span><span class="v">${esc(r.planName)}</span></div><div><span class="k">Target</span><span class="v">${esc(r.targetAsset)}</span></div><div><span class="k">Started</span><span class="v">${esc(fmtDateTime(r.startTime))}</span></div>
  <div><span class="k">Duration</span><span class="v mono">${esc(fmtDuration(r.durationSeconds))}${r.rtoMinutes ? ` (target ${r.rtoMinutes} min)` : ''}</span></div><div><span class="k">Executed by</span><span class="v">${esc(r.executedBy)}</span></div><div><span class="k">Reason</span><span class="v">${esc(r.reason)}</span></div></dl>
  <div class="steps">${r.steps.map((s, i) => `<div class="step ${esc(s.status)}"><div class="n">${s.status === 'SUCCESS' ? icon('check', 14) : s.status === 'FAILED' ? icon('x', 14) : s.status === 'RUNNING' ? '<span class="spinner sm"></span>' : i + 1}</div><div><div class="flex between wrap gap-2"><span class="fw6">${esc(s.title)}</span><span class="chip-row">${badge(s.status)}${s.durationMs != null ? `<span class="tiny muted mono">${s.durationMs} ms</span>` : ''}</span></div>${s.output ? `<div class="out">${esc(s.output)}</div>` : ''}</div></div>`).join('')}</div>
  ${r.verificationResult ? `<div class="banner ${r.status === 'FAILED' ? 'crit' : 'ok'}">${icon(r.status === 'FAILED' ? 'xCircle' : 'checkCircle')} ${esc(r.verificationResult)}</div>` : ''}`;
}

async function runModal(id, ctx) {
  let run;
  try { run = await ctx.api.get(`/recovery/runs/${encodeURIComponent(id)}`); } catch (x) { toast(errMsg(x), 'err'); return; }
  let timer = null;
  openModal({
    title: `Recovery run ${run.id}`, size: 'wide', body: runBody(run), footer: '<button class="btn primary" data-modal-close>Close</button>',
    onMount(ctl) {
      if (run.status !== 'RUNNING') return;
      timer = setInterval(async () => {
        try { const r = await ctx.api.get(`/recovery/runs/${encodeURIComponent(id)}`); ctl.setBody(runBody(r)); if (r.status !== 'RUNNING') { clearInterval(timer); ctx.reload(); } } catch { clearInterval(timer); }
      }, 1000);
    },
    onClose: () => clearInterval(timer),
  });
}

function planForm(p, ctx) {
  const edit = !!p;
  let steps = (p?.steps || [{ type: 'PREFLIGHT', title: 'Pre-flight checks', description: '' }, { type: 'VERIFY_BACKUP', title: 'Verify latest backup', description: '' }, { type: 'RESTORE', title: 'Restore backup', description: '' }, { type: 'HEALTH_CHECK', title: 'Health check', description: '' }]).map((s) => ({ ...s }));
  const rowsHtml = () => steps.map((s, i) => `<div class="item" data-row="${i}"><div class="flex between center"><span class="tiny muted fw6">STEP ${i + 1}</span><span class="actions">
    <button type="button" class="btn sm ghost" data-action="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">&uarr;</button><button type="button" class="btn sm ghost" data-action="down" data-i="${i}" ${i === steps.length - 1 ? 'disabled' : ''} aria-label="Move down">&darr;</button><button type="button" class="btn sm ghost" data-action="rm" data-i="${i}" ${steps.length === 1 ? 'disabled' : ''} aria-label="Remove step">${icon('trash', 14)}</button></span></div>
    <div class="form-grid"><div class="field"><label>Type</label><select data-f="type">${STEP_TYPES.map(([v, l]) => `<option value="${v}" ${s.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field"><label>Title</label><input data-f="title" type="text" maxlength="140" value="${esc(s.title)}"></div>
    <div class="field full"><label>Description</label><input data-f="description" type="text" maxlength="400" value="${esc(s.description || '')}"></div>
    ${s.type === 'FAILOVER' ? `<div class="field full"><label>Failover webhook URL (called in LIVE mode only)</label><input data-f="webhookUrl" type="url" class="mono" placeholder="https://orchestrator.univ.edu/hooks/failover" value="${esc(s.webhookUrl || '')}"><span class="hint">Receives a JSON POST with plan, run, asset and mode. A real authenticated orchestrator webhook is required for LIVE failover.</span></div>` : ''}</div></div>`).join('');
  openModal({
    title: edit ? `Edit plan: ${p.name}` : 'New recovery plan', size: 'wide',
    body: `<form id="plan-form" class="stack" novalidate><div id="pl-err" class="form-error hidden" role="alert"></div><div class="form-grid">
      <div class="field full"><label>Plan name *</label><input name="name" type="text" required maxlength="140" value="${esc(p?.name || '')}"></div>
      <div class="field"><label>Target asset *</label><select name="targetAssetId">${ctx.D.assets.map((a) => `<option value="${esc(a.id)}" ${p?.targetAssetId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Scenario</label><input name="scenario" type="text" maxlength="500" value="${esc(p?.scenario || '')}" placeholder="What disaster does this cover?"></div></div>
      <div class="flex between center"><h3 class="h-sm">Runbook steps</h3><button type="button" class="btn sm" data-action="add">${icon('plus', 14)} Add step</button></div><div id="steps" class="stack">${rowsHtml()}</div></form>`,
    footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn primary" data-action="save">${edit ? 'Save plan' : 'Create plan'}</button>`,
    onSubmit: (f, e, ctl) => ctl.$('[data-action=save]').click(),
    onAction: async (a, el, e, ctl) => {
      const collect = () => { steps = $$('[data-row]', ctl.el).map((row, i) => { const o = { ...steps[i] }; $$('[data-f]', row).forEach((inp) => { o[inp.dataset.f] = inp.value; }); return o; }); };
      const redraw = () => { ctl.$('#steps').innerHTML = rowsHtml(); };
      if (['up', 'down', 'rm', 'add'].includes(a)) {
        collect(); const i = Number(el.dataset.i);
        if (a === 'up' && i > 0) [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]];
        if (a === 'down' && i < steps.length - 1) [steps[i + 1], steps[i]] = [steps[i], steps[i + 1]];
        if (a === 'rm' && steps.length > 1) steps.splice(i, 1);
        if (a === 'add' && steps.length < 20) steps.push({ type: 'HEALTH_CHECK', title: 'New step', description: '' });
        redraw(); return;
      }
      if (a !== 'save') return;
      collect();
      const d = formData(ctl.$('#plan-form')); const err = ctl.$('#pl-err'); err.classList.add('hidden');
      const payload = { name: d.name, targetAssetId: d.targetAssetId, scenario: d.scenario, steps: steps.map((s) => ({ type: s.type, title: s.title, description: s.description, ...(s.type === 'FAILOVER' && s.webhookUrl ? { webhookUrl: s.webhookUrl } : {}) })) };
      await busy(el, async () => {
        try { if (edit) await ctx.api.put(`/recovery/plans/${p.id}`, payload); else await ctx.api.post('/recovery/plans', payload); toast('Recovery plan saved'); ctl.close(); ctx.reload(); } catch (x) { err.textContent = errMsg(x); err.classList.remove('hidden'); }
      });
    },
    onMount(ctl) {
      // keep step type changes responsive (webhook field appears for FAILOVER)
      ctl.onChange = (ev) => {
        if (ev.target.dataset.f === 'type') {
          steps = $$('[data-row]', ctl.el).map((row, i) => { const o = { ...steps[i] }; $$('[data-f]', row).forEach((inp) => { o[inp.dataset.f] = inp.value; }); return o; });
          ctl.$('#steps').innerHTML = rowsHtml();
        }
      };
    },
  });
}

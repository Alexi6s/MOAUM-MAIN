import { esc, icon, badge, statusBadge, fmtDateTime, fmtTime, timeAgo, empty, openModal, toast, errMsg, formData, busy } from '../ui.js';
import { can } from '../state.js';

let alertFilter = 'OPEN'; let incFilter = 'OPEN'; let focus = null;
const SEV = ['INFO', 'WARNING', 'CRITICAL', 'EMERGENCY']; const STATUSES = ['OPEN', 'INVESTIGATING', 'RECOVERY', 'RESOLVED'];

export default {
  async load({ D, api }) {
    const [alerts, incidents, assets] = await Promise.all([api.get(`/alerts${alertFilter === 'OPEN' ? '?status=OPEN' : '?limit=100'}`), api.get('/incidents'), api.get('/assets')]);
    Object.assign(D, { alerts, incidents, assets });
  },

  render({ D }) {
    const incs = D.incidents.filter((i) => incFilter === 'ALL' || (incFilter === 'OPEN' ? i.status !== 'RESOLVED' : i.status === incFilter));
    const seg = (cur, key, opts) => `<div class="seg" role="group">${opts.map(([v, l]) => `<button data-action="${key}" data-v="${v}" aria-pressed="${cur === v}">${l}</button>`).join('')}</div>`;
    return `<div class="page-head"><div><h1>Alert center & incident management</h1><p>Threshold alerts are generated automatically; critical outages open incidents with impact analysis</p></div>
      <div class="actions">${can('ops.write') ? `<button class="btn primary" data-action="new">${icon('plus')} New incident</button>` : ''}<button class="btn" data-action="export">${icon('download')} Export incidents</button></div></div>
    <div class="card"><div class="card-head"><h2>${icon('bell', 16, 'crit')} Infrastructure alerts (${D.alerts.length})</h2>${seg(alertFilter, 'alert-filter', [['OPEN', 'Open'], ['ALL', 'All']])}</div>
      <div class="stack">${D.alerts.length ? D.alerts.map((a) => `<div class="item"><div class="top"><div class="chip-row">${badge(a.severity)}${badge(a.status)}<span class="mono small">${esc(a.assetName)}</span><span class="tiny muted">${esc(a.metric.replace(/_/g, ' '))}</span><span class="tiny muted mono">${esc(fmtDateTime(a.timestamp))}</span></div>
        <div class="actions">${can('ops.write') && a.status === 'ACTIVE' ? `<button class="btn sm primary" data-action="ack" data-id="${esc(a.id)}">Acknowledge</button>` : a.status === 'ACKNOWLEDGED' ? `<span class="small ok">${icon('check', 14)} Acknowledged${a.acknowledgedBy ? ' by ' + esc(a.acknowledgedBy) : ''}</span>` : ''}${can('ops.write') && a.status !== 'RESOLVED' ? `<button class="btn sm" data-action="resolve-alert" data-id="${esc(a.id)}">Resolve</button>` : ''}</div></div>
        <div class="small fw6">${esc(a.message)}</div></div>`).join('') : empty('No alerts', alertFilter === 'OPEN' ? 'Everything is within thresholds.' : 'No alerts recorded yet.')}</div></div>
    <div class="card"><div class="card-head"><h2>${icon('shield', 16, 'warn')} Incidents (${incs.length})</h2>${seg(incFilter, 'inc-filter', [['OPEN', 'Open'], ['RESOLVED', 'Resolved'], ['ALL', 'All']])}</div>
      <div class="stack">${incs.length ? incs.map((i) => `<div class="item ${focus === i.id ? 'hl' : ''}" id="inc-${esc(i.id)}"><div class="top"><div class="chip-row">${badge(i.severity)}${badge(i.status)}<span class="mono small muted">${esc(i.id)}</span>${i.autoCreated ? badge('AUTO', 'neutral') : ''}</div><span class="tiny muted mono">Detected ${esc(fmtDateTime(i.detectedAt))}${i.resolvedAt ? ' - resolved ' + esc(timeAgo(i.resolvedAt)) : ''}</span></div>
        <div><div class="fw6">${esc(i.title)}</div><div class="small muted mt-1">${esc(i.description)}</div></div>
        <div class="grid c2 small"><div><span class="muted">Affected asset:</span> <b>${esc(i.affectedAssetName)}</b></div><div><span class="muted">Assigned:</span> <b>${esc(i.assignedTo)}</b></div><div><span class="muted">Root cause:</span> ${esc(i.rootCause)}</div><div><span class="muted">Impact:</span> ${esc(i.impact)}</div></div>
        ${i.timeline?.length ? `<details><summary class="small cur-pointer muted">Timeline (${i.timeline.length})</summary><div class="timeline mt-3">${i.timeline.map((t) => `<div><b>${esc(t.by)}</b> <span class="muted mono tiny">${esc(fmtDateTime(t.at))}</span><div>${esc(t.text)}</div></div>`).join('')}</div></details>` : ''}
        ${can('ops.write') ? `<div class="actions"><button class="btn sm" data-action="manage" data-id="${esc(i.id)}">${icon('edit', 14)} Manage</button>${i.status !== 'RESOLVED' ? `<button class="btn sm success" data-action="resolve-inc" data-id="${esc(i.id)}">${icon('check', 14)} Resolve</button>` : ''}</div>` : ''}</div>`).join('') : empty('No incidents in this view')}</div></div>`;
  },

  mount(root, ctx) {
    const id = ctx.consumeParam();
    if (id) { focus = id; incFilter = 'ALL'; ctx.rerender(); setTimeout(() => document.getElementById(`inc-${CSS.escape(id)}`)?.scrollIntoView({ block: 'center' }), 50); }
  },

  async click(action, el, e, ctx) {
    const { D } = ctx;
    try {
      if (action === 'alert-filter') { alertFilter = el.dataset.v; ctx.reload(); }
      if (action === 'inc-filter') { incFilter = el.dataset.v; focus = null; ctx.rerender(); }
      if (action === 'export') await ctx.api.download('/reports/incidents.csv');
      if (action === 'ack') { await ctx.api.post(`/alerts/${el.dataset.id}/acknowledge`); toast('Alert acknowledged'); ctx.reload(); }
      if (action === 'resolve-alert') { await ctx.api.post(`/alerts/${el.dataset.id}/resolve`); toast('Alert resolved'); ctx.reload(); }
      if (action === 'new') newIncident(ctx);
      if (action === 'manage') manage(D.incidents.find((i) => i.id === el.dataset.id), ctx, false);
      if (action === 'resolve-inc') manage(D.incidents.find((i) => i.id === el.dataset.id), ctx, true);
    } catch (x) { toast(errMsg(x), 'err'); }
  },
};

function manage(i, ctx, resolve) {
  openModal({
    title: `${resolve ? 'Resolve' : 'Manage'} incident ${i.id}`,
    body: `<p class="muted small">${esc(i.title)}</p><form id="inc-form" class="stack" novalidate><div id="if-err" class="form-error hidden" role="alert"></div>
    <div class="form-grid"><div class="field"><label>Status</label><select name="status">${STATUSES.map((s) => `<option ${(resolve ? 'RESOLVED' : i.status) === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    <div class="field"><label>Assigned to</label><input name="assignedTo" type="text" maxlength="120" value="${esc(i.assignedTo)}"></div>
    <div class="field full"><label>Root cause & remediation summary</label><textarea name="rootCause" rows="3" maxlength="2000" placeholder="Describe the root cause and the corrective action taken...">${esc(i.rootCause === 'Under investigation' && resolve ? '' : i.rootCause)}</textarea></div>
    <div class="field full"><label>Add timeline note (optional)</label><input name="note" type="text" maxlength="2000" placeholder="e.g. Failed over to standby at 14:05"></div></div></form>`,
    footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn ${resolve ? 'success' : 'primary'}" data-action="save">${resolve ? 'Confirm resolution' : 'Save changes'}</button>`,
    onSubmit: (f, e, ctl) => ctl.$('[data-action=save]').click(),
    onAction: async (a, el, e, ctl) => {
      if (a !== 'save') return;
      const d = formData(ctl.$('#inc-form')); const err = ctl.$('#if-err'); err.classList.add('hidden');
      await busy(el, async () => {
        try {
          const body = { status: d.status, assignedTo: d.assignedTo, rootCause: d.rootCause || (d.status === 'RESOLVED' ? 'Resolved by operator' : i.rootCause) };
          await ctx.api.put(`/incidents/${i.id}`, body);
          if (d.note) await ctx.api.post(`/incidents/${i.id}/notes`, { text: d.note });
          toast('Incident updated'); ctl.close(); ctx.reload();
        } catch (x) { err.textContent = errMsg(x); err.classList.remove('hidden'); }
      });
    },
  });
}

function newIncident(ctx) {
  openModal({
    title: 'Open a new incident',
    body: `<form id="ni-form" class="stack" novalidate><div id="ni-err" class="form-error hidden" role="alert"></div><div class="form-grid">
    <div class="field full"><label>Title *</label><input name="title" type="text" required maxlength="160"></div>
    <div class="field full"><label>Description</label><textarea name="description" rows="3" maxlength="2000"></textarea></div>
    <div class="field"><label>Severity</label><select name="severity">${SEV.map((s) => `<option ${s === 'WARNING' ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
    <div class="field"><label>Affected asset</label><select name="affectedAssetId"><option value="">Not specified</option>${ctx.D.assets.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select></div>
    <div class="field"><label>Assigned to</label><input name="assignedTo" type="text" maxlength="120" value="${esc(ctx.S.user.name)}"></div></div></form>`,
    footer: '<button class="btn" data-modal-close>Cancel</button><button class="btn primary" data-action="save">Open incident</button>',
    onSubmit: (f, e, ctl) => ctl.$('[data-action=save]').click(),
    onAction: async (a, el, e, ctl) => {
      if (a !== 'save') return;
      const d = formData(ctl.$('#ni-form')); const err = ctl.$('#ni-err'); err.classList.add('hidden');
      await busy(el, async () => {
        try { await ctx.api.post('/incidents', { title: d.title, description: d.description, severity: d.severity, affectedAssetId: d.affectedAssetId || undefined, assignedTo: d.assignedTo }); toast('Incident opened'); ctl.close(); ctx.reload(); } catch (x) { err.textContent = errMsg(x); err.classList.remove('hidden'); }
      });
    },
  });
}

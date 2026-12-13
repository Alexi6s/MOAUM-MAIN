import { esc, icon, badge, statusBadge, bar, levelClass, fmtMetric, fmtPct, fmtMinutes, fmtDateTime, timeAgo, fmtBytes, empty, typeIcon, openModal, confirmDialog, toast, errMsg, formData, busy, hydrate, $ } from '../ui.js';
import { can } from '../state.js';

const TYPES = ['SERVER', 'DATABASE', 'APPLICATION', 'WEBSITE', 'API', 'FIREWALL', 'STORAGE', 'ROUTER'];
const ENVS = ['PRODUCTION', 'STAGING', 'DEVELOPMENT', 'TEST'];
const CRITS = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
const f = { q: '', type: '', environment: '', status: '' };

const filtered = (D) => (D.assets || []).filter((a) => {
  const q = f.q.toLowerCase();
  return (!q || `${a.name} ${a.hostname} ${a.ipAddress} ${a.department}`.toLowerCase().includes(q)) && (!f.type || a.type === f.type) && (!f.environment || a.environment === f.environment) && (!f.status || a.status === f.status);
});

const rows = (D) => {
  const list = filtered(D);
  if (!list.length) return `<tr><td colspan="8">${empty('No assets match your filters', 'Adjust the search or register a new asset.')}</td></tr>`;
  return list.map((a) => `<tr class="click" data-action="open" data-id="${esc(a.id)}" tabindex="0">
    <td><div class="cell-main"><span class="type-ico">${typeIcon(a.type)}</span><div><div class="fw6">${esc(a.name)} </div><div class="sub">${esc(a.department || '-')}</div></div></div></td>
    <td class="mono small">${esc(a.type)}</td><td>${badge(a.environment)}</td><td>${badge(a.criticality)}</td>
    <td>${statusBadge(a.status)}<div class="sub">${esc(a.statusDetail || '')}</div></td>
    <td class="mono small">${esc(a.ipAddress || '-')}<div class="sub">${esc(a.hostname || '')}</div></td>
    <td class="mono small"><span class="${levelClass(a.cpuUsage)}">CPU ${esc(fmtMetric(a.cpuUsage))}</span><div class="sub">Mem ${esc(fmtMetric(a.memoryUsage))}</div></td>
    <td class="right">${icon('chevron')}</td></tr>`).join('');
};

export default {
  async load({ D, api }) {
    const [assets, policies] = await Promise.all([api.get('/assets'), api.get('/backups/policies')]);
    D.assets = assets; D.policies = policies;
  },

  render({ D }) {
    return `<div class="page-head"><div><h1>Infrastructure assets</h1><p>Inventory, live status, dependencies and RPO/RTO targets</p></div>
      <div class="actions">${can('config.write') ? `<button class="btn primary" data-action="create">${icon('plus')} Register asset</button>` : ''}<button class="btn" data-action="export">${icon('download')} Export CSV</button></div></div>
    <div class="card"><div class="filters">
      <input type="search" id="f-q" data-filter="q" placeholder="Search name, IP, hostname, department..." value="${esc(f.q)}" aria-label="Search assets">
      <select data-filter="type" aria-label="Type"><option value="">All types</option>${TYPES.map((t) => `<option ${f.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <select data-filter="environment" aria-label="Environment"><option value="">All environments</option>${ENVS.map((t) => `<option ${f.environment === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <select data-filter="status" aria-label="Status"><option value="">All statuses</option>${['ONLINE', 'DEGRADED', 'OFFLINE', 'UNKNOWN'].map((t) => `<option ${f.status === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <span class="muted small" id="asset-count">${filtered(D).length} of ${(D.assets || []).length}</span></div></div>
    <div class="card flush"><div class="table-wrap"><table><thead><tr><th>Asset</th><th>Type</th><th>Environment</th><th>Criticality</th><th>Status</th><th>IP / Host</th><th>CPU / Mem</th><th></th></tr></thead><tbody id="assets-body">${rows(D)}</tbody></table></div></div>`;
  },

  mount(root, ctx) {
    const id = ctx.consumeParam();
    if (id) openDetail(id, ctx);
  },

  input(el, e, ctx) { applyFilter(el, ctx); },
  change(el, e, ctx) { applyFilter(el, ctx); },
  async click(action, el, e, ctx) {
    if (action === 'open') openDetail(el.dataset.id, ctx);
    if (action === 'create') openForm(null, ctx);
    if (action === 'export') { try { await ctx.api.download('/reports/assets.csv'); } catch (x) { toast(errMsg(x), 'err'); } }
  },
};

function applyFilter(el, ctx) {
  if (!el.dataset?.filter) return;
  f[el.dataset.filter] = el.value;
  $('#assets-body').innerHTML = rows(ctx.D);
  $('#asset-count').textContent = `${filtered(ctx.D).length} of ${(ctx.D.assets || []).length}`;
}

// ------------------------------------------------------------------ detail
async function openDetail(id, ctx, existing) {
  let a;
  try { a = await ctx.api.get(`/assets/${encodeURIComponent(id)}`); } catch (e) { toast(errMsg(e), 'err'); return; }
  const body = (x) => detailBody(x);
  const footer = (x) => `${can('config.write') && x.id !== 'ast-platform' ? `<button class="btn danger left" data-action="delete">${icon('trash')} Delete</button>` : ''}
    ${can('ops.write') && x.check?.type !== 'NONE' ? `<button class="btn" data-action="check">${icon('activity')} Run check now</button>` : ''}
    ${can('ops.write') && x.backupEnabled && x.backup?.mode !== 'NONE' ? `<button class="btn" data-action="backup">${icon('drive')} Back up now</button>` : ''}
    ${can('config.write') ? `<button class="btn" data-action="edit">${icon('edit')} Edit</button>` : ''}<button class="btn primary" data-modal-close>Close</button>`;
  const m = existing || openModal({
    title: a.name, size: 'wide', body: body(a), footer: footer(a),
    onAction: async (act, el, ev, ctl) => {
      const cur = ctl.asset;
      try {
        if (act === 'check') await busy(el, async () => { await ctx.api.post(`/assets/${cur.id}/check`); toast('Health check complete'); });
        else if (act === 'backup') await busy(el, async () => { await ctx.api.post('/backups/jobs/trigger', { assetId: cur.id }); toast('Backup started. Track it on the Backups page.', 'info'); });
        else if (act === 'edit') { ctl.close(); openForm(cur, ctx); return; }
        else if (act === 'delete') {
          if (await confirmDialog({ title: 'Delete asset?', message: `"${cur.name}" will be removed from monitoring. Its backups and history are kept.`, confirmText: 'Delete asset', danger: true })) { await ctx.api.del(`/assets/${cur.id}`); toast('Asset deleted'); ctl.close(); ctx.reload(); }
          return;
        } else if (act === 'open-asset') { ctl.close(); openDetail(el.dataset.id, ctx); return; }
        await refreshDetail(cur.id, ctl, ctx);
      } catch (x) { toast(errMsg(x), 'err'); }
    },
  });
  m.asset = a;
  return m;
}
async function refreshDetail(id, ctl, ctx) {
  const a = await ctx.api.get(`/assets/${id}`); ctl.asset = a; ctl.setBody(detailBody(a)); ctx.reload();
}

function detailBody(a) {
  const bk = a.backup?.mode || 'NONE';
  const rpo = a.rpoState || {};
  const metric = (label, v, cls) => `<div class="item"><div class="tiny muted fw6">${label}</div><div class="mono fw6 ${levelClass(v)}">${esc(fmtMetric(v))}</div>${v == null ? '' : bar(v, levelClass(v) || cls)}</div>`;
  const chip = (x) => `<button class="badge ${x.status === 'ONLINE' ? 'ok' : x.status === 'OFFLINE' ? 'crit' : x.status === 'DEGRADED' ? 'warn' : 'neutral'} cur-pointer" data-action="open-asset" data-id="${esc(x.id)}">${esc(x.name)}</button>`;
  return `<div class="chip-row">${statusBadge(a.status)}${badge(a.criticality)}${badge(a.environment)}${badge(a.type, 'neutral')}${badge('Probe: ' + (a.check?.type || 'NONE'), 'neutral')}</div>
  <div class="grid c4">${metric('CPU', a.cpuUsage, '')}${metric('MEMORY', a.memoryUsage, 'cyan')}${metric('DISK', a.diskUsage, 'warn')}
    <div class="item"><div class="tiny muted fw6">UPTIME (30d est.)</div><div class="mono fw6">${esc(fmtPct(a.uptime, 3))}</div><div class="tiny muted">Latency ${a.latencyMs != null ? esc(a.latencyMs) + ' ms' : '-'}</div></div></div>
  <div class="grid c2"><dl class="kv">
    <div><span class="k">Owner / department</span><span class="v">${esc(a.owner || '-')} / ${esc(a.department || '-')}</span></div>
    <div><span class="k">Location</span><span class="v">${esc(a.location || '-')}</span></div>
    <div><span class="k">Address</span><span class="v mono">${esc(a.hostname || '-')} ${esc(a.ipAddress || '')}</span></div>
    <div><span class="k">Health check</span><span class="v mono">${esc(a.check?.type || 'NONE')}${a.check?.target ? ' ' + esc(a.check.target) : ''}</span></div>
    <div><span class="k">Last checked</span><span class="v">${esc(a.lastChecked ? timeAgo(a.lastChecked) : 'never')}</span></div></dl>
  <dl class="kv">
    <div><span class="k">Target RPO / RTO</span><span class="v">${esc(a.rpo)} / ${esc(a.rto)}</span></div>
    <div><span class="k">Backup source</span><span class="v">${esc(bk)}${a.backup?.path ? ' <span class="mono small">' + esc(a.backup.path) + '</span>' : ''}${a.backupEnabled ? '' : ' (disabled)'}</span></div>
    <div><span class="k">Backup policy</span><span class="v">${esc(a.backupPolicy ? `${a.backupPolicy.name} (every ${fmtMinutes(a.backupPolicy.frequencyMinutes)}, keep ${a.backupPolicy.retentionDays} d)` : 'None assigned')}</span></div>
    <div><span class="k">RPO status</span><span class="v">${rpo.status === 'NA' ? badge('N/A', 'neutral') : badge(rpo.status || 'N/A')} ${rpo.lastSuccess ? '<span class="tiny muted">last ' + esc(timeAgo(rpo.lastSuccess)) + '</span>' : ''}</span></div>
    <div><span class="k">Status since</span><span class="v">${esc(fmtDateTime(a.statusSince))}</span></div></dl></div>
  ${(a.dependsOn?.length || a.dependents?.length) ? `<div class="grid c2"><div><div class="tiny muted fw6 mb-2">DEPENDS ON</div><div class="chip-row">${a.dependsOn.length ? a.dependsOn.map(chip).join('') : '<span class="muted small">Nothing</span>'}</div></div>
    <div><div class="tiny muted fw6 mb-2">REQUIRED BY (blast radius)</div><div class="chip-row">${a.dependents.length ? a.dependents.map(chip).join('') : '<span class="muted small">Nothing</span>'}</div></div></div>` : ''}
  <div class="grid c2"><div><div class="tiny muted fw6 mb-2">RECENT ALERTS</div>${a.alerts?.length ? `<div class="stack">${a.alerts.slice(0, 5).map((x) => `<div class="item"><div class="top">${badge(x.severity)}${badge(x.status)}</div><div class="small">${esc(x.message)}</div><div class="tiny muted">${esc(fmtDateTime(x.timestamp))}</div></div>`).join('')}</div>` : '<div class="muted small">No alerts recorded.</div>'}</div>
  <div><div class="tiny muted fw6 mb-2">RECENT BACKUPS</div>${a.backups?.length ? `<div class="stack">${a.backups.slice(0, 5).map((x) => `<div class="item"><div class="top">${badge(x.status)}${badge(x.mode)}<span class="mono small">${esc(fmtBytes(x.sizeBytes))}</span></div><div class="tiny muted">${esc(fmtDateTime(x.startTime))}${x.error ? ' - ' + esc(x.error) : ''}</div></div>`).join('')}</div>` : '<div class="muted small">No backups yet.</div>'}</div></div>`;
}

// ------------------------------------------------------------------ create / edit
function openForm(a, ctx) {
  const edit = !!a; const platform = a?.id === 'ast-platform';
  const D = ctx.D;
  const opt = (list, cur) => list.map((x) => `<option ${cur === x ? 'selected' : ''}>${x}</option>`).join('');
  const val = (k, d = '') => esc(a?.[k] ?? d);
  const deps = (D.assets || []).filter((x) => x.id !== a?.id);
  const body = `<form id="asset-form" class="stack" novalidate><div id="af-err" class="form-error hidden" role="alert"></div>
  <div class="form-grid">
    <div class="field full"><label for="af-name">Asset name *</label><input id="af-name" name="name" type="text" required maxlength="120" value="${val('name')}" placeholder="e.g. Research Cluster Node 04"></div>
    <div class="field"><label>Type</label><select name="type">${opt(TYPES, a?.type || 'SERVER')}</select></div>
    <div class="field"><label>Environment</label><select name="environment">${opt(ENVS, a?.environment || 'PRODUCTION')}</select></div>
    <div class="field"><label>Criticality</label><select name="criticality">${opt(CRITS, a?.criticality || 'MEDIUM')}</select></div>
    <div class="field"><label>IP address</label><input name="ipAddress" type="text" class="mono" value="${val('ipAddress')}" placeholder="10.100.99.10"></div>
    <div class="field"><label>Hostname</label><input name="hostname" type="text" class="mono" value="${val('hostname')}" placeholder="srv-new.univ.edu"></div>
    <div class="field"><label>Location</label><input name="location" type="text" value="${val('location')}"></div>
    <div class="field"><label>Department</label><input name="department" type="text" value="${val('department')}"></div>
    <div class="field"><label>Owner</label><input name="owner" type="text" value="${val('owner')}"></div>
    <div class="field"><label>Target RPO (minutes)</label><input name="rpoMinutes" type="number" min="1" value="${esc(a?.rpoMinutes ?? '')}" placeholder="e.g. 60"><span class="hint">Maximum tolerable data loss. Blank = not applicable.</span></div>
    <div class="field"><label>Target RTO (minutes)</label><input name="rtoMinutes" type="number" min="1" value="${esc(a?.rtoMinutes ?? '')}" placeholder="e.g. 30"><span class="hint">Maximum tolerable downtime.</span></div>
    <div class="field"><label>Health check</label><select name="checkType" ${platform ? 'disabled' : ''}>${[['NONE', 'None'], ['HTTP', 'HTTP(S) URL probe'], ['TCP', 'TCP port probe']].concat(a?.check?.type === 'LOCAL' ? [['LOCAL', 'Local host metrics']] : []).map(([v, l]) => `<option value="${v}" ${(a?.check?.type || 'NONE') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field" data-show="check"><label>Check target</label><input name="checkTarget" type="text" class="mono" value="${esc(a?.check?.target || '')}" placeholder="https://host/health  or  host:443"></div>
    <div class="field"><label>Backup source</label><select name="backupMode" ${platform ? 'disabled' : ''}>${[['NONE', 'No backups'], ['PATH', 'Directory on this server (real, encrypted)']].concat(a?.backup?.mode === 'PLATFORM' ? [['PLATFORM', 'Platform database']] : []).map(([v, l]) => `<option value="${v}" ${(a?.backup?.mode || 'NONE') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field" data-show="path"><label>Directory to back up</label><input name="backupPath" type="text" class="mono" value="${esc(a?.backup?.path || '')}" placeholder="/srv/data/archive"><span class="hint">Absolute path readable by the server. Archived with tar, then encrypted.</span></div>
    <div class="field"><label>Backup policy</label><select name="backupPolicyId"><option value="">Automatic (by asset type)</option>${(D.policies || []).map((p) => `<option value="${esc(p.id)}" ${a?.backupPolicyId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
    <div class="field"><span class="lbl">Monitoring</span><label class="check"><input type="checkbox" name="monitoringEnabled" ${a?.monitoringEnabled === false ? '' : 'checked'}> Enable health sampling</label></div>
    <div class="field full"><span class="lbl">Depends on</span><div class="checks">${deps.length ? deps.map((x) => `<label class="check"><input type="checkbox" data-multi="1" name="dependencies" value="${esc(x.id)}" ${a?.dependencies?.includes(x.id) ? 'checked' : ''}> ${esc(x.name)}</label>`).join('') : '<span class="muted small">No other assets yet</span>'}</div></div>
  </div>${platform ? '<p class="small muted">The platform asset monitors this server and backs up its own database; its check and backup source are fixed.</p>' : ''}</form>`;
  openModal({
    title: edit ? `Edit ${a.name}` : 'Register infrastructure asset', size: 'wide', body,
    footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn primary" data-action="save">${edit ? 'Save changes' : 'Register asset'}</button>`,
    onMount(ctl) {
      const form = ctl.$('#asset-form');
      const sync = () => {
        const ct = form.elements.checkType?.value; const bm = form.elements.backupMode?.value;
        ctl.$('[data-show=check]').classList.toggle('hidden', !['HTTP', 'TCP'].includes(ct));
        ctl.$('[data-show=path]').classList.toggle('hidden', bm !== 'PATH');
      };
      ctl.onChange = sync; sync();
    },
    onSubmit: (form, e, ctl) => ctl.$('[data-action=save]').click(),
    onAction: async (act, el, e, ctl) => {
      if (act !== 'save') return;
      const form = ctl.$('#asset-form'); const d = formData(form); const err = ctl.$('#af-err'); err.classList.add('hidden');
      const num = (v) => (v === '' || v == null ? null : Number(v));
      const payload = {
        name: d.name, type: d.type, environment: d.environment, criticality: d.criticality, ipAddress: d.ipAddress, hostname: d.hostname, location: d.location, department: d.department, owner: d.owner,
        rpoMinutes: num(d.rpoMinutes), rtoMinutes: num(d.rtoMinutes), monitoringEnabled: !!d.monitoringEnabled, backupPolicyId: d.backupPolicyId || null, dependencies: d.dependencies || [],
      };
      if (!platform) {
        payload.check = { type: d.checkType, ...(['HTTP', 'TCP'].includes(d.checkType) ? { target: d.checkTarget } : {}) };
        payload.backup = { mode: d.backupMode, ...(d.backupMode === 'PATH' ? { path: d.backupPath } : {}) };
      }
      await busy(el, async () => {
        try {
          if (edit) await ctx.api.put(`/assets/${a.id}`, payload); else await ctx.api.post('/assets', payload);
          toast(edit ? 'Asset updated' : 'Asset registered'); ctl.close(); ctx.reload();
        } catch (x) { err.textContent = errMsg(x); err.classList.remove('hidden'); err.scrollIntoView({ block: 'nearest' }); }
      });
    },
  });
}

import { esc, icon, badge, fmtDateTime, fmtDuration, toast, errMsg, busy, openModal, confirmDialog, formData, empty, setTimeZone, timeAgo } from '../ui.js';
import { S, can } from '../state.js';

const ROLES = { ADMIN: 'Full control, user management and live recovery', OPERATOR: 'Run backups, drills, manage alerts and incidents', AUDITOR: 'Read-only, including the audit trail', VIEWER: 'Read-only dashboards' };
let cfg = null; let sys = null; let users = []; let draft = null; let peer = null; let peerSnapshots = []; let selectedPeerSnapshot = null;

const genPassword = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*';
  const a = new Uint32Array(18); crypto.getRandomValues(a);
  return `${[...a].map((n) => chars[n % chars.length]).join('')}a1!`;
};
const val = (k) => (draft && k in draft ? draft[k] : cfg[k]);
const tval = (k) => (draft?.thresholds && k in draft.thresholds ? draft.thresholds[k] : cfg.thresholds[k]);

function settingsForm() {
  const ro = can('config.write') ? '' : 'disabled';
  const thr = (k, label) => `<div class="field"><label for="t-${k}">${label}</label><input id="t-${k}" type="number" min="1" max="100" data-thr="${k}" value="${esc(tval(k))}" ${ro}></div>`;
  return `<form id="settings-form" novalidate>
    <div class="card"><div class="card-head"><h2>General</h2></div><div class="form-grid">
      <div class="field"><label for="s-name">Institution name</label><input id="s-name" name="universityName" value="${esc(val('universityName'))}" ${ro} required maxlength="120"></div>
      <div class="field"><label for="s-tz">Time zone (IANA)</label><input id="s-tz" name="timeZone" value="${esc(val('timeZone'))}" ${ro} placeholder="Africa/Lagos"><span class="hint">Used for all dates shown in the interface</span></div>
      <div class="field"><label for="s-mail">Alert notification email</label><input id="s-mail" name="notificationEmail" type="email" value="${esc(val('notificationEmail'))}" ${ro}><span class="hint">Shown in reports. This platform has no SMTP; use the webhook below to deliver alerts.</span></div>
      <div class="field"><label for="s-ret">Default backup retention (days)</label><input id="s-ret" name="retentionDaysDefault" type="number" min="1" max="3650" value="${esc(val('retentionDaysDefault'))}" ${ro}></div>
      <div class="field"><label for="s-backup-interval">Default automatic backup interval (minutes)</label><input id="s-backup-interval" name="backupScheduleMinutes" type="number" min="1" max="1440" value="${esc(val('backupScheduleMinutes') ?? 2)}" ${ro}><span class="hint">Applies to backup-enabled assets without a specific active backup policy. Seeded policies default to every 2 minutes and can be adjusted to 60 minutes or another interval under Backup Policies.</span></div>
      <div class="field full"><label for="s-win">Maintenance window</label><input id="s-win" name="maintenanceWindow" value="${esc(val('maintenanceWindow'))}" ${ro} maxlength="120"></div></div></div>
    <div class="card"><div class="card-head"><h2>Alert thresholds (%)</h2></div><div class="form-grid">
      ${thr('cpuWarn', 'CPU warning')}${thr('cpuCrit', 'CPU critical')}${thr('memWarn', 'Memory warning')}${thr('memCrit', 'Memory critical')}${thr('diskWarn', 'Disk warning')}${thr('diskCrit', 'Disk critical')}
      <div class="field"><label for="t-slow">Slow response (ms)</label><input id="t-slow" type="number" min="100" max="60000" data-thr="slowResponseMs" value="${esc(tval('slowResponseMs'))}" ${ro}></div></div></div>
    <div class="card"><div class="card-head"><h2>Notifications &amp; automation</h2></div>
      ${can('config.write') ? `<div class="field"><label for="s-hook">Webhook URL</label><div class="actions"><input id="s-hook" name="webhookUrl" type="url" class="grow" value="${esc(val('webhookUrl') || '')}" placeholder="https://hooks.slack.com/..."><button class="btn" type="button" data-action="test-hook">Send test</button></div><span class="hint">Receives a JSON body with a "text" field (Slack, Teams, Discord compatible). Leave blank to disable.</span></div>`
        : `<p class="small muted">Webhook: ${cfg.webhookConfigured ? 'configured' : 'not configured'}</p>`}
      <label class="switch"><span>Maintenance mode<div class="sub">Suppresses outgoing notifications while you work on systems</div></span><input type="checkbox" name="maintenanceMode" ${val('maintenanceMode') ? 'checked' : ''} ${ro}></label>
      <label class="switch"><span>Auto-remediation<div class="sub">Run the matching recovery plan in DRILL mode when a critical availability incident opens</div></span><input type="checkbox" name="autoRemediationEnabled" ${val('autoRemediationEnabled') ? 'checked' : ''} ${ro}></label></div>
    ${can('config.write') ? `<div class="actions"><button class="btn primary" type="submit">${icon('check')} Save settings</button><button class="btn" type="button" data-action="discard">Discard changes</button></div>` : '<p class="small muted">Only administrators can change settings.</p>'}
  </form>`;
}

function sysPanel() {
  if (!sys) return '';
  return `<div class="card"><div class="card-head"><h2>System</h2></div><div class="kv">
    <div><span class="k">Version</span><span class="v">${esc(sys.version)}</span></div><div><span class="k">Node.js</span><span class="v">${esc(sys.node)}</span></div>
    <div><span class="k">Environment</span><span class="v">${esc(sys.environment)}</span></div><div><span class="k">Uptime</span><span class="v">${esc(fmtDuration(sys.uptimeSeconds))}</span></div>
    <div><span class="k">Sampling interval</span><span class="v">${esc(sys.sampleIntervalSec)} s</span></div>
    <div><span class="k">Assets / users / audit entries</span><span class="v">${esc(sys.counts.assets)} / ${esc(sys.counts.users)} / ${esc(sys.counts.auditEntries)}</span></div>
    ${sys.admin ? `<div><span class="k">Data directory</span><span class="v mono small">${esc(sys.admin.dataDir)}</span></div><div><span class="k">Backup key</span><span class="v">${esc(sys.admin.backupKey.source)} &middot; <span class="mono">${esc(sys.admin.backupKey.fingerprint)}</span></span></div>` : ''}</div>
    ${sys.warnings.length ? `<div class="stack">${sys.warnings.map((w) => `<div class="banner warn">${icon('alert')} ${esc(w)}</div>`).join('')}</div>` : '<div class="banner ok">No configuration warnings.</div>'}</div>`;
}

function usersPanel() {
  if (!can('config.write')) return '';
  return `<div class="card flush"><div class="card-head"><h2>Users &amp; access</h2><button class="btn primary sm" data-action="add-user">${icon('plus')} Add user</button></div>
    <div class="table-wrap"><table><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Created</th><th></th></tr></thead><tbody>
    ${users.length ? users.map((u) => `<tr><td><div class="fw6">${esc(u.name)}${u.id === S.user?.id ? ' <span class="muted small">(you)</span>' : ''}</div><div class="sub">${esc(u.email)}</div></td><td>${badge(u.role, 'neutral')}</td>
      <td>${u.disabled ? badge('Disabled', 'crit') : u.mustChangePassword ? badge('Must change password', 'warn') : badge('Active', 'ok')}</td><td class="small nowrap">${esc(fmtDateTime(u.createdAt))}</td>
      <td class="right nowrap"><button class="btn sm" data-action="edit-user" data-id="${esc(u.id)}">Edit</button> <button class="btn sm" data-action="reset-user" data-id="${esc(u.id)}">Reset password</button> ${u.id === S.user?.id ? '' : `<button class="btn sm danger" data-action="del-user" data-id="${esc(u.id)}">Delete</button>`}</td></tr>`).join('') : `<tr><td colspan="5">${empty('No users')}</td></tr>`}
    </tbody></table></div></div>`;
}

function userModal(u, ctx) {
  const edit = !!u;
  openModal({
    title: edit ? `Edit ${u.name}` : 'Add user',
    body: `<form id="user-form" novalidate><div class="form-grid">
      <div class="field"><label for="u-name">Full name</label><input id="u-name" name="name" required minlength="2" value="${esc(u?.name || '')}" autofocus></div>
      <div class="field"><label for="u-email">Email</label><input id="u-email" name="email" type="email" required value="${esc(u?.email || '')}" ${edit ? 'disabled' : ''}></div>
      <div class="field ${edit ? 'full' : ''}"><label for="u-role">Role</label><select id="u-role" name="role">${Object.keys(ROLES).map((r) => `<option value="${r}" ${u?.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select><span class="hint" id="role-hint">${esc(ROLES[u?.role || 'ADMIN'])}</span></div>
      ${edit ? `<label class="switch full"><span>Account disabled<div class="sub">Disabled users are signed out and cannot sign in</div></span><input type="checkbox" name="disabled" ${u.disabled ? 'checked' : ''}></label>`
        : `<div class="field"><label for="u-pw">Temporary password</label><div class="actions"><input id="u-pw" name="password" class="grow mono" required minlength="12" value="${esc(genPassword())}"></div><span class="hint">Share this once. The user must change it at first sign-in. Min 12 characters.</span></div>`}
    </div><div id="user-err" class="form-error hidden"></div></form>`,
    footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn primary" data-action="save">${edit ? 'Save changes' : 'Create user'}</button>`,
    onMount(ctl) { ctl.onChange = (e) => { if (e.target.name === 'role') ctl.$('#role-hint').textContent = ROLES[e.target.value]; }; },
    onSubmit: (f, e, ctl) => ctl.$('[data-action=save]').click(),
    onAction: async (act, el, e, ctl) => {
      if (act !== 'save') return;
      const f = ctl.$('#user-form'); const d = formData(f); const err = ctl.$('#user-err'); err.classList.add('hidden');
      try {
        await busy(el, async () => {
          if (edit) await ctx.api.put(`/users/${u.id}`, { name: d.name, role: d.role, disabled: !!d.disabled });
          else await ctx.api.post('/users', { name: d.name, email: d.email, role: d.role, password: d.password });
        });
        toast(edit ? 'User updated' : 'User created. Share the temporary password securely.'); ctl.close(); ctx.reload();
      } catch (x) { err.textContent = errMsg(x); err.classList.remove('hidden'); }
    },
  });
}

function resetModal(u, ctx) {
  openModal({
    title: `Reset password for ${u.name}`,
    body: `<form id="reset-form" novalidate><div class="field"><label for="r-pw">New temporary password</label><input id="r-pw" name="password" class="mono" value="${esc(genPassword())}" minlength="12" autofocus><span class="hint">All of the user's sessions end immediately. They must choose a new password at next sign-in.</span></div><div id="reset-err" class="form-error hidden"></div></form>`,
    footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn primary" data-action="save">Reset password</button>`,
    onSubmit: (f, e, ctl) => ctl.$('[data-action=save]').click(),
    onAction: async (act, el, e, ctl) => {
      if (act !== 'save') return;
      const err = ctl.$('#reset-err'); err.classList.add('hidden');
      try { await busy(el, () => ctx.api.post(`/users/${u.id}/reset-password`, { password: ctl.$('#r-pw').value })); toast('Password reset'); ctl.close(); ctx.reload(); }
      catch (x) { err.textContent = errMsg(x); err.classList.remove('hidden'); }
    },
  });
}

function collect(form) {
  const d = formData(form);
  const out = { universityName: d.universityName, timeZone: d.timeZone, notificationEmail: d.notificationEmail, maintenanceWindow: d.maintenanceWindow, retentionDaysDefault: Number(d.retentionDaysDefault), backupScheduleMinutes: Number(d.backupScheduleMinutes || 2), maintenanceMode: !!d.maintenanceMode, autoRemediationEnabled: !!d.autoRemediationEnabled, thresholds: {} };
  if ('webhookUrl' in d) out.webhookUrl = d.webhookUrl.trim();
  form.querySelectorAll('[data-thr]').forEach((i) => { out.thresholds[i.dataset.thr] = Number(i.value); });
  return out;
}

export default {
  pollMs: 300000,
  async load(ctx) {
    [cfg, sys, peer] = await Promise.all([ctx.api.get('/settings'), ctx.api.get('/system/info'), ctx.api.get('/offsite/connection')]);
    users = can('config.write') ? await ctx.api.get('/users') : [];
    peerSnapshots = []; if (peer?.status && peer.status !== 'NOT_CONNECTED') { try { const result = await ctx.api.get('/offsite/snapshots'); peerSnapshots = result.items || []; } catch { peerSnapshots = []; } }
  },
  render() {
    return `<div class="page-head"><div><h1>Administration</h1><p>Platform configuration, alert thresholds, notifications and user access</p></div></div>
      <div class="card"><div class="card-head"><div><h2>Off-Site connection</h2><p>Configure Site B identity, verify the peer and manage five-minute incremental replication and recovery</p></div><div class="actions"><a class="btn" href="${esc(peer?.baseUrl || 'http://127.0.0.1:3100')}" target="_blank" rel="noopener noreferrer">Open Site B Vault ↗</a>${badge(peer?.status || 'UNKNOWN', peer?.status === 'CONNECTED' ? 'ok' : 'warn')}</div></div>
      <div class="kv"><div><span class="k">Connection status</span><span class="v">${esc(peer?.status || 'NOT_CONNECTED')}</span></div><div><span class="k">Credential</span><span class="v">${esc(peer?.credential || 'NOT CONFIGURED')}</span></div><div><span class="k">Last verification</span><span class="v">${esc(peer?.lastVerifiedAt ? fmtDateTime(peer.lastVerifiedAt) : 'Not verified')}</span></div></div>
      <p class="tiny muted mt-2">Enter the Site B identity and base URL. The peer must expose the MOAUM v1 identity and storage endpoints. Credentials are encrypted at rest and never returned to the browser.</p>
      ${can('config.write') ? `<form id="offsite-form" class="form-grid mt-2"><div class="field"><label for="peer-site-id">Site ID</label><input id="peer-site-id" name="siteId" required maxlength="80" autocomplete="off" value="${esc(peer?.siteId || '')}" placeholder="MOAUM-SITE-B"></div><div class="field"><label for="peer-url">Peer URL</label><input id="peer-url" name="baseUrl" type="url" required maxlength="500" autocomplete="url" value="${esc(peer?.baseUrl || '')}" placeholder="https://site-b.example.edu"></div><div class="field full"><label for="peer-token">Peer credential</label><input id="peer-token" name="token" type="password" required maxlength="512" autocomplete="new-password" placeholder="Enter Site B bearer credential"></div><div class="actions full"><button class="btn" type="button" data-action="test-offsite">Test connection</button><button class="btn primary" type="button" data-action="connect-offsite">${icon('link')} Save &amp; Connect</button>${peer?.status !== 'NOT_CONNECTED' ? `<button class="btn danger" type="button" data-action="disconnect-offsite">Disconnect</button><button class="btn" type="button" data-action="replicate-offsite">Replicate now</button>` : ''}</div></form>` : ''}
      ${peer?.status !== 'NOT_CONNECTED' ? `<div class="divider mt-3"></div><div class="mt-3"><h3 class="h-sm">Restore from Site B</h3><p class="tiny muted">Select a verified recovery point and the exact collections to restore. Site A creates a pre-restore safety snapshot. User accounts, sessions, settings and audit credentials are excluded from this workflow.</p>${peerSnapshots.length ? `<div class="field"><label for="siteb-restore-snapshot">Recovery point</label><select id="siteb-restore-snapshot">${peerSnapshots.map((x) => `<option value="${esc(x.id)}">${esc(x.id)} · ${esc(x.kind)} · ${esc(fmtDateTime(x.receivedAt))}</option>`).join('')}</select></div><div id="siteb-restore-collections" class="form-grid">${Object.entries(peerSnapshots[0]?.collections || {}).filter(([k]) => !['sessions','users','auditLogs','auditMeta','settings','tokens','secrets','databaseMetrics'].includes(k)).map(([k,v]) => `<label class="check"><input type="checkbox" name="siteb-restore-collection" value="${esc(k)}"> ${esc(k)} (${v})</label>`).join('')}</div><div class="field"><label for="siteb-restore-confirm">Type RESTORE FROM SITE B to confirm</label><input id="siteb-restore-confirm" autocomplete="off" placeholder="RESTORE FROM SITE B"></div><button class="btn danger" type="button" data-action="restore-from-siteb">Restore selected data from Site B</button>` : '<div class="banner info">No verified Site B recovery points are currently available. Run a replication first.</div>'}</div>` : ''}</div>
      <div class="grid main-side"><div class="stack">${settingsForm()}</div><div class="stack">${sysPanel()}</div></div>${usersPanel()}`;
  },
  input(el) {
    if (!el.closest('#settings-form')) return;
    draft = collect(el.closest('#settings-form'));
  },
  change(el) { if (el.closest('#settings-form')) draft = collect(el.closest('#settings-form')); if (el.id === 'siteb-restore-snapshot') { const snap = peerSnapshots.find((x) => x.id === el.value); const host = document.querySelector('#siteb-restore-collections'); if (host) host.innerHTML = Object.entries(snap?.collections || {}).filter(([k]) => !['sessions','users','auditLogs','auditMeta','settings','tokens','secrets','databaseMetrics'].includes(k)).map(([k,v]) => `<label class="check"><input type="checkbox" name="siteb-restore-collection" value="${esc(k)}"> ${esc(k)} (${v})</label>`).join(''); } },
  async submit(form, e, ctx) {
    if (form.id === 'offsite-form') { e.preventDefault(); return; }
    if (form.id !== 'settings-form' || !can('config.write')) return;
    const body = collect(form);
    try {
      await busy(form.querySelector('button[type=submit]'), async () => {
        cfg = await ctx.api.put('/settings', body);
        S.settings = cfg; setTimeZone(cfg.timeZone); draft = null;
      });
      toast('Settings saved'); ctx.reload();
    } catch (x) { toast(errMsg(x), 'err'); }
  },
  async click(action, el, e, ctx) {
    try {
      const u = users.find((x) => x.id === el.dataset.id);
      if (action === 'test-offsite' || action === 'connect-offsite') {
        const form = document.querySelector('#offsite-form');
        if (!form?.reportValidity()) return;
        const body = Object.fromEntries(new FormData(form));
        if (action === 'test-offsite') { const result = await busy(el, () => ctx.api.post('/offsite/connection/test', body)); toast(`Site B identity verified (${result.latencyMs ?? '—'} ms). Select Save & Connect to persist the encrypted credential.`); }
        else { const result = await busy(el, () => ctx.api.post('/offsite/connection', body)); toast('Site B connection verified and saved'); peer = result; ctx.reload(); }
      }
      else if (action === 'disconnect-offsite') { if (await confirmDialog({ title: 'Disconnect Site B?', message: 'The stored peer credential will be deleted from this site.', confirmText: 'Disconnect', danger: true })) { peer = await ctx.api.del('/offsite/connection'); toast('Site B disconnected'); ctx.reload(); } }
      else if (action === 'replicate-offsite') { const r = await busy(el, () => ctx.api.post('/offsite/replicate')); toast(`Replicated ${r.snapshotId} · ${r.kind} · ${r.chunkCount} chunks`); ctx.reload(); }
      else if (action === 'restore-from-siteb') { const snapshotId = document.querySelector('#siteb-restore-snapshot')?.value; const collections = [...document.querySelectorAll('[name=siteb-restore-collection]:checked')].map((x) => x.value); const confirmation = document.querySelector('#siteb-restore-confirm')?.value || ''; if (!snapshotId || !collections.length) { toast('Select a recovery point and at least one collection', 'err'); return; } if (confirmation !== 'RESTORE FROM SITE B') { toast('Enter the exact confirmation phrase', 'err'); return; } if (!(await confirmDialog({ title: 'Restore data from Site B?', message: `This replaces ${collections.length} selected collection(s) in Site A. A pre-restore safety snapshot will be saved first. Protected identity and security collections are excluded.`, confirmText: 'Restore selected data', danger: true }))) return; const result = await busy(el, () => ctx.api.post('/offsite/restore', { snapshotId, collections, confirmation })); toast(`Restored ${result.restoredCollections.length} collections. Safety copy retained.`); ctx.reload(); }
      else if (action === 'discard') { draft = null; ctx.rerender(); }
      else if (action === 'test-hook') {
        const url = document.querySelector('#s-hook')?.value.trim();
        if (url !== (cfg.webhookUrl || '')) { toast('Save the webhook URL first, then send the test', 'info'); return; }
        await busy(el, () => ctx.api.post('/settings/test-webhook')); toast('Test notification delivered');
      } else if (action === 'add-user') userModal(null, ctx);
      else if (action === 'edit-user' && u) userModal(u, ctx);
      else if (action === 'reset-user' && u) resetModal(u, ctx);
      else if (action === 'del-user' && u) {
        if (await confirmDialog({ title: 'Delete user?', message: `${u.name} (${u.email}) will lose access immediately. Their audit history is kept.`, confirmText: 'Delete user', danger: true })) { await ctx.api.del(`/users/${u.id}`); toast('User deleted'); ctx.reload(); }
      }
    } catch (x) { toast(errMsg(x), 'err'); }
  },
  unmount() { draft = null; },
};

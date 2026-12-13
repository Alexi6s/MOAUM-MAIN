// Shared UI helpers: escaping, icons, formatting, badges, toasts, modals.
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ---------------------------------------------------------------- icons (24x24 stroke icons)
const P = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  server: '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  drive: '<path d="M22 12H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><path d="M6 16h.01M10 16h.01"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4M12 17h.01"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  shieldCheck: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  file: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5z"/><path d="M14 2v6h6M16 13H8M16 17H8M10 9H8"/>',
  settings: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  trash: '<path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkCircle: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/>',
  xCircle: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
  play: '<path d="M6 3l14 9-14 9z"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5"/><path d="M3 12c0 1.7 4 3 9 3s9-1.3 9-3"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  terminal: '<path d="m4 17 6-6-6-6M12 19h8"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  print: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  wifi: '<path d="M5 12.55a11 11 0 0 1 14.08 0M1.42 9a16 16 0 0 1 21.16 0M8.53 16.11a6 6 0 0 1 6.95 0M12 20h.01"/>',
  router: '<rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6.01 18H6M10.01 18H10M15 10v4M17.84 7.17a4 4 0 0 0-5.66 0M20.66 4.34a8 8 0 0 0-11.31 0"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
};
export function icon(name, size = 16, cls = '') {
  return `<svg class="ico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.info}</svg>`;
}
export const typeIcon = (t) => icon({ DATABASE: 'database', WEBSITE: 'globe', FIREWALL: 'shield', STORAGE: 'drive', API: 'link', ROUTER: 'router', APPLICATION: 'cpu' }[t] || 'server', 16);

// ---------------------------------------------------------------- formatting
let tz = undefined;
export function setTimeZone(z) { try { new Intl.DateTimeFormat('en', { timeZone: z }); tz = z; } catch { tz = undefined; } }
export const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');
export const fmtTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }) : '-');
export const fmtClock = () => new Date().toLocaleString('en-GB', { timeZone: tz, weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function timeAgo(iso) {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
export function fmtBytes(n) {
  if (n == null) return 'N/A';
  if (n < 1024) return `${n} B`;
  const u = ['KB', 'MB', 'GB', 'TB', 'PB']; let v = n; let i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < u.length - 1);
  return `${v.toFixed(v >= 100 ? 0 : 2)} ${u[i]}`;
}
export function fmtMinutes(m) {
  if (m == null) return 'N/A';
  if (m < 60) return `${m} min`;
  if (m < 1440) { const h = m / 60; return `${Number.isInteger(h) ? h : h.toFixed(1)} h`; }
  const d = m / 1440; return `${Number.isInteger(d) ? d : d.toFixed(1)} d`;
}
export function fmtDuration(sec) {
  if (sec == null) return '-';
  if (sec < 60) return `${sec.toFixed(1)} s`;
  const m = Math.floor(sec / 60); return `${m} min ${Math.round(sec % 60)} s`;
}
export const fmtPct = (v, d = 1) => (v == null ? 'N/A' : `${Number(v).toFixed(d)}%`);
export const fmtMetric = (v) => (v == null ? '-' : `${v}%`);
export const initials = (n) => String(n || '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();

// ---------------------------------------------------------------- badges & bars
const tone = {
  ONLINE: 'ok', DEGRADED: 'warn', OFFLINE: 'crit', UNKNOWN: 'neutral',
  CRITICAL: 'crit', EMERGENCY: 'crit', WARNING: 'warn', INFO: 'info', HIGH: 'warn', MEDIUM: 'info', LOW: 'neutral',
  ACTIVE: 'crit', ACKNOWLEDGED: 'warn', RESOLVED: 'ok', OPEN: 'crit', INVESTIGATING: 'warn', RECOVERY: 'info',
  SUCCESS: 'ok', FAILED: 'crit', RUNNING: 'info', COMPLETED: 'ok', PENDING: 'neutral', SKIPPED: 'neutral',
  HEALTHY: 'ok', ERROR: 'crit', SYNCING: 'info', VERIFIED: 'ok', COMPLIANT: 'ok', VIOLATED: 'crit', REPLICATED: 'ok',
  PRODUCTION: 'accent', STAGING: 'info', DEVELOPMENT: 'neutral', TEST: 'neutral', DRILL: 'info', LIVE: 'warn', REAL: 'ok',
  PAUSED: 'warn', DENIED: 'warn', ADMIN: 'accent', OPERATOR: 'info', AUDITOR: 'neutral', VIEWER: 'neutral',
};
export const badge = (text, kind) => `<span class="badge ${kind || tone[text] || 'neutral'}">${esc(text)}</span>`;
export const statusBadge = (s) => `<span class="badge ${tone[s] || 'neutral'}"><span class="dot"></span>${esc(s)}</span>`;
export const levelClass = (v, warn = 85, crit = 95) => (v == null ? '' : v >= crit ? 'crit' : v >= warn ? 'warn' : 'ok');
export const bar = (v, cls = '') => `<div class="bar" role="progressbar" aria-valuenow="${Math.round(v ?? 0)}" aria-valuemin="0" aria-valuemax="100"><i class="${cls}" data-w="${Math.max(0, Math.min(100, v ?? 0))}"></i></div>`;
export const hydrate = (root = document) => $$('[data-w]', root).forEach((el) => { el.style.width = `${el.dataset.w}%`; });
export const empty = (title, msg = '') => `<div class="empty"><strong>${esc(title)}</strong>${esc(msg)}</div>`;

// ---------------------------------------------------------------- toasts
export function toast(message, kind = 'ok', ms = 4500) {
  const host = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  el.innerHTML = `<span class="${kind === 'err' ? 'crit' : kind === 'ok' ? 'ok' : 'info'}">${icon(kind === 'err' ? 'xCircle' : kind === 'ok' ? 'checkCircle' : 'info', 18)}</span><div></div>`;
  el.lastElementChild.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.remove(), ms);
}
export const errMsg = (e) => (e?.details && typeof e.details === 'object' ? `${e.message}: ${Object.entries(e.details).map(([k, v]) => `${k} ${v}`).join('; ')}` : e?.message || 'Something went wrong');

// ---------------------------------------------------------------- modals
let openCount = 0;
export const anyModalOpen = () => openCount > 0;

export function openModal({ title, body = '', footer = '', size = '', onMount, onAction, onSubmit, onClose, closeOnBackdrop = true }) {
  const root = $('#modal-root');
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  const prevFocus = document.activeElement;
  const id = `m${Math.random().toString(36).slice(2, 8)}`;
  back.innerHTML = `<div class="modal ${size}" role="dialog" aria-modal="true" aria-labelledby="${id}">
    <div class="modal-head"><h2 id="${id}">${esc(title)}</h2><button class="icon-btn" data-modal-close aria-label="Close">${icon('x')}</button></div>
    <div class="modal-body">${body}</div>${footer ? `<div class="modal-foot">${footer}</div>` : ''}</div>`;
  root.appendChild(back);
  openCount++;
  let closed = false;
  const ctl = {
    el: back, $: (s) => back.querySelector(s),
    close(result) {
      if (closed) return; closed = true; openCount--; back.remove(); document.removeEventListener('keydown', onKey, true);
      try { prevFocus?.focus?.(); } catch { /* ignore */ }
      onClose?.(result);
    },
    setBody(html) { back.querySelector('.modal-body').innerHTML = html; hydrate(back); },
    setFooter(html) { let f = back.querySelector('.modal-foot'); if (!f) { f = document.createElement('div'); f.className = 'modal-foot'; back.querySelector('.modal').appendChild(f); } f.innerHTML = html; },
    setTitle(t) { back.querySelector('h2').textContent = t; },
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && root.lastElementChild === back) { e.stopPropagation(); ctl.close(); }
    if (e.key === 'Tab' && root.lastElementChild === back) {
      const f = $$('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])', back).filter((x) => x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0]; const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  document.addEventListener('keydown', onKey, true);
  let downOnBackdrop = false;
  back.addEventListener('mousedown', (e) => { downOnBackdrop = e.target === back; });
  back.addEventListener('click', (e) => {
    if (e.target === back && downOnBackdrop && closeOnBackdrop) return ctl.close();
    if (e.target.closest('[data-modal-close]')) return ctl.close();
    const a = e.target.closest('[data-action]');
    if (a && onAction) onAction(a.dataset.action, a, e, ctl);
  });
  back.addEventListener('submit', (e) => { e.preventDefault(); onSubmit?.(e.target, e, ctl); });
  back.addEventListener('change', (e) => ctl.onChange?.(e));
  hydrate(back);
  onMount?.(ctl);
  (back.querySelector('[autofocus]') || back.querySelector('input:not([type=hidden]), select, textarea') || back.querySelector('.modal-head button'))?.focus();
  return ctl;
}

export function confirmDialog({ title = 'Are you sure?', message = '', confirmText = 'Confirm', danger = false, extra = '' } = {}) {
  return new Promise((resolve) => {
    let result = false;
    openModal({
      title, body: `<p>${esc(message)}</p>${extra}`,
      footer: `<button class="btn" data-modal-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-action="ok" autofocus>${esc(confirmText)}</button>`,
      onAction: (a, el, e, ctl) => {
        if (a === 'ok') { result = Object.fromEntries([...ctl.el.querySelectorAll('input[id],select[id],textarea[id]')].map((i) => [i.id, i.value])); ctl.close(); }
      },
      onClose: () => resolve(result),
    });
  });
}

/** Runs an async function while disabling a button and showing a spinner. */
export async function busy(btn, fn) {
  if (!btn) return fn();
  const html = btn.innerHTML; btn.disabled = true; btn.innerHTML = `<span class="spinner sm"></span>${btn.textContent.trim() ? ' ' + esc(btn.textContent.trim()) : ''}`;
  try { return await fn(); } finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = html; } }
}

export const formData = (form) => {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') { if (el.dataset.multi) { (out[el.name] ||= []); if (el.checked) out[el.name].push(el.value); } else out[el.name] = el.checked; } else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; } else out[el.name] = el.value;
  }
  return out;
};
export const debounce = (fn, ms = 200) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

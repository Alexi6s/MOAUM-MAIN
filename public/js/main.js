// Application shell: auth, routing, polling, global search, theme.
import { api, ApiError } from './api.js';
import { S, can, D } from './state.js';
import { $, $$, esc, icon, badge, hydrate, toast, openModal, anyModalOpen, errMsg, setTimeZone, fmtClock, initials, formData, busy, debounce } from './ui.js';

const POLL_MS = 10000;
const NAV = [
  { id: 'school', label: 'University Portal', icon: 'dashboard', school: true },
  { id: 'dashboard', label: 'Executive Overview', icon: 'dashboard' },
  { id: 'assets', label: 'Infrastructure Assets', icon: 'server' },
  { id: 'monitoring', label: 'Infrastructure Monitoring', icon: 'activity' },
  { id: 'intelligence', label: 'Network Intelligence', icon: 'chart-no-axes-combined', perm: 'intelligence.read' },
  { id: 'backups', label: 'Database & Backup Recovery', icon: 'database' },
  { id: 'recovery', label: 'Disaster Recovery', icon: 'refresh' },
  { id: 'incidents', label: 'Alerts & Incidents', icon: 'alert', badge: true },
  { id: 'audit', label: 'Audit Trail', icon: 'shield', perm: 'audit.read' },
  { id: 'reports', label: 'Reports', icon: 'file' },
  { id: 'settings', label: 'Administration', icon: 'settings' },
];
const TITLES = Object.fromEntries(NAV.map((n) => [n.id, n.label]));

let view = null; let viewId = null; let params = []; let pollTimer = null; let clockTimer = null; let refreshing = false; let offline = false; let renderToken = 0;

// ------------------------------------------------------------------ theme
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'dark' ? '#1E3A8A' : '#f2f4fb');
}
function initTheme() {
  let t = null;
  try { t = localStorage.getItem('cr-theme'); } catch { /* storage unavailable */ }
  if (!t) t = window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  applyTheme(t);
}
function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(t);
  try { localStorage.setItem('cr-theme', t); } catch { /* ignore */ }
  const b = $('#theme-btn'); if (b) b.innerHTML = icon(t === 'dark' ? 'sun' : 'moon', 18);
}

// ------------------------------------------------------------------ login
async function renderLogin(message = '') {
  clearInterval(pollTimer); clearInterval(clockTimer);
  let info = {};
  try { info = await api.get('/public/info'); } catch { /* server may be down */ }
  $('#app').innerHTML = `<main class="login"><form class="login-card" id="login-form" novalidate>
    <div class="brand"><div class="brand-logo">${icon('shieldCheck', 26)}</div><div><div class="brand-name">MOAUM Unified Platform</div><div class="brand-sub">${esc(info.universityName || 'Student services and infrastructure resilience')}</div></div></div>
    <div><h1 class="h-md">Sign in</h1><p class="muted small mt-1">One secure sign-in for university services and authorised infrastructure operations.</p></div>
    ${message ? `<div class="form-error" role="alert">${esc(message)}</div>` : ''}
    <div class="field"><label for="lg-email">Email</label><input id="lg-email" name="email" type="email" autocomplete="username" required autofocus></div>
    <div class="field"><label for="lg-pass">Password</label><input id="lg-pass" name="password" type="password" autocomplete="current-password" required></div>
    <div id="lg-err" class="form-error hidden" role="alert"></div>
    <button class="btn primary block" type="submit">${icon('lock')} Sign in</button>
    <button class="btn block mt-1" id="register-student" type="button">Student registration</button>
    <div class="grid c2 mt-1"><button class="btn" id="register-parent" type="button">Parent registration</button><button class="btn" id="apply-admission" type="button">Apply for admission</button></div>
    
    <p class="tiny faint right">v${esc(info.version || '')}</p></form></main>`;
  const form = $('#login-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = formData(form); const err = $('#lg-err'); err.classList.add('hidden');
    if (!d.email || !d.password) { err.textContent = 'Enter your email and password.'; err.classList.remove('hidden'); return; }
    await busy(form.querySelector('button[type=submit]'), async () => {
      try { await api.post('/auth/login', { email: d.email, password: d.password }); await boot(); } catch (ex) { err.textContent = ex.message; err.classList.remove('hidden'); $('#lg-pass').value = ''; $('#lg-pass').focus(); }
    });
  });
  $('#register-student')?.addEventListener('click', renderStudentRegistration);
  $('#register-parent')?.addEventListener('click', () => renderPublicSchoolForm('parent'));
  $('#apply-admission')?.addEventListener('click', () => renderPublicSchoolForm('admission'));
}

async function renderPublicSchoolForm(kind) {
  const admission=kind==='admission';let catalog;
  try { catalog=await api.get('/school/catalog'); } catch(e) { toast(e.message,'err');return; }
  const departments=catalog.departments||[];
  const title=admission?'Admission application':'Parent registration';
  const detail=admission?'Submit an application for Admissions review.':'Link your account to an active student using the student matriculation number and date of birth. The student or Registrar must confirm the link.';
  $('#app').innerHTML=`<main class="login"><section class="login-card"><div class="brand"><div class="brand-logo">${icon('shieldCheck',26)}</div><div><div class="brand-name">${title}</div><div class="brand-sub">MOAUM Unified Platform</div></div></div><p class="muted small">${detail}</p><form id="public-school-form" class="stack"><div id="pub-err" class="form-error hidden" role="alert"></div><div class="grid c2"><div class="field"><label>Full name</label><input name="fullName" required maxlength="100"></div><div class="field"><label>Email</label><input name="email" type="email" required autocomplete="email"></div><div class="field"><label>Date of birth</label><input name="dateOfBirth" type="date" required></div><div class="field"><label>Phone</label><input name="phone" type="tel" maxlength="40"></div>${admission?`<div class="field"><label>Department</label><select name="departmentId" required><option value="">Choose</option>${departments.map(d=>`<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select></div><div class="field"><label>Entry year</label><input name="entryYear" type="number" value="${new Date().getFullYear()+1}"></div><div class="field"><label>Qualifications summary</label><textarea name="qualifications" maxlength="2000"></textarea></div>`:`<div class="field"><label>Student matriculation number</label><input name="matricNumber" required maxlength="40"></div><div class="field"><label>Create password</label><input name="password" type="password" required minlength="10" autocomplete="new-password"><span class="hint">At least 10 characters, with letters and digits.</span></div>`}</div><button class="btn primary block" type="submit">${admission?'Submit application':'Request parent account'}</button><button class="btn block" id="public-back" type="button">Back to sign in</button></form></section></main>`;
  $('#public-back').addEventListener('click',()=>renderLogin());
  $('#public-school-form').addEventListener('submit',async e=>{e.preventDefault();const body=Object.fromEntries(new FormData(e.currentTarget));try{const result=await api.post(admission?'/school/applications':'/school/register/parent',body);$('#app').innerHTML=`<main class="login"><section class="login-card"><h1 class="h-md">${admission?'Application received':'Parent request submitted'}</h1><p class="muted mt-1">${admission?`Your application reference is ${esc(result.applicationNumber)}. Admissions will review it.`:'Your parent account is awaiting student or Registrar confirmation before it can access records.'}</p><button id="registration-done" class="btn primary block mt-2">Return to sign in</button></section></main>`;$('#registration-done').addEventListener('click',()=>renderLogin());}catch(err){const box=$('#pub-err');box.textContent=err.message;box.classList.remove('hidden');}});
}

async function renderStudentRegistration() {
  let catalog;
  try { catalog = await api.get('/school/catalog'); } catch (e) { toast(e.message, 'err'); return; }
  const faculties=catalog.faculties||[], departments=catalog.departments||[];
  $('#app').innerHTML=`<main class="login"><section class="login-card"><div class="brand"><div class="brand-logo">${icon('shieldCheck',26)}</div><div><div class="brand-name">Student registration</div><div class="brand-sub">MOAUM Unified Platform</div></div></div><p class="muted small">Registration requires an issued five-character School ID. Approved registrations receive a permanent matriculation number.</p><form id="student-register" class="stack"><div id="reg-err" class="form-error hidden" role="alert"></div><div class="grid c2"><div class="field"><label for="reg-name">Full name</label><input id="reg-name" name="fullName" required maxlength="100"></div><div class="field"><label for="reg-email">Email</label><input id="reg-email" name="email" type="email" required autocomplete="email"></div><div class="field"><label for="reg-dob">Date of birth</label><input id="reg-dob" name="dateOfBirth" type="date" required></div><div class="field"><label for="reg-gender">Gender</label><select id="reg-gender" name="gender"><option value="">Choose</option><option>Female</option><option>Male</option><option>Prefer not to say</option></select></div><div class="field"><label for="reg-phone">Phone</label><input id="reg-phone" name="phone" type="tel" maxlength="40"></div><div class="field"><label for="reg-address">Address</label><input id="reg-address" name="address" maxlength="240"></div><div class="field"><label for="reg-year">Year of entry</label><input id="reg-year" name="yearOfEntry" type="number" min="2000" max="${new Date().getFullYear()+1}" value="${new Date().getFullYear()}" required></div><div class="field"><label for="reg-faculty">Faculty</label><select id="reg-faculty" required><option value="">Choose</option>${faculties.map(f=>`<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('')}</select></div><div class="field"><label for="reg-department">Department</label><select id="reg-department" name="departmentId" required><option value="">Choose faculty first</option></select></div><div class="field"><label for="reg-school-id">Issued School ID</label><input id="reg-school-id" name="schoolId" maxlength="5" minlength="5" pattern="[A-Za-z0-9]{5}" autocomplete="off" required></div><div class="field"><label for="reg-password">Password</label><input id="reg-password" name="password" type="password" minlength="10" autocomplete="new-password" required><span class="hint">At least 10 characters, with letters and digits.</span></div></div><p class="small muted">Matriculation number preview: <strong id="matric-preview">MOAUM/SC/DEPT/${new Date().getFullYear()}/_____</strong></p><button class="btn primary block" type="submit">Submit registration</button><button class="btn block" id="register-back" type="button">Back to sign in</button></form></section></main>`;
  const faculty=$('#reg-faculty'), dep=$('#reg-department'), schoolId=$('#reg-school-id'), year=$('#reg-year'), preview=$('#matric-preview');
  const fillDepartments=()=>{const choices=departments.filter(d=>!d.facultyId||d.facultyId===faculty.value);dep.innerHTML='<option value="">Choose department</option>'+choices.map(d=>`<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('');};
  const updatePreview=()=>{const d=departments.find(x=>x.id===dep.value);schoolId.value=schoolId.value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,5);preview.textContent=`MOAUM/SC/${d?.code||'DEPT'}/${year.value||'YEAR'}/${schoolId.value||'_____'}`;};
  faculty.addEventListener('change',()=>{fillDepartments();updatePreview();});schoolId.addEventListener('input',updatePreview);year.addEventListener('input',updatePreview);dep.addEventListener('change',updatePreview);
  $('#register-back').addEventListener('click',()=>renderLogin());
  $('#student-register').addEventListener('submit',async(e)=>{e.preventDefault();const form=e.currentTarget,body=Object.fromEntries(new FormData(form));body.schoolId=String(body.schoolId||'').toUpperCase();body.yearOfEntry=Number(body.yearOfEntry);try{await api.post('/school/register/student',body);$('#app').innerHTML=`<main class="login"><section class="login-card"><h1 class="h-md">Registration submitted</h1><p class="muted mt-1">Your application is awaiting Registrar approval. You can sign in after your account is approved.</p><button id="registration-done" class="btn primary block mt-2">Return to sign in</button></section></main>`;$('#registration-done').addEventListener('click',()=>renderLogin());}catch(err){const box=$('#reg-err');box.textContent=err.message;box.classList.remove('hidden');}});
}

// ------------------------------------------------------------------ shell
function renderShell() {
  const theme = document.documentElement.dataset.theme;
  $('#app').innerHTML = `<div class="shell">
    <header class="header">
      <button class="icon-btn menu-btn" id="menu-btn" aria-label="Toggle navigation">${icon('menu', 18)}</button>
      <div class="brand"><div class="brand-logo">${icon('shieldCheck', 22)}</div><div><div class="brand-name">MOAUM Unified Platform</div><div class="brand-sub">University Services &amp; Infrastructure Resilience</div></div></div>
      <div class="header-spacer"></div>
      <div class="search" role="search"><span class="ico">${icon('search', 15)}</span><input id="search" type="search" placeholder="Search assets, incidents, plans..." autocomplete="off" aria-label="Global search"><kbd>Ctrl K</kbd><div id="search-results" class="search-results hidden" role="listbox"></div></div>
      <div class="clock"><div class="mono small" id="clock">${esc(fmtClock())}</div><div class="tiny ok"><span class="live-dot"></span><span id="sync-label">Monitoring active</span></div></div>
      <button class="icon-btn" id="theme-btn" aria-label="Toggle light/dark theme">${icon(theme === 'dark' ? 'sun' : 'moon', 18)}</button>
      <a class="icon-btn" id="bell" href="#/incidents" aria-label="Active alerts">${icon('bell', 18)}<span class="count-badge hidden" id="bell-count">0</span></a>
      <button class="user-btn" id="user-btn" aria-label="Account"><div class="avatar">${esc(initials(S.user.name))}</div><div class="user-meta"><div class="small fw6">${esc(S.user.name)}</div><div class="tiny muted">${esc(S.user.role)}</div></div></button>
    </header>
    <nav class="sidebar" id="sidebar" aria-label="Main"><div><div class="nav-title">MOAUM Unified Platform</div><div class="nav" id="nav">${NAV.filter((n) => { const school=['ADMIN','SUPER_ADMIN','REGISTRAR','LECTURER','FINANCE','STUDENT','PARENT','LIBRARY','HOSTEL_SECURITY','MANAGEMENT'].includes(S.user.role); if(n.school)return school; if(school&&S.user.role!=='SUPER_ADMIN'&&S.user.role!=='ADMIN'&&n.id!=='intelligence')return false; return (!n.perm || can(n.perm)) && (['intelligence'].includes(n.id) ? can('intelligence.read') : can('read')); }).map((n) => `<a href="#/${n.id}" data-nav="${n.id}">${icon(n.icon, 17)}<span>${esc(n.label)}</span>${n.badge ? '<span class="pill hidden" data-nav-badge>0</span>' : ''}</a>`).join('')}</div></div>
      <div class="side-card" id="side-card"></div></nav>
    <main class="main"><div id="banners"></div><div class="view" id="view" tabindex="-1"></div></main></div>`;

  $('#menu-btn').addEventListener('click', toggleSidebar);
  $('#theme-btn').addEventListener('click', toggleTheme);
  $('#user-btn').addEventListener('click', openAccount);
  $('#nav').addEventListener('click', () => closeSidebar());
  const v = $('#view');
  v.addEventListener('click', (e) => { const a = e.target.closest('[data-action]'); if (a && view?.click) view.click(a.dataset.action, a, e, ctx); });
  v.addEventListener('input', (e) => view?.input?.(e.target, e, ctx));
  v.addEventListener('change', (e) => view?.change?.(e.target, e, ctx));
  v.addEventListener('submit', (e) => { e.preventDefault(); view?.submit?.(e.target, e, ctx); });
  setupSearch();
  clearInterval(clockTimer);
  clockTimer = setInterval(() => { const c = $('#clock'); if (c) c.textContent = fmtClock(); }, 1000);
}
function toggleSidebar() {
  const sb = $('#sidebar'); const open = sb.classList.toggle('open');
  document.querySelector('.scrim')?.remove();
  if (open) { const s = document.createElement('div'); s.className = 'scrim'; s.addEventListener('click', closeSidebar); document.querySelector('.shell').appendChild(s); }
}
function closeSidebar() { $('#sidebar')?.classList.remove('open'); document.querySelector('.scrim')?.remove(); }

function updateChrome() {
  const st = D.status; if (!st) return;
  const bc = $('#bell-count'); if (bc) { bc.textContent = st.activeAlertsCount; bc.classList.toggle('hidden', !st.activeAlertsCount); }
  const total = st.activeAlertsCount + st.activeIncidentsCount;
  $$('[data-nav-badge]').forEach((p) => { p.textContent = total; p.classList.toggle('hidden', !total); });
  const sl = $('#sync-label'); if (sl) sl.textContent = offline ? 'Connection lost - retrying' : 'Monitoring active';
  const card = $('#side-card');
  if (card) card.innerHTML = `<div class="row"><span>Sampling</span><span class="mono">${st.sampleIntervalSec}s</span></div><div class="row"><span>Backup crypto</span><span class="mono">AES-256-GCM</span></div><div class="row"><span>Signed in as</span><span>${badge(S.user.role)}</span></div>`;
  const b = $('#banners');
  if (b) b.innerHTML = [
    offline ? `<div class="banner crit" role="alert">${icon('wifi')} Cannot reach the server. Showing the last known data; retrying automatically.</div>` : '',
    st.maintenanceMode ? `<div class="banner info">${icon('info')} Maintenance mode is ON: alert notifications are suppressed. Disable it in Administration when work is finished.</div>` : '',
  ].join('');
}

// ------------------------------------------------------------------ routing & data
const ctx = {
  S, D, api, can, params: () => params,
  navigate(h) { location.hash = h; },
  rerender: () => renderView(),
  async reload() { await refresh(true); },
  consumeParam() { const p = params[0]; params = []; if (p) history.replaceState(null, '', `#/${viewId}`); return p; },
};

async function loadStatus() { if (!can('read')) { D.status = null; return; } D.status = await api.get('/monitoring/status'); }

async function refresh(force = false) {
  if (refreshing && !force) return;
  refreshing = true;
  const token = ++renderToken;
  try {
    await Promise.all([loadStatus(), view?.load?.(ctx)]);
    offline = false;
  } catch (e) {
    if (e instanceof ApiError && e.status === 0) offline = true;
    else if (!(e instanceof ApiError && (e.status === 401 || e.code === 'PASSWORD_CHANGE_REQUIRED'))) toast(errMsg(e), 'err');
  } finally { refreshing = false; }
  if (token !== renderToken && !force) return;
  updateChrome();
  const a = document.activeElement;
  const typing = a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) && $('#view')?.contains(a);
  if (force || (!anyModalOpen() && !typing)) renderView();
}

function renderView() {
  const root = $('#view'); if (!root || !view) return;
  const y = window.scrollY;
  try { root.innerHTML = view.render(ctx); } catch (e) { console.error(e); root.innerHTML = `<div class="card"><div class="empty"><strong>This page failed to render</strong>${esc(e.message)}</div></div>`; return; }
  hydrate(root);
  view.mount?.(root, ctx);
  window.scrollTo(0, y);
}

async function route() {
  if (!S.user) return;
  const m = /^#\/([a-z]+)(?:\/(.+))?$/.exec(location.hash);
  let id = m?.[1] || 'dashboard';
  if (!TITLES[id]) id = 'dashboard';
  const nav = NAV.find((n) => n.id === id);
  if (nav?.perm && !can(nav.perm)) { location.hash = '#/dashboard'; return; }
  params = m?.[2] ? [decodeURIComponent(m[2])] : [];
  if (id !== viewId) {
    viewId = id;
    $('#view').innerHTML = '<div class="boot"><div class="spinner"></div></div>';
    view?.unmount?.();
    try { view = (await import(`./views/${id === 'monitoring' ? 'intelligence' : id === 'intelligence' ? 'network' : id}.js`)).default; } catch (e) { console.error(e); toast(`Could not load the ${id} page`, 'err'); return; }
    window.scrollTo(0, 0);
  }
  $$('[data-nav]').forEach((a) => { if (a.dataset.nav === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  document.title = `${TITLES[id]} - MOAUM Unified Platform`;
  await refresh(true);
  $('#view').focus({ preventScroll: true });
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (!document.hidden) refresh(false); }, view.pollMs || POLL_MS);
}

// ------------------------------------------------------------------ account
function openAccount() {
  openModal({
    title: 'My account',
    body: `<div class="kv"><div><span class="k">Name</span><span class="v">${esc(S.user.name)}</span></div><div><span class="k">Email</span><span class="v">${esc(S.user.email)}</span></div><div><span class="k">Role</span><span class="v">${badge(S.user.role)}</span></div><div><span class="k">Last sign-in</span><span class="v">${esc(S.user.lastLoginAt ? new Date(S.user.lastLoginAt).toLocaleString() : '-')}</span></div></div>
    <form id="pw-form" class="stack"><h3 class="h-sm">Change password</h3><div id="pw-err" class="form-error hidden" role="alert"></div>
    <div class="field"><label for="pw-cur">Current password</label><input id="pw-cur" name="currentPassword" type="password" autocomplete="current-password" required></div>
    <div class="field"><label for="pw-new">New password</label><input id="pw-new" name="newPassword" type="password" autocomplete="new-password" required minlength="10"><span class="hint">At least 10 characters, with letters and digits.</span></div>
    <div><button class="btn primary" type="submit">Update password</button></div></form>`,
    footer: `<button class="btn danger left" data-action="logout">${icon('logout')} Sign out</button><button class="btn" data-modal-close>Close</button>`,
    onAction: async (a, el, e, m) => { if (a === 'logout') { m.close(); await logout(); } },
    onSubmit: async (form, e, m) => {
      const d = formData(form); const err = m.$('#pw-err'); err.classList.add('hidden');
      await busy(form.querySelector('button[type=submit]'), async () => {
        try { await api.post('/auth/change-password', d); toast('Password updated'); S.user.mustChangePassword = false; m.close(); } catch (ex) { err.textContent = errMsg(ex); err.classList.remove('hidden'); }
      });
    },
  });
}
function forcePasswordChange() {
  if ($('#force-pw')) return;
  openModal({
    title: 'Password change required', closeOnBackdrop: false,
    body: `<form id="force-pw" class="stack"><p class="muted">An administrator set a temporary password. Choose a new one to continue.</p><div id="fp-err" class="form-error hidden" role="alert"></div>
    <div class="field"><label>Temporary password</label><input name="currentPassword" type="password" autocomplete="current-password" required></div>
    <div class="field"><label>New password</label><input name="newPassword" type="password" autocomplete="new-password" required minlength="10"></div>
    <div class="actions"><button class="btn primary" type="submit">Change password</button><button class="btn" type="button" data-action="logout">Sign out</button></div></form>`,
    onAction: async (a, el, e, m) => { if (a === 'logout') { m.close(); await logout(); } },
    onSubmit: async (form, e, m) => {
      const err = m.$('#fp-err'); err.classList.add('hidden');
      await busy(form.querySelector('button[type=submit]'), async () => {
        try { await api.post('/auth/change-password', formData(form)); S.user.mustChangePassword = false; toast('Password updated'); m.close(); refresh(true); } catch (ex) { err.textContent = errMsg(ex); err.classList.remove('hidden'); }
      });
    },
  });
}
async function logout() {
  try { await api.post('/auth/logout'); } catch { /* ignore */ }
  S.user = null; view = null; viewId = null; location.hash = '';
  await renderLogin();
}

// ------------------------------------------------------------------ global search
function setupSearch() {
  const input = $('#search'); const box = $('#search-results');
  let items = []; let sel = -1;
  const load = debounce(async () => {
    try {
      const [assets, incidents, plans] = await Promise.all([api.get('/assets'), api.get('/incidents'), api.get('/recovery/plans')]);
      D.searchAssets = assets; D.searchIncidents = incidents; D.searchPlans = plans;
    } catch { /* ignore */ }
    run();
  }, 50);
  const run = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { box.classList.add('hidden'); return; }
    const has = (...f) => f.some((x) => String(x || '').toLowerCase().includes(q));
    const a = (D.searchAssets || []).filter((x) => has(x.name, x.hostname, x.ipAddress, x.id, x.department, x.owner)).slice(0, 6).map((x) => ({ g: 'Assets', href: `#/assets/${x.id}`, title: x.name, sub: `${x.hostname || x.ipAddress || ''} - ${x.status}` }));
    const i = (D.searchIncidents || []).filter((x) => has(x.title, x.id, x.affectedAssetName)).slice(0, 5).map((x) => ({ g: 'Incidents', href: `#/incidents/${x.id}`, title: x.title, sub: `${x.id} - ${x.status}` }));
    const p = (D.searchPlans || []).filter((x) => has(x.name, x.targetAssetName)).slice(0, 4).map((x) => ({ g: 'Recovery plans', href: `#/recovery/${x.id}`, title: x.name, sub: x.targetAssetName }));
    items = [...a, ...i, ...p]; sel = items.length ? 0 : -1;
    let last = ''; let html = '';
    items.forEach((it, n) => { if (it.g !== last) { html += `<div class="grp">${esc(it.g)}</div>`; last = it.g; } html += `<a href="${esc(it.href)}" role="option" data-i="${n}" class="${n === sel ? 'active' : ''}"><div><div class="small fw6">${esc(it.title)}</div><div class="tiny muted">${esc(it.sub)}</div></div></a>`; });
    box.innerHTML = html || '<div class="empty small">No matches</div>';
    box.classList.remove('hidden');
  };
  input.addEventListener('focus', () => { if (!D.searchAssets) load(); });
  input.addEventListener('input', () => { if (!D.searchAssets) load(); else run(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { input.value = ''; box.classList.add('hidden'); input.blur(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!items.length) return; sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; $$('a', box).forEach((a, n) => a.classList.toggle('active', n === sel)); }
    else if (e.key === 'Enter' && items[sel]) { location.hash = items[sel].href; input.value = ''; box.classList.add('hidden'); input.blur(); }
  });
  box.addEventListener('click', () => { input.value = ''; box.classList.add('hidden'); });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) box.classList.add('hidden'); });
}
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { const s = $('#search'); if (s) { e.preventDefault(); s.focus(); s.select(); } }
});

// ------------------------------------------------------------------ boot
async function boot() {
  try {
    const me = await api.get('/auth/me');
    S.user = me.user; S.perms = me.permissions;
  } catch (e) {
    if (e.status === 401 || e.code === 'PASSWORD_CHANGE_REQUIRED') { await renderLogin(); return; }
    $('#app').innerHTML = `<div class="boot"><div><strong>Cannot reach the server.</strong><br><span class="muted">${esc(e.message)}</span><br><br><button class="btn primary" onclick="location.reload()">Retry</button></div></div>`;
    return;
  }
  try { S.settings = await api.get('/settings'); setTimeZone(S.settings.timeZone); } catch { /* optional */ }
  D.searchAssets = null;
  renderShell();
  if (S.user.mustChangePassword) forcePasswordChange();
  viewId = null; view = null;
  if (!location.hash) history.replaceState(null, '', '#/dashboard');
  await route();
}

window.addEventListener('hashchange', route);
window.addEventListener('cr:unauthorized', async () => { if (S.user) { S.user = null; view = null; viewId = null; await renderLogin('Your session has expired. Please sign in again.'); } });
window.addEventListener('cr:password-change', forcePasswordChange);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.user) refresh(false); });
initTheme();
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
boot();

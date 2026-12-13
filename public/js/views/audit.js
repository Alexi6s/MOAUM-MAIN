import { esc, icon, badge, fmtDateTime, empty, toast, errMsg, busy, debounce, $ } from '../ui.js';

const f = { q: '', action: '', result: '' }; let offset = 0; const LIMIT = 50;
let data = { rows: [], total: 0, actions: [] }; let verification = null;

const qs = () => `limit=${LIMIT}&offset=${offset}${f.q ? `&q=${encodeURIComponent(f.q)}` : ''}${f.action ? `&action=${encodeURIComponent(f.action)}` : ''}${f.result ? `&result=${f.result}` : ''}`;
const rowsHtml = () => (data.rows.length ? data.rows.map((l) => `<tr><td class="small nowrap mono">${esc(fmtDateTime(l.timestamp))}<div class="sub">#${l.seq}</div></td><td><div class="fw6">${esc(l.user)}</div><div class="sub">${esc(l.role)}</div></td><td class="mono small">${esc(l.action)}</td><td class="small">${esc(l.resource)}${l.details ? `<div class="sub mono">${esc(typeof l.details === 'string' ? l.details : JSON.stringify(l.details))}</div>` : ''}</td><td class="mono small">${esc(l.ipAddress)}</td><td>${badge(l.result, l.result === 'SUCCESS' ? 'ok' : l.result === 'DENIED' ? 'warn' : 'crit')}</td><td class="mono tiny muted" title="${esc(l.hash)}">${esc(l.hash.slice(0, 10))}</td></tr>`).join('') : `<tr><td colspan="7">${empty('No audit entries match')}</td></tr>`);
const pager = () => `<span class="muted small">${data.total ? `${offset + 1}-${Math.min(offset + LIMIT, data.total)} of ${data.total}` : '0 entries'}</span><span class="actions"><button class="btn sm" data-action="prev" ${offset === 0 ? 'disabled' : ''}>Previous</button><button class="btn sm" data-action="next" ${offset + LIMIT >= data.total ? 'disabled' : ''}>Next</button></span>`;

async function fetchData(ctx) { data = await ctx.api.get(`/audit?${qs()}`); }
async function refreshTable(ctx) {
  try { await fetchData(ctx); $('#audit-body').innerHTML = rowsHtml(); $('#audit-pager').innerHTML = pager(); } catch (x) { toast(errMsg(x), 'err'); }
}
const debounced = debounce((ctx) => { offset = 0; refreshTable(ctx); }, 350);

export default {
  async load(ctx) { await fetchData(ctx); },
  render() {
    return `<div class="page-head"><div><h1>Audit trail & security compliance</h1><p>Every sign-in, configuration change and recovery action, chained with SHA-256 so tampering is detectable</p></div>
      <div class="actions"><button class="btn" data-action="verify">${icon('shieldCheck')} Verify integrity chain</button><button class="btn" data-action="export">${icon('download')} Export CSV</button></div></div>
    <div id="verify-result">${verification ? verifyBanner() : ''}</div>
    <div class="card"><div class="filters"><input type="search" data-filter="q" placeholder="Search user, action, resource, IP..." value="${esc(f.q)}" aria-label="Search audit log">
      <select data-filter="action" aria-label="Action"><option value="">All actions</option>${data.actions.map((a) => `<option ${f.action === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>
      <select data-filter="result" aria-label="Result"><option value="">All results</option>${['SUCCESS', 'FAILURE', 'DENIED'].map((r) => `<option ${f.result === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div></div>
    <div class="card flush"><div class="table-wrap"><table><thead><tr><th>Time</th><th>User / role</th><th>Action</th><th>Resource</th><th>Origin IP</th><th>Result</th><th>Hash</th></tr></thead><tbody id="audit-body">${rowsHtml()}</tbody></table></div>
      <div class="card-head" id="audit-pager">${pager()}</div></div>`;
  },
  input(el, e, ctx) { if (el.dataset.filter === 'q') { f.q = el.value; debounced(ctx); } },
  change(el, e, ctx) { if (el.dataset.filter && el.dataset.filter !== 'q') { f[el.dataset.filter] = el.value; offset = 0; refreshTable(ctx); } },
  async click(action, el, e, ctx) {
    try {
      if (action === 'next') { offset += LIMIT; await refreshTable(ctx); }
      if (action === 'prev') { offset = Math.max(0, offset - LIMIT); await refreshTable(ctx); }
      if (action === 'export') await ctx.api.download('/reports/audit.csv');
      if (action === 'verify') await busy(el, async () => { verification = await ctx.api.get('/audit/verify'); $('#verify-result').innerHTML = verifyBanner(); });
    } catch (x) { toast(errMsg(x), 'err'); }
  },
};

function verifyBanner() {
  const v = verification;
  return v.valid ? `<div class="banner ok">${icon('checkCircle')} Integrity verified: all ${v.checked} entries form an unbroken SHA-256 chain. Head: <span class="mono small">${esc(v.head.slice(0, 16))}...</span></div>`
    : `<div class="banner crit">${icon('xCircle')} CHAIN BROKEN at entry #${v.brokenAtSeq} (${esc(v.brokenAtId)}). The audit log has been modified or corrupted after ${v.checked} valid entries.</div>`;
}

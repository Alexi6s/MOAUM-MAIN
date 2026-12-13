import { esc, icon, badge, statusBadge, bar, levelClass, fmtMetric, fmtPct, timeAgo, empty, typeIcon, toast, errMsg, busy, $ } from '../ui.js';
import { areaChart, legend } from '../charts.js';
import { can, S } from '../state.js';

let selected = null; let range = '24h'; let series = []; let stops = [];
let schoolActivity = null;
let schoolMetrics = null;
const xFormat = (t, long) => { const d = new Date(t); return long ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };
const CHARTS = [
  { id: 'c-cpu', title: 'CPU & memory utilisation', series: [{ key: 'cpu', label: 'CPU %' }, { key: 'memory', label: 'Memory %' }], opts: { yMax: 100, unit: '%' } },
  { id: 'c-net', title: 'Network throughput', series: [{ key: 'network', label: 'KB/s' }], opts: { unit: ' KB/s', decimals: 0 } },
  { id: 'c-lat', title: 'Response latency', series: [{ key: 'latency', label: 'Latency ms' }], opts: { unit: ' ms', decimals: 0 } },
  { id: 'c-av', title: 'Availability', series: [{ key: 'availability', label: 'Available %' }], opts: { yMax: 100, unit: '%', decimals: 2 } },
];

export default {
  async load({ D, api, consumeParam }) {
    D.assets = await api.get('/assets');
    if (!selected || !D.assets.some((a) => a.id === selected)) selected = D.assets.find((a) => a.monitoringEnabled && a.check?.type !== 'NONE')?.id || D.assets[0]?.id || null;
    series = selected ? await api.get(`/monitoring/metrics/${encodeURIComponent(selected)}?range=${range}`) : [];
    if (['ADMIN','SUPER_ADMIN','IT_OPERATOR','AUDITOR'].includes(S.user?.role || '')) {
      [schoolActivity, schoolMetrics] = await Promise.all([
        api.get('/school/activity?limit=40').catch(() => null),
        api.get('/school/monitoring').catch(() => null),
      ]);
    } else { schoolActivity = null; schoolMetrics = null; }
  },

  render({ D }) {
    const a = (D.assets || []).find((x) => x.id === selected);
    const activityRows = schoolActivity?.items || [];
    const m=schoolMetrics, t=m?.totals||{};
    const portalTile=(label,value,sub='')=>`<section class="card"><div class="muted small">${esc(label)}</div><div class="h-md">${esc(value??'—')}</div>${sub?`<div class="tiny muted mt-1">${esc(sub)}</div>`:''}</section>`;
    const portal=`${m?`<section class="card"><div class="card-head"><div><h2>University portal health</h2><p>Aggregates from the live portal store, refreshed every 10 seconds while this page is open.</p></div><span class="pill"><span class="live-dot"></span> Live</span></div><div class="grid c4">${portalTile('Students',t.students,`${t.activeStudents||0} active · ${t.pendingStudents||0} awaiting approval`)}${portalTile('Parents / guardians',t.parents,`${t.confirmedParentLinks||0} confirmed links`)}${portalTile('Staff',t.staff)}${portalTile('Courses / enrolments',`${t.courses||0} / ${t.enrolments||0}`)}${portalTile('Attendance records',t.attendance)}${portalTile('Published and draft results',t.results,`Average score ${t.averageScore??'—'}%`)}${portalTile('Confirmed payments',t.payments,`₦${Number(t.revenue||0).toLocaleString()} received`)}${portalTile('Invoices / open tickets',`${t.invoices||0} / ${t.openTickets||0}`)}${portalTile('Portal database file',`${(m.database.fileBytes/1024/1024).toFixed(2)} MB`,`${m.database.recordCount} stored records · ${m.database.engine}`)}</div><p class="tiny muted mt-2">Network values below are throughput samples from monitored assets. They are not an internet speed-test result. Assets marked Simulated use demonstration telemetry.</p><div class="grid c2 mt-2"><div><h3 class="small">Portal actions by hour</h3><div id="c-school-activity" class="chart"></div></div><div><h3 class="small">Payment receipts by hour (NGN)</h3><div id="c-school-payments" class="chart"></div></div><div><h3 class="small">Monitored network throughput (KB/s)</h3><div id="c-school-network" class="chart"></div></div></div></section>`:`<div class="card"><div class="empty">Portal metrics are unavailable. Check monitoring permissions and refresh.</div></div>`}`;
    const activity = `${portal}<div class="card flush"><div class="card-head"><div><h2>School and platform activity</h2><p>Recent audited actions, refreshed with this page. Personal details are omitted.</p></div><span class="pill"><span class="live-dot"></span> Live</span></div>${activityRows.length ? `<div class="table-wrap"><table><thead><tr><th>Time</th><th>Role</th><th>Action</th><th>Result</th><th>Record type</th></tr></thead><tbody>${activityRows.map(x=>`<tr><td class="sub">${esc(timeAgo(x.timestamp))}</td><td>${esc(x.role||'SYSTEM')}</td><td class="fw6">${esc(x.action)}</td><td>${esc(x.result||'SUCCESS')}</td><td>${esc(x.resourceType||'—')}</td></tr>`).join('')}</tbody></table></div>`:`<div class="empty">${schoolActivity ? 'No audited actions yet.' : 'Activity is available to authorised monitoring roles.'}</div>`}</div>`;
    if (!a) return `<div class="page-head"><div><h1>Real-time monitoring</h1></div></div><div class="card">${empty('No assets yet', 'Register an asset to start collecting telemetry.')}</div>${activity}`;
    const tile = (label, v, cls = '') => `<div class="card"><div class="tiny muted fw6">${label}</div><div class="mono fw6 h-md ${levelClass(v)}">${esc(fmtMetric(v))}</div>${v == null ? '' : `<div class="mt-2">${bar(v, levelClass(v) || cls)}</div>`}</div>`;
    return `<div class="page-head"><div><h1>Real-time monitoring</h1><p>Samples every ${esc(D.status?.sampleIntervalSec ?? 30)} s. ${'Configured probe: ' + esc(a.check?.type || 'NONE')}</p></div>
      <div class="actions"><div class="seg" role="group" aria-label="Time range">${['1h', '6h', '24h'].map((r) => `<button data-action="range" data-v="${r}" aria-pressed="${r === range}">${r}</button>`).join('')}</div></div></div>
    <div class="card"><div class="filters"><span class="muted small fw6">${icon('activity', 15)} Target</span>
      <select id="mon-select" aria-label="Monitored asset" class="grow">${D.assets.map((x) => `<option value="${esc(x.id)}" ${x.id === selected ? 'selected' : ''}>${esc(x.name)}${x.ipAddress ? ' (' + esc(x.ipAddress) + ')' : ''}</option>`).join('')}</select>
      ${can('ops.write') && a.check?.type !== 'NONE' ? `<button class="btn" data-action="check">${icon('refresh')} Check now</button>` : ''}</div></div>
    <div class="grid c4">${tile('CPU LOAD', a.cpuUsage)}${tile('MEMORY', a.memoryUsage, 'cyan')}${tile('DISK', a.diskUsage, 'warn')}
      <div class="card"><div class="tiny muted fw6">SERVICE STATUS</div><div class="mt-2">${statusBadge(a.status)}</div><div class="tiny muted mt-2">${esc(a.statusDetail || '')}</div><div class="tiny muted">Uptime ${esc(fmtPct(a.uptime, 3))} - checked ${esc(timeAgo(a.lastChecked))}</div></div></div>
    <div class="grid c2">${CHARTS.map((c) => `<div class="card"><div class="card-head"><h2>${esc(c.title)}</h2></div><div id="${c.id}" class="chart"></div>${c.series.length > 1 ? `<div class="mt-3">${legend(c.series)}</div>` : ''}</div>`).join('')}</div>
    <div class="card flush"><div class="card-head"><h2>All monitored assets</h2></div><div class="table-wrap"><table><thead><tr><th>Asset</th><th>Status</th><th>CPU</th><th>Memory</th><th>Disk</th><th>Latency</th><th>Last check</th></tr></thead><tbody>
      ${D.assets.map((x) => `<tr class="click" data-action="select" data-id="${esc(x.id)}"><td><div class="cell-main"><span class="type-ico">${typeIcon(x.type)}</span><div class="fw6">${esc(x.name)}</div></div></td><td>${statusBadge(x.status)}</td><td class="mono ${levelClass(x.cpuUsage)}">${esc(fmtMetric(x.cpuUsage))}</td><td class="mono ${levelClass(x.memoryUsage)}">${esc(fmtMetric(x.memoryUsage))}</td><td class="mono ${levelClass(x.diskUsage)}">${esc(fmtMetric(x.diskUsage))}</td><td class="mono">${x.latencyMs != null ? esc(x.latencyMs) + ' ms' : '-'}</td><td class="sub">${esc(timeAgo(x.lastChecked))}</td></tr>`).join('')}</tbody></table></div></div>${activity}`;
  },

  mount(root) {
    stops.forEach((s) => s()); stops = [];
    for (const c of CHARTS) { const el = root.querySelector(`#${c.id}`); if (el) stops.push(areaChart(el, { data: series, series: c.series, xFormat, ...c.opts })); }
    if (schoolMetrics) for (const [id,data,defs,opts] of [
      ['c-school-activity',schoolMetrics.timeline,[{key:'actions',label:'All audited actions'},{key:'studentActions',label:'Student actions'},{key:'parentActions',label:'Parent actions'},{key:'staffActions',label:'Staff actions'},{key:'registrations',label:'Registration actions'}],{}],
      ['c-school-payments',schoolMetrics.timeline,[{key:'paymentAmount',label:'Confirmed payments'}],{unit:' NGN'}],
      ['c-school-network',schoolMetrics.network,[{key:'network',label:'Network throughput'}],{unit:' KB/s'}],
    ]) { const el=root.querySelector(`#${id}`);if(el)stops.push(areaChart(el,{data,series:defs,xFormat, ...opts})); }
  },

  change(el, e, ctx) { if (el.id === 'mon-select') { selected = el.value; ctx.reload(); } },
  async click(action, el, e, ctx) {
    if (action === 'range') { range = el.dataset.v; ctx.reload(); }
    if (action === 'select') { selected = el.dataset.id; window.scrollTo(0, 0); ctx.reload(); }
    if (action === 'check') await busy(el, async () => { try { await ctx.api.post(`/assets/${selected}/check`); toast('Health check complete'); await ctx.reload(); } catch (x) { toast(errMsg(x), 'err'); } });
  },
  unmount() { stops.forEach((s) => s()); stops = []; },
};

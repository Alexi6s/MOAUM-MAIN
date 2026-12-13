import { esc, icon, badge, statusBadge, bar, fmtPct, fmtMinutes, fmtTime, fmtDateTime, timeAgo, fmtMetric, empty, typeIcon } from '../ui.js';
import { areaChart, legend, ring } from '../charts.js';

let range = '24h';
let overview = [];
let stop = null;
const SERIES = [{ key: 'cpu', label: 'CPU %' }, { key: 'memory', label: 'Memory %' }];

const xFormat = (t, long) => {
  const d = new Date(t);
  return long ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};

export default {
  async load({ D, api }) {
    const [assets, alerts, incidents, ov, bsum, info] = await Promise.all([
      api.get('/assets'), api.get('/alerts?status=OPEN&limit=50'), api.get('/incidents?status=OPEN'),
      api.get(`/monitoring/overview?range=${range}`), api.get('/backups/summary'), api.get('/system/info'),
    ]);
    Object.assign(D, { assets, alerts, incidents, bsum, info }); overview = ov;
  },

  render({ D }) {
    const st = D.status; const assets = D.assets || [];
    if (!st) return empty('Loading telemetry...');
    const level = st.status === 'HEALTHY' ? 'ok' : st.status === 'DEGRADED' ? 'warn' : st.status === 'UNKNOWN' ? 'neutral' : 'crit';
    const color = `var(--${level})`;
    const label = { HEALTHY: 'All monitored systems operational', DEGRADED: 'Degraded: attention needed', CRITICAL: 'Critical: services impacted', UNKNOWN: 'Awaiting verified telemetry' }[st.status] || 'Operational state unavailable';
    const attention = assets.filter((a) => a.status === 'OFFLINE' || a.status === 'DEGRADED' || (D.alerts || []).some((x) => x.assetId === a.id));
    const rpo = D.bsum?.rpo?.assets || [];
    const onlinePct = st.totalAssets ? Math.round((st.onlineAssets / st.totalAssets) * 100) : null;
    return `
    <section class="card hero" aria-label="Overall health">
      <div>
        <span class="badge ${level}"><span class="dot"></span>${esc(label)}</span>
        <h1>University Infrastructure Resilience</h1>
        <p class="muted">Registered assets, observed health probes, real encrypted backup jobs and recorded recovery executions. Unobserved metrics remain unavailable.</p>
      </div>
      <div class="score"><div><div class="tiny muted fw6">HEALTH SCORE</div><div class="num ${level}">${st.healthScore == null ? "N/A" : `${st.healthScore}%`}</div></div>${st.healthScore == null ? "" : ring(st.healthScore, color, 62)}</div>
    </section>

    <section class="grid c4" aria-label="Key indicators">
      <button class="card kpi" data-action="go" data-to="#/assets"><div class="label">Registered assets<span class="tile indigo">${icon('server', 18)}</span></div>
        <div class="value">${st.totalAssets}</div><div class="sub"><span class="ok">${st.onlineAssets} online</span>${st.degradedAssets ? ` - <span class="warn">${st.degradedAssets} degraded</span>` : ''}${st.offlineAssets ? ` - <span class="crit">${st.offlineAssets} offline</span>` : ''}</div>
        <div class="mt-3">${onlinePct == null ? '<span class="tiny muted">No registered assets</span>' : bar(onlinePct, onlinePct >= 90 ? 'ok' : onlinePct >= 70 ? 'warn' : 'crit')}</div></button>
      <button class="card kpi" data-action="go" data-to="#/incidents"><div class="label">Active incidents<span class="tile red">${icon('alert', 18)}</span></div>
        <div class="value">${st.activeIncidentsCount}</div><div class="sub"><span class="${st.activeAlertsCount ? 'crit' : 'ok'}">${st.activeAlertsCount} unacknowledged alerts</span></div>
        <div class="sub">${st.criticalIncidentsCount} critical incident${st.criticalIncidentsCount === 1 ? '' : 's'}</div></button>
      <button class="card kpi" data-action="go" data-to="#/backups"><div class="label">Backup success (30d)<span class="tile cyan">${icon('drive', 18)}</span></div>
        <div class="value">${fmtPct(st.backupSuccessRate)}</div><div class="sub">${D.bsum?.jobsLast30d ?? 0} jobs, ${D.bsum?.failedLast30d ?? 0} failed${st.runningBackups ? `, ${st.runningBackups} running` : ''}</div>
        <div class="sub">${D.bsum?.threeTwoOne?.compliant ? '<span class="ok">3-2-1 rule satisfied</span>' : '<span class="warn">3-2-1 rule not yet satisfied</span>'}</div></button>
      <button class="card kpi" data-action="go" data-to="#/recovery"><div class="label">RPO / RTO compliance<span class="tile amber">${icon('refresh', 18)}</span></div>
        <div class="value">${fmtPct(st.rpoCompliance)}</div><div class="sub">RTO met in drills: ${fmtPct(st.rtoCompliance)}</div>
        <div class="sub">${D.bsum?.rpo ? `${D.bsum.rpo.compliant} of ${D.bsum.rpo.measurable} assets within RPO` : ''}</div></button>
    </section>

    <section class="grid main-side">
      <div class="card">
        <div class="card-head"><div><h2>Campus infrastructure load</h2><p>Average CPU and memory across monitored assets</p></div>
          <div class="seg" role="group" aria-label="Time range">${['1h', '6h', '24h'].map((r) => `<button data-action="range" data-v="${r}" aria-pressed="${r === range}">${r}</button>`).join('')}</div></div>
        <div id="dash-chart" class="chart" role="img" aria-label="CPU and memory trend"></div>
        <div class="mt-3">${legend(SERIES)}</div>
      </div>
      <div class="card stack">
        <div class="card-head"><h2>${icon('alert', 16, 'crit')} Open alerts</h2><a href="#/incidents" class="small">View all</a></div>
        ${(D.alerts || []).length ? (D.alerts || []).slice(0, 4).map((a) => `<div class="item"><div class="top">${badge(a.severity)}<span class="tiny mono muted">${esc(fmtTime(a.timestamp))}</span></div><div class="fw6 small truncate">${esc(a.assetName)}</div><div class="small muted">${esc(a.message)}</div></div>`).join('') : empty('No open alerts', 'No active alert records are present. Check telemetry freshness before concluding that services are healthy.')}
        <a class="btn primary" href="#/recovery">${icon('zap')} Open disaster recovery console</a>
      </div>
    </section>

    <section class="grid c2">
      <div class="card flush"><div class="card-head"><h2>Assets needing attention</h2><span class="muted small">${attention.length} of ${assets.length}</span></div>
        ${attention.length ? `<div class="table-wrap"><table><tbody>${attention.slice(0, 8).map((a) => `<tr class="click" data-action="go" data-to="#/assets/${esc(a.id)}"><td><div class="cell-main"><span class="type-ico">${typeIcon(a.type)}</span><div><div class="fw6">${esc(a.name)}</div><div class="sub">${esc(a.statusDetail || a.department || '')}</div></div></div></td><td>${statusBadge(a.status)}</td><td class="right sub nowrap">${esc(timeAgo(a.statusSince))}</td></tr>`).join('')}</tbody></table></div>` : empty('All assets healthy')}
      </div>
      <div class="card flush"><div class="card-head"><h2>Backup freshness vs RPO</h2><a href="#/backups" class="small">Details</a></div>
        ${rpo.length ? `<div class="table-wrap"><table><thead><tr><th>Asset</th><th>Last backup</th><th>RPO</th><th>Status</th></tr></thead><tbody>${rpo.slice(0, 8).map((r) => `<tr><td class="truncate">${esc(r.assetName)}</td><td class="nowrap">${r.lastSuccess ? esc(timeAgo(r.lastSuccess)) : 'never'}</td><td>${esc(fmtMinutes(r.rpoMinutes))}</td><td>${r.status === 'NA' ? badge('N/A', 'neutral') : badge(r.status === 'PENDING' ? 'PENDING' : r.status)}</td></tr>`).join('')}</tbody></table></div>` : empty('No backup-enabled assets')}
      </div>
    </section>

    ${(D.info?.warnings || []).length ? `<section class="card"><div class="card-head"><h2>${icon('info', 16, 'info')} Operational notices</h2></div><div class="stack">${D.info.warnings.map((w) => `<div class="small muted">${icon('chevron', 12)} ${esc(w)}</div>`).join('')}</div></section>` : ''}`;
  },

  mount(root) {
    stop?.();
    const el = root.querySelector('#dash-chart');
    if (el) stop = areaChart(el, { data: overview, series: SERIES, yMax: 100, unit: '%', xFormat });
  },

  async click(action, el, e, ctx) {
    if (action === 'go') ctx.navigate(el.dataset.to);
    if (action === 'range') { range = el.dataset.v; overview = await ctx.api.get(`/monitoring/overview?range=${range}`); ctx.rerender(); }
  },
  unmount() { stop?.(); },
};

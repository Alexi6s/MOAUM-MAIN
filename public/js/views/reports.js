import { esc, icon, badge, fmtDateTime, fmtPct, fmtMinutes, toast, errMsg, empty } from '../ui.js';
import { can } from '../state.js';

let R = null;
const EXPORTS = [
  ['assets', 'Asset inventory', 'server'], ['incidents', 'Incidents', 'alert'], ['alerts', 'Alerts', 'bell'],
  ['backups', 'Backup jobs', 'drive'], ['recovery', 'Recovery runs', 'refresh'], ['audit', 'Audit trail', 'shieldCheck', 'audit.read'],
];
const kv = (k, v) => `<div><span class="k">${esc(k)}</span><span class="v">${v}</span></div>`;
const yn = (b) => (b ? '<span class="ok">Yes</span>' : '<span class="crit">No</span>');

function doc(r) {
  const a = r.availability; const i = r.incidents; const b = r.backups; const rc = r.recovery; const t = b.threeTwoOne;
  return `<article class="report-doc" id="report-doc">
    <header><h1>${esc(r.universityName)} - Infrastructure Resilience Report</h1>
    <p class="muted small">Generated ${esc(fmtDateTime(r.generatedAt))} by ${esc(r.generatedBy)}</p></header>
    <section><h2>Executive summary</h2><div class="kv">
      ${kv('Overall health score', `${r.status.healthScore == null ? 'N/A' : `${esc(r.status.healthScore)} / 100`} (${esc(r.status.status)})`)}
      ${kv('Average uptime (monitored assets)', esc(fmtPct(a.averageUptimePercent, 3)))}
      ${kv('Open incidents', esc(i.open))}
      ${kv('Backup success rate (30 days)', esc(fmtPct(b.successRate)))}
      ${kv('RPO compliance', esc(fmtPct(b.rpo.percent)))}
      ${kv('Mean time to resolve (30 days)', i.mttrMinutes == null ? 'N/A' : esc(fmtMinutes(i.mttrMinutes)))}
    </div></section>
    <section><h2>Availability by asset</h2><table><thead><tr><th>Asset</th><th>Criticality</th><th>Status</th><th>Uptime</th></tr></thead><tbody>
      ${a.perAsset.length ? a.perAsset.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.criticality)}</td><td>${esc(x.status)}</td><td>${esc(fmtPct(x.uptime, 3))}</td></tr>`).join('') : `<tr><td colspan="4">No monitored assets</td></tr>`}</tbody></table></section>
    <section><h2>Incidents</h2><div class="kv">${kv('Detected in last 30 days', esc(i.last30d))}${kv('Resolved in last 30 days', esc(i.resolvedLast30d))}${kv('Currently open', esc(i.open))}</div>
      ${i.openList.length ? `<table><thead><tr><th>ID</th><th>Title</th><th>Severity</th><th>Status</th><th>Detected</th></tr></thead><tbody>${i.openList.map((x) => `<tr><td class="mono">${esc(x.id)}</td><td>${esc(x.title)}</td><td>${esc(x.severity)}</td><td>${esc(x.status)}</td><td>${esc(fmtDateTime(x.detectedAt))}</td></tr>`).join('')}</tbody></table>` : '<p class="small muted">No open incidents.</p>'}</section>
    <section><h2>Backup &amp; data protection</h2><div class="kv">
      ${kv('Jobs in last 30 days', `${esc(b.jobsLast30d)} (${esc(b.failedLast30d)} failed)`)}
      ${kv('Encryption', esc(b.encryption?.algorithm || 'AES-256-GCM'))}
      ${kv('3-2-1 copies / distinct media', `${esc(t.copies)} / ${esc(t.distinctMedia)}`)}
      ${kv('Off-site copy on separate volume', yn(t.offsiteCopy))}
      ${kv('3-2-1 compliant', yn(t.compliant))}
    </div>${t.hints.map((h) => `<p class="small warn">${esc(h)}</p>`).join('')}</section>
    <section><h2>Disaster recovery readiness</h2><div class="kv">
      ${kv('Recovery runs recorded', esc(rc.runs))}${kv('Drill success rate', esc(fmtPct(rc.drillSuccessRate)))}
      ${kv('RTO compliance', esc(fmtPct(rc.rtoCompliance)))}${kv('Average duration', rc.avgDurationSeconds == null ? 'N/A' : `${esc(rc.avgDurationSeconds)} s`)}
      ${kv('Last run', esc(rc.lastRunAt ? fmtDateTime(rc.lastRunAt) : 'Never'))}</div>
      <table><thead><tr><th>Plan</th><th>Target</th><th>RTO</th><th>Last tested</th><th>Success</th></tr></thead><tbody>
      ${rc.plans.length ? rc.plans.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.target)}</td><td>${esc(p.rto)}</td><td>${esc(p.lastTested ? fmtDateTime(p.lastTested) : 'Never')}</td><td>${esc(p.successRate == null ? 'N/A' : fmtPct(p.successRate))}</td></tr>`).join('') : '<tr><td colspan="5">No plans</td></tr>'}</tbody></table>
      </section>
  </article>`;
}

export default {
  pollMs: 60000,
  async load(ctx) { R = await ctx.api.get('/reports/summary'); },
  render() {
    const exp = EXPORTS.filter((e) => !e[3] || can(e[3]));
    return `<div class="page-head"><div><h1>Reports &amp; compliance</h1><p>Printable resilience report and CSV exports for auditors and management</p></div>
      <div class="actions"><button class="btn primary" data-action="print">${icon('print')} Print / save as PDF</button></div></div>
      <div class="card"><div class="card-head"><h2>Data exports (CSV)</h2></div><div class="actions wrap">${exp.map((e) => `<button class="btn" data-action="csv" data-name="${e[0]}">${icon('download')} ${esc(e[1])}</button>`).join('')}</div></div>
      ${R ? doc(R) : empty('Report unavailable')}`;
  },
  async click(action, el, e, ctx) {
    try {
      if (action === 'print') window.print();
      if (action === 'csv') await ctx.api.download(`/reports/${el.dataset.name}.csv`);
    } catch (x) { toast(errMsg(x), 'err'); }
  },
};

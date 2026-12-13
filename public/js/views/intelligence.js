import { esc, icon, badge, statusBadge, empty, toast, errMsg, busy, formData, fmtDateTime, timeAgo } from '../ui.js';
import { areaChart } from '../charts.js';
import { can } from '../state.js';

let data = null;
let range = '1h';
let chartStops = [];

const xFormat = (t, long = false) => new Date(t).toLocaleString('en-GB', long
  ? { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }
  : { hour: '2-digit', minute: '2-digit' });
const number = (v, digits = 1) => v == null || !Number.isFinite(Number(v)) ? '—' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: digits });
const riskBadge = (risk) => badge(risk || 'UNKNOWN', risk === 'NORMAL' ? 'ok' : risk === 'WARNING' ? 'warn' : ['CRITICAL', 'EMERGENCY'].includes(risk) ? 'crit' : 'neutral');

export default {
  pollMs: 10000,
  async load({ api }) {
    data = await api.get(`/infrastructure/overview?range=${range}`);
  },
  render() {
    if (!data) return `<div class="card">${empty('Infrastructure monitoring unavailable', 'Check your access permissions and server connection.')}</div>`;
    const app = data.application || {};
    const resources = data.resourceSummary || { total: 0, HEALTHY: 0, DEGRADED: 0, OFFLINE: 0, UNKNOWN: 0 };
    const monitored = data.groups?.assets || [];
    const resourceRows = (data.resources || []).length ? data.resources.map((r) => `<tr><td><div class="fw6">${esc(r.name)}</div><div class="tiny muted">${esc(r.type)} · ${esc(r.checkType)}</div></td><td>${statusBadge(r.status)}</td><td class="mono">${number(r.cpuPercent)}%</td><td class="mono">${number(r.memoryPercent)}%</td><td class="mono">${number(r.diskPercent)}%</td><td class="mono">${r.latencyMs == null ? '—' : `${number(r.latencyMs, 0)} ms`}</td><td class="tiny muted">${r.lastChecked ? esc(timeAgo(r.lastChecked)) : 'No sample'}</td></tr>`).join('') : `<tr><td colspan="7">${empty('No infrastructure resources', 'Register websites, APIs, servers, applications or storage assets and enable monitoring.')}</td></tr>`;
    const capacityRows = (data.capacity || []).length ? data.capacity.map((p) => `<tr><td><div class="fw6">${esc(p.resourceName)}</div><div class="tiny muted">${esc(p.metric)}</div></td><td class="mono">${number(p.currentValue)} ${esc(p.unit)}</td><td class="mono">${number(p.testedCapacity)} ${esc(p.unit)}</td><td class="mono">${p.utilizationPercent == null ? '—' : `${number(p.utilizationPercent)}%`}</td><td>${badge(p.classification, p.classification === 'NORMAL' ? 'ok' : p.classification === 'WARNING' ? 'warn' : ['CRITICAL','SATURATION_RISK'].includes(p.classification) ? 'crit' : 'neutral')}</td><td class="mono">${p.secondsToCapacity == null ? '—' : `${number(p.secondsToCapacity, 0)} s`}</td></tr>`).join('') : `<tr><td colspan="6">${empty('No tested capacity profiles configured', 'Add a tested capacity ceiling to calculate utilisation and time-to-capacity forecasts.')}</td></tr>`;
    const events = data.events || [];
    const eventRows = events.length ? events.map((e) => `<tr><td>${badge(e.severity, e.severity === 'WARNING' ? 'warn' : 'crit')}</td><td><div class="fw6">${esc(e.resourceName)}</div><div class="tiny muted">${esc(e.metricLabel || e.metric)}</div></td><td>${esc(e.message)}</td><td class="tiny muted">${esc(timeAgo(e.firstSeenAt))}</td><td>${e.acknowledgedAt ? badge(`ACK · ${e.acknowledgedBy}`, 'ok') : (can('intelligence.acknowledge') ? `<button class="btn sm" data-action="ack" data-id="${esc(e.id)}">Acknowledge</button>` : badge('Unacknowledged', 'warn'))}</td></tr>`).join('') : `<tr><td colspan="5">${empty('No active infrastructure events', 'No capacity or application performance conditions are currently active.')}</td></tr>`;
    const resourceOptions = `<option value="MOAUM_APPLICATION">MOAUM Application</option>${(data.resources || []).map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}`;
    const configure = can('intelligence.configure') ? `<section class="card"><div class="card-head"><div><h2>Tested infrastructure capacity profile</h2><p>Use a ceiling established by a controlled load or capacity test. This configuration does not change infrastructure.</p></div>${icon('sliders')}</div><form id="capacity-form" class="form-grid">
      <div class="field"><label for="cap-resource">Resource</label><select id="cap-resource" name="resourceId">${resourceOptions}</select></div>
      <div class="field"><label for="cap-metric">Metric</label><select id="cap-metric" name="metric"><option value="requestsPerSecond">Application requests / second</option><option value="cpuPercent">CPU utilisation (%)</option><option value="memoryPercent">Memory utilisation (%)</option><option value="diskPercent">Disk utilisation (%)</option></select></div>
      <div class="field"><label for="cap-value">Tested sustainable capacity</label><input id="cap-value" name="testedCapacity" type="number" min="0.000001" step="any" required placeholder="e.g. 850"></div>
      <div class="field"><label for="cap-unit">Unit (optional)</label><input id="cap-unit" name="unit" maxlength="24" placeholder="requests/s, %"></div>
      <div class="field"><label for="cap-warning">Warning threshold (%)</label><input id="cap-warning" name="warningPercent" type="number" min="1" max="98" value="60" required></div>
      <div class="field"><label for="cap-critical">Critical threshold (%)</label><input id="cap-critical" name="criticalPercent" type="number" min="2" max="99" value="75" required></div>
      <div class="field"><label for="cap-saturation">Saturation-risk threshold (%)</label><input id="cap-saturation" name="saturationPercent" type="number" min="3" max="100" value="90" required></div>
      <div class="field" style="align-self:end"><button class="btn primary" type="submit">${icon('save')} Save capacity profile</button></div>
    </form></section>` : '';
    const infrastructureHistory = data.assetHistory || [];
    const chartCard = (id, title, subtitle) => `<section class="card"><div class="card-head"><div><h2>${title}</h2><p>${subtitle}</p></div></div><div id="${id}" class="chart"></div></section>`;
    return `<div class="page-head"><div><h1>Infrastructure Monitoring</h1><p>Application, website, API, compute and storage health with performance and capacity trends.</p></div><div class="actions"><span class="chip"><i class="live-dot"></i> AUTO MONITORING</span><button class="btn" data-action="export">${icon('download')} Export infrastructure report</button><div class="seg" role="group" aria-label="Infrastructure history range">${['1h','6h','24h','7d'].map((r) => `<button data-action="range" data-v="${r}" aria-pressed="${range === r}">${r}</button>`).join('')}</div></div></div>
      <div class="grid c4"><section class="card"><div class="tiny muted fw6">MONITORED RESOURCES</div><div class="mono h-md mt-2">${resources.total ?? monitored.length}</div><div class="tiny muted">Infrastructure assets only</div></section><section class="card"><div class="tiny muted fw6">HEALTHY</div><div class="mono h-md mt-2 ok">${resources.HEALTHY ?? 0}</div><div class="tiny muted">Latest successful check</div></section><section class="card"><div class="tiny muted fw6">DEGRADED / OFFLINE</div><div class="mono h-md mt-2 ${resources.OFFLINE ? 'crit' : resources.DEGRADED ? 'warn' : ''}">${resources.DEGRADED ?? 0} / ${resources.OFFLINE ?? 0}</div><div class="tiny muted">${resources.UNKNOWN ?? 0} unknown</div></section><section class="card"><div class="tiny muted fw6">APPLICATION REQUEST RATE</div><div class="mono h-md mt-2">${number(app.requestsPerSecond, 3)} req/s</div><div class="tiny muted">MOAUM inbound requests, rolling 60 seconds</div></section></div>
      <div class="grid c4"><section class="card"><div class="tiny muted fw6">APPLICATION P95 LATENCY</div><div class="mono h-sm mt-2">${app.p95LatencyMs == null ? '—' : `${number(app.p95LatencyMs, 0)} ms`}</div><div class="tiny muted">Last 60 seconds</div></section><section class="card"><div class="tiny muted fw6">HTTP 5XX ERROR RATE</div><div class="mono h-sm mt-2">${app.errorRatePercent == null ? '—' : `${number(app.errorRatePercent)}%`}</div><div class="tiny muted">Rolling 60-second window</div></section><section class="card"><div class="tiny muted fw6">OVERALL INFRASTRUCTURE RISK</div><div class="mono h-sm mt-2">${riskBadge(data.risk)}</div><div class="tiny muted">${data.activeEvents || 0} active infrastructure events</div></section><section class="card"><div class="tiny muted fw6">MONITORING POLICY</div><div class="mono h-sm mt-2">MONITOR & ALERT</div><div class="tiny muted">Automatic remediation disabled</div></section></div>
      <div class="grid c2">${chartCard('infra-requests', 'Application request rate', 'Measured incoming requests per second')}${chartCard('infra-resources', 'Compute and storage utilisation', 'Measured CPU, memory and disk across registered infrastructure assets')}${chartCard('infra-latency', 'Infrastructure endpoint latency', 'Observed response latency from configured probes')}${chartCard('infra-availability', 'Infrastructure availability', 'Successful availability samples across infrastructure assets')}</div>
      <section class="card flush"><div class="card-head"><div><h2>Infrastructure asset inventory</h2><p>Websites, APIs, servers, applications and storage. Network devices and databases are managed in their dedicated workspaces.</p></div><span class="tiny muted">${monitored.length} assets</span></div><div class="table-wrap"><table><thead><tr><th>Resource</th><th>Health</th><th>CPU</th><th>Memory</th><th>Disk</th><th>Latency</th><th>Last sample</th></tr></thead><tbody>${resourceRows}</tbody></table></div></section>
      <section class="card flush"><div class="card-head"><div><h2>Infrastructure capacity intelligence</h2><p>Utilisation and time-to-capacity forecasts require a tested sustainable capacity profile.</p></div></div><div class="table-wrap"><table><thead><tr><th>Resource</th><th>Current</th><th>Tested capacity</th><th>Utilisation</th><th>State</th><th>Time to capacity</th></tr></thead><tbody>${capacityRows}</tbody></table></div></section>
      ${configure}
      <section class="card flush"><div class="card-head"><div><h2>Active infrastructure events</h2><p>Capacity breaches and application performance conditions. No automatic remediation is performed.</p></div><span class="pill">${events.length}</span></div><div class="table-wrap"><table><thead><tr><th>Severity</th><th>Resource</th><th>Condition</th><th>First detected</th><th>Action</th></tr></thead><tbody>${eventRows}</tbody></table></div></section>
      <section class="card"><div class="card-head"><div><h2>Data quality and instrumentation</h2><p>Only measured values are presented. Unsupported telemetry remains unavailable.</p></div></div><div class="kv"><div><span class="k">Application instrumentation</span><span class="v">${data.capabilities?.applicationInstrumentation ? 'Enabled' : 'Unavailable'}</span></div><div><span class="k">Server instrumentation</span><span class="v">${data.capabilities?.serverInstrumentation ? 'Configured local probe integration' : 'Unavailable'}</span></div><div><span class="k">Automatic remediation</span><span class="v">Disabled by policy</span></div><div><span class="k">Last overview generated</span><span class="v">${esc(fmtDateTime(data.generatedAt))}</span></div></div></section>`;
  },
  mount(root) {
    chartStops.forEach((stop) => stop?.()); chartStops = [];
    const fmt = (t) => xFormat(t);
    const appHistory = data?.history || [];
    const assetHistory = data?.assetHistory || [];
    const chart = (id, rows, series, unit, decimals = 1) => { const el = root.querySelector(`#${id}`); if (el) chartStops.push(areaChart(el, { data: rows, series, xFormat: fmt, unit, decimals })); };
    chart('infra-requests', appHistory, [{ key: 'requestsPerSecond', label: 'Requests / second' }], ' req/s', 3);
    chart('infra-resources', assetHistory, [{ key: 'cpu', label: 'CPU' }, { key: 'memory', label: 'Memory' }, { key: 'disk', label: 'Disk' }], '%');
    chart('infra-latency', assetHistory, [{ key: 'latency', label: 'Latency' }], ' ms', 0);
    chart('infra-availability', assetHistory, [{ key: 'availability', label: 'Availability' }], '%', 2);
  },
  async submit(form, e, ctx) {
    if (form.id !== 'capacity-form') return;
    await busy(form.querySelector('button[type="submit"]'), async () => {
      try {
        const body = formData(form);
        for (const key of ['testedCapacity','warningPercent','criticalPercent','saturationPercent']) body[key] = Number(body[key]);
        await ctx.api.post('/intelligence/capacity-profiles', body);
        toast('Infrastructure capacity profile saved. No infrastructure action was taken.');
        await ctx.reload();
      } catch (err) { toast(errMsg(err), 'err'); }
    });
  },
  async click(action, el, e, ctx) {
    if (action === 'range') { range = el.dataset.v; await ctx.reload(); }
    if (action === 'export') { try { await ctx.api.download('/infrastructure/report.csv'); } catch (err) { toast(errMsg(err), 'err'); } }
    if (action === 'ack') {
      await busy(el, async () => {
        try { await ctx.api.post(`/intelligence/events/${encodeURIComponent(el.dataset.id)}/acknowledge`); toast('Event acknowledged'); await ctx.reload(); }
        catch (err) { toast(errMsg(err), 'err'); }
      });
    }
  },
  unmount() { chartStops.forEach((stop) => stop?.()); chartStops = []; },
};

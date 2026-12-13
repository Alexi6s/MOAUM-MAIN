import { esc, icon, badge, fmtBytes, timeAgo, statusBadge, empty, toast } from '../ui.js';
import { areaChart, legend } from '../charts.js';

let overview = null;
let interfaces = [];
let devices = { assets: [] };
let history = [];
let range = '1h';
let chartStops = [];

const n = (value, digits = 1) => value == null || !Number.isFinite(Number(value)) ? '—' : Number(value).toFixed(digits);
const timeLabel = (timestamp, long = false) => new Date(timestamp).toLocaleString('en-GB', long
  ? { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }
  : { hour: '2-digit', minute: '2-digit' });
const rate = (value) => value == null || !Number.isFinite(Number(value)) ? '—' : `${fmtBytes(Number(value))}/s`;

function aggregateRows(rows) {
  return rows.map((sample) => {
    const rates = Object.values(sample.rates || {});
    return {
      t: Date.parse(sample.timestamp),
      rx: rates.reduce((sum, row) => sum + Number(row.rxBytesPerSec || 0), 0) / 1024,
      tx: rates.reduce((sum, row) => sum + Number(row.txBytesPerSec || 0), 0) / 1024,
      rxPackets: rates.reduce((sum, row) => sum + Number(row.rxPacketsPerSec || 0), 0),
      txPackets: rates.reduce((sum, row) => sum + Number(row.txPacketsPerSec || 0), 0),
      errors: Object.values(sample.interfaces || {}).reduce((sum, row) => sum + Number(row.rxErrors || 0) + Number(row.txErrors || 0), 0),
      drops: Object.values(sample.interfaces || {}).reduce((sum, row) => sum + Number(row.rxDrops || 0) + Number(row.txDrops || 0), 0),
    };
  }).filter((row) => Number.isFinite(row.t));
}

export default {
  pollMs: 5000,
  async load({ api }) {
    const [o, i, a, h] = await Promise.all([
      api.get(`/network/overview?range=${range}`),
      api.get('/network/interfaces'),
      api.get(`/network/assets?range=${range}`),
      api.get(`/network/history?range=${range}`),
    ]);
    overview = o; interfaces = i; devices = a; history = h;
  },
  render() {
    const latest = overview?.latest || {};
    const rates = latest.rates || {};
    const totals = Object.values(rates).reduce((acc, row) => {
      acc.rx += Number(row.rxBytesPerSec || 0); acc.tx += Number(row.txBytesPerSec || 0);
      acc.rxPackets += Number(row.rxPacketsPerSec || 0); acc.txPackets += Number(row.txPacketsPerSec || 0);
      return acc;
    }, { rx: 0, tx: 0, rxPackets: 0, txPackets: 0 });
    const assets = devices?.assets || [];
    const online = assets.filter((asset) => asset.status === 'ONLINE').length;
    const degraded = assets.filter((asset) => asset.status === 'DEGRADED').length;
    const offline = assets.filter((asset) => asset.status === 'OFFLINE').length;
    const unknown = assets.filter((asset) => !['ONLINE','DEGRADED','OFFLINE'].includes(asset.status)).length;
    const interfaceRows = interfaces.map((item) => {
      const counter = item.counters || {};
      const current = rates[item.name] || {};
      return `<tr><td><div class="fw6">${esc(item.name)}</div><div class="tiny muted">${esc(item.family?.join(', ') || '—')}</div></td><td class="mono small">${(item.addresses || []).map(esc).join('<br>') || '—'}</td><td class="mono">${item.counters ? esc(fmtBytes(counter.rxBytes)) : '—'}</td><td class="mono">${item.counters ? esc(fmtBytes(counter.txBytes)) : '—'}</td><td class="mono">${rate(current.rxBytesPerSec)}</td><td class="mono">${rate(current.txBytesPerSec)}</td><td>${item.countersAvailable ? badge('AVAILABLE', 'ok') : badge('UNKNOWN', 'neutral')}</td></tr>`;
    }).join('');
    const deviceRows = assets.map((asset) => `<tr><td><div class="fw6">${esc(asset.name)}</div><div class="tiny muted">${esc(asset.type)} · ${esc(asset.hostname || asset.ipAddress || 'No endpoint configured')}</div></td><td>${statusBadge(asset.status)}</td><td class="mono">${asset.latencyMs == null ? '—' : `${n(asset.latencyMs, 0)} ms`}</td><td class="tiny muted">${asset.lastChecked ? esc(timeAgo(asset.lastChecked)) : 'No sample'}</td><td class="tiny muted">${esc(asset.telemetrySource || 'NONE')}${asset.telemetrySource === 'SIMULATED' ? ' · SIMULATED' : ''}</td></tr>`).join('');
    return `<div class="page-head"><div><h1>Network Intelligence</h1><p>Network interfaces, traffic flow, routers, firewalls, throughput, packet rates and network endpoint availability.</p></div><div class="actions"><span class="chip"><i class="live-dot"></i> NETWORK TELEMETRY</span><button class="btn" data-action="export-report">${icon('chart-no-axes-combined')} Export charts & report</button><button class="btn" data-action="export-csv">${icon('download')} Export CSV</button><div class="seg" role="group" aria-label="Network history range">${['1h','6h','24h'].map((item) => `<button data-action="range" data-v="${item}" aria-pressed="${range === item}">${item}</button>`).join('')}</div></div></div>
      <div class="grid c4"><section class="card"><div class="tiny muted fw6">NETWORK DEVICES</div><div class="mono h-md mt-2">${assets.length}</div><div class="tiny muted">Registered routers and firewalls</div></section><section class="card"><div class="tiny muted fw6">ONLINE</div><div class="mono h-md mt-2 ok">${online}</div><div class="tiny muted">Latest successful reachability check</div></section><section class="card"><div class="tiny muted fw6">DEGRADED / OFFLINE</div><div class="mono h-md mt-2 ${offline ? 'crit' : degraded ? 'warn' : ''}">${degraded} / ${offline}</div><div class="tiny muted">${unknown} unknown</div></section><section class="card"><div class="tiny muted fw6">INTERFACES</div><div class="mono h-md mt-2">${interfaces.length}</div><div class="tiny muted">Detected on the MOAUM host</div></section></div>
      <div class="grid c4"><section class="card"><div class="tiny muted fw6">HOST RECEIVE RATE</div><div class="mono h-sm mt-2">${rate(totals.rx)}</div><div class="tiny muted">Aggregate RX across interfaces</div></section><section class="card"><div class="tiny muted fw6">HOST TRANSMIT RATE</div><div class="mono h-sm mt-2">${rate(totals.tx)}</div><div class="tiny muted">Aggregate TX across interfaces</div></section><section class="card"><div class="tiny muted fw6">PACKET RECEIVE RATE</div><div class="mono h-sm mt-2">${n(totals.rxPackets, 0)} p/s</div><div class="tiny muted">Aggregate receive packets</div></section><section class="card"><div class="tiny muted fw6">PACKET TRANSMIT RATE</div><div class="mono h-sm mt-2">${n(totals.txPackets, 0)} p/s</div><div class="tiny muted">Aggregate transmit packets</div></section></div>
      <div class="grid c2"><section class="card"><div class="card-head"><div><h2>Network throughput</h2><p>Measured host interface receive and transmit rates</p></div></div><div id="network-throughput" class="chart"></div><div class="mt-2">${legend([{label:'Receive'},{label:'Transmit'}])}</div></section><section class="card"><div class="card-head"><div><h2>Packet rate</h2><p>Measured receive and transmit packets per second</p></div></div><div id="network-packets" class="chart"></div></section><section class="card"><div class="card-head"><div><h2>Interface errors and drops</h2><p>Cumulative operating-system counters; increases indicate new errors or drops</p></div></div><div id="network-errors" class="chart"></div></section><section class="card"><div class="card-head"><div><h2>Network sampling status</h2><p>Counter source and most recent collection time</p></div></div><div class="kv"><div><span class="k">Counter source</span><span class="v">${esc(latest.source || 'UNAVAILABLE')}</span></div><div><span class="k">Latest sample</span><span class="v">${latest.timestamp ? esc(timeLabel(Date.parse(latest.timestamp), true)) : 'No sample'}</span></div><div><span class="k">History samples</span><span class="v">${history.length}</span></div></div></section></div>
      <section class="card flush"><div class="card-head"><div><h2>Host network interfaces</h2><p>Operating-system interface counters and measured traffic rates</p></div><span class="chip">${esc(latest.source || 'COUNTERS UNAVAILABLE')}</span></div><div class="table-wrap"><table><thead><tr><th>Interface</th><th>Addresses</th><th>Received total</th><th>Sent total</th><th>Receive rate</th><th>Transmit rate</th><th>Counter status</th></tr></thead><tbody>${interfaceRows || `<tr><td colspan="7">${empty('No host interfaces detected')}</td></tr>`}</tbody></table></div></section>
      <section class="card flush"><div class="card-head"><div><h2>Router and firewall inventory</h2><p>Only registered network devices are shown here. Reachability and latency use each asset's configured probe.</p></div><span class="tiny muted">${assets.length} devices</span></div><div class="table-wrap"><table><thead><tr><th>Device</th><th>Health</th><th>Latency</th><th>Last check</th><th>Probe source</th></tr></thead><tbody>${deviceRows || `<tr><td colspan="5">${empty('No network devices registered', 'Add a router or firewall in Infrastructure Assets to monitor it here.')}</td></tr>`}</tbody></table></div></section>
      <p class="tiny muted">Host counters are collected from the operating system. Router/firewall availability is based on configured reachability probes. SNMPv3 and flow collectors are not reported as active unless separately implemented and configured.</p>`;
  },
  mount(root) {
    chartStops.forEach((stop) => stop?.()); chartStops = [];
    const rows = aggregateRows(history);
    const xFormat = (t) => timeLabel(t);
    const draw = (id, series, unit, decimals = 1) => { const el = root.querySelector(`#${id}`); if (el) chartStops.push(areaChart(el, { data: rows, series, xFormat, unit, decimals })); };
    draw('network-throughput', [{ key: 'rx', label: 'Receive' }, { key: 'tx', label: 'Transmit' }], ' KiB/s', 1);
    draw('network-packets', [{ key: 'rxPackets', label: 'Receive packets' }, { key: 'txPackets', label: 'Transmit packets' }], ' packets/s', 0);
    draw('network-errors', [{ key: 'errors', label: 'Errors' }, { key: 'drops', label: 'Drops' }], '', 0);
  },
  async click(action, el, e, ctx) {
    if (action === 'range') { range = el.dataset.v; await ctx.reload(); }
    if (action === 'export-report') { try { await ctx.api.download(`/network/report.html?range=${range}`, 'moaum-network-monitoring.html'); } catch (err) { toast(err.message, 'err'); } }
    if (action === 'export-csv') { try { await ctx.api.download(`/network/report.csv?range=${range}`, 'moaum-network-telemetry.csv'); } catch (err) { toast(err.message, 'err'); } }
  },
  unmount() { chartStops.forEach((stop) => stop?.()); chartStops = []; },
};

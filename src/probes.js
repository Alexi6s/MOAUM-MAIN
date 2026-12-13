// Real health probes: HTTP, TCP and local-host metrics.
import os from 'node:os';
import fs from 'node:fs';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

export function resolveAssetHost(asset = {}) {
  for (const candidate of [asset.ipAddress, asset.hostname]) {
    const value = String(candidate || '').trim();
    if (!value || value.length > 253 || /[\s\/\\]/.test(value)) continue;
    if (net.isIP(value)) return value;
    if (/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(value) && !value.includes('..')) return value;
  }
  return null;
}

export async function probeHost(host, timeoutMs = 1800) {
  const safeHost = resolveAssetHost({ ipAddress: host });
  if (!safeHost) return { status: 'UNKNOWN', latencyMs: null, detail: 'No valid IP address or hostname configured' };
  const started = nowMs();
  const args = process.platform === 'win32' ? ['-n', '1', '-w', String(timeoutMs), safeHost] : ['-c', '1', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), safeHost];
  try { await execFileAsync('ping', args, { timeout: timeoutMs + 500, windowsHide: true, maxBuffer: 64 * 1024 }); return { status: 'ONLINE', latencyMs: Math.round(nowMs() - started), detail: `ICMP reachability confirmed for ${safeHost}` }; }
  catch (error) { const unavailable = error.code === 'ENOENT'; return { status: unavailable ? 'UNKNOWN' : 'OFFLINE', latencyMs: null, detail: unavailable ? 'Ping utility unavailable on this host' : `No ICMP response from ${safeHost}` }; }
}


const nowMs = () => performance.now();

export async function probeHttp(url, timeoutMs = 5000) {
  const t0 = nowMs();
  try {
    const res = await fetch(url, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      headers: { 'user-agent': 'CampusResilience-Monitor/2.0' },
    });
    const latencyMs = Math.round(nowMs() - t0);
    try { await res.body?.cancel(); } catch { /* ignore */ }
    const s = res.status;
    return { status: s < 400 ? 'ONLINE' : s < 500 ? 'DEGRADED' : 'OFFLINE', latencyMs, detail: `HTTP ${s}` };
  } catch (err) {
    const detail = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? `Timeout after ${timeoutMs} ms` : (err?.cause?.code || err?.code || err?.message || 'request failed');
    return { status: 'OFFLINE', latencyMs: null, detail: String(detail) };
  }
}

export function parseHostPort(target) {
  const m = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(String(target || '').trim());
  if (!m) return null;
  const port = Number(m[2]);
  return port >= 1 && port <= 65535 ? { host: m[1], port } : null;
}

export function probeTcp(target, timeoutMs = 4000) {
  const hp = parseHostPort(target);
  if (!hp) return Promise.resolve({ status: 'OFFLINE', latencyMs: null, detail: 'Invalid host:port target' });
  return new Promise((resolve) => {
    const t0 = nowMs();
    const sock = net.createConnection({ host: hp.host, port: hp.port });
    sock.setTimeout(timeoutMs);
    let done = false;
    const fin = (r) => { if (done) return; done = true; sock.destroy(); resolve(r); };
    sock.once('connect', () => fin({ status: 'ONLINE', latencyMs: Math.round(nowMs() - t0), detail: `TCP ${hp.host}:${hp.port} open` }));
    sock.once('timeout', () => fin({ status: 'OFFLINE', latencyMs: null, detail: `Timeout after ${timeoutMs} ms` }));
    sock.once('error', (e) => fin({ status: 'OFFLINE', latencyMs: null, detail: e.code || e.message }));
  });
}

function memPercent() {
  try {
    const t = fs.readFileSync('/proc/meminfo', 'utf8');
    const total = Number(/MemTotal:\s+(\d+)/.exec(t)?.[1]);
    const avail = Number(/MemAvailable:\s+(\d+)/.exec(t)?.[1]);
    if (total && avail) return (1 - avail / total) * 100;
  } catch { /* not linux */ }
  return (1 - os.freemem() / os.totalmem()) * 100;
}

function netBytes() {
  try {
    let total = 0;
    for (const line of fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
      const [iface, rest] = line.split(':');
      if (!rest || iface.trim() === 'lo') continue;
      const f = rest.trim().split(/\s+/).map(Number);
      total += (f[0] || 0) + (f[8] || 0);
    }
    return total;
  } catch { return null; }
}

/** Samples real CPU / memory / disk / network of the machine running this server. */
export class LocalProbe {
  constructor(diskPath) { this.diskPath = diskPath; this.prevCpu = null; this.prevNet = null; }

  async sample() {
    const cpus = os.cpus();
    let idle = 0; let total = 0;
    for (const c of cpus) { for (const t of Object.values(c.times)) total += t; idle += c.times.idle; }
    let cpu;
    if (this.prevCpu && total > this.prevCpu.total) cpu = (1 - (idle - this.prevCpu.idle) / (total - this.prevCpu.total)) * 100;
    else cpu = Math.min(100, (os.loadavg()[0] / Math.max(1, cpus.length)) * 100);
    this.prevCpu = { idle, total };

    let disk = null;
    try {
      const s = await fs.promises.statfs(this.diskPath);
      if (s.blocks > 0) disk = (1 - s.bavail / s.blocks) * 100;
    } catch { /* ignore */ }

    let netKBs = null;
    const nb = netBytes();
    const now = Date.now();
    if (nb != null) {
      if (this.prevNet && now > this.prevNet.t) netKBs = Math.max(0, (nb - this.prevNet.b) / 1024 / ((now - this.prevNet.t) / 1000));
      this.prevNet = { b: nb, t: now };
    }
    const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
    return { cpu: r1(Math.max(0, Math.min(100, cpu))), mem: r1(memPercent()), disk: r1(disk), net: r1(netKBs ?? 0), latency: 1 };
  }
}

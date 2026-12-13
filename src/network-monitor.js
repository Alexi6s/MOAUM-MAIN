import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

export function parseLinuxNetDev(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/).slice(2)) {
    const m = line.trim().match(/^([^:]+):\s*(.*)$/); if (!m) continue;
    const n = m[2].trim().split(/\s+/).map(Number); if (n.length < 16 || n.some((v) => !Number.isFinite(v))) continue;
    out[m[1].trim()] = { rxBytes:n[0], rxPackets:n[1], rxErrors:n[2], rxDrops:n[3], txBytes:n[8], txPackets:n[9], txErrors:n[10], txDrops:n[11] };
  }
  return out;
}
export function calculateRates(current, previous, elapsedMs) {
  const seconds = Math.max(0.001, elapsedMs / 1000); const delta = (a,b) => Number(a || 0) < Number(b || 0) ? 0 : Number(a || 0) - Number(b || 0);
  return { rxBytesPerSec: delta(current.rxBytes, previous.rxBytes)/seconds, txBytesPerSec: delta(current.txBytes, previous.txBytes)/seconds, rxPacketsPerSec: delta(current.rxPackets, previous.rxPackets)/seconds, txPacketsPerSec: delta(current.txPackets, previous.txPackets)/seconds };
}
export function createNetworkMonitor({ config }) {
  const historyFile = path.join(config.dataDir, 'network-metrics.json');
  let history = []; let previous = {}; let lastAt = 0; let latest = null; let timer = null; let sampling = false;
  const maxHistory = 17280;
  async function counters() {
    if (process.platform === 'linux') { try { return parseLinuxNetDev(await fsp.readFile('/proc/net/dev','utf8')); } catch {} }
    if (process.platform === 'win32') {
      try {
        const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile','-NonInteractive','-Command','Get-NetAdapterStatistics | Select-Object Name,ReceivedBytes,SentBytes,ReceivedUnicastPackets,SentUnicastPackets,ReceivedDiscardedPackets,OutboundDiscardedPackets | ConvertTo-Json -Compress'], { timeout: 5000, windowsHide: true, maxBuffer: 1024*1024 });
        const rows = JSON.parse(stdout || '[]'); return (Array.isArray(rows) ? rows : [rows]).reduce((o,r)=>{ o[r.Name]={rxBytes:Number(r.ReceivedBytes),txBytes:Number(r.SentBytes),rxPackets:Number(r.ReceivedUnicastPackets),txPackets:Number(r.SentUnicastPackets),rxDrops:Number(r.ReceivedDiscardedPackets),txDrops:Number(r.OutboundDiscardedPackets)}; return o; },{});
      } catch {}
    }
    return {};
  }
  async function interfaces() {
    const stats = latest?.interfaces || await counters();
    return Object.entries(os.networkInterfaces()).map(([name,addrs])=>({ name, addresses:(addrs||[]).filter(a=>!a.internal).map(a=>a.address), family:[...new Set((addrs||[]).map(a=>a.family))], countersAvailable:Object.hasOwn(stats,name), counters:stats[name]||null }));
  }
  async function sample() {
    if (sampling) return latest; sampling = true;
    try {
      const now=Date.now(), curr=await counters(), rates={};
      for (const [name,v] of Object.entries(curr)) if (previous[name] && lastAt) rates[name]=calculateRates(v,previous[name],now-lastAt);
      previous=curr; lastAt=now;
      latest={ timestamp:new Date(now).toISOString(), interfaces:curr, rates, source:Object.keys(curr).length?'OS interface counters':'UNAVAILABLE' };
      history.push(latest); if(history.length>maxHistory) history.splice(0,history.length-maxHistory);
      return latest;
    } finally { sampling = false; }
  }
  async function persist(){ try{await fsp.mkdir(config.dataDir,{recursive:true}); const tmp=historyFile+'.tmp'; await fsp.writeFile(tmp,JSON.stringify(history),'utf8'); await fsp.rename(tmp,historyFile);}catch{} }
  async function init(){try{const a=JSON.parse(await fsp.readFile(historyFile,'utf8'));if(Array.isArray(a))history=a.slice(-maxHistory);}catch{} await sample();}
  function start(){if(timer)return; timer=setInterval(async()=>{await sample();await persist();},config.networkSampleIntervalMs||5000);timer.unref?.();}
  async function stop(){if(timer)clearInterval(timer);timer=null;await persist();}
  function historyRange(rangeMin = 60) { const cutoff = Date.now() - Math.max(1, Number(rangeMin) || 60) * 60000; return history.filter((sample) => Date.parse(sample.timestamp) >= cutoff).map(({ timestamp, interfaces, rates, source }) => ({ timestamp, interfaces, rates, source })); }
  function overview(rangeMin = 60) { return { latest, history: historyRange(rangeMin) }; }
  return {init,start,stop,sample,interfaces,overview,history:historyRange,snapshot:()=>({latest:latest ? structuredClone(latest) : null,history:structuredClone(history),retentionSamples:maxHistory})};
}

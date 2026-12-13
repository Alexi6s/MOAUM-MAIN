export function buildOpsCopilot({ networkOverview, storageOverview, peerStatus, assets = [] }) {
  const n=networkOverview||{}; const latest=n.latest||{}; const rates=Object.values(latest.rates||{});
  const rx=rates.reduce((s,x)=>s+x.rxBytesPerSec,0), tx=rates.reduce((s,x)=>s+x.txBytesPerSec,0);
  const storage=storageOverview||{}; const physical=storage.physical||{};
  const agents=[
    ['Network Analyst','Read-only interface telemetry and traffic trends',latest.source==='UNAVAILABLE'?'WAITING':'ACTIVE'],
    ['Storage Advisor','Measured physical filesystem utilization and available capacity',physical.totalBytes?'ACTIVE':'WAITING'],
    ['Capacity Forecaster','Trend-based estimates when sufficient history exists',n.history?.length>12?'ACTIVE':'COLLECTING'],
    ['Security Observer','Capture capability and connection posture',peerStatus?.status==='CONNECTED'?'ACTIVE':'OBSERVING'],
    ['Incident Triage','Existing asset and incident status correlation', 'ACTIVE'],
    ['Recovery Advisor','Backup and recovery readiness context','ACTIVE'],
    ['Performance Analyst','Host interface throughput and resource counters',latest.source==='UNAVAILABLE'?'WAITING':'ACTIVE'],
    ['Operations Supervisor','Aggregates read-only findings; no remediation authority','ACTIVE'],
  ].map(([name,scope,status])=>({name,scope,status,permissions:['READ_ONLY']}));
  const insights=[];
  if(latest.source==='UNAVAILABLE')insights.push({severity:'WARNING',title:'Network counters unavailable',detail:'The host did not expose interface counters. Verify OS permissions and supported telemetry source.'});
  if(peerStatus?.status!=='CONNECTED')insights.push({severity:'INFO',title:'Site B is not verified',detail:'No authenticated Site B identity handshake is currently confirmed. Storage and replication values remain unknown.'});
  if(physical.state==='WARNING'||physical.state==='CRITICAL')insights.push({severity:physical.state,title:'Local storage utilization threshold reached',detail:`Measured utilization is ${physical.utilizationPercent}%.`});
  if(!insights.length)insights.push({severity:'INFO',title:'No rule-based exception detected',detail:`Observed interface throughput: RX ${(rx/1024).toFixed(1)} KiB/s, TX ${(tx/1024).toFixed(1)} KiB/s. This is operational telemetry, not a predictive guarantee.`});
  return {mode:'DETERMINISTIC_RULES',modelConnected:false,autonomy:'READ_ONLY',agents,insights,generatedAt:new Date().toISOString(),notice:'Local rules-based operations assistance. No external model calls and no automatic infrastructure changes.'};
}

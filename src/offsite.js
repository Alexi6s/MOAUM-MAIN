import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const loopback = (host) => ['localhost','127.0.0.1','::1','[::1]'].includes(host.toLowerCase());
export function validatePeerUrl(value) {
  let u; try { u = new URL(String(value)); } catch { throw new Error('Enter a valid Site B base URL'); }
  if (!['http:','https:'].includes(u.protocol) || u.username || u.password || u.hash || u.search) throw new Error('Peer URL must be a clean HTTP(S) base URL');
  if (u.protocol !== 'https:' && !loopback(u.hostname)) throw new Error('HTTPS is mandatory for non-loopback peer connections');
  return u;
}
export const maskSecret = (s='') => s ? `••••••••${String(s).slice(-4)}` : 'NOT CONFIGURED';
export function createOffsiteService({config, store, monitoringSnapshotProvider = null}) {
  const file=path.join(config.dataDir,'offsite-peer.enc'); let saved=null; let key=null; let last=null; let scheduler=null; let running=null;
  async function init(){try{key=await fs.readFile(path.join(config.dataDir,'.offsite-key'));saved=JSON.parse(await fs.readFile(file,'utf8'));}catch{saved=null;} }
  async function ensureKey(){if(key)return;await fs.mkdir(config.dataDir,{recursive:true});key=crypto.randomBytes(32);await fs.writeFile(path.join(config.dataDir,'.offsite-key'),key,{mode:0o600,flag:'wx'}).catch(async e=>{if(e.code!=='EEXIST')throw e;key=await fs.readFile(path.join(config.dataDir,'.offsite-key'));});}
  function encrypt(text){const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);const body=Buffer.concat([c.update(text,'utf8'),c.final()]);return{iv:iv.toString('base64'),tag:c.getAuthTag().toString('base64'),body:body.toString('base64')};}
  function decrypt(x){const d=crypto.createDecipheriv('aes-256-gcm',key,Buffer.from(x.iv,'base64'));d.setAuthTag(Buffer.from(x.tag,'base64'));return Buffer.concat([d.update(Buffer.from(x.body,'base64')),d.final()]).toString('utf8');}
  async function probe({baseUrl,siteId,token}){const u=validatePeerUrl(baseUrl);if(!siteId||String(siteId).length>80||!token||String(token).length>512)throw new Error('Site ID and peer credential are required');const headers={authorization:`Bearer ${token}`,'accept':'application/json'};const controller=new AbortController();const t=setTimeout(()=>controller.abort(),7000);try{const res=await fetch(new URL('/api/v1/peer/identity',u),{headers,signal:controller.signal,redirect:'error'});if(!res.ok)throw new Error(`Peer identity endpoint returned HTTP ${res.status}`);const identity=await res.json();if(identity.siteId!==siteId||identity.role!=='OFFSITE'||identity.apiVersion!=='v1')throw new Error('Peer identity or API contract does not match the expected Site B identity');return{identity,baseUrl:u.origin};}finally{clearTimeout(t);}}
  async function test(input){const start=Date.now();const r=await probe(input);last={status:'CONNECTED',verifiedAt:new Date().toISOString(),latencyMs:Date.now()-start,siteId:r.identity.siteId,baseUrl:r.baseUrl,capabilities:r.identity.capabilities||[]};return publicStatus();}
  async function save(input){const r=await test(input);await ensureKey();const encrypted=encrypt(JSON.stringify({baseUrl:validatePeerUrl(input.baseUrl).origin,siteId:input.siteId,token:input.token}));await fs.writeFile(file,JSON.stringify(encrypted),{mode:0o600});saved={...encrypted,siteId:input.siteId,baseUrl:validatePeerUrl(input.baseUrl).origin};return publicStatus();}
  function publicStatus(){return saved||last?{status:last?.status||'CONFIGURED_NOT_VERIFIED',siteId:saved?.siteId||last?.siteId,baseUrl:saved?.baseUrl||last?.baseUrl,credential:saved?'STORED (masked)':'NOT CONFIGURED',lastVerifiedAt:last?.verifiedAt||null,latencyMs:last?.latencyMs??null,capabilities:last?.capabilities||[],message:last?'Peer identity verified':'Connection is configured but has not been verified in this process'}:{status:'NOT_CONNECTED',siteId:null,baseUrl:null,credential:'NOT CONFIGURED',lastVerifiedAt:null,latencyMs:null,capabilities:[],message:'No Site B peer configured'};}
  async function disconnect(){saved=null;last=null;await fs.rm(file,{force:true});}
  async function storageSnapshot(){if(!saved||!key)return null;try{const p=JSON.parse(decrypt(saved));const u=validatePeerUrl(p.baseUrl);const r=await fetch(new URL('/api/v1/peer/storage',u),{headers:{authorization:`Bearer ${p.token}`},signal:AbortSignal.timeout(5000),redirect:'error'});if(!r.ok)return null;const raw=await r.json();const safe=(v)=>Number.isSafeInteger(v)&&v>=0?v:null;const physical=raw?.physical&&typeof raw.physical==='object'?{totalBytes:safe(raw.physical.totalBytes),usedBytes:safe(raw.physical.usedBytes),availableBytes:safe(raw.physical.availableBytes),source:'Site B authenticated peer report'}:null;const lastSyncAt=typeof raw?.lastSyncAt==='string'&&!Number.isNaN(Date.parse(raw.lastSyncAt))?new Date(raw.lastSyncAt).toISOString():null;const payload={physical,usedBytes:safe(raw?.usedBytes),storagePoolHealth:['HEALTHY','DEGRADED','CRITICAL','UNKNOWN'].includes(raw?.storagePoolHealth)?raw.storagePoolHealth:'UNKNOWN',lastSyncAt,queueDepth:safe(raw?.queueDepth),recoveryPoints:safe(raw?.recoveryPoints)};last={...(last||{}),status:'CONNECTED',verifiedAt:new Date().toISOString(),siteId:saved.siteId,baseUrl:saved.baseUrl};return{...payload,authenticated:true};}catch{last={...(last||{}),status:'UNREACHABLE',siteId:saved.siteId,baseUrl:saved.baseUrl};return null;}}
  async function replicateNow(){
    if(running)return running;
    if(!saved||!key)throw new Error('Site B is not configured. Save and verify the Site B peer connection first.');
    running=(async()=>{
      const peer=JSON.parse(decrypt(saved));const base=validatePeerUrl(peer.baseUrl);const snapshotAt=new Date().toISOString();
      const payload={siteId:'MOAUM-SITE-A',schemaVersion:1,snapshotAt,version:config.version,data:JSON.parse(store.snapshot())};
      if (monitoringSnapshotProvider) {
        const monitoring = await monitoringSnapshotProvider();
        if (!monitoring || monitoring.format !== 'MOAUM-MONITORING-SNAPSHOT-1') throw new Error('Monitoring snapshot provider returned an unsupported or incomplete monitoring contract; replication was stopped to avoid silently omitting telemetry.');
        payload.__moaumMonitoring = monitoring;
      }
      const compressed=zlib.gzipSync(Buffer.from(JSON.stringify(payload)),{level:zlib.constants.Z_BEST_COMPRESSION});
      if(compressed.length>512*1024*1024)throw new Error('Compressed snapshot exceeds Site B transfer limit (512 MiB). Increase the configured transfer limit before attempting this recovery point.');
      const chunkSize=1024*1024;const chunks=[];
      for(let i=0;i<compressed.length;i+=chunkSize){const part=compressed.subarray(i,Math.min(i+chunkSize,compressed.length));chunks.push({id:crypto.createHash('sha256').update(part).digest('hex'),bytes:part.length,part});}
      const headers={authorization:`Bearer ${peer.token}`,'content-type':'application/json','x-moaum-source-site':'MOAUM-SITE-A'};
      const manifest={sourceSiteId:'MOAUM-SITE-A',snapshotAt,totalBytes:compressed.length,sha256:crypto.createHash('sha256').update(compressed).digest('hex'),chunks:chunks.map(({id,bytes})=>({id,bytes}))};
      const signature=crypto.createHmac('sha256',peer.token).update(JSON.stringify(manifest)).digest('hex');
      const init=await fetch(new URL('/api/v1/peer/snapshots/init',base),{method:'POST',headers,body:JSON.stringify({...manifest,signature}),signal:AbortSignal.timeout(30000),redirect:'error'});
      if(!init.ok)throw new Error(`Site B transfer initialization failed (HTTP ${init.status})`);const session=await init.json();
      for(const chunkId of session.missingChunks||[]){const c=chunks.find(x=>x.id===chunkId);if(!c)throw new Error('Site B requested an unknown chunk');const r=await fetch(new URL(`/api/v1/peer/snapshots/${encodeURIComponent(session.transferId)}/chunks/${chunkId}`,base),{method:'PUT',headers:{authorization:`Bearer ${peer.token}`,'content-type':'application/octet-stream'},body:c.part,signal:AbortSignal.timeout(120000),redirect:'error'});if(!r.ok)throw new Error(`Chunk transfer failed (HTTP ${r.status})`);}
      const commitProof=crypto.createHmac('sha256',peer.token).update(`COMMIT:${session.transferId}:${manifest.sha256}`).digest('hex');
      const commit=await fetch(new URL(`/api/v1/peer/snapshots/${encodeURIComponent(session.transferId)}/commit`,base),{method:'POST',headers,body:JSON.stringify({signature:commitProof}),signal:AbortSignal.timeout(120000),redirect:'error'});if(!commit.ok)throw new Error(`Site B snapshot commit failed (HTTP ${commit.status})`);const result=await commit.json();
      last={...(last||{}),status:'CONNECTED',verifiedAt:new Date().toISOString(),siteId:saved.siteId,baseUrl:saved.baseUrl,lastReplicatedAt:result.receivedAt,latestSnapshotId:result.snapshotId,replicationKind:result.kind,compressedBytes:result.compressedBytes,chunkCount:result.chunkCount};return result;
    })();
    try{return await running;}catch(e){last={...(last||{}),status:'UNREACHABLE',lastReplicationError:e.message};throw e;}finally{running=null;}
  }
  async function listSnapshots(){if(!saved||!key)throw new Error('Site B is not configured');const peer=JSON.parse(decrypt(saved));const u=validatePeerUrl(peer.baseUrl);const r=await fetch(new URL('/api/v1/peer/snapshots',u),{headers:{authorization:`Bearer ${peer.token}`},signal:AbortSignal.timeout(10000),redirect:'error'});if(!r.ok)throw new Error(`Site B inventory request failed (HTTP ${r.status})`);return await r.json();}
  async function fetchSnapshotExport(snapshotId){if(!saved||!key)throw new Error('Site B is not configured');if(!/^SNP-[a-f0-9-]{20,}$/i.test(String(snapshotId)))throw new Error('Invalid Site B snapshot identifier');const peer=JSON.parse(decrypt(saved));const u=validatePeerUrl(peer.baseUrl);const r=await fetch(new URL(`/api/v1/peer/snapshots/${encodeURIComponent(snapshotId)}/export`,u),{headers:{authorization:`Bearer ${peer.token}`},signal:AbortSignal.timeout(120000),redirect:'error'});if(!r.ok)throw new Error(`Site B recovery export failed (HTTP ${r.status})`);const gz=Buffer.from(await r.arrayBuffer());const raw=zlib.gunzipSync(gz,{maxOutputLength:1024*1024*1024});const payload=JSON.parse(raw.toString('utf8'));if(payload?.siteId!=='MOAUM-SITE-A'||payload?.schemaVersion!==1||!payload.data||typeof payload.data!=='object')throw new Error('Site B returned an invalid MOAUM recovery snapshot');return payload;}
  function startScheduler(){if(scheduler)return;scheduler=setInterval(()=>{if(saved)replicateNow().catch(()=>{});},300000);scheduler.unref?.();}
  function stopScheduler(){if(scheduler)clearInterval(scheduler);scheduler=null;}
  return{init,test,save,disconnect,publicStatus,storageSnapshot,replicateNow,listSnapshots,fetchSnapshotExport,startScheduler,stopScheduler};
}

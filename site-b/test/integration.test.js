import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createIncremental } from '../src/backup-chain.js';

const ROOT=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const peerToken='site-b-test-peer-token-0123456789abcdef0123456789abcdef';
const restoreToken='site-a-restore-test-token-0123456789abcdef0123456789';
const password='SiteB-Test-Admin!2026-Strong';
let dir,port,child,base,cookie,siteAMock,siteAPort,siteAUrl;
const remoteRequests=new Map();
const remoteStatuses=new Map();
async function freePort(){const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function wait(){for(let i=0;i<100;i++){try{const r=await fetch(`${base}/healthz`);if(r.ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error('Site B test server did not start');}
async function req(url,opts={}){const r=await fetch(`${base}${url}`,{...opts,headers:{...(opts.headers||{}),...(cookie?{cookie}:{}),...(opts.method&&opts.method!=='GET'?{origin:base}:{})}});const type=r.headers.get('content-type')||'';return {status:r.status,body:type.includes('json')?await r.json():Buffer.from(await r.arrayBuffer()),headers:r.headers};}
async function replicate(payload,kind,parentSnapshotId=null){
  const compressed=zlib.gzipSync(Buffer.from(JSON.stringify(payload)));
  const chunks=[];for(let i=0;i<compressed.length;i+=1024*1024){const part=compressed.subarray(i,Math.min(i+1024*1024,compressed.length));chunks.push({id:crypto.createHash('sha256').update(part).digest('hex'),bytes:part.length,part});}
  const manifest={sourceSiteId:'MOAUM-SITE-A',snapshotAt:payload.snapshotAt,kind,sequence:payload.sequence,parentSnapshotId,totalBytes:compressed.length,sha256:crypto.createHash('sha256').update(compressed).digest('hex'),chunks:chunks.map(({id,bytes})=>({id,bytes}))};
  const signature=crypto.createHmac('sha256',peerToken).update(JSON.stringify(manifest)).digest('hex');
  const init=await req('/api/v1/peer/snapshots/init',{method:'POST',headers:{authorization:`Bearer ${peerToken}`,'content-type':'application/json'},body:JSON.stringify({...manifest,signature})});assert.equal(init.status,201);
  for(const chunkId of init.body.missingChunks){const c=chunks.find(x=>x.id===chunkId);const put=await req(`/api/v1/peer/snapshots/${init.body.transferId}/chunks/${chunkId}`,{method:'PUT',headers:{authorization:`Bearer ${peerToken}`,'content-type':'application/octet-stream'},body:c.part});assert.equal(put.status,200);}
  const proof=crypto.createHmac('sha256',peerToken).update(`COMMIT:${init.body.transferId}:${manifest.sha256}`).digest('hex');
  return req(`/api/v1/peer/snapshots/${init.body.transferId}/commit`,{method:'POST',headers:{authorization:`Bearer ${peerToken}`,'content-type':'application/json'},body:JSON.stringify({signature:proof})});
}

test('Site B stores true incremental deltas, indexes historical records, and enforces Site A restore approval',async(t)=>{
  dir=await mkdtemp(path.join(os.tmpdir(),'moaum-site-b-'));port=await freePort();base=`http://127.0.0.1:${port}`;siteAPort=await freePort();siteAUrl=`http://127.0.0.1:${siteAPort}`;
  siteAMock=createHttpServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')):{};
    if(req.url==='/healthz'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({status:'ok'}));}
    if(req.url==='/api/v1/offsite/peer/health'){if(req.headers.authorization!==`Bearer ${restoreToken}`){res.writeHead(401);return res.end('{}');}res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({siteId:'MOAUM-SITE-A',status:'ok'}));}
    if(req.url==='/api/v1/offsite/restore-requests'&&req.method==='POST'){
      if(req.headers.authorization!==`Bearer ${restoreToken}`){res.writeHead(401);return res.end('{}');}
      remoteRequests.set(body.requestId,body);remoteStatuses.set(body.requestId,'AWAITING_APPROVAL');res.writeHead(201,{'content-type':'application/json'});return res.end(JSON.stringify({requestId:body.requestId,status:'AWAITING_APPROVAL'}));
    }
    const match=req.url.match(/^\/api\/v1\/offsite\/restore-requests\/([^/]+)\/status$/);
    if(match&&req.method==='GET'){
      if(req.headers.authorization!==`Bearer ${restoreToken}`){res.writeHead(401);return res.end('{}');}
      const id=decodeURIComponent(match[1]);res.writeHead(remoteStatuses.has(id)?200:404,{'content-type':'application/json'});return res.end(JSON.stringify({requestId:id,status:remoteStatuses.get(id)||'NOT_FOUND',result:null}));
    }
    res.writeHead(404);res.end('{}');
  });
  await new Promise(r=>siteAMock.listen(siteAPort,'127.0.0.1',r));
  child=spawn(process.execPath,[path.join(ROOT,'server.js')],{cwd:ROOT,env:{...process.env,NODE_ENV:'test',HOST:'127.0.0.1',PORT:String(port),SITE_B_ID:'MOAUM-SITE-B',SITE_B_DATA_DIR:dir,SITE_B_PEER_TOKEN:peerToken,SITE_A_URL:siteAUrl,SITE_A_RESTORE_TOKEN:restoreToken,SITE_A_HEARTBEAT_MS:'10000',OFFSITE_ADMIN_EMAIL:'admin@siteb.test',OFFSITE_ADMIN_PASSWORD:password},stdio:'ignore'});
  t.after(async()=>{child?.kill('SIGTERM');await new Promise(r=>setTimeout(r,150));await new Promise(r=>siteAMock.close(r));await rm(dir,{recursive:true,force:true});});
  await wait();
  const ui=await req('/app.js');assert.equal(ui.status,200);assert.match(ui.body.toString(),/Historical records explorer/);assert.match(ui.body.toString(),/Request restoration on Site A/);
  assert.equal((await req('/api/v1/peer/identity')).status,401);
  const identity=await req('/api/v1/peer/identity',{headers:{authorization:`Bearer ${peerToken}`}});assert.equal(identity.status,200);assert.equal(identity.body.role,'OFFSITE');
  const fullState={updatedAt:'2026-11-24T08:00:00.000Z',assets:[{id:'a1',name:'Core API',status:'ONLINE'},{id:'a2',name:'Database',status:'ONLINE'}],backupJobs:[],users:[{id:'u1',name:'Ada'}],finance:[{id:'inv-1',invoiceNumber:'INV-100',description:'Semester invoice',amount:250000,address:'Sensitive street 1'}],departments:[{id:'d1',name:'Computer Science'}],staff:[{id:'st-001',name:'Ada Lovelace',email:'ada@moaum.edu.ng',phone:'+2348000000001',department:'Computer Science',position:'Lecturer',address:'Staff Quarters'}]};
  const fullPayload={
    siteId:'MOAUM-SITE-A',schemaVersion:1,snapshotAt:fullState.updatedAt,version:'3.6.1',backupType:'FULL',sequence:1,data:fullState,
    __moaumMonitoring:{
      format:'MOAUM-MONITORING-SNAPSHOT-1',capturedAt:fullState.updatedAt,
      databaseSamples:[{t:Date.parse(fullState.updatedAt),fileBytes:12345,recordCount:10,collectionCount:4}],
      databaseHistory:[{t:Date.parse(fullState.updatedAt),cpu:12,memory:34,disk:5,latency:2,network:3,availability:100}],
      assetTelemetry:[],
      hostNetwork:{history:[{timestamp:'2026-11-24T08:00:00.000Z',interfaces:{Ethernet:{rxBytes:1000,txBytes:2000}},rates:{Ethernet:{rxBytesPerSecond:10,txBytesPerSecond:20}}}]},
      applicationObservability:{requestBuckets:[]}
    }
  };
  const first=await replicate(fullPayload,'FULL');assert.equal(first.status,201);assert.equal(first.body.kind,'FULL');assert.equal(first.body.verified,true);
  const nextState={...fullState,updatedAt:'2026-11-24T08:05:00.000Z',assets:[{id:'a1',name:'Core API',status:'DEGRADED'},{id:'a3',name:'Edge Router',status:'ONLINE'}],finance:[{id:'inv-1',invoiceNumber:'INV-100',description:'Semester invoice',amount:250000,address:'Sensitive street 1'},{id:'inv-2',invoiceNumber:'INV-101',description:'Laboratory fee',amount:75000,address:'Sensitive street 2'}]};
  const delta=createIncremental(fullState,nextState);assert.equal(JSON.stringify(delta).includes('Semester invoice'),false);assert.equal(delta.collections.assets.upserts.length,2);assert.deepEqual(delta.collections.assets.deletes,['a2']);
  const secondPayload={siteId:'MOAUM-SITE-A',schemaVersion:1,snapshotAt:nextState.updatedAt,version:'3.6.1',backupType:'INCREMENTAL',sequence:2,parentSnapshotId:first.body.snapshotId,changes:delta};
  const second=await replicate(secondPayload,'INCREMENTAL',first.body.snapshotId);assert.equal(second.status,201);assert.equal(second.body.kind,'INCREMENTAL');
  const replay=await replicate(secondPayload,'INCREMENTAL',first.body.snapshotId);assert.equal(replay.status,201);assert.equal(replay.body.snapshotId,second.body.snapshotId,'lost commit acknowledgement is idempotent');
  const prohibited=await replicate({siteId:'MOAUM-SITE-A',schemaVersion:1,snapshotAt:'2026-11-24T08:10:00.000Z',version:'3.6.1',backupType:'FULL',sequence:3,data:{assets:[],backupJobs:[],users:[{id:'bad',passwordHash:'never-store-this'}]}},'FULL');assert.equal(prohibited.status,400);
  const inventory=await req('/api/v1/peer/snapshots',{headers:{authorization:`Bearer ${peerToken}`}});assert.equal(inventory.body.total,2);
  const login=await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'admin@siteb.test',password})});assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];
  const rejected=await req('/api/replication/rejected');assert.equal(rejected.status,200);assert.match(rejected.body.items[0].reason,/prohibited credential/);
  const overview=await req('/api/overview');assert.equal(overview.status,200);assert.equal(overview.body.replication.snapshotCount,2);assert.equal(overview.body.replication.incrementalCount,1);
  const archivedMonitoring=await req(`/api/snapshots/${first.body.snapshotId}/monitoring`);assert.equal(archivedMonitoring.status,200);assert.equal(archivedMonitoring.body.available,true);assert.ok(archivedMonitoring.body.domains.includes('database'));
  const records=await req(`/api/records?snapshotId=${second.body.snapshotId}&collection=finance&q=inv-101`);assert.equal(records.status,200);assert.equal(records.body.total,1);assert.equal(records.body.indexed,true);assert.equal(records.body.items[0].invoiceNumber,'INV-101');
  const staffList=await req(`/api/records?snapshotId=${first.body.snapshotId}&collection=staff`);assert.equal(staffList.status,200);assert.equal(staffList.body.total,1);assert.equal(staffList.body.items[0].email,'ada@moaum.edu.ng','authorized operators can inspect actual staff contact fields');
  const staffDetail=await req(`/api/records/staff/st-001?snapshotId=${first.body.snapshotId}`);assert.equal(staffDetail.status,200);assert.equal(staffDetail.body.record.name,'Ada Lovelace');assert.equal(staffDetail.body.record.address,'Staff Quarters','staff detail lookup supports actual id and includes authorized staff fields');
  const adminCookie=cookie;const viewerCreate=await req('/api/admins',{method:'POST',body:JSON.stringify({name:'Read Only Auditor',email:'viewer@siteb.test',password:'Viewer-Strong-Password!2026',role:'VIEWER'})});assert.equal(viewerCreate.status,201);const viewerLogin=await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'viewer@siteb.test',password:'Viewer-Strong-Password!2026'})});assert.equal(viewerLogin.status,200);cookie=viewerLogin.headers.get('set-cookie').split(';')[0];const deniedStaff=await req(`/api/records/staff/st-001?snapshotId=${first.body.snapshotId}`);assert.equal(deniedStaff.status,403,'VIEWER cannot inspect staff personal records');cookie=adminCookie;
  const archivedNetwork=await req(`/api/snapshots/${first.body.snapshotId}/monitoring/data`);assert.equal(archivedNetwork.status,200);assert.equal(archivedNetwork.body.monitoring.hostNetwork.history[0].interfaces.Ethernet.rxBytes,1000,'network archive exposes captured interface counters');assert.equal(records.body.items[0].address,'[REDACTED]');
  const detail=await req(`/api/records/finance/inv-1?snapshotId=${second.body.snapshotId}`);assert.equal(detail.status,200);assert.equal(detail.body.record.address,'[REDACTED]');
  const versions=await req(`/api/records/assets/a1/versions?snapshotId=${second.body.snapshotId}`);assert.equal(versions.status,200);assert.equal(versions.body.total,2);assert.equal(versions.body.versions[0].record.status,'ONLINE');assert.equal(versions.body.versions[1].record.status,'DEGRADED');
  const comparison=await req(`/api/recovery-points/compare?from=${first.body.snapshotId}&to=${second.body.snapshotId}`);assert.equal(comparison.status,200);assert.ok(comparison.body.changedCollections.assets);
  const csv=await req(`/api/records/export.csv?snapshotId=${second.body.snapshotId}&collection=finance`);assert.equal(csv.status,200);assert.match(csv.body.toString(),/INV-101/);assert.match(csv.body.toString(),/REDACTED/);
  const exported=await req(`/api/snapshots/${second.body.snapshotId}/export`);assert.ok(Buffer.isBuffer(exported.body));const restoredPayload=JSON.parse(zlib.gunzipSync(exported.body).toString('utf8'));assert.equal(restoredPayload.backupType,'FULL');assert.equal(restoredPayload.data.assets[0].status,'DEGRADED');
  const stage=await req(`/api/snapshots/${second.body.snapshotId}/restore`,{method:'POST',body:JSON.stringify({collections:['assets','finance']})});assert.equal(stage.status,201);assert.equal(stage.body.status,'VERIFIED');
  const download=await req(`/api/restore-jobs/${stage.body.id}/download`);assert.equal(download.body.collections.assets[0].status,'DEGRADED');
  const recoveryTest=await req('/api/recovery-tests',{method:'POST',body:JSON.stringify({snapshotId:second.body.snapshotId})});assert.equal(recoveryTest.status,201);assert.equal(recoveryTest.body.status,'PASSED');
  const request=await req('/api/restore-requests',{method:'POST',body:JSON.stringify({snapshotId:second.body.snapshotId,collections:['finance'],reason:'Recover the missing finance entries after an operational data incident.'})});assert.equal(request.status,201);assert.equal(request.body.status,'AWAITING_APPROVAL');assert.equal(remoteRequests.get(request.body.siteARequestId).manifestDigest,second.body.manifestDigest);
  remoteStatuses.set(request.body.siteARequestId,'COMPLETED');const sync=await req(`/api/restore-requests/${request.body.requestId}/sync`,{method:'POST',body:'{}'});assert.equal(sync.status,200);assert.equal(sync.body.status,'COMPLETED');
  const monitor=await req('/api/monitoring');assert.equal(monitor.status,200);assert.equal(monitor.body.siteA.status,'CONNECTED');
  const storage=await req('/api/v1/peer/storage',{headers:{authorization:`Bearer ${peerToken}`}});assert.ok(storage.body.physical.totalBytes>0);
  const verify=await req('/api/replication/test',{method:'POST',body:'{}'});assert.equal(verify.body.ok,true);
  const retention=await req('/api/settings',{method:'PUT',body:JSON.stringify({retentionDays:120})});assert.equal(retention.status,200);assert.equal(retention.body.retentionDays,120);
  const chain=await req('/api/audit/verify');assert.equal(chain.body.valid,true);
});

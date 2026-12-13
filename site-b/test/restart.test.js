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
const ROOT=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const token='site-b-restart-test-peer-token-0123456789abcdef0123456789';
const password='SiteB-Restart-Test!2026-Strong';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function freePort(){const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
function launch(port,dir,siteA){return spawn(process.execPath,[path.join(ROOT,'server.js')],{cwd:ROOT,env:{...process.env,NODE_ENV:'test',HOST:'127.0.0.1',PORT:String(port),SITE_B_ID:'MOAUM-SITE-B',SITE_B_DATA_DIR:dir,SITE_B_PEER_TOKEN:token,SITE_A_URL:siteA,SITE_A_RESTORE_TOKEN:'site-a-restart-test-restore-token-0123456789abcdef',SITE_A_HEARTBEAT_MS:'30000',OFFSITE_ADMIN_EMAIL:'admin@siteb.test',OFFSITE_ADMIN_PASSWORD:password},stdio:['ignore','pipe','pipe']});}
async function wait(base){for(let i=0;i<100;i++){try{const r=await fetch(`${base}/healthz`);if(r.ok)return;}catch{}await sleep(100);}throw new Error('Site B did not become ready');}
async function exitOf(proc){return new Promise(resolve=>{if(proc.exitCode!==null)return resolve(proc.exitCode);proc.once('exit',code=>resolve(code));});}

test('Site B persists interrupted transfer sessions and enforces its single-instance data lock',async(t)=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'moaum-site-b-restart-'));const port=await freePort(),siteAPort=await freePort(),base=`http://127.0.0.1:${port}`,siteA=`http://127.0.0.1:${siteAPort}`;
 const peer=createHttpServer((req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(req.url==='/api/v1/offsite/peer/health'?{siteId:'MOAUM-SITE-A',status:'ok'}:{status:'ok'}));});await new Promise(r=>peer.listen(siteAPort,'127.0.0.1',r));
 let first=launch(port,dir,siteA);let second;
 t.after(async()=>{first?.kill('SIGTERM');second?.kill('SIGTERM');await new Promise(r=>peer.close(r));await rm(dir,{recursive:true,force:true});});
 await wait(base);
 const raw=crypto.randomBytes(1_200_000).toString('base64');const payload={siteId:'MOAUM-SITE-A',schemaVersion:1,backupType:'FULL',sequence:1,snapshotAt:new Date().toISOString(),data:{assets:[],backupJobs:[],users:[],archiveBlob:raw}};const compressed=zlib.gzipSync(Buffer.from(JSON.stringify(payload)));
 const chunks=[];for(let i=0;i<compressed.length;i+=1024*1024){const part=compressed.subarray(i,Math.min(i+1024*1024,compressed.length));chunks.push({id:crypto.createHash('sha256').update(part).digest('hex'),bytes:part.length,part});}assert.ok(chunks.length>=2);
 const manifest={sourceSiteId:'MOAUM-SITE-A',snapshotAt:payload.snapshotAt,kind:'FULL',sequence:1,parentSnapshotId:null,totalBytes:compressed.length,sha256:crypto.createHash('sha256').update(compressed).digest('hex'),chunks:chunks.map(({id,bytes})=>({id,bytes}))};const signature=crypto.createHmac('sha256',token).update(JSON.stringify(manifest)).digest('hex');
 const init=await fetch(`${base}/api/v1/peer/snapshots/init`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({...manifest,signature})});assert.equal(init.status,201);const transfer=await init.json();assert.equal(transfer.missingChunks.length,chunks.length);
 const firstChunk=chunks.find(x=>x.id===transfer.missingChunks[0]);const put=await fetch(`${base}/api/v1/peer/snapshots/${transfer.transferId}/chunks/${firstChunk.id}`,{method:'PUT',headers:{authorization:`Bearer ${token}`,'content-type':'application/octet-stream'},body:firstChunk.part});assert.equal(put.status,200);
 second=launch(await freePort(),dir,siteA);const secondExit=await Promise.race([exitOf(second),sleep(3000).then(()=>null)]);assert.equal(secondExit,1,'a second process must not open the same Site B data directory');second=null;
 first.kill('SIGTERM');const firstExit=await exitOf(first);assert.ok(firstExit===0||(process.platform==='win32'&&firstExit===null&&first.signalCode==='SIGTERM'),`unexpected exit code: ${firstExit}`);first=null;
 first=launch(port,dir,siteA);await wait(base);
 const remaining=chunks.filter(x=>x.id!==firstChunk.id);for(const chunk of remaining){const r=await fetch(`${base}/api/v1/peer/snapshots/${transfer.transferId}/chunks/${chunk.id}`,{method:'PUT',headers:{authorization:`Bearer ${token}`,'content-type':'application/octet-stream'},body:chunk.part});assert.equal(r.status,200);}
 const proof=crypto.createHmac('sha256',token).update(`COMMIT:${transfer.transferId}:${manifest.sha256}`).digest('hex');const commit=await fetch(`${base}/api/v1/peer/snapshots/${transfer.transferId}/commit`,{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({signature:proof})});const commitText=await commit.text();assert.equal(commit.status,201,commitText);const result=JSON.parse(commitText);assert.equal(result.kind,'FULL');assert.equal(result.verified,true);
 const inventory=await fetch(`${base}/api/v1/peer/snapshots`,{headers:{authorization:`Bearer ${token}`}});assert.equal((await inventory.json()).total,1);
});

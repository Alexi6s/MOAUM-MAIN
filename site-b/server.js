import http from 'node:http';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { applyIncremental, validateIncrementalEnvelope } from './src/backup-chain.js';
import { selectRetentionSnapshotIds } from './src/retention.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
function loadDotEnv(file){try{for(const raw of fsSync.readFileSync(file,'utf8').split(/\r?\n/)){const line=raw.trim();if(!line||line.startsWith('#'))continue;const i=line.indexOf('=');if(i<1)continue;const k=line.slice(0,i).trim();let v=line.slice(i+1).trim();if((v.startsWith('\"')&&v.endsWith('\"'))||(v.startsWith("'")&&v.endsWith("'")))v=v.slice(1,-1);if(!(k in process.env))process.env[k]=v;}}catch{}}
loadDotEnv(path.join(ROOT,'.env'));
const env = (k, d='') => process.env[k] ?? d;
const SITE_A_URL = (() => {
  const raw = env('SITE_A_URL', 'http://127.0.0.1:3000');
  let u; try { u = new URL(raw); } catch { throw new Error('SITE_A_URL must be a valid HTTP(S) URL.'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) throw new Error('SITE_A_URL must be a clean HTTP(S) base URL.');
  const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname.toLowerCase());
  if (u.protocol !== 'https:' && !loopback) throw new Error('SITE_A_URL must use HTTPS when it points to a non-local host.');
  return u.origin;
})();
const PORT = Number(env('PORT', '3100'));
const TRUSTED_PROXY_IP = env('OFFSITE_TRUSTED_PROXY_IP', '127.0.0.1');
const HOST = env('HOST', '127.0.0.1');
const PROD = env('NODE_ENV') === 'production';
const SITE_ID = env('SITE_B_ID', 'MOAUM-SITE-B');
const DATA_DIR = path.resolve(env('SITE_B_DATA_DIR', path.join(ROOT, 'data')));
const OBJECT_DIR = path.join(DATA_DIR, 'objects');
const RESTORE_DIR = path.join(DATA_DIR, 'restore-workspace');
const STATE_FILE = path.join(DATA_DIR, 'vault-state.json');
const KEY_FILE = path.join(DATA_DIR, '.vault-key');
const ADMIN_FILE = path.join(DATA_DIR, 'admins.json');
const LOCK_FILE = path.join(DATA_DIR, '.site-b.lock');
let lockHeld = false;
const PEER_TOKEN = env('SITE_B_PEER_TOKEN');
const SITE_A_RESTORE_TOKEN = env('SITE_A_RESTORE_TOKEN');
const HEARTBEAT_MS = Math.max(10000, Number(env('SITE_A_HEARTBEAT_MS', '30000')));
const HEARTBEAT_TIMEOUT_MS = Math.max(1000, Number(env('SITE_A_HEARTBEAT_TIMEOUT_MS', '7000')));
const scrypt = promisify(crypto.scrypt);
const sessions = new Map();
const pendingTransfers = new Map();
const loginAttempts = new Map();
const apiHits = new Map();
const WINDOW_MS = 15 * 60_000;
const CHUNK_SIZE = 1024 * 1024;
const MAX_UPLOAD = 512 * 1024 * 1024;
const COOKIE = 'moaum_site_b_session';
const APP_VERSION = '2.0.1';
let vaultKey;
let state;
let admins;
let writeQueue = Promise.resolve();
let adminPasswordHash;
let adminPasswordSalt;

if (PROD && env('OFFSITE_HTTPS_TERMINATED') !== 'true') throw new Error('Production requires a verified HTTPS reverse proxy.');
if (!PEER_TOKEN || PEER_TOKEN.length < 32) throw new Error('SITE_B_PEER_TOKEN must be a unique random secret of at least 32 characters.');
if (SITE_A_RESTORE_TOKEN && SITE_A_RESTORE_TOKEN.length < 32) throw new Error('SITE_A_RESTORE_TOKEN must contain at least 32 characters.');
if (PROD && !SITE_A_RESTORE_TOKEN) throw new Error('Production requires SITE_A_RESTORE_TOKEN for authenticated Site A monitoring and restore approval.');
if (PROD && (!env('OFFSITE_ADMIN_EMAIL') || !env('OFFSITE_ADMIN_PASSWORD'))) throw new Error('Set OFFSITE_ADMIN_EMAIL and OFFSITE_ADMIN_PASSWORD before production startup.');

const now = () => new Date().toISOString();
const id = (prefix='') => `${prefix}${crypto.randomUUID()}`;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (b) => crypto.createHmac('sha256', vaultKey).update(b).digest('hex');
const safeEqual = (a,b) => { const x=crypto.createHash('sha256').update(String(a||'')).digest(); const y=crypto.createHash('sha256').update(String(b||'')).digest(); return crypto.timingSafeEqual(x,y); };
const clone = (v) => structuredClone(v);

async function atomicJson(file, value) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
  const fh = await fs.open(tmp, 'w', 0o600);
  try { await fh.writeFile(JSON.stringify(value, null, 2)); await fh.sync(); } finally { await fh.close(); }
  await fs.rename(tmp, file);
}
function persist() {
  const snapshot = JSON.stringify(state);
  writeQueue = writeQueue.then(async () => {
    const tmp = `${STATE_FILE}.${process.pid}.tmp`;
    await fs.writeFile(tmp, snapshot, { mode: 0o600 });
    await fs.rename(tmp, STATE_FILE);
  });
  return writeQueue;
}
function audit(action, actor, detail, outcome='SUCCESS') {
  const previous = state.audit[0]?.hash || 'GENESIS';
  const event = { id: id('AUD-'), at: now(), actor, action, detail: String(detail || '').slice(0,1000), outcome, previousHash: previous };
  event.hash = sha(JSON.stringify(event));
  state.audit.unshift(event);
  if (state.audit.length > 10000) state.audit.length = 10000;
  state.updatedAt = now();
}
function encrypt(data, aad='') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', vaultKey, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([Buffer.from('MOB1'), iv, cipher.getAuthTag(), body]);
}
function decrypt(blob, aad='') {
  if (blob.length < 32 || blob.subarray(0,4).toString() !== 'MOB1') throw new Error('Encrypted object header is invalid');
  const iv=blob.subarray(4,16), tag=blob.subarray(16,32), body=blob.subarray(32);
  const d=crypto.createDecipheriv('aes-256-gcm',vaultKey,iv); d.setAAD(Buffer.from(aad)); d.setAuthTag(tag);
  return Buffer.concat([d.update(body),d.final()]);
}
async function measureStorage() {
  try { const s = await fs.statfs(DATA_DIR); const totalBytes = Number(s.blocks) * Number(s.bsize); const availableBytes = Number(s.bavail) * Number(s.bsize); const freeBytes = Number(s.bfree) * Number(s.bsize); return { path: DATA_DIR, totalBytes, usedBytes: Math.max(0,totalBytes-freeBytes), availableBytes, freeBytes, utilizationPercent: totalBytes ? Math.round((totalBytes-freeBytes)/totalBytes*1000)/10 : null, source: 'live filesystem statfs', measuredAt: now() }; }
  catch(e) { return { path: DATA_DIR, totalBytes: null, usedBytes: null, availableBytes: null, freeBytes: null, utilizationPercent: null, source: 'unavailable', measurementError: e.message, measuredAt: now() }; }
}
async function folderUsage(dir) {
  let bytes=0, files=0;
  async function walk(p) { for (const ent of await fs.readdir(p,{withFileTypes:true}).catch(()=>[])) { const f=path.join(p,ent.name); if(ent.isDirectory()) await walk(f); else if(ent.isFile()){const st=await fs.stat(f);bytes+=st.size;files++;} } }
  await walk(dir); return {bytes,files};
}
async function acquireLock() {
  await fs.mkdir(DATA_DIR,{recursive:true,mode:0o700});
  try {
    const handle=await fs.open(LOCK_FILE,'wx',0o600);
    await handle.writeFile(String(process.pid));await handle.sync();await handle.close();lockHeld=true;
  } catch(error) {
    if(error.code!=='EEXIST')throw error;
    const owner=Number((await fs.readFile(LOCK_FILE,'utf8').catch(()=>'' )).trim());
    let alive=false;if(owner&&owner!==process.pid){try{process.kill(owner,0);alive=true;}catch(e){alive=e.code==='EPERM';}}
    if(alive)throw new Error(`Site B data directory is already in use by PID ${owner}. Stop that process before starting another instance.`);
    await fs.rm(LOCK_FILE,{force:true});
    const handle=await fs.open(LOCK_FILE,'wx',0o600);await handle.writeFile(String(process.pid));await handle.sync();await handle.close();lockHeld=true;
  }
}
async function releaseLock(){if(!lockHeld)return;try{const owner=Number((await fs.readFile(LOCK_FILE,'utf8')).trim());if(owner===process.pid)await fs.rm(LOCK_FILE,{force:true});}catch{}lockHeld=false;}

async function init() {
  await acquireLock();
  await fs.mkdir(OBJECT_DIR,{recursive:true,mode:0o700});
  await fs.mkdir(RESTORE_DIR,{recursive:true,mode:0o700});
  try { vaultKey=await fs.readFile(KEY_FILE); if(vaultKey.length!==32) throw new Error('Vault key file must contain exactly 32 bytes'); }
  catch(e) { if(e.code!=='ENOENT') throw e; vaultKey=crypto.randomBytes(32); await fs.writeFile(KEY_FILE,vaultKey,{mode:0o600,flag:'wx'}); }
  try { state=JSON.parse(await fs.readFile(STATE_FILE,'utf8')); }
  catch(e) { if(e.code!=='ENOENT') throw new Error(`Vault state is corrupt; refusing to initialize over it: ${e.message}`); state={schemaVersion:3,site:{id:SITE_ID,name:'MOAUM OFF-SITE',role:'INDEPENDENT_RECOVERY_VAULT'},createdAt:now(),updatedAt:now(),retentionDays:90,snapshots:[],transfers:[],restoreJobs:[],restoreRequests:[],heartbeatEvents:[],incidents:[],monitoring:{siteA:{status:'UNKNOWN',consecutiveFailures:0,lastCheckedAt:null,lastSuccessAt:null,latencyMs:null,error:null},siteB:{status:'STARTING'}},audit:[]}; audit('VAULT_INITIALIZED','SYSTEM','Independent Site B vault initialized'); await persist(); }
  if(![2,3].includes(state.schemaVersion) || !Array.isArray(state.snapshots) || !Array.isArray(state.audit)) throw new Error('Unsupported Site B vault-state schema; refusing to overwrite it.');
  state.schemaVersion=3; state.retentionDays ||= 90; state.transferSessions ||= []; state.recordIndexes ||= {}; state.recoveryTests ||= []; state.rejectedTransfers ||= []; state.restoreRequests ||= []; state.heartbeatEvents ||= []; state.incidents ||= []; state.monitoring ||= { siteA: { status: 'UNKNOWN', consecutiveFailures: 0, lastCheckedAt: null, lastSuccessAt: null, latencyMs: null, error: null }, siteB: { status: 'STARTING' } };
  await persist();
  try { admins=JSON.parse(await fs.readFile(ADMIN_FILE,'utf8')); }
  catch(e) {
    if(e.code!=='ENOENT') throw new Error(`Admin registry is corrupt: ${e.message}`);
    const email=env('OFFSITE_ADMIN_EMAIL',''); let password=env('OFFSITE_ADMIN_PASSWORD','');
    if(!password && !PROD) { password=crypto.randomBytes(18).toString('base64url'); console.warn(`\n[MOAUM SITE B] One-time bootstrap password: ${password}\nSet OFFSITE_ADMIN_PASSWORD in site-b/.env and restart.\n`); }
    if(!email) { if(PROD) throw new Error('OFFSITE_ADMIN_EMAIL is required'); }
    admins=[];
    if(email && password) { const salt=crypto.randomBytes(16); const hash=await scrypt(password,salt,64); admins.push({id:id('USR-'),email:email.toLowerCase(),name:'Site B Administrator',role:'ADMIN',salt:salt.toString('hex'),hash:hash.toString('hex'),createdAt:now(),disabled:false}); await atomicJson(ADMIN_FILE,admins); }
  }
  for (const saved of state.transferSessions || []) {
    if (!saved?.transferId || !saved?.meta || Date.now() - Number(saved.createdAt || 0) > 24 * 3600_000) continue;
    const missing = new Set();
    for (const chunk of saved.meta.chunks || []) { try { await fs.access(path.join(OBJECT_DIR, `${chunk.id}.mob`)); } catch { missing.add(chunk.id); } }
    pendingTransfers.set(saved.transferId, { meta: saved.meta, missing, createdAt: Number(saved.createdAt), receivedBytes: Number(saved.receivedBytes || 0) });
  }
  state.transferSessions = state.transferSessions.filter(x => pendingTransfers.has(x.transferId));
  await persist();
}
function send(res,status,data,headers={}) { if(PROD&&env('OFFSITE_HTTPS_TERMINATED')==='true')headers={'strict-transport-security':'max-age=15552000; includeSubDomains',...headers};res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",...headers}); res.end(JSON.stringify(data)); }
function fail(res,status,code,message) { send(res,status,{error:{code,message}}); }
function cookie(req) { return Object.fromEntries(String(req.headers.cookie||'').split(';').map(x=>x.trim().split('=').map(decodeURIComponent)).filter(x=>x.length===2))[COOKIE]; }
function session(req) { const token=cookie(req), s=token&&sessions.get(token); if(!s||s.expires<Date.now()){if(token)sessions.delete(token);return null;} return s; }
function requireAdmin(req,res) { const s=session(req); if(!s){fail(res,401,'UNAUTHENTICATED','Sign in to Site B.');return null;} return s; }
function peerAuth(req,res) { if(!safeEqual(String(req.headers.authorization||'').replace(/^Bearer\s+/i,''),PEER_TOKEN)){fail(res,401,'PEER_UNAUTHENTICATED','A valid Site A replication identity is required.');return false;} return true; }
async function readBytes(req,max=MAX_UPLOAD) { const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>max)throw Object.assign(new Error('Request body exceeds the configured limit'),{status:413});chunks.push(c);}return Buffer.concat(chunks); }
async function readJson(req,max=64*1024) { const b=await readBytes(req,max); try{return b.length?JSON.parse(b.toString('utf8')):{};}catch{throw Object.assign(new Error('Request body must be valid JSON'),{status:400});} }
function publicAdmin(a) { return {id:a.id,email:a.email,name:a.name,role:a.role,disabled:!!a.disabled}; }
async function checkPassword(password,user) { const got=await scrypt(password,Buffer.from(user.salt,'hex'),64); return crypto.timingSafeEqual(got,Buffer.from(user.hash,'hex')); }
function assertNoCredentialFields(value,where='backup'){if(Array.isArray(value)){for(let i=0;i<value.length;i++)assertNoCredentialFields(value[i],`${where}[${i}]`);return;}if(!value||typeof value!=='object')return;for(const [key,child] of Object.entries(value)){if(/passwordhash|passwordsalt|session|accesstoken|refreshtoken|privatekey|secretkey|mfa.?secret|reset.?token|credential.?secret/i.test(key))throw new Error(`Backup contains a prohibited credential field at ${where}.${key}`);assertNoCredentialFields(child,`${where}.${key}`);}}
function stripLegacyCredentialFields(value){if(Array.isArray(value))return value.map(stripLegacyCredentialFields);if(value&&typeof value==='object'){const out={};for(const [key,child] of Object.entries(value)){if(/password|session|token|secret|private.?key|credential|reset.?code|mfa.?secret|recovery.?code/i.test(key))continue;out[key]=stripLegacyCredentialFields(child);}return out;}return value;}

function validateSnapshotPayload(buf) {
  const raw=zlib.gunzipSync(buf,{maxOutputLength:1024*1024*1024});
  const payload=JSON.parse(raw.toString('utf8'));
  if(!payload||typeof payload!=='object'||payload.siteId!=='MOAUM-SITE-A'||![1,2].includes(payload.schemaVersion)) throw new Error('Snapshot identity/schema validation failed');
  const legacy=!payload.backupType;const kind=payload.backupType || 'FULL';
  if(kind==='FULL'){if(legacy)payload.data=stripLegacyCredentialFields(payload.data);else assertNoCredentialFields(payload.data,'data');}else assertNoCredentialFields(payload.changes,'changes');
  if(kind==='FULL') {
    if(!payload.data||typeof payload.data!=='object'||Array.isArray(payload.data)) throw new Error('Full snapshot data is missing');
    if(!Array.isArray(payload.data.assets)||!Array.isArray(payload.data.backupJobs)||!Array.isArray(payload.data.users)) throw new Error('Snapshot is missing core MOAUM collections');
  } else if(kind==='INCREMENTAL') {
    if(!payload.changes||payload.changes.format!=='MOAUM-DELTA-1') throw new Error('Incremental change set is invalid');
  } else throw new Error('Unsupported backup type');
  return {data:payload,rawBytes:raw.length,kind};
}

async function beginTransfer(meta) {
  if (!meta || meta.sourceSiteId !== 'MOAUM-SITE-A' || !Array.isArray(meta.chunks) || meta.chunks.length > 10000 || !Number.isSafeInteger(meta.totalBytes) || meta.totalBytes < 1 || meta.totalBytes > MAX_UPLOAD) throw new Error('Invalid snapshot transfer manifest');
  const {signature,...unsigned}=meta;const expected=crypto.createHmac('sha256',PEER_TOKEN).update(JSON.stringify(unsigned)).digest('hex');if(!signature||!safeEqual(signature,expected))throw new Error('Snapshot manifest HMAC signature is invalid');
  if(!['FULL','INCREMENTAL'].includes(meta.kind||'FULL')) throw new Error('Backup manifest kind is invalid');
  if(meta.kind==='INCREMENTAL' && (!Number.isSafeInteger(meta.sequence)||meta.sequence<2||typeof meta.parentSnapshotId!=='string')) throw new Error('Incremental manifest is missing its sequence or parent');
  const sum=meta.chunks.reduce((n,c)=>n+(Number(c.bytes)||0),0);
  if(sum!==meta.totalBytes || meta.chunks.some(c=>!/^[a-f0-9]{64}$/.test(c.id)||!Number.isSafeInteger(c.bytes)||c.bytes<1||c.bytes>CHUNK_SIZE)) throw new Error('Chunk manifest failed validation');
  const transferId=id('XFR-'); const missing=[];
  for(const c of meta.chunks){try{await fs.access(path.join(OBJECT_DIR,`${c.id}.mob`));}catch{missing.push(c.id);}}
  const createdAt=Date.now();pendingTransfers.set(transferId,{meta,missing:new Set(missing),createdAt,receivedBytes:0});state.transferSessions.unshift({transferId,meta,missingChunks:missing,createdAt,receivedBytes:0});await persist();
  return {transferId,missingChunks:missing,alreadyStored:meta.chunks.length-missing.length,maxChunkBytes:CHUNK_SIZE};
}
async function acceptChunk(transferId,chunkId,bytes) {
  const tx=pendingTransfers.get(transferId);if(!tx)throw new Error('Transfer session not found or expired');
  const meta=tx.meta.chunks.find(c=>c.id===chunkId);if(!meta)throw new Error('Chunk is not present in the transfer manifest');
  if(bytes.length!==meta.bytes||sha(bytes)!==chunkId)throw new Error('Chunk length or SHA-256 verification failed');
  const file=path.join(OBJECT_DIR,`${chunkId}.mob`);
  try{await fs.access(file);}catch{const tmp=`${file}.${process.pid}.tmp`;await fs.writeFile(tmp,encrypt(bytes,chunkId),{mode:0o600,flag:'wx'});await fs.rename(tmp,file);}
  if(tx.missing.has(chunkId))tx.receivedBytes+=bytes.length;tx.missing.delete(chunkId);const saved=state.transferSessions.find(x=>x.transferId===transferId);if(saved){saved.missingChunks=[...tx.missing];saved.receivedBytes=tx.receivedBytes;}await persist();return {received:chunkId,remaining:tx.missing.size};
}
async function commitTransfer(transferId) {
  const committed=state.transfers.find(x=>x.id===transferId);if(committed){const prior=snapshotById(committed.snapshotId);if(prior)return prior;}
  const tx=pendingTransfers.get(transferId);if(!tx)throw new Error('Transfer session not found or expired');
  if(tx.missing.size)throw new Error(`Transfer is incomplete: ${tx.missing.size} chunk(s) are missing`);
  const chunks=[];const parts=[];
  for(const c of tx.meta.chunks){const blob=await fs.readFile(path.join(OBJECT_DIR,`${c.id}.mob`));const part=decrypt(blob,c.id);if(part.length!==c.bytes||sha(part)!==c.id)throw new Error(`Stored chunk integrity failure: ${c.id}`);chunks.push({objectId:c.id,plainBytes:c.bytes,sha256:c.id});parts.push(part);}
  const compressed=Buffer.concat(parts);if(compressed.length!==tx.meta.totalBytes||sha(compressed)!==tx.meta.sha256)throw new Error('Reconstructed snapshot SHA-256 mismatch');
  const {data:payload,rawBytes,kind}=validateSnapshotPayload(compressed);
  const duplicate=state.snapshots.find(x=>x.manifestDigest===tx.meta.sha256);
  if(duplicate){state.transfers.unshift({id:transferId,snapshotId:duplicate.id,startedAt:new Date(tx.createdAt).toISOString(),completedAt:now(),status:'IDEMPOTENT_REPLAY',kind:duplicate.kind,sequence:duplicate.sequence,bytes:tx.receivedBytes,uniqueChunks:duplicate.uniqueChunks,sourceSiteId:'MOAUM-SITE-A'});pendingTransfers.delete(transferId);state.transferSessions=state.transferSessions.filter(x=>x.transferId!==transferId);await persist();return duplicate;}
  const previous=state.snapshots[0]||null;
  let materialized;
  let parentSnapshotId=null;
  let sequence=Number(payload.sequence||tx.meta.sequence||1);
  if(kind==='FULL') {
    if(sequence<1) throw new Error('Full backup sequence is invalid');
    materialized=payload.data;
  } else {
    const parent=snapshotById(payload.parentSnapshotId||tx.meta.parentSnapshotId);
    validateIncrementalEnvelope({backupType:'INCREMENTAL',sequence,parentSnapshotId:payload.parentSnapshotId||tx.meta.parentSnapshotId,changes:payload.changes},parent);
    if(!previous || previous.id!==parent.id) throw new Error('Incremental backup parent must be the latest committed recovery point');
    const base=await materializeSnapshot(parent);
    materialized=applyIncremental(base.data,payload.changes);
    parentSnapshotId=parent.id;
  }
  if(!Array.isArray(materialized.assets)||!Array.isArray(materialized.backupJobs)||!Array.isArray(materialized.users)) throw new Error('Materialized recovery state is missing required MOAUM collections');
  const monitoring = monitoringSummary(payload.__moaumMonitoring);
  const snap={id:id('SNP-'),sourceSiteId:'MOAUM-SITE-A',createdAt:payload.snapshotAt&&Number.isFinite(Date.parse(payload.snapshotAt))?new Date(payload.snapshotAt).toISOString():now(),receivedAt:now(),kind,parentSnapshotId,sequence,sourceGeneration:payload.sourceGeneration||materialized.updatedAt||null,sourceVersion:payload.version||'unknown',schemaVersion:payload.schemaVersion,recoveryPackage:payload.recoveryPackage||{type:'APPLICATION_STATE_ONLY',databaseIncluded:false,monitoringIncluded:false},monitoring,compressedBytes:compressed.length,logicalBytes:rawBytes,storedBytes:0,chunkCount:chunks.length,uniqueChunks:chunks.length,manifestDigest:sha(compressed),verified:true,verification:'Manifest SHA-256 + AES-256-GCM object authentication verified',collections:Object.fromEntries(Object.entries(materialized).map(([k,v])=>[k,Array.isArray(v)?v.length:(v&&typeof v==='object'?Object.keys(v).length:1)])),chunks};
  const uniqueIds=[...new Set(chunks.map(c=>c.objectId))];let referencedBytes=0;for(const objectId of uniqueIds){referencedBytes+=(await fs.stat(path.join(OBJECT_DIR,`${objectId}.mob`))).size;}snap.storedBytes=referencedBytes;snap.uniqueChunks=uniqueIds.length;
  state.snapshots.unshift(snap);state.recordIndexes[snap.id]=encodeRecordIndex(buildRecordIndex(snap.id,materialized));state.transfers.unshift({id:transferId,snapshotId:snap.id,startedAt:new Date(tx.createdAt).toISOString(),completedAt:now(),status:'VERIFIED',kind,sequence,bytes:tx.receivedBytes,uniqueChunks:uniqueIds.length,sourceSiteId:'MOAUM-SITE-A'});state.transfers=state.transfers.slice(0,2000);
  audit('SNAPSHOT_RECEIVED','SITE-A',`${snap.id}: ${kind}, sequence ${sequence}, ${chunks.length} chunks, ${compressed.length} compressed bytes`);pendingTransfers.delete(transferId);state.transferSessions=state.transferSessions.filter(x=>x.transferId!==transferId);await persist();return snap;
}

async function loadSnapshotBytes(snapshot) {
  const parts=[];
  for(const ch of snapshot.chunks){const blob=await fs.readFile(path.join(OBJECT_DIR,`${ch.objectId}.mob`));const part=decrypt(blob,ch.objectId);if(sha(part)!==ch.sha256)throw new Error(`Chunk integrity check failed: ${ch.objectId}`);parts.push(part);}
  const out=Buffer.concat(parts);if(sha(out)!==snapshot.manifestDigest)throw new Error('Reconstructed snapshot digest does not match manifest');return out;
}
async function materializeSnapshot(snapshot) {
  const chain=[];let current=snapshot;const seen=new Set();
  while(current){if(seen.has(current.id))throw new Error('Recovery chain contains a cycle');seen.add(current.id);chain.unshift(current);current=current.parentSnapshotId?snapshotById(current.parentSnapshotId):null;if(chain.length>10000)throw new Error('Recovery chain exceeds the supported depth');}
  if(!chain.length)throw new Error('Recovery chain is empty');
  let data=null;let payloadMeta=null;
  for(const point of chain){const gz=await loadSnapshotBytes(point);const validated=validateSnapshotPayload(gz);const parsed=validated.data;payloadMeta=parsed;if(validated.kind==='FULL'){data=clone(parsed.data);if(point.kind==='INCREMENTAL'&&!point.parentSnapshotId){point.legacyKind='INCREMENTAL_LABELLED_FULL';point.kind='FULL';point.sequence=Number(point.sequence||1);}}else {if(!data)throw new Error('Recovery chain has no full baseline');data=applyIncremental(data,parsed.changes);}}
  if(!data)throw new Error('Recovery chain has no valid full baseline');
  return {siteId:'MOAUM-SITE-A',schemaVersion:1,backupType:'FULL',sequence:snapshot.sequence||1,snapshotAt:snapshot.createdAt,version:snapshot.sourceVersion,data,recoveryPackage:payloadMeta?.recoveryPackage||{type:'APPLICATION_STATE_ONLY',databaseIncluded:false},__moaumMonitoring:payloadMeta?.__moaumMonitoring||null};
}

async function restoreSnapshot(snapshot,selectedCollections=null) {
  const data=await materializeSnapshot(snapshot);const source=data.data;
  const all=Object.keys(source).filter(k=>Array.isArray(source[k])|| (source[k]&&typeof source[k]==='object'));
  const blocked=new Set(['sessions','users','auditLogs','auditMeta','settings','system','tokens','secrets']);
  const chosen=selectedCollections?.length?selectedCollections:all.filter(k=>!blocked.has(k));
  if(chosen.some(k=>blocked.has(k)||!Object.hasOwn(source,k)))throw new Error('Restore selection includes a protected or unavailable collection');
  const result={};for(const k of chosen)result[k]=source[k];
  const job={id:id('RST-'),snapshotId:snapshot.id,destination:'SITE_B_RECOVERY_WORKSPACE',status:'VERIFIED',createdAt:now(),collections:chosen.map(k=>({name:k,records:Array.isArray(result[k])?result[k].length:Object.keys(result[k]||{}).length})),file:null};
  const file=path.join(RESTORE_DIR,`${job.id}.json`);await atomicJson(file,{siteId:SITE_ID,sourceSiteId:'MOAUM-SITE-A',snapshotId:snapshot.id,restoredAt:job.createdAt,collections:result});job.file=path.basename(file);
  state.restoreJobs.unshift(job);audit('RESTORE_STAGED','SITE-B-ADMIN',`${snapshot.id} staged in isolated recovery workspace (${chosen.join(', ')})`);await persist();return job;
}
async function cleanupRetention(){
  const keepIds=selectRetentionSnapshotIds(state.snapshots,state.retentionDays);
  const keep=state.snapshots.filter(x=>keepIds.has(x.id));
  const removed=state.snapshots.length-keep.length;
  state.snapshots=keep;
  const referenced=new Set(keep.flatMap(s=>s.chunks.map(c=>c.objectId)));for(const tx of pendingTransfers.values())for(const chunk of tx.meta.chunks||[])referenced.add(chunk.id);let deletedObjects=0;
  for(const name of await fs.readdir(OBJECT_DIR)){if(name.endsWith('.mob')&&!referenced.has(name.slice(0,-4))){await fs.rm(path.join(OBJECT_DIR,name),{force:true});deletedObjects++;}}
  if(removed||deletedObjects){audit('RETENTION_APPLIED','SITE-B-ADMIN',`${removed} snapshot(s), ${deletedObjects} unreferenced encrypted object(s) removed; in-window recovery points and chain baselines preserved`);await persist();}
  return{removedSnapshots:removed,deletedObjects,retainedSnapshots:keep.length,chainDependenciesPreserved:true};
}

async function probeSiteA() {
  const monitor=state.monitoring.siteA;const started=Date.now();
  if(!SITE_A_RESTORE_TOKEN||SITE_A_RESTORE_TOKEN.startsWith('REPLACE_')){monitor.status='NOT_CONFIGURED';monitor.lastCheckedAt=now();monitor.error='SITE_A_RESTORE_TOKEN is not configured';await persist();return monitor;}
  try {
    const response=await fetch(new URL('/api/v1/offsite/peer/health',SITE_A_URL),{signal:AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),redirect:'error',headers:{accept:'application/json',authorization:`Bearer ${SITE_A_RESTORE_TOKEN}`}});
    if(response.status===401||response.status===403){monitor.status='AUTHENTICATION_FAILED';monitor.consecutiveFailures=(monitor.consecutiveFailures||0)+1;monitor.lastCheckedAt=now();monitor.latencyMs=Date.now()-started;monitor.error='Site A rejected the Site B monitor credential';if(!state.incidents.some(x=>x.source==='SITE_A_AUTH'&&x.status!=='RESOLVED')){state.incidents.unshift({id:id('INC-'),at:now(),severity:'HIGH',source:'SITE_A_AUTH',title:'Site A peer authentication failed',detail:monitor.error,status:'OPEN',acknowledgedAt:null,resolvedAt:null});}state.heartbeatEvents.unshift({id:id('HBT-'),at:now(),event:'AUTHENTICATION_FAILED',status:monitor.status,error:monitor.error});audit('SITE_A_AUTHENTICATION_FAILED','MONITOR',monitor.error,'FAILURE');await persist();return monitor;}
    if(!response.ok)throw new Error(`Site A authenticated health endpoint returned HTTP ${response.status}`);
    const body=await response.json();if(body.siteId!=='MOAUM-SITE-A'||body.status!=='ok')throw new Error('Site A peer identity or health response is invalid');
    const previous=monitor.status;monitor.status='CONNECTED';monitor.consecutiveFailures=0;monitor.lastCheckedAt=now();monitor.lastSuccessAt=monitor.lastCheckedAt;monitor.latencyMs=Date.now()-started;monitor.error=null;
    if(previous==='UNREACHABLE'||previous==='DEGRADED'||previous==='AUTHENTICATION_FAILED'){state.heartbeatEvents.unshift({id:id('HBT-'),at:now(),event:'RECONNECTED',status:'CONNECTED',latencyMs:monitor.latencyMs});audit('SITE_A_RECONNECTED','MONITOR','Site A authenticated peer health recovered');}
  } catch(error) {
    monitor.consecutiveFailures=(monitor.consecutiveFailures||0)+1;monitor.lastCheckedAt=now();monitor.latencyMs=null;monitor.error=String(error.message||error).slice(0,300);
    if(monitor.consecutiveFailures>=3&&monitor.status!=='UNREACHABLE') {monitor.status='UNREACHABLE';const incident={id:id('INC-'),at:now(),severity:'CRITICAL',source:'SITE_A',title:'Site A is unreachable',detail:monitor.error,status:'OPEN',acknowledgedAt:null,resolvedAt:null};state.incidents.unshift(incident);state.heartbeatEvents.unshift({id:id('HBT-'),at:now(),event:'UNREACHABLE',status:'UNREACHABLE',failures:monitor.consecutiveFailures,error:monitor.error});audit('SITE_A_UNREACHABLE','MONITOR',monitor.error,'FAILURE');}
    else if(monitor.status==='CONNECTED')monitor.status='DEGRADED';
  }
  state.heartbeatEvents=state.heartbeatEvents.slice(0,5000);state.incidents=state.incidents.slice(0,2000);await persist();return monitor;
}

function safeCollectionName(name){return /^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(name)&&!['sessions','sessionStore','tokens','accessTokens','refreshTokens','secrets','privateKeys','passwords','passwordHash','mfaSecrets','credentials','userCredentials','accountSecrets','auditMeta','auditLogs','users','settings','system','databaseMetrics'].includes(name);}
function safeRecord(value,{includePersonal=false}={}){if(Array.isArray(value))return value.map(v=>safeRecord(v,{includePersonal}));if(value&&typeof value==='object'){const out={};for(const [k,v] of Object.entries(value)){if(/password|secret|token|private.?key|session|credential/i.test(k))continue;if(!includePersonal&&/address|email|phone|mobile|date.?of.?birth|\bdob\b|national.?id|passport|bank|account.?number|next.?of.?kin/i.test(k)){out[k]='[REDACTED]';continue;}out[k]=safeRecord(v,{includePersonal});}return out;}return value;}
function canViewPersonalRecords(user,collection){return ['ADMIN','OPERATOR'].includes(user?.role)&&/^(staff|employees|personnel)$/i.test(collection);}
function searchableText(value){return JSON.stringify(safeRecord(value,{includePersonal:true})).toLowerCase();}
function recordsFrom(data,collection){const value=data[collection];if(Array.isArray(value))return value;if(value&&typeof value==='object')return Object.entries(value).map(([id,row])=>row&&typeof row==='object'?{id,...row}:{id,value:row});return value===undefined?[]:[{id:collection,value}];}
function buildRecordIndex(snapshotId,data){
  const entries=[];const collections={};
  for(const [name,value] of Object.entries(data)){
    if(!safeCollectionName(name))continue;
    const rows=recordsFrom(data,name);collections[name]=rows.length;
    for(let i=0;i<rows.length;i++){
      const row=rows[i];const recordId=String(row?.id??row?.key??i);
      entries.push({collection:name,recordId,searchText:searchableText(row),modifiedAt:row?.updatedAt||row?.modifiedAt||null});
    }
  }
  return {snapshotId,builtAt:now(),recordCount:entries.length,collections,entries};
}
function encodeRecordIndex(index){return {encrypted:true,algorithm:'AES-256-GCM',builtAt:index.builtAt,recordCount:index.recordCount,collections:index.collections,data:encrypt(Buffer.from(JSON.stringify(index)),`record-index:${index.snapshotId}`).toString('base64')};}
function decodeRecordIndex(snapshotId,stored){if(!stored?.encrypted)return stored;const plain=decrypt(Buffer.from(stored.data,'base64'),`record-index:${snapshotId}`);return JSON.parse(plain.toString('utf8'));}
async function ensureRecordIndex(snapshotId,data){
  const stored=state.recordIndexes[snapshotId];if(!stored){const index=buildRecordIndex(snapshotId,data);state.recordIndexes[snapshotId]=encodeRecordIndex(index);await persist();return index;}
  if(!stored.encrypted){const legacy=stored;state.recordIndexes[snapshotId]=encodeRecordIndex(legacy);await persist();return legacy;}
  return decodeRecordIndex(snapshotId,stored);
}


function snapshotById(sid){return state.snapshots.find(x=>x.id===sid)||null;}
function monitoringSummary(monitoring) {
  if (!monitoring || monitoring.format !== 'MOAUM-MONITORING-SNAPSHOT-1') return { available: false, format: null, capturedAt: null, domains: [], counts: {} };
  const application = monitoring.applicationObservability?.requestBuckets || monitoring.requestHistoryRaw || [];
  const database = monitoring.databaseSamples || [];
  const databaseHistory = monitoring.databaseHistory || [];
  const network = monitoring.hostNetwork?.history || [];
  const assets = monitoring.assetTelemetry || [];
  const domains = [];
  if (application.length || monitoring.applicationObservability) domains.push('application');
  if (database.length || databaseHistory.length || monitoring.database) domains.push('database');
  if (network.length || monitoring.hostNetwork) domains.push('network');
  if (assets.length) domains.push('infrastructure');
  return { available: true, format: monitoring.format, capturedAt: monitoring.capturedAt || null, captureWindow: monitoring.captureWindow || {}, domains, counts: { applicationBuckets: application.length, databaseSamples: database.length, databaseHistoryBuckets: databaseHistory.length, networkSamples: network.length, monitoredAssets: assets.length, assetSamples: assets.reduce((n, a) => n + (Array.isArray(a.history) ? a.history.length : 0), 0) } };
}
function monitoringCsvRows(monitoring) {
  const rows = [];
  const add = (domain, source, timestamp, metric, value, unit = '', assetId = '', assetName = '') => {
    if (value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value))) return;
    rows.push([domain, source, timestamp instanceof Date ? timestamp.toISOString() : String(timestamp ?? ''), metric, value, unit, assetId, assetName]);
  };
  const app = monitoring?.applicationObservability?.requestBuckets || monitoring?.requestHistoryRaw || [];
  for (const b of app) {
    const at = new Date(Number(b.at)).toISOString();
    add('application','request-bucket',at,'requests',b.count,'count');
    add('application','request-bucket',at,'server-errors',b.errors,'count');
    if (Number(b.latencyCount) > 0) add('application','request-bucket',at,'average-latency-ms',Number(b.latencyTotal) / Number(b.latencyCount),'ms');
    add('application','request-bucket',at,'max-latency-ms',b.latencyMax,'ms');
  }
  for (const b of monitoring?.databaseSamples || []) {
    const at = new Date(Number(b.t)).toISOString();
    add('database','database-sample',at,'database-file-bytes',b.fileBytes,'bytes');
    add('database','database-sample',at,'record-count',b.recordCount,'records');
    add('database','database-sample',at,'collection-count',b.collectionCount,'collections');
  }
  for (const b of monitoring?.databaseHistory || []) {
    const at = new Date(Number(b.t)).toISOString();
    for (const metric of ['cpu','memory','disk','latency','network','availability']) add('database','database-history',at,metric,b[metric],({cpu:'%',memory:'%',disk:'%',availability:'%',network:'KB/s',latency:'ms'})[metric]||'');
  }
  for (const sample of monitoring?.hostNetwork?.history || []) {
    const at = sample.timestamp || '';
    for (const [iface, counters] of Object.entries(sample.interfaces || {})) {
      for (const [metric, value] of Object.entries(counters || {})) add('network',`interface:${iface}`,at,metric,value,metric.toLowerCase().includes('bytes')?'bytes':'count');
    }
    for (const [iface, rates] of Object.entries(sample.rates || {})) {
      for (const [metric, value] of Object.entries(rates || {})) add('network',`interface:${iface}`,at,metric,value,metric.toLowerCase().includes('bytes')?'bytes/s':'packets/s');
    }
  }
  for (const asset of monitoring?.assetTelemetry || []) {
    for (const sample of asset.history || []) {
      const at = new Date(Number(sample.t)).toISOString();
      for (const metric of ['cpu','memory','disk','network','latency','availability']) add('infrastructure',asset.telemetrySource || 'asset-history',at,metric,sample[metric],({cpu:'%',memory:'%',disk:'%',availability:'%',network:'KB/s',latency:'ms'})[metric]||'',asset.assetId,asset.name);
      add('infrastructure',asset.telemetrySource || 'asset-history',at,'status',sample.status,'',asset.assetId,asset.name);
    }
  }
  return rows;
}
function csvCell(value) { let text = String(value ?? ''); if (typeof value === 'string' && /^[=+@\-\t\r]/.test(text)) text = `'${text}`; return `"${text.replace(/"/g,'""')}"`; }
async function requestHandler(req,res){
  const url=new URL(req.url,'http://localhost');
  if(PROD){const remote=req.socket.remoteAddress||'';const loopback=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(remote);if(!loopback&&remote!==TRUSTED_PROXY_IP)return fail(res,403,'UNTRUSTED_PROXY','Remote Site B traffic must arrive from the configured trusted HTTPS proxy');if(req.headers['x-forwarded-proto']!=='https')return fail(res,400,'HTTPS_REQUIRED','Site B requires HTTPS at the trusted reverse proxy');}
  try {
    if(req.method==='GET'&&url.pathname==='/healthz')return send(res,200,{status:'ok',siteId:SITE_ID,version:APP_VERSION,uptimeSeconds:Math.round(process.uptime())});
    if(req.method==='GET'&&url.pathname==='/api/public-config')return send(res,200,{siteAUrl:SITE_A_URL,siteBId:SITE_ID});
    if(url.pathname.startsWith('/api/')){const ip=req.socket.remoteAddress||'unknown';const row=apiHits.get(ip)||{count:0,at:Date.now()};if(Date.now()-row.at>60_000){row.count=0;row.at=Date.now();}row.count++;apiHits.set(ip,row);if(row.count>600)return fail(res,429,'RATE_LIMITED','API request rate limit exceeded.');}
    if(req.method==='GET'&&url.pathname==='/api/v1/peer/identity'){if(!peerAuth(req,res))return;return send(res,200,{siteId:SITE_ID,role:'OFFSITE',apiVersion:'v1',capabilities:['incremental-chunks','aes-256-gcm','snapshot-inventory','restore-workspace','site-a-export','archived-monitoring','monitoring-csv-export'],serverTime:now()});}
    if(req.method==='GET'&&url.pathname==='/api/v1/peer/storage'){if(!peerAuth(req,res))return;const physical=await measureStorage();const usage=await folderUsage(OBJECT_DIR);return send(res,200,{physical,usedBytes:usage.bytes,storagePoolHealth:physical.utilizationPercent>=90?'CRITICAL':physical.utilizationPercent>=80?'DEGRADED':'HEALTHY',lastSyncAt:state.snapshots[0]?.receivedAt||null,queueDepth:0,recoveryPoints:state.snapshots.length});}
    if(req.method==='GET'&&url.pathname==='/api/v1/peer/snapshots'){if(!peerAuth(req,res))return;return send(res,200,{items:state.snapshots.map(({chunks,...x})=>x),total:state.snapshots.length});}
    if(req.method==='GET'&&url.pathname==='/api/v1/peer/health'){if(!peerAuth(req,res))return;return send(res,200,{siteId:SITE_ID,status:'ok',monitoring:state.monitoring.siteA,lastBackupAt:state.snapshots[0]?.receivedAt||null});}
    if(req.method==='POST'&&url.pathname==='/api/v1/peer/snapshots/init'){if(!peerAuth(req,res))return;const meta=await readJson(req,2*1024*1024);if(meta.sourceSiteId!=='MOAUM-SITE-A')return fail(res,403,'SOURCE_NOT_ALLOWED','Only the enrolled MOAUM Site A identity can replicate.');return send(res,201,await beginTransfer(meta));}
    if(req.method==='PUT'&&url.pathname.match(/^\/api\/v1\/peer\/snapshots\/[^/]+\/chunks\/[a-f0-9]{64}$/)){if(!peerAuth(req,res))return;const parts=url.pathname.split('/');const transferId=decodeURIComponent(parts[5]),chunkId=parts[7];const bytes=await readBytes(req,CHUNK_SIZE);return send(res,200,await acceptChunk(transferId,chunkId,bytes));}
    if(req.method==='POST'&&url.pathname.match(/^\/api\/v1\/peer\/snapshots\/[^/]+\/commit$/)){if(!peerAuth(req,res))return;const transferId=decodeURIComponent(url.pathname.split('/')[5]);const proof=await readJson(req,16*1024);const tx=pendingTransfers.get(transferId);if(!tx){const prior=state.transfers.find(x=>x.id===transferId);if(prior){const snap=snapshotById(prior.snapshotId);if(snap)return send(res,201,{snapshotId:snap.id,kind:snap.kind,verified:snap.verified,manifestDigest:snap.manifestDigest,compressedBytes:snap.compressedBytes,logicalBytes:snap.logicalBytes,storedBytes:snap.storedBytes,chunkCount:snap.chunkCount,receivedAt:snap.receivedAt});}return fail(res,404,'TRANSFER_NOT_FOUND','Transfer session not found');}const expected=crypto.createHmac('sha256',PEER_TOKEN).update(`COMMIT:${transferId}:${tx.meta.sha256}`).digest('hex');if(!proof.signature||!safeEqual(proof.signature,expected))return fail(res,401,'INVALID_COMMIT_SIGNATURE','Transfer commit signature is invalid');try{const snap=await commitTransfer(transferId);return send(res,201,{snapshotId:snap.id,kind:snap.kind,verified:snap.verified,manifestDigest:snap.manifestDigest,compressedBytes:snap.compressedBytes,logicalBytes:snap.logicalBytes,storedBytes:snap.storedBytes,chunkCount:snap.chunkCount,receivedAt:snap.receivedAt});}catch(error){if(/prohibited credential|snapshot identity|schema validation|missing core MOAUM|incremental change set|parent recovery point|sequence is not contiguous|materialized recovery state|SHA-256 mismatch|integrity failure|unsupported backup type|backup envelope/i.test(error.message)){state.rejectedTransfers.unshift({id:transferId,at:now(),sourceSiteId:'MOAUM-SITE-A',manifestDigest:tx.meta.sha256,reason:String(error.message).slice(0,500)});state.rejectedTransfers=state.rejectedTransfers.slice(0,1000);pendingTransfers.delete(transferId);state.transferSessions=state.transferSessions.filter(x=>x.transferId!==transferId);audit('TRANSFER_REJECTED','SITE-A',`${transferId}: ${error.message}`,'FAILURE');await persist();}throw error;}}
    if(req.method==='GET'&&url.pathname.startsWith('/api/v1/peer/snapshots/')&&url.pathname.endsWith('/export')){if(!peerAuth(req,res))return;const sid=decodeURIComponent(url.pathname.split('/')[5]);const snap=snapshotById(sid);if(!snap)return fail(res,404,'SNAPSHOT_NOT_FOUND','Snapshot not found');const full=await materializeSnapshot(snap);const gz=zlib.gzipSync(Buffer.from(JSON.stringify(full)),{level:zlib.constants.Z_BEST_COMPRESSION});res.writeHead(200,{'content-type':'application/gzip','content-encoding':'identity','content-disposition':`attachment; filename="${sid}.json.gz"`,'x-moaum-manifest-digest':snap.manifestDigest,'x-moaum-recovery-point':snap.id,'cache-control':'no-store','x-content-type-options':'nosniff'});return res.end(gz);}

    if(req.method==='POST'&&url.pathname==='/api/auth/login'){
      const b=await readJson(req,16*1024);const ip=req.socket.remoteAddress||'unknown';const row=loginAttempts.get(ip)||{count:0,at:Date.now()};if(Date.now()-row.at>WINDOW_MS){row.count=0;row.at=Date.now();}if(row.count>=8)return fail(res,429,'LOGIN_RATE_LIMIT','Too many attempts; wait 15 minutes.');
      const user=admins.find(x=>x.email===String(b.email||'').toLowerCase()&&!x.disabled);if(!user||!(await checkPassword(String(b.password||''),user))){row.count++;loginAttempts.set(ip,row);audit('LOGIN_FAILED',String(b.email||'unknown'),'Invalid Site B credentials','FAILURE');await persist();return fail(res,401,'INVALID_CREDENTIALS','Email or password is incorrect.');}
      loginAttempts.delete(ip);const token=crypto.randomBytes(32).toString('base64url');sessions.set(token,{user:publicAdmin(user),expires:Date.now()+12*3600_000});audit('LOGIN',user.email,'Independent Site B administrator login');await persist();return send(res,200,{user:publicAdmin(user)},{'set-cookie':`${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${PROD?'; Secure':''}`});
    }
    if(req.method==='POST'&&url.pathname==='/api/auth/logout'){const s=session(req);if(s)audit('LOGOUT',s.user.email,'Administrator signed out');const token=cookie(req);if(token)sessions.delete(token);await persist();return send(res,200,{ok:true},{'set-cookie':`${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${PROD?'; Secure':''}`});}
    if(req.method==='POST'&&url.pathname==='/api/auth/change-password'){const s=requireAdmin(req,res);if(!s)return;const b=await readJson(req,16*1024);const user=admins.find(x=>x.id===s.user.id);if(!user||!(await checkPassword(String(b.currentPassword||''),user)))return fail(res,400,'WRONG_PASSWORD','Current password is incorrect');const next=String(b.newPassword||'');if(next.length<14||next===String(b.currentPassword||''))return fail(res,422,'WEAK_PASSWORD','Choose a different password with at least 14 characters');const salt=crypto.randomBytes(16),hash=await scrypt(next,salt,64);user.salt=salt.toString('hex');user.hash=hash.toString('hex');await atomicJson(ADMIN_FILE,admins);const token=cookie(req);for(const [key,value] of sessions)if(value.user.id===user.id&&key!==token)sessions.delete(key);audit('PASSWORD_CHANGED',user.email,'Site B administrator password changed');await persist();return send(res,200,{ok:true});}
    if(url.pathname.startsWith('/api/')){
      if(['POST','PUT','PATCH','DELETE'].includes(req.method)&&url.pathname!=='/api/auth/login') { const origin=req.headers.origin; if(!origin || new URL(origin).host!==req.headers.host) return fail(res,403,'ORIGIN_REJECTED','Cross-origin state changes are not permitted.'); }
      const s=requireAdmin(req,res);if(!s)return;
      if(req.method==='GET'&&url.pathname==='/api/auth/me')return send(res,200,{user:s.user});
      if(req.method==='GET'&&url.pathname==='/api/overview'){
        const physical=await measureStorage(),usage=await folderUsage(OBJECT_DIR),latest=state.snapshots[0]||null;
        return send(res,200,{site:{...state.site,id:SITE_ID,health:'RUNNING',updatedAt:state.updatedAt,retentionDays:state.retentionDays,siteAStatus:state.monitoring.siteA.status},host:{uptimeSeconds:os.uptime(),cpuCount:os.cpus().length,loadAverage:process.platform==='win32'?null:os.loadavg(),totalMemoryBytes:os.totalmem(),freeMemoryBytes:os.freemem(),memoryUsedPercent:Math.round((1-os.freemem()/os.totalmem())*1000)/10},storage:{...physical,objectBytes:usage.bytes,objectFiles:usage.files},replication:{snapshotCount:state.snapshots.length,latestSnapshot:latest,lastSyncAt:latest?.receivedAt||null,rpoAgeSeconds:latest?Math.max(0,Math.floor((Date.now()-Date.parse(latest.createdAt))/1000)):null,queueDepth:pendingTransfers.size,uniqueChunkCount:new Set(state.snapshots.flatMap(x=>x.chunks.map(c=>c.objectId))).size,incrementalCount:state.snapshots.filter(x=>x.kind==='INCREMENTAL').length,fullCount:state.snapshots.filter(x=>x.kind==='FULL').length},recoveryMetrics:{lastValidation:state.recoveryTests[0]||null},restoreJobs:state.restoreJobs.slice(0,10),restoreRequests:state.restoreRequests.slice(0,10),transfers:state.transfers.slice(0,10),monitoring:state.monitoring});
      }
      if(req.method==='GET'&&url.pathname==='/api/settings')return send(res,200,{retentionDays:state.retentionDays,replicationIntervalMinutes:5,siteId:SITE_ID});
      if(req.method==='PUT'&&url.pathname==='/api/settings'){if(s.user.role!=='ADMIN')return fail(res,403,'FORBIDDEN','Only a Site B administrator can change retention policy');const b=await readJson(req,16*1024);const days=Number(b.retentionDays);if(!Number.isInteger(days)||days<1||days>3650)return fail(res,422,'INVALID_RETENTION','Retention must be an integer from 1 to 3650 days');state.retentionDays=days;audit('RETENTION_POLICY_UPDATED',s.user.email,`Retention set to ${days} days`);await persist();return send(res,200,{retentionDays:days});}
      if(req.method==='POST'&&url.pathname==='/api/retention/run'){if(s.user.role!=='ADMIN')return fail(res,403,'FORBIDDEN','Only a Site B administrator can run retention cleanup');const r=await cleanupRetention();audit('RETENTION_RUN',s.user.email,JSON.stringify(r));await persist();return send(res,200,r);}
      if(req.method==='GET'&&url.pathname==='/api/admins'){if(s.user.role!=='ADMIN')return fail(res,403,'FORBIDDEN','Only Site B administrators can view account administration');return send(res,200,{items:admins.map(publicAdmin)});}
      if(req.method==='POST'&&url.pathname.match(/^\/api\/admins\/[^/]+\/disable$/)){if(s.user.role!=='ADMIN')return fail(res,403,'FORBIDDEN','Only a Site B administrator can manage accounts');const uid=decodeURIComponent(url.pathname.split('/')[3]);const user=admins.find(x=>x.id===uid);if(!user)return fail(res,404,'NOT_FOUND','Account not found');if(user.id===s.user.id)return fail(res,409,'SELF_DISABLE','You cannot disable your own active session');if(user.role==='ADMIN'&&!user.disabled&&admins.filter(x=>x.role==='ADMIN'&&!x.disabled).length<=1)return fail(res,409,'LAST_ADMIN','At least one active Site B administrator must remain');user.disabled=true;for(const [key,value] of sessions)if(value.user.id===user.id)sessions.delete(key);await atomicJson(ADMIN_FILE,admins);audit('SITE_B_ACCOUNT_DISABLED',s.user.email,user.email);await persist();return send(res,200,{ok:true});}
      if(req.method==='POST'&&url.pathname==='/api/admins'){if(s.user.role!=='ADMIN')return fail(res,403,'FORBIDDEN','Only a Site B administrator can create accounts');const b=await readJson(req,16*1024);const email=String(b.email||'').toLowerCase();const name=String(b.name||'').trim();const password=String(b.password||'');const role=['ADMIN','OPERATOR','AUDITOR','VIEWER'].includes(b.role)?b.role:'VIEWER';if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||name.length<2||password.length<14)return fail(res,422,'INVALID_ADMIN','Provide a valid email, name and password of at least 14 characters');if(admins.some(a=>a.email===email))return fail(res,409,'EMAIL_EXISTS','That Site B account already exists');const salt=crypto.randomBytes(16),hash=await scrypt(password,salt,64);const user={id:id('USR-'),email,name,role,salt:salt.toString('hex'),hash:hash.toString('hex'),createdAt:now(),disabled:false};admins.push(user);await atomicJson(ADMIN_FILE,admins);audit('SITE_B_ACCOUNT_CREATED',s.user.email,`${email} (${role})`);await persist();return send(res,201,publicAdmin(user));}
      if(req.method==='GET'&&url.pathname==='/api/monitoring')return send(res,200,{siteA:state.monitoring.siteA,siteB:{status:'RUNNING',uptimeSeconds:Math.round(process.uptime()),memory:process.memoryUsage(),cpuCount:os.cpus().length},heartbeatEvents:state.heartbeatEvents.slice(0,100),incidents:state.incidents.slice(0,100)});
      if(req.method==='POST'&&url.pathname==='/api/monitoring/probe'){if(!['ADMIN','OPERATOR'].includes(s.user.role))return fail(res,403,'FORBIDDEN','Your role cannot trigger a Site A probe');const result=await probeSiteA();audit('MANUAL_SITE_A_PROBE',s.user.email,`Site A status ${result.status}`);await persist();return send(res,200,result);}
      if(req.method==='GET'&&url.pathname==='/api/incidents')return send(res,200,{items:state.incidents});
      if(req.method==='POST'&&url.pathname.match(/^\/api\/incidents\/[^/]+\/acknowledge$/)){if(!['ADMIN','OPERATOR'].includes(s.user.role))return fail(res,403,'FORBIDDEN','Your role cannot acknowledge incidents');const iid=decodeURIComponent(url.pathname.split('/')[3]);const incident=state.incidents.find(x=>x.id===iid);if(!incident)return fail(res,404,'NOT_FOUND','Incident not found');incident.acknowledgedAt=now();incident.acknowledgedBy=s.user.email;incident.status='ACKNOWLEDGED';audit('INCIDENT_ACKNOWLEDGED',s.user.email,iid);await persist();return send(res,200,incident);}
      if(req.method==='GET'&&url.pathname==='/api/recovery-points')return send(res,200,{items:state.snapshots.map(({chunks,...x})=>x),total:state.snapshots.length});
      if(req.method==='GET'&&url.pathname==='/api/replication/jobs')return send(res,200,{items:state.transfers.slice(0,500),pending:pendingTransfers.size});
      if(req.method==='GET'&&url.pathname==='/api/replication/rejected')return send(res,200,{items:state.rejectedTransfers.slice(0,200)});
      if(req.method==='POST'&&url.pathname.match(/^\/api\/snapshots\/[^/]+\/verify$/)){const sid=decodeURIComponent(url.pathname.split('/')[3]);const snap=snapshotById(sid);if(!snap)return fail(res,404,'NOT_FOUND','Recovery point not found');const full=await materializeSnapshot(snap);const index=await ensureRecordIndex(sid,full.data);snap.verified=true;snap.lastVerifiedAt=now();snap.recordCount=index.recordCount;audit('RECOVERY_POINT_VERIFIED',s.user.email,sid);await persist();return send(res,200,{ok:true,snapshotId:sid,verified:true,recordCount:index.recordCount,verifiedAt:snap.lastVerifiedAt});}
      if(req.method==='POST'&&url.pathname==='/api/recovery-tests'){if(!['ADMIN','OPERATOR'].includes(s.user.role))return fail(res,403,'FORBIDDEN','Your role cannot run recovery tests');const b=await readJson(req,16*1024);const snap=snapshotById(String(b.snapshotId||state.snapshots[0]?.id||''));if(!snap)return fail(res,404,'NOT_FOUND','Recovery point not found');const started=Date.now();const full=await materializeSnapshot(snap);const index=await ensureRecordIndex(snap.id,full.data);const result={id:id('DRL-'),snapshotId:snap.id,status:'PASSED',startedAt:new Date(started).toISOString(),completedAt:now(),durationMs:Date.now()-started,recordCount:index.recordCount,manifestDigest:snap.manifestDigest};state.recoveryTests.unshift(result);state.recoveryTests=state.recoveryTests.slice(0,500);audit('RECOVERY_TEST_PASSED',s.user.email,`${snap.id}: ${result.recordCount} indexed records`);await persist();return send(res,201,result);}
      if(req.method==='GET'&&url.pathname==='/api/recovery-tests')return send(res,200,{items:state.recoveryTests});
      if(req.method==='GET'&&url.pathname==='/api/recovery-points/compare'){const from=snapshotById(String(url.searchParams.get('from')||'')),to=snapshotById(String(url.searchParams.get('to')||''));if(!from||!to)return fail(res,404,'NOT_FOUND','Both recovery points are required');const a=(await materializeSnapshot(from)).data,b=(await materializeSnapshot(to)).data;const diff={};for(const name of new Set([...Object.keys(a),...Object.keys(b)])){const count=(v)=>Array.isArray(v)?v.length:(v&&typeof v==='object'?Object.keys(v).length:1);if(JSON.stringify(a[name])!==JSON.stringify(b[name]))diff[name]={from:count(a[name]),to:count(b[name]),delta:count(b[name])-count(a[name])};}return send(res,200,{from:from.id,to:to.id,changedCollections:diff,totalChangedCollections:Object.keys(diff).length});}
      if(req.method==='GET'&&url.pathname==='/api/records'){const snapshotId=url.searchParams.get('snapshotId')||state.snapshots[0]?.id;const snap=snapshotById(snapshotId);if(!snap)return fail(res,404,'SNAPSHOT_NOT_FOUND','Verified recovery point not found');const full=await materializeSnapshot(snap);await ensureRecordIndex(snapshotId,full.data);const collection=url.searchParams.get('collection')||'';const query=String(url.searchParams.get('q')||'').trim().toLowerCase().slice(0,200);const page=Math.max(1,Number.parseInt(url.searchParams.get('page')||'1',10)||1);const pageSize=Math.min(100,Math.max(1,Number.parseInt(url.searchParams.get('pageSize')||'25',10)||25));if(collection&&!safeCollectionName(collection))return fail(res,403,'PROTECTED_COLLECTION','This collection is not available in the records explorer');if(collection){const index=await ensureRecordIndex(snapshotId,full.data);const hits=index.entries.filter(x=>x.collection===collection&&(!query||x.searchText.includes(query)));const ids=new Set(hits.map(x=>x.recordId));const rows=recordsFrom(full.data,collection).filter((x,i)=>ids.has(String(x?.id??x?.key??i)));const total=hits.length;return send(res,200,{snapshotId,collection,total,page,pageSize,indexed:true,indexBuiltAt:index.builtAt,items:rows.slice((page-1)*pageSize,page*pageSize).map(row=>safeRecord(row,{includePersonal:canViewPersonalRecords(s.user,collection)}))});}const collections=Object.entries(full.data).filter(([name])=>safeCollectionName(name)).map(([name,value])=>({name,count:Array.isArray(value)?value.length:(value&&typeof value==='object'?Object.keys(value).length:1)}));return send(res,200,{snapshotId,collections});}
      if(req.method==='GET'&&url.pathname==='/api/records/export.csv'){const snapshotId=url.searchParams.get('snapshotId')||state.snapshots[0]?.id,collection=url.searchParams.get('collection')||'';if(!safeCollectionName(collection))return fail(res,403,'PROTECTED_COLLECTION','This collection is not available for export');const snap=snapshotById(snapshotId);if(!snap)return fail(res,404,'NOT_FOUND','Recovery point not found');const full=await materializeSnapshot(snap);const rows=recordsFrom(full.data,collection).map(row=>safeRecord(row,{includePersonal:canViewPersonalRecords(s.user,collection)}));const keys=[...new Set(rows.flatMap(x=>x&&typeof x==='object'?Object.keys(x):['value']))];const csvCell=(v)=>{let x=String(v??'');if(/^[=+@\-\t\r]/.test(x))x="'"+x;return `"${x.replace(/"/g,'""')}"`;};const lines=[keys.map(csvCell).join(','),...rows.map(row=>keys.map(k=>csvCell(row?.[k])).join(','))];res.writeHead(200,{'content-type':'text/csv; charset=utf-8','content-disposition':`attachment; filename="${snapshotId}-${collection}.csv"`,'cache-control':'no-store','x-content-type-options':'nosniff'});return res.end(lines.join('\r\n'));}
      if(req.method==='GET'&&url.pathname.match(/^\/api\/records\/[^/]+\/[^/]+\/versions$/)){const parts=url.pathname.split('/');const collection=parts[3],recordId=decodeURIComponent(parts[4]);if(!safeCollectionName(collection))return fail(res,403,'PROTECTED_COLLECTION','This collection is not available in the records explorer');const target=snapshotById(String(url.searchParams.get('snapshotId')||state.snapshots[0]?.id||''));if(!target)return fail(res,404,'SNAPSHOT_NOT_FOUND','Recovery point not found');const chain=[];let point=target;const seen=new Set();while(point){if(seen.has(point.id))throw new Error('Recovery chain contains a cycle');seen.add(point.id);chain.unshift(point);point=point.parentSnapshotId?snapshotById(point.parentSnapshotId):null;}let data=null;let previous=null;const versions=[];for(const item of chain){const parsed=validateSnapshotPayload(await loadSnapshotBytes(item));if(parsed.kind==='FULL')data=clone(parsed.data.data);else data=applyIncremental(data,parsed.data.changes);const row=recordsFrom(data,collection).find((x,i)=>String(x?.id??x?.key??i)===recordId);if(JSON.stringify(row??null)!==JSON.stringify(previous??null)){versions.push({snapshotId:item.id,capturedAt:item.createdAt,kind:item.kind,deleted:!row,record:row?safeRecord(row,{includePersonal:canViewPersonalRecords(s.user,collection)}):null,manifestDigest:item.manifestDigest});previous=row??null;}}return send(res,200,{collection,recordId,versions:versions.slice(-100),total:versions.length});}
      if(req.method==='GET'&&url.pathname.match(/^\/api\/records\/[^/]+\/[^/]+$/)){const [, , ,collection,recordId]=url.pathname.split('/');if(!safeCollectionName(collection))return fail(res,403,'PROTECTED_COLLECTION','This collection is not available in the records explorer');const snapshotId=url.searchParams.get('snapshotId')||state.snapshots[0]?.id;const snap=snapshotById(snapshotId);if(!snap)return fail(res,404,'SNAPSHOT_NOT_FOUND','Verified recovery point not found');const full=await materializeSnapshot(snap);const row=recordsFrom(full.data,collection).find((x,i)=>String(x?.id??x?.key??i)===decodeURIComponent(recordId));if(!row)return fail(res,404,'RECORD_NOT_FOUND','Historical record not found');const includePersonal=canViewPersonalRecords(s.user,collection);if(/^(staff|employees|personnel)$/i.test(collection)&&!includePersonal)return fail(res,403,'PERSONAL_DATA_RESTRICTED','Staff personal records require an ADMIN or OPERATOR account');if(includePersonal){audit('STAFF_RECORD_VIEWED',s.user.email,`${collection}/${decodeURIComponent(recordId)} from ${snapshotId}`);await persist();}return send(res,200,{snapshotId,collection,record:safeRecord(row,{includePersonal})});}
      if(req.method==='GET'&&url.pathname==='/api/restore-requests')return send(res,200,{items:state.restoreRequests});
      if(req.method==='POST'&&url.pathname==='/api/restore-requests'){if(!['ADMIN','OPERATOR'].includes(s.user.role))return fail(res,403,'FORBIDDEN','Your role cannot request a restore');if(!SITE_A_RESTORE_TOKEN)return fail(res,503,'RESTORE_CHANNEL_NOT_CONFIGURED','Configure SITE_A_RESTORE_TOKEN before submitting a Site A restore request');const b=await readJson(req,64*1024);const snap=snapshotById(String(b.snapshotId||''));if(!snap||!snap.verified)return fail(res,404,'SNAPSHOT_NOT_FOUND','Verified recovery point not found');const collections=Array.isArray(b.collections)?[...new Set(b.collections.map(String))]:[];if(!collections.length||collections.length>100||collections.some(x=>!safeCollectionName(x)||!Object.hasOwn(snap.collections,x)))return fail(res,422,'INVALID_RESTORE_SCOPE','Select valid, available, non-protected collections');const requestId=id('REQ-');const request={requestId,sourceSiteId:SITE_ID,snapshotId:snap.id,manifestDigest:snap.manifestDigest,collections,reason:String(b.reason||'').trim().slice(0,1000),requestedBy:s.user.email,requestedAt:now()};if(request.reason.length<8)return fail(res,422,'RESTORE_REASON_REQUIRED','Provide a restore reason of at least 8 characters');const response=await fetch(new URL('/api/v1/offsite/restore-requests',SITE_A_URL),{method:'POST',headers:{authorization:`Bearer ${SITE_A_RESTORE_TOKEN}`,'content-type':'application/json',accept:'application/json'},body:JSON.stringify(request),signal:AbortSignal.timeout(15000),redirect:'error'});const body=await response.json().catch(()=>({}));if(!response.ok)throw Object.assign(new Error(body?.error?.message||`Site A rejected restore request (HTTP ${response.status})`),{status:502});const local={...request,siteARequestId:body.requestId||body.id||requestId,status:'AWAITING_APPROVAL',lastStatusCheckAt:null};state.restoreRequests.unshift(local);audit('SITE_A_RESTORE_REQUEST_SUBMITTED',s.user.email,`${local.siteARequestId}: ${snap.id}`);await persist();return send(res,201,local);}
      if(req.method==='POST'&&url.pathname.match(/^\/api\/restore-requests\/[^/]+\/sync$/)){const rid=decodeURIComponent(url.pathname.split('/')[3]);const item=state.restoreRequests.find(x=>x.requestId===rid);if(!item)return fail(res,404,'NOT_FOUND','Restore request not found');if(!SITE_A_RESTORE_TOKEN)return fail(res,503,'RESTORE_CHANNEL_NOT_CONFIGURED','Site A restore channel is not configured');const response=await fetch(new URL(`/api/v1/offsite/restore-requests/${encodeURIComponent(item.siteARequestId)}/status`,SITE_A_URL),{headers:{authorization:`Bearer ${SITE_A_RESTORE_TOKEN}`},signal:AbortSignal.timeout(10000),redirect:'error'});const body=await response.json().catch(()=>({}));if(!response.ok)throw Object.assign(new Error(body?.error?.message||`Site A status check failed (HTTP ${response.status})`),{status:502});item.status=body.status||item.status;item.lastStatusCheckAt=now();item.siteAResult=body.result||null;audit('RESTORE_REQUEST_STATUS_SYNC',s.user.email,`${rid}: ${item.status}`);await persist();return send(res,200,item);}
      if(req.method==='GET'&&url.pathname==='/api/snapshots')return send(res,200,{items:state.snapshots.map(({chunks,...x})=>x),total:state.snapshots.length});
      if(req.method==='GET'&&url.pathname.match(/^\/api\/snapshots\/[^/]+\/export$/)){const sid=decodeURIComponent(url.pathname.split('/')[3]);const snap=snapshotById(sid);if(!snap)return fail(res,404,'NOT_FOUND','Snapshot not found');const full=await materializeSnapshot(snap);const gz=zlib.gzipSync(Buffer.from(JSON.stringify(full)),{level:zlib.constants.Z_BEST_COMPRESSION});res.writeHead(200,{'content-type':'application/gzip','content-disposition':`attachment; filename=\"${sid}.json.gz\"`,'x-moaum-manifest-digest':snap.manifestDigest,'cache-control':'no-store'});return res.end(gz);}
      if(req.method==='GET'&&url.pathname.match(/^\/api\/snapshots\/[^/]+\/monitoring\/data$/)){if(!['ADMIN','OPERATOR','AUDITOR'].includes(s.user.role))return fail(res,403,'FORBIDDEN','Your role cannot inspect archived infrastructure telemetry');const sid=decodeURIComponent(url.pathname.split('/')[3]);const snap=snapshotById(sid);if(!snap)return fail(res,404,'NOT_FOUND','Snapshot not found');const gz=await loadSnapshotBytes(snap);const {data}=validateSnapshotPayload(gz);const monitoring=data.__moaumMonitoring;if(!monitoring)return fail(res,404,'MONITORING_NOT_FOUND','This recovery point does not contain archived monitoring history');audit('ARCHIVED_MONITORING_VIEWED',s.user.email,sid);await persist();return send(res,200,{snapshotId:sid,summary:monitoringSummary(monitoring),monitoring:safeRecord(monitoring)});}
      if(req.method==='GET'&&url.pathname.match(/^\/api\/snapshots\/[^/]+\/monitoring$/)){const sid=decodeURIComponent(url.pathname.split('/')[3]);const snap=snapshotById(sid);if(!snap)return fail(res,404,'NOT_FOUND','Snapshot not found');const gz=await loadSnapshotBytes(snap);const {data}=validateSnapshotPayload(gz);return send(res,200,monitoringSummary(data.__moaumMonitoring));}
      if(req.method==='GET'&&url.pathname.match(/^\/api\/snapshots\/[^/]+\/monitoring\.csv$/)){const sid=decodeURIComponent(url.pathname.split('/')[3]);const snap=snapshotById(sid);if(!snap)return fail(res,404,'NOT_FOUND','Snapshot not found');const gz=await loadSnapshotBytes(snap);const {data}=validateSnapshotPayload(gz);const monitoring=data.__moaumMonitoring;if(!monitoring)return fail(res,404,'MONITORING_NOT_FOUND','This recovery point does not contain archived monitoring history');const header=['domain','source','timestamp','metric','value','unit','assetId','assetName'];const lines=[header,...monitoringCsvRows(monitoring)].map(row=>row.map(csvCell).join(','));res.writeHead(200,{'content-type':'text/csv; charset=utf-8','content-disposition':`attachment; filename=\"${sid}-monitoring.csv\"`,'cache-control':'no-store','x-content-type-options':'nosniff'});return res.end(lines.join('\r\n'));}
      if(req.method==='GET'&&url.pathname.startsWith('/api/snapshots/')){const sid=decodeURIComponent(url.pathname.split('/')[3]);const snap=snapshotById(sid);if(!snap)return fail(res,404,'NOT_FOUND','Snapshot not found');return send(res,200,snap);}
      if(req.method==='POST'&&url.pathname.match(/^\/api\/snapshots\/[^/]+\/restore$/)){if(!['ADMIN','OPERATOR'].includes(s.user.role))return fail(res,403,'FORBIDDEN','Your Site B role cannot stage restores');const sid=decodeURIComponent(url.pathname.split('/')[3]);const snap=snapshotById(sid);if(!snap)return fail(res,404,'NOT_FOUND','Snapshot not found');const b=await readJson(req,64*1024);const job=await restoreSnapshot(snap,Array.isArray(b.collections)?b.collections:null);return send(res,201,job);}
      if(req.method==='GET'&&url.pathname==='/api/restore-jobs')return send(res,200,{items:state.restoreJobs});
      if(req.method==='GET'&&url.pathname==='/api/audit')return send(res,200,{items:state.audit.slice(0,500)});
      if(req.method==='GET'&&url.pathname==='/api/audit/verify'){let previous='GENESIS';let valid=true;for(const event of [...state.audit].reverse()){const {hash,...base}=event;if(event.previousHash!==previous||sha(JSON.stringify(base))!==hash){valid=false;break;}previous=hash;}return send(res,200,{valid,checked:state.audit.length,verifiedAt:now()});}
      if(req.method==='POST'&&url.pathname==='/api/replication/test'){if(!state.snapshots.length)return send(res,200,{ok:true,message:'Site B peer endpoint is healthy; awaiting first real Site A snapshot.'});const b=await loadSnapshotBytes(state.snapshots[0]);return send(res,200,{ok:true,verifiedBytes:b.length,message:'Latest snapshot chunks decrypted and verified.'});}
      if(req.method==='GET'&&url.pathname.startsWith('/api/restore-jobs/')&&url.pathname.endsWith('/download')){const rid=decodeURIComponent(url.pathname.split('/')[3]);const job=state.restoreJobs.find(x=>x.id===rid);if(!job)return fail(res,404,'NOT_FOUND','Restore job not found');const file=path.join(RESTORE_DIR,job.file);const data=await fs.readFile(file);res.writeHead(200,{'content-type':'application/json','content-disposition':`attachment; filename="${rid}-recovery.json"`,'cache-control':'no-store'});return res.end(data);}
      return fail(res,404,'NOT_FOUND','API route not found');
    }
    if(req.method==='GET'||req.method==='HEAD'){
      const pathname=url.pathname==='/'?'/index.html':url.pathname;const file=path.resolve(ROOT,'public',`.${pathname}`);if(!file.startsWith(path.join(ROOT,'public')+path.sep))return fail(res,403,'FORBIDDEN','Not allowed');
      try{const bytes=await fs.readFile(file);const ext=path.extname(file);const type={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml'}[ext]||'application/octet-stream';res.writeHead(200,{'content-type':type,'cache-control':'no-cache','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"});return res.end(req.method==='HEAD'?undefined:bytes);}catch{return fail(res,404,'NOT_FOUND','Resource not found');}
    }
    return fail(res,405,'METHOD_NOT_ALLOWED','Method not allowed');
  }catch(e){return fail(res,e.status||400,'REQUEST_FAILED',e.message||'Request failed');}
}

await init();
await cleanupRetention().catch(error=>console.error('Initial retention check failed:',error.message));
const retentionTimer=setInterval(()=>cleanupRetention().catch(error=>console.error('Retention check failed:',error.message)),24*3600_000);retentionTimer.unref?.();
const heartbeatTimer=setInterval(()=>probeSiteA().catch(error=>console.error('Site A heartbeat failure:',error.message)),HEARTBEAT_MS);heartbeatTimer.unref?.();
probeSiteA().catch(()=>{});
const server=http.createServer(requestHandler);
server.headersTimeout=15000;server.requestTimeout=10*60_000;server.keepAliveTimeout=65000;server.on('error',async(error)=>{await releaseLock();console.error(error);process.exit(1);});
server.listen(PORT,HOST,()=>console.log(`MOAUM OFF-SITE ${SITE_ID} listening at http://${HOST}:${PORT}; data=${DATA_DIR}`));
for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>{clearInterval(heartbeatTimer);clearInterval(retentionTimer);server.close(async()=>{await releaseLock();process.exit(0);});});

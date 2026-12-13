import test from 'node:test';
import assert from 'node:assert/strict';
import { selectRetentionSnapshotIds } from '../src/retention.js';
const now=Date.parse('2026-11-24T12:00:00.000Z');
const point=(id,days,kind,parentSnapshotId=null)=>({id,kind,parentSnapshotId,receivedAt:new Date(now-days*86400000).toISOString()});
test('retention preserves every in-window recovery point and the full baseline required by each chain',()=>{
 const snapshots=[point('inc-new',1,'INCREMENTAL','full-old'),point('inc-mid',10,'INCREMENTAL','full-new'),point('full-new',20,'FULL'),point('full-old',120,'FULL')];
 assert.deepEqual(selectRetentionSnapshotIds(snapshots,90,now),new Set(['inc-new','inc-mid','full-new','full-old']));
});
test('retention prunes old independent recovery chains but retains the newest recovery point when all points are expired',()=>{
 const snapshots=[point('inc-latest',150,'INCREMENTAL','full-latest'),point('full-latest',160,'FULL'),point('full-old',220,'FULL')];
 assert.deepEqual(selectRetentionSnapshotIds(snapshots,90,now),new Set(['inc-latest','full-latest']));
});
test('retention detects cycles rather than deleting a corrupt dependency chain',()=>{
 const snapshots=[point('a',1,'INCREMENTAL','b'),point('b',2,'INCREMENTAL','a')];
 assert.throws(()=>selectRetentionSnapshotIds(snapshots,90,now),/cyclic/i);
});

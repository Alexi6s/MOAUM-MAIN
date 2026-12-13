import test from 'node:test';
import assert from 'node:assert/strict';
import { createIncremental, applyIncremental, validateIncrementalEnvelope } from '../src/backup-chain.js';

const baseline = {
  assets: [{ id: 'asset-1', name: 'Core API', status: 'ONLINE' }, { id: 'asset-2', name: 'Database', status: 'ONLINE' }],
  users: [{ id: 'user-1', name: 'Ada' }],
  settings: { universityName: 'Example University', timezone: 'Africa/Lagos' },
  updatedAt: '2026-11-01T00:00:00.000Z'
};

test('incremental backup contains only changed upserts, tombstones and replaced singleton values', () => {
  const next = {
    assets: [{ id: 'asset-1', name: 'Core API', status: 'DEGRADED' }, { id: 'asset-3', name: 'Edge Router', status: 'ONLINE' }],
    users: [{ id: 'user-1', name: 'Ada' }],
    settings: { universityName: 'Example University', timezone: 'Africa/Accra' },
    updatedAt: '2026-11-01T00:05:00.000Z'
  };
  const delta = createIncremental(baseline, next);
  assert.equal(delta.collections.assets.upserts.length, 2);
  assert.deepEqual(delta.collections.assets.deletes, ['asset-2']);
  assert.equal(Object.hasOwn(delta.collections, 'users'), false);
  assert.equal(delta.collections.settings.value.timezone, 'Africa/Accra');
  assert.equal(JSON.stringify(delta).includes('Database'), false);
});

test('applying incremental operations reconstructs the exact next state', () => {
  const next = { ...baseline, assets: [{ id: 'asset-1', name: 'Core API', status: 'DEGRADED' }], updatedAt: 'later' };
  const delta = createIncremental(baseline, next);
  assert.deepEqual(applyIncremental(baseline, delta), next);
});

test('incremental envelope rejects sequence gaps and missing parent recovery points', () => {
  assert.throws(() => validateIncrementalEnvelope({ backupType: 'INCREMENTAL', sequence: 3, parentSnapshotId: 'SNP-1', changes: {} }, { sequence: 1, id: 'SNP-1' }), /sequence/i);
  assert.throws(() => validateIncrementalEnvelope({ backupType: 'INCREMENTAL', sequence: 2, parentSnapshotId: 'SNP-2', changes: {} }, { sequence: 1, id: 'SNP-1' }), /parent/i);
});

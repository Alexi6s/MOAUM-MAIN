import { buildAsset } from '../src/models.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRealOperationsMigration } from '../src/migrations/real-operations.js';

test('real-operations migration removes simulated infrastructure but preserves school demo data and real records', () => {
  const input = {
    users: [{ id: 'school-demo-user', isDemo: true }],
    students: [{ id: 'school-demo-student', isDemo: true }],
    assets: [
      { id: 'platform', check: { type: 'LOCAL' }, backup: { mode: 'PLATFORM' } },
      { id: 'fake', check: { type: 'SIMULATED' }, backup: { mode: 'SIMULATED' }, sim: { cpu: 50 } },
      { id: 'real', check: { type: 'HTTP', target: 'https://example.test/health' }, backup: { mode: 'PATH' } },
    ],
    alerts: [{ id: 'a-fake', assetId: 'fake' }, { id: 'a-real', assetId: 'real' }],
    incidents: [{ id: 'i-fake', affectedAssetId: 'fake' }, { id: 'i-real', affectedAssetId: 'real' }],
    backupJobs: [{ id: 'j-fake', assetId: 'fake', mode: 'SIMULATED' }, { id: 'j-real', assetId: 'real', mode: 'REAL', files: [{ repoId: 'repo-primary' }] }],
    recoveryPlans: [{ id: 'p-fake', targetAssetId: 'fake' }, { id: 'p-real', targetAssetId: 'real' }],
    recoveryRuns: [{ id: 'r-fake', planId: 'p-fake' }, { id: 'r-real', planId: 'p-real', steps: [] }],
    simRepos: [{ id: 'fake-vault' }],
    auditLogs: [{ id: 'audit-1', action: 'HISTORICAL_ACTION' }],
  };
  const metrics = { fake: [[1, 99]], real: [[2, 20]] };
  const result = buildRealOperationsMigration(input, metrics);

  assert.deepEqual(result.data.assets.map((x) => x.id), ['platform', 'real']);
  assert.deepEqual(result.data.alerts.map((x) => x.id), ['a-real']);
  assert.deepEqual(result.data.incidents.map((x) => x.id), ['i-real']);
  assert.deepEqual(result.data.backupJobs.map((x) => x.id), ['j-real']);
  assert.deepEqual(result.data.recoveryPlans.map((x) => x.id), ['p-real']);
  assert.deepEqual(result.data.recoveryRuns.map((x) => x.id), ['r-real']);
  assert.equal('simRepos' in result.data, false);
  assert.deepEqual(result.data.users, input.users);
  assert.deepEqual(result.data.students, input.students);
  assert.deepEqual(result.data.auditLogs, input.auditLogs);
  assert.deepEqual(result.metrics, { real: [[2, 20]] });
  assert.deepEqual(input.assets[1].sim, { cpu: 50 }, 'input object is not mutated');
});

test('legacy simulated backup source on an otherwise real asset is disabled rather than represented as a live source', () => {
  const input = {
    assets: [{ id: 'legacy', check: { type: 'TCP', target: '127.0.0.1:9' }, backup: { mode: 'SIMULATED' }, backupEnabled: true }],
  };
  const result = buildRealOperationsMigration(input);
  assert.deepEqual(result.data.assets[0].backup, { mode: 'NONE' });
  assert.equal(result.data.assets[0].backupEnabled, false);
});

test('new infrastructure assets do not start with fabricated uptime', () => {
  const asset = buildAsset({ name: 'Unprobed server' });
  assert.equal(asset.uptime, null);
  assert.equal(asset.uptimeObservedMs, 0);
  assert.equal(asset.uptimeUpMs, 0);
});

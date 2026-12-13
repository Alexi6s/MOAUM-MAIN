import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateBackupUsage } from '../src/storage.js';
import { resolveAssetHost } from '../src/probes.js';

test('backup usage is derived only from measured real repository bytes', () => {
  const result = calculateBackupUsage([
    { id: 'repo-primary', role: 'PRIMARY', mode: 'REAL', backupBytes: 4096, backupCount: 2 },
    { id: 'repo-offsite', role: 'OFFSITE', mode: 'REAL', backupBytes: 2048, backupCount: 2 },
    { id: 'demo', role: 'VAULT', mode: 'SIMULATED', backupBytes: 999999, backupCount: 20 },
  ]);
  assert.equal(result.siteA.usedBytes, 4096);
  assert.equal(result.localMirror.usedBytes, 2048);
  assert.equal(result.combinedLocalCopiesBytes, 6144);
});

test('registered assets resolve an explicit address or hostname for automatic reachability checks', () => {
  assert.equal(resolveAssetHost({ ipAddress: '192.0.2.10' }), '192.0.2.10');
  assert.equal(resolveAssetHost({ hostname: 'db01.example.test' }), 'db01.example.test');
  assert.equal(resolveAssetHost({ ipAddress: 'bad address', hostname: 'db02.example.test' }), 'db02.example.test');
  assert.equal(resolveAssetHost({ ipAddress: '127.0.0.1;whoami' }), null);
  assert.equal(resolveAssetHost({ name: 'No address configured' }), null);
});


test('automatic monitoring interval is bounded to practical polling intervals by the platform defaults', async () => {
  const { buildConfig } = await import('../src/config.js');
  const config = buildConfig({ SAMPLE_INTERVAL_SEC: undefined, NODE_ENV: 'test' });
  assert.equal(config.sampleIntervalSec, 10);
});

test('v3.2 baseline backup policies migrate to two-minute automation without overwriting administrator custom intervals', async () => {
  const { ensureShape } = await import('../src/seed.js');
  const store = { data: { version: '3.2.0', backupPolicies: [
    { id: 'pol-001', frequencyMinutes: 60 },
    { id: 'pol-002', frequencyMinutes: 1440 },
    { id: 'pol-custom', frequencyMinutes: 45 },
  ] } };
  ensureShape(store);
  assert.equal(store.data.backupPolicies[0].frequencyMinutes, 2);
  assert.equal(store.data.backupPolicies[1].frequencyMinutes, 2);
  assert.equal(store.data.backupPolicies[2].frequencyMinutes, 45);
  assert.equal(store.data.settings.backupScheduleMinutes, 2);
  assert.equal(store.data.version, '3.4.0');
});


test('repository storage usage measures real files on disk rather than policy estimates', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { measureRepositoryBytes } = await import('../src/backup.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'moaum-repo-'));
  try {
    await fs.mkdir(path.join(dir, 'asset-a'), { recursive: true });
    await fs.writeFile(path.join(dir, 'asset-a', 'backup-one.crb'), Buffer.alloc(1024));
    await fs.writeFile(path.join(dir, 'backup-two.crb'), Buffer.alloc(512));
    const measured = await measureRepositoryBytes(dir);
    assert.equal(measured.usedBytes, 1536);
    assert.equal(measured.fileCount, 2);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});


test('v3.3 data migrates to v3.4 without changing administrator backup intervals', async () => {
  const { ensureShape } = await import('../src/seed.js');
  const store = { data: { version: '3.3.0', settings: { backupScheduleMinutes: 60 }, backupPolicies: [{ id: 'pol-001', frequencyMinutes: 60 }] } };
  ensureShape(store);
  assert.equal(store.data.version, '3.4.0');
  assert.equal(store.data.backupPolicies[0].frequencyMinutes, 60);
  assert.equal(store.data.settings.backupScheduleMinutes, 60);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlatform } from '../src/app.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const peerToken = 'site-b-e2e-peer-token-0123456789abcdef0123456789abcdef';
const restoreToken = 'site-a-e2e-restore-token-0123456789abcdef0123456789abcdef';
const adminPassword = 'SiteB-E2E-Admin!2026-Strong';

async function freePort() {
  const server = createNetServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function waitForSiteB(base) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try { const response = await fetch(`${base}/healthz`); if (response.ok) return; } catch { /* process is starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Site B did not become healthy within 10 seconds');
}

test('Site A v3.7.1 replicates captured telemetry to Site B 2.0.1 and Site B exposes it as archived monitoring', async (t) => {
  const rootData = await fs.mkdtemp(path.join(os.tmpdir(), 'moaum-cross-site-monitoring-'));
  const siteAData = path.join(rootData, 'site-a');
  const siteBData = path.join(rootData, 'site-b');
  const siteBPort = await freePort();
  let platform;
  let child;
  try {
    platform = await createPlatform({ DATA_DIR: siteAData, PORT: '0', HOST: '127.0.0.1', QUIET: 'true', NODE_ENV: 'test', ADMIN_EMAIL: 'admin@univ.edu', ADMIN_PASSWORD: 'SiteA-E2E-Admin!2026-Strong', OFFSITE_RESTORE_TOKEN: restoreToken, SEED_SCHOOL_DEMO_DATA: 'false', DISABLE_SCHEDULER: 'true' });
    await platform.start();
    const siteABase = `http://127.0.0.1:${platform.server.address().port}`;
    const siteBBase = `http://127.0.0.1:${siteBPort}`;
    child = spawn(process.execPath, [path.join(ROOT, '..', 'site-b', 'server.js')], {
      cwd: path.join(ROOT, '..', 'site-b'),
      env: { ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(siteBPort), SITE_B_ID: 'MOAUM-SITE-B', SITE_B_DATA_DIR: siteBData, SITE_B_PEER_TOKEN: peerToken, SITE_A_URL: siteABase, SITE_A_RESTORE_TOKEN: restoreToken, SITE_A_HEARTBEAT_MS: '10000', OFFSITE_ADMIN_EMAIL: 'admin@siteb.test', OFFSITE_ADMIN_PASSWORD: adminPassword },
      stdio: 'ignore',
    });
    await waitForSiteB(siteBBase);
    await platform.offsite.save({ baseUrl: siteBBase, siteId: 'MOAUM-SITE-B', token: peerToken });
    const replication = await platform.offsite.replicateNow();
    assert.equal(replication.verified, true);
    assert.ok(replication.snapshotId);

    const login = await fetch(`${siteBBase}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@siteb.test', password: adminPassword }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const inventory = await fetch(`${siteBBase}/api/snapshots`, { headers: { cookie } });
    assert.equal(inventory.status, 200);
    const snapshots = await inventory.json();
    assert.equal(snapshots.total, 1);
    assert.equal(snapshots.items[0].monitoring.available, true);
    assert.ok(snapshots.items[0].monitoring.domains.includes('network'));

    const archived = await fetch(`${siteBBase}/api/snapshots/${encodeURIComponent(replication.snapshotId)}/monitoring/data`, { headers: { cookie } });
    assert.equal(archived.status, 200);
    const archive = await archived.json();
    assert.equal(archive.summary.available, true);
    assert.ok(Array.isArray(archive.monitoring.hostNetwork.history));
    assert.ok(archive.monitoring.hostNetwork.history.length >= 1);
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    if (platform) await platform.stop();
    await fs.rm(rootData, { recursive: true, force: true });
  }
});

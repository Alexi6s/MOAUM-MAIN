import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createPlatform } from '../src/app.js';

test('real Site A application wiring includes its captured telemetry in the off-site payload', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'moaum-app-monitoring-'));
  const originalFetch = globalThis.fetch;
  const transferred = [];
  let manifest;
  globalThis.fetch = async (url, options = {}) => {
    const pathname = new URL(String(url)).pathname;
    if (pathname.endsWith('/api/v1/peer/identity')) return new Response(JSON.stringify({ siteId: 'MOAUM-SITE-B', role: 'OFFSITE', apiVersion: 'v1' }), { status: 200 });
    if (pathname.endsWith('/snapshots/init')) {
      manifest = JSON.parse(options.body);
      return new Response(JSON.stringify({ transferId: 'XFR-APP-WIRING', missingChunks: manifest.chunks.map((chunk) => chunk.id) }), { status: 201 });
    }
    if (pathname.includes('/chunks/')) { transferred.push(Buffer.from(options.body)); return new Response('{}', { status: 200 }); }
    if (pathname.endsWith('/commit')) return new Response(JSON.stringify({ snapshotId: 'SNP-12345678-1234-1234-1234-123456789012', kind: 'FULL', receivedAt: new Date().toISOString() }), { status: 201 });
    throw new Error(`Unexpected peer request: ${pathname}`);
  };
  let platform;
  try {
    platform = await createPlatform({ DATA_DIR: dir, PORT: '0', HOST: '127.0.0.1', QUIET: 'true', NODE_ENV: 'test', ADMIN_EMAIL: 'admin@univ.edu', ADMIN_PASSWORD: 'Str0ng!Passw0rd#1', SEED_SCHOOL_DEMO_DATA: 'false', DISABLE_SCHEDULER: 'true' });
    await platform.offsite.save({ baseUrl: 'http://127.0.0.1:3100', siteId: 'MOAUM-SITE-B', token: 'secret-peer-token-12345678901234567890' });
    await platform.offsite.replicateNow();
    const payload = JSON.parse(zlib.gunzipSync(Buffer.concat(transferred)).toString('utf8'));
    assert.equal(payload.__moaumMonitoring.format, 'MOAUM-MONITORING-SNAPSHOT-1');
    assert.ok(Array.isArray(payload.__moaumMonitoring.requestHistoryRaw));
    assert.ok(Array.isArray(payload.__moaumMonitoring.databaseSamples));
    assert.ok(Array.isArray(payload.__moaumMonitoring.assetTelemetry));
    assert.ok(payload.__moaumMonitoring.hostNetwork && Array.isArray(payload.__moaumMonitoring.hostNetwork.history));
    assert.ok(manifest.totalBytes > 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (platform) await platform.stop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

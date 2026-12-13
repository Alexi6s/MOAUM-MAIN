import fs from 'node:fs/promises';
import path from 'node:path';

export function calculateBackupUsage(repositories = []) {
  const real = repositories.filter((r) => r.mode === 'REAL');
  const primary = real.find((r) => r.role === 'PRIMARY');
  const offsite = real.find((r) => r.role === 'OFFSITE');
  return { siteA: { usedBytes: primary?.backupBytes ?? 0, backupCount: primary?.backupCount ?? 0, source: 'measured local repository file inventory' }, localMirror: { usedBytes: offsite?.backupBytes ?? null, backupCount: offsite?.backupCount ?? null, source: offsite ? 'same-host mirror inventory; not remote Site B' : 'unavailable' }, combinedLocalCopiesBytes: real.reduce((n,r)=>n+(Number(r.backupBytes)||0),0), simulatedExcluded: repositories.some((r)=>r.mode==='SIMULATED') };
}
export const classifyCapacity = (percent) => percent == null || !Number.isFinite(Number(percent)) ? 'UNKNOWN' : Number(percent) >= 90 ? 'CRITICAL' : Number(percent) >= 80 ? 'WARNING' : 'HEALTHY';
export function logicalStorageModel({ physical = null, siteB = null, offsite = null } = {}) { return { logical: null, physical: physical ? { ...physical, utilizationPercent: physical.totalBytes ? Math.round(physical.usedBytes / physical.totalBytes * 1000) / 10 : null, state: classifyCapacity(physical.totalBytes ? physical.usedBytes / physical.totalBytes * 100 : null) } : null, siteA: { name: 'Site A — Primary MOAUM', physical }, siteB: siteB || { name: 'Site B — MOAUM OFF-SITE', status: 'NOT_CONNECTED', physical: null }, offsite: offsite || { status: 'NOT_CONNECTED' }, measuredAt: new Date().toISOString() }; }
export async function readFilesystemCapacity(targetPath) {
  try {
    const s = await fs.statfs(targetPath);
    const totalBytes = Number(s.blocks) * Number(s.bsize);
    const availableBytes = Number(s.bavail) * Number(s.bsize);
    const freeBytes = Number(s.bfree) * Number(s.bsize);
    return { path: path.resolve(targetPath), totalBytes, availableBytes, freeBytes, usedBytes: Math.max(0, totalBytes - freeBytes), source: 'filesystem statfs', measured: true };
  } catch (error) { return { status: 'UNKNOWN', reason: `Filesystem measurement unavailable: ${error.message}`, measured: false }; }
}
export function createStorageService({ config, offsite, backup }) {
  return { async overview() {
    const physical = await readFilesystemCapacity(config.dataDir);
    let peer = null;
    try { peer = offsite?.storageSnapshot ? await offsite.storageSnapshot() : null; } catch { peer = null; }
    const repositories = backup ? await backup.repositories() : [];
    const backupUsage = calculateBackupUsage(repositories);
    const siteB = peer?.authenticated ? { name: 'Site B — MOAUM OFF-SITE', status: 'CONNECTED', physical: peer.physical || null, storagePoolHealth: peer.storagePoolHealth || 'UNKNOWN', usedBytes: peer.usedBytes ?? null, lastSyncAt: peer.lastSyncAt || null, queueDepth: peer.queueDepth ?? null, recoveryPoints: peer.recoveryPoints ?? null } : { name: 'Site B — MOAUM OFF-SITE', status: offsite?.publicStatus?.().status || 'NOT_CONNECTED', physical: null, usedBytes: null, lastSyncAt: null, queueDepth: null, recoveryPoints: null };
    const pct = physical.measured && physical.totalBytes ? physical.usedBytes / physical.totalBytes * 100 : null;
    return { physical: physical.measured ? { ...physical, utilizationPercent: pct == null ? null : Math.round(pct * 10) / 10, state: classifyCapacity(pct) } : physical, siteA: { name: 'Site A — Primary MOAUM', physical: physical.measured ? physical : null }, siteB, offsite: offsite?.publicStatus?.() || { status: 'NOT_CONNECTED' }, backupUsage, measuredAt: new Date().toISOString() }; 
  } };
}

import os from 'node:os';
import { uid, nowIso, formatMinutes } from './util.js';

export function localAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return '127.0.0.1';
}

/** Builds a complete asset record from partial input. */
export function buildAsset(input = {}) {
  const check = input.check?.type ? { type: input.check.type, ...(input.check.target ? { target: input.check.target } : {}) } : { type: 'NONE' };
  const backup = input.backup?.mode ? { mode: input.backup.mode, ...(input.backup.path ? { path: input.backup.path } : {}) } : { mode: 'NONE' };
  return {
    id: input.id || uid('ast'),
    name: input.name,
    type: input.type || 'SERVER',
    environment: input.environment || 'PRODUCTION',
    criticality: input.criticality || 'MEDIUM',
    status: input.status || 'UNKNOWN',
    ipAddress: input.ipAddress || '',
    hostname: input.hostname || '',
    location: input.location || '',
    department: input.department || '',
    owner: input.owner || '',
    rpoMinutes: input.rpoMinutes ?? null,
    rtoMinutes: input.rtoMinutes ?? null,
    monitoringEnabled: input.monitoringEnabled ?? true,
    backupEnabled: input.backupEnabled ?? backup.mode !== 'NONE',
    backupPolicyId: input.backupPolicyId || null,
    cpuUsage: input.cpuUsage ?? null,
    memoryUsage: input.memoryUsage ?? null,
    diskUsage: input.diskUsage ?? null,
    latencyMs: input.latencyMs ?? null,
    uptime: input.uptime ?? null,
    uptimeObservedMs: input.uptimeObservedMs ?? 0,
    uptimeUpMs: input.uptimeUpMs ?? 0,
    lastChecked: input.lastChecked || null,
    statusSince: input.statusSince || nowIso(),
    statusDetail: input.statusDetail || '',
    dependencies: input.dependencies || [],
    check,
    backup,
    createdAt: input.createdAt || nowIso(),
  };
}

export const assetView = (a, { admin = false } = {}) => {
  const { uptimeObservedMs, uptimeUpMs, ...publicAsset } = a;
  const v = {
    ...publicAsset, rpo: a.rpoMinutes ? formatMinutes(a.rpoMinutes) : 'N/A', rto: a.rtoMinutes ? formatMinutes(a.rtoMinutes) : 'N/A',
  };
  if (!admin && v.backup?.path) v.backup = { ...v.backup, path: undefined };
  return v;
};

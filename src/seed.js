// First-run operational baseline only. Infrastructure demo fixtures are never seeded.
import { uid, nowIso } from './util.js';
import { DEFAULT_SETTINGS } from './constants.js';
import { buildAsset, localAddress } from './models.js';
import os from 'node:os';


export function ensureShape(store) {
  const d = store.data;
  d.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}), thresholds: { ...DEFAULT_SETTINGS.thresholds, ...(d.settings?.thresholds || {}) } };
  for (const k of ['users', 'assets', 'alerts', 'incidents', 'backupPolicies', 'backupJobs', 'recoveryPlans', 'recoveryRuns', 'auditLogs']) d[k] ||= [];
  // v3.4: migrate only untouched baseline policy intervals. Explicit administrator changes are preserved.
  if (d.version === '3.2.0' || d.version === '3.2') {
    const baseline = new Map([['pol-001', 60], ['pol-002', 1440], ['pol-003', 1440], ['pol-004', 15]]);
    for (const policy of d.backupPolicies) if (baseline.get(policy.id) === policy.frequencyMinutes) {
      policy.frequencyMinutes = 2;
      policy.description = `${policy.description || ''} Updated baseline: automatic backup every 2 minutes; administrators may change this interval.`.trim();
    }
    d.settings.backupScheduleMinutes ??= 2;
    d.version = '3.4.0';
  }
  if (d.version === '3.3.0' || d.version === '3.3') d.version = '3.4.0';
  d.sessions ||= {};
  d.auditMeta ||= { anchor: 'GENESIS', nextSeq: 1 };
}

export function seed(store, config, audit) {
  const d = store.data;
  d.version = config.version;
  d.createdAt = nowIso();

  d.backupPolicies = [
    { id: 'pol-001', name: 'Critical Academic DB Policy', description: 'Encrypted automatic backups every 2 minutes for databases and API services, 90-day retention.', targetTypes: ['DATABASE', 'API'], frequencyMinutes: 2, retentionDays: 90, offsiteReplication: true, encryption: 'AES-256-GCM', status: 'ACTIVE' },
    { id: 'pol-002', name: 'Standard Server & VM Policy', description: 'Encrypted automatic backups every 2 minutes for general servers, applications and network devices.', targetTypes: ['SERVER', 'APPLICATION', 'WEBSITE', 'FIREWALL', 'ROUTER'], frequencyMinutes: 2, retentionDays: 30, offsiteReplication: true, encryption: 'AES-256-GCM', status: 'ACTIVE' },
    { id: 'pol-003', name: 'Library Archive & Storage Policy', description: 'Encrypted automatic backups every 2 minutes of archive storage with one-year retention (local only).', targetTypes: ['STORAGE'], frequencyMinutes: 2, retentionDays: 365, offsiteReplication: false, encryption: 'AES-256-GCM', status: 'ACTIVE' },
    { id: 'pol-004', name: 'Tier-0 Continuous Protection', description: 'Two-minute automatic protection for explicitly assigned critical systems.', targetTypes: [], frequencyMinutes: 2, retentionDays: 30, offsiteReplication: true, encryption: 'AES-256-GCM', status: 'ACTIVE' },
  ];

  // The platform itself: real metrics, real encrypted backups of its own database.
  d.assets.push(buildAsset({
    id: 'ast-platform', name: 'CampusResilience Platform (this server)', type: 'APPLICATION', environment: 'PRODUCTION', criticality: 'HIGH',
    ipAddress: localAddress(), hostname: os.hostname(), location: 'This host', department: 'Information Technology Services', owner: config.adminName,
    rpoMinutes: 60, rtoMinutes: 30, monitoringEnabled: true, backupEnabled: true, backupPolicyId: 'pol-001', check: { type: 'LOCAL' }, backup: { mode: 'PLATFORM' },
  }));

  d.recoveryPlans.push({
    id: 'plan-platform', name: 'Platform Database Restore (self-recovery)', targetAssetId: 'ast-platform',
    scenario: 'Corrupted or lost platform database: verify the latest encrypted backup and restore it to an isolated location.',
    createdAt: nowIso(),
    steps: [
      { id: 's1', type: 'PREFLIGHT', title: 'Pre-flight checks', description: 'Confirm repositories are reachable and a restorable backup exists.' },
      { id: 's2', type: 'VERIFY_BACKUP', title: 'Verify backup integrity', description: 'Decrypt and re-hash the latest backup (AES-GCM tag + SHA-256).' },
      { id: 's3', type: 'RESTORE', title: 'Restore to isolated directory', description: 'Restore the database to data/restores/<run> without touching live data.' },
      { id: 's4', type: 'HEALTH_CHECK', title: 'Platform health probe', description: 'Sample local host health.' },
      { id: 's5', type: 'NOTIFY', title: 'Notify stakeholders', description: 'Send a webhook notification if configured.' },
    ],
  });

  // Infrastructure demo fixtures are intentionally not seeded. Only measured assets and operator-configured probes are shown.
}

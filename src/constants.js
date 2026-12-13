export const ASSET_TYPES = ['SERVER', 'DATABASE', 'APPLICATION', 'WEBSITE', 'API', 'FIREWALL', 'STORAGE', 'ROUTER'];
export const ENVIRONMENTS = ['PRODUCTION', 'STAGING', 'DEVELOPMENT', 'TEST'];
export const CRITICALITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
export const ASSET_STATUSES = ['ONLINE', 'DEGRADED', 'OFFLINE', 'UNKNOWN'];
export const SEVERITIES = ['INFO', 'WARNING', 'CRITICAL', 'EMERGENCY'];
export const INCIDENT_STATUSES = ['OPEN', 'INVESTIGATING', 'RECOVERY', 'RESOLVED'];
export const CHECK_TYPES = ['LOCAL', 'HTTP', 'TCP', 'NONE'];
export const BACKUP_MODES = ['NONE', 'PLATFORM', 'PATH'];
export const STEP_TYPES = ['PREFLIGHT', 'VERIFY_BACKUP', 'RESTORE', 'FAILOVER', 'HEALTH_CHECK', 'NOTIFY'];
export const CRIT_WEIGHT = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1 };

export const DEFAULT_SETTINGS = {
  universityName: 'Rev. Fr. Moses Orshio Adasu University Makurdi',
  timeZone: 'Africa/Lagos',
  notificationEmail: 'it@moaum.edu.ng',
  webhookUrl: '',
  autoRemediationEnabled: false,
  maintenanceMode: false,
  maintenanceWindow: 'Sundays 02:00 - 05:00 UTC',
  retentionDaysDefault: 90,
  backupScheduleMinutes: 2,
  thresholds: { cpuWarn: 85, cpuCrit: 95, memWarn: 85, memCrit: 95, diskWarn: 85, diskCrit: 95, slowResponseMs: 2000 },
};

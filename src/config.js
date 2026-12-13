// Central configuration. Reads environment variables (and an optional .env file).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Minimal .env loader (KEY=VALUE, # comments, optional quotes). Never overrides real env vars. */
function loadDotEnv(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
}
loadDotEnv(path.join(ROOT, '.env'));

const int = (v, d, min = -Infinity, max = Infinity) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));

export function buildConfig(overrides = {}) {
  const e = { ...process.env, ...overrides };
  const dataDir = path.resolve(ROOT, e.DATA_DIR || 'data');
  return {
    root: ROOT,
    env: e.NODE_ENV || 'development',
    port: int(e.PORT, 3000, 0, 65535),
    host: e.HOST || '0.0.0.0',
    dataDir,
    backupDir: path.resolve(ROOT, e.BACKUP_DIR || path.join(dataDir, 'backups', 'primary')),
    offsiteDir: path.resolve(ROOT, e.OFFSITE_BACKUP_DIR || path.join(dataDir, 'backups', 'offsite')),
    offsiteIsDefault: !e.OFFSITE_BACKUP_DIR,
    restoreDir: path.resolve(ROOT, e.RESTORE_DIR || path.join(dataDir, 'restores')),
    backupAllowedRoots: (e.BACKUP_ALLOWED_ROOTS || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => path.resolve(s)),
    backupKey: e.BACKUP_ENCRYPTION_KEY || '',
    offsiteRestoreToken: e.OFFSITE_RESTORE_TOKEN || '',
    trustProxy: bool(e.TRUST_PROXY, false),
    sampleIntervalSec: int(e.SAMPLE_INTERVAL_SEC, 10, 5, 3600),
    alertConfirmSamples: int(e.ALERT_CONFIRM_SAMPLES, 2, 1, 10),
    sessionTtlHours: int(e.SESSION_TTL_HOURS, 12, 1, 24 * 30),
    secureCookies: e.COOKIE_SECURE === undefined || e.COOKIE_SECURE === '' ? 'auto' : bool(e.COOKIE_SECURE, false),
    adminEmail: (e.ADMIN_EMAIL || 'admin@univ.edu').toLowerCase(),
    adminPassword: e.ADMIN_PASSWORD || '',
    adminName: e.ADMIN_NAME || 'Platform Administrator',
    seedSchoolDemoData: bool(e.SEED_SCHOOL_DEMO_DATA, true),
    schedulerEnabled: !bool(e.DISABLE_SCHEDULER, false),
    schedulerStartDelayMs: int(e.SCHEDULER_START_DELAY_MS, 20000, 0),
    
    quiet: bool(e.QUIET, false),
    networkSampleIntervalMs: int(e.NETWORK_SAMPLE_INTERVAL_MS, 5000, 1000, 60000),
    omniAiBaseUrl: e.OMNI_AI_BASE_URL || '',
    version: '3.7.1',
  };
}

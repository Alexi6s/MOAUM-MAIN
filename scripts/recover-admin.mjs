import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword, assertPasswordStrength, verifyPassword } from '../src/auth.js';
import { createAudit } from '../src/audit.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
const dbFile = path.join(dataDir, 'db.json');
const targetEmail = String(process.env.MOAUM_RECOVERY_EMAIL || 'admin@univ.edu').trim().toLowerCase();
const password = process.env.MOAUM_RECOVERY_PASSWORD;

function stop(message) { console.error(`RECOVERY ABORTED: ${message}`); process.exit(1); }
if (!password) stop('No recovery password was supplied to the process.');
try { assertPasswordStrength(password); } catch (e) { stop(e?.details?.password || e.message); }
if (!fs.existsSync(dbFile)) stop(`Database not found at ${dbFile}. No new database was created.`);

let db;
try { db = JSON.parse(fs.readFileSync(dbFile, 'utf8')); }
catch { stop('The current database is not valid JSON. Restore or inspect the database before proceeding.'); }
if (!Array.isArray(db.users)) stop('Database has no valid users collection.');
const matches = db.users.filter(u => String(u.email || '').trim().toLowerCase() === targetEmail);
if (matches.length !== 1) stop(`Expected exactly one account for ${targetEmail}; found ${matches.length}.`);
const user = matches[0];
if (user.role !== 'ADMIN' && user.role !== 'SUPER_ADMIN') stop(`Target account role is ${user.role || 'undefined'}, not an administrator role.`);
if (user.disabled === true) stop('Target administrator account is disabled. Re-enable it through an authorized governance process.');

const backupDir = path.join(dataDir, 'backups', `admin-recovery-${new Date().toISOString().replace(/[:.]/g, '-')}`);
fs.mkdirSync(backupDir, { recursive: true });
fs.copyFileSync(dbFile, path.join(backupDir, 'db.json.before-recovery'));
if (fs.existsSync(`${dbFile}.bak`)) fs.copyFileSync(`${dbFile}.bak`, path.join(backupDir, 'db.json.bak.before-recovery'));

const priorId = user.id;
const newHash = await hashPassword(password);
if (!(await verifyPassword(password, newHash))) stop('Generated password hash did not verify; database was not changed.');
user.passwordHash = newHash;
user.mustChangePassword = true;
user.failedLogins = 0;
user.lockedUntil = 0;
const sessions = db.sessions && typeof db.sessions === 'object' ? db.sessions : {};
let revoked = 0;
for (const [key, session] of Object.entries(sessions)) {
  if (session?.userId === user.id) { delete sessions[key]; revoked++; }
}
db.sessions = sessions;

// Record the local recovery operation using MOAUM's own tamper-evident audit-chain implementation.
const audit = createAudit({ data: db, save() {} });
audit.record({ user: 'system-recovery', role: 'SYSTEM', action: 'ADMIN_PASSWORD_RECOVERY', resource: `Administrator ${targetEmail}`, result: 'SUCCESS', details: { method: 'offline-local-recovery', forcedPasswordChange: true, revokedSessions: revoked } });

const tmpFile = `${dbFile}.recovery-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
try {
  const fd = fs.openSync(tmpFile, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(db)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmpFile, dbFile);
} catch (e) {
  try { fs.rmSync(tmpFile, { force: true }); } catch {}
  stop(`Could not safely replace the database: ${e.message}. A pre-recovery backup is in ${backupDir}.`);
}
console.log('ADMIN PASSWORD RECOVERY SUCCESSFUL');
console.log(`Account: ${targetEmail}`);
console.log(`Role: ${user.role}`);
console.log(`Account ID preserved: ${user.id === priorId}`);
console.log('Password hash verified: yes');
console.log('Password change required at next login: yes');
console.log(`Existing sessions revoked: ${revoked}`);
console.log('Audit event appended: ADMIN_PASSWORD_RECOVERY');
console.log(`Pre-recovery backup: ${backupDir}`);

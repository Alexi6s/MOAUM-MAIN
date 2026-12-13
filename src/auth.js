// Authentication (scrypt password hashes, server-side sessions), RBAC and request guards.
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError, uid, nowIso, badRequest } from './util.js';
import { log } from './log.js';

const scrypt = promisify(crypto.scrypt);
const N = 16384;

export const ROLES = ['ADMIN', 'OPERATOR', 'AUDITOR', 'VIEWER', 'SUPER_ADMIN', 'REGISTRAR', 'LECTURER', 'FINANCE', 'IT_OPERATOR', 'STUDENT', 'PARENT', 'LIBRARY', 'HOSTEL_SECURITY', 'MANAGEMENT'];
const PERMS = {
  ADMIN: ['read', 'audit.read', 'ops.write', 'config.write', 'intelligence.read', 'intelligence.configure', 'intelligence.acknowledge'],
  OPERATOR: ['read', 'ops.write', 'intelligence.read', 'intelligence.acknowledge'],
  AUDITOR: ['read', 'audit.read', 'intelligence.read'],
  VIEWER: ['read', 'intelligence.read'],
  SUPER_ADMIN: ['read', 'audit.read', 'ops.write', 'config.write', 'intelligence.read', 'intelligence.configure', 'intelligence.acknowledge'],
  REGISTRAR: [], LECTURER: [], FINANCE: [],
  IT_OPERATOR: ['read', 'ops.write', 'intelligence.read', 'intelligence.configure', 'intelligence.acknowledge'], STUDENT: [], PARENT: [], LIBRARY: [], HOSTEL_SECURITY: [], MANAGEMENT: ['intelligence.read'],
};
export const can = (role, perm) => PERMS[role]?.includes(perm) ?? false;

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64, { N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$8$1$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(pw, stored) {
  try {
    const [alg, n, r, p, saltB64, keyB64] = String(stored).split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(keyB64, 'base64');
    const key = await scrypt(pw, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
    return crypto.timingSafeEqual(key, expected);
  } catch { return false; }
}

export function assertPasswordStrength(pw) {
  if (typeof pw !== 'string') throw badRequest('Password is required', { password: 'is required' });
  const problems = [];
  if (pw.length < 10) problems.push('must be at least 10 characters');
  if (pw.length > 128) problems.push('must be at most 128 characters');
  if (!/[a-zA-Z]/.test(pw) || !/[0-9]/.test(pw)) problems.push('must contain letters and digits');
  if (problems.length) throw badRequest('Password does not meet the policy', { password: problems.join('; ') });
}

export const publicUser = (u) => ({
  id: u.id, email: u.email, name: u.name, role: u.role, disabled: !!u.disabled,
  createdAt: u.createdAt, lastLoginAt: u.lastLoginAt || null, mustChangePassword: !!u.mustChangePassword,
});

const SESSION_COOKIE = 'cr_session';
const tokenHash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const IDLE_MS = 30 * 60 * 1000;

export function createAuth({ store, config, audit }) {
  let dummyHash;
  const ttlMs = config.sessionTtlHours * 3600 * 1000;

  const users = () => (store.data.users ||= []);
  const sessions = () => (store.data.sessions ||= {});

  async function bootstrapAdmin() {
    if (users().length) return null;
    let password = config.adminPassword;
    let generated = false;
    if (!password) { password = `${crypto.randomBytes(9).toString('base64url')}9a`; generated = true; }
    else assertPasswordStrength(password);
    const user = {
      id: uid('usr'), email: config.adminEmail, name: config.adminName, role: 'ADMIN',
      passwordHash: await hashPassword(password), disabled: false, createdAt: nowIso(), failedLogins: 0, lockedUntil: 0,
    };
    users().push(user);
    audit.record({ user: 'system', role: 'SYSTEM', action: 'BOOTSTRAP_ADMIN', resource: `User ${user.email}` });
    store.save();
    if (generated) {
      const line = '='.repeat(64);
      console.log(`\n${line}\n  FIRST RUN - initial administrator account created\n  Email:    ${user.email}\n  Password: ${password}\n  (Shown once. Change it after signing in, or set ADMIN_PASSWORD.)\n${line}\n`);
    } else {
      log.info(`Initial administrator created: ${user.email}`);
    }
    return { email: user.email, generated };
  }

  async function login(req, res, { email, password }) {
    const e = String(email || '').trim().toLowerCase();
    const user = users().find((u) => u.email === e);
    dummyHash ||= await hashPassword('dummy-password-for-timing');
    const now = Date.now();
    const locked = user && user.lockedUntil && user.lockedUntil > now;
    const ok = await verifyPassword(String(password || ''), user ? user.passwordHash : dummyHash);
    if (!user || locked || user.disabled || !ok) {
      if (user && !locked && !ok) {
        user.failedLogins = (user.failedLogins || 0) + 1;
        if (user.failedLogins >= MAX_FAILS) { user.lockedUntil = now + LOCK_MS; user.failedLogins = 0; }
        store.save();
      }
      audit.record({ req, user: e || 'unknown', role: user?.role || 'UNKNOWN', action: 'LOGIN', resource: locked ? 'Account locked' : 'Sign-in attempt', result: 'FAILURE' });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid credentials, or the account is disabled or temporarily locked.');
    }
    user.failedLogins = 0;
    user.lockedUntil = 0;
    user.lastLoginAt = nowIso();
    const token = crypto.randomBytes(32).toString('base64url');
    sessions()[tokenHash(token)] = {
      userId: user.id, createdAt: Date.now(), lastSeenAt: Date.now(), expiresAt: Date.now() + ttlMs, ip: req.ip,
      ua: String(req.headers['user-agent'] || '').slice(0, 200),
    };
    res.setCookie(SESSION_COOKIE, token, { maxAge: ttlMs / 1000, secure: config.secureCookies === 'auto' ? req.secure : config.secureCookies });
    req.user = publicUser(user);
    audit.record({ req, action: 'LOGIN', resource: 'Interactive sign-in' });
    store.save();
    return publicUser(user);
  }

  function logout(req, res) {
    const token = req.cookies[SESSION_COOKIE];
    if (token) delete sessions()[tokenHash(token)];
    res.setCookie(SESSION_COOKIE, '', { maxAge: 0, secure: config.secureCookies === 'auto' ? req.secure : config.secureCookies });
    store.save();
  }

  function destroyUserSessions(userId, exceptHash) {
    for (const [h, s] of Object.entries(sessions())) if (s.userId === userId && h !== exceptHash) delete sessions()[h];
  }

  /** Guard: requires a valid session. */
  async function authenticate(req, res) {
    const token = req.cookies[SESSION_COOKIE];
    if (!token) throw new HttpError(401, 'UNAUTHENTICATED', 'Authentication required');
    const h = tokenHash(token);
    const s = sessions()[h];
    if (!s || s.expiresAt < Date.now()) {
      if (s) { delete sessions()[h]; store.save(); }
      throw new HttpError(401, 'UNAUTHENTICATED', 'Session expired, please sign in again');
    }
    if (s.lastSeenAt && Date.now() - s.lastSeenAt > IDLE_MS) { delete sessions()[h]; store.save(); throw new HttpError(401, 'UNAUTHENTICATED', 'Your session expired due to inactivity. Please sign in again'); }
    s.lastSeenAt = Date.now();
    const user = users().find((u) => u.id === s.userId);
    if (!user || user.disabled) throw new HttpError(401, 'UNAUTHENTICATED', 'Account unavailable');
    if (s.expiresAt - Date.now() < ttlMs / 2) { // rolling renewal
      s.expiresAt = Date.now() + ttlMs;
      res.setCookie(SESSION_COOKIE, token, { maxAge: ttlMs / 1000, secure: config.secureCookies === 'auto' ? req.secure : config.secureCookies });
      store.save();
    }
    if (user.mustChangePassword && !['/api/v1/auth/change-password', '/api/v1/auth/me', '/api/v1/auth/logout'].includes(req.path)) {
      throw new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', 'You must change your password before continuing');
    }
    req.user = publicUser(user);
    req.sessionHash = h;
  }

  const requirePerm = (perm) => async (req) => {
    if (!can(req.user?.role, perm)) {
      audit.record({ req, action: 'ACCESS_DENIED', resource: `${req.method} ${req.path} (needs ${perm})`, result: 'DENIED' });
      throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to perform this action');
    }
  };

  /** Guard: blocks cross-site state-changing requests (defence in depth on top of SameSite=Strict). */
  async function sameOrigin(req) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const site = req.headers['sec-fetch-site'];
    if (site && !['same-origin', 'none'].includes(site)) throw new HttpError(403, 'CROSS_SITE', 'Cross-site requests are not allowed');
    const origin = req.headers.origin;
    if (origin) {
      let host;
      try { host = new URL(origin).host; } catch { host = ''; }
      if (host !== req.headers.host) throw new HttpError(403, 'CROSS_SITE', 'Cross-origin requests are not allowed');
    }
  }

  const sweep = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [h, s] of Object.entries(sessions())) if (s.expiresAt < now) { delete sessions()[h]; changed = true; }
    if (changed) store.save();
  }, 10 * 60 * 1000);
  sweep.unref?.();

  return { bootstrapAdmin, login, logout, authenticate, requirePerm, sameOrigin, destroyUserSessions, users, sessions, tokenHash, stop: () => clearInterval(sweep) };
}

// A small, dependency-free HTTP framework: routing, JSON bodies, cookies,
// security headers, rate limiting and a static file server.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { HttpError } from './util.js';
import { log } from './log.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.map': 'application/json',
};
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.txt', '.webmanifest']);
const MAX_BODY = 1024 * 1024;

export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'X-DNS-Prefetch-Control': 'off',
};

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}

export function serializeCookie(name, value, opts = {}) {
  let c = `${name}=${encodeURIComponent(value)}`;
  if (opts.maxAge != null) c += `; Max-Age=${Math.floor(opts.maxAge)}`;
  c += `; Path=${opts.path || '/'}`;
  if (opts.httpOnly !== false) c += '; HttpOnly';
  if (opts.secure) c += '; Secure';
  c += `; SameSite=${opts.sameSite || 'Strict'}`;
  return c;
}

/** Fixed-window in-memory rate limiter. Returns an async guard. */
export function createRateLimiter({ windowMs, max, message = 'Too many requests, please slow down.', key = (req) => req.ip }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, Math.min(windowMs, 60000));
  timer.unref?.();
  const guard = async (req, res) => {
    const k = key(req);
    const now = Date.now();
    let h = hits.get(k);
    if (!h || h.reset <= now) { h = { count: 0, reset: now + windowMs }; hits.set(k, h); }
    h.count++;
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - h.count)));
    if (h.count > max) {
      const retry = Math.ceil((h.reset - now) / 1000);
      const err = new HttpError(429, 'RATE_LIMITED', message);
      err.headers = { 'Retry-After': String(retry) };
      throw err;
    }
  };
  guard.reset = () => hits.clear();
  return guard;
}

export function createApp({ trustProxy = false, publicDir, quiet = false, onRequestMetric = null } = {}) {
  const routes = [];
  const globals = [];
  const staticCache = new Map();

  const compile = (pattern) => {
    const keys = [];
    const src = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\/:([A-Za-z_]\w*)/g, (_, k) => { keys.push(k); return '/([^/]+)'; });
    return { re: new RegExp(`^${src}/?$`), keys };
  };
  const add = (method, pattern, handlers) => {
    const { re, keys } = compile(pattern);
    routes.push({ method, re, keys, handlers: handlers.flat() });
  };

  const app = {
    use: (fn) => globals.push(fn),
    get: (p, ...h) => add('GET', p, h),
    post: (p, ...h) => add('POST', p, h),
    put: (p, ...h) => add('PUT', p, h),
    patch: (p, ...h) => add('PATCH', p, h),
    delete: (p, ...h) => add('DELETE', p, h),
    /** Create a prefixed route registrar. */
    prefix(prefix, ...guards) {
      const reg = (m) => (p, ...h) => add(m, prefix + p, [guards, h]);
      return { get: reg('GET'), post: reg('POST'), put: reg('PUT'), patch: reg('PATCH'), delete: reg('DELETE') };
    },
  };

  function decorate(req, res, url) {
    req.url_ = url;
    req.path = decodeURIComponent(url.pathname);
    req.query = Object.fromEntries(url.searchParams);
    req.cookies = parseCookies(req.headers.cookie);
    req.params = {};
    req.body = undefined;
    const xff = req.headers['x-forwarded-for'];
    req.ip = trustProxy && xff ? String(xff).split(',').pop().trim() : (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    req.secure = trustProxy ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' : !!req.socket.encrypted;

    res.cookiesToSet = [];
    res.setCookie = (name, value, opts) => res.cookiesToSet.push(serializeCookie(name, value, { secure: req.secure, ...opts }));
    const finish = (status, type, body, extraHeaders) => {
      if (res.writableEnded) return;
      if (res.cookiesToSet.length) res.setHeader('Set-Cookie', res.cookiesToSet);
      res.statusCode = status;
      res.setHeader('Content-Type', type);
      if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
      res.setHeader('Content-Length', buf.length);
      res.end(req.method === 'HEAD' ? undefined : buf);
    };
    res.json = (data, status = 200) => finish(status, 'application/json; charset=utf-8', JSON.stringify(data));
    res.text = (text, status = 200, type = 'text/plain; charset=utf-8') => finish(status, type, text);
    res.download = (filename, type, body) =>
      finish(200, type, body, { 'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.\-]/g, '_')}"` });
    res.noContent = () => finish(204, 'text/plain', '');
  }

  function setBaseHeaders(req, res, isApi) {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    if (isApi) res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Server', 'CampusResilience');
  }

  async function readBody(req) {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return undefined;
    const len = Number(req.headers['content-length'] || 0);
    if (len > MAX_BODY) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
      chunks.push(chunk);
    }
    if (size === 0) return {};
    const ct = String(req.headers['content-type'] || '');
    if (!ct.toLowerCase().includes('application/json')) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json');
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'INVALID_JSON', 'Request body is not valid JSON'); }
  }

  async function serveStatic(req, res) {
    if (!publicDir) return false;
    let rel = req.path;
    if (rel.endsWith('/')) rel += 'index.html';
    const full = path.normalize(path.join(publicDir, rel));
    if (!full.startsWith(publicDir + path.sep) && full !== publicDir) return false;
    if (path.basename(full).startsWith('.')) return false;
    let st;
    try { st = await fsp.stat(full); } catch { st = null; }
    let file = full;
    if (!st || !st.isFile()) {
      // SPA fallback for extension-less GET navigations
      if (path.extname(rel) === '' && String(req.headers.accept || '').includes('text/html')) {
        file = path.join(publicDir, 'index.html');
        try { st = await fsp.stat(file); } catch { return false; }
      } else return false;
    }
    const ext = path.extname(file).toLowerCase();
    let entry = staticCache.get(file);
    if (!entry || entry.mtime !== st.mtimeMs || entry.size !== st.size) {
      const buf = await fsp.readFile(file);
      entry = {
        mtime: st.mtimeMs, size: st.size, buf,
        etag: `"${crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 27)}"`,
        gz: COMPRESSIBLE.has(ext) && buf.length > 1024 ? zlib.gzipSync(buf, { level: 9 }) : null,
      };
      staticCache.set(file, entry);
    }
    res.setHeader('ETag', entry.etag);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === entry.etag) { res.statusCode = 304; res.end(); return true; }
    const useGz = entry.gz && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
    const body = useGz ? entry.gz : entry.buf;
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
    if (useGz) res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  }

  async function handle(req, res) {
    const started = Date.now();
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { res.statusCode = 400; return res.end(); }
    let isApi = false;
    try {
      decorate(req, res, url);
      isApi = req.path.startsWith('/api/') || req.path === '/healthz' || req.path === '/readyz';
      setBaseHeaders(req, res, isApi);

      for (const g of globals) { await g(req, res); if (res.writableEnded) return; }

      // static assets / SPA
      if ((req.method === 'GET' || req.method === 'HEAD') && !isApi) {
        if (await serveStatic(req, res)) return;
        return res.text('Not found', 404);
      }

      let pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(req.path);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== req.method && !(r.method === 'GET' && req.method === 'HEAD')) continue;
        req.params = {};
        r.keys.forEach((k, i) => { req.params[k] = m[i + 1]; });
        req.body = await readBody(req);
        for (const h of r.handlers) { await h(req, res); if (res.writableEnded) break; }
        return;
      }
      if (pathMatched) throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      throw new HttpError(404, 'NOT_FOUND', 'Endpoint not found');
    } catch (err) {
      if (res.writableEnded) return;
      if (err instanceof HttpError) {
        if (err.headers) for (const [k, v] of Object.entries(err.headers)) res.setHeader(k, v);
        res.json({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } }, err.status);
      } else {
        log.error(`${req.method} ${req.url}`, err);
        res.json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } }, 500);
      }
    } finally {
      if (req.path && !['/healthz', '/readyz'].includes(req.path)) {
        try { onRequestMetric?.({ method: req.method, path: req.path, statusCode: res.statusCode || 0, durationMs: Date.now() - started, at: Date.now() }); } catch { /* telemetry must never affect request handling */ }
      }
      if (!quiet && isApi && !req.path.startsWith('/healthz')) log.info(`${req.method} ${req.path} ${res.statusCode} ${Date.now() - started}ms ${req.ip}`);
    }
  }

  app.handle = handle;
  return app;
}

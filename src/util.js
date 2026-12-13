import crypto from 'node:crypto';

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const notFound = (what = 'Resource') => new HttpError(404, 'NOT_FOUND', `${what} not found`);
export const badRequest = (msg, details) => new HttpError(400, 'VALIDATION_ERROR', msg, details);
export const conflict = (msg) => new HttpError(409, 'CONFLICT', msg);

export const uid = (prefix) => `${prefix}-${crypto.randomBytes(5).toString('hex')}`;
export const nowIso = () => new Date().toISOString();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const round = (v, d = 1) => (v == null ? v : Math.round(v * 10 ** d) / 10 ** d);
export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

export function formatBytes(n) {
  if (n == null || Number.isNaN(n)) return 'N/A';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let v = n;
  let i = -1;
  do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(v >= 100 ? 0 : 2)} ${units[i]}`;
}

export function formatMinutes(m) {
  if (m == null) return 'N/A';
  if (m < 60) return `${m} min${m === 1 ? '' : 's'}`;
  if (m < 1440) { const h = m / 60; return `${Number.isInteger(h) ? h : h.toFixed(1)} hour${h === 1 ? '' : 's'}`; }
  const d = m / 1440;
  return `${Number.isInteger(d) ? d : d.toFixed(1)} day${d === 1 ? '' : 's'}`;
}

/** Escape a value for CSV, neutralising spreadsheet formula injection. */
export function csvCell(v) {
  if (v == null) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (rows, columns) =>
  [columns.map((c) => csvCell(c.header)).join(','), ...rows.map((r) => columns.map((c) => csvCell(typeof c.value === 'function' ? c.value(r) : r[c.value])).join(','))].join('\r\n') + '\r\n';

/** Tiny schema validator. Returns a cleaned object or throws HttpError(400). */
export function validate(input, schema, { partial = false } = {}) {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) throw badRequest('Request body must be a JSON object');
  const out = {};
  const errors = {};
  for (const [key, rule] of Object.entries(schema)) {
    let v = input[key];
    if (v === undefined || v === null || v === '') {
      if (v === '' && partial && rule.type === 'string' && !rule.required && !rule.pattern && !rule.custom) out[key] = '';
      else if (rule.required && !partial) errors[key] = 'is required';
      else if (v === null && rule.nullable) out[key] = null;
      else if (rule.default !== undefined && !partial) out[key] = typeof rule.default === 'function' ? rule.default() : rule.default;
      continue;
    }
    switch (rule.type) {
      case 'string':
        if (typeof v !== 'string') { errors[key] = 'must be a string'; break; }
        v = v.trim();
        if (rule.min != null && v.length < rule.min) errors[key] = `must be at least ${rule.min} characters`;
        else if (rule.max != null && v.length > (rule.max)) errors[key] = `must be at most ${rule.max} characters`;
        else if (rule.pattern && !rule.pattern.test(v)) errors[key] = rule.patternMessage || 'has an invalid format';
        else if (rule.lower) out[key] = v.toLowerCase();
        else out[key] = v;
        break;
      case 'enum':
        if (!rule.values.includes(v)) errors[key] = `must be one of: ${rule.values.join(', ')}`;
        else out[key] = v;
        break;
      case 'int':
      case 'number': {
        const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
        if (typeof n !== 'number' || !Number.isFinite(n) || (rule.type === 'int' && !Number.isInteger(n))) errors[key] = `must be ${rule.type === 'int' ? 'an integer' : 'a number'}`;
        else if (rule.min != null && n < rule.min) errors[key] = `must be >= ${rule.min}`;
        else if (rule.max != null && n > rule.max) errors[key] = `must be <= ${rule.max}`;
        else out[key] = n;
        break;
      }
      case 'boolean':
        if (typeof v === 'boolean') out[key] = v;
        else if (v === 'true' || v === 'false') out[key] = v === 'true';
        else errors[key] = 'must be true or false';
        break;
      case 'stringArray':
        if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.length > (rule.itemMax || 200))) errors[key] = 'must be an array of strings';
        else if (rule.maxItems && v.length > rule.maxItems) errors[key] = `must have at most ${rule.maxItems} items`;
        else out[key] = [...new Set(v.map((x) => x.trim()).filter(Boolean))];
        break;
      case 'any':
        out[key] = v;
        break;
      default:
        errors[key] = 'unsupported rule';
    }
    if (!errors[key] && rule.custom) {
      try { const r = rule.custom(out[key], input); if (r !== undefined) out[key] = r; } catch (err) { errors[key] = err.message; }
    }
  }
  if (Object.keys(errors).length) throw badRequest('Validation failed', errors);
  return out;
}

/** Validate that a string is an http(s) URL. */
export function httpUrl(v) {
  let u;
  try { u = new URL(v); } catch { throw new Error('must be a valid URL'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('must start with http:// or https://');
  return u.toString();
}

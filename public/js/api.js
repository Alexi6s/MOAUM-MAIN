// Thin fetch wrapper for the REST API.
export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.status = status; this.code = code; this.details = details; }
}

async function request(method, path, body, { raw = false } = {}) {
  let res;
  try {
    res = await fetch(`/api/v1${path}`, {
      method, credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection.');
  }
  if (raw) return res;
  let data = null;
  if (res.status !== 204) { try { data = await res.json(); } catch { data = null; } }
  if (!res.ok) {
    const e = data?.error || {};
    if (res.status === 401 && !path.startsWith('/auth/login')) window.dispatchEvent(new CustomEvent('cr:unauthorized'));
    if (res.status === 403 && e.code === 'PASSWORD_CHANGE_REQUIRED') window.dispatchEvent(new CustomEvent('cr:password-change'));
    throw new ApiError(res.status, e.code || 'ERROR', e.message || `Request failed (${res.status})`, e.details);
  }
  return data;
}

export const api = {
  get: (p) => request('GET', p),
  post: (p, b = {}) => request('POST', p, b),
  put: (p, b = {}) => request('PUT', p, b),
  del: (p) => request('DELETE', p, {}),
  async getWithTotal(p) {
    const res = await request('GET', p, undefined, { raw: true });
    if (!res.ok) { let d = null; try { d = await res.json(); } catch { /* ignore */ } throw new ApiError(res.status, d?.error?.code || 'ERROR', d?.error?.message || 'Request failed'); }
    return { rows: await res.json(), total: Number(res.headers.get('X-Total-Count') || 0) };
  },
  async download(p, fallback = 'download.csv') {
    const res = await request('GET', p, undefined, { raw: true });
    if (!res.ok) { let d = null; try { d = await res.json(); } catch { /* ignore */ } throw new ApiError(res.status, d?.error?.code || 'ERROR', d?.error?.message || 'Download failed'); }
    const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || fallback;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
};

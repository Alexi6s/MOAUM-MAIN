// Tamper-evident audit trail: every entry is chained to the previous one with SHA-256.
import crypto from 'node:crypto';
import { uid, nowIso } from './util.js';

const MAX_ENTRIES = 20000;

export function createAudit(store) {
  const chainInput = (e) =>
    JSON.stringify([e.seq, e.timestamp, e.user, e.role, e.action, e.resource, e.ipAddress, e.result, e.details ?? null, e.prevHash]);
  const hashOf = (e) => crypto.createHash('sha256').update(chainInput(e)).digest('hex');

  function ensure() {
    const d = store.data;
    d.auditLogs ||= [];
    d.auditMeta ||= { anchor: 'GENESIS', nextSeq: 1 };
  }

  /**
   * Append an audit entry.
   * @param {{req?:object, user?:string, role?:string, ip?:string, action:string, resource?:string, result?:string, details?:any, at?:string}} o
   */
  function record(o) {
    ensure();
    const d = store.data;
    const last = d.auditLogs[d.auditLogs.length - 1];
    const entry = {
      id: uid('aud'),
      seq: d.auditMeta.nextSeq++,
      timestamp: o.at || nowIso(),
      user: o.user ?? o.req?.user?.email ?? 'system',
      role: o.role ?? o.req?.user?.role ?? 'SYSTEM',
      action: o.action,
      resource: o.resource ?? '',
      ipAddress: o.ip ?? o.req?.ip ?? 'local',
      result: o.result || 'SUCCESS',
      details: o.details,
      prevHash: last ? last.hash : d.auditMeta.anchor,
    };
    if (entry.details === undefined) delete entry.details;
    entry.hash = hashOf(entry);
    d.auditLogs.push(entry);
    while (d.auditLogs.length > MAX_ENTRIES) d.auditMeta.anchor = d.auditLogs.shift().hash;
    store.save();
    return entry;
  }

  function list({ limit = 100, offset = 0, action, user, result, q } = {}) {
    ensure();
    let rows = store.data.auditLogs;
    if (action) rows = rows.filter((r) => r.action === action);
    if (user) rows = rows.filter((r) => r.user.toLowerCase().includes(user.toLowerCase()));
    if (result) rows = rows.filter((r) => r.result === result);
    if (q) {
      const s = q.toLowerCase();
      rows = rows.filter((r) => `${r.user} ${r.action} ${r.resource} ${r.ipAddress}`.toLowerCase().includes(s));
    }
    const total = rows.length;
    const page = rows.slice().reverse().slice(offset, offset + limit);
    return { total, rows: page };
  }

  function verify() {
    ensure();
    const { auditLogs, auditMeta } = store.data;
    let prev = auditMeta.anchor;
    for (let i = 0; i < auditLogs.length; i++) {
      const e = auditLogs[i];
      if (e.prevHash !== prev || hashOf(e) !== e.hash) {
        return { valid: false, checked: i, total: auditLogs.length, brokenAtSeq: e.seq, brokenAtId: e.id };
      }
      prev = e.hash;
    }
    return { valid: true, checked: auditLogs.length, total: auditLogs.length, head: prev };
  }

  const actions = () => { ensure(); return [...new Set(store.data.auditLogs.map((r) => r.action))].sort(); };

  return { record, list, verify, actions };
}

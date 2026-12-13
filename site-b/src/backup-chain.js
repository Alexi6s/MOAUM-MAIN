import { createHash } from 'node:crypto';

const clone = (value) => structuredClone(value);
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function recordKey(value) {
  if (isRecord(value) && (typeof value.id === 'string' || typeof value.id === 'number')) return String(value.id);
  return `@sha256:${digest(value)}`;
}

export function createIncremental(previous, current) {
  if (!isRecord(previous) || !isRecord(current)) throw new TypeError('Incremental backup requires two object states');
  const collections = {};
  const names = [...new Set([...Object.keys(previous), ...Object.keys(current)])].sort();
  for (const name of names) {
    const before = previous[name];
    const after = current[name];
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    if (Array.isArray(before) && Array.isArray(after)) {
      const oldRows = new Map(before.map((row) => [recordKey(row), row]));
      const newRows = new Map(after.map((row) => [recordKey(row), row]));
      const upserts = [];
      const deletes = [];
      for (const [key, row] of newRows) {
        if (!oldRows.has(key) || JSON.stringify(oldRows.get(key)) !== JSON.stringify(row)) upserts.push(row);
      }
      for (const key of oldRows.keys()) if (!newRows.has(key)) deletes.push(key.startsWith('@sha256:') ? key : key);
      collections[name] = { kind: 'ARRAY', upserts, deletes };
    } else {
      collections[name] = { kind: 'REPLACE', value: clone(after) };
    }
  }
  return { format: 'MOAUM-DELTA-1', collections };
}

export function applyIncremental(previous, delta) {
  if (!isRecord(previous) || !isRecord(delta) || delta.format !== 'MOAUM-DELTA-1' || !isRecord(delta.collections)) {
    throw new Error('Incremental change set format is invalid');
  }
  const next = clone(previous);
  for (const [name, change] of Object.entries(delta.collections)) {
    if (!isRecord(change)) throw new Error(`Incremental collection ${name} is invalid`);
    if (change.kind === 'ARRAY') {
      const source = Array.isArray(next[name]) ? next[name] : [];
      const rows = new Map(source.map((row) => [recordKey(row), row]));
      if (!Array.isArray(change.deletes) || !Array.isArray(change.upserts)) throw new Error(`Incremental array operations for ${name} are invalid`);
      for (const key of change.deletes) rows.delete(String(key));
      for (const row of change.upserts) rows.set(recordKey(row), clone(row));
      next[name] = [...rows.values()];
    } else if (change.kind === 'REPLACE') {
      next[name] = clone(change.value);
    } else if (change.kind === 'DELETE_COLLECTION') {
      delete next[name];
    } else {
      throw new Error(`Unsupported incremental operation for ${name}`);
    }
  }
  return next;
}

export function validateIncrementalEnvelope(payload, parent) {
  if (!isRecord(payload) || payload.backupType !== 'INCREMENTAL' || !Number.isSafeInteger(payload.sequence) || payload.sequence < 2) {
    throw new Error('Incremental backup envelope is invalid');
  }
  if (!parent || payload.parentSnapshotId !== parent.id) throw new Error('Incremental backup parent recovery point does not match');
  if (payload.sequence !== parent.sequence + 1) throw new Error('Incremental backup sequence is not contiguous');
  if (!isRecord(payload.changes) || payload.changes.format !== 'MOAUM-DELTA-1') throw new Error('Incremental backup changes are invalid');
  return true;
}

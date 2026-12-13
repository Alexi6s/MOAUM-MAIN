export function selectRetentionSnapshotIds(snapshots, retentionDays, now = Date.now()) {
  const cutoff = now - Math.max(1, Number(retentionDays) || 90) * 86_400_000;
  const byId = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]));
  const keep = new Set(snapshots.filter((snapshot) => Date.parse(snapshot.receivedAt || snapshot.createdAt || 0) >= cutoff).map((snapshot) => snapshot.id));
  if (!keep.size && snapshots.length) {
    const newest = [...snapshots].sort((a, b) => Date.parse(b.receivedAt || b.createdAt || 0) - Date.parse(a.receivedAt || a.createdAt || 0))[0];
    keep.add(newest.id);
  }
  for (const id of [...keep]) {
    let current = byId.get(id);
    const seen = new Set([id]);
    while (current?.parentSnapshotId) {
      const parentId = current.parentSnapshotId;
      if (seen.has(parentId)) throw new Error('Backup retention encountered a cyclic recovery chain');
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) break;
      keep.add(parent.id);
      current = parent;
      if (parent.kind === 'FULL') break;
    }
  }
  return keep;
}

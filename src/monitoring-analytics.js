const DOMAIN_DEFINITIONS = [
  { id: 'network', label: 'Network & Internet', types: ['ROUTER', 'FIREWALL'] },
  { id: 'database', label: 'Databases', types: ['DATABASE'] },
  { id: 'web', label: 'Websites & APIs', types: ['WEBSITE', 'API'] },
  { id: 'compute', label: 'Compute & Applications', types: ['SERVER', 'APPLICATION'] },
  { id: 'storage', label: 'Storage', types: ['STORAGE'] },
];

export function groupAssetsByDomain(assets = []) {
  const enabled = assets.filter((asset) => asset && asset.monitoringEnabled !== false);
  const groups = DOMAIN_DEFINITIONS.map((domain) => {
    const rows = enabled.filter((asset) => domain.types.includes(String(asset.type || '').toUpperCase()));
    return summarize(domain, rows);
  });
  const knownTypes = new Set(DOMAIN_DEFINITIONS.flatMap((domain) => domain.types));
  const other = enabled.filter((asset) => !knownTypes.has(String(asset.type || '').toUpperCase()));
  if (other.length) groups.push(summarize({ id: 'other', label: 'Other registered assets', types: [] }, other));
  return groups.filter((group) => group.total > 0);
}

function summarize(domain, assets) {
  const statuses = { online: 0, degraded: 0, offline: 0, unknown: 0 };
  for (const asset of assets) {
    const status = String(asset.status || 'UNKNOWN').toLowerCase();
    if (Object.hasOwn(statuses, status)) statuses[status]++;
    else statuses.unknown++;
  }
  return {
    id: domain.id, label: domain.label, types: domain.types,
    total: assets.length, ...statuses,
    assets: assets.map((asset) => ({
      id: asset.id, name: asset.name, type: asset.type, status: asset.status || 'UNKNOWN',
      criticality: asset.criticality, hostname: asset.hostname || '', ipAddress: asset.ipAddress || '',
      cpuUsage: Number.isFinite(asset.cpuUsage) ? asset.cpuUsage : null,
      memoryUsage: Number.isFinite(asset.memoryUsage) ? asset.memoryUsage : null,
      diskUsage: Number.isFinite(asset.diskUsage) ? asset.diskUsage : null,
      latencyMs: Number.isFinite(asset.latencyMs) ? asset.latencyMs : null,
      networkThroughputKBps: Number.isFinite(asset.networkThroughputKBps) ? asset.networkThroughputKBps : null,
      lastChecked: asset.lastChecked || null, statusDetail: asset.statusDetail || '',
      telemetrySource: asset.check?.type || 'NONE',
    })),
  };
}

export function aggregateSeries(seriesByAsset = [], keys = ['cpu', 'memory', 'latency', 'network', 'availability']) {
  if (!seriesByAsset.length) return [];
  const length = Math.max(...seriesByAsset.map((rows) => rows.length));
  return Array.from({ length }, (_, index) => {
    const rows = seriesByAsset.map((rows) => rows[index]).filter(Boolean);
    const t = rows[0]?.t ?? null;
    const out = { t };
    for (const key of keys) {
      const values = rows.map((row) => row[key]).filter((value) => typeof value === 'number' && Number.isFinite(value));
      out[key] = values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100 : null;
    }
    return out;
  });
}


function combineGroups(id, label, groups = []) {
  const assets = groups.flatMap((group) => group.assets || []);
  const totals = assets.reduce((out, asset) => {
    const status = String(asset.status || 'UNKNOWN').toLowerCase();
    if (Object.hasOwn(out, status)) out[status]++;
    else out.unknown++;
    return out;
  }, { online: 0, degraded: 0, offline: 0, unknown: 0 });
  return { id, label, total: assets.length, ...totals, assets };
}

// Page ownership is a product contract: a page receives only its own domain.
export function groupAssetsByPage(assets = []) {
  const groups = groupAssetsByDomain(assets);
  const byId = new Map(groups.map((group) => [group.id, group]));
  return {
    infrastructure: combineGroups('infrastructure', 'Infrastructure', groups.filter((group) => !['network', 'database'].includes(group.id))),
    network: byId.get('network') || combineGroups('network', 'Network & Internet'),
    database: byId.get('database') || combineGroups('database', 'Databases'),
  };
}

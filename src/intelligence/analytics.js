const finite = (n) => typeof n === 'number' && Number.isFinite(n);

export function calculateUtilization(current, testedCapacity) {
  if (!finite(current) || !finite(testedCapacity) || testedCapacity <= 0 || current < 0) return null;
  return Math.round((current / testedCapacity) * 1000) / 10;
}

export function rateOfChange(current, previous, elapsedSeconds) {
  if (![current, previous, elapsedSeconds].every(finite) || elapsedSeconds <= 0) return null;
  return Math.round(((current - previous) / elapsedSeconds) * 1000) / 1000;
}

export function estimateTimeToCapacity(current, capacity, increasePerSecond) {
  if (![current, capacity, increasePerSecond].every(finite) || increasePerSecond <= 0 || capacity <= current) return null;
  return Math.round(((capacity - current) / increasePerSecond) * 10) / 10;
}

export function classifyCapacity(utilization, thresholds = {}) {
  if (!finite(utilization)) return 'UNKNOWN';
  const warning = thresholds.warning ?? 60;
  const critical = thresholds.critical ?? 75;
  const saturation = thresholds.saturation ?? 90;
  if (utilization >= saturation) return 'SATURATION_RISK';
  if (utilization >= critical) return 'CRITICAL';
  if (utilization >= warning) return 'WARNING';
  return 'NORMAL';
}

export function rollingStats(records = []) {
  const rows = records.filter((r) => r && finite(r.at));
  const durations = rows.map((r) => r.durationMs).filter(finite);
  const failures = rows.filter((r) => Number(r.status) >= 500).length;
  return {
    count: rows.length,
    averageLatencyMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length * 10) / 10 : null,
    maxLatencyMs: durations.length ? Math.max(...durations) : null,
    errorRatePercent: rows.length ? Math.round((failures / rows.length) * 1000) / 10 : null,
    failures,
  };
}

export function evaluateThreshold(value, thresholds = {}) {
  if (!finite(value)) return 'UNKNOWN';
  return classifyCapacity(value, thresholds);
}

export function percentile(values = [], p = 0.95) {
  const sorted = values.filter(finite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

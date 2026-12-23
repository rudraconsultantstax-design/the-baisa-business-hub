// Tiny in-memory counters exposed in Prometheus text format at /metrics.
const counters = new Map();
export function inc(name, labels = {}, by = 1) {
  const key = name + '{' + Object.entries(labels).map(([k, v]) => `${k}="${String(v).replace(/["\\\n]/g, '_')}"`).join(',') + '}';
  counters.set(key, (counters.get(key) || 0) + by);
}
export function render(extra = {}) {
  const lines = [...counters].map(([k, v]) => `tcc_${k} ${v}`);
  for (const [k, v] of Object.entries(extra)) lines.push(`tcc_${k} ${v}`);
  return lines.sort().join('\n') + '\n';
}
export const reset = () => counters.clear();

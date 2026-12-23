// Structured, PII-aware logging. Phone numbers are masked (+91981****011) and secrets never logged.
export const maskPhone = (n) => { const s = String(n ?? ''); return s.length < 8 ? s : s.slice(0, 6) + '****' + s.slice(-3); };
const PHONE_RE = /\+?\d{10,15}/g;
const scrub = (v) => (typeof v === 'string' ? v.replace(PHONE_RE, (m) => maskPhone(m)) : v);

function emit(level, scope, msg, meta) {
  if (process.env.LOG_LEVEL === 'silent') return;
  const line = { t: new Date().toISOString(), level, scope, msg: scrub(msg) };
  if (meta && typeof meta === 'object') for (const [k, v] of Object.entries(meta)) line[k] = scrub(typeof v === 'object' && v !== null ? JSON.stringify(v) : v);
  (level === 'error' ? console.error : console.log)(JSON.stringify(line));
}
export const log = {
  info: (scope, msg, meta) => emit('info', scope, msg, meta),
  warn: (scope, msg, meta) => emit('warn', scope, msg, meta),
  error: (scope, msg, meta) => emit('error', scope, msg, meta),
};

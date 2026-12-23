import { cfg } from './config/env.js';
import { safeEqual } from './util/ids.js';
import { authClientByKey, getClient, ValidationError } from './services/clients.js';
import { inc } from './util/metrics.js';
import { log } from './util/log.js';

export function securityHeaders(_req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), camera=(), microphone=(self)',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    ...(cfg.prod ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  });
  res.removeHeader('X-Powered-By');
  next();
}

// Access log without query strings (webhook tokens live there).
export function accessLog(req, res, next) {
  const t = Date.now();
  res.on('finish', () => {
    inc('http_requests_total', { status: `${Math.floor(res.statusCode / 100)}xx` });
    if (req.path === '/health' || req.path === '/ready') return;
    log.info('http', `${req.method} ${req.path} ${res.statusCode}`, { ms: Date.now() - t });
  });
  next();
}

// Fixed-window limiter, per IP per bucket. In-memory: fine for a single instance behind a reverse proxy.
const hits = new Map();
export function rateLimit({ bucket = 'api', perMin, windowMs = 60000 } = {}) {
  return (req, res, next) => {
    const max = perMin ?? cfg.rateLimitPerMin;
    const now = Date.now();
    const key = `${bucket}:${req.ip}`;
    let h = hits.get(key);
    if (!h || now > h.reset) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    h.n++;
    if (hits.size > 20000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
    res.set('X-RateLimit-Limit', String(max)); res.set('X-RateLimit-Remaining', String(Math.max(0, max - h.n)));
    if (h.n > max) { res.set('Retry-After', String(Math.ceil((h.reset - now) / 1000))); return res.status(429).json({ ok: false, error: 'rate limit exceeded' }); }
    next();
  };
}
export const resetRateLimits = () => hits.clear();

const keyOf = (req) => req.header('x-api-key') || (req.header('authorization') || '').replace(/^Bearer\s+/i, '') || '';
const isAdminKey = (k) => !!cfg.adminKey && !!k && safeEqual(k, cfg.adminKey);

export function adminOnly(req, res, next) {
  if (!cfg.adminKey) {
    if (cfg.prod) return res.status(503).json({ ok: false, error: 'server missing INTERNAL_API_KEY' }); // fail closed
    req.actor = 'admin(dev)'; return next(); // local development convenience only
  }
  if (isAdminKey(keyOf(req))) { req.actor = 'admin'; return next(); }
  return res.status(401).json({ ok: false, error: 'invalid x-api-key' });
}

// Tenant scope: a client API key, or the admin key acting for a client (x-client-id header / client_id field).
export async function tenant(req, res, next) {
  try {
    const key = keyOf(req);
    const wanted = req.header('x-client-id') || req.body?.client_id || req.query.client_id;
    const admin = isAdminKey(key) || (!cfg.adminKey && !cfg.prod && !key);
    if (admin) {
      const c = await getClient(wanted || 'tcc');
      if (!c) return res.status(404).json({ ok: false, error: `unknown client "${wanted}"` });
      req.client = c; req.actor = 'admin'; req.isAdmin = true; return next();
    }
    const c = await authClientByKey(key);
    if (!c) return res.status(cfg.prod && !cfg.adminKey ? 503 : 401).json({ ok: false, error: cfg.prod && !cfg.adminKey ? 'server missing INTERNAL_API_KEY' : 'invalid x-api-key' });
    if (wanted && wanted !== c.id) return res.status(403).json({ ok: false, error: 'this API key cannot act for another client' });
    req.client = c; req.actor = `client:${c.id}`; req.isAdmin = false;
    next();
  } catch (e) { next(e); }
}

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function errorHandler(err, req, res, _next) {
  const hook = req.path.startsWith('/webhooks/');
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
    // Acknowledge bad webhook bodies so providers do not hammer retries or auto-disable the hook.
    return res.status(hook ? 200 : 400).json({ ok: false, error: err.type === 'entity.too.large' ? 'payload too large' : 'invalid json' });
  }
  if (err instanceof ValidationError || err?.status === 400) return res.status(400).json({ ok: false, error: err.message });
  log.error('http', 'unhandled error', { path: req.path, error: err?.message });
  res.status(hook ? 200 : 500).json({ ok: false, error: 'internal error' });
}

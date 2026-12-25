import { cfg } from './config/env.js';
import { safeEqual, sha256 } from './util/ids.js';
import { clientByKey, keyHolder, keyHashes, looksLikeClientKey, getClient, ValidationError } from './services/clients.js';
import { inc } from './util/metrics.js';
import { log } from './util/log.js';

export function securityHeaders(_req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), camera=(), microphone=(self)',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    ...(cfg.prod ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
  });
  res.removeHeader('X-Powered-By');
  next();
}

// A path as it may stand in a log: the address of a diary for calendar apps is a key in itself.
const loggable = (url) => String(url || '').split('?')[0].replace(/^(\/diary\/[^/]*\/).+/, '$1***');
// Access log without query strings (webhook tokens live there). The path is read as the request arrives: once a
// mounted router has answered, req.path has lost its prefix and /api/admin/clients would be logged as /clients.
export function accessLog(req, res, next) {
  const t = Date.now();
  const path = loggable(req.originalUrl || req.url);
  res.on('finish', () => {
    inc('http_requests_total', { status: `${Math.floor(res.statusCode / 100)}xx` });
    if (path === '/health' || path === '/ready') return;
    log.info('http', `${req.method} ${path} ${res.statusCode}`, { ms: Date.now() - t });
  });
  next();
}

// What counts as one address: an IPv4 address, or the first half of an IPv6 one, because one connection has all the
// addresses behind that and could take a new one for every request.
export function addressOf(req) {
  const ip = String(req.ip || '').toLowerCase(), v4 = /^::ffff:(\d+(?:\.\d+){3})$/.exec(ip)?.[1];
  if (v4 || !ip.includes(':')) return v4 || ip;
  const [front, back] = ip.split('::').map((s) => (s ? s.split(':') : [])), gap = back ? Array(Math.max(0, 8 - front.length - back.length)).fill('0') : [];
  return `${[...front, ...gap, ...(back || [])].slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
// Fixed-window limiter, per bucket and per caller (the address, unless `key` says otherwise). In-memory: fine for a
// single instance behind a reverse proxy.
const hits = new Map();
let lastSweep = 0;
function slot(key, now, windowMs) {
  let h = hits.get(key);
  if (!h || now > h.reset) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
  // Expired windows are swept at most twice a minute, never on every request.
  if (now - lastSweep > 30000) { lastSweep = now; for (const [k, v] of hits) if (now > v.reset) hits.delete(k); }
  return h;
}
// A limit of 0, a negative one or a fraction would answer 429 to every request, the reseller's own included, and
// lock everybody out of the console. Like any setting that cannot be meant, it counts as not set: the default.
const perMinute = (v) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) && n >= 1 ? n : 120; };
const tooMany = (res, h, now) => { res.set('Retry-After', String(Math.max(1, Math.ceil((h.reset - now) / 1000)))); return res.status(429).json({ ok: false, error: 'rate limit exceeded' }); };
export function rateLimit({ bucket = 'api', perMin, windowMs = 60000, key: keyFn } = {}) {
  return (req, res, next) => {
    const max = perMinute(perMin ?? cfg.rateLimitPerMin);
    const now = Date.now();
    const h = slot(`${bucket}:${keyFn ? keyFn(req) : addressOf(req)}`, now, windowMs);
    h.n++;
    res.set('X-RateLimit-Limit', String(max)); res.set('X-RateLimit-Remaining', String(Math.max(0, max - h.n)));
    if (h.n > max) return tooMany(res, h, now);
    next();
  };
}

const keyOf = (req) => req.header('x-api-key') || (req.header('authorization') || '').replace(/^Bearer\s+/i, '') || '';

// Who a request is counted against on the signed-in APIs: its API key, so two clients behind one office address each
// have their own allowance and one key used from many addresses still has only one. Only a hash of the key is kept
// (never the key itself, here or in a log). A request without a key is counted by address, as before.
export const rateKey = (req) => { const k = keyOf(req); return k ? `key:${sha256(k).slice(0, 24)}` : `ip:${addressOf(req)}`; };

// The client an API key belongs to, looked up once per request however many steps ask. A client that has left
// (status churned) no longer gets in with its key.
const looked = new WeakMap();
const recordOf = (req) => { let p = looked.get(req); if (!p) looked.set(req, p = clientByKey(keyOf(req))); return p; };
const clientOf = async (req) => keyHolder(await recordOf(req));
const isAdminKey = (k) => !!cfg.adminKey && !!k && safeEqual(k, cfg.adminKey);

// What bounds the work a flood of wrong keys can cause. Only hashes are kept, never a key.
//   wrong   keys that no client has, refused a moment ago: answered again without asking the store
//   known   client keys seen working a moment ago: counted as their own without asking the store first, so a
//           client in regular use is still served from an address somebody else is flooding
// Both forget by themselves and hold a fixed number of entries at most (the oldest go first).
const wrong = new Map(), known = new Map();
const WRONG_MAX = 2000, KNOWN_MAX = 1000, KNOWN_MS = 10 * 60000;
// An address may have as many keys looked up in a window as it may be turned away, and this many more once it is
// over that limit (a valid key used there for the first time must still get through). After that no key is looked
// up for that address until the window ends, however many arrive, and even all at once: a key nobody has seen is
// checked against the roster instead, and refused if it is not on it.
const LOOKUPS_OVER_LIMIT = 120;
// The roster: the hash of every key a client holds, read from the store at most once in ROSTER_MS however many
// requests ask (they all wait for the same read). Without it a client that calls rarely would be locked out for
// as long as somebody keeps flooding its address with wrong keys: every window's look-ups are gone in the first
// second. A key made within the last ROSTER_MS can still be answered 429 once; the next try finds it.
const ROSTER_MS = 5000;
let roster = { at: 0, hashes: null, reading: null };
async function onRoster(hash) {
  if (!roster.hashes || Date.now() - roster.at > ROSTER_MS) {
    roster.reading ||= keyHashes().then((hashes) => { roster = { at: Date.now(), hashes, reading: null }; }, () => { roster.reading = null; });
    await roster.reading;
  }
  return !!roster.hashes?.has(hash);
}
const fresh = (map, hash, now) => { const until = map.get(hash); if (until === undefined) return false; if (now <= until) return true; map.delete(hash); return false; };
function remember(map, hash, until, cap, now) {
  if (map.size >= cap) for (const [k, t] of map) if (now > t) map.delete(k);
  while (map.size >= cap) map.delete(map.keys().next().value);
  map.set(hash, until);
}
export const resetRateLimits = () => { hits.clear(); wrong.clear(); known.clear(); roster = { at: 0, hashes: null, reading: null }; };

// Limiter for the signed-in APIs (/api/v1, /api/admin, the older endpoints, /metrics). Who is asking is settled
// first and counted second. A request with a key the server knows (the reseller's, or a client's) is counted
// against that key alone, so nothing others do at the same address - an office, a shared proxy - can use up its
// allowance or lock it out. Every other request (no key, a wrong key) is counted against the address it comes
// from, as it arrives, and is answered 429 once that address has been turned away `max` times in the window:
// guessing keys stays capped however many different keys are tried, and however many arrive at once.
// Settling who is asking costs a look in the store, so that work is bounded too: a wrong key is looked up once
// in a window, and an address gets only LOOKUPS_OVER_LIMIT lookups more than its limit in a window.
export function keyRateLimit({ bucket = 'api', perMin, windowMs = 60000 } = {}) {
  const perKey = rateLimit({ bucket, perMin, windowMs, key: rateKey });
  return async (req, res, next) => {
    const key = keyOf(req);
    if (isAdminKey(key)) return perKey(req, res, next);
    const max = perMinute(perMin ?? cfg.rateLimitPerMin), denied = (now) => slot(`${bucket}-denied:${addressOf(req)}`, now, windowMs);
    const hash = looksLikeClientKey(key) ? sha256(key) : null; // any other key belongs to nobody, and needs no lookup to say so
    let now = Date.now();
    if (hash && fresh(known, hash, now)) {
      res.on('finish', () => { if (res.statusCode === 401) known.delete(hash); }); // replaced or switched off since: it is looked up again next time
      return perKey(req, res, next);
    }
    if (hash && fresh(wrong, hash, now)) looked.set(req, Promise.resolve(null));
    else if (hash) {
      const d = denied(now);
      if ((d.asked = (d.asked || 0) + 1) > max + LOOKUPS_OVER_LIMIT) {
        let listed = false;
        try { listed = await onRoster(hash); } catch { /* not known to be a client's key: refused like any other */ }
        if (!listed) return tooMany(res, d, Date.now());
        remember(known, hash, Date.now() + KNOWN_MS, KNOWN_MAX, Date.now());
        res.on('finish', () => { if (res.statusCode === 401) known.delete(hash); }); // replaced since the roster was read
        return perKey(req, res, next);
      }
      let rec;
      try { rec = await recordOf(req); } catch (e) { return next(e); }
      now = Date.now();
      if (keyHolder(rec)) { remember(known, hash, now + KNOWN_MS, KNOWN_MAX, now); return perKey(req, res, next); }
      if (!rec) remember(wrong, hash, now + windowMs, WRONG_MAX, now); // a client that has left is not noted: its key works again the moment it is back
    }
    const d = denied(now);
    if (d.n >= max) return tooMany(res, d, now);
    d.n++;
    // Given back if it was not turned away for its key after all (a server run without keys while developing).
    res.on('finish', () => { if (res.statusCode !== 401 && res.statusCode !== 503) d.n--; });
    perKey(req, res, next);
  };
}

export function adminOnly(req, res, next) {
  if (!cfg.adminKey) {
    // Fail closed. The only way in without a key is an explicit ALLOW_INSECURE_DEV=true outside production.
    if (!cfg.allowInsecureDev) return res.status(503).json({ ok: false, error: 'INTERNAL_API_KEY is not set on the server' });
    req.actor = 'admin(dev)'; return next();
  }
  if (isAdminKey(keyOf(req))) { req.actor = 'admin'; return next(); }
  return res.status(401).json({ ok: false, error: 'invalid x-api-key' });
}

// Tenant scope: a client API key, or the admin key acting for a client (x-client-id header / client_id field).
export async function tenant(req, res, next) {
  try {
    const key = keyOf(req);
    const wanted = req.header('x-client-id') || req.body?.client_id || req.query.client_id;
    const admin = isAdminKey(key) || (!cfg.adminKey && cfg.allowInsecureDev && !key);
    if (admin) {
      const c = await getClient(wanted || 'tcc');
      if (!c) return res.status(404).json({ ok: false, error: `unknown client "${wanted}"` });
      req.client = c; req.actor = 'admin'; req.isAdmin = true; return next();
    }
    const c = await clientOf(req);
    if (!c) return res.status(401).json({ ok: false, error: 'invalid x-api-key' });
    if (wanted && wanted !== c.id) return res.status(403).json({ ok: false, error: 'this API key cannot act for another client' });
    req.client = c; req.actor = `client:${c.id}`; req.isAdmin = false;
    next();
  } catch (e) { next(e); }
}

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// What to tell the sender when the request itself could not be read. The libraries that notice (the body reader,
// the router, the file server) word their errors for programmers - "incorrect header check", "Failed to decode
// param" - so their text is never passed on: every case gets a sentence from here.
const UNREADABLE = {
  'charset.unsupported': 'This request uses a text encoding the server cannot read. Please send JSON as UTF-8.',
  'encoding.unsupported': 'This request is compressed in a way the server cannot read. Send it uncompressed, or with gzip.',
  'request.aborted': 'The request was cut off before all of it arrived. Please send it again.',
  'request.size.invalid': 'The request is not the size it says it is. Please send it again.',
};
const NOT_UNPACKED = 'This request says it is compressed, but its content could not be unpacked. Send it again uncompressed, or compress it with gzip.';
const BAD_ADDRESS = 'This web address could not be read: a "%" in it is not followed by a valid code. Check the link and try again.';
const NOT_ACCEPTED = 'This request could not be read as it was sent. Please check it and send it again.';
const BY_STATUS = { // the file server's own refusals
  412: 'This file has changed since it was last fetched. Please fetch it again.',
  416: 'The part of this file that was asked for does not exist. Ask for the whole file instead.',
};
// Made by a library rather than by one of this app's own checks (whose messages are written for the reader).
const foreign = (err) => typeof err.type === 'string' || err.statusCode !== undefined || err instanceof URIError;
const sentence = (err) => (!foreign(err) ? err.message
  : UNREADABLE[err.type] || (typeof err.errno === 'number' ? NOT_UNPACKED // errno: the unpacker (zlib, brotli) gave up
    : err instanceof URIError ? BAD_ADDRESS : BY_STATUS[err.statusCode] || NOT_ACCEPTED));

// The app's own short codes, for a screen that has to tell one refusal from another ("PRACTICE_LIMIT").
const codeOf = (err) => (!foreign(err) && /^[A-Z][A-Z_]+$/.test(err.code || '') ? { code: err.code } : {});

// Storage that cannot do its work until a person steps in (file.js words each case). The store's sentence names
// files on the server, so only the reseller is shown it; anyone else is asked to come back later.
const STORE_STOPPED = new Set(['STORE_LOCK_LOST', 'COUNTERS_MISSING', 'COUNTERS_BEHIND', 'COUNTERS_UNREADABLE']);
const TRY_LATER = 'The server cannot do this right now because its storage needs attention. Please try again in a few minutes.';
const DISK = { // a save the disk itself refused
  ENOSPC: 'The server could not save this: the disk that holds its data is full. Free up space on it, then try again.',
  EDQUOT: 'The server could not save this: the disk that holds its data is full. Free up space on it, then try again.',
  EROFS: 'The server could not save this: the disk that holds its data has become read-only. Have the disk checked, then try again.',
};

export function errorHandler(err, req, res, _next) {
  const path = loggable(req.originalUrl || req.path);
  const hook = path.startsWith('/webhooks/');
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') {
    // Acknowledge bad webhook bodies so providers do not hammer retries or auto-disable the hook.
    return res.status(hook ? 200 : 400).json({ ok: false, error: err.type === 'entity.too.large' ? 'payload too large' : 'invalid json' });
  }
  const status = err?.status ?? err?.statusCode;
  if (err instanceof ValidationError || status === 400) return res.status(400).json({ ok: false, error: sentence(err) });
  // Anything else the sender got wrong (an unsupported text encoding or compression) carries its own 4xx. It is
  // their mistake, not a server fault: answer with that status (acknowledged on a webhook, like any body that can
  // never be read) and keep it out of the error log.
  if (err?.expose && status > 400 && status < 500) return res.status(hook ? 200 : status).json({ ok: false, ...codeOf(err), error: sentence(err) });
  if (STORE_STOPPED.has(err?.code) || DISK[err?.code]) {
    // Still a 5xx: a webhook sender delivers the event again later, when storage is back.
    log.error('http', 'storage cannot do this until it is put right', { path, code: err.code, error: err.message });
    return res.status(503).json({ ok: false, error: String(req.actor).startsWith('admin') ? DISK[err.code] || err.message : TRY_LATER });
  }
  log.error('http', 'unhandled error', { path, error: err?.message });
  // A failure on our side is a 5xx on every path. On a webhook this is what makes the sender deliver the event
  // again later; answering 200 here would tell it the event was handled and the call or payment would be lost.
  res.status(500).json({ ok: false, error: 'internal error' });
}

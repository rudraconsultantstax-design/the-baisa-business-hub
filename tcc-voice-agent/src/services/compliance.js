// TRAI / DLT / DPDP / RBI guardrails, enforced in code for every tenant so that neither the
// reseller nor a client can accidentally break the law. See docs/COMPLIANCE.md for the mapping.
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { VERTICALS, isPromotional } from '../verticals/index.js';
import { TRIAL_MINUTES } from '../config/tiers.js';
import { normalizePhone, isValidE164, newId } from '../util/ids.js';
import { scrub } from '../integrations/dnd.js';

export const MAX_CALLS_PER_NUMBER_PER_DAY = () => Number(process.env.MAX_CALLS_PER_NUMBER_PER_DAY || 3);

// Wall-clock parts in IST (UTC+5:30), independent of the server's timezone.
export function ist(now = new Date()) {
  const d = new Date(now.getTime() + 5.5 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return { hour: d.getUTCHours(), minute: d.getUTCMinutes(), day: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, month: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}`, dom: d.getUTCDate() };
}

// The effective window is the NARROWEST of: TRAI default, vertical rule (e.g. RBI 8:00-19:00), client preference.
export function windowFor(client) {
  let start = cfg.windowStart, end = cfg.windowEnd;
  for (const w of [VERTICALS[client?.vertical]?.callWindow, client?.callWindow]) {
    if (w) { start = Math.max(start, Number(w.start)); end = Math.min(end, Number(w.end)); }
  }
  return { start, end };
}
export function isWithinWindow(client, now = new Date()) {
  const { start, end } = windowFor(client);
  const h = ist(now).hour;
  return h >= start && h < end;
}

// ---- suppression (opt-out / DND) — per client, plus a reseller-wide list under clientId "*" ----
const supId = (clientId, num) => `${clientId}:${num}`;
export async function isSuppressed(clientId, num, now = new Date()) {
  const n = normalizePhone(num);
  for (const scope of [clientId, '*']) {
    const rec = await db.get('suppression', supId(scope, n));
    if (rec && !(rec.until && new Date(rec.until) < now)) return true;
  }
  return false;
}
export async function addSuppression(clientId, num, reason = 'opt_out', { days } = {}) {
  const n = normalizePhone(num);
  if (!n) return null;
  const rec = { clientId, number: n, reason, at: new Date().toISOString(), until: new Date(Date.now() + (days ?? cfg.suppressionDays) * 86400000).toISOString() };
  await db.put('suppression', supId(clientId, n), rec);
  // An opt-out revokes every earlier consent for that number (DPDP: consent must be as easy to withdraw as to give).
  for (const c of await db.list('consent', { where: clientId === '*' ? { number: n } : { clientId, number: n } })) {
    if (!c.revokedAt) await db.patch('consent', c.id, { revokedAt: rec.at, revokedReason: reason });
  }
  return rec;
}
export const removeSuppression = (clientId, num) => db.del('suppression', supId(clientId, normalizePhone(num)));

const OPTOUT_RE = /(do ?not ?call|don'?t call|opt[\s-]?out|unsubscribe|stop calling|remove (my|this) number|not interested.*(don'?t|do not) call|mat karo|mat kijiye|call mat|phone mat|band kar|dobara (call|phone) mat|pareshan mat|मत करो|मत कीजिए|कॉल मत|फ़ोन मत|फोन मत|बंद कर)/i;
const truthy = (v) => v === true || /^(true|yes|haan|1)$/i.test(String(v ?? '').trim());
export function detectOptOut({ transcript = '', extracted } = {}) {
  let found = false;
  (function walk(o) {
    if (!o || typeof o !== 'object' || found) return;
    for (const [k, v] of Object.entries(o)) {
      if (/^(opt_?out|do_?not_?call|dnd)$/i.test(k) && truthy(typeof v === 'object' && v ? v.value ?? v.subjective : v)) { found = true; return; }
      if (v && typeof v === 'object') walk(v);
    }
  })(extracted);
  if (found) return true;
  // Only the customer's words count — the agent's script itself mentions "do not call".
  const lines = String(transcript || '').split('\n');
  const hasRoles = lines.some((l) => /^(user|assistant|agent|bot)\s*:/i.test(l));
  const text = hasRoles ? lines.filter((l) => /^user\s*:/i.test(l)).join('\n') : String(transcript || '');
  return OPTOUT_RE.test(text);
}

// ---- consent ledger (DPDP: explicit, purpose-bound, timestamped, revocable) ----
export async function logConsent({ clientId, number, purpose, source, ref, ip = null, text = null }) {
  const rec = { clientId, number: normalizePhone(number), purpose, source, ref: ref || null, ip, text, at: new Date().toISOString() };
  await db.put('consent', newId('cns'), rec);
  return rec;
}
export async function hasConsent(clientId, num) {
  const rows = await db.list('consent', { where: { clientId, number: normalizePhone(num) } });
  return rows.some((c) => !c.revokedAt);
}

export async function minutesUsed(clientId, month) {
  const rows = await db.list('usage', { where: { clientId, month } });
  return rows.reduce((s, r) => s + (r.seconds || 0), 0) / 60;
}

// Gate every outbound call. -> { ok:true } | { ok:false, code, reason, retryable }
export async function screenOutbound({ client, agentKey, toNumber, consentRef, now = new Date() }) {
  const block = (code, reason, retryable = false) => ({ ok: false, code, reason, retryable });
  if (!client) return block('UNKNOWN_CLIENT', 'Unknown client.');
  if (client.status === 'paused' || client.status === 'churned') return block('CLIENT_INACTIVE', `This account is ${client.status}, so calls are switched off.`);
  const to = normalizePhone(toNumber);
  if (!isValidE164(to)) return block('INVALID_NUMBER', 'That is not a valid phone number. Use a 10-digit mobile number, or the full number starting with +.');

  if (!isWithinWindow(client, now)) {
    const w = windowFor(client);
    return block('OUTSIDE_WINDOW', `Outside calling hours (${w.start}:00 to ${w.end}:00, India time).`, true);
  }
  if (await isSuppressed(client.id, to, now)) return block('SUPPRESSED', 'This number asked not to be called. It is on the do-not-call list.');

  if (isPromotional(agentKey)) {
    if (cfg.requireDltForPromo && !(client.dlt?.entityId && client.dlt?.promoHeader)) {
      return block('DLT_REQUIRED', 'Sales calls need this client\'s own DLT entity ID and 140-series header on file.');
    }
    if (!consentRef && !(await hasConsent(client.id, to))) {
      return block('NO_CONSENT', 'Sales calls need this person\'s recorded consent. Give a consent reference, or record their consent first.');
    }
    try {
      if ((await scrub(to)) === 'dnd' && !consentRef && !(await hasConsent(client.id, to))) return block('DND_BLOCKED', 'This number is on the national Do Not Disturb register.');
    } catch (e) {
      return block('DND_UNAVAILABLE', 'The Do Not Disturb check could not be reached, so this sales call was held back.', true);
    }
  }

  const today = ist(now).day;
  const todays = await db.count('calls', { clientId: client.id, to, day: today });
  if (todays >= MAX_CALLS_PER_NUMBER_PER_DAY()) return block('FREQUENCY_CAP', `This number has already been called ${todays} time(s) today.`, true);

  const cap = client.minuteCap ?? (client.status === 'trial' ? TRIAL_MINUTES : null);
  if (cap != null && (await minutesUsed(client.id, ist(now).month)) >= cap) return block('MINUTE_CAP', `The monthly limit of ${cap} minutes has been reached.`);

  return { ok: true, to };
}

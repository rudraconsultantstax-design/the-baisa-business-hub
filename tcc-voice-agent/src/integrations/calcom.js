// Cal.com (API v2), for a business that keeps its appointments there: which times are free, and booking one of them.
// The key is the business's own, kept with its other secrets (client_secrets) and never sent back by any screen.
// Somebody is on the phone while these run, so each has a few seconds at most.
import { httpJson } from '../util/http.js';
import { dayOf, minuteOf } from '../util/clock.js';

const BASE = 'https://api.cal.com/v2', WAIT_MS = 7000;
const api = (method, path, { key, version, body, retries = 0 }) => httpJson(BASE + path, { method, body, retries, label: 'cal.com', timeoutMs: WAIT_MS, headers: { Authorization: `Bearer ${key}`, 'cal-api-version': version } });

// -> Map('2026-12-26' -> [660, 690, ...]), the days from `from` to `to`, both included. A day without room is left out.
export async function slots({ key, eventTypeId, from, to }) {
  const q = new URLSearchParams({ eventTypeId, start: from, end: to, timeZone: 'Asia/Kolkata' });
  const got = await api('GET', `/slots?${q}`, { key, version: '2024-09-04', retries: 1 }), out = new Map();
  if (!got?.data || typeof got.data !== 'object') throw new Error('cal.com: the answer holds no times');
  for (const list of Object.values(got.data)) for (const s of Array.isArray(list) ? list : []) {
    const at = new Date(typeof s === 'string' ? s : s?.start); if (Number.isNaN(at.getTime())) continue;
    const day = dayOf(at); if (day < from || day > to) continue;
    if (!out.has(day)) out.set(day, []); out.get(day).push(minuteOf(at));
  }
  for (const l of out.values()) l.sort((a, b) => a - b);
  return out;
}

// -> { uid, end }. Throws with `status` 4xx when Cal.com did not take it: the time has gone, or a field is missing.
// Cal.com wants an e-mail address for most event types and a caller has none to give, so the business's own is used:
// the confirmation then arrives there and nobody else is written to.
export async function book({ key, eventTypeId, start, name, email, number, reason, ref }) {
  const r = await api('POST', '/bookings', { key, version: '2026-02-25', body: {
    eventTypeId, start: start.toISOString(),
    attendee: { name, timeZone: 'Asia/Kolkata', ...(email ? { email } : {}), ...(number ? { phoneNumber: number } : {}) },
    metadata: { source: 'phone assistant', ref, ...(reason ? { reason: reason.slice(0, 480) } : {}) },
  } });
  const uid = r?.data?.uid; if (!uid) throw new Error('cal.com: no booking in the answer');
  const end = new Date(r.data.end); return { uid: String(uid), end: Number.isNaN(end.getTime()) ? null : end };
}
export const cancel = ({ key, uid, why }) => api('POST', `/bookings/${encodeURIComponent(uid)}/cancel`, { key, version: '2026-02-25', body: { cancellationReason: why } });

// The event types of the account, so that the settings page can offer them by name. It is also the test of a new key.
export async function eventTypes({ key }) {
  const me = await api('GET', '/me', { key, version: '2024-08-13', retries: 1 }), username = me?.data?.username;
  const got = await api('GET', `/event-types${username ? `?username=${encodeURIComponent(username)}` : ''}`, { key, version: '2026-06-12', retries: 1 });
  return (Array.isArray(got?.data) ? got.data : []).filter((e) => e?.id).map((e) => ({ id: Number(e.id), title: String(e.title || e.slug || e.id).slice(0, 80), minutes: Number(e.lengthInMinutes) || null }));
}
// What went wrong, for the person at the screen. Never the raw answer.
export function calcomProblem(e) {
  if ([401, 403].includes(e?.status)) return 'Cal.com did not accept the key. Make a new key in Cal.com (Settings, Developer, API keys) and enter it here.';
  if (e?.status === 404) return 'Cal.com does not know this event type any more. Choose another one.';
  if (e?.status === 429) return 'Cal.com is getting too many requests just now. Wait a minute and try again.';
  if (e?.status >= 400 && e.status < 500) return 'Cal.com did not accept this request. Check the event type in Cal.com.';
  return 'Cal.com could not be reached just now. Try again in a minute.';
}

// Cal.com (API v2), for a business that keeps its appointments there: which times are free, and booking one of them.
// The key is the business's own, kept with its other secrets (client_secrets) and never sent back by any screen.
// A public booking page needs none: whoever can book there in a browser can do it here, with the name of the page
// ("clinic33" of cal.com/clinic33). Then `key` is empty and the request carries no sign-in.
// Somebody is on the phone while the times are read and one is booked. `until` is the moment by which that call has to have
// its answer: then nothing is asked twice, and no request waits longer than that. Without it a person sits at a screen,
// who can wait for a second try.
import { httpJson } from '../util/http.js';
import { dayOf, minuteOf } from '../util/clock.js';

const BASE = 'https://api.cal.com/v2', WAIT_MS = 7000;
const api = (method, path, { key, version, body, retries = 0, until }) => {
  const left = until ? Math.min(WAIT_MS, until - Date.now()) : WAIT_MS;
  if (left <= 0) throw Object.assign(new Error('cal.com: no time left on this call'), { unsent: true });
  return httpJson(BASE + path, { method, body, retries: until ? 0 : retries, label: 'cal.com', timeoutMs: left, headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'cal-api-version': version } });
};

// -> Map('2026-12-26' -> [660, 690, ...]), the days from `from` to `to`, both included. A day without room is left out.
export async function slots({ key, eventTypeId, from, to, until }) {
  const q = new URLSearchParams({ eventTypeId, start: from, end: to, timeZone: 'Asia/Kolkata' });
  const got = await api('GET', `/slots?${q}`, { key, version: '2024-09-04', retries: 1, until }), out = new Map();
  if (!got?.data || typeof got.data !== 'object') throw new Error('cal.com: the answer holds no times');
  for (const list of Object.values(got.data)) for (const s of Array.isArray(list) ? list : []) {
    const at = new Date(typeof s === 'string' ? s : s?.start); if (Number.isNaN(at.getTime())) continue;
    const day = dayOf(at); if (day < from || day > to) continue;
    if (!out.has(day)) out.set(day, []); out.get(day).push(minuteOf(at));
  }
  for (const l of out.values()) l.sort((a, b) => a - b);
  return out;
}

const made = (b) => {
  const end = new Date(b.end), link = [b.meetingUrl, b.location].find((x) => /^https:\/\/\S+$/.test(String(x || '')));
  return { uid: String(b.uid), end: Number.isNaN(end.getTime()) ? null : end, meet: link ? String(link).slice(0, 300) : null, toConfirm: b.status === 'pending' };
};
// -> { uid, end, meet, toConfirm }. Throws with `status` 4xx when Cal.com did not take it: the time has gone, or a field is
// missing. `toConfirm`: it is only asked for, and somebody of the business has to accept it in Cal.com first.
// Cal.com wants an e-mail address for most event types and a caller has none to give, so the business's own is used:
// the confirmation then arrives there and nobody else is written to.
// Questions of the business's own booking form that must be answered (`ask`, see eventTypes) get what the caller said it
// is about. `meet` comes back when Cal.com made a meeting link for it.
export async function book({ key, eventTypeId, ask = [], start, name, email, number, reason, ref, until }) {
  const about = reason || 'Booked on the phone by the assistant';
  const r = await api('POST', '/bookings', { key, version: '2026-02-25', until, body: {
    eventTypeId, start: start.toISOString(),
    attendee: { name, timeZone: 'Asia/Kolkata', ...(email ? { email } : {}), ...(number ? { phoneNumber: number } : {}) },
    ...(ask.length ? { bookingFieldsResponses: Object.fromEntries(ask.map((slug) => [slug, about.slice(0, 480)])) } : {}),
    metadata: { source: 'phone assistant', ref, ...(reason ? { reason: reason.slice(0, 480) } : {}) },
  } });
  if (!r?.data?.uid) throw new Error('cal.com: no booking in the answer');
  return made(r.data);
}
// The booking that was sent with this `ref`, for when its answer did not come. Only the key's owner may look into the
// bookings: without a key there is nothing to ask. -> null when there is none that stands.
export async function findByRef({ key, ref, since, until }) {
  const q = new URLSearchParams({ afterCreatedAt: since, limit: 100 });
  const got = await api('GET', `/bookings?${q}`, { key, version: '2026-05-01', retries: 1, until });
  if (!Array.isArray(got?.data)) throw new Error('cal.com: the answer is not a list of bookings');
  const b = got.data.find((x) => x?.uid && x.metadata?.ref === ref && !['cancelled', 'rejected'].includes(x.status));
  if (!b && got.pagination?.hasMore) throw new Error('cal.com: the list of bookings goes on'); // not in this part of it is not the same as not there
  return b ? made(b) : null;
}
export const cancel = ({ key, uid, why, until }) => api('POST', `/bookings/${encodeURIComponent(uid)}/cancel`, { key, version: '2026-02-25', until, body: { cancellationReason: why } });

// The name of the booking page, however it was typed: "clinic33", "cal.com/clinic33", or the whole address of
// one of its event types. null when it cannot be one.
export function pageName(v) {
  const raw = String(v ?? '').trim(), at = raw.replace(/^(?:https?:\/\/)?(?:www\.|app\.)?cal\.com\//i, '');
  if (at === raw && /[:/]/.test(raw)) return null; // the address of something else
  const s = at.split(/[/?#]/)[0].toLowerCase();
  return /^[a-z0-9](?:[a-z0-9._-]{0,60}[a-z0-9])?$/.test(s) && s !== 'cal.com' ? s : null;
}
// What the booking form of an event type wants besides name, e-mail and number: a question in words can be answered with
// what the caller said (`ask`), anything else (a list to choose from, a number, a payment) cannot, and `cannot` says so.
function needs(e, key) {
  const must = (Array.isArray(e.bookingFields) ? e.bookingFields : []).filter((f) => f?.required && !f.hidden && f.field === 'custom'), words = (f) => /^(?:shortText|longText|text|textarea)$/.test(f.type);
  const odd = must.filter((f) => !words(f)).map((f) => `"${String(f.label || f.slug).slice(0, 60)}"`);
  const cannot = Number(e.price) > 0 ? 'It has to be paid for when it is booked, which nobody can do on the phone.'
    : odd.length ? `Its form wants an answer to ${odd.join(' and ')}, which the assistant cannot give. Make that question optional in Cal.com.`
      : e.bookingRequiresAuthentication && !key ? 'Only people who are signed in to Cal.com can book it. Switch that off in Cal.com, or enter a key.' : null;
  const ask = must.filter(words).map((f) => String(f.slug)).slice(0, 10), toConfirm = !!e.confirmationPolicy && e.confirmationPolicy.disabled !== true;
  return { ...(ask.length ? { ask } : {}), ...(cannot ? { cannot } : {}), ...(toConfirm ? { toConfirm } : {}) };
}
// Whose key it is: the name of that account's page, or null when Cal.com gives none.
export const ownerOf = async (key, until) => pageName((await api('GET', '/me', { key, version: '2024-08-13', retries: 1, until }))?.data?.username);
// The event types of the account, so that the settings page can offer them by name. It is also the test of a new key,
// or of the name of a page. An answer that cannot be read is no empty account.
export async function eventTypes({ key, user, until }) {
  const username = key ? await ownerOf(key, until) : user;
  const got = await api('GET', `/event-types${username ? `?username=${encodeURIComponent(username)}` : ''}`, { key, version: '2026-06-12', retries: 1, until });
  if (!Array.isArray(got?.data)) throw new Error('cal.com: the answer is not a list of event types');
  return got.data.filter((e) => e?.id).map((e) => ({ id: Number(e.id), title: String(e.title || e.slug || e.id).slice(0, 80), minutes: Number(e.lengthInMinutes) || null, ...needs(e, key) }));
}
// What went wrong, for the person at the screen. Never the raw answer.
export function calcomProblem(e) {
  if ([401, 403].includes(e?.status)) return 'Cal.com did not accept the key. Make a new key in Cal.com (Settings, Developer, API keys) and enter it here.';
  if (e?.status === 404) return 'Cal.com does not know this event type any more. Choose another one.';
  if (e?.status === 429) return 'Cal.com is getting too many requests just now. Wait a minute and try again.';
  if (e?.status >= 400 && e.status < 500) return 'Cal.com did not accept this request. Check the event type in Cal.com.';
  return 'Cal.com could not be reached just now. Try again in a minute.';
}

// The diary: when a business has time, and who comes when. The assistant looks into it and books in it while the
// caller is on the line (routes/tools.js), and people work with it in the portal and the console.
//
// Collections:
//   bookings      one appointment. An appointment that stands has the id client:dayTtime:place, and a place is taken with
//                 insert-if-absent, so two callers can never both get the last one, also with two copies of the service.
//                 One that was cancelled is moved to an id of its own, which frees the place.
//   diary_blocks  times that are closed although the business is usually open: a holiday, a day off.
// With kind 'calcom' the free times and the places are Cal.com's, and `bookings` keeps what the assistant booked there.
// `toConfirm` marks one that somebody has to accept in Cal.com. One with the status 'unsure' was sent to Cal.com and no
// answer came in time: it may stand there or not (see settleDoubt).
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import * as calcom from '../integrations/calcom.js';
import { diaryOf, diaryOn, openOn } from './diary-settings.js';
import { ValidationError } from './clients.js';
import { audit } from './audit.js';
import { withDoNotCall } from './lists.js';
import { newId, hmac, safeEqual, normalizePhone, isValidE164 } from '../util/ids.js';
import { dayOf, momentOf, addDays, daysBetween, isDay, weekdayOf, sayDay, sayTime, hhmm, fromHhmm, readDay, readTime, partOfDay, PARTS } from '../util/clock.js';
import { log } from '../util/log.js';
import { neverSent } from '../util/http.js';
import { romanise } from '../util/roman.js';

export const MAX = { perCall: 3, perNumber: 5, blocks: 200, blockDays: 60 };
const LOOK = 21; // how many days on a full or closed day is searched past, for the next ones with room
// How long a caller waits for Cal.com in all, and how much of it is kept for the booking itself after the look for free
// times. Giving back an earlier time may take a moment longer. The line is hung up after 15 seconds of silence, and
// nobody likes to wait for half of that.
const CALL_MS = 5000, BOOK_MS = 2500, GIVE_BACK_MS = 1500;
const bad = (m, status = 400, more = {}) => { throw Object.assign(new ValidationError(m), { status, ...more }); };
const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, max);
const standing = (clientId, more) => ({ clientId, status: 'booked', ...more });
const by = (k) => (a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0);

// One change to one client's diary at a time: whether a time is free is read first and written after.
const lines = new Map();
function inLine(clientId, work) {
  const run = (lines.get(clientId) || Promise.resolve()).then(work), done = run.then(() => {}, () => {}).then(() => { if (lines.get(clientId) === done) lines.delete(clientId); });
  lines.set(clientId, done);
  return run;
}

// ---------------------------------------------------------------- free times
const overlaps = (a, b) => a.start < b.end && b.start < a.end;
const spanOf = (day, minute, length) => ({ start: momentOf(day, minute).toISOString(), end: momentOf(day, minute + length).toISOString() });
const blocksOn = async (clientId, day) => (await db.list('diary_blocks', { where: { clientId } })).filter((b) => overlaps(b, spanOf(day, 0, 1440)));

// One day of the own diary -> { free: [minutes], open: [[from, to]], why }. `why` says what stands in the way when nothing is free.
async function ownDay(client, s, day, now) {
  const open = openOn(s, weekdayOf(day)), len = s.slotMinutes, all = [];
  for (const [a, b] of open) for (let t = a; t + len <= b; t += len) all.push(t);
  if (!all.length) return { free: [], open, why: 'closed' };
  const [taken, blocks] = await Promise.all([db.list('bookings', { where: standing(client.id, { day }) }), blocksOn(client.id, day)]);
  const first = new Date(now.getTime() + s.noticeMinutes * 60000).toISOString();
  const usable = all.filter((t) => !blocks.some((b) => overlaps(b, spanOf(day, t, len))));
  if (!usable.length) return { free: [], open, why: 'closed' };
  const ahead = usable.filter((t) => spanOf(day, t, len).start >= first);
  if (!ahead.length) return { free: [], open, why: 'too_late' };
  const free = ahead.filter((t) => { const me = spanOf(day, t, len); return taken.filter((b) => overlaps(b, me)).length < s.capacity; });
  return { free, open, why: free.length ? null : 'full' };
}
const calKey = async (client) => (await db.get('client_secrets', client.id))?.calcomKey || '';
// Free times for the days from..to, of either kind. -> Map(day -> { free, open, why })
async function lookUp(client, s, from, to, now) {
  const out = new Map();
  if (s.kind === 'calcom') {
    const got = await calcom.slots({ key: await calKey(client), eventTypeId: s.calcomEventTypeId, from, to, until: s.until }), first = now.getTime() + s.noticeMinutes * 60000;
    for (let d = from; d <= to; d = addDays(d, 1)) { const free = (got.get(d) || []).filter((t) => momentOf(d, t).getTime() >= first); out.set(d, { free, open: [], why: free.length ? null : 'full' }); }
    return out;
  }
  for (let d = from; d <= to; d = addDays(d, 1)) out.set(d, await ownDay(client, s, d, now));
  return out;
}
const lastDay = (s, now) => addDays(dayOf(now), s.daysAhead);
// The next days with room after `day`: at most `want` of them.
async function nextWithRoom(client, s, after, now, want = 2) {
  const end = [addDays(after, LOOK), lastDay(s, now)].sort()[0], found = [], step = s.kind === 'calcom' ? LOOK : 1;
  for (let d = [addDays(after, 1), dayOf(now)].sort().at(-1); d <= end && found.length < want; d = addDays(d, step)) {
    const till = [addDays(d, step - 1), end].sort()[0];
    for (const [day, r] of await lookUp(client, s, d, till, now)) if (r.free.length && found.length < want) found.push({ day, free: r.free });
  }
  // Nothing after that day, for example because it is one of the last that can be booked: then the first ones from today on.
  return found.length || after <= dayOf(now) ? found : nextWithRoom(client, s, addDays(dayOf(now), -1), now, want);
}

// Which of the free times to name on the phone: nobody can listen to twenty. Near the time that was asked for, or
// spread over the part of the day that was asked for.
const spread = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]));
function choose(free, { time, part }, n) {
  if (time != null) return [...free].sort((a, b) => Math.abs(a - time) - Math.abs(b - time) || a - b).slice(0, n).sort((a, b) => a - b);
  const [a, b] = PARTS[part] || [0, 1440], inside = free.filter((t) => t >= a && t < b);
  return spread(inside.length ? inside : free, n);
}
const said = (list) => list.map(sayTime);
const elsewhere = (days, wish) => days.map((d) => ({ date: d.day, day: sayDay(d.day), free: said(choose(d.free, wish, 3)) }));

const WHY = {
  closed: 'The business takes no appointments on that day.', full: 'Everything on that day is taken.', too_late: 'It is too late for an appointment on that day.',
  past: 'That day is over.', far: 'That is further ahead than appointments are taken.',
};
// For the assistant when the diary itself does not answer: the call goes on, and a person deals with the wish.
export const NOT_NOW = { note: 'The diary cannot be reached just now. Note the day and time the person would like and say that the team confirms it. Do not say that anything is booked.' };
const TAKE_NOTE = 'Say that you will note the wish and that the team confirms the time. Do not say that anything is booked.';

// What the assistant is told when it looks for a time. Short, because it has to turn this into one spoken sentence.
export async function freeTimes(client, { date, time_of_day: wished } = {}, now = new Date()) {
  const s = { ...diaryOf(client), until: Date.now() + CALL_MS }, today = dayOf(now);
  let day = text(date, 40) ? readDay(text(date, 40), now) : null;
  if (text(date, 40) && !day) return { ok: false, problem: `The date was not understood. Send it as YYYY-MM-DD. Today is ${sayDay(today)}, ${today}.` };
  const anyDay = !day; day ||= today;
  if (day < today) return { ok: true, date: day, day: sayDay(day), free: [], why: `${WHY.past} Today is ${sayDay(today)}, ${today}.` };
  if (day > lastDay(s, now)) return { ok: true, date: day, day: sayDay(day), free: [], why: `${WHY.far} The last day is ${sayDay(lastDay(s, now))}.` };
  const got = (await lookUp(client, s, day, day, now)).get(day), t = readTime(wished, got.open), wish = { time: t, part: t == null ? partOfDay(wished) : null };
  if (!got.free.length) {
    const next = elsewhere(await nextWithRoom(client, s, day, now), wish);
    if (anyDay && next.length) { const [first, ...rest] = next; return { ok: true, ...first, ...(rest.length ? { next: rest } : {}), note: 'Offer these times.' }; }
    return { ok: true, date: day, day: sayDay(day), free: [], why: WHY[got.why], next, note: next.length ? 'Say that there is nothing on that day and offer the next days.' : `There is no free time in the next weeks. ${TAKE_NOTE}` };
  }
  const free = choose(got.free, wish, 6), exact = t != null && got.free.includes(t), missed = wish.part && !free.some((x) => x >= PARTS[wish.part][0] && x < PARTS[wish.part][1]);
  return { ok: true, date: day, day: sayDay(day), free: said(free), ...(t != null ? { asked_for: sayTime(t), asked_time_is_free: exact } : {}),
    note: exact ? 'The time asked for is free. Go on with the name and the reason.' : missed ? `Nothing is free in the ${wish.part}. Offer up to three of these.` : 'Offer up to three of these times, the ones that fit best.' };
}

// ---------------------------------------------------------------- booking
const idOf = (clientId, day, minute, place) => `${clientId}:${day}T${hhmm(minute)}:${place}`;
const brief = (b) => ({ date: b.day, day: sayDay(b.day), time: sayTime(fromHhmm(b.time)), name: b.name });
// Takes a place at this time, or answers null when there is none. `places` is how many there are.
async function take(client, s, { day, minute, ...facts }, places, now) {
  const at = now.toISOString(), length = facts.minutes || s.slotMinutes;
  const doc = { clientId: client.id, ref: newId('bk'), status: 'booked', number: null, name: '', reason: '', callSid: null, callId: null, engine: null, agentKey: null, ...facts, minutes: length, day, time: hhmm(minute), ...spanOf(day, minute, length), createdAt: facts.createdAt || at, bookedIn: dayOf(new Date(facts.createdAt || at)).slice(0, 7), at: spanOf(day, minute, length).start, purged: false };
  if (s.kind === 'calcom') {
    try { return await keepCal(client, doc, await calcom.book({ key: await calKey(client), eventTypeId: s.calcomEventTypeId, ask: s.calcomAsk, start: momentOf(day, minute), name: doc.name, email: client.email, number: doc.number, reason: doc.reason, ref: doc.ref, until: s.until })); }
    catch (e) {
      if (e?.unsent || neverSent(e) || (e?.status >= 400 && e.status < 500)) throw e; // it is certain that nothing was booked
      log.error('diary', 'Cal.com did not say in time whether it booked an appointment', { clientId: client.id, ref: doc.ref, status: e?.status, error: e?.message });
      const id = `${client.id}:?:${doc.ref}`, row = { ...doc, status: UNSURE, bookedIn: null, pending: false }; await db.put('bookings', id, row); return { id, ...row };
    }
  }
  for (let place = 0; place < places; place++) { const id = idOf(client.id, day, minute, place); if (await db.insert('bookings', id, doc)) return { id, ...doc }; }
  return null;
}
// An appointment that is in Cal.com, with what Cal.com says about it.
async function keepCal(client, doc, got) {
  const row = { ...doc, calUid: got.uid, ...(got.meet ? { meetUrl: got.meet } : {}), ...(got.toConfirm ? { toConfirm: true } : {}), ...(got.end ? { end: got.end.toISOString(), minutes: Math.round((got.end - new Date(doc.start)) / 60000) } : {}) };
  const id = idOf(client.id, doc.day, fromHhmm(doc.time), `cal-${got.uid}`); await db.put('bookings', id, row); return { id, ...row };
}
// Gives the place back. The appointment itself stays on record as cancelled (or goes, when it only moved elsewhere).
async function release(client, b, { keep, now, why, until }) {
  if (b.calUid) await calcom.cancel({ key: await calKey(client), uid: b.calUid, why: why || 'Cancelled', until });
  if (keep) { const { id, ...rest } = b; await db.put('bookings', `${client.id}:x:${b.ref}`, { ...rest, status: 'cancelled', cancelledAt: now.toISOString(), pending: false }); }
  await db.del('bookings', b.id);
}

// The phone company's id of the call, as the voice engine fills it in. A word in its place is no id: two strangers would
// be taken for one caller.
const callIdOf = (v) => { const id = text(v, 80); return !id || /^(?:none|null|undefined|unknown|nan|n\/?a|%\(.*|\{.*)$/i.test(id) ? null : id; };
// What was booked on this call already. Never an appointment of another number, whatever the id says. Without an id it is
// what this number has just booked with the same assistant.
async function ownOf(client, sid, number, agentKey, now) {
  if (sid) return (await db.list('bookings', { where: standing(client.id, { callSid: sid }) })).filter((b) => !b.number || !number || b.number === number);
  if (!number) return [];
  const since = new Date(now.getTime() - 15 * 60000).toISOString();
  return (await db.list('bookings', { where: standing(client.id, { number, source: 'call' }) })).filter((b) => b.pending && !b.callSid && b.agentKey === agentKey && b.createdAt >= since);
}
// Gives back what a change of mind during the call left behind. What cannot be given back is marked, and the team is
// told of it with the appointment. -> true when all of it is free again.
async function giveBack(client, list, now, until) {
  let all = true; const end = Math.max(until, Date.now() + GIVE_BACK_MS); // for all of them together
  for (const b of list) {
    try { await release(client, b, { keep: false, now, why: 'Moved to another time during the call', until: end }); }
    catch (e) { all = false; log.error('diary', 'the earlier time of a moved appointment could not be given back', { clientId: client.id, error: e.message }); await db.patch('bookings', b.id, { leftOver: true }); }
  }
  return all;
}

// ---- when Cal.com did not answer in time ----
const UNSURE = 'unsure', SURE_AFTER_MS = 30000; // a request that Cal.com is still working on is not in its list yet
const NOT_YET = 'not yet'; // in place of true or false: the assistant must neither say "booked" nor offer other times
const unsureAnswer = (b) => ({ booked: NOT_YET, ...brief(b), note: `The diary did not answer in time. Say that you have noted ${sayDay(b.day)}, ${sayTime(fromHhmm(b.time))} for ${b.name} and that the team confirms it. Do not say that it is booked, offer no other time, and do not book again on this call.` });
export const canLookUp = async (client) => !!(await calKey(client));
export const unsureBookings = (clientId) => db.list('bookings', { where: { ...(clientId ? { clientId } : {}), status: UNSURE }, sort: 'createdAt', dir: 'asc' });
// Whether it stands in Cal.com after all, looked up by the reference that was sent with it. -> the appointment, null when
// there is none, or the same row when nobody can say: without a key Cal.com shows no bookings. `settled` when the row was
// dealt with while Cal.com was asked: by the caller's next yes, or because this person's data was erased.
export async function settleDoubt(client, b, { now = new Date(), until } = {}) {
  const key = await calKey(client), created = Date.parse(b.createdAt); if (!key) return b;
  let got; try { got = await calcom.findByRef({ key, ref: b.ref, since: new Date(created - 600000).toISOString(), until }); }
  catch (e) { log.warn('diary', 'an unclear appointment could not be looked up in Cal.com', { clientId: client.id, ref: b.ref, error: e.message }); return b; }
  const cur = await db.get('bookings', b.id); if (!cur) return { status: 'settled' };
  if (!got && now.getTime() - created < SURE_AFTER_MS) return b;
  const { id, told, ...doc } = { ...cur, id: b.id }, row = got && await keepCal(client, { ...doc, status: 'booked', bookedIn: dayOf(new Date(created)).slice(0, 7), pending: true, late: true }, got);
  await db.del('bookings', id); if (row) await audit('assistant', 'booking.add', `${client.id}:${b.ref}`, { day: b.day, time: b.time, agent: b.agentKey, foundInCalcom: true });
  return row;
}
// The one that keeps this person from being booked twice: from this call, or from an earlier one the team has not heard of.
const doubtOf = async (client, sid, number, who) => (await unsureBookings(client.id)).find((b) => samePerson(b.name, who) && ((sid && b.callSid === sid) || (number && b.number === number && (!b.told || (!sid && !b.callSid && !b.callId)))));

// The assistant books while the caller is on the line. It never throws at the caller's expense: every answer says in
// words whether something is booked, and what to do when it is not.
export function bookOnCall(client, wish = {}, now = new Date()) {
  const until = Date.now() + CALL_MS;
  return inLine(client.id, async () => {
    const from = normalizePhone(text(wish.number, 30)), number = isValidE164(from) ? from : null, sid = callIdOf(wish.callSid);
    const open = await doubtOf(client, sid, number, text(wish.name, 80)), after = open && await settleDoubt(client, open, { now, until: until - BOOK_MS });
    if (after?.status === UNSURE) return unsureAnswer(after);
    const w = await weigh(client, wish, await ownOf(client, sid, number, wish.agentKey, now), now, until);
    // Asked for once more: what an earlier try left undone is done now.
    // A time that was given up, could not be taken out, and is wanted again after all stands like any other.
    if (w.already) {
      const { id, fullName, leftOver, late } = w.already; if (fullName || leftOver || late) await db.patch('bookings', id, { leftOver: false, late: false, ...(fullName ? { name: fullName } : {}) });
      await giveBack(client, w.leftover, now, until);
    }
    if (w.answer) return w.answer;
    const { s, day, minute, who, same } = w, no = (why, more = {}) => ({ booked: false, why, ...more });
    if (!same.length && number && (await db.list('bookings', { where: standing(client.id, { number }) })).filter((b) => b.start > now.toISOString()).length >= MAX.perNumber) return no(`This number has ${MAX.perNumber} appointments already. ${TAKE_NOTE}`);
    const made = await take(client, s, { day, minute, name: who, reason: text(wish.reason, 200), number, callSid: sid, agentKey: wish.agentKey, source: 'call', pending: true }, s.capacity, now)
      .catch((e) => { if (e?.status >= 400 && e.status < 500 && e.status !== 429) { log.warn('diary', 'Cal.com did not take a booking', { clientId: client.id, status: e.status }); return null; } throw e; });
    if (!made) return no(`${sayTime(minute)} on ${sayDay(day)} could not be booked: it has probably just been taken.`, { note: `Nothing is booked. Look for free times once more. If that does not help: ${TAKE_NOTE}` });
    if (made.status === UNSURE) return unsureAnswer(made);
    // The same person, another time: they changed their mind during the call. The new one stands, the earlier one goes.
    const free = await giveBack(client, same, now, until);
    await audit('assistant', 'booking.add', `${client.id}:${made.ref}`, { day, time: made.time, agent: wish.agentKey, ...(same.length ? { insteadOf: `${same[0].day} ${same[0].time}` } : {}) });
    return yes(made, same, free);
  });
}
const yes = (b, same, free = true) => ({ booked: b.toConfirm ? NOT_YET : true, ...brief(b), note: `${b.toConfirm ? 'It is asked for, and the team still has to confirm it. Say exactly that' : 'Say that it is booked'}: ${sayDay(b.day)}, ${sayTime(fromHhmm(b.time))}, ${b.name}.${b.toConfirm ? ' Do not say that it is booked, and offer no other time.' : ''}${!same.length ? '' : free ? ' The time booked before was given back.' : ' The time booked before could not be taken out just now: say that the team does that.'}` });
// "Ravi" and "Ravi Kumar" are one person who gave the whole name later. "Sharma" and "Priya Sharma" may be two.
export const samePerson = (a, b) => { const [x, y] = [a, b].map((n) => n.toLowerCase().split(' ')).sort((m, n) => m.length - n.length); return x.every((w, i) => w === y[i]); };
// Whether what the person said, in Hindi or English and in either script, is a yes. The assistant is told to book only
// after one; this is the net under it. A list of yes-words would turn away everybody who says it in another way, so it
// looks for a no: at the start, or anywhere when the answer does not begin with a yes. Their name alone is no answer.
const NO_WORD = "(?:no+|nope|nah|na|nahi+n?|nahee+n?|mat|not|none|null|false|never|n/?a|unknown|empty|cancel|later|wait|ruko|rukiye|rukie|don'?t|do not|can'?t|cannot|leave it|chh?od|soch|baad m(?:e|ei|ein|ain|ai))";
const HARMLESS = /\b(?:no (?:problem|issues?|worries)|not a problem|why not|koi (?:baat|dikkat|problem|issue|pareshani) (?:nahi+n?|nahee+n?)|aur (?:kuchh?|koi [a-z]+) (?:nahi+n?|nahee+n?)(?: chahiye)?|kyu+n? (?:nahi+n?|nahee+n?))\b/g;
const NO_FIRST = new RegExp(`^(?:(?:ji|jee|sorry|abhi|aaj|please|are|arre|actually|i|we|oh|um|hmm)\\s+)*${NO_WORD}(?![a-z])`), NO_CLEAR = /\b(?:rehne d|rahne d|cancel|mat kar|don'?t|do not|not now|not yet|can'?t|cannot|abhi nahi|nahi (?:chahiye|karna|karo|aa)|refused|declined|(?:said|says) no\b|(?:lekin|but|par|magar)\b.*\b(?:nahi|not)\b)/, NO_ANYWHERE = /\b(?:nahi+n?|nahee+n?|mat|not)\b/;
const YES_FIRST = /^(?:(?:ji|jee)\s+)?(?:yes|yeah|yep|yup|ok|okay|sure|haa*n?|theek|thik|bilkul|sahi|right|correct|fine|perfect)\b(?!\s+(?:nahi+n?|nahee+n?|not)\b)/;
export function saidYes(answer, name = '') {
  const s = romanise(answer).toLowerCase().replace(/[’`]/g, "'").replace(romanise(name).toLowerCase(), ' ').replace(HARMLESS, 'ok').replace(/[^a-z0-9'/ ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return !!s && !NO_FIRST.test(s) && !NO_CLEAR.test(s) && (YES_FIRST.test(s) || !NO_ANYWHERE.test(s));
}
// Everything that has to be right before an appointment is booked. `own` is what was booked on this call already.
// -> { answer } when that is the end of it, or what is to be booked.
async function weigh(client, { date, time, name, agreed }, own, now, until) {
  const s = { ...diaryOf(client), until }, look = { ...s, until: until - BOOK_MS }, today = dayOf(now), no = (why, more = {}) => ({ answer: { booked: false, why, ...more } });
  const day = readDay(text(date, 40), now), who = text(name, 80);
  if (!day) return no(`The date was not understood. Send it as YYYY-MM-DD. Today is ${sayDay(today)}, ${today}.`);
  if (day < today) return no(`${WHY.past} Today is ${sayDay(today)}, ${today}.`);
  if (day > lastDay(s, now)) return no(`${WHY.far} The last day is ${sayDay(lastDay(s, now))}.`);
  if (!who || /^(?:caller|customer|unknown|user|n\/?a|none|null|not (?:given|known|provided))$/i.test(who)) return no('The name is missing. Ask the person for their name, then book.');
  const got = (await lookUp(client, look, day, day, now)).get(day), minute = readTime(text(time, 40), got.open), same = own.filter((b) => samePerson(b.name, who));
  if (minute == null) return no('The time was not understood. Send it as HH:MM, for example 16:30.');
  // Said yes twice, or the assistant asked twice: one appointment.
  const already = same.find((b) => b.day === day && b.time === hhmm(minute) && !(b.leftOver && got.free.includes(minute))), // free again: Cal.com has let go of it after all
     fuller = !!already && who.length > already.name.length;
  if (already) return { answer: { booked: already.toConfirm ? NOT_YET : true, ...brief(already), name: fuller ? who : already.name, note: already.toConfirm ? 'This is asked for already, and the team still has to confirm it. Do not say that it is booked.' : already.late ? 'It is booked after all. Say so.' : 'This is booked already.' }, already: { ...already, fullName: fuller ? who : null }, leftover: same.filter((b) => b !== already) };
  if (!got.free.includes(minute)) {
    const theirs = own.find((b) => b.day === day && b.time === hhmm(minute));
    if (theirs) return no(`${sayTime(minute)} on ${sayDay(day)} is booked on this call already, for ${theirs.name}.`, { note: 'Nothing was changed. If only the name was misheard, the appointment stands, and you say that the team corrects the name. If this is for a second person, look for another free time.' });
    const near = got.free.length ? { date: day, day: sayDay(day), free: said(choose(got.free, { time: minute }, 3)) } : { next: elsewhere(await nextWithRoom(client, s, day, now), { time: minute }) };
    return no(got.free.length ? `${sayTime(minute)} is not free on ${sayDay(day)}.` : WHY[got.why], { ...near, note: `Nothing is booked. ${near.next?.length === 0 ? TAKE_NOTE : 'Offer these times instead.'}` });
  }
  // Asked for last, when everything else is right: then the one thing left to say is what will be booked.
  if (!saidYes(text(agreed, 200), who)) return no('The person has not agreed yet.', { note: `Nothing is booked. This time is free. Say it once: ${sayDay(day)}, ${sayTime(minute)}, ${who}, and ask whether you should book it. After their yes, use this again with their answer in "agreed".` });
  if (!same.length && own.length >= MAX.perCall) return no(`${MAX.perCall} appointments were booked on this call already, and that is the most. ${TAKE_NOTE}`);
  return { s, day, minute, who, same };
}
// The same on a practice call: every check is real and nothing is booked. `made` is what would have been.
export async function checkOnCall(client, wish, now = new Date()) {
  const w = await weigh(client, wish, wish.booked || [], now, Date.now() + CALL_MS);
  if (w.answer) return w.answer;
  const made = { day: w.day, time: hhmm(w.minute), name: w.who, reason: text(wish.reason, 200), ...(w.s.kind === 'calcom' && w.s.calcomConfirm ? { toConfirm: true } : {}) };
  return { ...yes(made, w.same), made };
}

// ---- by hand, in the portal and the console ----
export const getBooking = async (clientId, ref) => (typeof ref === 'string' && /^bk_[0-9a-f]{16}$/.test(ref) ? (await db.list('bookings', { where: { clientId, ref } })).sort(by('status'))[0] || null : null);
const ELSEWHERE = 'These appointments are kept in Cal.com. Add, move and cancel them there.';
function whenOf(input, now) {
  const day = input?.date, minute = fromHhmm(input?.time);
  if (!isDay(day)) bad('Choose the day.');
  if (minute == null || minute >= 1440) bad('Choose the time, for example 16:30.');
  if (Math.abs(daysBetween(dayOf(now), day)) > 366) bad('Choose a day within a year from today.');
  return { day, minute };
}
// A person may book what the assistant may not: outside the opening hours, or one more than fits. They are asked once.
async function doubts(client, s, { day, minute, minutes }, except, now) {
  const len = minutes || s.slotMinutes, me = spanOf(day, minute, len);
  const [taken, blocks] = await Promise.all([db.list('bookings', { where: standing(client.id, { day }) }), blocksOn(client.id, day)]);
  if (me.end <= now.toISOString()) return 'That time is over.';
  if (blocks.some((b) => overlaps(b, me))) return 'You marked that time as closed.';
  if (!openOn(s, weekdayOf(day)).some(([a, b]) => minute >= a && minute + len <= b)) return 'That is outside the opening times of your diary.';
  const there = taken.filter((b) => b.ref !== except && overlaps(b, me));
  return there.length >= s.capacity ? `At that time you already have ${there.slice(0, 3).map((b) => `${b.name || 'an appointment'} (${sayTime(fromHhmm(b.time))})`).join(', ')}.` : null;
}
const PLACES = 60; // by hand there is always room
export function addByHand(client, input, { actor = 'admin', now = new Date() } = {}) {
  return inLine(client.id, async () => {
    const s = diaryOf(client); if (s.kind === 'calcom') bad(ELSEWHERE);
    const when = whenOf(input, now), name = text(input.name, 80), raw = text(input.number, 30), number = raw ? normalizePhone(raw) : null;
    if (!name) bad('Enter the name of the person.');
    if (raw && !isValidE164(number)) bad('That is not a phone number we can use. Enter a 10-digit number, or leave it empty.');
    const why = input.force === true ? null : await doubts(client, s, when, null, now); if (why) bad(why, 409, { code: 'ASK' });
    const b = await take(client, s, { ...when, name, number, reason: text(input.reason, 200), source: 'hand', by: actor, pending: false }, PLACES, now); if (!b) bad('That time cannot take another appointment.', 409);
    await audit(actor, 'booking.add', `${client.id}:${b.ref}`, { day: b.day, time: b.time });
    return b;
  });
}
export function moveBooking(client, ref, input, { actor = 'admin', now = new Date() } = {}) {
  return inLine(client.id, async () => {
    const s = diaryOf(client), old = await getBooking(client.id, ref);
    if (!old) return null;
    if (old.calUid) bad(ELSEWHERE);
    if (old.status !== 'booked') bad('This appointment was cancelled, so it cannot be moved. Add a new one instead.');
    const when = whenOf(input, now); if (old.day === when.day && old.time === hhmm(when.minute)) return { booking: old, from: null };
    const why = input.force === true ? null : await doubts(client, s, { ...when, minutes: old.minutes }, ref, now); if (why) bad(why, 409, { code: 'ASK' });
    const { id, day, time, start, end, at, ...facts } = old, b = await take(client, s, { ...facts, ...when }, PLACES, now); if (!b) bad('That time cannot take another appointment.', 409);
    await db.del('bookings', id);
    await audit(actor, 'booking.move', `${client.id}:${ref}`, { from: `${day} ${time}`, to: `${b.day} ${b.time}` });
    return { booking: b, from: { day, time } };
  });
}
export function cancelBooking(client, ref, { actor = 'admin', now = new Date(), force = false } = {}) {
  return inLine(client.id, async () => {
    const b = await getBooking(client.id, ref);
    if (!b) return null;
    if (b.status !== 'booked') return { booking: b, already: true };
    const out = { keep: true, now, why: 'Cancelled by the business' };
    if (force) await release(client, { ...b, calUid: null }, out);
    else await release(client, b, out).catch((e) => {
      if (!e?.status) throw e;
      // A refusal is no fault that goes away: it was cancelled or moved in Cal.com itself, or the key is another one by now.
      if (e.status >= 400 && e.status < 500 && e.status !== 429) bad(`Cal.com did not cancel it.${[401, 403].includes(e.status) ? ' It does not accept the key.' : ''} If it is cancelled in Cal.com already, or no longer kept there, take it out here all the same.`, 409, { code: 'ASK' });
      bad(`The appointment is still in Cal.com. ${calcom.calcomProblem(e)}`);
    });
    await audit(actor, 'booking.cancel', `${client.id}:${ref}`, { day: b.day, time: b.time, ...(force && b.calUid ? { onlyHere: true } : {}) });
    return { booking: await getBooking(client.id, ref) };
  });
}

// The days `from`..`to` as the diary page shows them: the appointments, the closed times and the opening times.
export async function agenda(client, { from, days = 7 } = {}, now = new Date()) {
  const s = diaryOf(client), start = isDay(from) ? from : dayOf(now), list = Array.from({ length: Math.min(42, Math.max(1, days)) }, (_, i) => addDays(start, i));
  const blocks = (await db.list('diary_blocks', { where: { clientId: client.id }, sort: 'start', dir: 'asc' }));
  // A number that asked for no more calls is marked here as it is in the other lists, so that no screen offers to ring it.
  const byDay = await Promise.all(list.map((day) => db.list('bookings', { where: { clientId: client.id, day }, sort: 'start', dir: 'asc' }))), marked = await withDoNotCall(byDay.flat(), client.id);
  return list.map((day) => {
    const whole = spanOf(day, 0, 1440), rows = marked.filter((b) => b.day === day && b.status !== UNSURE);
    return { day, label: sayDay(day), open: s.week[weekdayOf(day)], blocks: blocks.filter((b) => overlaps(b, whole)).map(publicBlock), bookings: rows.map(publicBooking) };
  });
}
export const publicBooking = ({ id, clientId, purged, callSid, pending, calUid, at, bookedIn, leftOver, late, told, claimed, ...b }) => ({ ...b, ...(calUid ? { inCalcom: true } : {}) });
const publicBlock = ({ clientId, at, ...b }) => b;

export async function addBlock(client, input, { actor = 'admin', now = new Date() } = {}) {
  if (diaryOf(client).kind === 'calcom') bad('Your free times come from Cal.com. Mark holidays and days off there.');
  const from = input?.from, to = input?.to || from; if (!isDay(from) || !isDay(to)) bad('Choose the day, or the first and the last day.');
  const n = daysBetween(from, to); if (n < 0) bad('The last day is before the first one.'); if (n > MAX.blockDays) bad(`Up to ${MAX.blockDays} days can be closed at a time.`);
  if (to < dayOf(now)) bad('Those days are over.');
  const a = input.start ? fromHhmm(input.start) : 0, b = input.end ? fromHhmm(input.end) : 1440;
  if (a == null || b == null || (n === 0 && a >= b)) bad('Give the closed time as a start and an end, for example 13:00 and 15:00, or leave both empty for the whole day.');
  if (await db.count('diary_blocks', { clientId: client.id }) >= MAX.blocks) bad('That is more closed times than the diary can hold. Remove old ones first.');
  const id = newId('blk'), span = { start: momentOf(from, a).toISOString(), end: momentOf(to, b).toISOString() };
  await db.put('diary_blocks', id, { clientId: client.id, ...span, note: text(input.note, 80), at: now.toISOString() });
  await audit(actor, 'diary.close', client.id, span);
  // Whoever has an appointment in that time is not told by anybody: the screen says so.
  const hit = []; for (let d = from; d <= to; d = addDays(d, 1)) for (const x of await db.list('bookings', { where: standing(client.id, { day: d }) })) if (overlaps(x, span)) hit.push(x);
  return { block: { id, ...span, note: text(input.note, 80) }, affected: (await withDoNotCall(hit.sort(by('start')), client.id)).map(publicBooking) };
}
export async function removeBlock(client, id, { actor = 'admin' } = {}) {
  const b = await db.get('diary_blocks', String(id)); if (!b || b.clientId !== client.id) return false;
  await db.del('diary_blocks', String(id)); await audit(actor, 'diary.open', client.id, { start: b.start, end: b.end }); return true;
}

// ---------------------------------------------------------------- after the call
// Whose appointments were made on this call. The assistant only passed on what it was given, so the number is set right
// here from the voice engine's own report. Where one of the two has no call id, the number and the time decide; a booking
// with another id belongs to another call, and stays with it even when that call is reported late or never.
export async function claimBookings({ clientId, engine, callId, callSid, number, seconds = 0, now = new Date() }) {
  const sid = callIdOf(callSid);
  let rows = sid ? await db.list('bookings', { where: standing(clientId, { callSid: sid }) }) : [];
  if (!rows.length && number) {
    const since = new Date(now.getTime() - (seconds + 600) * 1000).toISOString();
    rows = (await db.list('bookings', { where: standing(clientId, { number, source: 'call' }) })).filter((b) => (!b.callId && b.createdAt >= since && !(sid && b.callSid)) || b.callId === callId);
  }
  const out = [], over = { engine, callId, ...(number ? { number } : {}) };
  for (const b of rows) out.push({ ...b, ...(await db.patch('bookings', b.id, { ...over, claimed: true })) });
  for (const b of await unsureBookings(clientId)) if (!b.callId && (sid && b.callSid ? b.callSid === sid : !!number && b.number === number)) await db.patch('bookings', b.id, over);
  return out.sort(by('start'));
}
// For a call that was reported as failed: whether an appointment was made on it all the same.
export const bookedOnCall = async (clientId, callSid) => { const sid = callIdOf(callSid); return !!sid && (await db.count('bookings', standing(clientId, { callSid: sid }))) > 0; };
// What else this person has coming up: the team decides whether the new appointment was meant to replace it.
export async function otherBookings(clientId, number, refs, now = new Date()) {
  if (!number) return [];
  return (await db.list('bookings', { where: standing(clientId, { number }) })).filter((b) => !refs.includes(b.ref) && b.start > now.toISOString()).sort(by('start'));
}
export const doubtTold = (b) => db.patch('bookings', b.id, { told: true });
export const settleBookings = (rows) => Promise.all(rows.map((b) => db.patch('bookings', b.id, { pending: false })));
// Booked on a call whose report never came, or found in Cal.com after the report: nobody has been told of these yet. One
// that is `claimed` is being told with its call just now.
export const forgottenBookings = async (now, minutes = 15) => (await db.list('bookings', { where: { pending: true }, sort: 'start', dir: 'asc' })).filter((b) => (b.late && b.callId && !b.claimed) || b.createdAt < new Date(now.getTime() - minutes * 60000).toISOString());
export const bookingLine = (b) => `${sayDay(b.day)}, ${sayTime(fromHhmm(b.time))}`;

// ---------------------------------------------------------------- the diary in a calendar app
// A calendar app can send no key, so the address itself is the key. It shows appointments and changes nothing, and
// "Make a new address" (feedNo) ends the old one.
const feedToken = (client) => hmac(cfg.webhookSecret, `diary:${client.id}:${diaryOf(client).feedNo}`).slice(0, 40);
export const feedUrl = (client) => (cfg.webhookSecret && diaryOn(client) ? `${cfg.publicBaseUrl}/diary/${encodeURIComponent(client.id)}/${feedToken(client)}.ics` : null);
export const feedAllowed = (client, token) => !!cfg.webhookSecret && !!client && client.status !== 'churned' && safeEqual(token, feedToken(client));
const icsText = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
const icsTime = (iso) => iso.replace(/[-:]/g, '').replace(/\.\d+/, '');
// Lines of a calendar file are at most 75 bytes long, and a Hindi letter takes three.
function fold(line) {
  const out = []; let cur = '', size = 0;
  for (const ch of line) { const n = Buffer.byteLength(ch); if (size + n > 73) { out.push(cur); cur = ' '; size = 1; } cur += ch; size += n; }
  return [...out, cur].join('\r\n');
}
export async function calendarFile(client, now = new Date()) {
  const from = momentOf(addDays(dayOf(now), -30), 0).toISOString(), rows = (await db.list('bookings', { where: standing(client.id), sort: 'start', dir: 'asc' })).filter((b) => b.start >= from && !b.purged);
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Voice assistant//Diary//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsText(`${client.name}: appointments`)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT15M', 'X-PUBLISHED-TTL:PT15M'];
  for (const b of rows) lines.push('BEGIN:VEVENT', `UID:${b.ref}@voice-assistant`, `DTSTAMP:${icsTime(b.createdAt)}`, `DTSTART:${icsTime(b.start)}`, `DTEND:${icsTime(b.end)}`, `SUMMARY:${icsText([b.name, b.reason].filter(Boolean).join(': '))}`, `DESCRIPTION:${icsText([b.number, b.source === 'call' ? 'Booked by the assistant' : 'Entered by hand', b.toConfirm && 'It has to be confirmed in Cal.com'].filter(Boolean).join('\n'))}`, 'END:VEVENT');
  return [...lines, 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}

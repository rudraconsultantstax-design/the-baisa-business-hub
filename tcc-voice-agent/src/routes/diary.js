// The diary as people work with it: in the client's portal, and in the console by the reseller acting for a client.
// Mounted under /api/v1 beside the rest of the tenant API (routes/tenant.js), so every request is about one client.
import { isDeepStrictEqual } from 'node:util';
import { Router } from 'express';
import { db } from '../db/index.js';
import { wrap, rateLimit } from '../middleware.js';
import { getClient, updateClient, ValidationError } from '../services/clients.js';
import * as diary from '../services/diary.js';
import { diaryOf, diaryOn, weekFromText, hoursBeside, booksFor } from '../services/diary-settings.js';
import { bookingFacts } from '../services/booking-news.js';
import { queueClientEvent, eventIdOf } from '../services/outbox.js';
import { audit } from '../services/audit.js';
import { withDoNotCall } from '../services/lists.js';
import { sampleFacts, spokenProfile, agentKeysFor, ARCHETYPES } from '../verticals/index.js';
import { sendToAssistants, whole } from './tenant.js';
import * as calcom from '../integrations/calcom.js';
import { newId } from '../util/ids.js';
import { aside } from '../util/scope.js';

export const diaryApi = Router();
export const diaryFeed = Router();
const opts = (req) => ({ actor: req.actor });
// An appointment as a screen gets it: with the mark of a number that wants no calls, so that no button offers to ring it.
const shown = async (client, b) => diary.publicBooking((await withDoNotCall([b], client.id))[0]);
const gone = (res) => res.status(404).json({ ok: false, error: 'This appointment is not in the diary any more.' });
const tell = (client, type, b, more = {}, once = '') => queueClientEvent(client, type, { ...bookingFacts(b), ...more }, { id: eventIdOf(type, b.ref, once) });

// Everything the diary page shows: the settings (with a week read from the opening hours line, as a proposal, while
// there are none), and the days asked for.
async function pageOf(req, client = req.client) {
  const p = spokenProfile(client), hours = sampleFacts(client).includes('hours') ? '' : p.hours;
  return {
    settings: diaryOf(client), configured: !!client.diary, on: diaryOn(client), engineCanBook: client.engine !== 'elevenlabs', hours, proposedWeek: client.diary ? null : weekFromText(hours), otherHours: hoursBeside(client, hours),
    forAssistants: agentKeysFor(client).filter((k) => booksFor({ ...client, diary: { on: true } }, k)).map((k) => ({ key: k, label: ARCHETYPES[k].label })),
    hasCalcomKey: !!(await db.get('client_secrets', client.id))?.calcomKey, feedUrl: aside() ? null : diary.feedUrl(client), // the example has no address that a calendar app could open
    days: await diary.agenda(client, { from: req.query.from, days: whole(req.query.days, 'days', { def: 7, min: 1, max: 42 }) }),
  };
}
diaryApi.get('/diary', wrap(async (req, res) => res.json({ ok: true, ...(await pageOf(req)) })));

const NOTES = {
  on: { updated: 'Saved. Your assistant looks into this diary from the next call on and books appointments in it.', updating: 'Saved. Your assistant is being told now and books in this diary within a few minutes.' },
  off: { updated: 'Saved. The diary is off: your assistant takes messages, as before.', updating: 'Saved. The diary is off. Your assistant is being told now.' },
  failed: 'Saved, but the assistant could not be told just now. Our team knows and will finish it. Until then it goes on as before.',
  held: 'Saved. The service is in test mode, so the assistant was not told yet.',
};
diaryApi.patch('/diary', wrap(async (req, res) => {
  const b = req.body || {}, wish = Object.fromEntries(['on', 'kind', 'week', 'slotMinutes', 'capacity', 'noticeMinutes', 'daysAhead', 'meet', 'calcomEventTypeId'].filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
  if (wish.on && req.client.engine === 'elevenlabs') throw new ValidationError('The assistants of this account run on a voice service that cannot look into a diary during a call, so it cannot be switched on.');
  if (b.calcomUser !== undefined && calcom.pageName(b.calcomUser) !== diaryOf(req.client).calcomUser) throw new ValidationError('Enter the Cal.com page by itself first (PUT /diary/calcom): it is looked up there.');
  // The form of a Cal.com event type can ask for things nobody can answer on the phone. That is found out here, when it is
  // chosen, and not by the first caller. The form can also have changed since, so it is looked at with every save. A change that
  // has nothing to do with Cal.com is saved all the same while Cal.com is down, after a short wait.
  const cur = diaryOf(req.client), next = { ...cur, ...wish }, asks = !diaryOn(req.client) || next.kind !== cur.kind || Number(next.calcomEventTypeId) !== Number(cur.calcomEventTypeId);
  if (next.kind === 'calcom' && next.on && next.calcomEventTypeId) {
    const access = await accessOf(req.client);
    if (access.key || access.user) {
      const types = await (asks ? asPerson(() => calcom.eventTypes(access)) : calcom.eventTypes({ ...access, until: Date.now() + 4000 }).catch(() => null)), type = types?.find((t) => t.id === Number(next.calcomEventTypeId));
      if (types && !type) throw new ValidationError('This event type is not on the Cal.com page any more. Load the list again and choose another one.');
      if (type?.cannot) throw new ValidationError(`"${type.title}" cannot be booked by the assistant. ${type.cannot}`);
      if (type) { wish.calcomAsk = type.ask || []; wish.calcomConfirm = !!type.toConfirm; }
    }
  }
  const c = await updateClient(req.client.id, { diary: wish }, req.actor), was = diaryOn(req.client), is = diaryOn(c);
  // The script changes only when the diary goes on or off, or the way of meeting does; the times are looked up on every call.
  const sent = was !== is || (is && diaryOf(req.client).meet !== diaryOf(c).meet) || c.assistantsNeedUpdate ? await sendToAssistants(c.id, { actor: req.actor, why: was === is ? 'its diary was changed' : `its diary was switched ${is ? 'on' : 'off'}` }) : 'unchanged';
  const assistants = ['partly', 'line'].includes(sent) ? 'updated' : sent;
  res.json({ ok: true, ...(await pageOf(req, await getClient(c.id))), assistants, note: assistants === 'unchanged' ? 'Saved.' : NOTES[assistants] || NOTES[is ? 'on' : 'off'][assistants] });
}));
// A new address for calendar apps; the one given out before stops working at once.
diaryApi.post('/diary/feed', wrap(async (req, res) => {
  if (!req.client.diary) throw new ValidationError('Switch the diary on first.');
  const cur = diaryOf(req.client), c = await db.patch('clients', req.client.id, { diary: { ...cur, feedNo: (cur.feedNo || 1) + 1 } });
  await audit(req.actor, 'diary.new_address', req.client.id);
  res.json({ ok: true, feedUrl: diary.feedUrl(c) });
}));

// ---- the business's own Cal.com ----
// With the key when there is one, or else as anybody who opens the public page. The two are kept together only when they
// are one account: with a key of another one, the list and the bookings would not be those of the page.
const accessOf = async (client) => ({ key: (await db.get('client_secrets', client.id))?.calcomKey || '', user: calcom.pageName(diaryOf(client).calcomUser) });
const asPerson = async (work) => { try { return await work(); } catch (e) { throw e instanceof ValidationError ? e : new ValidationError(calcom.calcomProblem(e)); } };
const saveKey = async (id, calcomKey) => { if (!(await db.patch('client_secrets', id, { calcomKey }))) await db.put('client_secrets', id, { calcomKey, at: new Date().toISOString() }); };
// After the page or the key was changed: the event type that callers are booked into has to be one of the new list. If it is
// not, it is taken out and the diary is switched off, or callers would go on being booked into the old calendar.
async function settle(req, types, user) {
  const cur = diaryOf(req.client), type = types.find((t) => t.id === cur.calcomEventTypeId), fits = !cur.calcomEventTypeId || (type && !type.cannot), was = diaryOn(req.client), off = !fits && cur.on && cur.kind === 'calcom';
  const want = { calcomUser: user, ...(type && fits ? { calcomAsk: type.ask || [], calcomConfirm: !!type.toConfirm } : {}), ...(fits ? {} : { calcomEventTypeId: null, calcomAsk: [], calcomConfirm: false }), ...(off ? { on: false } : {}) };
  const c = Object.entries(want).some(([k, v]) => !isDeepStrictEqual(cur[k] || null, v || null)) ? await updateClient(req.client.id, { diary: want }, req.actor) : req.client;
  if (off && was) await sendToAssistants(c.id, { actor: req.actor, why: 'its diary was switched off' });
  return { on: diaryOn(c), calcomEventTypeId: diaryOf(c).calcomEventTypeId, said: off ? ` The event type chosen before ${type ? 'cannot be booked by the assistant' : 'is not there'}, so the diary was switched off: until it is on again, the assistant takes messages.` : '' };
}
const NO_TYPES = 'This Cal.com page shows no event type that people can book. Check the address, or make an event type there first.';
diaryApi.put('/diary/calcom', wrap(async (req, res) => {
  const cur = diaryOf(req.client), stays = { on: diaryOn(req.client), calcomEventTypeId: cur.calcomEventTypeId, said: '' };
  if (req.body?.user !== undefined) {
    const user = calcom.pageName(req.body.user), booking = stays.on && cur.kind === 'calcom'; let { key } = await accessOf(req.client);
    if (!user && req.body.user) throw new ValidationError('That is not the address of a Cal.com page. It looks like cal.com/your-name.');
    if (!user && booking && !key) throw new ValidationError('The assistant is booking on this page. Switch the diary off first, or enter another page.');
    // A key that belongs to somebody else, or that Cal.com does not take any more, goes when a page is entered.
    const other = user && key && (await asPerson(() => calcom.ownerOf(key).catch((e) => { if (e?.status >= 400 && e.status < 500 && e.status !== 429) return null; throw e; }))) !== user; if (other) key = '';
    const types = user || (key && booking) ? await asPerson(() => calcom.eventTypes({ key, user })) : null;
    if (user && !types.length) throw new ValidationError(NO_TYPES);
    const after = types ? await settle(req, types, user) : (await updateClient(req.client.id, { diary: { calcomUser: user } }, req.actor), stays);
    if (other) { await saveKey(req.client.id, null); await audit(req.actor, 'client.secrets', req.client.id, { keys: ['calcomKey'] }); }
    return res.json({ ok: true, hasCalcomKey: !!key, calcomUser: user, on: after.on, calcomEventTypeId: after.calcomEventTypeId, eventTypes: types || [], note: user ? `The page was found.${other ? ' The saved key does not belong to this page, or does not work any more, so it was removed.' : ''}${after.said} Now choose the event type that callers are booked into.` : `The page was removed.${after.said}` });
  }
  const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
  if (key && !/^[\x21-\x7e]{10,200}$/.test(key)) throw new ValidationError('That does not look like a Cal.com key. Copy it again from Cal.com (it is there under Settings, Developer, API keys). It begins with cal_.');
  if (!key && stays.on && cur.kind === 'calcom' && !cur.calcomUser) throw new ValidationError('The assistant is booking with this key. Switch the diary off first, or enter another key.');
  // The page of another account goes when a key is entered. Without a key, what is booked has to be on the page itself.
  const page = calcom.pageName(cur.calcomUser), user = key && page && (await asPerson(() => calcom.ownerOf(key))) !== page ? null : page;
  const types = key || (user && stays.on && cur.kind === 'calcom') ? await asPerson(() => calcom.eventTypes({ key, user })) : null;
  if (key) await saveKey(req.client.id, key); // before the diary, which has to have one of the two at any time
  const after = types ? await settle(req, types, user) : stays;
  if (!key) await saveKey(req.client.id, null);
  await audit(req.actor, 'client.secrets', req.client.id, { keys: ['calcomKey'] });
  const dropped = page && !user ? ' The page that was saved is not from this account, so it was removed.' : '';
  res.json({ ok: true, hasCalcomKey: !!key, calcomUser: user, on: after.on, calcomEventTypeId: after.calcomEventTypeId, eventTypes: types || [], note: key ? `The key works${types.length ? '.' : ', but this Cal.com account has no event type yet. Make one there first.'}${dropped}${after.said}${types.length ? ' Now choose the event type that callers are booked into.' : ''}` : `The key was removed.${after.said}` });
}));
diaryApi.get('/diary/calcom', wrap(async (req, res) => {
  const access = await accessOf(req.client);
  res.json({ ok: true, hasCalcomKey: !!access.key, calcomUser: access.user, eventTypes: access.key || access.user ? await asPerson(() => calcom.eventTypes(access)) : [] });
}));

// ---- appointments ----
// 409 with code ASK: it can be done, but something speaks against it. The screen asks, and sends it again with force.
const asking = (fn) => wrap(async (req, res) => { try { await fn(req, res); } catch (e) { if (e.code !== 'ASK') throw e; res.status(409).json({ ok: false, code: 'ASK', error: e.message }); } });
diaryApi.post('/diary/bookings', asking(async (req, res) => {
  const b = await diary.addByHand(req.client, req.body || {}, opts(req));
  tell(req.client, 'booking.created', b);
  res.status(201).json({ ok: true, booking: diary.publicBooking(b) });
}));
diaryApi.patch('/diary/bookings/:ref', asking(async (req, res) => {
  const r = await diary.moveBooking(req.client, req.params.ref, req.body || {}, opts(req));
  if (!r) return gone(res);
  if (r.from) tell(req.client, 'booking.moved', r.booking, { from: { date: r.from.day, time: r.from.time } }, newId('mv'));
  return res.json({ ok: true, booking: await shown(req.client, r.booking), note: r.from ? 'Moved. The person is not told by the assistant, so let them know.' : 'It is at that time already.' });
}));
diaryApi.post('/diary/bookings/:ref/cancel', asking(async (req, res) => {
  const r = await diary.cancelBooking(req.client, req.params.ref, { ...opts(req), force: req.body?.force === true });
  if (!r) return gone(res);
  if (!r.already) tell(req.client, 'booking.cancelled', r.booking);
  return res.json({ ok: true, booking: await shown(req.client, r.booking), note: r.already ? 'It was cancelled already.' : 'Cancelled. The person is not told by the assistant, so let them know.' });
}));
diaryApi.post('/diary/blocks', wrap(async (req, res) => res.status(201).json({ ok: true, ...(await diary.addBlock(req.client, req.body || {}, opts(req))) })));
diaryApi.delete('/diary/blocks/:id', wrap(async (req, res) => ((await diary.removeBlock(req.client, req.params.id, opts(req))) ? res.json({ ok: true }) : res.status(404).json({ ok: false, error: 'This closed time was removed already.' }))));

// ---- for calendar apps ----
diaryFeed.get('/diary/:clientId/:file', rateLimit({ bucket: 'feed', perMin: 60 }), wrap(async (req, res) => {
  const token = /^([0-9a-f]{40})\.ics$/.exec(req.params.file)?.[1], client = token ? await getClient(req.params.clientId) : null;
  if (!token || !diary.feedAllowed(client, token)) return res.status(404).type('text/plain').send('This calendar address does not work any more. Get the current one from the diary page.');
  res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' });
  return res.type('text/calendar; charset=utf-8').send(await diary.calendarFile(client));
}));

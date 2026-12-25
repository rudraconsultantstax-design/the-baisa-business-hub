// The diary as people work with it: in the client's portal, and in the console by the reseller acting for a client.
// Mounted under /api/v1 beside the rest of the tenant API (routes/tenant.js), so every request is about one client.
import { Router } from 'express';
import { db } from '../db/index.js';
import { wrap, rateLimit } from '../middleware.js';
import { getClient, updateClient, ValidationError } from '../services/clients.js';
import * as diary from '../services/diary.js';
import { diaryOf, diaryOn, weekFromText, booksFor } from '../services/diary-settings.js';
import { bookingFacts } from '../services/booking-news.js';
import { queueClientEvent, eventIdOf } from '../services/outbox.js';
import { audit } from '../services/audit.js';
import { withDoNotCall } from '../services/lists.js';
import { sampleFacts, spokenProfile, agentKeysFor, ARCHETYPES } from '../verticals/index.js';
import { sendToAssistants, whole } from './tenant.js';
import * as calcom from '../integrations/calcom.js';
import { newId } from '../util/ids.js';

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
    settings: diaryOf(client), configured: !!client.diary, on: diaryOn(client), engineCanBook: client.engine !== 'elevenlabs', hours, proposedWeek: client.diary ? null : weekFromText(hours),
    forAssistants: agentKeysFor(client).filter((k) => booksFor({ ...client, diary: { on: true } }, k)).map((k) => ({ key: k, label: ARCHETYPES[k].label })),
    hasCalcomKey: !!(await db.get('client_secrets', client.id))?.calcomKey, feedUrl: diary.feedUrl(client),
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
  const b = req.body || {}, wish = Object.fromEntries(['on', 'kind', 'week', 'slotMinutes', 'capacity', 'noticeMinutes', 'daysAhead', 'calcomEventTypeId'].filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
  if (wish.on && req.client.engine === 'elevenlabs') throw new ValidationError('The assistants of this account run on a voice service that cannot look into a diary during a call, so it cannot be switched on.');
  const c = await updateClient(req.client.id, { diary: wish }, req.actor), was = diaryOn(req.client), is = diaryOn(c);
  // The script changes only when the diary goes on or off; the times are looked up fresh on every call.
  const sent = was !== is || c.assistantsNeedUpdate ? await sendToAssistants(c.id, { actor: req.actor, why: `its diary was switched ${is ? 'on' : 'off'}` }) : 'unchanged';
  const assistants = sent === 'partly' ? 'updated' : sent;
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
const asPerson = async (work) => { try { return await work(); } catch (e) { throw e instanceof ValidationError ? e : new ValidationError(calcom.calcomProblem(e)); } };
diaryApi.put('/diary/calcom', wrap(async (req, res) => {
  const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
  if (key && !/^[\x21-\x7e]{10,200}$/.test(key)) throw new ValidationError('That does not look like a Cal.com key. Copy it again from Cal.com (it is there under Settings, Developer, API keys). It begins with cal_.');
  if (!key && diaryOn(req.client) && diaryOf(req.client).kind === 'calcom') throw new ValidationError('The assistant is booking with this key. Switch the diary off first, or enter another key.');
  const types = key ? await asPerson(() => calcom.eventTypes({ key })) : [];
  if (!(await db.patch('client_secrets', req.client.id, { calcomKey: key || null }))) await db.put('client_secrets', req.client.id, { calcomKey: key || null, at: new Date().toISOString() });
  await audit(req.actor, 'client.secrets', req.client.id, { keys: ['calcomKey'] });
  res.json({ ok: true, hasCalcomKey: !!key, eventTypes: types, note: key ? (types.length ? 'The key works. Now choose the event type that callers are booked into.' : 'The key works, but this Cal.com account has no event type yet. Make one there first.') : 'The key was removed.' });
}));
diaryApi.get('/diary/calcom', wrap(async (req, res) => {
  const key = (await db.get('client_secrets', req.client.id))?.calcomKey;
  res.json({ ok: true, hasCalcomKey: !!key, eventTypes: key ? await asPerson(() => calcom.eventTypes({ key })) : [] });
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

// The diary: what the assistant is told about free times, what it can book while the caller is on the line, what
// happens once the call is over, and what people do with it by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, db, ADMIN, bolnaEvent } from './helpers.js';
import * as clock from '../src/util/clock.js';
import { weekFromText, normalizeDiary, booksFor } from '../src/services/diary-settings.js';
import * as diary from '../src/services/diary.js';
import { createClient, updateClient, getClient } from '../src/services/clients.js';
import { buildAgentSpec } from '../src/verticals/index.js';
import { buildBody, toolToken, webhookToken, parseWebhook } from '../src/engines/bolna.js';
import { announceForgotten } from '../src/services/booking-news.js';
import { analyzeCall, afterBooking } from '../src/services/analysis.js';
import { purgeExpired } from '../src/services/privacy.js';
import { outbox as toClients } from '../src/integrations/client-message.js';
import { sent as alerts } from '../src/integrations/notify.js';
import { flushClientEvents } from '../src/services/events.js';

const env = await boot({ seedData: false });
const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });
test.after(() => env.close());

const NOW = new Date('2026-12-24T06:30:00Z'); // Thursday 24 December, 12:00 in India
const WEEK = { mon: [['10:00', '13:00'], ['17:00', '19:00']], tue: [['10:00', '13:00']], wed: [['10:00', '13:00']], thu: [['10:00', '13:00'], ['17:00', '19:00']], fri: [['10:00', '13:00']], sat: [['10:00', '12:00']], sun: [] };
const ALWAYS = Object.fromEntries(clock.WEEK.map((d) => [d, [['00:00', '24:00']]]));
let made = 0;
async function clinic(settings = {}, more = {}) {
  const id = `clinic-${++made}`, { client, apiKey } = await createClient({ id, name: `Clinic ${made}`, vertical: 'clinic', tier: 'growth', status: 'active', ...more });
  const c = await updateClient(id, { diary: { on: true, week: WEEK, slotMinutes: 30, noticeMinutes: 60, daysAhead: 30, ...settings } });
  return { id: client.id, client: await getClient(id), key: { 'x-api-key': apiKey }, c };
}
const say = (c, o, now = NOW) => diary.freeTimes(c.client, o, now);
const book = (c, o, now = NOW) => diary.bookOnCall(c.client, { agentKey: 'receptionist', name: 'Meena', reason: 'check-up', agreed: 'haan ji', callSid: 'sid-1', number: '9829012345', date: '2026-12-26', time: '10:00', ...o }, now);
const rows = (c, more = {}) => db.list('bookings', { where: { clientId: c.id, ...more }, sort: 'start', dir: 'asc' });

// ---------------------------------------------------------------- days and times
// The alert to the team and the message to the client go out after the voice engine has its answer: wait for both.
const told = async (id) => { for (let i = 0; i < 150 && !(toClients.some((m) => m.clientId === id) && alerts.some((a) => a.meta.clientId === id)); i++) await new Promise((r) => setTimeout(r, 20)); };
test('days and times: India time, whatever the server runs on', () => {
  assert.equal(clock.dayOf(new Date('2026-12-24T18:29:00Z')), '2026-12-24'); assert.equal(clock.dayOf(new Date('2026-12-24T18:30:00Z')), '2026-12-25');
  assert.equal(clock.momentOf('2026-12-26', 660).toISOString(), '2026-12-26T05:30:00.000Z'); assert.equal(clock.momentOf('2026-12-26', 1440).toISOString(), clock.momentOf('2026-12-27', 0).toISOString());
  assert.deepEqual([0, 690, 720, 990, 1439].map(clock.sayTime), ['12:00 am', '11:30 am', '12:00 pm', '4:30 pm', '11:59 pm']);
  assert.equal(clock.sayDay('2026-12-26'), 'Saturday 26 December');
  assert.deepEqual(['24:00', '9:05', '25:00', '10:60', 'x', null].map(clock.fromHhmm), [1440, 545, null, null, null, null]);
});
test('days and times: what an AI may write for a day is understood, and what could mean two things is not guessed', () => {
  const day = (t) => clock.readDay(t, NOW);
  for (const [t, want] of [['2026-12-26', '2026-12-26'], ['26-12-2026', '2026-12-26'], ['26/12', '2026-12-26'], ['December 26th, 2026', '2026-12-26'], ['5 Jan', '2027-01-05'], ['today', '2026-12-24'], ['kal', '2026-12-25'], ['परसों', '2026-12-26'], ['Saturday', '2026-12-26'], ['Thursday', '2026-12-24'], ['२६-१२-२०२६', '2026-12-26'], ['2026-12-26T10:00:00', '2026-12-26'], ['31-02-2027', null], ['next week', null], ['', null], ['26', null]]) assert.equal(day(t), want, t);
  const open = [[600, 1140]], time = (t, o = open) => { const m = clock.readTime(t, o); return m == null ? null : clock.hhmm(m); };
  for (const [t, want] of [['11', '11:00'], ['4', '16:00'], ['04:30', '16:30'], ['4:30 pm', '16:30'], ['16:30', '16:30'], ['12 pm', '12:00'], ['12:00 am', '00:00'], ['shaam 5 baje', '17:00'], ['10:00:00', '10:00'], ['2026-12-26 11:00', '11:00'], ['25:00', null], ['morning', null], ['', null]]) assert.equal(time(t), want, t);
});
test('settings: the opening hours line is read as a week, or not at all', () => {
  const w = (t) => { const x = weekFromText(t); return x && Object.entries(x).filter(([, r]) => r.length).map(([d, r]) => `${d} ${r.map((y) => y.join('-')).join('+')}`).join(', '); };
  assert.equal(w('Mon-Fri 10-7, Sat 10-2, Sunday closed'), 'mon 10:00-19:00, tue 10:00-19:00, wed 10:00-19:00, thu 10:00-19:00, fri 10:00-19:00, sat 10:00-14:00');
  assert.equal(w('Tue, Thu 4pm to 8pm'), 'tue 16:00-20:00, thu 16:00-20:00');
  assert.equal(w('Mon–Tue 9 am – 1 pm & 4 pm – 8 pm'), 'mon 09:00-13:00+16:00-20:00, tue 09:00-13:00+16:00-20:00');
  for (const t of ['by appointment', '', null, 'Mon-Sat', 'call us', '6pm-2am', 'call 98290-12345', 'Mon-Sat 10am-7pm, closed 1pm-2pm', 'Closed Sunday, Monday 10-2, Tue-Sat 10-7', 'Open on Sundays and holidays also, 10am-8pm']) assert.equal(weekFromText(t), null, String(t));
  // Ordinary ways to write it. "Closed on Sunday" once emptied the days in front of it, and the monthly report then had every call "while closed".
  const six = (r) => ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => `${d} ${r}`).join(', '), all = (r) => `${six(r)}, sun ${r}`;
  for (const t of ['Mon-Sat 10am-7pm, closed on Sunday', 'Mon-Sat 10am-7pm. Closed on public holidays', '10am-7pm, closed on Sunday', 'Closed on Sunday, 10am-7pm on other days', 'Closed on Sunday. Mon-Sat 10am-7pm', 'Sunday closed, Mon-Sat 10-7', 'Mon-Sat 10-7, 2nd Saturday closed', 'All days except Sunday 10-7', '10am-7pm Mon to Sat, closed on Sunday', '10 AM - 7 PM (Mon-Sat), closed on Sunday', '10-7 Mon-Sat, closed Sun', 'Sunday holiday, Mon-Sat 10-7', 'Closed on Sundays and public holidays. Mon to Sat 10 to 7']) assert.equal(w(t), six('10:00-19:00'), t);
  for (const t of ['10 AM to 9 PM daily', 'Open 7 days, 10am-9pm', '10am-9pm Monday to Sunday']) assert.equal(w(t), all('10:00-21:00'), t);
  for (const t of ['Mon-Sat 10-1, 4-8', 'Monday to Saturday, 10 am to 1 pm and 4 pm to 8 pm. Closed on Sunday']) assert.equal(w(t), six('10:00-13:00+16:00-20:00'), t);
  assert.equal(w('Mon-Sat 10 AM - 7 PM (Lunch 1-2)'), six('10:00-13:00+14:00-19:00')); assert.equal(w('Sun 10-2, other days 10-8'), `${six('10:00-20:00')}, sun 10:00-14:00`); assert.equal(w('10-7 Mon-Fri, 10-2 Sat'), w('Mon-Fri 10-7, Sat 10-2'));
  assert.match(w('Mon-Sat 9am-9pm, Sunday & holidays 10am-2pm'), /sun 10:00-14:00$/);
  for (const t of ['10am-7pm', 'Mon-Sat 10-7, Sunday by appointment', 'Mon-Sat evening 5-8', 'Mon-Sat 6-9 evening']) { assert.ok(weekFromText(t), 'a proposal somebody looks at'); assert.equal(weekFromText(t, { sure: true }), null, 'not sure enough for a figure nobody checks'); }
});
test('a yes is a yes, and a no in Hindi is a no', () => {
  for (const t of ['', 'no', 'nahi', 'nahin ji', 'नहीं', 'जी नहीं', 'mat karo', 'abhi nahi', 'अभी नहीं, बाद में', "don't book it", 'please don’t', 'not now', 'wait', 'nope', 'cancel', 'not asked yet', 'empty', 'null', '-', 'Meena', 'nahi, rehne do', 'रहने दो', 'theek hai, rehne do', 'ok cancel it', 'book mat karo', 'theek nahi hai', 'ठीक नहीं है', 'theek hai, nahi chahiye', 'haan lekin abhi nahi', 'baad me bata dunga', 'सोच कर बताऊँगी', "I can't come then", 'छोड़ दो', 'the person said no', 'yes but not on that day']) assert.equal(diary.saidYes(t, 'Meena'), false, t);
  for (const t of ['yes', 'haan ji, book kar dijiye', 'हाँ जी, बुक कर दीजिए', 'जी हाँ', 'koi baat nahi, kar do', 'कोई बात नहीं, कर दो', 'No problem, please book it', 'Monday is good', 'bilkul', 'chalega', 'ठीक है', 'haan, aur koi sawaal nahi', 'theek hai, aur kuch nahi chahiye', 'Yes, Meena']) assert.equal(diary.saidYes(t, 'Meena'), true, t);
});
test('settings: what could never work is refused in words, and says which day', () => {
  const set = (x, cur) => normalizeDiary(x, cur, (m) => { throw new Error(m); });
  assert.throws(() => set({ week: { mon: [['19:00', '10:00']] } }), /Monday: 19:00 to 10:00 ends before it starts/);
  assert.throws(() => set({ week: { tue: [['10:00', '14:00'], ['13:00', '15:00']] } }), /Tuesday: two of the opening times overlap/);
  assert.throws(() => set({ week: { funday: [] } }), /not a day of the week/); assert.throws(() => set({ week: { mon: ['10-7'] } }), /Monday/); assert.throws(() => set([]), /object/);
  assert.throws(() => set({ slotMinutes: 3 }), /5 to 240/); assert.throws(() => set({ capacity: 0 }), /1 to 20/); assert.throws(() => set({ daysAhead: 400 }), /1 to 90/); assert.throws(() => set({ on: 'yes' }), /true or false/);
  assert.throws(() => set({ on: true, slotMinutes: 120, week: { mon: [['10:00', '11:00']] } }), /long enough for one appointment of 120 minutes/);
  assert.throws(() => set({ on: true, kind: 'calcom' }), /event type/);
  assert.equal(set({ slotMinutes: '45' }).slotMinutes, 45); assert.equal(set({ week: { mon: [['17:00', '19:00'], ['10:00', '13:00']] } }).week.mon[0][0], '10:00', 'put in order');
  assert.equal(set({ capacity: 2 }, { on: true, week: WEEK, slotMinutes: 20 }).slotMinutes, 20, 'what is not sent stays');
});

// ---------------------------------------------------------------- free times
test('free times: only inside the opening times, not too soon, not on a closed day, not twice', async () => {
  const c = await clinic();
  const today = await say(c, { date: '2026-12-24' });
  assert.deepEqual(today.free, ['5:00 pm', '5:30 pm', '6:00 pm', '6:30 pm'], 'the morning is over, and an hour of notice is kept'); assert.equal(today.day, 'Thursday 24 December');
  assert.deepEqual((await say(c, { date: '2026-12-26' })).free, ['10:00 am', '10:30 am', '11:00 am', '11:30 am'], 'the last one ends when the clinic closes');
  assert.equal((await book(c)).booked, true);
  assert.deepEqual((await say(c, { date: '2026-12-26' })).free, ['10:30 am', '11:00 am', '11:30 am']);
  const sunday = await say(c, { date: '2026-12-27' });
  assert.deepEqual(sunday.free, []); assert.match(sunday.why, /no appointments on that day/); assert.deepEqual(sunday.next.map((n) => n.date), ['2026-12-28', '2026-12-29']); assert.ok(sunday.next.every((n) => n.free.length <= 3));
});
test('free times: a wish is answered with what is near it, and few enough to say on the phone', async () => {
  const c = await clinic({ week: { ...WEEK, mon: [['09:00', '21:00']] } }), monday = (time_of_day) => say(c, { date: '2026-12-28', time_of_day });
  assert.equal((await monday('')).free.length, 6, 'spread over the day'); assert.equal((await monday()).free[0], '9:00 am'); assert.equal((await monday()).free.at(-1), '8:30 pm');
  assert.ok((await monday('evening')).free.every((t) => /^[5-8]:.. pm$/.test(t)));
  const at = await monday('16:00'); assert.equal(at.asked_time_is_free, true); assert.equal(at.asked_for, '4:00 pm'); assert.ok(at.free.includes('4:00 pm'));
  assert.equal((await monday('4')).asked_for, '4:00 pm', 'four means the afternoon when the clinic opens at nine');
  const odd = await monday('16:10'); assert.equal(odd.asked_time_is_free, false); assert.ok(odd.free.includes('4:00 pm') && odd.free.includes('4:30 pm'));
  const none = await say(c, { date: '2026-12-26', time_of_day: 'evening' }); assert.match(none.note, /Nothing is free in the evening/); assert.ok(none.free.length);
});
test('free times: any day, a day that is over, one too far ahead, and a date nobody can read', async () => {
  const c = await clinic();
  const any = await say(c, {}); assert.equal(any.date, '2026-12-24'); assert.ok(any.free.length);
  const late = await diary.freeTimes(c.client, {}, new Date('2026-12-24T17:00:00Z')); assert.equal(late.date, '2026-12-25', 'nothing left today: the next day is offered at once'); assert.ok(late.free.length);
  assert.match((await say(c, { date: '2026-12-01' })).why, /is over. Today is Thursday 24 December, 2026-12-24/);
  assert.match((await say(c, { date: '2027-06-01' })).why, /further ahead/);
  const what = await say(c, { date: 'soon' }); assert.equal(what.ok, false); assert.match(what.problem, /YYYY-MM-DD/);
  const full = await clinic({ week: { fri: [['10:00', '10:30']] }, daysAhead: 5 });
  await book(full, { date: '2026-12-25' }); const no = await say(full, { date: '2026-12-25' });
  assert.match(no.why, /taken/); assert.deepEqual(no.next, []); assert.match(no.note, /team confirms/);
});
test('free times: a closed time is left out, and one reaching over days closes them all', async () => {
  const c = await clinic();
  await diary.addBlock(c.client, { from: '2026-12-26', start: '10:30', end: '11:15' }, { now: NOW });
  assert.deepEqual((await say(c, { date: '2026-12-26' })).free, ['10:00 am', '11:30 am']);
  await diary.addBlock(c.client, { from: '2026-12-28', to: '2026-12-30', note: 'Diwali' }, { now: NOW });
  assert.match((await say(c, { date: '2026-12-29' })).why, /no appointments on that day/);
  assert.deepEqual((await say(c, { date: '2026-12-29' })).next.map((n) => n.date), ['2026-12-31', '2027-01-01']);
});

// ---------------------------------------------------------------- booking during the call
test('booking: twelve callers want the last place at the same moment, and exactly as many get one as there are', async () => {
  for (const capacity of [1, 3]) {
    const c = await clinic({ capacity });
    const got = await Promise.all(Array.from({ length: 12 }, (_, i) => book(c, { name: `Caller ${i}`, callSid: `race-${capacity}-${i}`, number: `98290100${10 + i}` })));
    assert.equal(got.filter((g) => g.booked).length, capacity); assert.equal((await rows(c)).length, capacity);
    const no = got.find((g) => !g.booked); assert.match(no.why, /10:00 am is not free on Saturday 26 December/); assert.ok(no.free.length);
  }
});
test('booking: a second copy of the service cannot give the same place away either', async () => {
  const c = await clinic(); await book(c);
  // As if the other copy had looked before the first one booked: the place itself says no.
  const id = `${c.id}:2026-12-26T10:00:0`; assert.ok(await db.get('bookings', id)); assert.equal(!!(await db.insert('bookings', id, { clientId: c.id })), false);
});
test('booking: said twice it is one appointment, another time moves it, another person gets their own', async () => {
  const c = await clinic();
  const one = await book(c); assert.equal(one.booked, true); assert.equal(one.time, '10:00 am'); assert.equal(one.day, 'Saturday 26 December');
  assert.match((await book(c)).note, /already/); assert.equal((await rows(c)).length, 1);
  const moved = await book(c, { time: '11:00' }); assert.equal(moved.booked, true); assert.match(moved.note, /given back/);
  assert.deepEqual((await rows(c)).map((b) => b.time), ['11:00'], 'the first time is free again');
  assert.equal((await book(c, { name: 'Ravi', time: '10:00' })).booked, true); assert.equal((await rows(c)).length, 2);
  // Another call with the same name is another matter: nothing of an earlier call is touched.
  assert.equal((await book(c, { callSid: 'sid-2', time: '11:30' })).booked, true); assert.equal((await rows(c)).length, 3);
});
test('booking: never without a name, a day or a time, never in the past, and never more than a few', async () => {
  const c = await clinic({ capacity: 20 }), no = async (o, re) => { const r = await book(c, o); assert.equal(r.booked, false, JSON.stringify(o)); assert.match(r.why, re); };
  for (const name of ['', '  ', 'caller', 'Unknown', null, {}]) await no({ name }, /name is missing/);
  await no({ date: 'whenever' }, /date was not understood/); await no({ time: 'early' }, /time was not understood/); await no({ date: '2026-12-20' }, /over/); await no({ date: '2027-03-20' }, /further ahead/);
  for (const agreed of ['', null, 'no', 'Not yet', 'Meena']) { const r = await book(c, { agreed }); assert.equal(r.booked, false); assert.match(r.why, /not agreed yet/); assert.match(r.note, /Saturday 26 December, 10:00 am, Meena, and ask/); }
  await no({ time: '10:15' }, /not free/); await no({ date: '2026-12-27' }, /no appointments/);
  assert.equal((await rows(c)).length, 0, 'nothing was booked by any of these');
  for (const name of ['A One', 'B Two', 'C Three']) assert.equal((await book(c, { name })).booked, true);
  await no({ name: 'D Four' }, /3 appointments were booked on this call/);
  for (const i of [1, 2]) assert.equal((await book(c, { name: `More ${i}`, callSid: 'other' })).booked, true);
  await no({ name: 'One Too Many', callSid: 'third' }, /This number has 5 appointments/);
  assert.equal((await book(c, { name: 'x'.repeat(300), reason: 'line\nbreak\u0000 ' + 'y'.repeat(900), callSid: 's9', number: 'not a number' })).booked, true);
  const [b] = await rows(c, { callSid: 's9' }); assert.equal(b.name.length, 80); assert.equal(b.reason.length, 200); assert.doesNotMatch(b.reason, /[\n\u0000]/); assert.equal(b.number, null);
});

// ---------------------------------------------------------------- what the voice engine is given
test('assistants: the ones that make appointments get the two tools, and nobody else and no account without a diary', async () => {
  const c = await clinic({}, { profile: { transferPhone: '9829099999' } });
  const body = (client, key) => buildBody(buildAgentSpec(client, key), { clientId: client.id }).agent_config.tasks[0].tools_config.api_tools;
  const t = body(c.client, 'receptionist'); assert.deepEqual(t.tools.map((x) => x.name), ['transfer_call_support', 'find_free_times', 'book_appointment']);
  for (const name of ['find_free_times', 'book_appointment']) {
    const def = t.tools.find((x) => x.name === name), p = t.tools_params[name], param = JSON.parse(p.param), keys = Object.keys(def.parameters.properties);
    assert.equal(def.key, 'custom_task'); assert.ok(def.pre_call_message); assert.equal(p.method, 'POST'); assert.equal(p.api_token, `Bearer ${toolToken(c.id, 'receptionist')}`);
    assert.match(p.url, new RegExp(`/tools/${c.id}/receptionist/`)); assert.deepEqual(param, Object.fromEntries(keys.map((k) => [k, `%(${k})s`]))); assert.deepEqual(def.parameters.required, keys, 'a blank the AI leaves out would break the request');
  }
  const prompt = buildAgentSpec(c.client, 'receptionist').systemPrompt; assert.match(prompt, /APPOINTMENTS: you can look into the diary/); assert.doesNotMatch(prompt, /You cannot see the diary/); assert.match(prompt, /cannot see, change or cancel appointments that were made earlier/);
  assert.ok(!(body(c.client, 'feedback')?.tools || []).some((x) => x.name === 'find_free_times')); assert.ok(!(body(c.client, 'payment_reminder')?.tools || []).some((x) => x.name === 'book_appointment'));
  const off = await updateClient(c.id, { diary: { on: false } }), plain = await getClient(c.id); assert.equal(off.diary.on, false);
  assert.deepEqual(body(plain, 'receptionist').tools.map((x) => x.name), ['transfer_call_support']); assert.match(buildAgentSpec(plain, 'receptionist').systemPrompt, /You cannot see the diary/);
  assert.equal(booksFor({ ...c.client, engine: 'elevenlabs' }, 'receptionist'), false, 'the other voice service has no such tools');
});
test('assistants: an account that never used the diary is sent exactly what it was sent before', async () => {
  const { client } = await createClient({ id: 'plain-one', name: 'Plain One', vertical: 'clinic', tier: 'growth' });
  const cfgOf = (c) => JSON.stringify(buildBody(buildAgentSpec(c, 'receptionist'), { clientId: c.id }));
  assert.equal(cfgOf(await getClient('plain-one')), cfgOf({ ...client, diary: { on: false } })); assert.doesNotMatch(cfgOf(client), /api_tools|find_free_times|APPOINTMENTS/);
});
test('during the call: only the assistant itself is answered, and a "no" is an ordinary answer', async () => {
  const c = await clinic({ week: ALWAYS }), other = await clinic({ week: ALWAYS }), day = clock.addDays(clock.dayOf(new Date()), 2);
  const at = (id, tool, body, token, agent = 'receptionist') => env.post(`/tools/${id}/${agent}/${tool}`, body, token === undefined ? {} : { authorization: `Bearer ${token}` });
  for (const token of [undefined, '', 'x', toolToken(other.id, 'receptionist'), toolToken(c.id, 'appointment'), webhookToken(c.id, 'receptionist')]) assert.equal((await at(c.id, 'free-times', { date: day }, token)).status, 401);
  const key = toolToken(c.id, 'receptionist'), free = await at(c.id, 'free-times', { date: day, time_of_day: 'morning' }, key);
  assert.equal(free.status, 200); assert.ok(free.json.free.length);
  const yes = await at(c.id, 'book', { date: day, time: '11:00', name: 'Meena', reason: 'tooth ache', agreed: 'yes', call_sid: 'live-1', from_number: '+919829012345', to_number: '+911400000009' }, key);
  assert.equal(yes.json.booked, true); const [b] = await rows(c); assert.equal(b.number, '+919829012345'); assert.equal(b.agentKey, 'receptionist'); assert.equal(b.source, 'call');
  const out = await at(c.id, 'book', { date: day, time: '12:00', name: 'Ravi', agreed: 'yes', call_sid: 'live-2', from_number: '+911400000009', to_number: '+919829054321' }, toolToken(c.id, 'recall_reminder'), 'recall_reminder');
  assert.equal(out.json.booked, true); assert.equal((await rows(c, { name: 'Ravi' }))[0].number, '+919829054321', 'on a call we placed, the person is the one who was rung');
  assert.equal((await at(c.id, 'free-times', undefined, key)).status, 200, 'no body at all'); assert.equal((await at(c.id, 'book', [1, 2], key)).json.booked, false);
  await updateClient(c.id, { diary: { on: false } }); const off = await at(c.id, 'book', { date: day, time: '13:00', name: 'Late', agreed: 'yes' }, key);
  assert.equal(off.status, 200); assert.equal(off.json.booked, false); assert.match(off.json.note, /team confirms/); assert.equal((await rows(c)).length, 2);
  assert.equal((await at(c.id, 'book', { date: day, time: '13:00', name: 'X' }, toolToken(c.id, 'feedback'), 'feedback')).json.booked, false, 'an assistant without a diary');
  assert.equal((await at('nobody', 'free-times', {}, toolToken('nobody', 'receptionist'))).json.ok, false);
});

// ---------------------------------------------------------------- when the call is over
const hook = (id, agent, ev) => env.post(`/webhooks/bolna?client_id=${id}&agent=${agent}&token=${webhookToken(id, agent)}`, ev);
const inbound = (from, sid, over = {}) => bolnaEvent({ transcript: 'assistant: Namaste\nuser: mujhe appointment chahiye Saturday ko\nassistant: booked\nuser: thank you', ...over, telephony_data: { call_type: 'inbound', from_number: from, to_number: '+911400000009', provider_call_id: sid } });
test('after the call: whoever has an appointment is not on the list of people to ring back, and everybody is told once', async () => {
  const c = await clinic({ week: ALWAYS }, { phone: '9829000001' }), day = clock.addDays(clock.dayOf(new Date()), 3), now = new Date();
  await updateClient(c.id, { webhookUrl: 'https://93.184.216.34/clinic' }); const events = []; globalThis.fetch = async (u, o) => { if (!String(u).startsWith('https://93.184.216.34')) return realFetch(u, o); events.push(JSON.parse(o.body)); return new Response('{}', { status: 200 }); };
  // The number the assistant passed on was wrong: the voice engine's own report puts it right.
  assert.equal((await book(c, { date: day, time: '11:00', callSid: 'sid-over', number: '9000000000' }, now)).booked, true);
  assert.equal((await book(c, { date: day, time: '12:00', callSid: 'sid-other', number: '9829012345', name: 'Meena S' }, now)).booked, true);
  alerts.length = 0; toClients.length = 0; process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/messages';
  try {
    const ev = inbound('+919829012345', 'sid-over', { extracted_data: { name: 'Meena', callback_time: 'Saturday 11', lead_temperature: 'hot', needs_human: 'false' } });
    const r = await hook(c.id, 'receptionist', ev); assert.equal(r.json.outcome, 'booked'); assert.deepEqual(r.json.booked.map((b) => b.time), ['11:00']); assert.equal(r.json.escalated, undefined);
    const call = await db.get('calls', `bolna:${ev.id}`); assert.equal(call.followUp, null); assert.equal(call.outcome, 'booked'); assert.equal(call.bookings[0].day, day); assert.doesNotMatch(JSON.stringify(call.bookings), /Meena|98290/, 'who it was stays in the diary');
    const [b] = await rows(c, { callSid: 'sid-over' }); assert.equal(b.number, '+919829012345'); assert.equal(b.callId, ev.id);
    const mine = alerts.filter((a) => /new appointment/.test(a.message)); assert.equal(mine.length, 1); assert.match(mine[0].message, /Meena, .*11:00 am \(check-up\)\. Phone: \+919829012345/); assert.match(mine[0].message, /also has an appointment on .*12:00 pm/);
    assert.equal(alerts.some((a) => /callback needed/.test(a.message)), false);
    await flushClientEvents(); await new Promise((r2) => setTimeout(r2, 60));
    assert.deepEqual(events.map((e) => e.type).sort(), ['booking.created', 'call.completed', 'lead.updated']); const e = events.find((x) => x.type === 'booking.created').data; assert.deepEqual([e.date, e.time, e.name, e.number, e.source], [day, '11:00', 'Meena', '+919829012345', 'call']);
    await told(c.id);
    assert.equal(toClients.length, 1); assert.equal(toClients[0].kind, 'new_appointment'); assert.equal(toClients[0].to, '+919829000001'); assert.equal(toClients[0].values.length, 5);
    // The same report once more, and the scheduler a while later: nobody hears of it twice.
    await hook(c.id, 'receptionist', ev); await db.del('bookings', (await rows(c, { callSid: 'sid-other' }))[0].id); await announceForgotten(new Date(now.getTime() + 3600000));
    assert.equal(alerts.filter((a) => a.meta.clientId === c.id && /new appointment/.test(a.message)).length, 1); assert.equal(toClients.filter((m) => m.clientId === c.id).length, 1);
  } finally { delete process.env.CLIENT_MESSAGE_URL; }
});
test('after the call: somebody who also asked for a person, was unhappy or wants no more calls is still seen to', async () => {
  const c = await clinic({ week: ALWAYS }), day = clock.addDays(clock.dayOf(new Date()), 3);
  await book(c, { date: day, callSid: 'sid-person' }, new Date());
  const r = await hook(c.id, 'receptionist', inbound('+919829012345', 'sid-person', { transcript: 'user: appointment chahiye\nassistant: booked\nuser: aur manager se baat karni hai', extracted_data: { needs_human: 'true' } }));
  const call = await db.get('calls', `bolna:${r.json.executionId}`); assert.equal(call.outcome, 'booked'); assert.equal(call.followUp, 'open'); assert.match(call.followUpReason, /Asked for a person/);
  await book(c, { date: day, time: '15:00', callSid: 'sid-stop', name: 'Stop' }, new Date());
  const s = await hook(c.id, 'receptionist', inbound('+919829012345', 'sid-stop', { transcript: 'user: do not call me again', extracted_data: { opt_out: 'true' } })); assert.equal(s.json.optOut, true); assert.equal(s.json.outcome, 'opt_out');
  const hot = analyzeCall({ transcript: 'user: haan', extracted: { lead_temperature: 'hot', callback_time: 'kal' }, agentKey: 'receptionist' }); assert.equal(hot.escalate, true); const b = afterBooking(hot); assert.deepEqual([b.escalate, b.callbackReason, b.outcome, b.followUpKind, b.needsHuman], [false, null, 'booked', null, false]);
  const data = afterBooking(analyzeCall({ transcript: 'user: mera data delete kar do', extracted: { callback_time: 'kal' }, agentKey: 'receptionist' })); if (data.dataRequest) { assert.equal(data.followUpKind, 'data_request'); assert.equal(data.escalate, true); }
});
test('after the call: without a matching call id the number and the time decide, and an old appointment is left alone', async () => {
  const c = await clinic({ week: ALWAYS }), day = clock.addDays(clock.dayOf(new Date()), 3), now = new Date();
  await book(c, { date: day, time: '09:00', callSid: 'long-ago' }, new Date(now.getTime() - 3 * 3600000)); await book(c, { date: day, time: '10:00', callSid: '' }, now);
  const r = await hook(c.id, 'receptionist', inbound('+919829012345', undefined)); assert.deepEqual(r.json.booked.map((b) => b.time), ['10:00']);
  const none = await hook(c.id, 'receptionist', inbound('+919829077777', 'nothing-booked')); assert.equal(none.json.booked, undefined); assert.notEqual(none.json.outcome, 'booked');
  assert.equal(parseWebhook({ body: inbound('+919829012345', 'abc'), query: { client_id: c.id, agent: 'receptionist', token: webhookToken(c.id, 'receptionist') } }).callSid, 'abc');
});
test('an appointment whose call was never reported is told a quarter of an hour later, once', async () => {
  const c = await clinic(); await book(c, { callSid: 'lost' }); await book(c, { callSid: 'lost', name: 'Ravi', time: '11:00' }); alerts.length = 0;
  const mine = () => alerts.filter((a) => a.meta.clientId === c.id);
  await announceForgotten(new Date(NOW.getTime() + 10 * 60000)); assert.equal(mine().length, 0, 'the call may still be going on');
  await announceForgotten(new Date(NOW.getTime() + 20 * 60000)); assert.equal(mine().length, 1); assert.match(mine()[0].message, /new appointments\. Meena.*; Ravi/);
  await announceForgotten(new Date(NOW.getTime() + 30 * 60000)); assert.equal(mine().length, 1);
});

// ---------------------------------------------------------------- by hand
test('the diary page: settings, a proposal from the opening hours, and what each change does', async () => {
  const { client, apiKey } = await createClient({ name: 'Page Clinic', vertical: 'clinic', tier: 'growth', status: 'active', profile: { hours: 'Mon-Fri 10am-6pm, Sat 10am-1pm' } }), key = { 'x-api-key': apiKey };
  const fresh = (await env.get('/api/v1/diary', key)).json; assert.equal(fresh.configured, false); assert.equal(fresh.on, false); assert.deepEqual(fresh.proposedWeek.sat, [['10:00', '13:00']]); assert.equal(fresh.days.length, 7); assert.equal(fresh.feedUrl, null); assert.ok(fresh.forAssistants.some((a) => a.key === 'receptionist'));
  const on = await env.patch('/api/v1/diary', { on: true, week: fresh.proposedWeek, slotMinutes: 20 }, key); assert.equal(on.status, 200); assert.equal(on.json.on, true); assert.match(on.json.note, /books appointments/); assert.match(on.json.feedUrl, /\/diary\/page-clinic\/[0-9a-f]{40}\.ics$/);
  assert.equal((await env.patch('/api/v1/diary', { capacity: 2 }, key)).json.assistants, 'unchanged', 'the script does not change with the times');
  const bad = await env.patch('/api/v1/diary', { slotMinutes: 1 }, key); assert.equal(bad.status, 400); assert.match(bad.json.error, /5 to 240/); assert.equal((await env.patch('/api/v1/diary', { on: true, kind: 'calcom', calcomEventTypeId: 5 }, key)).status, 400, 'no key yet');
  assert.equal((await getClient(client.id)).diary.slotMinutes, 20); assert.equal((await env.get('/api/v1/diary?days=99', key)).json.days.length, 42); assert.equal((await env.get('/api/v1/diary?days=x', key)).status, 400);
  assert.equal((await env.get('/api/v1/me', key)).json.client.diary.on, true);
});
test('the console: switching the diary on tells the assistants too, checks Cal.com, and a reset does not bring an old calendar address back', async () => {
  const c = await clinic(), path = `/api/admin/clients/${c.id}`, feed = new URL(diary.feedUrl(c.client)).pathname; await env.patch(path, { diary: { on: false } }, ADMIN);
  const on = await env.patch(path, { diary: { on: true } }, ADMIN); assert.equal(on.status, 200); assert.equal(on.json.assistants, 'updated'); assert.equal((await env.patch(path, { diary: { capacity: 3 } }, ADMIN)).json.assistants, 'unchanged');
  const no = await env.patch(path, { diary: { kind: 'calcom', calcomEventTypeId: 5 } }, ADMIN); assert.equal(no.status, 400); assert.match(no.json.error, /Cal\.com key/);
  await db.put('client_secrets', c.id, { calcomKey: 'cal_test_1234567890' }); const mail = await env.patch(path, { diary: { kind: 'calcom', calcomEventTypeId: 5 } }, ADMIN); assert.equal(mail.status, 400); assert.match(mail.json.error, /e-mail address/);
  await env.patch(path, { diary: null }, ADMIN); await env.patch(path, { diary: { on: true, week: WEEK } }, ADMIN); assert.notEqual(new URL(diary.feedUrl(await getClient(c.id))).pathname, feed); assert.equal((await env.get(feed)).status, 404);
});
test('by hand: anything goes once a person has said so, and a cancelled place is free again', async () => {
  const c = await clinic({ week: ALWAYS, slotMinutes: 60 }), day = clock.addDays(clock.dayOf(new Date()), 4), add = (o) => env.post('/api/v1/diary/bookings', { date: day, time: '11:00', name: 'Kavita', number: '98290 11111', reason: 'x-ray', ...o }, c.key);
  const a = await add(); assert.equal(a.status, 201); assert.equal(a.json.booking.number, '+919829011111'); assert.equal(a.json.booking.source, 'hand'); assert.equal('clientId' in a.json.booking || 'id' in a.json.booking, false);
  const twice = await add({ name: 'Second' }); assert.equal(twice.status, 409); assert.equal(twice.json.code, 'ASK'); assert.match(twice.json.error, /already have Kavita/); assert.equal((await add({ name: 'Second', force: true })).status, 201);
  for (const o of [{ name: '' }, { number: '123' }, { date: 'soon' }, { time: '24:00' }, { date: '2029-01-01' }]) assert.equal((await add(o)).status, 400, JSON.stringify(o));
  const ref = a.json.booking.ref, move = (o) => env.patch(`/api/v1/diary/bookings/${ref}`, o, c.key);
  const m = await move({ date: day, time: '15:00' }); assert.equal(m.status, 200); assert.equal(m.json.booking.time, '15:00'); assert.equal(m.json.booking.ref, ref); assert.equal(m.json.booking.name, 'Kavita'); assert.equal((await rows(c, { ref })).length, 1);
  assert.equal((await move({ date: day, time: '15:00' })).status, 200, 'the same time is no change'); assert.equal((await move({ date: '2020-01-01', time: '15:00' })).status, 400);
  const x = await env.post(`/api/v1/diary/bookings/${ref}/cancel`, {}, c.key); assert.equal(x.json.booking.status, 'cancelled'); assert.match((await env.post(`/api/v1/diary/bookings/${ref}/cancel`, {}, c.key)).json.note, /already/); assert.equal((await move({ date: day, time: '16:00' })).status, 400);
  assert.equal((await add({ time: '15:00', name: 'New' })).status, 201, 'the place is free again');
  const page = (await env.get(`/api/v1/diary?from=${day}&days=1`, c.key)).json.days[0]; assert.deepEqual(page.bookings.map((b) => [b.name, b.time, b.status]).sort(), [['Kavita', '15:00', 'cancelled'], ['New', '15:00', 'booked'], ['Second', '11:00', 'booked']]);
  const log = await db.list('audit', { where: { action: 'booking.cancel' } }); assert.ok(log.some((l) => l.target === `${c.id}:${ref}`)); assert.doesNotMatch(JSON.stringify(log), /Kavita|98290/);
});
test('by hand: closed days name the appointments that are in them', async () => {
  const c = await clinic({ week: ALWAYS }), day = clock.addDays(clock.dayOf(new Date()), 5); await env.post('/api/v1/diary/bookings', { date: day, time: '11:00', name: 'Kavita' }, c.key);
  const b = await env.post('/api/v1/diary/blocks', { from: day, note: 'Holiday' }, c.key); assert.equal(b.status, 201); assert.deepEqual(b.json.affected.map((x) => x.name), ['Kavita']);
  assert.equal((await env.post('/api/v1/diary/bookings', { date: day, time: '15:00', name: 'No' }, c.key)).status, 409); assert.equal((await env.get(`/api/v1/diary?from=${day}`, c.key)).json.days[0].blocks[0].note, 'Holiday');
  for (const o of [{}, { from: day, to: clock.addDays(day, -1) }, { from: day, to: clock.addDays(day, 100) }, { from: day, start: '15:00', end: '13:00' }, { from: '2020-01-01' }]) assert.equal((await env.post('/api/v1/diary/blocks', o, c.key)).status, 400, JSON.stringify(o));
  assert.equal((await env.call('DELETE', `/api/v1/diary/blocks/${b.json.block.id}`, { headers: c.key })).status, 200); assert.equal((await env.call('DELETE', `/api/v1/diary/blocks/${b.json.block.id}`, { headers: c.key })).status, 404);
});
test('one business never reaches into another one\'s diary', async () => {
  const a = await clinic({ week: ALWAYS }), b = await clinic({ week: ALWAYS }), day = clock.addDays(clock.dayOf(new Date()), 4), mine = (await env.post('/api/v1/diary/bookings', { date: day, time: '11:00', name: 'Kavita' }, a.key)).json.booking, block = (await env.post('/api/v1/diary/blocks', { from: day }, a.key)).json.block;
  for (const r of [await env.patch(`/api/v1/diary/bookings/${mine.ref}`, { date: day, time: '12:00' }, b.key), await env.post(`/api/v1/diary/bookings/${mine.ref}/cancel`, {}, b.key), await env.call('DELETE', `/api/v1/diary/blocks/${block.id}`, { headers: b.key })]) assert.equal(r.status, 404);
  const seen = (await env.get(`/api/v1/diary?from=${day}`, b.key)).json.days[0]; assert.deepEqual([seen.bookings, seen.blocks], [[], []]); assert.equal((await env.get('/api/v1/diary')).status, 401);
  assert.equal((await env.get(`/api/v1/diary?from=${day}`, { ...ADMIN, 'x-client-id': a.id })).json.days[0].bookings.length, 1, 'the reseller acts for a client');
});
test('calendar apps: the private address shows the appointments, and a new one ends the old one', async () => {
  const c = await clinic({ week: ALWAYS }), day = clock.addDays(clock.dayOf(new Date()), 4); await env.post('/api/v1/diary/bookings', { date: day, time: '11:00', name: 'मीना, the "first"; one', number: '9829011111', reason: 'दाँत दर्द, कल से बहुत ज़्यादा है और खाना खाने में दिक्कत होती है' }, c.key);
  const path = async () => new URL((await env.get('/api/v1/diary', c.key)).json.feedUrl).pathname, first = await path(), f = await env.get(first); assert.equal(f.status, 200); assert.match(f.headers.get('content-type'), /text\/calendar/);
  assert.match(f.text, /BEGIN:VEVENT\r\n/); assert.ok(f.text.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)); const whole = f.text.replace(/\r\n /g, ''); assert.match(whole, /SUMMARY:मीना\\, the "first"\\; one: दाँत दर्द/); assert.match(whole, new RegExp(`DTSTART:${day.replace(/-/g, '')}T053000Z`));
  for (const p of [first.replace(/[0-9a-f]{40}/, 'a'.repeat(40)), first.replace('.ics', ''), first.replace(c.id, 'clinic-1')]) assert.equal((await env.get(p)).status, 404);
  const second = new URL((await env.post('/api/v1/diary/feed', {}, c.key)).json.feedUrl).pathname; assert.notEqual(second, first); assert.equal((await env.get(first)).status, 404); assert.equal((await env.get(second)).status, 200);
});
test('privacy: an appointment is part of what is held, goes with an erasure, and loses its name in time', async () => {
  const c = await clinic({ week: ALWAYS }), day = clock.addDays(clock.dayOf(new Date()), 4), add = (name, number) => env.post('/api/v1/diary/bookings', { date: day, time: '11:00', name, number, force: true }, c.key); await add('Gone', '9829022222'); await add('Stays', '9829033333');
  assert.equal((await env.post('/api/v1/privacy/export', { number: '9829022222' }, c.key)).json.data.bookings.length, 1); assert.equal((await env.post('/api/v1/privacy/erase', { number: '9829022222' }, c.key)).json.erased.bookings, 1); assert.deepEqual((await rows(c)).map((b) => b.name), ['Stays']);
  await purgeExpired(new Date(Date.now() + 80 * 86400000)); assert.equal((await rows(c))[0].name, 'Stays', 'kept from the day of the appointment on'); await purgeExpired(new Date(Date.now() + 100 * 86400000)); assert.equal((await rows(c))[0].name, '');
});
test('free times: asked for one of the last days, the earlier ones are offered', async () => {
  const c = await clinic({ daysAhead: 3 }), r = await say(c, { date: '2026-12-27' }); assert.deepEqual(r.next.map((n) => n.date), ['2026-12-24', '2026-12-25']); assert.match(r.note, /offer the next days/);
  assert.equal((await book(c, { date: '2026-12-27' })).next.length, 2); const full = await clinic({ daysAhead: 3, week: { sat: [['10:00', '10:30']] } }); await book(full, { callSid: 'first' });
  const none = await book(full, { date: '2026-12-27', callSid: 'second', number: '9829054321' }); assert.deepEqual(none.next, []); assert.match(none.note, /team confirms/); assert.doesNotMatch(none.note, /Offer these/);
});
test('booking: a word in the place of the call id joins no strangers, and without one a repeat is still a repeat', async () => {
  const c = await clinic();
  for (const [i, sid] of ['None', 'null', '%(call_sid)s'].entries()) {
    const day = ['2026-12-25', '2026-12-28', '2026-12-29'][i], a = await book(c, { date: day, callSid: sid, number: `982901234${i}` }), b = await book(c, { date: day, time: '11:00', callSid: sid, number: `982905432${i}` });
    assert.ok(a.booked && b.booked); assert.doesNotMatch(b.note, /given back/); assert.equal((await rows(c, { day })).length, 2, 'both Meenas keep their time');
  }
  const made = await clinic(); assert.equal((await book(made, { callSid: 'made-up' })).booked, true); await book(made, { callSid: 'made-up', number: '9829054321', time: '11:00' }); assert.equal((await rows(made)).length, 2, 'another number is another caller, whatever the id says');
  const d = await clinic(); assert.equal((await book(d, { callSid: '' })).booked, true); assert.match((await book(d, { callSid: '' })).note, /booked already/);
  assert.match((await book(d, { callSid: '', time: '11:00' })).note, /given back/); assert.deepEqual((await rows(d)).map((b) => b.time), ['11:00']);
});
test('booking: "Ravi" and "Ravi Kumar" are one person, and a misheard name is not told that the time is taken', async () => {
  const c = await clinic(); await book(c, { name: 'Ravi' }); assert.match((await book(c, { name: 'Ravi Kumar', time: '11:00' })).note, /given back/); assert.deepEqual((await rows(c)).map((b) => [b.time, b.name]), [['11:00', 'Ravi Kumar']]);
  await book(c, { name: 'Ravi Kumar Verma', time: '11:00' }); assert.equal((await rows(c))[0].name, 'Ravi Kumar Verma', 'the whole name is kept');
  const no = await book(c, { name: 'Mohit', time: '11:00' }); assert.equal(no.booked, false); assert.match(no.why, /booked on this call already, for Ravi/); assert.match(no.note, /misheard/);
  await book(c, { name: 'Sharma', time: '10:00' }); await book(c, { name: 'Priya Sharma', time: '10:30' }); assert.equal((await rows(c)).length, 3, 'these may be two people');
});
test('after the call: a second call takes nothing from the first, and the message left on it is kept', async () => {
  const c = await clinic({ week: ALWAYS }), day = clock.addDays(clock.dayOf(new Date()), 3); await book(c, { date: day, callSid: 'CALL-A' }, new Date());
  const b = await hook(c.id, 'receptionist', inbound('+919829012345', 'CALL-B', { transcript: 'user: mere bill ke baare mein 6 baje call back kijiye', extracted_data: { callback_time: '6 pm', needs_human: 'true' } })); assert.equal(b.json.booked, undefined); assert.equal((await db.get('calls', `bolna:${b.json.executionId}`)).followUp, 'open');
  const a = await hook(c.id, 'receptionist', inbound('+919829012345', 'CALL-A')); assert.equal(a.json.outcome, 'booked');
  const long = 'x'.repeat(103); await book(c, { date: day, time: '15:00', name: 'Long', callSid: long, number: '9829054321' }, new Date()); assert.equal((await hook(c.id, 'receptionist', inbound('+919829054321', long))).json.outcome, 'booked', 'an id longer than what is kept of it');
});
test('after the call: a new time for an appointment made elsewhere leaves somebody the old one to take out', async () => {
  const c = await clinic({ week: ALWAYS }), day = clock.addDays(clock.dayOf(new Date()), 3); await book(c, { agentKey: 'appointment', date: day, callSid: 'moved' }, new Date()); alerts.length = 0;
  const ev = bolnaEvent({ transcript: 'user: us din nahi aa sakti, kal 10 baje\nassistant: booked', extracted_data: { new_preferred_time: 'Monday 10 am', needs_human: 'false' }, telephony_data: { call_type: 'outbound', to_number: '+919829012345', from_number: '+911400000009', provider_call_id: 'moved' } });
  const r = await hook(c.id, 'appointment', ev), call = await db.get('calls', `bolna:${ev.id}`); assert.equal(r.json.outcome, 'booked'); assert.equal(call.followUp, 'open'); assert.match(call.followUpReason, /take out the old appointment/); assert.ok(alerts.some((x) => /take out the old appointment/.test(x.message)));
});
test('assistants that book get the time for it, and no rules against it', async () => {
  const c = await clinic(), off = await updateClient((await clinic()).id, { diary: { on: false } });
  for (const k of ['appointment', 'recall_reminder', 'site_visit', 'reactivation']) {
    const on = buildAgentSpec(c.client, k), was = buildAgentSpec(off, k); assert.equal(on.terminate, 240, k); assert.ok(was.terminate <= 120); assert.match(was.systemPrompt, /under \d+ seconds/i); const note = /NOTE: .*/.exec(on.systemPrompt)[0]; assert.doesNotMatch(note, /under \d+|\.\.| \./i, note);
    assert.match(on.systemPrompt, /A time that find_free_times gave you is always allowed/); assert.doesNotMatch(was.systemPrompt, /find_free_times/); assert.ok(on.extract.includes('needs_human'));
  }
  assert.equal(buildAgentSpec(c.client, 'receptionist').terminate, 300); assert.match(buildAgentSpec(c.client, 'receptionist').systemPrompt, /\(4\) if nothing was booked, say what the team does next/); assert.equal(buildAgentSpec(c.client, 'feedback').terminate, 120); assert.ok(!buildAgentSpec(off, 'lead_qualify').extract.includes('needs_human'));
});
test('the calendar address stands in no log, and a number that wants no calls is marked in the diary', async () => {
  const c = await clinic({ week: ALWAYS }), feed = new URL(diary.feedUrl(c.client)).pathname, token = feed.split('/').at(-1), seen = [], keep = [process.stdout.write, process.stderr.write, console.log, console.error];
  const level = process.env.LOG_LEVEL; process.env.LOG_LEVEL = 'info'; for (const o of [process.stdout, process.stderr]) { const w = o.write.bind(o); o.write = (x, ...r) => { seen.push(String(x)); return w(x, ...r); }; } console.log = console.error = (...x) => { seen.push(x.join(' ')); };
  try { assert.equal((await env.get(feed)).status, 200); await env.get(`/diary/${c.id}/wrong.ics`); } finally { [process.stdout.write, process.stderr.write, console.log, console.error] = keep; if (level === undefined) delete process.env.LOG_LEVEL; else process.env.LOG_LEVEL = level; }
  assert.ok(!seen.join('').includes(token.slice(0, 20)));
  const day = clock.addDays(clock.dayOf(new Date()), 1); await env.post('/api/v1/diary/bookings', { date: day, time: '11:00', name: 'Meena', number: '9829012345' }, c.key); await env.post('/api/v1/optout', { number: '9829012345' }, c.key);
  const page = (await env.get(`/api/v1/diary?from=${day}&days=1`, c.key)).json, [b] = page.days[0].bookings; assert.equal(b.doNotCall, true);
  assert.equal((await env.post('/api/v1/diary/blocks', { from: day }, c.key)).json.affected[0].doNotCall, true); assert.equal((await env.patch(`/api/v1/diary/bookings/${b.ref}`, { date: day, time: '15:00', force: true }, c.key)).json.booking.doNotCall, true);
});

// ---------------------------------------------------------------- Cal.com
test('Cal.com: its times are offered, a place is booked there, and a moved one is given back', async () => {
  const c = await clinic({}, { email: 'desk@clinic.example' }); await db.put('client_secrets', c.id, { calcomKey: 'cal_test_1234567890' }); await updateClient(c.id, { diary: { kind: 'calcom', calcomEventTypeId: 77 } }); c.client = await getClient(c.id);
  const asked = []; let taken = false; globalThis.fetch = async (u, o = {}) => {
    const url = new URL(String(u)); if (url.host !== 'api.cal.com') return realFetch(u, o); asked.push({ path: url.pathname, q: Object.fromEntries(url.searchParams), auth: o.headers.Authorization, body: o.body ? JSON.parse(o.body) : null });
    const send = (x, status = 200) => new Response(JSON.stringify(x), { status });
    if (url.pathname === '/v2/slots') return send({ status: 'success', data: url.searchParams.get('start') === '2026-12-26' ? { '2026-12-26': [{ start: '2026-12-26T11:00:00.000+05:30' }, { start: '2026-12-26T16:30:00.000+05:30' }] } : url.searchParams.get('start') === '2026-12-27' ? {} : { '2026-12-30': [{ start: '2026-12-30T10:00:00.000+05:30' }] } });
    if (url.pathname === '/v2/bookings') return taken ? send({ status: 'error', error: { message: 'secret detail' } }, 400) : send({ status: 'success', data: { uid: `uid${asked.length}`, start: JSON.parse(o.body).start, end: new Date(Date.parse(JSON.parse(o.body).start) + 45 * 60000).toISOString() } }, 201);
    return send({ status: 'success', data: {} });
  };
  assert.deepEqual((await say(c, { date: '2026-12-26' })).free, ['11:00 am', '4:30 pm']); assert.equal(asked[0].auth, 'Bearer cal_test_1234567890'); assert.equal(asked[0].q.eventTypeId, '77');
  assert.deepEqual((await say(c, { date: '2026-12-27' })).next.map((n) => n.date), ['2026-12-30']);
  assert.equal((await book(c, { time: '11:00' })).booked, true); const b1 = asked.find((a) => a.path === '/v2/bookings').body; assert.equal(b1.start, '2026-12-26T05:30:00.000Z'); assert.deepEqual(b1.attendee, { name: 'Meena', timeZone: 'Asia/Kolkata', email: 'desk@clinic.example', phoneNumber: '+919829012345' }); assert.equal((await rows(c))[0].minutes, 45);
  assert.equal((await book(c, { time: '16:30' })).booked, true); assert.ok(asked.some((a) => /\/v2\/bookings\/uid\d+\/cancel/.test(a.path)), 'the first time was given back'); assert.deepEqual((await rows(c)).map((b) => b.time), ['16:30']);
  taken = true; const no = await book(c, { time: '11:00', name: 'Late', callSid: 'x' }); assert.equal(no.booked, false); assert.match(no.why, /just been taken/); assert.doesNotMatch(JSON.stringify(no), /secret detail/);
  const page = await env.get('/api/v1/diary', c.key); assert.equal(page.json.hasCalcomKey, true); assert.doesNotMatch(page.text, /cal_test/); assert.equal((await env.post('/api/v1/diary/bookings', { date: '2027-01-05', time: '11:00', name: 'X' }, c.key)).status, 400);
  // Cal.com is down in the middle of a call: the assistant still has something to say.
  globalThis.fetch = async (u, o) => { if (String(u).includes('api.cal.com')) throw new Error('down'); return realFetch(u, o); };
  const down = await env.post(`/tools/${c.id}/receptionist/book`, { date: clock.addDays(clock.dayOf(new Date()), 2), time: '11:00', name: 'M', agreed: 'yes' }, { authorization: `Bearer ${toolToken(c.id, 'receptionist')}` }); assert.equal(down.status, 200); assert.equal(down.json.booked, false); assert.match(down.json.note, /team confirms/);
});
test('Cal.com: a key is tried before it is kept, and never shown again', async () => {
  const c = await clinic({}, { email: 'desk@clinic.example' }); let ok = false; globalThis.fetch = async (u, o) => { const url = String(u); if (!url.includes('api.cal.com')) return realFetch(u, o); return !ok ? new Response('{"error":"cal_leak"}', { status: 401 }) : new Response(JSON.stringify(url.includes('/me') ? { data: { username: 'clinic' } } : { data: [{ id: 5, title: 'Check-up', lengthInMinutes: 30 }] }), { status: 200 }); };
  const put = (key) => env.call('PUT', '/api/v1/diary/calcom', { body: { key }, headers: c.key }), no = await put('cal_live_abcdefgh'); assert.equal(no.status, 400); assert.match(no.json.error, /did not accept the key/); assert.doesNotMatch(no.text, /leak|abcdefgh/); assert.equal((await db.get('client_secrets', c.id))?.calcomKey, undefined);
  assert.equal((await put('no good key')).status, 400); ok = true; await db.put('client_secrets', c.id, { interaktKey: 'keep-me' }); const yes = await put('cal_live_abcdefgh'); assert.deepEqual(yes.json.eventTypes, [{ id: 5, title: 'Check-up', minutes: 30 }]); assert.equal((await db.get('client_secrets', c.id)).interaktKey, 'keep-me', 'other secrets stay');
  assert.equal((await env.patch('/api/v1/diary', { kind: 'calcom', calcomEventTypeId: 5 }, c.key)).status, 200); assert.equal((await put('')).status, 400, 'not while the assistant books with it'); await env.patch('/api/v1/diary', { on: false }, c.key); assert.equal((await put('')).json.hasCalcomKey, false);
});
test('Cal.com: early mornings, a time that cannot be given back, and an appointment that is gone there already', async () => {
  const c = await clinic({}, { email: 'desk@clinic.example' }); await db.put('client_secrets', c.id, { calcomKey: 'cal_test_1234567890' }); await updateClient(c.id, { diary: { kind: 'calcom', calcomEventTypeId: 77 } }); c.client = await getClient(c.id);
  let cancel = 503, uid = 0; const cancels = [], free = ['07:00', '07:30', '11:00', '16:30', '19:00'];
  globalThis.fetch = async (u, o = {}) => { const url = new URL(String(u)); if (url.host !== 'api.cal.com') return realFetch(u, o); const send = (x, status = 200) => new Response(JSON.stringify(x), { status });
    if (url.pathname === '/v2/slots') return send({ data: { '2026-12-26': free.map((t) => ({ start: `2026-12-26T${t}:00.000+05:30` })) } }); if (/cancel$/.test(url.pathname)) { cancels.push(url.pathname); return send({}, cancel); }
    return send({ data: { uid: `u${++uid}`, start: JSON.parse(o.body).start } }, 201); };
  assert.equal((await say(c, { date: '2026-12-26', time_of_day: '07:00' })).asked_for, '7:00 am'); assert.equal((await book(c, { time: '07:00', callSid: 'early' })).time, '7:00 am', 'seven in the morning is not seven in the evening');
  // The earlier time cannot be cancelled there: nobody is told that it was, and the team hears of it.
  await book(c, { time: '11:00', callSid: 'mover', name: 'Ravi' }); const moved = await book(c, { time: '16:30', callSid: 'mover', name: 'Ravi' }); assert.equal(moved.booked, true); assert.doesNotMatch(moved.note, /was given back/); assert.match(moved.note, /team does that/);
  alerts.length = 0; const ev = inbound('+919829012345', 'mover'); await hook(c.id, 'receptionist', ev); const told = alerts.find((a) => /new appointment\./.test(a.message)); assert.match(told.message, /new appointment\. Ravi, .*4:30 pm/); assert.match(told.message, /11:00 am, was given up during the call but could not be taken out/); assert.equal((await db.get('calls', `bolna:${ev.id}`)).bookings.length, 1);
  await book(c, { time: '11:00', callSid: 'again', name: 'Asha' }); await book(c, { time: '16:30', callSid: 'again', name: 'Asha' }); cancel = 200; const n = cancels.length; assert.match((await book(c, { time: '16:30', callSid: 'again', name: 'Asha' })).note, /booked already/); assert.equal(cancels.length, n + 1, 'a repeat finishes what was left'); assert.equal((await rows(c, { name: 'Asha' })).length, 1);
  // Back to the first time after all: it stands like any other, and nobody is told to take it out.
  cancel = 503; await book(c, { time: '11:00', callSid: 'back', name: 'Kiran', number: '9829077777' }); await book(c, { time: '16:30', callSid: 'back', name: 'Kiran', number: '9829077777' }); cancel = 200; free.splice(free.indexOf('11:00'), 1); assert.match((await book(c, { time: '11:00', callSid: 'back', name: 'Kiran', number: '9829077777' })).note, /booked already/);
  alerts.length = 0; const kiran = await hook(c.id, 'receptionist', inbound('+919829077777', 'back')); assert.deepEqual(kiran.json.booked.map((b) => b.time), ['11:00']); assert.doesNotMatch(alerts.find((a) => /new appointment/.test(a.message)).message, /given up/); free.push('11:00');
  // Cancelled in Cal.com itself: it can be taken out here all the same, but only after a question.
  cancel = 400; const { ref } = (await rows(c, { name: 'Asha' }))[0], at = `/api/v1/diary/bookings/${ref}/cancel`, ask = await env.post(at, {}, c.key); assert.equal(ask.status, 409); assert.equal(ask.json.code, 'ASK'); assert.match(ask.json.error, /here all the same/);
  cancel = 503; const later = await env.post(at, {}, c.key); assert.equal(later.status, 400); assert.match(later.json.error, /still in Cal\.com/); assert.equal(later.json.code, undefined, 'a fault that passes is no reason to forget it there'); const done = await env.post(at, { force: true }, c.key); assert.equal(done.status, 200); assert.equal(done.json.booking.status, 'cancelled');
});
// A Cal.com of our own for the tests below: `answer` says what becomes of a booking, `list` is what Cal.com shows a key.
async function withCal({ key = 'cal_test_1234567890', diary: set = {} } = {}) {
  const c = await clinic({}, { email: 'desk@clinic.example', phone: '+919800000001' }), cal = { answer: () => ({}), list: [], posts: [], slots: 0, looks: 0 };
  if (key) await db.put('client_secrets', c.id, { calcomKey: key });
  await updateClient(c.id, { diary: { kind: 'calcom', calcomEventTypeId: 77, ...(key ? {} : { calcomUser: 'clinic33' }), ...set } }); c.client = await getClient(c.id);
  globalThis.fetch = async (u, o = {}) => {
    const url = new URL(String(u)); if (url.host !== 'api.cal.com') return realFetch(u, o); const send = (x, status = 200) => new Response(JSON.stringify(x), { status });
    if (url.pathname === '/v2/slots') { cal.slots++; return cal.slow ? hang(o) : send({ data: { '2026-12-26': ['10:00', '11:00'].map((t) => ({ start: `2026-12-26T${t}:00.000+05:30` })) } }); }
    if (/cancel$/.test(url.pathname)) return send({ data: {} });
    if (o.method !== 'POST') { cal.looks++; assert.ok(o.headers.Authorization, 'only with a key'); return cal.down ? send({}, 500) : send({ data: cal.list }); }
    const body = JSON.parse(o.body); cal.posts.push(body); const a = await cal.answer(body, o);
    return a instanceof Response ? a : send({ data: { uid: `u${cal.posts.length}`, start: body.start, end: new Date(Date.parse(body.start) + 1800000).toISOString(), status: 'accepted', ...a } }, 201);
  };
  return { c, cal };
}
const hang = (o) => new Promise((_, no) => { o.signal.addEventListener('abort', () => no(o.signal.reason)); });
const broken = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); };
const plus = (s) => new Date(NOW.getTime() + s * 1000), about = (c) => alerts.filter((a) => a.meta.clientId === c.id).map((a) => a.message);
test('Cal.com: an appointment somebody has to confirm there is asked for, not booked, for the caller, the team and the screen', async () => {
  const { c, cal } = await withCal(); cal.answer = () => ({ status: 'pending' }); alerts.length = 0; toClients.length = 0; process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/messages';
  try {
    const r = await book(c); assert.equal(r.booked, 'not yet'); assert.match(r.note, /asked for, and the team still has to confirm it.*10:00 am, Meena\. Do not say that it is booked/); assert.doesNotMatch(r.note, /Say that it is booked/);
    const twice = await book(c); assert.equal(twice.booked, 'not yet'); assert.match(twice.note, /asked for already/); assert.equal(cal.posts.length, 1, 'and not asked for twice');
    const done = await hook(c.id, 'receptionist', inbound('+919829012345', 'sid-1')); assert.equal(done.json.booked.length, 1);
    await told(c.id);
    const said = about(c).find((m) => /new appointment/.test(m)); assert.match(said, /confirm it in Cal\.com\. The caller was told that the team confirms it/); assert.match(toClients.find((m) => m.clientId === c.id).text, /Please confirm it in Cal\.com/);
    const [b] = await rows(c); assert.equal(b.toConfirm, true); assert.equal(diary.publicBooking(b).toConfirm, true); assert.match((await diary.calendarFile(c.client, NOW)).replace(/\r\n /g, ''), /It has to be confirmed in Cal\.com/);
    // What needs no yes is booked as before.
    cal.answer = () => ({}); const other = await book(c, { time: '11:00', callSid: 'sid-2', name: 'Ravi' }); assert.equal(other.booked, true); assert.equal((await rows(c, { name: 'Ravi' }))[0].toConfirm, undefined);
  } finally { delete process.env.CLIENT_MESSAGE_URL; }
});
test('Cal.com: a caller waits five seconds at most, and nothing is asked twice', async () => {
  const { c, cal } = await withCal(); cal.answer = (_, o) => hang(o);
  const took = async (work) => { const t = Date.now(), r = await work().catch((e) => e); return [r, Date.now() - t]; };
  const [booking, ms] = await took(() => book(c)); assert.equal(booking.booked, 'not yet'); assert.ok(ms > 3500 && ms < 6000, `${ms} ms`); assert.equal(cal.posts.length, 1); assert.equal(cal.slots, 1);
  cal.slow = true; cal.slots = 0; const [look, ms2] = await took(() => say(c, { date: '2026-12-26' })); assert.ok(look instanceof Error); assert.ok(ms2 < 6000, `${ms2} ms`); assert.equal(cal.slots, 1);
});
test('Cal.com: a booking whose answer never came is noted, looked up, and never made twice', async () => {
  const { c, cal } = await withCal(); alerts.length = 0; cal.answer = broken;
  const first = await book(c); assert.equal(first.booked, 'not yet'); assert.match(first.note, /noted Saturday 26 December, 10:00 am for Meena and that the team confirms it\. Do not say that it is booked, offer no other time/);
  // Another yes on the same call, also for another time: it may stand there, so nothing is sent again.
  assert.equal((await book(c, { time: '11:00' }, plus(5))).booked, 'not yet'); assert.equal(cal.posts.length, 1);
  assert.equal((await env.get('/api/v1/diary?from=2026-12-26&days=1', c.key)).json.days[0].bookings.length, 0, 'not shown as an appointment');
  await announceForgotten(plus(10)); assert.deepEqual(about(c), [], 'Cal.com may still be working on it');
  cal.list = [{ uid: 'other', status: 'accepted', metadata: { ref: 'bk_other' } }, { uid: 'late1', status: 'accepted', start: cal.posts[0].start, end: '2026-12-26T05:00:00.000Z', metadata: cal.posts[0].metadata }];
  const now = await book(c, {}, plus(12)); assert.equal(now.booked, true); assert.match(now.note, /booked after all/); assert.equal(cal.posts.length, 1); assert.deepEqual((await rows(c)).map((b) => [b.status, b.calUid]), [['booked', 'late1']]);
  // Found only when the call was over: the caller does not know, so somebody has to say it.
  const two = await withCal(); two.cal.answer = broken; await book(two.c); await hook(two.c.id, 'receptionist', inbound('+919829012345', 'sid-1')); alerts.length = 0;
  two.cal.list = [{ uid: 'late2', status: 'accepted', start: two.cal.posts[0].start, end: '2026-12-26T05:00:00.000Z', metadata: two.cal.posts[0].metadata }];
  await announceForgotten(plus(40)); await announceForgotten(plus(70)); assert.equal(about(two.c).length, 1); assert.match(about(two.c)[0], /new appointment\. Meena.*the caller does not know yet that it is there: please tell them/); assert.ok((await rows(two.c))[0].callId);
});
test('Cal.com: an unclear booking is told once, by whoever knows, and what is gone stays gone', async () => {
  const found = (cal) => { cal.list = [{ uid: 'x1', status: 'accepted', start: cal.posts[0].start, end: '2026-12-26T05:00:00.000Z', metadata: cal.posts[0].metadata }]; };
  // Found while the call was still going on: the report of the call tells of it, and a pass at the same moment does not.
  const a = await withCal(); a.cal.answer = broken; await book(a.c); found(a.cal); alerts.length = 0; await announceForgotten(plus(40)); assert.deepEqual(about(a.c), []);
  const claim = () => diary.claimBookings({ clientId: a.c.id, engine: 'bolna', callId: 'e1', callSid: 'sid-1', number: '+919829012345', seconds: 60, now: plus(60) }); assert.equal((await claim())[0].late, true);
  await announceForgotten(plus(60)); assert.deepEqual(about(a.c), []); await announceForgotten(plus(1000)); assert.equal(about(a.c).length, 1, 'unless that report was cut off'); assert.equal(diary.publicBooking((await rows(a.c))[0]).claimed, undefined);
  // This person's data is erased while Cal.com is being asked: it does not come back.
  const b = await withCal(); b.cal.answer = broken; await book(b.c); found(b.cal); const ask = globalThis.fetch; let go; const gate = new Promise((r) => { go = r; });
  globalThis.fetch = async (u, o = {}) => { if (/\/v2\/bookings\?/.test(String(u))) await gate; return ask(u, o); }; alerts.length = 0; const pass = announceForgotten(plus(40)); await new Promise((r) => setTimeout(r, 50)); await db.delWhere('bookings', { clientId: b.c.id }); go(); await pass; assert.equal((await rows(b.c)).length, 0); assert.deepEqual(about(b.c), []);
  // A list that goes on does not say that it is not there.
  const d = await withCal(); d.cal.answer = broken; await book(d.c); const plain = globalThis.fetch; globalThis.fetch = async (u, o = {}) => (/\/v2\/bookings\?/.test(String(u)) ? new Response(JSON.stringify({ data: [], pagination: { hasMore: true } })) : plain(u, o));
  alerts.length = 0; await announceForgotten(plus(60)); assert.deepEqual(about(d.c), []); await announceForgotten(plus(700)); assert.match(about(d.c)[0], /may stand in Cal\.com/);
});
test('Cal.com: several unclear bookings are looked up at once, and earlier times are given back within one short wait', async () => {
  const list = []; for (let i = 0; i < 3; i++) { const x = await withCal(); x.cal.answer = broken; await book(x.c); list.push(x); }
  const ask = globalThis.fetch; globalThis.fetch = (u, o = {}) => (/\/v2\/bookings\?/.test(String(u)) ? hang(o) : ask(u, o)); let t = Date.now(); await announceForgotten(plus(40)); assert.ok(Date.now() - t < 8000, `${Date.now() - t} ms`); await db.delWhere('bookings', { status: 'unsure' });
  const { c, cal } = await withCal(), plain = globalThis.fetch; globalThis.fetch = (u, o = {}) => (/cancel$/.test(String(u)) ? hang(o) : plain(u, o)); await book(c); await db.patch('bookings', (await rows(c))[0].id, { leftOver: true });
  await db.put('bookings', `${c.id}:2026-12-26T12:00:cal-z`, { ...(await rows(c))[0], id: undefined, ref: 'bk_second', time: '12:00', calUid: 'z' }); cal.answer = async () => { await new Promise((r) => setTimeout(r, 4400)); return {}; };
  t = Date.now(); assert.equal((await book(c, { time: '11:00' })).booked, true); assert.ok(Date.now() - t < 7000, `${Date.now() - t} ms`);
});
test('Cal.com: when nobody can say whether it was booked, the team is asked to look, once', async () => {
  // Not there after half a minute: nothing is booked, and the person waits for a call.
  const a = await withCal(); a.cal.answer = broken; alerts.length = 0; toClients.length = 0; await book(a.c); process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/messages';
  try { await announceForgotten(plus(40)); } finally { delete process.env.CLIENT_MESSAGE_URL; }
  await told(a.c.id);
  assert.match(toClients.find((m) => m.clientId === a.c.id).text, /Wants: An appointment on Saturday 26 December, 10:00 am \(check-up\)\. Cal\.com did not answer in time\. It is not booked yet\. Call back: as soon as you can\./); assert.match(about(a.c)[0], /It is not in Cal\.com, so nothing is booked\. The caller was told that the team confirms the time/); assert.equal((await rows(a.c)).length, 0);
  a.cal.answer = () => ({}); assert.equal((await book(a.c, {}, plus(50))).booked, true, 'and it can be booked again');
  // Without a key Cal.com shows no bookings.
  const b = await withCal({ key: null }); b.cal.answer = broken; await book(b.c); await announceForgotten(plus(30)); await announceForgotten(plus(3600)); assert.equal(about(b.c).length, 1); assert.match(about(b.c)[0], /may stand in Cal\.com under that name and time: please look there/); assert.match(about(b.c)[0], /Meena, Saturday 26 December, 10:00 am \(check-up\)\. Phone: \+919829012345/); assert.equal(b.cal.looks, 0);
  assert.equal((await book(b.c, {}, plus(3700))).booked, 'not yet', 'not twice on one call'); assert.equal(b.cal.posts.length, 1); b.cal.answer = () => ({}); assert.equal((await book(b.c, { callSid: 'another-call' }, plus(9000))).booked, true, 'the team knows of the first one by now');
  // With a key, but Cal.com stays out of reach: after ten minutes a person has to look.
  const d = await withCal(); d.cal.answer = broken; d.cal.down = true; await book(d.c); await announceForgotten(plus(60)); assert.deepEqual(about(d.c), []); await announceForgotten(plus(700)); assert.match(about(d.c)[0], /please look there/);
  // Refused, or never sent: that is certain, and no doubt is left behind.
  const e = await withCal(); e.cal.answer = () => new Response('{}', { status: 400 }); assert.equal((await book(e.c)).booked, false); e.cal.answer = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }; await assert.rejects(book(e.c)); assert.equal((await rows(e.c)).length, 0);
});

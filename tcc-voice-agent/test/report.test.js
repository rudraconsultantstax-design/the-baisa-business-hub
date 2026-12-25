// The monthly report: what it counts, what it says, and that it goes out once, on the 1st, to the right people.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, db, ADMIN } from './helpers.js';
import { createClient, updateClient, getClient } from '../src/services/clients.js';
import { monthReport, reportValues, reportText, monthlyReports, reportState, sendReport } from '../src/services/report.js';
import { recordUsage } from '../src/services/billing.js';
import { bookOnCall } from '../src/services/diary.js';
import { messageClient, outbox } from '../src/integrations/client-message.js';
import { sent as alerts } from '../src/integrations/notify.js';

const env = await boot({ seedData: false });
const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; for (const k of ['CLIENT_MESSAGE_URL', 'CLIENT_MESSAGE_KEY', 'INTERAKT_TPL_CLIENT_REPORT']) delete process.env[k]; process.env.DRY_RUN = 'true'; });
test.after(() => env.close());

const HOURS = 'Mon-Sat 10am-7pm, Sunday closed';
async function client(id, more = {}) { const r = await createClient({ id, name: `Client ${id}`, vertical: 'clinic', tier: 'growth', status: 'active', phone: '9829000001', profile: { hours: HOURS }, ...more }); await db.patch('clients', id, { createdAt: '2026-10-05T00:00:00.000Z', activatedAt: '2026-10-05T00:00:00.000Z' }); return { c: await getClient(id), key: { 'x-api-key': r.apiKey } }; }
let n = 0;
// `at` is when the phone rang, India time. The usage row is written when the call is over.
async function call(clientId, at, { seconds = 120, direction = 'inbound', followUp = null, score = 45, outcome = 'enquiry' } = {}) {
  const callId = `r${++n}`, end = new Date(Date.parse(`${at}:00+05:30`) + seconds * 1000), day = at.slice(0, 10);
  await db.put('calls', `bolna:${callId}`, { clientId, engine: 'bolna', callId, direction, status: 'completed', outcome, score, followUp, day, month: day.slice(0, 7), endedAt: end.toISOString(), at: end.toISOString(), seconds, purged: false });
  await recordUsage({ clientId, callId, seconds, direction, agentKey: direction === 'inbound' ? 'receptionist' : 'feedback', now: end });
}

test('the figures: calls while closed go by the moment the phone rang, and every number can be found again', async () => {
  const { c } = await client('figures');
  await call('figures', '2026-11-02T09:59', { seconds: 300 }); // Monday, a minute before opening: over at 10:04
  await call('figures', '2026-11-02T10:00'); await call('figures', '2026-11-02T18:59', { seconds: 600 }); await call('figures', '2026-11-02T19:00', { followUp: 'open' });
  await call('figures', '2026-11-08T12:00', { followUp: 'done' }); // Sunday
  await call('figures', '2026-11-03T11:00', { direction: 'outbound' }); await call('figures', '2026-11-03T11:05', { direction: 'outbound', outcome: 'no_response', seconds: 5 });
  await call('figures', '2026-11-04T11:00', { score: 80, outcome: 'hot_lead', followUp: 'open' }); await call('figures', '2026-10-20T11:00');
  const r = await monthReport(c, '2026-11', new Date('2026-12-01T05:00:00Z'));
  assert.deepEqual([r.answered, r.whileClosed, r.reached, r.messages, r.dealtWith, r.waiting, r.hotLeads, r.booked], [6, 3, 1, 3, 1, 2, 1, null]); assert.equal(r.label, 'November 2026'); assert.equal(r.running, false); assert.equal(r.before.calls, 1); assert.equal(r.plan.trial, false); assert.ok(r.plan.includedMinutes > 0);
  assert.equal(r.byHour.reduce((a, b) => a + b, 0), 6); assert.equal(r.byHour[9], 1);
  const v = reportValues(c, r); assert.equal(v.length, 8); assert.equal(v[2], '6 (and 1 person reached on calls it placed)'); assert.equal(v[3], '3'); assert.equal(v[4], 'the diary is switched off'); assert.equal(v[5], '3, 2 still waiting for an answer'); assert.match(v[6], /^\d+ of \d+ included$/); assert.ok(v.every((x) => x && !/[\n\t]| {2}|undefined|null|NaN/.test(x)));
  assert.match(reportText(c, r), /^Client figures, report for November 2026\. Calls answered: 6/);
});
test('the figures: what is not known is said to be not known', async () => {
  const { c } = await client('unknown', { profile: { hours: 'by appointment' } }); await call('unknown', '2026-11-02T03:00');
  const r = await monthReport(c, '2026-11'); assert.equal(r.whileClosed, null); assert.match(reportValues(c, r)[3], /not known/);
  const sample = await client('sampled', { profile: {} }); await call('sampled', '2026-11-02T03:00'); assert.equal((await monthReport(sample.c, '2026-11')).whileClosed, null, 'the sample hours are nobody\'s opening hours');
  const empty = await monthReport((await client('empty')).c, '2026-11'); assert.equal(empty.calls, 0); assert.equal(empty.busiest, null); assert.ok(reportValues(c, empty).every(Boolean));
});
test('the figures: appointments booked on the phone count in the month they were booked in', async () => {
  const { c } = await client('booker'), on = await updateClient('booker', { diary: { on: true, noticeMinutes: 0, daysAhead: 90 } }), now = new Date('2026-11-30T06:00:00Z'); assert.equal(on.diary.on, true); const d = await getClient('booker');
  for (const [i, time] of ['11:00', '12:00'].entries()) assert.equal((await bookOnCall(d, { agentKey: 'receptionist', name: `P${i}`, agreed: 'yes', date: '2026-12-03', time, callSid: `s${i}` }, now)).booked, true);
  assert.equal((await monthReport(d, '2026-11')).booked, 2); assert.equal((await monthReport(d, '2026-12')).booked, 0); assert.equal((await monthReport(d, '2026-12')).before?.booked ?? 2, 2);
  assert.equal((await monthReport(c, '2026-11')).booked, 2, 'also shown once the diary is off again');
});

test('sending: on the 1st from ten in the morning, once, and the team hears who got it', async () => {
  process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/client'; process.env.CLIENT_MESSAGE_KEY = 'secret-key'; process.env.DRY_RUN = 'false';
  const got = []; let fail = false; globalThis.fetch = async (u, o) => { if (!String(u).startsWith('https://n8n.example')) return realFetch(u, o); if (fail) return new Response('nope', { status: 500 }); got.push({ auth: o.headers.Authorization, sig: o.headers['X-TCC-Signature'], ...JSON.parse(o.body) }); return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
  await client('no-phone', { phone: null }); await call('no-phone', '2026-11-02T11:00'); await client('left', { status: 'churned' }); await call('left', '2026-11-02T11:00'); await client('silent-one'); await updateClient('silent-one', { monthlyReport: false }); await call('silent-one', '2026-11-02T11:00'); await client('elsewhere'); await updateClient('elsewhere', { noticePhone: '98290 55555' }); await call('elsewhere', '2026-11-02T11:00');
  await createClient({ id: 'brand-new', name: 'Brand New', vertical: 'clinic', phone: '9829000009' }); await db.patch('clients', 'brand-new', { createdAt: '2026-12-01T01:00:00.000Z' });
  const at = (s) => monthlyReports(new Date(`${s}:00+05:30`)); alerts.length = 0;
  assert.equal(await at('2026-12-01T09:59'), null); assert.equal(await at('2026-12-06T11:00'), null); assert.equal(await at('2026-12-01T21:00'), null); assert.equal(got.length, 0);
  assert.ok(await at('2026-12-01T10:05')); const to = Object.fromEntries(got.map((g) => [g.clientId, g]));
  assert.deepEqual(Object.keys(to).sort(), ['elsewhere', 'figures', 'sampled', 'unknown']); assert.equal(to.elsewhere.to, '+919829055555'); assert.equal(to.figures.to, '+919829000001'); assert.equal(to.figures.kind, 'monthly_report'); assert.equal(to.figures.values.length, 8); assert.equal(to.figures.auth, 'Bearer secret-key'); assert.match(to.figures.sig, /^sha256=/);
  const told = alerts.filter((a) => /Monthly reports for November 2026/.test(a.message)); assert.equal(told.length, 1); assert.match(told[0].message, /sent to /); assert.match(told[0].message, /Client no-phone \(There is no Indian phone number/); assert.match(told[0].message, /Client empty \(There were no calls/); assert.doesNotMatch(told[0].message, /silent-one|left|Brand New/);
  assert.equal(await at('2026-12-01T11:05'), null, 'done for this month'); assert.equal(got.length, 4); assert.equal((await reportState('figures', '2026-11')).state, 'sent'); assert.equal((await reportState('figures', '2026-11')).to, '+91982****001');
});
test('sending: what certainly did not go out is tried again three times, what may have gone out is not', async () => {
  process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/client'; process.env.DRY_RUN = 'false'; await db.delWhere('jobs', {}).catch(() => {}); for (const id of ['figures', 'elsewhere', 'unknown', 'sampled', 'booker', 'empty', 'no-phone']) await updateClient(id, { monthlyReport: false });
  await client('again'); await call('again', '2026-10-06T11:00'); await call('again', '2026-12-02T11:00'); await client('maybe'); await call('maybe', '2026-12-02T11:00');
  const tries = {}; globalThis.fetch = async (u, o) => { if (!String(u).startsWith('https://n8n.example')) return realFetch(u, o); const { clientId } = JSON.parse(o.body); tries[clientId] = (tries[clientId] || 0) + 1; if (clientId === 'maybe') throw Object.assign(new Error('slow'), { name: 'TimeoutError' }); return new Response('', { status: 503 }); };
  alerts.length = 0; for (const h of ['10:00', '11:00', '12:00', '13:00', '14:00']) await monthlyReports(new Date(`2027-01-01T${h}:00+05:30`));
  assert.deepEqual(tries, { again: 3, maybe: 1 }); const told = alerts.filter((a) => /Monthly reports for December 2026/.test(a.message)); assert.equal(told.length, 1); assert.match(told[0].message, /none was sent/); assert.match(told[0].message, /not certain/); assert.doesNotMatch(told[0].message, /n8n\.example/);
});
test('sending: the own account is told through the team\'s channels, and a dry run sends nothing', async () => {
  const { c } = await client('own', { internal: true }); await call('own', '2026-11-02T11:00'); alerts.length = 0; outbox.length = 0;
  const r = await env.post('/api/v1/report/send', { month: '2026-11' }, { ...ADMIN, 'x-client-id': 'own' }); assert.equal(r.status, 200); assert.equal(r.json.state, 'dry'); assert.match(alerts.at(-1).message, /report for November 2026/); assert.equal(outbox.length, 0); assert.equal(c.internal, true);
});
test('a message to a client: only to an Indian number, only when it is set up, and a refusal is passed on in words', async () => {
  const c = await getClient('figures'), send = (o) => messageClient({ client: c, kind: 'new_appointment', to: '+919829000001', values: ['a', '', 'line\nbreak'], text: 't', ...o });
  assert.equal((await send()).state, 'skipped'); process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/client'; assert.equal((await send({ to: '+6591234567' })).state, 'skipped'); assert.equal((await send()).state, 'dry'); assert.deepEqual(outbox.at(-1).values, ['a', '-', 'line break'], 'a template takes no empty value and no line break');
  process.env.DRY_RUN = 'false'; globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, error: 'The number is not on WhatsApp.' }), { status: 200 }); assert.deepEqual(await send(), { state: 'failed', detail: 'The number is not on WhatsApp.' });
  globalThis.fetch = async () => new Response('', { status: 302, headers: { location: 'https://elsewhere.example' } }); assert.equal((await send()).state, 'failed');
});
test('the page: any month up to now, the client\'s own only, and sending by hand has a limit', async () => {
  const { key } = await client('pager'); await call('pager', '2026-11-02T03:00'); const get = (q = '') => env.get(`/api/v1/report${q}`, key);
  const r = (await get('?month=2026-11')).json; assert.equal(r.report.answered, 1); assert.equal(r.report.whileClosed, 1); assert.equal(r.sent, null); assert.deepEqual(r.monthly, { on: true, to: '+91982****001', ready: false, noticesReady: false, callsReady: false }); assert.equal((await get()).status, 200);
  for (const q of ['?month=2099-01', '?month=nov', '?month=2026-13']) assert.equal((await get(q)).status, 400); assert.equal((await env.get('/api/v1/report')).status, 401);
  const send = () => env.post('/api/v1/report/send', { month: '2026-11' }, key), no = await send(); assert.equal(no.status, 400); assert.match(no.json.error, /ask us/); assert.doesNotMatch(no.json.error, /CLIENT_MESSAGE_URL/);
  process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/client'; for (let i = 0; i < 3; i++) assert.equal((await send()).json.state, 'dry'); assert.equal((await send()).status, 429);
  assert.equal((await env.patch('/api/v1/me/alerts', { noticePhone: '+6591234567' }, key)).status, 400); assert.equal((await env.patch('/api/v1/me/alerts', { noticePhone: '9829044444', monthlyReport: false, bookingNotice: false }, key)).json.client.noticePhone, '+919829044444'); assert.equal((await get()).json.monthly.on, false);
});
test('the figures: a diary that was tried and given up does not decide when the business is open', async () => {
  const { key } = await client('tried'); await updateClient('tried', { profile: { hours: 'Daily 8am to 10pm' } }); for (const h of ['20:00', '20:30']) await call('tried', `2026-11-02T${h}`);
  assert.equal((await monthReport(await getClient('tried'), '2026-11')).whileClosed, 0); await env.patch('/api/v1/diary', { on: true }, key); assert.equal((await monthReport(await getClient('tried'), '2026-11')).whileClosed, 2, 'while it is in use its times count');
  await env.patch('/api/v1/diary', { on: false }, key); assert.equal((await monthReport(await getClient('tried'), '2026-11')).whileClosed, 0);
});
test('the figures: a trial is told what is used of the whole trial', async () => {
  await client('trial-one', { status: 'trial' }); await db.patch('clients', 'trial-one', { status: 'trial', activatedAt: null }); for (const [d, s] of [['2026-10-12', 4800], ['2026-11-03', 600]]) await call('trial-one', `${d}T11:00`, { seconds: s });
  const c = await getClient('trial-one'), v = reportValues(c, await monthReport(c, '2026-11')); assert.match(v[6], /^10 \(90 of the \d+ free trial minutes used so far\)$/);
});
test('sending: a report sent by hand in the middle of the month does not stand in the way of the real one', async () => {
  process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/client'; await db.delWhere('jobs', {}).catch(() => {}); for (const { id } of await db.list('clients')) await updateClient(id, { monthlyReport: false });
  const got = []; let status = 200; globalThis.fetch = async (u, o) => { if (!String(u).startsWith('https://n8n.example')) return realFetch(u, o); got.push(JSON.parse(o.body)); return new Response(JSON.stringify({ ok: true }), { status }); };
  const at = (t) => new Date(`${t}:00+05:30`);
  await client('early-one'); await call('early-one', '2026-12-02T11:00'); await client('tried-out'); await call('tried-out', '2026-12-02T11:00'); await client('by-hand'); await call('by-hand', '2026-12-02T11:00'); await client('missed'); await call('missed', '2026-12-02T11:00');
  assert.equal((await sendReport(await getClient('tried-out'), '2026-12', at('2026-12-10T12:00'))).state, 'dry'); process.env.DRY_RUN = 'false';
  assert.equal((await sendReport(await getClient('early-one'), '2026-12', at('2026-12-10T12:00'))).state, 'sent'); await call('early-one', '2026-12-20T11:00');
  assert.equal((await sendReport(await getClient('by-hand'), '2026-12', at('2027-01-01T09:00'))).state, 'sent'); status = 503; await sendReport(await getClient('missed'), '2026-12', at('2027-01-01T09:30')); status = 200; got.length = 0;
  await monthlyReports(at('2027-01-01T10:05')); assert.deepEqual(got.map((g) => g.clientId).sort(), ['early-one', 'missed', 'tried-out'], 'the one sent on the 1st by hand is not sent twice'); assert.match(got.find((g) => g.clientId === 'early-one').values[2], /^2/);
});
test('sending: an error that may follow a message that went out is no reason to send it again, and a shutdown ends between two clients', async () => {
  process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/client'; process.env.DRY_RUN = 'false'; const c = await getClient('figures'), send = () => messageClient({ client: c, kind: 'monthly_report', to: '+919829000001', values: ['a'], text: 't' });
  for (const [status, retry] of [[302, false], [500, false], [502, false], [504, false], [408, false], [400, true], [401, true], [404, true], [503, true]]) { globalThis.fetch = async () => new Response('', { status, headers: status === 302 ? { location: 'https://elsewhere.example' } : {} }); const r = await send(); assert.equal(r.state, 'failed'); assert.equal(r.retry, retry, String(status)); assert.equal(/not certain/.test(r.detail), !retry); }
  await db.delWhere('jobs', {}).catch(() => {}); let n = 0; globalThis.fetch = async () => { n++; return new Response('{"ok":true}', { status: 200 }); }; const day = (h) => new Date(`2027-01-01T${h}:00+05:30`);
  await monthlyReports(day('10:05'), { shouldStop: () => n > 0 }); assert.equal(n, 1); await monthlyReports(day('10:10')); assert.equal(n, 4, 'the rest goes on after the restart, and nobody gets it twice');
});
test('the page: a contact number abroad is not promised a message', async () => {
  const { key } = await client('abroad'); await db.patch('clients', 'abroad', { phone: '+447700900123' }); process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/client';
  assert.equal((await env.get('/api/v1/report', key)).json.monthly.to, null); const no = await env.post('/api/v1/report/send', { month: '2026-11' }, key); assert.equal(no.status, 400); assert.match(no.json.error, /Enter the WhatsApp number/);
});
test('a caller who waits: the business hears of it once, with what is to be done, and the team when that fails', async () => {
  const { processCallEvent } = await import('../src/services/events.js');
  process.env.CLIENT_MESSAGE_URL = 'https://n8n.example/client'; process.env.CLIENT_MESSAGE_KEY = 'secret-key'; process.env.DRY_RUN = 'false';
  const got = []; let fail = false; globalThis.fetch = async (u, o) => { if (!String(u).startsWith('https://n8n.example')) return realFetch(u, o); if (fail) return new Response('nope', { status: 500 }); got.push(JSON.parse(o.body)); return Response.json({ ok: true }); };
  await client('waiting'); let i = 0;
  const ring = async (extracted, words = 'GST registration karana hai', more = {}) => { const e = { kind: 'completed', engine: 'bolna', callId: `cw${++i}`, clientId: 'waiting', agentKey: 'receptionist', direction: 'inbound', fromNumber: '+919800000077', seconds: 60, transcript: `assistant: नमस्ते\nuser: ${words}`, extracted, ...more }; await processCallEvent(e); await new Promise((r) => setTimeout(r, 60)); return e; };
  const e = await ring({ name: 'Ravi', intent: 'GST registration', callback_time: 'tomorrow 11 am', to_send: 'list of papers' });
  assert.equal(got.length, 1); assert.equal(got[0].kind, 'caller_waiting'); assert.deepEqual(got[0].values, ['Client waiting', 'Ravi', '+919800000077', 'GST registration. To do: Was promised on WhatsApp: list of papers', 'tomorrow 11 am']);
  await processCallEvent(e); await new Promise((r) => setTimeout(r, 40)); assert.equal(got.length, 1, 'the same call reported twice is told once');
  await ring({ intent: 'opening hours' }, 'kal office kab khulega'); assert.equal(got.length, 1, 'nobody waits, nobody is told');
  await ring({}, 'mujhe dobara call mat karna'); assert.equal(got.length, 1, 'no message about somebody who wants no more calls');
  await updateClient('waiting', { callNotice: false }); await ring({ callback_time: 'today 5 pm' }); assert.equal(got.length, 1, 'switched off by the client');
  await updateClient('waiting', { callNotice: true }); fail = true; alerts.length = 0; await ring({ callback_time: 'today 5 pm' });
  assert.ok(alerts.some((a) => /WhatsApp message about a waiting caller \(\+919800000077\) could not be sent/.test(JSON.stringify(a))), 'a failed message is not lost');
  // The same for an appointment, and for a client whose record has no Indian number: that one is said once a day.
  const { tellBusiness, tellOfCaller } = await import('../src/services/booking-news.js'), said = () => JSON.stringify(alerts);
  const visit = { ref: 'r1', day: '2027-01-04', minute: 660, minutes: 30, name: 'Ravi', number: '+919800000077', reason: 'GST' };
  alerts.length = 0; await tellBusiness(await getClient('waiting'), visit); assert.match(said(), /message about an appointment \(Ravi, .*could not be sent.*tell the client yourself/);
  await db.patch('clients', 'waiting', { phone: '+447700900123', noticePhone: null }); fail = false; got.length = 0; alerts.length = 0;
  for (let n = 0; n < 3; n++) await tellOfCaller(await getClient('waiting'), { customer: '+919800000077', a: {}, name: 'Ravi' });
  assert.equal(got.length, 0); assert.equal(alerts.length, 1, 'once a day, not for every call'); assert.match(said(), /no Indian number for messages/);
});

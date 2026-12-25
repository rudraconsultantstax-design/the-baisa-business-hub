// What leaves the service after a call: events to a client's own system (written down, tried again, sent once), the
// alert for every message, the evening summary, the signing secret, and what a caller's "theek hai" is worth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, db, ADMIN, bolnaEvent } from './helpers.js';
import * as bolna from '../src/engines/bolna.js';
import { processCallEvent, emitClientEvent, queueClientEvent, flushClientEvents, makesLead } from '../src/services/events.js';
import { sendDueEvents, keepClientEvents, listDeliveries, WAITS } from '../src/services/outbox.js';
import { dailySummaries } from '../src/services/digest.js';
import { alertsFor } from '../src/services/alerts.js';
import { analyzeCall } from '../src/services/analysis.js';
import { getClient, updateClient } from '../src/services/clients.js';
import { clientStats } from '../src/services/stats.js';
import { purgeExpired, exportSubject } from '../src/services/privacy.js';
import { runOnce } from '../src/services/scheduler.js';
import { sent as alerts } from '../src/integrations/notify.js';
import { hmac } from '../src/util/ids.js';

process.env.AUTO_INVOICE = 'false';
const env = await boot();
const realFetch = globalThis.fetch;
test.after(() => { globalThis.fetch = realFetch; return env.close(); });
test.afterEach(() => { globalThis.fetch = realFetch; });

const MIN = 60000;
let made = 0;
// A client with an address of its own. 203.0.113.x is kept for documentation: nothing is really sent there.
async function account(over = {}) {
  const n = ++made, webhookUrl = `https://203.0.113.${n}/webhook/secret-path-${n}`;
  const r = await env.post('/api/admin/clients', { name: `Delivery Clinic ${n}`, vertical: 'clinic', tier: 'growth', status: 'active', webhookUrl, ...over }, ADMIN);
  assert.equal(r.status, 201, r.text);
  return { id: r.json.client.id, name: r.json.client.name, secret: r.json.eventSecret, key: { 'x-api-key': r.json.apiKey }, url: webhookUrl };
}
// Stands in for the client's system. `answer` gives a status code, or throws like a connection that fails.
function receiver(url, answer = () => 200) {
  const got = [];
  globalThis.fetch = async (u, opts) => {
    if (String(u) !== url) return realFetch(u, opts);
    got.push({ ...JSON.parse(opts.body), raw: opts.body, signature: opts.headers['X-TCC-Signature'] });
    return new Response('the receiver says something private', { status: await answer(got.length, got.at(-1)) });
  };
  return got;
}
const event = (clientId, agent, body) => bolna.parseWebhook({ body, query: { client_id: clientId, agent, token: bolna.webhookToken(clientId, agent) } });
const call = (clientId, callId, transcript, { agent = 'receptionist', from = '+919829077001', data = {}, now, ...over } = {}) => processCallEvent(event(clientId, agent, bolnaEvent({
  id: callId, conversation_duration: 48, transcript, extracted_data: data,
  telephony_data: agent === 'receptionist' ? { call_type: 'inbound', from_number: from, to_number: '+911400000009' } : { call_type: 'outbound', to_number: from, from_number: '+911400000009' }, ...over,
})), now ? { now } : {});
const outbox = (clientId) => db.list('outbox', { where: { clientId }, sort: 'at', dir: 'asc' });
const pass = async (now) => { const n = await sendDueEvents(now); await flushClientEvents(); return n; };
const told = (text) => alerts.filter((a) => a.message.includes(text));

// ---- the outbox ----------------------------------------------------------------------------------------------

test('an event that is refused with 404 is kept and tried again until it arrives, always the same event', async () => {
  const c = await account(), got = receiver(c.url, (n) => (n < 3 ? 404 : 200));
  const r = await emitClientEvent(await getClient(c.id), 'call.completed', { callId: 'a-1', number: '+919829077001', summary: 'wants an appointment' });
  assert.deepEqual(r, { delivered: false, error: 'answered 404' });
  let [row] = await outbox(c.id);
  assert.deepEqual([row.status, row.tries, row.code, row.number], ['waiting', 1, 404, '+919829077001']);
  assert.equal(new Date(row.nextAt) - new Date(row.lastAt), WAITS[0] * MIN);

  const start = new Date(row.lastAt).getTime();
  assert.equal(await pass(new Date(start + 0.5 * MIN)), 0, 'not before its time');
  assert.equal(await pass(new Date(start + 1.1 * MIN)), 1);
  [row] = await outbox(c.id);
  assert.deepEqual([row.status, row.tries], ['waiting', 2]);
  assert.equal(await pass(new Date(start + 5 * MIN)), 0, 'the second wait is longer');
  assert.equal(await pass(new Date(start + 7 * MIN)), 1);

  assert.equal(got.length, 3);
  assert.deepEqual([new Set(got.map((g) => g.id)).size, new Set(got.map((g) => g.raw)).size], [1, 1], 'the id and every byte of the body are the same on each try');
  for (const g of got) assert.equal(g.signature, 'sha256=' + hmac(c.secret, g.raw));
  [row] = await outbox(c.id);
  assert.deepEqual(Object.keys(row).sort(), ['at', 'clientId', 'code', 'eventId', 'id', 'lastAt', 'nextAt', 'result', 'status', 'tries', 'type'], 'once it has arrived, no number and nothing that was said is kept');
  assert.deepEqual([row.status, row.tries, row.result, row.nextAt], ['delivered', 3, 'answered 200', null]);
  assert.equal(await db.count('outbox_tries', { clientId: c.id }), 0);
  assert.equal(await pass(new Date(start + 90 * 86400000)), 0, 'and it is never sent again');
});

test('after the last try an event is given up, and the team is told once per client and day, not once per event', async () => {
  const c = await account(), got = receiver(c.url, () => 404), client = await getClient(c.id);
  for (const n of [1, 2, 3]) await emitClientEvent(client, 'call.completed', { callId: `b-${n}`, number: '+919829077002' });
  let now = Date.now();
  const waits = [];
  for (let i = 0; i < 8; i++) {
    const next = (await outbox(c.id)).filter((r) => r.status === 'waiting').map((r) => new Date(r.nextAt).getTime());
    if (!next.length) break;
    waits.push(Math.round((Math.max(...next) - now) / MIN));
    now = Math.max(...next) + 1000;
    await pass(new Date(now));
  }
  assert.deepEqual(waits, WAITS, 'about 1 min, 5 min, 30 min, 2 h and 12 h');
  assert.equal(got.length, 3 * 6);
  const rows = await outbox(c.id);
  assert.ok(rows.every((r) => r.status === 'given_up' && r.tries === 6 && r.body && r.nextAt === null), 'the content is kept, so that a person can still send it');
  const said = told(`${c.name}: its own system`);
  assert.equal(said.length, 1);
  assert.match(said[0].message, /203\.0\.113\.\d+ did not take an event about a call \(answered 404\)\. It was tried 6 times/);
  assert.ok(!said[0].message.includes('secret-path') && !said[0].message.includes('+9198'), 'neither the secret part of the address nor a number');
});

test('410 ends the tries at once', async () => {
  const c = await account(), got = receiver(c.url, () => 410);
  await emitClientEvent(await getClient(c.id), 'call.completed', { callId: 'c-1' });
  assert.deepEqual((await outbox(c.id)).map((r) => [r.status, r.tries, r.code]), [['given_up', 1, 410]]);
  assert.equal(await pass(new Date(Date.now() + 86400000)), 0);
  assert.equal(got.length, 1); assert.equal(told(`${c.name}: its own system`).length, 1);
});

test('a receiver that is only busy for a moment gets a quick second chance within the same try', async () => {
  const c = await account(), got = receiver(c.url, (n) => (n === 1 ? 503 : 202));
  assert.deepEqual(await emitClientEvent(await getClient(c.id), 'call.completed', { callId: 'c-2' }), { delivered: true });
  assert.equal(got.length, 2);
  assert.deepEqual((await outbox(c.id)).map((r) => [r.status, r.tries, r.code]), [['delivered', 1, 202]]);
});

test('two passes at the same moment, or two servers, never send the same try twice', async () => {
  const c = await account(), got = receiver(c.url, () => 500), client = await getClient(c.id);
  await keepClientEvents(client, [['call.completed', { callId: 'd-1' }], ['call.completed', { callId: 'd-2' }]]);
  let at = Date.now() + 2 * MIN;
  for (const tries of [1, 2, 3]) {
    await Promise.all([sendDueEvents(new Date(at)), sendDueEvents(new Date(at)), sendDueEvents(new Date(at))]);
    await flushClientEvents();
    assert.equal(got.length, 2 * tries); assert.ok((await outbox(c.id)).every((r) => r.tries === tries));
    at += 40 * MIN;
  }
});

test('a pass that read an event just before another one delivered it sends nothing more', async () => {
  const c = await account(), got = receiver(c.url, (n) => (n === 1 ? 404 : 200));
  await emitClientEvent(await getClient(c.id), 'call.completed', { callId: 'd-3' });
  const before = await outbox(c.id), later = new Date(Date.now() + 2 * MIN), real = db.list;
  await pass(later); assert.equal(got.length, 2);
  db.list = async (coll, ...a) => (coll === 'outbox' ? before : real.call(db, coll, ...a));
  try { await pass(later); } finally { db.list = real; }
  assert.equal(got.length, 2); assert.deepEqual((await outbox(c.id)).map((r) => [r.status, r.tries]), [['delivered', 2]]);
});

test('a server that stops in the middle loses nothing: before the first try, and after taking one', async () => {
  const c = await account(), got = receiver(c.url), client = await getClient(c.id);
  await keepClientEvents(client, [['call.completed', { callId: 'e-1' }]]); // written down, and then the server stops
  await db.insert('outbox', `${c.id}:evt_e2`, { ...(await outbox(c.id))[0], id: undefined, eventId: 'evt_e2' });
  await db.insert('outbox_tries', `${c.id}:evt_e2:1`, { clientId: c.id, eventId: 'evt_e2', at: new Date().toISOString() }); // took its try, and wrote nothing more
  await pass(new Date(Date.now() + 2 * MIN));
  assert.equal(got.length, 1, 'the first goes out with the next pass; the other may still be on its way from another server');
  await pass(new Date(Date.now() + 15 * MIN)); await pass(new Date(Date.now() + 16 * MIN));
  assert.equal(got.length, 2, 'a try that was taken long ago and never finished is not waited for for ever');
  assert.ok((await outbox(c.id)).every((r) => r.status === 'delivered'));
});

test('a full queue answers null as before, and the event still goes out with the next pass', async () => {
  const c = await account(); let open; const gate = new Promise((r) => { open = r; });
  const got = receiver(c.url, async () => { await gate; return 200; }), client = await getClient(c.id);
  const first = Array.from({ length: 500 }, (_, i) => queueClientEvent(client, 'call.completed', { callId: `f-${i}` }));
  assert.ok(first.every(Boolean));
  assert.equal(queueClientEvent(client, 'call.completed', { callId: 'f-last' }), null);
  open(); assert.deepEqual(await flushClientEvents(), { waiting: 0 });
  assert.equal(got.length, 500);
  assert.equal(await pass(new Date(Date.now() + 2 * MIN)), 1);
  assert.equal(got.at(-1).data.callId, 'f-last');
  assert.equal(queueClientEvent({ id: 'no-address' }, 'call.completed', {}), null);
  assert.deepEqual(await emitClientEvent({ id: 'no-address' }, 'call.completed', {}), { skipped: true });
});

test('storage that fails does not stop the first try, and nothing is thrown at the caller', async () => {
  const c = await account(), got = receiver(c.url), client = await getClient(c.id), real = db.insert;
  db.insert = async (coll, ...a) => { if (coll.startsWith('outbox')) throw new Error('storage is briefly unavailable'); return real.call(db, coll, ...a); };
  try { assert.deepEqual(await emitClientEvent(client, 'call.completed', { callId: 'g-1' }), { delivered: true }); } finally { db.insert = real; }
  assert.equal(got.length, 1);
});

test('a call that is cut off before it is finished sends its events once when the engine repeats the webhook', async () => {
  const c = await account(), got = receiver(c.url), real = db.patch;
  db.patch = async (coll, id, patch) => { if (coll === 'calls' && patch.processedAt) throw new Error('the server stops here'); return real.call(db, coll, id, patch); };
  try { await assert.rejects(call(c.id, 'cut-1', 'user: kal ka appointment chahiye')); } finally { db.patch = real; }
  assert.equal((await outbox(c.id)).length, 2, 'both events are on record, although the call does not count as dealt with yet');
  assert.ok((await call(c.id, 'cut-1', 'user: kal ka appointment chahiye')).resumed);
  await flushClientEvents(); await pass(new Date(Date.now() + 2 * MIN));
  assert.deepEqual(got.map((g) => g.type).sort(), ['call.completed', 'lead.updated']);
});

test('the scheduler runs the retries on every pass, and a failure there does not stop the dialer', async () => {
  const c = await account(), got = receiver(c.url);
  await keepClientEvents(await getClient(c.id), [['call.completed', { callId: 'h-1' }]]);
  const real = db.list; let broken = true;
  db.list = async (coll, ...a) => { if (broken && coll === 'outbox') throw new Error('storage is briefly unavailable'); return real.call(db, coll, ...a); };
  try { assert.ok((await runOnce(new Date(Date.now() + 2 * MIN))).campaigns, 'the dialer ran'); } finally { broken = false; db.list = real; }
  await runOnce(new Date(Date.now() + 3 * MIN)); await flushClientEvents();
  assert.equal(got.length, 1);
});

test('an event goes to the address the client has now, and to none once the address is taken away', async () => {
  const c = await account(); receiver(c.url, () => 404);
  await emitClientEvent(await getClient(c.id), 'call.completed', { callId: 'i-1' });
  await emitClientEvent(await getClient(c.id), 'call.completed', { callId: 'i-2' });
  const moved = 'https://203.0.113.250/new'; await updateClient(c.id, { webhookUrl: moved });
  const got = receiver(moved, (n) => (n === 1 ? 200 : 404));
  await pass(new Date(Date.now() + 2 * MIN));
  assert.equal(got.length, 2);
  await updateClient(c.id, { webhookUrl: '' });
  await pass(new Date(Date.now() + 20 * MIN));
  assert.deepEqual((await outbox(c.id)).map((r) => r.status).sort(), ['delivered', 'given_up']);
  assert.equal(told(`${c.name}: its own system`).length, 0, 'nobody is warned about an address that was removed on purpose');
});

test('an erase request and the retention run remove events that have not arrived; other clients keep theirs', async () => {
  const a = await account(), b = await account(), n = '+919829077003';
  for (const c of [a, b]) { receiver(c.url, () => 404); await emitClientEvent(await getClient(c.id), 'call.completed', { callId: 'j-1', number: n, summary: 'private' }); }
  await emitClientEvent(await getClient(b.id), 'call.completed', { callId: 'j-2', number: '+919829077004' });
  assert.equal((await exportSubject(a.id, n)).undeliveredEvents.length, 1);
  const gone = await env.post('/api/v1/privacy/erase', { number: '9829077003' }, a.key);
  assert.equal(gone.json.erased.undeliveredEvents, 1);
  assert.deepEqual([(await outbox(a.id)).length, (await outbox(b.id)).length], [0, 2]);
  const got = receiver(a.url); await pass(new Date(Date.now() + 2 * MIN));
  assert.equal(got.length, 0, 'what was erased is not sent any more');

  const old = new Date(Date.now() - 4000 * 86400000).toISOString();
  for (const r of await outbox(b.id)) await db.patch('outbox', r.id, { at: old });
  assert.equal((await purgeExpired()).events, 2);
  assert.equal((await outbox(b.id)).length, 0);
});

// ---- the console's routes ------------------------------------------------------------------------------------

test('deliveries: the list shows no content, sending again works while there is content, and only for the right client', async () => {
  const c = await account(), other = await account(); receiver(c.url, () => 404);
  await emitClientEvent(await getClient(c.id), 'call.completed', { callId: 'k-1', number: '+919829077005', summary: 'said in confidence' });
  const list = await env.get(`/api/admin/clients/${c.id}/deliveries`, ADMIN);
  assert.equal(list.status, 200);
  const [d] = list.json.deliveries;
  assert.deepEqual([d.type, d.status, d.tries, d.code, d.canResend], ['call.completed', 'waiting', 1, 404, true]);
  assert.ok(!/confidence|9829077005|body/.test(list.text));
  const resend = (id, ev, h = ADMIN) => env.post(`/api/admin/clients/${id}/deliveries/${ev}/resend`, {}, h);
  assert.equal((await resend(other.id, d.eventId)).status, 404, 'another client\'s event is not found');
  const no = await resend(c.id, d.eventId);
  assert.deepEqual([no.status, no.json.delivered, no.json.status], [200, false, 404]); assert.match(no.json.note, /^Not delivered\. The receiver answered 404: nothing is listening/);
  const got = receiver(c.url);
  const yes = await resend(c.id, d.eventId);
  assert.deepEqual([yes.json.delivered, yes.json.status, got[0].id], [true, 200, d.eventId]);
  const again = await resend(c.id, d.eventId);
  assert.equal(again.status, 400); assert.match(again.json.error, /has arrived, so what was in it has been deleted/);
  assert.equal(got.length, 1);
  assert.equal((await db.list('audit', { where: { action: 'event.resend' } })).length, 2);
  for (const path of [`/api/admin/clients/${c.id}/deliveries`]) assert.ok([401, 403].includes((await env.get(path, c.key)).status), 'a client key does not open it');
  assert.equal((await env.get('/api/admin/clients/nobody-here/deliveries', ADMIN)).status, 404);
});

test('sending again by hand does not use up the tries that come by themselves, and the team is still told', async () => {
  const c = await account(), got = receiver(c.url, () => 404), t0 = Date.now();
  await emitClientEvent(await getClient(c.id), 'enquiry.created', { number: '+919829077006' }, { id: 'evt_hand' });
  // Somebody repairs the receiver and presses the button again and again.
  for (let i = 0; i < 8; i++) assert.equal((await env.post(`/api/admin/clients/${c.id}/deliveries/evt_hand/resend`, {}, ADMIN)).json.delivered, false);
  let [row] = await outbox(c.id);
  assert.deepEqual([row.status, row.tries, got.length], ['waiting', 9, 9]);
  let now = t0 + MIN; // the first try was a moment later than this, and the last press is not repeated within the minute
  for (const wait of [...WAITS.slice(1), 0]) { now += MIN; await pass(new Date(now)); now += wait * MIN; }
  [row] = await outbox(c.id);
  assert.deepEqual([row.status, row.tries, got.length], ['given_up', 14, 14], 'all five later tries were made');
  assert.match(told(c.name)[0].message, /did not take a website enquiry \(answered 404\)\. It was tried 14 times/, 'and it says what was not taken');
});

test('the list holds the latest 50', async () => {
  const c = await account(); receiver(c.url);
  const client = await getClient(c.id);
  for (let i = 0; i < 55; i++) await emitClientEvent(client, 'call.completed', { callId: `l-${i}` });
  assert.equal((await env.get(`/api/admin/clients/${c.id}/deliveries`, ADMIN)).json.deliveries.length, 50);
});

test('a test event says exactly what the receiver answered, and never repeats what it wrote', async () => {
  const c = await account(), send = () => env.post(`/api/admin/clients/${c.id}/events/test`, {}, ADMIN);
  let got = receiver(c.url);
  const ok = await send();
  assert.deepEqual([ok.status, ok.json.delivered, ok.json.status], [200, true, 200]);
  assert.deepEqual([got[0].type, got[0].clientId, got[0].signature], ['test', c.id, 'sha256=' + hmac(c.secret, got[0].raw)]);
  for (const [code, words] of [[404, /switched on/], [410, /gone for good/], [401, /signing secret/], [302, /final address/], [500, /inside it/], [418, /did not take/]]) {
    got = receiver(c.url, () => code);
    const r = await send();
    assert.deepEqual([r.json.delivered, r.json.status, got.length], [false, code, 1], 'one message, one answer');
    assert.match(r.json.note, words); assert.ok(!r.text.includes('private'));
  }
  receiver(c.url, () => { throw Object.assign(new Error('fetch failed secret-path'), { cause: { code: 'ECONNREFUSED' } }); });
  const down = await send();
  assert.deepEqual([down.json.delivered, down.json.status, down.json.note], [false, null, 'The message did not arrive: the address could not be reached.']);
  receiver(c.url, () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); });
  // It may have arrived all the same, so nobody is told that it did not.
  assert.match((await send()).json.note, /^The receiver gave no answer within 5 seconds\. It may have got the message all the same\..*respond immediately/);
  assert.equal((await outbox(c.id)).length, 0, 'a test is not kept');
  await updateClient(c.id, { webhookUrl: '' });
  const none = await send();
  assert.equal(none.status, 400); assert.match(none.json.error, /No address is set/);
  assert.equal((await env.post('/api/admin/clients/nobody-here/events/test', {}, ADMIN)).status, 404);
});

test('a new signing secret is shown once, works at once, also for events still waiting, and is in no log and no other answer', async () => {
  const c = await account(); receiver(c.url, () => 401);
  await emitClientEvent(await getClient(c.id), 'call.completed', { callId: 'm-1' });
  assert.ok([401, 403].includes((await env.post(`/api/admin/clients/${c.id}/rotate-event-secret`, {}, c.key)).status));
  const r = await env.post(`/api/admin/clients/${c.id}/rotate-event-secret`, {}, ADMIN);
  assert.equal(r.status, 200); assert.match(r.json.eventSecret, /^whsec_[0-9a-f]+$/); assert.notEqual(r.json.eventSecret, c.secret); assert.match(r.json.note, /old one refuses/);
  const got = receiver(c.url); await pass(new Date(Date.now() + 2 * MIN));
  assert.equal(got[0].signature, 'sha256=' + hmac(r.json.eventSecret, got[0].raw));
  assert.ok(!(await env.get(`/api/admin/clients/${c.id}`, ADMIN)).text.includes(r.json.eventSecret));
  const log = await db.list('audit', { where: { action: 'client.rotate_event_secret', target: c.id } });
  assert.equal(log.length, 1); assert.ok(!JSON.stringify(log).includes('whsec_'));
  assert.ok((await env.post('/api/admin/clients/tcc/rotate-event-secret', {}, ADMIN)).json.eventSecret, 'the own account can have its secret at last');
  assert.equal((await env.post('/api/admin/clients/nobody-here/rotate-event-secret', {}, ADMIN)).status, 404);
});

// ---- what the events say -------------------------------------------------------------------------------------

test('call.completed tells the receiver who, why and where to look; lead.updated carries the lead without the transcript', async () => {
  const c = await account(), got = receiver(c.url);
  await call(c.id, 'full-1', 'user: mujhe manager se baat karni hai', { data: { name: 'Meena', intent: 'wrong bill', needs_human: 'true' } });
  await flushClientEvents();
  const done = got.find((g) => g.type === 'call.completed').data, lead = got.find((g) => g.type === 'lead.updated').data;
  assert.deepEqual([done.name, done.agent, done.agentLabel, done.temperature, done.isLead, done.attempt, done.campaignId], ['Meena', 'receptionist', 'Inbound receptionist', 'cold', true, 1, null]);
  assert.deepEqual(done.followUp, { kind: 'callback', reason: 'Asked for a person' });
  assert.match(done.consoleUrl, /^https?:\/\/.+\/admin$/);
  assert.equal('transcript' in done, false);
  assert.deepEqual([lead.name, lead.number, lead.calls, lead.lastCallId, lead.source], ['Meena', '+919829077001', 1, 'full-1', 'voice:receptionist']);
  assert.deepEqual(['transcript', 'clientId', 'purged'].filter((k) => k in lead), []);

  // A reminder writes no lead, and a call that leaves nothing to do says so.
  got.length = 0;
  await call(c.id, 'full-2', 'user: haan confirm hai', { agent: 'appointment' }); await flushClientEvents();
  assert.deepEqual(got.map((g) => [g.type, g.data.isLead, g.data.followUp]), [['call.completed', false, null]]);
});

test('what was said leaves the service only when the reseller has switched it on', async () => {
  const c = await account(), got = receiver(c.url);
  const mine = await env.patch('/api/v1/me/alerts', { webhookTranscript: true, alertOn: 'every_message' }, c.key);
  assert.equal(mine.status, 200); assert.equal((await getClient(c.id)).webhookTranscript, undefined, 'a client cannot switch it on itself');
  assert.equal((await env.patch(`/api/admin/clients/${c.id}`, { webhookTranscript: 'yes' }, ADMIN)).status, 400);
  assert.equal((await env.patch(`/api/admin/clients/${c.id}`, { webhookTranscript: true }, ADMIN)).status, 200);
  await call(c.id, 'said-1', 'user: appointment chahiye'); await flushClientEvents();
  assert.equal(got.find((g) => g.type === 'call.completed').data.transcript, 'user: appointment chahiye');
  assert.equal('transcript' in got.find((g) => g.type === 'lead.updated').data, false);
});

test('a call that does not connect sends call.failed, once', async () => {
  const c = await account(), got = receiver(c.url), n = '+919829077006';
  const fail = () => processCallEvent(event(c.id, 'appointment', { id: 'nc-1', status: 'no-answer', telephony_data: { call_type: 'outbound', to_number: n, from_number: '+911400000009' } }));
  await db.put('calls', 'bolna:nc-1', { clientId: c.id, agentKey: 'appointment', engine: 'bolna', callId: 'nc-1', to: n, direction: 'outbound', status: 'queued', source: 'campaign', campaignId: 'cmp_x', attempt: 2, day: '2026-07-15', month: '2026-07', at: new Date().toISOString() });
  assert.ok((await fail()).failed); await fail(); await flushClientEvents();
  assert.deepEqual(got.map((g) => g.type), ['call.failed']);
  const d = got[0].data;
  assert.deepEqual([d.callId, d.number, d.reason, d.campaignId, d.attempt, d.agentLabel], ['nc-1', n, 'no-answer', 'cmp_x', 2, 'Appointment confirmation / reschedule']);
});

test('a website enquiry goes to the own account\'s system as enquiry.created', async () => {
  const form = { name: 'Ravi Sharma', phone: '9829077007', business: 'Sharma Traders', vertical: 'ca_tax', message: 'GST help', consent: true, callMe: true };
  assert.equal((await env.post('/api/public/lead', form)).status, 201, 'without an address nothing changes');
  const url = 'https://203.0.113.200/tcc'; await updateClient('tcc', { webhookUrl: url });
  const got = receiver(url);
  try {
    const r = await env.post('/api/public/lead', { ...form, phone: '9829077008' });
    assert.equal(r.status, 201); await flushClientEvents();
    assert.deepEqual([got.length, got[0].type, got[0].clientId], [1, 'enquiry.created', 'tcc']);
    const { consoleUrl, ...d } = got[0].data;
    assert.deepEqual(d, { enquiryId: r.json.id, name: 'Ravi Sharma', number: '+919829077008', business: 'Sharma Traders', vertical: 'ca_tax', plan: '', message: 'GST help', wantsCall: true });
  } finally { await updateClient('tcc', { webhookUrl: '' }); }
});

// ---- "theek hai" is not a confirmation ------------------------------------------------------------------------

test('what people really say when they want something is an enquiry, in Hinglish, Hindi and English', () => {
  const said = (line, agentKey) => analyzeCall({ transcript: `user: ${line}`, agentKey, seconds: 40 }).outcome;
  const WANTS = {
    receptionist: ['kya aaj doctor baithenge', 'kagaz kya kya lagenge', 'क्या आज doctor बैठेंगे', 'appointment mil sakta hai aaj', 'fees batao', 'fees bata dijiye', 'mere ko loan chaiye tha', 'loan chahie', 'document list bhej do', 'whatsapp pe rate bhej dijiye', 'please send me the price list', "I'd like to know the fees",
      'I am calling about my GST return', 'mera return file karwa do', 'company registration ke liye call kiya tha', 'doctor sahab se milna hai', 'report ready hui ki nahi',
      'मैं अपॉइंटमेंट लेना चाहता हूं', 'मैं जीएसटी के बारे में जानना चाहती हूं', 'आपकी फीस बताइए', 'अपॉइंटमेंट मिल सकती है', 'मुझे कंपनी रजिस्ट्रेशन करवानी है', 'रेट भेज दीजिए', 'आपका ऑफिस कहाँ है', 'मुझे इनकम टैक्स रिटर्न फाइल करना था'],
    lead_qualify: ['haan 2 BHK dekh raha hoon', 'budget 40 lakh hai'], reactivation: ['haan abhi bhi interest hai', 'yes please restart it', 'haan phir se shuru kar do'], cart_recovery: ['send me the link again', 'cod available hai kya'],
  };
  for (const [agent, lines] of Object.entries(WANTS)) for (const line of lines) assert.equal(said(line, agent), 'enquiry', `${agent}: ${line}`);
  // Picking up the phone, good manners and thanks are not a wish, with or without a question mark.
  const NOTHING = {
    receptionist: ['ji boliye kya kaam tha', 'जी बताइए क्या काम था', 'Hello? Haan ji, theek hai.', 'हैलो? जी ठीक है', 'kya?', 'thanks for the information, bye', 'jaankari ke liye dhanyavaad', 'galti se lag gaya', 'जी धन्यवाद'],
    lead_qualify: ['Hello? Kaun?', 'Hello? Kaun baat kar raha hai? Achha, theek hai.', 'haan ji, bataiye', 'aap kahan se bol rahe ho?'], feedback: ['haan ji, boliye?', 'staff ne acche se samjhaya, details bhi di', 'bahut madad mili', '5, sab kuch time pe mila tha'],
  };
  for (const [agent, lines] of Object.entries(NOTHING)) for (const line of lines) assert.equal(said(line, agent), 'completed', `${agent}: ${line}`);
  for (const intent of ['No', 'false', 'Nothing specific', 'general']) assert.equal(analyzeCall({ transcript: 'user: ok', agentKey: 'receptionist', seconds: 40, extracted: { intent } }).outcome, 'completed', intent);
  assert.equal(analyzeCall({ transcript: 'user: ok', agentKey: 'receptionist', seconds: 40, extracted: { intent: 'जीएसटी रजिस्ट्रेशन' } }).outcome, 'enquiry', 'an answer in Hindi letters is an answer');
  const t = Date.now(); for (const w of ['nahi ', 'haan ji ', 'नहीं ', 'x', '? ']) said(w.repeat(100000 / w.length), 'receptionist');
  assert.ok(Date.now() - t < 3000, 'a very long call is read in one go, not over and over');
});

test('an ordinary yes confirms something only on calls that ask for one', () => {
  const said = (transcript, agentKey, extracted) => analyzeCall({ transcript, agentKey, extracted, seconds: 40 }).outcome;
  for (const line of ['user: kal 4 baje appointment mil sakti hai kya?\nassistant: Haan ji.\nuser: theek hai, mera naam Suresh hai', 'user: GST registration karwana hai\nuser: ok', 'user: How much do you charge for ITR? ok thank you', 'user: GST ke baare mein jaankari\nuser: haan theek hai']) {
    assert.equal(said(line, 'receptionist'), 'enquiry', line);
    assert.equal(said(line, 'lead_qualify'), 'enquiry', line);
  }
  assert.equal(said('user: haan ji, theek hai', 'receptionist', { intent: 'GST registration' }), 'enquiry', 'the engine\'s own AI says what they wanted');
  assert.equal(said('user: haan abhi bhi zaroorat hai', 'reactivation'), 'enquiry');
  for (const agent of ['receptionist', 'lead_qualify', 'reactivation', 'feedback', 'cart_recovery']) {
    assert.equal(said('user: haan theek hai', agent), 'completed', agent);
    assert.notEqual(said('user: haan confirm hai', agent), 'confirmed', agent);
  }
  assert.equal(said('user: 5, sab accha tha, theek hai', 'feedback'), 'completed');
  for (const agent of ['appointment', 'site_visit', 'cod_confirm', 'payment_reminder', 'emi_reminder', 'gst_reminder', 'recall_reminder', 'ndr_resolution']) assert.equal(said('user: haan theek hai', agent), 'confirmed', agent);
  // What says more than a yes stays what it was.
  assert.equal(said('user: GST notice aaya hai, urgent hai, ok', 'receptionist'), 'hot_lead');
  assert.equal(said('user: जीएसटी का नोटिस आया है', 'receptionist'), 'hot_lead', 'the same in Hindi letters');
  assert.equal(said('user: abhi busy hoon, kal call karna, theek hai', 'lead_qualify'), 'callback');
  assert.equal(said('user: nahi chahiye, theek hai', 'reactivation'), 'not_interested');
  assert.equal(said('user: haan ji ok', 'receptionist', { opt_out: 'unsure' }), 'needs_human');
});

test('enquiries have a figure of their own in the statistics, and the outcomes still add up', async () => {
  const c = await account({ webhookUrl: '' });
  await call(c.id, 'st-1', 'user: appointment chahiye, theek hai'); await call(c.id, 'st-2', 'user: haan theek hai', { from: '+919829077010' });
  const s = await clientStats(c.id);
  assert.deepEqual(s.outcomes, { completed: 1, enquiry: 1 });
});

// ---- alerts --------------------------------------------------------------------------------------------------

test('a message on an incoming call raises an alert only for a client that wants every message, and only one', async () => {
  const c = await account({ webhookUrl: '' }), about = () => told(c.name).map((a) => a.message);
  await call(c.id, 'msg-1', 'user: GST registration karwana hai', { data: { name: 'Suresh', intent: 'GST registration', callback_time: '' } });
  assert.deepEqual(about(), [], 'as before: no alert');
  assert.equal((await env.patch(`/api/admin/clients/${c.id}`, { alertOn: 'sometimes' }, ADMIN)).status, 400);
  const set = await env.patch('/api/v1/me/alerts', { alertOn: 'every_message' }, c.key);
  assert.deepEqual([set.status, set.json.client.alertOn], [200, 'every_message']);

  await call(c.id, 'msg-2', 'user: GST registration karwana hai', { data: { name: 'Suresh', intent: 'GST registration' } });
  assert.deepEqual(about(), [`${c.name}: message from Suresh (+919829077001). They want: GST registration. Call back: no time given. (Incoming call)`]);
  await call(c.id, 'msg-3', 'user: urgent notice aaya hai', { data: { name: 'Asha', intent: 'GST notice', callback_time: 'kal 4 baje' } });
  assert.equal(about().length, 2, 'a hot lead is one alert, not two');
  assert.match(about()[1], /message from Asha .+ Hot lead\. They want: GST notice\. Call back: kal 4 baje\./);
  await call(c.id, 'msg-4', 'user: mujhe dobara call mat karna'); await call(c.id, 'msg-5', 'user: haan confirm hai', { agent: 'appointment' });
  assert.equal(about().filter((m) => m.includes('message from')).length, 2, 'neither a "stop" nor a reminder is a message');
  await call(c.id, 'msg-2', 'user: GST registration karwana hai', { data: { name: 'Suresh', intent: 'GST registration' } });
  assert.equal(about().filter((m) => m.includes('Suresh')).length, 1, 'a repeated webhook tells nobody twice');
});

test('a practice call shows the same alert the real call would send', async () => {
  const a = analyzeCall({ transcript: 'user: GST registration karwana hai', agentKey: 'receptionist', extracted: { name: 'Suresh', intent: 'GST registration' }, seconds: 30 });
  const one = (alertOn) => alertsFor({ client: { name: 'TCC', alertOn }, customer: '+919829077001', agentKey: 'receptionist', a });
  assert.deepEqual(one(undefined), []); assert.deepEqual(one('urgent'), []);
  assert.deepEqual(one('every_message'), ['TCC: message from Suresh (+919829077001). They want: GST registration. Call back: no time given. (Incoming call)']);
});

// ---- the evening summary -------------------------------------------------------------------------------------

test('the evening summary goes out once at seven, to the team for the own account and as an event for a client', async () => {
  const c = await account(), quiet = await account(), off = await account({ dailySummary: false }), got = [];
  const urls = [c, quiet, off].map((x) => x.url);
  globalThis.fetch = async (u, opts) => { if (!urls.includes(String(u))) return realFetch(u, opts); got.push({ url: String(u), ...JSON.parse(opts.body) }); return new Response('', { status: 200 }); };
  const noon = new Date('2026-08-12T06:30:00Z'), six = new Date('2026-08-12T13:29:00Z'), seven = new Date('2026-08-12T13:30:00Z'); // 12:00, 18:59 and 19:00 in India
  for (const [i, id] of [c.id, off.id, 'tcc'].entries()) {
    await call(id, `sum-${i}-1`, 'user: manager se baat karni hai', { from: '+919829077021', now: new Date('2026-08-10T06:00:00Z') });
    await call(id, `sum-${i}-2`, 'user: urgent notice aaya hai', { from: '+919829077022', now: noon });
    await call(id, `sum-${i}-3`, 'user: mujhe dobara call mat karna', { from: '+919829077023', now: noon });
    await processCallEvent(event(id, 'feedback', { id: `sum-${i}-4`, status: 'busy', telephony_data: { call_type: 'outbound', to_number: '+919829077024' } }), { now: noon });
  }
  await flushClientEvents(); got.length = 0;
  const own = () => alerts.filter((a) => / today: /.test(a.message));
  assert.equal(await dailySummaries(six), 0, 'not before seven');
  await Promise.all([dailySummaries(seven), dailySummaries(seven)]); await dailySummaries(new Date(seven.getTime() + 30000)); await flushClientEvents();
  assert.deepEqual(got.map((g) => [g.url, g.type]), [[c.url, 'daily.summary']], 'once; nothing for a quiet client, nothing where it is switched off');
  const d = got[0].data;
  assert.deepEqual([d.day, d.answered, d.notConnected, d.hotLeads, d.doNotCall, d.minutes, d.openCallbacks], ['2026-08-12', 2, 1, 1, 1, 2, 2]);
  assert.deepEqual(d.oldest, [{ number: '+91982****021', since: '10 Aug', reason: 'Asked for a person' }, { number: '+91982****022', since: '12 Aug', reason: 'Hot lead' }]);
  assert.ok(!JSON.stringify(got).includes('+919829077021'));
  assert.equal(own().length, 1);
  assert.match(own()[0].message, /today: 2 calls answered, 1 not connected, 1 hot lead, 1 person asked not to be called again, 2 minutes on calls\. \d people are still waiting for a call back or an answer, longest first: \+91982\*\*\*\*/);
  assert.ok(!own()[0].message.includes('\n'));

  // The next day nobody rang, but people still wait: that is worth a message.
  const next = new Date('2026-08-13T15:00:00Z'); got.length = 0;
  await runOnce(next); await flushClientEvents();
  assert.deepEqual(got.filter((g) => g.type === 'daily.summary').map((g) => [g.url, g.data.answered, g.data.openCallbacks]), [[c.url, 0, 2]]);
});

test('calls after the evening summary are told the next evening, and nothing is told twice', async () => {
  const c = await account(), got = receiver(c.url), at = (day, time) => new Date(`2026-09-${day}T${time}:00+05:30`);
  const summary = async (day) => { got.length = 0; await dailySummaries(at(day, '19:01')); await flushClientEvents(); return got.find((g) => g.type === 'daily.summary')?.data; };
  const ring = (id, day, time) => call(c.id, id, 'user: fees batao', { now: at(day, time), agent: 'feedback', from: '+919829077031' });
  await ring('late-1', '08', '11:00');
  const first = await summary('08');
  assert.deepEqual([first.answered, first.afterLastSummary], [1, null]); assert.ok(!first.text.includes('yesterday'));
  await ring('late-2', '08', '20:30'); await ring('late-3', '08', '21:10');
  const second = await summary('09');
  assert.deepEqual([second.day, second.answered, second.afterLastSummary], ['2026-09-09', 0, { answered: 2, notConnected: 0, hotLeads: 0, doNotCall: 0, minutes: 2 }]);
  assert.match(second.text, /today: 0 calls answered, .* on calls\. After yesterday's summary there were also: 2 calls answered, 0 not connected, .*2 minutes on calls\. Nobody is waiting/);
  assert.equal(await summary('10'), undefined, 'they were told once, and a quiet day sends nothing');
});

test('a client chooses in the portal whether it wants the summary', async () => {
  const c = await account();
  assert.equal((await env.patch('/api/v1/me/alerts', { dailySummary: 'no' }, c.key)).status, 400);
  const r = await env.patch('/api/v1/me/alerts', { dailySummary: false, tier: 'scale', status: 'paused' }, c.key);
  assert.deepEqual([r.json.client.dailySummary, (await getClient(c.id)).tier, (await getClient(c.id)).status], [false, 'growth', 'active'], 'nothing else can be changed this way');
  assert.equal((await env.get('/api/v1/me', c.key)).json.client.dailySummary, false);
  assert.equal((await listDeliveries(c.id)).length, 0);
});

test('a caller who asks to be rung at a time raises an alert, because nobody rings a caller back by itself; a wrong number is no lead', async () => {
  const say = (line, agentKey) => analyzeCall({ transcript: `assistant: Namaste\nuser: ${line}`, agentKey, seconds: 30 });
  for (const line of ['Kal gyarah baje call kar lijiye', 'abhi busy hoon, shaam ko call karna']) {
    const a = say(line, 'receptionist'); assert.equal(a.outcome, 'callback', line); assert.match(a.callbackReason || '', /^Asked for a call back/, line);
    assert.equal(say(line, 'payment_reminder').callbackReason, null, 'an outgoing call is tried again by itself');
  }
  assert.equal(makesLead({ createsLead: true }, say('wrong number hai bhai', 'receptionist')), false); assert.equal(makesLead({ createsLead: true }, say('mujhe GST number chahiye', 'receptionist')), true);
});

// ---- what a whole working day brought to light -----------------------------------------------------------------

test('"call me tomorrow" is never forgotten: whoever will not be rung again by the dialer goes to a person', async () => {
  const c = await account(), said = 'user: abhi busy hoon, kal subah 11 baje call karna';
  const one = async (id, number, over = {}) => { await call(c.id, id, said, { agent: 'payment_reminder', from: number, data: { callback_time: 'tomorrow 11 am' }, ...over }); return db.get('calls', `bolna:${id}`); };
  const single = await one('cb-1', '+919829077031');
  assert.deepEqual([single.outcome, single.followUp, single.followUpKind, single.followUpReason], ['callback', 'open', 'callback', 'Asked for a call back (tomorrow 11 am)']);
  assert.equal(told('+919829077031').length, 1);
  await flushClientEvents();
  const [row] = (await outbox(c.id)).filter((r) => r.type === 'call.completed');
  if (row?.data) assert.deepEqual(row.data.followUp, { kind: 'callback', reason: 'Asked for a call back (tomorrow 11 am)' });

  // In a campaign the dialer rings again while it has a try left; after the last try a person has to.
  await db.put('campaigns', 'cb-camp', { clientId: c.id, name: 'Fees', agentKey: 'payment_reminder', status: 'running', maxAttempts: 2, retryMinutes: 60 });
  for (const [n, attempts, said] of [[1, 1, 'tomorrow 11 am'], [2, 2, 'tomorrow 11 am'], [3, 1, 'after lunch'], [4, 1, 'tomorrow']]) {
    const id = `cb-camp-${n}`, to = `+91982907704${n}`;
    await db.put('campaign_contacts', `cc-${n}`, { clientId: c.id, campaignId: 'cb-camp', to, status: 'calling', attempts, callId: id });
    await db.put('calls', `bolna:${id}`, { clientId: c.id, agentKey: 'payment_reminder', engine: 'bolna', callId: id, to, direction: 'outbound', status: 'queued', contactId: `cc-${n}`, campaignId: 'cb-camp', attempt: attempts, day: '2026-08-12', month: '2026-08', at: new Date().toISOString() });
    await one(id, to, { data: { callback_time: said } });
  }
  const kept = await db.get('campaign_contacts', 'cc-1'), at = new Date(Date.parse(kept.nextAt) + 19800000); assert.equal(kept.status, 'retry');
  assert.deepEqual([at.getUTCHours(), at.getUTCMinutes(), at.toISOString().slice(0, 10)], [11, 0, new Date(Date.now() + 19800000 + 86400000).toISOString().slice(0, 10)], 'rung at the time they named, not a day later to the hour');
  assert.equal((await db.get('campaign_contacts', 'cc-3')).status, 'done', 'a time nobody can work out is kept by a person'); assert.match((await db.get('calls', 'bolna:cb-camp-3')).followUpReason, /Asked for a call back \(after lunch\)/);
  assert.equal((await db.get('campaign_contacts', 'cc-4')).status, 'retry'); assert.equal((await db.get('calls', 'bolna:cb-camp-4')).followUp, null);
  assert.equal((await db.get('calls', 'bolna:cb-camp-1')).followUp, null); assert.equal(told('+919829077041').length, 0);
  assert.equal((await db.get('campaign_contacts', 'cc-2')).status, 'done'); assert.equal((await db.get('calls', 'bolna:cb-camp-2')).followUp, 'open'); assert.equal(told('+919829077042').length, 1);
});

test('a second call that is cut off, or a wrong number, does not touch the lead of the first call', async () => {
  const c = await account(), from = '+919829077051', lead = () => db.get('leads', `${c.id}:${from}`);
  await call(c.id, 'keep-1', 'user: urgent hai, aaj hi appointment chahiye', { from }); const first = await lead();
  assert.equal(first.temperature, 'hot');
  await call(c.id, 'keep-2', '', { from, conversation_duration: 3 }); await call(c.id, 'keep-3', 'user: sorry wrong number', { from });
  assert.deepEqual(await lead(), first);
  await call(c.id, 'keep-4', 'user: sorry wrong number', { from: '+919829077052' });
  assert.equal(await db.get('leads', `${c.id}:+919829077052`), null);
  await flushClientEvents();
  assert.equal((await outbox(c.id)).filter((r) => r.type === 'lead.updated').length <= 1, true);
});

test('no credit left at the voice service: the campaign waits, and nobody counts as tried', async () => {
  const c = await account();
  await db.put('campaigns', 'nc', { clientId: c.id, name: 'GST August', agentKey: 'payment_reminder', status: 'running', maxAttempts: 2, retryMinutes: 60 });
  for (const n of [1, 2]) {
    await db.put('campaign_contacts', `nc-${n}`, { clientId: c.id, campaignId: 'nc', to: `+91982907706${n}`, status: 'calling', attempts: 1, callId: `nc-call-${n}` });
    await db.put('dial_claims', `nc-${n}:1`, { contactId: `nc-${n}`, attempt: 1, at: new Date().toISOString() });
    await db.put('calls', `bolna:nc-call-${n}`, { clientId: c.id, agentKey: 'payment_reminder', engine: 'bolna', callId: `nc-call-${n}`, to: `+91982907706${n}`, direction: 'outbound', status: 'queued', contactId: `nc-${n}`, campaignId: 'nc', attempt: 1, day: '2026-08-12', month: '2026-08', at: new Date().toISOString() });
    await processCallEvent(event(c.id, 'payment_reminder', { id: `nc-call-${n}`, status: 'balance-low', telephony_data: { call_type: 'outbound', to_number: `+91982907706${n}` } }));
    const contact = await db.get('campaign_contacts', `nc-${n}`);
    assert.deepEqual([contact.status, contact.attempts, await db.get('dial_claims', `nc-${n}:1`)], ['queued', 0, null]);
  }
  const camp = await db.get('campaigns', 'nc');
  assert.equal(camp.status, 'paused'); assert.match(camp.pauseReason, /no credit left/);
  assert.equal(told('Campaign "GST August"').length, 1, 'told once');
});

test('an alert address that never answers holds the voice service up for a few seconds only, and the events are safe before', async (t) => {
  const c = await account({ alertOn: 'every_message' }), got = receiver(c.url), before = { ...process.env };
  t.after(() => { for (const k of ['DRY_RUN', 'TEAM_ALERT_URL']) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; });
  const inner = globalThis.fetch; let let_go; const hang = new Promise((r) => { let_go = r; });
  globalThis.fetch = (u, opts) => (String(u).includes('alerts.example') ? hang.then(() => new Response('', { status: 200 })) : inner(u, opts));
  process.env.TEAM_ALERT_URL = 'https://alerts.example/x'; process.env.DRY_RUN = 'false';
  const t0 = Date.now(); const done = call(c.id, 'slow-1', 'user: manager se baat karni hai', { from: '+919829077071' });
  await new Promise((r) => setTimeout(r, 600)); assert.equal((await outbox(c.id)).some((r) => r.type === 'call.completed') || got.some((g) => g.type === 'call.completed'), true, 'on record while the alert still hangs');
  await done; const ms = Date.now() - t0; assert.ok(ms < 4500, `${ms} ms`);
  let_go(); await new Promise((r) => setTimeout(r, 100));
  const { steps, processedAt } = await db.get('calls', 'bolna:slow-1'); assert.ok(processedAt && steps.alert, 'the alert is noted once it has arrived');
});

test('the evening summary of the own account comes later when nobody could be told at seven; a voicemail is no answered call', async (t) => {
  const before = { ...process.env }, day = '2026-09-02', at = (h, m) => new Date(`${day}T${h}:${m}:00Z`);
  t.after(() => { for (const k of ['DRY_RUN', 'TEAM_ALERT_URL']) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; });
  await call('tcc', 'down-1', 'user: mujhe GST number chahiye', { now: at('06', '00') });
  await call('tcc', 'down-2', '', { agent: 'payment_reminder', from: '+919829077081', now: at('06', '10'), data: {} });
  let status = 400; const got = [];
  globalThis.fetch = async (u, opts) => { if (!String(u).includes('alerts.example')) return realFetch(u, opts); if (status === 200) got.push(JSON.parse(opts.body).text); return new Response('', { status }); };
  process.env.TEAM_ALERT_URL = 'https://alerts.example/x'; process.env.DRY_RUN = 'false';
  await dailySummaries(at('13', '31')); status = 200;
  await dailySummaries(at('13', '45')); assert.equal(got.length, 0, 'not on every pass');
  await dailySummaries(at('14', '32')); await dailySummaries(at('14', '33'));
  assert.equal(got.length, 1); assert.match(got[0], /today: 1 call answered, 1 not connected/);
});

test('the enquiry alert says whether the visitor wants to be called and is not being rung', async () => {
  const form = { name: 'Night Visitor', phone: '9829077091', consent: true };
  await env.post('/api/public/lead', form); assert.doesNotMatch(told('+919829077091')[0].message, /asked to be called/);
  await env.post('/api/public/lead', { ...form, phone: '9829077092', callMe: true }); assert.match(told('+919829077092')[0].message, /asked to be called and the assistant is not ringing them: please call them/);
});

test('with a number for handing calls over, the alert says the caller may have been connected already', () => {
  const a = analyzeCall({ transcript: 'user: mujhe CA se baat karni hai', agentKey: 'receptionist', seconds: 40 }), base = { name: 'Sharma & Co', engine: 'bolna' };
  const say = (client) => alertsFor({ client, customer: '+919829077095', agentKey: 'receptionist', a }).join(' ');
  assert.doesNotMatch(say({ ...base, profile: {} }), /connected them already/); assert.match(say({ ...base, profile: { transferPhone: '+911412345678' } }), /may have connected them already/);
});

// Cal.com through its public page, the way the two sides meet, WhatsApp calls as a line of their own, and the example
// portal, which must never touch anything real.
import { asSpoken } from '../src/verticals/say.js';
import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mockQuestions } from './bolna-questions.js';
import { boot, db, ADMIN } from './helpers.js';
import { createClient, getClient, getAgent, updateClient, provisionAgents } from '../src/services/clients.js';
import * as diary from '../src/services/diary.js';
import * as numbers from '../src/services/numbers.js';
import { pageName } from '../src/integrations/calcom.js';
import { buildAgentSpec } from '../src/verticals/index.js';
import { forgetExample, exampleStore, PORTAL } from '../src/services/example.js';
import { inStore } from '../src/db/index.js';
import { httpJson } from '../src/util/http.js';
import { resetRateLimits } from '../src/middleware.js';
import * as clock from '../src/util/clock.js';
import { sent as alerts } from '../src/integrations/notify.js';

const env = await boot({ seedData: false }), realFetch = globalThis.fetch;
after(() => env.close());
afterEach(() => { globalThis.fetch = realFetch; resetRateLimits(); });
let n = 0;
async function firm(over = {}) { const { client, apiKey } = await createClient({ id: `firm-${++n}`, name: `Firm ${n}`, vertical: 'ca_tax', tier: 'growth', status: 'active', email: 'desk@firm.example', ...over }); return { id: client.id, key: { 'x-api-key': apiKey } }; }
async function withEnv(vars, fn) { const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]])); for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } try { return await fn(); } finally { for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } } }

test('Cal.com: the name of a page is read however it was typed', () => {
  for (const s of ['clinic33', 'cal.com/clinic33', 'https://cal.com/clinic33/free-gst?x=1', ' HTTPS://www.cal.com/Clinic33/ ', 'app.cal.com/clinic33']) assert.equal(pageName(s), 'clinic33', s);
  for (const s of ['', null, 'https://evil.example/x y', 'a b', 'cal.com', '../..', '<script>']) assert.equal(pageName(s), null, String(s));
});
test('Cal.com without a key: the public page is enough, its question is answered, and nothing is signed in', async () => {
  const c = await firm(), day = clock.addDays(clock.dayOf(new Date()), 3), seen = [];
  const TYPES = [{ id: 7, title: 'Consultation', lengthInMinutes: 15, price: 0, confirmationPolicy: { disabled: true }, bookingFields: [{ field: 'name' }, { field: 'email', required: true }, { field: 'custom', slug: 'gst_query', type: 'longText', required: true, hidden: false, label: 'Your query' }, { field: 'custom', slug: 'firm', type: 'shortText', required: false }] },
    { id: 8, title: 'CFO session', lengthInMinutes: 30, bookingFields: [{ field: 'custom', slug: 'revenue', type: 'select', required: true, label: 'Annual revenue' }] }, { id: 9, title: 'Paid', price: 500 }, { id: 10, title: 'Members', bookingRequiresAuthentication: true }];
  globalThis.fetch = async (u, o = {}) => {
    const url = new URL(String(u)); if (url.host !== 'api.cal.com') return realFetch(u, o); seen.push({ path: url.pathname, q: url.search, auth: o.headers.Authorization, body: o.body ? JSON.parse(o.body) : null });
    const send = (x, status = 200) => new Response(JSON.stringify(x), { status });
    if (url.pathname === '/v2/event-types') return send({ data: url.searchParams.get('username') === 'clinic33' ? TYPES : [] });
    if (url.pathname === '/v2/slots') return send({ data: { [day]: [{ start: `${day}T11:00:00.000+05:30` }] } });
    return send({ data: { uid: 'u1', start: JSON.parse(o.body).start, meetingUrl: 'https://meet.example/abc' } }, 201);
  };
  const put = (user) => env.call('PUT', '/api/v1/diary/calcom', { body: { user }, headers: c.key }), save = (b) => env.patch('/api/v1/diary', b, c.key);
  assert.match((await put('two words')).json.error, /cal\.com\/your-name/); assert.match((await put('nobody')).json.error, /shows no event type/);
  const got = await put('https://cal.com/clinic33'); assert.equal(got.status, 200, got.text); assert.equal(got.json.calcomUser, 'clinic33');
  const type = (id) => got.json.eventTypes.find((t) => t.id === id); assert.deepEqual(type(7), { id: 7, title: 'Consultation', minutes: 15, ask: ['gst_query'] }); assert.match(type(8).cannot, /"Annual revenue"/); assert.match(type(9).cannot, /paid/); assert.match(type(10).cannot, /signed in/);
  assert.match((await save({ on: true, kind: 'calcom', calcomEventTypeId: 8, meet: 'phone' })).json.error, /cannot be booked by the assistant.*Annual revenue/); assert.match((await save({ on: true, kind: 'calcom', calcomEventTypeId: 99 })).json.error, /not on the Cal\.com page/);
  const on = await save({ on: true, kind: 'calcom', calcomEventTypeId: 7, meet: 'phone' }); assert.equal(on.status, 200, on.text); assert.equal(on.json.on, true); assert.equal(on.json.settings.calcomUser, 'clinic33'); assert.deepEqual(on.json.settings.calcomAsk, ['gst_query']);
  const r = await diary.bookOnCall(await getClient(c.id), { date: day, time: '11:00', name: 'Ravi', number: '9829012345', reason: 'GST notice', agreed: 'haan', callSid: 's', agentKey: 'receptionist' }, new Date()); assert.equal(r.booked, true, JSON.stringify(r));
  const b = seen.find((x) => x.path === '/v2/bookings').body; assert.deepEqual(b.bookingFieldsResponses, { gst_query: 'GST notice' }); assert.equal(b.attendee.email, 'desk@firm.example'); assert.ok(seen.every((x) => x.auth === undefined), 'no key, no sign-in');
  assert.equal((await db.list('bookings', { where: { clientId: c.id } }))[0].meetUrl, 'https://meet.example/abc');
  assert.match((await put('')).json.error, /Switch the diary off first/); await save({ on: false }); assert.equal((await put('')).json.calcomUser, null);
});
test('Cal.com: the page, the key and the event type always belong together', async () => {
  // Two accounts: the key opens "clinic33", whose types are 5 and 6; "other-page" has type 9.
  const c = await firm(), TYPES = { clinic33: [{ id: 5, title: 'Check-up', lengthInMinutes: 30, confirmationPolicy: { type: 'always' } }, { id: 6, title: 'Long', lengthInMinutes: 60 }], 'other-page': [{ id: 9, title: 'Talk', lengthInMinutes: 15 }] }, KEY = 'cal_live_abcdefgh';
  let down = false, asked = 0; globalThis.fetch = async (u, o = {}) => {
    const url = new URL(String(u)); if (url.host !== 'api.cal.com') return realFetch(u, o); asked++; const send = (x, status = 200) => new Response(typeof x === 'string' ? x : JSON.stringify(x), { status });
    if (down) return down === 'page' ? send('<html>back soon</html>') : send({}, 503);
    if (url.pathname === '/v2/me') return o.headers.Authorization === `Bearer ${KEY}` ? send({ data: { username: 'clinic33' } }) : send({}, 401);
    return send({ data: TYPES[url.searchParams.get('username')] || [] });
  };
  const put = async (body) => (await env.call('PUT', '/api/v1/diary/calcom', { body, headers: c.key })).json, save = (b) => env.patch('/api/v1/diary', b, c.key), now = async () => { const d = (await getClient(c.id)).diary; return [d.on, d.calcomUser, d.calcomEventTypeId]; }, hasKey = async () => !!(await db.get('client_secrets', c.id))?.calcomKey;
  await put({ key: KEY }); assert.equal((await save({ on: true, kind: 'calcom', calcomEventTypeId: 5 })).status, 200); assert.deepEqual(await now(), [true, null, 5]);
  // The page of the same account: nothing is lost.
  const same = await put({ user: 'clinic33' }); assert.equal(same.on, true); assert.equal(same.hasCalcomKey, true); assert.doesNotMatch(same.note, /removed|switched off/); assert.deepEqual(await now(), [true, 'clinic33', 5]);
  // A setting that has nothing to do with Cal.com is saved while it is down, without a second try there.
  down = true; asked = 0; assert.equal((await save({ noticeMinutes: 120 })).status, 200); assert.equal(asked, 1); assert.match((await save({ calcomEventTypeId: 6 })).json.error, /could not be reached/);
  down = 'page'; assert.match((await save({ calcomEventTypeId: 6 })).json.error, /could not be reached/, 'an answer that is no list does not say that the event type is gone'); down = false;
  // A question that was added to its form since is answered from the next save on, and one nobody can answer is said.
  const form = (type) => { TYPES.clinic33[0].bookingFields = [{ field: 'custom', required: true, type, slug: 'why', label: 'Why' }]; };
  form('shortText'); assert.equal((await save({ on: true, calcomEventTypeId: 5 })).status, 200); assert.deepEqual((await getClient(c.id)).diary.calcomAsk, ['why']); form('select'); assert.match((await save({ on: true, calcomEventTypeId: 5 })).json.error, /cannot be booked by the assistant/); delete TYPES.clinic33[0].bookingFields; await save({ on: true });
  // The page of another account: the key goes, and callers are no longer booked into the old calendar.
  const other = await put({ user: 'other-page' }); assert.match(other.note, /saved key does not belong to this page.*removed.*event type chosen before is not there.*switched off.*takes messages/); assert.deepEqual([other.on, other.calcomEventTypeId, other.hasCalcomKey, other.eventTypes.map((t) => t.id)], [false, null, false, [9]]); assert.deepEqual(await now(), [false, 'other-page', null]); assert.equal(await hasKey(), false);
  // What the list offers can be chosen.
  assert.equal((await save({ on: true, calcomEventTypeId: 9 })).status, 200); assert.match((await save({ calcomUser: 'clinic33' })).json.error, /by itself first/);
  const back = await put({ key: KEY }); assert.match(back.note, /key works.*page that was saved is not from this account.*switched off/); assert.deepEqual([back.calcomUser, back.on, back.eventTypes.map((t) => t.id)], [null, false, [5, 6]]); assert.deepEqual(await now(), [false, null, null]);
});
test('how the two sides meet is told to the caller, and a change of it reaches the assistant', async () => {
  const c = await firm(); await updateClient(c.id, { diary: { on: true } }); const text = async (meet) => { await updateClient(c.id, { diary: { meet } }); return buildAgentSpec(await getClient(c.id), 'receptionist').systemPrompt; };
  const visit = await text('visit'); assert.doesNotMatch(visit, /phone call: at that time|video meeting/); assert.match(visit, /name of the person who will come/);
  const phone = await text('phone'); assert.match(phone, /team rings the person on the number they are calling from/); assert.match(phone, /name of the person it is for/); assert.match(phone, /no other call for it/); assert.match(await text('online'), /sends the link on WhatsApp/);
  await assert.rejects(updateClient(c.id, { diary: { meet: 'fax' } }), /meet must be one of/); await updateClient(c.id, { diary: { meet: 'visit' } });
  assert.notEqual((await env.patch('/api/v1/diary', { meet: 'phone' }, c.key)).json.assistants, 'unchanged'); assert.equal((await env.patch('/api/v1/diary', { noticeMinutes: 90 }, c.key)).json.note, 'Saved.');
});

test('a WhatsApp line: listed with who answers it, adopted from the dashboard, given, taken away, and kept to one client', async () => {
  const questions = mockQuestions();
  const wa = [{ id: 'w1', phone_number: '+919116000001', state: 'live', agent_id: null, last_error: null }, { id: 'w2', phone_number: '+919116000002', state: 'error', last_error: 'messaging limit too low.' }], seen = [], agents = new Map(); let odd = null;
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    const p = req.url, data = b ? JSON.parse(b) : null, send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); }; seen.push(`${req.method} ${p}`);
    if (odd && p === '/whatsapp/integrations') { res.writeHead(odd[0], { 'content-type': 'application/json' }); return res.end(typeof odd[1] === 'string' ? odd[1] : JSON.stringify(odd[1])); }
    if (p === '/phone-numbers/all') return send(200, []); if (p === '/whatsapp/integrations') return send(200, { integrations: [{ id: 'i', numbers: wa }] });
    const m = /^\/whatsapp\/numbers\/(\w+)\/(map|unlink)-agent$/.exec(p); if (m) { wa.find((x) => x.id === m[1]).agent_id = m[2] === 'map' ? data.agent_id : null; return send(200, {}); }
    if (req.method === 'POST' && p === '/v2/agent') { const id = `eng-${agents.size + 1}`; agents.set(id, data); return send(200, { agent_id: id }); }
    if (questions(req, res, data)) return;
    return send(req.method === 'PUT' ? 200 : 404, {});
  }); }).listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r));
  try {
    await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'test-key', BOLNA_BASE_URL: `http://127.0.0.1:${srv.address().port}` }, async () => {
      const a = await firm(), b = await firm(); for (const c of [a, b]) await provisionAgents(c.id, {}); const agent = (await getAgent(a.id, 'receptionist')).engineAgentId;
      const list = async () => (await env.get('/api/admin/phone-numbers', ADMIN)).json, give = (c, id) => env.post(`/api/admin/clients/${c.id}/whatsapp-calls`, { numberId: id }, ADMIN), take = (c) => env.call('DELETE', `/api/admin/clients/${c.id}/whatsapp-calls`, { headers: ADMIN });
      assert.deepEqual((await list()).whatsapp.map((x) => [x.number, x.state, x.client]), [['+919116000001', 'live', null], ['+919116000002', 'error', null]]);
      wa[0].agent_id = agent; const adopted = await list(); assert.equal(adopted.whatsapp[0].client.id, a.id); assert.doesNotMatch(JSON.stringify(adopted), new RegExp(agent)); assert.equal((await env.get('/api/v1/me', a.key)).json.lines.whatsapp, '+919116000001'); assert.equal((await env.get('/api/v1/me', b.key)).json.lines.whatsapp, null);
      assert.match((await give(b, 'w1')).json.error, /answered for Firm/); assert.match((await give(b, 'w2')).json.error, /not switched on.*messaging limit too low\. Open/); assert.equal((await give(b, 'w9')).status, 404); assert.equal((await give(b, '')).status, 400);
      const off = await take(a); assert.equal(off.status, 200, off.text); assert.equal(wa[0].agent_id, null); assert.equal((await take(a)).status, 404); assert.equal((await give(b, 'w1')).status, 200); assert.equal((await getClient(b.id)).whatsappLine.number, '+919116000001');
      // Taken away in the dashboard: the hourly look notices, and no screen goes on saying that it is answered.
      wa[0].agent_id = null; await numbers.syncWhatsapp(); assert.equal((await getClient(b.id)).whatsappLine ?? null, null);
      // An answer that is no list says nothing about a number: 404, a page for people, a list without its part.
      const lineOf = async (x) => (await getClient(x.id)).whatsappLine?.number ?? null, mine = '+919116000001'; assert.equal((await give(a, 'w1')).status, 200);
      for (const [code, body] of [[404, {}], [503, {}], [200, '<html>back soon</html>'], [200, { items: [] }], [200, { integrations: [{ id: 'i' }] }]]) { odd = [code, body]; await numbers.syncWhatsapp().catch(() => {}); assert.equal(await lineOf(a), mine, `${code} ${JSON.stringify(body)}`); }
      odd = null;
      // Two numbers on one receptionist: the record does not change with every look, and both are let go together.
      wa[1].agent_id = agent; wa.reverse(); await numbers.syncWhatsapp(); await numbers.syncWhatsapp(); assert.equal(await lineOf(a), mine);
      assert.match((await take(a)).json.note, /\+919116000001 and \+919116000002|\+919116000002 and \+919116000001/); assert.deepEqual(wa.map((x) => x.agent_id), [null, null]); await numbers.syncWhatsapp(); assert.equal(await lineOf(a), null);
      // The account moved to another voice engine, and the assistant at Bolna goes on answering: the number stays known and can be let go.
      assert.equal((await give(a, 'w1')).status, 200); await db.patch('agents', `${a.id}:receptionist`, { engine: 'elevenlabs', engineAgentId: 'el-1' }); await db.patch('clients', a.id, { engine: 'elevenlabs' }); await numbers.syncWhatsapp(); assert.equal(await lineOf(a), mine);
      assert.equal((await take(a)).status, 200); assert.equal(wa.find((x) => x.id === 'w1').agent_id, null);
    });
  } finally { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); }
});
test('a receptionist made anew gets both numbers, and one that fails does not keep the other', async () => {
  const questions = mockQuestions();
  const agents = new Set(), on = {}; let made = 0; const fail = new Set();
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    const data = b ? JSON.parse(b) : null, send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); }, id = /^\/v2\/agent\/([\w-]+)$/.exec(req.url)?.[1];
    if (req.method === 'POST' && req.url === '/v2/agent') { agents.add(`eng-${++made}`); return send(200, { agent_id: `eng-${made}` }); } if (id) return send(agents.has(id) ? 200 : 404, {});
    if (questions(req, res, data)) return;
    const line = req.url === '/inbound/setup' ? 'phone' : /map-agent$/.test(req.url) ? 'whatsapp' : null; if (line) { if (fail.has(line)) return send(500, {}); on[line] = data.agent_id; return send(200, {}); } return send(200, []);
  }); }).listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r));
  try {
    await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'test-key', BOLNA_BASE_URL: `http://127.0.0.1:${srv.address().port}` }, async () => {
      const c = await firm(); await provisionAgents(c.id, {}); const id = async () => (await getAgent(c.id, 'receptionist')).engineAgentId, first = await id(), told = () => alerts.filter((a) => a.meta.clientId === c.id).map((a) => a.message);
      await db.patch('clients', c.id, { phoneLine: { id: 'p1', number: '+917900000001', provider: 'vobiz', agentId: first }, whatsappLine: { id: 'w1', number: '+919116000001', agentId: first } });
      agents.delete(first); fail.add('whatsapp'); alerts.length = 0; const r = (await provisionAgents(c.id, { force: true })).find((x) => x.key === 'receptionist');
      assert.equal(r.action, 'error'); assert.match(r.error, /WhatsApp calls to \+919116000001/); assert.equal(on.phone, await id(), 'the phone number did not wait for it'); let now = await getClient(c.id); assert.deepEqual([now.assistantsNeedUpdate, now.assistantsNeedUpdateWhy, now.phoneLine.agentId], [true, 'line', await id()]);
      assert.equal(told().length, 1); assert.match(told()[0], /WhatsApp calls to \+919116000001 could not be passed on.*Update assistants/); assert.doesNotMatch(told()[0], /900000001/);
      // Another save while it still fails: tried again, and the team is not told a second time or told something else.
      assert.equal((await env.patch('/api/v1/me/profile', { hours: 'Mon to Fri, 9 to 5' }, c.key)).status, 200); assert.equal(told().length, 1);
      fail.clear(); assert.ok((await provisionAgents(c.id)).every((x) => x.action !== 'error')); assert.equal(on.whatsapp, await id()); now = await getClient(c.id); assert.equal(now.assistantsNeedUpdate ?? null, null);
    });
  } finally { srv.closeAllConnections(); await new Promise((r) => srv.close(r)); }
});

test('the example portal: a month of calls to look at, nothing to change, and nothing real beside it', async () => {
  const c = await firm(), before = await db.tally(), get = (p) => env.get(`/api/example${p}`);
  const me = await get('/me'); assert.equal(me.status, 200, me.text); assert.match(me.json.client.name, /^Demo /); const s = (await get('/stats')).json; assert.ok(s.completed + s.before.answered > 100, 'lively'); assert.ok(s.openFollowUps > 0 || s.today.toCallBack > 0);
  for (const p of ['/calls?limit=5', '/followups', '/leads', '/diary', '/report', '/campaigns', '/suppression', '/invoices', '/practice', '/agents']) assert.equal((await get(p)).status, 200, p);
  const calls = (await get('/calls?limit=500')).json.calls; assert.ok(calls.every((x) => x.customer.startsWith('+915')), 'no number that anybody has'); assert.ok(calls.some((x) => x.bookings?.length));
  for (const [m, p, b] of [['POST', '/calls', { agent: 'appointment', to_number: '9829012345' }], ['POST', '/optout', { number: '9829012345' }], ['PATCH', '/me/profile', { hours: 'x' }], ['PATCH', '/diary', { on: false }], ['POST', '/privacy/erase', { number: '9829012345' }], ['PUT', '/diary/calcom', { key: 'cal_x' }]]) { const r = await env.call(m, `/api/example${p}`, { body: b }); assert.equal(r.status, 403, p); assert.equal(r.json.code, 'EXAMPLE'); }
  assert.deepEqual(await db.tally(), before, 'the real store is as it was'); assert.equal(await getClient(PORTAL), null); assert.equal((await env.get('/api/admin/overview', ADMIN)).json.clients.some((x) => x.id === PORTAL), false);
  assert.equal((await env.get('/api/v1/calls', { ...c.key, 'x-client-id': PORTAL })).status, 403); assert.equal((await get('/me?trade=ca_tax')).json.client.vertical, 'ca_tax'); assert.equal((await get('/me?trade=constructor')).status, 404); assert.equal((await get('/me?trade=clinic&trade=ca_tax')).status, 404);
  await withEnv({ SITE_EXAMPLE: 'false' }, async () => assert.equal((await get('/me')).status, 404));
});
test('the example hands out no address that leads nowhere, and no real client can have one of its ids', async () => {
  const d = (await env.get('/api/example/diary')).json; assert.equal(d.on, true); assert.equal(d.feedUrl, null);
  const { invoices } = (await env.get('/api/example/invoices')).json; assert.ok(invoices.length); for (const i of invoices) assert.deepEqual([i.url, i.paymentLink], [undefined, undefined]);
  await assert.rejects(createClient({ name: 'Example Clinic', vertical: 'clinic' }), /"example-clinic" is kept for the examples/); assert.equal((await env.post('/api/admin/clients', { name: 'Example Ca Tax', vertical: 'ca_tax' }, ADMIN)).status, 400);
  assert.equal((await env.post('/api/admin/clients', { name: 'Example Clinic', id: 'clinic-of-examples', vertical: 'clinic' }, ADMIN)).status, 201);
});
test('what is said on a booked call of the example is the day and time in its diary', async () => {
  const { calls } = (await env.get('/api/example/calls?limit=500')).json, booked = calls.filter((x) => x.outcome === 'booked'); assert.ok(booked.length > 5);
  const DAY = { सोमवार: 1, मंगलवार: 2, बुधवार: 3, गुरुवार: 4, शुक्रवार: 5, शनिवार: 6 };
  for (const { bookings: [b], callId } of booked.slice(0, 12)) {
    const { transcript } = (await env.get(`/api/example/calls/bolna/${callId}`)).json.call; const [, day, time] = /जी, (\S+) (.+?) बजे दाँत/.exec(transcript); assert.equal(DAY[day], new Date(`${b.day}T00:00:00Z`).getUTCDay(), transcript);
    assert.equal(time, asSpoken({ time: b.time }, 'hi').time); assert.doesNotMatch(transcript, /[{}]|undefined/);
  }
});
test('the example portal reaches no other service, even when everything is live', async () => {
  forgetExample(); const out = []; globalThis.fetch = async (u, o) => { const url = String(u); if (url.startsWith(env.base)) return realFetch(u, o); out.push(url); return new Response('{}', { status: 200 }); };
  await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'live-key', TEAM_ALERT_URL: 'https://alerts.example/x', CLIENT_MESSAGE_URL: 'https://messages.example/x', CLIENT_MESSAGE_KEY: 'k', AI_URL: undefined, AI_KEY: undefined }, async () => {
    assert.equal((await env.get('/api/example/me')).status, 200); assert.equal((await env.post('/api/example/practice/finish', { agent: 'receptionist', history: [{ who: 'user', text: 'root canal ka kharcha?' }], send: true, number: '9829012345' })).status < 500, true);
    await inStore(await exampleStore(), async () => { assert.equal((await getAgent(PORTAL, 'receptionist')).dryRun, true); await assert.rejects(httpJson('https://api.bolna.ai/x', { label: 'bolna' }), /reaches no other service/); });
  });
  assert.deepEqual(out, []);
});
test('talking to the example is limited for each address', async () => {
  let last; for (let i = 0; i < 12; i++) last = await env.post('/api/example/practice/reply?trade=clinic', { agent: 'receptionist', history: [] }); assert.equal(last.status, 429);
});
test('the website shows the number of our own receptionist only when that is switched on', async () => {
  const own = await createClient({ id: 'tcc', name: 'Own Firm', vertical: 'ca_tax', tier: 'growth', status: 'active', internal: true }).catch(() => null); if (own) await db.patch('clients', 'tcc', { internal: true });
  await db.patch('clients', 'tcc', { phoneLine: { id: 'n', number: '+917900000001', provider: 'vobiz' } }); const line = async () => (await env.get('/api/public/catalog')).json.line;
  assert.equal(await line(), null); await withEnv({ SITE_SHOW_LINE: 'true' }, async () => { assert.deepEqual(await line(), { phone: '+917900000001', whatsapp: null }); await db.patch('clients', 'tcc', { phoneLine: null }); assert.equal(await line(), null); });
});

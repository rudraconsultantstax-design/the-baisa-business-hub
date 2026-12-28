// Client records, assistant set-up, the client API and the HTTP plumbing around them.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mockQuestions } from './bolna-questions.js';
import { boot, db, ADMIN, bolnaEvent } from './helpers.js';
import * as clients from '../src/services/clients.js';
import * as bolna from '../src/engines/bolna.js';
import { ARCHETYPES, VERTICALS, buildAgentSpec } from '../src/verticals/index.js';
import { resetRateLimits } from '../src/middleware.js';
import { hmac } from '../src/util/ids.js';

const env = await boot();
test.after(() => env.close());

const withEnv = async (vars, fn) => { const old = {}; for (const k in vars) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } } };
const hook = (clientId, agent, body) => env.post(`/webhooks/bolna?client_id=${clientId}&agent=${agent}&token=${bolna.webhookToken(clientId, agent)}`, body);
const mk = async (body) => { const r = await env.post('/api/admin/clients', body, ADMIN); assert.equal(r.status, 201, r.text); return { id: r.json.client.id, h: { 'x-api-key': r.json.apiKey }, client: r.json.client }; };
const edit = (id, body) => env.patch(`/api/admin/clients/${id}`, body, ADMIN);
const auditRows = () => db.list('audit', { limit: 5000 });
// Made-up registrations (the PAN part is ABCDE1234F) with the check character a real one would carry.
const GSTIN = { rajasthan: '08ABCDE1234F1Z0', maharashtra: '27ABCDE1234F1Z0', karnataka: '29ABCDE1234F1ZW' };

// A stand-in for the Bolna API on this machine, so "live" provisioning can run without any network.
async function mockBolna(initial) {
  const questions = mockQuestions(initial);
  const seen = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    seen.push({ method: req.method, url: req.url, body: b ? JSON.parse(b) : null });
    if (questions(req, res, b)) return;
    res.setHeader('content-type', 'application/json');
    if (req.method === 'PUT' && req.url.includes('gone')) { res.statusCode = 404; return res.end(JSON.stringify({ message: 'agent not found' })); }
    res.end(JSON.stringify(req.method === 'POST' ? { agent_id: `agt-${seen.length}` } : {}));
  }); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { seen, live: { DRY_RUN: 'false', BOLNA_API_KEY: 'test-key', BOLNA_BASE_URL: `http://127.0.0.1:${srv.address().port}` }, close: () => new Promise((r) => srv.close(r)) };
}

test('going live: a plain provision creates for real every assistant that was only simulated', async () => {
  const id = 'demo-dental';
  const before = await clients.listAgents(id);
  assert.equal(before.length, 3); assert.ok(before.every((a) => a.dryRun && a.engineAgentId.startsWith('dry-')), 'seeded in dry run');
  // What an install that went live on an older version holds: the made-up id, with the "simulated" flag already cleared.
  await db.patch('agents', `${id}:receptionist`, { dryRun: false });
  assert.equal((await env.get('/api/v1/agents', { ...ADMIN, 'x-client-id': id })).json.agents.find((a) => a.key === 'receptionist').simulated, true, 'still shown as simulated, not live');
  const mock = await mockBolna();
  try {
    await withEnv(mock.live, async () => {
      const first = await clients.provisionAgents(id);
      assert.deepEqual(first.map((r) => r.action), ['created', 'created', 'created'], 'no --force needed');
      assert.equal(mock.seen.filter((r) => r.method === 'POST' && r.url === '/v2/agent').length, 3);
      const live = await clients.listAgents(id);
      assert.ok(live.every((a) => a.dryRun === false && /^agt-\d+$/.test(a.engineAgentId)), 'real ids are stored and shown as live');
      mock.seen.length = 0;
      assert.ok((await clients.provisionAgents(id)).every((r) => r.action === 'unchanged')); assert.equal(mock.seen.length, 0, 'nothing is sent when nothing changed');

      // The webhook link is part of what the engine holds: a new token must reach it on a plain provision.
      await withEnv({ BOLNA_WEBHOOK_TOKEN: 'whsec-rotated' }, async () => {
        assert.ok((await clients.provisionAgents(id)).every((r) => r.action === 'updated'), 'a rotated token updates every assistant without --force');
        const puts = mock.seen.filter((r) => r.method === 'PUT');
        assert.equal(puts.length, 3);
        assert.ok(puts.every((r) => r.body.agent_config.webhook_url.endsWith(`token=${hmac('whsec-rotated', `${id}:${new URL(r.body.agent_config.webhook_url).searchParams.get('agent')}`).slice(0, 40)}`)));
      });
      assert.ok((await clients.provisionAgents(id)).every((r) => r.action === 'updated'), 'and back again');
    });
    // Dry run again (a test on a live install): the real assistants are left alone and stay marked as real.
    assert.ok((await clients.provisionAgents(id, { force: true })).every((r) => r.action === 'unchanged'));
    assert.ok((await clients.listAgents(id)).every((a) => a.dryRun === false && /^agt-/.test(a.engineAgentId)), 'a dry run never relabels a real assistant as simulated');
  } finally { await mock.close(); }
});

test('going live: an assistant recorded on another engine is created again on the current one', async () => {
  const c = await mk({ name: 'Engine Switch Co', vertical: 'clinic', tier: 'reception', status: 'active' });
  const mock = await mockBolna();
  try {
    await db.put('agents', `${c.id}:receptionist`, { clientId: c.id, key: 'receptionist', engine: 'elevenlabs', engineAgentId: 'agent_other_engine', version: 'x', dryRun: false, at: new Date().toISOString() });
    await withEnv(mock.live, async () => {
      const r = await clients.provisionAgents(c.id);
      assert.deepEqual(r.map((x) => x.action), ['created', 'created', 'created']);
      const a = await clients.getAgent(c.id, 'receptionist');
      assert.equal(a.engine, 'bolna'); assert.match(a.engineAgentId, /^agt-/);
    });
  } finally { await mock.close(); }
});

test('going live: a real assistant is kept, and one the engine no longer has is created again', async () => {
  const c = await mk({ name: 'Real Assistants Co', vertical: 'clinic', tier: 'reception', status: 'active' });
  const at = new Date().toISOString();
  // A live install that was provisioned once in dry run on an older version: real ids, wrongly flagged as simulated.
  await db.put('agents', `${c.id}:receptionist`, { clientId: c.id, key: 'receptionist', engine: 'bolna', engineAgentId: 'real-agent-1', version: 'old', dryRun: true, at });
  await db.put('agents', `${c.id}:appointment`, { clientId: c.id, key: 'appointment', engine: 'bolna', engineAgentId: 'gone-agent-2', version: 'old', dryRun: false, at });
  // The existing live receptionist has a complete inventory. Only the missing agent needs initialization.
  const existing = bolna.extractions(buildAgentSpec(await clients.getClient(c.id), 'receptionist'));
  const mock = await mockBolna({ 'real-agent-1': existing.map((d) => ({ ...d, category: bolna.EXTRACTION_CATEGORY })) });
  try {
    await withEnv(mock.live, async () => {
      const r = Object.fromEntries((await clients.provisionAgents(c.id)).map((x) => [x.key, x]));
      assert.equal(r.receptionist.action, 'updated', 'a working assistant is updated, not made a second time'); assert.equal(r.receptionist.engineAgentId, 'real-agent-1');
      assert.equal((await clients.getAgent(c.id, 'receptionist')).dryRun, false, 'and its record is put right');
      assert.equal(r.appointment.action, 'created', 'the engine said it has no such assistant'); assert.match(r.appointment.engineAgentId, /^agt-/);
      assert.equal(r.recall_reminder.action, 'created');
      assert.ok((await clients.provisionAgents(c.id)).every((x) => x.action === 'unchanged'));
    });
  } finally { await mock.close(); }
});

test('a new webhook token reaches simulated assistants too, without --force', async () => {
  const id = 'demo-realtors';
  assert.ok((await clients.provisionAgents(id)).every((r) => r.action === 'unchanged'));
  await withEnv({ BOLNA_WEBHOOK_TOKEN: 'whsec-next' }, async () => assert.ok((await clients.provisionAgents(id)).every((r) => r.action === 'updated')));
  await withEnv({ PUBLIC_BASE_URL: 'https://voice.example.in' }, async () => assert.ok((await clients.provisionAgents(id)).every((r) => r.action === 'updated'), 'a new public address counts as well'));
  await clients.provisionAgents(id);
});

test('changing the plan changes the assistants, and the answer says they were updated', async () => {
  const c = await mk({ name: 'Plan Change Clinic', vertical: 'clinic', tier: 'reception', status: 'active' });
  assert.deepEqual(c.client.agentKeys, VERTICALS.clinic.agents.slice(0, 3));
  const up = await edit(c.id, { tier: 'growth' });
  assert.equal(up.status, 200, up.text);
  assert.deepEqual(up.json.client.agentKeys, VERTICALS.clinic.agents.slice(0, 7), 'moving up adds the assistants the plan includes');
  assert.deepEqual(up.json.client.planChange.added, VERTICALS.clinic.agents.slice(3, 7)); assert.deepEqual(up.json.client.planChange.removed, []);
  assert.equal(up.json.client.planChange.assistantsNeedUpdate, false); assert.match(up.json.client.planChange.note, /assistants have been updated/i);
  assert.equal((await env.get('/api/v1/agents', c.h)).json.agents.length, VERTICALS.clinic.agents.slice(0, 7).length);
  assert.equal((await clients.getClient(c.id)).planChange, undefined, 'the note is part of the answer, not of the record');

  const down = await edit(c.id, { tier: 'reception' });
  assert.equal(down.status, 200, 'moving down is not refused: ' + down.text);
  assert.deepEqual(down.json.client.agentKeys, VERTICALS.clinic.agents.slice(0, 3));
  assert.deepEqual(down.json.client.planChange.removed, VERTICALS.clinic.agents.slice(3, 7));
  const fin = await edit('demo-finance', { tier: 'reception' });
  assert.equal(fin.status, 200, fin.text); assert.deepEqual(fin.json.client.agentKeys, VERTICALS.nbfc.agents.slice(0, 3));
  await edit('demo-finance', { tier: 'scale' });

  // A list sent with the request wins, as long as it fits the plan it is sent with.
  const own = await edit(c.id, { tier: 'growth', agentKeys: ['receptionist', 'feedback'] });
  assert.deepEqual(own.json.client.agentKeys, ['receptionist', 'feedback']);
  assert.equal((await edit(c.id, { tier: 'reception', agentKeys: VERTICALS.clinic.agents.slice(0, 5) })).status, 400);
  assert.equal((await edit(c.id, { agentKeys: 'receptionist' })).status, 400, 'a list is a list');
  // A client keeps what was chosen for it: moving up adds to its own list, moving down keeps the first that fit.
  const again = await edit(c.id, { tier: 'scale' });
  assert.deepEqual(again.json.client.agentKeys.slice(0, 2), ['receptionist', 'feedback']); assert.equal(again.json.client.agentKeys.length, VERTICALS.clinic.agents.length);
  assert.equal((await edit(c.id, { name: 'Plan Change Clinic' })).json.client.planChange, undefined, 'only a plan change carries the note');
  await edit(c.id, { tier: 'reception', agentKeys: ['receptionist', 'feedback'] });
  assert.deepEqual((await edit(c.id, { agentKeys: [] })).json.client.agentKeys, VERTICALS.clinic.agents.slice(0, 3), 'an empty list means the plan\'s own list, not every assistant');
});

test('lifecycle dates: activatedAt is set once, churnedAt comes and goes with the status', async () => {
  const { client: t } = await clients.createClient({ name: 'Stamp Trial Co', vertical: 'education' });
  assert.ok(t.createdAt); assert.equal(t.activatedAt, null); assert.equal(t.churnedAt, null);
  const a1 = await clients.updateClient(t.id, { status: 'active' });
  assert.ok(!Number.isNaN(Date.parse(a1.activatedAt)), 'set when the client first becomes active');
  const paused = await clients.updateClient(t.id, { status: 'paused' });
  assert.equal(paused.activatedAt, a1.activatedAt); assert.equal(paused.churnedAt, null);
  const gone = await clients.updateClient(t.id, { status: 'churned' });
  assert.ok(!Number.isNaN(Date.parse(gone.churnedAt))); assert.equal(gone.activatedAt, a1.activatedAt);
  const back = await clients.updateClient(t.id, { status: 'active' });
  assert.equal(back.churnedAt, null, 'cleared when the client comes back'); assert.equal(back.activatedAt, a1.activatedAt, 'never cleared, never moved');
  const { client: live } = await clients.createClient({ name: 'Stamp Active Co', vertical: 'education', status: 'active' });
  assert.ok(!Number.isNaN(Date.parse(live.activatedAt)), 'a client created as active is active from the start');
  const forged = await clients.updateClient(t.id, { activatedAt: '2001-01-01T00:00:00.000Z', churnedAt: '2001-01-01T00:00:00.000Z', notes: 'x' });
  assert.equal(forged.activatedAt, a1.activatedAt, 'the dates cannot be set from outside'); assert.equal(forged.churnedAt, null);
});

test('GSTIN: a real state code and the check character are verified', async () => {
  const ok = await mk({ name: 'Gst Good Co', vertical: 'clinic', gstin: GSTIN.maharashtra.toLowerCase() });
  assert.equal(ok.client.gstin, GSTIN.maharashtra); assert.equal(ok.client.stateCode, '27', 'the state comes from the GSTIN');
  for (const [gstin, why] of [
    ['08ABCDE1234F1Z5', 'wrong check character'], ['27ABCDE1234F1Z1', 'one character off'], ['27ABCDE1324F1Z0', 'two digits swapped'],
    ['00ABCDE1234F1ZG', 'no such state'], ['45ABCDE1234F1Z2', 'no such state'], ['08ABCDE1234F0Z1', 'registration number cannot be 0'], ['123', 'too short'],
  ]) {
    const r = await env.post('/api/admin/clients', { name: `Gst Bad ${why}`, gstin }, ADMIN);
    assert.equal(r.status, 400, `${gstin} (${why}) must be refused`); assert.match(r.json.error, /GSTIN/);
  }
  assert.equal((await edit(ok.id, { gstin: '27ABCDE1234F1ZX' })).status, 400);
  const moved = await edit(ok.id, { gstin: GSTIN.karnataka });
  assert.equal(moved.json.client.stateCode, '29', 'a new GSTIN brings its own state');
  // What is already on file is not judged again when something else is edited (a client can still fix its opening hours).
  await db.patch('clients', ok.id, { gstin: '08ABCDE1234F1Z5', stateCode: '08' });
  assert.equal((await env.patch('/api/v1/me/profile', { hours: 'Mon-Fri 9am-6pm' }, ok.h)).status, 200);
  assert.equal((await edit(ok.id, { gstin: '08ABCDE1234F1Z5', notes: 'unchanged GSTIN re-sent by the form' })).status, 200);
});

test('state code: taken from the GSTIN, or set on its own for a client without one', async () => {
  const c = await mk({ name: 'Unregistered Mumbai Co', vertical: 'clinic', stateCode: '27', address: '14 Linking Road, Mumbai' });
  assert.equal(c.client.stateCode, '27'); assert.ok(!c.client.gstin);
  assert.equal((await edit(c.id, { stateCode: 29 })).json.client.stateCode, '29', 'stored as a two-digit string');
  assert.equal((await edit(c.id, { stateCode: '8' })).json.client.stateCode, '08');
  for (const bad of ['00', '39', '96', '98', 'RJ', '008', 'Rajasthan']) assert.equal((await edit(c.id, { stateCode: bad })).status, 400, `stateCode ${bad}`);
  for (const good of ['01', '38', '97', '99']) assert.equal((await edit(c.id, { stateCode: good })).status, 200, `stateCode ${good}`);
  assert.equal((await edit(c.id, { stateCode: '' })).json.client.stateCode, null, 'can be cleared while there is no GSTIN');

  const withGst = await edit(c.id, { gstin: GSTIN.rajasthan });
  assert.equal(withGst.json.client.stateCode, '08');
  const clash = await edit(c.id, { stateCode: '27' });
  assert.equal(clash.status, 400, 'a state that contradicts the GSTIN is refused'); assert.match(clash.json.error, /GSTIN/);
  assert.equal((await edit(c.id, { gstin: GSTIN.maharashtra, stateCode: '08' })).status, 400);
  assert.equal((await edit(c.id, { stateCode: '' })).json.client.stateCode, '08', 'with a GSTIN on file the state cannot be blanked');
  assert.equal((await edit(c.id, { gstin: GSTIN.maharashtra, stateCode: '27' })).json.client.stateCode, '27');
  const cleared = await edit(c.id, { gstin: '' });
  assert.equal(cleared.json.client.gstin, null); assert.equal(cleared.json.client.stateCode, '27', 'the state stays when the GSTIN is removed');
  assert.equal((await env.post('/api/admin/clients', { name: 'State Clash Co', gstin: GSTIN.rajasthan, stateCode: '27' }, ADMIN)).status, 400);
});

test('money and limit fields are stored as numbers or nothing, never as text', async () => {
  const c = await mk({ name: 'Numbers Co', vertical: 'clinic', tier: 'growth', status: 'active', monthlyOverride: '5000' });
  assert.strictEqual(c.client.monthlyOverride, 5000, 'text from a form becomes a number');
  const r = await edit(c.id, { overageOverride: ' 7.5 ', minuteCap: 250 });
  assert.strictEqual(r.json.client.overageOverride, 7.5); assert.strictEqual(r.json.client.minuteCap, 250);
  for (const k of ['monthlyOverride', 'overageOverride', 'minuteCap']) {
    for (const bad of ['', '  ', 'abc', '5,000', '1e3', true, false, [7000], { v: 1 }, -1, '-1']) {
      const x = await edit(c.id, { [k]: bad });
      assert.equal(x.status, 400, `${k}=${JSON.stringify(bad)} must be refused`); assert.match(x.json.error, new RegExp(k));
    }
  }
  const stored = await clients.getClient(c.id);
  assert.strictEqual(stored.monthlyOverride, 5000); assert.strictEqual(stored.overageOverride, 7.5);
  assert.strictEqual((await edit(c.id, { monthlyOverride: null })).json.client.monthlyOverride, null, 'null removes the special price');
  assert.strictEqual((await edit(c.id, { monthlyOverride: 0 })).json.client.monthlyOverride, 0);
  // A value saved as text before this check existed is repaired the next time the client is edited.
  await db.patch('clients', c.id, { monthlyOverride: '4500', minuteCap: '' });
  const healed = await edit(c.id, { notes: 'touch' });
  assert.strictEqual(healed.json.client.monthlyOverride, 4500); assert.strictEqual(healed.json.client.minuteCap, null);
});

test('the setup-fee month must be a month', async () => {
  const c = await mk({ name: 'Setup Month Co', vertical: 'clinic', setupBilledMonth: '2026-07' });
  assert.equal(c.client.setupBilledMonth, '2026-07');
  for (const bad of ['July 2026', '2026-13', '2026-7', '2026-00', '26-07', 202607, '2026-07-01', true]) assert.equal((await edit(c.id, { setupBilledMonth: bad })).status, 400, `setupBilledMonth ${bad}`);
  assert.equal((await edit(c.id, { setupBilledMonth: '2026-12' })).json.client.setupBilledMonth, '2026-12');
  assert.equal((await edit(c.id, { setupBilledMonth: null })).json.client.setupBilledMonth, null);
  assert.equal((await env.post('/api/admin/clients', { name: 'Setup Bad Co', setupBilledMonth: 'next month' }, ADMIN)).status, 400);
});

test('calling hours are whole hours that overlap the hours calls are allowed', async () => {
  const c = await mk({ name: 'Hours Lender Co', vertical: 'nbfc', tier: 'scale' }); // lenders may call 8:00 to 19:00
  const ok = await edit(c.id, { callWindow: { start: '10', end: 18, junk: 1 } });
  assert.deepEqual(ok.json.client.callWindow, { start: 10, end: 18 }, 'kept as two whole numbers');
  for (const bad of [{ start: 9.5, end: 18 }, { start: 9, end: 18.25 }, { start: 'nine', end: 18 }, { start: 18, end: 9 }, { start: 9, end: 9 }, { start: -1, end: 10 }, { start: 9, end: 25 }, { start: 9 }, [9, 18], 'nine to six', 9]) {
    assert.equal((await edit(c.id, { callWindow: bad })).status, 400, `callWindow ${JSON.stringify(bad)}`);
  }
  const never = await edit(c.id, { callWindow: { start: 19, end: 23 } });
  assert.equal(never.status, 400, 'hours in which no call may ever be placed are refused'); assert.match(never.json.error, /8:00/);
  assert.equal((await edit(c.id, { callWindow: { start: 18, end: 23 } })).status, 200, 'one shared hour is enough');
  await withEnv({ CALL_WINDOW_START: '9', CALL_WINDOW_END: '21' }, async () => {
    const shop = await mk({ name: 'Hours Shop Co', vertical: 'ecommerce' });
    assert.equal((await edit(shop.id, { callWindow: { start: 21, end: 24 } })).status, 400);
    assert.equal((await edit(shop.id, { callWindow: { start: 6, end: 10 } })).status, 200);
    assert.equal((await edit(shop.id, { vertical: 'nbfc', callWindow: { start: 19, end: 21 } })).status, 400, 'checked against the trade it is saved with');
  });
  assert.equal((await edit(c.id, { callWindow: null })).json.client.callWindow, null);
});

test('an edit writes only what it changes, so a key replaced in the meantime keeps working', async () => {
  const c = await mk({ name: 'Concurrent Edit Co', vertical: 'clinic', status: 'active' });
  const realGet = db.get;
  let armed = true, newKey = null;
  // The key is replaced after the edit has read the record and before it writes.
  db.get = async (...a) => { const r = await realGet(...a); if (armed && a[0] === 'clients' && a[1] === c.id) { armed = false; newKey = await clients.rotateKey(c.id); await db.patch('clients', c.id, { email: 'set-in-between@example.com' }); } return r; };
  try { await clients.updateClient(c.id, { notes: 'edited while the key was being replaced' }); } finally { db.get = realGet; }
  assert.ok(newKey);
  assert.equal((await env.get('/api/v1/me', { 'x-api-key': newKey })).status, 200, 'the new key still works after the edit');
  assert.equal((await env.get('/api/v1/me', c.h)).status, 401, 'and the old one stays dead');
  const now = await clients.getClient(c.id);
  assert.equal(now.notes, 'edited while the key was being replaced'); assert.equal(now.email, 'set-in-between@example.com', 'another edit made in between is kept too');
  const a = (await auditRows()).find((x) => x.action === 'client.update' && x.target === c.id && x.detail?.fields?.includes('notes'));
  assert.deepEqual(a.detail.fields, ['notes'], 'the log names what changed, not everything that was sent');
});

test('two requests creating the same client at once create it once', async () => {
  const made = await Promise.allSettled([1, 2, 3, 4].map(() => clients.createClient({ name: 'Race Created Co', vertical: 'clinic' })));
  const won = made.filter((r) => r.status === 'fulfilled');
  assert.equal(won.length, 1, 'exactly one succeeds');
  for (const r of made.filter((x) => x.status === 'rejected')) { assert.equal(r.reason.status, 400); assert.match(r.reason.message, /already exists/); }
  assert.equal((await env.get('/api/v1/me', { 'x-api-key': won[0].value.apiKey })).status, 200, 'and the key that was handed out is the one that works');
  const again = await env.post('/api/admin/clients', { name: 'Race Created Co' }, ADMIN);
  assert.equal(again.status, 400); assert.match(again.json.error, /already exists/);
});

let T; // a client with calls on record, shared by the client-API tests below
test('a client never sees what a call or a month costs the reseller', async () => {
  T = await mk({ name: 'Tenant View Clinic', vertical: 'clinic', tier: 'growth', status: 'active' });
  const placed = await env.post('/api/v1/calls', { agent: 'appointment', to_number: '9829031001', variables: { customer_name: 'Asha', expert: 'Dr Rao', date: 'kal', time: '11' } }, T.h);
  assert.ok(placed.json.ok, placed.text);
  await hook(T.id, 'appointment', bolnaEvent({ id: placed.json.callId, total_cost: 3.2, telephony_data: { call_type: 'outbound', to_number: '+919829031001' }, transcript: 'assistant: confirm?\nuser: mujhe manager se baat karni hai' }));
  const inbound = await hook(T.id, 'receptionist', bolnaEvent({ total_cost: 4.1, telephony_data: { call_type: 'inbound', from_number: '+919829031002', to_number: '+911400000009' }, transcript: 'assistant: Namaste\nuser: appointment chahiye, urgent hai aaj hi' }));
  assert.ok(inbound.json.ok, inbound.text);
  await env.post('/api/v1/campaigns', { name: 'Recall', agent: 'recall_reminder', contacts: [{ to: '+919829031003', vars: { customer_name: 'Om', reason: 'check-up' } }] }, T.h);
  assert.equal((await db.get('calls', `bolna:${placed.json.callId}`)).costEstimate, 3.2, 'the cost is on record for the reseller');

  const SECRET = /economics|marginPct|lowMargin|profit|cogs|costEstimate/i;
  const paths = ['/api/v1/me', '/api/v1/stats', '/api/v1/agents', '/api/v1/calls', `/api/v1/calls/bolna/${placed.json.callId}`, '/api/v1/followups', '/api/v1/campaigns', '/api/v1/leads', '/api/v1/usage', '/api/v1/invoices', '/api/v1/suppression'];
  for (const p of paths) {
    const r = await env.get(p, T.h);
    assert.equal(r.status, 200, p); assert.doesNotMatch(r.text, SECRET, `${p} shows the reseller's cost or margin to the client`);
  }
  const ex = await env.post('/api/v1/privacy/export', { number: '9829031001' }, T.h);
  assert.equal(ex.json.data.calls.length, 1); assert.doesNotMatch(ex.text, SECRET);
  const q = (await env.get('/api/v1/followups', T.h)).json.followups[0];
  assert.doesNotMatch((await env.post(`/api/v1/calls/${q.engine}/${q.callId}/followup`, { note: 'called back' }, T.h)).text, SECRET);

  const mine = await env.get('/api/v1/stats', T.h);
  assert.equal(mine.json.invoice.total, 18880, 'the client still sees its own bill'); assert.equal(mine.json.completed, 2);
  const asAdmin = { ...ADMIN, 'x-client-id': T.id };
  assert.ok((await env.get('/api/v1/stats', asAdmin)).json.invoice.economics.marginPct > 0, 'the reseller still sees its margin');
  assert.equal((await env.get(`/api/v1/calls/bolna/${placed.json.callId}`, asAdmin)).json.call.costEstimate, 3.2);
  assert.ok((await env.get('/api/v1/calls', asAdmin)).json.calls.some((c) => c.costEstimate === 3.2));
});

test('paging values that are not whole numbers get a clear 400, on every list', async () => {
  for (const q of ['offset=-1', 'offset=2.5', 'offset=abc', 'offset=99999999999999999999', 'offset=1e3', 'limit=0', 'limit=-5', 'limit=2.5', 'limit=ten', 'limit=1&limit=2']) {
    const r = await env.get(`/api/v1/calls?${q}`, T.h);
    assert.equal(r.status, 400, `${q} -> ${r.status} ${r.text}`); assert.equal(r.json.ok, false); assert.match(r.json.error, new RegExp(q.split('=')[0]));
  }
  for (const p of ['/api/v1/followups', '/api/v1/leads', '/api/v1/suppression']) assert.equal((await env.get(`${p}?limit=-3`, T.h)).status, 400, p);
  const camp = (await env.get('/api/v1/campaigns', T.h)).json.campaigns[0];
  assert.equal((await env.get(`/api/v1/campaigns/${camp.id}?limit=x`, T.h)).status, 400);
  assert.equal((await env.get(`/api/v1/campaigns/${camp.id}?limit=1`, T.h)).json.contacts.length, 1);
  const page = await env.get('/api/v1/calls?limit=1&offset=1', T.h);
  assert.equal(page.status, 200); assert.equal(page.json.calls.length, 1);
  assert.equal((await env.get('/api/v1/calls?limit=1&offset=5000', T.h)).json.calls.length, 0);
  assert.equal((await env.get('/api/v1/calls?limit=999999&offset=', T.h)).status, 200, 'a limit above the maximum is cut to the maximum, as before');
});

test('the callback list says how many are waiting in all, even when it is cut short', async () => {
  const at = new Date().toISOString();
  for (let i = 0; i < 5; i++) await db.put('calls', `bolna:queue-${T.id}-${i}`, { clientId: T.id, engine: 'bolna', callId: `queue-${T.id}-${i}`, customer: `+91982903200${i}`, status: 'completed', followUp: 'open', followUpReason: 'Message taken', at });
  const all = await env.get('/api/v1/followups', T.h);
  assert.equal(all.json.total, all.json.followups.length); assert.ok(all.json.total >= 5);
  const cut = await env.get('/api/v1/followups?limit=2', T.h);
  assert.equal(cut.json.followups.length, 2); assert.equal(cut.json.total, all.json.total, 'the total counts everyone waiting');
  const other = await mk({ name: 'Empty Queue Co', vertical: 'clinic' });
  assert.equal((await env.get('/api/v1/followups', other.h)).json.total, 0);
});

test('a callback already marked as handled cannot be marked again', async () => {
  const path = `/api/v1/calls/bolna/queue-${T.id}-0/followup`;
  const first = await env.post(path, { note: 'Spoke to her, booked for Friday' }, T.h);
  assert.equal(first.status, 200); assert.equal(first.json.call.followUpBy, `client:${T.id}`);
  const second = await env.post(path, { note: 'me too' }, { ...ADMIN, 'x-client-id': T.id });
  assert.equal(second.status, 409); assert.equal(second.json.ok, false); assert.match(second.json.error, /already/i);
  const kept = await db.get('calls', `bolna:queue-${T.id}-0`);
  assert.equal(kept.followUpBy, `client:${T.id}`, 'who handled it is kept'); assert.equal(kept.followUpNote, 'Spoke to her, booked for Friday'); assert.equal(kept.followUpAt, first.json.call.followUpAt);
  await db.put('calls', `bolna:plain-${T.id}`, { clientId: T.id, engine: 'bolna', callId: `plain-${T.id}`, customer: '+919829032099', status: 'completed', followUp: null, at: new Date().toISOString() });
  assert.equal((await env.post(`/api/v1/calls/bolna/plain-${T.id}/followup`, {}, T.h)).status, 400, 'a call that never needed a callback is still a 400');
});

test('do-not-call and privacy requests are refused unless they name a real phone number', async () => {
  const uncaptured = `bolna:nocli-${T.id}`;
  await db.put('calls', uncaptured, { clientId: T.id, engine: 'bolna', callId: `nocli-${T.id}`, customer: '', status: 'completed', transcript: 'user: hello', at: new Date().toISOString() });
  const before = (await env.get('/api/v1/suppression', T.h)).json.suppression.length;
  for (const number of ['abc', 'not a number', '12345', '+', '  ', '98290-3100', '00000000000000000000', {}, []]) {
    for (const path of ['/api/v1/optout', '/api/v1/privacy/export', '/api/v1/privacy/erase']) {
      const r = await env.post(path, { number }, T.h);
      assert.equal(r.status, 400, `${path} ${JSON.stringify(number)} -> ${r.status} ${r.text}`); assert.equal(r.json.ok, false); assert.match(r.json.error, /phone number/i);
    }
    assert.equal((await env.post('/optout', { number, client_id: T.id }, ADMIN)).status, 400, `older /optout ${JSON.stringify(number)}`);
  }
  assert.ok(await db.get('calls', uncaptured), 'a garbage erase request must not wipe calls that have no number on record');
  assert.equal((await env.get('/api/v1/suppression', T.h)).json.suppression.length, before, 'nothing was added to the do-not-call list');
  assert.equal((await env.post('/api/v1/consent', { number: 'abc', ref: 'form-9' }, T.h)).status, 400);

  const ok = await env.post('/api/v1/optout', { number: '98290 31009', reason: 'asked at the counter' }, T.h);
  assert.equal(ok.status, 200); assert.equal(ok.json.suppressed.number, '+919829031009');
  assert.equal((await env.post('/optout', { number: '+919829031010', client_id: T.id }, ADMIN)).json.suppressed.number, '+919829031010');
  assert.equal((await env.post('/api/v1/calls', { agent: 'feedback', to_number: '9829031009', variables: { customer_name: 'Om' } }, T.h)).json.code, 'SUPPRESSED');
  assert.equal((await env.post('/api/v1/privacy/erase', { number: '9829031001' }, T.h)).json.erased.calls, 1);
});

test('every change made through the client API is in the activity log, with who made it', async () => {
  const n = '+919829031044';
  await env.post('/api/v1/consent', { number: n, ref: 'optin-44', purpose: 'reactivation' }, T.h);
  await env.post('/api/v1/privacy/export', { number: n }, { ...ADMIN, 'x-client-id': T.id });
  await env.post('/calls/outbound', { client_id: T.id, agent: 'feedback', to_number: '+919829031045', variables: { customer_name: 'Lata' } }, ADMIN);
  const placed = await env.post('/api/v1/calls', { agent: 'feedback', to_number: '+919829031046', variables: { customer_name: 'Ila' } }, T.h);
  const own = await env.patch('/api/v1/me/profile', { hours: 'Mon-Sat 8am-8pm' }, T.h);
  assert.equal(own.json.client.hasApiKey, true); assert.equal(own.json.client.apiKeyHash, undefined); assert.equal(own.json.client.planChange, undefined);
  const rows = (await auditRows()).filter((a) => String(a.target || '').startsWith(T.id));
  const has = (action, actor) => rows.find((a) => a.action === action && a.actor === actor);
  assert.ok(has('consent.add', `client:${T.id}`), 'consent recorded');
  assert.ok(has('followup.done', `client:${T.id}`), 'callback marked as handled');
  assert.ok(has('suppression.add', `client:${T.id}`), 'number blocked through /api/v1/optout');
  assert.ok(has('suppression.add', 'admin'), 'number blocked through the older /optout');
  assert.ok(has('privacy.export', 'admin'), 'export of a person\'s data');
  assert.ok(has('privacy.erase', `client:${T.id}`));
  assert.ok(has('call.place', 'admin'), 'call placed through the older endpoint');
  assert.ok(rows.some((a) => a.action === 'call.place' && a.actor === `client:${T.id}` && a.target.endsWith(placed.json.callId)));
  assert.ok(has('client.update', `client:${T.id}`), 'the client edited its own business facts');
  assert.doesNotMatch(JSON.stringify(rows), /\+9198290310\d\d/, 'full phone numbers are never written to the log');
  const done = async () => (await auditRows()).filter((a) => ['call.place', 'suppression.add'].includes(a.action)).length;
  const refused = await done();
  await env.post('/api/v1/calls', { agent: 'feedback', to_number: '123' }, T.h);
  await env.post('/api/v1/optout', { number: 'abc' }, T.h);
  assert.equal(await done(), refused, 'a refused request is not logged as a call placed or a number blocked');
});

test('the older billing endpoints answer with ok, and keep everything they returned before', async () => {
  const all = await env.get('/billing', ADMIN);
  assert.equal(all.json.ok, true); assert.ok(all.json.mrr > 0); assert.ok(Array.isArray(all.json.invoices));
  const one = await env.get('/billing/demo-realtors', ADMIN);
  assert.equal(one.json.ok, true); assert.equal(one.json.tier, 'Growth'); assert.equal(one.json.clientId, 'demo-realtors');
  const none = await env.get('/billing/ghost', ADMIN);
  assert.equal(none.status, 404); assert.equal(none.json.ok, false); assert.match(none.json.error, /ghost/);
});

test('rate limits follow the API key, not the address', async () => {
  const a = await mk({ name: 'Rate Limit A', vertical: 'clinic', status: 'active' });
  const b = await mk({ name: 'Rate Limit B', vertical: 'clinic', status: 'active' });
  await withEnv({ RATE_LIMIT_PER_MIN: '3' }, async () => {
    resetRateLimits();
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await env.get('/api/v1/me', a.h)).status);
    assert.deepEqual(codes, [200, 200, 200, 429, 429], 'one key, one allowance');
    assert.equal((await env.get('/api/v1/me', b.h)).status, 200, 'another client at the same address has its own');
    assert.equal((await env.get('/api/v1/me', { authorization: `Bearer ${b.h['x-api-key']}` })).headers.get('x-ratelimit-remaining'), '1', 'however the key is sent');
    assert.equal((await env.get('/api/admin/clients', ADMIN)).status, 200);
    const { rateKey } = await import('../src/middleware.js');
    const counted = rateKey({ header: (h) => (h === 'x-api-key' ? a.h['x-api-key'] : undefined), ip: '203.0.113.9' });
    assert.ok(!counted.includes(a.h['x-api-key']) && !counted.includes(a.h['x-api-key'].slice(5, 15)), 'only a hash of the key is kept');
    assert.equal(rateKey({ header: () => undefined, ip: '203.0.113.9' }), 'ip:203.0.113.9');

    // Trying keys is still capped per address, however many different keys are tried.
    resetRateLimits();
    const guesses = [];
    for (let i = 0; i < 5; i++) guesses.push((await env.get('/api/v1/me', { 'x-api-key': `tcck_${String(i).padStart(32, 'x')}` })).status);
    assert.deepEqual(guesses, [401, 401, 401, 429, 429]);
    resetRateLimits();
    const admin = [];
    for (let i = 0; i < 5; i++) admin.push((await env.get('/api/admin/overview', { 'x-api-key': `guess-${i}` })).status);
    assert.deepEqual(admin, [401, 401, 401, 429, 429]);
    resetRateLimits();
    const none = [];
    for (let i = 0; i < 5; i++) none.push((await env.get('/api/v1/me')).status);
    assert.deepEqual(none, [401, 401, 401, 429, 429], 'no key at all: counted by address');
  });
  resetRateLimits();
});

test('the access log keeps the whole path and never the query string', async () => {
  const lines = [];
  const realLog = console.log;
  console.log = (s) => { try { lines.push(JSON.parse(s)); } catch { /* not a log line */ } };
  try {
    await withEnv({ LOG_LEVEL: 'info' }, async () => {
      await env.get('/api/v1/me?secret=1', T.h);
      await env.get('/api/admin/clients', ADMIN);
      await hook(T.id, 'receptionist', bolnaEvent({ status: 'ringing' }));
      await env.get('/health?x=1');
      await new Promise((r) => setTimeout(r, 50));
    });
  } finally { console.log = realLog; }
  const http = lines.filter((l) => l.scope === 'http').map((l) => l.msg);
  assert.ok(http.includes('GET /api/v1/me 200'), http.join(' | '));
  assert.ok(http.includes('GET /api/admin/clients 200')); assert.ok(http.includes('POST /webhooks/bolna 200'));
  assert.ok(!http.some((m) => /[?]|token=|secret/.test(m)), 'no query strings'); assert.ok(!http.some((m) => m.includes('/health')));
});

test('a request the server cannot read is answered with the right 4xx, not 500', async () => {
  const badCharset = await env.call('POST', '/api/v1/calls', { raw: '{}', headers: { ...T.h, 'content-type': 'application/json; charset=latin9' } });
  assert.equal(badCharset.status, 415, badCharset.text); assert.equal(badCharset.json.ok, false); assert.match(badCharset.json.error, /UTF-8/);
  const badEncoding = await env.call('POST', '/api/admin/clients', { raw: '{}', headers: { ...ADMIN, 'content-type': 'application/json', 'content-encoding': 'nope' } });
  assert.equal(badEncoding.status, 415, badEncoding.text); assert.equal(badEncoding.json.ok, false);
  assert.equal((await env.get('/api/v1/calls/bolna/%E0%A4%A', T.h)).status, 400, 'an address that cannot be decoded');
  const onHook = await env.call('POST', `/webhooks/bolna?client_id=tcc&agent=receptionist&token=${bolna.webhookToken('tcc', 'receptionist')}`, { raw: '{}', headers: { 'content-type': 'application/json; charset=latin9' } });
  assert.equal(onHook.status, 200, 'a webhook body that can never be read is acknowledged, so the sender stops retrying'); assert.equal(onHook.json.ok, false);
  assert.equal((await env.call('POST', '/api/v1/calls', { raw: '{nope', headers: { ...T.h, 'content-type': 'application/json' } })).status, 400);
});

test('a webhook that fails on our side is answered 5xx so the sender tries again', async () => {
  const body = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_x', reference_id: 'TCC/26-27/9999' } } } });
  const realList = db.list, realGet = db.get;
  const down = (real) => async (coll, ...rest) => { if (coll === 'invoices') throw new Error('storage is down'); return real(coll, ...rest); };
  db.list = down(realList); db.get = down(realGet);
  try {
    await withEnv({ RAZORPAY_WEBHOOK_SECRET: 'rzp-test' }, async () => {
      const r = await env.call('POST', '/webhooks/razorpay', { raw: body, headers: { 'content-type': 'application/json', 'x-razorpay-signature': hmac('rzp-test', body) } });
      assert.equal(r.status, 500); assert.equal(r.json.ok, false); assert.doesNotMatch(r.text, /storage is down/, 'the reason stays in our log');
    });
  } finally { db.list = realList; db.get = realGet; }
});

test('the website "call me now" demo gives the assistant a value for every blank in its script', async () => {
  const { demoVars } = await import('../src/routes/public.js');
  const tcc = await clients.getClient('tcc');
  for (const key of Object.keys(ARCHETYPES)) {
    const spec = buildAgentSpec(tcc, key);
    const vars = demoVars(spec, { name: 'Asha' });
    assert.deepEqual(Object.keys(vars).sort(), [...spec.vars].sort(), key);
    for (const [k, v] of Object.entries(vars)) assert.ok(typeof v === 'string' && v.trim().length > 1, `${key}: {${k}} would be spoken empty`);
  }
  assert.equal(demoVars(buildAgentSpec(tcc, 'lead_qualify'), { name: 'Asha' }).customer_name, 'Asha');
  await withEnv({ SITE_DEMO_CALLS: 'true' }, async () => {
    resetRateLimits();
    const r = await env.post('/api/public/lead', { name: 'Asha', phone: '9829031077', consent: true, callMe: true });
    assert.equal(r.status, 201, r.text); assert.equal(r.json.calling, true);
    const [call] = await db.list('calls', { where: { clientId: 'tcc', to: '+919829031077' } });
    assert.equal(call.source, 'website'); assert.equal(call.agentKey, 'lead_qualify');
    assert.ok((await auditRows()).some((a) => a.actor === 'website' && a.action === 'lead.create' && a.target === r.json.id && a.detail?.demoCall === true));
  });
  resetRateLimits();
});

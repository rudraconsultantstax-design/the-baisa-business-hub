// What the voice engine's own AI is asked about each finished call, and what is done with its answers.
// The Bolna cases talk to a local stand-in on 127.0.0.1 that keeps agents and questions the way its documentation
// describes them (GET /dispositions/?agent_id=, POST /dispositions/bulk, PUT /dispositions/:id). No real account.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, db, ADMIN } from './helpers.js';
import * as clients from '../src/services/clients.js';
import * as bolna from '../src/engines/bolna.js';
import * as eleven from '../src/engines/elevenlabs.js';
import { ARCHETYPES, VERTICALS, agentKeysFor, buildAgentSpec } from '../src/verticals/index.js';
import { QUESTIONS } from '../src/verticals/questions.js';
import { optOutSignal } from '../src/services/compliance.js';
import { analyzeCall, flattenExtracted, pickName } from '../src/services/analysis.js';
import { engineSilentNotice } from '../src/services/stats.js';
import { processCallEvent } from '../src/services/events.js';
import { sent as alerts } from '../src/integrations/notify.js';

const env = await boot();
test.after(() => env.close());
const withEnv = async (vars, fn) => { const old = {}; for (const k in vars) { old[k] = process.env[k]; process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k in old) if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } };

const open = async (name) => { const r = await env.post('/api/admin/clients', { name, vertical: 'clinic', tier: 'reception', status: 'active' }, ADMIN); assert.equal(r.status, 201, r.text); return r.json; };

async function bolnaStandIn() {
  const st = { agents: new Map(), questions: [], seen: [], failQuestions: false, hangQuestions: false, slow: 0 };
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', async () => {
    if (st.slow) await new Promise((r) => setTimeout(r, st.slow));
    const url = new URL(req.url, 'http://x'), body = b ? JSON.parse(b) : null;
    const send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    st.seen.push({ method: req.method, path: url.pathname, body });
    if (url.pathname.startsWith('/dispositions') && st.hangQuestions) return; // never answered
    if (url.pathname.startsWith('/dispositions') && st.failQuestions) return send(404, { message: 'not found' });
    if (req.method === 'POST' && url.pathname === '/v2/agent') { const id = `agt-${st.agents.size + 1}`; st.agents.set(id, body); return send(200, { agent_id: id }); }
    if (req.method === 'PUT' && url.pathname.startsWith('/v2/agent/')) { const id = url.pathname.split('/').pop(); if (!st.agents.has(id)) return send(404, {}); st.agents.set(id, body); return send(200, {}); }
    if (req.method === 'GET' && url.pathname === '/dispositions/') return send(200, st.questions.filter((q) => q.agent_ids.includes(url.searchParams.get('agent_id'))));
    if (req.method === 'POST' && url.pathname === '/dispositions/bulk') { const ids = body.dispositions.map((d) => { const id = `q-${st.questions.length + 1}`; st.questions.push({ ...d, id, agent_ids: [body.agent_id] }); return id; }); return send(200, { ids }); }
    if (req.method === 'PUT' && url.pathname.startsWith('/dispositions/')) { Object.assign(st.questions.find((q) => q.id === url.pathname.split('/').pop()), body); return send(200, {}); }
    return send(404, {});
  }); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  st.live = { DRY_RUN: 'false', BOLNA_API_KEY: 'test-key', BOLNA_BASE_URL: `http://127.0.0.1:${srv.address().port}` };
  st.closeOpen = () => srv.closeAllConnections();
  st.close = () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); });
  return st;
}

test('every field an assistant is told to capture is a question both engines are asked', () => {
  for (const [key, a] of Object.entries(ARCHETYPES)) for (const c of a.capture) assert.ok(QUESTIONS[c.split(' ')[0]], `${key}: ${c} has a question`);
  for (const v of Object.keys(VERTICALS)) for (const k of agentKeysFor({ vertical: v })) {
    const spec = buildAgentSpec({ name: 'Acme', vertical: v }, k);
    const asked = bolna.extractions(spec);
    assert.deepEqual(asked.map((q) => q.name), spec.extract, `${v}/${k}: Bolna`);
    assert.deepEqual(Object.keys(eleven.buildBody(spec).platform_settings.data_collection), spec.extract.slice(0, 25), `${v}/${k}: ElevenLabs`);
    for (const q of asked) { // what Bolna's documentation requires of a question
      assert.ok(q.question.length > 10 && (q.is_objective || q.is_subjective), q.name);
      if (q.is_objective) assert.ok(q.objective_options.length >= 2 && q.objective_options.every((o) => typeof o.value === 'string' && o.value && o.condition), q.name);
    }
    const out = asked.find((q) => q.name === 'opt_out');
    assert.deepEqual(out.objective_options.map((o) => o.value), ['true', 'unsure', 'false']);
    assert.match(out.question, /any language/);
    assert.match(eleven.buildBody(spec).platform_settings.data_collection.opt_out.description, /"unsure"/);
  }
});

test('Bolna: a new assistant gets its questions, nothing is sent twice, a change is sent, and the owner\'s own questions stay', async () => {
  const st = await bolnaStandIn();
  try {
    await withEnv(st.live, async () => {
      const { client } = await open('Round Five Clinic');
      const agents = await clients.listAgents(client.id);
      assert.ok(agents.length >= 1 && agents.every((a) => st.agents.has(a.engineAgentId)));
      for (const a of agents) {
        const mine = st.questions.filter((q) => q.agent_ids.includes(a.engineAgentId));
        assert.deepEqual(mine.map((q) => q.name), buildAgentSpec(await clients.getClient(client.id), a.key).extract, a.key);
        assert.ok(mine.every((q) => q.category === bolna.EXTRACTION_CATEGORY && !('min_duration_s' in q)), 'one category, and no minimum length: a "stop calling" call is a short one');
      }
      st.seen.length = 0;
      assert.ok((await clients.provisionAgents(client.id)).every((r) => r.action === 'unchanged'));
      assert.equal(st.seen.length, 0, 'nothing changed, nothing sent');
      // The owner adds a question in Bolna's dashboard and somebody edits one of ours there.
      const id = agents[0].engineAgentId;
      st.questions.push({ id: 'own-1', name: 'Budget', category: 'My own', question: 'How much?', is_subjective: true, is_objective: false, agent_ids: [id] });
      st.questions.find((q) => q.agent_ids.includes(id) && q.name === 'opt_out').question = 'changed by hand';
      await env.patch(`/api/admin/clients/${client.id}`, { profile: { hours: 'Sunday closed' } }, ADMIN);
      const after = st.questions.filter((q) => q.agent_ids.includes(id));
      assert.equal(after.find((q) => q.name === 'opt_out').question, QUESTIONS.opt_out.ask, 'ours is put right');
      assert.equal(after.find((q) => q.id === 'own-1').question, 'How much?', 'theirs is left alone');
      assert.equal(after.length, buildAgentSpec(await clients.getClient(client.id), agents[0].key).extract.length + 1, 'and none is there twice');
    });
  } finally { await st.close(); }
});

test('Bolna: failed initialization keeps the assistant and waits for reviewed questions before recovery', async () => {
  const st = await bolnaStandIn();
  try {
    await withEnv(st.live, async () => {
      st.failQuestions = true;
      const { client } = await open('Round Five Half Done');
      const agents = await clients.listAgents(client.id), made = st.agents.size;
      assert.ok(made >= 1 && agents.length === made && agents.every((a) => st.agents.has(a.engineAgentId)), 'the ids are kept');
      const again = await clients.provisionAgents(client.id);
      assert.ok(again.every((r) => r.action === 'error' && /Bolna Call result needs review/.test(r.error)), JSON.stringify(again));
      assert.equal(st.agents.size, made, 'no second assistant while it fails');
      assert.equal((await db.get('clients', client.id)).assistantsNeedUpdate ?? null, true, 'the account is marked');
      st.failQuestions = false;
      // An empty read on an existing assistant must never authorize another bulk create.
      const held = await clients.provisionAgents(client.id);
      assert.ok(held.every((r) => r.incomplete && /empty inventory/.test(r.error)));
      assert.equal(st.seen.some((r) => r.path === '/dispositions/bulk'), false);
      assert.equal(st.agents.size, made);
      // Simulate operator reconciliation in this local fixture, then verify the next sync.
      const profile = await clients.getClient(client.id);
      for (const a of agents) {
        const fields = bolna.extractions(buildAgentSpec(profile, a.key));
        for (const field of fields) st.questions.push({
          ...field, category: bolna.EXTRACTION_CATEGORY, id: 'restored-' + st.questions.length, agent_ids: [a.engineAgentId],
        });
      }
      const done = await clients.provisionAgents(client.id);
      assert.ok(done.every((r) => r.action === 'updated'), JSON.stringify(done));
      assert.equal(st.agents.size, made);
      assert.ok(st.questions.length > 0);
      assert.equal((await db.get('clients', client.id)).assistantsNeedUpdate ?? null, null, 'and the mark goes');
      assert.ok((await clients.provisionAgents(client.id)).every((r) => r.action === 'unchanged'));
      // The same on an update: the new script is on the engine but its questions failed. Going back to the earlier
      // details must send them again, not call it "unchanged".
      const hours = async (h) => (await env.patch(`/api/admin/clients/${client.id}`, { profile: { hours: h } }, ADMIN)).json;
      await hours('Mon to Sat, 10 to 6');
      st.failQuestions = true;
      const partly = await hours('Mon to Fri, 9 to 5');
      assert.deepEqual([partly.assistants, partly.assistantsNeedUpdate, partly.client.assistantsNeedUpdateWhy], ['partly', true, 'questions']);
      assert.match(partly.note, /calls from now on use the new details\. Only the questions/, 'the script did arrive, and the answer says so');
      const told = alerts.filter((a) => a.message.startsWith('Round Five Half Done')).length;
      await hours('Mon to Fri, 9 to 4');
      assert.equal(alerts.filter((a) => a.message.startsWith('Round Five Half Done')).length, told, 'the team hears it once, not with every save');
      st.failQuestions = false;
      assert.equal((await hours('Mon to Sat, 10 to 6')).assistants, 'updated');
      assert.ok([...st.agents.values()].some((b) => JSON.stringify(b).includes('Mon to Sat, 10 to 6')) && ![...st.agents.values()].some((b) => JSON.stringify(b).includes('Mon to Fri')));
    });
  } finally { await st.close(); }
});

const bolnaSays = (answers) => ({ 'Call result': Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, { subjective: typeof v === 'object' ? v.text ?? null : null, objective: typeof v === 'object' ? v.pick ?? null : v, confidence: v?.confidence ?? 0.9, confidence_label: 'High', reasoning_objective: 'because the customer said so', reasoning_subjective: null, validation: null, status: 'completed', status_reason: null }])) });

test('the engine\'s answer about being called again: yes blocks, in doubt goes to a person, no decides nothing', () => {
  const quiet = 'assistant: Namaste\nuser: accha theek hai';
  for (const [name, yes, unsure, no] of [
    ['Bolna', bolnaSays({ opt_out: 'true' }), bolnaSays({ opt_out: 'unsure' }), bolnaSays({ opt_out: 'false' })],
    ['ElevenLabs', { opt_out: { value: 'true', rationale: 'x' } }, { opt_out: { value: 'unsure' } }, { opt_out: { value: 'false' } }],
    ['flat', { opt_out: true }, { opt_out: 'unsure' }, { opt_out: false }],
  ]) {
    assert.deepEqual(optOutSignal({ transcript: quiet, extracted: yes }), { optOut: true, unsure: null }, `${name}: yes`);
    assert.deepEqual(optOutSignal({ transcript: quiet, extracted: unsure }), { optOut: false, unsure: 'stop' }, `${name}: unsure`);
    assert.deepEqual(optOutSignal({ transcript: quiet, extracted: no }), { optOut: false, unsure: null }, `${name}: no`);
    // A "no" from the engine never overrules the person's own words.
    assert.equal(optOutSignal({ transcript: 'user: stop calling me', extracted: no }).optOut, true, `${name}: the words win`);
    assert.equal(optOutSignal({ transcript: 'user: stop calling me', extracted: unsure }).optOut, true, `${name}: the words win over a doubt`);
  }
  assert.deepEqual(optOutSignal({ transcript: quiet, extracted: bolnaSays({ opt_out: { pick: 'true', confidence: 0.3 } }) }), { optOut: false, unsure: 'stop' }, 'a yes the engine hardly believes itself is for a person');
  // The engine heard a limit where the rules read a plain refusal: a person decides, unless the words are final.
  for (const l of ['before 10 am dont call please i drop kids and all after that any time is fine', 'loan ke liye mat phone karna par meri purani FD ka kuch ho to zarur batana', 'मंगलवार को दुकान बंद रहती है उस दिन फोन मत करना बुधवार को करना']) {
    assert.deepEqual(optOutSignal({ transcript: `user: ${l}`, extracted: { opt_out: { value: 'unsure' } } }), { optOut: false, unsure: 'stop' }, l);
  }
  for (const l of ['do not call me again', 'mujhe dobara call mat karna', 'mera number hata do', 'I withdraw my consent', 'call karna band karo', 'never call me']) assert.equal(optOutSignal({ transcript: `user: ${l}`, extracted: { opt_out: { value: 'unsure' } } }).optOut, true, l);
  const skipped = bolnaSays({ opt_out: { pick: null, confidence: 0 } });
  assert.deepEqual(optOutSignal({ transcript: quiet, extracted: skipped }), { optOut: false, unsure: null }, 'a question that was not answered says nothing');
  assert.equal(optOutSignal({ transcript: 'user: stop calling me', extracted: skipped }).optOut, true);
  assert.equal(optOutSignal({ extracted: { opt_out: { value: 'false', rationale: 'true to form, the customer was polite' } } }).optOut, false, 'the reasoning is not an answer');
});

test('Bolna\'s answers reach the result of the call: the picked option or the free text, never the reasoning', () => {
  const extracted = bolnaSays({ needs_human: 'true', name: { text: 'Ramesh' }, callback_time: { text: '' }, promised_pay_date: { text: '28 December' }, comment: { text: 'null' } });
  const flat = flattenExtracted(extracted);
  assert.deepEqual(flat, { needs_human: 'true', name: 'Ramesh', promised_pay_date: '28 December' });
  const a = analyzeCall({ transcript: 'user: main 28 ko de dunga', seconds: 40, agentKey: 'payment_reminder', extracted });
  assert.equal(a.outcome, analyzeCall({ transcript: 'user: main 28 ko de dunga', seconds: 40, agentKey: 'payment_reminder', extracted: { needs_human: { value: 'true' }, promised_pay_date: { value: '28 December' } } }).outcome, 'the two engines are read alike');
});

test('the id of a new assistant is on record before its questions are set up, so a run that is cut off makes no second one', async () => {
  const st = await bolnaStandIn();
  try {
    await withEnv(st.live, async () => {
      st.hangQuestions = true;
      const { client } = await clients.createClient({ name: 'Round Five Cut Off', vertical: 'clinic', tier: 'reception', status: 'active' });
      const cut = clients.provisionAgents(client.id); cut.catch(() => {});
      for (let i = 0; i < 100 && !(await clients.listAgents(client.id)).length; i++) await new Promise((r) => setTimeout(r, 20));
      const [first] = await clients.listAgents(client.id);
      assert.ok(st.agents.has(first?.engineAgentId), 'on record while the questions still hang');
      assert.equal(first.version, 'incomplete', 'and marked as not finished');
      st.hangQuestions = false;
      st.closeOpen();
      await cut;
      await clients.provisionAgents(client.id);
      assert.equal(st.agents.size, (await clients.listAgents(client.id)).length);
    });
  } finally { await st.close(); }
});

test('two updates at once: no assistant and no question is made twice', async () => {
  const st = await bolnaStandIn();
  try {
    await withEnv(st.live, async () => {
      st.slow = 15;
      const { client } = await clients.createClient({ name: 'Round Five Two Saves', vertical: 'clinic', tier: 'growth', status: 'active' });
      await Promise.all([clients.provisionAgents(client.id), clients.provisionAgents(client.id), clients.syncAssistants(client.id)]);
      const agents = await clients.listAgents(client.id);
      assert.equal(st.agents.size, agents.length, 'one assistant each');
      const twice = st.questions.map((q) => `${q.agent_ids[0]}:${q.name}`).filter((k, i, all) => all.indexOf(k) !== i);
      assert.deepEqual(twice, []);
      // Never rewrite duplicates automatically, even if both copies have stale wording.
      const one = st.questions.find((q) => q.name === 'opt_out');
      one.question = 'old wording'; st.questions.push({ ...one, id: 'copy-1' });
      st.seen.length = 0;
      const blocked = await clients.provisionAgents(client.id, { force: true });
      assert.ok(blocked.some((r) => r.incomplete && /duplicate/.test(r.error)));
      assert.equal(st.seen.some((r) => r.path.startsWith('/dispositions') && r.method !== 'GET'), false);
      assert.equal(one.question, 'old wording');
      assert.equal(st.questions.at(-1).question, 'old wording');
      // Only the fixture owner removes the duplicate. A later sync may update the single original.
      st.questions.pop();
      const fixed = await clients.provisionAgents(client.id);
      assert.ok(fixed.some((r) => r.action === 'updated'));
      assert.equal(one.question, QUESTIONS.opt_out.ask);
      assert.equal(st.seen.filter((r) => r.path.startsWith('/dispositions') && r.method === 'PUT').length, 1);
      await assert.rejects(clients.provisionAgents('no-such-client'), /unknown client/);
      assert.ok((await clients.provisionAgents(client.id)).every((r) => r.action === 'unchanged'), 'a failed run does not block the next');
    });
  } finally { await st.close(); }
});

test('after an update of the service, accounts whose assistants are from the version before are marked and the team is told once', async () => {
  const st = await bolnaStandIn();
  try {
    await withEnv(st.live, async () => {
      const { client } = await open('Round Five Older Install');
      const other = (await open('Round Five Current')).client;
      assert.ok(!(await clients.findOutdatedAssistants()).some((c) => [client.id, other.id].includes(c.id)), 'fresh ones are not behind');
      // As the earlier version left them: no questions at the engine, another fingerprint on record.
      const [a] = await clients.listAgents(client.id);
      await db.patch('agents', clients.agentDocId(client.id, a.key), { version: 'fromv2000000' });
      st.seen.length = 0;
      const seen = alerts.length;
      assert.deepEqual((await clients.findOutdatedAssistants({ mark: false })).filter((c) => [client.id, other.id].includes(c.id)).map((c) => c.id), [client.id]);
      assert.equal((await db.get('clients', client.id)).assistantsNeedUpdate ?? null, null, 'only looking marks nothing');
      await clients.findOutdatedAssistants(); await clients.findOutdatedAssistants();
      const c = await db.get('clients', client.id);
      assert.deepEqual([c.assistantsNeedUpdate, c.assistantsNeedUpdateWhy], [true, 'version']);
      assert.equal(alerts.slice(seen).filter((x) => /earlier version of this service/.test(x.message) && x.message.includes('Round Five Older Install')).length, 1, 'told once');
      assert.equal(st.seen.length, 0, 'and nothing was changed at the engine');
      assert.ok((await env.post(`/api/admin/clients/${client.id}/provision`, {}, ADMIN)).json.results.some((r) => r.action === 'updated'));
      const after = await db.get('clients', client.id);
      assert.deepEqual([after.assistantsNeedUpdate ?? null, after.assistantsNeedUpdateWhy ?? null], [null, null]);
    });
    assert.deepEqual(await clients.findOutdatedAssistants(), [], 'a dry run has nothing on an engine');
  } finally { await st.close(); }
});

test('when the engine\'s AI stops answering whether people want no more calls, the overview says so', async () => {
  const st = await bolnaStandIn();
  try {
    await withEnv(st.live, async () => {
      const { client } = await open('Round Five Silent Engine');
      const [a] = await clients.listAgents(client.id);
      const call = (n, extracted, transcript = 'assistant: Namaste\nuser: haan boliye') => processCallEvent({ kind: 'completed', engine: 'bolna', clientId: client.id, callId: `r5-silent-${n}`, engineAgentId: a.engineAgentId, agentKey: a.key, direction: 'inbound', fromNumber: `+9197444${10000 + n}`, seconds: 30, transcript, extracted, vars: {} });
      for (let i = 0; i < 3; i++) await call(i, bolnaSays({ opt_out: 'false' }));
      assert.equal((await db.get('calls', 'bolna:r5-silent-0')).engineOptOut, 'no');
      assert.equal(await engineSilentNotice(), null, 'it answers: nothing to say');
      await call(3, {}, 'assistant: Namaste'); // nobody spoke: there was nothing to answer
      assert.equal((await db.get('calls', 'bolna:r5-silent-3')).engineOptOut, null);
      for (let i = 4; i < 8; i++) await call(i, {});
      const said = await engineSilentNotice();
      assert.match(said, /^On 4 of the last 7 calls the voice engine's AI did not say/);
      assert.ok((await env.get('/api/admin/overview', ADMIN)).json.notices.includes(said));
      for (const c of await db.list('calls', { where: { clientId: client.id } })) await db.patch('calls', `bolna:${c.callId}`, { engineOptOut: null });
    });
  } finally { await st.close(); }
});

test('answers are read as people and models write them: the first word of a choice, and "not mentioned" is no answer', () => {
  const heard = 'user: accha';
  for (const v of ['true', 'Yes', '**true**', '"true"', 'true - the person asked not to be called again', 'Yes, asked to stop']) assert.equal(optOutSignal({ transcript: heard, extracted: { opt_out: { value: v } } }).optOut, true, v);
  for (const v of ['unsure - only on Sundays', 'opted out', 'the person was annoyed']) assert.deepEqual(optOutSignal({ transcript: heard, extracted: { opt_out: { value: v } } }), { optOut: false, unsure: 'stop' }, `${v}: a person looks`);
  for (const v of ['false', 'No', 'false - only busy', 'no, asked for a call tomorrow', 'Not mentioned', '']) assert.deepEqual(optOutSignal({ transcript: heard, extracted: { opt_out: { value: v } } }), { optOut: false, unsure: null }, v);
  assert.equal(flattenExtracted({ needs_human: { value: 'Yes, wants the manager' } }).needs_human, 'true');
  assert.equal(flattenExtracted({ rating: { value: '4 out of 5' } }).rating, '4');
  for (const v of ['Not mentioned in the call', 'Not given by the caller', 'No new time was requested', 'The person did not promise a date.', 'not provided', 'N/A', 'None.']) {
    assert.deepEqual(flattenExtracted({ new_preferred_time: { value: v }, name: { value: v }, promised_pay_date: { value: v } }), {}, v);
    assert.equal(pickName({ name: { value: v } }, 'Ramesh'), 'Ramesh', v);
  }
  for (const [k, v] of [['new_preferred_time', 'Not before Monday'], ['comment', 'No complaints, all good'], ['name', 'Noor Khan'], ['cancel_reason', 'Not happy with the price'], ['callback_time', 'kal subah']]) assert.equal(flattenExtracted({ [k]: { value: v } })[k], v, `${v} is an answer`);
  assert.deepEqual(flattenExtracted(bolnaSays({ promised_pay_date: { text: '28 December', confidence: 0.2 }, name: { text: 'Ramesh', confidence: 0.8 } })), { name: 'Ramesh' }, 'a free text the engine hardly believes itself is left out');
  const odd = JSON.parse('{"__proto__":{"opt_out":"true"},"constructor":{"value":"x"},"Call result":{"opt_out":null}}');
  assert.equal(optOutSignal({ transcript: heard, extracted: odd }).optOut, true); assert.equal({}.opt_out, undefined);
});

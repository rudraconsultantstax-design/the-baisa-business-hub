// From "someone asks for a call" to "the engine has been asked to dial": who may be called, when, how often,
// and what is written down about it. Live-mode cases talk to a local mock engine on 127.0.0.1 only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, db, ADMIN, bolnaEvent } from './helpers.js';
import * as compliance from '../src/services/compliance.js';
import { placeCall, callDocId } from '../src/services/calls.js';
import { processCallEvent } from '../src/services/events.js';
import * as billing from '../src/services/billing.js';
import { getClient, createClient, updateClient } from '../src/services/clients.js';
import * as bolna from '../src/engines/bolna.js';
import * as eleven from '../src/engines/elevenlabs.js';
import { httpJson, HttpError } from '../src/util/http.js';
import { normalizePhone, isValidE164 } from '../src/util/ids.js';
import { VERTICALS, ARCHETYPES, buildAgentSpec, agentKeysFor } from '../src/verticals/index.js';
import { scrub } from '../src/integrations/dnd.js';
import { sendTemplate } from '../src/integrations/interakt.js';
import { analyzeCall } from '../src/services/analysis.js';

const env = await boot();
test.after(() => env.close());
const JULY = new Date('2026-07-15T06:00:00Z'); // 11:30 IST
const plus = (min) => new Date(JULY.getTime() + min * 60000);
const withEnv = async (vars, fn) => { const old = {}; for (const k in vars) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } } };
// A throw-away local server standing in for an engine or a vendor. `answer(req, body, hits)` returns [status, json].
async function mock(answer) {
  const hits = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', async () => {
    hits.push({ method: req.method, url: req.url, body: b });
    const [status, json] = await answer(req, b ? JSON.parse(b) : null, hits);
    res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(json));
  }); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, hits, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}
let seq = 0;
const num = () => `+9197000${String(10000 + ++seq)}`;
const mk = async (name, vertical, over = {}) => getClient((await createClient({ name, vertical, tier: 'scale', status: 'active', ...over })).client.id);
const liveAgent = (c, key, engine = 'bolna') => db.put('agents', `${c.id}:${key}`, { clientId: c.id, key, engine, engineAgentId: `ag_live_${key}`, name: key, category: ARCHETYPES[key].category, version: 'test', dryRun: false, at: new Date().toISOString() });
const consentRows = (c, n) => db.list('consent', { where: { clientId: c.id, number: n } });
const APPT = { expert: 'Dr. Rao', date: 'Monday', time: '11' };

// ---------------------------------------------------------------- http helper (C1)
test('http helper: a POST is sent once unless the caller says it is safe to repeat; failures name the host only', async () => {
  const m = await mock(() => [500, { error: 'boom token=abc123' }]);
  try {
    const url = `${m.url}/services/T000/SECRETPATH?token=abc123`;
    const err = await httpJson(url, { method: 'POST', body: { a: 1 }, label: 'slack' }).catch((e) => e);
    assert.equal(m.hits.length, 1, 'a failing POST is not sent again');
    assert.ok(err instanceof HttpError); assert.equal(err.status, 500);
    assert.match(err.message, /^slack POST 127\.0\.0\.1:\d+ -> 500$/);
    assert.doesNotMatch(err.message, /SECRETPATH|token|abc123|services/, 'no path, no query string, no echoed reply');
    assert.equal(err.body.error, 'boom token=abc123', 'the reply is still there for a caller that needs it');
    m.hits.length = 0; await httpJson(url, { method: 'PATCH', body: {}, retries: 2 }).catch(() => {});
    assert.equal(m.hits.length, 1, 'PATCH is treated like POST');
    m.hits.length = 0; await httpJson(url, { method: 'POST', body: {}, retries: 1, idempotent: true }).catch(() => {});
    assert.equal(m.hits.length, 2, 'idempotent: true brings the retry back');
    m.hits.length = 0; await httpJson(url, { retries: 1 }).catch(() => {});
    assert.equal(m.hits.length, 2, 'GET is retried as before');
    m.hits.length = 0; await httpJson(url, { method: 'PUT', body: {}, retries: 1 }).catch(() => {});
    assert.equal(m.hits.length, 2, 'PUT is retried as before');
  } finally { await m.close(); }
});

// ---------------------------------------------------------------- phone numbers
test('phone numbers: a "+" number is never given a second country code; junk is rejected, not dialled', () => {
  for (const [input, want] of [
    ['98123-00011', '+919812300011'], ['09812300011', '+919812300011'], ['+91 98123 00011', '+919812300011'], ['919812300011', '+919812300011'],
    ['0091 98123 00011', '+919812300011'], ['(+91) 09812300011', '+919812300011'], ['9812300011.0', '+919812300011'], [9812300011, '+919812300011'],
    ['+6591234567', '+6591234567'], ['+4512345678', '+4512345678'], ['+1 (415) 555-2671', '+14155552671'], ['0141-2345678', '+911412345678'],
    ['+91 12345', ''], ['12345', ''], ['98123000112', ''], ['14155552671', ''], ['9812300011 / 9812300022', ''], ['9.81E+09', ''], ['abc', ''], ['', ''], [null, ''],
  ]) assert.equal(normalizePhone(input), want, `normalizePhone(${JSON.stringify(input)})`);
  assert.ok(isValidE164('+6591234567') && isValidE164('+919812300011') && !isValidE164(normalizePhone('98123000112')));
});

// ---------------------------------------------------------------- opt-out detection
test('opt-out detection: what the script promises to honour, in English, Hindi and Hinglish', () => {
  const said = (t) => detect(t);
  const detect = (t) => compliance.detectOptOut({ transcript: t });
  for (const line of [
    'please do not call me again', 'stop', 'Please stop.', 'please stop these calls', 'stop calling me', 'I am not interested', 'not interested, do not call',
    'remove my number from your list', 'take me off your list', 'unsubscribe', 'I want to opt out', 'put me on DND', "don't call me", 'never call me',
    'mujhe dobara call mat karna', 'call na karein dobara', 'dobara call nahi karna', 'mat karna call', 'mujhe DND me daal do', 'number hata do list se',
    'bas rehne do, interested nahi hoon', 'mat karo', 'call mat karo', 'phone mat kijiye', 'mujhe pareshan mat karo', 'ye calls band karo', 'call karna band karo',
    'aage se phone mat karna', 'kal se call mat karna', 'mujhe koi interest nahi hai',
    'कॉल मत करो', 'मुझे दोबारा कॉल मत करना', 'मेरा नंबर हटा दो', 'मुझे परेशान मत करो', 'मुझे डीएनडी में डाल दो', 'मत करो', 'कॉल करना बंद करो', 'मुझे इंटरेस्ट नहीं है', 'फोन मत कीजिए',
  ]) assert.ok(said(`assistant: Namaste\nuser: ${line}`), `should be an opt-out: ${line}`);
  for (const line of [
    'abhi call mat karo, shaam ko 6 baje karna', "don't call me now, call after 5", 'tension mat karo, kal payment kar dunga', 'chinta mat karo main bhej dunga',
    'dukaan band kar di hai isliye late hua', 'maine opt out nahi kiya, batao', 'abhi busy hoon kal call karna', 'aaj call mat karna, kal karna', 'call me back later please',
    "please don't call in the morning, call in the evening", 'my shop is near the bus stop', 'I had to stop the payment last week', 'darwaza band karo',
    'not interested in the gold loan, tell me about the personal loan', 'mujhe is plan mein interest nahi hai, doosra batao', 'nahi chahiye, zaroorat nahi', 'I did not opt out of anything',
    'अभी कॉल मत करो, शाम को करना', 'टेंशन मत करो, कल भेज दूंगा', 'दुकान बंद कर दी है', 'haan confirm hai', 'wrong number hai bhai',
  ]) assert.ok(!said(`assistant: Namaste\nuser: ${line}`), `should NOT be an opt-out: ${line}`);
  assert.ok(!detect('assistant: you can say stop, not interested or do not call at any time\nuser: theek hai, batao'), 'the script\'s own wording does not count');
  assert.ok(detect('assistant: Maaf kijiye, aapke number par dobara call nahi kiya jayega.\nuser: theek hai'), 'the assistant promised: that promise is kept');
  assert.ok(detect('assistant: Sorry about that. Your number will not be called again.\nuser: ok'));
  assert.ok(!detect('assistant: The payment is noted, so you will not be called again about this invoice.\nuser: thanks'), 'a promise about one invoice is not an opt-out');
  assert.ok(detect('user: haan\nuser: Stop. Bas.'), 'a bare "stop" inside a short reply');
  assert.ok(detect('bas band karo yeh sab') && !detect('tension mat karo'), 'transcripts without speaker labels');
  assert.notEqual(analyzeCall({ transcript: 'user: abhi call mat karo, shaam ko 6 baje karna', seconds: 20, agentKey: 'payment_reminder' }).outcome, 'opt_out');
  assert.equal(analyzeCall({ transcript: 'user: please stop these calls', seconds: 20, agentKey: 'payment_reminder' }).outcome, 'opt_out');
});

test('every assistant reports opt_out, and every trade carries the no-advice rule', () => {
  for (const [key, a] of Object.entries(ARCHETYPES)) assert.ok(a.capture.includes('opt_out (true/unsure/false)'), `${key} captures opt_out`);
  let n = 0;
  for (const v of Object.keys(VERTICALS)) for (const k of agentKeysFor({ vertical: v })) {
    const s = buildAgentSpec({ name: 'Acme', vertical: v }, k);
    assert.match(s.systemPrompt, /never give legal, tax, medical or financial advice/, `${v}/${k}: no-advice rule`);
    assert.match(s.systemPrompt, /qualified person from the team will call back/, `${v}/${k}: offers a call back from a person`);
    assert.doesNotMatch(s.systemPrompt, /CAPTURE|set needs_human|set opt_out/, `${v}/${k}: what is noted after the call is no business of the voice on the line`);
    assert.ok(s.questions.some((q) => q.key === 'opt_out'));
    assert.ok(s.extract.includes('opt_out')); n++;
  }
  assert.ok(n >= 30);
  const body = eleven.buildBody(buildAgentSpec({ name: 'Acme', vertical: 'clinic' }, 'appointment'));
  assert.match(body.platform_settings.data_collection.opt_out.description, /asked not to be called again/);
  assert.deepEqual(ARCHETYPES.appointment.vars, ['customer_name', 'expert', 'date', 'time'], 'the blanks of the appointment assistant');
});

test('an opt-out on a service call is recorded, and it does not expire', async () => {
  const c = await mk('Stop Clinic', 'clinic'); const n = num();
  const p = await placeCall({ client: c, agentKey: 'appointment', to: n, vars: APPT, now: JULY });
  assert.ok(p.ok, JSON.stringify(p));
  const done = await processCallEvent(bolna.parseWebhook({ body: bolnaEvent({ id: p.callId, transcript: 'assistant: Namaste\nuser: please stop these calls', telephony_data: { call_type: 'outbound', to_number: n } }), query: { client_id: c.id, agent: 'appointment', token: bolna.webhookToken(c.id, 'appointment') } }), { now: JULY });
  assert.equal(done.outcome, 'opt_out');
  const again = await placeCall({ client: c, agentKey: 'appointment', to: n, vars: APPT, now: plus(60) });
  assert.deepEqual([again.blocked, again.code, again.scope, again.retryable], [true, 'SUPPRESSED', 'contact', false]);
  const rec = await db.get('suppression', `${c.id}:${n}`);
  assert.equal(rec.until, null);
  assert.ok(await compliance.isSuppressed(c.id, n, new Date(Date.now() + 3 * 365 * 86400000)), 'still blocked three years on');
  // an entry written when opt-outs lapsed after 90 days carries an `until` in the past: it blocks again
  const old = num();
  await db.put('suppression', `${c.id}:${old}`, { clientId: c.id, number: old, reason: 'opt_out_on_call', at: '2025-01-01T00:00:00.000Z', until: '2025-04-01T00:00:00.000Z' });
  assert.ok(await compliance.isSuppressed(c.id, old));
  await withEnv({ OPTOUT_SUPPRESSION_DAYS: '30' }, async () => {
    assert.equal(compliance.suppressionDays(), 30);
    assert.ok(!(await compliance.isSuppressed(c.id, old)), 'the setting brings the expiry back');
    const fresh = num(); const r = await compliance.addSuppression(c.id, fresh, 'manual');
    assert.ok(r.until && await compliance.isSuppressed(c.id, fresh, new Date(Date.now() + 29 * 86400000)) && !(await compliance.isSuppressed(c.id, fresh, new Date(Date.now() + 31 * 86400000))));
  });
  await withEnv({ OPTOUT_SUPPRESSION_DAYS: '0' }, async () => assert.equal(compliance.suppressionDays(), 0, '0 means never'));
});

// ---------------------------------------------------------------- consent
test('consent: written only for sales calls, only once, and a service reference never unlocks sales', async () => {
  const c = await mk('Consent Tax', 'ca_tax'); const n = num();
  const svc = await placeCall({ client: c, agentKey: 'gst_reminder', to: n, vars: { return_type: 'GSTR-3B', due_date: '20 Aug' }, consentRef: 'invoice-77', now: JULY });
  assert.ok(svc.ok);
  assert.equal((await consentRows(c, n)).length, 0, 'a service call leaves nothing on the consent ledger');
  assert.equal((await placeCall({ client: c, agentKey: 'lead_qualify', to: n, vars: { interest: 'GST' }, now: JULY })).code, 'NO_CONSENT');
  await compliance.logConsent({ clientId: c.id, number: n, purpose: 'gst_reminder', source: 'api', ref: 'svc-1' });
  await compliance.logConsent({ clientId: c.id, number: n, purpose: 'appointment', source: 'api', ref: 'svc-2' });
  assert.ok(!(await compliance.hasConsent(c.id, n)), 'consent for service calls is not consent for sales calls');
  const no = await placeCall({ client: c, agentKey: 'lead_qualify', to: n, vars: { interest: 'GST' }, now: JULY });
  assert.deepEqual([no.code, no.scope], ['NO_CONSENT', 'contact']);

  const m = num();
  for (let i = 0; i < 2; i++) assert.ok((await placeCall({ client: c, agentKey: 'lead_qualify', to: m, vars: { interest: 'GST' }, consentRef: 'form-9', now: plus(i) })).ok);
  const rows = await consentRows(c, m);
  assert.equal(rows.length, 1, 'one row per number and reference, however many calls');
  assert.deepEqual([rows[0].ref, rows[0].purpose, rows[0].number], ['form-9', 'lead_qualify', m]);
  assert.ok(await compliance.hasConsent(c.id, m));
  for (const purpose of ['marketing', 'reactivation']) { const x = num(); await compliance.logConsent({ clientId: c.id, number: x, purpose, source: 'api', ref: 'r' }); assert.ok(await compliance.hasConsent(c.id, x), purpose); }
  assert.equal(await compliance.logConsent({ clientId: c.id, number: 'not a number', purpose: 'marketing', source: 'api', ref: 'r' }), null);
});

test('consent taken back by an opt-out is not brought back by the old reference', async () => {
  const c = await mk('Revoke Realty', 'real_estate'); const n = num();
  const call = (ref, now) => placeCall({ client: c, agentKey: 'lead_qualify', to: n, vars: { interest: '2 BHK' }, consentRef: ref, now });
  assert.ok((await call('form-1', JULY)).ok);
  await compliance.addSuppression(c.id, n, 'opt_out_on_call');
  assert.equal((await call('form-1', plus(1))).code, 'SUPPRESSED');
  await compliance.removeSuppression(c.id, n); // a person lifts the block
  const same = await call('form-1', plus(2));
  assert.deepEqual([same.blocked, same.code], [true, 'NO_CONSENT'], 'the reference that was withdrawn');
  assert.match(same.reason, /withdrew their consent/);
  assert.equal((await call('some-other-ref', plus(3))).code, 'NO_CONSENT', 'any bare reference, after a withdrawal');
  assert.ok((await consentRows(c, n)).every((r) => r.revokedAt), 'nothing un-revoked was written by those attempts');
  await compliance.logConsent({ clientId: c.id, number: n, purpose: 'marketing', source: 'web-form', ref: 'form-2' }); // fresh consent, on the ledger
  assert.ok((await call(null, plus(4))).ok, 'consent recorded after the withdrawal counts');
  assert.ok((await call('form-1', plus(5))).ok);
  assert.equal((await consentRows(c, n)).filter((r) => !r.revokedAt).length, 1, 'and the old reference is still not written back');

  // an opt-out with no consent on file is remembered too
  const m = num();
  await compliance.addSuppression(c.id, m, 'manual'); await compliance.removeSuppression(c.id, m);
  assert.equal((await placeCall({ client: c, agentKey: 'lead_qualify', to: m, vars: { interest: 'plot' }, consentRef: 'crm-old', now: JULY })).code, 'NO_CONSENT');
  assert.ok((await placeCall({ client: c, agentKey: 'site_visit', to: m, vars: { project: 'P', date: 'Sunday', time: '4' }, now: JULY })).ok, 'service calls are not affected');
});

// ---------------------------------------------------------------- DND register
test('DND: both answer shapes are understood, anything else holds the call, and a bare reference is not enough', async () => {
  let reply = () => [200, {}];
  const m = await mock((req, body) => reply(body.numbers[0]));
  try {
    await withEnv({ DND_SCRUB_URL: `${m.url}/scrub` }, async () => {
      const n = num();
      reply = (x) => [200, { blocked: [x] }]; assert.equal(await scrub(n), 'dnd');
      reply = () => [200, { blocked: ['+919999900000'] }]; assert.equal(await scrub(n), 'clear');
      reply = (x) => [200, { blocked: [x.slice(3)] }]; assert.equal(await scrub(n), 'dnd', 'ten digits in the list still match');
      reply = () => [200, { blocked: [] }]; assert.equal(await scrub(n), 'clear');
      reply = (x) => [200, { results: { [x]: { dnd: true } } }]; assert.equal(await scrub(n), 'dnd');
      reply = (x) => [200, { results: { [x]: false } }]; assert.equal(await scrub(n), 'clear');
      reply = () => [200, { dnd: false }]; assert.equal(await scrub(n), 'clear');
      for (const odd of [{ status: 'ok' }, { results: {} }, { blocked: 'none' }, { dnd: 'no' }]) { reply = () => [200, odd]; await assert.rejects(() => scrub(n), /unexpected response/, JSON.stringify(odd)); }
      m.hits.length = 0; reply = () => [500, {}]; await assert.rejects(() => scrub(n));
      assert.equal(m.hits.length, 2, 'a look-up is safe to repeat, so it is retried once');

      const c = await mk('Dnd Realty', 'real_estate');
      const call = (to, ref) => placeCall({ client: c, agentKey: 'lead_qualify', to, vars: { interest: 'plot' }, consentRef: ref, now: JULY });
      reply = (x) => [200, { blocked: [x] }];
      const held = await call(n, 'crm-1');
      assert.deepEqual([held.ok, held.blocked, held.code, held.retryable, held.scope], [false, true, 'DND_BLOCKED', false, 'contact']);
      assert.equal(await db.count('calls', { clientId: c.id, to: n }), 0, 'nothing was dialled');
      assert.equal((await consentRows(c, n)).length, 0, 'and the reference was not written to the ledger');
      await compliance.logConsent({ clientId: c.id, number: n, purpose: 'marketing', source: 'web-form', ref: 'form-3' });
      assert.ok((await call(n, null)).ok, 'the person\'s own recorded consent allows the call');
      const other = num();
      reply = () => [200, { ok: true }]; const odd = await call(other, 'crm-2');
      assert.deepEqual([odd.code, odd.retryable, odd.scope], ['DND_UNAVAILABLE', true, 'contact'], 'an answer nobody can read holds the call');
      reply = () => [200, { blocked: [] }]; assert.ok((await call(other, 'crm-2')).ok);
      reply = () => [500, {}];
      assert.ok((await placeCall({ client: c, agentKey: 'site_visit', to: num(), vars: { project: 'P', date: 'Sunday', time: '4' }, now: JULY })).ok, 'service calls are not scrubbed');
    });
  } finally { await m.close(); }
});

// ---------------------------------------------------------------- minutes
test('a trial is 100 minutes once, across months, and calls still on the line count', async () => {
  const t = await getClient((await createClient({ name: 'Trial Once', vertical: 'clinic', tier: 'growth' })).client.id);
  assert.equal(t.status, 'trial');
  const screen = (now) => compliance.screenOutbound({ client: t, agentKey: 'appointment', toNumber: '+919700099001', now });
  await billing.recordUsage({ clientId: t.id, callId: 'may', seconds: 60 * 60, now: new Date('2026-05-10T06:00:00Z') });
  await billing.recordUsage({ clientId: t.id, callId: 'jun', seconds: 39 * 60, direction: 'inbound', now: new Date('2026-06-10T06:00:00Z') });
  assert.ok((await screen(JULY)).ok, '99 of 100 used');
  assert.deepEqual(await compliance.minuteBudget(t, JULY), { cap: 100, period: 'trial', used: 99, inFlight: 0, remaining: 1 });
  assert.equal(await compliance.trialMinutesUsed(t.id), 99);
  await db.put('calls', 'bolna:inflight-1', { clientId: t.id, agentKey: 'appointment', status: 'queued', direction: 'outbound', at: JULY.toISOString() });
  const wait = await screen(plus(1));
  assert.deepEqual([wait.code, wait.retryable, wait.scope], ['MINUTE_CAP', true, 'time'], 'a call still on the line holds 1.5 minutes');
  assert.ok((await screen(plus(20))).ok, 'a call that never reported back stops holding minutes');
  await billing.recordUsage({ clientId: t.id, callId: 'jul', seconds: 60, now: JULY });
  const over = await screen(plus(20));
  assert.deepEqual([over.code, over.retryable, over.scope], ['MINUTE_CAP', false, 'account']);
  assert.match(over.reason, /free trial of 100 minutes has been used up/);
  assert.equal((await screen(new Date('2026-08-15T06:00:00Z'))).code, 'MINUTE_CAP', 'a new month does not renew the trial');

  // a monthly cap set by the reseller keeps working month by month
  const c = { ...(await mk('Capped Clinic', 'clinic')), minuteCap: 50 };
  await billing.recordUsage({ clientId: c.id, callId: 'cap-jun', seconds: 60 * 60, now: new Date('2026-06-10T06:00:00Z') });
  assert.ok((await compliance.screenOutbound({ client: c, agentKey: 'appointment', toNumber: '+919700099002', now: JULY })).ok);
  await billing.recordUsage({ clientId: c.id, callId: 'cap-jul', seconds: 50 * 60, now: JULY });
  assert.match((await compliance.screenOutbound({ client: c, agentKey: 'appointment', toNumber: '+919700099002', now: JULY })).reason, /monthly limit of 50 minutes/);
  assert.deepEqual(await compliance.minuteBudget(await mk('No Cap', 'clinic'), JULY), { cap: null, period: null, used: 0, inFlight: 0, remaining: null });
});

// ---------------------------------------------------------------- daily limit
test('daily limit: simultaneous calls to one number cannot slip past it', async () => {
  const c = await mk('Slots Clinic', 'clinic'); const n = num();
  const fire = (to, k, now = JULY) => Promise.all(Array.from({ length: k }, () => placeCall({ client: c, agentKey: 'feedback', to, vars: { customer_name: 'A' }, now })));
  const rs = await fire(n, 6);
  assert.equal(rs.filter((r) => r.ok).length, 3, 'exactly three of six go out');
  for (const r of rs.filter((x) => !x.ok)) assert.deepEqual([r.blocked, r.code, r.retryable, r.scope], [true, 'FREQUENCY_CAP', true, 'contact']);
  assert.equal(await db.count('calls', { clientId: c.id, to: n }), 3);
  assert.equal(await compliance.callsToday(c.id, n, JULY), 3, 'a call is counted once, not once as a slot and once as a row');
  assert.equal((await fire(n, 1))[0].code, 'FREQUENCY_CAP');
  assert.ok((await fire(n, 1, plus(24 * 60)))[0].ok, 'a new day, a new allowance');
  // rows from calls nobody reserved a slot for (reported by the engine, or older than slots) still count
  const m = num(); const day = compliance.ist(JULY).day;
  for (let i = 0; i < 2; i++) await db.put('calls', `bolna:loose-${m}-${i}`, { clientId: c.id, to: m, day, status: 'completed', at: JULY.toISOString() });
  assert.equal((await fire(m, 3)).filter((r) => r.ok).length, 1);
  // slots from earlier days are cleared
  await db.put('dial_slots', 'old-slot', { clientId: c.id, to: m, day: '2026-07-01', n: 1, at: '2026-07-01T06:00:00.000Z' });
  assert.ok((await compliance.sweepDialSlots(JULY, { force: true })) >= 1);
  assert.equal(await db.get('dial_slots', 'old-slot'), null);
  assert.equal(await compliance.callsToday(c.id, n, JULY), 3, 'today\'s slots are kept');
});

// ---------------------------------------------------------------- what a refusal says
test('refusals: missing script details, and who has to act (scope)', async () => {
  const c = await mk('Scope Clinic', 'clinic'); const n = num();
  const miss = await placeCall({ client: c, agentKey: 'appointment', to: n, vars: { customer_name: 'Meena', appointment_time: 'kal 11 baje', date: '   ' }, now: JULY });
  assert.deepEqual([miss.ok, miss.status, miss.code, miss.scope, miss.blocked], [false, 400, 'MISSING_VARIABLES', 'contact', undefined]);
  assert.deepEqual(miss.missing, ['expert', 'date', 'time']);
  assert.match(miss.error, /who the appointment is with \(expert\), the date \(date\), the time \(time\)/);
  assert.equal(await db.count('calls', { clientId: c.id, to: n }), 0, 'nothing is dialled with blanks in the script');
  assert.equal(await compliance.callsToday(c.id, n, JULY), 0, 'and it does not use up one of today\'s calls');
  assert.ok((await placeCall({ client: c, agentKey: 'appointment', to: n, vars: APPT, now: JULY })).ok, 'the name is optional where the script reads naturally without it');
  assert.deepEqual((await placeCall({ client: c, agentKey: 'payment_reminder', to: n, vars: { invoice_no: 'INV-1', amount: '500', due_date: '1 Aug' }, now: JULY })).missing, ['customer_name'], 'but not where the opening line asks for the person by name');
  const api = await env.post('/api/v1/calls', { agent: 'recall_reminder', to_number: n, variables: { customer_name: 'Meena' } }, { ...ADMIN, 'x-client-id': c.id });
  assert.equal(api.status, 400); assert.deepEqual([api.json.code, api.json.missing, api.json.scope], ['MISSING_VARIABLES', ['reason'], 'contact']);
  const listed = (await env.get('/api/v1/agents', { ...ADMIN, 'x-client-id': c.id })).json.agents.find((a) => a.key === 'appointment');
  assert.deepEqual(listed.vars, ['customer_name', 'expert', 'date', 'time']);

  const r = (over, client = c) => placeCall({ client, agentKey: 'appointment', to: n, vars: APPT, now: JULY, ...over });
  assert.deepEqual([(await r({ to: '12345' })).code, (await r({ to: '12345' })).scope], ['INVALID_NUMBER', 'contact']);
  assert.deepEqual([(await r({}, { ...c, status: 'paused' })).code, (await r({}, { ...c, status: 'paused' })).scope], ['CLIENT_INACTIVE', 'account']);
  assert.deepEqual([(await r({ agentKey: 'emi_reminder' })).status, (await r({ agentKey: 'emi_reminder' })).scope], [400, 'account'], 'assistant not in this client\'s plan');
  assert.deepEqual([(await r({ agentKey: 'nope' })).status, (await r({ agentKey: 'nope' })).scope], [400, 'account']);
  assert.deepEqual([(await placeCall({ client: null, agentKey: 'appointment', to: n })).code, (await placeCall({ client: null, agentKey: 'appointment', to: n })).scope], ['UNKNOWN_CLIENT', 'account']);
  await withEnv({ CALL_WINDOW_START: '9', CALL_WINDOW_END: '21' }, async () => {
    const night = await r({ now: new Date('2026-07-15T17:00:00Z') });
    assert.deepEqual([night.blocked, night.code, night.scope, night.retryable], [true, 'OUTSIDE_WINDOW', 'time', true]);
  });
  await withEnv({ REQUIRE_DLT_FOR_PROMO: 'true' }, async () => {
    const dlt = await placeCall({ client: c, agentKey: 'reactivation', to: n, vars: { service: 'cleaning' }, consentRef: 'x', now: JULY });
    assert.deepEqual([dlt.code, dlt.scope], ['DLT_REQUIRED', 'account']);
  });
});

// ---------------------------------------------------------------- the engine is live
test('live engine: no simulated assistants, one dial request, and the attempt is always written down', async () => {
  let answer = () => [200, { execution_id: 'ex-ok', status: 'queued' }];
  const m = await mock((req, body, hits) => answer(req, body, hits));
  try {
    await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'live-key', BOLNA_BASE_URL: m.url }, async () => {
      const c = await mk('Live Tax', 'ca_tax'); // its assistants were created while calls were simulated
      const GST = { return_type: 'GSTR-3B', due_date: '20 Aug' };
      const call = (to, over = {}) => placeCall({ client: c, agentKey: 'gst_reminder', to, vars: GST, now: JULY, ...over });

      const notLive = await call(num());
      assert.deepEqual([notLive.ok, notLive.status, notLive.code, notLive.scope], [false, 409, 'AGENT_NOT_LIVE', 'account']);
      assert.match(notLive.error, /has not been set up on the live calling service/);
      await db.del('agents', `${c.id}:feedback`);
      assert.equal((await call(num(), { agentKey: 'feedback', vars: {} })).code, 'AGENT_NOT_LIVE', 'a missing assistant is not created on the quiet');
      await liveAgent(c, 'payment_reminder', 'elevenlabs');
      assert.equal((await call(num(), { agentKey: 'payment_reminder', vars: { customer_name: 'A', invoice_no: '1', amount: '1', due_date: '1' } })).code, 'AGENT_NOT_LIVE', 'an assistant made on the other engine');
      assert.equal(m.hits.length, 0, 'the engine was not asked to create or dial anything');

      await liveAgent(c, 'gst_reminder'); await liveAgent(c, 'lead_qualify');
      const n = num();
      const ok = await call(n, { campaignId: 'cmp_1', contactId: 'ct_1', attempt: 2, source: 'campaign' });
      assert.deepEqual([ok.ok, ok.callId, ok.dryRun], [true, 'ex-ok', false]);
      assert.deepEqual([m.hits.length, m.hits[0].method, m.hits[0].url], [1, 'POST', '/call']);
      assert.equal(JSON.parse(m.hits[0].body).agent_id, 'ag_live_gst_reminder');
      const rec = await db.get('calls', callDocId('bolna', 'ex-ok'));
      assert.deepEqual([rec.status, rec.to, rec.contactId, rec.attempt, rec.slot], ['queued', n, 'ct_1', 2, 1]);

      // 5xx: the engine may have dialled. One request only, the slot is kept, the attempt is on record.
      m.hits.length = 0; answer = () => [500, { message: 'upstream error' }];
      const n5 = num(); const unsure = await call(n5);
      assert.equal(m.hits.length, 1, 'the dial request is never repeated');
      assert.deepEqual([unsure.ok, unsure.status, unsure.code, unsure.retryable, unsure.scope], [false, 502, 'DIAL_UNCONFIRMED', false, 'contact']);
      assert.equal(await compliance.callsToday(c.id, n5, JULY), 1, 'it counts towards today\'s limit');
      const unknown = await db.list('calls', { where: { clientId: c.id, to: n5 } });
      assert.deepEqual([unknown.length, unknown[0].status, unknown[0].failureReason], [1, 'unknown', 'dial_unconfirmed']);
      // 200 without an id is the same kind of "cannot tell"
      answer = () => [200, { message: 'accepted' }];
      const n6 = num(); assert.equal((await call(n6)).code, 'DIAL_UNCONFIRMED'); assert.equal(await compliance.callsToday(c.id, n6, JULY), 1);

      // 4xx: a certain "no". The slot is handed back and no consent is written for a call that never happened.
      m.hits.length = 0; answer = () => [400, { message: 'insufficient balance' }];
      const n4 = num(); const refused = await call(n4, { agentKey: 'lead_qualify', vars: { interest: 'GST' }, consentRef: 'form-live' });
      assert.deepEqual([refused.ok, refused.status, refused.retryable, refused.scope, refused.blocked], [false, 502, true, 'contact', undefined]);
      assert.equal(m.hits.length, 1);
      assert.equal(await compliance.callsToday(c.id, n4, JULY), 0, 'a refused call does not use up the day\'s allowance');
      assert.equal((await consentRows(c, n4)).length, 0, 'consent is written only once the engine has accepted the call');
      answer = () => [200, { execution_id: 'ex-promo' }];
      assert.ok((await call(n4, { agentKey: 'lead_qualify', vars: { interest: 'GST' }, consentRef: 'form-live' })).ok);
      assert.equal((await consentRows(c, n4)).length, 1);

      // The engine's failure report arrives before placeCall has written its own record: merged, not overwritten.
      const nf = num();
      answer = async () => {
        await processCallEvent(bolna.parseWebhook({ body: { id: 'ex-fast', status: 'failed', telephony_data: { call_type: 'outbound', to_number: nf, hangup_reason: 'invalid number' } }, query: { client_id: c.id, agent: 'gst_reminder', token: bolna.webhookToken(c.id, 'gst_reminder') } }), { now: JULY });
        return [200, { execution_id: 'ex-fast', status: 'queued' }];
      };
      const fast = await call(nf, { campaignId: 'cmp_9', contactId: 'ct_9', attempt: 3, source: 'campaign' });
      assert.deepEqual([fast.ok, fast.code, fast.callId, fast.failureReason, fast.retryable, fast.scope], [false, 'CALL_FAILED', 'ex-fast', 'invalid number', true, 'contact']);
      const merged = await db.get('calls', callDocId('bolna', 'ex-fast'));
      assert.deepEqual([merged.status, merged.failureReason, merged.clientId, merged.agentKey, merged.to, merged.campaignId, merged.contactId, merged.attempt, merged.source, merged.day],
        ['failed', 'invalid number', c.id, 'gst_reminder', nf, 'cmp_9', 'ct_9', 3, 'campaign', compliance.ist(JULY).day]);
      assert.equal(await compliance.callsToday(c.id, nf, JULY), 1);
    });
    // The engine cannot be reached at all: nothing was dialled, so the slot is handed back.
    const gone = await mock(() => [200, {}]); await gone.close(); // a port nothing listens on any more
    await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'live-key', BOLNA_BASE_URL: gone.url }, async () => {
      const c = await mk('Unreachable Tax', 'ca_tax'); await liveAgent(c, 'gst_reminder'); const n = num();
      const r = await placeCall({ client: c, agentKey: 'gst_reminder', to: n, vars: { return_type: 'GSTR-1', due_date: '11 Aug' }, now: JULY });
      assert.deepEqual([r.ok, r.status, r.retryable, r.code], [false, 502, true, undefined]);
      assert.equal(await compliance.callsToday(c.id, n, JULY), 0);
    });
  } finally { await m.close(); }
});

// ---------------------------------------------------------------- engines
test('bolna: "call-disconnected" is a step on the way to "completed", not a failure', async () => {
  const c = await mk('Bolna Clinic', 'clinic'); const n = num();
  const q = { client_id: c.id, agent: 'appointment', token: bolna.webhookToken(c.id, 'appointment') };
  assert.equal(bolna.parseWebhook({ body: bolnaEvent({ status: 'call-disconnected' }), query: q }).kind, 'ignored');
  for (const s of ['busy', 'no-answer', 'failed', 'canceled', 'error', 'balance-low', 'stopped']) assert.equal(bolna.parseWebhook({ body: bolnaEvent({ status: s }), query: q }).kind, 'failed', s);
  const p = await placeCall({ client: c, agentKey: 'appointment', to: n, vars: APPT, now: JULY });
  const hook = (body) => env.post(`/webhooks/bolna?client_id=${c.id}&agent=appointment&token=${q.token}`, body);
  const mid = await hook({ id: p.callId, status: 'call-disconnected', telephony_data: { call_type: 'outbound', to_number: n } });
  assert.equal(mid.json.ignored, 'call-disconnected');
  assert.equal((await db.get('calls', callDocId('bolna', p.callId))).status, 'queued', 'the call is still open');
  const end = await hook(bolnaEvent({ id: p.callId, conversation_duration: 61, telephony_data: { call_type: 'outbound', to_number: n } }));
  assert.ok(end.json.ok && end.json.billed);
  assert.equal((await db.get('calls', callDocId('bolna', p.callId))).status, 'completed');
});

test('elevenlabs: the stored call id is the one the webhook names; a turn with a line break keeps its speaker', async () => {
  let answer = () => [200, { success: true, conversation_id: 'conv_9', callSid: 'CA9' }];
  const m = await mock(() => answer());
  try {
    await withEnv({ DRY_RUN: 'false', ELEVENLABS_API_KEY: 'live-key', ELEVENLABS_BASE_URL: m.url, ELEVENLABS_PHONE_NUMBER_ID: 'pn_1', ALLOW_INSECURE_DEV: 'true' }, async () => {
      const c = await mk('Eleven Clinic', 'clinic', { engine: 'elevenlabs' });
      assert.equal(c.engine, 'elevenlabs');
      await liveAgent(c, 'appointment', 'elevenlabs');
      const n = num();
      const ok = await placeCall({ client: c, agentKey: 'appointment', to: n, vars: APPT, now: JULY });
      assert.deepEqual([ok.ok, ok.callId], [true, 'conv_9']);
      const evt = eleven.parseWebhook({ body: { type: 'post_call_transcription', data: { agent_id: 'ag_live_appointment', conversation_id: 'conv_9', status: 'done',
        transcript: [{ role: 'agent', message: 'Namaste' }, { role: 'user', message: 'haan theek hai\nlekin mujhe dobara call mat karna' }, { role: 'agent', message: 'Theek hai.\r\nDhanyavaad' }],
        metadata: { call_duration_secs: 30, phone_call: { direction: 'outbound', external_number: n, agent_number: '+911400000001', call_sid: 'CA9' } } } }, rawBody: '', headers: {} });
      assert.equal(evt.transcript, 'assistant: Namaste\nuser: haan theek hai lekin mujhe dobara call mat karna\nassistant: Theek hai. Dhanyavaad');
      assert.ok(compliance.detectOptOut({ transcript: evt.transcript }), 'the second line of the customer\'s turn is still the customer\'s');
      assert.ok(await db.get('calls', callDocId(evt.engine, evt.callId)), 'the webhook finds the dial record');

      // success without a conversation id: nothing the webhook could ever match, so it is not stored as a normal call
      m.hits.length = 0; answer = () => [200, { success: true, conversation_id: null, callSid: 'CA123' }];
      assert.deepEqual(await eleven.placeCall({ agentId: 'a', to: n, vars: {} }), { callId: null, ref: 'CA123', status: 'queued' });
      const n2 = num(); const unsure = await placeCall({ client: c, agentKey: 'appointment', to: n2, vars: APPT, now: JULY });
      assert.equal(unsure.code, 'DIAL_UNCONFIRMED');
      assert.equal(await db.get('calls', callDocId('elevenlabs', 'CA123')), null);
      const rows = await db.list('calls', { where: { clientId: c.id, to: n2 } });
      assert.deepEqual([rows.length, rows[0].status, rows[0].engineRef], [1, 'unknown', 'CA123']);
      // a plain "no" from the engine is a certain refusal, and a 5xx is asked only once
      answer = () => [200, { success: false, message: 'number not allowed' }];
      const no = await eleven.placeCall({ agentId: 'a', to: n, vars: {} }).catch((e) => e);
      assert.ok(no instanceof Error && no.notDialled === true);
      m.hits.length = 0; answer = () => [503, {}];
      await assert.rejects(() => eleven.placeCall({ agentId: 'a', to: n, vars: {} })); assert.equal(m.hits.length, 1);
    });
  } finally { await m.close(); }
});

// ---------------------------------------------------------------- WhatsApp
test('whatsapp: only +91 numbers are sent, and a send is never repeated', async () => {
  let status = 200;
  const m = await mock(() => [status, { result: true }]);
  try {
    assert.match((await sendTemplate({ phone: '+6591234567', templateName: 'welcome', apiKey: 'k' })).skipped, /Indian \(\+91\) numbers only/);
    assert.deepEqual(await sendTemplate({ phone: '9812300011', templateName: 'welcome' }), { dryRun: true });
    await withEnv({ DRY_RUN: 'false', INTERAKT_BASE_URL: m.url }, async () => {
      assert.ok((await sendTemplate({ phone: '+14155552671', templateName: 'welcome', apiKey: 'k' })).skipped);
      assert.equal(m.hits.length, 0, 'nothing is sent for a number outside India');
      await sendTemplate({ phone: '098123 00011', templateName: 'welcome', bodyValues: ['Ravi'], apiKey: 'k' });
      const sent = JSON.parse(m.hits[0].body);
      assert.deepEqual([sent.countryCode, sent.phoneNumber, sent.template.name], ['+91', '9812300011', 'welcome']);
      m.hits.length = 0; status = 500;
      await assert.rejects(() => sendTemplate({ phone: '9812300011', templateName: 'welcome', apiKey: 'k' }));
      assert.equal(m.hits.length, 1, 'a failed send is not repeated');
    });
  } finally { await m.close(); }
});

test('a sales call goes out only from a number of the 140 series, and the values of a list are said the way people say them', async () => {
  const m = await mock((req, body, hits) => [200, { execution_id: `ex-140-${hits.length}`, status: 'queued' }]);
  try {
    await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'live-key', BOLNA_BASE_URL: m.url, REQUIRE_DLT_FOR_PROMO: 'true', BOLNA_FROM_NUMBER: null }, async () => {
      const c = await mk('Sales Tax', 'ca_tax'); await liveAgent(c, 'lead_qualify'); await liveAgent(c, 'gst_reminder');
      const sale = (client) => placeCall({ client: { ...client, dlt: { entityId: '1101234567890123456', promoHeader: '140123' } }, agentKey: 'lead_qualify', to: num(), vars: { customer_name: 'A', interest: 'GST' }, consentRef: 'form-1', now: JULY });
      const none = await sale(c), plain = await sale({ ...c, fromNumber: '+919800000001' });
      assert.deepEqual([none.code, plain.code, plain.scope, m.hits.length], ['DLT_REQUIRED', 'DLT_REQUIRED', 'account', 0]); assert.match(plain.reason, /140 series.*ordinary one/);
      const ok = await sale({ ...c, fromNumber: '+911401234567' }); assert.equal(ok.ok, true, ok.reason || ok.error); assert.equal(JSON.parse(m.hits[0].body).from_phone_number, '+911401234567');
      const reminder = await placeCall({ client: { ...c, fromNumber: '+919800000001' }, agentKey: 'gst_reminder', to: num(), vars: { return_type: 'GSTR-3B', due_date: '2026-08-20' }, now: JULY });
      assert.equal(reminder.ok, true, 'a service call leaves from any connected number'); assert.equal(JSON.parse(m.hits[1].body).user_data.due_date, '20 August');
      // Two numbers beside each other: each kind of call leaves from its own.
      const two = { ...c, fromNumber: '+919800000001', salesNumber: '+911401234567' }, from = (i) => JSON.parse(m.hits[i].body).from_phone_number;
      assert.equal((await sale(two)).ok, true); assert.equal(from(2), '+911401234567');
      assert.equal((await placeCall({ client: two, agentKey: 'gst_reminder', to: num(), vars: { return_type: 'GSTR-3B', due_date: '2026-08-20' }, now: JULY })).ok, true); assert.equal(from(3), '+919800000001', 'a reminder never leaves from the 140 number');
    });
  } finally { await m.close(); }
});

test('the number for sales calls is of the 140 series, and the day of the declaration is a day', async () => {
  const c = await mk('Two Numbers', 'transport');
  const set = (patch) => updateClient(c.id, patch, 'test');
  assert.equal((await set({ salesNumber: '140 123 4567' })).salesNumber, '+911401234567'); assert.equal((await set({ salesNumber: '' })).salesNumber, '');
  await assert.rejects(() => set({ salesNumber: '9829012345' }), /The number for sales calls: \+919829012345 is not of the 140 series/); await assert.rejects(() => set({ salesNumber: '12' }), /The number for sales calls: "12" is not a phone number/);
  assert.equal((await set({ dlt: { entityId: '1101', promoHeader: '140', declaredOn: '2026-12-28' } })).dlt.declaredOn, '2026-12-28');
  for (const declaredOn of ['28.12.2026', '2026-02-30', '2026-13-01', 5]) await assert.rejects(() => set({ dlt: { declaredOn } }), /written as YYYY-MM-DD/);
  await assert.rejects(() => set({ dlt: 'yes' }), /dlt must be an object/);
});

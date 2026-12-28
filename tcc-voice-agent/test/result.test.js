// Everything that happens after the engine was asked to dial: call results, campaigns, the scheduler,
// retention and privacy. Each test names the behaviour it protects.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { boot, db, ADMIN, bolnaEvent } from './helpers.js';
import * as campaigns from '../src/services/campaigns.js';
import * as compliance from '../src/services/compliance.js';
import * as billing from '../src/services/billing.js';
import * as bolna from '../src/engines/bolna.js';
import { placeCall } from '../src/services/calls.js';
import { processCallEvent, flushClientEvents } from '../src/services/events.js';
import { runOnce, stop } from '../src/services/scheduler.js';
import { exportSubject, purgeExpired } from '../src/services/privacy.js';
import { analyzeCall, flattenExtracted, pickName } from '../src/services/analysis.js';
import { parseCsv } from '../src/util/csv.js';
import { getClient } from '../src/services/clients.js';
import { sent as alerts } from '../src/integrations/notify.js';
import { hmac } from '../src/util/ids.js';

process.env.AUTO_INVOICE = 'false'; // only the month-end test wants invoices issued
const env = await boot();
test.after(() => env.close());
// The demo accounts are created at the moment the test storage is filled. The tests below invoice them for
// months of 2026 that can lie before that moment, and a client is never billed for a month before it existed.
// So their records say what is true in the story these tests tell: paying clients since January 2026.
const JAN = '2026-01-05T05:00:00.000Z';
for (const c of await db.list('clients')) if (!c.internal) await db.patch('clients', c.id, { createdAt: JAN, ...(c.activatedAt ? { activatedAt: JAN } : {}) });

const T0 = new Date('2026-07-15T06:00:00Z'); // 11:30 in India
const at = (min) => new Date(T0.getTime() + min * 60000);
const tick = (now, extra = {}) => campaigns.tick({ placeCall, now, tickSeconds: 30, ...extra });
const event = (clientId, agent, body) => bolna.parseWebhook({ body, query: { client_id: clientId, agent, token: bolna.webhookToken(clientId, agent) } });
const finish = (clientId, agent, callId, over = {}, now = T0) => processCallEvent(event(clientId, agent, bolnaEvent({ id: callId, ...over })), { now });
const hook = (clientId, agent, body) => env.post(`/webhooks/bolna?client_id=${clientId}&agent=${agent}&token=${bolna.webhookToken(clientId, agent)}`, body);
const contacts = (id) => campaigns.listContacts(id);
const cancel = (id) => campaigns.setCampaignStatus(id, 'cancel').catch(() => {});
const until = async (ok, ms = 3000) => { const end = Date.now() + ms; while (!(await ok())) { if (Date.now() > end) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 5)); } };
const within = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what} took longer than ${ms} ms`)), ms); })]).finally(() => clearTimeout(t)); };
// Storage that fails while `broken()` says so — the stand-in for a crash or an outage in the middle of the work.
function breakDb(method, when) {
  const real = db[method];
  db[method] = (...a) => { if (when(...a)) throw new Error('storage is briefly unavailable'); return real(...a); };
  return () => { db[method] = real; };
}
const failOnce = (method, coll) => { let armed = true; const undo = breakDb(method, (c) => armed && c === coll && !(armed = false)); return undo; };

// ---- retention --------------------------------------------------------------------------------------------

// Runs first: rows written by earlier versions are found on the first purge after a start.
test('the retention purge also clears names, summaries and notes from leads and finished campaign rows', async () => {
  const old = new Date(Date.now() - 120 * 86400000).toISOString(), recent = new Date().toISOString();
  const n = '+919820900001';
  await db.put('leads', `tcc:${n}`, { clientId: 'tcc', number: n, name: 'Old Lead', summary: 'wants a home loan', score: 80, at: old }); // written before rows carried a purge mark
  await db.put('leads', 'tcc:+919820900002', { clientId: 'tcc', number: '+919820900002', name: 'New Lead', summary: 'asked for fees', score: 55, purged: false, at: recent });
  await db.put('campaign_contacts', 'cmp_past:00001', { campaignId: 'cmp_past', clientId: 'tcc', to: n, vars: { customer_name: 'Old Lead', amount: '5000' }, status: 'done', outcome: 'confirmed', ord: '000001', at: old });
  await db.put('campaign_contacts', 'cmp_past:00002', { campaignId: 'cmp_past', clientId: 'tcc', to: '+919820900003', vars: { customer_name: 'Still waiting' }, status: 'queued', ord: '000002', purged: false, at: old });
  await db.put('calls', 'bolna:old-with-note', { clientId: 'tcc', customer: n, transcript: 'what was said', summary: 's', name: 'Old Lead', followUp: 'done', followUpNote: 'Spoke to her husband, call after Diwali', status: 'completed', seconds: 60, purged: false, at: old });
  await compliance.addSuppression('tcc', n, 'opt_out');
  await billing.recordUsage({ clientId: 'tcc', callId: 'old-with-note', seconds: 60 });

  const run = await purgeExpired(new Date(), { batch: 2 });
  assert.ok(run.purged >= 1 && run.leads >= 1 && run.campaignContacts >= 1);
  const lead = await db.get('leads', `tcc:${n}`);
  assert.deepEqual([lead.name, lead.summary, lead.purged, lead.number, lead.score], ['', null, true, n, 80]);
  assert.equal((await db.get('leads', 'tcc:+919820900002')).name, 'New Lead', 'recent leads are untouched');
  assert.deepEqual((await db.get('campaign_contacts', 'cmp_past:00001')).vars, {});
  assert.deepEqual((await db.get('campaign_contacts', 'cmp_past:00002')).vars, { customer_name: 'Still waiting' }, 'a contact still waiting keeps what the assistant must say');
  const call = await db.get('calls', 'bolna:old-with-note');
  assert.deepEqual([call.followUpNote, call.name, call.transcript, call.seconds], ['', '', '', 60]);
  assert.ok(await compliance.isSuppressed('tcc', n), 'the do-not-call entry survives');
  assert.ok(await db.get('usage', 'bolna:old-with-note'), 'usage survives');
  const again = await purgeExpired(new Date(), { batch: 2 });
  assert.deepEqual([again.purged, again.leads, again.campaignContacts], [0, 0, 0]);
});

// ---- call results -------------------------------------------------------------------------------------------

test('a webhook cut off before the opt-out was stored is answered 5xx and finished on the retry', async () => {
  const tcc = await getClient('tcc');
  const n = '+919820100001';
  const p = await placeCall({ client: tcc, agentKey: 'feedback', to: n, vars: { customer_name: 'Om' } });
  const ev = bolnaEvent({ id: p.callId, conversation_duration: 61, transcript: 'assistant: feedback?\nuser: mujhe dobara call mat karna', telephony_data: { call_type: 'outbound', to_number: n } });
  const before = (await billing.aggregate('tcc')).seconds;

  const undo = failOnce('put', 'suppression');
  const first = await hook('tcc', 'feedback', ev);
  undo();
  assert.equal(first.status, 500, 'the engine is told to send it again');
  assert.equal(first.json.ok, false);

  const second = await hook('tcc', 'feedback', ev);
  assert.equal(second.status, 200, second.text);
  assert.ok(second.json.optOut && second.json.suppressed, 'the opt-out is honoured on the retry');
  assert.equal((await placeCall({ client: tcc, agentKey: 'feedback', to: n })).code, 'SUPPRESSED');
  assert.equal((await billing.aggregate('tcc')).seconds, before + 61, 'metered once');

  const third = await hook('tcc', 'feedback', ev);
  assert.ok(third.json.duplicate, 'the finished call log marks it as dealt with');
  assert.equal((await billing.aggregate('tcc')).seconds, before + 61);
  const log = await db.get('calls', `bolna:${p.callId}`);
  assert.equal(log.status, 'completed'); assert.ok(log.processedAt); assert.equal(log.source, 'api', 'the dial record is kept');
});

test('a webhook cut off after metering is resumed without billing, counting or alerting twice', async () => {
  const n = '+919820100002';
  const ev = bolnaEvent({ id: 'res-inbound-1', conversation_duration: 70, telephony_data: { call_type: 'inbound', from_number: n, to_number: '+911400000009' }, transcript: 'assistant: Namaste\nuser: mujhe GST notice aaya hai, urgent hai', extracted_data: { name: 'Rekha' } });
  const before = await billing.aggregate('tcc');
  alerts.length = 0;

  const undo = failOnce('put', 'leads');
  const first = await hook('tcc', 'receptionist', ev);
  undo();
  assert.equal(first.status, 500);
  assert.equal((await billing.aggregate('tcc')).seconds, before.seconds + 70, 'the minutes were already metered when it stopped');
  assert.equal(await db.get('leads', `tcc:${n}`), null);

  const second = await hook('tcc', 'receptionist', ev);
  assert.equal(second.status, 200, second.text);
  assert.ok(second.json.resumed && second.json.escalated); assert.equal(second.json.lead, `tcc:${n}`);
  const after = await billing.aggregate('tcc');
  assert.equal(after.seconds, before.seconds + 70, 'not metered a second time'); assert.equal(after.calls, before.calls + 1);
  assert.equal((await db.get('leads', `tcc:${n}`)).calls, 1);
  assert.equal(alerts.filter((a) => /callback needed/.test(a.message) && a.message.includes(n)).length, 1, 'one alert for the team');

  assert.ok((await hook('tcc', 'receptionist', ev)).json.duplicate);
  assert.equal((await db.get('leads', `tcc:${n}`)).calls, 1);
  assert.equal(alerts.filter((a) => /callback needed/.test(a.message) && a.message.includes(n)).length, 1);
});

test('two deliveries of one webhook at the same moment are handled as one call', async () => {
  const n = '+919820100005';
  const ev = bolnaEvent({ id: 'res-twice-1', conversation_duration: 30, telephony_data: { call_type: 'inbound', from_number: n, to_number: '+911400000009' }, transcript: 'user: mujhe GST notice aaya hai, urgent hai' });
  const before = await billing.aggregate('tcc');
  alerts.length = 0;
  const both = await Promise.all([hook('tcc', 'receptionist', ev), hook('tcc', 'receptionist', ev)]);
  assert.deepEqual(both.map((r) => !!r.json.duplicate).sort(), [false, true]);
  const after = await billing.aggregate('tcc');
  assert.deepEqual([after.calls, after.seconds], [before.calls + 1, before.seconds + 30]);
  assert.equal((await db.get('leads', `tcc:${n}`)).calls, 1);
  assert.equal(alerts.filter((a) => a.message.includes(n)).length, 1);
});

test('a failure status after "completed" does not rewrite the call; our dial record decides the direction', async () => {
  const tcc = await getClient('tcc');
  const n = '+919820100003';
  const p = await placeCall({ client: tcc, agentKey: 'feedback', to: n, vars: { customer_name: 'Lata' } });
  const done = await hook('tcc', 'feedback', bolnaEvent({ id: p.callId, conversation_duration: 45, telephony_data: { call_type: 'outbound', to_number: n }, transcript: 'user: 5. bahut accha' }));
  assert.equal(done.json.outcome, 'completed');
  const late = await hook('tcc', 'feedback', { id: p.callId, status: 'failed', telephony_data: { to_number: n } });
  assert.equal(late.json.ignored, 'already_completed');
  const log = await db.get('calls', `bolna:${p.callId}`);
  assert.equal(log.status, 'completed'); assert.equal(log.seconds, 45); assert.equal(log.rating, 5); assert.equal(log.failureReason ?? null, null);

  // The engine labels a call we placed as "inbound" and reports our own line as the caller: the opt-out must
  // still land on the number we dialled.
  const n2 = '+919820100004';
  const q = await placeCall({ client: tcc, agentKey: 'feedback', to: n2, vars: { customer_name: 'Anil' } });
  await hook('tcc', 'feedback', bolnaEvent({ id: q.callId, telephony_data: { call_type: 'inbound', from_number: '+911400000001', to_number: n2 }, transcript: 'user: call mat karo' }));
  const log2 = await db.get('calls', `bolna:${q.callId}`);
  assert.equal(log2.direction, 'outbound'); assert.equal(log2.customer, n2);
  assert.ok(await compliance.isSuppressed('tcc', n2)); assert.equal(await compliance.isSuppressed('tcc', '+911400000001'), false);
});

// ---- campaigns ----------------------------------------------------------------------------------------------

test('"failed" then "completed" for one call: the contact is done, not rung again', async () => {
  const c = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'Disconnect first', agentKey: 'feedback', contacts: [{ to: '9820200001', vars: { customer_name: 'Ravi' } }], ratePerMin: 60, maxAttempts: 2, retryMinutes: 60, startAt: T0, start: true });
  assert.equal((await tick(at(0))).dialed, 1);
  const callId = (await contacts(c.id))[0].callId;
  assert.ok((await finish('demo-realtors', 'feedback', callId, { status: 'failed' })).failed);
  assert.equal((await contacts(c.id))[0].status, 'retry');
  const r = await finish('demo-realtors', 'feedback', callId, { transcript: 'user: 4. theek tha', conversation_duration: 50 }, at(1));
  assert.ok(r.billed);
  const row = (await contacts(c.id))[0];
  assert.equal(row.status, 'done', 'the conversation is what happened'); assert.equal(row.outcome, 'completed');
  const log = await db.get('calls', `bolna:${callId}`);
  assert.equal(log.status, 'completed'); assert.equal(log.contactId, row.id); assert.equal(log.campaignId, c.id); assert.equal(log.attempt, 1); assert.equal(log.source, 'campaign');
  const next = await tick(at(61));
  assert.equal(next.dialed, 0, 'nobody is rung a second time'); assert.equal(next.completed, 1);

  // The same when the report is so late that the dialer had already given the call up.
  const late = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'Very late report', agentKey: 'feedback', contacts: [{ to: '9820200003' }], ratePerMin: 60, maxAttempts: 1, startAt: T0, start: true });
  await tick(at(0));
  assert.equal((await tick(at(31))).retried, 1);
  assert.deepEqual((({ status, lastCode }) => [status, lastCode])((await contacts(late.id))[0]), ['failed', 'no_webhook']);
  await finish('demo-realtors', 'feedback', (await contacts(late.id))[0].callId, { transcript: 'user: 5. accha tha' }, at(32));
  assert.deepEqual((({ status, outcome }) => [status, outcome])((await contacts(late.id))[0]), ['done', 'completed']);
});

test('a late report for an earlier attempt does not end the attempt that is ringing', async () => {
  const c = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'Late report', agentKey: 'feedback', contacts: [{ to: '9820200002' }], ratePerMin: 60, maxAttempts: 3, retryMinutes: 15, startAt: T0, start: true });
  await tick(at(0));
  const first = (await contacts(c.id))[0].callId;
  await finish('demo-realtors', 'feedback', first, { status: 'no-answer' });
  assert.equal((await tick(at(16))).dialed, 1);
  const second = (await contacts(c.id))[0].callId;
  assert.notEqual(second, first);

  await finish('demo-realtors', 'feedback', first, { status: 'busy' }, at(17)); // attempt 1 reports again
  let row = (await contacts(c.id))[0];
  assert.deepEqual([row.status, row.callId, row.attempts], ['calling', second, 2], 'attempt 2 is still ringing');

  // Attempt 1 did connect after all. Attempt 2 cannot be recalled, but when it rings out the person is not queued again.
  await finish('demo-realtors', 'feedback', first, { transcript: 'user: 5. bahut badhiya', conversation_duration: 40 }, at(17));
  assert.equal((await contacts(c.id))[0].status, 'calling');
  await finish('demo-realtors', 'feedback', second, { status: 'no-answer' }, at(18));
  row = (await contacts(c.id))[0];
  assert.deepEqual([row.status, row.outcome], ['done', 'completed']);
  assert.equal((await tick(at(40))).dialed, 0);
});

test('one dialer pass at a time; the contact is claimed before the engine rings; shutdown waits for the pass', async () => {
  const c = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'Guard', agentKey: 'feedback', contacts: [{ to: '9820200011' }, { to: '9820200012' }], ratePerMin: 60, startAt: T0, start: true });
  let release; const gate = new Promise((r) => { release = r; });
  const asked = [];
  const slow = async (args) => { asked.push({ to: args.to, row: await db.get('campaign_contacts', args.contactId) }); if (asked.length === 1) await gate; return placeCall(args); };

  const first = runOnce(at(1), { placeCall: slow });
  await until(() => asked.length === 1);
  assert.deepEqual(await runOnce(at(1)), { skipped: 'busy' }, 'a second pass does not start while one is running');
  assert.deepEqual([asked[0].row.status, asked[0].row.attempts], ['calling', 1], 'claimed before the engine was asked');

  let stopped = false;
  const stopping = stop().then(() => { stopped = true; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(stopped, false, 'stop() waits for the dial in flight');
  release();
  const out = await first; await stopping;
  assert.ok(stopped);
  assert.equal(out.campaigns.dialed, 1, 'the pass finished its dial and started no new one');
  let rows = await contacts(c.id);
  assert.deepEqual(rows.map((r) => [r.status, !!r.callId]), [['calling', true], ['queued', false]]);

  assert.equal((await runOnce(at(2))).campaigns.dialed, 1);
  rows = await contacts(c.id);
  assert.ok(rows.every((r) => r.status === 'calling' && r.attempts === 1));
  assert.equal(await db.count('calls', { campaignId: c.id }), 2, 'each contact was dialled exactly once');
  await cancel(c.id);
});

test('a refusal about the account pauses the campaign and leaves the list untouched', async () => {
  process.env.REQUIRE_DLT_FOR_PROMO = 'true';
  alerts.length = 0;
  const list = ['9820300001', '9820300002', '9820300003'].map((to) => ({ to, consentRef: 'form-' + to }));
  const c = await campaigns.createCampaign({ clientId: 'tcc', name: 'Win-back', agentKey: 'reactivation', contacts: list, defaultVars: { service: 'GST filing' }, ratePerMin: 60, startAt: T0, start: true });
  try {
    const t = await tick(at(0));
    assert.equal(t.dialed, 0); assert.equal(t.blocked, 0); assert.equal(t.paused, 1);
    let camp = await campaigns.getCampaign(c.id);
    assert.equal(camp.status, 'paused'); assert.equal(camp.pauseCode, 'DLT_REQUIRED'); assert.match(camp.pauseReason, /DLT/);
    assert.ok((await contacts(c.id)).every((r) => r.status === 'queued' && r.attempts === 0 && !r.lastCode), 'no contact was marked as tried or blocked');
    assert.equal(camp.stats.pending, 3);
    await tick(at(1));
    assert.equal(alerts.filter((a) => a.message.includes('Win-back') && /paused/.test(a.message)).length, 1, 'the team is told once');
  } finally { process.env.REQUIRE_DLT_FOR_PROMO = 'false'; }
  // Once it is put right, the same list can be started again.
  const again = await campaigns.setCampaignStatus(c.id, 'start');
  assert.equal(again.status, 'running'); assert.equal(again.pauseReason, null);
  assert.equal((await tick(at(2))).dialed, 3);
  await cancel(c.id);
});

test('refusals are handled by who can fix them: account, time or this one contact', async () => {
  const make = (name, numbers) => campaigns.createCampaign({ clientId: 'demo-realtors', name, agentKey: 'feedback', contacts: numbers.map((to) => ({ to })), ratePerMin: 60, startAt: T0, start: true });
  const untouched = async (id) => assert.ok((await contacts(id)).every((r) => r.status === 'queued' && r.attempts === 0 && !r.callId));

  // An older refusal with no scope: the assistant is not set up on the engine. Plain words, no internal names.
  const a = await make('Not set up', ['9820300011', '9820300012']);
  await tick(at(0), { placeCall: async () => ({ ok: false, status: 409, error: 'agent "feedback" is not provisioned yet — run provisioning for client demo-realtors' }) });
  let camp = await campaigns.getCampaign(a.id);
  assert.equal(camp.status, 'paused'); assert.match(camp.pauseReason, /not set up/); assert.doesNotMatch(camp.pauseReason, /provision/i);
  await untouched(a.id);
  await cancel(a.id);

  // Outside calling hours: the pass ends, nothing changes, the campaign keeps running.
  const b = await make('Night', ['9820300021', '9820300022']);
  const asked = [];
  const t = await tick(at(0), { placeCall: async (x) => { asked.push(x.to); return { ok: false, blocked: true, code: 'QUIET_HOURS', reason: 'Outside calling hours.', retryable: true, scope: 'time' }; } });
  assert.equal(asked.length, 1, 'no point asking for the rest'); assert.equal(t.dialed, 0);
  assert.equal((await campaigns.getCampaign(b.id)).status, 'running');
  await untouched(b.id);

  // The scope placeCall gives wins over the code, and its reason is what people are shown.
  await tick(at(1), { placeCall: async () => ({ ok: false, blocked: true, code: 'SOMETHING_NEW', reason: 'The free trial minutes are used up', scope: 'account' }) });
  camp = await campaigns.getCampaign(b.id);
  assert.equal(camp.status, 'paused'); assert.equal(camp.pauseReason, 'The free trial minutes are used up.');
  await untouched(b.id);
  await cancel(b.id);

  // About one contact only: that row is set aside and the rest are dialled.
  const d = await make('One bad row', ['9820300031', '9820300032']);
  const t2 = await tick(at(0), { placeCall: async (x) => (x.to === '+919820300031' ? { ok: false, status: 400, code: 'MISSING_VARIABLES', missing: ['amount'], scope: 'contact', error: 'This call needs: amount.' } : placeCall(x)) });
  assert.equal(t2.blocked, 1); assert.equal(t2.dialed, 1);
  assert.deepEqual((await contacts(d.id)).map((r) => [r.status, r.lastCode, r.attempts]), [['blocked', 'MISSING_VARIABLES', 0], ['calling', null, 1]]);
  await cancel(d.id);

  // The voice service refuses everything: the pass stops asking after three, and the rest of the list is not touched.
  const e = await make('Engine down', ['9820300041', '9820300042', '9820300043', '9820300044', '9820300045']);
  const t3 = await tick(at(0), { placeCall: async () => ({ ok: false, status: 502, error: 'The voice engine did not accept the call. Please try again in a minute.', retryable: true }) });
  assert.equal(t3.retried, 3);
  assert.deepEqual((await contacts(e.id)).map((r) => [r.status, r.lastCode ?? null, r.attempts]), [['retry', 'engine_error', 1], ['retry', 'engine_error', 1], ['retry', 'engine_error', 1], ['queued', null, 0], ['queued', null, 0]]);
  assert.equal((await campaigns.getCampaign(e.id)).status, 'running');
  await cancel(e.id);
});

test('rate_per_min 1 is one call a minute, however often the dialer runs', async () => {
  const list = Array.from({ length: 5 }, (_, i) => ({ to: `982040000${i}` }));
  const c = await campaigns.createCampaign({ clientId: 'demo-finance', name: 'Slow', agentKey: 'feedback', contacts: list, ratePerMin: 1, startAt: T0, start: true });
  const dialed = [];
  for (const m of [0, 0.5, 1, 1.03, 1.5, 2, 2.5]) dialed.push((await tick(at(m))).dialed); // 1.03 = someone pressed "run now"
  assert.deepEqual(dialed, [1, 0, 1, 0, 0, 1, 0]);
  await cancel(c.id);

  const three = await campaigns.createCampaign({ clientId: 'demo-finance', name: 'Three a minute', agentKey: 'feedback', contacts: Array.from({ length: 8 }, (_, i) => ({ to: `982040001${i}` })), ratePerMin: 3, startAt: T0, start: true });
  const per = [];
  for (const m of [0, 0.5, 1, 1.5]) per.push((await tick(at(m))).dialed);
  assert.deepEqual(per, [1, 2, 1, 2], 'the half call left over is carried to the next pass');
  await cancel(three.id);
});

test('cancel and pause take effect during a pass and are not overwritten; a cancelled list has nobody left to call', async () => {
  const c = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'Stop now', agentKey: 'feedback', contacts: ['9820500001', '9820500002', '9820500003'].map((to) => ({ to })), ratePerMin: 60, startAt: T0, start: true });
  let n = 0;
  const t = await tick(at(0), { placeCall: async (x) => { if (++n === 1) await campaigns.setCampaignStatus(c.id, 'cancel'); return placeCall(x); } });
  assert.equal(t.dialed, 1, 'the dial in flight finishes; no new one starts');
  let camp = await campaigns.getCampaign(c.id);
  assert.equal(camp.status, 'cancelled');
  assert.deepEqual((await contacts(c.id)).map((r) => r.status), ['calling', 'cancelled', 'cancelled']);
  assert.equal(camp.stats.pending, 1, 'only the call that is ringing is still open');
  await finish('demo-realtors', 'feedback', (await contacts(c.id))[0].callId, { status: 'no-answer' });
  camp = await campaigns.getCampaign(c.id);
  assert.equal(camp.stats.pending, 0, 'an unanswered call of a cancelled campaign is not queued for a retry');
  assert.equal(camp.status, 'cancelled');

  // Paused while its last contact was being refused: it stays paused instead of being closed as completed.
  await compliance.addSuppression('demo-realtors', '9820500011', 'manual');
  const p = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'Hold on', agentKey: 'feedback', contacts: [{ to: '9820500011' }], ratePerMin: 60, startAt: T0, start: true });
  const t2 = await tick(at(0), { placeCall: async (x) => { await campaigns.setCampaignStatus(p.id, 'pause'); return placeCall(x); } });
  assert.equal(t2.blocked, 1); assert.equal(t2.completed, 0);
  assert.equal((await campaigns.getCampaign(p.id)).status, 'paused');
  await cancel(p.id);
});

test('uploads: real-world headers, stray quotes, and rows that lack what the script says', async () => {
  // A quote in the middle of a value is text; one that never closes spoils its own row only.
  assert.deepEqual(parseCsv('Phone,Note\n9829100001,5" pipe\n9829100002,ok\n'), [{ phone: '9829100001', note: '5" pipe' }, { phone: '9829100002', note: 'ok' }]);
  assert.deepEqual(parseCsv('Mobile No.,Due-Date\n9829100001,20 Aug\n'), [{ mobile_no: '9829100001', due_date: '20 Aug' }]);
  assert.equal(parseCsv('Phone,Name\n9829100001,"Ravi\n9829100002,Meena\n9829100003,Asha\n').length, 3, 'rows after an unclosed quote are still read');

  for (const header of ['Mobile No', 'Mobile No.', 'Phone No', 'Contact No', 'Contact Number', 'WhatsApp', 'Customer Mobile']) {
    const c = await campaigns.createCampaign({ clientId: 'demo-realtors', name: `Header ${header}`, agentKey: 'feedback', csv: `Name,${header}\nRavi,9820600001\n` });
    assert.equal(c.total, 1, header);
    assert.deepEqual((await contacts(c.id)).map((r) => [r.to, r.vars.customer_name]), [['+919820600001', 'Ravi']], header);
    await cancel(c.id);
  }
  // "Contact" holds names here; the column with the numbers is the phone column.
  const mixed = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'Mixed', agentKey: 'feedback', csv: 'Contact,Mobile No\nDr Meena,9820600002\n' });
  assert.equal((await contacts(mixed.id))[0].to, '+919820600002');
  await cancel(mixed.id);

  const csv = ['Mobile No.,Customer Name,Return-Type,Due Date',
    '9820600011,Ravi,GSTR-3B,20 Aug',       // fine
    '9820600012,Meena,GSTR-1,',             // nothing to say for due_date
    '9820600013,"Asha,GSTR-3B,20 Aug',      // a quote that never closes
    '9820600014,Jain, S,GSTR-1,11 Aug',     // a comma inside a value, no quotes
    'not-a-number,Om,GSTR-1,11 Aug',
    '9820600015,,GSTR-1,11 Aug',            // no name, and the greeting asks for this person by name
  ].join('\n');
  const c = await campaigns.createCampaign({ clientId: 'tcc', name: 'GST list', agentKey: 'gst_reminder', csv });
  assert.equal(c.total, 1); assert.equal(c.invalid, 5);
  assert.deepEqual(c.requiredColumns, ['customer_name', 'return_type', 'due_date'], 'the answer says which columns this assistant needs');
  assert.deepEqual(c.skipped.map((s) => s.row), [3, 4, 5, 6, 7]);
  // An assistant whose greeting is no such question copes without a name.
  const nameless = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'No name', agentKey: 'feedback', csv: 'Name,Mobile\n,9820600016\n' });
  assert.equal(nameless.total, 1); await cancel(nameless.id);
  assert.match(c.skipped[0].reason, /missing due_date/); assert.match(c.skipped[1].reason, /quotation mark/); assert.match(c.skipped[2].reason, /more values/); assert.match(c.skipped[3].reason, /phone number/);
  const rows = await contacts(c.id);
  assert.deepEqual(rows.map((r) => r.to), ['+919820600011']); assert.match(c.skipped[4].reason, /customer_name/);
  assert.deepEqual(rows[0].vars, { customer_name: 'Ravi', return_type: 'GSTR-3B', due_date: '20 Aug' });
  await cancel(c.id);

  await assert.rejects(() => campaigns.createCampaign({ clientId: 'tcc', name: 'No details', agentKey: 'gst_reminder', csv: 'Phone,Name\n9820600021,Ravi\n' }), /every row needs them: customer_name, return_type, due_date/);
  await assert.rejects(() => campaigns.createCampaign({ clientId: 'tcc', name: 'No phone column', agentKey: 'feedback', csv: 'Name,City\nRavi,Jaipur\n' }), /no phone number column.*Columns found: name, city/);
  // One value for everyone fills the gap.
  const filled = await campaigns.createCampaign({ clientId: 'tcc', name: 'Defaults', agentKey: 'gst_reminder', csv: 'Phone,Name\n9820600021,Ravi\n', defaultVars: { return_type: 'GSTR-3B', due_date: '20 Aug' } });
  assert.equal(filled.total, 1);
  await cancel(filled.id);
});

// ---- outcome analysis ---------------------------------------------------------------------------------------

test('outcome analysis: words before duration, placeholders are not answers, ratings and refunds read sensibly', () => {
  const a = (x) => analyzeCall({ seconds: 40, ...x });
  assert.equal(a({ transcript: 'user: wrong number hai', seconds: 4 }).outcome, 'wrong_number', 'a short call can still say something');
  assert.equal(a({ transcript: 'user: mat karo call', seconds: 3 }).outcome, 'opt_out');
  assert.equal(a({ transcript: 'user: haan confirm hai', seconds: 0 }).outcome, 'confirmed', 'no duration reported is not "no response"');
  assert.equal(a({ transcript: 'user: hello?', seconds: 3 }).outcome, 'no_response');
  assert.equal(a({ transcript: 'assistant: Namaste, main bol rahi hoon', seconds: 30 }).outcome, 'no_response');

  const hot = a({ transcript: 'user: abhi busy hoon kal call karna, GST notice aaya hai urgent hai' });
  assert.deepEqual([hot.outcome, hot.escalate], ['hot_lead', true], 'a hot lead goes to a person, not back into the dialer');
  const timed = a({ transcript: 'user: theek hai', extracted: { callback_time: 'kal 4 baje' } });
  assert.notEqual(timed.outcome, 'callback', 'only the customer\'s own words ask for another call');
  assert.ok(timed.escalate); assert.match(timed.escalateReason, /call back \(kal 4 baje\)/);
  const moved = a({ transcript: 'user: parso shaam ko rakh dijiye', extracted: { new_preferred_time: 'parso 5 baje', confirmed: 'false' }, agentKey: 'appointment' });
  assert.deepEqual([moved.outcome, moved.needsHuman, moved.escalate], ['needs_human', true, true]); assert.match(moved.escalateReason, /new time \(parso 5 baje\)/);

  const blank = a({ transcript: 'user: haan theek hai aa jaunga', extracted: { callback_time: 'None', new_preferred_time: 'Not provided', promised_pay_date: 'N/A' } });
  assert.deepEqual([blank.outcome, blank.escalate], ['confirmed', false]);
  assert.equal(a({ transcript: 'user: dekhta hoon', extracted: { promised_pay_date: 'not stated' } }).outcome, 'completed');
  assert.deepEqual(flattenExtracted({ a: 'None', b: 'n/a', c: 'no', d: { value: 'Not provided' }, e: '-', name: 'R' }), { c: 'no', name: 'R' });
  assert.equal(pickName({ name: 'Not provided' }, 'fallback'), 'fallback');

  const fb = (t, extracted) => a({ transcript: t, extracted, agentKey: 'feedback' });
  assert.equal(fb('user: 2 minute rukiye... haan 5 dunga').rating, 5);
  assert.equal(fb('user: 4 out of 5').rating, 4);
  assert.equal(fb('user: 5 mein se 3').rating, 3);
  assert.equal(fb('user: kal 4 baje call karna').rating, null);
  assert.equal(fb('user: order 2-3 din late aaya').rating, null);
  assert.equal(fb('user: 2-3 din late aaya, phir bhi 4 dunga').rating, 4);
  const happy = fb('user: refund jaldi mil gaya tha, service achhi thi', { rating: 5 });
  assert.deepEqual([happy.outcome, happy.needsHuman, happy.escalate, happy.score], ['completed', false, false, 45]);
  assert.ok(fb('user: mera refund abhi tak nahi aaya').needsHuman);
  assert.equal(a({ transcript: 'user: jaldi se bhej do link' }).outcome, 'hot_lead');
  assert.equal(a({ transcript: 'user: parcel jaldi aaya, packing bhi theek thi' }).score, 45, 'arriving quickly is praise, not urgency');
});

test('a new time on a reminder call finishes the contact and goes to a person; an empty field does nothing', async () => {
  const vars = { expert: 'Dr Shah', date: 'kal', time: '11 baje' };
  const c = await campaigns.createCampaign({ clientId: 'demo-dental', name: 'Reminders', agentKey: 'appointment', contacts: [{ to: '9820700001' }, { to: '9820700002' }], defaultVars: vars, ratePerMin: 60, maxAttempts: 3, startAt: T0, start: true });
  await tick(at(0));
  let rows = await contacts(c.id);
  await finish('demo-dental', 'appointment', rows[0].callId, { transcript: 'user: kal nahi ho payega, parso shaam ko rakh dijiye', extracted_data: { new_preferred_time: 'parso shaam 5 baje', confirmed: 'false' } });
  await finish('demo-dental', 'appointment', rows[1].callId, { transcript: 'user: haan theek hai aa jaunga', extracted_data: { new_preferred_time: 'Not provided', callback_time: 'None' } });
  rows = await contacts(c.id);
  assert.deepEqual(rows.map((r) => [r.status, r.outcome]), [['done', 'needs_human'], ['done', 'confirmed']], 'neither is put back in the queue');
  const log = await db.get('calls', `bolna:${rows[0].callId}`);
  assert.equal(log.followUp, 'open'); assert.match(log.followUpReason, /new time/);
  assert.equal((await db.get('calls', `bolna:${rows[1].callId}`)).followUp, null);
  assert.equal((await tick(at(21 * 60))).dialed, 0);
});

// ---- scheduler ----------------------------------------------------------------------------------------------

test('month-end invoicing is marked done only when everyone is invoiced, and is tried again on later days', async () => {
  process.env.AUTO_INVOICE = 'true';
  let broken = true;
  const undo = breakDb('counter', (name) => broken && String(name).startsWith('invoice:'));
  alerts.length = 0;
  const unfinished = () => alerts.filter((a) => /Month-end billing for 2026-10 is not finished/.test(a.message)).length;
  try {
    const first = await runOnce(new Date('2026-11-01T02:00:00Z')); // 1 Nov, 07:30 in India
    assert.equal(first.invoiced, 0); assert.ok(first.invoiceFailures >= 1);
    assert.equal(await db.get('jobs', 'invoice-run:2026-10'), null, 'no "done" marker while someone is not invoiced');
    assert.equal(unfinished(), 1, 'the team is told');
    await runOnce(new Date('2026-11-01T04:00:00Z'));
    assert.equal(unfinished(), 1, 'once a day, not once an hour');

    broken = false;
    const later = await runOnce(new Date('2026-11-03T02:00:00Z')); // not the 1st any more
    assert.ok(later.invoiced >= 3, 'tried again on a later day');
    assert.ok(await db.get('jobs', 'invoice-run:2026-10'));
    assert.match((await billing.getInvoice('demo-dental', '2026-10')).number, /^TCC\/26-27\/\d{4}$/);
    assert.equal((await runOnce(new Date('2026-11-03T04:00:00Z'))).invoiced, undefined, 'and then never again');
  } finally { undo(); process.env.AUTO_INVOICE = 'false'; }
});

// ---- privacy ------------------------------------------------------------------------------------------------

test('export and erase reach every place a number is kept; the do-not-call entries survive', async () => {
  const n = '+919820800001';
  const asTcc = { ...ADMIN, 'x-client-id': 'tcc' };
  alerts.length = 0;
  await finish('tcc', 'gst_reminder', 'priv-unanswered-1', { status: 'no-answer', telephony_data: { call_type: 'outbound', to_number: n } });
  await db.put('calls', 'bolna:priv-older-1', { clientId: 'tcc', engine: 'bolna', callId: 'priv-older-1', to: n, direction: 'outbound', status: 'failed', purged: false, at: T0.toISOString() }); // as older versions wrote it
  await finish('tcc', 'receptionist', 'priv-inbound-1', { conversation_duration: 80, telephony_data: { call_type: 'inbound', from_number: n, to_number: '+911400000009' }, transcript: 'user: GST registration ke details chahiye', extracted_data: { name: 'Kavita' } });
  assert.equal((await env.post('/api/public/lead', { name: 'Kavita', phone: n, business: 'Kavita Traders', consent: true })).status, 201);
  await compliance.addSuppression('tcc', n, 'manual');
  await compliance.addSuppression('*', n, 'asked us never to call');
  const c = await campaigns.createCampaign({ clientId: 'tcc', name: 'Privacy list', agentKey: 'feedback', contacts: [{ to: n, vars: { customer_name: 'Kavita' } }, { to: '9820800002', vars: { customer_name: 'Meena' } }] });
  const usage = await db.count('usage', { clientId: 'tcc' });
  assert.ok(alerts.some((x) => x.message.includes(n)), 'the website enquiry alerted the team by number');

  const held = (await env.post('/api/v1/privacy/export', { number: n }, asTcc)).json.data;
  assert.equal(held.calls.length, 3, 'calls that never connected are matched on the number dialled');
  assert.equal(held.leads.length, 1); assert.equal(held.consent.length, 1); assert.equal(held.campaignContacts.length, 1); assert.equal(held.siteLeads.length, 1);
  assert.deepEqual(held.suppression.map((s) => s.clientId).sort(), ['*', 'tcc']);
  assert.deepEqual(held.withdrawals.map((w) => [w.clientId, w.purpose]).sort(), [['*', 'withdrawal'], ['tcc', 'withdrawal']], 'the marks that consent was taken back are part of what is held');
  assert.deepEqual(held.dialSlots, [], 'no call was placed to this number from here today');
  const other = await exportSubject('demo-dental', n);
  assert.deepEqual([other.calls.length, other.siteLeads.length, other.campaignContacts.length], [0, 0, 0], 'another client sees none of it');

  const gone = (await env.post('/api/v1/privacy/erase', { number: n }, asTcc)).json;
  assert.deepEqual(gone.erased, { calls: 3, leads: 1, consent: 1, campaignContacts: 1, dialSlots: 0, bookings: 0, undeliveredEvents: 0, siteLeads: 1, alerts: 1 }); assert.ok(gone.suppressionKept); assert.ok(gone.withdrawalKept);
  assert.equal(alerts.some((x) => x.message.includes(n)), false, 'the alert that named the number is gone from the console');
  const after = await exportSubject('tcc', n);
  assert.deepEqual([after.calls.length, after.leads.length, after.consent.length, after.campaignContacts.length, after.siteLeads.length], [0, 0, 0, 0, 0]);
  assert.equal(after.suppression.length, 2, 'both do-not-call entries are kept');
  assert.equal(after.withdrawals.length, 2, 'and so is the mark that this person took consent back');
  assert.equal((await placeCall({ client: await getClient('tcc'), agentKey: 'feedback', to: n })).code, 'SUPPRESSED');
  assert.equal(await db.count('usage', { clientId: 'tcc' }), usage, 'usage totals are kept');
  assert.equal((await contacts(c.id)).length, 1, 'other people on the same list are untouched');
  await cancel(c.id);
});

// ---- events sent to the client ------------------------------------------------------------------------------

test('client events do not hold up the answer to the engine; call.completed is sent for every finished call', async () => {
  const url = 'https://203.0.113.10/hook'; // a documentation address: nothing is really sent there
  const mk = await env.post('/api/admin/clients', { name: 'Hook Clinic', vertical: 'clinic', tier: 'growth', status: 'active', webhookUrl: url }, ADMIN);
  assert.equal(mk.status, 201, mk.text);
  const id = mk.json.client.id, secret = mk.json.eventSecret;
  const realFetch = globalThis.fetch;
  const got = []; let release; const gate = new Promise((r) => { release = r; });
  globalThis.fetch = async (u, opts) => {
    if (String(u) !== url) return realFetch(u, opts);
    got.push({ body: opts.body, signature: opts.headers['X-TCC-Signature'] });
    await gate; // the client's endpoint is slow
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const n = '+919821000001';
    const inbound = (callId, transcript) => event(id, 'receptionist', bolnaEvent({ id: callId, conversation_duration: 48, telephony_data: { call_type: 'inbound', from_number: n, to_number: '+911400000009' }, transcript, extracted_data: { name: 'Meena' } }));
    const r = await within(processCallEvent(inbound('hook-call-1', 'user: appointment chahiye kal ke liye')), 1500, 'answering the engine');
    assert.ok(r.ok && r.billed, 'the call is stored and answered while the client endpoint has not replied');
    // A receptionist's call also writes a lead, and the ledger entry is an event of its own (lead.updated, test/delivery.test.js).
    await until(() => got.length === 2);
    release();
    assert.deepEqual(await flushClientEvents(), { waiting: 0 });
    for (const g of got) assert.equal(g.signature, 'sha256=' + hmac(secret, g.body));
    assert.deepEqual(got.map((g) => JSON.parse(g.body).type).sort(), ['call.completed', 'lead.updated']);
    const sentEvent = got.map((g) => JSON.parse(g.body)).find((e) => e.type === 'call.completed');
    assert.equal(sentEvent.type, 'call.completed'); assert.match(sentEvent.id, /^evt_[0-9a-f]{16}$/); assert.equal(sentEvent.clientId, id);
    // The first fourteen are what receivers have been built on: none of them may go. The others were added later.
    const first = ['agent', 'callId', 'direction', 'extracted', 'needsHuman', 'number', 'optOut', 'outcome', 'rating', 'recordingUrl', 'score', 'seconds', 'sentiment', 'summary'];
    assert.deepEqual(Object.keys(sentEvent.data).sort(), [...first, 'agentLabel', 'attempt', 'campaignId', 'consoleUrl', 'followUp', 'given', 'isLead', 'name', 'paymentLink', 'temperature'].sort());
    assert.deepEqual([sentEvent.data.callId, sentEvent.data.number, sentEvent.data.seconds, sentEvent.data.optOut], ['hook-call-1', n, 48, false]);

    // An opt-out is a finished call too: both events go out.
    await processCallEvent(inbound('hook-call-2', 'user: mujhe dobara call mat karna'));
    await flushClientEvents();
    const two = got.slice(2).map((g) => JSON.parse(g.body));
    assert.deepEqual(two.map((e) => e.type).sort(), ['call.completed', 'call.opt_out']);
    assert.equal(two.find((e) => e.type === 'call.completed').data.optOut, true);
    assert.deepEqual(two.find((e) => e.type === 'call.opt_out').data, { callId: 'hook-call-2', number: n });

    assert.ok((await processCallEvent(inbound('hook-call-2', 'user: mujhe dobara call mat karna'))).duplicate);
    await flushClientEvents();
    assert.equal(got.length, 4, 'a repeated webhook sends nothing again');
  } finally { globalThis.fetch = realFetch; release(); }
});

// ---- payments -----------------------------------------------------------------------------------------------

test('a Razorpay payment marks an invoice paid only when it covers the total through the link we sent', async () => {
  const inv = await billing.finalizeInvoice('demo-finance', '2026-05', { now: new Date('2026-06-01T04:00:00Z') });
  assert.ok(inv.number && inv.total > 0);
  await db.patch('invoices', 'demo-finance:2026-05', { paymentLinkId: 'plink_ours' });
  process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp-secret-result';
  const pay = (link, payId) => {
    const raw = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { reference_id: inv.number, ...link } }, payment: { entity: { id: payId } } } });
    return env.call('POST', '/webhooks/razorpay', { raw, headers: { 'content-type': 'application/json', 'x-razorpay-signature': hmac('rzp-secret-result', raw) } });
  };
  const status = async () => (await billing.getInvoice('demo-finance', '2026-05')).status;
  alerts.length = 0;
  try {
    const short = await pay({ id: 'plink_ours', amount_paid: 100 }, 'pay_short');
    assert.equal(short.status, 200); assert.equal(short.json.paid, false);
    assert.equal(await status(), 'issued', 'one rupee does not settle the invoice');
    const foreign = await pay({ id: 'plink_someone_elses', amount_paid: inv.total * 100 }, 'pay_foreign');
    assert.equal(foreign.json.paid, false); assert.equal(await status(), 'issued');
    assert.equal(alerts.filter((a) => a.message.includes(inv.number) && /NOT recorded/.test(a.message)).length, 2, 'the team is told each time');
    const nothing = await pay({ id: 'plink_ours' }, 'pay_blank');
    assert.equal(nothing.json.paid, false, 'no amount stated is not a payment');

    const good = await pay({ id: 'plink_ours', amount_paid: inv.total * 100 }, 'pay_good');
    assert.equal(good.json.paid, true); assert.equal(good.json.invoice, inv.number);
    const paid = await billing.getInvoice('demo-finance', '2026-05');
    assert.deepEqual([paid.status, paid.paymentRef, paid.paymentMethod], ['paid', 'pay_good', 'razorpay']);
    assert.equal((await pay({ id: 'plink_ours', amount_paid: inv.total * 100 }, 'pay_good')).json.paid, true, 'a repeat changes nothing');
    assert.equal((await billing.getInvoice('demo-finance', '2026-05')).paymentRef, 'pay_good');
  } finally { delete process.env.RAZORPAY_WEBHOOK_SECRET; }
});

// ---- the server process -------------------------------------------------------------------------------------

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
function startServer(port, extra = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'tcc-result-'));
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', NODE_ENV: 'test', DRY_RUN: 'true', SEED_DEMO: 'false', LOG_LEVEL: 'silent', DATA_DIR: dataDir, INTERNAL_API_KEY: 'result-test-admin-key-000', BOLNA_WEBHOOK_TOKEN: 'result-test-hook-secret-000', SCHEDULER_ENABLED: 'false', ...extra },
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; }); child.stderr.on('data', (d) => { output += d; });
  const exited = new Promise((r) => child.on('exit', (code, signal) => { rmSync(dataDir, { recursive: true, force: true }); r({ code, signal }); }));
  return { child, exited, output: () => output };
}
const listenOn = (port) => new Promise((ok, no) => { const s = net.createServer(); s.once('error', no); s.listen(port, '127.0.0.1', () => ok(s)); });

test('a port that is taken: the real reason is printed and the process exits 1', async () => {
  const blocker = await listenOn(0);
  const s = startServer(blocker.address().port);
  try {
    const { code } = await within(s.exited, 15000, 'exiting');
    assert.equal(code, 1);
    assert.match(s.output(), /already in use/);
    assert.doesNotMatch(s.output(), /TCC Voice Agent v\d/, 'no banner for a server that is not listening');
  } finally { s.child.kill('SIGKILL'); await new Promise((r) => blocker.close(r)); }
});

test('SIGTERM: the server stops the scheduler, closes storage and exits 0', async () => {
  const probe = await listenOn(0);
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const s = startServer(port, { SCHEDULER_ENABLED: 'true' });
  try {
    await until(async () => { if (s.child.exitCode != null) throw new Error('the server exited during start-up:\n' + s.output()); try { return (await fetch(`http://127.0.0.1:${port}/health`)).ok; } catch { return false; } }, 15000);
    s.child.kill('SIGTERM');
    const { code } = await within(s.exited, 10000, 'shutting down');
    assert.equal(code, 0, s.output());
    assert.match(s.output(), /shutting down/);
  } finally { s.child.kill('SIGKILL'); }
});

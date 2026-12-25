import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, db, ADMIN, bolnaEvent } from './helpers.js';
import * as campaigns from '../src/services/campaigns.js';
import { placeCall } from '../src/services/calls.js';
import { processCallEvent } from '../src/services/events.js';
import * as bolna from '../src/engines/bolna.js';
import { runOnce } from '../src/services/scheduler.js';
import { purgeExpired } from '../src/services/privacy.js';
import * as billing from '../src/services/billing.js';
import { getClient } from '../src/services/clients.js';

const env = await boot();
test.after(() => env.close());
const T0 = new Date('2026-07-15T06:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60000);
const tick = (now, extra = {}) => campaigns.tick({ placeCall, now, tickSeconds: 30, ...extra });
const finish = (clientId, agent, callId, over = {}, now = T0) => processCallEvent(bolna.parseWebhook({ body: bolnaEvent({ id: callId, ...over }), query: { client_id: clientId, agent, token: bolna.webhookToken(clientId, agent) } }), { now });
const contacts = (id) => campaigns.listContacts(id);

test('CSV upload: validates, de-duplicates, maps columns to script variables', async () => {
  const csv = 'Mobile,Name,Return Type,Due Date,consent_ref\n9829100001,Ravi,GSTR-3B,20 Aug,\n98291 00002,"Jain, S",GSTR-1,11 Aug,\n9829100001,Dup,GSTR-3B,20 Aug,\nnot-a-number,X,,,\n';
  const c = await campaigns.createCampaign({ clientId: 'tcc', name: 'GST Aug reminders', agentKey: 'gst_reminder', csv, ratePerMin: 4 });
  assert.equal(c.total, 2); assert.equal(c.duplicates, 1); assert.equal(c.invalid, 1); assert.equal(c.status, 'draft');
  const rows = await contacts(c.id);
  assert.deepEqual(rows.map((r) => r.to), ['+919829100001', '+919829100002']);
  assert.equal(rows[1].vars.customer_name, 'Jain, S'); assert.equal(rows[0].vars.return_type, 'GSTR-3B'); assert.equal(rows[0].vars.due_date, '20 Aug');
  await assert.rejects(() => campaigns.createCampaign({ clientId: 'tcc', name: 'Empty', agentKey: 'gst_reminder', contacts: [] }), /at least one contact/);
  await assert.rejects(() => campaigns.createCampaign({ clientId: 'tcc', name: 'In', agentKey: 'receptionist', contacts: [{ to: '9829100003' }] }), /inbound agents/);
  await assert.rejects(() => campaigns.createCampaign({ clientId: 'demo-dental', name: 'Wrong', agentKey: 'gst_reminder', contacts: [{ to: '9829100003' }] }), /not enabled/);
  await assert.rejects(() => campaigns.createCampaign({ clientId: 'tcc', name: 'Bad', agentKey: 'gst_reminder', contacts: [{ to: 'abc' }] }), /no valid phone/);
});

test('dialer paces calls, retries no-answers, and completes', async () => {
  const list = Array.from({ length: 5 }, (_, i) => ({ to: `98292000${String(i).padStart(2, '0')}`, vars: { customer_name: `C${i}`, return_type: 'GSTR-3B', due_date: '20 Aug' } }));
  const c = await campaigns.createCampaign({ clientId: 'tcc', name: 'Paced', agentKey: 'gst_reminder', contacts: list, ratePerMin: 4, maxAttempts: 2, retryMinutes: 60, startAt: T0 });
  assert.deepEqual(await tick(at(0)), { campaigns: 0, dialed: 0, blocked: 0, retried: 0, completed: 0 }, 'drafts are not dialed');
  await campaigns.setCampaignStatus(c.id, 'start');
  assert.equal((await tick(at(-5))).dialed, 0, 'a scheduled campaign does not dial before its start time');
  assert.equal((await tick(at(0))).dialed, 2, '4/min at a 30s tick = 2 calls');
  assert.equal((await tick(at(0.5))).dialed, 2);
  assert.equal((await tick(at(1))).dialed, 1);
  assert.equal((await tick(at(1.5))).dialed, 0);
  let rows = await contacts(c.id);
  assert.ok(rows.every((r) => r.status === 'calling' && r.attempts === 1 && r.callId));

  await finish('tcc', 'gst_reminder', rows[0].callId, { transcript: 'user: haan documents ready hain' });           // answered
  await finish('tcc', 'gst_reminder', rows[1].callId, { status: 'no-answer' });                                     // rang out
  await finish('tcc', 'gst_reminder', rows[2].callId, { conversation_duration: 3, transcript: '' });                // picked up, silence
  await finish('tcc', 'gst_reminder', rows[3].callId, { transcript: 'user: mujhe call mat karo' });                 // opt-out
  rows = await contacts(c.id);
  assert.deepEqual(rows.map((r) => r.status), ['done', 'retry', 'retry', 'done', 'calling']);
  assert.equal(rows[0].outcome, 'confirmed'); assert.equal(rows[3].outcome, 'opt_out'); assert.equal(rows[1].lastCode, 'no-answer');

  assert.equal((await tick(at(30))).dialed, 0, 'retries wait for the back-off');
  const t = await tick(at(61));
  assert.equal(t.dialed, 2); assert.equal(t.retried, 1, 'the call that never reported back is treated as unanswered');
  rows = await contacts(c.id);
  assert.equal(rows[1].attempts, 2); assert.equal(rows[4].status, 'retry');
  await finish('tcc', 'gst_reminder', rows[1].callId, { status: 'busy' }, at(62));
  await finish('tcc', 'gst_reminder', rows[2].callId, { transcript: 'user: theek hai' }, at(62));
  rows = await contacts(c.id);
  assert.equal(rows[1].status, 'failed', 'gives up after maxAttempts'); assert.equal(rows[2].status, 'done');
  await tick(at(125)); rows = await contacts(c.id);
  await finish('tcc', 'gst_reminder', rows[4].callId, { transcript: 'user: ok' }, at(126));
  assert.equal((await tick(at(127))).completed, 1);
  const done = await campaigns.getCampaign(c.id);
  assert.equal(done.status, 'completed'); assert.equal(done.stats.done, 4); assert.equal(done.stats.failed, 1); assert.equal(done.stats.connectRate, 80);
  assert.equal(done.stats.outcomes.opt_out, 1);
  assert.equal((await placeCall({ client: await getClient('tcc'), agentKey: 'gst_reminder', to: rows[3].to, now: at(200) })).code, 'SUPPRESSED');
});

test('"call me tomorrow" is honoured: the contact is rung again the next day', async () => {
  const c = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'Later', agentKey: 'site_visit', contacts: [{ to: '9829700001' }, { to: '9829700002' }], defaultVars: { project: 'Demo Residency', date: 'Sunday', time: '4' }, ratePerMin: 60, maxAttempts: 2, startAt: T0, start: true });
  await tick(at(0));
  let rows = await contacts(c.id);
  await finish('demo-realtors', 'site_visit', rows[0].callId, { transcript: 'user: abhi busy hoon, kal subah call karna' });
  await finish('demo-realtors', 'site_visit', rows[1].callId, { transcript: 'user: haan aa raha hoon' });
  rows = await contacts(c.id);
  assert.deepEqual(rows.map((r) => [r.status, r.lastCode ?? r.outcome]), [['retry', 'callback_requested'], ['done', 'confirmed']]);
  assert.equal((await tick(at(6 * 60))).dialed, 0, 'not the same day');
  assert.equal((await tick(at(20 * 60 + 1))).dialed, 1, 'about a day later');
  rows = await contacts(c.id);
  await finish('demo-realtors', 'site_visit', rows[0].callId, { transcript: 'user: abhi bhi busy hoon, baad mein' }, at(20 * 60 + 2));
  assert.equal((await contacts(c.id))[0].status, 'done', 'after the last attempt it stops rather than pestering');
  await tick(at(20 * 60 + 3));
  assert.equal((await campaigns.getCampaign(c.id)).status, 'completed');
});

test('large lists are dialed in upload order', async () => {
  const list = Array.from({ length: 12 }, (_, i) => ({ to: `98296000${String(i).padStart(2, '0')}` }));
  const c = await campaigns.createCampaign({ clientId: 'demo-realtors', name: 'Order', agentKey: 'site_visit', contacts: list, defaultVars: { project: 'Demo Residency', date: 'Sunday', time: '4' }, ratePerMin: 60, startAt: T0, start: true });
  assert.equal((await tick(at(0))).dialed, 12);
  const rows = await contacts(c.id);
  assert.deepEqual(rows.map((r) => r.to), list.map((l) => '+91' + l.to));
  assert.deepEqual(rows.map((r) => r.seq), Array.from({ length: 12 }, (_, i) => i + 1));
  await campaigns.setCampaignStatus(c.id, 'cancel');
});

test('campaigns respect the calling window, consent and suppression', async () => {
  process.env.CALL_WINDOW_START = '9'; process.env.CALL_WINDOW_END = '21';
  try {
    const night = new Date('2026-07-15T17:00:00Z'); // 22:30 IST
    const c = await campaigns.createCampaign({ clientId: 'tcc', name: 'Promo', agentKey: 'reactivation', defaultVars: { service: 'GST filing' }, start: true, ratePerMin: 60, startAt: T0,
      contacts: [{ to: '9829300001', consentRef: 'form-1' }, { to: '9829300002' }, { to: '9829300003', consentRef: 'form-3' }] });
    assert.equal((await tick(night)).dialed, 0, 'nothing is dialed at night');
    assert.ok((await contacts(c.id)).every((r) => r.status === 'queued'), 'contacts stay queued for the morning');
    await env.post('/api/v1/optout', { number: '9829300003' }, { ...ADMIN, 'x-client-id': 'tcc' });
    const day = new Date('2026-07-16T05:00:00Z');
    const t = await tick(day);
    assert.equal(t.dialed, 1); assert.equal(t.blocked, 2);
    const rows = await contacts(c.id);
    assert.deepEqual(rows.map((r) => [r.status, r.lastCode]), [['calling', null], ['blocked', 'NO_CONSENT'], ['blocked', 'SUPPRESSED']]);
  } finally { process.env.CALL_WINDOW_START = '0'; process.env.CALL_WINDOW_END = '24'; }
});

test('campaign API is tenant-scoped; pause / cancel transitions', async () => {
  const mk = await env.post('/api/admin/clients', { name: 'Tenant One', vertical: 'clinic', tier: 'growth', status: 'active' }, ADMIN);
  const mk2 = await env.post('/api/admin/clients', { name: 'Tenant Two', vertical: 'clinic', tier: 'growth', status: 'active' }, ADMIN);
  const h1 = { 'x-api-key': mk.json.apiKey }, h2 = { 'x-api-key': mk2.json.apiKey };
  const c = await env.post('/api/v1/campaigns', { name: 'Recall', agent: 'recall_reminder', csv: 'phone,name,reason\n9829400001,Meena,dental cleaning\n', start: true }, h1);
  assert.equal(c.status, 201); assert.equal(c.json.campaign.status, 'running');
  const id = c.json.campaign.id;
  assert.equal((await env.get(`/api/v1/campaigns/${id}`, h2)).status, 404);
  assert.equal((await env.post(`/api/v1/campaigns/${id}/cancel`, {}, h2)).status, 404);
  assert.equal((await env.get('/api/v1/campaigns', h2)).json.campaigns.length, 0);
  assert.equal((await env.post(`/api/v1/campaigns/${id}/pause`, {}, h1)).json.campaign.status, 'paused');
  assert.equal((await env.post(`/api/v1/campaigns/${id}/pause`, {}, h1)).status, 400);
  assert.equal((await env.post(`/api/v1/campaigns/${id}/explode`, {}, h1)).status, 400);
  assert.equal((await env.post(`/api/v1/campaigns/${id}/start`, {}, h1)).json.campaign.status, 'running');
  const detail = await env.get(`/api/v1/campaigns/${id}`, h1);
  assert.equal(detail.json.contacts[0].vars.reason, 'dental cleaning'); assert.equal(detail.json.campaign.stats.total, 1);
  assert.equal((await env.post(`/api/v1/campaigns/${id}/cancel`, {}, h1)).json.campaign.status, 'cancelled');
  assert.equal((await env.post('/api/v1/campaigns', { name: 'x', agent: 'recall_reminder', contacts: [] }, h1)).status, 400);
  assert.ok((await env.get('/api/admin/campaigns', ADMIN)).json.campaigns.length >= 4);
});

test('scheduler: retention purge and month-end invoicing run once', async () => {
  const old = new Date(Date.now() - 120 * 86400000).toISOString();
  await db.put('calls', 'bolna:old-1', { clientId: 'tcc', customer: '+919829500001', transcript: 'secret talk', recordingUrl: 'https://rec/old', extracted: { a: 1 }, summary: 's', status: 'completed', seconds: 60, purged: false, at: old });
  await db.put('calls', 'bolna:new-1', { clientId: 'tcc', customer: '+919829500002', transcript: 'recent talk', status: 'completed', seconds: 60, purged: false, at: new Date().toISOString() });
  for (let i = 0; i < 7; i++) await db.put('calls', `bolna:old-bulk-${i}`, { clientId: 'tcc', transcript: 't', status: 'completed', purged: false, at: old });
  const before = await db.count('calls', { purged: false });
  const run = await purgeExpired(new Date(), { batch: 3 });
  assert.ok(run.purged >= 8, 'everything past retention is purged, across batches');
  assert.equal(await db.count('calls', { purged: false }), before - run.purged);
  const o = await db.get('calls', 'bolna:old-1');
  assert.equal(o.transcript, ''); assert.equal(o.recordingUrl, null); assert.equal(o.extracted, null); assert.ok(o.purged); assert.equal(o.seconds, 60, 'billing facts are kept');
  assert.equal((await db.get('calls', 'bolna:new-1')).transcript, 'recent talk');
  assert.equal((await purgeExpired()).purged, 0);

  for (const c of await db.list('clients', { where: { status: 'active' } })) await db.patch('clients', c.id, { createdAt: '2026-04-01T00:00:00.000Z', activatedAt: '2026-04-01T00:00:00.000Z' }); // paying clients since April, so August is billed
  await billing.recordUsage({ clientId: 'demo-dental', callId: 'aug-1', seconds: 600, now: new Date('2026-08-10T06:00:00Z') });
  const first = await runOnce(new Date('2026-09-01T02:00:00Z')); // 1 Sep, 07:30 IST
  assert.ok(first.invoiced >= 3);
  const inv = await billing.getInvoice('demo-dental', '2026-08');
  assert.match(inv.number, /^TCC\/26-27\/\d{4}$/); assert.equal(inv.status, 'issued');
  assert.equal(await billing.getInvoice('tcc', '2026-08'), null, 'the internal account is never invoiced');
  const again = await runOnce(new Date('2026-09-01T04:00:00Z'));
  assert.equal(again.invoiced, undefined, 'the month-end run happens once');
});

test('the column that says how each person agreed may be called "permission", and is never a blank of the script', async () => {
  const { contactsFromCsv } = await import('../src/services/campaigns.js');
  for (const column of ['consent_ref', 'Permission', 'permission']) {
    const [c] = contactsFromCsv(`Mobile,Name,${column}\n9829000001,Ravi,form of 3 May`);
    assert.equal(c.consentRef, 'form of 3 May', column); assert.equal(c.vars.customer_name, 'Ravi'); assert.ok(!('permission' in c.vars) && !('consent_ref' in c.vars), column);
  }
});

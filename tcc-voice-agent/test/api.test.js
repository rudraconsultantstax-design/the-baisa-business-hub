import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, db, ADMIN, bolnaEvent } from './helpers.js';
import * as bolna from '../src/engines/bolna.js';
import { hmac } from '../src/util/ids.js';
import { sent as alerts } from '../src/integrations/notify.js';
import { resetRateLimits } from '../src/middleware.js';
import * as billing from '../src/services/billing.js';
import { VERTICALS } from '../src/verticals/index.js';

const env = await boot();
test.after(() => env.close());
const hook = (clientId, agent, body, token) => env.post(`/webhooks/bolna?client_id=${clientId}&agent=${agent}&token=${token ?? bolna.webhookToken(clientId, agent)}`, body);
let A, B; // two tenants with their own API keys

test('health, readiness and security headers', async () => {
  const h = await env.get('/health');
  assert.equal(h.status, 200); assert.equal(h.json.version, '3.2.3'); assert.ok(h.json.agents.includes('receptionist'));
  assert.equal(h.headers.get('x-content-type-options'), 'nosniff'); assert.match(h.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(h.headers.get('x-powered-by'), null);
  assert.deepEqual((await env.get('/ready')).json, { ok: true, storage: db.kind });
  assert.equal((await env.get('/nope')).status, 404);
});

test('admin API requires the admin key', async () => {
  assert.equal((await env.get('/api/admin/overview')).status, 401);
  assert.equal((await env.get('/api/admin/overview', { 'x-api-key': 'wrong' })).status, 401);
  assert.equal((await env.get('/metrics')).status, 401);
  const o = await env.get('/api/admin/overview', ADMIN);
  assert.equal(o.status, 200); assert.equal(o.json.totals.mrr, 62000); assert.equal(o.json.totals.clients, 3);
  assert.equal((await env.get('/api/admin/overview', { authorization: 'Bearer admin-test-key' })).status, 200);
  const cat = await env.get('/api/admin/catalog', ADMIN);
  assert.equal(cat.json.verticals.length, Object.keys(VERTICALS).length); assert.ok(cat.json.verticals.every((v) => v.short && v.open.length === 3 && v.sample.line)); assert.equal(cat.json.tiers.length, 3);
});

test('onboarding a client returns a one-time API key and provisions its agents', async () => {
  const r = await env.post('/api/admin/clients', { name: 'Gulab Sarees', vertical: 'ecommerce', tier: 'growth', gstin: '08ABCDE1234F1Z0', phone: '98290 00001' }, ADMIN);
  assert.equal(r.status, 201); assert.match(r.json.apiKey, /^tcck_/); assert.match(r.json.eventSecret, /^whsec_/);
  assert.equal(r.json.client.id, 'gulab-sarees'); assert.equal(r.json.client.status, 'trial'); assert.equal(r.json.client.phone, '+919829000001');
  assert.equal(r.json.client.apiKeyHash, undefined, 'hash never leaves the server'); assert.equal(r.json.client.eventSecret, undefined);
  assert.deepEqual(r.json.provisioned.map((p) => p.action), ['created', 'created', 'created', 'created', 'created']);
  A = { id: r.json.client.id, h: { 'x-api-key': r.json.apiKey } };
  const r2 = await env.post('/api/admin/clients', { name: 'Demo Coaching', vertical: 'education', tier: 'reception', status: 'active' }, ADMIN);
  B = { id: r2.json.client.id, h: { 'x-api-key': r2.json.apiKey } };
  assert.equal(r2.json.client.agentKeys.length, 3, 'Reception tier is capped at 3 agents');
  await env.patch(`/api/admin/clients/${A.id}`, { status: 'active' }, ADMIN);
  assert.equal((await env.post('/api/admin/clients', { name: 'Gulab Sarees', vertical: 'ecommerce' }, ADMIN)).status, 400, 'duplicate id rejected');
  assert.equal((await env.post('/api/admin/clients', { name: 'X', vertical: 'nope' }, ADMIN)).status, 400);
  assert.equal((await env.post('/api/admin/clients', { name: 'Bad Gst', gstin: '123' }, ADMIN)).status, 400);
  const list = await env.get('/api/admin/clients', ADMIN);
  assert.ok(list.json.clients.every((c) => !('apiKeyHash' in c)));
});

test('tenant API: a client key sees only its own data', async () => {
  const me = await env.get('/api/v1/me', A.h);
  assert.equal(me.json.client.id, A.id); assert.ok(me.json.agents.some((a) => a.key === 'cod_confirm'));
  assert.equal((await env.get('/api/v1/me', { 'x-api-key': 'tcck_' + 'x'.repeat(32) })).status, 401);
  assert.equal((await env.get('/api/v1/me')).status, 401);
  assert.equal((await env.get('/api/v1/me', { ...A.h, 'x-client-id': B.id })).status, 403, 'cannot act for another tenant');
  assert.equal((await env.get('/api/admin/clients', A.h)).status, 401, 'client keys never reach the admin API');
  assert.equal((await env.get('/billing', A.h)).status, 401);
  assert.equal((await env.get('/api/v1/me', { ...ADMIN, 'x-client-id': B.id })).json.client.id, B.id, 'admin can act for a client');
  assert.equal((await env.get('/api/v1/me', { ...ADMIN, 'x-client-id': 'ghost' })).status, 404);
  const inv = await env.get('/api/v1/invoices', A.h);
  assert.equal(inv.json.current.economics, undefined, 'clients never see the reseller margin');
  assert.ok((await env.get('/api/v1/invoices', { ...ADMIN, 'x-client-id': A.id })).json.current.economics);
});

test('full call lifecycle: place -> webhook -> usage, log, lead, escalation', async () => {
  alerts.length = 0;
  const placed = await env.post('/api/v1/calls', { agent: 'cod_confirm', to_number: '9829011111', variables: { customer_name: 'Sunita', order_id: 'GS-1042', amount: '1499', city: 'Jaipur', 'bad key!': 'x' } }, A.h);
  assert.equal(placed.status, 200); assert.ok(placed.json.ok); assert.ok(placed.json.dryRun);
  const id = placed.json.callId;
  const ev = bolnaEvent({ id, conversation_duration: 95, telephony_data: { call_type: 'outbound', to_number: '+919829011111', recording_url: 'https://rec/1' }, transcript: 'assistant: order confirm?\nuser: haan confirm hai, address sahi hai', extracted_data: { order_confirmed: 'true' } });
  const w = await hook(A.id, 'cod_confirm', ev);
  assert.equal(w.status, 200); assert.ok(w.json.billed); assert.equal(w.json.outcome, 'confirmed');
  assert.ok((await hook(A.id, 'cod_confirm', ev)).json.duplicate, 'webhook retry does not double-bill');
  const calls = await env.get('/api/v1/calls', A.h);
  assert.equal(calls.json.calls.length, 1); assert.equal(calls.json.calls[0].status, 'completed'); assert.equal(calls.json.calls[0].seconds, 95);
  assert.equal(calls.json.calls[0].transcript, undefined, 'list view omits transcripts');
  const one = await env.get(`/api/v1/calls/bolna/${id}`, A.h);
  assert.match(one.json.call.transcript, /address sahi/); assert.equal(one.json.call.source, 'api');
  assert.equal((await env.get(`/api/v1/calls/bolna/${id}`, B.h)).status, 404, 'another tenant cannot read the call');
  assert.equal((await env.get('/api/v1/calls', B.h)).json.calls.length, 0);
  assert.equal((await env.get('/api/v1/usage', A.h)).json.usage.seconds, 95);

  // inbound receptionist call the engine reports on its own (no prior placeCall)
  const inbound = bolnaEvent({ conversation_duration: 70, telephony_data: { call_type: 'inbound', from_number: '+919829022222', to_number: '+911400000009' }, transcript: 'assistant: Namaste\nuser: mera order kab aayega, urgent hai aaj hi chahiye', extracted_data: { Caller: { Name: { value: 'Rekha' } } } });
  const wi = await hook(A.id, 'receptionist', inbound);
  assert.equal(wi.json.lead, `${A.id}:+919829022222`); assert.ok(wi.json.escalated); assert.equal(wi.json.score, 80);
  const leads = await env.get('/api/v1/leads', A.h);
  assert.equal(leads.json.leads[0].name, 'Rekha'); assert.equal(leads.json.leads[0].temperature, 'hot');
  assert.ok(alerts.some((a) => /callback needed/.test(a.message) && /Gulab Sarees/.test(a.message)));
  const st = await env.get('/api/v1/stats', A.h);
  assert.equal(st.json.completed, 2); assert.equal(st.json.hotLeads, 1); assert.equal(st.json.leads, 1); assert.equal(st.json.connectRate, 100);
});

test('business facts are accepted in any reasonable shape and never break an assistant', async () => {
  const r = await env.patch('/api/v1/me/profile', { services: 'Sarees, Lehengas; Dupattas\nSuits', faqs: [{ q: 'Return policy?', a: '7 days' }, { q: 'no answer' }, 'junk', null], hours: { open: 10 }, city: ['Jaipur'], policy: 'x'.repeat(1000) }, A.h);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.client.profile.services, ['Sarees', 'Lehengas', 'Dupattas', 'Suits']);
  assert.deepEqual(r.json.client.profile.faqs, [{ q: 'Return policy?', a: '7 days' }]);
  assert.equal(typeof r.json.client.profile.hours, 'string'); assert.equal(r.json.client.profile.policy.length, 1000);
  // More than an assistant holds is refused in words, never cut off with a "saved" on top (test/facts.test.js).
  const long = await env.patch('/api/v1/me/profile', { policy: 'x'.repeat(5000) }, A.h);
  assert.equal(long.status, 400); assert.match(long.json.error, /5000 characters long and 1000 fit.*Nothing was saved/);
  const p = await env.get('/api/v1/agents/receptionist/preview', A.h);
  assert.equal(p.status, 200, p.text); assert.match(JSON.stringify(p.json), /Sarees; Lehengas; Dupattas; Suits/);
  assert.equal((await env.patch('/api/v1/me/profile', { faqs: 'not a list', services: null }, A.h)).status, 200);
  assert.equal((await env.get('/api/v1/agents/receptionist/preview', A.h)).status, 200);
});

test('callback queue: escalated calls wait until someone marks them handled', async () => {
  const q = await env.get('/api/v1/followups', A.h);
  assert.equal(q.json.followups.length, 1); assert.equal(q.json.followups[0].followUpReason, 'Hot lead'); assert.equal(q.json.followups[0].transcript, undefined);
  const { engine, callId } = q.json.followups[0];
  assert.equal((await env.get('/api/v1/followups', B.h)).json.followups.length, 0, 'tenant-scoped');
  assert.equal((await env.post(`/api/v1/calls/${engine}/${callId}/followup`, {}, B.h)).status, 404, 'another tenant cannot close it');
  const o = await env.get('/api/admin/overview', ADMIN);
  assert.ok(o.json.followUps.some((f) => f.callId === callId && f.clientName === 'Gulab Sarees'));
  const done = await env.post(`/api/v1/calls/${engine}/${callId}/followup`, { note: 'Called back, order shipped' }, A.h);
  assert.equal(done.json.call.followUp, 'done'); assert.equal(done.json.call.followUpBy, `client:${A.id}`);
  assert.equal((await env.get('/api/v1/followups', A.h)).json.followups.length, 0);
  const plain = (await env.get('/api/v1/calls', A.h)).json.calls.find((c) => !c.followUp);
  assert.equal((await env.post(`/api/v1/calls/${plain.engine}/${plain.callId}/followup`, {}, A.h)).status, 400);
  const p = await env.post('/api/v1/calls', { agent: 'feedback', to_number: '+919829015151', variables: { customer_name: 'Lata' } }, A.h);
  const w = await hook(A.id, 'feedback', bolnaEvent({ id: p.json.callId, telephony_data: { call_type: 'outbound', to_number: '+919829015151' }, transcript: 'assistant: rating?\nuser: mujhe manager se baat karni hai, galat charge laga hai' }));
  assert.equal(w.json.outcome, 'needs_human'); assert.ok(w.json.escalated);
  assert.equal((await env.get('/api/v1/followups', A.h)).json.followups[0].followUpReason, 'Asked for a person');
  await env.post(`/api/v1/calls/bolna/${p.json.callId}/followup`, {}, { ...ADMIN, 'x-client-id': A.id });
});

test('webhook security and robustness', async () => {
  assert.equal((await hook(A.id, 'cod_confirm', bolnaEvent(), 'wrong')).status, 401);
  assert.equal((await hook(A.id, 'cod_confirm', bolnaEvent(), bolna.webhookToken(B.id, 'cod_confirm'))).status, 401, 'tenant B token is useless for tenant A');
  assert.equal((await hook('tcc', 'receptionist', bolnaEvent(), 'whsec-test')).status, 200, 'v1.x single-tenant token still works for tcc');
  assert.equal((await hook(A.id, 'cod_confirm', bolnaEvent({ status: 'ringing' }))).json.ignored, 'ringing');
  const bad = await env.call('POST', `/webhooks/bolna?client_id=tcc&agent=receptionist&token=whsec-test`, { raw: '{not json', headers: { 'content-type': 'application/json' } });
  assert.equal(bad.status, 200); assert.equal(bad.json.ok, false);
  assert.equal((await hook('ghost', 'receptionist', bolnaEvent())).json.ok, false);
  const failed = await env.post('/api/v1/calls', { agent: 'cod_confirm', to_number: '+919829033333', variables: { order_id: 'GS-1043', amount: '499', city: 'Jaipur' } }, A.h);
  const f = await hook(A.id, 'cod_confirm', { id: failed.json.callId, status: 'no-answer', telephony_data: { to_number: '+919829033333' } });
  assert.ok(f.json.failed);
  assert.equal((await env.get(`/api/v1/calls/bolna/${failed.json.callId}`, A.h)).json.call.status, 'failed');
  assert.equal((await env.get('/api/v1/usage', A.h)).json.usage.calls, 3, 'unanswered calls are not billed');
});

test('opt-out on a call suppresses the number for that client only', async () => {
  const n = '+919829044444';
  const p = await env.post('/api/v1/calls', { agent: 'feedback', to_number: n, variables: { customer_name: 'Om' } }, A.h);
  const w = await hook(A.id, 'feedback', bolnaEvent({ id: p.json.callId, telephony_data: { call_type: 'outbound', to_number: n }, transcript: 'assistant: feedback?\nuser: mujhe dobara call mat karna' }));
  assert.ok(w.json.optOut && w.json.suppressed); assert.equal(w.json.whatsapp, undefined);
  const again = await env.post('/api/v1/calls', { agent: 'feedback', to_number: n }, A.h);
  assert.ok(again.json.blocked); assert.equal(again.json.code, 'SUPPRESSED');
  assert.ok((await env.post('/api/v1/calls', { agent: 'appointment', to_number: n, variables: { expert: 'Dr. Rao', date: 'Monday', time: '11' } }, B.h)).json.ok, 'other tenants unaffected');
  assert.equal((await env.post('/api/v1/calls', { agent: 'feedback', to_number: n }, B.h)).status, 400, 'Reception tier does not include the feedback agent');
  assert.equal((await env.get('/api/v1/suppression', A.h)).json.suppression.length, 1);
  assert.equal((await env.post('/api/v1/optout', { number: '9829055555' }, A.h)).json.suppressed.until, null, 'a do-not-call request does not expire');
  assert.equal((await env.post('/api/v1/calls', { agent: 'feedback', to_number: '9829055555' }, A.h)).json.code, 'SUPPRESSED');
});

test('promotional consent flow through the API', async () => {
  const n = '+919829066666';
  const blocked = await env.post('/api/v1/calls', { agent: 'cart_recovery', to_number: n, variables: { product: 'Bandhani saree' } }, A.h);
  assert.equal(blocked.json.code, 'NO_CONSENT');
  assert.equal((await env.post('/api/v1/consent', { number: n }, A.h)).status, 400);
  assert.equal((await env.post('/api/v1/consent', { number: n, ref: 'checkout-optin-88', purpose: 'cart_recovery' }, A.h)).status, 201);
  assert.ok((await env.post('/api/v1/calls', { agent: 'cart_recovery', to_number: n, variables: { product: 'Bandhani saree' } }, A.h)).json.ok);
  assert.equal((await env.post('/api/v1/calls', { agent: 'emi_reminder', to_number: n }, A.h)).status, 400, 'agent not in this client\'s plan');
  assert.equal((await env.post('/api/v1/calls', { agent: 'nope', to_number: n }, A.h)).status, 400);
  assert.equal((await env.post('/api/v1/calls', { agent: 'feedback', to_number: '123' }, A.h)).json.code, 'INVALID_NUMBER');
});

test('v1.x endpoints keep working for existing n8n workflows', async () => {
  const r = await env.post('/calls/outbound', { client_id: 'tcc', agent: 'gst_reminder', to_number: '+919829077777', variables: { customer_name: 'Test', return_type: 'GSTR-3B', due_date: '20 Aug' } }, ADMIN);
  assert.ok(r.json.ok); assert.ok(r.json.execution_id); assert.equal(r.json.client_id, 'tcc');
  assert.equal((await env.post('/calls/outbound', { agent: 'gst_reminder', to_number: '+919829077777' })).status, 401);
  assert.equal((await env.post('/calls/outbound', { client_id: 'tcc', agent: 'lead_qualify', to_number: '+919829088888' }, ADMIN)).json.code, 'NO_CONSENT');
  assert.ok((await env.post('/calls/outbound', { client_id: 'tcc', agent: 'lead_qualify', to_number: '+919829088888', consent_ref: 'web-1', variables: { interest: 'GST registration' } }, ADMIN)).json.ok);
  assert.ok((await env.post('/optout', { number: '+919829099999' }, ADMIN)).json.ok);
  assert.equal((await env.get('/billing', ADMIN)).json.mrr, 62000 + 16000 + 6000, 'three seeded clients + Gulab (Growth) + Demo Coaching (Reception)');
  assert.equal((await env.get('/billing/demo-dental', ADMIN)).json.tier, 'Reception');
  assert.equal((await env.get('/billing/ghost', ADMIN)).status, 404);
});

test('elevenlabs webhook is signature-checked and routed by agent id', async () => {
  process.env.ELEVENLABS_WEBHOOK_SECRET = 'el-secret';
  await db.put('agents', `${B.id}:receptionist`, { clientId: B.id, key: 'receptionist', engine: 'elevenlabs', engineAgentId: 'agent_live_1', at: new Date().toISOString() });
  const payload = JSON.stringify({ type: 'post_call_transcription', event_timestamp: 1, data: { agent_id: 'agent_live_1', conversation_id: 'conv_77', status: 'done', transcript: [{ role: 'agent', message: 'Hello' }, { role: 'user', message: 'admission details chahiye, fees kitni hai' }], metadata: { call_duration_secs: 80, phone_call: { direction: 'inbound', external_number: '+919829012121', agent_number: '+911400000002' } }, analysis: { transcript_summary: 'Parent asked about admission fees.', data_collection_results: { name: { value: 'Mr Jain' } } } } });
  const t = Math.floor(Date.now() / 1000);
  const sign = (body) => ({ 'content-type': 'application/json', 'elevenlabs-signature': `t=${t},v0=${hmac('el-secret', `${t}.${body}`)}` });
  assert.equal((await env.call('POST', '/webhooks/elevenlabs', { raw: payload, headers: { 'content-type': 'application/json' } })).status, 401);
  assert.equal((await env.call('POST', '/webhooks/elevenlabs', { raw: payload, headers: sign(payload + ' ') })).status, 401);
  const ok = await env.call('POST', '/webhooks/elevenlabs', { raw: payload, headers: sign(payload) });
  assert.equal(ok.status, 200); assert.equal(ok.json.clientId, B.id); assert.equal(ok.json.lead, `${B.id}:+919829012121`);
  const c = await env.get('/api/v1/calls/elevenlabs/conv_77', B.h);
  assert.equal(c.json.call.summary, 'Parent asked about admission fees.'); assert.equal(c.json.call.name, 'Mr Jain'); assert.equal(c.json.call.direction, 'inbound');
  assert.equal(c.json.call.followUp, 'open'); assert.equal(c.json.call.followUpReason, 'Message taken', 'an answered inbound call is a message for the team');
  assert.ok((await env.call('POST', '/webhooks/elevenlabs', { raw: payload, headers: sign(payload) })).json.duplicate);
  delete process.env.ELEVENLABS_WEBHOOK_SECRET;
});

test('privacy: export and erasure keep the do-not-call entry', async () => {
  const n = '+919829044444';
  const ex = await env.post('/api/v1/privacy/export', { number: n }, A.h);
  assert.equal(ex.json.data.calls.length, 1); assert.equal(ex.json.data.suppression.length, 1);
  assert.equal((await env.post('/api/v1/privacy/export', { number: n }, B.h)).json.data.calls.length <= 1, true);
  const er = await env.post('/api/v1/privacy/erase', { number: n }, A.h);
  assert.equal(er.json.erased.calls, 1); assert.ok(er.json.suppressionKept);
  const after = await env.post('/api/v1/privacy/export', { number: n }, A.h);
  assert.equal(after.json.data.calls.length, 0); assert.equal(after.json.data.suppression.length, 1);
  assert.equal((await env.post('/api/v1/calls', { agent: 'feedback', to_number: n }, A.h)).json.code, 'SUPPRESSED');
  const audit = await env.get('/api/admin/audit', ADMIN);
  assert.ok(audit.json.audit.some((a) => a.action === 'privacy.erase' && !a.target.includes('9044444')), 'audit trail masks the number');
});

test('key rotation revokes the old key immediately', async () => {
  const r = await env.post(`/api/admin/clients/${B.id}/rotate-key`, {}, ADMIN);
  assert.match(r.json.apiKey, /^tcck_/);
  assert.equal((await env.get('/api/v1/me', B.h)).status, 401);
  B.h = { 'x-api-key': r.json.apiKey };
  assert.equal((await env.get('/api/v1/me', B.h)).status, 200);
  await env.patch(`/api/admin/clients/${B.id}`, { status: 'churned' }, ADMIN);
  assert.equal((await env.get('/api/v1/me', B.h)).status, 401, 'churned clients lose API access');
  await env.patch(`/api/admin/clients/${B.id}`, { status: 'active' }, ADMIN);
});

test('clients can maintain their own facts; edits flow into the script on re-provision', async () => {
  const p = await env.patch('/api/v1/me/profile', { hours: 'Mon-Sun 9am-9pm', faqs: [{ q: 'Return policy?', a: '7-day easy returns.' }], tier: 'scale', status: 'active' }, A.h);
  assert.equal(p.json.client.profile.hours, 'Mon-Sun 9am-9pm'); assert.equal(p.json.client.tier, 'growth', 'commercial fields are not client-editable');
  const prev = await env.get('/api/v1/agents/receptionist/preview', A.h);
  assert.match(prev.json.spec.systemPrompt, /7-day easy returns/);
  const res = await env.post(`/api/admin/clients/${A.id}/provision`, {}, ADMIN);
  assert.equal(p.json.assistants, 'updated'); assert.ok(res.json.results.every((r) => r.action === 'unchanged'), 'saving the profile had already sent the change to the assistants');
  assert.ok((await env.post(`/api/admin/clients/${A.id}/provision`, {}, ADMIN)).json.results.every((r) => r.action === 'unchanged'));
});

test('invoices: finalise, signed public link, razorpay webhook marks paid', async () => {
  const month = billing.monthKey();
  assert.equal((await env.post('/api/admin/invoices/finalize', { month }, ADMIN)).status, 400, 'current month needs force');
  const fin = await env.post('/api/admin/invoices/finalize', { month, client_id: A.id, force: true }, ADMIN);
  const inv = fin.json.invoices[0];
  assert.match(inv.number, /^TCC\/\d\d-\d\d\/0001$/); assert.equal(inv.total, 18880);
  const page = await env.get(inv.url);
  assert.equal(page.status, 200); assert.match(page.text, /TAX INVOICE/); assert.match(page.text, /Gulab Sarees/);
  assert.equal((await env.get(inv.url.replace(/t=.*/, 't=forged'))).status, 404);
  assert.equal((await env.get(inv.url.replace(A.id, 'demo-dental'))).status, 404, 'token is bound to the client');
  process.env.RAZORPAY_WEBHOOK_SECRET = 'rzp-secret';
  const body = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_1', reference_id: inv.number, amount_paid: inv.total * 100 } }, payment: { entity: { id: 'pay_9' } } } });
  assert.equal((await env.call('POST', '/webhooks/razorpay', { raw: body, headers: { 'content-type': 'application/json', 'x-razorpay-signature': 'bad' } })).status, 401);
  const paid = await env.call('POST', '/webhooks/razorpay', { raw: body, headers: { 'content-type': 'application/json', 'x-razorpay-signature': hmac('rzp-secret', body) } });
  assert.ok(paid.json.paid);
  const mine = await env.get('/api/v1/invoices', A.h);
  assert.equal(mine.json.invoices[0].status, 'paid'); assert.equal(mine.json.invoices[0].paymentRef, 'pay_9'); assert.equal(mine.json.invoices[0].economics, undefined);
  delete process.env.RAZORPAY_WEBHOOK_SECRET;
});

test('website lead form: consent is mandatory, bots are dropped, team is alerted', async () => {
  alerts.length = 0;
  assert.equal((await env.post('/api/public/lead', { name: 'Asha', phone: '9829013131' })).status, 400);
  assert.equal((await env.post('/api/public/lead', { name: 'Asha', phone: '12', consent: true })).status, 400);
  assert.equal((await env.post('/api/public/lead', { name: 'Bot', phone: '9829013131', consent: true, website: 'http://spam' })).json.id, undefined);
  const ok = await env.post('/api/public/lead', { name: 'Asha', phone: '9829013131', business: 'Asha Clinic', vertical: 'clinic', consent: true, callMe: true });
  assert.equal(ok.status, 201); assert.equal(ok.json.calling, false, 'demo calls are off unless explicitly enabled');
  assert.equal((await env.get('/api/admin/site-leads', ADMIN)).json.leads.length, 1);
  assert.ok(alerts.some((a) => /New website enquiry: Asha/.test(a.message)));
  const consent = await db.list('consent', { where: { clientId: 'tcc', number: '+919829013131' } });
  assert.equal(consent.length, 1); assert.match(consent[0].text, /automated AI assistant/);
  const cat = await env.get('/api/public/catalog');
  assert.equal(cat.json.tiers[0].monthly, 6000); assert.equal(cat.json.engines, undefined, 'public catalogue exposes no infrastructure detail');
});

test('rate limiting on the public form', async () => {
  resetRateLimits();
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await env.post('/api/public/lead', { name: 'A', phone: '1', consent: true })).status);
  assert.deepEqual(codes, [400, 400, 400, 400, 400, 429, 429]);
  resetRateLimits();
});

test('production fails closed when secrets are missing', async () => {
  const save = { ...process.env };
  process.env.NODE_ENV = 'production'; delete process.env.INTERNAL_API_KEY; delete process.env.BOLNA_WEBHOOK_TOKEN;
  const closed = async (label) => {
    assert.equal((await env.get('/api/admin/overview')).status, 503, label);
    assert.equal((await env.get('/api/admin/overview', { 'x-api-key': 'anything' })).status, 503, label);
    assert.equal((await env.get('/metrics')).status, 503, label);
    assert.equal((await env.get('/api/v1/me')).status, 401, label);
    assert.equal((await env.get('/billing')).status, 503, label);
    assert.equal((await env.post('/webhooks/bolna?client_id=tcc&agent=receptionist', bolnaEvent({ id: 'closed-' + label }))).status, 401, label);
    assert.equal((await env.post('/webhooks/elevenlabs', { type: 'post_call_transcription', data: {} })).status, 401, label);
    assert.equal((await env.get('/health')).status, 200, label);
  };
  try {
    await closed('production');
    process.env.ALLOW_INSECURE_DEV = 'true'; await closed('production ignores ALLOW_INSECURE_DEV');
    delete process.env.ALLOW_INSECURE_DEV; process.env.NODE_ENV = 'development'; await closed('development is closed by default too');
    process.env.ALLOW_INSECURE_DEV = 'true'; // the one explicit way to run with no keys, outside production
    assert.equal((await env.get('/api/admin/overview')).status, 200);
    assert.equal((await env.get('/api/v1/me', A.h)).status, 200, 'client keys keep working either way');
  } finally { delete process.env.ALLOW_INSECURE_DEV; process.env.NODE_ENV = save.NODE_ENV; process.env.INTERNAL_API_KEY = save.INTERNAL_API_KEY; process.env.BOLNA_WEBHOOK_TOKEN = save.BOLNA_WEBHOOK_TOKEN; }
});

test("a call event cannot be pinned on another client", async () => {
  // B places a call; A, holding only its own webhook link, reports that call as finished with a huge duration.
  const placed = await env.post('/api/v1/calls', { agent: 'appointment', to_number: '+919829077701', variables: { customer_name: 'Om', expert: 'Dr. Rao', date: 'Monday', time: '11' } }, B.h);
  assert.equal(placed.status, 200, placed.text);
  const before = (await env.get('/api/v1/usage', B.h)).json.usage;
  const forged = await hook(A.id, 'feedback', bolnaEvent({ id: placed.json.callId, conversation_duration: 6000, telephony_data: { call_type: 'outbound', to_number: '+919829077701', duration: 6000 } }));
  assert.equal(forged.json.ok, false); assert.match(forged.json.error, /does not belong/);
  assert.deepEqual((await env.get('/api/v1/usage', B.h)).json.usage, before, "B's minutes are untouched");
  assert.equal((await env.get(`/api/v1/calls/bolna/${placed.json.callId}`, B.h)).json.call.status, 'queued', "B's call record is untouched");
  // the engine's own assistant id decides too: A's link with one of B's assistants in the body
  await db.put('agents', `${B.id}:feedback`, { clientId: B.id, key: 'feedback', engine: 'bolna', engineAgentId: 'bolna-agent-of-b', at: new Date().toISOString() });
  const viaAgent = await hook(A.id, 'feedback', bolnaEvent({ id: 'never-placed-1', agent_id: 'bolna-agent-of-b', conversation_duration: 600 }));
  assert.equal(viaAgent.json.ok, false);
  // B's real webhook for its own call still works
  const real = await hook(B.id, 'appointment', bolnaEvent({ id: placed.json.callId, conversation_duration: 30, telephony_data: { call_type: 'outbound', to_number: '+919829077701', duration: 30 }, transcript: 'user: haan theek hai' }));
  assert.equal(real.json.ok, true, real.text);

  // ElevenLabs: one workspace webhook, so the variables a caller can set must never decide who is billed
  process.env.ELEVENLABS_WEBHOOK_SECRET = 'el-secret-2';
  const t = Math.floor(Date.now() / 1000);
  const send = (payload) => { const raw = JSON.stringify(payload); return env.call('POST', '/webhooks/elevenlabs', { raw, headers: { 'content-type': 'application/json', 'elevenlabs-signature': `t=${t},v0=${hmac('el-secret-2', `${t}.${raw}`)}` } }); };
  const ev = (agent_id, conversation_id, claim) => ({ type: 'post_call_transcription', event_timestamp: t, data: { agent_id, conversation_id, status: 'done', transcript: [{ role: 'user', message: 'hello' }], metadata: { call_duration_secs: 1800 }, conversation_initiation_client_data: { dynamic_variables: { tcc_client_id: claim, tcc_agent_key: 'receptionist' } } } });
  const aUsage = (await env.get('/api/v1/usage', A.h)).json.usage;
  assert.equal((await send(ev('agent_nobody_knows', 'conv_x1', A.id))).json.ok, false, 'unknown assistant: nothing to attribute the minutes to');
  assert.equal((await send(ev('agent_live_1', 'conv_x2', A.id))).json.ok, false, "B's assistant, but the variables name A");
  assert.deepEqual((await env.get('/api/v1/usage', A.h)).json.usage, aUsage);
  delete process.env.ELEVENLABS_WEBHOOK_SECRET;
});

test('invoice links: their own secret, bound to client and month, and they expire', async () => {
  const link = await billing.linkSigner();
  const now = Date.now();
  const tok = link.token(A.id, '2026-07', now);
  assert.match(tok, /^[0-9a-z]+\.[0-9a-f]{32}$/);
  assert.ok(link.check(A.id, '2026-07', tok, now));
  assert.ok(!link.check(B.id, '2026-07', tok, now), 'another client');
  assert.ok(!link.check(A.id, '2026-08', tok, now), 'another month');
  assert.ok(!link.check(A.id, '2026-07', tok, now + 91 * 86400000), 'expired after 90 days');
  const [exp, mac] = tok.split('.');
  assert.ok(!link.check(A.id, '2026-07', `${(parseInt(exp, 36) + 9999999).toString(36)}.${mac}`, now), 'the expiry cannot be pushed out');
  for (const key of [process.env.INTERNAL_API_KEY, process.env.BOLNA_WEBHOOK_TOKEN, 'dev']) assert.notEqual(mac, hmac(key, `invoice:${A.id}:2026-07`).slice(0, 32), 'not derived from a server key');
  assert.equal((await billing.linkSigner()).token(A.id, '2026-07', now), tok, 'stable across calls: the secret is stored');
  assert.ok((await db.get('settings', 'invoice_link_secret')).value.length >= 64);
  for (const bad of ['', 'x', '.', 'zzz.', `.${mac}`, mac]) assert.equal((await env.get(`/invoice/${A.id}/2026-07?t=${bad}`)).status, 404);
});

test('operator-only fields stay with the reseller; webhook addresses must be public', async () => {
  await env.patch(`/api/admin/clients/${A.id}`, { notes: 'pays late, chase on the 5th', crm: { type: 'none' } }, ADMIN);
  const mine = (await env.get('/api/v1/me', A.h)).json.client;
  assert.equal(mine.notes, undefined); assert.equal(mine.crm, undefined); assert.equal(mine.internal, undefined); assert.equal(mine.apiKeyHash, undefined);
  assert.equal(mine.name, 'Gulab Sarees'); assert.ok(mine.profile);
  assert.equal((await env.get('/api/v1/me', { ...ADMIN, 'x-client-id': A.id })).json.client.notes, 'pays late, chase on the 5th', 'the reseller still sees its own note');
  assert.equal((await env.patch('/api/v1/me/profile', { city: 'Jaipur' }, A.h)).json.client.notes, undefined);
  for (const url of ['https://169.254.169.254/latest/meta-data/', 'https://localhost:5432/', 'http://example.com/hook', 'https://10.1.2.3/hook']) {
    assert.equal((await env.patch(`/api/admin/clients/${A.id}`, { webhookUrl: url }, ADMIN)).status, 400, url);
  }
  assert.equal((await env.patch(`/api/admin/clients/${A.id}`, { webhookUrl: 'https://hooks.example.com/tcc' }, ADMIN)).status, 200);
  await env.patch(`/api/admin/clients/${A.id}`, { webhookUrl: '' }, ADMIN);
});

test('website form: names are names, forged addresses do not dodge the limit', async () => {
  resetRateLimits();
  const r = await env.post('/api/public/lead', { name: '<!channel> <https://evil.example|Open lead> Ravi', phone: '9829088801', business: 'Ravi <b>Motors</b>', consent: true });
  assert.equal(r.status, 201, r.text);
  const saved = (await env.get('/api/admin/site-leads', ADMIN)).json.leads.find((l) => l.phone === '+919829088801');
  assert.doesNotMatch(saved.name + saved.business, /[<>|!]|https?:/); assert.match(saved.name, /Ravi/);
  resetRateLimits();
  let last = 0;
  for (let i = 0; i < 7; i++) last = (await env.call('POST', '/api/public/lead', { body: { name: 'Asha', phone: `98290888${10 + i}`, consent: true }, headers: { 'x-forwarded-for': `203.0.113.${i + 1}` } })).status;
  assert.equal(last, 429, 'X-Forwarded-For is ignored unless TRUST_PROXY says a proxy is in front');
  resetRateLimits();
});

test('a refused campaign upload leaves nothing behind', async () => {
  const count = async () => (await db.list('campaign_contacts', { where: { clientId: A.id }, limit: 5000 })).length;
  const before = await count();
  const bad = await env.post('/api/v1/campaigns', { name: 'Bad date', agent: 'feedback', start_at: 'next tuesday-ish', contacts: [{ to: '+919829066601' }, { to: '+919829066602' }] }, A.h);
  assert.equal(bad.status, 400); assert.match(bad.json.error, /start_at/);
  assert.equal(await count(), before, 'no orphan contacts');
  const ok = await env.post('/api/v1/campaigns', { name: 'Trimmed', agent: 'feedback', contacts: [{ to: '+919829066603', vars: { customer_name: 'x'.repeat(5000), 'bad key!': 'y', nested: { a: 1 } } }] }, A.h);
  assert.equal(ok.status, 201, ok.text);
  const c = (await db.list('campaign_contacts', { where: { campaignId: ok.json.campaign.id } }))[0];
  assert.equal(c.vars.customer_name.length, 300); assert.equal(c.vars['bad key!'], undefined); assert.equal(typeof c.vars.nested, 'string');
  await env.post(`/api/v1/campaigns/${ok.json.campaign.id}/cancel`, {}, A.h);
});

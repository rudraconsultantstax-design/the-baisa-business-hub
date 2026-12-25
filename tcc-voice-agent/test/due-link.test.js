// What the client's software needs to write to the customer after a call: what the call was about, and a link to pay.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { boot, db } from './helpers.js';
import { processCallEvent } from '../src/services/events.js';
import { analyzeCall } from '../src/services/analysis.js';
import { rupees, isDueRef, dueInvoice } from '../src/services/due-link.js';
import { sent as alerts } from '../src/integrations/notify.js';
import { hmac } from '../src/util/ids.js';

let env; before(async () => { env = await boot(); }); after(() => env.close());
const LIVE = { DRY_RUN: 'false', RAZORPAY_KEY_ID: 'rzp_test_due', RAZORPAY_KEY_SECRET: 'not-a-real-secret', RAZORPAY_WEBHOOK_SECRET: 'rzp-due' };
const withEnv = async (vars, fn) => { const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]])); Object.assign(process.env, vars); try { return await fn(); } finally { for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v; } };

test('an amount is one amount', () => {
  for (const [said, n] of [['100000', 100000], ['1,00,000', 100000], ['₹ 999/-', 999], ['Rs. 1768.82', 1768.82], ['5000-6000', null], ['50 hazaar', null], ['', null], [null, null], ['0', null], ['-500', null], ['99999999', null]]) assert.equal(rupees(said), n, String(said));
  assert.ok(isDueRef('DUE-INV-7-4000000')); assert.equal(dueInvoice('DUE-INV-7-4000000'), 'INV-7'); assert.ok(!isDueRef('TCC/26-27/0001'));
});

test('"I will call you later" on a reminder is a call back, not a confirmation', () => {
  const later = analyzeCall({ agentKey: 'gst_reminder', transcript: 'assistant: Documents ready hain?\nuser: haan ji main thodi der mein phone lagata hoon', extracted: { callback_time: 'User will call back later, no time given' }, seconds: 24 });
  assert.equal(later.outcome, 'callback');
  const ready = analyzeCall({ agentKey: 'gst_reminder', transcript: 'assistant: Documents ready hain?\nuser: haan ready hain, aaj bhej dunga', extracted: { documents_ready: 'true', callback_time: 'evening' }, seconds: 24 });
  assert.equal(ready.outcome, 'confirmed');
});

test('call.completed says what the call was about, and carries a link for the exact amount', async () => {
  const id = 'tcc', was = await db.get('clients', id); assert.equal(was.internal, true);
  await db.patch('clients', id, { webhookUrl: 'https://203.0.113.10/hook', webhookSecret: 'whsec_test_due' });
  const realFetch = globalThis.fetch, asked = [], got = []; let down = false;
  const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return realFetch(url, opts);
    if (u.startsWith('https://api.razorpay.com/')) {
      if ((opts.method || 'GET') === 'GET') return down ? answer(400, { error: {} }) : answer(200, { payment_links: [] });
      const b = JSON.parse(opts.body); asked.push(b); return answer(200, { id: 'plink_due', short_url: 'https://rzp.io/rzp/due1', status: 'created', reference_id: b.reference_id });
    }
    if (u.startsWith('https://203.0.113.10/')) { got.push(JSON.parse(opts.body)); return answer(200, { ok: true }); }
    return answer(200, { ok: true });
  };
  const ring = async (callId, extracted, vars, said = 'haan, Monday ko kar dunga') => {
    const r = await processCallEvent({ engine: 'bolna', kind: 'completed', status: 'completed', callId, clientId: id, agentKey: 'payment_reminder', direction: 'outbound', toNumber: '+919829055001', seconds: 30, transcript: `assistant: payment\nuser: ${said}`, extracted, vars }); assert.ok(r.ok, JSON.stringify(r));
    for (let i = 0; i < 40 && !got.some((g) => g.data.callId === callId); i++) await new Promise((r) => setTimeout(r, 25));
    return got.find((g) => g.type === 'call.completed' && g.data.callId === callId)?.data;
  };
  const vars = { customer_name: 'Meena', invoice_no: 'INV-7', amount: '40,000', due_date: '5 May', email: 'm@example.in', timezone: 'Asia/Kolkata', webhook_token: 'secret' };
  try {
    await withEnv(LIVE, async () => {
      const d = await ring('due-1', { promised_pay_date: 'Monday', identity_confirmed: 'true' }, vars);
      assert.equal(d.paymentLink, 'https://rzp.io/rzp/due1');
      assert.deepEqual(d.given, { customer_name: 'Meena', invoice_no: 'INV-7', amount: '40,000', due_date: '5 May', email: 'm@example.in' }, 'the values of the list, and nothing of ours');
      assert.equal(asked[0].amount, 4000000); assert.equal(asked[0].reference_id, 'DUE-INV-7-4000000');
      assert.deepEqual([asked[0].notify, asked[0].reminder_enable], [{ sms: false, email: false }, false], 'Razorpay writes to nobody by itself');
      assert.equal((await ring('due-2', { already_paid: 'true' }, vars, 'payment ho gaya hai')).paymentLink, null, 'no link for a bill that is said to be paid');
      assert.equal((await ring('due-3', { dispute: 'true' }, vars, 'yeh bill galat hai')).paymentLink, null, 'nor for one that is said to be wrong');
      assert.equal((await ring('due-4', { identity_confirmed: 'false' }, vars, 'haan bataiye')).paymentLink, null, 'nor when somebody else was on the line');
      down = true; const e = await ring('due-5', { promised_pay_date: 'Monday' }, vars); assert.equal(e.paymentLink, null); assert.equal(e.given.invoice_no, 'INV-7', 'a payment service that is down costs the link, not the event');
      assert.equal(asked.length, 1);
      // The payment comes in: the team hears of it once.
      alerts.length = 0;
      const raw = JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { id: 'plink_due', reference_id: 'DUE-INV-7-4000000', amount_paid: 4000000, customer: { name: 'Meena' } } }, payment: { entity: { id: 'pay_due' } } } });
      const paid = () => env.call('POST', '/webhooks/razorpay', { raw, headers: { 'content-type': 'application/json', 'x-razorpay-signature': hmac('rzp-due', raw) } });
      assert.equal((await paid()).json.paid, true); assert.equal((await paid()).status, 200);
      const told = alerts.filter((a) => /Payment received/.test(a.message)); assert.equal(told.length, 1); assert.match(told[0].message, /40,000.*INV-7 from Meena/);
    });
    const dry = await ring('due-6', { promised_pay_date: 'Monday' }, vars); assert.equal(dry.paymentLink, null, 'without Razorpay there is no link'); assert.equal(dry.given.amount, '40,000');
  } finally { globalThis.fetch = realFetch; await db.put('clients', id, was); }
});

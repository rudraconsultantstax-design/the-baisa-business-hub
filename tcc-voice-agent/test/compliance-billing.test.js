import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, db } from './helpers.js';
import * as compliance from '../src/services/compliance.js';
import * as billing from '../src/services/billing.js';
import { getClient, updateClient, createClient } from '../src/services/clients.js';
import { sent as alerts } from '../src/integrations/notify.js';

const env = await boot();
test.after(() => env.close());
for (const c of await db.list('clients')) await db.patch('clients', c.id, { createdAt: '2026-04-01T00:00:00.000Z', activatedAt: '2026-04-01T00:00:00.000Z' }); // paying clients since April: these tests bill July 2026, and nobody is billed for a month before that
const JULY = new Date('2026-07-15T06:00:00Z'); // 11:30 IST
const withEnv = async (vars, fn) => { const old = {}; for (const k in vars) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } } };

test('calling window: TRAI default, RBI override for lenders, client preference can only narrow', async () => {
  await withEnv({ CALL_WINDOW_START: '9', CALL_WINDOW_END: '21' }, async () => {
    const tcc = await getClient('tcc'), nbfc = await getClient('demo-finance');
    assert.deepEqual(compliance.windowFor(tcc), { start: 9, end: 21 });
    assert.deepEqual(compliance.windowFor(nbfc), { start: 9, end: 19 });
    assert.deepEqual(compliance.windowFor({ ...tcc, callWindow: { start: 6, end: 23 } }), { start: 9, end: 21 }, 'cannot widen past the legal window');
    assert.deepEqual(compliance.windowFor({ ...tcc, callWindow: { start: 11, end: 18 } }), { start: 11, end: 18 });
    const at = (h, m = 0) => new Date(Date.UTC(2026, 6, 15, h, m) - 5.5 * 3600000);
    assert.ok(!compliance.isWithinWindow(tcc, at(8, 59)) && compliance.isWithinWindow(tcc, at(9)) && compliance.isWithinWindow(tcc, at(20, 59)) && !compliance.isWithinWindow(tcc, at(21)));
    assert.ok(compliance.isWithinWindow(tcc, at(19, 30)) && !compliance.isWithinWindow(nbfc, at(19, 30)), 'no collection calls after 7pm');
    const r = await compliance.screenOutbound({ client: tcc, agentKey: 'gst_reminder', toNumber: '+919811100001', now: at(22) });
    assert.equal(r.code, 'OUTSIDE_WINDOW'); assert.ok(r.retryable);
    await withEnv({ SALES_WINDOW_START: undefined }, async () => { // nobody is rung with an offer before ten; a reminder may come at nine
      assert.deepEqual([compliance.windowFor(tcc, 'lead_qualify'), compliance.windowFor(tcc, 'gst_reminder')], [{ start: 10, end: 21 }, { start: 9, end: 21 }]);
      const early = await compliance.screenOutbound({ client: tcc, agentKey: 'reactivation', toNumber: '+919811100001', now: at(9, 30) }); assert.equal(early.code, 'OUTSIDE_WINDOW'); assert.match(early.reason, /10:00 to 21:00/);
      assert.notEqual((await compliance.screenOutbound({ client: tcc, agentKey: 'gst_reminder', toNumber: '+919811100001', now: at(9, 30) })).code, 'OUTSIDE_WINDOW');
    });
  });
});

test('suppression is per client, with a reseller-wide list, and expires', async () => {
  const a = await getClient('demo-dental'), b = await getClient('demo-realtors');
  await compliance.addSuppression(a.id, '98111 00002', 'opt_out');
  assert.ok(await compliance.isSuppressed(a.id, '+919811100002'));
  assert.ok(!(await compliance.isSuppressed(b.id, '+919811100002')), 'one client\'s opt-out does not leak to another');
  assert.equal((await compliance.screenOutbound({ client: a, agentKey: 'appointment', toNumber: '+919811100002', now: JULY })).code, 'SUPPRESSED');
  assert.ok((await compliance.screenOutbound({ client: b, agentKey: 'appointment', toNumber: '+919811100002', now: JULY })).ok);
  await compliance.addSuppression('*', '+919811100003', 'legal_request');
  assert.ok(await compliance.isSuppressed(a.id, '+919811100003') && await compliance.isSuppressed(b.id, '+919811100003'));
  await compliance.addSuppression(a.id, '+919811100004', 'x', { days: -1 });
  assert.ok(!(await compliance.isSuppressed(a.id, '+919811100004')), 'expired entries no longer block');
});

test('promotional calls need consent; an opt-out revokes consent', async () => {
  const c = await getClient('demo-realtors');
  const n = '+919811100010';
  assert.equal((await compliance.screenOutbound({ client: c, agentKey: 'lead_qualify', toNumber: n, now: JULY })).code, 'NO_CONSENT');
  assert.ok((await compliance.screenOutbound({ client: c, agentKey: 'lead_qualify', toNumber: n, consentRef: 'form-1', now: JULY })).ok);
  await compliance.logConsent({ clientId: c.id, number: n, purpose: 'lead_qualify', source: 'test', ref: 'form-1' });
  assert.ok((await compliance.screenOutbound({ client: c, agentKey: 'lead_qualify', toNumber: n, now: JULY })).ok, 'logged consent is enough');
  assert.ok(!(await compliance.hasConsent('demo-dental', n)), 'consent is not shared across clients');
  await compliance.addSuppression(c.id, n, 'opt_out_on_call');
  assert.ok(!(await compliance.hasConsent(c.id, n)), 'opt-out revoked the consent');
  await compliance.removeSuppression(c.id, n);
  assert.equal((await compliance.screenOutbound({ client: c, agentKey: 'lead_qualify', toNumber: n, now: JULY })).code, 'NO_CONSENT');
  assert.ok((await compliance.screenOutbound({ client: c, agentKey: 'site_visit', toNumber: n, now: JULY })).ok, 'service calls do not need marketing consent');
});

test('DLT is enforced for promotional calls when required', async () => {
  await withEnv({ REQUIRE_DLT_FOR_PROMO: 'true' }, async () => {
    const c = await getClient('demo-realtors');
    assert.equal((await compliance.screenOutbound({ client: c, agentKey: 'lead_qualify', toNumber: '+919811100020', consentRef: 'r', now: JULY })).code, 'DLT_REQUIRED');
    const ok = { ...c, dlt: { entityId: '1101234567890123456', promoHeader: '140123' } };
    assert.ok((await compliance.screenOutbound({ client: ok, agentKey: 'lead_qualify', toNumber: '+919811100020', consentRef: 'r', now: JULY })).ok);
    assert.ok((await compliance.screenOutbound({ client: c, agentKey: 'appointment', toNumber: '+919811100020', now: JULY })).ok, 'service calls unaffected');
  });
});

test('DND scrub blocks registered numbers and fails closed when the service is down', async () => {
  let mode = 'dnd';
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { if (mode === 'down') { res.statusCode = 500; return res.end('x'); } const n = JSON.parse(b).numbers[0]; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ results: { [n]: { dnd: mode === 'dnd' } } })); }); }).listen(0);
  await new Promise((r) => srv.once('listening', r));
  try {
    await withEnv({ DND_SCRUB_URL: `http://127.0.0.1:${srv.address().port}/scrub` }, async () => {
      const c = await getClient('demo-realtors');
      const n = '+919811100030';
      mode = 'clear'; assert.ok((await compliance.screenOutbound({ client: c, agentKey: 'lead_qualify', toNumber: n, consentRef: 'r', now: JULY })).ok);
      mode = 'dnd'; assert.equal((await compliance.screenOutbound({ client: c, agentKey: 'lead_qualify', toNumber: n, consentRef: 'r', now: JULY })).code, 'DND_BLOCKED', 'a bare reference is not enough for a number on the register');
      mode = 'down'; const r = await compliance.screenOutbound({ client: c, agentKey: 'lead_qualify', toNumber: n, consentRef: 'r', now: JULY });
      assert.equal(r.code, 'DND_UNAVAILABLE'); assert.ok(r.retryable);
      mode = 'down'; assert.ok((await compliance.screenOutbound({ client: c, agentKey: 'appointment', toNumber: n, now: JULY })).ok, 'service calls are not scrubbed');
    });
  } finally { srv.close(); }
});

test('frequency cap, inactive clients, invalid numbers, trial minute cap', async () => {
  const c = await getClient('demo-dental');
  const n = '+919811100040', day = compliance.ist(JULY).day;
  for (let i = 0; i < 3; i++) await db.put('calls', `bolna:freq-${i}`, { clientId: c.id, to: n, day, at: JULY.toISOString() });
  assert.equal((await compliance.screenOutbound({ client: c, agentKey: 'appointment', toNumber: n, now: JULY })).code, 'FREQUENCY_CAP');
  assert.ok((await compliance.screenOutbound({ client: c, agentKey: 'appointment', toNumber: n, now: new Date(JULY.getTime() + 86400000) })).ok, 'cap resets next day');
  assert.equal((await compliance.screenOutbound({ client: { ...c, status: 'paused' }, agentKey: 'appointment', toNumber: n, now: JULY })).code, 'CLIENT_INACTIVE');
  assert.equal((await compliance.screenOutbound({ client: c, agentKey: 'appointment', toNumber: '12345', now: JULY })).code, 'INVALID_NUMBER');
  const { client: trial } = await createClient({ name: 'Trial Co', vertical: 'education', tier: 'reception' });
  const tc = await getClient(trial.id);
  assert.equal(tc.status, 'trial');
  await billing.recordUsage({ clientId: tc.id, callId: 'trial-big', seconds: 100 * 60, now: JULY });
  assert.equal((await compliance.screenOutbound({ client: tc, agentKey: 'appointment', toNumber: '+919811100041', now: JULY })).code, 'MINUTE_CAP');
});

test('usage metering is idempotent per engine call id', async () => {
  const r1 = await billing.recordUsage({ clientId: 'tcc', callId: 'dup-1', seconds: 61, now: JULY });
  const r2 = await billing.recordUsage({ clientId: 'tcc', callId: 'dup-1', seconds: 999, now: JULY });
  assert.equal(r1.seconds, 61); assert.ok(r2.duplicate);
  assert.ok(!(await billing.recordUsage({ engine: 'elevenlabs', clientId: 'tcc', callId: 'dup-1', seconds: 10, now: JULY })).duplicate, 'ids are namespaced per engine');
  const parallel = await Promise.all(Array.from({ length: 8 }, () => billing.recordUsage({ clientId: 'tcc', callId: 'race-1', seconds: 30, now: JULY })));
  assert.equal(parallel.filter((r) => !r.duplicate).length, 1, 'concurrent retries bill exactly once');
});

test('invoice maths: the Demo Dental worked example (intra-state CGST+SGST)', async () => {
  await billing.recordUsage({ clientId: 'demo-dental', callId: 'sd-1', seconds: 650 * 60, agentKey: 'appointment', now: JULY });
  const i = await billing.computeInvoice('demo-dental', '2026-07');
  assert.deepEqual(i.lineItems, { base: 6000, overage: 2250, setup: 15000 });
  assert.equal(i.minutes, 650); assert.equal(i.overageMinutes, 150); assert.equal(i.usagePct, 130);
  assert.equal(i.subtotal, 23250); assert.equal(i.taxType, 'CGST+SGST');
  assert.equal(i.cgst, 2092.5); assert.equal(i.sgst, 2092.5); assert.equal(i.igst, 0); assert.equal(i.gst, 4185);
  assert.equal(i.total, 27435); assert.equal(i.amountInWords, 'Rupees Twenty Seven Thousand Four Hundred Thirty Five Only');
  assert.equal(i.economics.cost, 3575); assert.equal(i.economics.profit, 4675); assert.equal(i.economics.marginPct, 56.7);
  assert.equal(i.lines.length, 3);
  assert.equal((await billing.computeInvoice('demo-dental', '2026-06')).lineItems.setup, 0, 'no setup fee before its month');
  assert.ok((await billing.computeInvoice('nope', '2026-07')).error);
  assert.ok((await billing.computeInvoice('demo-dental', '2026-7')).error);
});

test('inter-state clients are charged IGST; overrides and low-margin flag', async () => {
  await updateClient('demo-finance', { gstin: '27ABCDE1234F1Z0' }); // Maharashtra
  await billing.recordUsage({ clientId: 'demo-finance', callId: 'mf-1', seconds: 6000 * 60, now: JULY });
  const i = await billing.computeInvoice('demo-finance', '2026-07');
  assert.equal(i.placeOfSupply, '27'); assert.equal(i.taxType, 'IGST');
  assert.equal(i.lineItems.overage, 2000 * 8, 'client-specific overage rate');
  assert.equal(i.subtotal, 56000); assert.equal(i.igst, 10080); assert.equal(i.cgst, 0); assert.equal(i.total, 66080);
  assert.equal(i.economics.marginPct, 41.1);
  await withEnv({ COGS_PER_MIN: '7' }, async () => assert.ok((await billing.computeInvoice('demo-finance', '2026-07')).economics.lowMargin));
});

test('finalising issues sequential invoice numbers per financial year, once', async () => {
  const a = await billing.finalizeInvoice('demo-dental', '2026-07', { now: new Date('2026-08-01T04:00:00Z') });
  const b = await billing.finalizeInvoice('demo-finance', '2026-07', { now: new Date('2026-08-01T05:00:00Z') }); // the series follows the invoice date
  assert.equal(a.number, 'TCC/26-27/0001'); assert.equal(b.number, 'TCC/26-27/0002');
  assert.equal(a.status, 'issued'); assert.equal(a.dueAt.slice(0, 10), '2026-08-08');
  const again = await billing.finalizeInvoice('demo-dental', '2026-07');
  assert.equal(again.number, 'TCC/26-27/0001'); assert.ok(again.alreadyFinalized);
  await billing.recordUsage({ clientId: 'demo-dental', callId: 'late', seconds: 6000, now: JULY });
  assert.equal((await billing.getInvoice('demo-dental', '2026-07')).total, 27435, 'an issued invoice never changes');
  const paid = await billing.markPaid('demo-dental', '2026-07', { ref: 'UTR123', method: 'upi' });
  assert.equal(paid.status, 'paid'); assert.equal(paid.paymentRef, 'UTR123');
  assert.equal((await billing.markPaidByNumber('TCC/26-27/0002', { method: 'razorpay' })).status, 'paid');
  assert.equal(await billing.markPaid('tcc', '2026-07'), null);
  const trial = await billing.finalizeInvoice((await db.list('clients', { where: { status: 'trial' } }))[0].id, '2026-07');
  assert.equal(trial.skipped, 'nothing to bill'); assert.equal(trial.number, undefined, 'no invoice number is burnt on a zero invoice');
  const html = billing.renderInvoiceHtml(await billing.getInvoice('demo-dental', '2026-07'));
  assert.match(html, /TAX INVOICE/); assert.match(html, /TCC\/26-27\/0001/); assert.match(html, /CGST @ 9%/); assert.match(html, /₹27,435/); assert.match(html, /PAID/);
  assert.doesNotMatch(html, /<script>|onclick=/, 'invoice page works under a strict CSP');
});

test('portfolio totals and one-time usage alerts', async () => {
  const p = await billing.portfolio('2026-07');
  assert.equal(p.mrr, 62000); assert.equal(p.arr, 744000);
  assert.ok(p.invoices.every((i) => i.clientId !== 'tcc'), 'internal account is not billed');
  alerts.length = 0;
  const c = await getClient('demo-realtors');
  await billing.recordUsage({ clientId: c.id, callId: 'mr-80', seconds: 1250 * 60, now: JULY });
  assert.equal((await billing.checkUsageAlerts(c, '2026-07')).level, 80);
  assert.equal(await billing.checkUsageAlerts(c, '2026-07'), null, 'not repeated');
  await billing.recordUsage({ clientId: c.id, callId: 'mr-100', seconds: 300 * 60, now: JULY });
  assert.equal((await billing.checkUsageAlerts(c, '2026-07')).level, 100);
  assert.equal(alerts.length, 2); assert.match(alerts[1].message, /overage billing/);
});

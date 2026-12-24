// Invoices, GST, usage statistics, the admin invoice routes and the operator CLI.
// Every test here pins one way money went wrong: who is billed for which month, numbering under
// concurrency, dates and series, place of supply, the one-time setup fee, paise, and the issuing rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, db, ADMIN } from './helpers.js';
import * as billing from '../src/services/billing.js';
import * as stats from '../src/services/stats.js';
import * as envMod from '../src/config/env.js';
import * as money from '../src/util/money.js';
import { createClient, getClient, updateClient } from '../src/services/clients.js';
import { processCallEvent } from '../src/services/events.js';
import * as bolna from '../src/engines/bolna.js';
import { sent as alerts } from '../src/integrations/notify.js';

const env = await boot();
test.after(() => env.close());
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const withEnv = async (vars, fn) => {
  const old = {};
  for (const k in vars) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } }
};

// A client whose whole history is set by the test: the lifecycle stamps (createdAt, activatedAt, churnedAt)
// are written straight into its record, replacing whatever was stamped when it was created just now.
let made = 0;
async function client(fields = {}, stamps = {}) {
  const { client: c } = await createClient({ vertical: 'clinic', tier: 'reception', status: 'active', stateCode: '08', ...fields, name: `Money ${++made} ${fields.name || 'Traders'}`, id: undefined });
  const { activatedAt, churnedAt, ...doc } = await getClient(c.id);
  await db.put('clients', c.id, { ...doc, ...stamps });
  return c.id;
}
const since = (day) => ({ createdAt: `${day}T05:00:00.000Z` }); // created that day; nothing says when it started paying
const paying = (day) => ({ ...since(day), activatedAt: `${day}T05:00:00.000Z` }); // signed up as a paying client that day
const use = (clientId, callId, minutes, day) => billing.recordUsage({ clientId, callId, seconds: Math.round(minutes * 60), now: new Date(`${day}T06:00:00Z`) });
const seqOf = (number) => Number(String(number).split('/').pop());
const firstOf = (month) => new Date(`${money.nextMonth(month)}-01T03:00:00Z`); // the morning of the 1st, India time: when a month is invoiced

test('money is printed with whole rupees or exactly two paise digits, and the minus sign before the ₹', () => {
  assert.equal(money.inr(4999.5), '₹4,999.50');
  assert.equal(money.inr(-0.4), '-₹0.40');
  assert.equal(money.inr(7080), '₹7,080');
  assert.equal(money.inr(27435), '₹27,435');
  assert.equal(money.inr(1234567.891), '₹12,34,567.89');
  assert.equal(money.inr(-0.001), '₹0', 'less than a paisa is nothing, not minus nothing');
  assert.equal(money.inr2(-12), '-₹12.00');
  assert.equal(money.inr2(5), '₹5.00');
});

test('a client that left is invoiced for every month up to and including the month it left', async () => {
  const id = await client({}, paying('2026-03-10'));
  await use(id, 'ch-1', 30, '2026-06-10');
  await db.patch('clients', id, { status: 'churned', churnedAt: '2026-06-20T06:00:00.000Z' });
  const june = await billing.computeInvoice(id, '2026-06');
  assert.equal(june.billable, true); assert.equal(june.lineItems.base, 6000);
  const run = await billing.finalizeAll('2026-06', { actor: 'test', now: firstOf('2026-06') });
  const mine = run.find((i) => i.clientId === id);
  assert.match(mine.number, /^TCC\/26-27\/\d{4}$/, 'the final month is invoiced although the client is churned today');
  assert.equal(mine.total, 7080);

  const july = await billing.computeInvoice(id, '2026-07');
  assert.equal(july.billable, false); assert.equal(july.total, 0); assert.match(july.notBillable, /left in June 2026/);
  const skipped = await billing.finalizeInvoice(id, '2026-07', { now: firstOf('2026-07') });
  assert.equal(skipped.skipped, 'nothing to bill'); assert.equal(skipped.number, undefined);
  assert.ok(!(await billing.portfolio('2026-07')).invoices.some((i) => i.clientId === id));

  // The statistics show the final bill for June and no bill after it.
  const s = await stats.clientStats(id, '2026-06');
  assert.equal(s.invoice.number, mine.number); assert.equal(s.invoice.total, 7080);
  const after = (await stats.clientStats(id, '2026-07')).invoice;
  assert.equal(after.total, 0); assert.equal(after.billable, false);

  // A record from before the stamps existed: a paying client (it has been invoiced) that left when its
  // record was last changed.
  const old = await client({}, since('2026-03-10'));
  await billing.finalizeInvoice(old, '2026-04', { now: firstOf('2026-04') });
  await db.patch('clients', old, { status: 'churned', updatedAt: '2026-05-18T06:00:00.000Z' });
  assert.equal((await billing.computeInvoice(old, '2026-05')).lineItems.base, 6000);
  assert.match((await billing.finalizeInvoice(old, '2026-05', { now: firstOf('2026-05') })).number, /^TCC\//);
  assert.equal((await billing.computeInvoice(old, '2026-06')).billable, false);
});

test('nobody is billed for a month before they were a client; trial months are free; the month of activation is billed in full', async () => {
  const id = await client({ status: 'trial' }, since('2026-04-20'));
  await use(id, 'lc-1', 40, '2026-05-10');

  const march = await billing.computeInvoice(id, '2026-03');
  assert.equal(march.billable, false); assert.equal(march.total, 0); assert.equal(march.lines.length, 0);
  assert.match(march.notBillable, /was not a client yet in March 2026/);
  assert.equal((await billing.finalizeInvoice(id, '2026-03')).skipped, 'nothing to bill');
  assert.ok(!(await billing.portfolio('2026-03')).invoices.some((i) => i.clientId === id), 'no draft in the register either');
  const page = billing.renderInvoiceHtml(march);
  assert.match(page, /NO INVOICE FOR MARCH 2026/); assert.doesNotMatch(page, /TAX INVOICE/);

  const may = await billing.computeInvoice(id, '2026-05');
  assert.equal(may.trial, true); assert.equal(may.lineItems.base, 0); assert.equal(may.total, 0);

  // It becomes a paying client on 5 June. May stays a trial month whatever the status is today.
  await db.patch('clients', id, { status: 'active', activatedAt: '2026-06-05T06:00:00.000Z' });
  const mayLater = await billing.computeInvoice(id, '2026-05');
  assert.equal(mayLater.trial, true); assert.equal(mayLater.lineItems.base, 0, 'a month spent on trial is not billed after the client converts');
  assert.equal((await billing.finalizeInvoice(id, '2026-05', { now: firstOf('2026-05') })).skipped, 'nothing to bill');
  const june = await billing.computeInvoice(id, '2026-06');
  assert.equal(june.trial, false); assert.equal(june.lineItems.base, 6000, 'the month of activation is billed in full');

  // A record from before activatedAt existed, not on trial: paying since it was created.
  const old = await client({}, since('2026-04-20'));
  assert.equal((await billing.computeInvoice(old, '2026-04')).lineItems.base, 6000);
  assert.equal((await billing.computeInvoice(old, '2026-03')).billable, false);

  // Left during its trial (never activated, never invoiced): no plan fee for the month it left, and the
  // month-end run sends it nothing.
  const gone = await client({ status: 'trial' }, since('2026-04-20'));
  await db.patch('clients', gone, { status: 'churned', churnedAt: '2026-05-25T06:00:00.000Z' });
  assert.equal((await billing.computeInvoice(gone, '2026-05')).lineItems.base, 0);
  assert.equal((await billing.finalizeInvoice(gone, '2026-05', { now: firstOf('2026-05') })).skipped, 'nothing to bill');
  // A record that says outright it never became a paying client is not charged, paused or not.
  const never = await client({ status: 'paused' }, { ...since('2026-04-20'), activatedAt: null });
  assert.equal((await billing.computeInvoice(never, '2026-05')).lineItems.base, 0);
});

test('the register of a month keeps every invoice issued for it, whatever the client is today', async () => {
  const id = await client({}, paying('2026-02-01'));
  const inv = await billing.finalizeInvoice(id, '2026-02', { now: firstOf('2026-02') });
  assert.match(inv.number, /^TCC\/25-26\/\d{4}$/);
  await db.patch('clients', id, { status: 'churned', churnedAt: '2026-02-25T06:00:00.000Z' });
  const p = await billing.portfolio('2026-02');
  assert.ok(p.invoices.some((i) => i.number === inv.number), 'an issued invoice does not vanish when the client churns');
  assert.ok(p.outstanding >= inv.total); assert.equal(p.billed, p.issuedTotal + p.draftTotal); assert.ok(p.issuedTotal >= inv.total);
  await db.del('clients', id);
  const listed = (await env.get('/api/admin/invoices?month=2026-02', ADMIN)).json;
  assert.ok(listed.invoices.some((i) => i.number === inv.number && i.url), 'nor when its record is gone');
});

test('overlapping runs give one invoice and leave no gap in the numbers', async () => {
  const a = await client({}, paying('2026-01-05')), b = await client({}, paying('2026-01-05'));
  const now = firstOf('2026-01');
  const results = await Promise.all(Array.from({ length: 6 }, () => billing.finalizeInvoice(a, '2026-01', { now })));
  assert.equal(new Set(results.map((r) => r.number)).size, 1);
  assert.match(results[0].number, /^TCC\/25-26\/\d{4}$/);
  assert.equal(results.filter((r) => !r.alreadyFinalized).length, 1, 'issued once');
  const next = await billing.finalizeInvoice(b, '2026-01', { now });
  assert.equal(seqOf(next.number), seqOf(results[0].number) + 1, 'the losing runs did not use up numbers');

  // A run that died after claiming the row and before writing the number: the claim is not an invoice,
  // and the next run completes it with the next number.
  const c = await client({}, paying('2026-01-05'));
  const draft = await billing.computeInvoice(c, '2026-01');
  await db.insert('invoices', `${c}:2026-01`, { ...draft, status: 'issuing', claim: 'dead-run', claimedAt: new Date(Date.now() - 5 * 60000).toISOString(), at: now.toISOString() });
  assert.equal(await billing.getInvoice(c, '2026-01'), null);
  assert.equal((await billing.portfolio('2026-01')).invoices.find((i) => i.clientId === c).status, 'draft');
  assert.ok(!(await billing.listInvoices(c)).length);
  const resumed = await Promise.all([billing.finalizeInvoice(c, '2026-01', { now }), billing.finalizeInvoice(c, '2026-01', { now })]);
  assert.equal(resumed[0].number, resumed[1].number);
  assert.equal(seqOf(resumed[0].number), seqOf(next.number) + 1);
  assert.equal((await billing.getInvoice(c, '2026-01')).claim, undefined);

  // A claim held by a run that is still at work is left alone: no second number is taken for it.
  const d = await client({}, paying('2026-01-05')), e = await client({}, paying('2026-01-05'));
  await db.insert('invoices', `${d}:2026-01`, { ...(await billing.computeInvoice(d, '2026-01')), status: 'issuing', claim: 'busy-run', claimedAt: new Date().toISOString(), at: now.toISOString() });
  const waiting = await billing.finalizeInvoice(d, '2026-01', { now });
  assert.equal(waiting.number, undefined); assert.ok(waiting.pending); assert.match(waiting.error, /being issued by another run/);
  assert.equal(seqOf((await billing.finalizeInvoice(e, '2026-01', { now })).number), seqOf(resumed[0].number) + 1);
});

test('the invoice date is the India-time calendar date, and the number series follows that date', async () => {
  const id = await client({}, paying('2026-08-03'));
  // 19:00 UTC on 31 August is 00:30 on 1 September in India.
  const aug = await billing.finalizeInvoice(id, '2026-08', { now: new Date('2026-08-31T19:00:00Z') });
  assert.equal(aug.invoiceDate, '2026-09-01'); assert.equal(aug.dueDate, '2026-09-08');
  assert.equal(aug.issuedAt, '2026-08-31T19:00:00.000Z', 'the exact time is kept as well');
  const html = billing.renderInvoiceHtml(aug);
  assert.match(html, /Invoice date: 01 Sep 2026 · Due: 08 Sep 2026/);
  assert.doesNotMatch(html, /2026-08-31|31 Aug 2026/);
  // An invoice issued before the dates were stored prints the same India-time date.
  assert.match(billing.renderInvoiceHtml({ ...aug, invoiceDate: undefined, dueDate: undefined }), /Invoice date: 01 Sep 2026 · Due: 08 Sep 2026/);

  // March usage invoiced in the first hours of 1 April belongs to the new financial year's series.
  const march = await billing.finalizeInvoice(id, '2027-03', { now: new Date('2027-03-31T20:00:00Z') });
  assert.equal(march.invoiceDate, '2027-04-01');
  assert.equal(march.number, 'TCC/27-28/0001');
});

test('place of supply: the GSTIN state, else the state on the record, else assumed and said so', async () => {
  const m = '2026-09';
  const mh = await client({ stateCode: '27' }, paying('2026-09-01')); // unregistered, Maharashtra
  const i = await billing.computeInvoice(mh, m);
  assert.equal(i.placeOfSupply, '27'); assert.equal(i.placeOfSupplyName, 'Maharashtra'); assert.equal(i.placeOfSupplyAssumed, false);
  assert.equal(i.taxType, 'IGST'); assert.equal(i.igst, 1080); assert.equal(i.cgst, 0);
  const html = billing.renderInvoiceHtml(i);
  assert.match(html, /Place of supply: Maharashtra \(27\)/); assert.match(html, /State: Rajasthan \(08\)/); assert.match(html, /GSTIN: Unregistered/);

  const none = await client({ stateCode: undefined }, paying('2026-09-01')); // no GSTIN and no state
  const j = await billing.computeInvoice(none, m);
  assert.equal(j.placeOfSupply, '08'); assert.equal(j.placeOfSupplyAssumed, true); assert.equal(j.taxType, 'CGST+SGST');
  assert.ok(j.warnings.some((w) => /No state is saved/.test(w) && /Rajasthan \(08\)/.test(w) && /before issuing/.test(w)));
  assert.match(billing.renderInvoiceHtml(j), /Check before issuing\.<\/strong> No state is saved/);
  assert.ok(!i.warnings.length);

  // The GSTIN decides, even over a different state left on an old record.
  await db.patch('clients', mh, { gstin: '29ABCDE1234F1Z5', stateCode: '27' });
  const k = await billing.computeInvoice(mh, m);
  assert.equal(k.placeOfSupply, '29'); assert.equal(k.placeOfSupplyName, 'Karnataka'); assert.equal(k.buyer.stateCode, '29');
});

test('the setup fee is charged exactly once', async () => {
  const id = await client({ setupBilledMonth: '2026-05' }, paying('2026-05-02'));
  assert.equal((await billing.computeInvoice(id, '2026-05')).lineItems.setup, 15000);
  assert.equal((await billing.computeInvoice(id, '2026-04')).lineItems.setup, 0, 'never before its month');
  assert.equal((await billing.computeInvoice(id, '2026-06')).lineItems.setup, 15000, 'on every later draft until one invoice carries it');
  const may = await billing.finalizeInvoice(id, '2026-05', { now: firstOf('2026-05') });
  assert.equal((await billing.computeInvoice(id, '2026-06')).lineItems.setup, 0);
  assert.equal(may.lineItems.setup, 15000); assert.equal(may.total, 24780);
  assert.equal((await getClient(id)).setupInvoicedIn, may.number, 'the client is stamped with the invoice the fee was billed on');
  // Moving the month on the record afterwards does not bill it again.
  await updateClient(id, { setupBilledMonth: '2026-07' });
  assert.equal((await getClient(id)).setupInvoicedIn, may.number);
  assert.equal((await billing.computeInvoice(id, '2026-07')).lineItems.setup, 0);
  // Nor does a record whose fee was invoiced before the stamp existed.
  await db.patch('clients', id, { setupInvoicedIn: null });
  assert.equal((await billing.computeInvoice(id, '2026-07')).lineItems.setup, 0);

  // The month chosen for the fee has already been invoiced: it goes on the next invoice instead of being lost.
  const late = await client({}, paying('2026-05-02'));
  const issued = await billing.finalizeInvoice(late, '2026-05', { now: firstOf('2026-05') });
  await updateClient(late, { setupBilledMonth: '2026-05' });
  assert.equal((await billing.getInvoice(late, '2026-05')).total, issued.total, 'an issued invoice never changes');
  const june = await billing.computeInvoice(late, '2026-06');
  assert.equal(june.lineItems.setup, 15000);
  assert.ok(june.warnings.some((w) => /meant for May 2026/.test(w) && /already been issued/.test(w)));
  assert.equal((await billing.computeInvoice(late, '2026-07')).lineItems.setup, 15000, 'on whichever invoice is issued first');
  const juneInv = await billing.finalizeInvoice(late, '2026-06', { now: firstOf('2026-06') });
  assert.equal(juneInv.lineItems.setup, 15000);
  assert.equal((await getClient(late)).setupInvoicedIn, juneInv.number);
  assert.equal((await billing.computeInvoice(late, '2026-07')).lineItems.setup, 0);

  // A month that is not a month is said out loud instead of silently never matching.
  const junk = await client({}, paying('2026-05-02'));
  await db.patch('clients', junk, { setupBilledMonth: 'July 2026' });
  const d = await billing.computeInvoice(junk, '2026-07');
  assert.equal(d.lineItems.setup, 0);
  assert.ok(d.warnings.some((w) => /setup-fee month/.test(w) && /July 2026/.test(w)));
});

test('every line is quantity times rate to the paisa and the totals are the sum of the lines', async () => {
  const id = await client({}, paying('2026-09-01'));
  await billing.recordUsage({ clientId: id, callId: 'ln-1', seconds: 30605, now: new Date('2026-09-10T06:00:00Z') }); // 510.08 minutes
  const i = await billing.computeInvoice(id, '2026-09');
  const extra = i.lines.find((l) => /Additional usage/.test(l.description));
  assert.equal(extra.qty, 10.08); assert.equal(extra.rate, 15); assert.equal(extra.amount, 151.2, 'not rounded to 151');
  for (const l of i.lines) assert.equal(Math.round(l.qty * l.rate * 100), Math.round(l.amount * 100), l.description);
  assert.equal(i.lineItems.overage, 151.2); assert.equal(i.subtotal, 6151.2);
  assert.equal(Math.round(i.lines.reduce((s, l) => s + l.amount, 0) * 100), Math.round(i.subtotal * 100));
  assert.equal(i.cgst, 553.61); assert.equal(i.sgst, 553.61); assert.equal(i.gst, 1107.22);
  assert.equal(i.total, 7258); assert.equal(i.roundOff, -0.42);
  assert.equal(Math.round((i.subtotal + i.gst + i.roundOff) * 100), i.total * 100);
  const html = billing.renderInvoiceHtml(i);
  assert.match(html, /₹151\.20/); assert.match(html, /₹6,151\.20/); assert.match(html, /-₹0\.42/);
});

test('custom prices stored as text are read as numbers, and junk never crashes or bills ₹1', async () => {
  const id = await client({}, paying('2026-09-01'));
  await use(id, 'ov-1', 600, '2026-09-10');
  await db.patch('clients', id, { monthlyOverride: '5000', overageOverride: '9' });
  let i = await billing.computeInvoice(id, '2026-09');
  assert.equal(i.lineItems.base, 5000); assert.equal(i.lineItems.overage, 900); assert.equal(i.subtotal, 5900); assert.equal(i.total, 6962);
  assert.ok(!i.warnings.length);

  await db.patch('clients', id, { monthlyOverride: true, overageOverride: [7000] });
  i = await billing.computeInvoice(id, '2026-09');
  assert.equal(i.lineItems.base, 6000, 'the plan price, not ₹1'); assert.equal(i.overageRate, 15); assert.equal(i.subtotal, 7500);
  assert.ok(i.warnings.some((w) => /custom monthly fee/.test(w) && /not a number/.test(w)));
  assert.ok(i.warnings.some((w) => /custom extra-minute rate/.test(w)));

  await db.patch('clients', id, { monthlyOverride: '', overageOverride: null });
  i = await billing.computeInvoice(id, '2026-09');
  assert.equal(i.lineItems.base, 6000); assert.ok(!i.warnings.length, 'blank means the plan price');
  await db.patch('clients', id, { monthlyOverride: 'five thousand' });
  assert.equal((await billing.computeInvoice(id, '2026-09')).lineItems.base, 6000);
  assert.match(billing.renderInvoiceHtml(await billing.computeInvoice(id, '2026-09')), /TAX INVOICE/);

  const t = await client({ status: 'trial' }, since('2026-09-01'));
  await db.patch('clients', t, { minuteCap: '50' });
  assert.equal((await billing.computeInvoice(t, '2026-09')).includedMinutes, 50);
  await db.patch('clients', t, { minuteCap: {} });
  assert.equal((await billing.computeInvoice(t, '2026-09')).includedMinutes, 100);
});

test("the reseller's own account never gets a tax invoice", async () => {
  const r = await billing.finalizeInvoice('tcc', billing.monthKey(), { now: new Date() });
  assert.equal(r.skipped, 'internal account'); assert.equal(r.number, undefined);
  assert.equal(await billing.getInvoice('tcc', billing.monthKey()), null);
  const api = await env.post('/api/admin/invoices/finalize', { month: billing.monthKey(), client_id: 'tcc', force: true }, ADMIN);
  assert.equal(api.status, 200); assert.equal(api.json.invoices[0].skipped, 'internal account'); assert.equal(api.json.invoices[0].url, null); assert.equal(api.json.issued, 0);
});

test('issuing over the API: a finished month, the running month only with force, a future month never', async () => {
  const running = billing.monthKey(), last = money.prevMonth(running), future = money.nextMonth(running);
  const id = await client({}, paying(`${last}-02`));
  const post = (body) => env.post('/api/admin/invoices/finalize', body, ADMIN);

  for (const body of [{ month: future, force: true }, { month: future, client_id: id, force: true }, { month: '2099-01', force: true }]) {
    const r = await post(body);
    assert.equal(r.status, 400, JSON.stringify(body)); assert.equal(r.json.ok, false); assert.match(r.json.error, /has not started yet/);
  }
  for (const force of [undefined, false, 'true', 1, 'yes']) {
    const r = await post({ month: running, client_id: id, force });
    assert.equal(r.status, 400, `force: ${force}`); assert.match(r.json.error, /is not over yet/);
  }
  assert.equal(await billing.getInvoice(id, running), null, 'nothing was issued by the refused requests');

  const ghost = await post({ month: last, client_id: 'no-such-client' });
  assert.equal(ghost.status, 404); assert.equal(ghost.json.ok, false); assert.match(ghost.json.error, /No client with the id "no-such-client"/);
  assert.equal((await post({ month: 'July' })).status, 400);

  const done = await post({ month: last, client_id: id });
  assert.equal(done.status, 200); assert.equal(done.json.issued, 1); assert.equal(done.json.failed, 0);
  assert.match(done.json.invoices[0].number, /^TCC\//); assert.ok(done.json.invoices[0].url);
  const early = await post({ month: running, client_id: id, force: true });
  assert.equal(early.status, 200); assert.match(early.json.invoices[0].number, /^TCC\//);
});

test('the month-end run carries on when one client fails, and reports that client', async () => {
  const a = await client({}, paying('2026-10-02')), bad = await client({}, paying('2026-10-02')), c = await client({}, paying('2026-10-02'));
  const insert = db.insert;
  db.insert = (coll, id, doc) => (coll === 'invoices' && String(id).startsWith(`${bad}:`) ? Promise.reject(new Error('connection terminated unexpectedly')) : insert(coll, id, doc));
  let run;
  try { run = await billing.finalizeAll('2026-10', { actor: 'test', now: firstOf('2026-10') }); } finally { db.insert = insert; }
  const of = (id, list = run) => list.find((i) => i.clientId === id);
  assert.match(of(a).number, /^TCC\//); assert.match(of(c).number, /^TCC\//, 'clients after the failing one are still invoiced');
  assert.equal(of(bad).number, undefined); assert.match(of(bad).error, /could not be issued/);
  assert.doesNotMatch(of(bad).error, /connection terminated/, 'the message is for a person, not a stack trace');
  assert.ok(!run.some((i) => i.clientId === 'tcc'), 'the own account is not part of the run');
  assert.ok(run.filter((i) => i.skipped).every((i) => !i.error), 'a client with nothing to bill is not a failure');

  const again = await billing.finalizeAll('2026-10', { actor: 'test', now: firstOf('2026-10') });
  assert.match(of(bad, again).number, /^TCC\//, 'the next run picks the failed client up');
  assert.ok(of(a, again).alreadyFinalized); assert.equal(of(a, again).number, of(a).number);
});

test('a payment link that could not be created is tried again later, without asking the client twice', async () => {
  const id = await client({ name: 'Pay Later', phone: '9829011111' }, paying('2026-11-02'));
  const realFetch = globalThis.fetch;
  // A stand-in for Razorpay: nothing leaves this process.
  const rzp = { up: false, posts: {}, lookups: 0, existing: null };
  const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const code = (ref) => String(ref).replace(/\W/g, '');
  globalThis.fetch = async (url, opts = {}) => {
    if (!String(url).startsWith('https://api.razorpay.com/')) return realFetch(url, opts);
    if ((opts.method || 'GET') === 'GET') { rzp.lookups++; return answer(200, { payment_links: rzp.existing ? [rzp.existing] : [] }); }
    const ref = JSON.parse(opts.body).reference_id;
    rzp.posts[ref] = (rzp.posts[ref] || 0) + 1;
    if (!rzp.up) return answer(503, { error: { description: 'service unavailable' } });
    return answer(200, { id: `plink_${code(ref)}`, short_url: `https://rzp.io/i/${code(ref)}`, status: 'created', reference_id: ref });
  };
  try {
    // Payments not connected (dry run): nothing is asked of Razorpay at all.
    assert.deepEqual(await billing.retryPaymentLinks(), { tried: 0, created: 0, failed: 0 });
    assert.equal(Object.keys(rzp.posts).length + rzp.lookups, 0);

    await withEnv({ DRY_RUN: 'false', RAZORPAY_KEY_ID: 'rzp_test_money', RAZORPAY_KEY_SECRET: 'not-a-real-secret' }, async () => {
      alerts.length = 0;
      const now = firstOf('2026-11');
      const told = (number) => alerts.filter((a) => /payment link/.test(a.message) && a.message.includes(number)).length;
      const inv = await billing.finalizeInvoice(id, '2026-11', { now });
      assert.match(inv.number, /^TCC\//, 'the invoice is issued even though the link failed');
      assert.equal(inv.paymentLink, undefined);
      assert.equal(rzp.posts[inv.number], 1, 'creating a link is not repeated inside one attempt: it also messages the client');
      assert.equal(told(inv.number), 1, 'the team is told');

      // One attempt per invoice per ten minutes, however often the list is opened.
      await billing.retryPaymentLinks(new Date(now.getTime() + 60000), { limit: 1000 });
      assert.equal(rzp.posts[inv.number], 1);
      // An hour later Razorpay is still down: tried again, and the team is not told a second time.
      await billing.retryPaymentLinks(new Date(now.getTime() + 61 * 60000), { limit: 1000 });
      assert.equal(rzp.posts[inv.number], 2); assert.equal(told(inv.number), 1);
      assert.equal((await billing.getInvoice(id, '2026-11')).paymentLink, undefined);
      // Razorpay is back.
      rzp.up = true;
      const r = await billing.retryPaymentLinks(new Date(now.getTime() + 122 * 60000), { limit: 1000 });
      assert.ok(r.created >= 1); assert.equal(r.failed, 0);
      const linked = await billing.getInvoice(id, '2026-11');
      assert.equal(linked.paymentLink, `https://rzp.io/i/${code(inv.number)}`); assert.equal(linked.paymentLinkId, `plink_${code(inv.number)}`);
      assert.deepEqual(await billing.retryPaymentLinks(new Date(now.getTime() + 183 * 60000), { limit: 1000 }), { tried: 0, created: 0, failed: 0 }, 'nothing left to do');
      assert.equal(rzp.posts[inv.number], 3);

      // The first request did reach Razorpay although its answer was lost: the link that exists is used
      // and no second one is made. Opening the invoice list in the console is enough to pick it up.
      const other = await client({ name: 'Answer Lost' }, paying('2026-11-02'));
      rzp.up = false;
      const second = await billing.finalizeInvoice(other, '2026-11', { now });
      assert.equal(second.paymentLink, undefined);
      rzp.existing = { id: 'plink_found', short_url: 'https://rzp.io/i/found', status: 'created', reference_id: second.number };
      const listed = (await env.get('/api/admin/invoices?month=2026-11', ADMIN)).json.invoices.find((i) => i.clientId === other);
      assert.equal(listed.paymentLink, 'https://rzp.io/i/found');
      assert.equal(rzp.posts[second.number], 1, 'no second link was created');
    });
  } finally { globalThis.fetch = realFetch; }
});

test('a trial is one allowance for the whole trial: the minutes meter counts from the first call, not from the 1st', async () => {
  const id = await client({ status: 'trial', name: 'Trial Meter' }, since('2026-08-05'));
  await use(id, 'tm-1', 60, '2026-08-20');
  await use(id, 'tm-2', 30, '2026-09-03');
  const s = await stats.clientStats(id, '2026-09');
  assert.equal(s.invoice.minutes, 90, 'August and September together'); assert.equal(s.invoice.includedMinutes, 100); assert.equal(s.invoice.usagePct, 90);
  assert.equal(s.invoice.usagePeriod, 'trial'); assert.equal(s.invoice.monthMinutes, 30); assert.equal(s.invoice.total, 0);
  assert.equal((await stats.clientStats(id, '2026-08')).invoice.minutes, 60);
  const row = (await stats.overview('2026-09')).clients.find((c) => c.id === id);
  assert.equal(row.minutes, 90); assert.equal(row.includedMinutes, 100);
  // The register's total is the month's own minutes.
  const p = await billing.portfolio('2026-09');
  assert.equal(p.invoices.find((i) => i.clientId === id).monthMinutes, 30);

  alerts.length = 0;
  const c = await getClient(id);
  assert.equal((await billing.checkUsageAlerts(c, '2026-09')).level, 80);
  assert.match(alerts[0].message, /90% of its 100 free trial minutes/);
  await use(id, 'tm-3', 15, '2026-10-02');
  assert.equal((await billing.checkUsageAlerts(c, '2026-10')).level, 100);
  await use(id, 'tm-4', 5, '2026-11-02');
  assert.equal(await billing.checkUsageAlerts(c, '2026-11'), null, 'once per trial, not once a month');
});

test('statistics show the issued invoice of a month, not a fresh draft, and keep the margin from the client', async () => {
  const id = await client({}, paying('2026-10-02'));
  await use(id, 'is-1', 10, '2026-10-10');
  const inv = (await billing.getInvoice(id, '2026-10')) || (await billing.finalizeInvoice(id, '2026-10', { now: firstOf('2026-10') }));
  await use(id, 'is-late', 700, '2026-10-30'); // usage that arrives after the invoice went out
  const s = await stats.clientStats(id, '2026-10');
  assert.equal(s.invoice.number, inv.number); assert.equal(s.invoice.status, 'issued'); assert.equal(s.invoice.total, inv.total);
  assert.equal(s.invoice.economics, undefined, 'the margin is the reseller\'s business'); assert.equal(s.invoice.warnings, undefined);
  const forAdmin = (await stats.clientStats(id, '2026-10', { admin: true })).invoice;
  assert.ok(forAdmin.economics); assert.ok(Array.isArray(forAdmin.warnings));
  const key = (await env.post(`/api/admin/clients/${id}/rotate-key`, {}, ADMIN)).json.apiKey;
  const mine = (await env.get('/api/v1/stats?month=2026-10', { 'x-api-key': key })).json;
  assert.equal(mine.invoice.number, inv.number); assert.equal(mine.invoice.economics, undefined);
  assert.equal((await env.get('/api/v1/stats', { 'x-api-key': key })).json.invoice.economics, undefined, 'nor on the running draft');
});

// One answered call, one unanswered call and a hot incoming enquiry for a client, plus a call on the own account.
async function someCalls() {
  const id = await client({ name: 'Call Log' });
  const send = (clientId, agent, body) => processCallEvent(bolna.parseWebhook({ body, query: { client_id: clientId, agent, token: bolna.webhookToken(clientId, agent) } }));
  const tag = Math.random().toString(36).slice(2, 8);
  await send(id, 'appointment', { id: `ok-${tag}`, status: 'completed', conversation_duration: 605, transcript: 'assistant: Namaste\nuser: haan confirm hai, main aa jaunga', extracted_data: { rating: 4 }, telephony_data: { call_type: 'outbound', to_number: '+919829055501' } });
  await send(id, 'appointment', { id: `na-${tag}`, status: 'no-answer', telephony_data: { to_number: '+919829055502' } });
  await send(id, 'receptionist', { id: `in-${tag}`, status: 'completed', conversation_duration: 95, transcript: 'assistant: Namaste\nuser: mujhe aaj hi chahiye, urgent hai, details bhej do', extracted_data: { name: 'Rakesh' }, telephony_data: { call_type: 'inbound', from_number: '+919829055503', to_number: '+911414000000' } });
  await send('tcc', 'gst_reminder', { id: `own-${tag}`, status: 'completed', conversation_duration: 1234, transcript: 'assistant: Namaste\nuser: theek hai', telephony_data: { call_type: 'outbound', to_number: '+919829055504' } });
  return id;
}

test('the overview and the invoice list give the same calls and minutes for a month', async () => {
  const id = await someCalls();
  const o = (await env.get('/api/admin/overview', ADMIN)).json, inv = (await env.get('/api/admin/invoices', ADMIN)).json;
  assert.equal(o.totals.calls, inv.calls); assert.equal(o.totals.minutes, inv.minutes);
  const row = o.clients.find((c) => c.id === id), bill = inv.invoices.find((i) => i.clientId === id);
  assert.equal(row.calls, 2); assert.equal(row.calls, bill.calls); assert.equal(row.minutes, bill.minutes); assert.equal(row.total, bill.total);
  assert.ok(o.totals.callsLogged >= o.totals.calls + 2, 'the whole call log (unanswered calls, the own account) has its own name');
  assert.ok(o.clients.find((c) => c.id === 'tcc').calls >= 1, 'the own account still shows its calls in its row');
  assert.equal(inv.billed, inv.issuedTotal + inv.draftTotal); assert.equal(o.totals.issuedTotal, inv.issuedTotal); assert.equal(o.totals.draftTotal, inv.draftTotal); assert.ok(inv.draftTotal > 0);
  assert.equal(o.totals.mrr, inv.mrr); assert.equal(o.totals.monthlyProfit, inv.monthlyProfit);
});

test('statistics are counted, never by loading call documents with their transcripts', async () => {
  const id = await someCalls();
  const month = billing.monthKey();
  const list = db.list, seen = [];
  db.list = (coll, opts) => { seen.push([coll, opts]); return list(coll, opts); };
  let s, o;
  try { s = await stats.clientStats(id, month); o = await stats.overview(month); } finally { db.list = list; }
  assert.ok(seen.length);
  assert.deepEqual(seen.filter(([coll, opts]) => coll === 'calls' && !opts?.limit), [], 'the only call documents read are the 25 of the callback queue');

  // The counted figures equal the figures worked out from the documents themselves.
  const calls = await db.list('calls', { where: { clientId: id, month } });
  const done = calls.filter((c) => c.status === 'completed');
  const tally = (f) => done.reduce((m, c) => ({ ...m, [f(c)]: (m[f(c)] || 0) + 1 }), {});
  const outbound = calls.filter((c) => c.direction === 'outbound');
  assert.equal(s.calls, calls.length); assert.equal(s.calls, 3);
  assert.equal(s.completed, 2); assert.equal(s.failed, 1);
  assert.equal(s.connectRate, +((outbound.filter((c) => c.status === 'completed' && c.outcome !== 'no_response').length / outbound.length) * 100).toFixed(1));
  assert.equal(s.connectRate, 50);
  assert.equal(s.hotLeads, done.filter((c) => (c.score || 0) >= 70).length); assert.equal(s.hotLeads, 1);
  assert.equal(s.escalations, done.filter((c) => c.needsHuman).length);
  assert.equal(s.openFollowUps, calls.filter((c) => c.followUp === 'open').length); assert.ok(s.openFollowUps >= 1);
  assert.equal(s.csat, 4);
  assert.deepEqual(s.outcomes, tally((c) => c.outcome || 'completed'));
  assert.deepEqual(s.sentiment, tally((c) => c.sentiment || 'neutral'));
  assert.deepEqual(s.byDay, calls.reduce((m, c) => ({ ...m, [c.day]: (m[c.day] || 0) + 1 }), {}));
  assert.equal(s.minutes, 11.67); assert.equal(s.avgSeconds, 350);
  assert.equal(s.leads, await db.count('leads', { clientId: id }));
  assert.ok(o.totals.completed >= 3 && o.totals.failed >= 1 && o.totals.hotLeads >= 1);
  assert.ok(o.followUps.length >= 1 && o.followUps.every((f) => f.transcript === undefined));
});

test('an invoice number that could not be filed is never issued: the prefix is checked first', async () => {
  const id = await client({}, paying('2026-12-01'));
  const month = '2027-01', now = firstOf('2027-01');
  assert.equal(envMod.invoiceNumberProblem('TCC'), null); assert.equal(envMod.invoiceNumberProblem('ABCDE'), null);
  assert.match(envMod.invoiceNumberProblem('ABCDEF'), /16 characters/);
  assert.match(envMod.invoiceNumberProblem('AB CD'), /not allowed/);
  const before = await billing.finalizeInvoice(await client({}, paying('2026-12-01')), month, { now });
  await withEnv({ INVOICE_PREFIX: 'TOOLONG' }, async () => {
    const r = await billing.finalizeInvoice(id, month, { now });
    assert.equal(r.number, undefined); assert.match(r.error, /INVOICE_PREFIX/); assert.match(r.error, /16 characters/);
    assert.equal(await billing.getInvoice(id, month), null);
    const api = await env.post('/api/admin/invoices/finalize', { month: money.prevMonth(billing.monthKey()), client_id: id }, ADMIN);
    assert.equal(api.status, 400); assert.match(api.json.error, /INVOICE_PREFIX/);
    assert.ok(envMod.billingConfigProblems().some((p) => /INVOICE_PREFIX/.test(p)));
  });
  const after = await billing.finalizeInvoice(id, month, { now });
  assert.equal(seqOf(after.number), seqOf(before.number) + 1, 'no number was used up while issuing was refused');
  assert.ok(after.number.length <= 16);
});

test("the seller's state comes from the seller GSTIN, and a different SELLER_STATE_CODE is reported", async () => {
  await withEnv({ SELLER_GSTIN: '27AAAAA0000A1Z5', SELLER_STATE_CODE: '08', SELLER_STATE: null }, async () => {
    assert.equal(envMod.cfg.seller.stateCode, '27'); assert.equal(envMod.cfg.seller.state, 'Maharashtra');
    assert.ok(envMod.billingConfigProblems().some((p) => /SELLER_STATE_CODE is 08/.test(p) && /starts with 27/.test(p)));
    const mh = await client({ stateCode: '27' }, paying('2026-09-01'));
    const i = await billing.computeInvoice(mh, '2026-09');
    assert.equal(i.taxType, 'CGST+SGST', 'a Maharashtra client of a Maharashtra seller is not charged IGST');
    assert.equal(i.seller.stateCode, '27');
  });
  await withEnv({ SELLER_GSTIN: null, SELLER_STATE_CODE: '24', SELLER_STATE: null }, async () => {
    assert.equal(envMod.cfg.seller.stateCode, '24'); assert.equal(envMod.cfg.seller.state, 'Gujarat');
    assert.deepEqual(envMod.billingConfigProblems(), [envMod.sellerGstinProblem()], 'a missing seller GSTIN is the one thing reported');
  });
  assert.deepEqual(envMod.billingConfigProblems(), [], 'the test configuration itself is consistent');
});

test('the printable invoice fits a phone and works under the strict content security policy', async () => {
  const id = await client({ name: 'A Very Long Business Name For A Small Screen Private Limited', gstin: '08ABCDE1234F1Z0', stateCode: undefined }, paying('2026-09-01'));
  await use(id, 'ph-1', 612.5, '2026-09-10');
  const html = billing.renderInvoiceHtml(await billing.computeInvoice(id, '2026-09'));
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  const phone = css.split('@media (max-width:560px){')[1].split('\n')[0];
  assert.match(phone, /\.sheet\{margin:0;padding:\d+px \d+px/, 'no 40-pixel padding on a 390-pixel screen');
  assert.match(phone, /\.tot\{width:100%\}/, 'the totals box is not a fixed 320 pixels');
  assert.match(phone, /\.box\{min-width:0/);
  assert.match(css, /\.scroll\{overflow-x:auto/); assert.match(html, /<div class="scroll"><table>/, 'the line items scroll inside their own box, not the page');
  assert.match(css, /overflow-wrap:anywhere/);
  assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>|\son[a-z]+="/i, 'no inline script');
  assert.doesNotMatch(html, /\sstyle="/, 'no inline style attributes');
  assert.equal((html.match(/<script /g) || []).length, 1);
});

// ---- the operator CLI, run as its own process on its own data folder ----
const cliDirs = [];
test.after(() => { for (const d of cliDirs) rmSync(d, { recursive: true, force: true }); });
function cli(args, { dir, extra = {}, nodeArgs = [] } = {}) {
  if (!dir) { dir = mkdtempSync(path.join(tmpdir(), 'tcc-cli-')); cliDirs.push(dir); }
  const r = spawnSync(process.execPath, [...nodeArgs, 'src/cli.js', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, DATA_DIR: dir, DATABASE_URL: '', DRY_RUN: 'true', SEED_DEMO: 'true', LOG_LEVEL: 'silent', NODE_ENV: 'test', ...extra } });
  return { ...r, dir };
}

test('CLI: --finalize issues last month by default, the running month only with --force, a future month never', () => {
  const running = billing.monthKey(), last = money.prevMonth(running);
  const first = cli(['invoices', '--finalize']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, new RegExp(`Invoices for ${money.monthLabel(last)} \\(issued\\)`), 'with no month given it is the last finished month');
  assert.doesNotMatch(first.stdout, /TCC\/\d\d-\d\d\/\d{4}/, 'the demo clients were not clients last month, so nothing is numbered');
  const dir = first.dir;

  const future = cli(['invoices', money.nextMonth(running), '--finalize', '--force'], { dir });
  assert.equal(future.status, 1); assert.match(future.stdout, /has not started yet/);
  const early = cli(['invoices', running, '--finalize'], { dir });
  assert.equal(early.status, 1); assert.match(early.stdout, /is not over yet/); assert.match(early.stdout, /--force/);
  const preview = cli(['invoices', running], { dir });
  assert.equal(preview.status, 0); assert.match(preview.stdout, /draft\s+Demo Dental/); assert.doesNotMatch(preview.stdout, /TCC\/\d\d-\d\d\/\d{4}/, 'the refused runs issued nothing');

  const forced = cli(['invoices', running, '--finalize', '--force'], { dir });
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal((forced.stdout.match(/TCC\/\d\d-\d\d\/000[123]\s/g) || []).length, 3);
  assert.doesNotMatch(forced.stdout, /The Consulting Crew/, 'the own account is not invoiced');
  assert.match(forced.stdout, /issued ₹90,860 · still in draft ₹0/);

  const bad = cli(['invoices', '--finalize'], { dir, extra: { INVOICE_PREFIX: 'TOOLONG' } });
  assert.equal(bad.status, 1); assert.match(bad.stdout, /INVOICE_PREFIX/);
});

test('CLI: when the data cannot be opened it says why in one plain line and exits 1', () => {
  // Contract C11: opening a file store that the running service holds throws an error with the code
  // STORE_LOCKED and a plain message. The store is made to do exactly that here.
  const dir = mkdtempSync(path.join(tmpdir(), 'tcc-cli-')); cliDirs.push(dir);
  const preload = path.join(dir, 'locked.mjs');
  writeFileSync(preload, `import fs from 'node:fs';
const say = 'The data folder is in use by the running service. Stop the service first, or use the admin console instead.';
for (const fn of ['mkdirSync', 'openSync', 'readFileSync', 'writeFileSync', 'appendFileSync']) { const real = fs[fn]; fs[fn] = (p, ...a) => { if (String(p).startsWith(${JSON.stringify(dir)} + '/data')) throw Object.assign(new Error(say), { code: 'STORE_LOCKED' }); return real(p, ...a); }; }
`);
  const locked = cli(['invoices', '--finalize'], { dir: path.join(dir, 'data'), nodeArgs: ['--import', preload] });
  assert.equal(locked.status, 1);
  assert.equal(locked.stderr.trim(), 'The data folder is in use by the running service. Stop the service first, or use the admin console instead.');
  assert.doesNotMatch(locked.stdout, /Invoices for/);

  // A data folder that cannot be used has a plain sentence of its own since round 3 (STORE_UNUSABLE): it is
  // printed as it is, like the one above. One line, no stack trace, exit 1.
  const file = path.join(dir, 'not-a-folder'); writeFileSync(file, 'x');
  const broken = cli(['clients'], { dir: file });
  assert.equal(broken.status, 1); assert.match(broken.stderr.trim(), /^The data folder ".*not-a-folder" cannot be used: [^\n]+$/); assert.doesNotMatch(broken.stderr, /\n\s+at /);
  // Any other start-up failure (here a schema name the database cannot have, refused before anything is opened):
  // one line that starts with "Error:", no stack trace, exit 1.
  const other = cli(['clients'], { extra: { DATABASE_URL: 'postgres://nobody@localhost:1/none', DB_SCHEMA: 'not a schema' } });
  assert.equal(other.status, 1); assert.match(other.stderr.trim(), /^Error: [^\n]+$/); assert.doesNotMatch(other.stderr, /\n\s+at /);
});

test('CLI doctor reports an invoice prefix that is too long and a seller state that disagrees with the GSTIN', () => {
  const bad = cli(['doctor'], { extra: { INVOICE_PREFIX: 'TOOLONG', SELLER_GSTIN: '27AAAAA0000A1Z5', SELLER_STATE_CODE: '08' } });
  assert.match(bad.stdout, /✗ Invoice numbers fit the GST limit\s+Invoices cannot be issued yet/);
  assert.match(bad.stdout, /✗ Seller state agrees with the GSTIN\s+SELLER_STATE_CODE is 08, but SELLER_GSTIN starts with 27/);
  const good = cli(['doctor'], { dir: bad.dir, extra: { INTERNAL_API_KEY: 'x'.repeat(24), BOLNA_WEBHOOK_TOKEN: 'y'.repeat(24), PUBLIC_BASE_URL: 'https://voice.example.in' } });
  assert.match(good.stdout, /✓ Invoice numbers fit the GST limit\s+TCC\/26-27\/0001 is 14 of 16 characters/);
  assert.match(good.stdout, /✓ Seller state agrees with the GSTIN\s+invoices are issued from Rajasthan \(08\)/);
});

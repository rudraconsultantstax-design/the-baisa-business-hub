// Round 3, money: who is billed for which month when a real history is behind the record, the seller's GSTIN,
// the setup fee, numbering under failure, what a client may see of an invoice, and the operator commands.
// Months are taken from today's date (running, back(1) = last month, ...), so nothing here depends on the calendar.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, db, ADMIN, testSchema, dropSchema } from './helpers.js';
import * as billing from '../src/services/billing.js';
import * as envMod from '../src/config/env.js';
import * as money from '../src/util/money.js';
import * as compliance from '../src/services/compliance.js';
import { createClient, getClient, updateClient, listAgents } from '../src/services/clients.js';
import { runOnce } from '../src/services/scheduler.js';
import { ENGINES } from '../src/engines/index.js';
import { sent as alerts } from '../src/integrations/notify.js';

const env = await boot();
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpDirs = [];
test.after(async () => { await env.close(); for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }); });

const withEnv = async (vars, fn) => {
  const old = {};
  for (const k in vars) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } }
};
const running = billing.monthKey();
const back = (n) => { let m = running; for (let i = 0; i < n; i++) m = money.prevMonth(m); return m; };
const day = (month, dd = '10') => `${month}-${dd}T06:00:00.000Z`;
const firstOf = (month) => new Date(`${money.nextMonth(month)}-01T03:00:00Z`); // the morning of the 1st, India time: when a month is invoiced
const seqOf = (number) => Number(String(number).split('/').pop());
const paying = (iso) => ({ createdAt: iso, activatedAt: iso });
const actingFor = (id) => ({ ...ADMIN, 'x-client-id': id });
const fresh = (seen) => alerts.filter((a) => !seen.has(a));

// A client whose history is set by the test: the stamps are written straight into its record. `legacy: true`
// leaves out the lifecycle stamps altogether, like a record written before they existed.
let made = 0;
const keys = {};
async function client(fields = {}, stamps = {}, { legacy = false } = {}) {
  const r = await createClient({ vertical: 'clinic', tier: 'reception', status: 'active', stateCode: '08', ...fields, name: `R3 ${++made} ${fields.name || 'Traders'}`, id: undefined });
  const { activatedAt, churnedAt, ...doc } = await getClient(r.client.id);
  await db.put('clients', r.client.id, { ...doc, ...(legacy ? {} : { activatedAt, churnedAt }), ...stamps });
  keys[r.client.id] = { 'x-api-key': r.apiKey };
  return r.client.id;
}
function cli(args, { dir, extra = {} } = {}) {
  if (!dir) { dir = mkdtempSync(path.join(tmpdir(), 'tcc-r3-')); tmpDirs.push(dir); }
  const r = spawnSync(process.execPath, ['src/cli.js', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, DATA_DIR: dir, DATABASE_URL: '', DRY_RUN: 'true', SEED_DEMO: 'true', LOG_LEVEL: 'silent', NODE_ENV: 'test', ...extra } });
  return { ...r, dir };
}

// ---- billing periods ---------------------------------------------------------------------------------------

test('a client that left and came back is not invoiced for the months it was away', async () => {
  const id = await client({}, paying(day(back(11))));
  await db.patch('clients', id, { status: 'churned', churnedAt: day(back(9), '20') });
  const gap = back(5);
  assert.equal((await billing.computeInvoice(id, gap)).billable, false);

  const returned = await updateClient(id, { status: 'active' }); // it comes back today
  assert.equal(returned.churnedAt, null);
  const d = await billing.computeInvoice(id, gap);
  assert.equal(d.billable, false, 'a month it was away is still not billed after it came back'); assert.equal(d.total, 0);
  assert.deepEqual((await getClient(id)).absences.map((a) => a.from), [day(back(9), '20')], 'the time away is kept on the record');
  assert.match(d.notBillable, new RegExp(`left in ${money.monthLabel(back(9))} and came back in ${money.monthLabel(running)}`));
  const one = await billing.finalizeInvoice(id, gap, { now: firstOf(gap) });
  assert.equal(one.skipped, 'nothing to bill'); assert.equal(one.number, undefined);
  const run = await billing.finalizeAll(back(1), { actor: 'test', now: firstOf(back(1)) });
  assert.equal(run.find((i) => i.clientId === id).skipped, 'nothing to bill', 'the month-end run for a month it was away issues nothing');
  assert.equal(await billing.getInvoice(id, back(1)), null);
  assert.ok(!(await billing.portfolio(gap)).invoices.some((i) => i.clientId === id));
  // The month it left and the month it came back are billed as before.
  assert.equal((await billing.computeInvoice(id, back(9))).lineItems.base, 6000);
  assert.equal((await billing.computeInvoice(id, back(10))).lineItems.base, 6000);
  assert.equal((await billing.computeInvoice(id, running)).lineItems.base, 6000);

  // A second absence is kept beside the first.
  await updateClient(id, { status: 'churned' }); await updateClient(id, { status: 'active' });
  assert.equal((await getClient(id)).absences.length, 2);
  assert.equal((await billing.computeInvoice(id, gap)).billable, false);
});

test('editing an older churned record does not move the month it left', async () => {
  const id = await client({}, { createdAt: day(back(11)) }, { legacy: true });
  const paid = await billing.finalizeInvoice(id, back(10), { now: firstOf(back(10)) }); // it was a paying client
  assert.equal(paid.lineItems.base, 6000);
  const { activatedAt, churnedAt, ...doc } = await getClient(id);
  await db.put('clients', id, { ...doc, status: 'churned', updatedAt: day(back(9), '20') }); // left then; no churnedAt, as older versions wrote it
  const before = await billing.computeInvoice(id, back(1));
  assert.equal(before.billable, false); assert.match(before.notBillable, new RegExp(`left in ${money.monthLabel(back(9))}`));

  await updateClient(id, { notes: 'called to ask for a reference' });
  const after = await billing.computeInvoice(id, back(1));
  assert.equal(after.billable, false, 'a note added today does not make it a client again'); assert.match(after.notBillable, new RegExp(`left in ${money.monthLabel(back(9))}`));
  const stored = await getClient(id);
  assert.equal(stored.churnedAt, day(back(9), '20'), 'the old reading is written down before the edit changes "last changed"');
  assert.equal(stored.activatedAt, day(back(11)), 'and so is "paying since it was created"');
  const run = await billing.finalizeAll(back(1), { actor: 'test', now: firstOf(back(1)) });
  assert.equal(run.find((i) => i.clientId === id).number, undefined, 'the month-end run does not invoice it');
  assert.equal((await billing.computeInvoice(id, back(9))).lineItems.base, 6000, 'its last month is still billed');
});

test('pausing and resuming an older record does not waive the months before today', async () => {
  const id = await client({}, { createdAt: day(back(11)) }, { legacy: true });
  assert.equal((await getClient(id)).activatedAt, undefined);
  const before = await billing.computeInvoice(id, back(1));
  assert.equal(before.trial, false); assert.equal(before.lineItems.base, 6000);
  await updateClient(id, { status: 'paused' }); await updateClient(id, { status: 'active' });
  const after = await billing.computeInvoice(id, back(1));
  assert.equal(after.trial, false, 'last month is not turned into a free trial month'); assert.equal(after.total, before.total);
  assert.equal((await getClient(id)).activatedAt, day(back(11)), 'paying since it was created, as billing already read it');
  assert.match((await billing.finalizeInvoice(id, back(1), { now: firstOf(back(1)) })).number, /^TCC\//);

  // A record that says outright it never paid (activatedAt: null) is still a new paying client from today.
  const trial = await client({ status: 'paused' }, { createdAt: day(back(11)), activatedAt: null });
  await updateClient(trial, { status: 'active' });
  assert.equal(billing.monthKey(new Date((await getClient(trial)).activatedAt)), running);
  assert.equal((await billing.computeInvoice(trial, back(1))).lineItems.base, 0, 'its months on trial stay free');
});

test('resuming a paused account puts it back where it was: a paused trial is a trial again', async () => {
  const made1 = await env.post('/api/admin/clients', { name: 'R3 Paused Trial', vertical: 'clinic', status: 'trial' }, ADMIN);
  const id = made1.json.client.id;
  const paused = await env.patch(`/api/admin/clients/${id}`, { status: 'paused' }, ADMIN);
  assert.equal(paused.json.client.pausedFrom, 'trial', 'the record says what it was when it was paused');
  const resumed = await env.post(`/api/admin/clients/${id}/resume`, {}, ADMIN);
  assert.equal(resumed.status, 200); assert.equal(resumed.json.resumedTo, 'trial');
  assert.deepEqual([resumed.json.client.status, resumed.json.client.activatedAt, resumed.json.client.pausedFrom], ['trial', null, null]);
  assert.match(resumed.json.note, /back on its free trial/);
  assert.equal((await billing.computeInvoice(id, running)).lineItems.base, 0, 'no plan fee for a trial that was only paused');
  const again = await env.post(`/api/admin/clients/${id}/resume`, {}, ADMIN);
  assert.equal(again.status, 400); assert.match(again.json.error, /is not paused/);
  assert.equal((await env.post('/api/admin/clients/no-such-client/resume', {}, ADMIN)).status, 404);

  const live = await client({}, paying(day(back(2))));
  assert.equal((await env.patch(`/api/admin/clients/${live}`, { status: 'paused' }, ADMIN)).json.client.pausedFrom, 'active');
  const on = await env.post(`/api/admin/clients/${live}/resume`, {}, ADMIN);
  assert.deepEqual([on.json.resumedTo, on.json.client.status, on.json.client.activatedAt], ['active', 'active', day(back(2))]);
  // Paused before the record kept what it was paused from: one that never paid goes back to trial.
  const old = await client({ status: 'paused' }, { createdAt: day(back(2)), activatedAt: null });
  assert.equal((await env.post(`/api/admin/clients/${old}/resume`, {}, ADMIN)).json.resumedTo, 'trial');
  assert.equal((await env.post(`/api/admin/clients/${old}/resume`, {}, keys[old])).status, 401, 'a client key cannot resume an account');
});

test('a past month is invoiced with the plan, prices and state of that month', async () => {
  const id = await client({}, paying(day(back(3))));
  const month = back(1);
  await billing.recordUsage({ clientId: id, callId: `r3-terms-${id}`, seconds: 700 * 60, now: new Date(day(month)) });
  const then = await billing.computeInvoice(id, month);
  assert.deepEqual([then.tierKey, then.lineItems.base, then.lineItems.overage, then.taxType], ['reception', 6000, 3000, 'CGST+SGST']);

  const edit = await env.patch(`/api/admin/clients/${id}`, { tier: 'scale', stateCode: '27', monthlyOverride: 35000 }, ADMIN); // changed today
  assert.equal(edit.status, 200);
  const after = await billing.computeInvoice(id, month);
  assert.deepEqual([after.tierKey, after.lineItems, after.taxType, after.placeOfSupply, after.total], [then.tierKey, then.lineItems, then.taxType, '08', then.total]);
  assert.ok(after.termsUntil, 'the draft says the terms were changed afterwards');
  const today = await billing.computeInvoice(id, running);
  assert.deepEqual([today.tierKey, today.lineItems.base, today.taxType, today.placeOfSupply], ['scale', 35000, 'IGST', '27'], 'the month of the change is billed with the new terms');
  const inv = await billing.finalizeInvoice(id, month, { now: firstOf(month) });
  assert.deepEqual([inv.tierKey, inv.taxType, inv.total], ['reception', 'CGST+SGST', then.total]);

  // Adding a GSTIN or state that was missing completes the record: it applies to a month not yet invoiced.
  const bare = await client({ stateCode: undefined }, paying(day(back(3))));
  const assumed = await billing.computeInvoice(bare, month);
  assert.ok(assumed.placeOfSupplyAssumed); assert.ok(assumed.warnings.some((w) => /No state is saved/.test(w)));
  await updateClient(bare, { gstin: '27ABCDE1234F1Z0' });
  const completed = await billing.computeInvoice(bare, month);
  assert.deepEqual([completed.placeOfSupply, completed.taxType, completed.buyer.gstin, completed.placeOfSupplyAssumed], ['27', 'IGST', '27ABCDE1234F1Z0', false]);

  // A mistake put right ("correction": true) applies to months not yet invoiced as well; nothing is kept of it.
  const wrong = await client({ tier: 'growth' }, paying(day(back(3))));
  const fixed = await env.patch(`/api/admin/clients/${wrong}`, { tier: 'reception', correction: true }, ADMIN);
  assert.equal(fixed.status, 200); assert.equal(fixed.json.client.correction, undefined);
  assert.equal((await getClient(wrong)).billingHistory ?? null, null);
  assert.equal((await billing.computeInvoice(wrong, month)).tierKey, 'reception');
  // The history cannot be written from outside.
  await env.patch(`/api/admin/clients/${wrong}`, { billingHistory: [{ until: '2999-01-01T00:00:00.000Z', tier: 'scale' }], absences: [{ from: day(back(3)), to: day(back(1)) }], pausedFrom: 'trial', notes: 'x' }, ADMIN);
  const kept = await getClient(wrong);
  assert.deepEqual([kept.billingHistory ?? null, kept.absences ?? null, kept.pausedFrom ?? null], [null, null, null]);
});

// ---- the seller's GSTIN ---------------------------------------------------------------------------------

test('without a valid seller GSTIN nothing is issued by any route, and drafts keep working', async () => {
  const month = back(2), now = firstOf(month);
  const id = await client({}, paying(day(back(3)))), other = await client({}, paying(day(back(3)))), half = await client({}, paying(day(back(3))));
  const before = await billing.finalizeInvoice(other, month, { now });
  // A claim left by a run that died, from before the GSTIN went missing: it is not completed either.
  await db.insert('invoices', `${half}:${month}`, { ...(await billing.computeInvoice(half, month)), status: 'issuing', claim: 'dead-run', claimedAt: new Date(Date.now() - 5 * 60000).toISOString(), at: now.toISOString() });

  for (const [gstin, why] of [[null, /is not set/], ['08AAAAA0000A1Z9', /built-in check/], ['NOTAGSTIN', /15 characters/], ['00AAAAA0000A1Z2', /GST state code/]]) {
    await withEnv({ SELLER_GSTIN: gstin }, async () => {
      const draft = await billing.computeInvoice(id, month);
      assert.equal(draft.total, 7080, 'drafts keep working');
      assert.ok(draft.warnings.some((w) => /^No invoice can be issued yet, because the seller's GSTIN/.test(w)), 'and say why they cannot be issued yet');
      const r = await billing.finalizeInvoice(id, month, { now });
      assert.equal(r.number, undefined); assert.equal(r.waiting, 'seller_gstin');
      assert.match(r.error, /^No invoice can be issued yet, because the seller's GSTIN/); assert.match(r.error, why); assert.match(r.error, /SELLER_GSTIN/);
      assert.equal(await db.get('invoices', `${id}:${month}`), null, 'nothing is claimed');
      const stuck = await billing.finalizeInvoice(half, month, { now });
      assert.equal(stuck.number, undefined); assert.equal(stuck.waiting, 'seller_gstin');
      const api = await env.post('/api/admin/invoices/finalize', { month, client_id: id }, ADMIN);
      assert.equal(api.status, 400); assert.equal(api.json.error, r.error);
      assert.equal((await env.post('/api/admin/invoices/finalize', { month }, ADMIN)).status, 400);
      const register = await env.get(`/api/admin/invoices?month=${month}`, ADMIN);
      assert.equal(register.status, 200); assert.ok(register.json.invoices.some((i) => i.clientId === id && i.status === 'draft'));
      assert.equal((await env.get(`/api/v1/stats?month=${month}`, actingFor(id))).json.invoice.total, 7080);
      assert.ok(envMod.billingConfigProblems().includes(r.error), 'said at start-up and by doctor');
      assert.deepEqual((await env.get(`/api/admin/overview?month=${month}`, ADMIN)).json.notices, [r.error], 'and to the console');
    });
  }
  assert.equal(envMod.sellerGstinProblem(), null, 'the GSTIN of the test configuration is a valid one');
  assert.deepEqual((await env.get('/api/admin/overview', ADMIN)).json.notices, []);
  assert.deepEqual((await billing.computeInvoice(id, month)).warnings, []);
  const after = await billing.finalizeInvoice(id, month, { now });
  assert.equal(seqOf(after.number), seqOf(before.number) + 1, 'no number was used up while issuing was refused');
  assert.match((await billing.finalizeInvoice(half, month, { now })).number, /^TCC\//);

  // The command line refuses in the same words, and doctor shows the line.
  const refused = cli(['invoices', back(1), '--finalize'], { extra: { SELLER_GSTIN: '' } });
  assert.equal(refused.status, 1); assert.match(refused.stdout, /No invoice can be issued yet, because the seller's GSTIN is not set/); assert.doesNotMatch(refused.stdout, /Invoices for/);
  const doctor = cli(['doctor'], { dir: refused.dir, extra: { SELLER_GSTIN: '' } });
  assert.match(doctor.stdout, /✗ Seller GSTIN set and valid\s+No invoice can be issued yet/);
  assert.match(doctor.stdout, /✓ Seller state agrees with the GSTIN/, 'a missing GSTIN is not reported as a wrong state');
  assert.match(cli(['doctor'], { dir: refused.dir }).stdout, /✓ Seller GSTIN set and valid\s+printed on every tax invoice/);
});

// ---- the setup fee ---------------------------------------------------------------------------------------

test('the setup fee goes on the first invoice issued from its month on, even when that month never gets one', async () => {
  // The month chosen is before the client existed: no invoice can ever be issued for it.
  const early = await client({}, paying(day(back(2))));
  await updateClient(early, { setupBilledMonth: back(5) });
  assert.equal((await billing.finalizeInvoice(early, back(5), { now: firstOf(back(5)) })).skipped, 'nothing to bill');
  const draft = await billing.computeInvoice(early, back(2));
  assert.equal(draft.lineItems.setup, 15000);
  assert.ok(draft.warnings.some((w) => w.includes(`meant for ${money.monthLabel(back(5))}`) && /no invoice was issued for that month/.test(w)));
  assert.match(draft.setupNote, /charged once, on the first invoice issued for/);
  const inv = (await billing.finalizeAll(back(2), { actor: 'test', now: firstOf(back(2)) })).find((i) => i.clientId === early);
  assert.equal(inv.lineItems.setup, 15000); assert.equal(inv.setupNote, undefined, 'the note is for the draft only');
  assert.equal((await getClient(early)).setupInvoicedIn, inv.number);
  assert.equal((await billing.computeInvoice(early, back(1))).lineItems.setup, 0);
  assert.equal((await billing.finalizeInvoice(early, back(1), { now: firstOf(back(1)) })).lineItems.setup, 0, 'exactly once');

  // The month chosen was a trial month with nothing else to bill, and the month-end run never came for it.
  const trial = await client({ status: 'active' }, { createdAt: day(back(3)), activatedAt: day(back(1)) });
  await updateClient(trial, { setupBilledMonth: back(2) });
  const run = await billing.finalizeAll(back(1), { actor: 'test', now: firstOf(back(1)) });
  const got = run.find((i) => i.clientId === trial);
  assert.equal(got.lineItems.setup, 15000); assert.equal(got.lineItems.base, 6000);
  assert.equal((await billing.computeInvoice(trial, running)).lineItems.setup, 0);

  // Before its month a draft says when the fee will come.
  const later = await client({ setupBilledMonth: running }, paying(day(back(2))));
  const notYet = await billing.computeInvoice(later, back(1));
  assert.equal(notYet.lineItems.setup, 0);
  assert.match(notYet.setupNote, new RegExp(`not on this invoice. It is charged once, on the first invoice issued for ${money.monthLabel(running)} or a later month`));
  assert.match(billing.renderInvoiceHtml(await billing.computeInvoice(later, running)), /This invoice includes the one-time setup fee of ₹15,000/);
});

test('two months issued at the same moment charge the setup fee once', async () => {
  for (let round = 0; round < 3; round++) {
    const id = await client({ setupBilledMonth: back(3) }, paying(day(back(3))));
    const got = await Promise.all([back(2), back(1)].map((m) => billing.finalizeInvoice(id, m, { now: firstOf(back(1)) })));
    assert.deepEqual(got.map((i) => i.lineItems.setup).sort((a, b) => a - b), [0, 15000]);
    const withFee = got.find((i) => i.lineItems.setup > 0), without = got.find((i) => !i.lineItems.setup);
    assert.equal(without.total, 7080); assert.equal(without.lines.length, 1);
    assert.equal((await getClient(id)).setupInvoicedIn, withFee.number);
    assert.equal((await billing.listInvoices(id)).reduce((s, i) => s + i.lineItems.setup, 0), 15000);
  }
});

// ---- issuing: the month, numbers, claims ------------------------------------------------------------------

test('the month to invoice must be text such as 2026-07: a list or an object is refused', async () => {
  assert.equal(billing.isMonth('2026-07'), true);
  for (const bad of [['2026-07'], { toString: 1 }, 202607, true, null, undefined, '2026-13', '2026-7']) assert.equal(billing.isMonth(bad), false);
  const id = await client({}, paying(day(back(2))));
  for (const month of [[running], [back(1)], { toString: 1 }, { month: back(1) }, 202607, true]) {
    const r = await env.post('/api/admin/invoices/finalize', { month, client_id: id }, ADMIN);
    assert.equal(r.status, 400, JSON.stringify(month)); assert.match(r.json.error, /as YYYY-MM/);
    assert.equal((await env.post('/api/admin/invoices/finalize', { month }, ADMIN)).status, 400);
  }
  assert.equal((await db.list('invoices', { where: { clientId: id } })).length, 0, 'nothing was issued or claimed');
  assert.equal((await env.post('/api/admin/invoices/finalize', { month: running }, ADMIN)).status, 400, 'the running month still needs force');
  assert.ok((await billing.computeInvoice(id, [back(1)])).error);
});

test('a run that stood still while another issued the invoice does not renumber it', async () => {
  const id = await client({}, paying(day(back(4))));
  const month = back(3), now = firstOf(month);
  const real = db.counter;
  let release, entered, first = true;
  const gate = new Promise((r) => { release = r; }), inside = new Promise((r) => { entered = r; });
  db.counter = async (...a) => { if (first) { first = false; entered(); await gate; } return real(...a); };
  try {
    const stalled = billing.finalizeInvoice(id, month, { now });
    await inside; // the first run holds the claim and is stuck taking its number
    await db.patch('invoices', `${id}:${month}`, { claimedAt: new Date(Date.now() - 120000).toISOString() });
    const taker = await billing.finalizeInvoice(id, month, { now });
    assert.match(taker.number, /^TCC\//); assert.ok(!taker.alreadyFinalized);
    release();
    const late = await stalled;
    assert.equal(late.number, taker.number, 'the run that stood still returns the invoice as issued'); assert.ok(late.alreadyFinalized);
    assert.equal((await billing.getInvoice(id, month)).number, taker.number, 'what a reader saw is still on file');
    assert.deepEqual((await db.list('invoices', { where: { clientId: id } })).map((i) => i.number), [taker.number]);
  } finally { db.counter = real; release(); }
});

test('what a dead run leaves behind neither blocks an invoice for good nor costs a number', async () => {
  const month = back(3), now = firstOf(month);
  // A takeover that itself died an hour ago, after it put down its marker and before it replaced the claim.
  const a = await client({}, paying(day(back(4))));
  const hourAgo = new Date(Date.now() - 3600000).toISOString();
  await db.insert('invoices', `${a}:${month}`, { ...(await billing.computeInvoice(a, month)), status: 'issuing', claim: 'dead-run', claimedAt: hourAgo, at: now.toISOString() });
  await db.insert('invoice_claims', `${a}:${month}:dead-run`, { at: hourAgo });
  const freed = await billing.finalizeInvoice(a, month, { now });
  assert.match(freed.number, /^TCC\//, 'the invoice is issued, not "being issued by another run" for ever');

  // The save fails after the number is taken: the number stays with this invoice.
  const b = await client({}, paying(day(back(4)))), c = await client({}, paying(day(back(4))));
  const real = db.patch;
  let failures = 0;
  db.patch = async (coll, id, partial) => { if (coll === 'invoices' && partial.status === 'issued') { failures++; throw new Error('disk full'); } return real(coll, id, partial); };
  const seen = new Set(alerts);
  try { await assert.rejects(billing.finalizeInvoice(b, month, { now }), /disk full/); } finally { db.patch = real; }
  assert.equal(failures, 3);
  const reserved = (await db.get('invoice_claims', `${b}:${month}:number`)).number;
  assert.equal(seqOf(reserved), seqOf(freed.number) + 1);
  assert.equal(await billing.getInvoice(b, month), null, 'not an invoice until it is saved');
  assert.ok(fresh(seen).some((x) => x.message.includes(`completed under the same number, ${reserved}`)));
  const done = await billing.finalizeInvoice(b, month, { now });
  assert.equal(done.number, reserved, 'the next attempt completes it under the same number'); assert.equal(done.status, 'issued'); assert.equal(done.claim, undefined);
  assert.equal(seqOf((await billing.finalizeInvoice(c, month, { now })).number), seqOf(reserved) + 1, 'the series has no hole');
});

test('a number that an invoice already carries is never issued again', async () => {
  const month = back(3), now = firstOf(month);
  const [a, b, c, d] = [await client({}, paying(day(back(4)))), await client({}, paying(day(back(4)))), await client({ name: 'Counter Lost' }, paying(day(back(4)))), await client({}, paying(day(back(4))))];
  const one = await billing.finalizeInvoice(a, month, { now }), two = await billing.finalizeInvoice(b, month, { now });
  // The stored counter is lost (with file storage, counters.json is missing) or put back from an older backup:
  // it starts again below numbers that invoices already carry.
  const real = db.counter;
  let n = seqOf(one.number) - 1;
  db.counter = async (name) => (String(name).startsWith('invoice:') ? ++n : real(name));
  const seen = new Set(alerts);
  let three;
  try { three = await billing.finalizeInvoice(c, month, { now }); } finally { db.counter = real; }
  assert.equal(seqOf(three.number), seqOf(two.number) + 1, 'it moves past the numbers already used');
  const said = fresh(seen).find((x) => /Invoice numbering had fallen behind/.test(x.message));
  assert.ok(said, 'the team is told'); assert.ok(said.message.includes(one.number) && said.message.includes(three.number) && /Counter Lost/.test(said.message));
  // The store's own counter is now one behind as well: the next invoice passes over the used number too.
  const four = await billing.finalizeInvoice(d, month, { now });
  assert.equal(seqOf(four.number), seqOf(three.number) + 1);
  const numbers = (await db.list('invoices')).map((i) => i.number).filter(Boolean);
  assert.equal(new Set(numbers).size, numbers.length, 'no number is on two invoices');
});

// ---- what a client sees ------------------------------------------------------------------------------------

test('a client never sees the notes for the operator or the payment provider error, on any answer', async () => {
  const id = await client({ stateCode: undefined, setupBilledMonth: back(2) }, paying(day(back(3)))); // no state: the draft carries a note for the operator
  const month = back(1);
  const inv = await billing.finalizeInvoice(id, month, { now: firstOf(month) });
  assert.ok(inv.warnings.length, 'the issued invoice keeps the notes it was checked with');
  await db.patch('invoices', `${id}:${month}`, { paymentLinkError: 'Razorpay 401: The api key provided is invalid', paymentLinkTriedAt: new Date().toISOString(), paymentLinkId: 'plink_secret' });
  await updateClient(id, { tier: 'growth' }); // so the earlier months carry termsUntil
  const HIDDEN = ['economics', 'warnings', 'setupNote', 'termsUntil', 'internal', 'paymentLinkError', 'paymentLinkTriedAt', 'paymentLinkId', 'claim', 'claimedAt', 'uid'];
  const shown = (o) => HIDDEN.filter((k) => Object.hasOwn(o, k));

  const list = await env.get('/api/v1/invoices', keys[id]);
  assert.equal(list.status, 200); assert.equal(list.json.invoices.length, 1);
  assert.deepEqual(shown(list.json.invoices[0]), []); assert.deepEqual(shown(list.json.current), []);
  assert.equal(list.json.invoices[0].total, inv.total); assert.ok(list.json.invoices[0].url);
  for (const m of [month, back(2), running]) assert.deepEqual(shown((await env.get(`/api/v1/stats?month=${m}`, keys[id])).json.invoice), [], m);
  assert.doesNotMatch(JSON.stringify([list.json, (await env.get(`/api/v1/stats?month=${month}`, keys[id])).json]), /Razorpay 401|plink_secret|No state is saved|marginPct/);
  const me = (await env.get('/api/v1/me', keys[id])).json.client;
  for (const k of ['billingHistory', 'absences', 'pausedFrom', 'assistantsNeedUpdate', 'notes', 'monthlyOverride', 'setupInvoicedIn']) assert.ok(!Object.hasOwn(me, k), k);

  // The reseller, acting for the client, still gets all of it.
  const mine = (await env.get('/api/v1/invoices', actingFor(id))).json.invoices[0];
  assert.ok(mine.warnings.length); assert.ok(mine.economics); assert.match(mine.paymentLinkError, /Razorpay 401/);
  const stats = (await env.get(`/api/v1/stats?month=${month}`, actingFor(id))).json.invoice;
  assert.ok(stats.economics); assert.ok(stats.warnings.length); assert.match(stats.paymentLinkError, /Razorpay 401/);
  assert.ok((await env.get(`/api/v1/stats?month=${back(2)}`, actingFor(id))).json.invoice.termsUntil);
});

test('a callback marked twice at the same moment is recorded once', async () => {
  const id = await client({}, paying(day(back(1))));
  for (let i = 0; i < 6; i++) {
    const callId = `r3-cb-${id}-${i}`;
    await db.put('calls', `bolna:${callId}`, { clientId: id, engine: 'bolna', callId, customer: '+919829011111', status: 'completed', followUp: 'open', at: new Date().toISOString() });
    const [x, y] = await Promise.all(['first', 'second'].map((note) => env.post(`/api/v1/calls/bolna/${callId}/followup`, { note }, actingFor(id))));
    assert.deepEqual([x.status, y.status].sort(), [200, 409], `call ${i}`);
    const won = x.status === 200 ? 'first' : 'second', lost = x.status === 200 ? y : x;
    assert.match(lost.json.error, /already marked as handled/);
    const kept = await db.get('calls', `bolna:${callId}`);
    assert.deepEqual([kept.followUp, kept.followUpNote], ['done', won], 'the note of the mark that was accepted is the one kept');
    assert.equal((await db.list('audit', { where: { action: 'followup.done', target: `${id}:bolna:${callId}` } })).length, 1);
    assert.equal((await env.post(`/api/v1/calls/bolna/${callId}/followup`, { note: 'third' }, actingFor(id))).status, 409);
  }
  // A claim whose request stopped before it reached the call is finished by a later mark instead of blocking it.
  await db.put('calls', `bolna:r3-stuck-${id}`, { clientId: id, engine: 'bolna', callId: `r3-stuck-${id}`, customer: '+919829011111', status: 'completed', followUp: 'open', at: new Date().toISOString() });
  await db.insert('followup_marks', `bolna:r3-stuck-${id}`, { clientId: id, by: 'client:gone', at: new Date(Date.now() - 60000).toISOString() });
  assert.equal((await env.post(`/api/v1/calls/bolna/r3-stuck-${id}/followup`, { note: 'done now' }, actingFor(id))).status, 200);
});

test('saving the profile in the portal updates the assistants, and says so truthfully', async () => {
  const id = await client({ name: 'Profile Clinic' }, paying(day(back(1))));
  await env.post(`/api/admin/clients/${id}/provision`, {}, ADMIN);
  const ok = await env.patch('/api/v1/me/profile', { hours: 'Mon-Fri 8am-4pm, Sat 8am-noon' }, keys[id]);
  assert.equal(ok.status, 200); assert.equal(ok.json.assistants, 'updated'); assert.match(ok.json.note, /Your assistants have been updated/);
  assert.ok((await env.post(`/api/admin/clients/${id}/provision`, {}, ADMIN)).json.results.every((r) => r.action === 'unchanged'), 'nothing is left to send');
  const same = await env.patch('/api/v1/me/profile', { hours: 'Mon-Fri 8am-4pm, Sat 8am-noon' }, keys[id]);
  assert.equal(same.json.assistants, 'unchanged'); assert.match(same.json.note, /nothing was changed/);

  // The voice engine refuses the update: the account is flagged, the team is told, and the answer says it.
  const real = ENGINES.bolna, seen = new Set(alerts);
  ENGINES.bolna = { ...real, updateAgent: async () => { throw new Error('engine is down'); } };
  let failed;
  try { failed = await env.patch('/api/v1/me/profile', { hours: 'Open all day' }, keys[id]); } finally { ENGINES.bolna = real; }
  assert.equal(failed.status, 200); assert.equal(failed.json.client.profile.hours, 'Open all day', 'the change itself is saved');
  assert.equal(failed.json.assistants, 'failed'); assert.match(failed.json.note, /could not be updated just now, so calls still use the earlier details/);
  assert.equal((await getClient(id)).assistantsNeedUpdate, true);
  const told = fresh(seen).filter((x) => /Profile Clinic/.test(x.message) && /assistants could not be updated/.test(x.message));
  assert.equal(told.length, 1); assert.match(told[0].message, /engine is down/);
  assert.ok(!Object.hasOwn((await env.get('/api/v1/me', keys[id])).json.client, 'assistantsNeedUpdate'));
  assert.equal((await env.get(`/api/admin/clients/${id}`, ADMIN)).json.client.assistantsNeedUpdate, true, 'the console can show the account as waiting');
  // The next update that goes through clears the flag.
  assert.ok((await env.post(`/api/admin/clients/${id}/provision`, {}, ADMIN)).json.results.every((r) => r.action === 'updated'));
  assert.equal((await getClient(id)).assistantsNeedUpdate ?? null, null);
  assert.equal((await listAgents(id)).length > 0, true);
});

test('only the reseller can take a number off a do-not-call list, and only with a written reason', async () => {
  const id = await client({ name: 'DNC Clinic' }, paying(day(back(1))));
  const number = '+919829077001';
  assert.equal((await env.post('/api/v1/optout', { number, reason: 'asked on the phone' }, keys[id])).status, 200);
  assert.equal(await compliance.isSuppressed(id, number), true);
  const body = { client_id: id, number: '98290 77001', reason: 'Customer wrote on 12 May asking to be called again' };
  const url = '/api/admin/suppression/remove';
  assert.equal((await env.post(url, body, keys[id])).status, 401, "a client's key cannot do this");
  assert.equal((await env.post(url, body, {})).status, 401);
  for (const [bad, status, say] of [
    [{ ...body, reason: undefined }, 400, /write the reason in a few words/], [{ ...body, reason: 'mistake' }, 400, /write the reason/], [{ ...body, reason: 'ok ok ok' }, 400, /write the reason/], [{ ...body, reason: ['a list of words here'] }, 400, /write the reason/],
    [{ ...body, number: 'abc' }, 400, /full phone number/], [{ ...body, client_id: undefined }, 400, /which client/], [{ ...body, client_id: 'no-such-client' }, 404, /No client/],
    [{ ...body, number: '+919829077999' }, 404, /is not on the do-not-call list of R3 \d+ DNC Clinic\. Nothing was changed/],
  ]) { const r = await env.post(url, bad, ADMIN); assert.equal(r.status, status, JSON.stringify(bad)); assert.match(r.json.error, say); }
  assert.equal(await compliance.isSuppressed(id, number), true, 'none of the refused requests removed anything');
  assert.equal((await db.list('audit', { where: { action: 'suppression.remove' } })).length, 0);

  const done = await env.post(url, body, ADMIN);
  assert.equal(done.status, 200); assert.deepEqual([done.json.removed, done.json.number, done.json.client_id, done.json.stillBlocked], [true, number, id, false]);
  assert.match(done.json.note, /withdrew consent is kept, so sales calls to this number still need fresh consent/);
  assert.equal(await compliance.isSuppressed(id, number), false);
  assert.equal(await db.get('suppression', `${id}:${number}`), null);
  const rows = await db.list('audit', { where: { action: 'suppression.remove' } });
  assert.equal(rows.length, 1); assert.equal(rows[0].detail.reason, body.reason); assert.equal(rows[0].actor, 'admin');
  assert.ok(!JSON.stringify(rows[0]).includes(number), 'the log names the person by the start of the number only');
  assert.ok((await db.list('consent', { where: { clientId: id, number } })).length >= 1, 'the withdrawal of consent stays on record');
  assert.equal((await env.post(url, body, ADMIN)).status, 404, 'a second removal finds nothing');
});

// ---- the operator's commands and start-up -----------------------------------------------------------------

test('an expiry for do-not-call requests is said out loud, never silently in force', async () => {
  assert.equal(envMod.suppressionWarning(), null);
  await withEnv({ OPTOUT_SUPPRESSION_DAYS: '90' }, async () => {
    assert.match(envMod.suppressionWarning(), /^Do-not-call requests end after 90 days because OPTOUT_SUPPRESSION_DAYS is set to 90/);
    assert.match(envMod.suppressionWarning(), /remove OPTOUT_SUPPRESSION_DAYS/);
  });
  for (const off of ['', '0', '-5', 'never']) await withEnv({ OPTOUT_SUPPRESSION_DAYS: off }, async () => assert.equal(envMod.suppressionWarning(), null));
  const warned = cli(['doctor'], { extra: { OPTOUT_SUPPRESSION_DAYS: '90' } });
  assert.match(warned.stdout, /✗ Do-not-call requests are kept for good\s+Do-not-call requests end after 90 days/);
  assert.match(cli(['doctor'], { dir: warned.dir, extra: { OPTOUT_SUPPRESSION_DAYS: '' } }).stdout, /✓ Do-not-call requests are kept for good/);
});

test('the live configuration starts and serves with no seller GSTIN, and says what is missing', async () => {
  const port = await new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const dir = mkdtempSync(path.join(tmpdir(), 'tcc-r3-live-')); tmpDirs.push(dir);
  const schema = process.env.TEST_DATABASE_URL ? testSchema('live') : null;
  const only = { PATH: process.env.PATH, NODE_ENV: 'production', DRY_RUN: 'true', INTERNAL_API_KEY: 'k'.repeat(32), BOLNA_WEBHOOK_TOKEN: 't'.repeat(32), PORT: String(port), HOST: '127.0.0.1',
    ...(schema ? { DATABASE_URL: process.env.TEST_DATABASE_URL, DB_SCHEMA: schema } : { DATA_DIR: dir }), OPTOUT_SUPPRESSION_DAYS: '90', DOTENV_CONFIG_PATH: path.join(dir, 'no.env') };
  const child = spawn(process.execPath, ['src/server.js'], { cwd: root, env: only, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((r) => child.once('exit', r));
  try {
    for (let i = 0; i < 200 && !out.includes('TCC Voice Agent v') && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, /TCC Voice Agent v[\d.]+ on :/, `it starts (${err})`);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    const admin = { 'x-api-key': 'k'.repeat(32), 'content-type': 'application/json' };
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/overview`, { headers: admin })).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/admin/invoices`, { headers: admin })).status, 200);
    const refused = await fetch(`http://127.0.0.1:${port}/api/admin/invoices/finalize`, { method: 'POST', headers: admin, body: JSON.stringify({ month: back(1) }) });
    assert.equal(refused.status, 400); assert.match((await refused.json()).error, /seller's GSTIN is not set/);
    assert.match(err, /No invoice can be issued yet, because the seller's GSTIN is not set/, 'a warning at start-up, not a reason to stop');
    assert.match(err, /Do-not-call requests end after 90 days because OPTOUT_SUPPRESSION_DAYS is set to 90/);
  } finally {
    child.kill('SIGTERM'); await exited;
    if (schema) await dropSchema(schema);
  }
});

test('doctor counts an assistant as simulated by its made-up id, whatever the stored flag says', () => {
  const first = cli(['doctor']);
  assert.match(first.stdout, /tcc\s+bolna\s+assistants 0\/\d+ live \(\d+ simulated\)/);
  // Older versions cleared the flag on a provision after going live and left the made-up id.
  const file = path.join(first.dir, 'agents.jsonl');
  const last = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) { const r = JSON.parse(line); if (r.del) last.delete(r.id); else last.set(r.id, r.doc); }
  assert.ok(last.size > 0);
  for (const [id, doc] of last) { assert.match(doc.engineAgentId, /^dry-/); appendFileSync(file, JSON.stringify({ id, doc: { ...doc, dryRun: false } }) + '\n'); }
  const again = cli(['doctor'], { dir: first.dir });
  assert.match(again.stdout, /tcc\s+bolna\s+assistants 0\/\d+ live \(\d+ simulated\)/);
  assert.doesNotMatch(again.stdout, /assistants [1-9]\d*\/\d+ live/);
});

test('demo-data says how many sample calls were really stored, and fails plainly when none could be', () => {
  const none = cli(['demo-data'], { extra: { BOLNA_WEBHOOK_TOKEN: '', WEBHOOK_SECRET: '' } });
  assert.equal(none.status, 1);
  assert.match(none.stdout, /^No sample calls could be stored, because BOLNA_WEBHOOK_TOKEN is not set/);
  assert.doesNotMatch(none.stdout, /Created|Stored \d/);
  const some = cli(['demo-data'], { dir: none.dir });
  assert.equal(some.status, 0, some.stderr);
  const stored = Number(/^Stored (\d+) sample calls across the active clients\./.exec(some.stdout)?.[1]);
  assert.ok(stored > 0, some.stdout);
  const onFile = new Set();
  for (const line of readFileSync(path.join(none.dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean)) { const r = JSON.parse(line); if (r.del) onFile.delete(r.id); else onFile.add(r.id); }
  assert.equal(onFile.size, stored, 'the number said is the number of calls on file');
  const again = cli(['demo-data'], { dir: none.dir });
  assert.equal(again.status, 0); assert.match(again.stdout, new RegExp(`^Stored 0 sample calls across the active clients\\. ${stored} from an earlier run were already there`));
});

test('the package description says what the software does, without legal claims', () => {
  const { description } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.doesNotMatch(description, /TRAI|DLT|DPDP|RBI|complian|guardrail/i);
  assert.match(description, /voice calling platform/);
});

// ---- the month-end run (last: it issues last month's invoices for everything above) -----------------------

test('the month-end run waits for the seller GSTIN, says so once a day, and issues the invoices once it is set', async () => {
  const id = await client({ name: 'Waiting Room' }, paying(day(back(4))));
  const noon = new Date(`${compliance.ist().day}T06:30:00.000Z`).getTime(), HOUR = 3600001, DAY = 24 * 3600000; // noon today, India time
  const lastOf = (t) => money.prevMonth(billing.monthKey(new Date(t)));
  const dial = async () => ({ ok: false });
  const seen = new Set(alerts);
  const about = (re) => fresh(seen).filter((a) => re.test(a.message));
  await withEnv({ SELLER_GSTIN: null, AUTO_INVOICE: 'true' }, async () => {
    for (const t of [noon - DAY, noon - DAY + HOUR]) { // yesterday, twice
      const r = await runOnce(new Date(t), { placeCall: dial });
      assert.equal(r.invoiced, 0); assert.ok(r.invoiceFailures >= 1);
      assert.equal(await db.get('jobs', `invoice-run:${lastOf(t)}`), null, 'the month is not marked as done');
      assert.equal(await billing.getInvoice(id, lastOf(t)), null);
    }
    assert.equal(about(/GSTIN/).length, 1, 'told once that day, not once an hour');
    assert.match(about(/GSTIN/)[0].message, /invoices? for .+ (is|are) waiting \(.*Waiting Room.*\)\. No invoice can be issued yet, because the seller's GSTIN is not set/);
    assert.match(about(/GSTIN/)[0].message, /the month-end run issues them by itself/);
    assert.equal(about(/is not finished/).length, 0, 'and not a second time in other words');
    await runOnce(new Date(noon), { placeCall: dial }); // today
    assert.equal(about(/GSTIN/).length, 2, 'and once again the next day');
  });
  const done = await runOnce(new Date(noon + HOUR), { placeCall: dial });
  assert.ok(done.invoiced >= 1); assert.equal(done.invoiceFailures, undefined);
  assert.match((await billing.getInvoice(id, lastOf(noon))).number, /^TCC\//, 'issued by itself once the GSTIN is there');
  assert.ok(await db.get('jobs', `invoice-run:${lastOf(noon)}`));
  assert.equal(about(/GSTIN/).length, 2);
});

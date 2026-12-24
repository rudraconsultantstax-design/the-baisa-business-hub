// Round 4, money: invoices that waited across more than one month-end, a client put on trial again after it had
// paid, changes made in the console reaching the assistants, a client GSTIN on file that cannot be right, the
// lasting note of an invoice number that went unused, the work a flood of wrong keys can cause, and the
// reseller's own account. Months are taken from today's date (running, back(1) = last month, ...).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, db, ADMIN } from './helpers.js';
import * as billing from '../src/services/billing.js';
import * as money from '../src/util/money.js';
import * as clients from '../src/services/clients.js';
import { runOnce } from '../src/services/scheduler.js';
import { minuteBudget } from '../src/services/compliance.js';
import { resetRateLimits } from '../src/middleware.js';
import { ENGINES } from '../src/engines/index.js';
import { createFileDb } from '../src/db/file.js';
import { sent as alerts } from '../src/integrations/notify.js';

const { createClient, getClient, updateClient, rotateKey } = clients;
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
const label = money.monthLabel;
const day = (month, dd = '10') => `${month}-${dd}T06:00:00.000Z`;
const firstOf = (month) => new Date(`${money.nextMonth(month)}-01T03:00:00Z`); // the morning of the 1st, India time: when a month is invoiced
const seqOf = (number) => Number(String(number).split('/').pop());
const paying = (iso) => ({ createdAt: iso, activatedAt: iso });
const actingFor = (id) => ({ ...ADMIN, 'x-client-id': id });
const fresh = (seen) => alerts.filter((a) => !seen.has(a));
const tally = (list) => list.reduce((m, s) => { m[s] = (m[s] || 0) + 1; return m; }, {});
const WRONG_GSTIN = '08ABCDE1234F1Z5', RIGHT_GSTIN = '08ABCDE1234F1Z0'; // the last character is the check; Z5 fails it
const gstinSentence = (name) => `The GSTIN saved for ${name} does not pass its built-in check, so a character is probably wrong. Compare it with the client's registration certificate and correct it, or clear it to invoice this client as unregistered.`;

// A client whose history is set by the test: the stamps are written straight into its record. `legacy: true`
// leaves out the lifecycle stamps altogether, like a record written before they existed.
let made = 0;
const keys = {};
async function client(fields = {}, stamps = {}, { legacy = false } = {}) {
  const r = await createClient({ vertical: 'clinic', tier: 'reception', status: 'active', stateCode: '08', ...fields, name: `R4 ${++made} ${fields.name || 'Traders'}`, id: undefined });
  const { activatedAt, churnedAt, ...doc } = await getClient(r.client.id);
  await db.put('clients', r.client.id, { ...doc, ...(legacy ? {} : { activatedAt, churnedAt }), ...stamps });
  keys[r.client.id] = { 'x-api-key': r.apiKey };
  return r.client.id;
}
function cli(args, { dir, extra = {} } = {}) {
  if (!dir) { dir = mkdtempSync(path.join(tmpdir(), 'tcc-r4-')); tmpDirs.push(dir); }
  const r = spawnSync(process.execPath, ['src/cli.js', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, DATA_DIR: dir, DATABASE_URL: '', DRY_RUN: 'true', SEED_DEMO: 'true', LOG_LEVEL: 'silent', NODE_ENV: 'test', ...extra } });
  return { ...r, dir };
}
// The scheduler does its hourly jobs when an hour has gone by since its last pass, so the passes made in this
// file are given times that only move forward. `clock` is the time of the last one.
let clock = 0;
const pass = (date) => { clock = Math.max(date.getTime(), clock + 3600001); return withEnv({ AUTO_INVOICE: 'true' }, () => runOnce(new Date(clock), { placeCall: async () => ({ ok: false }) })); };
const openNote = (month) => db.get('jobs', `invoice-open:${month}`);
const notices = async (month = running) => (await env.get(`/api/admin/overview?month=${month}`, ADMIN)).json.notices;

// ---- a client on trial again after it had paid ---------------------------------------------------------------

test('a client that paid, left and comes back on a new trial is still invoiced for the months it paid for', async () => {
  const id = await client({ name: 'Back On Trial' }, paying(day(back(5))));
  await db.patch('clients', id, { status: 'churned', churnedAt: day(back(2), '20') });
  const before = await billing.computeInvoice(id, back(2));
  assert.equal(before.total, 7080); assert.equal(before.trial, false);

  const res = await env.patch(`/api/admin/clients/${id}`, { status: 'trial' }, ADMIN); // it returns today, on a new trial
  assert.equal(res.status, 200); assert.equal(res.json.client.status, 'trial');
  const rec = await getClient(id);
  assert.ok(Date.parse(rec.trialAgainAt) > Date.now() - 60000, 'the moment the new trial began is kept');
  assert.equal(rec.activatedAt, day(back(5)), 'and the day it first paid is not lost');

  for (const m of [back(5), back(3), back(2)]) {
    const d = await billing.computeInvoice(id, m);
    assert.deepEqual([d.billable, d.trial, d.lineItems.base, d.total], [true, false, 6000, 7080], `${m}: a month it paid for`);
  }
  assert.equal((await billing.computeInvoice(id, back(1))).billable, false, 'the month it was away is not billed');
  const now = await billing.computeInvoice(id, running);
  assert.deepEqual([now.billable, now.trial, now.total], [true, true, 0], 'the month of the new trial is free');

  // The paid months that were not issued yet are issued, one by one and by a run for everyone.
  const one = await env.post('/api/admin/invoices/finalize', { month: back(2), client_id: id }, ADMIN);
  assert.equal(one.status, 200); assert.equal(one.json.issued, 1); assert.equal(one.json.invoices[0].total, 7080);
  const all = await billing.finalizeAll(back(3), { actor: 'test', now: firstOf(back(3)) });
  assert.match(all.find((i) => i.clientId === id).number, /^TCC\//);
  assert.equal((await billing.finalizeInvoice(id, running, { now: new Date() })).skipped, 'nothing to bill');
  assert.ok((await billing.portfolio(back(4))).invoices.some((i) => i.clientId === id && i.lineItems.base === 6000), 'and the register still counts them');
});

test('a paying client set back to trial by hand keeps its paid months; the month it is active again is billed in full', async () => {
  const id = await client({ name: 'Set Back' }, paying(day(back(4))));
  await updateClient(id, { status: 'trial' });
  assert.equal((await billing.computeInvoice(id, back(1))).total, 7080, 'last month, when it was a paying client');
  assert.equal((await billing.computeInvoice(id, running)).trial, true);
  const again = await updateClient(id, { status: 'active' });
  assert.equal(again.trialAgainAt, null); assert.equal(again.trials.length, 1);
  assert.ok(again.trials[0].from <= again.trials[0].to);
  assert.equal((await billing.computeInvoice(id, running)).lineItems.base, 6000, 'active again this month: billed in full, like the month of a first activation');
  assert.equal((await getClient(id)).activatedAt, day(back(4)), 'activatedAt is set once');

  // Several such trials, each with its own months: only those months are free.
  const many = await client({ name: 'Twice On Trial' }, { ...paying(day(back(9))), trials: [{ from: day(back(7)), to: day(back(5)) }], trialAgainAt: day(back(2)), status: 'trial' });
  const row = [];
  for (let n = 9; n >= 0; n--) { const d = await billing.computeInvoice(many, back(n)); row.push(d.trial ? 'trial' : d.lineItems.base); }
  assert.deepEqual(row, [6000, 6000, 'trial', 'trial', 6000, 6000, 6000, 'trial', 'trial', 'trial']);
  assert.equal(billing.billingStatus(await getClient(many), back(5)).trial, false, 'the month an earlier trial ended is billed');
});

test('a trial that says nothing about an earlier paid time is read as before, and the new stamps cannot be set from outside', async () => {
  // A record put on trial by the earlier version: activatedAt is there, the moment of the new trial is not.
  const old = await client({ name: 'Unstamped', status: 'trial' }, paying(day(back(4))));
  for (const m of [back(3), back(1), running]) assert.equal((await billing.computeInvoice(old, m)).trial, true, m);
  // A client that never paid has nothing to keep: paused during its trial and resumed, it is simply on trial.
  const never = await client({ name: 'Never Paid', status: 'trial' }, { createdAt: day(back(3)), activatedAt: null });
  await updateClient(never, { status: 'paused' });
  assert.equal((await env.post(`/api/admin/clients/${never}/resume`, {}, ADMIN)).json.resumedTo, 'trial');
  assert.equal((await getClient(never)).trialAgainAt ?? null, null);
  for (const m of [back(2), running]) assert.equal((await billing.computeInvoice(never, m)).trial, true);
  // A trial after a paid time that is paused and resumed is still that trial.
  const held = await client({ name: 'Paused Trial' }, paying(day(back(4))));
  const began = (await updateClient(held, { status: 'trial' })).trialAgainAt;
  await updateClient(held, { status: 'paused' });
  assert.equal((await env.post(`/api/admin/clients/${held}/resume`, {}, ADMIN)).json.resumedTo, 'trial');
  assert.equal((await getClient(held)).trialAgainAt, began);

  const paid = await client({ name: 'Stamps' }, paying(day(back(4))));
  const r = await env.patch(`/api/admin/clients/${paid}`, { trialAgainAt: day(back(3)), trials: [{ from: day(back(4)), to: null }], contact: 'A' }, ADMIN);
  assert.equal(r.status, 200);
  const rec = await getClient(paid);
  assert.deepEqual([rec.trialAgainAt ?? null, rec.trials ?? null, rec.contact], [null, null, 'A']);
  assert.equal((await billing.computeInvoice(paid, back(2))).total, 7080);
  await updateClient(paid, { status: 'trial' });
  const me = (await env.get('/api/v1/me', keys[paid])).json.client;
  for (const k of ['trialAgainAt', 'trials']) assert.ok(!Object.hasOwn(me, k), `${k} stays with the reseller`);
});

// A later trial has its own allowance of minutes: what the client used while it paid is not counted against it.
// The calling limit and the draft count the same minutes, so the screens never show room for calls that are
// refused, nor a used-up trial whose calls go through. (Seventy paid minutes and 82 of the trial: one count of
// everything would say 152.)
test('a client on trial again: its draft shows the minutes the calling limit counts, and the team is told about this trial as one of its own', async () => {
  const id = await client({ name: 'Trial Meter' }, paying(day(back(4))));
  await billing.recordUsage({ clientId: id, callId: `r4-paid-${id}`, seconds: 70 * 60, now: new Date(day(back(3))) });
  await db.insert('alerts', `${id}:trial:usage80`, { clientId: id, level: 80, at: day(back(4)) }); // what it was told during its first trial
  await updateClient(id, { status: 'trial' });
  await billing.recordUsage({ clientId: id, callId: `r4-trial-${id}`, seconds: 82 * 60, now: new Date(Date.now() + 1000) });
  const rec = await getClient(id), d = await billing.computeInvoice(id, running), budget = await minuteBudget(rec);
  assert.deepEqual([d.trial, d.usagePeriod, d.minutes, d.includedMinutes, d.total], [true, 'trial', 82, 100, 0]);
  assert.deepEqual([budget.period, budget.used, budget.cap], ['trial', d.minutes, d.includedMinutes], 'the draft and the calling limit count the same minutes');
  assert.equal((await billing.computeInvoice(id, back(3))).minutes, 70, 'the paid month keeps its own minutes');
  const seen = new Set(alerts);
  assert.deepEqual(await billing.checkUsageAlerts(rec, running), { level: 80, pct: 82 });
  assert.match(fresh(seen).at(-1).message, /has used 82% of its 100 free trial minutes\.$/);
  assert.equal(await billing.checkUsageAlerts(rec, running), null, 'once for this trial');
});

// ---- the month-end run across more than one month-end ----------------------------------------------------------

test('invoices that waited for the seller GSTIN across two month-ends are all issued once it is set, the oldest month first', async () => {
  const id = await client({ name: 'Backlog Traders' }, paying(day(back(4))));
  const seen = new Set(alerts);
  const waitingSaid = () => fresh(seen).filter((a) => /waiting/.test(a.message));
  await withEnv({ SELLER_GSTIN: null }, async () => {
    const first = await pass(firstOf(back(2))); // the 1st of last month: the month before it is invoiced
    assert.equal(first.invoiced, 0); assert.ok(first.invoiceFailures >= 1);
    assert.deepEqual(first.invoiceMonthsOpen, [back(2)], 'the month is written down as open');
    assert.ok((await openNote(back(2))).waiting.some((w) => w.clientId === id && w.why === 'seller_gstin'));
    assert.match(waitingSaid().at(-1).message, new RegExp(`invoices? for ${label(back(2))} (is|are) waiting \\(.*Backlog Traders.*\\)\\. No invoice can be issued yet, because the seller's GSTIN is not set`));

    const second = await pass(firstOf(back(1))); // the 1st of this month: a second month-end has passed
    assert.equal(second.invoiced, 0); assert.ok(second.invoiceFailures >= 2);
    assert.deepEqual(second.invoiceMonthsOpen, [back(2), back(1)], 'both months are on the list');
    const said = waitingSaid().at(-1).message;
    assert.match(said, new RegExp(`invoices are waiting: \\d+ for ${label(back(2))} \\(.*Backlog Traders.*\\), \\d+ for ${label(back(1))} \\(.*Backlog Traders.*\\)\\.`), 'the day\'s message names every month');
    assert.match(said, /Once the GSTIN is in place the month-end run issues them by itself, the oldest month first\. This reminder comes once a day\.$/);
    assert.equal(waitingSaid().length, 2, 'one message a day, not one a month');
    // The console is told too, whichever month it is looking at.
    const told = (await notices(back(3))).find((n) => /waiting to be issued/.test(n));
    assert.ok(told.includes(`for ${label(back(2))}`) && told.includes(`for ${label(back(1))}`), told);
    assert.match(told, /The month-end run comes back for these months, the oldest first, every hour and issues them by itself/);
    assert.equal(await billing.getInvoice(id, back(2)), null); assert.equal(await db.get('jobs', `invoice-run:${back(2)}`), null);
  });

  // The GSTIN is in place (as in the test configuration): the next pass issues both months by itself.
  const done = await pass(new Date(firstOf(back(1)).getTime() + 24 * 3600000));
  assert.ok(done.invoiced >= 2); assert.equal(done.invoiceFailures, undefined); assert.equal(done.invoiceMonthsOpen, undefined);
  const older = await billing.getInvoice(id, back(2)), newer = await billing.getInvoice(id, back(1));
  assert.match(older.number, /^TCC\//); assert.match(newer.number, /^TCC\//);
  assert.ok(seqOf(older.number) < seqOf(newer.number), 'the older month is numbered first');
  for (const m of [back(2), back(1)]) { assert.ok(await db.get('jobs', `invoice-run:${m}`), `${m} is marked as done`); assert.equal(await openNote(m), null, `${m} is off the list`); }
  assert.ok(!(await notices()).some((n) => /waiting to be issued|is not finished/.test(n)));
  // A month that was never on the list is not looked for: nothing is issued for a time long past.
  assert.equal(await billing.getInvoice(id, back(3)), null); assert.equal(await db.get('jobs', `invoice-run:${back(3)}`), null);
  assert.equal((await pass(new Date(clock))).invoiced, undefined, 'and then never again');
});

test('a month whose run failed for another reason stays on the list too, and a manual run promises nothing for a month that is not on it', async () => {
  // The list keeps what the run left unfinished; a run that goes through cleanly takes the month off again.
  await billing.keepMonthOpen(back(6), [{ clientId: 'x', client: 'X', month: back(6), error: 'could not be issued' }], new Date());
  assert.deepEqual((await billing.openMonths()).map((o) => [o.month, o.failed, o.waiting.length]), [[back(6), 1, 0]]);
  assert.ok((await notices()).some((n) => n.startsWith(`Month-end billing for ${label(back(6))} is not finished`)));
  const r = await pass(new Date(clock));
  assert.equal(r.invoiceFailures, undefined); assert.equal(r.invoiceMonthsOpen, undefined);
  assert.ok(await db.get('jobs', `invoice-run:${back(6)}`)); assert.equal(await openNote(back(6)), null);

  // Told about a wait in a month the month-end run does not have on its list (a run started by hand).
  const seen = new Set(alerts);
  const entry = { clientId: 'y', client: 'Y Traders', month: back(8), error: gstinSentence('Y Traders'), waiting: 'client_gstin' };
  assert.equal(await billing.tellWaiting([{ month: back(8), entries: [entry] }], new Date(Date.UTC(2031, 0, 5))), true);
  const said = fresh(seen).at(-1).message;
  assert.ok(said.startsWith(`1 invoice for ${label(back(8))} is waiting (Y Traders). ${gstinSentence('Y Traders')}`), said);
  assert.match(said, new RegExp(`The month-end run does not come back for ${label(back(8))} by itself: issue that month again from the console once this is put right\\.$`));
  assert.doesNotMatch(said, /issues them by itself|once a day/);
});

// ---- changes made in the console reach the assistants ----------------------------------------------------------

test('saving a client in the console sends what the assistants say to the voice engine, and says truthfully what happened', async () => {
  const id = await client({ name: 'Console Clinic' }, paying(day(back(1))));
  await env.post(`/api/admin/clients/${id}/provision`, {}, ADMIN);
  const save = (body) => env.patch(`/api/admin/clients/${id}`, body, ADMIN);
  const nothingLeft = async () => (await env.post(`/api/admin/clients/${id}/provision`, {}, ADMIN)).json.results.every((r) => r.action === 'unchanged');

  const hours = await save({ profile: { hours: 'Mon-Fri 9am-5pm' } });
  assert.equal(hours.status, 200); assert.equal(hours.json.assistants, 'updated');
  assert.equal(hours.json.note, 'Saved. The assistants have been updated: calls from now on use the new details.');
  assert.equal(hours.json.assistantsNeedUpdate, undefined);
  assert.ok(await nothingLeft(), 'the voice engine already has the new hours');
  // The same details again, or a field no assistant speaks: nothing is sent and nothing is claimed.
  for (const body of [{ profile: { hours: 'Mon-Fri 9am-5pm' } }, { contact: 'Dr Rao' }, { notes: 'call after lunch' }]) {
    const same = await save(body);
    assert.equal(same.json.assistants, 'unchanged', JSON.stringify(body)); assert.equal(same.json.note, undefined); assert.equal(same.json.assistantsNeedUpdate, undefined);
  }
  // Each part of the record that the assistants speak from.
  for (const body of [{ name: 'Console Clinic Jaipur' }, { profile: { language: 'english' } }, { callWindow: { start: 10, end: 18 } }, { agentKeys: ['receptionist', 'feedback'] }, { vertical: 'education' }]) {
    const r = await save(body);
    assert.equal(r.status, 200, r.text); assert.equal(r.json.assistants, 'updated', JSON.stringify(body));
    assert.ok(await nothingLeft(), JSON.stringify(body));
  }

  // The voice engine refuses: the change is saved, the account is marked, the team is told, the answer says so.
  const real = ENGINES.bolna, seen = new Set(alerts);
  ENGINES.bolna = { ...real, updateAgent: async () => { throw new Error('engine is down'); }, createAgent: async () => { throw new Error('engine is down'); } };
  let failed, plan;
  try {
    failed = await save({ profile: { hours: 'Open all day' } });
    plan = await save({ tier: 'growth', agentKeys: undefined });
  } finally { ENGINES.bolna = real; }
  assert.equal(failed.status, 200); assert.equal(failed.json.client.profile.hours, 'Open all day');
  assert.equal(failed.json.assistants, 'failed'); assert.equal(failed.json.assistantsNeedUpdate, true); assert.equal(failed.json.client.assistantsNeedUpdate, true);
  assert.match(failed.json.note, /^Saved\. The assistants could not be updated just now, so calls still use the earlier details\./);
  assert.equal((await getClient(id)).assistantsNeedUpdate, true);
  const told = fresh(seen).filter((a) => /Console Clinic/.test(a.message) && /assistants could not be updated/.test(a.message));
  assert.ok(told.length >= 1); assert.match(told[0].message, /its details were changed in the console/); assert.match(told[0].message, /engine is down/);
  assert.equal((await env.get('/api/admin/overview', ADMIN)).json.clients.find((c) => c.id === id).assistantsNeedUpdate, true);
  // A change of plan that could not be sent says so in the same fields.
  assert.equal(plan.json.assistants, 'failed'); assert.equal(plan.json.assistantsNeedUpdate, true); assert.equal(plan.json.client.planChange.assistantsNeedUpdate, true);
  assert.match(plan.json.note, /^The plan changed from Reception to Growth\..* The assistants could not be updated just now/); assert.equal(plan.json.note, plan.json.client.planChange.note);

  // While the account is marked, the next save of anything tries again; a working engine clears the mark.
  const retry = await save({ contact: 'Dr Rao (owner)' });
  assert.equal(retry.json.assistants, 'updated'); assert.equal(retry.json.client.assistantsNeedUpdate ?? null, null);
  assert.equal((await getClient(id)).assistantsNeedUpdate ?? null, null);
  // A change of plan that goes through names what it added and what became of the assistants.
  const down = await save({ tier: 'reception' });
  assert.equal(down.json.assistants, 'updated'); assert.equal(down.json.assistantsNeedUpdate, undefined); assert.equal(down.json.client.planChange.assistantsNeedUpdate, false);
  assert.match(down.json.note, /^The plan changed from Growth to Reception\..*The assistants have been updated: calls from now on use the new details\.$/);
  assert.equal((await getClient(id)).planChange, undefined);
});

// ---- a client GSTIN on file that cannot be right ----------------------------------------------------------------

test('a client GSTIN from an older record that fails its check: everything keeps working, and no invoice is issued for that client on any route', async () => {
  const month = back(2), now = firstOf(month);
  const id = await client({ name: 'Old Clinic' }, paying(day(back(3)))), ok = await client({ name: 'Fine Clinic', gstin: RIGHT_GSTIN }, paying(day(back(3))));
  await db.patch('clients', id, { gstin: WRONG_GSTIN, stateCode: '08', monthlyOverride: '5500' }); // as the earlier version stored it
  const name = (await getClient(id)).name, sentence = gstinSentence(name);

  // The record opens, is edited and calls as before; the console's data carries the warning.
  const page = await env.get(`/api/admin/clients/${id}`, ADMIN);
  assert.equal(page.status, 200); assert.equal(page.json.client.gstinWarning, sentence);
  assert.equal((await env.get('/api/admin/clients', ADMIN)).json.clients.find((c) => c.id === id).gstinWarning, sentence);
  assert.equal((await env.get('/api/admin/overview', ADMIN)).json.clients.find((c) => c.id === id).gstinWarning, sentence);
  assert.equal((await env.get(`/api/admin/clients/${ok}`, ADMIN)).json.client.gstinWarning, undefined);
  assert.equal((await env.patch(`/api/admin/clients/${id}`, { contact: 'Dr A' }, ADMIN)).status, 200);
  const resent = await env.patch(`/api/admin/clients/${id}`, { gstin: WRONG_GSTIN, stateCode: '08', contact: 'Dr B' }, ADMIN);
  assert.equal(resent.status, 200, 'a console save that sends the same GSTIN back is not refused'); assert.equal(resent.json.client.gstinWarning, sentence);
  assert.equal((await env.patch(`/api/admin/clients/${id}`, { gstin: '08ABCDE1234F1Z6' }, ADMIN)).status, 400, 'a new wrong GSTIN still is');
  const call = await env.post('/api/v1/calls', { agent: 'receptionist', to_number: '9829012345' }, keys[id]);
  assert.equal(call.json.ok, true, JSON.stringify(call.json));
  assert.ok(!Object.hasOwn((await env.get('/api/v1/me', keys[id])).json.client, 'gstinWarning'));
  assert.deepEqual([WRONG_GSTIN, RIGHT_GSTIN, null, ''].map((g) => clients.savedGstinProblem(name, g)), [sentence, null, null, null]);
  assert.match(clients.savedGstinProblem(name, 'NOTAGSTIN'), /is not in the form of a GSTIN/); assert.match(clients.savedGstinProblem(name, '00ABCDE1234F1Z0'), /starts with 00, which is not a GST state code/);

  // The draft works and says what is wrong; the client's own view of it has no operator notes.
  const draft = await billing.computeInvoice(id, month);
  assert.equal(draft.total, 6490); assert.deepEqual(draft.warnings, [sentence]);
  assert.ok((await env.get(`/api/admin/invoices?month=${month}`, ADMIN)).json.invoices.find((i) => i.clientId === id).warnings.includes(sentence));
  assert.equal((await env.get('/api/v1/invoices', keys[id])).json.current.warnings, undefined);

  // No route issues it. The refusal is the same sentence, and the entry says it is waiting.
  const direct = await billing.finalizeInvoice(id, month, { now });
  assert.deepEqual([direct.number, direct.waiting, direct.error], [undefined, 'client_gstin', sentence]);
  assert.equal(await db.get('invoices', `${id}:${month}`), null, 'nothing is claimed, no number is taken');
  const one = await env.post('/api/admin/invoices/finalize', { month, client_id: id }, ADMIN);
  assert.equal(one.status, 400); assert.equal(one.json.ok, false); assert.equal(one.json.error, sentence); assert.equal(one.json.issued, 0);
  const everyone = await env.post('/api/admin/invoices/finalize', { month }, ADMIN);
  assert.equal(everyone.status, 200); assert.equal(everyone.json.waiting, 1);
  assert.equal(everyone.json.invoices.find((i) => i.clientId === id).error, sentence);
  assert.match(everyone.json.invoices.find((i) => i.clientId === ok).number, /^TCC\//, 'the other clients are issued as usual');
  assert.equal(await billing.getInvoice(id, month), null);

  // A claim left by a run of the earlier version that died: not completed with that GSTIN, and not left in the way.
  const stale = () => new Date(Date.now() - 5 * 60000).toISOString();
  await db.insert('invoices', `${id}:${month}`, { ...draft, status: 'issuing', claim: 'dead-run', uid: 'dead-1', claimedAt: stale(), at: now.toISOString() });
  assert.equal((await billing.finalizeInvoice(id, month, { now })).waiting, 'client_gstin');
  assert.equal(await db.get('invoices', `${id}:${month}`), null);
  // One for which a number had already been put aside keeps the claim, and that number.
  const fy = money.fyOf(billing.monthKey(now)), reserved = `TCC/${fy}/${String(await db.counter(`invoice:${fy}`)).padStart(4, '0')}`;
  await db.insert('invoices', `${id}:${back(1)}`, { ...(await billing.computeInvoice(id, back(1))), status: 'issuing', claim: 'dead-run', uid: 'dead-2', claimedAt: stale(), at: now.toISOString() });
  await db.insert('invoice_claims', `${id}:${back(1)}:number`, { uid: 'dead-2', number: reserved, invoiceDate: '2026-01-01', dueDate: '2026-01-08', issuedAt: now.toISOString(), dueAt: now.toISOString(), at: stale() });
  assert.equal((await billing.finalizeInvoice(id, back(1), { now })).waiting, 'client_gstin');
  assert.equal((await db.get('invoices', `${id}:${back(1)}`)).number, undefined); assert.equal((await db.get('invoice_claims', `${id}:${back(1)}:number`)).number, reserved);

  // Corrected in the console in the ordinary way: the months that waited are issued with the corrected GSTIN.
  assert.equal((await env.patch(`/api/admin/clients/${id}`, { gstin: RIGHT_GSTIN }, ADMIN)).json.client.gstinWarning, undefined);
  assert.deepEqual((await billing.computeInvoice(id, month)).warnings, []);
  const issued = await billing.finalizeInvoice(id, month, { now });
  assert.match(issued.number, /^TCC\//); assert.equal(issued.buyer.gstin, RIGHT_GSTIN); assert.equal(issued.total, 6490);
  const kept = await billing.finalizeInvoice(id, back(1), { now });
  assert.equal(kept.number, reserved, 'the number that was put aside is used, so the series has no hole'); assert.equal(kept.buyer.gstin, RIGHT_GSTIN);

  // Cleared instead: invoiced as unregistered. An invoice the earlier version already issued is left as it is.
  const cleared = await client({ name: 'Cleared Clinic' }, paying(day(back(3))));
  await db.patch('clients', cleared, { gstin: WRONG_GSTIN });
  const was = await billing.computeInvoice(cleared, back(1));
  await db.put('invoices', `${cleared}:${back(1)}`, { ...was, status: 'issued', number: 'OLD/25-26/0007', invoiceDate: '2026-01-01', issuedAt: now.toISOString(), at: now.toISOString() });
  assert.equal((await billing.finalizeInvoice(cleared, month, { now })).waiting, 'client_gstin');
  assert.equal((await env.patch(`/api/admin/clients/${cleared}`, { gstin: '' }, ADMIN)).status, 200);
  const plain = await billing.finalizeInvoice(cleared, month, { now });
  assert.match(plain.number, /^TCC\//); assert.equal(plain.buyer.gstin, null);
  const old = await billing.finalizeInvoice(cleared, back(1), { now });
  assert.deepEqual([old.number, old.alreadyFinalized, old.buyer.gstin], ['OLD/25-26/0007', true, WRONG_GSTIN]);
  assert.ok((await billing.portfolio(back(1))).invoices.some((i) => i.number === 'OLD/25-26/0007'));
});

// ---- the lasting note of a number that went unused ------------------------------------------------------------

test('an invoice number that was taken and not used is written down for good, and listed with the month it was taken for', async () => {
  const id = await client({ name: 'Gap Traders' }, paying(day(back(5))));
  const month = back(4), now = firstOf(month);
  const real = db.counter;
  let release, entered, first = true;
  const gate = new Promise((r) => { release = r; }), inside = new Promise((r) => { entered = r; });
  db.counter = async (...a) => { if (first) { first = false; entered(); await gate; } return real(...a); };
  let taker, late;
  try {
    const stalled = billing.finalizeInvoice(id, month, { actor: 'scheduler', now });
    await inside; // the first run holds the claim and stands still while it takes its number
    await db.patch('invoices', `${id}:${month}`, { claimedAt: new Date(Date.now() - 120000).toISOString() });
    taker = await billing.finalizeInvoice(id, month, { now });
    release();
    late = await stalled;
  } finally { db.counter = real; release(); }
  assert.equal(late.number, taker.number);
  const rows = await db.list('audit', { where: { action: 'invoice.number_unused' } });
  const row = rows.find((r) => r.detail?.clientId === id);
  assert.ok(row, 'the activity log has a row for it');
  assert.equal(seqOf(row.target), seqOf(taker.number) + 1); assert.equal(row.actor, 'scheduler');
  assert.deepEqual([row.detail.month, row.detail.client], [month, (await getClient(id)).name]);
  assert.equal(row.detail.why, `Another run numbered the same invoice at the same moment. The invoice was issued once, under ${taker.number}, so this number was never on an invoice.`);
  assert.ok(!(await db.list('invoices')).some((i) => i.number === row.target), 'the number is on no invoice');

  // The month's register lists it with the reason, and so does the activity log when asked for that kind of entry.
  const register = await env.get(`/api/admin/invoices?month=${month}`, ADMIN);
  assert.deepEqual(register.json.unusedNumbers.filter((u) => u.clientId === id).map((u) => [u.number, u.month, u.why]), [[row.target, month, row.detail.why]]);
  assert.ok(!(await billing.portfolio(back(5))).unusedNumbers.some((u) => u.clientId === id), 'only with its own month');
  assert.ok((await env.get('/api/admin/audit?action=invoice.number_unused', ADMIN)).json.audit.some((a) => a.target === row.target));

  // A number put aside for an attempt that was withdrawn is noted in the same way when the invoice is issued afresh.
  const other = await client({ name: 'Withdrawn Traders' }, paying(day(back(5))));
  await db.insert('invoice_claims', `${other}:${month}:number`, { uid: 'gone', number: 'TCC/20-21/0099', at: new Date().toISOString() });
  assert.match((await billing.finalizeInvoice(other, month, { now })).number, /^TCC\//);
  assert.ok((await billing.unusedNumbers(month)).some((u) => u.number === 'TCC/20-21/0099' && u.clientId === other && /withdrawn before the invoice was saved/.test(u.why)));
});

test('CLI: the month\'s list and its CSV name the numbers that were not used; the help says what demo-data really does', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tcc-r4-')); tmpDirs.push(dir);
  const s = createFileDb({ dir });
  const why = 'Another run numbered the same invoice at the same moment. The invoice was issued once, under TCC/26-27/0001, so this number was never on an invoice.';
  await s.put('audit', 'aud_r4', { actor: 'scheduler', action: 'invoice.number_unused', target: 'TCC/26-27/0002', detail: { clientId: 'demo-dental', client: 'Demo "Smile" Dental', month: running, why }, at: `${running}-03T04:00:00.000Z` });
  await s.close();
  const out = cli(['invoices', running], { dir });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.match(out.stdout, /TCC\/26-27\/0002\s+Demo "Smile" Dental\s+not used: Another run numbered the same invoice/);
  const csv = readFileSync(path.join(dir, `invoices-${running}.csv`), 'utf8').trim().split('\n');
  assert.match(csv[0], /^invoice,client,tier,month,.*,invoice_date,place_of_supply,note$/);
  assert.equal(csv.at(-1), `TCC/26-27/0002,"Demo ""Smile"" Dental",,${running},,,,,,,,,,not used,,,,${running}-03,,"${why}"`);
  assert.ok(csv.slice(1, -1).every((line) => line.split(',').length >= 20 && line.endsWith(',')), 'an invoice row has an empty note');
  assert.equal(cli(['invoices', back(1)], { dir }).stdout.includes('not used'), false, 'another month does not list it');

  const help = cli(['help'], { dir }).stdout;
  assert.match(help, /demo-data\s+Add sample calls for this month to EVERY active client, your own account and\s+real clients included/);
  assert.doesNotMatch(help, /Fill the demo clients/);
});

// ---- an issued invoice is never written over -------------------------------------------------------------------

test('a run that had its number and stood still before saving does not write over the invoice another run has issued', async () => {
  const id = await client({ name: 'Stood Still' }, paying(day(back(5))));
  const month = back(4), now = firstOf(month), key = `${id}:${month}`;
  const real = db.insert;
  let release, entered;
  const gate = new Promise((r) => { release = r; }), inside = new Promise((r) => { entered = r; });
  // The first run puts its number aside (the note is written), then stands still before it saves the invoice.
  db.insert = async (coll, docId, doc) => { const done = await real(coll, docId, doc); if (coll === 'invoice_claims' && docId === `${key}:number` && done) { entered(); await gate; } return done; };
  let taker, late;
  try {
    const stalled = billing.finalizeInvoice(id, month, { now });
    await inside;
    db.insert = real;
    await db.patch('invoices', key, { claimedAt: new Date(Date.now() - 120000).toISOString() }); // as if it had stood still for two minutes
    taker = await billing.finalizeInvoice(id, month, { now });
    assert.equal(taker.number, (await db.get('invoice_claims', `${key}:number`)).number, 'the run that takes over completes it under the number that was put aside');
    await billing.markPaid(id, month, { ref: 'UTR-R4', method: 'bank' }); // and the client pays
    release();
    late = await stalled;
  } finally { db.insert = real; release(); }
  assert.equal(late.alreadyFinalized, true); assert.equal(late.number, taker.number);
  const kept = await billing.getInvoice(id, month);
  assert.deepEqual([kept.status, kept.paymentRef, kept.number], ['paid', 'UTR-R4', taker.number], 'the paid invoice is as it was');
  assert.equal((await db.list('audit', { where: { action: 'invoice.finalize', target: key } })).length, 1, 'and it was issued once');
  assert.ok(!(await db.list('audit', { where: { action: 'invoice.number_unused' } })).some((r) => r.detail?.clientId === id), 'no number went unused');
});

// ---- a callback marked twice, on a store that takes a moment to answer -------------------------------------------

// The file store answers a read within the same turn, so two requests cannot both read "open" before one of
// them writes: on its own it never shows this race, and the round 3 test only bites on Postgres. Here every
// read of a call is answered a moment later, as any database on another machine does, so the mark has to be
// claimed in the store to be recorded once. Bites on both stores.
test('a callback marked twice at the same moment is recorded once, also when the store takes a moment to answer', async () => {
  const id = await client({ name: 'Slow Reads' }, paying(day(back(1))));
  const real = db.get;
  db.get = async (coll, docId) => { const doc = await real(coll, docId); if (coll === 'calls') await new Promise((r) => setTimeout(r, 15)); return doc; };
  try {
    for (let i = 0; i < 4; i++) {
      const callId = `r4-cb-${id}-${i}`;
      await db.put('calls', `bolna:${callId}`, { clientId: id, engine: 'bolna', callId, customer: '+919829011111', status: 'completed', followUp: 'open', at: new Date().toISOString() });
      const [x, y] = await Promise.all(['first', 'second'].map((note) => env.post(`/api/v1/calls/bolna/${callId}/followup`, { note }, actingFor(id))));
      assert.deepEqual([x.status, y.status].sort(), [200, 409], `call ${i}`);
      const won = x.status === 200 ? 'first' : 'second';
      const kept = await real('calls', `bolna:${callId}`);
      assert.deepEqual([kept.followUp, kept.followUpNote], ['done', won], 'the note of the mark that was accepted is the one kept');
      assert.equal((await db.list('audit', { where: { action: 'followup.done', target: `${id}:bolna:${callId}` } })).length, 1);
    }
  } finally { db.get = real; }
});

// ---- wrong keys: the work is bounded ---------------------------------------------------------------------------

test('a flood of wrong keys costs a bounded number of lookups, and a valid key at the same address keeps working', async () => {
  const a = await client({ name: 'Flood Neighbour' }, paying(day(back(1)))), b = await client({ name: 'Flood Late' }, paying(day(back(1))));
  let lookups = 0;
  const real = db.list;
  db.list = (coll, opts) => { if (coll === 'clients' && opts?.where?.apiKeyHash) lookups++; return real(coll, opts); };
  const me = async (key) => (await env.get('/api/v1/me', key ? { 'x-api-key': key } : {})).status;
  const guess = (tag, i) => `tcck_${tag}${String(i).padStart(30, '0')}`;
  try {
    await withEnv({ RATE_LIMIT_PER_MIN: '5' }, async () => {
      // The same wrong key again and again is looked up once.
      resetRateLimits(); lookups = 0;
      const same = []; for (let i = 0; i < 4; i++) same.push(await me(guess('s', 0)));
      assert.deepEqual(same, [401, 401, 401, 401]); assert.equal(lookups, 1);

      // Many different wrong keys, one after another: capped answers, and the lookups stop as well.
      resetRateLimits(); lookups = 0;
      assert.equal(await me(keys[a]['x-api-key']), 200); // a client at the same address, in normal use
      const seq = []; for (let i = 0; i < 400; i++) seq.push(await me(guess('q', i)));
      assert.deepEqual(tally(seq), { 401: 5, 429: 395 });
      assert.equal(lookups, 5 + 120, 'for the whole address: its limit, and a fixed number more once it is over it');
      // More of them, all at once, from the address that is already over its limit: none reaches the store.
      lookups = 0;
      const burst = await Promise.all(Array.from({ length: 300 }, (_, i) => me(guess('b', i))));
      assert.deepEqual(tally(burst), { 429: 300 }); assert.equal(lookups, 0);
      for (let i = 0; i < 20; i++) await me(''); // and requests with no key never did
      assert.equal(lookups, 0);
      // The client that was being served is still served, the reseller too; each has its own allowance.
      assert.equal(await me(keys[a]['x-api-key']), 200, 'a valid key keeps working from the flooded address');
      assert.equal((await env.get('/api/admin/overview', ADMIN)).status, 200);
      assert.equal(await me(guess('q', 0)), 429, 'and the cap on guessing is still in force');

      // A burst from an address that was under its limit is bounded in the same way.
      resetRateLimits(); lookups = 0;
      const cold = await Promise.all(Array.from({ length: 400 }, (_, i) => me(guess('c', i))));
      assert.deepEqual(tally(cold), { 401: 5, 429: 395 }); assert.equal(lookups, 5 + 120);

      // A key that stops being valid is refused at once, and a client that comes back is let in at once:
      // neither waits for something remembered here to run out.
      resetRateLimits(); lookups = 0;
      assert.equal(await me(keys[b]['x-api-key']), 200);
      const replaced = await rotateKey(b);
      assert.equal(await me(keys[b]['x-api-key']), 401, 'a replaced key'); assert.equal(await me(replaced), 200);
      await updateClient(b, { status: 'churned' });
      assert.equal(await me(replaced), 401, 'a client that has left');
      await updateClient(b, { status: 'active' });
      assert.equal(await me(replaced), 200, 'and is back');
    });
  } finally { db.list = real; resetRateLimits(); }
});

// ---- the reseller's own account ----------------------------------------------------------------------------------

test('the reseller\'s own account is never invoiced by any route, never counted as revenue, and its portal says so', async () => {
  const month = back(1), now = firstOf(month);
  // Its own firm has been on the system for months and makes calls like any client.
  await db.patch('clients', 'tcc', { createdAt: day(back(6)), activatedAt: day(back(6)) });
  await billing.recordUsage({ clientId: 'tcc', callId: 'r4-own-1', seconds: 900 * 60, now: new Date(day(month)) }); // far beyond the plan's minutes
  const own = await getClient('tcc');
  assert.equal(own.internal, true); assert.equal(own.status, 'active');
  const other = await client({ name: 'Paying Neighbour' }, paying(day(back(6))));

  const direct = await billing.finalizeInvoice('tcc', month, { now });
  assert.equal(direct.skipped, 'internal account'); assert.equal(direct.number, undefined);
  const api = await env.post('/api/admin/invoices/finalize', { month, client_id: 'tcc' }, ADMIN);
  assert.equal(api.status, 200); assert.equal(api.json.issued, 0); assert.equal(api.json.invoices[0].skipped, 'internal account');
  const everyone = await billing.finalizeAll(month, { actor: 'test', now });
  assert.ok(!everyone.some((i) => i.clientId === 'tcc')); assert.match(everyone.find((i) => i.clientId === other).number, /^TCC\//);
  assert.equal(await billing.getInvoice('tcc', month), null); assert.equal(await db.get('invoices', `tcc:${month}`), null);
  assert.equal(await billing.checkUsageAlerts(own, month), null, 'no "upsell" alert about yourself');

  // Not in the register, the recurring revenue or the amounts awaited, for a past month or the running one.
  for (const m of [month, running]) {
    const p = await billing.portfolio(m);
    assert.ok(!p.invoices.some((i) => i.clientId === 'tcc'), m);
    assert.equal(p.mrr, p.invoices.reduce((s, i) => s + i.lineItems.base, 0));
    assert.equal(p.outstanding, p.invoices.reduce((s, i) => s + (i.status === 'issued' ? i.total : 0), 0));
    const ov = (await env.get(`/api/admin/overview?month=${m}`, ADMIN)).json;
    assert.equal(ov.totals.mrr, p.mrr); assert.equal(ov.totals.outstanding, p.outstanding);
    const row = ov.clients.find((c) => c.id === 'tcc');
    assert.deepEqual([row.internal, row.total, row.invoiceStatus], [true, 0, null]);
  }

  // Its portal shows no estimate nobody will ever be asked to pay: nothing is billed, and it says why.
  const key = { 'x-api-key': await rotateKey('tcc') };
  const portal = await env.get('/api/v1/invoices', key);
  assert.equal(portal.status, 200); assert.deepEqual(portal.json.invoices, []);
  assert.deepEqual([portal.json.current.billable, portal.json.current.total, portal.json.current.subtotal], [false, 0, 0]);
  assert.equal(portal.json.current.notBillable, 'This is your own account, so nothing is invoiced for it.');
  for (const m of [month, running]) {
    const s = (await env.get(`/api/v1/stats?month=${m}`, key)).json;
    assert.deepEqual([s.invoice.billable, s.invoice.total, s.invoice.notBillable], [false, 0, 'This is your own account, so nothing is invoiced for it.']);
    if (m === month) assert.equal(s.minutes, 900, 'its calls and minutes are still counted');
  }
});

// ---- the month-end run and a client GSTIN that cannot be right (last: it issues the running month) -------------

test('the month-end run counts a client whose GSTIN cannot be right as waiting, keeps the month open, tells the team once a day and issues the rest', async () => {
  const bad = await client({ name: 'Month End Old Clinic' }, paying(day(back(1)))), fine = await client({ name: 'Month End Fine' }, paying(day(back(1))));
  await db.patch('clients', bad, { gstin: WRONG_GSTIN });
  const sentence = gstinSentence((await getClient(bad)).name);
  const month = running, t0 = firstOf(month).getTime(), HOUR = 3600001; // the run for the running month, on the 1st of the next
  const seen = new Set(alerts);
  const about = (re) => fresh(seen).filter((x) => re.test(x.message));

  const first = await pass(new Date(t0));
  assert.ok(first.invoiced >= 1); assert.equal(first.invoiceFailures, 1, 'only that client is held back');
  assert.match((await billing.getInvoice(fine, month)).number, /^TCC\//, 'the other clients are issued normally');
  assert.equal(await billing.getInvoice(bad, month), null); assert.equal(await db.get('jobs', `invoice-run:${month}`), null);
  assert.deepEqual(first.invoiceMonthsOpen, [month]);
  assert.deepEqual((await openNote(month)).waiting.map((w) => [w.clientId, w.why]), [[bad, 'client_gstin']]);
  await pass(new Date(t0 + HOUR));
  const said = about(/is waiting/);
  assert.equal(said.length, 1, 'told once that day, not once an hour');
  assert.equal(said[0].message, `1 invoice for ${label(month)} is waiting (${(await getClient(bad)).name}). ${sentence} Once that is put right the month-end run issues them by itself. This reminder comes once a day.`);
  assert.equal(about(/is not finished|is on hold/).length, 0, 'and not a second time in other words');
  const shown = await notices(back(2));
  assert.ok(shown.some((n) => n.startsWith(`1 invoice is waiting to be issued: 1 for ${label(month)}.`)), JSON.stringify(shown)); assert.ok(shown.includes(sentence));
  await pass(new Date(t0 + 24 * HOUR));
  assert.equal(about(/is waiting/).length, 2, 'and once again the next day');

  // Corrected: the next pass issues it by itself and the month is done.
  assert.equal((await env.patch(`/api/admin/clients/${bad}`, { gstin: RIGHT_GSTIN }, ADMIN)).status, 200);
  const done = await pass(new Date(t0 + 25 * HOUR));
  assert.equal(done.invoiced, 1); assert.equal(done.invoiceFailures, undefined); assert.equal(done.invoiceMonthsOpen, undefined);
  assert.equal((await billing.getInvoice(bad, month)).buyer.gstin, RIGHT_GSTIN);
  assert.ok(await db.get('jobs', `invoice-run:${month}`)); assert.equal(await openNote(month), null);
  assert.ok(!(await notices()).some((n) => /waiting to be issued/.test(n) || n === sentence));
  assert.equal(await billing.getInvoice('tcc', month), null, 'and the reseller\'s own account got no invoice from the run');
});

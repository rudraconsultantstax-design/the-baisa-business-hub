// Round 4, where the two packages meet: the minutes of a client put on trial again after it had paid. The
// calling limit (compliance.js) and the draft with its usage alerts (billing.js) must count the same minutes,
// and a client the reseller puts on a new trial must be able to call on it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, db, ADMIN } from './helpers.js';
import * as billing from '../src/services/billing.js';
import * as money from '../src/util/money.js';
import * as compliance from '../src/services/compliance.js';
import { createClient, getClient } from '../src/services/clients.js';

const env = await boot();
test.after(() => env.close());

const running = billing.monthKey();
const back = (n) => { let m = running; for (let i = 0; i < n; i++) m = money.prevMonth(m); return m; };
const NOON = new Date(`${compliance.ist(new Date()).day}T06:30:00Z`); // noon in India today: inside every calling window
let made = 0, seq = 0;
const num = () => `+9197111${String(10000 + ++seq)}`;
// A client whose past is set by the test: paying since four months ago unless the stamps say otherwise.
async function client(name, fields = {}, stamps = {}) {
  const r = await createClient({ vertical: 'clinic', tier: 'reception', status: 'active', stateCode: '08', ...fields, name: `Seam ${++made} ${name}` });
  const since = `${back(4)}-10T06:00:00.000Z`;
  await db.patch('clients', r.client.id, { createdAt: since, activatedAt: since, ...stamps });
  return r.client.id;
}
const use = (id, minutes, when, tag) => billing.recordUsage({ clientId: id, callId: `seam-${id}-${tag}`, seconds: minutes * 60, now: when });
// A moment after the last change to the record, so that what is used next is plainly later than the start of a trial.
const later = async () => { await new Promise((r) => setTimeout(r, 5)); return new Date(); };
const screen = async (id) => compliance.screenOutbound({ client: await getClient(id), agentKey: 'appointment', toNumber: num(), now: NOON });
const budget = async (id) => { const b = await compliance.minuteBudget(await getClient(id), NOON); return [b.period, b.cap, b.used, b.remaining]; };
const meter = async (id, month = running) => { const d = await billing.computeInvoice(id, month); return [d.trial, d.usagePeriod, d.minutes, d.includedMinutes]; };
const setStatus = (id, status) => env.patch(`/api/admin/clients/${id}`, { status }, ADMIN);

test('a client that paid and is put on a new trial can call on it: its paid minutes do not use up the trial, and the trial ends at its own allowance', async () => {
  const id = await client('Back Again');
  await use(id, 150, new Date(`${back(2)}-12T06:00:00Z`), 'paid'); // more than a whole trial, used and billed while it paid
  assert.equal((await setStatus(id, 'trial')).status, 200);
  const rec = await getClient(id);
  assert.ok(rec.trialAgainAt, 'the record says when the new trial began');

  // Nothing of the new trial is used yet: the first call goes through, and the screens say the same.
  const first = await screen(id);
  assert.equal(first.ok, true, first.reason);
  assert.deepEqual(await budget(id), ['trial', 100, 0, 100]);
  assert.deepEqual(await meter(id), [true, 'trial', 0, 100]);
  assert.equal((await billing.computeInvoice(id, back(2))).minutes, 150, 'the month it paid for keeps its minutes, and is still billed');
  assert.equal((await billing.computeInvoice(id, back(2))).trial, false);

  // The trial is still one allowance, not an open door: 99 minutes leave one, the hundredth ends it.
  await use(id, 99, await later(), 't1');
  assert.equal((await screen(id)).ok, true);
  assert.deepEqual(await budget(id), ['trial', 100, 99, 1]);
  await use(id, 1, await later(), 't2');
  const over = await screen(id);
  assert.deepEqual([over.ok, over.code, over.retryable, over.scope], [false, 'MINUTE_CAP', false, 'account']);
  assert.equal(over.reason, 'The free trial of 100 minutes has been used up. Calls start again once the account moves to a paid plan.');
  assert.deepEqual(await meter(id), [true, 'trial', 100, 100], 'the draft shows the trial as used up, like the calling limit');

  // Pausing and resuming is the same trial, not a new one.
  assert.equal((await setStatus(id, 'paused')).status, 200);
  assert.equal((await env.call('POST', `/api/admin/clients/${id}/resume`, { body: {}, headers: ADMIN })).status, 200);
  const resumed = await getClient(id);
  assert.deepEqual([resumed.status, resumed.trialAgainAt], ['trial', rec.trialAgainAt]);
  assert.equal((await screen(id)).code, 'MINUTE_CAP', 'a resumed trial has no fresh minutes');

  // A paying client again has no trial limit; set back to trial once more, that trial starts with its own minutes.
  await later();
  assert.equal((await setStatus(id, 'active')).status, 200);
  assert.equal((await screen(id)).ok, true);
  assert.deepEqual(await budget(id), [null, null, 0, null]);
  await later();
  assert.equal((await setStatus(id, 'trial')).status, 200);
  const again = await getClient(id);
  assert.ok(again.trialAgainAt > rec.trialAgainAt && again.trials?.length === 1);
  assert.deepEqual((await budget(id)).slice(0, 3), ['trial', 100, 0]);
  assert.deepEqual(await meter(id), [true, 'trial', 0, 100]);
});

test('a first trial, and a trial whose record does not say when it began, count every minute as before', async () => {
  // Never paid: one allowance from the first call on.
  const first = (await createClient({ name: `Seam ${++made} First Trial`, vertical: 'clinic', tier: 'reception' })).client.id;
  await use(first, 60, new Date(`${back(1)}-10T06:00:00Z`), 'old');
  await use(first, 40, await later(), 'new');
  assert.deepEqual(await budget(first), ['trial', 100, 100, 0]);
  assert.equal((await screen(first)).code, 'MINUTE_CAP');
  assert.deepEqual(await meter(first), [true, 'trial', 100, 100]);

  // On trial with an earlier paid time but without the stamp (as an earlier version wrote it): read as before,
  // every minute it ever used. Setting it active and back to trial writes the stamp.
  const legacy = await client('Unstamped', {}, { status: 'trial' });
  await use(legacy, 120, new Date(`${back(2)}-12T06:00:00Z`), 'old');
  assert.equal((await getClient(legacy)).trialAgainAt ?? null, null);
  assert.deepEqual((await budget(legacy)).slice(0, 3), ['trial', 100, 120]);
  assert.equal((await screen(legacy)).code, 'MINUTE_CAP');
  assert.deepEqual(await meter(legacy), [true, 'trial', 120, 100]);

  // A usage row that does not say when it was written is not taken for an old one: it counts.
  const id = await client('Undated Row');
  await use(id, 150, new Date(`${back(2)}-12T06:00:00Z`), 'paid');
  await setStatus(id, 'trial');
  await db.insert('usage', `bolna:seam-${id}-undated`, { engine: 'bolna', clientId: id, callId: `seam-${id}-undated`, seconds: 30 * 60, minutes: 30, direction: 'outbound', month: running });
  assert.deepEqual((await budget(id)).slice(0, 3), ['trial', 100, 30]);
  assert.deepEqual(await meter(id), [true, 'trial', 30, 100]);
});

test('the team is told about a later trial\'s minutes once they are that trial\'s own, not because of what was used while paying', async () => {
  const id = await client('Alerted');
  await use(id, 95, new Date(`${back(2)}-12T06:00:00Z`), 'paid');
  await setStatus(id, 'trial');
  await use(id, 10, await later(), 't1');
  assert.equal(await billing.checkUsageAlerts(await getClient(id), running), null, '10 of 100 trial minutes: nothing to tell, whatever the paid months held');
  await use(id, 75, await later(), 't2');
  assert.deepEqual(await billing.checkUsageAlerts(await getClient(id), running), { level: 80, pct: 85 });
});

// ---- the billing page is told what the overview is told ----------------------------------------------------

test('the month\'s register carries every sentence about waiting invoices, whichever month is asked for, in step with the overview', async () => {
  const month = back(2), label = money.monthLabel(month);
  const reg = async (m) => (await env.get(`/api/admin/invoices?month=${m}`, ADMIN)).json;
  const before = (await reg(running)).notices;
  assert.ok(Array.isArray(before) && !before.some((n) => /waiting to be issued/.test(n)));
  // What the month-end run writes down for a month whose invoices wait (billing.keepMonthOpen).
  await billing.keepMonthOpen(month, [{ clientId: 'seam-x', client: 'Seam Waiting', month, error: 'held', waiting: 'seller_gstin' }]);
  try {
    const said = `1 invoice is waiting to be issued: 1 for ${label}. The month-end run comes back for this month every hour and issues them by itself once what holds them back is put right.`;
    for (const m of [running, month, back(1)]) assert.ok((await reg(m)).notices.includes(said), `the register of ${m} names the month that waits`);
    const now = (await reg(running)).notices, overview = (await env.get('/api/admin/overview', ADMIN)).json.notices;
    assert.deepEqual(overview.slice(0, now.length), now, 'the overview starts with the same sentences');
  } finally { await billing.closeMonth(month); }
  assert.deepEqual((await reg(running)).notices, before);
});

test('issuing a month by hand keeps the list of waiting months in step: rewritten while a client still waits, gone after a clean run, never started by hand', async () => {
  const month = back(1), label = money.monthLabel(month);
  const bad = await client('Held Clinic');
  await db.patch('clients', bad, { gstin: '08ABCDE1234F1Z5' }); // an older record: the last character fails the check
  const name = (await getClient(bad)).name;
  const sentence = `The GSTIN saved for ${name} does not pass its built-in check, so a character is probably wrong. Compare it with the client's registration certificate and correct it, or clear it to invoice this client as unregistered.`;
  const issue = async (m) => (await env.post('/api/admin/invoices/finalize', { month: m }, ADMIN)).json;
  const note = () => db.get('jobs', `invoice-open:${month}`);
  const notices = async () => (await env.get(`/api/admin/invoices?month=${running}`, ADMIN)).json.notices;

  const first = await issue(month);
  assert.equal(first.waiting, 1); assert.equal(first.invoices.find((i) => i.clientId === bad).error, sentence);
  assert.equal(await note(), null, 'a run made by hand does not put a month on the list');

  // The month-end run had written the month down, with one more client than waits today.
  await billing.keepMonthOpen(month, [{ clientId: bad, client: name, month, error: sentence, waiting: 'client_gstin' }, { clientId: 'seam-gone', client: 'Seam Gone', month, error: 'held', waiting: 'client_gstin' }]);
  assert.ok((await notices()).some((n) => n.startsWith(`2 invoices are waiting to be issued: 2 for ${label}.`)));
  const again = await issue(month);
  assert.equal(again.waiting, 1);
  assert.deepEqual((await note()).waiting.map((w) => [w.clientId, w.why]), [[bad, 'client_gstin']], 'the note says who still waits');
  const shown = await notices();
  assert.ok(shown.some((n) => n.startsWith(`1 invoice is waiting to be issued: 1 for ${label}.`)), JSON.stringify(shown));
  assert.ok(shown.includes(sentence), 'and why');

  // Corrected and issued by hand: nothing waits any more, and the console stops saying so at once.
  assert.equal((await env.patch(`/api/admin/clients/${bad}`, { gstin: '08ABCDE1234F1Z0' }, ADMIN)).status, 200);
  const done = await issue(month);
  assert.deepEqual([done.issued, done.waiting, done.failed], [1, 0, 0]);
  assert.match((await billing.getInvoice(bad, month)).number, /^TCC\//);
  assert.equal(await note(), null);
  assert.ok(!(await notices()).some((n) => /waiting to be issued/.test(n)));
});

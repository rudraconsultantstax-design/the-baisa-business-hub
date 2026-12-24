// Round 3, where the three packages meet: what storage says when it cannot give out an invoice number and what
// billing, the month-end run, the console and the operator's tools do with it; the month-end alert on a day that
// began with invoices waiting for the seller's GSTIN; start-up settings that used to end in a stack trace.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boot, db, ADMIN } from './helpers.js';
import * as billing from '../src/services/billing.js';
import * as money from '../src/util/money.js';
import * as compliance from '../src/services/compliance.js';
import { createClient, getClient } from '../src/services/clients.js';
import { runOnce } from '../src/services/scheduler.js';
import { sent as alerts } from '../src/integrations/notify.js';
import { resetRateLimits } from '../src/middleware.js';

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
const firstOf = (month) => new Date(`${money.nextMonth(month)}-01T03:00:00Z`);
let made = 0;
// A paying client since four months ago, so every month used here has a plan fee to invoice.
async function paying(name = 'Traders') {
  const r = await createClient({ vertical: 'clinic', tier: 'reception', status: 'active', stateCode: '08', name: `Integ ${++made} ${name}` });
  const since = `${back(4)}-10T06:00:00.000Z`;
  await db.patch('clients', r.client.id, { createdAt: since, activatedAt: since });
  return r.client.id;
}
// What the file store says when counters.json is gone (src/db/file.js words it; any store's sentence is passed on the same way).
const STORE_SAYS = 'The file that holds the last invoice numbers ("/data/counters.json") is missing, although this data folder already holds 3 numbered invoices. No new invoice number is given out until the file is back. Put the file back from a backup. Everything else keeps working, and no restart is needed afterwards.';
const noCounter = (code = 'COUNTERS_MISSING') => {
  const real = db.counter; let asked = 0;
  db.counter = async () => { asked++; throw Object.assign(new Error(code ? STORE_SAYS : 'storage is briefly unavailable'), code ? { code } : {}); };
  return { undo: () => { db.counter = real; }, asked: () => asked };
};
function tmp() { const d = mkdtempSync(path.join(tmpdir(), 'tcc-integ-')); tmpDirs.push(d); return d; }
const BASE = { PATH: process.env.PATH, DRY_RUN: 'true', LOG_LEVEL: 'silent', NODE_ENV: 'production', HOST: '127.0.0.1', SCHEDULER_ENABLED: 'false', SEED_DEMO: 'true',
  INTERNAL_API_KEY: 'integ-test-admin-key-0123456789', BOLNA_WEBHOOK_TOKEN: 'integ-test-hook-token-0123456789', SELLER_GSTIN: '08AAAAA0000A1Z2', SELLER_STATE_CODE: '08', DATABASE_URL: '' };
const run = (file, args, extra) => spawnSync(process.execPath, [file, ...args], { cwd: root, encoding: 'utf8', timeout: 30000, env: { ...BASE, ...extra } });

// ---- storage that cannot give out an invoice number -------------------------------------------------------

test('when storage cannot give out an invoice number, issuing says the store\'s own sentence once and stops', async () => {
  const month = back(1), ids = [await paying('One'), await paying('Two'), await paying('Three')];
  const broken = noCounter();
  let out, api;
  try {
    out = await billing.finalizeAll(month, { actor: 'test', now: firstOf(month) });
    api = await env.post('/api/admin/invoices/finalize', { month }, ADMIN);
  } finally { broken.undo(); }
  const failed = out.filter((i) => i.error);
  assert.equal(failed.length, 1, 'one entry says it, not one per client');
  assert.equal(failed[0].error, STORE_SAYS, 'in the words of the store, which say what to put right');
  assert.equal(failed[0].stopped, 'storage');
  assert.ok(!out.some((i) => /could not be issued this time/.test(i.error || '')), 'not the general "look at the server log"');
  assert.equal(out.at(-1), failed[0], 'and the run stops there: every other client would fail the same way');
  assert.equal(broken.asked(), 2, 'a number was asked for once in each run, not once per client');
  for (const id of ids) assert.equal(await db.get('invoices', `${id}:${month}`), null, 'nothing half-issued is left behind');
  // The console's "Issue invoices" gets the same sentence, and is told that the run stopped.
  assert.equal(api.status, 200); assert.equal(api.json.failed, 1); assert.equal(api.json.issued, 0);
  assert.equal(api.json.stopped, STORE_SAYS);
  assert.equal(api.json.invoices.filter((i) => i.error).length, 1); assert.equal(api.json.invoices.find((i) => i.error).error, STORE_SAYS);
  // A failure that is not the store's own word keeps the general sentence, and every client is still tried.
  const brief = noCounter(null);
  let again;
  try { again = await billing.finalizeAll(month, { actor: 'test', now: firstOf(month) }); } finally { brief.undo(); }
  assert.ok(again.filter((i) => /could not be issued this time/.test(i.error || '')).length >= 3);
  assert.ok(!again.some((i) => i.stopped));
  // Put right: the same request issues them.
  const ok = await env.post('/api/admin/invoices/finalize', { month }, ADMIN);
  assert.equal(ok.json.failed, 0); assert.ok(ok.json.issued >= 3); assert.equal(ok.json.stopped, undefined);
  for (const id of ids) assert.match((await billing.getInvoice(id, month)).number, /^TCC\//);
});

test('the console is shown what storage needs before invoice numbers can be given out again', async () => {
  const real = db.problems;
  db.problems = async () => [{ code: 'COUNTERS_MISSING', message: STORE_SAYS }];
  try { assert.deepEqual((await env.get('/api/admin/overview', ADMIN)).json.notices, [STORE_SAYS]); } finally { db.problems = real; }
  assert.deepEqual((await env.get('/api/admin/overview', ADMIN)).json.notices, [], 'and nothing when all is well');
});

// ---- the month-end run -----------------------------------------------------------------------------------

test('the month-end run: a real failure is reported on a day that began with the GSTIN wait; a store that stopped is reported in its own words', async () => {
  await paying('Month End');
  const noon = new Date(`${compliance.ist().day}T06:30:00.000Z`).getTime(), HOUR = 3600001, DAY = 24 * 3600000;
  const lastOf = (t) => money.prevMonth(billing.monthKey(new Date(t)));
  const dial = async () => ({ ok: false });
  const seen = new Set(alerts);
  const about = (re) => alerts.filter((a) => !seen.has(a) && re.test(a.message));
  await withEnv({ AUTO_INVOICE: 'true' }, async () => {
    // Day one, first pass: the seller's GSTIN is not set. Billing says so; the general alert is not sent as well.
    await withEnv({ SELLER_GSTIN: null }, () => runOnce(new Date(noon), { placeCall: dial }));
    assert.equal(about(/GSTIN/).length, 1); assert.equal(about(/is not finished/).length, 0);
    // An hour later the GSTIN is there, but invoices fail for another reason. That is news, the same day.
    const brief = noCounter(null);
    try {
      const r = await runOnce(new Date(noon + HOUR), { placeCall: dial });
      assert.ok(r.invoiceFailures >= 1);
    } finally { brief.undo(); }
    assert.equal(about(/is not finished/).length, 1, 'the team is told about the failure that is not the GSTIN');
    assert.match(about(/is not finished/)[0].message, /could not be invoiced/);

    // Next day: storage cannot give out a number. One alert, in the store's words, and the run stops at the first client.
    const t = noon + DAY, broken = noCounter();
    try {
      const r = await runOnce(new Date(t), { placeCall: dial });
      assert.equal(r.invoiced, 0); assert.equal(r.invoiceFailures, 1, 'one entry, not one per client');
      await runOnce(new Date(t + HOUR), { placeCall: dial });
    } finally { broken.undo(); }
    const hold = about(/is on hold/);
    assert.equal(hold.length, 1, 'once a day, not once an hour');
    assert.ok(hold[0].message.includes(STORE_SAYS), 'the alert carries what to put right');
    assert.match(hold[0].message, new RegExp(`^Month-end billing for ${lastOf(t)} is on hold\\.`));
    assert.equal(about(/is not finished/).length, 1, 'and not a second time in general words');
    assert.equal(await db.get('jobs', `invoice-run:${lastOf(t)}`), null, 'the month is not marked as done');
    // Put right: the next pass issues them and marks the month done.
    const done = await runOnce(new Date(t + 2 * HOUR), { placeCall: dial });
    assert.ok(done.invoiced >= 1); assert.equal(done.invoiceFailures, undefined);
    assert.ok(await db.get('jobs', `invoice-run:${lastOf(t)}`));
  });
});

// ---- privacy and follow-ups ---------------------------------------------------------------------------------

test('erasing a person also removes the note of who marked their follow-up; a marked follow-up says so in words that fit its kind', async () => {
  const id = await paying('Privacy'), acting = { ...ADMIN, 'x-client-id': id };
  const n = '+919820770001', at = new Date().toISOString();
  const call = (callId, kind) => db.put('calls', `bolna:${callId}`, { clientId: id, engine: 'bolna', callId, customer: n, to: n, status: 'completed', followUp: 'open', followUpKind: kind, followUpReason: 'x', at });
  await call('integ-fu-1', 'check'); await call('integ-fu-2', 'callback');
  for (const c of ['integ-fu-1', 'integ-fu-2']) assert.equal((await env.post(`/api/v1/calls/bolna/${c}/followup`, {}, acting)).status, 200);
  assert.ok(await db.get('followup_marks', 'bolna:integ-fu-1'));
  const twice = await env.post('/api/v1/calls/bolna/integ-fu-1/followup', {}, acting);
  assert.equal(twice.status, 409); assert.match(twice.json.error, /^This follow-up was already marked as handled/, 'nobody was waiting for a callback on a call that only had to be checked');
  assert.match((await env.post('/api/v1/calls/bolna/integ-fu-2/followup', {}, acting)).json.error, /^This callback was already marked as handled/);
  const gone = await env.post('/api/v1/privacy/erase', { number: n }, acting);
  assert.equal(gone.json.erased.calls, 2);
  assert.equal(await db.get('followup_marks', 'bolna:integ-fu-1'), null); assert.equal(await db.get('followup_marks', 'bolna:integ-fu-2'), null);
});

// ---- the website ----------------------------------------------------------------------------------------------

test('a demo call asked for outside calling hours names the hours that are really set', async () => {
  const h = compliance.ist().hour, start = h < 12 ? 13 : 1, end = start + 5; // five hours that do not include this one
  await withEnv({ SITE_DEMO_CALLS: 'true', CALL_WINDOW_START: String(start), CALL_WINDOW_END: String(end) }, async () => {
    resetRateLimits();
    const r = await env.post('/api/public/lead', { name: 'Asha', phone: '9820770002', consent: true, callMe: true });
    assert.equal(r.status, 201, r.text); assert.equal(r.json.calling, false);
    assert.equal(r.json.message, `We call between ${start === 13 ? '1 pm and 6 pm' : '1 am and 6 am'}, India time. Our team will call you then.`);
  });
  resetRateLimits();
});

// ---- starting up, and the operator's tools ----------------------------------------------------------------------

test('a PORT that is not a port, a data folder that cannot be used and a database address that is not one are each said in one plain line', () => {
  for (const port of ['70000', '-1', '80.5', '0']) {
    const r = run('src/server.js', [], { DATA_DIR: tmp(), PORT: port });
    assert.equal(r.status, 1, `PORT=${port}`);
    assert.equal(r.stderr.trim(), `Could not start TCC Voice Agent: PORT must be a whole number between 1 and 65535 (it is set to "${port}").`);
  }
  const dir = tmp(), notAFolder = path.join(dir, 'file'); writeFileSync(notAFolder, 'x');
  const bad = run('src/server.js', [], { DATA_DIR: notAFolder, PORT: '5999' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^Could not start TCC Voice Agent: The data folder ".*" cannot be used: /m);
  assert.doesNotMatch(bad.stderr, /could not be opened or prepared|\n\s+at /, 'the store\'s sentence as it is, no wrapper and no stack trace');
  const url = run('src/server.js', [], { DATABASE_URL: 'not a database address', PORT: '5999' });
  assert.equal(url.status, 1);
  assert.match(url.stderr, /^Could not start TCC Voice Agent: DATABASE_URL is not a database address/m);
  assert.doesNotMatch(url.stderr, /could not be opened or prepared|\n\s+at /);
  const cli = run('src/cli.js', ['clients'], { DATA_DIR: notAFolder });
  assert.equal(cli.status, 1); assert.match(cli.stderr, /^The data folder ".*" cannot be used: /m, 'the command-line tool says it the same way, without "Error:"');
  assert.doesNotMatch(cli.stderr, /^Error: /m);
});

test('with the counters file missing, doctor shows it as a failed check and issuing prints the store\'s sentence once', () => {
  const dir = tmp();
  const inv = { clientId: 'old-client', client: 'Old Client', month: '2026-01', number: 'TCC/25-26/0007', status: 'issued', total: 7080, at: '2026-02-01T03:00:00.000Z' };
  writeFileSync(path.join(dir, 'invoices.jsonl'), JSON.stringify({ id: 'old-client:2026-01', doc: inv }) + '\n'); // an invoice is there, counters.json is not
  const doc = run('src/cli.js', ['doctor'], { DATA_DIR: dir });
  assert.match(doc.stdout, /✗ Invoice numbers can be given out\s+The file that holds the last invoice numbers \(".*counters\.json"\) is missing/);
  assert.equal(doc.status, 1, 'it has to be right before going live');
  const issue = run('src/cli.js', ['invoices', running, '--finalize', '--force'], { DATA_DIR: dir });
  const told = issue.stdout.split('\n').filter((l) => /is missing, although this data folder already holds 1 numbered invoice/.test(l));
  assert.equal(told.length, 1, issue.stdout + issue.stderr);
  assert.doesNotMatch(issue.stdout, /could not be issued this time/);
  assert.equal(issue.status, 1);
  const fine = run('src/cli.js', ['doctor'], { DATA_DIR: tmp() });
  assert.match(fine.stdout, /✓ Invoice numbers can be given out/);
});

test('a client record says what the screens need: where a paused account returns to, and whether its assistants are behind', async () => {
  const r = await createClient({ vertical: 'clinic', tier: 'reception', status: 'trial', name: `Integ ${++made} Trial` });
  const id = r.client.id;
  await env.patch(`/api/admin/clients/${id}`, { status: 'paused' }, ADMIN);
  const paused = (await env.get(`/api/admin/clients/${id}`, ADMIN)).json.client;
  assert.equal(paused.status, 'paused'); assert.equal(paused.pausedFrom, 'trial');
  const resumed = await env.post(`/api/admin/clients/${id}/resume`, undefined, ADMIN);
  assert.equal(resumed.status, 200); assert.equal(resumed.json.resumedTo, 'trial'); assert.match(resumed.json.note, /is back on its free trial/);
  assert.equal((await getClient(id)).activatedAt ?? null, null, 'a resumed trial has not become a paying client');
  await db.patch('clients', id, { assistantsNeedUpdate: true, assistantsNeedUpdateSince: new Date().toISOString() });
  const listed = (await env.get('/api/admin/clients', ADMIN)).json.clients.find((c) => c.id === id);
  assert.equal(listed.assistantsNeedUpdate, true, 'the clients list can mark it');
  const inOverview = async () => (await env.get('/api/admin/overview', ADMIN)).json.clients.find((c) => c.id === id)?.assistantsNeedUpdate;
  assert.equal(await inOverview(), true, 'the overview can mark it too');
  await env.post(`/api/admin/clients/${id}/provision`, {}, ADMIN);
  assert.equal(await inOverview(), false, 'and the overview drops the mark with the record');
  assert.equal((await env.get(`/api/admin/clients/${id}`, ADMIN)).json.client.assistantsNeedUpdate ?? null, null, 'and a successful update clears the mark');
});

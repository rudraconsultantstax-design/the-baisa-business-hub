// Where the parts meet: what one part of the server now says, and what the part next to it does with it.
// Settings left blank, what the campaign dialer does with each refusal, what the activity log, the privacy
// requests and the statistics know about new records, and what the console, portal and website are told.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boot, db, ADMIN, bolnaEvent } from './helpers.js';
import * as envMod from '../src/config/env.js';
import * as campaigns from '../src/services/campaigns.js';
import * as compliance from '../src/services/compliance.js';
import * as billing from '../src/services/billing.js';
import * as bolna from '../src/engines/bolna.js';
import { placeCall, callDocId } from '../src/services/calls.js';
import { processCallEvent } from '../src/services/events.js';
import { exportSubject, eraseSubject } from '../src/services/privacy.js';
import { clientStats } from '../src/services/stats.js';
import { getClient, ValidationError } from '../src/services/clients.js';
import { ARCHETYPES } from '../src/verticals/index.js';
import { sent as alerts } from '../src/integrations/notify.js';
import { resetRateLimits } from '../src/middleware.js';
import { pgSsl, poolMax } from '../src/db/postgres.js';

const env = await boot();
test.after(() => env.close());
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const T0 = new Date('2026-07-15T06:00:00Z'); // 11:30 in India
const at = (min) => new Date(T0.getTime() + min * 60000);
const withEnv = async (vars, fn) => {
  const old = {};
  for (const k in vars) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } }
};
let made = 0;
const mk = async (over = {}) => {
  const r = await env.post('/api/admin/clients', { name: `Seam ${++made} Clinic`, vertical: 'clinic', tier: 'growth', status: 'active', ...over }, ADMIN);
  assert.equal(r.status, 201, r.text);
  return { id: r.json.client.id, h: { 'x-api-key': r.json.apiKey }, asAdmin: { ...ADMIN, 'x-client-id': r.json.client.id } };
};
const hook = (clientId, agent, body) => env.post(`/webhooks/bolna?client_id=${clientId}&agent=${agent}&token=${bolna.webhookToken(clientId, agent)}`, body);
const failedEvent = (clientId, agent, id, to, status = 'busy') => bolna.parseWebhook({ body: { id, status, telephony_data: { call_type: 'outbound', to_number: to } }, query: { client_id: clientId, agent, token: bolna.webhookToken(clientId, agent) } });
const APPT = { expert: 'Dr Rao', date: 'kal', time: '11 baje' };
const rowsOf = (id) => campaigns.listContacts(id);
// A local stand-in for the voice engine. `answer(body)` returns [status, json].
async function mockEngine(answer) {
  const hits = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', async () => {
    const body = b ? JSON.parse(b) : null; hits.push({ url: req.url, body });
    const [status, json] = await answer(body, hits);
    res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(json));
  }); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, hits, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}
const liveAgent = (clientId, key) => db.put('agents', `${clientId}:${key}`, { clientId, key, engine: 'bolna', engineAgentId: `ag_live_${key}`, name: key, category: ARCHETYPES[key].category, version: 'test', at: new Date().toISOString() });
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// ---- settings ---------------------------------------------------------------------------------------------

const sources = (dir = path.join(root, 'src')) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
const settingNames = () => {
  const names = new Set();
  for (const f of sources()) for (const m of fs.readFileSync(f, 'utf8').matchAll(/process\.env\.([A-Z][A-Z0-9_]*)|env(?:Str|Num|Bool)\('([A-Z][A-Z0-9_]*)'/g)) names.add(m[1] || m[2]);
  for (const k of ['INTERAKT_TPL_WELCOME', 'INTERAKT_TPL_PAYMENT', 'INTERAKT_TPL_GST', 'PGSSLMODE', 'PGSSLROOTCERT', 'PGSSL']) names.add(k);
  return [...names].sort();
};
const snapshot = () => JSON.stringify({
  cfg: Object.fromEntries(Object.keys(Object.getOwnPropertyDescriptors(envMod.cfg)).map((k) => [k, envMod.cfg[k]])),
  problems: envMod.billingConfigProblems(), perDay: compliance.MAX_CALLS_PER_NUMBER_PER_DAY(), optOutDays: compliance.suppressionDays(),
  pool: poolMax(process.env.PG_POOL_MAX), tls: pgSsl('postgres://u:p@db.example.internal/x'), tlsLocal: pgSsl('postgres://u:p@localhost/x'),
});

test('a setting left empty or holding only spaces is read exactly like one that is not set', async () => {
  const names = settingNames();
  assert.ok(names.length > 60 && names.includes('PORT') && names.includes('DB_SCHEMA') && names.includes('CAMPAIGN_MAX_CONTACTS'), 'the settings are found in the source');
  for (const name of names) {
    const unset = await withEnv({ [name]: null }, snapshot);
    for (const blank of ['', '   ', '\t']) assert.equal(await withEnv({ [name]: blank }, snapshot), unset, `${name}=${JSON.stringify(blank)} must mean "not set"`);
  }
  // The built-in defaults a blank falls back to, for the ones that would otherwise break something.
  await withEnv({ PORT: ' ', DB_SCHEMA: '', DEFAULT_ENGINE: ' ', PUBLIC_BASE_URL: '', RETENTION_DAYS: ' ', COGS_PER_MIN: '', CALL_WINDOW_START: ' ', CALL_WINDOW_END: '', BOLNA_WEBHOOK_TOKEN: '  ', WEBHOOK_SECRET: 'older-name-still-works', INVOICE_PREFIX: ' ', MAX_CALLS_PER_NUMBER_PER_DAY: ' ', PG_POOL_MAX: ' ' }, () => {
    const c = envMod.cfg;
    assert.deepEqual([c.port, c.dbSchema, c.defaultEngine, c.publicBaseUrl, c.retentionDays, c.cogsPerMin, c.windowStart, c.windowEnd, c.seller.invoicePrefix], [3000, 'voice', 'bolna', 'http://localhost:3000', 90, 5.5, 9, 21, 'TCC']);
    assert.equal(c.webhookSecret, 'older-name-still-works', 'a blank new name does not hide the older one');
    assert.equal(compliance.MAX_CALLS_PER_NUMBER_PER_DAY(), 3, 'not 0, which would refuse every call');
    assert.equal(poolMax(process.env.PG_POOL_MAX), 10, 'not a pool of 0 connections');
  });
  assert.deepEqual([envMod.envNum('NO_SUCH_SETTING', 7), envMod.envStr('NO_SUCH_SETTING', 'd'), envMod.envBool('NO_SUCH_SETTING', true)], [7, 'd', true]);
  await withEnv({ SEAM_X: ' 12 ', SEAM_Y: ' yes ', SEAM_Z: 'abc' }, () => assert.deepEqual([envMod.envNum('SEAM_X', 1), envMod.envBool('SEAM_Y'), envMod.envNum('SEAM_Z', 4)], [12, true, 4]));

  // Settings are read through config/env.js only. The three exceptions are not settings with a default to fall back to.
  const allowed = { 'util/log.js': ['LOG_LEVEL'], 'services/billing.js': ['NODE_ENV'], 'db/postgres.js': ['PG_POOL_MAX'] };
  for (const f of sources()) {
    const rel = path.relative(path.join(root, 'src'), f).split(path.sep).join('/');
    if (rel === 'config/env.js') continue;
    const direct = [...fs.readFileSync(f, 'utf8').matchAll(/process\.env(?:\.([A-Z][A-Z0-9_]*)|\[)/g)].map((m) => m[1] || '[…]').filter((n) => !(allowed[rel] || []).includes(n));
    assert.deepEqual(direct, [], `${rel} reads a setting straight from process.env; use envStr / envNum / envBool from config/env.js`);
  }
});

test('a do-not-call request never ends by itself unless a number of days is set, and the website is told so', async () => {
  await withEnv({ OPTOUT_SUPPRESSION_DAYS: null }, async () => {
    assert.equal(envMod.cfg.suppressionDays, 0); assert.equal(compliance.suppressionDays(), 0);
    const c = (await env.get('/api/public/catalog')).json;
    assert.deepEqual([c.suppressionDays, c.suppressionNeverExpires], [0, true]);
    assert.ok(c.agents.every((a) => Array.isArray(a.required) && a.required.every((v) => a.vars.includes(v))), 'each assistant says which blanks it cannot do without');
  });
  for (const odd of ['', '  ', '0', '-5', 'ninety']) await withEnv({ OPTOUT_SUPPRESSION_DAYS: odd }, () => assert.deepEqual([envMod.cfg.suppressionDays, compliance.suppressionDays()], [0, 0], `"${odd}" is not an expiry`));
  await withEnv({ OPTOUT_SUPPRESSION_DAYS: '30' }, async () => {
    const c = (await env.get('/api/public/catalog')).json;
    assert.deepEqual([c.suppressionDays, c.suppressionNeverExpires], [30, false]);
  });
});

test('blank optional settings stop neither the server nor the operator tool from starting', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-blank-'));
  const port = await freePort();
  const blanks = Object.fromEntries(settingNames().map((n, i) => [n, i % 2 ? '' : '  ']));
  const set = { ...process.env, ...blanks, NODE_ENV: 'production', DRY_RUN: 'true', INTERNAL_API_KEY: 'blank-test-admin-key-0123456789', BOLNA_WEBHOOK_TOKEN: 'blank-test-hook-token-0123456789', DATA_DIR: dir, PORT: String(port), LOG_LEVEL: 'silent' };
  delete set.DATABASE_URL; delete set.TEST_DATABASE_URL;
  const server = spawn(process.execPath, ['src/server.js'], { cwd: root, env: set, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; server.stdout.on('data', (d) => { out += d; }); server.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((r) => server.once('exit', r));
  try {
    for (let i = 0; ; i++) {
      assert.equal(server.exitCode, null, `the server stopped during start-up:\n${out}`);
      try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* not up yet */ }
      assert.ok(i < 150, `the server did not start:\n${out}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/ready`)).status, 200);
    const overview = await fetch(`http://127.0.0.1:${port}/api/admin/overview`, { headers: { 'x-api-key': set.INTERNAL_API_KEY } });
    assert.equal(overview.status, 200); assert.equal((await overview.json()).storage, 'file');
  } finally { server.kill('SIGTERM'); await exited; }
  const doctor = spawnSync(process.execPath, ['src/cli.js', 'doctor'], { cwd: root, env: set, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.match(doctor.stdout, /configuration check/); assert.match(doctor.stdout, /✓ Storage reachable/);
  assert.doesNotMatch(doctor.stdout + doctor.stderr, /\n\s+at .*\(|TypeError|ReferenceError/, 'no crash');
});

// ---- start-up failures are said in one plain line ---------------------------------------------------------

test('storage that cannot be opened is reported in plain words with exit code 1, by the server and the tool alike', { timeout: 60000 }, async () => {
  const noTrace = (text) => assert.doesNotMatch(text, /\n\s+at .*\(|file:\/\/|node:internal/, `a stack trace was printed:\n${text}`);
  const base = { ...process.env, NODE_ENV: 'production', DRY_RUN: 'true', INTERNAL_API_KEY: 'lock-test-admin-key-0123456789', BOLNA_WEBHOOK_TOKEN: 'lock-test-hook-token-0123456789', LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false' };
  delete base.DATABASE_URL; delete base.TEST_DATABASE_URL;

  // The file that holds the last invoice number cannot be read.
  const broken = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-counters-'));
  fs.writeFileSync(path.join(broken, 'counters.json'), '{"invoice:26-27": 12');
  for (const args of [['src/server.js'], ['src/cli.js', 'clients'], ['src/cli.js', 'doctor']]) {
    const r = spawnSync(process.execPath, args, { cwd: root, env: { ...base, DATA_DIR: broken, PORT: String(await freePort()) }, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 1, `${args.join(' ')} -> ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /counters file .* cannot be read/); assert.match(r.stderr, /backup/); noTrace(r.stderr);
    assert.doesNotMatch(r.stdout, /TCC Voice Agent v\S+ on :/, 'no server was announced');
  }
  assert.equal(fs.readFileSync(path.join(broken, 'counters.json'), 'utf8'), '{"invoice:26-27": 12', 'the file is left for a person to put right');
  fs.rmSync(broken, { recursive: true, force: true });

  // The data folder is already held by a running copy.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-held-'));
  const port = await freePort();
  const first = spawn(process.execPath, ['src/server.js'], { cwd: root, env: { ...base, DATA_DIR: dir, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; first.stdout.on('data', (d) => { out += d; }); first.stderr.on('data', (d) => { out += d; });
  const exited = new Promise((r) => first.once('exit', r));
  try {
    for (let i = 0; ; i++) {
      assert.equal(first.exitCode, null, `the first server stopped:\n${out}`);
      try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* not up yet */ }
      assert.ok(i < 150, `the first server did not start:\n${out}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const second = spawnSync(process.execPath, ['src/server.js'], { cwd: root, env: { ...base, DATA_DIR: dir, PORT: String(await freePort()) }, encoding: 'utf8', timeout: 30000 });
    assert.equal(second.status, 1, second.stdout + second.stderr);
    assert.match(second.stderr, /Could not start TCC Voice Agent: The data folder .* is in use by another running copy/); assert.match(second.stderr, /Stop that one first/); noTrace(second.stderr);
    assert.equal((await fetch(`http://127.0.0.1:${port}/ready`)).status, 200, 'the copy that holds the folder carries on');
  } finally { first.kill('SIGTERM'); await exited; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the readiness check answers 503 when storage cannot be reached', async () => {
  const real = db.ping;
  db.ping = async () => { throw Object.assign(new Error('The data folder is no longer held by this process'), { code: 'STORE_LOCK_LOST' }); };
  try {
    const r = await env.get('/ready');
    assert.equal(r.status, 503); assert.deepEqual(r.json, { ok: false, storage: 'unavailable' });
    assert.equal((await env.get('/health')).status, 200, 'the liveness check does not need storage');
  } finally { db.ping = real; }
  assert.equal((await env.get('/ready')).status, 200);
});

// ---- the campaign dialer and what placeCall tells it --------------------------------------------------------

test('campaign: a contact whose script blanks are empty is set aside without using an attempt', async () => {
  const c = await mk();
  const camp = await campaigns.createCampaign({ clientId: c.id, name: 'Blanks', agentKey: 'appointment', contacts: [{ to: '9820610001' }, { to: '9820610002' }], defaultVars: APPT, ratePerMin: 60, startAt: T0, start: true });
  const [first] = await rowsOf(camp.id);
  await db.patch('campaign_contacts', first.id, { vars: { customer_name: 'Asha', expert: 'Dr Rao' } }); // as a list saved before blanks were checked on upload
  const summary = await campaigns.tick({ placeCall, now: at(0), tickSeconds: 30 });
  const [blank, fine] = await rowsOf(camp.id);
  assert.deepEqual([blank.status, blank.lastCode, blank.attempts, blank.callId ?? null, blank.nextAt], ['blocked', 'MISSING_VARIABLES', 0, null, null]);
  assert.deepEqual([fine.status, fine.attempts], ['calling', 1], 'the next contact is still rung');
  assert.equal(summary.blocked, 1); assert.equal(summary.dialed, 1);
  assert.equal(await compliance.callsToday(c.id, blank.to, at(0)), 0, 'nothing was dialled, so nothing counts towards the daily limit');
  assert.equal((await campaigns.tick({ placeCall, now: at(300), tickSeconds: 30 })).dialed, 0, 'and it is not tried again');

  // An upload is checked against the same list of blanks the call is: the script's own.
  await assert.rejects(() => campaigns.createCampaign({ clientId: c.id, name: 'No details', agentKey: 'appointment', contacts: [{ to: '9820610003', vars: { customer_name: 'Om' } }] }),
    (e) => e instanceof ValidationError && /every row needs them: expert, date, time\. In plain words: who the appointment is with, the date, the time\./.test(e.message));
  const part = await campaigns.createCampaign({ clientId: c.id, name: 'Some details', agentKey: 'appointment', contacts: [{ to: '9820610004', vars: APPT }, { to: '9820610005', vars: { expert: 'Dr Rao', date: 'kal' } }] });
  assert.deepEqual(part.requiredColumns, ARCHETYPES.appointment.required);
  assert.deepEqual(part.skipped, [{ row: 2, reason: 'missing time (the time)' }]);
  await campaigns.setCampaignStatus(part.id, 'cancel'); await campaigns.setCampaignStatus(camp.id, 'cancel').catch(() => {});
});

test('campaign, live engine: an unconfirmed dial counts and waits for tomorrow; an instant failure counts and gets the usual retry', async () => {
  let answer = () => [500, { message: 'upstream error' }];
  const m = await mockEngine((body, hits) => answer(body, hits));
  const c = await mk(); // signed up while calls were simulated: its assistants exist only as simulations
  try {
    await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'live-key', BOLNA_BASE_URL: m.url }, async () => {
      await liveAgent(c.id, 'appointment');
      const numbers = ['9820620001', '9820620002', '9820620003', '9820620004', '9820620005'];
      const camp = await campaigns.createCampaign({ clientId: c.id, name: 'Engine in doubt', agentKey: 'appointment', contacts: numbers.map((to) => ({ to })), defaultVars: APPT, ratePerMin: 60, maxAttempts: 2, retryMinutes: 120, startAt: T0, start: true });

      // Three dials in a row with no clear answer: the pass stops asking, and nobody else is rung on a guess.
      const s1 = await campaigns.tick({ placeCall, now: at(0), tickSeconds: 30 });
      let rows = await rowsOf(camp.id);
      assert.equal(m.hits.length, 3, 'the engine was asked three times, each once');
      assert.deepEqual(rows.map((r) => [r.status, r.attempts, r.lastCode ?? null]), [['retry', 1, 'DIAL_UNCONFIRMED'], ['retry', 1, 'DIAL_UNCONFIRMED'], ['retry', 1, 'DIAL_UNCONFIRMED'], ['queued', 0, null], ['queued', 0, null]]);
      assert.deepEqual([s1.dialed, s1.unconfirmed, s1.retried], [0, 3, 3]);
      for (const r of rows.slice(0, 3)) {
        assert.equal(r.nextAt, '2026-07-15T18:30:00.000Z', 'not before midnight in India, although the usual retry is two hours');
        const rec = await db.get('calls', callDocId('bolna', r.callId));
        assert.deepEqual([rec.status, rec.failureReason, rec.contactId, rec.campaignId], ['unknown', 'dial_unconfirmed', r.id, camp.id], 'the contact points at the record of the attempt');
        assert.equal(await compliance.callsToday(c.id, r.to, at(0)), 1);
      }
      assert.equal((await db.get('campaigns', camp.id)).status, 'running', 'this is about single calls, not the account');

      // The engine answers again. Later the same day only the two who were never tried are rung.
      let n = 0; answer = () => [200, { execution_id: `ex-ok-${++n}`, status: 'queued' }];
      m.hits.length = 0;
      const s2 = await campaigns.tick({ placeCall, now: at(180), tickSeconds: 30 });
      assert.equal(s2.dialed, 2); assert.equal(m.hits.length, 2);
      rows = await rowsOf(camp.id);
      assert.deepEqual(rows.map((r) => r.status), ['retry', 'retry', 'retry', 'calling', 'calling']);

      // The next day the three are due again. This time the engine reports "busy" for each call before it has
      // answered the dial request itself.
      let fast = 0;
      answer = async (body) => {
        const id = `ex-fast-${++fast}`;
        await processCallEvent(failedEvent(c.id, 'appointment', id, body.recipient_phone_number), { now: at(24 * 60) });
        return [200, { execution_id: id, status: 'queued' }];
      };
      m.hits.length = 0;
      const s3 = await campaigns.tick({ placeCall, now: at(24 * 60), tickSeconds: 30 });
      rows = await rowsOf(camp.id);
      assert.equal(m.hits.length, 3, 'three calls that fail at once are three calls, not a voice service that is down');
      assert.deepEqual(rows.slice(0, 3).map((r) => [r.status, r.attempts, r.lastCode, r.callId]), [['failed', 2, 'busy', 'ex-fast-1'], ['failed', 2, 'busy', 'ex-fast-2'], ['failed', 2, 'busy', 'ex-fast-3']], 'the second and last attempt is used up by a call that did not connect');
      assert.equal(s3.dialed, 3);
      const rec = await db.get('calls', callDocId('bolna', 'ex-fast-1'));
      assert.deepEqual([rec.status, rec.failureReason, rec.contactId, rec.attempt, rec.to], ['failed', 'busy', rows[0].id, 2, rows[0].to], 'the failure report is kept and the dial details are added to it');
      await campaigns.setCampaignStatus(camp.id, 'cancel');

      // With attempts left, the same instant failure is retried after the campaign's own interval.
      const again = await campaigns.createCampaign({ clientId: c.id, name: 'Busy once', agentKey: 'appointment', contacts: [{ to: '9820620009' }], defaultVars: APPT, ratePerMin: 60, maxAttempts: 3, retryMinutes: 45, startAt: T0, start: true });
      answer = async (body) => { await processCallEvent(failedEvent(c.id, 'appointment', 'ex-once', body.recipient_phone_number), { now: at(0) }); return [200, { execution_id: 'ex-once', status: 'queued' }]; };
      await campaigns.tick({ placeCall, now: at(0), tickSeconds: 30 });
      const [busy] = await rowsOf(again.id);
      assert.deepEqual([busy.status, busy.attempts, busy.lastCode, busy.nextAt], ['retry', 1, 'busy', at(45).toISOString()]);
      await campaigns.setCampaignStatus(again.id, 'cancel');

      // An assistant that exists only as a simulation: the campaign is paused with the reason, nobody is marked as tried.
      const paused = await campaigns.createCampaign({ clientId: c.id, name: 'Not set up', agentKey: 'feedback', contacts: [{ to: '9820620011' }, { to: '9820620012' }], ratePerMin: 60, startAt: T0, start: true });
      alerts.length = 0; m.hits.length = 0;
      const s4 = await campaigns.tick({ placeCall, now: at(0), tickSeconds: 30 });
      const p = await db.get('campaigns', paused.id);
      assert.deepEqual([p.status, p.pauseCode], ['paused', 'AGENT_NOT_LIVE']);
      assert.match(p.pauseReason, /has not been set up on the live calling service yet, so no call was placed\. Finish its set-up, then try again\.$/);
      assert.deepEqual((await rowsOf(paused.id)).map((r) => [r.status, r.attempts]), [['queued', 0], ['queued', 0]]);
      assert.equal(s4.paused, 1); assert.equal(m.hits.length, 0);
      assert.ok(alerts.some((a) => /has been paused/.test(a.message) && a.meta.campaignId === paused.id), 'the team is told');
      await campaigns.setCampaignStatus(paused.id, 'cancel');
    });
  } finally { await m.close(); }
});

test('a real assistant is not refused because of a stale "simulated" flag on its record', async () => {
  const m = await mockEngine(() => [200, { execution_id: 'ex-flag', status: 'queued' }]);
  const c = await mk();
  try {
    await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'live-key', BOLNA_BASE_URL: m.url }, async () => {
      await db.put('agents', `${c.id}:feedback`, { clientId: c.id, key: 'feedback', engine: 'bolna', engineAgentId: 'ag_real_1', dryRun: true, name: 'feedback', category: 'service', version: 'test', at: new Date().toISOString() });
      const ok = await placeCall({ client: await getClient(c.id), agentKey: 'feedback', to: '9820630001', vars: { customer_name: 'Asha' }, now: T0 });
      assert.deepEqual([ok.ok, ok.callId], [true, 'ex-flag']); assert.equal(m.hits[0].body.agent_id, 'ag_real_1');
      await db.put('agents', `${c.id}:feedback`, { clientId: c.id, key: 'feedback', engine: 'bolna', engineAgentId: 'dry-feedback-1', dryRun: false, name: 'feedback', category: 'service', version: 'test', at: new Date().toISOString() });
      const no = await placeCall({ client: await getClient(c.id), agentKey: 'feedback', to: '9820630002', vars: { customer_name: 'Asha' }, now: T0 });
      assert.deepEqual([no.ok, no.status, no.code, no.scope], [false, 409, 'AGENT_NOT_LIVE', 'account'], 'a made-up id is never sent to the engine, whatever the flag says');
      assert.equal(m.hits.length, 1);
    });
  } finally { await m.close(); }
});

// ---- opt-out on a call, privacy, statistics ------------------------------------------------------------------

test('an opt-out heard on a call is written to the activity log, once, with the number masked', async () => {
  const c = await mk();
  const n = '+919820640001';
  const body = bolnaEvent({ id: 'seam-optout-1', telephony_data: { call_type: 'outbound', to_number: n }, transcript: 'assistant: Namaste\nuser: mujhe dobara call mat karna, do not call me again' });
  assert.ok((await hook(c.id, 'feedback', body)).json.optOut);
  assert.ok((await hook(c.id, 'feedback', body)).json.duplicate, 'the engine repeats its report');
  assert.ok(await compliance.isSuppressed(c.id, n));
  const rows = (await db.list('audit', { where: { action: 'suppression.add' }, limit: 5000 })).filter((a) => a.target.startsWith(`${c.id}:`));
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].actor, rows[0].target, rows[0].detail.reason, rows[0].detail.callId], ['call', `${c.id}:+91982****`, 'opt_out_on_call', 'seam-optout-1']);
  assert.doesNotMatch(JSON.stringify(rows[0]), /9820640001/, 'the full number is not kept in the log');
  const listed = await env.get('/api/admin/audit?action=suppression.add&limit=500', ADMIN);
  assert.ok(listed.json.audit.length >= 1 && listed.json.audit.every((a) => a.action === 'suppression.add'), 'the log can be narrowed to one kind of entry');
});

test('privacy: the daily dial count is exported and erased; the mark that consent was taken back is kept', async () => {
  const c = await mk();
  const client = await getClient(c.id);
  const n = '+919820650001';
  await compliance.logConsent({ clientId: c.id, number: n, purpose: 'reactivation', source: 'form', ref: 'optin-1' });
  assert.ok((await placeCall({ client, agentKey: 'feedback', to: n, vars: { customer_name: 'Asha' } })).ok);
  await compliance.addSuppression(c.id, n, 'manual');

  const held = (await env.post('/api/v1/privacy/export', { number: n }, c.h)).json.data;
  assert.equal(held.dialSlots.length, 1); assert.deepEqual([held.dialSlots[0].to, held.dialSlots[0].n], [n, 1]);
  assert.equal(held.consent.length, 1); assert.equal(held.consent[0].ref, 'optin-1');
  assert.deepEqual(held.withdrawals.map((w) => w.purpose), ['withdrawal']);

  const gone = (await env.post('/api/v1/privacy/erase', { number: n }, c.h)).json;
  assert.deepEqual([gone.erased.calls, gone.erased.consent, gone.erased.dialSlots], [1, 1, 1]);
  assert.deepEqual([gone.suppressionKept, gone.withdrawalKept], [true, true]);
  assert.equal(await db.count('dial_slots', { clientId: c.id, to: n }), 0);
  const after = await exportSubject(c.id, n);
  assert.deepEqual([after.calls.length, after.consent.length, after.dialSlots.length, after.withdrawals.length, after.suppression.length], [0, 0, 0, 1, 1]);

  // The block is lifted later. A sales call with nothing but a consent reference is still refused: the person took consent back.
  await compliance.removeSuppression(c.id, n);
  const sales = await placeCall({ client, agentKey: 'reactivation', to: n, vars: { customer_name: 'Asha', service: 'cleaning' }, consentRef: 'optin-1' });
  assert.deepEqual([sales.blocked, sales.code], [true, 'NO_CONSENT']);

  // Neither request is ever run for "no number" or "no account": that would match every call whose caller is unknown.
  await db.put('calls', 'bolna:seam-nocaller', { clientId: c.id, engine: 'bolna', callId: 'seam-nocaller', customer: '', to: null, direction: 'inbound', status: 'completed', purged: false, at: new Date().toISOString() });
  for (const bad of ['', 'abc', '12345', null, undefined]) {
    await assert.rejects(() => eraseSubject(c.id, bad), ValidationError);
    await assert.rejects(() => exportSubject(c.id, bad), ValidationError);
  }
  await assert.rejects(() => eraseSubject(undefined, n), ValidationError);
  assert.ok(await db.get('calls', 'bolna:seam-nocaller'));
});

test('statistics and lists know a dial that could not be confirmed', async () => {
  const c = await mk();
  const now = new Date();
  const month = compliance.ist(now).month;
  await db.put('calls', 'bolna:unconfirmed_seam1', { clientId: c.id, agentKey: 'feedback', engine: 'bolna', callId: 'unconfirmed_seam1', to: '+919820660001', customer: '+919820660001', direction: 'outbound', source: 'api', status: 'unknown', failureReason: 'dial_unconfirmed', slot: 1, day: compliance.ist(now).day, month, purged: false, at: now.toISOString() });
  await hook(c.id, 'feedback', bolnaEvent({ id: 'seam-stat-1', telephony_data: { call_type: 'outbound', to_number: '+919820660002' } }));
  const s = await clientStats(c.id, month);
  assert.deepEqual([s.calls, s.completed, s.failed, s.unconfirmed], [2, 1, 0, 1]);
  assert.equal(s.connectRate, 50, 'it counts as a call that did not connect');
  const api = (await env.get('/api/v1/stats', c.h)).json;
  assert.equal(api.unconfirmed, 1);
  const list = (await env.get('/api/v1/calls?status=unknown', c.h)).json.calls;
  assert.deepEqual(list.map((x) => [x.callId, x.status, x.failureReason]), [['unconfirmed_seam1', 'unknown', 'dial_unconfirmed']]);
  const one = await env.get('/api/v1/calls/bolna/unconfirmed_seam1', c.h);
  assert.equal(one.status, 200); assert.equal(one.json.call.status, 'unknown');
  const overview = (await env.get('/api/admin/overview', ADMIN)).json;
  assert.ok(overview.totals.unconfirmed >= 1);
  assert.equal((await env.get('/api/admin/calls?status=unknown&clientId=' + c.id, ADMIN)).json.calls.length, 1);
});

// ---- what the console and the portal are told ---------------------------------------------------------------

test('client records: a phone number that is not one is refused, and the invoice stamps cannot be edited', async () => {
  for (const [field, value] of [['phone', '18001234567'], ['phone', 'call the office'], ['fromNumber', '12345'], ['fromNumber', '+91 0141']]) {
    const r = await env.post('/api/admin/clients', { name: `Bad Number ${field} ${made++}`, vertical: 'clinic', tier: 'growth', [field]: value }, ADMIN);
    assert.equal(r.status, 400, r.text); assert.equal(r.json.ok, false);
    assert.match(r.json.error, new RegExp(`^${field} \\(.*is not a phone number we can use\\. Enter a 10-digit`)); assert.ok(r.json.error.includes(value));
  }
  const made1 = await env.post('/api/admin/clients', { name: 'Good Numbers Clinic', vertical: 'clinic', tier: 'growth', status: 'trial', phone: '098290 12345', fromNumber: '+91 141 400 0000' }, ADMIN);
  assert.equal(made1.status, 201, made1.text);
  const id = made1.json.client.id;
  const stored = await db.get('clients', id);
  assert.deepEqual([stored.phone, stored.fromNumber], ['+919829012345', '+911414000000']);
  assert.ok(Object.hasOwn(stored, 'activatedAt') && stored.activatedAt === null, 'a client that starts on trial is on record as never having paid');
  assert.ok(stored.createdAt); assert.equal(stored.churnedAt ?? null, null);

  const bad = await env.patch(`/api/admin/clients/${id}`, { phone: 'not a number' }, ADMIN);
  assert.equal(bad.status, 400); assert.equal((await db.get('clients', id)).phone, '+919829012345', 'the number on file is kept');
  assert.equal((await env.patch(`/api/admin/clients/${id}`, { phone: '' }, ADMIN)).status, 200, 'a number can still be removed on purpose');
  assert.ok(!(await db.get('clients', id)).phone);
  // A number that an older version left on file does not stop an unrelated edit.
  await db.patch('clients', id, { phone: '18001234567' });
  assert.equal((await env.patch(`/api/admin/clients/${id}`, { contact: 'Dr Mehta' }, ADMIN)).status, 200);
  assert.equal((await db.get('clients', id)).phone, '18001234567');

  const stamp = await env.patch(`/api/admin/clients/${id}`, { setupInvoicedIn: 'TCC/26-27/9999', setupInvoicedMonth: '2026-01', contact: 'Dr Mehta (owner)' }, ADMIN);
  assert.equal(stamp.status, 200);
  const after = await db.get('clients', id);
  assert.deepEqual([after.setupInvoicedIn ?? null, after.setupInvoicedMonth ?? null, after.contact], [null, null, 'Dr Mehta (owner)'], 'only issuing an invoice writes these');

  // Changing the plan says so at the top of the answer.
  const plan = await env.patch(`/api/admin/clients/${id}`, { tier: 'reception' }, ADMIN);
  assert.equal(plan.status, 200); assert.equal(plan.json.assistants, 'updated'); // the console's save now sends the change to the assistants itself
  assert.ok(typeof plan.json.note === 'string' && plan.json.note.length > 20); assert.equal(plan.json.note, plan.json.client.planChange.note);
  const same = await env.patch(`/api/admin/clients/${id}`, { contact: 'Dr Mehta' }, ADMIN);
  assert.equal(same.json.note, undefined); assert.equal(same.json.assistantsNeedUpdate, undefined);
});

test('the client API: margins and operator notes stay with the reseller, and each assistant lists its required blanks', async () => {
  const c = await mk();
  await hook(c.id, 'feedback', bolnaEvent({ id: 'seam-view-1', total_cost: 3.2, telephony_data: { call_type: 'outbound', to_number: '+919820670001' } }));
  const mine = (await env.get('/api/v1/stats', c.h)).json;
  assert.ok(mine.invoice.total > 0); assert.equal(mine.invoice.economics, undefined); assert.equal(mine.invoice.warnings, undefined);
  const theirs = (await env.get('/api/v1/stats', c.asAdmin)).json;
  assert.ok(theirs.invoice.economics.marginPct > 0); assert.ok(Array.isArray(theirs.invoice.warnings));
  const inv = (await env.get('/api/v1/invoices', c.h)).json;
  assert.ok(inv.current.total > 0); assert.equal(inv.current.economics, undefined); assert.equal(inv.current.warnings, undefined);
  const invAdmin = (await env.get('/api/v1/invoices', c.asAdmin)).json;
  assert.ok(invAdmin.current.economics); assert.ok(Array.isArray(invAdmin.current.warnings));

  const me = (await env.get('/api/v1/me', c.h)).json;
  const agents = (await env.get('/api/v1/agents', c.h)).json.agents;
  for (const list of [me.agents, agents]) {
    const appt = list.find((a) => a.key === 'appointment');
    assert.deepEqual(appt.vars, ['customer_name', 'expert', 'date', 'time']); assert.deepEqual(appt.required, ['expert', 'date', 'time']);
    assert.deepEqual(list.find((a) => a.key === 'feedback').required, []);
  }
  // The same names come back when a call is refused for a blank.
  const refused = await env.post('/api/v1/calls', { agent: 'appointment', to_number: '9820670002', variables: { customer_name: 'Asha', expert: 'Dr Rao' } }, c.h);
  assert.equal(refused.status, 400); assert.deepEqual([refused.json.code, refused.json.scope, refused.json.missing], ['MISSING_VARIABLES', 'contact', ['date', 'time']]);

  // Consent for something that is not a phone number is refused, not answered as recorded.
  for (const number of ['abc', '12345', '+1', 98]) {
    const r = await env.post('/api/v1/consent', { number, ref: 'optin-9' }, c.h);
    assert.equal(r.status, 400, JSON.stringify(number)); assert.match(r.json.error, /full phone number/);
  }
  assert.equal(await db.count('consent', { clientId: c.id }), 0);
  assert.equal((await env.post('/api/v1/consent', { number: '9820670003', ref: 'optin-9' }, c.h)).status, 201);
});

test('the admin lists refuse paging values that are not whole numbers, and the older billing endpoints say ok', async () => {
  for (const p of ['/api/admin/calls', '/api/admin/audit']) {
    for (const q of ['limit=-1', 'limit=2.5', 'limit=abc', 'limit=0', 'offset=-3', 'offset=1.5', 'offset=1e3', 'limit=1&limit=2']) {
      const r = await env.get(`${p}?${q}`, ADMIN);
      assert.equal(r.status, 400, `${p}?${q} -> ${r.status} ${r.text}`); assert.equal(r.json.ok, false); assert.match(r.json.error, new RegExp(`${q.split('=')[0]} must be a whole number`));
    }
    const ok = await env.get(`${p}?limit=2&offset=1`, ADMIN);
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await env.get(`${p}?limit=999999`, ADMIN)).status, 200, 'a limit above the maximum is cut to the maximum');
  }
  const all = await env.get('/billing', ADMIN);
  assert.equal(all.status, 200); assert.equal(all.json.ok, true); assert.ok(Array.isArray(all.json.invoices)); assert.ok('issuedTotal' in all.json && 'draftTotal' in all.json);
  const one = await env.get('/billing/demo-dental', ADMIN);
  assert.equal(one.status, 200); assert.equal(one.json.ok, true); assert.equal(one.json.clientId, 'demo-dental');
  const none = await env.get('/billing/no-such-client', ADMIN);
  assert.equal(none.status, 404); assert.equal(none.json.ok, false); assert.ok(none.json.error);
});

// ---- the website ---------------------------------------------------------------------------------------------

test('website demo calls: two requests at the same moment cannot both slip under a limit', async () => {
  const lead = (phone) => env.post('/api/public/lead', { name: 'Asha', phone, consent: true, callMe: true });
  const demoCalls = () => db.count('calls', { clientId: 'tcc', source: 'website' });
  // One demo call a day: two visitors press the button together.
  await withEnv({ SITE_DEMO_CALLS: 'true', SITE_DEMO_DAILY_CAP: '1' }, async () => {
    resetRateLimits();
    const both = await Promise.all([lead('9820680001'), lead('9820680002')]);
    assert.deepEqual(both.map((r) => r.status), [201, 201]);
    assert.deepEqual(both.map((r) => r.json.calling).sort(), [false, true], 'exactly one is rung');
    assert.match(both.find((r) => !r.json.calling).json.message, /demo limit reached/);
    assert.equal(await demoCalls(), 1);
  });
  // One demo call a day for each number: one visitor presses twice.
  await withEnv({ SITE_DEMO_CALLS: 'true', SITE_DEMO_DAILY_CAP: '25' }, async () => {
    resetRateLimits();
    const twice = await Promise.all([lead('9820680003'), lead('9820680003')]);
    assert.deepEqual(twice.map((r) => r.json.calling).sort(), [false, true]);
    assert.equal(await db.count('calls', { clientId: 'tcc', to: '+919820680003' }), 1);
    // A call that certainly did not start gives its place back: a number on the do-not-call list uses none.
    resetRateLimits();
    const before = await db.count('demo_slots', { kind: 'day' });
    await compliance.addSuppression('tcc', '+919820680004', 'manual');
    const blocked = await lead('9820680004');
    assert.equal(blocked.json.calling, false); assert.equal(await db.count('demo_slots', { kind: 'day' }), before);
    assert.ok((await db.list('demo_slots')).every((s) => !JSON.stringify(s).includes('98206800')), 'no phone number is kept with the places');
  });
  // A blank limit means the built-in one, not "no demo calls at all" and not "no enquiries at all".
  await withEnv({ SITE_DEMO_CALLS: 'true', SITE_DEMO_DAILY_CAP: ' ', SITE_LEADS_DAILY_CAP: '  ' }, async () => {
    resetRateLimits();
    const r = await lead('9820680005');
    assert.equal(r.status, 201, r.text); assert.equal(r.json.calling, true);
  });
  resetRateLimits();
});

test('a signed invoice link for a month with nothing to bill answers 404 in plain words', async () => {
  const c = await mk();
  const link = await billing.linkSigner();
  const month = billing.monthKey();
  const fine = await env.get(link.url(c.id, month));
  assert.equal(fine.status, 200); assert.match(fine.text, /TAX INVOICE|DRAFT|Invoice/i);
  const early = await env.get(link.url(c.id, '2020-01'));
  assert.equal(early.status, 404); assert.match(early.text, /^There is no invoice for January 2020\. If you were expecting one, please contact /);
  assert.doesNotMatch(early.text, /<html|TAX INVOICE/i);
  assert.equal((await env.get(`/invoice/${c.id}/2020-01?t=forged`)).text, 'Not found', 'a forged link still reveals nothing');
});

// ---- billing --------------------------------------------------------------------------------------------------

test('an invoice whose number could not be taken can be issued again at once', async () => {
  const c = await mk();
  await db.patch('clients', c.id, { createdAt: '2026-01-05T05:00:00.000Z', activatedAt: '2026-01-05T05:00:00.000Z' });
  const now = new Date('2026-04-01T04:00:00Z');
  const real = db.counter;
  db.counter = () => { throw new Error('storage is briefly unavailable'); };
  let failed;
  try { failed = await billing.finalizeAll('2026-03', { actor: 'test', now }); } finally { db.counter = real; }
  const mine = failed.find((i) => i.clientId === c.id);
  assert.equal(mine.number, undefined); assert.match(mine.error, /could not be issued this time/);
  assert.equal(await billing.getInvoice(c.id, '2026-03'), null, 'nothing half-issued is left in the register');
  const started = Date.now();
  const again = await billing.finalizeInvoice(c.id, '2026-03', { actor: 'test', now });
  assert.match(again.number, /^TCC\/26-27\/\d{4}$/, 'not "another run is issuing it right now"'); assert.equal(again.pending, undefined);
  assert.ok(Date.now() - started < 2500, 'and without waiting for a claim that nobody is working on');
});

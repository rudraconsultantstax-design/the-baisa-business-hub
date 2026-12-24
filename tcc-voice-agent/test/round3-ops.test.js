// Round 3, storage and the HTTP edge: the invoice counters file against the records, a server that has lost its
// data folder, wrong keys beside valid ones at one address, and requests that cannot be read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boot, db, ADMIN } from './helpers.js';
import { createFileDb } from '../src/db/file.js';
import { pgSsl } from '../src/db/postgres.js';
import { initDb, onStoreLost, tmpDir } from '../src/db/index.js';
import { errorHandler, resetRateLimits } from '../src/middleware.js';
import * as billing from '../src/services/billing.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const onPostgres = !!process.env.TEST_DATABASE_URL;
const fileOnly = onPostgres ? { skip: 'this is about the file store' } : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = await boot();
test.after(async () => { onStoreLost(null); await env.close(); });

const withEnv = async (vars, fn) => { const old = {}; for (const k in vars) { old[k] = process.env[k]; process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k in old) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } } };
const mk = async (name) => { const r = await env.post('/api/admin/clients', { name, vertical: 'clinic', status: 'active' }, ADMIN); assert.equal(r.status, 201, r.text); return { id: r.json.client.id, h: { 'x-api-key': r.json.apiKey } }; };
const tally = (codes) => codes.reduce((t, c) => ({ ...t, [c]: (t[c] || 0) + 1 }), {});

// A file store of its own, with everything it logs kept; closed and removed when the file is done.
const opened = [];
test.after(async () => { for (const undo of opened.splice(0).reverse()) await undo().catch(() => {}); });
const collect = () => { const seen = []; const at = (level) => (scope, msg, meta) => seen.push({ level, scope, msg, ...meta }); return { seen, log: { info: at('info'), warn: at('warn'), error: at('error') } }; };
function store(dir, opts = {}) {
  const { seen, log } = collect();
  const s = createFileDb({ dir, log, ...opts });
  opened.push(async () => { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { s, seen, errors: () => seen.filter((l) => l.level === 'error') };
}
// A folder as a few months of invoicing leave it: three numbered invoices, a draft, and a month that is only claimed.
async function invoiced(dir = tmpDir()) {
  const { s } = store(dir);
  await s.put('clients', 'a', { name: 'A' });
  for (const [i, id] of ['a:2026-10', 'b:2026-10', 'a:2026-11'].entries()) {
    const n = await s.counter('invoice:26-27');
    assert.equal(n, i + 1);
    await s.put('invoices', id, { clientId: id.split(':')[0], month: id.split(':')[1], status: 'issued', number: `TCC/26-27/${String(n).padStart(4, '0')}` });
  }
  await s.put('invoices', 'c:2026-11', { clientId: 'c', month: '2026-11', status: 'draft', number: null });
  await s.put('invoices', 'd:2026-11', { clientId: 'd', month: '2026-11', claim: 'x1' });
  await s.close();
  return { dir, file: path.join(dir, 'counters.json') };
}

// ---- the counters file against the records ------------------------------------------------------------------

test('db[file]: a counters file that is missing beside numbered invoices is said loudly, and no number is given out until it is back', async () => {
  const { dir, file } = await invoiced();
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'invoice:26-27': 3 });
  fs.rmSync(file); // a tidy-up by hand, or a restore that left the file out

  const { s, seen, errors } = store(dir);
  assert.equal(errors().length, 1, 'said once, as the store opens');
  const said = errors()[0].msg;
  assert.ok(said.includes(file) && /is missing/.test(said) && /3 numbered invoices/.test(said), said);
  assert.ok(said.includes('TCC/26-27/0003') && said.includes('{"invoice:26-27":3}'), 'it shows what the records say, for the person who puts it right');
  assert.match(said, /backup/); assert.match(said, /no restart is needed/);
  assert.deepEqual((await s.problems()).map((p) => p.code), ['COUNTERS_MISSING']);

  for (const name of ['invoice:26-27', 'invoice:27-28', 'anything']) {
    await assert.rejects(() => s.counter(name), (e) => e.code === 'COUNTERS_MISSING' && e.message === said, `"${name}" must not be counted from 1`);
  }
  assert.ok(!fs.existsSync(file), 'the app never makes the file up by itself');
  await s.put('calls', 'c1', { at: '2026-12-01T10:00:00.000Z' });
  assert.equal(await s.count('invoices'), 5, 'everything else keeps working');
  assert.equal(await s.ping(), true);

  // The owner creates the file by hand and gets it not quite right at first: told how it has to look, and it is left alone.
  fs.writeFileSync(file, "{'invoice:26-27': 3}");
  await assert.rejects(() => s.counter('invoice:26-27'), (e) => e.code === 'COUNTERS_UNREADABLE' && e.message.includes(file) && /cannot be read as it is now/.test(e.message) && e.message.includes('{"invoice:26-27":3}') && /no restart is needed/.test(e.message) && !/the app stops here/.test(e.message));
  assert.equal(fs.readFileSync(file, 'utf8'), "{'invoice:26-27': 3}");
  // Then right, in Windows Notepad (which puts a byte-order mark in front). No restart.
  fs.writeFileSync(file, '\ufeff{"invoice:26-27": 3}\r\n');
  assert.equal(await s.counter('invoice:26-27'), 4, 'carries on after the last number really used');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'invoice:26-27': 4 });
  assert.deepEqual(await s.problems(), []);
  assert.equal(seen.filter((l) => l.level === 'info' && /in order again/.test(l.msg)).length, 1);
  assert.equal(await s.counter('invoice:27-28'), 1, 'a series nobody has used starts at 1');
  await s.close();

  const again = store(dir);
  assert.deepEqual(again.seen, [], 'a folder that is in order opens without a word');
  assert.equal(await again.s.counter('invoice:26-27'), 5);
});

test('db[file]: a counters file that is behind the invoices (an older copy put back) gives out no number for that series', async () => {
  const { dir, file } = await invoiced();
  fs.writeFileSync(file, '{"invoice:26-27":1,"invoice:25-26":7}'); // last month's backup of this one file

  const { s, errors } = store(dir);
  assert.equal(errors().length, 1);
  const said = errors()[0].msg;
  assert.ok(said.includes(file) && /is behind the invoices/.test(said) && said.includes('TCC/26-27/0003'), said);
  assert.match(said, /set "invoice:26-27" to 3/);
  await assert.rejects(() => s.counter('invoice:26-27'), (e) => e.code === 'COUNTERS_BEHIND' && e.counter === 'invoice:26-27' && e.message === said);
  assert.deepEqual((await s.problems()).map((p) => p.code), ['COUNTERS_BEHIND']);
  assert.equal(await s.counter('invoice:25-26'), 8, 'a series the file is right about is not held up');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'invoice:26-27': 1, 'invoice:25-26': 8 }, 'and the series in question is left for a person');

  // Corrected by hand while the app runs; the number the app gave out meanwhile is kept even though the edit is older.
  fs.writeFileSync(file, '{"invoice:26-27":3,"invoice:25-26":7}');
  assert.equal(await s.counter('invoice:26-27'), 4);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'invoice:26-27': 4, 'invoice:25-26': 8 }, 'a number never goes back');
  assert.deepEqual(await s.problems(), []);
  await s.close();

  // A file that is ahead of the records is fine: a number was taken and its invoice never saved.
  fs.writeFileSync(file, '{"invoice:26-27":9}');
  const ahead = store(dir);
  assert.deepEqual(ahead.seen, []);
  assert.equal(await ahead.s.counter('invoice:26-27'), 10);
});

test('db[file]: a new folder, and one that has data but never issued an invoice, start counting without any fuss', async () => {
  const fresh = store(tmpDir());
  assert.equal(await fresh.s.counter('invoice:26-27'), 1);
  assert.deepEqual(await fresh.s.problems(), []);
  assert.deepEqual(fresh.seen, []);

  // What a file store written by an earlier version looks like on the day of its first invoice: clients, calls,
  // a draft and a claimed month, and no counters file, because that file only appears with the first number.
  const dir = tmpDir();
  const before = store(dir);
  await before.s.put('clients', 'a', { name: 'A' }); await before.s.put('calls', 'c1', { at: '2026-11-02T10:00:00.000Z' });
  await before.s.put('invoices', 'a:2026-11', { clientId: 'a', month: '2026-11', status: 'draft', number: null });
  await before.s.put('invoices', 'b:2026-11', { clientId: 'b', month: '2026-11', claim: 'x1' });
  await before.s.put('invoices', 'c:2026-11', { clientId: 'c', month: '2026-11', number: '   ' });
  await before.s.close();
  assert.ok(!fs.existsSync(path.join(dir, 'counters.json')));
  const first = store(dir);
  assert.deepEqual(first.seen, [], 'nothing to shout about');
  assert.equal(await first.s.counter('invoice:26-27'), 1, 'the first invoice ever can be issued');
});

test('db[file]: a counters file saved by Windows Notepad (byte-order mark, or two bytes a letter) is read', async () => {
  for (const bytes of [Buffer.from('\ufeff{"invoice:26-27": 41}\r\n', 'utf8'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('{"invoice:26-27": 41}\r\n', 'utf16le')])]) {
    const dir = tmpDir(), file = path.join(dir, 'counters.json');
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, bytes);
    const { s, seen } = store(dir);
    assert.equal(await s.counter('invoice:26-27'), 42);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"invoice:26-27":42}', 'written back as plain text');
    assert.deepEqual(seen, []);
  }
  // A mark in front of something that is not the list is still refused, and left as it is.
  const dir = tmpDir(), file = path.join(dir, 'counters.json');
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, '\ufeff{"invoice:26-27": 41');
  opened.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => createFileDb({ dir }), (e) => e.code === 'COUNTERS_UNREADABLE');
  assert.equal(fs.readFileSync(file, 'utf8'), '\ufeff{"invoice:26-27": 41');
});

test('both stores answer "nothing to put right" when they are in order', async () => {
  assert.deepEqual(await db.problems(), []);
});

test('issuing invoices after the counters file went missing repeats no number, and the reseller is told what to do', fileOnly, async () => {
  const month = billing.monthKey(), file = path.join(env.storage.dir, 'counters.json');
  const issue = (client_id) => env.post('/api/admin/invoices/finalize', { month, force: true, ...(client_id ? { client_id } : {}) }, ADMIN);
  const first = await issue('demo-dental');
  assert.equal(first.status, 200, first.text);
  const number = first.json.invoices[0].number;
  assert.match(number, /\/\d\d-\d\d\/0001$/);
  const series = `invoice:${/\/(\d\d-\d\d)\//.exec(number)[1]}`;
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { [series]: 1 });

  // The server is stopped, the file goes missing, the server starts again.
  await db.close(); fs.rmSync(file);
  await initDb({ kind: 'file', dir: env.storage.dir });
  assert.deepEqual((await db.problems()).map((p) => p.code), ['COUNTERS_MISSING']);
  const numbers = async () => (await db.list('invoices', { limit: 1000 })).map((i) => i.number).filter(Boolean).sort();

  const one = await issue('demo-realtors');
  assert.ok(one.status === 503 || (one.status === 200 && one.json.failed === 1), one.text);
  if (one.status === 503) { assert.match(one.json.error, /is missing/); assert.ok(one.json.error.includes(number) && one.json.error.includes(`{"${series}":1}`), one.json.error); }
  const all = await issue();
  assert.ok(all.status === 503 || (all.status === 200 && all.json.issued === 0), all.text);
  assert.deepEqual(await numbers(), [number], 'no second invoice was numbered, let alone with the same number');
  assert.equal(await billing.getInvoice('demo-realtors', month), null);
  assert.ok(!fs.existsSync(file));
  assert.equal((await env.get('/ready')).status, 200, 'the rest of the service is not held up');
  assert.equal((await env.get('/api/admin/clients', ADMIN)).status, 200);

  fs.writeFileSync(file, `{"${series}":1}`); // put right by hand, as the message says
  const next = await issue('demo-realtors');
  assert.equal(next.status, 200, next.text);
  assert.match(next.json.invoices[0].number, /\/0002$/);
  assert.equal(new Set(await numbers()).size, 2);
});

// ---- what a caller is told when storage cannot do its work ----------------------------------------------------

test('a request stopped by storage is answered 503 in plain words: the reseller sees what to do, anyone else is asked to come back', async () => {
  const answer = (err, req) => { const out = { headers: {} }; const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; }, set(k, v) { out.headers[k] = v; return res; } }; errorHandler(err, { originalUrl: '/api/admin/invoices/finalize', ...req }, res, () => {}); return out; };
  for (const code of ['COUNTERS_MISSING', 'COUNTERS_BEHIND', 'COUNTERS_UNREADABLE', 'STORE_LOCK_LOST']) {
    const err = Object.assign(new Error(`The file "/srv/data/counters.json" needs a person (${code}).`), { code });
    assert.deepEqual(answer(err, { actor: 'admin' }), { headers: {}, status: 503, body: { ok: false, error: err.message } });
    for (const req of [{ originalUrl: '/api/v1/calls', actor: 'client:acme' }, { originalUrl: '/api/v1/me' }, { originalUrl: '/webhooks/bolna?token=t' }]) {
      const got = answer(err, req);
      assert.equal(got.status, 503, 'a server-side stop on every path, so a webhook is sent again later');
      assert.equal(got.body.error, 'The server cannot do this right now because its storage needs attention. Please try again in a few minutes.');
      assert.doesNotMatch(JSON.stringify(got.body), /srv|counters\.json/, 'file names on the server are for the reseller only');
    }
  }
  assert.deepEqual(answer(new Error('boom'), { actor: 'admin' }).body, { ok: false, error: 'internal error' }, 'anything else stays an internal error');
});

// ---- wrong keys beside valid ones at one address -------------------------------------------------------------

test('requests turned away for a wrong or missing key never lock out a valid key at the same address', async () => {
  const a = await mk('Round3 Limits A');
  await withEnv({ RATE_LIMIT_PER_MIN: '4' }, async () => {
    // Somebody at this address tries keys on the client API.
    resetRateLimits();
    const wrong = [];
    for (let i = 0; i < 10; i++) wrong.push((await env.get('/api/v1/me', { 'x-api-key': `tcck_${String(i).padStart(32, 'w')}` })).status);
    assert.deepEqual(wrong, [401, 401, 401, 401, 429, 429, 429, 429, 429, 429], 'guessing is capped');
    assert.equal((await env.get('/api/v1/me', a.h)).status, 200, 'a client with a valid key at the same address is served');
    assert.equal((await env.get('/api/v1/me', { ...ADMIN, 'x-client-id': a.id })).status, 200, 'and so is the reseller acting for a client');
    assert.equal((await env.get('/api/v1/me', { 'x-api-key': 'tcck_' + 'z'.repeat(32) })).status, 429, 'the cap on guessing is still in force');
    const own = [];
    for (let i = 0; i < 5; i++) own.push((await env.get('/api/v1/me', a.h)).status);
    assert.deepEqual(own, [200, 200, 200, 429, 429], 'the valid key has its own allowance, no more and no less');

    // Requests without any key on the reseller's API, then the reseller.
    resetRateLimits();
    const none = [];
    for (let i = 0; i < 10; i++) none.push((await env.get('/api/admin/overview')).status);
    assert.deepEqual(none, [401, 401, 401, 401, 429, 429, 429, 429, 429, 429]);
    assert.equal((await env.get('/api/admin/overview', ADMIN)).status, 200, 'the reseller is not locked out of the console');
    assert.equal((await env.get('/api/admin/overview', a.h)).status, 401, 'a client key is still no way into it');
    assert.equal((await env.get('/api/admin/overview', { 'x-api-key': 'guess' })).status, 429);

    // The older endpoints share the rule.
    resetRateLimits();
    for (let i = 0; i < 6; i++) await env.get('/billing', { 'x-api-key': `old-${i}` });
    assert.equal((await env.get('/billing', { 'x-api-key': 'old-x' })).status, 429);
    assert.equal((await env.get('/billing', ADMIN)).status, 200);
    assert.equal((await env.post('/optout', { number: '9829055501', reason: 'asked' }, a.h)).status, 200, 'a do-not-call request with a valid key always gets through');
  });
  resetRateLimits();
});

test('guesses that arrive all at once are capped like guesses made one by one, on every door the reseller key opens', async () => {
  await withEnv({ RATE_LIMIT_PER_MIN: '3' }, async () => {
    resetRateLimits();
    const burst = await Promise.all(Array.from({ length: 20 }, (_, i) => env.get('/api/v1/me', { 'x-api-key': `tcck_${String(i).padStart(32, 'b')}` })));
    assert.deepEqual(tally(burst.map((r) => r.status)), { 401: 3, 429: 17 });
    resetRateLimits();
    const admin = await Promise.all(Array.from({ length: 20 }, (_, i) => env.get('/api/admin/overview', { 'x-api-key': `guess-${i}` })));
    assert.deepEqual(tally(admin.map((r) => r.status)), { 401: 3, 429: 17 });
    resetRateLimits();
    const metrics = [];
    for (let i = 0; i < 5; i++) metrics.push((await env.get('/metrics', { 'x-api-key': `guess-${i}` })).status);
    assert.deepEqual(metrics, [401, 401, 401, 429, 429], 'the metrics page is no place to try keys without limit');
    const scrape = await env.get('/metrics', ADMIN);
    assert.equal(scrape.status, 200); assert.match(scrape.text, /http_requests_total/);
  });
  resetRateLimits();
});

// ---- requests that cannot be read ----------------------------------------------------------------------------

test('a body that cannot be unpacked, and an address that cannot be read, are answered in plain words on every path', async () => {
  const good = JSON.stringify({ number: '9829055502', reason: 'asked' });
  const LIBRARY = /incorrect header|unexpected end|invalid stored|Decompression|decode param|Z_[A-Z]|ERR_|Not Satisfiable|Precondition/i;
  const UNPACK = 'This request says it is compressed, but its content could not be unpacked. Send it again uncompressed, or compress it with gzip.';
  const bodies = {
    'gzip named, plain text sent': [good, 'gzip'],
    'gzip cut short': [zlib.gzipSync(good).subarray(0, 12), 'gzip'],
    'gzip with rubbish after it': [Buffer.concat([zlib.gzipSync(good), Buffer.from('zzzz')]), 'gzip'],
    'deflate named, rubbish sent': ['not-deflate', 'deflate'],
    'brotli named, rubbish sent': ['not-brotli-at-all', 'br'],
  };
  for (const p of ['/api/v1/optout', '/optout', '/api/admin/clients', '/webhooks/bolna?client_id=tcc&agent=receptionist&token=x', '/webhooks/razorpay']) {
    for (const [what, [raw, enc]] of Object.entries(bodies)) {
      const r = await env.call('POST', p, { raw, headers: { 'content-type': 'application/json', 'content-encoding': enc, ...ADMIN } });
      assert.equal(r.status, 400, `${p}, ${what}: ${r.text}`);
      assert.deepEqual(r.json, { ok: false, error: UNPACK }, `${p}, ${what}`);
      assert.doesNotMatch(r.text, LIBRARY);
    }
  }
  const packed = await env.call('POST', '/api/v1/optout', { raw: zlib.gzipSync(good), headers: { 'content-type': 'application/json', 'content-encoding': 'gzip', ...ADMIN } });
  assert.equal(packed.status, 200, 'a body that really is gzip is read as before');
  const other = await env.call('POST', '/api/v1/optout', { raw: good, headers: { 'content-type': 'application/json', 'content-encoding': 'compress', ...ADMIN } });
  assert.deepEqual([other.status, other.json.error], [415, 'This request is compressed in a way the server cannot read. Send it uncompressed, or with gzip.']);

  for (const p of ['/api/admin/clients/%E0%A4%A', '/invoice/%E0%A4%A/2026-07?t=x', '/api/v1/campaigns/%']) {
    const r = await env.get(p, ADMIN);
    assert.equal(r.status, 400, `${p}: ${r.text}`);
    assert.deepEqual(r.json, { ok: false, error: 'This web address could not be read: a "%" in it is not followed by a valid code. Check the link and try again.' });
  }
  const range = await env.call('GET', '/assets/site.js', { headers: { range: 'bytes=99999999-' } });
  assert.deepEqual([range.status, range.json], [416, { ok: false, error: 'The part of this file that was asked for does not exist. Ask for the whole file instead.' }]);
  // The app's own checks still speak for themselves.
  const own = await env.post('/api/v1/optout', { number: 'not a phone number' }, ADMIN);
  assert.equal(own.status, 400); assert.match(own.json.error, /full phone number/);
  assert.deepEqual((await env.call('POST', '/api/v1/optout', { raw: '{"number":', headers: { 'content-type': 'application/json', ...ADMIN } })).json, { ok: false, error: 'invalid json' });
});

// ---- settings that cannot be meant ----------------------------------------------------------------------------

test('a rate limit of 0, a negative one or a fraction means the default, not "turn everybody away"', async () => {
  for (const odd of ['0', '-5', '0.5', 'Infinity']) {
    await withEnv({ RATE_LIMIT_PER_MIN: odd }, async () => {
      resetRateLimits();
      const r = await env.get('/api/admin/overview', ADMIN);
      assert.equal(r.status, 200, `RATE_LIMIT_PER_MIN=${odd} locked the reseller out`);
      assert.equal(r.headers.get('x-ratelimit-limit'), '120');
      assert.equal((await env.get('/api/v1/me', ADMIN)).status, 200);
    });
  }
  await withEnv({ RATE_LIMIT_PER_MIN: '2' }, async () => {
    resetRateLimits();
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await env.get('/api/admin/overview', ADMIN)).status);
    assert.deepEqual(codes, [200, 200, 429], 'a limit that can be meant is kept, however low');
  });
  resetRateLimits();
});

test('DATA_DIR with a space before or after it still means the folder that was named', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-spaced-')), cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-cwd-'));
  try {
    const set = { ...process.env, NODE_ENV: 'production', DRY_RUN: 'true', INTERNAL_API_KEY: 'space-test-admin-key-0123456789', BOLNA_WEBHOOK_TOKEN: 'space-test-hook-token-0123456789', LOG_LEVEL: 'silent', DATA_DIR: `  ${path.join(dir, 'data')}  ` };
    delete set.DATABASE_URL; delete set.TEST_DATABASE_URL;
    const r = spawnSync(process.execPath, [path.join(root, 'src', 'cli.js'), 'client:add', '--name=Spaced Out', '--vertical=clinic'], { cwd, env: set, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(fs.existsSync(path.join(dir, 'data', 'clients.jsonl')), 'the data is in the folder that was named');
    assert.deepEqual(fs.readdirSync(cwd), [], 'and not in a folder with spaces in its name beside the program');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(cwd, { recursive: true, force: true }); }
});

test('a data folder that cannot be used, and a database address that is not one, are said in plain words', async () => {
  const dir = tmpDir(), inTheWay = path.join(dir, 'not-a-folder');
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(inTheWay, 'x');
  opened.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
  for (const where of [inTheWay, path.join(inTheWay, 'data')]) {
    assert.throws(() => createFileDb({ dir: where }), (e) => e.code === 'STORE_UNUSABLE' && e.dir === where && e.message.includes(`"${where}"`) && /something that is not a folder is in the way/.test(e.message) && /DATA_DIR/.test(e.message) && !/EEXIST|ENOTDIR/.test(e.message), where);
  }
  assert.equal(fs.readFileSync(inTheWay, 'utf8'), 'x', 'what was in the way is left alone');

  for (const [url, why] of [['not a database address', /cannot be read as an address/], ['   ', /cannot be read as an address/], ['mysql://owner:s3cret-pw@db.example.in/voice', /starts with "mysql:\/\/"/], ['https://owner:s3cret-pw@example.in/', /starts with "https:\/\/"/]]) {
    assert.throws(() => pgSsl(url, {}), (e) => e.code === 'DATABASE_URL_BAD' && why.test(e.message) && /postgres:\/\/user:password@host:5432\/database/.test(e.message) && !/s3cret|Invalid URL/.test(e.message), url);
  }
  assert.equal(pgSsl('  postgresql://u:p@localhost/x  ', {}).ssl, false, 'both spellings of the scheme are fine, spaces around it too');
  assert.equal(new URL(pgSsl('postgres://u:p@localhost/x', {}).connectionString).hostname, 'localhost');
});

// ---- a disk that refuses to save --------------------------------------------------------------------------------

test('a disk that is full or read-only: saves are refused in plain words, the readiness check says so, and both recover', fileOnly, async () => {
  const a = await mk('Round3 Full Disk');
  const real = { writeSync: fs.writeSync, writeFileSync: fs.writeFileSync, appendFileSync: fs.appendFileSync };
  const fails = (code, text) => () => { throw Object.assign(new Error(`${code}: ${text}, write`), { code, syscall: 'write' }); };
  const optout = (n, h) => env.post('/api/v1/optout', { number: `98290556${n}`, reason: 'asked' }, h);
  assert.equal((await optout('01', a.h)).status, 200);
  for (const [code, text, said] of [
    ['EROFS', 'read-only file system', 'The server could not save this: the disk that holds its data has become read-only. Have the disk checked, then try again.'],
    ['ENOSPC', 'no space left on device', 'The server could not save this: the disk that holds its data is full. Free up space on it, then try again.'],
  ]) {
    Object.assign(fs, { writeSync: fails(code, text), writeFileSync: fails(code, text), appendFileSync: fails(code, text) });
    try {
      const admin = await optout('02', { ...ADMIN, 'x-client-id': a.id });
      assert.deepEqual([admin.status, admin.json], [503, { ok: false, error: said }], 'the reseller is told what is wrong with the server');
      const client = await optout('03', a.h);
      assert.deepEqual([client.status, client.json], [503, { ok: false, error: 'The server cannot do this right now because its storage needs attention. Please try again in a few minutes.' }], 'a client is not told about the server\'s disk');
      assert.doesNotMatch(admin.text + client.text, /internal error|EROFS|ENOSPC/);
      assert.equal((await env.get('/ready')).status, 503, 'not ready while nothing can be saved');
      assert.equal((await env.get('/health')).status, 200);
      assert.equal((await env.get('/api/v1/me', a.h)).status, 200, 'what was saved before can still be read');
    } finally { Object.assign(fs, real); }
    assert.equal((await env.get('/ready')).status, 200, 'ready again as soon as the disk takes writes');
    assert.equal((await optout('04', a.h)).status, 200);
  }
  const kept = (await db.list('suppression', { where: { clientId: a.id }, limit: 100 })).map((r) => r.number).sort();
  assert.deepEqual(kept, ['+919829055601', '+919829055604'], 'a refused do-not-call request was never half-recorded; the ones that were accepted are all there');
});

test('db[file]: data files deleted while the app runs are written out again from memory, and nothing is lost', async () => {
  const dir = tmpDir(), files = () => fs.readdirSync(dir).sort();
  const first = store(dir);
  await first.s.put('old', 'o1', { v: 1 }); await first.s.put('old', 'o2', { v: 2 }); await first.s.put('idle', 'i1', { v: 1 }); await first.s.counter('n');
  await first.s.close();

  const { s, errors } = store(dir, { beatMs: 20 });
  assert.deepEqual(await s.get('old', 'o1'), { v: 1 }); assert.deepEqual(await s.get('idle', 'i1'), { v: 1 }); // read, not written in this run
  await s.put('x', 'a', { v: 1 }); await s.put('x', 'b', { v: 2 }); // written in this run: its file is open
  assert.equal(await s.counter('n'), 2);
  for (const f of files()) fs.rmSync(path.join(dir, f)); // "rm data/*"
  await s.put('x', 'c', { v: 3 }); // saved while the files are gone: into a file that is open but deleted
  await s.put('old', 'o3', { v: 3 }); // and into one that has to be opened first
  assert.deepEqual(fs.readFileSync(path.join(dir, 'old.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id), ['o1', 'o2', 'o3'], 'never a fresh file with only the new record in it');
  for (let i = 0; i < 100 && errors().length < 4; i++) await sleep(20);
  assert.deepEqual(files(), ['counters.json', 'idle.jsonl', 'old.jsonl', 'store.lock', 'x.jsonl'], 'all back within a heartbeat');
  assert.deepEqual(errors().map((e) => [e.collection || 'counters', /deleted (or replaced )?while the app was running/.test(e.msg) && /(nothing|no number) is lost/.test(e.msg)]).sort(), [['counters', true], ['idle', true], ['old', true], ['x', true]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'counters.json'), 'utf8')), { n: 2 });
  await s.put('x', 'd', { v: 4 });
  assert.equal(await s.counter('n'), 3);
  await sleep(100);
  assert.equal(errors().length, 4, 'said once for each file, not on every heartbeat');
  await s.close();

  const back = store(dir);
  assert.deepEqual((await back.s.list('x', { sort: 'v', dir: 'asc' })).map((r) => r.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual((await back.s.list('old', { sort: 'v', dir: 'asc' })).map((r) => r.id), ['o1', 'o2', 'o3']);
  assert.deepEqual((await back.s.list('idle')).map((r) => r.id), ['i1']);
  assert.equal(await back.s.counter('n'), 4);
  assert.deepEqual(back.seen, []);
});

test('db[file]: a do-not-call request, a consent and an invoice are on disk before they are confirmed as saved', async () => {
  const { s } = store(tmpDir());
  const real = fs.fsyncSync;
  let flushed = 0;
  fs.fsyncSync = (fd) => { flushed++; return real(fd); };
  try {
    for (const coll of ['suppression', 'consent', 'invoices', 'invoice_claims']) {
      flushed = 0; await s.put(coll, 'a', { v: 1 }); assert.equal(flushed, 1, `${coll}: saved`);
      flushed = 0; await s.patch(coll, 'a', { v: 2 }); assert.equal(flushed, 1, `${coll}: changed`);
      flushed = 0; await s.del(coll, 'a'); assert.equal(flushed, 1, `${coll}: removed`);
    }
    flushed = 0; await s.put('calls', 'a', { v: 1 }); await s.put('audit', 'a', { v: 1 });
    assert.equal(flushed, 0, 'everything else is flushed once a second, as before');
    // A disk that cannot confirm the flush: the request is not answered "saved".
    fs.fsyncSync = () => { throw Object.assign(new Error('EIO: i/o error, fsync'), { code: 'EIO' }); };
    await assert.rejects(() => s.put('suppression', 'b', { v: 1 }), /EIO/);
    assert.equal(await s.get('suppression', 'b'), null);
  } finally { fs.fsyncSync = real; }
  await s.put('suppression', 'c', { v: 1 });
  assert.deepEqual(await s.get('suppression', 'c'), { v: 1 });
});

// ---- many quick writes ----------------------------------------------------------------------------------------

test('db[file]: 10,000 quick writes with the journal being tidied all the while lose nothing, before or after a restart', async () => {
  const dir = tmpDir();
  let { s } = store(dir, { compactMin: 40, beatMs: 15 });
  let seed = 20261224;
  const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n); };
  const model = new Map(), ops = [];
  let counted = 0;
  for (let i = 0; i < 10000; i++) {
    const id = `k${rnd(300)}`, r = rnd(100);
    if (r < 45) { const d = { i, clientId: `c${rnd(5)}`, note: 'x'.repeat(rnd(200)) }; model.set(id, d); ops.push(s.put('x', id, d)); }
    else if (r < 60) { const d = { i, clientId: `c${rnd(5)}`, fresh: true }, had = model.has(id); if (!had) model.set(id, d); ops.push(s.insert('x', id, d).then((ok) => assert.equal(ok, !had))); }
    else if (r < 80) { const cur = model.get(id); if (cur) model.set(id, { ...cur, patched: i }); ops.push(s.patch('x', id, { patched: i }).then((got) => assert.equal(!!got, !!cur))); }
    else if (r < 93) { const had = model.delete(id); ops.push(s.del('x', id).then((ok) => assert.equal(ok, had))); }
    else if (r < 96) { const c = `c${rnd(5)}`; let n = 0; for (const [k, d] of [...model]) if (d.clientId === c) { model.delete(k); n++; } ops.push(s.delWhere('x', { clientId: c }).then((got) => assert.equal(got, n))); }
    else if (r < 98) { const want = model.size; ops.push(s.count('x').then((got) => assert.equal(got, want))); }
    else { const want = ++counted; ops.push(s.counter('n').then((got) => assert.equal(got, want))); }
  }
  await Promise.all(ops);
  const same = async () => assert.deepEqual(new Map((await s.list('x', { sort: 'i' })).map(({ id, ...d }) => [id, d])), model);
  await same();
  const lines = fs.readFileSync(path.join(dir, 'x.jsonl'), 'utf8').split('\n').filter(Boolean).length;
  assert.ok(lines <= Math.max(model.size * 2, 40) + 1, `the journal was kept small: ${lines} lines for ${model.size} records`);
  await s.close();
  ({ s } = store(dir));
  await same();
  assert.equal(await s.counter('n'), counted + 1);
});

test('db[postgres]: 3,000 quick writes through a pool of two connections all arrive, and no counter value is given twice', { skip: !onPostgres && 'needs TEST_DATABASE_URL' }, async () => {
  const { createPgDb } = await import('../src/db/postgres.js');
  const { testSchema, dropSchema } = await import('./helpers.js');
  const schema = testSchema('p');
  let pg;
  await withEnv({ PG_POOL_MAX: '2' }, async () => { pg = await createPgDb({ url: process.env.TEST_DATABASE_URL, schema }); });
  opened.push(async () => { await pg.close().catch(() => {}); await dropSchema(schema); });
  const got = await Promise.all(Array.from({ length: 3000 }, (_, i) => (i % 10 === 9 ? pg.counter('n') : pg.put('x', `k${i}`, { i, at: new Date(1.7e12 + i).toISOString() }).then(() => null))));
  const numbers = got.filter((v) => v !== null).sort((x, y) => x - y);
  assert.deepEqual(numbers, Array.from({ length: 300 }, (_, i) => i + 1), 'every number once, none skipped');
  assert.equal(await pg.count('x'), 2700);
});

// ---- a server that has lost its data folder --------------------------------------------------------------------

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
async function startServer(dir) {
  const port = await freePort();
  const set = { ...process.env, NODE_ENV: 'production', DRY_RUN: 'true', INTERNAL_API_KEY: 'lost-test-admin-key-0123456789', BOLNA_WEBHOOK_TOKEN: 'lost-test-hook-token-0123456789', LOG_LEVEL: 'silent', SCHEDULER_ENABLED: 'false', DATA_DIR: dir, PORT: String(port) };
  delete set.DATABASE_URL; delete set.TEST_DATABASE_URL;
  const child = spawn(process.execPath, ['src/server.js'], { cwd: root, env: set, stdio: ['ignore', 'pipe', 'pipe'] });
  const got = { out: '', err: '' };
  child.stdout.on('data', (d) => { got.out += d; }); child.stderr.on('data', (d) => { got.err += d; });
  const exited = new Promise((r) => child.once('exit', (code, signal) => r({ code, signal })));
  for (let i = 0; ; i++) {
    assert.equal(child.exitCode, null, `the server stopped during start-up:\n${got.out}${got.err}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break; } catch { /* not up yet */ }
    assert.ok(i < 150, `the server did not start:\n${got.out}${got.err}`);
    await sleep(100);
  }
  // Waits for the server to stop by itself; if it has not after `ms`, it is stopped here and the answer says so.
  const stops = async (ms) => { const r = await Promise.race([exited, sleep(ms).then(() => null)]); if (!r) { child.kill('SIGKILL'); await exited; } return r; };
  return { port, got, stops, base: `http://127.0.0.1:${port}` };
}

test('a server whose data folder was taken over or removed says so and stops with exit code 1', { timeout: 90000 }, async () => {
  const noTrace = (text) => assert.doesNotMatch(text, /\n\s+at .*\(|file:\/\/|node:internal/, `a stack trace was printed:\n${text}`);
  // Another copy's lock appears in the folder.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-lost-')), lock = path.join(dir, 'store.lock');
  try {
    const a = await startServer(dir);
    assert.equal((await fetch(`${a.base}/ready`)).status, 200);
    const theirs = JSON.stringify({ pid: 1, host: 'other-box', nonce: 'thief', beat: 1000 });
    fs.rmSync(lock); fs.writeFileSync(lock, theirs);
    const end = await a.stops(15000);
    assert.ok(end, `the server stayed up without its data folder:\n${a.got.out}${a.got.err}`);
    assert.deepEqual(end, { code: 1, signal: null }, 'exit code 1, so whatever supervises it starts it again');
    assert.match(a.got.err, /TCC Voice Agent is stopping: its data folder ".*" is no longer held by this copy/);
    assert.match(a.got.err, /Start it again; if another copy is using that folder, stop that one first\./);
    assert.ok(a.got.err.includes(dir)); noTrace(a.got.err);
    assert.equal(fs.readFileSync(lock, 'utf8'), theirs, 'the other copy\'s lock is left alone');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  // The folder itself goes away (a volume that was unmounted, a clean-up gone wrong).
  const gone = fs.mkdtempSync(path.join(os.tmpdir(), 'tcc-gone-'));
  try {
    const b = await startServer(gone);
    fs.rmSync(gone, { recursive: true, force: true });
    const end = await b.stops(15000);
    assert.ok(end, `the server stayed up without its data folder:\n${b.got.out}${b.got.err}`);
    assert.deepEqual(end, { code: 1, signal: null });
    assert.match(b.got.err, /TCC Voice Agent is stopping: its data folder/); noTrace(b.got.err);
    assert.ok(!fs.existsSync(gone), 'it does not quietly make a new, empty folder on its way out');
  } finally { fs.rmSync(gone, { recursive: true, force: true }); }
});

// Last in this file: it takes the shared store away for good.
test('until it stops, a server without its data folder answers 503 and tells whoever runs it, once', fileOnly, async () => {
  const told = [];
  onStoreLost((e) => told.push(e));
  const lock = path.join(env.storage.dir, 'store.lock');
  const a = await mk('Round3 Lost Folder');
  fs.rmSync(lock); fs.writeFileSync(lock, JSON.stringify({ pid: 1, host: 'other-box', nonce: 'thief', beat: 1000 }));
  for (let i = 0; i < 40 && !told.length; i++) await sleep(100); // noticed on the next heartbeat, with no request needed
  assert.equal(told.length, 1); assert.equal(told[0].code, 'STORE_LOCK_LOST'); assert.equal(told[0].dir, env.storage.dir);

  const admin = await env.get('/api/admin/clients', ADMIN);
  assert.equal(admin.status, 503); assert.match(admin.json.error, /no longer held by this process/);
  const client = await env.get('/api/v1/me', a.h);
  assert.deepEqual([client.status, client.json], [503, { ok: false, error: 'The server cannot do this right now because its storage needs attention. Please try again in a few minutes.' }]);
  assert.equal((await env.get('/ready')).status, 503);
  assert.equal((await env.get('/health')).status, 200, 'the liveness check is as it was');
  await sleep(1200);
  assert.equal(told.length, 1, 'said once, not on every heartbeat or request');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; // the same object src/db/file.js calls, so a test can make a disk write fail
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ADMIN, boot, dropSchema, schemaExists, testSchema } from './helpers.js';
import { createFileDb } from '../src/db/file.js';
import * as pgAdapter from '../src/db/postgres.js';
import { tmpDir } from '../src/db/index.js';

const { createPgDb } = pgAdapter;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE_JS = path.join(ROOT, 'src', 'db', 'file.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
const collect = () => { const seen = []; return { seen, log: { info() {}, error() {}, warn: (scope, msg, meta) => seen.push({ scope, msg, ...meta }) } }; };

// Every store a test opens is closed, and what it created (temp folder, Postgres schema) removed, when the file is done.
const opened = [];
test.after(async () => { for (const undo of opened.splice(0).reverse()) await undo().catch(() => {}); });
const fileDb = (opts = {}) => {
  const dir = opts.dir || tmpDir();
  const db = createFileDb({ ...opts, dir });
  opened.push(async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return db;
};

const adapters = [['file', async () => fileDb()]];
if (process.env.TEST_DATABASE_URL) {
  adapters.push(['postgres', async () => {
    const schema = testSchema('d');
    const db = await createPgDb({ url: process.env.TEST_DATABASE_URL, schema });
    opened.push(async () => { await db.close().catch(() => {}); await dropSchema(schema); });
    return db;
  }]);
}

for (const [name, make] of adapters) {
  test(`db[${name}]: put/get/insert idempotency/patch/del`, async () => {
    const db = await make();
    assert.equal(await db.insert('usage', 'exec1', { a: 1, clientId: 'x' }), true);
    assert.equal(await db.insert('usage', 'exec1', { a: 2 }), false, 'duplicate insert must be rejected');
    assert.deepEqual(await db.get('usage', 'exec1'), { a: 1, clientId: 'x' });
    await db.put('clients', 'c1', { name: 'A', tier: 'growth' });
    assert.equal((await db.patch('clients', 'c1', { tier: 'scale' })).tier, 'scale');
    assert.equal((await db.get('clients', 'c1')).name, 'A', 'patch keeps untouched fields');
    assert.equal(await db.patch('clients', 'nope', { a: 1 }), null);
    assert.equal(await db.del('clients', 'c1'), true);
    assert.equal(await db.get('clients', 'c1'), null);
    await db.close();
  });

  test(`db[${name}]: list filters, sorts, paginates, counts, delWhere`, async () => {
    const db = await make();
    for (let i = 1; i <= 5; i++) await db.put('call_logs', `e${i}`, { clientId: i % 2 ? 'odd' : 'even', at: `2026-07-0${i}T00:00:00Z`, n: i });
    const odd = await db.list('call_logs', { where: { clientId: 'odd' } });
    assert.deepEqual(odd.map((r) => r.n), [5, 3, 1], 'sorted by at desc');
    const asc = await db.list('call_logs', { where: { clientId: 'odd' }, dir: 'asc', limit: 2 });
    assert.deepEqual(asc.map((r) => r.n), [1, 3]);
    assert.equal((await db.list('call_logs', { limit: 2, offset: 2 })).length, 2);
    assert.equal(await db.count('call_logs', { clientId: 'even' }), 2);
    assert.equal(await db.count('call_logs'), 5);
    // camelCase sort fields work, and ordering is textual in every adapter (so zero-pad sequence numbers).
    for (const n of [1, 2, 10]) await db.put('seqs', `s${n}`, { createdAt: `2026-01-${String(n).padStart(2, '0')}`, n, ord: String(n).padStart(4, '0') });
    assert.deepEqual((await db.list('seqs', { sort: 'createdAt', dir: 'asc' })).map((r) => r.n), [1, 2, 10]);
    assert.deepEqual((await db.list('seqs', { sort: 'ord', dir: 'asc' })).map((r) => r.n), [1, 2, 10]);
    assert.deepEqual((await db.list('seqs', { sort: 'n', dir: 'asc' })).map((r) => r.n), [1, 10, 2], 'numbers sort as text');
    await assert.rejects(() => db.list('seqs', { sort: "at'; drop table x; --" }), /bad sort field/);
    assert.equal(await db.delWhere('call_logs', { clientId: 'odd' }), 3);
    assert.equal(await db.count('call_logs'), 2);
    await db.close();
  });

  test(`db[${name}]: counters are atomic and sequential`, async () => {
    const db = await make();
    const got = await Promise.all(Array.from({ length: 20 }, () => db.counter('inv:26-27')));
    assert.deepEqual([...got].sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
    await db.close();
  });

  // ---- both stores keep, order and filter the same way ----

  test(`db[${name}]: text no database can hold (NUL, half a surrogate pair) is stored the same everywhere`, async () => {
    const db = await make();
    const dirty = { name: 'Asha\u0000 Devi', note: 'cut \uD83D here', fine: 'ok \uD83D\uDE00', list: ['a\u0000', { deep: '\uDE00z' }], ['k\u0000ey']: 1 };
    const clean = { name: 'Asha Devi', note: 'cut \uFFFD here', fine: 'ok \uD83D\uDE00', list: ['a', { deep: '\uFFFDz' }], key: 1 };
    assert.deepEqual(await db.put('leads', 'l1', dirty), clean, 'put answers with what was stored');
    assert.deepEqual(await db.get('leads', 'l1'), clean);
    assert.equal(await db.insert('leads', 'l2', { name: 'x\u0000y' }), true);
    assert.deepEqual(await db.get('leads', 'l2'), { name: 'xy' });
    assert.deepEqual(await db.patch('leads', 'l2', { summary: 'said \uDC00 no\u0000' }), { name: 'xy', summary: 'said \uFFFD no' });
    assert.deepEqual((await db.list('leads', { where: { name: 'x\u0000y' } })).map((r) => r.id), ['l2'], 'a filter is cleaned the same way');
    assert.equal(await db.count('leads', { name: 'Asha\u0000 Devi' }), 1);
    await db.put('leads', 'id\u0000-1', { v: 1 });
    assert.deepEqual(await db.get('leads', 'id-1'), { v: 1 }, 'ids are cleaned too');
    assert.equal(await db.del('leads', 'id-\u00001'), true);
    assert.equal(await db.counter('c\u0000'), 1); assert.equal(await db.counter('c'), 2);
    await db.close();
  });

  test(`db[${name}]: what is stored is plain JSON, and patch(undefined) clears a field`, async () => {
    const db = await make();
    assert.deepEqual(await db.put('things', 't1', { a: 1, gone: undefined, when: new Date('2026-07-01T00:00:00Z'), nan: NaN }), { a: 1, when: '2026-07-01T00:00:00.000Z', nan: null });
    assert.deepEqual(await db.get('things', 't1'), { a: 1, when: '2026-07-01T00:00:00.000Z', nan: null });
    assert.deepEqual(await db.patch('things', 't1', { a: undefined, b: 2 }), { when: '2026-07-01T00:00:00.000Z', nan: null, b: 2 });
    assert.deepEqual(await db.patch('things', 't1', { b: null }), { when: '2026-07-01T00:00:00.000Z', nan: null, b: null });
    assert.deepEqual(await db.get('things', 't1'), { when: '2026-07-01T00:00:00.000Z', nan: null, b: null });
    for (const bad of ['text', 7, null, undefined, [1, 2]]) {
      await assert.rejects(() => db.put('things', 'bad', bad), /must be an object/);
      await assert.rejects(() => db.insert('things', 'bad', bad), /must be an object/);
      await assert.rejects(() => db.patch('things', 't1', bad), /must be an object/);
    }
    assert.equal(await db.get('things', 'bad'), null);
    await assert.rejects(() => db.get('../etc', 'x'), /bad collection name/);
    await assert.rejects(() => db.put('Has Space', 'x', {}), /bad collection name/);
    await db.close();
  });

  test(`db[${name}]: missing sort values come last in both directions, ties by id, text in code-point order`, async () => {
    const db = await make();
    await db.put('rows', 'b', { at: '2026-01-02' }); await db.put('rows', 'a', { at: '2026-01-02' });
    await db.put('rows', 'c', { at: '2026-01-01' }); await db.put('rows', 'n2', { at: null }); await db.put('rows', 'n1', {});
    await db.put('rows', 'z', { at: '2026-01-03' });
    assert.deepEqual((await db.list('rows')).map((r) => r.id), ['z', 'a', 'b', 'c', 'n1', 'n2']);
    assert.deepEqual((await db.list('rows', { dir: 'desc' })).map((r) => r.id), ['z', 'a', 'b', 'c', 'n1', 'n2']);
    assert.deepEqual((await db.list('rows', { dir: 'asc' })).map((r) => r.id), ['c', 'a', 'b', 'z', 'n1', 'n2']);
    assert.deepEqual((await db.list('rows', { dir: 'down' })).map((r) => r.id), ['z', 'a', 'b', 'c', 'n1', 'n2'], 'anything but "asc" is newest first');
    assert.deepEqual((await db.list('rows', { dir: 'asc', limit: 2, offset: 3 })).map((r) => r.id), ['z', 'n1']);
    for (const [id, key] of [['p1', 'Zed'], ['p2', 'apple'], ['p3', '\uFFFD'], ['p4', '\uD83D\uDE00'], ['p5', 'a b'], ['p6', 'a_b'], ['p7', 'ab'], ['p8', true], ['p9', '']]) await db.put('names', id, { key });
    assert.deepEqual((await db.list('names', { sort: 'key', dir: 'asc' })).map((r) => r.id), ['p9', 'p1', 'p5', 'p6', 'p7', 'p2', 'p8', 'p3', 'p4']);
    assert.deepEqual((await db.list('names', { sort: 'key' })).map((r) => r.id), ['p4', 'p3', 'p8', 'p2', 'p7', 'p6', 'p5', 'p1', 'p9']);
    await db.close();
  });

  test(`db[${name}]: a filter means the same thing in list, count and delWhere`, async () => {
    const db = await make();
    await db.put('items', 'i1', { clientId: 'a', n: 1, flag: false, v: null, tags: ['x', 'y'], meta: { plan: 'pro', seats: 3 } });
    await db.put('items', 'i2', { clientId: 'a', n: 2, flag: true, tags: ['y'], meta: { plan: 'free' } });
    await db.put('items', 'i3', { clientId: 'b', n: 1 });
    const ids = async (where) => { const got = (await db.list('items', { where, sort: 'n', dir: 'asc' })).map((r) => r.id).sort(); assert.equal(await db.count('items', where), got.length); return got; };
    assert.deepEqual(await ids({ clientId: 'a', n: 1 }), ['i1']);
    assert.deepEqual(await ids({ n: '1' }), [], 'a number is not its text');
    assert.deepEqual(await ids({ flag: false }), ['i1'], 'false is a value, not "missing"');
    assert.deepEqual(await ids({ v: null }), ['i1'], 'null matches a stored null only');
    assert.deepEqual(await ids({ meta: { plan: 'pro' } }), ['i1'], 'an object matches when it holds at least what is asked');
    assert.deepEqual(await ids({ meta: {} }), ['i1', 'i2']);
    assert.deepEqual(await ids({ tags: ['y'] }), ['i1', 'i2']);
    assert.deepEqual(await ids({ tags: ['y', 'x'] }), ['i1']);
    assert.deepEqual(await ids({ tags: 'y' }), [], 'a list is not one of its items');
    // An undefined value asks for records WITHOUT that field. It must never mean "any value": a variable that was
    // never set would then match every client's rows (and delWhere would delete them).
    assert.deepEqual(await ids({ clientId: undefined }), []);
    assert.deepEqual(await ids({ flag: undefined }), ['i3']);
    assert.deepEqual(await ids({ clientId: 'a', v: undefined }), ['i2']);
    assert.deepEqual(await ids({}), ['i1', 'i2', 'i3']);
    assert.deepEqual(await ids(undefined), ['i1', 'i2', 'i3']);
    await assert.rejects(() => db.list('items', { where: ['clientId'] }), /bad where/);
    await assert.rejects(() => db.count('items', 'clientId'), /bad where/);
    assert.equal(await db.delWhere('items', { clientId: undefined }), 0, 'nothing is deleted for a missing variable');
    assert.equal(await db.delWhere('items', { clientId: 'a', v: undefined }), 1);
    assert.deepEqual(await ids({}), ['i1', 'i3']);
    await db.close();
  });

  test(`db[${name}]: nonsense limit and offset are read the same way`, async () => {
    const db = await make();
    for (let i = 1; i <= 5; i++) await db.put('pages', `p${i}`, { at: `2026-07-0${i}`, n: i });
    const ns = async (opts) => (await db.list('pages', { dir: 'asc', ...opts })).map((r) => r.n);
    for (const limit of [-1, 0, 'abc', NaN, Infinity, null, undefined, '', {}]) assert.deepEqual(await ns({ limit }), [1, 2, 3, 4, 5], `limit ${String(limit)} means no limit`);
    for (const offset of [-3, 0, 'abc', NaN, Infinity, null, undefined, '-2', 0.9]) assert.deepEqual(await ns({ offset }), [1, 2, 3, 4, 5], `offset ${String(offset)} means from the start`);
    assert.deepEqual(await ns({ limit: 2.9 }), [1, 2]);
    assert.deepEqual(await ns({ limit: '2' }), [1, 2]);
    assert.deepEqual(await ns({ offset: 1.5 }), [2, 3, 4, 5]);
    assert.deepEqual(await ns({ offset: '3', limit: '1' }), [4]);
    assert.deepEqual(await ns({ offset: 1e300 }), []);
    assert.deepEqual(await ns({ limit: 1e300 }), [1, 2, 3, 4, 5]);
    await db.close();
  });
}

// The store itself reads a nonsense limit or offset as "not given" (the tests above). The API in front of it is
// stricter on purpose: a paging value that is not a whole number is the caller's mistake and is answered with a
// clear 400 that names the field, so an integration never pages through the wrong rows without knowing. What
// must never happen, on either store, is a server error.
test('api: a nonsense offset on the call list is refused with a clear 400, never a server error', async () => {
  const env = await boot();
  try {
    const made = await env.post('/api/admin/clients', { name: 'Offset Test Clinic', vertical: 'clinic', tier: 'growth' }, ADMIN);
    assert.equal(made.status, 201);
    const h = { 'x-api-key': made.json.apiKey };
    for (const q of ['offset=-3', 'offset=1.5', 'offset=abc', 'limit=-1&offset=1e999']) {
      const r = await env.get(`/api/v1/calls?${q}`, h);
      assert.equal(r.status, 400, `${q} -> ${r.status} ${r.text}`); assert.equal(r.json.ok, false);
      assert.match(r.json.error, /(offset|limit) must be a whole number/);
    }
    const fine = await env.get('/api/v1/calls?offset=0&limit=5', h);
    assert.equal(fine.status, 200, fine.text); assert.deepEqual(fine.json.calls, []);
  } finally { await env.close(); }
});

// ---- file store: durability ----

test('db[file]: journal survives restart, tombstones and torn tail line', async () => {
  const dir = tmpDir();
  const a = fileDb({ dir });
  await a.put('x', '1', { v: 1 }); await a.put('x', '2', { v: 2 }); await a.del('x', '1'); await a.put('x', '2', { v: 3 });
  await a.counter('c'); await a.counter('c');
  fs.appendFileSync(`${dir}/x.jsonl`, '{"id":"3","doc":{"v":'); // simulate a crash mid-write
  const b = fileDb({ dir });
  assert.equal(await b.get('x', '1'), null);
  assert.equal((await b.get('x', '2')).v, 3);
  assert.equal(await b.counter('c'), 3, 'counter persisted');
});

test('db[file]: a torn last line does not swallow the next write, and is reported', async () => {
  const dir = tmpDir(), file = path.join(dir, 'x.jsonl');
  const a = fileDb({ dir });
  await a.put('x', '1', { v: 1 });
  await a.close();
  fs.appendFileSync(file, '{"id":"3","doc":{"v":'); // the process died half-way through a write
  const { seen, log } = collect();
  const b = fileDb({ dir, log });
  await b.put('x', '2', { v: 2 }); // the first write after the restart
  await b.close();
  const c = fileDb({ dir });
  assert.deepEqual(await c.get('x', '2'), { v: 2 }, 'the write made after the crash is still there after another restart');
  assert.deepEqual(await c.get('x', '1'), { v: 1 });
  assert.equal(await c.get('x', '3'), null, 'the half-written record was never confirmed and is gone');
  for (const l of lines(file)) JSON.parse(l); // every line left in the journal is a whole record
  assert.equal(seen.length, 1, 'the dropped line is reported once');
  assert.equal(seen[0].collection, 'x'); assert.equal(seen[0].line, 2); assert.match(seen[0].msg, /cut off/);
  assert.ok(!JSON.stringify(seen).includes('"doc"'), 'the report does not copy record contents (they can hold personal data)');
  await c.close();
  // A last record that is whole but lost its line ending is kept, and the next write still starts on its own line.
  fs.writeFileSync(file, '{"id":"1","doc":{"v":1}}\n{"id":"9","doc":{"v":9}}');
  const d = fileDb({ dir });
  assert.deepEqual(await d.get('x', '9'), { v: 9 });
  await d.put('x', '10', { v: 10 });
  await d.close();
  const e = fileDb({ dir });
  assert.deepEqual([await e.get('x', '1'), await e.get('x', '9'), await e.get('x', '10')], [{ v: 1 }, { v: 9 }, { v: 10 }]);
});

test('db[file]: damaged lines are skipped one by one and reported; a record glued to a torn one is recovered', async () => {
  const dir = tmpDir(), file = path.join(dir, 'x.jsonl');
  fs.mkdirSync(dir, { recursive: true });
  // What the old defect left behind: a torn record with the next (confirmed) record written onto the same line.
  const glued = '{"id":"3","doc":{"v":{"id":"4","doc":{"v":4,"inner":{"id":"not-a-record"}}}';
  fs.writeFileSync(file, ['{"id":"1","doc":{"v":1}}', glued, 'this is not json at all', '', '{"id":"5"}', '{"id":"2","doc":{"v":2}}', '{"id":"1","del":true}'].join('\n') + '\n');
  const { seen, log } = collect();
  const db = fileDb({ dir, log });
  assert.equal(await db.get('x', '1'), null, 'lines after the damage are still applied');
  assert.deepEqual(await db.get('x', '2'), { v: 2 });
  assert.deepEqual(await db.get('x', '4'), { v: 4, inner: { id: 'not-a-record' } }, 'the record that followed the torn one is back');
  assert.equal(await db.get('x', '3'), null);
  assert.deepEqual(seen.map((s) => s.line), [2, 3, 5], 'every skipped line is reported with its line number');
  assert.match(seen[0].msg, /recovered/); assert.match(seen[1].msg, /skipped/);
  assert.deepEqual(lines(file + '.damaged'), [glued, 'this is not json at all', '{"id":"5"}'], 'the raw lines are kept beside the journal');
  for (const l of lines(file)) JSON.parse(l);
  await db.close();
  const again = collect();
  const db2 = fileDb({ dir, log: again.log });
  assert.deepEqual(await db2.get('x', '4'), { v: 4, inner: { id: 'not-a-record' } });
  assert.deepEqual(again.seen, [], 'the journal was repaired, so the next start is quiet');
});

test('db[file]: a write that does not reach the disk changes nothing in memory, and the next write is not lost', async () => {
  const dir = tmpDir(), file = path.join(dir, 'x.jsonl');
  const db = fileDb({ dir });
  await db.put('x', 'keep', { v: 1 }); await db.put('x', 'other', { v: 1, clientId: 'a' });
  const real = { writeSync: fs.writeSync, appendFileSync: fs.appendFileSync };
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  const failing = async (stub, fn) => { fs.writeSync = stub; fs.appendFileSync = () => { throw full(); }; try { await fn(); } finally { Object.assign(fs, real); } };
  await failing(() => { throw full(); }, async () => {
    await assert.rejects(() => db.insert('x', 'new', { v: 1 }), /ENOSPC/);
    await assert.rejects(() => db.put('x', 'keep', { v: 2 }), /ENOSPC/);
    await assert.rejects(() => db.patch('x', 'keep', { v: 3 }), /ENOSPC/);
    await assert.rejects(() => db.del('x', 'keep'), /ENOSPC/);
    await assert.rejects(() => db.delWhere('x', { clientId: 'a' }), /ENOSPC/);
  });
  assert.equal(await db.get('x', 'new'), null, 'a failed insert is not visible');
  assert.deepEqual(await db.get('x', 'keep'), { v: 1 }, 'failed put, patch and del leave the record as it was');
  assert.equal(await db.count('x'), 2);
  assert.equal(await db.insert('x', 'new', { v: 1 }), true, 'the retry is a real insert, not "already there"');
  // The disk fills up in the middle of a line: half of it lands, the write fails, the record after it must survive.
  await failing((fd, buf, off = 0, len = buf.length - off) => { real.writeSync(fd, buf, off, Math.max(1, len >> 1)); throw full(); }, async () => {
    await assert.rejects(() => db.put('x', 'half', { v: 'only partly written' }), /ENOSPC/);
  });
  assert.equal(await db.get('x', 'half'), null);
  await db.put('x', 'after', { v: 5 });
  await db.close();
  const { seen, log } = collect();
  const back = fileDb({ dir, log });
  assert.deepEqual(await back.get('x', 'after'), { v: 5 }, 'the record written after the failed one is intact');
  assert.deepEqual(await back.get('x', 'new'), { v: 1 }); assert.deepEqual(await back.get('x', 'keep'), { v: 1 });
  assert.equal(await back.get('x', 'half'), null);
  assert.equal(seen.length, 1, 'the half line is reported');
  assert.ok(fs.existsSync(file));
});

test('db[file]: an unreadable counters file stops start-up and is never replaced', async () => {
  const dir = tmpDir(), file = path.join(dir, 'counters.json');
  fs.mkdirSync(dir, { recursive: true });
  opened.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
  for (const broken of ['{"invoice:26-27":41', '', '[1,2]', '{"invoice:26-27":"41"}', '{"invoice:26-27":-1}']) {
    fs.writeFileSync(file, broken);
    assert.throws(() => createFileDb({ dir }), (e) => e.code === 'COUNTERS_UNREADABLE' && e.message.includes(file) && /invoice number/.test(e.message) && /backup/.test(e.message), `"${broken}" must stop start-up`);
    assert.equal(fs.readFileSync(file, 'utf8'), broken, 'the file is left exactly as it was');
    assert.ok(!fs.existsSync(path.join(dir, 'store.lock')), 'a failed start does not keep the folder locked');
  }
  fs.writeFileSync(file, '{"invoice:26-27":41}');
  const db = fileDb({ dir });
  assert.equal(await db.counter('invoice:26-27'), 42, 'a good file carries on from the last number');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { 'invoice:26-27': 42 });
  assert.ok(!fs.existsSync(file + '.tmp'));
  await db.close();
  fs.rmSync(file);
  const fresh = fileDb({ dir });
  assert.equal(await fresh.counter('invoice:26-27'), 1, 'only a missing file means "no numbers used yet"');
});

test('db[file]: the journal is compacted while running, without losing writes made around it', async () => {
  const dir = tmpDir(), file = path.join(dir, 'x.jsonl');
  const db = fileDb({ dir, compactMin: 20 });
  await Promise.all(Array.from({ length: 400 }, (_, i) => (i % 50 === 49 ? db.del('x', 'k3') : db.put('x', `k${i % 7}`, { i }))));
  await db.insert('x', 'last', { i: 'last' });
  const n = lines(file).length;
  assert.ok(n <= 28, `400 writes to 7 records left ${n} lines`);
  assert.ok(!fs.existsSync(file + '.tmp'), 'the rewrite replaced the journal in one step');
  const want = {}; for (let i = 0; i < 400; i++) { if (i % 50 === 49) delete want.k3; else want[`k${i % 7}`] = { i }; }
  want.last = { i: 'last' };
  const all = async (d) => Object.fromEntries((await d.list('x', { sort: 'i' })).map(({ id, ...doc }) => [id, doc]));
  assert.deepEqual(await all(db), want);
  await db.close();
  const back = fileDb({ dir, compactMin: 20 });
  assert.deepEqual(await all(back), want, 'the same records after a restart');
  // A journal far bigger than one read buffer loads line by line (no single giant string).
  const big = 'y'.repeat(70000);
  for (let i = 0; i < 40; i++) await back.put('big', `b${i}`, { i, big: big + i });
  await back.close();
  const again = fileDb({ dir });
  assert.equal(await again.count('big'), 40);
  assert.equal((await again.get('big', 'b39')).big, big + 39);
});

// ---- file store: one process per data folder (contract C11) ----

const HOLDER = `import(${JSON.stringify(FILE_JS)}).then(async ({ createFileDb }) => {
  const db = createFileDb({ dir: process.argv[1] });
  await db.put('x', 'from-holder', { v: 1 });
  console.log('open');
  process.stdin.on('data', async () => { await db.close(); process.exit(0); });
});`;
async function holder(dir) {
  const child = spawn(process.execPath, ['-e', HOLDER, dir], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, LOG_LEVEL: 'silent' } });
  await new Promise((ok, no) => { child.stdout.once('data', ok); child.once('exit', (c) => no(new Error(`holder exited ${c}`))); });
  return { child, gone: () => new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once('exit', r))) };
}

test('db[file]: a second process cannot open a data folder that a running one holds (STORE_LOCKED)', async () => {
  const dir = tmpDir();
  opened.push(async () => fs.rmSync(dir, { recursive: true, force: true }));
  const h = await holder(dir);
  try {
    const t0 = Date.now();
    assert.throws(() => createFileDb({ dir }), (e) => e.code === 'STORE_LOCKED' && e.message.includes(dir) && e.message.includes(String(h.child.pid)) && /Stop/.test(e.message) && e.pid === h.child.pid);
    assert.ok(Date.now() - t0 < 1000, 'it says so at once');
    // The command-line tool beside a running server: the plain message, exit code 1, nothing written.
    const before = fs.readFileSync(path.join(dir, 'x.jsonl'), 'utf8');
    const cli = spawnSync(process.execPath, ['src/cli.js', 'clients'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATA_DIR: dir, DATABASE_URL: '', DRY_RUN: 'true', LOG_LEVEL: 'silent' } });
    assert.equal(cli.status, 1, cli.stderr);
    assert.match(cli.stdout + cli.stderr, /is in use by another running copy/);
    assert.equal(fs.readFileSync(path.join(dir, 'x.jsonl'), 'utf8'), before);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['store.lock', 'x.jsonl'], 'the refused opener leaves nothing behind');
  } finally { h.child.stdin.write('close\n'); await h.gone(); }
  assert.ok(!fs.existsSync(path.join(dir, 'store.lock')), 'closing the store releases the folder');
  const db = fileDb({ dir });
  assert.deepEqual(await db.get('x', 'from-holder'), { v: 1 });
});

test('db[file]: a lock left by a process that died is taken over at once', async () => {
  const dir = tmpDir();
  const h = await holder(dir);
  h.child.kill('SIGKILL'); await h.gone();
  assert.ok(fs.existsSync(path.join(dir, 'store.lock')), 'a killed process cannot clean up');
  const t0 = Date.now(), said = [];
  const db = fileDb({ dir, log: { warn() {}, error() {}, info: (scope, msg, meta) => said.push({ msg, ...meta }) } });
  assert.equal(said.length, 1, 'the unclean shutdown is mentioned'); assert.equal(said[0].pid, h.child.pid);
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
  assert.deepEqual(await db.get('x', 'from-holder'), { v: 1 });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'store.lock'), 'utf8')).pid, process.pid);
});

test('db[file]: closing releases the folder; opening it again in the same process replaces the older handle', async () => {
  const dir = tmpDir(), lock = path.join(dir, 'store.lock');
  const a = fileDb({ dir, beatMs: 30 });
  await a.put('x', '1', { v: 1 });
  const m0 = fs.statSync(lock).mtimeMs;
  await sleep(200);
  assert.ok(fs.statSync(lock).mtimeMs > m0, 'the holder keeps refreshing its lock while idle');
  await a.close();
  assert.ok(!fs.existsSync(lock));
  await assert.rejects(() => a.get('x', '1'), /closed/);
  await a.close(); // closing twice is harmless
  const b = fileDb({ dir });
  const c = fileDb({ dir }); // same process id as the lock holder: a restart in a container looks exactly like this
  await c.put('x', '2', { v: 2 });
  await assert.rejects(() => b.put('x', '3', { v: 3 }), (e) => e.code === 'STORE_LOCK_LOST' && /Stop this process/.test(e.message));
  await assert.rejects(() => b.get('x', '1'), (e) => e.code === 'STORE_LOCK_LOST');
  await b.close();
  assert.ok(fs.existsSync(lock), 'the replaced handle does not remove its successor\'s lock');
  assert.deepEqual(await c.get('x', '2'), { v: 2 });
  assert.equal(await c.get('x', '3'), null);
});

test('db[file]: a lock from another machine is judged by its heartbeat', async () => {
  const dir = tmpDir(), lock = path.join(dir, 'store.lock');
  fs.mkdirSync(dir, { recursive: true });
  const foreign = JSON.stringify({ pid: process.pid + 1, host: 'another-host-entirely', boot: 'b', ns: 'n', start: '1', nonce: 'theirs', beat: 40 });
  // No heartbeat: the holder is gone. The wait is three of ITS beats, then the folder is ours.
  fs.writeFileSync(lock, foreign);
  const t0 = Date.now();
  const db = fileDb({ dir });
  const took = Date.now() - t0;
  assert.ok(took >= 120 && took < 3000, `waited ${took} ms`);
  await db.put('x', '1', { v: 1 });
  await db.close();
  // A heartbeat: someone alive holds it, however little we know about their process.
  fs.writeFileSync(lock, foreign);
  const beat = spawn(process.execPath, ['-e', `const fs=require('fs');setInterval(()=>{const t=new Date();try{fs.utimesSync(process.argv[1],t,t)}catch{}},15);console.log('beat')`, lock], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => beat.stdout.once('data', r));
  try {
    assert.throws(() => createFileDb({ dir }), (e) => e.code === 'STORE_LOCKED' && /another-host-entirely/.test(e.message));
    assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).nonce, 'theirs', 'their lock is untouched');
  } finally { beat.kill(); await new Promise((r) => beat.once('exit', r)); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- Postgres: TLS choice, and tests that clean up after themselves ----

test('db[postgres]: TLS is checked when asked for, and an unchecked remote connection is pointed out', () => {
  const { pgSsl } = pgAdapter;
  const remote = 'postgres://u:p@aws-0-ap-south-1.pooler.supabase.com:5432/postgres';
  const plain = pgSsl(remote, {});
  assert.deepEqual(plain.ssl, { rejectUnauthorized: false }, 'the default still works with providers whose certificate is not publicly trusted');
  assert.match(plain.warning, /aws-0-ap-south-1\.pooler\.supabase\.com/); assert.match(plain.warning, /sslmode=verify-full/);
  assert.equal(plain.connectionString, remote);
  const full = pgSsl(remote + '?sslmode=verify-full&application_name=voice', {});
  assert.deepEqual(full.ssl, { rejectUnauthorized: true }); assert.equal(full.warning, '');
  assert.ok(!full.connectionString.includes('sslmode') && full.connectionString.includes('application_name=voice'), 'the driver never sees sslmode');
  const ca = pgSsl(remote + '?sslmode=verify-ca', {});
  assert.equal(ca.ssl.rejectUnauthorized, true, 'verify-ca verifies the certificate');
  assert.equal(ca.ssl.checkServerIdentity('any.host', {}), undefined, 'but not the host name'); assert.equal(ca.warning, '');
  assert.deepEqual(pgSsl(remote, { PGSSLMODE: 'verify-full' }).ssl, { rejectUnauthorized: true }, 'the mode can come from the environment');
  assert.deepEqual(pgSsl(remote + '?sslmode=require', { PGSSLMODE: 'verify-full' }).ssl, { rejectUnauthorized: false }, 'the URL wins over the environment');
  assert.match(pgSsl(remote + '?sslmode=require', {}).warning, /not checking/);
  assert.equal(pgSsl(remote + '?sslmode=no-verify', {}).warning, '', 'an explicit choice is not nagged about');
  const pem = path.join(os.tmpdir(), `ca-${process.pid}.pem`);
  fs.writeFileSync(pem, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
  try {
    const own = pgSsl(remote + `?sslmode=verify-full&sslrootcert=${encodeURIComponent(pem)}`, {});
    assert.match(own.ssl.ca, /BEGIN CERTIFICATE/); assert.equal(own.ssl.rejectUnauthorized, true); assert.equal(own.ssl.checkServerIdentity, undefined);
    assert.ok(!own.connectionString.includes('sslrootcert'));
    const viaEnv = pgSsl(remote, { PGSSLROOTCERT: pem });
    assert.match(viaEnv.ssl.ca, /BEGIN CERTIFICATE/); assert.equal(viaEnv.ssl.rejectUnauthorized, true, 'giving a CA file switches checking on'); assert.equal(viaEnv.warning, '');
  } finally { fs.rmSync(pem, { force: true }); }
  for (const [url, env] of [['postgres://u:p@localhost/x', {}], ['postgres://u:p@127.0.0.1:5432/x', {}], ['postgres://u:p@db:5432/x?sslmode=disable', {}], [remote, { PGSSL: 'false' }]]) {
    const off = pgSsl(url, env);
    assert.equal(off.ssl, false, url); assert.equal(off.warning, '');
  }
  assert.equal(pgSsl('postgres://u:p@localhost/x?sslmode=require', {}).ssl.rejectUnauthorized, false, 'TLS to this machine when asked for');
});

test('db: rejects unsafe collection / schema names', async () => {
  const db = fileDb();
  await assert.rejects(() => db.get('../etc', 'x'));
  await assert.rejects(() => createPgDb({ url: 'postgres://x', schema: 'a;drop table x' }));
});

test('tests clean up after themselves: boot().close() removes the schema or folder it created', async () => {
  const env = await boot({ seedData: false });
  const { storage } = env;
  if (storage.kind === 'postgres') assert.equal(await schemaExists(storage.schema), true);
  else assert.ok(fs.existsSync(storage.dir));
  await env.close();
  if (storage.kind === 'postgres') assert.equal(await schemaExists(storage.schema), false, `schema ${storage.schema} was left behind`);
  else assert.ok(!fs.existsSync(storage.dir), `folder ${storage.dir} was left behind`);
  if (process.env.TEST_DATABASE_URL) {
    const schema = testSchema('d');
    const db = await createPgDb({ url: process.env.TEST_DATABASE_URL, schema });
    await db.put('x', '1', { v: 1 }); await db.close();
    assert.equal(await schemaExists(schema), true);
    await dropSchema(schema);
    assert.equal(await schemaExists(schema), false);
  }
});

test('db[file]: a holder whose lock file was removed puts it back; one whose lock now belongs to someone else stops', async () => {
  const dir = tmpDir(), lock = path.join(dir, 'store.lock');
  const db = fileDb({ dir, beatMs: 30 });
  await db.put('x', '1', { v: 1 });
  fs.rmSync(lock); // somebody "tidied up" the folder by hand
  await db.put('x', '2', { v: 2 });
  assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).pid, process.pid, 'the running holder is still the holder');
  // The lock is deleted and written again by another program. On most disks the new file gets the old file number,
  // so only reading it shows the change — which the holder does on every beat.
  const theirs = JSON.stringify({ pid: process.pid, host: 'x', boot: 'b', ns: 'n', start: '1', nonce: 'someone-else', beat: 30 });
  fs.rmSync(lock); fs.writeFileSync(lock, theirs);
  await sleep(300);
  await assert.rejects(() => db.put('x', '3', { v: 3 }), (e) => e.code === 'STORE_LOCK_LOST');
  await db.close();
  assert.equal(fs.readFileSync(lock, 'utf8'), theirs, 'and it leaves the other lock alone');
  assert.deepEqual(lines(path.join(dir, 'x.jsonl')).map((l) => JSON.parse(l).id), ['1', '2'], 'nothing was written after the folder changed hands');
  fs.rmSync(lock);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createFileDb } from '../src/db/file.js';
import { createPgDb } from '../src/db/postgres.js';
import { tmpDir } from '../src/db/index.js';

const adapters = [['file', async () => createFileDb({ dir: tmpDir() })]];
if (process.env.TEST_DATABASE_URL) {
  adapters.push(['postgres', async () => createPgDb({ url: process.env.TEST_DATABASE_URL, schema: 'voice_test_' + Math.random().toString(36).slice(2, 8) })]);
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
}

test('db[file]: journal survives restart, tombstones and torn tail line', async () => {
  const dir = tmpDir();
  const a = createFileDb({ dir });
  await a.put('x', '1', { v: 1 }); await a.put('x', '2', { v: 2 }); await a.del('x', '1'); await a.put('x', '2', { v: 3 });
  await a.counter('c'); await a.counter('c');
  const fs = await import('node:fs');
  fs.appendFileSync(`${dir}/x.jsonl`, '{"id":"3","doc":{"v":'); // simulate a crash mid-write
  const b = createFileDb({ dir });
  assert.equal(await b.get('x', '1'), null);
  assert.equal((await b.get('x', '2')).v, 3);
  assert.equal(await b.counter('c'), 3, 'counter persisted');
});

test('db: rejects unsafe collection / schema names', async () => {
  const db = createFileDb({ dir: tmpDir() });
  await assert.rejects(() => db.get('../etc', 'x'));
  await assert.rejects(() => createPgDb({ url: 'postgres://x', schema: 'a;drop table x' }));
});

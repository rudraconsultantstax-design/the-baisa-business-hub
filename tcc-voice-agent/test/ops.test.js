// Alerts that reach the team, a backup that can really be put back, and the set-up checklist.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { boot, db, ADMIN, testSchema, dropSchema } from './helpers.js';
import { initDb, tmpDir } from '../src/db/index.js';
import { resetRateLimits } from '../src/middleware.js';
import * as backup from '../src/services/backup.js';
import * as setup from '../src/services/setup.js';
import { eraseSubject, exportSubject } from '../src/services/privacy.js';
import { ENGINES } from '../src/engines/index.js';
import { notifyTeam, sent } from '../src/integrations/notify.js';
import { runOnce } from '../src/services/scheduler.js';
import { hasConsent, isSuppressed } from '../src/services/compliance.js';
import { hmac } from '../src/util/ids.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PG_URL = process.env.TEST_DATABASE_URL;
const KEY = 'k'.repeat(20) + '-backup-test-key-0123456789';
const withEnv = async (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const set = (o) => { for (const [k, v] of Object.entries(o)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  set(vars);
  try { return await fn(); } finally { set(old); }
};
const scratch = (t) => { const d = tmpDir('tcc-ops-'); fs.mkdirSync(d, { recursive: true }); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

// ---------------------------------------------------------------- backup
// An empty store of one kind, open until the next one is opened. Both kinds when the run has a Postgres.
const KINDS = PG_URL ? ['file', 'postgres'] : ['file'];
async function fresh(t, kind) {
  if (kind === 'file') { const dir = tmpDir('tcc-ops-store-'); t.after(async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); }); const again = () => initDb({ kind, dir }); await again(); return again; }
  const schema = testSchema('ops'); t.after(async () => { await db.close(); await dropSchema(schema); }); const again = () => initDb({ kind, url: PG_URL, schema }); await again(); return again;
}
// Everything a store holds, in one comparable value. Order does not count: neither store promises one.
async function everything() {
  const out = {};
  for await (const r of db.dump()) out[r.counter !== undefined ? `#${r.counter}` : `${r.coll}/${r.id}`] = r.counter !== undefined ? r.value : r.doc;
  return out;
}
async function fill() {
  await db.put('clients', 'tcc', { id: 'tcc', name: 'The Consulting Crew', internal: true, profile: { faqs: [{ q: 'प्रश्न?', a: 'उत्तर — "yes"\nsecond line' }], hours: null } });
  for (let i = 0; i < 450; i++) await db.put('calls', `bolna:c${i}`, { clientId: 'tcc', n: i, at: new Date(1.7e12 + i * 1000).toISOString(), transcript: `user: नमस्ते ${i} 😀\n`.repeat(i % 40), cost: i / 7 });
  await db.put('suppression', 'tcc:+919812300001', { number: '+919812300001', at: '2026-12-01T00:00:00.000Z', reason: 'opt_out' });
  await db.put('invoices', 'tcc:2026-11', { number: 'TCC/26-27/0003', status: 'issued' });
  await db.put('jobs', 'empty', {});
  await db.put('leads', 'gone', { a: 1 }); await db.del('leads', 'gone');
  for (let i = 0; i < 3; i++) await db.counter('invoice:26-27');
  await db.counter('other');
}

for (const from of KINDS) for (const to of KINDS) {
  test(`backup: everything in a ${from} store comes back in a ${to} store, record by record`, async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
    const file = path.join(scratch(t), 'one.tccbackup');
    await fresh(t, from); await fill();
    const was = await everything(), made = await backup.saveBackup(file);
    assert.equal(made.records, 454); assert.equal(made.counters, 2); assert.equal(made.bytes, fs.statSync(file).size);
    const raw = fs.readFileSync(file);
    assert.equal(raw.toString('latin1', 0, 8), 'TCCBAK01');
    assert.ok(!raw.includes('Consulting') && !raw.includes('clients'), 'nothing in the file can be read without the key');

    const seen = await backup.checkBackup(file);
    assert.deepEqual([seen.docs.calls, seen.docs.clients, seen.counters, seen.store], [450, 1, { 'invoice:26-27': 3, other: 1 }, from]);

    const reopen = await fresh(t, to);
    const done = await backup.restoreBackup(file);
    assert.deepEqual([done.docs.calls, done.counters, done.before, done.raised], [450, 2, null, {}]);
    assert.deepEqual(await everything(), was);
    await reopen(); // and it is on disk, not only in memory
    assert.deepEqual(await everything(), was);
    assert.equal(await db.counter('invoice:26-27'), 4, 'the next invoice number follows the last one used');
    assert.equal((await db.list('calls', { limit: 1 }))[0].n, 449);
    assert.deepEqual(await db.problems(), []);
  }));
}

for (const kind of KINDS) {
  test(`backup: a wrong key, a cut-off file and a changed byte are refused in plain words, and the ${kind} store stays as it was`, async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
    const dir = scratch(t), good = path.join(dir, 'good'), bad = path.join(dir, 'bad');
    await fresh(t, kind); await fill(); await backup.saveBackup(good);
    await fresh(t, kind); await db.put('clients', 'here', { name: 'Already here' });
    const was = await everything(), raw = fs.readFileSync(good);
    const refused = async (bytes, says) => {
      fs.writeFileSync(bad, bytes);
      for (const run of [() => backup.checkBackup(bad), () => backup.restoreBackup(bad, { force: true })]) {
        await assert.rejects(run, (e) => { assert.equal(e.code, 'BACKUP'); assert.match(e.message, says); assert.doesNotMatch(e.message, /zlib|gcm|authenticate|undefined|Unexpected|JSON/i); return true; });
      }
      // The check comes first, so nothing is staged either. The storage call itself holds on its own as well:
      await assert.rejects(db.restore(backup.readBackup(bad), { force: true }), says);
      assert.deepEqual(await everything(), was);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['bad', 'good'], 'no half-made files are left behind');
    };
    const flip = (at) => { const b = Buffer.from(raw); b[at] ^= 1; return b; };
    await withEnv({ BACKUP_KEY: 'another-key-that-is-long-enough-0000' }, () => refused(raw, /made with another BACKUP_KEY/));
    for (const keep of [raw.length - 1, raw.length - 16, Math.floor(raw.length / 2), 60, 44, 30]) await refused(raw.subarray(0, keep), /damaged or not complete/);
    for (const at of [16, 28, 40, Math.floor(raw.length / 2), raw.length - 17, raw.length - 1]) await refused(flip(at), /damaged or not complete/);
    await refused(Buffer.concat([raw, Buffer.from('x')]), /damaged or not complete/);
    await refused(Buffer.from('PK not a backup at all, but long enough to look at'), /is not a backup made by this app/);
    await refused(Buffer.alloc(0), /is not a backup made by this app/);
    await refused(Buffer.concat([Buffer.from('TCCBAK02'), raw.subarray(8)]), /newer version of this app/);
    await assert.rejects(backup.checkBackup(path.join(dir, 'nowhere')), /There is no file at/);
  }));

  test(`backup: what was erased, blocked or replaced since then does not come back (${kind})`, async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
    const dir = scratch(t), file = path.join(dir, 'old'), A = '+919812300021', B = '+919812300022';
    await fresh(t, kind);
    await db.put('clients', 'shop', { name: 'Shop', apiKeyHash: 'old-key', apiKeyHint: 'aaaa', eventSecret: 'old-secret', at: '2026-12-01T00:00:00.000Z' });
    await db.put('clients', 'own', { name: 'Own', internal: true, apiKeyHash: 'same', at: '2026-12-01T00:00:00.000Z' });
    for (const [n, id] of [[A, 'a'], [B, 'b']]) {
      await db.put('calls', `bolna:${id}`, { clientId: 'shop', callId: id, customer: n, transcript: `user: words of ${id}`, at: '2026-12-02T00:00:00.000Z' }); await db.put('leads', `shop:${n}`, { clientId: 'shop', number: n });
      await db.put('campaign_contacts', `k:${id}`, { clientId: 'shop', to: n }); await db.put('outbox', `e:${id}`, { clientId: 'shop', number: n, body: '{}', state: 'waiting' }); await db.put('site_leads', `s:${id}`, { phone: n });
      await db.put('consent', `c:${id}`, { clientId: 'shop', number: n, purpose: 'marketing' }); await db.put('bookings', `shop:d:${id}`, { clientId: 'shop', number: n, reason: `words of ${id}` });
    }
    await db.patch('clients', 'shop', { diary: { on: true, kind: 'own', feedNo: 1, slotMinutes: 20 } });
    await backup.saveBackup(file, new Date(Date.now() - 60000));
    await eraseSubject('shop', A); await eraseSubject('own', B); // B is erased for another client only: the shop keeps it
    await db.patch('clients', 'shop', { apiKeyHash: 'new-key', apiKeyHint: 'bbbb', eventSecret: 'new-secret', diary: { on: true, kind: 'own', feedNo: 3, slotMinutes: 45 } });
    await db.put('dial_slots', `shop:${B}:1`, { clientId: 'shop', to: B });
    const done = await backup.restoreBackup(file, { force: true }), all = await everything(), text = JSON.stringify({ ...all, 'site_leads/s:a': null });
    assert.ok(!text.includes(A) && !text.includes('words of a'), 'the erased person is nowhere'); assert.ok(all['calls/bolna:b'] && all[`leads/shop:${B}`] && all['outbox/e:b'] && all['bookings/shop:d:b']);
    assert.equal(all['site_leads/s:b'], undefined, 'the website enquiry belongs to the own account, where B was erased'); assert.ok(all['site_leads/s:a']);
    const c = await db.get('clients', 'shop'); assert.deepEqual([c.apiKeyHash, c.apiKeyHint, c.eventSecret], ['new-key', 'bbbb', 'new-secret'], 'a key that had leaked does not work again'); assert.deepEqual([c.diary.feedNo, c.diary.slotMinutes], [3, 20], 'nor does a calendar address, and the settings are the backup\'s');
    assert.deepEqual([done.erased, done.keys, done.compared], [2, ['Shop'], true]); assert.ok(all[`dial_slots/shop:${B}:1`], 'and the calls of today still count');
    assert.equal((await db.list('audit', { where: { action: 'privacy.erase' } })).length, 2, 'the next restore knows it too');
    assert.ok(!JSON.stringify(await db.list('audit')).includes(A.slice(7)), 'the log names nobody');
  }));

  test(`backup: on a new server the keys of the backup count, not those the server made for itself (${kind})`, async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
    const dir = scratch(t), file = path.join(dir, 'moved'), own = (keys, at) => db.put('clients', 'own', { name: 'Own', internal: true, ...keys, at });
    await fresh(t, kind); await own({ apiKeyHash: 'mine', eventSecret: 'known-to-n8n' }, '2026-12-01T00:00:00.000Z'); await backup.saveBackup(file, new Date(Date.now() - 60000));
    await fresh(t, kind); await own({ apiKeyHash: 'made-on-first-start', eventSecret: 'nobody-knows-it' }, new Date().toISOString());
    const done = await backup.restoreBackup(file, { force: true }), c = await db.get('clients', 'own');
    assert.deepEqual([c.apiKeyHash, c.eventSecret, done.keys, done.compared], ['mine', 'known-to-n8n', [], false], 'and the command then says what has to be done again by hand');
  }));

  test(`backup: a ${kind} store that is not empty is replaced only with --force, after saving what was there`, async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
    const dir = scratch(t), file = path.join(dir, 'old');
    await fresh(t, kind); await fill(); await backup.saveBackup(file); const old = await everything();
    // Since that backup: a new call, a person who asked not to be called, consent taken back, two more invoices.
    await db.put('calls', 'bolna:new', { clientId: 'tcc' }); await db.del('calls', 'bolna:c1');
    await db.put('suppression', 'tcc:+919812300002', { number: '+919812300002' });
    await db.patch('suppression', 'tcc:+919812300001', { reason: 'asked again' });
    await db.put('consent', 'w1', { withdrawn: true });
    await db.counter('invoice:26-27'); await db.counter('invoice:26-27');
    const now = await everything();
    await assert.rejects(backup.restoreBackup(file), (e) => { assert.match(e.message, /not empty, so nothing was changed.*450 calls.*--force/s); return true; });
    assert.deepEqual(await everything(), now);

    const done = await backup.restoreBackup(file, { force: true });
    assert.deepEqual(done.kept, { suppression: 2, consent: 1 }); assert.equal(done.replaced.docs.calls, 450);
    const got = await everything();
    assert.deepEqual(got, { ...old, 'suppression/tcc:+919812300001': now['suppression/tcc:+919812300001'], 'suppression/tcc:+919812300002': now['suppression/tcc:+919812300002'], 'consent/w1': now['consent/w1'], '#invoice:26-27': 5 },
      'the backup, plus what may not be forgotten: do-not-call requests, consent taken back, and invoice numbers already used');
    // And back again, from the file that was made on the way.
    assert.match(path.basename(done.before), /^before-restore-\d{8}-\d{6}\.tccbackup$/);
    await fresh(t, kind); await backup.restoreBackup(done.before);
    assert.deepEqual(await everything(), now);
  }));

  test(`backup: put into an older ${kind} copy of the data, the later word on not being called counts, whichever side has it`, async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
    const dir = scratch(t), file = path.join(dir, 'newer'), N = '+919812300009', later = '2026-12-20T00:00:00.000Z', early = '2026-12-01T00:00:00.000Z';
    // The backup knows that consent was taken back; the copy it is put into still has it as given.
    await fresh(t, kind);
    await db.put('consent', 'cns_1', { clientId: 'tcc', number: N, purpose: 'marketing', at: '2026-12-05T00:00:00.000Z', revokedAt: later }); await db.put('consent', 'wd_1', { clientId: 'tcc', number: N, purpose: 'withdrawal', at: later, revokedAt: later });
    await db.put('suppression', `tcc:${N}`, { clientId: 'tcc', number: N, at: later, reason: 'opt_out' }); await db.put('suppression', 'tcc:+919812300008', { clientId: 'tcc', number: '+919812300008', at: early, reason: 'opt_out' });
    await backup.saveBackup(file); const newer = await everything();
    await fresh(t, kind);
    await db.put('consent', 'cns_1', { clientId: 'tcc', number: N, purpose: 'marketing', at: '2026-12-05T00:00:00.000Z' }); await db.put('consent', 'wd_1', { clientId: 'tcc', number: N, purpose: 'withdrawal', at: early, revokedAt: early });
    await db.put('suppression', `tcc:${N}`, { clientId: 'tcc', number: N, at: early, expiresAt: '2026-12-08T00:00:00.000Z' }); await db.put('suppression', 'tcc:+919812300008', { clientId: 'tcc', number: '+919812300008', at: later, reason: 'asked again' });
    const kept = { 'suppression/tcc:+919812300008': (await everything())['suppression/tcc:+919812300008'] };
    const done = await backup.restoreBackup(file, { force: true });
    assert.deepEqual(await everything(), { ...newer, ...kept });
    assert.deepEqual([done.docs, done.kept], [{ consent: 2, suppression: 1 }, { suppression: 1 }], 'and the report counts each record once, where it came from');
    assert.equal(await hasConsent('tcc', N), false); assert.equal(await isSuppressed('tcc', N), true);
  }));

  test(`backup: a campaign that was running comes back paused in a ${kind} store, because the backup does not know who was called since`, async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
    const file = path.join(scratch(t), 'running');
    await fresh(t, 'file'); for (const status of ['running', 'draft', 'completed', 'paused']) await db.put('campaigns', status, { id: status, clientId: 'tcc', name: `The ${status} one`, status });
    await backup.saveBackup(file); const was = await everything();
    await fresh(t, kind); const done = await backup.restoreBackup(file, { now: new Date('2026-12-24T05:00:00.000Z') });
    assert.deepEqual(done.paused, ['The running one']);
    assert.deepEqual(await everything(), { ...was, 'campaigns/running': { ...was['campaigns/running'], status: 'paused', pausedAt: '2026-12-24T05:00:00.000Z' } });
  }));

  test(`backup: text that an earlier version still let into its files does not stop a restore into a ${kind} store`, async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
    const dir = scratch(t), file = path.join(dir, 'odd'), data = path.join(dir, 'data');
    fs.mkdirSync(data); fs.writeFileSync(path.join(data, 'calls.jsonl'), '{"id":"c\\u0000 1","doc":{"clientId":"tcc","transcript":"a\\u0000b \\ud83d"}}\n');
    await initDb({ kind: 'file', dir: data }); await backup.saveBackup(file);
    await fresh(t, kind); await backup.restoreBackup(file);
    assert.deepEqual(await everything(), { 'calls/c 1': { clientId: 'tcc', transcript: 'ab \ufffd' } });
  }));

  test(`backup: numbers used on invoices are never given out again, even when the ${kind} counter in the backup is behind`, async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
    const file = path.join(scratch(t), 'behind');
    await fresh(t, 'file'); await db.put('invoices', 'a', { number: 'TCC/26-27/0041' }); await db.put('invoices', 'b', { number: 'TCC/25-26/0007' }); await db.counter('invoice:26-27');
    await backup.saveBackup(file);
    await fresh(t, kind);
    assert.deepEqual((await backup.restoreBackup(file)).raised, { 'invoice:26-27': 41, 'invoice:25-26': 7 });
    assert.equal(await db.counter('invoice:26-27'), 42); assert.equal(await db.counter('invoice:25-26'), 8);
  }));

  test(`backup: the ${kind} store is read at one moment, whatever is written while a slow reader takes the file`, async (t) => {
    await fresh(t, kind); await fill();
    const was = await everything(), got = {};
    let n = 0;
    for await (const r of db.dump()) {
      if (n++ === 10) { await db.put('calls', 'bolna:late', { late: true }); await db.del('calls', 'bolna:c400'); await db.patch('calls', 'bolna:c399', { changed: true }); await db.counter('other'); }
      got[r.counter !== undefined ? `#${r.counter}` : `${r.coll}/${r.id}`] = r.counter !== undefined ? r.value : r.doc;
    }
    assert.deepEqual(got, was);
    for await (const r of db.dump()) { assert.ok(r); break; } // a reader that goes away half-way leaves nothing locked
    await db.put('calls', 'bolna:after', { ok: true });
    assert.equal((await db.tally()).docs.calls, 451);
  });
}

test('GET /backup: header token only, never without a proper key, one line in the activity log, and the last one is remembered', async (t) => {
  const env = await boot({ seedData: false }); t.after(env.close); await fill();
  const get = (headers = {}, method = 'GET') => { resetRateLimits(); return fetch(`${env.base}/backup`, { method, headers }); };
  await withEnv({ BACKUP_KEY: undefined }, async () => { const r = await get(); assert.equal(r.status, 503); assert.match((await r.json()).error, /Set BACKUP_KEY/); });
  await withEnv({ BACKUP_KEY: 'x'.repeat(31) }, async () => { const r = await get(); assert.equal(r.status, 503); assert.match((await r.json()).error, /shorter than 32/); });
  await withEnv({ BACKUP_KEY: KEY }, async () => {
    const token = backup.backupToken(), auth = { authorization: `Bearer ${token}` };
    assert.match(token, /^[0-9a-f]{64}$/); assert.ok(!KEY.includes(token));
    for (const headers of [{}, { authorization: 'Bearer nope' }, { authorization: token }, { authorization: `Bearer ${KEY}` }, { 'x-api-key': token }, ADMIN, { authorization: 'Bearer admin-test-key' }]) {
      const r = await get(headers); assert.equal(r.status, 401, JSON.stringify(headers)); assert.match((await r.json()).error, /backup:token/);
    }
    resetRateLimits(); assert.equal((await env.get(`/backup?token=${token}`)).status, 401, 'a token in the address opens nothing');
    assert.equal((await env.get('/api/admin/overview', auth)).status, 401, 'and the backup token opens nothing else');
    const probe = await get(auth, 'HEAD'); assert.equal(probe.status, 200); assert.equal(await backup.lastBackup(), null, 'asking whether it is there is not fetching it');

    const was = await everything(), r = await get(auth), body = Buffer.from(await r.arrayBuffer());
    assert.equal(r.status, 200); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.match(r.headers.get('content-disposition'), /^attachment; filename="tcc-voice-\d{8}-\d{4}\.tccbackup"$/);
    const file = path.join(scratch(t), 'fetched'); fs.writeFileSync(file, body);
    await until(async () => (await backup.lastBackup())?.bytes === body.length);
    await until(async () => (await db.count('audit', { action: 'backup.download' })) === 1);
    assert.deepEqual((await db.list('audit', { where: { action: 'backup.download' } })).map((a) => [a.actor, a.detail]), [['backup', { complete: true, bytes: body.length, records: 454 }]]);
    assert.ok(!JSON.stringify(await everything()).includes(token), 'the token is stored nowhere');
    const kept = {}; for await (const x of backup.readBackup(file)) kept[x.counter !== undefined ? `#${x.counter}` : `${x.coll}/${x.id}`] = x.counter !== undefined ? x.value : x.doc;
    assert.deepEqual(kept, was);
    // Whoever knows only the token cannot open the file.
    await withEnv({ BACKUP_KEY: token }, () => assert.rejects(backup.checkBackup(file), /another BACKUP_KEY/));
    resetRateLimits();
    const many = []; for (let i = 0; i < 8; i++) many.push((await fetch(`${env.base}/backup`)).status);
    assert.deepEqual(many, [401, 401, 401, 401, 401, 401, 429, 429], 'guessing is held down');
  });
});

test('GET /backup: a download that is broken off is no backup, and the next one works', async (t) => withEnv({ BACKUP_KEY: KEY }, async () => {
  const env = await boot({ seedData: false }); t.after(env.close); resetRateLimits();
  const noise = () => crypto.randomBytes(30000).toString('base64'); // does not shrink, so the pipe fills up
  for (let i = 0; i < 400; i++) await db.put('calls', `c${i}`, { transcript: noise() });
  const headers = { authorization: `Bearer ${backup.backupToken()}` };
  await new Promise((done) => { const req = http.get(`${env.base}/backup`, { headers }, (res) => { res.once('data', async () => { res.pause(); assert.equal((await fetch(`${env.base}/backup`, { headers })).status, 409); req.destroy(); done(); }); }); req.on('error', () => {}); });
  await until(async () => (await db.count('audit', { action: 'backup.download' })) === 1);
  assert.equal((await db.list('audit', { where: { action: 'backup.download' } }))[0].detail.complete, false);
  assert.equal(await backup.lastBackup(), null);
  const again = await fetch(`${env.base}/backup`, { headers }); assert.equal(again.status, 200);
  const file = path.join(scratch(t), 'again'); fs.writeFileSync(file, Buffer.from(await again.arrayBuffer()));
  assert.equal((await backup.checkBackup(file)).docs.calls, 400);
}));

test('backup on the command line: token, save, check and restore say in plain words what they did', async (t) => {
  const dir = scratch(t), file = path.join(dir, 'b.tccbackup'), data = path.join(dir, 'a'), other = path.join(dir, 'b');
  const cli = (args, extra = {}) => { const r = spawnSync(process.execPath, ['src/cli.js', ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATA_DIR: data, DATABASE_URL: '', DRY_RUN: 'true', SEED_DEMO: 'false', BACKUP_KEY: KEY, ...extra } }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  assert.equal(cli(['clients']).code, 0);
  assert.deepEqual([cli(['backup:token']).code, cli(['backup:token']).out], [0, await withEnv({ BACKUP_KEY: KEY }, () => `${backup.backupToken()}\n`)], 'nothing but the token, so that a script can use it');
  assert.deepEqual([cli(['backup:token'], { BACKUP_KEY: '' }).code, cli(['backup:save', file], { BACKUP_KEY: 'short' }).code, fs.existsSync(file)], [1, 1, false]);
  const saved = cli(['backup:save', file]); assert.equal(saved.code, 0, saved.err); assert.match(saved.out, /^Saved \d+ records and 0 counters to .*encrypted/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const twice = cli(['backup:save', file]); assert.equal(twice.code, 1); assert.match(twice.err, /already a file/);
  const seen = cli(['backup:check', file]); assert.equal(seen.code, 0); assert.match(seen.out, /This backup is complete/); assert.match(seen.out, /1\s+client accounts/);
  assert.match(cli(['backup:check', file], { BACKUP_KEY: 'z'.repeat(40) }).err, /made with another BACKUP_KEY/);
  const full = cli(['backup:restore', file]); assert.equal(full.code, 1); assert.match(full.err, /^Storage is not empty, so nothing was changed\. It holds .*1 client account/m); assert.doesNotMatch(full.err, /at .*\.js/);
  // A new machine: storage is empty, and the command does not fill it by itself before looking.
  const back = cli(['backup:restore', file], { DATA_DIR: other }); assert.equal(back.code, 0, back.err); assert.match(back.out, /Put back the backup made on .*India time.*\n.*client accounts/s); assert.match(back.out, /restart it now/);
  assert.match(cli(['clients'], { DATA_DIR: other }).out, /^tcc /m);
  const forced = cli(['backup:restore', file, '--force'], { DATA_DIR: other }); assert.equal(forced.code, 0, forced.err); assert.match(forced.out, /was first saved to .*before-restore-/);
  fs.mkdirSync(path.join(dir, 'c')); fs.writeFileSync(path.join(dir, 'c', 'campaigns.jsonl'), '{"id":"cmp1","doc":{"id":"cmp1","clientId":"tcc","name":"Diwali offer","status":"running"}}\n');
  const run = path.join(dir, 'run.tccbackup'); assert.equal(cli(['backup:save', run], { DATA_DIR: path.join(dir, 'c') }).code, 0);
  assert.match(cli(['backup:restore', run], { DATA_DIR: path.join(dir, 'd') }).out, /was running when the backup was made, and is paused now: "Diwali offer"\. .*rung again/);
  assert.equal(cli(['backup:restore']).code, 1);
});

// ---------------------------------------------------------------- alerts
// What the outside world was sent, answered by `reply(url, options)`; nothing leaves this machine.
async function outside(reply, fn) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, opt = {}) => {
    if (String(url).startsWith('http://127.0.0.1')) return real(url, opt);
    calls.push({ url: String(url), headers: opt.headers || {}, raw: opt.body, body: opt.body ? JSON.parse(opt.body) : null });
    const r = await reply(String(url), opt); return r instanceof Response ? r : new Response(JSON.stringify(r?.body ?? {}), { status: r?.status ?? 200 });
  };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}
// Everything printed while `fn` runs, with logging switched on.
async function printed(fn) {
  const real = { log: console.log, error: console.error, warn: console.warn }; let text = '';
  for (const k of Object.keys(real)) console[k] = (...a) => { text += a.map(String).join(' ') + '\n'; };
  try { await withEnv({ LOG_LEVEL: 'info' }, fn); } finally { Object.assign(console, real); }
  return text;
}
const until = async (ok) => { for (let i = 0; i < 200; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail('it did not happen'); };
const TOKEN = '123456789:AAF-secret_bot-token', LIVE = { DRY_RUN: 'false', PUBLIC_BASE_URL: 'https://voice.example.in', TEAM_ALERT_URL: 'https://hooks.example.in/webhook/secret-path', TEAM_ALERT_KEY: 'alert-key-1', TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '-100200', SLACK_WEBHOOK_URL: 'https://hooks.slack.example/T0/secret', ESCALATION_WHATSAPP: undefined, INTERAKT_TPL_TEAM_ALERT: undefined };

test('alerts: each channel gets the message, signed for your own address, with who, what and where to look', async (t) => {
  const env = await boot(); t.after(env.close);
  await withEnv(LIVE, () => outside(() => ({}), async (calls) => {
    const r = await notifyTeam('Acme: callback needed <now>', { clientId: 'tcc', callId: 'c1', name: 'Ravi', summary: 'Wants a call\nabout GST', practice: true });
    assert.deepEqual([r.delivered.sort(), r.failed], [['slack', 'telegram', 'webhook'], []]);
    const by = (host) => calls.find((c) => c.url.includes(host));
    const text = 'Acme: callback needed <now>\nName: Ravi\nSummary: Wants a call about GST\nConsole: https://voice.example.in/admin';
    const hook = by('hooks.example.in'), { at, ...rest } = hook.body;
    assert.deepEqual(rest, { text, clientId: 'tcc', callId: 'c1', name: 'Ravi', summary: 'Wants a call\nabout GST', practice: true }); assert.ok(Date.parse(at));
    assert.equal(hook.headers.Authorization, 'Bearer alert-key-1'); assert.equal(hook.headers['X-TCC-Signature'], `sha256=${hmac('alert-key-1', hook.raw)}`);
    assert.equal(by('telegram').url, `https://api.telegram.org/bot${TOKEN}/sendMessage`); assert.deepEqual(by('telegram').body, { chat_id: '-100200', text, disable_web_page_preview: true });
    assert.match(by('slack').body.text, /&lt;now&gt;/);
    assert.ok((await db.get('jobs', 'alerts:telegram')).deliveredAt);

    calls.length = 0; await notifyTeam('No details known', { month: '2026-11' });
    assert.deepEqual(by('hooks.example.in').body, { ...by('hooks.example.in').body, clientId: null, callId: null, name: null, summary: null, practice: false }); assert.equal(by('telegram').body.text, 'No details known\nConsole: https://voice.example.in/admin');
    calls.length = 0; await notifyTeam('x'.repeat(9000), { name: 'n'.repeat(500), summary: 's'.repeat(9000) });
    assert.ok(by('telegram').body.text.length <= 4096); assert.match(by('telegram').body.text, /\/admin$/, 'a long story is cut, the link is not');
    // Without a key nothing is signed and no empty key is sent.
    calls.length = 0; await withEnv({ TEAM_ALERT_KEY: undefined }, () => notifyTeam('hello')); assert.deepEqual(Object.keys(by('hooks.example.in').headers), ['Content-Type']);
    // In a dry run nothing leaves.
    calls.length = 0; assert.equal((await withEnv({ DRY_RUN: 'true' }, () => notifyTeam('dry'))).logged, true); assert.equal(calls.length, 0); assert.equal(sent.at(-1).message, 'dry');
  }));
});

test('alerts: a channel that fails holds up no other, never throws, and no secret address or token is ever printed or returned', async (t) => {
  const env = await boot(); t.after(env.close);
  const cases = [
    [() => ({ status: 401, body: { description: TOKEN } }), /bot token is not accepted/], [() => ({ status: 404 }), /bot token is not accepted/], [() => ({ status: 400, body: { description: 'Bad Request: chat not found' } }), /press Start.*TELEGRAM_CHAT_ID/],
    [() => ({ status: 429 }), /too many messages/], [() => ({ status: 502 }), /problem of its own/], [(u) => { throw new TypeError(`Failed to parse URL from ${u}`); }, /could not be reached/], [(u) => { throw Object.assign(new Error(`timeout ${u}`), { name: 'TimeoutError' }); }, /did not answer in time/],
  ];
  for (const [answer, says] of cases) {
    let r;
    const text = await printed(() => withEnv(LIVE, () => outside((u, o) => (u.includes('slack') ? {} : answer(u, o)), async () => { r = await notifyTeam('look'); })));
    assert.deepEqual(r.delivered, ['slack']); assert.deepEqual(r.failed.map((f) => f.channel).sort(), ['telegram', 'webhook']);
    assert.match(r.failed.find((f) => f.channel === 'telegram').error, says);
    for (const secret of [TOKEN, 'AAF-secret', 'secret-path', 'alert-key-1', '/T0/secret']) assert.ok(!(text + JSON.stringify(r) + JSON.stringify(await db.list('jobs'))).includes(secret), `${secret} leaked for ${says}`);
  }
  // A token that would lead the request somewhere else is not used at all.
  await withEnv({ ...LIVE, TELEGRAM_BOT_TOKEN: '1:x/../../evil?' }, () => outside(() => ({}), async (calls) => { const r = await notifyTeam('x'); assert.match(r.failed[0].error, /not a bot token/); assert.ok(!calls.some((c) => c.url.includes('telegram'))); }));
});

test('alerts: an address that only passes on to another one did not take the alert, and the sentence says which address to set', async (t) => {
  const env = await boot(); t.after(env.close);
  const got = [], server = http.createServer((q, r) => { q.resume().on('end', () => { got.push(`${q.method} ${q.url}`); const [, code] = /^\/(\d+)$/.exec(q.url) || []; r.writeHead(code ? Number(code) : 200, code ? { Location: '/elsewhere' } : {}); r.end(); }); }).listen(0);
  await new Promise((ok) => server.once('listening', ok)); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`, tell = (url) => withEnv({ ...LIVE, SLACK_WEBHOOK_URL: undefined, TELEGRAM_BOT_TOKEN: undefined, TEAM_ALERT_URL: url }, () => notifyTeam('look'));
  for (const code of [301, 302, 303, 307, 308]) {
    got.length = 0; const r = await tell(`${base}/${code}`);
    assert.deepEqual([r.delivered, got], [[], [`POST /${code}`]], `${code}: the message and its key go to the address that was set, and nowhere else`);
    assert.match(r.failed[0].error, /^Your alert address passes on to another address, and the message got lost on the way\. Set TEAM_ALERT_URL to the final address/);
  }
  assert.deepEqual((await tell(`${base}/ok`)).delivered, ['webhook']);
  // Google's script addresses take the message first and answer with "the reply is over there".
  await withEnv({ ...LIVE, SLACK_WEBHOOK_URL: undefined, TELEGRAM_BOT_TOKEN: undefined, TEAM_ALERT_URL: 'https://script.google.com/macros/s/abc/exec' }, () => outside(() => ({ status: 302 }), async (calls) => { assert.deepEqual((await notifyTeam('look')).delivered, ['webhook']); assert.equal(calls.length, 1); }));
});

test('alerts: a cut never goes through the middle of a character, and a key that cannot be sent is named', async (t) => {
  const env = await boot(); t.after(env.close);
  for (const n of [896, 897, 898, 899, 2496, 2497, 2498, 2499, 2500]) await withEnv({ ...LIVE, ESCALATION_WHATSAPP: '+919812300077', INTERAKT_TPL_TEAM_ALERT: 'team_alert', INTERAKT_API_KEY: 'ik' }, () => outside(() => ({}), async (calls) => {
    await notifyTeam('x'.repeat(n) + '😀 and more', { name: 'n'.repeat(n % 5 + 115) + '😀😀😀', summary: 's'.repeat(n % 5 + 895) + '😀😀😀' });
    assert.equal(calls.length, 4); for (const c of calls) assert.doesNotMatch(c.raw, /\\ud[89a-f]/i, `${n}: ${c.url}`);
  }));
  for (const key of ['कुंजी', 'one\ntwo']) await withEnv({ ...LIVE, TEAM_ALERT_KEY: key }, () => outside(() => ({}), async (calls) => {
    const r = await notifyTeam('look'); assert.deepEqual(r.failed.map((f) => f.channel), ['webhook']); assert.match(r.failed[0].error, /TEAM_ALERT_KEY may hold only English letters, digits and signs, on one line/); assert.ok(!r.failed[0].error.includes(key)); assert.ok(!calls.some((c) => c.url.includes('hooks.example.in')));
  }));
});

test('POST /api/admin/alerts/test: goes to every channel even in a dry run, and says for each whether it arrived', async (t) => {
  const env = await boot(); t.after(env.close); resetRateLimits();
  const post = (h = ADMIN) => { resetRateLimits(); return env.post('/api/admin/alerts/test', {}, h); };
  assert.equal((await post({})).status, 401); assert.equal((await post({ 'x-api-key': 'tcck_wrong' })).status, 401);
  const none = await post(); assert.equal(none.status, 400); assert.match(none.json.error, /No alert channel is set up yet/);
  await withEnv({ ...LIVE, DRY_RUN: 'true', ESCALATION_WHATSAPP: '+919812300077', INTERAKT_TPL_TEAM_ALERT: 'team_alert', INTERAKT_API_KEY: 'ik' }, () => outside((u) => (u.includes('telegram') ? { status: 403 } : {}), async (calls) => {
    const r = await post(); assert.equal(r.status, 200); assert.equal(r.json.ok, false); assert.equal(calls.filter((c) => c.url.includes('interakt')).length, 1);
    assert.deepEqual(r.json.channels.map((c) => [c.channel, c.delivered]), [['slack', true], ['whatsapp', true], ['webhook', true], ['telegram', false]]);
    assert.match(r.json.channels[3].error, /press Start/); assert.ok(!r.text.includes(TOKEN));
    const [a] = await db.list('audit', { where: { action: 'alerts.test' } }); assert.deepEqual([a.actor, a.detail.failed], ['admin', ['telegram']]);
  }));
});

// ---------------------------------------------------------------- the checklist
const FACTS = { address: 'G-02, Vaishali Nagar', services: ['GST registration'], hours: 'Monday to Friday 10 to 7', escalationPhone: '+919812300088', faqs: Array.from({ length: 5 }, (_, i) => ({ q: `Question ${i}?`, a: `Answer ${i}.` })) };
const states = (r) => Object.fromEntries(r.items.map((i) => [i.key, i.state]));
// Stands in for the voice engine's own account() (the engine module's namespace cannot be written to).
const withAccount = async (answer, fn) => { const real = ENGINES.bolna; let asked = 0; ENGINES.bolna = { ...real, isDry: real.isDry, account: async () => { asked++; if (answer instanceof Error) throw answer; return answer; } }; setup.forgetAccount(); try { return await fn(() => asked); } finally { ENGINES.bolna = real; setup.forgetAccount(); } };

test('GET /api/admin/setup: a new installation says what is left, in full sentences and without a single secret', async (t) => {
  const env = await boot(); t.after(env.close); resetRateLimits();
  assert.equal((await env.get('/api/admin/setup')).status, 401);
  const { json: r } = await env.get('/api/admin/setup', ADMIN);
  assert.equal(r.total, 16); assert.equal(r.items.length, 16); assert.equal(r.done, r.items.filter((i) => i.state === 'done').length);
  assert.deepEqual(states(r), { address: 'todo', storage: 'done', engine: 'todo', live: 'todo', assistants: 'waiting', number: 'todo', facts: 'todo', practice: 'todo', alerts: 'todo', client_messages: 'todo', backup: 'todo', gstin: 'done', contact: 'todo', declared: 'todo', sales: 'optional', first_call: 'waiting' });
  for (const i of r.items) {
    assert.deepEqual(Object.keys(i), ['key', 'title', 'state', 'detail', 'how', 'who']); assert.ok(['you', 'us'].includes(i.who)); assert.match(i.detail, /[.!]$/, i.key);
    if (i.state === 'done') assert.equal(i.how, ''); else assert.match(i.how, /\.$/, `${i.key} says what to do`);
  }
  const by = Object.fromEntries(r.items.map((i) => [i.key, i]));
  assert.match(by.number.how, /verify your own mobile once in Bolna, and calls to it work without a number/); assert.match(by.declared.detail, /reminders too.*treated as spam/); assert.match(by.declared.how, /declare your automated calls/);
  assert.match(by.facts.detail, /address.*only a sample.*person can be reached|address.*only a sample/s); assert.match(by.facts.detail, /5 more of the questions/);
});

test('the checklist follows the real state, entry by entry, up to all done', async (t) => {
  const env = await boot(); t.after(env.close);
  const keys = { BOLNA_API_KEY: 'bn-secret-key', AI_KEY: 'gsk_secret', BACKUP_KEY: KEY };
  await withEnv({ ...LIVE, ...keys, SLACK_WEBHOOK_URL: undefined, TEAM_ALERT_URL: undefined, TEAM_ALERT_KEY: undefined, BOLNA_FROM_NUMBER: '+911414000000' }, () => withAccount({ ok: true, balanceUsd: 7.6, maxCalls: 2 }, () => outside(() => ({}), async () => {
    const look = async (now) => { const r = await setup.checklist(now ? { now } : {}); return { ...r, s: states(r), by: Object.fromEntries(r.items.map((i) => [i.key, i])) }; };
    let r = await look();
    assert.deepEqual(r.s, { address: 'done', storage: 'done', engine: 'done', live: 'done', assistants: 'todo', number: 'done', facts: 'todo', practice: 'done', alerts: 'todo', client_messages: 'todo', backup: 'todo', gstin: 'done', contact: 'todo', declared: 'todo', sales: 'optional', first_call: 'waiting' });
    assert.match(r.by.engine.detail, /Credit left: \$7\.60.*trial account/); assert.match(r.by.alerts.detail, /set up for Telegram, but nothing has been delivered yet/);

    await db.patch('clients', 'tcc', { profile: { ...(await db.get('clients', 'tcc')).profile, ...FACTS } }); assert.equal((await look()).s.facts, 'done');
    await notifyTeam('hello'); r = await look(); assert.equal(r.s.alerts, 'done'); assert.match(r.by.alerts.detail, /They go to Telegram\. The last one arrived on/);
    await backup.noteBackup({ at: new Date().toISOString(), bytes: 1, records: 1 }); assert.equal((await look()).s.backup, 'done');
    r = await look(Date.now() + 49 * 3600000); assert.equal(r.s.backup, 'todo'); assert.match(r.by.backup.detail, /2 days ago/);
    const { buildAgentSpec, agentKeysFor } = await import('../src/verticals/index.js'), own = await db.get('clients', 'tcc');
    for (const key of agentKeysFor(own)) await db.put('agents', `tcc:${key}`, { clientId: 'tcc', key, engine: 'bolna', engineAgentId: `real-${key}`, version: 'older', spec: buildAgentSpec(own, key).name });
    r = await look(); assert.equal(r.s.assistants, 'todo'); assert.match(r.by.assistants.how, /Update assistants/);
    await db.put('calls', 'bolna:demo-tcc-1', { clientId: 'tcc', callId: 'demo-tcc-1', direction: 'inbound', status: 'completed', at: '2026-12-01T05:00:00.000Z' });
    await db.put('calls', 'bolna:p1', { clientId: 'tcc', callId: 'p1', practice: true, direction: 'inbound', status: 'completed', at: '2026-12-01T06:00:00.000Z' });
    await db.put('calls', 'bolna:x1', { clientId: 'demo-dental', callId: 'x1', direction: 'inbound', status: 'completed', at: '2026-12-01T07:00:00.000Z' });
    assert.equal((await look()).s.first_call, 'waiting', 'sample calls, practice calls and other clients do not count');
    await db.put('calls', 'bolna:r1', { clientId: 'tcc', callId: 'r1', direction: 'inbound', status: 'completed', at: '2026-12-02T06:00:00.000Z' });
    assert.equal((await look()).s.first_call, 'done'); await db.del('calls', 'bolna:r1'); assert.equal((await look()).s.first_call, 'done', 'once it has happened it has happened');
    await db.patch('clients', 'tcc', { dlt: { entityId: '110100', promoHeader: '140123' } }); r = await look(); assert.equal(r.s.sales, 'todo'); assert.match(r.by.sales.detail, /go out from \+911414000000, which is not of the 140 series/); assert.match(r.by.sales.how, /begins with \+91140/);
    await db.patch('clients', 'tcc', { fromNumber: '+911401234567' }); r = await look(); assert.equal(r.s.sales, 'done'); assert.match(r.by.sales.detail, /\(110100\) is saved\..*reminders go out from \+911401234567 too.*for sales calls only/);
    await db.patch('clients', 'tcc', { fromNumber: '+911414000000', salesNumber: '+911401234567' }); r = await look(); assert.equal(r.s.sales, 'done'); assert.match(r.by.sales.detail, /is saved\.$/);
    await db.patch('clients', 'tcc', { dlt: { entityId: '110100', promoHeader: '140123', declaredOn: '2026-12-28' } }); r = await look(); assert.equal(r.s.declared, 'done'); assert.match(r.by.declared.detail, /Declared on 28 December 2026\./);
    await withEnv({ SELLER_GSTIN: '' }, async () => assert.equal((await look()).s.gstin, 'todo'));
    const all = JSON.stringify(r); for (const secret of [...Object.values(keys), TOKEN]) assert.ok(!all.includes(secret), 'no key is ever shown');
  })));
});

test('the checklist asks for the messages a client relies on and for a way to reach the seller', async (t) => {
  const env = await boot(); t.after(env.close);
  const none = { CLIENT_MESSAGE_URL: undefined, INTERAKT_API_KEY: undefined, INTERAKT_TPL_CLIENT_CALL: undefined, INTERAKT_TPL_CLIENT_APPOINTMENT: undefined, INTERAKT_TPL_CLIENT_REPORT: undefined, SELLER_EMAIL: undefined, SELLER_PHONE: undefined };
  const look = async () => Object.fromEntries((await setup.checklist()).items.map((i) => [i.key, i]));
  await withEnv(none, async () => {
    let { client_messages: m, contact } = await look();
    assert.equal(m.state, 'todo'); assert.match(m.detail, /before your first client starts/); assert.match(m.how, /CLIENT_MESSAGE_URL.*INTERAKT_TPL_CLIENT_CALL/); assert.equal(contact.state, 'todo'); assert.match(contact.how, /SELLER_EMAIL and SELLER_PHONE/);
    // The other two alone are not enough: the one about a waiting caller is what a client relies on.
    await withEnv({ INTERAKT_API_KEY: 'ik', INTERAKT_TPL_CLIENT_REPORT: 'rep' }, async () => assert.equal((await look()).client_messages.state, 'todo'));
    await withEnv({ INTERAKT_API_KEY: 'ik', INTERAKT_TPL_CLIENT_CALL: 'call' }, async () => { m = (await look()).client_messages; assert.equal(m.state, 'done'); assert.match(m.detail, /no template yet for a new appointment and the report of the month/); });
    await withEnv({ CLIENT_MESSAGE_URL: 'https://n8n.example.in/x', DRY_RUN: 'false' }, async () => { m = (await look()).client_messages; assert.equal(m.state, 'done'); assert.match(m.detail, /They also get one for a new appointment, and their report every month\.$/); });
    await withEnv({ SELLER_PHONE: '+919800000001' }, async () => { ({ contact } = await look()); assert.equal(contact.state, 'done'); assert.match(contact.detail, /name \+919800000001\./); });
  });
});

test('doctor names a model that is not the standard, a missing contact and a missing client message', (t) => {
  const dir = scratch(t), run = (extra = {}) => { const env = { ...process.env, DATA_DIR: dir, DATABASE_URL: '', DRY_RUN: 'true', SEED_DEMO: 'false', ...extra }; return spawnSync(process.execPath, ['src/cli.js', 'doctor'], { cwd: ROOT, encoding: 'utf8', env }).stdout; };
  const clear = { BOLNA_LLM_MODEL: '', BOLNA_TRANSCRIBER_MODEL: '', BOLNA_VOICE_MODEL: '', SELLER_EMAIL: '', SELLER_PHONE: '', CLIENT_MESSAGE_URL: '', INTERAKT_TPL_CLIENT_CALL: '' };
  let said = run(clear);
  assert.match(said, /✓ Models: the standard of this version/); assert.match(said, /✗ Contact for data questions set\s+SELLER_EMAIL and SELLER_PHONE/); assert.match(said, /✗ Clients hear about a waiting caller\s+needed before your first client/);
  said = run({ ...clear, BOLNA_TRANSCRIBER_MODEL: 'saaras:v4', SELLER_EMAIL: 'office@example.in', CLIENT_MESSAGE_URL: 'https://n8n.example.in/x' });
  assert.match(said, /✗ Models: the standard of this version\s+BOLNA_TRANSCRIBER_MODEL is saaras:v4 \(this version uses /); assert.match(said, /✓ Contact for data questions set\s+office@example\.in/); assert.match(said, /✓ Clients hear about a waiting caller\s+by WhatsApp/);
});

test('the checklist never says more than is true: no engine key, a dry run, another engine, half a setting', async (t) => {
  const env = await boot(); t.after(env.close);
  const look = async () => Object.fromEntries((await setup.checklist()).items.map((i) => [i.key, i]));
  // Without a key every call is simulated, whatever DRY_RUN says.
  await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: undefined }, async () => { const { live } = await look(); assert.equal(live.state, 'waiting'); assert.match(live.detail, /only simulated.*Bolna is not connected yet/); assert.match(live.how, /Connect the voice service/); });
  // In a dry run the engine is not asked, and its own account() says so: that is no reason to make a new key.
  await withEnv({ DRY_RUN: 'true', BOLNA_API_KEY: 'bn' }, () => withAccount({ ok: false, dryRun: true, balanceUsd: null, maxCalls: null, error: 'This is a dry run (DRY_RUN is on), so Bolna was not asked.' }, async () => {
    const { engine, live } = await look(); assert.equal(live.state, 'todo'); assert.equal(engine.state, 'waiting'); assert.match(engine.detail, /^The Bolna key is set\. Whether Bolna accepts it can be seen once real calls are switched on\.$/); assert.doesNotMatch(engine.how, /new API key/);
  }));
  // In a dry run only test alerts leave, so "they go to Telegram" is not the whole story.
  await withEnv({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '5' }, () => outside(() => ({}), async () => {
    await notifyTeam('test', {}, { test: true });
    await withEnv({ DRY_RUN: 'true' }, async () => { const { alerts } = await look(); assert.equal(alerts.state, 'done'); assert.match(alerts.detail, /As long as calls are only simulated, nothing but test alerts is sent\./); });
    await withEnv({ DRY_RUN: 'false' }, async () => assert.doesNotMatch((await look()).alerts.detail, /simulated/));
  }));
  // ElevenLabs knows a number by an ID, which nobody can ring.
  await db.patch('clients', 'tcc', { engine: 'elevenlabs', enginePhoneNumberId: 'phnum_01abc' });
  await withEnv({ ELEVENLABS_API_KEY: 'el' }, async () => { const { number, first_call: first } = await look(); assert.equal(number.state, 'done'); assert.ok(!JSON.stringify([number, first]).includes('phnum_')); assert.match(first.how, /^Ring the number you connected in ElevenLabs/); });
  await db.patch('clients', 'tcc', { engine: 'bolna', enginePhoneNumberId: null });
  // Whoever does what the entry says must see it turn to done.
  let { number } = await look(); assert.equal(number.state, 'todo'); assert.match(number.how, /connect it under "Phone number"/);
  await withEnv({ BOLNA_FROM_NUMBER: '+911414000000' }, async () => { ({ number } = await look()); assert.equal(number.state, 'done'); });
  await db.patch('clients', 'tcc', { phoneLine: { id: 'n1', number: '+911414000001' } }); ({ number } = await look()); assert.equal(number.state, 'done'); assert.match(number.detail, /\+911414000001/);
  await db.patch('clients', 'tcc', { phoneLine: null });
  // An address without a key makes no practice call.
  await withEnv({ AI_KEY: undefined, AI_URL: 'https://ai.example.in/v1/chat/completions' }, async () => assert.equal((await look()).practice.state, 'todo'));
  await withEnv({ AI_KEY: 'k', AI_URL: 'https://ai.example.in/v1/chat/completions' }, async () => { const { practice } = await look(); assert.equal(practice.state, 'todo', 'the name of the model is still missing'); assert.match(practice.detail, /AI_MODEL/); });
});

test('the checklist asks the voice engine at most once a minute, and copes with every answer it can give', async (t) => {
  const env = await boot(); t.after(env.close);
  await withEnv({ BOLNA_API_KEY: 'bn-secret-key', DRY_RUN: 'false' }, async () => {
    const entry = async () => (await setup.checklist()).items.find((i) => i.key === 'engine');
    await withAccount({ ok: true, balanceUsd: 1.99, maxCalls: 10 }, async (asked) => {
      const [a] = await Promise.all([entry(), entry(), entry()]); await entry();
      assert.equal(asked(), 1); assert.equal(a.state, 'todo'); assert.match(a.detail, /only \$1\.99 of credit is left/);
      await setup.engineAccount('bolna', Date.now() + 61000); assert.equal(asked(), 2);
    });
    await withAccount({ ok: true, balanceUsd: 2 }, async () => assert.equal((await entry()).state, 'done'));
    await withAccount({ ok: true }, async () => assert.match((await entry()).detail, /^Bolna accepts the key\.$/));
    await withAccount({ ok: false, error: 'The key bn-secret-key was refused.' }, async () => { const e = await entry(); assert.equal(e.state, 'todo'); assert.match(e.detail, /The key … was refused/); });
    await withAccount(new Error('socket hang up at https://api.example/bn-secret-key'), async () => { const e = await entry(); assert.equal(e.state, 'todo'); assert.match(e.detail, /could not be reached/); assert.ok(!JSON.stringify(e).includes('bn-secret')); });
    const real = ENGINES.bolna; ENGINES.bolna = { ...real, account: undefined }; setup.forgetAccount();
    try { const e = await entry(); assert.equal(e.state, 'done'); assert.match(e.detail, /cannot be read from here/); } finally { ENGINES.bolna = real; setup.forgetAccount(); }
  });
});

test('once a day the team hears about credit that runs out and a backup nobody fetched, and never more often', async (t) => {
  const env = await boot(); t.after(env.close);
  const day = 24 * 3600000, start = Date.parse('2026-12-10T04:00:00Z'), told = async (at) => { const n = sent.length; setup.forgetAccount(); const r = await setup.dailyWarnings(new Date(at)); return { r, said: sent.slice(n).map((s) => s.message) }; };
  sent.length = 0;
  await withEnv({ BOLNA_API_KEY: undefined, BACKUP_KEY: undefined, DRY_RUN: 'false' }, async () => assert.deepEqual((await told(start)).r, []));
  await withEnv({ BOLNA_API_KEY: 'bn', BACKUP_KEY: KEY, DRY_RUN: 'false' }, () => withAccount({ ok: true, balanceUsd: 1.4 }, async () => {
    let x = await told(start); assert.deepEqual(x.r, ['credit'], 'the 48 hours for a first backup have only begun'); assert.match(x.said[0], /Only \$1\.40 of credit is left in your Bolna account/);
    assert.deepEqual((await told(start + 3600000)).r, []);
    x = await told(start + 2 * day + 3600000); assert.deepEqual(x.r, ['credit', 'backup']); assert.match(x.said[1], /none has been fetched yet\. If this server broke today, everything would be lost\./);
    await backup.noteBackup({ at: new Date(start + 3 * day).toISOString(), bytes: 1, records: 1 }, new Date(start + 3 * day));
    assert.deepEqual((await told(start + 4 * day)).r, ['credit']);
    x = await told(start + 6 * day); assert.deepEqual(x.r, ['credit', 'backup']); assert.match(x.said[1], /No backup has been fetched since .*everything since then would be lost/);
  }));
  await withEnv({ BOLNA_API_KEY: 'bn', BACKUP_KEY: undefined, DRY_RUN: 'true' }, () => withAccount({ ok: true, balanceUsd: 0 }, async (asked) => { assert.deepEqual((await told(start + 9 * day)).r, []); assert.equal(asked(), 0, 'a dry run asks nobody'); }));
  // And it is part of the scheduler's hourly work.
  await withEnv({ BACKUP_KEY: KEY }, async () => assert.deepEqual((await runOnce(new Date(start + 20 * day))).warned, ['backup']));
});

test('what an alert said is not in the log, and an evening summary that waits is found by export and erase', async (t) => {
  const env = await boot(); t.after(env.close);
  const text = await printed(async () => { await withEnv({ LOG_LEVEL: 'info' }, () => notifyTeam('Shop: message from ZARANAME. They want: knee pain', { clientId: 'tcc', callId: 'c9', name: 'ZARANAME', summary: 'knee pain' })); });
  assert.doesNotMatch(text, /ZARANAME|knee pain/);
  await db.put('outbox', 'sum', { clientId: 'tcc', type: 'daily.summary', number: null, state: 'waiting', body: JSON.stringify({ data: { text: 'Longest waiting: +91981****041' } }) });
  await db.put('outbox', 'sum2', { clientId: 'tcc', type: 'daily.summary', number: null, state: 'waiting', body: JSON.stringify({ data: { text: 'Longest waiting: +91981****042' } }) });
  assert.equal((await exportSubject('tcc', '+919812300041')).undeliveredEvents.length, 1);
  assert.equal((await eraseSubject('tcc', '+919812300041')).erased.undeliveredEvents, 1);
  assert.equal(await db.get('outbox', 'sum'), null); assert.ok(await db.get('outbox', 'sum2'));
});

test('with a rented number the credit warning comes while the month\'s rent can still be paid', async (t) => {
  const env = await boot(); t.after(env.close);
  const engine = async () => (await setup.checklist()).items.find((i) => i.key === 'engine');
  await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'bn' }, () => withAccount({ ok: true, balanceUsd: 5.2, maxCalls: 10 }, async () => {
    assert.equal((await engine()).state, 'done', 'no number: 5 dollars are plenty');
    await db.patch('clients', 'tcc', { phoneLine: { id: 'n', number: '+911414000001' } }); setup.forgetAccount();
    const e = await engine(); assert.equal(e.state, 'todo'); assert.match(e.detail, /only \$5\.20 of credit is left.*takes the number away/);
  }));
});

test('a setting that asks for the AI model Bolna switches off is said on the overview', async (t) => {
  const env = await boot(); t.after(env.close);
  const notices = async () => (await env.get('/api/admin/overview', ADMIN)).json.notices.join(' ');
  assert.doesNotMatch(await notices(), /gpt-4\.1-mini/);
  await withEnv({ BOLNA_LLM_MODEL: 'gpt-4.1-mini' }, async () => assert.match(await notices(), /switches off on 31 December 2026.*Update assistants/));
});

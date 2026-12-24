// The recording of a call: fetched with our key when somebody listens, never linked, never stored, never another client's.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, db, ADMIN } from './helpers.js';
import { createClient } from '../src/services/clients.js';
import * as bolna from '../src/engines/bolna.js';

// Behaves like Bolna since 30 November 2026: /recordings/... needs the key.
const seen = [];
const engine = http.createServer((q, r) => {
  seen.push([q.url, q.headers.authorization || '']);
  if (q.headers.authorization !== 'Bearer bn-real') { r.statusCode = 401; return r.end('{"message":"no key"}'); }
  if (q.url === '/recordings/call/c1' || q.url === '/recordings/transfer/c2') { r.setHeader('content-type', 'audio/mpeg'); return r.end(Buffer.from('SOUND')); }
  if (q.url === '/recordings/call/page') { r.setHeader('content-type', 'text/html'); return r.end('<script>alert(1)</script>'); }
  r.statusCode = q.url.endsWith('/broken') ? 500 : 404; r.end('{}');
});
await new Promise((r) => engine.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${engine.address().port}`;
const old = { ...process.env }; Object.assign(process.env, { BOLNA_API_KEY: 'bn-real', BOLNA_BASE_URL: base, DRY_RUN: 'false' });
const env = await boot();
test.after(async () => { await env.close(); engine.close(); for (const k of ['BOLNA_API_KEY', 'BOLNA_BASE_URL', 'DRY_RUN']) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } });

const one = await createClient({ name: 'Listen Firm', vertical: 'ca_tax', tier: 'growth' }), two = await createClient({ name: 'Other Firm', vertical: 'clinic', tier: 'growth' });
const K = { 'x-api-key': one.apiKey }, O = { 'x-api-key': two.apiKey };
const put = (callId, more = {}) => db.put('calls', `bolna:${callId}`, { clientId: one.client.id, engine: 'bolna', callId, agentKey: 'receptionist', direction: 'inbound', status: 'completed', seconds: 40, customer: '+919812345678', recordingUrl: `https://api.bolna.ai/recordings/call/${callId}`, at: new Date().toISOString(), ...more });
await put('c1'); await put('c2', { recordingUrl: 'https://api.bolna.ai/recordings/transfer/c2' }); await put('none', { recordingUrl: null }); await put('gone', {}); await put('broken'); await put('page'); await put('erased', { purged: true }); await put('evil', { recordingUrl: 'https://evil.example/recordings/call/x' });
const listen = (id, h = K) => fetch(`${env.base}/api/v1/calls/bolna/${id}/recording`, { headers: h });

test('the sound comes through with our key, for the owner and the reseller, and listening is written down', async () => {
  for (const h of [K, { ...ADMIN, 'x-client-id': one.client.id }]) {
    const r = await listen('c1', h); assert.equal(r.status, 200); assert.equal(await r.text(), 'SOUND');
    assert.equal(r.headers.get('content-type'), 'audio/mpeg'); assert.match(r.headers.get('cache-control'), /no-store/); assert.match(r.headers.get('content-security-policy'), /media-src 'self' blob:/);
  }
  assert.equal((await listen('c2')).status, 200); assert.deepEqual(seen.at(-1), ['/recordings/transfer/c2', 'Bearer bn-real'], 'a call that was handed over has its own recording');
  const log = (await env.get('/api/admin/audit?action=call.listen', ADMIN)).json; assert.equal(JSON.stringify(log).split('call.listen').length - 1 >= 3, true);
});

test('nobody hears another client\'s call, and nothing is asked of the engine for it', async () => {
  const n = seen.length; assert.equal((await listen('c1', O)).status, 404); assert.equal((await listen('c1', {})).status, 401); assert.equal(seen.length, n);
});

test('no recording, one that is gone, an erased call, an error page and a broken engine are answered in words', async () => {
  const n = seen.length;
  for (const id of ['none', 'erased']) { const r = await listen(id); assert.equal(r.status, 404, id); assert.match((await r.json()).error, /There is no recording of this call/); }
  assert.equal(seen.length, n, 'and the engine is not asked');
  assert.equal((await listen('gone')).status, 404); assert.equal((await listen('broken')).status, 502);
  const page = await listen('page'); assert.equal(page.status, 502); assert.doesNotMatch(await page.text(), /script/);
});

test('the key never goes to an address that came with a call, and the engine\'s address is never shown', async () => {
  assert.equal((await listen('evil')).status, 404); assert.deepEqual(seen.at(-1), ['/recordings/call/evil', 'Bearer bn-real'], 'asked of the engine itself, by the id of the call');
  const all = [await env.get('/api/v1/calls', K), await env.get('/api/v1/calls/bolna/c1', K), await env.get('/api/admin/calls', ADMIN)];
  for (const r of all) { assert.equal(r.status, 200); assert.doesNotMatch(r.text, /api\.bolna\.ai|evil\.example/); }
  assert.match(all[1].json.call.recordingUrl, /\/api\/v1\/calls\/bolna\/c1\/recording$/);
  assert.equal(all[0].json.calls.find((c) => c.callId === 'erased').recordingUrl, null);
});

test('the wallet is counted in cents, as the real account answers', async () => {
  const real = globalThis.fetch; globalThis.fetch = async () => new Response(JSON.stringify({ wallet: 251.305, concurrency: { max: 10, current: 0 } }), { headers: { 'content-type': 'application/json' } });
  try { assert.deepEqual(await bolna.account(), { ok: true, balanceUsd: 2.51, maxCalls: 10, error: null }); } finally { globalThis.fetch = real; }
});

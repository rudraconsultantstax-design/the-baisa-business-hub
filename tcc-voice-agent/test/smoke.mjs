// End-to-end smoke test. Starts the real server as its own process (dry run, so nothing is dialled)
// and walks the whole story over HTTP: sign a client, set up its assistants, take a call, place a
// call, honour an opt-out, issue the GST invoice. Fails loudly on the first surprise.
//
//   npm run smoke                      file storage in a temp folder
//   DATABASE_URL=postgres://… npm run smoke     the same story on Postgres
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4100 + Math.floor(Math.random() * 800);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_KEY = 'smoke-' + randomBytes(16).toString('hex');
const HOOK_SECRET = 'smoke-' + randomBytes(16).toString('hex');
const dataDir = mkdtempSync(path.join(tmpdir(), 'tcc-smoke-'));
const schema = 'smoke_' + randomBytes(4).toString('hex'); // on Postgres the run gets a schema of its own, dropped at the end

const server = spawn(process.execPath, ['src/server.js'], {
  cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env, PORT: String(PORT), NODE_ENV: 'production', DRY_RUN: 'true', SEED_DEMO: 'false', LOG_LEVEL: 'silent',
    INTERNAL_API_KEY: ADMIN_KEY, BOLNA_WEBHOOK_TOKEN: HOOK_SECRET, DATA_DIR: dataDir, DB_SCHEMA: schema,
    CALL_WINDOW_START: '0', SALES_WINDOW_START: '0', CALL_WINDOW_END: '24', SCHEDULER_ENABLED: 'false', PUBLIC_BASE_URL: 'https://voice.example.in',
    SELLER_GSTIN: '08AAAAA0000A1Z2', SELLER_STATE_CODE: '08', COGS_PER_MIN: '5.5',
  },
});
let log = '';
server.stdout.on('data', (d) => { log += d; });
server.stderr.on('data', (d) => { log += d; });
// Leaves nothing behind: the server is stopped, its data folder removed and, on Postgres, its schema dropped.
const stop = async () => {
  const gone = server.exitCode != null || server.signalCode != null ? Promise.resolve() : new Promise((r) => server.once('exit', r));
  server.kill('SIGTERM');
  await Promise.race([gone, new Promise((r) => setTimeout(r, 15000).unref())]);
  if (server.exitCode == null && server.signalCode == null) server.kill('SIGKILL');
  rmSync(dataDir, { recursive: true, force: true });
  if (!process.env.DATABASE_URL) return;
  try {
    const [{ default: pg }, { pgSsl }] = await Promise.all([import('pg'), import('../src/db/postgres.js')]);
    const t = pgSsl(process.env.DATABASE_URL);
    const c = new pg.Client({ connectionString: t.connectionString, ssl: t.ssl });
    await c.connect();
    try { await c.query(`drop schema if exists ${schema} cascade`); } finally { await c.end(); }
  } catch (e) { console.error(`The test schema "${schema}" could not be removed: ${e.message}`); process.exitCode = 1; }
};

const call = async (method, p, { body, headers = {} } = {}) => {
  const res = await fetch(BASE + p, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* an html page */ }
  return { status: res.status, json, text, headers: res.headers };
};
const admin = { 'x-api-key': ADMIN_KEY };
let n = 0;
const step = async (name, fn) => { await fn(); n += 1; console.log(`  ok ${String(n).padStart(2)}  ${name}`); };
const hookToken = (clientId, agent) => createHmac('sha256', HOOK_SECRET).update(`${clientId}:${agent}`).digest('hex').slice(0, 40);
const hook = (clientId, agent, body, token = hookToken(clientId, agent)) => call('POST', `/webhooks/bolna?client_id=${clientId}&agent=${agent}&token=${token}`, { body });

try {
  for (let i = 0; ; i += 1) {
    if (server.exitCode != null) throw new Error('the server exited during start-up');
    try { if ((await fetch(BASE + '/health')).ok) break; } catch { /* not up yet */ }
    if (i > 100) throw new Error('the server did not start within 20 seconds');
    await new Promise((r) => setTimeout(r, 200));
  }
  console.log(`\nTCC Voice Agent smoke test on ${BASE}\n`);

  await step('health, readiness and version', async () => {
    const h = await call('GET', '/health');
    assert.equal(h.json.ok, true); assert.equal(h.json.dryRun, true); assert.equal(h.json.version, JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version);
    assert.equal((await call('GET', '/ready')).json.ok, true);
  });

  await step('website, console and portal are served with a strict content security policy', async () => {
    for (const p of ['/', '/admin/', '/portal/', '/privacy.html']) {
      const r = await call('GET', p);
      assert.equal(r.status, 200, p); assert.match(r.headers.get('content-security-policy') || '', /script-src 'self'/, p);
      assert.doesNotMatch(r.text, /<script(?![^>]*\bsrc=)[^>]*>|\son[a-z]+="/i, `${p} has inline script`);
    }
    const cat = await call('GET', '/api/public/catalog');
    assert.equal(cat.json.tiers.find((t) => t.key === 'growth').monthly, 16000); assert.ok(cat.json.verticals.length >= 6);
  });

  await step('the admin API is closed without the key', async () => {
    assert.equal((await call('GET', '/api/admin/overview')).status, 401);
    assert.equal((await call('GET', '/api/admin/overview', { headers: { 'x-api-key': 'wrong' } })).status, 401);
    assert.equal((await call('GET', '/api/v1/me', { headers: { 'x-api-key': 'tcck_wrong' } })).status, 401);
    assert.equal((await call('GET', '/api/admin/overview', { headers: admin })).status, 200);
  });

  let clinic; let clinicKey; let other;
  await step('sign a client: account, API key and assistants in one call', async () => {
    const r = await call('POST', '/api/admin/clients', { headers: admin, body: { name: 'Smoke Dental Clinic', vertical: 'clinic', tier: 'growth', status: 'active', gstin: '08ABCDE1234F1Z0', contact: 'Dr Meena', setupFee: 0 } });
    assert.equal(r.status, 201, r.text);
    clinic = r.json.client.id; clinicKey = { 'x-api-key': r.json.apiKey };
    assert.match(r.json.apiKey, /^tcck_/); assert.ok(r.json.provisioned.length >= 4);
    assert.ok(r.json.provisioned.every((p) => p.action !== 'error'));
    const o = await call('POST', '/api/admin/clients', { headers: admin, body: { name: 'Smoke Realty', vertical: 'real_estate', tier: 'reception', status: 'active', gstin: '27ABCDE1234F1Z0' } });
    other = { id: o.json.client.id, key: { 'x-api-key': o.json.apiKey } };
  });

  await step('a client signs in with its own key and sees only itself', async () => {
    const me = await call('GET', '/api/v1/me', { headers: clinicKey });
    assert.equal(me.json.client.name, 'Smoke Dental Clinic'); assert.equal(me.json.client.apiKeyHash, undefined);
    assert.ok((await call('GET', '/api/v1/agents', { headers: clinicKey })).json.agents.some((a) => a.key === 'receptionist'));
    assert.equal((await call('GET', '/api/admin/clients', { headers: clinicKey })).status, 401, 'a client key is not an admin key');
  });

  const inbound = { id: 'smoke-in-1', status: 'completed', conversation_duration: 95, transcript: 'assistant: Namaste, Smoke Dental. Boliye?\nuser: Root canal karana hai, urgent hai, aaj hi appointment chahiye. Naam Rahul.', extracted_data: { name: 'Rahul' }, telephony_data: { duration: 95, call_type: 'inbound', from_number: '+919812300099', to_number: '+911412345678', provider: 'plivo' } };
  await step('an incoming call is logged, billed once and queued for a callback', async () => {
    assert.equal((await hook(clinic, 'receptionist', inbound, 'wrong-token')).status, 401);
    assert.equal((await hook(clinic, 'receptionist', inbound, hookToken(other.id, 'receptionist'))).status, 401, "another client's link must not work");
    const first = await hook(clinic, 'receptionist', inbound);
    assert.equal(first.status, 200, first.text); assert.equal(first.json.outcome, 'hot_lead');
    const again = await hook(clinic, 'receptionist', inbound);
    assert.equal(again.json.duplicate, true, 'a retried webhook must not bill twice');
    const usage = await call('GET', '/api/v1/usage', { headers: clinicKey });
    assert.equal(usage.json.usage.calls, 1); assert.equal(usage.json.usage.seconds, 95);
    const queue = await call('GET', '/api/v1/followups', { headers: clinicKey });
    assert.equal(queue.json.followups.length, 1); assert.equal(queue.json.followups[0].customer, '+919812300099');
    assert.equal((await call('GET', '/api/v1/followups', { headers: other.key })).json.followups.length, 0);
    assert.equal((await call('GET', '/api/v1/leads', { headers: clinicKey })).json.leads.length, 1);
  });

  let placed;
  await step('a service call goes out; a sales call without consent is refused', async () => {
    const ok = await call('POST', '/api/v1/calls', { headers: clinicKey, body: { agent: 'appointment', to_number: '9812300011', variables: { customer_name: 'Sunita', expert: 'Dr. Gupta', date: 'kal', time: '11' } } });
    assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.dryRun, true); placed = ok.json.callId;
    const no = await call('POST', '/api/v1/calls', { headers: clinicKey, body: { agent: 'reactivation', to_number: '9812300044' } });
    assert.equal(no.json.ok, false); assert.equal(no.json.blocked, true); assert.ok(['NO_CONSENT', 'DLT_REQUIRED'].includes(no.json.code), no.text);
    const bad = await call('POST', '/api/v1/calls', { headers: clinicKey, body: { agent: 'appointment', to_number: '12345' } });
    assert.equal(bad.json.code, 'INVALID_NUMBER');
  });

  await step('"do not call me" on a call blocks the number at once', async () => {
    const r = await hook(clinic, 'appointment', { id: placed, status: 'completed', conversation_duration: 20, transcript: 'assistant: Namaste\nuser: mujhe dobara call mat karna', telephony_data: { duration: 20, call_type: 'outbound', to_number: '+919812300011' } });
    assert.equal(r.json.outcome, 'opt_out');
    const blocked = await call('POST', '/api/v1/calls', { headers: clinicKey, body: { agent: 'appointment', to_number: '9812300011' } });
    assert.equal(blocked.json.code, 'SUPPRESSED');
    assert.ok((await call('GET', '/api/v1/suppression', { headers: clinicKey })).json.suppression.some((s) => s.number === '+919812300011'));
  });

  await step('a calling list is uploaded as a campaign', async () => {
    const r = await call('POST', '/api/v1/campaigns', { headers: clinicKey, body: { name: 'Smoke recall list', agent: 'recall_reminder', csv: 'phone,customer_name,reason\n9812300021,Asha,dental check-up\n9812300022,Vikram,dental check-up\n9812300011,Sunita,dental check-up\n', start: false } });
    assert.equal(r.status, 201, r.text); assert.equal(r.json.campaign.total, 3);
  });

  const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
  await step('month end: numbered GST invoices, the right tax split, a link the client can open', async () => {
    assert.equal((await call('POST', '/api/admin/invoices/finalize', { headers: admin, body: { month } })).status, 400, 'a running month is not issued by accident');
    const fin = await call('POST', '/api/admin/invoices/finalize', { headers: admin, body: { month, force: true } });
    assert.equal(fin.status, 200, fin.text);
    const list = (await call('GET', `/api/admin/invoices?month=${month}`, { headers: admin })).json.invoices;
    const a = list.find((i) => i.clientId === clinic); const b = list.find((i) => i.clientId === other.id);
    assert.match(a.number, /^TCC\/\d\d-\d\d\/\d{4}$/); assert.equal(a.taxType, 'CGST+SGST'); assert.equal(a.total, 18880);
    assert.equal(b.taxType, 'IGST', 'a client in another state is charged IGST'); assert.notEqual(a.number, b.number);
    const page = await call('GET', a.url.replace(/^https?:\/\/[^/]+/, ''));
    assert.equal(page.status, 200); assert.match(page.text, /Tax invoice/i); assert.match(page.text, /08ABCDE1234F1Z0/);
    assert.equal((await call('GET', `/invoice/${clinic}/${month}?t=forged`)).status, 404, 'a forged link reveals nothing');
    const mine = (await call('GET', '/api/v1/invoices', { headers: clinicKey })).json.invoices;
    assert.equal(mine[0].economics, undefined, 'a client never sees your margin');
  });

  await step('a website enquiry needs consent and reaches the console', async () => {
    assert.equal((await call('POST', '/api/public/lead', { body: { name: 'Ravi', phone: '9812300077' } })).status, 400);
    const ok = await call('POST', '/api/public/lead', { body: { name: 'Ravi', phone: '9812300077', business: 'Ravi Motors', consent: true } });
    assert.equal(ok.status, 201, ok.text);
    assert.equal((await call('GET', '/api/admin/site-leads', { headers: admin })).json.leads[0].name, 'Ravi');
  });

  await step('older integrations keep working (the v1 endpoints)', async () => {
    const r = await call('POST', '/calls/outbound', { headers: admin, body: { client_id: clinic, agent: 'feedback', to_number: '+919812300055', variables: { customer_name: 'Kiran' } } });
    assert.equal(r.status, 200, r.text); assert.ok(r.json.callId);
    assert.equal((await call('GET', `/billing?month=${month}`, { headers: admin })).json.clients, 2);
    assert.equal((await call('POST', '/calls/outbound', { body: { agent: 'feedback', to_number: '+919812300000' } })).status, 401);
  });

  await step('the console overview adds up', async () => {
    const o = (await call('GET', '/api/admin/overview', { headers: admin })).json;
    assert.equal(o.totals.mrr, 22000); assert.equal(o.followUps.length, 1);
    assert.match((await call('GET', '/metrics', { headers: admin })).text, /tcc_/);
  });

  console.log(`\nSmoke test passed: ${n} steps.\n`);
  await stop();
} catch (e) {
  console.error(`\nSmoke test FAILED at step ${n + 1}:\n`, e);
  if (log.trim()) console.error('\n--- server output ---\n' + log.slice(-3000));
  await stop();
  process.exitCode = 1;
}

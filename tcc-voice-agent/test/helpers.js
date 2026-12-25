// Shared test harness: isolated storage, a real HTTP server on a random port, tiny fetch helpers.
process.env.LOG_LEVEL = 'silent';
process.env.DRY_RUN = 'true';
process.env.NODE_ENV = 'test';
process.env.INTERNAL_API_KEY = 'admin-test-key';
process.env.BOLNA_WEBHOOK_TOKEN = 'whsec-test';
process.env.CALL_WINDOW_START = '0';
process.env.CALL_WINDOW_END = '24'; process.env.SALES_WINDOW_START = '0';
process.env.SEED_DEMO = 'true';
process.env.SCHEDULER_ENABLED = 'false';
process.env.RATE_LIMIT_PER_MIN = '100000';
process.env.SELLER_STATE_CODE = '08';
process.env.SELLER_GSTIN = '08AAAAA0000A1Z2'; // a GSTIN whose check character is right
delete process.env.DATABASE_URL;

const fs = await import('node:fs');
const { initDb, db, tmpDir } = await import('../src/db/index.js');
const { seed } = await import('../src/services/clients.js');
const { createApp } = await import('../src/app.js');

export { db };
export const ADMIN = { 'x-api-key': 'admin-test-key' };

// Postgres test runs get a schema of their own, named after the run (test/run.mjs sets TEST_RUN_ID and, at the
// end, drops whatever a crashed test left under that name). Nothing else in the database is ever touched.
const PG_URL = process.env.TEST_DATABASE_URL;
export const testSchema = (tag = '') => `vt_${process.env.TEST_RUN_ID || 'solo'}_${tag}${Math.random().toString(36).slice(2, 10)}`;
async function pgQuery(sql, params) {
  const [{ default: pg }, { pgSsl }] = await Promise.all([import('pg'), import('../src/db/postgres.js')]);
  const t = pgSsl(PG_URL);
  const c = new pg.Client({ connectionString: t.connectionString, ssl: t.ssl });
  await c.connect();
  try { return (await c.query(sql, params)).rows; } finally { await c.end(); }
}
export const schemaExists = async (name) => (await pgQuery('select 1 from pg_namespace where nspname = $1', [name])).length === 1;
export async function dropSchema(name) {
  if (!PG_URL || !/^vt_[a-z0-9_]+$/.test(name)) return; // only ever a schema these tests made
  await pgQuery(`drop schema if exists ${name} cascade`);
}

// Many tests look at "today". One that starts a second before midnight in India would see the day change under it, so
// it waits until the new day has begun.
const DAY = 86400000, INDIA = 5.5 * 3600000, CLOSE = 8000;
const clearOfMidnight = async () => { const left = DAY - ((Date.now() + INDIA) % DAY); if (left < CLOSE) await new Promise((r) => setTimeout(r, left + 50)); };

export async function boot({ seedData = true } = {}) {
  await clearOfMidnight();
  const storage = PG_URL ? { kind: 'postgres', schema: testSchema() } : { kind: 'file', dir: tmpDir() };
  if (PG_URL) await initDb({ kind: 'postgres', url: PG_URL, schema: storage.schema });
  else await initDb({ kind: 'file', dir: storage.dir });
  if (seedData) await seed();
  const server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { body, headers = {}, raw } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  return {
    base, call, storage,
    get: (p, h) => call('GET', p, { headers: h }),
    post: (p, body, h) => call('POST', p, { body, headers: h }),
    patch: (p, body, h) => call('PATCH', p, { body, headers: h }),
    // Leaves nothing behind: the Postgres schema is dropped, the temporary data folder removed.
    close: async () => {
      await new Promise((r) => server.close(r)); await db.close();
      if (storage.kind === 'postgres') await dropSchema(storage.schema); else fs.rmSync(storage.dir, { recursive: true, force: true });
    },
  };
}

export const bolnaEvent = (over = {}) => ({
  id: 'exec-' + Math.random().toString(36).slice(2, 10), status: 'completed', conversation_duration: 120,
  telephony_data: { call_type: 'outbound', to_number: '+919812300099', from_number: '+911400000001', recording_url: 'https://rec.example/1.wav' },
  transcript: 'assistant: Namaste\nuser: haan theek hai', extracted_data: {}, total_cost: 3.2, ...over,
});

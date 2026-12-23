// Shared test harness: isolated storage, a real HTTP server on a random port, tiny fetch helpers.
process.env.LOG_LEVEL = 'silent';
process.env.DRY_RUN = 'true';
process.env.NODE_ENV = 'test';
process.env.INTERNAL_API_KEY = 'admin-test-key';
process.env.BOLNA_WEBHOOK_TOKEN = 'whsec-test';
process.env.CALL_WINDOW_START = '0';
process.env.CALL_WINDOW_END = '24';
process.env.SEED_DEMO = 'true';
process.env.SCHEDULER_ENABLED = 'false';
process.env.RATE_LIMIT_PER_MIN = '100000';
process.env.SELLER_STATE_CODE = '08';
process.env.SELLER_GSTIN = '08AAAAA0000A1Z5';
delete process.env.DATABASE_URL;

const { initDb, db, tmpDir } = await import('../src/db/index.js');
const { seed } = await import('../src/services/clients.js');
const { createApp } = await import('../src/app.js');

export { db };
export const ADMIN = { 'x-api-key': 'admin-test-key' };

export async function boot({ seedData = true } = {}) {
  if (process.env.TEST_DATABASE_URL) await initDb({ kind: 'postgres', url: process.env.TEST_DATABASE_URL, schema: 'vt_' + Math.random().toString(36).slice(2, 10) });
  else await initDb({ kind: 'file', dir: tmpDir() });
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
    base, call,
    get: (p, h) => call('GET', p, { headers: h }),
    post: (p, body, h) => call('POST', p, { body, headers: h }),
    patch: (p, body, h) => call('PATCH', p, { body, headers: h }),
    close: async () => { await new Promise((r) => server.close(r)); await db.close(); },
  };
}

export const bolnaEvent = (over = {}) => ({
  id: 'exec-' + Math.random().toString(36).slice(2, 10), status: 'completed', conversation_duration: 120,
  telephony_data: { call_type: 'outbound', to_number: '+919812300099', from_number: '+911400000001', recording_url: 'https://rec.example/1.wav' },
  transcript: 'assistant: Namaste\nuser: haan theek hai', extracted_data: {}, total_cost: 3.2, ...over,
});

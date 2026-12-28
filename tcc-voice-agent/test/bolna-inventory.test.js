// Test the live inventory shape using only local fixtures. Never contact a voice provider.
import assert from 'node:assert/strict';
import test from 'node:test';
import { extractions, finishAgent } from '../src/engines/bolna.js';
import { questionsFor } from '../src/verticals/questions.js';

const spec = { questions: questionsFor([
  'name', 'intent', 'details', 'needed_by', 'objection', 'callback_time',
  'to_send', 'lead_temperature', 'needs_human', 'opt_out',
]) };
const rows = extractions(spec).map((field, i) => ({
  id: 'field-' + i, category: 'Call result', objective_options: null, ...field,
}));
const inventory = (local = rows, shared = []) => ({ agent_dispositions: local, global_dispositions: shared });

function fakeProvider(t) {
  const env = { DRY_RUN: 'false', BOLNA_BASE_URL: 'https://voice.invalid', BOLNA_API_KEY: 'fixture' };
  for (const key of Object.keys(env)) {
    const old = process.env[key];
    process.env[key] = env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const state = { result: inventory(), writes: [], reads: 0 };
  t.mock.method(globalThis, 'fetch', async (url, { method }) => {
    if (method !== 'GET') state.writes.push(method);
    else {
      assert.equal(String(url), 'https://voice.invalid/dispositions/?agent_id=local');
      state.reads++;
    }
    return Response.json(state.result);
  });
  return state;
}

test('an existing Bolna assistant with a complete inventory remains unchanged on repeated syncs', async (t) => {
  const st = fakeProvider(t);
  for (let i = 0; i < 2; i++) assert.equal(await finishAgent('local', spec), null);
  assert.equal(st.reads, 2);
  assert.deepEqual(st.writes, []);
});

test('duplicate, incomplete, shared or unrecognized inventories require review before any write', async (t) => {
  const st = fakeProvider(t);
  const repeated = Array.from({ length: 151 }, (_, i) => ({ ...rows[i % rows.length], id: 'copy-' + i }));
  repeated[0].question = 'Stale question';
  const checks = [
    inventory(repeated), inventory([]), inventory(rows.slice(1)),
    inventory(rows, [{ ...rows.at(-1), id: 'shared' }]),
    { agent_dispositions: rows }, { ...inventory(), global_dispositions: null },
    { ...inventory(), next: 'another page' }, { data: rows },
  ];
  for (const result of checks) {
    st.result = result;
    assert.match(await finishAgent('local', spec), /needs review/);
  }
  assert.equal(st.reads, checks.length);
  assert.deepEqual(st.writes, []);
});

// Runs every *.test.js with the built-in test runner. `node --test "test/*.test.js"` only works on
// Node 21+, and an unquoted glob only where the shell expands it; this works on Node 20+ everywhere.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join(dir, f));
// Every Postgres schema this run creates carries the run's own name (see test/helpers.js), so whatever a failed or
// interrupted test leaves behind can be dropped here without touching another run that shares the database.
const runId = process.env.TEST_RUN_ID || Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const run = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env: { ...process.env, TEST_RUN_ID: runId } });

if (process.env.TEST_DATABASE_URL) {
  try {
    const [{ default: pg }, { pgSsl }] = await Promise.all([import('pg'), import('../src/db/postgres.js')]);
    const t = pgSsl(process.env.TEST_DATABASE_URL);
    const c = new pg.Client({ connectionString: t.connectionString, ssl: t.ssl });
    await c.connect();
    const prefix = `vt_${runId}_`;
    const left = (await c.query('select nspname from pg_namespace where left(nspname, length($1)) = $1', [prefix])).rows.map((r) => r.nspname);
    for (const name of left) if (/^[a-z0-9_]+$/.test(name)) await c.query(`drop schema if exists ${name} cascade`);
    await c.end();
    if (left.length) console.log(`Dropped ${left.length} test schema(s) that a test left behind.`);
  } catch (e) { console.error(`Could not clean up test schemas (${e.message}). Look for schemas named vt_${runId}_* in the test database.`); }
}
process.exit(run.status ?? 1);

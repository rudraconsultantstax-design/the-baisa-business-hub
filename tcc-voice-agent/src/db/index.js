// Facade over the active storage adapter, so the rest of the code just `import { db }`.
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { cfg } from '../config/env.js';
import { createFileDb } from './file.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let current = null;

export async function initDb({ kind, dir, url, schema } = {}) {
  if (current) await current.close().catch(() => {});
  const wantPg = kind ? kind === 'postgres' : !!(url || cfg.databaseUrl);
  if (wantPg) {
    const { createPgDb } = await import('./postgres.js');
    current = await createPgDb({ url: url || cfg.databaseUrl, schema: schema || cfg.dbSchema });
  } else {
    current = createFileDb({ dir: dir || cfg.dataDir || path.join(__dirname, '..', '..', 'data') });
  }
  return current;
}

export const tmpDir = (prefix = 'tcc-') => path.join(os.tmpdir(), prefix + Math.random().toString(36).slice(2));

const cur = () => { if (!current) throw new Error('db not initialised — call initDb() first'); return current; };
export const db = {
  get kind() { return cur().kind; },
  get: (...a) => cur().get(...a),
  put: (...a) => cur().put(...a),
  insert: (...a) => cur().insert(...a),
  patch: (...a) => cur().patch(...a),
  del: (...a) => cur().del(...a),
  list: (...a) => cur().list(...a),
  count: (...a) => cur().count(...a),
  delWhere: (...a) => cur().delWhere(...a),
  counter: (...a) => cur().counter(...a),
  ping: () => cur().ping(),
  close: async () => { if (current) { await current.close(); current = null; } },
};

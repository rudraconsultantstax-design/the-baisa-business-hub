// Facade over the active storage adapter, so the rest of the code just `import { db }`.
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { beside, aside } from '../util/scope.js';
import { cfg } from '../config/env.js';
import { createFileDb } from './file.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let current = null;

// A file store that finds its data folder gone, or taken over by another copy, can read and save nothing more
// (file.js says how it notices). A program that stayed up after that would answer its health check while every
// request failed, and nobody would be told. So it says what happened in plain words and stops with exit code 1:
// whatever keeps it running (Docker, systemd) then starts a fresh copy, which takes the folder back or says who
// holds it. The short wait lets the request that ran into it be answered first.
export const storeLostLine = (err) => `TCC Voice Agent is stopping: its data folder "${err.dir}" is no longer held by this copy (another copy took it over, or the folder was removed), so nothing more can be read or saved here. Start it again; if another copy is using that folder, stop that one first.`;
function stopProcess(err) {
  console.error(storeLostLine(err));
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 250);
}
let lost = stopProcess;
// For a program that has more to wind down before it goes: `fn(err)` runs instead (it should still exit non-zero).
export const onStoreLost = (fn) => { lost = fn || stopProcess; };

export async function initDb({ kind, dir, url, schema } = {}) {
  await closeAside();
  if (current) { await current.close().catch(() => {}); current = null; } // a failed open below must not leave a closed store in place
  const wantPg = kind ? kind === 'postgres' : !!(url || cfg.databaseUrl);
  if (wantPg) {
    const { createPgDb } = await import('./postgres.js');
    current = await createPgDb({ url: url || cfg.databaseUrl, schema: schema || cfg.dbSchema });
  } else {
    // A space left before or after DATA_DIR (a hosting panel field, a quoted .env value) would name another folder
    // than the mounted one, and the data would be gone with the container. The full path is what messages show.
    const where = String(dir || cfg.dataDir || '').trim();
    current = createFileDb({ dir: where ? path.resolve(where) : path.join(__dirname, '..', '..', 'data'), onLost: (e) => lost(e) });
  }
  return current;
}

export const tmpDir = (prefix = 'tcc-') => path.join(os.tmpdir(), prefix + Math.random().toString(36).slice(2));

// A second store beside the real one, for the example portal (services/example.js): made-up records in a temporary
// folder. Everything that runs inside inStore(store, fn) reads and writes there and cannot see the real one; everything
// else cannot see it. It goes with the real store: when that is closed, or opened anew, it is closed and removed too.
const asides = new Set();
export const inStore = beside;
export function openAside() { const dir = tmpDir('tcc-example-'), store = createFileDb({ dir, onLost: () => {} }); const a = { store, dir }; asides.add(a); return store; }
export async function closeAside(store) { for (const a of asides) if (!store || a.store === store) { asides.delete(a); await a.store.close().catch(() => {}); fs.rmSync(a.dir, { recursive: true, force: true }); } }

const cur = () => { const other = aside(); if (other) return other; if (!current) throw new Error('db not initialised — call initDb() first'); return current; };
export const db = {
  get kind() { return cur().kind; },
  get: (...a) => cur().get(...a),
  getMany: (...a) => cur().getMany(...a),
  put: (...a) => cur().put(...a),
  insert: (...a) => cur().insert(...a),
  patch: (...a) => cur().patch(...a),
  del: (...a) => cur().del(...a),
  list: (...a) => cur().list(...a),
  count: (...a) => cur().count(...a),
  delWhere: (...a) => cur().delWhere(...a),
  counter: (...a) => cur().counter(...a),
  tally: () => cur().tally(),             // how much is in storage, by collection
  dump: () => cur().dump(),               // everything, one record at a time (services/backup.js)
  restore: (...a) => cur().restore(...a), // and back again: all of it or nothing
  ping: () => cur().ping(),
  problems: () => cur().problems(), // plain sentences about what a person has to put right in storage; [] when all is well
  close: async () => { await closeAside(); if (current) { await current.close(); current = null; } },
};

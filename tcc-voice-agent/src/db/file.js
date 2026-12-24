// Zero-dependency document store: one append-only JSONL journal per collection, held in memory.
// O(1) writes, repaired on load after a crash, compacted while running. One process per data folder (a lock
// file enforces it) — use the Postgres adapter (DATABASE_URL) for more than one process or machine.
// Journals are flushed to disk once a second, so a power cut can lose the last second of writes; counters
// (invoice numbers) and the records listed in AT_ONCE are flushed on every change.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { log as appLog } from '../util/log.js';

// ---- What both adapters agree on. The Postgres adapter imports these, so the two cannot drift apart. ----

const NAME_RE = /^[a-z][a-z0-9_]*$/;
export const SORT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/; // json field names used for sorting (interpolated into SQL, so strictly alphanumeric)
export const collName = (name) => { if (typeof name !== 'string' || !NAME_RE.test(name)) throw new Error(`bad collection name "${name}"`); return name; };

// Postgres jsonb cannot hold U+0000 or half a surrogate pair, so neither store keeps them: a NUL is dropped and
// a lone surrogate becomes U+FFFD. Applied to ids, keys and values on every write, and to every filter.
export const cleanText = (s) => (s.includes('\u0000') || !s.isWellFormed() ? s.replaceAll('\u0000', '').toWellFormed() : s);
export const docId = (id) => cleanText(String(id));
const SUSPECT = /\\u(?:0000|[dD][89a-fA-F])/; // how JSON.stringify spells a NUL or a lone surrogate
function fix(v) {
  if (typeof v === 'string') return cleanText(v);
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = fix(v[i]); return v; }
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) {
      const val = fix(v[k]), k2 = cleanText(k);
      if (k2 === k) v[k] = val;
      else { delete v[k]; Object.defineProperty(v, k2, { value: val, enumerable: true, writable: true, configurable: true }); }
    }
  }
  return v;
}
// A value exactly as either store keeps it: a JSON round trip (undefined members go, dates become text), then cleanText.
export function stored(value) {
  const json = JSON.stringify(value);
  if (json === undefined) return undefined;
  const v = JSON.parse(json);
  return SUSPECT.test(json) ? fix(v) : v;
}
export function asDoc(doc) {
  const d = stored(doc);
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('a document must be an object');
  return d;
}
// patch() is a shallow merge. A field given as undefined is removed (null stays as null) — in both stores.
export function patchOf(partial) {
  const set = asDoc(partial);
  return { set, unset: Object.keys(partial).map(cleanText).filter((k) => !Object.hasOwn(set, k)) };
}

// One meaning for a filter everywhere: each listed field must be there and hold the given value the way Postgres'
// jsonb @> reads it (equal for plain values; an object or list matches when it holds at least what is asked).
// A field given as undefined asks for records that do NOT have it — never "any value", which would turn a
// variable nobody set into a match on every client's rows.
export function filterOf(where) {
  if (!where) return null;
  if (typeof where !== 'object' || Array.isArray(where)) throw new Error('bad where filter');
  const has = stored(where) ?? {};
  const lacks = Object.keys(where).map(cleanText).filter((k) => !Object.hasOwn(has, k));
  return Object.keys(has).length || lacks.length ? { has, lacks } : null;
}
function contains(a, b) {
  if (Array.isArray(b)) return Array.isArray(a) && b.every((y) => a.some((x) => contains(x, y)));
  if (b && typeof b === 'object') return !!a && typeof a === 'object' && !Array.isArray(a) && Object.keys(b).every((k) => Object.hasOwn(a, k) && contains(a[k], b[k]));
  return a === b;
}
const matches = (doc, f) => !f || (contains(doc, f.has) && f.lacks.every((k) => !doc || typeof doc !== 'object' || !Object.hasOwn(doc, k)));

// What a store holds, counted: { docs: { collection: how many }, counters: how many }. A restore goes into an empty
// store only, unless it is told to replace what is there.
export const isEmpty = (t) => !t.counters && !Object.keys(t.docs).length;
// A restore keeps the collections in `keep`. Where both sides have the same record, the later word counts: the day it
// was taken back, or else the day it was given.
export const saidAt = (doc) => String(doc?.revokedAt ?? doc?.at ?? '');
export const notEmpty = (tally) => Object.assign(new Error('storage is not empty'), { code: 'STORE_NOT_EMPTY', tally });

// limit and offset often come straight from a query string. Both stores read them the same way: whole, never
// negative, and anything that is not a number counts as "not given" (limit 0 = no limit).
export const pageNum = (x) => { const n = Math.trunc(Number(x)); return Number.isFinite(n) && n > 0 ? Math.min(n, Number.MAX_SAFE_INTEGER) : 0; };

// Sort fields are compared as TEXT in code-point order, exactly like Postgres' (data->>'field') collate "C", with
// missing values last in both directions. Sort only on text fields (ISO timestamps, zero-padded sequence numbers).
const rank = (c) => (c < 0xd800 ? c : c >= 0xe000 ? c - 0x800 : c + 0x2000); // UTF-16 unit -> its place in code-point order
const HIGH = /[\uD800-\uFFFF]/; // below this, JavaScript's own string order already is code-point order
function textCmp(x, y) {
  if (x === y) return 0;
  if (!HIGH.test(x) && !HIGH.test(y)) return x < y ? -1 : 1;
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) { const a = x.charCodeAt(i), b = y.charCodeAt(i); if (a !== b) return rank(a) - rank(b); }
  return x.length - y.length;
}
const sortText = (v) => (v == null ? null : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));

// A search: rows in which at least one of the listed text fields holds the given text, wherever it stands in it.
// `search` is a list of [field, text]. Every character stands for itself (no wildcards). Capitals and small letters
// count as the same for A to Z only: that is what Postgres' lower() does alike whatever the database's own locale is.
const fold = (s) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
export function searchOf(search) {
  if (search == null) return null;
  const terms = Array.isArray(search) ? search.map((t) => (Array.isArray(t) && SORT_RE.test(t[0]) && typeof t[1] === 'string' ? [t[0], fold(cleanText(t[1]))] : [])) : [];
  if (!terms.length || terms.some(([, text]) => !text)) throw new Error('bad search');
  return terms;
}
const found = (doc, terms) => !terms || terms.some(([k, text]) => fold(sortText(doc?.[k]) ?? '').includes(text));

// ---- One process per data folder ----
// Two processes on one folder each keep their own copy in memory: they hand out the same invoice numbers, do not see
// each other's writes, and a compaction in one throws away what the other appended. So the folder is locked.
// On the same machine the holder's process id (plus its start time, so a reused id is not mistaken for it) says
// whether it is alive. Across machines or containers only the heartbeat can: the holder refreshes the lock file's
// timestamp every beat, and a lock that stands still for three beats is taken over. Every operation checks that
// the lock file is still ours, so a holder that was wrongly taken over stops writing instead of corrupting data.
const LOCK = 'store.lock', SETTLE_MS = 60;
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const slurp = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
function procStart(pid) { // when a process started, in clock ticks since boot ('' where there is no /proc)
  const s = slurp(`/proc/${pid}/stat`);
  if (!s) return '';
  const f = s.slice(s.lastIndexOf(')') + 2).split(' '); // the name before ')' may itself hold spaces
  return f[0] === 'Z' ? 'zombie' : f[19] || '';
}
let self = null;
function me() {
  if (!self) {
    let ns = ''; try { ns = fs.readlinkSync('/proc/self/ns/pid'); } catch { /* not Linux */ }
    self = { pid: process.pid, host: os.hostname(), boot: slurp('/proc/sys/kernel/random/boot_id'), ns, start: procStart(process.pid) };
  }
  return self;
}
const readLock = (file) => { try { const l = JSON.parse(fs.readFileSync(file, 'utf8')); return l && typeof l === 'object' ? l : null; } catch { return null; } };
function holderAlive(l) { // true / false for a lock written on this machine; null when only the heartbeat can tell
  const i = me();
  if (!l || !Number.isInteger(l.pid) || l.pid <= 0 || l.host !== i.host || l.boot !== i.boot || l.ns !== i.ns) return null;
  if (l.pid === i.pid) return false; // an earlier life of this process id (container restart), or an older handle in this process
  try { process.kill(l.pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  const started = procStart(l.pid);
  return started && l.start ? started === l.start : null; // same id but another start time: a different, newer process
}
function beating(file, l) { // true as soon as the lock's timestamp moves; false once it has stood still for three beats
  const beat = Math.min(Math.max(Number(l?.beat) || 1000, 10), 5000), until = Date.now() + beat * 3 + 250;
  const stamp = () => { try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.ino}`; } catch { return ''; } };
  for (const first = stamp(); Date.now() < until;) { nap(Math.min(100, beat / 2)); if (stamp() !== first) return true; }
  return false;
}
function lockedError(dir, l) {
  const who = l && Number.isInteger(l.pid) ? ` (process ${l.pid}${l.host && l.host !== me().host ? ` on ${l.host}` : ''})` : '';
  const e = new Error(`The data folder "${dir}" is in use by another running copy of the voice agent${who}. Stop that one first, then try again. To run commands while the server is up, keep the data in Postgres instead (set DATABASE_URL).`);
  return Object.assign(e, { code: 'STORE_LOCKED', dir, pid: l?.pid ?? null });
}
// The folder cannot be made or written to at all. Said in words a person can act on, not as the system's error code.
const WHY_NOT = { EEXIST: 'something that is not a folder is in the way', ENOTDIR: 'something that is not a folder is in the way', EACCES: 'this program is not allowed to write there', EPERM: 'this program is not allowed to write there', EROFS: 'the disk is read-only', ENOSPC: 'the disk is full', EDQUOT: 'the disk is full' };
const unusable = (dir, e) => Object.assign(new Error(`The data folder "${dir}" cannot be used: ${WHY_NOT[e.code] || e.message}. It has to be a folder this program can create files in. Check the DATA_DIR setting and, on Docker, that the volume is mounted there and belongs to the user the app runs as.`), { code: 'STORE_UNUSABLE', dir, cause: e });
const live = new Set(); // locks this process holds, released when it exits without closing its stores
let exitHook = false;
function acquire(dir, beatMs) {
  const file = path.join(dir, LOCK), nonce = crypto.randomBytes(8).toString('hex');
  const body = JSON.stringify({ ...me(), nonce, beat: beatMs, at: new Date().toISOString() });
  const tmp = `${file}.${process.pid}.${nonce}`;
  const done = (from = null) => {
    const lk = { dir, file, nonce, body, from, ino: fs.statSync(file).ino, lost: false, timer: null, touched: Date.now() };
    if (!exitHook) { exitHook = true; process.once('exit', () => { for (const l of [...live]) release(l); }); }
    live.add(lk);
    return lk;
  };
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      fs.writeFileSync(tmp, body);
      try {
        try { fs.linkSync(tmp, file); } // the lock appears whole or not at all, and only if nobody holds one
        catch (e) { if (e.code === 'EEXIST') throw e; fs.writeFileSync(file, body, { flag: 'wx' }); } // no hard links on this disk
        return done();
      } catch (e) { if (e.code !== 'EEXIST') throw e; }
      const cur = readLock(file);
      let alive = holderAlive(cur);
      if (alive === null) alive = beating(file, cur);
      if (!fs.existsSync(file)) continue; // released while we looked — try again
      if (alive) throw lockedError(dir, cur);
      // Left behind by a process that is gone: replace it in one step, then make sure nobody else did the same just after.
      fs.renameSync(tmp, file); nap(SETTLE_MS);
      if (readLock(file)?.nonce === nonce) return done(cur || {});
    }
    throw lockedError(dir, readLock(file));
  } finally { fs.rmSync(tmp, { force: true }); }
}
// Is the lock file still the one we wrote? Run before every operation, so it has to be cheap: normally one stat
// (a lock replaced by another process is another file). Every beat it reads the file as well (`sure`), because a
// lock that was deleted by hand and created again can come back under the same file number.
function held(lk, sure) {
  if (lk.lost) return false;
  let ino = 0; try { ino = fs.statSync(lk.file).ino; } catch { /* gone */ }
  if (ino === lk.ino && !sure) return true;
  if (!ino) { try { fs.writeFileSync(lk.file, lk.body, { flag: 'wx' }); } catch { /* somebody else took it, or the folder is gone */ } }
  let owner = null; // stays null when the file cannot be read right now
  try { owner = JSON.parse(fs.readFileSync(lk.file, 'utf8'))?.nonce ?? ''; } catch (e) { if (e.code === 'ENOENT') owner = ''; }
  if (owner === lk.nonce) { try { lk.ino = fs.statSync(lk.file).ino; } catch { /* next check */ } return true; } // also after a restore of the folder
  if (owner === null && ino && ino === lk.ino) return true; // a passing read error is not a reason to stop saving
  lk.lost = true;
  return false;
}
function touch(lk, force) { // the heartbeat; also called from long loops, which keep the timer from firing
  const now = Date.now();
  if (!force && now - lk.touched < 250) return;
  lk.touched = now;
  if (held(lk, true)) { try { const t = new Date(now); fs.utimesSync(lk.file, t, t); } catch { /* noticed by the next check */ } }
}
function release(lk) {
  clearInterval(lk.timer); live.delete(lk);
  try { if (!lk.lost && readLock(lk.file)?.nonce === lk.nonce) fs.unlinkSync(lk.file); } catch { /* already gone */ }
  lk.lost = true;
}

// ---- Files ----
const syncDir = (d) => { try { const fd = fs.openSync(d, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } } catch { /* not every platform can flush a folder */ } };
function writeAtomic(file, text) { // the file changes from old to new in one step, and is on disk before we say so
  const tmp = file + '.tmp', fd = fs.openSync(tmp, 'w');
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
  syncDir(path.dirname(file));
}
function readCounters(file) { // null when there is no such file
  const bad = (why) => Object.assign(new Error(`The counters file "${file}" cannot be read (${why}). It holds the last invoice number, so the app stops here rather than start numbering from 1 again, and it never replaces this file by itself. Put back a good copy from a backup, or correct the file by hand so the numbers in it are the last ones already used, then start again.`), { code: 'COUNTERS_UNREADABLE', file, why });
  let raw;
  try { raw = fs.readFileSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw bad(e.message); } // only a missing file means "nothing counted yet"
  // A file corrected by hand in Windows Notepad starts with a byte-order mark (older Notepads save two bytes a letter): still the file a person meant.
  const text = (raw[0] === 0xff && raw[1] === 0xfe ? raw.subarray(2).toString('utf16le') : raw.toString('utf8')).replace(/^\uFEFF/, '');
  let c;
  try { c = JSON.parse(text); } catch (e) { throw bad(text.trim() ? e.message : 'the file is empty'); }
  if (!c || typeof c !== 'object' || Array.isArray(c) || Object.values(c).some((n) => !Number.isSafeInteger(n) || n < 0)) throw bad('it is not a list of names with whole numbers');
  return Object.assign(Object.create(null), c);
}
// Records that are on disk before the caller is told "saved", not up to a second later: a do-not-call request or
// a consent that was confirmed and then lost in a power cut would have the person called again, and a lost invoice
// leaves a hole in the number series. So does a lost note of the number an invoice was given (invoice_claims,
// written by billing between taking the number and saving the invoice: it is what lets an interrupted run finish
// under the same number). They are written rarely, so the extra flush costs nothing that matters.
const AT_ONCE = new Set(['suppression', 'consent', 'invoices', 'invoice_claims']);
// The one thing counted so far: invoices. services/billing.js numbers them PREFIX/26-27/0042 from the counter
// "invoice:26-27" and keeps the number on the invoice record, so the records show which numbers were really used.
export const NUMBERED = {
  coll: 'invoices', field: 'number',
  series(number) { const m = /\/(\d\d-\d\d)\/0*(\d{1,15})$/.exec(number); return m ? [`invoice:${m[1]}`, Number(m[2])] : null; },
};
function parseRecord(text) {
  try { const r = JSON.parse(text); return r && typeof r === 'object' && typeof r.id === 'string' && (r.del === true || r.doc !== undefined) ? r : null; } catch { return null; }
}
// An older version could leave a torn record with the next (confirmed) one written onto the same line. Give that one back.
function salvage(text) {
  for (let i = text.indexOf('{"id":', 1), tries = 0; i !== -1 && tries < 50; i = text.indexOf('{"id":', i + 1), tries++) { const r = parseRecord(text.slice(i)); if (r) return r; }
  return null;
}

export function createFileDb({ dir, log = appLog, beatMs = 1000, compactMin = 1000, onLost } = {}) {
  beatMs = Math.max(10, Number(beatMs) || 1000);
  let lk;
  try { fs.mkdirSync(dir, { recursive: true }); lk = acquire(dir, beatMs); } catch (e) { throw e.code === 'STORE_LOCKED' ? e : unusable(dir, e); }
  const countersFile = path.join(dir, 'counters.json');
  let counters, noCounters;
  try { const c = readCounters(countersFile); noCounters = !c; counters = c || Object.create(null); } catch (e) { release(lk); throw e; }
  const colls = new Map();
  let closed = false, told = false;
  // A disk that is full or has turned read-only refuses every save while reading still works, so the app would
  // look well. The first refused save is said loudly; from then on ping() tries the disk itself, so the readiness
  // check answers "not ready" for exactly as long as nothing can be saved.
  let unsaved = null;
  const refused = (e) => {
    if (!unsaved) log.error('store', 'A record could not be saved: the disk that holds the data folder is full or cannot be written to. Nothing more is saved until that is fixed. What was saved before is safe.', { dir, error: e.message });
    unsaved = e;
  };
  function probe() { // one small file, written and removed
    const f = path.join(dir, 'store.probe');
    try { fs.writeFileSync(f, '1'); } finally { try { fs.rmSync(f, { force: true }); } catch { /* a read-only disk */ } }
    unsaved = null;
    log.info('store', 'The data folder can be written to again.', { dir });
  }

  if (lk.from && lk.from.pid !== process.pid) log.info('store', 'The copy of the app that last used the data folder did not shut down cleanly. This one has taken the folder over.', { dir, ...(lk.from.pid ? { pid: lk.from.pid } : {}) });
  // The folder is no longer ours. Said once, loudly, and passed to whoever runs this store (`onLost`): a server that
  // stayed up from here on would look alive while it can neither read nor save, so it is the caller's cue to stop.
  const gone = () => {
    const e = Object.assign(new Error(`The data folder "${dir}" is no longer held by this process (another copy took it over, or the folder was removed), so nothing more is read or saved from here. Stop this process and start it again.`), { code: 'STORE_LOCK_LOST', dir });
    if (!told) { told = true; log.error('store', e.message, { dir }); try { onLost?.(e); } catch { /* the caller's own trouble */ } }
    return e;
  };
  const use = () => {
    if (closed) throw new Error('this store is closed');
    touch(lk); // a long run of store calls never lets the timer fire, so the heartbeat also rides on the calls themselves
    if (!held(lk)) throw gone();
  };
  lk.timer = setInterval(() => { // heartbeat, and the once-a-second flush of what was appended since
    touch(lk, true);
    if (lk.lost) { if (!closed) gone(); return; } // noticed here even when no request comes in
    for (const c of colls.values()) {
      if (deleted(c)) {
        try { putBack(c); } catch (e) {
          if (!c.orphan) log.error('store', 'A data file was deleted while the app was running, and it could not be written out again yet. This is tried again every second. Do not stop the app until it has worked, or the records in that file are lost.', { collection: c.name, file: c.file, error: e.message });
          c.orphan = true;
        }
      }
      if (c.dirty && c.fd !== null) { c.dirty = false; fs.fsync(c.fd, () => {}); }
    }
    // The same for the counters file: this process knows the last numbers, the next start would not.
    if (Object.keys(counters).length && !fs.existsSync(countersFile)) {
      try {
        writeAtomic(countersFile, JSON.stringify(counters));
        log.error('store', 'The file that holds the last invoice numbers was deleted while the app was running. It has been written out again from what the app holds, so no number is lost. Stop the app before changing anything in its data folder.', { file: countersFile });
      } catch { /* tried again on the next beat, and by the next number that is asked for */ }
    }
  }, beatMs);
  lk.timer.unref();

  const closeFd = (c, flush) => {
    if (c.fd === null) return;
    if (flush && c.dirty) { try { fs.fsyncSync(c.fd); } catch { /* closing anyway */ } }
    try { fs.closeSync(c.fd); } catch { /* already closed */ }
    c.fd = null; c.dirty = false;
  };

  // Rewrites the journal as one line per live record. The new file replaces the old one in a single rename, and all
  // of this runs without yielding, so no write of this process can fall between the copy and the switch.
  function compact(c) {
    const tmp = c.file + '.tmp', fd = fs.openSync(tmp, 'w');
    try {
      let chunk = [], size = 0;
      const out = () => { if (chunk.length) { fs.writeFileSync(fd, chunk.join('')); chunk = []; size = 0; touch(lk); } };
      for (const [id, doc] of c.map) { const s = JSON.stringify({ id, doc }) + '\n'; chunk.push(s); if ((size += s.length) > 1 << 20) out(); }
      out(); fs.fsyncSync(fd);
    } catch (e) { fs.closeSync(fd); fs.rmSync(tmp, { force: true }); throw e; }
    fs.closeSync(fd);
    closeFd(c); // our append handle points at the file about to be replaced; it is reopened on the next write
    try { fs.renameSync(tmp, c.file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    syncDir(dir);
    c.lines = c.map.size; c.gap = false; c.hold = 0;
  }
  // A data file deleted (or swapped for another) while the app runs - a tidy-up by hand, "rm data/*": every record
  // is still in memory, but what is appended to the open file from then on lands nowhere, and the next start would
  // find the collection empty. Looked for on every heartbeat and before a file is opened for writing; the file is
  // then written out again from memory. A file counts as gone only when its name no longer leads to it, so a disk
  // that reports odd link counts cannot set this off.
  function deleted(c) {
    try {
      if (c.fd === null) return c.lines > 0 && !fs.existsSync(c.file);
      const mine = fs.fstatSync(c.fd);
      if (mine.nlink !== 0) return false;
      let there = null; try { there = fs.statSync(c.file); } catch { /* no file under that name */ }
      return !there || there.ino !== mine.ino;
    } catch { return false; }
  }
  function putBack(c) { // throws when the file cannot be written
    compact(c); c.orphan = false;
    log.error('store', 'A data file was deleted or replaced while the app was running. It has been written out again from what the app holds, so nothing is lost. Stop the app before changing anything in its data folder.', { collection: c.name, file: c.file });
  }
  // Compact once the journal has grown well past the live data. A failure (disk full) must not fail the write that
  // triggered it — the journal is intact — so it is reported and tried again later.
  function tidy(c, force) {
    if (!force && (c.lines <= c.hold || c.lines <= compactMin || c.lines <= c.map.size * 2)) return;
    try { compact(c); } catch (e) { c.hold = c.lines + compactMin; log.warn('store', 'A data file could not be tidied up. Nothing is lost, but it keeps growing until this is fixed (is the disk full?).', { collection: c.name, error: e.message }); }
  }

  // Reads the journal line by line (never as one string, which caps out near 512 MB) and repairs what a crash left.
  function read(c) {
    let fd;
    try { fd = fs.openSync(c.file, 'r'); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    const buf = Buffer.allocUnsafe(1 << 20);
    let rest = [], lineNo = 0, pos = 0, lineStart = 0, repair = false, torn = false;
    const take = (bytes, whole) => {
      lineNo++;
      const text = bytes.toString('utf8');
      if (!text.trim()) return;
      const rec = parseRecord(text), got = rec || salvage(text);
      if (got) { c.lines++; if (got.del) c.map.delete(got.id); else c.map.set(got.id, got.doc); }
      if (!whole) c.gap = true; // no line ending yet: the next record must not be glued onto this one
      if (rec) return;
      if (!whole && !got) { // the app stopped in the middle of its last write, which was therefore never confirmed
        torn = true;
        log.warn('store', 'The last line of a data file was cut off (the app stopped while saving it). It had not been confirmed as saved, so it was dropped.', { collection: c.name, line: lineNo, bytes: bytes.length });
        return;
      }
      repair = true;
      let copy = c.file + '.damaged';
      try { fs.appendFileSync(copy, text + '\n'); } catch { copy = null; }
      log.warn('store', got ? 'A damaged line in a data file was skipped, and the record written right after it on the same line was recovered.' : 'A damaged line in a data file was skipped.', { collection: c.name, line: lineNo, bytes: bytes.length, ...(copy ? { copy } : {}) });
    };
    try {
      for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0; pos += n) {
        const chunk = buf.subarray(0, n);
        let from = 0;
        for (let nl; (nl = chunk.indexOf(10, from)) !== -1; from = nl + 1) {
          take(rest.length ? Buffer.concat([...rest, chunk.subarray(from, nl)]) : chunk.subarray(from, nl), true);
          rest = []; lineStart = pos + nl + 1;
        }
        if (from < n) rest.push(Buffer.from(chunk.subarray(from))); // copied: buf is reused for the next read
        touch(lk);
      }
      if (rest.length) take(Buffer.concat(rest), false);
    } finally { fs.closeSync(fd); }
    if (torn) { try { fs.truncateSync(c.file, lineStart); c.gap = false; } catch { /* read-only disk: the gap flag keeps the next write safe */ } }
    if (repair) tidy(c, true); // rewrite without the damaged lines, so they are reported once and not at every start
  }
  function load(name) {
    collName(name);
    let c = colls.get(name);
    if (c) return c;
    c = { name, file: path.join(dir, `${name}.jsonl`), map: new Map(), lines: 0, fd: null, gap: false, dirty: false, hold: 0, orphan: false };
    read(c);
    colls.set(name, c);
    tidy(c);
    return c;
  }
  // One record, one line. Throws without having touched memory: callers change the map only after this returned,
  // so what a reader sees was written first, and a failed insert can simply be tried again.
  function append(c, rec) {
    const buf = Buffer.from((c.gap ? '\n' : '') + JSON.stringify(rec) + '\n');
    try {
      if (c.fd === null) { if (deleted(c)) putBack(c); c.fd = fs.openSync(c.file, 'a'); } // never start a fresh file where a whole one should be
      for (let off = 0; off < buf.length;) off += fs.writeSync(c.fd, buf, off, buf.length - off);
      if (AT_ONCE.has(c.name)) fs.fsyncSync(c.fd);
    } catch (e) { c.gap = true; refused(e); throw e; } // part of the line may be on disk: the next record starts on a new line
    c.gap = false; c.dirty = !AT_ONCE.has(c.name); c.lines++; unsaved = null;
  }
  const clone = (x) => (x == null ? x : structuredClone(x));

  // ---- The counters file against the records ----
  // A number once printed on an invoice must never be given out again, and counters.json is the only place that
  // remembers the last one. It can go missing, or come back older than the data (a partial restore, a tidy-up by
  // hand). The invoices in this folder show which numbers were used, so the two are compared once, as the store
  // opens. Where the file would hand a used number out again, no number is handed out and none is worked out from
  // the records: a person puts the file right, and the next request for a number reads it again. A folder without
  // a numbered invoice (a new one, or one that never issued an invoice) starts counting quietly, as it always did.
  const seriesList = (top) => [...top.values()].map((t) => t.number).join(', ');
  const missing = (w) => `The file that holds the last invoice numbers ("${countersFile}") is missing, although this data folder already holds ${w.seen} numbered ${w.seen === 1 ? 'invoice' : 'invoices'}${w.top.size ? ` (the latest: ${seriesList(w.top)})` : ''}. No new invoice number is given out until the file is back, because counting again from 1 would repeat numbers already on invoices. Put the file back from a backup, or create it by hand with the last number used in each series${w.top.size ? `, like this: ${JSON.stringify(Object.fromEntries([...w.top].map(([name, t]) => [name, t.n])))}` : ''}. Everything else keeps working, and no restart is needed afterwards.`;
  const behind = (name, t) => `The file that holds the last invoice numbers ("${countersFile}") is behind the invoices in this data folder: it says the last number used for "${name}" is ${counters[name] || 0}, but invoice ${t.number} is already there. No new number is given out for that series, because the next one would repeat a number already on an invoice. Open the file and set "${name}" to ${t.n} (leave the rest as it is). Everything else keeps working, and no restart is needed afterwards.`;
  let watch = null; // set while the file is missing or behind: { seen, top: counter name -> { n, number }, lost }
  const short = () => [...watch.top].filter(([name, t]) => (counters[name] || 0) < t.n);
  function refusal(name) { // the reason `name` cannot be counted on right now, or null
    if (watch.lost) return Object.assign(new Error(missing(watch)), { code: 'COUNTERS_MISSING', file: countersFile });
    const t = watch.top.get(name);
    return t && (counters[name] || 0) < t.n ? Object.assign(new Error(behind(name, t)), { code: 'COUNTERS_BEHIND', file: countersFile, counter: name }) : null;
  }
  function recheck() { // a person may have put the file right since it was last read; a number never goes back
    let now;
    try { now = readCounters(countersFile); } catch (e) { // written by hand a moment ago, and not quite right yet
      throw Object.assign(new Error(`The file that holds the last invoice numbers ("${countersFile}") is there, but it cannot be read as it is now (${e.why}). No invoice number is given out until it can be. It has to be one line of names in double quotes with whole numbers, like this: ${JSON.stringify(watch.top.size ? Object.fromEntries([...watch.top].map(([name, t]) => [name, t.n])) : { 'invoice:26-27': 3 })}. Correct it and try again; no restart is needed.`), { code: 'COUNTERS_UNREADABLE', file: countersFile });
    }
    if (now) { watch.lost = false; for (const [k, n] of Object.entries(now)) if (n > (counters[k] || 0)) counters[k] = n; }
    if (!watch.lost && !short().length) { watch = null; log.info('store', 'The file that holds the last invoice numbers is in order again. Invoice numbers are given out as usual.', { file: countersFile }); }
  }
  function compareNumbers() {
    watch = null;
    try {
      if (fs.existsSync(path.join(dir, `${NUMBERED.coll}.jsonl`))) {
        const top = new Map(); let seen = 0;
        for (const d of load(NUMBERED.coll).map.values()) {
          const number = typeof d?.[NUMBERED.field] === 'string' ? d[NUMBERED.field].trim() : '';
          if (!number) continue; // a draft, or a month that is claimed but not numbered yet
          seen++;
          const s = NUMBERED.series(number);
          if (s && s[1] > (top.get(s[0])?.n ?? 0)) top.set(s[0], { n: s[1], number });
        }
        if (seen) watch = { seen, top, lost: noCounters };
      }
    } catch (e) { log.warn('store', 'The invoices in the data folder could not be read to check the invoice counters against them.', { error: e.message }); }
    if (watch?.lost) log.error('store', missing(watch), { file: countersFile });
    else if (watch) { const s = short(); if (!s.length) watch = null; else for (const [name, t] of s) log.error('store', behind(name, t), { file: countersFile, counter: name }); }
  }
  compareNumbers();

  // ---- Everything at once, for a backup and for putting one back (services/backup.js) ----
  // Every collection this folder has: those already in use and those whose file has not been opened yet.
  function everyColl() {
    const names = new Set(colls.keys());
    for (const f of fs.readdirSync(dir)) { const m = /^([a-z][a-z0-9_]*)\.jsonl$/.exec(f); if (m) names.add(m[1]); }
    return [...names].sort();
  }
  function tally() {
    const docs = {};
    for (const name of everyColl()) { const n = load(name).map.size; touch(lk); if (n) docs[name] = n; }
    return { docs, counters: Object.keys(counters).length };
  }

  return {
    kind: 'file',
    async get(coll, id) { use(); return clone(load(coll).map.get(docId(id))) ?? null; },
    async put(coll, id, doc) {
      use(); const c = load(coll), d = asDoc(doc); id = docId(id);
      append(c, { id, doc: d }); c.map.set(id, d); tidy(c);
      return clone(d);
    },
    async insert(coll, id, doc) {
      use(); const c = load(coll), d = asDoc(doc); id = docId(id);
      if (c.map.has(id)) return false;
      append(c, { id, doc: d }); c.map.set(id, d); tidy(c);
      return true;
    },
    async patch(coll, id, partial) {
      use(); const c = load(coll), { set, unset } = patchOf(partial); id = docId(id);
      const cur = c.map.get(id);
      if (!cur) return null;
      const next = { ...cur, ...set };
      for (const k of unset) delete next[k];
      append(c, { id, doc: next }); c.map.set(id, next); tidy(c);
      return clone(next);
    },
    async del(coll, id) {
      use(); const c = load(coll); id = docId(id);
      if (!c.map.has(id)) return false;
      append(c, { id, del: true }); c.map.delete(id); tidy(c);
      return true;
    },
    // Several records at once, in the order asked for; an id nobody has is left out.
    async getMany(coll, ids) { use(); const { map } = load(coll); return ids.map(docId).filter((id) => map.has(id)).map((id) => ({ id, ...clone(map.get(id)) })); },
    async list(coll, { where, search, sort = 'at', dir: order = 'desc', limit, offset } = {}) {
      use();
      if (!SORT_RE.test(sort)) throw new Error('bad sort field');
      const f = filterOf(where), s = searchOf(search), desc = order !== 'asc', lim = pageNum(limit), off = pageNum(offset), rows = [];
      for (const [id, d] of load(coll).map) if (matches(d, f) && found(d, s)) rows.push([id, d, sortText(d?.[sort])]);
      rows.sort(([ia, , a], [ib, , b]) => {
        if (a === null || b === null) { if (a !== b) return a === null ? 1 : -1; } // missing values last, whichever direction
        else { const r = textCmp(a, b); if (r) return desc ? -r : r; }
        return textCmp(ia, ib);
      });
      return rows.slice(off, lim ? off + lim : undefined).map(([id, d]) => ({ id, ...clone(d) }));
    },
    async count(coll, where, { search } = {}) { use(); const f = filterOf(where), s = searchOf(search); let n = 0; for (const d of load(coll).map.values()) if (matches(d, f) && found(d, s)) n++; return n; },
    async delWhere(coll, where) {
      use(); const c = load(coll), f = filterOf(where); let n = 0;
      for (const [id, d] of [...c.map]) if (matches(d, f)) { append(c, { id, del: true }); c.map.delete(id); n++; }
      tidy(c);
      return n;
    },
    async counter(name) {
      use(); name = cleanText(String(name));
      if (watch) { recheck(); const no = watch && refusal(name); if (no) throw no; }
      const next = (counters[name] || 0) + 1;
      try { writeAtomic(countersFile, JSON.stringify({ ...counters, [name]: next })); } catch (e) { refused(e); throw e; } // on disk first: a number handed out must never come back
      counters[name] = next;
      return next;
    },
    async tally() { use(); return tally(); },
    // Everything as it is at this moment: { coll, id, doc } for every record, then { counter, value } for every counter.
    // Only references are copied, so it costs next to no memory, and a record is replaced when it changes, never
    // changed in place: what is written while a slow reader is still taking the entries does not reach them.
    async *dump() {
      use();
      const all = [], nums = Object.entries(counters);
      for (const coll of everyColl()) { for (const [id, doc] of load(coll).map) all.push([coll, id, doc]); touch(lk); }
      for (const [coll, id, doc] of all) yield { coll, id, doc };
      for (const [counter, value] of nums) yield { counter, value };
    },
    // Puts `records` (as dump() gives them) in place of what is here. Everything is written beside the data files
    // first and takes their place only when the last record has arrived, so a source that fails half-way (a damaged
    // backup) or a full disk leaves this folder as it was. Only for the command line: nothing else may be writing.
    //   force  replace what is here; without it anything found here is a reason to refuse
    //   keep   collections whose present records stay, and win over the same record in `records`
    // A counter never goes back: a number that was printed on an invoice must not be given out twice.
    async restore(records, { force = false, keep = [] } = {}) {
      use();
      const had = tally();
      if (!force && !isEmpty(had)) throw notEmpty(had);
      const parts = new Map(), beaten = new Set(), nums = { ...counters }, out = { docs: {}, counters: 0, kept: {}, replaced: had };
      const file = (name) => path.join(dir, `${name}.jsonl`), flush = (p) => { fs.writeFileSync(p.fd, p.chunk.join('')); p.chunk = []; p.size = 0; touch(lk); };
      const add = (name, id, doc) => {
        let p = parts.get(name);
        if (!p) { const tmp = `${file(collName(name))}.restore`; parts.set(name, p = { tmp, fd: fs.openSync(tmp, 'w'), chunk: [], size: 0 }); }
        const line = JSON.stringify({ id, doc }) + '\n';
        p.chunk.push(line);
        if ((p.size += line.length) > 1 << 20) flush(p);
      };
      try {
        for await (const r of records) {
          if (r.counter !== undefined) { nums[r.counter] = Math.max(nums[r.counter] || 0, r.value); out.counters++; continue; }
          if (keep.includes(r.coll) && load(r.coll).map.has(r.id)) {
            if (saidAt(r.doc) <= saidAt(load(r.coll).map.get(r.id))) continue;
            beaten.add(`${r.coll}/${r.id}`);
          }
          add(r.coll, r.id, r.doc); out.docs[r.coll] = (out.docs[r.coll] || 0) + 1;
        }
        for (const name of keep) for (const [id, doc] of load(name).map) if (!beaten.has(`${name}/${id}`)) { add(name, id, doc); out.kept[name] = (out.kept[name] || 0) + 1; }
        for (const p of parts.values()) { flush(p); fs.fsyncSync(p.fd); fs.closeSync(p.fd); p.fd = null; }
        use();
      } catch (e) {
        for (const p of parts.values()) { if (p.fd !== null) fs.closeSync(p.fd); fs.rmSync(p.tmp, { force: true }); }
        throw e;
      }
      // The counters go first: should the machine stop between two of these steps, a number may be skipped but none can repeat.
      writeAtomic(countersFile, JSON.stringify(nums)); counters = Object.assign(Object.create(null), nums); noCounters = false;
      for (const name of everyColl()) { const c = colls.get(name); if (c) closeFd(c); colls.delete(name); if (!parts.has(name)) fs.rmSync(file(name), { force: true }); }
      for (const [name, p] of parts) fs.renameSync(p.tmp, file(name));
      syncDir(dir);
      compareNumbers();
      return out;
    },
    async ping() { use(); if (unsaved) probe(); return true; },
    // What a person has to put right before this store can do all of its work, in plain sentences (none: []).
    async problems() { use(); return !watch ? [] : watch.lost ? [{ code: 'COUNTERS_MISSING', message: missing(watch) }] : short().map(([name, t]) => ({ code: 'COUNTERS_BEHIND', message: behind(name, t) })); },
    async close() {
      if (closed) return;
      closed = true;
      for (const c of colls.values()) closeFd(c, true);
      colls.clear(); release(lk);
    },
  };
}

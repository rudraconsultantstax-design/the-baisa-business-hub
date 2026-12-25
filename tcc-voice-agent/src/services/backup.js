// One encrypted file with everything in storage: made on request, checked, and put back into this or another
// installation, whichever kind of storage either of them uses.
//
// The file, version 1:
//   bytes 0-7     TCCBAK01     what it is, and the version of this layout
//   bytes 8-15    key check    8 bytes made from BACKUP_KEY, to tell a wrong key from a damaged file
//   bytes 16-27   IV           12 random bytes, new for every file
//   then          content      AES-256-GCM; the 28 bytes above are covered by its check as well (AAD)
//   last 16       GCM tag      over everything before it: one changed or missing byte and the file is refused
// The content, once opened, is gzip of one JSON object per line:
//   {"backup":1,"app":"2.1.0","at":"2026-12-24T02:00:00.000Z","store":"postgres"}     first line
//   {"c":"clients","i":"tcc","d":{...}}                                               one for every record
//   {"n":"invoice:26-27","v":12}                                                      one for every counter
//   {"end":true,"records":1234,"counters":1}                                          last line
//
// BACKUP_KEY itself is used for nothing. Everything is made from it with HKDF-SHA256 (no salt) and a label:
//   tcc-voice-backup/encryption   the key of the file
//   tcc-voice-backup/download     the token that GET /backup asks for
//   tcc-voice-backup/key-check    the 8 bytes in the header
// So the program that fetches the file every night knows the token only, and cannot open what it fetched.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { cfg } from '../config/env.js';
import { db } from '../db/index.js';
import { NUMBERED, docId, stored } from '../db/file.js';
import { VERSION } from '../version.js';
import { eraseMark, isWithdrawal } from './privacy.js';
import { DEFAULTS } from './diary-settings.js';

const MAGIC = 'TCCBAK', LAYOUT = '01', HEAD = 28, TAG = 16;
export const MIN_KEY = 32;

// A reason to stop, worded for the person who has to act on it.
export class BackupError extends Error { constructor(message, extra) { super(message); this.code = 'BACKUP'; Object.assign(this, extra); } }

const derive = (label, bytes = 32) => Buffer.from(crypto.hkdfSync('sha256', cfg.backupKey, '', `tcc-voice-backup/${label}`, bytes));
export const backupToken = () => derive('download').toString('hex');
// Why no backup can be made, as a sentence; null when it can.
export function backupProblem() {
  const fix = 'Set BACKUP_KEY in the server settings to a long random text of 32 characters or more (openssl rand -hex 32 makes one), keep a copy of it away from this server, and restart.';
  if (!cfg.backupKey) return `Backups are not set up yet. ${fix}`;
  return cfg.backupKey.length < MIN_KEY ? `Backups are off, because BACKUP_KEY is shorter than ${MIN_KEY} characters and could be guessed. ${fix}` : null;
}
const needKey = () => { const p = backupProblem(); if (p) throw new BackupError(p); };

// ---- writing ----
async function* contentLines(info) {
  let text = JSON.stringify({ backup: 1, app: VERSION, at: info.at, store: db.kind }) + '\n';
  for await (const r of db.dump()) {
    if (r.counter !== undefined) { info.counters++; text += JSON.stringify({ n: r.counter, v: r.value }) + '\n'; }
    else { info.records++; text += JSON.stringify({ c: r.coll, i: r.id, d: r.doc }) + '\n'; }
    if (text.length > 1 << 16) { yield Buffer.from(text); text = ''; }
  }
  yield Buffer.from(text + JSON.stringify({ end: true, records: info.records, counters: info.counters }) + '\n');
}
const seal = (info) => async function* (zipped) {
  const iv = crypto.randomBytes(12), head = Buffer.concat([Buffer.from(MAGIC + LAYOUT), derive('key-check', 8), iv]);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive('encryption'), iv, { authTagLength: TAG });
  cipher.setAAD(head);
  const count = (b) => { info.bytes += b.length; return b; };
  yield count(head);
  for await (const chunk of zipped) yield count(cipher.update(chunk));
  cipher.final(); // GCM adds no bytes of its own at the end
  yield count(cipher.getAuthTag());
};
// Writes a backup into any stream, a little at a time: storage is read page by page and never held as a whole.
export async function writeBackup(dest, now = new Date()) {
  needKey();
  const info = { at: now.toISOString(), records: 0, counters: 0, bytes: 0 };
  await pipeline(contentLines(info), zlib.createGzip(), seal(info), dest);
  return info;
}
// As a file on this machine. It appears under its name only when it is complete, and never replaces another one.
export async function saveBackup(file, now) {
  needKey();
  if (fs.existsSync(file)) throw new BackupError(`There is already a file at "${file}". Nothing was written. Choose another name.`);
  const part = `${file}.part`;
  try {
    const info = await writeBackup(fs.createWriteStream(part, { mode: 0o600 }), now);
    fs.renameSync(part, file);
    return info;
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e?.syscall ? new BackupError(`The backup could not be written to "${file}": ${DISK[e.code] || e.message}. Nothing was saved.`) : e;
  }
}
const DISK = { ENOENT: 'that folder does not exist', EACCES: 'this program is not allowed to write there', EPERM: 'this program is not allowed to write there', EROFS: 'the disk is read-only', ENOSPC: 'the disk is full', EDQUOT: 'the disk is full', EISDIR: 'that is a folder' };

// ---- reading ----
const DAMAGED = 'This backup file is damaged or not complete: it was cut off or changed after it was made. Nothing was read from it into storage. Use another copy, or an earlier backup.';
function header(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (e) { throw new BackupError(e.code === 'ENOENT' ? `There is no file at "${file}".` : `The file "${file}" could not be opened (${e.message}).`); }
  try {
    const { size } = fs.fstatSync(fd), at = (pos, n) => { const b = Buffer.alloc(n); return b.subarray(0, fs.readSync(fd, b, 0, n, pos)); };
    const head = at(0, HEAD), name = head.toString('latin1', 0, 8);
    if (!name.startsWith(MAGIC)) throw new BackupError(`"${file}" is not a backup made by this app.`);
    if (name !== MAGIC + LAYOUT && name.length === 8) throw new BackupError(`"${file}" was made by a newer version of this app, which writes backups in another way. Update the app here first, then try again.`);
    if (size <= HEAD + TAG) throw new BackupError(DAMAGED);
    if (!crypto.timingSafeEqual(head.subarray(8, 16), derive('key-check', 8))) throw new BackupError(`"${file}" was made with another BACKUP_KEY, so it cannot be opened here. Set BACKUP_KEY to the key that was in use when this backup was made, then try again. Storage was not touched.`);
    return { head, tag: at(size - TAG, TAG), end: size - TAG - 1 };
  } catch (e) { throw e.syscall ? new BackupError(`The file "${file}" could not be read (${e.message}).`) : e; } finally { fs.closeSync(fd); }
}
// The records and counters of a file, in the form db.restore() takes. They are handed out as they are read, BEFORE
// the check at the end of the file has been made: only a reader that waits for the end may act on them. It throws
// unless every byte is as it was written. `info` receives what the first line says.
export async function* readBackup(file, info = {}) {
  needKey();
  const { head, tag, end } = header(file);
  const open = crypto.createDecipheriv('aes-256-gcm', derive('encryption'), head.subarray(16), { authTagLength: TAG });
  open.setAAD(head); open.setAuthTag(tag);
  const text = zlib.createGunzip(), read = pipeline(fs.createReadStream(file, { start: HEAD, end }), open, text);
  read.catch(() => {}); // looked at below; a reader that stops early must not leave it unhandled
  let first = true, last = null, records = 0, counters = 0;
  const entry = (line) => {
    if (last) throw new Error('something after the last line');
    const r = JSON.parse(line);
    if (first) { first = false; if (r.backup !== 1) throw new Error('no first line'); Object.assign(info, { at: r.at, app: r.app, store: r.store }); return null; }
    if (r.end) { last = r; return null; }
    if (r.n !== undefined) { counters++; return { counter: r.n, value: r.v }; }
    records++; return { coll: r.c, id: r.i, doc: r.d };
  };
  try {
    let rest = '';
    text.setEncoding('utf8');
    for await (const chunk of text) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) { let e; try { e = entry(line); } catch { throw new BackupError(DAMAGED); } if (e) yield e; }
    }
    await read; // the check over the whole file is made at its very end
    if (rest || !last || last.records !== records || last.counters !== counters) throw new BackupError(DAMAGED);
  } catch (e) {
    throw e instanceof BackupError ? e : new BackupError(e?.syscall ? `The file "${file}" could not be read to the end (${e.message}).` : DAMAGED);
  }
}
// Opens a file, reads all of it and counts what is inside. Storage is not needed and not touched.
export async function checkBackup(file) {
  const info = { docs: {}, counters: {} };
  for await (const r of readBackup(file, info)) { if (r.counter !== undefined) info.counters[r.counter] = r.value; else info.docs[r.coll] = (info.docs[r.coll] || 0) + 1; }
  return info;
}

// ---- putting one back ----
// These outlive a restore: the do-not-call list, consent, and how often somebody was already called today. A person who asked after the backup was made not to be called, or took consent back,
// must not be called because an older copy of the data is in place again. (Where the backup is the newer of the
// two, its later word counts.)
const KEEP = ['suppression', 'consent', 'dial_slots'];
// A backup made while the file with the invoice numbers was missing or behind would have old numbers given out again.
// The invoices in it show which were used, so no counter comes back lower than they say.
async function* withCounters(records, raised) {
  const top = new Map();
  const up = (counter, value) => { const n = top.get(counter) || 0; top.delete(counter); if (n > value) raised[counter] = n; return { counter, value: Math.max(n, value) }; };
  for await (const r of records) {
    if (r.counter !== undefined) { yield up(r.counter, r.value); continue; }
    const s = r.coll === NUMBERED.coll && typeof r.doc?.[NUMBERED.field] === 'string' ? NUMBERED.series(r.doc[NUMBERED.field].trim()) : null;
    if (s && s[1] > (top.get(s[0]) || 0)) top.set(s[0], s[1]);
    yield r;
  }
  for (const counter of [...top.keys()]) yield up(counter, 0);
}
// Whose data was erased after the backup was made, by the marks in the activity log, and which keys are in use now.
// Both are later words than the backup's: an erased person does not come back, and a key that was replaced because it
// had leaked does not work again. An account that is younger than the backup is the one a new server made for itself on
// its first start: it knows nothing of what happened since, so there the backup's keys count.
const PERSON = { calls: (d) => [d.customer, d.to], leads: (d) => [d.number], consent: (d) => (isWithdrawal(d) ? [] : [d.number]), campaign_contacts: (d) => [d.to], dial_slots: (d) => [d.to], outbox: (d) => [d.number], site_leads: (d) => [d.phone], bookings: (d) => [d.number] };
async function laterWords(madeAt) {
  const erased = (await db.list('audit', { where: { action: 'privacy.erase' } })).filter((a) => a.at > madeAt && a.detail?.mark), clients = await db.list('clients');
  return { erased, marks: new Set(erased.map((a) => a.detail.mark)), clients: new Map(clients.filter((c) => !(c.at > madeAt)).map((c) => [c.id, c])), own: clients.filter((c) => c.internal).map((c) => c.id), gone: new Set(), keys: [] };
}
function isErased(r, now) {
  if (!now.marks.size || !PERSON[r.coll] || !r.doc) return false;
  for (const n of PERSON[r.coll](r.doc)) for (const id of n ? (r.coll === 'site_leads' ? now.own : [r.doc.clientId]) : []) { const m = eraseMark(id, n); if (now.marks.has(m)) { now.gone.add(m); return true; } }
  return false;
}
function keysInUse(r, now) {
  const cur = r.coll === 'clients' && now.clients.get(r.id), keep = {};
  if (cur) for (const k of ['apiKeyHash', 'apiKeyHint', 'eventSecret']) if (cur[k] && cur[k] !== r.doc[k]) keep[k] = cur[k];
  // The address of the calendar is a key too, and its number only ever goes up.
  if (cur && (cur.diary?.feedNo || 1) > (r.doc.diary?.feedNo || 1)) keep.diary = { ...DEFAULTS, ...r.doc.diary, feedNo: cur.diary.feedNo };
  if (Object.keys(keep).length) now.keys.push(String(r.doc.name || r.id));
  return keep;
}
// A campaign that was running would go on ringing at the next tick, also those people who were called after the
// backup was made: it cannot know about them. So it waits for a person. And text that an earlier version still let
// into its files is put right as on every write, or Postgres would refuse the whole restore.
async function* safeToUse(records, paused, now, later) {
  for await (const r of records) {
    if (r.counter !== undefined) { yield r; continue; }
    if (isErased(r, later)) continue;
    const doc = { ...stored(r.doc), ...keysInUse(r, later) }, stop = r.coll === 'campaigns' && doc?.status === 'running';
    if (stop) paused.push(String(doc.name || r.id));
    yield { coll: r.coll, id: docId(r.id), doc: stop ? { ...doc, status: 'paused', pausedAt: now.toISOString() } : doc };
  }
}
export const total = (docs) => Object.values(docs).reduce((s, n) => s + n, 0);

// The whole file is opened and checked before storage is looked at, and storage changes in one step at the end: a
// file that is wrong in any way leaves everything as it was. With `force` what is in storage now is saved to a
// backup of its own first (beside the file, the same key), so that the wrong file is not the end of it.
export async function restoreBackup(file, { force = false, now = new Date() } = {}) {
  const info = await checkBackup(file), had = await db.tally(), raised = {}, paused = [];
  const full = total(had.docs) || had.counters;
  if (full && !force) throw new BackupError(`Storage is not empty, so nothing was changed. It holds ${listed(had.docs) || 'counters only'}. A new installation creates your own account by itself on its first start, so this is normal there too. To replace what is there with the backup, run the same command again with --force: what is there now is saved to a file of its own first.`, { tally: had });
  let before = null;
  if (full) {
    before = path.join(path.dirname(path.resolve(file)), `before-restore-${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}.tccbackup`);
    try { await saveBackup(before, now); } catch (e) { throw new BackupError(`Nothing was changed, because what is in storage now could not be saved first. ${e.message}`); }
  }
  const later = await laterWords(info.at);
  let done;
  try { done = await db.restore(withCounters(safeToUse(readBackup(file), paused, now, later), raised), { force, keep: KEEP }); }
  catch (e) { throw e instanceof BackupError ? e : new BackupError(`The backup could not be put back, and storage is as it was: ${DISK[e?.code] || (e?.code === 'STORE_NOT_EMPTY' ? 'something else wrote to it in the meantime' : e?.message || e)}.`); }
  for (const { id, ...entry } of later.erased) await db.put('audit', id, entry); // for the next restore, and for whoever asks
  return { ...done, at: info.at, app: info.app, from: info.store, before, raised, paused, erased: later.gone.size, keys: later.keys, compared: later.clients.size > 0 };
}
export const NAMES = {
  clients: ['client account', 'client accounts'], agents: ['assistant', 'assistants'], calls: ['call', 'calls'], leads: ['lead', 'leads'], usage: ['usage record', 'usage records'], invoices: ['invoice', 'invoices'],
  suppression: ['do-not-call entry', 'do-not-call entries'], consent: ['consent record', 'consent records'], bookings: ['appointment', 'appointments'], diary_blocks: ['closed time in the diary', 'closed times in the diary'], campaigns: ['campaign', 'campaigns'], campaign_contacts: ['campaign contact', 'campaign contacts'], audit: ['activity log entry', 'activity log entries'], site_leads: ['website enquiry', 'website enquiries'],
  dial_slots: ['entry for the daily call limit', 'entries for the daily call limit'],
};
export const listed = (docs) => Object.entries(docs).map(([c, n]) => `${n} ${NAMES[c] ? NAMES[c][n === 1 ? 0 : 1] : `in "${c}"`}`).join(', ');

// ---- when the last one was fetched ----
export const lastBackup = () => db.get('jobs', 'backup:last');
export const noteBackup = (info, now = new Date()) => db.put('jobs', 'backup:last', { at: now.toISOString(), madeAt: info.at, bytes: info.bytes, records: info.records });

// What a list on a screen needs beyond its rows: a search by number or name, how many there are in all, and a mark
// on every number that must not be called, or not yet, so that no screen offers to ring somebody who asked for no more calls.
import { db } from '../db/index.js';
import { isSuppressed } from './compliance.js';
import { ValidationError } from './clients.js';

const SEARCH_MAX = 60; // enough for any name; a longer text is cut to it
const WHERE = { calls: { names: ['name'], numbers: ['customer', 'to'] }, leads: { names: ['name'], numbers: ['number'] }, suppression: { names: ['number'], numbers: ['number'] } }; // a blocked number has no name

// What somebody typed into a search box, as a search the stores understand (null: nothing was typed). A number is
// kept as +919829012345 and typed in many ways (98290 12345, 098290-12345, Hindi digits), so a text that is made of
// digits and the signs between them is compared digit by digit; anything else is looked for in the name. NFC: a letter
// that keyboards send in two ways (ड़ as one sign, or as ड and a dot) is looked for in the one way it is usually kept.
export function searchFor(coll, q) {
  if (q === undefined) return null;
  if (typeof q !== 'string') throw new ValidationError('Send one text to search for (q), not several.');
  const text = q.normalize('NFC').replace(/[०-९]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0x966 + 48)).replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, SEARCH_MAX);
  if (!text) return null;
  const digits = /^[\d\s()+./-]+$/.test(text) ? text.replace(/\D/g, '').replace(/^0+(?=\d)/, '') : '';
  return digits ? WHERE[coll].numbers.map((f) => [f, digits]) : WHERE[coll].names.map((f) => [f, text]);
}

const personOf = (r) => r.customer || r.to || r.number || r.phone || '';
// Who may have asked for no more calls, on a call that nobody has listened to and marked as handled yet. Such calls are
// few, so they are read whole; what they are is decided in services/analysis.js (optOutCheck: 'stop' or 'times').
const UNSURE = [{ followUpKind: 'check' }, { optOutCheck: 'stop' }, { optOutCheck: 'times' }];
async function maybeOptedOut(clientIds) {
  const calls = await Promise.all(clientIds.flatMap((clientId) => UNSURE.map((why) => db.list('calls', { where: { clientId, followUp: 'open', ...why } }))));
  return new Set(calls.flat().map((c) => `${c.clientId}:${personOf(c)}`));
}
// Adds `doNotCall: true` to the rows whose number is on the do-not-call list of their client (or on the one that
// covers every client), and `listenFirst: true` to every row about somebody who may have asked: not only to that one
// call, because a later call with them, or their lead, would otherwise offer to ring them. Worked out for the answer
// and never saved: a number can come off the list again, and a call gets listened to.
// `clientId` is for rows that do not name their client themselves.
export async function withDoNotCall(rows, clientId) {
  const key = (r) => `${r.clientId || clientId}:${personOf(r)}`, everyone = (r) => `*:${personOf(r)}`;
  const people = new Map(rows.filter(personOf).map((r) => [key(r), r]));
  const listed = new Set((await db.getMany('suppression', [...new Set([...people.values()].flatMap((r) => [key(r), everyone(r)]))])).map((s) => s.id));
  // An entry can have run out. Whether it still counts is decided in one place, the one that stops a call.
  const blocked = new Set();
  for (const [k, r] of people) if ((listed.has(k) || listed.has(everyone(r))) && await isSuppressed(r.clientId || clientId, personOf(r))) blocked.add(k);
  const unsure = await maybeOptedOut([...new Set([...people.values()].map((r) => r.clientId || clientId))].filter(Boolean));
  return rows.map((r) => (blocked.has(key(r)) ? { ...r, doNotCall: true } : personOf(r) && unsure.has(key(r)) ? { ...r, listenFirst: true } : r));
}

// One page of a list, and how many rows there are in all.
export async function page(coll, { where, q, limit, offset }) {
  const search = searchFor(coll, q);
  const [rows, total] = await Promise.all([db.list(coll, { where, search, limit, offset }), db.count(coll, where, { search })]);
  return { rows: coll === 'suppression' ? rows : await withDoNotCall(rows), total };
}

// A list that is saved to a file leaves the app, and it is a list of people. The activity log keeps who took which
// list and how many rows it had - never whose.
export const DOWNLOAD_MAX = 5000;
const DOWNLOADS = ['calls', 'leads', 'followups', 'bookings'];
export function downloadOf({ what, rows } = {}) {
  if (!DOWNLOADS.includes(what)) throw new ValidationError(`Say which list was downloaded (what): ${DOWNLOADS.join(', ')}.`);
  if (!Number.isInteger(rows) || rows < 0 || rows > DOWNLOAD_MAX) throw new ValidationError(`Say how many rows the file has (rows): a whole number up to ${DOWNLOAD_MAX}.`);
  return { what, rows };
}

// Everything this service tells a client's own systems (the address in webhookUrl), so that each event arrives.
// An event is written down first and sent straight away in the background. If the receiver does not take it,
// whatever it answers, it is tried again after the waits below: a workflow that is switched off in n8n answers 404,
// and that is an evening's outage, not a reason to forget a caller. After the last try the event is marked as given
// up and the team is told, once a day for each client. `id` is the same on every try, so a receiver can drop a repeat.
//
// An event holds a person's number and what they wanted, so it is kept only for as long as it may still be sent.
// Once it has arrived, its kind, the times, the number of tries and the answer are all that stay. An erase request
// and the retention run remove events that are still waiting (services/privacy.js).
import { db } from '../db/index.js';
import { getClient, ValidationError } from './clients.js';
import { ist } from './compliance.js';
import { audit } from './audit.js';
import { undeliveredAlert } from './alerts.js';
import { notifyTeam } from '../integrations/notify.js';
import { resolvesPublic } from '../util/net.js';
import { hmac, sha256, newId, normalizePhone } from '../util/ids.js';
import { log } from '../util/log.js';

const MINUTE = 60000;
export const WAITS = [1, 5, 30, 120, 720]; // minutes from one try to the next; the last one is about 15 hours after the first
const MAX_TRIES = WAITS.length + 1;
const TIMEOUT_MS = 5000;
const later = (now, minutes) => new Date(now.getTime() + minutes * MINUTE).toISOString();
// A try somebody starts by hand is counted, but it does not use up one of the tries that come by themselves: whoever
// repairs the receiver presses the button several times, and the event must still arrive afterwards.
const usedTries = (row) => row.tries - (row.byHand || 0);
const keyOf = (clientId, eventId) => `${clientId}:${eventId}`;
// The same facts always give the same id, so an event that is reported twice is one event.
export const eventIdOf = (...parts) => 'evt_' + sha256(parts.join(':')).slice(0, 16);

// ---- one message to the receiver ----
// Signed with the secret the client has now:  X-TCC-Signature: sha256=<hmac(eventSecret, body)>. A new secret or a
// corrected address therefore also counts for the events that were still waiting. The body of the answer is never
// read: nothing in it is needed, and it could be anything of any length. -> { ok, code, why }
async function post(client, body, { quick = 0 } = {}) {
  if (!client?.webhookUrl) return { ok: false, code: null, why: 'no address is set' };
  // The address was checked when it was saved; DNS can change, so it is checked again at the moment of sending.
  if (!(await resolvesPublic(client.webhookUrl))) return { ok: false, code: null, why: 'the address does not lead to a public server' };
  const headers = { 'Content-Type': 'application/json', 'X-TCC-Signature': 'sha256=' + hmac(client.eventSecret || '', body) };
  for (let i = 0; ; i++) {
    let r;
    try {
      const res = await fetch(client.webhookUrl, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      r = { ok: res.ok, code: res.status, why: `answered ${res.status}` };
      res.body?.cancel?.().catch(() => {});
    } catch (e) { r = { ok: false, code: null, why: e?.name === 'TimeoutError' ? `no answer within ${TIMEOUT_MS / 1000} seconds` : 'the address could not be reached' }; }
    // A receiver that is only busy for a moment gets its quick second and third chance, as part of the same try.
    if (r.ok || i >= quick || (r.code && r.code !== 429 && r.code < 500)) return r;
    await new Promise((done) => setTimeout(done, 400 * 2 ** i));
  }
}
// What an answer means, for the person who looks after the receiver.
export function meaning({ ok, code, why }) {
  if (ok) return `The receiver answered ${code}, so events arrive.`;
  if (code === 404) return 'The receiver answered 404: nothing is listening at this address. In n8n, check that the workflow is switched on and that this is its production address, not the test one.';
  if (code === 410) return 'The receiver answered 410: this address is gone for good. Enter the new address.';
  if (code === 401 || code === 403) return `The receiver answered ${code}: it refused the message. If it checks the signature, make sure it has the current signing secret.`;
  if (code >= 300 && code < 400) return `The receiver answered ${code}: it points to another address. Events are not sent on, so enter the final address itself.`;
  if (code === 429) return 'The receiver answered 429: it is getting more messages than it accepts at the moment.';
  if (code >= 500) return `The receiver answered ${code}: something went wrong inside it. Look at its own log.`;
  if (code) return `The receiver answered ${code} and did not take the message.`;
  if (/^no answer/.test(why)) return `The receiver gave ${why}. It may have got the message all the same. It has to answer first and do its work afterwards: in n8n, set the Webhook node to respond immediately.`;
  return `The message did not arrive: ${why}.`;
}

// ---- writing down, taking a try, noting the answer ----
const numberIn = (data) => normalizePhone(data?.number || data?.phone || data?.customer) || undefined; // whom an erase request has to find it by
// -> the stored row, or null when this very event is on record already. If storage fails, the row comes back all the
// same (`unsaved`) and is sent once from memory: better one try than none.
async function keep(client, type, data, id) {
  const now = new Date(), at = now.toISOString(), key = keyOf(client.id, id);
  const row = { clientId: client.id, eventId: id, type, number: numberIn(data), body: JSON.stringify({ id, type, clientId: client.id, at, data }), status: 'waiting', tries: 0, nextAt: later(now, WAITS[0]), at };
  try { return (await db.insert('outbox', key, row)) ? { id: key, ...row } : null; }
  catch (e) { log.error('events', 'an event could not be written down and is sent once from memory', { clientId: client.id, type, error: e.message }); return { id: key, ...row, unsaved: true }; }
}

// Two copies of the service, or two passes at once, may look at the same event. Only the one whose insert wins sends
// try number n. The winner first writes down that this try is taken and when the next one is due, and only then
// sends: a server that stops in the middle leaves an event that is tried again, never one that is forgotten.
const CLAIM_IS_OLD = 10 * MINUTE;
async function claim(row, n, now, byHand) {
  const id = `${row.id}:${n}`;
  if (!(await db.insert('outbox_tries', id, { clientId: row.clientId, eventId: row.eventId, at: now.toISOString() }))) {
    // Taken long ago, and the event still does not know of it: that server stopped in between. The next try is free.
    const held = await db.get('outbox_tries', id), cur = held && await db.get('outbox', row.id);
    if (cur?.tries === n - 1 && now.getTime() - new Date(held.at).getTime() > CLAIM_IS_OLD) await db.patch('outbox', row.id, { tries: n, nextAt: now.toISOString() });
    return false;
  }
  const cur = await db.get('outbox', row.id);
  if (!cur?.body || cur.tries !== n - 1) { await db.del('outbox_tries', id); return false; } // sent, or erased, since it was read
  const next = byHand ? [cur.nextAt, later(now, 1)].sort().at(-1) : later(now, WAITS[usedTries(cur)] ?? 10); // the button only keeps a pass from sending at the same moment
  await db.patch('outbox', row.id, { tries: n, ...(byHand ? { byHand: (cur.byHand || 0) + 1 } : {}), ...(cur.status === 'waiting' ? { nextAt: next } : {}) });
  return true;
}
async function settle(row, client, n, r, { now, byHand, used = usedTries(row) + (byHand ? 0 : 1) }) {
  const seen = { lastAt: now.toISOString(), code: r.code, result: r.why };
  const end = r.ok ? 'delivered' : r.code === 410 || used >= MAX_TRIES || !client?.webhookUrl ? 'given_up' : null;
  if (!end) return db.patch('outbox', row.id, seen); // the time of its next try was set when this one was taken
  await db.patch('outbox', row.id, { ...seen, status: end, nextAt: null, ...(r.ok ? { body: undefined, number: undefined } : {}) });
  await db.delWhere('outbox_tries', { clientId: row.clientId, eventId: row.eventId });
  // Nobody is told about an address that was taken away on purpose, or about a try somebody is watching.
  if (r.ok || byHand || !client?.webhookUrl) return;
  if (await db.insert('jobs', `events-undelivered:${client.id}:${ist(now).day}`, { clientId: client.id, at: now.toISOString() })) {
    await notifyTeam(undeliveredAlert({ client, host: new URL(client.webhookUrl).host, type: row.type, why: r.why, tries: n }), { clientId: client.id });
  }
}
// Never throws: a delivery that goes wrong must not disturb whoever started it.
async function attempt(row, client, { now = new Date(), quick = 0, byHand = false } = {}) {
  const n = row.tries + 1;
  let onRecord = !row.unsaved;
  if (onRecord) {
    try { if (!(await claim(row, n, now, byHand))) return { ok: false, code: null, why: 'it is being sent at this moment', busy: true }; }
    catch (e) {
      log.error('events', 'storage failed while an event was being sent', { clientId: row.clientId, type: row.type, error: e.message });
      if (n > 1) return { ok: false, code: null, why: 'storage is not available' }; // still on record: a later pass sends it
      onRecord = false; // the first try needs no storage, so it goes out all the same
    }
  }
  const r = await post(client, row.body, { quick });
  if (!r.ok) log.warn('events', 'event not delivered', { clientId: row.clientId, type: row.type, tries: n, why: r.why });
  if (onRecord) await settle(row, client, n, r, { now, byHand }).catch((e) => log.error('events', 'the answer to an event could not be saved', { clientId: row.clientId, type: row.type, error: e.message }));
  return r;
}

// ---- sending ----
// Writes the event down, sends it and waits for the answer. -> { skipped } without an address, { delivered: true },
// or { delivered: false, error }; what was not delivered is tried again by the scheduler.
export async function emitClientEvent(client, type, data, { id = newId('evt') } = {}) {
  if (!client?.webhookUrl) return { skipped: true };
  return deliver(client, await keep(client, type, data, id), id);
}
async function deliver(client, row, id) {
  if (!row) return { delivered: (await db.get('outbox', keyOf(client.id, id)).catch(() => null))?.status === 'delivered', duplicate: true };
  const r = await attempt(row, client, { quick: 2 });
  return r.ok ? { delivered: true } : { delivered: false, error: r.why };
}

// A client's endpoint can be slow or down. That must never hold up our answer to the voice engine, which would
// then repeat its webhook: events are sent in the background, each with its own time limit. Only so many are held in
// memory at once; one that finds no room is still written down, and the next pass of the scheduler sends it.
const inFlight = new Set();
const MAX_IN_FLIGHT = 500;
function track(work) {
  const p = work.catch((e) => { log.error('events', 'event delivery failed', { error: e.message }); return { delivered: false, error: e.message }; }).finally(() => inFlight.delete(p));
  inFlight.add(p);
  return p;
}
export function queueClientEvent(client, type, data, opts) {
  if (!client?.webhookUrl) return null;
  if (inFlight.size < MAX_IN_FLIGHT) return track(emitClientEvent(client, type, data, opts));
  log.warn('events', 'many events are waiting to be sent; this one was written down and goes out with the next pass', { clientId: client.id, type });
  track(keep(client, type, data, opts?.id || newId('evt')));
  return null;
}
// For events that must not be lost if the server stops right now: they are on record when this resolves, and the
// function it gives back starts sending them. `events` is a list of [type, data, id].
export async function keepClientEvents(client, events) {
  if (!client?.webhookUrl) return () => {};
  const rows = [];
  for (const [type, data, id = newId('evt')] of events) rows.push(await keep(client, type, data, id));
  return () => { for (const row of rows) if (row && inFlight.size < MAX_IN_FLIGHT) track(deliver(client, row)); };
}
// For shutdown and tests: wait until the events being sent right now have been answered or have failed. What failed
// is on record and is tried again after the restart.
export async function flushClientEvents(timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  while (inFlight.size && Date.now() < until) {
    let t;
    await Promise.race([Promise.allSettled([...inFlight]), new Promise((r) => { t = setTimeout(r, Math.max(1, until - Date.now())); })]);
    clearTimeout(t);
  }
  return { waiting: inFlight.size };
}

// One scheduler pass: every event whose next try is due is started, in the background, so that a receiver that takes
// its time holds up neither the dialer nor the other clients. -> how many were started
const PER_PASS = 100;
export async function sendDueEvents(now = new Date()) {
  let started = 0;
  for (const row of await db.list('outbox', { where: { status: 'waiting' }, sort: 'nextAt', dir: 'asc', limit: PER_PASS })) {
    if (row.nextAt > now.toISOString() || inFlight.size >= MAX_IN_FLIGHT) break;
    const client = await getClient(row.clientId);
    // All tries are used up, but the server stopped before it could write down how the last one ended.
    track(usedTries(row) >= MAX_TRIES ? settle(row, client, row.tries, { ok: false, code: row.code ?? null, why: row.result || 'no answer on record' }, { now, used: MAX_TRIES }) : attempt(row, client, { now }));
    started++;
  }
  return started;
}

// ---- for the console ----
// The latest events of one client, without what was in them.
export const listDeliveries = async (clientId, limit = 50) => (await db.list('outbox', { where: { clientId }, sort: 'at', dir: 'desc', limit }))
  .map(({ eventId, type, status, tries, at, lastAt = null, nextAt, code = null, result = null, body }) => ({ eventId, type, status, tries, at, lastAt, nextAt: status === 'waiting' ? nextAt : null, code, result, canResend: !!body }));

export async function resendEvent(clientId, eventId, actor = 'admin') {
  const row = await db.get('outbox', keyOf(clientId, eventId));
  if (!row) return null;
  if (!row.body) throw new ValidationError('This event has arrived, so what was in it has been deleted and it cannot be sent again. The call itself is still in the call list.');
  const client = await getClient(clientId);
  if (!client?.webhookUrl) throw new ValidationError('No address is set for this client. Enter one under "Send call results to" first.');
  const r = await attempt({ id: keyOf(clientId, eventId), ...row }, client, { byHand: true });
  if (r.busy) throw new ValidationError('This event is being sent at this moment. Look again in a minute.');
  await audit(actor, 'event.resend', clientId, { eventId, type: row.type, delivered: r.ok });
  return { delivered: r.ok, status: r.code, note: r.ok ? 'Sent again. The receiver has it now.' : `Not delivered. ${meaning(r)}` };
}

// One signed event that somebody is waiting to see arrive: sent once and not written down, so what is in it is kept
// nowhere. For test events and practice calls. -> { ok, code, why } or null without an address
export const sendOnce = async (client, type, data, id = newId('evt')) => (client?.webhookUrl
  ? post(client, JSON.stringify({ id, type, clientId: client.id, at: new Date().toISOString(), data })) : null);

// The answer says what the receiver said, by its status code or the reason; what it wrote back is never passed on.
export async function sendTestEvent(client) {
  if (!client.webhookUrl) throw new ValidationError('No address is set for this client. Enter one under "Send call results to" first.');
  const id = newId('evt');
  const r = await sendOnce(client, 'test', { message: 'This is a test event. No call was made.' }, id);
  return { delivered: r.ok, status: r.code, eventId: id, note: meaning(r) };
}

// The secret events are signed with. It is shown once, here or when the client is added, and can only be replaced.
export async function rotateEventSecret(id, actor = 'admin') {
  if (!(await getClient(id))) return null;
  const eventSecret = newId('whsec');
  await db.patch('clients', id, { eventSecret });
  await audit(actor, 'client.rotate_event_secret', id);
  return eventSecret;
}

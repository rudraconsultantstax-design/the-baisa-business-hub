// Outbound campaigns: upload a list, the scheduler dials it at a controlled pace inside the legal
// window, retries no-answers, and stops for anyone who opts out.
import { db } from '../db/index.js';
import { ARCHETYPES, agentKeysFor, buildAgentSpec, varLabel } from '../verticals/index.js';
import { getClient, ValidationError } from './clients.js';
import { callDocId } from './calls.js';
import { normalizePhone, isValidE164, newId } from '../util/ids.js';
import { parseCsvDetailed } from '../util/csv.js';
import { notifyTeam } from '../integrations/notify.js';
import { audit } from './audit.js';
import { log } from '../util/log.js';
import { envNum } from '../config/env.js';

const MAX_CONTACTS = () => envNum('CAMPAIGN_MAX_CONTACTS', 5000);
const STUCK_MINUTES = 30;
const MAX_OPEN = () => envNum('CAMPAIGN_MAX_OPEN', 50);
// Per-contact values are spoken by the assistant: same shape rules as a single call (calls.js).
const cleanVars = (v) => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([k]) => /^[a-z_][a-z0-9_]{0,40}$/i.test(k)).slice(0, 30).map(([k, x]) => [k, String(x ?? '').slice(0, 300)]));
const CALLBACK_HOURS = 20; // "call me tomorrow"

// Which column holds the number to ring. People name it a dozen ways ("Mobile No.", "Contact Number",
// "WhatsApp", "Customer Mobile"), so the usual names are known and the rest are recognised by shape.
const PHONE_COLS = ['phone', 'mobile', 'number', 'to', 'to_number', 'contact', 'phone_number', 'mobile_number', 'मोबाइल', 'फोन', 'फ़ोन', 'नंबर', 'नम्बर', 'मोबाइल_नंबर', 'मोबाइल_नम्बर', 'फोन_नंबर', 'फ़ोन_नंबर'];
const PHONE_SHAPE = /^(?:(?:[a-z]+_)?(?:phone|mobile|mob|cell|cellphone|contact|whatsapp|telephone|tel|ph)(?:_(?:no|num|number|phone|mobile))?|(?:customer|client|patient|lead)_(?:no|number))$/;
// How each person agreed to sales calls. The screens and guides call the column "permission".
const CONSENT_COLS = ['consent_ref', 'permission'];
const isPhoneCol = (h) => PHONE_COLS.includes(h) || PHONE_SHAPE.test(h);

function readCsv(text, scriptVars = []) {
  const { header, rows } = parseCsvDetailed(text);
  // The phone column is the one that holds the most real numbers: a "Contact" column of names loses to "Mobile No".
  const filled = (h) => rows.filter((r) => isValidE164(normalizePhone(r.values[h]))).length;
  const rank = (h) => (PHONE_COLS.includes(h) ? PHONE_COLS.indexOf(h) : PHONE_COLS.length + header.indexOf(h));
  const cols = header.filter(isPhoneCol).map((h) => ({ h, n: filled(h) })).sort((a, b) => b.n - a.n || rank(a.h) - rank(b.h)).map((x) => x.h);
  const contacts = rows.map((r) => {
    const col = cols.find((c) => r.values[c]);
    const vars = Object.fromEntries(Object.entries(r.values).filter(([k]) => (!CONSENT_COLS.includes(k) || scriptVars.includes(k)) && (!cols.includes(k) || scriptVars.includes(k))));
    const name = vars.name || vars['नाम'] || vars['ग्राहक_का_नाम'];
    if (name && !vars.customer_name) vars.customer_name = name;
    return { to: col ? r.values[col] : '', vars, consentRef: r.values.consent_ref || r.values.permission || null, line: r.line, problem: r.problem };
  });
  return { header, contacts, phoneCol: cols[0] || null };
}
export const contactsFromCsv = (text) => readCsv(text).contacts;

export async function createCampaign({ clientId, name, agentKey, contacts = [], csv, startAt, ratePerMin = 10, maxAttempts = 2, retryMinutes = 120, defaultVars = {}, consentRef = null, start = false }, actor = 'admin') {
  const client = await getClient(clientId);
  if (!client) throw new ValidationError(`unknown client ${clientId}`);
  if (!ARCHETYPES[agentKey] || !agentKeysFor(client).includes(agentKey)) throw new ValidationError(`agent "${agentKey}" is not enabled for this client`);
  if (ARCHETYPES[agentKey].category === 'inbound') throw new ValidationError('inbound agents cannot run outbound campaigns');
  if (!name || String(name).trim().length < 2) throw new ValidationError('campaign name is required');
  // What the script says aloud for each person. Without it the assistant would speak a blank, and the call would
  // be refused when its turn came (MISSING_VARIABLES). The list is the script's own: a missing name is the one gap
  // most scripts cope with, but not one that opens by asking for the person by name.
  const spec = buildAgentSpec(client, agentKey);
  const needs = spec.required;
  // Column name first (that is what has to be typed into the file), then what it means.
  const inWords = (names) => names.map((n) => (varLabel(n) === n ? n : `${n} (${varLabel(n)})`)).join(', ');
  const file = csv ? readCsv(csv, spec.vars) : null;
  const list = file ? file.contacts : contacts;
  if (!Array.isArray(list) || !list.length) throw new ValidationError('at least one contact is required');
  if (file && !file.phoneCol) throw new ValidationError(`The file has no phone number column. Name one column "Phone" or "Mobile". Columns found: ${file.header.join(', ') || 'none'}.`);
  if (list.length > MAX_CONTACTS()) throw new ValidationError(`a campaign can hold at most ${MAX_CONTACTS()} contacts`);

  const startDate = startAt ? new Date(startAt) : null;
  if (startDate && Number.isNaN(startDate.getTime())) throw new ValidationError('start_at is not a valid date and time (use ISO 8601, e.g. 2026-07-10T04:30:00Z)');
  const open = (await db.list('campaigns', { where: { clientId }, limit: 1000 })).filter((c) => ['draft', 'running', 'paused'].includes(c.status)).length;
  if (open >= MAX_OPEN()) throw new ValidationError(`this account already has ${open} open campaigns; finish or cancel some first`);

  // Everything is checked in memory first, so a refused upload leaves nothing behind.
  const id = newId('cmp');
  const now = new Date().toISOString();
  const base = cleanVars(defaultVars);
  const seen = new Set(); const rows = []; let invalid = 0, duplicates = 0, incomplete = 0;
  // Which rows were left out and why: row numbers only (the line in the file, or the place in the list), never the data.
  const skipped = [];
  const skip = (c, i, reason) => { invalid++; if (skipped.length < 20) skipped.push({ row: file ? c.line : i + 1, reason }); };
  list.forEach((c, i) => {
    const to = normalizePhone(c?.to ?? c?.phone ?? c?.to_number);
    if (file && c.problem) return skip(c, i, c.problem);
    if (!isValidE164(to)) return skip(c, i, 'no valid phone number');
    if (seen.has(to)) { duplicates++; return; }
    const vars = { ...base, ...cleanVars(c.vars) };
    const missing = needs.filter((v) => !String(vars[v] ?? '').trim());
    if (missing.length) { incomplete++; return skip(c, i, `missing ${inWords(missing)}`); }
    seen.add(to);
    rows.push({ to, vars, consentRef: String(c.consentRef || c.consent_ref || consentRef || '').slice(0, 120) || null });
  });
  const n = rows.length;
  if (!n && incomplete) throw new ValidationError(`No contact could be added. This assistant speaks these details, so every row needs them: ${needs.join(', ')}. In plain words: ${needs.map(varLabel).join(', ')}. Add them as columns in the file with exactly those column names, or send one value for everyone as variables.${file ? ` Columns found in the file: ${file.header.join(', ') || 'none'}.` : ''}`);
  if (!n) throw new ValidationError(`no valid phone numbers found in the contact list${file ? ` (column "${file.phoneCol}")` : ''}. Use 10-digit mobile numbers, or full numbers starting with +.`);
  const campaign = {
    id, clientId, name: String(name).trim().slice(0, 120), agentKey, status: start ? 'running' : 'draft',
    startAt: startDate ? startDate.toISOString() : now, ratePerMin: Math.min(60, Math.max(1, Number(ratePerMin) || 10)),
    maxAttempts: Math.min(5, Math.max(1, Number(maxAttempts) || 2)), retryMinutes: Math.max(15, Number(retryMinutes) || 120),
    total: n, invalid, duplicates, requiredColumns: needs, skipped, createdAt: now, at: now,
  };
  await db.put('campaigns', id, campaign);
  for (let i = 0; i < n; i++) {
    await db.put('campaign_contacts', `${id}:${String(i + 1).padStart(5, '0')}`, {
      campaignId: id, clientId, ...rows[i], status: 'queued', attempts: 0, nextAt: null, seq: i + 1, ord: String(i + 1).padStart(6, '0'), purged: false, at: now,
    });
  }
  await audit(actor, 'campaign.create', id, { clientId, agentKey, total: n });
  return campaign;
}

export async function campaignStats(id) {
  const rows = await db.list('campaign_contacts', { where: { campaignId: id } });
  const by = {}; const outcomes = {};
  for (const r of rows) { by[r.status] = (by[r.status] || 0) + 1; if (r.outcome) outcomes[r.outcome] = (outcomes[r.outcome] || 0) + 1; }
  const done = by.done || 0;
  return { total: rows.length, ...by, outcomes, connected: done, connectRate: rows.length ? +((done / rows.length) * 100).toFixed(1) : 0, pending: (by.queued || 0) + (by.retry || 0) + (by.calling || 0) };
}
export async function getCampaign(id) { const c = await db.get('campaigns', id); return c ? { id, ...c, stats: await campaignStats(id) } : null; }
export const listCampaigns = (clientId) => db.list('campaigns', { where: clientId ? { clientId } : undefined, sort: 'createdAt', dir: 'desc', limit: 200 });
export const listContacts = (id, { limit = 500 } = {}) => db.list('campaign_contacts', { where: { campaignId: id }, sort: 'ord', dir: 'asc', limit });

// A cancelled campaign has nobody left to call: contacts that were still waiting say so, instead of
// showing as "still to call" for ever. A call that is ringing right now keeps its own result.
async function cancelWaiting(campaignId) {
  for (const status of ['queued', 'retry']) {
    for (const c of await db.list('campaign_contacts', { where: { campaignId, status } })) await db.patch('campaign_contacts', c.id, { status: 'cancelled', nextAt: null });
  }
}

const TRANSITIONS = { start: ['draft', 'paused'], pause: ['running'], cancel: ['draft', 'running', 'paused'] };
export async function setCampaignStatus(id, action, actor = 'admin') {
  const c = await db.get('campaigns', id);
  if (!c) return null;
  if (!TRANSITIONS[action]?.includes(c.status)) throw new ValidationError(`cannot ${action} a campaign that is ${c.status}`);
  const status = { start: 'running', pause: 'paused', cancel: 'cancelled' }[action];
  await db.patch('campaigns', id, { status, [`${status}At`]: new Date().toISOString(), pauseReason: null, pauseCode: null });
  if (action === 'cancel') await cancelWaiting(id);
  await audit(actor, `campaign.${action}`, id);
  return getCampaign(id);
}

function scheduleRetry(camp, contact, reason, now) {
  const attempts = contact.attempts || 0;
  if (attempts >= (camp?.maxAttempts || 2)) return { status: 'failed', lastCode: reason, nextAt: null };
  return { status: 'retry', lastCode: reason, nextAt: new Date(now.getTime() + (camp?.retryMinutes || 120) * 60000).toISOString() };
}

const NO_CREDIT = 'The voice service has no credit left, so calls do not go through.';
// Called by the webhook processor when a campaign call ends or fails to connect. A report applies only to
// the call it is about: `callId` (and `attempt`, for the moment before the engine has answered with an id).
// `callAt`: the time the customer named ("this evening", "kal 11 baje"), when it was understood: they are rung then, not a
// day later. `byPerson`: they named one that was not understood, so a person of the team keeps it: the contact is settled,
// and the call goes on the follow-up list (services/events.js).
export async function onCallResult({ contactId, callId = null, attempt = null, kind, outcome = null, reason = null, noCredit = false, byPerson = false, callAt = null, now = new Date() }) {
  const contact = await db.get('campaign_contacts', contactId);
  if (!contact) return null;
  const camp = await db.get('campaigns', contact.campaignId);
  const at = { endedAt: now.toISOString() };
  const settled = (o) => ({ status: 'done', outcome: o, nextAt: null, lastCode: null, ...at });
  const conversation = kind === 'completed' && !['no_response', 'callback'].includes(outcome); // one that ends the contact

  const current = !callId || (contact.callId ? contact.callId === String(callId) : attempt == null || Number(attempt) === (contact.attempts || 0));
  if (!current) {
    // A late report about an earlier attempt. The newer call cannot be taken back, but a conversation that did
    // happen is not forgotten: once the newer call ends, this person is not put back in the queue.
    if (!conversation || ['done', 'blocked', 'cancelled'].includes(contact.status)) return null;
    if (contact.status === 'calling') return db.patch('campaign_contacts', contactId, { earlier: { callId: String(callId), outcome } });
    return db.patch('campaign_contacts', contactId, settled(outcome));
  }

  let patch;
  if (kind === 'completed') {
    // 'retry' or 'failed' at this point came from this same call: the engine said "disconnected" before it said
    // "completed", or the report was so late that the call was given up on. The conversation is what happened.
    if (contact.status !== 'calling' && !(callId && ['retry', 'failed'].includes(contact.status))) return null;
    if (outcome === 'no_response') patch = contact.earlier ? settled(contact.earlier.outcome) : scheduleRetry(camp, contact, 'no_response', now);
    else if (outcome === 'callback') {
      // "Abhi busy hoon, kal call karna": ring again the next day, if the campaign still has an attempt left.
      const again = byPerson ? {} : scheduleRetry(camp, contact, 'callback_requested', now);
      patch = again.status === 'retry' ? { ...again, nextAt: (callAt || new Date(now.getTime() + CALLBACK_HOURS * 3600000)).toISOString() } : settled(outcome);
    } else patch = settled(outcome);
  } else {
    if (contact.status !== 'calling') return null; // a failure status never reopens or rewrites a result
    if (noCredit && !contact.earlier) {
      // The voice account has no credit left: nobody was rung, and nobody will be until a person adds some.
      await db.del('dial_claims', claimId(contactId, contact.attempts));
      if (camp?.status === 'running') await db.patch('campaigns', camp.id || contact.campaignId, { status: 'paused', pausedAt: now.toISOString(), pauseReason: NO_CREDIT, pauseCode: 'NO_CREDIT' });
      if (camp && await db.insert('jobs', `campaign-no-credit:${contact.campaignId}:${nextIstDay(now).toISOString().slice(0, 10)}`, { at: now.toISOString() })) notifyTeam(`Campaign "${camp.name}" for ${(await db.get('clients', contact.clientId))?.name || contact.clientId} has been paused. ${NO_CREDIT} Nobody was marked as tried. Add credit, then start the campaign again.`, { clientId: contact.clientId, campaignId: contact.campaignId });
      return db.patch('campaign_contacts', contactId, { status: camp?.status === 'cancelled' ? 'cancelled' : 'queued', attempts: Math.max(0, (contact.attempts || 1) - 1), lastCode: 'NO_CREDIT', nextAt: null, ...at });
    }
    patch = contact.earlier ? settled(contact.earlier.outcome) : scheduleRetry(camp, contact, reason || 'failed', now);
  }
  if (patch.status === 'retry' && camp?.status === 'cancelled') patch = { status: 'cancelled', lastCode: patch.lastCode, nextAt: null };
  return db.patch('campaign_contacts', contactId, { ...patch, ...at });
}

// The dialer marks a contact "being rung" before it asks the engine, and writes the call down when the engine
// answers. Two things can leave a call that did go out with nothing written under its own id:
//   - the server is stopped hard in between: the contact is marked as being rung (or given up on for want of a
//     report) and has no call id;
//   - the engine gives no clear answer (a timeout, a 5xx) and dials all the same: the contact waits for another
//     try with the stand-in id "unconfirmed_..." that placeCall wrote down for the dial nobody could confirm.
// The report of that call then arrives for a call nobody knows — but the contact is still waiting: same client,
// same number, same assistant. That contact is the one, so the person is not rung again for the same attempt.
// The stand-in call row becomes the dial record of the real call (same slot of the day, same minutes held, which
// the report then lets go like any other call's), so the call list shows the call once.
// -> what the call record should say about it, or null.
const STAND_IN = /^unconfirmed/;
const WAITING_CODES = ['no_webhook', 'DIAL_UNCONFIRMED'];
export async function adoptLostDial({ clientId, to, agentKey, callId, engine = null }) {
  if (!clientId || !to || !callId) return null;
  const waiting = (c) => (!c.callId || STAND_IN.test(String(c.callId))) && c.calledAt
    && (c.status === 'calling' || (['retry', 'failed'].includes(c.status) && WAITING_CODES.includes(c.lastCode)));
  const rows = (await db.list('campaign_contacts', { where: { clientId, to }, sort: 'calledAt', dir: 'desc' })).filter(waiting);
  for (const c of rows) {
    const camp = await db.get('campaigns', c.campaignId);
    if (!camp || camp.agentKey !== agentKey) continue;
    if (c.callId) await foldStandIn({ clientId, standIn: String(c.callId), callId: String(callId), engine });
    await db.patch('campaign_contacts', c.id, { callId: String(callId) });
    log.warn('campaigns', 'a call with no dial record was matched to the contact that was being rung', { campaignId: c.campaignId, unconfirmedDial: !!c.callId });
    return { source: 'campaign', campaignId: c.campaignId, contactId: c.id, attempt: c.attempts || 1 };
  }
  return null;
}
// The row written for a dial nobody could confirm is moved under the id the call turned out to have. Written first,
// removed second: if the server stops in between, the call is listed twice for a while, never lost.
async function foldStandIn({ clientId, standIn, callId, engine }) {
  const [old] = await db.list('calls', { where: { clientId, callId: standIn }, limit: 1 });
  if (!old) return false;
  const { id: oldId, ...row } = old;
  const on = engine || row.engine;
  await db.insert('calls', callDocId(on, callId), { ...row, engine: on, callId, status: 'queued', failureReason: null, endedAt: null, unconfirmedAs: standIn });
  await db.del('calls', oldId);
  return true;
}

// ---- one dial per contact and attempt ----
// "Is this contact due?" followed by "mark it as being rung" is two steps, and two passes at the same moment (two
// copies of the server on one database, or a pass that overlaps the next) can both get through the first. So the
// right to ring a contact for a given attempt is taken with an insert that only one of them can win — the way the
// daily limit takes its slot. There is one claim per contact and attempt, whatever the time on the clock, so no
// two passes can each hold one. A server that stops between taking the claim and marking the contact leaves the
// claim behind with the contact still waiting: once that claim is STUCK_MINUTES old, a pass lets it go and takes
// its own (see takeClaim), so the contact is free again after half an hour instead of never.
const claimId = (contactId, attempt) => `${contactId}:${attempt}`;
async function takeClaim(id, doc, now) {
  if (await db.insert('dial_claims', id, doc)) return true;
  const held = await db.get('dial_claims', id);
  if (!held?.at || now.getTime() - new Date(held.at).getTime() <= STUCK_MINUTES * 60000) return false;
  // Only the claim that was read is removed (matched on its time), so a pass that is a moment behind cannot remove
  // the fresh claim another pass has just taken in its place.
  await db.delWhere('dial_claims', { contactId: doc.contactId, attempt: doc.attempt, at: held.at });
  return db.insert('dial_claims', id, doc);
}
let lastClaimSweep = 0;
export async function sweepDialClaims(now = new Date(), { force = false } = {}) {
  if (!force && Date.now() - lastClaimSweep < 3600000) return 0;
  lastClaimSweep = Date.now();
  const cutoff = new Date(now.getTime() - DAY_MS).toISOString();
  let n = 0;
  try {
    for (const c of await db.list('dial_claims', { sort: 'at', dir: 'asc', limit: 500 })) if (c.at < cutoff && await db.del('dial_claims', c.id)) n++;
  } catch { /* housekeeping must never stop the dialer */ }
  return n;
}

// Who can put a refusal right decides what the dialer does with it. placeCall says so in `scope`; a refusal
// without one is read from its code: 'account' = nothing will go through until a person changes something,
// 'time' = outside calling hours, 'contact' = about this one number only.
const ACCOUNT_CODES = ['CLIENT_INACTIVE', 'MINUTE_CAP', 'TRIAL_CAP', 'DLT_REQUIRED', 'UNKNOWN_CLIENT', 'AGENT_NOT_LIVE', 'AGENT_NOT_ENABLED', 'AGENT_NOT_PROVISIONED'];
function scopeOf(r) {
  if (['account', 'time', 'contact'].includes(r.scope)) return r.scope;
  if (r.code === 'OUTSIDE_WINDOW') return 'time';
  if (ACCOUNT_CODES.includes(r.code)) return 'account';
  if (!r.blocked && !r.code && (r.status === 400 || r.status === 409)) return 'account'; // assistant not switched on, or not set up yet
  return 'contact';
}
function accountReason(r) {
  const said = r.scope || r.blocked ? r.reason || r.error : null;
  const text = said || (r.status === 409 ? 'This assistant is not set up on the voice service yet. Set up the assistants for this account first.' : 'This assistant is not switched on for this account.');
  return /[.!?]$/.test(text) ? text : text + '.';
}

// 00:00 India time on the day after `now` (India has no clock changes).
const IST_MS = 5.5 * 3600000, DAY_MS = 86400000;
const nextIstDay = (now) => new Date((Math.floor((now.getTime() + IST_MS) / DAY_MS) + 1) * DAY_MS - IST_MS);

const isDue = (c, now) => c.status === 'queued' || (c.status === 'retry' && (!c.nextAt || new Date(c.nextAt) <= now));

// How many calls this pass may place. A bucket that fills at rate_per_min and never carries a whole spare call
// from one pass to the next, so 1 a minute is one call a minute however often the dialer runs.
function pace(camp, now, tickSeconds) {
  const last = camp.paceAt ? new Date(camp.paceAt).getTime() : null;
  const elapsed = last == null ? 0 : Math.min(tickSeconds, (now.getTime() - last) / 1000);
  const earned = last == null ? Math.max(1, (camp.ratePerMin * tickSeconds) / 60) : Math.max(0, (camp.ratePerMin * elapsed) / 60); // the first pass may always ring someone
  const tokens = (last == null ? 0 : Number(camp.paceCarry) || 0) + earned;
  const budget = Math.floor(tokens + 1e-9);
  return { budget, paceAt: now.toISOString(), paceCarry: Math.max(0, +(tokens - budget).toFixed(6)) };
}

// One scheduler pass. `placeCall` is injected (tests swap it); `shouldStop` lets a shutdown end the pass
// between two dials instead of in the middle of one.
export async function tick({ placeCall, now = new Date(), tickSeconds = 30, shouldStop = () => false } = {}) {
  const summary = { campaigns: 0, dialed: 0, blocked: 0, retried: 0, completed: 0 };
  await sweepDialClaims(now);
  for (const listed of await db.list('campaigns', { where: { status: 'running' } })) {
    if (shouldStop()) break;
    if (new Date(listed.startAt) > now) continue;
    summary.campaigns++;
    const client = await getClient(listed.clientId);
    if (!client) { await db.patch('campaigns', listed.id, { status: 'cancelled', cancelReason: 'client missing' }); await cancelWaiting(listed.id); continue; }
    const all = await db.list('campaign_contacts', { where: { campaignId: listed.id }, sort: 'ord', dir: 'asc' });

    // Calls that never reported back are treated as not connected.
    for (const c of all.filter((x) => x.status === 'calling' && x.calledAt && now - new Date(x.calledAt) > STUCK_MINUTES * 60000)) {
      Object.assign(c, c.earlier ? { status: 'done', outcome: c.earlier.outcome, nextAt: null } : scheduleRetry(listed, c, 'no_webhook', now));
      await db.patch('campaign_contacts', c.id, { status: c.status, lastCode: c.lastCode ?? null, nextAt: c.nextAt, ...(c.status === 'done' ? { outcome: c.outcome } : {}) }); summary.retried++;
    }

    const due = all.filter((c) => isDue(c, now));
    if (due.length) {
      const { budget, ...paceState } = pace(listed, now, tickSeconds);
      await db.patch('campaigns', listed.id, paceState);
      let dialed = 0, tried = 0, engineDown = 0;
      for (const c of due) {
        // Refused contacts do not use up the pace, but a pass looks at a bounded number of them.
        if (dialed >= budget || tried >= budget + 20 || shouldStop()) break;
        // Pause and cancel take effect at once: the campaign is read again before every dial.
        const camp = await db.get('campaigns', listed.id);
        if (!camp || camp.status !== 'running') break;
        const cur = await db.get('campaign_contacts', c.id);
        if (!cur || !isDue(cur, now)) continue; // a result or another pass got there first
        tried++;
        const attempt = (cur.attempts || 0) + 1;
        // Only one pass may ring this contact for this attempt, however many look at it at the same moment.
        const claim = claimId(c.id, attempt);
        if (!(await takeClaim(claim, { campaignId: listed.id, contactId: c.id, attempt, at: now.toISOString() }, now))) continue;
        const before = { status: cur.status, attempts: cur.attempts || 0, calledAt: cur.calledAt ?? null, callId: cur.callId ?? null, lastCode: cur.lastCode ?? null, nextAt: cur.nextAt ?? null };
        // No call was made for this attempt after all: the contact is as it was, and may be claimed again.
        const putBack = async (patch = before) => { await db.patch('campaign_contacts', c.id, patch); await db.del('dial_claims', claim); };
        // Claim the contact before the engine is asked to ring, so nothing else can ring the same person meanwhile
        // and a result that arrives faster than the engine's own answer still finds its contact.
        await db.patch('campaign_contacts', c.id, { status: 'calling', attempts: attempt, calledAt: now.toISOString(), callId: null, lastCode: null });
        let r;
        try { r = await placeCall({ client, agentKey: camp.agentKey, to: cur.to, vars: cur.vars, consentRef: cur.consentRef, campaignId: listed.id, contactId: c.id, attempt, source: 'campaign', now }); }
        catch (e) { await putBack(); throw e; }

        if (r.ok) {
          const callId = String(r.callId);
          await db.patch('campaign_contacts', c.id, { callId });
          summary.dialed++; dialed++; engineDown = 0;
          // The result may already be in (it can beat the engine's answer to us): apply it now rather than wait.
          const record = await db.get('calls', callDocId(r.engine || client.engine, callId));
          if (record?.status === 'failed' || (record?.status === 'completed' && record.processedAt)) await onCallResult({ contactId: c.id, callId, kind: record.status, outcome: record.outcome, reason: record.failureReason, now });
          continue;
        }
        const scope = scopeOf(r);
        // Nothing else will go through right now (outside calling hours, or calls still on the line hold the last
        // minutes of a limit). The pass ends here and the campaign stays as it is: the next pass tries again.
        if (scope === 'time') { await putBack(); break; }
        if (scope === 'account') {
          // Nothing for this campaign can go through until a person changes something. Leave every contact as it
          // was, stop, and say why — rather than marking the whole list as tried and failed.
          await putBack();
          const still = await db.get('campaigns', listed.id);
          if (still?.status === 'running') {
            const pauseReason = accountReason(r);
            await db.patch('campaigns', listed.id, { status: 'paused', pausedAt: now.toISOString(), pauseReason, pauseCode: r.code || (r.status === 409 ? 'AGENT_NOT_READY' : 'AGENT_NOT_ENABLED') });
            await audit('scheduler', 'campaign.pause', listed.id, { code: r.code || r.status || null });
            await notifyTeam(`Campaign "${camp.name}" for ${client.name} has been paused. ${pauseReason} No contact was marked as tried. Put this right, then start the campaign again.`, { clientId: client.id, campaignId: listed.id });
            summary.paused = (summary.paused || 0) + 1;
          }
          break;
        }
        if (r.code === 'DIAL_UNCONFIRMED') {
          // Nobody can say whether the phone rang. The attempt counts, and this person is not rung again today
          // on a guess: the next try, if the campaign has one left, is tomorrow at the earliest.
          const next = scheduleRetry(camp, { attempts: attempt }, 'DIAL_UNCONFIRMED', now);
          if (next.status === 'retry' && new Date(next.nextAt) < nextIstDay(now)) next.nextAt = nextIstDay(now).toISOString();
          await db.patch('campaign_contacts', c.id, { ...next, callId: r.callId ? String(r.callId) : before.callId });
          summary.retried++; summary.unconfirmed = (summary.unconfirmed || 0) + 1;
          log.warn('campaigns', 'dial not confirmed', { campaignId: listed.id });
          if (++engineDown >= 3) break; // three in a row: the voice service is not answering, so stop asking for this pass
          continue;
        }
        if (r.code === 'CALL_FAILED') {
          // The call was placed and failed at once (the engine's report arrived before its own answer). It is a
          // call like any other that did not connect: the attempt counts and the usual retry applies.
          if (r.callId) await db.patch('campaign_contacts', c.id, { callId: String(r.callId) });
          await onCallResult({ contactId: c.id, callId: r.callId || null, kind: 'failed', reason: r.failureReason || 'failed', now });
          summary.dialed++; dialed++; engineDown = 0; summary.retried++;
          continue;
        }
        const untried = { attempts: before.attempts, calledAt: before.calledAt, callId: before.callId };
        // Refused for this one contact and trying again will not help (do-not-call, no consent, not a phone
        // number, a blank in the script that was not filled in): no call was made, so no attempt is used.
        if ((r.blocked || r.code) && !r.retryable) { await putBack({ ...untried, status: 'blocked', lastCode: r.code || 'REFUSED', nextAt: null }); summary.blocked++; continue; }
        if (r.blocked) { // e.g. FREQUENCY_CAP, DND_UNAVAILABLE: try later, without counting an attempt
          await putBack({ ...untried, status: 'retry', lastCode: r.code, nextAt: new Date(now.getTime() + 6 * 3600000).toISOString() }); summary.retried++; continue;
        }
        // The engine refused the call or could not be reached. The attempt still counts, so a number the engine
        // never accepts is not asked for again and again without end.
        await db.patch('campaign_contacts', c.id, { ...scheduleRetry(camp, { attempts: attempt }, 'engine_error', now), callId: before.callId }); summary.retried++;
        log.warn('campaigns', 'dial failed', { campaignId: listed.id, error: r.error });
        if (++engineDown >= 3) break; // three in a row: the voice service is not answering, so stop asking for this pass
      }
    }

    const st = await campaignStats(listed.id);
    // Read again before closing: a pause or cancel made during the pass must not be overwritten by "completed".
    if (!st.pending && (await db.get('campaigns', listed.id))?.status === 'running') { await db.patch('campaigns', listed.id, { status: 'completed', completedAt: now.toISOString() }); summary.completed++; }
  }
  return summary;
}

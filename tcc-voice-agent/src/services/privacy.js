// DPDP Act 2023 data-principal rights + storage limitation.
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { normalizePhone, isValidE164, hmac } from '../util/ids.js';
import { maskPhone } from '../util/log.js';
import { getClient, ValidationError } from './clients.js';
import { audit } from './audit.js';
import { sent as recentAlerts } from '../integrations/notify.js';

// A do-not-call request also leaves a mark on the consent ledger: "this person took consent back, on this day".
export const isWithdrawal = (c) => c.purpose === 'withdrawal';

// Every place one phone number is kept for one client. A call is matched on the person we spoke to and on the
// number we dialled: a call that never connected is still a record about that person.
async function held(clientId, n) {
  const calls = new Map();
  for (const where of [{ clientId, customer: n }, { clientId, to: n }]) for (const c of await db.list('calls', { where })) calls.set(c.id, c);
  const client = await getClient(clientId);
  const consent = await db.list('consent', { where: { clientId, number: n } });
  return {
    calls: [...calls.values()],
    leads: [await db.get('leads', `${clientId}:${n}`)].filter(Boolean),
    consent: consent.filter((c) => !isWithdrawal(c)),
    // The client's own do-not-call entry and the one that applies to every client.
    suppression: [await db.get('suppression', `${clientId}:${n}`), await db.get('suppression', `*:${n}`)].filter(Boolean),
    // The note that this person took consent back, for this client and for every client. Like the do-not-call entry it outlives an erasure.
    withdrawals: [...consent.filter(isWithdrawal), ...(await db.list('consent', { where: { clientId: '*', number: n } })).filter(isWithdrawal)],
    campaignContacts: await db.list('campaign_contacts', { where: { clientId, to: n } }),
    bookings: (await db.list('bookings', { where: { clientId, number: n } })).map(({ pending, ...b }) => b), // appointments, cancelled ones included
    // Today's and yesterday's count of calls to this number (the daily limit); cleared by itself after two days.
    dialSlots: await db.list('dial_slots', { where: { clientId, to: n } }),
    // Events about this person that the client's own system has not taken yet. One that has arrived names nobody any more.
    undeliveredEvents: [...await db.list('outbox', { where: { clientId, number: n } }), ...await summariesNaming(clientId, n)].map(({ body, ...e }) => ({ ...e, data: JSON.parse(body || '{}').data ?? null })),
    // Enquiries from the public website belong to the internal account.
    siteLeads: client?.internal ? await db.list('site_leads', { where: { phone: n } }) : [],
  };
}

// An evening summary that has not arrived yet can name a person who waits for a call back, by a masked number.
const summariesNaming = async (clientId, n) => (await db.list('outbox', { where: { clientId, type: 'daily.summary' } })).filter((e) => e.body && !e.number && String(e.body).includes(maskPhone(n)));
// Stands for one person of one client in the activity log. Made with a key of this installation, because a plain
// fingerprint of a phone number is found by trying all numbers. It lets a restored backup leave this person out.
export const eraseMark = (clientId, n) => hmac(`erase:${cfg.webhookSecret || ''}`, `${clientId}:${n}`).slice(0, 32);

// Both requests are about exactly one person. Without a client and a real number the look-ups below would be
// for "no client" or "no number at all", which matches every call whose caller was not captured - and an erase
// would wipe them. The routes refuse such a request first; this is the same rule for any other caller.
function subjectOf(clientId, number) {
  const n = normalizePhone(number);
  if (!clientId || !isValidE164(n)) throw new ValidationError('A privacy request needs the account and one full phone number, for example +919829012345.');
  return n;
}

// Right of access: everything we hold about one phone number for one client.
export async function exportSubject(clientId, number) {
  const n = subjectOf(clientId, number);
  return { clientId, number: n, exportedAt: new Date().toISOString(), ...(await held(clientId, n)) };
}

// The console shows the last few team alerts, and an alert names the number it is about ("callback needed for …").
// Those of this client that mention the erased number are dropped from that list.
function forgetAlerts(clientId, n, internal) {
  let dropped = 0;
  for (let i = recentAlerts.length - 1; i >= 0; i--) {
    const a = recentAlerts[i];
    const theirs = a.meta?.clientId ? a.meta.clientId === clientId : internal;
    if (theirs && n && String(a.message).includes(n)) { recentAlerts.splice(i, 1); dropped++; }
  }
  return dropped;
}

// Right to erasure. The do-not-call entry is deliberately KEPT (it is how "never call me again" is honoured), and
// so is the mark that this person took consent back: without it, a sales call with nothing but a consent reference
// would be accepted again once the block is lifted. Usage rows and invoices are kept because they carry no
// personal data — only seconds and amounts for billing.
export async function eraseSubject(clientId, number, actor = 'admin') {
  const n = subjectOf(clientId, number);
  const client = await getClient(clientId);
  // What the assistant booked in the business's own Cal.com is out of reach here: the answer says so.
  const inCalcom = (await db.list('bookings', { where: { clientId, number: n } })).filter((b) => b.calUid).length;
  // A call that was followed up has a small note of who marked it and when (followup_marks, under the call's id).
  // It says nothing about the person, but it is about their call, so it goes with it.
  const callIds = new Set();
  for (const where of [{ clientId, customer: n }, { clientId, to: n }]) for (const c of await db.list('calls', { where })) callIds.add(c.id);
  const counts = {
    calls: (await db.delWhere('calls', { clientId, customer: n })) + (await db.delWhere('calls', { clientId, to: n })),
    leads: (await db.del('leads', `${clientId}:${n}`)) ? 1 : 0,
    consent: await eraseConsent(clientId, n),
    campaignContacts: await db.delWhere('campaign_contacts', { clientId, to: n }),
    dialSlots: await db.delWhere('dial_slots', { clientId, to: n }),
    bookings: await db.delWhere('bookings', { clientId, number: n }),
    undeliveredEvents: (await db.delWhere('outbox', { clientId, number: n })) + await forgetSummaries(clientId, n), // and with that they are not sent any more
    siteLeads: client?.internal ? await db.delWhere('site_leads', { phone: n }) : 0,
    alerts: forgetAlerts(clientId, n, !!client?.internal),
  };
  for (const id of callIds) await db.del('followup_marks', id);
  await audit(actor, 'privacy.erase', `${clientId}:${n.slice(0, 6)}****`, { ...counts, mark: eraseMark(clientId, n) });
  return { clientId, erased: counts, ...(inCalcom ? { inCalcom, note: `${inCalcom} ${inCalcom === 1 ? 'appointment of this person is' : 'appointments of this person are'} also in your Cal.com. Delete ${inCalcom === 1 ? 'it' : 'them'} there.` } : {}), suppressionKept: true, withdrawalKept: (await db.list('consent', { where: { clientId, number: n } })).some(isWithdrawal) };
}
async function forgetSummaries(clientId, n) { let gone = 0; for (const e of await summariesNaming(clientId, n)) if (await db.del('outbox', e.id)) gone++; return gone; }
// The consent records themselves (reference, wording, address they came from) go; the withdrawal mark stays.
async function eraseConsent(clientId, n) {
  let gone = 0;
  for (const c of await db.list('consent', { where: { clientId, number: n } })) if (!isWithdrawal(c) && await db.del('consent', c.id)) gone++;
  return gone;
}

// Rows that are past retention, oldest first. Only rows not yet cleared are read, so the job stays fast however
// much history accumulates. A row that is old but still in use (a contact waiting in a paused campaign) is stepped over.
async function sweep(coll, cutoff, now, { batch, maxBatches, ready = () => true, blank }) {
  let cleared = 0, offset = 0;
  for (let i = 0; i < maxBatches; i++) {
    const rows = await db.list(coll, { where: { purged: false }, sort: 'at', dir: 'asc', limit: batch, offset });
    let old = 0;
    for (const r of rows) {
      if (!(r.at && r.at < cutoff)) continue;
      old++;
      if (!ready(r)) { offset++; continue; }
      await db.patch(coll, r.id, { ...blank(r), purged: true, purgedAt: now.toISOString() });
      cleared++;
    }
    if (old < rows.length || rows.length < batch) break; // reached rows that are still within retention
  }
  return cleared;
}

// Leads and campaign rows saved by earlier versions carry no "purged" mark, so the sweep cannot see them. They are
// marked on the first purge after each start: one read through the table, which also covers a restored backup.
const marked = new Set();
async function markOlderRows(coll, batch) {
  if (marked.has(coll)) return;
  for (let offset = 0; ; offset += batch) {
    const rows = await db.list(coll, { sort: 'at', dir: 'asc', limit: batch, offset });
    for (const r of rows) if (r.purged === undefined) await db.patch(coll, r.id, { purged: false });
    if (rows.length < batch) break;
  }
  marked.add(coll);
}

const FINISHED = ['done', 'failed', 'blocked', 'cancelled'];

// Storage limitation: after RETENTION_DAYS strip what was said and who said it — transcripts, recordings, captured
// details, names, summaries and notes — from call logs, leads and finished campaign rows. Phone numbers, outcomes,
// durations, the do-not-call list, usage totals and invoices stay. An appointment counts from the day it was for.
export async function purgeExpired(now = new Date(), { batch = 1000, maxBatches = 20 } = {}) {
  const cutoff = new Date(now.getTime() - cfg.retentionDays * 86400000).toISOString();
  const opts = { batch, maxBatches };
  const purged = await sweep('calls', cutoff, now, { ...opts, blank: (c) => ({ transcript: '', recordingUrl: null, extracted: null, summary: null, name: '', ...(c.followUpNote ? { followUpNote: '' } : {}) }) });
  await markOlderRows('leads', batch);
  const leads = await sweep('leads', cutoff, now, { ...opts, blank: () => ({ name: '', summary: null, intent: null, details: null, neededBy: null, objection: null, callbackTime: null, promised: null }) });
  await markOlderRows('campaign_contacts', batch);
  const campaignContacts = await sweep('campaign_contacts', cutoff, now, { ...opts, ready: (c) => FINISHED.includes(c.status), blank: () => ({ vars: {} }) });
  const bookings = await sweep('bookings', cutoff, now, { ...opts, blank: () => ({ name: '', reason: '' }) });
  // Events sent to the clients' own systems: one that never arrived still holds what was said, and one that did is only a
  // line in a list. Both go.
  const events = await dropOlder('outbox', cutoff, opts) + await dropOlder('outbox_tries', cutoff, opts);
  return { purged, leads, campaignContacts, bookings, events, cutoff };
}
async function dropOlder(coll, cutoff, { batch, maxBatches }) {
  let gone = 0;
  for (let i = 0; i < maxBatches; i++) {
    const old = (await db.list(coll, { sort: 'at', dir: 'asc', limit: batch })).filter((r) => r.at < cutoff);
    for (const r of old) if (await db.del(coll, r.id)) gone++;
    if (old.length < batch) break;
  }
  return gone;
}

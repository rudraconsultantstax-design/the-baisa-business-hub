// Reseller console API (/api/admin): cross-tenant operations. Admin key only.
import { Router } from 'express';
import { db } from '../db/index.js';
import { wrap } from '../middleware.js';
import * as clients from '../services/clients.js';
import { diaryOn } from '../services/diary-settings.js';
import * as billing from '../services/billing.js';
import * as campaigns from '../services/campaigns.js';
import { overview } from '../services/stats.js';
import { listDeliveries, resendEvent, sendTestEvent, rotateEventSecret } from '../services/outbox.js';
import { runOnce } from '../services/scheduler.js';
import { TIERS, MIN_TERM_MONTHS, TRIAL_MINUTES } from '../config/tiers.js';
import { ARCHETYPES, TIER_AGENT_LIMIT, LANGUAGES, sampleLine, agentKeysFor } from '../verticals/index.js';
import { TRADES } from '../verticals/trades/index.js';
import { engineStatus } from '../engines/index.js';
import { audit } from '../services/audit.js';
import { monthLabel } from '../util/money.js';
import { log } from '../util/log.js';
import { isDeepStrictEqual } from 'node:util';
import { whole, lim, phoneFrom, subject, NEED_PHONE, sendToAssistants } from './tenant.js';
import * as compliance from '../services/compliance.js';
import * as numbers from '../services/numbers.js';
import { voiceChoices, fixedVoice } from '../engines/voices.js';
import { withRecording } from '../services/recordings.js';
import { page, withDoNotCall, downloadOf } from '../services/lists.js';

export const adminApi = Router();
const month = (q) => (billing.isMonth(q) ? q : billing.monthKey());

export const catalog = () => ({
  tiers: Object.values(TIERS).map((t) => ({ ...t, agentLimit: TIER_AGENT_LIMIT[t.key] })), minTermMonths: MIN_TERM_MONTHS, trialMinutes: TRIAL_MINUTES, languages: LANGUAGES,
  verticals: TRADES.map(({ vertical: v, open }) => ({ key: v.key, label: v.label, short: v.short, open, persona: v.persona, agents: v.agents, callWindow: v.callWindow || null, sampleServices: v.sampleServices, sample: sampleLine(v.key) })),
  agents: Object.entries(ARCHETYPES).map(([key, a]) => ({ key, label: a.label, category: a.category, vars: a.vars, required: a.required })),
});

adminApi.get('/overview', wrap(async (req, res) => res.json({ ok: true, ...(await overview(month(req.query.month))) })));
// `voices`: what a client's assistant can speak with; `fixedVoice`: one voice set for all of them (BOLNA_VOICE_ID).
adminApi.get('/catalog', (_req, res) => res.json({ ok: true, ...catalog(), engines: engineStatus(), voices: voiceChoices(), fixedVoice: fixedVoice() || null }));

// A client record goes out with `gstinWarning` on it when the GSTIN saved for it cannot be right (clients.adminClient).
adminApi.get('/clients', wrap(async (_req, res) => res.json({ ok: true, clients: (await clients.listClients()).map(clients.adminClient) })));
adminApi.post('/clients', wrap(async (req, res) => {
  const r = await clients.createClient(req.body || {}, req.actor);
  const provisioned = req.body?.provision === false ? [] : await clients.provisionAgents(r.client.id, { actor: req.actor });
  res.status(201).json({ ok: true, ...r, provisioned, note: 'Store apiKey and eventSecret now — they are shown only once.' });
}));
adminApi.get('/clients/:id', wrap(async (req, res) => {
  const c = await clients.getClient(req.params.id);
  if (!c) return res.status(404).json({ ok: false, error: 'client not found' });
  res.json({ ok: true, client: clients.adminClient(c), agents: await clients.listAgents(c.id) });
}));
// What the assistants say comes from these parts of a client's record. A save that changes one of them is sent to
// the voice engine straight away, exactly as a save in the client's portal is: the answer waits a few seconds so
// it can say what really happened, a slow engine is not waited for, and a failure marks the account
// (assistantsNeedUpdate) and tells the team. An account still marked from an earlier failure is sent again too.
// Of the client's name only the one the assistants say counts: the profile's businessName, and the client's own
// name where the profile has none. A new name that leaves the spoken one as it was changes nothing on a call.
const SPOKEN = ['vertical', 'engine', 'profile', 'callWindow'];
const spokenName = (c) => c.profile?.businessName || c.name;
const speaksDifferently = (was, now) => diaryOn(was) !== diaryOn(now) || (diaryOn(now) && was.diary?.meet !== now.diary?.meet) || SPOKEN.some((k) => !isDeepStrictEqual(was[k] ?? null, now[k] ?? null)) || spokenName(was) !== spokenName(now) || !isDeepStrictEqual(agentKeysFor(was), agentKeysFor(now));
const SAVED = {
  updated: 'The assistants have been updated: calls from now on use the new details.',
  updating: 'The assistants are being updated now, and calls will use the new details within a few minutes. If the update does not go through, the account is marked and the team is told.',
  failed: 'The assistants could not be updated just now, so calls still use the earlier details. The account is marked and the team has been told. Choose "Update assistants" to try again.',
  line: 'The assistants have been updated, but a number of this client could not be passed on to the new receptionist, so calls to it may not be answered. The account is marked and the team has been told. Choose "Update assistants" to try again.',
  partly: 'The assistants have been updated: calls from now on use the new details. Only the questions the voice engine\'s AI answers after each call could not be set up, so a request not to be called again is looked for by rules only. The account is marked and the team has been told. Choose "Update assistants" to try again.',
  held: 'This is a dry run (DRY_RUN is on), so nothing was sent to the voice engine and the assistants there still use the earlier details. The account is marked: the assistants are updated with the next save once dry run is off, or when you choose "Update assistants" then.',
};
adminApi.patch('/clients/:id', wrap(async (req, res) => {
  const was = await clients.getClient(req.params.id);
  const c = was && await clients.updateClient(req.params.id, req.body || {}, req.actor);
  if (!c) return res.status(404).json({ ok: false, error: 'client not found' });
  const assistants = speaksDifferently(was, c) || c.planChange || c.assistantsNeedUpdate ? await sendToAssistants(c.id, { actor: req.actor, why: 'its details were changed in the console' }) : 'unchanged';
  // The record as it is after the update (the mark set or cleared), with the warning about a GSTIN that cannot be right.
  const client = { ...clients.adminClient((assistants !== 'unchanged' && await clients.getClient(c.id)) || c), ...(c.planChange ? { planChange: c.planChange } : {}) };
  // A change of plan changes which assistants the client has: the note says what it added or took away, and
  // what became of the assistants. It is at the top of the answer, where a screen looks, and on planChange.
  const behind = ['failed', 'partly', 'line', 'held'].includes(assistants);
  // A renamed client whose assistants say another name than its old one (somebody set profile.businessName) goes
  // on being introduced by that name. The answer says so instead of leaving the caller to find out on a call.
  const stillSays = was.name !== client.name && spokenName(client) !== client.name && req.body?.profile?.businessName === undefined
    ? ` The assistants still introduce the business as "${spokenName(client)}": that is the name in its profile. Send profile.businessName as well if callers should hear the new name.` : '';
  if (client.planChange) client.planChange = { ...client.planChange, assistantsNeedUpdate: behind, note: `${clients.planSentence(client.planChange)} ${SAVED[assistants]}${stillSays}` };
  const note = client.planChange?.note || (assistants === 'unchanged' ? (stillSays ? `Saved.${stillSays}` : undefined) : `Saved. ${SAVED[assistants]}${stillSays}`);
  res.json({ ok: true, client, assistants, ...(behind ? { assistantsNeedUpdate: true } : {}), ...(note ? { note } : {}) });
}));
// Resume a paused account: it goes back to what it was when it was paused. An account paused during its trial is
// on trial again (PATCH status "active" would make it a paying client from today).
adminApi.post('/clients/:id/resume', wrap(async (req, res) => {
  const r = await clients.resumeClient(req.params.id, req.actor);
  if (!r) return res.status(404).json({ ok: false, error: 'client not found' });
  res.json({ ok: true, client: r.client, resumedTo: r.resumedTo, note: r.resumedTo === 'trial' ? `${r.client.name} is back on its free trial. Nothing is billed until you move it to active.` : `${r.client.name} is active again.` });
}));
adminApi.post('/clients/:id/provision', wrap(async (req, res) => res.json({ ok: true, results: await clients.provisionAgents(req.params.id, { force: !!req.body?.force, actor: req.actor }) })));
adminApi.post('/clients/:id/rotate-key', wrap(async (req, res) => {
  const apiKey = await clients.rotateKey(req.params.id, req.actor);
  if (!apiKey) return res.status(404).json({ ok: false, error: 'client not found' });
  res.json({ ok: true, apiKey, note: 'The previous key stopped working immediately.' });
}));
// Phone numbers: which ones the Bolna account has, and which client's receptionist answers which (services/numbers.js).
const said = (res, { status, ...r }) => res.status(r.ok ? 200 : status || 500).json(r);
const withClient = async (id, r) => (r.ok ? { ...r, client: clients.adminClient(await clients.getClient(id)) } : r);
adminApi.get('/phone-numbers', wrap(async (_req, res) => said(res, await numbers.phoneNumbers())));
adminApi.post('/clients/:id/phone', wrap(async (req, res) => said(res, await withClient(req.params.id, await numbers.connectNumber(req.params.id, req.body?.numberId, req.actor)))));
adminApi.delete('/clients/:id/phone', wrap(async (req, res) => said(res, await withClient(req.params.id, await numbers.disconnectNumber(req.params.id, req.actor)))));
adminApi.post('/clients/:id/whatsapp-calls', wrap(async (req, res) => said(res, typeof req.body?.numberId === 'string' && req.body.numberId.trim() ? await withClient(req.params.id, await numbers.setWhatsapp(req.params.id, req.body.numberId, req.actor)) : { ok: false, status: 400, error: 'Choose the WhatsApp number (numberId, from the list of phone numbers).' })));
adminApi.delete('/clients/:id/whatsapp-calls', wrap(async (req, res) => said(res, await withClient(req.params.id, await numbers.setWhatsapp(req.params.id, null, req.actor)))));
// ---- events sent to the client's own system (services/outbox.js) ----
const noClient = (res) => res.status(404).json({ ok: false, error: 'client not found' });
adminApi.post('/clients/:id/rotate-event-secret', wrap(async (req, res) => {
  const eventSecret = await rotateEventSecret(req.params.id, req.actor);
  if (!eventSecret) return noClient(res);
  res.json({ ok: true, eventSecret, note: 'Store it now: it is shown only once. Every event from now on is signed with it. A receiver that still has the old one refuses the events until it is given this one.' });
}));
adminApi.get('/clients/:id/deliveries', wrap(async (req, res) => {
  if (!(await clients.getClient(req.params.id))) return noClient(res);
  res.json({ ok: true, deliveries: await listDeliveries(req.params.id) });
}));
adminApi.post('/clients/:id/deliveries/:eventId/resend', wrap(async (req, res) => {
  const r = await resendEvent(req.params.id, req.params.eventId, req.actor);
  if (!r) return res.status(404).json({ ok: false, error: 'No such event for this client. It may have been removed after the retention period or by an erase request.' });
  res.json({ ok: true, ...r });
}));
adminApi.post('/clients/:id/events/test', wrap(async (req, res) => {
  const c = await clients.getClient(req.params.id);
  if (!c) return noClient(res);
  res.json({ ok: true, ...(await sendTestEvent(c)) });
}));
// Write-only secrets (e.g. the client's own Interakt key). Never returned by any endpoint.
adminApi.put('/clients/:id/secrets', wrap(async (req, res) => {
  if (!(await clients.getClient(req.params.id))) return res.status(404).json({ ok: false, error: 'client not found' });
  const cur = (await db.get('client_secrets', req.params.id)) || {};
  const next = { ...cur };
  for (const k of ['interaktKey']) if (typeof req.body?.[k] === 'string') next[k] = req.body[k];
  await db.put('client_secrets', req.params.id, next);
  await audit(req.actor, 'client.secrets', req.params.id, { keys: Object.keys(req.body || {}) });
  res.json({ ok: true, stored: Object.keys(next) });
}));

adminApi.get('/calls', wrap(async (req, res) => {
  const where = {}; for (const k of ['clientId', 'status', 'outcome', 'direction', 'followUp']) if (req.query[k]) where[k] = String(req.query[k]);
  const { rows, total } = await page('calls', { where, q: req.query.q, limit: lim(req.query.limit, 100), offset: whole(req.query.offset, 'offset', { def: 0 }) });
  res.json({ ok: true, calls: rows.map(({ transcript, extracted, ...c }) => withRecording(c)), total });
}));
// A list across every client was saved to a file (a client's own lists are noted by /api/v1/downloads).
adminApi.post('/downloads', wrap(async (req, res) => { await audit(req.actor, 'list.download', 'every client', downloadOf(req.body)); res.json({ ok: true }); }));
adminApi.get('/campaigns', wrap(async (_req, res) => res.json({ ok: true, campaigns: await campaigns.listCampaigns() })));

// Runs `work` but answers after `ms` at the latest; the work carries on in the background.
const within = (ms, work) => new Promise((resolve) => { const t = setTimeout(resolve, ms); work.catch(() => null).then((v) => { clearTimeout(t); resolve(v); }); });

adminApi.get('/invoices', wrap(async (req, res) => {
  // Invoices issued before payments were connected, or while the payment provider could not be reached,
  // get their Pay link here as well as from the hourly run. A slow provider must not hold the page.
  await within(2500, billing.retryPaymentLinks());
  const p = await billing.portfolio(month(req.query.month));
  const link = await billing.linkSigner();
  // `notices`: what has to be put right before invoices can be issued, and every month still waiting for the
  // month-end run, whichever month is being looked at (the same sentences the overview shows).
  res.json({ ok: true, ...p, notices: await billing.billingNotices(), invoices: p.invoices.map((i) => ({ ...i, url: link.url(i.clientId, i.month) })) });
}));
// Issuing is final, so the month decides: a finished month is issued; the running month only when the
// caller says so on purpose (force: true, the boolean); a month that has not started, never.
adminApi.post('/invoices/finalize', wrap(async (req, res) => {
  const m = req.body?.month, running = billing.monthKey();
  if (!billing.isMonth(m)) return res.status(400).json({ ok: false, error: 'Say which month to invoice, as YYYY-MM (for example 2026-07).' });
  if (m > running) return res.status(400).json({ ok: false, error: `${monthLabel(m)} has not started yet, so there is nothing to invoice.` });
  if (m === running && req.body?.force !== true) return res.status(400).json({ ok: false, error: `${monthLabel(m)} is not over yet. Invoices are issued once a month has ended. To issue the running month early on purpose, send "force": true.` });
  const problem = billing.issuingProblem(); // an invoice prefix that cannot be filed, or no valid seller GSTIN
  if (problem) return res.status(400).json({ ok: false, error: problem });
  const id = req.body?.client_id ? String(req.body.client_id) : null;
  if (id && !(await clients.getClient(id))) return res.status(404).json({ ok: false, error: `No client with the id "${id}" was found.` });
  const out = id ? [await billing.finalizeInvoice(id, m, { actor: req.actor })] : await billing.finalizeAll(m, { actor: req.actor });
  // One client by hand, for a month the month-end run still has open: the note behind "invoices are waiting" is
  // kept in step for that client (a run for every client does this itself).
  if (id) await billing.noteOneClient(m, out[0]).catch((e) => log.error('billing', 'could not update the note of a month that is still open', { month: m, error: e.message }));
  const link = await billing.linkSigner();
  // A run for every client that storage brought to a halt (no invoice number can be given out until a person has
  // put it right) says so once, in `stopped`: the store's own sentence. The clients after that one were not tried.
  const halted = out.find((i) => i.stopped);
  // Invoices held back until a person has put something right (`waiting` on the entry; here: the GSTIN saved for
  // that client cannot be right). Asked for one client, that is the answer: a refusal in the same sentence.
  const held = out.filter((i) => i.waiting);
  res.status(id && held.length ? 400 : 200).json({
    ok: !(id && held.length), ...(id && held.length ? { error: held[0].error } : {}),
    month: m, issued: out.filter((i) => i.number && !i.alreadyFinalized).length, failed: out.filter((i) => i.error).length, waiting: held.length,
    ...(halted ? { stopped: halted.error } : {}),
    invoices: out.map((i) => ({ ...i, url: i.number ? link.url(i.clientId, i.month) : null })),
  });
}));
adminApi.post('/invoices/:clientId/:month/paid', wrap(async (req, res) => {
  const inv = await billing.markPaid(req.params.clientId, req.params.month, { ref: req.body?.ref, method: req.body?.method || 'manual', actor: req.actor });
  if (!inv) return res.status(404).json({ ok: false, error: 'That invoice has not been issued yet, so it cannot be marked as paid.' });
  res.json({ ok: true, invoice: inv });
}));

// Take a number off a client's do-not-call list. Only the reseller can (this router answers the admin key only,
// never a client's key), and only with a written reason, which goes in the activity log before anything is
// removed. The record that the person withdrew consent is kept, so sales calls to the number still need fresh consent.
adminApi.post('/suppression/remove', wrap(async (req, res) => {
  const b = req.body || {};
  const client = b.client_id ? await clients.getClient(String(b.client_id)) : null;
  if (!client) return res.status(b.client_id ? 404 : 400).json({ ok: false, error: b.client_id ? `No client with the id "${String(b.client_id).slice(0, 60)}" was found.` : 'Say which client the number belongs to (client_id).' });
  const number = phoneFrom(b.number ?? b.phone);
  if (!number) return res.status(400).json({ ok: false, error: NEED_PHONE });
  const reason = typeof b.reason === 'string' ? b.reason.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
  if (reason.length < 15 || reason.split(' ').length < 3) return res.status(400).json({ ok: false, error: 'Please write the reason in a few words (at least three), for example "Customer asked in writing on 12 May to be called again". It is kept in the activity log.' });
  const key = `${client.id}:${number}`, entry = await db.get('suppression', key);
  if (!entry) return res.status(404).json({ ok: false, error: `${number} is not on the do-not-call list of ${client.name}. Nothing was changed.` });
  // The log is kept for good, so it names the person the way every other entry does: by the start of the number.
  await audit(req.actor, 'suppression.remove', subject(client.id, number), { reason, was: { reason: entry.reason ?? null, at: entry.at ?? null } });
  await compliance.removeSuppression(client.id, number);
  const stillBlocked = await compliance.isSuppressed(client.id, number); // an entry that covers every client is not touched here
  res.json({
    ok: true, removed: true, client_id: client.id, number, stillBlocked,
    note: `${number} is off the do-not-call list of ${client.name}.${stillBlocked ? ' It is still on the list that covers every client, so it stays blocked.' : ''} The record that this person withdrew consent is kept, so sales calls to this number still need fresh consent.`,
  });
}));

// Enquiries from the website belong to the own account, so its do-not-call list counts for them.
adminApi.get('/site-leads', wrap(async (_req, res) => res.json({ ok: true, leads: await withDoNotCall(await db.list('site_leads', { limit: 200 }), (await clients.listClients()).find((c) => c.internal)?.id), total: await db.count('site_leads') })));
// ?action=call.place narrows the log to one kind of entry (placing calls writes many rows).
adminApi.get('/audit', wrap(async (req, res) => {
  const where = req.query.action ? { action: String(req.query.action) } : undefined;
  res.json({ ok: true, audit: await db.list('audit', { where, limit: lim(req.query.limit, 100), offset: whole(req.query.offset, 'offset', { def: 0 }) }), total: await db.count('audit', where) });
}));
adminApi.post('/scheduler/run', wrap(async (_req, res) => res.json({ ok: true, ...(await runOnce()) })));

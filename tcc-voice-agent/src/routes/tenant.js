// Tenant-scoped API (/api/v1): everything a reseller client — or the admin acting for one — can do.
import { Router } from 'express';
import { db } from '../db/index.js';
import { wrap } from '../middleware.js';
import { isDeepStrictEqual } from 'node:util';
import { publicClient, listAgents, updateClient, syncAssistants, isSimulated, ValidationError } from '../services/clients.js';
import { buildAgentSpec, agentKeysFor, ARCHETYPES } from '../verticals/index.js';
import { placeCall, callDocId } from '../services/calls.js';
import * as campaigns from '../services/campaigns.js';
import * as compliance from '../services/compliance.js';
import * as billing from '../services/billing.js';
import * as privacy from '../services/privacy.js';
import { clientStats } from '../services/stats.js';
import * as practice from '../services/practice.js';
import { AiError } from '../services/ai.js';
import { audit } from '../services/audit.js';
import { hasRecording, sendRecording, withRecording } from '../services/recordings.js';
import { page, withDoNotCall, downloadOf } from '../services/lists.js';
import { inc } from '../util/metrics.js';
import { normalizePhone, isValidE164 } from '../util/ids.js';
import { fixedVoice } from '../engines/voices.js';

export const tenantApi = Router();

// Paging values arrive as text in the address. A whole number is used (a limit above the maximum is cut to it);
// anything else is refused with a 400 that names the field, instead of reaching storage and failing there.
export function whole(value, name, { def, min = 0, max } = {}) {
  if (value === undefined || value === '') return def;
  const n = typeof value === 'string' && /^\d{1,9}$/.test(value) ? Number(value) : NaN;
  if (!(n >= min)) throw new ValidationError(`${name} must be a whole number, ${min} or more (for example ${name}=${Math.max(min, 20)}).`);
  return max ? Math.min(max, n) : n;
}
export const lim = (q, d = 50, max = 500) => whole(q, 'limit', { def: d, min: 1, max });
const brief = ({ transcript, extracted, ...c }) => c;
// What an engine charged for a call is the reseller's cost. A client is never shown it; the reseller acting for the client is.
const callView = (req, call) => { const c = withRecording(call); if (req.isAdmin || !c) return c; const { costEstimate, ...rest } = c; return rest; };

// A phone number from a request body, in full international form, or null when it is not one. Do-not-call, consent
// and privacy requests act on exactly one person's number, so "abc" or half a number is refused, never guessed at.
export function phoneFrom(value) {
  const n = normalizePhone(typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '');
  return isValidE164(n) ? n : null;
}
export const NEED_PHONE = 'Please send a full phone number, for example 9829012345 or +919829012345.';
const needPhone = (res) => res.status(400).json({ ok: false, error: NEED_PHONE });
const short = (v, d, max = 60) => String(v ?? d).replace(/\s+/g, ' ').trim().slice(0, max) || d;
// The activity log is kept for good, so it names the person only by the start of the number (+91982****), the same
// way an erasure is logged. The full number is in the record the row is about, for as long as that record is kept.
export const subject = (clientId, number) => `${clientId}:${String(number).slice(0, 6)}****`;
const TENANT_FIELDS = ['id', 'name', 'vertical', 'tier', 'status', 'engine', 'contact', 'phone', 'email', 'gstin', 'stateCode', 'address',
  'profile', 'agentKeys', 'callWindow', 'dlt', 'webhookUrl', 'minuteCap', 'hasApiKey', 'apiKeyHint', 'hasEventSecret', 'factsLeftOut', 'sampleFacts', 'alertOn', 'dailySummary',
  'diary', 'noticePhone', 'monthlyReport', 'bookingNotice', 'callNotice', 'createdAt', 'updatedAt'];
const tenantView = (req, c) => { const p = publicClient(c); return req.isAdmin ? p : Object.fromEntries(TENANT_FIELDS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])); };

tenantApi.get('/me', wrap(async (req, res) => {
  const c = req.client;
  // `sharedVoice`: callers of every business here hear the same voice, so the client's own choice does not change it.
  // `lines`: the numbers people can ring to reach this assistant. A shared number that only calls out is none.
  const lines = { phone: c.phoneLine?.number || null, whatsapp: c.whatsappLine?.number || null };
  res.json({ ok: true, client: tenantView(req, c), lines, sharedVoice: c.engine !== 'bolna' || !!fixedVoice(), window: compliance.windowFor(c), agents: agentKeysFor(c).map((k) => ({ key: k, label: ARCHETYPES[k].label, category: ARCHETYPES[k].category, vars: ARCHETYPES[k].vars, required: buildAgentSpec(c, k).required })) });
}));

// Answers with what `work` gives, or with null after `ms` at the latest; the work carries on either way.
const within = (ms, work) => new Promise((resolve) => { const t = setTimeout(() => resolve(null), ms); work.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(null); }); });
const SYNC_WAIT_MS = 8000;
const PROFILE_NOTES = {
  updated: 'Saved. Your assistants have been updated: calls from now on use the new details.',
  updating: 'Saved. Your assistants are being updated now, and calls will use the new details within a few minutes. If the update does not go through, our team is told automatically.',
  failed: 'Saved, but your assistants could not be updated just now, so calls still use the earlier details. Our team has been told and will finish the update. You do not need to save again.',
  held: 'Saved. The service is in test mode at the moment, so your assistants were not updated and calls still use the earlier details. They are updated with the next save once test mode is off; our team can see that this change is waiting.',
};

// Sends a saved change to the assistants and says what became of it: 'updated', 'updating' (the engine is slow;
// the update carries on, and a failure flags the account and tells the team), 'partly' (the details arrived, the
// questions for the engine's AI did not), 'failed' or 'held' (a dry run: an
// assistant that exists on the voice engine was not sent the change, and the account is marked). The one way a
// save reaches the voice engine, for the client's portal here and for the reseller's console (routes/admin.js).
export async function sendToAssistants(clientId, opts) {
  const sync = await within(SYNC_WAIT_MS, syncAssistants(clientId, opts));
  return !sync ? 'updating' : sync.line ? 'line' : sync.partly ? 'partly' : !sync.ok ? 'failed' : sync.held ? 'held' : 'updated';
}

// A client may maintain its own business facts (hours, FAQs, services) — nothing commercial.
tenantApi.patch('/me/profile', wrap(async (req, res) => {
  const allowed = ['businessName', 'persona', 'language', 'city', 'address', 'hours', 'website', 'escalationPhone', 'services', 'faqs', 'policy', 'voice', 'prices', 'documents', 'languages', 'bookingLink', 'transferPhone', 'transferHours', 'firstFree'];
  const profile = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
  const c = await updateClient(req.client.id, { profile }, req.actor);
  // The assistants say what the profile says, so a saved change is sent to the voice engine straight away, without
  // anyone having to ask. The answer waits a few seconds for that, so its note can say what really happened; a
  // slow engine is not waited for, the update carries on, and a failure flags the account and tells the team.
  if (isDeepStrictEqual(c.profile, req.client.profile) && !c.assistantsNeedUpdate) return res.json({ ok: true, client: tenantView(req, c), assistants: 'unchanged', note: 'These details were already saved, so nothing was changed.' });
  // 'partly': the new details are on the engine and only its questions about finished calls are missing. That is for
  // our team, which has been told; for the client the save went through.
  const sent = await sendToAssistants(req.client.id, { actor: req.actor, why: 'its business details were changed in the portal' });
  const assistants = ['partly', 'line'].includes(sent) ? 'updated' : sent;
  res.json({ ok: true, client: tenantView(req, c), assistants, ...(['failed', 'held'].includes(assistants) ? { assistantsNeedUpdate: true } : {}), note: PROFILE_NOTES[assistants] });
}));

// What the client wants to be told, and nothing else: whether what was said on a call may leave the service
// (webhookTranscript) is for the reseller to switch on.
tenantApi.patch('/me/alerts', wrap(async (req, res) => {
  const { alertOn, dailySummary, noticePhone, monthlyReport, bookingNotice, callNotice } = req.body || {};
  const c = await updateClient(req.client.id, { alertOn, dailySummary, noticePhone, monthlyReport, bookingNotice, callNotice }, req.actor);
  res.json({ ok: true, client: tenantView(req, c), note: 'Saved.' });
}));

tenantApi.get('/stats', wrap(async (req, res) => {
  // Cost, profit, margin, the notes written for the operator and the payment provider's error text are the
  // reseller's business: only the admin gets them (billing.invoiceForClient decides what a client sees).
  res.json({ ok: true, ...(await clientStats(req.client.id, billing.isMonth(req.query.month) ? req.query.month : undefined, { admin: !!req.isAdmin })) });
}));

tenantApi.get('/agents', wrap(async (req, res) => {
  const provisioned = Object.fromEntries((await listAgents(req.client.id)).map((a) => [a.key, a]));
  res.json({ ok: true, agents: agentKeysFor(req.client).map((k) => { const s = buildAgentSpec(req.client, k); return { key: k, name: s.name, label: s.label, category: s.category, vars: s.vars, required: s.required, welcome: s.welcome, provisioned: !!provisioned[k], simulated: isSimulated(provisioned[k]), engine: provisioned[k]?.engine || req.client.engine, engineAgentId: req.isAdmin ? provisioned[k]?.engineAgentId : undefined }; }) });
}));
tenantApi.get('/agents/:key/preview', wrap(async (req, res) => {
  if (!agentKeysFor(req.client).includes(req.params.key)) return res.status(404).json({ ok: false, error: 'agent not enabled' });
  res.json({ ok: true, spec: buildAgentSpec(req.client, req.params.key) });
}));

// ---- practice calls in the browser: the real script and the real judgement, nothing recorded (services/practice.js) ----
const practise = (work) => wrap(async (req, res) => {
  try { res.json({ ok: true, ...(await work({ client: req.client, isAdmin: !!req.isAdmin }, req)) }); }
  catch (e) {
    if (!(e instanceof AiError)) throw e;
    // The AI service behind it is our side of the matter: a 503, never its own 401, which a screen would read as
    // "signed out". What to change in the settings is told to the reseller only.
    res.status(503).json({ ok: false, code: e.code, error: req.isAdmin ? e.message : e.forClient });
  }
});
tenantApi.get('/practice', wrap(async (req, res) => res.json({ ok: true, ...practice.practiceInfo(req.client, { isAdmin: !!req.isAdmin }) })));
tenantApi.post('/practice/reply', practise(({ client, isAdmin }, { body }) => practice.reply({ client, isAdmin, agent: body?.agent, vars: body?.vars, history: body?.history })));
tenantApi.post('/practice/finish', practise(({ client, isAdmin }, { body }) => {
  const { agent, vars, history, seconds, number, send, noted } = body || {};
  const to = number === undefined || number === null || number === '' ? null : phoneFrom(number);
  if (number && !to) throw new ValidationError(NEED_PHONE);
  return practice.finish({ client, isAdmin, agent, vars, history, seconds, number: to, send: send === true, noted });
}));

// ---- calls ----
tenantApi.get('/calls', wrap(async (req, res) => {
  const where = { clientId: req.client.id };
  for (const k of ['status', 'agentKey', 'outcome', 'direction', 'campaignId', 'followUp']) if (req.query[k]) where[k] = String(req.query[k]);
  // Every call with one person. Something that is not a number is refused: it would ask for the calls without one.
  if (req.query.number !== undefined && !(where.customer = phoneFrom(req.query.number))) return needPhone(res);
  const { rows, total } = await page('calls', { where, q: req.query.q, limit: lim(req.query.limit), offset: whole(req.query.offset, 'offset', { def: 0 }) });
  res.json({ ok: true, calls: rows.map((c) => callView(req, brief(c))), total });
}));
tenantApi.get('/calls/:engine/:callId', wrap(async (req, res) => {
  const c = await db.get('calls', callDocId(req.params.engine, req.params.callId));
  if (!c || c.clientId !== req.client.id) return res.status(404).json({ ok: false, error: 'call not found' });
  res.json({ ok: true, call: callView(req, (await withDoNotCall([c]))[0]) });
}));
// The sound itself. Who listened to which call is written down, because it is somebody's voice.
tenantApi.get('/calls/:engine/:callId/recording', wrap(async (req, res) => {
  const c = await db.get('calls', callDocId(req.params.engine, req.params.callId));
  if (!c || c.clientId !== req.client.id) return res.status(404).json({ ok: false, error: 'call not found' });
  if (hasRecording(c)) await audit(req.actor, 'call.listen', `${req.client.id}:${c.engine}:${c.callId}`, {});
  return sendRecording(c, res);
}));
tenantApi.post('/calls', wrap(async (req, res) => {
  const { agent, to_number, to, variables, vars, consent_ref } = req.body || {};
  const r = await placeCall({ client: req.client, agentKey: agent, to: to_number || to, vars: variables || vars, consentRef: consent_ref, source: 'api' });
  inc('calls_total', { result: r.ok ? 'placed' : r.blocked ? `blocked_${r.code}` : 'error' });
  if (r.ok) await audit(req.actor, 'call.place', `${req.client.id}:${r.engine}:${r.callId}`, { agent, source: 'api' });
  res.status(r.ok || r.blocked ? 200 : r.status || 500).json(r);
}));

// The callback queue: calls where the caller asked for a person, was unhappy, or is a hot lead.
// `total` is everyone waiting, even when `limit` cuts the list short, so a screen never under-counts the queue.
tenantApi.get('/followups', wrap(async (req, res) => {
  const where = { clientId: req.client.id, followUp: 'open' };
  const { rows, total } = await page('calls', { where, q: req.query.q, limit: lim(req.query.limit, 100), offset: whole(req.query.offset, 'offset', { def: 0 }) });
  res.json({ ok: true, followups: rows.map((c) => callView(req, brief(c))), total });
}));
const FOLLOWUP_CLAIM_MS = 15000;
tenantApi.post('/calls/:engine/:callId/followup', wrap(async (req, res) => {
  const id = callDocId(req.params.engine, req.params.callId);
  const c = await db.get('calls', id);
  if (!c || c.clientId !== req.client.id) return res.status(404).json({ ok: false, error: 'call not found' });
  if (!c.followUp) return res.status(400).json({ ok: false, error: 'this call is not waiting for a callback' });
  // Marked once. A second mark would overwrite who called the person back, when, and what they noted.
  // A call that only had to be listened to, or a data request, was never a "callback": nobody was waiting for a ring.
  const what = ['check', 'data_request', 'to_do'].includes(c.followUpKind) ? 'follow-up' : 'callback';
  const already = (call, when) => res.status(409).json({ ok: false, error: `This ${what} was already marked as handled${when ? ` on ${compliance.ist(new Date(when)).day}` : ''}. Nothing was changed.`, call: callView(req, brief(call)) });
  if (c.followUp !== 'open') return already(c, c.followUpAt);
  // The mark is claimed first, with the store's insert-if-absent: reading the call and then writing it lets two
  // people who press at the same moment both through on Postgres, and the second would overwrite the first.
  const at = new Date().toISOString();
  if (!(await db.insert('followup_marks', id, { clientId: req.client.id, by: req.actor, at }))) {
    const mark = await db.get('followup_marks', id), now = (await db.get('calls', id)) || c;
    // A claim whose request never reached the call (the service stopped in that instant) is finished by the next mark.
    if (!(now.followUp === 'open' && mark && Date.now() - Date.parse(mark.at) > FOLLOWUP_CLAIM_MS)) return already(now, now.followUpAt || mark?.at);
  }
  const note = String(req.body?.note || '').slice(0, 500);
  const call = await db.patch('calls', id, { followUp: 'done', followUpAt: at, followUpBy: req.actor, followUpNote: note });
  await audit(req.actor, 'followup.done', `${req.client.id}:${id}`, { noted: !!note });
  res.json({ ok: true, call: callView(req, brief(call)) });
}));

// ---- campaigns ----
const own = async (req, res) => { const c = await campaigns.getCampaign(req.params.id); if (!c || c.clientId !== req.client.id) { res.status(404).json({ ok: false, error: 'campaign not found' }); return null; } return c; };
tenantApi.get('/campaigns', wrap(async (req, res) => res.json({ ok: true, campaigns: await campaigns.listCampaigns(req.client.id) })));
tenantApi.post('/campaigns', wrap(async (req, res) => {
  const b = req.body || {};
  const c = await campaigns.createCampaign({ clientId: req.client.id, name: b.name, agentKey: b.agent, contacts: b.contacts, csv: b.csv, startAt: b.start_at, ratePerMin: b.rate_per_min, maxAttempts: b.max_attempts, retryMinutes: b.retry_minutes, defaultVars: b.variables, consentRef: b.consent_ref, start: !!b.start }, req.actor);
  res.status(201).json({ ok: true, campaign: c });
}));
tenantApi.get('/campaigns/:id', wrap(async (req, res) => { const c = await own(req, res); if (c) res.json({ ok: true, campaign: c, contacts: await withDoNotCall(await campaigns.listContacts(c.id, { limit: lim(req.query.limit, 200, 5000) }), c.clientId) }); }));
tenantApi.post('/campaigns/:id/:action', wrap(async (req, res) => {
  if (!['start', 'pause', 'cancel'].includes(req.params.action)) return res.status(400).json({ ok: false, error: 'action must be start, pause or cancel' });
  if (await own(req, res)) res.json({ ok: true, campaign: await campaigns.setCampaignStatus(req.params.id, req.params.action, req.actor) });
}));

// ---- leads, billing ----
tenantApi.get('/leads', wrap(async (req, res) => {
  const where = { clientId: req.client.id, ...(req.query.temperature ? { temperature: String(req.query.temperature) } : {}) };
  const { rows, total } = await page('leads', { where, q: req.query.q, limit: lim(req.query.limit, 100), offset: whole(req.query.offset, 'offset', { def: 0 }) });
  res.json({ ok: true, leads: rows, total });
}));
// The screens make a file of a list by themselves, from the answers above. This only notes that one was made.
tenantApi.post('/downloads', wrap(async (req, res) => { await audit(req.actor, 'list.download', req.client.id, downloadOf(req.body)); res.json({ ok: true }); }));
tenantApi.get('/usage', wrap(async (req, res) => res.json({ ok: true, usage: await billing.aggregate(req.client.id, billing.isMonth(req.query.month) ? req.query.month : undefined) })));
tenantApi.get('/invoices', wrap(async (req, res) => {
  const link = await billing.linkSigner();
  // Margins, the notes for whoever checks a draft and the payment provider's error text are the reseller's business.
  const see = (i) => (req.isAdmin ? i : billing.invoiceForClient(i));
  const issued = (await billing.listInvoices(req.client.id)).map((i) => ({ ...see(i), url: link.url(i.clientId, i.month) }));
  res.json({ ok: true, current: see(await billing.computeInvoice(req.client, billing.monthKey())), invoices: issued });
}));

// ---- compliance & privacy ----
tenantApi.post('/optout', wrap(async (req, res) => {
  const number = phoneFrom(req.body?.number);
  if (!number) return needPhone(res); // "ok" with nothing blocked would leave the person on the calling list
  const reason = short(req.body.reason, 'manual');
  const rec = await compliance.addSuppression(req.client.id, number, reason);
  await audit(req.actor, 'suppression.add', subject(req.client.id, number), { reason });
  res.json({ ok: true, suppressed: rec });
}));
tenantApi.get('/suppression', wrap(async (req, res) => {
  const { rows, total } = await page('suppression', { where: { clientId: req.client.id }, q: req.query.q, limit: lim(req.query.limit, 200, 2000), offset: whole(req.query.offset, 'offset', { def: 0 }) });
  res.json({ ok: true, suppression: rows, total });
}));
tenantApi.post('/consent', wrap(async (req, res) => {
  const { number, purpose = 'marketing', source = 'api', ref, text } = req.body || {};
  if (!number || !ref) return res.status(400).json({ ok: false, error: 'number and ref (your consent record id) are required' });
  const n = phoneFrom(number);
  if (!n) return needPhone(res);
  // Kept as evidence for as long as the client calls this person, so it is stored as plain, bounded text.
  const rec = { purpose: short(purpose, 'marketing'), source: short(source, 'api'), ref: short(ref, '', 120) };
  if (!rec.ref) return res.status(400).json({ ok: false, error: 'number and ref (your consent record id) are required' });
  const consent = await compliance.logConsent({ clientId: req.client.id, number: n, ...rec, text: text == null ? null : String(text).slice(0, 1000), ip: req.ip });
  if (!consent) return needPhone(res); // nothing was recorded, so it must not be answered as if it had been
  await audit(req.actor, 'consent.add', subject(req.client.id, n), rec);
  res.status(201).json({ ok: true, consent });
}));
// Both act on one person's records. Without a real number the lookup would be for "no number at all", which matches
// every call whose caller was not captured - an erase would wipe them. So anything that is not a phone number is refused.
tenantApi.post('/privacy/export', wrap(async (req, res) => {
  const number = phoneFrom(req.body?.number);
  if (!number) return needPhone(res);
  const data = await privacy.exportSubject(req.client.id, number);
  data.calls = data.calls.map((c) => callView(req, c));
  await audit(req.actor, 'privacy.export', subject(req.client.id, number), { calls: data.calls.length });
  res.json({ ok: true, data });
}));
tenantApi.post('/privacy/erase', wrap(async (req, res) => {
  const number = phoneFrom(req.body?.number);
  if (!number) return needPhone(res);
  res.json({ ok: true, ...(await privacy.eraseSubject(req.client.id, number, req.actor)) });
}));

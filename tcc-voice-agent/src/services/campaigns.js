// Outbound campaigns: upload a list, the scheduler dials it at a controlled pace inside the legal
// window, retries no-answers, and stops for anyone who opts out.
import { db } from '../db/index.js';
import { ARCHETYPES, agentKeysFor } from '../verticals/index.js';
import { getClient, ValidationError } from './clients.js';
import { normalizePhone, isValidE164, newId } from '../util/ids.js';
import { parseCsv } from '../util/csv.js';
import { audit } from './audit.js';
import { log } from '../util/log.js';

const MAX_CONTACTS = () => Number(process.env.CAMPAIGN_MAX_CONTACTS || 5000);
const STUCK_MINUTES = 30;
const MAX_OPEN = () => Number(process.env.CAMPAIGN_MAX_OPEN || 50);
// Per-contact values are spoken by the assistant: same shape rules as a single call (calls.js).
const cleanVars = (v) => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([k]) => /^[a-z_][a-z0-9_]{0,40}$/i.test(k)).slice(0, 30).map(([k, x]) => [k, String(x ?? '').slice(0, 300)]));
const CALLBACK_HOURS = 20; // "call me tomorrow"
const PHONE_COLS = ['phone', 'mobile', 'number', 'to', 'to_number', 'contact', 'phone_number', 'mobile_number'];

export function contactsFromCsv(text) {
  return parseCsv(text).map((r) => {
    const col = PHONE_COLS.find((c) => r[c]);
    const { [col]: to, consent_ref, ...vars } = r;
    if (vars.name && !vars.customer_name) vars.customer_name = vars.name;
    return { to, vars, consentRef: consent_ref || null };
  });
}

export async function createCampaign({ clientId, name, agentKey, contacts = [], csv, startAt, ratePerMin = 10, maxAttempts = 2, retryMinutes = 120, defaultVars = {}, consentRef = null, start = false }, actor = 'admin') {
  const client = await getClient(clientId);
  if (!client) throw new ValidationError(`unknown client ${clientId}`);
  if (!ARCHETYPES[agentKey] || !agentKeysFor(client).includes(agentKey)) throw new ValidationError(`agent "${agentKey}" is not enabled for this client`);
  if (ARCHETYPES[agentKey].category === 'inbound') throw new ValidationError('inbound agents cannot run outbound campaigns');
  if (!name || String(name).trim().length < 2) throw new ValidationError('campaign name is required');
  const list = csv ? contactsFromCsv(csv) : contacts;
  if (!Array.isArray(list) || !list.length) throw new ValidationError('at least one contact is required');
  if (list.length > MAX_CONTACTS()) throw new ValidationError(`a campaign can hold at most ${MAX_CONTACTS()} contacts`);

  const startDate = startAt ? new Date(startAt) : null;
  if (startDate && Number.isNaN(startDate.getTime())) throw new ValidationError('start_at is not a valid date and time (use ISO 8601, e.g. 2026-07-10T04:30:00Z)');
  const open = (await db.list('campaigns', { where: { clientId }, limit: 1000 })).filter((c) => ['draft', 'running', 'paused'].includes(c.status)).length;
  if (open >= MAX_OPEN()) throw new ValidationError(`this account already has ${open} open campaigns; finish or cancel some first`);

  // Everything is checked in memory first, so a refused upload leaves nothing behind.
  const id = newId('cmp');
  const now = new Date().toISOString();
  const base = cleanVars(defaultVars);
  const seen = new Set(); const rows = []; let invalid = 0, duplicates = 0;
  for (const c of list) {
    const to = normalizePhone(c?.to ?? c?.phone ?? c?.to_number);
    if (!isValidE164(to)) { invalid++; continue; }
    if (seen.has(to)) { duplicates++; continue; }
    seen.add(to);
    rows.push({ to, vars: { ...base, ...cleanVars(c.vars) }, consentRef: String(c.consentRef || c.consent_ref || consentRef || '').slice(0, 120) || null });
  }
  const n = rows.length;
  if (!n) throw new ValidationError('no valid phone numbers found in the contact list');
  const campaign = {
    id, clientId, name: String(name).trim().slice(0, 120), agentKey, status: start ? 'running' : 'draft',
    startAt: startDate ? startDate.toISOString() : now, ratePerMin: Math.min(60, Math.max(1, Number(ratePerMin) || 10)),
    maxAttempts: Math.min(5, Math.max(1, Number(maxAttempts) || 2)), retryMinutes: Math.max(15, Number(retryMinutes) || 120),
    total: n, invalid, duplicates, createdAt: now, at: now,
  };
  await db.put('campaigns', id, campaign);
  for (let i = 0; i < n; i++) {
    await db.put('campaign_contacts', `${id}:${String(i + 1).padStart(5, '0')}`, {
      campaignId: id, clientId, ...rows[i], status: 'queued', attempts: 0, nextAt: null, seq: i + 1, ord: String(i + 1).padStart(6, '0'), at: now,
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

const TRANSITIONS = { start: ['draft', 'paused'], pause: ['running'], cancel: ['draft', 'running', 'paused'] };
export async function setCampaignStatus(id, action, actor = 'admin') {
  const c = await db.get('campaigns', id);
  if (!c) return null;
  if (!TRANSITIONS[action]?.includes(c.status)) throw new ValidationError(`cannot ${action} a campaign that is ${c.status}`);
  const status = { start: 'running', pause: 'paused', cancel: 'cancelled' }[action];
  await db.patch('campaigns', id, { status, [`${status}At`]: new Date().toISOString() });
  await audit(actor, `campaign.${action}`, id);
  return getCampaign(id);
}

function scheduleRetry(camp, contact, reason, now) {
  const attempts = contact.attempts || 0;
  if (attempts >= (camp?.maxAttempts || 2)) return { status: 'failed', lastCode: reason, nextAt: null };
  return { status: 'retry', lastCode: reason, nextAt: new Date(now.getTime() + (camp?.retryMinutes || 120) * 60000).toISOString() };
}

// Called by the webhook processor when a campaign call ends or fails to connect.
export async function onCallResult({ contactId, kind, outcome = null, reason = null, now = new Date() }) {
  const contact = await db.get('campaign_contacts', contactId);
  if (!contact || contact.status !== 'calling') return null;
  if (kind === 'completed') {
    const camp = await db.get('campaigns', contact.campaignId);
    let patch = { status: 'done', outcome, nextAt: null };
    if (outcome === 'no_response') patch = scheduleRetry(camp, contact, 'no_response', now);
    else if (outcome === 'callback') {
      // "Abhi busy hoon, kal call karna": ring again the next day, if the campaign still has an attempt left.
      const again = scheduleRetry(camp, contact, 'callback_requested', now);
      patch = again.status === 'retry' ? { ...again, nextAt: new Date(now.getTime() + CALLBACK_HOURS * 3600000).toISOString() } : { status: 'done', outcome, nextAt: null };
    }
    return db.patch('campaign_contacts', contactId, { ...patch, endedAt: now.toISOString() });
  }
  return db.patch('campaign_contacts', contactId, { ...scheduleRetry(await db.get('campaigns', contact.campaignId), contact, reason || 'failed', now), endedAt: now.toISOString() });
}

// One scheduler pass. `placeCall` is injected to avoid an import cycle (calls -> events -> campaigns).
export async function tick({ placeCall, now = new Date(), tickSeconds = 30 } = {}) {
  const summary = { campaigns: 0, dialed: 0, blocked: 0, retried: 0, completed: 0 };
  for (const camp of await db.list('campaigns', { where: { status: 'running' } })) {
    if (new Date(camp.startAt) > now) continue;
    summary.campaigns++;
    const client = await getClient(camp.clientId);
    if (!client) { await db.patch('campaigns', camp.id, { status: 'cancelled', cancelReason: 'client missing' }); continue; }
    const all = await db.list('campaign_contacts', { where: { campaignId: camp.id }, sort: 'ord', dir: 'asc' });

    // Calls that never reported back are treated as not connected.
    for (const c of all.filter((x) => x.status === 'calling' && x.calledAt && now - new Date(x.calledAt) > STUCK_MINUTES * 60000)) {
      Object.assign(c, scheduleRetry(camp, c, 'no_webhook', now)); await db.patch('campaign_contacts', c.id, { status: c.status, lastCode: c.lastCode, nextAt: c.nextAt }); summary.retried++;
    }

    const due = all.filter((c) => c.status === 'queued' || (c.status === 'retry' && (!c.nextAt || new Date(c.nextAt) <= now)));
    const budget = Math.max(1, Math.round((camp.ratePerMin * tickSeconds) / 60));
    for (const c of due.slice(0, budget)) {
      const attempt = (c.attempts || 0) + 1;
      const r = await placeCall({ client, agentKey: camp.agentKey, to: c.to, vars: c.vars, consentRef: c.consentRef, campaignId: camp.id, contactId: c.id, attempt, source: 'campaign', now });
      if (r.ok) { await db.patch('campaign_contacts', c.id, { status: 'calling', attempts: attempt, callId: r.callId, calledAt: now.toISOString(), lastCode: null }); summary.dialed++; continue; }
      if (r.code === 'OUTSIDE_WINDOW' || r.code === 'CLIENT_INACTIVE' || r.code === 'MINUTE_CAP') break; // nothing else will go through right now
      if (r.blocked && !r.retryable) { await db.patch('campaign_contacts', c.id, { status: 'blocked', lastCode: r.code }); summary.blocked++; continue; }
      const patch = r.blocked
        ? { status: 'retry', lastCode: r.code, nextAt: new Date(now.getTime() + 6 * 3600000).toISOString() } // e.g. FREQUENCY_CAP, DND_UNAVAILABLE
        : scheduleRetry(camp, { ...c, attempts: attempt }, 'engine_error', now);
      await db.patch('campaign_contacts', c.id, { ...patch, attempts: r.blocked ? c.attempts || 0 : attempt }); summary.retried++;
      if (!r.blocked) log.warn('campaigns', 'dial failed', { campaignId: camp.id, error: r.error });
    }

    const st = await campaignStats(camp.id);
    if (!st.pending) { await db.patch('campaigns', camp.id, { status: 'completed', completedAt: now.toISOString() }); summary.completed++; }
  }
  return summary;
}

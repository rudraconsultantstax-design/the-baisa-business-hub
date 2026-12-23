// Tenant-scoped API (/api/v1): everything a reseller client — or the admin acting for one — can do.
import { Router } from 'express';
import { db } from '../db/index.js';
import { wrap } from '../middleware.js';
import { publicClient, listAgents, updateClient } from '../services/clients.js';
import { buildAgentSpec, agentKeysFor, ARCHETYPES } from '../verticals/index.js';
import { placeCall, callDocId } from '../services/calls.js';
import * as campaigns from '../services/campaigns.js';
import * as compliance from '../services/compliance.js';
import * as billing from '../services/billing.js';
import * as privacy from '../services/privacy.js';
import { clientStats } from '../services/stats.js';
import { audit } from '../services/audit.js';
import { inc } from '../util/metrics.js';

export const tenantApi = Router();
const lim = (q, d = 50, max = 500) => Math.min(max, Math.max(1, Number(q) || d));
const brief = ({ transcript, extracted, ...c }) => c;
const TENANT_FIELDS = ['id', 'name', 'vertical', 'tier', 'status', 'engine', 'contact', 'phone', 'email', 'gstin', 'stateCode', 'address',
  'profile', 'agentKeys', 'callWindow', 'dlt', 'webhookUrl', 'minuteCap', 'hasApiKey', 'apiKeyHint', 'hasEventSecret', 'createdAt', 'updatedAt'];
const tenantView = (req, c) => { const p = publicClient(c); return req.isAdmin ? p : Object.fromEntries(TENANT_FIELDS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])); };

tenantApi.get('/me', wrap(async (req, res) => {
  const c = req.client;
  res.json({ ok: true, client: tenantView(req, c), window: compliance.windowFor(c), agents: agentKeysFor(c).map((k) => ({ key: k, label: ARCHETYPES[k].label, category: ARCHETYPES[k].category, vars: ARCHETYPES[k].vars })) });
}));

// A client may maintain its own business facts (hours, FAQs, services) — nothing commercial.
tenantApi.patch('/me/profile', wrap(async (req, res) => {
  const allowed = ['businessName', 'persona', 'language', 'city', 'address', 'hours', 'website', 'escalationPhone', 'services', 'faqs', 'policy'];
  const profile = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
  const c = await updateClient(req.client.id, { profile }, req.actor);
  res.json({ ok: true, client: tenantView(req, c), note: 'Re-provision agents to apply the new facts to live calls.' });
}));

tenantApi.get('/stats', wrap(async (req, res) => res.json({ ok: true, ...(await clientStats(req.client.id, billing.isMonth(req.query.month) ? req.query.month : undefined)) })));

tenantApi.get('/agents', wrap(async (req, res) => {
  const provisioned = Object.fromEntries((await listAgents(req.client.id)).map((a) => [a.key, a]));
  res.json({ ok: true, agents: agentKeysFor(req.client).map((k) => { const s = buildAgentSpec(req.client, k); return { key: k, name: s.name, label: s.label, category: s.category, vars: s.vars, welcome: s.welcome, provisioned: !!provisioned[k], simulated: !!provisioned[k]?.dryRun, engine: provisioned[k]?.engine || req.client.engine, engineAgentId: req.isAdmin ? provisioned[k]?.engineAgentId : undefined }; }) });
}));
tenantApi.get('/agents/:key/preview', wrap(async (req, res) => {
  if (!agentKeysFor(req.client).includes(req.params.key)) return res.status(404).json({ ok: false, error: 'agent not enabled' });
  res.json({ ok: true, spec: buildAgentSpec(req.client, req.params.key) });
}));

// ---- calls ----
tenantApi.get('/calls', wrap(async (req, res) => {
  const where = { clientId: req.client.id };
  for (const k of ['status', 'agentKey', 'outcome', 'direction', 'campaignId']) if (req.query[k]) where[k] = String(req.query[k]);
  const rows = await db.list('calls', { where, limit: lim(req.query.limit), offset: Number(req.query.offset) || 0 });
  res.json({ ok: true, calls: rows.map(brief) });
}));
tenantApi.get('/calls/:engine/:callId', wrap(async (req, res) => {
  const c = await db.get('calls', callDocId(req.params.engine, req.params.callId));
  if (!c || c.clientId !== req.client.id) return res.status(404).json({ ok: false, error: 'call not found' });
  res.json({ ok: true, call: c });
}));
tenantApi.post('/calls', wrap(async (req, res) => {
  const { agent, to_number, to, variables, vars, consent_ref } = req.body || {};
  const r = await placeCall({ client: req.client, agentKey: agent, to: to_number || to, vars: variables || vars, consentRef: consent_ref, source: 'api' });
  inc('calls_total', { result: r.ok ? 'placed' : r.blocked ? `blocked_${r.code}` : 'error' });
  res.status(r.ok || r.blocked ? 200 : r.status || 500).json(r);
}));

// The callback queue: calls where the caller asked for a person, was unhappy, or is a hot lead.
tenantApi.get('/followups', wrap(async (req, res) => {
  const rows = await db.list('calls', { where: { clientId: req.client.id, followUp: 'open' }, limit: lim(req.query.limit, 100) });
  res.json({ ok: true, followups: rows.map(brief) });
}));
tenantApi.post('/calls/:engine/:callId/followup', wrap(async (req, res) => {
  const id = callDocId(req.params.engine, req.params.callId);
  const c = await db.get('calls', id);
  if (!c || c.clientId !== req.client.id) return res.status(404).json({ ok: false, error: 'call not found' });
  if (!c.followUp) return res.status(400).json({ ok: false, error: 'this call is not waiting for a callback' });
  const call = await db.patch('calls', id, { followUp: 'done', followUpAt: new Date().toISOString(), followUpBy: req.actor, followUpNote: String(req.body?.note || '').slice(0, 500) });
  res.json({ ok: true, call: brief(call) });
}));

// ---- campaigns ----
const own = async (req, res) => { const c = await campaigns.getCampaign(req.params.id); if (!c || c.clientId !== req.client.id) { res.status(404).json({ ok: false, error: 'campaign not found' }); return null; } return c; };
tenantApi.get('/campaigns', wrap(async (req, res) => res.json({ ok: true, campaigns: await campaigns.listCampaigns(req.client.id) })));
tenantApi.post('/campaigns', wrap(async (req, res) => {
  const b = req.body || {};
  const c = await campaigns.createCampaign({ clientId: req.client.id, name: b.name, agentKey: b.agent, contacts: b.contacts, csv: b.csv, startAt: b.start_at, ratePerMin: b.rate_per_min, maxAttempts: b.max_attempts, retryMinutes: b.retry_minutes, defaultVars: b.variables, consentRef: b.consent_ref, start: !!b.start }, req.actor);
  res.status(201).json({ ok: true, campaign: c });
}));
tenantApi.get('/campaigns/:id', wrap(async (req, res) => { const c = await own(req, res); if (c) res.json({ ok: true, campaign: c, contacts: await campaigns.listContacts(c.id, { limit: lim(req.query.limit, 200, 5000) }) }); }));
tenantApi.post('/campaigns/:id/:action', wrap(async (req, res) => {
  if (!['start', 'pause', 'cancel'].includes(req.params.action)) return res.status(400).json({ ok: false, error: 'action must be start, pause or cancel' });
  if (await own(req, res)) res.json({ ok: true, campaign: await campaigns.setCampaignStatus(req.params.id, req.params.action, req.actor) });
}));

// ---- leads, billing ----
tenantApi.get('/leads', wrap(async (req, res) => res.json({ ok: true, leads: await db.list('leads', { where: { clientId: req.client.id }, limit: lim(req.query.limit, 100) }) })));
tenantApi.get('/usage', wrap(async (req, res) => res.json({ ok: true, usage: await billing.aggregate(req.client.id, billing.isMonth(req.query.month) ? req.query.month : undefined) })));
tenantApi.get('/invoices', wrap(async (req, res) => {
  const link = await billing.linkSigner();
  const issued = (await billing.listInvoices(req.client.id)).map((i) => ({ ...i, economics: req.isAdmin ? i.economics : undefined, url: link.url(i.clientId, i.month) }));
  const current = await billing.computeInvoice(req.client, billing.monthKey());
  if (!req.isAdmin) delete current.economics; // margins are the reseller's business
  res.json({ ok: true, current, invoices: issued });
}));

// ---- compliance & privacy ----
tenantApi.post('/optout', wrap(async (req, res) => {
  if (!req.body?.number) return res.status(400).json({ ok: false, error: 'number required' });
  const rec = await compliance.addSuppression(req.client.id, req.body.number, req.body.reason || 'manual');
  await audit(req.actor, 'suppression.add', req.client.id);
  res.json({ ok: true, suppressed: rec });
}));
tenantApi.get('/suppression', wrap(async (req, res) => res.json({ ok: true, suppression: await db.list('suppression', { where: { clientId: req.client.id }, limit: lim(req.query.limit, 200, 2000) }) })));
tenantApi.post('/consent', wrap(async (req, res) => {
  const { number, purpose = 'marketing', source = 'api', ref, text } = req.body || {};
  if (!number || !ref) return res.status(400).json({ ok: false, error: 'number and ref (your consent record id) are required' });
  res.status(201).json({ ok: true, consent: await compliance.logConsent({ clientId: req.client.id, number, purpose, source, ref, text, ip: req.ip }) });
}));
tenantApi.post('/privacy/export', wrap(async (req, res) => { if (!req.body?.number) return res.status(400).json({ ok: false, error: 'number required' }); res.json({ ok: true, data: await privacy.exportSubject(req.client.id, req.body.number) }); }));
tenantApi.post('/privacy/erase', wrap(async (req, res) => { if (!req.body?.number) return res.status(400).json({ ok: false, error: 'number required' }); res.json({ ok: true, ...(await privacy.eraseSubject(req.client.id, req.body.number, req.actor)) }); }));

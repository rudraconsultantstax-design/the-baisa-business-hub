// Reseller console API (/api/admin): cross-tenant operations. Admin key only.
import { Router } from 'express';
import { db } from '../db/index.js';
import { wrap } from '../middleware.js';
import * as clients from '../services/clients.js';
import * as billing from '../services/billing.js';
import * as campaigns from '../services/campaigns.js';
import { overview } from '../services/stats.js';
import { runOnce } from '../services/scheduler.js';
import { TIERS, MIN_TERM_MONTHS, TRIAL_MINUTES } from '../config/tiers.js';
import { VERTICALS, ARCHETYPES, TIER_AGENT_LIMIT, LANGUAGES, sampleLine } from '../verticals/index.js';
import { engineStatus } from '../engines/index.js';
import { audit } from '../services/audit.js';

export const adminApi = Router();
const month = (q) => (billing.isMonth(q) ? q : billing.monthKey());

export const catalog = () => ({
  tiers: Object.values(TIERS).map((t) => ({ ...t, agentLimit: TIER_AGENT_LIMIT[t.key] })), minTermMonths: MIN_TERM_MONTHS, trialMinutes: TRIAL_MINUTES, languages: LANGUAGES,
  verticals: Object.values(VERTICALS).map((v) => ({ key: v.key, label: v.label, persona: v.persona, agents: v.agents, callWindow: v.callWindow || null, sampleServices: v.sampleServices, sample: sampleLine(v.key) })),
  agents: Object.entries(ARCHETYPES).map(([key, a]) => ({ key, label: a.label, category: a.category, vars: a.vars })),
});

adminApi.get('/overview', wrap(async (req, res) => res.json({ ok: true, ...(await overview(month(req.query.month))) })));
adminApi.get('/catalog', (_req, res) => res.json({ ok: true, ...catalog(), engines: engineStatus() }));

adminApi.get('/clients', wrap(async (_req, res) => res.json({ ok: true, clients: (await clients.listClients()).map(clients.publicClient) })));
adminApi.post('/clients', wrap(async (req, res) => {
  const r = await clients.createClient(req.body || {}, req.actor);
  const provisioned = req.body?.provision === false ? [] : await clients.provisionAgents(r.client.id, { actor: req.actor });
  res.status(201).json({ ok: true, ...r, provisioned, note: 'Store apiKey and eventSecret now — they are shown only once.' });
}));
adminApi.get('/clients/:id', wrap(async (req, res) => {
  const c = await clients.getClient(req.params.id);
  if (!c) return res.status(404).json({ ok: false, error: 'client not found' });
  res.json({ ok: true, client: clients.publicClient(c), agents: await clients.listAgents(c.id) });
}));
adminApi.patch('/clients/:id', wrap(async (req, res) => {
  const c = await clients.updateClient(req.params.id, req.body || {}, req.actor);
  if (!c) return res.status(404).json({ ok: false, error: 'client not found' });
  res.json({ ok: true, client: c });
}));
adminApi.post('/clients/:id/provision', wrap(async (req, res) => res.json({ ok: true, results: await clients.provisionAgents(req.params.id, { force: !!req.body?.force, actor: req.actor }) })));
adminApi.post('/clients/:id/rotate-key', wrap(async (req, res) => {
  const apiKey = await clients.rotateKey(req.params.id, req.actor);
  if (!apiKey) return res.status(404).json({ ok: false, error: 'client not found' });
  res.json({ ok: true, apiKey, note: 'The previous key stopped working immediately.' });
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
  const where = {}; for (const k of ['clientId', 'status', 'outcome']) if (req.query[k]) where[k] = String(req.query[k]);
  const rows = await db.list('calls', { where, limit: Math.min(500, Number(req.query.limit) || 100) });
  res.json({ ok: true, calls: rows.map(({ transcript, extracted, ...c }) => c) });
}));
adminApi.get('/campaigns', wrap(async (_req, res) => res.json({ ok: true, campaigns: await campaigns.listCampaigns() })));

adminApi.get('/invoices', wrap(async (req, res) => {
  const p = await billing.portfolio(month(req.query.month));
  res.json({ ok: true, ...p, invoices: p.invoices.map((i) => ({ ...i, url: `/invoice/${i.clientId}/${i.month}?t=${billing.invoiceToken(i.clientId, i.month)}` })) });
}));
adminApi.post('/invoices/finalize', wrap(async (req, res) => {
  const m = req.body?.month;
  if (!billing.isMonth(m)) return res.status(400).json({ ok: false, error: 'month (YYYY-MM) is required' });
  if (m >= billing.monthKey() && !req.body?.force) return res.status(400).json({ ok: false, error: 'that month is not over yet — pass force:true to issue early' });
  const out = req.body?.client_id ? [await billing.finalizeInvoice(req.body.client_id, m, { actor: req.actor })] : await billing.finalizeAll(m, { actor: req.actor });
  res.json({ ok: true, invoices: out.map((i) => ({ ...i, url: i.number ? `/invoice/${i.clientId}/${i.month}?t=${billing.invoiceToken(i.clientId, i.month)}` : null })) });
}));
adminApi.post('/invoices/:clientId/:month/paid', wrap(async (req, res) => {
  const inv = await billing.markPaid(req.params.clientId, req.params.month, { ref: req.body?.ref, method: req.body?.method || 'manual', actor: req.actor });
  if (!inv) return res.status(404).json({ ok: false, error: 'invoice not issued yet' });
  res.json({ ok: true, invoice: inv });
}));

adminApi.get('/site-leads', wrap(async (_req, res) => res.json({ ok: true, leads: await db.list('site_leads', { limit: 200 }) })));
adminApi.get('/audit', wrap(async (req, res) => res.json({ ok: true, audit: await db.list('audit', { limit: Math.min(500, Number(req.query.limit) || 100) }) })));
adminApi.post('/scheduler/run', wrap(async (_req, res) => res.json({ ok: true, ...(await runOnce()) })));

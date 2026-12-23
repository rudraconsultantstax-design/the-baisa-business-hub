import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfg } from './config/env.js';
import { securityHeaders, accessLog, rateLimit, adminOnly, tenant, errorHandler, wrap } from './middleware.js';
import { publicApi } from './routes/public.js';
import { webhooks } from './routes/webhooks.js';
import { adminApi } from './routes/admin.js';
import { tenantApi } from './routes/tenant.js';
import { placeCall } from './services/calls.js';
import * as compliance from './services/compliance.js';
import * as billing from './services/billing.js';
import { getClient } from './services/clients.js';
import { db } from './db/index.js';
import { inc, render as renderMetrics } from './util/metrics.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', cfg.trustProxy); // number of reverse proxies in front (Caddy / nginx / Traefik)
  app.use(securityHeaders);
  app.use(accessLog);
  // Keep the raw body: webhook signatures (ElevenLabs, Razorpay) are computed over the exact bytes.
  app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); } }));

  app.use(publicApi);
  app.use('/webhooks', rateLimit({ bucket: 'webhook', perMin: 600 }), webhooks);
  app.use('/api/admin', rateLimit({ bucket: 'admin' }), adminOnly, adminApi);
  app.use('/api/v1', rateLimit({ bucket: 'tenant' }), tenant, tenantApi);
  app.get('/metrics', adminOnly, wrap(async (_req, res) => res.type('text/plain').send(renderMetrics({ clients: await db.count('clients'), calls_stored: await db.count('calls') }))));

  // ---- v1.x endpoints, kept so existing n8n workflows and scripts keep working unchanged ----
  const legacy = rateLimit({ bucket: 'legacy' });
  app.post('/calls/outbound', legacy, tenant, wrap(async (req, res) => {
    const { agent, to_number, variables = {}, consent_ref } = req.body || {};
    if (!agent) return res.status(400).json({ ok: false, error: 'agent is required' });
    if (!to_number) return res.status(400).json({ ok: false, error: 'valid to_number required (E.164)' });
    const r = await placeCall({ client: req.client, agentKey: agent, to: to_number, vars: variables, consentRef: consent_ref, source: 'api' });
    inc('calls_total', { result: r.ok ? 'placed' : r.blocked ? `blocked_${r.code}` : 'error' });
    res.status(r.ok || r.blocked ? 200 : r.status || 500).json(r);
  }));
  app.post('/optout', legacy, tenant, wrap(async (req, res) => {
    if (!req.body?.number) return res.status(400).json({ ok: false, error: 'number required' });
    res.json({ ok: true, suppressed: await compliance.addSuppression(req.client.id, req.body.number, req.body.reason || 'manual') });
  }));
  app.get('/billing', legacy, adminOnly, wrap(async (req, res) => res.json(await billing.portfolio(billing.isMonth(req.query.month) ? req.query.month : undefined))));
  app.get('/billing/:clientId', legacy, adminOnly, wrap(async (req, res) => {
    if (!(await getClient(req.params.clientId))) return res.status(404).json({ error: `unknown client ${req.params.clientId}` });
    const m = billing.isMonth(req.query.month) ? req.query.month : billing.monthKey();
    res.json((await billing.getInvoice(req.params.clientId, m)) || (await billing.computeInvoice(req.params.clientId, m)));
  }));

  // ---- web UIs: marketing site, reseller console, client portal ----
  const pub = path.join(__dirname, '..', 'public');
  app.use(express.static(pub, { extensions: ['html'], maxAge: cfg.prod ? '1h' : 0, index: 'index.html' }));
  app.use((_req, res) => res.status(404).json({ ok: false, error: 'not found' }));
  app.use(errorHandler);
  return app;
}

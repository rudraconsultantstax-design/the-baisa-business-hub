import express from 'express';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cfg } from './config/env.js';
import { securityHeaders, accessLog, rateLimit, keyRateLimit, adminOnly, tenant, errorHandler, wrap } from './middleware.js';
import { publicApi } from './routes/public.js';
import { webhooks } from './routes/webhooks.js';
import { adminApi } from './routes/admin.js';
import { opsApi, opsAdmin } from './routes/ops.js';
import { tools } from './routes/tools.js';
import { diaryApi, diaryFeed } from './routes/diary.js';
import { reportApi } from './routes/report.js';
import { exampleGate } from './routes/example.js';
import { tenantApi, phoneFrom, subject, NEED_PHONE } from './routes/tenant.js';
import { placeCall } from './services/calls.js';
import * as compliance from './services/compliance.js';
import * as billing from './services/billing.js';
import { getClient } from './services/clients.js';
import { db } from './db/index.js';
import { audit } from './services/audit.js';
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
  app.use(opsApi); // GET /backup, with a token of its own
  app.use(diaryFeed); // GET /diary/<client>/<token>.ics, for calendar apps
  app.use('/webhooks', rateLimit({ bucket: 'webhook', perMin: 600 }), webhooks);
  app.use('/tools', rateLimit({ bucket: 'tools', perMin: 600 }), tools); // what an assistant can do during a call, each with a key of its own
  // The signed-in APIs are limited per API key (see keyRateLimit); webhooks and the public form stay per address.
  app.use('/api/admin', keyRateLimit({ bucket: 'admin' }), adminOnly, opsAdmin, adminApi);
  app.use('/api/v1', keyRateLimit({ bucket: 'tenant' }), tenant, diaryApi, reportApi, tenantApi);
  app.use('/api/example', exampleGate, diaryApi, reportApi, tenantApi); // made-up records, for looking only (services/example.js)
  app.get('/metrics', keyRateLimit({ bucket: 'metrics' }), adminOnly, wrap(async (_req, res) => res.type('text/plain').send(renderMetrics({ clients: await db.count('clients'), calls_stored: await db.count('calls') }))));

  // ---- v1.x endpoints, kept so existing n8n workflows and scripts keep working unchanged ----
  const legacy = keyRateLimit({ bucket: 'legacy' });
  app.post('/calls/outbound', legacy, tenant, wrap(async (req, res) => {
    const { agent, to_number, variables = {}, consent_ref } = req.body || {};
    if (!agent) return res.status(400).json({ ok: false, error: 'agent is required' });
    if (!to_number) return res.status(400).json({ ok: false, error: 'valid to_number required (E.164)' });
    const r = await placeCall({ client: req.client, agentKey: agent, to: to_number, vars: variables, consentRef: consent_ref, source: 'api' });
    inc('calls_total', { result: r.ok ? 'placed' : r.blocked ? `blocked_${r.code}` : 'error' });
    if (r.ok) await audit(req.actor, 'call.place', `${req.client.id}:${r.engine}:${r.callId}`, { agent, source: 'api' });
    res.status(r.ok || r.blocked ? 200 : r.status || 500).json(r);
  }));
  app.post('/optout', legacy, tenant, wrap(async (req, res) => {
    // Anything that is not a phone number cannot be blocked: say so, rather than answer "ok" with nothing done.
    const number = phoneFrom(req.body?.number);
    if (!number) return res.status(400).json({ ok: false, error: NEED_PHONE });
    const reason = String(req.body.reason || 'manual').slice(0, 60);
    const suppressed = await compliance.addSuppression(req.client.id, number, reason);
    await audit(req.actor, 'suppression.add', subject(req.client.id, number), { reason, via: '/optout' });
    res.json({ ok: true, suppressed });
  }));
  // The version 1 objects, exactly as they were, with `ok` added so these answer like every other endpoint.
  app.get('/billing', legacy, adminOnly, wrap(async (req, res) => res.json({ ok: true, ...(await billing.portfolio(billing.isMonth(req.query.month) ? req.query.month : undefined)) })));
  app.get('/billing/:clientId', legacy, adminOnly, wrap(async (req, res) => {
    if (!(await getClient(req.params.clientId))) return res.status(404).json({ ok: false, error: `unknown client ${req.params.clientId}` });
    const m = billing.isMonth(req.query.month) ? req.query.month : billing.monthKey();
    const inv = (await billing.getInvoice(req.params.clientId, m)) || (await billing.computeInvoice(req.params.clientId, m));
    res.json({ ok: !inv.error, ...inv });
  }));

  // ---- web UIs: marketing site, reseller console, client portal ----
  const pub = path.join(__dirname, '..', 'public');
  // Pages, scripts and styles belong together: a browser that kept an old one of them for an hour could show an empty
  // page after an update. So it asks each time (and mostly hears "unchanged"); only fonts and pictures are kept.
  const keep = (res, file) => { if (/\.(html|js|css)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); };
  // The picture a chat app shows for a link needs its whole address, which only the running service knows.
  app.get('/', wrap(async (_req, res) => {
    const page = await readFile(path.join(pub, 'index.html'), 'utf8'), base = String(cfg.publicBaseUrl || '').replace(/\/+$/, '');
    res.set('Cache-Control', 'no-cache').type('html').send(base ? page.replace(/content="(\/(?:assets\/og\.png)?)"/g, (_m, p) => `content="${base}${p}"`) : page);
  }));
  app.use(express.static(pub, { extensions: ['html'], maxAge: cfg.prod ? '1h' : 0, index: 'index.html', setHeaders: keep }));
  app.use((_req, res) => res.status(404).json({ ok: false, error: 'not found' }));
  app.use(errorHandler);
  return app;
}

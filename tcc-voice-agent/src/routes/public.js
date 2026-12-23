// Unauthenticated surface: health, pricing catalogue for the website, lead form, signed invoice links.
import { Router } from 'express';
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { wrap, rateLimit } from '../middleware.js';
import { catalog } from './admin.js';
import { ARCHETYPES, VERTICALS } from '../verticals/index.js';
import { engineStatus } from '../engines/index.js';
import { getClient } from '../services/clients.js';
import * as billing from '../services/billing.js';
import * as compliance from '../services/compliance.js';
import { placeCall } from '../services/calls.js';
import { notifyTeam } from '../integrations/notify.js';
import { normalizePhone, isValidE164, newId } from '../util/ids.js';
import { VERSION } from '../version.js';

export const publicApi = Router();
export const CONSENT_TEXT = 'I agree to be contacted by phone and WhatsApp, including by an automated AI assistant, about this enquiry. I can opt out at any time.';

publicApi.get('/health', (_req, res) => res.json({ ok: true, service: 'tcc-voice-agent', version: VERSION, dryRun: cfg.dryRun, engines: engineStatus(), agents: Object.keys(ARCHETYPES), time: new Date().toISOString() }));
publicApi.get('/ready', wrap(async (_req, res) => { try { await db.ping(); res.json({ ok: true, storage: db.kind }); } catch { res.status(503).json({ ok: false, storage: 'unavailable' }); } }));

publicApi.get('/api/public/catalog', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ ok: true, ...catalog(), consentText: CONSENT_TEXT, window: { start: cfg.windowStart, end: cfg.windowEnd }, retentionDays: cfg.retentionDays, suppressionDays: cfg.suppressionDays, seller: { name: cfg.seller.name, phone: cfg.seller.phone, email: cfg.seller.email, address: cfg.seller.address }, demoCalls: process.env.SITE_DEMO_CALLS === 'true' });
});

// Website enquiry form. Consent is mandatory, timestamped and stored with the exact wording shown.
// Free text from strangers ends up in alerts and, for demo calls, in what the assistant says. Keep letters only.
const personName = (s) => String(s || '').normalize('NFKC').replace(/[^\p{L}\p{M} .'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
const plainText = (s, max) => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const LEADS_PER_DAY = () => Number(process.env.SITE_LEADS_DAILY_CAP || 300);

publicApi.post('/api/public/lead', rateLimit({ bucket: 'lead', perMin: 5 }), rateLimit({ bucket: 'lead-all', perMin: 30, key: () => 'all' }), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // honeypot field — bots fill it, humans never see it
  const name = personName(b.name);
  const phone = normalizePhone(b.phone);
  if (name.length < 2) return res.status(400).json({ ok: false, error: 'Please enter your name.' });
  if (!isValidE164(phone)) return res.status(400).json({ ok: false, error: 'Please enter a valid mobile number.' });
  if (b.consent !== true) return res.status(400).json({ ok: false, error: 'Please tick the consent box so we can contact you.' });

  const day = compliance.ist().day;
  if ((await db.count('site_leads', { day })) >= LEADS_PER_DAY()) return res.status(429).json({ ok: false, error: 'We are receiving a lot of enquiries right now. Please try again tomorrow or call us.' });
  const id = newId('lead');
  const vertical = VERTICALS[b.vertical] ? b.vertical : null;
  const business = plainText(b.business, 120);
  await db.put('site_leads', id, { name, phone, business, vertical, plan: plainText(b.plan, 20), message: plainText(b.message, 500), day, at: new Date().toISOString() });
  await compliance.logConsent({ clientId: 'tcc', number: phone, purpose: 'lead_qualify', source: 'website', ref: id, ip: req.ip, text: CONSENT_TEXT });
  await notifyTeam(`New website enquiry: ${name} (${phone})${business ? ' — ' + business.slice(0, 60) : ''}${vertical ? ' [' + vertical + ']' : ''}`, { leadId: id });

  // Optional "our AI calls you in 30 seconds" demo. Off by default: it lets a visitor trigger a call to
  // any number, so it is capped per day and still passes the full compliance gate.
  let calling = false, reason = null;
  if (process.env.SITE_DEMO_CALLS === 'true' && b.callMe === true) {
    const cap = Number(process.env.SITE_DEMO_DAILY_CAP || 25);
    const today = day;
    const tcc = await getClient('tcc');
    const usedToday = await db.count('calls', { clientId: 'tcc', source: 'website', day: today });
    const already = await db.count('calls', { clientId: 'tcc', to: phone, day: today });
    if (!tcc) reason = 'not configured';
    else if (!/^\+91[6-9]\d{9}$/.test(phone)) reason = 'our team will call you shortly'; // demo calls go to Indian mobiles only
    else if (usedToday >= cap || already >= 1) reason = 'demo limit reached — our team will call you';
    else {
      const r = await placeCall({ client: tcc, agentKey: 'lead_qualify', to: phone, vars: { customer_name: name, interest: 'AI voice agent' }, consentRef: id, source: 'website' });
      calling = !!r.ok; reason = r.ok ? null : (r.code === 'OUTSIDE_WINDOW' ? 'we call between 9am and 9pm IST — we will ring you then' : 'our team will call you shortly');
    }
  }
  res.status(201).json({ ok: true, id, calling, message: calling ? 'Our AI assistant is calling you now.' : (reason || 'Thank you — our team will contact you shortly.') });
}));

// Signed invoice link, safe to send over WhatsApp / email.
publicApi.get('/invoice/:clientId/:month', wrap(async (req, res) => {
  const { clientId, month } = req.params;
  if (!billing.isMonth(month) || !(await billing.checkInvoiceToken(clientId, month, req.query.t))) return res.status(404).send('Not found');
  const inv = (await billing.getInvoice(clientId, month)) || (await billing.computeInvoice(clientId, month));
  if (!inv || inv.error) return res.status(404).send('Not found');
  res.set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'private, no-store').send(billing.renderInvoiceHtml(inv));
}));

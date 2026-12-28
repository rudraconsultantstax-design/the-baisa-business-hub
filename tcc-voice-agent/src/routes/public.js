// Unauthenticated surface: health, pricing catalogue for the website, lead form, signed invoice links.
import { Router } from 'express';
import { db } from '../db/index.js';
import { cfg, envBool, envNum } from '../config/env.js';
import { wrap, rateLimit } from '../middleware.js';
import { catalog } from './admin.js';
import { ARCHETYPES, VERTICALS, buildAgentSpec } from '../verticals/index.js';
import { engineStatus } from '../engines/index.js';
import { getClient } from '../services/clients.js';
import { ownAccount } from '../services/setup.js';
import * as billing from '../services/billing.js';
import * as compliance from '../services/compliance.js';
import { placeCall } from '../services/calls.js';
import { notifyTeam } from '../integrations/notify.js';
import { keepClientEvents } from '../services/outbox.js';
import { audit } from '../services/audit.js';
import { normalizePhone, isValidE164, newId, sha256 } from '../util/ids.js';
import { monthLabel } from '../util/money.js';
import { VERSION } from '../version.js';

export const publicApi = Router();
export const CONSENT_TEXT = 'I agree to be contacted by phone and WhatsApp, including by an automated AI assistant, about this enquiry. I can opt out at any time.';

publicApi.get('/health', (_req, res) => res.json({ ok: true, service: 'tcc-voice-agent', version: VERSION, dryRun: cfg.dryRun, engines: engineStatus(), agents: Object.keys(ARCHETYPES), time: new Date().toISOString() }));
publicApi.get('/ready', wrap(async (_req, res) => { try { await db.ping(); res.json({ ok: true, storage: db.kind }); } catch { res.status(503).json({ ok: false, storage: 'unavailable' }); } }));

const demoCallsOn = () => envBool('SITE_DEMO_CALLS');
// The number a visitor can ring to hear the seller's own receptionist. Every call to it costs money, so the site shows it
// only when that was asked for, and only while an assistant really answers it.
async function ownLine() {
  if (!envBool('SITE_SHOW_LINE')) return null;
  const own = await ownAccount(), phone = own?.phoneLine?.number || null, whatsapp = own?.whatsappLine?.number || null;
  return phone || whatsapp ? { phone, whatsapp } : null;
}
// A link of its own for every trade, to send to somebody of that trade: the website, open at "Talk to it now".
publicApi.get('/demo/:trade', (req, res) => { const key = String(req.params.trade).toLowerCase().replaceAll('-', '_'); res.redirect(302, Object.hasOwn(VERTICALS, key) ? `/?for=${key}` : '/'); });

publicApi.get('/api/public/catalog', wrap(async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  // A do-not-call request never ends by itself unless OPTOUT_SUPPRESSION_DAYS brings an expiry back. The site
  // prints a number of days only when there is one: suppressionDays is 0 and suppressionNeverExpires is true otherwise.
  const days = compliance.suppressionDays();
  res.json({ ok: true, ...catalog(), consentText: CONSENT_TEXT, window: { start: cfg.windowStart, end: cfg.windowEnd }, retentionDays: cfg.retentionDays, suppressionDays: days, suppressionNeverExpires: days === 0, seller: { name: cfg.seller.name, phone: cfg.seller.phone, email: cfg.seller.email, address: cfg.seller.address }, demoCalls: demoCallsOn(), line: await ownLine() });
}));

// Website enquiry form. Consent is mandatory, timestamped and stored with the exact wording shown.
// Free text from strangers ends up in alerts and, for demo calls, in what the assistant says. Keep letters only.
const personName = (s) => String(s || '').normalize('NFKC').replace(/[^\p{L}\p{M} .'-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
const plainText = (s, max) => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const LEADS_PER_DAY = () => envNum('SITE_LEADS_DAILY_CAP', 300);

// Demo calls are limited to a number a day, and to one a day for each phone number. A call takes its two places
// with inserts that only one request can win, so two visitors (or one visitor pressing the button twice) at the
// same moment cannot both slip under a limit. Only the day and a fingerprint of the number are kept, and places
// from earlier days are cleared as the next ones are taken.
const DEMO_PER_DAY = () => Math.max(0, Math.trunc(envNum('SITE_DEMO_DAILY_CAP', 25)) || 0);
async function reserveDemoCall(phone, day) {
  const cap = DEMO_PER_DAY(), at = new Date().toISOString();
  for (const s of await db.list('demo_slots', { limit: 1000 })) if (s.day < day) await db.del('demo_slots', s.id);
  const used = await db.count('demo_slots', { day, kind: 'day' });
  if (used >= cap) return null;
  const mine = `${day}:n:${sha256(phone).slice(0, 32)}`;
  if (!(await db.insert('demo_slots', mine, { day, kind: 'number', at }))) return null; // this number already had its call today
  for (let i = 0; i < cap; i++) {
    const id = `${day}:${((used + i) % cap) + 1}`;
    if (await db.insert('demo_slots', id, { day, kind: 'day', at })) return [mine, id];
  }
  await db.del('demo_slots', mine);
  return null;
}
const releaseDemoCall = async (slots) => { for (const id of slots || []) await db.del('demo_slots', id); };

// What the demo assistant says in each blank of its script. The blanks are read from the script itself, so one
// added to it later still gets a value: a call with an empty blank is refused (the assistant would say nothing
// where a word belongs), and the visitor who asked for a call would never get it.
// An hour of the calling window, the way the website writes it ("9 am", "12 noon"); 0 and 24 are both midnight.
const hourName = (n) => (n === 0 || n === 24 ? '12 midnight' : n === 12 ? '12 noon' : n < 12 ? `${n} am` : `${n - 12} pm`);
const DEMO_TOPIC = 'AI voice agent';
export function demoVars(spec, { name }) {
  const known = { customer_name: name, interest: DEMO_TOPIC, service: DEMO_TOPIC, product: DEMO_TOPIC, project: DEMO_TOPIC, reason: 'your enquiry on our website' };
  return Object.fromEntries(spec.vars.map((v) => [v, known[v] || 'your enquiry']));
}

publicApi.post('/api/public/lead', rateLimit({ bucket: 'lead', perMin: 5 }), rateLimit({ bucket: 'lead-all', perMin: 30, key: () => 'all' }), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.website) return res.json({ ok: true }); // honeypot field — bots fill it, humans never see it
  const name = personName(b.name);
  const phone = normalizePhone(b.phone);
  if (name.length < 2) return res.status(400).json({ ok: false, error: 'Please enter your name.' });
  if (!isValidE164(phone)) return res.status(400).json({ ok: false, error: 'Please enter a valid mobile number.' });
  if (b.consent !== true) return res.status(400).json({ ok: false, error: 'Please tick the consent box so we can contact you.' });

  const day = compliance.ist().day;
  if ((await db.count('site_leads', { day })) >= LEADS_PER_DAY()) return res.status(429).json({ ok: false, code: 'FULL', error: 'We are receiving a lot of enquiries right now. Please try again tomorrow or call us.' });
  const id = newId('lead');
  const vertical = VERTICALS[b.vertical] ? b.vertical : null;
  const business = plainText(b.business, 120);
  await db.put('site_leads', id, { name, phone, business, vertical, plan: plainText(b.plan, 20), message: plainText(b.message, 500), day, at: new Date().toISOString() });
  await compliance.logConsent({ clientId: 'tcc', number: phone, purpose: 'lead_qualify', source: 'website', ref: id, ip: req.ip, text: CONSENT_TEXT });
  // The enquiry belongs to our own account, so its own system hears of it too, if it has an address.
  (await keepClientEvents(await getClient('tcc'), [['enquiry.created', { enquiryId: id, name, number: phone, business, vertical, plan: plainText(b.plan, 20), message: plainText(b.message, 500), wantsCall: b.callMe === true, consoleUrl: `${cfg.publicBaseUrl}/admin` }]]))();

  // Optional "our AI calls you in 30 seconds" demo. Off by default: it lets a visitor trigger a call to
  // any number, so it is capped per day and still passes the full compliance gate.
  let calling = false, reason = null, hours = null;
  try {
    if (demoCallsOn() && b.callMe === true) {
      const tcc = await getClient('tcc');
      const LIMIT = 'demo limit reached — our team will call you';
      if (!tcc) reason = 'our team will call you shortly';
      else if (!/^\+91[6-9]\d{9}$/.test(phone)) reason = 'our team will call you shortly'; // demo calls go to Indian mobiles only
      // Calls already on record count too: demo calls made before places were kept, and a number we rang today for another reason.
      else if ((await db.count('calls', { clientId: 'tcc', source: 'website', day })) >= DEMO_PER_DAY() || (await db.count('calls', { clientId: 'tcc', to: phone, day })) >= 1) reason = LIMIT;
      else {
        const slots = await reserveDemoCall(phone, day);
        if (!slots) reason = LIMIT;
        else {
          let r;
          try { r = await placeCall({ client: tcc, agentKey: 'lead_qualify', to: phone, vars: demoVars(buildAgentSpec(tcc, 'lead_qualify'), { name }), consentRef: id, source: 'website' }); }
          catch (e) { await releaseDemoCall(slots); throw e; }
          // A call that certainly did not start gives its places back; one that may have rung keeps them.
          if (!r.ok && !['DIAL_UNCONFIRMED', 'CALL_FAILED'].includes(r.code)) await releaseDemoCall(slots);
          // Outside calling hours the visitor is told the hours that are really set, not the usual ones.
          const w = compliance.windowFor(tcc, 'lead_qualify');
          if (r.code === 'OUTSIDE_WINDOW') hours = { start: w.start, end: w.end }; // the page says it in the visitor's own language
          calling = !!r.ok; reason = r.ok ? null : (r.code === 'OUTSIDE_WINDOW' ? `We call between ${hourName(w.start)} and ${hourName(w.end)}, India time. Our team will call you then.` : 'our team will call you shortly');
        }
      }
    }
  } finally {
    // Last, because it says what became of the wish to be called, but also when that call went wrong. It is not waited for,
    // so the visitor has the answer at once.
    notifyTeam(`New website enquiry: ${name} (${phone})${business ? ' — ' + business.slice(0, 60) : ''}${vertical ? ' [' + vertical + ']' : ''}${b.callMe !== true ? '' : calling ? '. The assistant is ringing them now.' : '. They asked to be called and the assistant is not ringing them: please call them.'}`, { clientId: 'tcc', leadId: id });
  }
  // Nobody is signed in on the website, so the "who" of this row is the form itself.
  await audit('website', 'lead.create', id, { vertical, demoCall: calling });
  res.status(201).json({ ok: true, id, calling, ...(hours ? { hours } : {}), message: calling ? 'Our AI assistant is calling you now.' : (reason || 'Thank you — our team will contact you shortly.') });
}));

// Signed invoice link, safe to send over WhatsApp / email.
publicApi.get('/invoice/:clientId/:month', wrap(async (req, res) => {
  const { clientId, month } = req.params;
  if (!billing.isMonth(month) || !(await billing.checkInvoiceToken(clientId, month, req.query.t))) return res.status(404).send('Not found');
  const inv = (await billing.getInvoice(clientId, month)) || (await billing.computeInvoice(clientId, month));
  if (!inv || inv.error) return res.status(404).send('Not found');
  // A month with nothing to bill (before the client started, on trial, after it left) has no invoice to show.
  if (inv.billable === false && !inv.number) return res.status(404).type('text/plain').send(`There is no invoice for ${monthLabel(month)}. If you were expecting one, please contact ${cfg.seller.name}.`);
  res.set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'private, no-store').send(billing.renderInvoiceHtml(inv));
}));

import { Router } from 'express';
import * as bolna from '../engines/bolna.js';
import * as eleven from '../engines/elevenlabs.js';
import * as razorpay from '../integrations/razorpay.js';
import { processCallEvent } from '../services/events.js';
import { markPaid } from '../services/billing.js';
import { isDueRef, dueInvoice } from '../services/due-link.js';
import { db } from '../db/index.js';
import { notifyTeam } from '../integrations/notify.js';
import { inr } from '../util/money.js';
import { wrap } from '../middleware.js';
import { inc } from '../util/metrics.js';
import { log } from '../util/log.js';

export const webhooks = Router();

async function handle(engineName, evt, res) {
  if (evt.unauthorized) { inc('webhooks_total', { engine: engineName, result: 'unauthorized' }); return res.status(401).json({ ok: false, error: 'bad token' }); }
  try {
    const out = await processCallEvent(evt);
    inc('webhooks_total', { engine: engineName, result: out.duplicate ? 'duplicate' : out.ignored ? 'ignored' : out.ok ? evt.kind : 'error' });
    return res.json(out);
  } catch (e) {
    log.error('webhook', 'processing failed', { engine: engineName, error: e.message });
    inc('webhooks_total', { engine: engineName, result: 'error' });
    // Not 200: the engine must send this again. Processing picks up where it stopped and never meters a call twice.
    return res.status(500).json({ ok: false, error: 'processing error' });
  }
}

// {PUBLIC_BASE_URL}/webhooks/bolna?client_id=<id>&agent=<key>&token=<per-agent token>
webhooks.post('/bolna', wrap(async (req, res) => handle('bolna', bolna.parseWebhook({ body: req.body, query: req.query }), res)));

// Workspace-level post-call webhook, HMAC-signed (ElevenLabs-Signature).
webhooks.post('/elevenlabs', wrap(async (req, res) => handle('elevenlabs', eleven.parseWebhook({ body: req.body, rawBody: req.rawBody, headers: req.headers }), res)));

// Razorpay payment-link paid -> mark the invoice paid, but only when this payment really settles that invoice:
// the amount covers the invoice total and, where we stored the link we made, it is that link. An invoice number
// alone is not proof (anyone can put it on a payment link of their own for one rupee).
webhooks.post('/razorpay', wrap(async (req, res) => {
  if (!razorpay.verifyWebhook(req.rawBody, req.header('x-razorpay-signature'))) return res.status(401).json({ ok: false, error: 'bad signature' });
  const ev = req.body?.event;
  const link = req.body?.payload?.payment_link?.entity;
  const pay = req.body?.payload?.payment?.entity;
  if (ev !== 'payment_link.paid' || !link?.reference_id) return res.json({ ok: true, ignored: ev || 'unknown' });
  try {
    // What a customer paid after a payment reminder: that bill stands in the firm's own books, so a person enters it there.
    if (isDueRef(link.reference_id)) {
      const paise = Number(link.amount_paid ?? pay?.amount), id = pay?.id || link.id;
      if (await db.insert('jobs', `due-paid:${link.id}`, { at: new Date().toISOString() })) await notifyTeam(`Payment received: ${Number.isFinite(paise) ? inr(paise / 100) : 'amount not stated'} for invoice ${dueInvoice(link.reference_id)}${link.customer?.name ? ` from ${link.customer.name}` : ''}. Razorpay payment ${id}. Please enter it in the books, so that this person is not reminded again.`);
      return res.json({ ok: true, paid: true, invoice: null });
    }
    const [inv] = await db.list('invoices', { where: { number: String(link.reference_id) }, limit: 1 });
    if (!inv) return res.json({ ok: true, paid: false, invoice: null });
    if (inv.status === 'paid') return res.json({ ok: true, paid: true, invoice: inv.number }); // a repeat of a payment already recorded
    const paise = Number(link.amount_paid ?? pay?.amount);
    const due = Math.round(Number(inv.total) * 100);
    const problem = inv.paymentLinkId && link.id !== inv.paymentLinkId ? 'it came through a payment link that is not the one sent with the invoice'
      : !(paise >= due) ? `the amount paid (${Number.isFinite(paise) ? inr(paise / 100) : 'not stated'}) is less than the invoice total (${inr(inv.total)})` : null;
    if (problem) {
      inc('payments_unmatched_total', { reason: inv.paymentLinkId && link.id !== inv.paymentLinkId ? 'link' : 'amount' });
      await notifyTeam(`A payment naming invoice ${inv.number} was NOT recorded: ${problem}. The invoice is still unpaid. Check the payment in Razorpay (${pay?.id || link.id || 'no payment id'}) and mark the invoice paid by hand if it is right.`, { clientId: inv.clientId, invoice: inv.number });
      return res.json({ ok: true, paid: false, invoice: inv.number, reason: 'payment does not match the invoice' });
    }
    const paid = await markPaid(inv.clientId, inv.month, { ref: pay?.id || link.id, method: 'razorpay', actor: 'razorpay' });
    return res.json({ ok: true, paid: !!paid, invoice: paid?.number || null });
  } catch (e) {
    // Not 200: Razorpay sends the event again, so a payment is not lost to a storage hiccup.
    log.error('webhook', 'razorpay processing failed', { error: e.message });
    return res.status(500).json({ ok: false, error: 'processing error' });
  }
}));

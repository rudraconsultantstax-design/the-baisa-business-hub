// Razorpay Payment Links — a "Pay now" URL on every finalized invoice, plus signature-verified
// webhooks that mark the invoice paid. Dry run unless both keys are set.
// Docs: https://razorpay.com/docs/api/payments/payment-links/
import { cfg, isDryRun } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { hmac, safeEqual } from '../util/ids.js';

export const isDry = () => isDryRun(cfg.razorpayKeyId && cfg.razorpayKeySecret);
const API = 'https://api.razorpay.com/v1/payment_links';
const auth = () => ({ Authorization: `Basic ${Buffer.from(`${cfg.razorpayKeyId}:${cfg.razorpayKeySecret}`).toString('base64')}` });
const shape = (r) => ({ id: r.id, shortUrl: r.short_url, status: r.status });

// A link that already exists for this invoice number. Used before a second attempt: the first request may
// have reached Razorpay even though its answer never reached us, and asking again would send the client a
// second payment request for the same invoice.
export async function findPaymentLink(referenceId) {
  if (isDry()) return null;
  const ref = String(referenceId).slice(0, 40);
  const r = await httpJson(`${API}?reference_id=${encodeURIComponent(ref)}`, { label: 'razorpay', headers: auth(), timeoutMs: 10000 });
  const live = (r.payment_links || []).find((l) => l.reference_id === ref && l.short_url && !['cancelled', 'expired'].includes(l.status));
  return live ? shape(live) : null;
}

// `again: true` on every attempt after the first, so an earlier link is reused instead of doubled.
// `tell: false`: Razorpay writes to nobody; whoever asked for the link sends it.
export async function createPaymentLink({ amountRupees, referenceId, description, customer, again = false, tell = true }) {
  if (isDry()) return { id: `dry-plink-${referenceId}`, shortUrl: null, dryRun: true };
  if (again) { const found = await findPaymentLink(referenceId); if (found) return found; }
  // Never repeated inside one attempt (retries: 0): creating a link also messages the client. A failed
  // attempt is picked up again by billing.retryPaymentLinks, which looks for an existing link first.
  const r = await httpJson(API, {
    method: 'POST', label: 'razorpay', headers: auth(), retries: 0, timeoutMs: 10000,
    body: {
      amount: Math.round(amountRupees * 100), currency: 'INR', accept_partial: false,
      reference_id: String(referenceId).slice(0, 40), description: String(description).slice(0, 2048),
      customer: { name: customer?.name, contact: customer?.phone, email: customer?.email },
      notify: { sms: tell && !!customer?.phone, email: tell && !!customer?.email }, reminder_enable: tell,
    },
  });
  return shape(r);
}

export const verifyWebhook = (rawBody, signature) => !!cfg.razorpayWebhookSecret && safeEqual(String(signature || ''), hmac(cfg.razorpayWebhookSecret, rawBody || ''));

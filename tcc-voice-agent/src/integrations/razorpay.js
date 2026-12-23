// Razorpay payment links for invoices (UPI / cards / netbanking) + webhook verification.
//   POST https://api.razorpay.com/v1/payment_links   (Basic key_id:key_secret)
//   Webhook: X-Razorpay-Signature = hex hmac-sha256(rawBody, RAZORPAY_WEBHOOK_SECRET)
import { cfg, isDryRun } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { hmac, safeEqual } from '../util/ids.js';

export const isDry = () => isDryRun(cfg.razorpayKeyId && cfg.razorpayKeySecret);

export async function createPaymentLink({ amountRupees, referenceId, description, customer }) {
  if (isDry()) return { id: `dry-plink-${referenceId}`, shortUrl: null, dryRun: true };
  const auth = Buffer.from(`${cfg.razorpayKeyId}:${cfg.razorpayKeySecret}`).toString('base64');
  const r = await httpJson('https://api.razorpay.com/v1/payment_links', {
    method: 'POST', label: 'razorpay', headers: { Authorization: `Basic ${auth}` },
    body: {
      amount: Math.round(amountRupees * 100), currency: 'INR', accept_partial: false,
      reference_id: String(referenceId).slice(0, 40), description: String(description).slice(0, 2048),
      customer: { name: customer?.name, contact: customer?.phone, email: customer?.email },
      notify: { sms: !!customer?.phone, email: !!customer?.email }, reminder_enable: true,
    },
  });
  return { id: r.id, shortUrl: r.short_url, status: r.status };
}

export const verifyWebhook = (rawBody, signature) => !!cfg.razorpayWebhookSecret && safeEqual(String(signature || ''), hmac(cfg.razorpayWebhookSecret, rawBody || ''));

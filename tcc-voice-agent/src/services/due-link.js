// A payment link for what a customer of the business owes: after a payment reminder on which they did not say that it is
// paid or wrong. Only for the reseller's own account, because the Razorpay keys are the reseller's. Razorpay writes to
// nobody by itself here: the link travels with "call.completed", and the message to the customer is sent from there.
import { createPaymentLink, isDry } from '../integrations/razorpay.js';
import { cfg } from '../config/env.js';
import { log } from '../util/log.js';

const PREFIX = 'DUE-';
export const isDueRef = (ref) => String(ref || '').startsWith(PREFIX);
export const dueInvoice = (ref) => String(ref || '').slice(PREFIX.length).replace(/-\d+$/, '');

// "1,00,000", "Rs 5000.50", "₹ 999/-": one amount in rupees, or nothing. "5000-6000" and "50 hazaar" are not an amount to bill.
export function rupees(v) {
  const m = /^\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(?:\/-|rs\.?|rupees)?\s*$/i.exec(String(v ?? ''));
  const n = m ? Number(m[1].replace(/,/g, '')) : NaN;
  return n >= 1 && n <= 1000000 ? n : null;
}

const OWES = ['confirmed', 'callback', 'completed'];
export async function dueLink({ client, agentKey, given, a, name, customer }) {
  const amount = rupees(given?.amount), invoice = String(given?.invoice_no || '').trim();
  if (!client.internal || agentKey !== 'payment_reminder' || !OWES.includes(a.outcome) || a.needsHuman || a.optOut || /^(?:false|no)$/i.test(String(a.fields?.identity_confirmed ?? '')) || !amount || !invoice || isDry()) return null;
  try {
    // The amount belongs to the reference: an invoice that was paid in part gets a link of its own for the rest.
    const link = await createPaymentLink({ amountRupees: amount, referenceId: `${PREFIX}${invoice.replace(/[^\w/-]+/g, '-').slice(0, 24)}-${Math.round(amount * 100)}`,
      description: `${cfg.seller.name}: invoice ${invoice}`, customer: { name, phone: customer }, again: true, tell: false });
    return link.shortUrl || null;
  } catch (e) { log.error('due-link', 'the payment link could not be made', { clientId: client.id, error: e.message }); return null; }
}

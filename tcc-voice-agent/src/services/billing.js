import { randomBytes } from 'node:crypto';
// Usage metering + GST-compliant tax invoices for every reseller client.
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { TIERS, GST_RATE, SAC_CODE, TRIAL_MINUTES, cogsPerMin, tierFor } from '../config/tiers.js';
import { ist } from './compliance.js';
import { getClient, listClients } from './clients.js';
import { rupeesInWords, fyOf, inr, inr2, esc } from '../util/money.js';
import * as razorpay from '../integrations/razorpay.js';
import { notifyTeam } from '../integrations/notify.js';
import { audit } from './audit.js';
import { hmac, safeEqual } from '../util/ids.js';

export const monthKey = (d = new Date()) => ist(d).month;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (m) => MONTH_RE.test(String(m || ''));

// One row per completed call. The (engine, callId) primary key makes webhook retries harmless.
export async function recordUsage({ engine = 'bolna', clientId, callId, seconds = 0, direction = 'outbound', agentKey = '', costEstimate = null, now = new Date() }) {
  if (!callId) return { skipped: true };
  const sec = Math.max(0, Math.round(Number(seconds) || 0));
  const row = { engine, clientId, callId, seconds: sec, minutes: +(sec / 60).toFixed(2), direction, agentKey, costEstimate, month: monthKey(now), day: ist(now).day, at: now.toISOString() };
  const inserted = await db.insert('usage', `${engine}:${callId}`, row);
  return inserted ? row : { duplicate: true, callId };
}

export async function aggregate(clientId, month = monthKey()) {
  const rows = await db.list('usage', { where: { clientId, month } });
  const seconds = rows.reduce((s, r) => s + (r.seconds || 0), 0);
  const byAgent = {}, byDirection = {};
  for (const r of rows) {
    byAgent[r.agentKey || 'unknown'] = (byAgent[r.agentKey || 'unknown'] || 0) + (r.seconds || 0);
    byDirection[r.direction || 'outbound'] = (byDirection[r.direction || 'outbound'] || 0) + 1;
  }
  return { clientId, month, calls: rows.length, seconds, minutes: +(seconds / 60).toFixed(2), byAgent, byDirection };
}

// Draft invoice for a month. Pure function of (client, usage) — nothing is stored.
export async function computeInvoice(clientOrId, month = monthKey()) {
  const client = typeof clientOrId === 'string' ? await getClient(clientOrId) : clientOrId;
  if (!client) return { error: `unknown client ${clientOrId}` };
  if (!isMonth(month)) return { error: 'month must be YYYY-MM' };
  const tier = tierFor(client.tier) || TIERS.reception;
  const usage = await aggregate(client.id, month);
  const trial = client.status === 'trial';
  const seller = cfg.seller;

  const minutes = usage.minutes;
  const included = trial ? (client.minuteCap ?? TRIAL_MINUTES) : tier.includedMinutes;
  const overageMin = Math.max(0, minutes - included);
  const overageRate = client.overageOverride ?? tier.overagePerMin;
  const baseFee = trial ? 0 : (client.monthlyOverride ?? tier.monthly);
  const overageFee = trial ? 0 : Math.round(overageMin * overageRate);
  const setupFee = client.setupBilledMonth === month ? tier.setup : 0;
  const subtotal = baseFee + overageFee + setupFee;

  // Place of supply decides the tax split: same state -> CGST + SGST, otherwise IGST. Integer paise, no float drift.
  const buyerState = client.stateCode || seller.stateCode;
  const intra = buyerState === seller.stateCode;
  const half = Math.round(subtotal * GST_RATE * 50) / 100; // 9%
  const cgst = intra ? half : 0, sgst = intra ? half : 0, igst = intra ? 0 : Math.round(subtotal * GST_RATE * 100) / 100;
  const gst = +(cgst + sgst + igst).toFixed(2);
  const exact = +(subtotal + gst).toFixed(2);
  const total = Math.round(exact);

  const cost = +(minutes * cogsPerMin()).toFixed(2);
  const revenueExGst = baseFee + overageFee; // recurring service revenue; setup is treated as pass-through
  const profit = +(revenueExGst - cost).toFixed(2);
  const marginPct = revenueExGst > 0 ? +((profit / revenueExGst) * 100).toFixed(1) : 0;

  const lines = [
    baseFee && { description: `AI Voice Agent — ${tier.name} plan (${month}), ${included} minutes included`, sac: SAC_CODE, qty: 1, rate: baseFee, amount: baseFee },
    overageFee && { description: `Additional usage — ${overageMin.toFixed(2)} min @ ₹${overageRate}/min`, sac: SAC_CODE, qty: +overageMin.toFixed(2), rate: overageRate, amount: overageFee },
    setupFee && { description: `One-time setup & onboarding — ${tier.name} plan`, sac: SAC_CODE, qty: 1, rate: setupFee, amount: setupFee },
  ].filter(Boolean);

  return {
    clientId: client.id, client: client.name, tier: tier.name, tierKey: tier.key, month, status: 'draft', trial,
    calls: usage.calls, minutes, includedMinutes: included, overageMinutes: +overageMin.toFixed(2), overageRate,
    usagePct: included > 0 ? +((minutes / included) * 100).toFixed(1) : 0,
    lineItems: { base: baseFee, overage: overageFee, setup: setupFee }, lines,
    subtotal, gstRate: GST_RATE, taxType: intra ? 'CGST+SGST' : 'IGST', cgst, sgst, igst, gst,
    roundOff: +(total - exact).toFixed(2), total, amountInWords: rupeesInWords(total), sac: SAC_CODE,
    placeOfSupply: buyerState,
    seller: { name: seller.name, gstin: seller.gstin, state: seller.state, stateCode: seller.stateCode, address: seller.address, email: seller.email, phone: seller.phone, pan: seller.pan, bank: seller.bank, upi: seller.upi },
    buyer: { name: client.name, gstin: client.gstin || null, stateCode: buyerState, address: client.address || null, contact: client.contact || null, phone: client.phone || null, email: client.email || null },
    economics: { cogsPerMin: cogsPerMin(), cost, profit, marginPct, lowMargin: revenueExGst > 0 && marginPct < 40 },
  };
}

const invId = (clientId, month) => `${clientId}:${month}`;
export const getInvoice = (clientId, month) => db.get('invoices', invId(clientId, month));
export const listInvoices = (clientId) => db.list('invoices', { where: clientId ? { clientId } : undefined, sort: 'month', dir: 'desc' });

// Freeze a month into an immutable, sequentially numbered tax invoice (GST rule 46). Idempotent.
export async function finalizeInvoice(clientId, month, { actor = 'admin', now = new Date() } = {}) {
  const existing = await getInvoice(clientId, month);
  if (existing) return { ...existing, alreadyFinalized: true };
  const draft = await computeInvoice(clientId, month);
  if (draft.error) return draft;
  if (draft.subtotal <= 0) return { ...draft, skipped: 'nothing to bill' };
  const fy = fyOf(month);
  const seq = await db.counter(`invoice:${fy}`);
  const inv = {
    ...draft, status: 'issued', number: `${cfg.seller.invoicePrefix}/${fy}/${String(seq).padStart(4, '0')}`,
    issuedAt: now.toISOString(), dueAt: new Date(now.getTime() + Number(process.env.INVOICE_DUE_DAYS || 7) * 86400000).toISOString(), at: now.toISOString(),
  };
  if (!(await db.insert('invoices', invId(clientId, month), inv))) return { ...(await getInvoice(clientId, month)), alreadyFinalized: true };
  try {
    const link = await razorpay.createPaymentLink({ amountRupees: inv.total, referenceId: inv.number, description: `${cfg.seller.name} — AI Voice Agent ${month} (${inv.number})`, customer: inv.buyer });
    if (link.shortUrl) { inv.paymentLink = link.shortUrl; inv.paymentLinkId = link.id; await db.patch('invoices', invId(clientId, month), { paymentLink: link.shortUrl, paymentLinkId: link.id }); }
  } catch (e) { console.error('[billing] payment link failed', e.message); }
  await audit(actor, 'invoice.finalize', invId(clientId, month), { number: inv.number, total: inv.total });
  return inv;
}

export async function markPaid(clientId, month, { ref = null, method = 'manual', actor = 'admin' } = {}) {
  const inv = await getInvoice(clientId, month);
  if (!inv) return null;
  if (inv.status === 'paid') return inv;
  const next = await db.patch('invoices', invId(clientId, month), { status: 'paid', paidAt: new Date().toISOString(), paymentRef: ref, paymentMethod: method });
  await audit(actor, 'invoice.paid', invId(clientId, month), { ref, method });
  return next;
}
export async function markPaidByNumber(number, meta) {
  const [inv] = await db.list('invoices', { where: { number }, limit: 1 });
  return inv ? markPaid(inv.clientId, inv.month, meta) : null;
}

export async function finalizeAll(month, opts) {
  const out = [];
  for (const c of await listClients()) {
    if (c.internal || c.status === 'churned') continue;
    out.push(await finalizeInvoice(c.id, month, opts));
  }
  return out;
}

export async function portfolio(month = monthKey()) {
  const clients = (await listClients()).filter((c) => !c.internal && c.status !== 'churned');
  const invoices = [];
  for (const c of clients) invoices.push((await getInvoice(c.id, month)) || (await computeInvoice(c, month)));
  const sum = (f) => invoices.reduce((s, i) => s + (f(i) || 0), 0);
  const mrr = sum((i) => i.lineItems?.base);
  return {
    month, clients: invoices.length, mrr, arr: mrr * 12, minutes: +sum((i) => i.minutes).toFixed(2), calls: sum((i) => i.calls),
    billed: sum((i) => i.total), monthlyProfit: +sum((i) => i.economics?.profit).toFixed(2),
    outstanding: sum((i) => (i.status === 'issued' ? i.total : 0)), invoices,
  };
}

// Tell the team (and, via events, the client) when a plan is nearly or fully consumed — once per threshold per month.
export async function checkUsageAlerts(client, month = monthKey()) {
  if (client.internal) return null;
  const inv = await computeInvoice(client, month);
  const pct = inv.usagePct || 0;
  const level = pct >= 100 ? 100 : pct >= 80 ? 80 : 0;
  if (!level) return null;
  if (!(await db.insert('alerts', `${client.id}:${month}:usage${level}`, { clientId: client.id, month, level, at: new Date().toISOString() }))) return null;
  await notifyTeam(`${client.name} has used ${pct}% of its ${inv.includedMinutes} included minutes for ${month}${level === 100 ? ' — overage billing now applies (upsell opportunity)' : ''}.`, { clientId: client.id });
  return { level, pct };
}

// Signed, expiring link so a client can open its invoice without an API key (emailed / WhatsApped).
// The signing secret is random, made once and kept in storage (or set INVOICE_LINK_SECRET), so a link says
// nothing about the admin key. A token is "<expiry>.<mac>"; the expiry is inside the MAC.
const LINK_DAYS = () => Math.max(1, Number(process.env.INVOICE_LINK_DAYS || 90));
export async function linkSigner() {
  let secret = process.env.INVOICE_LINK_SECRET;
  if (!secret) {
    let doc = await db.get('settings', 'invoice_link_secret');
    if (!doc) {
      await db.insert('settings', 'invoice_link_secret', { value: randomBytes(32).toString('hex'), at: new Date().toISOString() }); // first writer wins
      doc = await db.get('settings', 'invoice_link_secret');
    }
    secret = doc.value;
  }
  const mac = (clientId, month, exp) => hmac(secret, `invoice:${clientId}:${month}:${exp}`).slice(0, 32);
  const token = (clientId, month, now = Date.now()) => { const exp = Math.floor(now / 1000) + LINK_DAYS() * 86400; return `${exp.toString(36)}.${mac(clientId, month, exp)}`; };
  return {
    token,
    url: (clientId, month, now) => `/invoice/${clientId}/${month}?t=${token(clientId, month, now)}`,
    check(clientId, month, t, now = Date.now()) {
      const [e, m] = String(t || '').split('.');
      const exp = parseInt(e, 36);
      if (!m || !Number.isSafeInteger(exp) || exp * 1000 < now) return false;
      return safeEqual(m, mac(clientId, month, exp));
    },
  };
}
export const invoiceToken = async (clientId, month, now) => (await linkSigner()).token(clientId, month, now);
export const checkInvoiceToken = async (clientId, month, t, now) => (await linkSigner()).check(clientId, month, t, now);

export function renderInvoiceHtml(inv) {
  const s = inv.seller || {}, b = inv.buyer || {};
  const row = (l) => `<tr><td>${esc(l.description)}</td><td class="c">${esc(l.sac)}</td><td class="r">${esc(l.qty)}</td><td class="r">${inr2(l.rate)}</td><td class="r">${inr2(l.amount)}</td></tr>`;
  const tax = inv.taxType === 'IGST'
    ? `<tr><td>IGST @ 18%</td><td class="r">${inr2(inv.igst)}</td></tr>`
    : `<tr><td>CGST @ 9%</td><td class="r">${inr2(inv.cgst)}</td></tr><tr><td>SGST @ 9%</td><td class="r">${inr2(inv.sgst)}</td></tr>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(inv.number || 'Draft')} — ${esc(inv.client)}</title>
<style>
*{box-sizing:border-box}body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1c2430;margin:0;background:#eef1f5}
.sheet{max-width:820px;margin:24px auto;background:#fff;padding:40px;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.12)}
h1{font-size:22px;margin:0;letter-spacing:.04em}.muted{color:#5d6b7c}.row{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap}
.box{flex:1;min-width:240px}.tag{display:inline-block;padding:2px 10px;border-radius:99px;font-size:12px;font-weight:600;background:${inv.status === 'paid' ? '#dcf5e4;color:#16693a' : inv.status === 'issued' ? '#fff1d6;color:#8a5a00' : '#e6e9ee;color:#445'}}
table{width:100%;border-collapse:collapse;margin-top:20px}th{background:#f4f6f9;text-align:left;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#5d6b7c}
th,td{padding:10px 12px;border-bottom:1px solid #e3e8ee;vertical-align:top}.r{text-align:right;white-space:nowrap}.c{text-align:center}
.tot{margin-left:auto;width:320px;margin-top:8px}.tot td{border:0;padding:5px 12px}.tot .g td{border-top:2px solid #1c2430;font-weight:700;font-size:16px}
.foot{margin-top:28px;padding-top:16px;border-top:1px solid #e3e8ee;font-size:12.5px}.btn{display:inline-block;background:#0b5cad;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:600}
@media print{body{background:#fff}.sheet{box-shadow:none;margin:0;max-width:none}.noprint{display:none}}
</style></head><body><div class="sheet">
<div class="row"><div><h1>TAX INVOICE</h1><div class="muted">${inv.number ? esc(inv.number) : 'DRAFT — not yet issued'}</div></div>
<div style="text-align:right"><span class="tag">${esc(String(inv.status).toUpperCase())}</span><div class="muted">Billing period: ${esc(inv.month)}</div>${inv.issuedAt ? `<div class="muted">Issued: ${esc(inv.issuedAt.slice(0, 10))} · Due: ${esc((inv.dueAt || '').slice(0, 10))}</div>` : ''}</div></div>
<div class="row" style="margin-top:24px">
<div class="box"><div class="muted">From</div><strong>${esc(s.name)}</strong><br>${esc(s.address)}<br>${s.gstin ? `GSTIN: ${esc(s.gstin)}<br>` : ''}${s.pan ? `PAN: ${esc(s.pan)}<br>` : ''}State: ${esc(s.state)} (${esc(s.stateCode)})${s.email ? `<br>${esc(s.email)}` : ''}${s.phone ? ` · ${esc(s.phone)}` : ''}</div>
<div class="box"><div class="muted">Bill to</div><strong>${esc(b.name)}</strong><br>${b.address ? esc(b.address) + '<br>' : ''}${b.gstin ? `GSTIN: ${esc(b.gstin)}<br>` : 'GSTIN: Unregistered<br>'}Place of supply: ${esc(inv.placeOfSupply)}${b.contact ? `<br>Attn: ${esc(b.contact)}` : ''}</div></div>
<table><thead><tr><th>Description</th><th class="c">SAC</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead><tbody>${(inv.lines || []).map(row).join('')}</tbody></table>
<table class="tot"><tr><td>Taxable value</td><td class="r">${inr2(inv.subtotal)}</td></tr>${tax}${inv.roundOff ? `<tr><td>Round off</td><td class="r">${inr2(inv.roundOff)}</td></tr>` : ''}<tr class="g"><td>Total</td><td class="r">${inr(inv.total)}</td></tr></table>
<p><strong>Amount in words:</strong> ${esc(inv.amountInWords)}</p>
<p class="muted">Usage this period: ${esc(inv.calls)} calls · ${esc(inv.minutes)} minutes of ${esc(inv.includedMinutes)} included (${esc(inv.usagePct)}%).</p>
${inv.paymentLink && inv.status !== 'paid' ? `<p class="noprint"><a class="btn" href="${esc(inv.paymentLink)}">Pay ${inr(inv.total)} securely (UPI / card / netbanking)</a></p>` : ''}
<div class="foot">${s.bank ? `<strong>Bank transfer:</strong> ${esc(s.bank)}<br>` : ''}${s.upi ? `<strong>UPI:</strong> ${esc(s.upi)}<br>` : ''}This is a computer-generated invoice. Subject to ${esc(s.state)} jurisdiction.</div>
<p class="noprint" style="margin-top:20px"><a href="#" id="print">Print / save as PDF</a></p>
</div><script src="/assets/print.js"></script></body></html>`;
}

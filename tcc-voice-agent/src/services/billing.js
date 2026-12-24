import { randomBytes } from 'node:crypto';
// Usage metering + GST-compliant tax invoices for every reseller client.
import { db } from '../db/index.js';
import { cfg, invoiceNumberProblem, sellerGstinProblem, issuingProblem, billingConfigProblems, envNum, envStr } from '../config/env.js';
import { TIERS, GST_RATE, SAC_CODE, TRIAL_MINUTES, cogsPerMin, tierFor } from '../config/tiers.js';
import { ist, beforeTrial } from './compliance.js';
import { isDeepStrictEqual } from 'node:util';
import { getClient, listClients, BILLING_FACTS, savedGstinProblem } from './clients.js';
import { rupeesInWords, fyOf, nextMonth, monthLabel, dayLabel, stateName, stateLabel, inr, inr2, esc, gstinFault } from '../util/money.js';
import * as razorpay from '../integrations/razorpay.js';
import { notifyTeam } from '../integrations/notify.js';
import { audit } from './audit.js';
import { hmac, safeEqual } from '../util/ids.js';
import { log } from '../util/log.js';

export { invoiceNumberProblem, sellerGstinProblem, issuingProblem };
export const monthKey = (d = new Date()) => ist(d).month;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
// A month is the text "2026-07" and nothing else: a list or an object that only prints like one is not a month.
export const isMonth = (m) => typeof m === 'string' && MONTH_RE.test(m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Said once when the service starts (this module is loaded by the server and the CLI), so a prefix that
// cannot be filed, a missing seller GSTIN or a seller state that disagrees with the GSTIN is seen before the
// first invoice. Warnings only: none of them stops the service from starting.
if (process.env.NODE_ENV !== 'test') for (const p of billingConfigProblems()) console.warn(`⚠️  ${p}`);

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

// ---- who is billed for which month ---------------------------------------------------------------
// Decided from the month being billed, not from the client's status today. The client record carries
// createdAt, activatedAt (the first time it became a paying client) and churnedAt. Records written before
// those stamps existed are read like this: not on trial and no activatedAt = paying since it was created;
// churned with no churnedAt = it left when the record was last changed.
// One case needs more than the stamps. A client that is churned and has no activatedAt either paid from
// the start (an older record) or left during its trial; billing a trial that never converted is the worse
// mistake, so it counts as paying only if it was ever invoiced a plan fee (`paidBefore`). An explicit
// `activatedAt: null` on any record means it never became a paying client.
// A client can also be on trial again after it had been a paying one (it left and returns on a new trial, or is
// set back by hand). The record says when (trialAgainAt, and `trials` for the ones that have ended), so the
// months it paid for are still billed and only the months of the later trial are free. A record on trial that
// says neither is read as before those stamps existed: it never paid.
const monthOf = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? ist(new Date(t)).month : null; };

// The later trial a month belongs to, for a client that had been a paying one: { from } or undefined. A month
// counts as a trial month when the client was on that trial at the end of it; the month in which it becomes
// active again is billed in full, like the month of a first activation.
function trialAgain(client, month) {
  const all = [...(Array.isArray(client.trials) ? client.trials : []), ...(client.trialAgainAt ? [{ from: client.trialAgainAt }] : [])];
  return all.find((t) => { const from = monthOf(t?.from), to = monthOf(t?.to); return from && month >= from && (!to || month < to); });
}

export function billingStatus(client, month, { paidBefore = false } = {}) {
  const created = monthOf(client.createdAt);
  const churned = client.status === 'churned' ? (monthOf(client.churnedAt) || monthOf(client.updatedAt) || created) : null;
  const neverPaid = client.activatedAt === null || (client.status === 'trial' && !(client.activatedAt && client.trialAgainAt)) || (client.status === 'churned' && !client.activatedAt && !paidBefore);
  const activated = neverPaid ? null : (monthOf(client.activatedAt) || created);
  if (created && month < created) return { billable: false, trial: false, reason: `${client.name} was not a client yet in ${monthLabel(month)}.` };
  if (churned && month > churned) return { billable: false, trial: false, reason: `${client.name} left in ${monthLabel(churned)}, so nothing is billed for ${monthLabel(month)}.` };
  // A client that left and came back: the month it left and the month it returned are billed, the months in
  // between are not. The record keeps every such absence, because churnedAt is cleared on return.
  for (const a of Array.isArray(client.absences) ? client.absences : []) {
    const left = monthOf(a?.from), back = monthOf(a?.to);
    if (left && back && month > left && month < back) return { billable: false, trial: false, reason: `${client.name} was not a client in ${monthLabel(month)}: it left in ${monthLabel(left)} and came back in ${monthLabel(back)}.` };
  }
  // The plan fee is waived only for months spent entirely on trial; the month a client becomes active is
  // billed in full. An account that never paid is never charged a plan fee.
  return { billable: true, trial: neverPaid || (!!activated && month < activated) || !!trialAgain(client, month), reason: null };
}
const everInvoicedAPlanFee = async (client) => (await listInvoices(client.id)).some((i) => i.lineItems?.base > 0);

// A trial is one allowance for the whole trial, not a fresh one each month: minutes used from the first
// call up to the end of `month`. A client on trial again after it had paid starts that trial with its own
// allowance: `since` is when that trial began, and what it used before is left out. This is the count the
// calling limit uses (compliance.js, trialMinutesUsed with trialSince): the two must say the same, or the
// screens would show room for calls that are refused, or none where calls go through.
async function trialMinutesThrough(clientId, month, since = null) {
  const rows = await db.list('usage', { where: { clientId } });
  return +(rows.reduce((s, r) => s + (String(r.month) <= month && !beforeTrial(r, since) ? r.seconds || 0 : 0), 0) / 60).toFixed(2);
}

// Older client records hold custom prices as text ("5000") or as junk (true, [7000]). Anything that is
// plainly a number is used; anything else falls back to the plan's price, and the draft says so.
function plainNumber(v) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function customOr(client, key, fallback, what, warnings) {
  if (client[key] == null || client[key] === '') return fallback;
  const n = plainNumber(client[key]);
  if (n == null) warnings.push(`The ${what} saved for ${client.name} is not a number, so the standard figure for the plan is used. Correct it on the client's record.`);
  return n ?? fallback;
}

// Place of supply decides the tax: the state in the client's GSTIN, else the state on its record, else
// the seller's own state, marked as assumed so the operator can correct the record before issuing.
function supplyPlace(client, seller) {
  const gstin = String(client.gstin || '').trim();
  const fromGstin = /^\d{2}/.test(gstin) ? gstin.slice(0, 2) : '';
  const own = /^\d{2}$/.test(String(client.stateCode ?? '')) ? String(client.stateCode) : '';
  const code = fromGstin || own || seller.stateCode;
  return { code, name: stateName(code), assumed: !fromGstin && !own };
}

// A month is invoiced with the plan, the special prices and the place of supply that were in force at the end
// of that month, not with today's: the client record keeps what they were until each change (billingHistory,
// written by services/clients.js). A record with no history is read as it stands. A GSTIN or state that was
// simply missing then is not a fact about that month: adding one completes the record, so the one on file
// now is used (the draft tells the operator to add it before issuing). Nor is a GSTIN that fails its own check:
// it was a mistake, and replacing or clearing it is a correction, so the one on file now is used for it too.
const COMPLETED = ['gstin', 'stateCode'];
function asBilledIn(client, month) {
  const was = (Array.isArray(client.billingHistory) ? client.billingHistory : [])
    .filter((h) => (monthOf(h?.until) || '') > month).sort((x, y) => String(x.until).localeCompare(String(y.until)))[0];
  if (!was) return { terms: client, until: null };
  const current = (k) => (was[k] == null && COMPLETED.includes(k)) || (k === 'gstin' && gstinFault(was[k]));
  return { terms: { ...client, ...Object.fromEntries(BILLING_FACTS.map((k) => [k, current(k) ? client[k] ?? null : was[k] ?? null])) }, until: was.until };
}

// The setup fee is charged exactly once: on the first invoice issued for the month named on the client record
// or for any later month. Until an invoice carries it, every draft from that month on shows it, with a note
// saying when it is charged, so a month that never gets an invoice (before the client started, a trial month
// with nothing else to bill) cannot hold the fee back for ever. Which invoice is first is settled when one is
// issued (holdsSetupFee); once it is, the client is stamped with that invoice number (setupInvoicedIn) and the
// fee never appears again, whatever is later done to the month on the record.
const setupClaim = (clientId) => `setup:${clientId}`;
async function setupFeeFor(client, month, tier, warnings) {
  const want = client.setupBilledMonth;
  if (!want || client.setupInvoicedIn || !(tier.setup > 0)) return { fee: 0 };
  if (!isMonth(want)) { warnings.push(`The setup-fee month saved for ${client.name} ("${String(want).slice(0, 30)}") is not a month such as 2026-07, so the setup fee is not being billed. Correct it on the client's record.`); return { fee: 0 }; }
  const issued = await listInvoices(client.id);
  if (issued.some((i) => i.lineItems?.setup > 0)) return { fee: 0 }; // invoiced before the stamp existed
  const amount = inr(tier.setup), from = monthLabel(want);
  if (month < want) return { fee: 0, note: `The one-time setup fee of ${amount} is not on this invoice. It is charged once, on the first invoice issued for ${from} or a later month.` };
  // Another month's invoice is part-way through being issued and already carries the fee.
  const held = await db.get('invoice_claims', setupClaim(client.id));
  const other = held && held.month !== month ? await db.get('invoices', invId(client.id, held.month)) : null;
  if (other && !other.number) return { fee: 0, note: `The one-time setup fee of ${amount} is on the ${monthLabel(held.month)} invoice, which is being issued, so it is not on this one.` };
  if (month !== want) warnings.push(issued.some((i) => i.month === want)
    ? `The setup fee was meant for ${from}, but that invoice had already been issued, so it is charged on this one.`
    : `The setup fee was meant for ${from}, but no invoice was issued for that month, so it is on this one. It is charged once, on whichever invoice is issued first.`);
  return { fee: tier.setup, note: `This invoice includes the one-time setup fee of ${amount}. It is charged once, on the first invoice issued for ${from} or a later month: if another month's invoice is issued first, the fee goes on that one and comes off this draft.` };
}

// Draft invoice for a month. Nothing is stored. Money is added up in whole paise, so every line is
// quantity x rate to the paisa and the totals are the sum of the lines.
export async function computeInvoice(clientOrId, month = monthKey(), { noSetup = false } = {}) {
  const record = typeof clientOrId === 'string' ? await getClient(clientOrId) : clientOrId;
  if (!record) return { error: `No client with the id "${clientOrId}" was found.` };
  if (!isMonth(month)) return { error: 'The month must look like 2026-07.' };
  // `client` is the record with the plan, prices, GSTIN and state of the month being billed; who the client is
  // and whether it is billable at all come from the record as it stands.
  const { terms: client, until: termsUntil } = asBilledIn(record, month);
  const tier = tierFor(client.tier) || TIERS.reception;
  const usage = await aggregate(client.id, month);
  // Your own account is never invoiced, so its draft says so instead of showing an amount nobody will be asked for.
  const life = client.internal ? { billable: false, trial: false, reason: OWN_ACCOUNT }
    : billingStatus(client, month, { paidBefore: client.status === 'churned' && !client.activatedAt && (await everInvoicedAPlanFee(client)) });
  const billable = life.billable, trial = billable && life.trial;
  const seller = cfg.seller;
  const warnings = [];

  // Usage. On trial the figures describe the trial allowance (used so far, of the trial's minutes).
  const monthMinutes = usage.minutes;
  const minutes = trial ? await trialMinutesThrough(client.id, month, (client.activatedAt && trialAgain(client, month)?.from) || null) : monthMinutes;
  const included = !billable ? 0 : trial ? customOr(client, 'minuteCap', TRIAL_MINUTES, 'trial minutes limit', warnings) : tier.includedMinutes;
  const overageMin = billable ? +Math.max(0, minutes - included).toFixed(2) : 0;
  const overageRate = customOr(client, 'overageOverride', tier.overagePerMin, 'custom extra-minute rate', warnings);
  const charged = billable && !trial;

  const baseFee = charged ? customOr(client, 'monthlyOverride', tier.monthly, 'custom monthly fee', warnings) : 0;
  const { fee: setupFee, note: setupNote } = billable && !noSetup ? await setupFeeFor(client, month, tier, warnings) : { fee: 0 };
  const paise = (rupees) => Math.round(rupees * 100);
  const overageFee = charged && overageMin > 0 ? paise(overageMin * overageRate) / 100 : 0;
  const lines = [
    baseFee && { description: `AI Voice Agent — ${tier.name} plan (${month}), ${included} minutes included`, sac: SAC_CODE, qty: 1, rate: baseFee, amount: paise(baseFee) / 100 },
    overageFee && { description: `Additional usage — ${overageMin.toFixed(2)} min @ ₹${overageRate}/min`, sac: SAC_CODE, qty: overageMin, rate: overageRate, amount: overageFee },
    setupFee && { description: `One-time setup & onboarding — ${tier.name} plan`, sac: SAC_CODE, qty: 1, rate: setupFee, amount: paise(setupFee) / 100 },
  ].filter(Boolean);
  const subPaise = lines.reduce((s, l) => s + paise(l.amount), 0);
  const subtotal = subPaise / 100;

  // Until the seller's own GSTIN is set and valid nothing can be issued; whoever checks the draft is told why.
  if (subPaise > 0 && sellerGstinProblem()) warnings.push(sellerGstinProblem());
  // The same goes for one client whose own GSTIN, saved before it was checked, cannot be right (see gstinHold).
  const hold = billable && gstinHold({ client: client.name, buyer: client });
  if (hold) warnings.push(hold);

  // Same state -> CGST + SGST, otherwise IGST.
  const place = supplyPlace(client, seller);
  if (place.assumed && billable) warnings.push(`No state is saved for ${client.name}, so this invoice assumes ${stateLabel(place.code, place.name)}, the same state as yours, and charges CGST and SGST. If the client is in another state, add its state or GSTIN to the client's record before issuing.`);
  const intra = place.code === seller.stateCode;
  const pct = Math.round(GST_RATE * 100);
  const halfPaise = intra ? Math.round((subPaise * pct) / 200) : 0, igstPaise = intra ? 0 : Math.round((subPaise * pct) / 100);
  const gstPaise = 2 * halfPaise + igstPaise;
  const exact = (subPaise + gstPaise) / 100;
  const total = Math.round(exact);

  const cost = +(monthMinutes * cogsPerMin()).toFixed(2);
  const revenueExGst = +(baseFee + overageFee).toFixed(2); // recurring service revenue; setup is treated as pass-through
  const profit = +(revenueExGst - cost).toFixed(2);
  const marginPct = revenueExGst > 0 ? +((profit / revenueExGst) * 100).toFixed(1) : 0;

  return {
    clientId: client.id, client: client.name, tier: tier.name, tierKey: tier.key, month, status: 'draft', trial,
    billable, ...(billable ? {} : { notBillable: life.reason }), internal: !!client.internal,
    calls: usage.calls, minutes, monthMinutes, usagePeriod: trial ? 'trial' : 'month', includedMinutes: included, overageMinutes: overageMin, overageRate,
    usagePct: included > 0 ? +((minutes / included) * 100).toFixed(1) : 0,
    lineItems: { base: baseFee, overage: overageFee, setup: setupFee }, lines,
    subtotal, gstRate: GST_RATE, taxType: intra ? 'CGST+SGST' : 'IGST', cgst: halfPaise / 100, sgst: halfPaise / 100, igst: igstPaise / 100, gst: gstPaise / 100,
    roundOff: +(total - exact).toFixed(2), total, amountInWords: rupeesInWords(total), sac: SAC_CODE,
    placeOfSupply: place.code, placeOfSupplyName: place.name, placeOfSupplyAssumed: place.assumed, warnings,
    // For whoever checks the draft: when the setup fee is charged, and (when the plan, a price or the state was
    // changed after this month) until when the terms billed here were in force.
    ...(setupNote ? { setupNote } : {}), ...(termsUntil ? { termsUntil } : {}),
    seller: { name: seller.name, gstin: seller.gstin, state: seller.state, stateCode: seller.stateCode, address: seller.address, email: seller.email, phone: seller.phone, pan: seller.pan, bank: seller.bank, upi: seller.upi },
    buyer: { name: client.name, gstin: client.gstin || null, stateCode: place.code, state: place.name, address: client.address || null, contact: client.contact || null, phone: client.phone || null, email: client.email || null },
    economics: { cogsPerMin: cogsPerMin(), cost, profit, marginPct, lowMargin: revenueExGst > 0 && marginPct < 40 },
  };
}

const OWN_ACCOUNT = 'This is your own account, so nothing is invoiced for it.';
// A tax invoice must not carry a buyer's GSTIN that is known to be wrong: the buyer could not claim the tax on it
// and it would not match in the GST return. Such a GSTIN on an older record stops nothing else, but no invoice
// is issued for that client until it is corrected or cleared. The sentence, for a draft or a claimed invoice; null when fine.
const gstinHold = (inv) => savedGstinProblem(inv.client, inv.buyer?.gstin);

const invId = (clientId, month) => `${clientId}:${month}`;
// An invoice exists once it has its number. A (client, month) row that is claimed but not yet numbered is
// work in progress and is never shown as an invoice.
const numbered = (inv) => (inv?.number ? inv : null);
export const getInvoice = async (clientId, month) => numbered(await db.get('invoices', invId(clientId, month)));
export const listInvoices = async (clientId) => (await db.list('invoices', { where: clientId ? { clientId } : undefined, sort: 'month', dir: 'desc' })).filter((i) => i.number);

// What a client may see of an invoice or a draft. The reseller's cost and margin, the notes written for whoever
// checks a draft, and the payment provider's own ids and error text stay with the reseller. Every answer to a
// client key goes through here (the portal's invoice list, its current draft, its statistics).
const RESELLER_ONLY = ['economics', 'warnings', 'setupNote', 'termsUntil', 'internal', 'paymentLinkError', 'paymentLinkTriedAt', 'paymentLinkId', 'claim', 'claimedAt', 'uid'];
export const invoiceForClient = (inv) => (inv ? Object.fromEntries(Object.entries(inv).filter(([k]) => !RESELLER_ONLY.includes(k))) : inv);

// ---- payment links --------------------------------------------------------------------------------
const LINK_RETRY_GAP_MS = 10 * 60000; // retryPaymentLinks may be called on every page view; one attempt per invoice per 10 minutes
const triedRecently = (inv, now) => inv.paymentLinkTriedAt && now.getTime() - Date.parse(inv.paymentLinkTriedAt) < LINK_RETRY_GAP_MS;

const linking = new Set(); // invoices with a request to the payment provider in flight in this process
async function attachPaymentLink(inv, now, again) {
  const id = invId(inv.clientId, inv.month);
  if (linking.has(id)) return null;
  linking.add(id);
  try {
    const link = await razorpay.createPaymentLink({ amountRupees: inv.total, referenceId: inv.number, description: `${cfg.seller.name} — AI Voice Agent ${inv.month} (${inv.number})`, customer: inv.buyer, again });
    if (!link.shortUrl) return null; // payments are not connected: nothing to keep
    return await db.patch('invoices', id, { paymentLink: link.shortUrl, paymentLinkId: link.id, paymentLinkError: null, paymentLinkTriedAt: now.toISOString() });
  } catch (e) {
    log.error('billing', 'payment link failed', { invoice: inv.number, error: e.message });
    await db.patch('invoices', id, { paymentLinkError: String(e.message).slice(0, 300), paymentLinkTriedAt: now.toISOString() });
    // Told once per invoice, not on every hourly attempt.
    if (await db.insert('alerts', `${id}:paylink`, { clientId: inv.clientId, month: inv.month, at: now.toISOString() })) {
      await notifyTeam(`The online payment link for invoice ${inv.number} (${inv.client}) could not be created. The invoice itself is issued and correct. The link will be tried again automatically within the hour; until then the client can pay by bank transfer or UPI.`, { clientId: inv.clientId, invoice: inv.number });
    }
    return null;
  } finally { linking.delete(id); }
}

// Create the Pay link for every unpaid invoice that has none: issued while payments were not connected yet,
// or when Razorpay could not be reached. Safe to call every hour and whenever invoices are listed: calls
// that overlap share one run, and an invoice is tried at most once in ten minutes.
let linkRun = null;
export function retryPaymentLinks(now = new Date(), opts) {
  linkRun ||= retryLinks(now, opts).finally(() => { linkRun = null; });
  return linkRun;
}
async function retryLinks(now, { limit = 25 } = {}) {
  const out = { tried: 0, created: 0, failed: 0 };
  if (razorpay.isDry()) return out;
  const waiting = (await db.list('invoices', { where: { status: 'issued' } })).filter((i) => i.number && !i.paymentLink && !triedRecently(i, now));
  // Never tried first, then the ones tried longest ago, so one invoice that keeps failing cannot hold up the rest.
  waiting.sort((a, b) => String(a.paymentLinkTriedAt || '').localeCompare(String(b.paymentLinkTriedAt || '')));
  for (const inv of waiting.slice(0, limit)) {
    out.tried++;
    if ((await attachPaymentLink(inv, now, true))?.paymentLink) out.created++; else out.failed++;
  }
  return out;
}

// ---- issuing ----------------------------------------------------------------------------------------
const CLAIM_WAIT_MS = 3000;   // how long a second run waits for the first one to finish numbering
const CLAIM_STALE_MS = 60000; // after this an unnumbered claim is taken to be a run that died
const isOld = (iso) => !(Date.now() - Date.parse(iso || '') <= CLAIM_STALE_MS); // no time on it counts as old
const claimIsStale = (inv) => isOld(inv.claimedAt);
const dueDays = () => { const d = envNum('INVOICE_DUE_DAYS', 7); return Number.isFinite(d) && d >= 0 ? d : 7; };
const token = () => randomBytes(8).toString('hex');

// Three kinds of marker in `invoice_claims`, each won by exactly one run (insert-if-absent):
//   <client>:<month>:<claim>   the run that takes over a claim whose run died
//   <client>:<month>:number    the number and dates the invoice is issued with. Written before the invoice is
//                              saved: a run that stops in between is completed under the same number, and a run
//                              that was overtaken cannot save a second number over the first
//   setup:<client>             the month whose invoice carries the one-time setup fee
// A marker left behind by a run that died never blocks an invoice for good: once it is old it is replaced.
async function takeOver(id, inv) {
  const key = `${id}:${inv.claim}`, mark = { at: new Date().toISOString() };
  if (await db.insert('invoice_claims', key, mark)) return true;
  const left = await db.get('invoice_claims', key); // the run that was taking over died too, before it replaced the claim
  if (left && !isOld(left.at)) return false;
  await db.del('invoice_claims', key);
  return db.insert('invoice_claims', key, mark);
}

// Is this the invoice that carries the setup fee? Settled once per client, so two months issued at the same
// moment cannot both charge it. The marker is only ever taken by a run that already holds its month's claim.
async function holdsSetupFee(inv) {
  const key = setupClaim(inv.clientId), mark = { month: inv.month, at: new Date().toISOString() };
  if ((await getClient(inv.clientId))?.setupInvoicedIn || (await listInvoices(inv.clientId)).some((i) => i.lineItems?.setup > 0)) return false;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await db.insert('invoice_claims', key, mark)) return true;
    const held = await db.get('invoice_claims', key);
    if (!held) continue;
    if (held.month === inv.month) return true;
    const other = await db.get('invoices', invId(inv.clientId, held.month));
    if (other && (!other.number || other.lineItems?.setup > 0)) return false; // that invoice carries it, or is about to
    await db.del('invoice_claims', key); // left by an invoice that no longer exists, or that went out without the fee
  }
  return false;
}
const releaseSetupFee = async (inv) => { if ((await db.get('invoice_claims', setupClaim(inv.clientId)))?.month === inv.month) await db.del('invoice_claims', setupClaim(inv.clientId)); };

// The next number of the series. The counter alone is not trusted: if it was lost or put back from an older
// backup (with file storage, a missing counters.json starts again at 1) it would hand out a number that an
// invoice already carries. Such a number is passed over, and the team is told. Same check on both stores.
async function nextNumber(fy, inv) {
  const take = async () => `${cfg.seller.invoicePrefix}/${fy}/${String(await db.counter(`invoice:${fy}`)).padStart(4, '0')}`;
  let number = await take();
  try {
    if (!(await db.count('invoices', { number }))) return number;
    const used = new Set((await db.list('invoices', { sort: 'number', dir: 'asc' })).map((i) => i.number).filter(Boolean));
    const first = number;
    let passed = 0;
    while (used.has(number)) { passed++; number = await take(); }
    await notifyTeam(`Invoice numbering had fallen behind: ${first}${passed > 1 ? ` and the ${passed - 1} after it are` : ' is'} already on ${passed > 1 ? 'earlier invoices' : 'an earlier invoice'}, so the new invoice for ${inv.client} was numbered ${number} instead. No number was issued twice. This happens when the stored invoice counter is lost or put back from an older backup (with file storage, the counters.json file): check that your backups include it.`, { clientId: inv.clientId, invoice: number });
    return number;
  } catch (e) { throw Object.assign(e, { numberTaken: number }); }
}

// Freeze a month into an immutable, sequentially numbered tax invoice (GST rule 46). Idempotent.
// Order matters: the (client, month) row is claimed first, and only the run that holds the claim takes the
// next number, so two overlapping runs give one invoice and leave no gap in the series. An invoice that has
// its number is never written over and never gets another number.
export async function finalizeInvoice(clientId, month, { actor = 'admin', now = new Date() } = {}) {
  const id = invId(clientId, month);
  const refused = (client, error, more = {}) => ({ clientId, client, month, error, ...more });
  // Nothing is issued while the invoice number could not be filed or the seller's GSTIN is missing or wrong.
  const blocked = (client) => {
    const prefix = invoiceNumberProblem(), gstin = prefix ? null : sellerGstinProblem();
    return prefix ? refused(client, prefix) : gstin ? refused(client, gstin, { waiting: 'seller_gstin' }) : null;
  };
  // Nor for one client while the GSTIN saved for it cannot be right: the same kind of wait, for that client alone.
  const gstinWait = (inv) => { const why = gstinHold(inv); return why ? refused(inv.client, why, { waiting: 'client_gstin' }) : null; };
  // A number that was taken from the series and will not be on an invoice is written down for good, with the reason:
  // a team alert alone is gone after a restart, and a gap in the series is what an audit asks about years later.
  const unused = (number, client, why) => audit(actor, 'invoice.number_unused', number, { clientId, client, month, why });
  // Already issued: nothing about it changes. A missing Pay link gets another try.
  const kept = async (inv) => {
    if (inv.lineItems?.setup > 0) await stampSetup(inv);
    if (inv.status === 'issued' && !inv.paymentLink && !razorpay.isDry() && !triedRecently(inv, now)) inv = (await attachPaymentLink(inv, now, true)) || (await db.get('invoices', id)) || inv;
    return { ...inv, alreadyFinalized: true };
  };
  // Another run is issuing it: wait a moment for its number, then say so.
  const afterOther = async (inv) => {
    const until = Date.now() + CLAIM_WAIT_MS;
    while (!inv.number && Date.now() < until) { await sleep(40); inv = (await db.get('invoices', id)) || inv; }
    return inv.number ? kept(inv) : refused(inv.client, `The ${monthLabel(month)} invoice for ${inv.client} is being issued by another run right now. Check again in a minute.`, { pending: true });
  };

  let inv = await db.get('invoices', id);
  let mine = false;
  if (!inv) {
    const draft = await computeInvoice(clientId, month);
    if (draft.error) return draft;
    if (draft.internal) return { ...draft, skipped: 'internal account' }; // your own account never gets a tax invoice
    if (!draft.billable || draft.subtotal <= 0) return { ...draft, skipped: 'nothing to bill' };
    const stop = blocked(draft.client) || gstinWait(draft);
    if (stop) return stop; // nothing claimed, no number taken
    const { setupNote: _n, ...frozen } = draft;
    const claim = { ...frozen, status: 'issuing', claim: token(), uid: token(), claimedAt: new Date().toISOString(), at: now.toISOString() };
    mine = await db.insert('invoices', id, claim);
    inv = mine ? claim : (await db.get('invoices', id)) || claim;
  }
  if (inv.number) return kept(inv);
  const stop = blocked(inv.client);
  if (stop) return stop;
  if (!mine) {
    // Another run holds the claim. If that run died between the claim and the number, exactly one later run
    // takes the claim over and completes the same invoice. Otherwise wait a moment for it to finish.
    if (!claimIsStale(inv) || !(await takeOver(id, inv))) return afterOther(inv);
    inv = (await db.patch('invoices', id, { claim: token(), claimedAt: new Date().toISOString() })) || inv;
    // Issued in the instant between the takeover and this write: the claim just put on it comes off again.
    if (inv.number) return kept((await db.patch('invoices', id, { claim: undefined, claimedAt: undefined })) || inv);
  }

  // This run holds the claim. From here on it goes by what is stored, not by what it remembers: a run that
  // stood still for a minute has been taken over, and must not issue the invoice again under another number.
  const held = async () => { const cur = await db.get('invoices', id); return cur && !cur.number && cur.claim === inv.claim ? cur : null; };
  const overtaken = async () => afterOther((await db.get('invoices', id)) || inv);
  let cur = await held();
  if (!cur) return overtaken();

  // A claim left by an earlier run froze the buyer as the record was then. If that GSTIN cannot be right, the
  // record is read again (it may have been corrected since); if it still cannot, nothing is issued. The claim is
  // given back: removed, or kept for its number when a run that died had already reserved one for this invoice.
  if (gstinHold(cur)) {
    const draft = await computeInvoice(clientId, month);
    if (draft.error) return draft;
    if (!(await held())) return overtaken();
    const wait = gstinWait(draft);
    if (wait || !draft.billable || draft.subtotal <= 0) {
      if (await db.get('invoice_claims', `${id}:number`)) await db.patch('invoices', id, { claimedAt: null });
      else { if (cur.lineItems?.setup > 0) await releaseSetupFee(cur); await db.del('invoices', id); }
      return wait || { ...draft, skipped: 'nothing to bill' };
    }
    const { setupNote: _n, ...frozen } = draft;
    cur = await db.put('invoices', id, { ...frozen, status: 'issuing', claim: cur.claim, uid: cur.uid, claimedAt: cur.claimedAt, at: cur.at });
  }

  // The setup fee goes on one invoice only. If another month's invoice has it, this one is issued without it.
  if (cur.lineItems?.setup > 0 && !(await holdsSetupFee(cur))) {
    const draft = await computeInvoice(clientId, month, { noSetup: true });
    if (draft.error) return draft;
    if (!(await held())) return overtaken();
    if (!draft.billable || draft.subtotal <= 0) { await db.del('invoices', id); return { ...draft, skipped: 'nothing to bill' }; }
    cur = await db.put('invoices', id, { ...draft, status: 'issuing', claim: cur.claim, uid: cur.uid, claimedAt: cur.claimedAt, at: cur.at });
  }

  // The number and the dates. If a run that died had already reserved them for this invoice, they are used.
  const numberKey = `${id}:number`;
  let stamp = await db.get('invoice_claims', numberKey);
  if (stamp && stamp.uid !== cur.uid) { // from an earlier row for this month that is gone: its number goes unused
    await db.del('invoice_claims', numberKey);
    if (stamp.number) await unused(stamp.number, cur.client, 'It was reserved for an earlier attempt at this invoice. That attempt was withdrawn before the invoice was saved, so the number was never on an invoice.');
    stamp = null;
  }
  if (!stamp) {
    // The invoice date is the India-time calendar date, and the series (financial year) follows that date,
    // not the month being billed: March usage invoiced on 1 April belongs to the new year's series.
    const day = ist(now).day, due = new Date(now.getTime() + dueDays() * 86400000);
    let number;
    try { number = await nextNumber(fyOf(day.slice(0, 7)), cur); } catch (e) {
      // This run gives its claim back, so the next attempt (the hourly run, or a person pressing the button
      // again) starts at once instead of being told for a minute that another run is at work.
      try { if (await held()) { if (cur.lineItems?.setup > 0) await releaseSetupFee(cur); await db.del('invoices', id); } } catch { /* the claim goes stale by itself */ }
      if (e.numberTaken) {
        await unused(e.numberTaken, cur.client, 'It was taken from the series, but the check that no earlier invoice already carries it could not be finished, so it was not put on an invoice. The invoice gets the next number when it is issued again.');
        await notifyTeam(`Invoice number ${e.numberTaken} was taken for ${cur.client} (${monthLabel(month)}) but could not be used, so it stays unused. Issue that client's invoice again; it will get the next number.`, { clientId, invoice: e.numberTaken }).catch(() => {});
      }
      throw e;
    }
    stamp = { uid: cur.uid, number, invoiceDate: day, dueDate: ist(due).day, issuedAt: now.toISOString(), dueAt: due.toISOString(), at: new Date().toISOString() };
    if (!(await db.insert('invoice_claims', numberKey, stamp))) {
      // Another run numbered this invoice in the same instant. Its number stands.
      const other = (await db.get('invoice_claims', numberKey))?.number;
      await unused(number, cur.client, `Another run numbered the same invoice at the same moment. The invoice was issued once, under ${other || 'the other number'}, so this number was never on an invoice.`);
      await notifyTeam(`Invoice number ${number} was taken for ${cur.client} (${monthLabel(month)}) at the moment another run numbered the same invoice, so ${number} stays unused. The invoice is issued once, under the other number.`, { clientId, invoice: number });
      return overtaken();
    }
  }
  const { uid: _u, at: _a, ...numbered } = stamp;
  const fields = { status: 'issued', ...numbered, at: stamp.issuedAt };
  let issued;
  for (let attempt = 1; ; attempt++) {
    try {
      if (!(await held())) return overtaken(); // issued or taken over meanwhile: an issued invoice is never written over
      const { claim: _c, claimedAt: _t, uid: _i, ...frozen } = cur;
      issued = (await db.patch('invoices', id, { ...fields, claim: undefined, claimedAt: undefined, uid: undefined })) || (await db.put('invoices', id, { ...frozen, ...fields }));
      break;
    } catch (e) {
      if (attempt < 3) { await sleep(150 * attempt); continue; }
      // The number is kept for this invoice (it is on the marker), so the series gets no hole. The claim is
      // marked as given up, so the next attempt completes it at once.
      try { await db.patch('invoices', id, { claimedAt: null }); } catch { /* it goes stale by itself */ }
      await notifyTeam(`Invoice ${stamp.number} for ${cur.client} (${monthLabel(month)}) was numbered but could not be saved. Nothing was sent to the client. Issue that client's invoice again: it will be completed under the same number, ${stamp.number}.`, { clientId, invoice: stamp.number }).catch(() => {});
      throw e;
    }
  }
  if (issued.lineItems?.setup > 0) await stampSetup(issued);
  const linked = razorpay.isDry() ? null : await attachPaymentLink(issued, now, false);
  await audit(actor, 'invoice.finalize', id, { number: issued.number, total: issued.total });
  return linked || issued;
}

const stampSetup = async (inv) => {
  const c = await getClient(inv.clientId);
  if (c && !c.setupInvoicedIn) await db.patch('clients', c.id, { setupInvoicedIn: inv.number, setupInvoicedMonth: inv.month });
};

export async function markPaid(clientId, month, { ref = null, method = 'manual', actor = 'admin' } = {}) {
  const inv = await getInvoice(clientId, month);
  if (!inv) return null;
  if (inv.status === 'paid') return inv;
  const next = await db.patch('invoices', invId(clientId, month), { status: 'paid', paidAt: new Date().toISOString(), paymentRef: ref, paymentMethod: method });
  await audit(actor, 'invoice.paid', invId(clientId, month), { ref, method });
  return next;
}
export async function markPaidByNumber(number, meta) {
  if (!number) return null; // a filter on "no number" would match a draft that has none yet
  const [inv] = await db.list('invoices', { where: { number: String(number) }, limit: 1 });
  return inv ? markPaid(inv.clientId, inv.month, meta) : null;
}

// Month-end run. One entry per client (your own account is left out): the invoice, a skipped draft when
// there is nothing to bill, or { clientId, error } when that client failed. One client's failure never
// stops the others, and never throws.
// Entries with `waiting` are invoices held back until a person has put something right: 'seller_gstin' (the
// seller's GSTIN is missing or wrong) or 'client_gstin' (the GSTIN saved for that one client cannot be right).
// They carry `error`, so the month-end run does not mark the month as done and comes back for them every hour.
// One failure is not about the client at all: storage that gives out no invoice number until a person has put
// it right (the file store words each case, with what to do). That sentence is passed on as it is, in an entry
// with `stopped: 'storage'`, and the run ends there: every client after it would fail in the same way.
const STORE_STOPPED = ['COUNTERS_MISSING', 'COUNTERS_BEHIND', 'COUNTERS_UNREADABLE', 'STORE_LOCK_LOST'];
export async function finalizeAll(month, opts = {}) {
  const out = [];
  for (const c of await listClients()) {
    if (c.internal) continue;
    try { out.push(await finalizeInvoice(c.id, month, opts)); } catch (e) {
      log.error('billing', 'invoice failed', { clientId: c.id, month, error: e.message });
      if (STORE_STOPPED.includes(e?.code)) { out.push({ clientId: c.id, client: c.name, month, error: e.message, stopped: 'storage' }); break; }
      out.push({ clientId: c.id, client: c.name, month, error: `The ${monthLabel(month)} invoice for ${c.name} could not be issued this time. Nothing was sent to the client. Try again; if it keeps failing, look at the server log.` });
    }
  }
  // A run started by hand (console, API, command line) for a month the month-end run still has open keeps that
  // note in step with what it found: gone after a clean run, rewritten with what still waits otherwise. Without
  // this the console would go on saying that invoices are waiting until the next hourly run, after they have been
  // issued. A month that is not on the list is not put on it by a run made by hand (see tellWaiting).
  if (opts.tell !== false) try {
    if (await db.get('jobs', openId(month))) { if (out.some((e) => e?.error)) await keepMonthOpen(month, out, opts.now || new Date()); else await closeMonth(month); }
  } catch (e) { log.error('billing', 'could not update the note of a month that is still open', { month, error: e.message }); }
  // The month-end run tells the team itself, once for all the months it went through (`tell: false`).
  if (opts.tell !== false) try { await tellWaiting([{ month, entries: out }], opts.now || new Date()); } catch (e) { log.error('billing', 'could not report the invoices that are waiting', { error: e.message }); }
  return out;
}

// ---- months the month-end run has not finished ------------------------------------------------------------
// A month whose run ended with invoices waiting or failed is written down (one small `jobs` row per month), and
// the hourly run comes back for every month on that list, oldest first, until it has gone through cleanly. So
// invoices that waited across a second month-end (a seller GSTIN set in February) are still issued: December
// and January both. Only months on the list are tried: an older month that was never written down is left alone.
const openId = (month) => `invoice-open:${month}`;
export const openMonths = async () => (await db.list('jobs', { where: { kind: 'invoice-open' }, sort: 'month', dir: 'asc' })).filter((o) => isMonth(o.month));
// `entries` is what the run for that month returned; null when it could not be tried at all this time.
// The note names at most KEEP_WAITING of the invoices that wait (enough for the console to say why) and counts
// them all in `waitingCount`: the console says how many wait, not how many names were kept.
const KEEP_WAITING = 50;
const waitingOn = (note) => Math.max(Number.isInteger(note?.waitingCount) ? note.waitingCount : 0, note?.waiting?.length || 0); // notes written before the count existed
export async function keepMonthOpen(month, entries, now = new Date()) {
  const cur = await db.get('jobs', openId(month));
  if (!entries && cur) return;
  const all = (entries || []).filter((e) => e?.waiting);
  const waiting = all.slice(0, KEEP_WAITING).map((e) => ({ clientId: e.clientId ?? null, client: e.client ?? null, why: e.waiting }));
  const failed = (entries || []).filter((e) => e?.error && !e.waiting).length;
  if (cur && isDeepStrictEqual([cur.waiting, cur.waitingCount ?? null, cur.failed], [waiting, all.length, failed])) return; // nothing new to write down
  await db.put('jobs', openId(month), { kind: 'invoice-open', month, since: cur?.since || now.toISOString(), waiting, waitingCount: all.length, failed, at: now.toISOString() });
}
export const closeMonth = (month) => db.del('jobs', openId(month));
// An invoice issued by hand for ONE client, for a month the month-end run still has open: the note is brought in
// step for that client, so the console stops saying its invoice is waiting the moment it has been issued (and
// says why it still waits when the reason has changed). `entry` is what finalizeInvoice returned. Only what this
// one answer makes certain is written: a client the note names comes off it, or stays with today's reason; the
// month comes off the list when that client was the only thing it was open for. Everything else (a client the
// note does not name, a month that could not be tried) is left for the hourly run, which goes through every client.
export async function noteOneClient(month, entry, now = new Date()) {
  const cur = await db.get('jobs', openId(month));
  const i = cur && entry?.clientId ? (cur.waiting || []).findIndex((w) => w.clientId === entry.clientId) : -1;
  if (i < 0) return;
  const was = cur.waiting[i], total = waitingOn(cur);
  if (entry.waiting) {
    if (was.why === entry.waiting) return;
    return void await db.put('jobs', openId(month), { ...cur, waiting: cur.waiting.map((w, k) => (k === i ? { ...w, why: entry.waiting } : w)), at: now.toISOString() });
  }
  const waiting = cur.waiting.filter((_w, k) => k !== i), failed = (cur.failed || 0) + (entry.error ? 1 : 0);
  if (total <= 1 && !failed) return void await closeMonth(month); // it was the only one: nothing is left for this month
  await db.put('jobs', openId(month), { ...cur, waiting, waitingCount: total - 1, failed, at: now.toISOString() });
}

const WHO_MAX = 10;
const who = (entries) => { const names = entries.map((e) => e.client).filter(Boolean); return names.length ? ` (${names.slice(0, WHO_MAX).join(', ')}${names.length > WHO_MAX ? ', and more' : ''})` : ''; };
const plural = (n, word = 'invoice') => `${n} ${word}${n === 1 ? '' : 's'}`;

// The team is told why invoices are waiting once a day, however often the month-end run comes back, in one
// message that names every month. `runs` is [{ month, entries }]. The scheduler's own daily "not finished" alert
// leaves waiting entries out, so a wait is said once, here, and a failure of another kind is still reported there.
// "The month-end run issues them by itself" is promised only for months that are on its list.
export async function tellWaiting(runs, now = new Date()) {
  const held = runs.map((r) => ({ month: r.month, waiting: (r.entries || []).filter((e) => e?.waiting) })).filter((r) => r.waiting.length).sort((a, b) => a.month.localeCompare(b.month));
  const day = ist(now).day;
  if (!held.length || !(await db.insert('jobs', `invoice-wait-gstin:${day}`, { month: held[0].month, months: held.map((h) => h.month), at: now.toISOString() }))) return false;
  const all = held.flatMap((h) => h.waiting), n = all.length;
  const what = held.length === 1 ? `${plural(n)} for ${monthLabel(held[0].month)} ${n === 1 ? 'is' : 'are'} waiting${who(all)}.`
    : `${plural(n)} are waiting: ${held.map((h) => `${h.waiting.length} for ${monthLabel(h.month)}${who(h.waiting)}`).join(', ')}.`;
  const seller = all.some((e) => e.waiting === 'seller_gstin');
  const theirs = [...new Set(all.filter((e) => e.waiting === 'client_gstin').map((e) => e.error))];
  const why = [seller ? sellerGstinProblem() || "The seller's GSTIN has just been corrected." : null, ...theirs.slice(0, 5), theirs.length > 5 ? `${theirs.length - 5} more clients have a GSTIN that needs the same correction.` : null].filter(Boolean).join(' ');
  const open = new Set((await openMonths()).map((o) => o.month));
  // A month that is still running was issued early on purpose. It is not on the list, and it does not need to be:
  // the month-end run takes it up on the 1st like any month that has just ended (when that run is switched on).
  const running = cfg.autoInvoice ? monthKey(now) : null;
  const listed = held.filter((h) => open.has(h.month)), early = held.filter((h) => !open.has(h.month) && h.month === running).map((h) => monthLabel(h.month));
  const loose = held.filter((h) => !open.has(h.month) && h.month !== running).map((h) => monthLabel(h.month));
  const promise = (listed.length ? ` Once ${seller ? 'the GSTIN is in place' : 'that is put right'} the month-end run issues them by itself${listed.length > 1 ? ', the oldest month first' : ''}.` : '')
    + (early.length ? ` ${early[0]} is not over yet: the month-end run on the 1st takes it up by itself once this is put right. To issue it before then, issue the month again from the console.` : '')
    + (loose.length ? ` The month-end run does not come back for ${loose.join(' and ')} by itself: issue ${loose.length === 1 ? 'that month' : 'those months'} again from the console once this is put right.` : '');
  await notifyTeam(`${what} ${why}${promise}${listed.length ? ' This reminder comes once a day.' : ''}`, { month: held[0].month, months: held.map((h) => h.month) });
  return true;
}

// The same for the console's overview: the months the month-end run still has open, in sentences ready to show.
// Why invoices wait is said beside it: the seller's GSTIN has its own notice, a client's GSTIN gets its sentence here.
export async function openMonthNotices() {
  const open = await openMonths(), out = [];
  const held = open.filter((o) => o.waiting?.length), rest = open.filter((o) => !o.waiting?.length).map((o) => monthLabel(o.month));
  if (held.length) {
    const n = held.reduce((sum, o) => sum + waitingOn(o), 0);
    out.push(`${plural(n)} ${n === 1 ? 'is' : 'are'} waiting to be issued: ${held.map((o) => `${waitingOn(o)} for ${monthLabel(o.month)}`).join(', ')}. The month-end run comes back for ${held.length === 1 ? 'this month' : 'these months, the oldest first,'} every hour and issues them by itself once what holds them back is put right.`);
    const ids = [...new Set(held.flatMap((o) => o.waiting.filter((w) => w.why === 'client_gstin' && w.clientId).map((w) => w.clientId)))];
    for (const id of ids.slice(0, 5)) { const c = await getClient(id), why = c && savedGstinProblem(c.name, c.gstin); if (why) out.push(why); }
  }
  if (rest.length) out.push(`Month-end billing for ${rest.join(' and ')} is not finished: some invoices could not be issued. It is tried again every hour. If this stays here, look at the team alerts for the accounts concerned, or issue their invoices by hand.`);
  return out;
}

// Everything that has to be put right before invoices can be issued, for the console (its overview, and the top
// of its billing page whichever month is open): what storage says about invoice numbers, why no invoice can be
// issued at all, and the months the month-end run still has open. Plain sentences; empty when all is well.
export const billingNotices = async () => [...(await db.problems()).map((p) => p.message), issuingProblem(), ...(await openMonthNotices())].filter(Boolean);

// Numbers that were taken from the series and never put on an invoice, with the reason (the activity log keeps
// one row for each, see finalizeInvoice). Listed with the month's register and in its CSV, so a gap explains itself.
export async function unusedNumbers(month) {
  const rows = await db.list('audit', { where: { action: 'invoice.number_unused', ...(month ? { detail: { month } } : {}) }, sort: 'at', dir: 'asc' });
  return rows.map((r) => ({ number: r.target, clientId: r.detail?.clientId ?? null, client: r.detail?.client ?? null, month: r.detail?.month ?? null, why: r.detail?.why ?? null, at: r.at }));
}

// The month's register: every invoice already issued for the month (whatever the client's status is
// today), plus a draft for each client that is billable in that month and has no invoice yet.
export async function portfolio(month = monthKey()) {
  const issuedFor = new Map((await db.list('invoices', { where: { month } })).filter((i) => i.number).map((i) => [i.clientId, i]));
  const invoices = [];
  for (const c of await listClients()) {
    const kept = issuedFor.get(c.id);
    if (kept) { invoices.push(kept); issuedFor.delete(c.id); continue; }
    if (c.internal) continue;
    const draft = await computeInvoice(c, month);
    if (draft.billable) invoices.push(draft);
  }
  invoices.push(...issuedFor.values()); // invoices of clients whose record no longer exists
  const sum = (f) => invoices.reduce((s, i) => s + (f(i) || 0), 0);
  const mrr = sum((i) => i.lineItems?.base);
  // billed = what has been issued for the month + what is still a draft; the two parts are given separately.
  const issuedTotal = sum((i) => (i.number ? i.total : 0)), draftTotal = sum((i) => (i.number ? 0 : i.total));
  return {
    month, clients: invoices.length, mrr, arr: mrr * 12, minutes: +sum((i) => i.monthMinutes ?? i.minutes).toFixed(2), calls: sum((i) => i.calls),
    billed: issuedTotal + draftTotal, issuedTotal, draftTotal, monthlyProfit: +sum((i) => i.economics?.profit).toFixed(2),
    outstanding: sum((i) => (i.status === 'issued' ? i.total : 0)), invoices, unusedNumbers: await unusedNumbers(month),
  };
}

// Tell the team (and, via events, the client) when a plan is nearly or fully consumed — once per threshold
// per month, or once per trial: a trial's allowance is for the whole trial.
export async function checkUsageAlerts(client, month = monthKey()) {
  if (client.internal) return null;
  const inv = await computeInvoice(client, month);
  if (inv.error || !inv.billable) return null;
  const pct = inv.usagePct || 0;
  const level = pct >= 100 ? 100 : pct >= 80 ? 80 : 0;
  if (!level) return null;
  const again = inv.trial ? trialAgain(client, month)?.from : null; // a later trial is a trial of its own: the team is told about it again
  if (!(await db.insert('alerts', `${client.id}:${inv.trial ? `trial${again ? `@${String(again).slice(0, 10)}` : ''}` : month}:usage${level}`, { clientId: client.id, month, level, at: new Date().toISOString() }))) return null;
  await notifyTeam(inv.trial
    ? `${client.name} has used ${pct}% of its ${inv.includedMinutes} free trial minutes${level === 100 ? ' — the trial allowance is finished. Move the account to a paid plan to keep it calling.' : '.'}`
    : `${client.name} has used ${pct}% of its ${inv.includedMinutes} included minutes for ${month}${level === 100 ? ' — overage billing now applies (upsell opportunity)' : ''}.`, { clientId: client.id });
  return { level, pct };
}

// Signed, expiring link so a client can open its invoice without an API key (emailed / WhatsApped).
// The signing secret is random, made once and kept in storage (or set INVOICE_LINK_SECRET), so a link says
// nothing about the admin key. A token is "<expiry>.<mac>"; the expiry is inside the MAC.
const LINK_DAYS = () => Math.max(1, envNum('INVOICE_LINK_DAYS', 90));
export async function linkSigner() {
  let secret = envStr('INVOICE_LINK_SECRET'); // left blank = not set: a blank would sign every link with a secret anyone can guess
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

const PAGE_CSS = `*{box-sizing:border-box}body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1c2430;margin:0;background:#eef1f5;overflow-wrap:anywhere}
.sheet{max-width:820px;margin:24px auto;background:#fff;padding:40px;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.12)}
h1{font-size:22px;margin:0;letter-spacing:.04em}.muted{color:#5d6b7c}.row{display:flex;justify-content:space-between;gap:24px;flex-wrap:wrap}
.gap{margin-top:24px}.box{flex:1;min-width:220px}.end{text-align:right}.tag{display:inline-block;padding:2px 10px;border-radius:99px;font-size:12px;font-weight:600}
.tag.paid{background:#dcf5e4;color:#16693a}.tag.issued{background:#fff1d6;color:#8a5a00}.tag.draft{background:#e6e9ee;color:#445}
.scroll{overflow-x:auto;margin-top:20px}table{width:100%;border-collapse:collapse}th{background:#f4f6f9;text-align:left;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#5d6b7c}
th,td{padding:10px 12px;border-bottom:1px solid #e3e8ee;vertical-align:top}.r{text-align:right;white-space:nowrap}.c{text-align:center}
.tot{margin-left:auto;width:320px;max-width:100%;margin-top:8px}.tot td{border:0;padding:5px 12px}.tot .g td{border-top:2px solid #1c2430;font-weight:700;font-size:16px}
.note{margin-top:16px;padding:10px 14px;border-radius:6px;background:#fff6e0;border:1px solid #f0d48a;color:#5c4300}
.foot{margin-top:28px;padding-top:16px;border-top:1px solid #e3e8ee;font-size:12.5px}.btn{display:inline-block;background:#0b5cad;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:600}
@media (max-width:560px){.sheet{margin:0;padding:18px 14px;border-radius:0;box-shadow:none}.row{gap:14px}.end{text-align:left}.box{min-width:0;flex-basis:100%}.tot{width:100%}th,td{padding:8px 6px}.btn{display:block;text-align:center}}
@media print{body{background:#fff}.sheet{box-shadow:none;margin:0;max-width:none}.noprint{display:none}.scroll{overflow:visible}}`;
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
${PAGE_CSS}
</style></head><body><div class="sheet">
${body}
</div><script src="/assets/print.js"></script></body></html>`;

// The printable invoice. Styles sit in one <style> element and the only script is a file, so the page
// works under the strict content security policy; it reads on a 390-pixel phone without sideways scrolling
// (the line-item table scrolls inside its own box if it has to).
export function renderInvoiceHtml(inv) {
  if (inv.billable === false && !inv.number) {
    return page(`No invoice — ${inv.client}`, `<h1>NO INVOICE FOR ${esc(monthLabel(inv.month).toUpperCase())}</h1><p>${esc(inv.notBillable || 'Nothing is billed for this month.')}</p>`);
  }
  const s = inv.seller || {}, b = inv.buyer || {};
  const status = ['paid', 'issued'].includes(inv.status) ? inv.status : 'draft';
  // Dates are India-time calendar dates, kept on the invoice when it is issued; invoices issued before
  // that was stored fall back to the same conversion of the issue time.
  const invoiceDate = inv.invoiceDate || (inv.issuedAt ? ist(new Date(inv.issuedAt)).day : null);
  const dueDate = inv.dueDate || (inv.dueAt ? ist(new Date(inv.dueAt)).day : null);
  const supply = stateLabel(inv.placeOfSupply, inv.placeOfSupplyName || stateName(inv.placeOfSupply));
  const row = (l) => `<tr><td>${esc(l.description)}</td><td class="c">${esc(l.sac)}</td><td class="r">${esc(l.qty)}</td><td class="r">${inr2(l.rate)}</td><td class="r">${inr2(l.amount)}</td></tr>`;
  const tax = inv.taxType === 'IGST'
    ? `<tr><td>IGST @ 18%</td><td class="r">${inr2(inv.igst)}</td></tr>`
    : `<tr><td>CGST @ 9%</td><td class="r">${inr2(inv.cgst)}</td></tr><tr><td>SGST @ 9%</td><td class="r">${inr2(inv.sgst)}</td></tr>`;
  const calls = `${esc(inv.calls)} call${inv.calls === 1 ? '' : 's'}`;
  const usage = inv.usagePeriod === 'trial'
    ? `Usage this period: ${calls} · ${esc(inv.monthMinutes)} minutes. Free trial: ${esc(inv.minutes)} of ${esc(inv.includedMinutes)} trial minutes used so far.`
    : `Usage this period: ${calls} · ${esc(inv.minutes)} minutes of ${esc(inv.includedMinutes)} included (${esc(inv.usagePct)}%).`;
  return page(`${inv.number || 'Draft'} — ${inv.client}`, `<div class="row"><div><h1>TAX INVOICE</h1><div class="muted">${inv.number ? esc(inv.number) : 'DRAFT — not yet issued'}</div></div>
<div class="end"><span class="tag ${status}">${esc(String(inv.status).toUpperCase())}</span><div class="muted">Billing period: ${esc(monthLabel(inv.month))}</div>${invoiceDate ? `<div class="muted">Invoice date: ${esc(dayLabel(invoiceDate))} · Due: ${esc(dayLabel(dueDate))}</div>` : ''}</div></div>
${!inv.number ? (inv.warnings || []).map((w) => `<div class="note noprint"><strong>Check before issuing.</strong> ${esc(w)}</div>`).join('') : ''}${!inv.number && inv.setupNote ? `<div class="note noprint">${esc(inv.setupNote)}</div>` : ''}
<div class="row gap">
<div class="box"><div class="muted">From</div><strong>${esc(s.name)}</strong><br>${esc(s.address)}<br>${s.gstin ? `GSTIN: ${esc(s.gstin)}<br>` : ''}${s.pan ? `PAN: ${esc(s.pan)}<br>` : ''}State: ${esc(stateLabel(s.stateCode, s.state))}${s.email ? `<br>${esc(s.email)}` : ''}${s.phone ? ` · ${esc(s.phone)}` : ''}</div>
<div class="box"><div class="muted">Bill to</div><strong>${esc(b.name)}</strong><br>${b.address ? esc(b.address) + '<br>' : ''}${b.gstin ? `GSTIN: ${esc(b.gstin)}<br>` : 'GSTIN: Unregistered<br>'}Place of supply: ${esc(supply)}${b.contact ? `<br>Attn: ${esc(b.contact)}` : ''}</div></div>
<div class="scroll"><table><thead><tr><th>Description</th><th class="c">SAC</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr></thead><tbody>${(inv.lines || []).map(row).join('')}</tbody></table></div>
<table class="tot"><tr><td>Taxable value</td><td class="r">${inr2(inv.subtotal)}</td></tr>${tax}${inv.roundOff ? `<tr><td>Round off</td><td class="r">${inr2(inv.roundOff)}</td></tr>` : ''}<tr class="g"><td>Total</td><td class="r">${inr(inv.total)}</td></tr></table>
<p><strong>Amount in words:</strong> ${esc(inv.amountInWords)}</p>
<p class="muted">${usage}</p>
${inv.paymentLink && inv.status !== 'paid' ? `<p class="noprint"><a class="btn" href="${esc(inv.paymentLink)}">Pay ${inr(inv.total)} securely (UPI / card / netbanking)</a></p>` : ''}
<div class="foot">${s.bank ? `<strong>Bank transfer:</strong> ${esc(s.bank)}<br>` : ''}${s.upi ? `<strong>UPI:</strong> ${esc(s.upi)}<br>` : ''}This is a computer-generated invoice. Subject to ${esc(s.state)} jurisdiction.</div>
<p class="noprint gap"><a href="#" id="print">Print / save as PDF</a></p>`);
}

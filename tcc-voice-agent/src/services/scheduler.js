// In-process scheduler: campaign dialer (every 30s), retention purge (hourly), month-end invoicing (hourly
// until last month, and any earlier month left unfinished, is fully invoiced). Single-instance by design; a db
// marker, written only once every client has its invoice, makes the month-end job safe across restarts.
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { ist } from './compliance.js';
import * as campaigns from './campaigns.js';
import { placeCall } from './calls.js';
import { purgeExpired } from './privacy.js';
import * as billing from './billing.js';
import { sendDueEvents } from './outbox.js';
import { dailySummaries } from './digest.js';
import { announceForgotten } from './booking-news.js';
import { monthlyReports } from './report.js';
import { syncWhatsapp } from './numbers.js';
import { prevMonth, inr } from '../util/money.js';
import { notifyTeam } from '../integrations/notify.js';
import { dailyWarnings } from './setup.js';
import { log } from '../util/log.js';

const TICK_SECONDS = 30;
let timer = null, running = null, stopping = false, lastHourly = 0;

// Month-end invoices: last month's, and every earlier month whose run did not finish (billing keeps that list:
// a month goes on it when its run ends with invoices waiting or failed, and comes off when a run goes through
// cleanly). Tried on every hourly pass, on any day, oldest month first. The "done" marker is written only when
// nobody failed, so one client's problem on the 1st cannot leave the others unbilled, and invoices that waited
// across a second month-end (a seller GSTIN set weeks late) are not forgotten. A month that was never on the
// list is not looked for: an installation that is upgraded does not start issuing invoices for months long past.
async function monthEnd(now, out) {
  const last = prevMonth(billing.monthKey(now)), day = ist(now).day;
  const months = [...new Set([...(await billing.openMonths()).map((o) => o.month).filter((m) => m < last), last])].sort();
  const runs = [];
  let halted = null; // storage gives out no invoice number: every month after this one would stop in the same way
  for (const month of months) {
    if (halted) { await billing.keepMonthOpen(month, null, now); continue; } // not tried this time, and not forgotten
    const marker = `invoice-run:${month}`;
    if (await db.get('jobs', marker)) { await billing.closeMonth(month); continue; } // done (a note left over from that moment goes)
    let entries;
    try { entries = await billing.finalizeAll(month, { actor: 'scheduler', now, tell: false }); }
    catch (e) { entries = [{ clientId: null, error: e.message }]; }
    runs.push({ month, entries });
    const issued = entries.filter((i) => i?.number && !i.alreadyFinalized);
    const failed = entries.filter((i) => i?.error); // a client that failed, one that waits, or one whose invoice another run is still issuing (pending)
    out.invoiced = (out.invoiced || 0) + issued.length;
    if (issued.length) await notifyTeam(`Month-end billing for ${month}: ${issued.length} invoice(s) issued, total ${inr(issued.reduce((s, i) => s + i.total, 0))}.`, { month });
    if (!failed.length) { await db.insert('jobs', marker, { at: now.toISOString(), invoices: entries.filter((i) => i?.number).length }); await billing.closeMonth(month); continue; }
    out.invoiceFailures = (out.invoiceFailures || 0) + failed.length;
    await billing.keepMonthOpen(month, entries, now);
    // Invoices that only wait for a GSTIN to be put right (`waiting`) are not news here: billing tells the team
    // about them itself, once a day and in clearer words. The month stays open for them all the same.
    const real = failed.filter((f) => !f.waiting);
    if (!real.length) continue;
    log.error('scheduler', 'month-end invoicing incomplete', { month, failed: real.map((f) => ({ clientId: f.clientId || null, error: f.error })) });
    // Storage that gives out no invoice number stopped the run (`stopped`): its own sentence says what to put right.
    halted = real.find((f) => f.stopped) || null;
    // Say so once a day, not once an hour.
    const who = real.map((f) => f.clientId).filter(Boolean);
    if (!halted && await db.insert('jobs', `invoice-run-alert:${month}:${day}`, { at: now.toISOString() })) {
      await notifyTeam(`Month-end billing for ${month} is not finished: ${real.length} account(s) could not be invoiced${who.length ? ` (${who.slice(0, 10).join(', ')})` : ''}. It will be tried again every hour. Check those accounts, or issue their invoices by hand.`, { month });
    }
  }
  if (halted && await db.insert('jobs', `invoice-run-alert:${last}:${day}`, { at: now.toISOString() })) {
    const earlier = months.filter((m) => m < last);
    await notifyTeam(`Month-end billing for ${last} is on hold. ${halted.error} The run is tried again every hour and carries on by itself once this is put right.${earlier.length ? ` The same goes for the earlier month${earlier.length === 1 ? '' : 's'} still open (${earlier.join(', ')}).` : ''}`, { month: last });
  }
  const open = (await billing.openMonths()).map((o) => o.month);
  if (open.length) out.invoiceMonthsOpen = open;
  // One message a day for everything that waits, naming every month.
  try { await billing.tellWaiting(runs, now); } catch (e) { log.error('scheduler', 'could not report the invoices that are waiting', { error: e.message }); }
}

async function pass(now, dial) {
  // Events that did not arrive are tried again, the evening summary goes out, and appointments nobody was told of are
  // told. None of it can stop the dialer.
  for (const fn of [sendDueEvents, dailySummaries, announceForgotten]) await fn(now).catch((e) => log.error('scheduler', `${fn.name} failed`, { error: e.message }));
  const out = { campaigns: await campaigns.tick({ placeCall: dial, now, tickSeconds: TICK_SECONDS, shouldStop: () => stopping }) };
  if (!stopping && now.getTime() - lastHourly > 3600000) {
    lastHourly = now.getTime();
    // Each hourly job stands alone: a failed purge must not hold up the invoices, and the other way round.
    const job = async (name, fn) => { try { await fn(); } catch (e) { log.error('scheduler', `${name} failed`, { error: e.message }); (out.failed ||= []).push(name); } };
    await job('purge', async () => { out.purge = await purgeExpired(now); });
    if (cfg.autoInvoice) await job('invoicing', () => monthEnd(now, out));
    // Invoices whose payment link could not be made when they were issued get another try, once an hour.
    await job('payment links', async () => { out.paymentLinks = await billing.retryPaymentLinks(now); });
    // On the 1st every business gets its report for the month before.
    await job('monthly reports', async () => { const sent = await monthlyReports(now, { shouldStop: () => stopping }); if (sent !== null) out.reports = sent; });
    // A WhatsApp line that was given or taken away in the voice service's own dashboard.
    await job('whatsapp lines', syncWhatsapp);
    // Credit running out at the voice engine, or a backup that nobody has fetched for two days: said once a day.
    await job('daily warnings', async () => { const told = await dailyWarnings(now); if (told.length) out.warned = told; });
  }
  return out;
}

// One pass at a time. The timer and "run now" from the console can ask at the same moment; the second caller is
// told the dialer is busy instead of ringing every contact twice.
export async function runOnce(now = new Date(), { placeCall: dial = placeCall } = {}) {
  if (running) return { skipped: 'busy' };
  let done;
  running = new Promise((r) => { done = r; });
  try { return await pass(now, dial); } finally { running = null; done(); }
}

export function start() {
  if (timer || !cfg.schedulerEnabled) return false;
  stopping = false;
  timer = setInterval(() => { runOnce().catch((e) => log.error('scheduler', 'tick failed', { error: e.message })); }, TICK_SECONDS * 1000);
  timer.unref();
  return true;
}

// Stops the timer and resolves when the pass in flight, if any, has ended. That pass finishes the call it is
// placing and starts no new one, so shutdown never cuts a dial off before its record is written.
export function stop() {
  if (timer) clearInterval(timer);
  timer = null;
  if (!running) return Promise.resolve();
  stopping = true;
  return running.then(() => { stopping = false; });
}

// The monthly report: what the assistant did for a business in one month, on a page of its own, and in a few lines on
// WhatsApp on the 1st. It is the answer to "what am I paying for?", so it holds only what can be counted, and what is
// not known is said to be not known.
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { ist } from './compliance.js';
import * as billing from './billing.js';
import { clientStats } from './stats.js';
import { listClients } from './clients.js';
import { diaryOf, diaryOn, openOn, weekFromText } from './diary-settings.js';
import { sampleFacts, spokenProfile } from '../verticals/index.js';
import { notifyTeam } from '../integrations/notify.js';
import { messageClient, noticePhone } from '../integrations/client-message.js';
import { prevMonth } from '../util/money.js';
import { dayOf, minuteOf, weekdayOf, sayMonth, sayTime } from '../util/clock.js';
import { log, maskPhone } from '../util/log.js';

// When the business is open: the times of its diary while that is in use, or the opening hours line when it can be read
// without a guess and is not a sample. A figure nobody can be sure of is left out.
function openWeek(client) {
  if (diaryOn(client) && diaryOf(client).kind === 'own') return diaryOf(client).week;
  return sampleFacts(client).includes('hours') ? null : weekFromText(spokenProfile(client).hours, { sure: true });
}
const startOf = (row) => new Date(Date.parse(row.at) - (row.seconds || 0) * 1000); // a usage row is written when the call is over
function whenTheyRang(rows, week) {
  let closed = 0; const hours = Array(24).fill(0);
  for (const r of rows) {
    const at = startOf(r), m = minuteOf(at);
    hours[Math.floor(m / 60)]++;
    if (week && !openOn({ week }, weekdayOf(dayOf(at))).some(([a, b]) => m >= a && m < b)) closed++;
  }
  const top = Math.max(...hours);
  return { whileClosed: week ? closed : null, byHour: hours, busiest: top >= 3 ? hours.indexOf(top) : null };
}

export async function monthReport(client, month, now = new Date()) {
  const where = { clientId: client.id, month }, was = prevMonth(month), onPhone = { clientId: client.id, source: 'call' };
  const [s, usage, done, open, silent, booked, bookedBefore] = await Promise.all([
    clientStats(client.id, month), db.list('usage', { where }), db.count('calls', { ...where, followUp: 'done' }), db.count('calls', { ...where, followUp: 'open' }),
    db.count('calls', { ...where, status: 'completed', direction: 'outbound', outcome: 'no_response' }),
    db.count('bookings', { ...onPhone, bookedIn: month }), db.count('bookings', { ...onPhone, bookedIn: was }),
  ]);
  const incoming = usage.filter((r) => r.direction === 'inbound'), inv = s.invoice || {}, before = s.before;
  return {
    month, label: sayMonth(month), running: month === ist(now).month, answered: incoming.length, ...whenTheyRang(incoming, openWeek(client)),
    // Calls the assistant placed: reminders, confirmations, campaigns. A voicemail was not a talk.
    reached: usage.length - incoming.length - silent, avgSeconds: s.avgSeconds, minutes: s.minutes,
    booked: diaryOn(client) || booked ? booked : null, messages: done + open, dealtWith: done, waiting: open, hotLeads: s.hotLeads, doNotCall: s.optOuts, rating: s.csat, outcomes: s.outcomes, byDay: s.byDay,
    plan: { name: inv.tier || null, includedMinutes: inv.includedMinutes ?? null, trial: !!inv.trial, trialMinutes: inv.usagePeriod === 'trial' ? inv.minutes : null, billable: inv.billable !== false },
    before: before ? { month: before.month, label: sayMonth(before.month), days: before.days, calls: before.answered, minutes: before.minutes, booked: before.days ? null : bookedBefore } : null,
    calls: usage.length,
  };
}

const n = (v, one, many) => `${v} ${v === 1 ? one : many}`;
const round = (m) => Math.round(m);
export const portalPage = () => `${cfg.publicBaseUrl}/portal#report`;
// The report in the eight values of the WhatsApp template, and as one line for the own team and for any other sender.
export function reportValues(client, r) {
  const more = r.before && !r.before.days && r.before.calls >= 5 ? ` (${n(r.calls, 'call', 'calls')} in all, ${r.before.calls} in ${r.before.label.split(' ')[0]})` : r.reached ? ` (and ${n(r.reached, 'person', 'people')} reached on calls it placed)` : '';
  return [client.name, r.label, `${r.answered}${more}`,
    r.whileClosed == null ? 'not known, because no opening hours are set' : String(r.whileClosed),
    r.booked == null ? 'the diary is switched off' : String(r.booked),
    `${r.messages}${r.messages ? `, ${r.waiting ? `${r.waiting} still waiting for an answer` : 'all dealt with'}` : ''}`,
    // A trial has one allowance for all of it, so this month's minutes alone would promise minutes that are used up.
    !r.plan.includedMinutes ? String(round(r.minutes)) : r.plan.trialMinutes == null ? `${round(r.minutes)} of ${r.plan.includedMinutes} included` : `${round(r.minutes)} (${round(r.plan.trialMinutes)} of the ${r.plan.includedMinutes} free trial minutes used so far)`,
    portalPage()];
}
export function reportText(client, r) {
  const [, , answered, closed, booked, messages, minutes] = reportValues(client, r);
  return `${client.name}, report for ${r.label}. Calls answered: ${answered}. While closed: ${closed}. Appointments booked: ${booked}. Messages taken: ${messages}. Minutes used: ${minutes}.${r.busiest == null ? '' : ` Most calls came between ${sayTime(r.busiest * 60)} and ${sayTime((r.busiest + 1) % 24 * 60)}.`}`;
}

// ---- sending it ----
const jobId = (clientId, month) => `monthly-report:${clientId}:${month}`;
export const reportState = async (clientId, month) => { const j = await db.get('jobs', jobId(clientId, month)); return j ? { state: j.state, detail: j.detail || null, at: j.at, to: j.to || null } : null; };
async function deliver(client, r) {
  if (client.internal) {
    const got = await notifyTeam(reportText(client, r), { clientId: client.id });
    return got.logged ? { state: 'dry', detail: 'This is a dry run, so nothing was sent.' } : got.delivered.length ? { state: 'sent', detail: null } : { state: 'failed', retry: true, detail: got.failed[0]?.error || 'No way to reach the team is set up.' };
  }
  return messageClient({ client, kind: 'monthly_report', to: noticePhone(client), values: reportValues(client, r), text: `${reportText(client, r)} ${portalPage()}` });
}
export async function sendReport(client, month, now = new Date()) {
  const r = await monthReport(client, month, now), out = await deliver(client, r), to = client.internal ? null : maskPhone(noticePhone(client) || '') || null;
  await db.put('jobs', jobId(client.id, month), { clientId: client.id, month, state: out.state, detail: out.detail || null, retry: !!out.retry, tries: 1, by: 'hand', to, at: now.toISOString() });
  return { ...out, to };
}

const FROM_HOUR = 10, TILL_HOUR = 20, LAST_DAY = 5, TRIES = 3; // a server that was down on the 1st catches up until the 5th
const runId = (month) => `monthly-reports:${month}`;
// `shouldStop` lets a shutdown end the pass between two clients; the restarted service goes on with the rest.
export async function monthlyReports(now = new Date(), { shouldStop = () => false } = {}) {
  const { day, hour, month } = ist(now), last = prevMonth(month);
  if (Number(day.slice(8)) > LAST_DAY || hour < FROM_HOUR || hour >= TILL_HOUR || await db.get('jobs', runId(last))) return null;
  const rows = []; let again = false;
  for (const client of await listClients()) {
    if (client.status === 'churned' || client.monthlyReport === false || !(String(client.createdAt || '') < `${month}-01`)) continue;
    if (shouldStop()) { again = true; break; }
    const id = jobId(client.id, last), was = await db.get('jobs', id);
    // Sent by hand while the month was still running, or only tried out: that was not the report for the month.
    const early = was?.by === 'hand' && (ist(new Date(was.at)).month <= last || ['dry', 'skipped'].includes(was.state));
    if (was && !early && !(was.state === 'failed' && was.retry && was.tries < TRIES)) { rows.push({ client, ...was }); continue; }
    try {
      const r = await monthReport(client, last, now), base = { clientId: client.id, month: last, by: 'schedule', tries: early ? 1 : (was?.tries || 0) + 1, at: now.toISOString() };
      // Written down before it is sent: after a crash a business may get no report, but never two.
      if (was) await db.patch('jobs', id, { ...base, state: 'sending', retry: false });
      else if (!(await db.insert('jobs', id, { ...base, state: 'sending' }))) continue;
      const out = r.calls ? await deliver(client, r) : { state: 'nothing', detail: 'There were no calls in that month.' };
      const row = { state: out.state, detail: out.detail || null, retry: !!out.retry, to: client.internal ? null : maskPhone(noticePhone(client) || '') || null };
      await db.patch('jobs', id, row); rows.push({ client, ...row });
      if (out.state === 'failed' && out.retry && base.tries < TRIES) again = true;
    } catch (e) { again = true; log.error('report', 'a monthly report failed', { clientId: client.id, error: e.message }); }
  }
  if (again) return rows.length; // the next hourly pass tries those once more
  if (!(await db.insert('jobs', runId(last), { at: now.toISOString() }))) return rows.length;
  const theirs = rows.filter((r) => !r.client.internal), sent = theirs.filter((r) => r.state === 'sent'), not = theirs.filter((r) => r.state !== 'sent');
  const names = (l) => `${l.slice(0, 8).map((r) => r.client.name).join(', ')}${l.length > 8 ? ` and ${l.length - 8} more` : ''}`;
  if (theirs.length) await notifyTeam(`Monthly reports for ${sayMonth(last)}: ${sent.length ? `sent to ${names(sent)}.` : 'none was sent.'}${not.length ? ` Not sent: ${not.slice(0, 8).map((r) => `${r.client.name} (${String(r.detail || r.state).replace(/\.$/, '')})`).join('; ')}${not.length > 8 ? `; and ${not.length - 8} more` : ''}.` : ''}`, {});
  return rows.length;
}

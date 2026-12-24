// Numbers for the admin console and the client portal.
// Minutes and billable calls come from the usage rows (one small row per answered call) and from the
// month's invoices: the same source the invoices use, so the overview and the invoice list cannot disagree.
// Everything else is counted inside the store. A call document, with its transcript, is never loaded just
// to be counted.
import { db } from '../db/index.js';
import { ist } from './compliance.js';
import * as billing from './billing.js';
import { listClients, savedGstinProblem } from './clients.js';
import { engineStatus } from '../engines/index.js';
import { sent as alerts } from '../integrations/notify.js';
import { suppressionWarning } from '../config/env.js';

const OUTCOMES = ['confirmed', 'callback', 'hot_lead', 'needs_human', 'not_interested', 'already_paid', 'wrong_number', 'opt_out', 'no_response']; // "completed" is whatever is left
const HOT_SCORES = [80, 85]; // the two scores of 70 or more that call analysis gives (services/analysis.js)
const minutesOf = (rows) => +(rows.reduce((s, r) => s + (r.seconds || 0), 0) / 60).toFixed(2);
const pad = (n) => String(n).padStart(2, '0');

// Days of `month` that have happened, as YYYY-MM-DD.
function daysSoFar(month, today) {
  if (month > today.slice(0, 7)) return [];
  const [y, m] = month.split('-').map(Number);
  const last = month === today.slice(0, 7) ? Number(today.slice(8)) : new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: last }, (_, i) => `${month}-${pad(i + 1)}`);
}

// scope is { month } or { clientId, month }; usage holds the usage rows of the same scope.
async function summarise(scope, usage) {
  const n = (where = {}) => db.count('calls', { ...scope, ...where });
  const onDay = (day) => db.count('calls', scope.clientId ? { clientId: scope.clientId, day } : { day });
  const done = { status: 'completed' };
  const days = daysSoFar(scope.month, ist().day);
  const [calls, completed, failed, unconfirmed, outbound, outboundDone, outboundSilent, escalations, openFollowUps, positive, negative, perOutcome, perRating, perHot, perDay] = await Promise.all([
    n(), n(done), n({ status: 'failed' }), n({ status: 'unknown' }), n({ direction: 'outbound' }), n({ ...done, direction: 'outbound' }), n({ ...done, direction: 'outbound', outcome: 'no_response' }),
    n({ ...done, needsHuman: true }), n({ followUp: 'open' }), n({ ...done, sentiment: 'positive' }), n({ ...done, sentiment: 'negative' }),
    Promise.all(OUTCOMES.map((outcome) => n({ ...done, outcome }))),
    Promise.all([1, 2, 3, 4, 5].map((rating) => n({ ...done, rating }))),
    Promise.all(HOT_SCORES.map((score) => n({ ...done, score }))),
    Promise.all(days.map(onDay)),
  ]);
  const keep = (pairs) => Object.fromEntries(pairs.filter(([, v]) => v > 0));
  const named = perOutcome.reduce((s, v) => s + v, 0);
  const rated = perRating.reduce((s, v) => s + v, 0);
  const seconds = usage.reduce((s, r) => s + (r.seconds || 0), 0);
  const byAgent = {};
  for (const r of usage) byAgent[r.agentKey] = (byAgent[r.agentKey] || 0) + 1;
  return {
    // unconfirmed: dials whose start could not be confirmed (call status 'unknown'). They are in `calls` and
    // count as calls that did not connect, but they are neither completed nor known to have failed.
    calls, completed, failed, unconfirmed,
    minutes: minutesOf(usage), avgSeconds: usage.length ? Math.round(seconds / usage.length) : 0,
    connectRate: outbound ? +(((outboundDone - outboundSilent) / outbound) * 100).toFixed(1) : null,
    hotLeads: perHot.reduce((s, v) => s + v, 0), escalations,
    optOuts: perOutcome[OUTCOMES.indexOf('opt_out')], openFollowUps,
    csat: rated ? +(perRating.reduce((s, v, i) => s + v * (i + 1), 0) / rated).toFixed(2) : null,
    outcomes: keep([['completed', completed - named], ...OUTCOMES.map((o, i) => [o, perOutcome[i]])]),
    sentiment: keep([['positive', positive], ['neutral', completed - positive - negative], ['negative', negative]]),
    byAgent, byDay: keep(days.map((d, i) => [d, perDay[i]])),
  };
}

// Today, whichever month is on the screen: what was answered, what did not connect, and everyone who is still
// waiting, however long ago they rang. Without a client it is every client together, the own account included.
async function todaysFigures(clientId) {
  const day = ist().day, n = (where) => db.count('calls', { ...(clientId ? { clientId } : {}), ...where });
  const [answered, notConnected, open, check, data, ...hot] = await Promise.all([
    n({ day, status: 'completed' }), n({ day, status: 'failed' }), n({ followUp: 'open' }), n({ followUp: 'open', followUpKind: 'check' }), n({ followUp: 'open', followUpKind: 'data_request' }),
    ...HOT_SCORES.map((score) => n({ day, status: 'completed', score })),
  ]);
  // A call to listen to and a request about personal data are waiting for somebody too, but not for a ring.
  return { day, answered, notConnected, hotLeads: hot.reduce((s, v) => s + v, 0), toCallBack: open - check - data, toCheck: check + data };
}

// The month before `month`, for comparison. A month that is still running is set beside the same days of the month
// before (`days`: the 24th gives 1 to 24), a finished one beside the whole of it (`days` null). Null for a month
// that has not started.
async function monthBefore({ month, clientId }) {
  const today = ist().day, running = month === today.slice(0, 7);
  if (month > today.slice(0, 7)) return null;
  const [y, m] = month.split('-').map(Number), was = m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
  const every = daysSoFar(was, today), days = running && Number(today.slice(8)) < every.length ? Number(today.slice(8)) : null;
  const own = clientId ? { clientId } : {}, upTo = every.slice(0, days ?? undefined);
  const [usage, hot] = await Promise.all([
    db.list('usage', { where: { ...own, month: was } }),
    Promise.all((days ? upTo.map((day) => ({ day })) : [{ month: was }]).flatMap((when) => HOT_SCORES.map((score) => db.count('calls', { ...own, ...when, status: 'completed', score })))),
  ]);
  const rows = days ? usage.filter((u) => String(u.day || '') <= upTo.at(-1)) : usage;
  return { month: was, days, answered: rows.length, minutes: minutesOf(rows), hotLeads: hot.reduce((s, v) => s + v, 0) };
}

// One client's month. `invoice` is the issued invoice once the month has one, otherwise the running draft.
// The margin on it, the notes written for the operator and the payment provider's error text are the
// reseller's business: they are included only when `admin` is set.
export async function clientStats(clientId, month = billing.monthKey(), { admin = false } = {}) {
  const usage = await db.list('usage', { where: { clientId, month } });
  const invoice = (await billing.getInvoice(clientId, month)) || (await billing.computeInvoice(clientId, month));
  return {
    clientId, month, today: await todaysFigures(clientId), before: await monthBefore({ clientId, month }), ...(await summarise({ clientId, month }, usage)), leads: await db.count('leads', { clientId }),
    invoice: admin ? invoice : billing.invoiceForClient(invoice),
  };
}

// The first safeguard for "do not call me" is the engine's own AI, asked after every call. When it does not answer
// (questions deleted at the engine, an assistant made there by hand, no credit for the reading), only the phrase
// rules are left, and nothing else would show it. Looks at the latest calls on which the person spoke.
const LAST_CALLS = 40;
export async function engineSilentNotice() {
  const asked = (await db.list('calls', { where: { status: 'completed' }, limit: LAST_CALLS })).filter((c) => c.engineOptOut);
  const silent = asked.filter((c) => c.engineOptOut === 'none');
  if (silent.length < 3 || silent.length * 2 < asked.length) return null;
  const who = [...new Set(silent.map((c) => c.clientId))];
  return `On ${silent.length} of the last ${asked.length} calls the voice engine's AI did not say whether the person wants no more calls (${who.slice(0, 5).join(', ')}${who.length > 5 ? ` and ${who.length - 5} more` : ''}). Until it does, such requests are looked for by rules only, and some will be missed. Open the client and choose "Update assistants"; if that does not help, look at the assistant's extractions (Bolna) or data collection (ElevenLabs) in the engine's dashboard.`;
}

export async function overview(month = billing.monthKey()) {
  const clients = await listClients();
  const usage = await db.list('usage', { where: { month } });
  const today = ist().day;
  const p = await billing.portfolio(month);
  const invoiceOf = new Map(p.invoices.map((i) => [i.clientId, i]));
  const perClient = clients.map((c) => {
    const inv = invoiceOf.get(c.id);
    const own = inv ? null : usage.filter((u) => u.clientId === c.id); // your own account, and clients with nothing to bill this month
    return {
      id: c.id, name: c.name, tier: c.tier, vertical: c.vertical, status: c.status, engine: c.engine, internal: !!c.internal,
      assistantsNeedUpdate: c.assistantsNeedUpdate === true, // a change to its details has not reached the voice engine yet
      gstinWarning: savedGstinProblem(c.name, c.gstin), // null, or why no invoice is issued for it until its GSTIN is corrected
      calls: inv ? inv.calls : own.length, minutes: inv ? inv.minutes : minutesOf(own),
      usagePct: inv?.usagePct ?? null, includedMinutes: inv?.includedMinutes ?? null, total: inv?.total ?? 0,
      marginPct: inv?.economics?.marginPct ?? null, lowMargin: !!inv?.economics?.lowMargin, invoiceStatus: inv?.status ?? null,
    };
  });
  const [log, todays, before] = await Promise.all([summarise({ month }, usage), todaysFigures(), monthBefore({ month })]);
  return {
    month, engines: engineStatus(), storage: db.kind,
    // What the operator should know before relying on the service: storage that gives out no invoice number until
    // a file is put right (the store's own sentences), why no invoice can be issued yet, every month whose
    // invoices are still waiting for the month-end run (whichever month is being looked at), and a do-not-call
    // expiry that is switched on, and an engine whose AI does not answer about being called again. Plain sentences, ready to show; empty when all is well.
    notices: [...(await billing.billingNotices()), suppressionWarning(), await engineSilentNotice()].filter(Boolean),
    totals: {
      clients: clients.filter((c) => !c.internal && c.status !== 'churned').length, active: clients.filter((c) => c.status === 'active' && !c.internal).length, trial: clients.filter((c) => c.status === 'trial').length,
      mrr: p.mrr, arr: p.arr, billed: p.billed, issuedTotal: p.issuedTotal, draftTotal: p.draftTotal, outstanding: p.outstanding, monthlyProfit: p.monthlyProfit,
      ...log, today: todays, before,
      // calls and minutes are the billable ones, exactly as on the invoices. The whole call log (your own
      // account and unanswered calls included) is callsLogged and minutesLogged.
      calls: p.calls, minutes: p.minutes, callsLogged: log.calls, minutesLogged: log.minutes,
      callsToday: usage.filter((u) => u.day === today && invoiceOf.has(u.clientId)).length,
    },
    clients: perClient, recentAlerts: alerts.slice(-10).reverse(),
    followUps: (await db.list('calls', { where: { followUp: 'open' }, limit: 25 })).map(({ transcript, extracted, ...c }) => ({ ...c, clientName: clients.find((x) => x.id === c.clientId)?.name || c.clientId })),
  };
}

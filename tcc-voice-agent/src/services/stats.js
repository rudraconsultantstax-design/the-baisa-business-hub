// Numbers for the admin console and the client portal.
import { db } from '../db/index.js';
import { ist } from './compliance.js';
import * as billing from './billing.js';
import { listClients } from './clients.js';
import { engineStatus } from '../engines/index.js';
import { sent as alerts } from '../integrations/notify.js';

function summarise(calls) {
  const done = calls.filter((c) => c.status === 'completed');
  const outcomes = {}, sentiment = {}, byAgent = {}, byDay = {};
  for (const c of calls) byDay[c.day] = (byDay[c.day] || 0) + 1;
  for (const c of done) {
    outcomes[c.outcome || 'completed'] = (outcomes[c.outcome || 'completed'] || 0) + 1;
    sentiment[c.sentiment || 'neutral'] = (sentiment[c.sentiment || 'neutral'] || 0) + 1;
    byAgent[c.agentKey] = (byAgent[c.agentKey] || 0) + 1;
  }
  const seconds = done.reduce((s, c) => s + (c.seconds || 0), 0);
  const outbound = calls.filter((c) => c.direction === 'outbound');
  const connected = outbound.filter((c) => c.status === 'completed' && c.outcome !== 'no_response').length;
  const ratings = done.map((c) => c.rating).filter((r) => r >= 1);
  return {
    calls: calls.length, completed: done.length, failed: calls.filter((c) => c.status === 'failed').length,
    minutes: +(seconds / 60).toFixed(1), avgSeconds: done.length ? Math.round(seconds / done.length) : 0,
    connectRate: outbound.length ? +((connected / outbound.length) * 100).toFixed(1) : null,
    hotLeads: done.filter((c) => (c.score || 0) >= 70).length, escalations: done.filter((c) => c.needsHuman).length,
    optOuts: outcomes.opt_out || 0, openFollowUps: calls.filter((c) => c.followUp === 'open').length, csat: ratings.length ? +(ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(2) : null,
    outcomes, sentiment, byAgent, byDay,
  };
}

export async function clientStats(clientId, month = billing.monthKey()) {
  const calls = await db.list('calls', { where: { clientId, month } });
  return { clientId, month, ...summarise(calls), leads: await db.count('leads', { clientId }), invoice: await billing.computeInvoice(clientId, month) };
}

export async function overview(month = billing.monthKey()) {
  const clients = await listClients();
  const calls = await db.list('calls', { where: { month } });
  const today = ist().day;
  const p = await billing.portfolio(month);
  const perClient = clients.map((c) => {
    const mine = calls.filter((x) => x.clientId === c.id);
    const inv = p.invoices.find((i) => i.clientId === c.id);
    return { id: c.id, name: c.name, tier: c.tier, vertical: c.vertical, status: c.status, engine: c.engine, internal: !!c.internal, calls: mine.length, minutes: inv?.minutes ?? +(mine.reduce((s, x) => s + (x.seconds || 0), 0) / 60).toFixed(1), usagePct: inv?.usagePct ?? null, includedMinutes: inv?.includedMinutes ?? null, total: inv?.total ?? 0, marginPct: inv?.economics?.marginPct ?? null, lowMargin: !!inv?.economics?.lowMargin, invoiceStatus: inv?.status ?? null };
  });
  return {
    month, engines: engineStatus(), storage: db.kind,
    totals: { clients: clients.filter((c) => !c.internal && c.status !== 'churned').length, active: clients.filter((c) => c.status === 'active' && !c.internal).length, trial: clients.filter((c) => c.status === 'trial').length, mrr: p.mrr, arr: p.arr, billed: p.billed, outstanding: p.outstanding, monthlyProfit: p.monthlyProfit, callsToday: calls.filter((c) => c.day === today).length, ...summarise(calls) },
    clients: perClient, recentAlerts: alerts.slice(-10).reverse(),
    followUps: (await db.list('calls', { where: { followUp: 'open' }, limit: 25 })).map(({ transcript, extracted, ...c }) => ({ ...c, clientName: clients.find((x) => x.id === c.clientId)?.name || c.clientId })),
  };
}

// The evening summary: once a day, at seven in the evening India time, what the day's calls came to and who is still
// waiting. The own account's goes to the team like any alert; a client's goes to its own system as an event of type
// daily.summary, if it has given an address. A client that does not want it sets dailySummary to false.
import { db } from '../db/index.js';
import { ist } from './compliance.js';
import { listClients } from './clients.js';
import { HOT_SCORES } from './stats.js';
import { queueClientEvent, eventIdOf } from './outbox.js';
import { dailySummary } from './alerts.js';
import { notifyTeam } from '../integrations/notify.js';
import { log, maskPhone } from '../util/log.js';

const FROM_HOUR = 19, SHOWN = 5;
const sum = (list) => list.reduce((a, b) => a + b, 0);
const dayName = (iso) => new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' });

// Counted inside the store. A dial nobody could confirm counts as not connected, as it does in the statistics.
async function dayCounts(clientId, day) {
  const done = { clientId, day, status: 'completed' };
  const [completed, voicemail, failed, unknown, doNotCall, hot, usage] = await Promise.all([
    db.count('calls', done), db.count('calls', { ...done, direction: 'outbound', outcome: 'no_response' }), db.count('calls', { ...done, status: 'failed' }), db.count('calls', { ...done, status: 'unknown' }), db.count('calls', { ...done, outcome: 'opt_out' }),
    Promise.all(HOT_SCORES.map((score) => db.count('calls', { ...done, score }))), db.list('usage', { where: { clientId, day } }),
  ]);
  // A call of ours that only reached a voicemail, or nobody who spoke, was not answered.
  return { answered: completed - voicemail, notConnected: failed + unknown + voicemail, hotLeads: sum(hot), doNotCall, seconds: sum(usage.map((r) => r.seconds || 0)) };
}
const inMinutes = ({ seconds, ...counts }) => ({ ...counts, minutes: Math.round(seconds / 60) });
const jobId = (clientId, day) => `daily-summary:${clientId}:${day}`;
// People ring after seven too. Those calls were in no summary yet, so yesterday is counted again and what came on top of
// the figures that were sent then is told today. -> null when there was nothing more
async function afterLastSummary(clientId, now) {
  const { day } = ist(new Date(now.getTime() - 86400000)), told = (await db.get('jobs', jobId(clientId, day)))?.told;
  if (!told) return null;
  const all = await dayCounts(clientId, day), more = Object.fromEntries(Object.keys(all).map((k) => [k, Math.max(0, all[k] - told[k])]));
  return more.answered || more.notConnected ? inMinutes(more) : null;
}

// Only the few calls that are named are read.
async function dayFigures(clientId, now) {
  const { day } = ist(now), open = { clientId, followUp: 'open' };
  const [counts, late, openCallbacks, waiting] = await Promise.all([
    dayCounts(clientId, day), afterLastSummary(clientId, now), db.count('calls', open), db.list('calls', { where: open, sort: 'endedAt', dir: 'asc', limit: SHOWN }),
  ]);
  const s = {
    day, ...inMinutes(counts), afterLastSummary: late, openCallbacks,
    // The summary travels further than an alert does, so it shows enough of a number to recognise it, not all of it.
    oldest: waiting.map((c) => ({ number: maskPhone(c.customer || c.to || ''), since: dayName(c.endedAt || c.at), reason: c.followUpReason || 'Callback needed' })),
  };
  return { counts, s };
}

let doneOn = null; // the day this copy has finished with: saves looking again on every pass until midnight
let waitUntil = 0; // after a summary that reached nobody: tried again an hour later, not on every pass
export async function dailySummaries(now = new Date()) {
  const { hour, day } = ist(now);
  if (hour < FROM_HOUR || doneOn === day || (now.getTime() < waitUntil && now.getTime() > waitUntil - 3600000)) return 0;
  let sent = 0, failed = 0;
  for (const c of await listClients()) {
    if (c.dailySummary === false || c.status === 'churned' || !(c.internal || c.webhookUrl)) continue;
    try {
      const { counts, s } = await dayFigures(c.id, now);
      // One record per client and day, so it goes out once, also with two copies of the service or after a restart.
      if (!(await db.insert('jobs', jobId(c.id, day), { clientId: c.id, at: now.toISOString(), told: counts }))) continue;
      if (!s.answered && !s.notConnected && !s.afterLastSummary && !s.openCallbacks) continue; // nothing happened and nobody waits: no message
      const text = dailySummary({ client: c, s });
      if (c.internal) {
        const r = await notifyTeam(text, { clientId: c.id });
        if (r.failed.length && !r.delivered.length) { await db.del('jobs', jobId(c.id, day)); waitUntil = now.getTime() + 3600000; failed++; continue; } // nobody got it
      }
      else queueClientEvent(c, 'daily.summary', { ...s, text }, { id: eventIdOf('daily.summary', c.id, day) });
      sent++;
    } catch (e) { failed++; log.error('digest', 'the daily summary failed', { clientId: c.id, error: e.message }); }
  }
  if (!failed) doneOn = day;
  return sent;
}

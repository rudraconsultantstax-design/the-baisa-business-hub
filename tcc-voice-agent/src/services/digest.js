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

// Counted inside the store; only the few calls that are named are read. A dial nobody could confirm counts as not connected,
// as it does in the statistics.
export async function dayFigures(clientId, now = new Date()) {
  const { day } = ist(now), done = { clientId, day, status: 'completed' }, open = { clientId, followUp: 'open' };
  const [answered, failed, unknown, doNotCall, hot, usage, openCallbacks, waiting] = await Promise.all([
    db.count('calls', done), db.count('calls', { ...done, status: 'failed' }), db.count('calls', { ...done, status: 'unknown' }), db.count('calls', { ...done, outcome: 'opt_out' }),
    Promise.all(HOT_SCORES.map((score) => db.count('calls', { ...done, score }))), db.list('usage', { where: { clientId, day } }),
    db.count('calls', open), db.list('calls', { where: open, sort: 'endedAt', dir: 'asc', limit: SHOWN }),
  ]);
  return {
    day, answered, notConnected: failed + unknown, hotLeads: sum(hot), doNotCall, minutes: Math.round(sum(usage.map((r) => r.seconds || 0)) / 60), openCallbacks,
    // The summary travels further than an alert does, so it shows enough of a number to recognise it, not all of it.
    oldest: waiting.map((c) => ({ number: maskPhone(c.customer || c.to || ''), since: dayName(c.endedAt || c.at), reason: c.followUpReason || 'Callback needed' })),
  };
}

let doneOn = null; // the day this copy has finished with: saves looking again on every pass until midnight
export async function dailySummaries(now = new Date()) {
  const { hour, day } = ist(now);
  if (hour < FROM_HOUR || doneOn === day) return 0;
  let sent = 0, failed = 0;
  for (const c of await listClients()) {
    if (c.dailySummary === false || c.status === 'churned' || !(c.internal || c.webhookUrl)) continue;
    try {
      const s = await dayFigures(c.id, now);
      // One record per client and day, so it goes out once, also with two copies of the service or after a restart.
      if (!(await db.insert('jobs', `daily-summary:${c.id}:${day}`, { clientId: c.id, at: now.toISOString() }))) continue;
      if (!s.answered && !s.notConnected && !s.openCallbacks) continue; // nothing happened and nobody waits: no message
      const text = dailySummary({ client: c, s });
      if (c.internal) await notifyTeam(text, { clientId: c.id });
      else queueClientEvent(c, 'daily.summary', { ...s, text }, { id: eventIdOf('daily.summary', c.id, day) });
      sent++;
    } catch (e) { failed++; log.error('digest', 'the daily summary failed', { clientId: c.id, error: e.message }); }
  }
  if (!failed) doneOn = day;
  return sent;
}

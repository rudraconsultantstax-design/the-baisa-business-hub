// In-process scheduler: campaign dialer (every 30s), retention purge (hourly), month-end invoicing (1st, IST).
// Single-instance by design; a db marker makes the month-end job safe across restarts.
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { ist } from './compliance.js';
import * as campaigns from './campaigns.js';
import { placeCall } from './calls.js';
import { purgeExpired } from './privacy.js';
import { finalizeAll, monthKey } from './billing.js';
import { prevMonth, inr } from '../util/money.js';
import { notifyTeam } from '../integrations/notify.js';
import { log } from '../util/log.js';

const TICK_SECONDS = 30;
let timer = null, busy = false, lastHourly = 0;

export async function runOnce(now = new Date()) {
  const out = { campaigns: await campaigns.tick({ placeCall, now, tickSeconds: TICK_SECONDS }) };
  if (now.getTime() - lastHourly > 3600000) {
    lastHourly = now.getTime();
    out.purge = await purgeExpired(now);
    if (cfg.autoInvoice && ist(now).dom === 1) {
      const month = prevMonth(monthKey(now));
      if (await db.insert('jobs', `invoice-run:${month}`, { at: now.toISOString() })) {
        const invs = (await finalizeAll(month, { actor: 'scheduler', now })).filter((i) => i.number && !i.alreadyFinalized);
        out.invoiced = invs.length;
        if (invs.length) await notifyTeam(`Month-end billing for ${month}: ${invs.length} invoice(s) issued, total ${inr(invs.reduce((s, i) => s + i.total, 0))}.`, { month });
      }
    }
  }
  return out;
}

export function start() {
  if (timer || !cfg.schedulerEnabled) return false;
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await runOnce(); } catch (e) { log.error('scheduler', 'tick failed', { error: e.message }); } finally { busy = false; }
  }, TICK_SECONDS * 1000);
  timer.unref();
  return true;
}
export function stop() { if (timer) clearInterval(timer); timer = null; }

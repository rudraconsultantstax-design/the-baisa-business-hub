// The monthly report of one client: the page in the portal and in the console, and "Send now". Mounted under /api/v1.
import { Router } from 'express';
import { wrap } from '../middleware.js';
import { ValidationError } from '../services/clients.js';
import * as billing from '../services/billing.js';
import { monthReport, reportState, sendReport } from '../services/report.js';
import { canMessage, noticePhone } from '../integrations/client-message.js';
import { audit } from '../services/audit.js';
import { ist } from '../services/compliance.js';
import { maskPhone } from '../util/log.js';

export const reportApi = Router();
const PER_DAY = 3, used = new Map(); // by client, for today only; a restart gives everybody a fresh day
const allowed = (id) => { const day = ist().day, u = used.get(id); if (u?.day !== day) used.set(id, { day, n: 1 }); else if (u.n >= PER_DAY) return false; else u.n++; return true; };
const monthOf = (v) => { const now = billing.monthKey(), m = v === undefined || v === '' ? now : v; if (!billing.isMonth(m)) throw new ValidationError('Send the month as YYYY-MM, for example 2026-12.'); if (m > now) throw new ValidationError('That month has not started yet.'); return m; };

reportApi.get('/report', wrap(async (req, res) => {
  const month = monthOf(req.query.month), c = req.client;
  res.json({ ok: true, report: await monthReport(c, month), sent: await reportState(c.id, month), monthly: { on: c.monthlyReport !== false, to: c.internal ? 'team' : maskPhone(noticePhone(c) || '') || null, ready: !!c.internal || canMessage('monthly_report'), noticesReady: !!c.internal || canMessage('new_appointment'), callsReady: !!c.internal || canMessage('caller_waiting') } });
}));
reportApi.post('/report/send', wrap(async (req, res) => {
  const month = monthOf(req.body?.month), c = req.client;
  if (!c.internal && !noticePhone(c)) throw new ValidationError('Enter the WhatsApp number for the report first.');
  if (!c.internal && !canMessage('monthly_report')) throw new ValidationError(req.isAdmin ? 'WhatsApp messages to clients are not set up yet: set CLIENT_MESSAGE_URL, or INTERAKT_TPL_CLIENT_REPORT with an Interakt key.' : 'Sending by WhatsApp is not switched on yet. Please ask us to switch it on.');
  if (!allowed(c.id)) return res.status(429).json({ ok: false, error: `A report can be sent ${PER_DAY} times a day. You can send it again tomorrow.` });
  const r = await sendReport(c, month);
  await audit(req.actor, 'report.send', c.id, { month, state: r.state });
  const note = { sent: c.internal ? 'Sent to your team.' : `Sent to ${r.to}.`, dry: r.detail }[r.state];
  return res.status(200).json({ ok: r.state === 'sent' || r.state === 'dry', state: r.state, ...(note ? { note } : { error: `Not sent. ${r.detail || ''}`.trim() }) });
}));

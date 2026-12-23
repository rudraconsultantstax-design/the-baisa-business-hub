// Team escalation (hot lead / needs human / opt-out / usage alerts). Slack webhook and/or a WhatsApp
// template to the on-call number. Never throws — alerting must not break call processing.
import { cfg } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { sendTemplate } from './interakt.js';
import { log } from '../util/log.js';

export const sent = []; // last few alerts, visible in tests and on /api/admin/overview

export async function notifyTeam(message, meta = {}) {
  sent.push({ message, meta, at: new Date().toISOString() });
  if (sent.length > 50) sent.shift();
  log.info('notify', message, meta);
  if (cfg.dryRun) return { logged: true };
  const out = {};
  if (cfg.slackWebhook) {
    try { await httpJson(cfg.slackWebhook, { method: 'POST', label: 'slack', retries: 1, body: { text: `🔔 ${String(message).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}` } }); out.slack = true; }
    catch (e) { log.error('notify', 'slack failed', { error: e.message }); }
  }
  const tpl = process.env.INTERAKT_TPL_TEAM_ALERT;
  if (cfg.escalationWhatsapp && tpl) {
    try { await sendTemplate({ phone: cfg.escalationWhatsapp, templateName: tpl, bodyValues: [String(message).slice(0, 900)] }); out.whatsapp = true; }
    catch (e) { log.error('notify', 'whatsapp failed', { error: e.message }); }
  }
  return out;
}

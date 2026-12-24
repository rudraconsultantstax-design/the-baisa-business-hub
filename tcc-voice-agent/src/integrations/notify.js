// Team escalation (hot lead / needs human / opt-out / usage alerts). Slack webhook and/or a WhatsApp
// template to the on-call number. Never throws — alerting must not break call processing.
import { cfg, envStr } from '../config/env.js';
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
    // idempotent: a repeated alert is harmless, a lost one is not. A failure is logged by host only (the link is a secret).
    try { await httpJson(cfg.slackWebhook, { method: 'POST', label: 'slack', retries: 1, idempotent: true, body: { text: `🔔 ${String(message).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}` } }); out.slack = true; }
    catch (e) { log.error('notify', 'slack failed', { error: e.message }); }
  }
  const tpl = envStr('INTERAKT_TPL_TEAM_ALERT').trim();
  if (cfg.escalationWhatsapp && tpl) {
    try { await sendTemplate({ phone: cfg.escalationWhatsapp, templateName: tpl, bodyValues: [String(message).slice(0, 900)] }); out.whatsapp = true; }
    catch (e) { log.error('notify', 'whatsapp failed', { error: e.message }); }
  }
  return out;
}

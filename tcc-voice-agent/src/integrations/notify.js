// Team alerts (hot lead / needs a person / do-not-call request / something to put right), to every channel that is
// set up: Slack, WhatsApp through Interakt, any web address of yours (n8n, Make, a chat bot) and Telegram.
// Never throws — alerting must not break call processing. Each channel is tried on its own, all at the same time
// and each for a few seconds only, so one that hangs or is misconfigured holds up neither the others nor the call.
import { cfg, envStr } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { hmac } from '../util/ids.js';
import { db } from '../db/index.js';
import { sendTemplate } from './interakt.js';
import { log } from '../util/log.js';

export const sent = []; // last few alerts, visible in tests and on /api/admin/overview

const WAIT_MS = 6000;
// A repeated alert is harmless, a lost one is not: one more try when the first did not get through. It is never sent on
// to another address: on the way there a POST turns into a GET without the message, and the answer still says OK.
const post = (url, label, body, headers) => httpJson(url, { method: 'POST', label, headers, body, timeoutMs: WAIT_MS, retries: 1, idempotent: true, redirect: 'manual' });
const plain = (message) => Object.assign(new Error(message), { plain: true });

// Never through the middle of a character: half of an emoji makes the whole message invalid.
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : s);
// What a channel that has no layout of its own is sent: the message, who and what it is about, and where to look.
export function alertText(message, { name, summary } = {}) {
  const line = (label, v, max) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s ? `${label}: ${cut(s, max)}` : ''; };
  return [cut(String(message), 2500), line('Name', name, 120), line('Summary', summary, 900), `Console: ${cfg.publicBaseUrl}/admin`].filter(Boolean).join('\n');
}

const waTemplate = () => envStr('INTERAKT_TPL_TEAM_ALERT').trim();
// label: how the channel is named to a person. on: it is set up. hint: what to do about an answer that says no.
const CHANNELS = {
  slack: {
    label: 'Slack', on: () => !!cfg.slackWebhook,
    send: ({ message }) => post(cfg.slackWebhook, 'slack', { text: `🔔 ${String(message).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}` }),
    hint: () => 'Make a new webhook link in Slack and set it as SLACK_WEBHOOK_URL.',
  },
  whatsapp: {
    label: 'WhatsApp', on: () => !!(cfg.escalationWhatsapp && waTemplate()),
    async send({ message, test }) {
      if (!cfg.interaktKey) throw plain('WhatsApp was not used: INTERAKT_API_KEY is not set.');
      const r = await sendTemplate({ phone: cfg.escalationWhatsapp, templateName: waTemplate(), bodyValues: [cut(String(message), 900)], timeoutMs: WAIT_MS, evenInDryRun: test });
      if (r?.skipped) throw plain(`WhatsApp was not used: ${r.skipped}. Check ESCALATION_WHATSAPP.`);
    },
    hint: () => 'Check INTERAKT_API_KEY, and that the template named in INTERAKT_TPL_TEAM_ALERT is approved.',
  },
  webhook: {
    label: 'Your alert address', on: () => !!cfg.alertUrl,
    async send({ text, meta, at }) {
      if (!/^https?:\/\//i.test(cfg.alertUrl)) throw plain('Your alert address was not used: TEAM_ALERT_URL has to start with https://.');
      if (/[^\x20-\x7e]/.test(cfg.alertKey)) throw plain('Your alert address was not used: TEAM_ALERT_KEY may hold only English letters, digits and signs, on one line. Set another key, the same on both sides.');
      const { clientId = null, callId = null, name = null, summary = null, practice = false } = meta;
      const body = JSON.stringify({ text, clientId, callId, name: name || null, summary: summary || null, practice: !!practice, at }); // signed exactly as it is sent
      try { await post(cfg.alertUrl, 'alert address', body, cfg.alertKey ? { Authorization: `Bearer ${cfg.alertKey}`, 'X-TCC-Signature': `sha256=${hmac(cfg.alertKey, body)}` } : {}); }
      catch (e) {
        if (!(e?.status >= 300 && e.status < 400)) throw e;
        // "The reply is over there": Google's script addresses say this after they have taken the message.
        if ([302, 303].includes(e.status) && /^https:/i.test(cfg.alertUrl)) return;
        throw plain('Your alert address passes on to another address, and the message got lost on the way. Set TEAM_ALERT_URL to the final address, which usually begins with https://.');
      }
    },
    hint: (s) => ([401, 403].includes(s) ? 'It did not accept TEAM_ALERT_KEY: use the same key on both sides.' : s === 404 ? 'Check TEAM_ALERT_URL, and that the workflow behind it is switched on.' : 'Look at the workflow behind that address.'),
  },
  telegram: {
    label: 'Telegram', on: () => !!(cfg.telegramToken && cfg.telegramChat),
    send({ text }) {
      if (!/^\d+:[\w-]+$/.test(cfg.telegramToken)) throw plain('Telegram was not used: TELEGRAM_BOT_TOKEN is not a bot token. Copy it again from @BotFather.');
      return post(`https://api.telegram.org/bot${cfg.telegramToken}/sendMessage`, 'telegram', { chat_id: cfg.telegramChat, text, disable_web_page_preview: true });
    },
    hint: (s) => ([401, 404].includes(s) ? 'The bot token is not accepted. Copy it again from @BotFather into TELEGRAM_BOT_TOKEN.' : 'Open the chat with your bot, press Start, and check TELEGRAM_CHAT_ID.'),
  },
};
export const channelLabel = (key) => CHANNELS[key]?.label || key;
export const channelsOn = () => Object.keys(CHANNELS).filter((k) => CHANNELS[k].on());
// Settings that are only half there, so the channel stays silent and nothing else would say why.
export function halfSet() {
  const out = [];
  if (cfg.telegramToken && !cfg.telegramChat) out.push('Telegram is not used yet: TELEGRAM_CHAT_ID is missing.');
  if (!cfg.telegramToken && cfg.telegramChat) out.push('Telegram is not used yet: TELEGRAM_BOT_TOKEN is missing.');
  if (cfg.alertKey && !cfg.alertUrl) out.push('Your alert address is not used yet: TEAM_ALERT_URL is missing.');
  return out;
}

// Why a channel failed, for a log line and for the person who pressed "send a test". Only ever a sentence from
// here: the web addresses used above are secrets themselves (the Telegram one holds the bot's token), and what the
// network layer or the other side says can repeat them.
function reason(ch, e) {
  if (e?.plain) return e.message;
  const s = Number(e?.status) || 0;
  if (s === 429) return `${ch.label} is getting too many messages right now. Try again in a minute.`;
  if (s >= 500) return `${ch.label} has a problem of its own right now (error ${s}). Try again later.`;
  if (s) return `${ch.label} did not take the message (error ${s}). ${ch.hint(s)}`;
  return e?.name === 'TimeoutError' ? `${ch.label} did not answer in time. Try again in a minute.` : `${ch.label} could not be reached from this server. Check the address in the settings and the server's internet connection.`;
}

// When each channel last worked, for the set-up checklist. Kept in storage, so a restart does not forget it.
export const lastDeliveries = async () => Object.fromEntries(await Promise.all(channelsOn().map(async (k) => [k, await db.get('jobs', `alerts:${k}`)])));
async function remember(channel, at, error) {
  try {
    const now = error ? { triedAt: at, error } : { triedAt: at, deliveredAt: at, error: null };
    if (!(await db.patch('jobs', `alerts:${channel}`, now))) await db.put('jobs', `alerts:${channel}`, { channel, ...now, at });
  } catch { /* storage trouble is reported by whatever needs it next */ }
}

// -> { delivered: ['telegram'], failed: [{ channel, label, error }] }; with `logged: true` in a dry run, where nothing
// is sent. `test` is a message that a person asked for on purpose: it goes out in a dry run as well.
export async function notifyTeam(message, meta = {}, { test = false } = {}) {
  const at = new Date().toISOString(), out = { delivered: [], failed: [] };
  sent.push({ message, meta, at });
  if (sent.length > 50) sent.shift();
  // That an alert went out, not what it said: names and wishes would stay in the log, where an erase request never comes.
  log.info('notify', 'team alert', { clientId: meta?.clientId, callId: meta?.callId, leadId: meta?.leadId, practice: meta?.practice });
  if (cfg.dryRun && !test) return { logged: true, ...out };
  const alert = { message, meta: meta || {}, at, test, text: alertText(message, meta || {}) };
  await Promise.all(channelsOn().map(async (key) => {
    // The TCC webhook feeds the Meta sender. Never also use the direct Interakt template.
    if (key === 'whatsapp' && meta?.clientId === 'tcc') return;
    const ch = CHANNELS[key];
    let error = null;
    try { await ch.send(alert); out.delivered.push(key); }
    catch (e) { error = reason(ch, e); out.failed.push({ channel: key, label: ch.label, error }); log.error('notify', `${key} failed`, { error }); }
    await remember(key, at, error);
  }));
  return out;
}

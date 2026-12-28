// A WhatsApp message to the client itself, the business that rents the assistant: its monthly report, each
// new appointment, and each caller who waits for an answer. It goes out from the reseller's own WhatsApp number, as an approved template, in one of two ways:
//   CLIENT_MESSAGE_URL  any address of the reseller's (an n8n or Make webhook) that sends it. It gets
//                       { kind, to, clientId, client, values, text } and answers { "ok": true } once the message is on its way,
//                       or { "ok": false, "error": "why" }.
//   Interakt            the templates named in INTERAKT_TPL_CLIENT_REPORT, _APPOINTMENT and _CALL.
// Never throws: the caller is told what became of it.
import { cfg, envStr } from '../config/env.js';
import { httpJson, neverSent } from '../util/http.js';
import { hmac } from '../util/ids.js';
import { sendTemplate } from './interakt.js';
import { log } from '../util/log.js';

export const KINDS = { monthly_report: 'INTERAKT_TPL_CLIENT_REPORT', new_appointment: 'INTERAKT_TPL_CLIENT_APPOINTMENT', caller_waiting: 'INTERAKT_TPL_CLIENT_CALL' };
const WAIT_MS = 45000; // a sender that waits to hear from WhatsApp whether the message arrived needs a while
const template = (kind) => envStr(KINDS[kind]).trim();
export const canMessage = (kind) => !!cfg.clientMessageUrl || !!(cfg.interaktKey && template(kind));
const INDIAN = /^\+91[1-9]\d{9}$/;
export const outbox = []; // the last few, for the tests

// What a template takes for a value: one line of text, never empty.
const value = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || '-';
export async function messageClient({ client, kind, to, values, text }) {
  if (!INDIAN.test(String(to || ''))) return { state: 'skipped', detail: 'There is no Indian phone number to send it to.' };
  if (client?.id === 'tcc' && !cfg.clientMessageUrl) return { state: 'skipped', detail: 'TCC requires the configured Meta message route.' };
  if (!canMessage(kind)) return { state: 'skipped', detail: 'WhatsApp messages to clients are not set up yet.' };
  const body = { kind, to, clientId: client.id, client: client.name, values: values.map(value), text };
  outbox.push(body); if (outbox.length > 50) outbox.shift();
  if (cfg.dryRun) return { state: 'dry', detail: 'This is a dry run, so nothing was sent.' };
  try {
    if (!cfg.clientMessageUrl) { const r = await sendTemplate({ phone: to, templateName: template(kind), bodyValues: body.values, timeoutMs: 15000 }); return r?.skipped ? { state: 'failed', detail: r.skipped } : { state: 'sent', detail: null }; }
    const raw = JSON.stringify(body), key = cfg.clientMessageKey;
    // Sent once: a second try after a slow answer could put the same message on somebody's phone twice.
    const r = await httpJson(cfg.clientMessageUrl, { method: 'POST', label: 'client messages', body: raw, timeoutMs: WAIT_MS, redirect: 'manual', headers: key ? { Authorization: `Bearer ${key}`, 'X-TCC-Signature': `sha256=${hmac(key, raw)}` } : {} });
    return r?.ok === true ? { state: 'sent', detail: null } : { state: 'failed', detail: value(r?.error || 'The address for client messages did not say that it was sent.') };
  } catch (e) {
    log.error('client-message', 'a message to a client was not sent', { clientId: client.id, kind, error: e.message });
    // `retry`: it certainly did not go out, so a later try cannot put it on a phone twice. That is so when the address
    // refused it (4xx) or was not up (503). Any other status can follow a message that is on its way already: a workflow
    // that fails in a later step answers 500, a proxy that gives up waiting 502 or 504, a Google script 302.
    const refused = e?.status === 503 || (e?.status >= 400 && e.status < 500 && e.status !== 408), unsure = 'so it is not certain that the message went out.';
    return { state: 'failed', retry: refused || neverSent(e), detail: e?.name === 'TimeoutError' ? `The address for client messages did not answer in time, ${unsure}` : e?.status ? `The address for client messages answered with error ${e.status}${refused ? '.' : `, ${unsure}`}` : 'The address for client messages could not be reached.' };
  }
}
// Where a client wants to be written to: the number it gave for this, or its contact number. Only an Indian one can be.
export const noticePhone = (client) => [client.noticePhone, client.phone].find((n) => INDIAN.test(String(n || ''))) || null;

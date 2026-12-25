// Interakt (WhatsApp Business API) — send an approved template after a call.
// Each reseller client can bring its own Interakt key (stored write-only); TCC's own key is the env default.
import { cfg, isDryRun } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { normalizePhone } from '../util/ids.js';
import { log } from '../util/log.js';

// `evenInDryRun` is for one message only: the test alert that the reseller asks for by hand (integrations/notify.js).
export async function sendTemplate({ phone, templateName, bodyValues = [], languageCode = 'en', apiKey, timeoutMs, evenInDryRun = false }) {
  if (!templateName) return { skipped: 'no template configured' };
  // Interakt takes the country code and the number apart. Guessing the split ("everything before the last
  // ten digits is the country code") is only reliably right for India: +65 9123 4567 would be sent to
  // +91 6591234567, a stranger. So only +91 numbers are sent; any other number is skipped and says why.
  const m = /^\+91(\d{10})$/.exec(normalizePhone(phone));
  if (!m) { log.warn('interakt', 'WhatsApp message not sent: not an Indian (+91) number', { template: templateName }); return { skipped: 'WhatsApp messages go to Indian (+91) numbers only' }; }
  const key = apiKey || cfg.interaktKey;
  if (evenInDryRun ? !key : isDryRun(key)) return { dryRun: true };
  // Sent once: a repeated POST after a slow or failed reply could deliver the same message twice.
  return httpJson(`${cfg.interaktBase}/v1/public/message/`, {
    method: 'POST', label: 'interakt', timeoutMs, headers: { Authorization: `Basic ${key}` },
    body: { countryCode: '+91', phoneNumber: m[1], type: 'Template', template: { name: templateName, languageCode, bodyValues } },
  });
}

// Interakt (WhatsApp Business API) — send an approved template after a call.
// Each reseller client can bring its own Interakt key (stored write-only); TCC's own key is the env default.
import { cfg, isDryRun } from '../config/env.js';
import { httpJson } from '../util/http.js';

export async function sendTemplate({ phone, templateName, bodyValues = [], languageCode = 'en', apiKey }) {
  if (!templateName) return { skipped: 'no template configured' };
  const key = apiKey || cfg.interaktKey;
  if (isDryRun(key)) return { dryRun: true };
  const digits = String(phone).replace(/[^\d]/g, '');
  const cc = digits.length > 10 ? digits.slice(0, digits.length - 10) : '91';
  return httpJson(`${cfg.interaktBase}/v1/public/message/`, {
    method: 'POST', label: 'interakt', headers: { Authorization: `Basic ${key}` },
    body: { countryCode: `+${cc}`, phoneNumber: digits.slice(-10), type: 'Template', template: { name: templateName, languageCode, bodyValues } },
  });
}

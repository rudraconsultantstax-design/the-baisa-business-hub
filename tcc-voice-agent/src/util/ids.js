import crypto from 'node:crypto';

export const newId = (prefix = 'id') => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const hmac = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  if (x.length !== y.length) { crypto.timingSafeEqual(x, x); return false; }
  return crypto.timingSafeEqual(x, y);
}

// Client API keys look like  tcck_<32 url-safe chars>. Only the sha256 is ever stored.
export const newApiKey = () => 'tcck_' + crypto.randomBytes(24).toString('base64url');

// "+91 98123-00011" / "9812300011" / "919812300011" -> "+919812300011" (assumes India for 10-digit numbers)
export function normalizePhone(num, defaultCc = '91') {
  const d = String(num ?? '').replace(/[^\d]/g, '');
  if (!d) return '';
  if (d.length === 10) return `+${defaultCc}${d}`;
  if (d.length === 11 && d.startsWith('0')) return `+${defaultCc}${d.slice(1)}`;
  return `+${d}`;
}
export const isValidE164 = (n) => /^\+[1-9]\d{9,14}$/.test(String(n ?? ''));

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

// "+91 98123-00011" / "9812300011" / "09812300011" / "919812300011" / "(+91) 098123 00011" -> "+919812300011".
//   - A number written with a leading "+" is already complete: it is never given a second country code
//     ("+65 9123 4567" stays a Singapore number).
//   - Without a "+", only an Indian number is understood: ten digits, with or without the trunk 0 or a 91 in front.
//   - Anything else returns '' so the caller rejects it, instead of dialling a number nobody typed.
export function normalizePhone(num, defaultCc = '91') {
  const s = String(num ?? '').trim().replace(/\.0+$/, ''); // spreadsheets export 9812300011 as "9812300011.0"
  const d = s.replace(/[^\d]/g, '');
  if (!d) return '';
  const local = (n) => { n = n.replace(/^0+/, ''); return /^[1-9]\d{9}$/.test(n) ? `+${defaultCc}${n}` : ''; };
  if (/^[\s(]*\+/.test(s)) return d.startsWith(defaultCc) ? local(d.slice(defaultCc.length)) : `+${d}`;
  const n = d.replace(/^0+/, '');
  return local(n.length === 10 + defaultCc.length && n.startsWith(defaultCc) ? n.slice(defaultCc.length) : n);
}
export const isValidE164 = (n) => /^\+[1-9]\d{9,14}$/.test(String(n ?? ''));

// Money as printed on invoices and in the console: whole rupees stay whole (₹7,080), anything with
// paise always shows two digits (₹4,999.50, never ₹4,999.5), and the minus sign goes before the ₹.
const rupees = (n, minDigits) => {
  const v = Math.round((Number(n) || 0) * 100) / 100; // to the paisa; also turns -0.001 into 0
  const text = Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: minDigits ?? (Number.isInteger(v) ? 0 : 2), maximumFractionDigits: 2 });
  return (v < 0 ? '-' : '') + '₹' + text;
};
export const inr = (n) => rupees(n);
export const inr2 = (n) => rupees(n, 2);

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : ''));
const three = (n) => (n >= 100 ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' + two(n % 100) : '') : two(n));

// Indian numbering (lakh / crore), as printed on GST invoices: 27435 -> "Rupees Twenty Seven Thousand Four Hundred Thirty Five Only"
export function rupeesInWords(amount) {
  let n = Math.round(Number(amount) || 0);
  if (n === 0) return 'Rupees Zero Only';
  const parts = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thousand = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push(three(crore) + ' Crore');
  if (lakh) parts.push(two(lakh) + ' Lakh');
  if (thousand) parts.push(two(thousand) + ' Thousand');
  if (n) parts.push(three(n));
  return 'Rupees ' + parts.join(' ') + ' Only';
}

// Indian financial year of a "YYYY-MM" month: 2026-07 -> "26-27", 2027-02 -> "26-27"
export function fyOf(month) {
  const [y, m] = String(month).split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}
export function prevMonth(month) {
  const [y, m] = String(month).split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}
export function nextMonth(month) {
  const [y, m] = String(month).split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// "2026-07" -> "July 2026"; "2026-08-01" -> "01 Aug 2026". Anything else is returned as it came.
export const monthLabel = (month) => { const [y, m] = String(month || '').split('-').map(Number); return MONTHS[m - 1] && y ? `${MONTHS[m - 1]} ${y}` : String(month || ''); };
export const dayLabel = (day) => { const [y, m, d] = String(day || '').split('-'); return MONTHS[Number(m) - 1] && y && d ? `${d} ${MONTHS[Number(m) - 1].slice(0, 3)} ${y}` : String(day || ''); };

// GST state codes: the first two digits of every GSTIN, and how the place of supply is printed.
export const GST_STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
  '08': 'Rajasthan', '09': 'Uttar Pradesh', 10: 'Bihar', 11: 'Sikkim', 12: 'Arunachal Pradesh', 13: 'Nagaland', 14: 'Manipur', 15: 'Mizoram',
  16: 'Tripura', 17: 'Meghalaya', 18: 'Assam', 19: 'West Bengal', 20: 'Jharkhand', 21: 'Odisha', 22: 'Chhattisgarh', 23: 'Madhya Pradesh',
  24: 'Gujarat', 25: 'Daman and Diu', 26: 'Dadra and Nagar Haveli and Daman and Diu', 27: 'Maharashtra', 28: 'Andhra Pradesh (before 2014)',
  29: 'Karnataka', 30: 'Goa', 31: 'Lakshadweep', 32: 'Kerala', 33: 'Tamil Nadu', 34: 'Puducherry', 35: 'Andaman and Nicobar Islands',
  36: 'Telangana', 37: 'Andhra Pradesh', 38: 'Ladakh', 97: 'Other Territory', 99: 'Centre Jurisdiction',
};
export const stateName = (code) => GST_STATES[String(code ?? '')] || null;
// "Maharashtra (27)", or just the code when it is not one we know.
export const stateLabel = (code, name = stateName(code)) => (name ? `${name} (${code})` : String(code ?? ''));

// ---- GSTIN: one check for a client's GSTIN and for the seller's own ----
// 01 to 38 are the states and union territories. Beyond them GST uses only 97 (other territory) and 99 (centre jurisdiction).
export const isGstStateCode = (s) => /^\d{2}$/.test(String(s)) && ((+s >= 1 && +s <= 38) || s === '97' || s === '99');
// State code, the holder's PAN, a registration number (1-9, then A-Z), a fixed Z, and a check character.
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[\dA-Z]$/;
// The 15th character of a GSTIN is a check over the first 14 (base 36, weights 1,2,1,2…). It catches a mistyped
// character and most swapped pairs, which is how a wrong GSTIN usually ends up on an invoice.
const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstinCheckChar(gstin) {
  let sum = 0;
  for (let i = 0; i < 14; i++) { const p = GST_CHARS.indexOf(gstin[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return GST_CHARS[(36 - (sum % 36)) % 36];
}
// What is wrong with a GSTIN: 'form', 'state' or 'check'; null when it is fine.
export function gstinFault(value) {
  const g = String(value ?? '').toUpperCase().replace(/\s+/g, '');
  if (!GSTIN_RE.test(g)) return 'form';
  if (!isGstStateCode(g.slice(0, 2))) return 'state';
  return gstinCheckChar(g) === g[14] ? null : 'check';
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

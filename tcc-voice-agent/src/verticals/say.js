// The blanks of a script (name, time, date, amount), brought into the form they are spoken in. Lists come from a shop owner's
// own sheet: "4 pm", "16:00", "Rs 1,499/-", "2026-12-28". Put into "{time} बजे" or "{amount} रुपये" as they are, the
// first sentence the customer hears is broken. What is not recognised stays as it was written.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PART = { hi: ['रात', 'सुबह', 'दोपहर', 'शाम'], roman: ['raat', 'subah', 'dopahar', 'shaam'] };
const HALF = { hi: { q: 'सवा', h: 'साढ़े', t: 'पौने', 1: 'डेढ़', 2: 'ढाई' }, roman: { q: 'sawa', h: 'saadhe', t: 'paune', 1: 'dedh', 2: 'dhaai' } };

// The part of the day as a sheet in Hindi has it: "शाम 4 बजे", "4 baje shaam".
const SAID = [/(?:रात|raat|night)/i, /(?:सुबह|subah|morning)/i, /(?:दोपहर|dopahar|dopeher|afternoon)/i, /(?:शाम|shaam|sham|evening)/i];
const SAID_ANY = new RegExp(SAID.map((r) => r.source).join('|'), 'i');
function time(written, lang) {
  const raw = written.replace(/\s*\b(?:IST|hrs?|hours)\b\.?$/i, '').trim();
  if (SAID_ANY.test(raw)) { // it says so itself: only the clock is brought into form
    const part = SAID.findIndex((r) => r.test(raw)), clock = time(raw.replace(SAID_ANY, ' ').replace(/\s+/g, ' ').trim(), lang).replace(SAID_ANY, '').replace(/\b[ap]m$/, '').trim();
    if (!/^(?:सवा|साढ़े|पौने|sawa|saadhe|paune)?\s*\d[\d:]*$|^(?:डेढ़|ढाई|dedh|dhaai)$/.test(clock)) return raw.replace(/\s*(?:बजे|baje|bje)\s*$/i, '').trim();
    return lang === 'english' ? `${clock} ${part === 1 ? 'am' : 'pm'}` : `${PART[lang][part]} ${clock}`;
  }
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?\s*(?:baje|bje|बजे|o'?clock)?$/i.exec(raw);
  if (!m) return raw.replace(/\s*(?:बजे|baje|bje|o'?clock)\s*$/i, '').trim(); // the script says "बजे" after it
  let h = Number(m[1]); const min = Number(m[2] || 0), half = (m[3] || '')[0]?.toLowerCase();
  if (h > 24 || min > 59 || (half && (h < 1 || h > 12))) return raw;
  if (half) h = (h % 12) + (half === 'p' ? 12 : 0);
  // "4" and "4:30" without am or pm: nobody can tell, so the part of the day is left out.
  const known = !!half || h > 12 || /^0\d:/.test(raw) || (m[2] && h >= 8);
  const h12 = h % 12 || 12, digits = min ? `${h12}:${String(min).padStart(2, '0')}` : String(h12);
  if (lang === 'english') return known ? `${digits} ${h % 24 >= 12 ? 'pm' : 'am'}` : digits;
  const w = HALF[lang], next = (h12 % 12) + 1;
  const clock = min === 0 ? String(h12) : min === 15 ? `${w.q} ${h12}` : min === 30 ? w[h12] || `${w.h} ${h12}` : min === 45 ? `${w.t} ${next}` : digits;
  return known ? `${PART[lang][h < 4 || h >= 20 ? 0 : h < 12 ? 1 : h < 16 ? 2 : 3]} ${clock}` : clock;
}

const byName = (word) => MONTHS.findIndex((m) => m.toLowerCase().startsWith(word.toLowerCase().slice(0, 3))) + 1;
const MONTH_WORD = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?', YEAR = "(?:[\\s,'-]*(?:\\d{4}|\\d{2}))?";
const DAY_FIRST = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*${MONTH_WORD}${YEAR}$`, 'i'), MONTH_FIRST = new RegExp(`^${MONTH_WORD}[\\s-]*(\\d{1,2})(?:st|nd|rd|th)?(?:[\\s,]+\\d{4})?$`, 'i');
function date(raw) {
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw), dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](?:\d{4}|\d{2})$/.exec(raw); // in India the day comes first
  const words = DAY_FIRST.exec(raw), turned = MONTH_FIRST.exec(raw); // "31 dec", "25 DEC 2026", "Dec 31, 2026"
  const [d, mo] = iso ? [Number(iso[3]), Number(iso[2])] : dmy ? [Number(dmy[1]), Number(dmy[2])] : words ? [Number(words[1]), byName(words[2])] : turned ? [Number(turned[2]), byName(turned[1])] : [0, 0];
  return d >= 1 && d <= 31 && MONTHS[mo - 1] ? `${d} ${MONTHS[mo - 1]}` : raw;
}

// "PRASAD JI" in the list became "PRASAD JI जी" in the first sentence of a real call. The script says "जी" itself, and
// a voice may spell out what stands in capitals. "A K SHARMA" keeps its two letters, "ABC" stays "ABC".
const POLITE = /\s+(?:ji|jee|जी|sir|saab|sahab|साहब|madam|maam|ma'am|mam)\.?$/i;
const word = (w) => (/^[A-Z]{3,}$/.test(w) && /[^AEIOUY][AEIOUY]/.test(w) ? w[0] + w.slice(1).toLowerCase() : /^[a-z]{2,}$/.test(w) ? w[0].toUpperCase() + w.slice(1) : w);
function customerName(raw, lang) {
  let n = raw.replace(/\s+/g, ' ');
  if (lang !== 'english') n = n.replace(/^(?:mr|mrs|ms|miss)\b\.?\s*(?=\S)/i, '');
  while (POLITE.test(n)) n = n.replace(POLITE, '');
  return n.split(' ').map(word).join(' ');
}

// "gstr9" and "gstr 3b" are one word to a voice; "GSTR-9" is said letter by letter.
const returnType = (raw) => raw.replace(/\bgstr[\s-]*(\d{1,2}[a-c]?)\b/gi, (_, n) => `GSTR-${n.toUpperCase()}`).replace(/\b(?:gst|itr|tds|tcs|roc|epf|esic?|pf)\b/gi, (w) => w.toUpperCase());

const amount = (raw) => { const n = raw.replace(/^(?:rs\.?|inr|₹|रु\.?)\s*/i, '').replace(/\s*(?:\/-|rs\.?|rupees?|rupaye|rupay|रुपये|रुपए|रूपये)\s*$/i, '').trim(); return /\d/.test(n) ? n : raw; };

// "₹1,499" in the facts of a business is copied into the reply as it stands, and a voice may read the sign out or skip it.
// So the word stands where it is said: "₹46 lakh" is "46 lakh rupees", "Rs 16,000-22,000/-" is "16,000 to 22,000 rupees".
const NUMBER = '\\d+(?:,\\d+)*(?:\\.\\d+)?', UNIT = '(\\s?(?:lakhs?|lacs?|crores?|cr|thousand)\\b|[lk]\\b|\\s?(?:लाख|करोड़|हज़ार|हजार)(?![\\u0900-\\u097F]))?', SIGN = '(?:₹|\\b(?:Rs|INR)\\b\\.?)\\s?';
const PRICE = new RegExp(`${SIGN}(${NUMBER})${UNIT}(?:(?:-|–|\\s[-–]\\s(?=${SIGN}\\d))(?:${SIGN})?(${NUMBER})${UNIT})?(?:\\s?/-)?`, 'gi');
const inFull = (u) => (!u ? '' : /^l$/i.test(u) ? ' lakh' : /^k$/i.test(u) ? ' thousand' : /^\s?cr$/i.test(u) ? ' crore' : ` ${u.trim()}`);
export const inRupees = (text) => String(text).replace(PRICE, (_, from, unit, to, unit2) => `${from}${inFull(unit)}${to ? ` to ${to}${inFull(unit2)}` : ''} rupees`);

const FORM = { time, date, due_date: date, amount, customer_name: customerName, return_type: returnType };
/** `lang` is 'english', 'hi' (Devanagari, what is spoken) or 'roman' (the same in Latin letters, only shown). */
export const asSpoken = (vars, lang) => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, FORM[k] && String(v).trim() ? FORM[k](String(v).trim(), lang) : v]));

// What the script adds in brackets, so that the AI has nothing to work out: 1,00,000 is "1 lakh", and whether a due date is
// over or still to come. Told only as a rule, it said "was due" of a day three days ahead. The values themselves stay as they
// are, because a bill and a payment link are made from them.
const inPeople = (n, lang) => {
  const [lakh, thousand] = lang === 'english' ? ['lakh', 'thousand'] : ['लाख', 'हज़ार'];
  if (!Number.isInteger(n) || n < 1000 || n % 1000 || n >= 1e7) return '';
  const l = Math.floor(n / 1e5), t = (n % 1e5) / 1000;
  return [l && `${l} ${lakh}`, t && `${t} ${thousand}`].filter(Boolean).join(' ');
};
export function hints(vars, lang, now = new Date()) {
  const out = {};
  if (vars.amount !== undefined) {
    const said = inPeople(Number(amount(String(vars.amount).trim()).replace(/,/g, '')), lang);
    out.amount_hint = said ? ` (say "${said}")` : '';
  }
  if (vars.due_date !== undefined) {
    const raw = String(vars.due_date).trim(), m = /^(\d{1,2}) ([A-Z][a-z]+)$/.exec(date(raw)), year = Number(/(?:^|\D)(20\d{2})(?:\D|$)/.exec(raw)?.[1]) || 0;
    const ist = new Date(now.getTime() + 5.5 * 3600e3), today = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
    out.due_hint = '';
    if (m && MONTHS.includes(m[2])) {
      const at = (y) => Date.UTC(y, MONTHS.indexOf(m[2]), Number(m[1])), y = ist.getUTCFullYear();
      const day = year ? at(year) : [at(y - 1), at(y), at(y + 1)].sort((a, b) => Math.abs(a - today) - Math.abs(b - today))[0]; // no year written: the nearest one
      const over = day < today, en = over ? 'was due' : 'is due';
      out.due_hint = ` (${day === today ? 'today' : over ? 'over' : 'still to come'}: "${lang === 'english' ? en : over ? 'due था' : 'due है'}")`;
    }
  }
  return out;
}

// ---- what the diary answers during a call ----
// "10:45 am" for the booking, "सुबह पौने 11 बजे" for the ear. On the first real booking the assistant wrote "26 दिसंबर 11:00 बजे", and
// the voice read "two thousand eleven, zero zero". Both stand side by side in the lists; sentences that are to be said get the words alone.
const CLOCK = /\b(1[0-2]|[1-9]):([0-5]\d) (am|pm)\b/g;
function inWords(t, lang) {
  const [, h, min, half] = /^(\d+):(\d+) (am|pm)$/.exec(t);
  if (lang === 'english') return min === '00' ? `${h} ${half}` : t;
  if (Number(min) % 15 === 0) return `${time(t, 'hi')} बजे`;
  return `${time(`${h}:00 ${half}`, 'hi')} बजकर ${Number(min)} मिनट`;
}
const LISTS = new Set(['free', 'time', 'asked_for']);
export function diaryInWords(answer, lang, key = '') {
  if (typeof answer === 'string') return answer.replace(CLOCK, (t) => (LISTS.has(key) ? `${t} = ${inWords(t, lang)}` : inWords(t, lang)));
  if (Array.isArray(answer)) return answer.map((x) => diaryInWords(x, lang, key));
  return answer && typeof answer === 'object' ? Object.fromEntries(Object.entries(answer).map(([k, v]) => [k, diaryInWords(v, lang, k)])) : answer;
}

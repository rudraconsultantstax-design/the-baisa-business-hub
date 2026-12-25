// Days and times of the diary, always India time (UTC+5:30 all year round). A day is '2026-12-26', a time of day is
// the number of minutes since midnight, and only what is stored is a moment (UTC).
const OFFSET = 330 * 60000, DAY = 86400000;
const pad = (n) => String(n).padStart(2, '0');

export const dayOf = (date) => new Date(date.getTime() + OFFSET).toISOString().slice(0, 10);
export const minuteOf = (date) => { const d = new Date(date.getTime() + OFFSET); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
export const momentOf = (day, minute) => new Date(Date.parse(`${day}T00:00:00Z`) + minute * 60000 - OFFSET);
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const placeInWeek = (day) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
export const weekdayOf = (day) => WEEK[placeInWeek(day)];
export const weekdayName = (key) => NAMES[WEEK.indexOf(key)];

// How a day and a time are written for a person, and read out by the assistant.
export const sayDay = (day) => `${NAMES[placeInWeek(day)]} ${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;
export const sayMonth = (month) => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
export const sayTime = (m) => `${(Math.floor(m / 60) + 11) % 12 + 1}:${pad(m % 60)} ${m % 1440 < 720 ? 'am' : 'pm'}`;
// '16:30' <-> 990. The end of a day may be written 24:00.
export const hhmm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
export function fromHhmm(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(typeof s === 'string' ? s.trim() : '');
  const n = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  return m && Number(m[2]) < 60 && n <= 1440 ? n : null;
}

// ---- what an AI, or a person, wrote for a day or a time ----
const MONTH_NO = Object.fromEntries(MONTHS.flatMap((m, i) => [[m.toLowerCase(), i + 1], [m.slice(0, 3).toLowerCase(), i + 1]]));
const DAY_NO = Object.fromEntries(NAMES.flatMap((n, i) => [[n.toLowerCase(), i], [n.slice(0, 3).toLowerCase(), i]]));
Object.assign(DAY_NO, { tues: 1, thur: 3, thurs: 3, somvar: 0, somwar: 0, mangalvar: 1, mangalwar: 1, budhvar: 2, budhwar: 2, guruvar: 3, guruwar: 3, shukravar: 4, shukrawar: 4, shanivar: 5, shaniwar: 5, ravivar: 6, raviwar: 6, itvaar: 6, itwar: 6 });
Object.assign(MONTH_NO, { sept: 9 });
const digits = (s) => s.replace(/[०-९]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0x966 + 48));
const made = (y, m, d) => { const s = `${y}-${pad(m)}-${pad(d)}`; return isDay(s) ? s : null; };
// The assistant is asked for 2026-12-26 and nearly always sends that. What else it may send is understood where it can
// only mean one thing; anything else is null, and it is told how to write a day.
export function readDay(text, now = new Date()) {
  const today = dayOf(now), s = digits(String(text ?? '')).toLowerCase().replace(/(\d)(?:st|nd|rd|th)\b/g, '$1').replace(/[,\s]+/g, ' ').trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[t ])/.exec(s);
  if (m) return made(m[1], m[2], m[3]);
  if (/^(?:today|aaj|आज)$/.test(s)) return today;
  if (/^(?:tomorrow|kal|कल)$/.test(s)) return addDays(today, 1); // nobody books for yesterday
  if (/^(?:(?:the )?day after tomorrow|parso|parson|परसों)$/.test(s)) return addDays(today, 2);
  const year = Number(today.slice(0, 4));
  const near = (mo, d) => { const here = made(year, mo, d); return here && here >= today ? here : made(year + 1, mo, d); };
  m = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?$/.exec(s); // the Indian way round: day first
  if (m) return m[3] ? made(m[3], m[2], m[1]) : near(m[2], m[1]);
  const words = s.replace(/[^\p{L}\d ]/gu, ' ').split(' ').filter(Boolean);
  const month = words.map((w) => MONTH_NO[w]).find(Boolean), nums = words.filter((w) => /^\d+$/.test(w)).map(Number), y = nums.find((n) => n > 1999), d = nums.find((n) => n >= 1 && n <= 31);
  if (month && d) return y ? made(y, month, d) : near(month, d);
  const wd = words.map((w) => DAY_NO[w]).find((x) => x !== undefined);
  if (wd !== undefined && !nums.length) return addDays(today, (wd - placeInWeek(today) + 7) % 7);
  return null;
}
// -> minutes since midnight, or null. "4" or "4:30" without am or pm is taken the way the business is open: `open` is
// that day's list of [from, to] in minutes. Where that is not known (Cal.com), a time written with its minutes is taken as
// written, because the assistant is asked for 24-hour times, and a bare four is four in the afternoon.
export function readTime(text, open = []) {
  const s = digits(String(text ?? '')).toLowerCase().replace(/\d{4}-\d{1,2}-\d{1,2}[t ]*/, '').trim(); // a day in front of the time is no time
  const m = /(?:^|[^\d:.])(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*(am|pm|a\.m\.?|p\.m\.?)?(?![\d:])/.exec(s);
  if (!m) return /^(?:noon|12 noon)$/.test(s) ? 720 : null;
  let h = Number(m[1]); const min = Number(m[2] || 0), half = m[3]?.[0];
  if (h > 23 || min > 59 || (half && (h > 12 || h < 1))) return null;
  if (half) return (h % 12 + (half === 'p' ? 12 : 0)) * 60 + min;
  if (/\b(?:shaam|sham|evening|afternoon|dopahar|dopeher|raat|night)\b|शाम|दोपहर|रात/.test(s) && h < 12) h += 12;
  else if (h >= 1 && h < 12 && !/\b(?:morning|subah|savere)\b|सुबह/.test(s)) {
    const at = h * 60 + min, isOpen = (t) => open.some(([a, b]) => t >= a && t < b);
    if (!isOpen(at) && (isOpen(at + 720) || (!open.length && !m[2] && h < 8))) h += 12;
  }
  return h * 60 + min;
}
export const partOfDay = (text) => { const s = String(text ?? '').toLowerCase(); return /morning|subah|savere|सुबह/.test(s) ? 'morning' : /afternoon|dopahar|dopeher|दोपहर/.test(s) ? 'afternoon' : /evening|night|shaam|sham\b|raat|शाम|रात/.test(s) ? 'evening' : null; };
export const PARTS = { morning: [0, 720], afternoon: [720, 1020], evening: [1020, 1440] };

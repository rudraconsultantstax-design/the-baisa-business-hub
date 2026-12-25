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

// ---- when somebody wants to be rung again, in their own words ----
const COUNT = { ek: 1, one: 1, an: 1, a: 1, do: 2, two: 2, teen: 3, three: 3, chaar: 4, char: 4, four: 4, paanch: 5, panch: 5, five: 5, chhah: 6, chhe: 6, che: 6, chah: 6, six: 6, saat: 7, sat: 7, seven: 7, aath: 8, ath: 8, eight: 8, nau: 9, nine: 9, das: 10, ten: 10, gyarah: 11, gyaarah: 11, eleven: 11, barah: 12, baarah: 12, twelve: 12, pandrah: 15, fifteen: 15, bees: 20, twenty: 20, tees: 30, thirty: 30 };
const HI_COUNT = { एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, छः: 6, छे: 6, सात: 7, आठ: 8, नौ: 9, दस: 10, ग्यारह: 11, बारह: 12, पंद्रह: 15, पन्द्रह: 15, बीस: 20, तीस: 30 };
const USUAL = { morning: 660, afternoon: 870, evening: 1080 }; // "in the evening" is six
/** "this evening", "kal subah 11 baje", "after 6 pm", "in half an hour" -> the moment meant, or null when it is not clear. */
export function callbackMoment(text, now = new Date()) {
  const raw = digits(String(text ?? '')).toLowerCase().replace(/[^\p{L}\p{M}\d:. ]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!raw || /\b(?:before|pehle|not|never|any ?time|whenever|kabhi bhi)\b|पहले|कभी भी/.test(raw)) return null;
  const s = raw.split(' ').map((w) => HI_COUNT[w] ?? w).join(' '), later = (min) => new Date(now.getTime() + min * 60000);
  const n = (w) => (w === undefined ? 1 : /^\d+$/.test(w) ? Number(w) : COUNT[w]);
  if (/\bhalf an hour\b|aadh[ae] ghant|आध[ाे] घंट/.test(s)) return later(30);
  let m = /(?:^|\s)(\d{1,3}|[a-z]+)\s*(minutes?|mins?|मिनट|hours?|hrs?|ghant[ae]|घंट[ाे]|घण्ट[ाे])(?=\s|$)/.exec(s);
  if (m && n(m[1])) { const min = n(m[1]) * (/^m|मिनट/.test(m[2]) ? 1 : 60); return min <= 720 ? later(min) : null; }
  const today = dayOf(now), words = s.split(' ');
  m = /(?:^|\s)(\d{1,2}|[a-z]+) (?:days?|din|दिन)(?=\s|$)/.exec(s);
  if (m && n(m[1])) return n(m[1]) < 14 ? momentOf(addDays(today, n(m[1])), USUAL[partOfDay(s)] ?? USUAL.morning) : null;
  // The day: a word for it, a weekday, or a date. What names the day is taken out before the hour is read.
  let day = /\b(?:day after tomorrow|parso|parson)\b|परसों/.test(s) ? addDays(today, 2) : /\b(?:tomorrow|kal)\b|कल/.test(s) ? addDays(today, 1) : /\b(?:today|aaj|tonight)\b|आज/.test(s) ? today : null;
  const date = /\b(\d{1,2}) ([a-z]+)(?: (\d{4}))?\b|\b([a-z]+) (\d{1,2})(?: (\d{4}))?\b/g; let rest = s;
  for (const x of s.matchAll(date)) { const mo = x[2] || x[4]; if (MONTH_NO[mo]) { day = readDay(`${x[1] || x[5]} ${mo}${x[3] || x[6] ? ` ${x[3] || x[6]}` : ''}`, now); rest = rest.replace(x[0], ' '); break; } }
  rest = rest.replace(/\b\d{4}\b/g, ' ');
  const wd = words.map((w) => DAY_NO[w] ?? DAY_NO[{ सोमवार: 'somvar', मंगलवार: 'mangalvar', बुधवार: 'budhvar', गुरुवार: 'guruvar', शुक्रवार: 'shukravar', शनिवार: 'shanivar', रविवार: 'ravivar' }[w]]).find((x) => x !== undefined);
  if (!day && wd !== undefined) day = addDays(today, (wd - placeInWeek(today) + 7) % 7 || 7);
  const spoken = rest.split(' ').map((w) => (COUNT[w] && !/^(?:a|an|do)$/.test(w) ? COUNT[w] : w)).join(' ').replace(/(\d) (\d{2}) (?=am|pm)/, '$1:$2 ');
  const part = partOfDay(s), clock = readTime(spoken.replace(/(\d)\s*(?:बजे|baje|bje|o clock)/g, '$1'), [[540, 1260]]), minute = clock ?? (part ? USUAL[part] : null);
  if (minute === null && !day) return null;
  const at = (d) => momentOf(d, minute ?? USUAL.morning), soon = now.getTime() + 5 * 60000;
  const when = day ? at(day) : at(today).getTime() > soon ? at(today) : at(addDays(today, 1)); // an hour that is over today is meant for tomorrow
  return when.getTime() > soon && when.getTime() < now.getTime() + 14 * DAY ? when : null;
}

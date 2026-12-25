// The settings of a client's diary: whether the assistants book, when the business is open for appointments, how long
// one takes, and how many can run at the same time. Pure rules, no storage: the client record, the script of the
// assistants and the diary itself (services/diary.js) all read them from here.
//   { on, kind: 'own' | 'calcom', week: { mon: [['10:00','14:00'], ['17:00','21:00']], ..., sun: [] },
//     slotMinutes, capacity, noticeMinutes, daysAhead, meet: 'visit' | 'phone' | 'online',
//     calcomUser (the name of a public Cal.com page), calcomEventTypeId, calcomAsk (questions of its form), feedNo }
import { isDeepStrictEqual } from 'node:util';
import { WEEK, fromHhmm, hhmm, weekdayName, readTime } from '../util/clock.js';
import { pageName } from '../integrations/calcom.js';

export const KINDS = ['own', 'calcom'];
export const MEETS = ['visit', 'phone', 'online']; // how the two sides meet: the assistant says it when it books
export const DEFAULTS = { on: false, kind: 'own', week: Object.fromEntries(WEEK.map((d) => [d, d === 'sun' ? [] : [['10:00', '19:00']]])), slotMinutes: 30, capacity: 1, noticeMinutes: 60, daysAhead: 30, meet: 'visit', calcomUser: null, calcomEventTypeId: null, calcomAsk: [], calcomConfirm: false, feedNo: 1 };
const NUMBERS = {
  slotMinutes: [5, 240, 'The length of one appointment', 'minutes'], capacity: [1, 20, 'How many appointments can run at the same time', ''],
  noticeMinutes: [0, 10080, 'The shortest notice', 'minutes'], daysAhead: [1, 90, 'How far ahead can be booked', 'days'],
};
const RANGES = 4; // opening times in one day

// The assistants that make or move appointments. The others (a payment reminder, a rating) have no business in a diary.
export const BOOKING_AGENTS = ['receptionist', 'lead_qualify', 'reactivation', 'recall_reminder', 'appointment', 'site_visit'];
export const diaryOf = (client) => ({ ...DEFAULTS, ...(client?.diary || {}) });
// Looking into a diary during a call needs the engine's own tools, which only the Bolna assistants are given.
export const diaryOn = (client) => !!client?.diary?.on && client.engine !== 'elevenlabs';
export const booksFor = (client, agentKey) => diaryOn(client) && BOOKING_AGENTS.includes(agentKey);

// One day's opening times in minutes: [[600, 840], [1020, 1260]].
export const openOn = (settings, weekday) => (settings.week?.[weekday] || []).map(([a, b]) => [fromHhmm(a), fromHhmm(b)]);

function readWeek(week, bad) {
  if (!week || typeof week !== 'object' || Array.isArray(week)) bad('The opening times must name the days, for example {"mon": [["10:00", "14:00"], ["17:00", "21:00"]], "sun": []}.');
  const extra = Object.keys(week).find((k) => !WEEK.includes(k));
  if (extra) bad(`"${String(extra).slice(0, 20)}" is not a day of the week. Use ${WEEK.join(', ')}.`);
  return Object.fromEntries(WEEK.map((d) => {
    const list = week[d] ?? [], name = weekdayName(d);
    if (!Array.isArray(list) || list.length > RANGES) bad(`${name}: give up to ${RANGES} opening times, each as a start and an end.`);
    const ranges = list.map((r) => {
      const [a, b] = Array.isArray(r) && r.length === 2 ? r.map(fromHhmm) : [];
      if (a == null || b == null) bad(`${name}: write each opening time as a start and an end between 00:00 and 24:00, for example 10:00 and 19:00.`);
      if (a >= b) bad(`${name}: ${hhmm(a)} to ${hhmm(b)} ends before it starts. For a time past midnight, end this day at 24:00 and start the next one at 00:00.`);
      return [a, b];
    }).sort((x, y) => x[0] - y[0]);
    if (ranges.some((r, i) => i && r[0] < ranges[i - 1][1])) bad(`${name}: two of the opening times overlap.`);
    return [d, ranges.map((r) => r.map(hhmm))];
  }));
}

// What a request wants changed, on top of what is there. `bad` throws the client service's own kind of error.
export function normalizeDiary(input, cur, bad) {
  // Back to how it was before the diary. A calendar address that was given out does not come back to life with it.
  if (input === null) return cur ? { ...DEFAULTS, feedNo: (cur.feedNo || 1) + 1 } : null;
  if (typeof input !== 'object' || Array.isArray(input)) bad('The diary settings must be an object, for example {"on": true, "slotMinutes": 30}.');
  const s = { ...DEFAULTS, ...(cur || {}) };
  if (input.on !== undefined) { if (typeof input.on !== 'boolean') bad('diary.on must be true or false.'); s.on = input.on; }
  if (input.kind !== undefined) { if (!KINDS.includes(input.kind)) bad(`diary.kind must be one of: ${KINDS.join(', ')}.`); s.kind = input.kind; }
  if (input.meet !== undefined) { if (!MEETS.includes(input.meet)) bad(`diary.meet must be one of: ${MEETS.join(', ')}.`); s.meet = input.meet; }
  if (input.week !== undefined) s.week = readWeek(input.week, bad);
  for (const [k, [min, max, what, unit]] of Object.entries(NUMBERS)) {
    if (input[k] === undefined) continue;
    const v = typeof input[k] === 'string' && /^\d{1,6}$/.test(input[k].trim()) ? Number(input[k]) : input[k];
    if (!Number.isInteger(v) || v < min || v > max) bad(`${what} must be a whole number from ${min} to ${max}${unit ? ` ${unit}` : ''}.`);
    s[k] = v;
  }
  if (input.calcomEventTypeId !== undefined) {
    const v = input.calcomEventTypeId === null || input.calcomEventTypeId === '' ? null : Number(input.calcomEventTypeId);
    if (v !== null && !(Number.isInteger(v) && v > 0)) bad('The number of the Cal.com event type is a whole number. It is at the end of the event type\'s address in Cal.com.');
    s.calcomEventTypeId = v;
  }
  if (input.calcomUser !== undefined) {
    const v = input.calcomUser === null || input.calcomUser === '' ? null : pageName(input.calcomUser);
    if (input.calcomUser && !v) bad('That is not the address of a Cal.com page. It looks like cal.com/your-name.');
    s.calcomUser = v;
  }
  if (input.calcomConfirm !== undefined) s.calcomConfirm = input.calcomConfirm === true; // somebody still has to accept each booking in Cal.com
  if (input.calcomAsk !== undefined) s.calcomAsk = (Array.isArray(input.calcomAsk) ? input.calcomAsk : []).filter((x) => typeof x === 'string' && /^[\w.-]{1,80}$/.test(x)).slice(0, 10);
  const why = s.on ? cannotBook(s) : null;
  if (why) bad(why);
  return s;
}
// Why no appointment could ever be booked with these settings; null when one can.
export function cannotBook(s) {
  if (s.kind === 'calcom') return s.calcomEventTypeId ? null : 'Choose the Cal.com event type that callers are booked into, then switch the diary on.';
  return WEEK.some((d) => openOn(s, d).some(([a, b]) => b - a >= s.slotMinutes)) ? null : `The diary cannot be switched on: no opening time is long enough for one appointment of ${s.slotMinutes} minutes.`;
}

// ---- the opening hours line of the business facts, read as a week ----
// Used in two places: as a proposal on the settings page, so that nobody types their hours twice, and for the calls "while
// closed" in the monthly report. There nobody looks at it first, so it asks for `sure`: a line that leaves a day open
// is then not read at all. -> { mon: [['10:00','19:00']], ... } or null when the line cannot be read.
const DAY = '(mon|tues?|wed(?:nes)?|thur?s?|fri|sat(?:ur)?|sun)(?:day)?s?', AT = '(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm|a\\.m\\.?|p\\.m\\.?)?';
const PLACE = (w) => WEEK.indexOf(w.slice(0, 3));
const MARKS = [
  ['days', new RegExp(`\\b${DAY}(?:-${DAY})?\\b`, 'g'), (m) => { const a = PLACE(m[1]), b = m[2] ? PLACE(m[2]) : a, out = []; for (let i = a; ; i = (i + 1) % 7) { out.push(WEEK[i]); if (i === b) return out; } }],
  ['days', /\bweek ?days?\b/g, () => WEEK.slice(0, 5)], ['days', /\bweek ?ends?\b/g, () => WEEK.slice(5)],
  ['all', /\b(?:daily|every ?day|all days|all week|(?:7|seven) days|roz|rozana)\b/g], ['others', /\b(?:(?:all )?other days|rest(?: of the (?:week|days))?|remaining days)\b/g],
  ['closed', /\b(?:closed|off|holiday|band|except|excluding)\b/g], ['time', new RegExp(`(?<![\\d:.])${AT}-${AT}(?![\\d:])`, 'g')],
];
export function weekFromText(text, { sure = false } = {}) {
  const s = String(text ?? '').toLowerCase().replace(/[–—]/g, '-').replace(/\b(?:to|till|until|upto|up to|through|se)\b/g, '-').replace(/\s*-\s*/g, '-').replace(/&|\band\b/g, ',').replace(/\s+/g, ' ').trim();
  const marks = MARKS.flatMap(([kind, re, read]) => [...s.matchAll(re)].map((m) => ({ kind, at: m.index, end: m.index + m[0].length, word: m[0], m, days: read?.(m) }))).sort((a, b) => a.at - b.at)
    .filter((k, i, l) => !(i && k.at < l[i - 1].end)); // "all days" in "all other days"
  const between = (a, b) => s.slice(a ? a.end : 0, b.at), named = (k) => k && ['days', 'all', 'others'].includes(k.kind) && !k.used, off = new Set();
  if (/24\s*(?:x|\*|×)\s*7|24\s*(?:hours|hrs)|round the clock/.test(s)) return marks.some((k) => k.kind === 'time' || k.kind === 'closed') ? null : Object.fromEntries(WEEK.map((d) => [d, [['00:00', '24:00']]]));
  // "2nd Saturday closed": most Saturdays are open, so that is no closed day.
  for (const k of marks) if (k.kind === 'days' && /(?:\d(?:st|nd|rd|th)|first|second|third|fourth|last|alternate|every other)[ ,\d a-z]{0,12}$/.test(s.slice(Math.max(0, k.at - 24), k.at))) k.some = true;
  let doubt = /\b(?:also|bhi)\b/.test(s);
  // First the closed days: the ones right before the word ("Sunday closed"), or else the ones after it ("closed on Sunday").
  marks.forEach((k, i) => {
    if (k.kind !== 'closed') return;
    const shut = (d) => { d.used = true; if (!d.some) for (const x of d.days || []) off.add(x); };
    const front = marks[i - 1], after = marks[i + 1], gap = after ? between(k, after) : '';
    if (after?.kind === 'time' && /^[ (:]*$/.test(gap)) { doubt = true; return; } // "closed 1pm-2pm"
    // "10-7 Mon-Sat, closed on Sunday": the days in front belong to the time before them.
    const behind = after?.kind === 'days' && (/^ on (?:every )?$/.test(gap) || (gap === ' ' && !!front && /[,.;)]/.test(between(front, k))));
    if (!/^ex/.test(k.word) && !behind && named(front) && front.kind === 'days') { for (let j = i - 1; j >= 0 && marks[j].kind === 'days' && !marks[j].used; j--) shut(marks[j]); return; }
    const next = []; for (let j = i + 1; j < marks.length && marks[j].kind === 'days'; j++) next.push(marks[j]);
    // "Closed on Sunday. Mon-Sat 10-7": the days right in front of a time are the days of that time.
    const last = next.at(-1), then = marks[i + 1 + next.length];
    if (next.length > 1 && then?.kind === 'time' && (last.days.length > 1 || /[.;|/]/.test(between(next.at(-2), last)))) next.pop(); else if (next.length > 1 && then?.kind === 'time') doubt = true;
    next.forEach(shut);
  });
  // Then the times: each group of them belongs to the days in front of it, or to the ones behind it ("10 to 7, Mon-Sat").
  const week = {}, groups = []; let guessed = false;
  for (const [i, k] of marks.entries()) if (k.kind === 'time') { if (i && marks[i - 1].kind === 'time') groups.at(-1).times.push(k); else groups.push({ times: [k], from: i }); }
  for (const g of groups) {
    const mine = [], to = g.from + g.times.length;
    for (let j = g.from - 1; named(marks[j]); j--) mine.push(marks[j]);
    if (!mine.length) for (let j = to; named(marks[j]); j++) mine.push(marks[j]);
    for (const k of mine) k.used = true;
    if (mine.some((k) => k.some)) return null;
    g.days = mine.flatMap((k) => k.days || []); g.wide = mine.some((k) => k.kind !== 'days') || !mine.length;
    if (!mine.length && !off.size) guessed = true;
  }
  if (!groups.length || doubt || (sure && (guessed || marks.some((k) => k.kind === 'days' && !k.used)))) return null;
  const own = new Set(groups.flatMap((g) => g.days));
  for (const g of groups) {
    // "Daily", "other days", or no day at all: every day that is not spoken of otherwise. No day anywhere: the usual six.
    const days = [...new Set([...g.days, ...(g.wide ? (guessed && !own.size ? WEEK.slice(0, 6) : WEEK.filter((d) => !own.has(d))) : [])])].filter((d) => !off.has(d));
    let ends = 0;
    for (const [i, { m }] of g.times.entries()) {
      const [, h1, m1, p1, h2, m2, p2] = m, part = (h, mm, p) => (p ? readTime(`${h}:${mm || '00'} ${p[0]}m`) : Number(h) * 60 + Number(mm || 0));
      let a = part(h1, m1, p1), b = part(h2, m2, p2);
      if (a == null || b == null || a > 1440 || b > 1440) return null;
      if (!p2 && b <= a && b + 720 <= 1440) b += 720;                                            // 10-7
      if (!p1 && p2?.[0] === 'p' && Number(h1) < 8 && a + 720 < b) a += 720;                     // 5-9 pm
      const lunch = /\b(?:lunch|break)\b/.test(between(g.times[i - 1] || marks[g.from - 1], g.times[i]));
      if (!p1 && !p2 && a < ends && b + 720 <= 1440 && (!lunch || a < 480)) { a += 720; b += 720; } // 10-1, 4-8
      if (sure && !p1 && !p2 && a < 480) return null; // "evening 5-8" or "5-8": nobody can tell
      if (b === 0) b = 1440; // midnight
      if (a >= b) return null;
      for (const d of days) week[d] = lunch ? (week[d] || []).flatMap(([x, y]) => (a > x && b < y ? [[x, a], [b, y]] : [[x, y]])) : [...(week[d] || []), [a, b]];
      if (!lunch) ends = b;
    }
  }
  if (!WEEK.some((d) => week[d]?.length)) return null;
  try { return readWeek(Object.fromEntries(WEEK.map((d) => [d, (week[d] || []).map(([a, b]) => [hhmm(a), hhmm(b)])])), () => { throw new Error('unreadable'); }); } catch { return null; }
}

// The opening hours line beside a diary that is booked in. The two are kept apart, because appointments may have times of
// their own, so a change of one does not reach the other by itself: the screens say so and offer to take the line over.
// -> { week } when the line says other times than the diary, { week: null } when it cannot be read, or null when there is
// nothing to say: they agree, there is no line, the diary is off, or the times are those of Cal.com.
export function hoursBeside(client, hours) {
  const s = diaryOf(client);
  if (!diaryOn(client) || s.kind !== 'own' || !String(hours ?? '').trim()) return null;
  const week = weekFromText(hours);
  return week && isDeepStrictEqual(week, s.week) ? null : { week };
}

// The diary: when a business has time, and who comes when. One screen, used by the client portal and by the reseller's
// console. The assistant books in it during a call; here people look at the week, enter, move and cancel by hand, close
// days and choose the settings. A wide screen shows the week as a calendar, a phone one day of it at a time.
import { h, icon, button, head, tag, field, input, select, chips, flag, toast, fail, dialog, sheet, menu, confirmDo, copy, num, when, phone, PHONE_HELP, transcript, now, istDay, istInput, longDay, clockTime, atTime, onLeave, EXAMPLE, inExample, focusAgain, nextId } from './ui.js';
import { numberLine, telHref } from './people.js';

const quiet = (text, onclick, more = {}) => button(text, { kind: 'quiet', onclick, ...more });
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- days and times
export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const mondayOf = (day) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
const written = (day, parts) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...parts });
export function weekName(monday) {
  const last = addDays(monday, 6), same = (n) => monday.slice(0, n) === last.slice(0, n);
  return `${same(7) ? Number(monday.slice(8)) : written(monday, { day: 'numeric', month: 'long', ...(same(4) ? {} : { year: 'numeric' }) })} to ${written(last, { day: 'numeric', month: 'long', year: 'numeric' })}`;
}
// A box for a time of day cannot hold 24:00. Midnight as an end is entered as 00:00 and means the end of that day.
export const endOf = (t) => (t === '00:00' ? '24:00' : t);
const span = ([a, b]) => (a === '00:00' && b === '24:00' ? 'all day' : `${clockTime(a)} to ${clockTime(b)}`);
export const openTimes = (ranges) => ranges.map(span).join(' and ');
// A closed time, as it looks on one of its days and as a whole. It is kept as two moments.
const partOn = (b, day) => { const [from, to] = [b.start, b.end].map((x) => istInput(new Date(x))); return [from.slice(0, 10) < day ? '00:00' : from.slice(11), to.slice(0, 10) > day ? '24:00' : to.slice(11)]; };
export const closedOn = (b, day) => { const s = span(partOn(b, day)); return s === 'all day' ? 'Closed all day' : `Closed ${s}`; };
export function closedTime(b) {
  const a = istInput(new Date(b.start)).slice(0, 10), z = istInput(new Date(Date.parse(b.end) - 60000)).slice(0, 10), from = partOn(b, a), to = partOn(b, z);
  if (a === z) return `${longDay(a)}, ${span(from)}`;
  return from[0] === '00:00' && to[1] === '24:00' ? `${longDay(a)} to ${longDay(z)}` : `${longDay(a)}, ${clockTime(from[0])}, to ${longDay(z)}, ${clockTime(to[1])}`;
}
const inWords = (n) => { const [size, one] = n && n % 1440 === 0 ? [1440, 'day'] : n && n % 60 === 0 ? [60, 'hour'] : [1, 'minute']; return `${num(n / size)} ${one}${n / size === 1 ? '' : 's'}`; };

// ---------------------------------------------------------------- the opening times of a week
const DAYS = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
const RANGES = 4; // opening times in one day
// A week in one line, the days with the same times together: "Monday to Saturday 10 am to 7 pm, Sunday closed".
export function weekInWords(week) {
  const out = [];
  for (const [k, name] of DAYS) { const times = week[k]?.length ? openTimes(week[k]).replace(/:00(?= [ap]m)/g, '') : 'closed', last = out.at(-1); if (last?.times === times) last.to = name; else out.push({ from: name, to: name, days: 0, times }); out.at(-1).days++; }
  return out.map((x) => `${x.from}${x.days === 1 ? '' : ` ${x.days === 2 ? 'and' : 'to'} ${x.to}`} ${x.times}`).join(', ');
}
// The opening hours line of the business facts and the times of the diary are two things: a change of one does not reach
// the other. While they differ, this says so and offers to take the line over (services/diary-settings.js: hoursBeside).
// `save(week)` does that. null when there is nothing to say.
export function hoursNotice(d, save) {
  if (!d?.otherHours?.week) return null;
  const use = quiet('Use these hours in the diary', async () => { use.disabled = true; try { await save(d.otherHours.week); } catch (e) { use.disabled = false; fail(e); } });
  return h('div', { class: 'notice' }, h('strong', { text: 'The diary has other times. ' }), `Appointments are still booked ${weekInWords(d.settings.week)}. Your opening hours say ${weekInWords(d.otherHours.week)}.`, h('div', { class: 'row-actions gap' }, use));
}
// What is wrong with the times of one day, and at which of its boxes: [row, 'from' | 'to', sentence]. null when all is well.
export function timesProblem(times) {
  for (const [i, [a, b]] of times.entries()) {
    if (!a || !b) return [i, a ? 'to' : 'from', 'Enter both times, or remove this line.'];
    if (a >= endOf(b)) return [i, 'to', 'This ends before it starts. For a time past midnight, end this day at 12:00 am and start the next day at 12:00 am.'];
  }
  const order = times.map(([a, b], i) => [a, endOf(b), i]).sort((x, y) => (x[0] < y[0] ? -1 : 1)), clash = order.find((r, i) => i && r[0] < order[i - 1][1]);
  return clash ? [clash[2], 'from', 'This overlaps with another time on the same day.'] : null;
}
function dayTimes(name, extra) {
  let rows = [];
  const list = h('div', { class: 'ranges' }), shut = h('p', { class: 'muted', text: 'Closed' });
  const more = button('Add a time', { icon: 'plus', kind: 'plain', onclick: () => { add(['', '']); rows.at(-1).from.focus(); }, 'aria-label': `Add a time on ${name}` });
  const tidy = () => { shut.hidden = rows.length > 0; more.hidden = rows.length >= RANGES; };
  const box = (value, what) => input({ type: 'time', value, 'aria-label': `${name}, ${what}`, id: nextId('t') });
  function add([a, b]) {
    const row = { from: box(a, 'open from'), to: box(b === '24:00' ? '00:00' : b, 'open until') };
    row.node = h('div', { class: 'range' }, row.from, h('span', { text: 'to' }), row.to, h('button', { class: 'x', type: 'button', title: 'Remove', 'aria-label': `Remove this time on ${name}`, onclick: () => { flag(row.from, ''); rows = rows.filter((r) => r !== row); row.node.remove(); tidy(); more.focus(); } }, icon('close', 20)));
    rows.push(row); list.append(row.node); tidy();
  }
  const set = (times) => { rows = []; list.replaceChildren(); times.forEach(add); tidy(); };
  return {
    node: h('div', { class: 'field weekday', role: 'group', 'aria-label': name }, h('span', { class: 'lab', text: name }), h('div', { class: 'times' }, shut, list, more, extra)),
    set, times: () => rows.map((r) => [r.from.value, r.to.value]), flag: ([i, which, why]) => flag(rows[i][which], why),
  };
}
function weekTimes(week) {
  const first = quiet('Use these times from Tuesday to Saturday', () => { for (const [k] of DAYS.slice(1, 6)) days[k].set(days.mon.times()); toast('Monday\'s times now stand from Tuesday to Saturday.'); });
  const days = Object.fromEntries(DAYS.map(([k, name]) => [k, dayTimes(name, k === 'mon' ? first : null)]));
  const set = (w) => { for (const [k] of DAYS) days[k].set(w[k] || []); };
  set(week);
  return {
    node: h('div', { class: 'week' }, DAYS.map(([k]) => days[k].node)), set, now: () => DAYS.map(([k]) => days[k].times()),
    // The week to save, or null after pointing at the first time that needs putting right.
    read() {
      for (const [k] of DAYS) { const wrong = timesProblem(days[k].times()); if (wrong) { days[k].flag(wrong); return null; } }
      return Object.fromEntries(DAYS.map(([k]) => [k, days[k].times().map(([a, b]) => [a, endOf(b)])]));
    },
  };
}
// The usual choices, and whatever is set now.
const choices = (list, value, say) => select([...new Set([...list, value])].sort((a, b) => a - b).map((n) => [n, say(n)]), value);
const wholeIn = (box, min, max) => { const n = Number(box.value); if (box.value.trim() && Number.isInteger(n) && n >= min && n <= max) return n; flag(box, `Enter a whole number from ${min} to ${max}.`); return null; };

// ---------------------------------------------------------------- what is where on a day
const mins = (t) => { const [a, b] = t.split(':').map(Number); return a * 60 + b; };
const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const standing = (x) => x.bookings.filter((b) => b.status === 'booked');
const allDay = (x) => x.blocks.find((b) => closedOn(b, x.day) === 'Closed all day');
const over = (b) => new Date(b.end) <= now();
// The times at which one more appointment can begin on this day, in minutes: open, not closed by hand, not past, and with
// a place left. `except` is an appointment that is being moved: it does not stand in its own way.
function freeTimes(x, s, except = null) {
  const len = except?.minutes || s.slotMinutes, today = istDay(), at = mins(istInput().slice(11));
  const shut = x.blocks.map((b) => partOn(b, x.day).map(mins)), taken = standing(x).filter((b) => b.ref !== except?.ref).map((b) => [mins(b.time), mins(b.time) + b.minutes]);
  const hits = (list, a) => list.filter(([p, q]) => p < a + len && q > a).length, out = [];
  if (x.day >= today) for (const [from, to] of x.open.map((r) => r.map(mins))) for (let a = from; a + len <= to; a += s.slotMinutes) if (!(x.day === today && a <= at) && !hits(shut, a) && hits(taken, a) < s.capacity) out.push(a);
  return out;
}
// The free times of a day, for pressing: in the parts of the day, so that a long list can be looked over.
export const partsOfDay = (list) => [['Morning', 0, 720], ['Afternoon', 720, 1020], ['Evening', 1020, 1440]].map(([name, from, to]) => [name, list.filter((m) => m >= from && m < to)]).filter(([, l]) => l.length);
// Appointments at the same time stand side by side, three at most; the rest is behind a number. While there is a place
// left at that time, a strip beside them stays free to press.
const SIDE = 3;
function sideBySide(list, places) {
  const out = []; let group = [], ends = [], till = -1;
  const done = () => {
    const n = ends.length, of = Math.min(n, SIDE), room = n < Math.min(places, SIDE);
    const rest = n > SIDE ? group.filter((g) => g.lane >= SIDE - 1) : [];
    for (const g of group) if (!rest.includes(g)) out.push({ ...g, of, room });
    if (rest.length) out.push({ a: Math.min(...rest.map((g) => g.a)), z: Math.max(...rest.map((g) => g.z)), lane: SIDE - 1, of, room, all: group.map((g) => g.b), rest: rest.length });
    group = []; ends = [];
  };
  for (const b of [...list].sort((p, q) => (p.time < q.time ? -1 : 1))) {
    const a = mins(b.time), z = Math.min(1440, a + b.minutes); if (a >= till) done();
    let lane = ends.findIndex((e) => e <= a); if (lane < 0) lane = ends.length; ends[lane] = z; till = Math.max(till, z);
    group.push({ b, a, z, lane });
  }
  done(); return out;
}

// ---------------------------------------------------------------- the screen
const left = {}; // settings that were changed and not saved, by the client: they are there again when the page is opened again
globalThis.window?.addEventListener('beforeunload', (e) => { if (Object.values(left).some((x) => x.changed())) e.preventDefault(); });
const LEFT = 'Your changes to the settings of the diary are not saved yet. Open the diary again to save them.';
const CANNOT = 'The assistants of this account run on a voice service that cannot look into a diary during a call, so this cannot be switched on.';

// `call(method, path, body)` asks the server for the right client. `reseller`: the person acts for that client.
export async function diaryScreen({ call, reseller = false, name = '', id = name, back = null }) {
  if (left[id]?.changed()) return left[id].again(); // two clients can have the same name
  const root = h('div', { class: 'diary' }), WIDE = matchMedia('(min-width:1080px)');
  let week = mondayOf(istDay()), chosen = istDay(), d = null, turn = 0; // chosen: the day a phone shows
  let redraw = null, tick = null; // draws the week again, and moves the line of the present moment, while they are on the screen
  let ring = []; // appointments in a time that was closed after they were made: these people have to be rung
  // Two weeks turned over quickly are two answers: only the one asked for last is shown.
  const load = async () => { const mine = ++turn, got = await call('GET', `/api/v1/diary?from=${week}&days=7`); if (mine === turn) d = got; return mine === turn; };

  function show(...parts) { redraw = tick = null; root.replaceChildren(...parts.flat(Infinity).filter(Boolean)); }
  const backTo = (text, go) => h('button', { class: 'back noprint', type: 'button', onclick: go }, icon('left', 18), text);
  const top = (sub, ...tools) => [back ? backTo('Back to the client', back) : null, head('Diary', `${reseller && name ? `${name}. ` : ''}${sub}`, ...tools.filter(Boolean))];
  const land = (node) => { const at = node || root.querySelector('h1'); at.closest('details')?.setAttribute('open', ''); if (!at.matches('button')) at.setAttribute('tabindex', -1); at.focus(); };
  const toSettings = () => { settings(); land(); window.scrollTo(0, 0); };
  // The week is drawn for the width it has. A page on its way to the printer is not a narrow screen.
  const turned = () => { if (!root.isConnected) WIDE.removeEventListener('change', turned); else if (!matchMedia('print').matches) redraw?.(); };
  let beat = null;
  const watch = () => { WIDE.addEventListener('change', turned); clearInterval(beat); beat = setInterval(() => { if (root.isConnected) tick?.(); else clearInterval(beat); }, 30000); };
  watch();

  // ---- the first time ----
  function welcome() {
    show(top('When there is time for appointments, and who comes when.'), h('div', { class: 'panel first-time' }, h('span', { class: 'pic' }, icon('calendar', 30)), h('div', {},
      h('h2', { class: 'sub first', text: 'Let the assistant book appointments' }),
      h('p', { text: 'When a caller wants an appointment, the assistant looks into this diary during the call, offers the times that are free and books the one the caller chooses. Every appointment is listed here, and you can enter, move and cancel them by hand as well.' }),
      h('p', { class: 'gap muted', text: 'Until it is set up, the assistant takes a message and somebody has to ring back to agree on a time.' }),
      d.engineCanBook ? null : cannot(),
      h('p', { class: 'gap' }, button('Set up the diary', { size: '', onclick: toSettings })))));
  }
  const cannot = () => h('div', { class: 'notice gap' }, CANNOT, reseller ? ' Under "Edit details" on the client\'s page you can choose Bolna as the voice engine: its assistants can do it.' : ' Ask us to change that.', ' Appointments can still be entered by hand.');

  // ---- the agenda ----
  // Reads the week again and draws it. The keyboard goes to what has just been said, or to the appointment it was about.
  async function refresh(said, ref) {
    try { if (!(await load())) return; } catch (e) { fail(e); return; }
    agenda(said); land(said || [...root.querySelectorAll('.board [data-ref]')].find((n) => n.dataset.ref === ref));
  }
  // `said` stands above the week until the next step: what became of the last one, and who still has to be told.
  function agenda(said) {
    const own = d.settings.kind === 'own', label = h('h2', { class: 'sub first', role: 'status' }), count = h('p', { class: 'muted' }), board = h('div', { class: 'board' });
    const thisWeek = quiet('This week', () => to(mondayOf(istDay())));
    const draw = () => {
      const all = d.days.flatMap(standing), today = d.days.find((x) => x.day === istDay());
      label.textContent = weekName(week); thisWeek.disabled = !!today;
      count.textContent = `${all.length ? plural(all.length, 'appointment') : 'No appointments'}${today && all.length ? `, ${standing(today).length ? num(standing(today).length) : 'none'} of them today` : ''}`;
      if (!d.days.some((x) => x.day === chosen)) chosen = today?.day || week;
      board.replaceChildren(WIDE.matches ? calendarWeek(own) : dayByDay(own, draw));
    };
    const to = async (monday) => {
      week = monday; board.setAttribute('aria-busy', 'true');
      try { if (await load()) draw(); } catch (e) { week = d.days[0].day; fail(e); }
      board.removeAttribute('aria-busy');
    };
    const turnTo = (pic, text, by) => h('button', { class: 'btn small quiet iconly', type: 'button', 'aria-label': text, title: text, onclick: () => to(addDays(week, by)) }, icon(pic, 20));
    const more = h('button', { class: 'btn small quiet iconly narrow', type: 'button', 'aria-label': 'More to do in the diary', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => menu(more, [own ? { label: 'Close days or hours', icon: 'block', run: closing } : null, { label: 'Settings', icon: 'gear', run: toSettings }]) }, icon('more', 20));
    show(
      top(own ? 'What the assistant books on a call is here at once.' : 'What the assistant booked. The free times come from Cal.com, so add and move appointments there.',
        own ? button('Add an appointment', { icon: 'plus', onclick: () => appointment() }) : null, own ? quiet('Close days or hours', closing, { icon: 'block', class: 'btn small quiet wide' }) : null, quiet('Settings', toSettings, { icon: 'gear', class: 'btn small quiet wide' }), more),
      said, ring.length ? ringList() : null,
      d.on ? null : h('div', { class: 'notice' }, h('strong', { text: 'The assistant does not book in this diary. ' }), d.engineCanBook ? 'It is switched off, so callers who want an appointment leave a message.' : CANNOT, d.engineCanBook ? h('p', { class: 'gap' }, quiet('Switch it on in the settings', toSettings)) : null),
      h('div', { class: 'weekbar' }, h('div', {}, label, count), h('div', { class: 'row-actions' }, thisWeek, turnTo('left', 'Previous week', -7), turnTo('right', 'Next week', 7))),
      board, d.feedUrl || (EXAMPLE && d.on) ? calendar() : d.configured && !d.on ? oldAddress() : null);
    redraw = draw; draw();
  }
  const isShut = (x) => !x.open.length || !!allDay(x);
  const reopenLabel = (b) => `${closedTime(b)}: closed${b.note ? `, ${b.note}` : ''}. Open this time again`;
  const cancelled = (list, own) => (list.length ? h('details', { class: 'cancelled' }, h('summary', { text: `${num(list.length)} cancelled` }), h('ul', { class: 'appts' }, list.map((b) => entry(b, own)))) : null);

  // ---- a wide screen: the week, with the hours down the side ----
  function calendarWeek(own) {
    const s = d.settings, today = istDay(), used = d.days.flatMap((x) => [...(own ? x.open.flat().map(mins) : []), ...standing(x).flatMap((b) => [mins(b.time), Math.min(1440, mins(b.time) + b.minutes)])]);
    const from = Math.floor((used.length ? Math.min(...used) : 540) / 60) * 60, till = Math.ceil(Math.max(from + 240, ...(used.length ? used : [1080])) / 60) * 60;
    // One appointment has to hold a name; a day of eleven hours should still fit on the screen.
    const hour = Math.min(120, Math.max(60, Math.round(34 * 60 / s.slotMinutes))), y = (m) => ((m - from) / 60) * hour, box = (a, z) => `top:${y(a)}px;height:${(z - a) / 60 * hour}px`;
    const hours = Array.from({ length: (till - from) / 60 + 1 }, (_, i) => from + i * 60), line = h('i', { class: 'now', 'aria-hidden': 'true' }), at = h('b', { class: 'now-at', 'aria-hidden': 'true' });
    const marks = hours.map((m) => h('span', { style: `top:${y(m)}px`, text: m === 720 ? 'noon' : clockTime(clock(m)).replace(':00', '').replace(/^12 (am|midnight)$/, 'midnight') }));
    const free = []; // the free times of each day: one of them is reached with Tab, the others from there with the arrow keys
    const columns = d.days.map((x) => {
      const closed = own && isShut(x), whole = allDay(x), n = standing(x).length;
      const slots = own ? freeTimes(x, s).map((a) => { const b = h('button', { class: `slot${standing(x).some((k) => mins(k.time) < a + s.slotMinutes && mins(k.time) + k.minutes > a) ? ' beside' : ''}`, type: 'button', tabindex: -1, style: box(a, a + s.slotMinutes), 'aria-label': `Add an appointment on ${x.label}, ${clockTime(clock(a))}`, onclick: () => appointment(null, { day: x.day, time: clock(a) }) }, h('span', {}, icon('plus', 15), h('i', { text: clockTime(clock(a)) }))); b.at = a; return b; }) : [];
      if (slots.length) free.push(slots);
      return h('section', { class: `daycol${x.day < today ? ' past' : ''}${own ? '' : ' plain'}`, 'aria-label': `${x.label}${x.day === today ? ', today' : ''}. ${own ? `${closed ? 'Closed' : `Open ${openTimes(x.open)}`}. ` : ''}${n ? plural(n, 'appointment') : 'No appointments'}` },
        own ? x.open.map((r) => h('i', { class: 'openband', style: box(...r.map(mins)) })) : null, slots,
        x.blocks.map((b) => { const [a, z] = partOn(b, x.day).map(mins), p = Math.max(a, from), q = Math.min(z, till); return q <= p ? null : h('button', { class: 'shut', type: 'button', style: box(p, q), title: 'Open this time again', 'aria-label': reopenLabel(b), onclick: () => reopen(b) }, h('b', { text: whole === b ? 'Closed' : closedOn(b, x.day) }), b.note ? h('span', { text: b.note }) : null); }),
        sideBySide(standing(x), own ? s.capacity : 1).map((g) => {
          const place = `${box(g.a, g.z)};--of:${g.of};--lane:${g.lane};--room:${g.room ? 26 : 0}px`;
          if (g.all) return h('button', { class: 'appt rest', type: 'button', style: place, 'aria-label': `${num(g.all.length)} appointments around this time on ${x.label}. Show them all`, onclick: () => together(g.all, own) }, h('b', { text: `+${num(g.rest)}` }));
          const { b } = g, who = b.name || 'Name no longer kept', size = (g.z - g.a) / 60 * hour;
          return h('button', { class: `appt${b.source === 'call' ? '' : ' hand'}${over(b) ? ' over' : ''}${ring.some((r) => r.ref === b.ref) ? ' tell' : ''}${size < 32 ? ' one' : ''}${g.of >= SIDE ? ' thin' : ''}`, type: 'button', 'data-ref': b.ref, style: place, title: `${clockTime(b.time)}, ${who}${b.reason ? `, ${b.reason}` : ''}${b.toConfirm && !over(b) ? ', to be confirmed in Cal.com' : ''}`, 'aria-label': `${clockTime(b.time)}, ${who}${b.reason ? `, ${b.reason}` : ''}, ${inWords(b.minutes)}${b.toConfirm && !over(b) ? ', to be confirmed in Cal.com' : ''}`, onclick: () => person(b, own) },
            h('b', { text: who }), g.of < SIDE && b.toConfirm && !over(b) ? h('span', { text: 'Confirm it in Cal.com' }) : g.of < SIDE && b.reason ? h('span', { text: b.reason }) : null);
        }),
        x.day === today ? line : null);
    });
    const flat = free.flat(), first = flat[0]; if (first) first.tabIndex = 0;
    const grid = h('div', { class: 'calbody', style: `--hour:${hour}px;height:${y(till)}px`, onkeydown: (e) => {
      const col = free.findIndex((l) => l.includes(e.target)); if (col < 0 || !/^Arrow/.test(e.key)) return;
      const l = free[col], i = l.indexOf(e.target), near = (m) => m?.reduce((p, q) => (Math.abs(q.at - e.target.at) < Math.abs(p.at - e.target.at) ? q : p));
      const go = { ArrowDown: l[i + 1], ArrowUp: l[i - 1], ArrowRight: near(free[col + 1]), ArrowLeft: near(free[col - 1]) }[e.key];
      e.preventDefault(); if (go) { for (const f of flat) f.tabIndex = -1; go.tabIndex = 0; go.focus(); }
    } }, h('div', { class: 'hours', 'aria-hidden': 'true' }, marks, at), columns);
    // The present moment. Outside the hours of the calendar there is nothing to draw it on.
    tick = () => { const m = mins(istInput().slice(11)), shown = m >= from && m <= till && d.days.some((x) => x.day === istDay()); line.hidden = at.hidden = !shown; line.style.top = at.style.top = `${y(m)}px`; at.textContent = clockTime(clock(m)).replace(/ .m$/, ''); for (const [i, n] of marks.entries()) n.style.visibility = shown && Math.abs(hours[i] - m) < 15 ? 'hidden' : ''; };
    tick();
    return h('div', {}, h('div', { class: 'cal', role: 'group', 'aria-label': `The week from ${weekName(week)}` },
      h('div', { class: 'calhead', 'aria-hidden': 'true' }, h('span'), d.days.map((x) => { const n = standing(x).length; return h('div', { class: x.day === today ? 'today' : null }, h('span', { text: written(x.day, { weekday: 'short' }) }), h('b', { text: String(Number(x.day.slice(8))) }), h('small', { text: own && isShut(x) && !n ? 'Closed' : n ? `${num(n)} booked` : '' })); })), grid),
    h('div', { class: 'calfoot' }, h('ul', { class: 'legend' }, h('li', { class: 'k-call', text: 'Booked by the assistant' }), own ? [h('li', { class: 'k-hand', text: 'Entered by hand' }), h('li', { class: 'k-shut', text: 'Closed' })] : null), own ? h('p', { class: 'muted', text: 'Press a free time to add an appointment, or an appointment to move or cancel it.' }) : null),
    cancelled(d.days.flatMap((x) => x.bookings).filter((b) => b.status !== 'booked'), own));
  }
  // More at one time than fit side by side.
  const together = (list, own) => sheet(`${plural(list.length, 'appointment')} at this time`, h('ul', { class: 'appts' }, [...list].sort((a, b) => (a.time < b.time ? -1 : 1)).map((b) => entry(b, own))), [], { sub: longDay(list[0].day) });

  // ---- a phone: the seven days in a row, and the one that is chosen as a list ----
  function dayByDay(own, draw) {
    const today = istDay(), x = d.days.find((v) => v.day === chosen), n = standing(x).length;
    const strip = h('div', { class: 'strip', role: 'group', 'aria-label': 'Choose a day' }, d.days.map((v) => { const c = standing(v).length, shut = own && isShut(v); return h('button', { type: 'button', class: v.day === today ? 'today' : null, 'data-day': v.day, 'aria-pressed': String(v.day === chosen), 'aria-label': `${v.label}${v.day === today ? ', today' : ''}: ${c ? plural(c, 'appointment') : shut ? 'closed' : 'no appointments'}`, onclick: () => { chosen = v.day; draw(); root.querySelector(`.strip [data-day="${v.day}"]`)?.focus({ preventScroll: true }); } },
      h('span', { text: written(v.day, { weekday: 'short' }) }), h('b', { text: String(Number(v.day.slice(8))) }), h('small', { class: c ? 'has' : null, text: c ? num(c) : shut ? 'Closed' : '' })); }));
    // What the day holds, in the order it happens: appointments, times that were closed, and what is still free.
    const next = x.day === today ? standing(x).find((b) => !over(b)) : null, rows = [];
    for (const b of standing(x)) rows.push([mins(b.time), 1, person1(b, own, next)]);
    for (const b of x.blocks) { const [a] = partOn(b, x.day).map(mins); rows.push([a, 0, h('li', { class: 'closedrow' }, h('p', {}, h('b', { text: closedOn(b, x.day) }), b.note ? h('span', { text: b.note }) : null), quiet('Open again', () => reopen(b), { 'aria-label': reopenLabel(b) }))]); }
    if (own) for (const [a, z] of gaps(x)) rows.push([a, 2, h('li', {}, h('button', { class: 'gaprow', type: 'button', 'aria-label': `Free ${span([clock(a), clock(z)])}. Add an appointment`, onclick: () => appointment(null, { day: x.day, time: clock(a) }) }, h('span', { text: clockTime(clock(a)) }), h('span', { text: `Free until ${clockTime(clock(z))}` }), icon('plus', 20)))]);
    rows.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    return h('div', {}, strip, h('section', { class: 'oneday', 'aria-label': x.label },
      h('header', {}, h('h3', {}, x.label, x.day === today ? [' ', tag('info', 'Today')] : null), own ? h('p', { class: 'muted', text: isShut(x) ? 'Closed' : `Open ${openTimes(x.open)}` }) : null),
      n ? null : h('p', { class: 'none', text: 'No appointments' }), rows.length ? h('ol', { class: 'dayline' }, rows.map((r) => r[2])) : null),
    cancelled(x.bookings.filter((b) => b.status !== 'booked'), own));
  }
  // Free stretches with nobody in them; the places beside somebody are not listed, "Add an appointment" finds them.
  function gaps(x) {
    const len = d.settings.slotMinutes, taken = standing(x).map((b) => [mins(b.time), mins(b.time) + b.minutes]), out = [];
    for (const a of freeTimes(x, d.settings)) { if (taken.some(([p, q]) => p < a + len && q > a)) continue; if (out.at(-1)?.[1] === a) out.at(-1)[1] = a + len; else out.push([a, a + len]); }
    return out;
  }
  function person1(b, own, next) {
    const who = b.name || 'Name no longer kept', tel = b.number && !b.doNotCall ? telHref(b.number) : null, running = next === b && new Date(b.start) <= now();
    return h('li', { class: `apptrow${over(b) ? ' over' : ''}${ring.some((r) => r.ref === b.ref) ? ' tell' : ''}` },
      h('button', { type: 'button', 'data-ref': b.ref, 'aria-label': `${clockTime(b.time)}, ${who}${b.reason ? `, ${b.reason}` : ''}${b.toConfirm && !over(b) ? ', to be confirmed in Cal.com' : ''}`, onclick: () => person(b, own) }, h('span', { class: 'at', text: clockTime(b.time) }), h('span', { class: 'whom' }, h('b', { text: who }), b.reason ? h('small', { text: b.reason }) : null, b.toConfirm && !over(b) ? h('small', { text: 'Confirm it in Cal.com' }) : null), next === b ? tag('info', running ? 'Now' : 'Next') : null),
      tel ? h('a', { class: 'ringup', href: tel, 'aria-label': `Call ${who}, ${b.number}` }, icon('phone', 21)) : null);
  }

  // ---- one person ----
  function person(b, own) {
    const who = b.name || 'Name no longer kept', call1 = b.source === 'call', ahead = b.status === 'booked' && !over(b), moves = ahead && own && !b.inCalcom, on = b.createdAt ? `, ${when(b.createdAt)}` : '';
    const box = sheet(who, [
      ahead ? null : h('p', { class: 'muted', text: b.status === 'booked' ? 'This appointment is over.' : 'This appointment was cancelled.' }),
      h('dl', { class: 'kv' }, h('dt', { text: 'Phone' }), h('dd', {}, b.number ? (b.status === 'booked' ? numberLine(b) : b.number) : 'No number given'), b.reason ? [h('dt', { text: 'What it is about' }), h('dd', { text: b.reason })] : null,
        h('dt', { text: 'Length' }), h('dd', { text: inWords(b.minutes) }), h('dt', { text: 'Where it came from' }), h('dd', { text: call1 ? `${b.toConfirm ? 'Asked for on a call with the assistant' : 'Booked by the assistant on a call'}${on}` : `Entered by hand${on}` })),
      b.toConfirm && ahead ? h('p', { class: 'notice', style: 'margin:0', text: 'This one waits for a yes from you. Confirm it in your Cal.com, if you have not done so yet. The caller was told that the team confirms it.' }) : null,
      b.inCalcom && ahead ? h('p', { class: 'muted', text: 'This appointment is in your Cal.com. To move it, change it there.' }) : null,
      call1 && b.callId ? wasSaid(b) : null,
    ], ahead ? [button('Cancel', { kind: 'danger', onclick: () => { box.close(); cancel(b); }, 'aria-label': `Cancel the appointment of ${who}, ${atTime(b)}` }), moves ? button('Move', { onclick: () => { box.close(); appointment(b); }, 'aria-label': `Move the appointment of ${who}, ${atTime(b)}` }) : null].filter(Boolean) : [], { sub: atTime(b) });
  }
  // The call it was booked on, read only when somebody wants to know.
  function wasSaid(b) {
    const out = h('div', {}), box = h('details', { ontoggle: async () => {
      if (!box.open || out.childElementCount) return; out.replaceChildren(h('p', { class: 'muted', text: 'Fetching the call' }));
      try { const { call: c } = await call('GET', `/api/v1/calls/${encodeURIComponent(b.engine)}/${encodeURIComponent(b.callId)}`); out.replaceChildren(...[c.summary ? h('p', { class: 'summed', text: c.summary }) : null, transcript(c.transcript)].filter(Boolean)); }
      catch (e) { out.replaceChildren(h('p', { class: 'muted', text: e.status === 404 ? 'This call is not kept any more.' : e.message })); }
    } }, h('summary', { text: 'What was said on the call' }), out);
    return box;
  }
  function entry(b, own, full = false) {
    const gone = b.status !== 'booked', who = b.name || 'Name no longer kept', ahead = !gone && !over(b);
    return h('li', { class: gone ? 'gone' : null, 'data-ref': b.ref },
      h('div', { class: 'at' }, h('b', { text: full || gone ? atTime(b) : clockTime(b.time) }), h('span', { class: 'muted', text: inWords(b.minutes) })),
      h('div', { class: 'whom' }, h('p', {}, h('b', { text: who }), gone ? [' ', h('span', { class: 'tag', text: 'Cancelled' })] : null),
        !b.number ? h('p', { class: 'muted', text: 'No number given' }) : gone ? h('p', { class: 'no', text: b.number }) : numberLine(b),
        h('p', { class: 'muted' }, b.reason ? [h('span', { class: 'about', text: b.reason }), '. '] : null, b.source !== 'call' ? 'Entered by hand' : b.toConfirm ? 'Asked for on a call. Confirm it in your Cal.com, if you have not done so yet' : 'Booked by the assistant')),
      ahead ? h('div', { class: 'row-actions' }, own && !b.inCalcom ? quiet('Move', () => { closeSheets(); appointment(b); }, { 'aria-label': `Move the appointment of ${who}, ${atTime(b)}` }) : null,
        button('Cancel', { kind: 'danger', onclick: () => { closeSheets(); cancel(b); }, 'aria-label': `Cancel the appointment of ${who}, ${atTime(b)}` })) : null);
  }
  const closeSheets = () => { for (const s of document.querySelectorAll('dialog.sheet[open]')) s.close(); };
  // Nobody tells the person that something changed: the sentence of the server says so, with the number to ring beside it.
  const tell = (r) => h('div', { class: 'notice', role: 'status' }, h('p', {}, h('strong', { text: `${r.booking.name}, ${atTime(r.booking)}. ` }), r.note), r.booking.number ? numberLine(r.booking) : null);
  const settled = (b) => { ring = ring.filter((x) => x.ref !== b.ref); };
  const ringList = () => h('div', { class: 'notice' },
    h('p', {}, h('strong', { text: `${ring.length === 1 ? 'One appointment is' : `${num(ring.length)} appointments are`} in the time you closed. ` }), `${ring.length === 1 ? 'It still stands, and nobody has told this person.' : 'They still stand, and nobody has told these people.'} Ring them, then move or cancel ${ring.length === 1 ? 'it' : 'each one'}.`),
    h('ul', { class: 'appts' }, ring.map((b) => entry(b, true, true))), quiet('Hide this list', () => { ring = []; agenda(); land(); }));

  // ---- one appointment: a new one, `b` at another time, or a new one `at` a time that was pressed ----
  const soonest = () => (WIDE.matches ? (week <= istDay() && istDay() < addDays(week, 7) ? istDay() : week) : chosen < istDay() ? istDay() : chosen); // the day a form begins with: one that is on the screen
  function appointment(b = null, at = null) {
    const day = input({ type: 'date', value: b?.day || at?.day || soonest() }), time = input({ type: 'time', value: b?.time || at?.time || '' });
    const who = input({ autocomplete: 'off', maxlength: 80 }), tel = input({ type: 'tel', inputmode: 'tel', autocomplete: 'off', placeholder: '98290 12345' }), about = input({ autocomplete: 'off', maxlength: 200 });
    const go = h('button', { class: 'btn', type: 'submit', text: b ? 'Move the appointment' : 'Add the appointment' }), offer = h('div', { class: 'offer' });
    const form = h('form', { class: 'form', novalidate: true }, b ? h('p', { text: `${b.name}, now on ${atTime(b)}.` }) : null, h('div', { class: 'two pair' }, field('Day', day), field('Time (India time)', time)), offer,
      b ? null : [field('Name', who), field('Mobile number (optional)', tel, 'So that somebody can ring if the time changes.'), field('What it is about (optional)', about)], h('div', {}, go));
    const sheet = dialog(b ? 'Move an appointment' : 'Add an appointment', form);
    // The free times of the chosen day, to press instead of typing one.
    const mark = () => { for (const t of offer.querySelectorAll('button')) t.setAttribute('aria-pressed', String(t.dataset.t === time.value)); };
    const suggest = async () => {
      const want = day.value; let x = d.days.find((v) => v.day === want); offer.replaceChildren(); if (!want) return;
      if (!x) try { x = (await call('GET', `/api/v1/diary?from=${want}&days=1`)).days[0]; } catch { return; } // it only helps: the time can be typed
      if (day.value !== want || x?.day !== want) return;
      const list = freeTimes(x, d.settings, b), one = (t) => h('button', { type: 'button', 'data-t': t, text: clockTime(t), onclick: () => { time.value = t; flag(time, ''); mark(); } });
      offer.replaceChildren(h('p', { class: 'hint', text: list.length ? 'Free on this day' : 'Nothing is free on this day.' }), ...partsOfDay(list).map(([part, l]) => h('div', { class: 'daypart', role: 'group', 'aria-label': part }, h('span', { text: part }), h('div', { class: 'slots' }, l.map(clock).map(one))))); mark();
    };
    day.addEventListener('change', suggest); time.addEventListener('input', mark);
    if (at) who.focus(); else suggest();
    const send = (more) => { const to = { date: day.value, time: time.value, ...more }; return b ? call('PATCH', `/api/v1/diary/bookings/${b.ref}`, to) : call('POST', '/api/v1/diary/bookings', { ...to, name: who.value.trim(), number: tel.value.trim(), reason: about.value.trim() }); };
    const done = (r) => { sheet.close(); if (b) settled(b); else toast(`Entered: ${atTime(r.booking)}, ${r.booking.name}`); chosen = r.booking.day; week = mondayOf(chosen); refresh(b ? tell(r) : null, r.booking.ref); };
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!day.value) return flag(day, 'Choose the day.');
      if (!time.value) return flag(time, 'Choose the time.');
      if (b && b.day === day.value && b.time === time.value) return flag(time, 'This is the time it has now. Choose another one.');
      if (!b && !who.value.trim()) return flag(who, 'Enter the name of the person.');
      if (tel.value.trim() && !phone(tel.value)) return flag(tel, PHONE_HELP);
      go.disabled = true;
      try { return done(await send()); } catch (ex) {
        go.disabled = false;
        if (ex.status === 404) { sheet.close(); refresh(); }
        if (ex.body?.code !== 'ASK') return fail(ex);
        // It can be done, but something speaks against it. The person decides, once; "Choose another time" leads back to the time.
        const label = b ? 'Move it all the same' : 'Book it all the same'; time.focus();
        return confirmDo(`${label}?`, ex.message, label, async () => { const r = await send({ force: true }); return () => done(r); }, false, 'Choose another time');
      }
    });
  }
  // Somebody else may have been faster: then the week is read again and shows what stands now.
  const late = (e) => { if (e.status !== 404) throw e; return () => { refresh(); toast(e.message, true); }; };
  const cancel = (b) => {
    const send = async (more = {}) => { const r = await call('POST', `/api/v1/diary/bookings/${b.ref}/cancel`, more); return () => { settled(b); refresh(tell(r)); }; };
    confirmDo('Cancel this appointment?', `${b.name || 'Name no longer kept'}, ${atTime(b)}. The assistant does not tell the person.`, 'Cancel the appointment', async () => {
      try { return await send(); } catch (e) {
        // Cal.com would not cancel it: it may be gone there already. The person decides whether it goes here too.
        if (e.body?.code === 'ASK') return () => confirmDo('Take it out here?', e.message, 'Take it out here', () => send({ force: true }).catch(late), true, 'Keep it');
        return late(e);
      }
    }, true, 'Keep it');
  };

  // ---- closed times ----
  function closing() {
    const from = input({ type: 'date', value: soonest() }), to = input({ type: 'date' }), start = input({ type: 'time' }), end = input({ type: 'time' }), note = input({ autocomplete: 'off', maxlength: 80, placeholder: 'Diwali' });
    const go = h('button', { class: 'btn', type: 'submit' }), days = () => !!to.value && to.value !== from.value;
    const say = () => { go.textContent = days() ? 'Close these days' : start.value || end.value ? 'Close these hours' : 'Close this day'; };
    const form = h('form', { class: 'form', novalidate: true, oninput: say },
      h('div', { class: 'two' }, field('Closed on, or from', from), field('Last day (optional)', to, 'Leave it empty for one day.')),
      h('div', { class: 'two pair' }, field('Start time (optional)', start), field('End time (optional)', end)),
      h('p', { class: 'muted', text: 'Without times the whole day is closed. Over several days, the start time counts for the first day and the end time for the last; everything between is closed.' }),
      field('Why (optional)', note, 'Only shown here. Callers are not told.'), h('div', {}, go));
    say();
    const sheet = dialog('Close days or hours', form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!from.value) return flag(from, 'Choose the day.');
      if (to.value && to.value < from.value) return flag(to, 'The last day is before the first one.');
      if (!days() && end.value && (start.value || '00:00') >= endOf(end.value)) return flag(end, 'This ends before it starts.');
      go.disabled = true;
      try {
        const r = await call('POST', '/api/v1/diary/blocks', { from: from.value, to: to.value || from.value, note: note.value.trim(), ...(start.value ? { start: start.value } : {}), ...(end.value ? { end: endOf(end.value) } : {}) });
        sheet.close(); ring = [...ring.filter((x) => !r.affected.some((y) => y.ref === x.ref)), ...r.affected]; chosen = from.value; week = mondayOf(chosen);
        return refresh(h('div', { class: 'notice ok', role: 'status' }, h('strong', { text: 'Closed: ' }), `${closedTime(r.block)}. ${r.affected.length ? '' : 'No appointment was in that time.'}`));
      } catch (ex) { go.disabled = false; return fail(ex); }
    });
  }
  const reopen = (b) => confirmDo('Open this time again?', `${closedTime(b)}${b.note ? ` (${b.note})` : ''}. Appointments can be booked in it again.`, 'Open it again', async () => {
    try { await call('DELETE', `/api/v1/diary/blocks/${encodeURIComponent(b.id)}`); } catch (e) { return late(e); }
    // Whoever was to be rung only because of this closed time need not be rung any more.
    const hit = (x, y) => x.start < y.end && x.end > y.start, others = d.days.flatMap((x) => x.blocks).filter((x) => x.id !== b.id);
    ring = ring.filter((x) => !hit(x, b) || others.some((o) => hit(x, o)));
    return () => { refresh(); toast('This time is open again.'); };
  }, false, 'Keep it closed');

  // ---- in a calendar app ----
  // With the diary off no address is shown, but one that was given out still shows the appointments.
  const oldAddress = () => h('section', { class: 'panel feed' }, h('h2', { class: 'sub first', text: 'The calendar address' }),
    h('p', { text: 'If you gave the calendar address of this diary to somebody, it still shows them the appointments, with names and numbers.' }),
    h('p', { class: 'gap' }, quiet('End the address', () => confirmDo('End the calendar address?', 'Calendar apps that use it stop getting appointments. A new one is made when the diary is switched on again.', 'End the address', async () => { await call('POST', '/api/v1/diary/feed', {}); return 'The address does not work any more.'; }, true, 'Keep it'))));
  function calendar() {
    const address = h('pre', { class: 'secret', text: d.feedUrl }), title = h('summary', {}, h('h2', { text: 'See it in your calendar app' }));
    // The example has no address: it would lead to nothing.
    if (!d.feedUrl) return h('details', { class: 'panel feed' }, title, h('p', { text: 'Your diary gets an address of its own. Google Calendar and other calendar apps can show the appointments from it.' }), h('p', { class: 'gap' }, quiet('Show the address', () => inExample('shows the address of your diary, to paste into your calendar app.'))));
    return h('details', { class: 'panel feed' }, title,
      h('p', { text: 'In Google Calendar on a computer, press + beside "Other calendars", choose "From URL" and paste this address. New appointments can take some hours to show up there.' }), address,
      h('div', { class: 'row-actions' }, button('Copy the address', { icon: 'copy', onclick: () => copy(address.textContent, address) }),
        quiet('Make a new address', () => confirmDo('Make a new address?', 'The address used so far stops working at once. Every calendar app that has it must be given the new one.', 'Make a new address', async () => { const r = await call('POST', '/api/v1/diary/feed', {}); return () => { d.feedUrl = address.textContent = r.feedUrl; toast('This is the new address.'); }; }, true))),
      h('p', { class: 'muted', text: 'Whoever has this address can read the appointments, with names and numbers. Give it only to people who may see them. If it got into the wrong hands, make a new one.' }));
  }

  // ---- the settings ----
  function settings() {
    turn++; week = d.days[0].day; // another week may still be on its way: it must not take the place of this page
    const s = d.settings, first = !d.configured, able = d.engineCanBook;
    const on = input({ type: 'checkbox', checked: able && (first || d.on), disabled: !able }), kind = select([['own', 'Here, in this diary'], ['calcom', 'In our Cal.com']], s.kind), meet = select([['visit', 'They come to us'], ['phone', 'We ring them'], ['online', 'Online, by video']], s.meet || 'visit');
    const times = weekTimes(first && d.proposedWeek ? d.proposedWeek : s.week);
    const length = choices([10, 15, 20, 30, 45, 60, 90, 120, 180, 240], s.slotMinutes, inWords), many = input({ type: 'number', inputmode: 'numeric', min: 1, max: 20, step: 1, value: s.capacity });
    const notice = choices([0, 30, 60, 120, 240, 1440, 2880, 10080], s.noticeMinutes, (n) => (n ? inWords(n) : 'None')), ahead = input({ type: 'number', inputmode: 'numeric', min: 1, max: 90, step: 1, value: s.daysAhead });
    const cal = calcomPart(s, () => switched()), out = h('div', { role: 'alert' }), save = h('button', { class: 'btn', type: 'submit' }), unsaved = h('p', { class: 'keepstate', role: 'status' });
    // The notice about the opening hours line goes once that line has been taken over. The rest of the form stays as it is.
    const other = h('div', {}); const beside = () => other.replaceChildren(hoursNotice(d, async (w) => { d = await call('PATCH', `/api/v1/diary?from=${week}&days=7`, { week: w }); times.set(d.settings.week); beside(); was[0] = hours(); look(); toast('Saved. The diary has the same hours now.'); focusAgain(save); }) || '');
    const part = (title, text, ...kids) => h('section', { class: 'part' }, h('div', {}, h('h2', { text: title }), text ? h('p', { text }) : null), h('div', { class: 'form' }, kids));
    const own = h('div', { class: 'parts' },
      part('When people can come', 'The times in which appointments are possible. Leave out breaks: add a second time for the afternoon instead. 12:00 am as an end means midnight.',
        first && d.proposedWeek ? h('p', { class: 'notice', style: 'margin:0', text: `These times were read from the opening hours line ("${d.hours}"). Check every day before you save.` }) : null, other, times.node),
      part('One appointment', 'How long it takes, and how many people you can see side by side.', h('div', { class: 'two' }, field('Length of an appointment', length), field('How many at the same time', many, 'More than 1 when several people work side by side.'))));
    const switched = () => { own.hidden = kind.value !== 'own'; cal.node.hidden = kind.value === 'own'; save.textContent = on.checked && !d.on ? 'Save and switch on' : !on.checked && d.on ? 'Save and switch off' : 'Save'; };
    kind.addEventListener('change', () => { switched(); if (kind.value === 'calcom') cal.open(); }); on.addEventListener('change', switched);
    cal.node.className = 'parts'; cal.node.replaceChildren(part('Your Cal.com', 'Appointments are booked straight into it, and the free times are read from there.', cal.body));
    const form = h('form', { class: 'panel setup', novalidate: true },
      part('Booking by phone', 'Whether the assistant may give appointments to callers.', h('div', { class: 'field' }, h('label', { class: 'check' }, on, h('span', { text: 'The assistant books appointments' })),
        able ? h('span', { class: 'hint', text: d.forAssistants.length ? `It looks into the diary during the call. This is for: ${d.forAssistants.map((a) => a.label).join(', ')}.` : 'None of the assistants on this account makes appointments, so nothing will be booked by phone.' }) : cannot())),
      part('Where the diary is kept', 'Choose Cal.com only if you already keep your appointments there.', chips(kind, 'Where the diary is kept')), own, cal.node,
      part('How you meet', 'The assistant says this when it books, so that nobody stands before a closed door. The alert to your team says it too.', chips(meet, 'How you meet')),
      part('What callers can choose from', 'The assistant offers only times between these two limits.', h('div', { class: 'two' }, field('Shortest notice', notice, 'How long before an appointment it can still be booked by phone.'), field('How many days ahead', ahead, 'The furthest day the assistant offers.'))),
      h('div', { class: 'savebar' }, out, unsaved, save));
    // What stands in the form, beside what stood there when it was opened. The two boxes for Cal.com's page and key are saved by themselves.
    const hours = () => times.now().map((x) => x.join()).join('|'), all = () => [hours(), String(on.checked), kind.value, meet.value, length.value, many.value, notice.value, ahead.value, cal.now()];
    const changed = () => !EXAMPLE && root.contains(form) && all().some((x, i) => x !== was[i]), look = () => { const it = changed(); unsaved.textContent = it ? 'You have unsaved changes.' : ''; form.classList.toggle('changed', it); };
    for (const type of ['input', 'change', 'click']) form.addEventListener(type, () => setTimeout(look));
    const leaves = () => onLeave(root, () => { if (changed()) toast(LEFT, true); });
    left[id] = { changed, again: () => { watch(); leaves(); return root; } };
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); out.replaceChildren();
      const body = { on: on.checked, kind: kind.value, meet: meet.value, noticeMinutes: Number(notice.value) };
      if (kind.value === 'own') {
        body.week = times.read(); if (!body.week) return;
        body.slotMinutes = Number(length.value); body.capacity = wholeIn(many, 1, 20); if (body.capacity == null) return;
      } else { body.calcomEventTypeId = cal.read(on.checked); if (body.calcomEventTypeId === undefined) return; }
      body.daysAhead = wholeIn(ahead, 1, 90); if (body.daysAhead == null) return;
      save.disabled = true;
      try {
        const r = await call('PATCH', `/api/v1/diary?from=${week}&days=7`, body), said = h('div', { class: `notice ${['failed', 'held'].includes(r.assistants) ? 'bad' : 'ok'}`, role: 'status', text: r.note });
        d = r; turn++;
        agenda(said); land(said);
      } catch (ex) { save.disabled = false; if (ex.status === 400) out.replaceChildren(h('div', { class: 'notice bad', style: 'margin:0', text: ex.message })); else fail(ex); } // what has to be put right stays
    });
    const leave = () => { if (first) welcome(); else agenda(); land(); };
    show(backTo(first ? 'Not now' : 'Back to the diary', () => (changed() ? confirmDo('Leave without saving?', 'Your changes to these settings are not saved yet.', 'Leave without saving', () => leave, false, 'Stay here') : leave())), head('Settings of the diary', reseller ? name : null), form);
    switched(); if (kind.value === 'calcom') cal.open();
    const was = all(); beside(); leaves();
  }
  // The business's own Cal.com. The address of its public page is enough. A key is for a page that is not public. Both are
  // saved by themselves, because only then can Cal.com say what callers can be booked into.
  function calcomPart(s, changed) {
    let has = d.hasCalcomKey, user = s.calcomUser || '', known = [], asked = false;
    const page = input({ inputmode: 'url', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, maxlength: 200, placeholder: 'cal.com/your-name', value: user ? `cal.com/${user}` : '' });
    const key = input({ type: 'password', autocomplete: 'off', maxlength: 200 }), pick = select([['', 'Choose one']], ''), state = h('p', { class: 'muted' }), said = h('div', { role: 'status' }), mail = h('div'), about = h('p', { class: 'hint' });
    const picked = field('What callers are booked into', pick, 'These are the event types of your Cal.com. The length and the free times come from there.');
    const say = (text, bad) => said.replaceChildren(text ? h('div', { class: `notice ${bad ? 'bad' : 'ok'}`, style: 'margin:0', text }) : '');
    // What stands in the way of booking an event type by phone, or what is good to know about it.
    const tell = () => { const t = known.find((x) => String(x.id) === pick.value); about.textContent = !t ? '' : t.cannot ? `The assistant cannot book this one. ${t.cannot}` : t.toConfirm ? 'You confirm each of these in Cal.com. Until then the assistant only says that it is asked for.' : ''; about.classList.toggle('late', !!t?.cannot); };
    const draw = (types) => {
      known = types; const was = pick.value || String(s.calcomEventTypeId || ''), list = types.map((t) => [String(t.id), `${t.title}${t.minutes ? ` (${inWords(t.minutes)})` : ''}${t.cannot ? ', not by phone' : ''}`]);
      if (was && !list.some(([id]) => id === was)) list.push([was, types.length ? 'The one chosen before, which is not in your Cal.com any more' : 'The one chosen before']);
      pick.replaceChildren(...select([['', 'Choose one'], ...list], was).children); pick.value = was;
      state.textContent = has ? 'A key is saved. It is not shown again.' : 'No key is saved.'; drop.hidden = !has; away.hidden = !user; picked.hidden = !has && !user; tell();
    };
    const keep = async (body, box, b) => {
      b.disabled = true; const booked = d.on;
      try { const r = await call('PUT', '/api/v1/diary/calcom', body); if (!('user' in body)) key.value = ''; user = s.calcomUser = r.calcomUser || ''; page.value = user ? `cal.com/${user}` : ''; has = d.hasCalcomKey = r.hasCalcomKey; flag(box, '');
        // An event type that is not in the new list is not chosen any more, and the diary may have been switched off for it.
        s.calcomEventTypeId = r.calcomEventTypeId || null; d.on = r.on; changed(); if (r.eventTypes.length && !r.eventTypes.some((t) => String(t.id) === pick.value)) pick.value = '';
        draw(r.eventTypes.length || !(user || has) ? r.eventTypes : (await call('GET', '/api/v1/diary/calcom')).eventTypes); say(r.note, booked && !r.on); if (has || user) pick.focus(); else box.focus(); }
      catch (e) { if (e.status === 400) { if (box.value) flag(box, e.message); else say(e.message, true); } else fail(e); }
      b.disabled = false;
    };
    const find = () => { if (!page.value.trim()) flag(page, 'Enter the address of your Cal.com page, for example cal.com/your-name.'); else keep({ user: page.value.trim() }, page, look); };
    const enter = () => { if (!key.value.trim()) flag(key, 'Paste the key from Cal.com here.'); else keep({ key: key.value.trim() }, key, store); };
    const look = quiet('Find my page', find), away = button('Remove the page', { kind: 'danger', onclick: () => keep({ user: '' }, page, away) });
    const store = quiet('Save the key', enter), drop = button('Remove the key', { kind: 'danger', onclick: () => keep({ key: '' }, key, drop) });
    for (const [box, go] of [[page, find], [key, enter]]) box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }); // the form around it would be sent without it
    pick.addEventListener('change', tell);
    const byKey = h('details', { open: has && !user }, h('summary', { text: 'My page is not public: use a key instead' }), state, h('div', { class: 'inline' }, field('Cal.com key', key, 'Make one in Cal.com under Settings, Developer. It begins with cal_.'), store, drop));
    draw([]);
    return {
      node: h('div'), body: [mail, h('div', { class: 'inline' }, field('Your Cal.com page', page, 'The address you give to people who want to book. No key is needed.'), look, away), byKey, said, picked, about],
      async open() {
        if (asked) return; asked = true;
        // Cal.com wants an e-mail address with every booking, and a caller has none to give. Without the business's own the diary is not switched on.
        call('GET', '/api/v1/me').then((r) => { if (!r.client.email) mail.replaceChildren(h('div', { class: 'notice', style: 'margin:0', text: `Cal.com needs an e-mail address for each booking, and there is none on this account. ${reseller ? 'Enter one under "Edit details" on the client\'s page' : 'Ask us to add yours'}, then switch the diary on.` })); }, () => {});
        if (has || user) try { draw((await call('GET', '/api/v1/diary/calcom')).eventTypes); } catch (e) { asked = false; say(e.message, true); }
      },
      now: () => pick.value,
      // The number of the event type, null for none, or undefined after pointing at what is missing.
      read(needed) {
        if (needed && !has && !user) { flag(page, 'Enter the address of your Cal.com page first.'); return undefined; }
        if (needed && !pick.value) { flag(pick, 'Choose what callers are booked into.'); return undefined; }
        return pick.value ? Number(pick.value) : null;
      },
    };
  }

  await load();
  if (d.configured) agenda(); else welcome();
  return root;
}

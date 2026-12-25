// The diary: when a business has time, and who comes when. One screen, used by the client portal and by the reseller's
// console. The assistant books in it during a call; here people look at the week, enter, move and cancel by hand, close
// days and choose the settings.
import { h, head, tag, field, input, select, flag, toast, fail, dialog, confirmDo, copy, num, phone, PHONE_HELP, now, istDay, istInput, longDay, clockTime, atTime } from './ui.js';
import { numberLine } from './people.js';

const button = (text, onclick, cls = 'btn small quiet', more = {}) => h('button', { class: cls, type: 'button', text, onclick, ...more });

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
  const more = button('Add a time', () => { add(['', '']); rows.at(-1).from.focus(); }, 'btn small quiet', { 'aria-label': `Add a time on ${name}` });
  const tidy = () => { shut.hidden = rows.length > 0; more.hidden = rows.length >= RANGES; };
  const box = (value, what) => input({ type: 'time', value, 'aria-label': `${name}, ${what}`, id: `t${Math.random().toString(36).slice(2, 8)}` });
  function add([a, b]) {
    const row = { from: box(a, 'open from'), to: box(b === '24:00' ? '00:00' : b, 'open until') };
    row.node = h('div', { class: 'range' }, row.from, h('span', { text: 'to' }), row.to, button('Remove', () => { flag(row.from, ''); rows = rows.filter((r) => r !== row); row.node.remove(); tidy(); more.focus(); }, 'x', { 'aria-label': `Remove this time on ${name}` }));
    rows.push(row); list.append(row.node); tidy();
  }
  const set = (times) => { rows = []; list.replaceChildren(); times.forEach(add); tidy(); };
  return {
    node: h('div', { class: 'field weekday', role: 'group', 'aria-label': name }, h('span', { class: 'lab', text: name }), h('div', { class: 'times' }, shut, list, h('div', { class: 'row-actions' }, more, extra))),
    set, times: () => rows.map((r) => [r.from.value, r.to.value]), flag: ([i, which, why]) => flag(rows[i][which], why),
  };
}
function weekTimes(week) {
  const first = button('Use these times from Tuesday to Saturday', () => { for (const [k] of DAYS.slice(1, 6)) days[k].set(days.mon.times()); toast('Monday\'s times now stand from Tuesday to Saturday.'); });
  const days = Object.fromEntries(DAYS.map(([k, name]) => [k, dayTimes(name, k === 'mon' ? first : null)]));
  for (const [k] of DAYS) days[k].set(week[k] || []);
  return {
    node: h('div', { class: 'week' }, DAYS.map(([k]) => days[k].node)),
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

// ---------------------------------------------------------------- the screen
const CANNOT = 'The assistants of this account run on a voice service that cannot look into a diary during a call, so this cannot be switched on.';

// `call(method, path, body)` asks the server for the right client. `reseller`: the person acts for that client.
export async function diaryScreen({ call, reseller = false, name = '', back = null }) {
  const root = h('div', { class: 'diary' });
  let week = mondayOf(istDay()), d = null, turn = 0;
  let ring = []; // appointments in a time that was closed after they were made: these people have to be rung
  // Two weeks turned over quickly are two answers: only the one asked for last is shown.
  const load = async () => { const mine = ++turn, got = await call('GET', `/api/v1/diary?from=${week}&days=7`); if (mine === turn) d = got; return mine === turn; };

  function show(...parts) { root.replaceChildren(...parts.flat(Infinity).filter(Boolean)); }
  const top = (sub, ...tools) => head('Diary', `${reseller && name ? `${name}. ` : ''}${sub}`, ...tools.filter(Boolean), back ? button('Back to the client', back) : null);
  const land = (node) => { const at = node || root.querySelector('h1'); at.closest('details')?.setAttribute('open', ''); at.setAttribute('tabindex', -1); at.focus(); };

  // ---- the first time ----
  function welcome() {
    show(top('When there is time for appointments, and who comes when.'), h('div', { class: 'panel' },
      h('h2', { class: 'sub first', text: 'Let the assistant book appointments' }),
      h('p', { text: 'When a caller wants an appointment, the assistant looks into this diary during the call, offers the times that are free and books the one the caller chooses. Every appointment is listed here, and you can enter, move and cancel them by hand as well.' }),
      h('p', { class: 'gap', text: 'Until it is set up, the assistant takes a message and somebody has to ring back to agree on a time.' }),
      d.engineCanBook ? null : cannot(),
      h('p', { class: 'gap' }, button('Set up the diary', () => { settings(); land(); }, 'btn'))));
  }
  const cannot = () => h('div', { class: 'notice gap' }, CANNOT, reseller ? ' Under "Edit details" on the client\'s page you can choose Bolna as the voice engine: its assistants can do it.' : ' Ask us to change that.', ' Appointments can still be entered by hand.');

  // ---- the agenda ----
  // Reads the week again and draws it. The keyboard goes to what has just been said, or to the appointment it was about.
  async function refresh(said, ref) {
    try { if (!(await load())) return; } catch (e) { fail(e); return; }
    agenda(said); land(said || [...root.querySelectorAll('.days [data-ref]')].find((n) => n.dataset.ref === ref));
  }
  // `said` stands above the week until the next step: what became of the last one, and who still has to be told.
  function agenda(said) {
    const own = d.settings.kind === 'own', label = h('h2', { class: 'sub first', role: 'status' }), list = h('div');
    const draw = () => {
      const today = istDay(), days = d.days.map((x) => dayPart(x, own)), over = d.days.filter((x) => x.day < today).length;
      // In the week that is running the days gone by are folded up, so that a phone opens on today.
      const early = over && over < 7 ? d.days.slice(0, over).flatMap((x) => x.bookings).filter((b) => b.status === 'booked').length : 0;
      label.textContent = weekName(week);
      list.replaceChildren(...(over && over < 7 ? [h('details', { class: 'steps-done earlier' }, h('summary', { text: `Earlier this week (${early ? `${num(early)} ${early === 1 ? 'appointment' : 'appointments'}` : 'no appointments'})` }), h('div', { class: 'days' }, days.slice(0, over)))] : []), h('div', { class: 'days' }, days.slice(over < 7 ? over : 0)));
    };
    const to = async (monday) => {
      week = monday; list.setAttribute('aria-busy', 'true');
      try { if (await load()) draw(); } catch (e) { week = d.days[0].day; fail(e); }
      list.removeAttribute('aria-busy');
    };
    show(
      top(own ? 'Who comes when. What the assistant books on a call is listed here at once.' : 'What the assistant booked. The free times come from Cal.com, so add and move appointments there.',
        own ? button('Add an appointment', () => appointment(), 'btn small') : null, own ? button('Close days or hours', closing) : null, button('Settings', () => { settings(); land(); })),
      said, ring.length ? ringList() : null,
      d.on ? null : h('div', { class: 'notice' }, h('strong', { text: 'The assistant does not book in this diary. ' }), d.engineCanBook ? 'It is switched off, so callers who want an appointment leave a message.' : CANNOT, d.engineCanBook ? h('p', { class: 'gap' }, button('Switch it on in the settings', () => { settings(); land(); })) : null),
      h('div', { class: 'weekbar' }, label, h('div', { class: 'row-actions' }, button('Previous week', () => to(addDays(week, -7))), button('This week', () => to(mondayOf(istDay()))), button('Next week', () => to(addDays(week, 7))))),
      list, d.feedUrl ? calendar() : d.configured && !d.on ? oldAddress() : null);
    draw();
  }
  function dayPart(x, own) {
    const today = x.day === istDay(), shut = !x.open.length || x.blocks.some((b) => closedOn(b, x.day) === 'Closed all day');
    return h('section', { class: `day${today ? ' today' : ''}`, 'aria-label': x.label },
      h('div', {}, h('h3', {}, x.label, today ? [' ', tag('info', 'Today')] : null), own ? h('p', { class: shut ? 'shut' : 'muted', text: shut ? 'Closed' : `Open ${openTimes(x.open)}` }) : null),
      h('div', { class: 'what' },
        x.blocks.map((b) => h('div', { class: 'block' }, h('p', {}, h('strong', { text: closedOn(b, x.day) }), b.note ? `: ${b.note}` : ''), button('Remove', () => reopen(b), 'btn small quiet', { 'aria-label': `Remove this closed time: ${closedTime(b)}` }))),
        x.bookings.length ? h('ul', { class: 'appts' }, x.bookings.map((b) => entry(b, own))) : own && shut ? null : h('p', { class: 'muted', text: 'No appointments' })));
  }
  function entry(b, own, full = false) {
    const gone = b.status !== 'booked', who = b.name || 'Name no longer kept', ahead = !gone && new Date(b.end) > now();
    return h('li', { class: gone ? 'gone' : null, 'data-ref': b.ref },
      h('div', { class: 'at' }, h('b', { text: full ? atTime(b) : clockTime(b.time) }), h('span', { class: 'muted', text: inWords(b.minutes) })),
      h('div', { class: 'whom' }, h('p', {}, h('b', { text: who }), gone ? [' ', h('span', { class: 'tag', text: 'Cancelled' })] : null),
        !b.number ? h('p', { class: 'muted', text: 'No number given' }) : gone ? h('p', { class: 'no', text: b.number }) : numberLine(b),
        b.reason ? h('p', { class: 'about', text: b.reason }) : null, h('p', { class: 'muted', text: b.source === 'call' ? 'Booked by the assistant' : 'Entered by hand' })),
      ahead ? h('div', { class: 'row-actions' }, own && !b.inCalcom ? button('Move', () => appointment(b), 'btn small quiet', { 'aria-label': `Move the appointment of ${who}, ${atTime(b)}` }) : null,
        button('Cancel', () => cancel(b), 'btn small danger', { 'aria-label': `Cancel the appointment of ${who}, ${atTime(b)}` })) : null);
  }
  // Nobody tells the person that something changed: the sentence of the server says so, with the number to ring beside it.
  const tell = (r) => h('div', { class: 'notice', role: 'status' }, h('p', {}, h('strong', { text: `${r.booking.name}, ${atTime(r.booking)}. ` }), r.note), r.booking.number ? numberLine(r.booking) : null);
  const settled = (b) => { ring = ring.filter((x) => x.ref !== b.ref); };
  const ringList = () => h('div', { class: 'notice' },
    h('p', {}, h('strong', { text: `${ring.length === 1 ? 'One appointment is' : `${num(ring.length)} appointments are`} in the time you closed. ` }), `${ring.length === 1 ? 'It still stands, and nobody has told this person.' : 'They still stand, and nobody has told these people.'} Ring them, then move or cancel ${ring.length === 1 ? 'it' : 'each one'}.`),
    h('ul', { class: 'appts' }, ring.map((b) => entry(b, true, true))), button('Hide this list', () => { ring = []; agenda(); land(); }));

  // ---- one appointment: a new one, or `b` at another time ----
  const soonest = () => (week <= istDay() && istDay() < addDays(week, 7) ? istDay() : week); // the day a form begins with: one of the week on the screen
  function appointment(b = null) {
    const day = input({ type: 'date', value: b?.day || soonest() }), time = input({ type: 'time', value: b?.time || '' });
    const who = input({ autocomplete: 'off', maxlength: 80 }), tel = input({ type: 'tel', inputmode: 'tel', autocomplete: 'off', placeholder: '98290 12345' }), about = input({ autocomplete: 'off', maxlength: 200 });
    const go = h('button', { class: 'btn', type: 'submit', text: b ? 'Move the appointment' : 'Add the appointment' });
    const form = h('form', { class: 'form', novalidate: true }, b ? h('p', { text: `${b.name}, now on ${atTime(b)}.` }) : null, h('div', { class: 'two pair' }, field('Day', day), field('Time (India time)', time)),
      b ? null : [field('Name', who), field('Mobile number (optional)', tel, 'So that somebody can ring if the time changes.'), field('What it is about (optional)', about)], h('div', {}, go));
    const sheet = dialog(b ? 'Move an appointment' : 'Add an appointment', form);
    const send = (more) => { const at = { date: day.value, time: time.value, ...more }; return b ? call('PATCH', `/api/v1/diary/bookings/${b.ref}`, at) : call('POST', '/api/v1/diary/bookings', { ...at, name: who.value.trim(), number: tel.value.trim(), reason: about.value.trim() }); };
    const done = (r) => { sheet.close(); if (b) settled(b); else toast(`Entered: ${atTime(r.booking)}, ${r.booking.name}`); week = mondayOf(r.booking.day); refresh(b ? tell(r) : null, r.booking.ref); };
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
        sheet.close(); ring = [...ring.filter((x) => !r.affected.some((y) => y.ref === x.ref)), ...r.affected]; week = mondayOf(from.value);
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
    h('p', { class: 'gap' }, button('End the address', () => confirmDo('End the calendar address?', 'Calendar apps that use it stop getting appointments. A new one is made when the diary is switched on again.', 'End the address', async () => { await call('POST', '/api/v1/diary/feed', {}); return 'The address does not work any more.'; }, true, 'Keep it'))));
  function calendar() {
    const address = h('pre', { class: 'secret', text: d.feedUrl });
    return h('section', { class: 'panel feed' }, h('h2', { class: 'sub first', text: 'See it in your calendar app' }),
      h('p', { text: 'In Google Calendar on a computer, press + beside "Other calendars", choose "From URL" and paste this address. New appointments can take some hours to show up there.' }), address,
      h('div', { class: 'row-actions' }, button('Copy the address', () => copy(address.textContent, address), 'btn small'),
        button('Make a new address', () => confirmDo('Make a new address?', 'The address used so far stops working at once. Every calendar app that has it must be given the new one.', 'Make a new address', async () => { const r = await call('POST', '/api/v1/diary/feed', {}); return () => { d.feedUrl = address.textContent = r.feedUrl; toast('This is the new address.'); }; }, true))),
      h('p', { class: 'muted', text: 'Whoever has this address can read the appointments, with names and numbers. Give it only to people who may see them. If it got into the wrong hands, make a new one.' }));
  }

  // ---- the settings ----
  function settings() {
    const s = d.settings, first = !d.configured, able = d.engineCanBook;
    const on = input({ type: 'checkbox', checked: able && (first || d.on), disabled: !able }), kind = select([['own', 'Here'], ['calcom', 'In Cal.com']], s.kind);
    const times = weekTimes(first && d.proposedWeek ? d.proposedWeek : s.week);
    const length = choices([10, 15, 20, 30, 45, 60, 90, 120, 180, 240], s.slotMinutes, inWords), many = input({ type: 'number', inputmode: 'numeric', min: 1, max: 20, step: 1, value: s.capacity });
    const notice = choices([0, 30, 60, 120, 240, 1440, 2880, 10080], s.noticeMinutes, (n) => (n ? inWords(n) : 'None')), ahead = input({ type: 'number', inputmode: 'numeric', min: 1, max: 90, step: 1, value: s.daysAhead });
    const cal = calcomPart(s), out = h('div', { role: 'alert' }), save = h('button', { class: 'btn', type: 'submit' });
    const own = h('div', { class: 'form' },
      h('div', {}, h('h2', { class: 'sub first', text: 'When appointments are possible' }),
        h('p', { class: first && d.proposedWeek ? 'notice' : 'muted', text: first && d.proposedWeek ? `These times were read from the opening hours line ("${d.hours}"). Check every day before you save.` : 'Leave out breaks: add a second time for the afternoon instead. 12:00 am as an end means midnight.' })),
      times.node, h('div', { class: 'two' }, field('Length of an appointment', length), field('How many at the same time', many, 'More than 1 when several people work side by side.')));
    const switched = () => { own.hidden = kind.value !== 'own'; cal.node.hidden = kind.value === 'own'; save.textContent = on.checked && !d.on ? 'Save and switch on' : !on.checked && d.on ? 'Save and switch off' : 'Save'; };
    kind.addEventListener('change', () => { switched(); if (kind.value === 'calcom') cal.open(); }); on.addEventListener('change', switched);
    const form = h('form', { class: 'form panel', novalidate: true },
      h('div', { class: 'field' }, h('label', { class: 'check' }, on, h('span', { text: 'The assistant books appointments' })),
        able ? h('span', { class: 'hint', text: d.forAssistants.length ? `It looks into the diary during the call. This is for: ${d.forAssistants.map((a) => a.label).join(', ')}.` : 'None of the assistants on this account makes appointments, so nothing will be booked by phone.' }) : cannot()),
      field('Where the diary is kept', kind, 'Choose Cal.com only if you already keep your appointments there.'), own, cal.node,
      h('div', { class: 'two' }, field('Shortest notice', notice, 'How long before an appointment it can still be booked by phone.'), field('How many days ahead', ahead, 'The furthest day the assistant offers.')),
      out, h('div', {}, save));
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); out.replaceChildren();
      const body = { on: on.checked, kind: kind.value, noticeMinutes: Number(notice.value) };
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
    show(top('Settings', button(first ? 'Not now' : 'Back to the diary', () => { if (first) welcome(); else agenda(); land(); })), form);
    switched(); if (kind.value === 'calcom') cal.open();
  }
  // The business's own Cal.com. The key is saved by itself, because only then can Cal.com say what callers can be booked into.
  function calcomPart(s) {
    let has = d.hasCalcomKey, asked = false;
    const key = input({ type: 'password', autocomplete: 'off', maxlength: 200 }), pick = select([['', 'Choose one']], ''), state = h('p', { class: 'muted' }), said = h('div', { role: 'status' }), mail = h('div');
    const picked = field('What callers are booked into', pick, 'These are the event types of your Cal.com. The length and the free times come from there.');
    const say = (text, bad) => said.replaceChildren(text ? h('div', { class: `notice ${bad ? 'bad' : 'ok'}`, style: 'margin:0', text }) : '');
    const draw = (types) => {
      const was = pick.value || String(s.calcomEventTypeId || ''), list = types.map((t) => [String(t.id), t.minutes ? `${t.title} (${inWords(t.minutes)})` : t.title]);
      if (was && !list.some(([id]) => id === was)) list.push([was, types.length ? 'The one chosen before, which is not in your Cal.com any more' : 'The one chosen before']);
      pick.replaceChildren(...select([['', 'Choose one'], ...list], was).children); pick.value = was;
      state.textContent = has ? 'A key is saved. It is not shown again.' : 'No key is saved yet.'; drop.hidden = !has; picked.hidden = !has;
    };
    const keep = async (value, b) => {
      b.disabled = true;
      try { const r = await call('PUT', '/api/v1/diary/calcom', { key: value }); has = d.hasCalcomKey = r.hasCalcomKey; key.value = ''; flag(key, ''); draw(r.eventTypes); say(r.note); if (has) pick.focus(); else key.focus(); }
      catch (e) { if (e.status === 400) { if (value) flag(key, e.message); else say(e.message, true); } else fail(e); }
      b.disabled = false;
    };
    const enter = () => { if (!key.value.trim()) flag(key, 'Paste the key from Cal.com here.'); else keep(key.value.trim(), store); };
    const store = button('Save the key', enter), drop = button('Remove the key', () => keep('', drop), 'btn small danger');
    key.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); enter(); } }); // the form around it would be sent without the key
    draw([]);
    return {
      node: h('div', { class: 'form' }, h('div', {}, h('h2', { class: 'sub first', text: 'Your Cal.com' }), state), mail,
        h('div', { class: 'inline' }, field('Cal.com key', key, 'Make one in Cal.com under Settings, Developer. It begins with cal_.'), store, drop), said, picked),
      async open() {
        if (asked) return; asked = true;
        // Cal.com wants an e-mail address with every booking, and a caller has none to give. Without the business's own the diary is not switched on.
        call('GET', '/api/v1/me').then((r) => { if (!r.client.email) mail.replaceChildren(h('div', { class: 'notice', style: 'margin:0', text: `Cal.com needs an e-mail address for each booking, and there is none on this account. ${reseller ? 'Enter one under "Edit details" on the client\'s page' : 'Ask us to add yours'}, then switch the diary on.` })); }, () => {});
        if (has) try { draw((await call('GET', '/api/v1/diary/calcom')).eventTypes); } catch (e) { asked = false; say(e.message, true); }
      },
      // The number of the event type, null for none, or undefined after pointing at what is missing.
      read(needed) {
        if (needed && !has) { flag(key, 'Save the key first.'); return undefined; }
        if (needed && !pick.value) { flag(pick, 'Choose what callers are booked into.'); return undefined; }
        return pick.value ? Number(pick.value) : null;
      },
    };
  }

  await load();
  if (d.configured) agenda(); else welcome();
  return root;
}

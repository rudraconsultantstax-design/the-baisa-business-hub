// The report: what the assistant did for a business in one month. One screen, used by the client portal and by the
// reseller's console. The same figures go out by WhatsApp on the 1st, and that is switched on and off here as well.
import { h, icon, button, head, kpis, field, input, select, flag, toast, fail, confirmDo, ranked, columns, hourly, num, when, day, now, istDay, istMonth, monthName, hour, phone } from './ui.js';
import { versus } from './figures.js';

const quiet = (text, onclick, more = {}) => button(text, { kind: 'quiet', onclick, ...more });
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

// This month and the twelve before it, newest first.
export function monthsBack(month, n = 12) {
  const [y, m] = month.split('-').map(Number);
  return Array.from({ length: n + 1 }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
}
// A month that is still running is named with its days: a printed page has to say how far it goes.
const soFar = (r) => { const d = Number(istDay().slice(8)); return `${!r.running ? '' : d === 1 ? '1 ' : `1 to ${d} `}${monthName(r.month)}`; };
// versus() goes by the calls of the month before to see whether there were enough of them. A figure that is not known
// for one of the two months is not compared.
export const beside = (r, key, value = r[key]) => (r.before && value != null && r.before[key] != null ? versus(value, { ...r.before, answered: r.before.calls }, key) : '');

export function headline(r) {
  const plan = r.plan?.includedMinutes, minutes = Math.round(r.minutes);
  return [
    { label: 'Calls in all', value: num(r.calls), note: beside(r, 'calls') },
    { label: 'Calls answered', value: num(r.answered) },
    r.whileClosed == null ? { label: 'Came in while closed', value: 'Not known', quiet: true, note: 'see below' } : { label: 'Came in while closed', value: num(r.whileClosed) },
    r.booked == null ? { label: 'Appointments booked', value: 'Diary is off', quiet: true, note: 'see below' } : { label: 'Appointments booked', value: num(r.booked), note: beside(r, 'booked') },
    { label: 'Messages taken', value: num(r.messages), note: !r.messages ? '' : r.waiting ? `${num(r.waiting)} still ${r.waiting === 1 ? 'waits' : 'wait'} for an answer` : 'all dealt with', alert: r.waiting > 0 },
    { label: 'Hot leads', value: num(r.hotLeads), note: r.hotLeads ? 'ready to buy, or in a hurry' : '' },
    { label: 'People reached', value: num(r.reached), note: 'on calls it placed' },
    { label: 'Minutes used', value: num(minutes), note: [!plan ? '' : r.plan.trialMinutes != null ? `${num(Math.round(r.plan.trialMinutes))} of the ${num(plan)} free trial minutes are used` : `of ${num(plan)} in the ${r.plan.trial ? 'whole free trial' : 'plan'}`, beside(r, 'minutes', minutes)].filter(Boolean).join(', ') },
  ];
}

// The month in one sentence, for the top of the page: what came of the calls, and nothing that did not happen.
export function inShort(r) {
  const did = [r.answered ? `answered ${plural(r.answered, 'call')}` : r.reached ? `reached ${plural(r.reached, 'person', 'people')}` : '', r.booked ? `booked ${plural(r.booked, 'appointment')}` : r.messages ? `took ${plural(r.messages, 'message')}` : ''].filter(Boolean);
  const [name, year] = monthName(r.month).split(' ');
  return `In ${r.running ? `${name} so far` : `${name} ${year}`} the assistant ${did.join(' and ') || `was on ${plural(r.calls, 'call')}`}.`;
}
const spoken = (s) => { const n = Math.round(s || 0), m = Math.floor(n / 60); return [m ? plural(m, 'minute') : '', n % 60 || !m ? plural(n % 60, 'second') : ''].filter(Boolean).join(' '); };
// How a call ended, as what the person on the phone wanted.
const WANTED = { booked: 'Booked an appointment', hot_lead: 'Ready to buy, or in a hurry', enquiry: 'Had a question', callback: 'Asked for a later call', needs_human: 'Wanted to speak to a person', confirmed: 'Confirmed an appointment', already_paid: 'Had already paid',
  not_interested: 'Not interested', wrong_number: 'Wrong number', opt_out: 'Wants no more calls', no_response: 'Nobody spoke', completed: 'Something else' };

// `call(method, path, body)` asks the server for the right client. `open` holds what leads to the places where something
// can be put right: { diary(), hours(), messages() }. A place that is not given gets no button.
export async function reportScreen({ call, open, reseller = false, name = '', back = null }) {
  const read = (month) => call('GET', `/api/v1/report?month=${month}`), current = istMonth();
  const [first, { client }] = await Promise.all([read(current), call('GET', '/api/v1/me')]);
  let got = first, c = client, turn = 0;
  const pick = select(monthsBack(current).map((m) => [m, m === current ? `${monthName(m)}, so far` : monthName(m)]), current), page = h('div', { class: 'sheet-of-paper' }), post = h('div', { class: 'noprint' });
  pick.addEventListener('change', async () => {
    const mine = ++turn; page.setAttribute('aria-busy', 'true');
    try { const r = await read(pick.value); if (mine === turn) { got = r; draw(); } } catch (e) { if (mine === turn) { pick.value = got.report.month; fail(e); } }
    if (mine === turn) page.removeAttribute('aria-busy');
  });
  draw();
  return h('div', { class: 'report' }, back ? h('button', { class: 'back noprint', type: 'button', onclick: back }, icon('left', 18), 'Back to the client') : null, head('Report', `What the assistant did for ${reseller ? name : 'you'} in one month.`, field('Month', pick), h('button', { class: 'btn small', type: 'button', 'aria-label': 'Print or save as PDF', onclick: () => window.print() }, icon('print', 18), h('span', { class: 'words', text: 'Print or save as PDF' }))), page, post);

  function draw() {
    const r = got.report, some = r.calls || r.booked;
    page.replaceChildren(...[
      h('header', { class: 'mast' }, h('p', {}, `${c.name}, ${soFar(r)}`, h('span', { class: 'asof', text: `As it stood on ${day(now())}` })), h('h2', { role: 'status', text: some ? inShort(r) : r.running ? 'No calls yet this month.' : `There were no calls in ${monthName(r.month)}.` }),
        some ? null : h('p', { text: r.running ? 'The figures appear here with the first one.' : 'Choose another month above.' })),
      some ? figures(r) : null,
    ].flat(Infinity).filter(Boolean));
    post.replaceChildren(sending());
  }
  function figures(r) {
    const span = monthName(r.month), all = headline(r), by = (label) => all.find((i) => i.label === label), own = ['Came in while closed', 'Appointments booked', 'Messages taken'];
    const one = (item, { say, go, text = [] }) => h('section', { class: `panel one${item.alert ? ' waits' : ''}` }, h('h3', { text: item.label }), h('p', { class: item.quiet ? 'big quiet' : 'big', text: item.value }), text.filter(Boolean).map((t) => h('p', { text: t })), go ? quiet(say, go, { class: 'btn small quiet noprint' }) : null);
    const rang = hourly(r.byHour, { unit: 'answered calls', span }), days = columns(r.byDay, { month: r.month });
    peak(rang, r.byHour); peak(days, daysOf(r));
    return [
      h('div', { class: 'worth' }, proof(r), h('div', { class: 'ones' },
        one(by('Appointments booked'), { say: 'Open the diary', go: open?.diary, text: r.booked == null ? ['No appointments are counted, because the diary is switched off: callers who want an appointment leave a message.'] : ['By the assistant, during the call.', by('Appointments booked').note && `That is ${by('Appointments booked').note}.`] }),
        one(by('Messages taken'), { say: 'See who is waiting', go: r.waiting ? open?.messages : null, text: [r.messages ? (r.waiting ? `${r.dealtWith ? `${num(r.dealtWith)} dealt with, ` : ''}${by('Messages taken').note}.` : 'All dealt with.') : 'Nobody had to be rung back.'] }))),
      kpis(all.filter((i) => !own.includes(i.label))),
      h('div', { class: 'cols', style: `--rows:${Object.values(r.outcomes || {}).filter(Boolean).length}` }, // the chart is as tall as the list beside it
        h('section', { class: 'panel' }, h('h3', { text: 'When people rang' }), h('p', { class: 'muted', text: r.busiest == null ? 'Answered calls, by the hour.' : `Most calls came between ${hour(r.busiest)} and ${hour(r.busiest + 1)}.` }), rang),
        h('section', { class: 'panel' }, h('h3', { text: 'What people wanted' }), h('p', { class: 'muted', text: 'Every finished call, by how it ended.' }), ranked(Object.fromEntries(Object.entries(r.outcomes || {}).map(([k, v]) => [WANTED[k] || k, v])), { empty: 'No finished calls in this month.' }))),
      h('section', { class: 'panel' }, h('h3', { text: 'All calls, day by day' }),
        r.calls ? h('p', { class: 'muted', text: `A call took ${spoken(r.avgSeconds)} on average.${r.rating == null ? '' : ` Callers who were asked gave ${num(r.rating, 1)} of 5.`}${r.doNotCall ? ` ${num(r.doNotCall)} asked for no more calls and ${r.doNotCall === 1 ? 'is' : 'are'} on the do-not-call list.` : ''}` }) : null, days),
    ];
  }
  // What the business would have missed: the calls that came in when nobody was there. The bar is all answered calls.
  function proof(r) {
    if (r.whileClosed == null) return h('section', { class: 'panel one' }, h('h3', { text: 'Answered while you were closed' }), h('p', { class: 'big quiet', text: 'Not known' }),
      h('p', { text: 'How many calls came in while closed is not known, because the opening hours are missing or could not be read. Write them like this: Mon-Sat 10 am to 7 pm.' }), open?.hours ? quiet(reseller ? 'Go to the client\'s details' : 'Enter the opening hours', open.hours, { class: 'btn small quiet noprint' }) : null);
    if (!r.answered) return h('section', { class: 'panel one' }, h('h3', { text: 'Answered while you were closed' }), h('p', { class: 'big', text: '0' }), h('p', { text: `Nobody rang in ${monthName(r.month)}. The calls below are the ones the assistant placed.` }));
    const share = Math.round(r.whileClosed / r.answered * 100), open1 = r.answered - r.whileClosed, part = !open1 ? 'every call' : share > 99 ? 'almost every call' : `${share || 'less than 1'}% of the calls`;
    return h('section', { class: 'proof' }, h('h3', { text: 'Answered while you were closed' }), h('p', { class: 'big', text: num(r.whileClosed) }),
      h('p', { text: r.whileClosed ? `${r.whileClosed === 1 ? 'This call' : 'These calls'} came in outside your opening hours, and the assistant picked up. That is ${part} it answered.` : 'Every call this month came in during your opening hours.' }),
      h('div', { class: 'split', role: 'img', 'aria-label': `${num(r.whileClosed)} answered while closed, ${num(open1)} in your opening hours` }, h('div', { class: 'parts' }, r.whileClosed ? h('i', { style: `flex:${r.whileClosed}` }) : null, open1 ? h('i', { style: `flex:${open1}` }) : null),
        h('div', { class: 'names' }, h('span', { text: `${num(r.whileClosed)} while closed` }), h('span', { text: `${num(open1)} in opening hours` }))));
  }
  function daysOf(r) { return Array.from({ length: 31 }, (_, i) => r.byDay?.[`${r.month}-${String(i + 1).padStart(2, '0')}`] || 0); }
  // The number stands on the tallest column only; the others say theirs when they are pointed at.
  function peak(chart, values) { const most = Math.max(...values), at = values.indexOf(most); if (most) chart.querySelectorAll('.c')[at]?.setAttribute('data-n', num(most)); }

  // ---- by WhatsApp ----
  // Each of the three messages can be missing its template.
  function cannotSend({ ready, noticesReady, callsReady }) {
    if (ready && noticesReady && callsReady) return null;
    if (!ready && !noticesReady && !callsReady) return h('div', { class: 'notice' }, reseller ? 'WhatsApp messages to clients are not set up yet, so nothing is sent. Put CLIENT_MESSAGE_URL, or an Interakt key with INTERAKT_TPL_CLIENT_REPORT, INTERAKT_TPL_CLIENT_APPOINTMENT and INTERAKT_TPL_CLIENT_CALL, in the settings of this server.' : 'Sending by WhatsApp is not switched on yet, so nothing is sent. Ask us to switch it on.');
    const lacks = [[ready, 'the monthly report', 'INTERAKT_TPL_CLIENT_REPORT'], [noticesReady, 'messages about new appointments', 'INTERAKT_TPL_CLIENT_APPOINTMENT'], [callsReady, 'messages about waiting callers', 'INTERAKT_TPL_CLIENT_CALL']].filter(([ok]) => !ok);
    return h('div', { class: 'notice' }, `Not switched on yet: ${lacks.map(([, what]) => what).join(' and ')}. ${reseller ? `Missing in the settings of this server: ${lacks.map(([, , key]) => key).join(', ')}.` : 'Ask us to switch it on.'}`);
  }
  function sending() {
    const team = got.monthly.to === 'team', whole = monthName(got.report.month);
    const check = (on, text, hint) => { const box = input({ type: 'checkbox', checked: on }); return { box, row: h('div', { class: 'field' }, h('label', { class: 'check' }, box, h('span', { text })), h('span', { class: 'hint', text: hint })) }; };
    const monthly = check(got.monthly.on, 'Send the report on the 1st', 'It covers the month before. A month without calls sends nothing.');
    const calls = check(c.callNotice !== false, 'Send a message when a caller waits for an answer', 'At once after the call: who rang, what they want, when to ring back, and what they were promised.');
    const which = select([['urgent', 'Only calls that need somebody'], ['every_message', 'Every message taken on an incoming call']], c.alertOn || 'urgent');
    const each = check(c.bookingNotice !== false, 'Send a message for every new appointment', 'When the assistant has booked one, with the name, the time and the number.');
    const to = input({ type: 'tel', inputmode: 'tel', autocomplete: 'off', value: c.noticePhone || '', placeholder: '98290 12345' }), save = h('button', { class: 'btn small', type: 'submit', text: 'Save' });
    const changed = () => monthly.box.checked !== got.monthly.on || (!team && (to.value.trim() !== (c.noticePhone || '') || each.box.checked !== (c.bookingNotice !== false) || calls.box.checked !== (c.callNotice !== false) || which.value !== (c.alertOn || 'urgent')));
    const form = h('form', { class: 'form', novalidate: true }, monthly.row,
      team ? null : [field('WhatsApp number', to, /^\+91/.test(c.phone || '') ? `Leave it empty to use the contact number, ${c.phone}.` : 'An Indian mobile number. There is no Indian contact number on record, so without one nothing can be sent.'), calls.row, field('About which calls', which, 'Calls that need somebody: people who are ready to buy, unhappy, or ask for a person or a call back, and calls that leave something to do, such as a new address.'), each.row], h('div', {}, save));
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); const typed = to.value.trim();
      if (!team && typed && !/^\+91/.test(phone(typed) || '')) return flag(to, 'Enter a 10-digit Indian mobile number.');
      save.disabled = true;
      try {
        c = (await call('PATCH', '/api/v1/me/alerts', { monthlyReport: monthly.box.checked, ...(team ? {} : { noticePhone: typed, bookingNotice: each.box.checked, callNotice: calls.box.checked, alertOn: which.value }) })).client;
        await again('Save'); toast('Saved.');
      } catch (ex) { save.disabled = false; if (ex.status === 400 && !team) flag(to, ex.message); else fail(ex); }
    });
    const said = h('div', { class: 'gap', role: 'status' });
    const go = button('Send this report now', { icon: 'send', disabled: !got.monthly.ready, onclick: () => {
      if (changed()) return toast('Save your changes first, then send the report.', true);
      if (!got.monthly.to) return flag(to, 'Enter the number and save it first.');
      return confirmDo('Send this report now?', `The report for ${whole} goes to ${team ? 'your team' : `${got.monthly.to} by WhatsApp`}. It can be sent three times a day.`, 'Send it now', async () => {
        const r = await call('POST', '/api/v1/report/send', { month: got.report.month });
        return async () => { await again('Send this report now'); post.querySelector('[role=status]').replaceChildren(h('div', { class: `notice ${!r.ok ? 'bad' : r.state === 'sent' ? 'ok' : ''}`, style: 'margin:0', text: r.ok ? r.note : r.error })); };
      }, false, 'Not now');
    } });
    return h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'On the 1st by WhatsApp' }),
      team ? h('p', { class: 'gap', text: 'This is your own account, so its report goes to your team, the same way as the alerts.' }) : null,
      cannotSend(got.monthly),
      h('div', { class: 'cols' }, form, h('div', {}, h('h3', { text: `The report for ${whole}` }), h('p', { text: lastSent(got.sent) }), h('p', { class: 'gap' }, go), said)));
  }
  // The figures stay as they are; only what is said about the sending is read again. The keyboard stays on the button that was pressed.
  async function again(pressed) {
    try { const r = await read(got.report.month); if (r.report.month === got.report.month) got = r; } catch (e) { fail(e); }
    post.replaceChildren(sending()); [...post.querySelectorAll('button')].find((b) => b.textContent === pressed)?.focus();
  }
}
// What became of the last sending, in words.
export function lastSent(s) {
  if (!s) return 'It has not been sent yet.';
  const at = when(s.at), to = s.to ? ` to ${s.to}` : '', why = s.detail ? ` ${s.detail}` : '';
  return { sent: `Sent${to} on ${at}.`, dry: `Tried out on ${at}. Nothing was sent, because the service is in test mode.`, failed: `It could not be sent on ${at}.${why}`, skipped: `Not sent.${why}`, nothing: 'Not sent, because there were no calls in that month.',
    sending: `The sending began on ${at}, but whether it arrived was never heard. Ask at that number before you send it again.` }[s.state] || `Not sent.${why}`;
}

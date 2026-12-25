// The report: what the assistant did for a business in one month. One screen, used by the client portal and by the
// reseller's console. The same figures go out by WhatsApp on the 1st, and that is switched on and off here as well.
import { h, head, kpis, field, input, select, flag, toast, fail, confirmDo, ranked, columns, hourly, num, dur, when, istDay, istMonth, monthName, hour, phone } from './ui.js';
import { versus } from './figures.js';

const button = (text, onclick, cls = 'btn small quiet', more = {}) => h('button', { class: cls, type: 'button', text, onclick, ...more });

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

// `call(method, path, body)` asks the server for the right client. `open` holds what leads to the places where something
// can be put right: { diary(), hours() }.
export async function reportScreen({ call, open, reseller = false, name = '', back = null }) {
  const read = (month) => call('GET', `/api/v1/report?month=${month}`), current = istMonth();
  const [first, { client }] = await Promise.all([read(current), call('GET', '/api/v1/me')]);
  let got = first, c = client, turn = 0;
  const pick = select(monthsBack(current).map((m) => [m, m === current ? `${monthName(m)}, so far` : monthName(m)]), current), page = h('div'), post = h('div', { class: 'noprint' });
  pick.addEventListener('change', async () => {
    const mine = ++turn; page.setAttribute('aria-busy', 'true');
    try { const r = await read(pick.value); if (mine === turn) { got = r; draw(); } } catch (e) { if (mine === turn) { pick.value = got.report.month; fail(e); } }
    if (mine === turn) page.removeAttribute('aria-busy');
  });
  draw();
  return h('div', { class: 'report' }, head('Report', `What the assistant did for ${reseller ? name : 'you'} in one month.`, field('Month', pick), button('Print or save as PDF', () => window.print(), 'btn small'), back ? button('Back to the client', back) : null), page, post);

  function draw() {
    const r = got.report;
    page.replaceChildren(...[
      h('h2', { class: 'sub first', role: 'status', text: `${c.name}, ${soFar(r)}` }),
      r.calls || r.booked ? figures(r) : h('div', { class: 'panel' }, h('p', { text: r.running ? 'No calls yet this month. The figures appear here with the first one.' : `There were no calls in ${monthName(r.month)}. Choose another month above.` })),
    ].flat(Infinity).filter(Boolean));
    post.replaceChildren(sending());
  }
  function figures(r) {
    const span = monthName(r.month), missing = [
      r.whileClosed == null ? ['How many calls came in while closed is not known, because the opening hours are missing or could not be read. Write them like this: Mon-Sat 10 am to 7 pm.', reseller ? 'Go to the client\'s details' : 'Enter the opening hours', open?.hours] : null,
      r.booked == null ? ['No appointments are counted, because the diary is switched off: callers who want an appointment leave a message.', 'Open the diary', open?.diary] : null].filter(Boolean);
    return [
      kpis(headline(r)),
      missing.map(([why, label, go]) => h('div', { class: 'notice' }, h('p', { text: why }), go ? h('p', { class: 'gap noprint' }, button(label, go)) : null)),
      h('div', { class: 'cols' },
        h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'When people rang' }), hourly(r.byHour, { unit: 'answered calls', span }), r.busiest == null ? null : h('p', { class: 'gap', text: `Most calls came between ${hour(r.busiest)} and ${hour(r.busiest + 1)}.` })),
        h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'All calls, day by day' }), columns(r.byDay, { month: r.month }))),
      h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'How calls ended' }), ranked(r.outcomes, { empty: 'No finished calls in this month.' }),
        r.calls ? h('p', { class: 'muted gap', text: `A call took ${dur(r.avgSeconds)} on average (minutes : seconds).${r.rating == null ? '' : ` Callers who were asked gave ${num(r.rating, 1)} of 5.`}${r.doNotCall ? ` ${num(r.doNotCall)} asked for no more calls and ${r.doNotCall === 1 ? 'is' : 'are'} on the do-not-call list.` : ''}` }) : null),
    ];
  }

  // ---- by WhatsApp ----
  // The report and the message about an appointment can each be missing its template.
  function cannotSend({ ready, noticesReady }) {
    if (ready && noticesReady) return null;
    if (!ready && !noticesReady) return h('div', { class: 'notice' }, reseller ? 'WhatsApp messages to clients are not set up yet, so nothing is sent. Put CLIENT_MESSAGE_URL, or an Interakt key with INTERAKT_TPL_CLIENT_REPORT and INTERAKT_TPL_CLIENT_APPOINTMENT, in the settings of this server.' : 'Sending by WhatsApp is not switched on yet, so nothing is sent. Ask us to switch it on.');
    return h('div', { class: 'notice' }, `${ready ? 'Messages about new appointments' : 'The monthly report'} cannot be sent yet. ${reseller ? `${ready ? 'INTERAKT_TPL_CLIENT_APPOINTMENT' : 'INTERAKT_TPL_CLIENT_REPORT'} is missing in the settings of this server.` : 'Ask us to switch that on.'}`);
  }
  function sending() {
    const team = got.monthly.to === 'team', whole = monthName(got.report.month);
    const check = (on, text, hint) => { const box = input({ type: 'checkbox', checked: on }); return { box, row: h('div', { class: 'field' }, h('label', { class: 'check' }, box, h('span', { text })), h('span', { class: 'hint', text: hint })) }; };
    const monthly = check(got.monthly.on, 'Send the report on the 1st', 'It covers the month before. A month without calls sends nothing.');
    const each = check(c.bookingNotice !== false, 'Send a message for every new appointment', 'When the assistant has booked one, with the name, the time and the number.');
    const to = input({ type: 'tel', inputmode: 'tel', autocomplete: 'off', value: c.noticePhone || '', placeholder: '98290 12345' }), save = h('button', { class: 'btn small', type: 'submit', text: 'Save' });
    const changed = () => monthly.box.checked !== got.monthly.on || (!team && (to.value.trim() !== (c.noticePhone || '') || each.box.checked !== (c.bookingNotice !== false)));
    const form = h('form', { class: 'form', novalidate: true }, monthly.row,
      team ? null : [field('WhatsApp number', to, /^\+91/.test(c.phone || '') ? `Leave it empty to use the contact number, ${c.phone}.` : 'An Indian mobile number. There is no Indian contact number on record, so without one nothing can be sent.'), each.row], h('div', {}, save));
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); const typed = to.value.trim();
      if (!team && typed && !/^\+91/.test(phone(typed) || '')) return flag(to, 'Enter a 10-digit Indian mobile number.');
      save.disabled = true;
      try {
        c = (await call('PATCH', '/api/v1/me/alerts', { monthlyReport: monthly.box.checked, ...(team ? {} : { noticePhone: typed, bookingNotice: each.box.checked }) })).client;
        await again('Save'); toast('Saved.');
      } catch (ex) { save.disabled = false; if (ex.status === 400 && !team) flag(to, ex.message); else fail(ex); }
    });
    const said = h('div', { class: 'gap', role: 'status' });
    const go = button('Send this report now', () => {
      if (changed()) return toast('Save your changes first, then send the report.', true);
      if (!got.monthly.to) return flag(to, 'Enter the number and save it first.');
      return confirmDo('Send this report now?', `The report for ${whole} goes to ${team ? 'your team' : `${got.monthly.to} by WhatsApp`}. It can be sent three times a day.`, 'Send it now', async () => {
        const r = await call('POST', '/api/v1/report/send', { month: got.report.month });
        return async () => { await again('Send this report now'); post.querySelector('[role=status]').replaceChildren(h('div', { class: `notice ${!r.ok ? 'bad' : r.state === 'sent' ? 'ok' : ''}`, style: 'margin:0', text: r.ok ? r.note : r.error })); };
      }, false, 'Not now');
    }, 'btn small', { disabled: !got.monthly.ready });
    return h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'On the 1st by WhatsApp' }),
      team ? h('p', { class: 'gap', text: 'This is your own account, so its report goes to your team, the same way as the alerts.' }) : null,
      cannotSend(got.monthly),
      form, h('h2', { class: 'sub', text: `The report for ${whole}` }), h('p', { text: lastSent(got.sent) }), h('p', { class: 'gap' }, go), said);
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

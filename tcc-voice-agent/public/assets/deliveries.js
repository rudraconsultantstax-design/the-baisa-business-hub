// What the service tells a client's own systems: the address, a test, the latest events with "send again", the
// signing secret, and what the client wants to hear about. Used on the client's page of the console (admin.js); the
// portal shows the form at the end.
import { h, table, tag, field, select, input, dialog, confirmDo, toast, fail, copy, num, when, words } from '/assets/ui.js';

const KIND = { 'call.completed': 'A finished call', 'call.failed': 'A call that did not connect', 'call.opt_out': 'Somebody asked not to be called', 'lead.updated': 'A new or changed lead', 'enquiry.created': 'A website enquiry', 'daily.summary': 'The evening summary',
  'booking.created': 'A new appointment', 'booking.moved': 'A moved appointment', 'booking.cancelled': 'A cancelled appointment' };
export const eventName = (type) => KIND[type] || words(String(type || '').replace(/\./g, ' '));
const STATE = { delivered: () => tag('done', 'Arrived'), waiting: (d) => (d.result ? tag('warn', 'Will be tried again') : tag('info', 'Waiting to be sent')), given_up: () => tag('failed', 'Given up') };
const button = (text, onclick, quiet = true) => h('button', { class: `btn small${quiet ? ' quiet' : ''}`, type: 'button', text, onclick });

// The new secret is shown once the question has closed: it cannot be looked up later.
export const newSecretButton = (c, api) => button('Create new signing secret', () => confirmDo('Create a new signing secret?',
  h('div', { class: 'notice bad', style: 'margin:0' }, h('strong', { text: 'Every system that has the old secret stops accepting our events until it is given the new one. ' }), 'Have that system open, so that you can enter the new secret straight away. Events that were refused in between are tried again.'),
  'Create new secret', async () => {
    const r = await api('POST', `/api/admin/clients/${c.id}/rotate-event-secret`, {});
    return () => {
      const pre = h('pre', { class: 'secret', text: r.eventSecret });
      dialog('New signing secret', [
        h('div', { class: 'notice' }, h('strong', { text: 'Save it now. ' }), 'It is shown once and cannot be looked up later, only replaced.'),
        h('div', { class: 'field' }, h('span', { class: 'lab', text: `Signing secret for the events of ${c.name}` }), pre, h('div', {}, button('Copy secret', () => copy(r.eventSecret, pre)))),
      ]);
    };
  }, true));

export function deliveriesPanel(c, { api, reload }) {
  const said = h('div', { role: 'status', 'aria-live': 'polite' }), list = h('div', {}, h('p', { class: 'muted', text: 'Loading.' }));
  const say = (ok, text) => said.replaceChildren(h('div', { class: `notice ${ok ? 'ok' : 'bad'}`, style: 'margin:16px 0 0', text }));
  // One press, one message: the button rests until the receiver has answered.
  const press = (text, path, after) => { const b = button(text, async () => { b.disabled = true; try { const r = await api('POST', path, {}); say(r.delivered, r.note); await after?.(); } catch (e) { fail(e); } b.disabled = false; }); return b; };
  const draw = async () => {
    try {
      const { deliveries } = await api('GET', `/api/admin/clients/${c.id}/deliveries`);
      list.replaceChildren(table([
        { label: 'Event', cell: (d) => h('strong', { text: eventName(d.type) }) }, { label: 'From', cell: (d) => when(d.at) }, { label: 'State', cell: (d) => (STATE[d.status] || (() => tag('', words(d.status))))(d) },
        { label: 'Tries', r: true, cell: (d) => num(d.tries) }, { label: 'Last answer', cell: (d) => (d.result ? `${words(d.result)}, ${when(d.lastAt)}` : 'Not sent yet') }, { label: 'Next try', cell: (d) => when(d.nextAt) },
        { label: '', cell: (d) => (d.canResend && c.webhookUrl ? press('Send again', `/api/admin/clients/${c.id}/deliveries/${encodeURIComponent(d.eventId)}/resend`, draw) : null) },
      ], deliveries, { empty: 'No events yet. They are listed here from the next call on.' }));
    } catch (e) { list.replaceChildren(h('p', { class: 'muted', text: `The latest events could not be loaded. ${e.message}` })); }
  };
  draw();
  return [
    h('h2', { class: 'sub', text: 'Events to its own system' }),
    h('div', { class: 'panel' },
      h('p', { style: 'overflow-wrap:anywhere', text: c.webhookUrl ? `After every call a signed message goes to ${c.webhookUrl}` : 'No address is set, so nothing is sent. Enter one with Edit details, under "Send call results to".' }),
      h('p', { class: 'muted', style: 'margin:8px 0 16px', text: 'A message that is not taken is tried again after about 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours. Then it is given up and the team is told. What was in it is deleted as soon as it has arrived.' }),
      h('div', { class: 'row-actions' }, c.webhookUrl ? press('Send a test event', `/api/admin/clients/${c.id}/events/test`) : null, newSecretButton(c, api), button('Refresh the list', draw)), said,
      h('div', { style: 'margin-top:16px' }, list)),
    h('h2', { class: 'sub', text: 'Alerts and summary' }),
    noticeForm(c, { reader: c.internal ? 'team' : 'client', transcript: true, save: async (body) => { await api('PATCH', `/api/admin/clients/${c.id}`, body); reload(); } }),
  ];
}

// Which calls the team hears about at once, and the evening summary. `reader` says who is looking and whose summary it
// is: 'team' (the reseller's own account), 'client' (the reseller, at a client's page) or 'you' (the client, in the
// portal). `transcript` adds the one switch that only the reseller has.
const SUMMARY = { // where it goes, and what is missing for that
  team: ['It goes to the team, the same way as the alerts.', ''], client: ['It goes to the client\'s own system.', ' No address is set for that yet, so nothing is sent.'],
  you: ['It goes to your own system.', ' We have no address for that yet, so nothing is sent. Ask us to add one.'],
};
export function noticeForm(c, { save, reader = 'client', transcript = false }) {
  const check = (on, text, hint) => { const box = input({ type: 'checkbox', checked: on }); return { box, row: h('div', { class: 'field' }, h('label', { class: 'check' }, box, h('span', { text })), h('span', { class: 'hint', text: hint })) }; };
  const on = select([['urgent', 'Only calls that need somebody'], ['every_message', 'Every message taken on an incoming call']], c.alertOn || 'urgent');
  const daily = check(c.dailySummary !== false, 'Send a summary every evening at 7 pm', `${SUMMARY[reader][0]}${c.webhookUrl ? '' : SUMMARY[reader][1]} A day without calls, and with nobody waiting, sends nothing.`);
  const spoken = transcript ? check(c.webhookTranscript === true, 'Include what was said (the transcript) in the events', 'Personal data then leaves this service with every call. Switch it on only if the receiving system needs it.') : null;
  const go = h('button', { class: 'btn small', type: 'submit', text: 'Save' });
  const form = h('form', { class: 'form panel' },
    field(reader === 'you' ? 'Tell our team straight away about' : 'Tell the team straight away about', on, 'Calls that need somebody are hot leads, unhappy callers, people who ask for a person or a call back, and calls that leave something to do, such as a new address. With the second choice every other message is an alert too, with the name, the wish and the time to call back.'),
    daily.row, spoken?.row, h('div', {}, go));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); go.disabled = true;
    try { await save({ alertOn: on.value, dailySummary: daily.box.checked, ...(spoken ? { webhookTranscript: spoken.box.checked } : {}) }); toast('Saved.'); } catch (ex) { fail(ex); }
    go.disabled = false;
  });
  return form;
}

// The people behind the lists: ring them, note that they were rung back, and see everything said with them.
import { h, phone, tag, callTag, named, table, dialog, confirmDo, field, toast, fail, when, dur, words, num, transcript, webLink, wantsRingBack, followKind, followNotice, head, select } from './ui.js';
import { longList } from './lists.js';
import { csvDate, csvPhone } from './csv.js';

// ---- tap to call ----
// Only a real phone number becomes a link, in the full international form both the dialler and WhatsApp understand.
export const telHref = (raw) => { const n = phone(raw); return n ? `tel:${n}` : null; };
export const waHref = (raw) => { const n = phone(raw); return n ? `https://wa.me/${n.slice(1)}` : null; };
export const DO_NOT_CALL = 'This number is on the do-not-call list, so there are no buttons to call or message it.';
// Somebody who may have asked for no more calls is listened to before anybody rings. In a list the buttons are
// therefore left out; they are in that call's own window, under the notice that says so. The service marks every other
// row about the same person (listenFirst: a later call, the lead), so that the way round the notice is closed too.
const toCheck = (r) => r?.followUp === 'open' && (followKind(r) === 'check' || !!r.optOutCheck);
const listenFirst = (r) => !r.doNotCall && (toCheck(r) || !!r.listenFirst);
const LISTEN = 'On another call this person may have asked not to be called any more. Find that call under "Calls to follow up" and listen to it before anyone rings.';
export function reach(raw, { blocked = false } = {}) {
  const n = phone(raw);
  if (blocked) return tag('blocked', 'Do not call');
  return n ? h('span', { class: 'reach' },
    h('a', { class: 'btn small quiet', href: telHref(n), 'aria-label': `Call ${n}`, text: 'Call' }),
    h('a', { class: 'btn small quiet', href: waHref(n), target: '_blank', rel: 'noopener noreferrer', 'aria-label': `WhatsApp ${n}, opens in a new tab`, text: 'WhatsApp' })) : null;
}
const numberOf = (r) => r.customer || r.to || r.number || r.phone || '';
// Who a row is about: the name (or the number, when no name was given), the number, and its two buttons. Pressing a
// button does not open the row (see table() in ui.js).
export const whoCell = (r) => { const n = numberOf(r); return h('div', { class: 'who-row' }, h('div', {}, h('strong', { text: r.name || n || 'Number not captured' }), r.name ? h('div', { class: 'no', text: n || 'Number not captured' }) : null),
  !n ? null : listenFirst(r) ? h('small', { class: 'muted', text: 'Listen to the call first' }) : reach(n, { blocked: r.doNotCall })); };
// The same in a window about one person, where there is room to say why the buttons are missing.
export const numberLine = (r) => h('div', { class: 'who-line' }, h('span', { class: 'no', text: numberOf(r) || 'not captured' }), r.doNotCall || (listenFirst(r) && !toCheck(r)) ? h('span', { class: 'muted', text: r.doNotCall ? DO_NOT_CALL : LISTEN }) : reach(numberOf(r)));

// ---- follow-ups ----
// Everybody at one business signs in with the same key, so the service knows on which side a call was marked, not
// by whom. The note is the place for a name, and the box says so.
export function markHandled(call, send, after) {
  const done = wantsRingBack(call) ? 'called back' : 'handled';
  const note = h('textarea', { maxlength: 500, style: 'min-height:80px' });
  confirmDo(`Mark as ${done}?`, field('Note (optional)', note, 'Kept with the call, for example: Coming on Monday at 11. - Sunita. Write your name if several of you follow up calls.'), `Mark as ${done}`, async () => {
    try { await send(note.value.trim() ? { note: note.value.trim() } : {}); } catch (e) {
      if (e.status !== 409) throw e;
      return () => { toast(e.message, true); after?.(); }; // somebody else was faster: show what they wrote
    }
    return () => { toast(`Marked as ${done}`); after?.(); };
  }, false, 'Not yet');
}
// `sides` says how the two sides are called on this screen: { us, client }.
const doneBy = (call, sides) => (!call.followUpBy ? '' : String(call.followUpBy).startsWith('client:') ? sides.client : sides.us);
export const followedUp = (call, sides) => (call?.followUp === 'done' ? h('div', { class: 'notice ok' }, h('strong', { text: `${wantsRingBack(call) ? 'Called back' : 'Handled'}${call.followUpAt ? `: marked on ${when(call.followUpAt)}` : ''}${doneBy(call, sides) ? ` ${doneBy(call, sides)}` : ''}. ` }), call.followUpNote ? `Note: ${call.followUpNote}` : 'No note was written.') : null);
// The choices above a list of calls, as pieces of the address it is asked for with.
export const callFilter = (value = '') => ({ label: 'Show', control: select([['', 'All calls'], ['followUp=open', 'To follow up'], ['followUp=done', 'Followed up'], ['direction=inbound', 'Incoming'], ['direction=outbound', 'Outgoing'], ['status=failed', 'Did not connect']], value) });
// What became of a follow-up, under the result in a list of calls.
export const followLine = (c) => (c.followUp === 'open' ? h('div', { class: 'muted', text: wantsRingBack(c) ? 'Waiting for a call back' : 'To follow up' }) : c.followUp === 'done' ? h('div', { class: 'muted', text: `${wantsRingBack(c) ? 'Called back' : 'Handled'}${c.followUpNote ? `: ${c.followUpNote}` : ''}` }) : null);

// ---- the columns of a downloaded file ----
const result = (c) => callTag(c).textContent; // the same words as on the screen
const off = ['On the do-not-call list', (r) => (r.doNotCall ? 'Yes' : listenFirst(r) ? 'Not yet, but this person may have asked for no more calls: listen to the call first' : 'No')];
// Somebody may work through the file without this screen, so it says itself whom not to ring.
const whatToDo = (c) => (!c.followUp ? '' : { check: 'Check the call', data_request: 'Data request' }[followKind(c)] || (c.doNotCall ? 'Do not ring back' : listenFirst(c) ? 'Listen to the call before ringing back' : 'Ring back'));
export const callCols = (aLabel, more = []) => [['Date and time (India)', (c) => csvDate(c.endedAt || c.at)], ...more, ['Number', (c) => csvPhone(numberOf(c))], ['Name', (c) => c.name], ['Kind of call', (c) => aLabel(c.agentKey)],
  ['Direction', (c) => (c.direction === 'inbound' ? 'Incoming' : 'Outgoing')], ['Result', result], ['Length in seconds', (c) => Number(c.seconds) || 0], ['What was said, in short', (c) => c.summary],
  ['Follow-up', (c) => (c.followUp === 'open' ? 'Waiting' : c.followUp === 'done' ? 'Done' : '')], ['What to do', whatToDo], ['Why', (c) => c.followUpReason], ['Followed up on', (c) => csvDate(c.followUpAt)], ['Note', (c) => c.followUpNote], off];
const leadCols = [['Last call (India time)', (l) => csvDate(l.at)], ['Name', (l) => l.name], ['Number', (l) => csvPhone(l.number)], ['Interest', (l) => words(l.temperature)], ['Calls', (l) => Number(l.calls) || 0], ['What they wanted', (l) => l.summary], off];

// ---- leads ----
// `on` is what differs between the two apps: { api, aLabel, sides, openCall(call, after) }, where api(method, path,
// body) already acts for the right account.
async function openLead(l, on, after) {
  try {
    const { calls } = await on.api('GET', `/api/v1/calls?limit=50&number=${encodeURIComponent(l.number)}`);
    const spoken = calls.filter((c) => c.status === 'completed'), url = (c) => `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}`;
    const last = spoken[0] ? (await on.api('GET', url(spoken[0]))).call : null, others = calls.filter((c) => c.callId !== last?.callId);
    // The last contact is the last conversation, or the ring back somebody noted after it.
    const rung = calls.filter((c) => c.followUp === 'done' && c.followUpAt && wantsRingBack(c)).map((c) => c.followUpAt).sort().at(-1), talked = last ? last.endedAt || last.at : l.at;
    const redo = () => { d.close(); after?.(); openLead(l, on, after); };
    const rec = webLink(last?.recordingUrl, 'Listen to the recording');
    const d = dialog(l.name || l.number, [
      followNotice(last), followedUp(last, on.sides),
      h('dl', { class: 'kv' }, h('dt', { text: 'Number' }), h('dd', {}, numberLine(last || calls[0] || l)),
        h('dt', { text: 'Last contact' }), h('dd', { text: rung && rung > talked ? `${when(rung)}, your team called back` : `${when(talked)}, on a call with the assistant` }),
        h('dt', { text: 'Interest' }), h('dd', {}, tag(l.temperature)), h('dt', { text: 'What they wanted' }), h('dd', { text: l.summary || 'not recorded' })),
      h('h2', { class: 'sub', style: 'margin:0', text: 'Last call' }),
      last ? h('p', { class: 'muted', text: `${aLast(last, on)}. ${last.summary && last.summary !== l.summary ? last.summary : ''}` }) : h('p', { class: 'muted', text: 'The call itself is no longer kept.' }),
      rec ? h('p', {}, rec) : null, last ? transcript(last.transcript) : null,
      others.length ? [h('h2', { class: 'sub', style: 'margin:0', text: 'Other calls with this person' }), table([{ label: 'When', main: true, time: true, cell: (c) => when(c.endedAt || c.at) }, { label: 'Kind of call', cell: (c) => on.aLabel(c.agentKey) }, { label: 'Result', cell: (c) => [callTag(c), followLine(c)] }], others, { onRow: (c) => on.openCall(c, redo) })] : null,
    ], [last?.followUp === 'open' ? h('button', { class: 'btn small', type: 'button', text: `Mark as ${wantsRingBack(last) ? 'called back' : 'handled'}`, onclick: () => markHandled(last, (b) => on.api('POST', `${url(last)}/followup`, b), redo) }) : null].filter(Boolean));
  } catch (e) { fail(e); }
}
const aLast = (c, on) => `${when(c.endedAt || c.at)}, ${on.aLabel(c.agentKey).toLowerCase()}, ${dur(c.seconds)} long (minutes : seconds)`;

export async function leadsPage(on, ...tools) {
  let list;
  const heat = { label: 'Interest', control: select([['', 'All'], ['temperature=hot', 'Hot'], ['temperature=warm', 'Warm'], ['temperature=cold', 'Cold']], '') };
  list = await longList({
    load: async (q) => { const r = await on.api('GET', `/api/v1/leads?${q}`); return { rows: r.leads, total: r.total }; }, filters: [heat], noun: ['person', 'people'],
    file: { what: 'leads', cols: leadCols, log: (b) => on.api('POST', '/api/v1/downloads', b) }, onRow: (l) => openLead(l, on, () => list.refresh()),
    empty: 'No leads yet. Callers who ask about your services are listed here.',
    cols: [{ label: 'Who', main: true, cell: whoCell }, { label: 'Interest', cell: (l) => tag(l.temperature) }, { label: 'What they wanted', wide: true, cell: (l) => l.summary || '' },
      { label: 'Calls', r: true, cell: (l) => num(l.calls) }, { label: 'Last call', time: true, cell: (l) => when(l.at) }],
  });
  return [head('Leads', 'People who called, or were called, and showed interest. Open one to read the last call and ring back.', ...tools), list.node];
}

// The people behind the lists: ring them, note that they were rung back, and see everything said with them.
import { h, icon, phone, tag, callTag, named, table, sheet, confirmDo, field, toast, fail, when, dur, words, num, transcript, listen, wantsRingBack, wantsRing, doneWord, followKind, followNotice, contactTag, contactResult, UNCONFIRMED, bookedLine, head, select, button, now, istDay, longDay } from './ui.js';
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
const LISTEN = 'On another call this person may have asked not to be called any more. Find that call under Calls, "To follow up", and listen to it before anyone rings.';
export function reach(raw, { blocked = false } = {}) {
  const n = phone(raw);
  if (blocked) return tag('blocked', 'Do not call');
  return n ? h('span', { class: 'reach' },
    h('a', { class: 'btn small quiet', href: telHref(n), 'aria-label': `Call ${n}`, text: 'Call' }),
    h('a', { class: 'btn small quiet', href: waHref(n), target: '_blank', rel: 'noopener noreferrer', 'aria-label': `WhatsApp ${n}, opens in a new tab`, text: 'WhatsApp' })) : null;
}
export const numberOf = (r) => r.customer || r.to || r.number || r.phone || '';
// A number the way it is read out here, 98290 12345. A foreign one keeps its country code.
export const spaced = (n) => csvPhone(n);
// Why nobody is to ring this person from here, in a sentence; '' when there is nothing against it. A call that has to
// be listened to says so in its own notice, and its window does offer the buttons.
export const whyNot = (r) => (r.doNotCall ? DO_NOT_CALL : listenFirst(r) && !toCheck(r) ? LISTEN : '');
export const mayRing = (r) => !r.doNotCall && !listenFirst(r) && !!phone(numberOf(r));
// The two buttons at the foot of a window or a slip. `onpress` hears that one of them was used.
export function reachButtons(r, { kind = '', size = '', onpress } = {}) {
  const n = phone(numberOf(r)); if (!n) return [];
  const a = (text, pic, href, more) => h('a', { class: ['btn', size, more.kind].filter(Boolean).join(' '), href, 'aria-label': `${text} ${r.name || n}${more.target ? ', opens WhatsApp' : ''}`, onclick: () => onpress?.(text), target: more.target, rel: more.target && 'noopener noreferrer' }, icon(pic, 18), text);
  return [a('Call', 'phone', telHref(n), { kind }), a('WhatsApp', 'chat', waHref(n), { kind: 'quiet', target: '_blank' })];
}

// ---- when ----
const clock = (iso) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
const nearDay = (iso) => { const d = istDay(new Date(iso)); return d === istDay() ? 'Today' : d === istDay(new Date(now().getTime() - 86400000)) ? 'Yesterday' : ''; };
export const since = (iso) => (!iso ? '' : nearDay(iso) ? `${nearDay(iso)}, ${clock(iso)}` : when(iso));
const dayOf = (iso) => (!iso ? '' : nearDay(iso) || `${longDay(istDay(new Date(iso)))}${istDay(new Date(iso)).slice(0, 4) === istDay().slice(0, 4) ? '' : ` ${istDay(new Date(iso)).slice(0, 4)}`}`);
// Who a row is about: the name (or the number, when no name was given), the number, and its two buttons. Pressing a
// button does not open the row (see table() in ui.js).
export const whoCell = (r) => { const n = numberOf(r); return h('div', { class: 'who-row' }, h('div', {}, h('strong', { text: r.name || n || 'Number not captured' }), r.name ? h('div', { class: 'no', text: n || 'Number not captured' }) : null),
  !n ? null : listenFirst(r) ? h('small', { class: 'muted', text: 'Listen to the call first' }) : reach(n, { blocked: r.doNotCall })); };
// The same in a window about one person, where there is room to say why the buttons are missing.
export const numberLine = (r) => h('div', { class: 'who-line' }, h('span', { class: 'no', text: numberOf(r) || 'not captured' }), r.doNotCall || (listenFirst(r) && !toCheck(r)) ? h('span', { class: 'muted', text: r.doNotCall ? DO_NOT_CALL : LISTEN }) : reach(numberOf(r)));

// ---- one row of a list, read at a glance ----
// What kind of call it was, as a picture that also has a name.
const [IN, OUT, LOST] = [['in', 'Incoming call'], ['out', 'Outgoing call'], ['hangup', 'Did not connect']];
export const callPic = (c) => { const [pic, say] = c.status === 'failed' ? LOST : c.direction === 'inbound' ? IN : OUT; return h('span', { class: `pic ${pic}`, title: say }, icon(pic, 20), h('span', { class: 'sr', text: `${say}. ` })); };
// Pressing the row opens it; the round buttons at its end ring or write without opening anything.
const row = (r, { pic, gist, at, tags, note, open }) => { const n = numberOf(r), p = phone(n);
  const round = (say, i, href, more = {}) => h('a', { class: `round ${i}`, href, title: say, 'aria-label': `${say} ${r.name || spaced(n)}`, ...more }, icon(i, 20));
  return h('li', { class: open ? 'prow' : 'prow still' }, h(open ? 'button' : 'div', { class: 'open', type: open && 'button', onclick: open && (() => open(r)) }, pic,
    h('span', { class: 'who' }, h('strong', { text: r.name || spaced(n) || 'Number not captured' }), r.name && n ? h('span', { class: 'no', text: spaced(n) }) : null),
    h('span', { class: 'at', text: at }), h('span', { class: 'gist', text: gist }), h('span', { class: 'tags' }, tags, note)),
  h('span', { class: 'quick' }, r.doNotCall ? h('small', { class: 'stop', text: 'Do not call' }) : listenFirst(r) ? h('small', { class: 'stop', text: 'Listen to the call first' }) : p ? [round('Call', 'phone', telHref(n)), round('WhatsApp', 'chat', waHref(n), { target: '_blank', rel: 'noopener noreferrer' })] : null)); };
const waits = (c) => (c.followUp === 'open' ? tag('open', wantsRing(c) ? 'Waiting' : followKind(c) === 'to_do' && !c.doNotCall ? 'To do' : 'To follow up') : c.followUp === 'done' ? h('span', { class: 'done' }, icon('check', 16), doneWord(c)) : null);
export const callRow = (aLabel, open) => (c) => row(c, { open, pic: callPic(c), gist: c.summary || aLabel(c.agentKey), at: clock(c.endedAt || c.at), tags: callTag(c), note: waits(c) });
export const callDay = (c) => dayOf(c.endedAt || c.at);
// One person on a calling list. There is no window about them, so the row is not a button.
const TRIED = { done: ['check', 'in'], failed: ['hangup', 'hangup'], blocked: ['block', 'cold'], cancelled: ['close', 'cold'] };
export const contactRow = (x) => { const [pic, tone] = TRIED[x.status] || ['clock', 'cold'], note = contactResult(x); return row({ ...x, name: x.vars?.customer_name }, { pic: h('span', { class: `pic ${tone}` }, icon(pic, 20)), gist: note, at: x.attempts ? `${num(x.attempts)} ${x.attempts === 1 ? 'try' : 'tries'}` : '', tags: contactTag(x) }); };
const leadRow = (open) => (l) => row(l, { open, pic: h('span', { class: `pic ${l.temperature}` }, icon('person', 20)), gist: l.summary || '', at: since(l.at).replace(/ (?=[ap]m$)/, '\u00a0'), tags: tag(l.temperature), note: l.calls > 1 ? h('span', { class: 'done', text: `${num(l.calls)} calls` }) : null });

// ---- follow-ups ----
// Everybody at one business signs in with the same key, so the service knows on which side a call was marked, not
// by whom. The note is the place for a name, and the box says so.
export function markHandled(call, send, after) {
  const done = doneWord(call).toLowerCase();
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
export const followedUp = (call, sides) => (call?.followUp === 'done' ? h('div', { class: 'notice ok' }, h('strong', { text: `${doneWord(call)}${call.followUpAt ? `: marked on ${when(call.followUpAt)}` : ''}${doneBy(call, sides) ? ` ${doneBy(call, sides)}` : ''}. ` }), call.followUpNote ? `Note: ${call.followUpNote}` : 'No note was written.') : null);
// The choices above a list of calls, as pieces of the address it is asked for with.
export const callFilter = (value = '') => ({ label: 'Show', control: select([['', 'All calls'], ['followUp=open', 'To follow up'], ['outcome=hot_lead', 'Hot leads'], ['outcome=booked', 'Booked'], ['direction=inbound', 'Incoming'], ['direction=outbound', 'Outgoing'], ['status=failed', 'Did not connect'], ['followUp=done', 'Followed up']], value), chips: true });
// What became of a follow-up, under the result in a list of calls.
export const followLine = (c) => (c.followUp === 'open' ? h('div', { class: 'muted', text: wantsRing(c) ? 'Waiting for a call back' : followKind(c) === 'to_do' && !c.doNotCall ? 'Something is left to do' : 'To follow up' }) : c.followUp === 'done' ? h('div', { class: 'muted', text: `${doneWord(c) === 'Called back' ? 'Called back' : 'Handled'}${c.followUpNote ? `: ${c.followUpNote}` : ''}` }) : null);

// ---- the columns of a downloaded file ----
const result = (c) => callTag(c).textContent; // the same words as on the screen
const off = ['On the do-not-call list', (r) => (r.doNotCall ? 'Yes' : listenFirst(r) ? 'Not yet, but this person may have asked for no more calls: listen to the call first' : 'No')];
// Somebody may work through the file without this screen, so it says itself whom not to ring.
const whatToDo = (c) => (!c.followUp ? '' : { check: 'Check the call', data_request: 'Data request' }[followKind(c)] || (!c.doNotCall && followKind(c) === 'to_do' ? 'Do what was agreed' : '') || (c.doNotCall ? 'Do not ring back' : listenFirst(c) ? 'Listen to the call before ringing back' : 'Ring back'));
export const callCols = (aLabel, more = []) => [['Date and time (India)', (c) => csvDate(c.endedAt || c.at)], ...more, ['Number', (c) => csvPhone(numberOf(c))], ['Name', (c) => c.name], ['Kind of call', (c) => aLabel(c.agentKey)],
  ['Direction', (c) => (c.direction === 'inbound' ? 'Incoming' : 'Outgoing')], ['Result', result], ['Length in seconds', (c) => Number(c.seconds) || 0], ['What was said, in short', (c) => c.summary],
  ['Follow-up', (c) => (c.followUp === 'open' ? 'Waiting' : c.followUp === 'done' ? 'Done' : '')], ['What to do', whatToDo], ['Why', (c) => c.followUpReason], ['Followed up on', (c) => csvDate(c.followUpAt)], ['Note', (c) => c.followUpNote], off];
// What closes a sale, kept from the calls (services/events.js: leadFacts). A clinic, a lender and an insurance office have none of it here.
const LEAD_SAYS = [['intent', 'Wants'], ['details', 'Their case'], ['neededBy', 'Needed by'], ['objection', 'What holds them back'], ['callbackTime', 'Best time to ring'], ['promised', 'Promised on WhatsApp']];
const leadCols = [['Last call (India time)', (l) => csvDate(l.at)], ['Name', (l) => l.name], ['Number', (l) => csvPhone(l.number)], ['Interest', (l) => words(l.temperature)], ['Calls', (l) => Number(l.calls) || 0], ['What they wanted', (l) => l.summary], ...LEAD_SAYS.map(([k, label]) => [label, (l) => l[k] || '']), off];

// ---- one call, as it stands in a window ----
// What they wanted comes first and large: it is what somebody needs who is about to ring. Then the appointment, the
// sound and the words; what only matters now and then is folded away at the end.
// `facts` are lines for under the summary; `again` leaves the summary out, because it stands above already.
export const callNotices = (call, sides, more = '') => { const no = whyNot(call); return [followNotice(call, more), followedUp(call, sides), call.status === 'unknown' ? h('div', { class: 'notice' }, h('strong', { text: 'Not confirmed. ' }), UNCONFIRMED) : null, no ? h('div', { class: `notice ${call.doNotCall ? 'bad' : ''}`, text: no }) : null]; };
const SILENT = { failed: 'The call did not connect, so nobody was spoken to.', queued: 'This call is being placed.', completed: 'No summary was written for this call.' };
export function callStory(call, { api, aLabel, facts, again = false }) {
  const rec = listen(call, api);
  return [
    again ? null : h('div', { class: 'story' }, h('p', { class: 'gist', text: call.summary || SILENT[call.status] || '' }), h('div', { class: 'row-actions' }, callTag(call), call.rating ? tag(call.rating <= 2 ? 'negative' : 'positive', `Rated ${call.rating} of 5`) : null)),
    facts ? h('dl', { class: 'kv' }, facts) : null,
    rec ? h('div', {}, rec) : null,
    call.status === 'completed' ? [h('h3', { class: 'said', text: 'What was said' }), transcript(call.transcript)] : null,
    h('details', {}, h('summary', { text: 'More about this call' }), h('dl', { class: 'kv' },
      h('dt', { text: 'Number' }), h('dd', { class: 'no', text: numberOf(call) || 'not captured' }), h('dt', { text: 'Name given' }), h('dd', { text: call.name || 'none' }),
      h('dt', { text: 'Kind of call' }), h('dd', { text: aLabel(call.agentKey) }), h('dt', { text: 'Direction' }), h('dd', { text: call.direction === 'inbound' ? 'Incoming' : 'Outgoing' }),
      h('dt', { text: 'Ended' }), h('dd', { text: when(call.endedAt || call.at) }), h('dt', { text: 'Length' }), h('dd', { text: `${dur(call.seconds)} (minutes : seconds)` }))),
  ];
}
export const callSub = (call) => `${call.status === 'failed' ? 'Did not connect' : call.direction === 'inbound' ? 'Incoming call' : 'Outgoing call'}, ${since(call.endedAt || call.at).replace(/^[TY]/, (x) => x.toLowerCase())}${call.seconds ? `, ${dur(call.seconds)} long` : ''}`;
// The foot of such a window: ring, write, and note that it was done. `mark` is left out where there is nothing to mark.
export const callActs = (call, mark) => { const open = call.followUp === 'open' && mark, can = !whyNot(call), calm = !open || !wantsRing(call) || !!call.optOutCheck; // somebody who may have asked for no more calls is not rung at the first press
  return [...(can ? reachButtons(call, { size: 'small', kind: calm ? 'quiet' : '' }) : []), open ? button(doneWord(call), { icon: 'check', kind: calm ? '' : 'quiet', onclick: mark }) : null].filter(Boolean); };

// ---- leads ----
// `on` is what differs between the two apps: { api, aLabel, sides, openCall(call, after) }, where api(method, path,
// body) already acts for the right account.
export async function openLead(l, on, after) {
  try {
    const { calls } = await on.api('GET', `/api/v1/calls?limit=50&number=${encodeURIComponent(l.number)}`);
    const spoken = calls.filter((c) => c.status === 'completed'), url = (c) => `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}`;
    const last = spoken[0] ? (await on.api('GET', url(spoken[0]))).call : null, others = calls.filter((c) => c.callId !== last?.callId);
    // The last contact is the last conversation, or the ring back somebody noted after it.
    const rung = calls.filter((c) => c.followUp === 'done' && c.followUpAt && wantsRing(c)).map((c) => c.followUpAt).sort().at(-1), talked = last ? last.endedAt || last.at : l.at;
    const redo = () => { d.close(); after?.(); openLead(l, on, after); }, who = { ...(last || calls[0] || l), name: l.name };
    const mark = on.mark || ((c, done) => markHandled(c, (b) => on.api('POST', `${url(c)}/followup`, b), done));
    const d = sheet(l.name || spaced(l.number), [
      callNotices(last || calls[0] || l, on.sides),
      h('div', { class: 'story' }, h('p', { class: 'gist', text: l.summary || 'What they wanted was not recorded.' }), h('div', { class: 'row-actions' }, tag(l.temperature, `Interest: ${words(l.temperature).toLowerCase()}`))),
      h('dl', { class: 'kv' }, h('dt', { text: 'Last contact' }), h('dd', { text: rung && rung > talked ? `${when(rung)}, your team called back` : `${when(talked)}, on a call with the assistant` }),
        LEAD_SAYS.filter(([k]) => l[k]).map(([k, label]) => [h('dt', { text: label }), h('dd', { text: l[k] })]),
        last ? [h('dt', { text: 'Result of the last call' }), h('dd', {}, callTag(last))] : null),
      last ? callStory(last, { ...on, facts: bookedLine(last), again: last.summary === l.summary }) : h('p', { class: 'muted', text: 'The call itself is no longer kept.' }),
      others.length ? [h('h3', { class: 'said', text: 'Other calls with this person' }), table([{ label: 'When', main: true, time: true, cell: (c) => when(c.endedAt || c.at) }, { label: 'Kind of call', cell: (c) => on.aLabel(c.agentKey) }, { label: 'Result', cell: (c) => [callTag(c), followLine(c)] }], others, { onRow: (c) => on.openCall(c, redo) })] : null,
    ], callActs(who, last ? () => mark(last, redo) : null), { sub: h('span', { class: 'no', text: `${spaced(l.number)}${l.calls > 1 ? `, ${num(l.calls)} calls` : ''}` }) });
  } catch (e) { fail(e); }
}

// `on.rows` draws the list as rows to press (the styles for that are in portal.css) instead of a table.
export async function leadsPage(on, ...tools) {
  let list;
  const heat = { label: 'Interest', chips: true, control: select([['', 'All'], ['temperature=hot', 'Hot'], ['temperature=warm', 'Warm'], ['temperature=cold', 'Cold']], '') };
  list = await longList({
    load: async (q) => { const r = await on.api('GET', `/api/v1/leads?${q}`); return { rows: r.leads, total: r.total }; }, filters: [heat], noun: ['person', 'people'],
    file: { what: 'leads', cols: leadCols, log: (b) => on.api('POST', '/api/v1/downloads', b) }, onRow: (l) => openLead(l, on, () => list.refresh()), row: on.rows ? leadRow((l) => openLead(l, on, () => list.refresh())) : null,
    empty: 'No leads yet. Callers who ask about your services are listed here.',
    cols: [{ label: 'Who', main: true, cell: whoCell }, { label: 'Interest', cell: (l) => tag(l.temperature) }, { label: 'What they wanted', wide: true, cell: (l) => l.summary || '' },
      { label: 'Calls', r: true, cell: (l) => num(l.calls) }, { label: 'Last call', time: true, cell: (l) => when(l.at) }],
  });
  return [head('Leads', 'People who called, or were called, and showed interest. Open one to read the last call and ring back.', ...tools), list.node];
}

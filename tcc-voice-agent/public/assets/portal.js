// Client portal: what a business sees about its own assistant. Tenant-scoped by its API key.
import { h, icon, button, client, gate, shell, head, section, slip, blank, chips, kpis, table, tag, callTag, meter, columns, ranked, dialog, sheet, confirmDo, toast, fail, flag, field, input, select, transcript, inr, num, dur, when, day, words, monthName, hour,
  placeCallDialog, signedOut, KEY_GONE, keyOf, keepKey, dropKey, phone, PHONE_HELP, webLink, listen, campaignTiming, campaignTag, pausedWhy, campaignNeeds, campaignProblem, campaignCreated, contactTag, contactResult, blanksOf,
  copy, followKind, wantsRingBack, wantsRing, doneWord, blockedWhy, LIST_HELP, LIST_FILES, now, istDay, clockTime, longDay, atTime, bookedLine, EXAMPLE, inExample, onLeave, focusAgain, clientKey, listFrom, listToSend, PERMISSION } from '/assets/ui.js';
import { moreFacts, rowEditor, leftOutNotice, sampleNotice } from '/assets/facts.js';
import { practiceScreen } from '/assets/practice.js';
import { diaryScreen, hoursNotice, weekInWords } from '/assets/diary.js';
import { reportScreen } from '/assets/report.js';
import { noticeForm, eventName } from '/assets/deliveries.js';
import { longList } from '/assets/lists.js';
import { toCsv, saveCsv } from '/assets/csv.js';
import { contactRow, markHandled, callFilter, callCols, leadsPage, openLead, callRow, callDay, callSub, callActs, callStory, callNotices, reachButtons, mayRing, numberOf, spaced, since } from '/assets/people.js';
import { versus } from '/assets/figures.js';

const STORE = 'tcc_client_key';
// Once signed in, a key the service stops accepting (replaced, account closed) sends every page and every button back to the sign-in gate.
let signedIn = false;
// The example portal (ui.js) has no key, and its answers come from a door of their own.
const ask1 = client(() => (EXAMPLE ? '' : keyOf(STORE)), { onUnauthorized: () => signedIn && signedOut(STORE) });
const api = EXAMPLE ? (method, path, ...rest) => ask1(method, path.replace('/api/v1/', '/api/example/'), ...rest) : ask1;
// own('takes ...', what it really does): in the example the window that says what it would have done.
const own = (what, fn) => (EXAMPLE ? () => inExample(what) : fn);
let me = null, app = null;
const aLabel = (k) => me.agents.find((a) => a.key === k)?.label || words(k);
const persona = () => me.client.profile?.persona || 'Your assistant';
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
const tied = (n) => spaced(n).replace(/ /g, '\u00a0'); // a number inside a sentence stays on one line
const many = (n, one, more) => `${num(n)} ${n === 1 ? one : more}`;
const SIDES = { us: 'by our team', client: 'in this portal' }; // who marked a follow-up, as the business sees it
const logFile = (body) => api('POST', '/api/v1/downloads', body);
// On a free trial the minutes on the bill are the whole trial's, used so far, not this month's.
const trialUse = (inv) => (inv.usagePeriod ? inv.usagePeriod === 'trial' : !!inv.trial);

// ---- who is waiting ----
// How many are waiting stands beside "Overview" on every page. It is read again when somebody comes back to the
// portal, for example from the phone call they made out of it.
const badge = (n) => app?.badge('overview', n);
const count = () => api('GET', '/api/v1/followups?limit=1').then((r) => badge(r.total), () => {});
const markCall = (c, after) => own(`writes down that ${doneWord(c) === 'Called back' ? 'the person was called back' : 'this was handled'}, with a note if you like, and takes the call off the list.`, () => markHandled(c, (body) => api('POST', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}/followup`, body), () => { count(); after?.(); }))();
// The most urgent first; of two that are alike, the one who has waited longer. The service lists the newest first.
const urgent = (c) => /\burgent|emergency/i.test(c.followUpReason || '');
const rank = (c) => (c.doNotCall ? 9 : urgent(c) ? 0 : c.needsHuman && wantsRingBack(c) ? 1 : /^low rating/i.test(c.followUpReason || '') ? 2 : c.score >= 70 && wantsRingBack(c) ? 3 : followKind(c) === 'callback' ? 4 : followKind(c) === 'check' ? 5 : followKind(c) === 'message' ? 6 : 7);
const byNeed = (a, b) => rank(a) - rank(b) || String(a.endedAt || a.at).localeCompare(String(b.endedAt || b.at));
const TODO = { to_do: 'Do what was agreed, or ring if anything is unclear.', check: 'Listen to this call. The person may have asked not to be called any more, so nobody should ring before that.', data_request: 'Answer the request yourself. Nothing was deleted or sent.' };
function waitingSlip(c, again) {
  const n = numberOf(c), ring = wantsRingBack(c), can = ring && mayRing(c), listen = !can && !c.doNotCall && (ring || followKind(c) === 'check'), acts = h('div', { class: 'slipacts' });
  const read = button('What was said', { size: '', kind: listen ? '' : 'plain', onclick: () => openCall(c, again) });
  // Once somebody has pressed Call or WhatsApp, what is left to do is to take the slip off the table.
  const draw = (rung) => acts.replaceChildren(...(can ? reachButtons(c, { kind: rung || !wantsRing(c) ? 'quiet' : '', onpress: () => setTimeout(() => draw(true)) }) : listen ? [read] : []), button(doneWord(c), { icon: 'check', size: '', kind: rung ? 'green' : 'quiet', onclick: () => markCall(c, again) }), listen ? '' : read);
  draw(false);
  return slip({ title: c.name || spaced(n) || 'Number not captured', at: since(c.endedAt || c.at), actions: [acts], rows: [
    ['Number', c.name && n ? h('span', { class: 'no', text: spaced(n) }) : null], ['Wants', c.summary],
    ['Why', [urgent(c) ? tag('failed', 'Urgent') : null, String(c.followUpReason || 'Callback needed').split(/;\s*/).filter((x) => !/^urgent$/i.test(x)).join(', ')]],
    ['To do', c.doNotCall ? 'Do not ring back: this number is on the do-not-call list.' : TODO[followKind(c)] || (ring && !can && n ? 'Listen to the call before anyone rings: this person may have asked not to be called any more.' : null)],
  ] });
}
function waitingPart(first, few) {
  const box = h('section', { class: 'waiting' });
  // The slip that was marked is gone, and the keyboard with it: it goes on to the next one.
  const again = async () => { try { draw(await api('GET', '/api/v1/followups?limit=100')); const next = box.querySelector('.slip,h2'); next?.setAttribute('tabindex', -1); focusAgain(next); } catch (e) { fail(e); } };
  function draw({ followups, total }) {
    badge(total);
    const list = [...followups].sort(byNeed), rung = list.filter((c) => wantsRing(c)).length;
    const said = total !== rung || total > followups.length ? `${many(total, 'call', 'calls')} to follow up` : `${many(total, 'person is', 'people are')} waiting for you`;
    box.replaceChildren(...(total ? [
      section(said, '', total > few ? button('See all', { kind: 'plain', onclick: () => app.go('calls', 'followUp=open') }) : null), h('div', { class: 'slips' }, list.slice(0, few).map((c) => waitingSlip(c, again))),
      total > few ? button(`See all ${num(total)}`, { kind: 'quiet', size: 'small seeall', onclick: () => app.go('calls', 'followUp=open') }) : ''] : [
      section('Nobody is waiting for you'),
      h('div', { class: 'panel calm' }, icon('check', 26), h('div', {}, h('p', { text: 'Everything has been dealt with.' }), h('details', {}, h('summary', { text: 'Who is listed here?' }), h('p', { class: 'muted', text: 'When a caller asks for a person, is unhappy, is ready to buy, leaves something to do, may have asked not to be called, or asks about their personal data, the call is listed here until you mark it handled.' }))))]));
  }
  draw(first); box.again = again; return box;
}

// ---- overview ----
const inWords = (iso) => since(iso).replace(/^(Today|Yesterday), /, (_, d) => `${d.toLowerCase()} at `).replace(/^(\d)/, 'on $1');
// Whether the assistant answers is shown by the last call it answered, never by a setting. After three days without
// one the page says that and how to find out, because a forwarding that was switched off looks just like a quiet week.
const QUIET_HOURS = 72;
function duty(s, last, isNew) {
  const at = last && (last.endedAt || last.at), fresh = at && now() - new Date(at) < QUIET_HOURS * 3600000, { phone, whatsapp } = me.lines || {};
  const before = istDay(new Date(now().getTime() - 86400000)), was = before.slice(0, 7) === s.month ? s.byDay?.[before] || 0 : null, t = s.today;
  const say = fresh ? `${persona()} is answering your calls` : at ? 'No call has come in lately' : isNew ? `${persona()} is ready to start` : `${persona()} has not answered a call yet`;
  const more = fresh ? `The last one was ${inWords(at)}.` : at ? `The last one was ${inWords(at)}. If that surprises you, ring your own number and hear who answers.` : 'The first call shows up here as soon as it has ended.';
  return h('div', { class: `duty ${fresh ? 'on' : at ? 'quiet' : ''}` }, h('span', { class: 'sign' }, icon(fresh ? 'headset' : at ? 'clock' : 'headset', 22)),
    h('div', { class: 'words' }, h('strong', { text: say }), h('p', {}, phone ? `Your line is ${tied(phone)}. ` : '', whatsapp ? `WhatsApp calls to ${tied(whatsapp)} are answered${phone ? ' too' : ''}. ` : '', more)),
    isNew ? null : h('dl', {}, [[t.answered, t.answered === 1 ? 'call' : 'calls', 'today'], [t.notConnected, 'did not', 'connect'], [t.hotLeads, t.hotLeads === 1 ? 'hot lead' : 'hot leads', 'today'], was == null ? null : [was, was === 1 ? 'call' : 'calls', 'yesterday']].filter(Boolean).map(([v, a, b]) => h('div', {}, h('dt', {}, a, h('br'), b), h('dd', { text: num(v) })))));
}
const ROOM = 5; // appointments of one day before "and 3 more"
function appointments(d) {
  const today = istDay();
  const one = (b) => h('li', { class: b.end && new Date(b.end) < now() ? 'past' : null }, h('time', { text: clockTime(b.time) }), h('div', {}, h('strong', { text: b.name || 'No name given' }), b.reason ? h('span', { text: b.reason }) : null));
  return h('section', { class: 'soon' }, section('Appointments', '', button('Open the diary', { kind: 'plain', onclick: () => app.go('diary') })),
    h('div', { class: 'panel' }, d.days.slice(0, 2).map((x) => { const l = x.bookings.filter((b) => b.status === 'booked').sort((a, b) => a.time.localeCompare(b.time)), left = l.filter((b) => !(b.end && new Date(b.end) < now())), show = (left.length ? left : l).slice(0, ROOM);
      return h('div', {}, h('h3', {}, x.day === today ? 'Today' : 'Tomorrow', h('small', { text: longDay(x.day) })), show.length ? h('ul', {}, show.map(one)) : h('p', { class: 'muted', text: x.open?.length ? 'Nothing booked yet.' : 'Closed.' }), l.length > show.length ? h('p', { class: 'muted', text: `${num(l.length)} in all.` }) : null); })));
}
// What the month was good for, in a sentence of counted things. What is not known, or was none, is left out.
function deeds(r) {
  const b = (n) => h('b', { text: num(n) }), also = [];
  if (r.booked) also.push(['booked ', b(r.booked), r.booked === 1 ? ' appointment' : ' appointments']);
  if (r.messages) also.push(['took ', b(r.messages), r.messages === 1 ? ' message' : ' messages']);
  if (r.reached) also.push(['reached ', b(r.reached), r.reached === 1 ? ' person on a call it placed' : ' people on calls it placed']);
  return h('p', { class: 'deeds' }, `${persona()} answered `, b(r.answered), r.answered === 1 ? ' call' : ' calls', r.whileClosed ? [', ', b(r.whileClosed), ' of them while you were closed'] : null, '.', also.length ? [' It ', also.map((x, i) => [i ? (i === also.length - 1 ? ' and ' : ', ') : '', x]), '.'] : null);
}
// A new account has nothing to report. It gets the three things that make the first call a good one, in their order.
function firstSteps() {
  const step = (title, text, act) => h('li', {}, h('h3', { text: title }), h('p', { text }), act), samples = (me.client.sampleFacts || []).length;
  return h('section', { class: 'begin' }, section('Before the first call'), h('ol', { class: 'panel' },
    step('Have a practice call', `Talk to ${persona()} here, the way a customer would. You hear what callers will hear, and see the message that reaches you.`, button('Start a practice call', { icon: 'headset', onclick: () => app.go('practice') })),
    step('Check what it knows', `${samples ? 'Some of it is still a sample that comes with your type of business. ' : ''}Opening hours, services, prices and answers: ${persona()} says only what is written there.`, button('Open what it knows', { icon: 'book', kind: 'quiet', onclick: () => app.go('facts') })),
    step('Forward your number', me.lines?.phone ? `Set call forwarding on your phone to ${tied(me.lines.phone)}: always, or only when you are busy or do not answer. Then ring your own number once and see the call appear here.` : 'You keep your number. On your phone you set call forwarding to the assistant\'s line: always, or only when you are busy or do not answer. We tell you the number to forward to when your line is ready.', null)));
}
async function overview() {
  // Only the figures and the waiting list are needed for the page to make sense; anything else that fails is left out.
  const soft = (path) => api('GET', path).catch((e) => { if (e.status === 401) throw e; return null; });
  const [s, wait, latest, d, r] = await Promise.all([api('GET', '/api/v1/stats'), api('GET', '/api/v1/followups?limit=100'), soft('/api/v1/calls?direction=inbound&status=completed&limit=1'), soft('/api/v1/diary?days=2'), soft('/api/v1/report')]);
  const inv = s.invoice, b = s.before, last = latest?.calls[0], isNew = !last && !s.calls && !s.leads && !wait.total, diary = d?.on && d.days?.length ? appointments(d) : null;
  const trial = me.client.status === 'trial' && !trialUse(inv) ? h('p', {}, h('strong', { text: 'You are on a free trial. ' }), `It includes ${num(inv.includedMinutes)} minutes of calls in all, for the whole trial.`) : null;
  const minutes = h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: trialUse(inv) ? 'Trial minutes used so far' : 'Minutes used this month' }),
    inv.billable === false ? h('p', {}, h('strong', { text: `${num(s.minutes, 1)} minutes` }), ` on ${many(s.completed, 'call', 'calls')}. ${inv.notBillable || 'Nothing is billed for this month.'}`) : meter({ value: inv.minutes, limit: inv.includedMinutes, trial: trialUse(inv), rate: inv.overageRate }),
    h('div', { class: 'muted plan' }, trial, h('p', { text: inv.billable === false ? `${inv.tier} plan.` : inv.trial ? `${inv.tier} plan, on a free trial.` : `${inv.tier} plan. Extra minutes cost ${inr(inv.overageRate)} each.` })));
  const top = [h('div', { class: 'hello' }, head(`Namaste, ${me.client.contact || me.client.name}`)),
    me.client.status === 'paused' ? h('div', { class: 'notice bad' }, h('strong', { text: 'Outgoing calls are paused on your account. ' }), 'Contact us to resume.') : null, duty(s, last, isNew)];
  if (isNew) { badge(0); return [...top, firstSteps(), h('div', { class: 'month' }, minutes)]; }
  onTable = waitingPart(wait, diary && !matchMedia('(max-width:860px)').matches ? 4 : 3);
  return [...top,
    h('div', { class: `morning${diary ? ' two' : ''}` }, onTable, diary),
    d && !d.on ? h('p', { class: 'muted aside' }, `${persona()} can also book appointments during a call. `, button('Set up the diary', { kind: 'plain', onclick: () => app.go('diary') })) : null,
    section(`${monthName(s.month)} so far`, '', button('Full report', { kind: 'plain', onclick: () => app.go('report') })),
    h('div', { class: 'month' }, h('div', {},
      h('section', { class: 'panel did' }, r?.report ? deeds(r.report) : null, kpis([
        { label: 'Calls in all', value: num(s.completed), note: versus(s.completed, b, 'answered') },
        { label: 'Did not connect', value: num(s.failed), note: s.unconfirmed ? `and ${num(s.unconfirmed)} not confirmed` : '' },
        { label: 'Hot leads', value: num(s.hotLeads), note: versus(s.hotLeads, b, 'hotLeads') || `${many(s.leads, 'lead', 'leads')} in all` },
        { label: 'Our calls that were picked up', value: s.connectRate == null ? 'No outgoing calls yet' : `${s.connectRate}%`, quiet: s.connectRate == null },
        { label: 'Average length of a call', value: s.completed ? dur(s.avgSeconds) : 'No calls yet', quiet: !s.completed, note: s.completed ? 'minutes : seconds' : '' },
        { label: 'Rating from callers', value: s.csat == null ? 'No ratings yet' : `${s.csat} of 5`, quiet: s.csat == null },
      ])),
      h('section', { class: 'panel perday' }, h('h2', { class: 'sub first', text: 'Calls per day' }), columns(s.byDay, { month: s.month }))),
    h('div', {}, minutes,
      h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'How calls ended' }), ranked(s.outcomes, { empty: 'No finished calls this month.' })))),
  ];
}
let onTable = null; // the slips of the overview, while it is the page that is open

// A call listed as "not confirmed" becomes the real call, under that call's own id, when its report arrives (and a
// call can be erased on request). The list on screen is then out of date: it is drawn again, not answered with "not found".
const CALL_MOVED = 'This call has changed since the list was drawn. The list is up to date again: open the call from there.';
async function openCall(c, after) {
  try {
    const { call } = await api('GET', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}`);
    // A call that never connected has no caller on record, only the number that was dialled. That number can still be blocked.
    const number = numberOf(call), redo = () => { d.close(); after?.(); };
    const d = sheet(call.name || spaced(number) || 'Number not captured', [
      callNotices(call, SIDES, call.followUpKind === 'data_request' ? 'To see or erase what is held about this number, open "Do not call" and use "A customer\'s data request".' : ''),
      callStory(call, { api, aLabel, facts: bookedLine(call) }),
      phone(number) && !call.doNotCall ? h('div', {}, button('Never call this number again', { icon: 'block', kind: 'danger', onclick: () => block(number, redo) })) : null,
    ], callActs(call, call.followUp === 'open' ? () => markCall(call, redo) : null), { sub: callSub(call) });
  } catch (e) { if (e.status === 404 && after) { toast(CALL_MOVED, true); after(); } else fail(e); }
}
async function calls(filter) {
  const outgoing = me.agents.filter((a) => a.category !== 'inbound');
  let list; const again = () => { list.refresh(); count(); };
  const send = EXAMPLE ? async () => ({ error: 'This is an example, so no call goes out. In your own portal the phone would ring now.' }) : (body) => api('POST', '/api/v1/calls', body);
  const place = button('Place a call', { icon: 'out', onclick: () => placeCallDialog({ agents: outgoing, send, onPlaced: again }) });
  list = await longList({
    load: async (q) => { const r = await api('GET', `/api/v1/calls?${q}`); return { rows: r.calls, total: r.total }; }, noun: ['call', 'calls'], filters: [callFilter(typeof filter === 'string' ? filter : '')],
    file: { what: 'calls', cols: callCols(aLabel), log: logFile }, row: callRow(aLabel, (c) => openCall(c, again)), group: callDay, empty: 'No calls yet. They appear here as soon as your assistant answers or places one.',
  });
  return [h('div', { class: 'oneline' }, head('Calls', 'Every call your assistant answered or placed, newest first. Open one to read what was said.', outgoing.length ? place : null)), list.node];
}

const people = () => ({ api, aLabel, sides: SIDES, openCall, rows: true, mark: markCall });
const leads = () => leadsPage(people());

// The search window: people first, then single calls, by name or number.
async function find(q) {
  const at = `limit=5&q=${encodeURIComponent(q)}`, [l, c] = await Promise.all([api('GET', `/api/v1/leads?${at}`), api('GET', `/api/v1/calls?${at}`)]);
  return [...l.leads.map((x) => ({ label: x.name || spaced(x.number), sub: `${spaced(x.number)}, ${many(x.calls, 'call', 'calls')}, last ${inWords(x.at)}`, icon: 'person', run: () => openLead(x, people()) })),
    ...c.calls.map((x) => ({ label: x.name || spaced(numberOf(x)) || 'Number not captured', sub: `${callSub(x)}, ${callTag(x).textContent.toLowerCase()}`, icon: x.status === 'failed' ? 'hangup' : x.direction === 'inbound' ? 'in' : 'out', run: () => openCall(x) }))];
}

// ---- campaigns ----
// One example row per kind of call, so that nobody has to guess what a column holds. The numbers begin with 5: no
// phone in India has such a number, should the file ever be uploaded as it is.
const SAMPLE = { customer_name: ['Meena Sharma', 'Ramesh Gupta'], expert: ['Dr. Mehra', 'Dr. Mehra'], date: ['Monday', 'Tuesday'], time: ['11 am', '5:30 pm'], reason: ['six-month check-up', 'second visit'], invoice_no: ['1024', '1025'], amount: ['1500', '2400'], due_date: ['5 January', '7 January'], service: ['teeth cleaning', 'full body check-up'], project: ['Demo Residency', 'Demo Residency'], city: ['Delhi', 'Ahmedabad'], booking: ['hall booking for 200 guests', 'Goa trip for four'], order_id: ['5521', '5522'], product: ['cotton kurta', 'silk saree'], [PERMISSION]: ['form of 12 May', 'WhatsApp of 3 June'] };
function exampleFile(a) {
  const cols = ['phone', ...a.vars, ...(a.category === 'promotional' ? [PERMISSION] : [])], cell = (k, i) => (k === 'phone' ? `500001234${i + 5}` : SAMPLE[k]?.[i] || words(k));
  saveCsv(`example-${a.key}.csv`, toCsv(cols.map((k) => [k, (i) => cell(k, i)]), [0, 1]));
  toast('Saved. Replace the two example rows with your own people.');
}
// What was found in the pasted rows, said back before anything is sent. The service reads the list itself and has the last word.
function peek(text) {
  const l = String(text).split('\n').filter((x) => x.trim()); if (l.length < 2) return '';
  const by = ['\t', ';', ','].find((d) => l[0].includes(d)), cols = (by ? l[0].split(by) : [l[0]]).map((x) => x.replace(/^\uFEFF|"/g, '').trim()).filter(Boolean);
  return `${many(l.length - 1, 'row', 'rows')} found, with the columns ${cols.join(', ')}.`;
}
function newCampaign() {
  const out = me.agents.filter((a) => a.category !== 'inbound'); if (!out.length) { toast('This account has no outgoing assistants.', true); return; }
  const agent = select(out.map((a) => [a.key, a.label]), out[0].key), need = h('p', { class: 'hint' }), found = h('p', { class: 'found', role: 'status' });
  const name = input({ placeholder: 'Appointment reminders, this week', maxlength: 120 }), csv = h('textarea', { placeholder: 'phone,customer_name\n9829012345,Meena', class: 'mono', style: 'min-height:130px' });
  const file = input({ type: 'file', accept: LIST_FILES }), rate = input({ type: 'number', min: 1, max: 60, value: 10, inputmode: 'numeric' }), timing = campaignTiming(), how = timing.fields[0].querySelector('select');
  const paste = h('details', {}, h('summary', { text: 'Or paste the rows' }), field('Contact list', csv, LIST_HELP));
  const showFound = () => { found.textContent = peek(csv.value); };
  file.addEventListener('change', async () => { if (!file.files[0]) return; flag(file, ''); flag(csv, '');
    try { csv.value = await listFrom(file.files[0]); } catch (e) { file.value = ''; paste.open = true; flag(file, e.message); return; }
    showFound(); if (!found.textContent) { paste.open = true; flag(csv, 'This file has no rows under its first line. Choose another one, or paste the rows here.'); } });
  csv.addEventListener('input', showFound);
  const chosen = () => out.find((x) => x.key === agent.value);
  const showNeed = () => { need.textContent = campaignNeeds(chosen(), `This is a sales call, so add a column named ${PERMISSION} that says how each person agreed to be called, for example "form of 12 May". Whoever has nothing there is not called, unless you recorded their permission before.`); };
  agent.addEventListener('change', showNeed); showNeed();
  const w = me.window, hours = w && w.end - w.start < 24 ? `Calls go out between ${hour(w.start)} and ${hour(w.end)}. ` : '';
  const parts = [
    ['What for', [field('Kind of call', agent), field('Name of this campaign', name, 'Only you see it.')]],
    ['Who', [h('div', { class: 'stack' }, h('p', {}, need), h('div', {}, button('Download an example file', { icon: 'download', kind: 'quiet', onclick: () => exampleFile(chosen()) }))), field('Your list as a file', file, 'A file saved from Excel or Google Sheets as CSV.'), found, paste]],
    ['When', [h('p', { class: 'muted', text: `${hours}Numbers on your do-not-call list are left out by themselves.` }), timing.fields, field('Calls per minute', rate, 'Between 1 and 60. Ten is a good start: your team can keep up with the people who want to talk to somebody.')]],
  ];
  let at = 0;
  const id = 'new-campaign', marks = parts.map(([t]) => h('li', { text: t })), panes = parts.map(([, nodes]) => h('div', { class: 'form' }, nodes));
  const back = button('Back', { kind: 'quiet', onclick: () => show(at - 1) }), next = h('button', { class: 'btn small', type: 'submit', form: id });
  const label = () => { next.textContent = at < 2 ? 'Next' : how.value === 'draft' ? 'Save as a draft' : how.value === 'now' ? 'Create and start calling' : 'Create and call at that time'; };
  function show(n) { at = n; panes.forEach((p, i) => { p.hidden = i !== n; }); marks.forEach((m, i) => (i === n ? m.setAttribute('aria-current', 'step') : m.removeAttribute('aria-current'), m.classList.toggle('past', i < n))); back.hidden = !n; label(); }
  how.addEventListener('change', label);
  const form = h('form', { id, novalidate: true }, h('ol', { class: 'csteps' }, marks), panes), d = dialog('New campaign', form, [back, next]);
  show(0); agent.focus();
  const ready = [
    () => !!name.value.trim() || (flag(name, 'Give it a name, so that you find it again.'), false),
    () => !!peek(csv.value) || (paste.open = true, flag(csv, 'Choose a file or paste the rows. The first line is the column names, then one line for each person.'), false),
    () => { const n = Number(rate.value); return (Number.isInteger(n) && n >= 1 && n <= 60) || (flag(rate, 'Enter a whole number from 1 to 60.'), false); },
  ];
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!ready[at]()) return;
    if (at < 2) { show(at + 1); panes[at].querySelector('select,input,button').focus(); return; }
    const t = timing.read(); if (!t) return;
    if (EXAMPLE) return inExample('puts everybody on the list and calls them one after the other, at the time and the pace you chose.');
    next.disabled = true;
    try { const r = await api('POST', '/api/v1/campaigns', { name: name.value.trim(), agent: agent.value, csv: listToSend(csv.value), rate_per_min: Number(rate.value), ...t }); d.close(); app.go('campaign', r.campaign.id); campaignCreated(r.campaign); }
    catch (ex) { show(1); paste.open = true; if (!campaignProblem(ex, chosen(), csv)) { show(2); fail(ex); } next.disabled = false; }
  });
}
const DONE = { start: 'started', pause: 'paused', cancel: 'cancelled' };
const SHOWN = [['done', 'Reached', (x) => x.status === 'done'], ['pending', 'Still to call', (x) => ['queued', 'retry', 'calling'].includes(x.status)], ['failed', 'Not reached', (x) => x.status === 'failed'], ['blocked', 'Not allowed to call', (x) => x.status === 'blocked'], ['cancelled', 'Cancelled', (x) => x.status === 'cancelled']];
async function campaignPage(id) {
  const r = await api('GET', `/api/v1/campaigns/${encodeURIComponent(id)}?limit=500`), k = r.campaign, box = h('section', { class: 'panel progress' });
  const send = (action) => async () => { await api('POST', `/api/v1/campaigns/${k.id}/${action}`, {}); app.go('campaign', k.id); return `Campaign ${DONE[action]}`; };
  const act = (action, text, pic, kind = '') => button(text, { icon: pic, kind, onclick: own('starts, pauses or ends the calls to this list.', async () => { try { toast(await send(action)()); } catch (e) { fail(e); } }) });
  const cancel = () => confirmDo('Cancel this campaign?', 'Nobody who has not been called yet is called any more. It cannot be started again.', 'Cancel campaign', send('cancel'), true, 'Keep it');
  function draw({ stats: s, status }) {
    const seg = SHOWN.map(([key, label]) => [key, label, Number(s[key]) || 0]).filter(([key, , n]) => n || key === 'done' || (key === 'pending' && status !== 'completed'));
    box.replaceChildren(h('p', { class: 'deeds' }, h('b', { text: num(s.done || 0) }), ` of ${many(s.total, 'person', 'people')} reached.`), h('div', { class: 'segs', 'aria-hidden': 'true' }, seg.filter(([, , n]) => n).map(([key, , n]) => h('i', { class: key, style: `flex-grow:${n}` }))),
      h('ul', { class: 'keys' }, seg.map(([key, label, n]) => h('li', {}, h('i', { class: key }), `${label} `, h('b', { text: num(n) })))));
  }
  draw(k);
  // While people are being called the figures move by themselves; the list under them stays as it was read.
  if (k.status === 'running') { const t = setInterval(async () => { if (!box.isConnected) return clearInterval(t); if (document.hidden) return; try { draw((await api('GET', `/api/v1/campaigns/${k.id}?limit=1`)).campaign); } catch { /* the next turn tries again */ } }, 20000); }
  const have = SHOWN.filter(([, , is]) => r.contacts.some(is)), pick = select([['', 'All'], ...have.map(([key, label]) => [key, label])], ''), list = h('div');
  const rows = () => {
    const is = SHOWN.find(([key]) => key === pick.value)?.[2], all = is ? r.contacts.filter(is) : r.contacts, ul = h('ul');
    const more = button('Show more', { kind: 'quiet', onclick: () => step() }), step = () => { const at = ul.childElementCount; ul.append(...all.slice(at, at + 50).map(contactRow)); more.hidden = ul.childElementCount >= all.length; if (at) ul.children[at]?.querySelector('a,button')?.focus({ preventScroll: true }); };
    step(); list.replaceChildren(all.length ? h('div', { class: 'prows' }, ul) : h('p', { class: 'empty', text: 'Nothing here yet.' }), more, !is && k.stats.total > r.contacts.length ? h('p', { class: 'muted', text: `Only the first ${num(r.contacts.length)} of ${num(k.stats.total)} can be listed here.` }) : '');
  };
  pick.addEventListener('change', rows); rows();
  return [
    h('button', { class: 'back', type: 'button', onclick: () => app.go('campaigns') }, icon('left', 18), 'All campaigns'),
    head(k.name, `${aLabel(k.agentKey)}. Created ${inWords(k.createdAt)}.`, k.status === 'draft' || k.status === 'paused' ? act('start', 'Start calling', 'play') : null, k.status === 'running' ? act('pause', 'Pause', 'pause', 'quiet') : null,
      ['draft', 'running', 'paused'].includes(k.status) ? button('Cancel campaign', { kind: 'danger', onclick: own('ends the calls to this list.', cancel) }) : null),
    pausedWhy(k) ? h('div', { class: 'notice bad' }, h('strong', { text: 'This campaign was paused automatically. ' }), `${pausedWhy(k)} Nobody on the list was marked as tried. Once this is put right, start the campaign again. If it is not something you can change yourself, contact us.`) : null,
    box,
    h('div', { class: 'cols' }, h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'What people said' }), ranked(k.stats.outcomes, { empty: 'No calls finished yet.' })),
      h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'How it calls' }), h('dl', { class: 'kv' }, h('dt', { text: 'Status' }), h('dd', {}, campaignTag(k)), k.maxAttempts ? [h('dt', { text: 'Tries per number' }), h('dd', { text: num(k.maxAttempts) })] : null, k.ratePerMin ? [h('dt', { text: 'Calls per minute' }), h('dd', { text: num(k.ratePerMin) })] : null))),
    section('Everybody on the list'), have.length > 1 ? h('div', { style: 'margin-bottom:12px' }, chips(pick, 'Show')) : null, list,
  ];
}
async function campaigns() {
  const r = await api('GET', '/api/v1/campaigns');
  // Calling hours are named unless they cover the whole day.
  const w = me.window, hours = w && w.end - w.start < 24 ? ` between ${hour(w.start)} and ${hour(w.end)}` : '', make = () => button('New campaign', { icon: 'plus', onclick: newCampaign });
  return [
    h('div', { class: 'oneline' }, head('Campaigns', `Upload a list and your assistant calls it${hours}, at the pace you set.`, r.campaigns.length ? make() : null)),
    r.campaigns.length ? h('div', { class: 'panel' }, table([
      { label: 'Campaign', main: true, cell: (c) => [h('strong', { text: c.name }), h('div', { class: 'muted', text: pausedWhy(c) ? `Paused automatically: ${pausedWhy(c)}` : aLabel(c.agentKey) })] }, { label: 'Status', cell: campaignTag },
      { label: 'People', r: true, cell: (c) => num(c.total) }, { label: 'Created', time: true, cell: (c) => when(c.createdAt) },
    ], r.campaigns, { onRow: (c) => app.go('campaign', c.id) })) : h('div', { class: 'panel' }, blank({ icon: 'megaphone', title: 'No campaigns yet', text: 'Reminders for tomorrow\'s appointments, payments that are due, customers you have not seen for a while: give your assistant the list, and see here who was reached and what they said.', actions: [make()] })),
  ];
}

// ---- invoices ----
async function invoices() {
  const r = await api('GET', '/api/v1/invoices'), c = r.current, onTrial = trialUse(c);
  const dueOn = (i) => i.dueDate || i.dueAt, late = (i) => i.status === 'issued' && dueOn(i) && String(dueOn(i)).slice(0, 10) < istDay(), open = r.invoices.filter((i) => i.status === 'issued');
  const row = (a, b, cls) => h('div', { class: cls }, h('dt', { text: a }), h('dd', { text: b }));
  // The bills of the example are made up and have no page of their own.
  const opens = (i, text, cls) => (EXAMPLE ? button(text, { size: '', kind: cls.replace(/^btn ?/, ''), onclick: () => inExample('opens the invoice, to read, to print or to save as a PDF.') }) : webLink(i.url, text, cls));
  return [
    head('Invoices', 'One GST invoice a month, issued on the 1st for the month before.'),
    ...open.map((i) => h('div', { class: `notice ${late(i) ? 'bad' : ''} pay` }, h('p', {}, h('strong', { text: `${inr(i.total)} for ${monthName(i.month)}. ` }), dueOn(i) ? `${late(i) ? 'It was' : 'It is'} due on ${day(dueOn(i))}.` : ''), h('div', { class: 'row-actions' }, webLink(i.paymentLink, 'Pay now', 'btn small'), opens(i, 'Open the invoice', 'btn small quiet')))),
    section(`${monthName(c.month)}, so far`),
    // A month in which nothing is billed has no estimate to show, only the reason.
    c.billable === false ? h('div', { class: 'panel' }, h('p', { text: c.notBillable || `Nothing is billed for ${monthName(c.month)}.` })) : h('div', { class: 'panel mybill' },
      h('div', {}, h('p', { class: 'muted', text: 'Estimated total' }), h('p', { class: 'mysum', text: inr(c.total) }), h('p', { class: 'muted', text: onTrial ? `Nothing is charged during the trial. When its ${num(c.includedMinutes)} minutes are used, your assistant makes no more outgoing calls until you choose a plan.` : 'GST included. It can still grow with extra minutes.' })),
      h('dl', {}, row(`${c.tier} plan${c.trial ? ' (free trial)' : ''}`, inr(c.lineItems.base)),
        row('Extra minutes', c.overageMinutes ? `${num(c.overageMinutes, 1)} at ${inr(c.overageRate)} = ${inr(c.lineItems.overage)}` : 'none'), c.lineItems.setup ? row('One-time setup', inr(c.lineItems.setup)) : null, row(`GST (${c.taxType})`, inr(c.gst)), row('Total', inr(c.total), 'last')),
      h('p', { class: 'muted mynote', text: onTrial ? `Trial minutes: ${num(c.minutes, 1)} used so far of ${num(c.includedMinutes)} in the whole trial.` : `Minutes: ${num(c.minutes, 1)} used of ${num(c.includedMinutes)} included.` })),
    section('Issued invoices'),
    h('div', { class: 'panel' }, table([
      { label: 'For', main: true, cell: (i) => [h('strong', { text: monthName(i.month) }), h('div', { class: 'muted', text: i.number })] }, { label: 'Issued', time: true, cell: (i) => day(i.issuedAt) }, { label: 'Due', time: true, cell: (i) => day(dueOn(i)) },
      { label: 'Total', r: true, cell: (i) => inr(i.total) }, { label: 'Status', cell: (i) => (late(i) ? tag('failed', 'Overdue') : i.status === 'issued' ? tag('issued', 'To be paid') : tag(i.status)) },
      { label: '', cell: (i) => h('div', { class: 'row-actions' }, opens(i, 'Open and print', 'btn small quiet'), i.status !== 'paid' ? webLink(i.paymentLink, 'Pay now', 'btn small') : null) },
    ], r.invoices, { empty: c.billable === false ? 'No invoices have been issued.' : onTrial ? 'No invoices. A free trial has none.' : 'No invoices issued yet. Your first one arrives on the 1st of next month.' })),
  ];
}

// ---- what the assistant knows ----
// Changes that were not saved are kept while somebody looks at another page, and are there when they come back.
let draft = null;
window.addEventListener('beforeunload', (e) => { if (draft?.dirty && !EXAMPLE) e.preventDefault(); });
const LEFT = 'Your changes under "What it knows" are not saved yet. Open that page again to save them.';
const keepDraft = (form) => onLeave(form, () => { if (draft?.dirty && !EXAMPLE) toast(LEFT, true); });
// The diary keeps opening times of its own (services/diary-settings.js: hoursBeside). Said after a save, while the two differ.
function besideDiary(d, changed, say, save) {
  if (d?.otherHours && !d.otherHours.week && changed) return h('div', { class: 'notice' }, h('strong', { text: 'The diary has times of its own. ' }), `Appointments are still booked ${weekInWords(d.settings.week)}. The new hours could not be read as times, so check them in the diary's settings.`, h('div', { class: 'row-actions gap' }, button('Open the diary', { kind: 'quiet', onclick: () => app.go('diary') })));
  return hoursNotice(d, async (week) => { await api('PATCH', '/api/v1/diary?days=1', { week }); say('Saved. The diary has the same hours now.'); focusAgain(save); });
}
async function facts() {
  if (draft?.dirty) { keepDraft(draft.form); return draft.nodes; }
  const p = me.client.profile || {}, area = (value, min = 96, more = {}) => h('textarea', { value, style: `min-height:${min}px`, ...more });
  const f = { name: input({ value: p.businessName || '' }), persona: input({ value: p.persona || '' }), language: select([['hinglish', 'Hinglish, the way people talk here'], 'hindi', 'english'], p.language || 'hinglish'), hours: input({ value: p.hours || '', placeholder: 'Monday to Saturday, 10 am to 7 pm' }), city: input({ value: p.city || '' }), address: input({ value: p.address || '' }),
    website: input({ value: p.website || '', inputmode: 'url' }), esc: input({ value: p.escalationPhone || '', type: 'tel' }), services: area((p.services || []).join('\n'), 140), policy: area(p.policy || '') };
  const faqs = rowEditor({ rows: p.faqs || [], more: 'Add a question', empty: 'No questions yet. Think of the five things callers ask most.', cols: [{ key: 'q', label: 'Question', must: true, long: true, hint: 'Is there parking?' }, { key: 'a', label: 'Answer', must: true, long: true, hint: 'Yes, in front of the building.' }] });
  const more = moreFacts(p, { sharedVoice: me.sharedVoice, vertical: me.client.vertical, engine: me.client.engine }), [prices, documents, booking] = more.lists, over = h('div', {}, leftOutNotice(me.client), sampleNotice(me.client));
  const save = h('button', { class: 'btn', type: 'submit', text: 'Save changes' }), undo = button('Undo', { kind: 'plain', size: '', onclick: () => { draft = null; app.go('facts'); } });
  // What happened to the save is said by the service (saved and sent to the assistants, still being sent, saved
  // but not sent, nothing to change). It is several sentences at times, so it stays above the button until the next change.
  const said = h('div', { role: 'status', 'aria-live': 'polite' }), state = h('p', { class: 'keepstate' }), bar = h('div', { class: 'keepbar' }, said, h('div', { class: 'keepgo' }, state, undo, save));
  const say = (text, bad) => { said.replaceChildren(text ? h('div', { class: `notice ${bad ? 'bad' : 'ok'}`, style: 'margin:0', text }) : ''); bar.classList.toggle('on', !!text || !!draft?.dirty); state.hidden = !!text && !draft?.dirty; };
  const part = (title, text, ...kids) => h('section', { class: 'kpart' }, h('div', {}, h('h2', { text: title }), h('p', { class: 'muted', text })), h('div', { class: 'panel form' }, kids));
  const form = h('form', { class: 'facts', novalidate: true },
    part('Your business', 'What callers are told about where you are and when you are open.', field('Business name, as the assistant says it', f.name), field('Opening hours', f.hours), h('div', { class: 'two' }, field('Address', f.address), field('City', f.city)), field('Website', f.website)),
    part('Your assistant', 'Its name, how it speaks and how it sounds.', h('div', { class: 'two' }, field('Assistant\'s name', f.persona), field('Language', f.language)), more.voice),
    part('Services and prices', 'What you offer, and what it costs.', field('Services, one per line', f.services), prices, documents),
    part('Questions and answers', 'The assistant answers only from what is written here.', h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Common questions' }), faqs.node), field('Policies the assistant may state', f.policy, 'Refunds, cancellations, how to pay.')),
    part('When a caller wants a person', 'Without a number here the assistant takes a message, and you find it on your overview.', field('Number to give when a caller wants a person', f.esc), more.handover, booking), bar);
  const values = () => [...form.querySelectorAll('input,select,textarea')].map((x) => x.value.trim()).filter(Boolean).join('\u0001');
  const nodes = [head('What your assistant knows', 'Keep this current. The assistant will not make up an answer; if it is not here, it offers a callback.'), over, form];
  let was = values(); draft = { nodes, form, dirty: false };
  const look = () => { const mine = draft; if (mine?.form !== form) return; mine.dirty = values() !== was; state.textContent = mine.dirty ? 'You have unsaved changes.' : 'After you save, the changes go to your assistant straight away, and you read here when calls use them.'; undo.hidden = !mine.dirty; save.classList.toggle('quiet', !mine.dirty); state.hidden = !!said.textContent && !mine.dirty; bar.classList.toggle('on', mine.dirty || !!said.textContent); };
  form.addEventListener('input', () => { if (said.textContent) say(''); look(); }); form.addEventListener('change', look); look();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    // An entry with an empty half is not saved and not thrown away either: the form stops and points at it.
    const q = faqs.read(); if (!q) return;
    const rest = more.read(); if (!rest) return;
    if (EXAMPLE) return inExample('sends your changes to the assistant straight away, and tells you when calls use them.');
    if (!more.voiceFits(f.persona.value, () => form.requestSubmit())) return;
    save.disabled = true; say(''); const hoursBefore = me.client.profile?.hours || '';
    try {
      const r = await api('PATCH', '/api/v1/me/profile', { businessName: f.name.value.trim(), persona: f.persona.value.trim(), language: f.language.value, hours: f.hours.value.trim(), city: f.city.value.trim(), address: f.address.value.trim(), website: f.website.value.trim(), escalationPhone: f.esc.value.trim(), services: lines(f.services.value), policy: f.policy.value.trim(), faqs: q, ...rest });
      me.client = r.client; over.replaceChildren(...[leftOutNotice(r.client), sampleNotice(r.client)].filter(Boolean)); was = values(); look();
      // An older service sends no note: then all that is known is that the details were saved.
      say(r.note || 'Saved.', r.assistants === 'failed' || r.assistants === 'held');
      if (r.client.diary?.on) said.append(...[besideDiary(await api('GET', '/api/v1/diary?days=1').catch(() => null), hoursBefore !== (r.client.profile?.hours || ''), say, save)].filter(Boolean));
    } catch (ex) { if (ex.status === 400) say(ex.message, true); else fail(ex); } // what has to be put right stays too
    save.disabled = false; focusAgain(save);
  });
  keepDraft(form); return nodes;
}

// ---- numbers that are never called ----
// A block is reported only when the service answers with the number it has blocked. Anything else is a failure.
async function blockNumber(number) {
  const r = await api('POST', '/api/v1/optout', { number, reason: 'manual' });
  if (!r?.suppressed?.number) throw new Error('That number could not be blocked. Check it and try again.');
  return r.suppressed.number;
}
function block(raw, after) {
  const number = phone(raw); if (EXAMPLE) return inExample('puts the number on your do-not-call list, and your assistant never dials it again.');
  if (!number) { toast('This call has no full phone number on record, so there is nothing to block.', true); return; }
  confirmDo('Never call this number again?', `${number} will be blocked for all outgoing calls from your assistant.`, 'Block number', async () => { const done = await blockNumber(number); return () => { toast(`${done} is blocked.`); after?.(); }; }, true);
}
// ---- everything held about one phone number, for a person who asks ----
// Written to be read by a business owner and handed to their customer: grouped by what the record is, every
// value labelled, every date in India time with its year. A value that is not there is left out, never shown as
// "null". The rows written by hand come first; whatever else a record holds follows under its own field name,
// so nothing that is held is left out. Only ids and markers that the software alone reads are not shown.
const stamp = (iso) => { const d = iso ? new Date(iso) : null; return d && !Number.isNaN(d.getTime()) ? d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''; };
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
const fieldName = (k) => words(String(k).replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_.]+/g, ' ').toLowerCase());
const plain = (v) => (v == null || v === '' ? '' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : typeof v === 'string' ? (ISO_TIME.test(v) ? stamp(v) : v.trim())
  : Array.isArray(v) ? v.map(plain).filter(Boolean).join(', ') : typeof v === 'object' ? Object.entries(v).map(([k, x]) => [fieldName(k), plain(x)]).filter(([, x]) => x).map(([k, x]) => `${k}: ${x}`).join('; ') : String(v));
const UNSHOWN = ['id', 'clientId', 'engine', 'callId', 'engineCallId', 'hold', 'campaignId', 'contactId', 'day', 'month', 'steps', 'slot', 'claim', 'version', 'purged', 'seq', 'ord', 'lastCallId'];
const NAMED = { sentiment: 'Mood of the call', score: 'Lead score (of 100)', needsHuman: 'A person was needed', source: 'Started from', failureReason: 'Why it did not connect', optOutCheck: 'May have asked not to be called', dataRequest: 'Asked about their personal data',
  followUpBy: 'Follow-up marked by', processedAt: 'Result received', attempt: 'Attempt number', outcome: 'Result', dryRun: 'Simulated, nothing was dialled', consentRef: 'How they agreed to sales calls', vars: 'Details the assistant was given', from: 'Called from', to: 'Number dialled', customer: 'Number of the person', number: 'Number', phone: 'Number',
  nextAt: 'Next try after', lastCode: 'Last reason', revokedReason: 'Why it was withdrawn', expiresAt: 'Ends on', ip: 'Internet address it came from', plan: 'Plan asked about', vertical: 'Type of business', agentKey: 'Kind of call', direction: 'Direction' };
// Where a call or a lead came from, and other values kept as a short code, in words.
const ORIGIN = { api: 'Your own software or this portal', campaign: 'A campaign', inbound: 'An incoming call', engine: 'The voice service', website: 'The website form' };
const said = (k, v) => (typeof v !== 'string' ? v : k === 'source' ? ORIGIN[v] || (v.startsWith('voice:') ? `A call (${aLabel(v.slice(6))})` : words(v)) : /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(v) ? words(v) : v);
// `known` rows are [label, value, [fields used]]. A number that is simply the number asked about is not repeated on every record.
function record(rec, number, known) {
  const used = new Set(known.flatMap(([, , keys]) => keys || []));
  const more = Object.entries(rec || {}).filter(([k, v]) => !used.has(k) && !UNSHOWN.includes(k) && v !== number).map(([k, v]) => [NAMED[k] || fieldName(k), said(k, v)]);
  const kept = [...known, ...more].map(([k, v]) => [k, v instanceof Node ? v : plain(v)]).filter(([, v]) => v);
  return kept.length ? h('dl', { class: 'kv' }, kept.map(([k, v]) => [h('dt', { text: k }), h('dd', {}, v)])) : null;
}
const PURPOSE = { marketing: 'Sales and marketing calls', lead_qualify: 'A call about their enquiry', withdrawal: 'Consent withdrawn' };
const FOLLOWED = { open: 'Waiting to be handled', done: 'Handled' };
const HOW_GIVEN = { website: 'On the website form', api: 'Recorded from your own software', manual: 'Recorded by hand' };
function heldDialog(number, x) {
  const list = (k) => (Array.isArray(x[k]) ? x[k].filter((it) => it && typeof it === 'object') : []);
  const part = (title, items, draw) => (items.length ? h('section', { class: 'held' }, h('h3', { text: `${title} (${num(items.length)})` }), items.map((it) => h('div', { class: 'held-item' }, draw(it)))) : null);
  const call = (c) => [
    h('p', {}, h('strong', { text: stamp(c.endedAt || c.at) || 'Date not recorded' }), `, ${aLabel(c.agentKey)}, ${c.direction === 'inbound' ? 'they called' : 'we called'}`),
    record(c, number, [['Result', callTag(c).textContent, ['status', 'outcome']],
      ['Length', c.seconds ? `${dur(c.seconds)} (minutes : seconds)` : '', ['seconds', 'minutes']], ['Name given', c.name, ['name']], ['Summary', c.summary, ['summary']],
      ['Details noted on the call', c.extracted, ['extracted']], ['Rating given', c.rating ? `${c.rating} of 5` : '', ['rating']],
      ['Follow-up', c.followUp ? [c.followUpReason, FOLLOWED[c.followUp] || words(c.followUp), c.followUpAt ? `on ${stamp(c.followUpAt)}` : ''].filter(Boolean).join(', ') : '', ['followUp', 'followUpReason', 'followUpAt', 'followUpKind']],
      ['Note written at the follow-up', c.followUpNote, ['followUpNote']], ['Recording', listen(c, api), ['recordingUrl']],
      ['Erased after the retention period', c.purged ? `The transcript, summary, details and the link to the recording were erased${c.purgedAt ? ` on ${stamp(c.purgedAt)}` : ''}.` : '', ['purgedAt']],
      ['', '', ['at', 'endedAt', 'agentKey', 'direction', 'transcript']]]),
    String(c.transcript || '').trim() ? h('details', {}, h('summary', { text: 'What was said (transcript)' }), transcript(c.transcript)) : null,
  ];
  const parts = [
    ['calls', part('Calls', list('calls'), call)],
    ['a lead record', part('Lead record', list('leads'), (l) => record(l, number, [['Name', l.name, ['name']], ['Interest', words(l.temperature), ['temperature']], ['Calls counted', l.calls, ['calls']], ['Last call', stamp(l.at), ['at']], ['What they wanted', l.summary, ['summary']]]))],
    ['appointments', part('Appointments', list('bookings'), (b) => record(b, number, [['For', atTime(b), ['time', 'start', 'end', 'at']], ['Length in minutes', b.minutes, ['minutes']], ['Status', b.status === 'cancelled' ? 'Cancelled' : 'Booked', ['status']], ['Name', b.name, ['name']], ['What it is about', b.reason, ['reason']],
      ['How it was made', b.source === 'call' ? `By the assistant on a call (${aLabel(b.agentKey)})` : 'Entered by hand', ['source', 'agentKey', 'by']], ['Made on', stamp(b.createdAt), ['createdAt', 'bookedIn']], ['Cancelled on', stamp(b.cancelledAt), ['cancelledAt']],
      ['Also kept in', b.calUid ? 'Your Cal.com' : '', ['calUid']], ['Erased after the retention period', b.purged ? `The name and the reason were erased${b.purgedAt ? ` on ${stamp(b.purgedAt)}` : ''}.` : '', ['purgedAt']], ['', '', ['ref', 'callSid']]]))],
    ['consent', part('Consent on record', list('consent'), (c) => record(c, number, [['Agreed to', PURPOSE[c.purpose] || words(c.purpose), ['purpose']], ['Recorded on', stamp(c.at), ['at']], ['How it was given', HOW_GIVEN[c.source] || words(c.source), ['source']],
      ['Your reference', c.ref, ['ref']], ['Words they agreed to', c.text, ['text']], ['Withdrawn on', stamp(c.revokedAt), ['revokedAt']], ['Why it was withdrawn', c.revokedReason ? blockedWhy({ reason: c.revokedReason }) : '', ['revokedReason']]]))],
    ['a do-not-call entry', part('Do-not-call list', list('suppression'), (s) => record({ ...s, clientId: undefined }, number, [['Blocked on', stamp(s.at), ['at']], ['Why', blockedWhy(s), ['reason']], ['Until', s.until ? stamp(s.until) : 'No end date', ['until', 'expiresAt']],
      ['Covers', s.clientId === '*' ? 'Every business served by this service' : '', []]]))],
    ['a withdrawal of consent', part('Consent withdrawn', list('withdrawals'), (w) => record(w, number, [['Withdrawn on', stamp(w.at), ['at', 'revokedAt']], ['How', blockedWhy({ reason: w.source }), ['source', 'revokedReason']],
      ['What it means', 'Sales calls to this number need fresh consent, recorded after this date.', ['purpose', 'ref', 'ip', 'text']]]))],
    ['calling lists', part('On calling lists', list('campaignContacts'), (c) => record(c, number, [['Added on', stamp(c.at), ['at']], ['Status', words(c.status === 'cancelled' ? 'cancelled with the campaign' : c.status), ['status']], ['Times tried', c.attempts, ['attempts']],
      ['Result', contactResult(c), ['outcome', 'lastCode', 'nextAt']], ['Details the assistant was given', c.vars, ['vars']], ['Erased after the retention period', c.purged ? `The details were erased${c.purgedAt ? ` on ${stamp(c.purgedAt)}` : ''}.` : '', ['purgedAt']]]))],
    ['a count of recent calls', part('Calls counted towards the daily limit', list('dialSlots'), (s) => record(s, number, [['Counted on', stamp(s.at), ['at']], ['Call number that day', s.n, ['n']]]))],
    ['messages to your own system', part('Messages your own system has not taken yet', list('undeliveredEvents'), (e) => record(e.data, number, [['Kind', eventName(e.type), []], ['Written down on', stamp(e.at), []], ['Next try after', stamp(e.nextAt), []]]))],
    ['website enquiries', part('Website enquiries', list('siteLeads'), (l) => record(l, number, [['Received', stamp(l.at), ['at']], ['Name', l.name, ['name']], ['Business', l.business, ['business']], ['Message', l.message, ['message']]]))],
  ];
  const shown = parts.filter(([, node]) => node), none = parts.filter(([, node]) => !node).map(([name]) => name);
  const body = h('div', { class: 'held-all' },
    h('p', { class: 'muted', text: `What your account holds about ${number}, as it stood on ${stamp(x.exportedAt) || 'the day it was asked for'}. All dates and times are India time.` }),
    shown.length ? shown.map(([, node]) => node) : h('div', { class: 'notice ok', style: 'margin:0', text: 'Nothing is held about this number: no calls, no lead record, no appointment, no consent and no do-not-call entry.' }),
    shown.length && none.length ? h('p', { class: 'muted', text: `Not held for this number: ${none.join(', ')}.` }) : null);
  dialog(`Everything held about ${number}`, body, [h('button', { class: 'btn small quiet', type: 'button', text: 'Copy as text', onclick: () => copy(body.innerText, body) })]);
}

async function doNotCall() {
  const blocked = await longList({ load: async (q) => { const r = await api('GET', `/api/v1/suppression?${q}`); return { rows: r.suppression, total: r.total }; }, noun: ['blocked number', 'blocked numbers'], look: 'Number', empty: 'No blocked numbers yet.',
    cols: [{ label: 'Number', main: true, cell: (s) => h('strong', { text: spaced(s.number) }) }, { label: 'Why', cell: blockedWhy }, { label: 'Blocked on', cell: (s) => day(s.at) }, { label: 'Until', cell: (s) => (s.until ? day(s.until) : 'No end date') }] });
  const n = input({ type: 'tel', inputmode: 'tel', placeholder: '98290 12345', autocomplete: 'off' }), add = button('Block number', { icon: 'block', type: 'submit' });
  const form = h('form', { class: 'panel inline', novalidate: true }, field('Mobile number to block', n), add);
  // The number is read here the way the service reads it. A slip of the keyboard stops here and is never sent.
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const number = phone(n.value); if (!number) { flag(n, PHONE_HELP); return; }
    if (EXAMPLE) return inExample('puts the number on the list, and your assistant never dials it again.');
    add.disabled = true;
    try { toast(`${await blockNumber(number)} is blocked.`); n.value = ''; await blocked.refresh(); } catch (ex) { fail(ex); }
    add.disabled = false;
  });
  const pn = input({ type: 'tel', inputmode: 'tel', placeholder: '98290 12345', autocomplete: 'off' });
  const priv = async (kind) => {
    const number = phone(pn.value); if (!number) { flag(pn, PHONE_HELP); return; }
    flag(pn, '');
    if (EXAMPLE) return inExample(kind === 'export' ? 'shows everything that is held about the number, ready to hand to the person who asked.' : 'deletes the calls, the transcripts and the details of the person for good.');
    if (kind === 'export') {
      try { const x = await api('POST', '/api/v1/privacy/export', { number }); if (!x?.data || typeof x.data !== 'object') throw new Error('The data could not be read. Try again.'); heldDialog(number, x.data); } catch (ex) { fail(ex); }
      return;
    }
    confirmDo(`Erase everything about ${number}?`, 'Call records, transcripts, lead details, appointments and consent records for this number are deleted for good. If the number is on the do-not-call list it stays there, so it is never called again.', 'Erase data', async () => {
      const x = await api('POST', '/api/v1/privacy/erase', { number });
      if (!x?.erased) throw new Error('The service did not confirm the erasure, so treat it as not done. Check the number and try again.');
      count();
      // The mark that this person took consent back outlives the erasure, like the do-not-call entry: say so when there is one.
      // An appointment the assistant also put into the business's own Cal.com cannot be deleted from here (x.note).
      return `Erased ${many(x.erased.calls, 'call', 'calls')}, ${many(x.erased.leads, 'lead record', 'lead records')} and ${many(x.erased.bookings, 'appointment', 'appointments')} for ${number}.${x.note ? ` ${x.note}` : ''}${x.withdrawalKept ? ' The note that this person withdrew consent is kept, so sales calls to them still need fresh consent.' : ''}`;
    }, true);
  };
  return [
    head('Do not call', 'Numbers your assistant will never dial.'), form,
    h('details', { class: 'aside' }, h('summary', { text: 'How numbers get on this list, and off it' }),
      h('p', { text: 'Anyone who clearly asks on a call not to be called is added here as soon as the call\'s result arrives, a moment after the call ends.' }),
      h('p', { text: 'When it is not clear what the person meant (for example "not at this time of day"), nothing is blocked: the call goes on your follow-up list for you to check.' }),
      h('p', { text: 'To take a number off this list, contact us with the person\'s request.' })),
    blocked.node,
    section('A customer\'s data request', 'If someone asks what you hold about them, or asks you to delete it, do it here.'),
    h('div', { class: 'panel inline' }, field('Their mobile number', pn), button('Show their data', { icon: 'eye', kind: 'quiet', onclick: () => priv('export') }), button('Erase their data', { icon: 'trash', kind: 'danger', onclick: () => priv('erase') })),
  ];
}

async function connect() {
  const base = location.origin;
  const example = `curl -X POST ${base}/api/v1/calls \\\n  -H "x-api-key: YOUR_API_KEY" -H "content-type: application/json" \\\n  -d '{"agent":"${me.agents.find((a) => a.category === 'service')?.key || 'appointment'}","to_number":"+9198XXXXXXXX","variables":{"customer_name":"Meena"}}'`;
  const code = h('pre', { class: 'code', text: example }), notices = noticeForm(me.client, { reader: 'you', save: async (body) => { me.client = (await api('PATCH', '/api/v1/me/alerts', body)).client; } });
  if (EXAMPLE) notices.addEventListener('submit', (e) => { e.preventDefault(); e.stopImmediatePropagation(); inExample('keeps your choice of alerts.'); }, true);
  const fold = (title, ...kids) => h('details', { class: 'panel tfold' }, h('summary', { text: title }), kids);
  return [
    head('Connect your software', 'What you are told about, and how your billing, booking or customer software can place calls and receive the results.'),
    section('Alerts and summary'), notices,
    section('For the person who looks after your software', 'If you have nobody for that, you do not need this part.'),
    h('div', { class: 'tfolds' },
      fold('Place a call', code, h('div', {}, button('Copy', { icon: 'copy', kind: 'quiet', onclick: () => copy(example, code) })),
        h('p', { class: 'muted', text: 'A call the rules do not allow is refused with a reason code, such as OUTSIDE_WINDOW, SUPPRESSED or NO_CONSENT. Nothing is dialled.' }),
        h('p', { class: 'muted', text: 'A call that leaves out a blank the script needs is refused with MISSING_VARIABLES and the names of the blanks. For a sales call, also send "consent_ref" with your own record of the person\'s permission, unless their consent is already recorded.' })),
      fold('Kinds of call on your plan', table([
        { label: 'What it does', main: true, cell: (a) => a.label }, { label: 'Use this name', cell: (a) => h('code', { text: a.key }) }, { label: 'Blanks to send in "variables"', cell: blanksOf }, { label: 'Needs consent', cell: (a) => (a.category === 'promotional' ? 'Yes' : 'No') },
      ], me.agents.filter((a) => a.category !== 'inbound'))),
      fold('Receive results', h('p', { style: 'overflow-wrap:anywhere', text: me.client.webhookUrl ? `After every call we send a signed message to ${me.client.webhookUrl}.` : 'Ask us to add your https address and we will send a signed message after every call.' }),
        h('p', { class: 'muted', text: 'Each message carries the header X-TCC-Signature: sha256=HMAC(your signing secret, body). Check it before trusting the message.' }))),
  ];
}

function start(data) {
  me = data; signedIn = true;
  app = shell({ name: me.client.name, note: EXAMPLE ? 'Example portal' : 'AI phone receptionist', storage: STORE, find, nav: [
    { id: 'overview', label: 'Overview', short: 'Today', icon: 'home', tab: true, group: 'Every day', view: overview }, { id: 'calls', label: 'Calls', icon: 'phone', tab: true, group: 'Every day', view: calls },
    { id: 'diary', label: 'Diary', icon: 'calendar', tab: true, group: 'Every day', view: () => diaryScreen({ call: api }) }, { id: 'leads', label: 'Leads', icon: 'people', tab: true, group: 'Every day', view: leads },
    { id: 'report', label: 'Report', icon: 'chart', group: 'Growing', view: () => reportScreen({ call: api, open: { diary: () => app.go('diary'), hours: () => app.go('facts'), messages: () => app.go('overview') } }) }, { id: 'campaigns', label: 'Campaigns', icon: 'megaphone', group: 'Growing', view: campaigns },
    { id: 'campaign', label: 'Campaign', hidden: true, under: 'campaigns', view: campaignPage },
    { id: 'facts', label: 'What it knows', icon: 'book', group: 'Your assistant', view: facts }, { id: 'practice', label: 'Practice call', icon: 'headset', group: 'Your assistant', view: () => practiceScreen({ call: api, name: me.client.name }) },
    { id: 'dnc', label: 'Do not call', icon: 'block', group: 'Account', view: doNotCall }, { id: 'invoices', label: 'Invoices', icon: 'receipt', group: 'Account', view: invoices }, { id: 'connect', label: 'Connect your software', icon: 'plug', group: 'Account', view: connect },
  ] });
  if (EXAMPLE) document.body.prepend(h('div', { class: 'isexample', role: 'note' }, h('p', {}, h('strong', { text: 'This is an example' }), ' with made-up data. Nothing is saved.'), h('a', { href: '/#ask', text: 'Request a demo' })));
  if ((location.hash || '#overview') !== '#overview') count(); // the overview reads the whole list itself
  document.addEventListener('visibilitychange', () => { if (document.hidden) return; if (onTable?.isConnected && !document.querySelector('dialog[open]')) onTable.again(); else count(); });
}
const check = async (key) => { const was = keyOf(STORE); keepKey(STORE, key); try { return await api('GET', '/api/v1/me'); } catch (e) { if (key !== was || e.status === 401 || e.status === 403) dropKey(STORE); throw e; } };
const ask = (note) => gate({ title: 'Client portal', lead: 'See every call your AI assistant has handled.', label: 'Your sign-in key', hint: 'It starts with tcck_ and was given to you when your account was set up.', read: clientKey, not: 'That is not a key. It starts with tcck_.', storage: STORE, check, onIn: start, note, stay: true, points: ['Who called, what they need, and who is waiting for a call back', 'The appointments your assistant booked', 'A report of every month, ready to print'] });
// A key kept from earlier in this tab is tried first. If it no longer works, the gate says so instead of just appearing.
if (EXAMPLE) api('GET', '/api/v1/me').then(start).catch((e) => document.body.replaceChildren(h('main', { class: 'main' }, h('div', { class: 'notice bad', text: `The example portal could not be opened. ${e.message}` }))));
else if (keyOf(STORE)) check(keyOf(STORE)).then(start).catch((e) => ask(e.status === 401 || e.status === 403 ? KEY_GONE : e.message)); else ask();

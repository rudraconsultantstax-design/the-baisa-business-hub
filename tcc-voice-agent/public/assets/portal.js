// Client portal: what a business sees about its own assistant. Tenant-scoped by its API key.
import { h, client, gate, shell, head, kpis, table, tag, callTag, meter, columns, ranked, dialog, confirmDo, toast, fail, flag, field, input, select, transcript, inr, num, dur, when, day, words, monthName, hour,
  placeCallDialog, signedOut, KEY_GONE, phone, PHONE_HELP, webLink, listen, parseFaqs, faqProblem, campaignTiming, campaignTag, pausedWhy, campaignNeeds, campaignProblem, campaignCreated, contactTag, contactResult, blanksOf, UNCONFIRMED,
  copy, followTag, followNotice, wantsRingBack, blockedWhy, LIST_HELP, LIST_FILES, atTime, bookedLine } from '/assets/ui.js';
import { moreFacts, leftOutNotice, sampleNotice } from '/assets/facts.js';
import { practiceScreen } from '/assets/practice.js';
import { diaryScreen } from '/assets/diary.js';
import { reportScreen } from '/assets/report.js';
import { noticeForm, eventName } from '/assets/deliveries.js';
import { longList } from '/assets/lists.js';
import { whoCell, numberLine, markHandled, followedUp, followLine, callFilter, callCols, leadsPage } from '/assets/people.js';
import { todayKpis, versus } from '/assets/figures.js';

const STORE = 'tcc_client_key';
// Once signed in, a key the service stops accepting (replaced, account closed) sends every page and every button back to the sign-in gate.
let signedIn = false;
const api = client(() => sessionStorage.getItem(STORE), { onUnauthorized: () => signedIn && signedOut(STORE) });
let me = null, app = null;
const aLabel = (k) => me.agents.find((a) => a.key === k)?.label || words(k);
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
const SIDES = { us: 'by our team', client: 'in this portal' }; // who marked a follow-up, as the business sees it
const logFile = (body) => api('POST', '/api/v1/downloads', body);
// On a free trial the minutes on the bill are the whole trial's, used so far, not this month's.
const trialUse = (inv) => (inv.usagePeriod ? inv.usagePeriod === 'trial' : !!inv.trial);

async function overview() {
  // Marking one as handled changes today's figures as well. Both are read again where they stand, so that somebody
  // who is working through the list keeps their place in it.
  const top = h('div'), again = () => { waiting.refresh(); api('GET', '/api/v1/stats').then((n) => top.replaceChildren(...todayKpis(n.today)), fail); };
  const [s, waiting] = await Promise.all([api('GET', '/api/v1/stats'), longList({
    load: async (q) => { const r = await api('GET', `/api/v1/followups?${q}`); return { rows: r.followups, total: r.total }; }, first: 5, noun: ['call to follow up', 'calls to follow up'],
    file: { what: 'followups', name: 'follow-ups', cols: callCols(aLabel), log: logFile }, onRow: (c) => openCall(c, again),
    empty: 'Nothing to follow up. When a caller asks for a person, is unhappy, is ready to buy, may have asked not to be called, or asks about their personal data, the call is listed here until you mark it handled.',
    // What to do comes from the kind of follow-up; the reasons are the service's own words (there can be several).
    cols: [{ label: 'Who', main: true, cell: whoCell }, { label: 'What to do', cell: followTag }, { label: 'Why', cell: (c) => c.followUpReason || 'Callback needed' },
      { label: 'What they said', wide: true, cell: (c) => c.summary || '' }, { label: 'Call ended', time: true, cell: (c) => when(c.endedAt || c.at) }],
  })]);
  const inv = s.invoice, b = s.before;
  top.append(...todayKpis(s.today));
  return [
    head(`Namaste, ${me.client.contact || me.client.name}`, 'What your assistant did for you, and who is waiting to hear from you.'),
    me.client.status === 'paused' ? h('div', { class: 'notice bad' }, h('strong', { text: 'Outgoing calls are paused on your account. ' }), 'Contact us to resume.') : null,
    me.client.status === 'trial' ? h('div', { class: 'notice ok' }, h('strong', { text: 'You are on a free trial. ' }), `It includes ${num(inv.includedMinutes)} minutes of calls in all, for the whole trial.`) : null,
    top,
    h('h2', { class: 'sub', text: 'Calls to follow up' }), waiting.node,
    h('h2', { class: 'sub', text: `${monthName(s.month)} so far` }),
    kpis([
      { label: 'Calls answered', value: num(s.completed), note: versus(s.completed, b, 'answered') },
      { label: 'Did not connect', value: num(s.failed), note: s.unconfirmed ? `and ${num(s.unconfirmed)} not confirmed` : '' },
      { label: 'Hot leads', value: num(s.hotLeads), note: versus(s.hotLeads, b, 'hotLeads') || `${num(s.leads)} leads in all` },
      { label: 'Our calls that were picked up', value: s.connectRate == null ? 'No outgoing calls yet' : `${s.connectRate}%`, quiet: s.connectRate == null },
      { label: 'Average length of a call', value: s.completed ? dur(s.avgSeconds) : 'No calls yet', quiet: !s.completed, note: s.completed ? 'minutes : seconds' : '' },
      { label: 'Rating from callers', value: s.csat == null ? 'No ratings yet' : `${s.csat} of 5`, quiet: s.csat == null },
    ]),
    h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: trialUse(inv) ? 'Trial minutes used so far' : 'Minutes used this month' }),
        inv.billable === false ? h('p', {}, h('strong', { text: `${num(s.minutes, 1)} minutes` }), ` on ${num(s.completed)} ${s.completed === 1 ? 'call' : 'calls'}. ${inv.notBillable || 'Nothing is billed for this month.'}`) : meter({ value: inv.minutes, limit: inv.includedMinutes, trial: trialUse(inv) }),
        h('p', { class: 'muted', style: 'margin-top:12px', text: inv.billable === false ? `${inv.tier} plan.` : inv.trial ? `${inv.tier} plan, on a free trial.` : `${inv.tier} plan. Extra minutes cost ${inr(inv.overageRate)} each.` })),
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'How calls ended' }), ranked(s.outcomes, { empty: 'No finished calls this month.' }))),
    h('h2', { class: 'sub', text: 'Calls per day' }),
    h('div', { class: 'panel' }, columns(s.byDay, { month: s.month })),
  ];
}

// A call listed as "not confirmed" becomes the real call, under that call's own id, when its report arrives (and a
// call can be erased on request). The list on screen is then out of date: it is drawn again, not answered with "not found".
const CALL_MOVED = 'This call has changed since the list was drawn. The list is up to date again: open the call from there.';
async function openCall(c, after) {
  try {
    const { call } = await api('GET', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}`);
    // Only someone who is waiting for a ring is "called back"; a call to listen to, or a data request, is "handled".
    const called = h('button', { class: 'btn small', type: 'button', text: `Mark as ${wantsRingBack(call) ? 'called back' : 'handled'}`, onclick: () => markHandled(call, (body) => api('POST', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}/followup`, body), () => { d.close(); after?.(); }) });
    // A call that never connected has no caller on record, only the number that was dialled. That number can still be blocked.
    const number = call.customer || call.to, rec = listen(call, api);
    const d = dialog(`${aLabel(call.agentKey)}, ${when(call.endedAt || call.at)}`, [
      followNotice(call, call.followUpKind === 'data_request' ? 'To see or erase what is held about this number, open "Do not call" and use "A customer\'s data request".' : ''), followedUp(call, SIDES),
      call.status === 'unknown' ? h('div', { class: 'notice' }, h('strong', { text: 'Not confirmed. ' }), UNCONFIRMED) : null,
      h('dl', { class: 'kv' }, h('dt', { text: 'Number' }), h('dd', {}, numberLine(call)), h('dt', { text: 'Name given' }), h('dd', { text: call.name || 'none' }),
        h('dt', { text: 'Result' }), h('dd', {}, callTag(call)), bookedLine(call), h('dt', { text: 'Length' }), h('dd', { text: dur(call.seconds) }), h('dt', { text: 'Summary' }), h('dd', { text: call.summary || 'none' })),
      rec ? h('p', {}, rec) : null,
      h('h2', { class: 'sub', style: 'margin:0', text: 'Transcript' }), transcript(call.transcript),
    ], [phone(number) && !call.doNotCall ? h('button', { class: 'btn small danger', type: 'button', text: 'Never call this number again', onclick: () => block(number, () => { d.close(); after?.(); }) }) : null, call.followUp === 'open' ? called : null].filter(Boolean));
  } catch (e) { if (e.status === 404 && after) { toast(CALL_MOVED, true); after(); } else fail(e); }
}
async function calls() {
  const outgoing = me.agents.filter((a) => a.category !== 'inbound');
  let list; const again = () => list.refresh();
  const place = h('button', { class: 'btn small', type: 'button', text: 'Place a call', onclick: () => placeCallDialog({ agents: outgoing, send: (body) => api('POST', '/api/v1/calls', body), onPlaced: again }) });
  list = await longList({
    load: async (q) => { const r = await api('GET', `/api/v1/calls?${q}`); return { rows: r.calls, total: r.total }; }, noun: ['call', 'calls'], filters: [callFilter()],
    file: { what: 'calls', cols: callCols(aLabel), log: logFile }, onRow: (c) => openCall(c, again), empty: 'No calls yet. They appear here as soon as your assistant answers or places one.',
    cols: [{ label: 'Who', main: true, cell: whoCell }, { label: 'Kind of call', cell: (c) => aLabel(c.agentKey) }, { label: 'Direction', cell: (c) => (c.direction === 'inbound' ? 'Incoming' : 'Outgoing') },
      { label: 'Result', cell: (c) => [callTag(c), followLine(c)] }, { label: 'Length', r: true, cell: (c) => (c.seconds ? dur(c.seconds) : '') }, { label: 'When', time: true, cell: (c) => when(c.endedAt || c.at) }],
  });
  return [head('Calls', 'Every call your assistant answered or placed, newest first. Open one to read what was said.', outgoing.length ? place : null), list.node];
}

const leads = () => leadsPage({ api, aLabel, sides: SIDES, openCall });

function newCampaign() {
  const out = me.agents.filter((a) => a.category !== 'inbound');
  const agent = select(out.map((a) => [a.key, a.label]), out[0]?.key); const need = h('span', { class: 'hint' });
  const name = input({ required: true, placeholder: 'Appointment reminders, this week' }); const csv = h('textarea', { required: true, placeholder: 'phone,customer_name\n9829012345,Meena', style: 'min-height:150px;font-family:ui-monospace,monospace;font-size:13.5px' });
  const file = input({ type: 'file', accept: LIST_FILES }); const rate = input({ type: 'number', min: 1, max: 60, value: 10 }); const timing = campaignTiming();
  file.addEventListener('change', async () => { if (file.files[0]) csv.value = await file.files[0].text(); });
  const chosen = () => out.find((x) => x.key === agent.value);
  const showNeed = () => { need.textContent = campaignNeeds(chosen(), 'This is a sales call: add a consent_ref column with your record of each person\'s permission.'); };
  agent.addEventListener('change', showNeed); showNeed();
  const save = h('button', { class: 'btn small', type: 'submit', text: 'Create campaign' });
  const form = h('form', { class: 'form' }, field('Kind of call', agent), need, field('Campaign name', name), field('Contact list', csv, LIST_HELP), field('Or choose a file', file),
    field('Calls per minute', rate, 'Between 1 and 60.'), timing.fields, h('div', {}, save));
  const d = dialog('New campaign', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = timing.read(); if (!t) return;
    save.disabled = true;
    try { const r = await api('POST', '/api/v1/campaigns', { name: name.value.trim(), agent: agent.value, csv: csv.value, rate_per_min: Number(rate.value), ...t }); d.close(); app.go('campaigns'); campaignCreated(r.campaign); }
    catch (ex) { if (!campaignProblem(ex, chosen(), csv)) fail(ex); save.disabled = false; }
  });
}
async function openCampaign(c) {
  try {
    const r = await api('GET', `/api/v1/campaigns/${c.id}?limit=500`); const k = r.campaign, s = k.stats;
    const act = (action, label, danger) => h('button', { class: 'btn small' + (danger ? ' danger' : ''), type: 'button', text: label, onclick: async () => { try { await api('POST', `/api/v1/campaigns/${k.id}/${action}`, {}); d.close(); toast(`Campaign ${action === 'start' ? 'started' : action === 'pause' ? 'paused' : 'cancelled'}`); app.go('campaigns'); } catch (e) { fail(e); } } });
    const d = dialog(k.name, [
      pausedWhy(k) ? h('div', { class: 'notice bad' }, h('strong', { text: 'This campaign was paused automatically. ' }), `${pausedWhy(k)} Nobody on the list was marked as tried. Once this is put right, start the campaign again. If it is not something you can change yourself, contact us.`) : null,
      kpis([{ label: 'Status', value: campaignTag(k) }, { label: 'Contacts', value: num(s.total) }, { label: 'Reached', value: num(s.done || 0), note: `${s.connectRate}%` }, { label: 'Still to call', value: num(s.pending) }, { label: 'Blocked by rules', value: num(s.blocked || 0) },
        k.maxAttempts ? { label: 'Tries per number', value: num(k.maxAttempts) } : null]),
      h('h2', { class: 'sub', style: 'margin:0', text: 'Results' }), ranked(s.outcomes, { empty: 'No calls finished yet.' }),
      h('h2', { class: 'sub', style: 'margin:0', text: 'Contacts' }),
      table([{ label: 'Who', main: true, cell: (x) => whoCell({ ...x, name: x.vars?.customer_name }) }, { label: 'Status', cell: contactTag }, { label: 'Tries', r: true, cell: (x) => num(x.attempts) }, { label: 'Result', cell: contactResult }], r.contacts, { total: s.total }),
    ], [k.status === 'draft' || k.status === 'paused' ? act('start', 'Start calling') : null, k.status === 'running' ? act('pause', 'Pause') : null, ['draft', 'running', 'paused'].includes(k.status) ? act('cancel', 'Cancel campaign', true) : null].filter(Boolean));
  } catch (e) { fail(e); }
}
async function campaigns() {
  const r = await api('GET', '/api/v1/campaigns');
  // Calling hours are named unless they cover the whole day.
  const w = me.window, hours = w && w.end - w.start < 24 ? ` between ${hour(w.start)} and ${hour(w.end)}` : '';
  return [
    head('Campaigns', `Upload a list and your assistant calls it${hours}, at the pace you set.`, h('button', { class: 'btn small', type: 'button', text: 'New campaign', onclick: newCampaign })),
    h('div', { class: 'panel' }, table([
      { label: 'Campaign', main: true, cell: (c) => [h('strong', { text: c.name }), pausedWhy(c) ? h('div', { class: 'muted', text: `Paused automatically: ${pausedWhy(c)}` }) : null] }, { label: 'Kind of call', cell: (c) => aLabel(c.agentKey) }, { label: 'Status', cell: campaignTag },
      { label: 'Contacts', r: true, cell: (c) => num(c.total) }, { label: 'Created', time: true, cell: (c) => when(c.createdAt) },
    ], r.campaigns, { onRow: openCampaign, empty: 'No campaigns yet. Create one to send reminders or follow-ups to a list.' })),
  ];
}

async function invoices() {
  const r = await api('GET', '/api/v1/invoices'); const c = r.current, onTrial = trialUse(c);
  return [
    head('Invoices', 'One GST invoice a month, issued on the 1st for the month before.'),
    h('h2', { class: 'sub', style: 'margin-top:0', text: `${monthName(c.month)}, so far` }),
    // A month in which nothing is billed has no estimate to show, only the reason.
    c.billable === false ? h('div', { class: 'panel' }, h('p', { text: c.notBillable || `Nothing is billed for ${monthName(c.month)}.` })) : h('div', { class: 'panel' }, h('dl', { class: 'kv' },
      h('dt', { text: 'Plan' }), h('dd', { text: `${c.tier}${c.trial ? ' (free trial)' : ''}, ${inr(c.lineItems.base)}` }),
      h('dt', { text: onTrial ? 'Trial minutes' : 'Minutes' }), h('dd', { text: onTrial ? `${num(c.minutes, 1)} used so far of ${num(c.includedMinutes)} in the whole trial` : `${num(c.minutes, 1)} used of ${num(c.includedMinutes)} included` }),
      h('dt', { text: 'Extra minutes' }), h('dd', { text: c.overageMinutes ? `${num(c.overageMinutes, 1)} at ${inr(c.overageRate)} = ${inr(c.lineItems.overage)}` : 'none' }),
      c.lineItems.setup ? h('dt', { text: 'One-time setup' }) : null, c.lineItems.setup ? h('dd', { text: inr(c.lineItems.setup) }) : null,
      h('dt', { text: `GST (${c.taxType})` }), h('dd', { text: inr(c.gst) }), h('dt', { text: 'Estimated total' }), h('dd', {}, h('strong', { text: inr(c.total) })))),
    h('h2', { class: 'sub', text: 'Issued invoices' }),
    h('div', { class: 'panel' }, table([
      { label: 'Invoice', main: true, cell: (i) => h('strong', { text: i.number }) }, { label: 'For', cell: (i) => monthName(i.month) }, { label: 'Issued', cell: (i) => day(i.issuedAt) }, { label: 'Due', cell: (i) => day(i.dueAt) },
      { label: 'Total', r: true, cell: (i) => inr(i.total) }, { label: 'Status', cell: (i) => tag(i.status) },
      { label: '', cell: (i) => h('div', { class: 'row-actions' }, webLink(i.url, 'Open invoice', 'btn small quiet'), i.status !== 'paid' ? webLink(i.paymentLink, 'Pay now', 'btn small') : null) },
    ], r.invoices, { empty: c.billable === false ? 'No invoices have been issued.' : 'No invoices issued yet. Your first one arrives on the 1st of next month.' })),
  ];
}

async function facts() {
  const p = me.client.profile || {};
  const f = { name: input({ value: p.businessName || '' }), persona: input({ value: p.persona || '' }), language: select(['hinglish', 'hindi', 'english'], p.language || 'hinglish'), hours: input({ value: p.hours || '' }), city: input({ value: p.city || '' }), address: input({ value: p.address || '' }),
    website: input({ value: p.website || '' }), esc: input({ value: p.escalationPhone || '', type: 'tel' }), services: h('textarea', { value: (p.services || []).join('\n') }), faqs: h('textarea', { value: (p.faqs || []).map((x) => `${x.q} | ${x.a}`).join('\n'), style: 'min-height:140px' }), policy: h('textarea', { value: p.policy || '' }) };
  const more = moreFacts(p, { sharedVoice: me.sharedVoice }), over = h('div', {}, leftOutNotice(me.client), sampleNotice(me.client));
  const save = h('button', { class: 'btn', type: 'submit', text: 'Save changes' });
  // What happened to the save is said by the service (saved and sent to the assistants, still being sent, saved
  // but not sent, nothing to change). It is several sentences at times, so it stays under the button until the next save.
  const said = h('div', { role: 'status', 'aria-live': 'polite' });
  // The button is at the foot of a long form, so the note under it is brought into view.
  const say = (text, bad) => { said.replaceChildren(text ? h('div', { class: `notice ${bad ? 'bad' : 'ok'}`, style: 'margin:0', text }) : ''); if (text) said.scrollIntoView({ block: 'nearest' }); };
  const form = h('form', { class: 'form panel' },
    h('div', { class: 'two' }, field('Business name, as the assistant says it', f.name), field('Assistant\'s name', f.persona)),
    h('div', { class: 'three' }, field('Language', f.language), field('Opening hours', f.hours), field('City', f.city)),
    more.voice,
    h('div', { class: 'two' }, field('Address', f.address), field('Website', f.website)),
    field('Number to give when a caller wants a person', f.esc), more.handover,
    field('Services, one per line', f.services), more.lists,
    field('Common questions, one per line', f.faqs, 'Write each as: question | answer. The assistant answers only from what is written here.'),
    field('Policies the assistant may state', f.policy, 'Refunds, cancellations, how to pay.'),
    h('div', {}, save), said);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    // A line without "|" is not saved as half a question and not thrown away either: the form stops and points at it.
    const q = parseFaqs(f.faqs.value);
    if (q.bad) { flag(f.faqs, faqProblem(q.bad)); return; }
    const rest = more.read(); if (!rest) return;
    save.disabled = true; say('');
    try {
      const r = await api('PATCH', '/api/v1/me/profile', { businessName: f.name.value.trim(), persona: f.persona.value.trim(), language: f.language.value, hours: f.hours.value.trim(), city: f.city.value.trim(), address: f.address.value.trim(), website: f.website.value.trim(), escalationPhone: f.esc.value.trim(), services: lines(f.services.value), policy: f.policy.value.trim(), faqs: q.faqs, ...rest });
      me.client = r.client; over.replaceChildren(...[leftOutNotice(r.client), sampleNotice(r.client)].filter(Boolean));
      // An older service sends no note: then all that is known is that the details were saved.
      say(r.note || 'Saved.', r.assistants === 'failed' || r.assistants === 'held');
    } catch (ex) { if (ex.status === 400) say(ex.message, true); else fail(ex); } // what has to be put right stays too
    save.disabled = false;
  });
  return [head('What your assistant knows', 'Keep this current. The assistant will not make up an answer; if it is not here, it offers a callback.'), over, form];
}

// A block is reported only when the service answers with the number it has blocked. Anything else is a failure.
async function blockNumber(number) {
  const r = await api('POST', '/api/v1/optout', { number, reason: 'manual' });
  if (!r?.suppressed?.number) throw new Error('That number could not be blocked. Check it and try again.');
  return r.suppressed.number;
}
function block(raw, after) {
  const number = phone(raw);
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
  followUpBy: 'Follow-up marked by', processedAt: 'Result received', attempt: 'Attempt number', outcome: 'Result', dryRun: 'Simulated, nothing was dialled', consentRef: 'Consent reference', vars: 'Details the assistant was given', from: 'Called from', to: 'Number dialled', customer: 'Number of the person', number: 'Number', phone: 'Number',
  nextAt: 'Next try after', lastCode: 'Last reason', revokedReason: 'Why it was withdrawn', expiresAt: 'Ends on', ip: 'Internet address it came from', plan: 'Plan asked about', vertical: 'Type of business', agentKey: 'Kind of call', direction: 'Direction' };
// Where a call or a lead came from, and other values kept as a short code, in words.
const ORIGIN = { api: 'Your own software or this portal', campaign: 'A campaign', inbound: 'An incoming call', engine: 'The voice service', website: 'The website form' };
const said = (k, v) => (typeof v !== 'string' ? v : k === 'source' ? ORIGIN[v] || (v.startsWith('voice:') ? `A call (${aLabel(v.slice(6))})` : words(v)) : /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(v) ? words(v) : v);
// `known` rows are [label, value, [fields used]]. A number that is simply the number asked about is not repeated on every record.
function sheet(rec, number, known) {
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
    sheet(c, number, [['Result', callTag(c).textContent, ['status', 'outcome']],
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
    ['a lead record', part('Lead record', list('leads'), (l) => sheet(l, number, [['Name', l.name, ['name']], ['Interest', words(l.temperature), ['temperature']], ['Calls counted', l.calls, ['calls']], ['Last call', stamp(l.at), ['at']], ['What they wanted', l.summary, ['summary']]]))],
    ['appointments', part('Appointments', list('bookings'), (b) => sheet(b, number, [['For', atTime(b), ['time', 'start', 'end', 'at']], ['Length in minutes', b.minutes, ['minutes']], ['Status', b.status === 'cancelled' ? 'Cancelled' : 'Booked', ['status']], ['Name', b.name, ['name']], ['What it is about', b.reason, ['reason']],
      ['How it was made', b.source === 'call' ? `By the assistant on a call (${aLabel(b.agentKey)})` : 'Entered by hand', ['source', 'agentKey', 'by']], ['Made on', stamp(b.createdAt), ['createdAt', 'bookedIn']], ['Cancelled on', stamp(b.cancelledAt), ['cancelledAt']],
      ['Also kept in', b.calUid ? 'Your Cal.com' : '', ['calUid']], ['Erased after the retention period', b.purged ? `The name and the reason were erased${b.purgedAt ? ` on ${stamp(b.purgedAt)}` : ''}.` : '', ['purgedAt']], ['', '', ['ref', 'callSid']]]))],
    ['consent', part('Consent on record', list('consent'), (c) => sheet(c, number, [['Agreed to', PURPOSE[c.purpose] || words(c.purpose), ['purpose']], ['Recorded on', stamp(c.at), ['at']], ['How it was given', HOW_GIVEN[c.source] || words(c.source), ['source']],
      ['Your reference', c.ref, ['ref']], ['Words they agreed to', c.text, ['text']], ['Withdrawn on', stamp(c.revokedAt), ['revokedAt']], ['Why it was withdrawn', c.revokedReason ? blockedWhy({ reason: c.revokedReason }) : '', ['revokedReason']]]))],
    ['a do-not-call entry', part('Do-not-call list', list('suppression'), (s) => sheet({ ...s, clientId: undefined }, number, [['Blocked on', stamp(s.at), ['at']], ['Why', blockedWhy(s), ['reason']], ['Until', s.until ? stamp(s.until) : 'No end date', ['until', 'expiresAt']],
      ['Covers', s.clientId === '*' ? 'Every business served by this service' : '', []]]))],
    ['a withdrawal of consent', part('Consent withdrawn', list('withdrawals'), (w) => sheet(w, number, [['Withdrawn on', stamp(w.at), ['at', 'revokedAt']], ['How', blockedWhy({ reason: w.source }), ['source', 'revokedReason']],
      ['What it means', 'Sales calls to this number need fresh consent, recorded after this date.', ['purpose', 'ref', 'ip', 'text']]]))],
    ['calling lists', part('On calling lists', list('campaignContacts'), (c) => sheet(c, number, [['Added on', stamp(c.at), ['at']], ['Status', words(c.status === 'cancelled' ? 'cancelled with the campaign' : c.status), ['status']], ['Times tried', c.attempts, ['attempts']],
      ['Result', contactResult(c), ['outcome', 'lastCode', 'nextAt']], ['Details the assistant was given', c.vars, ['vars']], ['Erased after the retention period', c.purged ? `The details were erased${c.purgedAt ? ` on ${stamp(c.purgedAt)}` : ''}.` : '', ['purgedAt']]]))],
    ['a count of recent calls', part('Calls counted towards the daily limit', list('dialSlots'), (s) => sheet(s, number, [['Counted on', stamp(s.at), ['at']], ['Call number that day', s.n, ['n']]]))],
    ['messages to your own system', part('Messages your own system has not taken yet', list('undeliveredEvents'), (e) => sheet(e.data, number, [['Kind', eventName(e.type), []], ['Written down on', stamp(e.at), []], ['Next try after', stamp(e.nextAt), []]]))],
    ['website enquiries', part('Website enquiries', list('siteLeads'), (l) => sheet(l, number, [['Received', stamp(l.at), ['at']], ['Name', l.name, ['name']], ['Business', l.business, ['business']], ['Message', l.message, ['message']]]))],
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
    cols: [{ label: 'Number', main: true, cell: (s) => h('strong', { text: s.number }) }, { label: 'Why', cell: blockedWhy }, { label: 'Blocked on', cell: (s) => day(s.at) }, { label: 'Until', cell: (s) => (s.until ? day(s.until) : 'No end date') }] });
  const n = input({ type: 'tel', placeholder: '98290 12345', required: true }); const add = h('button', { class: 'btn small', type: 'submit', text: 'Block number' });
  const form = h('form', { class: 'tools inline', novalidate: true }, field('Mobile number', n), add);
  // The number is read here the way the service reads it. A slip of the keyboard stops here and is never sent.
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const number = phone(n.value); if (!number) { flag(n, PHONE_HELP); return; }
    add.disabled = true;
    try { toast(`${await blockNumber(number)} is blocked.`); app.go('dnc'); } catch (ex) { fail(ex); add.disabled = false; }
  });
  const pn = input({ type: 'tel', placeholder: '98290 12345' });
  const priv = async (kind) => {
    const number = phone(pn.value); if (!number) { flag(pn, PHONE_HELP); return; }
    flag(pn, '');
    if (kind === 'export') {
      try { const x = await api('POST', '/api/v1/privacy/export', { number }); if (!x?.data || typeof x.data !== 'object') throw new Error('The data could not be read. Try again.'); heldDialog(number, x.data); } catch (ex) { fail(ex); }
      return;
    }
    confirmDo(`Erase everything about ${number}?`, 'Call records, transcripts, lead details, appointments and consent records for this number are deleted for good. If the number is on the do-not-call list it stays there, so it is never called again.', 'Erase data', async () => {
      const x = await api('POST', '/api/v1/privacy/erase', { number });
      if (!x?.erased) throw new Error('The service did not confirm the erasure, so treat it as not done. Check the number and try again.');
      // The mark that this person took consent back outlives the erasure, like the do-not-call entry: say so when there is one.
      // An appointment the assistant also put into the business's own Cal.com cannot be deleted from here (x.note).
      return `Erased ${num(x.erased.calls)} calls, ${num(x.erased.leads)} lead records and ${num(x.erased.bookings)} appointments for ${number}.${x.note ? ` ${x.note}` : ''}${x.withdrawalKept ? ' The note that this person withdrew consent is kept, so sales calls to them still need fresh consent.' : ''}`;
    }, true);
  };
  return [
    head('Do not call', 'Numbers your assistant will never dial. Anyone who clearly asks on a call not to be called is added here as soon as the call\'s result arrives, a moment after the call ends.', form),
    h('p', { class: 'muted', style: 'margin-bottom:16px', text: 'When it is not clear what the person meant (for example "not at this time of day"), nothing is blocked: the call goes on your follow-up list for you to check. To take a number off this list, contact us with the person\'s request.' }),
    blocked.node,
    h('h2', { class: 'sub', text: 'A customer\'s data request' }),
    h('div', { class: 'panel' }, h('p', { class: 'muted', style: 'margin-bottom:12px', text: 'If someone asks what you hold about them, or asks you to delete it, do it here.' }),
      h('div', { class: 'inline' }, field('Their mobile number', pn), h('button', { class: 'btn small quiet', type: 'button', text: 'Show their data', onclick: () => priv('export') }), h('button', { class: 'btn small danger', type: 'button', text: 'Erase their data', onclick: () => priv('erase') }))),
  ];
}

async function connect() {
  const base = location.origin;
  const example = `curl -X POST ${base}/api/v1/calls \\\n  -H "x-api-key: YOUR_API_KEY" -H "content-type: application/json" \\\n  -d '{"agent":"${me.agents.find((a) => a.category === 'service')?.key || 'appointment'}","to_number":"+9198XXXXXXXX","variables":{"customer_name":"Meena"}}'`;
  return [
    head('Connect your software', 'For the person who looks after your billing, booking or customer software: how it can place calls and receive the results. If you have nobody for that, you do not need this page.'),
    h('div', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Place a call' }), h('pre', { class: 'code', text: example }),
      h('p', { class: 'muted', style: 'margin-top:12px', text: 'A call the rules do not allow is refused with a reason code, such as OUTSIDE_WINDOW, SUPPRESSED or NO_CONSENT. Nothing is dialled.' }),
      h('p', { class: 'muted', style: 'margin-top:8px', text: 'A call that leaves out a blank the script needs is refused with MISSING_VARIABLES and the names of the blanks. For a sales call, also send "consent_ref" with your own record of the person\'s permission, unless their consent is already recorded.' })),
    h('div', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Kinds of call on your plan' }), table([
      { label: 'What it does', main: true, cell: (a) => a.label }, { label: 'Use this name', cell: (a) => h('code', { text: a.key }) }, { label: 'Blanks to send in "variables"', cell: blanksOf }, { label: 'Needs consent', cell: (a) => (a.category === 'promotional' ? 'Yes' : 'No') },
    ], me.agents.filter((a) => a.category !== 'inbound'))),
    h('div', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Receive results' }),
      h('p', { style: 'overflow-wrap:anywhere', text: me.client.webhookUrl ? `After every call we send a signed message to ${me.client.webhookUrl}.` : 'Ask us to add your https address and we will send a signed message after every call.' }),
      h('p', { class: 'muted', style: 'margin-top:8px', text: 'Each message carries the header X-TCC-Signature: sha256=HMAC(your signing secret, body). Check it before trusting the message.' })),
    h('h2', { class: 'sub', text: 'Alerts and summary' }),
    noticeForm(me.client, { reader: 'you', save: async (body) => { me.client = (await api('PATCH', '/api/v1/me/alerts', body)).client; } }),
  ];
}

function start(data) {
  me = data; signedIn = true;
  app = shell({ name: me.client.name, note: 'AI voice assistant', storage: STORE, nav: [
    { id: 'overview', label: 'Overview', view: overview }, { id: 'calls', label: 'Calls', view: calls },
    { id: 'diary', label: 'Diary', view: () => diaryScreen({ call: api }) }, { id: 'report', label: 'Report', view: () => reportScreen({ call: api, open: { diary: () => app.go('diary'), hours: () => app.go('facts') } }) }, { id: 'leads', label: 'Leads', view: leads }, { id: 'campaigns', label: 'Campaigns', view: campaigns },
    { id: 'facts', label: 'What it knows', view: facts }, { id: 'practice', label: 'Practice call', view: () => practiceScreen({ call: api }) }, { id: 'dnc', label: 'Do not call', view: doNotCall }, { id: 'invoices', label: 'Invoices', view: invoices }, { id: 'connect', label: 'Connect your software', view: connect },
  ] });
}
const check = async (key) => { sessionStorage.setItem(STORE, key); try { return await api('GET', '/api/v1/me'); } catch (e) { sessionStorage.removeItem(STORE); throw e; } };
const ask = (note) => gate({ title: 'Client portal', lead: 'See every call your AI assistant has handled.', label: 'Your API key', hint: 'It starts with tcck_ and was given to you when your account was set up.', storage: STORE, check, onIn: start, note });
// A key kept from earlier in this tab is tried first. If it no longer works, the gate says so instead of just appearing.
if (sessionStorage.getItem(STORE)) check(sessionStorage.getItem(STORE)).then(start).catch((e) => ask(e.status === 401 || e.status === 403 ? KEY_GONE : e.message)); else ask();

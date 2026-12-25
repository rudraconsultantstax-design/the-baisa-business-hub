// Reseller console: every client, every call, campaigns and month-end billing.
import { h, client, gate, shell, head, kpis, table, tag, callTag, meter, columns, ranked, dialog, confirmDo, toast, fail, flag, copy, field, input, select, transcript, inr, num, dur, when, day, words, monthName,
  placeCallDialog, signedOut, KEY_GONE, istMonth, webLink, listen, parseFaqs, faqProblem, campaignTiming, campaignTag, pausedWhy, campaignNeeds, campaignProblem, campaignCreated, contactTag, contactResult, blanksOf, UNCONFIRMED,
  phone, PHONE_HELP, followTag, followNotice, wantsRingBack, blockedWhy, LIST_HELP, LIST_FILES, atTime, bookedLine } from '/assets/ui.js';
import { moreFacts, leftOutNotice, sampleNotice } from '/assets/facts.js';
import { setupPage, setupLine } from '/assets/setup.js';
import { practiceScreen } from '/assets/practice.js';
import { diaryScreen, closedTime } from '/assets/diary.js';
import { reportScreen } from '/assets/report.js';
import { deliveriesPanel, newSecretButton } from '/assets/deliveries.js';
import { longList } from '/assets/lists.js';
import { reach, whoCell, numberLine, markHandled, followedUp, followLine, callFilter, callCols, leadsPage } from '/assets/people.js';
import { todayKpis, versus, alertsPanel } from '/assets/figures.js';

const STORE = 'tcc_admin_key';
// Once signed in, a key the server stops accepting sends every page and every button back to the sign-in gate.
let signedIn = false;
const api = client(() => sessionStorage.getItem(STORE), { onUnauthorized: () => signedIn && signedOut(STORE) });
const as = (id) => ({ 'x-client-id': id });
const SIDES = { us: 'in this console', client: 'by the client, in their portal' }; // who marked a follow-up, as the reseller sees it
const logFile = (body) => api('POST', '/api/admin/downloads', body);
let cat = null, month = null, app = null;
const vLabel = (k) => cat.verticals.find((v) => v.key === k)?.label || words(k);
const aLabel = (k) => cat.agents.find((a) => a.key === k)?.label || words(k);
const tierName = (k) => cat.tiers.find((t) => t.key === k)?.name || words(k);
const monthPick = (onChange) => { const i = input({ type: 'month', value: month, 'aria-label': 'Month' }); i.addEventListener('change', () => { if (i.value) { month = i.value; onChange(); } }); return field('Month', i); };
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
const NOT_LIVE = 'This assistant is not set up on the voice engine yet. Open the client, press "Set up assistants", then try again.';
// A change to a client's business details that did not reach the voice engine leaves the account marked
// (assistantsNeedUpdate) until an update goes through. Shown wherever the client is listed.
const BEHIND = 'Assistants need updating';
const behindTag = (c) => (c.assistantsNeedUpdate ? h('div', { style: 'margin-top:4px' }, tag('warn', BEHIND)) : null);
// A GSTIN saved for a client that cannot be right (the server says which fault, in gstinWarning) holds back that
// client's invoices until it is corrected or cleared. Marked wherever the client is listed; the sentence itself
// is on the client's page and with the month's drafts.
const gstinTag = (c) => (c.gstinWarning ? h('div', { style: 'margin-top:4px' }, tag('warn', 'GSTIN needs correcting')) : null);

// GST state codes: the first two digits of every GSTIN, and the place of supply on an invoice.
const STATES = [['01', 'Jammu and Kashmir'], ['02', 'Himachal Pradesh'], ['03', 'Punjab'], ['04', 'Chandigarh'], ['05', 'Uttarakhand'], ['06', 'Haryana'], ['07', 'Delhi'], ['08', 'Rajasthan'], ['09', 'Uttar Pradesh'], ['10', 'Bihar'],
  ['11', 'Sikkim'], ['12', 'Arunachal Pradesh'], ['13', 'Nagaland'], ['14', 'Manipur'], ['15', 'Mizoram'], ['16', 'Tripura'], ['17', 'Meghalaya'], ['18', 'Assam'], ['19', 'West Bengal'], ['20', 'Jharkhand'], ['21', 'Odisha'],
  ['22', 'Chhattisgarh'], ['23', 'Madhya Pradesh'], ['24', 'Gujarat'], ['26', 'Dadra and Nagar Haveli and Daman and Diu'], ['27', 'Maharashtra'], ['29', 'Karnataka'], ['30', 'Goa'], ['31', 'Lakshadweep'], ['32', 'Kerala'],
  ['33', 'Tamil Nadu'], ['34', 'Puducherry'], ['35', 'Andaman and Nicobar Islands'], ['36', 'Telangana'], ['37', 'Andhra Pradesh'], ['38', 'Ladakh'], ['97', 'Other territory']];
const stateName = (code) => STATES.find(([c]) => c === code)?.[1] || `State code ${code}`;
const gstState = (g) => (/^\d{2}/.exec(String(g || '').trim()) || [''])[0];
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;
// The state decides the tax on an invoice: CGST and SGST inside your own state, IGST outside it. A GSTIN carries
// its state, so with a GSTIN the state follows it. Without one, the state is chosen here.
function statePicker(gstin, current) {
  const sel = select([['', 'Not set'], ...[...STATES].sort((a, b) => a[1].localeCompare(b[1])).map(([c, n]) => [c, `${n} (${c})`])], '');
  const hint = h('span');
  const set = (code) => { if (code && ![...sel.options].some((o) => o.value === code)) sel.append(h('option', { value: code, text: stateName(code) })); sel.value = code || ''; };
  const sync = () => {
    const code = gstState(gstin.value);
    if (code) set(code);
    sel.disabled = !!code;
    hint.textContent = code ? 'Taken from the GSTIN.' : 'No GSTIN, so this decides the GST on invoices: CGST and SGST in your own state, IGST in any other. Left as "Not set", your own state is assumed.';
  };
  set(current); gstin.addEventListener('input', sync); sync();
  return { field: field('State, for GST', sel, hint), value: () => gstState(gstin.value) || sel.value };
}
// Checks a GSTIN before it is sent; '' is fine (not registered).
const gstinOk = (el) => { const g = el.value.trim().toUpperCase(); el.value = g; return !g || GSTIN.test(g) || !flag(el, 'That is not a valid GSTIN. It has 15 characters, like 08ABCDE1234F1Z5. Leave it blank if the client is not registered for GST.'); };
// The server's reasons name its own fields. Say the same thing in the form's words, under the field it is about.
function clientProblem(ex, f) {
  const m = String(ex?.message || '');
  if (/gstin/i.test(m)) return flag(f.gstin, 'That GSTIN was not accepted. Check all 15 characters, or leave it blank if the client is not registered for GST.');
  if (/webhookUrl/i.test(m)) return flag(f.webhookUrl, 'This must be a public address that starts with https://. Leave it blank to stop sending call results.');
  if (/already exists/i.test(m)) return flag(f.name, 'A client with this name already exists. Add something to tell the two apart.');
  // "phone (the contact number): "98" is not a phone number we can use. Enter a ...": the sentence goes under the Phone box.
  const tel = /^phone \([^)]*\): ([\s\S]+)$/.exec(m);
  if (tel) return flag(f.phone, tel[1]);
  return false;
}

// ---------------------------------------------------------------- overview
async function overview() {
  const o = await api('GET', `/api/admin/overview?month=${month}`);
  const t = o.totals, b = t.before, names = Object.fromEntries(o.clients.map((c) => [c.id, c.name])), current = o.month === istMonth();
  // Marking one as handled changes today's figures as well. Both are read again where they stand, so that somebody
  // who is working through the list keeps their place in it.
  const top = h('div', {}, todayKpis(t.today)), again = () => { waiting.refresh(); api('GET', `/api/admin/overview?month=${month}`).then((n) => top.replaceChildren(...todayKpis(n.totals.today)), fail); };
  const waiting = await longList({
    load: async (q) => { const r = await api('GET', `/api/admin/calls?followUp=open&${q}`); return { rows: r.calls, total: r.total }; }, first: 5, noun: ['call to follow up', 'calls to follow up'],
    file: { what: 'followups', name: 'follow-ups', cols: callCols(aLabel, [['Client', (c) => names[c.clientId] || c.clientId]]), log: logFile }, onRow: (c) => openCall({ ...c, clientName: names[c.clientId] }, again),
    empty: 'Nothing to follow up. Callers who ask for a person, hot leads, unhappy customers, people who may have asked not to be called and requests about personal data are listed here until someone marks them handled.',
    // What to do comes from the kind of follow-up; the reasons are the service's own words (there can be several).
    cols: [{ label: 'Who', main: true, cell: whoCell }, { label: 'Client', cell: (c) => names[c.clientId] || c.clientId }, { label: 'What to do', cell: followTag }, { label: 'Why', cell: (c) => c.followUpReason || 'Callback needed' },
      { label: 'What they said', wide: true, cell: (c) => c.summary || '' }, { label: 'Call ended', time: true, cell: (c) => when(c.endedAt || c.at) }],
  });
  const dry = Object.entries(o.engines).filter(([, s]) => s !== 'live').map(([e]) => words(e));
  return [
    head('Overview', 'Your clients and your own account together.', monthPick(() => app.go('overview'))),
    setupLine(api, (id) => app.go(id)),
    // What the server says has to be put right before it can be relied on (no invoice can be issued yet, a
    // do-not-call expiry is switched on, invoice numbering is on hold). Its own sentences, whole.
    ...(Array.isArray(o.notices) ? o.notices : []).map((n) => h('div', { class: 'notice bad' }, h('strong', { text: 'Needs putting right. ' }), n)),
    dry.length === Object.keys(o.engines).length ? h('div', { class: 'notice' }, h('strong', { text: 'Calls are being simulated. ' }), 'No voice engine is connected yet, so nothing is dialled and nobody is charged. Add an engine key and turn off dry run to go live.') : null,
    top,
    h('h2', { class: 'sub', text: 'Calls to follow up' }), waiting.node,
    ...alertsPanel(o.recentAlerts, aLabel),
    h('h2', { class: 'sub', text: `${monthName(o.month)}${current ? ' so far' : ''}` }),
    // Calls and minutes are everybody's, the own account included. What clients are billed for is said beside them.
    kpis([
      { label: 'Calls answered', value: num(t.completed), note: versus(t.completed, b, 'answered') || `${num(t.calls)} of them for clients` },
      { label: 'Minutes on calls', value: num(t.minutesLogged, 1), note: versus(t.minutesLogged, b, 'minutes') || `${num(t.minutes, 1)} of them for clients` },
      { label: 'Hot leads', value: num(t.hotLeads), note: versus(t.hotLeads, b, 'hotLeads') },
      { label: 'Did not connect', value: num(t.failed), note: t.unconfirmed ? `and ${num(t.unconfirmed)} not confirmed` : '' },
    ]),
    kpis([
      { label: 'Paying clients', value: num(t.active), note: t.trial ? `${num(t.trial)} on trial` : 'none on trial' },
      { label: 'Plan fees a month', value: inr(t.mrr), note: `${inr(t.arr)} a year` },
      { label: 'Profit this month', value: inr(t.monthlyProfit), note: 'before your own overheads' },
      { label: 'Awaiting payment', value: inr(t.outstanding), note: 'on issued invoices' },
    ]),
    h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Calls per day' }), columns(t.byDay, { month: o.month })),
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'How calls ended' }), ranked(t.outcomes, { empty: 'No finished calls this month.' }))),
    h('h2', { class: 'sub', text: 'Clients' }),
    h('div', { class: 'panel' }, table([
      { label: 'Client', main: true, cell: (c) => [h('strong', { text: c.name }), h('div', { class: 'muted', text: c.internal ? 'Your own account' : vLabel(c.vertical) }), behindTag(c), gstinTag(c)] },
      { label: 'Plan', cell: (c) => tierName(c.tier) },
      { label: 'Status', cell: (c) => tag(c.status) },
      { label: 'Calls', r: true, cell: (c) => num(c.calls) },
      { label: 'Minutes used', cell: (c) => (c.includedMinutes ? meter({ value: c.minutes, limit: c.includedMinutes, mini: true }) : num(c.minutes, 1)) },
      { label: 'Bill', r: true, cell: (c) => (c.internal ? '' : inr(c.total)) },
      { label: 'Margin', r: true, cell: (c) => (c.internal || c.marginPct == null ? '' : c.lowMargin ? tag('warn', `${c.marginPct}% low`) : `${c.marginPct}%`) },
    ], o.clients, { onRow: (c) => app.go('client', c.id), empty: 'No clients yet. Add your first client to start.' })),
    // Nothing to act on while one copy runs, so it is a note at the foot and not a warning at the top.
    o.storage === 'file' ? h('p', { class: 'muted', style: 'margin-top:16px', text: 'Everything is stored in files on this server. That is fine as long as one copy of this service runs. For more than one, use a Postgres database (DATABASE_URL).' }) : null,
  ];
}

// ---------------------------------------------------------------- clients
function addClient() {
  const f = {
    name: input({ required: true }), vertical: select(cat.verticals.map((v) => [v.key, v.label]), 'ca_tax'),
    tier: select(cat.tiers.map((t) => [t.key, `${t.name} — ${inr(t.monthly)} a month`]), 'reception'),
    engine: select(Object.entries(cat.engines).map(([k, s]) => [k, `${words(k)} (${s === 'live' ? 'connected' : 'not connected'})`]), Object.keys(cat.engines)[0]),
    contact: input(), phone: input({ type: 'tel' }), email: input({ type: 'email' }), gstin: input({ maxlength: 15 }), city: input(),
    status: select([['trial', `Free trial (${cat.trialMinutes} minutes in all)`], ['active', 'Paying from today']], 'trial'),
  };
  const state = statePicker(f.gstin, '');
  const save = h('button', { class: 'btn small', type: 'submit', text: 'Add client' });
  const form = h('form', { class: 'form' },
    field('Business name', f.name),
    h('div', { class: 'two' }, field('Type of business', f.vertical, 'Decides the script, vocabulary and legal rules.'), field('Plan', f.tier)),
    h('div', { class: 'two' }, field('Voice engine', f.engine), field('Start as', f.status)),
    h('div', { class: 'two' }, field('Contact person', f.contact), field('Phone', f.phone)),
    h('div', { class: 'two' }, field('Email', f.email), field('City', f.city)),
    h('div', { class: 'two' }, field('GSTIN', f.gstin, 'Optional. Leave blank if the client is not registered for GST.'), state.field),
    h('div', {}, save));
  const d = dialog('Add a client', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!gstinOk(f.gstin)) return;
    save.disabled = true;
    try {
      const body = { name: f.name.value.trim(), vertical: f.vertical.value, tier: f.tier.value, engine: f.engine.value, status: f.status.value, contact: f.contact.value.trim() || undefined, phone: f.phone.value.trim() || undefined, email: f.email.value.trim() || undefined,
        gstin: f.gstin.value.trim() || undefined, stateCode: state.value() || undefined, profile: { businessName: f.name.value.trim(), city: f.city.value.trim() } };
      const r = await api('POST', '/api/admin/clients', body);
      d.close(); showKeys(r, 'Client added'); app.go('client', r.client.id);
    } catch (ex) { if (!clientProblem(ex, f)) fail(ex); save.disabled = false; }
  });
}
function showKeys(r, title) {
  const secret = (label, value, button) => { const pre = h('pre', { class: 'secret', text: value }); return h('div', { class: 'field' }, h('span', { class: 'lab', text: label }), pre, h('div', {}, h('button', { class: 'btn small quiet', type: 'button', text: button, onclick: () => copy(value, pre) }))); };
  dialog(title, [
    h('div', { class: 'notice' }, h('strong', { text: 'Save these now. ' }), 'They are shown once and cannot be recovered, only replaced.'),
    secret('API key (the client signs in to the portal with this)', r.apiKey, 'Copy API key'),
    r.eventSecret ? secret('Event signing secret (for the client\'s own systems)', r.eventSecret, 'Copy secret') : null,
    r.provisioned?.length ? h('p', { class: 'muted', text: `Assistants set up: ${r.provisioned.filter((p) => p.action !== 'error').map((p) => aLabel(p.key)).join(', ') || 'none'}.` }) : null,
    r.provisioned?.some((p) => p.action === 'error') ? h('div', { class: 'notice bad', text: `Could not set up: ${r.provisioned.filter((p) => p.action === 'error').map((p) => `${aLabel(p.key)} (${p.error})`).join('; ')}` }) : null,
  ]);
}
async function clients() {
  const r = await api('GET', '/api/admin/clients');
  return [
    head('Clients', 'Every business you run an assistant for.', h('button', { class: 'btn small', type: 'button', text: 'Add client', onclick: addClient })),
    h('div', { class: 'panel' }, table([
      { label: 'Client', main: true, cell: (c) => [h('strong', { text: c.name }), h('div', { class: 'muted', text: c.id }), behindTag(c), gstinTag(c)] },
      { label: 'Type of business', cell: (c) => vLabel(c.vertical) },
      { label: 'Plan', cell: (c) => tierName(c.tier) },
      { label: 'Status', cell: (c) => tag(c.status) },
      { label: 'Voice engine', cell: (c) => words(c.engine) },
      { label: 'Phone', cell: (c) => (c.phone ? h('div', { class: 'who-row' }, h('span', { class: 'no', text: c.phone }), reach(c.phone)) : '') },
      { label: 'Added', cell: (c) => day(c.createdAt) },
    ], r.clients, { onRow: (c) => app.go('client', c.id), empty: 'No clients yet. Add your first client to start.' })),
  ];
}

function editClient(c, done) {
  const p = c.profile || {};
  const f = {
    name: input({ value: c.name, required: true }), tier: select(cat.tiers.map((t) => [t.key, t.name]), c.tier), status: select(['trial', 'active', 'paused', 'churned'], c.status),
    engine: select(Object.keys(cat.engines), c.engine), contact: input({ value: c.contact || '' }), phone: input({ value: c.phone || '', type: 'tel' }), email: input({ value: c.email || '', type: 'email' }),
    gstin: input({ value: c.gstin || '', maxlength: 15 }), address: input({ value: c.address || '' }), webhookUrl: input({ value: c.webhookUrl || '', type: 'url', placeholder: 'https://' }),
    dltEntity: input({ value: c.dlt?.entityId || '' }), dltHeader: input({ value: c.dlt?.promoHeader || '' }), minuteCap: input({ value: c.minuteCap ?? '', type: 'number', min: 0 }),
    setupMonth: input({ value: c.setupBilledMonth || '', type: 'month' }), monthly: input({ value: c.monthlyOverride ?? '', type: 'number', min: 0 }), overage: input({ value: c.overageOverride ?? '', type: 'number', min: 0 }),
    persona: input({ value: p.persona || '' }), spoken: input({ value: p.businessName || c.name }), site: input({ value: p.website || '' }), language: select(cat.languages, p.language || 'hinglish'), hours: input({ value: p.hours || '' }), city: input({ value: p.city || '' }), place: input({ value: p.address || '' }), esc: input({ value: p.escalationPhone || '', type: 'tel' }),
    services: h('textarea', { value: (p.services || []).join('\n') }), policy: h('textarea', { value: p.policy || '' }),
    faqs: h('textarea', { value: (p.faqs || []).map((x) => `${x.q} | ${x.a}`).join('\n') }),
  };
  const more = moreFacts(p, c.engine === 'bolna' ? { voices: cat.voices, fixedVoice: cat.fixedVoice } : { sharedVoice: true });
  const state = statePicker(f.gstin, c.stateCode || '');
  const n = (el) => (el.value === '' ? null : Number(el.value));
  // A change of plan, special price, GSTIN or state normally applies from today: months before it are still
  // invoiced with what was in force then. Ticked, the old value counts as a mistake and is forgotten.
  const mistake = input({ type: 'checkbox' });
  const save = h('button', { class: 'btn small', type: 'submit', text: 'Save changes' });
  const form = h('form', { class: 'form' },
    h('div', { class: 'two' }, field('Business name', f.name), field('Status', f.status, 'Paused stops all outgoing calls. Churned closes the account. A paying client put back on trial starts a new free trial with its own minutes: this month is not billed, the months before it still are.')),
    h('div', { class: 'three' }, field('Plan', f.tier), field('Voice engine', f.engine), field('Minute limit', f.minuteCap, 'Blank for no hard limit.')),
    h('div', { class: 'three' }, field('Contact person', f.contact), field('Phone', f.phone), field('Email', f.email)),
    h('div', { class: 'two' }, field('GSTIN', f.gstin, 'Blank if the client is not registered for GST.'), state.field),
    field('Billing address', f.address),
    h('div', { class: 'three' }, field('Charge setup fee in', f.setupMonth), field('Custom monthly fee (₹)', f.monthly, 'Blank uses the plan price.'), field('Custom extra-minute rate (₹)', f.overage)),
    h('div', { class: 'field' }, h('label', { class: 'check' }, mistake, h('span', { text: 'This corrects a mistake (apply to months not yet invoiced)' })),
      h('span', { class: 'hint', text: 'For a change of plan, custom price, GSTIN or state. Left unticked, the change applies from today and earlier months are still invoiced as they were agreed. Invoices already issued never change.' })),
    h('div', { class: 'two' }, field('DLT entity ID', f.dltEntity, 'The client\'s own registration. Needed for sales calls.'), field('DLT 140-series header', f.dltHeader)),
    field('Send call results to', f.webhookUrl, 'Optional. The client\'s own https address; each event is signed. Blank sends nothing.'),
    h('h2', { class: 'sub', text: 'What the assistant knows' }),
    h('div', { class: 'three' }, field('Assistant name', f.persona), field('Language', f.language), field('City', f.city)),
    h('div', { class: 'two' }, field('Name of the business, as the assistant says it', f.spoken, 'Usually shorter than the name on invoices.'), field('Website that callers are told', f.site)),
    more.voice,
    h('div', { class: 'two' }, field('Opening hours', f.hours), field('Number for a human callback', f.esc)), more.handover,
    field('Address that callers are told', f.place, 'Where people can come. The billing address above is for invoices only.'),
    field('Services, one per line', f.services), more.lists,
    field('Common questions, one per line', f.faqs, 'Write each as: question | answer'),
    field('Policies the assistant may state', f.policy, 'Refunds, cancellations, how to pay. It will not go beyond this.'),
    h('div', {}, save));
  const d = dialog(`Edit ${c.name}`, form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = parseFaqs(f.faqs.value);
    if (q.bad) { flag(f.faqs, faqProblem(q.bad)); return; }
    const rest = more.read(); if (!rest) return;
    // The spoken name is its own: it follows the account name only as long as the two were the same, or when it is left empty.
    const said = f.spoken.value.trim(), spoken = !said || said === c.name ? f.name.value.trim() : said;
    if (!gstinOk(f.gstin)) return;
    save.disabled = true;
    try {
      // Phone, GSTIN, state and "send call results to" are sent even when blank: a blank box means "remove it".
      const r = await api('PATCH', `/api/admin/clients/${c.id}`, {
        name: f.name.value.trim(), tier: f.tier.value, status: f.status.value, engine: f.engine.value, contact: f.contact.value.trim(), phone: f.phone.value.trim(), email: f.email.value.trim(),
        gstin: f.gstin.value.trim(), stateCode: state.value(), address: f.address.value.trim(), webhookUrl: f.webhookUrl.value.trim(), minuteCap: n(f.minuteCap), monthlyOverride: n(f.monthly), overageOverride: n(f.overage),
        setupBilledMonth: f.setupMonth.value || null, dlt: { entityId: f.dltEntity.value.trim(), promoHeader: f.dltHeader.value.trim() },
        ...(mistake.checked ? { correction: true } : {}),
        profile: { businessName: spoken, persona: f.persona.value.trim(), language: f.language.value, hours: f.hours.value.trim(), city: f.city.value.trim(), address: f.place.value.trim(), website: f.site.value.trim(), escalationPhone: f.esc.value.trim(), services: lines(f.services.value), policy: f.policy.value.trim(), faqs: q.faqs, ...rest },
      });
      d.close(); done();
      saved(c.id, r, done);
    } catch (ex) { if (!clientProblem(ex, f)) fail(ex); save.disabled = false; }
  });
}

// Sends the latest script and business facts of every assistant of one client to the voice engine.
async function provision(id) {
  try {
    const r = await api('POST', `/api/admin/clients/${id}/provision`, {}); const bad = r.results.filter((x) => x.action === 'error');
    // A dry run sends nothing: an assistant that exists on the voice engine is reported as held, not as up to date.
    const held = r.results.filter((x) => x.action === 'held').length;
    bad.length ? toast(`Could not update ${bad.length}: ${bad[0].error}`, true)
      : held ? toast(`This is a dry run, so nothing was sent to the voice engine: ${held} assistant${held === 1 ? '' : 's'} still ${held === 1 ? 'uses' : 'use'} the earlier details. Switch dry run off, then update the assistants again.`, true)
        : toast(`Assistants up to date (${r.results.filter((x) => x.action !== 'unchanged').length} changed).`);
    return true;
  } catch (e) { fail(e); return false; }
}
// After a save the server sends what the assistants say to the voice engine by itself, and its answer says what
// became of that, in its own words (r.note): sent, still being sent, or not sent. Nothing that is spoken changed:
// no note, and a plain "Saved." A change of plan also says what it added or took away (r.client.planChange).
// Only when the update did not go through (r.assistantsNeedUpdate; the account is then marked) is there a step
// left for a person, and it is offered here. A sentence too long to read in a moment stays until it is closed.
function saved(id, r, done) {
  // A dry run held the update back (r.assistants 'held'): the account is marked as well, but pressing "Update
  // assistants" now would send nothing either, so that step is not offered until dry run is off.
  const note = r.note || 'Saved.', plan = !!r.client?.planChange, behind = !!r.assistantsNeedUpdate, held = r.assistants === 'held';
  if (!plan && !behind && note.length <= 100) return toast(note);
  const go = h('button', { class: 'btn small', type: 'button', text: 'Update assistants', onclick: async () => { go.disabled = true; await provision(id); d.close(); done(); } });
  const d = dialog(plan ? 'Saved. The plan has changed' : r.assistants === 'partly' ? 'Saved, with one step left' : behind ? 'Saved, but the assistants were not updated' : 'Saved',
    behind ? h('div', { class: 'notice bad', role: 'alert', style: 'margin:0', text: note }) : h('p', { text: note }),
    behind && !held ? [h('button', { class: 'btn small quiet', type: 'button', text: 'Not now', onclick: () => d.close() }), go] : [h('button', { class: 'btn small', type: 'button', text: 'Close', onclick: () => d.close() })]);
}

// ---- one client's do-not-call list ----
// Adding a number is the same request the client's own portal makes. Taking one off is the reseller's alone: it
// needs a written reason, which goes into the activity log, and it does not bring back consent for sales calls.
function blockFor(c, raw, after) {
  const number = phone(raw);
  if (!number) { toast('This call has no full phone number on record, so there is nothing to block.', true); return; }
  confirmDo('Never call this number again?', `${number} will be blocked for all outgoing calls from ${c.name}'s assistants.`, 'Block number', async () => {
    const r = await api('POST', '/api/v1/optout', { number, reason: 'manual' }, as(c.id));
    if (!r?.suppressed?.number) throw new Error('That number could not be blocked. Check it and try again.');
    return () => { toast(`${r.suppressed.number} is blocked.`); after?.(); };
  }, true);
}
function unblock(c, entry, after) {
  const why = h('textarea', { required: true, maxlength: 500, style: 'min-height:90px' });
  const go = h('button', { class: 'btn small danger', type: 'submit', text: 'Remove from do-not-call list' });
  const form = h('form', { class: 'form' },
    h('div', { class: 'notice bad' }, h('strong', { text: 'Only do this when the person has asked to be called again, in a way you can show later. ' }),
      `${c.name}'s assistants will be able to call ${entry.number} again for reminders and service calls.`),
    h('p', { text: 'Sales calls will still need fresh consent from this person. The record that they withdrew consent is kept, so consent recorded before today does not count.' }),
    field('Why is this number being taken off the list?', why, 'Kept in the activity log. A few words at least, for example: Customer asked in writing on 12 May to be called again.'),
    h('div', { class: 'row-actions' }, h('button', { class: 'btn small quiet', type: 'button', text: 'Keep it blocked', onclick: () => d.close() }), go));
  const d = dialog(`Take ${entry.number} off the do-not-call list?`, form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    go.disabled = true;
    try {
      const r = await api('POST', '/api/admin/suppression/remove', { client_id: c.id, number: entry.number, reason: why.value.trim() });
      d.close(); after?.();
      // The answer says what is still true afterwards (consent stays withdrawn; a block that covers every client stays).
      const done = dialog(r.stillBlocked ? 'Removed from this list, but still blocked' : 'Removed from the do-not-call list', h('p', { text: r.note || `${entry.number} is off the do-not-call list of ${c.name}.` }), [h('button', { class: 'btn small', type: 'button', text: 'Close', onclick: () => done.close() })]);
    } catch (ex) { if (ex.status === 400) flag(why, ex.message); else fail(ex); go.disabled = false; }
  });
}
async function doNotCallPanel(c, reload) {
  const n = input({ type: 'tel', placeholder: '98290 12345' }); const add = h('button', { class: 'btn small quiet', type: 'submit', text: 'Block a number' });
  const form = h('form', { class: 'inline', novalidate: true, style: 'margin-top:16px' }, field('Mobile number', n), add);
  form.addEventListener('submit', (e) => { e.preventDefault(); if (!phone(n.value)) { flag(n, PHONE_HELP); return; } blockFor(c, n.value, reload); });
  const list = await longList({ load: async (q) => { const r = await api('GET', `/api/v1/suppression?${q}`, undefined, as(c.id)); return { rows: r.suppression, total: r.total }; }, first: 10, look: 'Number', noun: ['blocked number', 'blocked numbers'], empty: 'No blocked numbers for this client.', cols: [
    { label: 'Number', main: true, cell: (s) => h('strong', { text: s.number }) }, { label: 'Why', cell: blockedWhy }, { label: 'Blocked on', cell: (s) => day(s.at) },
    { label: 'Until', cell: (s) => (s.until ? day(s.until) : 'No end date') },
    { label: '', cell: (s) => h('button', { class: 'btn small quiet', type: 'button', text: 'Remove from do-not-call list', onclick: () => unblock(c, s, reload) }) },
  ] });
  list.node.prepend(h('p', { class: 'muted', style: 'margin-bottom:12px', text: 'Numbers this client\'s assistants never dial. Anyone who clearly asks on a call not to be called is added as soon as the call\'s result arrives.' })); list.node.append(form);
  return [h('h2', { class: 'sub', text: 'Do not call' }), list.node];
}

// ---- one client's phone number ----
// The number is bought in the Bolna dashboard; here it is given to this client's receptionist, or taken back.
async function connectNumber(c, after) {
  let r; try { r = await api('GET', '/api/admin/phone-numbers'); } catch (e) { return fail(e); }
  const free = r.numbers.filter((n) => !n.client || n.client.id === c.id), taken = r.numbers.filter((n) => n.client && n.client.id !== c.id);
  const others = taken.length ? h('p', { class: 'muted', text: `Used by other clients: ${taken.map((n) => `${n.number} (${n.client.name})`).join(', ')}.` }) : null;
  if (!free.length) { const d = dialog('No free phone number', [h('p', { text: r.note || 'Every number in the Bolna account is already used by a client. Buy another one under Phone numbers in the Bolna dashboard, then come back here.' }), others], [h('button', { class: 'btn small', type: 'button', text: 'Close', onclick: () => d.close() })]); return; }
  const pick = select(free.map((n) => [n.id, `${n.number}${n.provider ? `, ${words(n.provider)}` : ''}${n.inUse ? ' (another assistant on Bolna answers it now)' : ''}`]), free[0].id);
  confirmDo(`Connect a phone number to ${c.name}`, [h('div', { class: 'form' }, field('Phone number', pick, 'From your Bolna account. The receptionist answers it from the moment it is connected, and calls to customers go out from it.')), others], 'Connect this number',
    async () => { const done = await api('POST', `/api/admin/clients/${c.id}/phone`, { numberId: pick.value }); return () => { numberSaid(done); after(); }; }, false, 'Not now');
}
const numberSaid = (r) => { const d = dialog(r.dryRun ? 'Nothing was changed' : r.connected ? 'The number is connected' : 'The number is disconnected', h('p', { text: r.note }), [h('button', { class: 'btn small', type: 'button', text: 'Close', onclick: () => d.close() })]); };
// A number stays with the assistant it was given to until somebody takes it back, whatever happens to the client's account.
const numberNow = (c) => (!c.phoneLine ? ' is the number calls to customers go out from. It was entered by hand, so connect it here if the receptionist should answer it.'
  : c.engine !== 'bolna' ? ' is still answered by the assistant this client had on Bolna, which does not get changes to the details any more. Disconnect the number to stop that.'
  : c.status === 'churned' ? ' is still answered by this client\'s receptionist, although the account is closed. Disconnect the number to stop that.'
  : ` is answered by this client's receptionist. Calls to customers go out from ${c.fromNumber === c.phoneLine.number ? 'it too' : c.fromNumber || 'the number set for the whole service'}.`);
function numberPanel(c, reload) {
  const number = c.phoneLine?.number || c.fromNumber;
  return [
    h('h2', { class: 'sub', text: 'Phone number' }),
    h('div', { class: 'panel' },
      number ? h('p', {}, h('strong', { text: number }), numberNow(c))
        : h('p', { text: 'No phone number is connected. Until there is one, nobody can call this client\'s receptionist, and calls to customers go out from the number set for the whole service.' }),
      h('div', { class: 'row-actions', style: 'margin-top:12px' },
        c.phoneLine || c.engine !== 'bolna' || c.status === 'churned' ? null : h('button', { class: 'btn small', type: 'button', text: 'Connect a number', onclick: () => connectNumber(c, reload) }),
        number ? h('button', { class: 'btn small quiet', type: 'button', text: 'Disconnect', onclick: () => confirmDo(`Disconnect ${number}?`, c.phoneLine ? `Nobody will answer calls to ${number} until it is connected again. The number stays in your Bolna account and is still charged there.` : `Calls to this client's customers will no longer go out from ${number}. If one of this client's assistants on Bolna answers the number, it stops doing so.`, 'Disconnect', async () => { const r = await api('DELETE', `/api/admin/clients/${c.id}/phone`); return () => { numberSaid(r); reload(); }; }, true) }) : null),
      c.engine === 'bolna' ? null : h('p', { class: 'muted', style: 'margin-top:12px', text: 'This client\'s assistants run on another voice engine than Bolna. Numbers for it are connected in that engine\'s own dashboard.' })),
  ];
}

async function clientView(id) {
  const [{ client: c }, st, ag] = await Promise.all([api('GET', `/api/admin/clients/${id}`), api('GET', `/api/v1/stats?month=${month}`, undefined, as(id)), api('GET', '/api/v1/agents', undefined, as(id))]);
  const inv = st.invoice, reload = () => app.go('client', id), closed = c.status === 'churned';
  // A paused account goes back to what it was: a trial that was paused is a trial again, not a paying client.
  const resume = async () => { try { const r = await api('POST', `/api/admin/clients/${id}/resume`); toast(r.note || 'Calling resumed.'); reload(); } catch (e) { fail(e); reload(); } };
  // Nothing is billed for a month in which the client was not a client (not yet, or no longer): no bill, and no allowance to measure.
  // On trial the minutes are the whole trial's, used so far, not this month's.
  const unbilled = inv.billable === false, onTrial = inv.usagePeriod ? inv.usagePeriod === 'trial' : !!inv.trial;
  // "Set up" until every assistant exists on the engine this client uses now; after that the same button updates them.
  const toSetUp = ag.agents.some((a) => !a.provisioned || a.engine !== c.engine);
  const place = (a) => placeCallDialog({ agents: [a], send: (body) => api('POST', '/api/v1/calls', body, as(id)), onPlaced: reload, notLive: NOT_LIVE });
  return [
    head(c.name, `${c.internal ? 'Your own account' : vLabel(c.vertical)}, ${tierName(c.tier)} plan`,
      closed ? null : h('button', { class: 'btn small', type: 'button', text: 'Practice call', onclick: () => app.go('practice', c) }),
      closed ? null : h('button', { class: 'btn small quiet', type: 'button', text: 'Diary', onclick: () => app.go('diary', { id, name: c.name }) }),
      h('button', { class: 'btn small quiet', type: 'button', text: 'Report', onclick: () => app.go('report', { id, name: c.name }) }),
      h('button', { class: 'btn small quiet', type: 'button', text: 'Edit details', onclick: () => editClient(c, reload) }),
      // The new key is shown once the question has closed, and the page behind is redrawn so that it names the new key.
      h('button', { class: 'btn small quiet', type: 'button', text: 'Create new API key', onclick: () => confirmDo('Create a new API key?', 'The current key stops working straight away. The client must sign in again with the new one.', 'Create new key', async () => { const r = await api('POST', `/api/admin/clients/${id}/rotate-key`, {}); return () => { showKeys(r, 'New API key'); reload(); }; }) }),
      newSecretButton(c, api),
      closed ? null : c.status === 'paused'
        ? h('button', { class: 'btn small', type: 'button', text: c.pausedFrom === 'trial' ? 'Resume trial' : 'Resume calling', onclick: resume })
        : h('button', { class: 'btn small danger', type: 'button', text: 'Pause calling', onclick: () => confirmDo('Pause calling for this client?', 'No outgoing calls will be placed until you resume. Incoming calls are still answered by the voice engine.', 'Pause calling', async () => { await api('PATCH', `/api/admin/clients/${id}`, { status: 'paused' }); return () => { toast('Calling paused'); reload(); }; }, true) })),
    closed ? h('div', { class: 'notice bad' }, h('strong', { text: `This account is closed${c.churnedAt ? ` (since ${day(c.churnedAt)})` : ''}. ` }), 'Outgoing calls are switched off and the client can no longer sign in to the portal. To reopen it, change the status under Edit details.') : null,
    c.status === 'paused' ? h('div', { class: 'notice' }, h('strong', { text: 'Calling is paused. ' }), c.pausedFrom === 'trial' ? 'This account was on its free trial when it was paused. Resuming puts it back on the trial; nothing is billed until you move it to active.' : 'No outgoing calls are placed until you resume.') : null,
    // Why the assistants need another update: the service was updated since they were set up ('version'), only the
    // questions for the engine's AI are missing ('questions'), or a change to the details did not reach the engine.
    c.assistantsNeedUpdate ? h('div', { class: 'notice bad' }, h('strong', { text: c.assistantsNeedUpdateWhy === 'version' ? 'The assistants are from an earlier version of this service. ' : c.assistantsNeedUpdateWhy === 'questions' ? 'The voice engine\'s AI is not being asked about every call yet. ' : 'The assistants are behind this client\'s record. ' }),
      c.assistantsNeedUpdateWhy === 'version' ? 'They go on working for now, but without what is new, such as Hindi written the way the voices read it best, and the AI model an older one uses may be switched off at the engine one day. Update them soon; this notice goes when that has worked.'
        : c.assistantsNeedUpdateWhy === 'questions' ? 'The assistants use the current details, but the questions the engine\'s AI answers after each call could not be set up. Until then a request not to be called again is looked for by rules only. Update the assistants to try again.'
          : `A change to its details${c.assistantsNeedUpdateSince ? ` on ${day(c.assistantsNeedUpdateSince)}` : ''} did not reach the voice engine, so calls still use the earlier details. Update the assistants to send the current ones; this notice goes once that has worked.`,
      h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn small', type: 'button', text: 'Update assistants', onclick: async () => { if (await provision(id)) reload(); } }))) : null,
    // A saved GSTIN that cannot be right: the server's sentence says which fault and what to do about it.
    c.gstinWarning ? h('div', { class: 'notice bad' }, h('strong', { text: 'No invoice is issued for this client until its GSTIN is put right. ' }), c.gstinWarning,
      h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn small', type: 'button', text: 'Edit details', onclick: () => editClient(c, reload) }))) : null,
    leftOutNotice(c), sampleNotice(c),
    kpis([
      { label: 'Status', value: tag(c.status) },
      { label: 'Calls this month', value: num(st.calls), note: `${num(st.completed)} answered${st.unconfirmed ? `, ${num(st.unconfirmed)} not confirmed` : ''}` },
      { label: 'Answer rate', value: st.connectRate == null ? 'No outgoing calls yet' : `${st.connectRate}%`, quiet: st.connectRate == null, note: st.connectRate == null ? '' : 'of outgoing calls' },
      { label: 'Calls to follow up', value: num(st.openFollowUps), note: `${num(st.hotLeads)} hot leads this month` },
      { label: 'Rating', value: st.csat == null ? 'No ratings yet' : `${st.csat} / 5`, quiet: st.csat == null },
      // A closed account is left out of Billing, so no bill is shown for it here either. Nor for a month with nothing to bill.
      c.internal || closed || unbilled ? null : { label: 'Bill this month', value: inr(inv.total), note: `margin ${inv.economics?.marginPct ?? 0}%` },
    ]),
    unbilled && !closed && !c.internal ? h('p', { class: 'muted', style: 'margin-top:12px', text: `No bill for ${monthName(st.month)}. ${inv.notBillable || 'Nothing is billed for this month.'}` }) : null,
    h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: onTrial ? 'Trial minutes used so far' : 'Minutes used' }),
        unbilled ? h('p', { class: 'muted', text: `${num(inv.minutes, 1)} minutes on calls. No plan allowance applies, because nothing is billed for ${monthName(st.month)}.` }) : meter({ value: inv.minutes, limit: inv.includedMinutes, trial: onTrial })),
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'How calls ended' }), ranked(st.outcomes, { empty: 'No finished calls this month.' }))),
    h('h2', { class: 'sub', text: 'Assistants' }),
    h('div', { class: 'panel' },
      table([
        { label: 'Kind of call', main: true, cell: (a) => h('strong', { text: a.label }) },
        { label: 'Type', cell: (a) => tag(a.category === 'promotional' ? 'warn' : a.category === 'inbound' ? 'info' : '', a.category === 'promotional' ? 'Sales, needs consent' : a.category === 'inbound' ? 'Answers calls' : 'Reminder') },
        { label: 'On the voice engine', cell: (a) => (!a.provisioned ? tag('warn', 'Not set up') : a.engine !== c.engine ? tag('warn', `Still on ${words(a.engine)}`) : a.simulated ? tag('simulated', 'Simulated') : tag('live', 'Live')) },
        { label: 'Blanks to fill', cell: blanksOf },
        { label: '', cell: (a) => (a.category === 'inbound' || closed ? null : h('button', { class: 'btn small quiet', type: 'button', text: 'Place a call', onclick: (e) => { e.stopPropagation(); place(a); } })) },
        { label: '', cell: (a) => h('button', { class: 'btn small quiet', type: 'button', text: 'Read script', onclick: async (e) => { e.stopPropagation(); try { const r = await api('GET', `/api/v1/agents/${a.key}/preview`, undefined, as(id)); dialog(a.label, [h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Opening line' }), h('pre', { class: 'code', text: r.spec.welcome }), r.spec.welcomeRoman !== r.spec.welcome ? [h('span', { class: 'lab', text: 'The same line in English letters' }), h('pre', { class: 'code', text: r.spec.welcomeRoman })] : null), h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Instructions' }), h('pre', { class: 'code', text: r.spec.systemPrompt }))]); } catch (ex) { fail(ex); } } }) },
      ], ag.agents),
      h('div', { style: 'margin-top:16px' }, h('button', { class: 'btn small', type: 'button', text: toSetUp ? 'Set up assistants' : 'Update assistants', onclick: async () => { if (await provision(id)) reload(); } }), h('span', { class: 'muted', style: 'margin-left:12px', text: 'Sends the latest script and business facts to the voice engine.' }))),
    ...numberPanel(c, reload),
    ...(await doNotCallPanel(c, reload)),
    ...deliveriesPanel(c, { api, reload }),
    h('h2', { class: 'sub', text: 'Account' }),
    h('div', { class: 'panel' }, h('dl', { class: 'kv' },
      h('dt', { text: 'Client ID' }), h('dd', { text: c.id }),
      h('dt', { text: 'API key' }), h('dd', { text: c.hasApiKey ? `ends in ${c.apiKeyHint}` : 'none' }),
      h('dt', { text: 'Voice engine' }), h('dd', { text: words(c.engine) }),
      h('dt', { text: 'Contact' }), h('dd', {}, h('div', { class: 'who-line' }, h('span', { text: [c.contact, c.phone, c.email].filter(Boolean).join(', ') || 'not set' }), c.phone ? reach(c.phone) : null)),
      h('dt', { text: 'GSTIN' }), h('dd', {}, c.gstin || 'none, not registered for GST', c.gstinWarning ? [' ', tag('warn', 'Needs correcting')] : null),
      h('dt', { text: 'State, for GST' }), h('dd', { text: c.stateCode ? `${stateName(c.stateCode)} (${c.stateCode})${c.gstin ? ', from the GSTIN' : ''}` : 'not set, so invoices assume your own state' }),
      h('dt', { text: 'DLT registration' }), h('dd', { text: c.dlt?.entityId ? `${c.dlt.entityId}, header ${c.dlt.promoHeader || 'not set'}` : 'not set, sales calls are blocked in production' }),
      h('dt', { text: 'Call results sent to' }), h('dd', { text: c.webhookUrl || 'not set' }),
      // Older accounts were created before these dates were kept; a missing one is simply left out.
      c.createdAt ? [h('dt', { text: 'Added' }), h('dd', { text: day(c.createdAt) })] : null,
      c.activatedAt ? [h('dt', { text: 'Paying since' }), h('dd', { text: day(c.activatedAt) })] : null,
      c.churnedAt ? [h('dt', { text: 'Closed on' }), h('dd', { text: day(c.churnedAt) })] : null)),
  ];
}

// ---------------------------------------------------------------- calls
// A call listed as "not confirmed" becomes the real call, under that call's own id, when its report arrives (and a
// call can be erased on request). The list on screen is then out of date: it is drawn again, not answered with "not found".
const CALL_MOVED = 'This call has changed since the list was drawn. The list is up to date again: open the call from there.';
async function openCall(c, after) {
  try {
    const { call } = await api('GET', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}`, undefined, as(c.clientId));
    const handled = h('button', { class: 'btn small', type: 'button', text: `Mark as ${wantsRingBack(call) ? 'called back' : 'handled'}`, onclick: () => markHandled(call, (body) => api('POST', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}/followup`, body, as(c.clientId)), () => { d.close(); after?.(); }) });
    const rec = listen(call, (m, path) => api(m, path, undefined, as(c.clientId)));
    // A call that never connected has no caller on record, only the number that was dialled. That number can still be blocked.
    const number = call.customer || call.to;
    const never = phone(number) && !call.doNotCall ? h('button', { class: 'btn small danger', type: 'button', text: 'Never call this number again', onclick: () => blockFor({ id: c.clientId, name: c.clientName || 'this client' }, number, () => { d.close(); after?.(); }) }) : null;
    const d = dialog(`${aLabel(call.agentKey)}, ${when(call.endedAt || call.at)}`, [
      followNotice(call), followedUp(call, SIDES),
      call.status === 'unknown' ? h('div', { class: 'notice' }, h('strong', { text: 'Not confirmed. ' }), UNCONFIRMED) : null,
      h('dl', { class: 'kv' }, h('dt', { text: 'Number' }), h('dd', {}, numberLine(call)), h('dt', { text: 'Name given' }), h('dd', { text: call.name || 'none' }),
        h('dt', { text: 'Result' }), h('dd', {}, callTag(call), call.failureReason && call.status !== 'unknown' ? ` ${words(call.failureReason)}` : ''), bookedLine(call),
        h('dt', { text: 'Length' }), h('dd', { text: dur(call.seconds) }), h('dt', { text: 'Lead score' }), h('dd', { text: call.score == null ? 'none' : `${call.score} of 100` }),
        h('dt', { text: 'Summary' }), h('dd', { text: call.summary || 'none' })),
      rec ? h('p', {}, rec) : null,
      h('h2', { class: 'sub', style: 'margin:0', text: 'Transcript' }), transcript(call.transcript),
    ], [never, call.followUp === 'open' ? handled : null].filter(Boolean));
  } catch (e) { if (e.status === 404 && after) { toast(CALL_MOVED, true); after(); } else fail(e); }
}
// Place a call for one client from anywhere in the console.
async function placeFor(clientId, after) {
  try {
    const agents = (await api('GET', '/api/v1/agents', undefined, as(clientId))).agents.filter((a) => a.category !== 'inbound');
    placeCallDialog({ agents, send: (body) => api('POST', '/api/v1/calls', body, as(clientId)), onPlaced: after, notLive: NOT_LIVE });
  } catch (e) { fail(e); }
}
async function calls(filter = {}) {
  const cl = await api('GET', '/api/admin/clients');
  const names = Object.fromEntries(cl.clients.map((c) => [c.id, c.name])), only = (id) => (id ? `clientId=${encodeURIComponent(id)}` : '');
  const pick = select([['', 'All clients'], ...cl.clients.map((c) => [only(c.id), c.name])], only(filter.clientId));
  let list; const again = () => list.refresh();
  const open = cl.clients.filter((c) => c.status === 'active' || c.status === 'trial');
  const place = () => {
    const chosen = cl.clients.find((c) => pick.value && only(c.id) === pick.value);
    if (chosen) return placeFor(chosen.id, again);
    const who = select(open.map((c) => [c.id, c.name]), open[0]?.id);
    const d = dialog('Place a call', field('For which client', who, 'The call uses this client\'s assistant, calling hours and do-not-call list.'), [h('button', { class: 'btn small', type: 'button', text: 'Continue', onclick: () => { const id = who.value; d.close(); placeFor(id, again); } })]);
  };
  list = await longList({
    load: async (q) => { const r = await api('GET', `/api/admin/calls?${q}`); return { rows: r.calls, total: r.total }; }, noun: ['call', 'calls'], filters: [{ label: 'Client', control: pick }, callFilter()],
    file: { what: 'calls', cols: callCols(aLabel, [['Client', (c) => names[c.clientId] || c.clientId]]), log: logFile }, onRow: (c) => openCall({ ...c, clientName: names[c.clientId] }, again), empty: 'No calls yet. They appear here as soon as an assistant answers or places one.',
    cols: [{ label: 'Who', main: true, cell: whoCell }, { label: 'Client', cell: (c) => names[c.clientId] || c.clientId }, { label: 'Kind of call', cell: (c) => aLabel(c.agentKey) }, { label: 'Direction', cell: (c) => (c.direction === 'inbound' ? 'Incoming' : 'Outgoing') },
      { label: 'Result', cell: (c) => [callTag(c), followLine(c)] }, { label: 'Length', r: true, cell: (c) => (c.seconds ? dur(c.seconds) : '') }, { label: 'When', time: true, cell: (c) => when(c.endedAt || c.at) }],
  });
  return [head('Calls', 'Every call an assistant answered or placed, newest first. Open one to read what was said.', open.length ? h('button', { class: 'btn small', type: 'button', text: 'Place a call', onclick: place }) : null), list.node];
}

// ---------------------------------------------------------------- leads
// The same page a client has in its portal. It opens on the own account, whose leads are the reseller's own work.
async function leads(arg) {
  const all = (await api('GET', '/api/admin/clients')).clients, own = all.find((c) => c.internal) || all[0];
  if (!own) return head('Leads', 'Add a client first. The people its assistants speak to are listed here.');
  const c = all.find((x) => x.id === arg?.clientId) || own, pick = select(all.map((x) => [x.id, x.internal ? `${x.name} (your own account)` : x.name]), c.id);
  pick.addEventListener('change', () => app.go('leads', { clientId: pick.value }));
  return leadsPage({ api: (method, path, body) => api(method, path, body, as(c.id)), aLabel, sides: SIDES, openCall: (x, after) => openCall({ ...x, clientId: c.id, clientName: c.name }, after) }, all.length > 1 ? field('Account', pick) : null);
}

// ---------------------------------------------------------------- campaigns
async function newCampaign(list) {
  if (!list.length) { toast('Add a client first. A campaign belongs to a client on trial or a paying one.', true); return; }
  const who = select(list.map((c) => [c.id, c.name]), list[0]?.id);
  const agent = h('select', {}); const need = h('span', { class: 'hint' });
  const name = input({ required: true, placeholder: 'August GST reminders' }); const csv = h('textarea', { required: true, placeholder: 'phone,customer_name,due_date\n9829012345,Ravi,20 Aug', style: 'min-height:150px;font-family:ui-monospace,monospace;font-size:13.5px' });
  const file = input({ type: 'file', accept: LIST_FILES }); const rate = input({ type: 'number', min: 1, max: 60, value: 10 }); const timing = campaignTiming();
  file.addEventListener('change', async () => { if (file.files[0]) csv.value = await file.files[0].text(); });
  let agents = [];
  const chosen = () => agents.find((x) => x.key === agent.value);
  const showNeed = () => { need.textContent = campaignNeeds(chosen(), 'Sales call: add a consent_ref column, or log consent first.'); };
  const load = async () => { try { agents = (await api('GET', '/api/v1/agents', undefined, as(who.value))).agents.filter((a) => a.category !== 'inbound'); agent.replaceChildren(...agents.map((a) => h('option', { value: a.key, text: a.label }))); showNeed(); } catch (e) { fail(e); } };
  who.addEventListener('change', load); agent.addEventListener('change', showNeed); await load();
  const save = h('button', { class: 'btn small', type: 'submit', text: 'Create campaign' });
  const form = h('form', { class: 'form' }, h('div', { class: 'two' }, field('Client', who), field('Kind of call', agent)), need, field('Campaign name', name),
    field('Contact list', csv, LIST_HELP), field('Or choose a file', file),
    field('Calls per minute', rate, 'Between 1 and 60.'), timing.fields, h('div', {}, save));
  const d = dialog('New campaign', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = timing.read(); if (!t) return;
    save.disabled = true;
    try { const r = await api('POST', '/api/v1/campaigns', { name: name.value.trim(), agent: agent.value, csv: csv.value, rate_per_min: Number(rate.value), ...t }, as(who.value)); d.close(); app.go('campaigns'); campaignCreated(r.campaign); }
    catch (ex) { if (!campaignProblem(ex, chosen(), csv)) fail(ex); save.disabled = false; }
  });
}
async function openCampaign(c) {
  try {
    const r = await api('GET', `/api/v1/campaigns/${c.id}?limit=500`, undefined, as(c.clientId)); const k = r.campaign, s = k.stats;
    const act = (action, label, danger) => h('button', { class: 'btn small' + (danger ? ' danger' : ''), type: 'button', text: label, onclick: async () => { try { await api('POST', `/api/v1/campaigns/${k.id}/${action}`, {}, as(k.clientId)); d.close(); toast(`Campaign ${action === 'start' ? 'started' : action === 'pause' ? 'paused' : 'cancelled'}`); app.go('campaigns'); } catch (e) { fail(e); } } });
    const d = dialog(k.name, [
      pausedWhy(k) ? h('div', { class: 'notice bad' }, h('strong', { text: 'The dialer paused this campaign. ' }), `${pausedWhy(k)} No contact was marked as tried. Put this right, then start the campaign again.`) : null,
      kpis([{ label: 'Status', value: campaignTag(k) }, { label: 'Contacts', value: num(s.total) }, { label: 'Reached', value: num(s.done || 0), note: `${s.connectRate}%` }, { label: 'Still to call', value: num(s.pending) }, { label: 'Blocked by rules', value: num(s.blocked || 0) },
        k.maxAttempts ? { label: 'Tries per number', value: num(k.maxAttempts) } : null]),
      h('h2', { class: 'sub', style: 'margin:0', text: 'Results' }), ranked(s.outcomes, { empty: 'No calls finished yet.' }),
      h('h2', { class: 'sub', style: 'margin:0', text: 'Contacts' }),
      table([{ label: 'Who', main: true, cell: (x) => whoCell({ ...x, name: x.vars?.customer_name }) }, { label: 'Status', cell: contactTag }, { label: 'Tries', r: true, cell: (x) => num(x.attempts) }, { label: 'Result', cell: contactResult }], r.contacts, { total: s.total }),
    ], [k.status === 'draft' || k.status === 'paused' ? act('start', 'Start calling') : null, k.status === 'running' ? act('pause', 'Pause') : null, ['draft', 'running', 'paused'].includes(k.status) ? act('cancel', 'Cancel campaign', true) : null].filter(Boolean));
  } catch (e) { fail(e); }
}
// What one pass of the dialer did, in a sentence. `bad` when something needs a look.
function dialerSaid(r) {
  if (r.skipped === 'busy') return { text: 'The dialer is already running. Nothing was started twice. Look again in a minute.', bad: false };
  const c = r.campaigns || {}, n = (k) => Number(c[k]) || 0, s = (k, one, many = `${one}s`) => `${num(n(k))} ${n(k) === 1 ? one : many}`;
  const again = Math.max(0, n('retried') - n('unconfirmed')); // a dial that could not be confirmed is counted on its own
  const open = (Array.isArray(r.invoiceMonthsOpen) ? r.invoiceMonthsOpen : []).map(monthName);
  const bits = [`${s('dialed', 'call')} placed`];
  if (n('blocked')) bits.push(`${num(n('blocked'))} held back by the calling rules`);
  if (again) bits.push(`${num(again)} set to try again`);
  if (n('unconfirmed')) bits.push(`${num(n('unconfirmed'))} not confirmed`);
  if (n('completed')) bits.push(`${s('completed', 'campaign')} finished`);
  if (n('paused')) bits.push(`${s('paused', 'campaign')} paused, open ${n('paused') === 1 ? 'it' : 'them'} to see why`);
  const text = (n('campaigns') ? `The dialer ran: ${bits.join(', ')}.` : 'The dialer ran. No campaign is due to call right now.')
    // The hourly part of a pass also issues month-end invoices: last month's, and those of every earlier month still open.
    + (r.invoiced ? ` ${num(r.invoiced)} month-end ${r.invoiced === 1 ? 'invoice was' : 'invoices were'} issued.` : '')
    + (r.invoiceFailures ? ` ${num(r.invoiceFailures)} month-end ${r.invoiceFailures === 1 ? 'invoice' : 'invoices'} could not be issued yet${open.length ? `, for ${open.join(' and ')}` : ''}: see Billing.` : '');
  return { text, bad: !!(n('paused') || n('unconfirmed') || r.invoiceFailures) };
}
async function campaigns() {
  const [cl, r] = await Promise.all([api('GET', '/api/admin/clients'), api('GET', '/api/admin/campaigns')]);
  const names = Object.fromEntries(cl.clients.map((c) => [c.id, c.name]));
  // One pass of the dialer now, instead of waiting for its next turn. The dialer makes one pass at a time: asked
  // while a pass is under way it answers "busy", and nobody is rung twice. The pace of each campaign still holds.
  const runNow = h('button', { class: 'btn small quiet', type: 'button', text: 'Run the dialer now', onclick: async () => {
    runNow.disabled = true;
    try { const said = dialerSaid(await api('POST', '/api/admin/scheduler/run', {})); toast(said.text, said.bad); app.go('campaigns'); }
    catch (e) { fail(e); runNow.disabled = false; }
  } });
  return [
    head('Campaigns', 'Upload a list and the assistant calls it, inside permitted hours, at the pace you set.',
      r.campaigns.some((c) => c.status === 'running') ? runNow : null,
      h('button', { class: 'btn small', type: 'button', text: 'New campaign', onclick: () => newCampaign(cl.clients.filter((c) => c.status === 'active' || c.status === 'trial')) })),
    h('div', { class: 'panel' }, table([
      { label: 'Campaign', main: true, cell: (c) => [h('strong', { text: c.name }), pausedWhy(c) ? h('div', { class: 'muted', text: `Paused by the dialer: ${pausedWhy(c)}` }) : null] }, { label: 'Client', cell: (c) => names[c.clientId] || c.clientId }, { label: 'Kind of call', cell: (c) => aLabel(c.agentKey) },
      { label: 'Status', cell: campaignTag }, { label: 'Contacts', r: true, cell: (c) => num(c.total) }, { label: 'Pace', r: true, cell: (c) => `${c.ratePerMin} a minute` }, { label: 'Created', time: true, cell: (c) => when(c.createdAt) },
    ], r.campaigns, { onRow: openCampaign, empty: 'No campaigns yet. Create one to send reminders or follow-ups to a list.' })),
  ];
}

// ---------------------------------------------------------------- billing
async function billing() {
  const p = await api('GET', `/api/admin/invoices?month=${month}`);
  // Judged on the server's clock, in India time: a month that is over, the month that is running, or one that has not started.
  const current = istMonth(), over = month < current, running = month === current;
  const due = p.invoices.filter((i) => i.status === 'draft' && i.subtotal > 0).length, who = `${due} client${due === 1 ? '' : 's'}`;
  const names = Object.fromEntries(p.invoices.map((i) => [i.clientId, i.client]));
  const unused = Array.isArray(p.unusedNumbers) ? p.unusedNumbers : [];
  // `early` is true only when the person ticked the box in the early-issue question. Nothing else may ask the
  // server to issue a month before it ends, and the server has the last word either way.
  const send = async (early) => {
    let r;
    try { r = await api('POST', '/api/admin/invoices/finalize', early ? { month, force: true } : { month }); }
    // A refusal is shown in the server's own words, except the one that goes on to explain its API ("send force").
    catch (e) { throw e.status === 400 ? new Error(`Nothing was issued. ${/not over yet/i.test(e.message) ? `${monthName(month)} is not over yet.` : e.message}`) : e; }
    // `stopped` is the server's own account of why invoice numbering is on hold (its storage needs a file put
    // right): the run ended at that client and the ones after it were not tried. It is shown whole.
    // An invoice that is `waiting` was held back until a person has put something right (the GSTIN saved for that
    // client cannot be right): nothing went wrong with the run, and the server's sentence says what to correct.
    const made = r.invoices.filter((i) => i.number && !i.alreadyFinalized).length, waiting = r.invoices.filter((i) => i.waiting), failed = r.invoices.filter((i) => i.error && !i.stopped && !i.waiting);
    const whose = (i) => i.client || names[i.clientId] || i.clientId || 'A client';
    return () => {
      app.go('billing');
      if (!failed.length && !waiting.length && !r.stopped) return toast(made ? `${made} invoice${made === 1 ? '' : 's'} issued.` : 'No new invoices. They were already issued, or there was nothing to bill.');
      dialog(r.stopped ? `${made} issued, then the run stopped` : [`${made} issued`, waiting.length ? `${waiting.length} waiting` : '', failed.length ? `${failed.length} not issued` : ''].filter(Boolean).join(', '), [
        waiting.length ? h('div', { class: 'notice bad' }, h('strong', { text: `${count(waiting.length, 'invoice')} ${waiting.length === 1 ? 'is' : 'are'} waiting. ` }), 'Nothing was issued or sent for these clients. Put right what is said here, then issue again: a client who already has an invoice is not billed twice.') : null,
        waiting.length ? h('ul', { class: 'plain' }, waiting.map((i) => h('li', {}, h('strong', { text: whose(i) }), `: ${i.error}`))) : null,
        r.stopped ? h('div', { class: 'notice bad' }, h('strong', { text: 'Invoice numbers cannot be given out right now. ' }), r.stopped) : null,
        r.stopped ? h('p', { text: 'The clients that were still to come were not tried, and nothing was sent to them. Once this is put right, issue again: a client who already has an invoice is not billed twice.' }) : null,
        failed.length ? h('div', { class: 'notice bad' }, h('strong', { text: 'Some invoices could not be issued. ' }), 'The others are done. Put these right and issue again: a client who already has an invoice is not billed twice.') : null,
        failed.length ? h('ul', { class: 'plain' }, failed.map((i) => h('li', {}, h('strong', { text: whose(i) }), `: ${i.error}`))) : null]);
    };
  };
  const issue = () => confirmDo(`Issue invoices for ${monthName(month)}?`, `${who} will get a numbered tax invoice. An issued invoice cannot be changed afterwards.`, 'Issue invoices', () => send(false));
  const issueEarly = () => {
    const sure = input({ type: 'checkbox' });
    const q = confirmDo(`Issue ${monthName(month)} before it ends?`, [
      h('div', { class: 'notice bad' }, h('strong', { text: `${monthName(month)} is not over yet. ` }), 'Invoices are normally issued on the 1st of next month, when the month\'s minutes are final.'),
      h('p', { text: 'If you issue now:' }),
      h('ul', { class: 'plain' }, h('li', { text: `${who} will get a numbered tax invoice today, for the minutes used so far.` }), h('li', { text: `Minutes used from now until the end of ${monthName(month)} will not be billed. An issued invoice cannot be changed or added to.` })),
      h('label', { class: 'check' }, sure, h('span', { text: `I understand that minutes used from now until the end of ${monthName(month)} will not be billed.` })),
    ], 'Issue early', () => send(true), true, 'Wait until the month ends');
    q.go.disabled = true; sure.addEventListener('change', () => { q.go.disabled = !sure.checked; });
  };
  // Issued invoices are final; drafts are the figures so far and can still change. The two are never added into one "billed" figure.
  const issued = p.invoices.filter((i) => i.number), drafts = p.invoices.filter((i) => !i.number), count = (n, one) => `${num(n)} ${one}${n === 1 ? '' : 's'}`;
  // What the server noticed on a draft (an assumed state, a setup fee that is waiting, a saved figure it could not read).
  // A sentence the top of the page already says for every invoice (no seller GSTIN yet) is not repeated for each draft.
  const said = new Set(Array.isArray(p.notices) ? p.notices : []), own = (i) => (Array.isArray(i.warnings) ? i.warnings.filter((w) => !said.has(w)) : []);
  const checks = drafts.filter((i) => own(i).length);
  // What a draft is made of when that is not plain from the figures: when the one-time setup fee is charged, and
  // a month that is billed with the plan and prices it had then, because they were changed afterwards.
  const oldTerms = (i) => `${monthName(i.month)} is billed with the plan and prices that were in force until ${day(i.termsUntil)}. They were changed after that, and the change applies from then on. If the old figures were a mistake, save the client again with "This corrects a mistake" ticked.`;
  const notes = drafts.flatMap((i) => [i.setupNote, i.termsUntil ? oldTerms(i) : null].filter(Boolean).map((text) => ({ client: i.client, text })));
  return [
    head('Billing', `${monthName(p.month)}. Invoices are issued automatically on the 1st for the month before.`, monthPick(() => app.go('billing')),
      due > 0 && over ? h('button', { class: 'btn small', type: 'button', text: 'Issue invoices', onclick: issue }) : null,
      due > 0 && running ? h('button', { class: 'btn small danger', type: 'button', text: 'Issue this month early', onclick: issueEarly }) : null),
    // What has to be put right before invoices can be issued, and every month whose invoices are still waiting for
    // the month-end run, whichever month is open here: the server's own sentences, whole (as on the overview).
    ...(Array.isArray(p.notices) ? p.notices : []).map((n) => h('div', { class: 'notice bad' }, h('strong', { text: 'Needs putting right. ' }), n)),
    running ? h('p', { class: 'muted', style: 'margin-bottom:16px', text: `${monthName(month)} is still running. These are the figures so far; the invoices are issued on the 1st of next month.` }) : null,
    !over && !running ? h('div', { class: 'notice' }, h('strong', { text: `${monthName(month)} has not started. ` }), 'These are estimates from the plan fees. Invoices can be issued once the month is over.') : null,
    checks.length ? h('div', { class: 'notice' }, h('strong', { text: 'Check before issuing. ' }), `${count(checks.length, 'draft')} ${checks.length === 1 ? 'has' : 'have'} something to look at.`,
      h('ul', { class: 'plain', style: 'margin-top:8px' }, checks.flatMap((i) => own(i).map((w) => h('li', {}, h('strong', { text: `${i.client}: ` }), w))))) : null,
    notes.length ? h('div', { class: 'notice ok' }, h('strong', { text: 'How these drafts are worked out. ' }),
      h('ul', { class: 'plain', style: 'margin-top:8px' }, notes.map((x) => h('li', {}, h('strong', { text: `${x.client}: ` }), x.text)))) : null,
    kpis([{ label: 'Issued, with GST', value: inr(p.issuedTotal), note: count(issued.length, 'invoice') }, { label: 'Not issued yet, with GST', value: inr(p.draftTotal), note: `${count(drafts.length, 'draft')}, can still change` },
      { label: 'Plan fees a month', value: inr(p.mrr), note: 'before GST' }, { label: 'Awaiting payment', value: inr(p.outstanding) }, { label: 'Profit this month', value: inr(p.monthlyProfit), note: `before your own overheads, ${num(p.minutes, 1)} minutes` }]),
    h('div', { class: 'panel' }, table([
      { label: 'Client', main: true, cell: (i) => [h('strong', { text: i.client }), h('div', { class: 'muted', text: `${i.tier} plan${i.trial ? ', on trial' : ''}` }), h('div', { class: 'muted', text: i.number || 'not issued yet' }), !i.number && own(i).length ? tag('warn', 'Check before issuing') : null] },
      // On trial the minutes are the whole trial's, used so far, against the trial allowance.
      { label: 'Minutes', r: true, cell: (i) => [`${num(i.minutes, 1)} of ${num(i.includedMinutes)}`, i.usagePeriod === 'trial' ? h('div', { class: 'muted', text: 'whole trial' }) : null] },
      { label: 'Plan fee', r: true, cell: (i) => inr(i.lineItems.base) }, { label: 'Extra minutes', r: true, cell: (i) => inr(i.lineItems.overage) }, { label: 'Setup', r: true, cell: (i) => inr(i.lineItems.setup) },
      { label: 'GST', r: true, cell: (i) => [inr(i.gst), h('div', { class: 'muted', text: i.taxType })] }, { label: 'Total', r: true, cell: (i) => h('strong', { text: inr(i.total) }) },
      { label: 'Margin', r: true, cell: (i) => (i.economics?.lowMargin ? tag('warn', `${i.economics.marginPct}% low`) : `${i.economics?.marginPct ?? 0}%`) },
      { label: 'Status', cell: (i) => tag(i.status) },
      { label: '', cell: (i) => h('div', { class: 'row-actions' }, webLink(i.url, i.number ? 'Open invoice' : 'Open draft', 'btn small quiet'),
        i.status === 'issued' ? h('button', { class: 'btn small', type: 'button', text: 'Mark paid', onclick: () => { const ref = input({ placeholder: 'UTR or cheque number' }); const d = dialog(`Mark ${i.number} as paid`, field('Payment reference', ref), [h('button', { class: 'btn small', type: 'button', text: 'Mark paid', onclick: async () => { try { await api('POST', `/api/admin/invoices/${i.clientId}/${i.month}/paid`, { ref: ref.value.trim(), method: 'manual' }); d.close(); toast('Marked paid'); app.go('billing'); } catch (e) { fail(e); } } })]); } }) : null) },
    ], p.invoices, { empty: 'No clients to bill for this month.' })),
    // A number that was taken from the series and never put on an invoice is listed with the month it was taken
    // for, so a gap in the numbering explains itself. The reason is the server's own sentence.
    ...(unused.length ? [
      h('h2', { class: 'sub', text: 'Invoice numbers that were not used' }),
      h('div', { class: 'panel' },
        h('p', { class: 'muted', style: 'margin-bottom:12px', text: `${count(unused.length, 'invoice number')} ${unused.length === 1 ? 'was' : 'were'} taken for ${monthName(p.month)} and never put on an invoice, so the series has a gap there. The reason is beside each one, and in the activity log.` }),
        table([
          { label: 'Number', main: true, cell: (u) => h('strong', { text: u.number || '' }) }, { label: 'Taken for', cell: (u) => u.client || names[u.clientId] || u.clientId || '' },
          { label: 'Status', cell: () => tag('', 'Not used') }, { label: 'Why', wide: true, cell: (u) => u.why || 'No reason was recorded.' }, { label: 'On', cell: (u) => day(u.at) },
        ], unused)),
    ] : []),
  ];
}

// ---------------------------------------------------------------- enquiries + activity
async function enquiries() {
  const r = await api('GET', '/api/admin/site-leads');
  return [head('Website enquiries', 'People who asked for a demo. Each one agreed to be contacted.'), h('div', { class: 'panel' }, table([
    { label: 'Who', main: true, cell: whoCell }, { label: 'Business', cell: (l) => l.business || '' }, { label: 'Type of business', cell: (l) => (l.vertical ? vLabel(l.vertical) : '') }, { label: 'When', time: true, cell: (l) => when(l.at) },
  ], r.leads, { total: r.total, empty: 'No enquiries yet. They arrive from the form on your website.' }))];
}
// The log keeps a short code for what was done. These are its plain words; a code that is not listed is shown
// as it came, with its dots and underscores turned into spaces.
const DID = {
  'list.download': 'Saved a list to a file',
  'call.place': 'Placed a call', 'call.listen': 'Listened to a recording', 'followup.done': 'Marked a follow-up as handled', 'lead.create': 'Received a website enquiry',
  'suppression.add': 'Added a number to the do-not-call list', 'suppression.remove': 'Took a number off the do-not-call list',
  'consent.add': 'Recorded a person\'s consent', 'privacy.export': 'Looked up what is held about a number', 'privacy.erase': 'Erased what was held about a number',
  'client.create': 'Added a client', 'client.update': 'Changed a client\'s details', 'client.rotate_key': 'Created a new API key', 'client.rotate_event_secret': 'Created a new signing secret for events', 'event.resend': 'Sent an event again', 'client.provision': 'Updated the assistants on the voice engine', 'client.phone_connect': 'Connected a phone number', 'client.phone_disconnect': 'Disconnected a phone number', 'client.stamp': 'Noted when a client\'s later trial began', 'client.secrets': 'Saved a connection key for a client',
  'invoice.finalize': 'Issued an invoice', 'invoice.paid': 'Marked an invoice as paid', 'invoice.number_unused': 'Took an invoice number that was not used',
  'campaign.create': 'Created a campaign', 'campaign.start': 'Started a campaign', 'campaign.pause': 'Paused a campaign', 'campaign.cancel': 'Cancelled a campaign',
  'backup.download': 'Fetched a backup', 'backup.save': 'Saved a backup to a file', 'backup.restore': 'Put a backup back into storage', 'alerts.test': 'Sent a test alert to the team',
  'booking.add': 'Entered an appointment', 'booking.move': 'Moved an appointment', 'booking.cancel': 'Cancelled an appointment', 'diary.close': 'Closed days or hours in the diary', 'diary.open': 'Opened a closed time again', 'diary.new_address': 'Made a new calendar address', 'report.send': 'Sent a monthly report',
};
const WHO = { admin: 'You (reseller)', 'admin(dev)': 'You (reseller)', scheduler: 'The dialer', call: 'A call', website: 'The website form', cli: 'Command line', backup: 'Whoever holds the backup token', system: 'The service', test: 'A test', assistant: 'The assistant, on a call' };
const who = (actor, names) => { const a = String(actor || ''); return WHO[a] || (a.startsWith('client:') ? `${names[a.slice(7)] || a.slice(7)}, in the portal` : words(a)); };
// A client's details, as the edit form calls them.
const FIELD = { tier: 'plan', gstin: 'GSTIN', stateCode: 'state for GST', vertical: 'type of business', engine: 'voice engine', profile: 'what the assistant knows', agentKeys: 'kinds of call', dlt: 'DLT registration',
  callWindow: 'calling hours', webhookUrl: 'address for call results', whatsapp: 'WhatsApp alerts', crm: 'CRM connection', monthlyOverride: 'special monthly price', overageOverride: 'special price per extra minute',
  setupBilledMonth: 'month the setup fee is billed', minuteCap: 'minute limit', fromNumber: 'calling number', enginePhoneNumberId: 'calling number on the voice engine', internal: 'own account (not billed)', alertOn: 'which calls raise an alert', dailySummary: 'evening summary', webhookTranscript: 'transcript in the events', diary: 'diary settings', noticePhone: 'WhatsApp number for the report', monthlyReport: 'monthly report', bookingNotice: 'messages about new appointments' };
// A status that changed says more than "changed details": pausing, resuming and closing are the events people look for.
function did(a) {
  const [from, to] = String(a.detail?.status || '').split(' -> ');
  if (a.action === 'client.update' && to) return to === 'paused' ? 'Paused a client' : from === 'paused' ? `Resumed a client (back to ${to === 'trial' ? 'its free trial' : to})` : to === 'churned' ? 'Closed a client\'s account' : from === 'churned' ? 'Reopened a client\'s account' : to === 'active' ? 'Moved a client to paying' : to === 'trial' ? 'Put a client on a free trial' : DID[a.action];
  return DID[a.action] || words(String(a.action || '').replace(/[._]/g, ' '));
}
// The part of an entry worth reading without opening anything: the written reason, what changed, the number of an invoice.
function detail(a) {
  const d = a.detail && typeof a.detail === 'object' ? a.detail : {};
  if (a.action === 'list.download') return `${{ calls: 'Calls', leads: 'Leads', followups: 'Calls to follow up' }[d.what] || words(d.what)}, ${num(d.rows)} ${d.rows === 1 ? 'row' : 'rows'}`;
  const reason = typeof d.reason === 'string' ? d.reason.trim() : '';
  if (a.action === 'suppression.remove') return reason ? `Reason given: ${reason}` : ''; // the words the person wrote, as they wrote them
  if (a.action === 'suppression.add') return reason ? blockedWhy({ reason }) : '';
  if (a.action === 'client.update') {
    // The dates and notes the service keeps by itself when a status or a price changes are left out: they follow from the change.
    // The plan and the status are said already (the plan line here, the status in "what was done").
    const kept = ['pausedFrom', 'activatedAt', 'churnedAt', 'absences', 'billingHistory', 'trialAgainAt', 'trials', ...(d.tier ? ['tier'] : []), ...(d.status ? ['status'] : [])];
    const fields = (Array.isArray(d.fields) ? d.fields : []).filter((k) => !kept.includes(k)).map((k) => FIELD[k] || String(k).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase());
    return [d.tier ? `Plan: ${String(d.tier).replace(' -> ', ' to ')}` : '', fields.length ? `Changed: ${fields.join(', ')}` : ''].filter(Boolean).join('. ');
  }
  if (/^client\.phone_/.test(a.action)) return d.number || '';
  if (a.action === 'invoice.finalize') return [d.number, d.total != null ? inr(d.total) : ''].filter(Boolean).join(', ');
  if (a.action === 'invoice.paid') return d.ref ? `Reference: ${d.ref}` : '';
  if (a.action === 'invoice.number_unused') return [d.client && /^\d{4}-\d{2}$/.test(d.month) ? `Taken for ${d.client}, ${monthName(d.month)}` : '', typeof d.why === 'string' ? d.why : ''].filter(Boolean).join('. ');
  if (a.action === 'privacy.erase') return `${num(d.calls)} calls, ${num(d.leads)} lead records, ${num(d.consent)} consent records`;
  if (a.action === 'privacy.export') return `${num(d.calls)} calls shown`;
  if (a.action === 'backup.download') return d.complete ? `${num(d.records)} records` : 'Broken off before the end, so that file is not complete';
  const slot = (s) => { const [day, time] = String(s || '').split(' '); return day && time ? atTime({ day, time }) : ''; };
  if (a.action === 'booking.add' || a.action === 'booking.cancel') return [slot(`${d.day} ${d.time}`), d.insteadOf ? `instead of ${slot(d.insteadOf)}` : ''].filter(Boolean).join(', ');
  if (a.action === 'booking.move') return `From ${slot(d.from)} to ${slot(d.to)}`;
  if (/^diary\.(?:close|open)$/.test(a.action) && d.start && d.end) return closedTime(d);
  if (a.action === 'report.send') return d.month ? `${monthName(d.month)}, ${{ sent: 'sent', dry: 'tried out, nothing was sent' }[d.state] || 'not sent'}` : '';
  if (a.action === 'campaign.create') return d.total != null ? `${num(d.total)} contacts` : '';
  return '';
}
// What an entry is about. The log keeps ids (a client, a client and a month, a call, a campaign); here they are names.
function about(target, names) {
  const [first, ...rest] = String(target || '').split(':'), more = rest.join(':');
  return [names[first] || first, /^\d{4}-\d{2}$/.test(more) ? monthName(more) : /^\+\d/.test(more) ? `number ${more}` : /^bk_/.test(more) ? 'one appointment' : more ? 'one call' : ''].filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase());
}
async function activity() {
  const [r, cl, ca] = await Promise.all([api('GET', '/api/admin/audit?limit=200'), api('GET', '/api/admin/clients'), api('GET', '/api/admin/campaigns')]);
  const names = Object.fromEntries([...cl.clients, ...ca.campaigns].map((x) => [x.id, x.name]));
  return [head('Activity log', 'Who changed what. Kept for client disputes and data-protection audits.'), h('div', { class: 'panel' }, table([
    { label: 'What was done', main: true, cell: did }, { label: 'When', time: true, cell: (a) => when(a.at) }, { label: 'Who', cell: (a) => who(a.actor, names) }, { label: 'About', cell: (a) => about(a.target, names) }, { label: 'Details', cell: detail },
  ], r.audit, { total: r.total, empty: 'Nothing recorded yet.' }))];
}

// ---------------------------------------------------------------- boot
// From the menu it is your own business that is practised for; from a client's page, that client.
async function practice(client) {
  const c = client?.id ? client : (await api('GET', '/api/admin/clients')).clients.find((x) => x.internal);
  if (!c) return [head('Practice call'), h('div', { class: 'notice', text: 'Open a client and press "Practice call" there.' })];
  return practiceScreen({ call: (method, path, body) => api(method, path, body, as(c.id)), reseller: true, name: c.name, back: client?.id ? () => app.go('client', c.id) : undefined });
}

// The diary and the report of one client, opened from that client's page.
const forClient = (c) => ({ call: (method, path, body) => api(method, path, body, as(c.id)), reseller: true, name: c.name, back: () => app.go('client', c.id) });
const diary = (c) => diaryScreen(forClient(c));
const report = (c) => reportScreen({ ...forClient(c), open: { diary: () => app.go('diary', c), hours: () => app.go('client', c.id) } });

function start(o) {
  month = o.month; signedIn = true;
  app = shell({ name: 'Reseller console', note: 'AI voice assistant', storage: STORE, nav: [
    { id: 'overview', label: 'Overview', view: overview }, { id: 'setup', label: 'Setup', view: setupPage(api, (id) => app.go(id)) }, { id: 'clients', label: 'Clients', view: clients }, { id: 'client', label: 'Client', hidden: true, under: 'clients', view: clientView },
    { id: 'diary', label: 'Diary', hidden: true, under: 'clients', view: diary }, { id: 'report', label: 'Report', hidden: true, under: 'clients', view: report },
    { id: 'practice', label: 'Practice call', view: practice },
    { id: 'calls', label: 'Calls', view: calls }, { id: 'leads', label: 'Leads', view: leads }, { id: 'campaigns', label: 'Campaigns', view: campaigns }, { id: 'billing', label: 'Billing', view: billing },
    { id: 'enquiries', label: 'Website enquiries', view: enquiries }, { id: 'activity', label: 'Activity log', view: activity },
  ] });
}
const check = async (key) => { sessionStorage.setItem(STORE, key); try { const [o, c] = await Promise.all([api('GET', '/api/admin/overview'), api('GET', '/api/admin/catalog')]); cat = c; return o; } catch (e) { sessionStorage.removeItem(STORE); throw e; } };
const ask = (note) => gate({ title: 'Reseller console', lead: 'Sign in with the admin key from your server settings.', label: 'Admin key', hint: 'This is INTERNAL_API_KEY. It stays in this browser tab only.', storage: STORE, check, onIn: start, note });
// A key kept from earlier in this tab is tried first. If it no longer works, the gate says so instead of just appearing.
if (sessionStorage.getItem(STORE)) check(sessionStorage.getItem(STORE)).then(start).catch((e) => ask(e.status === 401 || e.status === 403 ? KEY_GONE : e.message)); else ask();

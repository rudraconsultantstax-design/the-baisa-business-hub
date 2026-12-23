// Reseller console: every client, every call, campaigns and month-end billing.
import { h, client, gate, shell, head, kpis, table, tag, meter, columns, ranked, dialog, confirmDo, toast, fail, copy, field, input, select, transcript, inr, num, dur, when, day, words, monthName, placeCallDialog } from '/assets/ui.js';

const STORE = 'tcc_admin_key';
const api = client(() => sessionStorage.getItem(STORE));
const as = (id) => ({ 'x-client-id': id });
let cat = null, month = null, app = null;
const vLabel = (k) => cat.verticals.find((v) => v.key === k)?.label || words(k);
const aLabel = (k) => cat.agents.find((a) => a.key === k)?.label || words(k);
const tierName = (k) => cat.tiers.find((t) => t.key === k)?.name || words(k);
const monthPick = (onChange) => { const i = input({ type: 'month', value: month, 'aria-label': 'Month' }); i.addEventListener('change', () => { if (i.value) { month = i.value; onChange(); } }); return field('Month', i); };
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);

// ---------------------------------------------------------------- overview
async function overview() {
  const o = await api('GET', `/api/admin/overview?month=${month}`);
  const t = o.totals;
  const dry = Object.entries(o.engines).filter(([, s]) => s !== 'live').map(([e]) => words(e));
  return [
    head('Overview', monthName(o.month), monthPick(() => app.go('overview'))),
    dry.length === Object.keys(o.engines).length ? h('div', { class: 'notice' }, h('strong', { text: 'Calls are being simulated. ' }), 'No voice engine is connected yet, so nothing is dialled and nobody is charged. Add an engine key and turn off dry run to go live.') : null,
    o.storage === 'file' ? h('div', { class: 'notice' }, h('strong', { text: 'Data is stored in files on this server. ' }), 'Set DATABASE_URL to use Postgres before you run more than one server.') : null,
    kpis([
      { label: 'Monthly recurring revenue', value: inr(t.mrr), note: `${inr(t.arr)} a year` },
      { label: 'Paying clients', value: num(t.active), note: t.trial ? `${num(t.trial)} on trial` : 'none on trial' },
      { label: 'Calls this month', value: num(t.calls), note: `${num(t.callsToday)} today` },
      { label: 'Minutes on calls', value: num(t.minutes, 1) },
      { label: 'Profit this month', value: inr(t.monthlyProfit), note: 'before your own overheads' },
      { label: 'Awaiting payment', value: inr(t.outstanding) },
    ]),
    h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Calls per day' }), columns(t.byDay)),
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'How calls ended' }), ranked(t.outcomes, { empty: 'No finished calls this month.' }))),
    h('h2', { class: 'sub', text: 'Clients' }),
    h('div', { class: 'panel' }, table([
      { label: 'Client', cell: (c) => [h('strong', { text: c.name }), h('div', { class: 'muted', text: c.internal ? 'Your own account' : vLabel(c.vertical) })] },
      { label: 'Plan', cell: (c) => tierName(c.tier) },
      { label: 'Status', cell: (c) => tag(c.status) },
      { label: 'Calls', r: true, cell: (c) => num(c.calls) },
      { label: 'Minutes used', cell: (c) => (c.includedMinutes ? meter({ value: c.minutes, limit: c.includedMinutes, mini: true }) : num(c.minutes, 1)) },
      { label: 'Bill', r: true, cell: (c) => (c.internal ? '' : inr(c.total)) },
      { label: 'Margin', r: true, cell: (c) => (c.internal || c.marginPct == null ? '' : c.lowMargin ? tag('warn', `${c.marginPct}% low`) : `${c.marginPct}%`) },
    ], o.clients, { onRow: (c) => app.go('client', c.id), empty: 'No clients yet. Add your first client to start.' })),
    h('h2', { class: 'sub', text: 'People waiting for a callback' }),
    h('div', { class: 'panel' }, table([
      { label: 'Call ended', cell: (c) => when(c.endedAt || c.at) }, { label: 'Client', cell: (c) => c.clientName }, { label: 'Number', cell: (c) => c.customer || '' }, { label: 'Name', cell: (c) => c.name || '' },
      { label: 'Why', cell: (c) => tag(c.needsHuman ? 'needs_human' : c.followUpReason === 'Message taken' ? 'message' : 'hot_lead', c.followUpReason || 'Callback') }, { label: 'What they said', cell: (c) => c.summary || '' },
    ], o.followUps, { onRow: (c) => openCall(c, () => app.go('overview')), empty: 'Nobody is waiting. Callers who ask for a person, hot leads and unhappy customers are listed here until someone marks them handled.' })),
  ];
}

// ---------------------------------------------------------------- clients
function addClient() {
  const f = {
    name: input({ required: true }), vertical: select(cat.verticals.map((v) => [v.key, v.label]), 'ca_tax'),
    tier: select(cat.tiers.map((t) => [t.key, `${t.name} — ${inr(t.monthly)} a month`]), 'reception'),
    engine: select(Object.entries(cat.engines).map(([k, s]) => [k, `${words(k)} (${s === 'live' ? 'connected' : 'not connected'})`]), Object.keys(cat.engines)[0]),
    contact: input(), phone: input({ type: 'tel' }), email: input({ type: 'email' }), gstin: input({ maxlength: 15 }), city: input(),
    status: select([['trial', `Free trial (${cat.trialMinutes} minutes)`], ['active', 'Paying from today']], 'trial'),
  };
  const save = h('button', { class: 'btn small', type: 'submit', text: 'Add client' });
  const form = h('form', { class: 'form' },
    field('Business name', f.name),
    h('div', { class: 'two' }, field('Type of business', f.vertical, 'Decides the script, vocabulary and legal rules.'), field('Plan', f.tier)),
    h('div', { class: 'two' }, field('Voice engine', f.engine), field('Start as', f.status)),
    h('div', { class: 'two' }, field('Contact person', f.contact), field('Phone', f.phone)),
    h('div', { class: 'two' }, field('Email', f.email), field('City', f.city)),
    field('GSTIN', f.gstin, 'Optional. Sets the state for CGST and SGST or IGST on invoices.'),
    h('div', {}, save));
  const d = dialog('Add a client', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); save.disabled = true;
    try {
      const body = { name: f.name.value.trim(), vertical: f.vertical.value, tier: f.tier.value, engine: f.engine.value, status: f.status.value, contact: f.contact.value.trim() || undefined, phone: f.phone.value.trim() || undefined, email: f.email.value.trim() || undefined, gstin: f.gstin.value.trim() || undefined, profile: { businessName: f.name.value.trim(), city: f.city.value.trim() } };
      const r = await api('POST', '/api/admin/clients', body);
      d.close(); showKeys(r, 'Client added'); app.go('client', r.client.id);
    } catch (ex) { fail(ex); save.disabled = false; }
  });
}
function showKeys(r, title) {
  dialog(title, [
    h('div', { class: 'notice' }, h('strong', { text: 'Save these now. ' }), 'They are shown once and cannot be recovered, only replaced.'),
    h('div', { class: 'field' }, h('span', { class: 'lab', text: 'API key (the client signs in to the portal with this)' }), h('pre', { class: 'secret', text: r.apiKey }), h('div', {}, h('button', { class: 'btn small quiet', type: 'button', text: 'Copy API key', onclick: () => copy(r.apiKey) }))),
    r.eventSecret ? h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Event signing secret (for the client\'s own systems)' }), h('pre', { class: 'secret', text: r.eventSecret }), h('div', {}, h('button', { class: 'btn small quiet', type: 'button', text: 'Copy secret', onclick: () => copy(r.eventSecret) }))) : null,
    r.provisioned?.length ? h('p', { class: 'muted', text: `Assistants set up: ${r.provisioned.filter((p) => p.action !== 'error').map((p) => aLabel(p.key)).join(', ') || 'none'}.` }) : null,
    r.provisioned?.some((p) => p.action === 'error') ? h('div', { class: 'notice bad', text: `Could not set up: ${r.provisioned.filter((p) => p.action === 'error').map((p) => `${aLabel(p.key)} (${p.error})`).join('; ')}` }) : null,
  ]);
}
async function clients() {
  const r = await api('GET', '/api/admin/clients');
  return [
    head('Clients', 'Every business you run an assistant for.', h('button', { class: 'btn small', type: 'button', text: 'Add client', onclick: addClient })),
    h('div', { class: 'panel' }, table([
      { label: 'Client', cell: (c) => [h('strong', { text: c.name }), h('div', { class: 'muted', text: c.id })] },
      { label: 'Type of business', cell: (c) => vLabel(c.vertical) },
      { label: 'Plan', cell: (c) => tierName(c.tier) },
      { label: 'Status', cell: (c) => tag(c.status) },
      { label: 'Voice engine', cell: (c) => words(c.engine) },
      { label: 'Phone', cell: (c) => c.phone || '' },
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
    persona: input({ value: p.persona || '' }), language: select(cat.languages, p.language || 'hinglish'), hours: input({ value: p.hours || '' }), city: input({ value: p.city || '' }), esc: input({ value: p.escalationPhone || '', type: 'tel' }),
    services: h('textarea', { value: (p.services || []).join('\n') }), policy: h('textarea', { value: p.policy || '' }),
    faqs: h('textarea', { value: (p.faqs || []).map((x) => `${x.q} | ${x.a}`).join('\n') }),
  };
  const n = (el) => (el.value === '' ? null : Number(el.value));
  const save = h('button', { class: 'btn small', type: 'submit', text: 'Save changes' });
  const form = h('form', { class: 'form' },
    h('div', { class: 'two' }, field('Business name', f.name), field('Status', f.status, 'Paused stops all outgoing calls.')),
    h('div', { class: 'three' }, field('Plan', f.tier), field('Voice engine', f.engine), field('Minute limit', f.minuteCap, 'Blank for no hard limit.')),
    h('div', { class: 'three' }, field('Contact person', f.contact), field('Phone', f.phone), field('Email', f.email)),
    h('div', { class: 'two' }, field('GSTIN', f.gstin), field('Billing address', f.address)),
    h('div', { class: 'three' }, field('Charge setup fee in', f.setupMonth), field('Custom monthly fee (₹)', f.monthly, 'Blank uses the plan price.'), field('Custom extra-minute rate (₹)', f.overage)),
    h('div', { class: 'two' }, field('DLT entity ID', f.dltEntity, 'The client\'s own registration. Needed for sales calls.'), field('DLT 140-series header', f.dltHeader)),
    field('Send call results to', f.webhookUrl, 'Optional. The client\'s own https address; each event is signed.'),
    h('h2', { class: 'sub', text: 'What the assistant knows' }),
    h('div', { class: 'three' }, field('Assistant name', f.persona), field('Language', f.language), field('City', f.city)),
    h('div', { class: 'two' }, field('Opening hours', f.hours), field('Number for a human callback', f.esc)),
    field('Services, one per line', f.services),
    field('Common questions, one per line', f.faqs, 'Write each as: question | answer'),
    field('Policies the assistant may state', f.policy, 'Refunds, cancellation, fees you are happy to quote. It will not go beyond this.'),
    h('div', {}, save));
  const d = dialog(`Edit ${c.name}`, form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); save.disabled = true;
    try {
      await api('PATCH', `/api/admin/clients/${c.id}`, {
        name: f.name.value.trim(), tier: f.tier.value, status: f.status.value, engine: f.engine.value, contact: f.contact.value.trim(), phone: f.phone.value.trim() || undefined, email: f.email.value.trim(),
        gstin: f.gstin.value.trim() || undefined, address: f.address.value.trim(), webhookUrl: f.webhookUrl.value.trim() || undefined, minuteCap: n(f.minuteCap), monthlyOverride: n(f.monthly), overageOverride: n(f.overage),
        setupBilledMonth: f.setupMonth.value || null, dlt: { entityId: f.dltEntity.value.trim(), promoHeader: f.dltHeader.value.trim() },
        profile: { businessName: f.name.value.trim(), persona: f.persona.value.trim(), language: f.language.value, hours: f.hours.value.trim(), city: f.city.value.trim(), escalationPhone: f.esc.value.trim(), services: lines(f.services.value), policy: f.policy.value.trim(), faqs: lines(f.faqs.value).map((l) => { const [q, ...a] = l.split('|'); return { q: q.trim(), a: a.join('|').trim() }; }).filter((x) => x.q && x.a) },
      });
      d.close(); toast('Saved. Update the assistants to use the new facts on calls.'); done();
    } catch (ex) { fail(ex); save.disabled = false; }
  });
}

async function clientView(id) {
  const [{ client: c }, st, ag] = await Promise.all([api('GET', `/api/admin/clients/${id}`), api('GET', `/api/v1/stats?month=${month}`, undefined, as(id)), api('GET', '/api/v1/agents', undefined, as(id))]);
  const inv = st.invoice, reload = () => app.go('client', id);
  const provision = async () => { try { const r = await api('POST', `/api/admin/clients/${id}/provision`, {}); const bad = r.results.filter((x) => x.action === 'error'); bad.length ? toast(`Could not update ${bad.length}: ${bad[0].error}`, true) : toast(`Assistants up to date (${r.results.filter((x) => x.action !== 'unchanged').length} changed).`); reload(); } catch (e) { fail(e); } };
  return [
    head(c.name, `${c.internal ? 'Your own account' : vLabel(c.vertical)}, ${tierName(c.tier)} plan`,
      h('button', { class: 'btn small quiet', type: 'button', text: 'Edit details', onclick: () => editClient(c, reload) }),
      h('button', { class: 'btn small quiet', type: 'button', text: 'Create new API key', onclick: () => confirmDo('Create a new API key?', 'The current key stops working straight away. The client must sign in again with the new one.', 'Create new key', async () => { const r = await api('POST', `/api/admin/clients/${id}/rotate-key`, {}); showKeys(r, 'New API key'); }) }),
      c.status === 'paused'
        ? h('button', { class: 'btn small', type: 'button', text: 'Resume calling', onclick: async () => { try { await api('PATCH', `/api/admin/clients/${id}`, { status: 'active' }); toast('Calling resumed'); reload(); } catch (e) { fail(e); } } })
        : h('button', { class: 'btn small danger', type: 'button', text: 'Pause calling', onclick: () => confirmDo('Pause calling for this client?', 'No outgoing calls will be placed until you resume. Incoming calls are still answered by the voice engine.', 'Pause calling', async () => { await api('PATCH', `/api/admin/clients/${id}`, { status: 'paused' }); toast('Calling paused'); reload(); }, true) })),
    kpis([
      { label: 'Status', value: tag(c.status) },
      { label: 'Calls this month', value: num(st.calls), note: `${num(st.completed)} answered` },
      { label: 'Answer rate', value: st.connectRate == null ? 'No outgoing calls yet' : `${st.connectRate}%`, quiet: st.connectRate == null, note: st.connectRate == null ? '' : 'of outgoing calls' },
      { label: 'Waiting for a callback', value: num(st.openFollowUps), note: `${num(st.hotLeads)} hot leads this month` },
      { label: 'Rating', value: st.csat == null ? 'No ratings yet' : `${st.csat} / 5`, quiet: st.csat == null },
      c.internal ? null : { label: 'Bill this month', value: inr(inv.total), note: `margin ${inv.economics?.marginPct ?? 0}%` },
    ]),
    h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Minutes used' }), meter({ value: inv.minutes, limit: inv.includedMinutes })),
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'How calls ended' }), ranked(st.outcomes, { empty: 'No finished calls this month.' }))),
    h('h2', { class: 'sub', text: 'Assistants' }),
    h('div', { class: 'panel' },
      table([
        { label: 'Kind of call', cell: (a) => h('strong', { text: a.label }) },
        { label: 'Type', cell: (a) => tag(a.category === 'promotional' ? 'warn' : a.category === 'inbound' ? 'info' : '', a.category === 'promotional' ? 'Sales, needs consent' : a.category === 'inbound' ? 'Answers calls' : 'Reminder') },
        { label: 'On the voice engine', cell: (a) => (!a.provisioned ? tag('warn', 'Not set up') : a.simulated ? tag('simulated', 'Simulated') : tag('live', 'Live')) },
        { label: 'Blanks to fill', cell: (a) => a.vars.join(', ') || 'none' },
        { label: '', cell: (a) => (a.category === 'inbound' ? null : h('button', { class: 'btn small quiet', type: 'button', text: 'Place a call', onclick: (e) => { e.stopPropagation(); placeCallDialog({ agents: [a], send: (body) => api('POST', '/api/v1/calls', body, as(id)) }); } })) },
        { label: '', cell: (a) => h('button', { class: 'btn small quiet', type: 'button', text: 'Read script', onclick: async (e) => { e.stopPropagation(); try { const r = await api('GET', `/api/v1/agents/${a.key}/preview`, undefined, as(id)); dialog(a.label, [h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Opening line' }), h('pre', { class: 'code', text: r.spec.welcome })), h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Instructions' }), h('pre', { class: 'code', text: r.spec.systemPrompt }))]); } catch (ex) { fail(ex); } } }) },
      ], ag.agents),
      h('div', { style: 'margin-top:16px' }, h('button', { class: 'btn small', type: 'button', text: 'Update assistants', onclick: provision }), h('span', { class: 'muted', style: 'margin-left:12px', text: 'Sends the latest script and business facts to the voice engine.' }))),
    h('h2', { class: 'sub', text: 'Account' }),
    h('div', { class: 'panel' }, h('dl', { class: 'kv' },
      h('dt', { text: 'Client ID' }), h('dd', { text: c.id }),
      h('dt', { text: 'API key' }), h('dd', { text: c.hasApiKey ? `ends in ${c.apiKeyHint}` : 'none' }),
      h('dt', { text: 'Voice engine' }), h('dd', { text: words(c.engine) }),
      h('dt', { text: 'Contact' }), h('dd', { text: [c.contact, c.phone, c.email].filter(Boolean).join(', ') || 'not set' }),
      h('dt', { text: 'GSTIN' }), h('dd', { text: c.gstin ? `${c.gstin} (state ${c.stateCode})` : 'unregistered' }),
      h('dt', { text: 'DLT registration' }), h('dd', { text: c.dlt?.entityId ? `${c.dlt.entityId}, header ${c.dlt.promoHeader || 'not set'}` : 'not set, sales calls are blocked in production' }),
      h('dt', { text: 'Call results sent to' }), h('dd', { text: c.webhookUrl || 'not set' }))),
  ];
}

// ---------------------------------------------------------------- calls
async function openCall(c, after) {
  try {
    const { call } = await api('GET', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}`, undefined, as(c.clientId));
    const handled = h('button', { class: 'btn small', type: 'button', text: 'Mark as handled', onclick: async () => { try { await api('POST', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}/followup`, {}, as(c.clientId)); d.close(); toast('Marked as handled'); after?.(); } catch (e) { fail(e); } } });
    const d = dialog(`${aLabel(call.agentKey)}, ${when(call.endedAt || call.at)}`, [
      call.followUp === 'open' ? h('div', { class: 'notice' }, h('strong', { text: `${call.followUpReason || 'Callback needed'}. ` }), 'This caller is waiting for someone to ring back.') : null,
      h('dl', { class: 'kv' }, h('dt', { text: 'Number' }), h('dd', { text: call.customer || 'not captured' }), h('dt', { text: 'Name given' }), h('dd', { text: call.name || 'none' }),
        h('dt', { text: 'Result' }), h('dd', {}, tag(call.status === 'failed' ? 'failed' : call.outcome || call.status), call.failureReason ? ` ${words(call.failureReason)}` : ''),
        h('dt', { text: 'Length' }), h('dd', { text: dur(call.seconds) }), h('dt', { text: 'Lead score' }), h('dd', { text: call.score == null ? 'none' : `${call.score} of 100` }),
        h('dt', { text: 'Summary' }), h('dd', { text: call.summary || 'none' })),
      call.recordingUrl ? h('p', {}, h('a', { href: call.recordingUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Listen to the recording' })) : null,
      h('h2', { class: 'sub', style: 'margin:0', text: 'Transcript' }), transcript(call.transcript),
    ], call.followUp === 'open' ? [handled] : []);
  } catch (e) { fail(e); }
}
async function calls(filter = {}) {
  const [cl, r] = await Promise.all([api('GET', '/api/admin/clients'), api('GET', `/api/admin/calls?limit=300${filter.clientId ? `&clientId=${encodeURIComponent(filter.clientId)}` : ''}`)]);
  const names = Object.fromEntries(cl.clients.map((c) => [c.id, c.name]));
  const pick = select([['', 'All clients'], ...cl.clients.map((c) => [c.id, c.name])], filter.clientId || '');
  pick.addEventListener('change', () => app.go('calls', { clientId: pick.value }));
  return [
    head('Calls', 'The most recent 300 calls. Open one to read the transcript.', field('Client', pick)),
    h('div', { class: 'panel' }, table([
      { label: 'When', cell: (c) => when(c.endedAt || c.at) }, { label: 'Client', cell: (c) => names[c.clientId] || c.clientId }, { label: 'Kind of call', cell: (c) => aLabel(c.agentKey) },
      { label: 'Number', cell: (c) => c.customer || c.to || '' }, { label: 'Direction', cell: (c) => words(c.direction) },
      { label: 'Result', cell: (c) => tag(c.status === 'completed' ? c.outcome || 'completed' : c.status) }, { label: 'Score', r: true, cell: (c) => c.score ?? '' }, { label: 'Length', r: true, cell: (c) => (c.seconds ? dur(c.seconds) : '') },
    ], r.calls, { onRow: (c) => openCall(c, () => app.go('calls', filter)), empty: 'No calls yet. They appear here as soon as an assistant answers or places one.' })),
  ];
}

// ---------------------------------------------------------------- campaigns
async function newCampaign(list) {
  const who = select(list.map((c) => [c.id, c.name]), list[0]?.id);
  const agent = h('select', {}); const need = h('span', { class: 'hint' });
  const name = input({ required: true, placeholder: 'August GST reminders' }); const csv = h('textarea', { required: true, placeholder: 'phone,customer_name,due_date\n9829012345,Ravi,20 Aug', style: 'min-height:150px;font-family:ui-monospace,monospace;font-size:13.5px' });
  const file = input({ type: 'file', accept: '.csv,text/csv' }); const rate = input({ type: 'number', min: 1, max: 60, value: 10 }); const startNow = input({ type: 'checkbox' });
  file.addEventListener('change', async () => { if (file.files[0]) csv.value = await file.files[0].text(); });
  let agents = [];
  const showNeed = () => { const a = agents.find((x) => x.key === agent.value); need.textContent = a ? `Columns this script uses: ${['phone', ...a.vars].join(', ')}.${a.category === 'promotional' ? ' Sales call: add a consent_ref column, or log consent first.' : ''}` : ''; };
  const load = async () => { try { agents = (await api('GET', '/api/v1/agents', undefined, as(who.value))).agents.filter((a) => a.category !== 'inbound'); agent.replaceChildren(...agents.map((a) => h('option', { value: a.key, text: a.label }))); showNeed(); } catch (e) { fail(e); } };
  who.addEventListener('change', load); agent.addEventListener('change', showNeed); await load();
  const save = h('button', { class: 'btn small', type: 'submit', text: 'Create campaign' });
  const form = h('form', { class: 'form' }, h('div', { class: 'two' }, field('Client', who), field('Kind of call', agent)), need, field('Campaign name', name),
    field('Contact list (CSV)', csv, 'First row is the column names. One column must be phone, mobile or number.'), field('Or choose a CSV file', file),
    h('div', { class: 'two' }, field('Calls per minute', rate, 'Between 1 and 60.'), h('label', { style: 'display:flex;gap:10px;align-items:center;margin-top:26px' }, startNow, 'Start calling as soon as it is created')), h('div', {}, save));
  const d = dialog('New campaign', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); save.disabled = true;
    try { const r = await api('POST', '/api/v1/campaigns', { name: name.value.trim(), agent: agent.value, csv: csv.value, rate_per_min: Number(rate.value), start: startNow.checked }, as(who.value)); d.close(); toast(`Campaign created with ${r.campaign.total} contacts${r.campaign.invalid ? `, ${r.campaign.invalid} bad numbers skipped` : ''}.`); app.go('campaigns'); }
    catch (ex) { fail(ex); save.disabled = false; }
  });
}
async function openCampaign(c) {
  try {
    const r = await api('GET', `/api/v1/campaigns/${c.id}?limit=500`, undefined, as(c.clientId)); const k = r.campaign, s = k.stats;
    const act = (action, label, danger) => h('button', { class: 'btn small' + (danger ? ' danger' : ''), type: 'button', text: label, onclick: async () => { try { await api('POST', `/api/v1/campaigns/${k.id}/${action}`, {}, as(k.clientId)); d.close(); toast(`Campaign ${action === 'start' ? 'started' : action === 'pause' ? 'paused' : 'cancelled'}`); app.go('campaigns'); } catch (e) { fail(e); } } });
    const d = dialog(k.name, [
      kpis([{ label: 'Status', value: tag(k.status) }, { label: 'Contacts', value: num(s.total) }, { label: 'Reached', value: num(s.done || 0), note: `${s.connectRate}%` }, { label: 'Still to call', value: num(s.pending) }, { label: 'Blocked by rules', value: num(s.blocked || 0) }]),
      h('h2', { class: 'sub', style: 'margin:0', text: 'Results' }), ranked(s.outcomes, { empty: 'No calls finished yet.' }),
      h('h2', { class: 'sub', style: 'margin:0', text: 'Contacts' }),
      table([{ label: 'Number', cell: (x) => x.to }, { label: 'Status', cell: (x) => tag(x.status) }, { label: 'Tries', r: true, cell: (x) => x.attempts }, { label: 'Result', cell: (x) => words(x.outcome || x.lastCode || '') }], r.contacts),
    ], [k.status === 'draft' || k.status === 'paused' ? act('start', 'Start calling') : null, k.status === 'running' ? act('pause', 'Pause') : null, ['draft', 'running', 'paused'].includes(k.status) ? act('cancel', 'Cancel campaign', true) : null].filter(Boolean));
  } catch (e) { fail(e); }
}
async function campaigns() {
  const [cl, r] = await Promise.all([api('GET', '/api/admin/clients'), api('GET', '/api/admin/campaigns')]);
  const names = Object.fromEntries(cl.clients.map((c) => [c.id, c.name]));
  return [
    head('Campaigns', 'Upload a list and the assistant calls it, inside permitted hours, at the pace you set.', h('button', { class: 'btn small', type: 'button', text: 'New campaign', onclick: () => newCampaign(cl.clients.filter((c) => c.status === 'active' || c.status === 'trial')) })),
    h('div', { class: 'panel' }, table([
      { label: 'Campaign', cell: (c) => h('strong', { text: c.name }) }, { label: 'Client', cell: (c) => names[c.clientId] || c.clientId }, { label: 'Kind of call', cell: (c) => aLabel(c.agentKey) },
      { label: 'Status', cell: (c) => tag(c.status) }, { label: 'Contacts', r: true, cell: (c) => num(c.total) }, { label: 'Pace', r: true, cell: (c) => `${c.ratePerMin} a minute` }, { label: 'Created', cell: (c) => when(c.createdAt) },
    ], r.campaigns, { onRow: openCampaign, empty: 'No campaigns yet. Create one to send reminders or follow-ups to a list.' })),
  ];
}

// ---------------------------------------------------------------- billing
async function billing() {
  const p = await api('GET', `/api/admin/invoices?month=${month}`);
  const drafts = p.invoices.filter((i) => i.status === 'draft' && i.subtotal > 0).length;
  const issue = () => confirmDo(`Issue invoices for ${monthName(month)}?`, `${drafts} client${drafts === 1 ? '' : 's'} will get a numbered tax invoice. An issued invoice cannot be changed afterwards.`, 'Issue invoices', async () => { const r = await api('POST', '/api/admin/invoices/finalize', { month, force: true }); toast(`${r.invoices.filter((i) => i.number && !i.alreadyFinalized).length} invoices issued.`); app.go('billing'); });
  return [
    head('Billing', `${monthName(p.month)}. Invoices are issued automatically on the 1st for the month before.`, monthPick(() => app.go('billing')), drafts ? h('button', { class: 'btn small', type: 'button', text: 'Issue invoices', onclick: issue }) : null),
    kpis([{ label: 'Billed, with GST', value: inr(p.billed) }, { label: 'Monthly recurring revenue', value: inr(p.mrr) }, { label: 'Awaiting payment', value: inr(p.outstanding) }, { label: 'Profit', value: inr(p.monthlyProfit), note: `${num(p.minutes, 1)} minutes` }]),
    h('div', { class: 'panel' }, table([
      { label: 'Client', cell: (i) => [h('strong', { text: i.client }), h('div', { class: 'muted', text: i.number || 'not issued yet' })] },
      { label: 'Plan', cell: (i) => i.tier + (i.trial ? ' (trial)' : '') }, { label: 'Minutes', r: true, cell: (i) => `${num(i.minutes, 1)} of ${num(i.includedMinutes)}` },
      { label: 'Plan fee', r: true, cell: (i) => inr(i.lineItems.base) }, { label: 'Extra minutes', r: true, cell: (i) => inr(i.lineItems.overage) }, { label: 'Setup', r: true, cell: (i) => inr(i.lineItems.setup) },
      { label: 'GST', r: true, cell: (i) => [inr(i.gst), h('div', { class: 'muted', text: i.taxType })] }, { label: 'Total', r: true, cell: (i) => h('strong', { text: inr(i.total) }) },
      { label: 'Margin', r: true, cell: (i) => (i.economics?.lowMargin ? tag('warn', `${i.economics.marginPct}% low`) : `${i.economics?.marginPct ?? 0}%`) },
      { label: 'Status', cell: (i) => tag(i.status) },
      { label: '', cell: (i) => h('div', { class: 'row-actions' }, h('a', { class: 'btn small quiet', href: i.url, target: '_blank', rel: 'noopener', text: 'Open invoice' }),
        i.status === 'issued' ? h('button', { class: 'btn small', type: 'button', text: 'Mark paid', onclick: () => { const ref = input({ placeholder: 'UTR or cheque number' }); const d = dialog(`Mark ${i.number} as paid`, field('Payment reference', ref), [h('button', { class: 'btn small', type: 'button', text: 'Mark paid', onclick: async () => { try { await api('POST', `/api/admin/invoices/${i.clientId}/${i.month}/paid`, { ref: ref.value.trim(), method: 'manual' }); d.close(); toast('Marked paid'); app.go('billing'); } catch (e) { fail(e); } } })]); } }) : null) },
    ], p.invoices, { empty: 'No clients to bill for this month.' })),
  ];
}

// ---------------------------------------------------------------- enquiries + activity
async function enquiries() {
  const r = await api('GET', '/api/admin/site-leads');
  return [head('Website enquiries', 'People who asked for a demo. Each one agreed to be contacted.'), h('div', { class: 'panel' }, table([
    { label: 'When', cell: (l) => when(l.at) }, { label: 'Name', cell: (l) => h('strong', { text: l.name }) }, { label: 'Mobile', cell: (l) => l.phone }, { label: 'Business', cell: (l) => l.business || '' }, { label: 'Type of business', cell: (l) => (l.vertical ? vLabel(l.vertical) : '') },
  ], r.leads, { empty: 'No enquiries yet. They arrive from the form on your website.' }))];
}
async function activity() {
  const r = await api('GET', '/api/admin/audit?limit=200');
  return [head('Activity log', 'Who changed what. Kept for client disputes and data-protection audits.'), h('div', { class: 'panel' }, table([
    { label: 'When', cell: (a) => when(a.at) }, { label: 'Who', cell: (a) => words(a.actor) }, { label: 'Action', cell: (a) => words(a.action.replace(/\./g, ' ')) }, { label: 'On', cell: (a) => a.target || '' },
  ], r.audit, { empty: 'Nothing recorded yet.' }))];
}

// ---------------------------------------------------------------- boot
function start(o) {
  month = o.month;
  app = shell({ name: 'Reseller console', note: 'AI voice assistant', storage: STORE, nav: [
    { id: 'overview', label: 'Overview', view: overview }, { id: 'clients', label: 'Clients', view: clients }, { id: 'client', label: 'Client', hidden: true, view: clientView },
    { id: 'calls', label: 'Calls', view: calls }, { id: 'campaigns', label: 'Campaigns', view: campaigns }, { id: 'billing', label: 'Billing', view: billing },
    { id: 'enquiries', label: 'Website enquiries', view: enquiries }, { id: 'activity', label: 'Activity log', view: activity },
  ] });
}
const check = async (key) => { sessionStorage.setItem(STORE, key); try { const [o, c] = await Promise.all([api('GET', '/api/admin/overview'), api('GET', '/api/admin/catalog')]); cat = c; return o; } catch (e) { sessionStorage.removeItem(STORE); throw e; } };
const ask = () => gate({ title: 'Reseller console', lead: 'Sign in with the admin key from your server settings.', label: 'Admin key', hint: 'This is INTERNAL_API_KEY. It stays in this browser tab only.', storage: STORE, check, onIn: start });
if (sessionStorage.getItem(STORE)) check(sessionStorage.getItem(STORE)).then(start).catch(ask); else ask();

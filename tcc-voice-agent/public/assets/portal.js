// Client portal: what a business sees about its own assistant. Tenant-scoped by its API key.
import { h, client, gate, shell, head, kpis, table, tag, meter, columns, ranked, dialog, confirmDo, toast, fail, field, input, select, transcript, inr, num, dur, when, day, words, monthName, placeCallDialog } from '/assets/ui.js';

const STORE = 'tcc_client_key';
const api = client(() => sessionStorage.getItem(STORE));
let me = null, app = null;
const aLabel = (k) => me.agents.find((a) => a.key === k)?.label || words(k);
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
const hour = (n) => (n === 12 ? '12 noon' : n < 12 ? `${n} am` : `${n - 12} pm`);

async function overview() {
  const [s, fu] = await Promise.all([api('GET', '/api/v1/stats'), api('GET', '/api/v1/followups')]);
  const inv = s.invoice;
  return [
    head(`Namaste, ${me.client.contact || me.client.name}`, `${monthName(s.month)} so far.`),
    me.client.status === 'paused' ? h('div', { class: 'notice bad' }, h('strong', { text: 'Outgoing calls are paused on your account. ' }), 'Contact us to resume.') : null,
    me.client.status === 'trial' ? h('div', { class: 'notice ok' }, h('strong', { text: 'You are on a free trial. ' }), `It includes ${num(inv.includedMinutes)} minutes of calls.`) : null,
    kpis([
      { label: 'Calls handled', value: num(s.completed), note: `${num(s.failed)} not answered` },
      { label: 'Answer rate', value: s.connectRate == null ? 'No outgoing calls yet' : `${s.connectRate}%`, quiet: s.connectRate == null, note: s.connectRate == null ? '' : 'of calls we placed' },
      { label: 'Average call', value: s.completed ? dur(s.avgSeconds) : 'No calls yet', quiet: !s.completed, note: s.completed ? 'minutes : seconds' : '' },
      { label: 'Hot leads', value: num(s.hotLeads), note: `${num(s.leads)} leads in all` },
      { label: 'Waiting for a callback', value: num(fu.followups.length) },
      { label: 'Rating from callers', value: s.csat == null ? 'No ratings yet' : `${s.csat} / 5`, quiet: s.csat == null },
    ]),
    h('h2', { class: 'sub', text: 'People to call back' }),
    h('div', { class: 'panel' }, table([
      { label: 'Call ended', cell: (c) => when(c.endedAt || c.at) }, { label: 'Number', cell: (c) => h('strong', { text: c.customer || '' }) }, { label: 'Name', cell: (c) => c.name || '' },
      { label: 'Why', cell: (c) => tag(c.needsHuman ? 'needs_human' : c.followUpReason === 'Message taken' ? 'message' : 'hot_lead', c.followUpReason || 'Callback') }, { label: 'What they said', cell: (c) => c.summary || '' },
    ], fu.followups, { onRow: (c) => openCall(c, () => app.go('overview')), empty: 'Nobody is waiting. When a caller asks for a person, is unhappy, or is ready to buy, they are listed here until you mark them called back.' })),
    h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Minutes used this month' }), meter({ value: inv.minutes, limit: inv.includedMinutes }),
        h('p', { class: 'muted', style: 'margin-top:12px', text: `${inv.tier} plan. Extra minutes cost ${inr(inv.overageRate)} each.` })),
      h('section', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'How calls ended' }), ranked(s.outcomes, { empty: 'No finished calls this month.' }))),
    h('h2', { class: 'sub', text: 'Calls per day' }),
    h('div', { class: 'panel' }, columns(s.byDay)),
  ];
}

async function openCall(c, after) {
  try {
    const { call } = await api('GET', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}`);
    const called = h('button', { class: 'btn small', type: 'button', text: 'Mark as called back', onclick: async () => { try { await api('POST', `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}/followup`, {}); d.close(); toast('Marked as called back'); after?.(); } catch (e) { fail(e); } } });
    const d = dialog(`${aLabel(call.agentKey)}, ${when(call.endedAt || call.at)}`, [
      call.followUp === 'open' ? h('div', { class: 'notice' }, h('strong', { text: `${call.followUpReason || 'Callback needed'}. ` }), 'This caller is waiting for someone to ring back.') : null,
      h('dl', { class: 'kv' }, h('dt', { text: 'Number' }), h('dd', { text: call.customer || 'not captured' }), h('dt', { text: 'Name given' }), h('dd', { text: call.name || 'none' }),
        h('dt', { text: 'Result' }), h('dd', {}, tag(call.status === 'failed' ? 'failed' : call.outcome || call.status)), h('dt', { text: 'Length' }), h('dd', { text: dur(call.seconds) }), h('dt', { text: 'Summary' }), h('dd', { text: call.summary || 'none' })),
      call.recordingUrl ? h('p', {}, h('a', { href: call.recordingUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Listen to the recording' })) : null,
      h('h2', { class: 'sub', style: 'margin:0', text: 'Transcript' }), transcript(call.transcript),
    ], [call.customer ? h('button', { class: 'btn small danger', type: 'button', text: 'Never call this number again', onclick: () => block(call.customer) }) : null, call.followUp === 'open' ? called : null].filter(Boolean));
  } catch (e) { fail(e); }
}
async function calls() {
  const r = await api('GET', '/api/v1/calls?limit=300');
  const outgoing = me.agents.filter((a) => a.category !== 'inbound');
  const place = h('button', { class: 'btn', type: 'button', text: 'Place a call', onclick: () => placeCallDialog({ agents: outgoing, send: (body) => api('POST', '/api/v1/calls', body), onPlaced: () => app.go('calls') }) });
  return [head('Calls', 'Your most recent 300 calls. Open one to read what was said.', outgoing.length ? place : null), h('div', { class: 'panel' }, table([
    { label: 'When', cell: (c) => when(c.endedAt || c.at) }, { label: 'Kind of call', cell: (c) => aLabel(c.agentKey) }, { label: 'Number', cell: (c) => c.customer || c.to || '' }, { label: 'Name', cell: (c) => c.name || '' },
    { label: 'Result', cell: (c) => tag(c.status === 'completed' ? c.outcome || 'completed' : c.status) }, { label: 'Length', r: true, cell: (c) => (c.seconds ? dur(c.seconds) : '') },
  ], r.calls, { onRow: (c) => openCall(c, () => app.go('calls')), empty: 'No calls yet. They appear here as soon as your assistant answers or places one.' }))];
}

async function leads() {
  const r = await api('GET', '/api/v1/leads?limit=300');
  return [head('Leads', 'People who called, or were called, and showed interest. Newest first.'), h('div', { class: 'panel' }, table([
    { label: 'Last call', cell: (l) => when(l.at) }, { label: 'Name', cell: (l) => h('strong', { text: l.name || 'Not given' }) }, { label: 'Number', cell: (l) => l.number },
    { label: 'Interest', cell: (l) => tag(l.temperature) }, { label: 'Calls', r: true, cell: (l) => l.calls }, { label: 'What they wanted', cell: (l) => l.summary || '' },
  ], r.leads, { empty: 'No leads yet. Callers who ask about your services are listed here.' }))];
}

function newCampaign() {
  const out = me.agents.filter((a) => a.category !== 'inbound');
  const agent = select(out.map((a) => [a.key, a.label]), out[0]?.key); const need = h('span', { class: 'hint' });
  const name = input({ required: true, placeholder: 'Appointment reminders, this week' }); const csv = h('textarea', { required: true, placeholder: 'phone,customer_name\n9829012345,Meena', style: 'min-height:150px;font-family:ui-monospace,monospace;font-size:13.5px' });
  const file = input({ type: 'file', accept: '.csv,text/csv' }); const rate = input({ type: 'number', min: 1, max: 60, value: 10 }); const startNow = input({ type: 'checkbox' });
  file.addEventListener('change', async () => { if (file.files[0]) csv.value = await file.files[0].text(); });
  const showNeed = () => { const a = out.find((x) => x.key === agent.value); need.textContent = a ? `Columns this script uses: ${['phone', ...a.vars].join(', ')}.${a.category === 'promotional' ? ' This is a sales call: add a consent_ref column with your record of each person\'s permission.' : ''}` : ''; };
  agent.addEventListener('change', showNeed); showNeed();
  const save = h('button', { class: 'btn small', type: 'submit', text: 'Create campaign' });
  const form = h('form', { class: 'form' }, field('Kind of call', agent), need, field('Campaign name', name), field('Contact list (CSV)', csv, 'First row is the column names. One column must be phone, mobile or number.'), field('Or choose a CSV file', file),
    h('div', { class: 'two' }, field('Calls per minute', rate, 'Between 1 and 60.'), h('label', { style: 'display:flex;gap:10px;align-items:center;margin-top:26px' }, startNow, 'Start calling as soon as it is created')), h('div', {}, save));
  const d = dialog('New campaign', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); save.disabled = true;
    try { const r = await api('POST', '/api/v1/campaigns', { name: name.value.trim(), agent: agent.value, csv: csv.value, rate_per_min: Number(rate.value), start: startNow.checked }); d.close(); toast(`Campaign created with ${r.campaign.total} contacts${r.campaign.invalid ? `, ${r.campaign.invalid} bad numbers skipped` : ''}.`); app.go('campaigns'); }
    catch (ex) { fail(ex); save.disabled = false; }
  });
}
async function openCampaign(c) {
  try {
    const r = await api('GET', `/api/v1/campaigns/${c.id}?limit=500`); const k = r.campaign, s = k.stats;
    const act = (action, label, danger) => h('button', { class: 'btn small' + (danger ? ' danger' : ''), type: 'button', text: label, onclick: async () => { try { await api('POST', `/api/v1/campaigns/${k.id}/${action}`, {}); d.close(); toast(`Campaign ${action === 'start' ? 'started' : action === 'pause' ? 'paused' : 'cancelled'}`); app.go('campaigns'); } catch (e) { fail(e); } } });
    const d = dialog(k.name, [
      kpis([{ label: 'Status', value: tag(k.status) }, { label: 'Contacts', value: num(s.total) }, { label: 'Reached', value: num(s.done || 0), note: `${s.connectRate}%` }, { label: 'Still to call', value: num(s.pending) }, { label: 'Blocked by rules', value: num(s.blocked || 0) }]),
      h('h2', { class: 'sub', style: 'margin:0', text: 'Results' }), ranked(s.outcomes, { empty: 'No calls finished yet.' }),
      h('h2', { class: 'sub', style: 'margin:0', text: 'Contacts' }),
      table([{ label: 'Number', cell: (x) => x.to }, { label: 'Status', cell: (x) => tag(x.status) }, { label: 'Tries', r: true, cell: (x) => x.attempts }, { label: 'Result', cell: (x) => words(x.outcome || x.lastCode || '') }], r.contacts),
    ], [k.status === 'draft' || k.status === 'paused' ? act('start', 'Start calling') : null, k.status === 'running' ? act('pause', 'Pause') : null, ['draft', 'running', 'paused'].includes(k.status) ? act('cancel', 'Cancel campaign', true) : null].filter(Boolean));
  } catch (e) { fail(e); }
}
async function campaigns() {
  const r = await api('GET', '/api/v1/campaigns');
  return [
    head('Campaigns', `Upload a list and your assistant calls it between ${hour(me.window.start)} and ${hour(me.window.end)}, at the pace you set.`, h('button', { class: 'btn small', type: 'button', text: 'New campaign', onclick: newCampaign })),
    h('div', { class: 'panel' }, table([
      { label: 'Campaign', cell: (c) => h('strong', { text: c.name }) }, { label: 'Kind of call', cell: (c) => aLabel(c.agentKey) }, { label: 'Status', cell: (c) => tag(c.status) },
      { label: 'Contacts', r: true, cell: (c) => num(c.total) }, { label: 'Created', cell: (c) => when(c.createdAt) },
    ], r.campaigns, { onRow: openCampaign, empty: 'No campaigns yet. Create one to send reminders or follow-ups to a list.' })),
  ];
}

async function invoices() {
  const r = await api('GET', '/api/v1/invoices'); const c = r.current;
  return [
    head('Invoices', 'One GST invoice a month, issued on the 1st for the month before.'),
    h('h2', { class: 'sub', style: 'margin-top:0', text: `${monthName(c.month)}, so far` }),
    h('div', { class: 'panel' }, h('dl', { class: 'kv' },
      h('dt', { text: 'Plan' }), h('dd', { text: `${c.tier}${c.trial ? ' (free trial)' : ''}, ${inr(c.lineItems.base)}` }),
      h('dt', { text: 'Minutes' }), h('dd', { text: `${num(c.minutes, 1)} used of ${num(c.includedMinutes)} included` }),
      h('dt', { text: 'Extra minutes' }), h('dd', { text: c.overageMinutes ? `${num(c.overageMinutes, 1)} at ${inr(c.overageRate)} = ${inr(c.lineItems.overage)}` : 'none' }),
      c.lineItems.setup ? h('dt', { text: 'One-time setup' }) : null, c.lineItems.setup ? h('dd', { text: inr(c.lineItems.setup) }) : null,
      h('dt', { text: `GST (${c.taxType})` }), h('dd', { text: inr(c.gst) }), h('dt', { text: 'Estimated total' }), h('dd', {}, h('strong', { text: inr(c.total) })))),
    h('h2', { class: 'sub', text: 'Issued invoices' }),
    h('div', { class: 'panel' }, table([
      { label: 'Invoice', cell: (i) => h('strong', { text: i.number }) }, { label: 'For', cell: (i) => monthName(i.month) }, { label: 'Issued', cell: (i) => day(i.issuedAt) }, { label: 'Due', cell: (i) => day(i.dueAt) },
      { label: 'Total', r: true, cell: (i) => inr(i.total) }, { label: 'Status', cell: (i) => tag(i.status) },
      { label: '', cell: (i) => h('div', { class: 'row-actions' }, h('a', { class: 'btn small quiet', href: i.url, target: '_blank', rel: 'noopener', text: 'Open invoice' }), i.paymentLink && i.status !== 'paid' ? h('a', { class: 'btn small', href: i.paymentLink, target: '_blank', rel: 'noopener noreferrer', text: 'Pay now' }) : null) },
    ], r.invoices, { empty: 'No invoices issued yet. Your first one arrives on the 1st of next month.' })),
  ];
}

async function facts() {
  const p = me.client.profile || {};
  const f = { name: input({ value: p.businessName || '' }), persona: input({ value: p.persona || '' }), language: select(['hinglish', 'hindi', 'english'], p.language || 'hinglish'), hours: input({ value: p.hours || '' }), city: input({ value: p.city || '' }), address: input({ value: p.address || '' }),
    website: input({ value: p.website || '' }), esc: input({ value: p.escalationPhone || '', type: 'tel' }), services: h('textarea', { value: (p.services || []).join('\n') }), faqs: h('textarea', { value: (p.faqs || []).map((x) => `${x.q} | ${x.a}`).join('\n'), style: 'min-height:140px' }), policy: h('textarea', { value: p.policy || '' }) };
  const save = h('button', { class: 'btn', type: 'submit', text: 'Save changes' });
  const form = h('form', { class: 'form panel' },
    h('div', { class: 'two' }, field('Business name, as the assistant says it', f.name), field('Assistant\'s name', f.persona)),
    h('div', { class: 'three' }, field('Language', f.language), field('Opening hours', f.hours), field('City', f.city)),
    h('div', { class: 'two' }, field('Address', f.address), field('Website', f.website)),
    field('Number to give when a caller wants a person', f.esc),
    field('Services, one per line', f.services),
    field('Common questions, one per line', f.faqs, 'Write each as: question | answer. The assistant answers only from what is written here.'),
    field('Policies the assistant may state', f.policy, 'Refunds, cancellations, fees you are happy to quote.'),
    h('div', {}, save));
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); save.disabled = true;
    try {
      const r = await api('PATCH', '/api/v1/me/profile', { businessName: f.name.value.trim(), persona: f.persona.value.trim(), language: f.language.value, hours: f.hours.value.trim(), city: f.city.value.trim(), address: f.address.value.trim(), website: f.website.value.trim(), escalationPhone: f.esc.value.trim(), services: lines(f.services.value), policy: f.policy.value.trim(),
        faqs: lines(f.faqs.value).map((l) => { const [q, ...a] = l.split('|'); return { q: q.trim(), a: a.join('|').trim() }; }).filter((x) => x.q && x.a) });
      me.client = r.client; toast('Saved. We will apply it to your assistant shortly.');
    } catch (ex) { fail(ex); }
    save.disabled = false;
  });
  return [head('What your assistant knows', 'Keep this current. The assistant will not make up an answer; if it is not here, it offers a callback.'), form];
}

function block(number) {
  confirmDo('Never call this number again?', `${number} will be blocked for all outgoing calls from your assistant.`, 'Block number', async () => { await api('POST', '/api/v1/optout', { number, reason: 'manual' }); toast('Number blocked'); }, true);
}
async function doNotCall() {
  const r = await api('GET', '/api/v1/suppression?limit=1000');
  const n = input({ type: 'tel', placeholder: '98290 12345', required: true }); const add = h('button', { class: 'btn small', type: 'submit', text: 'Block number' });
  const form = h('form', { class: 'tools', style: 'display:flex;gap:12px;align-items:end' }, field('Mobile number', n), add);
  form.addEventListener('submit', async (e) => { e.preventDefault(); add.disabled = true; try { await api('POST', '/api/v1/optout', { number: n.value, reason: 'manual' }); toast('Number blocked'); app.go('dnc'); } catch (ex) { fail(ex); add.disabled = false; } });
  const pn = input({ type: 'tel', placeholder: '98290 12345' });
  const priv = async (kind) => { if (!pn.value.trim()) return pn.focus(); try { if (kind === 'export') { const x = await api('POST', '/api/v1/privacy/export', { number: pn.value }); dialog('Everything held about this number', h('pre', { class: 'code', text: JSON.stringify(x.data, null, 2) })); } else confirmDo('Erase everything about this number?', 'Call records, transcripts, lead details and consent records are deleted for good. The do-not-call entry is kept so the number is never called again.', 'Erase data', async () => { const x = await api('POST', '/api/v1/privacy/erase', { number: pn.value }); toast(`Erased ${x.erased.calls} calls and ${x.erased.leads} lead records.`); }, true); } catch (ex) { fail(ex); } };
  return [
    head('Do not call', 'Numbers your assistant will never dial. Anyone who says "stop calling" on a call is added here automatically.', form),
    h('div', { class: 'panel' }, table([{ label: 'Number', cell: (s) => s.number }, { label: 'Why', cell: (s) => words(s.reason) }, { label: 'Blocked on', cell: (s) => day(s.at) }, { label: 'Until', cell: (s) => day(s.until) }], r.suppression, { empty: 'No blocked numbers yet.' })),
    h('h2', { class: 'sub', text: 'A customer\'s data request' }),
    h('div', { class: 'panel' }, h('p', { class: 'muted', style: 'margin-bottom:12px', text: 'If someone asks what you hold about them, or asks you to delete it, do it here.' }),
      h('div', { style: 'display:flex;flex-wrap:wrap;gap:12px;align-items:end' }, field('Their mobile number', pn), h('button', { class: 'btn small quiet', type: 'button', text: 'Show their data', onclick: () => priv('export') }), h('button', { class: 'btn small danger', type: 'button', text: 'Erase their data', onclick: () => priv('erase') }))),
  ];
}

async function connect() {
  const base = location.origin;
  const example = `curl -X POST ${base}/api/v1/calls \\\n  -H "x-api-key: YOUR_API_KEY" -H "content-type: application/json" \\\n  -d '{"agent":"${me.agents.find((a) => a.category === 'service')?.key || 'appointment'}","to_number":"+9198XXXXXXXX","variables":{"customer_name":"Meena"}}'`;
  return [
    head('Connect your software', 'Place calls and receive results from your own CRM, billing or booking system.'),
    h('div', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Place a call' }), h('pre', { class: 'code', text: example }),
      h('p', { class: 'muted', style: 'margin-top:12px', text: 'A call the rules do not allow is refused with a reason code, such as OUTSIDE_WINDOW, SUPPRESSED or NO_CONSENT. Nothing is dialled.' })),
    h('div', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Kinds of call on your plan' }), table([
      { label: 'Use this name', cell: (a) => h('code', { text: a.key }) }, { label: 'What it does', cell: (a) => a.label }, { label: 'Blanks to send in "variables"', cell: (a) => a.vars.join(', ') || 'none' }, { label: 'Needs consent', cell: (a) => (a.category === 'promotional' ? 'Yes' : 'No') },
    ], me.agents.filter((a) => a.category !== 'inbound'))),
    h('div', { class: 'panel' }, h('h2', { class: 'sub', style: 'margin-top:0', text: 'Receive results' }),
      h('p', { text: me.client.webhookUrl ? `After every call we send a signed message to ${me.client.webhookUrl}.` : 'Ask us to add your https address and we will send a signed message after every call.' }),
      h('p', { class: 'muted', style: 'margin-top:8px', text: 'Each message carries the header X-TCC-Signature: sha256=HMAC(your signing secret, body). Check it before trusting the message.' })),
  ];
}

function start(data) {
  me = data;
  app = shell({ name: me.client.name, note: 'AI voice assistant', storage: STORE, nav: [
    { id: 'overview', label: 'Overview', view: overview }, { id: 'calls', label: 'Calls', view: calls }, { id: 'leads', label: 'Leads', view: leads }, { id: 'campaigns', label: 'Campaigns', view: campaigns },
    { id: 'facts', label: 'What it knows', view: facts }, { id: 'dnc', label: 'Do not call', view: doNotCall }, { id: 'invoices', label: 'Invoices', view: invoices }, { id: 'connect', label: 'Connect your software', view: connect },
  ] });
}
const check = async (key) => { sessionStorage.setItem(STORE, key); try { return await api('GET', '/api/v1/me'); } catch (e) { sessionStorage.removeItem(STORE); throw e; } };
const ask = () => gate({ title: 'Client portal', lead: 'See every call your AI assistant has handled.', label: 'Your API key', hint: 'It starts with tcck_ and was given to you when your account was set up.', storage: STORE, check, onIn: start });
if (sessionStorage.getItem(STORE)) check(sessionStorage.getItem(STORE)).then(start).catch(ask); else ask();

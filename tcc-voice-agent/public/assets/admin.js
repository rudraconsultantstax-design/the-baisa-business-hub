// Reseller console: every client, every call, what is there to sell with, and month-end billing.
import { h, icon, button, client, gate, shell, head, section, kpis, table, tag, meter, columns, ranked, blank, slip, chips, dialog, sheet, menu, confirmDo, toast, fail, flag, copy, field, input, select, inr, num, when, day, longDay, words, monthName,
  placeCallDialog, signedOut, keyOf, keepKey, dropKey, KEY_GONE, istDay, istMonth, webLink, parseFaqs, faqProblem, campaignTiming, campaignTag, pausedWhy, campaignNeeds, campaignProblem, campaignCreated, contactTag, contactResult, blanksOf,
  phone, PHONE_HELP, wantsRingBack, wantsRing, doneWord, blockedWhy, LIST_HELP, LIST_FILES, atTime, bookedLine, followKind, listFrom, listToSend, PERMISSION, focusAgain, nextId } from '/assets/ui.js';
import { moreFacts, leftOutNotice, sampleNotice, nameFits, USUAL_VOICE } from '/assets/facts.js';
import { setupPage, setupLeft } from '/assets/setup.js';
import { practiceScreen } from '/assets/practice.js';
import { diaryScreen, closedTime, hoursNotice } from '/assets/diary.js';
import { reportScreen } from '/assets/report.js';
import { deliveriesPanel, newSecretButton } from '/assets/deliveries.js';
import { longList } from '/assets/lists.js';
import { reach, reachButtons, mayRing, numberOf, spaced, since, waHref, whoCell, markHandled, callFilter, callCols, callRow, callDay, callSub, callActs, callStory, callNotices, leadsPage } from '/assets/people.js';
import { todayKpis, versus, alertsPanel } from '/assets/figures.js';

const STORE = 'tcc_admin_key', SEEN = 'tcc_admin_enquiries_seen'; // SEEN: when the newest enquiry that was looked at in this browser came in
// Once signed in, a key the server stops accepting sends every page and every button back to the sign-in gate.
let signedIn = false;
const api = client(() => keyOf(STORE), { onUnauthorized: () => signedIn && signedOut(STORE) });
const as = (id) => ({ 'x-client-id': id });
const SIDES = { us: 'in this console', client: 'by the client, in their portal' }; // who marked a follow-up, as the reseller sees it
const logFile = (body) => api('POST', '/api/admin/downloads', body);
let cat = null, month = null, app = null;
const vLabel = (k) => cat.verticals.find((v) => v.key === k)?.label || words(k);
const aLabel = (k) => cat.agents.find((a) => a.key === k)?.label || words(k);
const tierName = (k) => cat.tiers.find((t) => t.key === k)?.name || words(k);
const count = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);
const monthBox = (onChange) => { const i = input({ type: 'month', value: month, 'aria-label': 'Month' }); i.addEventListener('change', () => { if (i.value) { month = i.value; onChange(); } }); return i; };
const monthPick = (onChange) => field('Month', monthBox(onChange));
const monthBefore = (m) => { const [y, k] = m.split('-').map(Number); return k === 1 ? `${y - 1}-12` : `${y}-${String(k - 1).padStart(2, '0')}`; };
const NOT_LIVE = 'This assistant is not set up on the voice engine yet. Open the client, press "Set up assistants", then try again.';
// A change to a client's business details that did not reach the voice engine leaves the account marked
// (assistantsNeedUpdate) until an update goes through. Shown wherever the client is listed.
const BEHIND = 'Assistants need updating';
const behindTag = (c) => (c.assistantsNeedUpdate ? h('div', { class: 'a-under' }, tag('warn', BEHIND)) : null);
// A GSTIN saved for a client that cannot be right (the server says which fault, in gstinWarning) holds back that
// client's invoices until it is corrected or cleared. Marked wherever the client is listed; the sentence itself
// is on the client's page and with the month's drafts.
const gstinTag = (c) => (c.gstinWarning ? h('div', { class: 'a-under' }, tag('warn', 'GSTIN needs correcting')) : null);
const STANDS = { active: 'Paying', trial: 'On trial', paused: 'Paused', churned: 'Closed' }; // a client's status, as this console says it
const statusTag = (c) => (c.internal && c.status === 'active' ? tag('', 'Your own') : tag(c.status, STANDS[c.status]));

// The list of clients is asked for again on every page; the search window makes do with one that is a minute old.
let known = { at: 0, list: [] };
async function allClients(old = 0) {
  if (!known.at || Date.now() - known.at > old) known = { list: (await api('GET', '/api/admin/clients')).clients, at: Date.now() };
  return known.list;
}
// One client's page, at one of its parts (see clientView).
const part = {};
const openClient = (id, at) => { if (at) part[id] = at; return app.go('client', id); };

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
  const sales = /^The number for sales calls: ([\s\S]+)$/.exec(m); if (sales) return flag(f.salesNumber, sales[1]);
  const tel = /^phone \([^)]*\): ([\s\S]+)$/.exec(m);
  if (tel) return flag(f.phone, tel[1]);
  return false;
}

// ---- how many are waiting, beside the names of the pages ----
const fresh = (leads) => { const seen = localStorage.getItem(SEEN) || ''; return leads.filter((l) => l.at > seen); };
async function counts() {
  try {
    const [c, l] = await Promise.all([api('GET', '/api/admin/calls?followUp=open&limit=1'), api('GET', '/api/admin/site-leads')]);
    app.badge('calls', c.total); app.badge('enquiries', fresh(l.leads).length);
  } catch { /* the pages themselves say what is wrong */ }
}

// ---------------------------------------------------------------- overview
// The invoices of the two months before `m` that were issued and not paid. Working out a month takes the server a
// moment, so the answer is kept for some minutes, or until something is done on the Billing page.
let unpaidKept = null;
async function unpaidBefore(m) {
  if (unpaidKept?.m === m && Date.now() - unpaidKept.at < 300000) return unpaidKept.list;
  const list = [];
  try { for (let k = monthBefore(m), i = 0; i < 2; k = monthBefore(k), i++) list.push(...(await api('GET', `/api/admin/invoices?month=${k}`)).invoices.filter((x) => x.status === 'issued')); } catch { return []; }
  unpaidKept = { m, at: Date.now(), list };
  return list;
}
// The server's sentences are shown whole: the first as the headline, the others under it.
const sentences = (s) => { const [, first, rest] = /^([\s\S]{12,}?[.!?])\s+(?=[A-Z])([\s\S]+)$/.exec(String(s)) || [null, String(s), '']; return { title: first.replace(/\.$/, ''), text: rest }; };
const RANK = { bad: 0, warn: 1, soon: 2, info: 3 }; // `warn` (marigold) is for people who are waiting, and for nothing else
const need = (i) => h('li', { class: `a-need ${i.kind}` }, h('span', { class: 'a-pic' }, icon(i.icon || (i.kind === 'info' ? 'info' : 'alert'), 20)), h('div', { class: 'a-say' }, h('strong', { text: i.title }), i.text ? h('p', { text: i.text }) : null), i.act ? button(i.act[0], { kind: 'quiet', onclick: i.act[1] }) : null);

// Everything that is waiting for the reseller, as one list: what it is, and the button that deals with it.
function needsNow(o, leads, { setup, unpaid = [] }) {
  const t = o.totals.today, out = [], put = (kind, title, text, act, pic) => out.push({ kind, title, text, act, icon: pic });
  const newest = o.followUps[0], back = t.toCallBack, check = t.toCheck, fromNew = fresh(leads);
  if (back + check) put('warn', back ? `${count(back, 'call is', 'calls are')} waiting for your team` : `${count(check, 'call')} to check`, [back && check ? `And ${count(check, 'call')} to check.` : '', newest ? `The newest: ${newest.name || newest.customer || newest.to || 'no number'}, for ${newest.clientName}.` : ''].filter(Boolean).join(' '), ['See who', () => app.go('calls', { followUp: true })], 'phone');
  if (fromNew.length) put('warn', count(fromNew.length, 'new website enquiry', 'new website enquiries'), fromNew.slice(0, 3).map((l) => [l.name, l.business].filter(Boolean).join(' of ')).join(', ') + (fromNew.length > 3 ? ` and ${num(fromNew.length - 3)} more` : ''), ['Open enquiries', () => app.go('enquiries')], 'inbox');
  // What the server says has to be put right before it can be relied on (no invoice can be issued yet, a do-not-call
  // expiry is switched on, invoice numbering is on hold).
  for (const n of Array.isArray(o.notices) ? o.notices : []) { const s = sentences(n); put('bad', s.title, s.text, /SELLER_GSTIN/.test(n) ? ['Open setup', () => app.go('setup')] : /invoice/i.test(n) ? ['Open billing', () => app.go('billing')] : /Update assistants/.test(n) ? ['Open clients', () => app.go('clients')] : null); }
  const due = [...o.clients.filter((c) => c.invoiceStatus === 'issued').map((c) => ({ client: c.name, month: o.month, total: c.total })), ...unpaid];
  if (due.length) put('soon', `${count(due.length, 'invoice is', 'invoices are')} not paid yet: ${inr(due.reduce((s, i) => s + i.total, 0))}`, due.slice(0, 3).map((i) => `${i.client}, ${monthName(i.month)}, ${inr(i.total)}`).join('; ') + (due.length > 3 ? `; and ${num(due.length - 3)} more` : ''), ['Open billing', () => { month = due.at(-1).month; app.go('billing'); }], 'receipt');
  for (const c of o.clients) {
    const open = (at) => ['Open client', () => openClient(c.id, at)], used = `${num(c.minutes, 1)} of ${num(c.includedMinutes)} minutes`, on = c.status === 'active' || c.status === 'trial', full = on && c.includedMinutes > 0 && c.minutes >= c.includedMinutes, near = on && !full && c.usagePct >= 80;
    if (c.status === 'trial' && full) put('bad', `${c.name}: the free trial is used up`, `${used}. Outgoing calls are held back until the account moves to a paid plan.`, open('billing'), 'clock');
    else if (c.status === 'trial' && near) put('soon', `${c.name}: the free trial is nearly used up`, `${used}. A good moment to talk about a plan.`, open('billing'), 'clock');
    else if (full) put('soon', `${c.name}: all minutes of the plan are used`, `${used} this month. Each further minute costs extra, so a bigger plan may suit them better.`, open('billing'), 'chart');
    else if (near) put('info', `${c.name}: ${Math.floor(c.usagePct)}% of the minutes are used`, `${used} this month.`, open('billing'), 'chart');
    if (c.assistantsNeedUpdate) put('soon', `${c.name}: the assistants need updating`, 'What they say on calls is behind the client\'s details, or behind this service.', open('assistants'), 'headset');
    if (c.gstinWarning) put('bad', `${c.name}: the GSTIN needs correcting`, 'No invoice is issued for this client until then.', open('billing'), 'receipt');
  }
  const dry = Object.values(o.engines);
  if (dry.length && dry.every((s) => s !== 'live')) put('info', 'Calls are being simulated', 'No voice engine is connected yet, so nothing is dialled and nobody is charged. Add an engine key and turn off dry run to go live.', setup ? null : ['Open setup', () => app.go('setup')], 'info');
  if (setup) put('info', setup.title, setup.text, ['See what is left', () => app.go('setup')], 'gear');
  return out.sort((a, b) => (a.icon === 'phone' ? -1 : b.icon === 'phone' ? 1 : RANK[a.kind] - RANK[b.kind]));
}
const ALL_WAITING = 'Callers who ask for a person, hot leads, unhappy customers, calls that leave something to do, people who may have asked not to be called and requests about personal data are listed here until someone marks them handled.';
// One person who is waiting, as the phone message it is. Once somebody has pressed Call or WhatsApp, what is left to do
// is to say so, and that button becomes the main one.
const urgent = (c) => /\burgent|emergency/i.test(c.followUpReason || '');
function message(c, after) {
  const n = numberOf(c), ring = wantsRingBack(c), can = ring && mayRing(c), acts = h('div', { class: 'slipacts' });
  const draw = (rung) => acts.replaceChildren(...(can ? reachButtons(c, { kind: rung || !wantsRing(c) ? 'quiet' : '', onpress: () => setTimeout(() => draw(true)) }) : []),
    button(doneWord(c), { icon: 'check', size: '', kind: rung ? 'green' : 'quiet', onclick: () => handled(c, after) }), button('What was said', { size: '', kind: can || !ring ? 'plain' : '', onclick: () => openCall(c, after) }));
  draw(false);
  return slip({ title: c.name || spaced(n) || 'Number not captured', at: since(c.endedAt || c.at), actions: [acts], rows: [['For', c.clientName], ['Number', c.name && n ? h('span', { class: 'no', text: spaced(n) }) : null], ['Wants', c.summary], ['Why', c.followUpReason || 'Callback needed'],
    ['To do', c.doNotCall ? 'Do not ring back: this number is on the do-not-call list.' : followKind(c) === 'to_do' ? 'Do what was agreed, or ring if anything is unclear.' : ring && !can && n ? 'Listen to the call before anyone rings: this person may have asked not to be called any more.' : null]] });
}

async function overview() {
  const few = matchMedia('(max-width:860px)').matches ? 4 : 6; // rows of the list before "Show more"
  const later = { setup: setupLeft(api), unpaid: unpaidBefore(istMonth()) };
  const [o, { leads }, shown] = await Promise.all([api('GET', '/api/admin/overview'), api('GET', '/api/admin/site-leads'), month === istMonth() ? null : api('GET', `/api/admin/overview?month=${month}`)]);
  const again = () => app.go('overview'), t = o.totals.today, people = [...o.followUps].sort((a, b) => urgent(b) - urgent(a) || wantsRingBack(b) - wantsRingBack(a)).slice(0, 2);
  app.badge('calls', t.toCallBack + t.toCheck); app.badge('enquiries', fresh(leads).length);
  // The set-up check asks the voice service and the older invoices are worked out anew. Both are waited for a moment
  // only: what comes later is put into the list when it is there.
  const got = {}, list = h('div'); let all = false, drawn = false;
  const draw = () => {
    const rows = needsNow(o, leads, got), hidden = all ? 0 : Math.max(0, rows.length - few);
    list.replaceChildren(rows.length ? h('ul', { class: 'a-needs' }, rows.slice(0, rows.length - hidden).map(need)) : blank({ icon: 'check', title: 'Nothing needs you right now', text: ALL_WAITING }),
      hidden ? button(`Show ${num(hidden)} more`, { kind: 'plain', onclick: () => { all = true; draw(); list.querySelectorAll('.a-need')[few]?.querySelector('button')?.focus(); } }) : '');
  };
  for (const [k, p] of Object.entries(later)) p.then((v) => { got[k] = v || undefined; if (drawn) draw(); });
  await Promise.race([Promise.all(Object.values(later)), new Promise((r) => setTimeout(r, 700))]);
  draw(); drawn = true;
  const figures = h('div', {}, monthFigures(shown || o)), title = h('h2', { text: monthTitle(month) });
  const otherMonth = async () => { figures.setAttribute('aria-busy', 'true'); const m = month; try { const n = await api('GET', `/api/admin/overview?month=${m}`); if (m === month) { figures.replaceChildren(...monthFigures(n)); title.textContent = monthTitle(m); } } catch (e) { fail(e); } figures.removeAttribute('aria-busy'); };
  return [
    head('Overview', `${longDay(istDay())}. Your clients and your own account together.`, button('Show a prospect', { icon: 'eye', kind: 'quiet', onclick: () => document.getElementById('prospect').scrollIntoView() }), button('Add client', { icon: 'plus', onclick: () => addClient() })),
    h('div', { class: people.length ? 'a-desk' : '' },
      h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'Needs you now' }), list),
      people.length ? h('section', { class: 'a-waiting slips', 'aria-label': 'Waiting for your team' }, people.map((c) => message(c, again)), t.toCallBack + t.toCheck > people.length ? button(`See all ${num(t.toCallBack + t.toCheck)}`, { kind: 'plain', onclick: () => app.go('calls', { followUp: true }) }) : null) : null),
    ...todayKpis(t).map((n) => { n.classList.remove('first'); return n; }),
    h('div', { class: 'sechead' }, title, h('div', { class: 'field a-monthpick' }, monthBox(otherMonth))), figures,
    ...prospect(),
    h('details', { class: 'a-folded' }, h('summary', { text: `Last alerts to your team${o.recentAlerts?.length ? ` (${num(o.recentAlerts.length)})` : ''}` }), alertsPanel(o.recentAlerts, aLabel)[1]),
    // Nothing to act on while one copy runs, so it is a note at the foot and not a warning at the top.
    o.storage === 'file' ? h('p', { class: 'muted a-foot', text: 'Everything is stored in files on this server. That is fine as long as one copy of this service runs. For more than one, use a Postgres database (DATABASE_URL).' }) : null,
  ];
}
const monthTitle = (m) => `${monthName(m)}${m === istMonth() ? ' so far' : ''}`;
function monthFigures(o) {
  const t = o.totals, b = t.before;
  return [
    // Calls and minutes are everybody's, the own account included. What clients are billed for is said beside them.
    h('div', { class: 'a-four' }, kpis([
      { label: 'Paying clients', value: num(t.active), note: t.trial ? `${num(t.trial)} on trial` : 'none on trial' },
      { label: 'Plan fees a month', value: inr(t.mrr), note: `${inr(t.arr)} a year` },
      { label: 'Profit this month', value: inr(t.monthlyProfit), note: 'before your own overheads' },
      { label: 'Awaiting payment', value: inr(t.outstanding), note: 'on issued invoices' },
      { label: 'Calls answered', value: num(t.completed), note: versus(t.completed, b, 'answered') || `${num(t.calls)} of them for clients` },
      { label: 'Minutes on calls', value: num(t.minutesLogged, 1), note: versus(t.minutesLogged, b, 'minutes') || `${num(t.minutes, 1)} of them for clients` },
      { label: 'Hot leads', value: num(t.hotLeads), note: versus(t.hotLeads, b, 'hotLeads') },
      { label: 'Did not connect', value: num(t.failed), note: t.unconfirmed ? `and ${num(t.unconfirmed)} not confirmed` : '' },
    ])),
    h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'Calls per day' }), columns(t.byDay, { month: o.month })),
      h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'How calls ended' }), ranked(t.outcomes, { empty: 'No finished calls this month.' }))),
    section('Clients', '', button('All clients', { kind: 'quiet', onclick: () => app.go('clients') })),
    !o.clients.length ? noClients() : h('div', { class: 'panel a-tight a-few' }, table([
      { label: 'Client', main: true, cell: (c) => [h('strong', { text: c.name }), h('div', { class: 'muted', text: c.internal ? 'Your own account' : vLabel(c.vertical) }), behindTag(c), gstinTag(c)] },
      { label: 'Plan', cell: (c) => tierName(c.tier) },
      { label: 'Status', cell: statusTag },
      { label: 'Calls', r: true, cell: (c) => num(c.calls) },
      { label: 'Minutes used', cell: (c) => (c.includedMinutes ? meter({ value: c.minutes, limit: c.includedMinutes, mini: true }) : num(c.minutes, 1)) },
      { label: 'Bill', r: true, cell: (c) => (c.internal ? '' : inr(c.total)) },
      { label: 'Margin', r: true, cell: (c) => (c.internal || c.marginPct == null ? '' : c.lowMargin ? tag('warn', `${c.marginPct}% low`) : `${c.marginPct}%`) },
    ], o.clients, { onRow: (c) => openClient(c.id), page: 8 })),
  ];
}
const noClients = () => h('div', { class: 'panel' }, blank({ icon: 'building', title: 'No clients yet', text: 'Add your first client to start. It takes three short steps, and a free trial costs them nothing.', actions: [button('Add client', { icon: 'plus', onclick: () => addClient() })] }));

// ---- something to show a business that has not bought yet ----
function prospect() {
  const site = location.origin, example = `${site}/portal/example`, copyLink = (url) => button('Copy link', { icon: 'copy', kind: 'quiet', onclick: () => copy(url) });
  const row = (pic, title, text, ...acts) => h('li', { class: 'a-need a-plainly' }, h('span', { class: 'a-pic' }, icon(pic, 20)), h('div', { class: 'a-say' }, h('strong', { text: title }), h('p', { text })), h('div', { class: 'row-actions' }, acts));
  const say = `Namaste! This is how an AI receptionist would look after your phone: it answers every call, takes messages and books appointments.\n\nThe example of a dental clinic, with its calls and its diary:\n${example}\n\nMore about it, with prices:\n${site}/`;
  return [
    h('div', { class: 'sechead', id: 'prospect' }, h('div', {}, h('h2', { text: 'Show a prospect' }), h('p', { text: 'Three things that explain the service better than words.' })), h('div', { class: 'row-actions' }, button('Copy a WhatsApp message', { icon: 'chat', kind: 'quiet', onclick: () => copy(say) }))),
    h('div', { class: 'panel' }, h('ul', { class: 'a-needs' },
      row('eye', 'The example portal', 'What a client sees every day, filled with made-up calls. Nobody has to sign in, and nothing in it can be changed.', h('a', { class: 'btn small quiet', href: example, target: '_blank', rel: 'noopener', text: 'Open' }), copyLink(example)),
      row('globe', 'Your website', 'What it does, what it costs, and the form that sends you an enquiry.', h('a', { class: 'btn small quiet', href: `${site}/`, target: '_blank', rel: 'noopener', text: 'Open' }), copyLink(`${site}/`)),
      row('headset', 'A practice call', 'Let them talk to the assistant in this browser, on your laptop or phone. Best with a client of the same trade.', button('Start one', { kind: 'quiet', onclick: () => app.go('practice') })))),
  ];
}

// ---------------------------------------------------------------- clients
// Three short steps: who it is, what they pay, what the assistant says. `from` fills in what an enquiry already told.
function addClient(from = {}) {
  const radios = (name, options, value) => { const all = options.map(([v, title, ...text]) => { const r = input({ type: 'radio', name, value: v, checked: v === value }); return { r, node: h('label', { class: 'a-pick' }, r, h('span', {}, h('strong', { text: title }), text.filter(Boolean).map((t) => h('small', { text: t })))) }; }); return { node: (label, cls = '') => h('fieldset', { class: `a-picks ${cls}` }, h('legend', { text: label }), all.map((a) => a.node)), get value() { return all.find((a) => a.r.checked)?.r.value; } }; };
  const trades = cat.verticals.map((v) => [v.key, v.label]), engines = Object.entries(cat.engines);
  const f = {
    name: input({ required: true, maxlength: 80, autocomplete: 'off', value: from.name || '' }), vertical: select(trades, trades.some(([k]) => k === from.vertical) ? from.vertical : 'ca_tax'), city: input({ autocomplete: 'off' }),
    contact: input({ autocomplete: 'off', value: from.contact || '' }), phone: input({ type: 'tel', autocomplete: 'off', value: from.phone || '' }), email: input({ type: 'email', autocomplete: 'off' }), gstin: input({ maxlength: 15, autocomplete: 'off' }),
    tier: radios('tier', cat.tiers.map((t) => [t.key, t.name, `${inr(t.monthly)} a month`, `${num(t.includedMinutes)} minutes, then ${inr(t.overagePerMin)} a minute`, t.agentLimit >= 90 ? 'Every kind of call' : `Up to ${t.agentLimit} kinds of call`, `${inr(t.setup)} once for setting up`]), cat.tiers.some((t) => t.key === from.tier) ? from.tier : 'reception'),
    status: radios('status', [['trial', 'Free trial', `${num(cat.trialMinutes)} minutes in all. Nothing is billed.`], ['active', 'Paying from today', 'The plan fee of this month is billed.']], 'trial'),
    language: select(cat.languages, 'hinglish'), persona: input({ autocomplete: 'off', maxlength: 30 }), hours: input({ autocomplete: 'off', maxlength: 160, placeholder: 'Mon-Sat 10am-7pm' }), place: input({ autocomplete: 'off', maxlength: 240 }), esc: input({ type: 'tel', autocomplete: 'off' }),
    engine: select(engines.map(([k, s]) => [k, `${words(k)} (${s === 'live' ? 'connected' : 'not connected'})`]), engines[0]?.[0]),
  };
  const state = statePicker(f.gstin, ''), line = h('p', { class: 'a-line' });
  const trade = () => { const v = cat.verticals.find((x) => x.key === f.vertical.value); f.persona.placeholder = v?.persona || ''; line.textContent = v?.sample?.line || ''; line.parentElement.hidden = !v?.sample?.line; };
  const steps = [
    ['Business', [field('Business name', f.name), h('div', { class: 'two' }, field('Type of business', f.vertical, 'Decides the script, vocabulary and legal rules.'), field('City', f.city)), h('div', { class: 'two' }, field('Contact person', f.contact), field('Phone', f.phone)), field('Email', f.email)]],
    ['Plan', [f.tier.node('Plan', 'a-plans'), h('p', { class: 'muted', text: `Prices are before GST. A plan runs for at least ${num(cat.minTermMonths)} months.` }), f.status.node('Start as'), h('div', { class: 'two' }, field('GSTIN', f.gstin, 'Optional. Leave blank if the client is not registered for GST.'), state.field)]],
    ['Assistant', [h('p', { class: 'muted', text: 'All of this can wait: what is left empty is filled with samples of the trade, and can be completed later under Business details.' }), h('div', { class: 'two' }, field('Language', f.language), field('Name of the assistant', f.persona, 'Empty: the usual name for this trade.')), h('div', { class: 'two' }, field('Opening hours', f.hours), field('Number where a person can be reached', f.esc)), field('Address that callers are told', f.place), engines.length > 1 ? field('Voice engine', f.engine) : null,
      h('div', { class: 'field' }, h('span', { class: 'lab', text: 'How such an assistant opens a call' }), line)]],
  ];
  const id = `add-${Date.now().toString(36)}`, bar = h('ol', { class: 'a-wiz' }, steps.map(([t]) => h('li', { text: t }))), panes = steps.map(([t, nodes]) => h('div', { class: 'form', role: 'group', 'aria-label': t }, nodes));
  const back = button('Back', { kind: 'quiet', onclick: () => show(at - 1) }), next = h('button', { class: 'btn small', type: 'submit', form: id });
  let at = 0, voice = ''; // the voice is only asked about when the name does not go with the usual one of the trade
  for (const el of [f.persona, f.vertical]) el.addEventListener('change', () => { voice = ''; });
  const show = (n, focus = true) => {
    at = n; panes.forEach((p, i) => { p.hidden = i !== n; }); [...bar.children].forEach((li, i) => { li.className = i < n ? 'was' : ''; if (i === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current'); });
    back.hidden = !n; next.textContent = n < steps.length - 1 ? 'Continue' : 'Add client'; if (focus) panes[n].querySelector('input,select')?.focus();
  };
  const ok = [
    () => { f.name.value = f.name.value.trim(); if (!f.name.value) return !flag(f.name, 'Write the name of the business.'); if (f.phone.value.trim() && !phone(f.phone.value)) return !flag(f.phone, PHONE_HELP); if (!f.email.checkValidity()) return !flag(f.email, 'That is not a complete e-mail address.'); return true; },
    () => gstinOk(f.gstin),
    () => !f.esc.value.trim() || !!phone(f.esc.value) || !flag(f.esc, PHONE_HELP),
  ];
  const form = h('form', { id, novalidate: true }, bar, panes);
  const d = dialog('Add a client', form, [back, next]);
  f.vertical.addEventListener('change', trade); trade(); show(0);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!ok[at]()) return;
    if (at < steps.length - 1) return show(at + 1);
    if (!(f.engine.value === 'bolna' && cat.fixedVoice) && !nameFits(f.persona.value, voice || USUAL_VOICE[f.vertical.value], voice, (v) => { voice = v || ''; form.requestSubmit(); })) return;
    next.disabled = back.disabled = true; next.textContent = 'Adding the client';
    // Only what was written down is sent: an empty box would wipe the sample of the trade that stands in for it.
    const profile = Object.fromEntries(Object.entries({ persona: f.persona, hours: f.hours, address: f.place, escalationPhone: f.esc }).map(([k, el]) => [k, el.value.trim()]).filter(([, v]) => v));
    const t = (el) => el.value.trim() || undefined, name = f.name.value;
    try {
      const r = await api('POST', '/api/admin/clients', { name, vertical: f.vertical.value, tier: f.tier.value, engine: f.engine.value || undefined, status: f.status.value, contact: t(f.contact), phone: t(f.phone), email: t(f.email),
        gstin: t(f.gstin), stateCode: state.value() || undefined, profile: { businessName: name, city: f.city.value.trim(), language: f.language.value, ...(voice ? { voice } : {}), ...profile } });
      d.close(); part[r.client.id] = 'overview'; await app.go('client', r.client.id); showKeys(r, `${r.client.name} is added`, { fresh: true });
    } catch (ex) {
      next.disabled = back.disabled = false; show(at, false);
      // The box a problem is about may be on an earlier step.
      if (clientProblem(ex, f)) { show(panes.findIndex((p) => p.querySelector('[aria-invalid]')), false); form.querySelector('[aria-invalid]')?.focus(); } else fail(ex);
    }
  });
}
// What to send the client together with its key. It is only copied, never sent: who gets a key is for a person to decide.
function keyMessage(c, key, lang) {
  const who = String(c.contact || '').trim(), url = `${location.origin}/portal`;
  return lang === 'hi'
    ? `नमस्ते${who ? ` ${who} जी` : ''},\n\n${c.name} के AI receptionist का portal तैयार है। हर call, हर message और हर appointment यहाँ देखें:\n${url}\n\nआपकी key: ${key}\n\nयह link अपने फ़ोन पर खोलें, key डालें और "Keep me signed in on this device" पर tick करें। key किसी और को न दें: जिसके पास key है, वह आपकी calls देख सकता है।`
    : `Namaste${who ? ` ${who}` : ''},\n\nYour portal for the AI receptionist of ${c.name} is ready. See every call, every message and every appointment here:\n${url}\n\nYour key: ${key}\n\nOpen the link on your phone, enter the key and tick "Keep me signed in on this device". Please do not pass the key on: whoever has it can see your calls.`;
}
function showKeys(r, title, { fresh: isNew = false, c = r.client } = {}) {
  const secret = (label, value, text, hint) => { const pre = h('pre', { class: 'secret', text: value }); return h('div', { class: 'field' }, h('span', { class: 'lab', text: label }), pre, hint ? h('span', { class: 'hint', text: hint }) : null, h('div', {}, button(text, { icon: 'copy', kind: 'quiet', onclick: () => copy(value, pre) }))); };
  const lang = select([['en', 'English'], ['hi', 'हिन्दी']], 'en'), text = h('pre', { class: 'code a-msg' }), write = () => { text.textContent = keyMessage(c, r.apiKey, lang.value); };
  lang.addEventListener('change', write); write();
  const good = r.provisioned?.filter((p) => p.action !== 'error') || [], bad = r.provisioned?.filter((p) => p.action === 'error') || [], to = (at, run) => () => { d.close(); run ? run() : openClient(c.id, at); };
  const d = dialog(title, [
    h('div', { class: 'notice', style: 'margin:0' }, h('strong', { text: 'Save the key now. ' }), 'It is shown once and cannot be recovered, only replaced.'),
    secret('API key (the client signs in to the portal with this)', r.apiKey, 'Copy API key'),
    c.internal ? null : h('div', { class: 'field' }, h('div', { class: 'sechead first' }, h('h3', { text: 'Message for the client' }), chips(lang, 'Language of the message')), text,
      h('div', { class: 'row-actions' }, button('Copy the message', { icon: 'copy', onclick: () => copy(text.textContent, text) }), waHref(c.phone) ? h('a', { class: 'btn small quiet', href: waHref(c.phone), target: '_blank', rel: 'noopener noreferrer' }, icon('chat', 18), 'Open their WhatsApp chat') : null),
      h('span', { class: 'hint', text: 'It holds the key, so send it to the owner only. Nothing is sent from here.' })),
    isNew ? h('section', {}, h('h3', { text: 'What to do next' }), h('ul', { class: 'a-needs' }, [
      ['book', 'Write down what is true for this business', 'Prices, hours and answers. Until then callers are told samples of the trade.', 'Open details', to('details')],
      ['headset', 'Hear it once yourself', 'A practice call in this browser costs nothing.', 'Practice call', to('', () => app.go('practice', c))],
      ['phone', 'Connect a phone number', 'From then on the assistant answers it.', 'Phone number', to('phone')],
    ].map(([pic, t, p, b, run]) => need({ kind: 'plainly', icon: pic, title: t, text: p, act: [b, run] })))) : null,
    good.length ? h('p', { class: 'muted', text: `Assistants set up: ${good.map((p) => aLabel(p.key)).join(', ')}.` }) : r.provisioned?.length ? h('p', { class: 'muted', text: 'Assistants set up: none.' }) : null,
    bad.length ? h('div', { class: 'notice bad', style: 'margin:0', text: `Could not set up: ${bad.map((p) => `${aLabel(p.key)} (${p.error})`).join('; ')}` }) : null,
    r.eventSecret ? h('details', {}, h('summary', { text: 'For the client\'s own software: the event signing secret' }), secret('Event signing secret (for the client\'s own systems)', r.eventSecret, 'Copy secret', 'Also shown only once. Needed when call results are sent to another system.')) : null,
  ], [button('Done', { onclick: () => d.close() })]);
}

const GROUPS = [['', 'All', () => true], ['active', 'Paying', (c) => c.status === 'active' && !c.internal], ['trial', 'On trial', (c) => c.status === 'trial'], ['paused', 'Paused', (c) => c.status === 'paused'], ['churned', 'Closed', (c) => c.status === 'churned']];
const digits = (s) => String(s || '').replace(/\D/g, '');
const clientMatches = (c, q) => { const w = q.trim().toLowerCase(), n = digits(q); return !w || [c.name, c.id, c.contact, c.email, c.profile?.city, vLabel(c.vertical)].some((x) => String(x || '').toLowerCase().includes(w)) || (n.length > 2 && [c.phone, c.phoneLine?.number, c.fromNumber].some((x) => digits(x).includes(n))); };
async function clients() {
  const [all, o] = await Promise.all([allClients(), api('GET', '/api/admin/overview')]);
  const use = Object.fromEntries(o.clients.map((c) => [c.id, c])), box = input({ type: 'search', autocomplete: 'off', placeholder: 'Name, city or number' }), list = h('div');
  const some = GROUPS.map(([k, label, is]) => [k, `${label} (${num(all.filter(is).length)})`, all.filter(is).length]).filter(([k, , n]) => !k || n), pick = select(some.map(([k, l]) => [k, l]), '');
  const draw = () => {
    const rows = all.filter(GROUPS.find(([k]) => k === pick.value)[2]).filter((c) => clientMatches(c, box.value));
    list.replaceChildren(table([
      { label: 'Client', main: true, cell: (c) => [h('strong', { text: c.name }), h('div', { class: 'muted', text: `${c.internal ? 'Your own account' : vLabel(c.vertical)}${c.profile?.city ? `, ${c.profile.city}` : ''}` }), behindTag(c), gstinTag(c)] },
      { label: 'Status', cell: statusTag },
      { label: 'Plan', cell: (c) => tierName(c.tier) },
      { label: 'Minutes used', cell: (c) => (use[c.id]?.includedMinutes ? meter({ value: use[c.id].minutes, limit: use[c.id].includedMinutes, mini: true }) : num(use[c.id]?.minutes, 1)) },
      { label: 'Its number', cell: (c) => { const n = c.phoneLine?.number || c.whatsappLine?.number || c.fromNumber; return h('span', { class: n ? 'no' : 'no muted', text: n || 'None yet' }); } },
      { label: 'Contact', cell: (c) => (c.contact || c.phone ? h('div', { class: 'who-row' }, h('div', {}, c.contact || null, c.phone ? h('div', { class: 'no', text: c.phone }) : null), reach(c.phone)) : '') },
    ], rows, { onRow: (c) => openClient(c.id), empty: 'No client fits that. Try a part of the name, the city or the number.' }));
  };
  pick.addEventListener('change', draw); let wait; box.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(draw, 120); }); draw();
  return [
    h('div', { class: 'oneline' }, head('Clients', 'Every business you run an assistant for.', button('Add client', { icon: 'plus', onclick: () => addClient() }))),
    !all.length ? noClients() : h('div', { class: 'panel plainlist' }, h('div', { class: 'listbar' }, all.length > 5 ? field('Search', box) : null, some.length > 2 ? h('div', { class: 'choose' }, chips(pick, 'Which clients')) : null), h('div', { class: 'panel a-tight' }, list)),
  ];
}

// `at` is the part of the form that is wanted: 'account', 'billing', 'connect' or 'facts'.
function editClient(c, done, at = '') {
  const p = c.profile || {};
  const f = {
    name: input({ value: c.name, required: true }), tier: select(cat.tiers.map((t) => [t.key, t.name]), c.tier), status: select(Object.entries(STANDS), c.status),
    engine: select(Object.keys(cat.engines), c.engine), contact: input({ value: c.contact || '' }), phone: input({ value: c.phone || '', type: 'tel' }), email: input({ value: c.email || '', type: 'email' }),
    gstin: input({ value: c.gstin || '', maxlength: 15 }), address: input({ value: c.address || '' }), webhookUrl: input({ value: c.webhookUrl || '', type: 'url', placeholder: 'https://' }),
    dltEntity: input({ value: c.dlt?.entityId || '' }), dltHeader: input({ value: c.dlt?.promoHeader || '' }), salesNumber: input({ value: c.salesNumber || '', type: 'tel', placeholder: '140 123 4567' }), declared: input({ value: c.dlt?.declaredOn || '', type: 'date' }), minuteCap: input({ value: c.minuteCap ?? '', type: 'number', min: 0 }),
    setupMonth: input({ value: c.setupBilledMonth || '', type: 'month' }), monthly: input({ value: c.monthlyOverride ?? '', type: 'number', min: 0 }), overage: input({ value: c.overageOverride ?? '', type: 'number', min: 0 }),
    persona: input({ value: p.persona || '' }), spoken: input({ value: p.businessName || c.name }), site: input({ value: p.website || '' }), language: select(cat.languages, p.language || 'hinglish'), hours: input({ value: p.hours || '' }), city: input({ value: p.city || '' }), place: input({ value: p.address || '' }), esc: input({ value: p.escalationPhone || '', type: 'tel' }),
    services: h('textarea', { value: (p.services || []).join('\n') }), policy: h('textarea', { value: p.policy || '' }),
    faqs: h('textarea', { value: (p.faqs || []).map((x) => `${x.q} | ${x.a}`).join('\n') }),
  };
  const more = moreFacts(p, c.engine === 'bolna' ? { voices: cat.voices, fixedVoice: cat.fixedVoice, vertical: c.vertical } : { sharedVoice: true, vertical: c.vertical, engine: c.engine });
  const state = statePicker(f.gstin, c.stateCode || '');
  const n = (el) => (el.value === '' ? null : Number(el.value));
  // A change of plan, special price, GSTIN or state normally applies from today: months before it are still
  // invoiced with what was in force then. Ticked, the old value counts as a mistake and is forgotten.
  const mistake = input({ type: 'checkbox' });
  const id = `edit-${Date.now().toString(36)}`, save = h('button', { class: 'btn small', type: 'submit', form: id, text: 'Save changes' });
  const group = (key, title, text, ...nodes) => h('section', { class: 'form', 'data-at': key }, h('div', {}, h('h3', { text: title }), text ? h('p', { class: 'muted', text }) : null), nodes);
  const parts = [['account', 'Account'], ['billing', 'Plan and billing'], ['facts', 'What callers are told'], ['connect', 'Outgoing calls and software']];
  const form = h('form', { class: 'a-long', id },
    group('account', 'Account', '',
      h('div', { class: 'two' }, field('Business name', f.name), field('Contact person', f.contact)), h('div', { class: 'two' }, field('Phone', f.phone), field('Email', f.email)),
      field('Status', f.status, 'Paused stops all outgoing calls. Closed ends the account: no more calls, and no more sign-in to the portal. A paying client put back on trial starts a new free trial with its own minutes: this month is not billed, the months before it still are.'),
      field('Voice engine', f.engine)),
    group('billing', 'Plan and billing', '',
      h('div', { class: 'two' }, field('Plan', f.tier), field('Minute limit', f.minuteCap, 'Blank for no hard limit.')),
      h('div', { class: 'two' }, field('Custom monthly fee (₹)', f.monthly, 'Blank uses the plan price.'), field('Custom extra-minute rate (₹)', f.overage, 'Blank uses the plan\'s rate.')),
      h('div', { class: 'two' }, field('Charge setup fee in', f.setupMonth), field('Billing address', f.address)),
      h('div', { class: 'two' }, field('GSTIN', f.gstin, 'Blank if the client is not registered for GST.'), state.field),
      h('div', { class: 'field' }, h('label', { class: 'check' }, mistake, h('span', { text: 'This corrects a mistake (apply to months not yet invoiced)' })),
        h('span', { class: 'hint', text: 'For a change of plan, custom price, GSTIN or state. Left unticked, the change applies from today and earlier months are still invoiced as they were agreed. Invoices already issued never change.' }))),
    group('facts', 'What callers are told', 'The assistant says only what stands here.',
      h('div', { class: 'two' }, field('Name of the business, as the assistant says it', f.spoken, 'Usually shorter than the name on invoices.'), field('Assistant name', f.persona)),
      h('div', { class: 'two' }, field('Language', f.language), field('City', f.city)), more.voice,
      h('div', { class: 'two' }, field('Opening hours', f.hours), field('Number for a human callback', f.esc)), more.handover,
      field('Address that callers are told', f.place, 'Where people can come. The billing address above is for invoices only.'), field('Website that callers are told', f.site),
      field('Services, one per line', f.services), more.lists,
      field('Common questions, one per line', f.faqs, 'Write each as: question | answer'),
      field('Policies the assistant may state', f.policy, 'Refunds, cancellations, how to pay. It will not go beyond this.')),
    group('connect', 'Outgoing calls and software', '',
      field('Automated calls declared to the telecom company on', f.declared, 'For every kind of automated call, reminders too. Until that is done, such calls are treated as spam. Ask the company the number comes from.'),
      h('div', { class: 'two' }, field('DLT entity ID', f.dltEntity, 'The client\'s own registration. Needed for sales calls.'), field('DLT 140-series header', f.dltHeader)),
      field('Number for sales calls', f.salesNumber, 'Of the 140 series, from the client\'s telecom company. Only sales calls go out from it; reminders keep the ordinary number.'),
      field('Send call results to', f.webhookUrl, 'Optional. The client\'s own https address; each event is signed. Blank sends nothing.')));
  const jump = (key) => form.querySelector(`[data-at="${key}"]`)?.scrollIntoView({ block: 'start' });
  const d = sheet(`Edit ${c.name}`, [h('div', { class: 'a-jumps' }, parts.map(([k, label]) => button(label, { kind: 'plain', onclick: () => { jump(k); form.querySelector(`[data-at="${k}"]`).querySelector('input,select,textarea')?.focus({ preventScroll: true }); } }))), form], [button('Cancel', { kind: 'quiet', onclick: () => d.close() }), save]);
  if (at) jump(at);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = parseFaqs(f.faqs.value);
    if (q.bad) { flag(f.faqs, faqProblem(q.bad)); return; }
    const rest = more.read(); if (!rest) return;
    // The spoken name is its own: it follows the account name only as long as the two were the same, or when it is left empty.
    const said = f.spoken.value.trim(), spoken = !said || said === c.name ? f.name.value.trim() : said;
    if (!gstinOk(f.gstin)) return;
    if (!more.voiceFits(f.persona.value, () => form.requestSubmit())) return;
    save.disabled = true;
    try {
      // Phone, GSTIN, state and "send call results to" are sent even when blank: a blank box means "remove it".
      const r = await api('PATCH', `/api/admin/clients/${c.id}`, {
        name: f.name.value.trim(), tier: f.tier.value, status: f.status.value, engine: f.engine.value, contact: f.contact.value.trim(), phone: f.phone.value.trim(), email: f.email.value.trim(),
        gstin: f.gstin.value.trim(), stateCode: state.value(), address: f.address.value.trim(), webhookUrl: f.webhookUrl.value.trim(), minuteCap: n(f.minuteCap), monthlyOverride: n(f.monthly), overageOverride: n(f.overage),
        setupBilledMonth: f.setupMonth.value || null, dlt: { entityId: f.dltEntity.value.trim(), promoHeader: f.dltHeader.value.trim(), ...(f.declared.value ? { declaredOn: f.declared.value } : {}) }, salesNumber: f.salesNumber.value.trim(),
        ...(mistake.checked ? { correction: true } : {}),
        profile: { businessName: spoken, persona: f.persona.value.trim(), language: f.language.value, hours: f.hours.value.trim(), city: f.city.value.trim(), address: f.place.value.trim(), website: f.site.value.trim(), escalationPhone: f.esc.value.trim(), services: lines(f.services.value), policy: f.policy.value.trim(), faqs: q.faqs, ...rest },
      });
      d.close(); known.at = 0; done();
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
  const d = dialog(plan ? 'Saved. The plan has changed' : ['partly', 'line'].includes(r.assistants) ? 'Saved, with one step left' : behind ? 'Saved, but the assistants were not updated' : 'Saved',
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
  list.node.classList.add('a-dnc'); list.node.append(form);
  return [section('Do not call', 'Numbers this client\'s assistants never dial. Anyone who clearly asks on a call not to be called is added as soon as the call\'s result arrives.'), list.node];
}

// ---- one client's phone number, and its WhatsApp calls ----
// The numbers are in the Bolna account; here one is given to this client's receptionist, or taken back.
const bolnaNumbers = async () => { try { return await api('GET', '/api/admin/phone-numbers'); } catch (e) { fail(e); return null; } };
const usedElsewhere = (taken) => (taken.length ? h('p', { class: 'muted', text: `Used by other clients: ${taken.map((n) => `${n.number} (${n.client.name})`).join(', ')}.` }) : null);
const justSay = (title, ...body) => { const d = dialog(title, body, [button('Close', { onclick: () => d.close() })]); };
async function connectNumber(c, after) {
  const r = await bolnaNumbers(); if (!r) return;
  const free = r.numbers.filter((n) => !n.client || n.client.id === c.id), others = usedElsewhere(r.numbers.filter((n) => n.client && n.client.id !== c.id));
  if (!free.length) return justSay('No free phone number', h('p', { text: r.note || 'Every number in the Bolna account is already used by a client. Buy another one under Phone numbers in the Bolna dashboard, then come back here.' }), others);
  const pick = select(free.map((n) => [n.id, `${n.number}${n.provider ? `, ${words(n.provider)}` : ''}${n.inUse ? ' (another assistant on Bolna answers it now)' : ''}`]), free[0].id);
  confirmDo(`Connect a phone number to ${c.name}`, [h('div', { class: 'form' }, field('Phone number', pick, 'From your Bolna account. The receptionist answers it from the moment it is connected, and calls to customers go out from it.')), others], 'Connect this number',
    async () => { const done = await api('POST', `/api/admin/clients/${c.id}/phone`, { numberId: pick.value }); return () => { numberSaid(done); after(); }; }, false, 'Not now');
}
const numberSaid = (r, what = 'number') => justSay(r.dryRun ? 'Nothing was changed' : r.connected ? `The ${what} is connected` : `The ${what} is disconnected`, h('p', { text: r.note }));
// A number stays with the assistant it was given to until somebody takes it back, whatever happens to the client's account.
const numberNow = (c) => (!c.phoneLine ? ' is the number calls to customers go out from. It was entered by hand, so connect it here if the receptionist should answer it.'
  : c.engine !== 'bolna' ? ' is still answered by the assistant this client had on Bolna, which does not get changes to the details any more. Disconnect the number to stop that.'
  : c.status === 'churned' ? ' is still answered by this client\'s receptionist, although the account is closed. Disconnect the number to stop that.'
  : ` is answered by this client's receptionist. Calls to customers go out from ${c.fromNumber === c.phoneLine.number ? 'it too' : c.fromNumber || 'the number set for the whole service'}${c.salesNumber ? `, sales calls from ${c.salesNumber}` : ''}.`);
function numberPanel(c, reload) {
  const number = c.phoneLine?.number || c.fromNumber, may = c.engine === 'bolna' && c.status !== 'churned';
  return [
    h('div', { class: 'panel a-line-now' }, h('span', { class: `a-pic${c.phoneLine ? ' on' : ''}` }, icon('phone', 24)),
      h('div', { class: 'a-say' }, number ? h('p', {}, h('strong', { class: 'no a-big', text: number }), h('span', { text: numberNow(c).replace(/^ is /, 'This is ').replace('This is answered', 'It is answered').replace('This is still', 'It is still') }))
        : [h('strong', { text: 'No phone number is connected' }), h('p', { text: 'Until there is one, nobody can call this client\'s receptionist, and calls to customers go out from the number set for the whole service.' })],
      c.engine === 'bolna' ? null : h('p', { class: 'muted', text: 'This client\'s assistants run on another voice engine than Bolna. Numbers for it are connected in that engine\'s own dashboard.' })),
      h('div', { class: 'row-actions' }, c.phoneLine || !may ? null : button('Connect a number', { onclick: () => connectNumber(c, reload) }),
        number ? button('Disconnect', { kind: 'quiet', onclick: () => confirmDo(`Disconnect ${number}?`, c.phoneLine ? `Nobody will answer calls to ${number} until it is connected again. The number stays in your Bolna account and is still charged there.` : `Calls to this client's customers will no longer go out from ${number}. If one of this client's assistants on Bolna answers the number, it stops doing so.`, 'Disconnect', async () => { const r = await api('DELETE', `/api/admin/clients/${c.id}/phone`); return () => { numberSaid(r); reload(); }; }, true) }) : null)),
    whatsappPanel(c, reload, may),
  ];
}
// A WhatsApp Business number can be rung as well, free of charge for the caller. It has to be connected in the Bolna
// dashboard first; who answers it is chosen here.
const WA_READY = ['calling_enabled', 'live'];
async function connectWhatsapp(c, after) {
  const r = await bolnaNumbers(); if (!r) return;
  const all = r.whatsapp || [], free = all.filter((n) => !n.client || n.client.id === c.id), others = usedElsewhere(all.filter((n) => n.client && n.client.id !== c.id));
  if (!free.length) return justSay('No WhatsApp number to connect', h('p', { text: r.whatsappProblem || (r.dryRun ? r.note : '') || 'Connect a WhatsApp Business number under My Numbers, WhatsApp, in the Bolna dashboard first, then come back here.' }), others);
  const pick = select(free.map((n) => [n.id, `${n.number}${WA_READY.includes(n.state) ? '' : ' (calls are not switched on yet)'}${n.inUse ? ' (another assistant on Bolna answers it now)' : ''}`]), free[0].id);
  confirmDo(`Answer WhatsApp calls for ${c.name}`, [h('div', { class: 'form' }, field('WhatsApp number', pick, 'The receptionist answers WhatsApp calls to it from the moment it is connected. Messages are not affected.')), others], 'Connect this number',
    async () => { const done = await api('POST', `/api/admin/clients/${c.id}/whatsapp-calls`, { numberId: pick.value }); return () => { numberSaid(done, 'WhatsApp number'); after(); }; }, false, 'Not now');
}
function whatsappPanel(c, reload, may) {
  const n = c.whatsappLine?.number; if (!n && !may) return null;
  return h('div', { class: 'panel a-line-now' }, h('span', { class: `a-pic${n ? ' on' : ''}` }, icon('chat', 24)),
    h('div', { class: 'a-say' }, n ? h('p', {}, h('strong', { class: 'no a-big', text: n }), h('span', { text: 'WhatsApp calls to this number are answered by the receptionist. Messages are not affected.' })) : [h('strong', { text: 'WhatsApp calls' }), h('p', { text: 'If the business has a WhatsApp Business number, the receptionist can answer calls to it as well. They cost the caller nothing.' })]),
    h('div', { class: 'row-actions' }, n ? button('Disconnect', { kind: 'quiet', onclick: () => confirmDo(`Stop answering WhatsApp calls to ${n}?`, 'The receptionist does not answer them any more. Messages are not affected.', 'Disconnect', async () => { const r = await api('DELETE', `/api/admin/clients/${c.id}/whatsapp-calls`); return () => { numberSaid(r, 'WhatsApp number'); reload(); }; }, true) }) : button('Connect WhatsApp', { kind: 'quiet', onclick: () => connectWhatsapp(c, reload) })));
}

// ---- one client's page: its name and what can be done, then one part at a time ----
// Parts are drawn when they are opened, and kept until the page is drawn again.
function tabs(list, at, onOpen) {
  const uid = nextId(''), panel = h('div', { class: 'a-tabpanel', role: 'tabpanel', tabindex: -1, id: `p${uid}` }), made = {};
  const bar = h('div', { class: 'a-parts-bar', role: 'tablist', 'aria-label': 'Parts of this page' }, list.map((t) => h('button', { type: 'button', role: 'tab', id: `t${uid}-${t.id}`, 'aria-controls': `p${uid}`, onclick: () => open(t.id) }, t.label, t.todo ? h('i', { class: 'a-dot', title: 'Something is open here' }, h('span', { class: 'sr', text: 'something is open here' })) : null)));
  let turn = 0;
  async function open(id, focus = false) {
    const t = list.find((x) => x.id === id) || list[0], mine = ++turn; onOpen(t.id);
    [...bar.children].forEach((b, i) => { const on = list[i] === t; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; if (on) { if (focus) b.focus(); if (bar.isConnected) bar.scrollTo({ left: b.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2 }); } });
    panel.setAttribute('aria-labelledby', `t${uid}-${t.id}`);
    try { const v = (made[t.id] ||= t.view()); if (v instanceof Promise) panel.setAttribute('aria-busy', 'true'); const nodes = [await v].flat(Infinity).filter(Boolean); if (mine === turn) panel.replaceChildren(...nodes); }
    catch (e) { delete made[t.id]; if (mine === turn) panel.replaceChildren(h('div', { class: 'notice bad' }, h('strong', { text: 'This part could not be loaded. ' }), e.message), button('Try again', { onclick: () => open(t.id) })); }
    if (mine === turn) panel.removeAttribute('aria-busy');
  }
  bar.addEventListener('keydown', (e) => { const i = list.findIndex((_, k) => bar.children[k] === document.activeElement), to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: list.length - 1 }[e.key]; if (i < 0 || to == null) return; e.preventDefault(); open(list[(to + list.length) % list.length].id, true); });
  // Drawn off the page, the strip has no width yet: the open part is brought into view once it is there.
  requestAnimationFrame(() => requestAnimationFrame(() => { const b = bar.querySelector('[aria-selected=true]'); if (b) bar.scrollLeft = b.offsetLeft - (bar.clientWidth - b.offsetWidth) / 2; }));
  return { nodes: [bar, panel], open, start: () => open(at) };
}
const kv = (rows) => h('dl', { class: 'kv' }, rows.filter(Boolean).map(([k, v]) => [h('dt', { text: k }), h('dd', {}, v)]));
const none = (text = 'not set') => h('span', { class: 'muted', text });

async function clientView(id) {
  const [{ client: c }, st, ag] = await Promise.all([api('GET', `/api/admin/clients/${id}`), api('GET', `/api/v1/stats?month=${month}`, undefined, as(id)), api('GET', '/api/v1/agents', undefined, as(id))]);
  const inv = st.invoice, reload = () => { known.at = 0; return app.go('client', id); }, closed = c.status === 'churned', edit = (at) => editClient(c, reload, at);
  // A paused account goes back to what it was: a trial that was paused is a trial again, not a paying client.
  const resume = async () => { try { const r = await api('POST', `/api/admin/clients/${id}/resume`); toast(r.note || 'Calling resumed.'); reload(); } catch (e) { fail(e); reload(); } };
  const pause = () => confirmDo('Pause calling for this client?', 'No outgoing calls will be placed until you resume. Incoming calls are still answered by the voice engine.', 'Pause calling', async () => { await api('PATCH', `/api/admin/clients/${id}`, { status: 'paused' }); return () => { toast('Calling paused'); reload(); }; }, true);
  // The new key is shown once the question has closed, and the page behind is redrawn so that it names the new key.
  const newKey = () => confirmDo('Create a new API key?', 'The current key stops working straight away. The client must sign in again with the new one.', 'Create new key', async () => { const r = await api('POST', `/api/admin/clients/${id}/rotate-key`, {}); return () => { showKeys(r, 'New API key', { c }); reload(); }; });
  // Nothing is billed for a month in which the client was not a client (not yet, or no longer): no bill, and no allowance to measure.
  // On trial the minutes are the whole trial's, used so far, not this month's.
  const unbilled = inv.billable === false, onTrial = inv.usagePeriod ? inv.usagePeriod === 'trial' : !!inv.trial, when1 = month === istMonth() ? 'this month' : `in ${monthName(month)}`;
  // "Set up" until every assistant exists on the engine this client uses now; after that the same button updates them.
  const toSetUp = ag.agents.some((a) => !a.provisioned || a.engine !== c.engine), setUp = async (b) => { b.disabled = true; if (await provision(id)) reload(); else b.disabled = false; };
  const setUpButton = (text = toSetUp ? 'Set up assistants' : 'Update assistants') => { const b = button(text, { onclick: () => setUp(b) }); return b; };
  const place = (a) => placeCallDialog({ agents: [a], send: (body) => api('POST', '/api/v1/calls', body, as(id)), onPlaced: reload, notLive: NOT_LIVE });

  // Why the assistants need another update: the service was updated since they were set up ('version'), only the
  // questions for the engine's AI are missing ('questions'), or a change to the details did not reach the engine.
  const behind = c.assistantsNeedUpdate ? () => h('div', { class: 'notice bad' }, h('strong', { text: c.assistantsNeedUpdateWhy === 'version' ? 'The assistants are from an earlier version of this service. ' : c.assistantsNeedUpdateWhy === 'line' ? 'A number of this client may not be answered. ' : c.assistantsNeedUpdateWhy === 'questions' ? 'The voice engine\'s AI is not being asked about every call yet. ' : 'The assistants are behind this client\'s record. ' }),
    c.assistantsNeedUpdateWhy === 'version' ? 'They go on working for now, but without what is new, such as Hindi written the way the voices read it best, and the AI model an older one uses may be switched off at the engine one day. Update them soon; this notice goes when that has worked.'
      : c.assistantsNeedUpdateWhy === 'line' ? 'The receptionist was set up anew, and a number could not be passed on to it. Update the assistants to try again; this notice goes once that has worked.'
      : c.assistantsNeedUpdateWhy === 'questions' ? 'The assistants use the current details, but the questions the engine\'s AI answers after each call could not be set up. Until then a request not to be called again is looked for by rules only. Update the assistants to try again.'
        : `A change to its details${c.assistantsNeedUpdateSince ? ` on ${day(c.assistantsNeedUpdateSince)}` : ''} did not reach the voice engine, so calls still use the earlier details. Update the assistants to send the current ones; this notice goes once that has worked.`,
    h('div', { class: 'a-gap' }, setUpButton('Update assistants'))) : () => null;
  // A saved GSTIN that cannot be right: the server's sentence says which fault and what to do about it.
  const badGstin = () => (c.gstinWarning ? h('div', { class: 'notice bad' }, h('strong', { text: 'No invoice is issued for this client until its GSTIN is put right. ' }), c.gstinWarning, h('div', { class: 'a-gap' }, button('Edit billing details', { onclick: () => edit('billing') }))) : null);

  // What is left before callers get the right answers on this client's own number.
  const steps = closed ? [] : [
    [!(c.sampleFacts || []).length, 'book', 'Write down what is true for this business', 'Callers are still told samples of the trade.', ['Open details', () => t.open('details', true)]],
    [!toSetUp, 'headset', 'Set up the assistants', 'They are not on the voice engine yet, or on another one than this client uses.', ['Open assistants', () => t.open('assistants', true)]],
    [!!(c.phoneLine || c.fromNumber || c.whatsappLine), 'phone', 'Connect a phone number', 'Until then nobody can ring this client\'s receptionist.', ['Phone number', () => t.open('phone', true)]],
  ], left = steps.filter(([ok]) => !ok);

  const overviewPart = () => [
    behind(), badGstin(), leftOutNotice(c),
    left.length ? h('div', { class: 'panel' }, h('h2', { class: 'sub first', text: `Before it works for real: ${num(steps.length - left.length)} of ${num(steps.length)} done` }), h('ul', { class: 'a-needs' }, left.map(([, pic, title, text, act]) => need({ kind: 'soon', icon: pic, title, text, act })))) : null,
    section(`Calls ${when1}`, '', button('See its calls', { kind: 'quiet', onclick: () => app.go('calls', { clientId: id }) }), button('Its leads', { kind: 'quiet', onclick: () => app.go('leads', { clientId: id }) })),
    kpis([
      { label: 'Calls', value: num(st.calls), note: `${num(st.completed)} answered${st.unconfirmed ? `, ${num(st.unconfirmed)} not confirmed` : ''}` },
      { label: 'Answer rate', value: st.connectRate == null ? 'No outgoing calls yet' : `${st.connectRate}%`, quiet: st.connectRate == null, note: st.connectRate == null ? '' : 'of outgoing calls' },
      { label: 'Calls to follow up', value: num(st.openFollowUps), note: `${count(st.hotLeads, 'hot lead')} ${when1}`, alert: st.openFollowUps > 0 },
      { label: 'Rating', value: st.csat == null ? 'No ratings yet' : `${st.csat} / 5`, quiet: st.csat == null },
      // A closed account is left out of Billing, so no bill is shown for it here either. Nor for a month with nothing to bill.
      c.internal || closed || unbilled ? null : { label: `Bill ${when1}`, value: inr(inv.total), note: `margin ${inv.economics?.marginPct ?? 0}%` },
    ]),
    unbilled && !closed && !c.internal ? h('p', { class: 'muted', text: `No bill for ${monthName(st.month)}. ${inv.notBillable || 'Nothing is billed for this month.'}` }) : null,
    h('div', { class: 'cols' },
      h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: onTrial ? 'Trial minutes used so far' : 'Minutes used' }),
        unbilled ? h('p', { class: 'muted', text: `${num(inv.minutes, 1)} minutes on calls. No plan allowance applies, because nothing is billed for ${monthName(st.month)}.` }) : meter({ value: inv.minutes, limit: inv.includedMinutes, trial: onTrial, rate: inv.overageRate })),
      h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'How calls ended' }), ranked(st.outcomes, { empty: 'No finished calls this month.' }))),
    h('section', { class: 'panel' }, h('h2', { class: 'sub first', text: 'Calls per day' }), columns(st.byDay, { month: st.month })),
  ];
  const script = async (a) => { try { const r = await api('GET', `/api/v1/agents/${a.key}/preview`, undefined, as(id)); sheet(a.label, [h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Opening line' }), h('pre', { class: 'code', text: r.spec.welcome }), r.spec.welcomeRoman !== r.spec.welcome ? [h('span', { class: 'lab', text: 'The same line in English letters' }), h('pre', { class: 'code', text: r.spec.welcomeRoman })] : null), h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Instructions' }), h('pre', { class: 'code', text: r.spec.systemPrompt }))], [], { sub: c.name }); } catch (ex) { fail(ex); } };
  const assistantsPart = () => [
    behind(),
    h('div', { class: 'sechead' }, h('div', {}, h('h2', { text: count(ag.agents.length, 'assistant') }), h('p', { text: 'Each one makes or takes one kind of call. The button sends the latest script and business facts to the voice engine.' })), setUpButton()),
    h('div', { class: 'panel a-tight a-team' }, table([
      { label: 'Kind of call', main: true, cell: (a) => h('strong', { text: a.label }) },
      { label: 'Type', cell: (a) => tag(a.category === 'promotional' ? 'warn' : a.category === 'inbound' ? 'info' : '', a.category === 'promotional' ? 'Sales, needs consent' : a.category === 'inbound' ? 'Answers calls' : 'Reminder') },
      { label: 'On the voice engine', cell: (a) => (!a.provisioned ? tag('warn', 'Not set up') : a.engine !== c.engine ? tag('warn', `Still on ${words(a.engine)}`) : a.simulated ? tag('simulated', 'Simulated') : tag('live', 'Live')) },
      { label: 'Blanks to fill', cell: (a) => h('span', { class: 'muted', text: blanksOf(a).replace(/_/g, ' ') }) },
      { label: '', cell: (a) => h('div', { class: 'row-actions' }, button('Read script', { kind: 'quiet', onclick: () => script(a) }), a.category === 'inbound' || closed ? null : button('Place a call', { kind: 'quiet', onclick: () => place(a) })) },
    ], ag.agents)),
  ];
  // The opening hours beside the times of the diary, while the two differ.
  const besideDiary = () => {
    const box = h('div', { hidden: true }), call = (method, path, body) => api(method, path, body, as(id));
    const draw = (d) => { const n = hoursNotice(d, async (week) => { draw(await call('PATCH', '/api/v1/diary?days=1', { week })); toast('Saved. The diary has the same hours now.'); focusAgain(box.nextElementSibling?.querySelector('button')); }); box.hidden = !n; box.replaceChildren(n || ''); };
    if (c.diary?.on) call('GET', '/api/v1/diary?days=1').then(draw, () => {});
    return box;
  };
  const p = c.profile || {}, listed = (l, f) => (l?.length ? h('ul', { class: 'plain' }, l.map((x) => h('li', {}, f(x)))) : none('nothing written down'));
  const detailsPart = () => [
    leftOutNotice(c), sampleNotice(c), besideDiary(),
    section('What callers are told', 'The assistant says only what stands here.', button('Edit', { icon: 'edit', onclick: () => edit('facts') })),
    h('div', { class: 'panel' }, kv([
      ['Name, as it is said', p.businessName || c.name], ['Assistant', [p.persona || 'the usual name', p.language ? `, speaks ${words(p.language)}` : '']], ['Opening hours', p.hours || none()], ['Address', [p.address, p.city].filter(Boolean).join(', ') || none()],
      ['Services', listed(p.services, (x) => x)], ['Prices', listed(p.prices, (x) => `${x.item}: ${x.price}${x.note ? ` (${x.note})` : ''}`)], ['Documents to bring', listed(p.documents, (x) => [h('strong', { text: `${x.for}: ` }), x.list])],
      ['Common questions', listed(p.faqs, (x) => [h('strong', { text: x.q }), h('div', { text: x.a })])], ['Policies', p.policy || none('nothing written down')],
      ['A person can be reached on', p.escalationPhone || none()], ['Calls are handed over to', p.transferPhone ? `${p.transferPhone}${p.transferHours ? `, ${p.transferHours}` : ''}` : none('nobody, a message is taken')], ['Website', p.website || none()], ['Booking link', p.bookingLink || none()], p.languages?.length ? ['Languages of the team', p.languages.join(', ')] : null,
    ])),
    section('The account', '', button('Edit', { icon: 'edit', kind: 'quiet', onclick: () => edit('account') })),
    h('div', { class: 'panel' }, kv([
      ['Contact', h('div', { class: 'who-line' }, h('span', { text: [c.contact, c.phone, c.email].filter(Boolean).join(', ') || 'not set' }), c.phone ? reach(c.phone) : null)],
      ['Type of business', vLabel(c.vertical)], ['Voice engine', words(c.engine)], ['API key', c.hasApiKey ? `ends in ${c.apiKeyHint}` : 'none'], ['Client ID', c.id],
      ['DLT registration', c.dlt?.entityId ? `${c.dlt.entityId}, header ${c.dlt.promoHeader || 'not set'}` : 'not set, sales calls are blocked in production'], ['Call results sent to', c.webhookUrl || none()],
      // Older accounts were created before these dates were kept; a missing one is simply left out.
      c.createdAt ? ['Added', day(c.createdAt)] : null, c.activatedAt ? ['Paying since', day(c.activatedAt)] : null, c.churnedAt ? ['Closed on', day(c.churnedAt)] : null,
    ])),
  ];
  const billingPart = async () => {
    const past = (await api('GET', '/api/v1/invoices', undefined, as(id))).invoices || [], tier = cat.tiers.find((x) => x.key === c.tier);
    const own = !unbilled && !c.internal && !closed ? [
      section(`${monthName(st.month)}${month === istMonth() ? ' so far' : ''}`, inv.number ? `Invoice ${inv.number}` : 'A draft: it can still change until the invoice is issued.', button('Open billing', { kind: 'quiet', onclick: () => app.go('billing') })),
      h('div', { class: 'panel a-bill' }, h('dl', {},
        [[`${inv.tier} plan${inv.trial ? ', on trial' : `, ${num(inv.includedMinutes)} minutes`}`, inv.lineItems?.base], [`Extra minutes${inv.overageMinutes ? `: ${num(inv.overageMinutes, 1)} at ${inr(inv.overageRate)}` : ''}`, inv.lineItems?.overage], ['Setting up, once', inv.lineItems?.setup], [`GST (${inv.taxType || ''})`, inv.gst]].map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: inr(v) }))),
        h('div', { class: 'a-sum' }, h('dt', { text: 'Total' }), h('dd', { text: inr(inv.total) }))),
        h('p', { class: 'muted', text: `Your margin on it is ${inv.economics?.marginPct ?? 0}%${inv.economics?.lowMargin ? ', which is low' : ''}.` }),
        ...[inv.setupNote, ...(inv.warnings || [])].filter(Boolean).map((x) => h('p', { class: 'muted', text: x }))),
    ] : [h('p', { class: 'panel', text: c.internal ? 'This is your own account, so nothing is billed.' : closed ? 'This account is closed, so nothing more is billed.' : `No bill for ${monthName(st.month)}. ${inv.notBillable || 'Nothing is billed for this month.'}` })];
    return [
      badGstin(), ...own,
      section('What was agreed', '', button('Edit', { icon: 'edit', kind: 'quiet', onclick: () => edit('billing') })),
      h('div', { class: 'panel' }, kv([
        ['Plan', tier ? `${tier.name}: ${inr(tier.monthly)} a month, ${num(tier.includedMinutes)} minutes, then ${inr(tier.overagePerMin)} a minute` : tierName(c.tier)],
        c.monthlyOverride != null ? ['Special monthly price', inr(c.monthlyOverride)] : null, c.overageOverride != null ? ['Special price per extra minute', inr(c.overageOverride)] : null,
        ['Minute limit', c.minuteCap != null ? `${num(c.minuteCap)} minutes, then outgoing calls stop` : 'no hard limit'], ['Setup fee', c.setupBilledMonth ? `charged in ${monthName(c.setupBilledMonth)}` : 'no month is set'],
        ['GSTIN', [c.gstin || 'none, not registered for GST', c.gstinWarning ? [' ', tag('warn', 'Needs correcting')] : null].flat()],
        ['State, for GST', c.stateCode ? `${stateName(c.stateCode)} (${c.stateCode})${c.gstin ? ', from the GSTIN' : ''}` : 'not set, so invoices assume your own state'], ['Billing address', c.address || none()],
      ])),
      section('Invoices'),
      past.length ? h('div', { class: 'panel a-tight' }, table([{ label: 'Month', main: true, cell: (i) => monthName(i.month) }, { label: 'Number', cell: (i) => i.number }, { label: 'Total', r: true, cell: (i) => inr(i.total) }, { label: 'Status', cell: (i) => tag(i.status) }, { label: '', cell: (i) => webLink(i.url, 'Open invoice', 'btn small quiet') }], past)) : h('p', { class: 'panel muted', text: 'No invoice has been issued for this client yet.' }),
    ];
  };
  const activityPart = async () => {
    const r = await api('GET', '/api/admin/audit?limit=500'), mine = r.audit.filter((a) => a.target === id || String(a.target || '').startsWith(`${id}:`)), names = { [id]: c.name };
    return [section('Activity', r.total > r.audit.length ? `What was done for this client, from the latest ${num(r.audit.length)} entries of the log.` : 'What was done for this client.', button('Whole activity log', { kind: 'quiet', onclick: () => app.go('activity') })), h('div', { class: 'panel a-tight a-log' }, logTable(mine, names, { empty: 'Nothing about this client in the latest entries.' }, c.id))];
  };

  const t = tabs([
    { id: 'overview', label: 'Overview', view: overviewPart, todo: left.length > 0 }, { id: 'assistants', label: 'Assistants', view: assistantsPart, todo: toSetUp || c.assistantsNeedUpdate }, { id: 'phone', label: 'Phone number', view: async () => [...numberPanel(c, reload), ...(await doNotCallPanel(c, reload))] },
    { id: 'details', label: 'Business details', view: detailsPart, todo: !!c.sampleFacts?.length || !!c.factsLeftOut }, { id: 'alerts', label: 'Alerts and connections', view: () => { const all = deliveriesPanel(c, { api, reload }); return all.length === 4 ? [...all.slice(2), ...all.slice(0, 2)] : all; } }, { id: 'billing', label: 'Billing', view: billingPart, todo: !!c.gstinWarning }, { id: 'activity', label: 'Activity', view: activityPart },
  ], part[id] || 'overview', (at) => { part[id] = at; });
  const more = button('More', { icon: 'down', kind: 'quiet', 'aria-label': 'More for this client', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => menu(more, [
    { label: 'Edit details', icon: 'edit', run: () => edit('') }, { label: 'Create new API key', icon: 'shield', run: newKey }, { label: 'Create new signing secret', icon: 'plug', run: () => newSecretButton(c, api).click() },
    closed || c.status === 'paused' ? null : { label: 'Pause calling', icon: 'pause', danger: true, run: pause },
  ]) });
  await t.start();
  return [
    h('button', { class: 'back', type: 'button', onclick: () => app.go('clients') }, icon('left', 18), 'All clients'),
    h('div', { class: 'head a-client' }, h('div', {}, h('h1', { text: c.name }), h('p', {}, statusTag(c), h('span', { text: `${c.internal ? 'Your own account' : vLabel(c.vertical)}, ${tierName(c.tier)} plan` }))),
      h('div', { class: 'tools' }, closed ? null : button('Practice call', { icon: 'headset', kind: 'quiet', onclick: () => app.go('practice', c) }), closed ? null : button('Diary', { kind: 'quiet', onclick: () => app.go('diary', { id, name: c.name }) }), button('Report', { kind: 'quiet', onclick: () => app.go('report', { id, name: c.name }) }), more)),
    closed ? h('div', { class: 'notice bad' }, h('strong', { text: `This account is closed${c.churnedAt ? ` (since ${day(c.churnedAt)})` : ''}. ` }), 'Outgoing calls are switched off and the client can no longer sign in to the portal. To reopen it, change the status under Edit details.') : null,
    c.status === 'paused' ? h('div', { class: 'notice' }, h('strong', { text: 'Calling is paused. ' }), c.pausedFrom === 'trial' ? 'This account was on its free trial when it was paused. Resuming puts it back on the trial; nothing is billed until you move it to active.' : 'No outgoing calls are placed until you resume.',
      h('div', { class: 'a-gap' }, button(c.pausedFrom === 'trial' ? 'Resume trial' : 'Resume calling', { onclick: resume }))) : null,
    ...t.nodes,
  ];
}

// ---------------------------------------------------------------- calls
// A call listed as "not confirmed" becomes the real call, under that call's own id, when its report arrives (and a
// call can be erased on request). The list on screen is then out of date: it is drawn again, not answered with "not found".
const CALL_MOVED = 'This call has changed since the list was drawn. The list is up to date again: open the call from there.';
const callPath = (c) => `/api/v1/calls/${c.engine}/${encodeURIComponent(c.callId)}`;
const handled = (c, after) => markHandled(c, (body) => api('POST', `${callPath(c)}/followup`, body, as(c.clientId)), () => { counts(); after?.(); });
async function openCall(c, after) {
  try {
    const own = (method, path, body) => api(method, path, body, as(c.clientId)), call = { ...(await own('GET', callPath(c))).call, clientId: c.clientId };
    // A call that never connected has no caller on record, only the number that was dialled. That number can still be blocked.
    const number = numberOf(call), redo = () => { d.close(); after?.(); };
    const facts = [c.clientName ? [h('dt', { text: 'Client' }), h('dd', { text: c.clientName })] : null, bookedLine(call), call.failureReason && call.status !== 'unknown' ? [h('dt', { text: 'What went wrong' }), h('dd', { text: words(call.failureReason) })] : null,
      call.score == null ? null : [h('dt', { text: 'Lead score' }), h('dd', { text: `${call.score} of 100` })]];
    const d = sheet(call.name || spaced(number) || 'Number not captured', [
      callNotices(call, SIDES), callStory(call, { api: own, aLabel, facts: facts.some(Boolean) ? facts : null }),
      phone(number) && !call.doNotCall ? h('div', {}, button('Never call this number again', { icon: 'block', kind: 'danger', onclick: () => blockFor({ id: c.clientId, name: c.clientName || 'this client' }, number, redo) })) : null,
    ], callActs(call, call.followUp === 'open' ? () => handled(call, redo) : null), { sub: callSub(call) });
  } catch (e) { if (e.status === 404 && after) { toast(CALL_MOVED, true); after(); } else fail(e); }
}
// Place a call for one client from anywhere in the console.
async function placeFor(clientId, after) {
  try {
    const agents = (await api('GET', '/api/v1/agents', undefined, as(clientId))).agents.filter((a) => a.category !== 'inbound');
    placeCallDialog({ agents, send: (body) => api('POST', '/api/v1/calls', body, as(clientId)), onPlaced: after, notLive: NOT_LIVE });
  } catch (e) { fail(e); }
}
// `filter` is what the page is opened with: one client, or only the calls that are waiting for somebody.
async function calls(filter = {}) {
  const all = await allClients();
  const names = Object.fromEntries(all.map((c) => [c.id, c.name])), only = (id) => (id ? `clientId=${encodeURIComponent(id)}` : '');
  const pick = select([['', 'All clients'], ...all.map((c) => [only(c.id), c.name])], only(filter.clientId)), show = callFilter(filter.followUp ? 'followUp=open' : '');
  let list; const again = () => list.refresh(), one = callRow(aLabel, (c) => openCall({ ...c, clientName: names[c.clientId] }, again));
  const open = all.filter((c) => c.status === 'active' || c.status === 'trial');
  const place = () => {
    const chosen = all.find((c) => pick.value && only(c.id) === pick.value);
    if (chosen) return placeFor(chosen.id, again);
    const who = select(open.map((c) => [c.id, c.name]), open[0]?.id);
    const d = dialog('Place a call', field('For which client', who, 'The call uses this client\'s assistant, calling hours and do-not-call list.'), [button('Continue', { onclick: () => { const id = who.value; d.close(); placeFor(id, again); } })]);
  };
  list = await longList({
    load: async (q) => { const r = await api('GET', `/api/admin/calls?${q}`); return { rows: r.calls, total: r.total }; }, noun: ['call', 'calls'], filters: [{ label: 'Client', control: pick }, show],
    file: { what: filter.followUp ? 'followups' : 'calls', name: filter.followUp ? 'follow-ups' : undefined, cols: callCols(aLabel, [['Client', (c) => names[c.clientId] || c.clientId]]), log: logFile }, group: callDay,
    row: (c) => { const li = one(c); if (!pick.value) li.querySelector('.gist').prepend(h('b', { text: `${names[c.clientId] || c.clientId}: ` })); return li; },
    empty: filter.followUp ? `Nothing to follow up. ${ALL_WAITING}` : 'No calls yet. They appear here as soon as an assistant answers or places one.',
  });
  return [h('div', { class: 'oneline' }, head('Calls', 'Every call an assistant answered or placed, newest first. Open one to read what was said.', open.length ? button('Place a call', { icon: 'out', onclick: place }) : null)), list.node];
}

// ---------------------------------------------------------------- leads
// The same page a client has in its portal. It opens on the own account, whose leads are the reseller's own work.
async function leads(arg) {
  const all = await allClients(), own = all.find((c) => c.internal) || all[0];
  if (!own) return [head('Leads'), h('div', { class: 'panel' }, blank({ icon: 'people', title: 'No leads yet', text: 'Add a client first. The people its assistants speak to are listed here.', actions: [button('Add client', { icon: 'plus', onclick: () => addClient() })] }))];
  const c = all.find((x) => x.id === arg?.clientId) || own, pick = select(all.map((x) => [x.id, x.internal ? `${x.name} (your own account)` : x.name]), c.id);
  pick.addEventListener('change', () => app.go('leads', { clientId: pick.value }));
  return leadsPage({ api: (method, path, body) => api(method, path, body, as(c.id)), aLabel, sides: SIDES, rows: true, openCall: (x, after) => openCall({ ...x, clientId: c.id, clientName: c.name }, after), mark: (x, after) => handled({ ...x, clientId: c.id }, after) }, all.length > 1 ? field('Account', pick) : null);
}

// ---------------------------------------------------------------- campaigns
async function newCampaign(list) {
  if (!list.length) { toast('Add a client first. A campaign belongs to a client on trial or a paying one.', true); return; }
  const who = select(list.map((c) => [c.id, c.name]), list[0]?.id);
  const agent = h('select', {}); const need = h('span', { class: 'hint' });
  const name = input({ required: true, placeholder: 'August GST reminders' }); const csv = h('textarea', { required: true, placeholder: 'phone,customer_name,due_date\n9829012345,Ravi,20 Aug', style: 'min-height:150px;font-family:ui-monospace,monospace;font-size:13.5px' });
  const file = input({ type: 'file', accept: LIST_FILES }); const rate = input({ type: 'number', min: 1, max: 60, value: 10 }); const timing = campaignTiming();
  file.addEventListener('change', async () => { if (!file.files[0]) return; flag(file, ''); flag(csv, ''); try { csv.value = await listFrom(file.files[0]); } catch (e) { file.value = ''; flag(file, e.message); } });
  let agents = [];
  const chosen = () => agents.find((x) => x.key === agent.value);
  const showNeed = () => { need.textContent = campaignNeeds(chosen(), `Sales call: add a column named ${PERMISSION} that says how each person agreed, for example "form of 12 May", or record their consent first.`); };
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
    try { const r = await api('POST', '/api/v1/campaigns', { name: name.value.trim(), agent: agent.value, csv: listToSend(csv.value), rate_per_min: Number(rate.value), ...t }, as(who.value)); d.close(); app.go('campaigns'); campaignCreated(r.campaign); }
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
  const [all, r] = await Promise.all([allClients(), api('GET', '/api/admin/campaigns')]);
  const names = Object.fromEntries(all.map((c) => [c.id, c.name])), create = () => newCampaign(all.filter((c) => c.status === 'active' || c.status === 'trial'));
  // One pass of the dialer now, instead of waiting for its next turn. The dialer makes one pass at a time: asked
  // while a pass is under way it answers "busy", and nobody is rung twice. The pace of each campaign still holds.
  const runNow = button('Run the dialer now', { icon: 'play', kind: 'quiet', onclick: async () => {
    runNow.disabled = true;
    try { const said = dialerSaid(await api('POST', '/api/admin/scheduler/run', {})); toast(said.text, said.bad); app.go('campaigns'); }
    catch (e) { fail(e); runNow.disabled = false; }
  } });
  return [
    head('Campaigns', 'Upload a list and the assistant calls it, inside permitted hours, at the pace you set.',
      r.campaigns.some((c) => c.status === 'running') ? runNow : null, r.campaigns.length ? button('New campaign', { icon: 'plus', onclick: create }) : null),
    !r.campaigns.length ? h('div', { class: 'panel' }, blank({ icon: 'megaphone', title: 'No campaigns yet', text: 'Create one to send reminders or follow-ups to a list: appointments, fees that are due, a check-up after six months.', actions: [button('New campaign', { icon: 'plus', onclick: create })] }))
      : h('div', { class: 'panel a-tight' }, table([
        { label: 'Campaign', main: true, cell: (c) => [h('strong', { text: c.name }), pausedWhy(c) ? h('div', { class: 'muted', text: `Paused by the dialer: ${pausedWhy(c)}` }) : null] }, { label: 'Client', cell: (c) => names[c.clientId] || c.clientId }, { label: 'Kind of call', cell: (c) => aLabel(c.agentKey) },
        { label: 'Status', cell: campaignTag }, { label: 'Contacts', r: true, cell: (c) => num(c.total) }, { label: 'Pace', r: true, cell: (c) => `${c.ratePerMin} a minute` }, { label: 'Created', time: true, cell: (c) => when(c.createdAt) },
      ], r.campaigns, { onRow: openCampaign })),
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
      unpaidKept = null; app.go('billing');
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
  const paid = (i) => { const ref = input({ placeholder: 'UTR or cheque number' }), go = button('Mark paid', { onclick: async () => { go.disabled = true; try { await api('POST', `/api/admin/invoices/${i.clientId}/${i.month}/paid`, { ref: ref.value.trim(), method: 'manual' }); d.close(); toast('Marked paid'); unpaidKept = null; app.go('billing'); } catch (e) { fail(e); go.disabled = false; } } }), d = dialog(`Mark ${i.number} as paid`, field('Payment reference', ref), [go], { sub: `${i.client}, ${monthName(i.month)}, ${inr(i.total)}` }); };
  // Invoices of the two months before this one that nobody has paid yet, whichever month is open here.
  const older = (await unpaidBefore(current)).filter((i) => i.month !== month);
  return [h('div', { class: 'a-billing' },
    head(`Billing, ${monthName(p.month)}`, 'Invoices are issued on the 1st, for the month before.', monthPick(() => app.go('billing')), button('Print', { icon: 'print', kind: 'quiet', onclick: () => print() }),
      due > 0 && over ? button('Issue invoices', { onclick: issue }) : null,
      due > 0 && running ? button('Issue this month early', { kind: 'danger', onclick: issueEarly }) : null),
    // What has to be put right before invoices can be issued, and every month whose invoices are still waiting for
    // the month-end run, whichever month is open here: the server's own sentences, whole (as on the overview).
    ...(Array.isArray(p.notices) ? p.notices : []).map((n) => h('div', { class: 'notice bad noprint' }, h('strong', { text: 'Needs putting right. ' }), n)),
    !over && !running ? h('div', { class: 'notice' }, h('strong', { text: `${monthName(month)} has not started. ` }), 'These are estimates from the plan fees. Invoices can be issued once the month is over.') : null,
    h('div', { class: 'a-five' }, kpis([{ label: 'Issued, with GST', value: inr(p.issuedTotal), note: count(issued.length, 'invoice') }, { label: 'Not issued yet, with GST', value: inr(p.draftTotal), note: `${count(drafts.length, 'draft')}, can still change` },
      { label: 'Awaiting payment', value: inr(p.outstanding), note: `for ${monthName(p.month)}` }, { label: 'Plan fees a month', value: inr(p.mrr), note: 'before GST' }, { label: 'Profit this month', value: inr(p.monthlyProfit), note: `before your own overheads, ${num(p.minutes, 1)} minutes` }])),
    running ? h('p', { class: 'muted a-lead', text: `${monthName(month)} is still running. These are the figures so far; the invoices are issued on the 1st of next month.` }) : null,
    older.length ? h('div', { class: 'panel noprint' }, h('h2', { class: 'sub first', text: 'Not paid from earlier months' }), h('ul', { class: 'a-needs' }, older.map((i) => h('li', { class: 'a-need' }, h('span', { class: 'a-pic' }, icon('receipt', 20)), h('div', { class: 'a-say' }, h('strong', { text: `${i.client}, ${inr(i.total)}` }), h('p', { text: `${i.number}, for ${monthName(i.month)}` })), h('div', { class: 'row-actions' }, webLink(i.url, 'Open invoice', 'btn small quiet'), button('Mark paid', { kind: 'quiet', onclick: () => paid(i) })))))) : null,
    // Folded while the month runs; open as soon as its invoices can be issued.
    checks.length ? h('details', { class: 'notice noprint a-checks', open: over }, h('summary', { text: `Check before issuing: ${count(checks.length, 'draft')} ${checks.length === 1 ? 'has' : 'have'} something to look at` }),
      h('ul', { class: 'plain' }, checks.flatMap((i) => own(i).map((w) => h('li', {}, h('strong', { text: `${i.client}: ` }), w))))) : null,
    h('div', { class: 'panel a-tight' }, table([
      { label: 'Client', main: true, cell: (i) => [h('strong', { text: i.client }), h('div', { class: 'muted', text: `${i.tier} plan${i.trial ? ', on trial' : ''}` }), !i.number && own(i).length ? h('div', { class: 'a-under' }, tag('warn', 'Check before issuing')) : null] },
      // On trial the minutes are the whole trial's, used so far, against the trial allowance.
      { label: 'Minutes', r: true, cell: (i) => [h('span', { class: 'no', text: `${num(i.minutes, 1)} of ${num(i.includedMinutes)}` }), i.usagePeriod === 'trial' ? h('div', { class: 'muted', text: 'whole trial' }) : null] },
      { label: 'Plan fee', r: true, cell: (i) => inr(i.lineItems.base) },
      { label: 'On top', r: true, cell: (i) => [['overage', 'extra minutes'], ['setup', 'setup']].filter(([k]) => i.lineItems[k]).map(([k, what]) => h('div', {}, inr(i.lineItems[k]), h('div', { class: 'muted', text: what }))) },
      { label: 'GST', r: true, cell: (i) => [inr(i.gst), h('div', { class: 'muted no', text: i.taxType })] },
      { label: 'Total', r: true, cell: (i) => [h('strong', { text: inr(i.total) }), h('div', { class: 'muted no' }, i.economics?.lowMargin ? tag('warn', `margin ${i.economics.marginPct}% low`) : `margin ${i.economics?.marginPct ?? 0}%`)] },
      { label: 'Status', cell: (i) => [tag(i.status, i.number ? undefined : 'Not issued'), i.number ? h('div', { class: 'muted no', text: i.number }) : null] },
      { label: '', cell: (i) => h('div', { class: 'row-actions noprint' }, webLink(i.url, i.number ? 'Open invoice' : 'Open draft', 'btn small quiet'), i.status === 'issued' ? button('Mark paid', { kind: 'quiet', onclick: () => paid(i) }) : null) },
    ], p.invoices, { empty: 'No clients to bill for this month.' })),
    notes.length ? h('details', { class: 'a-folded' }, h('summary', { text: 'How these drafts are worked out' }), h('ul', { class: 'plain' }, notes.map((x) => h('li', {}, h('strong', { text: `${x.client}: ` }), x.text)))) : null,
    // A number that was taken from the series and never put on an invoice is listed with the month it was taken
    // for, so a gap in the numbering explains itself. The reason is the server's own sentence.
    ...(unused.length ? [
      section('Invoice numbers that were not used', `${count(unused.length, 'invoice number')} ${unused.length === 1 ? 'was' : 'were'} taken for ${monthName(p.month)} and never put on an invoice, so the series has a gap there. The reason is beside each one, and in the activity log.`),
      h('div', { class: 'panel a-tight' }, table([
        { label: 'Number', main: true, cell: (u) => h('strong', { text: u.number || '' }) }, { label: 'Taken for', cell: (u) => u.client || names[u.clientId] || u.clientId || '' },
        { label: 'Status', cell: () => tag('', 'Not used') }, { label: 'Why', wide: true, cell: (u) => u.why || 'No reason was recorded.' }, { label: 'On', cell: (u) => day(u.at) },
      ], unused)),
    ] : []))];
}

// ---------------------------------------------------------------- enquiries + activity
async function enquiries() {
  const r = await api('GET', '/api/admin/site-leads'), isNew = new Set(fresh(r.leads).map((l) => l.id));
  // Looked at in this browser: from now on they are not new. Who was rung is not kept by the service.
  if (r.leads.length) localStorage.setItem(SEEN, r.leads.map((l) => l.at).sort().at(-1));
  app.badge('enquiries', 0);
  return [head('Website enquiries', 'People who asked for a demo. Each one agreed to be contacted.'),
    !r.leads.length ? h('div', { class: 'panel' }, blank({ icon: 'inbox', title: 'No enquiries yet', text: 'They arrive from the form on your website. Send its address to a business you would like to win.', actions: [button('Copy the address', { icon: 'copy', onclick: () => copy(`${location.origin}/`) }), h('a', { class: 'btn small quiet', href: '/', target: '_blank', rel: 'noopener', text: 'Open the website' })] }))
      : h('div', { class: 'panel a-tight a-asks' }, table([
        { label: 'Who', main: true, cell: whoCell },
        { label: 'Business', cell: (l) => [h('strong', { text: l.business || 'Not given' }), l.vertical ? h('div', { class: 'muted', text: vLabel(l.vertical) }) : null] },
        { label: 'What they wrote', wide: true, cell: (l) => [l.message || h('span', { class: 'muted', text: 'Nothing' }), cat.tiers.some((t) => t.key === l.plan) ? h('div', { class: 'muted', text: `Asked about the ${tierName(l.plan)} plan` }) : null] },
        { label: 'When', time: true, cell: (l) => [since(l.at), isNew.has(l.id) ? h('div', { class: 'a-under' }, tag('warn', 'New')) : null] },
        { label: '', cell: (l) => button('Add as a client', { kind: 'quiet', onclick: () => addClient({ name: l.business || l.name, contact: l.name, phone: l.phone, vertical: l.vertical, tier: l.plan }) }) },
      ], r.leads, { total: r.total }))];
}
// The log keeps a short code for what was done. These are its plain words; a code that is not listed is shown
// as it came, with its dots and underscores turned into spaces.
const DID = {
  'list.download': 'Saved a list to a file',
  'call.place': 'Placed a call', 'call.listen': 'Listened to a recording', 'followup.done': 'Marked a follow-up as handled', 'lead.create': 'Received a website enquiry',
  'suppression.add': 'Added a number to the do-not-call list', 'suppression.remove': 'Took a number off the do-not-call list',
  'consent.add': 'Recorded a person\'s consent', 'privacy.export': 'Looked up what is held about a number', 'privacy.erase': 'Erased what was held about a number',
  'client.create': 'Added a client', 'client.update': 'Changed a client\'s details', 'client.rotate_key': 'Created a new API key', 'client.rotate_event_secret': 'Created a new signing secret for events', 'event.resend': 'Sent an event again', 'client.provision': 'Updated the assistants on the voice engine', 'client.phone_connect': 'Connected a phone number', 'client.phone_disconnect': 'Disconnected a phone number', 'client.whatsapp_connect': 'Connected a WhatsApp number for calls', 'client.whatsapp_disconnect': 'Disconnected a WhatsApp number', 'client.stamp': 'Noted when a client\'s later trial began', 'client.secrets': 'Saved a connection key for a client',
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
  if (/^client\.(?:phone|whatsapp)_/.test(a.action)) return d.number || '';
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
function about(target, names, own) {
  const [first, ...rest] = String(target || '').split(':'), more = rest.join(':');
  return [first === own ? '' : names[first] || first, /^\d{4}-\d{2}$/.test(more) ? monthName(more) : /^\+\d/.test(more) ? `number ${more}` : /^bk_/.test(more) ? 'one appointment' : more ? 'one call' : ''].filter(Boolean).join(', ').replace(/^./, (x) => x.toUpperCase());
}
// `own` is the client whose page the entries stand on: its name is not repeated in every row.
const logTable = (rows, names, more, own) => table([
  { label: 'What was done', main: true, cell: did }, { label: 'When', time: true, cell: (a) => when(a.at) }, { label: 'Who', cell: (a) => who(a.actor, names) }, { label: 'About', cell: (a) => about(a.target, names, own) }, { label: 'Details', cell: detail },
], rows, more);
const KINDS = [['', 'Everything', () => true], ['client', 'Clients', /^(client|event)\./], ['money', 'Invoices', /^invoice\./], ['call', 'Calls and lists', /^(call|followup|list|lead|campaign|booking|diary|report)\./], ['person', 'Consent and privacy', /^(suppression|consent|privacy)\./], ['system', 'Service', /^(backup|alerts)\./]];
async function activity() {
  const [r, all, ca] = await Promise.all([api('GET', '/api/admin/audit?limit=200'), allClients(), api('GET', '/api/admin/campaigns')]);
  const names = Object.fromEntries([...all, ...ca.campaigns].map((x) => [x.id, x.name])), is = (k) => { const t = KINDS.find(([x]) => x === k)[2]; return (a) => (t.test ? t.test(a.action) : true); };
  const pick = select(KINDS.filter(([k]) => !k || r.audit.some(is(k))).map(([k, l]) => [k, l]), ''), list = h('div'), draw = () => { const rows = r.audit.filter(is(pick.value)); list.replaceChildren(logTable(rows, names, { total: pick.value ? 0 : r.total, empty: 'Nothing recorded yet.' })); };
  pick.addEventListener('change', draw); draw();
  return [head('Activity log', 'Who changed what. Kept for client disputes and data-protection audits.'), h('div', { class: 'panel plainlist a-log' }, pick.options.length > 2 ? h('div', { class: 'listbar' }, h('div', { class: 'choose' }, chips(pick, 'Which entries'))) : null, h('div', { class: 'panel a-tight' }, list))];
}

// ---------------------------------------------------------------- boot
// From the menu it is your own business that is practised for; from a client's page, that client. Any other can be
// chosen under it, which is what a business of the same trade should hear.
async function practice(client) {
  const all = await allClients(), c = client?.id ? client : all.find((x) => x.internal);
  if (!c) return [head('Practice call'), h('div', { class: 'panel' }, blank({ icon: 'headset', title: 'Nobody to practise with yet', text: 'Add a client, or open one and press "Practice call" there.', actions: [button('Open clients', { onclick: () => app.go('clients') })] })), ...prospect()];
  const open = all.filter((x) => x.status !== 'churned'), pick = select(open.map((x) => [x.id, x.internal ? `${x.name} (your own account)` : x.name]), c.id);
  pick.addEventListener('change', () => app.go('practice', open.find((x) => x.id === pick.value)));
  return [await practiceScreen({ call: (method, path, body) => api(method, path, body, as(c.id)), reseller: true, name: c.name, back: client?.id ? () => app.go('client', c.id) : undefined }),
    open.length > 1 ? h('div', { class: 'panel a-other' }, field('Practise as another business', pick, 'Each one has its own script, voice and facts.')) : null, ...prospect()].flat();
}

// The diary and the report of one client, opened from that client's page.
const forClient = (c) => ({ call: (method, path, body) => api(method, path, body, as(c.id)), reseller: true, name: c.name, id: c.id, back: () => app.go('client', c.id) });
const diary = (c) => diaryScreen(forClient(c));
const report = (c) => reportScreen({ ...forClient(c), open: { diary: () => app.go('diary', c), hours: () => openClient(c.id, 'details') } });

// What the search window answers besides the pages: clients by name, city or number, and calls by number or name.
async function find(q) {
  const [all, got] = await Promise.all([allClients(60000), api('GET', `/api/admin/calls?limit=6&q=${encodeURIComponent(q)}`).catch(() => ({ calls: [] }))]);
  const names = Object.fromEntries(all.map((c) => [c.id, c.name]));
  return [...all.filter((c) => clientMatches(c, q)).slice(0, 6).map((c) => ({ label: c.name, sub: `${c.internal ? 'Your own account' : STANDS[c.status] || words(c.status)}, ${tierName(c.tier)} plan`, icon: 'building', run: () => openClient(c.id) })),
    ...got.calls.map((c) => ({ label: c.name || c.customer || c.to || 'Number not captured', sub: `${c.name ? `${c.customer || c.to || ''}, ` : ''}${names[c.clientId] || c.clientId}, ${when(c.endedAt || c.at)}`, icon: c.direction === 'inbound' ? 'in' : 'out', run: () => openCall({ ...c, clientName: names[c.clientId] }) }))];
}

function start(o) {
  month = o.month; signedIn = true;
  app = shell({ name: 'Reseller console', note: 'AI phone receptionist', storage: STORE, find, nav: [
    { id: 'overview', label: 'Overview', short: 'Today', icon: 'home', tab: true, group: 'Every day', view: overview }, { id: 'clients', label: 'Clients', icon: 'building', tab: true, group: 'Every day', view: clients }, { id: 'client', label: 'Client', hidden: true, under: 'clients', view: clientView },
    { id: 'diary', label: 'Diary', hidden: true, under: 'clients', view: diary }, { id: 'report', label: 'Report', hidden: true, under: 'clients', view: report },
    { id: 'calls', label: 'Calls', icon: 'phone', tab: true, group: 'Every day', view: calls }, { id: 'enquiries', label: 'Website enquiries', short: 'Enquiries', icon: 'inbox', tab: true, group: 'Every day', view: enquiries },
    { id: 'practice', label: 'Practice call', icon: 'headset', group: 'Selling', view: practice }, { id: 'campaigns', label: 'Campaigns', icon: 'megaphone', group: 'Selling', view: campaigns }, { id: 'leads', label: 'Leads', icon: 'people', group: 'Selling', view: leads },
    { id: 'billing', label: 'Billing', icon: 'receipt', group: 'Business', view: billing },
    { id: 'setup', label: 'Setup', icon: 'gear', group: 'System', view: setupPage(api, (id) => app.go(id), openClient) }, { id: 'activity', label: 'Activity log', icon: 'list', group: 'System', view: activity },
  ] });
  counts(); setInterval(() => { if (!document.hidden) counts(); }, 180000);
}
const check = async (key) => { const was = keyOf(STORE); keepKey(STORE, key); try { const [o, c] = await Promise.all([api('GET', '/api/admin/overview'), api('GET', '/api/admin/catalog')]); cat = c; return o; } catch (e) { if (key !== was || e.status === 401 || e.status === 403) dropKey(STORE); throw e; } };
const ask = (note) => gate({ title: 'Reseller console', lead: 'Sign in with the admin key from your server settings.', label: 'Admin key', hint: 'This is INTERNAL_API_KEY. It stays in this browser tab only.', storage: STORE, check, onIn: start, note, points: ['Who is waiting for a call back, across every client', 'A new client in three short steps', 'The month in rupees: fees, minutes and invoices'] });
// A key kept from earlier in this tab is tried first. If it no longer works, the gate says so instead of just appearing.
if (keyOf(STORE)) check(keyOf(STORE)).then(start).catch((e) => ask(e.status === 401 || e.status === 403 ? KEY_GONE : e.message)); else ask();

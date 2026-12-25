// Shared UI kit for the console and the portal. Vanilla ES modules, no build step.
// Everything that comes from the server is inserted as TEXT (never innerHTML): caller names and
// transcripts are attacker-controlled.
import { icon, ICONS } from './icons.js';
export { icon, ICONS };

export function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected' || k === 'required') n[k] = !!v;
    else n.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c instanceof Node ? c : String(c));
  return n;
}
export const $ = (s, r = document) => r.querySelector(s);
// A name for an element that another one points to (a label, a dialog's title). Unique on the page, and that is all it has to be.
let ids = 0;
export const nextId = (start) => `${start}${++ids}`;
// A button with a picture and a word: button('Place a call', { icon: 'phone', onclick }). `kind` is one or more of the
// classes of .btn (quiet, plain, danger, green); a size of '' gives the large one.
export const button = (text, { icon: pic, kind = '', size = 'small', ...rest } = {}) => h('button', { class: ['btn', size, kind].filter(Boolean).join(' '), type: 'button', ...rest }, pic ? icon(pic, 18) : null, text);

// ---- formatting ----
export const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
export const num = (n, d = 0) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: d });
export const dur = (s) => { s = Math.round(Number(s) || 0); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
export const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const words = (s) => String(s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
export const monthName = (m) => { const [y, mo] = String(m).split('-').map(Number); return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }); };
// 0 and 24 are both midnight: a calling window can end at 24.
export const hour = (n) => (n === 0 || n === 24 ? '12 midnight' : n === 12 ? '12 noon' : n < 12 ? `${n} am` : `${n - 12} pm`);
// An appointment is kept as a day ('2026-12-26') and a time of day ('16:30'), both India time. On the screen it reads
// the way the assistant says it: "Saturday 26 December, 4:30 pm". A day can end at 24:00.
export const longDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).replace(',', '');
export const clockTime = (t) => { const [hh, mm] = String(t).split(':').map(Number); return hh === 24 ? '12 midnight' : `${(hh + 11) % 12 + 1}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'am' : 'pm'}`; };
export const atTime = (b) => `${longDay(b.day)}, ${clockTime(b.time)}`;
// What was booked on a call, as a line of the call's own window.
export const bookedLine = (call) => (call.bookings?.length ? [h('dt', { text: call.bookings.length === 1 ? 'Appointment booked' : 'Appointments booked' }), h('dd', {}, call.bookings.map((b) => h('div', { text: atTime(b) })))] : null);

// ---- time: the server's clock, in India time ----
// Month ends and "today" are judged on the server's clock (read from the Date header of every answer),
// never on this computer's, which may be set wrong or to another time zone.
let skew = 0;
export const now = () => new Date(Date.now() + skew);
export const istDay = (d = now()) => new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
export const istMonth = (d = now()) => istDay(d).slice(0, 7);
// A date-and-time box has no time zone of its own. Here it is always read and shown as India time.
export const istInput = (d = now()) => new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 16);
export const istToIso = (v) => { const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(String(v || '')); const d = m ? new Date(`${m[1]}T${m[2]}:00+05:30`) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

// ---- values that come from people and from the server ----
// The same reading of a phone number the server makes: 10 digits is an Indian mobile, a leading 0 is
// dropped, anything else must be the full international number. null when it is not a number at all,
// so that a slip of the keyboard is caught here and never sent as a request about "no number".
export function phone(raw) {
  const d = String(raw ?? '').replace(/\D/g, '');
  const n = !d ? '' : d.length === 10 ? `+91${d}` : d.length === 11 && d[0] === '0' ? `+91${d.slice(1)}` : `+${d}`;
  return /^\+[1-9]\d{9,14}$/.test(n) ? n : null;
}
export const PHONE_HELP = 'Enter the full mobile number: 10 digits, or the country code and the number.';
// A link built from server data is only offered when it is a plain web address. The address is parsed
// first, so "javascript:" and friends never reach an href, however they are spelled.
export function webUrl(u) {
  if (!u) return null;
  try { const x = new URL(String(u), location.origin); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null; } catch { return null; }
}
export const webLink = (u, text, cls) => { const href = webUrl(u); return href ? h('a', { class: cls, href, target: '_blank', rel: 'noopener noreferrer', text }) : null; };
// "question | answer" lines. Stops at the first line that is not in that shape instead of dropping it.
export function parseFaqs(text) {
  const faqs = [];
  for (const [i, raw] of String(text || '').split('\n').entries()) {
    const l = raw.trim(); if (!l) continue;
    const [q, ...a] = l.split('|'); const x = { q: q.trim(), a: a.join('|').trim() };
    if (!x.q || !x.a) return { bad: { line: i + 1, text: l } };
    faqs.push(x);
  }
  return { faqs };
}
export const faqProblem = (bad) => `Line ${bad.line} needs a question, then |, then the answer. It reads: "${bad.text.length > 60 ? bad.text.slice(0, 60) + '…' : bad.text}". Nothing was saved.`;

// ---- API ----
export class ApiError extends Error { constructor(status, message, body) { super(message); this.status = status; this.body = body; } }
// The server's own sentence when it sent one that is meant for people; otherwise what the number of the answer means.
const refusal = (status, json) => (json?.error && json.error !== 'rate limit exceeded' ? json.error : status === 429 ? 'Too many requests at once. Wait a minute and try again.' : status >= 500 ? 'The server is not answering just now. Try again in a minute.' : `The server refused this (${status}).`);
// `onUnauthorized` is called when the server no longer accepts the key. If it returns true the page is
// on its way back to the sign-in gate, and the call never settles, so nothing behind it reports an error.
export function client(getKey, { onUnauthorized } = {}) {
  return async function call(method, path, body, headers = {}) {
    let res;
    try { res = await fetch(path, { method: method === 'SOUND' ? 'GET' : method, headers: { 'x-api-key': getKey() || '', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch { throw new ApiError(0, 'No connection to the server. Check your internet and try again.'); }
    const sent = Date.parse(res.headers.get('date') || ''); if (sent) skew = sent - Date.now();
    if (method === 'SOUND' && res.ok) { try { return await res.blob(); } catch { throw new ApiError(0, 'The recording did not arrive whole. Try again in a moment.'); } }
    let json = null; try { json = await res.json(); } catch { /* not json */ }
    if (res.status === 401 && onUnauthorized?.()) return new Promise(() => {});
    if (!res.ok) throw new ApiError(res.status, refusal(res.status, json), json);
    if (json === null) throw new ApiError(res.status, 'The server sent an answer that could not be read. Try again in a moment.');
    return json;
  };
}
// A recording is handed out only for the key, so it cannot be a plain link: it is fetched ('SOUND' above) and played
// here. `api` already acts for the right account.
export function listen(call, api) {
  if (!call?.recordingUrl) return null;
  const say = 'Listen to the recording', box = h('div', { class: 'sound' });
  const b = h('button', { class: 'btn small quiet', type: 'button', text: say, onclick: async () => {
    b.disabled = true; b.textContent = 'Fetching the recording';
    try {
      const player = h('audio', { controls: true, 'aria-label': 'Recording of the call', src: URL.createObjectURL(await api('SOUND', `/api/v1/calls/${encodeURIComponent(call.engine)}/${encodeURIComponent(call.callId)}/recording`)) });
      box.replaceChildren(player); player.play().catch(() => {}); // a browser may want one more press on the player itself
    } catch (e) { fail(e); b.disabled = false; b.textContent = say; }
  } });
  box.append(b);
  return box;
}
// One way out when a key stops working (replaced, switched off, account closed): forget it and go back
// to the sign-in gate, which says why. The same on every page and for every button.
const NOTE = 'tcc_signin_note';
export const KEY_GONE = 'Your key no longer works. It may have been replaced or switched off. Sign in again with the current key.';
let leaving = false;
// The key of somebody who is signed in. It is kept for this tab only, unless the person asked to stay signed in on
// this device: then it stays until they sign out, or until it stops working.
export const keyOf = (storage) => sessionStorage.getItem(storage) || localStorage.getItem(storage) || '';
export function keepKey(storage, key, stay = false) { sessionStorage.setItem(storage, key); if (stay) localStorage.setItem(storage, key); }
export function dropKey(storage) { sessionStorage.removeItem(storage); localStorage.removeItem(storage); }
export function signedOut(storage, note = KEY_GONE) {
  if (leaving) return true;
  leaving = true; dropKey(storage); sessionStorage.setItem(NOTE, note); location.reload();
  return true;
}

// ---- feedback ----
// An open dialog sits in the browser's top layer and makes the rest of the page inert, so a toast on
// <body> would be drawn under it and never read out. The toast therefore lives in the top-most open
// dialog, and moves when that dialog closes or a new one opens.
const topDialog = () => [...document.querySelectorAll('dialog[open]')].pop() || null;
const toastHome = () => topDialog() || document.body;
let toastTimer;
export function toast(message, bad = false) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: bad ? 'alert' : 'status' }, icon(bad ? 'alert' : 'check', 20), h('span', { text: message }));
  toastHome().append(t); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), bad ? 6000 : 3200);
}
// A short reason is a toast. A long one is the server's own account of what has to be put right (why no invoice
// can be issued yet, what its storage needs): it is several sentences, so it stays on screen, whole, until closed.
export function fail(e) {
  if (e?.body?.code === 'EXAMPLE') return inExample('takes effect at once.');
  const message = e?.message || 'Something went wrong.';
  if (message.length <= 160) return toast(message, true);
  const d = dialog('This could not be done', h('p', { role: 'alert', text: message }), [h('button', { class: 'btn small', type: 'button', text: 'Close', onclick: () => d.close() })]);
}
// A problem with one field is written under that field and stays until it is put right.
export function flag(control, message) {
  const f = control.closest('.field');
  let p = f?.querySelector('.problem');
  if (!message) { p?.remove(); control.removeAttribute('aria-invalid'); control.removeAttribute('aria-describedby'); return false; }
  if (!f) { toast(message, true); control.focus(); return true; }
  if (!p) { p = h('span', { class: 'problem', role: 'alert', id: `${control.id}-problem` }); f.append(p); control.addEventListener('input', () => flag(control, ''), { once: true }); }
  p.textContent = message; control.setAttribute('aria-invalid', 'true'); control.setAttribute('aria-describedby', p.id); control.focus();
  return true;
}

// `side` opens it at the side of the screen, for reading a record while the list stays in view; `sub` is a line under
// the title (text or a node). A side window closes when the page beside it is pressed. On a phone both come from below.
export function dialog(title, body, actions = [], { side = false, sub = null } = {}) {
  const id = nextId('dlg');
  const d = h('dialog', { 'aria-labelledby': id, class: side ? 'sheet' : null }, h('header', {}, h('div', {}, h('h2', { id, text: title }), sub ? h('p', {}, sub) : null), h('button', { class: 'x', type: 'button', 'aria-label': 'Close', title: 'Close', onclick: () => d.close() }, icon('close', 22))), h('div', { class: 'body' }, body),
    actions.length ? h('footer', {}, actions) : null);
  d.addEventListener('close', () => {
    const t = d.querySelector('.toast'); if (t) toastHome().append(t);
    d.remove();
    // The button that opened the dialog may be gone (the page behind was redrawn). Never leave the keyboard on nothing.
    if (!document.activeElement || document.activeElement === document.body) (topDialog()?.querySelector('.x') || document.getElementById('main'))?.focus({ preventScroll: true });
  });
  if (side) d.addEventListener('pointerdown', (e) => { if (e.target === d) d.close(); });
  document.body.append(d); d.showModal();
  const t = document.querySelector('.toast'); if (t && !d.contains(t)) d.append(t);
  return d;
}
export const sheet = (title, body, actions = [], opts = {}) => dialog(title, body, actions, { ...opts, side: true });
// A small list of things to do, opened from a button: menu(button, [{ label, icon, run, danger }]).
export function menu(from, items) {
  const box = h('div', { class: 'menu', popover: 'auto', role: 'menu' }, items.filter(Boolean).map((i) => h('button', { type: 'button', role: 'menuitem', class: i.danger ? 'danger' : null, onclick: () => { box.hidePopover(); i.run(); } }, i.icon ? icon(i.icon) : null, i.label)));
  const all = () => [...box.querySelectorAll('button')];
  box.addEventListener('keydown', (e) => { const l = all(), at = l.indexOf(document.activeElement), to = e.key === 'ArrowDown' ? l[(at + 1) % l.length] : e.key === 'ArrowUp' ? l[(at - 1 + l.length) % l.length] : null; if (to) { e.preventDefault(); to.focus(); } });
  box.addEventListener('toggle', (e) => { if (e.newState === 'closed') { box.remove(); from.setAttribute('aria-expanded', 'false'); if (!document.activeElement || document.activeElement === document.body) from.focus(); } });
  toastHome().append(box); box.showPopover(); from.setAttribute('aria-expanded', 'true');
  const b = from.getBoundingClientRect(), w = box.offsetWidth, t = box.offsetHeight;
  box.style.left = `${Math.max(8, Math.min(b.right - w, innerWidth - w - 8))}px`; box.style.top = `${b.bottom + t + 6 > innerHeight ? Math.max(8, b.top - t - 6) : b.bottom + 6}px`;
  all()[0]?.focus();
}
// A button that is switched off while something is done, or taken away, loses the keyboard to the top of the page. This
// gives it back, unless it has gone somewhere else meanwhile (to the box that has to be put right, say).
export const focusAgain = (el) => { const at = document.activeElement; if ((!at || at === document.body || at.disabled) && el?.isConnected) el.focus(); };
// `fn` does the work. It may return a sentence to show once the question has closed, or a function to run then.
export function confirmDo(title, message, label, fn, danger = false, keep = 'Keep as is') {
  const go = h('button', { class: 'btn small' + (danger ? ' danger' : ''), type: 'button', text: label });
  const d = dialog(title, typeof message === 'string' ? h('p', { text: message }) : message, [h('button', { class: 'btn small quiet', type: 'button', text: keep, onclick: () => d.close() }), go]);
  go.addEventListener('click', async () => {
    go.disabled = true;
    try { const after = await fn(); d.close(); if (typeof after === 'string') toast(after); else if (typeof after === 'function') after(); }
    catch (e) { fail(e); go.disabled = false; focusAgain(go); }
  });
  return { dialog: d, go };
}
// /portal/example, the portal on made-up records for somebody who is only looking (services/example.js). What cannot be
// done or opened there says what it would do, instead of failing or leading nowhere.
export const EXAMPLE = 'example' in (globalThis.document?.body?.dataset || {});
export const inExample = (what) => { const d = dialog('This works in your own portal', h('p', { text: `This ${what} You are looking at an example with made-up data, so nothing is saved, sent or called.` }), [button('Go on looking', { kind: 'quiet', onclick: () => d.close() }), h('a', { class: 'btn small', href: '/#ask', text: 'Request a demo' })]); };
// Runs `fn` once the page that holds `node` has been left for another one.
export function onLeave(node, fn) {
  const main = document.getElementById('main'), see = new MutationObserver(() => { if (node.isConnected) return; see.disconnect(); fn(); });
  if (main) setTimeout(() => see.observe(main, { childList: true }), 400);
}
// Copy for the person when the browser allows it. When it does not, select the text so one keystroke
// copies it, and only then say that it is selected.
export async function copy(text, from) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); }
  catch {
    if (!from) return toast('Could not copy it for you. Select the text and copy it by hand.', true);
    const r = document.createRange(); r.selectNodeContents(from);
    const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    toast('Could not copy it for you. The text is selected: press Ctrl+C, or Cmd+C on a Mac.', true);
  }
}

// ---- building blocks ----
const TAG = { active: 'good', paid: 'good', completed: 'good', confirmed: 'good', enquiry: 'info', done: 'good', live: 'good', running: 'good', positive: 'good', hot: 'bad', hot_lead: 'warn',
  trial: 'info', issued: 'warn', draft: '', queued: 'info', calling: 'info', callback: 'info', warm: 'warn', retry: 'warn', paused: 'warn', 'dry-run': 'warn',
  needs_human: 'warn', message: 'info', open: 'warn', simulated: 'warn', already_paid: 'good', booked: 'good', wrong_number: '',
  failed: 'bad', churned: 'bad', opt_out: 'bad', blocked: 'bad', cancelled: 'bad', negative: 'bad', not_interested: '', no_response: '', cold: '',
  unknown: 'warn', warn: 'warn', info: 'info' }; // 'warn' and 'info' are used by pages that write their own label
// Values whose own name would not say enough. 'unknown' is a call the voice service never confirmed that it dialled.
const LABEL = { unknown: 'Not confirmed', needs_human: 'Wants a person', callback: 'Asked for a later call', no_response: 'Nobody spoke', opt_out: 'Wants no more calls' };
export const named = (value) => LABEL[value] || words(value);
export const tag = (value, label) => h('span', { class: 'tag ' + (TAG[value] ?? ''), text: label || named(value) });
// How one call went, in a list or in its own window.
export const callTag = (c) => (c.status === 'completed' ? tag(c.outcome || 'completed') : c.status === 'failed' ? tag('failed', 'Did not connect') : c.status === 'queued' ? tag('queued', 'Being placed') : tag(c.status));
export const UNCONFIRMED = 'The voice service did not confirm whether this call started, so the phone may or may not have rung. It counts as one of today\'s calls to this number.';

// A table on a wide screen; on a narrower one app.css draws every row as a card, with the column's name beside each value
// (data-label). A column is { label, cell } and, where it helps, r (figures, set to the right), main (heads the card),
// wide (a sentence: it gets the full width of the card) and time (a date and time, kept on one line). Drawn as cards
// the elements are no longer a table to a screen reader, so what they are is said with roles. Long lists show `page`
// rows at a time. `total` is how many there are in all, for a list of which the service sent only the first part.
export function table(cols, rows, { onRow, empty = 'Nothing here yet.', page = 50, total = 0 } = {}) {
  if (!rows?.length) return h('p', { class: 'empty', text: empty });
  const kind = (c) => ['r', 'main', 'wide', 'time'].filter((k) => c[k]).join(' ') || null;
  const cell = (c, r) => { const td = h('td', { class: kind(c), role: 'cell', 'data-label': c.label || null }, c.cell(r)); if (!td.children.length && !td.textContent.trim()) td.classList.add('none'); return td; };
  // A link or a button in a row does its own work: pressing it must not open the row as well.
  const inner = (e) => e.target.closest('a,button,input,select,label,summary');
  const row = (r) => h('tr', onRow ? { class: 'go', role: 'row', tabindex: 0, onclick: (e) => { if (!inner(e)) onRow(r); }, onkeydown: (e) => { if (e.key === 'Enter' && !inner(e)) onRow(r); } } : { role: 'row' }, cols.map((c) => cell(c, r)));
  const body = h('tbody', { role: 'rowgroup' }, rows.slice(0, page).map(row));
  const more = rows.length > page ? h('button', { class: 'btn small quiet more', type: 'button', onclick: () => { const at = body.children.length; body.append(...rows.slice(at, at + page).map(row)); left(); if (onRow) body.children[at]?.focus({ preventScroll: true }); } }) : null;
  const left = () => { if (more) { more.hidden = body.children.length >= rows.length; more.textContent = `Show more (${num(body.children.length)} of ${num(Math.max(total, rows.length))} shown)`; } };
  const cut = total > rows.length ? h('p', { class: 'muted count', text: `Only the first ${num(rows.length)} of ${num(total)} can be listed here.` }) : null;
  left();
  return h('div', { class: 'scroll' }, h('table', { class: 't', role: 'table' },
    h('thead', { role: 'rowgroup' }, h('tr', { role: 'row' }, cols.map((c) => h('th', { class: kind(c), role: 'columnheader', scope: 'col', text: c.label })))), body), more, cut);
}

// A figure that is not a number yet ("None yet") is set quietly, so it does not shout like a result.
// `icon` puts a picture before its name.
export const kpis = (items) => h('dl', { class: 'kpis' }, items.filter(Boolean).map((i) => h('div', { class: 'kpi' + (i.alert ? ' alert' : '') }, h('dt', {}, i.icon ? icon(i.icon, 18) : null, i.label), h('dd', { class: i.quiet ? 'quiet' : '' }, i.value, i.note ? h('small', { text: i.note }) : null))));

// Meter: one ratio against a limit. State is written in words as well as shown by colour.
// Used and left come from ONE rounded figure (a tenth of a minute, as on the invoice), so they always add up to the limit.
export function meter({ value, limit, unit = 'minutes', mini = false, trial = false, rate = null }) {
  const used = Math.round((Number(value) || 0) * 10) / 10;
  const gap = Math.round(Math.abs(limit - used) * 10) / 10;
  const pct = limit > 0 ? (used / limit) * 100 : 0;
  const full = limit > 0 && used >= limit, over = full && used > limit;
  const state = full ? 'crit' : pct >= 80 ? 'warn' : '';
  // A trial is one allowance for the whole trial and is never billed, so it must not talk about "this month" or extra charges.
  const note = trial ? (full ? `The trial ${unit} are used up. Outgoing calls are held back until the account moves to a paid plan.` : `A trial has ${num(limit)} ${unit} in all, for the whole trial, not for each month.`)
    : full ? `${over ? `Over the plan by ${num(gap, 1)} ${unit}.` : `All ${num(limit)} ${unit} are used.`} Each further minute ${rate ? `costs ${inr(rate)} plus GST` : 'is charged extra'}.` : `${num(gap, 1)} ${unit} left this month.`;
  const what = trial ? `trial ${unit}` : unit; // the figures of a trial are for the whole trial, and the meter says so
  return h('div', { class: `meter ${state}${mini ? ' mini' : ''}`, role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': limit, 'aria-valuenow': used, 'aria-label': `${num(used, 1)} of ${num(limit)} ${what} used` },
    h('div', { class: 'top' }, h('span', {}, h('b', { text: num(used, 1) }), ` of ${num(limit)} ${mini ? '' : what}`), h('span', { text: `${full ? Math.round(pct) : Math.floor(pct)}%${over ? ' — over plan' : full ? ' — all used' : state === 'warn' ? ' — nearly used' : ''}` })),
    h('div', { class: 'bar' }, h('i', { style: `width:${Math.min(100, pct)}%` })),
    mini ? null : h('p', { class: 'note', text: note }));
}

// A column chart for one series. Every bar is focusable and announces its own value. `pts` are { v, label }, `what` names
// the whole chart, and `axis` holds the words under it.
function chart(pts, { unit, what, axis }) {
  const max = Math.max(...pts.map((p) => p.v)), one = unit.replace(/s$/, '');
  const say = (v) => `${num(v)} ${v === 1 ? one : unit}`;
  const wrap = h('div', { class: 'chart' });
  const tip = h('div', { class: 'tip', hidden: true });
  const show = (p, node) => { tip.replaceChildren(h('b', { text: num(p.v) }), ` ${p.v === 1 ? one : unit}, ${p.label}`); tip.hidden = false; tip.style.left = `${node.offsetLeft + node.offsetWidth / 2}px`; tip.style.top = `${node.offsetTop + node.offsetHeight * (1 - p.v / max) - 6}px`; };
  const bars = h('div', { class: 'cols-chart', role: 'group', 'aria-label': what }, pts.map((p) => {
    const b = h('button', { class: 'c', type: 'button', 'aria-label': `${p.label}: ${say(p.v)}` }, h('i', { style: `height:${(p.v / max) * 100}%` }));
    b.addEventListener('pointerenter', () => show(p, b)); b.addEventListener('focus', () => show(p, b));
    b.addEventListener('pointerleave', () => { tip.hidden = true; }); b.addEventListener('blur', () => { tip.hidden = true; });
    return b;
  }));
  wrap.append(bars, tip, h('div', { class: 'axis' }, axis(say(max)).map((t) => h('span', { text: t }))));
  return wrap;
}
// The days of one month (India time). The chart draws the month the figures belong to: the whole month once it is over, and up to
// today while it is running. It never guesses the period from this computer's clock.
export function columns(byDay, { month = istMonth(), unit = 'calls' } = {}) {
  const [y, mo] = String(month).split('-').map(Number);
  const today = istDay(), running = month === today.slice(0, 7);
  const last = month > today.slice(0, 7) ? 0 : running ? Number(today.slice(8)) : new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const pts = [];
  for (let d = 1; d <= last; d++) { const k = `${month}-${String(d).padStart(2, '0')}`; pts.push({ k, v: byDay?.[k] || 0, label: new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) }); }
  const max = Math.max(0, ...pts.map((p) => p.v));
  const span = running ? `${monthName(month)} so far` : monthName(month);
  if (!max) return h('p', { class: 'muted', text: `No ${unit} in ${span}.` });
  return chart(pts, { unit, what: `${words(unit)} per day, ${span}`, axis: (most) => [pts[0].label, `Busiest day: ${most}`, pts[pts.length - 1].label] });
}
// The 24 hours of the day, added up over a whole month.
export function hourly(byHour, { unit = 'calls', span = '' } = {}) {
  const pts = Array.from({ length: 24 }, (_, i) => ({ v: byHour?.[i] || 0, label: `${hour(i)} to ${hour(i + 1)}` }));
  if (!pts.some((p) => p.v)) return h('p', { class: 'muted', text: `No ${unit}${span ? ` in ${span}` : ''}.` });
  return chart(pts, { unit, what: `${words(unit)} by the hour${span ? `, ${span}` : ''}`, axis: () => ['12 midnight', '6 am', '12 noon', '6 pm', '12 midnight'] });
}

// Ranked bars: one hue, largest first, the value written beside every bar.
export function ranked(obj, { empty = 'No data yet.' } = {}) {
  const rows = Object.entries(obj || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return h('p', { class: 'muted', text: empty });
  const max = rows[0][1];
  return h('div', { class: 'ranked' }, rows.map(([k, v]) => h('div', { class: 'row' }, h('span', { text: named(k) }), h('div', { class: 'trk' }, h('i', { style: `width:${(v / max) * 100}%` })), h('span', { class: 'v', text: num(v) }))));
}

// Nothing here yet: what will appear, and the button that starts it.
export const blank = ({ icon: pic = 'inbox', title, text, actions = [] }) => h('div', { class: 'blank' }, h('span', { class: 'pic' }, icon(pic, 30)), title ? h('h3', { text: title }) : null, text ? h('p', { text }) : null, actions.length ? h('div', { class: 'row-actions' }, actions) : null);
// The outline of a page while its figures are on their way.
export const skeleton = () => h('div', { class: 'skel', role: 'status', 'aria-label': 'Loading' }, ['34px;width:220px', '104px', '104px', '260px'].map((s) => h('i', { style: `height:${s}` })));
// The heading of one part of a page, with a line under it and its buttons beside it.
export const section = (title, sub, ...tools) => h('div', { class: 'sechead' }, h('div', {}, h('h2', { text: title }), sub ? h('p', { text: sub }) : null), tools.filter(Boolean).length ? h('div', { class: 'row-actions' }, tools) : null);
// The pink phone message. `rows` are [name, value]; a row without a value is left out. `marks` are the things that were
// done about it ("WhatsApp sent"), `actions` the buttons, `at` stands in the corner.
export const slip = ({ title, at, rows = [], marks = [], actions = [], done = false, level = 3 }) => h('article', { class: 'slip' + (done ? ' done' : '') }, h('div', { class: 'top' }, h(`h${level}`, { text: title }), at ? h('small', { text: at }) : null),
  h('dl', {}, rows.filter((r) => r && r[1] != null && r[1] !== '').map(([k, v]) => [h('dt', { text: k }), h('dd', {}, v)])), marks.length ? h('ul', { class: 'marks' }, marks.map((m) => h('li', {}, icon('check', 18), m))) : null, actions.filter(Boolean).length ? h('div', { class: 'acts' }, actions) : null);
// A list to choose from, shown as buttons in a row. The list stays what it is (its value, its 'change' event), so the
// code that reads it does not know the difference.
export function chips(control, label) {
  const box = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': label });
  const draw = () => { for (const b of box.children) { const on = b.dataset.v === control.value; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; } };
  box.append(...[...control.options].map((o) => h('button', { type: 'button', role: 'radio', 'data-v': o.value, text: o.textContent, onclick: () => { if (control.value === o.value) return; control.value = o.value; draw(); control.dispatchEvent(new Event('change', { bubbles: true })); } })));
  box.addEventListener('keydown', (e) => { const l = [...box.children], at = l.indexOf(document.activeElement), to = ['ArrowRight', 'ArrowDown'].includes(e.key) ? l[(at + 1) % l.length] : ['ArrowLeft', 'ArrowUp'].includes(e.key) ? l[(at - 1 + l.length) % l.length] : null; if (to) { e.preventDefault(); to.focus(); to.click(); } });
  control.addEventListener('change', draw); draw(); return box;
}

export const field = (label, control, hint) => { const id = control.id || (control.id = nextId('f')); return h('div', { class: 'field' }, h('label', { for: id, text: label }), control, hint ? h('span', { class: 'hint' }, hint) : null); };
export const input = (attrs = {}) => h('input', attrs);
export const select = (options, value, attrs = {}) => h('select', attrs, options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, words(o)]; return h('option', { value: v, selected: v === value, text: l }); }));

export function transcript(text) {
  const lines = String(text || '').split('\n').filter((l) => l.trim());
  if (!lines.length) return h('p', { class: 'muted', text: 'No transcript was recorded for this call, or it has passed the retention period.' });
  let last = null; // the name stands only where the other one begins to speak; a screen reader hears it every time
  return h('div', { class: 'transcript', tabindex: 0, role: 'group', 'aria-label': 'What was said' }, lines.map((l) => { const m = l.match(/^(user|assistant|agent|bot)\s*:\s*(.*)$/i); const ai = m && !/^user$/i.test(m[1]); const same = m && last === !!ai; last = m ? !!ai : null; return h('p', { class: (ai ? 'a' : '') + (same ? ' same' : '') }, h('b', { text: m ? (ai ? 'Assistant' : 'Caller') : '' }), h('span', { text: m ? m[2] : l })); }));
}

// ---- sign-in gate + app shell ----
// `note` (or the sentence left by signedOut) says why the person is being asked to sign in again.
// `points` are what the person gets for signing in; `stay` offers to remember the key on this device.
// `read` finds the key in what was typed or pasted (a whole message, sometimes); `not` is said when there is none in it.
const plainKey = (s) => (/^[\x21-\x7e]+$/.test(s.trim()) ? s.trim() : '');
// A client's key: tcck_ and 32 signs (util/ids.js). A phone writes the first letter large.
export const clientKey = (s) => (/tcck_(?:[\w-]{32}|[\w-]+)/i.exec(String(s))?.[0] || '').replace(/^tcck/i, 'tcck');
export function gate({ title, lead, label, hint, storage, check, onIn, note, points = [], stay = false, read = plainKey, not = 'That is not a key. Copy it again and paste it here.', line = 'Har call ka jawab. Pehli ring par.' }) {
  const left = sessionStorage.getItem(NOTE); sessionStorage.removeItem(NOTE);
  const err = h('p', { class: 'err', role: 'alert' });
  const key = input({ type: 'password', autocomplete: 'current-password', autocapitalize: 'off', spellcheck: 'false', required: true, id: 'key' });
  const see = h('button', { type: 'button', 'aria-label': 'Show the key', title: 'Show the key', 'aria-pressed': 'false', onclick: () => { const on = key.type === 'password'; key.type = on ? 'text' : 'password'; see.setAttribute('aria-pressed', String(on)); key.focus(); } }, icon('eye'));
  const keep = stay ? input({ type: 'checkbox', id: 'stay' }) : null;
  const btn = h('button', { class: 'btn', type: 'submit', text: 'Sign in' });
  const box = field(label, key, hint); key.after(see); const wrap = h('div', { class: 'keybox' }); key.before(wrap); wrap.append(key, see);
  const form = h('form', {}, h('div', {}, h('h1', { text: title }), h('p', { class: 'muted', style: 'margin-top:6px', text: lead })), box,
    keep ? h('label', { class: 'check' }, keep, h('span', {}, 'Keep me signed in on this device', h('small', { text: 'Only on a phone or computer that nobody else uses.' }))) : null, err, btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = '';
    const typed = read(key.value); if (!typed) { err.textContent = not; key.focus(); return; }
    btn.disabled = true; btn.textContent = 'Signing in';
    try { const data = await check(typed); keepKey(storage, typed, !!keep?.checked); onIn(data); }
    catch (ex) { err.textContent = ex.status === 401 || ex.status === 403 ? 'That key was not accepted. Check it and try again.' : ex.message; btn.disabled = false; btn.textContent = 'Sign in'; key.focus(); key.select(); }
  });
  document.body.replaceChildren(h('main', { class: 'gate' },
    h('div', { class: 'pitch' }, h('a', { class: 'brand', href: '/' }, h('img', { src: '/assets/icon.svg', alt: '' }), 'AI phone receptionist'), h('div', {}, h('h2', { text: line }), points.length ? h('ul', {}, points.map((p) => h('li', {}, icon('check'), h('span', { text: p })))) : null)),
    h('div', { class: 'hold' }, form)));
  err.textContent = note || left || ''; // written after the alert is on the page, so that it is read out
  key.focus();
}

// `nav` is a list of { id, label, icon, view } and, where it helps, group (a heading above it in the menu), tab (it has
// its own place in the bar at the bottom of a phone; four at most, the rest are behind "More"), hidden and under (a page
// that is opened from another one). `find(words)` answers with [{ label, sub, icon, run }] for the search window.
export function shell({ name, note, nav, storage, start, find }) {
  const main = h('main', { class: 'main', id: 'main', tabindex: -1 });
  const seen = nav.filter((n) => !n.hidden), buttons = {}, counts = {}; // buttons: every button that leads to a page
  let current = null, turn = 0;
  const mark = () => h('span', { class: 'mark', 'aria-hidden': 'true', text: (String(name).match(/[\p{L}\p{N}]+/gu) || ['A']).filter((w) => !/^(the|m|s|shri|sri|new|dr)$/i.test(w)).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || 'A' });
  const badge = (n) => { const b = h('span', { class: 'badge' }); (counts[n.id] ||= []).push(b); b.hidden = true; return b; };
  const lead = (n, el) => { (buttons[n.id] ||= []).push(el); return el; };
  const list = (after) => seen.flatMap((n, i) => [n.group && n.group !== seen[i - 1]?.group ? h('div', { class: 'grp', text: n.group }) : null, lead(n, h('button', { class: 'navb', type: 'button', onclick: () => { after?.(); go(n.id); } }, icon(n.icon || 'list'), h('span', { text: n.label }), badge(n)))]);
  const signOut = () => { dropKey(storage); location.reload(); };
  const out = () => h('button', { class: 'navb', type: 'button', onclick: signOut }, icon('leave'), 'Sign out');
  // Every page has its own place in the browser's history (#calls), so that Back goes to the page before instead of
  // leaving, and a reload stays where it was. Only the name of the page is in the address, never whose page it is.
  async function go(id, arg, { move = true } = {}) {
    let item = nav.find((n) => n.id === id) || nav[0];
    if (item.hidden && arg == null) item = nav[0]; // such a page is about one client, and the address does not say which
    if (move) history[current === item.id || !current ? 'replaceState' : 'pushState']({ id: item.id, arg: arg ?? null }, '', `#${item.id}`);
    current = item.id;
    const mine = ++turn; // two clients opened one after the other are the same page: only the last one asked for is shown
    light();
    const wait = setTimeout(() => { if (mine === turn) main.replaceChildren(skeleton()); }, main.childElementCount ? 180 : 0); // a page that is there at once does not flicker
    try { const view = await item.view(arg); if (mine === turn) { clearTimeout(wait); main.replaceChildren(...[].concat(view).filter(Boolean)); main.focus({ preventScroll: true }); window.scrollTo(0, 0); } }
    catch (e) {
      clearTimeout(wait);
      if (e.status === 401) { signedOut(storage); return; }
      if (mine !== turn) return;
      main.replaceChildren(h('div', { class: 'notice bad' }, h('strong', { text: 'This page could not be loaded. ' }), e.message), h('button', { class: 'btn small', type: 'button', text: 'Try again', onclick: () => go(id, arg) }));
    }
  }
  const four = [...seen.filter((n) => n.tab), ...seen.filter((n) => !n.tab)].slice(0, 4);
  const moreButton = h('button', { type: 'button', onclick: () => { const d = dialog('Menu', h('nav', { class: 'morelist', 'aria-label': 'Sections' }, list(() => d.close()), h('div', { class: 'grp' }), out())); light(); } }, icon('more', 23), 'More', h('span', { class: 'badge', hidden: true }));
  // Marks the page that is open wherever a button leads to it. Buttons of a menu that was closed are forgotten.
  function light() {
    const on = nav.find((n) => n.id === current)?.under || current;
    for (const [k, l] of Object.entries(buttons)) { buttons[k] = l.filter((b) => b.isConnected || b.closest('.shell')); for (const b of l) if (k === on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
    if (four.some((n) => n.id === on)) moreButton.removeAttribute('aria-current'); else moreButton.setAttribute('aria-current', 'page');
    for (const id of Object.keys(numbers)) setBadge(id, numbers[id]);
  }
  const numbers = {}; // how many are waiting on a page; shown beside its name, and on "More" when the page is behind it
  function setBadge(id, n) {
    numbers[id] = Number(n) || 0;
    for (const b of counts[id] || []) { b.hidden = !numbers[id]; b.textContent = numbers[id] > 99 ? '99+' : String(numbers[id]); b.setAttribute('aria-label', `${numbers[id]} waiting`); }
    const rest = Object.entries(numbers).filter(([k]) => !four.some((x) => x.id === k)).reduce((a, [, v]) => a + v, 0), m = moreButton.querySelector('.badge'); m.hidden = !rest; m.textContent = rest > 99 ? '99+' : String(rest);
  }
  // ---- jump: a page by its name, or whatever `find` answers ----
  function jump() {
    if (topDialog()) return;
    const box = input({ type: 'search', autocomplete: 'off', 'aria-label': 'Search', placeholder: find ? 'A page, a name or a number' : 'Go to a page', maxlength: 60 }), ul = h('ul'); let asked = 0, wait;
    const row = (r) => h('li', {}, h('button', { type: 'button', onclick: () => { d.close(); r.run(); } }, icon(r.icon || 'right'), h('span', {}, r.label, r.sub ? h('small', { text: r.sub }) : null)));
    const pages = () => { const w = box.value.trim().toLowerCase(); return seen.filter((n) => !w || n.label.toLowerCase().includes(w)).map((n) => row({ label: n.label, icon: n.icon, run: () => go(n.id) })); };
    const draw = async () => {
      const mine = ++asked, w = box.value.trim(); ul.replaceChildren(...pages());
      if (!find || w.length < 3) return;
      try { const got = await find(w); if (mine === asked) { ul.append(...got.map(row)); if (!ul.childElementCount) ul.append(h('li', { class: 'empty', text: 'Nothing found. Check the spelling, or try a part of the number.' })); } } catch { /* the pages are still there */ }
    };
    box.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(draw, 200); });
    const d = dialog('Search', h('div', { class: 'jump stack' }, box, ul));
    d.addEventListener('keydown', (e) => { const l = [box, ...ul.querySelectorAll('button')], at = l.indexOf(document.activeElement); if (e.key === 'Enter' && at === 0) { e.preventDefault(); l[1]?.click(); } const to = e.key === 'ArrowDown' ? l[Math.min(at + 1, l.length - 1)] : e.key === 'ArrowUp' ? l[Math.max(at - 1, 0)] : null; if (to) { e.preventDefault(); to.focus(); } });
    draw(); box.focus();
  }
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); jump(); } });
  document.body.replaceChildren(h('div', { class: 'shell' },
    h('aside', { class: 'side' }, h('div', { class: 'who' }, mark(), h('div', {}, name, note ? h('small', { text: note }) : null)), h('button', { class: 'find', type: 'button', onclick: jump }, icon('search', 18), 'Search', h('kbd', { text: /Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K' })),
      h('nav', { 'aria-label': 'Sections' }, list()), h('div', { class: 'out' }, out())),
    h('header', { class: 'topbar' }, mark(), h('strong', { text: name }), h('button', { type: 'button', 'aria-label': 'Search', onclick: jump }, icon('search', 22))),
    main,
    h('nav', { class: 'tabs', 'aria-label': 'Main sections' }, four.map((n) => lead(n, h('button', { type: 'button', onclick: () => go(n.id) }, icon(n.icon || 'list', 23), n.short || n.label, badge(n)))), moreButton)));
  window.addEventListener('popstate', (e) => { for (const d of document.querySelectorAll('dialog[open]')) d.close(); go(e.state?.id || location.hash.slice(1), e.state?.arg ?? undefined, { move: false }); });
  go(start || history.state?.id || location.hash.slice(1), start ? undefined : history.state?.arg ?? undefined);
  return { go, badge: setBadge };
}

// ---- placing one call by hand ----
// Why a call was refused, in the service's own words, plus what the refusal is about: this number, the time, or
// the whole account. The service says which (`scope`); for an older answer without it, the reason code decides.
const SCOPE = { OUTSIDE_WINDOW: 'time', CLIENT_INACTIVE: 'account', MINUTE_CAP: 'account', DLT_REQUIRED: 'account', AGENT_NOT_LIVE: 'account' };
const SCOPE_NOTE = { time: 'Nothing is wrong with this number. The same call can go through later.', contact: 'This is about this number only. Other numbers are not affected.', account: 'This is about the account, not about this number. Other numbers are held back in the same way.' };
export const refusalScope = (r) => (SCOPE_NOTE[r?.scope] ? r.scope : SCOPE[r?.code] || (r?.blocked ? 'contact' : null));
// `agents` are the outgoing assistants ({key,label,category,vars,required}); `send` posts the call and resolves with
// the service's answer, which is shown as it is: placed, simulated, or the rule that stopped it. `onPlaced` runs
// whenever a call record was written (placed, simulated, failed at once or not confirmed), so the page behind
// can show it. `notLive` says what to do when the assistant has not been set up on the voice engine yet.
export function placeCallDialog({ agents, send, onPlaced, notLive = 'This kind of call is not switched on yet. Ask us to set it up, then try again.' }) {
  if (!agents.length) { toast('This account has no outgoing assistants.', true); return; }
  const to = input({ type: 'tel', inputmode: 'tel', autocomplete: 'off', required: true, placeholder: '98290 12345' });
  const pick = select(agents.map((a) => [a.key, a.label]), agents[0].key);
  const blanks = h('div', { class: 'stack' });
  const out = h('div', { role: 'status', 'aria-live': 'polite' });
  // A sales call needs the person's consent on record. A reference to it can be handed over with the call.
  const consent = input({ autocomplete: 'off', maxlength: 120 });
  const consentField = field('How this person agreed to sales calls', consent, 'Optional. For example: form of 12 May. Leave it blank if their permission is already recorded.');
  let fields = {};
  const draw = () => {
    const a = agents.find((x) => x.key === pick.value);
    // `required` are the blanks the script cannot do without; the others are spoken only when given.
    // An answer without the list marks nothing as optional.
    const must = Array.isArray(a.required) ? a.required : a.vars;
    fields = Object.fromEntries(a.vars.map((v) => [v, input({ autocomplete: 'off', 'aria-required': must.includes(v) ? 'true' : null })]));
    blanks.replaceChildren(...a.vars.map((v) => field(must.includes(v) ? words(v) : `${words(v)} (optional)`, fields[v])));
    consentField.hidden = a.category !== 'promotional';
  };
  pick.addEventListener('change', draw); draw();
  const refused = (r) => {
    const missing = (Array.isArray(r?.missing) ? r.missing : []).filter((v) => fields[v]);
    if (r?.code === 'MISSING_VARIABLES' && missing.length) {
      // Every blank the service names is marked; the last one first, so that the keyboard ends on the first.
      for (const v of [...missing].reverse()) flag(fields[v], 'The assistant says this on the call, so it cannot be left blank.');
      return out.replaceChildren(h('div', { class: 'notice bad' }, h('strong', { text: 'Not placed. ' }), `Fill in: ${missing.map(words).join(', ')}.`));
    }
    // These two were dialled, or may have been: there is a record on the call list, so "not placed" would be wrong.
    if (r?.code === 'DIAL_UNCONFIRMED') { out.replaceChildren(h('div', { class: 'notice' }, h('strong', { text: 'Not confirmed. ' }), r.error || UNCONFIRMED)); return onPlaced?.(r); }
    if (r?.code === 'CALL_FAILED') {
      out.replaceChildren(h('div', { class: 'notice bad' }, h('strong', { text: 'Not connected. ' }), r.error || 'The call could not be connected.', r.failureReason ? h('div', { class: 'muted', text: `Reason given: ${words(r.failureReason).toLowerCase()}.` }) : null));
      return onPlaced?.(r);
    }
    // A missing blank or an assistant that is not set up already says what to do; the note is for the calling rules.
    // A voice engine that did not take the call (502) is no rule about this number, so it gets no such note either.
    const live = r?.code === 'AGENT_NOT_LIVE', note = live || r?.code === 'MISSING_VARIABLES' || r?.status === 502 ? null : SCOPE_NOTE[refusalScope(r)];
    out.replaceChildren(h('div', { class: 'notice bad' }, h('strong', { text: 'Not placed. ' }), live ? notLive : r?.reason || r?.error || words(r?.code || 'unknown reason'), note ? h('div', { class: 'muted', text: note }) : null));
  };
  const go = h('button', { class: 'btn', type: 'button', text: 'Place call', onclick: async () => {
    if (!phone(to.value)) { flag(to, PHONE_HELP); return; }
    go.disabled = true; out.replaceChildren();
    try {
      const variables = Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value.trim()]).filter(([, v]) => v));
      const ref = consentField.hidden ? '' : consent.value.trim();
      const r = await send({ agent: pick.value, to_number: to.value.trim(), variables, ...(ref ? { consent_ref: ref } : {}) });
      if (r.ok) { out.replaceChildren(h('div', { class: 'notice ok', text: r.dryRun ? 'Simulated. Calls are in dry run, so nothing was dialled; the call is logged so you can follow it through.' : 'Calling now. The result appears under Calls when the call ends.' })); onPlaced?.(r); }
      else refused(r);
    } catch (e) { refused({ ...(e.body || { error: e.message || 'The call could not be placed.' }), status: e.status, code: e.body?.code || (e.status === 409 ? 'AGENT_NOT_LIVE' : undefined) }); } // 409: the assistant is not on the voice engine yet
    go.disabled = false; focusAgain(go);
  } });
  return dialog('Place a call', [
    agents.length > 1 ? field('Kind of call', pick) : h('p', { class: 'muted', text: agents[0].label }),
    field('Mobile number', to, 'An Indian mobile number. Calling hours, the do-not-call list and consent rules apply to this call too.'),
    blanks, consentField, out,
  ], [go]);
}

// ---- a new calling list: when it starts, and how many times a number is tried ----
// Shared by the console and the portal. `read()` gives the fields to send, or null after pointing at the one
// that needs putting right. A start time is entered and shown as India time and sent as an exact instant.
export function campaignTiming() {
  const startHow = select([['draft', 'Not yet: save it as a draft'], ['now', 'As soon as it is created'], ['at', 'At a set time']], 'draft');
  // No `min` on the box: the browser would then refuse the form without a word while the box is hidden. The check is made in read().
  const at = input({ type: 'datetime-local' });
  const atField = field('Start time (India time)', at, 'Calls go out only inside calling hours. A start time outside them begins when they next open.');
  const tries = input({ type: 'number', min: 1, max: 5, step: 1, value: 2, inputmode: 'numeric' });
  atField.hidden = true;
  startHow.addEventListener('change', () => { atField.hidden = startHow.value !== 'at'; if (!atField.hidden && !at.value) at.value = istInput(new Date(now().getTime() + 3600000)); });
  return {
    fields: [h('div', { class: 'two' }, field('Start calling', startHow), field('Tries per number', tries, 'How many times to ring someone who does not answer. Between 1 and 5.')), atField],
    read() {
      const n = Number(tries.value);
      if (!Number.isInteger(n) || n < 1 || n > 5) { flag(tries, 'Enter a whole number from 1 to 5.'); return null; }
      if (startHow.value !== 'at') return { start: startHow.value === 'now', max_attempts: n };
      const iso = istToIso(at.value);
      if (!iso) { flag(at, 'Pick the date and the time to start.'); return null; }
      if (new Date(iso) <= now()) { flag(at, 'That time has already passed. Pick a later one, in India time.'); return null; }
      return { start: true, start_at: iso, max_attempts: n };
    },
  };
}
// A running list whose start time has not come yet is waiting, not calling. The server's clock is read to the
// second, so a list started "now" can look a moment ahead: only a start some seconds away counts as waiting.
export const campaignTag = (c) => (c.status === 'running' && c.startAt && new Date(c.startAt) - now() > 5000 ? tag('queued', `Starts ${when(c.startAt)}`) : tag(c.status));
// A campaign the dialer paused by itself says why (pauseReason). One paused by a person has no reason to show.
export const pausedWhy = (c) => (c?.status === 'paused' && c.pauseReason ? String(c.pauseReason) : '');

// Which columns the chosen assistant needs in the file. `required` are the blanks its script cannot do without;
// an answer without that list treats every blank as needed.
const mustHave = (a) => ['phone', ...(Array.isArray(a?.required) ? a.required : a?.vars || [])];
export function campaignNeeds(a, sales = '') {
  if (!a) return '';
  const must = mustHave(a), rest = a.vars.filter((v) => !must.includes(v));
  return `Every row needs these columns: ${must.join(', ')}.${rest.length ? ` Used when present: ${rest.join(', ')}.` : ''}${a.category === 'promotional' && sales ? ` ${sales}` : ''}`;
}
// A refused upload is explained under the list itself and stays there until the list is changed.
// True when the reason was about the list; anything else is left for the caller to show.
export function campaignProblem(ex, a, list) {
  const m = String(ex?.message || '');
  if (ex?.status !== 400 || !m) return false;
  // What every row needs is said in the form's own words. The columns the service found in the list are its own
  // sentence and are kept as it wrote them: a heading spelled differently is then plain to see.
  const found = /Columns found in the file: [^\n]*$/.exec(m)?.[0] || '';
  if (/^No contact could be added/.test(m) && Array.isArray(a?.required)) return flag(list, `No contact could be added. Every row needs a value in these columns: ${mustHave(a).join(', ')}. Add the missing columns with exactly those names, or fill in the empty values, then create the campaign again.${found ? ` ${found}` : ''}`);
  return /contact|phone number/i.test(m) ? flag(list, m.replace(/^./, (c) => c.toUpperCase())) : false;
}
// After an upload: how many people went on the list, which rows were left out and why, and what every row
// needs. Nothing is left out without a word; a list that went in whole gets one line.
export function campaignCreated(c) {
  const total = Number(c.total) || 0, left = Number(c.invalid) || 0, twice = Number(c.duplicates) || 0, skipped = Array.isArray(c.skipped) ? c.skipped : [];
  const added = `${num(total)} contact${total === 1 ? '' : 's'}`;
  if (!left && !twice) return toast(`Campaign created with ${added}.`);
  dialog('Campaign created', [
    h('div', { class: 'notice' }, h('strong', { text: `${added} ${total === 1 ? 'was' : 'were'} added. ` }), left ? `${num(left)} ${left === 1 ? 'row was' : 'rows were'} left out and will not be called.` : 'No row was left out.'),
    left ? [h('h2', { class: 'sub', style: 'margin:0', text: 'Rows left out, and why' }),
      h('ul', { class: 'plain' }, skipped.map((x) => h('li', { text: `Line ${x.row} of the file: ${x.reason}.` })), left > skipped.length ? h('li', { text: `And ${num(left - skipped.length)} more.` }) : null)] : null, // the service keeps the first 20 reasons
    twice ? h('p', { text: `${num(twice)} ${twice === 1 ? 'row repeated' : 'rows repeated'} a number that was already on the list. Each number is called once.` }) : null,
    Array.isArray(c.requiredColumns) ? h('p', { text: `This assistant needs these columns in every row: ${['phone', ...c.requiredColumns].join(', ')}.` }) : null,
    left ? h('p', { class: 'muted', text: 'To call the rows that were left out, correct them and upload them as a new campaign.' }) : null,
  ]);
}

// ---- one person on a calling list ----
// "cancelled" means the campaign was cancelled before this person was reached: no call failed, so it is not shown as a failure.
export const contactTag = (x) => (x.status === 'cancelled' ? h('span', { class: 'tag', text: 'Cancelled with the campaign' }) : tag(x.status));
// Why a contact is where it is. The dialer keeps a short code (lastCode); these are its plain words. A code that
// is not listed (a reason from the phone network, such as "busy") is shown as it came.
const CONTACT_WHY = {
  MISSING_VARIABLES: 'A detail the assistant speaks is missing for this row', DIAL_UNCONFIRMED: 'Could not confirm that the call started',
  FREQUENCY_CAP: 'Already called as often as allowed today', SUPPRESSED: 'On the do-not-call list', NO_CONSENT: 'No recorded consent for sales calls',
  DND_BLOCKED: 'On the national Do Not Disturb register', DND_UNAVAILABLE: 'The Do Not Disturb check could not be reached', INVALID_NUMBER: 'Not a valid phone number',
  REFUSED: 'Not allowed by the calling rules', engine_error: 'The voice service did not take the call', no_webhook: 'No result came back from the call',
  callback_requested: 'Asked to be called later',
};
export function contactResult(x) {
  const why = x.outcome ? named(x.outcome) : CONTACT_WHY[x.lastCode] || words(String(x.lastCode || '').toLowerCase());
  return x.status === 'retry' && x.nextAt ? `${why ? `${why}. ` : ''}Next try after ${when(x.nextAt)}` : why;
}

// ---- a calling list as a file or as pasted rows ----
export const LIST_HELP = 'Paste rows straight from Excel or Google Sheets, or upload a file separated by commas, semicolons or tabs. The first row is the column names. The phone column may be headed Phone, Mobile, Number, मोबाइल, फोन or नंबर; the name column Name or नाम.';
export const LIST_FILES = '.csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain,.xlsx,.xls'; // Excel's own files can be chosen, to be told what to do with them
const EXCEL = 'This is an Excel file. In Excel choose "Save as", then "CSV", and choose that file here. Or copy the rows in Excel and paste them instead.';
// The text of a chosen file. Excel's own files are packed (PK at the start; D0 CF in the old ones): as text they would be nonsense.
export async function listFrom(file) {
  const [a, b] = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (/\.(?:xls[xmb]?|ods|numbers)$/i.test(file.name) || (a === 0x50 && b === 0x4b) || (a === 0xd0 && b === 0xcf)) throw new Error(EXCEL);
  return new TextDecoder(a === 0xff && b === 0xfe ? 'utf-16le' : 'utf-8').decode(await file.arrayBuffer());
}
// The column that says how each person agreed to sales calls is called "permission" here; the service knows it as consent_ref.
export const PERMISSION = 'permission';
export const listToSend = (text) => String(text).replace(/[^\r\n]*[^\s][^\r\n]*/, (head) => (/consent_ref/i.test(head) ? head : head.replace(/(^|[,;\t])([\s"]*)permission(?=[\s"]*(?:$|[,;\t]))/i, '$1$2consent_ref')));

// ---- a call somebody has to deal with ----
// Why a call is on the follow-up list decides what to do about it (the call's followUpKind). A person who may
// have asked not to be called, or who asked about their data, is not "waiting for someone to ring back".
// Records from before the kinds existed have none: those were all waiting for a call back.
const RING_BACK = 'This caller is waiting for someone to ring back.';
const FOLLOW = {
  callback: { label: 'Ring back', tag: 'warn', what: RING_BACK },
  message: { label: 'Message', tag: 'info', what: RING_BACK },
  to_do: { label: 'To do', tag: 'info', what: 'Something was agreed on this call that the assistant cannot do itself. Do it, or ring the person if anything is unclear.' },
  check: { label: 'Check the call', tag: 'warn', what: 'Listen to this call. Nothing was blocked. If the person wants no more calls, add the number to the do-not-call list. If they were speaking about somebody else\'s number, block that number instead.' },
  data_request: { label: 'Data request', tag: 'warn', what: 'This person asked about their personal data. Nothing was deleted or sent automatically: answer the request yourself.' },
};
export const followKind = (c) => (FOLLOW[c?.followUpKind] ? c.followUpKind : c?.followUpReason === 'Message taken' ? 'message' : 'callback');
// Somebody is waiting for a ring only on these; the others are marked "handled", not "called back". A number that has
// been blocked since (the service says so on the call: doNotCall) is not to be rung any more, whatever was asked before.
const ringKind = (c) => ['callback', 'message', 'to_do'].includes(followKind(c));
export const wantsRingBack = (c) => ringKind(c) && !c?.doNotCall;
// Only somebody who waits for a ring is "called back"; where something had to be done or looked at, that is "handled".
export const wantsRing = (c) => wantsRingBack(c) && followKind(c) !== 'to_do';
export const doneWord = (c) => (wantsRing(c) ? 'Called back' : 'Handled');
const blockedSince = (c) => ringKind(c) && !!c?.doNotCall;
// The notice at the top of an open follow-up: the reason the service gave, then what to do. `more` is added after it.
// A call can be listed for more than one reason. Someone who is waiting for a ring and may also have asked not to
// be called (the call's optOutCheck) is listened to before anybody rings.
const alsoCheck = (call) => (call?.optOutCheck && followKind(call) !== 'check' ? ' Listen to the call before anyone rings: this person may also have asked not to be called, or not at certain times.' : '');
// A call to check where what was heard is a limit, not a "stop" (optOutCheck 'times': not at certain hours or on
// certain days). Nobody keeps such a limit for the business, so the notice says so.
const LIMITS = 'Listen to this call. Nothing was blocked, and no such limit is kept for you: this number can still be called in calling hours. If the person wants no more calls, add the number to the do-not-call list. If they asked only for other hours or days, make sure the next call to them respects that.';
const followWhat = (call) => (blockedSince(call) ? 'The number is on the do-not-call list, so do not ring back. Mark this as handled.' : (followKind(call) === 'check' && call?.optOutCheck === 'times' ? LIMITS : FOLLOW[followKind(call)].what) + alsoCheck(call));
export const followNotice = (call, more = '') => (call?.followUp === 'open' ? h('div', { class: 'notice' }, h('strong', { text: `${String(call.followUpReason || 'Callback needed').replace(/[.\s]+$/, '')}. ` }), followWhat(call), more ? ` ${more}` : '') : null);

// ---- one entry of a do-not-call list ----
// The reason is kept as a short code, or as the words somebody typed when they added the number.
const BLOCKED_WHY = { manual: 'Added by hand', opt_out: 'Asked not to be called', opt_out_on_call: 'Asked on a call not to be called', api: 'Added from your own software' };
export const blockedWhy = (s) => BLOCKED_WHY[s?.reason] || words(s?.reason || 'Not given');

// The blanks of a script as a list, with the ones it can do without marked.
export const blanksOf = (a) => a.vars.map((v) => (!Array.isArray(a.required) || a.required.includes(v) ? v : `${v} (optional)`)).join(', ') || 'none';

export const head = (title, sub, ...tools) => h('div', { class: 'head' }, h('div', {}, h('h1', { text: title }), sub ? h('p', { text: sub }) : null), tools.length ? h('div', { class: 'tools' }, tools) : null);

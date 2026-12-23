// Shared UI kit for the console and the portal. Vanilla ES modules, no build step.
// Everything that comes from the server is inserted as TEXT (never innerHTML): caller names and
// transcripts are attacker-controlled.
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

// ---- formatting ----
export const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
export const num = (n, d = 0) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: d });
export const dur = (s) => { s = Math.round(Number(s) || 0); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');
export const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const words = (s) => String(s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
export const monthName = (m) => { const [y, mo] = String(m).split('-').map(Number); return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }); };

// ---- API ----
export class ApiError extends Error { constructor(status, message, body) { super(message); this.status = status; this.body = body; } }
export function client(getKey) {
  return async function call(method, path, body, headers = {}) {
    let res;
    try { res = await fetch(path, { method, headers: { 'x-api-key': getKey() || '', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch { throw new ApiError(0, 'No connection to the server. Check your internet and try again.'); }
    let json = null; try { json = await res.json(); } catch { /* not json */ }
    if (!res.ok) throw new ApiError(res.status, json?.error || (res.status === 429 ? 'Too many requests. Wait a minute and try again.' : `The server answered ${res.status}.`), json);
    return json;
  };
}

// ---- feedback ----
let toastTimer;
export function toast(message, bad = false) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status', text: message });
  document.body.append(t); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.remove(), bad ? 6000 : 3200);
}
export const fail = (e) => toast(e?.message || 'Something went wrong.', true);

export function dialog(title, body, actions = []) {
  const d = h('dialog', {}, h('header', {}, h('h2', { text: title }), h('button', { class: 'x', type: 'button', text: 'Close', onclick: () => d.close() })), h('div', { class: 'body' }, body),
    actions.length ? h('footer', {}, actions) : null);
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal();
  return d;
}
export function confirmDo(title, message, label, fn, danger = false) {
  const go = h('button', { class: 'btn small' + (danger ? ' danger' : ''), type: 'button', text: label });
  const d = dialog(title, h('p', { text: message }), [h('button', { class: 'btn small quiet', type: 'button', text: 'Keep as is', onclick: () => d.close() }), go]);
  go.addEventListener('click', async () => { go.disabled = true; try { await fn(); d.close(); } catch (e) { fail(e); go.disabled = false; } });
}
export async function copy(text) { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy it by hand: selection is highlighted', true); } }

// ---- building blocks ----
const TAG = { active: 'good', paid: 'good', completed: 'good', confirmed: 'good', done: 'good', live: 'good', running: 'good', positive: 'good', hot: 'bad', hot_lead: 'warn',
  trial: 'info', issued: 'warn', draft: '', queued: 'info', calling: 'info', callback: 'info', warm: 'warn', retry: 'warn', paused: 'warn', 'dry-run': 'warn',
  needs_human: 'warn', message: 'info', open: 'warn', simulated: 'warn', already_paid: 'good', wrong_number: '',
  failed: 'bad', churned: 'bad', opt_out: 'bad', blocked: 'bad', cancelled: 'bad', negative: 'bad', not_interested: '', no_response: '', cold: '' };
export const tag = (value, label) => h('span', { class: 'tag ' + (TAG[value] ?? ''), text: label || words(value) });

export function table(cols, rows, { onRow, empty = 'Nothing here yet.' } = {}) {
  if (!rows?.length) return h('p', { class: 'empty', text: empty });
  return h('div', { class: 'scroll' }, h('table', { class: 't' },
    h('thead', {}, h('tr', {}, cols.map((c) => h('th', { class: c.r ? 'r' : '', scope: 'col', text: c.label })))),
    h('tbody', {}, rows.map((r) => {
      const tr = h('tr', onRow ? { class: 'go', tabindex: 0, onclick: () => onRow(r), onkeydown: (e) => { if (e.key === 'Enter') onRow(r); } } : {},
        cols.map((c) => h('td', { class: c.r ? 'r' : '' }, c.cell(r))));
      return tr;
    }))));
}

// A figure that is not a number yet ("None yet") is set quietly, so it does not shout like a result.
export const kpis = (items) => h('dl', { class: 'kpis' }, items.filter(Boolean).map((i) => h('div', { class: 'kpi' }, h('dt', { text: i.label }), h('dd', { class: i.quiet ? 'quiet' : '' }, i.value, i.note ? h('small', { text: i.note }) : null))));

// Meter: one ratio against a limit. State is written in words as well as shown by colour.
export function meter({ value, limit, unit = 'minutes', mini = false }) {
  const pct = limit > 0 ? (value / limit) * 100 : 0;
  const state = pct >= 100 ? 'crit' : pct >= 80 ? 'warn' : '';
  const note = pct >= 100 ? `Over the plan by ${num(value - limit)} ${unit}. Extra ${unit} are billed at the overage rate.` : pct >= 80 ? `${num(limit - value)} ${unit} left this month.` : `${num(limit - value)} ${unit} left this month.`;
  return h('div', { class: `meter ${state}${mini ? ' mini' : ''}`, role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': limit, 'aria-valuenow': Math.round(value), 'aria-label': `${num(value)} of ${num(limit)} ${unit} used` },
    h('div', { class: 'top' }, h('span', {}, h('b', { text: num(value) }), ` of ${num(limit)} ${mini ? '' : unit}`), h('span', { text: `${num(pct)}%${state === 'crit' ? ' — over plan' : state === 'warn' ? ' — nearly used' : ''}` })),
    h('div', { class: 'bar' }, h('i', { style: `width:${Math.min(100, pct)}%` })),
    mini ? null : h('p', { class: 'note', text: note }));
}

// Column chart for one series over days. Every bar is focusable and announces its own value.
export function columns(byDay, { days = 14, unit = 'calls' } = {}) {
  const end = new Date(); const pts = [];
  for (let i = days - 1; i >= 0; i--) { const d = new Date(end.getTime() + 5.5 * 3600000 - i * 86400000); const k = d.toISOString().slice(0, 10); pts.push({ k, v: byDay?.[k] || 0, label: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }) }); }
  const max = Math.max(0, ...pts.map((p) => p.v));
  if (!max) return h('p', { class: 'muted', text: `No ${unit} in the last ${days} days.` });
  const one = unit.replace(/s$/, '');
  const say = (v) => `${num(v)} ${v === 1 ? one : unit}`;
  const wrap = h('div', { class: 'chart' });
  const tip = h('div', { class: 'tip', hidden: true });
  const show = (p, node) => { tip.replaceChildren(h('b', { text: num(p.v) }), ` ${p.v === 1 ? one : unit}, ${p.label}`); tip.hidden = false; tip.style.left = `${node.offsetLeft + node.offsetWidth / 2}px`; tip.style.top = `${node.offsetTop + node.offsetHeight * (1 - p.v / max) - 6}px`; };
  const bars = h('div', { class: 'cols-chart', role: 'img', 'aria-label': `${unit} per day for the last ${days} days` }, pts.map((p) => {
    const b = h('button', { class: 'c', type: 'button', 'aria-label': `${p.label}: ${say(p.v)}` }, h('i', { style: `height:${(p.v / max) * 100}%` }));
    b.addEventListener('pointerenter', () => show(p, b)); b.addEventListener('focus', () => show(p, b));
    b.addEventListener('pointerleave', () => { tip.hidden = true; }); b.addEventListener('blur', () => { tip.hidden = true; });
    return b;
  }));
  wrap.append(bars, tip, h('div', { class: 'axis' }, h('span', { text: pts[0].label }), h('span', { text: `Busiest day: ${say(max)}` }), h('span', { text: pts[pts.length - 1].label })));
  return wrap;
}

// Ranked bars: one hue, largest first, the value written beside every bar.
export function ranked(obj, { empty = 'No data yet.' } = {}) {
  const rows = Object.entries(obj || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return h('p', { class: 'muted', text: empty });
  const max = rows[0][1];
  return h('div', { class: 'ranked' }, rows.map(([k, v]) => h('div', { class: 'row' }, h('span', { text: words(k) }), h('div', { class: 'trk' }, h('i', { style: `width:${(v / max) * 100}%` })), h('span', { class: 'v', text: num(v) }))));
}

export const field = (label, control, hint) => { const id = control.id || (control.id = 'f' + Math.random().toString(36).slice(2, 8)); return h('div', { class: 'field' }, h('label', { for: id, text: label }), control, hint ? h('span', { class: 'hint', text: hint }) : null); };
export const input = (attrs = {}) => h('input', attrs);
export const select = (options, value, attrs = {}) => h('select', attrs, options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, words(o)]; return h('option', { value: v, selected: v === value, text: l }); }));

export function transcript(text) {
  const lines = String(text || '').split('\n').filter((l) => l.trim());
  if (!lines.length) return h('p', { class: 'muted', text: 'No transcript was recorded for this call, or it has passed the retention period.' });
  return h('div', { class: 'transcript' }, lines.map((l) => { const m = l.match(/^(user|assistant|agent|bot)\s*:\s*(.*)$/i); const ai = m && !/^user$/i.test(m[1]); return h('p', { class: ai ? 'a' : '' }, h('b', { text: m ? (ai ? 'Assistant' : 'Caller') : '' }), h('span', { text: m ? m[2] : l })); }));
}

// ---- sign-in gate + app shell ----
export function gate({ title, lead, label, hint, storage, check, onIn }) {
  const err = h('p', { class: 'err', role: 'alert' });
  const key = input({ type: 'password', autocomplete: 'off', required: true, id: 'key' });
  const btn = h('button', { class: 'btn', type: 'submit', text: 'Sign in' });
  const form = h('form', {}, h('h1', { text: title }), h('p', { class: 'muted', text: lead }), field(label, key, hint), err, btn);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true;
    try { const data = await check(key.value.trim()); sessionStorage.setItem(storage, key.value.trim()); onIn(data); }
    catch (ex) { err.textContent = ex.status === 401 || ex.status === 403 ? 'That key was not accepted. Check it and try again.' : ex.message; btn.disabled = false; }
  });
  document.body.replaceChildren(h('main', { class: 'gate' }, form));
  key.focus();
}

export function shell({ name, note, nav, storage, start }) {
  const main = h('main', { class: 'main', id: 'main', tabindex: -1 });
  const buttons = {};
  let current = null;
  async function go(id, arg) {
    const item = nav.find((n) => n.id === id) || nav[0];
    current = item.id;
    for (const [k, b] of Object.entries(buttons)) { if (k === item.id) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
    main.replaceChildren(h('p', { class: 'muted', text: 'Loading.' }));
    try { const view = await item.view(arg); if (current === item.id) { main.replaceChildren(...[].concat(view).filter(Boolean)); main.focus({ preventScroll: true }); window.scrollTo(0, 0); } }
    catch (e) {
      if (e.status === 401) { sessionStorage.removeItem(storage); location.reload(); return; }
      main.replaceChildren(h('div', { class: 'notice bad' }, h('strong', { text: 'This page could not be loaded. ' }), e.message), h('button', { class: 'btn small', type: 'button', text: 'Try again', onclick: () => go(id, arg) }));
    }
  }
  const side = h('aside', { class: 'side' }, h('div', { class: 'who' }, name, note ? h('small', { text: note }) : null),
    h('nav', { 'aria-label': 'Sections' }, nav.filter((n) => !n.hidden).map((n) => (buttons[n.id] = h('button', { type: 'button', text: n.label, onclick: () => go(n.id) })))),
    h('div', { class: 'out' }, h('button', { class: 'btn small quiet', type: 'button', text: 'Sign out', onclick: () => { sessionStorage.removeItem(storage); location.reload(); } })));
  document.body.replaceChildren(h('div', { class: 'shell' }, side, main));
  go(start || nav[0].id);
  return { go };
}
// Place one call by hand. `agents` are the outgoing assistants ({key,label,vars}); `send` posts the call and
// resolves with the service's answer, which is shown as it is: placed, simulated, or the rule that stopped it.
export function placeCallDialog({ agents, send, onPlaced }) {
  if (!agents.length) { toast('This account has no outgoing assistants.', true); return; }
  const to = input({ type: 'tel', inputmode: 'tel', autocomplete: 'off', required: true, placeholder: '98290 12345' });
  const pick = select(agents.map((a) => [a.key, a.label]), agents[0].key);
  const blanks = h('div', { class: 'stack' });
  const out = h('div', { role: 'status', 'aria-live': 'polite' });
  let fields = {};
  const draw = () => {
    const a = agents.find((x) => x.key === pick.value);
    fields = Object.fromEntries(a.vars.map((v) => [v, input({ autocomplete: 'off' })]));
    blanks.replaceChildren(...a.vars.map((v) => field(words(v), fields[v])));
  };
  pick.addEventListener('change', draw); draw();
  const go = h('button', { class: 'btn', type: 'button', text: 'Place call', onclick: async () => {
    if (!to.value.trim()) { to.focus(); return; }
    go.disabled = true; out.replaceChildren();
    try {
      const variables = Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value.trim()]).filter(([, v]) => v));
      const r = await send({ agent: pick.value, to_number: to.value.trim(), variables });
      if (r.ok) { out.replaceChildren(h('div', { class: 'notice ok', text: r.dryRun ? 'Simulated. Calls are in dry run, so nothing was dialled; the call is logged so you can follow it through.' : 'Calling now. The result appears under Calls when the call ends.' })); onPlaced?.(r); }
      else out.replaceChildren(h('div', { class: 'notice bad' }, h('strong', { text: 'Not placed. ' }), r.reason || r.error || words(r.code || 'unknown reason')));
    } catch (e) { out.replaceChildren(h('div', { class: 'notice bad', text: e.message || 'The call could not be placed.' })); }
    go.disabled = false;
  } });
  return dialog('Place a call', [
    agents.length > 1 ? field('Kind of call', pick) : h('p', { class: 'muted', text: agents[0].label }),
    field('Mobile number', to, 'An Indian mobile number. Calling hours, the do-not-call list and consent rules apply to this call too.'),
    blanks, out,
  ], [go]);
}

export const head = (title, sub, ...tools) => h('div', { class: 'head' }, h('div', {}, h('h1', { text: title }), sub ? h('p', { text: sub }) : null), tools.length ? h('div', { class: 'tools' }, tools) : null);

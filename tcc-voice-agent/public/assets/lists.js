// A long list that can be worked with on a phone: a search box, filters, some rows at a time with "Show more", and
// a file of what is being looked at.
import { h, button, chips, table, field, input, num, toast, fail, dialog, istDay } from './ui.js';
import { toCsv, saveCsv } from './csv.js';

const ROWS = 50, STEP = 500; // rows on the screen at a time; the most the service hands over in one answer
const FILE_MAX = 5000;       // the most rows one file holds
const FEW = 10;              // a list this short is read, not searched
const rowId = (r) => r.id || `${r.engine}:${r.callId}`;

// load(query) answers { rows, total }; `query` is ready to go behind the "?" of an address.
// `filters` are [{ label, control, chips }] whose value is a piece of query ("followUp=open"), or '' for no filter;
// with `chips` the choices are buttons in a row instead of a list to open.
// `row(r)` draws a row as an <li> of its own instead of the columns; `group(r)` is then the heading it stands under.
// `file` is { what, name, cols, log }: log(body) has the activity log note that a file was made. `noun` is [one, many].
export async function longList({ load, cols, onRow, noun, empty, first = ROWS, filters = [], file, row, group, look = 'Number or name' }) {
  let rows = [], total = 0, turn = 0;
  const box = input({ type: 'search', autocomplete: 'off', enterkeyhint: 'search', maxlength: 60, placeholder: look });
  const narrowed = () => !!box.value.trim() || filters.some((f) => f.control.value);
  const asked = () => [...filters.map((f) => f.control.value), box.value.trim() ? `q=${encodeURIComponent(box.value.trim())}` : ''].filter(Boolean);
  // Calls that arrive while somebody reads push the older ones down, so the next piece can begin with rows that are
  // on the screen already. Each row is kept once.
  const add = (have, more) => { const ids = new Set(have.map(rowId)); return [...have, ...more.filter((r) => !ids.has(rowId(r)))]; };
  async function read(count) { // the first `count` rows, in as many answers as that takes
    const what = asked(); let got = [], all = 0;
    for (let at = 0; at < count; at += STEP) {
      const size = Math.min(STEP, count - at), r = await load([`limit=${size}`, `offset=${at}`, ...what].join('&'));
      got = add(got, r.rows); all = r.total ?? got.length;
      if (r.rows.length < size) break;
    }
    return { got, all };
  }

  const status = h('p', { class: 'muted', role: 'status' }), body = h('div'), more = h('button', { class: 'btn small quiet more', type: 'button', text: 'Show more' });
  const clear = h('button', { class: 'btn small quiet', type: 'button', text: 'Show the whole list', onclick: () => { box.value = ''; for (const f of filters) if (f.control.value) { f.control.value = ''; f.control.dispatchEvent(new Event('change')); } again(first); box.focus(); } });
  const save = file ? button('Download for Excel', { icon: 'download', kind: 'plain', title: 'A file for Excel or Google Sheets' }) : null, saveText = save?.lastChild;
  const choice = (f) => (f.chips ? h('div', { class: 'field choose' }, h('span', { class: 'lab', text: f.label }), chips(f.control, f.label)) : field(f.label, f.control));
  const search = field('Search', box), bar = h('div', { class: 'listbar' }, search, filters.map(choice));
  const line = h('div', { class: 'countbar', style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0 16px;min-height:38px' }, status, save);
  const say = (n) => `${num(n)} ${n === 1 ? noun[0] : noun[1]}`;
  function lay() {
    if (!row || !rows.length) return table(cols, rows, { onRow, empty, page: Infinity });
    const out = h('div', { class: 'prows' }); let head = null, ul;
    for (const r of rows) { const g = group?.(r) ?? ''; if (!ul || g !== head) { head = g; ul = h('ul'); if (g) out.append(h('h2', { class: 'dayhead', text: g })); out.append(ul); } ul.append(row(r)); }
    return out;
  }
  function draw() {
    body.replaceChildren(rows.length || !narrowed() ? lay() : h('div', { class: 'empty' }, h('p', { text: 'Nothing found. Check the spelling, or try a part of the number.' }), clear));
    status.textContent = !rows.length ? '' : rows.length < total ? `Showing ${num(rows.length)} of ${say(total)}` : say(total);
    more.hidden = !rows.length || rows.length >= total;
    search.hidden = !narrowed() && total <= FEW;
    if (save) save.disabled = !rows.length;
    bar.hidden = !narrowed() && !rows.length; line.hidden = !rows.length;
  }
  // Rows found for the question before must not stand under this one as if they were its answer.
  function lost(e, count) {
    rows = []; total = 0; status.textContent = ''; more.hidden = true; if (save) save.disabled = true;
    body.replaceChildren(h('div', { class: 'empty', role: 'alert' }, h('p', { text: `The list could not be read. ${e.message}` }), h('button', { class: 'btn small quiet', type: 'button', text: 'Try again', onclick: () => again(count) })));
  }
  // Only the answer to the last question is shown: a slow answer to an earlier one must not replace it.
  async function again(count) {
    const mine = ++turn;
    body.setAttribute('aria-busy', 'true');
    try { const r = await read(count); if (mine === turn) { rows = r.got; total = r.all; draw(); } } catch (e) { if (mine === turn) lost(e, count); }
    if (mine === turn) body.removeAttribute('aria-busy');
  }
  let wait;
  box.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(() => again(first), 300); });
  for (const f of filters) f.control.addEventListener('change', () => again(first));
  more.addEventListener('click', async () => {
    const mine = turn, had = rows.length;
    more.disabled = true;
    try {
      // Read from the top, not from where the screen ends: when a colleague has handled one of these calls meanwhile,
      // everybody below it has moved up by one, and the next person waiting would be skipped without a word.
      const r = await read(had + ROWS);
      if (mine === turn) { rows = r.got; total = r.all; draw(); body.querySelectorAll('tbody tr, .prow .open')[had]?.focus({ preventScroll: true }); } // the keyboard goes on with the first new row
    } catch (e) { fail(e); }
    more.disabled = false;
  });
  save?.addEventListener('click', async () => {
    save.disabled = true; saveText.textContent = 'Preparing the file';
    try {
      const { got, all } = await read(FILE_MAX);
      await file.log({ what: file.what, rows: got.length }); // noted first: a file nobody can account for is not handed out
      saveCsv(`${file.name || file.what}-${istDay()}.csv`, toCsv(file.cols, got));
      if (all > got.length && got.length >= FILE_MAX) dialogCut(got.length, all); // one more can also be a call that came in just now
      else toast(`${say(got.length)} saved to a file. It holds personal details, so keep it safe.`);
    } catch (e) { fail(e); }
    saveText.textContent = 'Download for Excel'; save.disabled = !rows.length;
  });
  const dialogCut = (n, all) => dialog('The file does not hold everything', h('p', { text: `It has the newest ${say(n)}, not all ${num(all)}: one file holds ${num(FILE_MAX)} rows at most. To get the others, narrow the list with the search box or a filter and download again. The file holds personal details, so keep it safe.` }));

  ({ got: rows, all: total } = await read(first)); draw();
  // `refresh` reads the same stretch of the same list again, so somebody working through it keeps their place.
  return { node: h('div', { class: `panel longlist${row ? ' plainlist' : ''}` }, bar, line, body, more), refresh: () => again(Math.max(first, rows.length)) };
}

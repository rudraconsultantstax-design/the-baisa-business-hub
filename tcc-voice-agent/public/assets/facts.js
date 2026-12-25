// The part of "what the assistant knows" that the console and the client's portal show in the same way: the voice,
// prices, documents to bring, the booking link, the languages of the team, and handing a call over to a person.
import { h, button, icon, field, input, select, flag, dialog } from './ui.js';
import { voiceOfName } from './practice.js';

// One entry per line, its parts divided by "|". Stops at the first line that lacks one of the `need` parts instead of
// dropping it. The last part keeps any further "|".
export function parseRows(text, keys, need) {
  const rows = [];
  for (const [i, raw] of String(text || '').split('\n').entries()) {
    const l = raw.trim(); if (!l) continue;
    const parts = l.split('|').map((x) => x.trim()), last = keys.length - 1;
    const row = Object.fromEntries(keys.map((k, n) => [k, (n === last ? parts.slice(n).join(' | ') : parts[n]) || '']));
    if (need.some((k) => !row[k])) return { bad: { line: i + 1, text: l.length > 60 ? `${l.slice(0, 60)}…` : l } };
    rows.push(row);
  }
  return { rows };
}
// A list of a few boxes per entry (a question and its answer; an item, its price and a note), with a button for one more.
// `cols` are { key, label, must, long, hint }. read() gives the rows, or null after pointing at the box that is empty.
// Rows copied from Excel or from an older note ("item | price") can be pasted into any first box: each gets its own.
export function rowEditor({ cols, rows = [], more, empty }) {
  const list = h('div', { class: 'erows', style: 'display:grid;gap:12px' }), keys = cols.map((c) => c.key), must = cols.filter((c) => c.must).map((c) => c.key);
  const none = h('p', { class: 'muted', text: empty });
  const told = () => { none.hidden = !!list.childElementCount; list.dispatchEvent(new Event('input', { bubbles: true })); };
  function entry(r = {}) {
    const tip = (c) => (keys.some((k) => r[k]) ? null : c.hint || null); // an example beside real words would be read as one of them
    const box = Object.fromEntries(cols.map((c) => [c.key, c.long ? h('textarea', { value: r[c.key] || '', rows: 2, placeholder: tip(c), style: 'min-height:72px' }) : input({ value: r[c.key] || '', placeholder: tip(c) })]));
    const node = h('div', { class: 'erow', role: 'group', style: 'display:flex;gap:8px;align-items:flex-start' }, h('div', { class: 'eboxes', style: 'flex:1;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:8px;min-width:0' }, cols.map((c) => { const f = field(c.label, box[c.key]); f.classList.add(`e-${c.key}`); return f; })),
      h('button', { class: 'x', type: 'button', title: 'Remove', 'aria-label': `Remove ${r[keys[0]] || 'this entry'}`, style: 'margin:24px 0 0', onclick: () => { const near = node.nextElementSibling || node.previousElementSibling; node.remove(); told(); (near?.querySelector('input,textarea') || add).focus(); } }, icon('trash', 19)));
    node.box = box;
    box[keys[0]].addEventListener('paste', (e) => {
      const text = (e.clipboardData?.getData('text') || '').replace(/\t+/g, ' | ');
      if (!text.includes('|')) return;
      const got = parseRows(text, keys, []).rows; if (!got.length) return;
      e.preventDefault(); node.after(...got.map(entry)); if (keys.every((k) => !box[k].value.trim())) node.remove();
      told();
    });
    return node;
  }
  const add = button(more, { icon: 'plus', kind: 'quiet', onclick: () => { const n = entry(); list.append(n); told(); n.querySelector('input,textarea').focus(); } });
  list.append(...rows.map(entry)); none.hidden = !!rows.length;
  return { node: h('div', { class: 'editor', style: 'display:grid;gap:12px;justify-items:stretch' }, none, list, h('div', {}, add)), read() {
    const out = [];
    for (const n of list.children) {
      const v = Object.fromEntries(keys.map((k) => [k, n.box[k].value.trim()])); if (keys.every((k) => !v[k])) continue;
      const lacks = must.find((k) => !v[k]); if (lacks) { flag(n.box[lacks], `"${cols.find((c) => c.key === lacks).label}" is empty. Fill it in, or remove this entry. Nothing was saved.`); return null; }
      out.push(v);
    }
    return out;
  } };
}
const listField = (label, editor, hint) => h('div', { class: 'field' }, h('span', { class: 'lab', text: label }), hint ? h('span', { class: 'hint', text: hint }) : null, editor.node);

// The voice each trade's assistant has when nothing else is chosen (src/verticals: voice). It decides how the assistant
// speaks of itself, "bol raha hoon" or "bol rahi hoon", whatever its name is.
export const USUAL_VOICE = {
  real_estate: 'female', transport: 'male', clinic: 'female', education: 'male', solar: 'male', automobile: 'male', hospitality: 'male',
  ca_tax: 'male', ecommerce: 'female', manufacturing: 'male', home_services: 'female', recruitment: 'female', travel: 'female', nbfc: 'male',
  salon_fitness: 'female', insurance: 'female',
};
// What a trade can offer for nothing as the first step (src/verticals: free). Ticked, the assistant says so when it offers it.
export const FREE_STEP = {
  real_estate: 'A visit to the site is free', clinic: 'The first check-up is free', education: 'The demo class is free',
  solar: 'The survey of the roof is free', automobile: 'The test drive is free', ca_tax: 'The first call with an expert is free',
  recruitment: 'Registration is free for candidates', travel: 'The travel plan and the quotation are free',
  salon_fitness: 'The first gym or yoga session is free',
};
const A_VOICE = { female: 'a woman\'s', male: 'a man\'s' }, agreed = new Set(); // names that were kept with the other voice: nobody is asked twice, nor about what was saved like that before

// True when the name of the assistant goes with its voice (`has`: a man's or a woman's; `at`: what stands in the list).
// If not, it asks: `go` gets the other voice when that is wanted, or null when the voice stays.
export function nameFits(name, has, at, go) {
  const needs = voiceOfName(name), who = String(name || '').trim(), pair = `${who}|${at}`;
  if (!has || !needs || has === needs || agreed.has(pair)) return true;
  const pick = (v) => () => { d.close(); if (v === null) agreed.add(pair); go(v); };
  const d = dialog(`${who} with ${A_VOICE[has]} voice?`, h('p', { text: `${who} is usually ${A_VOICE[needs]} name. With ${A_VOICE[has]} voice the assistant says "${who} bol ${has === 'female' ? 'rahi' : 'raha'} hoon". Which voice do you want?` }),
    [button(`Keep ${A_VOICE[has]} voice`, { kind: 'quiet', onclick: pick(null) }), button(`Use ${A_VOICE[needs]} voice`, { onclick: pick(needs) })]);
  return false;
}

// -> { voice, lists, handover: nodes for the form; read(): the values to save, or null when a line needs putting right;
//      voiceFits(name, go): false after asking which voice is wanted, when the name does not go with it; `go` then saves }
// `voices` are the single voices that can be chosen (the console offers them, the portal only a man's or a woman's);
// `sharedVoice`: what the portal is told when the choice does not reach the callers. `vertical` and `engine` are the client's.
export function moreFacts(p, { voices = [], fixedVoice = null, sharedVoice = false, vertical = '', engine = 'bolna' } = {}) {
  const trade = USUAL_VOICE[vertical] || null, usual = [['', trade ? `The usual voice: ${A_VOICE[trade]}` : 'The usual voice of this assistant'], ['female', 'A woman\'s voice'], ['male', 'A man\'s voice']];
  const named = voices.map((v) => [v.id, `${v.name}, a ${v.gender === 'male' ? 'man' : 'woman'} (${v.suits})`]);
  const own = p.voice && ![...usual, ...named].some(([id]) => id === p.voice) ? [[p.voice, `The voice "${p.voice}"`]] : [];
  const f = {
    voice: select([...usual, ...named, ...own], p.voice || ''), languages: input({ value: (p.languages || []).join(', '), placeholder: 'Hindi, English, Marwari' }),
    prices: rowEditor({ rows: p.prices || [], more: 'Add a price', empty: 'No prices yet. When a caller asks what something costs, the assistant says that your team will confirm it.', cols: [{ key: 'item', label: 'What', must: true, hint: 'Consultation' }, { key: 'price', label: 'Price', must: true, hint: '₹500' }, { key: 'note', label: 'Note', hint: 'one visit' }] }),
    documents: rowEditor({ rows: p.documents || [], more: 'Add documents', empty: 'Nothing yet.', cols: [{ key: 'for', label: 'For which service', must: true, hint: 'Registration' }, { key: 'list', label: 'Documents', must: true, hint: 'PAN, Aadhaar, one photo' }] }),
    booking: input({ value: p.bookingLink || '', placeholder: 'https://', inputmode: 'url' }), phone: input({ value: p.transferPhone || '', type: 'tel' }), hours: input({ value: p.transferHours || '', placeholder: 'Mon-Fri 10am-6pm' }),
    free: FREE_STEP[vertical] ? input({ type: 'checkbox', checked: p.firstFree === true }) : null,
  };
  return {
    voice: h('div', { class: 'two' },
      field('Voice', f.voice, fixedVoice ? `One voice ("${fixedVoice}") is set for every client in the server settings, so this choice is not used.` : sharedVoice ? 'All businesses on this service share one voice at the moment, so this does not change the voice callers hear.' : 'The assistant speaks of itself as a man or a woman to match.'),
      field('Languages your team speaks', f.languages, 'The assistant itself speaks Hindi and English. For another language it offers a call back.')),
    lists: [
      f.free && h('div', { class: 'field' }, h('label', { class: 'check' }, f.free, h('span', { text: FREE_STEP[vertical] })), h('span', { class: 'hint', text: 'Tick this only if it is really so. The assistant then tells callers, and that gives many of them a reason to agree on a time.' })),
      listField('Prices', f.prices, 'A price is said only when a caller asks, always with its note, and the assistant adds that the final fee is confirmed in writing.'),
      listField('Documents to bring', f.documents, 'What a customer should have ready, for each service.'),
      field('Booking link', f.booking, 'A page where customers choose a time themselves. The assistant offers to have it sent on WhatsApp; it never reads the address out.'),
    ],
    handover: [
      h('div', { class: 'two' },
        field('Connect the caller to a person on this number', f.phone, 'Optional. Used only when a caller asks for a person or has an emergency. Empty: the assistant always takes a message.'),
        field('Hours for that', f.hours, 'Empty: your opening hours, or any time when those are empty too. Outside them the assistant takes a message.')),
    ],
    voiceFits(name, go) {
      const at = f.voice.value, has = at === '' ? trade : ['female', 'male'].includes(at) ? at : voices.find((v) => v.id === at)?.gender;
      if (`${String(name || '').trim()}|${at}` === `${String(p.persona || '').trim()}|${p.voice || ''}` || fixedVoice || (sharedVoice && engine === 'bolna')) return true; // one voice for everybody: the choice changes nothing
      return nameFits(name, has, at, (v) => { if (v) { f.voice.value = v; f.voice.dispatchEvent(new Event('change', { bubbles: true })); } go(); });
    },
    read() {
      const prices = f.prices.read(); if (!prices) return null;
      const documents = f.documents.read(); if (!documents) return null;
      return { voice: f.voice.value, languages: f.languages.value.split(',').map((x) => x.trim()).filter(Boolean), prices, documents, bookingLink: f.booking.value.trim(), transferPhone: f.phone.value.trim(), transferHours: f.hours.value.trim(), ...(f.free ? { firstFree: f.free.checked } : {}) };
    },
  };
}
// Shown while a client has written down more than its assistants can hold (the service's own sentence).
export const leftOutNotice = (c) => (c?.factsLeftOut ? h('div', { class: 'notice', style: 'overflow-wrap:anywhere' }, h('strong', { text: 'Not everything fits. ' }), c.factsLeftOut.note) : null);
// Shown while callers are still told the samples that come with the type of business.
const SAMPLE = { hours: 'the opening hours', services: 'the services', faqs: 'the common questions' };
export const sampleNotice = (c) => {
  const list = (c?.sampleFacts || []).map((k) => SAMPLE[k]).filter(Boolean);
  return list.length ? h('div', { class: 'notice' }, h('strong', { text: 'These are samples, and callers are told them. ' }), `Nobody has written down ${list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]} of this business yet, so the assistant uses the ones that come with this type of business. Please write down what is really true. If one of them is right as it is, put it in your own words and this note goes away.`) : null;
};

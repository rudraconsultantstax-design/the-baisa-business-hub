// The part of "what the assistant knows" that the console and the client's portal show in the same way: the voice,
// prices, documents to bring, the booking link, the languages of the team, and handing a call over to a person.
import { h, field, input, select, flag } from '/assets/ui.js';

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
const asLines = (list, keys) => (list || []).map((x) => keys.map((k) => x[k]).filter(Boolean).join(' | ')).join('\n');

// -> { voice, lists, handover: nodes for the form; read(): the values to save, or null when a line needs putting right }
// `voices` are the single voices that can be chosen (the console offers them, the portal only a man's or a woman's);
// `sharedVoice`: what the portal is told when the choice does not reach the callers.
export function moreFacts(p, { voices = [], fixedVoice = null, sharedVoice = false } = {}) {
  const usual = [['', 'The usual voice of this assistant'], ['female', 'A woman\'s voice'], ['male', 'A man\'s voice']];
  const named = voices.map((v) => [v.id, `${v.name}, a ${v.gender === 'male' ? 'man' : 'woman'} (${v.suits})`]);
  const own = p.voice && ![...usual, ...named].some(([id]) => id === p.voice) ? [[p.voice, `The voice "${p.voice}"`]] : [];
  const f = {
    voice: select([...usual, ...named, ...own], p.voice || ''), languages: input({ value: (p.languages || []).join(', '), placeholder: 'Hindi, English, Marwari' }),
    prices: h('textarea', { value: asLines(p.prices, ['item', 'price', 'note']) }), documents: h('textarea', { value: asLines(p.documents, ['for', 'list']) }),
    booking: input({ value: p.bookingLink || '', placeholder: 'https://', inputmode: 'url' }), phone: input({ value: p.transferPhone || '', type: 'tel' }), hours: input({ value: p.transferHours || '', placeholder: 'Mon-Fri 10am-6pm' }),
  };
  const need = (control, keys, must, what) => {
    const r = parseRows(control.value, keys, must);
    if (r.bad) flag(control, `Line ${r.bad.line} needs ${what}. It reads: "${r.bad.text}". Nothing was saved.`);
    return r.rows;
  };
  return {
    voice: h('div', { class: 'two' },
      field('Voice', f.voice, fixedVoice ? `One voice ("${fixedVoice}") is set for every client in the server settings, so this choice is not used.` : sharedVoice ? 'All businesses on this service share one voice at the moment, so this does not change the voice callers hear.' : 'The assistant speaks of itself as a man or a woman to match.'),
      field('Languages your team speaks', f.languages, 'The assistant itself speaks Hindi and English. For another language it offers a call back.')),
    lists: [
      field('Prices, one per line', f.prices, 'Write each as: item | price | note. For example: ITR filing, salaried | Rs 1,499 | one Form 16. A price is said only when a caller asks, always with its note, and the assistant adds that the final fee is confirmed in writing.'),
      field('Documents to bring, one service per line', f.documents, 'Write each as: service | documents. For example: GST registration | PAN, Aadhaar, address proof, bank details, photo'),
      field('Booking link', f.booking, 'A page where customers choose a time themselves. The assistant offers to have it sent on WhatsApp; it never reads the address out.'),
    ],
    handover: [
      h('div', { class: 'two' },
        field('Connect the caller to a person on this number', f.phone, 'Optional. Used only when a caller asks for a person or has an emergency. Empty: the assistant always takes a message.'),
        field('Hours for that', f.hours, 'Empty: your opening hours, or any time when those are empty too. Outside them the assistant takes a message.')),
    ],
    read() {
      const prices = need(f.prices, ['item', 'price', 'note'], ['item', 'price'], 'an item, then |, then its price'); if (!prices) return null;
      const documents = need(f.documents, ['for', 'list'], ['for', 'list'], 'a service, then |, then the documents'); if (!documents) return null;
      return { voice: f.voice.value, languages: f.languages.value.split(',').map((x) => x.trim()).filter(Boolean), prices, documents, bookingLink: f.booking.value.trim(), transferPhone: f.phone.value.trim(), transferHours: f.hours.value.trim() };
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

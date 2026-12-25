// The business facts an assistant is given: what it may say about the business, and nothing else.
//
// They are read by the AI again before every reply, so there is a limit to how much helps: beyond it, replies come
// late and the facts that matter are drowned. When a client has written more than fits, whole entries are left out
// from the end, the least important kind first (questions, then documents, then prices), never half a sentence and
// never silently: `leftOut` names them, and the screens show the sentence made from it.
export const FACTS_MAX = 12000; // characters
export const LIMITS = { services: 30, faqs: 40, documents: 30, prices: 40, languages: 8 }; // entries a client can save

// Client text never carries {blanks} of its own into a script: a name typed as "{amount}" stays a name.
export const clean = (s, max = 600) => String(s ?? '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const rows = (v) => (Array.isArray(v) ? v : []);
// A list sent as one text: by line, semicolon or comma, but not at the comma inside an amount (Rs 1,499 is one price).
export const splitList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[\n;]+|,(?!\d)/)).map((x) => String(x ?? '').trim()).filter(Boolean);

export const pricesOf = (p) => rows(p?.prices).filter((x) => x?.item && x?.price).slice(0, LIMITS.prices);
const documentsOf = (p) => rows(p?.documents).filter((x) => x?.for && x?.list).slice(0, LIMITS.documents);
const faqsOf = (p) => rows(p?.faqs).filter((x) => x?.q && x?.a).slice(0, LIMITS.faqs);

// -> { lines, leftOut: [{ kind: 'price' | 'documents' | 'question', what }] }
export function businessFacts(p) {
  const services = splitList(p.services);
  const languages = rows(p.languages).slice(0, LIMITS.languages);
  // Always there: short, bounded, and wrong to leave out.
  const lines = [
    services.length && `Services: ${services.slice(0, LIMITS.services).map((s) => clean(s, 80)).join('; ')}`,
    p.hours && `Hours: ${clean(p.hours, 160)}`,
    // An address usually names its city already.
    (p.address || p.city) && `Location: ${clean([p.address, String(p.address || '').toLowerCase().includes(String(p.city || '').trim().toLowerCase()) ? '' : p.city].filter(Boolean).join(', ') || p.city, 330)}`,
    languages.length && `Languages the team speaks: ${languages.map((l) => clean(l, 30)).join(', ')}. You yourself speak Hindi and English; for another language offer a call back from the team.`,
    p.website && `Website: ${clean(p.website, 160)}`,
    // The address itself is not given to the AI, so it cannot read it out letter by letter.
    p.bookingLink && 'Online booking: there is a booking page. Offer to have its link sent on WhatsApp, or say that a team member will send it. Never try to read a web address out.',
    p.escalationPhone && `Human callback line: ${clean(p.escalationPhone, 20)}`,
    p.policy && `Policy: ${clean(p.policy, 1000)}`,
  ].filter(Boolean);
  const rest = [
    ...pricesOf(p).map((x) => ({ kind: 'price', what: clean(x.item, 120), line: `Price of ${clean(x.item, 120)}: ${clean(x.price, 60)}${x.note ? `. Note: ${clean(x.note, 200)}` : ''}` })),
    ...documentsOf(p).map((x) => ({ kind: 'documents', what: clean(x.for, 120), line: `Documents to bring for ${clean(x.for, 120)}: ${clean(x.list, 500)}` })),
    ...faqsOf(p).map((x) => ({ kind: 'question', what: clean(x.q, 200), line: `FAQ — Q: ${clean(x.q, 200)} A: ${clean(x.a, 500)}` })),
  ];
  let size = lines.reduce((n, l) => n + l.length + 3, 0), kept = 0;
  while (kept < rest.length && size + rest[kept].line.length + 3 <= FACTS_MAX) size += rest[kept++].line.length + 3;
  return { lines: [...lines, ...rest.slice(0, kept).map((r) => r.line)], leftOut: rest.slice(kept).map(({ kind, what }) => ({ kind, what })) };
}

const KIND = { price: ['price', 'prices'], documents: ['list of documents', 'lists of documents'], question: ['question', 'questions'] };
// The same, as a sentence for the person who wrote the details. null when everything fits.
export function leftOutNote(leftOut) {
  if (!leftOut?.length) return null;
  const parts = Object.entries(KIND).map(([k, [one, many]]) => [leftOut.filter((x) => x.kind === k).length, one, many]).filter(([n]) => n).map(([n, one, many]) => `${n} ${n === 1 ? one : many}`);
  const said = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0], one = leftOut.length === 1;
  return `This is more than an assistant can keep in mind during a call, so the last ${said} ${one ? 'is' : 'are'} not used on calls (from "${leftOut[0].what.slice(0, 80)}" on). Shorten some answers or remove what callers rarely ask, put the important ones first, and save again.`;
}

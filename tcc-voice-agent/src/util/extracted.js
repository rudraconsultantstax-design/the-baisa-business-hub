// The answers a voice engine's own AI gives about a finished call ("does the person want no more calls?").
// ElevenLabs sends { opt_out: { value, rationale } }. Bolna nests them by category and gives two answers per
// question, the unused one empty: { "Call result": { opt_out: { subjective: "", objective: "true", confidence: 0.9,
// status: "completed", ... } } }. Plain { opt_out: true } is read too.
import { QUESTIONS } from '../verticals/questions.js';

// What an extractor writes when it found nothing. These are not answers: "None" is not a callback time, "Not
// mentioned in the call" is not a date and "The caller did not give a name" is not a name. A plain "no" is a real
// answer and stays.
const NO_VALUE = new RegExp([
  '^(?:none|nil|null|undefined|n\\/?a|unknown|empty|blank|-+|\\?+|""|\'\')\\.?$',
  '^(?:information\\s+)?(?:was\\s+)?not\\s+(?:provided|stated|mentioned|applicable|available|given|specified|known|sure|discussed|said|shared|asked|disclosed|captured|found|clear|confirmed|requested)\\b',
  '^no\\s+(?:[a-z]+\\s+){0,4}(?:was|were|is|has\\s+been)?\\s*(?:provided|stated|mentioned|given|specified|discussed|said|shared|disclosed|found|requested|promised|available)\\b',
  '^(?:the\\s+)?(?:person|caller|customer|user|patient|client)\\s+(?:did\\s*n[o\']?t|did\\s+not|has\\s+not|never|does\\s+not)\\b',
].join('|'), 'i');
const isAnswer = (v) => v !== null && v !== undefined && typeof v !== 'object' && String(v).trim() !== '' && !(typeof v === 'string' && NO_VALUE.test(v.trim()));
const RESULT_KEYS = ['value', 'objective', 'subjective'];
const isResult = (o) => RESULT_KEYS.some((k) => k in o && (o[k] === null || typeof o[k] !== 'object'));
const keyOf = (k) => k.toLowerCase().trim().replace(/\s+/g, '_');

// A question with fixed answers is answered with one of them. A model asked for one word may still write
// "true - she asked not to be called" or "**Yes**": the first word counts.
// About a call in Hindi it may answer in Hindi, in either script; "ji nahi" is a no, the "ji" is only polite.
const YES = /^(?:true|yes|y|haan|ha|ji|1|हाँ|हां|हा|जी)$/i, NO = /^(?:false|no|n|nahi|nahin|0|नहीं|नहिं|नही|ना)$/i, POLITE = /^[\s"'*]*(?:ji|जी)[\s,]+(?=(?:haan|nahin?|हाँ|हां|नहीं|नही)(?![\p{L}\p{M}]))/iu;
export function pick(options, v) {
  if (typeof v === 'boolean') v = String(v);
  if (/^\W*\w+\W+(?:if|when|or|in case)\b/i.test(String(v))) return null; // "true if the person asked", "true or false": the instruction repeated, not an answer
  const first = /[\p{L}\p{M}\p{N}]+/u.exec(String(v).normalize('NFC').replace(POLITE, ''))?.[0] ?? '';
  const hit = options.find((o) => o.toLowerCase() === first.toLowerCase());
  if (hit) return hit;
  if (options.includes('true')) { if (YES.test(first)) return 'true'; if (NO.test(first)) return 'false'; }
  return null;
}

// Calls fn(name, answer, confidence 0..1 or null) for every question that was answered.
export function eachAnswer(extracted, fn) {
  (function walk(o, depth) {
    if (!o || typeof o !== 'object' || depth > 6) return;
    for (const [k, v] of Object.entries(o)) {
      if (!v || typeof v !== 'object') { if (isAnswer(v)) fn(k, v, null); continue; }
      if (!isResult(v)) { walk(v, depth + 1); continue; }
      const key = RESULT_KEYS.find((r) => isAnswer(v[r]));
      if (key) fn(k, v[key], Number.isFinite(v.confidence) ? v.confidence : null);
    }
  })(extracted, 0);
}

// -> { field_name: answer }. A free text the engine's AI hardly believes itself is left out.
export function flattenExtracted(extracted) {
  const out = {};
  eachAnswer(extracted, (k, v, confidence) => {
    const key = keyOf(k), q = Object.hasOwn(QUESTIONS, key) ? QUESTIONS[key] : null;
    if (q?.kind === 'text' && confidence !== null && confidence < 0.5) return;
    if (key === '__proto__') return;
    out[key] = q?.kind === 'choice' ? pick(q.options.map((o) => o.value), v) ?? v : v;
  });
  return out;
}

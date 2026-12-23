// Post-call intelligence that works on every engine: outcome, lead score, sentiment, escalation.
// Engine-native extraction (Bolna Extractions / ElevenLabs data collection) is used when present and
// a transparent rule set (tuned for Hindi / Hinglish / English) fills the gaps.
import { detectOptOut } from './compliance.js';

// Flatten nested extraction objects ({ Category: { Field: { value|subjective } } }) to { field: value }.
export function flattenExtracted(extracted) {
  const out = {};
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o)) {
      const key = k.toLowerCase().trim().replace(/\s+/g, '_');
      if (v && typeof v === 'object') {
        const leaf = v.value ?? v.subjective ?? v.objective;
        if (leaf !== undefined && typeof leaf !== 'object') out[key] = leaf; else walk(v);
      } else if (v !== null && v !== undefined && v !== '') out[key] = v;
    }
  })(extracted);
  return out;
}
const truthy = (v) => v === true || /^(true|yes|haan|1)$/i.test(String(v ?? '').trim());

export function userText(transcript) {
  const lines = String(transcript || '').split('\n');
  const hasRoles = lines.some((l) => /^(user|assistant|agent|bot)\s*:/i.test(l));
  return (hasRoles ? lines.filter((l) => /^user\s*:/i.test(l)).map((l) => l.replace(/^user\s*:/i, '')) : lines).join(' ').toLowerCase();
}

const RE = {
  // Urgency needs an explicit signal. Bare "abhi" / "today" are not enough ("abhi busy hoon" is the opposite of urgent).
  hot: /(notice|scn|summon|urgent|deadline|last date|aaj hi|today itself|right now|abhi (chahiye|karna hai|kar do|kar dijiye|bhej|book|le)|turant|jaldi|immediately|ready (to|now)|book (kar|it|now)|le lunga|le lenge|send (the )?link|link bhej)/,
  warm: /(interested|chahiye|batao|bataiye|details|price|kitna|rate|kab|callback|call back|baad me|baad mein|kal|next week|soch(ta|ti|te)|whatsapp (kar|pe|par))/,
  cold: /(not interested|nahi chahiye|nahin chahiye|zaroorat nahi|no need|already (have|done)|kisi aur se|mat karo)/,
  wrong: /(wrong number|galat number|kaun bol|yeh .* ka number nahi|no such person)/,
  human: /(human|manager|insaan|kisi aadmi|officer|senior|complain|complaint|shikayat|dispute|galat (hai|charge|bill)|fraud|cheat|legal action|consumer court|refund)/,
  neg: /(angry|naraz|gussa|bakwas|worst|bekaar|bekar|pareshan|fraud|cheat|ghatiya|disappoint|not happy|khush nahi)/,
  pos: /(thank|dhanyavad|dhanyawad|shukriya|great|accha|achha|badhiya|bahut badiya|perfect|helpful|khush)/,
  yes: /\b(haan|ha|yes|ji haan|bilkul|theek hai|thik hai|ok|okay|confirm|sure)\b/,
  callback: /(callback|call back|baad me|baad mein|kal (call|phone)|later|busy (hoon|hu|right now)|abhi busy|meeting me)/,
};

export function analyzeCall({ transcript = '', extracted = null, summary = null, agentKey = '', seconds = 0 } = {}) {
  const f = flattenExtracted(extracted);
  const u = userText(transcript);
  const optOut = detectOptOut({ transcript, extracted });
  const needsHuman = truthy(f.needs_human) || truthy(f.dispute) || truthy(f.hardship_or_dispute) || RE.human.test(u);

  let rating = Number(f.rating);
  if (!(rating >= 1 && rating <= 5)) {
    const m = agentKey === 'feedback' ? u.match(/\b([1-5])\b/) : null;
    rating = m ? Number(m[1]) : null;
  }

  const temp = String(f.lead_temperature || '').toLowerCase();
  let score = temp.includes('hot') ? 85 : temp.includes('warm') ? 55 : temp.includes('cold') ? 20
    : RE.cold.test(u) ? 15 : RE.hot.test(u) ? 80 : RE.warm.test(u) ? 55 : 45;
  if (optOut) score = 0;

  let outcome;
  if (optOut) outcome = 'opt_out';
  else if (!u.trim() || seconds < 6) outcome = 'no_response';
  else if (RE.wrong.test(u)) outcome = 'wrong_number';
  else if (truthy(f.already_paid)) outcome = 'already_paid';
  else if (needsHuman) outcome = 'needs_human';
  else if (RE.cold.test(u)) outcome = 'not_interested';
  else if (truthy(f.confirmed) || truthy(f.order_confirmed) || f.promised_pay_date) outcome = 'confirmed';
  else if (RE.callback.test(u) || f.callback_time || f.new_preferred_time) outcome = 'callback';
  else if (score >= 70) outcome = 'hot_lead';
  else if (RE.yes.test(u)) outcome = 'confirmed';
  else outcome = 'completed';

  const sentiment = RE.neg.test(u) || (rating && rating <= 2) ? 'negative' : RE.pos.test(u) || (rating && rating >= 4) ? 'positive' : 'neutral';
  const escalate = !optOut && (needsHuman || score >= 70 || (rating != null && rating <= 2));

  return {
    outcome, score, temperature: score >= 70 ? 'hot' : score >= 50 ? 'warm' : 'cold', sentiment,
    needsHuman, optOut, escalate, rating, fields: f,
    escalateReason: !escalate ? null : needsHuman ? 'Asked for a person' : rating != null && rating <= 2 ? `Low rating (${rating} of 5)` : 'Hot lead',
    summary: summary || f.call_summary || (u ? u.trim().slice(0, 240) : null),
  };
}

// Dig a human name out of extraction data; fall back to the supplied default.
export function pickName(extracted, fallback = '') {
  const f = flattenExtracted(extracted);
  const n = f.name || f.customer_name || f.caller_name;
  return typeof n === 'string' && n.trim() ? n.trim().slice(0, 80) : fallback;
}

// Post-call intelligence that works on every engine: outcome, lead score, sentiment, escalation.
// Engine-native extraction (Bolna Extractions / ElevenLabs data collection) is used when present and
// a transparent rule set (tuned for Hindi / Hinglish / English) fills the gaps.
import { optOutSignal, detectDataRequest, turns } from './compliance.js';
import { categoryOf } from '../verticals/index.js';
import { flattenExtracted } from '../util/extracted.js';
import { romanise } from '../util/roman.js';
import { asksForYes, wantsSomething } from './outcomes.js';

export { flattenExtracted };
const truthy = (v) => v === true || /^(true|yes|haan|1)$/i.test(romanise(v).trim());
// A date or time field counts only when it holds one: "no" and "false" are not a promised date, and "No change",
// "same time" or "Not requested" in the new-time field mean the booking stands — nobody has to move anything.
const NOT_A_TIME = /^(no|false|(?:koi |kuchh? )?nahin?(?: (?:bataya|diya|kaha|maanga|manga|hai|tha|chahiye|pata)(?: .{0,20})?)?|0|no change|unchanged|same(?: time| slot| as before)?|as (?:scheduled|planned|booked)|not (?:requested|required|needed|asked|discussed|changed)|no (?:request|preference|new time|reschedul\w*|change requested))\.?$/i;
const given = (v) => { const t = String(v ?? '').trim(); return t !== '' && !NOT_A_TIME.test(romanise(t)) ? t : null; };

// What the person said, in lower case. The speakers are told apart the way the opt-out rules do it, so a transcript
// labelled "Agent: / Customer:", "bot: / human:" or "AI: / Caller:" is read like "assistant: / user:"; with no
// labels at all, every line counts.
export function userText(transcript) {
  const said = turns(transcript);
  return (said.some((t) => t.who) ? said.filter((t) => t.who === 'user') : said).map((t) => t.text).join(' ').toLowerCase();
}
// "I told your colleague not to call me", "don't call me later, call me now": the words "call me" are there, but
// as what is refused. They are left out before a hot lead or a request to be rung back is looked for. Only "call
// me" itself is left out: "abhi call mat karo, shaam ko karna" still asks for a call in the evening.
const REFUSED_CALL = /\b(?:not to|to not|never to|don'?t|dont|do not|never|mat)\s+(?:(?:ever|even|you|please)\s+)?(?:call|ring|phone|contact)\s+(?:me|us)\b(?:\s+(?:back|again|later|tomorrow|tonight|today|right now|now))?/g;

const LATER = '(?:later|baad|kal|parso|shaam|sham|subah|dopahar|raat|tomorrow|evening|morning|afternoon|tonight|next (?:week|month)|agle (?:hafte|mahine|week|month)|\\d{1,2}(?::\\d{2})?\\s*(?:baje|bajey|pm|am)|\\d+ (?:minute|min|ghante|ghanta|hour)s?|thodi der|(?:mon|tues|wednes|thurs|fri|satur|sun)day|somvar|mangalvar|budhvar|guruvar|shukravar|shanivar|ravivar)';
const ASK = '(?:kar(?:na|o|iye|iyega|ein|en|ta|te|ti| lena| lijiye| dena| dijiye| lo| do| lunga| lungi| dunga| dungi)|kijiye|kijiyega)\\b';
const RE = {
  // Urgency needs an explicit signal. Bare "abhi" / "today" are not enough ("abhi busy hoon" is the opposite of urgent),
  // and "jaldi" counts only as a request ("jaldi kar do"), not as praise ("refund jaldi mil gaya").
  hot: /(notice|scn|summon|urgent|deadline|last date|aaj hi|today itself|right now|abhi (chahiye|karna hai|kar do|kar dijiye|bhej|book|le)|turant|jaldi (se )?(chahiye|kar|bhej|bata|de ?do|dena|dijiye|book)|jald se jald|immediately|(?<![a-z])ready (to|now)|book (kar|it|now)|le lunga|le lenge|send (the )?link|link bhej)/,
  warm: /(interested|chahiye|batao|bataiye|details|price|kitna|rate|kab|callback|call back|baad me|baad mein|kal|next week|soch(ta|ti|te)|whatsapp (kar|pe|par))/,
  // "Aur kuch nahi chahiye" ends an order, it does not turn one down.
  // "mat karo" on its own turns the offer down; "tension mat karo" reassures, and "abhi call mat karo, shaam ko karna"
  // asks for a call later, so neither is a "no".
  cold: /(not interested|(?<!\baur kuchh? )nahin? chahiye|(?<!\b(?:call|phone) karne ki (?:koi )?)zaroorat nahi|no need|already (have|done)|kisi aur se|(?<!\b(?:tension|chinta|fikar|fikr|parwah|taklif|takleef|der|late|cancel|band|call|phone|fon|deliver|disturb) )mat karo(?! (?:tension|chinta|fikar|fikr|parwah)\b))/,
  // "Kaun bol raha hai?" is how half of all calls begin, so it says nothing about the number.
  wrong: /(wrong number|galat number|\b(?:yeh?|is) number (?:to )?galat|\byeh? .{0,60}? ka number nahi|no such person)/, // a limit on the gap: a long reply full of "yeh" was read over and over
  // "CA sahab se baat karni hai", "doctor se baat kara dijiye": a person was asked for by name or by post.
  human: /(human|manager|insaan|kisi aadmi|officer|senior|complain|complaint|shikayat|dispute|galat (hai|charge|bill)|fraud|cheat|legal action|consumer court|\b(?:kisi(?: [a-z]+)?|sahab|sir|madam|doctor|ca|owner|malik) se (?:meri )?baat kar(?:ni|na|ao|a do|a di|wa|aiye|iye)(?! pad))/,
  // Said to have paid, not that they will ("payment kar dunga"), not that it failed, came back or is in question.
  paid: new RegExp('\\balready paid\\b|\\b(?:i|we)(?: have|\'ve)? (?:already )?paid\\b'
    + '|(?<!\\b(?:agar|jab|yadi|refund|refund ka|refund ki) )\\b(?:payment|paise|paisa|fees?|emi|kist|bill|amount|kiraya|premium|bhugtan|dues?)\\b(?:(?!\\b(?:nahin?|na|fail(?:ed)?|refund|wapas|bounce|galat|double|kab|kya|kyun)\\b)[^.?!|]){0,24}?'
    + '\\b(?:ho (?:gaya|gayi|chuka|chuki)|kar (?:diya|di|chuk[aie])|de (?:diy[ae]|di|chuk[aie])|bhej (?:diy[ae]|di)|bhar (?:diya|di|chuk[aie])|daal (?:diy[ae]|di)|jama (?:kar (?:diy[ae]|di)|karwa (?:diy[ae]|di)|ho gay[ai])|done(?! hai kya)(?= (?:hai|sir|ji|bhai)\\b|\\s*(?:$|[.,!|])))\\b(?!\\s*(?:\\?|kya\\b|to\\b|jaa?yeg))'),
  // A refund is a matter for a person only when the customer is asking for one, not when they mention one they got.
  refund: /(refund|paise wapas|paisa wapas|money back)/,
  refundAsk: /(chahiye|nahi (mila|aaya|hua|diya)|nahin (mila|aaya|hua|diya)|not (received|got|yet|come)|abhi tak|kab (milega|aayega|doge|denge)|pending|wapas (do|karo|kijiye|chahiye|kar)|de ?do|dijiye|kar ?do|karwa|want|need|give|where is|haven'?t|didn'?t|still)/,
  neg: /(angry|naraz|gussa|bakwas|worst|bekaar|bekar|pareshan|fraud|cheat|ghatiya|disappoint|not happy|khush nahi)/,
  pos: /(thank|dhanyavad|dhanyawad|shukriya|great|accha|achha|badhiya|bahut badiya|perfect|helpful|khush)/,
  yes: /\b(haan|ha|yes|ji haan|bilkul|theek hai|thik hai|ok|okay|confirm|sure)\b/,
  // Said in so many words, before anything about ringing again is looked at: "haan confirm hai, ok see you later".
  sure: /\b(?:haan confirm|confirm hai(?! kya|\?)|confirm hi hai|confirm kar (?:do|dijiye|diya|dena)|confirmed|pakka (?:hai|aaung|aa)|aa jaung[ai]|aa jayeng[ei]|aa jaenge|pahunch jaung[ai]|i will (?:be there|come)|i'?ll (?:be there|come))\b/,
  // A request to be rung again names the call and a later time together ("kal subah call kijiye", "call me after 6",
  // "abhi call mat karo, shaam ko karna"), or says the person is busy. "See you later" and "baad mein dekhte hain"
  // are a goodbye, and "kal call nahi aaya" is a complaint: none of them asks for another call.
  callback: new RegExp(
    'callback|call back|\\b(?:call|ring|phone) (?:me |us )?(?:back|later|tomorrow|tonight|again (?:later|tomorrow)|after|in (?:the |an? )?(?:evening|morning|afternoon|hour|\\d+ min)|at \\d|next (?:week|month)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day)'
    + `|\\b${LATER}\\b[^.?!|]{0,25}\\b(?:call|phone|baat|ring) ${ASK}`
    + `|\\b(?:call|phone|baat)\\b[^.?!|]{0,30}\\b${LATER}\\b[^.?!|]{0,12}\\b(?:karna|karo|kariye|kariyega|karein|kijiye|kijiyega|kar lena|kar dena)\\b`
    + '|\\b(?:not now|abhi nahi|abhi nahin)\\b[^.?!|]{0,20}\\b(?:later|baad|kal|shaam)\\b'
    + '|busy (?:hoon|hu|hun|right now)|abhi busy|meeting (?:me|mein)|\\bdriving\\b|gaa?di chala'
    + '|\\bleave (?:me|us) alone (?:for (?:a|an|one|two|three|five|ten|some|few|\\d+|now)\\b|right now|now\\b|abhi\\b)'), // "leave me alone for five minutes"
};

// A rating is as often said in words ("paanch mein se chaar", "four stars"). "Ek" and "do" are also "a" and "give", so
// they count only beside a word that belongs to a rating.
const IN_WORDS = { ek: 1, one: 1, do: 2, two: 2, teen: 3, tin: 3, three: 3, chaar: 4, char: 4, four: 4, paanch: 5, panch: 5, five: 5 };
const RATED = '(?=\\s+(?:stars?|number|point|out of|mein se|me se|du?nga|du?ngi|doo?nga|doo?ngi|rating)\\b)';
const WORD_FOR_DIGIT = new RegExp(`\\b(?:(?:ek|do|one|two)${RATED}|(?<=\\b(?:mein se|me se|out of|sirf|rating) )(?:ek|do|one|two)|teen|tin|three|chaa?r|four|paa?nch|five)\\b(?! (?:hazaa?r|lakh|karod|crore|tareekh|sau)\\b)`, 'g');
// What number did the customer give when asked to rate? "4 out of 5" is 4, and "2 minute rukiye... 5 dunga" is 5:
// a digit that counts minutes, days or rupees (or is half of "2-3 din") is not a rating, and the last thing said is the answer.
function spokenRating(words) {
  const u = words.replace(WORD_FOR_DIGIT, (w) => IN_WORDS[w]);
  const outOf = u.match(/\b([1-5])\s*(?:out of|on|\/)\s*5\b/) || u.match(/\b5\s*(?:mein|me|main)\s*se\s*([1-5])\b/);
  if (outOf) return Number(outOf[1]);
  const rated = [...u.matchAll(/(?<!\d\s?[-–]\s?)\b([1-5])\b(?!\s*(?:[-–]\s*\d|minute|min|mins|second|sec|baje|bje|din|day|hour|ghant|baar|bar\b|time|mahine|month|hafte|week|saal|year|rupa|rs\b|log\b|percent|%|:\d|\/-))/g)];
  return rated.length ? Number(rated[rated.length - 1][1]) : null;
}

const ERASE = 'Asked for their personal data to be deleted', ACCESS = 'Asked what personal data is held about them';
const MAY_STOP = 'May have asked not to be called again - please check', NOT_THEN = 'Asked not to be called at certain times - please check';
// What the person was told would be taken care of. The assistant only takes it down: until somebody does it, the parcel
// goes to the old address and the clinic does not expect the patient. So each of these puts the call on the follow-up list.
const say = (v) => String(v).replace(/\s+/g, ' ').trim().slice(0, 100);
const NOTHING = /^(?:none|nothing|no|nil|n\/?a|null|not? (?:said|given|promised)|-)\.?$/i;
export const told = (v) => given(v) && !NOTHING.test(String(v).trim());
const denied = (v) => /^(?:false|no)$/i.test(String(v ?? '').trim());
// Sales calls: who said that the matter is still open, and named no time, is the lead the call was paid for.
const SEEKS = ['lead_qualify', 'reactivation'];
export const STILL_INTERESTED = 'Still interested, no time agreed: please ring them';
const PLAIN_TOMORROW = /^(?:(?:call |ring )?(?:me )?(?:back )?tomorrow|kal|कल|next day|agle din)\W*$/i;
/** "Ring me this evening": a time the dialer does not keep by itself. A plain "tomorrow" it does. */
export const namedTime = (v) => told(v) && !PLAIN_TOMORROW.test(String(v).trim());
const NOT_CONFIRMED = { appointment: 'Did not confirm the appointment: may not be coming', site_visit: 'Did not confirm the visit: may not be coming', booking_confirm: 'Did not confirm the booking: may not be coming', pickup_confirm: 'Did not confirm the pickup: the goods may not be ready', cod_confirm: 'Did not confirm the order' };
function toDo(f, agentKey, outcome) {
  const cancel = truthy(f.wants_cancel) || (agentKey === 'cod_confirm' && !truthy(f.order_confirmed) && told(f.cancel_reason));
  const time = told(f.preferred_time) ? ` (${say(f.preferred_time)})` : '';
  const open = NOT_CONFIRMED[agentKey] && !cancel && outcome !== 'callback' && !given(f.new_preferred_time) && denied(agentKey === 'cod_confirm' ? f.order_confirmed : f.confirmed);
  const thing = agentKey === 'appointment' ? 'appointment' : agentKey === 'site_visit' ? 'visit' : agentKey === 'booking_confirm' ? 'booking' : agentKey === 'pickup_confirm' ? 'pickup' : 'order';
  const noted = told(f.note) ? say(f.note) : '';
  return [
    open ? NOT_CONFIRMED[agentKey] : null,
    cancel ? `Wants to cancel the ${thing}${told(f.cancel_reason) ? ` (${say(f.cancel_reason)})` : ''}` : null,
    outcome === 'already_paid' && ['payment_reminder', 'emi_reminder'].includes(agentKey) ? `Says it is paid already${noted ? ` (${noted})` : ''}: check, and take it off the reminders` : null,
    agentKey === 'feedback' && Number(f.rating) === 3 && told(f.comment) ? `Not fully happy, 3 of 5 (${say(f.comment)})` : null,
    agentKey === 'cart_recovery' && told(f.blocker) && outcome !== 'not_interested' ? `Stopped at the order (${say(f.blocker)})` : null,
    agentKey === 'ndr_resolution' && noted ? `About the failed delivery: ${noted}` : null,
    ['pickup_confirm', 'booking_confirm'].includes(agentKey) && !cancel && noted ? `About the ${thing}: ${noted}` : null,
    told(f.ready_by) ? `Documents promised by ${say(f.ready_by)}` : null,
    SEEKS.includes(agentKey) && outcome === 'enquiry' && (truthy(f.still_interested) || truthy(f.interest_confirmed)) && ![f.callback_time, f.preferred_time, f.to_send].some(told) && !/think|sochkar|soch kar|सोच/i.test(String(f.objection || '')) ? STILL_INTERESTED : null,
    !cancel && told(f.redelivery_day) ? `Wants the delivery on another day (${say(f.redelivery_day)})` : null,
    !cancel && told(f.corrected_address) ? `Gave another address (${say(f.corrected_address)})` : null,
    truthy(f.wants_booking) || time ? `Wants an appointment${time}` : null,
    truthy(f.wants_collection) ? 'Wants help with the documents' : null,
    told(f.to_send) ? `Was promised on WhatsApp: ${say(f.to_send)}` : truthy(f.wants_link) ? 'Was promised the link on WhatsApp' : null,
  ].filter(Boolean);
}

const EXPERT = /\b(?:(?:e[kx]s?p[ae]rt|advisor|adviser|consultant|specialist|counsell?or|doctor|vakil|lawyer)s?|ca)\b/;
const WANTS_TO_TALK = /\b(?:baat (?:kar|ho)|milna|appointment|consult|slot|talk|speak|discuss|meet|call (?:book|rakh|chahiye))/;
const MORE_THAN_THAT = /human|manager|insaan|aadmi|officer|senior|complain|shikayat|dispute|galat|fraud|cheat|legal action|consumer court|refund|owner|malik/;
const NOW = /\b(?:turant|urgent|emergency|immediately|right now|right away|abhi ke abhi|abhi (?:baat|call|phone|milna)|(?:baat|call|phone|milna|talk|speak)\b.{0,25}\b(?:abhi|now)\b|(?:tez|bahut|bohot) dard|sooj|khoon|bleeding|swollen|swelling)/;
export function analyzeCall({ transcript = '', extracted = null, summary = null, agentKey = '', seconds = 0 } = {}) {
  const f = flattenExtracted(extracted);
  const said = userText(transcript); // as the engine wrote it: this is what a summary shows
  const u = romanise(said).toLowerCase(); // Hindi script in the spelling the rules below know
  const asked = u.replace(REFUSED_CALL, ' '); // what is left once "not to call me" is taken out
  const heard = optOutSignal({ transcript, extracted });
  const optOut = heard.optOut;
  // Not a clear "stop", but close to one or a limit on when to ring ("Sunday ko call mat karna"): nothing is
  // blocked, a person listens and decides. And a request about personal data is always answered by a person.
  const optOutUnsure = optOut ? null : heard.unsure;
  const dataRequest = detectDataRequest(transcript);
  // A new time for an appointment or visit is a job for a person: someone has to move the booking.
  const newTime = given(f.new_preferred_time);
  const callbackTime = given(f.callback_time);
  const askedForPerson = truthy(f.needs_human) || truthy(f.dispute) || truthy(f.hardship_or_dispute) || RE.human.test(u) || (RE.refund.test(u) && RE.refundAsk.test(u));
  const needsHuman = askedForPerson || !!newTime;
  // "I want to talk to you about it tomorrow" is what an appointment is for: once one is booked, nobody has to ring before
  // it, also when the engine's AI counts the booked talk itself as "a person has to call". Not when they are upset, cannot
  // wait, or named a manager, a complaint or money to be given back.
  const bookingIsEnough = askedForPerson && !truthy(f.dispute) && !truthy(f.hardship_or_dispute) && (EXPERT.test(u) || (WANTS_TO_TALK.test(u) && !RE.human.test(u)))
    && ![MORE_THAN_THAT, NOW, RE.neg].some((re) => re.test(u));

  let rating = Number(f.rating);
  if (!(rating >= 1 && rating <= 5)) rating = agentKey === 'feedback' ? spokenRating(u) : null;

  const temp = String(f.lead_temperature || '').toLowerCase();
  const keen = truthy(f.still_interested) || truthy(f.interest_confirmed) || truthy(f.wants_link);
  let score = temp.includes('hot') ? 85 : temp.includes('warm') ? 55 : temp.includes('cold') ? 20
    : RE.cold.test(u) ? 15 : RE.hot.test(asked) ? 80 : RE.warm.test(u) || keen ? 55 : 45;
  if (optOut) score = 0;

  // What the customer said decides the outcome. How long the call lasted only matters when nothing they said does:
  // "wrong number" in four seconds is a wrong number, and a call with no duration reported is not "no response".
  let outcome;
  if (optOut) outcome = 'opt_out';
  else if (!u.trim()) outcome = 'no_response';
  else if (RE.wrong.test(u)) outcome = 'wrong_number';
  else if (truthy(f.already_paid)) outcome = 'already_paid';
  else if (needsHuman) outcome = 'needs_human';
  else if (score < 70 && RE.paid.test(u)) outcome = 'already_paid'; // the engine's own answer comes first, above
  else if (RE.cold.test(u)) outcome = 'not_interested';
  else if (truthy(f.confirmed) || truthy(f.order_confirmed) || given(f.promised_pay_date)) outcome = 'confirmed';
  else if (score >= 70) outcome = 'hot_lead'; // a hot lead goes to a person now, even if they also said "call me later"
  else if (asksForYes(agentKey) && RE.sure.test(u)) outcome = 'confirmed'; // a clear yes stands, whatever is said in goodbye afterwards
  else if (RE.callback.test(asked)) outcome = 'callback'; // only the customer's own words ask for another call
  else if (seconds > 0 && seconds < 6) outcome = 'no_response';
  // A caller who says "theek hai" to the receptionist has confirmed nothing: there it matters whether they wanted something.
  else if (!asksForYes(agentKey)) outcome = callbackTime || wantsSomething(u, f) ? 'enquiry' : 'completed';
  // "Haan ji, main thodi der mein call karta hoon": a yes to the call, not to "are the documents ready?".
  else if (RE.yes.test(u)) outcome = agentKey === 'gst_reminder' && callbackTime && !truthy(f.documents_ready) ? 'callback' : 'confirmed';
  else outcome = 'completed';
  // On a call to somebody who is a customer already, a yes or a promise to pay is what the call was for. That is not
  // somebody about to buy, however keen they sounded, and nobody has to ring them.
  if (score > 60 && categoryOf(agentKey) === 'service' && ['confirmed', 'already_paid'].includes(outcome)) score = 60;
  // Someone who may have asked not to be called is not rung again by the dialer on a guess: a person looks first.
  if (optOutUnsure && ['callback', 'no_response', 'completed', 'enquiry'].includes(outcome)) outcome = 'needs_human';

  const sentiment = RE.neg.test(u) || (rating && rating <= 2) ? 'negative' : RE.pos.test(u) || (rating && rating >= 4) ? 'positive' : 'neutral';
  const lowRating = rating != null && rating <= 2;
  // A time the customer asked to be rung at is kept by a person, unless the assistant is already going to ring again.
  // Nobody rings a caller back by itself, so there it is always a person's job.
  const wantsCallAt = (!!callbackTime && !['callback', 'wrong_number', 'not_interested'].includes(outcome)) || (outcome === 'callback' && agentKey === 'receptionist');
  const jobs = optOut || ['no_response', 'wrong_number'].includes(outcome) ? [] : toDo(f, agentKey, outcome);
  if (outcome === 'confirmed' && jobs.some((j) => /^(?:Wants to cancel|Did not confirm)/.test(j))) outcome = 'needs_human'; // nothing was confirmed
  // Somebody has to ring this person back ...
  const callBack = !optOut && (needsHuman || score >= 70 || lowRating || wantsCallAt);
  const callbackReason = !callBack ? null : truthy(f.dispute) ? 'Says the bill is wrong' : truthy(f.hardship_or_dispute) ? 'Cannot pay now, or says the amount is wrong' : askedForPerson ? 'Asked for a person' : newTime ? `Asked for a new time (${newTime.slice(0, 60)})`
    : lowRating ? `Low rating (${rating} of 5)` : score >= 70 ? 'Hot lead' : callbackTime ? `Asked for a call back (${callbackTime.slice(0, 60)})` : 'Asked for a call back';
  // ... or somebody has to look at the call: a data request (also from someone who opted out), a possible "stop".
  const reasons = [
    dataRequest === 'erase' ? ERASE : dataRequest === 'access' ? ACCESS : null,
    optOutUnsure === 'stop' ? MAY_STOP : optOutUnsure === 'times' ? NOT_THEN : null,
    callbackReason, ...jobs,
  ].filter(Boolean);
  const escalate = reasons.length > 0;

  return {
    outcome, score, temperature: score >= 70 ? 'hot' : score >= 50 ? 'warm' : 'cold', sentiment,
    needsHuman: needsHuman || !!optOutUnsure || !!dataRequest, optOut, optOutUnsure, dataRequest, escalate, rating, fields: f,
    escalateReason: escalate ? reasons.join('; ') : null, callbackReason, toDo: jobs,
    // What the person on the follow-up list is waiting for: a call back, something to be done, or only for someone to check.
    followUpKind: !escalate ? null : callbackReason ? 'callback' : optOutUnsure ? 'check' : dataRequest ? 'data_request' : 'to_do',
    summary: summary || f.call_summary || (said ? said.trim().slice(0, 240) : null),
    ...(bookingIsEnough ? { bookingIsEnough } : {}),
  };
}

// Dig a human name out of extraction data; fall back to the supplied default.
export function pickName(extracted, fallback = '') {
  const f = flattenExtracted(extracted);
  const n = f.name || f.customer_name || f.caller_name;
  return typeof n === 'string' && n.trim() ? n.trim().slice(0, 80) : fallback;
}

// The assistant booked an appointment on this call (services/diary.js). What the words alone would have led to, a ring
// back to agree on a time or to a hot lead, is done with that. Somebody who asked for a person all the same, was
// unhappy, or may want no more calls is still waiting for one.
export function afterBooking(a) {
  if (a.optOut) return a;
  // On a call about an appointment the person has already, a new time leaves the old one standing: it was made elsewhere,
  // the assistant cannot take it out, and has just said that the team does.
  const why = a.callbackReason || '', moved = /^Asked for a new time/.test(why);
  const stays = moved ? 'Moved to a new time: take out the old appointment' : /^Low rating/.test(why) || (/^(?:Asked for a person|Says the bill|Cannot pay)/.test(why) && !a.bookingIsEnough) ? why : null;
  const toDo = (a.toDo || []).filter((j) => !j.startsWith('Wants an appointment')); // that one is done
  const reasons = [a.dataRequest && (a.dataRequest === 'erase' ? ERASE : ACCESS), a.optOutUnsure && (a.optOutUnsure === 'stop' ? MAY_STOP : NOT_THEN), stays, ...toDo].filter(Boolean);
  return { ...a, toDo, outcome: 'booked', needsHuman: moved || !!(stays && /person|Says the bill|Cannot pay/.test(stays)) || !!a.optOutUnsure || !!a.dataRequest, callbackReason: stays, escalate: reasons.length > 0, escalateReason: reasons.join('; ') || null,
    followUpKind: !reasons.length ? null : stays ? 'callback' : a.optOutUnsure ? 'check' : a.dataRequest ? 'data_request' : 'to_do' };
}

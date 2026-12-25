// The checks every outbound call passes before it is dialled, the same for every client: calling hours, the
// do-not-call list, recorded consent and the DND register for sales calls, the daily limit per number and the
// minute limit — and what a finished call says about being called again. docs/COMPLIANCE.md says which rule each
// check was written for. These are checks in software; whether a campaign is lawful is for the business to decide.
import { db } from '../db/index.js';
import { cfg, envStr } from '../config/env.js';
import { VERTICALS, ARCHETYPES, isPromotional, longest } from '../verticals/index.js';
import { TRIAL_MINUTES } from '../config/tiers.js';
import { normalizePhone, isValidE164, sha256, newId } from '../util/ids.js';
import { scrub } from '../integrations/dnd.js';
import { eachAnswer, pick } from '../util/extracted.js';
import { romanise, hasHindi } from '../util/roman.js';

// Left empty it is 3. A value that is not a number stays what it always was: no call passes until it is put right.
export const MAX_CALLS_PER_NUMBER_PER_DAY = () => Number(envStr('MAX_CALLS_PER_NUMBER_PER_DAY', '3'));
const DAY_MS = 86400000;

// Wall-clock parts in IST (UTC+5:30), independent of the server's timezone.
export function ist(now = new Date()) {
  const d = new Date(now.getTime() + 5.5 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return { hour: d.getUTCHours(), minute: d.getUTCMinutes(), day: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, month: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}`, dom: d.getUTCDate() };
}

// Calling hours are the narrowest of three: the platform's window (CALL_WINDOW_START to CALL_WINDOW_END, India
// time; 9:00 to 21:00 unless set), the window of the client's line of business (lenders 8:00 to 19:00, so 9:00
// to 19:00 with the platform's usual window) and the client's own. A sales call starts at 10:00 at the earliest
// (SALES_WINDOW_START): that is the time from which people who chose nothing at their operator accept them.
export function windowFor(client, agentKey = null) {
  let start = cfg.windowStart, end = cfg.windowEnd;
  for (const w of [VERTICALS[client?.vertical]?.callWindow, client?.callWindow]) {
    if (w) { start = Math.max(start, Number(w.start)); end = Math.min(end, Number(w.end)); }
  }
  if (agentKey && isPromotional(agentKey)) start = Math.max(start, cfg.salesWindowStart);
  return { start, end };
}
export function isWithinWindow(client, now = new Date(), agentKey = null) {
  const { start, end } = windowFor(client, agentKey);
  const h = ist(now).hour;
  return h >= start && h < end;
}

// The number a call leaves from. The 140 series is for sales calls and for nothing else, so a client that makes both
// kinds has two numbers: `salesNumber` for the sales calls, `fromNumber` for everything else.
export const isSalesNumber = (n) => /^\+91140\d{7}$/.test(n || '');
export const callsFrom = (client, agentKey) => (isPromotional(agentKey) && client?.salesNumber) || client?.fromNumber || cfg.bolnaFrom || null;

// ---- suppression (opt-out / DND) — per client, plus a reseller-wide list under clientId "*" ----
// A do-not-call request stays for good: only a person removing the entry ends it. OPTOUT_SUPPRESSION_DAYS
// (a positive number) brings back an expiry that many days after the request; 0 or unset means never.
export const suppressionDays = () => cfg.suppressionDays;
const supId = (clientId, num) => `${clientId}:${num}`;
// `until` is only what the portal shows. Entries written while every opt-out lapsed after 90 days carry an
// `until` that must no longer end the block, so what is enforced is: an expiry given for this one entry
// (expiresAt), or the setting above counted from the day of the request.
const lapsesAt = (rec) => rec.expiresAt || (suppressionDays() && rec.at ? new Date(new Date(rec.at).getTime() + suppressionDays() * DAY_MS).toISOString() : null);
export async function isSuppressed(clientId, num, now = new Date()) {
  const n = normalizePhone(num);
  if (!n) return false;
  for (const scope of [clientId, '*']) {
    const rec = await db.get('suppression', supId(scope, n));
    if (!rec) continue;
    const end = lapsesAt(rec);
    if (!(end && new Date(end) < now)) return true;
    // The entry has lapsed (OPTOUT_SUPPRESSION_DAYS): the block ends, the withdrawal of consent does not. An entry
    // made by an earlier version has no withdrawal row on the ledger, so it gets one here, dated the day of the
    // request — before whoever asked goes on to look at the ledger. Sales calls then still need fresh consent.
    await keepWithdrawal({ ...rec, clientId: scope, number: n });
  }
  return false;
}
export async function addSuppression(clientId, num, reason = 'opt_out', { days } = {}) {
  const n = normalizePhone(num);
  if (!n) return null;
  const at = new Date();
  const span = days ?? suppressionDays();
  const until = span ? new Date(at.getTime() + span * DAY_MS).toISOString() : null;
  const rec = { clientId, number: n, reason, at: at.toISOString(), until, ...(days != null ? { expiresAt: until } : {}) };
  await db.put('suppression', supId(clientId, n), rec);
  // An opt-out revokes every earlier consent for that number (DPDP: consent must be as easy to withdraw as to give).
  for (const c of await db.list('consent', { where: clientId === '*' ? { number: n } : { clientId, number: n } })) {
    if (!c.revokedAt) await db.patch('consent', c.id, { revokedAt: rec.at, revokedReason: reason });
  }
  // The withdrawal itself goes on the ledger, so it is remembered after the block is lifted even when no consent
  // had been recorded yet: from here on, only consent recorded AFTER this moment can bring sales calls back.
  await keepWithdrawal(rec, { renew: true });
  return rec;
}
// The withdrawal row for a do-not-call entry: one per client and number, dated the day the person asked and
// carrying the entry's reason. A new request moves the date forward (renew). Entries made by earlier versions
// have no such row, so it is also written when an entry is taken off the list: then only if absent, and still
// dated the day of the request, not the day of the removal.
export async function keepWithdrawal(entry, { renew = false } = {}) {
  if (!entry?.clientId || !entry?.number) return false;
  const at = entry.at || new Date().toISOString(), reason = entry.reason || 'opt_out';
  const id = `wd_${sha256(`${entry.clientId}|${entry.number}`).slice(0, 32)}`;
  const row = { clientId: entry.clientId, number: entry.number, purpose: 'withdrawal', source: reason, ref: null, ip: null, text: null, at, revokedAt: at, revokedReason: reason };
  if (!renew) return !!(await db.insert('consent', id, row));
  await db.put('consent', id, row);
  return true;
}
// Taking a number off the do-not-call list lets service calls through again. It never brings sales calls back:
// the record that this person withdrew consent stays on the ledger, whichever version wrote the entry.
export async function removeSuppression(clientId, num) {
  const n = normalizePhone(num);
  const entry = n ? await db.get('suppression', supId(clientId, n)) : null;
  if (!entry) return false;
  await keepWithdrawal({ ...entry, clientId, number: n });
  return db.del('suppression', supId(clientId, n));
}

// ---- opt-out detection ----
// The script promises on every call that "stop / not interested / do not call / mat karo" ends the calls, so
// those words must be recognised in English, Hindi and Hinglish — while "call me later", "tension mat karo",
// "interest nahi lagega na?" or "dukaan band kar di" must not put a customer on the do-not-call list for good.
//
// Every reply is read three ways:
//   'yes'    the person asked not to be called again: the number is blocked for good.
//   'maybe'  it may have been a request to stop, or it limits when, for how long, about what or whom to call
//            ("Sunday ko call mat karna", "do din call mat karna", "offers ke liye call mat karna, baaki theek
//            hai", "kitni baar call karoge"): nothing is blocked, the call is put in front of a person to decide.
//   nothing  an everyday sentence, a question, or "not now, call me later".
// The rules are precise on purpose. Behind them is a net (MAY_MEAN): a sentence that puts a word for calling
// next to "don't", "stop", "mat", "nahi" or "band", and that no rule read as a request or as harmless, goes to a
// person as 'maybe'. A way of saying "do not call me" that nobody thought of is then seen by someone, not lost.
const NEG = '(?:mat|na|nahi|nahin|nhi|nai|nako|naka)';
const NAHI = '(?:nahi|nahin|nhi|nai)';
const GAP = '[^.?!|\\u0964\\u0965]'; // anything but the end of a sentence
// Devanagari has no \b. A word ends where no Devanagari letter, sign or digit follows: at a space, at the end, or
// at any punctuation — the Hindi full stop (। and ॥) included, which is how speech-to-text ends a sentence.
const HI = '[\\u0900-\\u0963\\u0966-\\u097F]';
const HI_END = `(?!${HI})`;
const NAHI_HI = '(?:नहीं|नही|नहि)';
const MAT_HI = `(?<!${HI})मत${HI_END}`;
const CALL = '(?:call|calls|phone|fon)';
const CALL_HI = '(?:कॉल|काल|कोल|फोन|फ़ोन)';
// What may stand between "call" and "mat": "call bilkul mat karna", "phone dobara mat karna".
const FILL = '(?:(?:bilkul|kabhi|bhi|to|toh|hi|dobara|dubara|dobaara|wapas|please|pls|plz|kripya|ab|aap|aap\\s+log|tum|tu|mujhe|mujhko|mereko|humein|hume|hamein|humko|hamko|yaar|bhai|phir|fir|phir\\s+se|fir\\s+se|aage\\s+se|aainda|ainda)\\s+){0,3}';
const FILL_HI = '(?:(?:बिल्कुल|बिलकुल|कभी|भी|तो|ही|दोबारा|दुबारा|वापस|प्लीज|प्लीज़|कृपया|अब|आप|आप\\s+लोग|तुम|तू|मुझे|मुझको|हमें|हमको|यार|भाई|फिर|फिर\\s+से|आगे\\s+से|आइंदा)\\s+){0,3}';
// What is done with a handset or a line, not to a person: "phone mat rakhna", "call mat kaato", "call mat lena".
const NOT_RINGING = '(?:kaa?t\\w*|rakh\\w*|uth\\w*|lo|le|lena|leni|lene|lijiye|bhoo?l\\w*|chh?od\\w*|tod\\w*|bech\\w*|badal\\w*|hold|cut|band|bandh|switch|silent|dekh\\w*|dikha\\w*|chala\\w*|use|kharid\\w*|paka?d\\w*)\\b';
const NOT_RINGING_HI = `(?:(?:काट|रख|उठ|भूल|छोड़|छोड|तोड़|तोड|बेच|बदल|देख|दिखा|चला|खरीद|पकड़)${HI}*|(?:लो|ले|लेना|लीजिए|बंद|बन्द)${HI_END})`;
// "Give": "mujhe call mat dena" asks for no call, like "call mat karna". Only a handset is given to somebody else
// ("phone mat dena bachchon ko"), and "mat dena" with no call beside it is about something else ("OTP mat dena").
const GIVE = '(?:de|dena|deni|dene|dein|dijiye|dijiyega|do)\\b';
const GIVE_HI = `(?:दे|दो|देना|देनी|देने|दें|दीजिए|दीजिये|दीजिएगा)${HI_END}`;
const TO_SOMEONE = '(?!(?:mujhe|mujhko|mujh|mere|mereko|hume|humko|hamein|hamko|humein|hamen|hum|aap)\\b)[a-z]{2,}(?:\\s+(?:ji|sahab|sir|madam|bhai))?\\s+ko\\b';
// "Do it", as said to someone: kar, karo, kiya karo, kariyo, karjo, kijiye, karne ka, lagana, milana, maarna. After
// "mat" anything but a handset verb forbids the call, so this list only decides after "na" and "nahi", which also
// describe: "call nahi karna" forbids, "call nahi karna pada", "call nahi laga" and "call na aaye to" do not.
const DO = '(?:(?:kiya|lagaya)\\s+)?(?:karo|karna(?!\\s+(?:pad|hoga|tha|pada))|karne\\s+ka|kariye|kariyega|kariyo|karjo|karein|karen|kare|kijiye|kijiyega|lagana|lagao|lagaiye|lagaiyega|milana|milao|maarna|maaro|kar\\b(?!\\s+(?:ke|k|rah\\w*|pa\\w*|sak\\w*|diy\\w*|di|liy\\w*|chuk\\w*|le|len\\w*|lun\\w*|lu|de|den\\w*|dun\\w*|du|ta|ti|te)\\b))\\b';
const DO_HI = `(?:(?:किया|लगाया)\\s+)?(?:करो|करना(?!\\s+(?:पड़|पड|होगा|था))|करने\\s+का|करें|करे|करिए|करिये|करिएगा|करियेगा|करियो|करजो|कीजिए|कीजिये|कीजिएगा|कीजियेगा|लगाना|लगाओ|लगाइए|लगाइये|लगाइएगा|लगाइयेगा|मिलाना|मिलाओ|कर(?!${HI})(?!\\s+(?:पा|सक|रह|के${HI_END}|दिय|दी${HI_END}|लिय|चुक)))${HI_END}`;
const TAGS = '(?:please|pls|plz|ji|sir|madam|bhai|yaar|ok|okay|theek\\s+hai|thik\\s+hai|samjhe|samjha|प्लीज|जी|भाई|ठीक\\s+है|समझे)';
const END = `(?=\\s*(?:${TAGS}\\s*)*(?:$|[.,!|\\u0964\\u0965])|\\s*(?:${TAGS}\\s*)+\\?)`; // nothing more is said in this clause but a "please" or an "okay" — which may be asked: "dobara call nahi please?"
const WANT_NONE = '(?:(?:aana\\s+)?chahiye|mangta|maangta)\\b'; // "call nahi chahiye", "call nahi aana chahiye", "call nahi mangta"
const AGAIN = '(?:dobara|dubara|dobaara|phir\\s+se|fir\\s+se|phir\\s+kabhi|kabhi|aage\\s+se|aainda|ainda|aaj\\s+ke\\s+baad|iske\\s+baad|ab\\s+se|abhi\\s+se|aaj\\s+se|kal\\s+se)';
const AGAIN_HI = '(?:दोबारा|दुबारा|फिर से|फिर कभी|कभी|आगे से|आइंदा|आज के बाद|इसके बाद|अब से|अभी से|आज से|कल से)';
const STOP_IT = '(?:karo|kar\\s*do|kar\\s+dijiye|kar\\s+dena|kar\\s+dein|kijiye|kariye|karein|karen|karna|karwao)';
// "May no call come": "mujhe call na aaye", "dobara call nahi aaye to accha hai". With "to" it is a condition ("call
// na aaye to main aa jaunga") unless what follows is "accha" / "behtar".
const BETTER = '(?:accha|achha|acha|behtar|theek|thik|sahi|badhiya)\\b';
const BETTER_HI = '(?:अच्छा|बेहतर|ठीक|सही)';
const NONE_COMES = `aa(?:ye|yein|yen|e)\\b(?!\\s+(?:to|toh)\\b(?!\\s+${BETTER}))`;
const NONE_COMES_HI = `(?:आए|आये|आएं|आयें)${HI_END}(?!\\s+तो${HI_END}(?!\\s+${BETTER_HI}))`;
// From now on, as it is said before "call nahi aaye": "dobara", "aage se", "ab" — not "ab tak" (so far).
const HENCE = '(?:dobara|dubara|dobaara|phir\\s+se|fir\\s+se|phir|fir|aage\\s+se|aainda|ainda|aaj\\s+ke\\s+baad|iske\\s+baad|ab\\s+se|abhi\\s+se|aaj\\s+se|kal\\s+se|ab(?!\\s+tak\\b))';
const HENCE_HI = '(?:दोबारा|दुबारा|फिर से|फिर|आगे से|आइंदा|आज के बाद|इसके बाद|अब से|अभी से|आज से|कल से|अब(?!\\s+तक))';
// "... mat <anything but a handset verb>"; after na / nahi the verb decides, or the clause ends there.
const FORBID = `(?:(?:mat|nako|naka)\\b(?!\\s+${NOT_RINGING})|${NEG}(?:\\s+${DO}|\\s+${WANT_NONE}|${END})|(?:na|${NAHI})\\s+${NONE_COMES}|na\\s+(?:dena|dein|dijiye|dijiyega)\\b)`;
const FORBID_HI = `(?:${MAT_HI}(?!\\s+${NOT_RINGING_HI})|(?<!${HI})(?:मत|न|ना|${NAHI_HI})${HI_END}(?:\\s+${DO_HI}|\\s+चाहिए|${END}|\\s+${NONE_COMES_HI}))`;
// A phone can be handed over: "phone mat dena" with nothing else said is for a person to hear, not a rule's "yes".
const NOT_HANDED = `(?!(?<=\\b(?:phone|fon)\\s+${FILL}(?:mat|nako|naka))\\s+${GIVE})`;
const NOT_HANDED_HI = `(?!(?<=(?:फोन|फ़ोन)\\s+${FILL_HI}मत)\\s+${GIVE_HI})`;

// Said about a call, not asked of the caller. These words are taken out before anything else is read, so neither
// a rule nor the net finds a request in them: a form of address, a call that did not come or could not be taken,
// a phone that was switched off, "don't hang up".
const NO_CALL_CAME = 'aa(?:ya|yi|ta|ti|te)\\b|de\\s+(?:pa\\w*|sak\\w*|rah\\w*)\\b|diy[ae]\\b(?!\\s+kar(?:o|ein|en|iye|iyega|na)\\b)|aa\\s+(?:raha|rahi|rahe|paya|payi|saka)\\b|lag(?:a|i|e|ta|ti|te)\\b|lag\\s+(?:raha|rahi|paya|payi|saka|pata)\\b|mil(?:a|i|ta|ti)\\b|mil\\s+(?:raha|rahi|paya|payi)\\b|hu[ai]\\b|ho\\s+(?:raha|rahi|paya|payi|pata|pati|saka|sakta|sakti)\\b|kar\\s+(?:pa\\w*|sak\\w*|rah\\w*)\\b|kiy[ae]\\b(?!\\s+(?:kar|kij|jaa?ye|jaa?na|jaa?ega))|ki\\b(?!\\s+(?:jaa?ye|jaa?ni|jaa?egi))|kar[ai]\\b|kart[aei]\\b|karung[ai]\\b|sun(?:a|i|ai)\\b|dekh[ai]\\b|receive\\b|pick\\b|attend\\b|connect\\b|chal\\s+rah\\w*|karna\\s+(?:pad\\w*|hoga|tha|pada)\\b';
// A name ends what is said about it: the end of the clause, or a word that starts the next one. Speech-to-text often
// leaves the commas out, so "don't call me that's it" and "don't call it disturbs my work" must not read as names.
const NAME_ENDS = "(?=\\s*(?:$|[.,!?|;]|(?:and|but|because|since|as|so|just|please|pls|i|i'?m|we|it'?s|my|okay|ok|aur|lekin|kyunki|main|mera|meri|mere)\\b(?!')))";
const HARMLESS = [
  // forms of address and names for things: "don't call me sir, call me Ramesh", "don't call me aunty", "don't call it a loan"
  /\b(?:do\s*not|don'?t|dont)\s+call\s+(?:me|us)\s+[a-z']+(?:\s+[a-z']+)?\s*,?\s*(?:just\s+|please\s+|only\s+)?call\s+(?:me|us)\s+(?!later|back|tomorrow|tonight|after|before|when|again|at|on|in|next|only|if|once|now|anytime)[a-z]+/gi,
  /\b(?:do\s*not|don'?t|dont)\s+call\s+(?:me|us)\s+(?:sir|madam|ma'?am|bhai|bhaiya|bro|brother|sister|behen|ji)(?=\s*,?\s*(?:i\s+am|i'?m)\s+(?:a|an|just|only)\s+(?:lady|woman|girl|man|boy|student|doctor|teacher|child|kid)\b)/gi, // "don't call me sir, I am a lady"
  /\b(?:do\s*not|don'?t|dont|never|stop|quit)\s+call(?:ing)?\s+(?:me|us|him|her|them)\s+(?:(?:a|an|the|as|by|like)\s+)?(?:aunty|auntie|aunt|uncle|didi|behenji|mister|mr|mrs|miss|ms|darling|baby|babu|names?)\b/gi,
  new RegExp(`\\b(?:do\\s*not|don'?t|dont|never|stop|quit)\\s+call(?:ing)?\\s+(?:me|us|him|her|them)\\s+that(?=\\s*(?:$|[.,!?|;]))`, 'gi'),
  new RegExp(`\\b(?:do\\s*not|don'?t|dont|never|stop|quit)\\s+call(?:ing)?\\s+(?:it|this|that)\\s+(?:a|an|the|as|my|your)(?:\\s+(?!(?:number|nambar|phone|mobile|office|home|house|last|first|second|third|final)\\b)[a-z']+){1,3}?${NAME_ENDS}`, 'gi'), // "don't call it a credit card loan"
  new RegExp(`\\b(?:do\\s*not|don'?t|dont|never|stop|quit)\\s+call(?:ing)?\\s+(?:me|us|him|her|them)\\s+(?:a|an)\\s+(?!first|second|third|single|lot|little|bit|few|couple|number|customer|hundred|thousand|dozen|million|zillion|day|week|month|year|minute|moment|while|[a-z]+th\\b)[a-z]+(?:\\s+[a-z]+)?${NAME_ENDS}`, 'gi'), // "don't call me a defaulter", not "don't call me a fifth time"
  new RegExp(`\\b(?:do\\s*not|don'?t|dont|never|stop|quit)\\s+call(?:ing)?\\s+it\\s+(?!again|anymore|any\\b|back|now|ever|here|today|tonight|tomorrow|please|pls|at\\b|on\\b|in\\b|before|after|till|until|for\\b|from|if\\b|when|and\\b|or\\b|but\\b|number|phone|mobile|[a-z]+s\\b)[a-z]+${NAME_ENDS}`, 'gi'), // "don't call it late, I paid on the due date" - not "don't call it disturbs my work"
  new RegExp(`\\b(?:to\\s+be\\s+)?called\\s+(?:(?:as\\s+)?an?|as)\\s+(?!(?:i|you|we|they|and|an?|hour|minute|second|third|number|customer)\\b)[a-z]+(?:\\s+[a-z]+)?${NAME_ENDS}`, 'gi'), // "I don't want to be called a defaulter"
  // what the speaker does or does not do: "I don't call customers on Sunday", "we never call our suppliers, they call us"
  /\b(?:i|we)\s+(?:(?:usually|generally|normally|really|personally)\s+)?(?:do\s*not|don'?t|dont|never)\s+(?:(?:usually|generally|normally|ever|even)\s+)?(?:call|phone|ring|contact)\b/gi, // only these words: what follows is read like the rest
  /\b(?:do\s*not|don'?t|dont|never|let'?s(?:\s+not)?)\s+call\s+it\s+(?:a\s+day|quits)\b/gi, // a way of saying "stop working"
  /\b(?:do\s*not|don'?t|dont|never)\s+ring\s+(?:the\s+|my\s+|our\s+)?(?:door\s*)?(?:bell|door)\b/gi,
  // a complaint that calls do not come, a question whether they stopped, "please don't stop calling"
  /\b(?:you|u|they|he|she|we|nobody|no\s*one|aap|(?:your|the)\s+(?:people|team|staff|office|doctor|agent|guys))(?:\s+(?:people|guys|log))?\s+never\s+(?:call|calls|called|phone|ring|rang|contact)\w*\b(?![^.,?!|]{0,24}\b(?:again|any\s*more|anymore|hereafter|henceforth)\b)/gi,
  /\bdid\s+(?:you|u|they|he|she|we)(?:\s+(?:people|guys|all))?\s+(?:ever\s+|really\s+|just\s+)?stop\s+(?:calling|phoning|ringing|contacting)\b(?:\s+(?:me|us|you|him|her|them))?/gi,
  /\b(?:do\s*not|don'?t|dont)\s+(?:ever\s+|just\s+)?(?:stop|quit)\s+(?:calling|phoning|ringing|contacting)\b/gi,
  // the handset and the line: "phone mat rakhna", "call mat kaato", "phone nahi uthaya", "bhoolna mat"
  new RegExp(`\\b(?:${CALL}|line|mobile)\\s+(?:(?:abhi|please|pls|to|toh|bhi|aap|hi|kabhi|kal|aaj)\\s+){0,2}${NEG}\\s+${NOT_RINGING}(?:\\s+(?:paya|payi|paye|pa\\s+rah\\w+|saka|saki|sakta|sakti|tha|thi|the|hai|hain|hoga))*`, 'gi'),
  new RegExp(`\\b${NOT_RINGING}\\s+(?:mat|nako|naka)\\b|\\b(?:mat|nako|naka)\\s+${NOT_RINGING}`, 'gi'),
  // "phone nahi de raha", "bachchon ko phone mat dena", "phone mat dena papa ko" — and "OTP mat dena", where no call is spoken of
  new RegExp(`\\b(?:phone|fon|line|mobile|handset)\\s+(?:(?:abhi|please|pls|to|toh|bhi|aap|hi|kabhi|kal|aaj)\\s+){0,2}${NAHI}\\s+${GIVE}(?:\\s+(?:paya|payi|paye|pa\\s+rah\\w+|saka|saki|sakta|sakti|raha|rahi|rahe|tha|thi|the|hai|hain|hoga|chahiye))*`, 'gi'),
  new RegExp(`\\b${TO_SOMEONE}\\s+(?:[a-z]+\\s+){0,2}?(?:phone|fon|mobile|handset)\\s+${FILL}(?:mat|na|nako|naka)\\s+${GIVE}|\\b(?:phone|fon|mobile|handset)\\s+${FILL}(?:mat|na|nako|naka)\\s+${GIVE}\\s+(?:[a-z]+\\s+){0,2}?${TO_SOMEONE}`, 'gi'),
  new RegExp(`(?<!\\b${CALL}\\s+${FILL})\\b(?:mat|nako|naka)\\s+${GIVE}|(?<!\\b${CALL}\\s+)\\b${GIVE}\\s+(?:mat|nako|naka)\\b`, 'gi'),
  /\b(?:whats\s*app|e-?mail|mail|sms|message|msg|chat|video|tv|gaana|gana|music|radio|light|gate|darwaza)\s+(?:(?:bhi|to|toh|please)\s+)?(?:(?:mat|na)\s+(?:karo|karna|kariye|kijiye|bhejo|bhejna|bhejiye)|bandh?\s+(?:karo|kar\s*do|kijiye))\b/gi, // "WhatsApp mat karo, call kar lo"
  /(?<!\bke\s+)\bbina\s+(?:call|phone|bataye)\s+(?:kiye\s+)?(?:mat|na)\s+[a-z]+|\b(?:do\s*not|don'?t|dont|never)\s+[a-z]+\s+(?:[a-z]+\s+){0,2}?without\s+(?:a\s+call|calling|phoning)\b/gi, // "don't come without calling first" - but "meri permission ke bina call mat karo" is a refusal
  /\b(?:you|u|they|nobody|no\s*one)(?:\s+(?:people|guys))?\s+(?:never|do\s*not|don'?t|dont)\s+(?:pick(?:s)?\s*(?:up)?|answers?|attend|receive|take|return)\b[^.,?!|]{0,24}/gi, // "you people never pick up when I call"
  /\bnever\s+mind\b|\b(?:do\s*not|don'?t|dont)\s+(?:worry|mind|panic|forget|hesitate|fail|hang\s+up|cut|disconnect|hold|put\s+(?:me|the\s+phone|it)\s+(?:on|down)|keep\s+(?:me|the\s+phone)\s+(?:on|waiting))\b/gi,
  // a call that did not come, did not connect or could not be made: "call nahi aaya", "phone nahi laga", "main call nahi kar paya"
  new RegExp(`\\b${CALL}\\s+(?:(?:hi|bhi|to|toh|kabhi|kal|aaj|wapas|back|abhi\\s+tak|ab\\s+tak)\\s+){0,2}(?:${NAHI}|na)\\s+(?:${NO_CALL_CAME})(?:\\s+(?:tha|thi|the|hai|hain|hoga|to|toh|kya|kal|aaj))*`, 'gi'),
  // "do din se call nahi aaye" (they did not come) — but not the wish: "dobara call na aaye", "aage se call nahi aaye",
  // "call nahi aaye to accha hai". With "agar", "jab tak" or a plain "to" it is a condition: "call na aaye to main aa jaunga".
  new RegExp(`(?<!\\b(?:${HENCE}|kabhi)\\b[^.,?!|]{0,24})\\b${CALL}\\s+(?:(?:hi|bhi|to|toh|kal|aaj|wapas|back|abhi\\s+tak|ab\\s+tak)\\s+){0,2}${NAHI}\\s+aa(?:ye|e)\\b(?!\\s+(?:${HENCE}|kabhi|chahiye)\\b|\\s+(?:to|toh)\\s+${BETTER})(?:\\s+(?:the|hai|hain|to|toh|kya|kal|aaj))*`, 'gi'),
  new RegExp(`\\b${CALL}\\s+(?:(?:hi|bhi|to|toh|kabhi|kal|aaj|wapas|back)\\s+){0,2}na\\s+aa(?:ye|e)\\s+(?:to|toh)\\b(?!\\s+${BETTER})|\\b(?:jab\\s+tak|agar|yadi|kahin|kahi)\\b[^.,?!|]{0,30}\\b${CALL}\\s+(?:[a-z]+\\s+){0,2}?(?:na|${NAHI})\\s+aa(?:ye|e)\\b`, 'gi'),
  /(?<!\b(?:rather|prefer|wish|if)\s+(?:that\s+)?(?:you|u|they)\s+)\b(?:could\s*n[o']?t|couldnt|could\s+not|can\s*not|can'?t|cant|did\s*n[o']?t|didnt|did\s+not|was\s*n[o']?t|wasnt|was\s+not|were\s*n[o']?t|unable\s+to|not\s+able\s+to|have\s*n[o']?t|havent|have\s+not|has\s*n[o']?t|has\s+not|had\s*n[o']?t|had\s+not)\s+(?:been\s+able\s+to\s+|able\s+to\s+|even\s+|yet\s+)?(?:take|taken|pick(?:ed)?(?:\s+up)?|answer(?:ed)?|attend(?:ed)?|receiv(?:e|ed)|return(?:ed)?|get|got|gotten|hear|heard|see|seen|noticed?|call(?:ed)?|reach(?:ed)?|ring|rung|phoned?|miss(?:ed)?|make|made)\b(?:\s+(?:you|u|me|us|him|her|them|your|the|a|any|that|this|back|up))*(?:\s+(?:phone\s+)?calls?)?/gi,
  /(?<!\b(?:sure|ensure|see|that)\s+(?:that\s+)?)\b(?:no\s*one|nobody|none|no\s+body)\b(?![^.,?!|]{0,40}\b(?:should|must|shall|may|is\s+to|are\s+to)\b)[^.,?!|]{0,12}\b(?:called|rang|phoned|contacted|informed|picked|answered|told|calls?(?![^.,?!|]{0,16}\b(?:again|any\s*more|anymore|henceforth|hereafter|from\s+now)\b))\b/gi, // "nobody called" — not "nobody should call me", "make sure nobody calls me again"
  /\b(?:there\s+(?:was|were|is|has\s+been|have\s+been)|(?:i|we)\s+(?:got|had|received|get|receive|have\s+(?:got|had|received)))\s+no\s+(?:phone\s+)?calls?\b/gi,
  /\bno\s+(?:phone\s+)?calls?\s+(?:came|come|has\s+come|have\s+come|was|were|received|yet)\b/gi,
  /(?<!\b(?:want|wants|wish|like|need)\s+to\s+(?:be\s+)?)\b(?:not|never)\s+(?:getting|receiving|received|got|gotten)\s+(?:any\s+|your\s+|the\s+|a\s+)?(?:phone\s+)?calls?\b/gi,
  /(?<!\b(?:sure|ensure|that|should|must|shall)\s+(?:that\s+)?(?:i|we)\s+)\b(?:do\s*not|don'?t|dont)\s+(?:even\s+)?(?:get|receive|see)\s+(?:any\s+|your\s+|the\s+)?(?:phone\s+)?calls?\b(?!\s+(?:again|any\s*more|anymore|henceforth|hereafter|from\s+(?:you|your|now|today)))/gi, // "I don't get your calls" — not "make sure I don't get any calls again"
  /\b(?:(?:do\s*not|don'?t|dont|never)\s+(?:want|wish|like)\s+to\s+)?miss(?:ed|ing)?\s+(?:(?:your|the|a|any|that|this|his|her|their|ur)\s+)?(?:phone\s+)?calls?\b/gi,
  /\b(?:no\s+need|not\s+necessary|not\s+required|need\s+not|needn'?t|(?:do\s*not|don'?t|dont|does\s*n[o']?t|did\s*n[o']?t)\s+(?:need|have))\s+(?:for\s+you\s+)?to\s+(?:call|ring|phone|contact)\b|\bneed\s+not\s+(?:call|ring|phone)\b/gi, // "no need to call again, I will pay tomorrow"
  // a phone that was off, a line that was bad
  /\b(?:phone|mobile|fon|handset|sim|net|network)\s+(?:hi\s+|bhi\s+|to\s+)?(?:band|bandh|switch\s*off|switched\s+off|off|silent|dead|kharab)\s*(?:pe\s+|par\s+|mein\s+|mode\s+)?(?:tha|thi|the|hai|hain|ho\s+ga\w+|ho\s+jaa?ta|pada|padi|rehta|rahta|kar\s+di(?:ya|ye)?(?:\s+(?:tha|thi|hai))?|kar\s+rakha|karke|mila)\b/gi,
  /\b(?:network|signal|range|tower|awaaz|awaz|aawaz|sunai|balance|recharge|charge|charging|battery)\s+(?:hi\s+|bhi\s+|bilkul\s+|theek\s+se\s+|sahi\s+se\s+)?(?:nahi|nahin|nhi|na)\b(?:\s+(?:tha|thi|hai|hain|aa\s+rah\w+|aayi|aaya|de\s+rah\w+|mil\s+rah\w+|mila))?/gi,
  // the same in Devanagari
  new RegExp(`${CALL_HI}\\s+(?:(?:ही|भी|तो|कभी|कल|आज)\\s+){0,2}(?<!${HI})(?:मत|न|ना|${NAHI_HI})\\s+${NOT_RINGING_HI}(?:\\s+(?:पाया|पाई|पाए|सका|सकी|था|थी|थे|है|हैं))*`, 'g'),
  new RegExp(`(?:काट|रख|उठा|भूल|छोड़)${HI}*\\s+${MAT_HI}|${MAT_HI}\\s+(?:काट|रख|उठा|भूल|छोड़)${HI}*`, 'g'), // "फोन काटना मत", "कॉल करना मत भूलना"
  new RegExp(`(?<!${HI})${HI}{2,}\\s+को\\s+(?:${HI}+\\s+){0,2}?(?:फोन|फ़ोन|मोबाइल)\\s+${FILL_HI}(?:मत|न|ना)\\s+${GIVE_HI}|(?:फोन|फ़ोन|मोबाइल)\\s+${FILL_HI}(?:मत|न|ना)\\s+${GIVE_HI}\\s+(?:${HI}+\\s+){0,2}?(?!(?:मुझे|मुझ|हमें|हम)\\s)${HI}{2,}\\s+को${HI_END}`, 'g'), // "बच्चों को फोन मत देना"
  new RegExp(`(?<!${CALL_HI}\\s+${FILL_HI})${MAT_HI}\\s+${GIVE_HI}`, 'g'), // "ओटीपी मत देना"
  new RegExp(`${CALL_HI}\\s+(?:(?:ही|भी|तो|कभी|कल|आज|वापस)\\s+){0,2}(?<!${HI})(?:${NAHI_HI}|न|ना)\\s+(?:आया|आई|आयी|आता|आती|आते|आ\\s+(?:रहा|रही|रहे|पाया|सका)|लगा|लगी|लगे|लगता|लगती|लग\\s+(?:रहा|रही|पाया|सका)|मिला|मिली|मिलता|हुआ|हुई|हो\\s+(?:रहा|रही|पाया|पाई|सका|सकता)|कर\\s+(?:पा${HI}*|सक${HI}*|रह${HI}*)|किया(?!\\s+(?:कर|जा))|की(?!\\s+जा)|करता|करती|करते|करूंगा|करूँगा|करूंगी|करूँगी|सुना|सुनी|सुनाई|देखा|देखी)${HI_END}(?:\\s+(?:था|थी|थे|है|हैं|तो|क्या|कल|आज)${HI_END})*`, 'g'),
  new RegExp(`(?<!(?:${HENCE_HI}|कभी)[^.,?!|\\u0964]{0,24})${CALL_HI}\\s+(?:(?:ही|भी|तो|कल|आज|वापस)\\s+){0,2}${NAHI_HI}\\s+(?:आए|आये)${HI_END}(?!\\s+(?:${HENCE_HI}|कभी|चाहिए|तो\\s+${BETTER_HI}))(?:\\s+(?:थे|हैं|है|तो|क्या)${HI_END})*`, 'g'), // "दो दिन से कॉल नहीं आए" — not "दोबारा कॉल नहीं आए"
  new RegExp(`${CALL_HI}\\s+(?:(?:ही|भी|तो|कभी|कल|आज|वापस)\\s+){0,2}(?:न|ना)\\s+(?:आए|आये)\\s+तो${HI_END}(?!\\s+${BETTER_HI})|(?:जब\\s+तक|अगर|यदि|कहीं)[^.,?!|\\u0964]{0,30}${CALL_HI}\\s+(?:${HI}+\\s+){0,2}?(?:न|ना|${NAHI_HI})\\s+(?:आए|आये)${HI_END}`, 'g'),
  /(?:फोन|फ़ोन|मोबाइल|सिम|नेटवर्क)\s+(?:बंद|बन्द|स्विच\s*ऑफ|ऑफ|साइलेंट|खराब)\s+(?:था|थी|थे|है|हैं|हो\s+गया|हो\s+गई|पड़ा|रहता|कर\s+दिया(?:\s+(?:था|है))?|कर\s+रखा)/g,
  /(?:नेटवर्क|सिग्नल|आवाज|आवाज़|बैलेंस|चार्ज|बैटरी)\s+(?:ही\s+|भी\s+)?(?:नहीं|नही|न|ना)(?:\s+(?:था|थी|है|हैं|आ\s+रह[ाी]|आई|आया))?/g,
];
// "When will you stop calling?", "I thought you would stop calling after I paid": not an order, but someone should look.
const STOP_WONDER = /\b(?:when|by\s+when|how\s+long)\b[^.?!|]{0,20}\b(?:will|would|do|are|until|before)\b[^.?!|]{0,20}\bstop\s+(?:calling|phoning|ringing)\b[^.?!|]{0,12}|\b(?:thought|hoped|hope|expected|assumed|was\s+told)\b[^.?!|]{0,30}\bstop\s+(?:calling|phoning|ringing)\b[^.?!|]{0,20}/gi;

// "Take my number off": an opt-out — unless an old or wrong number is to make way for another one ("purana number
// hata do, naya likh lo"). That is a record to be corrected, which a person does; the calls are not what is refused.
const NUMBER_OFF = [
  /\b(?:remove|delete)\s+(?:me|(?:my|our)\s+number|this\s+number)\b(?!\s+plate\b)(?!\s+from\s+(?:the\s+|your\s+|that\s+)?wait(?:ing)?\s*list)/gi,
  /\b(?:erase|forget|wipe|scrap)\s+(?:my|our|this)\s+(?:phone\s+|mobile\s+)?number\b|\bmy\s+(?:phone\s+|mobile\s+)?number\s+(?:to\s+be\s+|be\s+)?(?:erased|removed|deleted|wiped|taken\s+off)\b/gi, // "I want my number erased"
  /\btake\s+(?:me|(?:my|our)\s+number|this\s+number)\s+off\b(?!\s+(?:the\s+|your\s+)?(?:speaker|hold|mute|wait(?:ing)?\s*list))/gi,
  /\b(?:remove|delete|replace|change|update)\s+(?:my|the|that)\s+(?:old|wrong|previous|earlier)\s+(?:phone\s+|mobile\s+)?number\b/gi,
  // "number hata do", "number list se nikal do", "number kaat do" — not "number delete ho gaya" (it got deleted),
  // and not "number mat hatana" (keep it)
  new RegExp(`\\b(?:number|nambar)\\b${GAP}{0,24}?(?<!\\b(?:mat|na|nahi|nahin|nako|naka)\\s+)\\b(?:hata|hatwa|nika+lwa|nika+l(?:o|\\s*do|\\s*dijiye|\\s*dena|\\s*dein|\\s*de\\b)|(?:kaa?t|cut\\s+kar)\\s*(?:do|dijiye|dena|dein|de\\b)|(?:mita|uda)\\s*(?:do|dijiye|dena|dein|de\\b|kar\\b)|bhool\\s+ja(?:o|iye|na)|erase|delete(?!\\s+(?:ho\\s+ga|ho\\s+chuk|kar\\s+di\\w*\\s+th|kar\\s+chuk|hua|hui))|remove)\\w*\\b(?!\\s+(?:mat|nako|naka)\\b)`, 'gi'),
  /(?<!\bwaiting\s)\blist\s+se\s+(?:(?:mera\s+|apna\s+|hamara\s+)?(?:naam|number|nambar)\s+)?(?:hata|nikal|nikaal|kaa?t\s*(?:do|dijiye|dena|dein|de\b))\w*/gi,
  new RegExp(`(?:नंबर|नम्बर)${GAP}{0,24}?(?<!(?:मत|न|ना|नहीं)\\s+)(?:हटा|हटवा|मिटा|भूल\\s+जा|निकाल|निकलवा|काट\\s*(?:दो|दीजिए|देना)|डिलीट(?!\\s+(?:हो\\s+गया|कर\\s+दिया\\s+था)))${HI}*`, 'g'),
  new RegExp(`(?<!वेटिंग\\s)(?:लिस्ट|सूची)\\s+से\\s+(?:हटा|निकाल|काट)${HI}*`, 'g'),
];
const NEW_NUMBER = /\b(?:purana|purane|puraana|galat|ghalat|old|wrong|previous|earlier)\s+(?:wala\s+)?(?:phone\s+|mobile\s+)?(?:number|nambar|one|policy)\b|\b(?:naya|nayi|naye|new|sahi|correct|doosra|dusra)\s+(?:wala\s+)?(?:number|nambar|one)\b|\b(?:mera|apna|yeh|ye|naya|sahi)\s+(?:wala\s+)?(?:daal|dal\s*d|likh|jod|add|note|save|chadha)\w*|\b(?:add|note|save|write\s+down|take\s+down|put\s+in)\s+(?:this|the\s+new|my\s+new|the\s+correct|the\s+right)\s+(?:one|number)\b|(?:पुराना|पुराने|गलत|ग़लत|नया|सही)\s+(?:वाला\s+)?(?:नंबर|नम्बर)/i;

// Said once, these always mean "do not call me again".
const HARD = [
  /\b(?:do\s*not|don'?t|dont|never)\s+(?:(?:you|u)\s+(?:dare\s+(?:to\s+)?|ever\s+)|ever\s+)?(?:call|phone|ring|contact|(?:disturb|bother|trouble)\s+(?:me|us))\b[^.?!|\u0964]{0,24}\b(?:again|any\s*more|anymore|ever|hereafter|henceforth)\b/i,
  /\bnever\s+(?:call|phone|ring|contact)\s+(?:me|us|my|this|here|again)\b/i,
  /\b(?:do\s*not|don'?t|dont|never)\s+ever\s+(?:call|phone|ring|contact|(?:disturb|bother|trouble)\s+(?:me|us))\b/i,
  /\b(?:stop|quit|cease)\s+(?!(?:calling|phoning|ringing|contacting)\s+(?:my|his|her|our)\s+(?:father|mother|dad|mom|mum|wife|husband|son|daughter|brother|sister|parents|boss|office|home|staff|driver)\b)(?:calling|phoning|ringing|contacting|harassing|(?:disturbing|bothering|troubling)\s+(?:me|us)\b|(?:giving|making)\s+(?:(?:me|us)\s+)?(?:(?:any|these|such|more)\s+)*calls?\b)/i,
  /\bcalls\b[^.?!|]{0,24}\bstop\s+(?:them|these|those)\b/i, // "I never gave consent for these calls, stop them"
  // "Aap call karna band kyun nahi karte?": asked as a question, meant as a demand
  /(?<!\b(?:main|mai|mein|hum|ham)\b[^.?!|]{0,24})\b(?:call|phone|fone)\s+kar(?:na|ne)\s+band\s+(?:kyun|kyu|kyon|kyo)\s+(?:nahi|nahin|nai)\s+kar(?:te|ti|\s+dete|\s+rahe)\b(?!\s+(?:hoon|hun|hu)\b)/i,
  // "nobody should call me again", "please make sure nobody calls me", "make sure I don't get any calls again"
  /\b(?:nobody|no\s*one|no\s+body|none\s+of\s+you(?:r\s+\w+)?|no\s+(?:agent|executive|person|employee|staff|caller)|not\s+a\s+single\s+(?:person|one|agent))\b[^.,?!|]{0,40}\b(?:should|must|shall|may|is\s+to|are\s+to)\s+(?:ever\s+)?(?:call|phone|ring|contact|disturb)\b(?!\s+(?:him|her|them|you|the)\b)/i,
  /\b(?:make\s+sure|ensure|see\s+(?:to\s+it\s+)?that)\b[^.?!|]{0,20}\b(?:nobody|no\s*one)\s+(?:ever\s+)?(?:calls?|phones?|rings?|contacts?|disturbs?)\b/i,
  /\b(?:make\s+sure|ensure|see\s+(?:to\s+it\s+)?that)\s+(?:that\s+)?(?:i|we)\s+(?:do\s*not|don'?t|dont|never)\s+(?:get|receive|have)\s+(?:(?:any|more|these|such|your)\s+)*(?:phone\s+)?calls?\b/i,
  /\bcall\s+(?:me|us|here|this\s+number)\s+(?:again|once\s+more|one\s+more\s+time)\s+and\s+(?:i|we)(?:'ll|\s+will|\s+shall|\s+am\s+going\s+to|\s+are\s+going\s+to)\b/i, // "call me again and I'll report you"
  /\b(?:blacklist|block)\s+(?:me|my\s+number|this\s+number)\b|\b(?:mera|mere|is|iss|ye|yeh)\s+(?:number|nambar)\b[^.?!|]{0,16}\b(?:blacklist|block)\s+(?:(?:list\s+)?(?:mein|me|pe|par)\s+)?(?:kar\s*do|kar\s+dijiye|kar\s+dena|karo|kijiye|daal\w*|dal\s*do)\b/i,
  /\b(?:stop|quit|cease|end)\s+(?:all\s+|these\s+|the\s+|this\s+|your\s+|such\s+)?(?:phone\s+)?calls?\b(?!\s+(?:recording|record|forwarding|waiting))/i, // "stop the call recording" is about the recording
  /\bno\s+(?:more|further)\s+(?:contact(?!\s+(?:lens\w*|numbers?|details?))|communications?)\b/i, // "no further communication by phone, please"
  /\bno\s+(?:more|further)\s+calls?\b(?!\s+(?:needed|required|necessary|today|tonight|for\s+(?:today|now)|right\s+now|this\s+week))/i,
  /\bno\s+calls?\s+(?:please|pls|plz|at\s+all|any\s*more|anymore|henceforth|hereafter|from\s+(?:now|today|you|your))\b/i,
  /\b(?:refrain|desist)\s+from\s+(?:calling|phoning|ringing|contacting)\b/i,
  /\b(?:not\s+to|please\s+not|kindly\s+not)\s+(?:call|phone|ring|contact)\s+(?:me|us|here|(?:on\s+)?(?:this|my)\s+number)\b/i, // "you are not to call me again", "would you please not call me"
  /\blose\s+(?:my|this)\s+number\b|\b(?:do\s*not|don'?t|dont|never)\s+(?:want|wish|care)\s+to\s+(?:ever\s+)?hear\s+from\s+(?:you|u|your|this)\b|\bno\s+(?:right|business|authority)\s+(?:to\s+(?:call|phone|ring|contact|disturb)|calling|phoning)\b/i,
  new RegExp(`\\b(?:haq|hak|adhikaa?r|right)\\s+${NAHI}\\b[^.?!|]{0,24}\\b${CALL}\\b|\\b${CALL}\\s+kar(?:ne|na)\\b[^.?!|]{0,24}\\b(?:haq|hak|adhikaa?r|right)\\s+${NAHI}\\b`, 'i'), // "aapko koi haq nahi hai mujhe phone karne ka"
  new RegExp(`${CALL_HI}\\s+कर(?:ने|ना)[^.?!|\\u0964]{0,24}(?:हक|हक़|अधिकार)\\s+${NAHI_HI}|(?:हक|हक़|अधिकार)\\s+${NAHI_HI}[^.?!|\\u0964]{0,24}${CALL_HI}`),
  // "remove my name" — from the calling list, not "from the old address" or "from the order"
  /\b(?:remove|delete)\s+my\s+(?:name|details)\b(?!\s+(?:from|on|in|of)\s+(?:the\s+|my\s+|this\s+|that\s+)?(?:old|new|previous|last|address|order|bill|invoice|account|booking|appointment|policy|form|application|profile|wait(?:ing)?\s*list))/i,
  /(?<!\b(?:how|kaise)\b[^.?!|]{0,25})\bunsubscribe\b(?![^.?!|]*\b(?:kaise|how|link|option|button|sms|e-?mails?|mails?|whatsapp|newsletters?|messages?)\b)/i, // not "unsubscribe kaise karte hain sms se?"
  // "I told you not to call", "I already told your colleague not to call me", "I said not to call", "I asked you to stop calling"
  /\b(?:told|tell|telling|asked|requested|warned|informed|said|saying)\b[^.?!|]{0,40}?\b(?:not\s+to|to\s+not|never\s+to|to\s+stop)\s+(?:call|calling|phone|phoning|ring|ringing|contact|contacting|disturb|disturbing)\b(?!\s+(?:him|her|them|it|(?:my|the|his|her|our|their)\s+(?!number|phone|mobile)))/i,
  /\bif\s+(?:you|u)\s+(?:people\s+)?(?:call|phone|ring|contact|disturb)\b[^.?!|]{0,20}\b(?:again|once\s+more|one\s+more\s+time)\b/i, // "if you call again I will complain"
  new RegExp(`\\b${AGAIN}\\b${GAP}{0,30}\\b${CALL}\\b${GAP}{0,12}?\\b${FORBID}`, 'i'),
  new RegExp(`\\b${CALL}\\b${GAP}{0,12}?\\b(?:mat|nako|naka)\\b(?!\\s+${NOT_RINGING})(?:\\s+[a-z]+){0,2}?\\s+(?:dobara|dubara|dobaara|phir\\s+se|fir\\s+se|kabhi|aage\\s+se|aaj\\s+ke\\s+baad|ab\\s+se|aaj\\s+se|kal\\s+se)\\b`, 'i'),
  new RegExp(`\\b${CALL}\\b${GAP}{0,12}?\\b${NEG}\\s+(?:(?:${DO}|${GIVE}|aa(?:ye|yein|yen|e)\\b)\\s+)?(?:(?:mujhe|humein|hume|aap|aap\\s+log)\\s+)?(?:dobara|dubara|dobaara|phir\\s+se|fir\\s+se|kabhi|aage\\s+se|aaj\\s+ke\\s+baad|ab\\s+se|aaj\\s+se|kal\\s+se)\\b`, 'i'),
  new RegExp(`\\bmat\\s+(?:kiya\\s+)?(?:kar\\w*|kij\\w+)\\s+${CALL}\\b${GAP}{0,12}\\b(?:dobara|dubara|kabhi)\\b`, 'i'),
  // "dubara phone kiya to police complaint karunga"
  new RegExp(`\\b(?:dobara|dubara|dobaara|phir\\s+se|fir\\s+se|agli\\s+baar|ek\\s+baar\\s+aur)\\b${GAP}{0,12}\\b${CALL}\\s+(?:kiya|kiye|aaya|aayi|lagaya|karoge|karenge)\\b${GAP}{0,6}\\b(?:to|toh)\\b${GAP}{0,30}\\b(?:police|complaint|shikayat|case|report|court|fir|dekh\\s+l\\w+|(?:accha|achha|theek|thik)\\s+nahi\\s+hoga|bura\\s+hoga)\\b`, 'i'),
  new RegExp(`\\b(?:police|complaint|shikayat|case|report|court|fir)\\b${GAP}{0,30}\\b(?:agar|yadi|jo)\\s+(?:(?:aapne|tumne|dobara|dubara|dobaara|phir\\s+se|fir\\s+se|agli\\s+baar|ek\\s+baar\\s+aur)\\s+){0,2}${CALL}\\s+(?:kiya|kiye|aaya|aayi|lagaya)\\b`, 'i'), // "police mein complaint kar dunga agar dobara call kiya"
  new RegExp(`\\b${CALL}\\b${GAP}{0,20}\\bmana\\s+(?:kiya|kar\\s*diya|kara)\\b${GAP}{0,12}\\b(?:maine|mene|meine|humne|hamne)\\b`, 'i'), // "call karne se mana kiya tha maine"
  // "maine mana kiya tha call karne se", "humne call ke liye mana kar diya tha"
  new RegExp(`\\b(?:maine|mene|meine|humne|hamne|(?:hum|main|mai)\\s+ne)\\b${GAP}{0,30}\\b(?:${CALL}\\b${GAP}{0,20}\\bmana\\s+(?:kiya|kar\\s*diya|kara)\\b|mana\\s+(?:kiya|kar\\s*diya|kara)\\b${GAP}{0,20}\\b${CALL}\\b)`, 'i'),
  /\b(?:pareshan|tang|irritate)\s+(?:mat|na)\s+(?:karo|kar|karna|kijiye|kijiyega|kariye|kariyo|karein|kare)\b/i,
  // "call karna band karo", "phone karna bandh kijiye" — but not "phone band kar diya tha" (my phone was switched off)
  new RegExp(`\\b(?:call|calls|calling|phone|fon)\\s+(?:(?:karna|aana|lagana)\\s+)?bandh?\\s+(?:${STOP_IT}\\b|kar${END})`, 'i'),
  new RegExp(`\\b${CALL}\\s+(?:karna|lagana)\\s+(?:chh?od|rok)\\s*(?:do|dijiye|dena|dein|de\\b)`, 'i'), // "phone karna chhod do", "call karna rok do"
  new RegExp(`\\b(?:${AGAIN})\\s+(?:(?:ye|yeh|sab|saare|sare|aapke|aapki)\\s+)?(?:calls?|calling)\\s+bandh?${END}`, 'i'), // "abhi se call band"
  /\b(?:peecha|picha|pichha)\s+chh?o+d/i,
  // Devanagari
  new RegExp(`${AGAIN_HI}${GAP}{0,30}${CALL_HI}${GAP}{0,12}?${FORBID_HI}`),
  new RegExp(`${CALL_HI}${GAP}{0,12}?${MAT_HI}(?!\\s+${NOT_RINGING_HI})(?:\\s+${HI}+){0,2}?\\s+(?:दोबारा|दुबारा|फिर से|कभी)`),
  new RegExp(`${CALL_HI}${GAP}{0,12}?(?<!${HI})(?:मत|ना|${NAHI_HI})\\s+(?:${DO_HI}\\s+)?(?:दोबारा|दुबारा|फिर से|कभी)`),
  new RegExp(`(?:मैंने|मैने|हमने)${GAP}{0,30}(?:${CALL_HI}${GAP}{0,20}मना\\s+(?:किया|कर\\s*दिया)|मना\\s+(?:किया|कर\\s*दिया)${GAP}{0,20}${CALL_HI})`),
  /(?:परेशान|तंग)\s+(?:मत|न|ना)\s+(?:कर|कीजि)/,
  new RegExp(`${CALL_HI}\\s+(?:(?:करना|आना|लगाना)\\s+)?(?:बंद|बन्द)\\s+(?:करो|कर\\s*दो|कर\\s+दीजिए|कर\\s+दीजिये|कर\\s+देना|कीजिए|कीजिये|करिए|करिये|करें|करना)`), // not "फोन बंद कर दिया था"
  /(?:बंद|बन्द)\s+(?:करो|कर\s*दो|कीजिए|कीजिये|करिए)\s+(?:(?:ये|यह)\s+)?(?:सब|कॉल|फोन|फ़ोन)/,
  /(?:ये|यह)\s+(?:सब|कॉल|फोन|फ़ोन)\s+(?:बंद|बन्द)\s+(?:करो|कर\s*दो|कीजिए|कीजिये|करिए)/,
  new RegExp(`${CALL_HI}\\s+(?:करना|लगाना)\\s+(?:छोड़|रोक)\\s*(?:दो|दीजिए|दीजिये|देना)`),
  /अनसब्सक्राइब|पीछा\s+छोड़|स्टॉप\s+कॉलिंग/,
  /(?:दोबारा|दुबारा|फिर\s+से|फिर\s+कभी|आगे\s+से|कभी|कृपया|मुझे|मुझसे|हमसे)\s+(?:[\u0900-\u097F]+\s+){0,2}?(?:संपर्क|सम्पर्क)\s+(?:मत|न|ना|नहीं)\s+(?:करें|करे|करो|करना|कीजिए|कीजिये|करिए)(?![\u0900-\u097F])/, // "मुझसे दोबारा संपर्क न करें"
];

// Consent taken back is a request to stop, whatever it is called ("I withdraw my consent", "sehmati wapas leta hoon").
// Asked about, denied, or tied to one thing ("... consent for recording"), a person listens.
const CONSENT = '(?:consent|permission|sehmati|sahmati|anumati|ijaa?zat)';
const CONSENT_BACK = new RegExp(`\\b(?:withdraw\\w*|withdrew|revok\\w*|cancel\\w*|tak(?:e|ing)\\s+back)\\s+(?:(?:my|our|the|all|any|this)\\s+)*${CONSENT}\\b`
  + `|\\b${CONSENT}\\s+(?:ko\\s+|ab\\s+)?(?:withdraw|withdrawn|revoked?|cancel\\w*|(?:wapas|vapas|vapis|wapis)|khatam|(?:is|stands)\\s+(?:withdrawn|revoked|cancelled))\\b`
  + `|(?:सहमति|अनुमति|इजाजत|इजाज़त|कंसेंट)\\s+(?:को\\s+|अब\\s+)?(?:वापस|रद्द|कैंसिल|खत्म)`, 'i');
const CONSENT_ELSE = new RegExp(`\\?|\\b(?:how|can|could|may|if|agar|kaise|kya|not|never|did\\s*n[o']?t|don'?t|nahi|nahin|mat)\\b|${NAHI_HI}|\\b${CONSENT}\\s+(?:for|to)\\s+(?!(?:any|all|these|your|the|further|more)?\\s*(?:calls?|calling|be\\s+(?:called|contacted)|contact)\\b)|\\b(?:record|video|photo|data|sms|e-?mail|whatsapp|marketing|newsletter)`, 'i');

// "Band karo yeh sab", "band karo ye bakwas" — but not "band karo ye order". It ends the calls unless the same
// breath asks the caller to get on with it ("band karo ye bakwas, amount batao"): then a person listens.
const STOP_THIS = [
  new RegExp(`\\bbandh?\\s+(?:karo|kar\\s*do|kijiye|kariye|karein)\\s+(?:(?:(?:ye|yeh|yah)\\s+)?(?:sab|calls?|calling|phone|fon|natak|bakwas|tamasha)\\b|(?:ye|yeh|yah)${END})`, 'i'),
  /\b(?:ye|yeh|yah)\s+(?:sab|calls?|phone)\s+bandh?\s+(?:karo|kar\s*do|kijiye|kariye|karein)\b/i,
];
const CARRY_ON = /\b(?:just|simply|seedha|sidha|bas)\s+(?:tell|give|send|batao|bataiye|bata\s+do|bolo|boliye)\b|\b(?:tell|give|send|show)\s+me\b|\b(?:amount|kitna|kitne|kitni|paisa|paise|rate|price|discount|offer|details?|date|time|timing|address|balance|emi|report|bill|link)\s+(?:[a-z]+\s+){0,2}?(?:batao|bataiye|bata\s+do|bata\s+dijiye|bolo|boliye|do|de\s+do|dijiye|bhejo|bhej\s+do)\b|\b(?:batao|bataiye|boliye)\s+(?:kitna|kya|kab|kahan)\b/i;
// "Marketing calls band karo, baaki theek hai", "offer ke liye call mat karna, sirf appointment ke liye karna",
// "don't call about the insurance, the EMI reminder is fine": calls of one kind are refused and the rest are
// welcome. Blocking the number would stop the welcome ones too, so a person decides. Without the second half
// ("marketing calls band karo") it stays a plain request to stop.
const REST_IS_FINE = /\b(?:baaki|baki|reminders?|appointments?|service|emi|normal|zaroori|important|others?|rest|everything\s+else)\b[^.?!|]{0,30}\b(?:theek\s+hai|thik\s+hai|chalega|chalenge|chal\s+jaa?yega|kar\s+sakte\s+(?:ho|hain|hai)|(?:is|are)\s+(?:fine|ok|okay|alright|welcome)|allowed)\b|\bonly\s+(?:for|about|when|if)\b|\b(?:sirf|keval|bas)\b[^.?!|]{0,30}\bke\s+liye\b/i;
const ONE_KIND = [
  new RegExp(`\\b(?:[a-z]+\\s+ke\\s+(?:liye|baa?re\\s+(?:mein|me))|is(?:ke)?\\s+(?:liye|baa?re\\s+(?:mein|me)))\\s+(?:(?:mujhe|humein|hume|kabhi|please|bhi|to|toh)\\s+)*(?:${CALL}\\s+${NEG}(?:\\s+${DO})?|mat\\s+${CALL}(?:\\s+${DO})?)`, 'gi'),
  new RegExp(`\\b(?:promotional|promotion|marketing|sales|offers?|advertising|advertisement|loan|insurance|policy|credit\\s+card)\\s+(?:(?:wale|wali|ke|ka|ki)\\s+)?(?:calls?|phone)\\s+(?:bandh?\\s+${STOP_IT}\\b|${NEG}(?:\\s+${DO})?)`, 'gi'),
  /\b(?:do\s*not|don'?t|dont|stop|never)\s+(?:call(?:ing)?|phone|phoning|ring(?:ing)?|contact(?:ing)?)\s+(?:(?:me|us)\s+)?(?:for|about|regarding|with)\s+[^.,?!|]{2,40}/gi,
  /\b(?:no\s+(?:more\s+)?|(?:stop|quit)\s+(?:the\s+|these\s+|all\s+)?|(?:do\s*not|don'?t|dont)\s+(?:make|give)\s+(?:me\s+)?(?:any\s+)?)(?:promotional|marketing|sales|offer)\s+calls?\b/gi,
];

// "DND" asked for or claimed ("mujhe DND me daal do", "yeh number DND pe hai") — but not the phone's own
// do-not-disturb setting ("phone DND pe tha isliye miss ho gaya"), and not "do not disturb the patient".
const DND_WORD = /\b(?:dnd|d\.n\.d\.?)\b|\bdo\s+not\s+disturb\b(?!\s+(?:me|us|the|my|him|her|them|his|our|your|that|this|anyone|anybody|sir|madam|papa|mummy|dad|mom)\b)|डीएनडी|डी\s*एन\s*डी|डू नॉट डिस्टर्ब/i;
const DND_PHONE = /\b(?:mode|silent|phone|mobile|fon|handset|setting)\b|\b(?:tha|thi|laga\s+hua|was\s+on|had\s+it|missed|miss\s+ho)\b|मोड|साइलेंट|\sथा|\sथी/i;

// "Leave me alone" ends the calls — unless it is only for now: "leave me alone for five minutes and call back".
const ALONE = /\bleave\s+(?:me|us)\s+alone\b/i;
const ALONE_A_WHILE = /\bleave\s+(?:me|us)\s+alone\s+(?:for\s+(?:a|an|one|two|three|five|ten|some|few|\d+|now)\b|(?:right\s+)?now\b|abhi\b|today\b|aaj\b|till\b|until\b)|\bcall\s+(?:me\s+)?back\b/i;

// "Do not call on THIS number" — an opt-out for this number even when another number is offered instead.
const THIS_NUMBER = [
  new RegExp(`\\b(?:is|iss|this|yeh|ye)\\s+(?:number|nambar|phone|mobile)\\s+(?:pe|par|pr|ko|mein|me|on)\\b${GAP}{0,16}?\\b(?:${CALL}\\s+)?${FORBID}`, 'i'),
  /\b(?:do\s*not|don'?t|dont|never|stop)\s+(?:call(?:ing)?|phone|ring|contact)\b[^.,?!|]{0,12}\b(?:this|my\s+this)\s+(?:number|phone|mobile)\b/i,
  /\b(?:do\s*not|don'?t|dont|never)\s+(?:make|place)\s+(?:(?:any|more|further)\s+)*calls?\s+(?:to|on)\s+(?:this|my)\s+(?:number|phone|mobile)\b/i,
  new RegExp(`इस\\s+(?:नंबर|नम्बर)\\s+(?:पर|पे|को)${GAP}{0,16}?(?:${CALL_HI}\\s+)?${FORBID_HI}`),
];
const OTHER_NUMBER = /\b(?:doosr[ae]|dusr[ae]|other|another|different|alternate|new|nay[ae]|office|ghar|home|landline|personal)\b|दूसर[ेा]|ऑफिस|घर\b|नए\s|नया\s/i;

// "Not interested" — a goodbye, unless the same breath says "right now" or asks for a call later. The word is
// also the price of a loan: "interest nahi lagega na?" and "extra interest nahi dunga" are a borrower talking
// about money, so "interest nahi" counts only when no such verb follows and nothing loan-like comes before it.
// "Pehle interested nahi tha, ab hoon" is about the past.
const LOAN_VERB = '(?!\\s+(?:lag|de\\b|du\\b|dun\\b|doon|dunga|dungi|denge|dena|deta|dete|deti|diya|doge|bhar|chuk|pay\\b|paid\\b|jama|kam\\b|zyada|jyada|hoga|hogi|hota|chahiye|milega|milta|charge|badh|ghat|maaf|waive|to\\b|toh\\b|kat|kaat|jud|jod|add|count|calculate|liya|lena|loge|lenge|lega|aayega|banega|banta|pad|tha\\b|thi\\b|the\\b))';
const COOL = [
  /\bnot\s+(?:at\s+all\s+|really\s+|even\s+)?interested\b(?!\s+in\s+(?!this\b|that\b|it\b|any|your\b|these\b|all\b))/i, // "not interested in the gold loan, tell me about ..." is a choice
  /\bi\s+have\s+(?:zero|no|absolutely\s+no)\s+interest\b(?!\s+(?:rate|free|loan|emi|charges?|on|in\s+(?!this\b|that\b|it\b|any|your\b|these\b|all\b)))/i,
  new RegExp(`(?<!\\b(?:mein|me|mei)\\s)\\binterested\\s+(?:hi\\s+|bilkul\\s+)?${NEG}\\b(?!\\s+(?:to|toh|tha|thi|the)\\b)`, 'i'),
  new RegExp(`(?<!\\b(?:mein|me|mei|ka|ke|ki|pe|par|pr|aur|extra|zyada|jyada|kitna|loan|emi|rate|penalty|byaj|bina)\\s(?:koi\\s)?)\\binterest\\s+(?:hi\\s+|bilkul\\s+)?${NEG}\\b${LOAN_VERB}`, 'i'),
  new RegExp(`\\b(?:is|iss|isme|ismein|kisi(?:\\s+bhi)?)\\s*(?:mein|me|mei)?\\s+(?:koi\\s+)?interest(?:ed)?\\s+(?:hi\\s+)?${NEG}\\b${LOAN_VERB}`, 'i'),
  new RegExp(`(?:रुचि|दिलचस्पी|इंटरेस्ट|इंटरेस्टेड|इंट्रेस्ट|इंट्रेस्टेड)\\s+(?:ही\\s+)?${NAHI_HI}${HI_END}(?!\\s+(?:लग|दे\\s|देना|दूंगा|दूँगा|देंगे|दिया|भर|चुका|कम|ज्यादा|होगा|चाहिए|मिलेगा|तो|था|थी|थे))`),
  /नॉट\s+इंटरेस्टेड/,
];
const isQuestion = (s) => /\?\s*$/.test(s) || /^\s*(?:kya|क्या)\s/i.test(s) || /\s(?:kya|क्या)\s*$/i.test(s);
// "I'm not interested, okay?", "interested nahi hoon, kitni baar bolun?": the "not interested" is said, and what
// is asked is something else. So each clause is judged on its own, and an "okay?" at its end does not make it a question.
const TAG_ASKED = /[\s,]*(?:\b(?:okay|ok|right|alright|understood|understand|got\s+it|clear|theek\s+hai|thik\s+hai|samjhe|samjha|samjhi|samajh\s+(?:gaye|gaya|aaya)|suna|sun\s+liya|na|yaar|bhai|sir|madam|ji)|ठीक\s+है|समझे|समझा)\s*\?+\s*$/i;
const coolSaid = (s) => s.split(',').some((c) => COOL.some((re) => re.test(c)) && !isQuestion(c.replace(TAG_ASKED, '')));
const STILL_KEEN = /\b(?:am|i'm|is|are|very\s+much|bahut|kaafi|kafi|haan|yes)\s+interested\b|\binterested\s+(?:hoon|hu|hun|hai|hain|to\s+hoon)\b|\binterest\s+(?:hai|hoga)\b/i;

// "Don't call" on its own is an opt-out — unless the same breath says "now", "I am in a meeting" or asks for a
// call later, or it is about someone else's phone, or only about certain hours or days. "Disturb", "bother" and
// "trouble" count with the person as their object: "don't disturb me", not "don't bother, I will collect it".
const SOFT = [
  /\b(?:do\s*not|don'?t|dont)\s+(?:(?:you|u|ever|even|please|just)\s+){0,2}(?:call|phone|ring|contact)\b(?!\s+back\b)/i,
  /\b(?:do\s*not|don'?t|dont)\s+(?:disturb|bother|trouble)\s+(?:me|us)\b/i,
  /\b(?:do\s*not|don'?t|dont)\s+(?:want|need|like|wish)\s+(?:(?:these|those|your|any|such|more|any\s+more|further|the|to\s+get|to\s+receive|to\s+have|to\s+be)\s+)*(?:calls?|called|contacted)\b(?!\s+(?:a|an|the|as)\b)/i, // "I do not want these calls", "I do not wish to receive calls"
  /\b(?:prefer|rather|like|wish|want)\b[^.?!|,]{0,12}\bnot\s+(?:to\s+)?be\s+(?:called|contacted|phoned)\b(?!\s+(?:a|an|the|as)\b)/i, // "I would prefer not to be called"
  /\b(?:do\s*not|don'?t|dont)\s+(?:make|place|give|do)\s+(?:(?:me|us)\s+)?(?:(?:any|more|any\s+more|these|such|further)\s+)*calls?\b/i, // "don't give me calls again"
  new RegExp(`\\b${CALL}\\s+${FILL}(?:mat|nako|naka)\\b(?!\\s+${NOT_RINGING})${NOT_HANDED}`, 'i'), // "call mat karo", "phone mat kar", "phone mat kariyo", "call mat karne ka", "call nako", "call mat dena"
  new RegExp(`\\b${CALL}\\s+${FILL}na\\s+(?:hi\\s+)?${DO}`, 'i'), // "call na karein", "aap call na hi karein to accha hai"
  new RegExp(`\\bcalls?\\s+${FILL}na\\s+(?:dena|dein|dijiye|dijiyega|diya\\s+kar\\w*)\\b`, 'i'), // "mujhe call na dein", "call na diya karein"
  // the wish that none comes: "mujhe call na aaye", "call nahi aaye dobara", "call nahi aaye to accha hai"
  new RegExp(`\\b${CALL}\\s+${FILL}na\\s+${NONE_COMES}`, 'i'),
  new RegExp(`\\b${CALL}\\s+${FILL}${NAHI}\\s+aa(?:ye|yein|yen|e)\\b(?=\\s+(?:${HENCE}|chahiye)\\b|\\s+(?:to|toh)\\s+${BETTER})`, 'i'),
  new RegExp(`\\bkoi\\s+(?:bhi\\s+)?(?:(?:mujhe|humein|hume)\\s+)?${CALL}\\s+(?:na|mat)\\s+kar(?:e|ein|en)\\b`, 'i'), // "koi call na kare"
  new RegExp(`\\b${CALL}\\s+${FILL}(?:na|${NAHI})\\s+(?:kiya|ki)\\s+(?:jaa?ye|jaa?na\\s+chahiye|jaa?ni\\s+chahiye)\\b`, 'i'), // "mujhe call na kiya jaye"
  new RegExp(`\\b${CALL}\\s+(?:karu|kar)\\s+(?:nako|naka)\\b|\\b${CALL}\\s+(?:ar\\s+)?kor(?:ben|be|o|io|ba)\\s+na\\b`, 'i'), // Marathi "call karu naka", Bengali "phone korben na"
  new RegExp(`\\b${CALL}\\s+${FILL}${NAHI}\\s+(?:karna(?!\\s+(?:pad|hoga|tha|pada))|karne\\s+ka|(?:kiya\\s+)?(?:karein|karen|kare|kijiye|kijiyega|kariye|karo)|lagana)\\b`, 'i'), // "phone nahi kiya kijiye"
  new RegExp(`\\b${CALL}\\s+${FILL}${NEG}\\s+${WANT_NONE}`, 'i'), // "mujhe aapki call nahi chahiye", "call bilkul na chahiye"
  new RegExp(`\\b${NAHI}\\s+(?:chahiye|mangta)\\s+(?:(?:mujhe|humein|hume|aapka|aapki|aapke|tumhara|tumhari|ye|yeh|koi|aisa|aisi|aise|bhai|yaar)\\s+){0,3}${CALL}\\b`, 'i'), // "nahi chahiye aapka call"
  new RegExp(`\\b(?:mat|na)\\s+(?:(?:kiya|lagaya)\\s+)?(?:karo|kar|karna|kijiye|kijiyega|kariye|kariyo|karjo|karein)\\s+(?:(?:na|yaar|please|bhai)\\s+)?${CALL}\\b`, 'i'), // "mat karo call", "mat karo na call"
  new RegExp(`\\bmat\\s+${CALL}\\s+(?:(?:kiya|lagaya)\\s+)?(?:karo|kar|karna|kijiye|kijiyega|kariye|kariyo|karjo|karein|lagao|lagana)\\b`, 'i'), // "mat call karo mujhe"
  // "aap mujhe call nahi karoge": said as an order, not asked
  new RegExp(`\\b(?:aap|tum)(?:\\s+log)?\\s+(?:mujhe|mujhko|mereko|humein|hume|hamein|humko)\\s+(?:(?:ab|kabhi|dobara|aage\\s+se)\\s+)?${CALL}\\s+${NAHI}\\s+(?:karoge|karenge|karogi|karengi)\\b`, 'i'),
  /\bdisturb\s+(?:mat|na)\s+(?:karo|kar|karna|kijiye|kijiyega|kariye|kariyo|karein|kare)\b/i,
  new RegExp(`${CALL_HI}\\s+${FILL_HI}${MAT_HI}(?!\\s+${NOT_RINGING_HI})${NOT_HANDED_HI}`),
  new RegExp(`${CALL_HI}\\s+${FILL_HI}(?:न|ना)\\s+${NONE_COMES_HI}`), // "मुझे कॉल न आए"
  new RegExp(`${CALL_HI}\\s+${FILL_HI}${NAHI_HI}\\s+(?:आए|आये|आएं|आयें)${HI_END}(?=\\s+(?:${HENCE_HI}|चाहिए|तो\\s+${BETTER_HI}))`),
  new RegExp(`${CALL_HI}\\s+${FILL_HI}(?:न|ना)\\s+(?:${DO_HI}|(?:आना\\s+)?चाहिए)`),
  new RegExp(`${CALL_HI}\\s+${FILL_HI}${NAHI_HI}\\s+(?:करना(?!\\s+(?:पड़|पड))|करने\\s+का|करें|कीजिए|कीजिये|चाहिए|आना\\s+चाहिए)`),
  new RegExp(`${MAT_HI}\\s+(?:किया\\s+)?(?:कर|कीजि)${HI}*\\s+${CALL_HI}`),
  new RegExp(`${MAT_HI}\\s+${CALL_HI}\\s+(?:किया\\s+)?(?:कर|कीजि|लगा)`), // "मत कॉल करो मुझे"
  /डिस्टर्ब\s+(?:मत|न|ना)\s+(?:कर|कीजि)/,
  /(?:डोंट|डोन्ट|डू\s+नॉट)\s+(?:कॉल|डिस्टर्ब\s+मी)/,
];
const NOW_CUE = /\b(?:abhi|filhaal|filhal|is\s+(?:waqt|samay|time)|right\s+now|now|at\s+the\s+moment|at\s+this\s+(?:time|moment)|currently|today|aaj)\b(?!\s+(?:se|ke\s+baad|onwards?|on)\b)|(?:अभी|फिलहाल|इस\s+(?:वक्त|वक़्त|समय)|आज)(?!\s+(?:से|के\s+बाद))/i;
// A "now" that is no "not now": when it is said ("aaj bol raha hoon", "abhi bol diya", "I'm telling you now"), from
// when it holds ("from today"), or a call that came today ("phir aaj call kar diya"). These words are set aside
// before the reply is searched for "not now".
const NOW_IS_TOLD = new RegExp(
  '\\b(?:from|starting|since|as\\s+of|effective)\\s+(?:right\\s+)?(?:now|today)\\b(?:\\s+(?:on|onwards?))?'
  + '|\\b(?:tell(?:ing)?|say(?:ing)?|told|said|repeat(?:ing)?|warn(?:ing)?|ask(?:ing)?|request(?:ing)?)\\s+(?:(?:you|u)\\s+)?(?:(?:this|it|that|so|again)\\s+)?(?:right\\s+)?(?:now|today)\\b'
  + '|\\b(?:abhi|aaj)(?:\\s+abhi)?\\s+(?:(?:hi|bhi|to|toh|phir|fir|main|maine|mene|humne|aapko|tumhe|tumko|aapse|tumse|saaf)\\s+){0,3}(?:bol\\w*|kah\\w*|keh\\w*|bata\\w*|mana\\s+ki\\w*)\\b(?:\\s+(?:raha|rahi|rahe|diya|di|tha|thi|hoon|hu|hun|hai|na|ki))*'
  + `|\\b(?:(?:phir|fir|dobara)\\s+)?(?:aaj|abhi)\\s+(?:(?:phir|fir|bhi|dobara|phir\\s+se|fir\\s+se)\\s+)?${CALL}\\s+(?:kar\\s+di\\w*|kiya|aa\\s+ga\\w+|aaya|aayi|aa\\s+rah\\w+|kar\\s+rah\\w+|karte|karti)\\b`
  + '|(?:आज|अभी)\\s+(?:(?:ही|भी|तो|फिर|मैं|मैंने)\\s+){0,2}(?:बोल|कह|बता)[\\u0900-\\u097F]*(?:\\s+(?:रहा|रही|दिया|था|हूं|हूँ|है|न))*', 'gi');
// The "now" stands with the "don't call": "abhi call mat karo", "aaj mat karna", "call mat karo abhi", "don't call me now", "not now".
const NOT_NOW = new RegExp(
  `\\b(?:abhi|filhaal|filhal|aaj|is\\s+(?:waqt|samay|time))\\s+(?:[a-z]+\\s+){0,2}?${NEG}\\b`
  + `|\\b(?:mat|na|${NAHI})\\s+(?:(?:kiya|${CALL})\\s+)?(?:kar\\w*|kij\\w*|lagana|lagao)\\s+(?:(?:${CALL}|mujhe|please)\\s+)?(?:abhi|filhaal|filhal|aaj|is\\s+(?:waqt|samay|time))\\b`
  + '|\\b(?:do\\s*not|don\'?t|dont|can\\s*not|can\'?t|cant)\\s+(?:call|phone|ring|contact|disturb|talk|speak)\\s+(?:(?:me|us|to\\s+me|you)\\s+)?(?:right\\s+now|now|today|at\\s+the\\s+moment|at\\s+this\\s+(?:time|moment)|currently)\\b'
  + '|\\b(?:right\\s+)?(?:now|today)\\s*,?\\s+(?:please\\s+)?(?:do\\s*not|don\'?t|dont)\\s+(?:call|phone|ring|contact|disturb)\\b'
  + '|\\bnot\\s+(?:right\\s+)?now\\b|\\bnow\\s+is\\s+not\\b|\\bnot\\s+(?:a\\s+)?good\\s+time\\b|\\bnot\\s+(?:possible\\s+)?today\\b'
  + `|(?:अभी|फिलहाल|आज|इस\\s+(?:वक्त|वक़्त|समय))\\s+(?:${HI}+\\s+){0,2}?(?:मत|न|ना|${NAHI_HI})${HI_END}|(?<!${HI})(?:मत|न|ना)\\s+${HI}+\\s+(?:${HI}+\\s+)?(?:अभी|फिलहाल|आज)${HI_END}`, 'i');
const BUSY_CUE = /\bbusy\s+(?:hoon|hu|hun|hai|hain|right|now|abhi)\b|\b(?:abhi|i'?m|i\s+am|main|mai)\s+busy\b(?!\s+(?:aadmi|admi|insaan|person|man|woman|rehta|rehti|rahta|rahti|log)\b)|\bin\s+a\s+meeting\b|\bmeeting\s+(?:mein|me|main|mai)\s+(?:hoon|hu|hun|hai|hain|rahunga|rahungi|rahenge|hounga|hoongi|hoonga)\b|\bdriving\b|\bdrive\s+kar\s+rah|\bgaa?di\s+chala\s+rah|मीटिंग\s+में\s+(?:हूं|हूँ|है)|गाड़ी\s+चला\s+रह/i;
const LATER_CUE = new RegExp(
  `\\b(?:baad\\s*(?:mein|me|main|mai)|shaam|sham|subah|dopahar|raat|kal(?!\\s+se\\b)|parso|evening|morning|afternoon|tonight|tomorrow|later|next\\s+(?:week|month)|\\d{1,2}\\s*(?:baje|bajey|pm|am))\\b${GAP}{0,30}?(?<!\\b(?:${NEG}|band)\\s(?:(?:kiya|lagaya)\\s)?)(?<!\\bmat\\s(?:call|phone|fon|baat)\\s)\\b(?:(?:call|phone|baat)\\s+)?(?:karna|karo|kariye|kariyega|karein|kijiye|kijiyega)\\b`
  + `|\\b(?:call|phone|ring)\\s+(?:me\\s+)?(?:back\\s+)?(?:later|tomorrow|tonight|next)\\b`
  + `|(?<!\\b(?:do\\s*not|don'?t|dont|never|not)\\s+(?:please\\s+|ever\\s+)?)\\b(?:call|phone|ring)\\s+(?:me\\s+)?(?:back\\s+)?(?:after|in\\s+the|at\\s+\\d|around)\\b`
  + `|(?:बाद\\s+में|शाम|सुबह|दोपहर|रात|कल|परसों|\\d{1,2}\\s*बजे)${GAP}{0,30}?(?<!(?:मत|ना|नहीं)\\s(?:किया\\s)?)(?<!मत\\s(?:कॉल|काल|फोन|फ़ोन)\\s)(?:करना|करो|कीजिए|करिए|करें)`, 'i');

// A "don't call" that is about someone or some time, not about this person for good. Each pattern covers the
// whole "… call mat karna" it explains, so that a second, plain "don't call" in the same reply still counts.
const WHEN = '(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|ravivar|raviwar|itwar|itvaar|somvar|somwar|mangalvar|mangalwar|budhvar|budhwar|guruvar|guruwar|shukravar|shukrawar|shanivar|shaniwar|subah|savere|shaam|sham|dopahar|dophar|raat|lunch(?:\\s+time)?|dinner(?:\\s+time)?|(?!(?:kisi|koi|kabhi|bhi|any|is|iss|us|ye|yeh)\\b)[a-z]+\\s+(?:ke\\s+)?(?:time|timing|hours?|waqt|samay)|chhutti|weekend|kal|parso|\\d{1,2}(?::\\d{2})?\\s*(?:baje|bajey|am|pm))';
const EN_WHEN = "(?:(?:(?:late|early)\\s+)?(?:in|at|on|before|after|during|till|until)\\s+(?:the\\s+|my\\s+)?(?:(?!any\\b|all\\b|every\\b)[a-z]+\\s+)?(?:morning|evening|afternoon|night|noon|midnight|lunch|dinner|office|work|working|duty|school|college|class(?:es)?|business|shift|day|daytime|hours?|week|weekdays?|meetings?|prayers?|namaz|breakfast|sundays?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|weekends?|holidays?|\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\b|between\\s+[a-z0-9]+\\s+and\\s+[a-z0-9]+|(?:so|too|this|very)\\s+(?:early|late)\\b)";
const KIN = '(?:papa|pitaji|pita\\s*ji|daddy|dad|mummy|mammi|mom|maa|mata\\s*ji|bhai|bhaiya|behen|didi|wife|biwi|patni|husband|pati|beta|beti|bete|father|mother|brother|sister|son|daughter|boss|manager|malik|owner|sahab|saheb|driver|office|ghar|home|landline|parents|family|gharwalon?|staff)';
const ME = '(?:mujhe|mujhko|mujh|mere|mereko|hume|humko|hamein|hamko|humein|hamen|hum|aap|kisi|log|logo|logon|number|nambar|mobile|phone|sab|sabhi)';
// A pause: so many days, until a date or an event, this week or month.
const COUNT = '(?:\\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|few|a\\s+few|some|several|couple\\s+of|a\\s+couple\\s+of)';
const SPAN = '(?:days?|weeks?|months?|hours?|minutes?|mins?|while|fortnight)';
const GINTI = '(?:\\d+|ek|do|teen|tin|char|chaar|paanch|panch|che|chhe|chhah|saat|aath|das|pandrah|bees|tees|kuch|kuchh|thode|kai|ek\\s+do|do\\s+teen|do\\s+char|teen\\s+char|ek\\s+aadh|das\\s+pandrah)';
const MUDDAT = '(?:din|dino|dinon|hafte|hafta|hafton|mahine|mahina|maheene|maheena|weeks?|months?|ghante|ghanta|minutes?|saal)';
const CALL_NOT = `(?:(?:mujhe|humein|hume|kabhi|please|bhi|to|toh)\\s+)*(?:${CALL}\\s+${NEG}(?:\\s+${DO})?|mat\\s+${CALL}(?:\\s+${DO})?)`;
const TILL = `(?:${GINTI}\\s+${MUDDAT}(?:\\s+(?:tak|ke\\s+liye))?|(?:is|iss|agle|agli|pure|poore|aane\\s+wale)\\s+${MUDDAT}(?:\\s+(?:mein|me|tak|bhar))?|(?!(?:ab|abhi|kab|jab|tab|kahan|yahan|wahan|aaj|kabhi)\\s)(?:\\d{1,2}\\s*(?:tareekh|tarikh|taarikh|date)|[a-z]+(?:\\s+(?:ke|ki|ka)\\s+[a-z]+)?(?:\\s+(?:aane|hone|milne|khatam\\s+hone))?)\\s+tak)`;
const SCOPED = [
  // not for a while: "don't call me for two days", "do not call me till next month", "10 tareekh tak call mat karna",
  // "salary aane tak call mat karna", "kuch din call mat karna", "is mahine call mat karna". A person looks at
  // the call and decides when to ring again; the number is not blocked for good.
  ['time', new RegExp(`\\b(?:do\\s*not|don'?t|dont)\\s+(?:call|phone|ring|contact|disturb)\\s+(?:(?:me|us)\\s+)?(?:(?:again\\s+)?for\\s+(?:the\\s+|at\\s+least\\s+)?(?:(?:next|coming|another)\\s+)?${COUNT}\\s+(?:more\\s+)?${SPAN}\\b|(?:till|until|before|upto|up\\s+to)\\s+[^.,?!|]{1,60}|(?:this|next|the\\s+whole|the\\s+entire)\\s+(?:week|month|year)\\b)`, 'gi')],
  ['time', new RegExp(`\\b(?:${TILL}|jab\\s+tak\\b[^.,?!|]{1,40}?(?:\\s+tab\\s+tak)?)\\s+${CALL_NOT}`, 'gi')],
  ['time', new RegExp(`\\b${CALL}\\s+${NEG}\\s+${DO}\\s+(?:mujhe\\s+)?${TILL}`, 'gi')], // "call mat karna do din", "call mat karna 10 tareekh tak"
  ['time', new RegExp(`(?:(?:\\d{1,2}\\s*तारीख|${HI}+)\\s+तक|(?:\\d+|एक|दो|तीन|चार|पांच|पाँच|कुछ|थोड़े)\\s+(?:दिन|दिनों|हफ्ते|हफ़्ते|महीने|घंटे)(?:\\s+तक)?|(?:इस|अगले)\\s+(?:महीने|हफ्ते|हफ़्ते|साल))\\s+(?:मुझे\\s+)?(?:${CALL_HI}\\s+(?:मत|न|ना|${NAHI_HI})${HI_END}(?:\\s+${DO_HI})?|मत\\s+${CALL_HI}(?:\\s+${DO_HI})?)`, 'g')],
  // one kind of call, or what is done with it: "video call mat karna, normal call karo", "recording mat karo call ki"
  ['maybe', new RegExp(`\\b(?:video|conference|whatsapp|group|missed|miss|facetime|skype|zoom)\\s+${CALL}\\s+${NEG}(?:\\s+${DO})?|\\b(?:do\\s*not|don'?t|dont)\\s+(?:video|conference|whatsapp|group)\\s+call\\b[^.,?!|]{0,20}`, 'gi')],
  ['maybe', new RegExp(`\\brecord(?:ing)?\\s+${NEG}\\s+(?:kar\\w*|kij\\w*)(?:\\s+(?:(?:is|iss|ye|yeh)\\s+)?${CALL}\\s+(?:ki|ka|ko))?|\\b${CALL}\\s+(?:ki\\s+)?record(?:ing)?\\s+${NEG}\\s+(?:kar\\w*|kij\\w*)`, 'gi')],
  ['time', new RegExp(`\\b(?!(?:is|us|iss|uss|baare|bare)\\b)[a-z]{3,}\\s+(?:mein|me)\\s+mat\\s+(?:kiya\\s+)?kar\\w*\\s+${CALL}\\b`, 'gi')], // "navratri mein mat karna phone"
  // only at certain hours or on certain days: "Sunday ko call mat karna", "12 baje se pehle call mat karna"
  ['time', new RegExp(`\\b${WHEN}\\b(?:\\s+(?:ko|mein|me|pe|par|se\\s+pehle|ke\\s+baad|tak|ke\\s+time|ke\\s+din|wale\\s+din|ke\\s+waqt))?\\s+(?:(?:mujhe|humein|hume|kabhi|please|bhi|to|toh)\\s+)*(?:${CALL}\\s+${NEG}(?:\\s+${DO})?|mat\\s+${CALL}(?:\\s+${DO})?)`, 'gi')],
  ['time', new RegExp(`\\b${CALL}\\s+${NEG}\\s+${DO}\\s+(?:mujhe\\s+)?${WHEN}\\b(?!\\s+se\\b(?!\\s+pehle))(?:\\s+(?:ko|mein|me|pe|par|se\\s+pehle|ke\\s+baad|tak))?`, 'gi')], // "call mat karna raat ko"
  ['time', new RegExp(`\\b(?:do\\s*not|don'?t|dont)\\s+(?:call|phone|ring|contact|disturb)\\s+(?:(?:me|us)\\s+)?${EN_WHEN}[^.,?!|]{0,20}`, 'gi')],
  // "I don't want to be called late at night": the calls are welcome, the hour is not
  ['time', new RegExp(`\\bnot\\s+(?:to\\s+)?be\\s+(?:called|contacted|phoned)\\s+${EN_WHEN}[^.,?!|]{0,20}`, 'gi')],
  ['time', new RegExp(`\\b(?:do\\s*not|don'?t|dont)\\s+(?:want|need|like|wish)\\s+(?:(?:these|those|your|any|such|more|the|to\\s+get|to\\s+receive|to\\s+have|to\\s+be)\\s+)*(?:calls?|called|contacted)\\s+${EN_WHEN}[^.,?!|]{0,20}`, 'gi')],
  ['time', new RegExp(`(?:रात|सुबह|सवेरे|शाम|दोपहर|रविवार|इतवार|संडे|सोमवार|लंच(?:\\s+टाइम)?|ऑफिस\\s+टाइम|कल|(?:\\d{1,2}|एक|दो|तीन|चार|पांच|पाँच|छह|छः|सात|आठ|नौ|दस|ग्यारह|बारह)\\s*बजे)(?:\\s+(?:को|में|से\\s+पहले|के\\s+बाद|तक))?\\s+(?:मुझे\\s+)?(?:${CALL_HI}\\s+(?:मत|न|ना|${NAHI_HI})${HI_END}(?:\\s+${DO_HI})?|मत\\s+${CALL_HI}(?:\\s+${DO_HI})?)`, 'g')],
  // the same in Devanagari
  ['other', new RegExp(`(?:पापा|पिताजी|मम्मी|माँ|मां|माताजी|भाई|बहन|पत्नी|पति|बेटे|बेटी|ऑफिस|दुकान|घर|ड्राइवर)\\s+(?:के\\s+(?:नंबर|नम्बर|फोन|मोबाइल)\\s+)?(?:को|पर|पे)\\s+(?:${CALL_HI}\\s+(?:मत|न|ना)${HI_END}(?:\\s+${DO_HI})?|मत\\s+${CALL_HI}(?:\\s+${DO_HI})?)`, 'g')],
  // someone else's phone: "mere papa ko call mat karna", "office ke number pe call mat karna"
  ['other', new RegExp(`\\b(?:${KIN}\\b(?:\\s+(?:ke|ka|ki|wale|wala|wali)\\s+(?:number|nambar|phone|mobile))?\\s+(?:ko|pe|par)|unko|unhe|unhein|usko|use|inko|inhe)\\s+(?:(?:bolo|bol\\s+do|kaho|keh\\s+do|kabhi|please)\\s+)*(?:${CALL}\\s+${NEG}(?:\\s+${DO})?|mat\\s+${CALL}(?:\\s+${DO})?)`, 'gi')],
  ['other', new RegExp(`\\b${CALL}\\s+${NEG}\\s+${DO}\\s+(?:(?:mere|mera|meri)\\s+)?${KIN}\\b(?:\\s+(?:ke|ka|ki|wale|wala|wali)\\s+(?:number|nambar|phone|mobile))?\\s+(?:ko|pe|par|mein|me)\\b`, 'gi')], // "phone mat karna ghar pe"
  ['other', /\b(?:do\s*not|don'?t|dont)\s+(?:call|phone|ring|contact|disturb)\s+(?:(?:my|the|his|her|our|their)\s+(?:father|mother|dad|mom|mum|wife|husband|son|daughter|brother|sister|parents|family|boss|manager|office|home|house|landline|driver|staff|owner|bank|doctor|clinic|hospital|company|branch|employer|school|guarantor|reference|neighbou?rs?|relatives?|friends?|landlord|tenant|patient)|him|her|them)\b/gi],
  // somebody we cannot place: "Sharma ji ko call mat karna" — a person decides
  ['maybe', new RegExp(`\\b(?!${ME}\\b)[a-z]{2,}(?:\\s+(?:ji|sahab|sir|madam|bhai))?\\s+ko\\s+(?:(?:kabhi|please|bolo)\\s+)*(?:${CALL}\\s+(?:mat|na)\\b(?:\\s+${DO})?|mat\\s+${CALL}(?:\\s+${DO})?)`, 'gi')],
];

// "Papa ko call mat karna" may be about another phone — or said by whoever picked up the customer's own phone.
// It is only set aside when the speaker offers themselves or this number instead.
const ME_INSTEAD = /\b(?:mujh\s*se|mere\s+se|hum\s*se)\s+baat\b|\b(?:mujhe|mujhko|mere\s+(?:number|phone|mobile)\s+(?:pe|par)|is[i]?\s+(?:number|phone|mobile)\s+(?:pe|par))\b[^.?!|]{0,20}\b(?:karo|karna|kijiye|kariye|kar\s+lena|kar\s+lo)\b|\b(?:talk|speak)\s+to\s+me\b|\bcall\s+me\b|\bmain\s+(?:hi\s+|khud\s+)?(?:baat|aa\b|aata|aati|aaunga|aaungi|dekh|bata)|\bseedha\b|\b(?:office|duty|kaam)\s+(?:ke\s+)?(?:time|hours?)\b|मुझसे\s+बात|मुझे\s+(?:कॉल|फोन|करना|करो|कीजिए)/i;
// "Call me only on weekends", "sirf shaam ko call karna": a limit on when to call.
const ONLY_WHEN = /\b(?:call|phone|ring)\s+(?:me\s+)?only\s+(?:on|in|at|after|before|during|between)\b|\bonly\s+(?:call|phone|ring)\s+(?:me\s+)?(?:on|in|at|after|before|during|between)\b|\b(?:sirf|keval)\s+(?:[a-z0-9]+\s+){1,3}?(?:ko|mein|me|ke\s+baad|se\s+pehle|baje|ke\s+time)\s+(?:hi\s+)?(?:call|phone)\s+(?:karna|karo|kijiye|kariye|kiya\s+karo|kiya\s+kijiye)\b|(?:सिर्फ|केवल)[^.?!|\u0964]{0,25}(?:कॉल|फोन|फ़ोन)\s+(?:करना|करो|कीजिए|किया\s+करो)/i;
// "Sirf payment ke liye call karna", "6 baje ke baad hi call karna", "jab main bolun tab call karna, usse pehle nahi"
const ONLY_THEN = /\b(?:sirf|keval)\s+(?:[a-z0-9]+\s+){1,3}?ke\s+liye\s+(?:hi\s+)?(?:call|phone)\s+(?:karna|karo|kijiye|kariye|kiya\s+karo)\b|\b(?:ke\s+baad|tab|tabhi)\s+hi\s+(?:mujhe\s+)?(?:call|phone)\s+(?:karna|karo|kijiye|kariye|kiya\s+karo)\b|\b(?:call|phone)\b[^.?!|]{0,24}\b(?:us\s*se|is\s*se)\s+pehle\s+(?:nahi|nahin|mat|na)\s*(?:karna|karo|kijiye)?\s*(?=$|[.,!|])/i;
// "Aap call mat karna, main khud kar lunga": no more calls until they ring themselves? A person decides. So does
// "don't call so many times, once is enough": fewer calls are asked for, not none.
const SELF_CALL = /\bmain\s+(?:khud\s+|hi\s+|apne\s+aap\s+)?(?:(?:call|phone)\s+)?(?:kar\s*(?:lunga|lungi|loonga|loongi|dunga|dungi)|karunga|karungi|karta\s+hoon|karti\s+hoon)\b|\bmain\s+khud\b|\bI(?:'ll|\s+will|\s+shall)\s+(?:call|ring|phone|contact)\b|मैं\s+(?:खुद\s+)?(?:(?:कॉल|फोन)\s+)?(?:कर\s*(?:लूंगा|लूँगा|लूंगी|दूंगा)|करूंगा|करूँगा|करूंगी)/i;
// "Don't call me madam ji, just tell me the amount", "don't call me beta, I am older than you": a form of address
// is refused and the talk goes on — or it is "don't call me" with a "sir" behind it. A person hears which.
const NAMED = /\b(?:do\s*not|don'?t|dont)\s+call\s+(?:me|us)\s+(?:sir|madam|ma'?am|beta|beti|bete|bachcha|baccha|bhai|bhaiya|bro|brother|sister|behen|dear|boss|buddy|dost|friend|yaar|ji)(?:\s+ji)?\s*,\s*(?:(?:just|simply|only|seedha|sidha|bas)\s+(?:tell|give|send|say|talk|speak|batao|bataiye|bolo|boliye)|(?:i|we)\s*(?:am|'m|are|'re)\s+(?:older|elder|senior|not\s+(?:your|a|an)|your)\b|my\s+name\b|mera\s+naam\b|naam\s+(?:se|lo|lijiye)\b|tell\s+me\b|batao\b|bataiye\b)/i;
const ONCE_IS_FINE = /\bonce\s+(?:is\s+)?(?:enough|fine|ok|okay)\b|\bek\s+(?:hi\s+)?(?:baar|bar|call)\s+(?:hi\s+)?(?:kaafi|kafi|bahut|theek)\b/i;
const AT_HOURS = /\b(?:after|before|between)\s+(?:\d|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/i;
const HABIT = /\b(?:mat|na)\s+(?:kiya|lagaya)\s+kar\w*|\b(?:after|before|between)\s+(?:\d|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)|(?:मत|न|ना)\s+(?:किया|लगाया)\s+कर/i; // a rule for every day, not for this one
const FAR_OFF = /\b(?:parso|narso|(?:next|this|coming)\s+(?:week|month|year)|(?:agle|is)\s+(?:hafte|hafta|mahine|mahina|maheene|saal)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|somvar|somwar|mangalvar|mangalwar|budhvar|budhwar|guruvar|guruwar|shukravar|shukrawar|shanivar|shaniwar|ravivar|raviwar|itwar|\d+\s*(?:din|days?|hafte|weeks?|mahine|months?)|\d{1,2}\s*(?:tareekh|tarikh))\b/i;
const DONT_YOU = /\b(?:aap|tum)\s+(?:log\s+)?(?:mat|na)\s+(?:karna|karo|kijiye|kariye|kijiyega)\b|आप\s+मत\s+(?:करना|करो|कीजिए)/i;
const CALL_SAID = new RegExp(`\\b${CALL}\\b|${CALL_HI}`, 'i');

const OPT_OUT = /\bopt(?:\s+(?:me|us))?[\s-]*out\b|ऑप्ट\s*आउट/i;
const OPT_OUT_DENIED = new RegExp(`\\b(?:did\\s*n[o']?t|didnt|never|not|don'?t\\s+want\\s+to|${NEG}|kab)\\b${GAP}{0,25}\\bopt[\\s-]*out\\b|\\bopt[\\s-]*out\\b${GAP}{0,15}\\b(?:nahi|nahin|nhi|not)\\b`, 'i');
// "I never said do not call", "maine kab bola call mat karo": words the person says they did NOT say are left out.
// Only what follows the denial is dropped, and never past a "but": "I never said yes, but stop calling" still counts.
const NOT_SAID = /\b(?:never|did\s*n[o']?t|didnt|have\s*n[o']?t|havent|not)\s+(?:said|say|told|tell|asked|ask)\b(?:(?!\b(?:but|now|so)\b)[^.,?!|])*|\b(?:kab|nahi|nahin|nhi)\s+(?:bola|boli|bole|kaha|kahi|mana\s+kiya)\b(?:(?!\b(?:par|lekin|magar|but|ab|abhi)\b)[^.,?!|\u0964])*|(?:कब|नहीं)\s+(?:बोला|कहा)(?:(?!पर\s|लेकिन|अब\s)[^.,?!|\u0964])*/gi;

// The whole reply is just "stop" / "mat karo" / "band karo" / "no calls". Inside a longer sentence these are everyday
// words ("bus stop", "tension mat karo", "dukaan band kar di"), so on their own they only count when nothing else is said.
const EDGE = '[\\s.,!?\\u0964\\u0965-]*';
const BARE = [
  new RegExp(`^${EDGE}(?:(?:please|pls|plz|bas|ok|okay|no|nahi|nahin|arre|are)[\\s,.!]+)*stop(?:[\\s,.!]+(?:stop|it|this|that|now|please|pls|plz|karo|kar\\s*do|kijiye|kariye|ji|yaar|sir|madam))*${EDGE}$`, 'i'),
  new RegExp(`^${EDGE}(?:(?:please|pls|plz|bas|nahi|nahin|arre|are|ji)[\\s,.!]+)*mat\\s+(?:kiya\\s+)?(?:karo|kar|karna|kijiye|kijiyega|kariye|kariyo|karjo|karein)(?:[\\s,.!]+(?:please|pls|plz|ji|yaar|sir|madam|bhai|na))*${EDGE}$`, 'i'),
  new RegExp(`^${EDGE}(?:(?:please|pls|plz|bas|arre|are)[\\s,.!]+)*bandh?\\s+(?:karo|kar\\s*do|kijiye|kariye)(?:[\\s,.!]+(?:please|pls|plz|ji|yaar|bhai))*${EDGE}$`, 'i'),
  new RegExp(`^${EDGE}(?:(?:please|pls|plz|bas|ok|okay)[\\s,.!]+)*no\\s+(?:more\\s+|further\\s+)?calls?(?:[\\s,.!]+(?:please|pls|plz|at\\s+all|ever|again|anymore|sir|madam|ji))*${EDGE}$`, 'i'),
  new RegExp(`^${EDGE}(?:(?:बस|नहीं|प्लीज|प्लीज़|अरे)[\\s,.!]+)*(?:मत\\s+(?:किया\\s+)?(?:कर|कीजि)${HI}*|(?:बंद|बन्द)\\s+(?:करो|कर\\s*दो|कीजिए|कीजिये|करिए)|स्टॉप)${EDGE}$`),
];
// "…, dobara mat karna": said as a clause of its own, the only thing it can be about is the call.
const BARE_CLAUSE = [
  new RegExp(`^${EDGE}(?:(?:please|pls|plz|ab|bas)\\s+)*(?:dobara|dubara|dobaara|phir\\s+se|fir\\s+se|aage\\s+se|(?:phir|fir|dobara)\\s+kabhi)\\s+mat\\s+(?:karo|kar|karna|kijiye|kijiyega|kariye|kariyo|karein)(?:\\s+(?:please|pls|plz|ji|yaar|bhai))*${EDGE}$`, 'i'),
  new RegExp(`^${EDGE}(?:दोबारा|दुबारा|फिर\\s+से|आगे\\s+से)\\s+मत\\s+(?:कर|कीजि)${HI}*${EDGE}$`),
];
// Not a clear "stop", but the kind of thing people say just before one. A person should listen to the call.
const UNTIL_I_SAY = '(?:jab\\s+tak\\s+(?:main|mai|mein|hum)\\s+(?:khud\\s+)?(?:na|nahi|nahin)\\s+(?:bol|kah|keh|bata)\\w*|(?:until|till|unless)\\s+i\\s+(?:tell|say|ask|let|inform)\\b)';
const UNTIL_I_SAY_HI = '(?:जब\\s+तक\\s+(?:मैं|हम)\\s+(?:खुद\\s+)?(?:न|ना|नहीं)\\s+(?:बोल|कह|बता))';
const MAYBE = [
  /\bbas\s+(?:karo|kar\s*do|kijiye|kariye)\b/i,
  new RegExp(`\\b(?:kitni|kitne)\\s+(?:baar|bar|dafa)\\b${GAP}{0,30}\\b${CALL}\\b`, 'i'),
  /\b(?:baar\s+baar|bar\s+bar|roz\s+roz|har\s+roz|rozana|again\s+and\s+again|every\s+day|daily)\b[^.,?!|\u0964]{0,20}\b(?:call|calls|calling|phone|fon)\b/i, // not "message mat bhejo baar baar, call kar liya karo"
  /(?<!\bplease\s)\bkeeps?\s+(?:on\s+)?(?:calling|phoning|ringing)\b(?!\s+(?:me\s+)?to\b)|\b(?:so|too)\s+many\s+calls\b/i, // not "please keep calling me to remind"
  /\b(?:harass|harassing|harassment|spam|nuisance)\b(?![^.?!|]*\b(?:department|bachch?a|school|padosi|neighbou?r|class)\b)(?<!\b(?:department|bachch?a|school|padosi|neighbou?r|class)\b[^.?!|]{0,60})/i,
  /\b(?:rather|prefer|wish|appreciate\s+(?:it\s+)?if)\b[^.?!|,]{0,12}\b(?:you|u|they)\s+(?:did\s*n[o']?t|did\s+not|would\s*n[o']?t|would\s+not|stopped)\s+(?:call|calling|phone|ring|contact)/i, // "I'd rather you didn't call"
  /\bunsubscribe\b(?![^.?!|]*\bcalls?\s+(?:are|is)\s+(?:fine|ok|okay|alright|welcome)\b)/i, // asked how to, or about messages: not a clear "stop calling"
  /\b(?:(?:kitni|kitne|kai|bahut|itni)\s+(?:baar|bar|dafa)|pehle\s+(?:bhi|hi))\s+mana\s+(?:kiya|kar\s*diya|kar\s+chuk)/i,
  /\b(?:kitni|kitne)\s+(?:baar|bar|dafa)\s+(?:bol\w*|kah\w*|keh\w*|bata\w*|samjha\w*|mana\s+kar\w*)\b/i, // "nahi chahiye bhai, kitni baar bolun?", "kitni baar mana karun?"
  /\bblock\s+kar\s+(?:dunga|dungi|doonga|doongi|raha|rahi|diya)\b|\b(?:i(?:'ll|\s+will)|going\s+to)\s+block\s+(?:you|your\s+number|this\s+number)\b/i, // "aapka number block kar dunga"
  /\b(?:police(?!\s+(?:verification|clearance|station|chowk|colony|line|case\s+(?:nahi|nahin|hai|tha)|bharti|mein\s+(?:hai|hain|hoon)|wale\s+ne))|trai|consumer\s+(?:court|forum)|cyber\s+(?:cell|crime)|legal\s+notice)\b/i,
  /\b(?:tang|pareshan)\s+(?:kar\s+(?:diya|rakha|rahe|rahi)|ho\s+(?:gaya|gayi|chuka|chuki)|aa\s+(?:gaya|gayi))\b/i,
  new RegExp(`\\bkab\\s+tak\\b${GAP}{0,16}\\b${CALL}\\s+(?:aate|aati|aata|karte|karti)\\s+rah\\w+|\\bkab\\b${GAP}{0,24}\\b(?:band|bandh)\\b${GAP}{0,24}\\b${CALL}\\b|\\bkab\\b${GAP}{0,24}\\b${CALL}\\b${GAP}{0,24}\\b(?:band|bandh)\\b`, 'i'), // "kab tak phone aate rahenge?"
  /बस\s+(?:करो|कर\s*दो|कीजिए)|बार\s+बार\s+(?:कॉल|फोन|फ़ोन)|पुलिस|तंग\s+(?:कर\s+(?:दिया|रखा)|आ\s+गय)/,
  // "abhi call mat karna jab tak main na bolu", "not now, and don't call until I say": no calls until they say so
  new RegExp(`\\b${CALL}\\b[^.?!|]{0,40}\\b${UNTIL_I_SAY}|\\b${UNTIL_I_SAY}[^.?!|]{0,40}\\b${CALL}\\b`, 'i'),
  new RegExp(`${CALL_HI}[^.?!|\\u0964]{0,40}${UNTIL_I_SAY_HI}|${UNTIL_I_SAY_HI}[^.?!|\\u0964]{0,40}${CALL_HI}`),
];

// ---- the net behind the rules ----
// Read only after every rule above has had its turn, one clause at a time, and never in a question or in a reply
// that asks for another time. A word for calling, used for the act and not as "phone number" or "call pe", next to:
//   English   "don't" / "never" / "not to" a few words before it, "no calls", "stop" / "quit" / "enough" either side
//   Hinglish  "mat" anywhere in the clause; "nahi" / "na" right after it or before its verb; "band" either side
// "Number" with a word for taking it off counts as a word for calling when a "don't" stands with them.
const CALLS = '(?:calls?(?!\\s+(?:recording|record|forwarding|waiting|cent(?:er|re)|log|history|details?))|calling)'; // not "call recording"
const NET_CALL = `(?:${CALLS}|called|phones?(?!\\s+(?:number|no\\b|nambar))|phoning|fon|ring(?!\\s+(?:road|tone|ceremony))|ringing|contact(?!\\s+(?:number|no\\b|details?|person|list|form|info|address|lens))|contacting|sampark)`;
const NET_CALL_HI = `(?<!${HI})(?:कॉल|कॉल्स|काल|कोल|फोन|फ़ोन|संपर्क|सम्पर्क)${HI_END}`;
const WAS_NOT = 'tha|thi|the|hai|hain|hoga|hota|hoti|hua|hui|gaya|gayi|aaya|aayi|mila|mili|laga|lagi|kiya|ki|ho\\s+pa\\w*|ho\\s+rah\\w*|pata|paya|payi|karta|karti|karte|karunga|karungi|karke|kar\\s+ke'; // after "nahi": what was, not what is asked
const POSTP = '(?:number|no|nambar|pe|par|pr|mein|me|se|ka|ke|ki|ko|wala|wale|wali|center|centre|recording)';
// "In the same clause" has a length: the two words stand within NEAR of each other. (Without a limit a reply of
// thousands of words with no comma would be read thousands of times over.)
const NEAR = '[^,;]{0,80}?';
const MAY_MEAN = [
  new RegExp(`\\b(?:do\\s*not|don'?t|dont|never|not\\s+to|should\\s*n[o']?t|should\\s+not|must\\s+not|mustn'?t)\\b(?!\\s+(?:know|remember|understand|mind|worry|have|see|hear|believe|recall|mean|miss|forget|hesitate|fail))(?:\\s+[a-z']+){0,4}?\\s+${NET_CALL}\\b`, 'i'),
  new RegExp(`\\bno\\s+(?:more\\s+|further\\s+|phone\\s+|such\\s+|unwanted\\s+|marketing\\s+|sales\\s+|spam\\s+)*(?:${CALLS}|contact)\\b`, 'i'),
  new RegExp(`(?<!\\bbus\\s)\\b(?:stop|quit|refrain|enough)\\b[^,;]{0,30}?\\b(?:${CALLS}|phoning|ringing|contacting)\\b|\\b${CALLS}\\b[^,;]{0,30}?\\b(?:stop|enough)\\b`, 'i'),
  new RegExp(`\\b(?:want|need|like|get)\\b[^,;]{0,16}?\\b${CALLS}\\s+(?:to\\s+be\\s+)?(?:stopped|ended|blocked)\\b`, 'i'), // "I want these calls stopped right now"
  new RegExp(`\\b(?:end|finish)\\s+(?:to\\s+)?(?:all\\s+)?(?:these|the|your|such)\\s+(?:[a-z]+\\s+)?${CALLS}\\b|\\b${CALLS}\\b[^,;]{0,20}?\\b(?:must|should|have\\s+to|need\\s+to|to)\\s+(?:end|cease)\\b`, 'i'), // "I want an end to these calls"
  new RegExp(`\\bnot\\s+(?:(?:want|wanting|need|like|interested\\s+in|okay\\s+with|ok\\s+with|fine\\s+with|happy\\s+with|accept|accepting|take|taking|entertain|entertaining|answer|answering)\\s+)?(?:to\\s+(?:get|receive|have|take|be)\\s+)?(?:(?:any|more|these|those|your|such|the|further|unwanted)\\s+)*(?:${CALLS}|called)\\b`, 'i'),
  new RegExp(`\\b${CALLS}\\b[^,;]{0,20}?\\b(?:(?:is|are)\\s+)?not\\s+(?:welcome|okay|ok|fine|acceptable|required|needed|wanted|appreciated|allowed|necessary)\\b`, 'i'), // "calls are not welcome", "calls not required"
  new RegExp(`\\b${NET_CALL}\\b${NEAR}\\b(?:mat|nako|naka)\\b|\\b(?:mat|nako|naka)\\b${NEAR}\\b${NET_CALL}\\b`, 'i'),
  new RegExp(`\\b${CALL}(?!\\s+${POSTP}\\b)\\s+(?:[a-z]+\\s+){0,2}?${NAHI}\\b(?!\\s+(?:${WAS_NOT})\\b)`, 'i'),
  new RegExp(`\\b${NET_CALL}\\b${NEAR}\\bna\\s+(?:hi\\s+)?(?:kar(?!ke\\b|\\s+ke\\b)|kij|kiya|laga)\\w*`, 'i'), // not "call na karke message kiya"
  new RegExp(`\\b${CALL}\\b[^,;]{0,20}\\bmana\\b|\\bmana\\b[^,;]{0,20}\\b${CALL}\\b`, 'i'), // "call karne se mana kar raha hoon"
  new RegExp(`\\b${CALL}\\s+${FILL}na\\s+${GIVE}`, 'i'), // "phone na dein"
  // "dobara call na", "aaj ke baad phone na, theek hai": the "na" ends what is said about the call
  new RegExp(`\\b${CALL}\\s+${FILL}na\\b(?=\\s*(?:$|[.!|]|(?:please|pls|dobara|dubara|kabhi|ab|bhai|yaar|ji|sir|madam|samjhe|theek|thik|ok|okay)\\b))`, 'i'),
  new RegExp(`${CALL_HI}\\s+${FILL_HI}(?:न|ना)${HI_END}(?=\\s*(?:$|[.!|\\u0964\\u0965]|(?:प्लीज|दोबारा|कभी|अब|भाई|जी|समझे|ठीक)))`),
  new RegExp(`\\b(?:${NAHI}|na)\\s+(?:kar\\w*|kij\\w*|kiya\\s+kar\\w*|lagana|lagao|chahiye|mangta)\\s+(?:[a-z]+\\s+){0,2}?${CALL}\\b`, 'i'),
  new RegExp(`\\b(?:calls?|calling|phone|fon)\\b${NEAR}\\bbandh?\\b|\\bbandh?\\b${NEAR}\\b(?:calls?|calling|phone|fon)\\b`, 'i'),
  // "ab aur call bardasht nahi hoga", "mere number pe ghanti mat bajao" (a bell at a door is not a call: "ghanti mat bajana")
  new RegExp(`\\b${NET_CALL}\\b${NEAR}\\b(?:bardaa?sht|sehan|sahan|tolerate)\\s+${NAHI}\\b`, 'i'),
  new RegExp(`\\b(?:number|nambar|phone|mobile)\\s+(?:pe|par|pr)\\s+(?:[a-z]+\\s+){0,2}?(?:ghanti|bell)\\s+(?:[a-z]+\\s+)?mat\\b`, 'i'),
  new RegExp(`${NET_CALL_HI}${NEAR}${MAT_HI}|${MAT_HI}${NEAR}${NET_CALL_HI}`),
  new RegExp(`${NET_CALL_HI}(?!\\s+(?:नंबर|नम्बर|पर|पे|में|से|का|के|की|को|वाला|वाले)${HI_END})\\s+(?:${HI}+\\s+){0,2}?${NAHI_HI}${HI_END}(?!\\s+(?:था|थी|थे|है|हैं|होगा|होता|हुआ|हुई|गया|गई|आया|आई|मिला|मिली|लगा|लगी|किया|हो\\s+पा|हो\\s+रह|पाया|पाई|करता|करती|करते|करूंगा|करूँगा))`),
  new RegExp(`${NET_CALL_HI}${NEAR}(?<!${HI})(?:न|ना)\\s+(?:कर(?!के${HI_END}|\\s+के${HI_END})|कीज|किया|लगा)`),
  new RegExp(`(?<!${HI})(?:${NAHI_HI}|न|ना)\\s+(?:कर${HI}*|कीज${HI}*|चाहिए)\\s+(?:${HI}+\\s+){0,2}?${NET_CALL_HI}`),
  new RegExp(`${NET_CALL_HI}${NEAR}(?:बंद|बन्द)${HI_END}|(?:बंद|बन्द)${HI_END}${NEAR}${NET_CALL_HI}`),
];
const NUMBER_SAID = /\b(?:number|nambar)\b|नंबर|नम्बर/i;
const REMOVE_SAID = /\b(?:hata|nika+l|kaa?t|delete|remove)\w*|हटा|निकाल|काट|डिलीट/i;
const NEG_SAID = new RegExp(`\\b(?:do\\s*not|don'?t|dont|not|never|no|stop|quit|refrain|enough|mat|na|nahi|nahin|nhi|nai|nako|naka|band|bandh|bas)\\b|(?<!${HI})(?:मत|ना|न|${NAHI_HI}|बंद|बन्द|बस)${HI_END}`, 'i');
const OTHERS_NUMBER = /\b(?:aapka|aapke|tumhara|unka|uska|inka|[a-z]+\s+(?:ka|ke|ki))\s+(?:number|nambar)\b/i;
// A question is no request — unless what it asks is that the calls stop: "kya aap call karna band karoge?",
// "phone karna band karoge ya nahi?", "aap call karna band kyun nahi karte?", "mat karo na call?".
const ASKS_TO_STOP = new RegExp(
  `\\b(?:calls?|calling|${CALL}\\s+(?:karna|lagana|aana))\\s+bandh?\\b(?!\\s+(?:kar\\s+di\\w*|ho\\s+ga\\w+|hua|hui|hue|tha|thi|the|(?:kyun|kyon|kyu|kyo)\\s+(?:kiya|kar\\s+di\\w*|ho\\s+ga\\w+))\\b)`
  + `|\\b${NET_CALL}\\b${NEAR}\\b(?:mat|nako|naka)\\b|\\b(?:mat|nako|naka)\\b${NEAR}\\b${NET_CALL}\\b`
  + `|\\b${CALL}\\s+${FILL}${NAHI}\\s+(?:karoge|karenge|karogi|karengi)\\b` // "aap dobara call nahi karoge na?"
  + `|\\b(?:${HENCE}|kabhi)\\b${GAP}{0,24}\\b${CALL}\\s+${FILL}(?:${NAHI}|na)\\b(?=\\s*(?:(?:${TAGS}|na|kya|ya\\s+nahi)\\s*)*\\?)|\\b${CALL}\\s+${FILL}(?:${NAHI}|na)\\s+(?:${HENCE}|kabhi)\\b` // "aage se call nahi?", "phone na dobara?"
  + `|\\b${CALL}\\s+${FILL}(?:${NAHI}|na)\\s+aa(?:ye|yein|yen|e)\\b` // "ab call nahi aaye na?"
  + `|(?:${HENCE_HI}|कभी|अब)${GAP}{0,24}${CALL_HI}\\s+${FILL_HI}(?:${NAHI_HI}|न|ना)${HI_END}(?=\\s*(?:(?:${TAGS}|ना|न|क्या)\\s*)*\\?)` // "आगे से फोन नहीं?"
  + `|${NET_CALL_HI}${NEAR}(?:${MAT_HI}|(?:बंद|बन्द)\\s+(?:करोगे|करेंगे|करोगी|करेंगी|क्यों\\s+नहीं))|${MAT_HI}${NEAR}${NET_CALL_HI}`
  + `|${CALL_HI}\\s+${FILL_HI}(?:${NAHI_HI}|न|ना)\\s+(?:आए|आये|आएं|आयें|करोगे|करेंगे)${HI_END}`, 'i');
const asks = (s) => isQuestion(s) || /^\s*(?:why|when|how|who|where|what|which|kya|kyon|kyun|kyu|kyo|kab|kaise|kaun|kahan|kaha|kidhar|kitn[iea]|kisne)\b|^\s*(?:क्या|क्यों|कब|कैसे|कौन|कहाँ|कहां|कितन[ीेा]|किसने)/i.test(s);
function mayMean(text) {
  for (const s of text.match(/[^.?!|\u0964\u0965\n]+[.?!|\u0964\u0965]*/g) || []) {
    if (asks(s)) { if (ASKS_TO_STOP.test(s)) return true; continue; }
    for (const c of s.split(/[,;]|\s+(?:but|lekin|magar|kyunki|kyonki|because|isliye|warna|otherwise)\s+|\s+(?:लेकिन|मगर|क्योंकि|इसलिए)\s+/)) {
      if (!c || !c.trim()) continue;
      if (MAY_MEAN.some((re) => re.test(c))) return true;
      if (NUMBER_SAID.test(c) && REMOVE_SAID.test(c) && NEG_SAID.test(c) && !OTHERS_NUMBER.test(c)) return true;
    }
  }
  return false;
}

// The last net, read on the words as they were said, with nothing taken out: a refusal of calls with a word for "for
// good" beside it. The rules above set harmless wordings aside ("no need to call", "can't take calls"), and these
// are the same wordings meant for ever. A reason in the same breath ("no need to call again, I will pay tomorrow")
// explains it, and a call that did not come is not refused.
const EVER = `(?:again|any\\s*more|anymore|ever|henceforth|hereafter|now\\s+or\\s+(?:later|ever)|from\\s+(?:now|today|you|your)\\b)`;
const EVER_HIN = `(?:${AGAIN}|kabhi|baar\\s+baar|baad\\s+me(?:in)?\\s+bhi)`;
const NO_NEED = `(?:no\\s+(?:need|reason|point)|not\\s+(?:necessary|required|needed)|need\\s+not|needn'?t|(?:do\\s*not|don'?t|dont)\\s+(?:need|have))`;
const LAST_NET = [
  new RegExp(`\\b${NO_NEED}\\b[^.,?!|]{0,24}\\b(?:call|calling|ring|phone|contact)\\b[^.,?!|]{0,24}\\b${EVER}`, 'i'),
  new RegExp(`\\b(?:can\\s*not|can'?t|cant)\\s+(?:take|attend|receive|entertain|handle|tolerate|stand|bear)\\b[^.,?!|]{0,30}\\bcalls\\b[^.,?!|]{0,16}\\b${EVER}|\\b(?:can\\s*not|can'?t|cant)\\s+(?:take|attend|receive|entertain|handle|tolerate|stand|bear)\\s+(?:any\\s*more|these|such)\\b[^.,?!|]{0,16}\\bcalls\\b`, 'i'),
  new RegExp(`\\b(?:nobody|no\\s*one|no\\s+body)\\s+(?:ever\\s+)?(?:calls?|rings?|phones?|contacts?)\\s+(?:me|us|here|this\\s+number)\\b[^.,?!|]{0,24}\\b(?!from\\s+your?\\b)${EVER}`, 'i'),
  /\b(?:you|u)\s+(?:people\s+|guys\s+)?never\s+(?:call|ring|phone|contact)\s+(?:me|us)\b(?!\s+(?:back|on\s+time|when|first|before|after|with|about|at\b))/i,
  new RegExp(`\\b(?:do\\s*not|don'?t|dont|never)\\s+(?:call|ring|phone|contact)\\b(?!\\s+(?:back|him|her|them|our|my|the)\\b)[^.,?!|]{0,30}\\b(?:again|any\\s*more|anymore|ever)\\b`, 'i'),
  new RegExp(`\\b${EVER_HIN}\\b${GAP}{0,30}\\b${CALL}\\b${GAP}{0,24}\\b(?:zaroorat|zarurat|jaroorat|jarurat|zaruri|zaroori)\\s+${NAHI}\\b|\\b${CALL}\\b${GAP}{0,24}\\b${EVER_HIN}\\b${GAP}{0,16}\\b(?:zaroorat|zarurat|jaroorat|jarurat|zaruri|zaroori)\\s+${NAHI}\\b|\\b${EVER_HIN}\\b${GAP}{0,30}\\b${CALL}\\b${GAP}{0,16}\\bkoi\\s+(?:zaroorat|zarurat|jaroorat|jarurat)\\s+${NAHI}\\b`, 'i'),
  new RegExp(`\\b(?:aapk[aie]|tumhar[aie]|in\\s+logon\\s+k[aie]|company\\s+k[aie])\\s+(?:koi\\s+)?${CALL}\\s+${NAHI}\\s+(?:len[aie]|uthan[aie]|sunn[aie])\\b|\\b${CALL}\\s+${NAHI}\\s+(?:len[aie]|uthan[aie]|sunn[aie])\\s+(?:hai\\s+)?(?:mujhe|humein|hume|aapk[aie]|tumhar[aie])\\b`, 'i'), // "mujhe aapka phone nahi uthana"
  new RegExp(`\\bbaad\\s+me(?:in)?\\s+bhi\\s+${NAHI}\\b[^.?!|]{0,20}\\b${CALL}\\s+mat\\b`, 'i'), // "not now and not later either"
  // the whole reply is "you need not call": with nothing else said, no reason is given
  new RegExp(`^[\\s,]*(?:(?:nahi|nahin|no|ji|please|aapko|aap|mujhe|dobara|ab|koi)[\\s,]+)*${CALL}\\s+karne\\s+ki\\s+(?:koi\\s+)?(?:zaroorat|zarurat|jaroorat|jarurat)\\s+${NAHI}(?:\\s+hai)?[\\s.!]*$`, 'i'),
  new RegExp(`\\b${CALL}\\b${GAP}{0,16}\\bmat\\s+(?:uthwao|karwao|lagwao)\\b`, 'i'),
  new RegExp(`(?:${HENCE_HI}|कभी)${GAP}{0,30}${CALL_HI}${GAP}{0,24}(?:ज़रूरत|जरूरत|आवश्यकता)\\s+${NAHI_HI}|${CALL_HI}${GAP}{0,24}(?:${HENCE_HI}|कभी)${GAP}{0,16}(?:ज़रूरत|जरूरत|आवश्यकता)\\s+${NAHI_HI}`),
  new RegExp(`(?:आपका|आपकी|आपके)\\s+(?:कोई\\s+)?${CALL_HI}\\s+${NAHI_HI}\\s+(?:लेना|लेनी|लेने|उठाना|उठानी)`),
];
// ... and by families of words rather than sentences: a word for calling (or "your company", "you people") in the same
// reply as a right that is denied, a permission never given, a threat to complain, "nothing to do with you".
const CALL_OR_YOU = new RegExp(`\\b(?:${NET_CALL}|${CALL}|calls)\\b|${NET_CALL_HI}|${CALL_HI}`, 'i');
const YOU_LOT = /\b(?:you\s+people|you\s+guys|your\s+company|aap\s*(?:ki|ke)\s+company|aap\s+log|tum\s+log|tumhari\s+company)\b|आप\s+लोग|आपकी\s+कंपनी/i;
const FAMILIES = [
  /\b(?:never|did\s*n[o']?t|didnt|not|without|no|nahi|nahin|bina|kisne)\b[^.?!|]{0,24}\b(?:permission|consent|ijaa?zat|anumati|sehmati|sahmati|authori[sz]ed?|allowed)\b|\b(?:permission|consent|ijaa?zat|anumati|sehmati|sahmati)\s+(?:nahi|nahin|nhi|kisne|kab)\b|(?:अनुमति|इजाजत|इजाज़त|परमिशन|सहमति)\s+(?:नहीं|किसने|कब)/i,
  /\b(?:trai|dnd|police|thana|fir|consumer\s+(?:court|forum)|court|cyber|vakil|lawyer|advocate|legal|case|sue|harass\w*|pareshan|complain(?:t|ts|ing)?|shikayat|report)\b[^.?!|]{0,40}\b(?:karunga|karungi|kar\s+d\w+|karna\s+pad\w*|will|'ll|going\s+to|jaunga|jaungi|against|bhej\w*|file|lodge)\b|\b(?:will|'ll|going\s+to|have\s+to)\s+(?:[a-z]+\s+){0,3}?(?:complain|report|sue|block|police|trai|court|case)\b|(?:ट्राई|पुलिस|थाने|कोर्ट|कंप्लेंट|कम्प्लेंट|शिकायत|रिपोर्ट|केस|वकील|परेशान)/i,
  /\blena\s+dena\s+(?:nahi|nahin|nhi)\b|\bnothing\s+to\s+do\s+with\s+(?:you|your)\b|\b(?:wasting|waste)\s+(?:of\s+)?(?:my|your|both)\b|\b(?:last|final)\s+(?:warning|chance)\b|\bfor\s+the\s+last\s+time\b|\b(?:aakhri|akhri|antim)\s+(?:baar|bar|warning)\b|\bpeecha\b|\bchain\s+se\b|\bmaine\s+mana\s+(?:kiya|kar)\b|\bmana\s+kiya\s+(?:hai|tha)\s+na\b|लेना\s+देना\s+नहीं|आखिरी\s+बार|पीछा/i,
];
// A sentence read by its parts, in whatever order they come. Each part is a short list; none is a phrase.
//   off      my number / my name + a word for taking it away
//   never    a word for "never again" or "not at all" + a "no" + calling, or just "karna" with nothing else named
//   ended    calling + a word for ending
//   regional calling + the "don't" of the language, in its own script or in Latin letters
//   fed up   wanting peace, "enough is enough", blocking the caller, wanting nothing to do with the company
const MY_ID = /\b(?:my|our|mera|meri|mere|hamara|hamare|humara|mhara|maro|mane)\s+(?:[a-z]+\s+){0,2}?(?:number|nambar|naam|name|contact|details?)\b|\b(?:number|nambar|naam|name)\s+mera\b|(?:मेरा|मेरे|मेरी|हमारा|माझा)\s+(?:[\u0900-\u097F]+\s+){0,2}?(?:नंबर|नम्बर|नाम|कॉन्टैक्ट)|\b(?:number|nambar|naam|name)\b[^.?!|]{0,16}\blist\b|\blist\b[^.?!|]{0,24}\b(?:number|nambar|naam|name)\b/i;
const OFF_WORD = /\b(?:out|off|erased?|strike|struck|scratch|cut|remove[ds]?|removing|delete[ds]?|scrap|wipe[ds]?|clear|forget|kaa?t(?:a|o|ein|iye|na)?|nika+l\w*|hata\w*|mita\w*|uda\s*(?:do|dijiye|dena)|saaf|mitwa\w*|hatwa\w*)\b|रिमूव|डिलीट|हटा|हटवा|मिटा|काट|निकाल|साफ/i;
const OFF_ELSE = /\b(?:order|item|bill|invoice|cart|slot|appointment|booking|wait(?:ing)?|form|address|e-?mail\s+(?:id|address)|speaker|plate|slot|deed|partnership|property|registry|agreement|aadhaa?r|pan|policy|ration|school|admission|certificate|passbook|cheque|gst|return|nomin\w+|spelling|note|likh\w*|add|save|update|change|wrong|galat|purana|old|naya|new|sahi|correct)\b|\bout\s+of\b|ऑर्डर|फॉर्म|आधार|पैन|नया|पुराना|गलत(?!ी)|लिख|जोड़/i;
const NEVER_WORD = /\b(?:kabhi|dobara|dubara|dobaara|again|ever|never|forever|for\s+good|hamesha\s+ke\s+liye|zindagi\s*(?:bhar|mein|me)|aaj\s+ke\s+baad|aage\s+se|bilkul|agle\s+(?:saal|mahine)|either|parso|next\s+time)\b|कभी|दोबारा|दुबारा|हमेशा\s+के\s+लिए|आज\s+के\s+बाद|बिल्कुल|बिलकुल|परत/i;
const NO_WORD = new RegExp(`\\b(?:mat|na|nako|naka|nakko|${NAHI}|do\\s*not|don'?t|dont|never|no|stop)\\b|(?<!${HI})(?:मत|न|ना|नको|नका|${NAHI_HI})${HI_END}`, 'i');
const RING = new RegExp(`\\b(?:${NET_CALL}|${CALL}|dial(?:led|ling)?|ghanti|sampark)\\b|${NET_CALL_HI}|${CALL_HI}|घंटी`, 'i');
const BARE_DONT = /\bmat\s+(?:kar(?:na|o|iye|iyega|ein)|kij\w+|kiya\s+kar\w*|milana)\b|मत\s+(?:कर|कीजि|किया\s+कर)/i; // "kabhi mat karna": on a phone call, with nothing else named
const NAMED_THING = /\b(?:cancel|deliver\w*|order|payment|paise|paisa|tension|chinta|fikar|worry|bhool\w*|miss|late|der|jaldi|bharosa|kaam|galti|aisa|aise|share|whatsapp|message|email|video|test|gaadi|drive|jhooth|cheating|lapar\w*|band|start|shuru|refund|charge|kharid\w*|use|open|click)\b|कैंसिल|ऑर्डर|पेमेंट|चिंता|टेंशन|ऐसा|काम|गलती|शेयर/i;
const NOT_REFUSED = new RegExp(`\\b${NAHI}\\s+(?:${NO_CALL_CAME})|\\b(?:called|came|received|rang|reached|picked|answered|aaya|aayi|mila|mili|laga|lagi|uthaya|uthate|uthata)\\b|(?:आया|आई|मिला|मिली|लगा|लगी|उठाया|उठाते)`, 'i');
const END_WORD = /\b(?:end|ends|ended|over|finish|khatam|khatm|bandh?|stop|stopped)\b|खत्म|बंद|बन्द/i;
const CALLING_THING = /\b(?:calling|calls|call\s+karna|phone\s+karna|call\s+aana|phone\s+aana|ye\s+(?:call|phone)|this\s+call(?:ing)?|(?:aapk[ie]|tumhar[ie])\s+calls?)\b|(?:कॉल|फोन|फ़ोन)\s+(?:करना|आना)/i;
const REGIONAL = /\b(?:phone|call|fon)\s+(?:\w+\s+)?(?:pann?\w*(?:theenga|theengo|dheenga|adheenga|athinga|adinga|aadha|atha|adhe|athe)|pann?a?\s+vend[ao]m?|vend[ao]m|vend[ae]|ch(?:e|ey|eyy)\w*(?:kandi|oddu|odd?hu|vaddu|akandi|aku)|vaddu|voddu|m(?:a|aa)d(?:a|u)?b(?:e|ee|ay)?d[ai]\w*|bed[ai]|karsh?o\s+nah\w*|na\s+(?:kart\w+|karsh?o|kari\w*|kare?yo|karya|kariyo)|kar(?:u|oo|un)\s+nak\w+|kor(?:ben|be|o|io|ish|isna)\s*na|nakko)\b|\bvilik(?:k)?(?:aruth\w*|anda|alle)\b|(?:फोन|फ़ोन|कॉल)\s+(?:[\u0900-\u097F]+\s+)?(?:करू|करु)\s+नक[ाो]|(?:போன்|ஃபோன்|கால்|அழை)[\s\S]{0,24}(?:வேண்டாம்|பண்ணாதீங்க|பண்ணாதே|செய்யாதீர்கள்|வேணாம்|க்காதீர்கள்)|(?:ఫోన్|కాల్)[\s\S]{0,24}(?:చేయకండి|చెయ్యకండి|చేయొద్దు|చెయ్యొద్దు|వద్దు|చేయవద్దు)|(?:ಫೋನ್|ಕಾಲ್|ಕರೆ)[\s\S]{0,24}(?:ಮಾಡಬೇಡಿ|ಮಾಡ್ಬೇಡಿ|ಬೇಡ)|(?:ફોન|કૉલ|કોલ)[\s\S]{0,24}(?:ના\s+કર|ન\s+કર|નહીં|નહિ)|(?:ফোন|কল)[\s\S]{0,24}(?:করবেন\s+না|করো\s+না|করবে\s+না|চাই\s+না)|(?:ਫ਼ੋਨ|ਫੋਨ|ਕਾਲ)[\s\S]{0,24}(?:ਨਾ\s+ਕਰ|ਨਹੀਂ)|(?:ഫോൺ|കോൾ|വിളി)[\s\S]{0,24}(?:ക്കരുത്|രുത്|വേണ്ട|ക്കണ്ട)/i;
const FED_UP = new RegExp([
  '\\b(?:one\\s+more|another)\\s+(?:phone\\s+)?call\\s+(?:and|from\\s+you|or)\\b', '\\bek\\s+(?:bhi\\s+)?(?:aur\\s+)?(?:call|phone)\\s+(?:aur\\s+)?(?:aaya|kiya|aayi)\\s+(?:to|toh)\\b', '\\b(?:last|final|aakhri|aakhiri|akhri)\\s+(?:call|phone)\\b[^.?!|]{0,16}\\b(?:hona|honi|chahiye|samjho|should)\\b', '\\bmy\\s+(?:lawyer|advocate)\\s+will\\b', '\\b(?:gaali|gaaliyan)\\b', 'एक\\s+(?:भी\\s+)?और\\s+(?:कॉल|फोन)[^.?!|\\u0964]{0,12}तो', 'आखिरी\\s+(?:कॉल|फोन)[^.?!|\\u0964]{0,12}(?:होना|चाहिए|समझो)',
  '\\b(?:leave|let)\\s+(?:me|us)\\s+(?:live\\s+|be\\s+|sleep\\s+)?in\\s+peace\\b', '\\b(?:chain|shanti|shaanti|sukoon|aaram)\\s+se\\s+(?:jeene|rehne|rahne|sone|baithne)\\b', '\\bjeena\\s+(?:haraam|haram|mushkil)\\b', '\\bjaan\\s+chh?od', '\\bpeecha\\b', '\\bakela\\s+chh?od\\s+(?:do|dijiye|de)\\b', '\\bghanti\\s+bandh?\\s+kar', '\\bab\\s+(?:(?:call|phone)\\s+)?nahi\\s+utha(?:unga|ungi|enge)\\b', '\\bbaksh\\s+d', '\\bmukti\\s+d', '\\bchh?od\\s+(?:do|dijiye)\\s+(?:mujhe|hum\\w*|mera)\\b', '\\bleave\\s+(?:me|us)\\s+alone\\b',
  '\\benough\\s+is\\s+enough\\b', '\\bbas\\s+(?:ab\\s+)?bahut\\s+ho\\s+gaya\\b', '\\btauba\\b', '\\b(?:kitni|how\\s+many)\\s+(?:baar|times)\\b[^.?!|]{0,30}\\b(?:bol\\w*|kah\\w*|mana|say|tell|refuse)\\b',
  '\\bblock(?:ing|ed)?\\s+(?:you|your|this|the)\\b[^.?!|]{0,12}\\b(?:number|company|calls?)\\b', '\\b(?:number|ye|aapko|tumko)\\s+block\\s+kar',
  '\\b(?:never|not)\\s+(?:ever\\s+)?(?:going\\s+to\\s+)?(?:buy|deal|do\\s+business|shop)\\b[^.?!|]{0,24}\\b(?:you|your)\\b', '\\bdone\\s+with\\s+(?:you|your)\\b', '\\b(?:zindagi|jindagi)\\s*(?:bhar|mein|me|se)\\b[^.?!|]{0,30}\\b(?:nahi|nahin|nikal|mat)\\b', '\\bkoi\\s+(?:matlab|vaa?sta|waa?sta|rishta|sambandh|lena\\s+dena)\\s+(?:nahi|nahin)\\b', '\\brishta\\b[^.?!|]{0,16}\\bkhatam\\b',
  '\\bkisi\\s+aur\\s+ko\\s+(?:dhoo?ndo|pakdo|dhundho|pareshan|call|phone)\\b', '\\b(?:time|samay)\\s+(?:waste|barbaad|kharab)\\b|\\bwast(?:e|ing)\\s+(?:your|my)\\s+time\\b|\\bsave\\s+your\\s+time\\b',
  '\\bsharm\\s+(?:nahi|nahin|karo|aani)\\b|\\binsaniyat\\b', '\\b(?:change|badal\\w*)\\s+(?:my\\s+)?(?:number|sim)\\b[^.?!|]{0,24}\\b(?:because\\s+of\\s+you|tumhar\\w*|aapk\\w*)\\b|\\b(?:tumhar\\w*|aapk\\w*)\\s+(?:chakkar|wajah)\\b[^.?!|]{0,24}\\b(?:sim|number)\\b', '\\bforget\\s+(?:you\\s+)?(?:ever\\s+)?(?:had\\s+)?(?:me|this\\s+number|my\\s+number)\\b', '\\bphir\\b[^.?!|]{0,16}\\b(?:dekh\\s+l\\w+|gaali|bura\\s+hoga)\\b', '\\bawaa?z\\s+(?:dobara\\s+)?nahi\\s+sunn',
  '(?:चैन|शांति|सुकून)\\s+से\\s+(?:जीने|रहने|सोने)', 'जीना\\s+हराम', 'पीछा', 'छोड़\\s+(?:दो|दीजिए)\\s+(?:मुझे|हमें)', 'बस\\s+(?:अब\\s+)?बहुत\\s+हो\\s+गया', 'ब्लॉक\\s+कर', '(?:जिंदगी|ज़िंदगी)\\s+भर[^.?!|\\u0964]{0,30}नहीं', 'कोई\\s+(?:मतलब|वास्ता|रिश्ता|संबंध|लेना\\s+देना)\\s+नहीं', 'शर्म\\s+(?:नहीं|करो|आनी)|कुछ\\s+तो\\s+शर्म', 'पागल\\s+कर', 'थाने\\s+में', 'नंबर\\s+बदल[^.?!|\\u0964]{0,20}(?:तुम्हारी|आपकी)',
].join('|'), 'i');
// The unmistakable ones, read on the words as they were said.
const fedUp = (text) => REGIONAL.test(text) || (FED_UP.test(text) && !ALONE_A_WHILE.test(text));
const SOMETHING_ELSE = /\b(?:sms|whats\s*app|e-?mails?|messages?)\b[^.?!|]{0,30}\bcalls?\s+(?:are|is|me|hi|kar)\b|\bcalls?\s+(?:are|is)\s+(?:fine|ok|okay|welcome)\b|\b(?:number|nambar|sim)\b[^.?!|]{0,30}\bbandh?\s+(?:ho|hai|tha|pada)\b|\b(?:never|not|do\s*not|don'?t)\s+(?:ask|share|demand|maang)\w*\b|\bcalling\s+(?:it|this|that)\s+an?\b/i;
// ... and the rest on what is left once the harmless wordings have been taken out.
const partsNet = (text) => !SOMETHING_ELSE.test(text) && clausesOf(text).some((c) => {
  if (MY_ID.test(c) && OFF_WORD.test(c) && !OFF_ELSE.test(c) && !asks(c) && !/\b(?:kahan|kaha|kidhar|kisne|where|who)\b|कहाँ|कहां|किसने/i.test(c) && !PARTS.keep.test(c) && !/\b(?:hat|mit|delete|remove|cut)\w*\s+(?:ho\s+)?ga(?:ya|yi)\b/i.test(c)) return true;
  if (NEVER_WORD.test(c) && NO_WORD.test(c) && !NOT_REFUSED.test(c) && ((RING.test(c) && !asks(c)) || (BARE_DONT.test(c) && !NAMED_THING.test(c)))) return true;
  return CALLING_THING.test(c) && END_WORD.test(c) && !NOT_REFUSED.test(c) && !new RegExp(`\\b${NAHI}\\b|\\bnot\\b|\\bdon'?t\\b`, 'i').test(c) && !/\b(?:when|kab)\b/i.test(c);
});
const familyNet = (text) => (CALL_OR_YOU.test(text) || YOU_LOT.test(text)) && FAMILIES.some((re) => re.test(text)) && !asks(text) && !FAMILY_ELSE.test(text);
// The same words about something else: a payment, a delivery, "I got your permission slip", "report bhej do".
const FAMILY_ELSE = /\b(?:medical|lab|blood|test|school|progress|project|credit)\s+report\b|\breport\s+(?:bhej|kab|ready|aa|mil|le|collect)\w*|\b(?:court|police)\s+(?:road|station|chowk|colony|line|lines|ke\s+(?:paas|saamne))\b|\b(?:suitcase|in\s+case|case\s+(?:number|no|file|hearing|kab|ki\s+date))\b|रिपोर्ट\s+(?:भेज|कब|मिल|आ)/i;
const EXPLAINED = /\b(?:i(?:'ll|\s+will|\s+shall|\s+have|'ve)|we(?:'ll|\s+will))\s+(?:pay|call|come|send|visit|do|be|already|clear|transfer|deposit|confirm|book|let|contact|reach|manage|paid|done|sent|booked|cleared)\b|\b(?:already\s+(?:paid|done|sent|booked|cleared|sorted)|paid|sorted)\b|\b(?:main|mai|hum)\s+(?:khud\s+|hi\s+|kal\s+|aaj\s+)*(?:aa|bhej|kar|de|bata|call|pay|dekh)\w*\s*(?:\w*(?:unga|ungi|oonga|oongi|enge))\b|\b(?:ho\s+ga(?:ya|yi)|kar\s+di(?:ya|ye)|bhej\s+di(?:ya|ye)|mil\s+ga(?:ya|yi))\b|(?:हो\s+गया|कर\s+दिया|भेज\s+दिया|मिल\s+गया|मैं\s+(?:खुद\s+)?(?:आ|कर|भेज|दे)\S*(?:ऊंगा|ऊँगा|ूंगा|ूँगा|ूंगी))/i;
const lastNet = (text) => !EXPLAINED.test(text) && (text.match(/[^.?!|\u0964\u0965\n]+[.?!|\u0964\u0965]*/g) || []).some((s) => !asks(s) && LAST_NET.some((re) => re.test(s)));

const cut = (text, list) => list.reduce((t, re) => t.replace(re, ' , '), text);
// Speech-to-text writes the same word in more than one way: a typographic apostrophe in "don’t", "fone", कॉल
// spelled with two signs (काॅल), चाहिये beside चाहिए. They are made one before anything is read.
const plain = (text) => String(text || '').replace(/[\u2018\u2019\u02BC\u0060\u00B4]/g, "'").replace(/\u093E\u0945/g, '\u0949').replace(/चाहिये/g, 'चाहिए').replace(/\bfone\b/gi, 'phone').replace(/[ \t\u00a0]{2,}/g, ' ');
// -> 'yes' | 'maybe' | 'time' | null, for one thing the person said
function heard(utterance) {
  const said = plain(utterance).replace(NOT_SAID, ' ');
  return decide(said) || (lastNet(said) || fedUp(said) || (!EXPLAINED.test(said) && (familyNet(said) || partsNet(cut(said, HARMLESS)))) ? 'maybe' : null);
}
// "GST number hatwana hai", "PAN se mobile number hatana hai": a job for the office, in the words of "take my number off".
// Left standing: "list se mera naam hata do" and everything where no record is named beside the number.
const RECORD = '(?:gst(?:in)?|g\\s*s\\s*t|pan(?:\\s+card)?|tan|aad?ha+r(?:\\s+card)?|udyam|udyog|msme|registration|licen[cs]e|fssai|iec|din|uan|epf|pf|esic|portal|income\\s+tax|traces|bank|account|khata|khate|passbook|digilocker|voter|ration|passport|vehicle|gaa?di|policy|order|invoice|bill|token|jeeyesti|jeesti|jiesti|jiesati|pain|pein|aadhar|portl|baink|khaate)';
const RECORD_NUMBER = [
  new RegExp(`\\b${RECORD}\\s+(?:(?:ka|ki|ke|wala|waala|se|mein|me|from|in)\\s+)?(?:(?:mera|meri|apna|hamara|purana|old|my|our|the|registered)\\s+)?(?:(?:phone|mobile)\\s+)?(?:number|nambar)\\b[^.,?!|\\u0964]{0,40}\\b(?:hata|hatwa|nika+l|kaa?t|cancel|delete|remove|band|surrender)\\w*`, 'gi'),
  new RegExp(`\\b(?:remove|delete|cancel|surrender)\\s+(?:my|our|the)?\\s*${RECORD}\\s+(?:number|registration)\\b|\\b(?:remove|delete)\\s+(?:my|our|the|this)\\s+(?:(?:phone|mobile)\\s+)?number\\s+from\\s+(?:my\\s+|the\\s+)?${RECORD}\\b`, 'gi'),
  new RegExp(`\\b(?:number|nambar)\\s+(?:hata|hatwa|nika+l|kaa?t|cancel|delete|remove)\\w*[^.,?!|\\u0964]{0,16}\\b${RECORD}\\s+(?:se|mein|me|from)\\b`, 'gi'),
  new RegExp(`(?:नंबर|नम्बर|number)\\s+(?:हटा|हटवा|निकाल|काट|कैंसिल|डिलीट|cancel|delete|remove)${HI}*[^.,?!|\\u0964]{0,16}(?:GST|जीएसटी|PAN|पैन|आधार|Aadhaar|पोर्टल|portal|बैंक|bank|खाते|अकाउंट)${HI}*\\s+(?:से|में|मे)`, 'gi'),
  new RegExp(`(?:जीएसटी|जी\\s*एस\\s*टी|GST|जीएसटीआईएन|PAN|पैन|TAN|आधार|Aadhaar|उद्यम|लाइसेंस|रजिस्ट्रेशन|पोर्टल|बैंक|खाते|अकाउंट|पासपोर्ट|गाड़ी)${HI}*\\s+(?:(?:का|की|के|वाला|से|में)\\s+)?(?:(?:मेरा|अपना|हमारा|पुराना)\\s+)?(?:(?:फोन|फ़ोन|मोबाइल|mobile|phone)\\s+)?(?:नंबर|नम्बर|number)[^.,?!|\\u0964]{0,40}?(?:हटा|हटवा|निकाल|निकलवा|काट|कैंसिल|डिलीट|cancel|delete|remove|बंद)${HI}*`, 'gi'),
];
function decide(said) {
  let u = cut(cut(said, HARMLESS), RECORD_NUMBER);
  if (!u.replace(/[\s,]+/g, '')) return null;
  let check = false; // something a person should look at, whatever else is found
  for (const list of [[STOP_WONDER], NUMBER_OFF]) {
    const without = cut(u, list);
    if (without === u) continue;
    if (list === NUMBER_OFF && !NEW_NUMBER.test(u)) return 'yes';
    u = without; check = true;
  }
  if (REST_IS_FINE.test(u)) { // one kind of call is refused and the rest are welcome: for a person
    const less = cut(u, ONE_KIND);
    if (less !== u) { u = less; check = true; }
  }
  if (HARD.some((re) => re.test(u))) return 'yes';
  if (STOP_THIS.some((re) => re.test(u))) { if (!CARRY_ON.test(u)) return 'yes'; check = true; }
  if (OPT_OUT.test(u) && !OPT_OUT_DENIED.test(u)) return 'yes';
  if (CONSENT_BACK.test(u)) { // its own clause decides: "consent wapas le raha hoon, ab call nahi aani chahiye"
    if ((u.match(/[^.,?!|;\u0964]+[?]?/g) || []).some((c) => CONSENT_BACK.test(c) && !CONSENT_ELSE.test(c))) return 'yes';
    check = true;
  }
  if (DND_WORD.test(u)) {
    if (!DND_PHONE.test(u)) return 'yes';
    u = u.replace(/\bdo\s+not\s+disturb\b/gi, ' '); // the phone's setting, not a request: "do not disturb" must not be read again below
  }
  // "Not now": another time is asked for ("shaam ko karna"), the person is busy ("meeting mein hoon"), or the
  // "now" stands with the "don't call" ("abhi call mat karo"). A "now" anywhere else in the reply ("abhi main gaadi
  // mein hoon, call mat karo") does not decide it: nothing is blocked, and a person hears which was meant.
  const when = u.replace(NOW_IS_TOLD, ' ');
  const nowSaid = NOW_CUE.test(when);
  const another = BUSY_CUE.test(u) || LATER_CUE.test(u) || NOT_NOW.test(when);
  const notNow = nowSaid || another;
  if (ALONE.test(u) && !notNow && !ALONE_A_WHILE.test(u)) return 'yes';
  if (THIS_NUMBER.some((re) => re.test(u)) && (OTHER_NUMBER.test(u) || !notNow)) return AT_HOURS.test(u) ? 'time' : 'yes'; // "don't call on this number after six"
  const sentences = u.match(/[^.?!|\u0964\u0965\n]+[.?!|\u0964\u0965]*/g) || [];
  if (!notNow && sentences.some(coolSaid)) return 'yes';
  // "Not interested?" as a question — said in surprise, or a full stop heard as a question mark. A person listens,
  // unless the reply goes on to say they are interested.
  if (!notNow && COOL.some((re) => re.test(u)) && !STILL_KEEN.test(COOL.reduce((t, re) => t.replace(re, ' '), u))) check = true;
  // "Abhi nahi, baad mein. Waise bhi phone mat kar": the "not now" is one sentence and the "don't call" another.
  // Which of the two is meant is for a person to hear, so the dialer does not ring again on its own.
  const later = (s) => NOW_CUE.test(s) || BUSY_CUE.test(s) || LATER_CUE.test(s);
  if (notNow && sentences.length > 1 && sentences.some((s) => !later(s) && SOFT.some((re) => re.test(s)))) check = true;
  if (nowSaid && !another && SOFT.some((re) => re.test(u))) check = true;
  // "I am always busy, do not call me": busy is not "later". Only a "now" or another time makes it one.
  if (BUSY_CUE.test(u) && !nowSaid && !LATER_CUE.test(u) && !NOT_NOW.test(when) && SOFT.some((re) => re.test(u))) check = true;
  let flag = null, rest = u;
  // "Kal call mat karna, parso call karna", "don't call me this month, call me next month": a day or a stretch of
  // time is ruled out and a later one is asked for. The dialer would try again within a day, so a person sets the time.
  if (notNow && (FAR_OFF.test(u) || HABIT.test(u)) && SOFT.some((re) => re.test(u)) && SCOPED.some(([kind, re]) => kind === 'time' && u.replace(re, ' ') !== u)) flag = 'time';
  if (!notNow && SOFT.some((re) => re.test(u))) {
    let someoneElse = false;
    for (const [kind, re] of SCOPED) {
      const less = rest.replace(re, ' , ');
      if (less === rest) continue;
      rest = less;
      if (kind === 'time') flag = 'time'; else someoneElse = true;
    }
    if (SOFT.some((re) => re.test(rest))) return SELF_CALL.test(u) || ONCE_IS_FINE.test(u) || NAMED.test(u) ? 'maybe' : 'yes'; // a plain "don't call" is left once the limited ones are set aside
    if (!flag && someoneElse && !ME_INSTEAD.test(u)) flag = 'maybe';
  }
  // "…, mat karo" as a clause of its own, in a reply that is about the call: "kyon baar baar call karte ho, mat karo"
  const clauses = (p) => p.split(/,|\s+(?:aur|and)\s+|\s+और\s+/);
  const parts = sentences.map((s) => s.replace(/[.?!|\u0964\u0965]+$/, ''));
  if (parts.some((p) => BARE.some((re) => re.test(p)) || clauses(p).some((c) => BARE_CLAUSE.some((re) => re.test(c))))) return 'yes';
  if (!notNow && CALL_SAID.test(u) && parts.some((p) => clauses(p).slice(1).some((c) => BARE.some((re) => re.test(c))))) return 'yes';
  if (flag) return flag;
  if (ONLY_WHEN.test(u) || ONLY_THEN.test(u)) return 'time';
  return check || MAYBE.some((re) => re.test(u)) || (SELF_CALL.test(u) && DONT_YOU.test(u)) || (!another && !(nowSaid && EXPLAINED.test(u)) && mayMean(rest)) ? 'maybe' : null;
}

// The assistant is told to confirm "your number will not be called again" when someone opts out. If it said so,
// the person was promised — so it is honoured even when their own words were missed. It counts only as a promise
// by the caller itself, about calling this person or this number, with nothing attached: no condition ("once you
// pay", "payment ho gaya to", "jab tak report nahi aati"), no time limit ("this week", "is mahine", "kal tak"), no
// other subject ("the doctor will not call you") and no single matter ("about this invoice"). A sentence that
// fails one of these is not a promise, and blocks nothing. Neither does a question ("shall I remove your number?"),
// "I cannot promise that ...", or "not again and again". And since no list of conditions is ever complete, a
// sentence that says more than the promise and a word of acknowledgement ("upon receipt of the instalment you
// will not be called again") blocks nothing either: it is put in front of a person.
const PROMISED = [
  /\b(?:we|i)(?:'ll|\s+will|\s+shall|\s+am\s+going\s+to|\s+are\s+going\s+to)\s+(?:stop|cease|quit)\s+(?:calling|contacting|phoning|disturbing|bothering)\s+(?:you|this\s+number|your\s+number)\b/i, // "okay sir, we will stop calling you"
  /\bnumber\b[^.?!|]{0,40}\b(?:will\s+not|won'?t|wont|will\s+no\s+longer|will\s+never)\s+be\s+(?:called|contacted|dialled|dialed)\b/i,
  /\b(?:will\s+not|won'?t|wont|will\s+never)\s+(?:call|contact)\s+(?:this|your|the)\s+number\b/i,
  /^(?=.*\b(?:you|your|number|name|details)\b).*\b(?:removed?|removing|taken?|taking|deleted?)\b[^.?!|]{0,40}\b(?:calling\s+list|call\s+list|contact\s+list|our\s+list)\b(?!\s+of\b)/i,
  /\b(?:will\s+not|won'?t|wont|will\s+never|shall\s+not|will\s+no\s+longer|not\s+going\s+to|never)\s+(?:be\s+)?(?:call(?:ing)?|contact(?:ing)?|disturb(?:ing)?|bother(?:ing)?|trouble|ring(?:ing)?)\s+you\b[^.?!|]{0,20}\b(?:again|any\s*more|anymore|in\s+(?:the\s+)?future|from\s+now|henceforth|further|ever)\b/i,
  /\byou\s+(?:will\s+not|won'?t|wont|will\s+never|will\s+no\s+longer)\s+be\s+(?:called|contacted|disturbed|bothered)\b[^.?!|]{0,10}\b(?:again|any\s*more|anymore|in\s+(?:the\s+)?future|further)\b/i,
  /\byou\s+(?:will\s+not|won'?t|wont|will\s+never|will\s+no\s+longer)\s+(?:receive|get|be\s+getting|be\s+receiving)\b[^.?!|]{0,20}\bcalls?\b[^.?!|]{0,15}\b(?:from\s+us|from\s+our|again|any\s*more|anymore)\b/i,
  /\bno\s+more\s+calls?\s+from\s+(?:us\b|(?:our|my)\s+(?:side|end|team|company)\b)/i,
  /\b(?:nobody|no\s*one)\b[^.?!|]{0,20}\b(?:calls?|will\s+call|contacts?|will\s+contact)\s+you\b[^.?!|]{0,10}\b(?:again|any\s*more|anymore)\b/i,
  /\b(?:make\s+sure|ensure)\b[^.?!|]{0,20}\byou\s+(?:are|will)\s+not\s+(?:be\s+)?(?:called|contacted|disturbed|bothered)\b[^.?!|]{0,10}\b(?:again|any\s*more|anymore|further)\b/i,
  /\bmark(?:ing|ed)?\s+(?:you|your\s+number|this\s+number)\s+as\s+(?:do[\s-]*not[\s-]*call|dnd)\b/i,
  /\b(?:added|adding|add|put|putting|placed|moved|moving)\s+(?:you|your\s+number|this\s+number)\b[^.?!|]{0,20}\b(?:do[\s-]*not[\s-]*call|dnd)\b/i,
  /\b(?:number|nambar)\b[^.?!|]{0,30}\b(?:call|phone)\s+(?:nahi|nahin|nhi)\s+(?:kiya\s+)?(?:jaa?y?ega|jaa?y?egi|karenge|karengi|aayega|aayegi|karunga|karungi|ki\s+jaa?y?egi)\b/i,
  /\b(?:number|nambar)\b[^.?!|]{0,30}\b(?:hata\s+(?:diya|denge|dete|deti|deta|dunga|dungi|doonga|doongi|di|rahe|rahi|raha)|list\s+se\s+hata)/i, // "aapka number hata diya hai", "main aapka number hata deti hoon"
  /\b(?:number|nambar)\b[^.?!|]{0,30}\b(?:do[\s-]*not[\s-]*call|dnd)\s+(?:list\s+)?(?:mein|me|par|pe)\s+(?:daal|dal|add|jod|rakh|laga)/i,
  /\b(?:aapko|aap\s+ko|aapke\s+paas|tumhe|tumko)\b[^.?!|]{0,30}\b(?:call|phone)\s+(?:nahi|nahin|nhi)\s+(?:kiya\s+)?(?:karenge|karengi|karunga|karungi|aayega|aayegi|aayenge|jaa?y?ega|jaa?y?egi|karega|karegi)\b/i,
  /\b(?:call|phone)\s+(?:nahi|nahin|nhi)\s+(?:kiya\s+)?(?:aayega|aayegi|aayenge|karenge|karengi|karunga|karungi|jaa?y?ega|jaa?y?egi)\s+(?:aapko|aap\s+ko|aapke\s+paas)\b/i,
  /\b(?:aapko|aap\s+ko)\b[^.?!|]{0,30}\b(?:pareshan|disturb)\s+(?:nahi|nahin|nhi)\s+(?:kiya\s+)?(?:karenge|karengi|karunga|karungi|jaa?y?ega)\b/i,
  /(?:नंबर|नम्बर)[^.?!|\u0964]{0,30}(?:कॉल|काल|फोन|फ़ोन)\s+नहीं\s+(?:किया\s+)?(?:जाएगा|जाएगी|जायेगा|करेंगे|करेंगी|आएगा|आएगी|की\s+जाएगी)/,
  /(?:नंबर|नम्बर)[^.?!|\u0964]{0,30}हटा\s+(?:दिया|देंगे|दी|रहे)/,
  /(?:आपको|आप\s+को)[^.?!|\u0964]{0,30}(?:कॉल|काल|फोन|फ़ोन)\s+नहीं\s+(?:किया\s+)?(?:करेंगे|करेंगी|करूंगा|करूँगा|करूंगी|आएगा|आएगी|आयेगा|जाएगा|जायेगा)/,
  /(?:आपको|आप\s+को)[^.?!|\u0964]{0,30}(?:परेशान|डिस्टर्ब|तंग)\s+नहीं\s+(?:किया\s+)?(?:करेंगे|करेंगी|करूंगा|करूँगा|करूंगी|जाएगा|जायेगा)/,
];
const PROMISE_IF = /\b(?:if|in\s+case|whenever|when\s+you|you\s+can|you\s+may|once|after(?!\s+(?:today|this(?:\s+call)?|now)\b(?!\s+(?:payment|week|month|order|date)))|until|till|unless|as\s+soon\s+as|provided|upon|the\s+moment|(?:as|so)\s+long\s+as|in\s+the\s+event|by\s+the\s+time|agar|yadi|jab|jaise\s+hi|tab\s+tak)\b|\b[a-z]{2,}te\s+hi\b|\b(?!(?:phone|telephone|line|landline)\b)[a-z]{2,}ne\s+(?:par|pe)\b|\b(?:pay|clear|settle|complete|finish|confirm|submit|deposit)\b[^.?!|]{0,30}\b(?:and|then)\s+(?:we|you|i)\b|\b(?:dijiye|do|dena|dijiyega|kijiye|lijiye|karo|dein)\s*,?\s+(?:phir|fir|uske\s+baad|tab)\b|\b[a-z]{2,}(?:enge|engi|oge|ogi|ega|egi)\s+(?:to|toh)\b|\b(?:should|were)\s+(?:the|your|you|it|this)\b|जैसे\s+ही|\b(?:ho\s+ga(?:ya|yi|ye)|ho\s+jaa?(?:ye|ega|egi)|kar\s+di(?:ya|ye)|kar\s+d(?:enge|oge|ete)|aa\s+ga(?:ya|yi)|mil\s+ga(?:ya|yi))\s+(?:to|toh)\b|\b(?:karne|hone|dene|aane|milne|bharne)\s+(?:par|pe)\b|(?<!\b(?:aaj|iske|is|ab|uske)\s)\bke\s+baad\b|अगर|यदि|जब\s+तक|तब\s+तक|(?<!(?:आज|इसके|इस|अब)\s)के\s+बाद|(?:हो\s+गया|हो\s+जाए|कर\s+दिया|करने\s+पर)\s+तो/i;
const PROMISE_ABOUT = /\b(?:about|regarding)\s+(?:it|this|that)\b|\b(?:about|regarding|for|on)\s+(?:this|that|the|your)\s+(?:invoice|bill|payment|order|appointment|booking|emi|loan|matter|reminder|visit|delivery|policy|offer)\b|\bis(?:ke)?\s+(?:[a-z]+\s+)?ke\s+(?:liye|baare|bare)\b|इस(?:के)?\s+(?:(?:बिल|पेमेंट|ऑर्डर|अपॉइंटमेंट)\s+)?के\s+(?:लिए|बारे)/i;
const PROMISE_LIMIT = /(?<!\b(?:ab|abhi|aaj)\s)\btak\b|\bse\s+pehle\b|\bbefore\b|\bfor\s+(?:the\s+)?(?:next|coming|following)\b|\b(?:ke\s+alawa|ke\s+siva|ke\s+sivay|ko\s+chhod\s*kar|except|other\s+than|apart\s+from)\b|(?<!(?:अब|अभी|आज)\s)तक(?![\u0900-\u097F])|से\s+पहले|के\s+अलावा|\b(?:tonight|this\s+(?:week|month|year|quarter|fortnight|weekend|season|cycle|evening|morning|afternoon)|for\s+(?:now|the\s+(?:time\s+being|moment)|today|a\s+(?:while|week|month|few\s+days)|\d+\s+(?:days?|weeks?|months?|hours?))|is\s+(?:mahine|maheene|hafte|saal|week|month)|(?:kal|parso|shaam|subah|raat|agle\s+(?:hafte|mahine))\s+tak)\b|इस\s+(?:महीने|हफ्ते|हफ़्ते|साल)|(?:कल|परसों|शाम|सुबह|रात)\s+तक/i;
const PROMISE_OTHER = /(?<!\b(?:our|my)\s)\b(?:the\s+)?(?:doctor|dr\.?|bank|team|manager|branch|agent|executive|officer|department|company|partner|courier|driver|rider|delivery\s+(?:boy|person|guy)|vendor|dealer|supplier|lender|insurer|hospital|clinic|lab|pharmacy|store|shop|office|staff|someone(?:\s+else)?|somebody(?:\s+else)?|they|he|she|sir|madam|ma'?am)\s+(?:sahab\s+|saheb\s+|ji\s+)?(?:will\s+not|won'?t|wont|will\s+never|is\s+not\s+going\s+to|are\s+not\s+going\s+to|would\s+not)\s+(?:be\s+)?(?:call|contact|ring|phone)|(?<!\b(?:hamari|humari|hamare|humare|meri)\s)\b(?:doctor|dr\.?|sir|madam|bank|team|manager|branch|agent|executive|officer|company|courier|partner|delivery\s+(?:boy|partner)|dukaan|shop|hospital|clinic|lab|staff|koi\s+aur|wo|woh|ve)\b(?:\s+(?:sahab|saheb|ji|wale|wala|wali|se\s+koi|ki\s+taraf\s+se))?\s+(?:(?:khud|bhi|to|ab)\s+)?(?:aapko|aap\s+ko)\b[^.?!|]{0,24}\b(?:call|phone)\s+(?:nahi|nahin|nhi)|(?<!(?:हमारी|हमारे|मेरी)\s)(?:डॉक्टर|डाक्टर|सर|मैडम|बैंक|टीम|मैनेजर|ब्रांच|कोई\s+और|वो|वे)(?:\s+(?:साहब|जी|से\s+कोई))?\s+(?:(?:खुद|भी|तो)\s+)?(?:आपको|आप\s+को)[^.?!|\u0964]{0,24}(?:कॉल|काल|फोन|फ़ोन)\s+नहीं/i;
const PROMISE_LATER = /\b(?:baad\s*(?:mein|me)|shaam|sham|subah|dopahar|raat|kal|parso|later|tomorrow|evening|morning|afternoon|next\s+(?:week|month)|\d{1,2}\s*(?:baje|pm|am))\b[^.?!|]{0,30}\b(?:karenge|karengi|karunga|karungi|call\s+back|will\s+call|call\s+you)\b|\b(?:will|shall)\s+call\s+(?:you\s+)?(?:back|later)\b/i;
const PROMISE_HOURS = /\b(?:before|until|till|after|during|between)\s+(?:\d|(?:the|your|my)\s+(?:morning|evening|afternoon|night|day|weekend|office|lunch|working|work|business|duty)|office|lunch|working|business)|\bat\s+night\b|\bin\s+the\s+(?:mornings?|evenings?|afternoons?|night|daytime)\b|\b(?:lunch|office|duty|school|dinner|namaz)\s+(?:time|hours?|ke\s+time|ke\s+waqt)\b|\b(?:chhutti|chutti|holiday)\s+(?:wale\s+|ke\s+)?din\b|\bon\s+(?:sundays?|saturdays?|weekends?|holidays?)\b|\b\d{1,2}\s*(?:baje|am|pm)\s+(?:se\s+pehle|ke\s+baad|tak)\b|\b(?:raat|subah|sunday|ravivar|itwar|chhutti)\b[^.?!|]{0,10}\b(?:ko|mein|ke\s+din)\b/i;
// A sentence that asks ("shall I remove your number?", "kya aapka number hata diya jaye?") or declines to promise.
const PROMISE_ASKED = /\?\s*$|^\s*(?:kya|क्या)\b|\s(?:kya|क्या)\s*$|\b(?:shall|should|can|may)\s+(?:i|we)\b|\b(?:do|would|did)\s+you\s+(?:want|like|wish|prefer|mean|say)\b|\bkya\s+(?:main|mai|hum|aap|aapka|aapko|aapke)\b/i;
const PROMISE_NOT = /\b(?:can\s*not|cannot|can'?t|unable\s+to|not\s+able\s+to|do\s*not|don'?t|won'?t|will\s+not)\s+(?:promise|guarantee|assure|confirm|say)\b|\b(?:not|never)\s+(?:saying|said|mean|meant)\b|\b(?:does\s*n[o']?t|does\s+not|did\s*n[o']?t|did\s+not)\s+(?:mean|say)\b|\bnahi\s+(?:keh|kah|bol)\s+rah\w+\b|\bno\s+(?:promise|guarantee)\b|\b(?:promise|guarantee|pakka|vaada|wada)\s+(?:nahi|nahin|nhi)\b/i;
// "I will not call you again and again", "baar baar call nahi karungi": fewer calls, not none.
const PROMISE_OFTEN = /\b(?:again\s+and\s+again|repeatedly|over\s+and\s+over|(?:so|too)\s+many\s+times|multiple\s+times|every\s+day|daily|(?:so|that|too)\s+often|baar\s+baar|bar\s+bar|roz\s+roz|har\s+roz|rozana|itni\s+baar)\b|बार\s+बार|रोज़?\s+रोज़?/i;
// Another number than the one that was rung: "hum aapke office ke number par dobara call nahi karenge".
const PROMISE_ELSEWHERE = /\b(?:office|ghar|home|landline|doosre|dusre|other|another|alternate|work)\s+(?:(?:ke|ka|wale)\s+)?(?:number|nambar|phone)\b/i;
// What a plain promise is made of: the promise, a word of acknowledgement or apology, a goodbye. A word from
// outside this list ("upon receipt ...", "... this quarter", "the collections desk ...") and the sentence is more
// than a promise. A name does not count ("Theek hai Ramesh ji, ..."): the assistant's sentences are written by the
// engine, so a capital letter inside a sentence marks one.
const PROMISE_WORDS = new Set((
  'a an the i we you he she it they me us my our your this that these those is are was were be been being am have has had do does did will would shall won don ll ve m re t s d to of in on at by for from with as and or but so too very just also not no never ever any some all more further again anymore now'
  + ' call calls called calling contact contacted contacting phone phones ring number numbers list lists dnd disturb disturbed bother bothered trouble troubled remove removed removing delete deleted deleting add added adding mark marked marking take taken taking took put putting placed moved off out receive get getting hear side end team company record records database system make made sure ensure nobody noone one stop stopped future henceforth hereafter going'
  + ' okay ok sure alright right fine noted understood understand got sorry apologise apologize apologies apology inconvenience thank thanks nice good great lovely goodbye bye care sir madam maam ma ji mr mrs ms miss dr shri smt problem worries worry course certainly definitely absolutely please kindly request requested asked wish per rest assured done completely fully hi hello well yes'
  + ' hai hain ho hoon hu hun tha thi ka ke ki ko se par pe mein me ne bhi hi to toh aur ya ab aage dobara dubara dobaara phir fir kabhi koi sab yeh ye woh wo is us hum main mai aap aapko aapka aapke aapki hamari hamara hamare humari humara humare humne hamne maine taraf apni apne apna'
  + ' nambar hata hataa diya diye di gaya gayi gaye denge dete deti deta dunga dungi doonga doongi daal dal jod rakh laga nahi nahin nhi aayega aayegi aayenge karenge karengi karunga karungi karega karegi kiya jayega jaega jayegi jaayega jaayegi pareshan tang rahe rahi raha'
  + ' theek thik haan han bilkul zaroor accha achha maaf kijiye kijiyega kshama dhanyavaad dhanyavad shukriya baat samajh namaste namaskar chinta mat kariye sahab'
).split(' '));
const NAME_FIRST = /^\s*[A-Z][a-z]+(?:\s+(?:ji|sir|madam|sahab|saheb))?\s*,/;
const moreThanAPromise = (s) => (s.match(/[A-Za-z]+/g) || []).some((w, i) => !PROMISE_WORDS.has(w.toLowerCase()) && !(/^[A-Z][a-z]+$/.test(w) && (i > 0 || NAME_FIRST.test(s))));
// Said in other words than the plain promise above ("your number has been removed", "hum call karna band kar denge",
// "you won't hear from us"), or with more around it: probably a promise, so a person looks at the call.
const PROMISE_LIKE = [
  /\b(?:your|this|the)\s+(?:phone\s+|mobile\s+)?number\s+(?:has\s+been|is|was|will\s+be|stands)\s+(?:now\s+|also\s+)?(?:removed|deleted|blocked|taken\s+(?:off|out|down)|opted\s+out|unsubscribed|marked)\b/i,
  /\b(?:taken|taking|take|removed|removing|deleted|deleting)\s+(?:down\s+|off\s+)?your\s+(?:phone\s+|mobile\s+)?number\b(?!\s+(?:down|for|and\s+(?:someone|we|our)))/i,
  /\b(?:opted\s+(?:you\s+)?out|unsubscribed)\b/i,
  /\b(?:marked|noted|listed|flagged|registered)\b[^.?!|]{0,20}\b(?:do[\s-]*not[\s-]*call|dnd|not\s+to\s+(?:be\s+)?call(?:ed)?)\b|\blast\s+call\s+(?:you\s+(?:will\s+|'ll\s+)?(?:get|receive)|from\s+us)\b|\b(?:you|this\s+number)\s+(?:should|must)\s+not\s+be\s+(?:called|contacted|disturbed)\b/i,
  new RegExp(`\\b(?:aapko|aap\\s+ko|dobara|aage\\s+se|ab|phir)\\b${GAP}{0,30}\\b(?:${CALL}|contact|disturb|sampark)\\s+(?:${NAHI}|na)\\s+(?!karn[aie]\\s+(?:pad|hog))(?:kar\\w+|kiya\\s+jaa?y?\\w*|hog[ai]|ho|aay?eg[ai])\\b|\\b(?:dobara|aage\\s+se|ab)\\s+(?:[a-z]+\\s+)?${NAHI}\\s+(?:karenge|karengi|karunga|karungi)\\s+${CALL}\\b`, 'i'),
  new RegExp(`(?:आपको|दोबारा|आगे\\s+से|फिर\\s+कभी|अब)[^.?!|\\u0964]{0,30}(?:${CALL_HI}|संपर्क|सम्पर्क)\\s+(?:नहीं|न|ना)\\s+(?:कर|आ|हो|कि)|(?:नंबर|नम्बर)[^.?!|\\u0964]{0,30}(?:हटा\\s+(?:रह|द)|(?:डू\\s+नॉट\\s+कॉल|डीएनडी)\\s+(?:लिस्ट\\s+)?में)`),
  /\b(?:stop|stopping|cease|end)\s+(?:all\s+|the\s+|these\s+|any\s+(?:more\s+)?)*(?:calls?|calling)\b(?!\s+(?:recording|forwarding))/i,
  /\b(?:not|won'?t|wont|never|no\s+longer)\s+hear\s+from\s+(?:us|me|our|this)\b/i,
  /\b(?:no\s+(?:one|body)|nobody)\b[^.?!|]{0,30}\b(?:will|shall)\s+(?:call|contact|disturb)\b/i,
  new RegExp(`\\b(?:calls?|calling|${CALL}\\s+(?:karna|lagana|aana))\\s+bandh?\\s+(?:kar|ho)\\s*(?:d\\w+|rah\\w+|ja\\w+|ga\\w+)\\b`, 'i'),
  new RegExp(`\\b(?:ab|${AGAIN})\\b${GAP}{0,30}\\b${CALL}\\s+${NAHI}\\s+(?:kiya\\s+)?(?:aay?eg[aei]|aayenge|lagay?enge|lagaunga|lagaungi|kar(?:enge|engi|unga|ungi|ega|egi)|jaa?y?eg[ai])\\b`, 'i'),
  new RegExp(`(?:${HENCE_HI}|कभी)${GAP}{0,30}${CALL_HI}\\s+${NAHI_HI}\\s+(?:किया\\s+)?(?:आएगा|आएगी|आयेगा|आयेगी|करेंगे|करेंगी|करूंगा|करूँगा|करूंगी|लगाएंगे|जाएगा|जायेगा)|${CALL_HI}\\s+(?:करना\\s+)?(?:बंद|बन्द)\\s+(?:कर|हो)\\s*(?:देंगे|दिया|दिए|जाएंगे|जाएगी|रहे)`),
];
// The same by parts: the last call, the do-not-call list, this number or name taken off, never ringing or bothering again.
const YOU_SAID = /\b(?:you|your|aap|aapko|aapka|aapke|aapki|aap\s+ko|tumhe|tumko|this\s+number|hum|hamari|we|our)\b|आप|हम/i;
const takenOff = (s) => /\b(?:number|nambar|naam|name)\b|नंबर|नम्बर|नाम/i.test(s) && (OFF_WORD.test(s) || /\bblock(?:ed|ing)?\b/i.test(s)) && !OFF_ELSE.test(s) && !/\b(?:check|confirm|share|give|bata\w*|note|sahi|galat)\b/i.test(s);
const promiseByParts = (s) => takenOff(s) || (YOU_SAID.test(s) && !SOMETHING_ELSE.test(s) && (
  /\b(?:last|final|aakhri|aakhiri|akhri|antim)\s+(?:call|phone)\b|(?:आखिरी|अंतिम)\s+(?:कॉल|फोन)/i.test(s)
  || /\bdo[\s-]*not[\s-]*call\b|\bdnd\b|डू\s+नॉट\s+कॉल|डीएनडी/i.test(s)
  || /\bnever\s+(?:be\s+|get\s+)?(?:called|rung|contacted|disturbed)\b/i.test(s)
  || (/\b(?:never|nobody|no\s*one|kabhi|dobara|dubara|ab|aage\s+se|again|after\s+this|hamesha)\b|कभी|दोबारा|अब|आगे\s+से/i.test(s) && (NO_WORD.test(s) || /\b(?:never|nobody|no\s*one|bandh?)\b/i.test(s)) && (RING.test(s) || /\b(?:rings?|tang|pareshan|disturb|trouble|bother)\b|परेशान|तंग/i.test(s)) && !NOT_REFUSED.test(s) && !/\bkarna\s+(?:pad|hog)/i.test(s))));
// Politeness around a promise says nothing about it.
const PLEASANT = /\b(?:have\s+an?\s+(?:very\s+)?(?:nice|good|great|lovely|wonderful|pleasant|blessed)\s+(?:day|time|one|week(?:end)?|evening|afternoon|morning|night)(?:\s+ahead)?|(?:good|nice)\s+(?:day|evening|night|afternoon|morning)|aapka\s+din\s+(?:shubh|accha|achha|mangalmay)\s+(?:ho|rahe)|(?:very\s+|really\s+|so\s+)?sorry\s+(?:for|about)\s+(?:the\s+|any\s+|this\s+)?(?:that|this|it|calling|disturbing|bothering|troubling|disturbance|trouble|inconvenience|call|interruption)(?:\s+(?:you|caused))?|thank(?:s|\s+you)\s+(?:so\s+much\s+|very\s+much\s+)?for\s+(?:your\s+)?(?:time|patience|understanding)(?:\s+today)?|during\s+(?:your\s+)?(?:meeting|lunch|work)|abhi(?=\s+(?:aapka|aapke|remove|hata|delete|nikaa?l|note|mark))|(?:asuvidha|pareshani|taklee?f|dikkat)\s+ke\s+liye\s+(?:khed|maafi|maaf|kshama|sorry)(?:\s+(?:hai|chahti|chahta|chahte|kijiye|kijiyega|hoon|hain))*|(?:right\s+)?now(?=\s+(?:removing|deleting|marking)))\b|अभी(?=\s+(?:हटा|निकाल|डिलीट|नोट))|आपका\s+दिन\s+(?:शुभ|अच्छा|मंगलमय)\s+(?:हो|रहे)/gi;
// "..., you can call us if you need anything", "..., agar aapko zaroorat ho to aa jaiye": an open door, not a
// condition on the promise. It is set aside, and what is left goes to a person rather than deciding on its own.
const COURTESY = /\s*,\s*(?:(?:and|but|aur|lekin|par)\s+)?(?:you\s+can\s+(?:always\s+)?(?:call|reach|contact|visit)|(?:please\s+)?feel\s+free|if\s+(?:you\s+)?(?:ever\s+|you\s+ever\s+)?(?:need|want|change|have\s+any)|(?:agar\s+)?(?:aapko\s+)?(?:kabhi\s+)?(?:zaroorat|zarurat|jarurat)\s+(?:ho|pade)|agar\s+aapko\s+(?:kabhi\s+)?(?:zaroorat|zarurat|jarurat|kuch\s+chahiye)|aap\s+(?:humein|hume|hamein)\s+(?:kabhi\s+bhi\s+)?(?:call|phone)\s+kar\s+sakte|(?:अगर|कभी)\s+(?:आपको\s+)?(?:ज़रूरत|जरूरत))[^.?!|\u0964]*/i;
// -> 'yes' | 'maybe' | 'time' | null, for one thing the assistant said
function promised(line) {
  let flag = null;
  for (const whole of plain(line).replace(PLEASANT, ' ').match(/[^.?!|;\u0964\u0965]+[.?!|;\u0964\u0965]*/g) || []) {
    const s = whole.replace(COURTESY, '');
    const plainly = s === whole && PROMISED.some((re) => re.test(s));
    if ((!plainly && !PROMISE_LIKE.some((re) => re.test(s)) && !promiseByParts(s) && !(s !== whole && PROMISED.some((re) => re.test(s)))) || PROMISE_ABOUT.test(s)) continue;
    if (PROMISE_ASKED.test(s) || PROMISE_NOT.test(s)) continue;
    if (PROMISE_HOURS.test(s)) { flag = flag || 'time'; continue; } // "we will not call this number before 9 am": a person looks
    if (PROMISE_IF.test(s) || PROMISE_OTHER.test(s) || NEW_NUMBER.test(s) || PROMISE_ELSEWHERE.test(s) || PROMISE_OFTEN.test(s)) continue;
    if ((NOW_CUE.test(s) && (plainly || !takenOff(s))) || PROMISE_LIMIT.test(s) || PROMISE_LATER.test(s)) continue; // "abhi call nahi karenge, shaam ko karenge" is a call back
    if (!plainly || moreThanAPromise(s)) { flag = 'maybe'; continue; }
    return 'yes';
  }
  return flag;
}

// Who said what. Transcripts come as "user: ..." / "assistant: ..." lines (or "Customer:" / "Agent:", "human:" /
// "bot:", "Caller:" / "AI:"); an unlabelled line belongs to whoever spoke last, and a transcript on one line is cut
// at its labels first. -> [{ who: 'user'|'assistant'|null, text }]
const ROLE = /^\s*(?:\[[\d:.]+\]\s*)?(user|customer|human|caller|assistant|agent|bot|ai)\s*:\s*/i;
export function turns(transcript) {
  const t = String(transcript || '').trim();
  const lines = (t.includes('\n') ? t : t.replace(/(?<![ \t])[ \t]+((?:user|customer|human|caller|assistant|agent|bot)\s*:\s)/gi, '\n$1')).split('\n');
  let who = null;
  return lines.map((l) => {
    const m = ROLE.exec(l);
    if (m) who = /^(user|customer|human|caller)$/i.test(m[1]) ? 'user' : 'assistant';
    return { who, text: m ? l.slice(m[0].length) : l };
  });
}

// A line in Hindi script is read twice: as it was written, by the Devanagari rules, and again in the spelling the far
// larger set of romanised rules knows (util/roman.js). That second reading is what understands "मुझे दोबारा call मत करना"
// and the many limits ("रात को", "दिवाली तक") that have no Devanagari rule. How the two are put together:
//   - what the first reading blocks stays blocked, whatever the second one makes of it;
//   - a limit it found stays a limit: a second reading that lost the "until" must not block for good;
//   - its doubt stands too where the line is in Hindi script only, because then its rules saw every word ("कॉल नहीं
//     आए कभी" may be a complaint that nobody rang). With English words in between they saw half of it;
//   - otherwise the second reading decides, and where it finds nothing, what the first one put before a person stays.
// The romanised rules take many limits for a refusal ("दुकान पर call मत करना, घर पर करना"). So a block that only the second
// reading finds, with nothing final said, goes to a person when every "don't call" in it names a place, a time, a purpose
// or somebody else, or when the same breath asks for a call. What is typed in Latin letters is blocked as it always was.
// ABOUT_ME is taken out first: "मेरे number पर", "हम लोगों को", "किसी भी काम के लिए", "जब मैंने मना कर दिया" limit nothing.
const ABOUT_ME = new RegExp('\\b(?:is|iss|mere|hamare|humare|apne)\\s+(?:(?:is|iss|wale|phone|mobile|contact)\\s+){0,2}(?:number|phone|mobile)\\s+(?:par|pe|ko)\\b'
  + '|\\b(?:mere?|mujh|hum|ham|tum|aap)(?:\\s+(?:log|logon|sab))?\\s+(?:ko|par|pe)\\b|\\bkisi\\s+(?:bhi\\s+(?:[a-z]+\\s+){1,2}?|number\\s+)(?:ke\\s+liye|ke\\s+baare\\s+mein|par|pe|mein|ko|se)\\b'
  + '|\\b(?:jab|agar)\\s+(?:[a-z]+\\s+){0,3}?mana\\b|\\b(?:dnd(?:\\s+list)?|future|zindagi)\\s+(?:mein|par|pe)\\b|(?<!\\bke\\s)\\b(?:call|phone)\\s+(?:par|pe)\\b', 'gi');
const LIMITED = /\b(?:ko|mein|par|pe|tak|(?:ke|se)\s+(?:pehle|baad|liye|time|waqt|samay|din|saamne|beech|alawa)|jab|tab|agar|ho\s+to|wahan|roz|rozana|zyada|hafte|mahine|din|raat|subah|shaam|dopahar|wal[aei]\s+(?:call|phone)|(?:number|machine|robot|computer|recording|software)\s+se)\b/i;
const CALL_WORD = new RegExp(`\\b${CALL}\\b`, 'i'), DONT_WORD = new RegExp(`\\b${NEG}\\b`, 'i');
const refusesCall = (c) => CALL_WORD.test(c) && DONT_WORD.test(c);
const ASKS_CALL = new RegExp(`\\b(?:${CALL}|baat)\\s+(?:kar(?:o|na|iye|iyega|ein|wao|wana|waiye)|kijiye(?:ga)?|kar\\s+(?:lo|lena|lijiye|do|dena|dijiye))$`, 'i');
function onlyLimited(roman) {
  if (THIS_NUMBER.some((re) => re.test(roman))) return false; // "not on this number, call the other one" blocks this number
  const parts = roman.replace(ABOUT_ME, ' ').split(/[,.?!|;]|\s(?:aur|lekin)\s/).map((c) => c.trim());
  const refused = parts.filter(refusesCall);
  return refused.length > 0 && (refused.every((c) => LIMITED.test(c)) || parts.some((c) => ASKS_CALL.test(c) && !refusesCall(c)));
}
// "मेरा number बदल गया है, पुराना हटा दो" corrects a number. It blocks only if something else in the line does.
const NUMBER_CHANGED = /\bnumber\s+(?:ab\s+)?(?:badal\s+(?:ga|di|li|chuk)|change\s+(?:ho|kar))/i;
const onlyCorrected = (roman) => NUMBER_CHANGED.test(roman) && heard(cut(plain(roman), NUMBER_OFF)) !== 'yes';
function inBothScripts(read, text) {
  const first = read(text);
  if (first === 'time' || !hasHindi(text)) return first;
  const roman = romanise(text), second = read(roman);
  if (first === 'yes') return read === heard && !isFinal(text) && onlyLimited(roman) ? 'maybe' : 'yes';
  if (second === 'yes' && read === heard && (isFinal(text) ? onlyCorrected(roman) : onlyLimited(roman))) return 'maybe';
  return first === 'maybe' && second === 'yes' && !/[a-z]/i.test(text) ? first : second || first;
}
const OPT_KEY = /^(?:(?:customer|caller|user|person)[_\s-]?)?(?:opt(?:ed)?[_\s-]?out|do[_\s-]?not[_\s-]?call|dnd)$/i;
const FINAL = new RegExp(`\\b(?:stop|quit|cease)\\s+(?:calling|phoning|ringing|contacting|all\\s+calls|these\\s+calls|your\\s+calls)\\b|\\b${CALL}\\s+(?:karna|aana)\\s+bandh?\\s+kar|${CALL_HI}\\s+(?:करना|आना)\\s+(?:बंद|बन्द)\\s+कर|\\bunsubscribe\\b|\\bopt\\s*-?\\s*(?:me\\s+)?out\\b`, 'i');
const finalSaid = (text) => { const t = plain(text); return NEVER_WORD.test(t) || FINAL.test(t) || CONSENT_BACK.test(t) || cut(t, NUMBER_OFF) !== t; };
const isFinal = (text) => finalSaid(text) || (hasHindi(text) && finalSaid(romanise(text)));
// What the voice engine's own AI answered when it was asked whether the person wants no more calls
// (verticals/questions.js). -> 'yes' | 'unsure' | 'no' | null (it did not answer). A "yes" it is itself in doubt about
// is unsure, and so is an answer that is none of the three: a person looks. A "no" decides nothing, the words are read.
export function engineOptOut(extracted) {
  let answer = null;
  eachAnswer(extracted, (k, v, confidence) => {
    if (!OPT_KEY.test(k.trim())) return;
    const said = pick(['true', 'unsure', 'false'], v);
    const now = said === 'true' ? (confidence === null || confidence >= 0.5 ? 'yes' : 'unsure') : said === 'false' ? 'no' : 'unsure';
    if (now === 'yes' || answer === null || (now === 'unsure' && answer === 'no')) answer = now;
  });
  return answer;
}
// What a finished call says about being called again:
//   optOut  true = block this number for good
//   unsure  'stop' = may have asked not to be called; 'times' = asked not to be called at certain times, days or
//           about certain people. Nothing is blocked for either: a person listens and decides.
// "मेरे GST में पुराने accountant का number है, वो हटाना है": the only sign is a number to be taken out, and a record is named in the
// same turn. When the engine's own answer is that no calls were refused, a person listens; nothing is blocked.
const RECORD_NAMED = new RegExp(`\\b${RECORD}\\b|(?:जीएसटी|जी\\s*एस\\s*टी|पैन|आधार|उद्यम|पोर्टल|बैंक|खाते|लाइसेंस|रजिस्ट्रेशन)`, 'i');
const numberInARecord = (text) => RECORD_NAMED.test(text) && inBothScripts((t) => heard(cut(plain(t), NUMBER_OFF)), text) !== 'yes';

export function optOutSignal({ transcript = '', extracted } = {}) {
  const engine = engineOptOut(extracted);
  if (engine === 'yes') return { optOut: true, unsure: null };
  // The customer's own words decide — the agent's script itself mentions "do not call". Each turn is judged on
  // its own, so "call later" in one turn cannot cancel "never call me" in another.
  const said = turns(transcript);
  const labelled = said.some((t) => t.who);
  let unsure = engine === 'unsure' ? 'stop' : null;
  for (const t of said) {
    const r = inBothScripts(!labelled || t.who === 'user' ? heard : promised, t.text);
    // The engine's AI heard a limit ("unsure") and the words hold nothing final: "before 10 don't call please, after that
    // any time". The rules read a plain "don't call" there; a person decides. "Stop calling me" still blocks.
    if (r === 'yes' && engine === 'unsure' && (!labelled || t.who === 'user') && !isFinal(t.text)) { unsure = 'stop'; continue; }
    if (r === 'yes' && engine === 'no' && numberInARecord(t.text)) { unsure = 'stop'; continue; }
    if (r === 'yes') return { optOut: true, unsure: null };
    if (r === 'maybe') unsure = 'stop';
    else if (r === 'time' && !unsure) unsure = 'times';
  }
  return { optOut: false, unsure };
}
export const detectOptOut = (call) => optOutSignal(call).optOut;

// ---- requests about personal data, made on a call ----
// "Mera data delete kar do", "what information do you have about me", "mera number kahan se mila": the person
// is using a right the privacy law gives them. Nothing is erased or sent by the software on the strength of a
// transcript; the call is put in front of a person, who answers the request. -> 'erase' | 'access' | null
const DATA = '(?:data|details?|detail|information|info|records?|recordings?|jankari|jaankari)';
const DATA_HI = '(?:डेटा|डाटा|जानकारी|रिकॉर्ड|रिकॉर्डिंग|डिटेल|डिटेल्स|विवरण)';
const MY = '(?:mera|meri|mere|hamara|hamari|humara|apna)';
const ALL = '(?:(?:sara|saara|sari|saari|sare|saare|pura|poora|puri|poori|sab)\\s+)?';
const WIPE = '(?:delete|hata|mita|erase|remove|nikal|nikaal|saaf\\s+kar|khatam\\s+kar|uda\\s+d|kaa?t\\s+d)';
const DATA_ERASE = [
  new RegExp(`\\b(?:delete|erase|remove|destroy|wipe|purge)\\b[^.?!|]{0,30}\\b(?:my|all\\s+my|our|mine)\\s+(?:personal\\s+|call\\s+|voice\\s+)?${DATA}\\b`, 'i'), // "delete my data", "delete my call recordings"
  // "delete all the information you have about me", "delete everything you hold on me"
  new RegExp(`\\b(?:delete|erase|remove|destroy|wipe|purge)\\b[^.?!|]{0,30}\\b(?:${DATA}|everything|all|whatever)\\b[^.?!|]{0,12}\\b(?:you|u)(?:\\s+(?:people|guys))?\\s+(?:have|hold|keep|store|stored|collected|got|know)\\s+(?:on|about|of|regarding)\\s+(?:me|us)\\b`, 'i'),
  // "I do not want you to keep my data", "stop storing my details"
  new RegExp(`\\b(?:do\\s*not|don'?t|dont|not)\\s+(?:want|wish|allow|permit)\\s+(?:you|u|your\\s+company)\\s+to\\s+(?:keep|store|hold|retain|have|use|save|process)\\s+(?:any\\s+of\\s+)?my\\s+(?:personal\\s+)?(?:${DATA}|number)\\b|\\b(?:stop|quit)\\s+(?:keeping|storing|holding|retaining|using|processing)\\s+my\\s+(?:personal\\s+)?(?:${DATA}|number)\\b`, 'i'),
  new RegExp(`\\b(?:my|our)\\s+(?:personal\\s+)?${DATA}\\b[^.?!|]{0,30}\\b(?:deleted|erased|removed|destroyed|wiped|purged|delete\\s+kar\\w*|hata\\s+d\\w+)\\b`, 'i'),
  /\b(?:delete|erase|remove|destroy|wipe|purge)\s+(?:out\s+)?(?:whatever|everything|anything|all)\b[^.?!|]{0,30}\b(?:about|on|of)\s+(?:me|us)\b/i, // "wipe whatever you have stored about me"
  /\bright\s+to\s+(?:be\s+forgotten|erasure)\b|\bforget\s+(?:me(?!\s+not\b)|my\s+(?:data|details|number))\b/i, // not "forget me not flowers"
  // object first: "mera data delete kar do", "mera number aur data dono delete karo", "mera sab kuch delete kar do"
  new RegExp(`\\b${MY}\\s+${ALL}(?:(?:number|nambar|naam|name|account|file|profile|khata)\\s+(?:aur|and|ya|,)\\s+)?(?:(?:call|voice)\\s+(?:ki\\s+)?)?${DATA}\\b[^.?!|\\u0964]{0,30}\\b${WIPE}`, 'i'), // also "meri call recording delete kar dijiye"
  // "mera naam aur number apne database se nikal do": out of the records, which is more than off the calling list
  new RegExp(`\\b${MY}\\s+(?:naam|name|number|nambar|data|details?)(?:\\s+(?:aur|and|ya)\\s+(?:naam|name|number|nambar|data|details?))?\\s+(?:(?:apne|aapke|tumhare|is|company\\s+ke)\\s+)?(?:database|system|computer|records?)\\s+se\\b[^.?!|\\u0964]{0,12}\\b${WIPE}`, 'i'),
  new RegExp(`\\b${MY}\\s+sab\\s*kuch\\b[^.?!|\\u0964]{0,20}\\b${WIPE}`, 'i'),
  new RegExp(`\\b${MY}\\s+${ALL}${DATA}\\b[^.?!|\\u0964]{0,30}\\b(?:system|database|computer|records?)\\s+(?:mein|me)\\s+(?:nahi|nahin)\\s+(?:hon[ia]|rehn[ia]|rahn[ia])\\s+chahiye\\b`, 'i'), // "meri details aapke system mein nahi honi chahiye"
  new RegExp(`\\b${MY}\\s+(?:file|account|profile|khata)\\b[^.?!|\\u0964]{0,20}\\b${DATA}\\s+${WIPE}`, 'i'), // "meri file band karke data hata do"
  new RegExp(`\\b(?:database|system|computer|register|records?)\\s+se\\s+${MY}\\s+(?:naam|name|number|nambar|data|details?)\\b[^.?!|\\u0964]{0,30}\\b${WIPE}`, 'i'),
  // verb first, or the owner last: "delete kar do mera data", "data delete karo mera"
  new RegExp(`\\b${WIPE}\\w*\\s+(?:(?:kar\\s*do|kar\\s+dijiye|kar\\s+dena|karo|do|dijiye|dena)\\s+)?${MY}\\s+${ALL}${DATA}\\b`, 'i'),
  new RegExp(`\\b${DATA}\\s+${WIPE}\\w*\\s+(?:(?:kar\\s*do|kar\\s+dijiye|kar\\s+dena|karo|do|dijiye|dena)\\s+)?${MY}\\b`, 'i'),
  new RegExp(`(?:मेरा|मेरी|मेरे|हमारा)\\s+(?:(?:सारा|सारी|सारे|पूरा|पूरी|सब)\\s+)?(?:(?:नंबर|नम्बर|नाम)\\s+और\\s+)?(?:${DATA_HI}|सब\\s*कुछ)[^.?!|\\u0964]{0,30}(?:डिलीट|हटा|मिटा|निकाल)`),
  new RegExp(`(?:डिलीट|हटा|मिटा)[^.?!|\\u0964\\s]*\\s+(?:(?:कर\\s*दो|कर\\s+दीजिए|करो|दो|दीजिए)\\s+)?(?:मेरा|मेरी|मेरे)\\s+(?:(?:सारा|सारी|सारे|पूरा)\\s+)?${DATA_HI}`),
  new RegExp(`${DATA_HI}\\s+(?:डिलीट|हटा|मिटा)[^.?!|\\u0964\\s]*\\s+(?:(?:कर\\s*दो|कर\\s+दीजिए|करो|दो|दीजिए)\\s+)?(?:मेरा|मेरी|मेरे)`),
];
const DATA_ACCESS = [
  new RegExp(`\\b(?:what|which|how\\s+much)\\s+(?:all\\s+|kind\\s+of\\s+|sort\\s+of\\s+|other\\s+)?(?:personal\\s+)?${DATA}\\b(?!\\s+(?:plans?|packs?|recharge|balance|limit)\\b)[^.?!|]{0,30}\\b(?:you|u)\\b[^.?!|]{0,12}\\b(?:have|hold|keep|store|stored|got|collected|collect)\\b`, 'i'),
  new RegExp(`\\bdo\\s+(?:you|u)\\s+(?:still\\s+)?(?:have|hold|keep|store)\\s+my\\b[^.?!|]{0,30}\\b${DATA}\\b[^.?!|]{0,16}\\bwith\\s+you\\b`, 'i'), // "do you have my address and other details with you?"
  new RegExp(`\\b(?:what|which)\\s+(?:all\\s+)?(?:personal\\s+)?${DATA}\\s+(?:of\\s+mine|of\\s+me|about\\s+me)\\b`, 'i'), // "which details of mine are with you"
  /\bwhat\s+(?:all\s+)?(?:do|did|does)\s+(?:you|u|your\s+company)\s+(?:all\s+)?(?:have|hold|keep|store|know)\s+(?:about|on)\s+(?:me|us)\b/i, // "what do you hold about me"
  new RegExp(`\\b${DATA}\\b[^.?!|]{0,10}\\b(?:that\\s+)?(?:you|u)(?:\\s+(?:people|guys))?\\s+(?:have|hold|keep|store|stored|collected|got)\\s+(?:on|about|of|regarding)\\s+(?:me|us)\\b`, 'i'), // "a copy of the data you hold on me"
  new RegExp(`\\b(?:copy|copies|access)\\s+(?:of|to)\\s+(?:all\\s+)?(?:my|our)\\s+(?:personal\\s+|call\\s+|voice\\s+)*${DATA}\\b`, 'i'),
  new RegExp(`\\b(?:send|give|show|share|tell)\\s+me\\b[^.?!|]{0,25}\\b(?:my\\s+(?:personal\\s+)?${DATA}|what\\s+(?:all\\s+)?(?:you|u)\\s+(?:all\\s+)?(?:have|know|hold)\\s+(?:about|on)\\s+me)\\b`, 'i'), // "tell me what all you know about me"
  /\b(?:want|wish|need|would\s+like|like)\s+to\s+(?:see|view|check|access|get|have)\s+(?:all\s+)?(?:my|our)\s+(?:personal\s+)?(?:data|records?|information|info|recordings?)\b/i, // "I want to see my records"
  /\b(?:where|how|from\s+where|who)\b[^.?!|]{0,12}\b(?:did\s+)?(?:you|u)(?:\s+(?:people|guys|all))?\s+(?:get|got|find|found|have)\s+(?:my|this)\s+(?:phone\s+|mobile\s+)?(?:number|details|data|information|contact)\b/i, // "where did you get this number from?", "from where did you people get my contact?"
  /\bwhere\s+(?:is|are)\s+(?:all\s+)?my\s+(?:personal\s+)?(?:data|details|information|records?|recordings?)\s+(?:stored|kept|saved|held|going)\b|\bwho\s+(?:can\s+(?:see|access)|ha(?:s|ve)(?:\s+access\s+to)?)\s+my\s+(?:personal\s+)?(?:data|details|information|records?|recordings?)\b/i, // "where is my data stored and who can see it?"
  /\bwho\s+(?:gave|shared|passed|provided|sold|sent)\s+(?:(?:you|u|them)\s+)?(?:my|this)\s+(?:phone\s+|mobile\s+|contact\s+)?(?:number|details|data|contact|information)\b/i, // "who gave you my number", "who shared my number with you"
  new RegExp(`\\b(?:mera|meri|mere|hamara|hamari|apna)\\s+(?:kya\\s+(?:kya\\s+)?|kaun\\s*sa\\s+|kitna\\s+|sara\\s+|saara\\s+)?${DATA}\\b[^.?!|\\u0964]{0,30}\\b(?:dikha|bhej|batao|bata\\s+do|bataiye|chahiye|de\\s+do|dijiye|hai\\s+aapke|rakha|rakhte|kya\\s+hai)`, 'i'),
  new RegExp(`\\baap(?:ke|ki)?\\s+(?:log(?:on)?\\s+ke\\s+)?paas\\s+(?:mera|meri|mere)\\s+(?:kya\\s+(?:kya\\s+)?|kaun\\s*sa\\s+|kitna\\s+)?${DATA}\\b`, 'i'),
  // "mera number kahan se mila", "yeh number kahan se mila aapko", "number kisne diya" — where they got it, not
  // where it is written ("mera number kahan likha hai form mein") or where to find one ("number kahan se milega")
  /(?<!\b(?:aapka|aapke|tumhara|tumhare|unka|uska|inka|doctor\s+ka|clinic\s+ka|office\s+ka|company\s+ka)\s)\b(?:number|nambar|data|details?)\s+(?:(?:aapko|aap\s+ko|aapke\s+paas|tumhe|tumko|tumhare\s+paas)\s+)?(?:kahan|kaha|kidhar|kaise|kisne|kis\s+ne)\s+(?:se\s+)?(?:mila|mili|aaya|aayi|aaye|laaye|laye|laya|laate|late|nikala|diya|liya|paya|pahuncha|pahunchi)\b/i,
  // who gives it out, how they came to know it, how it comes to be with them, who holds it
  /\b(?:mera|meri|mere|hamara)\s+(?:number|nambar|data|details?)\s+(?:kaun|kisne|kis\s+ne)\s+(?:deta|dete|diya|de\s+rah\w+|bechta|bechte|becha|share\s+kar\w*)\b/i, // "aap logon ko mera number kaun deta hai?"
  /\b(?:number|nambar)\s+ka\s+pata\s+(?:kaise|kahan\s+se|kisne|kis\s+se)\s+(?:chala|laga|mila)\b/i, // "is number ka pata kaise chala aapko?"
  /\b(?:aapke|tumhare|aap\s+logon?\s+ke)\s+paas\s+(?:mera|meri|mere)\s+(?:number|nambar|data|details?)\s+(?:kaise|kahan\s+se|kyun|kyon|kyu)\s+(?:hai|hain|aaya|aayi|pahuncha|pahunchi|gaya)\b/i, // "tumhare paas mera number kaise hai?"
  new RegExp(`\\b(?:mere|hamare)\\s+(?:baare|bare)\\s+(?:mein|me)\\b[^.?!|\\u0964]{0,30}\\b(?:kya|kaun\\s*s[ai]|kitn[aie])\\b[^.?!|\\u0964]{0,16}\\b${DATA}\\b`, 'i'), // "mere baare mein aapke paas kya kya jaankari hai?"
  new RegExp(`\\b(?:aapke|tumhare|company\\s+ke)\\s+(?:system|computer|database|records?|files?)\\s+(?:mein|me|par|pe)\\s+(?:mera|meri|mere)\\s+(?:kya\\s+(?:kya\\s+)?|kaun\\s*sa\\s+|kitna\\s+)?${DATA}\\b`, 'i'), // "aapke system mein mera kya record hai?"
  new RegExp(`\\b(?:mera|meri|mere|hamara)\\s+${ALL}${DATA}\\s+(?:kiske|kis\\s+ke|kin\\s+ke|kis\\s+kis\\s+ke)\\s+paas\\b`, 'i'), // "mera data kiske paas hai?"
  /\b(?:kahan|kaha|kidhar)\s+se\s+(?:mila|mili|aaya|laaye|laye|nikala|liya)\s+(?:(?:aapko|tumhe|tumko)\s+)?(?:mera|meri|mere|ye|yeh|hamara)\s+(?:number|nambar|data|details?)\b/i, // "kahan se mila mera number"
  /\b(?:kisne|kis\s+ne)\s+(?:diya|di|bataya|share\s+kiya)\s+(?:(?:aapko|tumhe|tumko)\s+)?(?:mera|meri|mere|ye|yeh)\s+(?:number|nambar|data|details?)\b/i, // "aapko kisne diya mera number"
  new RegExp(`(?:मेरा|मेरी|मेरे|हमारा)\\s+(?:क्या\\s+(?:क्या\\s+)?|कौन\\s*सा\\s+|कितना\\s+)?${DATA_HI}[^.?!|\\u0964]{0,30}(?:दिखा|भेज|बता|चाहिए|दे\\s+दो|दीजिए|रखा|क्या\\s+है)`),
  new RegExp(`आपके\\s+पास\\s+(?:मेरा|मेरी|मेरे)\\s+(?:क्या\\s+(?:क्या\\s+)?|कौन\\s*सी?\\s+|कितन[ाी]\\s+)?${DATA_HI}`),
  /(?:नंबर|नम्बर)\s+(?:(?:आपको|आपके\s+पास|तुम्हें|तुम्हारे\s+पास)\s+)?(?:कहाँ|कहां|किधर|कैसे|किसने)\s+(?:से\s+)?(?:मिला|आया|लाए|लाये|निकाला|दिया|लिया|पहुंचा|पहुँचा)/, // "मेरा नंबर आपके पास कैसे आया?"
  new RegExp(`(?:मेरे|हमारे)\\s+बारे\\s+में[^.?!|\\u0964]{0,30}(?:क्या|कौन\\s*सी?|कितन[ाी])[^.?!|\\u0964]{0,16}${DATA_HI}`), // "मेरे बारे में आपके पास क्या जानकारी है?"
  /(?:कहाँ|कहां|किधर)\s+से\s+(?:मिला|आया|लाए|लिया)\s+(?:आपको\s+)?(?:मेरा|मेरे|ये|यह)\s+(?:नंबर|नम्बर)|किसने\s+(?:दिया|बताया)\s+(?:आपको\s+)?(?:मेरा|ये|यह)\s+(?:नंबर|नम्बर)/,
];
// The lists above name word orders one by one, and people keep finding another. So each sentence is also read by
// its parts, in whatever order they come:
//   erase    a word for deleting + whose it is (my, mera, "about me") + a word for what is held (data, details,
//            records, recording), and nothing that makes it another matter: "I deleted", "got deleted", or a
//            correction ("delete the old one and add the new"). "Don't delete my records" is never a request
//            to erase, whichever rule would have matched.
//   access   a question about the source (where, how, who, kahan, kaise, kisne) + my or this number or details +
//            a word for getting or giving it, or "with you"; or "about me" + know/hold + what or "you have"; or "with you" + what
//            + mine + what is held. Not somebody else's number ("aapka number kahan se aaya"), not where to find
//            or write one, not a correction.
// A person looks at every such call, so a sentence that fits by its parts and means something else costs a
// glance; a request that fits no list would have been lost without anybody knowing.
const PARTS = {
  wipe: /\b(?:delete|erase|remove|destroy|wipe|purge|deletion|erasure|removal)\b|\bget\s+rid\s+of\b|\b(?:saaf|khatam|khatm|clear)\s+kar|\b(?:uda|kaa?t|nika+l)\s*(?:do|dijiye|dena|dein|de\b)|\b(?:nikalwa|kaatwa|katwa)\w*|\b(?:hat|mit)(?:a|ao|aiye|ana|ane|ni|wa|wao|wana|wani|waiye|wa\s+d\w+)\b|डिलीट|हटा|मिटा|हटवा|(?:उड़ा|उडा|काट|निकाल)\s*(?:दो|दीजिए|देना)|(?:साफ|खत्म)\s+कर/i,
  // "don't delete my records", "mera data delete mat karna": the opposite request, whichever list would have matched
  keep: /\b(?:do\s*not|don'?t|dont|never)\s+(?:(?:ever|please|you)\s+)?(?:delete|erase|remove|destroy|wipe)\b|\b(?:mat|na)\s+(?:delete|hata|mita)|\b(?:delete|erase|remove|hata\w*|mita\w*)\s+(?:mat\b|(?:na|nahi|nahin)\s+kar(?:na|ein|en|o|iye|iyega)\b)|मत\s+(?:हटा|मिटा|डिलीट)|(?:डिलीट|हटा|मिटा)\S*\s+मत|\bkeep\b[^.?!|]{0,40}\bas\s+(?:it\s+is|they\s+are|is)\b/i,
  notWipe: /\b(?:i|we|maine|humne|hamne)\b[^.?!|]{0,20}\b(?:deleted|removed|erased|delete\s+kar\s+di\w*|hata\s+di\w*)\b|\b(?:got|was|were|been|is|are)\s+(?:deleted|removed|erased)\b(?!\s*\?)|\b(?:delete|hat|mit)\s+(?:ho\s+)?ga(?:ya|yi|ye)\b|\b(?:add|update|change|replace|instead|correct|naya|nayi|naye|new|badal\w*)\b|\b(?:list|appointment|booking|order|item|bill|invoice|cart|slot|group|medicine|prescription|plan|policy|subscription|membership)\b/i, // a past event, a correction, or a thing that is not what is held about a person
  mine: /\b(?:my|mine|our)\b|\b(?:about|on|of|regarding)\s+(?:me|us)\b|\b(?:mera|meri|mere|hamara|hamari|humara|humari|apna|apni)\b|मेरा|मेरी|मेरे|हमारा|हमारी|अपना|अपनी/i,
  held: new RegExp(`\\b${DATA}\\b|\\b(?:database|register|personal\\s+\\w+)\\b|${DATA_HI}|डेटाबेस`, 'i'),
  source: /\b(?:where|how|who|whom|which|someone|somebody|anyone|anybody|kis\s+(?:company|bank|agent|jagah|website|app)|kisi\s+ne|kahan|kaha|kidhar|kaise|kisne|kis\s+ne|kaun|kisse|kis\s+se)\b|कहाँ|कहां|किधर|कैसे|किसने|कौन/i,
  myNumber: /\b(?:my|this|mera|meri|mere|hamara|ye|yeh|yah|is)\s+(?:(?:phone|mobile|personal|contact|private)\s+)?(?:number|nambar|details?|data|contact|information|info|jaankari|jankari)\b|\b(?:number|nambar)\b[^.?!|]{0,40}\bmera\b|(?:मेरा|मेरी|मेरे|ये|यह|इस)\s+(?:नंबर|नम्बर|डेटा|जानकारी|डिटेल)/i,
  got: /\b(?:gets?|getting|got|gotten|gave|given|giving|gives|told|telling|shar(?:e|ed|es|ing)|sold|sells?|selling|pass(?:ed|es|ing)|find|found|finding|obtain\w*|reach\w*|receiv\w*|collect\w*|pick(?:ed)?\s+up|took|taken|taking|came|coming|leak\w*|bought|buying|know|knew)\b|\b(?:mila|mili|mile|mil\s+ga(?:ya|yi|ye)|aaya|aayi|aaye|diya|diye|deta|dete|de\s+di\w*|liya|liye|le\s+li\w*|laye|laaye|laya|nikal\w*|utha\w*|paya|pahunch\w*|bech\w*|kharid\w*|batay\w*)\b|\bpata\s+(?:kaise\s+)?(?:chala|laga)\b|मिला|मिली|आया|आई|दिया|लिया|पहुंच|पहुँच|उठा|निकाल|बेच|बताया/i,
  notSource: /\b(?:aapka|aapke|aapki|tumhara|tumhare|your|doctor|clinic|office|company|helpline|customer\s+care)\s+(?:(?:ka|ke|ki|sahab\s+ka)\s+)?(?:(?:new|naya|personal)\s+)?(?:number|nambar)\b|\b(?:milega|milegi|milenge|can\s+i|do\s+i|will\s+i|should\s+i|likh\w*|write|enter|fill|save|note|daal\w*|update\w*|chang\w*|correct\w*|wrong|galat|badal\w*)\b|आपका\s+(?:नंबर|नम्बर)/i,
  withYou: /\b(?:aapke|tumhare|aap\s+logon?\s+ke)\s+paas\b|\bwith\s+you\b|\b(?:you|u)\s+(?:people\s+|guys\s+)?(?:have|hold|keep|store|stored|know|collected)\b|आपके\s+पास/i,
  aboutMe: /\b(?:about|on|regarding)\s+(?:me|us)\b|\b(?:mere|hamare)\s+(?:baare|bare)\s+(?:mein|me)\b|(?:मेरे|हमारे)\s+बारे\s+में/i,
  what: /\b(?:what|which|how\s+much|kya|kitn[aie]|kaun\s*s[ai])\b|क्या|कितन[ाी]|कौन/i,
  known: new RegExp(`\\b(?:know|have|hold|keep|store|stored|saved|recorded|written|noted|pata|maloom|malum|jaante|jante|jaanti|janti|rakha|rakhi|rakhte|likha|likhi|darj|save|saved)\\b|\\b${DATA}\\b|पता|मालूम|जानते|रखा|लिखा|${DATA_HI}`, 'i'),
};
const clausesOf = (text) => String(text).match(/[^.?!|\u0964\u0965]+/g) || [];
const byParts = {
  erase: (c) => !PARTS.keep.test(c) && (DATA_ERASE.some((re) => re.test(c)) || (PARTS.wipe.test(c) && PARTS.mine.test(c) && PARTS.held.test(c) && !PARTS.notWipe.test(c))),
  access: (c) => (PARTS.source.test(c) && PARTS.myNumber.test(c) && (PARTS.got.test(c) || PARTS.withYou.test(c)) && !PARTS.notSource.test(c))
    || (PARTS.aboutMe.test(c) && PARTS.known.test(c) && (PARTS.what.test(c) || PARTS.withYou.test(c)))
    || (PARTS.withYou.test(c) && PARTS.what.test(c) && PARTS.mine.test(c) && PARTS.held.test(c) && !PARTS.notSource.test(c)),
};
// A clause in Hindi script is read as written and romanised. Either reading is enough to ask a person to look, but a
// "don't" that only one of them sees ("मेरा data delete मत करना") still means the records are to be kept.
const bothScripts = (text) => (hasHindi(text) ? [text, romanise(text)] : [text]);
const asksToErase = (c) => { const r = bothScripts(c); return r.some(byParts.erase) && !r.some((x) => PARTS.keep.test(x)); };
export function detectDataRequest(transcript) {
  const said = turns(transcript);
  const mine = said.some((t) => t.who) ? said.filter((t) => t.who === 'user') : said;
  // An erase request is read sentence by sentence, so that "don't delete my records" is not one whatever follows it.
  if (mine.some((t) => clausesOf(t.text).some(asksToErase))) return 'erase';
  return mine.some((t) => bothScripts(t.text).some((x) => DATA_ACCESS.some((re) => re.test(x)) || clausesOf(x).some(byParts.access))) ? 'access' : null;
}

// ---- consent ledger (DPDP: explicit, purpose-bound, timestamped, revocable) ----
// Only consent given for sales or marketing unlocks a sales call. A reference that came attached to a service
// call ("appointment", "payment_reminder" ...) says nothing about wanting offers.
const isSalesPurpose = (p) => /^(marketing|promotional|promotions?|promo|sales)$/i.test(String(p || '').trim()) || isPromotional(String(p || ''));
export async function logConsent({ clientId, number, purpose, source, ref, ip = null, text = null }) {
  const n = normalizePhone(number);
  if (!n) return null; // not a phone number: nothing to record consent against
  const rec = { clientId, number: n, purpose, source, ref: ref || null, ip, text, at: new Date().toISOString() };
  await db.put('consent', newId('cns'), rec);
  return rec;
}
const ledger = async (clientId, n) => [
  ...await db.list('consent', { where: { clientId, number: n } }),
  ...(clientId === '*' ? [] : await db.list('consent', { where: { clientId: '*', number: n } })),
];
// Consent that is only an enquiry: the form on our own website (routes/public.js), or a record whose source
// says so ("enquiry", "website_enquiry", "inquiry"). TRAI's Third Amendment of 18 September 2026 lets a business make
// sales calls on the strength of an enquiry for seven days from its date and no longer; the person then has to agree to
// sales calls in so many words. Consent of any other source is taken as that clear consent and does not run out.
export const ENQUIRY_DAYS = 7;
const isEnquiry = (c) => /[ei]nquir/i.test(String(c.source || '')) || (c.source === 'website' && c.purpose === 'lead_qualify');
const ranOut = (c, now) => isEnquiry(c) && !(now.getTime() - Date.parse(c.at || '') <= ENQUIRY_DAYS * DAY_MS); // no readable date: not consent anyone can prove
// live: sales consent that is not revoked, was recorded after the latest withdrawal AND is not an enquiry that ran out.
// ranOut: there is such an enquiry and nothing else. withdrawn: this number took consent back at some point (an opt-out).
async function consentState(clientId, num, now = new Date()) {
  const n = normalizePhone(num);
  const rows = n ? await ledger(clientId, n) : [];
  const lastWithdrawal = rows.reduce((m, c) => (c.revokedAt && c.revokedAt > m ? c.revokedAt : m), '');
  const given = rows.filter((c) => !c.revokedAt && isSalesPurpose(c.purpose) && String(c.at || '') >= lastWithdrawal);
  const live = given.some((c) => !ranOut(c, now));
  return { rows, withdrawn: !!lastWithdrawal, live, ranOut: !live && given.length > 0 };
}
export const hasConsent = async (clientId, num, now = new Date()) => (await consentState(clientId, num, now)).live;

// A consent reference handed over with a sales call goes on the ledger once the engine has accepted the call —
// once per number and reference, and never for a number that has withdrawn consent (that would quietly undo
// the withdrawal). Nor for a person we know only from an enquiry: a bare reference must not turn the seven days of an
// enquiry into consent without an end. placeCall is the only caller.
export async function noteConsentRef({ clientId, number, purpose, source, ref }) {
  const n = normalizePhone(number);
  const r = String(ref ?? '').trim().slice(0, 200);
  if (!n || !r || !isSalesPurpose(purpose)) return null;
  const rows = await ledger(clientId, n);
  if (rows.some((c) => c.revokedAt || String(c.ref ?? '') === r)) return null;
  if (rows.some(isEnquiry) && !rows.some((c) => isSalesPurpose(c.purpose) && !isEnquiry(c))) return null;
  const rec = { clientId, number: n, purpose, source, ref: r, ip: null, text: null, at: new Date().toISOString() };
  return (await db.insert('consent', `ref_${sha256(`${clientId}|${n}|${r}`).slice(0, 32)}`, rec)) ? rec : null;
}

// ---- minutes: monthly caps and the one-time trial allowance ----
export async function minutesUsed(clientId, month) {
  const rows = await db.list('usage', { where: { clientId, month } });
  return rows.reduce((s, r) => s + (r.seconds || 0), 0) / 60;
}
// The minutes of a trial. A trial is TRIAL_MINUTES once, not TRIAL_MINUTES a month: every minute the client has
// used counts. One exception: a client put on trial again after it had been a paying one (it left and came back,
// or was set back by hand; its record says when, see trialSince) starts that trial with its own allowance. The
// minutes it used before that moment were used, and billed, as a paying client, so they are left out. Billing
// counts the same way (trialMinutesThrough), or the screens would show room for calls that are refused.
// A usage row that does not say when it was written is counted: only what is plainly from before is left out.
export const beforeTrial = (row, since) => !!since && Date.parse(row?.at || '') < Date.parse(since);
export const trialSince = (client) => (client?.status === 'trial' && client.activatedAt && client.trialAgainAt) || null;
export async function trialMinutesUsed(clientId, since = null) {
  const rows = await db.list('usage', { where: { clientId } });
  return rows.reduce((s, r) => s + (beforeTrial(r, since) ? 0 : r.seconds || 0), 0) / 60;
}
// Calls that were dialled and have not reported back yet, each counted at the longest the assistant may talk.
// Without this a fast campaign starts dozens of calls while the meter still shows room for one.
// A call that has not reported back within IN_FLIGHT_MINUTES is no longer on the line.
// Each call placed here writes a hold (see holdMinutes) and its call row names it. Rows that name no hold — written
// before holds existed, or by an engine report for a call placed elsewhere — count by the row itself. A simulated
// call is on no line and never reports back, so it holds nothing.
const IN_FLIGHT_MINUTES = 15;
const sum = (rows, f) => rows.reduce((s, r) => s + f(r), 0);
async function inFlight(client, now) {
  const clientId = client.id;
  const since = new Date(now.getTime() - IN_FLIGHT_MINUTES * 60000).toISOString();
  const rows = await db.list('calls', { where: { clientId, status: 'queued' }, limit: 500 }); // newest first
  const holds = await db.list('minute_holds', { where: { clientId } });
  return {
    loose: sum(rows.filter((r) => r.at && r.at >= since && !r.hold && !r.dryRun), (r) => longest(client, r.agentKey)),
    holds: holds.filter((h) => h.at >= since), stale: holds.filter((h) => !(h.at >= since)),
  };
}
export async function minutesInFlight(client, now = new Date()) {
  const f = await inFlight(client, now);
  return (f.loose + sum(f.holds, (h) => h.seconds || 0)) / 60;
}
// A trial is one allowance for the whole trial, whether it is the standard one or a number set for this client;
// billing reads it the same way. A paying client's own limit is per month.
async function minutesSpent(client, now) {
  const cap = client?.minuteCap ?? (client?.status === 'trial' ? TRIAL_MINUTES : null);
  if (cap == null) return { cap: null, period: null, used: 0 };
  const period = client.status === 'trial' ? 'trial' : 'month';
  return { cap, period, used: period === 'trial' ? await trialMinutesUsed(client.id, trialSince(client)) : await minutesUsed(client.id, ist(now).month) };
}
// What a client may still use. period: 'trial' (one allowance for the whole trial), 'month', or null (no limit).
// Exported for billing, alerts and the console: { cap, period, used, inFlight, remaining }.
export async function minuteBudget(client, now = new Date()) {
  const { cap, period, used } = await minutesSpent(client, now);
  if (cap == null) return { cap: null, period: null, used: 0, inFlight: 0, remaining: null };
  const inFlight = await minutesInFlight(client, now);
  return { cap, period, used, inFlight, remaining: Math.max(0, cap - used - inFlight) };
}
// The two ways a minute limit refuses a call. Used up: someone has to change the plan (scope 'account').
// Only held by calls still on the line: nobody has to do anything but wait (scope 'time'), so a campaign ends
// its pass and carries on with the next one instead of pausing.
const minuteRefusal = ({ cap, period }, usedUp) => (usedUp
  ? { code: 'MINUTE_CAP', retryable: false, scope: 'account', reason: period === 'trial' ? `The free trial of ${cap} minutes has been used up. Calls start again once the account moves to a paid plan.` : `The monthly limit of ${cap} minutes has been reached.` }
  : { code: 'MINUTE_CAP', retryable: true, scope: 'time', reason: `Calls already in progress may use up the rest of the ${cap} minutes, so this call was held back. Try again in a few minutes.` });

// Two requests at the same moment both read the same "minutes left", and both would go out. So each call first
// writes down the minutes it may use (a hold) and only then counts everybody's: of any two calls at least one
// sees the other's hold, and a call goes out only when the minutes fit with every hold it can see. When they do
// not all fit, the ones written down first wait a moment for the others to step back, so the calls that do fit
// still go out. A hold ends when the call reports back, when the engine refuses the call, or after
// IN_FLIGHT_MINUTES. -> { ok:true, id } | { ok:false, code, reason, retryable, scope }
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
export async function holdMinutes({ client, agentKey, now = new Date() }) {
  const spent = await minutesSpent(client, now);
  if (spent.cap == null) return { ok: true, id: null };
  const seconds = longest(client, agentKey), id = `${client.id}:${newId('hold')}`, at = now.toISOString();
  await db.insert('minute_holds', id, { clientId: client.id, agentKey, seconds, at });
  const capSec = spent.cap * 60;
  for (let round = 0; ; round++) {
    const usedSec = Math.round((round ? (await minutesSpent(client, now)).used : spent.used) * 60);
    const f = await inFlight(client, now);
    const others = f.holds.filter((h) => h.id !== id);
    const taken = usedSec + f.loose + sum(others, (h) => h.seconds || 0);
    if (taken < capSec) {
      for (const h of f.stale) await db.del('minute_holds', h.id).catch(() => {}); // holds nobody released: tidy up, never stop a call for it
      return { ok: true, id, seconds };
    }
    const behind = sum(others.filter((h) => h.at > at || (h.at === at && h.id > id)), (h) => h.seconds || 0);
    // It fits if those who came after it step back, and they do as soon as they have looked. On a slow database that can
    // take a moment, so this one waits up to 0.4 seconds in all; otherwise nobody would get the minutes that are there.
    if (round < 7 && usedSec < capSec && taken - behind < capSec) { await pause(15 + 15 * round); continue; }
    await db.del('minute_holds', id);
    return { ok: false, ...minuteRefusal(spent, usedSec >= capSec) };
  }
}
export const releaseMinutes = (hold) => (hold?.id ? db.del('minute_holds', hold.id) : false);

// ---- daily limit per number ----
// A slot is taken BEFORE dialling with an insert that only one caller can win, so two campaigns (or two API
// calls) ringing the same person at the same moment cannot both slip under the limit. Call rows that hold no
// slot (written by an engine report for a call placed elsewhere, or before slots existed) count as well.
const slotId = (clientId, to, day, n) => `${clientId}:${to}:${day}:${n}`;
const looseCalls = async (clientId, to, day) => (await db.list('calls', { where: { clientId, to, day } })).filter((r) => !r.slot).length;
export async function callsToday(clientId, to, now = new Date()) {
  const day = ist(now).day;
  return (await db.count('dial_slots', { clientId, to, day })) + (await looseCalls(clientId, to, day));
}
export async function reserveDialSlot({ clientId, to, now = new Date() }) {
  const day = ist(now).day, cap = MAX_CALLS_PER_NUMBER_PER_DAY();
  await sweepDialSlots(now);
  const loose = await looseCalls(clientId, to, day);
  for (let n = 1; n <= cap - loose; n++) {
    const id = slotId(clientId, to, day, n);
    if (await db.insert('dial_slots', id, { clientId, to, day, n, at: now.toISOString() })) return { ok: true, id, n };
  }
  return { ok: false, used: Math.max(cap, loose) };
}
// Only when the engine certainly did not dial. If the outcome is unknown the slot is kept.
export const releaseDialSlot = (slot) => (slot?.id ? db.del('dial_slots', slot.id) : false);
// Slots are only needed for the day they count. Older ones are cleared at most once an hour so numbers do not linger.
let lastSweep = 0;
export async function sweepDialSlots(now = new Date(), { force = false } = {}) {
  if (!force && Date.now() - lastSweep < 3600000) return 0;
  lastSweep = Date.now();
  const cutoff = ist(new Date(now.getTime() - 2 * DAY_MS)).day;
  let n = 0;
  try {
    for (const s of await db.list('dial_slots', { sort: 'at', dir: 'asc', limit: 500 })) if (s.day < cutoff && await db.del('dial_slots', s.id)) n++;
  } catch { /* housekeeping must never stop a call */ }
  return n;
}

// Who has to act for the refusal to go away: the account (owner / reseller), the clock, or this one contact.
// (A minute limit that is only held by calls still on the line says 'time' itself: see minuteRefusal.)
const SCOPE = {
  UNKNOWN_CLIENT: 'account', CLIENT_INACTIVE: 'account', DLT_REQUIRED: 'account', MINUTE_CAP: 'account',
  OUTSIDE_WINDOW: 'time',
  INVALID_NUMBER: 'contact', SUPPRESSED: 'contact', NO_CONSENT: 'contact', DND_BLOCKED: 'contact', DND_UNAVAILABLE: 'contact', FREQUENCY_CAP: 'contact',
};
export const scopeOf = (code) => SCOPE[code] || 'contact';

// Gate every outbound call. -> { ok:true, to } | { ok:false, code, reason, retryable, scope }
export async function screenOutbound({ client, agentKey, toNumber, consentRef, now = new Date() }) {
  const block = (code, reason, retryable = false, scope = scopeOf(code)) => ({ ok: false, code, reason, retryable, scope });
  if (!client) return block('UNKNOWN_CLIENT', 'Unknown client.');
  if (client.status === 'paused' || client.status === 'churned') return block('CLIENT_INACTIVE', `This account is ${client.status === 'paused' ? 'paused' : 'closed'}, so calls are switched off.`);
  const to = normalizePhone(toNumber);
  if (!isValidE164(to)) return block('INVALID_NUMBER', 'That is not a valid phone number. Use a 10-digit mobile number, or the full number starting with +.');

  if (!isWithinWindow(client, now, agentKey)) {
    const w = windowFor(client, agentKey);
    return block('OUTSIDE_WINDOW', `Outside calling hours (${w.start}:00 to ${w.end}:00, India time).`, true);
  }
  if (await isSuppressed(client.id, to, now)) return block('SUPPRESSED', 'This number asked not to be called. It is on the do-not-call list.');

  if (isPromotional(agentKey)) {
    if (cfg.requireDltForPromo && !(client.dlt?.entityId && client.dlt?.promoHeader)) {
      return block('DLT_REQUIRED', 'Sales calls need this client\'s own DLT entity ID and 140-series header on file.');
    }
    // Looked up before anything is written for THIS call: what counts is consent that was already on record.
    const consent = await consentState(client.id, to, now);
    if (!consent.live) {
      // A reference handed over with the call is taken on trust — except from someone who has withdrawn consent:
      // the old reference (or any other bare reference) must not bring the sales calls back.
      // Nor may it prolong an enquiry: after the seven days only clear consent on the ledger counts.
      if (consent.ranOut) return block('NO_CONSENT', `This person's enquiry is more than ${ENQUIRY_DAYS} days old. An enquiry allows sales calls for ${ENQUIRY_DAYS} days only. Ask them to agree clearly to sales calls and record that consent, or wait until they enquire again.`);
      if (consent.withdrawn) return block('NO_CONSENT', 'This person withdrew their consent when they asked not to be called. Sales calls need fresh consent from them, recorded after that request.');
      if (!consentRef) return block('NO_CONSENT', 'Sales calls need this person\'s recorded consent. Give a consent reference, or record their consent first.');
    }
    let dnd;
    try { dnd = await scrub(to); } catch {
      return block('DND_UNAVAILABLE', 'The Do Not Disturb check could not be reached, so this sales call was held back.', true);
    }
    // On the national register: only the person's own consent, already on the ledger, allows a sales call.
    // A reference that merely arrives with the call is not enough.
    if (dnd === 'dnd' && !consent.live) return block('DND_BLOCKED', 'This number is on the national Do Not Disturb register. A sales call is allowed only after this person\'s own consent has been recorded for this number.');
  }

  const todays = await callsToday(client.id, to, now);
  if (todays >= MAX_CALLS_PER_NUMBER_PER_DAY()) return block('FREQUENCY_CAP', `This number has already been called ${todays} time(s) today.`, true);

  const budget = await minuteBudget(client, now);
  if (budget.cap != null && budget.used + budget.inFlight >= budget.cap) {
    const no = minuteRefusal(budget, budget.used >= budget.cap);
    return block(no.code, no.reason, no.retryable, no.scope);
  }

  return { ok: true, to };
}

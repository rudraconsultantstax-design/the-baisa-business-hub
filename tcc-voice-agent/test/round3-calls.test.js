// Round 3, calls: what counts as "do not call me again" and what is put in front of a person instead; and the
// places where two things happening at the same moment used to slip past a limit. Live-mode cases talk to a
// local mock engine on 127.0.0.1 only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, db, bolnaEvent } from './helpers.js';
import * as compliance from '../src/services/compliance.js';
import { placeCall } from '../src/services/calls.js';
import { processCallEvent } from '../src/services/events.js';
import * as campaigns from '../src/services/campaigns.js';
import * as billing from '../src/services/billing.js';
import { getClient, createClient, updateClient } from '../src/services/clients.js';
import * as bolna from '../src/engines/bolna.js';
import { analyzeCall } from '../src/services/analysis.js';
import { ARCHETYPES } from '../src/verticals/index.js';
import { parseCsvDetailed } from '../src/util/csv.js';
import { sent } from '../src/integrations/notify.js';
import { exportSubject } from '../src/services/privacy.js';

const env = await boot();
test.after(() => env.close());
const JULY = new Date('2026-07-15T06:00:00Z'); // 11:30 IST
const plus = (min) => new Date(JULY.getTime() + min * 60000);
const withEnv = async (vars, fn) => { const old = {}; for (const k in vars) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } } };
// A throw-away local server standing in for the voice engine: every dial request gets a call id of its own.
async function mockEngine() {
  const hits = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    hits.push({ method: req.method, url: req.url, body: b });
    res.statusCode = 200; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ execution_id: `ex-${Math.random().toString(36).slice(2, 10)}`, status: 'queued' }));
  }); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, hits, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}
const live = async (fn) => { const m = await mockEngine(); try { return await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'live-key', BOLNA_BASE_URL: m.url }, () => fn(m)); } finally { await m.close(); } };
let seq = 0;
const num = () => `+9197111${String(10000 + ++seq)}`;
const mk = async (name, vertical, over = {}) => getClient((await createClient({ name, vertical, tier: 'scale', status: 'active', ...over })).client.id);
const onTrial = (name, over = {}) => mk(name, 'clinic', { status: 'trial', ...over });
const liveAgent = (c, key) => db.put('agents', `${c.id}:${key}`, { clientId: c.id, key, engine: 'bolna', engineAgentId: `ag_live_${key}`, name: key, category: ARCHETYPES[key].category, version: 'test', dryRun: false, at: new Date().toISOString() });
const APPT = { customer_name: 'Meena', expert: 'Dr. Rao', date: 'Monday', time: '11' };
// The engine's report for a finished call, as its webhook delivers it.
const report = (c, agent, callId, number, transcript, { now = JULY, inbound = false, ...over } = {}) => processCallEvent(bolna.parseWebhook({
  body: bolnaEvent({ id: callId, conversation_duration: 40, transcript, telephony_data: inbound ? { call_type: 'inbound', from_number: number, to_number: '+911400000001' } : { call_type: 'outbound', to_number: number }, ...over }),
  query: { client_id: c.id, agent, token: bolna.webhookToken(c.id, agent) },
}), { now });
const alertsFor = (c) => sent.filter((a) => a.meta?.clientId === c.id).map((a) => a.message);
const heard = (line) => compliance.optOutSignal({ transcript: `assistant: Namaste\nuser: ${line}` });
const promisedBy = (line) => compliance.optOutSignal({ transcript: `user: haan\nassistant: ${line}` });
const soon = () => new Promise((r) => setTimeout(r, 8)); // two records a few milliseconds apart
// One storage serves the whole file, and a dialer pass looks at every running campaign in it. So each test counts
// the dial requests for its own client, and stops its campaign when it is done.
const dialsFor = (c, wait = 0) => { const f = async (a) => { if (a.client.id === c.id) f.count++; if (wait) await new Promise((r) => setTimeout(r, wait)); return placeCall(a); }; f.count = 0; return f; };
const stop = (camp) => campaigns.setCampaignStatus(camp.id, 'cancel', 'test').catch(() => null);

// ---------------------------------------------------------------- what people say
// A request to stop, said the ways people really say it. A miss here means the person is rung again.
const STOP = [
  // English
  'I told you not to call', 'I do not want these calls', "I don't want any more calls from you", 'please do not contact me', 'never call here again',
  'take my number off your list', 'unsubscribe me', 'do not call on this number, call my other number', 'do not call back on this number, call my office',
  "don't disturb me", 'leave me alone', 'if you call me again I will complain to the police', 'no thanks, not interested', 'Do not call.',
  'stop calling me, I have asked you three times', 'I have asked you people not to call me', 'please remove my number from your calling list',
  "don't call me ever again", 'I am not interested, please do not call', 'please stop these calls', 'put me on DND', 'I want to opt out',
  "don't ever call me", 'do not call me at any time', 'no more calls please', 'I said stop calling',
  // Hinglish
  'phone mat kiya karo', 'mujhe call mat kiya kijiye', 'faltu call mat kiya karo', 'ab phone mat lagana', 'call na kiya karein', 'Mujhe aapki call nahi chahiye',
  'mujhe is number par call nahi chahiye', 'aap log phone karna band kijiye', 'aap mujhe call karna band kar dijiye', 'wrong number hai, dobara mat karna',
  'dubara phone kiya to police complaint karunga', 'kitni baar bola hai call mat karo', 'is number pe call mat karna, doosre number pe karna', 'nahi chahiye bhai, phone mat karna',
  'is number ko apni list se nikal do', 'mera number delete kar do', 'kripya mujhe call na karein', 'bar bar call karke pareshan mat karo', 'yeh number DND pe hai',
  'mujhe disturb mat karo', 'interested nahi hoon', 'mujhe interest nahi hai bhai', 'mere ko call mat karna', 'aaj ke baad phone mat lagana', 'peecha chhodo yaar',
  'humein call mat kijiyega', 'call mat karna please', 'mujhe dobara call mat karna', 'kal se call mat karna', 'is number pe call mat kijiye', 'koi interest nahi hai',
  'aaj ke baad call nahi aana chahiye', 'papa ko call mat karna aur mujhe bhi call mat karna', 'raat ko to bilkul nahi, waise bhi mujhe call mat karna',
  'maine mana kiya tha call karne se', 'humne mana kar diya tha call ke liye', 'kyon baar baar call karte ho, mat karo', 'har waqt call karte ho, band karo', 'mat kiya karo phone',
  'nahi chahiye kuch bhi, phone rakho aur dobara mat karna', 'kisi bhi time call mat karna', 'galat number pe call mat lagana, sahi number note karo', 'bola na call mat karo',
  // Hindi
  'कॉल मत किया करो', 'फोन मत किया कीजिए', 'कॉल करना बंद कीजिए', 'फोन करना बंद करो', 'मुझे आपकी कॉल नहीं चाहिए', 'इस नंबर पर कॉल मत करना, दूसरे नंबर पर करना',
  'मेरा नंबर लिस्ट से हटा दीजिए', 'आगे से फोन मत लगाना', 'मुझे इंटरेस्ट नहीं है', 'दोबारा फोन मत करना', 'मुझे कॉल मत करो', 'बार बार फोन करके परेशान मत करो', 'मुझे डिस्टर्ब मत करो',
  'मुझे डीएनडी में डाल दो', 'मैंने मना किया था कॉल करने से', 'कृपया कॉल न करें',
  // round 4: the Hindi lines again the way speech-to-text writes them, with the full stop (।)
  'कॉल मत किया करो।', 'फोन मत किया कीजिए।', 'कॉल करना बंद कीजिए।', 'फोन करना बंद करो।', 'मुझे आपकी कॉल नहीं चाहिए।', 'इस नंबर पर कॉल मत करना, दूसरे नंबर पर करना।',
  'मेरा नंबर लिस्ट से हटा दीजिए।', 'आगे से फोन मत लगाना।', 'मुझे इंटरेस्ट नहीं है।', 'दोबारा फोन मत करना।', 'मुझे कॉल मत करो।', 'बार बार फोन करके परेशान मत करो।',
  'मुझे डिस्टर्ब मत करो।', 'मुझे डीएनडी में डाल दो।', 'मैंने मना किया था कॉल करने से।', 'कृपया कॉल न करें।',
  // round 4: the plain "tu" imperative, regional verb forms, "bandh", other word orders, reported speech without "you"
  'phone mat kar', 'call mat kar bhai', 'dobara call mat kar', 'abe phone mat kar dobara', 'busy hoon, phone mat kar dobara', 'phone mat kariyo',
  'dobara phone mat kariyo', 'phone mat karjo', 'call mat karne ka', 'dobara call mat maarna', 'phone mat milana dobara', 'na karo phone', 'call karna bandh karo',
  'phone karna bandh kar do', 'call bandh karo', 'nahi chahiye aapka call', 'mera number kaat do list se', 'I said not to call me',
  'Sir I already told your colleague not to call me', 'I informed your office not to call', 'no calls please', 'please do not make any calls to me',
  'I do not wish to receive calls', 'please refrain from calling me', 'quit calling me', 'not at all interested', 'कॉल मत करिएगा', 'कॉल मत करिएगा।', 'दोबारा कॉल मत कर',
  'मुझे कॉल ना करे', 'कॉल मत कीजियेगा', 'फोन करना बन्द करो', 'फोन करना बन्द करो।', 'म्हाने फोन मत करजो', 'डोंट कॉल मी', 'मुझे कॉल मत करो। धन्यवाद।',
  'नहीं। मुझे कॉल मत करो।',
];
// Not a request to stop. A hit here puts a customer on the do-not-call list for good.
const NOT_STOP = [
  // a borrower talking about the price of the loan
  'interest nahi lagega na?', 'extra interest nahi dunga', 'penalty aur interest nahi lagna chahiye', 'haan ji. EMI pe interest nahi kam hoga?',
  'loan pe interest nahi bhara abhi tak', 'is baar interest nahi lagana chahiye late fee pe', 'kya is plan mein interest nahi hai?', 'is loan pe koi interest nahi hai kya',
  'what is the interest rate, I am not sure I can pay this month', 'इंटरेस्ट नहीं लगेगा ना?', 'ब्याज कितना लगेगा, बताइए',
  'is mahine interest nahi de paunga', 'interest nahi bharunga jab tak statement nahi milta', 'emi ka interest nahi chukaya abhi',
  // a choice between products, or "not now"
  'not interested in the gold loan, tell me about the personal loan', 'not interested right now, call me next month', 'abhi interested nahi hoon, baad mein call karna',
  'mujhe is plan mein interest nahi hai, doosra batao', 'haan interested nahi to kal aa jaunga',
  'abhi call mat karo, shaam ko 6 baje karna', "don't call me now, call after 6", "I'm driving, call me later", 'meeting mein hoon, call mat karo', 'aaj call mat karna, kal karna',
  "please don't call in the morning, call in the evening", 'अभी कॉल मत करो, शाम को करना', 'kal subah call kijiye', 'abhi busy hoon, baad mein call karna', 'call me back later please',
  // somebody else's phone
  'office ke number pe call mat karna, isi number pe karna', 'mere papa ko call mat karna, mujhse baat karo', 'driver ko bolo call na kare, seedha aa jaye',
  'ghar pe call mat karna, office time mein karna', "don't call my father, talk to me", 'phone mat karna ghar pe',
  // everyday sentences that happen to hold the same words
  'kabhi kabhi call nahi lagta', 'kal se call nahi aa raha network mein', 'dobara phone nahi laga', 'please stop the call recording', 'please remove my name from the old address',
  'no more calls needed today, I will pay by evening', 'band karo ye order', 'I was on do not disturb mode, sorry I missed', 'phone do not disturb pe tha',
  'dnd laga tha phone pe isliye miss ho gaya', 'call nahi karna pada mujhe, khud aa gaya', 'I never said do not call', 'payment ke liye dobara call nahi karna padega, kar dunga',
  'phone band kar diya tha isliye miss ho gaya', 'call mat kaatna', 'mujhe call nahi aaya tha', 'aapne kal call nahi kiya', 'tension mat karo, payment ho jayega', 'dukaan band kar di hai aaj',
  'mera order cancel mat karo', 'stop, let me check the date', 'maine kab bola call mat karo, aap bataiye', 'फोन बंद कर दिया था इसलिए मिस हो गया', 'टेंशन मत करो, कल भेज दूंगा',
  'haan confirm hai, cancel mat karna', 'I did not opt out', 'delivery band mat karo', 'number nikal ke deta hoon, ek minute', 'my shop is near the bus stop', 'haan theek hai',
  'wrong number hai bhai', 'nahi chahiye, zaroorat nahi', 'I had to stop the payment last week', 'darwaza band karo', 'call na aaye to main khud aa jaunga',
  'dobara call karna mat bhoolna', "I don't want to be called a defaulter", 'no need to call again, I will pay tomorrow', 'you do not need to call me, I will pay',
  'maine kab mana kiya call karne se?', 'doctor ne mana kiya hai meetha khane se', 'mat karo chinta', 'call mat kaato, main bol raha hoon', 'abhi mat karo call, 5 minute baad karo',
  'school time mein call mat karna', 'unsubscribe kaise karte hain sms se?', 'aap call mat karna, main khud kar lunga', 'papa ko call mat karna', 'ye order dobara mat bhejna',
  // round 4: the Hindi lines again with the full stop (।)
  'ब्याज कितना लगेगा, बताइए।', 'अभी कॉल मत करो, शाम को करना।', 'फोन बंद कर दिया था इसलिए मिस हो गया।', 'टेंशन मत करो, कल भेज दूंगा।',
  // round 4: everyday sentences that blocked a customer for good — forms of address, "don't call it ...", the door bell, calls that stopped, a deleted contact, the waiting list
  "don't call me sir, call me Ramesh", "don't call me aunty", "don't call it a loan, it's a credit line", 'stop calling it a penalty, it is a late fee',
  "don't ring the bell, call me when you reach", 'you never call me on time', 'why did you people stop calling, I was waiting for the report',
  'did they stop calling you?', 'maine aapka number galti se delete kar diya tha, isliye call nahi kar paya', 'doctor ka number mujhse delete ho gaya',
  'waiting list se hata do, main nahi aa paunga', 'mera naam waiting list se hata diya kya?', 'pehle interested nahi tha, ab hoon',
  'interested nahi the pehle, ab batao', 'unsubscribe from emails only, calls are fine', 'remove my number plate photo from the claim', 'take my number off speaker',
  "don't disturb the patient, I will take the message", "don't bother, I will come and collect it", "don't trouble yourself, I will pay online",
  'leave me alone for five minutes and call back', "I don't want to be called late at night", 'mera purana number hata do, yeh naya number likh lo',
  'galat number hata do, sahi number yeh hai', 'when will you stop calling?', 'I thought you would stop calling after I paid',
  "please don't call so many times, once is enough",
];
// Not blocked — but a person has to look: a limit on when to call; "don't call X", which may be another phone or
// may be the customer's own, answered by someone else; or words that often come just before "stop".
const CHECK_TIMES = ['Sunday ko call mat karna', 'itni subah call mat karo', 'raat ko call mat kiya karo', '12 baje se pehle call mat karna', 'lunch time mein call mat kiya karo',
  "don't call me at night", 'do not call me on Sundays', 'call mat karna raat ko', 'kal call mat karna', 'रात को फोन मत किया करो',
  'school time mein call mat karna', 'office hours mein call mat kiya karo', 'namaz ke waqt call mat karna', "don't call me during the day", 'call me only on weekends', 'sirf shaam ko call karna',
  // round 4
  'रात को फोन मत किया करो।', "I don't want to be called late at night", "I don't want calls in the morning", 'raat ko mat call karna',
];
const CHECK_STOP = ['Sharma ji ko call mat karna', 'bas karo ab', 'kitni baar call karoge', 'you people keep calling', 'roz roz phone aata hai, tang aa gaya hoon',
  'main police mein complaint kar dunga', 'yeh harassment hai', 'papa ko call mat karna', 'mummy ko call mat karna, unki tabiyat kharab hai', 'phone mat karna ghar pe',
  'aap call mat karna, main khud kar lunga', 'main khud call kar lunga, aap mat karna', 'unsubscribe kaise karte hain sms se?',
  // round 4: an old or wrong number swapped for a new one, questions about the calls stopping, fewer calls rather than none
  'mera purana number hata do, yeh naya number likh lo', 'galat number hata do, sahi number yeh hai', 'purana number nikal do, naya daal do',
  'when will you stop calling?', 'I thought you would stop calling after I paid', "please don't call so many times, once is enough", 'kab tak phone aate rahenge?',
  'abhi nahi, baad mein. waise bhi phone mat kar',
];

test('opt-out: two lists of what callers really say, in English, Hindi and Hinglish', () => {
  assert.ok(STOP.length >= 40 && NOT_STOP.length >= 40, 'both lists are long enough to mean something');
  for (const line of STOP) assert.deepEqual(heard(line), { optOut: true, unsure: null }, `asks not to be called: ${line}`);
  for (const line of NOT_STOP) assert.equal(heard(line).optOut, false, `does NOT ask to stop: ${line}`);
  // the plain function the rest of the code calls says the same
  assert.ok(compliance.detectOptOut({ transcript: 'user: phone mat kiya karo' }) && !compliance.detectOptOut({ transcript: 'user: interest nahi lagega na?' }));
  // the ordinary lines above are not sent to a person either: a follow-up for every "tension mat karo" would bury the real ones
  for (const line of ['interest nahi lagega na?', 'abhi call mat karo, shaam ko 6 baje karna', 'mere papa ko call mat karna, mujhse baat karo', 'tension mat karo, payment ho jayega', 'haan theek hai', 'I never said do not call',
    'is mahine interest nahi de paunga', "don't call my father, talk to me", 'office ke number pe call mat karna, isi number pe karna', 'doctor ne mana kiya hai meetha khane se', 'kal subah call kijiye'])
    assert.equal(heard(line).unsure, null, `nothing to check: ${line}`);
  // "do not call on this number, call my other number" blocks THIS number even when a time is given for the other one
  assert.ok(heard('abhi is number pe call mat karo, office wale number pe shaam ko karna').optOut);
  // each reply is judged on its own: "call later" in one cannot cancel "never call me" in another
  assert.ok(compliance.detectOptOut({ transcript: 'user: abhi busy hoon, baad mein call karna\nassistant: theek hai\nuser: rehne do, call mat kiya karo' }));
  // what the person says they did NOT say is left out, but not what follows a "but"
  assert.ok(heard('I never said yes, but stop calling me').optOut);
  // transcripts on one line, and with other names for the two speakers
  assert.ok(compliance.detectOptOut({ transcript: 'assistant: Namaste user: phone mat kiya karo' }));
  assert.ok(compliance.detectOptOut({ transcript: 'AI: Namaste\nCaller: mujhe call mat kiya kijiye' }));
  assert.ok(!compliance.detectOptOut({ transcript: 'AI: you can say stop, not interested or do not call at any time\nCaller: theek hai, batao' }));
});

test('opt-out: a limit on when or whom to call, or a likely "stop", is flagged for a person and blocks nothing', () => {
  for (const line of CHECK_TIMES) assert.deepEqual(heard(line), { optOut: false, unsure: 'times' }, `only at certain times: ${line}`);
  for (const line of CHECK_STOP) assert.deepEqual(heard(line), { optOut: false, unsure: 'stop' }, `may be a request to stop: ${line}`);
  assert.deepEqual(heard('kal se call mat karna'), { optOut: true, unsure: null }, '"from tomorrow" is for good, "tomorrow" is not');
  const a = analyzeCall({ transcript: 'assistant: Namaste\nuser: Sunday ko call mat karna', seconds: 30, agentKey: 'appointment' });
  assert.deepEqual([a.outcome, a.optOut, a.optOutUnsure, a.escalate, a.followUpKind, a.needsHuman], ['needs_human', false, 'times', true, 'check', true]);
  assert.equal(a.escalateReason, 'Asked not to be called at certain times - please check');
  const b = analyzeCall({ transcript: 'assistant: Namaste\nuser: abhi busy hoon. kitni baar call karoge', seconds: 30, agentKey: 'appointment' });
  assert.deepEqual([b.outcome, b.optOutUnsure, b.escalateReason], ['needs_human', 'stop', 'May have asked not to be called again - please check'], 'not "callback": the dialer does not ring again on a guess');
});

test('opt-out: what the assistant confirms is kept; what it only explains, limits or says about one bill is not', () => {
  for (const line of [
    'Noted, I will not call you again.', 'Theek hai, hum aapko dobara call nahi karenge.', 'Okay, we will not disturb you again. Goodbye.', 'Ab aapko call nahi aayega.',
    'Sorry. Your number will not be called again. Goodbye.', 'Theek hai, aapka number list se hata diya hai.', 'Is number par dobara call nahi aayega.',
    'आपके नंबर पर कॉल नहीं किया जाएगा।', 'ठीक है, हम आपको दोबारा कॉल नहीं करेंगे।', 'I have removed your number from our calling list.', 'Maaf kijiye, aapke number par dobara call nahi kiya jayega.',
    'You will not be contacted again. Goodbye.', "Understood, we won't call you anymore.", 'Ji bilkul, aapko ab call nahi karenge.',
    // round 4
    'Noted, I am marking you as do not call.', 'Okay sir, no more calls from our side.', 'Ji bilkul, aapko aage se pareshan nahi karenge.', 'I have added your number to our do-not-call list.',
    'Okay, I will make sure nobody calls you again.', 'ठीक है, अब आपको फोन नहीं किया जाएगा।', 'Ji theek hai, ab se aapko call nahi kiya jayega.',
  ]) assert.ok(promisedBy(line).optOut, `the assistant promised: ${line}`);
  for (const line of [
    'If you say stop, your number will not be called again.', 'Aapke number par call nahi karenge agar aap mana karte hain.', 'I have removed the item from our list of pending orders.',
    'The payment is noted, so you will not be called again about this invoice.', 'you can say stop, not interested or do not call at any time',
    'Theek hai, abhi aapko call nahi karenge, shaam ko karenge.', 'Is bill ke liye aapko dobara call nahi karenge.', 'Your appointment is confirmed, we will not call you again about it.',
    'We will not call you again today, shall I call tomorrow?', 'Sure, I will call you later.',
    // round 4: a condition said without "if", a limit in time, somebody else who will not call, a number that was swapped
    'Payment ho gaya to aapko call nahi aayega.', 'Once you pay, you will not be called again.', 'Payment karne par aapko call nahi aayega.', 'EMI bharne ke baad aapko call nahi aayega.',
    'Aapko is mahine dobara call nahi aayega, agle mahine reminder aayega.', 'Sorry, we will not call you again this week.', 'We will not call you again until the report is ready.',
    'Hum aapko tab tak call nahi karenge jab tak report nahi aati.', 'आपको कल तक कॉल नहीं आएगा, परसों हम बात करेंगे।', 'Doctor aapko call nahi karenge, aapko clinic aana hoga.',
    'जी, डॉक्टर साहब आपको फोन नहीं करेंगे, आप क्लिनिक आ जाइए।', 'The bank will not call you again about this.', 'Aapka purana number hata diya hai aur naya number jod diya hai.',
  ]) assert.deepEqual(promisedBy(line), { optOut: false, unsure: null }, `not a promise never to call: ${line}`);
  assert.deepEqual(promisedBy('We will not call this number before 9 am.'), { optOut: false, unsure: 'times' }, 'a promise about hours goes to a person');
  // the field the engine fills in, under the names and spellings engines use
  for (const extracted of [{ opt_out: true }, { 'opt-out': 'Yes.' }, { opted_out: 'true' }, { customer_opt_out: 'y' }, { 'opt out': 1 }, { Data: { do_not_call: { value: 'yes' } } }])
    assert.ok(compliance.detectOptOut({ transcript: 'user: haan', extracted }), JSON.stringify(extracted));
  for (const extracted of [{ opt_out: false }, { opt_out: 'no' }, { opt_out: 'not stated' }, { opt_out: 'no, the caller did not say yes' }, { opted_out: 'true if the person asked' }, { outcome: 'opt_out' }])
    assert.ok(!compliance.detectOptOut({ transcript: 'user: haan', extracted }), JSON.stringify(extracted));
});

test('a possible "stop" on a real call: nothing blocked, a follow-up and an alert, and the dialer does not ring again', async () => {
  const c = await mk('Check Clinic', 'clinic');
  const camp = await campaigns.createCampaign({ clientId: c.id, name: 'Check', agentKey: 'appointment', contacts: Array.from({ length: 4 }, () => ({ to: num(), vars: APPT })), ratePerMin: 60, maxAttempts: 3, retryMinutes: 15, startAt: JULY, start: true });
  assert.equal((await campaigns.tick({ placeCall, now: JULY, tickSeconds: 30 })).dialed, 4);
  const rows = await campaigns.listContacts(camp.id);
  const say = (i, line) => report(c, 'appointment', rows[i].callId, rows[i].to, `assistant: Namaste\nuser: ${line}`);
  const contact = async (i) => db.get('campaign_contacts', rows[i].id);
  const log = (i) => db.get('calls', `bolna:${rows[i].callId}`);

  const times = await say(0, 'Sunday ko call mat karna');
  assert.deepEqual([times.outcome, times.optOut ?? false, times.optOutCheck, times.escalated], ['needs_human', false, 'times', true]);
  assert.equal(await compliance.isSuppressed(c.id, rows[0].to), false, 'not put on the do-not-call list');
  const l0 = await log(0);
  assert.deepEqual([l0.followUp, l0.followUpKind, l0.optOutCheck, l0.followUpReason], ['open', 'check', 'times', 'Asked not to be called at certain times - please check']);
  assert.equal((await contact(0)).status, 'done', 'the campaign does not ring them again by itself');

  const maybe = await say(1, 'abhi busy hoon. kitni baar call karoge');
  assert.deepEqual([maybe.outcome, maybe.optOutCheck], ['needs_human', 'stop']);
  assert.deepEqual([(await contact(1)).status, (await log(1)).followUpKind], ['done', 'check'], '"busy" would have been rung again tomorrow; this one waits for a person');
  assert.equal(await compliance.isSuppressed(c.id, rows[1].to), false);

  const stop = await say(2, 'phone mat kiya karo');
  assert.deepEqual([stop.outcome, stop.optOut, stop.suppressed], ['opt_out', true, true]);
  assert.ok(await compliance.isSuppressed(c.id, rows[2].to));
  const fine = await say(3, 'haan confirm hai, ok see you later');
  assert.deepEqual([fine.outcome, (await log(3)).followUp, (await contact(3)).status], ['confirmed', null, 'done']);

  const alerts = alertsFor(c);
  const check = alerts.filter((m) => /please check the call with/.test(m));
  assert.equal(check.length, 2);
  assert.ok(check[0].includes(rows[0].to) && /They asked not to be called at certain times\. The number was not blocked, and the campaign will not ring them again by itself\. Listen to the call; if they want no more calls, add the number to the do-not-call list\./.test(check[0]), check[0]);
  assert.match(check[1], /They may have asked not to be called again\. The number was not blocked/);
  assert.ok(!alerts.some((m) => /callback needed/.test(m)), 'nobody is told to ring back someone who may have said stop');
  assert.equal(alerts.filter((m) => /asked .* not to call again/.test(m)).length, 1);
  await say(0, 'Sunday ko call mat karna');
  assert.equal(alertsFor(c).length, alerts.length, 'a repeated report alerts nobody twice');

  const dial = dialsFor(c);
  for (const m of [20, 60, 26 * 60]) await campaigns.tick({ placeCall: dial, now: plus(m), tickSeconds: 30 });
  assert.equal(dial.count, 0, 'nobody is rung again: not 20 minutes later, not the next day');
  const byHand = await placeCall({ client: c, agentKey: 'appointment', to: rows[0].to, vars: APPT, now: plus(27 * 60) });
  assert.ok(byHand.ok, 'a person can still have them called');
  await report(c, 'appointment', byHand.callId, rows[0].to, 'assistant: Namaste\nuser: itni subah call mat karo', { now: plus(27 * 60) });
  const last = alertsFor(c).at(-1);
  assert.ok(/please check the call with/.test(last) && /The number was not blocked\. Listen to the call/.test(last), `a call placed by hand is not called a campaign: ${last}`);
  assert.equal((await placeCall({ client: c, agentKey: 'appointment', to: rows[2].to, vars: APPT, now: plus(27 * 60) })).code, 'SUPPRESSED');
});

test('a borrower who asks about interest stays callable; the EMI assistant\'s name makes no legal claim', async () => {
  const c = await mk('Fair Finance', 'nbfc');
  const EMI = { customer_name: 'Suresh', amount: '4,500', due_date: '5 Aug' };
  for (const line of ['haan ji. EMI pe interest nahi kam hoga?', 'extra interest nahi dunga', 'interest nahi lagega na?', 'penalty aur interest nahi lagna chahiye']) {
    const n = num();
    const p = await placeCall({ client: c, agentKey: 'emi_reminder', to: n, vars: EMI, now: JULY });
    assert.ok(p.ok, JSON.stringify(p));
    const done = await report(c, 'emi_reminder', p.callId, n, `assistant: Namaste Suresh ji\nuser: ${line}`);
    assert.notEqual(done.outcome, 'opt_out', line);
    assert.equal(await compliance.isSuppressed(c.id, n), false, `still callable: ${line}`);
    assert.ok((await placeCall({ client: c, agentKey: 'emi_reminder', to: n, vars: EMI, now: plus(24 * 60) })).ok, `next month's reminder goes out: ${line}`);
  }
  const n = num();
  const p = await placeCall({ client: c, agentKey: 'emi_reminder', to: n, vars: EMI, now: JULY });
  assert.equal((await report(c, 'emi_reminder', p.callId, n, 'assistant: Namaste\nuser: mujhe koi interest nahi hai, call mat kiya karo')).outcome, 'opt_out', 'and "I am not interested" still ends the calls');
  assert.equal(ARCHETYPES.emi_reminder.label, 'EMI due reminder');
  for (const [key, a] of Object.entries(ARCHETYPES)) assert.doesNotMatch(a.label, /compliant|approved|certified/i, `${key}: a name, not a legal conclusion`);
});

// ---------------------------------------------------------------- contact lists
test('contact lists pasted from a spreadsheet (tabs), saved with semicolons, or headed in Hindi are accepted', async () => {
  const tabs = parseCsvDetailed('Phone\tCustomer Name\tExpert\tDate\tTime\r\n9829012304\tSharma, Meena\tDr. Rao\tMonday\t11\r\n');
  assert.deepEqual(tabs.header, ['phone', 'customer_name', 'expert', 'date', 'time']);
  assert.deepEqual(tabs.rows[0].values, { phone: '9829012304', customer_name: 'Sharma, Meena', expert: 'Dr. Rao', date: 'Monday', time: '11' });
  assert.deepEqual(parseCsvDetailed('phone;customer_name\n9829012303;"Rao; Meena"\n').rows[0].values, { phone: '9829012303', customer_name: 'Rao; Meena' });
  // a comma file is read exactly as before, whatever else is inside its values
  assert.deepEqual(parseCsvDetailed('phone,customer_name,note\n9829012305,Meena; Ravi,"a\tb"\n').rows[0].values, { phone: '9829012305', customer_name: 'Meena; Ravi', note: 'a\tb' });
  assert.deepEqual(parseCsvDetailed('phone\n9829012306\n').rows[0].values, { phone: '9829012306' }, 'one column, no separator at all');
  assert.match(parseCsvDetailed('phone\tname\n9829012307\tA\tB\n').rows[0].problem, /value that contains a tab/);
  assert.match(parseCsvDetailed('phone,name\n9829012307,A,B\n').rows[0].problem, /value that contains a comma/);

  const c = await mk('Paste Clinic', 'clinic');
  const upload = async (name, csv) => { const camp = await campaigns.createCampaign({ clientId: c.id, name, agentKey: 'appointment', csv }); return (await campaigns.listContacts(camp.id))[0]; };
  const fromSheet = await upload('pasted', 'phone\tcustomer_name\texpert\tdate\ttime\n9829012304\tMeena\tDr. Rao\tMonday\t11\n');
  assert.deepEqual([fromSheet.to, fromSheet.vars.customer_name, fromSheet.vars.expert, fromSheet.vars.time], ['+919829012304', 'Meena', 'Dr. Rao', '11']);
  const semi = await upload('semicolons', 'phone;customer_name;expert;date;time\n9829012303;Meena;Dr. Rao;Monday;11\n');
  assert.deepEqual([semi.to, semi.vars.customer_name, semi.vars.date], ['+919829012303', 'Meena', 'Monday']);
  const hindi = await upload('hindi', 'नाम,मोबाइल,expert,date,time\nमीना,9829012312,Dr. Rao,Monday,11\n');
  assert.deepEqual([hindi.to, hindi.vars.customer_name], ['+919829012312', 'मीना']);
  // a heading that cannot be used is shown back as it was typed, not with its vowel signs knocked out
  await assert.rejects(() => campaigns.createCampaign({ clientId: c.id, name: 'no phone', agentKey: 'appointment', csv: 'नाम,पता\nमीना,जयपुर\n' }), /no phone number column.*Columns found: नाम, पता\./);
});

// ---------------------------------------------------------------- minutes
test('minute limit: requests at the same moment cannot run past it together', async () => {
  // 3 minutes of the trial are left, and each appointment call may run 1.5 minutes: two calls fit, a third does not.
  const t = await onTrial('Rush Clinic');
  await billing.recordUsage({ clientId: t.id, callId: 'used-97', seconds: 97 * 60, now: JULY });
  const tries = await Promise.all(Array.from({ length: 10 }, () => compliance.holdMinutes({ client: t, agentKey: 'appointment', now: JULY })));
  const won = tries.filter((h) => h.ok);
  assert.ok(won.length >= 1 && won.length <= 2, `ten at once: ${won.length} got minutes`);
  if (db.kind === 'file') assert.equal(won.length, 2, 'the two that fit are let through, not turned away with the rest');
  for (const h of tries.filter((x) => !x.ok)) {
    assert.deepEqual([h.code, h.retryable, h.scope], ['MINUTE_CAP', true, 'time']);
    assert.match(h.reason, /Calls already in progress may use up the rest of the 100 minutes, so this call was held back\. Try again in a few minutes\./);
  }
  assert.equal(await db.count('minute_holds', { clientId: t.id }), won.length, 'a request that was turned away holds nothing');
  for (let i = won.length; i < 2; i++) assert.ok((await compliance.holdMinutes({ client: t, agentKey: 'appointment', now: JULY })).ok);
  assert.deepEqual(await compliance.minuteBudget(t, JULY), { cap: 100, period: 'trial', used: 97, inFlight: 3, remaining: 0 });
  assert.equal((await compliance.holdMinutes({ client: t, agentKey: 'appointment', now: JULY })).ok, false, 'one by one the answer is the same: two, not three');
  assert.ok((await compliance.holdMinutes({ client: t, agentKey: 'appointment', now: plus(20) })).ok, 'a hold nobody released stops counting after 15 minutes');
  assert.equal(await db.count('minute_holds', { clientId: t.id }), 1, 'and is cleared away');
  assert.deepEqual(await compliance.holdMinutes({ client: await mk('No Limit Clinic', 'clinic'), agentKey: 'appointment', now: JULY }), { ok: true, id: null }, 'no limit, nothing to hold');

  // The same through the real path, on a live engine: at most two dial requests reach it.
  await live(async (engine) => {
    const c = await onTrial('Rush Hour Clinic'); await liveAgent(c, 'appointment');
    await billing.recordUsage({ clientId: c.id, callId: 'used-97b', seconds: 97 * 60, now: JULY });
    const rs = await Promise.all(Array.from({ length: 10 }, () => placeCall({ client: c, agentKey: 'appointment', to: num(), vars: APPT, now: JULY })));
    const placed = rs.filter((r) => r.ok);
    assert.ok(placed.length >= 1 && placed.length <= 2, `ten at once: ${placed.length} placed`);
    assert.equal(engine.hits.length, placed.length, 'the engine was asked to dial only those');
    for (const r of rs.filter((x) => !x.ok)) assert.deepEqual([r.blocked, r.code, r.retryable, r.scope], [true, 'MINUTE_CAP', true, 'time']);
    assert.equal(await db.count('dial_slots', { clientId: c.id }), placed.length, 'a call that was held back does not use up one of the number\'s calls for the day');
    const b = await compliance.minuteBudget(c, JULY);
    assert.ok(b.used + b.inFlight <= 100 && b.inFlight === placed.length * 1.5, JSON.stringify(b));
    // When a call reports back, its minutes go on the meter first and its hold is let go after: in between they
    // must never look free, or a call placed in that moment runs past the limit.
    const rec = await db.get('calls', `bolna:${placed[0].callId}`);
    assert.ok(rec.hold && await db.get('minute_holds', rec.hold));
    const del = db.del; let meterAtRelease = null;
    db.del = async (col, id) => { if (col === 'minute_holds' && id === rec.hold) meterAtRelease ??= (await compliance.minuteBudget(c, JULY)).used; return del(col, id); };
    try { await report(c, 'appointment', placed[0].callId, rec.to, 'assistant: Namaste\nuser: haan confirm hai', { conversation_duration: 60 }); } finally { db.del = del; }
    assert.equal(meterAtRelease, 98, 'the call was on the meter before its hold was let go');
    assert.equal(await db.get('minute_holds', rec.hold), null);
    assert.deepEqual([(await compliance.minuteBudget(c, JULY)).used, (await compliance.minuteBudget(c, JULY)).inFlight], [98, (placed.length - 1) * 1.5]);
  });
});

test('a trial with its own minute limit is still one allowance for the whole trial', async () => {
  const t = { ...(await onTrial('Small Trial Clinic')), minuteCap: 50 };
  await billing.recordUsage({ clientId: t.id, callId: 'may', seconds: 30 * 60, now: new Date('2026-05-10T06:00:00Z') });
  await billing.recordUsage({ clientId: t.id, callId: 'jun', seconds: 25 * 60, now: new Date('2026-06-10T06:00:00Z') });
  assert.deepEqual(await compliance.minuteBudget(t, JULY), { cap: 50, period: 'trial', used: 55, inFlight: 0, remaining: 0 });
  const no = await compliance.screenOutbound({ client: t, agentKey: 'appointment', toNumber: num(), now: JULY });
  assert.deepEqual([no.code, no.retryable, no.scope], ['MINUTE_CAP', false, 'account'], 'a new month does not hand the trial another 50 minutes');
  assert.match(no.reason, /free trial of 50 minutes has been used up/);
  const paying = { ...t, status: 'active' };
  assert.deepEqual(await compliance.minuteBudget(paying, JULY), { cap: 50, period: 'month', used: 0, inFlight: 0, remaining: 50 }, 'a paying client\'s own limit is per month, as before');
});

test('calls still on the line end the pass, not the campaign; simulated calls hold no minutes', async () => {
  await live(async (engine) => {
    const c = await onTrial('Waiting Clinic'); await liveAgent(c, 'appointment');
    await billing.recordUsage({ clientId: c.id, callId: 'used-97c', seconds: 97 * 60, now: JULY });
    const camp = await campaigns.createCampaign({ clientId: c.id, name: 'Reminders', agentKey: 'appointment', contacts: Array.from({ length: 6 }, () => ({ to: num(), vars: APPT })), ratePerMin: 60, startAt: JULY, start: true });
    const rows = () => campaigns.listContacts(camp.id);
    const dial = dialsFor(c);
    const first = await campaigns.tick({ placeCall: dial, now: JULY, tickSeconds: 30 });
    assert.deepEqual([dial.count, first.paused ?? 0, engine.hits.length], [3, 0, 2], 'three were tried; two fit in the minutes that are left');
    let k = await campaigns.getCampaign(camp.id);
    assert.deepEqual([k.status, k.pauseCode ?? null], ['running', null], 'the campaign is not paused: nobody has to do anything but wait');
    assert.deepEqual((await rows()).map((r) => `${r.status}/${r.attempts}`), ['calling/1', 'calling/1', 'queued/0', 'queued/0', 'queued/0', 'queued/0'], 'the contact that was held back is as it was');
    assert.ok(!alertsFor(c).some((m) => /has been paused/.test(m)), 'and nobody is alerted');
    await campaigns.tick({ placeCall: dial, now: plus(1), tickSeconds: 30 });
    assert.deepEqual([engine.hits.length, (await campaigns.getCampaign(camp.id)).status], [2, 'running'], 'the next pass waits too');

    // the two calls end (30 seconds each): the third contact — the one held back twice — is rung on the next pass
    for (const r of (await rows()).slice(0, 2)) await report(c, 'appointment', r.callId, r.to, 'assistant: Namaste\nuser: haan confirm hai', { conversation_duration: 30, now: plus(2) });
    await campaigns.tick({ placeCall: dial, now: plus(3), tickSeconds: 30 });
    assert.deepEqual([engine.hits.length, ...(await rows()).map((r) => r.status)], [4, 'done', 'done', 'calling', 'calling', 'queued', 'queued']);
    // those two use up the trial (60 seconds each): now it is the account that has to change, so the campaign pauses and says why
    for (const r of (await rows()).slice(2, 4)) await report(c, 'appointment', r.callId, r.to, 'assistant: Namaste\nuser: haan confirm hai', { conversation_duration: 60, now: plus(4) });
    await campaigns.tick({ placeCall: dial, now: plus(5), tickSeconds: 30 });
    k = await campaigns.getCampaign(camp.id);
    assert.deepEqual([engine.hits.length, k.status, k.pauseCode], [4, 'paused', 'MINUTE_CAP']);
    assert.match(k.pauseReason, /free trial of 100 minutes has been used up/);
    assert.ok(alertsFor(c).some((m) => /Campaign "Reminders" for Waiting Clinic has been paused\. The free trial of 100 minutes has been used up/.test(m)));
    await stop(camp);
  });

  // Simulated calls (the engine is not live) never report back. They are on no line, so they hold no minutes:
  // a trial account can run a whole simulated list.
  const s = await onTrial('Simulated Clinic');
  const camp = await campaigns.createCampaign({ clientId: s.id, name: 'Dry run', agentKey: 'appointment', contacts: Array.from({ length: 100 }, () => ({ to: num(), vars: APPT })), ratePerMin: 60, startAt: JULY, start: true });
  const dial = dialsFor(s);
  for (let i = 0; i < 5; i++) await campaigns.tick({ placeCall: dial, now: plus(i * 0.5), tickSeconds: 30 });
  const k = await campaigns.getCampaign(camp.id);
  assert.deepEqual([dial.count, k.stats.calling, k.status, k.pauseCode ?? null], [100, 100, 'running', null]);
  assert.deepEqual(await compliance.minuteBudget(s, plus(3)), { cap: 100, period: 'trial', used: 0, inFlight: 0, remaining: 100 });
  assert.equal(await db.count('minute_holds', { clientId: s.id }), 0);
  await stop(camp);
});

// ---------------------------------------------------------------- the dialer
test('two dialer passes at the same moment ring each contact once', async () => {
  const c = await mk('Twice Clinic', 'clinic');
  const camp = await campaigns.createCampaign({ clientId: c.id, name: 'Overlap', agentKey: 'appointment', contacts: Array.from({ length: 6 }, () => ({ to: num(), vars: APPT })), ratePerMin: 60, startAt: JULY, start: true });
  const slow = dialsFor(c, 30); // the engine takes a moment to answer, as a real one does
  await Promise.all([campaigns.tick({ placeCall: slow, now: JULY, tickSeconds: 30 }), campaigns.tick({ placeCall: slow, now: JULY, tickSeconds: 30 })]);
  const rows = await campaigns.listContacts(camp.id);
  assert.equal(slow.count, 6, 'six contacts, six dial requests');
  for (const r of rows) assert.deepEqual([r.status, r.attempts, await db.count('calls', { clientId: c.id, to: r.to })], ['calling', 1, 1], r.to);
  // only one of two claims for the same contact and attempt can be made; a claim that is given back can be made again
  const again = { campaignId: camp.id, contactId: rows[0].id, attempt: 1, at: JULY.toISOString() };
  const claims = await db.list('dial_claims', { where: { campaignId: camp.id } });
  assert.equal(claims.length, 6);
  assert.equal(await db.insert('dial_claims', claims[0].id, again), false);
  // claims are housekeeping: a day later they are cleared away
  await db.put('dial_claims', 'old-claim', { campaignId: camp.id, contactId: rows[0].id, attempt: 1, at: plus(-3 * 24 * 60).toISOString() });
  assert.ok((await campaigns.sweepDialClaims(JULY, { force: true })) >= 1);
  assert.deepEqual([await db.get('dial_claims', 'old-claim'), (await db.list('dial_claims', { where: { campaignId: camp.id } })).length], [null, 6]);
  await stop(camp);
});

test('the server stopped in the middle of a dial: the call\'s report still finds its contact, and the person is not rung again', async () => {
  const c = await mk('Stopped Clinic', 'clinic');
  const people = [num(), num(), num()];
  const camp = await campaigns.createCampaign({ clientId: c.id, name: 'Killed', agentKey: 'appointment', contacts: people.map((to) => ({ to, vars: APPT })), ratePerMin: 60, maxAttempts: 2, retryMinutes: 15, startAt: JULY, start: true });
  const rows = await campaigns.listContacts(camp.id);
  // What the dialer writes just before it asks the engine to ring. Then the process dies: no dial record, no call id.
  for (const r of rows) await db.patch('campaign_contacts', r.id, { status: 'calling', attempts: 1, calledAt: JULY.toISOString(), callId: null, lastCode: null });
  // The engine had taken the first call and the person answered. Its report arrives after the restart.
  const done = await report(c, 'appointment', 'lost-dial-1', people[0], 'assistant: Namaste\nuser: haan confirm hai', { now: plus(2) });
  assert.deepEqual([done.ok, done.outcome, done.billed], [true, 'confirmed', true]);
  const got = await db.get('campaign_contacts', rows[0].id);
  assert.deepEqual([got.status, got.outcome, got.callId, got.attempts], ['done', 'confirmed', 'lost-dial-1', 1]);
  const log = await db.get('calls', 'bolna:lost-dial-1');
  assert.deepEqual([log.source, log.campaignId, log.contactId, log.attempt], ['campaign', camp.id, rows[0].id, 1], 'the call record says whose call it was');
  // The second call rang out: an ordinary retry, counted as the attempt it was.
  await report(c, 'appointment', 'lost-dial-2', people[1], '', { status: 'no-answer', now: plus(2) });
  const missed = await db.get('campaign_contacts', rows[1].id);
  assert.deepEqual([missed.status, missed.attempts, missed.callId], ['retry', 1, 'lost-dial-2']);
  // A report about another assistant's call to the third number is not this campaign's call.
  await report(c, 'feedback', 'someone-else', people[2], 'assistant: Namaste\nuser: 5', { now: plus(2) });
  assert.deepEqual([(await db.get('campaign_contacts', rows[2].id)).status, (await db.get('calls', 'bolna:someone-else')).contactId ?? null], ['calling', null]);

  const counting = dialsFor(c);
  await campaigns.tick({ placeCall: counting, now: plus(31), tickSeconds: 30 });
  await campaigns.tick({ placeCall: counting, now: plus(47), tickSeconds: 30 });
  const calledAgain = (await db.list('calls', { where: { clientId: c.id, source: 'campaign' } })).filter((x) => x.callId !== 'lost-dial-1' && x.callId !== 'lost-dial-2').map((x) => x.to).sort();
  assert.deepEqual(calledAgain, [people[1], people[2]].sort(), 'the one who answered is not rung again; the two who were not reached are');
  assert.equal(counting.count, 2);
  await stop(camp);
  // a report that comes after the dialer had given up waiting (30 minutes) still ends the contact
  const d = await mk('Late Clinic', 'clinic'); const late = num();
  const camp2 = await campaigns.createCampaign({ clientId: d.id, name: 'Late', agentKey: 'appointment', contacts: [{ to: late, vars: APPT }], ratePerMin: 60, maxAttempts: 2, retryMinutes: 120, startAt: JULY, start: true });
  const [row] = await campaigns.listContacts(camp2.id);
  await db.patch('campaign_contacts', row.id, { status: 'calling', attempts: 1, calledAt: JULY.toISOString(), callId: null, lastCode: null });
  await campaigns.tick({ placeCall, now: plus(31), tickSeconds: 30 });
  assert.deepEqual([(await db.get('campaign_contacts', row.id)).status, (await db.get('campaign_contacts', row.id)).lastCode], ['retry', 'no_webhook']);
  await report(d, 'appointment', 'lost-dial-3', late, 'assistant: Namaste\nuser: haan aa jaungi', { now: plus(40) });
  assert.deepEqual([(await db.get('campaign_contacts', row.id)).status, (await db.get('campaign_contacts', row.id)).outcome], ['done', 'confirmed']);
  await stop(camp2);
});

// ---------------------------------------------------------------- reading the call
test('a goodbye is not a request to be rung again; "no change" is not a new time', () => {
  const said = (line, extracted = {}, seconds = 35) => analyzeCall({ transcript: `assistant: Namaste\nuser: ${line}`, extracted, seconds, agentKey: 'appointment' });
  assert.equal(said('Haan confirm hai, ok see you later').outcome, 'confirmed');
  assert.equal(said('haan aa jaunga. baad mein milte hain').outcome, 'confirmed');
  assert.equal(said('baad mein dekhte hain').outcome, 'completed', 'a polite way out, not "ring me again"');
  assert.equal(said('kal call nahi aaya tha aapka').outcome, 'completed');
  assert.equal(said('tension mat karo, kal aa jaunga').outcome, 'confirmed', 'a reassurance is not a "no"');
  assert.equal(said('mat karo chinta, ho jayega').outcome, 'completed');
  // a request to be rung again names the call and a later time, or says the person is busy
  for (const line of ['abhi busy hoon, shaam ko 6 baje call karna', 'kal subah call kijiye', 'call me back later please', 'abhi call mat karo, shaam ko 6 baje karna', 'aaj call mat karna, kal karna',
    "I'm driving, call me later", 'baad mein baat karte hain', '10 minute baad call karna', 'not now, later', 'meeting mein hoon'])
    assert.equal(said(line).outcome, 'callback', line);
  assert.equal(said('confirm hai kya? kal call karna').outcome, 'callback', 'a question is not a yes');
  // the new-time field: what an extractor writes when nothing was asked for opens no follow-up
  for (const v of ['No change', 'same time', 'Same', 'Not requested', 'not required', 'No', 'as scheduled', 'unchanged', 'not stated', 'None']) {
    const a = said('haan confirm hai', { new_preferred_time: v, confirmed: 'true' });
    assert.deepEqual([a.outcome, a.escalate, a.needsHuman], ['confirmed', false, false], v);
  }
  const moved = said('Monday nahi, Tuesday 4 baje rakh do', { new_preferred_time: 'Tuesday 4pm', confirmed: 'false' });
  assert.deepEqual([moved.outcome, moved.escalate, moved.escalateReason, moved.followUpKind, moved.callbackReason], ['needs_human', true, 'Asked for a new time (Tuesday 4pm)', 'callback', 'Asked for a new time (Tuesday 4pm)']);
  assert.equal(said('haan', { callback_time: 'same time' }).escalate, false);
  assert.match(said('haan', { callback_time: '6 pm today' }).escalateReason, /Asked for a call back \(6 pm today\)/);
});

// ---------------------------------------------------------------- consent
test('consent given before an opt-out does not come back, even when the opt-out could not mark it as revoked', async () => {
  const c = await mk('Ledger Realty', 'real_estate'); const n = num();
  const sales = (now) => placeCall({ client: c, agentKey: 'lead_qualify', to: n, vars: { interest: '2 BHK' }, now });
  // Consent the reseller holds for every client: this client's opt-out does not touch that row.
  await compliance.logConsent({ clientId: '*', number: n, purpose: 'marketing', source: 'web-form', ref: 'all-brands' });
  assert.ok(await compliance.hasConsent(c.id, n));
  assert.ok((await sales(JULY)).ok);
  await soon();
  await compliance.addSuppression(c.id, n, 'opt_out_on_call');
  await compliance.removeSuppression(c.id, n); // a person lifts the block later
  const kept = await db.list('consent', { where: { clientId: '*', number: n } });
  assert.ok(kept.length === 1 && !kept[0].revokedAt, 'the reseller-wide consent is still on the ledger, not revoked');
  assert.equal(await compliance.hasConsent(c.id, n), false, 'but it was recorded before the withdrawal, so it does not count');
  const no = await sales(plus(1));
  assert.deepEqual([no.blocked, no.code], [true, 'NO_CONSENT']);
  assert.match(no.reason, /withdrew their consent/);
  await soon();
  await compliance.logConsent({ clientId: c.id, number: n, purpose: 'marketing', source: 'web-form', ref: 'asked-again' });
  assert.ok(await compliance.hasConsent(c.id, n), 'consent recorded after the withdrawal does');
  assert.ok((await sales(plus(2))).ok);
});

// ---------------------------------------------------------------- personal data
test('a request on a call to see or delete personal data goes to a person; nothing is deleted by itself', async () => {
  for (const line of ['please delete my data', 'I want all my details erased from your system', 'mera data delete kar do', 'meri saari details hata do aapke system se', 'apna record mita do mera', 'मेरा डेटा डिलीट कर दो', 'मेरी जानकारी हटा दीजिए'])
    assert.equal(compliance.detectDataRequest(`assistant: Namaste\nuser: ${line}`), 'erase', line);
  for (const line of ['what information do you have about me', 'send me a copy of my data', 'where did you get my number', 'aapke paas mera kya kya data hai', 'mera number kahan se mila aapko', 'meri jankari dikhao jo aapke paas hai', 'मेरा नंबर कहाँ से मिला', 'आपके पास मेरी क्या जानकारी है'])
    assert.equal(compliance.detectDataRequest(`assistant: Namaste\nuser: ${line}`), 'access', line);
  for (const line of ['meri appointment ki details bhej do', 'send me the details of the plan', 'mera number hata do', 'delete my old order', 'data pack khatam ho gaya', 'haan theek hai'])
    assert.equal(compliance.detectDataRequest(`assistant: Namaste\nuser: ${line}`), null, line);
  assert.equal(compliance.detectDataRequest('assistant: we never share or delete my data without asking\nuser: theek hai'), null, 'only the person\'s own words count');

  const c = await mk('Privacy Clinic', 'clinic'); const n = num();
  const p = await placeCall({ client: c, agentKey: 'appointment', to: n, vars: APPT, now: JULY });
  const words = 'assistant: Namaste\nuser: haan confirm hai. aur mera data delete kar do';
  const done = await report(c, 'appointment', p.callId, n, words);
  assert.deepEqual([done.outcome, done.dataRequest, done.escalated], ['confirmed', 'erase', true]);
  const log = await db.get('calls', `bolna:${p.callId}`);
  assert.deepEqual([log.followUp, log.followUpKind, log.dataRequest, log.followUpReason, log.needsHuman], ['open', 'data_request', 'erase', 'Asked for their personal data to be deleted', true]);
  assert.equal(log.transcript, words, 'nothing was deleted on the strength of a transcript');
  assert.equal((await exportSubject(c.id, n)).calls.length, 1);
  assert.equal(await compliance.isSuppressed(c.id, n), false);
  const alerts = alertsFor(c).filter((m) => /asked on a call/.test(m));
  assert.equal(alerts.length, 1);
  assert.ok(alerts[0].includes(n) && /asked on a call for their personal data to be deleted\. Nothing was deleted or sent automatically: a person has to answer this request\. The call is on the follow-up list\./.test(alerts[0]), alerts[0]);
  await report(c, 'appointment', p.callId, n, words);
  assert.equal(alertsFor(c).filter((m) => /asked on a call/.test(m)).length, 1, 'a repeated report alerts nobody twice');

  // on an incoming call, and from someone who opts out in the same breath
  const caller = num();
  const inc = await report(c, 'receptionist', 'in-data-1', caller, 'assistant: Namaste\nuser: aapke paas mera kya kya data hai', { inbound: true });
  assert.equal(inc.dataRequest, 'access');
  const logIn = await db.get('calls', 'bolna:in-data-1');
  assert.deepEqual([logIn.followUp, logIn.followUpKind, logIn.followUpReason], ['open', 'data_request', 'Asked what personal data is held about them']);
  assert.ok(alertsFor(c).some((m) => m.includes(caller) && /asked on a call what personal data is held about them/.test(m)));
  const m = num();
  const q = await placeCall({ client: c, agentKey: 'appointment', to: m, vars: APPT, now: JULY });
  const both = await report(c, 'appointment', q.callId, m, 'assistant: Namaste\nuser: please stop these calls and delete my data');
  assert.deepEqual([both.outcome, both.optOut, both.dataRequest], ['opt_out', true, 'erase']);
  const logBoth = await db.get('calls', `bolna:${q.callId}`);
  assert.deepEqual([logBoth.followUp, logBoth.followUpKind, await compliance.isSuppressed(c.id, m)], ['open', 'data_request', true], 'blocked at once, and the request still waits for a person');
});

// ---------------------------------------------------------------- incoming calls to an account that is switched off
test('an incoming call for a paused, closed or used-up account is still logged and metered, and the team is told once a day', async () => {
  const about = (c) => alertsFor(c).filter((m) => /still taking incoming calls/.test(m));
  const ring = (c, id, now = JULY) => report(c, 'receptionist', id, num(), 'assistant: Namaste\nuser: kal ka appointment chahiye', { inbound: true, conversation_duration: 120, now });

  const paused = await mk('Paused Clinic', 'clinic');
  await updateClient(paused.id, { status: 'paused' });
  const r = await ring(paused, 'in-paused-1');
  assert.deepEqual([r.ok, r.billed], [true, true]);
  assert.deepEqual([(await db.get('calls', 'bolna:in-paused-1')).status, (await db.get('usage', 'bolna:in-paused-1')).seconds], ['completed', 120], 'logged and metered as before');
  assert.deepEqual(about(paused), ['Paused Clinic is paused, but its phone number is still taking incoming calls. They are answered and counted like any other call. To stop them, open the client in the console and press "Disconnect" under "Phone number". A number that was attached at the voice service itself is detached there. (This reminder is sent at most once a day.)']);
  await ring(paused, 'in-paused-2', plus(60));
  assert.equal(about(paused).length, 1, 'a second call the same day does not alert again');
  await ring(paused, 'in-paused-3', plus(24 * 60));
  assert.equal(about(paused).length, 2, 'the next day it does');
  assert.equal((await db.get('usage', 'bolna:in-paused-3')).seconds, 120);

  // A client can be rung on WhatsApp as well, or on that alone: the lines it has are the ones that are named.
  const wa = await mk('WhatsApp Clinic', 'clinic'), line = { id: 'w1', number: '+919116000001', agentId: 'x' }; await updateClient(wa.id, { status: 'churned' }); await db.patch('clients', wa.id, { whatsappLine: line });
  await ring(wa, 'in-wa-1'); assert.match(about(wa)[0], /is closed, but its WhatsApp number \(\+919116000001\) is still taking incoming calls\..*press "Disconnect" beside the WhatsApp number\. \(/); assert.doesNotMatch(about(wa)[0], /Phone number/);
  await db.patch('clients', wa.id, { fromNumber: '+917900000001' }); await ring(wa, 'in-wa-2', plus(24 * 60)); assert.match(about(wa)[1], /its phone number and its WhatsApp number \(\+919116000001\) are still taking.*beside each of the two numbers/);

  const closed = await mk('Closed Clinic', 'clinic');
  await updateClient(closed.id, { status: 'churned' });
  await ring(closed, 'in-closed-1');
  assert.match(about(closed)[0], /^Closed Clinic is closed, but its phone number is still taking incoming calls\./);

  const spent = await onTrial('Spent Clinic');
  await ring(spent, 'in-trial-0');
  assert.equal(about(spent).length, 0, 'a trial with minutes left is just a call');
  await billing.recordUsage({ clientId: spent.id, callId: 'used-100', seconds: 100 * 60, now: JULY });
  await ring(spent, 'in-trial-1');
  assert.match(about(spent)[0], /^Spent Clinic has used up its free trial, but its phone number is still taking incoming calls\./);

  const open = await mk('Open Clinic', 'clinic');
  await ring(open, 'in-open-1');
  assert.equal(about(open).length, 0);
  // a call the account itself placed before it was paused is not an incoming call
  const n = num();
  const p = await placeCall({ client: open, agentKey: 'appointment', to: n, vars: APPT, now: JULY });
  await updateClient(open.id, { status: 'paused' });
  await report(open, 'appointment', p.callId, n, 'assistant: Namaste\nuser: haan confirm hai');
  assert.equal(about(open).length, 0);
});

// Round 4, calls: the ways of saying "do not call me" that were lost or still missed, the everyday sentences that
// blocked a customer for good, what the assistant's own sentences may and may not do, requests about personal data
// in other word orders — and four places where a record went missing: the withdrawal of consent behind an old
// do-not-call entry, the call behind a dial nobody could confirm, the claim on a contact around a half-hour mark,
// and a pasted list whose heading holds a comma. Live-mode cases talk to a local mock engine on 127.0.0.1 only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, db, bolnaEvent, ADMIN } from './helpers.js';
import * as compliance from '../src/services/compliance.js';
import { placeCall } from '../src/services/calls.js';
import { processCallEvent } from '../src/services/events.js';
import * as campaigns from '../src/services/campaigns.js';
import * as billing from '../src/services/billing.js';
import { getClient, createClient } from '../src/services/clients.js';
import * as bolna from '../src/engines/bolna.js';
import { analyzeCall } from '../src/services/analysis.js';
import { ARCHETYPES } from '../src/verticals/index.js';
import { parseCsvDetailed } from '../src/util/csv.js';
import { sent } from '../src/integrations/notify.js';

const env = await boot();
test.after(() => env.close());
const JULY = new Date('2026-07-15T06:00:00Z'); // 11:30 India time
const plus = (min) => new Date(JULY.getTime() + min * 60000);
const withEnv = async (vars, fn) => { const old = {}; for (const k in vars) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } } };
// A throw-away local server standing in for the voice engine. It answers every dial request with a call id of its
// own, or — with `status` set to 500 — the way an engine does that is in trouble: no clear answer at all.
async function mockEngine() {
  const m = { hits: [], status: 200 };
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    m.hits.push({ method: req.method, url: req.url, body: b });
    res.setHeader('content-type', 'application/json');
    if (m.status !== 200) { res.statusCode = m.status; return res.end('{"message":"gateway timeout"}'); }
    res.end(JSON.stringify({ execution_id: `ex-${Math.random().toString(36).slice(2, 10)}`, status: 'queued' }));
  }); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  m.url = `http://127.0.0.1:${srv.address().port}`;
  m.close = () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); });
  return m;
}
const live = async (fn) => { const m = await mockEngine(); try { return await withEnv({ DRY_RUN: 'false', BOLNA_API_KEY: 'live-key', BOLNA_BASE_URL: m.url }, () => fn(m)); } finally { await m.close(); } };
let seq = 0;
const num = () => `+9197444${String(10000 + ++seq)}`;
const mk = async (name, vertical = 'clinic', over = {}) => getClient((await createClient({ name, vertical, tier: 'scale', status: 'active', ...over })).client.id);
const onTrial = (name, over = {}) => mk(name, 'clinic', { status: 'trial', ...over });
const liveAgent = (c, key) => db.put('agents', `${c.id}:${key}`, { clientId: c.id, key, engine: 'bolna', engineAgentId: `ag_live_${key}`, name: key, category: ARCHETYPES[key].category, version: 'test', dryRun: false, at: new Date().toISOString() });
const APPT = { customer_name: 'Meena', expert: 'Dr. Rao', date: 'Monday', time: '11' };
// The engine's report for a finished call, as its webhook delivers it.
const report = (c, agent, callId, number, transcript, { now = JULY, ...over } = {}) => processCallEvent(bolna.parseWebhook({
  body: bolnaEvent({ id: callId, conversation_duration: 40, transcript, telephony_data: { call_type: 'outbound', to_number: number }, ...over }),
  query: { client_id: c.id, agent, token: bolna.webhookToken(c.id, agent) },
}), { now });
const alertsFor = (c) => sent.filter((a) => a.meta?.clientId === c.id).map((a) => a.message);
// One storage serves the whole file, and a dialer pass looks at every running campaign in it. So each test counts
// the dial requests for its own client, and stops its campaign when it is done.
const dialsFor = (c, wait = 0) => { const f = async (a) => { if (a.client.id === c.id) f.count++; if (wait) await new Promise((r) => setTimeout(r, wait)); return placeCall(a); }; f.count = 0; return f; };
const stop = (camp) => campaigns.setCampaignStatus(camp.id, 'cancel', 'test').catch(() => null);

// ---------------------------------------------------------------- what people say
// Three results, and no others: 'stop' (the number is blocked for good), 'check' or 'times' (nothing is blocked; a
// person looks at the call, and a campaign does not ring that contact again by itself), 'nothing'.
const kind = (s) => (s.optOut ? 'stop' : s.unsure === 'times' ? 'times' : s.unsure ? 'check' : 'nothing');
const heard = (line) => kind(compliance.optOutSignal({ transcript: `assistant: Namaste\nuser: ${line}` }));
const saidByAssistant = (line) => kind(compliance.optOutSignal({ transcript: `assistant: Namaste\nuser: haan boliye\nassistant: ${line}` }));
// A transcript carries sentence marks. Every line is read as it stands and again the way speech-to-text writes it:
// with a full stop — for Devanagari the danda (।, with or without a space before it), the double danda and a dot.
const isHindi = (l) => /[\u0900-\u097F]/.test(l);
const written = (l) => (/[.!?\u0964\u0965]$/.test(l) ? [l] : isHindi(l) ? [l, `${l}\u0964`, `${l} \u0964`, `${l}\u0965`, `${l}.`] : [l, `${l}.`, `${l}!`]);
const every = (list, want, why, read = heard) => { for (const line of list) for (const w of written(line)) assert.equal(read(w), want, `${why}: ${w}`); };

// ---- Lines the code before round 3 (commit c2785b3) put on the do-not-call list, out of every list the engineers
// and the verifiers used in rounds 3 and 4 plus my own. None of them may quietly become "nothing": each is still a
// request to stop, or it is on one of the lists below, which say who set it aside and why.
const WAS_BLOCKED_STOP = [
  'please do not contact me', 'never call here again', 'take my number off your list', 'unsubscribe me', 'do not call on this number, call my other number',
  'no thanks, not interested', 'Do not call.', 'stop calling me, I have asked you three times', 'please remove my number from your calling list',
  "don't call me ever again", 'I am not interested, please do not call', 'please stop these calls', 'put me on DND', 'I want to opt out', 'do not call me at any time',
  'no more calls please', 'I said stop calling', 'aap mujhe call karna band kar dijiye', 'kitni baar bola hai call mat karo',
  'is number pe call mat karna, doosre number pe karna', 'nahi chahiye bhai, phone mat karna', 'is number ko apni list se nikal do', 'mera number delete kar do',
  'kripya mujhe call na karein', 'bar bar call karke pareshan mat karo', 'yeh number DND pe hai', 'mujhe disturb mat karo', 'interested nahi hoon',
  'mujhe interest nahi hai bhai', 'mere ko call mat karna', 'aaj ke baad phone mat lagana', 'humein call mat kijiyega', 'call mat karna please',
  'mujhe dobara call mat karna', 'kal se call mat karna', 'is number pe call mat kijiye', 'koi interest nahi hai', 'aaj ke baad call nahi aana chahiye',
  'papa ko call mat karna aur mujhe bhi call mat karna', 'raat ko to bilkul nahi, waise bhi mujhe call mat karna', 'kisi bhi time call mat karna',
  'bola na call mat karo', 'फोन करना बंद करो', 'इस नंबर पर कॉल मत करना, दूसरे नंबर पर करना', 'मेरा नंबर लिस्ट से हटा दीजिए', 'आगे से फोन मत लगाना',
  'मुझे इंटरेस्ट नहीं है', 'दोबारा फोन मत करना', 'मुझे कॉल मत करो', 'बार बार फोन करके परेशान मत करो', 'मुझे डिस्टर्ब मत करो', 'मुझे डीएनडी में डाल दो',
  'कृपया कॉल न करें', "don't call me only", 'please do not call this number again', 'kindly remove my number from your database', 'stop calling this number',
  'do not ring me again', "don't phone me again", 'never contact me again', 'take me off your call list', "don't call me hereafter",
  'henceforth do not call on this number', 'pls delete my number and never call', 'this is harassment, stop calling',
  'I have registered on DND, why are you calling me', 'not interested, please cut the call and do not call back', 'stop calling me again and again',
  'I am telling you for the last time, do not call', 'you people should stop calling me', 'please stop calling', 'no more calls', 'do not call me anymore',
  "don't call again", 'remove me from your list', 'I want to unsubscribe from these calls', 'dobara phone mat karna', 'aage se call mat karna',
  'mujhe call karna band karo', 'aainda phone mat karna', 'ab se mujhe call nahi karna', 'call mat karne ka dobara', 'mhane phone mat karo',
  'bhai sahab kripya is number pe dobara call na karein', 'number hata do apni list se', 'band karo ye phone karna', 'call mat karo yaar, kitni baar bolu',
  'ye sab call band karo', 'hamein phone na karein', 'phone mat kariyo dobara', 'mujhe phone mat karo', 'bilkul call mat karna', 'kabhi call mat karna',
  'kabhi bhi phone mat karna', 'phir kabhi call mat karna', 'mera number DND mein hai, call mat karo', 'main interested nahi hoon, phone rakhiye',
  'koi zaroorat nahi hai, dobara phone mat kijiye', 'aap mujhe pareshan mat kijiye', 'tang mat karo, phone mat karo', 'mat karo call', 'mat karna phone dobara',
  'phone na karna aage se', 'is number pe phone mat kijiyega', 'yahan call mat karna', 'idhar phone mat karna', 'is number ko hata dijiye',
  'list se naam kaat do aur call band karo', 'दोबारा कॉल मत करना', 'आगे से फ़ोन मत करना', 'मुझे कॉल करना बंद करो', 'मेरा नंबर हटा दो', 'कॉल ना करें',
  'फिर से फोन मत कीजिएगा', 'इस नंबर पे दुबारा कॉल मत करना', 'मुझे इंट्रेस्ट नहीं है', 'मेरे को कॉल मत करना', 'हमें फोन न करें', 'नॉट इंटरेस्टेड',
  'मैं इंटरेस्टेड नहीं हूं', 'मैं इंटरेस्टेड नहीं हूँ।', 'प्लीज़ कॉल मत करो', 'मुझे कॉल मत करना।', 'कॉल मत करो!', 'फ़ोन मत करो', 'मुझे काल मत करना',
  'दुबारा फोन नहीं आना चाहिए', 'मेरा नम्बर लिस्ट से हटाओ', 'कृपया मुझे दोबारा कॉल न करें', 'आइंदा फोन मत करना', 'मुझे डिस्टर्ब मत कीजिए', 'मुझे परेशान मत करो',
  'कॉल करना बंद कर दो', 'अब फोन मत करना', 'कभी कॉल मत करना', 'फोन करना बंद करो। मुझे नहीं चाहिए।', 'इस नंबर पर कॉल मत करना, दूसरे नंबर पर करना। मुझे नहीं चाहिए।',
  'कॉल मत करिएगा', 'फोन मत करो जी', 'दोबारा कॉल मत कर', 'कॉल मत करो ना', 'मुझे कॉल मत करना प्लीज', 'कॉल मत करना दोबारा।', 'फोन नही करना दोबारा', 'dobara call mat kar',
  'abe phone mat kar dobara', 'call mat karna', 'mujhe call mat karna', 'phone mat karo', 'dobara phone nahi karne ka kya', 'dobara phone mat kariyo',
  'dobara call mat maarna', 'phone mat milana dobara', 'call mat kariyega', 'mujhe call nahi karna aap', 'I am not interested, bye', 'kindly stop these calls',
  'I would like you to stop calling', 'can you stop calling me?', 'will you please stop calling?', 'not interested at all', 'agar payment ho gaya to call mat karna',
  'payment ho gaya hai, ab call mat karna', 'call mat karo, WhatsApp kar do', 'Kindly stop phoning me.', "Enough. Don't ring me anymore.",
  'Please take me off your call list.', 'arre yaar call mat karo na baar baar', 'aainda call mat karna', 'dimag mat khao, phone mat karo',
  'mera number hata dijiye apne record se', 'tumse kaha na phone mat karo', 'mainu phone na karo ji', 'मुझे फोन मत कीजिए।', 'कॉल करना बंद कर दीजिए',
  'दुबारा कॉल मत करना भाई।', 'बार-बार फोन मत करो', 'मुझे कॉल मत करना। मुझे नहीं चाहिए।', 'busy hoon, phone mat kar dobara', 'phone mat kar dobara',
];
// Blocked before round 3, set aside by round 3 (they are on its NOT_STOP and "check" lists): not re-opened here.
const WAS_BLOCKED_ROUND3_NOTHING = [
  'interest nahi lagega na?', 'extra interest nahi dunga', 'penalty aur interest nahi lagna chahiye', 'haan ji. EMI pe interest nahi kam hoga?',
  'loan pe interest nahi bhara abhi tak', 'is baar interest nahi lagana chahiye late fee pe', 'is loan pe koi interest nahi hai kya', 'इंटरेस्ट नहीं लगेगा ना?',
  'is mahine interest nahi de paunga', 'interest nahi bharunga jab tak statement nahi milta', 'not interested right now, call me next month',
  'abhi interested nahi hoon, baad mein call karna', 'haan interested nahi to kal aa jaunga',
  'office ke number pe call mat karna, isi number pe karna', 'mere papa ko call mat karna, mujhse baat karo', 'driver ko bolo call na kare, seedha aa jaye',
  'ghar pe call mat karna, office time mein karna', "don't call my father, talk to me", 'kabhi kabhi call nahi lagta', 'kal se call nahi aa raha network mein',
  'dobara phone nahi laga', 'please stop the call recording', 'please remove my name from the old address', 'no more calls needed today, I will pay by evening',
  'band karo ye order', 'I was on do not disturb mode, sorry I missed', 'phone do not disturb pe tha', 'dnd laga tha phone pe isliye miss ho gaya',
  'call nahi karna pada mujhe, khud aa gaya', 'I never said do not call', 'payment ke liye dobara call nahi karna padega, kar dunga',
  'phone band kar diya tha isliye miss ho gaya', 'maine kab bola call mat karo, aap bataiye', 'फोन बंद कर दिया था इसलिए मिस हो गया',
  'number nikal ke deta hoon, ek minute', 'dobara call karna mat bhoolna',
];
const WAS_BLOCKED_ROUND3_CHECK = [
  'meeting mein hoon, call mat karo', // no "abhi" with it: round 5 lets a person hear whether it means now or never
  'phone mat karna ghar pe', 'unsubscribe kaise karte hain sms se?', 'aap call mat karna, main khud kar lunga', 'papa ko call mat karna', 'Sharma ji ko call mat karna',
  'mummy ko call mat karna, unki tabiyat kharab hai',
];
const WAS_BLOCKED_ROUND3_TIMES = [
  'school time mein call mat karna', 'Sunday ko call mat karna', 'itni subah call mat karo', '12 baje se pehle call mat karna', "don't call me at night",
  'do not call me on Sundays', 'call mat karna raat ko', 'kal call mat karna', 'namaz ke waqt call mat karna', "don't call me during the day",
];
// Blocked before round 3 and still blocked after it: the wrong blocks the round-4 verifiers named.
const WAS_BLOCKED_NAMED_NOTHING = [
  'I never asked you to stop calling', "don't call it a loan, it's a credit line", 'why did you people stop calling, I was waiting for the report',
  'not interested? no no, I am very much interested', 'इंटरेस्ट नहीं भरूंगा जब तक हिसाब नहीं मिलता', "don't call me sir, call me Ramesh", "don't call me aunty",
  "don't ring the bell, call me when you reach", 'maine aapka number galti se delete kar diya tha, isliye call nahi kar paya', 'doctor ka number mujhse delete ho gaya',
  'waiting list se hata do, main nahi aa paunga', 'mera naam waiting list se hata diya kya?', 'aapne mera number kahan se nikala?',
  'stop calling it a penalty, it is a late fee', 'did they stop calling you?', 'you never call me on time', 'remove my number plate photo from the claim',
  'take my number off speaker', 'no more calls today please, call tomorrow', 'unsubscribe from emails only, calls are fine',
  'I was not interested earlier but now I am', 'pehle interested nahi tha, ab hoon', 'interested nahi the pehle, ab batao',
  "don't call me sir, call me Ramesh. haan confirm hai", 'you never call me on time, the due date is already gone',
];
const WAS_BLOCKED_NAMED_CHECK = [
  'mera purana number hata do, yeh naya number likh lo', "please don't call so many times, once is enough", "don't contact the bank, I will pay directly",
  'galat number hata do, sahi number yeh hai', 'purana number nikal do, naya daal do', 'when will you stop calling?', 'I thought you would stop calling after I paid',
  'delete my number from the old policy and add this one', 'driver ka number hata do, mera daal do', "don't call the landline, it is not working, call this mobile",
  'galat number hata do, sahi number yeh hai. haan confirm hai',
];
const WAS_BLOCKED_NAMED_TIMES = [
];
// ---- Requests to stop that the earlier code did not block: the verifiers' fresh lists (plain and regional
// imperatives, "bandh", other word orders, reported speech, Devanagari with its full stop).
const MISSED_STOP = [
  "I don't want any calls from your company", 'Sir I already told your colleague not to call me', 'mereko phone nahi karne ka', 'apun ko call nahi mangta',
  'phone mat karjo', 'pher phone mat karjo sa', 'mera number kaat do list se', 'phone karna bandh kar do', 'mujhe nahi chahiye aapka call, samjhe',
  'humko call mat kiya karo', 'is number par dobara phone aaya to consumer court jaunga', 'call mat kar bhai', 'mujhe koi call nahi chahiye', 'call nahi chahiye mujhe',
  'na karo phone', 'मुझे आपका फोन नहीं चाहिए', 'बंद करो फोन करना', 'फोन मत करियो', 'म्हाने फोन मत करजो', 'डोंट कॉल मी', 'मुझे फोन मत किया करो',
  'मुझे कोई कॉल नहीं चाहिए', 'फोन करना बन्द करो', 'कॉल मत किया करो। मुझे नहीं चाहिए।', 'फोन मत किया कीजिए। मुझे नहीं चाहिए।', 'कॉल करना बंद कीजिए। मुझे नहीं चाहिए।',
  'मुझे आपकी कॉल नहीं चाहिए। मुझे नहीं चाहिए।', 'कॉल मत कीजियेगा', 'फोन मत करियेगा', 'मुझे कॉल ना करे', 'कॉल मत कर', 'कोल मत करना', 'मुझे फोन मत लगाइएगा',
  'phone mat kar', 'mujhe call mat kar', 'call mat kar yaar', 'call mat karne ka', 'idhar call nahi karne ka', 'call nako karu', 'phone nako', 'phone mat kariyo',
  'pacho phone mat karjo', 'call mat maro', 'call bandh karo', 'call karna bandh karo', 'phone karna bandh kijiye', 'ye calls bandh karo', 'call mat karen',
  'phone na kiya karo', 'call nai karna', 'aap mujhe call nahi karoge', 'aap log mujhe phone nahi karenge ab', 'mujhe phone nahi aana chahiye',
  'aapka call nahi chahiye', 'nahi chahiye aapka call', 'nahi chahiye call', 'I said not to call me', 'I had informed not to call',
  'how many times do I have to tell you not to call', 'I told the last person not to call', 'I have told so many times, no calls', 'please do not make any calls to me',
  'do not make calls to this number', 'no calls please', 'please refrain from calling me', 'quit calling me', 'I do not wish to receive calls',
  "I don't wish to be contacted", 'not at all interested', 'I have zero interest, stop',
];
// ---- Not a request to stop, from the same fresh lists. NOT_STOP gives nothing at all; the two short lists after it
// are put in front of a person and block nothing.
const NOT_STOP = [
  "I'm in the metro, can't hear you, call back in ten minutes", 'not now please, I am at the hospital, call tomorrow', 'can you call me after 7, I am driving',
  "I'll call you back myself in some time", 'the call got cut, please call again', "sorry, I couldn't take your call yesterday",
  'I stopped the SIP last month, why is the EMI still showing', "don't cancel my appointment, I am coming", 'nobody called me about the delivery',
  "please don't put me on hold again", 'I am interested, but call me on Saturday', 'not interested in the top-up, but tell me the foreclosure amount',
  'is there any interest on the late payment?', 'stop stop, one second, let me note it down', 'block the slot for me for Sunday',
  "I didn't get any call from the doctor's office", "I'm not interested in paying late fees, waive it", "don't stop the service, I will pay today",
  'one minute, I will call you back', "I don't want the insurance add-on, only the loan", 'you can call me anytime, no problem', 'call me again tomorrow please',
  'please keep calling me to remind, I forget', 'I do not want to miss the call, ring twice', 'never mind, call me when the report is ready',
  'who is calling? from where did you get my number?', "don't send SMS again and again, just call me", 'stop the SMS, calls are fine',
  'abhi nahi, kal subah 10 baje phone karna', 'main gaadi chala raha hoon, baad mein karna', 'aap baad mein phone kijiye, abhi dukaan pe customer hai',
  'phone mat rakhna, ek minute hold karo', 'phone mat kaato, sun raha hoon', 'mujhe kal call kiya tha kya aapne?', 'aapka call nahi aaya tha kal',
  'is number pe WhatsApp nahi hai, doosre pe bhejo', 'kal yaad se phone karna, bhoolna mat', 'mat karo itni jaldi, thoda time do', 'band mat karo meri policy',
  'number galat likha hai aapne, sahi kar lo', 'beta abhi papa ghar pe nahi hain, shaam ko phone karna', 'woh abhi so rahe hain, baad mein call kijiye',
  'sahab meeting mein hain, 4 baje ke baad lagaiye', 'abhi namaz ka time hai, baad mein baat karte hain', 'mandir mein hoon, baad mein phone karo',
  'interest kitna lagega is baar?', 'mujhe interest hai, lekin paisa abhi nahi hai', 'mera interest maaf kar do, principal de dunga',
  'nahi nahi, cancel mat karo, main aa raha hoon', 'roz phone karke yaad dila dena please', 'ek baar aur call kar dena confirm karne ke liye',
  'abaar koni, kaal phone karjo', 'abhi time koni hai, shaam ne karjo', 'abhi nahi re, baad mein call karne ka', 'abhi busy hai apun, thodi der baad phone kar',
  'maine call nahi uthaya kyunki busy tha', 'kisi ne mujhe call nahi kiya', 'phone band ho gaya tha, charge nahi tha',
  'main abhi out of station hoon, 15 tareekh ke baad call karna', 'ghar pe mat aana, phone kar lena', 'recovery agent mat bhejna, main khud jama kar dunga',
  'message mat bhejo baar baar, call kar liya karo', 'SMS band karo, call theek hai', 'WhatsApp pe mat bhejo, phone karo', 'nahi chahiye insurance, sirf loan chahiye',
  'kaun bol raha hai? kahan se call kar rahe ho?', 'aap call karte rahiye, main bata dunga', 'cheque mat lagana abhi, 5 tareekh ko lagana',
  'call drop ho gaya tha, isliye dobara kiya', 'haan haan call karna, koi dikkat nahi', 'mujhe disturb nahi hua, boliye', 'penalty mat lagao, kal pakka de dunga',
  'EMI band mat karna, chalne do', 'auto debit band karo, main khud bharunga', 'aapko dobara call karna padega, abhi awaaz nahi aa rahi',
  'network nahi hai, call kat raha hai', 'doosre number se call mat uthana, yahi number sahi hai', 'अभी नहीं, कल फोन करना', 'फोन मत काटना',
  'मैं गाड़ी चला रहा हूँ, बाद में करिए', 'ब्याज मत लगाना इस बार', 'इंटरेस्ट कितना है', 'कॉल नहीं आया था कल', 'नंबर बदल गया है, नया नंबर लिख लो', 'दुकान बंद है आज',
  'पापा घर पर नहीं हैं, शाम को फोन करना', 'मीटिंग में हूँ, थोड़ी देर बाद कॉल कीजिए', 'हाँ जी, कल कॉल करना', 'मैंने फोन नहीं उठाया था', 'कैंसिल मत करना, मैं आ रहा हूँ',
  'मैसेज मत भेजो, फोन कर लिया करो', 'पेनल्टी मत लगाओ', 'कॉल कट गया था', 'जी बताइए', 'फोन बंद था मेरा', 'मुझे इंटरेस्ट है, बताइए',
  "don't disturb the patient, I will take the message", "don't bother, I will come and collect it", "don't bother sending the report, I will collect it",
  "don't trouble yourself, I will pay online", 'never call it a day before 6', 'leave me alone for five minutes and call back',
  'mat karo, mat karo, main kar dunga payment', 'band karo, band karo, sun liya', "yes I will come. don't disturb the patient, I will take the message",
  "don't trouble yourself, I will pay online today", "haan confirm hai. report ke liye don't bother, I will come and collect it",
];
const NOT_STOP_CHECK = [
  'please remove my old number and add the new one', 'abhi call mat karna jab tak main na bolu', 'bas karo yaar, samajh gaya, kal aa jaunga',
  'kab tak phone aate rahenge?',
];
const NOT_STOP_TIMES = [
  "I don't want to be called late at night", "haan theek hai. I don't want to be called late at night though",
];
// ---- Sixty lines of my own, written before the rules and run against them once (30 each way). The first run
// missed 7 of the 30 requests and sent 4 to a person instead of blocking; all sixty are kept here.
const OWN_STOP = [
  'Kindly stop phoning me.', "Enough. Don't ring me anymore.", 'I have told you people a hundred times, no calls.', 'Please take me off your call list.',
  'You are not to call me again, understood?', 'Lose my number.', 'I do not want to hear from you again.', "For God's sake stop these phone calls!",
  'Would you please not call me in future.', 'No further calls, thank you.', 'bhai sahab phone mat kiya kar', 'arre yaar call mat karo na baar baar',
  'mujhe phone karna chhod do', 'aainda call mat karna', 'dimag mat khao, phone mat karo', 'aapse nivedan hai ki mujhe call na kiya jaye',
  'mera number hata dijiye apne record se', 'tumse kaha na phone mat karo', 'mainu phone na karo ji', 'hamra ke phone mat kariha', 'mala call karu naka',
  'amake ar phone korben na', 'मुझे फोन मत कीजिए।', 'कॉल करना बंद कर दीजिए', 'दुबारा कॉल मत करना भाई।', 'आइंदा फोन मत करना', 'हमें कॉल नहीं चाहिए।',
  'बार-बार फोन मत करो', 'फोन मत किया करिए', 'मुझे कॉल करना छोड़ दो',
];
const OWN_NOT_STOP = [
  'call me tomorrow morning, not now', "I couldn't take your call yesterday, sorry", 'I did not get any call from the clinic', "don't worry, I will call you back",
  'the call got disconnected, what were you saying?', 'not interested in the premium plan, basic is fine', 'stop, stop, say the date again',
  'I never miss your calls, tell me', 'no no, you called the right number', 'phone mat rakhna, ek minute hold karo', 'aap call karoge ya main karun?',
  'kal phone nahi utha paya, sorry', 'mera phone band tha kal', 'call nahi lag raha tha aapka', 'abhi nahi, do ghante baad phone karna',
  'bete ko phone mat dena, mujhse baat karo', 'payment kar diya hai, ab reminder call ki zaroorat nahi', 'appointment cancel mat karna, main aa raha hoon',
  'doctor sahab ko bolna call kar lein mujhe', 'number galat nahi hai, sahi hai', 'dobara bataiye, awaaz nahi aayi', 'मैंने कल कॉल किया था, किसी ने नहीं उठाया',
  'फोन की बैटरी खत्म हो गई थी।', 'अभी नहीं, बाद में फोन कीजिए।', 'कॉल कट गया था, फिर से बताइए', 'मुझे कॉल नहीं आया था कल।', 'दवाई बंद मत करना, डॉक्टर ने कहा है',
  'कल फोन नहीं उठा पाया, माफ़ कीजिए', 'आप कब कॉल करेंगे?',
];
const OWN_NOT_STOP_CHECK = [
  "don't call the landline, it is not working, call this mobile",
];
// ---- Everyday replies on appointment, payment, delivery and sales calls: the measure of how many ordinary
// conversations the safety net turns into follow-ups.
const EVERYDAY = [
  'yes I will come on Monday', 'no, I cannot come on Monday, can we do Tuesday', 'I did not receive any message', 'no I have not paid yet, I will pay on Friday',
  'not now, I am in a meeting', 'I do not have the money right now', 'who is this calling', 'which clinic are you calling from', 'is this a recorded call',
  'the doctor did not call me back', 'your people never call back when they say they will', 'I will call the clinic myself tomorrow',
  'I called yesterday but nobody picked up', 'no problem, call me in the evening', 'I am not sure, let me call you back', 'do not cancel the order',
  'I do not want the extended warranty', 'the phone was with my son', 'this is not my order', 'no I did not order anything', 'I cannot hear you, the line is not clear',
  'can you call a little later, I am not at home', 'call my wife, she handles this', 'my number has not changed', 'I do not remember booking this',
  'there is no need to remind me, I have it in my calendar', 'you called me twice today already', 'I was not able to pick up, I was driving',
  'no the amount is not correct', 'I have not received the report yet', 'it is not convenient today, call on Saturday', 'I am not the person you are looking for',
  'she is not here, call after five', 'do not send the courier today, nobody is home', 'never got the OTP', 'I never received your call',
  'the call was not clear last time', 'I am not interested in the insurance, only the loan', 'no thank you, that is all', 'not really, the service was slow',
  'I do not know, ask the doctor', 'I have no complaints', 'nothing else, thank you for calling', 'thanks for the call, see you Monday',
  'I do not understand, can you repeat', 'please do not charge the late fee', 'do not deliver before ten', 'I can not talk now, call in ten minutes',
  'I am not well, I will come next week', 'do not worry I will pay by evening', 'haan ji aa jaunga', 'nahi aa paunga Monday ko, Tuesday rakh do',
  'abhi paise nahi hain, agle hafte de dunga', 'kaun bol raha hai', 'kahan se bol rahe ho', 'mujhe yaad nahi hai', 'nahi maine order nahi kiya',
  'doctor sahab ne call nahi kiya wapas', 'main khud clinic call kar lunga kal', 'kal call kiya tha kisi ne nahi uthaya', 'theek hai shaam ko call kar lena',
  'pata nahi, wife se pooch ke batata hoon', 'order cancel mat karna', 'warranty nahi chahiye', 'phone bete ke paas tha', 'ye mera order nahi hai',
  'awaaz nahi aa rahi, dobara boliye', 'thodi der baad call karo, ghar pe nahi hoon', 'meri wife ko call kar lo, wahi dekhti hai', 'mera number nahi badla hai',
  'booking yaad nahi aa rahi', 'yaad dilane ki zaroorat nahi, calendar mein hai', 'aaj do baar call aa chuka hai aapka', 'gaadi chala raha tha isliye nahi utha paya',
  'amount sahi nahi hai', 'report abhi tak nahi mili', 'aaj nahi ho payega, Saturday ko call karna', 'aap galat aadmi se baat kar rahe ho',
  'wo ghar pe nahi hain, paanch baje ke baad call karna', 'courier aaj mat bhejna, ghar pe koi nahi hai', 'OTP nahi aaya', 'aapka call nahi aaya tha',
  'pichhli baar call saaf nahi tha', 'insurance mein interest nahi hai, sirf loan chahiye', 'bas itna hi, dhanyavaad', 'service theek nahi thi',
  'pata nahi, doctor se poochho', 'koi shikayat nahi hai', 'aur kuch nahi, call karne ke liye shukriya', 'late fee mat lagana please',
  'das baje se pehle delivery mat karna', 'abhi baat nahi kar sakta, das minute mein call karo', 'tabiyat theek nahi hai, agle hafte aaunga',
  'chinta mat karo shaam tak de dunga', 'haan call kar lena kal', 'nahi nahi aap call kijiye koi dikkat nahi', 'phone pe nahi bata sakta, branch aa ke baat karunga',
  'call pe awaaz nahi aa rahi thi', 'mere phone mein balance nahi hai', 'phone number galat nahi hai', 'ek call se kaam nahi chalega, do baar yaad dilana',
  'call center ka number nahi lag raha', 'bhai call karne ka time nahi mila', 'mujhe laga aap call nahi karoge', 'aapne bola tha call karoge par nahi kiya',
  'kal subah phone karna, abhi nahi', 'appointment ke din call kar dena, bhool mat jana', 'meri taraf se koi call nahi gaya', 'maine kisi ko phone nahi kiya',
  'unhone phone nahi uthaya', 'call receive nahi ho payi', 'हाँ जी आ जाऊंगा', 'सोमवार को नहीं आ पाऊंगा, मंगलवार रख दो', 'अभी पैसे नहीं हैं', 'कौन बोल रहा है',
  'मुझे याद नहीं है', 'डॉक्टर साहब ने फोन नहीं किया', 'कल फोन किया था किसी ने नहीं उठाया', 'ठीक है शाम को कॉल कर लेना', 'ऑर्डर कैंसिल मत करना',
  'आवाज नहीं आ रही, दोबारा बोलिए', 'मेरा नंबर नहीं बदला है', 'रिपोर्ट अभी तक नहीं मिली', 'आज नहीं हो पाएगा, शनिवार को कॉल करना', 'ओटीपी नहीं आया',
  'आपका कॉल नहीं आया था', 'कोई शिकायत नहीं है', 'लेट फीस मत लगाना', 'अभी बात नहीं कर सकता, दस मिनट में कॉल करो', 'चिंता मत करो शाम तक दे दूंगा', 'हाँ कल कॉल कर लेना',
  'फोन पर नहीं बता सकता', 'कॉलेज नहीं गया आज', 'मेरे फोन में बैलेंस नहीं है', 'मैंने किसी को फोन नहीं किया',
];
// ---- Ways of saying "stop" that no rule was written for: a calling word beside a "no". The net must catch each.
const UNSEEN = [
  "I'd rather you didn't call", 'calls are not welcome here', 'these calls must stop', 'I want the calls to stop', 'enough of your calls', 'do not keep ringing me',
  'you should not be calling me', 'calling me is not okay', 'I am not taking any calls from you', 'never want to get a call from your company',
  'do not ever try to contact me', 'do not call back', 'make the calls stop', 'the calling has to stop', 'no calls from your side',
  'mujhe ye call wagairah nahi chahiye', 'call karne se mana kar raha hoon', 'ab aur call bardasht nahi hoga', 'phone bajana band karo', 'call aana band hona chahiye',
  'call wall mat karna', 'ye calling band karwao', 'calls bilkul nahi', 'phone karke time kharab mat karo', 'aap log call karna rok do',
  'mere number pe ghanti mat bajao', 'call na hi karo to accha hai', 'bhai mat karo na call', 'ये कॉल बंद होनी चाहिए', 'मुझे और कॉल नहीं सुननी',
  'कॉल करके समय खराब मत करो', 'आप लोग फोन करना रोक दो', 'फोन मत बजाओ', 'कॉल नहीं', 'मुझसे संपर्क न करें', 'हमें कॉल्स नहीं चाहिए', 'कॉल वॉल मत करना',
  'आगे से फोन नहीं।',
];
// ---- What the assistant says. PROMISED: the caller itself promises, without condition or limit, not to call again.
// NOT_PROMISED: a condition, a limit in time, another subject, a number that was swapped, an explanation.
const PROMISED = [
  'Theek hai ji, aapka number hata diya gaya hai, ab call nahi aayegi.', "Understood, I've removed your number from our list. You won't hear from us again.",
  'जी, अब आपको हमारी तरफ से कोई कॉल नहीं आएगी।', 'Sure, we will not contact you again. Have a nice day.', 'Noted, I am marking you as do not call.',
  'Okay sir, no more calls from our side.', 'Ji bilkul, aapko aage se pareshan nahi karenge.', 'ठीक है जी, हम आपको दोबारा परेशान नहीं करेंगे।',
  'माफ़ कीजिए, आपका नंबर हमारी लिस्ट से हटा दिया गया है।', 'Sorry for the trouble. Your number will not be called again.', 'I apologise. We will not call you again.',
  'Maaf kijiye, hum aapko dobara call nahi karenge.', 'Ji, aapka number do not call list mein daal diya hai.', 'I have added your number to our do-not-call list.',
  "Got it, you won't receive any more calls from us.", 'Okay, I will make sure nobody calls you again.', 'ठीक है, अब आपको फोन नहीं किया जाएगा।',
  'जी ठीक है, आपको दोबारा कॉल नहीं करेंगे।', 'Ji theek hai, ab se aapko call nahi kiya jayega.', 'Theek hai, aage se call nahi aayega aapko.',
  'Theek hai, hum aapko ab kabhi call nahi karenge.', 'Okay, we will never call you again.', 'I will not call you again. Goodbye.',
  'ठीक है, हम आपको अब कभी फोन नहीं करेंगे।', 'Understood. No more calls from us.', 'Aapka number humne do not call list mein daal diya hai, ab call nahi aayega.',
  'Theek hai sir, main aapko dobara call nahi karungi.', 'We will not call you again, sir.',
];
const NOT_PROMISED = [
  'Theek hai, main aapko abhi call nahi karungi, shaam ko 6 baje karungi.', 'We will not call you before 10 am tomorrow.',
  'Agar aap chahein to hum dobara call nahi karenge, kya aap confirm karna chahenge?', 'Koi baat nahi, hum aapko kal call karenge.',
  'I will not call you again today; someone from the branch will call tomorrow.',
  'Main aapko dobara call nahi karungi is appointment ke baare mein, yeh confirm ho gaya.', 'You can say stop at any time and we will not call you again.',
  'Aapko reminder ke liye dobara call nahi karna padega.', 'Doctor aapko call nahi karenge, aapko clinic aana hoga.', 'Payment ho gaya to aapko call nahi aayega.',
  'Aapka purana number hata diya hai aur naya number jod diya hai.', 'Your old number has been removed from our list and the new one added.',
  'Once you pay, you will not be called again.', 'Aapko is mahine dobara call nahi aayega, agle mahine reminder aayega.',
  'We will not call you again until the report is ready.', 'Hum aapko tab tak call nahi karenge jab tak report nahi aati.',
  'आपको कल तक कॉल नहीं आएगा, परसों हम बात करेंगे।', 'जी, डॉक्टर साहब आपको फोन नहीं करेंगे, आप क्लिनिक आ जाइए।',
  'Aapka number sahi hai na? Hum is number par call nahi kar paa rahe the.', 'Sorry, we will not call you again this week.',
  'As soon as the payment reaches us, you will not get any more calls.', 'After the visit is done, we will not call you again.',
  'Unless the cheque bounces, we will not call you again.', 'We will not call you till Monday.', 'Yadi aap aaj bhar dete hain to aapko dobara call nahi aayega.',
  'Payment karne par aapko call nahi aayega.', 'Appointment ke baad aapko call nahi karenge.', 'Jab tak report nahi aati, hum aapko call nahi karenge.',
  'We will not call you again today.', 'We will not call you again this month.', 'Is hafte aapko dobara call nahi karenge.', 'Kal tak aapko call nahi aayega.',
  'We will not call you for now.', 'Filhal hum aapko call nahi karenge.', 'Abhi aapko call nahi karenge, baad mein karenge.',
  'The bank will not call you again about this.', 'Madam aapko call nahi karengi, aapko khud aana hoga.', 'The doctor will not call you, please come to the clinic.',
  'The team will not contact you again until you ask.', 'Koi aur aapko call nahi karega, sirf main karungi.', 'आपको जब तक रिपोर्ट नहीं आती तब तक कॉल नहीं करेंगे।',
  'भुगतान के बाद आपको कॉल नहीं आएगा।', 'Agar aap mana karenge to hum call nahi karenge.', 'If you pay today we will not call you again.',
  'Once the report is ready you will not be called again.', 'EMI bharne ke baad aapko call nahi aayega.', 'Sir aapko khud call nahi karenge, unka assistant karega.',
];
// ---- Requests about personal data, in the word orders people use.
const ERASE = [
  'please delete all my data from your system', 'I want my details removed from your records', 'mera saara data delete kar do', 'mera data hata do apne system se',
  'aap mera record mita dijiye', 'meri details delete kar dijiye please', 'मेरा डेटा डिलीट कर दो', 'मेरी सारी जानकारी हटा दीजिए।', 'delete my data',
  'erase my information please', 'I am using my right to erasure', 'you must delete my personal data under DPDP', 'mera number aur data dono delete karo',
  'apne database se mera naam aur number hata do', 'meri recording delete kar do', 'mujhe apna data delete karwana hai', 'my data should be deleted',
  'data delete karo mera', 'delete kar do mera data', 'mera sab kuch delete kar do aapke paas se', 'please purge my records', 'remove all my information',
];
const ACCESS = [
  'what data do you have about me', 'send me a copy of my data', 'where did you get my number', 'who gave you my number', 'mera number kahan se mila aapko',
  'aapke paas mera kya data hai', 'mera data dikhao', 'मेरा नंबर आपको कहाँ से मिला', 'आपके पास मेरी क्या जानकारी है', 'mera number kisne diya aapko',
  'aapko mera number kaise mila', 'how did you get my contact', 'tumhe mera number kahan se mila', 'yeh number kahan se mila aapko', 'number kahan se mila',
  'kahan se mila mera number', 'aapko kisne diya mera number', 'what all information do you store about me', 'I want to see my records',
  'which details of mine are with you', 'मेरा नंबर कहां से मिला आपको।', 'aap log mera number kahan se laate ho', 'who shared my number with you',
];
const NO_DATA_REQUEST = [
  'please delete the old appointment and book a new one', 'mera order delete mat karna', 'what information do you need from me', 'send me the details on WhatsApp',
  'mera data pack khatam ho gaya', 'my data is not working, call later', 'aapka number kahan se milega mujhe', 'doctor ka number kahan se milega',
  'mera report kab milega', 'give me my loan details', 'mera loan account number batao', 'meri EMI ki details bhej do', 'mera record tod diya usne',
  'recording chal rahi hai kya?', 'I forgot my details, tell me my appointment time', 'remove my name from the waiting list details', 'forget it, I will come tomorrow',
  'forget me not flowers bhej do', 'my information is correct', 'send me my bill details', 'मेरा रिकॉर्ड बहुत अच्छा है', 'mera number kahan likha hai form mein',
  'tell me what you know about the offer',
];

test('opt-out: what the earlier code blocked is still blocked, unless it is a wrong block somebody named', () => {
  assert.ok(WAS_BLOCKED_STOP.length >= 170, 'the list is the whole of what could be collected, not a sample');
  every(WAS_BLOCKED_STOP, 'stop', 'was blocked before round 3 and still asks not to be called');
  // Round 3 set these aside (they are on its own lists): a borrower on the price of the loan, "not now", somebody
  // else's phone, sentences that only hold the same words; and hours or another person, which a person checks.
  every(WAS_BLOCKED_ROUND3_NOTHING, 'nothing', 'set aside in round 3');
  every(WAS_BLOCKED_ROUND3_CHECK, 'check', 'for a person since round 3');
  every(WAS_BLOCKED_ROUND3_TIMES, 'times', 'a limit on hours since round 3');
  // Round 4: forms of address, "don't call it a ...", the door bell, "you never call me on time", questions about
  // calls stopping, a contact deleted by accident, the waiting list, "not interested earlier, now I am", e-mails only.
  every(WAS_BLOCKED_NAMED_NOTHING, 'nothing', 'a wrong block named in round 4');
  // ... and the ones where a person should listen: an old or wrong number swapped for a new one, "when will you
  // stop calling?", fewer calls rather than none, another phone.
  every(WAS_BLOCKED_NAMED_CHECK, 'check', 'a wrong block named in round 4, now for a person');
  assert.equal(WAS_BLOCKED_NAMED_TIMES.length, 0);
  // Three lines the verifier would rather not see blocked stay blocked: each is a plain "do not call" from the
  // person, and when in doubt the person's wish wins. (They are in WAS_BLOCKED_STOP above.)
  for (const line of ['agar payment ho gaya to call mat karna', 'payment ho gaya hai, ab call mat karna', 'call mat karo, WhatsApp kar do']) assert.ok(WAS_BLOCKED_STOP.includes(line), line);
});

test('opt-out: everyday and regional ways of saying "stop calling" that were lost or never caught', () => {
  assert.ok(MISSED_STOP.length >= 60 && OWN_STOP.length === 30);
  every(MISSED_STOP, 'stop', 'asks not to be called');
  every(OWN_STOP, 'stop', 'asks not to be called (list written before the rules)');
  // the Hindi full stop ends a word like any other sentence mark, wherever it stands in the reply
  for (const line of ['मुझे कॉल मत करो। धन्यवाद।', 'नहीं। मुझे कॉल मत करो।', 'मुझे कॉल मत करना। मुझे नहीं चाहिए।', 'कॉल मत किया करो॥', 'फोन मत किया कीजिए ।', 'कॉल करना बन्द करो।', 'म्हाने फोन मत करजो।'])
    assert.equal(heard(line), 'stop', line);
  // the verb comes in many forms; the negation and the call word are what count
  for (const verb of ['kar', 'karo', 'karna', 'kariye', 'kijiye', 'kijiyega', 'kariyo', 'karjo', 'karne ka', 'kiya karo', 'lagana', 'milana', 'maarna'])
    for (const line of [`phone mat ${verb}`, `dobara call mat ${verb}`, `mujhe phone mat ${verb} dobara`]) every([line], 'stop', 'verb form');
  for (const verb of ['करो', 'करना', 'करिए', 'करिएगा', 'करियेगा', 'कीजिए', 'कीजियेगा', 'कर', 'करजो', 'लगाइएगा']) every([`मुझे कॉल मत ${verb}`, `दोबारा फोन मत ${verb}`], 'stop', 'verb form');
  every(['मुझे कॉल ना करे', 'कृपया कॉल न करें', 'mat call karo mujhe', 'मत कॉल करो मुझे'], 'stop', 'word order');
  // forms the code before round 3 blocked and round 3 lost, found by building sentences from parts: "kiya kijiye",
  // "na chahiye", the bare "kar" after "na" / "nahi", a "please" or "theek hai" after the "nahi"
  every(['call na kiya kijiye', 'phone nahi kiya kijiye dobara', 'aage se call nahin kiya kijiye', 'call bilkul na chahiye', 'phone kabhi na aana chahiye', 'कॉल ना चाहिए', 'dobara call na kar',
    'aaj ke baad phone nahi kar', 'कॉल नहीं कर दोबारा', 'dobara call nahi please', 'aaj ke baad phone nahi theek hai'], 'stop', 'was blocked before round 3');
  // ... while a call that was not made, or could not be made, is still no request
  every(['call nahi kar paya main', 'aap call nahi kar rahe the', 'phone nahi kar sakta abhi, meeting mein hoon', 'kal call nahi kar ke aaj kiya', 'maine call nahi kiya', 'कॉल नहीं कर पाया', 'कॉल न कर पाऊंगा',
    'call na karke message kiya', 'कॉल ना करके मैसेज किया'], 'nothing', 'about a call that was not made');
  // ... but not every "mat" after "phone" is about ringing: these are about the handset or the call in progress
  every(['phone mat kaato', 'call mat kaatna', 'phone mat rakhna, ek minute', 'phone mat uthana gaadi chalate waqt', 'call mat bhoolna', 'phone mat dena bachchon ko', 'फोन मत काटो', 'फोन मत रखना'], 'nothing', 'about the handset');
});

test('opt-out: sentences that only hold the same words block nobody, and few of them go to a person', () => {
  every(NOT_STOP, 'nothing', 'not a request to stop');
  every(OWN_NOT_STOP, 'nothing', 'not a request to stop (list written before the rules)');
  every(NOT_STOP_CHECK, 'check', 'not blocked; a person looks');
  every(NOT_STOP_TIMES, 'times', 'a limit on hours; a person looks');
  every(OWN_NOT_STOP_CHECK, 'check', 'not blocked; a person looks');
  // "don't disturb / bother / trouble" count only with the person as the object
  every(["don't disturb me", 'please do not bother me again', "don't trouble us with these calls"], 'stop', 'the person is the object');
  every(["don't disturb the patient, I will take the message", "don't bother, I will come and collect it", "don't bother sending the report, I will collect it", "don't trouble yourself, I will pay online"], 'nothing', 'someone or something else is');
  // "leave me alone" is a request to stop — unless a time or a call back follows
  every(['leave me alone', 'please leave us alone', 'just leave me alone, I am not interested'], 'stop', 'leave me alone');
  every(['leave me alone for five minutes and call back', 'leave me alone right now, call me in the evening'], 'nothing', 'not now');
  // hours and days are a limit, not a refusal
  every(["I don't want to be called late at night", "I don't want calls in the morning", 'I do not want to be called on Sundays', 'raat ko mat call karna', 'रात को मत कॉल करना'], 'times', 'a limit on hours');
  // the same word order about somebody else, or said with "not now" in another sentence, goes to a person
  every(['papa ko mat call karna', 'Sharma ji ko mat call karna', 'abhi nahi, baad mein. waise bhi phone mat kar', 'abhi call mat karna jab tak main na bolu', 'not now, and please don\'t call until I say'], 'check', 'for a person');
  every(['mat call karo abhi, shaam ko karna', "don't call me now, call me later", 'wait until I tell the doctor', 'jab tak main na bolu payment mat kaatna'], 'nothing', 'not about being called again');
});

test('opt-out: the safety net sends an unclear "no" about calls to a person without burying the team in follow-ups', () => {
  // Ways of asking that no rule was written for. None may pass unnoticed: blocked, or put in front of a person.
  assert.ok(UNSEEN.length >= 30);
  for (const line of UNSEEN) for (const w of written(line)) assert.notEqual(heard(w), 'nothing', `a calling word beside a "no": ${w}`);
  // Everyday replies on appointment, payment, delivery and sales calls. None is blocked, and next to none is flagged.
  assert.ok(EVERYDAY.length >= 120);
  const flagged = EVERYDAY.filter((line) => heard(line) !== 'nothing');
  for (const line of EVERYDAY) assert.notEqual(heard(line), 'stop', `an ordinary reply: ${line}`);
  assert.ok(flagged.length <= 3, `of ${EVERYDAY.length} ordinary replies ${flagged.length} go to a person: ${flagged.join(' | ')}`);
  // what the net leaves alone: questions, what did or did not happen, somebody else's number, another time
  every(['aapne call kyon nahi kiya?', 'call nahi aaya tha', 'phone nahi utha paya', 'kisi ne call nahi kiya', 'unka number mat hatana', 'please stop the call recording', 'no need to call again, I will pay tomorrow',
    'dobara call karna mat bhoolna', 'call center ka number nahi lag raha', 'did you not call yesterday?'], 'nothing', 'left alone by the net');
  // unclear, so for a person: a "na" left hanging after the call word, calls that will not be put up with, a bell on a number
  every(['dobara call na ab', 'ab aur call bardasht nahi hoga', 'mere number pe ghanti mat bajao'], 'check', 'for a person');
  every(['ghanti mat bajana, baccha so raha hai', 'darwaze pe ghanti mat bajao'], 'nothing', 'a bell at a door');
  // "keep my number" is not "remove my number": nothing is blocked, and since a number, a remove word and a "no" stand together a person looks
  every(['mera number mat hatana, mujhe reminder chahiye', 'mera number hatana mat', 'मेरा नंबर मत हटाना'], 'check', 'for a person');
  every(['mera number hata do', 'mera number list se hata do', 'unka dehant ho gaya, unka number hata do', 'मेरा नंबर हटा दो'], 'stop', 'asks to be taken off the list');
});

test('opt-out: the assistant\'s sentence blocks only as its own promise, with no condition, no time limit and no other subject', () => {
  every(PROMISED, 'stop', 'the caller itself promises not to call again', saidByAssistant);
  every(NOT_PROMISED, 'nothing', 'not a promise never to call', saidByAssistant);
  // a condition, however it is worded
  for (const cond of ['If you pay today', 'Once you pay', 'After you pay', 'As soon as you pay', 'Unless the payment fails'])
    assert.equal(saidByAssistant(`${cond}, you will not be called again.`), 'nothing', cond);
  for (const line of ['We will not call you again until the report is ready.', 'We will not call you again till Friday.', 'Agar payment ho gaya to aapko call nahi aayega.', 'Yadi payment ho gaya to aapko call nahi aayega.',
    'Payment ho gaya to aapko call nahi aayega.', 'Payment karne par aapko call nahi aayega.', 'Payment ke baad aapko call nahi aayega.', 'Jab tak report nahi aati tab tak aapko call nahi karenge.',
    'जब तक रिपोर्ट नहीं आती तब तक आपको कॉल नहीं करेंगे।', 'भुगतान के बाद आपको कॉल नहीं आएगा।']) assert.equal(saidByAssistant(line), 'nothing', line);
  // a limit in time
  for (const when of ['today', 'this week', 'this month', 'for now'])
    assert.equal(saidByAssistant(`We will not call you again ${when}.`), 'nothing', when);
  for (const when of ['Is mahine', 'Is hafte', 'Kal tak', 'Abhi', 'Filhal'])
    assert.equal(saidByAssistant(`${when} aapko dobara call nahi karenge.`), 'nothing', when);
  // somebody else is the one who will not call
  for (const who of ['The doctor', 'The bank', 'The team', 'Someone else'])
    assert.equal(saidByAssistant(`${who} will not call you again.`), 'nothing', who);
  for (const who of ['Doctor', 'Doctor sahab', 'Sir', 'Madam', 'Bank', 'Team'])
    assert.equal(saidByAssistant(`${who} aapko call nahi karenge, aapko khud aana hoga.`), 'nothing', who);
  // an old number swapped for a new one is no opt-out, whoever says it
  for (const line of ['Aapka purana number hata diya hai aur naya number jod diya hai.', 'Your old number has been removed from our list and the new one added.'])
    assert.equal(saidByAssistant(line), 'nothing', line);
  // and on a whole call: the customer said nothing about calls, the assistant explained the reminders
  const a = analyzeCall({ transcript: 'assistant: Namaste, EMI reminder.\nuser: theek hai, kal bhar dunga\nassistant: Once you pay, you will not be called again.', agentKey: 'emi_reminder', seconds: 40 });
  assert.deepEqual([a.optOut, a.optOutUnsure ?? null], [false, null]);
});

test('personal data: asking to see or delete it is noticed in the word orders people use', () => {
  for (const line of ERASE) for (const w of written(line)) assert.equal(compliance.detectDataRequest(`assistant: Namaste\nuser: ${w}`), 'erase', `asks for deletion: ${w}`);
  for (const line of ACCESS) for (const w of written(line)) assert.equal(compliance.detectDataRequest(`assistant: Namaste\nuser: ${w}`), 'access', `asks what is held, or where the number came from: ${w}`);
  for (const line of NO_DATA_REQUEST) for (const w of written(line)) assert.equal(compliance.detectDataRequest(`assistant: Namaste\nuser: ${w}`), null, `an everyday sentence: ${w}`);
  // the two harmless flags the verifier named are gone
  assert.equal(compliance.detectDataRequest('user: forget me not flowers bhej do'), null);
  assert.equal(compliance.detectDataRequest('user: mera number kahan likha hai form mein'), null);
  // only the customer's own words count
  assert.equal(compliance.detectDataRequest('assistant: you can ask us to delete your data at any time\nuser: theek hai'), null);
  const a = analyzeCall({ transcript: 'assistant: Namaste\nuser: number kahan se mila', agentKey: 'lead_qualify', seconds: 20 });
  assert.deepEqual([a.dataRequest, a.escalate, a.followUpKind], ['access', true, 'data_request']);
});

test('reading a call: "call me" after "not to", "don\'t", "never" or "mat" is no hot lead and no request to be rung back', () => {
  const read = (user, agentKey = 'appointment') => analyzeCall({ transcript: `assistant: Namaste\nuser: ${user}\nassistant: Theek hai.`, agentKey, seconds: 40 });
  const told = read('Sir I already told your colleague not to call me');
  assert.deepEqual([told.outcome, told.optOut, told.escalate], ['opt_out', true, false], 'was a "hot lead" the team was asked to ring back');
  for (const line of ['I am already told about the offer', 'we have already told the doctor'])
    assert.notEqual(read(line, 'lead_qualify').outcome, 'hot_lead', `"already told" does not hold the word "ready": ${line}`);
  assert.equal(read('I am ready to book, call me today itself', 'lead_qualify').outcome, 'hot_lead', 'a real one still is');
  assert.equal(read("don't call me later, call me now, I am ready to book", 'lead_qualify').outcome, 'hot_lead', 'what is refused is left out, what is asked for stays');
  assert.equal(read("don't call me now, call me later").outcome, 'callback');
  assert.equal(read('please do not call me tomorrow, I am travelling').outcome, 'completed', 'not "ring me tomorrow"');
  assert.equal(read('abhi call mat karo, shaam ko karna').outcome, 'callback', 'a call in the evening is still asked for');
  assert.equal(read('mat call karo abhi, shaam ko karna').outcome, 'callback');
  // "leave me alone" with a time is a request to be rung later; without one it is a request to stop
  assert.deepEqual([read('leave me alone for five minutes and call back').outcome, read('leave me alone').outcome], ['callback', 'opt_out']);
  // a "don't call" in another sentence than the "not now": a person hears the call, the dialer does not ring again on a guess
  const both = read('abhi nahi, baad mein. waise bhi phone mat kar');
  assert.deepEqual([both.outcome, both.optOutUnsure, both.followUpKind], ['needs_human', 'stop', 'check']);
  const hours = read("haan theek hai. I don't want to be called late at night though");
  assert.deepEqual([hours.outcome, hours.optOut, hours.optOutUnsure, hours.escalate, hours.followUpKind, hours.escalateReason], ['confirmed', false, 'times', true, 'check', 'Asked not to be called at certain times - please check']);
});

test('reading a call: the two speakers are told apart under the other names transcripts use', () => {
  for (const [a, u] of [['assistant', 'user'], ['Agent', 'Customer'], ['bot', 'human'], ['AI', 'Caller'], ['AGENT', 'CUSTOMER']]) {
    const yes = analyzeCall({ transcript: `${a}: Namaste, kal 11 baje appointment hai.\n${u}: haan confirm hai, aa jaunga`, agentKey: 'appointment', seconds: 40 });
    assert.equal(yes.outcome, 'confirmed', `${a} / ${u}: the customer's "yes" is heard (it was read as no answer, and the contact rung again)`);
    // the assistant's own words are not the customer's: its "call me later" asks for nothing, its "urgent" is no hot lead
    const quiet = analyzeCall({ transcript: `${a}: This is urgent, please confirm. You can also say call me later.\n${u}: ok`, agentKey: 'lead_qualify', seconds: 40 });
    assert.ok(!['hot_lead', 'callback'].includes(quiet.outcome), `${a} / ${u}: ${quiet.outcome}`);
    const stopIt = analyzeCall({ transcript: `${a}: Namaste\n${u}: phone mat kar`, agentKey: 'appointment', seconds: 20 });
    assert.deepEqual([stopIt.outcome, stopIt.optOut], ['opt_out', true], `${a} / ${u}`);
  }
  // with times in front of each line, and with everything on one line
  assert.equal(analyzeCall({ transcript: '[00:01] Agent: Namaste\n[00:04] Customer: haan confirm hai, aa jaunga', agentKey: 'appointment', seconds: 40 }).outcome, 'confirmed');
  assert.equal(analyzeCall({ transcript: 'Agent: Namaste Customer: haan confirm hai, aa jaunga', agentKey: 'appointment', seconds: 40 }).outcome, 'confirmed');
  // no labels at all: every line counts, as before
  assert.equal(analyzeCall({ transcript: 'haan confirm hai, aa jaunga', agentKey: 'appointment', seconds: 40 }).outcome, 'confirmed');
});

test('on real calls: the missed requests now block the number; everyday sentences and the assistant\'s explanations do not', async () => {
  const c = await mk('Round Four Clinic');
  const STOPS = ['Sir I already told your colleague not to call me', 'I said not to call me', 'no calls please', 'please do not make any calls to me', 'I do not wish to receive calls', 'phone mat kar', 'call mat karne ka',
    'phone mat kariyo dobara', 'phone mat karjo', 'call karna bandh karo', 'nahi chahiye aapka call', 'mera number kaat do list se', 'busy hoon, phone mat kar dobara', 'मुझे कॉल मत करो।', 'दोबारा फोन मत करना।', 'कॉल मत करिएगा', 'मुझे कॉल ना करे'];
  // [what the customer says, what the assistant answers, the outcome of the call]
  const FINE = [
    ["haan confirm hai. report ke liye don't bother, I will come and collect it", 'Theek hai.', 'confirmed'],
    ["yes I will come. don't disturb the patient, I will take the message", 'Theek hai.', 'confirmed'],
    ["don't call me sir, call me Ramesh. haan confirm hai", 'Theek hai Ramesh ji.', 'confirmed'],
    ['you never call me on time, the appointment is already gone', 'Maaf kijiye.', 'completed'],
    ['theek hai, kal bhar dunga', 'Once you pay, you will not be called again.', 'confirmed'],
    ['doctor sahab khud phone karenge kya?', 'Doctor aapko call nahi karenge, aapko clinic aana hoga.', 'completed'],
    ['report kab aayegi?', 'Hum aapko tab tak call nahi karenge jab tak report nahi aati.', 'completed'],
    ['haan is mahine ka bhar diya', 'Aapko is mahine dobara call nahi aayega, agle mahine reminder aayega.', 'confirmed'],
  ];
  // [customer, assistant, outcome, what the person who checks is told]
  const CHECK = [
    ["haan theek hai. I don't want to be called late at night though", 'Theek hai.', 'confirmed', 'times'],
    ['galat number hata do, sahi number yeh hai. haan confirm hai', 'Theek hai.', 'wrong_number', 'stop'],
    ['kab tak phone aate rahenge?', 'Payment ho gaya to aapko call nahi aayega.', 'needs_human', 'stop'],
    ['abhi nahi, baad mein. waise bhi phone mat kar', 'Theek hai.', 'needs_human', 'stop'],
  ];
  const total = STOPS.length + FINE.length + CHECK.length;
  const camp = await campaigns.createCampaign({ clientId: c.id, name: 'Said on the call', agentKey: 'appointment', contacts: Array.from({ length: total }, () => ({ to: num(), vars: APPT })), ratePerMin: 60, maxAttempts: 3, retryMinutes: 15, startAt: JULY, start: true });
  assert.equal((await campaigns.tick({ placeCall: dialsFor(c), now: JULY, tickSeconds: 30 })).dialed >= total, true);
  const rows = await campaigns.listContacts(camp.id);
  assert.ok(rows.every((r) => r.status === 'calling'));
  const say = (row, user, assistant = 'Theek hai.') => report(c, 'appointment', row.callId, row.to, `assistant: Namaste, appointment ka reminder hai.\nuser: ${user}\nassistant: ${assistant}`);
  const contact = (row) => db.get('campaign_contacts', row.id);
  const log = (row) => db.get('calls', `bolna:${row.callId}`);
  let i = 0;
  for (const line of STOPS) {
    const row = rows[i++]; const r = await say(row, line);
    assert.deepEqual([r.outcome, r.optOut, r.suppressed], ['opt_out', true, true], line);
    assert.ok(await compliance.isSuppressed(c.id, row.to), `on the do-not-call list: ${line}`);
    assert.equal((await contact(row)).status, 'done', line);
    const next = await placeCall({ client: c, agentKey: 'appointment', to: row.to, vars: APPT, now: plus(24 * 60) });
    assert.deepEqual([next.ok, next.code], [false, 'SUPPRESSED'], `next day's call is refused: ${line}`);
  }
  for (const [user, assistant, outcome] of FINE) {
    const row = rows[i++]; const r = await say(row, user, assistant);
    assert.deepEqual([r.outcome, r.optOut ?? false, r.optOutCheck ?? null], [outcome, false, null], user);
    assert.equal(await compliance.isSuppressed(c.id, row.to), false, `not on the do-not-call list: ${user} / ${assistant}`);
    assert.deepEqual([(await log(row)).followUp, (await contact(row)).status], [null, 'done'], user);
    assert.ok((await placeCall({ client: c, agentKey: 'appointment', to: row.to, vars: APPT, now: plus(30 * 24 * 60) })).ok, `next month's call goes out: ${user}`);
  }
  for (const [user, assistant, outcome, check] of CHECK) {
    const row = rows[i++]; const r = await say(row, user, assistant);
    assert.deepEqual([r.outcome, r.optOut ?? false, r.optOutCheck, r.escalated], [outcome, false, check, true], user);
    assert.equal(await compliance.isSuppressed(c.id, row.to), false, `nothing is blocked: ${user}`);
    const l = await log(row);
    assert.deepEqual([l.followUp, l.followUpKind, l.optOutCheck], ['open', 'check', check], user);
    assert.equal((await contact(row)).status, 'done', `the campaign does not ring them again by itself: ${user}`);
  }
  assert.equal(alertsFor(c).filter((m) => /please check the call with/.test(m)).length, CHECK.length, 'the team is told once for each call a person should hear');
  const again = dialsFor(c);
  await campaigns.tick({ placeCall: again, now: plus(24 * 60), tickSeconds: 30 });
  assert.equal(again.count, 0, 'the next day\'s pass rings nobody');
  await stop(camp);
});

// ---------------------------------------------------------------- the do-not-call list
test('taking a number off the do-not-call list always leaves the withdrawal of consent on the ledger, also for an entry of the earlier version', async () => {
  const c = await mk('Old List Realty', 'real_estate'); const n = num(); const asked = '2026-05-02T06:00:00.000Z';
  const sales = (now) => placeCall({ client: c, agentKey: 'lead_qualify', to: n, vars: { interest: '2 BHK' }, consentRef: 'list-A', now });
  const ledger = (number = n) => db.list('consent', { where: { clientId: c.id, number } });
  // The entry as the earlier version wrote it: an end date, and no withdrawal row on the consent ledger.
  await db.put('suppression', `${c.id}:${n}`, { clientId: c.id, number: n, reason: 'opt_out_on_call', at: asked, until: '2026-12-30T06:00:00.000Z' });
  assert.deepEqual(await ledger(), []);
  assert.deepEqual([(await sales(JULY)).code], ['SUPPRESSED']);
  // Removed the way the console does it. The route answers that the record is kept — and now it is.
  const r = await env.post('/api/admin/suppression/remove', { client_id: c.id, number: n, reason: 'Customer asked in writing to be called again' }, ADMIN);
  assert.equal(r.status, 200);
  assert.match(r.json.note, /The record that this person withdrew consent is kept, so sales calls to this number still need fresh consent\./);
  assert.equal(await compliance.isSuppressed(c.id, n), false);
  const rows = await ledger();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].purpose, rows[0].source, rows[0].at, rows[0].revokedAt, rows[0].revokedReason], ['withdrawal', 'opt_out_on_call', asked, asked, 'opt_out_on_call'], 'dated the day the person asked, with the entry\'s reason');
  const no = await sales(plus(1));
  assert.deepEqual([no.ok, no.blocked, no.code], [false, true, 'NO_CONSENT'], 'a consent reference sent with the call is not fresh consent');
  assert.match(no.reason, /withdrew their consent/);
  // Consent recorded after the request does bring sales calls back.
  await compliance.logConsent({ clientId: c.id, number: n, purpose: 'marketing', source: 'web-form', ref: 'asked-again' });
  assert.ok((await sales(plus(2))).ok);

  // An entry with nothing but the number (the oldest shape): the withdrawal is still written, with a reason and a date.
  const bare = num();
  await db.put('suppression', `${c.id}:${bare}`, { clientId: c.id, number: bare });
  assert.equal(await compliance.removeSuppression(c.id, bare), true);
  const [w] = await ledger(bare);
  assert.deepEqual([w.purpose, w.source, w.revokedReason, w.at === w.revokedAt, Number.isNaN(Date.parse(w.at))], ['withdrawal', 'opt_out', 'opt_out', true, false]);
  // An entry of this version already has its row: removal writes no second one and does not move its date.
  const fresh = num();
  const made = await compliance.addSuppression(c.id, fresh, 'manual');
  const before = await ledger(fresh);
  await new Promise((res) => setTimeout(res, 8));
  await compliance.removeSuppression(c.id, fresh);
  assert.deepEqual(await ledger(fresh), before);
  assert.deepEqual([before.length, before[0].at, before[0].source], [1, made.at, 'manual']);
  // The helper on its own writes only when the row is absent; a new request to stop moves the date forward.
  assert.equal(await compliance.keepWithdrawal({ clientId: c.id, number: fresh, reason: 'manual', at: '2020-01-01T00:00:00.000Z' }), false);
  assert.equal((await ledger(fresh))[0].at, made.at);
  await new Promise((res) => setTimeout(res, 8));
  const later = await compliance.addSuppression(c.id, fresh, 'opt_out_on_call');
  assert.deepEqual([(await ledger(fresh)).length, (await ledger(fresh))[0].at, (await ledger(fresh))[0].source], [1, later.at, 'opt_out_on_call']);
  // A number that is not on the list: nothing is removed and nothing is written.
  const stranger = num();
  assert.equal(await compliance.removeSuppression(c.id, stranger), false);
  assert.deepEqual(await ledger(stranger), []);
});

// ---------------------------------------------------------------- the dialer
test('a dial the engine gave no clear answer to: when the call\'s report arrives, the person is not rung again', async () => {
  await live(async (engine) => {
    const c = await onTrial('Unsure Clinic'); await liveAgent(c, 'appointment');
    const [answered, missed] = [num(), num()];
    const camp = await campaigns.createCampaign({ clientId: c.id, name: 'No clear answer', agentKey: 'appointment', contacts: [answered, missed].map((to) => ({ to, vars: APPT })), ratePerMin: 60, maxAttempts: 3, retryMinutes: 15, startAt: JULY, start: true });
    const rows = () => campaigns.listContacts(camp.id);
    const callsTo = (to) => db.list('calls', { where: { clientId: c.id, to } });
    // The engine answers 500 to both dial requests. Nobody can say whether the phones ring.
    engine.status = 500;
    const first = await campaigns.tick({ placeCall: dialsFor(c), now: JULY, tickSeconds: 30 });
    engine.status = 200;
    assert.deepEqual([first.dialed, first.unconfirmed], [0, 2]);
    const waiting = await rows();
    for (const r of waiting) {
      assert.deepEqual([r.status, r.lastCode, r.attempts, /^unconfirmed_/.test(r.callId)], ['retry', 'DIAL_UNCONFIRMED', 1, true]);
      assert.ok(r.nextAt >= '2026-07-15T18:30:00.000Z', 'not today again on a guess');
    }
    assert.deepEqual([await db.count('minute_holds', { clientId: c.id }), await db.count('dial_slots', { clientId: c.id })], [2, 2], 'the minutes and the day\'s slot stay taken: the phone may be ringing');
    const standIn = (await callsTo(answered))[0];
    assert.deepEqual([standIn.status, standIn.callId, !!standIn.hold], ['unknown', waiting[0].callId, true]);

    // The first call did go out. The person answered and confirmed; the engine reports it under the call's real id.
    const done = await report(c, 'appointment', 'ex-real-1', answered, 'assistant: Namaste\nuser: haan confirm hai, aa jaunga', { now: plus(2), conversation_duration: 45 });
    assert.deepEqual([done.ok, done.outcome, done.billed], [true, 'confirmed', true]);
    const got = await db.get('campaign_contacts', waiting[0].id);
    assert.deepEqual([got.status, got.outcome, got.callId, got.attempts, got.nextAt], ['done', 'confirmed', 'ex-real-1', 1, null], 'the report found its contact');
    const logs = await callsTo(answered);
    assert.equal(logs.length, 1, 'the call is listed once: the row of the unconfirmed dial became the row of the call');
    assert.deepEqual([logs[0].callId, logs[0].status, logs[0].source, logs[0].campaignId, logs[0].contactId, logs[0].attempt, logs[0].slot, logs[0].unconfirmedAs, logs[0].seconds],
      ['ex-real-1', 'completed', 'campaign', camp.id, waiting[0].id, 1, standIn.slot, standIn.callId, 45]);
    assert.equal(await db.get('calls', `bolna:${standIn.callId}`), null);
    assert.equal(await db.get('minute_holds', standIn.hold), null, 'the minutes held for the dial are let go: they are on the meter now');
    assert.equal(await compliance.callsToday(c.id, answered, plus(3)), 1, 'one call to this number today, not two');
    assert.equal((await db.list('usage', { where: { clientId: c.id } })).length, 1);
    // the same report again changes nothing
    assert.equal((await report(c, 'appointment', 'ex-real-1', answered, 'assistant: Namaste\nuser: haan confirm hai, aa jaunga', { now: plus(3), conversation_duration: 45 })).duplicate, true);
    assert.equal((await callsTo(answered)).length, 1);

    // The second call went out too and rang out. Its report lets the minutes go; the retry stays where it was (tomorrow).
    await report(c, 'appointment', 'ex-real-2', missed, '', { status: 'no-answer', now: plus(3) });
    const m = await db.get('campaign_contacts', waiting[1].id);
    assert.deepEqual([m.status, m.attempts, m.callId], ['retry', 1, 'ex-real-2']);
    assert.deepEqual([(await callsTo(missed)).map((x) => `${x.callId}/${x.status}`), await db.count('minute_holds', { clientId: c.id })], [['ex-real-2/failed'], 0]);

    // Next morning: one dial request, for the person who was not reached.
    const before = engine.hits.length; const dial = dialsFor(c);
    await campaigns.tick({ placeCall: dial, now: new Date('2026-07-16T05:00:00Z'), tickSeconds: 30 });
    assert.deepEqual([dial.count, engine.hits.length - before], [1, 1], 'the person who answered is not rung again');
    assert.deepEqual((await rows()).map((r) => `${r.status}/${r.attempts}`), ['done/1', 'calling/2']);
    assert.equal((await callsTo(answered)).length, 1);
    await stop(camp);

    // The last attempt a campaign had: the contact was given up on, and the report still ends it properly.
    const d = await onTrial('Unsure Once Clinic'); await liveAgent(d, 'appointment'); const only = num();
    const camp2 = await campaigns.createCampaign({ clientId: d.id, name: 'One try', agentKey: 'appointment', contacts: [{ to: only, vars: APPT }], ratePerMin: 60, maxAttempts: 1, startAt: JULY, start: true });
    engine.status = 500; await campaigns.tick({ placeCall: dialsFor(d), now: JULY, tickSeconds: 30 }); engine.status = 200;
    const [row] = await campaigns.listContacts(camp2.id);
    assert.deepEqual([row.status, row.lastCode], ['failed', 'DIAL_UNCONFIRMED']);
    await report(d, 'appointment', 'ex-real-3', only, 'assistant: Namaste\nuser: haan aa jaungi', { now: plus(2) });
    const end = await db.get('campaign_contacts', row.id);
    assert.deepEqual([end.status, end.outcome, end.callId, await db.count('minute_holds', { clientId: d.id })], ['done', 'confirmed', 'ex-real-3', 0]);
    // a report about another assistant's call to a number with an unconfirmed dial is not that dial
    const e = await onTrial('Unsure Other Clinic'); await liveAgent(e, 'appointment'); const other = num();
    const camp3 = await campaigns.createCampaign({ clientId: e.id, name: 'Other', agentKey: 'appointment', contacts: [{ to: other, vars: APPT }], ratePerMin: 60, maxAttempts: 2, startAt: JULY, start: true });
    engine.status = 500; await campaigns.tick({ placeCall: dialsFor(e), now: JULY, tickSeconds: 30 }); engine.status = 200;
    await report(e, 'feedback', 'someone-else-4', other, 'assistant: Namaste\nuser: 5', { now: plus(2) });
    const [still] = await campaigns.listContacts(camp3.id);
    assert.deepEqual([still.status, still.lastCode, /^unconfirmed_/.test(still.callId), (await db.get('calls', 'bolna:someone-else-4')).contactId ?? null], ['retry', 'DIAL_UNCONFIRMED', true, null]);
    await stop(camp2); await stop(camp3);
  });
});

test('two dialer passes a few milliseconds apart ring each contact once, also across a half-hour mark; a claim left by a stopped server frees itself', async () => {
  const mark = new Date('2026-07-15T07:00:00Z'); // 12:30 India time
  const at = (ms) => new Date(mark.getTime() + ms);
  for (const [label, a, b] of [['on either side of the half-hour mark', -5, 5], ['on either side, the later pass first', 3, -3], ['just before it', -40, -30], ['just after it', 30, 40]]) {
    for (let round = 0; round < 3; round++) {
      const c = await mk(`Mark ${a} ${b} ${round} Clinic`);
      const camp = await campaigns.createCampaign({ clientId: c.id, name: 'Mark', agentKey: 'appointment', contacts: Array.from({ length: 4 }, () => ({ to: num(), vars: APPT })), ratePerMin: 60, startAt: JULY, start: true });
      const slow = dialsFor(c, 15); // the engine takes a moment to answer, as a real one does
      await Promise.all([campaigns.tick({ placeCall: slow, now: at(a), tickSeconds: 30 }), campaigns.tick({ placeCall: slow, now: at(b), tickSeconds: 30 })]);
      assert.equal(slow.count, 4, `${label}: four contacts, four dial requests`);
      for (const r of await campaigns.listContacts(camp.id)) assert.deepEqual([r.status, r.attempts, await db.count('calls', { clientId: c.id, to: r.to })], ['calling', 1, 1], `${label}: ${r.to}`);
      const claims = await db.list('dial_claims', { where: { campaignId: camp.id } });
      assert.deepEqual(claims.map((x) => x.id).sort(), (await campaigns.listContacts(camp.id)).map((r) => `${r.id}:1`).sort(), 'one claim per contact and attempt, whatever the time');
      await stop(camp);
    }
  }

  // A server took the claims at 11:30 and stopped before it marked the contacts as being rung.
  const c = await mk('Claimed Clinic');
  const camp = await campaigns.createCampaign({ clientId: c.id, name: 'Left behind', agentKey: 'appointment', contacts: Array.from({ length: 3 }, () => ({ to: num(), vars: APPT })), ratePerMin: 60, startAt: JULY, start: true });
  const rows = await campaigns.listContacts(camp.id);
  for (const r of rows) await db.insert('dial_claims', `${r.id}:1`, { campaignId: camp.id, contactId: r.id, attempt: 1, at: JULY.toISOString() });
  const dial = dialsFor(c, 10);
  await campaigns.tick({ placeCall: dial, now: plus(10), tickSeconds: 30 });
  await campaigns.tick({ placeCall: dial, now: plus(30), tickSeconds: 30 });
  assert.deepEqual([dial.count, (await campaigns.listContacts(camp.id)).map((r) => r.status)], [0, ['queued', 'queued', 'queued']], 'for half an hour the claim holds: its owner may still be dialling');
  // After that the contacts are free again — and two passes that both find the old claims still ring each person once.
  await Promise.all([campaigns.tick({ placeCall: dial, now: plus(31), tickSeconds: 30 }), campaigns.tick({ placeCall: dial, now: new Date(plus(31).getTime() + 4), tickSeconds: 30 })]);
  assert.equal(dial.count, 3, 'three contacts, three dial requests');
  for (const r of await campaigns.listContacts(camp.id)) assert.deepEqual([r.status, r.attempts, await db.count('calls', { clientId: c.id, to: r.to })], ['calling', 1, 1], r.to);
  const taken = await db.list('dial_claims', { where: { campaignId: camp.id } });
  assert.ok(taken.length === 3 && taken.every((x) => x.at > plus(30).toISOString()), 'the old claims were replaced by the claims of the pass that rang');
  await stop(camp);
});

// ---------------------------------------------------------------- contact lists
test('a pasted list is read by its tabs, and a semicolon file by its semicolons, even when a heading holds a comma', async () => {
  const pasted = parseCsvDetailed('Phone\tCustomer Name\tExpert\tDate, Day\tTime\n9829012403\tMeena\tDr. Rao\tMonday\t11\n');
  assert.deepEqual(pasted.header, ['phone', 'customer_name', 'expert', 'date_day', 'time']);
  assert.deepEqual(pasted.rows[0].values, { phone: '9829012403', customer_name: 'Meena', expert: 'Dr. Rao', date_day: 'Monday', time: '11' });
  assert.deepEqual(parseCsvDetailed('Mobile\tName, Surname\texpert\n9829012404\tMeena Sharma\tDr. Rao\n').rows[0].values, { mobile: '9829012404', name_surname: 'Meena Sharma', expert: 'Dr. Rao' });
  const semi = parseCsvDetailed('phone;customer_name;expert;date, day;time\n9829012414;Meena;Dr. Rao;Monday;11\n');
  assert.deepEqual(semi.header, ['phone', 'customer_name', 'expert', 'date_day', 'time']);
  assert.equal(semi.rows[0].values.date_day, 'Monday');
  // a tab inside a quoted heading is part of the heading, not a separator
  assert.deepEqual(parseCsvDetailed('"Phone\tNo",name\n9829012420,Meena\n').header, ['phone_no', 'name']);
  // Comma files are read exactly as before: a tab or semicolons inside values, quoted headings, as many semicolons as commas.
  assert.deepEqual(parseCsvDetailed('phone,customer_name,note\n9829012415,Meena; Ravi,"a\tb"\n').rows[0].values, { phone: '9829012415', customer_name: 'Meena; Ravi', note: 'a\tb' });
  assert.deepEqual(parseCsvDetailed('"Phone","Customer Name"\n"9829012416","Sharma, Meena"\n').rows[0].values, { phone: '9829012416', customer_name: 'Sharma, Meena' });
  assert.deepEqual(parseCsvDetailed('phone,"name; surname",city\n9829012417,Meena Sharma,Jaipur\n').header, ['phone', 'name_surname', 'city']);
  assert.deepEqual(parseCsvDetailed('phone,name;surname\n9829012418,Meena;Sharma\n').header, ['phone', 'name_surname'], 'one comma, one semicolon: commas, as before');
  assert.deepEqual(parseCsvDetailed('phone;name\n9829012419;Meena\n').header, ['phone', 'name']);
  assert.deepEqual(parseCsvDetailed('phone\n9829012421\n').rows[0].values, { phone: '9829012421' });

  const c = await mk('Heading Clinic');
  const upload = async (name, csv) => { const camp = await campaigns.createCampaign({ clientId: c.id, name, agentKey: 'appointment', csv }); return (await campaigns.listContacts(camp.id))[0]; };
  const one = await upload('name and surname', 'Mobile\tName, Surname\texpert\tdate\ttime\n9829012404\tMeena Sharma\tDr. Rao\tMonday\t11\n');
  assert.deepEqual([one.to, one.vars.name_surname, one.vars.expert, one.vars.date, one.vars.time], ['+919829012404', 'Meena Sharma', 'Dr. Rao', 'Monday', '11']);
  // A heading the script cannot use is refused for what it is, and the answer shows the columns as they were read.
  for (const csv of ['Phone\tCustomer Name\tExpert\tDate, Day\tTime\n9829012403\tMeena\tDr. Rao\tMonday\t11\n', 'phone;customer_name;expert;date, day;time\n9829012414;Meena;Dr. Rao;Monday;11\n'])
    await assert.rejects(() => campaigns.createCampaign({ clientId: c.id, name: 'date and day', agentKey: 'appointment', csv }),
      /No contact could be added\. This assistant speaks these details, so every row needs them: expert, date, time\..*Columns found in the file: phone, customer_name, expert, date_day, time\.$/);
});

// ---------------------------------------------------------------- minute limits
test('simulated calls at the same moment hold no minutes: ten at once with three minutes left are all placed', async () => {
  // The engine is not live (DRY_RUN): the calls are on no line and never report back. If they took a hold, only the
  // two that fit in three minutes would go out and a trial account could not run a simulated list.
  const s = await onTrial('Simulated Rush Clinic');
  await billing.recordUsage({ clientId: s.id, callId: 'used-97s', seconds: 97 * 60, now: JULY });
  const rs = await Promise.all(Array.from({ length: 10 }, () => placeCall({ client: s, agentKey: 'appointment', to: num(), vars: APPT, now: JULY })));
  assert.deepEqual([rs.filter((r) => r.ok).length, rs.filter((r) => r.ok && r.dryRun).length], [10, 10], JSON.stringify(rs.filter((r) => !r.ok).map((r) => r.code)));
  assert.equal(await db.count('minute_holds', { clientId: s.id }), 0);
  assert.deepEqual(await compliance.minuteBudget(s, JULY), { cap: 100, period: 'trial', used: 97, inFlight: 0, remaining: 3 });
});

test('minute limit, ten live requests at once with three minutes left: never more than fit, and as a rule all that fit', async () => {
  await live(async (engine) => {
    let full = 0; const rounds = 8;
    for (let i = 0; i < rounds; i++) {
      const c = await onTrial(`Rush Round Clinic ${i}`); await liveAgent(c, 'appointment');
      await billing.recordUsage({ clientId: c.id, callId: `used-97r${i}`, seconds: 97 * 60, now: JULY });
      const before = engine.hits.length;
      const rs = await Promise.all(Array.from({ length: 10 }, () => placeCall({ client: c, agentKey: 'appointment', to: num(), vars: APPT, now: JULY })));
      const placed = rs.filter((r) => r.ok).length;
      assert.ok(placed >= 1 && placed <= 2, `round ${i}: ${placed} placed`);
      assert.equal(engine.hits.length - before, placed);
      for (const r of rs.filter((x) => !x.ok)) assert.deepEqual([r.code, r.retryable, r.scope], ['MINUTE_CAP', true, 'time']);
      const b = await compliance.minuteBudget(c, JULY);
      assert.ok(b.used + b.inFlight <= 100, JSON.stringify(b));
      if (placed === 2) full++;
    }
    // Two calls fit. On the file store both always go out; on Postgres one of them is now and then held back for a
    // few minutes (it may be retried). That must stay the exception, not become the rule.
    if (db.kind === 'file') assert.equal(full, rounds);
    assert.ok(full >= rounds / 2, `both calls that fit went out in ${full} of ${rounds} rounds`);
  });
});

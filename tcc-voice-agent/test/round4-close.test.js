// Round 4, closing: what the last check still found. Calls: requests to stop that an earlier version acted on and
// a later one let go, sentences of the assistant that blocked a number without being a promise, pauses and names
// taken for "never call me", requests about personal data in yet another word order, a comma file with a stray
// tab, an old do-not-call entry that lapses. Money: the note behind "invoices are waiting" after one client is
// issued by hand or when more than fifty wait, an older record that is on trial again, a rarely used key during
// a flood of wrong ones, a save while dry run is on, the message for a month issued early, a client renamed
// through the API. Live-mode cases talk to a local mock engine on 127.0.0.1 only.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mockQuestions } from './bolna-questions.js';
import { boot, db, bolnaEvent, ADMIN } from './helpers.js';
import * as compliance from '../src/services/compliance.js';
import * as billing from '../src/services/billing.js';
import * as money from '../src/util/money.js';
import * as clients from '../src/services/clients.js';
import * as bolna from '../src/engines/bolna.js';
import { placeCall } from '../src/services/calls.js';
import { processCallEvent } from '../src/services/events.js';
import { parseCsvDetailed } from '../src/util/csv.js';
import { resetRateLimits } from '../src/middleware.js';
import { sent as alerts } from '../src/integrations/notify.js';

const { createClient, getClient } = clients;
const env = await boot();
test.after(() => env.close());
const JULY = new Date('2026-07-15T06:00:00Z'); // 11:30 India time
const withEnv = async (vars, fn) => { const old = {}; for (const k in vars) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k in old) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } } };
let seq = 0, made = 0;
const num = () => `+9197555${String(10000 + ++seq)}`;
const mk = async (name, vertical = 'clinic', over = {}) => getClient((await createClient({ name: `Close ${++made} ${name}`, vertical, tier: 'scale', status: 'active', ...over })).client.id);
const fresh = (seen) => alerts.filter((a) => !seen.has(a));
const running = billing.monthKey();
const back = (n) => { let m = running; for (let i = 0; i < n; i++) m = money.prevMonth(m); return m; };
const label = money.monthLabel;
const day = (month, dd = '10') => `${month}-${dd}T06:00:00.000Z`;

// ---------------------------------------------------------------- what people say
const kind = (s) => (s.optOut ? 'stop' : s.unsure === 'times' ? 'times' : s.unsure ? 'check' : 'nothing');
const heard = (line) => kind(compliance.optOutSignal({ transcript: `assistant: Namaste\nuser: ${line}` }));
const saidByAssistant = (line) => kind(compliance.optOutSignal({ transcript: `assistant: Namaste\nuser: haan boliye\nassistant: ${line}` }));
// Every line is read as it stands and again the way speech-to-text writes it, with a full stop or a danda.
const isHindi = (l) => /[\u0900-\u097F]/.test(l);
const written = (l) => (/[.!?\u0964\u0965]$/.test(l) ? [l] : isHindi(l) ? [l, `${l}\u0964`, `${l}.`] : [l, `${l}.`, `${l}!`]);
const every = (list, want, why, read = heard) => { for (const line of list) for (const w of written(line)) assert.equal(read(w), want, `${why}: ${w}`); };
const X = (lists) => lists.reduce((acc, l) => acc.flatMap((a) => l.map((b) => a + b)), ['']);

// Sentences put together from parts: who, "again", call or phone, the refusal, a closing word, how it ends. The
// parts were chosen by running the code before round 3 (commit c2785b3) over a wider grid and keeping only those
// for which it put EVERY sentence on the do-not-call list: 42,184 sentences in all. A fixed list of examples had
// let whole families through (a verb, a tag question); here every combination is asked.
const GRID = {
  hinglish: [['', 'mujhe ', 'aap mujhe ', 'bhai '], ['dobara ', 'aage se ', 'aaj ke baad ', 'phir se ', 'kabhi '], ['call', 'phone'],
    [' mat karo', ' mat karna', ' mat kijiye', ' mat dena', ' mat do', ' mat dijiye', ' mat dijiyega', ' na karein', ' na karna', ' nahi karna', ' nahi chahiye', ' na aaye', ' nahi aaye', ' band karo', ' karna band karo', ' karna band kar do', ' karna band karoge', ' mat kiya karo', ' nahi', ' mat lagana'],
    ['', ' dobara', ' kabhi', ' please'], ['', '.', '!', '?', ', okay?', ', theek hai?', ', samjhe?', ' na?', ' ya nahi?', ' please?', ', kitni baar bolun?']],
  english: [['', 'please ', 'I said ', 'listen, '], ["don't call me", 'do not call me', 'stop calling me', 'never call me', "don't phone me", "don't contact me", 'no more calls', 'not interested', "I'm not interested", 'I am not interested', 'remove my number', 'take me off your list', 'stop these calls', "don't call this number"],
    ['', ' again', ' anymore', ' ever again', ' please', ' okay'], ['', '.', '!', '?', ', okay?', ', understand?', ', right?', ', how many times should I tell you?', ' or not?']],
  hindi: [['', 'मुझे ', 'कृपया '], ['', 'दोबारा ', 'आगे से ', 'अब ', 'कभी '], ['कॉल', 'फोन'], [' मत करो', ' मत करना', ' मत कीजिए', ' मत देना', ' न करें', ' नहीं करना', ' नहीं चाहिए', ' नहीं आए', ' करना बंद करो', ' बंद करो', ' मत किया करो'], [' दोबारा', ' कभी'], ['', '।', '?', ', ठीक है?', ' ना?', ', समझे?']],
};
// The only ones that go to a person instead of the list: sentences that ask rather than tell, and one wish that
// can also be a complaint ("the calls never came"). Everything else is a request to stop.
const ASKED = [/ karna band karoge/, /(?:call|phone) nahi(?: please)?(?: na| ya nahi)?\?$/, /not interested.*\?$/, /नहीं आए कभी/];

test('opt-out, built from parts: every sentence the earlier code blocked is still acted on, and all but the questions block the number', () => {
  const count = { stop: 0, check: 0, times: 0 };
  for (const [name, parts] of Object.entries(GRID)) {
    for (const line of X(parts)) {
      const got = heard(line);
      assert.notEqual(got, 'nothing', `${name}: blocked before, ignored now: ${line}`);
      if (got !== 'stop') assert.ok(ASKED.some((re) => re.test(line)), `${name}: goes to a person without being a question: ${line} (${got})`);
      count[got]++;
    }
  }
  assert.deepEqual(count, { stop: 40020, check: 2164, times: 0 });
});

// ---- The families that had been lost: each was on the do-not-call list before round 3 and "nothing" afterwards.
const LOST = [
  // "call mat dena / do / dijiye(ga)": the verb is "give"
  'call mat dena', 'Mujhe call mat dena.', 'dobara call mat do', 'aage se call mat dijiye', 'kripya call mat dijiyega', 'phone mat dena dobara', 'mujhe phone na dein dobara', "Don't give me calls again.",
  // a wish: "may no call come"
  'Ab mujhe call na aaye.', 'aage se call nahi aaye', 'mujhe dobara call na aaye', 'call na aaye to accha hai', 'mujhe koi call na aaye ab',
  // "not interested" with a tag or a question after it
  'not interested, okay?', "I'm not interested, understand?", 'I am not interested, theek hai?', 'not interested yaar, kitni baar bolun?', 'interested nahi hoon, samjhe?',
  // a request that ends like a question
  'Dobara call nahi please?', 'aaj ke baad phone nahi theek hai?', 'call mat karo, samjhe?', 'call mat karna, okay?', 'phone mat karo na?',
];
// Asked as a real question: a person hears the call. Never "nothing".
const LOST_ASKED = ['Kya aap call karna band karoge?', 'Phone karna band karoge ya nahi?', 'aap call karna band karoge kya?', 'call nahi karoge na ab?'];
// ---- Never caught before: said with "now" or "today", about "nobody", as a wish, in a spelling of its own.
const MISSED = [
  "from today don't call me", "I'm telling you now, don't call me", 'aaj bol raha hoon, call mat karna', 'abhi bol diya na call mat karo', 'abhi abhi bola tha call mat karo',
  'main busy aadmi hoon, call mat kiya karo', 'kal bhi mana kiya tha, phir aaj call kar diya, mat karo', 'Nobody should call me again.', 'No one should call me from your company.',
  'please make sure nobody calls me again', "Make sure I don't get any calls again.", 'Ab mujhe call na aaye', 'Aap call karna band kyun nahi karte?', 'Kyun call karte ho baar baar, mat karo na?',
  'Fone mat karo.', 'काॅल मत करो', "Call me again and I'll report you", 'Give me no more calls.',
  'Don\u2019t call me again', 'I don\u2019t want any more calls', // the apostrophe a phone keyboard writes
];
const MISSED_CHECK = ['calls not required'];

test('opt-out: the requests that had been lost, and the ones never caught, block the number again', () => {
  every(LOST, 'stop', 'was blocked before round 3');
  every(LOST_ASKED, 'check', 'a question about stopping goes to a person');
  every(MISSED, 'stop', 'a request to stop');
  every(MISSED_CHECK, 'check', 'unclear, so a person hears it');
});

// ---- What is not "never call me again", though it holds the words.
const PAUSE = ["Don't call me for two days.", 'do not call me till the 10th', "don't call me this week", 'please do not call until next month', 'do din call mat karna', 'is mahine call mat karna',
  'das tareekh tak call mat karna', 'jab tak main na bolun call mat karna', 'ek hafte tak phone mat karna', 'अगले हफ्ते तक कॉल मत करना'];
const NAMED = ["Don't call me a defaulter", "Don't call it late", "don't call me a liar", 'do not call it a loan, it is an advance'];
const NAMED_CHECK = ["Don't call me beta, I am older than you.", "Don't call me madam ji, just tell me the amount."];
const OTHER_STOP = ['Band karo ye bakwas, amount batao.', 'Ye sab band karo aur discount do.', 'Recording mat karo call ki.'];
const ONE_KIND = ["Don't call me for offers, only for my appointments.", 'Video call mat karna, normal call karo.', 'Marketing calls band karo, baaki theek hai.', 'offers ke liye call mat karna, sirf appointment ke liye karna'];
const OWN_HABIT = ["I don't call customers on Sunday.", 'We never call patients after eight.', "I don't call anyone back from this number."];
// Left as they were on purpose: with nothing after them these are requests to stop.
const STILL_STOP = ["don't call me sir", 'Band karo ye sab.', 'Marketing calls band karo.', 'agar payment ho gaya to call mat karna', 'payment ho gaya hai, ab call mat karna', 'call mat karo, WhatsApp kar do'];

test('opt-out: a pause, a name, a "stop" about something else, one kind of call and the speaker\'s own habit block nobody', () => {
  every(PAUSE, 'times', 'a pause is for a person to note, not a block for good');
  every(NAMED, 'nothing', 'about what to call something');
  every(NAMED_CHECK, 'check', 'about how to be addressed, with more to say');
  every(OTHER_STOP, 'check', 'stop, but not the calls');
  every(ONE_KIND, 'check', 'one kind of call, the rest is welcome');
  every(OWN_HABIT, 'nothing', 'the speaker\'s own calls');
  every(STILL_STOP, 'stop', 'still a request to stop');
});

// ---- The assistant's own sentence blocks only as a promise with nothing attached.
const NOT_A_PROMISE = [
  'If you pay today, we will not call you again.', 'We will not call you again until the 15th.', 'Our delivery partner will not call you again.', 'Shall we stop calling you?', 'We will not call you on Sundays.',
  'Once the payment is received we will stop calling you.', 'I cannot promise that we will not call you again.', 'Aap payment kar denge to hum dobara call nahi karenge.', 'Kya hum aapko dobara call na karein?',
  'We will not call you again about this invoice.', 'Courier wala aapko dobara call nahi karega.', 'We will not call you again this month.', 'Do you want us to remove your number?',
  'Hum aapko 10 tareekh tak call nahi karenge.', 'I will not call you again today, sir.', 'Agar aap chahein to hum aapka number hata denge.',
];
const PROMISE = [
  'Okay sir, we will stop calling you.', 'Theek hai, main aapka number hata deti hoon.', 'We will not call you again.', 'Theek hai, hum aapko dobara call nahi karenge.', 'I have removed your number from our list.',
  'Sure, I will make sure you are not contacted again.', 'Ji bilkul, aapka number hamari list se hata diya gaya hai.', 'Understood, we will not call you again, Mr. Sharma.',
];

test('opt-out: the assistant\'s sentence with a condition, a date, another party or a question mark blocks nobody; its plain promise does', () => {
  for (const line of NOT_A_PROMISE) assert.notEqual(saidByAssistant(line), 'stop', `not a promise to this person: ${line}`);
  for (const line of PROMISE) assert.equal(saidByAssistant(line), 'stop', `a promise: ${line}`);
});

// ---------------------------------------------------------------- personal data
const data = (line) => compliance.detectDataRequest(`assistant: Namaste\nuser: ${line}`);
const ERASE = [
  'Delete my call recordings.', 'I withdraw my consent, delete everything you hold on me.', 'I do not want you to keep my data.', 'Meri call recording delete kar dijiye.', 'Mera naam aur number apne database se nikal do.',
  'Meri details aapke system mein nahi honi chahiye, delete karo.', 'Meri file band karke data hata do.',
  // other word orders again, written for this round
  'Please delete whatever recordings you have of me.', 'Erase my number and my name from your records.', 'Mera account aur data dono delete kar do.', 'मेरा नाम और नंबर अपने रिकॉर्ड से हटा दीजिए', 'Stop storing my data and delete it.',
  'Remove everything you have about me.', 'I would like my records deleted from your company.', 'Can you wipe whatever details you have of mine?', 'Jo details aapne meri rakhi hain wo mita do.', 'Delete karo mera pura record.',
  'I request deletion of my personal information.', 'Aapke system se meri details hatni chahiye.', 'Is company se mera data hatwa do.', 'मेरी डिटेल्स अपने सिस्टम से हटा दीजिए', 'Sab data mita do mera.',
];
const ACCESS = [
  'From where did you people get my contact?', 'Can I get a copy of the data you hold on me?', 'Tell me what all you know about me.', 'Aap logon ko mera number kaun deta hai?', 'Mere baare mein aapke paas kya kya jaankari hai?',
  'Aapke system mein mera kya record hai?', 'Meri details kahan se aayi aapke paas?', 'Aapke paas meri details kaise pahunchi?', 'Where is my data stored and who can see it?', 'Mera data kiske paas hai?',
  'Tumhare paas mera number kaise hai?', 'Is number ka pata kaise chala aapko?', 'मेरा नंबर आपके पास कैसे आया?', 'मेरे बारे में आपके पास क्या जानकारी है?',
  // other word orders again, written for this round
  'Who gave you this number?', 'Where did you people get my details from?', 'Aapke paas mera number kaise pahuncha?', 'Mere baare mein kya kya pata hai aapko?', 'Who told you my number?', 'From whom did you get this number?',
  'Who is giving you people my number?', 'Yeh number aapko kaise mil gaya?', 'Meri kya kya details hain aapke paas?', 'Show me the details you have stored about me.', 'Mera number tumhe kisne de diya?', 'आपको मेरा नंबर कैसे मिला?',
];
const NO_DATA_REQUEST = [
  'Aapka number kahan se aaya, ye naya hai?', 'Doctor ka number kahan se milega?', 'Delete the old address and add the new one.', 'Mera purana appointment hata do.', 'Mera data khatam ho gaya, WiFi pe hoon.',
  'Delete my old appointment and add a new one.', 'Please remove my name from the waiting list, I got the appointment.', 'How do I get my report?', 'Mera number badal gaya hai, naya likh lo.', 'Ye number kiska hai?',
  'Maine form delete kar diya galti se.', 'Mera appointment delete mat karna.', "Don't delete my records, I need them for the claim.", 'Can I get my details updated?', 'Aapka data kahan se aata hai?',
  'What data plan do you have for me?', 'Who will call me on this number?', 'Kaise ho, ye mera number hai.', 'Meri report delete ho gayi phone se, dobara bhej do.', 'Mere baare mein doctor ne kya kaha?',
];

test('personal data: a request to erase or to see is noticed by its parts, in whatever order they come', () => {
  for (const line of ERASE) assert.equal(data(line), 'erase', `asks for deletion: ${line}`);
  for (const line of ACCESS) assert.equal(data(line), 'access', `asks what is held, or where the number came from: ${line}`);
  for (const line of NO_DATA_REQUEST) assert.equal(data(line), null, `an everyday sentence: ${line}`);
  // "Don't delete" is the opposite request, also when a request to see follows it.
  assert.equal(data("Don't delete my records. What details do you have about me?"), 'access');
});

// ---------------------------------------------------------------- on real calls
const APPT = { customer_name: 'Meena', expert: 'Dr. Rao', date: 'Monday', time: '11' };
const report = (c, agent, callId, number, transcript) => processCallEvent(bolna.parseWebhook({
  body: bolnaEvent({ id: callId, conversation_duration: 40, transcript, telephony_data: { call_type: 'outbound', to_number: number } }),
  query: { client_id: c.id, agent, token: bolna.webhookToken(c.id, agent) },
}), { now: JULY });

test('on real calls: the lost requests and the assistant\'s plain promise block the number; a condition, a pause and a name do not', async () => {
  const c = await mk('Closing Clinic');
  const call = async (user, assistant = 'Theek hai.') => {
    const to = num(), placed = await placeCall({ client: c, agentKey: 'appointment', to, vars: APPT, now: JULY });
    assert.equal(placed.ok, true, placed.reason);
    const r = await report(c, 'appointment', placed.callId, to, `assistant: Namaste, appointment ka reminder hai.\nuser: ${user}\nassistant: ${assistant}`);
    return { to, r, blocked: await compliance.isSuppressed(c.id, to), log: await db.get('calls', `bolna:${placed.callId}`) };
  };
  for (const [user, assistant] of [['Mujhe call mat dena.'], ["from today don't call me"], ['Nobody should call me again.'], ['not interested, okay?'], ['काॅल मत करो'], ['theek hai ji', 'Okay sir, we will stop calling you.']]) {
    const x = await call(user, assistant);
    assert.deepEqual([x.r.outcome, x.r.optOut, x.r.suppressed, x.blocked], ['opt_out', true, true, true], `${user} / ${assistant || ''}`);
    const next = await placeCall({ client: c, agentKey: 'appointment', to: x.to, vars: APPT, now: new Date(JULY.getTime() + 86400000) });
    assert.deepEqual([next.ok, next.code], [false, 'SUPPRESSED'], `the next day's call is refused: ${user}`);
  }
  for (const [user, assistant] of [['kal bhar dunga', 'If you pay today, we will not call you again.'], ['theek hai', 'Our delivery partner will not call you again.'], ["Don't call it late, I paid on the due date", 'Theek hai.'], ['haan confirm hai', 'Shall we stop calling you?']]) {
    const x = await call(user, assistant);
    assert.deepEqual([x.r.optOut ?? false, x.r.optOutCheck ?? null, x.blocked], [false, null, false], `nobody is blocked and nobody has to check: ${user} / ${assistant}`);
  }
  for (const [user, check] of [["Don't call me for two days.", 'times'], ['Kya aap call karna band karoge?', 'stop'], ['Band karo ye bakwas, amount batao.', 'stop']]) {
    const x = await call(user);
    assert.deepEqual([x.r.optOut ?? false, x.r.optOutCheck, x.blocked], [false, check, false], `a person hears the call, nothing is blocked: ${user}`);
    assert.deepEqual([x.log.followUp, x.log.followUpKind], ['open', 'check'], user);
  }
});

// ---------------------------------------------------------------- lists and the do-not-call list
test('a comma file stays a comma file when a tab or some semicolons have strayed into it', () => {
  const read = (csv) => { const p = parseCsvDetailed(csv); return [p.header, p.rows[0].values]; };
  const FIVE = ['phone', 'customer_name', 'expert', 'date', 'time'];
  // a tab left at the end of the heading line by a spreadsheet, or after one comma
  let [header, row] = read('phone,customer_name,expert,date,time\t\n9829013406,Meena,Dr. Rao,Monday,11\n');
  assert.deepEqual(header, FIVE); assert.deepEqual([row.phone, row.customer_name, row.expert, row.date, row.time], ['9829013406', 'Meena', 'Dr. Rao', 'Monday', '11']);
  [header, row] = read('phone,\tcustomer_name,expert,date,time\n9829013407,Meena,Dr. Rao,Monday,11\n');
  assert.deepEqual(header, FIVE); assert.equal(row.customer_name, 'Meena');
  // one heading that holds more semicolons than the line has commas
  [header, row] = read('phone,expert,date,time,notes; remarks; extras; misc; more; last\n9829013408,Dr. Rao,Monday,11,x\n');
  assert.deepEqual(header.slice(0, 4), ['phone', 'expert', 'date', 'time']); assert.deepEqual([row.phone, row.expert, row.time], ['9829013408', 'Dr. Rao', '11']);
  // a value with tabs in it under a plain comma heading
  [header, row] = read('phone,customer_name,expert,date,time\n9829013409,Meena\tji,Dr. Rao,Monday,11\n');
  assert.deepEqual(header, FIVE); assert.equal(row.expert, 'Dr. Rao');
  // Pasted lists and semicolon files are read as before, a comma inside one heading included.
  assert.deepEqual(read('Phone\tCustomer Name\tExpert\tDate, Day\tTime\n9829013410\tMeena\tDr. Rao\tMonday\t11\n')[0], ['phone', 'customer_name', 'expert', 'date_day', 'time']);
  assert.deepEqual(read('phone;customer_name;expert;date, day;time\n9829013411;Meena;Dr. Rao;Monday;11\n')[0], ['phone', 'customer_name', 'expert', 'date_day', 'time']);
  assert.deepEqual(read('phone;name, surname;expert;date;time, slot\n9829013412;Meena;Dr. Rao;Monday;11\n')[0], ['phone', 'name_surname', 'expert', 'date', 'time_slot']);
  assert.deepEqual(read('Phone\tCustomer Name\tExpert\n9829013413\tSharma, Meena; ji\tDr. Rao\n')[1], { phone: '9829013413', customer_name: 'Sharma, Meena; ji', expert: 'Dr. Rao' });
  assert.deepEqual(read('phone;name\n9829013414;Meena\n')[0], ['phone', 'name']);
  // two pasted columns, the second with commas in its heading and in its value
  assert.deepEqual(read('Phone\tName, Surname, City\n9829013415\tMeena, Sharma, Jaipur\n'), [['phone', 'name_surname_city'], { phone: '9829013415', name_surname_city: 'Meena, Sharma, Jaipur' }]);
});

test('a do-not-call entry of the earlier version that lapses leaves the withdrawal of consent behind it: a sales call still needs fresh consent', async () => {
  const c = await mk('Lapsed List Realty', 'real_estate'); const n = num(), other = num(); const asked = '2026-01-10T06:00:00.000Z';
  const sales = (to) => placeCall({ client: c, agentKey: 'lead_qualify', to, vars: { interest: '2 BHK' }, consentRef: 'list-A', now: JULY });
  const ledger = (number) => db.list('consent', { where: { clientId: c.id, number } });
  // As the earlier version wrote it: no withdrawal row on the consent ledger. The second one covers every client.
  await db.put('suppression', `${c.id}:${n}`, { clientId: c.id, number: n, reason: 'opt_out_on_call', at: asked });
  await db.put('suppression', `*:${other}`, { clientId: '*', number: other, reason: 'opt_out', at: asked });
  assert.deepEqual([(await sales(n)).code, (await ledger(n)).length], ['SUPPRESSED', 0], 'kept for good, as long as no end is set');
  await withEnv({ OPTOUT_SUPPRESSION_DAYS: '90' }, async () => {
    // The entry has lapsed (January + 90 days is long before July). Nobody removed it by hand.
    const no = await sales(n);
    assert.deepEqual([no.ok, no.blocked, no.code], [false, true, 'NO_CONSENT'], 'a consent reference sent with the call does not undo the request');
    assert.match(no.reason, /withdrew their consent/);
    const rows = await ledger(n);
    assert.deepEqual([rows.length, rows[0].purpose, rows[0].at, rows[0].revokedAt, rows[0].revokedReason], [1, 'withdrawal', asked, asked, 'opt_out_on_call'], 'dated the day the person asked');
    assert.equal(await compliance.isSuppressed(c.id, n, JULY), false, 'the block itself has ended, as the setting says');
    assert.equal((await ledger(n)).length, 1, 'written once');
    assert.equal((await sales(other)).code, 'NO_CONSENT', 'the same for an entry that covers every client');
    // A call that is not a sales call goes out again, and fresh consent brings sales calls back.
    assert.equal((await placeCall({ client: c, agentKey: 'receptionist', to: n, vars: {}, now: JULY })).code !== 'NO_CONSENT', true);
    await compliance.logConsent({ clientId: c.id, number: n, purpose: 'marketing', source: 'web-form', ref: 'asked-again' });
    assert.equal((await sales(n)).ok, true);
  });
});

// ---------------------------------------------------------------- invoices that wait
const WRONG_GSTIN = '08ABCDE1234F1Z5', RIGHT_GSTIN = '08ABCDE1234F1Z0'; // the last character is the check; Z5 fails it
const paying = async (name, since, over = {}) => { const c = await mk(name, 'clinic', { tier: 'reception', stateCode: '08' }); await db.patch('clients', c.id, { createdAt: since, activatedAt: since, ...over }); return getClient(c.id); };
const openNote = (month) => db.get('jobs', `invoice-open:${month}`);
const notices = async () => (await env.get('/api/admin/overview', ADMIN)).json.notices;
const waitingSaid = async () => (await notices()).find((n) => /waiting to be issued/.test(n)) || null;

test('an invoice issued by hand for one client takes that client off the note of a month that is still open', async () => {
  const month = back(1);
  const held = await paying('Held Traders', day(back(3)), { gstin: WRONG_GSTIN }), other = await paying('Other Traders', day(back(3)), { gstin: WRONG_GSTIN });
  const entry = (c) => ({ clientId: c.id, client: c.name, month, error: 'held', waiting: 'client_gstin' });
  const issueFor = (c) => env.post('/api/admin/invoices/finalize', { month, client_id: c.id }, ADMIN);
  // The month-end run wrote the month down with two clients waiting.
  await billing.keepMonthOpen(month, [entry(held), entry(other)]);
  assert.ok((await waitingSaid()).startsWith(`2 invoices are waiting to be issued: 2 for ${label(month)}.`));
  // Still wrong: refused, and the note stays as it is.
  const refused = await issueFor(held);
  assert.deepEqual([refused.status, refused.json.ok, refused.json.waiting], [400, false, 1]);
  assert.deepEqual((await openNote(month)).waiting.map((w) => w.clientId), [held.id, other.id]);
  // Corrected and issued for that one client: the console stops counting it at once, the other still waits.
  assert.equal((await env.patch(`/api/admin/clients/${held.id}`, { gstin: RIGHT_GSTIN }, ADMIN)).status, 200);
  const done = await issueFor(held);
  assert.deepEqual([done.status, done.json.issued, done.json.waiting], [200, 1, 0]);
  assert.match((await billing.getInvoice(held.id, month)).number, /^TCC\//);
  const note = await openNote(month);
  assert.deepEqual([note.waiting.map((w) => w.clientId), note.waitingCount], [[other.id], 1]);
  assert.ok((await waitingSaid()).startsWith(`1 invoice is waiting to be issued: 1 for ${label(month)}.`));
  // The last one: nothing is left for the month, so it comes off the list.
  assert.equal((await env.patch(`/api/admin/clients/${other.id}`, { gstin: null }, ADMIN)).status, 200);
  assert.equal((await issueFor(other)).json.issued, 1);
  assert.equal(await openNote(month), null);
  assert.equal(await waitingSaid(), null);
  // A month that is not on the list is not put on it by an invoice issued by hand, and one already issued changes nothing.
  assert.equal((await issueFor(held)).json.issued, 0);
  assert.equal(await openNote(month), null);
});

test('the console counts every invoice that waits, not only the fifty the note names', async () => {
  const month = back(7);
  const entries = Array.from({ length: 60 }, (_, i) => ({ clientId: `many-${i}`, client: `Many ${i}`, month, error: 'held', waiting: 'seller_gstin' }));
  await billing.keepMonthOpen(month, [...entries, { clientId: 'many-x', client: 'Many X', month, error: 'failed for another reason' }]);
  const note = await openNote(month);
  assert.deepEqual([note.waiting.length, note.waitingCount, note.failed], [50, 60, 1]);
  assert.ok((await waitingSaid()).startsWith(`60 invoices are waiting to be issued: 60 for ${label(month)}.`), await waitingSaid());
  // One fewer waits: the note is rewritten although the fifty names are the same.
  await billing.keepMonthOpen(month, [...entries.slice(0, 59), { clientId: 'many-x', client: 'Many X', month, error: 'failed for another reason' }]);
  assert.equal((await openNote(month)).waitingCount, 59);
  await billing.noteOneClient(month, { clientId: 'many-3', client: 'Many 3', month, number: 'TCC/1' });
  assert.ok((await waitingSaid()).startsWith(`58 invoices are waiting to be issued: 58 for ${label(month)}.`));
  // A note written before the count existed is counted by its names.
  await db.put('jobs', `invoice-open:${month}`, { kind: 'invoice-open', month, since: day(month), waiting: entries.slice(0, 3).map((e) => ({ clientId: e.clientId, client: e.client, why: e.waiting })), failed: 0, at: day(month) });
  assert.ok((await waitingSaid()).startsWith(`3 invoices are waiting to be issued: 3 for ${label(month)}.`));
  await billing.closeMonth(month);
});

test('a month issued early on purpose: the team is told that the month-end run takes it up on the 1st, not that nobody comes back for it', async () => {
  const entry = { clientId: 'early', client: 'Early Traders', month: running, error: 'The GSTIN saved for Early Traders does not pass its built-in check.', waiting: 'client_gstin' };
  const tell = async (dd, vars) => {
    const now = new Date(`${running}-${dd}T06:00:00Z`);
    await db.del('jobs', `invoice-wait-gstin:${compliance.ist(now).day}`);
    const seen = new Set(alerts);
    assert.equal(await withEnv(vars, () => billing.tellWaiting([{ month: running, entries: [entry] }], now)), true);
    return fresh(seen).at(-1).message;
  };
  const said = await tell('05', { AUTO_INVOICE: 'true' });
  assert.ok(said.startsWith(`1 invoice for ${label(running)} is waiting (Early Traders). ${entry.error}`), said);
  assert.ok(said.endsWith(` ${label(running)} is not over yet: the month-end run on the 1st takes it up by itself once this is put right. To issue it before then, issue the month again from the console.`), said);
  assert.doesNotMatch(said, /does not come back/);
  // With the month-end run switched off nothing is promised, and an older month is still said to need a person.
  assert.match(await tell('06', { AUTO_INVOICE: 'false' }), new RegExp(`The month-end run does not come back for ${label(running)} by itself`));
  const now = new Date(`${running}-07T06:00:00Z`);
  await db.del('jobs', `invoice-wait-gstin:${compliance.ist(now).day}`);
  const seen = new Set(alerts);
  await billing.tellWaiting([{ month: back(9), entries: [{ ...entry, month: back(9) }] }], now);
  assert.match(fresh(seen).at(-1).message, new RegExp(`The month-end run does not come back for ${label(back(9))} by itself: issue that month again from the console once this is put right\\.$`));
});

// ---------------------------------------------------------------- an older record that is on trial again
test('a record the earlier version set back to trial gets the date of that trial written down: its paid months stay paid, its trial months stay free after it is made active', async () => {
  const months = async (id) => Object.fromEntries(await Promise.all([back(3), back(2), back(1), running].map(async (m, i) => { const d = await billing.computeInvoice(id, m); return [['paid', 'began', 'trial', 'now'][i], d.trial ? 'trial' : d.lineItems.base]; })));
  // Paying since four months ago, set back to trial two months ago by a version that kept no note of it.
  const c = await paying('Older Trial Traders', day(back(4)));
  await db.patch('clients', c.id, { status: 'trial', updatedAt: day(back(2)) });
  await billing.recordUsage({ clientId: c.id, callId: `close-${c.id}-paid`, seconds: 150 * 60, now: new Date(day(back(3))) }); // used, and billed, while it paid
  const rec = await getClient(c.id);
  assert.equal(rec.trialAgainAt, day(back(2)), 'taken from the last change of the record');
  assert.deepEqual(await months(c.id), { paid: 6000, began: 'trial', trial: 'trial', now: 'trial' });
  const budget = await compliance.minuteBudget(rec, JULY);
  assert.deepEqual([budget.period, budget.used], ['trial', 0], 'the minutes of its paying months do not use up the trial');
  const stamp = (await db.list('audit', { where: { action: 'client.stamp', target: c.id } }))[0];
  assert.deepEqual([stamp.detail.trialAgainAt, stamp.detail.from], [day(back(2)), 'last change of the record']);
  assert.equal((await db.list('audit', { where: { action: 'client.stamp', target: c.id } })).length, 1, 'written once, however often the record is read');
  // Made active again: the months of the trial stay trial months, the month it becomes active is billed in full.
  assert.equal((await env.patch(`/api/admin/clients/${c.id}`, { status: 'active' }, ADMIN)).status, 200);
  const active = await getClient(c.id);
  assert.deepEqual([active.trialAgainAt ?? null, active.trials.length, active.trials[0].from], [null, 1, day(back(2))]);
  assert.deepEqual(await months(c.id), { paid: 6000, began: 'trial', trial: 'trial', now: 6000 });

  // The activity log knows better than the last change: the record was edited again after the trial began.
  const logged = await paying('Logged Trial Traders', day(back(4)));
  await db.put('audit', `aud_close_${logged.id}`, { actor: 'admin', action: 'client.update', target: logged.id, detail: { fields: ['status'], status: 'active -> trial' }, at: day(back(3), '20') });
  await db.patch('clients', logged.id, { status: 'trial', updatedAt: day(back(1)) });
  assert.equal((await getClient(logged.id)).trialAgainAt, day(back(3), '20'));
  assert.equal((await billing.computeInvoice(logged.id, back(2))).trial, true);

  // A record that says nothing (never changed since it became a paying client, nothing in the log) is left as it is.
  const silent = await paying('Silent Trial Traders', day(back(4)));
  await db.patch('clients', silent.id, { status: 'trial' });
  assert.equal((await getClient(silent.id)).trialAgainAt ?? null, null);
  assert.equal((await billing.computeInvoice(silent.id, back(3))).trial, true, 'read as before');
  // An edit of something else is not taken for the start of its trial, and when it is made active the months that
  // were read as trial months do not turn into paid ones.
  assert.equal((await env.patch(`/api/admin/clients/${silent.id}`, { contact: 'Asha' }, ADMIN)).status, 200);
  assert.equal((await getClient(silent.id)).trialAgainAt ?? null, null);
  assert.equal((await env.patch(`/api/admin/clients/${silent.id}`, { status: 'active' }, ADMIN)).status, 200);
  assert.deepEqual([(await billing.computeInvoice(silent.id, back(3))).trial, (await billing.computeInvoice(silent.id, back(1))).trial, (await billing.computeInvoice(silent.id, running)).trial], [true, true, false]);
  // A first trial has nothing to note.
  const first = await mk('First Trial Traders', 'clinic', { status: 'trial' });
  assert.equal((await getClient(first.id)).trialAgainAt ?? null, null);
});

// ---------------------------------------------------------------- a flood of wrong keys
test('a valid key that has never been used gets in from an address that is being flooded with wrong keys, at the cost of one read', async () => {
  const made1 = await createClient({ name: 'Close Flood Late', vertical: 'clinic', tier: 'reception', status: 'active' });
  const gone = await createClient({ name: 'Close Flood Gone', vertical: 'clinic', tier: 'reception', status: 'churned' });
  let lookups = 0, rosterReads = 0;
  const real = db.list;
  db.list = (coll, opts) => { if (coll === 'clients') { if (opts?.where?.apiKeyHash) lookups++; else if (!opts) rosterReads++; } return real(coll, opts); };
  const me = async (key) => (await env.get('/api/v1/me', { 'x-api-key': key })).status;
  const guess = (tag, i) => `tcck_${tag}${String(i).padStart(30, '0')}`;
  const tally = (list) => list.reduce((m, s) => { m[s] = (m[s] || 0) + 1; return m; }, {});
  try {
    await withEnv({ RATE_LIMIT_PER_MIN: '5' }, async () => {
      resetRateLimits();
      const flood = []; for (let i = 0; i < 200; i++) flood.push(await me(guess('f', i)));
      assert.deepEqual(tally(flood), { 401: 5, 429: 195 });
      assert.equal(lookups, 5 + 120, 'the address has used up its look-ups');
      // The client that never called before, from that address, in the same minute.
      lookups = 0; rosterReads = 0;
      assert.equal(await me(made1.apiKey), 200, 'a valid key is not locked out by somebody else\'s flood');
      assert.equal(await me(made1.apiKey), 200);
      // More wrong keys, all at once: still refused, and the store is read for none of them.
      const burst = await Promise.all(Array.from({ length: 300 }, (_, i) => me(guess('b', i))));
      assert.deepEqual(tally(burst), { 429: 300 });
      assert.ok(rosterReads <= 2, `one read serves every request for a few seconds (${rosterReads})`);
      assert.ok(lookups <= 2, `no look-up per wrong key (${lookups})`);
      assert.equal(await me(gone.apiKey), 429, 'the key of a client that has left is not on the roster');
    });
  } finally { db.list = real; resetRateLimits(); }
});

// ---------------------------------------------------------------- assistants
async function mockEngine() {
  const questions = mockQuestions();
  const seen = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
    seen.push({ method: req.method, url: req.url, body: b });
    if (questions(req, res, b)) return;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.method === 'POST' ? { agent_id: `agt-${seen.length}` } : {}));
  }); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { seen, live: { DRY_RUN: 'false', BOLNA_API_KEY: 'test-key', BOLNA_BASE_URL: `http://127.0.0.1:${srv.address().port}` }, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
}

test('a save while dry run is on, for assistants that exist on the voice engine: the answer says nothing was sent, and the change goes out once dry run is off', async () => {
  const mock = await mockEngine();
  try {
    const { id, key } = await withEnv(mock.live, async () => {
      const r = await env.post('/api/admin/clients', { name: 'Close Dry Run Clinic', vertical: 'clinic', tier: 'reception', status: 'active' }, ADMIN);
      assert.equal(r.status, 201, r.text);
      assert.ok((await clients.listAgents(r.json.client.id)).every((a) => /^agt-/.test(a.engineAgentId)), 'made for real');
      return { id: r.json.client.id, key: { 'x-api-key': r.json.apiKey } };
    });
    const flag = async () => (await db.get('clients', id)).assistantsNeedUpdate ?? null;
    mock.seen.length = 0;
    const seen = new Set(alerts);
    // Dry run on (as in this test run): the console's save, the portal's save and "Update assistants".
    const console1 = await env.patch(`/api/admin/clients/${id}`, { profile: { hours: 'Sunday closed' } }, ADMIN);
    assert.deepEqual([console1.status, console1.json.assistants, console1.json.assistantsNeedUpdate, console1.json.client.assistantsNeedUpdate], [200, 'held', true, true]);
    assert.equal(console1.json.note, 'Saved. This is a dry run (DRY_RUN is on), so nothing was sent to the voice engine and the assistants there still use the earlier details. The account is marked: the assistants are updated with the next save once dry run is off, or when you choose "Update assistants" then.');
    const portal = await env.patch('/api/v1/me/profile', { hours: 'Sunday and Monday closed' }, key);
    assert.deepEqual([portal.status, portal.json.assistants, portal.json.assistantsNeedUpdate], [200, 'held', true]);
    assert.equal(portal.json.note, 'Saved. The service is in test mode at the moment, so your assistants were not updated and calls still use the earlier details. They are updated with the next save once test mode is off; our team can see that this change is waiting.');
    const pressed = await env.post(`/api/admin/clients/${id}/provision`, {}, ADMIN);
    assert.ok(pressed.json.results.every((r) => r.action === 'held'), JSON.stringify(pressed.json.results));
    assert.deepEqual([mock.seen.length, await flag()], [0, true], 'nothing reached the engine, and the account is marked');
    assert.equal(fresh(seen).filter((a) => /could not be updated/.test(a.message)).length, 0, 'nobody is alerted: a dry run is on purpose');
    assert.ok((await clients.listAgents(id)).every((a) => a.dryRun === false && /^agt-/.test(a.engineAgentId)), 'a real assistant is not relabelled');
    // Live again: the next save of anything sends what was held back, and the mark goes.
    await withEnv(mock.live, async () => {
      const next = await env.patch(`/api/admin/clients/${id}`, { contact: 'Ravi' }, ADMIN);
      assert.deepEqual([next.json.assistants, next.json.note], ['updated', 'Saved. The assistants have been updated: calls from now on use the new details.']);
      assert.ok(mock.seen.filter((r) => r.url.startsWith('/v2/agent')).length >= 1 && mock.seen.filter((r) => r.url.startsWith('/v2/agent')).every((r) => r.method === 'PUT'), 'the assistants that exist are changed, none is made anew');
      assert.ok(mock.seen.some((r) => r.body.includes('Sunday and Monday closed')), 'the engine now has the hours that were saved in dry run');
      assert.equal(await flag(), null);
      assert.ok((await env.post(`/api/admin/clients/${id}/provision`, {}, ADMIN)).json.results.every((r) => r.action === 'unchanged'));
    });
  } finally { await mock.close(); }
});

test('a client renamed through the API is renamed on calls too, unless its assistants say another name; the answer tells which', async () => {
  const spoken = async (id) => (await env.get('/api/v1/agents/receptionist/preview', { ...ADMIN, 'x-client-id': id })).json.spec.welcome;
  const made1 = (await env.post('/api/admin/clients', { name: 'Close Rename Shop', vertical: 'clinic', tier: 'reception', status: 'active' }, ADMIN)).json.client;
  assert.equal((await getClient(made1.id)).profile.businessName, 'Close Rename Shop');
  // The name alone: the assistants said the client's name, so they say the new one, and the engine is sent it.
  const renamed = await env.patch(`/api/admin/clients/${made1.id}`, { name: 'Close Rename Shop and Sons' }, ADMIN);
  assert.deepEqual([renamed.status, renamed.json.assistants, renamed.json.client.profile.businessName], [200, 'updated', 'Close Rename Shop and Sons']);
  assert.equal(renamed.json.note, 'Saved. The assistants have been updated: calls from now on use the new details.');
  assert.ok((await spoken(made1.id)).includes('Close Rename Shop and Sons'));
  assert.ok((await env.post(`/api/admin/clients/${made1.id}/provision`, {}, ADMIN)).json.results.every((r) => r.action === 'unchanged'), 'the voice engine already has the new name');
  // Its assistants were given a name of their own: a new name for the record leaves that alone, and the answer says so.
  assert.equal((await env.patch(`/api/admin/clients/${made1.id}`, { profile: { businessName: 'Smile Dental' } }, ADMIN)).json.assistants, 'updated');
  const legal = await env.patch(`/api/admin/clients/${made1.id}`, { name: 'Smile Dental Private Limited' }, ADMIN);
  assert.deepEqual([legal.json.assistants, legal.json.client.name, legal.json.client.profile.businessName], ['unchanged', 'Smile Dental Private Limited', 'Smile Dental']);
  assert.equal(legal.json.note, 'Saved. The assistants still introduce the business as "Smile Dental": that is the name in its profile. Send profile.businessName as well if callers should hear the new name.');
  assert.ok((await spoken(made1.id)).includes('Smile Dental') && !(await spoken(made1.id)).includes('Private Limited'));
  // Both sent together, as the console's form does: what was sent is what is said, and there is nothing to add.
  const both = await env.patch(`/api/admin/clients/${made1.id}`, { name: 'Smile Dental Jaipur', profile: { businessName: 'Smile Dental Care' } }, ADMIN);
  assert.deepEqual([both.json.assistants, both.json.client.profile.businessName], ['updated', 'Smile Dental Care']);
  assert.doesNotMatch(both.json.note, /still introduce/);
});

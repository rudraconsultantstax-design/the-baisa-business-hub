// What the audit before 3.0 found on practice calls: things people agreed to and nobody heard of, a reason told to
// whoever picked up, and values from a shop owner's own list that break the first sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCall, afterBooking } from '../src/services/analysis.js';
import { followUpAlert, callerWaiting } from '../src/services/alerts.js';
import { detectOptOut, optOutSignal } from '../src/services/compliance.js';
import { buildAgentSpec, ARCHETYPES, VERTICALS } from '../src/verticals/index.js';
import { asSpoken, hints, diaryInWords } from '../src/verticals/say.js';

const call = (agentKey, words, extracted = {}) => analyzeCall({ agentKey, transcript: `assistant: नमस्ते\nuser: ${words}`, extracted, seconds: 40 });
const client = (vertical, more = {}) => ({ id: 'firm', name: 'Firm A', vertical, ...more });

test('a GST number that is to be cancelled is work for the office, not a refusal of calls', () => {
  for (const said of ['मुझे GST number हटाना है, कल 11 बजे call कर लीजिए', 'GST number हटवाना है, business बंद कर दिया', 'mera GST number hatana hai', 'PAN se mera mobile number hatana hai', 'जीएसटी नंबर कैंसिल करवाना है, नंबर हटा दीजिए portal से', 'please remove my number from the GST portal', 'Aadhaar se purana number hatwana hai', 'bank khate se mobile number hatana hai']) {
    assert.equal(detectOptOut({ transcript: `user: ${said}` }), false, said);
  }
  for (const said of ['mera number hata do', 'मेरा number हटा दो', 'list se mera naam hata do', 'please remove my number', 'GST ka kaam ho gaya, ab mera number hata do aur call mat karna', 'remove my number from your list']) {
    assert.equal(optOutSignal({ transcript: `user: ${said}` }).optOut, true, said);
  }
  // Said in more words than any pattern holds: the engine's own answer "no calls were refused" sends it to a person.
  for (const said of ['मेरे GST में पुराने accountant का number है, वो हटाना है', 'GST portal में मेरा number गलत है, हटवाना है', 'old CA का number GST में लगा है उसे हटवाना है', 'PAN में पापा का number है, हटाना है', 'GST number निकलवाना है']) assert.equal(optOutSignal({ transcript: `user: ${said}`, extracted: { opt_out: 'false' } }).optOut, false, said);
  for (const said of ['GST वालों, मेरा number अपनी list से हटा दो', 'मुझे GST नहीं चाहिए, मेरा number हटा दो', 'मुझे GST नहीं चाहिए, मुझे call मत करना']) { const r = optOutSignal({ transcript: `user: ${said}`, extracted: { opt_out: 'false' } }); assert.ok(r.optOut || r.unsure, said); }
  const a = call('receptionist', 'मुझे GST number हटाना है, कल 11 बजे call कर लीजिए, मेरा नाम राकेश है', { opt_out: 'false', needs_human: 'true', callback_time: 'कल 11 बजे' });
  assert.equal(a.optOut, false); assert.equal(a.escalate, true);
});

test('what was agreed and waits for a person is on the follow-up list, with what it is', () => {
  const recall = call('recall_reminder', 'हाँ, गुरुवार को 11 बजे रख दीजिए', { wants_booking: 'true', preferred_time: 'गुरुवार 11 बजे' });
  assert.equal(recall.escalate, true); assert.equal(recall.followUpKind, 'to_do'); assert.match(recall.escalateReason, /Wants an appointment \(गुरुवार 11 बजे\)/);
  const cancel = call('ndr_resolution', 'अब नहीं चाहिए, cancel कर दो', { wants_cancel: 'true', cancel_reason: 'बहुत देर हो गई' });
  assert.notEqual(cancel.outcome, 'confirmed'); assert.match(cancel.escalateReason, /Wants to cancel the order \(बहुत देर हो गई\)/);
  const address = call('cod_confirm', 'हाँ भेज दीजिए, पर नया पता है, 12 Civil Lines', { order_confirmed: 'true', corrected_address: '12 Civil Lines' });
  assert.equal(address.outcome, 'confirmed'); assert.match(address.escalateReason, /Gave another address \(12 Civil Lines\)/);
  assert.match(call('payment_reminder', 'हाँ link भेज दीजिए, परसों कर दूँगा', { promised_pay_date: 'परसों', to_send: 'payment link' }).escalateReason, /Was promised on WhatsApp: payment link/);
  assert.match(call('cart_recovery', 'हाँ link भेज दो', { wants_link: 'true' }).escalateReason, /the link on WhatsApp/);
  for (const nothing of ['', 'none', 'Nothing', 'N/A', null]) assert.equal(call('gst_reminder', 'हाँ, documents ready हैं', { documents_ready: 'true', to_send: nothing }).escalate, false, String(nothing));
  assert.equal(call('recall_reminder', 'मुझे दोबारा call मत करना', { wants_booking: 'true', to_send: 'details' }).toDo.length, 0); // somebody who wants no more calls gets nothing sent either
});

test('somebody who does not confirm has not confirmed, whatever they say in goodbye', () => {
  const a = call('appointment', 'नहीं आ पाऊँगी, appointment cancel कर दीजिए\nassistant: जी, team को बता देती हूँ\nuser: ठीक है', { confirmed: 'false' });
  assert.equal(a.outcome, 'needs_human'); assert.match(a.escalateReason, /Did not confirm the appointment/);
  assert.match(call('cod_confirm', 'देखते हैं, ठीक है', { order_confirmed: 'false' }).escalateReason, /Did not confirm the order/);
  assert.match(call('site_visit', 'Sunday नहीं, Monday को आऊँगा', { confirmed: 'false', new_preferred_time: 'Monday' }).escalateReason, /^Asked for a new time \(Monday\)$/);
  assert.equal(call('appointment', 'हाँ ठीक है, आ रहा हूँ', { confirmed: 'true' }).escalate, false);
});

test('the team and the business read what is to be done, in one alert', () => {
  const a = call('cod_confirm', 'हाँ भेज दीजिए, पर नया पता है', { order_confirmed: 'true', corrected_address: '12 Civil Lines' });
  assert.equal(followUpAlert({ client: { name: 'Shop A' }, customer: '+919800000001', agentKey: 'cod_confirm', a, message: false }), 'Shop A: something to do after the call with +919800000001. Gave another address (12 Civil Lines). (COD order confirmation)');
  const m = call('receptionist', 'GST registration karana hai, kal gyarah baje call kar lijiye', { intent: 'GST registration', callback_time: 'कल 11 बजे', to_send: 'list of papers' });
  const line = followUpAlert({ client: { name: 'Firm A', alertOn: 'every_message' }, customer: '+919800000001', agentKey: 'receptionist', a: m, message: true });
  assert.match(line, /They want: GST registration\. Call back: कल 11 बजे\. To do: Was promised on WhatsApp: list of papers\./);
  const { values } = callerWaiting({ client: { name: 'Firm A' }, customer: '+919800000001', a: m, name: 'Ravi' });
  assert.equal(values.length, 5); assert.equal(values[1], 'Ravi'); assert.match(values[3], /GST registration\. To do: Was promised on WhatsApp: list of papers/); assert.equal(values[4], 'कल 11 बजे');
});

test('an appointment made on the call leaves only the other work open', () => {
  const a = afterBooking(call('recall_reminder', 'हाँ गुरुवार ठीक है', { wants_booking: 'true', preferred_time: 'गुरुवार', to_send: 'the address' }));
  assert.equal(a.outcome, 'booked'); assert.equal(a.escalateReason, 'Was promised on WhatsApp: the address'); assert.equal(a.followUpKind, 'to_do');
  assert.equal(afterBooking(call('recall_reminder', 'हाँ गुरुवार ठीक है', { wants_booking: 'true', preferred_time: 'गुरुवार' })).escalate, false);
});

test('a private reason is told only to the person it concerns', () => {
  const asksFirst = [['clinic', 'recall_reminder'], ['clinic', 'reactivation'], ['nbfc', 'lead_qualify'], ['nbfc', 'emi_reminder'], ['ca_tax', 'payment_reminder']];
  for (const [vertical, key] of asksFirst) for (const language of ['hinglish', 'english']) {
    const s = buildAgentSpec(client(vertical, { profile: { language } }), key);
    assert.match(s.welcome, language === 'english' ? /Am I speaking with \{customer_name\}\?$/ : /क्या मेरी बात \{customer_name\} जी से हो रही है\?$/, `${vertical}/${key}`);
    assert.doesNotMatch(s.welcome, /\{(?:reason|service|interest|amount)\}/); assert.match(s.systemPrompt, /GOAL: \(1\) FIRST confirm you are speaking to \{customer_name\}: say nothing of what the call is about/);
    assert.match(s.systemPrompt, /WHO IS ON THE LINE: until \{customer_name\} has said that it is them, what this call is about is a secret/);
    assert.ok(s.extract.includes('identity_confirmed')); assert.ok(s.required.includes('customer_name'));
  }
  assert.match(buildAgentSpec(client('nbfc'), 'lead_qualify').systemPrompt, /then say why you are calling \("आपने \{interest\}/);
  assert.match(buildAgentSpec(client('education'), 'lead_qualify').welcome, /\{interest\}/); // a coaching class has nothing to hide
});

test('without the diary nobody says "fixed", and nobody cancels an order on the phone', () => {
  for (const [vertical, key] of [['clinic', 'receptionist'], ['clinic', 'recall_reminder'], ['clinic', 'appointment'], ['real_estate', 'site_visit'], ['education', 'lead_qualify'], ['ca_tax', 'reactivation']]) assert.match(buildAgentSpec(client(vertical), key).systemPrompt, /You cannot see the diary\. Never say that an appointment, a visit, a demo or a call back is booked, fixed or confirmed/, key);
  for (const key of ['cod_confirm', 'ndr_resolution']) assert.match(buildAgentSpec(client('ecommerce'), key).systemPrompt, /never that it is cancelled or changed/);
  const diary = { on: true, kind: 'own', week: {}, meet: 'phone' };
  const s = buildAgentSpec(client('ca_tax', { diary }), 'receptionist').systemPrompt;
  assert.doesNotMatch(s, /You cannot see the diary/); assert.match(s, /THE NEXT STEP to offer: a consultation, booked now with the diary\./); assert.doesNotMatch(s, /call कल सुबह रखें/);
});

test('each trade answers "is there a guarantee?" and "what does it cost?" as that trade does', () => {
  const priced = (vertical) => buildAgentSpec(client(vertical, { profile: { prices: [{ item: 'One', price: '1499' }] } }), 'receptionist').systemPrompt;
  assert.match(priced('ecommerce'), /"Do you guarantee it\?": say what the business facts say about colour/); assert.doesNotMatch(priced('ecommerce'), /in writing before the work starts/);
  assert.match(priced('clinic'), /the doctor explains what can be expected/); assert.match(priced('ca_tax'), /honestly say that nobody can/); assert.match(priced('ca_tax'), /in writing before the work starts/);
  for (const v of Object.values(VERTICALS)) assert.doesNotMatch(`${v.choice.hi} ${v.choice.en}`, /Sunday|Saturday/);
});

test('an emergency at a clinic goes to 112, never to a ringing line', () => {
  const s = buildAgentSpec(client('clinic', { engine: 'bolna', profile: { transferPhone: '+919800000001' } }), 'receptionist').systemPrompt;
  assert.match(s, /call 112 immediately/); assert.doesNotMatch(s, /or there is an emergency/); assert.doesNotMatch(s, /take their number/);
});

test('times, dates and amounts from a list are spoken as people say them', () => {
  const t = (time, lang = 'hi') => asSpoken({ time }, lang).time;
  assert.deepEqual(['4 pm', '16:00', '4:30 PM', '11:00', '10.15 am', '1:30 pm', '12:45 pm', '9 baje', '4', '4:30', '20:00'].map((x) => t(x)), ['शाम 4', 'शाम 4', 'शाम साढ़े 4', 'सुबह 11', 'सुबह सवा 10', 'दोपहर डेढ़', 'दोपहर पौने 1', '9', '4', 'साढ़े 4', 'रात 8']);
  assert.deepEqual(['16:30', '11 am', '4', '9:00'].map((x) => t(x, 'english')), ['4:30 pm', '11 am', '4', '9 am']);
  assert.deepEqual(['शाम 4 बजे', 'शाम 4', '4 baje shaam', 'subah 10:30 baje', '4 PM IST', '16:00 hrs', '4-5 बजे'].map((x) => t(x)), ['शाम 4', 'शाम 4', 'शाम 4', 'सुबह साढ़े 10', 'शाम 4', 'शाम 4', '4-5']); assert.equal(t('शाम 4 बजे', 'english'), '4 pm');
  assert.equal(t('शाम 4'), 'शाम 4'); assert.equal(t('after lunch'), 'after lunch'); assert.equal(t('25:00'), '25:00'); assert.equal(t(''), '');
  assert.deepEqual(asSpoken({ amount: 'Rs 1,499/-', date: '2026-12-28', due_date: '05/01/2027', order_id: '16:00' }, 'hi'), { amount: '1,499', date: '28 December', due_date: '5 January', order_id: '16:00' });
  assert.deepEqual(['₹2,000', '1499 रुपये', 'INR 500', '1,499', 'free'].map((amount) => asSpoken({ amount }, 'hi').amount), ['2,000', '1499', '500', '1,499', 'free']);
});

test('names, dates and returns are said as people say them, however the list has them', () => {
  const said = (k, v, lang = 'hi') => asSpoken({ [k]: v }, lang)[k];
  assert.deepEqual(['PRASAD JI', 'ankit ji', 'Mohan जी', 'Mr. Karan Sharma sir', 'A K SHARMA', 'ABC Traders', 'राकेश जी', 'Ji', 'Rajiv', 'Sanjit'].map((x) => said('customer_name', x)), ['Prasad', 'Ankit', 'Mohan', 'Karan Sharma', 'A K Sharma', 'ABC Traders', 'राकेश', 'Ji', 'Rajiv', 'Sanjit']);
  assert.equal(said('customer_name', 'Mr Sharma', 'english'), 'Mr Sharma');
  assert.deepEqual(['31 dec', '25 DEC 2026', '31-Dec-2026', '1st January', 'Dec 31, 2026', 'December 31', '20 tareekh', 'next march', '45 dec'].map((x) => said('due_date', x)), ['31 December', '25 December', '31 December', '1 January', '31 December', '31 December', '20 tareekh', 'next march', '45 dec']);
  assert.deepEqual(['gstr9', 'GSTR 3b', 'gstr-1', 'itr', 'Annual return'].map((x) => said('return_type', x)), ['GSTR-9', 'GSTR-3B', 'GSTR-1', 'ITR', 'Annual return']);
});

test('whether a due date is over, and how a round amount is said, is worked out and not left to the AI', () => {
  const now = new Date('2026-12-25T19:00:00Z'); // the 26th in India already
  const due = (due_date, lang = 'hi') => hints({ due_date }, lang, now).due_hint, amount = (a, lang = 'hi') => hints({ amount: a }, lang, now).amount_hint;
  assert.deepEqual(['28 DEC 2026', '2026-12-25', '26 dec', '5 Jan', '20 nov', '31/12/2025'].map((x) => due(x)), [' (still to come: "due है")', ' (over: "due था")', ' (today: "due है")', ' (still to come: "due है")', ' (over: "due था")', ' (over: "due था")']);
  assert.equal(due('28 dec', 'english'), ' (still to come: "is due")'); assert.equal(due('month end'), ''); assert.equal(due(''), '');
  assert.deepEqual(['100000', 'Rs 1,50,000/-', '50,000', '1,499', '12,500', 'free', ''].map((x) => amount(x)), [' (say "1 लाख")', ' (say "1 लाख 50 हज़ार")', ' (say "50 हज़ार")', '', '', '', '']);
  assert.equal(amount('2,00,000', 'english'), ' (say "2 lakh")'); assert.deepEqual(hints({ customer_name: 'A' }, 'hi', now), {});
  // Every {blank} of every script is one that a call fills.
  for (const [vertical, v] of Object.entries(VERTICALS)) for (const language of ['hinglish', 'english']) for (const key of v.agents) {
    const spec = buildAgentSpec(client(vertical, { profile: { language } }), key), filled = Object.fromEntries(spec.vars.map((k) => [k, 'x']));
    for (const [, blank] of `${spec.systemPrompt} ${spec.welcome}`.matchAll(/\{([a-z_]+)\}/g)) assert.ok(blank in { ...filled, ...hints(filled, 'hi', now) }, `${vertical} ${key} {${blank}}`);
  }
});

test('a phone that answers for its owner is not taken for the person', () => {
  for (const [vertical, v] of Object.entries(VERTICALS)) for (const key of v.agents || []) {
    const spec = buildAgentSpec(client(vertical), key);
    assert.equal(/A MACHINE \(/.test(spec.systemPrompt), spec.category !== 'inbound', `${vertical} ${key}`);
  }
  assert.doesNotMatch(buildAgentSpec(client('ca_tax'), 'payment_reminder').systemPrompt, /due since/);
});

test('on every kind of call the assistant is asked what it promised to send', () => {
  for (const [key, a] of Object.entries(ARCHETYPES)) assert.ok(a.capture.includes('to_send'), key);
});

// On a test call "somebody else does it for 500" was answered with "would you like us not to call you again?".
test('haggling is not a wish for no more calls, and every reply that sells knows how to end', () => {
  for (const language of ['hinglish', 'english']) {
    const p = buildAgentSpec({ id: 'x', name: 'Acme', vertical: 'ca_tax', tier: 'scale', engine: 'bolna', profile: { businessName: 'Acme', language } }, 'receptionist').systemPrompt, out = buildAgentSpec({ id: 'x', name: 'Acme', vertical: 'ca_tax', tier: 'scale', engine: 'bolna', profile: { businessName: 'Acme', language } }, 'lead_qualify').systemPrompt;
    assert.doesNotMatch(p, /Would you like us not to call you again|Only when they themselves/, 'who rang us is not asked that'); assert.match(p, /OPT-OUT: if the person does not want to be called/);
    assert.match(out, /Only when they themselves have said something about being called/); assert.match(out, /somebody cheaper, "I will think about it" or "not now" has nothing to do with it/);
    assert.match(p, /"somebody else does it for 500": they are still a customer who compares/); assert.match(p, /WRONG: "the team tells you what is included" when the facts name something/);
    // On two practice calls a complaint got "the team is working on it", or the same question three times and no sorry.
    assert.match(p, /WHEN THEY COMPLAIN ABOUT US[^\n]*sell nothing\.\n- First reply: sorry, name what they told you/); assert.match(p, /WRONG: "the team is working on it", "I will find out right now", "the team calls you soon"/); assert.doesNotMatch(out, /WHEN THEY COMPLAIN ABOUT US/);
    assert.match(p, language === 'english' ? /Is that sure\?" about something not booked in a diary gets "The team will call to confirm it/ : /पक्का है ना\?" about something not booked in a diary gets "पक्का team call करके करेगी/);
    assert.match(p, /HOW YOUR REPLY ENDS\. Look at the caller's last words[^\n]*:\n- Their first wish: end with your question about their case\. A second one only when they answered the first/); assert.doesNotMatch(p, /then ask yours/);
  }
});

// From the first call that booked a real appointment: the talk was booked, and the caller still stood on the call-back list.
test('a talk that was booked is settled; a manager, a complaint, a refund or something that cannot wait is not', () => {
  const call = (user, extracted = {}) => analyzeCall({ transcript: `assistant: नमस्ते\nuser: ${user}`, extracted: { needs_human: 'true', ...extracted }, agentKey: 'receptionist' });
  for (const said of ['मुझे gst number चाहिए कल किसी expert से बात करनी है', 'I want to talk to a consultant about GST',
    'मुझे gst number चाहिए कल बात करनी', 'CA से बात करनी है, कल सुबह', 'I would like to discuss my tax return']) { // the engine counted the booked talk itself as "a person has to call"
    const a = call(said); assert.equal(a.callbackReason, 'Asked for a person', 'without an appointment somebody rings back');
    const b = afterBooking(a); assert.deepEqual([b.outcome, b.escalate, b.needsHuman, b.followUpKind], ['booked', false, false, null], said);
  }
  for (const said of ['मुझे manager से बात करनी है, expert से नहीं', 'expert ने गलत bill बनाया, complaint करनी है', 'किसी आदमी से बात करनी है',
    'doctor से अभी बात करनी है', 'दाँत में बहुत दर्द है, doctor से बात करनी है', 'आपकी service बेकार है, बात करनी है', 'हाँ ठीक है']) assert.equal(afterBooking(call(said)).followUpKind, 'callback', said);
  assert.equal(afterBooking(call('expert से बात करनी है', { dispute: 'true' })).followUpKind, 'callback');
});

// The voice read "26 दिसंबर 11:00 बजे" as "two thousand eleven, zero zero" on the first real booking.
test('the diary says its times in words, and keeps the clock beside them for the booking', async () => {
  const answer = { ok: true, date: '2026-12-26', free: ['10:00 am', '10:45 am', '1:30 pm', '4:15 pm', '5:20 pm'], asked_for: '11:00 am', next: [{ date: '2026-12-28', free: ['12:00 pm'] }], note: 'Say it once: Saturday 26 December, 11:00 am, Mukesh.' };
  const hi = diaryInWords(answer, 'hinglish');
  assert.deepEqual(hi.free, ['10:00 am = सुबह 10 बजे', '10:45 am = सुबह पौने 11 बजे', '1:30 pm = दोपहर डेढ़ बजे', '4:15 pm = शाम सवा 4 बजे', '5:20 pm = शाम 5 बजकर 20 मिनट']);
  assert.equal(hi.asked_for, '11:00 am = सुबह 11 बजे'); assert.deepEqual(hi.next[0], { date: '2026-12-28', free: ['12:00 pm = दोपहर 12 बजे'] }); assert.equal(hi.note, 'Say it once: Saturday 26 December, सुबह 11 बजे, Mukesh.');
  assert.deepEqual(diaryInWords(answer, 'english').free.slice(0, 2), ['10:00 am = 10 am', '10:45 am = 10:45 am']);
  const { readTime } = await import('../src/util/clock.js'); // what the assistant sends back, as the clock or as the whole line, is the same time
  for (const [t, m] of [['10:45 am = सुबह पौने 11 बजे', 645], ['1:30 pm = दोपहर डेढ़ बजे', 810], ['5:20 pm = शाम 5 बजकर 20 मिनट', 1040]]) assert.equal(readTime(t, [[600, 1140]]), m, t);
  assert.deepEqual(diaryInWords({ booked: true, time: '11:00 am', name: 'Mukesh' }, undefined), { booked: true, time: '11:00 am = सुबह 11 बजे', name: 'Mukesh' });
});

// ---- 3.0: what a study of real test calls and of how small firms win and keep customers brought to light ---------------
const noted = (agentKey, user, extracted) => analyzeCall({ transcript: `assistant: नमस्ते\nuser: ${user}`, extracted, agentKey });
test('the time somebody names for a call back is understood as people say it', async () => {
  const { callbackMoment } = await import('../src/util/clock.js'), now = new Date('2026-12-25T06:00:00Z'); // a Friday, 11:30 in India
  const at = (s) => { const d = callbackMoment(s, now); return d && new Date(d.getTime() + 19800000).toISOString().slice(5, 16); };
  for (const [said, when] of Object.entries({ 'this evening': '12-25T18:00', 'शाम को': '12-25T18:00', 'शाम छह बजे के बाद': '12-25T18:00', 'tomorrow 11 am': '12-26T11:00', 'kal subah 11 baje': '12-26T11:00', 'कल सुबह दस बजे': '12-26T10:00', '10 am': '12-26T10:00',
    'Saturday, December 26, 2026 around 11:45 AM': '12-26T11:45', 'tomorrow around 4:30 pm': '12-26T16:30', 'Monday morning': '12-28T11:00', 'रविवार शाम': '12-27T18:00', 'in 10 minutes': '12-25T11:40', 'do ghante baad': '12-25T13:30', 'आधे घंटे में': '12-25T12:00', 'after 2 days': '12-27T11:00' })) assert.equal(at(said), when, said);
  for (const said of ['', null, 'any time', 'after lunch', 'before 5', 'next month', 'no', 'whenever you like']) assert.equal(at(said), null, String(said));
});

test('what was noted on a call and needs somebody reaches the team, with the words that help', () => {
  const jobs = (key, user, f) => noted(key, user, f).toDo;
  assert.deepEqual(jobs('payment_reminder', 'वो तो मैंने सोमवार को दे दिया', { already_paid: 'true', note: 'Paid on Monday by UPI' }), ['Says it is paid already (Paid on Monday by UPI): check, and take it off the reminders']);
  assert.deepEqual(jobs('gst_reminder', 'अभी नहीं हुए, सोमवार तक', { documents_ready: 'false', ready_by: 'Monday' }), ['Documents promised by Monday']);
  assert.deepEqual(jobs('feedback', 'तीन, बिल समझ नहीं आया', { rating: '3', comment: 'Did not understand the bill' }), ['Not fully happy, 3 of 5 (Did not understand the bill)']);
  assert.deepEqual(jobs('cart_recovery', 'payment fail हो गया था दो बार', { blocker: 'payment failed twice' }), ['Stopped at the order (payment failed twice)']);
  assert.deepEqual(jobs('ndr_resolution', 'कोई आया ही नहीं था', { redelivery_day: 'Friday', note: 'Nobody came to the door' }), ['About the failed delivery: Nobody came to the door', 'Wants the delivery on another day (Friday)']);
  assert.deepEqual(jobs('site_visit', 'नहीं आ पाऊँगा, budget कम हो गया', { confirmed: 'false', wants_cancel: 'true', cancel_reason: 'budget has become smaller' }), ['Wants to cancel the visit (budget has become smaller)']);
  // An old enquiry that is still open is the lead the call was paid for.
  const open = noted('reactivation', 'नहीं अभी बाकी है', { still_interested: 'true' }); assert.deepEqual([open.toDo, open.temperature, open.followUpKind], [['Still interested, no time agreed: please ring them'], 'warm', 'to_do']);
  assert.deepEqual(noted('reactivation', 'हाँ बाकी है, कल call करना', { still_interested: 'true', callback_time: 'tomorrow' }).toDo, []); assert.deepEqual(noted('reactivation', 'नहीं चाहिए, call मत करना', { still_interested: 'true', opt_out: 'true' }).toDo, []);
});

test('whoever rings back reads who it is, what they want and what holds them back; a patient\'s words stay in the console', () => {
  const f = { name: 'Mukesh', intent: 'GST registration', details: 'small cloth shop in Jaipur', needed_by: 'this month', objection: 'somebody else does it for 500', callback_time: 'tomorrow morning', to_send: 'list of papers' };
  const line = (client, a, agentKey = 'receptionist') => followUpAlert({ client, customer: '+919800000001', agentKey, a, name: 'Mukesh', message: false });
  assert.equal(line({ name: 'Firm A', vertical: 'ca_tax' }, noted('receptionist', 'GST number चाहिए, कल सुबह call कर लीजिए', f)),
    'Firm A: callback needed for +919800000001 (Mukesh) — asked for a call back (tomorrow morning) (Incoming call) They want: GST registration. Details: small cloth shop in Jaipur. Needed by: this month. What holds them back: somebody else does it for 500. To do: Was promised on WhatsApp: list of papers.');
  const unhappy = noted('feedback', 'दो, चालीस मिनट बैठाया', { rating: '2', comment: 'Waited 40 minutes and the staff was rude' });
  assert.match(line({ name: 'Shop', vertical: 'ecommerce' }, unhappy, 'feedback'), /low rating \(2 of 5\).*They said: "Waited 40 minutes and the staff was rude"\./);
  const clinic = line({ name: 'Clinic', vertical: 'clinic' }, unhappy, 'feedback'); assert.match(clinic, /low rating \(2 of 5\)/); assert.doesNotMatch(clinic, /Waited/);
  assert.match(line({ name: 'Shop', vertical: 'ecommerce' }, noted('payment_reminder', 'यह amount गलत है', { dispute: 'true' }), 'payment_reminder'), /— says the bill is wrong/);
});

test('service calls know what to do when it goes wrong and sell nothing; "it is free" is said only where it was ticked', () => {
  const p = (vertical, key, profile = {}) => buildAgentSpec({ id: 'x', name: 'Acme', vertical, tier: 'scale', engine: 'bolna', profile: { businessName: 'Acme', ...profile } }, key).systemPrompt;
  for (const [v, x] of Object.entries(VERTICALS)) for (const key of x.agents) {
    const script = p(v, key), serves = ARCHETYPES[key].category === 'service';
    assert.equal(/IF THE CALL GOES ANOTHER WAY/.test(script), serves, `${v}/${key}`); assert.equal(/HOW YOUR REPLY ENDS/.test(script), !serves); assert.doesNotMatch(script, /It is free|say that it is free|undefined|\[object/);
    if (serves) assert.doesNotMatch(script.slice(script.lastIndexOf('WHICH LANGUAGE')), /send the fee/);
  }
  assert.match(p('education', 'receptionist', { firstFree: true }), /say that it is free: "demo class free है"/); assert.match(p('ca_tax', 'receptionist', { firstFree: true, language: 'english' }), /say that it is free: "the first call is free"/);
  assert.doesNotMatch(p('ecommerce', 'receptionist', { firstFree: true }), /say that it is free/);
  // What a patient or a borrower says about their case is not asked for: it stays in the call.
  for (const v of ['clinic', 'nbfc']) assert.ok(!buildAgentSpec({ id: 'x', name: 'A', vertical: v, tier: 'scale', profile: {} }, 'receptionist').extract.some((k) => ['details', 'objection'].includes(k)));
  for (const key of Object.keys(ARCHETYPES)) if (ARCHETYPES[key].category === 'service') assert.ok(buildAgentSpec({ id: 'x', name: 'A', vertical: 'ca_tax', tier: 'scale', profile: {} }, key).extract.includes('callback_time'), key);
});

test('a caller who paid is not taken off reminders by the front desk, and what a patient said stays out of every message', () => {
  // "I have paid already" on an incoming call is about the finished work, not about a reminder.
  assert.doesNotMatch(noted('receptionist', 'मैंने payment कर दिया, काम कब होगा', { already_paid: 'true' }).toDo.join(), /take it off the reminders/);
  assert.deepEqual(noted('reactivation', 'सोच कर बताऊँगा', { still_interested: 'true', objection: 'wants to think about it' }).toDo, []);
  const off = noted('appointment', 'नहीं आ पाऊँगी, अस्पताल में भर्ती हूँ', { confirmed: 'false', wants_cancel: 'true', cancel_reason: 'admitted to a hospital' });
  assert.deepEqual(off.toDo, ['Wants to cancel the appointment (admitted to a hospital)']); // the console keeps it
  const told = (client) => followUpAlert({ client, customer: '+919800000001', agentKey: 'appointment', a: off, name: 'Sunita', message: false });
  assert.match(told({ name: 'Shop', vertical: 'ecommerce' }), /admitted to a hospital/); assert.match(told({ name: 'Clinic', vertical: 'clinic' }), /Wants to cancel the appointment/); assert.doesNotMatch(told({ name: 'Clinic', vertical: 'clinic' }), /hospital/);
});

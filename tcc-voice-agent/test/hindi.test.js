// Calls written in Hindi script. The transcriber writes Hindi in Devanagari with English words in either script, and
// every rule has to understand that as well as typed Hinglish. The last part is about consent that is only an enquiry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, db, bolnaEvent } from './helpers.js';
import { FIRST, SECOND, THIRD } from './hindi-lines.js';
import { romanise } from '../src/util/roman.js';
import { analyzeCall, userText } from '../src/services/analysis.js';
import * as compliance from '../src/services/compliance.js';
import { getClient, createClient } from '../src/services/clients.js';
import { placeCall, callDocId } from '../src/services/calls.js';
import * as bolna from '../src/engines/bolna.js';

const env = await boot();
test.after(() => env.close());
const call = (line, over = {}) => analyzeCall({ transcript: `assistant: नमस्ते\nuser: ${line}`, seconds: 60, ...over });
const kind = (s) => (s.optOut ? 'block' : s.unsure === 'times' ? 'times' : s.unsure ? 'person' : 'nothing');
const heard = (line) => kind(compliance.optOutSignal({ transcript: `assistant: नमस्ते\nuser: ${line}` }));
const said = (line) => kind(compliance.optOutSignal({ transcript: `user: हाँ बोलिए\nassistant: ${line}` }));

// ---------------------------------------------------------------- the spelling
test('Hindi script is spelled the way the rules spell it, and English words come back to English', () => {
  for (const [hindi, want] of [
    ['मुझे दोबारा call मत करना।', 'mujhe dobara call mat karna.'], ['मुझे दोबारा कॉल मत करना', 'mujhe dobara call mat karna'],
    ['GST का नोटिस आया है', 'GST ka notice aaya hai'], ['अर्जेंट पेमेंट कन्फर्म रिफंड कैंसिल मैनेजर बिज़ी मीटिंग नंबर', 'urgent payment confirm refund cancel manager busy meeting number'],
    ['किसी आदमी से बात करनी है', 'kisi aadmi se baat karni hai'], ['शिकायत है', 'shikayat hai'], ['धन्यवाद', 'dhanyavad'], ['नहीं चाहिए', 'nahi chahiye'],
    // not in the list: spelled out letter by letter, without the vowel Hindi does not say
    ['समझना बदलना दर्द भेजिए लगाया', 'samajhna badalna dard bhejiye lagaya'], ['आप बताओ', 'aap batao'], ['ज्ञान', 'gyaan'],
  ]) assert.equal(romanise(hindi), want);
});
test('one word written in many ways is one word: nukta, chandrabindu, anusvara, half letters, old endings, joiners', () => {
  for (const same of [['चाहिए', 'चाहिये'], ['हूँ', 'हूं'], ['फोन', 'फ़ोन', 'फ\u093Cोन', '\u095Eोन'], ['नंबर', 'नम्बर'], ['बंद', 'बन्द'], ['कीजिए', 'कीजिये'], ['गई', 'गयी'], ['नहीं', 'नही', 'नहि'], ['कॉल', 'काॅल', 'कॉ\u200Dल'], ['बढ़िया', 'बढिया'], ['पाँच', 'पांच'], ['ज़रूरत', 'जरूरत', 'जरुरत']]) {
    assert.equal(new Set(same.map(romanise)).size, 1, same.join(' ') + ' => ' + same.map(romanise).join(' '));
  }
});
test('numbers the rules read as digits: Hindi digits, times and dates in words - and "do" (give) is left alone', () => {
  assert.equal(romanise('६ बजे'), '6 baje'); assert.equal(romanise('सात बजे, बीस तारीख, दस मिनट'), '7 baje, 20 tareekh, 10 minute');
  assert.equal(romanise('ढाई बजे'), '2:30 baje'); assert.equal(romanise('एक मिनट रुको, बता दो'), 'ek minute ruko, bata do');
  assert.equal(romanise('GSTका 6बजे'), 'GST ka 6 baje');
});
test('Latin text comes back exactly as it was, whatever is in it', () => {
  for (const t of ['', 'Mujhe dobara call mat karna! OK? 9829012345', 'naïve – “quotes” | tabs\t\n', 'தமிழ் ગુજરાતી', '9 baje.']) assert.equal(romanise(t), t);
  assert.equal(romanise(null), ''); assert.equal(romanise(undefined), ''); assert.equal(romanise(5), '5');
});
test('a very long transcript is read in a moment, whatever it is full of', () => {
  const full = (s) => s.repeat(Math.ceil(200_000 / s.length)).slice(0, 200_000);
  for (const s of ['मुझे दोबारा call मत करना ', 'क', 'क्', 'ना ', 'कॉल नहीं कॉल मत ', 'कल शाम ', 'दो दिन तक ', 'ये ', '९८२९०', '\u093C', 'पेमेंट ', 'is is mere phone ', 'कॉल दुकान पर ', 'पाँच में से ', 'यह number ', 'user: call मत करो\n']) {
    const t = full(s);
    let from = performance.now(); romanise(t); let took = performance.now() - from;
    assert.ok(took < 1500, `romanise "${s.trim()}": ${Math.round(took)} ms`);
    from = performance.now(); analyzeCall({ transcript: `user: ${t}`, agentKey: 'feedback' }); took = performance.now() - from;
    assert.ok(took < 5000, `the whole reading of "${s.trim()}": ${Math.round(took)} ms`);
  }
});

// ---------------------------------------------------------------- what a call came to
test('the outcome of a call in Hindi script, in either way of writing the English words', () => {
  for (const [line, outcome] of [
    ['नहीं चाहिए', 'not_interested'], ['मुझे ज़रूरत नहीं है', 'not_interested'], ['गलत नंबर है', 'wrong_number'], ['ये नंबर गलत है', 'wrong_number'], ['wrong number है ये', 'wrong_number'], ['यह रमेश का number नहीं है', 'wrong_number'],
    ['बाद में call कीजिए', 'callback'], ['बाद में कॉल कीजिए', 'callback'], ['शाम पाँच बजे फ़ोन करना', 'callback'], ['मीटिंग में हूँ', 'callback'], ['गाड़ी चला रहा हूँ', 'callback'],
    ['payment हो गया है', 'already_paid'], ['पेमेंट हो गया है।', 'already_paid'], ['मैंने कल ही पैसे भेज दिए', 'already_paid'], ['EMI भर दी है', 'already_paid'],
    ['किसी आदमी से बात करनी है', 'needs_human'], ['मैनेजर से बात कराइए', 'needs_human'], ['शिकायत है', 'needs_human'], ['CA साहब से बात करनी है', 'needs_human'], ['रिफंड चाहिए मुझे', 'needs_human'], ['मेरा refund अभी तक नहीं आया', 'needs_human'],
    ['order कन्फर्म कर दीजिए', 'confirmed'], ['हाँ ठीक है', 'confirmed'], ['मैं आ जाऊंगा', 'confirmed'],
    ['GST का नोटिस आया है', 'hot_lead'], ['अर्जेंट है, जल्दी भेज दो', 'hot_lead'], ['मुझे दोबारा call मत करना', 'opt_out'], ['मुझे दोबारा कॉल मत करना', 'opt_out'],
    ['धन्यवाद', 'completed'],
  ]) assert.equal(call(line).outcome, outcome, line);
});
test('a line in Hindi script and the same line typed in Hinglish come to the same result', () => {
  for (const list of [FIRST, SECOND]) for (const line of [...list.everyday, ...list.limits]) {
    const a = call(line), b = call(romanise(line));
    for (const k of ['outcome', 'score', 'sentiment', 'needsHuman', 'callbackReason']) if (!a.optOut && !b.optOut) assert.equal(a[k], b[k], `${k}: ${line}`);
  }
});
test('paid means paid: not a promise, a question, a condition, a failure or money that comes back', () => {
  for (const line of ['पेमेंट कर दूंगा', 'payment हो गया क्या', 'payment नहीं हुआ', 'payment fail हो गया', 'अगर payment हो गया तो बता दूंगा', 'payment कर दिया जाएगा', 'refund का payment हो गया', 'पैसे नहीं भेजे']) assert.notEqual(call(line).outcome, 'already_paid', line);
  assert.equal(call('maine payment kar diya hai').outcome, 'already_paid'); assert.equal(call('I have already paid').outcome, 'already_paid');
  assert.equal(call('payment kar diya hai, manager se baat karao').outcome, 'needs_human', 'someone who paid and wants a person still gets one');
});
test('"who is speaking?" is how calls begin, not a wrong number', () => {
  for (const line of ['कौन बोल रहा है', 'आप कौन बोल रहे हैं?', 'kaun bol raha hai']) assert.notEqual(call(line).outcome, 'wrong_number', line);
  assert.notEqual(call('invoice number गलत है').outcome, 'wrong_number'); assert.notEqual(call('इसके लिए उनका number नहीं है').outcome, 'wrong_number');
  assert.equal(call('कौन बोल रहा है? ये गलत नंबर है').outcome, 'wrong_number');
});
test('everyday words that hold a "no" or a "don\'t" do not turn an offer down', () => {
  for (const line of ['और कुछ नहीं चाहिए, बस', 'आप तकलीफ मत करो', 'चिंता मत करो', 'गेट पर रख देना, call करने की जरूरत नहीं']) assert.notEqual(call(line).outcome, 'not_interested', line);
});
test('mood and rating are heard in Hindi: words, Hindi digits and "out of five"', () => {
  assert.equal(call('बहुत अच्छा, धन्यवाद').sentiment, 'positive'); assert.equal(call('बहुत घटिया service है').sentiment, 'negative'); assert.equal(call('परेशान हो गया हूँ').sentiment, 'negative');
  const stars = (l) => call(l, { agentKey: 'feedback' }).rating;
  for (const [l, n] of [['पाँच में से चार', 4], ['चार star', 4], ['मैं पाँच दूँगा', 5], ['दो star', 2], ['४ दूंगा', 4], ['four stars', 4], ['5 mein se 3', 3]]) assert.equal(stars(l), n, l);
  for (const l of ['तीन दिन लगे', 'मुझे बता दो', 'एक बात बोलनी थी', 'पाँच हज़ार लगे', 'चार लोग थे']) assert.equal(stars(l), null, l);
  assert.match(call('एक star', { agentKey: 'feedback' }).escalateReason, /Low rating \(1 of 5\)/);
});
test('answers of the engine in Hindi count too: "हाँ" is a yes, "नहीं" is not a new time', () => {
  assert.equal(call('ठीक', { extracted: { already_paid: 'हाँ' } }).outcome, 'already_paid');
  for (const none of ['नहीं', 'कोई नहीं', 'नहीं बताया', 'कुछ नहीं कहा']) assert.equal(call('ठीक', { extracted: { new_preferred_time: none } }).callbackReason, null, none);
  assert.equal(call('ठीक', { extracted: { new_preferred_time: 'कल शाम ५ बजे' } }).callbackReason, 'Asked for a new time (कल शाम ५ बजे)');
  const optOut = (v) => kind(compliance.optOutSignal({ transcript: 'user: ठीक है', extracted: { opt_out: v } }));
  for (const v of ['हाँ', 'हां', 'जी हाँ', 'हाँ, call मत करना']) assert.equal(optOut(v), 'block', v);
  for (const v of ['नहीं', 'नही', 'जी नहीं', 'ji nahi']) assert.equal(optOut(v), 'nothing', v); // else every such call goes before a person, or is blocked for good
  assert.equal(optOut('पता नहीं'), 'person');
});
test('English sentences written in Hindi script are read as the English they are', () => {
  for (const [line, outcome] of [['कॉल मी टुमारो', 'callback'], ['मुझे कॉल बैक कीजिए', 'callback'], ['रिमूव माय नंबर', 'opt_out'], ['इनकम टैक्स का समन आया है', 'hot_lead'], ['राइट नाउ चाहिए', 'hot_lead'], ['अर्जंट है', 'hot_lead'], ['नोटीस आया है', 'hot_lead']]) assert.equal(call(line).outcome, outcome, line);
  assert.equal(compliance.detectDataRequest('user: डिलीट माय डेटा'), 'erase');
  assert.equal(heard('number पे कॉल आया था'), 'nothing');
});
test('"payment done" and "next week" are heard, typed or in Hindi script', () => {
  for (const line of ['payment done है', 'पेमेंट डन है', 'payment done hai']) assert.equal(call(line).outcome, 'already_paid', line);
  for (const line of ['payment done नहीं है', 'payment done नहीं हुआ', 'payment done क्या?', 'payment done कर दूंगा', 'payment done हो जाएगा कल', 'payment done है क्या']) assert.notEqual(call(line).outcome, 'already_paid', line);
  for (const line of ['अगले हफ्ते call करना', 'अगले महीने कॉल कीजिए', 'agle hafte call karna']) assert.equal(call(line).outcome, 'callback', line);
});
test('what is stored and shown is what the engine sent, in the script it sent', async () => {
  const transcript = 'assistant: नमस्ते जी\nuser: मुझे दोबारा call मत करना। ठीक है?';
  const evt = bolnaEvent({ transcript, telephony_data: { call_type: 'outbound', to_number: '+919812377001', from_number: '+911400000001' } });
  const r = await env.post(`/webhooks/bolna?client_id=tcc&agent=receptionist&token=${bolna.webhookToken('tcc', 'receptionist')}`, evt);
  assert.equal(r.status, 200);
  const row = await db.get('calls', callDocId('bolna', evt.id));
  assert.equal(row.transcript, transcript); assert.equal(row.outcome, 'opt_out');
  assert.equal(row.summary, 'मुझे दोबारा call मत करना। ठीक है?');
  assert.ok(await compliance.isSuppressed('tcc', '+919812377001'), 'and the number is on the do-not-call list');
  assert.equal(userText(transcript), 'मुझे दोबारा call मत करना। ठीक है?');
});

// ---------------------------------------------------------------- do not call
const count = (list) => { const n = { block: 0, times: 0, person: 0, nothing: 0 }; for (const l of list) n[heard(l)]++; return n; };
const show = (n) => `blocked ${n.block}, before a person ${n.times + n.person}, unnoticed ${n.nothing}`;
test('do not call, set one (the rules were improved on it): refusals are acted on, limits go to a person, everyday lines are left alone', (t) => {
  const [direct, indirect, limits, everyday] = ['direct', 'indirect', 'limits', 'everyday'].map((k) => count(FIRST[k]));
  t.diagnostic(`direct: ${show(direct)}; indirect: ${show(indirect)}; limits: ${show(limits)}; everyday: ${show(everyday)}`);
  assert.equal(direct.nothing, 0); assert.ok(direct.block >= 35, `blocked ${direct.block} of ${FIRST.direct.length}`);
  assert.ok(indirect.nothing <= 1, `unnoticed ${indirect.nothing}`);
  assert.ok(limits.block <= 1, `blocked ${limits.block}`); assert.ok(limits.nothing <= 7, `unnoticed ${limits.nothing}`); // those seven ask for a call at another time
  assert.deepEqual(everyday, { block: 0, times: 0, person: 0, nothing: FIRST.everyday.length });
});
test('do not call, set two: a caller who only sets a limit is not put on the do-not-call list for good', (t) => {
  for (const k of ['direct', 'indirect', 'limits', 'everyday']) { const n = count(SECOND[k]); t.diagnostic(`${k}: ${show(n)} of ${SECOND[k].length}`); }
  // It was 13 of 42. The one that is left is blocked by the older Devanagari rules, and what they block stays blocked.
  const n = count(SECOND.limits); assert.ok(n.block <= 1, `blocked ${n.block}`);
  assert.ok(count(SECOND.direct).block >= 26, 'and no refusal was lost for it'); assert.equal(count(SECOND.everyday).block, 0);
});
// No thresholds on purpose: this set measures, it does not steer. The numbers are printed with the test run.
test('do not call, set three (nothing was tuned on it): the numbers, for the record', (t) => {
  for (const k of ['direct', 'indirect', 'limits', 'everyday']) { const n = count(THIRD[k]); t.diagnostic(`${k}: ${show(n)} of ${THIRD[k].length}`); assert.equal(n.block + n.times + n.person + n.nothing, THIRD[k].length); }
});
test('the two readings of a line: a block stays a block, doubt about a line in Hindi script only stays doubt, a limit stays a limit', () => {
  for (const l of ['मुझे दोबारा कॉल मत करना', 'फोन मत किया करो', 'मेरा नंबर हटा दो', 'कॉल करना बंद करो']) for (const end of ['', '।', ' ।', '॥', '.', '!']) assert.equal(heard(l + end), 'block', l + end);
  assert.equal(heard('कॉल नहीं आए कभी'), 'person', 'may be a complaint that nobody rang');
  for (const l of ['दो दिन कॉल मत करना', 'रविवार को कॉल मत करना', 'सात बजे के बाद call मत करना', '६ बजे से पहले phone मत करना']) assert.equal(heard(l), 'times', l);
  assert.equal(heard('अभी call मत करो, शाम को करना'), 'nothing'); assert.equal(call('अभी call मत करो, शाम को करना').outcome, 'callback');
  // Several things said in one call are still judged one by one.
  assert.equal(kind(compliance.optOutSignal({ transcript: 'user: बाद में call करना\nassistant: ठीक है\nuser: नहीं, अब कभी call मत करना' })), 'block');
});
test('a place, a time, a purpose or somebody else named with the "don\'t call" is a limit; words about the caller are not', () => {
  for (const l of ['factory में network नहीं रहता, वहाँ call मत करना', 'audit season में call मत करना, उसके बाद बात करेंगे', 'reminder के लिए call मत करो, SMS कर दो', 'मुझे English में call मत करो, हिंदी वाले से करवाओ', 'private number से call मत करना, मैं उठाता नहीं', 'offer वाले call मत करो, report आए तो बता देना']) assert.equal(heard(l), 'person', l);
  for (const l of ['मेरे नंबर पर call मत किया करो', 'हम लोगों को call मत करो आप', 'किसी भी scheme के लिए call मत करना मुझे', 'जब मैंने मना कर दिया तो call मत करो', 'मैं DND में registered हूँ, call मत करो', 'मुझको call मत कीजिए please', 'मेरे phone पर call मत करो',
    'मैं office में हूँ और सुन लो, मुझे call मत किया करो', 'शनिवार को कभी call मत करना', 'इस number पर call मत करना, मेरे दूसरे number पर call करो']) assert.equal(heard(l), 'block', l);
});
test('a corrected number is not a refusal, unless one is said with it', () => {
  assert.equal(heard('number बदल गया है, पुराना हटा दो'), 'person');
  for (const l of ['मेरा number बदल गया है, अब call मत करना', 'number बदल गया है, call करना बंद कर दो', 'call करना बंद कीजिए वरना मैं number बदल लूंगा']) assert.equal(heard(l), 'block', l);
});
test('the engine being unsure and nothing final said: a person decides, also in Hindi script', () => {
  const unsure = (l) => kind(compliance.optOutSignal({ transcript: `user: ${l}`, extracted: { opt_out: 'unsure' } }));
  assert.equal(unsure('मुझे call मत करो'), 'person'); assert.equal(unsure('मुझे दोबारा call मत करो'), 'block');
});
test('what the assistant says in Hindi: a promise blocks the number, everyday lines and conditions do not', () => {
  for (const l of ['हम आपको दोबारा call नहीं करेंगे।', 'ठीक है, अब आपको call नहीं आएगी।', 'आपका number हटा दिया गया है, अब call नहीं आएगा।']) assert.equal(said(l), 'block', l);
  for (const l of ['नमस्ते, मैं The Consulting Crew से बोल रही हूँ। यह call record हो सकती है।', 'मैं आपको कल शाम को call कर दूँगी।', 'माफ़ कीजिए, आपकी आवाज़ नहीं आ रही।', 'अगर आप payment कर देते हैं तो हम दोबारा call नहीं करेंगे।', 'क्या आप चाहते हैं कि हम आपको दोबारा call न करें?', 'इस हफ्ते हम call नहीं करेंगे।', 'नहीं नहीं, कोई charge नहीं लगेगा।', 'हमारी team आपसे संपर्क करेगी।']) assert.equal(said(l), 'nothing', l);
});
test('a limit in Hindi script that the typed rules take for a refusal goes to a person; typed lines are read as before', () => {
  for (const l of ['सोमवार से शुक्रवार तक मत करना call, weekend पर करो', 'एक दिन में तीन बार call मत करो, एक बार करो बस', 'recording वाला call मत करो, किसी आदमी से call करवाओ']) { assert.equal(heard(l), 'person', l); assert.equal(heard(romanise(l)), 'block', l); }
  assert.equal(heard('एक बार करो बस, अब कभी call मत करना'), 'block', 'a final word decides');
  for (const l of ['sirf payment ke liye call karna', '6 baje ke baad hi call karna']) assert.ok(['times', 'person'].includes(heard(l)), `${l}: ${heard(l)}`);
  assert.equal(heard('meri permission ke bina call mat karo'), 'block'); assert.equal(heard('bina call kiye mat aana'), 'nothing');
});
test('personal data asked about in Hindi script goes to a person, and "do not delete" is not a request to delete', () => {
  const ask = (l) => compliance.detectDataRequest(`assistant: नमस्ते\nuser: ${l}`);
  for (const l of ['मेरा data delete कर दीजिए', 'मेरे records मिटा दीजिए', 'मेरी recording delete करो', 'मेरा डेटा डिलीट कर दो']) assert.equal(ask(l), 'erase', l);
  for (const l of ['मेरा number कहाँ से मिला आपको', 'आपके पास मेरी क्या जानकारी है', 'मेरा नंबर किसने दिया आपको']) assert.equal(ask(l), 'access', l);
  for (const l of ['मेरा data delete मत करना', 'मेरा record check कर लीजिए', ...FIRST.everyday]) assert.equal(ask(l), null, l);
});

// ---------------------------------------------------------------- consent that is only an enquiry
const DAY = 86400000;
const mk = async (name) => getClient((await createClient({ name, vertical: 'real_estate', tier: 'scale', status: 'active' })).client.id);
const sales = (client, number, now, consentRef = null) => compliance.screenOutbound({ client, agentKey: 'lead_qualify', toNumber: number, consentRef, now });
// A record written by hand, so that the test decides on which day it was given.
let seq = 0;
const given = (client, number, source, at, over = {}) => db.put('consent', `cns_hindi_${++seq}`, { clientId: client.id, number, purpose: 'marketing', source, ref: `form-${seq}`, ip: null, text: null, at: at.toISOString(), ...over });
const START = new Date('2026-12-01T06:00:00Z'), on = (days, ms = 0) => new Date(START.getTime() + days * DAY + ms);

test('an enquiry allows sales calls for seven days, clear consent has no end', async () => {
  const c = await mk('Enquiry Homes');
  for (const [n, source, over] of [['+919812388001', 'enquiry'], ['+919812388002', 'website_enquiry'], ['+919812388003', 'inquiry'], ['+919812388004', 'website', { purpose: 'lead_qualify' }]]) {
    await given(c, n, source, START, over);
    assert.ok((await sales(c, n, on(0))).ok, source); assert.ok((await sales(c, n, on(7))).ok, `${source}: the seventh day`);
    const no = await sales(c, n, on(7, 1000));
    assert.deepEqual([no.ok, no.code, no.scope, no.retryable], [false, 'NO_CONSENT', 'contact', false], source);
    assert.equal(no.reason, 'This person\'s enquiry is more than 7 days old. An enquiry allows sales calls for 7 days only. Ask them to agree clearly to sales calls and record that consent, or wait until they enquire again.');
    assert.equal(await compliance.hasConsent(c.id, n, on(8)), false); assert.equal(await compliance.hasConsent(c.id, n, on(6)), true);
  }
  for (const [n, source] of [['+919812388011', 'web-form'], ['+919812388012', 'website_form'], ['+919812388013', 'api'], ['+919812388014', 'website']]) {
    await given(c, n, source, START);
    assert.ok((await sales(c, n, on(300))).ok, `${source}: clear consent is not changed`);
  }
});
test('after the seven days: clear consent or a new enquiry opens sales calls again, a bare reference does not', async () => {
  const c = await mk('Second Look Homes'), n = '+919812388021';
  await given(c, n, 'enquiry', START, { ref: 'enq-1' });
  for (const ref of ['enq-1', 'list-A']) assert.equal((await sales(c, n, on(9), ref)).code, 'NO_CONSENT', ref);
  await given(c, n, 'enquiry', on(10)); // they enquire again
  assert.ok((await sales(c, n, on(16))).ok); assert.equal((await sales(c, n, on(18))).code, 'NO_CONSENT');
  await given(c, n, 'web-form', on(18)); // they agree to sales calls
  assert.ok((await sales(c, n, on(400))).ok);
  assert.ok((await compliance.screenOutbound({ client: c, agentKey: 'site_visit', toNumber: '+919812388022', now: on(400) })).ok, 'service calls never needed sales consent');
});
test('a reference sent with a call made on an enquiry does not turn it into consent without an end', async () => {
  const c = await mk('No Shortcut Homes'), n = '+919812388031', now = new Date();
  await compliance.logConsent({ clientId: c.id, number: n, purpose: 'marketing', source: 'enquiry', ref: 'enq-7' });
  assert.ok((await placeCall({ client: c, agentKey: 'lead_qualify', to: n, vars: { interest: '2 BHK' }, consentRef: 'list-B', now })).ok);
  assert.equal(await db.count('consent', { clientId: c.id, number: n }), 1, 'only the enquiry is on the ledger');
  assert.equal((await sales(c, n, new Date(now.getTime() + 8 * DAY), 'list-B')).code, 'NO_CONSENT');
  // Somebody nobody enquired for: a reference is taken on trust and stored, as before.
  const m = '+919812388032';
  assert.ok((await placeCall({ client: c, agentKey: 'lead_qualify', to: m, vars: { interest: '2 BHK' }, consentRef: 'list-B', now })).ok);
  assert.ok((await sales(c, m, new Date(now.getTime() + 90 * DAY))).ok);
});
test('a withdrawal is still a withdrawal, and one client\'s enquiry opens nothing for another', async () => {
  const a = await mk('Alpha Homes'), b = await mk('Beta Homes'), n = '+919812388041';
  await given(a, n, 'enquiry', START);
  assert.equal((await sales(b, n, on(1))).code, 'NO_CONSENT');
  await given(a, n, 'opt_out', on(2), { purpose: 'withdrawal', revokedAt: on(2).toISOString() });
  assert.match((await sales(a, n, on(3))).reason, /withdrew their consent/);
});
test('the enquiry form on our own website gives seven days, not for ever', async () => {
  const phone = '9812388051', r = await env.post('/api/public/lead', { name: 'Asha', phone, consent: true });
  assert.equal(r.status, 201);
  const tcc = await getClient('tcc'), soon = new Date(Date.now() + DAY), late = new Date(Date.now() + 8 * DAY);
  assert.ok((await sales(tcc, phone, soon)).ok); assert.match((await sales(tcc, phone, late)).reason, /enquiry is more than 7 days old/);
});

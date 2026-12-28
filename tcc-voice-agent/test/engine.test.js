// The assistants as Bolna takes them today: the request that creates one, the voice and the Hindi it speaks, what it
// knows about the business, handing a call to a person, and the phone numbers. Bolna is a local stand-in on 127.0.0.1
// that behaves the way its documentation describes it. No real account.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot, db, ADMIN } from './helpers.js';
import * as clients from '../src/services/clients.js';
import * as bolna from '../src/engines/bolna.js';
import * as eleven from '../src/engines/elevenlabs.js';
import { VERTICALS, ARCHETYPES, agentKeysFor, buildAgentSpec, sampleLine, factsLeftOut } from '../src/verticals/index.js';
import { FACTS_MAX, LIMITS } from '../src/verticals/facts.js';
import { VOICES, voiceFor, voiceProblem, voiceChoices, voiceWarning } from '../src/engines/voices.js';

const env = await boot();
test.after(() => env.close());
const withEnv = async (vars, fn) => { const old = {}; for (const k in vars) { old[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; } try { return await fn(); } finally { for (const k in old) if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } };
const spec = (profile = {}, key = 'receptionist', vertical = 'ca_tax', more = {}) => buildAgentSpec({ name: 'Acme', vertical, profile, ...more }, key);
const body = (s) => bolna.buildBody(s, { clientId: 'acme' });
const task = (s) => body(s).agent_config.tasks[0];
const every = (fn) => { for (const v of Object.keys(VERTICALS)) for (const k of agentKeysFor({ vertical: v })) fn(v, k); };
const HINDI = /[\u0900-\u097F]/;

// ---------------------------------------------------------------- the request
// Every field the page "Create agent" (v2) of Bolna's documentation lists for the parts we send.
const LISTED = {
  agent_config: ['agent_name', 'agent_welcome_message', 'webhook_url', 'agent_type', 'tasks', 'ingest_source_config', 'calling_guardrails', 'call_summary_enabled'],
  tools: ['llm_agent', 'synthesizer', 'transcriber', 'input', 'output', 'api_tools', 's2s', 'multilingual_config'],
  llm: ['provider', 'model', 'max_tokens', 'temperature'], synth: ['provider', 'provider_config', 'stream', 'buffer_size', 'audio_format', 'caching', 'pronunciation_rules', 'fallbacks'], voice: ['voice', 'voice_id', 'model', 'language', 'speed'],
  transcriber: ['provider', 'model', 'language', 'stream', 'endpointing', 'keywords', 'context', 'bolna_config', 'fallbacks'],
  task: ['call_terminate', 'check_if_user_online', 'trigger_user_online_message_after', 'hangup_after_silence', 'number_of_words_for_interruption', 'noise_cancellation_level', 'voicemail', 'incremental_delay', 'hangup_after_LLMCall', 'call_cancellation_prompt', 'check_user_online_message'],
};
const only = (o, list, what) => assert.deepEqual(Object.keys(o).filter((k) => !list.includes(k)), [], `${what}: nothing Bolna does not list`);

test('the request that creates an assistant has the current models, and only fields that Bolna lists', async () => {
  every((v, k) => {
    const s = spec({ transferPhone: '+919829012345' }, k, v), b = body(s), t = b.agent_config.tasks[0], c = t.tools_config;
    only(b, ['agent_config', 'agent_prompts'], k); only(b.agent_config, LISTED.agent_config, k); only(c, LISTED.tools, k);
    only(c.llm_agent.llm_config, LISTED.llm, k); only(c.synthesizer, LISTED.synth, k); only(c.synthesizer.provider_config, LISTED.voice, k); only(c.transcriber, LISTED.transcriber, k); only(t.task_config, LISTED.task, k);
    assert.deepEqual([c.llm_agent.llm_config.provider, c.llm_agent.llm_config.model, c.llm_agent.llm_config.temperature], ['openai', 'gpt-5.4-mini', 1]);
    assert.deepEqual([c.transcriber.model, c.transcriber.language, c.synthesizer.provider_config.model, c.synthesizer.provider_config.language], ['syl', 'hi', 'sonic-3.6', 'hi']);
    for (const [first, spare] of [[c.transcriber, c.transcriber.fallbacks[0]], [c.synthesizer, c.synthesizer.fallbacks[0]]]) assert.notEqual(first.provider, spare.provider, 'the spare one is another company\'s');
    only(c.transcriber.fallbacks[0], LISTED.transcriber.filter((x) => x !== 'fallbacks'), k); only(c.synthesizer.fallbacks[0], LISTED.synth.filter((x) => x !== 'fallbacks'), k); assert.equal(VOICES.find((x) => x.id === c.synthesizer.fallbacks[0].provider_config.voice_id).gender, s.voice.gender, 'a man stays a man when the voice has to be changed');
    const said = c.synthesizer.pronunciation_rules; assert.ok(said.length <= 100 && new Set(said.map((x) => x.word.toLowerCase())).size === said.length && said.every((x) => x.word.length <= 50 && HINDI.test(x.say_as) && x.say_as.length <= 100));
    assert.ok(c.synthesizer.buffer_size <= 100, 'the voice does not wait for the whole reply'); assert.ok(c.transcriber.bolna_config.vad_threshold >= 0.3 && c.transcriber.bolna_config.vad_threshold <= 0.7 && c.transcriber.bolna_config.silence_duration_ms >= 200 && c.transcriber.bolna_config.silence_duration_ms <= 700, 'Bolna refuses anything outside');
    assert.equal(t.task_config.call_terminate, s.terminate);
    assert.equal(t.task_config.voicemail, s.category !== 'inbound', `${k}: a caller is never taken for an answering machine`);
    assert.equal(t.task_config.hangup_after_LLMCall, true); assert.match(t.task_config.call_cancellation_prompt, /"नमस्ते" at the start is a greeting, not a goodbye/); // or the first word would end the call
    assert.deepEqual(Object.keys(t.task_config.check_user_online_message), ['hi', 'en']);
    for (const said of Object.values(t.task_config.check_user_online_message)) assert.match(said, /आवाज़ आ रही है/, 'in Hindi, also when Bolna takes the caller for an English one');
    assert.ok(t.task_config.trigger_user_online_message_after < t.task_config.hangup_after_silence, 'it asks before it hangs up');
    assert.deepEqual([c.input, c.output], [{ provider: 'plivo', format: 'wav' }, { provider: 'plivo', format: 'wav' }]);
  });
  const en = task(spec({ language: 'english' })); assert.deepEqual([en.tools_config.transcriber.model, en.tools_config.transcriber.language], ['syl', 'en'], 'an assistant that speaks only English listens in the same way');
  assert.equal(en.task_config.check_user_online_message.en, 'Hello, can you hear me?'); assert.ok(!('pronunciation_rules' in en.tools_config.synthesizer), 'Hindi spellings are for the Hindi voice');
  // Behind saaras the wait has to be longer, because it takes a breath for the end of a sentence.
  const old = await withEnv({ BOLNA_TRANSCRIBER_MODEL: 'saaras:v4' }, async () => task(spec())); assert.ok(en.task_config.incremental_delay < old.task_config.incremental_delay);
  // Hanging up is a tool of the talking AI, which it only uses when its script says so.
  assert.match(body(spec()).agent_prompts.task_1.system_prompt, /ENDING THE CALL: you hang up with the function end_call[^]*INSTEAD of a spoken reply/);
});

test('a GPT-5 model gets temperature 1 whoever provides it, any other model a low one', async () => {
  const t = (m) => withEnv({ BOLNA_LLM_MODEL: m }, () => task(spec()).tools_config.llm_agent.llm_config.temperature);
  for (const m of ['gpt-5.4-mini', 'gpt-5-nano', 'bedrock/gpt-5.6-luna', 'azure/GPT-5.1']) assert.equal(await t(m), 1, m);
  for (const m of ['gpt-4.1-mini', 'gpt-4o', 'gemini-2.5-flash']) assert.equal(await t(m), 0.2, m);
});

test('the listening side is told the business name and the trade words, within the limits, and only where they are read', async () => {
  const long = 'Shree Ganesh Tax, Accounts: GST & ITR Consultants';
  const spare = (s) => task(s).tools_config.transcriber.fallbacks[0]; // syl takes no words; the one behind it does
  const words = spare(spec({ businessName: long, persona: 'Kavita', city: 'Jaipur' })).keywords.split(', ');
  for (const w of ['Shree Ganesh Tax Accounts GST & ITR Consultants', 'Kavita', 'GSTR-3B', 'ITR', 'Jaipur']) assert.ok(words.includes(w), w);
  every((v, k) => { const w = spare(spec({ businessName: 'x'.repeat(80) }, k, v)).keywords.split(', '); assert.ok(w.length <= 50 && w.every((x) => x.length <= 64 && !/[,:]/.test(x)) && new Set(w).size === w.length); });
  const other = (m) => withEnv({ BOLNA_TRANSCRIBER_MODEL: m }, () => task(spec()).tools_config.transcriber);
  const v3 = await other('saaras:v3'), nova = await other('nova-3');
  assert.ok(!('keywords' in v3) && v3.context, 'saaras:v3 reads the description, not the words');
  assert.ok(!('keywords' in nova) && !('context' in nova));
});

// ---------------------------------------------------------------- the voice and its grammar
const MAN = /सकता|रहा हूँ|दूँगा|sakta|raha hoon/, WOMAN = /सकती|रही हूँ|दूँगी|sakti|rahi hoon/;
test('what is spoken fits the voice that speaks it, on every kind of call', () => {
  every((v, k) => {
    for (const voice of ['female', 'male', '', 'priya', 'shubh']) {
      const s = spec({ voice }, k, v), g = VOICES.find((x) => x.id === s.voice.id).gender;
      assert.equal(s.voice.gender, g);
      assert.equal(g, { female: 'female', male: 'male', priya: 'female', shubh: 'male' }[voice] || VERTICALS[v].voice, `${v} ${k} ${voice}`);
      const right = g === 'male' ? MAN : WOMAN, wrong = g === 'male' ? WOMAN : MAN;
      for (const line of [s.welcome, s.welcomeRoman].map((l) => l.replace(/record (?:हो सकती है|ho sakti hai)/, ''))) { // that one is about the call, not the speaker
        assert.match(line, right); assert.doesNotMatch(line, wrong); assert.doesNotMatch(line, /[[\]|]/); }
      assert.match(s.systemPrompt, g === 'male' ? /a man's[^\n]*masculine/ : /a woman's[^\n]*feminine/);
      const cfg = task(s).tools_config.synthesizer.provider_config;
      assert.deepEqual([cfg.voice_id, cfg.voice], [s.voice.id, VOICES.find((x) => x.id === s.voice.id).name], 'id and display name belong together');
    }
  });
});

const KAVITA = { gender: 'female', id: '56e35e2d-6eb6-4226-ab8b-9776515a7094', name: 'Kavita - Customer Care Agent' };
test('BOLNA_VOICE_ID wins for the whole installation, grammar included; a voice of another model is never sent', async () => {
  await withEnv({ BOLNA_VOICE_ID: 'kavya', BOLNA_VOICE_MODEL: 'bulbul:v3' }, () => { const s = spec({ voice: 'male' }); assert.deepEqual(s.voice, { gender: 'female', id: 'kavya', name: 'Kavya' }); assert.match(s.welcome, WOMAN); });
  for (const old of ['anushka', 'priya']) await withEnv({ BOLNA_VOICE_ID: old }, () => assert.deepEqual(spec().voice, KAVITA)); // the defaults of earlier versions, which the voice model of today does not have
  assert.deepEqual(spec({ voice: 'priya' }).voice, KAVITA); assert.equal(spec({ voice: 'shubh' }).voice.name, 'Sagar - Helpful Friend'); // and what a client chose then
  await withEnv({ BOLNA_VOICE_MODEL: 'bulbul:v3' }, () => { const t = task(spec({ voice: 'female' })).tools_config.synthesizer; assert.deepEqual([t.provider, t.provider_config.voice_id], ['sarvam', 'priya']); assert.ok(!('pronunciation_rules' in t)); });
  await withEnv({ BOLNA_VOICE_ID: 'newvoice' }, () => assert.deepEqual(spec({ voice: 'female' }).voice, { gender: 'female', id: 'newvoice', name: 'Newvoice' }));
  await withEnv({ BOLNA_VOICE_MODEL: 'bulbul:v4-flash' }, () => {
    for (const voice of ['priya', 'female', 'male', '']) assert.deepEqual(spec({ voice }).voice, { gender: 'female', id: 'aparna_hi_customer', name: 'Aparna (Customer)' }, voice);
    assert.deepEqual(spec({ voice: 'simran_enhi_sales' }).voice, { gender: 'female', id: 'simran_enhi_sales', name: 'Simran (Sales)' }, 'a name we know tells whose voice it is');
    assert.equal(spec({ voice: 'kavitha_hi_sales' }).voice.gender, 'male', 'one we do not know: as the trade\'s own assistant');
  });
  assert.equal(voiceFor({ wanted: 'aparna_hi_customer', persona: 'male' }).id, KAVITA.id);
  // A model no voice is known of: the standard one speaks, with its own voice, and whoever runs this is told.
  for (const m of ['bulbul:v4', 'eleven_v4_turbo']) await withEnv({ BOLNA_VOICE_MODEL: m }, () => { assert.deepEqual(spec({ voice: 'female' }).voice, { ...KAVITA, model: 'sonic-3.6' }, m); assert.ok(voiceChoices().some((v) => v.id === KAVITA.id)); assert.match(voiceWarning(), new RegExp(`"${m}".*no voice of that model.*speak with sonic-3\\.6.*BOLNA_VOICE_ID`)); });
  await withEnv({ BOLNA_VOICE_MODEL: 'bulbul:v4', BOLNA_VOICE_ID: 'priya' }, () => assert.equal(spec().voice.id, KAVITA.id, 'a voice of a third model does not help'));
  await withEnv({ BOLNA_VOICE_MODEL: 'eleven_v4_turbo', BOLNA_VOICE_ID: 'AbCdEf123456' }, () => { assert.equal(spec().voice.id, 'AbCdEf123456'); assert.equal(spec().voice.model, undefined); assert.equal(voiceWarning(), null); });
  // What the first version was set to. Bolna does not offer that model any more: sent all the same, the call would be silent.
  for (const id of ['', 'anushka']) await withEnv({ BOLNA_VOICE_MODEL: 'bulbul:v2', BOLNA_VOICE_ID: id }, () => { assert.deepEqual(spec({ voice: 'female' }).voice, { ...KAVITA, model: 'sonic-3.6' }); const t = task(spec()).tools_config.synthesizer; assert.deepEqual([t.provider, t.provider_config.model], ['cartesia', 'sonic-3.6']); assert.match(voiceWarning(), /no longer offers.*speak with sonic-3\.6\. Take BOLNA_VOICE_MODEL out/); assert.equal(/BOLNA_VOICE_ID/.test(voiceWarning()), !!id); });
  await withEnv({ BOLNA_VOICE_ID: 'simran_en_sales' }, () => { assert.deepEqual(spec().voice, KAVITA); assert.match(voiceWarning(), /"simran_en_sales", which is not a voice of sonic-3\.6/); });
  assert.equal(voiceWarning(), null);
  for (const ok of ['', 'female', 'male', 'priya', 'aparna_hi_customer', KAVITA.id]) assert.equal(voiceProblem(ok), null, ok);
  assert.match(voiceProblem('pryia'), /There is no voice called "pryia"\. Choose a woman's voice \(female\), a man's voice \(male\), or one of these: Kavita \(56e35e2d/);
});

// ---------------------------------------------------------------- Hindi in its own letters
const LATIN_HINDI = /\b(?:main|hoon|hai|hain|aap(?:ki|ka|ko)?|kya|ke|ki|ka|ko|se|ho|yeh|baat|liye|nahi|namaste|ji|mein|tak|kar)\b/i;
test('every opening line goes to the engine in Devanagari with English words in Latin letters, and is kept in Latin letters to read', () => {
  every((v, k) => {
    for (const language of ['hinglish', 'hindi']) {
      const s = spec({ language }, k, v), blanks = (t) => [...new Set([...t.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]))].sort();
      assert.match(s.welcome, /^नमस्ते/); assert.doesNotMatch(s.welcome.replace(/\{[a-z_]+\}/g, ''), LATIN_HINDI, `${v}/${k}: ${s.welcome}`);
      assert.match(s.welcome, /AI assistant।/); assert.match(s.welcome, /call record हो सकती है/);
      assert.match(s.welcomeRoman, /^Namaste/); assert.doesNotMatch(s.welcomeRoman, HINDI); assert.match(s.welcomeRoman, /AI assistant\. Yeh call record ho sakti hai/);
      assert.deepEqual(blanks(s.welcome), blanks(s.welcomeRoman), `${v}/${k}: the same blanks`);
      assert.deepEqual(blanks(spec({ language: 'english' }, k, v).welcome), blanks(s.welcome));
      assert.equal(body(s).agent_config.agent_welcome_message, s.welcome);
    }
    const en = spec({ language: 'english' }, k, v);
    assert.doesNotMatch(en.welcome, HINDI); assert.equal(en.welcomeRoman, en.welcome); assert.match(en.welcome, /AI assistant of Acme\. This call may be recorded/);
  });
  assert.match(spec().welcome, /Acme से सहायक बोल रहा हूँ, AI assistant।/); // the trade's own assistant, by its Hindi name
  assert.match(spec({ persona: 'Kavita', voice: 'female' }).welcome, /Acme से Kavita बोल रही हूँ, AI assistant।/); // a name the client gave, as typed
});

test('the script tells the model how to write Hindi, to keep replies short and to answer English with English', () => {
  every((v, k) => {
    const p = spec({}, k, v).systemPrompt;
    assert.match(p, /Write every Hindi word in Devanagari/); assert.match(p, /never in Latin letters/); assert.match(p, /plain English with a caller who speaks English/);
    assert.match(p, /one or two sentences, under 25 words/); assert.equal(/क्या आप चाहते हैं कि हम आपको आगे से call न करें\?/.test(p), ARCHETYPES[k].category !== 'inbound', 'only somebody we ring is asked that'); assert.doesNotMatch(p, /Kya aap/);
    assert.match(p, /TIME: today's date, its weekday and the time now, India time/); assert.match(p, /Never promise a call back, a visit or an appointment outside the hours/);
  });
  assert.match(spec({ hours: '' }).systemPrompt, /No opening hours are given, so do not say whether the office is open/);
});

// Measured with the practice model: with the rule only at the top, 25 of 33 English sentences got a Hindi answer; with
// the rule and its example at the end, none of 22. So it has to stay the last thing the model reads.
test('the end of the script says to answer an English sentence in English, and no script says how to confirm an appointment', () => {
  every((v, k) => {
    for (const language of ['hinglish', 'hindi']) {
      const p = spec({ language }, k, v).systemPrompt, last = p.slice(p.lastIndexOf('\nWHICH LANGUAGE: ') + 1);
      assert.match(last, /by the letters of the caller's last sentence/); assert.match(last, /not one Hindi letter, even though your greeting/); assert.match(last, ['inbound', 'promotional'].includes(spec({}, k, v).category) ? /"how long does it take" gets "Usually", the days from the business facts/ : /"how long do i have" gets the date from this call/); assert.doesNotMatch(last, /about a week/); assert.doesNotMatch(last.slice(last.indexOf('from the first word:') + 90, last.indexOf('- Hindi letters in it')), HINDI, 'English callers hear English sentences only');
      assert.match(last, /- Only a name, a number or "okay": stay in the language of your last reply\.\nLAST CHECK before you speak: no Hindi letter in what they just said means no Hindi letter in your reply, also when your last reply was in Hindi\.$/, 'nothing comes after it');
    }
    assert.doesNotMatch(spec({ language: 'english' }, k, v).systemPrompt, /WHICH LANGUAGE/);
    assert.match(spec({}, k, v).systemPrompt, /in English "1,499 rupees"/);
  });
  assert.match(spec({}, 'receptionist', 'clinic').systemPrompt, /NOTE: You cannot see the diary\. Never say that an appointment, a visit, a demo or a call back is booked, fixed or confirmed/);
});

test('the website and the catalogue show the line in Latin letters, with its blanks filled in', () => {
  for (const v of Object.keys(VERTICALS)) { const { line } = sampleLine(v); assert.doesNotMatch(line, HINDI); assert.doesNotMatch(line, /[{}[\]|]/); assert.match(line, /AI assistant.*record/); }
  assert.match(sampleLine('ca_tax').line, /Namaste Ravi ji! Demo Tax Associates se Sahayak bol raha hoon/);
});

// ---------------------------------------------------------------- how it talks
test('the opening is short, everybody is talked to like a person, and only calls that may sell do', () => {
  every((v, k) => {
    const s = spec({ businessName: 'Acme' }, k, v), said = s.welcome.replace(/\{[a-z_]+\}/g, 'नाम'), p = s.systemPrompt;
    assert.ok(said.split(/\s+/).length <= 34, `${v}/${k}: ${said}`); // the caller is not heard while it plays
    assert.match(p, /HOW YOU TALK: /); assert.match(p, /Answer their question in your first sentence/); assert.match(p, /Do not ask for their phone number: the team sees the number of this call/);
    const sells = s.category === 'inbound' || s.category === 'promotional';
    for (const part of [/HOW YOU WIN THE CALLER/, /WHAT PEOPLE CALL ABOUT/, /WHEN THEY HESITATE/]) assert.equal(part.test(p), sells, `${v}/${k} ${part}`);
    assert.match(p, /\nWHICH LANGUAGE: [^\n]*(\n- [^\n]*|\n  "[^\n]*)*\nLAST CHECK [^\n]*$/);
    const en = spec({ language: 'english' }, k, v).systemPrompt; assert.doesNotMatch(en.replace(/^You are .*$/m, '').replace(/OPT-OUT.*|Only when they themselves have said.*|- TIME.*|- Say amounts.*|YOUR VOICE.*|WRITING.*/g, ''), /[\u0900-\u097F]{3}.*[\u0900-\u097F]{3}/, `${v}/${k}: an English assistant is shown an English tone`); assert.doesNotMatch(p + en, /<<|>>/);
  });
});

// ---------------------------------------------------------------- business facts
test('prices, documents, languages and the booking page reach the script; the fee rule follows the prices', () => {
  const bare = spec().systemPrompt;
  assert.match(bare, /Never quote fees on the call/); assert.doesNotMatch(bare, /FEES AND PRICES/);
  const p = spec({ prices: [{ item: 'ITR filing, salaried', price: 'Rs 1,499', note: 'one Form 16' }, { item: 'GST return', price: 'Rs 999' }], documents: [{ for: 'GST registration', list: 'PAN, Aadhaar' }], languages: ['Hindi', 'Marwari'], bookingLink: 'https://cal.example.com/acme' }).systemPrompt;
  assert.match(p, /Price of ITR filing, salaried: 1,499 rupees\. Note: one Form 16/); assert.match(p, /Price of GST return: 999 rupees\n/);
  assert.match(p, /the price is in your first sentence, from the business facts, as a range when it is one, with the part of its note that changes what they pay/); assert.match(p, /never offer a discount/); assert.match(p, /Never work out a total \(kilos, plates, sets, GST\): say the rate, the team tells the total/);
  assert.doesNotMatch(p, /Never quote fees/); assert.match(p, /never give legal, tax, medical or financial advice/);
  assert.match(p, /Documents to bring for GST registration: PAN, Aadhaar/); assert.match(p, /Languages the team speaks: Hindi, Marwari/);
  assert.match(p, /Offer to have its link sent on WhatsApp/); assert.doesNotMatch(p, /cal\.example\.com/, 'an address the AI does not have cannot be read out');
});

test('what does not fit into a script is left out from the end, whole, and is named', () => {
  const faqs = Array.from({ length: LIMITS.faqs }, (_, i) => ({ q: `Question ${i + 1} ${'q'.repeat(150)}`, a: 'a'.repeat(480) }));
  const heavy = { faqs, prices: Array.from({ length: 10 }, (_, i) => ({ item: `Item ${i}`, price: 'Rs 1', note: 'n' })), policy: 'p'.repeat(1000), services: Array(30).fill('s'.repeat(80)) };
  every((v, k) => {
    const s = spec(heavy, k, v), n = LIMITS.faqs - s.leftOut.length;
    assert.ok(n > 5 && s.leftOut.length > 0 && s.leftOut.every((x) => x.kind === 'question'), 'prices stay, the last questions go');
    assert.ok(s.systemPrompt.includes(`Question ${n} `) && !s.systemPrompt.includes(`Question ${n + 1} `));
    assert.ok(s.systemPrompt.length < FACTS_MAX + 15800);
  });
  const left = factsLeftOut({ name: 'A', vertical: 'ca_tax', profile: heavy });
  assert.equal(left.count, left.items.length); assert.match(left.note, new RegExp(`the last ${left.count} questions are not used on calls \\(from "Question \\d+ `)); assert.match(left.note, /put the important ones first, and save again/);
  assert.equal(factsLeftOut({ name: 'A', vertical: 'ca_tax', profile: {} }), null);
});

let n = 0;
const open = async (over = {}) => { const r = await env.post('/api/admin/clients', { name: `Engine Test ${++n}`, vertical: 'ca_tax', tier: 'growth', status: 'active', ...over }, ADMIN); assert.equal(r.status, 201, r.text); return { ...r.json, h: { 'x-api-key': r.json.apiKey } }; };

test('a client saves the new facts in its portal; what cannot be right is refused in plain words and nothing is saved', async () => {
  const c = await open(), save = (b) => env.patch('/api/v1/me/profile', b, c.h);
  const r = await save({ voice: 'Female', languages: 'Hindi, English; Marwari', prices: [{ item: 'ITR', price: 1499, note: 'salaried' }, { item: 'no price' }, null], documents: [{ for: 'ITR', list: ['Form 16', 'PAN'] }, 'junk'], bookingLink: 'cal.example.com/acme', transferPhone: '98290 12345', transferHours: 'Mon-Fri 11am-5pm', tier: 'scale' });
  assert.equal(r.status, 200, r.text);
  const p = r.json.client.profile;
  assert.deepEqual([p.voice, p.languages, p.prices, p.documents, p.bookingLink, p.transferPhone, p.transferHours], ['female', ['Hindi', 'English', 'Marwari'], [{ item: 'ITR', price: 'Rs 1,499', note: 'salaried' }], [{ for: 'ITR', list: 'Form 16, PAN' }], 'https://cal.example.com/acme', '+919829012345', 'Mon-Fri 11am-5pm']);
  assert.equal(r.json.client.tier, 'growth');
  for (const [b, why] of [
    [{ voice: 'robot' }, /There is no voice called "robot"/], [{ bookingLink: 'javascript:alert(1)' }, /not a web address customers can open/], [{ bookingLink: 'http://localhost/x' }, /not a web address/],
    [{ transferPhone: '12345' }, /"12345" is not a phone number a call can be handed over to/], [{ transferPhone: '+1 900 555 0100' }, /Indian mobile/],
    [{ faqs: Array.from({ length: 41 }, (_, i) => ({ q: `q${i}`, a: 'a' })) }, /That is 41 questions, and an assistant can hold 40/],
  ]) { const x = await save({ hours: 'never', ...b }); assert.equal(x.status, 400, JSON.stringify(b)); assert.match(x.json.error, why); }
  assert.deepEqual((await env.get('/api/v1/me', c.h)).json.client.profile, p, 'nothing of a refused save is kept');
  const cleared = (await save({ voice: '', transferPhone: '', bookingLink: '' })).json.client.profile;
  assert.deepEqual([cleared.voice, cleared.transferPhone, cleared.bookingLink], ['', '', '']);
  const big = await save({ faqs: Array.from({ length: 40 }, (_, i) => ({ q: `Q${i} ${'x'.repeat(190)}`, a: 'y'.repeat(500) })) });
  assert.equal(big.json.client.profile.faqs.length, 40, 'everything is kept on record');
  assert.match(big.json.client.factsLeftOut.note, /questions are not used on calls/);
  assert.match((await env.get(`/api/admin/clients/${c.client.id}`, ADMIN)).json.client.factsLeftOut.note, /questions are not used on calls/);
  assert.equal((await save({ faqs: [] })).json.client.factsLeftOut, undefined);
});

test('a record from before these facts existed keeps working', () => {
  const old = { businessName: 'Old Firm', persona: 'Sahayak', language: 'hinglish', hours: 'Mon-Sat 10am-7pm', services: ['GST'], faqs: [{ q: 'Where?', a: 'Jaipur' }], policy: '' };
  const s = spec(old);
  assert.match(s.systemPrompt, /FAQ — Q: Where\? A: Jaipur/); assert.equal(s.transfer, null); assert.deepEqual(s.leftOut, []); assert.ok(!('api_tools' in task(s).tools_config));
});

// ---------------------------------------------------------------- a person on the line
test('a call is handed to a person only when a number is set, in the form Bolna documents', () => {
  assert.doesNotMatch(spec().systemPrompt, /transfer_call/);
  const s = spec({ transferPhone: '+919829012345', transferHours: 'Mon-Fri 11am-5pm' }), { tools, tools_params } = task(s).tools_config.api_tools;
  assert.equal(tools.length, 1); assert.deepEqual([tools[0].key, tools[0].name, tools[0].parameters.required], ['transfer_call', 'transfer_call_support', ['call_sid']]);
  assert.deepEqual(Object.keys(tools_params), [tools[0].name], 'the parameters carry the name of the tool');
  assert.deepEqual(JSON.parse(tools_params.transfer_call_support.param), { call_transfer_number: '+919829012345', call_sid: '%(call_sid)s' });
  for (const t of [s.systemPrompt, tools[0].description]) { assert.match(t, /only when the caller asks to speak to a person, and only during these hours/); assert.match(t, /Mon-Fri 11am-5pm/); }
  assert.match(s.systemPrompt, /At any other time, or when nobody can be reached, ask which time suits them/);
  assert.match(spec({ transferPhone: '+919829012345', hours: 'Mon-Sat 9am-6pm' }).systemPrompt, /only during these hours: Mon-Sat 9am-6pm/);
  const e = spec({ transferPhone: '+919829012345' }, 'receptionist', 'ca_tax', { engine: 'elevenlabs' });
  assert.equal(e.transfer, null); assert.doesNotMatch(e.systemPrompt, /transfer_call/, 'an engine without the tool is not told to use it');
});

test('a call cannot be handed over to the number the assistant itself answers', async () => {
  const c = await open({ fromNumber: '+911414000001' });
  const r = await env.patch('/api/v1/me/profile', { transferPhone: '0141 4000001' }, c.h);
  assert.equal(r.status, 400); assert.match(r.json.error, /is the number the assistant itself answers/);
  await withEnv({ BOLNA_FROM_NUMBER: '+911414000002' }, async () => assert.equal((await env.patch('/api/v1/me/profile', { transferPhone: '01414000002' }, c.h)).status, 400));
  assert.equal((await env.patch('/api/v1/me/profile', { transferPhone: '01414000003' }, c.h)).status, 200);
  const back = await env.patch(`/api/admin/clients/${c.client.id}`, { fromNumber: '+911414000003' }, ADMIN); // the same circle, closed from the other side
  assert.equal(back.status, 400); assert.match(back.json.error, /come straight back/);
});

// ---------------------------------------------------------------- ElevenLabs
test('ElevenLabs gets the same Hindi, and the date and time', () => {
  const s = spec({}, 'gst_reminder', 'ca_tax', { engine: 'elevenlabs' }), a = eleven.buildBody(s).conversation_config.agent;
  assert.match(a.first_message, /^नमस्ते \{\{customer_name\}\} जी!.*\{\{return_type\}\} की last date \{\{due_date\}\} है/); assert.match(a.prompt.prompt, /Devanagari/); assert.equal(a.prompt.timezone, 'Asia/Kolkata');
  assert.deepEqual([s.voice.id, s.voice.gender], [null, 'male'], 'its voice is set at ElevenLabs; the grammar follows the client');
});

// ---------------------------------------------------------------- the account and its phone numbers
async function standIn() {
  const questions = new Map();
  const st = { agents: new Map(), numbers: [], seen: [], me: { wallet: 1250, concurrency: { max: 10, current: 0 } }, fail: {} };
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', async () => {
    const { pathname: p } = new URL(req.url, 'http://x'), data = b ? JSON.parse(b) : null, send = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    st.seen.push({ method: req.method, path: p, body: data });
    if (st.fail[p]) return send(st.fail[p], { message: 'secret detail test-key' });
    if (p.startsWith('/v2/agent') && data && st.refuse?.(data)) return send(500, {});
    if (req.method === 'POST' && p === '/v2/agent' && st.pause) await st.pause();
    if (p === '/user/me') return send(200, st.me);
    if (p === '/phone-numbers/all') return send(200, st.numbers);
    if (p === '/inbound/setup' || p === '/inbound/unlink') { const x = st.numbers.find((y) => dashed(y.id) === data.phone_number_id); if (!x) return send(400, { message: 'no such number' }); x.agent_id = p === '/inbound/setup' ? data.agent_id : null; return send(200, { url: null, phone_number: x.phone_number, id: x.id }); }
    if (p === '/call') return send(200, { execution_id: `ex-${st.seen.length}`, status: 'queued' });
    if (req.method === 'POST' && p === '/v2/agent') { const id = `eng-${st.agents.size + 1}`; st.agents.set(id, data); return send(200, { agent_id: id }); }
    if (req.method === 'PUT' && p.startsWith('/v2/agent/') && !st.agents.has(p.split('/').pop())) return send(404, {});
    if (req.method === 'PUT' && p.startsWith('/v2/agent/')) { st.agents.set(p.split('/').pop(), data); return send(200, {}); }
    if (req.method === 'GET' && p === '/dispositions/') {
      const id = new URL(req.url, 'http://x').searchParams.get('agent_id');
      return send(200, { agent_dispositions: questions.get(id) || [], global_dispositions: [] });
    }
    if (req.method === 'POST' && p === '/dispositions/bulk') {
      const rows = questions.get(data.agent_id) || [];
      for (const d of data.dispositions) rows.push({ ...d, id: data.agent_id + '-q' + rows.length });
      questions.set(data.agent_id, rows);
      return send(200, { ids: rows.map((d) => d.id) });
    }
    return send(404, {});
  }); }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  st.live = { DRY_RUN: 'false', BOLNA_API_KEY: 'test-key', BOLNA_BASE_URL: `http://127.0.0.1:${srv.address().port}` };
  st.sent = (path) => st.seen.filter((x) => x.path === path);
  st.close = () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); });
  return st;
}
const hex = (i) => String(i).padStart(32, 'a'), dashed = (id) => id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
const num = (i, over = {}) => ({ id: hex(i), phone_number: `+91141500000${i}`, agent_id: null, telephony_provider: 'plivo', price: '$5.0', renewal_at: '17th Jan, 2027', ...over });

test('the account: balance and calls at a time, or a sentence that says what is wrong; it never throws and never repeats the key', async () => {
  const dry = await bolna.account();
  assert.deepEqual([dry.ok, dry.balanceUsd, dry.maxCalls], [false, null, null]); assert.match(dry.error, /No Bolna key is set yet/);
  const st = await standIn();
  try {
    await withEnv(st.live, async () => {
      assert.deepEqual(await bolna.account(), { ok: true, balanceUsd: 12.5, maxCalls: 10, error: null });
      st.me = {}; assert.deepEqual(await bolna.account(), { ok: true, balanceUsd: null, maxCalls: null, error: null });
      st.fail['/user/me'] = 401; const bad = await bolna.account(); assert.match(bad.error, /did not accept the API key/); assert.doesNotMatch(JSON.stringify(bad), /test-key|secret detail/);
    });
    await withEnv({ ...st.live, DRY_RUN: 'true' }, async () => { const seen = st.seen.length; assert.match((await bolna.account()).error, /dry run/); assert.equal(st.seen.length, seen, 'nothing was asked'); });
  } finally { await st.close(); }
  await withEnv(st.live, async () => assert.match((await bolna.account()).error, /could not be reached/));
});

test('a number is connected to a client\'s receptionist from the console, answers for that client only, and is let go again', async () => {
  const st = await standIn();
  st.numbers = [num(1), num(2, { telephony_provider: 'vobiz' }), num(3, { agent_id: 'made-by-hand' }), num(4, { telephony_provider: 'whatsapp' })];
  try {
    await withEnv(st.live, async () => {
      const a = await open({ name: 'Number Owner' }), b = await open({ name: 'Number Seeker' });
      const recep = (await clients.getAgent(a.client.id, 'receptionist')).engineAgentId;
      const list = (await env.get('/api/admin/phone-numbers', ADMIN)).json;
      assert.deepEqual(list.numbers.map((x) => [x.number, x.client, x.inUse]), [['+911415000001', null, false], ['+911415000002', null, false], ['+911415000003', null, true]], 'WhatsApp numbers are not phone lines');
      assert.doesNotMatch(JSON.stringify(list), /made-by-hand/);

      const on = (id, numberId) => env.post(`/api/admin/clients/${id}/phone`, { numberId }, ADMIN);
      const ok = await on(a.client.id, hex(1));
      assert.equal(ok.status, 200, ok.text); assert.match(ok.json.note, /\+911415000001 is connected\. The receptionist of Number Owner answers it from now on/);
      assert.deepEqual(st.sent('/inbound/setup').at(-1).body, { agent_id: recep, phone_number_id: dashed(hex(1)) });
      assert.deepEqual([ok.json.client.fromNumber, ok.json.client.phoneLine.provider], ['+911415000001', 'plivo']);
      assert.deepEqual((await db.list('audit', { where: { action: 'client.phone_connect', target: a.client.id } })).map((x) => x.detail.number), ['+911415000001']);

      const taken = await on(b.client.id, hex(1)); assert.equal(taken.status, 409); assert.match(taken.json.error, /already belongs to Number Owner/);
      const second = await on(a.client.id, hex(3)); assert.equal(second.status, 409); assert.match(second.json.error, /Disconnect that number first/);
      assert.equal((await on(a.client.id, hex(9))).status, 404); assert.equal((await on(a.client.id, undefined)).status, 400); assert.equal((await on('nobody', hex(1))).status, 404);
      assert.equal(st.sent('/inbound/setup').length, 1, 'a refusal sends nothing');

      // Two people, the same number, the same moment: one gets it.
      const c = await open({ name: 'Number Third' });
      assert.deepEqual((await Promise.all([on(b.client.id, hex(2)), on(c.client.id, hex(2))])).map((r) => r.status).sort(), [200, 409]);
      const winner = (await env.get('/api/admin/phone-numbers', ADMIN)).json.numbers[1].client.id;
      const w = await clients.getAgent(winner, 'receptionist');
      assert.deepEqual(st.agents.get(w.engineAgentId).agent_config.tasks[0].tools_config.input, { provider: 'vobiz', format: 'wav' }, 'the assistant was moved to the phone company of its number');
      assert.equal(st.agents.get(recep).agent_config.tasks[0].tools_config.input.provider, 'plivo', 'and only that client\'s');
      assert.ok(!(await db.get('clients', winner)).assistantsNeedUpdate);

      // A client's key opens none of this.
      for (const r of [await env.get('/api/admin/phone-numbers', b.h), await env.post(`/api/admin/clients/${b.client.id}/phone`, { numberId: hex(3) }, b.h), await env.call('DELETE', `/api/admin/clients/${a.client.id}/phone`, { headers: b.h })]) assert.equal(r.status, 401);
      assert.ok(!('phoneLine' in (await env.get('/api/v1/me', a.h)).json.client));

      const off = await env.call('DELETE', `/api/admin/clients/${a.client.id}/phone`, { headers: ADMIN });
      assert.equal(off.status, 200, off.text); assert.match(off.json.note, /no longer connected to Number Owner/);
      assert.deepEqual([off.json.client.fromNumber, off.json.client.phoneLine, st.numbers[0].agent_id], [null, null, null]);
      assert.equal((await env.call('DELETE', `/api/admin/clients/${a.client.id}/phone`, { headers: ADMIN })).status, 404, 'nothing left to disconnect');

      // Given to somebody else in the Bolna dashboard since: taken off the record here, left alone there.
      const last = winner; st.numbers[1].agent_id = 'made-by-hand'; const unlinks = st.sent('/inbound/unlink').length;
      assert.match((await env.call('DELETE', `/api/admin/clients/${last}/phone`, { headers: ADMIN })).json.note, /On Bolna nothing was changed/);
      assert.deepEqual([st.numbers[1].agent_id, st.sent('/inbound/unlink').length], ['made-by-hand', unlinks]);
      assert.equal(st.agents.get(w.engineAgentId).agent_config.tasks[0].tools_config.input.provider, 'plivo', 'back on the usual phone company');
    });
  } finally { await st.close(); }
});

test('a number that Bolna does not connect is not written down, and the assistants go back to where they were', async () => {
  const st = await standIn(); st.numbers = [num(5, { telephony_provider: 'exotel' })];
  try {
    await withEnv(st.live, async () => {
      const c = await open({ name: 'Unlucky Client' }), connect = () => env.post(`/api/admin/clients/${c.client.id}/phone`, { numberId: hex(5) }, ADMIN);
      st.fail['/inbound/setup'] = 500; const r = await connect();
      assert.equal(r.status, 502); assert.match(r.json.error, /Bolna could not be reached just now/); assert.doesNotMatch(r.text, /secret detail|test-key/);
      const rec = await db.get('clients', c.client.id), a = await clients.getAgent(c.client.id, 'receptionist');
      assert.deepEqual([rec.fromNumber ?? null, rec.phoneLine ?? null, rec.assistantsNeedUpdate ?? null], [null, null, null]);
      assert.equal(st.agents.get(a.engineAgentId).agent_config.tasks[0].tools_config.output.provider, 'plivo');
      st.fail = {};
      await env.patch(`/api/admin/clients/${c.client.id}`, { profile: { transferPhone: '01415000005' } }, ADMIN);
      const loop = await connect(); assert.equal(loop.status, 400); assert.match(loop.json.error, /come straight back.*Unlucky Client/);
      st.fail['/phone-numbers/all'] = 401; assert.match((await env.get('/api/admin/phone-numbers', ADMIN)).json.error, /did not accept the API key/);
    });
  } finally { await st.close(); }
});

test('a receptionist that had to be made anew at Bolna gets the client\'s number again', async () => {
  const st = await standIn(); st.numbers = [num(6)];
  try {
    await withEnv(st.live, async () => {
      const c = await open({ name: 'Made Anew' }), id = async () => (await clients.getAgent(c.client.id, 'receptionist')).engineAgentId;
      assert.equal((await env.post(`/api/admin/clients/${c.client.id}/phone`, { numberId: hex(6) }, ADMIN)).status, 200);
      const before = await id(); assert.equal(st.numbers[0].agent_id, before);
      st.agents.delete(before); st.fail['/inbound/setup'] = 500; // deleted in the Bolna dashboard, and Bolna stumbles on top
      const first = await clients.provisionAgents(c.client.id, { force: true });
      assert.equal(first.find((r) => r.key === 'receptionist').action, 'error', 'said, not passed over');
      st.fail = {}; assert.ok((await clients.provisionAgents(c.client.id)).every((r) => r.action !== 'error'));
      assert.notEqual(await id(), before); assert.equal(st.numbers[0].agent_id, await id());
      const sent = st.sent('/inbound/setup').length; await clients.provisionAgents(c.client.id, { force: true }); assert.equal(st.sent('/inbound/setup').length, sent, 'and only then');
    });
  } finally { await st.close(); }
});

test('in a dry run no number is connected and the answer says so', async () => {
  const c = await open({ name: 'Dry Client' });
  assert.match((await env.get('/api/admin/phone-numbers', ADMIN)).json.note, /dry run.*nothing was sent to Bolna/);
  const r = await env.post(`/api/admin/clients/${c.client.id}/phone`, { numberId: hex(1) }, ADMIN);
  assert.deepEqual([r.status, r.json.dryRun, r.json.connected], [200, true, false]); assert.match(r.json.note, /No number was connected/);
  assert.equal((await db.get('clients', c.client.id)).phoneLine ?? null, null);
  await db.patch('clients', c.client.id, { fromNumber: '+911415000008' });
  assert.match((await env.call('DELETE', `/api/admin/clients/${c.client.id}/phone`, { headers: ADMIN })).json.note, /still connected/);
  assert.equal((await db.get('clients', c.client.id)).fromNumber, '+911415000008');
});

test('a call tells Bolna the time zone of the office, not of the number called', async () => {
  const st = await standIn();
  try { await withEnv(st.live, async () => { await bolna.placeCall({ agentId: 'a', to: '+971501234567', vars: { customer_name: 'Asha' } }); assert.deepEqual(st.sent('/call')[0].body.user_data, { customer_name: 'Asha', timezone: 'Asia/Kolkata' }); }); }
  finally { await st.close(); }
});

// ---------------------------------------------------------------- after an update of the service
test('assistants made by an earlier version, or before a change of the voice or the model, are found and marked', async () => {
  const st = await standIn();
  try {
    await withEnv(st.live, async () => {
      const c = await open({ name: 'Earlier Version' }), behind = async () => (await clients.findOutdatedAssistants({ mark: false })).some((x) => x.id === c.client.id);
      assert.equal(await behind(), false, 'fresh ones are not behind');
      for (const change of [{ BOLNA_VOICE_ID: 'kavya' }, { BOLNA_LLM_MODEL: 'gpt-5.6-mini' }, { BOLNA_TRANSCRIBER_MODEL: 'saaras:v3' }, { BOLNA_TELEPHONY_PROVIDER: 'vobiz' }]) await withEnv(change, async () => assert.equal(await behind(), true, JSON.stringify(change)));
      assert.equal(await behind(), false);
      const a = await clients.getAgent(c.client.id, 'receptionist');
      await db.patch('agents', clients.agentDocId(c.client.id, 'receptionist'), { version: 'v4fingerprint' }); // what an earlier version sent
      await clients.findOutdatedAssistants();
      assert.deepEqual([(await db.get('clients', c.client.id)).assistantsNeedUpdateWhy, a.key], ['version', 'receptionist']);
    });
  } finally { await st.close(); }
});

test('two phone companies: a number no assistant can answer is refused, and a move that stops half-way is taken back', async () => {
  const st = await standIn(); st.numbers = [num(1, { telephony_provider: 'vonage' }), num(2, { telephony_provider: 'Vobiz' }), num(3, { telephony_provider: 'exotel' }), num(4, { telephony_provider: 'vobiz', phone_number: '+911401234567' })];
  try {
    await withEnv(st.live, async () => {
      const c = await open({ name: 'Two Companies' }), on = (i) => env.post(`/api/admin/clients/${c.client.id}/phone`, { numberId: hex(i) }, ADMIN);
      const lines = async () => new Set(await Promise.all((await clients.listAgents(c.client.id)).map(async (a) => st.agents.get(a.engineAgentId).agent_config.tasks[0].tools_config.input.provider)));
      const no = await on(1);
      assert.equal(no.status, 400); assert.match(no.json.error, /\+911415000001 is with another phone company \(vonage\).*Plivo, Vobiz, Exotel or Twilio.*Choose another number/);
      const sales = await on(4); assert.equal(sales.status, 400); assert.match(sales.json.error, /140 series.*nobody can ring it.*number for sales calls/); assert.equal((await env.patch(`/api/admin/clients/${c.client.id}`, { salesNumber: '1401234567' }, ADMIN)).status, 200);
      const shown = (await env.get('/api/admin/phone-numbers', ADMIN)).json.numbers.find((x) => x.number === '+911401234567'); assert.equal(shown.client.id, c.client.id, 'the list says whose sales number it is');
      assert.equal(st.sent('/inbound/setup').length, 0);
      let left = 3; st.refuse = (b) => b.agent_config.tasks[0].tools_config.input.provider === 'exotel' && left-- <= 0;
      const half = await on(3); assert.equal(half.status, 502); assert.match(half.json.error, /could not be prepared for \+911415000003, so it was not connected/);
      st.refuse = null;
      assert.deepEqual([...await lines()], ['plivo'], 'none is left behind on the other company');
      assert.deepEqual([(await db.get('clients', c.client.id)).phoneLine ?? null, (await db.get('clients', c.client.id)).assistantsNeedUpdate ?? null], [null, null]);
      assert.equal((await on(2)).status, 200); assert.deepEqual([...await lines()], ['vobiz'], 'however the name of the company is written');
    });
  } finally { await st.close(); }
});

test('a number let go while the receptionist is being made anew stays let go', async () => {
  const st = await standIn(); st.numbers = [num(4)];
  try {
    await withEnv(st.live, async () => {
      const c = await open({ name: 'Let Go' }); assert.equal((await env.post(`/api/admin/clients/${c.client.id}/phone`, { numberId: hex(4) }, ADMIN)).status, 200);
      st.agents.delete((await clients.getAgent(c.client.id, 'receptionist')).engineAgentId); // deleted in the Bolna dashboard
      const reached = new Promise((r) => { st.pause = () => { r(); return new Promise((go) => { st.resume = go; }); }; });
      const run = clients.provisionAgents(c.client.id, { force: true }); await reached; st.pause = null;
      assert.equal((await env.call('DELETE', `/api/admin/clients/${c.client.id}/phone`, { headers: ADMIN })).status, 200);
      st.resume(); await run;
      const rec = await db.get('clients', c.client.id);
      assert.deepEqual([rec.phoneLine, rec.fromNumber, st.numbers[0].agent_id], [null, null, null]);
    });
  } finally { await st.close(); }
});

test('an answer that is not a list of numbers is a fault, not "there is no number"', async () => {
  const st = await standIn(); st.numbers = [num(7)];
  try {
    await withEnv(st.live, async () => {
      const c = await open({ name: 'Garbled' }); await env.post(`/api/admin/clients/${c.client.id}/phone`, { numberId: hex(7) }, ADMIN);
      for (const odd of ['<html>back soon</html>', null, { items: null }]) {
        st.numbers = odd;
        const list = await env.get('/api/admin/phone-numbers', ADMIN); assert.equal(list.status, 502, JSON.stringify(odd)); assert.match(list.json.error, /could not be reached just now/);
        assert.equal((await env.call('DELETE', `/api/admin/clients/${c.client.id}/phone`, { headers: ADMIN })).status, 502, 'and nothing is taken off the record because of it');
      }
      assert.equal((await db.get('clients', c.client.id)).phoneLine.number, '+911415000007');
      st.numbers = []; assert.match((await env.get('/api/admin/phone-numbers', ADMIN)).json.note, /There is no phone number in the Bolna account yet/);
    });
  } finally { await st.close(); }
});

test('the number an assistant answers counts for hand-over and for the list, whatever number its calls go out from', async () => {
  const st = await standIn(); st.numbers = [num(9)];
  try {
    await withEnv(st.live, async () => {
      const first = await open({ name: 'Calls From It' }), c = await open({ name: 'Answers It' });
      assert.equal((await env.post(`/api/admin/clients/${c.client.id}/phone`, { numberId: hex(9) }, ADMIN)).status, 200);
      await env.patch(`/api/admin/clients/${c.client.id}`, { fromNumber: '01415000098' }, ADMIN);
      const loop = await env.patch('/api/v1/me/profile', { transferPhone: '01415000009' }, c.h); assert.equal(loop.status, 400); assert.match(loop.json.error, /come straight back/);
      await env.patch(`/api/admin/clients/${first.client.id}`, { fromNumber: '01415000009' }, ADMIN);
      assert.equal((await env.get('/api/admin/phone-numbers', ADMIN)).json.numbers[0].client.name, 'Answers It');
    });
  } finally { await st.close(); }
});

test('a price or a list of documents is never shortened unseen: what does not fit is refused, and says which one', async () => {
  const c = await open({ name: 'Long Facts' }), save = (p) => env.patch('/api/v1/me/profile', p, c.h), before = (await env.get('/api/v1/me', c.h)).json.client.profile;
  const fee = 'Rs 9,000 to Rs 18,000 before GST, plus government fees of Rs 5,000 to Rs 15,000'; // 79 characters
  for (const [p, why] of [
    [{ prices: [{ item: 'Private limited company', price: fee }] }, /The price of "Private limited company" is 79 characters long and 60 fit\. Shorten it, or move part of it to the note, and save again\. Nothing was saved\./],
    [{ prices: [{ item: 'ITR filing', price: '999', note: `${'x'.repeat(190)} plus the government fee` }] }, /The note on the price of "ITR filing" is 214 characters long and 200 fit/],
    [{ documents: [{ for: 'Company registration', list: 'PAN, '.repeat(120) }] }, /The list of documents for "Company registration" is \d+ characters long and 500 fit/],
    [{ faqs: [{ q: 'Refunds?', a: 'y'.repeat(501) }] }, /The answer to "Refunds\?" is 501 characters long and 500 fit/],
    [{ services: Array.from({ length: 31 }, (_, i) => `Service ${i}`) }, /That is 31 services, and an assistant can hold 30/],
    [{ languages: 'a,b,c,d,e,f,g,h,i' }, /That is 9 languages, and an assistant can hold 8/],
  ]) { const r = await save(p); assert.equal(r.status, 400, JSON.stringify(p).slice(0, 60)); assert.match(r.json.error, why); }
  assert.deepEqual((await env.get('/api/v1/me', c.h)).json.client.profile, before);
  const ok = await save({ prices: [{ item: 'GSTR-1 | GSTR-3B', price: '60 '.repeat(20), note: 'n'.repeat(200) }] });
  assert.equal(ok.status, 200, ok.text); assert.equal(ok.json.client.profile.prices[0].item, 'GSTR-1 / GSTR-3B', 'the form divides a line at "|", so the parts hold none');
});

test('the portal is told when the voice is the same for every business, so that it does not offer a choice that does nothing', async () => {
  const c = await open(), shared = async () => (await env.get('/api/v1/me', c.h)).json.sharedVoice;
  assert.equal(await shared(), false);
  await withEnv({ BOLNA_VOICE_ID: 'kavya' }, async () => { assert.equal(await shared(), true); assert.doesNotMatch((await env.get('/api/v1/me', c.h)).text, /kavya/); });
  await env.patch(`/api/admin/clients/${c.client.id}`, { engine: 'elevenlabs' }, ADMIN); assert.equal(await shared(), true);
});

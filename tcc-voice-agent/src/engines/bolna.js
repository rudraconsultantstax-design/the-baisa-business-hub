// Bolna engine (India-native: Sarvam Hindi/Hinglish voices, Plivo/Exotel +91 numbers).
//   POST /v2/agent  create      PUT /v2/agent/:id  update      POST /call  outbound      GET /executions/:id
//   GET /dispositions/?agent_id=   POST /dispositions/bulk   PUT /dispositions/:id   what is read off each finished call
//   GET /recordings/call/:id  what was said, as sound (needs the key as well, since 30 November 2026)
//   GET /user/me  the account      GET /phone-numbers/all   POST /inbound/setup   POST /inbound/unlink  its numbers
// Auth: Authorization: Bearer <BOLNA_API_KEY>
import { cfg, isDryRun } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { hmac, safeEqual, normalizePhone, isValidE164 } from '../util/ids.js';

const SARVAM_LANG = { hinglish: 'hi', hindi: 'hi', english: 'en' };

export const isDry = () => isDryRun(cfg.bolnaKey);
const api = (method, path, body, opts = {}) => httpJson(cfg.bolnaBase + path, { method, body, label: 'bolna', headers: { Authorization: `Bearer ${cfg.bolnaKey}` }, ...opts });
const SCREEN = { timeoutMs: 8000, retries: 1 }; // somebody is looking at a screen and waiting for the answer

// Per-tenant webhook token: a leaked URL for one client/agent cannot be replayed against another.
export const webhookToken = (clientId, agentKey) => (cfg.webhookSecret ? hmac(cfg.webhookSecret, `${clientId}:${agentKey}`).slice(0, 40) : '');
export function webhookUrl(clientId, agentKey) {
  const t = webhookToken(clientId, agentKey);
  return `${cfg.publicBaseUrl}/webhooks/bolna?client_id=${encodeURIComponent(clientId)}&agent=${encodeURIComponent(agentKey)}${t ? `&token=${t}` : ''}`;
}

// Bolna sends temperature 0.1 when none is given, and every GPT-5 model answers anything but 1 with an error: the
// assistant would be created and then say nothing on its first call.
const temperature = (model) => (/gpt-5/i.test(model) ? 1 : 0.2);

// What the listening side is told: the kind of call, and the words to expect (the business's name, the trade's own).
// Only saaras:v4 reads the words, at most 50 of up to 64 characters, and it refuses a list that is over the limit.
// A comma ends a word and a colon would be read as its weight.
function hearing(spec) {
  const model = cfg.bolnaTranscriber;
  if (!/^saaras:/.test(model)) return {};
  const words = [...new Set((spec.keywords || []).map((w) => String(w).replace(/[,:]+/g, ' ').replace(/\s+/g, ' ').trim()).filter((w) => w && w.length <= 64))].slice(0, 50);
  return { ...(spec.context ? { context: spec.context } : {}), ...(model === 'saaras:v4' && words.length ? { keywords: words.join(', ') } : {}) };
}

// Handing the call to a person. The name is the one Bolna's own description of the request uses, and `param` is
// text, not an object, for the same reason. %(call_sid)s is filled in by Bolna during the call.
export const TRANSFER_TOOL = 'transfer_call_support';
const transferTool = ({ phone, hours }, english) => ({
  tools: [{
    key: 'transfer_call', name: TRANSFER_TOOL,
    description: `Connects the caller to a person of the team. Use it only when the caller asks to speak to a person or there is an emergency, and only during these hours, India time: ${hours}.`,
    pre_call_message: english ? 'One moment, please stay on the line.' : 'जी, एक moment, line पर बने रहिए।', // left out, Bolna says an English sentence of its own
    parameters: { type: 'object', properties: { call_sid: { type: 'string', description: 'unique call id' } }, required: ['call_sid'] },
  }],
  tools_params: { [TRANSFER_TOOL]: { method: 'POST', url: null, api_token: null, param: JSON.stringify({ call_transfer_number: phone, call_sid: '%(call_sid)s' }) } },
});

// Looking into the diary and booking in it, during the call (routes/tools.js). What the caller's phone and the call are
// called is filled in by Bolna; the rest the AI fills in from what was said. "One moment" is said by Bolna itself while
// it waits, so the line is not silent.
export const FREE_TOOL = 'find_free_times', BOOK_TOOL = 'book_appointment';
export const toolToken = (clientId, agentKey) => (cfg.webhookSecret ? hmac(cfg.webhookSecret, `tools:${clientId}:${agentKey}`).slice(0, 40) : '');
const text = (description) => ({ type: 'string', description });
const WAIT_A_MOMENT = { hi: 'जी, एक moment, मैं देख कर बताती हूँ।', he: 'जी, एक moment, मैं देख कर बताता हूँ।', en: 'One moment, let me check.' };
const BOOKING = { hi: 'जी, एक moment।', en: 'One moment please.' };
function diaryTools({ clientId, agentKey, english, male }) {
  const SYSTEM = { call_sid: text('unique call id'), from_number: text('phone number that started the call'), to_number: text('phone number that received the call') };
  const defs = {
    [FREE_TOOL]: { path: 'free-times', say: english ? WAIT_A_MOMENT.en : male ? WAIT_A_MOMENT.he : WAIT_A_MOMENT.hi,
      description: 'Looks into the diary and gives back free times for an appointment. Use it as soon as the person has said which day suits them, before any time is named. Use it again for another day.',
      ask: { date: text('The day, as YYYY-MM-DD. Work it out from today\'s date. Leave it empty when any day suits.'), time_of_day: text('morning, afternoon or evening, or a time as HH:MM in 24-hour time, when the person named one. Otherwise empty.') } },
    [BOOK_TOOL]: { path: 'book', say: english ? BOOKING.en : BOOKING.hi,
      description: 'Books the appointment. Use it only after the person has agreed to the day, the time and the name you repeated to them. Only when the answer says "booked": true is it booked.',
      ask: { date: text('The day, as YYYY-MM-DD.'), time: text('The start, as HH:MM in 24-hour time, one of the free times.'), name: text('The name of the person who will come, in English letters.'), reason: text('What it is about, in a few words of English. Empty when the person did not say.'), agreed: text('What the person answered when you repeated the day, the time and the name and asked whether to book it. Empty when you have not asked yet.') }, system: SYSTEM },
  };
  const token = `Bearer ${toolToken(clientId, agentKey)}`, tools = [], tools_params = {};
  for (const [name, d] of Object.entries(defs)) {
    const properties = { ...d.ask, ...d.system }, required = Object.keys(properties); // all of them: a blank in `param` that the AI left out would break the request
    tools.push({ key: 'custom_task', name, description: d.description, pre_call_message: d.say, parameters: { type: 'object', properties, required } });
    tools_params[name] = { method: 'POST', url: `${cfg.publicBaseUrl}/tools/${encodeURIComponent(clientId)}/${encodeURIComponent(agentKey)}/${d.path}`, api_token: token, headers: { 'Content-Type': 'application/json' }, param: JSON.stringify(Object.fromEntries(required.map((k) => [k, `%(${k})s`]))) };
  }
  return { tools, tools_params };
}
function apiTools(spec, clientId) {
  const sets = [spec.transfer && transferTool(spec.transfer, spec.language === 'english'), spec.diary && toolToken(clientId, spec.key) && diaryTools({ clientId, agentKey: spec.key, english: spec.language === 'english', male: spec.voice.gender === 'male' })].filter(Boolean);
  return sets.length ? { api_tools: { tools: sets.flatMap((s) => s.tools), tools_params: Object.assign({}, ...sets.map((s) => s.tools_params)) } } : {};
}

// The phone companies an assistant can be put on. A client's own number decides, because the assistant and the number
// have to be with the same one; without one it is BOLNA_TELEPHONY_PROVIDER.
export const LINES = ['plivo', 'vobiz', 'exotel', 'twilio'];
export const lineOf = (provider) => (LINES.includes(provider) ? provider : cfg.telephony);

// When Bolna's own AI may hang up. Without this the line stays open after the goodbye until 15 seconds of silence have
// passed, all of them paid for, and somebody who asked for no more calls would be asked whether they are still there.
const OVER = `The conversation is over only when one of these has happened:
1. The assistant has said goodbye at the end of the talk (for example "धन्यवाद, आपका दिन शुभ हो", "thank you, goodbye") and the other person has answered, said nothing, or said only "ok", "ठीक है", "धन्यवाद" or "bye".
2. The person asked not to be called again and the assistant has confirmed that it will not happen.
3. The person said it is a wrong number, or that they cannot talk now, and the assistant has said goodbye.
"नमस्ते" at the start is a greeting, not a goodbye. It is not over while the person is still asking or answering something, while the assistant waits for an answer, or when the person only said "ok" or "हाँ" in the middle of the conversation. When in doubt, it is not over.`;
// Said by Bolna itself after a silence, in the language it thinks it has heard. A phone's own "please stay on the line"
// or a "thanks" is enough for it to think of English, so a Hindi assistant asks in Hindi either way.
const stillThere = (lang) => ({ hi: 'जी, क्या आप line पर हैं?', en: lang === 'en' ? 'Are you still there?' : 'Hello, क्या आप line पर हैं?' });

// Only fields that Bolna lists for creating an assistant are sent (its page "Create agent", v2), and one that its
// answers show but the page does not: check_user_online_message.
export function buildBody(spec, { clientId }) {
  const lang = SARVAM_LANG[spec.language] || 'hi';
  const line = { provider: lineOf(spec.telephony), format: 'wav' };
  return {
    agent_config: {
      agent_name: spec.name,
      agent_welcome_message: spec.welcome,
      webhook_url: webhookUrl(clientId, spec.key),
      call_summary_enabled: true, // off by default at Bolna: without it a call arrives with no summary
      agent_type: 'other',
      tasks: [{
        task_type: 'conversation',
        toolchain: { execution: 'sequential', pipelines: [['transcriber', 'llm', 'synthesizer']] },
        tools_config: {
          llm_agent: { agent_type: 'simple_llm_agent', agent_flow_type: 'streaming', llm_config: { provider: cfg.llmProvider, model: cfg.llmModel, max_tokens: 150, temperature: temperature(cfg.llmModel) } },
          // Sarvam = best Hindi/Hinglish. The voice needs its display name as well as its id, and both belong to one model.
          synthesizer: { provider: 'sarvam', provider_config: { voice: spec.voice.name, voice_id: spec.voice.id, model: cfg.bolnaVoiceModel, language: lang }, stream: true, buffer_size: 200, audio_format: 'wav' },
          // No sampling_rate or encoding: Bolna takes them from the phone line. 500 ms of silence end a turn: with
          // less, somebody who stops to think of a date is cut off.
          transcriber: { provider: 'sarvam', model: cfg.bolnaTranscriber, language: lang, stream: true, endpointing: 500, ...hearing(spec) },
          input: line,
          output: line,
          ...apiTools(spec, clientId),
        },
        task_config: {
          call_terminate: spec.terminate || 120,
          // Somebody looking for a paper goes quiet: after 8 seconds the assistant asks whether they are still there,
          // and only after 15 does it hang up.
          check_if_user_online: true, trigger_user_online_message_after: 8, hangup_after_silence: 15, check_user_online_message: stillThere(lang),
          hangup_after_LLMCall: true, call_cancellation_prompt: OVER,
          incremental_delay: 400, // Bolna's own advice is 400 to 500 ms; left out, the real service puts in 900 and every reply comes late
          number_of_words_for_interruption: 2, // a "haan" or a cough does not stop the assistant in mid-sentence
          noise_cancellation_level: 85, // shops and streets are loud
          voicemail: spec.category !== 'inbound', // a machine that picks up our call is not talked to; a caller is never taken for one
        },
      }],
    },
    agent_prompts: { task_1: { system_prompt: spec.systemPrompt } },
  };
}

// Bolna answers questions about a finished call only when they have been set up for the assistant ("Extractions";
// "dispositions" in its API). Without them extracted_data comes empty and nobody asks its AI the one question that
// matters most: did this person ask not to be called again? All questions sit in one category, which Bolna reads in
// one pass per call. No minimum call length is set on it: a call that ends with "stop calling me" is a short one.
export const EXTRACTION_CATEGORY = 'Call result';
export const extractions = (spec) => (spec.questions || []).map((q) => ({
  name: q.key, question: q.ask,
  ...(q.kind === 'choice'
    ? { is_subjective: false, is_objective: true, objective_options: q.options.map((o) => ({ value: o.value, condition: o.when })) }
    : { is_subjective: true, is_objective: false, subjective_type: 'text' }),
}));
const sameQuestion = (have, want) => have.question === want.question && !!have.is_objective === want.is_objective && !!have.is_subjective === want.is_subjective
  && JSON.stringify((have.objective_options || []).map((o) => [o.value, o.condition])) === JSON.stringify((want.objective_options || []).map((o) => [o.value, o.condition]));
// Adds what is missing and corrects what differs, in every copy should a question be there twice. Questions the
// owner added in Bolna's dashboard are left alone. Called after createAgent and updateAgent, once the assistant's id
// is on record. -> null, or what went wrong. It does not throw: the assistant itself is in place, and a 404 from here
// must not read as "this assistant does not exist".
export async function finishAgent(agentId, spec) {
  const want = extractions(spec);
  if (!want.length || isDry() || String(agentId).startsWith('dry-')) return null;
  try {
    const got = await api('GET', `/dispositions/?agent_id=${encodeURIComponent(agentId)}`);
    const have = (Array.isArray(got) ? got : got?.dispositions || []).filter((d) => d?.category === EXTRACTION_CATEGORY);
    const missing = [];
    for (const w of want) {
      const copies = have.filter((d) => d.name === w.name);
      if (!copies.length) missing.push({ ...w, category: EXTRACTION_CATEGORY });
      for (const h of copies) if (!sameQuestion(h, w)) await api('PUT', `/dispositions/${encodeURIComponent(h.id)}`, { agent_id: agentId, ...w });
    }
    if (missing.length) await api('POST', '/dispositions/bulk', { agent_id: agentId, dispositions: missing });
    return null;
  } catch (e) {
    return `the assistant is on Bolna, but the questions it answers after each call could not be set up (${e.message}). Update the assistants again.`;
  }
}

export async function createAgent(spec, ctx) {
  if (isDry()) return { agentId: `dry-bolna-${ctx.clientId}-${spec.key}`, dryRun: true };
  const r = await api('POST', '/v2/agent', buildBody(spec, ctx));
  if (!r.agent_id) throw new Error('Bolna create agent: no agent_id in response');
  return { agentId: r.agent_id };
}
export async function updateAgent(agentId, spec, ctx) {
  if (isDry() || String(agentId).startsWith('dry-')) return { agentId, dryRun: true };
  await api('PUT', `/v2/agent/${encodeURIComponent(agentId)}`, buildBody(spec, ctx));
  return { agentId };
}

// POST /call is sent exactly once (the http helper never repeats a POST): a retry after a slow or 5xx answer
// would ring the same person a second time. No id in the answer means "cannot tell" — the caller records that.
export async function placeCall({ agentId, to, from, vars }) {
  if (isDry()) return { callId: `dry-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, status: 'queued', dryRun: true };
  const body = { agent_id: agentId, recipient_phone_number: to };
  if (from || cfg.bolnaFrom) body.from_phone_number = from || cfg.bolnaFrom;
  // The date and time Bolna gives the assistant follow the called number's country; the offices are all in India.
  body.user_data = { ...vars, timezone: 'Asia/Kolkata' };
  const r = await api('POST', '/call', body);
  return { callId: r.execution_id || r.run_id || r.id || null, status: r.status || 'queued' };
}

// ---- what was said, as sound ----
// Only from Bolna itself and by the call's own id: the key never goes to an address that came with a call.
export async function recording(call) {
  if (isDry() || !call.recordingUrl) return null;
  const leg = /\/recordings\/transfer\//.test(call.recordingUrl) ? 'transfer' : 'call';
  return fetch(`${cfg.bolnaBase}/recordings/${leg}/${encodeURIComponent(call.callId)}`, { headers: { Authorization: `Bearer ${cfg.bolnaKey}` }, signal: AbortSignal.timeout(60000) });
}

// ---- the account and its phone numbers ----
// What went wrong, for the person at the console. Never the raw answer: it can repeat what was sent.
export function bolnaProblem(e) {
  if (e?.status === 401 || e?.status === 403) return 'Bolna did not accept the API key. Copy the key again from the Bolna dashboard (Developers) into BOLNA_API_KEY and restart the service.';
  if (e?.status === 429) return 'Bolna is getting too many requests just now. Wait a minute and try again.';
  if (e?.status >= 400 && e.status < 500) return 'Bolna did not accept this request. Check in the Bolna dashboard that the number and the assistant are still there, then try again.';
  return 'Bolna could not be reached just now. Try again in a minute.';
}
const DRY = () => (cfg.bolnaKey ? 'This is a dry run (DRY_RUN is on), so Bolna was not asked.' : 'No Bolna key is set yet (BOLNA_API_KEY), so there is no account to look at.');
const dollars = (cents) => { const n = asNumber(cents); return n === null ? null : Math.round(n) / 100; };
const asNumber = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

// -> { ok, balanceUsd, maxCalls, error }: is the key good, what is left in the wallet (US dollars) and how many calls
// can run at the same time (a trial account: 2). It never throws. Bolna counts money in US cents: a wallet of 251.305
// is shown as $2.51 on its own dashboard, whatever its description of this request says.
export async function account() {
  if (isDry()) return { ok: false, dryRun: true, balanceUsd: null, maxCalls: null, error: DRY() };
  try {
    const me = await api('GET', '/user/me', undefined, SCREEN);
    return { ok: true, balanceUsd: dollars(me?.wallet), maxCalls: asNumber(me?.concurrency?.max), error: null };
  } catch (e) { return { ok: false, balanceUsd: null, maxCalls: null, error: bolnaProblem(e) }; }
}

// The phone numbers of the account. WhatsApp numbers are in the same list and are left out: no phone call reaches them.
export async function listNumbers() {
  if (isDry()) return [];
  const got = await api('GET', '/phone-numbers/all', undefined, SCREEN), list = Array.isArray(got) ? got : got?.items ?? got?.data;
  // A maintenance page is no empty account: read as one, it would tell people to buy a number they have.
  if (!Array.isArray(list)) throw new Error('bolna: the answer is not a list of phone numbers');
  const company = (n) => String(n.telephony_provider || '').trim().toLowerCase() || null;
  return list.filter((n) => n?.id && n.phone_number && company(n) !== 'whatsapp')
    .map((n) => { const number = normalizePhone(n.phone_number); return { id: String(n.id), number: isValidE164(number) ? number : String(n.phone_number), provider: company(n), agentId: n.agent_id || null, price: n.price || null, renewsAt: n.renewal_at || null }; });
}
// The list gives an id as 32 letters and digits, the two requests below want the same id with its dashes.
const uuid = (id) => (/^[0-9a-f]{32}$/i.test(id) ? String(id).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : String(id));
// From now on the assistant answers calls to this number (attach), or nobody does (detach).
export async function attachNumber({ agentId, phoneNumberId }) {
  if (isDry() || String(agentId).startsWith('dry-')) return { dryRun: true };
  await api('POST', '/inbound/setup', { agent_id: agentId, phone_number_id: uuid(phoneNumberId) });
  return { ok: true };
}
export async function detachNumber({ phoneNumberId }) {
  if (isDry()) return { dryRun: true };
  await api('POST', '/inbound/unlink', { phone_number_id: uuid(phoneNumberId) });
  return { ok: true };
}

export const getExecution = (id) => api('GET', `/executions/${encodeURIComponent(id)}`);

// Final statuses that mean the call did not happen. "call-disconnected" is NOT one of them: Bolna sends it when
// the line drops at the end of an ordinary call, shortly before "completed" — treating it as a failure made
// campaigns ring people again who had just finished talking.
const FAILED = new Set(['busy', 'no-answer', 'failed', 'canceled', 'cancelled', 'error', 'balance-low', 'stopped']);

// -> normalized event, or { unauthorized:true }
export function parseWebhook({ body, query }) {
  const clientId = String(query.client_id || 'tcc');
  const agentKey = String(query.agent || '');
  if (cfg.webhookSecret) {
    const t = String(query.token || '');
    const bound = safeEqual(t, webhookToken(clientId, agentKey));
    const legacy = clientId === 'tcc' && safeEqual(t, cfg.webhookSecret); // single-tenant installs from v1.x
    if (!bound && !legacy) return { unauthorized: true };
  } else if (!cfg.allowInsecureDev) return { unauthorized: true }; // fail closed: no secret, no webhooks

  const b = body || {};
  const td = b.telephony_data || {};
  const status = String(b.status || 'unknown').toLowerCase();
  const kind = status === 'completed' ? 'completed' : FAILED.has(status) ? 'failed' : 'ignored';
  const inbound = td.call_type === 'inbound' || td.call_type === 'incoming';
  return {
    engine: 'bolna', kind, status, clientId, agentKey,
    callId: String(b.id || b.execution_id || ''),
    callSid: td.provider_call_id ? String(td.provider_call_id) : null, // the phone company's own id: what the assistant had during the call (routes/tools.js)
    engineAgentId: b.agent_id || null,
    direction: inbound ? 'inbound' : (td.call_type ? 'outbound' : null),
    seconds: Number(b.conversation_duration || td.duration || 0) || 0,
    fromNumber: td.from_number || null, toNumber: td.to_number || b.user_number || null,
    recordingUrl: td.recording_url || null,
    transcript: typeof b.transcript === 'string' ? b.transcript : '',
    summary: b.summary || null,
    extracted: b.extracted_data && typeof b.extracted_data === 'object' ? b.extracted_data : null,
    costEstimate: b.total_cost ?? null,
    failureReason: kind === 'failed' ? (td.hangup_reason || status) : null,
    vars: b.context_details?.recipient_data || null,
  };
}

// ElevenLabs Agents engine (premium multilingual voices; web demo link; Twilio / SIP-trunk / Exotel telephony).
//   POST  /v1/convai/agents/create          PATCH /v1/convai/agents/:id
//   POST  /v1/convai/{twilio|sip-trunk|exotel}/outbound-call
// Auth: xi-api-key.  Post-call webhooks are workspace-level and HMAC-signed:
//   ElevenLabs-Signature: t=<unix>,v0=<hex hmac-sha256(secret, "<t>.<rawBody>")>
import { cfg, isDryRun, envStr } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { hmac, safeEqual } from '../util/ids.js';

const LANG = { hinglish: 'hi', hindi: 'hi', english: 'en' };
const PATH = { twilio: 'twilio', sip: 'sip-trunk', 'sip-trunk': 'sip-trunk', exotel: 'exotel' };

export const isDry = () => isDryRun(cfg.elevenKey);
const api = (method, path, body, opts = {}) => httpJson(cfg.elevenBase + path, { method, body, label: 'elevenlabs', headers: { 'xi-api-key': cfg.elevenKey }, ...opts });

// Our templates use {var}; ElevenLabs dynamic variables are {{var}}.
export const toDynamic = (s) => String(s ?? '').replace(/\{([a-z_][a-z0-9_]*)\}/gi, '{{$1}}');
export const webhookUrl = () => `${cfg.publicBaseUrl}/webhooks/elevenlabs`;

export function buildBody(spec) {
  const language = LANG[spec.language] || 'hi';
  const tts = {};
  if (cfg.elevenVoiceId) tts.voice_id = cfg.elevenVoiceId;
  if (language !== 'en') tts.model_id = envStr('ELEVENLABS_TTS_MODEL', 'eleven_flash_v2_5').trim(); // non-English needs a multilingual model
  // The same questions Bolna is asked (verticals/questions.js); here the possible answers are part of the description.
  const describe = (q) => (q.kind === 'choice' ? `${q.ask} Answer with exactly one word. ${q.options.map((o) => `"${o.value}": ${o.when}.`).join(' ')}` : q.ask);
  const data_collection = Object.fromEntries((spec.questions || []).slice(0, 25).map((q) => [q.key, { type: 'string', description: describe(q) }]));
  return {
    name: spec.name,
    conversation_config: {
      agent: { first_message: toDynamic(spec.welcome), language, prompt: { prompt: toDynamic(spec.systemPrompt), timezone: 'Asia/Kolkata' } }, // with a time zone the engine adds the date and time to the script
      ...(Object.keys(tts).length ? { tts } : {}),
      conversation: { max_duration_seconds: spec.terminate || 120 },
    },
    platform_settings: { data_collection },
    tags: ['tcc-voice', spec.vertical, spec.category].filter(Boolean),
  };
}

export async function createAgent(spec, ctx) {
  if (isDry()) return { agentId: `dry-eleven-${ctx.clientId}-${spec.key}`, dryRun: true };
  const r = await api('POST', '/v1/convai/agents/create', buildBody(spec));
  if (!r.agent_id) throw new Error('ElevenLabs create agent: no agent_id in response');
  return { agentId: r.agent_id };
}
export async function updateAgent(agentId, spec) {
  if (isDry() || String(agentId).startsWith('dry-')) return { agentId, dryRun: true };
  await api('PATCH', `/v1/convai/agents/${encodeURIComponent(agentId)}`, buildBody(spec), { idempotent: true }); // the same settings twice change nothing
  return { agentId };
}

// The outbound-call POST is sent exactly once (the http helper never repeats a POST).
// Errors marked notDialled are certain refusals: nothing rang.
export async function placeCall({ agentId, to, vars, phoneNumberId, telephony }) {
  if (isDry()) return { callId: `dry-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, status: 'queued', dryRun: true };
  const pn = phoneNumberId || cfg.elevenPhoneNumberId;
  if (!pn) throw Object.assign(new Error('ELEVENLABS_PHONE_NUMBER_ID is not set — import a phone number in ElevenLabs first'), { notDialled: true });
  const seg = PATH[telephony || cfg.elevenTelephony] || 'twilio';
  const r = await api('POST', `/v1/convai/${seg}/outbound-call`, {
    agent_id: agentId, agent_phone_number_id: pn, to_number: to,
    conversation_initiation_client_data: { dynamic_variables: vars || {} },
  });
  if (r.success === false) throw Object.assign(new Error(`ElevenLabs outbound call rejected: ${r.message || 'unknown'}`), { notDialled: true });
  // The post-call webhook names a call by its conversation id and by nothing else, so that is the only id a
  // dial record may be stored under. A telephony id (callSid / sip_call_id) would never be matched: the call
  // would stay "queued" for ever and a campaign would ring the person again. Without a conversation id the
  // call may still have started, so it is handed back as "cannot tell" with the telephony id for the log.
  return { callId: r.conversation_id || null, ref: r.callSid || r.sip_call_id || null, status: 'queued' };
}

export function verifySignature(rawBody, header, secret, nowMs = Date.now()) {
  if (!header || !secret) return false;
  const parts = String(header).split(',').map((s) => s.trim());
  const t = parts.find((p) => p.startsWith('t='))?.slice(2);
  const v0 = parts.find((p) => p.startsWith('v0='))?.slice(3);
  if (!t || !v0) return false;
  if (Number(t) * 1000 < nowMs - 30 * 60 * 1000) return false; // replay window
  return safeEqual(v0, hmac(secret, `${t}.${rawBody}`));
}

const flatten = (dc) => {
  if (!dc || typeof dc !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(dc)) {
    const val = v && typeof v === 'object' && 'value' in v ? v.value : v;
    if (val !== null && val !== undefined && val !== '') out[k] = val;
  }
  return Object.keys(out).length ? out : null;
};

export function parseWebhook({ body, rawBody, headers }) {
  if (cfg.elevenWebhookSecret) {
    if (!verifySignature(rawBody || '', headers['elevenlabs-signature'], cfg.elevenWebhookSecret)) return { unauthorized: true };
  } else if (!cfg.allowInsecureDev) return { unauthorized: true }; // fail closed: no secret, no webhooks

  const type = body?.type;
  const d = body?.data || {};
  const pc = d.metadata?.phone_call || null;
  const vars = d.conversation_initiation_client_data?.dynamic_variables || null;
  const base = {
    engine: 'elevenlabs', callId: String(d.conversation_id || ''), engineAgentId: d.agent_id || null,
    clientId: vars?.tcc_client_id || null, agentKey: vars?.tcc_agent_key || null, vars,
  };
  if (type === 'post_call_transcription') {
    const turns = Array.isArray(d.transcript) ? d.transcript : [];
    return {
      ...base, kind: 'completed', status: d.status || 'done',
      direction: pc?.direction || (pc ? 'outbound' : 'web'),
      seconds: Number(d.metadata?.call_duration_secs || 0) || 0,
      fromNumber: pc ? (pc.direction === 'inbound' ? pc.external_number : pc.agent_number) : null,
      toNumber: pc ? (pc.direction === 'inbound' ? pc.agent_number : pc.external_number) : null,
      recordingUrl: null, // audio is fetched on demand: GET /v1/convai/conversations/:id/audio
      // One line per turn. A turn that itself contains a line break is flattened, otherwise its second line
      // loses the "user:" label and the customer's words drop out of opt-out and outcome detection.
      transcript: turns.filter((t) => t?.message).map((t) => `${t.role === 'agent' ? 'assistant' : 'user'}: ${String(t.message).replace(/\s*[\r\n]+\s*/g, ' ').trim()}`).join('\n'),
      summary: d.analysis?.transcript_summary || null,
      extracted: flatten(d.analysis?.data_collection_results),
      costEstimate: null, failureReason: null,
    };
  }
  if (type === 'call_initiation_failure') {
    const mb = d.metadata?.body || {};
    return { ...base, kind: 'failed', status: 'failed', direction: 'outbound', seconds: 0,
      fromNumber: mb.from_number || mb.From || null, toNumber: mb.to_number || mb.To || null,
      recordingUrl: null, transcript: '', summary: null, extracted: null, costEstimate: null,
      failureReason: d.failure_reason || 'unknown' };
  }
  return { ...base, kind: 'ignored', status: type || 'unknown' };
}

// What was said, as sound.
export async function recording(call) {
  if (isDry()) return null;
  return fetch(`${cfg.elevenBase}/v1/convai/conversations/${encodeURIComponent(call.callId)}/audio`, { headers: { 'xi-api-key': cfg.elevenKey }, signal: AbortSignal.timeout(60000) });
}

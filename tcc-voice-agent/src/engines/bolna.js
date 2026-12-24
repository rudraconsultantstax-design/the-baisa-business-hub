// Bolna engine (India-native: Sarvam Hindi/Hinglish voices, Plivo/Exotel +91 numbers).
//   POST /v2/agent  create      PUT /v2/agent/:id  update      POST /call  outbound      GET /executions/:id
//   GET /dispositions/?agent_id=   POST /dispositions/bulk   PUT /dispositions/:id   what is read off each finished call
// Auth: Authorization: Bearer <BOLNA_API_KEY>
import { cfg, isDryRun, envStr } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { hmac, safeEqual } from '../util/ids.js';

const SARVAM_LANG = { hinglish: 'hi', hindi: 'hi', english: 'en' };

export const isDry = () => isDryRun(cfg.bolnaKey);
const api = (method, path, body) => httpJson(cfg.bolnaBase + path, { method, body, label: 'bolna', headers: { Authorization: `Bearer ${cfg.bolnaKey}` } });

// Per-tenant webhook token: a leaked URL for one client/agent cannot be replayed against another.
export const webhookToken = (clientId, agentKey) => (cfg.webhookSecret ? hmac(cfg.webhookSecret, `${clientId}:${agentKey}`).slice(0, 40) : '');
export function webhookUrl(clientId, agentKey) {
  const t = webhookToken(clientId, agentKey);
  return `${cfg.publicBaseUrl}/webhooks/bolna?client_id=${encodeURIComponent(clientId)}&agent=${encodeURIComponent(agentKey)}${t ? `&token=${t}` : ''}`;
}

export function buildBody(spec, { clientId }) {
  const lang = SARVAM_LANG[spec.language] || 'hi';
  const tel = cfg.telephony;
  return {
    agent_config: {
      agent_name: spec.name,
      agent_welcome_message: spec.welcome,
      webhook_url: webhookUrl(clientId, spec.key),
      call_summary_enabled: true, // off by default at Bolna: without it a call arrives with no summary
      agent_type: 'other',
      telephony_provider: tel,
      tasks: [{
        task_type: 'conversation',
        toolchain: { execution: 'sequential', pipelines: [['transcriber', 'llm', 'synthesizer']] },
        tools_config: {
          llm_agent: { agent_type: 'simple_llm_agent', agent_flow_type: 'streaming', llm_config: { provider: cfg.llmProvider, model: cfg.llmModel, max_tokens: 150, temperature: 0.2 } },
          // Sarvam = best Hindi/Hinglish. The Sarvam key lives in Bolna's Providers vault (BYOK).
          synthesizer: { provider: 'sarvam', provider_config: { voice_id: envStr('BOLNA_VOICE_ID', 'anushka').trim(), model: 'bulbul:v3', language: lang }, stream: true, buffer_size: 250, audio_format: 'wav' },
          transcriber: { provider: 'sarvam', model: 'saaras:v3', language: lang, stream: true, encoding: 'linear16', sampling_rate: 16000, endpointing: 250 },
          input: { provider: tel, format: 'wav' },
          output: { provider: tel, format: 'wav' },
        },
        task_config: { call_terminate: spec.terminate || 120, hangup_after_silence: 10 },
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
  if (vars && Object.keys(vars).length) body.user_data = vars;
  const r = await api('POST', '/call', body);
  return { callId: r.execution_id || r.run_id || r.id || null, status: r.status || 'queued' };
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

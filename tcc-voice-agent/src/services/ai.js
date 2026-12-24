// The AI model behind the practice call (services/practice.js): one small client for every service that speaks
// the common "chat completions" format. A key is enough: how it begins says whose it is, so the owner pastes one
// value and is done. AI_URL and AI_MODEL are there for anything else that speaks the same format.
//
// This has nothing to do with DRY_RUN: no phone rings and nobody is written to, so it also works in test mode.
// What is said on a practice call is never logged here, not even when something goes wrong.
import { cfg } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { log } from '../util/log.js';

const SERVICES = [
  { key: /^(?:AIza|AQ)/, url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: 'gemini-3.5-flash-lite' }, // Google AI Studio
  { key: /^gsk_/, url: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-120b' }, // Groq
  { key: /^sk-/, url: 'https://api.openai.com/v1/chat/completions', model: 'gpt-5.4-mini' }, // OpenAI
];
const TIMEOUT_MS = 12000; // the person is waiting on a live call; after this a "try again" is better than silence

// `message` is for whoever runs the server, `forClient` for a business that cannot change the settings.
export class AiError extends Error {
  constructor(code, message, forClient = message) { super(message); this.code = code; this.forClient = forClient; }
}
const ASK_US = 'Practice calls are not working at the moment because of a setting on our side. Please ask us to check it.';

// -> { ready, url, model, why }. The key itself is never part of an answer.
export function aiSetup() {
  const known = SERVICES.find((s) => s.key.test(cfg.aiKey));
  const url = cfg.aiUrl || known?.url || '', model = cfg.aiModel || known?.model || '';
  let web = false; try { web = /^https?:$/.test(new URL(url).protocol); } catch { /* not an address */ }
  const why = !cfg.aiKey ? 'Practice calls need a free AI key, and none is set yet. Put it in AI_KEY in the server settings and restart.'
    : !url ? 'The key in AI_KEY is not one this service knows. Google keys begin with AIza or AQ, Groq keys with gsk_, OpenAI keys with sk-. For any other service, set AI_URL and AI_MODEL as well.'
      : !web ? 'AI_URL in the server settings is not a complete web address. It must begin with https:// and end in /chat/completions, or be left empty.'
        : !model ? 'AI_URL is set, but AI_MODEL is not. Put the name of the model to use in AI_MODEL in the server settings.' : null;
  return { ready: !why, url, model, why };
}

// What went wrong, as a sentence somebody on a call can act on.
export function explain(e, model = '') {
  const s = e?.status;
  // Google answers a wrong key with 400 "API key not valid", the others with 401 or 403.
  if (s === 401 || s === 403 || (s === 400 && /api[ _-]?key/i.test(JSON.stringify(e.body ?? '')))) return new AiError('AI_KEY', 'The AI service did not accept the key. Check AI_KEY in the server settings: it may be incomplete, or it was replaced or switched off.', ASK_US);
  // An account without credit gets the same 429 as a busy moment (OpenAI) or a 402. Waiting does not help there.
  if (s === 402 || (s === 429 && /insufficient_quota/.test(JSON.stringify(e.body ?? '')))) return new AiError('AI_CREDIT', 'The account behind AI_KEY has no credit left at the AI service. Add credit there, or put a free key from Google or Groq in AI_KEY.', ASK_US);
  if (s === 429) return new AiError('AI_BUSY', 'The free AI allowance is used up for now. Try again in a minute. If that does not help, it is used up for today and comes back tomorrow.');
  if (s === 404) return new AiError('AI_MODEL', `The AI service does not know the model "${model}" or the address. Check AI_MODEL and AI_URL in the server settings, or leave both empty.`, ASK_US);
  if (s >= 400 && s < 500) return new AiError('AI_REFUSED', `The AI service refused the request (${s}). Check AI_MODEL and AI_URL in the server settings, or leave both empty.`, ASK_US);
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return new AiError('AI_TIMEOUT', 'The AI took too long to answer. Try again.');
  return new AiError('AI_DOWN', 'The AI service could not be reached just now. Try again in a minute.');
}
const unusable = () => new AiError('AI_UNUSABLE', 'The AI gave no usable answer. Try again.');

// The first complete { ... } in a text: models like to put a fence or a sentence around it.
function firstObject(text) {
  const from = text.indexOf('{');
  for (let i = from, depth = 0, quoted = false; from >= 0 && i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false; continue; }
    if (c === '"') quoted = true; else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(text.slice(from, i + 1)); } catch { return null; } }
  }
  return null;
}

// Asks the model once (and once more if the service was busy or did not answer). -> its text, or with `json` an object.
export async function chat({ messages, json = false, maxTokens = 150, temperature = 0.2 }) {
  const ai = aiSetup();
  if (!ai.ready) throw new AiError('AI_OFF', ai.why, ASK_US);
  const gpt5 = /(?:^|\/)gpt-5/.test(ai.model);
  // These models think before they answer, and the thinking counts towards the limit: without room for it a short
  // limit is used up before the first word. The limit is a ceiling, so the room costs nothing when it is not used.
  const thinks = gpt5 || /gpt-oss|gemini-(?:2\.5|[3-9])/.test(ai.model);
  const room = maxTokens + (thinks ? 600 : 0);
  const plain = { model: ai.model, messages, ...(gpt5 ? { max_completion_tokens: room, temperature: 1 } : { max_tokens: room, temperature }) }; // GPT-5 models refuse any other temperature
  const extras = { ...(json ? { response_format: { type: 'json_object' } } : {}), ...(thinks ? { reasoning_effort: 'low' } : {}) };
  // Asking the same question twice is harmless, so the POST may be repeated.
  const post = (body) => httpJson(ai.url, { method: 'POST', idempotent: true, retries: 1, timeoutMs: TIMEOUT_MS, label: 'ai', headers: { Authorization: `Bearer ${cfg.aiKey}` }, body });
  let r;
  try {
    r = await post({ ...plain, ...extras }).catch((e) => {
      // A service that does not know one of the extras says 400. The question works without them.
      if (e?.status === 400 && Object.keys(extras).length && explain(e).code !== 'AI_KEY') return post(plain);
      throw e;
    });
  } catch (e) {
    const known = explain(e, ai.model);
    log.warn('ai', 'no answer from the AI service', { code: known.code, status: e?.status });
    throw known;
  }
  const c = r?.choices?.[0]?.message?.content;
  const text = (Array.isArray(c) ? c.map((p) => p?.text || '').join('') : String(c ?? '')).replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!json) { if (!text) throw unusable(); return text; }
  const o = firstObject(text);
  if (!o) throw unusable();
  return o;
}

// fetch with a hard timeout, and bounded retries on 429 / 5xx / network errors — but only where sending
// the same request twice is harmless. GET, HEAD, PUT and DELETE are repeated by nature. A POST or PATCH
// is sent ONCE unless the caller passes idempotent: true, because a repeated POST can place a second
// phone call, send a second WhatsApp message or create a second payment link.
import { aside } from './scope.js';
export class HttpError extends Error {
  constructor(message, { status, body } = {}) { super(message); this.status = status; this.body = body; }
}

const REPEATABLE = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']);
// The connection was never made, so the other side cannot have acted on the request.
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
export const neverSent = (e) => NOT_SENT.has(e?.cause?.code) || NOT_SENT.has(e?.code);
const hostOf = (url) => { try { return new URL(url).host; } catch { return 'unknown-host'; } };

export async function httpJson(url, { method = 'GET', headers = {}, body, timeoutMs = 20000, retries = 2, idempotent, label = 'http', redirect = 'follow' } = {}) {
  if (aside() && label !== 'ai') throw new HttpError(`${label}: the example portal reaches no other service`, { status: 403 });
  const verb = String(method).toUpperCase();
  const tries = (idempotent ?? REPEATABLE.has(verb)) ? Math.max(0, Number(retries) || 0) : 0;
  let lastErr;
  for (let attempt = 0; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, {
        method: verb,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
        signal: AbortSignal.timeout(timeoutMs), redirect,
      });
      const text = await res.text();
      let json; try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
      if (res.ok) return json;
      // The message names the host only. Paths and query strings carry secrets (Slack and client webhook
      // links, OAuth refresh tokens) and a reply can echo them back, so neither goes into a log line.
      // The parsed reply stays on err.body for callers that need it.
      const err = new HttpError(`${label} ${verb} ${hostOf(url)} -> ${res.status}`, { status: res.status, body: json });
      if (res.status !== 429 && res.status < 500) throw err; // caller error — retrying will not help
      lastErr = err;
    } catch (e) {
      if (e instanceof HttpError && e.status && e.status !== 429 && e.status < 500) throw e;
      lastErr = e;
    }
    if (attempt < tries) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
  }
  throw lastErr;
}

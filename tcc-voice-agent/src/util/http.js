// fetch with a hard timeout and bounded retries on 429 / 5xx / network errors.
export class HttpError extends Error {
  constructor(message, { status, body } = {}) { super(message); this.status = status; this.body = body; }
}

export async function httpJson(url, { method = 'GET', headers = {}, body, timeoutMs = 20000, retries = 2, label = 'http', redirect = 'follow' } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
        signal: AbortSignal.timeout(timeoutMs), redirect,
      });
      const text = await res.text();
      let json; try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
      if (res.ok) return json;
      const err = new HttpError(`${label} ${method} ${new URL(url).pathname} -> ${res.status}: ${text.slice(0, 300)}`, { status: res.status, body: json });
      if (res.status !== 429 && res.status < 500) throw err; // caller error — retrying will not help
      lastErr = err;
    } catch (e) {
      if (e instanceof HttpError && e.status && e.status !== 429 && e.status < 500) throw e;
      lastErr = e;
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
  }
  throw lastErr;
}

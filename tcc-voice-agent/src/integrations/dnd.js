// NCPR / DND scrub adapter. Every telecom operator / DLT vendor exposes a different API, so this
// calls ONE configurable HTTP endpoint (yours or your vendor's):
//   POST DND_SCRUB_URL  { "numbers": ["+9198..."] }   Authorization: Bearer DND_SCRUB_KEY
// and understands any of these answers:
//   { "blocked": ["+9198..."] }                             the numbers that are on the register
//   { "results": { "+9198...": { "dnd": true|false } } }    (or true|false directly per number)
//   { "dnd": true|false }                                   for a single number
// Returns 'clear' | 'dnd' | 'unconfigured'. Throws when the service is configured but unreachable or
// answers in a shape that is not understood, so the caller can fail closed (hold the sales call).
import { cfg } from '../config/env.js';
import { httpJson } from '../util/http.js';
import { normalizePhone } from '../util/ids.js';

export async function scrub(number) {
  if (!cfg.dndScrubUrl) return 'unconfigured';
  const r = await httpJson(cfg.dndScrubUrl, {
    method: 'POST', label: 'dnd', timeoutMs: 8000, retries: 1, idempotent: true, // a look-up: asking twice changes nothing
    headers: cfg.dndScrubKey ? { Authorization: `Bearer ${cfg.dndScrubKey}` } : {},
    body: { numbers: [number] },
  });
  if (Array.isArray(r?.blocked)) return r.blocked.some((n) => normalizePhone(typeof n === 'object' ? n?.number : n) === number) ? 'dnd' : 'clear';
  const one = r?.results?.[number];
  const hit = typeof one === 'boolean' ? { dnd: one } : (one ?? r);
  if (typeof hit?.dnd !== 'boolean') throw new Error('DND scrub: unexpected response shape');
  return hit.dnd ? 'dnd' : 'clear';
}

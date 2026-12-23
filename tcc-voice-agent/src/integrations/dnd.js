// NCPR / DND scrub adapter. Every telecom operator / DLT vendor exposes a different API, so this
// calls ONE configurable HTTP endpoint (yours or your vendor's):
//   POST DND_SCRUB_URL  { "numbers": ["+9198..."] }   Authorization: Bearer DND_SCRUB_KEY
//   -> { "results": { "+9198...": { "dnd": true|false } } }   (or { "dnd": bool } for a single number)
// Returns 'clear' | 'dnd' | 'unconfigured'. Throws when the service is configured but unreachable,
// so the caller can fail closed.
import { cfg } from '../config/env.js';
import { httpJson } from '../util/http.js';

export async function scrub(number) {
  if (!cfg.dndScrubUrl) return 'unconfigured';
  const r = await httpJson(cfg.dndScrubUrl, {
    method: 'POST', label: 'dnd', timeoutMs: 8000, retries: 1,
    headers: cfg.dndScrubKey ? { Authorization: `Bearer ${cfg.dndScrubKey}` } : {},
    body: { numbers: [number] },
  });
  const hit = r?.results?.[number] ?? r;
  if (typeof hit?.dnd !== 'boolean') throw new Error('DND scrub: unexpected response shape');
  return hit.dnd ? 'dnd' : 'clear';
}

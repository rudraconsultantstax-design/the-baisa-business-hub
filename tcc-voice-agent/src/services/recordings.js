// The recording of a call. It stays at the voice engine, which hands it out only for our key: so it is fetched when
// somebody presses "Listen" and passed straight on. Nothing of it is stored here.
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { cfg } from '../config/env.js';
import { getEngine } from '../engines/index.js';

const MAX_BYTES = 100 * 1024 * 1024;
// After the retention period, or an erase request, the link is gone and so is our way to the sound.
export const hasRecording = (c) => !!c && c.status === 'completed' && !c.purged && !c.dryRun && (c.engine === 'elevenlabs' ? Number(c.seconds) > 0 : !!c.recordingUrl);
// The address people and their software are given: ours, opened with the same key as everything else. The engine's own
// would ask them for the key of the voice engine, which nobody but the reseller has.
export const recordingAddress = (c) => (hasRecording(c) ? `${cfg.publicBaseUrl}/api/v1/calls/${encodeURIComponent(c.engine)}/${encodeURIComponent(c.callId)}/recording` : null);
export const withRecording = (c) => (c && (c.recordingUrl || c.engine === 'elevenlabs') ? { ...c, recordingUrl: recordingAddress(c) } : c);

const GONE = 'There is no recording of this call, or the voice service no longer has it.';
const LATER = 'The recording could not be fetched just now. Try again in a minute.';
export async function sendRecording(call, res) {
  const no = (status, error) => res.status(status).json({ ok: false, error });
  if (!hasRecording(call)) return no(404, GONE);
  let r; try { r = await getEngine(call.engine).recording?.(call); } catch { return no(502, LATER); }
  if (!r) return no(404, GONE);
  const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(), size = Number(r.headers.get('content-length'));
  // An error page is no sound, whatever its status says.
  if (!r.ok || !r.body || /^(text|application\/(json|xml|xhtml))/.test(type)) { await r.body?.cancel().catch(() => {}); return no(r.status === 404 || r.status === 410 ? 404 : 502, r.status === 404 || r.status === 410 ? GONE : LATER); }
  if (size > MAX_BYTES) { await r.body.cancel().catch(() => {}); return no(502, 'The recording is too large to be played here.'); }
  res.set({ 'Content-Type': /^audio\/[\w.+-]+$/.test(type) ? type : 'audio/wav', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline', ...(size > 0 ? { 'Content-Length': String(size) } : {}) });
  try { await pipeline(Readable.fromWeb(r.body), res); } catch { res.destroy(); } // the listener left, or the line broke: half a file must not look like a whole one
  return undefined;
}

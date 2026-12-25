import { db } from '../db/index.js';
import { newId } from '../util/ids.js';
// Append-only trail of privileged actions (DPDP accountability + client disputes).
export async function audit(actor, action, target, detail) {
  try { await db.put('audit', newId('aud'), { actor, action, target, detail: detail ?? null, at: new Date().toISOString() }); }
  catch (e) { console.error('[audit] failed', e.message); }
}

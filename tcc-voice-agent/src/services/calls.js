// The single outbound path. API calls, campaigns and the website "call me now" demo all go through
// placeCall(), so compliance screening can never be bypassed.
//
// Every refusal says who has to act before it goes away, in `scope`:
//   'account'  the business or the reseller (paused, limit reached, set-up unfinished)
//   'time'     nobody — it is outside calling hours, or calls still on the line hold the last minutes of a limit
//   'contact'  only this one number (do-not-call, no consent, daily limit, missing details, engine refused)
import { db } from '../db/index.js';
import { getEngine } from '../engines/index.js';
import { ARCHETYPES, buildAgentSpec, agentKeysFor, isPromotional, describeVars } from '../verticals/index.js';
import { asSpoken, hints } from '../verticals/say.js';
import { cfg } from '../config/env.js';
import { getAgent, provisionAgents, isSimulated } from './clients.js';
import * as compliance from './compliance.js';
import { HttpError, neverSent } from '../util/http.js';
import { newId } from '../util/ids.js';
import { log } from '../util/log.js';

export const callDocId = (engine, callId) => `${engine}:${callId}`;

const refuse = (status, scope, error, extra = {}) => ({ ok: false, status, scope, error, ...extra });
const blocked = (code, reason, retryable, scope = compliance.scopeOf(code)) => ({ ok: false, blocked: true, code, reason, retryable: !!retryable, scope });

export async function placeCall({ client, agentKey, to, vars = {}, consentRef = null, campaignId = null, contactId = null, attempt = 1, source = 'api', now = new Date() }) {
  if (!client) return blocked('UNKNOWN_CLIENT', 'Unknown client.', false);
  if (!ARCHETYPES[agentKey]) return refuse(400, 'account', `unknown agent "${agentKey}"`, { valid: Object.keys(ARCHETYPES) });
  if (!agentKeysFor(client).includes(agentKey)) return refuse(400, 'account', `agent "${agentKey}" is not enabled for this client`, { valid: agentKeysFor(client) });

  const screen = await compliance.screenOutbound({ client, agentKey, toNumber: to, consentRef, now });
  if (!screen.ok) return blocked(screen.code, screen.reason, screen.retryable, screen.scope);
  const number = screen.to;

  const engine = getEngine(client.engine);
  const live = !engine.isDry();
  // The header on file is only a note: what the phone company sees is the number a call leaves from. (Which number an
  // ElevenLabs call leaves from is set there and not known here.)
  const from = compliance.callsFrom(client, agentKey);
  if (live && client.engine === 'bolna' && cfg.requireDltForPromo && isPromotional(agentKey) && !compliance.isSalesNumber(from)) {
    return blocked('DLT_REQUIRED', `Sales calls have to leave from this client's own number of the 140 series. ${from ? 'The number connected now is an ordinary one' : 'No number is connected'}. Reminders and other service calls are not affected.`, false);
  }
  let agent = await getAgent(client.id, agentKey);
  // A simulated assistant is only ever created while calls are simulated. Once the engine is live, a missing or
  // simulated assistant (or one made on the other engine) means set-up is unfinished: say so, rather than quietly
  // creating an assistant on a paid account or sending the engine an id it has never heard of.
  if (!agent && !live) { await provisionAgents(client.id, { only: agentKey, actor: 'system' }); agent = await getAgent(client.id, agentKey); }
  // "Simulated" is read from the made-up id, as everywhere else: the stored flag is known to be wrong on some records.
  if (live && (!agent?.engineAgentId || isSimulated(agent) || (agent.engine && agent.engine !== client.engine))) {
    return refuse(409, 'account', 'This assistant has not been set up on the live calling service yet, so no call was placed. Finish its set-up, then try again.', { code: 'AGENT_NOT_LIVE' });
  }
  if (!agent?.engineAgentId) return refuse(409, 'account', `agent "${agentKey}" is not provisioned yet — run provisioning for client ${client.id}`);

  // Every variable the script references must be defined, or the engine would speak the raw placeholder —
  // and every blank the script cannot do without must be filled, or the person hears a broken sentence.
  const spec = buildAgentSpec(client, agentKey);
  const filled = Object.fromEntries(spec.vars.map((v) => [v, '']));
  for (const [k, v] of Object.entries(vars || {})) if (/^[a-z_][a-z0-9_]{0,40}$/i.test(k)) filled[k] = String(v ?? '').slice(0, 300);
  const missing = spec.required.filter((v) => !filled[v].trim());
  if (missing.length) {
    return refuse(400, 'contact', `This call was not placed because the script has blanks that were not filled in: ${describeVars(missing)}. Send a value for each one and try again.`, { code: 'MISSING_VARIABLES', missing });
  }
  const heard = spec.language === 'english' ? 'english' : 'hi';
  Object.assign(filled, hints(filled, heard, now), asSpoken(filled, heard)); // "16:00" and "Rs 1,499/-" in the form they are said
  filled.tcc_client_id = client.id; filled.tcc_agent_key = agentKey;

  // Take today's slot for this number before dialling; only one of two simultaneous attempts can win it.
  const slot = await compliance.reserveDialSlot({ clientId: client.id, to: number, now });
  if (!slot.ok) return blocked('FREQUENCY_CAP', `This number has already been called ${slot.used} time(s) today.`, true);
  // And, for an account with a minute limit, the minutes this call may use: requests that arrive at the same
  // moment each see the others' holds, so together they cannot run past the limit. A simulated call is on no
  // line and uses no minutes, so it holds none.
  const hold = live ? await compliance.holdMinutes({ client, agentKey, now }) : { ok: true, id: null };
  if (!hold.ok) { await compliance.releaseDialSlot(slot); return blocked(hold.code, hold.reason, hold.retryable, hold.scope); }
  // No call went out (certainly), or it is over: give back what was taken for it.
  const giveBack = async ({ slotToo = true } = {}) => { await compliance.releaseMinutes(hold); if (slotToo) await compliance.releaseDialSlot(slot); };

  const dial = {
    clientId: client.id, agentKey, engine: client.engine, to: number, customer: number, direction: 'outbound',
    source, campaignId, contactId, attempt, slot: slot.n, hold: hold.id,
    day: compliance.ist(now).day, month: compliance.ist(now).month, at: now.toISOString(),
  };
  // The engine may have dialled, but we cannot tell (timeout, 5xx, an answer with no call id). The slot is kept
  // and the attempt is written down, so today's limit still counts it and nobody is rung "again" by accident.
  const unconfirmed = async (ref = null) => {
    const callId = newId('unconfirmed');
    await db.put('calls', callDocId(client.engine, callId), { ...dial, callId, status: 'unknown', failureReason: 'dial_unconfirmed', engineRef: ref, dryRun: false, purged: false, endedAt: now.toISOString() });
    return refuse(502, 'contact', 'We could not confirm whether this call started, so it counts as one of today\'s calls to this number. Check the call list before trying this number again.', { code: 'DIAL_UNCONFIRMED', retryable: false, callId, engine: client.engine });
  };

  let r;
  try {
    r = await engine.placeCall({ agentId: agent.engineAgentId, to: number, from, vars: filled, phoneNumberId: client.enginePhoneNumberId });
  } catch (e) {
    // Certain refusals: the engine said no (4xx), was never reached, or the adapter stopped before sending.
    const certain = e?.notDialled === true || neverSent(e) || (e instanceof HttpError && e.status >= 400 && e.status < 500);
    const detail = e instanceof HttpError ? String(e.body?.message || e.body?.detail?.message || e.body?.detail || '').slice(0, 200) || undefined : undefined;
    log.error('calls', certain ? 'the engine refused the call' : 'no clear answer from the engine', { clientId: client.id, agentKey, error: e.message, detail });
    if (!certain) return unconfirmed(); // the slot and the minutes stay taken: the phone may be ringing
    await giveBack();
    return refuse(502, 'contact', 'The voice engine did not accept the call. Please try again in a minute.', { retryable: true });
  }
  if (!r?.callId) {
    log.error('calls', 'the engine accepted the call but gave no id to follow it by', { clientId: client.id, agentKey });
    return unconfirmed(r?.ref || null);
  }
  const callId = String(r.callId);

  // The call is on its way: now, and only now, a consent reference that came with a sales call is recorded.
  if (consentRef && isPromotional(agentKey)) {
    try { await compliance.noteConsentRef({ clientId: client.id, number, purpose: agentKey, source, ref: consentRef }); }
    catch (e) { log.error('calls', 'consent reference could not be recorded', { clientId: client.id, error: e.message }); }
  }

  // Whoever writes the call record second merges. An instant failure (wrong number, no balance) can reach the
  // webhook before this line runs; overwriting it with "queued" would hide the failure and hold the contact.
  if (r.dryRun) await giveBack({ slotToo: false }); // simulated after all: nothing is on a line
  const record = { ...dial, hold: r.dryRun ? null : hold.id, callId, dryRun: !!r.dryRun };
  const id = callDocId(client.engine, callId);
  let status = r.status || 'queued';
  if (!(await db.insert('calls', id, { ...record, status: 'queued', purged: false }))) {
    const seen = (await db.patch('calls', id, record)) || await db.put('calls', id, { ...record, status: 'queued', purged: false });
    status = seen.status || status;
    if (['failed', 'completed'].includes(seen.status)) await giveBack({ slotToo: false }); // its report beat us here: the call is already over
    if (seen.status === 'failed') {
      return refuse(502, 'contact', 'The call could not be connected. You can try this number again later.', { code: 'CALL_FAILED', retryable: true, callId, failureReason: seen.failureReason || null });
    }
  }
  return { ok: true, callId, execution_id: callId, status, agent: agentKey, client_id: client.id, engine: client.engine, dryRun: !!r.dryRun };
}

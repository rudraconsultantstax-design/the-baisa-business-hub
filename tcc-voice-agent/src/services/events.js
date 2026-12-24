// What happens when a call ends: log it, honour an opt-out, meter it, advance the campaign, capture the lead,
// follow up on WhatsApp, escalate hot leads, and tell the client's own systems.
//
// Engines repeat webhooks, and a repeat can arrive after a crash half-way through. So the order is fixed:
// the call log and the do-not-call entry are written first, the minutes are metered after, and the finished call
// log (status 'completed' with processedAt) is what marks a call as dealt with. Until then every step below is
// safe to run again: it either changes nothing the second time or leaves a mark on the call log (`steps`).
import { db } from '../db/index.js';
import { ARCHETYPES, buildAgentSpec } from '../verticals/index.js';
import { getClient, findAgentByEngineId } from './clients.js';
import * as compliance from './compliance.js';
import * as billing from './billing.js';
import { analyzeCall, pickName, userText } from './analysis.js';
import { getEngine } from '../engines/index.js';
import { callDocId } from './calls.js';
import { onCallResult, adoptLostDial } from './campaigns.js';
import { audit } from './audit.js';
import * as zoho from '../integrations/zoho.js';
import { sendTemplate } from '../integrations/interakt.js';
import { notifyTeam } from '../integrations/notify.js';
import { httpJson } from '../util/http.js';
import { resolvesPublic } from '../util/net.js';
import { inc } from '../util/metrics.js';
import { hmac, sha256, normalizePhone, newId } from '../util/ids.js';
import { log } from '../util/log.js';
import { envStr } from '../config/env.js';

const isMessage = (direction, outcome) => direction === 'inbound' && !['no_response', 'wrong_number', 'not_interested', 'opt_out'].includes(outcome);

// Signed push to the client's own endpoint:  X-TCC-Signature: sha256=<hmac(eventSecret, body)>
// `id` is the same every time the same event is sent again, so the receiver can drop a repeat.
const EVENT_TIMEOUT_MS = 5000;
export async function emitClientEvent(client, type, data, { id = newId('evt') } = {}) {
  if (!client?.webhookUrl) return { skipped: true };
  const body = JSON.stringify({ id, type, clientId: client.id, at: new Date().toISOString(), data });
  try {
    // The address was checked when it was saved; DNS can change, so it is checked again at the moment of sending.
    if (!(await resolvesPublic(client.webhookUrl))) { log.warn('events', 'client webhook skipped: not a public address', { clientId: client.id }); return { delivered: false, error: 'not a public address' }; }
    await httpJson(client.webhookUrl, { method: 'POST', idempotent: true, label: 'client-webhook', body, retries: 2, timeoutMs: EVENT_TIMEOUT_MS, redirect: 'manual', headers: { 'Content-Type': 'application/json', 'X-TCC-Signature': 'sha256=' + hmac(client.eventSecret || '', body) } });
    return { delivered: true };
  } catch (e) { log.warn('events', 'client webhook failed', { clientId: client.id, error: e.message }); return { delivered: false, error: e.message }; }
}

// A client's endpoint can be slow or down. That must never hold up our answer to the voice engine, which would
// then repeat its webhook: events are sent in the background, each with its own time limit.
const inFlight = new Set();
const MAX_IN_FLIGHT = 500;
export function queueClientEvent(client, type, data, opts) {
  if (!client?.webhookUrl) return null;
  if (inFlight.size >= MAX_IN_FLIGHT) { log.warn('events', 'client webhook dropped: too many still waiting to be delivered', { clientId: client.id, type }); return null; }
  const p = emitClientEvent(client, type, data, opts).finally(() => inFlight.delete(p));
  inFlight.add(p);
  return p;
}
// For shutdown and tests: wait until the events queued so far have been delivered or given up on.
export async function flushClientEvents(timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  while (inFlight.size && Date.now() < until) {
    let t;
    await Promise.race([Promise.allSettled([...inFlight]), new Promise((r) => { t = setTimeout(r, Math.max(1, until - Date.now())); })]);
    clearTimeout(t);
  }
  return { waiting: inFlight.size };
}
const eventId = (engine, callId, type) => 'evt_' + sha256(`${engine}:${callId}:${type}`).slice(0, 16);

const ENV_TEMPLATES = { welcome: 'INTERAKT_TPL_WELCOME', payment: 'INTERAKT_TPL_PAYMENT', gst: 'INTERAKT_TPL_GST' };
async function whatsappFor(client, templateKey) {
  if (!templateKey) return null;
  const name = client.whatsapp?.templates?.[templateKey] || (client.internal && ENV_TEMPLATES[templateKey] ? envStr(ENV_TEMPLATES[templateKey]).trim() : null);
  if (!name) return null;
  const secrets = (await db.get('client_secrets', client.id)) || {};
  if (!client.internal && !secrets.interaktKey) return null; // a client's WhatsApp goes out from the client's own WABA only
  return { name, apiKey: secrets.interaktKey };
}

// Incoming calls are answered by the voice engine for as long as the number points at the assistant: pausing or
// closing an account here does not stop them, and neither does a trial that has run out. Each such call is still
// logged and metered; the team is told, at most once a day per client, to detach the number at the voice engine.
async function inactiveInboundAlert(client, now) {
  let why = client.status === 'paused' ? 'is paused' : client.status === 'churned' ? 'is closed' : null;
  if (!why && client.status === 'trial') {
    const b = await compliance.minuteBudget(client, now);
    if (b.cap != null && b.used >= b.cap) why = 'has used up its free trial';
  }
  if (!why) return false;
  if (!(await db.insert('jobs', `inbound-inactive:${client.id}:${compliance.ist(now).day}`, { clientId: client.id, at: now.toISOString() }))) return false;
  await notifyTeam(`${client.name} ${why}, but its phone number is still taking incoming calls. They are answered and counted like any other call. To stop them, detach the number from the assistant at the voice engine. (This reminder is sent at most once a day.)`, { clientId: client.id });
  return true;
}

// Dealt with: the finished log carries processedAt. Logs written by earlier versions have neither that nor
// `steps`; they were metered before they were written, so they count as finished too.
const isFinished = (c) => c?.status === 'completed' && (!!c.processedAt || !c.steps);

// Engines sometimes deliver one webhook twice at the same moment, or a failure status and "completed" together.
// Reports about one call are handled one after the other, so the second sees what the first left behind.
const busy = new Map();
export async function processCallEvent(evt, { now = new Date() } = {}) {
  if (!evt || evt.kind === 'ignored') return { ok: true, ignored: evt?.status || 'unknown' };
  if (!evt.callId) return { ok: false, error: 'missing call id' };
  const id = callDocId(evt.engine, evt.callId);
  while (busy.has(id)) await busy.get(id).catch(() => {});
  const run = processOne(evt, id, now);
  busy.set(id, run);
  try { return await run; } finally { busy.delete(id); }
}

async function processOne(evt, id, now) {
  let placed = await db.get('calls', id);

  // Who does this call belong to? Trust, in this order: our own dial record; the assistant the engine says
  // took the call; and only then what the request itself claims. A claim that contradicts the first two is
  // refused, so one client's webhook link (or a caller-supplied variable) cannot bill another client.
  const byAgent = !placed && evt.engineAgentId ? await findAgentByEngineId(evt.engine, evt.engineAgentId) : null;
  const owner = placed ? { clientId: placed.clientId, agentKey: placed.agentKey } : byAgent ? { clientId: byAgent.clientId, agentKey: byAgent.key } : null;
  if (owner && evt.clientId && evt.clientId !== owner.clientId) {
    inc('webhooks_rejected_total', { engine: evt.engine, reason: 'owner_mismatch' });
    log.warn('events', 'call event refused: it names a client that does not own the call', { engine: evt.engine, claimed: evt.clientId });
    return { ok: false, error: 'call does not belong to this client' };
  }
  // ElevenLabs has one workspace-wide webhook, so its events carry no per-client proof of their own:
  // without a dial record or a known assistant there is nothing to attribute the minutes to.
  if (!owner && evt.engine === 'elevenlabs') return { ok: false, error: 'unknown assistant for this call' };
  const clientId = owner?.clientId || evt.clientId;
  let agentKey = owner?.agentKey || evt.agentKey;
  const client = clientId ? await getClient(clientId) : null;
  if (!client) return { ok: false, error: 'unknown client for this call' };
  if (!ARCHETYPES[agentKey]) agentKey = 'receptionist';
  const spec = buildAgentSpec(client, agentKey);

  // Which way the call went: our own dial record knows, then the engine, then the kind of assistant.
  const direction = placed?.direction || evt.direction || (spec.category === 'inbound' ? 'inbound' : 'outbound');
  // For calls we placed, our own dial record is the truth about who was called — an opt-out must
  // land on the number we actually dialed, whatever format or value the engine echoes back.
  const customer = normalizePhone((direction === 'inbound' ? evt.fromNumber : (placed?.to || evt.toNumber)) || evt.fromNumber || evt.toNumber || '');
  const ist = compliance.ist(now);
  // An outbound call we have no dial record for. If the dialer had just told a campaign contact with this number
  // "you are being rung" and nothing was written after that, the server stopped in the middle of that dial and this
  // is its call: the result goes to that contact, so the person is not rung a second time for the same attempt.
  // The same when the engine gave no clear answer to the dial and rang all the same: the row written for that
  // unconfirmed dial has by now become this call's dial record, with the day's slot and the minutes held for it.
  const lost = !placed && direction === 'outbound' && customer ? await adoptLostDial({ clientId, to: customer, agentKey, callId: evt.callId, engine: evt.engine }) : null;
  if (lost) placed = await db.get('calls', id);

  if (evt.kind === 'failed') {
    // Engines send a failure status and "completed" for one call, in either order. Once the call has connected,
    // a late "disconnected" or "failed" must not turn a metered conversation back into a failed call.
    if (placed?.status === 'completed') return { ok: true, ignored: 'already_completed' };
    const doc = {
      ...(placed || { clientId, agentKey, engine: evt.engine, callId: evt.callId, to: direction === 'inbound' ? null : customer, direction, day: ist.day, month: ist.month, at: now.toISOString(), ...lost }),
      customer: placed?.customer || customer, purged: false, status: 'failed', failureReason: evt.failureReason || 'unknown', endedAt: now.toISOString(),
    };
    await db.put('calls', id, doc);
    if (placed?.hold) await compliance.releaseMinutes({ id: placed.hold }); // the call is over and used no minutes: the ones held for it are free
    if (doc.contactId) await onCallResult({ contactId: doc.contactId, callId: evt.callId, attempt: doc.attempt, kind: 'failed', reason: doc.failureReason, now });
    return { ok: true, failed: true, reason: doc.failureReason };
  }

  // A repeat of a call that is dealt with changes nothing.
  if (isFinished(placed)) return { ok: true, duplicate: true, executionId: evt.callId };
  // Otherwise this is new, or a repeat of a call that was cut off half-way: carry on from the marks it left.
  const resumed = placed?.status === 'completed';
  const steps = { ...(resumed ? placed.steps : null) };

  // 1) Understand + log (audit trail for DPDP / disputes; purged after RETENTION_DAYS). The log keeps what the
  //    dial record already knew: who was called, for which campaign and contact, on which attempt.
  const a = analyzeCall({ transcript: evt.transcript, extracted: evt.extracted, summary: evt.summary, agentKey, seconds: evt.seconds });
  const name = pickName(evt.extracted, evt.vars?.customer_name || '');
  const message = isMessage(direction, a.outcome);
  const call = {
    ...(placed || { source: direction === 'inbound' ? 'inbound' : 'engine', attempt: 1, at: now.toISOString(), ...lost }), purged: false,
    clientId, agentKey, engine: evt.engine, callId: evt.callId, direction, customer, to: placed?.to || (direction === 'inbound' ? null : customer),
    status: 'completed', failureReason: null, seconds: Math.round(evt.seconds || 0), recordingUrl: evt.recordingUrl || null, transcript: evt.transcript || '',
    summary: a.summary, extracted: evt.extracted || null, name, outcome: a.outcome, score: a.score, sentiment: a.sentiment,
    needsHuman: a.needsHuman, rating: a.rating, costEstimate: evt.costEstimate ?? null,
    // The team's callback queue. Every real conversation on an inbound call is a message taken for the
    // business (the receptionist's phone-message slip); outbound calls join it only when they need a person.
    // followUpKind says what the person is waiting for: 'callback' (ring them), 'check' (they may have asked not
    // to be called: listen and decide), 'data_request' (they asked to see or delete their data), 'message'.
    followUp: placed?.followUp === 'done' ? 'done' : a.escalate || message ? 'open' : null,
    followUpReason: a.escalateReason || (message ? 'Message taken' : null),
    followUpKind: a.followUpKind || (message ? 'message' : null), optOutCheck: a.optOutUnsure || null, dataRequest: a.dataRequest || null,
    // What the engine's own AI said about being called again: 'yes', 'unsure', 'no', or 'none' when it did not answer
    // although the person spoke. The overview warns when it stops answering (services/stats.js).
    engineOptOut: !getEngine(evt.engine).isDry() && userText(evt.transcript || '').trim() ? compliance.engineOptOut(evt.extracted) || 'none' : null,
    day: placed?.day || ist.day, month: placed?.status === 'completed' ? placed.month : ist.month, endedAt: resumed ? placed.endedAt : now.toISOString(), steps,
  };
  await db.put('calls', id, call);
  const mark = async (step) => { steps[step] = now.toISOString(); await db.patch('calls', id, { steps }); };
  const result = { ok: true, executionId: evt.callId, agentKey, clientId, billed: true, customerCaptured: !!customer, outcome: a.outcome, score: a.score };
  if (resumed) result.resumed = true;

  // 2) Opt-out first of all: whatever goes wrong later, this number is not called again.
  //    It is written to the activity log like a block made by hand, with the number masked: the log is kept for good.
  if (a.optOut && customer) {
    await compliance.addSuppression(clientId, customer, 'opt_out_on_call');
    if (!steps.optOutLogged) { await audit('call', 'suppression.add', `${clientId}:${customer.slice(0, 6)}****`, { reason: 'opt_out_on_call', callId: String(evt.callId), engine: evt.engine }); await mark('optOutLogged'); }
  }

  // 3) Meter. One row per call: a repeat finds the row and does not bill twice.
  await billing.recordUsage({ engine: evt.engine, clientId, callId: evt.callId, seconds: evt.seconds, direction, agentKey, costEstimate: evt.costEstimate, now });
  // Only now are the minutes held for this call let go: they are on the meter. Letting go first would leave a
  // moment in which they look free, and a call placed in that moment could run past the limit.
  if (placed?.hold) await compliance.releaseMinutes({ id: placed.hold });

  // 4) The campaign contact gets its result before anything that talks to another service, so a slow CRM or a
  //    failed WhatsApp message can never leave a finished contact waiting to be rung again.
  if (call.contactId) await onCallResult({ contactId: call.contactId, callId: evt.callId, attempt: call.attempt, kind: 'completed', outcome: a.outcome, now });

  // A request to see or delete personal data is for a person to answer, whoever made it (also someone who opted
  // out in the same breath). The software deletes and sends nothing on the strength of a transcript.
  if (a.dataRequest) {
    if (!steps.dataAlert) {
      await notifyTeam(`${client.name}: ${customer || 'a caller'} asked on a call ${a.dataRequest === 'erase' ? 'for their personal data to be deleted' : 'what personal data is held about them'}. Nothing was deleted or sent automatically: a person has to answer this request. The call is on the follow-up list. [${agentKey}]`, { clientId, callId: evt.callId });
      await mark('dataAlert');
    }
    result.dataRequest = a.dataRequest;
  }
  // An account that should not be taking calls any more is still answered while its number points at the assistant.
  if (direction === 'inbound') await inactiveInboundAlert(client, now);

  if (a.optOut) {
    // No lead, no WhatsApp, no further attempts.
    if (!steps.alert) { await notifyTeam(`Opt-out captured for ${client.name}: ${customer || 'unknown number'}`, { clientId, callId: evt.callId }); await mark('alert'); }
    Object.assign(result, { optOut: true, suppressed: !!customer });
  } else {
    // 5) Lead capture: our own ledger (always) + the client's CRM. A repeat for the same call does not count twice.
    if (spec.createsLead && customer) {
      const leadId = `${clientId}:${customer}`;
      const prev = await db.get('leads', leadId);
      await db.put('leads', leadId, { clientId, number: customer, name: name || prev?.name || '', source: `voice:${agentKey}`, score: a.score, temperature: a.temperature, outcome: a.outcome, summary: a.summary, lastCallId: evt.callId, calls: (prev?.calls || 0) + (prev?.lastCallId === evt.callId ? 0 : 1), purged: false, createdAt: prev?.createdAt || now.toISOString(), at: now.toISOString() });
      result.lead = leadId;
      if (client.crm?.type === 'zoho' && !steps.crm) {
        try { const z = await zoho.upsertLead({ name: name || customer, phone: customer, intent: agentKey, source: `AI Voice (${agentKey})`, score: a.score, summary: a.summary, transcript: evt.transcript, recordingUrl: evt.recordingUrl }); result.crmLead = z.id; await mark('crm'); }
        catch (e) { log.error('events', 'zoho failed', { error: e.message }); result.leadError = e.message; }
      }
    }

    // 6) WhatsApp follow-up (approved template, from the right sender). The mark goes on the log before the
    //    message goes out: a customer may get no message after a crash, but never the same one twice.
    if (customer && !steps.whatsapp) {
      try {
        const tpl = await whatsappFor(client, spec.template);
        if (tpl) { await mark('whatsapp'); await sendTemplate({ phone: customer, templateName: tpl.name, bodyValues: [name || 'ji'], apiKey: tpl.apiKey }); result.whatsapp = tpl.name; }
      } catch (e) { log.error('events', 'whatsapp failed', { error: e.message }); result.whatsappError = e.message; }
    }

    // 7) Escalate hot leads / unhappy customers / requests for a human.
    if (a.callbackReason) {
      if (!steps.alert) { await notifyTeam(`${client.name}: callback needed for ${customer || 'caller'} — ${String(a.callbackReason).toLowerCase()} [${agentKey}]`, { clientId, callId: evt.callId, summary: a.summary }); await mark('alert'); }
    }
    // Not a clear "stop": the number is NOT blocked, and nobody is asked to ring back. Someone listens and decides.
    if (a.optOutUnsure) {
      if (!steps.checkAlert) {
        await notifyTeam(`${client.name}: please check the call with ${customer || 'a caller'}. ${a.optOutUnsure === 'stop' ? 'They may have asked not to be called again' : 'They asked not to be called at certain times'}. The number was not blocked${call.contactId ? ', and the campaign will not ring them again by itself' : ''}. Listen to the call; if they want no more calls, add the number to the do-not-call list. [${agentKey}]`, { clientId, callId: evt.callId, summary: a.summary });
        await mark('checkAlert');
      }
      result.optOutCheck = a.optOutUnsure;
    }
    if (a.escalate) result.escalated = true;
  }

  // 8) Done. From here a repeat of this webhook is a duplicate.
  await db.patch('calls', id, { processedAt: now.toISOString(), steps });

  // 9) Tell the client's own systems, in the background, and check the plan. Neither can undo a finished call.
  queueClientEvent(client, 'call.completed', { callId: evt.callId, agent: agentKey, direction, number: customer, seconds: call.seconds, outcome: a.outcome, score: a.score, sentiment: a.sentiment, needsHuman: a.needsHuman, rating: a.rating, summary: a.summary, extracted: a.fields, recordingUrl: call.recordingUrl, optOut: !!a.optOut }, { id: eventId(evt.engine, evt.callId, 'call.completed') });
  if (a.optOut) queueClientEvent(client, 'call.opt_out', { callId: evt.callId, number: customer }, { id: eventId(evt.engine, evt.callId, 'call.opt_out') });
  try { await billing.checkUsageAlerts(client, call.month); } catch (e) { log.error('events', 'usage alert failed', { clientId, error: e.message }); }
  return result;
}

// What happens when a call ends: meter it, log it, honour opt-outs, score it, sync it to the CRM,
// follow up on WhatsApp, escalate hot leads, advance the campaign, and tell the client's own systems.
import { db } from '../db/index.js';
import { ARCHETYPES, buildAgentSpec } from '../verticals/index.js';
import { getClient, findAgentByEngineId } from './clients.js';
import * as compliance from './compliance.js';
import * as billing from './billing.js';
import { analyzeCall, pickName } from './analysis.js';
import { callDocId } from './calls.js';
import { onCallResult } from './campaigns.js';
import * as zoho from '../integrations/zoho.js';
import { sendTemplate } from '../integrations/interakt.js';
import { notifyTeam } from '../integrations/notify.js';
import { httpJson } from '../util/http.js';
import { resolvesPublic } from '../util/net.js';
import { inc } from '../util/metrics.js';
import { hmac, normalizePhone, newId } from '../util/ids.js';
import { log } from '../util/log.js';

const isMessage = (direction, outcome) => direction === 'inbound' && !['no_response', 'wrong_number', 'not_interested', 'opt_out'].includes(outcome);

// Signed push to the client's own endpoint:  X-TCC-Signature: sha256=<hmac(eventSecret, body)>
export async function emitClientEvent(client, type, data) {
  if (!client?.webhookUrl) return { skipped: true };
  const body = JSON.stringify({ id: newId('evt'), type, clientId: client.id, at: new Date().toISOString(), data });
  try {
    // The address was checked when it was saved; DNS can change, so it is checked again at the moment of sending.
    if (!(await resolvesPublic(client.webhookUrl))) { log.warn('events', 'client webhook skipped: not a public address', { clientId: client.id }); return { delivered: false, error: 'not a public address' }; }
    await httpJson(client.webhookUrl, { method: 'POST', label: 'client-webhook', body, retries: 2, timeoutMs: 8000, redirect: 'manual', headers: { 'Content-Type': 'application/json', 'X-TCC-Signature': 'sha256=' + hmac(client.eventSecret || '', body) } });
    return { delivered: true };
  } catch (e) { log.warn('events', 'client webhook failed', { clientId: client.id, error: e.message }); return { delivered: false, error: e.message }; }
}

const ENV_TEMPLATES = { welcome: 'INTERAKT_TPL_WELCOME', payment: 'INTERAKT_TPL_PAYMENT', gst: 'INTERAKT_TPL_GST' };
async function whatsappFor(client, templateKey) {
  if (!templateKey) return null;
  const name = client.whatsapp?.templates?.[templateKey] || (client.internal ? process.env[ENV_TEMPLATES[templateKey]] : null);
  if (!name) return null;
  const secrets = (await db.get('client_secrets', client.id)) || {};
  if (!client.internal && !secrets.interaktKey) return null; // a client's WhatsApp goes out from the client's own WABA only
  return { name, apiKey: secrets.interaktKey };
}

export async function processCallEvent(evt, { now = new Date() } = {}) {
  if (!evt || evt.kind === 'ignored') return { ok: true, ignored: evt?.status || 'unknown' };
  if (!evt.callId) return { ok: false, error: 'missing call id' };

  const id = callDocId(evt.engine, evt.callId);
  const placed = await db.get('calls', id);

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

  if (evt.kind === 'failed') {
    const doc = { ...(placed || { clientId, agentKey, engine: evt.engine, callId: evt.callId, to: normalizePhone(evt.toNumber), direction: 'outbound', day: compliance.ist(now).day, month: compliance.ist(now).month, at: now.toISOString() }), purged: false, status: 'failed', failureReason: evt.failureReason || 'unknown', endedAt: now.toISOString() };
    await db.put('calls', id, doc);
    if (doc.contactId) await onCallResult({ contactId: doc.contactId, kind: 'failed', reason: doc.failureReason, now });
    return { ok: true, failed: true, reason: doc.failureReason };
  }

  const direction = evt.direction || (spec.category === 'inbound' ? 'inbound' : 'outbound');
  // For calls we placed, our own dial record is the truth about who was called — an opt-out must
  // land on the number we actually dialed, whatever format or value the engine echoes back.
  const customer = normalizePhone((direction === 'inbound' ? evt.fromNumber : (placed?.to || evt.toNumber)) || evt.fromNumber || evt.toNumber || '');

  // 1) Meter — idempotent: engines retry webhooks.
  const usage = await billing.recordUsage({ engine: evt.engine, clientId, callId: evt.callId, seconds: evt.seconds, direction, agentKey, costEstimate: evt.costEstimate, now });
  if (usage.duplicate) return { ok: true, duplicate: true, executionId: evt.callId };

  // 2) Understand + log (audit trail for DPDP / disputes; purged after RETENTION_DAYS).
  const a = analyzeCall({ transcript: evt.transcript, extracted: evt.extracted, summary: evt.summary, agentKey, seconds: evt.seconds });
  const name = pickName(evt.extracted, evt.vars?.customer_name || '');
  const call = {
    ...(placed || { source: direction === 'inbound' ? 'inbound' : 'engine', attempt: 1, at: now.toISOString() }), purged: false,
    clientId, agentKey, engine: evt.engine, callId: evt.callId, direction, customer, to: placed?.to || (direction === 'inbound' ? null : customer),
    status: 'completed', seconds: Math.round(evt.seconds || 0), recordingUrl: evt.recordingUrl || null, transcript: evt.transcript || '',
    summary: a.summary, extracted: evt.extracted || null, name, outcome: a.outcome, score: a.score, sentiment: a.sentiment,
    needsHuman: a.needsHuman, rating: a.rating, costEstimate: evt.costEstimate ?? null,
    // The team's callback queue. Every real conversation on an inbound call is a message taken for the
    // business (the receptionist's phone-message slip); outbound calls join it only when they need a person.
    followUp: a.escalate || isMessage(direction, a.outcome) ? 'open' : null,
    followUpReason: a.escalateReason || (isMessage(direction, a.outcome) ? 'Message taken' : null),
    day: placed?.day || compliance.ist(now).day, month: compliance.ist(now).month, endedAt: now.toISOString(),
  };
  await db.put('calls', id, call);
  const result = { ok: true, executionId: evt.callId, agentKey, clientId, billed: true, customerCaptured: !!customer, outcome: a.outcome, score: a.score };

  // 3) Opt-out: suppress and stop — no lead, no WhatsApp, no further attempts.
  if (a.optOut) {
    if (customer) await compliance.addSuppression(clientId, customer, 'opt_out_on_call');
    if (call.contactId) await onCallResult({ contactId: call.contactId, kind: 'completed', outcome: 'opt_out', now });
    await notifyTeam(`Opt-out captured for ${client.name}: ${customer || 'unknown number'}`, { clientId, callId: evt.callId });
    await emitClientEvent(client, 'call.opt_out', { callId: evt.callId, number: customer });
    return { ...result, optOut: true, suppressed: !!customer };
  }

  // 4) Lead capture: our own ledger (always) + the client's CRM.
  if (spec.createsLead && customer) {
    const leadId = `${clientId}:${customer}`;
    const prev = await db.get('leads', leadId);
    await db.put('leads', leadId, { clientId, number: customer, name: name || prev?.name || '', source: `voice:${agentKey}`, score: a.score, temperature: a.temperature, outcome: a.outcome, summary: a.summary, lastCallId: evt.callId, calls: (prev?.calls || 0) + 1, createdAt: prev?.createdAt || now.toISOString(), at: now.toISOString() });
    result.lead = leadId;
    if (client.crm?.type === 'zoho') {
      try { const z = await zoho.upsertLead({ name: name || customer, phone: customer, intent: agentKey, source: `AI Voice (${agentKey})`, score: a.score, summary: a.summary, transcript: evt.transcript, recordingUrl: evt.recordingUrl }); result.crmLead = z.id; }
      catch (e) { log.error('events', 'zoho failed', { error: e.message }); result.leadError = e.message; }
    }
  }

  // 5) WhatsApp follow-up (approved template, from the right sender).
  if (customer) {
    try {
      const tpl = await whatsappFor(client, spec.template);
      if (tpl) { await sendTemplate({ phone: customer, templateName: tpl.name, bodyValues: [name || 'ji'], apiKey: tpl.apiKey }); result.whatsapp = tpl.name; }
    } catch (e) { log.error('events', 'whatsapp failed', { error: e.message }); result.whatsappError = e.message; }
  }

  // 6) Escalate hot leads / unhappy customers / requests for a human.
  if (a.escalate) {
    await notifyTeam(`${client.name}: callback needed for ${customer || 'caller'} — ${String(a.escalateReason).toLowerCase()} [${agentKey}]`, { clientId, callId: evt.callId, summary: a.summary });
    result.escalated = true;
  }

  // 7) Campaign bookkeeping, client push, plan-usage alerts.
  if (call.contactId) await onCallResult({ contactId: call.contactId, kind: 'completed', outcome: a.outcome, now });
  await emitClientEvent(client, 'call.completed', { callId: evt.callId, agent: agentKey, direction, number: customer, seconds: call.seconds, outcome: a.outcome, score: a.score, sentiment: a.sentiment, needsHuman: a.needsHuman, rating: a.rating, summary: a.summary, extracted: a.fields, recordingUrl: call.recordingUrl });
  await billing.checkUsageAlerts(client, call.month);
  return result;
}

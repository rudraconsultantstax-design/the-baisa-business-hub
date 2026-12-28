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
import { analyzeCall, afterBooking, pickName, userText, told, namedTime } from './analysis.js';
import { callbackMoment } from '../util/clock.js';
import { claimBookings, bookedOnCall, settleBookings } from './diary.js';
import { bookingEvents, teamNews, tellBusiness, tellOfCaller } from './booking-news.js';
import { getEngine } from '../engines/index.js';
import { callDocId } from './calls.js';
import { onCallResult, adoptLostDial } from './campaigns.js';
import { audit } from './audit.js';
import * as zoho from '../integrations/zoho.js';
import { sendTemplate } from '../integrations/interakt.js';
import { notifyTeam } from '../integrations/notify.js';
import { dataRequestAlert, optOutAlert, checkAlert, followUpAlert, isMessage, discreet } from './alerts.js';
import { keepClientEvents, eventIdOf } from './outbox.js';
import { recordingAddress } from './recordings.js';
import { inc } from '../util/metrics.js';
import { normalizePhone } from '../util/ids.js';
import { log } from '../util/log.js';
import { dueLink } from './due-link.js';
import { cfg, envStr } from '../config/env.js';

// What the client's own systems are told goes through the outbox (services/outbox.js): written down first, sent in the
// background, tried again until it arrives. These three are used from here by the rest of the service.
export { emitClientEvent, queueClientEvent, flushClientEvents } from './outbox.js';
const consoleUrl = () => `${cfg.publicBaseUrl}/admin`;
// What the assistant was given for this call (invoice, amount, return, last date, and any further column of the list, an
// email address for example): the receiving software needs it to send the right paper.
const OURS = ['timezone', 'client_id', 'agent', 'agent_key', 'call_sid', 'from_number', 'to_number', 'recipient_phone_number', 'amount_hint', 'due_hint'];
const givenFor = (vars) => { const kept = Object.entries(vars || {}).filter(([k, v]) => !OURS.includes(k) && !/token|secret|key$/i.test(k) && String(v ?? '').trim()).slice(0, 30).map(([k, v]) => [k, String(v).slice(0, 300)]); return kept.length ? Object.fromEntries(kept) : null; };
// What "call.completed" says about a call. A practice call (services/practice.js) is described by the same lines, so
// the receiving software can be tried out with exactly what a real call will send it.
// Somebody who dialled a wrong number wants nothing from this business.
// And a call that was cut off says nothing new: it must not wipe what the person wanted an hour ago.
export const makesLead = (spec, a) => !!spec.createsLead && !a.optOut && !['wrong_number', 'no_response'].includes(a.outcome);
export const callFacts = ({ spec, a, callId, direction, number, name, seconds, followUp, isLead, recordingUrl = null, attempt = 1, campaignId = null, given = null, paymentLink = null }) => ({
  callId, agent: spec.key, agentLabel: spec.label, direction, number, name: name || null, seconds, outcome: a.outcome, score: a.score, temperature: a.temperature, sentiment: a.sentiment,
  needsHuman: a.needsHuman, followUp, isLead, rating: a.rating, summary: a.summary, extracted: a.fields, recordingUrl, optOut: !!a.optOut, attempt, campaignId, given, paymentLink, consoleUrl: consoleUrl(),
});

// What closes a sale is kept with the lead: the wish, the case, by when and what holds them back stay until a newer call
// says something else; when to ring and what was promised belong to the last call alone. A patient's or a borrower's words
// stay in the call.
const LEAD_FACTS = { intent: 'intent', details: 'details', neededBy: 'needed_by', objection: 'objection', callbackTime: 'callback_time', promised: 'to_send' }, OF_THIS_CALL = ['callbackTime', 'promised'];
const leadFacts = (client, a, prev) => (discreet(client) ? {} : Object.fromEntries(Object.entries(LEAD_FACTS).map(([k, f]) => [k, told(a.fields[f]) ? String(a.fields[f]).replace(/\s+/g, ' ').trim().slice(0, 240) : (!OF_THIS_CALL.includes(k) && prev?.[k]) || null])));

const ENV_TEMPLATES = { welcome: 'INTERAKT_TPL_WELCOME', payment: 'INTERAKT_TPL_PAYMENT', gst: 'INTERAKT_TPL_GST' };
export async function whatsappFor(client, templateKey) {
  // TCC customer messages are owned by n8n's Meta route, including on older profiles.
  if (client?.id === 'tcc' || !templateKey) return null;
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
  // The lines it has: a client can be rung on a WhatsApp number as well, or on that alone.
  const phone = client.phoneLine?.number || client.fromNumber, wa = client.whatsappLine?.number;
  const [lines, how] = !wa ? ['its phone number is', 'press "Disconnect" under "Phone number". A number that was attached at the voice service itself is detached there.']
    : phone ? [`its phone number and its WhatsApp number (${wa}) are`, 'press "Disconnect" beside each of the two numbers.'] : [`its WhatsApp number (${wa}) is`, 'press "Disconnect" beside the WhatsApp number.'];
  await notifyTeam(`${client.name} ${why}, but ${lines} still taking incoming calls. They are answered and counted like any other call. To stop them, open the client in the console and ${how} (This reminder is sent at most once a day.)`, { clientId: client.id });
  return true;
}

// Dealt with: the finished log carries processedAt. Logs written by earlier versions have neither that nor
// `steps`; they were metered before they were written, so they count as finished too.
const isFinished = (c) => c?.status === 'completed' && (!!c.processedAt || !c.steps);

// Engines sometimes deliver one webhook twice at the same moment, or a failure status and "completed" together.
// Reports about one call are handled one after the other, so the second sees what the first left behind.
const ALERT_WAIT_MS = 3000; // for the alerts of one call; slower ones go on in the background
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
    // A line that broke after the appointment was made: it stands, so nobody is rung again to be asked for one. The
    // scheduler tells the team of it, unless "completed" still follows.
    const settled = doc.contactId && client.diary && await bookedOnCall(clientId, evt.callSid);
    if (doc.contactId) await onCallResult({ contactId: doc.contactId, callId: evt.callId, attempt: doc.attempt, ...(settled ? { kind: 'completed', outcome: 'booked' } : { kind: 'failed', reason: doc.failureReason, noCredit: evt.status === 'balance-low' }), now });
    // The same call can still turn out to have connected (see above): then call.completed follows, and that one counts.
    (await keepClientEvents(client, [['call.failed', { callId: evt.callId, agent: agentKey, agentLabel: spec.label, direction, number: doc.customer || null, reason: doc.failureReason, attempt: doc.attempt ?? 1, campaignId: doc.campaignId || null, consoleUrl: consoleUrl() }, eventIdOf(evt.engine, evt.callId, 'call.failed')]]))();
    return { ok: true, failed: true, reason: doc.failureReason };
  }

  // A repeat of a call that is dealt with changes nothing.
  if (isFinished(placed)) return { ok: true, duplicate: true, executionId: evt.callId };
  // Otherwise this is new, or a repeat of a call that was cut off half-way: carry on from the marks it left.
  const resumed = placed?.status === 'completed';
  const steps = { ...(resumed ? placed.steps : null) };

  // 1) Understand + log (audit trail for DPDP / disputes; purged after RETENTION_DAYS). The log keeps what the
  //    dial record already knew: who was called, for which campaign and contact, on which attempt.
  const judged = analyzeCall({ transcript: evt.transcript, extracted: evt.extracted, summary: evt.summary, agentKey, seconds: evt.seconds });
  // Appointments that were booked while the caller was on the line. They are looked for whatever was said.
  const made = client.diary ? await claimBookings({ clientId, engine: evt.engine, callId: evt.callId, callSid: evt.callSid, number: customer, seconds: evt.seconds, now }) : [];
  const booked = made.filter((b) => !b.leftOver), left = made.filter((b) => b.leftOver && b.pending); // given up during the call, but still in Cal.com
  const a = booked.length ? afterBooking(judged) : judged, news = booked.filter((b) => b.pending);
  const name = pickName(evt.extracted, evt.vars?.customer_name || '') || booked[0]?.name || '';
  const message = isMessage(direction, a.outcome) && !booked.length;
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
    followUpKind: a.followUpKind || (message ? 'message' : null), ...(booked.length ? { bookings: booked.map(({ ref, day, time }) => ({ ref, day, time })) } : {}), optOutCheck: a.optOutUnsure || null, dataRequest: a.dataRequest || null,
    // What the engine's own AI said about being called again: 'yes', 'unsure', 'no', or 'none' when it did not answer
    // although the person spoke. The overview warns when it stops answering (services/stats.js).
    engineOptOut: !getEngine(evt.engine).isDry() && userText(evt.transcript || '').trim() ? compliance.engineOptOut(evt.extracted) || 'none' : null,
    day: placed?.day || ist.day, month: placed?.status === 'completed' ? placed.month : ist.month, endedAt: resumed ? placed.endedAt : now.toISOString(), steps,
  };
  await db.put('calls', id, call);
  const alerts = []; // what the team is told: sent together once the events are on record, and waited for only briefly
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
  const named = namedTime(a.fields.callback_time), callAt = named ? callbackMoment(a.fields.callback_time, now) : null;
  const contact = call.contactId ? await onCallResult({ contactId: call.contactId, callId: evt.callId, attempt: call.attempt, kind: 'completed', outcome: a.outcome, byPerson: named && !callAt, callAt, now }) : null;
  // "Call me tomorrow", and the dialer will not: a single call, the last try of a campaign, a caller. Then a person has to.
  if (a.outcome === 'callback' && !a.callbackReason && contact?.status !== 'retry') {
    const time = String(a.fields.callback_time || '').slice(0, 60);
    a.callbackReason = `Asked for a call back${time ? ` (${time})` : ''}`; a.escalate = true;
    a.escalateReason = [a.escalateReason, a.callbackReason].filter(Boolean).join('; ');
    Object.assign(call, { followUp: call.followUp === 'done' ? 'done' : 'open', followUpReason: a.escalateReason, followUpKind: 'callback' });
    await db.patch('calls', id, { followUp: call.followUp, followUpReason: call.followUpReason, followUpKind: call.followUpKind });
  }

  if (booked.length) result.booked = booked.map((b) => ({ ref: b.ref, date: b.day, time: b.time }));
  if (news.length && !steps.bookingAlert) alerts.push(['bookingAlert', await teamNews(client, news, { customer, agentKey, now, left }), { clientId, callId: evt.callId, name, ...(discreet(client) ? {} : { summary: a.summary }) }]);

  // A request to see or delete personal data is for a person to answer, whoever made it (also someone who opted
  // out in the same breath). The software deletes and sends nothing on the strength of a transcript.
  if (a.dataRequest) {
    if (!steps.dataAlert) alerts.push(['dataAlert', dataRequestAlert({ client, customer, agentKey, kind: a.dataRequest }), { clientId, callId: evt.callId, name }]);
    result.dataRequest = a.dataRequest;
  }
  // An account that should not be taking calls any more is still answered while its number points at the assistant.
  if (direction === 'inbound') await inactiveInboundAlert(client, now);

  let lead = null; // as it stands in the ledger after this call
  let waiting = false; // somebody waits for an answer: the business itself is told as well, on WhatsApp
  if (a.optOut) {
    // No lead, no WhatsApp, no further attempts.
    if (!steps.alert) alerts.push(['alert', optOutAlert({ client, customer }), { clientId, callId: evt.callId, name }]);
    Object.assign(result, { optOut: true, suppressed: !!customer });
  } else {
    // 5) Lead capture: our own ledger (always) + the client's CRM. A repeat for the same call does not count twice.
    if (makesLead(spec, a) && customer) {
      const leadId = `${clientId}:${customer}`;
      const prev = await db.get('leads', leadId);
      lead = { clientId, number: customer, name: name || prev?.name || '', source: `voice:${agentKey}`, score: a.score, temperature: a.temperature, outcome: a.outcome, summary: a.summary, ...leadFacts(client, a, prev), lastCallId: evt.callId, calls: (prev?.calls || 0) + (prev?.lastCallId === evt.callId ? 0 : 1), purged: false, createdAt: prev?.createdAt || now.toISOString(), at: now.toISOString() };
      await db.put('leads', leadId, lead);
      result.lead = leadId;
      if (client.id !== 'tcc' && client.crm?.type === 'zoho' && !steps.crm) {
        try { const z = await zoho.upsertLead({ name: name || customer, phone: customer, intent: agentKey, source: `AI Voice (${agentKey})`, score: a.score, summary: a.summary, transcript: evt.transcript, recordingUrl: null }); result.crmLead = z.id; await mark('crm'); }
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

    // 7) Escalate hot leads / unhappy customers / requests for a human, and every message if the client wants that.
    const ring = followUpAlert({ client, customer, agentKey, a, name, message });
    if (ring && !steps.alert) { alerts.push(['alert', ring, { clientId, callId: evt.callId, name, ...(discreet(client) ? {} : { summary: a.summary }) }]); waiting = true; }
    // Not a clear "stop": the number is NOT blocked, and nobody is asked to ring back. Someone listens and decides.
    if (a.optOutUnsure) {
      if (!steps.checkAlert) alerts.push(['checkAlert', checkAlert({ client, customer, agentKey, kind: a.optOutUnsure, inCampaign: !!call.contactId }), { clientId, callId: evt.callId, name, ...(discreet(client) ? {} : { summary: a.summary }) }]);
      result.optOutCheck = a.optOutUnsure;
    }
    if (a.escalate) result.escalated = true;
  }

  // 8) What the client's own systems are told is written down before the call counts as dealt with: a server that stops
  //    in between finds it again, and the repeat of this webhook writes nothing twice (each event has a fixed id).
  const idFor = (type) => eventIdOf(evt.engine, evt.callId, type);
  const given = direction === 'outbound' ? givenFor((call.contactId && (await db.get('campaign_contacts', call.contactId))?.vars) || evt.vars) : null;
  const paymentLink = await dueLink({ client, agentKey, given, a, name, customer });
  const events = [['call.completed', {
    ...callFacts({ spec, a, callId: evt.callId, direction, number: customer, name, seconds: call.seconds, recordingUrl: recordingAddress(call), attempt: call.attempt ?? 1, campaignId: call.campaignId || null, given, paymentLink,
      followUp: call.followUp === 'open' ? { kind: call.followUpKind, reason: call.followUpReason } : null, isLead: !!lead }),
    ...(client.webhookTranscript === true ? { transcript: call.transcript } : {}), // what was said leaves the service only where that was switched on
  }, idFor('call.completed')]];
  if (lead) { const { clientId: _, purged, ...rest } = lead; events.push(['lead.updated', { ...rest, consoleUrl: consoleUrl() }, idFor('lead.updated')]); }
  events.push(...bookingEvents(booked));
  if (a.optOut) events.push(['call.opt_out', { callId: evt.callId, number: customer }, idFor('call.opt_out')]);
  const send = await keepClientEvents(client, events);
  const told = Promise.all(alerts.map(async ([step, text, meta]) => { await notifyTeam(text, meta); await mark(step); })).catch((e) => log.error('events', 'an alert could not be noted', { error: e.message }));
  await Promise.race([told, new Promise((r) => setTimeout(r, ALERT_WAIT_MS).unref())]);

  // 9) Done. From here a repeat of this webhook is a duplicate.
  await db.patch('calls', id, { processedAt: now.toISOString(), steps });

  // 10) Send the events, in the background, tell the business itself about its appointments, and check the plan. None of
  //     it can undo a finished call.
  send();
  if (waiting) tellOfCaller(client, { customer, a, name }).catch((e) => log.error('events', 'the business could not be told of a caller', { clientId, error: e.message }));
  if (news.length) (async () => { await settleBookings([...news, ...left]); for (const b of news) await tellBusiness(client, b); })().catch((e) => log.error('events', 'the business could not be told of an appointment', { clientId, error: e.message }));
  try { await billing.checkUsageAlerts(client, call.month); } catch (e) { log.error('events', 'usage alert failed', { clientId, error: e.message }); }
  return result;
}

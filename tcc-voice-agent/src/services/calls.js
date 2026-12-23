// The single outbound path. API calls, campaigns and the website "call me now" demo all go through
// placeCall(), so compliance screening can never be bypassed.
import { db } from '../db/index.js';
import { getEngine } from '../engines/index.js';
import { ARCHETYPES, buildAgentSpec, agentKeysFor } from '../verticals/index.js';
import { getAgent, provisionAgents } from './clients.js';
import * as compliance from './compliance.js';
import { log } from '../util/log.js';

export const callDocId = (engine, callId) => `${engine}:${callId}`;

export async function placeCall({ client, agentKey, to, vars = {}, consentRef = null, campaignId = null, contactId = null, attempt = 1, source = 'api', now = new Date() }) {
  if (!ARCHETYPES[agentKey]) return { ok: false, status: 400, error: `unknown agent "${agentKey}"`, valid: Object.keys(ARCHETYPES) };
  if (!agentKeysFor(client).includes(agentKey)) return { ok: false, status: 400, error: `agent "${agentKey}" is not enabled for this client`, valid: agentKeysFor(client) };

  const screen = await compliance.screenOutbound({ client, agentKey, toNumber: to, consentRef, now });
  if (!screen.ok) return { ok: false, blocked: true, code: screen.code, reason: screen.reason, retryable: screen.retryable };
  const number = screen.to;

  const engine = getEngine(client.engine);
  let agent = await getAgent(client.id, agentKey);
  if (!agent && engine.isDry()) { await provisionAgents(client.id, { only: agentKey, actor: 'system' }); agent = await getAgent(client.id, agentKey); }
  if (!agent?.engineAgentId) return { ok: false, status: 409, error: `agent "${agentKey}" is not provisioned yet — run provisioning for client ${client.id}` };

  if (consentRef) await compliance.logConsent({ clientId: client.id, number, purpose: agentKey, source, ref: consentRef });

  // Every variable the script references must be defined, or the engine would speak the raw placeholder.
  const spec = buildAgentSpec(client, agentKey);
  const filled = Object.fromEntries(spec.vars.map((v) => [v, '']));
  for (const [k, v] of Object.entries(vars || {})) if (/^[a-z_][a-z0-9_]{0,40}$/i.test(k)) filled[k] = String(v ?? '').slice(0, 300);
  filled.tcc_client_id = client.id; filled.tcc_agent_key = agentKey;

  let r;
  try {
    r = await engine.placeCall({ agentId: agent.engineAgentId, to: number, from: client.fromNumber, vars: filled, phoneNumberId: client.enginePhoneNumberId });
  } catch (e) {
    log.error('calls', 'engine placeCall failed', { clientId: client.id, agentKey, error: e.message });
    return { ok: false, status: 502, error: 'The voice engine did not accept the call. Please try again in a minute.', retryable: true };
  }
  if (!r.callId) return { ok: false, status: 502, error: 'engine returned no call id', retryable: true };

  await db.put('calls', callDocId(client.engine, r.callId), {
    clientId: client.id, agentKey, engine: client.engine, callId: String(r.callId), to: number, customer: number,
    direction: 'outbound', status: 'queued', source, campaignId, contactId, attempt, dryRun: !!r.dryRun, purged: false,
    day: compliance.ist(now).day, month: compliance.ist(now).month, at: now.toISOString(),
  });
  return { ok: true, callId: String(r.callId), execution_id: String(r.callId), status: r.status || 'queued', agent: agentKey, client_id: client.id, engine: client.engine, dryRun: !!r.dryRun };
}

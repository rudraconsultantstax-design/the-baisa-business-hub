// The phone numbers of the Bolna account, and which client's receptionist answers each of them. For the reseller's
// console: a number is bought and paid for in the Bolna dashboard, connecting it is done here.
//
// Answers look like the ones of services/calls.js: { ok: true, ... } or { ok: false, status, error } with a sentence
// for the person at the console. Nothing is written down before Bolna has accepted it.
import { db } from '../db/index.js';
import * as bolna from '../engines/bolna.js';
import { getClient, listClients, getAgent, listAgents, findAgentByEngineId, isSimulated, syncAssistants, transferLoop } from './clients.js';
import { agentKeysFor } from '../verticals/index.js';
import { audit } from './audit.js';
import { log } from '../util/log.js';
import { cfg } from '../config/env.js';
import { normalizePhone } from '../util/ids.js';

const RECEPTIONIST = 'receptionist';
const refuse = (status, error) => ({ ok: false, status, error });
const unknownClient = (id) => refuse(404, `No client with the id "${String(id).slice(0, 60)}" was found.`);
const failed = (what, e) => { log.error('numbers', what, { status: e?.status, error: e?.message }); return refuse(502, bolna.bolnaProblem(e)); };
const DRY = 'This is a dry run (DRY_RUN is on, or no Bolna key is set), so nothing was sent to Bolna';

// One at a time: two people connecting the same number to two clients at the same moment would both find it free.
let line = Promise.resolve();
const inTurn = (fn) => { const run = line.then(fn); line = run.catch(() => {}); return run; };

// The client a number belongs to: by our own records first, then by the assistant Bolna says answers it.
async function holder(n, clients) {
  const own = clients.find((c) => c.phoneLine?.id === n.id) || clients.find((c) => c.fromNumber === n.number);
  if (own) return own;
  const agent = await findAgentByEngineId('bolna', n.agentId);
  return agent ? clients.find((c) => c.id === agent.clientId) || null : null;
}

export async function phoneNumbers() {
  if (bolna.isDry()) return { ok: true, dryRun: true, numbers: [], note: `${DRY} and its phone numbers cannot be shown.` };
  let list; try { list = await bolna.listNumbers(); } catch (e) { return failed('the phone numbers could not be read', e); }
  const clients = await listClients();
  const numbers = await Promise.all(list.map(async ({ agentId, ...n }) => {
    const c = await holder({ ...n, agentId }, clients);
    // `inUse`: an assistant made by hand in the Bolna dashboard answers it, not one of ours.
    return { ...n, client: c ? { id: c.id, name: c.name } : null, inUse: !c && !!agentId };
  }));
  return { ok: true, numbers, ...(numbers.length ? {} : { note: 'There is no phone number in the Bolna account yet. Buy one, or connect your own, under Phone numbers in the Bolna dashboard. Then it can be chosen here.' }) };
}

export const connectNumber = (clientId, numberId, actor) => inTurn(async () => {
  const client = await getClient(clientId);
  if (!client) return unknownClient(clientId);
  if (typeof numberId !== 'string' || !numberId.trim()) return refuse(400, 'Choose the phone number to connect (numberId, from the list of phone numbers).');
  if (client.engine !== 'bolna') return refuse(400, `The assistants of ${client.name} run on another voice engine than Bolna, so a Bolna number cannot reach them. Change the voice engine under Edit details first, or connect the number in that engine's own dashboard.`);
  if (client.status === 'churned') return refuse(400, `The account of ${client.name} is closed. Reopen it under Edit details before connecting a number.`);
  if (bolna.isDry()) return { ok: true, dryRun: true, connected: false, note: `${DRY}. No number was connected to ${client.name}.` };
  const agent = agentKeysFor(client).includes(RECEPTIONIST) ? await getAgent(client.id, RECEPTIONIST) : null;
  if (!agent?.engineAgentId || isSimulated(agent) || agent.engine !== 'bolna') return refuse(409, `${client.name} has no receptionist on Bolna yet, so there is nobody to answer the number. Choose "Set up assistants" first, then connect it.`);

  let list; try { list = await bolna.listNumbers(); } catch (e) { return failed('the phone numbers could not be read', e); }
  const n = list.find((x) => x.id === numberId.trim());
  if (!n) return refuse(404, 'That phone number is not in the Bolna account any more. Load the list again and choose another one.');
  const other = await holder(n, (await listClients()).filter((c) => c.id !== client.id));
  if (other) return refuse(409, `${n.number} already belongs to ${other.name}. Disconnect it there first.`);
  const have = client.phoneLine;
  if (have && have.id !== n.id) return refuse(409, `${client.name} already answers ${have.number}. Disconnect that number first, then connect ${n.number}.`);
  // Bolna also lists numbers of companies its assistants cannot be put on (Vonage): the two would never match.
  if (n.provider && !bolna.LINES.includes(n.provider)) return refuse(400, `${n.number} is with another phone company (${n.provider}). The assistants can answer numbers from Plivo, Vobiz, Exotel or Twilio, so it was not connected. Choose another number.`);
  const loop = transferLoop(client.profile?.transferPhone, n.number);
  if (loop) return refuse(400, `${loop} It is set as the number to hand calls over to in the details of ${client.name}.`);

  // An assistant and its number have to be with the same phone company. When the number is with another one than the
  // assistants are set up for, they are moved to it first; if the number then cannot be connected, they are moved back.
  const phoneLine = { id: n.id, number: n.number, provider: n.provider, agentId: agent.engineAgentId };
  const moves = bolna.lineOf(have?.provider) !== bolna.lineOf(n.provider);
  const put = async (value, why) => { await db.patch('clients', client.id, { phoneLine: value }); return moves ? syncAssistants(client.id, { actor, why }) : { ok: true }; };
  const moved = await put(phoneLine, `the number ${n.number} was being connected`);
  if (!moved.ok && !moved.partly) {
    // Some may have been moved before one failed, and those could not call from the number they still have. When not
    // one was reached there is nothing to take back, and no point in asking Bolna again.
    if (moved.failed.length < agentKeysFor(client).length) await put(have || null, `the number ${n.number} could not be connected`);
    else await db.patch('clients', client.id, { phoneLine: have || null });
    return refuse(502, `The assistants of ${client.name} could not be prepared for ${n.number}, so it was not connected. Try again in a minute.`);
  }
  const { engineAgentId } = await getAgent(client.id, RECEPTIONIST); // moving may have had to make it anew
  try { await bolna.attachNumber({ agentId: engineAgentId, phoneNumberId: n.id }); } catch (e) {
    await put(have || null, `the number ${n.number} could not be connected`);
    return failed('the number could not be connected', e);
  }
  await db.patch('clients', client.id, { fromNumber: n.number, updatedAt: new Date().toISOString() });
  await audit(actor, 'client.phone_connect', client.id, { number: n.number });
  return { ok: true, connected: true, number: n.number, note: `${n.number} is connected. The receptionist of ${client.name} answers it from now on, and calls to customers go out from it. Ring it once from your own phone to hear it.${n.agentId && n.agentId !== engineAgentId ? ' Another assistant in the Bolna account answered this number before; it no longer does.' : ''}${normalizePhone(cfg.bolnaFrom) === n.number ? ' It is also the number set for the whole service (BOLNA_FROM_NUMBER): clients without a number of their own go on calling from it, and people who ring back reach this receptionist.' : ''}` };
});

export const disconnectNumber = (clientId, actor) => inTurn(async () => {
  const client = await getClient(clientId);
  if (!client) return unknownClient(clientId);
  const have = client.phoneLine, number = have?.number || client.fromNumber;
  if (!number) return refuse(404, `${client.name} has no phone number connected, so nothing was changed.`);
  if (bolna.isDry()) return { ok: true, dryRun: true, connected: true, note: `${DRY}. ${number} is still connected to ${client.name}.` };
  let list; try { list = await bolna.listNumbers(); } catch (e) { return failed('the phone numbers could not be read', e); }
  const n = list.find((x) => (have ? x.id === have.id : x.number === number));
  // Only a number that this client's own assistant answers is let go. Somebody may have given it to another one in
  // the Bolna dashboard since: then it is only taken off this client's record.
  const ours = !!n?.agentId && (n.agentId === have?.agentId || (await listAgents(client.id)).some((a) => a.engine === 'bolna' && a.engineAgentId === n.agentId));
  if (ours) try { await bolna.detachNumber({ phoneNumberId: n.id }); } catch (e) { return failed('the number could not be disconnected', e); }
  await db.patch('clients', client.id, { fromNumber: null, phoneLine: null, updatedAt: new Date().toISOString() });
  await audit(actor, 'client.phone_disconnect', client.id, { number });
  if (have && bolna.lineOf(have.provider) !== bolna.lineOf(null)) await syncAssistants(client.id, { actor, why: `the number ${number} was disconnected` });
  return { ok: true, connected: false, number, note: `${number} is no longer connected to ${client.name}. ${ours ? 'Nobody answers it until it is connected again. It stays in your Bolna account and is still charged there.' : 'On Bolna nothing was changed: the number is not answered by this client\'s assistants there.'}` };
});

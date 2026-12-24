// What the team is told after a call, in one place: the real call (services/events.js) and the practice call
// (services/practice.js) use the same sentences, so a practice call shows exactly what a real one would send.
export const WHO_CALLED = 'a caller';

export const dataRequestAlert = ({ client, customer, agentKey, kind }) =>
  `${client.name}: ${customer || WHO_CALLED} asked on a call ${kind === 'erase' ? 'for their personal data to be deleted' : 'what personal data is held about them'}. Nothing was deleted or sent automatically: a person has to answer this request. The call is on the follow-up list. [${agentKey}]`;

export const optOutAlert = ({ client, customer }) => `Opt-out captured for ${client.name}: ${customer || 'unknown number'}`;

export const callbackAlert = ({ client, customer, agentKey, reason }) =>
  `${client.name}: callback needed for ${customer || 'caller'} — ${String(reason).toLowerCase()} [${agentKey}]`;

export const checkAlert = ({ client, customer, agentKey, kind, inCampaign }) =>
  `${client.name}: please check the call with ${customer || WHO_CALLED}. ${kind === 'stop' ? 'They may have asked not to be called again' : 'They asked not to be called at certain times'}. The number was not blocked${inCampaign ? ', and the campaign will not ring them again by itself' : ''}. Listen to the call; if they want no more calls, add the number to the do-not-call list. [${agentKey}]`;

// Every alert one call leads to, in the order they are sent. `a` is what analyzeCall() found.
export function alertsFor({ client, customer, agentKey, a, inCampaign = false }) {
  const out = [];
  if (a.dataRequest) out.push(dataRequestAlert({ client, customer, agentKey, kind: a.dataRequest }));
  if (a.optOut) out.push(optOutAlert({ client, customer }));
  else {
    if (a.callbackReason) out.push(callbackAlert({ client, customer, agentKey, reason: a.callbackReason }));
    if (a.optOutUnsure) out.push(checkAlert({ client, customer, agentKey, kind: a.optOutUnsure, inCampaign }));
  }
  return out;
}

// What the team is told after a call, in one place: the real call (services/events.js) and the practice call
// (services/practice.js) use the same sentences, so a practice call shows exactly what a real one would send.
import { sayDay, sayTime, fromHhmm } from '../util/clock.js';

export const WHO_CALLED = 'a caller';

export const dataRequestAlert = ({ client, customer, agentKey, kind }) =>
  `${client.name}: ${customer || WHO_CALLED} asked on a call ${kind === 'erase' ? 'for their personal data to be deleted' : 'what personal data is held about them'}. Nothing was deleted or sent automatically: a person has to answer this request. The call is on the follow-up list. [${agentKey}]`;

export const optOutAlert = ({ client, customer }) => `${customer || 'A caller without a number'} asked ${client.name} not to call again.`;

export const callbackAlert = ({ client, customer, agentKey, reason }) =>
  `${client.name}: callback needed for ${customer || 'caller'} — ${String(reason).toLowerCase()} [${agentKey}]`;

export const checkAlert = ({ client, customer, agentKey, kind, inCampaign }) =>
  `${client.name}: please check the call with ${customer || WHO_CALLED}. ${kind === 'stop' ? 'They may have asked not to be called again' : 'They asked not to be called at certain times'}. The number was not blocked${inCampaign ? ', and the campaign will not ring them again by itself' : ''}. Listen to the call; if they want no more calls, add the number to the do-not-call list. [${agentKey}]`;

// A message taken on an incoming call, with what is needed to ring back: who, what they want, and when.
export const isMessage = (direction, outcome) => direction === 'inbound' && !['no_response', 'wrong_number', 'not_interested', 'opt_out'].includes(outcome);
const oneLine = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export function messageAlert({ client, customer, agentKey, a, name = '' }) {
  const f = a.fields || {}, who = oneLine(name || f.name, 80), wish = oneLine(f.intent || a.summary, 200), time = oneLine(f.callback_time, 60);
  const why = a.callbackReason && !/^Asked for a call back/.test(a.callbackReason) ? `${a.callbackReason}. ` : ''; // the time is said already
  return `${client.name}: message from ${who ? `${who} (${customer || 'number not known'})` : customer || WHO_CALLED}. ${why}They want: ${wish || 'not clear, listen to the call'}. Call back: ${time || 'no time given'}. [${agentKey}]`;
}
// The one alert about ringing somebody back. As a rule only a caller who needs a person raises one. A client that wants
// to hear of every message (alertOn 'every_message') gets the message itself, also for those callers: never two alerts
// about one call. A call that has to be checked, or that asks about personal data, has an alert of its own.
// With a number for handing calls over, the caller may have been put through already: the engine does not say so.
const maybeConnected = (client, a) => (client.profile?.transferPhone && client.engine === 'bolna' && /^Asked for a person/.test(a.callbackReason || '') ? ' The assistant may have connected them already: check before you ring.' : '');
export function followUpAlert({ client, customer, agentKey, a, name, message }) {
  if (message && client.alertOn === 'every_message' && (a.callbackReason || !(a.optOutUnsure || a.dataRequest))) return messageAlert({ client, customer, agentKey, a, name }) + maybeConnected(client, a);
  return a.callbackReason ? callbackAlert({ client, customer, agentKey, reason: a.callbackReason }) + maybeConnected(client, a) : null;
}

// An appointment the assistant has booked. `others` are the ones this person had already: only a person can tell
// whether the new one was meant to take their place.
export const appointmentLine = ({ day, time, name, reason }) => `${name || 'no name given'}, ${sayDay(day)}, ${sayTime(fromHhmm(time))}${reason ? ` (${oneLine(reason, 160)})` : ''}`;
const spokenTimes = (list) => list.slice(0, 3).map((b) => `${sayDay(b.day)}, ${sayTime(fromHhmm(b.time))}`).join(' and ');
export const bookingAlert = ({ client, customer, agentKey, bookings, others = [], left = [] }) =>
  `${client.name}: new appointment${bookings.length > 1 ? 's' : ''}. ${bookings.map(appointmentLine).join('; ')}. Phone: ${customer || 'not known'}.${left.length ? ` The earlier time, ${spokenTimes(left)}, was given up during the call but could not be taken out: please cancel it in the diary.` : ''}${others.length ? ` This number also has an appointment on ${spokenTimes(others)}: check whether that one still stands.` : ''} [${agentKey || 'assistant'}]`;

// Every alert one call leads to, in the order they are sent. `a` is what analyzeCall() found. Without a direction the
// kind of assistant decides, as it does for a call the engine says nothing about: the receptionist answers calls.
export function alertsFor({ client, customer, agentKey, a, inCampaign = false, name = '', bookings = [], direction = agentKey === 'receptionist' ? 'inbound' : 'outbound' }) {
  const out = [];
  if (bookings.length) out.push(bookingAlert({ client, customer, agentKey, bookings }));
  if (a.dataRequest) out.push(dataRequestAlert({ client, customer, agentKey, kind: a.dataRequest }));
  if (a.optOut) out.push(optOutAlert({ client, customer }));
  else {
    const ring = followUpAlert({ client, customer, agentKey, a, name, message: isMessage(direction, a.outcome) && !bookings.length });
    if (ring) out.push(ring);
    if (a.optOutUnsure) out.push(checkAlert({ client, customer, agentKey, kind: a.optOutUnsure, inCampaign }));
  }
  return out;
}

// A client's own system does not take the events sent to it. Only the host is named: the rest of the address can be a secret.
const EVENT = { 'enquiry.created': 'a website enquiry', 'lead.updated': 'a new or changed lead', 'daily.summary': 'the evening summary', 'booking.created': 'a new appointment', 'booking.moved': 'a moved appointment', 'booking.cancelled': 'a cancelled appointment' };
export const undeliveredAlert = ({ client, host, type, why, tries }) =>
  `${client.name}: its own system at ${host} did not take ${EVENT[type] || 'an event about a call'} (${why}). It was tried ${tries === 1 ? 'once' : `${tries} times`} and is not sent again by itself. Check that system, send a test event from the client's page, then choose "Send again" next to the events listed there. (Said at most once a day for each client.)`;

// The evening summary, as one line of text: a WhatsApp template takes no line breaks. `s` comes from services/digest.js.
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const figures = (s) => [`${count(s.answered, 'call', 'calls')} answered`, `${s.notConnected} not connected`, count(s.hotLeads, 'hot lead', 'hot leads'), `${count(s.doNotCall, 'person', 'people')} asked not to be called again`, `${count(s.minutes, 'minute', 'minutes')} on calls`].join(', ');
export function dailySummary({ client, s }) {
  const late = s.afterLastSummary ? ` After yesterday's summary there were also: ${figures(s.afterLastSummary)}.` : '';
  const waiting = s.openCallbacks ? `${count(s.openCallbacks, 'person is', 'people are')} still waiting for a call back or an answer, longest first: ${s.oldest.map((o) => `${o.number || 'number not known'} since ${o.since} (${o.reason})`).join('; ')}${s.openCallbacks > s.oldest.length ? `; and ${s.openCallbacks - s.oldest.length} more` : ''}.` : 'Nobody is waiting for a call back.';
  return `${client.name}, today: ${figures(s)}.${late} ${waiting}`;
}

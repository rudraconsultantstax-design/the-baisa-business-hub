// Who hears about an appointment or a waiting caller: the team, the business itself on WhatsApp, and the business's own software. It is
// said once the call is over, when it is known what was booked in the end and from which number; an appointment whose
// call was never reported is told a quarter of an hour later by the scheduler, and so is one that Cal.com left unclear.
import { getClient } from './clients.js';
import { bookingAlert, callerWaiting } from './alerts.js';
import { otherBookings, settleBookings, forgottenBookings, unsureBookings, settleDoubt, canLookUp, doubtTold, bookingLine, publicBooking } from './diary.js';
import { queueClientEvent, eventIdOf } from './outbox.js';
import { notifyTeam } from '../integrations/notify.js';
import { messageClient, noticePhone, canMessage } from '../integrations/client-message.js';
import { ist } from './compliance.js';
import { log } from '../util/log.js';

// An appointment as the business's own software gets it.
export const bookingFacts = (b) => { const { ref, day, time, start, end, minutes, name, number, reason, status, source, callId, agentKey, toConfirm } = publicBooking(b); return { ref, date: day, time, start, end, minutes, name, number, reason, status, source, callId, agent: agentKey, ...(toConfirm ? { toConfirm } : {}) }; };
export const bookingEvents = (bookings) => bookings.map((b) => ['booking.created', bookingFacts(b), eventIdOf('booking.created', b.ref)]);

// A message to the client that does not go out is the team's to deliver, so the team hears of it at once. A client whose
// record has no Indian number would miss every message in silence: that is said once a day.
const saidToday = new Map();
async function tell(client, kind, about, message) {
  const to = noticePhone(client), r = await messageClient({ client, kind, to, ...message });
  if (r?.state === 'failed') await notifyTeam(`${client.name}: the WhatsApp message about ${about} could not be sent. ${r.detail} Please tell the client yourself.`, { clientId: client.id });
  else if (!to && canMessage(kind)) {
    const today = ist().day;
    if (saidToday.get(client.id) !== today) { saidToday.set(client.id, today); await notifyTeam(`${client.name}: the WhatsApp message about ${about} did not go out, because the client's record has no Indian number for messages. Please tell the client yourself, and enter the number under Report on the client's page.`, { clientId: client.id }); }
  }
  return r;
}

// To the business's own number. The own account has the team's alert already.
export async function tellBusiness(client, b) {
  if (client.internal || client.bookingNotice === false) return null;
  const when = bookingLine(b), values = [client.name, b.name || 'no name given', when, b.number || 'not known', `${b.reason || 'not said'}${b.toConfirm ? '. Please confirm it in Cal.com' : ''}${b.late ? '. The caller does not know yet that it is there: please tell them' : ''}`];
  return tell(client, 'new_appointment', `an appointment (${values[1]}, ${when})`, { values, text: `New appointment at ${client.name}: ${values[1]}, ${when}. Phone: ${values[3]}. About: ${values[4]}.` });
}
// Somebody rang and waits for an answer: the same calls the team is alerted about (alertOn).
export async function tellOfCaller(client, { customer, a, name }) {
  if (client.internal || client.callNotice === false) return null;
  return tell(client, 'caller_waiting', `a waiting caller (${customer || 'number not known'})`, callerWaiting({ client, customer, a, name }));
}
// `left`: an earlier time that was given up during the call and could not be taken out of Cal.com.
export const teamNews = async (client, bookings, { customer, agentKey, now, left = [] }) => bookingAlert({ client, customer, agentKey, bookings, left, others: await otherBookings(client.id, customer, [...bookings, ...left].map((b) => b.ref), now) });

// Cal.com did not say in time whether it booked one (services/diary.js). With a key it is looked up there. Without one, or
// when that has not worked for ten minutes, only a person can look: then the team and the business are told.
const LOOK_FOR_MS = 10 * 60000;
async function settleDoubts(now) {
  // All at once: while Cal.com is out of reach each look takes five seconds, and the dialer waits for them.
  await Promise.all((await unsureBookings()).filter((b) => !b.told).map(async (b) => {
    try {
      const client = await getClient(b.clientId); if (!client) return;
      const got = await settleDoubt(client, b, { now, until: Date.now() + 5000 });
      if (['booked', 'settled'].includes(got?.status) || (got && now - Date.parse(b.createdAt) < LOOK_FOR_MS && await canLookUp(client))) return; // one that was found is told like any other
      if (got) await doubtTold(b);
      const what = `${b.name}, ${bookingLine(b)}${b.reason ? ` (${b.reason})` : ''}`, phone = b.number || 'not known';
      await notifyTeam(`${client.name}: Cal.com did not answer in time when the assistant wanted to book an appointment: ${what}. Phone: ${phone}. ${got ? 'It may stand in Cal.com under that name and time: please look there.' : 'It is not in Cal.com, so nothing is booked.'} The caller was told that the team confirms the time: please let them know.`, { clientId: client.id, name: b.name });
      if (client.internal || client.callNotice === false) return;
      const values = [client.name, b.name, phone, `An appointment on ${bookingLine(b)}${b.reason ? ` (${b.reason})` : ''}. Cal.com did not answer in time. ${got ? 'Please look there whether it is booked' : 'It is not booked yet'}`, 'as soon as you can'];
      await tell(client, 'caller_waiting', `an appointment that is not certain (${b.name}, ${phone})`, { values, text: `Phone message for ${client.name}. From: ${values[1]}, ${values[2]}. Wants: ${values[3]}. Call back: ${values[4]}.` });
    } catch (e) { log.error('diary', 'an unclear appointment could not be settled', { clientId: b.clientId, ref: b.ref, error: e.message }); }
  }));
}

export async function announceForgotten(now = new Date()) {
  await settleDoubts(now);
  const groups = new Map();
  for (const b of await forgottenBookings(now)) { const k = `${b.clientId}:${b.callSid || b.ref}`; groups.set(k, [...(groups.get(k) || []), b]); }
  for (const list of groups.values()) {
    try {
      const client = await getClient(list[0].clientId), number = list[0].number;
      await settleBookings(list); // first: a message too few is found in the diary, the same one twice is not taken back
      if (!client) continue;
      // The voice engine reports every call. An appointment without one is worth a look: its two ids for the call may differ.
      if (!list[0].callId) log.warn('diary', 'an appointment was not matched to the report of its call', { clientId: client.id, ref: list[0].ref, callId: list[0].callSid ? 'given' : 'missing' });
      const left = list.filter((b) => b.leftOver), stand = list.filter((b) => !b.leftOver);
      await notifyTeam(await teamNews(client, stand, { customer: number, agentKey: list[0].agentKey, now, left }), { clientId: client.id, name: list[0].name });
      for (const [type, data, id] of bookingEvents(stand)) queueClientEvent(client, type, data, { id });
      for (const b of stand) await tellBusiness(client, b);
    } catch (e) { log.error('diary', 'an appointment could not be announced', { clientId: list[0].clientId, error: e.message }); }
  }
  return groups.size;
}

// Who hears about an appointment: the team, the business itself on WhatsApp, and the business's own software. It is
// said once the call is over, when it is known what was booked in the end and from which number; an appointment whose
// call was never reported is told a quarter of an hour later by the scheduler.
import { getClient } from './clients.js';
import { bookingAlert } from './alerts.js';
import { otherBookings, settleBookings, forgottenBookings, bookingLine, publicBooking } from './diary.js';
import { queueClientEvent, eventIdOf } from './outbox.js';
import { notifyTeam } from '../integrations/notify.js';
import { messageClient, noticePhone } from '../integrations/client-message.js';
import { log } from '../util/log.js';

// An appointment as the business's own software gets it.
export const bookingFacts = (b) => { const { ref, day, time, start, end, minutes, name, number, reason, status, source, callId, agentKey } = publicBooking(b); return { ref, date: day, time, start, end, minutes, name, number, reason, status, source, callId, agent: agentKey }; };
export const bookingEvents = (bookings) => bookings.map((b) => ['booking.created', bookingFacts(b), eventIdOf('booking.created', b.ref)]);

// To the business's own number. The own account has the team's alert already.
export async function tellBusiness(client, b) {
  if (client.internal || client.bookingNotice === false) return null;
  const when = bookingLine(b), values = [client.name, b.name || 'no name given', when, b.number || 'not known', b.reason || 'not said'];
  return messageClient({ client, kind: 'new_appointment', to: noticePhone(client), values, text: `New appointment at ${client.name}: ${values[1]}, ${when}. Phone: ${values[3]}. About: ${values[4]}.` });
}
// `left`: an earlier time that was given up during the call and could not be taken out of Cal.com.
export const teamNews = async (client, bookings, { customer, agentKey, now, left = [] }) => bookingAlert({ client, customer, agentKey, bookings, left, others: await otherBookings(client.id, customer, [...bookings, ...left].map((b) => b.ref), now) });

export async function announceForgotten(now = new Date()) {
  const groups = new Map();
  for (const b of await forgottenBookings(now)) { const k = `${b.clientId}:${b.callSid || b.ref}`; groups.set(k, [...(groups.get(k) || []), b]); }
  for (const list of groups.values()) {
    try {
      const client = await getClient(list[0].clientId), number = list[0].number;
      await settleBookings(list); // first: a message too few is found in the diary, the same one twice is not taken back
      if (!client) continue;
      // The voice engine reports every call. An appointment without one is worth a look: its two ids for the call may differ.
      log.warn('diary', 'an appointment was not matched to the report of its call', { clientId: client.id, ref: list[0].ref, callId: list[0].callSid ? 'given' : 'missing' });
      const left = list.filter((b) => b.leftOver), stand = list.filter((b) => !b.leftOver);
      await notifyTeam(await teamNews(client, stand, { customer: number, agentKey: list[0].agentKey, now, left }), { clientId: client.id, name: list[0].name });
      for (const [type, data, id] of bookingEvents(stand)) queueClientEvent(client, type, data, { id });
      for (const b of stand) await tellBusiness(client, b);
    } catch (e) { log.error('diary', 'an appointment could not be announced', { clientId: list[0].clientId, error: e.message }); }
  }
  return groups.size;
}

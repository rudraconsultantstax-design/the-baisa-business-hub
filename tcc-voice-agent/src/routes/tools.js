// What the assistant can do while the caller is still on the line: look for a free time and book it. The voice engine
// calls these two addresses (engines/bolna.js); nobody else has a use for them.
//
// Each assistant of each client has a key of its own, sent in a header. The answers are read by an AI and turned into
// speech, so they are short, in plain words, and a "no" is an ordinary answer with status 200: an error status would
// leave the assistant with nothing to say.
import { Router } from 'express';
import { wrap } from '../middleware.js';
import { getClient } from '../services/clients.js';
import { booksFor } from '../services/diary-settings.js';
import { freeTimes, bookOnCall, NOT_NOW } from '../services/diary.js';
import { toolToken } from '../engines/bolna.js';
import { diaryInWords } from '../verticals/say.js';
import { safeEqual } from '../util/ids.js';
import { inc } from '../util/metrics.js';
import { log } from '../util/log.js';

export const tools = Router();

const answer = (tool, work) => wrap(async (req, res) => {
  const { clientId, agentKey } = req.params, want = toolToken(clientId, agentKey), given = /^Bearer\s+(\S+)\s*$/i.exec(req.header('authorization') || '')?.[1];
  if (!want || !safeEqual(given, want)) { inc('tools_total', { tool, result: 'unauthorized' }); return res.status(401).json({ ok: false, error: 'bad token' }); }
  res.set('Cache-Control', 'no-store');
  const client = await getClient(clientId), off = !client || client.status === 'churned' || !booksFor(client, agentKey);
  if (off) { inc('tools_total', { tool, result: 'off' }); return res.json({ ok: false, booked: false, ...NOT_NOW }); }
  try {
    const out = await work(client, req.body && typeof req.body === 'object' ? req.body : {}, agentKey);
    inc('tools_total', { tool, result: out.booked === true ? 'booked' : out.booked === false ? 'not_booked' : out.booked ? 'not_yet' : out.ok ? 'ok' : 'unclear' });
    return res.json(diaryInWords(out, client.profile?.language));
  } catch (e) {
    log.error('tools', `${tool} failed`, { clientId, agentKey, error: e.message });
    inc('tools_total', { tool, result: 'error' });
    return res.json({ ok: false, booked: false, ...NOT_NOW });
  }
});

tools.post('/:clientId/:agentKey/free-times', answer('free_times', (client, b) => freeTimes(client, b)));
// Whose number it is depends on who rang whom: on a call we placed, `to_number` is the person.
tools.post('/:clientId/:agentKey/book', answer('book', (client, b, agentKey) => bookOnCall(client, {
  agentKey, date: b.date, time: b.time, name: b.name, reason: b.reason, agreed: b.agreed, callSid: b.call_sid, number: agentKey === 'receptionist' ? b.from_number : b.to_number,
})));

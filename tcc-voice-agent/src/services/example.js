// The example portal: the real client portal on made-up records, for showing the service to somebody who has not bought
// it yet. It has a store of its own (db/index.js: inStore), made anew each day so that it always ends today, and
// nothing in it can be changed. No real client, bill or figure ever contains any of it. The same store holds one
// invented business for each trade, which the website's "try it" talks to.
//
// Every telephone number here begins with 5. No mobile number in India does, so a press on "Call" reaches nobody.
import { db, inStore, openAside, closeAside } from '../db/index.js';
import { createClient, getClient, updateClient, provisionAgents } from './clients.js';
import { createCampaign } from './campaigns.js';
import { analyzeCall } from './analysis.js';
import * as billing from './billing.js';
import { VERTICALS } from '../verticals/index.js';
import { dayOf, addDays, momentOf, weekdayOf, hhmm, fromHhmm } from '../util/clock.js';
import { asSpoken } from '../verticals/say.js';
import { prevMonth } from '../util/money.js';
import { log } from '../util/log.js';

export const PORTAL = 'example-clinic'; // the business whose portal is shown
export const exampleId = (trade) => (trade && Object.hasOwn(VERTICALS, trade) ? `example-${trade.replaceAll('_', '-')}` : null);

const BUSINESS = {
  ca_tax: { name: 'Demo Tax Associates', persona: 'Sahayak', city: 'Jaipur', address: 'Demo House, Jaipur', hours: 'Monday to Saturday, 10 am to 7 pm. Closed on Sunday.', services: ['GST registration and returns', 'Income tax returns', 'Replies to tax notices', 'Company and LLP registration'],
    faqs: [{ q: 'What does GST registration cost?', a: 'The fee is told after a short talk about the business, before any work starts.' }, { q: 'Which papers are needed for an income tax return?', a: 'PAN, Aadhaar, Form 16 or the business figures, and the bank statement of the year.' }] },
  clinic: { name: 'Demo Dental Clinic', persona: 'Aarogya', city: 'Jaipur', address: 'Demo House, near the metro station, Jaipur', hours: 'Monday to Saturday, 10 am to 2 pm and 5 pm to 9 pm. Closed on Sunday.', services: ['Check-up and cleaning', 'Root canal treatment', 'Braces and aligners', 'Tooth removal', 'Dental implants'],
    prices: [{ item: 'Check-up', price: '₹300' }, { item: 'Cleaning', price: 'from ₹1,200' }, { item: 'Root canal treatment', price: 'from ₹3,500, told after the check-up' }],
    faqs: [{ q: 'Do I need an appointment?', a: 'Yes, so that nobody has to wait. Pain and swelling are seen the same day.' }, { q: 'Is there parking?', a: 'Yes, in front of the building.' }, { q: 'Do you treat children?', a: 'Yes, from the age of three.' }] },
};
const CLINIC_WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, d === 'sun' ? [] : [['10:00', '14:00'], ['17:00', '21:00']]]));
const NAMES = ['Ravi Sharma', 'Meena Kumawat', 'Imran Khan', 'Sunita Meena', 'Rakesh Jain', 'Pooja Agarwal', 'Vikram Singh', 'Kavita Saini', 'Deepak Gupta', 'Farah Naaz', 'Harish Chouhan', 'Anita Verma', 'Mohit Bansal', 'Rekha Sharma', 'Suresh Yadav', 'Neha Mathur', 'Gopal Das', 'Shabnam Ali', 'Arjun Rathore', 'Lata Joshi', 'Manish Soni', 'Geeta Devi', 'Karan Malhotra', 'Priya Nair', 'Dinesh Prajapat', 'Komal Sethi', 'Yash Goyal', 'Usha Rani', 'Nitin Tak', 'Asha Bairwa'];
// What people ring about. [kind of call, weight, seconds, summary, transcript, more about it]
const HI = 'assistant: नमस्ते! मैं Aarogya बोल रही हूँ, Demo Dental Clinic की AI assistant। यह call record हो सकती है। बताइए, मैं आपकी क्या मदद कर सकती हूँ?';
const CALLS = [
  ['receptionist', 9, 104, 'Has had a toothache for two days and booked an appointment.', `${HI}\nuser: दो दिन से दाँत में दर्द है, डॉक्टर को दिखाना है\nassistant: जी, {day} {time} बजे या {other} बजे का समय खाली है। कौन सा ठीक रहेगा?\nuser: {time} बजे\nassistant: आपका नाम बता दीजिए?\nuser: {name}\nassistant: {name} जी, {day} {time} बजे दाँत के दर्द के लिए appointment बुक करूँ?\nuser: हाँ जी, कर दीजिए\nassistant: बुक हो गया है। क्लिनिक मेट्रो स्टेशन के पास है। नमस्ते।`, { outcome: 'booked', reason: 'Toothache', followUp: null }],
  ['receptionist', 7, 71, 'Asked what a root canal treatment costs and wants to come this week.', `${HI}\nuser: root canal का कितना खर्चा आता है?\nassistant: Root canal ₹3,500 से शुरू होता है, सही रकम check-up के बाद डॉक्टर बताते हैं। Check-up ₹300 का है।\nuser: ठीक है, इसी हफ्ते करवाना है, मुझे call करवा दीजिए\nassistant: जी, नाम बता दीजिए?\nuser: {name}\nassistant: धन्यवाद {name} जी, हमारी team आज ही आपको call करेगी। नमस्ते।`, { outcome: 'hot_lead', score: 80, why: 'Hot lead' }],
  ['receptionist', 6, 42, 'Asked for the opening hours and the way to the clinic.', `${HI}\nuser: क्लिनिक कब तक खुला है?\nassistant: आज सुबह 10 से 2 और शाम 5 से 9 बजे तक। रविवार को बंद रहता है।\nuser: और है कहाँ पर?\nassistant: मेट्रो स्टेशन के पास, Demo House में। सामने parking भी है।\nuser: ठीक है, धन्यवाद`, { outcome: 'enquiry', score: 55, followUp: null }],
  ['receptionist', 2, 63, 'Face is swollen after a tooth was removed yesterday. Wants to speak to the doctor now.', `${HI}\nuser: कल दाँत निकलवाया था, अब पूरा मुँह सूज गया है, डॉक्टर से बात करनी है अभी\nassistant: समझ गई, यह ज़रूरी है। मैं अभी team को बता रही हूँ, वे तुरंत आपको call करेंगे। आपका नाम?\nuser: {name}\nassistant: {name} जी, call इसी number पर आएगी। अगर साँस लेने में तकलीफ़ हो तो सीधे hospital जाइए।`, { outcome: 'needs_human', score: 75, why: 'Asked for a person; Urgent' }],
  ['receptionist', 3, 58, 'Wants to know about braces for a daughter of 13. Asked for a call after 6 pm.', `${HI}\nuser: मेरी बेटी 13 साल की है, उसके braces लगवाने हैं, कितना time लगता है?\nassistant: आमतौर पर डेढ़ से दो साल। सही अंदाज़ा डॉक्टर देखकर बताते हैं।\nuser: आप शाम छह के बाद call करवा सकते हैं?\nassistant: जी बिल्कुल। नाम बता दीजिए?\nuser: {name}`, { outcome: 'callback', score: 65, why: 'Asked for a call back (after 6 pm)' }],
  ['receptionist', 3, 51, 'Left a message: the X-ray report will be brought tomorrow.', `${HI}\nuser: डॉक्टर साहब को बता दीजिए कि X-ray की report मैं कल लेकर आऊँगा\nassistant: जी, मैंने note कर लिया है। आपका नाम?\nuser: {name}\nassistant: धन्यवाद {name} जी, message डॉक्टर तक पहुँच जाएगा।`, { outcome: 'message', score: 40, why: 'Message taken', kind: 'message' }],
  ['receptionist', 1, 14, 'Wrong number.', `${HI}\nuser: सॉरी, गलत नंबर लग गया`, { outcome: 'wrong_number', score: 0, followUp: null }],
  ['appointment', 6, 38, 'Confirmed the appointment for tomorrow.', 'assistant: नमस्ते {name} जी! मैं Aarogya, Demo Dental Clinic की AI assistant। कल 11 बजे आपका appointment है, क्या आप आ रहे हैं?\nuser: हाँ जी, मैं आऊँगा\nassistant: बहुत अच्छा, धन्यवाद।', { outcome: 'confirmed', out: true, followUp: null }],
  ['appointment', 1, 47, 'Cannot come tomorrow and would like another day.', 'assistant: नमस्ते {name} जी! कल 11 बजे आपका appointment है, क्या आप आ रहे हैं?\nuser: नहीं, कल नहीं हो पाएगा, शनिवार को रख दीजिए\nassistant: जी, मैं team को बता देती हूँ, वे शनिवार का समय पक्का करेंगे।', { outcome: 'callback', score: 60, out: true, why: 'Asked for another day (Saturday)' }],
  ['recall_reminder', 2, 44, 'Will come for the six-month check-up next week.', 'assistant: नमस्ते {name} जी! आपका छह महीने का check-up due है। क्या एक समय रख दूँ?\nuser: हाँ, अगले हफ्ते देख लेते हैं\nassistant: जी, team आपको call करके समय बता देगी।', { outcome: 'callback', score: 60, out: true, why: 'Asked for a call back (next week)' }],
  ['feedback', 3, 35, 'Very happy with the treatment. Rating 5 of 5.', 'assistant: नमस्ते {name} जी! आपका treatment कैसा रहा, 1 से 5 में?\nuser: पाँच, बहुत अच्छा था, दर्द बिल्कुल नहीं हुआ\nassistant: सुनकर खुशी हुई, धन्यवाद।', { outcome: 'positive', out: true, rating: 5, followUp: null }],
  ['feedback', 1, 52, 'Had to wait 40 minutes and is unhappy about it. Rating 2 of 5.', 'assistant: नमस्ते {name} जी! आपका अनुभव कैसा रहा, 1 से 5 में?\nuser: दो, चालीस मिनट इंतज़ार करना पड़ा\nassistant: माफ़ कीजिए, मैं यह बात डॉक्टर तक पहुँचाती हूँ।', { outcome: 'negative', score: 60, out: true, rating: 2, why: 'Unhappy customer', kind: 'callback' }],
  ['payment_reminder', 1, 33, 'Says the bill was paid on Monday by UPI.', 'assistant: नमस्ते {name} जी! ₹1,200 का bill बाकी दिख रहा है।\nuser: वो तो मैंने सोमवार को UPI से दे दिया था\nassistant: जी, धन्यवाद, मैं team को देखने के लिए कह देती हूँ।', { outcome: 'already_paid', out: true, followUp: null }],
];
const MISSED = ['no_answer', 'busy', 'no_answer', 'switched_off'];

// The same day gives the same example, whoever looks at it.
function dice(seed) { let x = 0; for (const c of seed) x = (x * 31 + c.charCodeAt(0)) >>> 0; return () => { x = (x + 0x6D2B79F5) >>> 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const number = (i) => `+9150000${String(10000 + i * 137).slice(-5)}`;

// One appointment in the made-up diary, on one of the three days after the call. What is said on the call names the same day and time.
const HINDI_DAY = { mon: 'सोमवार', tue: 'मंगलवार', wed: 'बुधवार', thu: 'गुरुवार', fri: 'शुक्रवार', sat: 'शनिवार' };
const SLOTS = [600, 630, 690, 720, 780, 1020, 1050, 1110, 1170, 1230], spoken = (time) => asSpoken({ time }, 'hi').time;
async function bookOne(client, { day, end, customer, name, agentKey, callId, reason, ref }, roll) {
  const from = Math.floor(roll() * 3), first = Math.floor(roll() * SLOTS.length);
  for (let i = 0; i < 3 * SLOTS.length; i++) {
    const on = addDays(day, 1 + (from + Math.floor(i / SLOTS.length)) % 3), slot = SLOTS[(first + i) % SLOTS.length], time = hhmm(slot);
    if (weekdayOf(on) === 'sun') continue;
    if (await db.insert('bookings', `${client.id}:${on}T${time}:0`, { clientId: client.id, ref, status: 'booked', number: customer, name, reason, callSid: null, callId, engine: 'bolna', agentKey, source: 'call', day: on, time, minutes: 30, start: momentOf(on, slot).toISOString(), end: momentOf(on, slot + 30).toISOString(), createdAt: end, bookedIn: day.slice(0, 7), pending: false, at: end })) return { ref, day: on, time };
  }
  return null;
}

async function fillCalls(client, now) {
  const today = dayOf(now), first = `${prevMonth(today.slice(0, 7))}-01`, roll = dice(today), one = (list) => list[Math.floor(roll() * list.length)];
  const weighted = CALLS.flatMap((c) => Array(c[1]).fill(c)); let n = 0; const leads = new Map(), calls = [];
  for (let day = first; day <= today; day = addDays(day, 1)) {
    const sunday = new Date(`${day}T00:00:00Z`).getUTCDay() === 0, many = Math.round((sunday ? 3 : 7) + roll() * 6);
    for (let i = 0; i < many; i++) {
      const [agentKey, , long, summary, script, more] = one(weighted), out = !!more.out;
      // Reminders go out in the morning; people ring all day, and a good third of them when the clinic is shut.
      const minute = Math.round(out ? 600 + roll() * 240 : roll() < 0.35 ? one([480, 870, 1270]) + roll() * 90 : 600 + roll() * 660), at = momentOf(day, minute);
      if (at > now) continue;
      const who = Math.floor(roll() * NAMES.length), name = NAMES[who], customer = number(who), callId = `ex-${++n}`, seconds = Math.max(8, Math.round(long * (0.8 + roll() * 0.5))), end = new Date(at.getTime() + seconds * 1000).toISOString(), ago = (now - at) / 86400000;
      const base = { clientId: client.id, agentKey, engine: 'bolna', callId, direction: out ? 'outbound' : 'inbound', customer, to: out ? customer : null, source: out ? 'campaign' : 'inbound', attempt: 1, at: at.toISOString(), endedAt: end, day, month: day.slice(0, 7), purged: false, recordingUrl: null, name, steps: {}, processedAt: end };
      if (out && roll() < 0.22) { calls.push({ ...base, name: '', status: 'failed', failureReason: one(MISSED), seconds: 0 }); continue; }
      const booked = more.outcome === 'booked' ? await bookOne(client, { day, end, customer, name, agentKey, callId, reason: more.reason, ref: `bk_ex${n}` }, roll) : null;
      if (more.outcome === 'booked' && !booked) continue; // those days are full
      const said = booked ? { day: HINDI_DAY[weekdayOf(booked.day)], time: spoken(booked.time), other: spoken(hhmm(fromHhmm(booked.time) + 30)) } : {};
      const transcript = script.replace(/\{(name|day|time|other)\}/g, (_, k) => (k === 'name' ? name.split(' ')[0] : said[k])), a = analyzeCall({ transcript, extracted: {}, summary, agentKey, seconds });
      const waits = more.followUp !== null, followUp = waits ? (ago > 2.6 || roll() < 0.3 ? 'done' : 'open') : null;
      const call = { ...base, status: 'completed', failureReason: null, seconds, transcript, summary, extracted: {}, outcome: more.outcome, score: more.score ?? a.score ?? 50, sentiment: more.rating === 2 ? 'negative' : 'neutral', needsHuman: more.outcome === 'needs_human', rating: more.rating ?? null, costEstimate: null,
        followUp, followUpReason: waits ? more.why : null, followUpKind: waits ? more.kind || 'callback' : null, ...(followUp === 'done' ? { followUpDoneAt: new Date(Math.min(now, at.getTime() + 5400000)).toISOString(), followUpBy: 'client' } : {}), optOutCheck: null, dataRequest: null, engineOptOut: null };
      if (booked) call.bookings = [booked];
      calls.push(call);
      if (!out && call.score >= 50) { const was = leads.get(customer); leads.set(customer, { clientId: client.id, number: customer, name, source: `voice:${agentKey}`, score: call.score, temperature: call.score >= 70 ? 'hot' : call.score >= 60 ? 'warm' : 'cold', outcome: call.outcome, summary: call.summary, lastCallId: callId, calls: (was?.calls || 0) + 1, purged: false, createdAt: was?.createdAt || end, at: end }); }
    }
  }
  for (const c of calls) {
    await db.put('calls', `bolna:${c.callId}`, c);
    if (c.status === 'completed') await db.put('usage', `bolna:${c.callId}`, { engine: 'bolna', clientId: client.id, callId: c.callId, seconds: c.seconds, minutes: +(c.seconds / 60).toFixed(2), direction: c.direction, agentKey: c.agentKey, costEstimate: null, month: c.month, day: c.day, at: c.endedAt });
  }
  for (const [n2, l] of leads) await db.put('leads', `${client.id}:${n2}`, l);
}

async function fillRest(client, now) {
  const today = dayOf(now), month = today.slice(0, 7), iso = now.toISOString();
  for (const [i, reason] of [[41, 'opt_out_on_call'], [42, 'opt_out_on_call'], [43, 'manual']]) await db.put('suppression', `${client.id}:${number(i)}`, { clientId: client.id, number: number(i), reason, at: new Date(now - i * 7200000).toISOString(), until: null });
  // Two calling lists: one that is finished and one that is ready to start.
  const list = (from, many) => Array.from({ length: many }, (_, i) => ({ to: `+91981230${String(from + i).padStart(4, '0')}`, vars: { customer_name: NAMES[(from + i) % NAMES.length].split(' ')[0], expert: 'Dr. Mehra', date: 'tomorrow', time: '11', reason: 'the six-month check-up' } }));
  for (const [name, agentKey, many, state] of [['Reminders for tomorrow', 'appointment', 24, 'completed'], ['Six-month check-ups', 'recall_reminder', 40, 'draft']]) {
    const c = await createCampaign({ clientId: client.id, name, agentKey, contacts: list(state === 'draft' ? 100 : 0, many) }, 'example').catch((e) => { log.warn('example', 'a calling list could not be made', { error: e.message }); return null; });
    if (!c) continue;
    for (const [i, row] of (await db.list('campaign_contacts', { where: { campaignId: c.id }, limit: 100 })).entries()) await db.patch('campaign_contacts', row.id, { to: number(50 + i), ...(state === 'draft' ? {} : i % 6 === 5 ? { status: 'failed', attempts: 2, lastReason: 'no_answer' } : { status: 'done', attempts: 1 + (i % 4 === 3), outcome: i % 7 === 6 ? 'callback' : 'confirmed' }) });
    await db.patch('campaigns', c.id, { status: state, createdAt: new Date(now - 86400000).toISOString() });
  }
  // The bills of the months before, paid. Numbers no real invoice has.
  for (let m = prevMonth(month), i = 3; i > 0; m = prevMonth(m), i--) {
    const inv = await billing.computeInvoice(client.id, m); if (!inv.billable) continue;
    const { economics, warnings, ...rest } = inv, issued = `${addDays(`${m}-28`, 7).slice(0, 7)}-01T05:00:00.000Z`;
    await db.put('invoices', `${client.id}:${m}`, { ...rest, number: `EXAMPLE/${m.replace('-', '')}`, status: 'paid', issuedAt: issued, paidAt: issued, dueDate: `${issued.slice(0, 8)}08`, at: issued });
  }
  await db.put('jobs', 'example', { at: iso });
}

async function build(now) {
  const store = openAside(), today = dayOf(now), since = `${prevMonth(prevMonth(prevMonth(today.slice(0, 7))))}-04T05:00:00.000Z`;
  try {
    await inStore(store, async () => {
      for (const v of Object.values(VERTICALS)) {
        const b = BUSINESS[v.key] || {}, name = b.name || v.demo.brand;
        await createClient({ id: exampleId(v.key), name, vertical: v.key, tier: 'growth', status: 'active', profile: { businessName: name, persona: b.persona || v.persona, city: b.city || 'Jaipur', address: b.address || '', hours: b.hours || 'Monday to Saturday, 10 am to 7 pm. Closed on Sunday.', ...(b.services ? { services: b.services } : {}), ...(b.prices ? { prices: b.prices } : {}), ...(b.faqs ? { faqs: b.faqs } : {}) } }, 'example');
        await db.patch('clients', exampleId(v.key), { createdAt: since, activatedAt: since });
        await updateClient(exampleId(v.key), { diary: { on: true, ...(v.key === 'clinic' ? { week: CLINIC_WEEK } : {}) } }, 'example').catch(() => {});
        await provisionAgents(exampleId(v.key), { actor: 'example' }).catch(() => {});
      }
      const client = await getClient(PORTAL);
      await fillCalls(client, now); await fillRest(client, now);
    });
    return { store, day: today };
  } catch (e) { await closeAside(store); throw e; }
}

let ready = null, day = null; // the store of today, or the making of it
export async function exampleStore(now = new Date()) {
  const today = dayOf(now);
  if (!ready || day !== today) {
    const old = ready; day = today;
    ready = build(now).catch((e) => { ready = null; day = null; throw e; });
    if (old) setTimeout(() => old.then((o) => closeAside(o.store), () => {}), 60000).unref(); // whoever is reading yesterday's page may finish
  }
  return (await ready).store;
}
export const forgetExample = () => { ready = null; day = null; };

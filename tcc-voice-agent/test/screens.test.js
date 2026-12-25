// The console and the portal used from a phone: search and paging of long lists, what a list says about a number
// that must not be called, notes on follow-ups, downloads, today's figures and the comparison with the month before.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ADMIN, boot, db, dropSchema, testSchema } from './helpers.js';
import { createFileDb } from '../src/db/file.js';
import { createPgDb } from '../src/db/postgres.js';
import { tmpDir } from '../src/db/index.js';
import { processCallEvent } from '../src/services/events.js';
import { createClient } from '../src/services/clients.js';
import * as compliance from '../src/services/compliance.js';
import { hoursBeside } from '../src/services/diary-settings.js';
import { resetRateLimits } from '../src/middleware.js';
import { VERTICALS, sampleLine } from '../src/verticals/index.js';
import { csvCell, toCsv, csvDate, csvPhone } from '../public/assets/csv.js';
import { telHref, waHref, callCols } from '../public/assets/people.js';
import { HINDI, hour as hindiHour } from '../public/assets/hindi.js';
import { voiceOfName } from '../public/assets/practice.js';
import { nameFits, USUAL_VOICE } from '../public/assets/facts.js';
import { versus } from '../public/assets/figures.js';
import { atTime, bookedLine, clientKey, clockTime, doneWord, listFrom, listToSend, named, PERMISSION, wantsRing, wantsRingBack } from '../public/assets/ui.js';
import { addDays, closedOn, closedTime, endOf, mondayOf, openTimes, partsOfDay, timesProblem, weekInWords, weekName } from '../public/assets/diary.js';
import { beside, headline, lastSent, monthsBack } from '../public/assets/report.js';

const phoneOf = (i) => `+9198${String(10000000 + i)}`;
const hour = 3600000;
// One finished call as the voice engine would report it, without going through a webhook.
const finished = (clientId, i, over = {}, at = new Date()) => processCallEvent({
  kind: 'completed', engine: 'bolna', callId: `s-${clientId}-${i}`, clientId, agentKey: 'receptionist', direction: 'inbound', fromNumber: phoneOf(i), seconds: 60,
  transcript: 'assistant: Namaste\nuser: GST registration karana hai', extracted: { name: `Caller ${i}` }, vars: {}, ...over,
}, { now: at });

// ---------------------------------------------------------------- both stores search alike
const stores = [['file', async () => { const dir = tmpDir(); const s = createFileDb({ dir }); return { s, undo: async () => { await s.close(); fs.rmSync(dir, { recursive: true, force: true }); } }; }]];
if (process.env.TEST_DATABASE_URL) stores.push(['postgres', async () => { const schema = testSchema('s'); const s = await createPgDb({ url: process.env.TEST_DATABASE_URL, schema }); return { s, undo: async () => { await s.close(); await dropSchema(schema); } }; }]);
for (const [name, make] of stores) {
  test(`search[${name}]: finds a text inside a field, whatever its capitals, and takes %, _ and \\ literally`, async () => {
    const { s, undo } = await make();
    try {
      const rows = { a: { c: 'x', name: 'Rakesh Sharma', number: '+919829012345' }, b: { c: 'x', name: 'राकेश शर्मा', number: '+919829099999' }, c: { c: 'x', name: '50% off_er \\ "q"', number: '+971501234567' }, d: { c: 'y', name: 'RAKESH of another client', number: '+919829012345' }, e: { c: 'x', number: '+919000000000' }, f: { c: 'x', name: null, number: 'Écran ÉTÉ' } };
      let i = 0; for (const [id, doc] of Object.entries(rows)) await s.put('leads', id, { ...doc, at: `2026-07-0${++i}T00:00:00Z` });
      const find = async (search, where = { c: 'x' }) => { const got = (await s.list('leads', { where, search, dir: 'asc' })).map((r) => r.id).join(''); assert.equal(await s.count('leads', where, { search }), got.length, 'the count agrees with the list'); return got; };
      assert.equal(await find([['name', 'rakesh']]), 'a', 'capitals do not matter, and the other client is not searched');
      assert.equal(await find([['name', 'RAKESH']], {}), 'ad');
      assert.equal(await find([['name', 'राकेश']]), 'b');
      assert.equal(await find([['name', '%']]), 'c'); assert.equal(await find([['name', '_']]), 'c'); assert.equal(await find([['name', '\\']]), 'c'); assert.equal(await find([['name', '"q"']]), 'c');
      assert.equal(await find([['name', 'sharma'], ['number', '97150']]), 'ac', 'one field that fits is enough');
      assert.equal(await find([['number', 'écran']]), '', 'only A to Z are read without regard to capitals, in both stores');
      assert.equal(await find([['number', 'cran ÉT']]), 'f');
      assert.equal(await find(null), 'abcef', 'no search is every row');
      assert.equal((await s.list('leads', { where: { c: 'x' }, search: [['number', '+91']], dir: 'asc', limit: 1, offset: 1 }))[0].id, 'b', 'paging counts the rows that were found');
      for (const bad of [[], [['name', '']], [["name' or 1=1 --", 'x']], [['name', 5]], 'name', [['name', '\u0000']]]) { await assert.rejects(s.list('leads', { search: bad }), /bad search/); await assert.rejects(s.count('leads', {}, { search: bad }), /bad search/); }
    } finally { await undo(); }
  });

  test(`getMany[${name}]: answers the records that exist, in the order they were asked for`, async () => {
    const { s, undo } = await make();
    try {
      for (const id of ['a', 'b', 'c']) await s.put('suppression', id, { n: id });
      assert.deepEqual(await s.getMany('suppression', ['c', 'nope', 'a']), [{ id: 'c', n: 'c' }, { id: 'a', n: 'a' }]);
      assert.deepEqual(await s.getMany('suppression', []), []);
    } finally { await undo(); }
  });
}

// ---------------------------------------------------------------- the lists of the API
async function twoClients(env) {
  const a = await createClient({ name: 'Asha Clinic', vertical: 'clinic', tier: 'growth', status: 'active' }, 'test');
  const b = await createClient({ name: 'Bright Motors', vertical: 'ca_tax', tier: 'growth', status: 'active' }, 'test');
  return { a: a.client.id, b: b.client.id, A: { 'x-api-key': a.apiKey }, B: { 'x-api-key': b.apiKey }, env };
}

test('lists: search by number or name, 50 at a time, and only ever inside the own account', async () => {
  const env = await boot({ seedData: false });
  try {
    const { a, b, A, B } = await twoClients(env);
    for (let i = 0; i < 7; i++) await finished(a, i, i === 3 ? { extracted: { name: 'Meena Kumari' } } : {}, new Date(Date.now() - i * 60000));
    await finished(b, 3, { extracted: { name: 'Meena Kumari' } });
    const q = async (path, h) => { const r = await env.get(path, h); assert.equal(r.status, 200, r.text); return r.json; };
    const page = await q('/api/v1/calls?limit=3&offset=3', A);
    assert.deepEqual([page.calls.length, page.total], [3, 7]); assert.equal(page.calls[0].customer, phoneOf(3));
    for (const typed of ['meena', 'MEENA KUM', ' Meena  Kumari ']) assert.deepEqual((await q(`/api/v1/calls?q=${encodeURIComponent(typed)}`, A)).calls.map((c) => c.clientId), [a], typed);
    // The number is found however it is typed: with a space, a dash, the 0 of a landline habit, the country code, Hindi digits, or only its end.
    for (const typed of ['98100 00003', '9810-000003', '098100 00003', '+91 98100 00003', '91 9810000003', '0000003', '९८१००००००३']) assert.deepEqual((await q(`/api/v1/calls?q=${encodeURIComponent(typed)}`, A)).calls.map((c) => c.customer), [phoneOf(3)], typed);
    // Some Hindi keyboards send ड़ as one sign, others as ड and a dot. Both look alike, so both find the name.
    await finished(a, 50, { extracted: { name: 'राठौ\u0921\u093c' } }); assert.equal((await q(`/api/v1/calls?q=${encodeURIComponent('राठौ\u095c')}`, A)).total, 1); await db.del('calls', `bolna:s-${a}-50`); await db.del('leads', `${a}:${phoneOf(50)}`);
    assert.equal((await q('/api/v1/calls?q=%25', A)).total, 0, 'a % is a percent sign, not "anything"');
    assert.equal((await q('/api/v1/calls?q=', A)).total, 7, 'an empty box is no search');
    assert.equal((await q(`/api/v1/calls?q=${'x'.repeat(5000)}`, A)).total, 0, 'a very long text is cut, not refused');
    assert.equal((await env.get('/api/v1/calls?q=a&q=b', A)).status, 400);
    assert.equal((await q('/api/v1/calls?q=meena&direction=outbound', A)).total, 0, 'the filters go on working beside a search');
    // The same person at another client is never shown, not even by asking for its id.
    assert.deepEqual((await q(`/api/v1/calls?q=meena&clientId=${a}`, B)).calls.map((c) => c.clientId), [b]);
    // Every call with one person: what a lead's window shows. Not a number: refused, never "calls without a number".
    assert.deepEqual((await q(`/api/v1/calls?number=${encodeURIComponent('98100 00003')}`, A)).calls.map((c) => c.clientId), [a]);
    assert.equal((await env.get('/api/v1/calls?number=abc', A)).status, 400);

    const leads = await q('/api/v1/leads?limit=2&offset=1', A);
    assert.deepEqual([leads.leads.length, leads.total], [2, 7]);
    assert.deepEqual((await q('/api/v1/leads?q=kumari', A)).leads.map((l) => l.number), [phoneOf(3)]);
    assert.deepEqual((await q('/api/v1/leads?q=00003', B)).leads.map((l) => l.clientId), [b]);
    const warm = (await q('/api/v1/leads', A)).leads[0].temperature;
    assert.equal((await q(`/api/v1/leads?temperature=${warm}`, A)).total + (await q('/api/v1/leads?temperature=nothing', A)).total, (await q('/api/v1/leads', A)).leads.filter((l) => l.temperature === warm).length);

    const all = await q('/api/admin/calls?q=meena', ADMIN);
    assert.deepEqual([all.total, new Set(all.calls.map((c) => c.clientId)).size], [2, 2], 'the reseller searches every client');
    assert.equal((await q(`/api/admin/calls?q=meena&clientId=${b}`, ADMIN)).total, 1);
    assert.ok(all.calls.every((c) => c.transcript === undefined), 'a list never carries transcripts');
    assert.equal((await env.get('/api/admin/calls?q=meena', A)).status, 401);
  } finally { await env.close(); }
});

test('lists: a number on the do-not-call list is marked, so no screen offers to ring it', async () => {
  const env = await boot({ seedData: false });
  try {
    const { a, b, A, B } = await twoClients(env);
    for (const id of [a, b]) for (let i = 0; i < 3; i++) await finished(id, i, { transcript: 'user: mujhe manager se baat karni hai' });
    await compliance.addSuppression(a, phoneOf(0), 'manual'); await compliance.addSuppression('*', phoneOf(1), 'manual');
    await compliance.addSuppression(a, phoneOf(2), 'manual', { days: -1 }); // an entry that has run out blocks nobody
    const marked = (rows) => rows.filter((r) => r.doNotCall).map((r) => r.customer || r.number || r.to).sort();
    assert.deepEqual(marked((await env.get('/api/v1/calls', A)).json.calls), [phoneOf(0), phoneOf(1)]);
    assert.deepEqual(marked((await env.get('/api/v1/calls', B)).json.calls), [phoneOf(1)], 'the list of one client says nothing to another');
    assert.deepEqual(marked((await env.get('/api/v1/followups', A)).json.followups), [phoneOf(0), phoneOf(1)]);
    assert.deepEqual(marked((await env.get('/api/v1/leads', A)).json.leads), [phoneOf(0), phoneOf(1)]);
    assert.equal((await env.get('/api/admin/calls', ADMIN)).json.calls.filter((c) => c.doNotCall).length, 3);
    const one = (await env.get('/api/v1/calls', A)).json.calls.find((c) => c.customer === phoneOf(0));
    assert.equal((await env.get(`/api/v1/calls/${one.engine}/${one.callId}`, A)).json.call.doNotCall, true);
    assert.equal((await db.get('calls', `${one.engine}:${one.callId}`)).doNotCall, undefined, 'it is worked out for the answer, never saved');
    const camp = await env.post('/api/v1/campaigns', { name: 'Reminders', agent: 'appointment', csv: `phone,customer_name,expert,date,time\n${[0, 2].map((i) => `${phoneOf(i)},Asha,Dr Rao,Monday,11 am`).join('\n')}` }, A);
    assert.equal(camp.status, 201, camp.text);
    assert.deepEqual(marked((await env.get(`/api/v1/campaigns/${camp.json.campaign.id}`, A)).json.contacts), [phoneOf(0)]);
  } finally { await env.close(); }
});

test('lists: somebody who may have asked for no more calls is marked wherever they are listed, until that call has been listened to', async () => {
  const env = await boot({ seedData: false });
  try {
    const { a, A, B, b } = await twoClients(env);
    const unsure = { transcript: 'assistant: Namaste\nuser: GST registration karana hai. abhi call mat karo, kaam hai', extracted: { name: 'Ramesh', opt_out: 'unsure' } };
    await finished(a, 1, unsure, new Date(Date.now() - 5 * hour));
    await finished(a, 101, { fromNumber: phoneOf(1) }, new Date(Date.now() - hour)); // the same person rang again about something else
    await finished(a, 2); await finished(b, 1);
    const marked = (rows) => rows.filter((r) => r.listenFirst).map((r) => r.customer || r.number || r.to);
    const get = async (path, h = A) => (await env.get(path, h)).json;
    assert.deepEqual(marked((await get('/api/v1/calls')).calls), [phoneOf(1), phoneOf(1)], 'the later call says it as well');
    assert.deepEqual(marked((await get('/api/v1/leads')).leads), [phoneOf(1)]);
    assert.deepEqual(marked((await get('/api/admin/calls', ADMIN)).calls).length, 2, 'the same number at another client is not marked');
    assert.deepEqual(marked((await get('/api/v1/calls', B)).calls), []);
    assert.equal((await get(`/api/v1/calls/bolna/s-${a}-101`)).call.listenFirst, true);
    const camp = await env.post('/api/v1/campaigns', { name: 'Reminders', agent: 'appointment', csv: `phone,customer_name,expert,date,time\n${[1, 2].map((i) => `${phoneOf(i)},Asha,Dr Rao,Monday,11 am`).join('\n')}` }, A);
    assert.deepEqual(marked((await get(`/api/v1/campaigns/${camp.json.campaign.id}`)).contacts), [phoneOf(1)]);
    // On the do-not-call list there is nothing left to find out; and once the call is handled, the mark is gone.
    await compliance.addSuppression(a, phoneOf(1), 'manual');
    assert.deepEqual((await get('/api/v1/leads')).leads.filter((l) => l.number === phoneOf(1)).map((l) => [l.doNotCall, l.listenFirst]), [[true, undefined]]);
    await compliance.removeSuppression(a, phoneOf(1));
    assert.equal((await env.post(`/api/v1/calls/bolna/s-${a}-1/followup`, {}, A)).status, 200);
    assert.deepEqual(marked((await get('/api/v1/leads')).leads), []);
  } finally { await env.close(); }
  // The downloaded file says it too: whoever works through it has no notice to read.
  const col = (name, r) => callCols((k) => k).find(([n]) => n === name)[1](r), waiting = { followUp: 'open', followUpKind: 'callback' };
  assert.equal(col('What to do', { ...waiting, optOutCheck: 'stop' }), 'Listen to the call before ringing back'); assert.equal(col('What to do', { ...waiting, listenFirst: true }), 'Listen to the call before ringing back');
  assert.match(col('On the do-not-call list', { listenFirst: true }), /^Not yet, but .*listen/); assert.equal(col('On the do-not-call list', { listenFirst: true, doNotCall: true }), 'Yes'); assert.equal(col('On the do-not-call list', {}), 'No');
});

test('lists: every blocked number can be found, however many there are, and a list that is cut says how many there are in all', async () => {
  const env = await boot({ seedData: false });
  try {
    const { a, b, A, B } = await twoClients(env);
    for (let i = 0; i < 4; i++) await compliance.addSuppression(a, phoneOf(i), 'manual');
    await compliance.addSuppression(b, phoneOf(9), 'manual');
    const get = async (q, h = A) => { const r = await env.get(`/api/v1/suppression${q}`, h); assert.equal(r.status, 200, r.text); return [r.json.suppression.map((s) => s.number), r.json.total]; };
    assert.deepEqual((await get('?limit=3&offset=3')).map((x) => x.length ?? x), [1, 4]);
    for (const typed of ['98100 00002', '९८१०००००02', '00002']) assert.deepEqual(await get(`?q=${encodeURIComponent(typed)}`), [[phoneOf(2)], 1], typed);
    assert.deepEqual(await get(`?q=${encodeURIComponent(phoneOf(9))}`), [[], 0], 'never the list of another client'); assert.deepEqual(await get('?q=Rakesh'), [[], 0], 'a word is simply not found');
    assert.deepEqual((await get('', B))[1], 1);
    for (let i = 0; i < 3; i++) await db.put('site_leads', `l${i}`, { name: `E${i}`, phone: i ? phoneOf(i) : null, at: new Date().toISOString() });
    assert.equal((await env.get('/api/admin/site-leads', ADMIN)).json.total, 3);
    const log = (await env.get('/api/admin/audit?limit=1', ADMIN)).json; assert.deepEqual([log.audit.length, log.total], [1, await db.count('audit')]);
  } finally { await env.close(); }
});

test('follow-ups: marking keeps who, when and the note, and handled ones can be listed', async () => {
  const env = await boot({ seedData: false });
  try {
    const { a, A } = await twoClients(env);
    for (let i = 0; i < 4; i++) await finished(a, i, { transcript: 'user: mujhe manager se baat karni hai' }, new Date(Date.now() - i * hour));
    const open = (await env.get('/api/v1/followups?limit=2&offset=1', A)).json;
    assert.deepEqual([open.followups.map((c) => c.customer), open.total], [[phoneOf(1), phoneOf(2)], 4]);
    const c = open.followups[0];
    assert.equal((await env.post(`/api/v1/calls/${c.engine}/${c.callId}/followup`, { note: 'Rang back. Coming on Monday. - Sunita' }, A)).status, 200);
    const again = await env.post(`/api/v1/calls/${c.engine}/${c.callId}/followup`, { note: 'other' }, A);
    assert.equal(again.status, 409); assert.equal(again.json.call.followUpNote, 'Rang back. Coming on Monday. - Sunita');
    // The date in the answer is read by a person in India: half past seven in the evening in London is the next day here.
    await db.patch('calls', `${c.engine}:${c.callId}`, { followUpAt: '2026-08-10T19:30:00.000Z' });
    assert.match((await env.post(`/api/v1/calls/${c.engine}/${c.callId}/followup`, {}, A)).json.error, /on 2026-08-11\b/);
    const done = (await env.get('/api/v1/calls?followUp=done', A)).json;
    assert.equal(done.total, 1);
    assert.deepEqual([done.calls[0].followUpNote, done.calls[0].followUpBy], ['Rang back. Coming on Monday. - Sunita', `client:${a}`]); assert.ok(Date.parse(done.calls[0].followUpAt));
    assert.equal((await env.get('/api/admin/calls?followUp=open', ADMIN)).json.total, 3);
  } finally { await env.close(); }
});

test('downloads: one line in the activity log says what and how many, and nothing about the people', async () => {
  const env = await boot({ seedData: false });
  try {
    const { a, A } = await twoClients(env);
    const log = async () => (await env.get('/api/admin/audit?action=list.download', ADMIN)).json.audit;
    assert.equal((await env.post('/api/v1/downloads', { what: 'leads', rows: 312, note: 'Rakesh +919829012345' }, A)).status, 200);
    assert.deepEqual((await log()).map((x) => [x.actor, x.target, x.detail]), [[`client:${a}`, a, { what: 'leads', rows: 312 }]]);
    assert.equal((await env.post('/api/admin/downloads', { what: 'calls', rows: 5000 }, ADMIN)).status, 200);
    assert.equal((await log())[0].target, 'every client');
    for (const bad of [{ what: 'secrets', rows: 1 }, { what: 'calls' }, { what: 'calls', rows: -1 }, { what: 'calls', rows: 5001 }, { what: 'calls', rows: 1.5 }, { what: 'calls', rows: '3' }, { what: 'toString', rows: 1 }, {}]) assert.equal((await env.post('/api/v1/downloads', bad, A)).status, 400, JSON.stringify(bad));
    assert.equal((await env.post('/api/v1/downloads', { what: 'leads', rows: 1 }, {})).status, 401);
    assert.equal((await env.post('/api/admin/downloads', { what: 'leads', rows: 1 }, A)).status, 401);
    assert.equal((await log()).length, 2, 'a refused request writes nothing');
  } finally { await env.close(); }
});

// ---------------------------------------------------------------- figures
test('figures: today first, and the month beside the same days of the month before', async () => {
  const env = await boot({ seedData: false });
  try {
    const { a, b, A } = await twoClients(env);
    const today = compliance.ist().day, [y, m, d] = today.split('-').map(Number);
    const at = (year, month, date) => new Date(Date.UTC(year, month - 1, date, 6)); // 11:30 in India
    await finished(a, 1, { transcript: 'user: mujhe manager se baat karni hai' });
    await finished(a, 2, { transcript: 'user: mujhe aaj hi chahiye, urgent hai, details bhej do' });
    await processCallEvent({ kind: 'failed', engine: 'bolna', callId: 'f1', clientId: a, agentKey: 'appointment', direction: 'outbound', toNumber: phoneOf(9), failureReason: 'no-answer' });
    await finished(b, 3, { transcript: 'user: mujhe manager se baat karni hai' });
    // The month before: one call on the 1st (always inside "the same days"), one on its last day (inside only when today is that late in the month).
    const before = m === 1 ? [y - 1, 12] : [y, m - 1], last = new Date(Date.UTC(before[0], before[1], 0)).getUTCDate();
    await finished(a, 11, { transcript: 'user: mujhe manager se baat karni hai' }, at(...before, 1)); await finished(a, 12, { seconds: 120 }, at(...before, last));
    const s = (await env.get('/api/v1/stats', A)).json;
    assert.equal(s.today.day, today); assert.deepEqual([s.today.answered, s.today.notConnected], [2, 1]);
    assert.equal(s.today.toCallBack, (await env.get('/api/v1/followups', A)).json.total, 'everyone waiting, however long ago they rang'); assert.equal(s.today.toCheck, 0);
    assert.ok(s.today.hotLeads >= 1, 'an urgent caller is a hot lead');
    const whole = d >= last;
    assert.deepEqual([s.before.month, s.before.days, s.before.answered, s.before.minutes], [`${before[0]}-${String(before[1]).padStart(2, '0')}`, whole ? null : d, whole ? 2 : 1, whole ? 3 : 1]);
    // A finished month is set beside the whole month before it, a month that has not started beside nothing.
    const past = (await env.get(`/api/v1/stats?month=${s.before.month}`, A)).json;
    assert.deepEqual([past.completed, past.before.days, past.before.answered], [2, null, 0]);
    assert.equal((await env.get(`/api/v1/stats?month=${y + 1}-01`, A)).json.before, null);
    const o = (await env.get('/api/admin/overview', ADMIN)).json;
    assert.equal(o.totals.today.answered, 3, 'the reseller sees every client'); assert.equal(o.totals.before.month, s.before.month); assert.ok(Array.isArray(o.recentAlerts) && o.recentAlerts.length);
  } finally { await env.close(); }
});

test('figures: a comparison is a plain sentence, and only made when there is something to compare with', () => {
  const nov = { month: '2026-11', days: 24, answered: 31 };
  assert.equal(versus(43, nov, 'answered'), '12 more than by 24 November (31)');
  assert.equal(versus(20, nov, 'answered'), '11 fewer than by 24 November (31)');
  assert.equal(versus(31, nov, 'answered'), 'the same as by 24 November');
  assert.equal(versus(43, { ...nov, days: null }, 'answered'), '12 more than in November (31)');
  assert.equal(versus(43, null, 'answered'), ''); assert.equal(versus(3, { ...nov, answered: 2 }, 'answered'), '', 'two calls last month say nothing about this one');
});

// ---------------------------------------------------------------- the file that is downloaded
test('csv: opens in Excel with Hindi readable, and no cell can run as a formula', () => {
  for (const bad of ['=HYPERLINK("http://x")', '+1+1', '-2', '@SUM(A1)', '\t=1', '\r=1', '\n=1', '\u0000=1', '\u0001x', ' =1+1']) assert.equal(csvCell(bad).replace(/^"/, '')[0], '\'', JSON.stringify(bad));
  assert.equal(csvCell('Rakesh, "Raja"'), '"Rakesh, ""Raja"""'); assert.equal(csvCell('line one\nline two'), 'line one line two', 'one person is one line');
  assert.equal(csvCell(null), ''); assert.equal(csvCell(undefined), ''); assert.equal(csvCell(0), '0'); assert.equal(csvCell(-5), '-5', 'a number of ours is a number'); assert.equal(csvCell('राकेश'), 'राकेश');
  const text = toCsv([['Name', (r) => r.name], ['Length', (r) => r.s]], [{ name: '=cmd|x', s: 3 }, { name: 'मीना', s: 4 }]);
  assert.equal(text, '\uFEFFName,Length\r\n\'=cmd|x,3\r\nमीना,4\r\n');
  // India time, in the order Excel reads as a date everywhere.
  assert.equal(csvDate('2026-12-24T20:00:00.000Z'), '2026-12-25 01:30'); assert.equal(csvDate(null), ''); assert.equal(csvDate('nonsense'), '');
  // An Indian number is written the way it is dialled; Excel would turn +919829012345 into 9.19829E+11.
  assert.equal(csvPhone('+919829012345'), '98290 12345'); assert.equal(csvCell(csvPhone('+971501234567')), '\'+971501234567'); assert.equal(csvPhone(''), '');
});

test('tap to call: only a real number becomes a link', () => {
  assert.equal(telHref('+919829012345'), 'tel:+919829012345'); assert.equal(telHref('98290 12345'), 'tel:+919829012345'); assert.equal(waHref('+919829012345'), 'https://wa.me/919829012345');
  for (const bad of ['', null, undefined, 'abc', '12', 'javascript:alert(1)', '+91']) { assert.equal(telHref(bad), null); assert.equal(waHref(bad), null); }
  // Somebody who asked for a ring and has been blocked since is not to be rung: such a call is "handled", not "called back".
  const waiting = { followUp: 'open', followUpKind: 'callback' };
  assert.equal(wantsRingBack(waiting), true); assert.equal(wantsRingBack({ ...waiting, doNotCall: true }), false); assert.equal(wantsRingBack({ ...waiting, followUpKind: 'check' }), false);
  const inFile = callCols((k) => k).find(([name]) => name === 'What to do')[1];
  assert.equal(inFile(waiting), 'Ring back'); assert.equal(inFile({ ...waiting, doNotCall: true }), 'Do not ring back'); assert.equal(inFile({}), '');
});

// ---------------------------------------------------------------- the diary and the report
test('diary: days, weeks and times are written the way people say them', () => {
  assert.equal(atTime({ day: '2026-12-26', time: '11:00' }), 'Saturday 26 December, 11:00 am');
  assert.deepEqual(['00:00', '00:30', '12:00', '12:05', '21:30', '24:00'].map(clockTime), ['12:00 am', '12:30 am', '12:00 pm', '12:05 pm', '9:30 pm', '12 midnight']);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01'); assert.equal(addDays('2028-03-01', -1), '2028-02-29');
  assert.deepEqual(['2026-12-21', '2026-12-25', '2026-12-27', '2026-12-28'].map(mondayOf), ['2026-12-21', '2026-12-21', '2026-12-21', '2026-12-28'], 'Sunday is the last day of its week');
  assert.equal(weekName('2026-12-21'), '21 to 27 December 2026'); assert.equal(weekName('2026-11-30'), '30 November to 6 December 2026');
  assert.equal(weekName('2026-12-28'), '28 December 2026 to 3 January 2027');
  assert.equal(openTimes([['10:00', '14:00'], ['17:00', '24:00']]), '10:00 am to 2:00 pm and 5:00 pm to 12 midnight'); assert.equal(openTimes([['00:00', '24:00']]), 'all day');
  assert.equal(named('booked'), 'Booked'); assert.ok(![bookedLine({}), bookedLine({ bookings: [] })].flat().some(Boolean), 'a call without an appointment has no such line');
});

test('diary: a closed time is named in India time, for one day of it and as a whole', () => {
  const at = (day, time) => new Date(`${day}T${time}:00+05:30`).toISOString();
  const lunch = { start: at('2026-12-26', '12:00'), end: at('2026-12-26', '14:00') }, whole = { start: at('2026-12-31', '00:00'), end: at('2027-01-02', '00:00') }, trip = { start: at('2026-12-28', '15:00'), end: at('2026-12-30', '11:00') };
  assert.equal(closedOn(lunch, '2026-12-26'), 'Closed 12:00 pm to 2:00 pm'); assert.equal(closedTime(lunch), 'Saturday 26 December, 12:00 pm to 2:00 pm');
  assert.equal(closedOn(whole, '2027-01-01'), 'Closed all day'); assert.equal(closedTime(whole), 'Thursday 31 December to Friday 1 January', 'the midnight it ends at is not one more day');
  assert.equal(closedTime({ ...whole, end: at('2027-01-01', '00:00') }), 'Thursday 31 December, all day');
  assert.deepEqual(['2026-12-28', '2026-12-29', '2026-12-30'].map((d) => closedOn(trip, d)), ['Closed 3:00 pm to 12 midnight', 'Closed all day', 'Closed 12:00 am to 11:00 am']);
  assert.equal(closedTime(trip), 'Monday 28 December, 3:00 pm, to Wednesday 30 December, 11:00 am');
});

test('diary: opening times that cannot be meant are named, at the box where they are', () => {
  const where = (times) => timesProblem(times)?.slice(0, 2) ?? null;
  assert.equal(where([]), null); assert.equal(where([['10:00', '14:00'], ['17:00', '21:00']]), null); assert.equal(where([['10:00', '14:00'], ['14:00', '18:00']]), null, 'one may follow the other');
  assert.deepEqual(where([['10:00', '']]), [0, 'to']); assert.deepEqual(where([['10:00', '14:00'], ['', '18:00']]), [1, 'from']);
  assert.deepEqual(where([['21:00', '02:00']]), [0, 'to']); assert.deepEqual(where([['10:00', '10:00']]), [0, 'to']);
  assert.deepEqual(where([['17:00', '21:00'], ['10:00', '18:00']]), [0, 'from'], 'in whatever order they were entered');
  assert.equal(where([['18:00', '00:00']]), null, 'midnight is the end of the day'); assert.equal(endOf('00:00'), '24:00'); assert.equal(endOf('18:00'), '18:00');
});

test('diary: other opening hours than the diary has are noticed, and can be taken over', async () => {
  const env = await boot();
  try {
    const c = await createClient({ name: 'Clinic H', vertical: 'clinic', tier: 'growth', status: 'active', profile: { hours: 'Mon-Sat 10 am to 7 pm' } }, 'test'), key = { 'x-api-key': c.apiKey };
    const diary = async () => (await env.get('/api/v1/diary?days=1', key)).json, say = (hours) => env.patch('/api/v1/me/profile', { hours }, key);
    assert.equal((await diary()).otherHours, null, 'a diary that is off books nothing, so nothing is said');
    assert.equal((await env.patch('/api/v1/diary?days=1', { on: true }, key)).status, 200);
    assert.equal((await diary()).otherHours, null, 'the same times');
    assert.equal((await say('Mon-Sat 10 am to 2 pm and 5 pm to 9 pm')).status, 200);
    const d = await diary(), week = d.otherHours.week;
    assert.deepEqual(week.mon, [['10:00', '14:00'], ['17:00', '21:00']]); assert.deepEqual(d.settings.week.mon, [['10:00', '19:00']], 'the diary itself is not changed by the line');
    assert.equal(weekInWords(week), 'Monday to Saturday 10 am to 2 pm and 5 pm to 9 pm, Sunday closed');
    assert.equal((await env.patch('/api/v1/diary?days=1', { week }, key)).json.otherHours, null, 'taken over: nothing is left to say');
    await say('open mostly in the mornings'); assert.deepEqual((await diary()).otherHours, { week: null }, 'a line that cannot be read as times is not taken for the same times');
    await say(''); assert.equal((await diary()).otherHours, null);
  } finally { await env.close(); }
  assert.equal(hoursBeside({ diary: { on: true, kind: 'calcom' } }, 'Mon-Fri 9 am to 5 pm'), null, 'Cal.com keeps its own times');
  const days = { mon: [['09:30', '17:00']], tue: [['09:30', '17:00']], wed: [], thu: [['00:00', '24:00']], fri: [], sat: [], sun: [] };
  assert.equal(weekInWords(days), 'Monday and Tuesday 9:30 am to 5 pm, Wednesday closed, Thursday all day, Friday to Sunday closed');
});

test('diary: the free times of a day stand under morning, afternoon and evening, and none is left out', () => {
  const list = Array.from({ length: 48 }, (_, i) => i * 30), parts = partsOfDay(list);
  assert.deepEqual(parts.map(([name, l]) => [name, l[0], l.at(-1)]), [['Morning', 0, 690], ['Afternoon', 720, 990], ['Evening', 1020, 1410]]);
  assert.deepEqual(parts.flatMap(([, l]) => l), list); assert.deepEqual(partsOfDay([1080]).map(([name]) => name), ['Evening'], 'a part without a free time has no heading');
});

test('sign-in: the key is found in whatever was pasted, and something without one is never sent', () => {
  const key = `tcck_${'aB3-'.repeat(8)}`;
  for (const pasted of [key, ` ${key}\n`, `${key}\u200b`, `Aapki chaabi: ${key} — dhanyavaad`, `"${key}".`, key.replace('tcck', 'Tcck')]) assert.equal(clientKey(pasted), key, pasted);
  for (const wrong of ['', 'मेरी चाबी', 'hello “there”', '9829012345']) assert.equal(clientKey(wrong), '', wrong);
});

test('campaign list: an Excel file is named as one, and the column "permission" reaches the service', async () => {
  const file = (name, ...bytes) => new File([new Uint8Array(bytes)], name);
  for (const f of [file('list.xlsx', 1, 2), file('list.XLS', 1), file('list.csv', 0x50, 0x4b, 3, 4), file('list.txt', 0xd0, 0xcf, 0x11)]) await assert.rejects(listFrom(f), /This is an Excel file/, f.name);
  assert.equal(await listFrom(new File(['phone,name\n9829012345,मीना\n'], 'list.csv')), 'phone,name\n9829012345,मीना\n');
  assert.equal(await listFrom(new File([Buffer.from('\ufeffphone\tname\n1\tA', 'utf16le')], 'list.txt')), 'phone\tname\n1\tA', 'as Excel saves "Unicode text"');
  assert.equal(listToSend(`phone,service,${PERMISSION}\n1,permission,form\n`), 'phone,service,consent_ref\n1,permission,form\n', 'only the heading is renamed');
  assert.equal(listToSend('\n"Phone";"Permission"\n1;x'), '\n"Phone";"consent_ref"\n1;x'); assert.equal(listToSend('phone,consent_ref,permission\n1,a,b'), 'phone,consent_ref,permission\n1,a,b');
  const env = await boot();
  try {
    const c = await createClient({ name: 'Clinic L', vertical: 'clinic', tier: 'growth', status: 'active' }, 'test'), key = { 'x-api-key': c.apiKey };
    const r = await env.post('/api/v1/campaigns', { name: 'Old patients', agent: 'reactivation', csv: listToSend('phone,customer_name,service,permission\n9829400001,Meena,cleaning,form of 12 May\n'), start: false }, key);
    assert.equal(r.status, 201, r.text);
    assert.deepEqual((await db.list('campaign_contacts', { where: { campaignId: r.json.campaign.id } })).map((x) => x.consentRef), ['form of 12 May']);
  } finally { await env.close(); }
});

test('voice: the screens know the usual voice of every trade, and which names do not go with it', () => {
  assert.deepEqual(USUAL_VOICE, Object.fromEntries(Object.values(VERTICALS).map((v) => [v.key, v.voice])));
  assert.deepEqual(['Suresh', ' neha ', 'Rahul ji', 'Kiran', ''].map(voiceOfName), ['male', 'female', 'male', null, null], 'a name both can have is never asked about');
  for (const v of Object.values(VERTICALS)) assert.ok([null, v.voice].includes(voiceOfName(v.persona)), `${v.persona} goes with the voice of ${v.key}`);
  // Nobody is asked about a name that fits, one that both can have, an empty box, or a voice nobody knows.
  for (const [name, has] of [['Nisha', 'female'], ['Rahul', 'male'], ['Kiran', 'male'], ['', 'male'], ['Nisha', undefined]]) assert.equal(nameFits(name, has, '', () => assert.fail('nothing was asked')), true, `${name}, ${has}`);
});

test('follow-ups: something that was agreed is handled, and only somebody who waits for a ring is called back', () => {
  const call = (followUpKind, over = {}) => ({ followUp: 'open', followUpKind, customer: '+919829012345', ...over });
  assert.deepEqual([undefined, 'callback', 'to_do', 'check', 'data_request'].map((k) => doneWord(call(k))), ['Called back', 'Called back', 'Handled', 'Handled', 'Handled']);
  assert.ok(wantsRingBack(call('to_do')), 'the number is still there to ring'); assert.ok(!wantsRing(call('to_do')));
});

// ---------------------------------------------------------------- the website in two languages
test('website: every sentence that the page or the server says has its Hindi', async () => {
  const read = (f) => fs.readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'), page = read('index.html'), site = read('assets/site.js'), talk = read('assets/try.js');
  for (const v of Object.values(VERTICALS)) { const s = sampleLine(v.key); for (const x of [s.line, s.label, v.label, v.persona]) assert.ok(HINDI[x], `${v.key}: ${x}`); }
  const text = (s) => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  for (const [, tag, inside] of page.matchAll(/<(\w+)(?=[^>]*\sdata-t[\s>])[^>]*>([\s\S]*?)<\/\1>/g)) assert.ok(HINDI[text(inside)] || !/[a-z]/i.test(text(inside)), `<${tag}> ${text(inside)}`);
  for (const [, quoted] of (site + talk).matchAll(/\bt\(('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g)) { const s = quoted.slice(1, -1).replace(/\\(['"])/g, '$1'); assert.ok(HINDI[s], s); }
  // What the form answers is said through a helper of its own.
  const said = [...site.slice(site.indexOf("$('#lead').addEventListener")).matchAll(/'((?:[^'\\]|\\.)* (?:[^'\\]|\\.)*\.)'/g)].map((m) => m[1]);
  assert.ok(said.length >= 9, 'the answers of the form were found'); for (const s of said) assert.ok(HINDI[s], s);
  // The note under the plans stands on the page and is written again with the server's number of months: one wording.
  const note = text(page.match(/id="plan-terms">([\s\S]*?)<\/p>/)[1]).replace('3 months', '{n} months');
  assert.match(note, /The first month counts as a full calendar month/); assert.ok(HINDI[note], 'the note as it stands in index.html'); assert.ok(site.includes(note.replace(/'/g, "\\'")), 'and the one in site.js');
});

test('website: a request outside calling hours gets the hours as numbers too, so that the page can say them in Hindi', async () => {
  const env = await boot(), h = compliance.ist().hour, start = h < 12 ? 13 : 1, was = { ...process.env };
  try {
    Object.assign(process.env, { SITE_DEMO_CALLS: 'true', CALL_WINDOW_START: String(start), CALL_WINDOW_END: String(start + 5) }); resetRateLimits();
    const { json } = await env.post('/api/public/lead', { name: 'Asha', phone: '9820770012', consent: true, callMe: true });
    assert.equal(json.calling, false); assert.deepEqual(json.hours, { start, end: start + 5 });
    assert.ok(HINDI['We call between {a} and {b}, India time. Our team will call you then.']); assert.equal(hindiHour(13), 'दोपहर 1 बजे');
    process.env.SITE_DEMO_CALLS = 'false'; assert.equal('hours' in (await env.post('/api/public/lead', { name: 'Asha', phone: '9820770013', consent: true, callMe: true })).json, false);
    // A day that has had its fill is not "too many requests from this connection": the page tells the two apart by the code.
    process.env.SITE_LEADS_DAILY_CAP = '2'; const full = await env.post('/api/public/lead', { name: 'Asha', phone: '9820770014', consent: true });
    assert.deepEqual([full.status, full.json.code], [429, 'FULL']); delete process.env.SITE_LEADS_DAILY_CAP; resetRateLimits(); let last; for (let i = 0; i < 6; i++) last = await env.post('/api/public/lead', {}); assert.deepEqual([last.status, last.json.code], [429, undefined]);
  } finally { for (const k of ['SITE_DEMO_CALLS', 'SITE_LEADS_DAILY_CAP', 'CALL_WINDOW_START', 'CALL_WINDOW_END']) { if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; } resetRateLimits(); await env.close(); }
});

test('report: what is not known is said in words, never as a 0, and only like is compared with like', () => {
  const months = monthsBack('2026-12'); assert.deepEqual([months.length, months[0], months[1], months[12]], [13, '2026-12', '2026-11', '2025-12']); assert.equal(monthsBack('2027-01')[1], '2026-12');
  const r = { month: '2026-12', running: true, calls: 53, answered: 43, whileClosed: null, booked: null, messages: 4, waiting: 1, hotLeads: 0, reached: 0, minutes: 129.4, plan: { includedMinutes: 1500, trial: false }, before: { month: '2026-11', days: 25, calls: 48, booked: null, minutes: 121 } };
  const of = (x) => Object.fromEntries(headline(x).map((k) => [k.label, k])), k = of(r);
  assert.equal(k['Calls in all'].note, '5 more than by 25 November (48)');
  assert.deepEqual([k['Came in while closed'].value, k['Appointments booked'].value], ['Not known', 'Diary is off']);
  assert.equal(k['Messages taken'].note, '1 still waits for an answer'); assert.equal(k['Messages taken'].alert, true);
  assert.equal(k['Minutes used'].value, '129'); assert.match(k['Minutes used'].note, /^of 1,500 in the plan, 8 more than/);
  const on = of({ ...r, whileClosed: 0, booked: 0, waiting: 0 }); assert.deepEqual([on['Came in while closed'].value, on['Appointments booked'].value, on['Messages taken'].note], ['0', '0', 'all dealt with'], 'a 0 that is known is shown');
  assert.equal(beside({ ...r, booked: 6 }, 'booked'), '', 'the diary was off the month before'); assert.equal(beside({ ...r, before: null }, 'calls'), '');
  assert.equal(beside({ ...r, before: { ...r.before, days: null } }, 'calls'), '5 more than in November (48)');
});

test('report: each way the sending can have ended has its own words', () => {
  const at = '2026-12-01T05:00:00.000Z', say = (state, detail) => lastSent({ state, at, detail });
  assert.equal(lastSent(null), 'It has not been sent yet.'); assert.match(say('sent'), /^Sent on 1 Dec/); assert.match(lastSent({ state: 'sent', at, to: '+91982****345' }), /^Sent to \+91982\*\*\*\*345 on/);
  assert.match(say('dry'), /Nothing was sent/); assert.match(say('failed', 'The number has no WhatsApp.'), /could not be sent on 1 Dec.*The number has no WhatsApp\.$/); assert.match(say('nothing'), /no calls in that month/);
  assert.equal(say('skipped', 'There is no number.'), 'Not sent. There is no number.', 'nothing had begun, so nothing sounds as if it had'); assert.match(say('sending'), /began on 1 Dec.*never heard/);
  assert.equal(new Set(['sent', 'dry', 'failed', 'skipped', 'nothing', 'sending'].map((s) => say(s, 'x'))).size, 6);
});

test('screens: the pages load their parts from this server only, and every import exists', async () => {
  const env = await boot({ seedData: false });
  try {
    for (const page of ['/admin/', '/portal/']) {
      const r = await env.get(page);
      const csp = r.headers.get('content-security-policy');
      assert.match(csp, /script-src 'self'(;|$)/); assert.match(csp, /connect-src 'self'(;|$)/);
      assert.doesNotMatch(r.text, /<script(?![^>]*src=)/, 'no inline script');
      const seen = new Set(), todo = [/src="([^"]+)"/.exec(r.text)[1]];
      for (let f; (f = todo.pop());) {
        if (seen.has(f)) continue; seen.add(f);
        const js = await env.get(f); assert.equal(js.status, 200, f); assert.equal(js.headers.get('cache-control'), 'no-cache', `${f} is asked for again after an update`);
        assert.doesNotMatch(js.text, /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write|\beval\(/, `${f} puts text on the page as text only`);
        for (const [, path] of js.text.matchAll(/from '([^']+)'/g)) { const u = new URL(path, env.base + f); assert.equal(u.origin, env.base); todo.push(u.pathname); }
      }
      for (const f of ['people', 'lists', 'diary', 'report']) assert.ok(seen.has(`/assets/${f}.js`), `${page} has ${f}`);
    }
    // Clients read these two screens as well, so nothing on them is named the way programmers name it.
    for (const f of ['diary', 'report']) {
      const said = (await env.get(`/assets/${f}.js`)).text.replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(said, /\bAPI\b|\bJSON\b|webhook|\btokens?\b/, f); assert.doesNotMatch(said, /\bdry run\b/i, f);
    }
    // #diary and #report are places of their own in the portal; the console opens both for the client that was chosen.
    const [portal, admin] = await Promise.all(['portal', 'admin'].map(async (f) => (await env.get(`/assets/${f}.js`)).text));
    for (const id of ['diary', 'report']) for (const js of [portal, admin]) assert.match(js, new RegExp(`['"]${id}['"]`));
    for (const js of [portal, admin]) assert.match(js, /bookedLine\(call\)/, 'a call says which appointment was booked on it');
  } finally { await env.close(); }
});

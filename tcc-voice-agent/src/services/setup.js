// The set-up checklist: what is done and what is left before the reseller's own account takes real calls. Every
// entry is worked out from the real state each time it is asked for; nothing is ticked off by hand.
//   state  'done' | 'todo' | 'optional' (not done, and fine without) | 'waiting' (comes by itself after another step)
//   who    'you' (in a browser, on a phone) | 'us' (whoever looks after the server: a setting and a restart)
import { cfg, issuingProblem } from '../config/env.js';
import { db } from '../db/index.js';
import { getEngine } from '../engines/index.js';
import { agentKeysFor, defaultProfile, sampleFacts } from '../verticals/index.js';
import { aiSetup } from './ai.js';
import { listClients, listAgents, isSimulated, findOutdatedAssistants } from './clients.js';
import { ist, isSalesNumber } from './compliance.js';
import { backupProblem, lastBackup } from './backup.js';
import { channelsOn, channelLabel, halfSet, lastDeliveries, notifyTeam } from '../integrations/notify.js';
import { canMessage } from '../integrations/client-message.js';
import { sha256 } from '../util/ids.js';

export const LOW_USD = 2;                 // below this the voice engine's credit is worth a warning
export const RENT_USD = 6;                // the same once a number is rented there: its 5 dollars a month must be in the account on the day
export const STALE_MS = 48 * 3600000;     // a backup older than this is
const HOUR = 3600000, ACCOUNT_MS = 60000, ACCOUNT_WAIT_MS = 8000;
const item = (key, title, state, detail, how = '', who = 'you') => ({ key, title, state, detail, how: state === 'done' ? '' : how, who });
const when = (iso) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const onDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const usd = (n) => `$${Number(n).toFixed(2)}`;
const and = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);

// ---- the voice engine's own account ----
// Asked at most once a minute, however often the page is opened, and everybody who asks meanwhile gets the same
// answer. null: this engine cannot tell. Never more than a sentence comes back, and never the key.
let seen = { key: '', at: 0, answer: null };
export function engineAccount(name, now = Date.now()) {
  const engine = getEngine(name), key = sha256(`${name}:${name === 'elevenlabs' ? cfg.elevenKey : cfg.bolnaKey}`);
  if (seen.answer && seen.key === key && now - seen.at < ACCOUNT_MS) return seen.answer;
  const late = new Promise((r) => setTimeout(r, ACCOUNT_WAIT_MS, { ok: false, error: 'It did not answer in time.' }).unref());
  const ask = async () => {
    try { return (await engine.account?.()) ?? null; }
    catch (e) { return { ok: false, error: e?.status ? `It answered with error ${e.status}.` : 'It could not be reached.' }; }
  };
  seen = { key, at: now, answer: Promise.race([ask(), late]) };
  return seen.answer;
}
export const forgetAccount = () => { seen = { key: '', at: 0, answer: null }; }; // tests
const secretFree = (s) => [cfg.bolnaKey, cfg.elevenKey].filter(Boolean).reduce((t, k) => t.replaceAll(k, '…'), String(s || 'It gave no reason.')).slice(0, 300);

// ---- the entries ----
function address() {
  let host = ''; try { host = new URL(cfg.publicBaseUrl).hostname; } catch { /* not an address at all */ }
  const ok = /^https:\/\//i.test(cfg.publicBaseUrl) && host.includes('.') && !/^[\d.]+$/.test(host);
  return item('address', 'A secure web address', ok ? 'done' : 'todo', ok ? `The service is at ${cfg.publicBaseUrl}.` : `The address is set to ${cfg.publicBaseUrl}. The voice service can only send call results to an https address that everybody can reach.`,
    'Set PUBLIC_BASE_URL to the https address of this site, then restart.', 'us');
}
async function storage() {
  const title = 'Storage for calls and invoices';
  try { await db.ping(); } catch { return item('storage', title, 'todo', 'Storage cannot be reached, so nothing can be saved.', 'Check that the database is running and that DATABASE_URL is right, or that the data folder can be written to.', 'us'); }
  const wrong = await db.problems();
  if (wrong.length) return item('storage', title, 'todo', wrong[0].message, 'Do what the sentence above says. No restart is needed.', 'us');
  return item('storage', title, 'done', db.kind === 'postgres' ? 'Everything is kept in a Postgres database.' : 'Everything is kept in files on this server.');
}
// What is set for ElevenLabs is the ID of a number, which nobody can ring: so it is described, not shown.
const engineOf = (own) => (own?.engine === 'elevenlabs' ? { name: 'elevenlabs', label: 'ElevenLabs', key: cfg.elevenKey, setting: 'ELEVENLABS_API_KEY', number: (own.enginePhoneNumberId || cfg.elevenPhoneNumberId) && 'the number you connected in ElevenLabs' }
  : { name: 'bolna', label: 'Bolna', key: cfg.bolnaKey, setting: 'BOLNA_API_KEY', number: own?.phoneLine?.number || own?.fromNumber || cfg.bolnaFrom, whatsapp: own?.whatsappLine?.number || null });
const lowUsd = (e) => (e.name === 'bolna' && e.number ? RENT_USD : LOW_USD);
const RENT = ' Your phone number there costs 5 dollars a month, and Bolna takes the number away if they are missing on the day.';
async function engineKey(e) {
  const title = 'Connect the voice service';
  if (!e.key) return item('engine', title, 'todo', `${e.label}, which speaks on the phone for you, is not connected yet.`, `${e.name === 'bolna' ? 'Open an account at bolna.ai (it starts with 5 dollars of free credit)' : 'Open an account at elevenlabs.io'}, make an API key there, and have it set on the server as ${e.setting}.`);
  const a = await engineAccount(e.name);
  if (!a) return item('engine', title, 'done', `The ${e.label} key is set. Its credit cannot be read from here, so look at it in your ${e.label} account from time to time.`);
  if (a.dryRun) return item('engine', title, 'waiting', `The ${e.label} key is set. Whether ${e.label} accepts it can be seen once real calls are switched on.`, 'Do the step "Switch on real calls" when you are ready.');
  if (!a.ok) return item('engine', title, 'todo', `${e.label} did not confirm the key. ${secretFree(a.error)}`, `Press "Check again" in a minute. If it stays like this, make a new API key in your ${e.label} account and set it as ${e.setting}.`);
  const credit = typeof a.balanceUsd === 'number' && Number.isFinite(a.balanceUsd) ? a.balanceUsd : null;
  if (credit !== null && credit < lowUsd(e)) return item('engine', title, 'todo', `${e.label} is connected, but only ${usd(credit)} of credit is left. Calls stop when it is used up.${lowUsd(e) === RENT_USD ? RENT : ''}`, `Add credit in your ${e.label} account.`);
  const trial = e.name === 'bolna' && Number(a.maxCalls) > 0 && Number(a.maxCalls) <= 2;
  return item('engine', title, 'done', `${e.label} accepts the key.${credit === null ? '' : ` Credit left: ${usd(credit)}.`}${trial ? ' It looks like a trial account: those can only ring mobiles that you have verified there.' : ''}`);
}
async function assistants(own, e) {
  const title = 'Set up your assistants on the voice service';
  if (!e.key || cfg.dryRun) return item('assistants', title, 'waiting', 'For now they are only simulated. They can be set up on the voice service once it is connected and real calls are switched on.', 'Do those two steps first. Then open your own account under Clients and press "Set up assistants".');
  const want = agentKeysFor(own), live = (await listAgents(own.id)).filter((a) => want.includes(a.key) && a.engine === own.engine && a.engineAgentId && !isSimulated(a));
  if (live.length < want.length) return item('assistants', title, 'todo', `${live.length} of your ${want.length} assistants are on the voice service.`, 'Open your own account under Clients and press "Set up assistants".');
  const old = own.assistantsNeedUpdate || (await findOutdatedAssistants({ mark: false })).some((c) => c.id === own.id);
  return old ? item('assistants', title, 'todo', 'They still use earlier details: something was changed since they were last sent to the voice service.', 'Open your own account under Clients and press "Update assistants".')
    : item('assistants', title, 'done', `All ${want.length} are there, with your latest details.`);
}
const RENT_HOW = 'Rent a +91 number in your Bolna account: about 5 dollars a month, after an identity check. A proprietor chooses the provider Vobiz there and needs PAN and Aadhaar (about five minutes); Plivo is for registered companies. Then open your own account under Clients and connect it under "Phone number": from then on your receptionist answers it. You can test before that: verify your own mobile once in Bolna, and calls to it work without a number.';
function phoneNumber(e) {
  const title = 'A phone number of your own', ok = !!e.number;
  // People can ring by WhatsApp already: a number for ordinary phone calls is then an addition, not a gap.
  if (!ok && e.whatsapp) return item('number', title, 'optional', `People can already reach your assistant with a WhatsApp call to ${e.whatsapp}. For ordinary phone calls it needs a number of its own; until then your calls go out from a number that Bolna shares among its customers, and nobody can ring that one back.`, RENT_HOW);
  return item('number', title, ok ? 'done' : 'todo', ok ? `It is ${e.number}.` : 'There is no number yet that customers can ring, or that your calls come from.',
    e.name === 'bolna' ? RENT_HOW
      : 'Connect a number in your ElevenLabs account and set its ID as ELEVENLABS_PHONE_NUMBER_ID.');
}
// Without a key every call is simulated as well, whatever DRY_RUN says (isDryRun in config/env.js).
const realCalls = (e) => (!cfg.dryRun && !e.key ? item('live', 'Switch on real calls', 'waiting', `Calls are still only simulated, because ${e.label} is not connected yet.`, 'Do the step "Connect the voice service". Real calls are then on.', 'us')
  : item('live', 'Switch on real calls', cfg.dryRun ? 'todo' : 'done', cfg.dryRun ? 'Calls are only simulated: nobody is rung and nothing is charged.' : 'Calls are really placed, and really charged.',
  'When you are ready to ring real phones, set DRY_RUN to false and restart.', 'us'));
async function alerts() {
  const title = 'Alerts to your team', on = channelsOn(), half = halfSet().join(' ');
  if (!on.length) return item('alerts', title, 'todo', `Nobody is told when a caller needs a person, or when something here needs attention.${half ? ` ${half}` : ''}`, 'The free way is Telegram: make a bot with @BotFather, press Start in the chat with it, and set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID. TEAM_ALERT_URL (n8n, Make), SLACK_WEBHOOK_URL and WhatsApp through Interakt work too.', 'us');
  const last = await lastDeliveries(), named = (k) => channelLabel(k).replace(/^Your/, 'your'), names = and(on.map(named)), failing = on.filter((k) => last[k]?.error), untried = on.filter((k) => !last[k]);
  if (failing.length) return item('alerts', title, 'todo', `The last alert did not arrive everywhere. ${failing.map((k) => last[k].error).join(' ')}`, 'Put that right, then press "Send a test alert".', 'us');
  if (untried.length) return item('alerts', title, 'todo', `They are set up for ${names}, but nothing has been delivered ${untried.length < on.length ? `through ${and(untried.map(named))} ` : ''}yet.${half ? ` ${half}` : ''}`, 'Press "Send a test alert" and see whether it reaches you.');
  return item('alerts', title, 'done', `They go to ${names}. The last one arrived on ${when(on.map((k) => last[k].deliveredAt).sort().at(-1))}.${cfg.dryRun ? ' As long as calls are only simulated, nothing but test alerts is sent.' : ''}${half ? ` ${half}` : ''}`);
}
// The seller's own account gets none of these messages, but a client relies on the one about a waiting caller.
function clientMessages() {
  const title = 'WhatsApp messages to your clients', off = [['new_appointment', 'a new appointment'], ['monthly_report', 'the report of the month']].filter(([k]) => !canMessage(k)).map(([, what]) => what);
  if (!canMessage('caller_waiting')) return item('client_messages', title, 'todo', 'You can test your own account without them, but switch them on before your first client starts. Until then no message tells a client that a caller is waiting for them: they have to look into their portal, or you have to ring them.',
    'Set CLIENT_MESSAGE_URL to a web address of yours that sends the message (n8n, for example). Or have a WhatsApp template approved at Interakt and set INTERAKT_API_KEY and INTERAKT_TPL_CLIENT_CALL. Then restart. Section 5 of docs/GO-LIVE.md says how.', 'us');
  return item('client_messages', title, 'done', `Your clients get a WhatsApp when a caller waits for them.${off.length ? ` There is no template yet for ${and(off)}, so those messages are not sent.` : ' They also get one for a new appointment, and their report every month.'}${cfg.dryRun ? ' As long as calls are only simulated, none of these is sent.' : ''}`);
}
function practice() {
  const title = 'Practice calls in the browser', ai = aiSetup();
  return ai.ready ? item('practice', title, 'done', 'You can talk to your assistants from this browser, free of call charges.')
    : item('practice', title, 'todo', cfg.aiKey || cfg.aiUrl ? `They are not ready yet: ${ai.why}` : 'With a free key you can talk to your assistants from this browser before any real call is placed.', 'Make a free key at aistudio.google.com or console.groq.com, set it as AI_KEY and restart.', 'us');
}
async function backups(now) {
  const title = 'A daily backup away from this server', off = backupProblem();
  if (off) return item('backup', title, 'todo', off, 'Then let another machine or service fetch GET /backup every night, with the token that "node src/cli.js backup:token" prints.', 'us');
  const last = await lastBackup(), how = 'Let another machine or service (n8n, for example) fetch GET /backup every night, with the token that "node src/cli.js backup:token" prints. Try the file once with "node src/cli.js backup:check".';
  if (!last) return item('backup', title, 'todo', 'The key is set, but no backup has been fetched yet.', how, 'us');
  const days = Math.floor((now - Date.parse(last.at)) / (24 * HOUR));
  return now - Date.parse(last.at) > STALE_MS ? item('backup', title, 'todo', `The last backup was fetched on ${when(last.at)}, ${days} days ago. Whatever fetches it every night has stopped.`, how, 'us') : item('backup', title, 'done', `The last one was fetched on ${when(last.at)}.`);
}
function gstin() {
  const why = issuingProblem();
  return item('gstin', 'Your GSTIN, for invoices', why ? 'todo' : 'done', why || `Invoices carry ${cfg.seller.gstin}.`, 'Clients can be called without it; only their invoices wait.', 'us');
}
function contact() {
  const ways = [cfg.seller.email, cfg.seller.phone].filter(Boolean);
  return item('contact', 'How people reach you about their data', ways.length ? 'done' : 'todo', ways.length ? `The privacy page and the terms name ${and(ways)}.` : 'The privacy page names no e-mail address and no phone number, so nobody can ask you to show or erase what is kept about them.',
    'Set SELLER_EMAIL and SELLER_PHONE, then restart. Everybody can read them on the website.', 'us');
}
// The facts the assistant may state. Where the account says nothing it states the samples of its trade (as
// buildAgentSpec does): nobody has said that those hours and answers are true for this business, so they do not count.
const NEED_FAQS = 5;
export function missingFacts(client) {
  const trade = defaultProfile(client.vertical), p = { ...trade, ...(client.profile || {}) }, sample = new Set(trade.faqs.map((f) => `${f.q}|${f.a}`)), text = (x) => String(x ?? '').trim();
  const own = (Array.isArray(p.faqs) ? p.faqs : []).filter((f) => text(f?.q) && text(f?.a) && !sample.has(`${f.q}|${f.a}`)).length, out = [];
  if (!text(p.address)) out.push('the address callers can be told'); // the billing address is another field, and the assistant does not know it
  if (!text(p.hours)) out.push('your opening hours');
  else if (text(p.hours) === trade.hours) out.push(`your opening hours (callers are told "${trade.hours}", which is only a sample; if that is right, write it in your own words)`);
  if (sampleFacts(client).includes('services')) out.push('the services you offer (callers are told the usual ones of your trade; if they are right, write them in your own words)');
  if (!text(p.escalationPhone)) out.push('a phone number where a person can be reached');
  if (own < NEED_FAQS) out.push(`${NEED_FAQS - own} more of the questions your callers ask, with the answers (you have ${own} of your own; ${NEED_FAQS} is a good start)`);
  return out;
}
function facts(own) {
  const miss = missingFacts(own);
  return item('facts', 'What the assistant knows about your business', miss.length ? 'todo' : 'done', miss.length ? `Still missing: ${miss.join('; ')}.` : 'Address, opening hours, a number for people, and answers to common questions are there.',
    'Open your own account under Clients, choose "Business details", press "Edit" and fill them in. The assistant says only what stands there.');
}
function sales(own) {
  // ElevenLabs knows its number by an ID only, so there it cannot be judged.
  const saved = !!(own.dlt?.entityId && own.dlt?.promoHeader), from = own.salesNumber || own.fromNumber || cfg.bolnaFrom, ok = saved && (own.engine === 'elevenlabs' || isSalesNumber(from)), shared = ok && !own.salesNumber && isSalesNumber(from);
  return item('sales', 'Sales calls', ok ? 'done' : saved ? 'todo' : 'optional', `${saved ? `Your DLT registration (${own.dlt.entityId}) is saved${ok ? '.' : `, but ${from ? `your calls go out from ${from}, which is not` : 'no number of yours is connected, so your calls do not go out from one'} of the 140 series. Sales calls must.`}${shared ? ` Your reminders go out from ${from} too, and a 140 number is for sales calls only: enter it as the number for sales calls and connect an ordinary number for the rest.` : ''}` : 'Only needed if you want to call people to sell something. Reminders and incoming calls do not need a 140 number.'}`,
    'Register your business on the DLT portal of a telecom company, then enter the entity ID and the 140-series header under "More", "Edit details" of your own account. The number the sales calls go out from must itself be of the 140 series (it begins with +91140): enter it there too, as the number for sales calls.');
}
// Since the change of rules of September 2026 calls dialled by a machine are declared to the telecom company beforehand, with
// their numbers. Nobody but the caller knows whether that was done, so the day is written down by hand.
function declared(own) {
  const on = own.dlt?.declaredOn, title = 'Automated calls declared to your telecom company';
  return item('declared', title, on ? 'done' : 'todo', on ? `Declared on ${onDay(on)}. Declare again whenever a number is added.` : 'No day is written down yet. It counts for every call the assistant makes, reminders too, not for the calls it answers: calls that were not declared are treated as spam, and the number can be barred.',
    'Ask the company your number comes from to declare your automated calls, with every number they go out from, and keep the answer. Then enter the day under "More", "Edit details" of your own account.');
}
// Sample calls, practice calls and simulated ones do not count. Once one was found it is remembered: the list of
// calls grows, and old calls are deleted when their time is up.
const PRETEND = /^(demo|dry|practice|sim)[-:_]/;
async function firstCall(own, e, now) {
  const title = 'Your first real call', id = `setup:first-call:${own.id}`;
  let first = await db.get('jobs', id);
  if (!first) {
    const c = (await db.list('calls', { where: { clientId: own.id, direction: 'inbound', status: 'completed' }, limit: 200 })).filter((x) => !x.practice && !x.dryRun && !x.simulated && !PRETEND.test(x.callId || '')).at(-1);
    if (c) await db.insert('jobs', id, first = { clientId: own.id, callAt: c.endedAt || c.at, at: new Date(now).toISOString() });
  }
  return first ? item('first_call', title, 'done', `It came in on ${when(first.callAt)}.`) : item('first_call', title, 'waiting', 'No real call has come in yet.', !e.number && e.whatsapp ? `Open the chat with ${e.whatsapp} in WhatsApp on your mobile, press the call button and talk to your assistant.` : e.number ? `Ring ${e.number} from your mobile and talk to your assistant.` : 'Once your number is attached to the receptionist, ring it from your mobile.');
}

// The reseller's own account: the internal one, whatever it is called.
export const ownAccount = async () => { const all = (await listClients()).filter((c) => c.internal && c.status !== 'churned'); return all.find((c) => c.id === 'tcc') || all[0] || null; };

export async function checklist({ now = Date.now() } = {}) {
  const own = await ownAccount(), e = engineOf(own), none = (key, title) => item(key, title, 'todo', 'No account here is marked as your own.', 'Add your business under Clients, then have it marked as your own account: PATCH /api/admin/clients/<id> with {"internal": true}.', 'us');
  const items = await Promise.all([
    address(), storage(), engineKey(e), realCalls(e),
    own ? assistants(own, e) : none('assistants', 'Set up your assistants on the voice service'), phoneNumber(e),
    own ? facts(own) : none('facts', 'What the assistant knows about your business'), practice(), alerts(), clientMessages(), backups(now), gstin(), contact(),
    own ? declared(own) : none('declared', 'Automated calls declared to your telecom company'), own ? sales(own) : none('sales', 'Sales calls'), own ? firstCall(own, e, now) : none('first_call', 'Your first real call'),
  ]);
  const n = (...s) => items.filter((i) => s.includes(i.state)).length;
  return { items, done: n('done'), total: items.length, open: n('todo', 'waiting'), account: own ? { id: own.id, name: own.name } : null, checkedAt: new Date(now).toISOString() };
}

// ---- what the scheduler looks at (services/scheduler.js): each is told once on a day, for as long as it lasts ----
export async function dailyWarnings(now = new Date()) {
  const day = ist(now).day, at = now.toISOString(), told = [];
  const tell = async (what, message) => { if (await db.insert('jobs', `ops-alert:${what}:${day}`, { at })) { await notifyTeam(message); told.push(what); } };
  const e = engineOf(await ownAccount());
  if (e.key && !cfg.dryRun) {
    const a = await engineAccount(e.name);
    if (a?.ok && typeof a.balanceUsd === 'number' && a.balanceUsd < lowUsd(e)) await tell('credit', `Only ${usd(a.balanceUsd)} of credit is left in your ${e.label} account. Calls stop when it is used up, and a rented number can be lost if its rent cannot be paid. Add credit there today.`);
  }
  if (!backupProblem()) {
    // Never fetched yet: the 48 hours count from the first time this was looked at with a key in place.
    const last = await lastBackup();
    if (!last) await db.insert('jobs', 'backup:since', { at });
    const since = last || (await db.get('jobs', 'backup:since'));
    if (now - Date.parse(since.at) > STALE_MS) await tell('backup', `${last ? `No backup has been fetched since ${when(last.at)}. If this server broke today, everything since then would be lost.` : 'Backups are switched on, but none has been fetched yet. If this server broke today, everything would be lost.'} Check whatever fetches GET /backup every night.`);
  }
  return told;
}

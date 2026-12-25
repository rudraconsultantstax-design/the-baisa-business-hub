// Tenancy: reseller clients, their API keys, and their per-client voice agents.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { TIERS } from '../config/tiers.js';
import { VERTICALS, ARCHETYPES, TIER_AGENT_LIMIT, buildAgentSpec, agentKeysFor, defaultProfile, spokenProfile, sampleFacts, factsLeftOut } from '../verticals/index.js';
import { LIMITS, splitList } from '../verticals/facts.js';
import { voiceProblem } from '../engines/voices.js';
import { normalizeDiary } from './diary-settings.js';
import { ENGINES, getEngine } from '../engines/index.js';
import { newApiKey, sha256, normalizePhone, isValidE164, newId } from '../util/ids.js';
import { audit } from './audit.js';
import { windowFor, isSalesNumber } from './compliance.js';
import { isPublicHttpsUrl } from '../util/net.js';
import { isGstStateCode, gstinCheckChar, gstinFault } from '../util/money.js';
import { aside } from '../util/scope.js';
import { notifyTeam } from '../integrations/notify.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const NUMERIC = ['monthlyOverride', 'overageOverride', 'minuteCap'];
export const STATUSES = ['trial', 'active', 'paused', 'churned'];

export class ValidationError extends Error { constructor(m) { super(m); this.status = 400; } }
const bad = (m) => { throw new ValidationError(m); };

export const slugify = (s) => String(s || '').slice(0, 200).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

// Never leak key hashes or secrets through an API.
export function publicClient(c) {
  if (!c) return null;
  const { apiKeyHash, eventSecret, factsLeftOut: _, sampleFacts: _s, ...rest } = c;
  // The facts as callers hear them, the trade's samples included, and which ones are still samples.
  if (rest.profile) { rest.profile = spokenProfile(rest); const sample = sampleFacts(rest); if (sample.length) rest.sampleFacts = sample; }
  const left = rest.profile ? factsLeftOut(rest) : null; // written down, but more than the assistants can hold
  // Safe to apply twice: a record that already went through here keeps its two flags.
  return { ...rest, ...(left ? { factsLeftOut: left } : {}), hasApiKey: !!apiKeyHash || rest.hasApiKey === true, hasEventSecret: !!eventSecret || rest.hasEventSecret === true };
}

// The GSTIN rules live in util/money.js, shared with the check on the seller's own GSTIN.
export { isGstStateCode, gstinCheckChar };
// What is wrong with a GSTIN, in words for the person who typed it; null when it is fine.
export function gstinProblem(value) {
  const g = String(value ?? '').toUpperCase().replace(/\s+/g, ''), fault = gstinFault(g);
  if (fault === 'form') return 'That GSTIN is not in the right form. A GSTIN has 15 characters, for example 08ABCDE1234F1Z0. Please copy it from the GST registration certificate.';
  if (fault === 'state') return `That GSTIN starts with ${g.slice(0, 2)}, which is not a GST state code. Please check the first two digits against the registration certificate.`;
  if (fault === 'check') return 'That GSTIN does not pass its built-in check, so a character is probably mistyped or two are swapped. Please compare it with the GST registration certificate.';
  return null;
}
// A GSTIN that is already on file and does not hold up (saved before the checks existed), in words for the
// reseller. The record keeps opening, editing and calling; billing shows this on the draft and issues no invoice
// for this client until the GSTIN is corrected or cleared. null when there is no GSTIN, or it is fine.
export function savedGstinProblem(name, gstin) {
  const g = String(gstin ?? '').toUpperCase().replace(/\s+/g, ''), fault = g ? gstinFault(g) : null;
  if (!fault) return null;
  const what = fault === 'check' ? 'does not pass its built-in check, so a character is probably wrong'
    : fault === 'state' ? `starts with ${g.slice(0, 2)}, which is not a GST state code` : 'is not in the form of a GSTIN (15 characters, for example 08ABCDE1234F1Z0)';
  return `The GSTIN saved for ${name} ${what}. Compare it with the client's registration certificate and correct it, or clear it to invoice this client as unregistered.`;
}
// A client record as the reseller's screens get it: with that warning on it (`gstinWarning`) when it applies.
export function adminClient(c) {
  const p = publicClient(c), warning = p && savedGstinProblem(p.name, p.gstin);
  return warning ? { ...p, gstinWarning: warning } : p;
}

// `fresh` lists the fields this request sets or changes (null = all of them, for a new client). The record as a whole
// must always make sense; the stricter checks apply to what is being changed, so a value already on file from before
// they existed does not stop someone from editing something else.
function validate(c, fresh = null) {
  const isNew = (k) => !fresh || fresh.includes(k);
  if (!ID_RE.test(c.id)) bad('id must be 2-41 chars: lowercase letters, digits, hyphens');
  if (!c.name || String(c.name).trim().length < 2) bad('name is required');
  if (!TIERS[c.tier]) bad(`tier must be one of: ${Object.keys(TIERS).join(', ')}`);
  if (!VERTICALS[c.vertical]) bad(`vertical must be one of: ${Object.keys(VERTICALS).join(', ')}`);
  if (!ENGINES[c.engine]) bad(`engine must be one of: ${Object.keys(ENGINES).join(', ')}`);
  if (!STATUSES.includes(c.status)) bad(`status must be one of: ${STATUSES.join(', ')}`);
  if (c.gstin && isNew('gstin')) { const why = gstinProblem(c.gstin); if (why) bad(why); }
  if (c.stateCode != null && isNew('stateCode') && !isGstStateCode(c.stateCode)) bad('stateCode must be a two-digit GST state code, for example "08" for Rajasthan or "27" for Maharashtra.');
  if (c.gstin && c.stateCode && c.gstin.slice(0, 2) !== c.stateCode) bad(`stateCode ${c.stateCode} does not match the GSTIN, which belongs to state ${c.gstin.slice(0, 2)}. Leave stateCode out and it is taken from the GSTIN.`);
  if (c.webhookUrl && !isPublicHttpsUrl(c.webhookUrl)) bad('webhookUrl must be a public https:// address');
  for (const k of c.agentKeys || []) if (!ARCHETYPES[k]) bad(`unknown agent "${k}"`);
  const limit = TIER_AGENT_LIMIT[c.tier] ?? 99;
  if (c.agentKeys?.length > limit) bad(`${TIERS[c.tier].name} tier allows up to ${limit} agents (got ${c.agentKeys.length})`);
  if (c.callWindow != null) {
    const { start, end } = c.callWindow;
    if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= 24 && start < end)) bad('callWindow needs whole hours from 0 to 24 with start before end, for example {"start": 10, "end": 19}.');
    // A window that never meets the hours calls are allowed would silently stop every call for this client.
    const legal = windowFor({ vertical: c.vertical });
    if ((isNew('callWindow') || isNew('vertical')) && Math.max(start, legal.start) >= Math.min(end, legal.end)) {
      bad(`callWindow ${start}:00 to ${end}:00 never overlaps the hours calls are allowed for this client (${legal.start}:00 to ${legal.end}:00, India time), so no call could go out. Choose hours inside that range.`);
    }
  }
  for (const k of NUMERIC) if (c[k] != null && !(typeof c[k] === 'number' && Number.isFinite(c[k]) && c[k] >= 0)) bad(`${k} must be a number, 0 or more (or null to remove it).`);
  if (isNew('profile') || isNew('fromNumber')) { const why = transferLoop(c.profile?.transferPhone, c.fromNumber, c.phoneLine?.number); if (why) bad(why); }
  if (isNew('salesNumber') && c.salesNumber && !isSalesNumber(c.salesNumber)) bad(`The number for sales calls: ${c.salesNumber} is not of the 140 series. Sales calls may go out from such a number only: it has ten digits and begins with 140.`);
  if (isNew('dlt') && c.dlt != null) {
    if (typeof c.dlt !== 'object' || Array.isArray(c.dlt)) bad('dlt must be an object, for example {"entityId": "1101234567890", "promoHeader": "140123"}.');
    const d = c.dlt.declaredOn;
    if (d != null && d !== '' && !isDate(d)) bad('The day the automated calls were declared must be a date written as YYYY-MM-DD, for example 2026-12-28 (or empty for none).');
  }
  if (isNew('crm') && c.crm?.type === 'zoho' && !c.internal) bad('Only your own account can be connected to Zoho: the Zoho login of this installation is yours, so a client\'s leads would land in your CRM. Use the client\'s webhook address instead.');
  if (c.alertOn != null && !ALERT_ON.includes(c.alertOn)) bad('alertOn must be "urgent" (only calls that need somebody) or "every_message" (every message taken on an incoming call).');
  for (const k of ['webhookTranscript', 'dailySummary', 'monthlyReport', 'bookingNotice', 'callNotice']) if (c[k] != null && typeof c[k] !== 'boolean') bad(`${k} must be true or false.`);
  if (c.setupBilledMonth != null && !(typeof c.setupBilledMonth === 'string' && MONTH_RE.test(c.setupBilledMonth))) bad('setupBilledMonth must be a month written as YYYY-MM, for example 2026-07 (or null for none).');
}

// A day that exists: 2026-02-30 is read by Date as the 2nd of March.
const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;

// Handing a call over to the number the assistant itself answers would send the caller round in a circle.
export function transferLoop(transferPhone, ...own) {
  const mine = [...own, cfg.bolnaFrom].map((n) => normalizePhone(n)).filter(Boolean);
  return transferPhone && mine.includes(normalizePhone(transferPhone)) ? `${transferPhone} is the number the assistant itself answers, so a call handed over to it would come straight back. Enter the phone number of a person, for example a mobile number.` : null;
}

export const ALERT_ON = ['urgent', 'every_message'];
const EDITABLE = ['name', 'contact', 'phone', 'email', 'gstin', 'stateCode', 'address', 'tier', 'vertical', 'engine', 'status',
  'profile', 'agentKeys', 'dlt', 'callWindow', 'webhookUrl', 'whatsapp', 'crm', 'monthlyOverride', 'overageOverride',
  'setupBilledMonth', 'minuteCap', 'fromNumber', 'salesNumber', 'enginePhoneNumberId', 'internal', 'notes', 'webhookTranscript', 'alertOn', 'dailySummary',
  'diary', 'noticePhone', 'monthlyReport', 'bookingNotice', 'callNotice'];
// Set by the service as the record changes; never taken from a request. Billing reads all of them:
//   activatedAt     the first time the client became a paying one (null = it never has)
//   churnedAt       when it left (cleared when it comes back)
//   absences        [{ from, to }]: every time it left and came back. The months in between are not billed.
//   pausedFrom      the status it had when it was paused ('trial' or 'active'), so a resume goes back there
//   billingHistory  [{ until, tier, monthlyOverride, overageOverride, gstin, stateCode }]: what the plan, the
//                   special prices and the place of supply were until each change, oldest first. A past month
//                   is invoiced with what was in force at the end of that month.
//   trialAgainAt    when a client that had been a paying one was put on trial again (null when it is not)
//   trials          [{ from, to }]: every such trial that has ended. With trialAgainAt this tells the months it
//                   paid for from the months of a later trial, however often it happens.
//   trialUndated    true on an older record that is on trial after a paid time and says nowhere when that
//                   trial began (see withTrialStamp): it is read as a trial from the start
const STAMPS = ['activatedAt', 'churnedAt', 'absences', 'pausedFrom', 'billingHistory', 'trialAgainAt', 'trials'];
export const BILLING_FACTS = ['tier', 'monthlyOverride', 'overageOverride', 'gstin', 'stateCode'];
const KEEP_ABSENCES = 12, KEEP_HISTORY = 24;

// "5000" from a form or a spreadsheet becomes 5000. Anything else that is not a number is left as it is for validate() to refuse.
const toNumber = (v) => (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) : v);

// A phone number being set now must be one we can ring or message: anything else is refused in plain words,
// never stored as an empty value that looks like "no number given". (A value already on file is left alone.)
const PHONE_FIELDS = { phone: 'phone (the contact number)', fromNumber: 'fromNumber (the number calls are made from)', salesNumber: 'The number for sales calls', noticePhone: 'The WhatsApp number for messages' };
function phoneField(c, input, k) {
  if (input[k] === undefined) return;
  if (input[k] == null || String(input[k]).trim() === '') { c[k] = input[k] == null ? null : ''; return; } // cleared on purpose
  const n = normalizePhone(typeof input[k] === 'number' ? String(input[k]) : input[k]);
  if (!isValidE164(n)) bad(`${PHONE_FIELDS[k]}: "${String(input[k]).slice(0, 40)}" is not a phone number we can use. Enter a 10-digit Indian mobile or landline number with its area code, or a full number starting with + and the country code, for example +919829012345.`);
  c[k] = n;
}

function shape(input, base = {}) {
  const c = { ...base };
  for (const k of EDITABLE) if (input[k] !== undefined) c[k] = input[k];
  phoneField(c, input, 'phone');
  if (c.gstin != null) c.gstin = String(c.gstin).toUpperCase().replace(/\s+/g, '') || null;
  if (c.stateCode !== undefined) c.stateCode = c.stateCode == null || String(c.stateCode).trim() === '' ? null : String(c.stateCode).trim().padStart(2, '0');
  // The GSTIN is authoritative for the place of supply: its first two digits are the state code. A client without a
  // GSTIN can have its state set on its own; with one, a state sent alongside must agree with it (validate checks).
  if (c.gstin && (input.stateCode === undefined || !c.stateCode)) c.stateCode = c.gstin.slice(0, 2);
  phoneField(c, input, 'fromNumber');
  phoneField(c, input, 'salesNumber');
  phoneField(c, input, 'noticePhone');
  if (input.noticePhone && !/^\+91/.test(c.noticePhone || '')) bad('Messages go to Indian WhatsApp numbers only. Enter a 10-digit Indian mobile number.');
  if (input.diary !== undefined) c.diary = normalizeDiary(input.diary, base.diary, bad);
  if (c.agentKeys != null) {
    if (!Array.isArray(c.agentKeys)) bad('agentKeys must be a list of assistant keys, for example ["receptionist", "feedback"].');
    c.agentKeys = [...new Set(c.agentKeys.map(String))];
  }
  // Billing does arithmetic with these, so they are numbers or nothing. A blank left on file by an older version is
  // read as "not set"; a blank sent now is refused, so a special price is never wiped by accident.
  for (const k of NUMERIC) if (c[k] !== undefined) c[k] = input[k] === undefined && c[k] === '' ? null : toNumber(c[k]);
  if (c.setupBilledMonth === '') c.setupBilledMonth = null;
  if (c.callWindow === '') c.callWindow = null;
  if (c.callWindow != null && typeof c.callWindow === 'object' && !Array.isArray(c.callWindow)) c.callWindow = { start: toNumber(c.callWindow.start), end: toNumber(c.callWindow.end) };
  return c;
}

// The assistants a plan comes with: the trade's own list, cut to what the plan allows. On a plan change the client's
// current assistants come first, so moving up only adds and moving down keeps the first ones that fit.
function planAgents(c, cur = null) {
  const have = cur && cur.vertical === c.vertical ? agentKeysFor(cur) : [];
  return [...new Set([...have, ...(VERTICALS[c.vertical]?.agents || [])])].slice(0, TIER_AGENT_LIMIT[c.tier] ?? 99);
}
const labels = (keys) => keys.map((k) => ARCHETYPES[k]?.label || k).join(', ');

export async function createClient(input, actor = 'admin') {
  const id = input.id ? String(input.id) : slugify(input.name);
  const vertical = input.vertical || 'ca_tax';
  const now = new Date().toISOString();
  const c = shape(input, {
    id, tier: 'reception', vertical, engine: cfg.defaultEngine, status: 'trial', internal: false,
    createdAt: now, at: now,
  });
  c.id = id;
  // The website's example accounts have ids of this kind: one address must never lead to an example here and to a client there.
  if (id.startsWith('example-') && !aside()) bad(`The id "${id}" is kept for the examples on the website. Use another name, or send a different id.`);
  // What came with the request is brought into shape like any later change, on top of the trade's samples.
  c.profile = { ...defaultProfile(vertical, input.name), ...normalizeProfile(input.profile) };
  if (!c.agentKeys?.length) c.agentKeys = planAgents(c);
  validate(c);
  // Lifecycle dates: when the client first became a paying one, and when it left (cleared if it comes back).
  c.activatedAt = c.status === 'active' ? now : null;
  c.churnedAt = c.status === 'churned' ? now : null;
  const apiKey = newApiKey();
  c.apiKeyHash = sha256(apiKey); c.apiKeyHint = apiKey.slice(-4);
  c.eventSecret = newId('whsec');
  // Insert-if-absent: two requests for the same new client cannot both succeed and hand out two keys for one record.
  if (!(await db.insert('clients', id, c))) bad(`A client with the id "${id}" already exists. Use another name, or send a different id.`);
  await audit(actor, 'client.create', id, { tier: c.tier, vertical: c.vertical, engine: c.engine });
  return { client: publicClient(c), apiKey, eventSecret: c.eventSecret };
}

// Business facts arrive from forms, CSV imports and other people's software, so they are coerced into
// one shape here: short strings, a list of services, a list of complete question/answer pairs.
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// Half a price or half a list of documents is worse than none: the assistant would say it as if it were all there is.
const whole = (v, max, what, tip = 'Shorten it') => { const s = text(v, Infinity); return s.length > max ? bad(`${what} is ${s.length} characters long and ${max} fit. ${tip} and save again. Nothing was saved.`) : s; };
const named = (v, max, what) => whole(String(v ?? '').replace(/\s*\|\s*/g, ' / '), max, what); // the forms divide a line at "|"
// [how much is kept, what the forms call it]. These are the lengths the script holds (verticals/), so what is saved is
// what is said.
const PROFILE_TEXT = { businessName: [80, 'The name of the business'], persona: [30, 'The name of the assistant'], language: [20, 'The language'], city: [80, 'The city'], address: [240, 'The address'], hours: [160, 'The opening hours line'],
  website: [160, 'The website'], escalationPhone: [20, 'The number for a human callback'], policy: [1000, 'The text on policies'], transferHours: [160, 'The line on hours for handing calls over'] };
// More than an assistant can hold is refused, never cut off unseen.
const full = (list, k, what) => (list.length > LIMITS[k] ? bad(`That is ${list.length} ${what}, and an assistant can hold ${LIMITS[k]}. Remove the ones callers rarely ask about and save again. Nothing was saved.`) : list);
const rupees = (v) => (/^\d+(\.\d{1,2})?$/.test(v) ? `Rs ${Number(v).toLocaleString('en-IN')}` : v); // a bare 1499 is said as an amount
function webAddress(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  const url = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  if (url.length > 300 || !isPublicHttpsUrl(url)) bad(`"${s.slice(0, 60)}" is not a web address customers can open. Copy the booking page's address from your browser, for example https://cal.com/your-name.`);
  return url;
}
export function normalizeProfile(p = {}) {
  const out = {};
  for (const [k, v] of Object.entries(p || {})) {
    if (k in PROFILE_TEXT) out[k] = whole(v, ...PROFILE_TEXT[k]);
    else if (k === 'services') {
      out.services = full(splitList(v).map((s) => whole(s, 80, `The service "${text(s, 60)}..."`)).filter(Boolean), 'services', 'services');
    } else if (k === 'faqs') {
      out.faqs = full((Array.isArray(v) ? v : []).map((f) => ({ q: whole(f?.q, 200, `The question "${text(f?.q, 60)}..."`), a: whole(f?.a, 500, `The answer to "${text(f?.q, 60)}"`) })).filter((f) => f.q && f.a), 'faqs', 'questions');
    } else if (k === 'prices') {
      out.prices = full((Array.isArray(v) ? v : []).map((x) => {
        const of = text(x?.item, 60);
        return { item: named(x?.item, 120, `The item "${of}..."`), price: rupees(whole(x?.price, 60, `The price of "${of}"`, 'Shorten it, or move part of it to the note,')), note: whole(x?.note, 200, `The note on the price of "${of}"`) };
      }).filter((x) => x.item && x.price), 'prices', 'prices');
    } else if (k === 'documents') {
      out.documents = full((Array.isArray(v) ? v : []).map((x) => ({ for: named(x?.for, 120, `The service "${text(x?.for, 60)}..."`), list: whole(Array.isArray(x?.list) ? x.list.join(', ') : x?.list, 500, `The list of documents for "${text(x?.for, 60)}"`) })).filter((x) => x.for && x.list), 'documents', 'lists of documents');
    } else if (k === 'languages') {
      out.languages = full([...new Set(splitList(v).map((l) => text(l, 30)).filter(Boolean))], 'languages', 'languages');
    } else if (k === 'voice') {
      out.voice = text(v, 60).toLowerCase();
      const why = voiceProblem(out.voice); if (why) bad(why);
    } else if (k === 'firstFree') {
      out.firstFree = v === true || v === 'true'; // the assistant tells callers so: only ever by a clear yes
    } else if (k === 'bookingLink') {
      out.bookingLink = webAddress(v);
    } else if (k === 'transferPhone') {
      out.transferPhone = text(v, 40) ? normalizePhone(text(v, 40)) : '';
      // Indian numbers only: the call to the person is charged to the reseller, and a stolen portal key must not be
      // worth anything to somebody who earns from calls to an expensive number abroad.
      if (text(v, 40) && !/^\+91[1-9]\d{9}$/.test(out.transferPhone)) bad(`"${text(v, 40)}" is not a phone number a call can be handed over to. Enter a 10-digit Indian mobile or landline number with its area code, or leave it empty: then the assistant takes a message instead.`);
    } else if (v == null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = typeof v === 'string' ? text(v, 500) : v;
  }
  return out;
}

// A diary in Cal.com needs the business's page there (or a key) and an e-mail address to book with, before the assistant is told that it can.
async function calcomReady(c, changed) {
  if (!c.diary?.on || c.diary.kind !== 'calcom') return;
  if (changed.includes('diary') && !c.diary.calcomUser && !(await db.get('client_secrets', c.id))?.calcomKey) bad('Enter the address of your Cal.com page first (or a Cal.com key), then switch the diary on.');
  if (!c.email) bad('Cal.com needs an e-mail address for each booking, and callers give none. Enter the e-mail address of the business first: the confirmations go there.');
}
export async function updateClient(id, patch, actor = 'admin') {
  const cur = await getClient(id); // with the stamp an older record on trial again lacks (see withTrialStamp)
  if (!cur) return null;
  const now = new Date().toISOString();
  const next = shape(patch, cur);
  if (patch.profile) next.profile = { ...cur.profile, ...normalizeProfile(patch.profile) };
  // The name the assistants say is the profile's (businessName). It is the client's name unless somebody set
  // another one, so a client that is renamed is renamed on calls too; a request that sends the spoken name
  // itself, or a client whose spoken name was a different one, keeps what it has.
  if (typeof next.name === 'string' && next.name !== cur.name && patch.profile?.businessName === undefined && cur.profile?.businessName === cur.name) next.profile = { ...next.profile, businessName: text(next.name, PROFILE_TEXT.businessName[0]) };
  next.id = id;
  // A plan comes with its assistants: when the plan changes and the request does not name them, the list follows
  // the plan. An empty list in the request means "the plan's own list", never "every assistant the trade has".
  const planChanged = next.tier !== cur.tier;
  if (planChanged && patch.agentKeys === undefined) next.agentKeys = planAgents(next, cur);
  else if (!next.agentKeys?.length) next.agentKeys = planAgents(next);
  // A record from before these dates existed says nothing, and billing reads that as: paying since it was created
  // (unless it was on trial), left when the record was last changed. That reading is written down at the first
  // change, before the change itself (a new "last changed" time, a status going back to active) can alter it.
  if (cur.activatedAt === undefined && (['active', 'paused'].includes(cur.status) || (cur.status === 'churned' && await paidAPlanFee(id)))) next.activatedAt = cur.createdAt || cur.at || now;
  if (cur.status === 'churned' && !cur.churnedAt) next.churnedAt = cur.updatedAt || cur.createdAt || now;
  if (next.status === 'active' && cur.status !== 'active' && !next.activatedAt) next.activatedAt = now; // set once, never cleared
  if (next.status === 'churned' && cur.status !== 'churned') next.churnedAt = now;
  if (next.status !== 'churned' && cur.status === 'churned') {
    // It came back. The time away is kept, so the months in between are never invoiced.
    next.absences = [...(Array.isArray(cur.absences) ? cur.absences : []), { from: next.churnedAt, to: now }].slice(-KEEP_ABSENCES);
    next.churnedAt = null;
  }
  if (next.status !== cur.status) next.pausedFrom = next.status === 'paused' && ['trial', 'active'].includes(cur.status) ? cur.status : null;
  // Back on trial after it had been a paying client (it returns on a new trial, or is set back by hand): the
  // moment is kept, so the months it paid for stay billable and only the months of the new trial are free. A
  // client that never paid has nothing to keep; it is simply on trial. The trial ends when it becomes active.
  if (next.status === 'trial' && cur.status !== 'trial' && next.activatedAt && !cur.trialAgainAt) next.trialAgainAt = now;
  if (next.status === 'active' && cur.trialAgainAt) {
    next.trials = [...(Array.isArray(cur.trials) ? cur.trials : []), { from: cur.trialAgainAt, to: now }].slice(-KEEP_ABSENCES);
    next.trialAgainAt = null;
  } else if (next.status === 'active' && cur.status === 'trial' && cur.activatedAt && cur.trialUndated) {
    // A trial of an older record that nothing dates (see withTrialStamp) ends here. Its months were read as trial
    // months all along, and they stay that: none of them becomes a paid month because the client is active again.
    next.trials = [...(Array.isArray(cur.trials) ? cur.trials : []), { from: cur.activatedAt, to: now }].slice(-KEEP_ABSENCES);
  }
  // A change to the plan, a special price, the GSTIN or the state applies from now on: what they were until now
  // is kept, and a month before the change is still invoiced with it. `correction: true` in the request says the
  // old value was a mistake, not a fact: nothing is kept, so the new value also applies to months not yet invoiced.
  if (patch.correction !== true && BILLING_FACTS.some((k) => !isDeepStrictEqual(cur[k] ?? null, next[k] ?? null))) {
    next.billingHistory = [...(Array.isArray(cur.billingHistory) ? cur.billingHistory : []), { until: now, ...Object.fromEntries(BILLING_FACTS.map((k) => [k, cur[k] ?? null])) }].slice(-KEEP_HISTORY);
  }

  const changed = [...EDITABLE, ...STAMPS].filter((k) => !isDeepStrictEqual(cur[k] ?? null, next[k] ?? null));
  validate(next, changed);
  if (changed.includes('diary') || changed.includes('email')) await calcomReady(next, changed);
  if (!changed.length) return publicClient(cur);
  // Only the fields this request changed are written. Writing the whole record back would undo anything saved since
  // it was read a moment ago: a replaced API key would come back to life, another person's edit would vanish.
  // Cleared fields are stored as null (not left undefined) so the file store and Postgres hold the same thing.
  const saved = await db.patch('clients', id, { ...Object.fromEntries(changed.map((k) => [k, next[k] ?? null])), updatedAt: now });
  if (!saved) return null;
  await audit(actor, 'client.update', id, {
    fields: changed, ...(planChanged ? { tier: `${cur.tier} -> ${next.tier}` } : {}), ...(next.status !== cur.status ? { status: `${cur.status} -> ${next.status}` } : {}),
  });
  const out = publicClient(saved);
  if (planChanged) {
    // Part of the answer only, never stored: the record says what the plan includes, the voice engine still has to be told.
    const before = agentKeysFor(cur), after = agentKeysFor(saved);
    const added = after.filter((k) => !before.includes(k)), removed = before.filter((k) => !after.includes(k));
    out.planChange = { from: cur.tier, to: saved.tier, added, removed, assistantsNeedUpdate: true };
    out.planChange.note = planSentence(out.planChange)
      + (added.length || removed.length ? ' Update the assistants now so the voice engine matches the plan.' : ' The assistants are the same; update the assistants to be sure the voice engine matches.');
  }
  return out;
}
// What a change of plan did, without what happens next (the console's own save adds what became of the assistants).
export const planSentence = ({ from, to, added = [], removed = [] }) => `The plan changed from ${TIERS[from]?.name || from} to ${TIERS[to]?.name || to}.`
  + (added.length ? ` Added: ${labels(added)}.` : '') + (removed.length ? ` No longer included: ${labels(removed)}.` : '');

// Was this client ever invoiced a plan fee? (What billing asks about a churned record that has no dates.)
const paidAPlanFee = async (id) => (await db.list('invoices', { where: { clientId: id } })).some((i) => i.number && i.lineItems?.base > 0);

// Where a paused account goes when it is resumed: back to what it was. An account paused during its trial is on
// trial again, not a paying client. Records paused before `pausedFrom` existed go by whether they ever paid.
export const resumeStatus = (c) => (c?.status !== 'paused' ? null : ['trial', 'active'].includes(c.pausedFrom) ? c.pausedFrom : c.activatedAt === null ? 'trial' : 'active');
export async function resumeClient(id, actor = 'admin') {
  const cur = await db.get('clients', id);
  if (!cur) return null;
  if (cur.status !== 'paused') bad(`${cur.name} is not paused (its status is ${cur.status}), so there is nothing to resume.`);
  const to = resumeStatus(cur);
  return { client: await updateClient(id, { status: to }, actor), resumedTo: to };
}

// A record that an earlier version set back to trial after it had been a paying client says that it paid
// (activatedAt) but not when the new trial began (trialAgainAt). Read as it stands it counts as never having
// paid: the months it paid for read as trial months, its trial allowance starts with the minutes of its paying
// months already used, and once it is made active again the months of that trial would be billed as paid ones.
// When the trial began is in the activity log (the change of status to trial); failing that it is when the
// record was last changed, if that was after it became a paying client. It is written down once, the first time
// the record is read, so billing, the minute limit and the screens all read the same thing, and the activity log
// says where the date came from. A record that says neither is read as before, and is marked (trialUndated) so
// that the question is settled once: a later edit of something else must not be taken for the start of its trial.
async function withTrialStamp(c) {
  if (!(c && c.status === 'trial' && c.activatedAt && !c.trialAgainAt && !c.trialUndated)) return c;
  const changes = await db.list('audit', { where: { action: 'client.update', target: c.id }, sort: 'at', dir: 'desc', limit: 500 });
  const logged = changes.find((r) => / -> trial$/.test(String(r.detail?.status || '')) && String(r.at) >= String(c.activatedAt))?.at;
  const at = logged || (c.updatedAt && String(c.updatedAt) > String(c.activatedAt) ? c.updatedAt : null);
  if (!at) return (await db.patch('clients', c.id, { trialUndated: true })) || c;
  const saved = await db.patch('clients', c.id, { trialAgainAt: at });
  if (saved) await audit('system', 'client.stamp', c.id, { trialAgainAt: at, from: logged ? 'activity log' : 'last change of the record' });
  return saved || c;
}
export const getClient = async (id) => withTrialStamp(await db.get('clients', String(id || '')));
export const listClients = async () => Promise.all((await db.list('clients', { sort: 'createdAt', dir: 'asc' })).map(withTrialStamp));

// The record an API key belongs to, whatever its status; null when no client has this key. Only a key in the
// form this service gives out is looked up at all.
export const looksLikeClientKey = (key) => !!key && String(key).startsWith('tcck_');
export async function clientByKey(key) {
  if (!looksLikeClientKey(key)) return null;
  const [c] = await db.list('clients', { where: { apiKeyHash: sha256(key) }, limit: 1 });
  return (await withTrialStamp(c)) || null;
}
// A client that has left no longer gets in with its key.
export const keyHolder = (c) => (c && c.status !== 'churned' ? c : null);
// The hash of every key that gets in, in one read (the rate limiter's roster, see middleware.js).
export const keyHashes = async () => new Set((await db.list('clients')).filter((c) => keyHolder(c) && c.apiKeyHash).map((c) => c.apiKeyHash));
export const authClientByKey = async (key) => keyHolder(await clientByKey(key));

export async function rotateKey(id, actor = 'admin') {
  const c = await db.get('clients', id);
  if (!c) return null;
  const apiKey = newApiKey();
  await db.patch('clients', id, { apiKeyHash: sha256(apiKey), apiKeyHint: apiKey.slice(-4) });
  await audit(actor, 'client.rotate_key', id);
  return apiKey;
}

// ---- agents ----
export const agentDocId = (clientId, key) => `${clientId}:${key}`;
export const getAgent = (clientId, key) => db.get('agents', agentDocId(clientId, key));
export const listAgents = (clientId) => db.list('agents', { where: { clientId }, sort: 'key', dir: 'asc' });
export async function findAgentByEngineId(engine, engineAgentId) {
  if (!engineAgentId) return null;
  const [a] = await db.list('agents', { where: { engine, engineAgentId: String(engineAgentId) }, limit: 1 });
  return a || null;
}

// An assistant that exists only in dry run: nothing was ever created on the voice engine for it. The made-up id is
// the proof. The stored flag is not: older versions cleared it on a provision after going live (leaving the made-up
// id), and set it on a real assistant when a live install was provisioned once in dry run.
export const isSimulated = (a) => String(a?.engineAgentId ?? '').startsWith('dry-');
// "Unchanged" means the engine already holds exactly what we would send it: the script, the voice settings and the
// link it reports calls to, and what it is asked about each call. Hashing the whole request covers a replaced
// webhook token or a new public address too.
const fingerprint = (engine, spec, clientId) => sha256(JSON.stringify(engine.buildBody
  ? [engine.buildBody(spec, { clientId }), engine.extractions?.(spec)] : [spec.welcome, spec.systemPrompt, engine.webhookUrl?.(clientId, spec.key)])).slice(0, 12);

// Create (or update, when anything the engine holds has changed) every agent of a client on its voice engine.
// One run at a time per client: two saves close together, or a save and "Update assistants", would otherwise both
// find an assistant missing and make it twice.
const provisioning = new Map(); // clientId -> the last run in line
export function provisionAgents(clientId, opts) {
  const run = (provisioning.get(clientId) || Promise.resolve()).then(() => provisionNow(clientId, opts));
  const done = run.then(() => {}, () => {}).then(() => { if (provisioning.get(clientId) === done) provisioning.delete(clientId); });
  provisioning.set(clientId, done);
  return run;
}
async function provisionNow(clientId, { only, force = false, actor = 'admin' } = {}) {
  const client = await db.get('clients', clientId);
  if (!client) throw new ValidationError(`unknown client ${clientId}`);
  const engine = getEngine(client.engine);
  const out = [];
  let halfDone = false; // an assistant is on the engine without all of its settings
  let held = false; // a real assistant left as it is because this is a dry run: nothing was sent for it
  for (const key of agentKeysFor(client)) {
    if (only && key !== only) continue;
    const spec = buildAgentSpec(client, key);
    const existing = await getAgent(clientId, key);
    try {
      const version = fingerprint(engine, spec, clientId);
      const dry = engine.isDry();
      let engineAgentId = existing?.engineAgentId, action = 'unchanged';
      const record = (v) => db.put('agents', agentDocId(clientId, key), {
        clientId, key, engine: client.engine, engineAgentId: String(engineAgentId), name: spec.name, category: spec.category,
        version: v, dryRun: String(engineAgentId).startsWith('dry-'), at: new Date().toISOString(),
      });
      // The id is written down as soon as the engine has given it, before anything else is set up: whatever stops
      // this run now, the next one finds the assistant and does not make a second.
      const create = async () => { ({ agentId: engineAgentId } = await engine.createAgent(spec, { clientId })); action = 'created'; if (engine.finishAgent) await record('incomplete'); };
      const usable = !!engineAgentId && existing.engine === client.engine;
      // Going live: an assistant that was only simulated, or was made on another engine, does not exist on this
      // engine. It is created for real by a plain provision; --force is not needed.
      if (!usable || (isSimulated(existing) && !dry)) await create();
      // A dry run on a live install sends nothing, so a real assistant keeps its record as it is: it is not
      // relabelled as simulated (which would create it a second time later) and its script is not marked as sent.
      // When there was something to send, the answer says so ('held'), never "unchanged": the engine still has
      // the earlier script.
      else if (dry && !isSimulated(existing)) { held = true; out.push({ key, engineAgentId, action: existing.version !== version ? 'held' : action, category: spec.category }); continue; }
      // A real id still flagged as simulated is sent again whatever the version says, so the record ends up true.
      else if (existing.version !== version || force || (existing.dryRun === true && !dry)) {
        try { await engine.updateAgent(engineAgentId, spec, { clientId }); action = 'updated'; }
        // The engine does not know this assistant (deleted there, or never made): create it rather than fail forever.
        catch (e) { if (e?.status !== 404) throw e; await create(); }
      }
      // The second step, on engines that have one: what the engine's AI is asked about each call. When it fails the
      // assistant stays on record without a version, so the next run sends everything again.
      const incomplete = action === 'unchanged' ? null : (await engine.finishAgent?.(engineAgentId, spec)) ?? null;
      await record(incomplete ? 'incomplete' : version);
      if (incomplete) halfDone = true;
      // The client's numbers are tied to the receptionist's id. One that was made anew (deleted in the Bolna dashboard,
      // or back from another engine) has another id: they are pointed at it, or nobody would answer. The phone number
      // comes first, and each is tried by itself: one that fails must not keep the other on an assistant that is gone.
      const lost = [], why = [];
      if (key === 'receptionist' && !dry && engine.attachNumber) for (const [line, calls, point] of [
        ['phoneLine', 'calls to', (l) => engine.attachNumber({ agentId: engineAgentId, phoneNumberId: l.id })],
        ['whatsappLine', 'WhatsApp calls to', (l) => engine.answerWhatsapp({ agentId: engineAgentId, numberId: l.id })],
      ]) {
        // Read again: making it anew takes a while, and the number may have been let go or changed meanwhile.
        const l = (await db.get('clients', clientId))?.[line]; if (!l || l.agentId === String(engineAgentId)) continue;
        try { await point(l); await db.patch('clients', clientId, { [line]: { ...l, agentId: String(engineAgentId) } }); }
        catch (e) { lost.push(`${calls} ${l.number}`); why.push(e.message); }
      }
      const error = [incomplete, lost.length && `${lost.join(' and ')} could not be passed on to the new receptionist (${why.join('; ')})`].filter(Boolean).join('. ');
      out.push({ key, engineAgentId, action: error ? 'error' : action, ...(error ? { error } : {}), ...(incomplete ? { incomplete: true } : {}), ...(lost.length ? { lost } : {}), category: spec.category });
    } catch (e) {
      out.push({ key, action: 'error', error: e.message });
    }
  }
  await audit(actor, 'client.provision', clientId, { results: out.map((r) => `${r.key}:${r.action}`) });
  // Nothing repairs a lost number by itself, and callers hear nobody: the account is marked and the team told, once.
  const lost = out.find((r) => r.lost);
  if (lost && client.assistantsNeedUpdateWhy !== 'line') {
    await db.patch('clients', clientId, { assistantsNeedUpdate: true, assistantsNeedUpdateSince: new Date().toISOString(), assistantsNeedUpdateWhy: 'line' });
    await notifyTeam(`${client.name}: the receptionist had to be set up anew at the voice engine, and ${lost.error}. Nobody may be answering there until that works. Open the client in the console and choose "Update assistants" in a few minutes; the account stays marked until it has worked.`, { clientId });
  }
  if (halfDone && !lost && !client.assistantsNeedUpdate) await db.patch('clients', clientId, { assistantsNeedUpdate: true, assistantsNeedUpdateSince: new Date().toISOString() });
  // An account flagged because its assistants were behind its record is cleared by the first full update that
  // reaches the engine for every assistant.
  if ((await db.get('clients', clientId))?.assistantsNeedUpdate && !only && !held && !out.some((r) => r.action === 'error')) await db.patch('clients', clientId, { assistantsNeedUpdate: null, assistantsNeedUpdateSince: null, assistantsNeedUpdateWhy: null });
  return out;
}

// After an update of this software an assistant on the engine may still hold what the earlier version sent: an older
// script, or no questions for the engine's AI. Nothing goes wrong by itself, so nobody would notice. Compares what
// each real assistant holds with what would be sent now, marks the accounts that are behind and tells the team once.
// It changes nothing on the engine: that is done with "Update assistants". -> the clients that are behind
export async function findOutdatedAssistants({ mark = true } = {}) {
  const behind = [];
  for (const client of await listClients()) {
    if (client.status === 'churned') continue;
    let engine; try { engine = getEngine(client.engine); } catch { continue; }
    if (engine.isDry()) continue;
    const old = (await listAgents(client.id)).some((a) => {
      if (isSimulated(a) || a.engine !== client.engine || !agentKeysFor(client).includes(a.key)) return false;
      try { return a.version !== fingerprint(engine, buildAgentSpec(client, a.key), client.id); } catch { return false; }
    });
    if (old) behind.push(client);
  }
  const fresh = mark ? behind.filter((c) => !c.assistantsNeedUpdate) : [];
  for (const c of fresh) await db.patch('clients', c.id, { assistantsNeedUpdate: true, assistantsNeedUpdateSince: new Date().toISOString(), assistantsNeedUpdateWhy: 'version' });
  if (fresh.length) await notifyTeam(`The assistants of ${fresh.slice(0, 5).map((c) => c.name).join(', ')}${fresh.length > 5 ? ` and ${fresh.length - 5} more` : ''} on the voice engine are from an earlier version of this service. They go on working for now, but without what is new, such as Hindi that is written the way the voices read it best, and the AI model an older one uses may be switched off at the engine one day. Open each client in the console soon and choose "Update assistants".`);
  return behind;
}

// After a change to what the assistants say (the business facts a client edits in its portal): send it to the
// voice engine. If that does not work, the account is flagged and the team is told, so calls do not go on
// quoting the old hours or prices unnoticed; the flag goes when an update succeeds. Never throws.
// The answer also says when a dry run kept back an update for an assistant that exists on the engine (`held`).
// A held update marks the account like a failed one, so it is sent with the next save once dry run is off;
// nobody is alerted, a dry run is on purpose.
export async function syncAssistants(clientId, { actor = 'system', why = 'its business details were changed' } = {}) {
  let failed, results = [];
  try { results = await provisionAgents(clientId, { actor }); failed = results.filter((r) => r.action === 'error').map((r) => `${r.key}: ${r.error}`); }
  catch (e) { failed = [e.message]; }
  // The new script is on the engine and only the questions for its AI are missing: another thing to tell than a
  // script that did not arrive. The team hears it once, not with every save until it is put right.
  if (failed.length && results.every((r) => r.action !== 'error' || r.incomplete || r.lost)) {
    if (results.some((r) => r.lost)) return { ok: false, partly: true, line: true, failed }; // a number is what is missing: provisionNow has told the team
    try {
      const c = await db.get('clients', clientId);
      if (c?.assistantsNeedUpdateWhy !== 'questions') {
        await db.patch('clients', clientId, { assistantsNeedUpdate: true, assistantsNeedUpdateSince: c?.assistantsNeedUpdateSince || new Date().toISOString(), assistantsNeedUpdateWhy: 'questions' });
        await notifyTeam(`${c?.name || clientId}: the assistants are up to date, but the questions the voice engine's AI answers after each call could not be set up (${failed[0].slice(0, 200)}). Until then a request not to be called again is looked for by rules only. Open the client in the console and choose "Update assistants".`, { clientId });
      }
    } catch { /* the answer below still says it */ }
    return { ok: false, partly: true, failed };
  }
  if (!failed.length) {
    const held = results.some((r) => r.action === 'held');
    if (held) try { if (!(await db.get('clients', clientId))?.assistantsNeedUpdate) await db.patch('clients', clientId, { assistantsNeedUpdate: true, assistantsNeedUpdateSince: new Date().toISOString() }); } catch { /* the answer still says it was held */ }
    return { ok: true, held };
  }
  try {
    const c = await db.patch('clients', clientId, { assistantsNeedUpdate: true, assistantsNeedUpdateSince: new Date().toISOString(), assistantsNeedUpdateWhy: null });
    await notifyTeam(`${c?.name || clientId}: ${why}, but the assistants could not be updated on the voice engine (${failed[0].slice(0, 160)}${failed.length > 1 ? `, and ${failed.length - 1} more` : ''}). Calls still use the earlier details. Open the client in the console and update its assistants; the account stays marked until that works.`, { clientId });
  } catch { /* the answer below still says it failed */ }
  return { ok: false, failed };
}

// ---- first-boot seed: the reseller's own account, plus demo tenants outside production ----
export async function seed() {
  if (await db.count('clients')) return { seeded: false };
  // Two instances starting on an empty database both get here; the one that loses a create carries on.
  const make = (input) => createClient(input, 'system').catch((e) => { if (!(e instanceof ValidationError && /already exists/.test(e.message))) throw e; });
  await make({
    id: 'tcc', name: cfg.seller.name, tier: 'growth', vertical: 'ca_tax', status: 'active', internal: true, crm: { type: 'zoho' },
    // The team's alert number doubles as the contact number, when it is a number: a mistyped setting must not stop the first start.
    phone: isValidE164(normalizePhone(cfg.escalationWhatsapp)) ? cfg.escalationWhatsapp : undefined,
    profile: { businessName: cfg.seller.name, persona: 'Sahayak', city: 'Jaipur', escalationPhone: cfg.escalationWhatsapp || '' },
  });
  // Carry over agent ids created by v1.x (`npm run create-agents`).
  const legacy = path.join(__dirname, '..', 'config', 'agent-ids.json');
  if (fs.existsSync(legacy)) {
    try {
      for (const [key, engineAgentId] of Object.entries(JSON.parse(fs.readFileSync(legacy, 'utf8')))) {
        if (engineAgentId && ARCHETYPES[key]) await db.put('agents', agentDocId('tcc', key), { clientId: 'tcc', key, engine: 'bolna', engineAgentId, name: key, category: ARCHETYPES[key].category, version: 'legacy', at: new Date().toISOString() });
      }
    } catch (e) { console.error('[seed] legacy agent-ids import failed', e.message); }
  }
  if (cfg.seedDemo) {
    const demo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'clients.sample.json'), 'utf8'));
    for (const d of demo) if (d.id !== 'tcc') await make({ ...d, demo: true });
  }
  // In dry run nothing is created on a real engine, so set every seeded account up straight away.
  for (const c of await listClients()) if (getEngine(c.engine).isDry()) await provisionAgents(c.id, { actor: 'system' });
  return { seeded: true };
}

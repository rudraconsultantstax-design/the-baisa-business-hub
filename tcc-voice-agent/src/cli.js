#!/usr/bin/env node
// Operator CLI.  npm run tcc -- <command>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfg, billingConfigProblems, sellerGstinProblem, suppressionWarning, oldModelWarning } from './config/env.js';
import { initDb, db } from './db/index.js';
import * as clients from './services/clients.js';
import * as billing from './services/billing.js';
import { processCallEvent } from './services/events.js';
import { placeCall, callDocId } from './services/calls.js';
import { engineStatus } from './engines/index.js';
import * as bolna from './engines/bolna.js';
import { voiceWarning } from './engines/voices.js';
import { agentKeysFor, VERTICALS } from './verticals/index.js';
import { TIERS } from './config/tiers.js';
import { inr, prevMonth, monthLabel, stateLabel } from './util/money.js';
import { VERSION } from './version.js';
import * as backup from './services/backup.js';
import { audit } from './services/audit.js';
import { channelsOn, channelLabel, halfSet } from './integrations/notify.js';
import { canMessage } from './integrations/client-message.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
const flags = Object.fromEntries(rest.filter((a) => a.startsWith('--')).map((a) => { const [k, ...v] = a.slice(2).split('='); return [k, v.length ? v.join('=') : true]; }));
// --name "Asha Clinic" is written as often as --name="Asha Clinic".
rest.forEach((a, i) => { if (flags[a.slice(2)] === true && a.startsWith('--') && !['force', 'finalize'].includes(a.slice(2)) && rest[i + 1] && !rest[i + 1].startsWith('--')) flags[a.slice(2)] = rest[i + 1]; });
const args = rest.filter((a) => !a.startsWith('--'));
// For the person at the keyboard, not for a log: a new key is shown here once.
const out = (...a) => process.stdout.write(`${a.map(String).join(' ')}\n`);

const HELP = `TCC Voice Agent v${VERSION}

  doctor                          Check configuration and print the go-live checklist
  clients                         List clients
  client:add --name="…" --vertical=clinic --tier=growth [--engine=bolna] [--gstin=…] [--status=active]
  client:key <clientId>           Replace a client's API key
  provision <clientId|all>        Create or update the client's assistants on its voice engine
  webhooks <clientId>             Print the Bolna webhook link for each assistant
  invoices [YYYY-MM]              Preview a month's invoices (the running month if none is given)
  invoices [YYYY-MM] --finalize   Issue numbered invoices: for last month if none is given. A month that is
                                  still running needs --force as well; a month that has not started is refused
  demo-data                       Add sample calls for this month to EVERY active client, your own account and
                                  real clients included: they appear in call lists, statistics and usage, and so
                                  on the next invoice. For showing the product on a trial installation (dry run only)
  backup:token                    Print the token that whatever fetches GET /backup has to send
  backup:save <file>              Write everything in storage to one encrypted file on this machine
  backup:check <file>             Open a backup, read all of it and count what is inside. Changes nothing
  backup:restore <file> [--force] Put a backup into empty storage. With --force also into storage that is not empty:
                                  what is there now is saved to a file of its own first, then replaced

Verticals: ${Object.keys(VERTICALS).join(', ')}    Tiers: ${Object.keys(TIERS).join(', ')}`;

// An installation set up from an older example file has the models of that time written out, and stays on them. These
// are the defaults of config/env.js (test/ops.test.js holds the two together).
const ownModels = () => [['BOLNA_LLM_MODEL', cfg.llmModel, 'gpt-5.4-mini'], ['BOLNA_TRANSCRIBER_MODEL', cfg.bolnaTranscriber, 'syl'], ['BOLNA_VOICE_MODEL', cfg.bolnaVoiceModel, 'sonic-3.6']]
  .filter(([, used, standard]) => used !== standard).map(([name, used, standard]) => `${name} is ${used} (this version uses ${standard})`);

async function doctor() {
  const e = engineStatus();
  let dbOk = false; try { await db.ping(); dbOk = true; } catch { /* reported below */ }
  // What storage itself says a person has to put right (a counters file that is missing or behind the invoices).
  let storeProblems = []; try { storeProblems = (await db.problems()).map((p) => p.message); } catch { /* storage is not reachable: said above */ }
  const s = cfg.seller;
  const numberProblem = billing.invoiceNumberProblem();
  const gstinProblem = sellerGstinProblem(), optOutExpiry = suppressionWarning(), oldModel = oldModelWarning();
  const sellerProblems = billingConfigProblems().filter((p) => p !== numberProblem && p !== gstinProblem);
  // [what, ok, note, must be right before going live]
  let outdated = []; try { outdated = await clients.findOutdatedAssistants({ mark: false }); } catch { /* storage is not reachable: said above */ }
  const checks = [
    ['Storage reachable', dbOk, `${db.kind}${db.kind === 'file' ? ' — fine for one server; set DATABASE_URL for Postgres' : ''}`, true],
    ['Invoice numbers can be given out', !storeProblems.length, storeProblems.join(' ') || 'the stored counter agrees with the invoices already issued', true],
    ['INTERNAL_API_KEY set (20+ characters)', cfg.adminKey.length >= 20, 'admin console and API', true],
    ['BOLNA_WEBHOOK_TOKEN set (20+ characters)', cfg.webhookSecret.length >= 20, 'signs every webhook link', true],
    ['PUBLIC_BASE_URL is https', /^https:\/\//.test(cfg.publicBaseUrl), cfg.publicBaseUrl, true],
    ['A voice engine is connected', Object.values(e).includes('live'), `bolna=${e.bolna}, elevenlabs=${e.elevenlabs}${cfg.dryRun ? ' (DRY_RUN=true)' : ''}`, true],
    ['Assistants on the engine are up to date', !outdated.length, outdated.length ? `behind this version: ${outdated.slice(0, 5).map((c) => c.id).join(', ')}${outdated.length > 5 ? ` and ${outdated.length - 5} more` : ''}. Run "node src/cli.js provision all"` : 'they hold the current scripts and questions'],
    ['The AI model goes on working', !oldModel, oldModel || cfg.llmModel],
    ['Models: the standard of this version', !ownModels().length, ownModels().length ? `${ownModels().join('; ')}. To use the standard, take the setting out, restart, and run "node src/cli.js provision all"` : [cfg.llmModel, cfg.bolnaTranscriber, cfg.bolnaVoiceModel].join(', ')],
    ['The voice belongs to the voice model', !voiceWarning(), voiceWarning() || cfg.bolnaVoiceModel],
    ['ElevenLabs webhook secret set', e.elevenlabs !== 'live' || !!cfg.elevenWebhookSecret, 'only needed when ElevenLabs is used'],
    ['Seller GSTIN set and valid', !gstinProblem, gstinProblem || 'printed on every tax invoice; no invoice is issued without it'],
    ['Seller state agrees with the GSTIN', !sellerProblems.length, sellerProblems[0] || `invoices are issued from ${stateLabel(s.stateCode, s.state)}`],
    ['Invoice numbers fit the GST limit', !numberProblem, numberProblem || `${s.invoicePrefix}/26-27/0001 is ${s.invoicePrefix.length + 11} of 16 characters`, true],
    ['Seller bank or UPI details set', !!(s.bank || s.upi), 'printed on invoices'],
    ['Contact for data questions set', !!(s.email || s.phone), [s.email, s.phone].filter(Boolean).join(', ') || 'SELLER_EMAIL and SELLER_PHONE: the privacy page must say how people reach you'],
    ['Razorpay connected', !!(cfg.razorpayKeyId && cfg.razorpayKeySecret), 'optional — adds a Pay link to invoices'],
    ['Team alerts configured', !!channelsOn().length, [channelsOn().map(channelLabel).join(', ') || 'Telegram, a web address of yours, Slack, or WhatsApp template + number', ...halfSet()].join('. ')],
    ['Clients hear about a waiting caller', canMessage('caller_waiting'), canMessage('caller_waiting') ? 'by WhatsApp' : 'needed before your first client: CLIENT_MESSAGE_URL, or INTERAKT_API_KEY with INTERAKT_TPL_CLIENT_CALL'],
    ['Backups can be fetched', !backup.backupProblem(), backup.backupProblem() || 'GET /backup, with the token that backup:token prints'],
    ['DND scrub service connected', !!cfg.dndScrubUrl, 'optional layer for sales calls (consent is always required)'],
    ['DLT enforced for sales calls', cfg.requireDltForPromo, 'automatic in production'],
    ['Do-not-call requests are kept for good', !optOutExpiry, optOutExpiry || 'a number stays blocked until your team removes it'],
  ];
  out(`\nTCC Voice Agent v${VERSION} — configuration check\n`);
  for (const [name, ok, note] of checks) out(`  ${ok ? '✓' : '✗'} ${name.padEnd(40)} ${note}`);
  const all = await clients.listClients();
  out(`\n  Clients: ${all.length} (${all.filter((c) => c.status === 'active').length} active, ${all.filter((c) => c.status === 'trial').length} trial)`);
  for (const c of all) {
    const ag = await clients.listAgents(c.id);
    const want = agentKeysFor(c).length;
    // Simulated is decided by the made-up id, not by the stored flag: older versions cleared the flag and kept the id.
    const simulated = ag.filter(clients.isSimulated).length;
    out(`    ${c.id.padEnd(22)} ${c.engine.padEnd(11)} assistants ${ag.length - simulated}/${want} live${simulated ? ` (${simulated} simulated)` : ''}`);
  }
  const must = checks.filter(([, ok, , required]) => required && !ok).length;
  out(must ? `\n  ${must} required item(s) missing — see docs/GO-LIVE.md\n` : '\n  Ready to take real calls.\n');
  return must ? 1 : 0;
}

async function invoices() {
  const running = billing.monthKey();
  const issue = !!flags.finalize;
  // Issuing is final. With no month given it is the last finished month, never the one still running.
  const month = args[0] || (issue ? prevMonth(running) : running);
  if (!billing.isMonth(month)) { out('The month must look like 2026-07.'); return 1; }
  if (issue) {
    if (month > running) { out(`${monthLabel(month)} has not started yet, so there is nothing to invoice.`); return 1; }
    if (month === running && !flags.force) { out(`${monthLabel(month)} is not over yet. Invoices are issued once a month has ended.\nTo issue the running month early on purpose, run the command again with --force.`); return 1; }
    if (billing.issuingProblem()) { out(billing.issuingProblem()); return 1; } // a prefix that cannot be filed, or no valid seller GSTIN
  }
  const rows = issue ? await billing.finalizeAll(month, { actor: 'cli' }) : (await billing.portfolio(month)).invoices;
  out(`\nInvoices for ${monthLabel(month)}${issue ? ' (issued)' : ' (preview — add --finalize to issue)'}\n`);
  let failed = 0;
  for (const i of rows) {
    if (i.error) { failed++; out(`  ! ${i.error}`); continue; }
    if (i.skipped) { out(`  ${'-'.padEnd(16)} ${String(i.client).slice(0, 28).padEnd(28)} not invoiced: ${i.notBillable || i.skipped}`); continue; }
    out(`  ${(i.number || 'draft').padEnd(16)} ${String(i.client).slice(0, 28).padEnd(28)} ${i.tier.padEnd(10)} ${String(i.monthMinutes ?? i.minutes).padStart(8)} min  ${inr(i.total).padStart(11)}  ${i.taxType.padEnd(9)} margin ${i.economics.marginPct}%${i.economics.lowMargin ? '  LOW' : ''}`);
    if (!i.number) for (const w of i.warnings || []) out(`      check: ${w}`);
  }
  const p = await billing.portfolio(month);
  // Numbers taken from the series that are on no invoice, so a gap in the list above explains itself.
  for (const u of p.unusedNumbers) out(`  ${String(u.number).padEnd(16)} ${String(u.client || u.clientId || '').slice(0, 28).padEnd(28)} not used: ${u.why}`);
  out(`\n  ${p.clients} clients · MRR ${inr(p.mrr)} · issued ${inr(p.issuedTotal)} · still in draft ${inr(p.draftTotal)} · profit ${inr(p.monthlyProfit)} · awaiting payment ${inr(p.outstanding)}\n`);
  const dir = cfg.dataDir || path.join(__dirname, '..', 'data');
  fs.mkdirSync(dir, { recursive: true });
  const quoted = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  // One row per invoice, then one per number that was taken and is on no invoice (status "not used", the reason in `note`).
  const csv = [['invoice', 'client', 'tier', 'month', 'minutes', 'base', 'overage', 'setup', 'taxable', 'cgst', 'sgst', 'igst', 'total', 'status', 'cost', 'profit', 'margin_pct', 'invoice_date', 'place_of_supply', 'note'],
    ...p.invoices.map((i) => [i.number || '', quoted(i.client), i.tier, i.month, i.monthMinutes ?? i.minutes, i.lineItems.base, i.lineItems.overage, i.lineItems.setup, i.subtotal, i.cgst, i.sgst, i.igst, i.total, i.status, i.economics.cost, i.economics.profit, i.economics.marginPct, i.invoiceDate || '', i.placeOfSupply, '']),
    ...p.unusedNumbers.map((u) => [u.number, quoted(u.client || u.clientId), '', u.month, '', '', '', '', '', '', '', '', '', 'not used', '', '', '', String(u.at || '').slice(0, 10), '', quoted(u.why)])];
  const file = path.join(dir, `invoices-${month}.csv`);
  fs.writeFileSync(file, csv.map((r) => r.join(',')).join('\n') + '\n');
  out(`  Wrote ${file}\n`);
  return failed ? 1 : 0;
}

// Realistic sample traffic so the console and portal can be shown to a prospect before go-live.
async function demoData() {
  if (!cfg.dryRun && !flags.force) { out('Refusing: demo data is only generated in dry run (DRY_RUN=true).'); return 1; }
  const samples = [
    ['user: haan confirm hai, main aa jaunga', {}, 55], ['user: abhi busy hoon, kal subah call karna', {}, 28], ['user: nahi chahiye, zaroorat nahi hai', {}, 22],
    ['user: mujhe aaj hi chahiye, urgent hai, details bhej do', { name: 'Rakesh' }, 140], ['user: theek hai, payment kal kar dunga', { promised_pay_date: 'kal' }, 64],
    ['user: 5. service bahut acchi thi, dhanyavad', {}, 40], ['user: mujhe manager se baat karni hai, galat charge laga hai', {}, 95], ['user: price kitna hai, whatsapp par bhej do', { name: 'Pooja' }, 110],
    ['', {}, 3], ['user: 2. bahut wait karna pada', {}, 38],
  ];
  let stored = 0, already = 0, refused = 0, unsigned = false;
  const now = Date.now();
  for (const c of (await clients.listClients()).filter((x) => x.status === 'active')) {
    const keys = agentKeysFor(c);
    for (let i = 0; i < 46; i++) {
      const key = keys[i % keys.length];
      const [t, ex, sec] = samples[(i * 7 + c.id.length) % samples.length];
      const at = new Date(now - ((i * 37) % 14) * 86400000 - ((i * 53) % 9) * 3600000);
      if (at.toISOString().slice(0, 7) !== new Date(now).toISOString().slice(0, 7)) continue; // keep it inside the current month
      const to = `+9198290${String(10000 + ((i * 7919 + c.id.length * 131) % 89999))}`;
      const inbound = key === 'receptionist';
      const failed = !inbound && i % 9 === 4;
      const id = `demo-${c.id}-${i}`;
      if (await db.get('calls', callDocId('bolna', id))) { already++; continue; } // from an earlier run: left as it is
      const evt = bolna.parseWebhook({
        body: failed ? { id, status: 'no-answer', telephony_data: { to_number: to } }
          : { id, status: 'completed', conversation_duration: sec + (i % 5) * 9, transcript: t ? `assistant: Namaste, main ${c.profile?.persona || 'AI assistant'} bol raha hoon.\n${t}\nassistant: Dhanyavaad, aapka din shubh ho.` : '', extracted_data: ex,
            telephony_data: inbound ? { call_type: 'inbound', from_number: to, to_number: '+911414000000' } : { call_type: 'outbound', to_number: to } },
        query: { client_id: c.id, agent: key, token: bolna.webhookToken(c.id, key) },
      });
      // Sample calls go through the same signed link as real ones, so they are counted by what was really stored.
      if (evt.unauthorized) { unsigned = true; refused++; continue; }
      const r = await processCallEvent(evt, { now: at });
      if (!r?.ok || r.ignored) refused++; else if (r.duplicate) already++; else stored++;
    }
  }
  if (!stored && !already) {
    out(unsigned ? 'No sample calls could be stored, because BOLNA_WEBHOOK_TOKEN is not set: sample calls arrive through the same signed link as real calls. Set BOLNA_WEBHOOK_TOKEN (for example with: openssl rand -hex 24) and run this command again.'
      : refused ? `No sample calls could be stored: all ${refused} were refused. Run "doctor" to check the configuration.`
        : 'No sample calls were stored, because there is no active client to make them for. Add a client with status active first (client:add --status=active).');
    return 1;
  }
  out(`Stored ${stored} sample call${stored === 1 ? '' : 's'} across the active clients.${already ? ` ${already} from an earlier run were already there and were left as they are.` : ''}${refused ? ` ${refused} could not be stored.` : ''}`);
  return 0;
}

// ---- backups (services/backup.js) ----
const usage = (what) => { out(`Usage: ${what}`); return 1; };
const size = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`);
const moment = (iso) => `${new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} (India time)`;
const contents = (docs) => Object.entries(docs).sort().map(([c, n]) => `    ${String(n).padStart(7)}  ${backup.NAMES[c]?.[1] || c}`).join('\n');
async function backupSave() {
  if (!args[0]) return usage('backup:save <file>');
  const r = await backup.saveBackup(args[0]);
  await audit('cli', 'backup.save', 'storage', { records: r.records, bytes: r.bytes });
  out(`Saved ${r.records} records and ${r.counters} counters to ${path.resolve(args[0])} (${size(r.bytes)}, encrypted).\nIt can be opened only with the BACKUP_KEY that is set now. Keep a copy of the file, and of the key, away from this machine.`);
  return 0;
}
async function backupCheck() {
  if (!args[0]) return usage('backup:check <file>');
  const r = await backup.checkBackup(args[0]);
  out(`This backup is complete and can be opened with the BACKUP_KEY that is set now.\n\n  Made on ${moment(r.at)} by version ${r.app}, from ${r.store === 'postgres' ? 'Postgres' : 'file storage'}. It holds ${backup.total(r.docs)} records:\n${contents(r.docs)}`);
  for (const [name, n] of Object.entries(r.counters)) out(`    ${String(n).padStart(7)}  is the last number used in ${name.startsWith('invoice:') ? `the invoice series ${name.slice(8)}` : `"${name}"`}`);
  return 0;
}
async function backupRestore() {
  if (!args[0]) return usage('backup:restore <file> [--force]');
  const r = await backup.restoreBackup(args[0], { force: !!flags.force });
  await audit('cli', 'backup.restore', 'storage', { madeAt: r.at, records: backup.total(r.docs), replaced: backup.total(r.replaced.docs) });
  if (r.before) out(`What was in storage before (${backup.total(r.replaced.docs)} records) was first saved to ${r.before}, and then replaced.\n`);
  out(`Put back the backup made on ${moment(r.at)}: ${backup.total(r.docs)} records and ${r.counters} counters.\n${contents(r.docs)}`);
  if (backup.total(r.kept)) out(`\nKept as they were, so that nobody who asked not to be called is called again and nobody more often in a day than allowed: ${backup.listed(r.kept)}. An invoice number that was already used is not used again either.`);
  if (r.paused.length) out(`\n${r.paused.length === 1 ? '1 campaign was' : `${r.paused.length} campaigns were`} running when the backup was made, and ${r.paused.length === 1 ? 'is' : 'are'} paused now: ${r.paused.map((n) => `"${n}"`).join(', ')}. The backup does not know who was called after it was made, and those people would be rung again. Look through the list of contacts before you start a campaign again.`);
  for (const [name, n] of Object.entries(r.raised)) out(`\nThe counter "${name}" was behind the invoices in this backup and was set to ${n}, so that no invoice number is given out twice.`);
  if (r.erased) out(`\nThe data of ${r.erased === 1 ? '1 person' : `${r.erased} people`} was erased after that backup was made and was left out.`);
  out(r.compared ? (r.keys.length ? `\nThe API key and signing secret stay the ones in use now, not those of that day, for: ${r.keys.join(', ')}.` : '') : '\nAPI keys and signing secrets are the ones of that day. A key that was replaced since then works again and the newer one does not: make a new key for every client whose key you had replaced.');
  out(`\nAnything recorded after that backup was made is not in it, for example calls and invoices.${r.compared ? '' : ' If you were asked since then to erase somebody\'s data or not to call them, do it again now.'}\nIf the server is running, restart it now.`);
  return 0;
}

const run = {
  'backup:token': async () => { const p = backup.backupProblem(); out(p || backup.backupToken()); return p ? 1 : 0; },
  'backup:save': backupSave,
  'backup:check': backupCheck,
  'backup:restore': backupRestore,
  help: async () => { out(HELP); return 0; },
  doctor,
  invoices,
  'demo-data': demoData,
  clients: async () => { for (const c of await clients.listClients()) out(`${c.id.padEnd(24)} ${c.status.padEnd(8)} ${c.tier.padEnd(10)} ${c.vertical.padEnd(12)} ${c.engine.padEnd(11)} ${c.name}`); return 0; },
  'client:add': async () => {
    if (!flags.name) { out('Usage: client:add --name="Business name" --vertical=clinic --tier=growth'); return 1; }
    const r = await clients.createClient({ name: flags.name, vertical: flags.vertical || 'ca_tax', tier: flags.tier || 'reception', engine: flags.engine || undefined, gstin: flags.gstin || undefined, phone: flags.phone || undefined, contact: flags.contact || undefined, status: flags.status || 'trial' }, 'cli');
    const prov = await clients.provisionAgents(r.client.id, { actor: 'cli' });
    out(`\nClient "${r.client.name}" created as ${r.client.id} (${r.client.status}, ${r.client.tier}, ${r.client.engine}).`);
    out(`\n  API key (shown once):        ${r.apiKey}\n  Event signing secret:        ${r.eventSecret}\n`);
    for (const p of prov) out(`  ${p.action === 'error' ? '✗' : '✓'} ${p.key.padEnd(18)} ${p.action}${p.error ? ' — ' + p.error : ''}`);
    return 0;
  },
  'client:key': async () => { const k = await clients.rotateKey(args[0], 'cli'); out(k ? `New API key for ${args[0]} (shown once): ${k}` : `Unknown client ${args[0]}`); return k ? 0 : 1; },
  provision: async () => {
    const ids = args[0] === 'all' ? (await clients.listClients()).map((c) => c.id) : [args[0] || 'tcc'];
    let bad = 0;
    for (const id of ids) {
      out(`\n${id}`);
      for (const p of await clients.provisionAgents(id, { force: !!flags.force, actor: 'cli' })) { if (p.action === 'error') bad++; out(`  ${p.action === 'error' ? '✗' : '✓'} ${p.key.padEnd(18)} ${p.action.padEnd(10)} ${p.engineAgentId || p.error || ''}`); }
    }
    out(bad ? `\n${bad} assistant(s) failed.` : '\nDone. For incoming calls, connect your phone number in the console: open the client\'s page and press "Connect a number" under "Phone number".');
    return bad ? 1 : 0;
  },
  webhooks: async () => { const c = await clients.getClient(args[0] || 'tcc'); if (!c) { out('Unknown client'); return 1; } for (const k of agentKeysFor(c)) out(`${k.padEnd(18)} ${bolna.webhookUrl(c.id, k)}`); out(`\nElevenLabs (workspace-level, all clients): ${cfg.publicBaseUrl}/webhooks/elevenlabs`); return 0; },
};

// The token and the check need no storage, so they work while the server holds its data folder. Saving and
// restoring take storage as they find it: a first start's own account, created on the way in, would make empty
// storage look used.
const NO_STORAGE = ['backup:token', 'backup:check'], AS_IT_IS = ['backup:save', 'backup:restore'];
let code = 1;
try {
  if (!NO_STORAGE.includes(cmd)) await initDb();
  if (![...NO_STORAGE, ...AS_IT_IS].includes(cmd)) await clients.seed();
  code = await (run[cmd] || run.help)();
} catch (e) {
  // With file storage only one program can have the data open. When the service is running this tool is
  // told so in plain words (STORE_LOCKED); so is a data folder that cannot be written to, a DATABASE_URL that is
  // not a database address, and a counters file that is missing, behind the invoices or cannot be read.
  // Those sentences are shown as they are, without a stack trace, and nothing is changed.
  console.error(['STORE_LOCKED', 'STORE_UNUSABLE', 'STORE_LOCK_LOST', 'DATABASE_URL_BAD', 'COUNTERS_UNREADABLE', 'COUNTERS_MISSING', 'COUNTERS_BEHIND', 'BACKUP'].includes(e?.code) ? e.message : `Error: ${e?.message || e}`);
}
await db.close().catch(() => {});
process.exit(code);

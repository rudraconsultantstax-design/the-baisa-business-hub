#!/usr/bin/env node
// Operator CLI.  npm run tcc -- <command>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cfg } from './config/env.js';
import { initDb, db } from './db/index.js';
import * as clients from './services/clients.js';
import * as billing from './services/billing.js';
import { processCallEvent } from './services/events.js';
import { placeCall } from './services/calls.js';
import { engineStatus } from './engines/index.js';
import * as bolna from './engines/bolna.js';
import { agentKeysFor, VERTICALS } from './verticals/index.js';
import { TIERS } from './config/tiers.js';
import { inr } from './util/money.js';
import { VERSION } from './version.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const [cmd, ...rest] = process.argv.slice(2);
const flags = Object.fromEntries(rest.filter((a) => a.startsWith('--')).map((a) => { const [k, ...v] = a.slice(2).split('='); return [k, v.length ? v.join('=') : true]; }));
const args = rest.filter((a) => !a.startsWith('--'));
const out = (...a) => console.log(...a);

const HELP = `TCC Voice Agent v${VERSION}

  doctor                          Check configuration and print the go-live checklist
  clients                         List clients
  client:add --name="…" --vertical=clinic --tier=growth [--engine=bolna] [--gstin=…] [--status=active]
  client:key <clientId>           Replace a client's API key
  provision <clientId|all>        Create or update the client's assistants on its voice engine
  webhooks <clientId>             Print the Bolna webhook link for each assistant
  invoices [YYYY-MM] [--finalize] Print the month's invoices; --finalize issues numbered invoices
  demo-data                       Fill the demo clients with sample calls (dry run only)

Verticals: ${Object.keys(VERTICALS).join(', ')}    Tiers: ${Object.keys(TIERS).join(', ')}`;

async function doctor() {
  const e = engineStatus();
  let dbOk = false; try { await db.ping(); dbOk = true; } catch { /* reported below */ }
  const s = cfg.seller;
  const checks = [
    ['Storage reachable', dbOk, `${db.kind}${db.kind === 'file' ? ' — fine for one server; set DATABASE_URL for Postgres' : ''}`],
    ['INTERNAL_API_KEY set (20+ characters)', cfg.adminKey.length >= 20, 'admin console and API'],
    ['BOLNA_WEBHOOK_TOKEN set (20+ characters)', cfg.webhookSecret.length >= 20, 'signs every webhook link'],
    ['PUBLIC_BASE_URL is https', /^https:\/\//.test(cfg.publicBaseUrl), cfg.publicBaseUrl],
    ['A voice engine is connected', Object.values(e).includes('live'), `bolna=${e.bolna}, elevenlabs=${e.elevenlabs}${cfg.dryRun ? ' (DRY_RUN=true)' : ''}`],
    ['ElevenLabs webhook secret set', e.elevenlabs !== 'live' || !!cfg.elevenWebhookSecret, 'only needed when ElevenLabs is used'],
    ['Seller GSTIN set', !!s.gstin, 'printed on tax invoices'],
    ['Seller bank or UPI details set', !!(s.bank || s.upi), 'printed on invoices'],
    ['Razorpay connected', !!(cfg.razorpayKeyId && cfg.razorpayKeySecret), 'optional — adds a Pay link to invoices'],
    ['Team alerts configured', !!(cfg.slackWebhook || (cfg.escalationWhatsapp && process.env.INTERAKT_TPL_TEAM_ALERT)), 'Slack webhook, or WhatsApp template + number'],
    ['DND scrub service connected', !!cfg.dndScrubUrl, 'optional layer for sales calls (consent is always required)'],
    ['DLT enforced for sales calls', cfg.requireDltForPromo, 'automatic in production'],
  ];
  out(`\nTCC Voice Agent v${VERSION} — configuration check\n`);
  for (const [name, ok, note] of checks) out(`  ${ok ? '✓' : '✗'} ${name.padEnd(40)} ${note}`);
  const all = await clients.listClients();
  out(`\n  Clients: ${all.length} (${all.filter((c) => c.status === 'active').length} active, ${all.filter((c) => c.status === 'trial').length} trial)`);
  for (const c of all) {
    const ag = await clients.listAgents(c.id);
    const want = agentKeysFor(c).length;
    out(`    ${c.id.padEnd(22)} ${c.engine.padEnd(11)} assistants ${ag.filter((a) => !a.dryRun).length}/${want} live${ag.some((a) => a.dryRun) ? ` (${ag.filter((a) => a.dryRun).length} simulated)` : ''}`);
  }
  const must = checks.slice(0, 5).filter(([, ok]) => !ok).length;
  out(must ? `\n  ${must} required item(s) missing — see docs/GO-LIVE.md\n` : '\n  Ready to take real calls.\n');
  return must ? 1 : 0;
}

async function invoices() {
  const month = args[0] || billing.monthKey();
  if (!billing.isMonth(month)) { out('Month must look like 2026-07'); return 1; }
  const rows = flags.finalize ? await billing.finalizeAll(month, { actor: 'cli' }) : (await billing.portfolio(month)).invoices;
  out(`\nInvoices for ${month}${flags.finalize ? ' (issued)' : ' (preview — add --finalize to issue)'}\n`);
  for (const i of rows) {
    if (i.error) { out(`  ! ${i.error}`); continue; }
    out(`  ${(i.number || 'draft').padEnd(16)} ${i.client.slice(0, 28).padEnd(28)} ${i.tier.padEnd(10)} ${String(i.minutes).padStart(8)} min  ${inr(i.total).padStart(11)}  ${i.taxType.padEnd(9)} margin ${i.economics.marginPct}%${i.economics.lowMargin ? '  LOW' : ''}`);
  }
  const p = await billing.portfolio(month);
  out(`\n  ${p.clients} clients · MRR ${inr(p.mrr)} · billed ${inr(p.billed)} · profit ${inr(p.monthlyProfit)} · awaiting payment ${inr(p.outstanding)}\n`);
  const dir = cfg.dataDir || path.join(__dirname, '..', 'data');
  fs.mkdirSync(dir, { recursive: true });
  const csv = [['invoice', 'client', 'tier', 'month', 'minutes', 'base', 'overage', 'setup', 'taxable', 'cgst', 'sgst', 'igst', 'total', 'status', 'cost', 'profit', 'margin_pct'],
    ...p.invoices.map((i) => [i.number || '', `"${i.client.replace(/"/g, '""')}"`, i.tier, i.month, i.minutes, i.lineItems.base, i.lineItems.overage, i.lineItems.setup, i.subtotal, i.cgst, i.sgst, i.igst, i.total, i.status, i.economics.cost, i.economics.profit, i.economics.marginPct])];
  const file = path.join(dir, `invoices-${month}.csv`);
  fs.writeFileSync(file, csv.map((r) => r.join(',')).join('\n') + '\n');
  out(`  Wrote ${file}\n`);
  return 0;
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
  let n = 0;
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
      await processCallEvent(bolna.parseWebhook({
        body: failed ? { id, status: 'no-answer', telephony_data: { to_number: to } }
          : { id, status: 'completed', conversation_duration: sec + (i % 5) * 9, transcript: t ? `assistant: Namaste, main ${c.profile?.persona || 'AI assistant'} bol raha hoon.\n${t}\nassistant: Dhanyavaad, aapka din shubh ho.` : '', extracted_data: ex,
            telephony_data: inbound ? { call_type: 'inbound', from_number: to, to_number: '+911414000000' } : { call_type: 'outbound', to_number: to } },
        query: { client_id: c.id, agent: key, token: bolna.webhookToken(c.id, key) },
      }), { now: at });
      n++;
    }
  }
  out(`Created ${n} sample calls across the active clients.`);
  return 0;
}

const run = {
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
    out(bad ? `\n${bad} assistant(s) failed.` : '\nDone. In Bolna, attach your +91 number to the "receptionist" assistant for incoming calls.');
    return bad ? 1 : 0;
  },
  webhooks: async () => { const c = await clients.getClient(args[0] || 'tcc'); if (!c) { out('Unknown client'); return 1; } for (const k of agentKeysFor(c)) out(`${k.padEnd(18)} ${bolna.webhookUrl(c.id, k)}`); out(`\nElevenLabs (workspace-level, all clients): ${cfg.publicBaseUrl}/webhooks/elevenlabs`); return 0; },
};

await initDb();
await clients.seed();
let code = 1;
try { code = await (run[cmd] || run.help)(); } catch (e) { console.error('Error:', e.message); }
await db.close();
process.exit(code);

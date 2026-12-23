// Tenancy: reseller clients, their API keys, and their per-client voice agents.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { TIERS } from '../config/tiers.js';
import { VERTICALS, ARCHETYPES, TIER_AGENT_LIMIT, buildAgentSpec, agentKeysFor, defaultProfile } from '../verticals/index.js';
import { ENGINES, getEngine } from '../engines/index.js';
import { newApiKey, sha256, normalizePhone, newId } from '../util/ids.js';
import { audit } from './audit.js';
import { isPublicHttpsUrl } from '../util/net.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ID_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;
export const STATUSES = ['trial', 'active', 'paused', 'churned'];

export class ValidationError extends Error { constructor(m) { super(m); this.status = 400; } }
const bad = (m) => { throw new ValidationError(m); };

export const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

// Never leak key hashes or secrets through an API.
export function publicClient(c) {
  if (!c) return null;
  const { apiKeyHash, eventSecret, ...rest } = c;
  return { ...rest, hasApiKey: !!apiKeyHash, hasEventSecret: !!eventSecret };
}

function validate(c) {
  if (!ID_RE.test(c.id)) bad('id must be 2-41 chars: lowercase letters, digits, hyphens');
  if (!c.name || String(c.name).trim().length < 2) bad('name is required');
  if (!TIERS[c.tier]) bad(`tier must be one of: ${Object.keys(TIERS).join(', ')}`);
  if (!VERTICALS[c.vertical]) bad(`vertical must be one of: ${Object.keys(VERTICALS).join(', ')}`);
  if (!ENGINES[c.engine]) bad(`engine must be one of: ${Object.keys(ENGINES).join(', ')}`);
  if (!STATUSES.includes(c.status)) bad(`status must be one of: ${STATUSES.join(', ')}`);
  if (c.gstin && !GSTIN_RE.test(c.gstin)) bad('gstin is not a valid 15-character GSTIN');
  if (c.stateCode && !/^\d{2}$/.test(c.stateCode)) bad('stateCode must be a 2-digit GST state code');
  if (c.gstin && c.stateCode && c.gstin.slice(0, 2) !== c.stateCode) bad('stateCode does not match the GSTIN (its first two digits are the state code)');
  if (c.webhookUrl && !isPublicHttpsUrl(c.webhookUrl)) bad('webhookUrl must be a public https:// address');
  for (const k of c.agentKeys || []) if (!ARCHETYPES[k]) bad(`unknown agent "${k}"`);
  const limit = TIER_AGENT_LIMIT[c.tier] ?? 99;
  if (c.agentKeys?.length > limit) bad(`${TIERS[c.tier].name} tier allows up to ${limit} agents (got ${c.agentKeys.length})`);
  if (c.callWindow && !(c.callWindow.start >= 0 && c.callWindow.end <= 24 && c.callWindow.start < c.callWindow.end)) bad('callWindow must be {start,end} hours with start < end');
  for (const k of ['monthlyOverride', 'overageOverride', 'minuteCap']) if (c[k] != null && !(Number(c[k]) >= 0)) bad(`${k} must be a non-negative number`);
}

const EDITABLE = ['name', 'contact', 'phone', 'email', 'gstin', 'stateCode', 'address', 'tier', 'vertical', 'engine', 'status',
  'profile', 'agentKeys', 'dlt', 'callWindow', 'webhookUrl', 'whatsapp', 'crm', 'monthlyOverride', 'overageOverride',
  'setupBilledMonth', 'minuteCap', 'fromNumber', 'enginePhoneNumberId', 'internal', 'notes'];

function shape(input, base = {}) {
  const c = { ...base };
  for (const k of EDITABLE) if (input[k] !== undefined) c[k] = input[k];
  if (c.phone) c.phone = normalizePhone(c.phone);
  // The GSTIN is authoritative for the place of supply: its first two digits are the state code.
  if (c.gstin) {
    c.gstin = String(c.gstin).toUpperCase().trim();
    if (input.gstin !== undefined && input.stateCode === undefined) c.stateCode = c.gstin.slice(0, 2);
    c.stateCode = c.stateCode || c.gstin.slice(0, 2);
  }
  if (c.fromNumber) c.fromNumber = normalizePhone(c.fromNumber);
  return c;
}

export async function createClient(input, actor = 'admin') {
  const id = input.id ? String(input.id) : slugify(input.name);
  if (await db.get('clients', id)) bad(`client "${id}" already exists`);
  const vertical = input.vertical || 'ca_tax';
  const c = shape(input, {
    id, tier: 'reception', vertical, engine: cfg.defaultEngine, status: 'trial', internal: false,
    profile: { ...defaultProfile(vertical, input.name), ...normalizeProfile(input.profile) },
    createdAt: new Date().toISOString(), at: new Date().toISOString(),
  });
  c.id = id;
  if (!c.agentKeys?.length) c.agentKeys = agentKeysFor(c).slice(0, TIER_AGENT_LIMIT[c.tier] ?? 99);
  validate(c);
  const apiKey = newApiKey();
  c.apiKeyHash = sha256(apiKey); c.apiKeyHint = apiKey.slice(-4);
  c.eventSecret = newId('whsec');
  await db.put('clients', id, c);
  await audit(actor, 'client.create', id, { tier: c.tier, vertical: c.vertical, engine: c.engine });
  return { client: publicClient(c), apiKey, eventSecret: c.eventSecret };
}

// Business facts arrive from forms, CSV imports and other people's software, so they are coerced into
// one shape here: short strings, a list of services, a list of complete question/answer pairs.
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const PROFILE_TEXT = { businessName: 120, persona: 40, language: 20, city: 80, address: 240, hours: 160, website: 160, escalationPhone: 20, policy: 1000 };
export function normalizeProfile(p = {}) {
  const out = {};
  for (const [k, v] of Object.entries(p || {})) {
    if (k in PROFILE_TEXT) out[k] = text(v, PROFILE_TEXT[k]);
    else if (k === 'services') {
      const list = Array.isArray(v) ? v : String(v ?? '').split(/[\n;,]+/);
      out.services = list.map((s) => text(s, 80)).filter(Boolean).slice(0, 30);
    } else if (k === 'faqs') {
      out.faqs = (Array.isArray(v) ? v : []).map((f) => ({ q: text(f?.q, 200), a: text(f?.a, 500) })).filter((f) => f.q && f.a).slice(0, 20);
    } else if (v == null || ['string', 'number', 'boolean'].includes(typeof v)) out[k] = typeof v === 'string' ? text(v, 500) : v;
  }
  return out;
}

export async function updateClient(id, patch, actor = 'admin') {
  const cur = await db.get('clients', id);
  if (!cur) return null;
  const next = shape(patch, cur);
  if (patch.profile) next.profile = { ...cur.profile, ...normalizeProfile(patch.profile) };
  next.id = id; next.updatedAt = new Date().toISOString();
  validate(next);
  await db.put('clients', id, next);
  await audit(actor, 'client.update', id, { fields: Object.keys(patch) });
  return publicClient(next);
}

export const getClient = (id) => db.get('clients', String(id || ''));
export const listClients = async () => (await db.list('clients', { sort: 'createdAt', dir: 'asc' }));

export async function authClientByKey(key) {
  if (!key || !String(key).startsWith('tcck_')) return null;
  const [c] = await db.list('clients', { where: { apiKeyHash: sha256(key) }, limit: 1 });
  return c && c.status !== 'churned' ? c : null;
}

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

// Create (or update, when the prompt changed) every agent of a client on its voice engine.
export async function provisionAgents(clientId, { only, force = false, actor = 'admin' } = {}) {
  const client = await db.get('clients', clientId);
  if (!client) throw new ValidationError(`unknown client ${clientId}`);
  const engine = getEngine(client.engine);
  const out = [];
  for (const key of agentKeysFor(client)) {
    if (only && key !== only) continue;
    const spec = buildAgentSpec(client, key);
    const version = sha256(spec.welcome + '\n' + spec.systemPrompt).slice(0, 12);
    const existing = await getAgent(clientId, key);
    try {
      let engineAgentId = existing?.engineAgentId, action = 'unchanged';
      const sameEngine = existing?.engine === client.engine;
      if (!existing || !sameEngine) { ({ agentId: engineAgentId } = await engine.createAgent(spec, { clientId })); action = 'created'; }
      else if (existing.version !== version || force) { await engine.updateAgent(engineAgentId, spec, { clientId }); action = 'updated'; }
      await db.put('agents', agentDocId(clientId, key), {
        clientId, key, engine: client.engine, engineAgentId: String(engineAgentId), name: spec.name, category: spec.category,
        version, dryRun: engine.isDry(), at: new Date().toISOString(),
      });
      out.push({ key, engineAgentId, action, category: spec.category });
    } catch (e) {
      out.push({ key, action: 'error', error: e.message });
    }
  }
  await audit(actor, 'client.provision', clientId, { results: out.map((r) => `${r.key}:${r.action}`) });
  return out;
}

// ---- first-boot seed: the reseller's own account, plus demo tenants outside production ----
export async function seed() {
  if (await db.count('clients')) return { seeded: false };
  await createClient({
    id: 'tcc', name: cfg.seller.name, tier: 'growth', vertical: 'ca_tax', status: 'active', internal: true, crm: { type: 'zoho' },
    phone: cfg.escalationWhatsapp || undefined,
    profile: { businessName: cfg.seller.name, persona: 'Sahayak', city: 'Jaipur', escalationPhone: cfg.escalationWhatsapp || '' },
  }, 'system');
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
    for (const d of demo) if (d.id !== 'tcc') await createClient({ ...d, demo: true }, 'system');
  }
  // In dry run nothing is created on a real engine, so set every seeded account up straight away.
  for (const c of await listClients()) if (getEngine(c.engine).isDry()) await provisionAgents(c.id, { actor: 'system' });
  return { seeded: true };
}

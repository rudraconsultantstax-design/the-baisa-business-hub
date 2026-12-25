// Central, lazily-evaluated configuration. Every getter reads process.env at call time so
// tests (and `docker compose` env overrides) never see stale values.
import { aside } from '../util/scope.js';
import 'dotenv/config';
import { stateName, gstinFault } from '../util/money.js';

// A setting that is left empty ("KEY=" in an .env file, a blank field in a hosting panel) or holds only spaces
// counts as NOT SET, everywhere: the built-in default applies. Nothing reads process.env for a setting except
// through these, so "PORT=" can never become port 0, nor "DB_SCHEMA=" a schema with no name.
const blank = (v) => v == null || String(v).trim() === '';
const bool = (v, d = false) => (blank(v) ? d : /^(1|true|yes|on)$/i.test(String(v).trim()));
const num = (v, d) => (blank(v) || Number.isNaN(Number(v)) ? d : Number(v));
const str = (v, d = '') => (blank(v) ? d : String(v));
// The same rule for the few settings that are read outside this file, by name.
export const envStr = (name, d = '') => str(process.env[name], d);
export const envNum = (name, d) => num(process.env[name], d);
export const envBool = (name, d = false) => bool(process.env[name], d);

export const cfg = {
  get port() { return num(process.env.PORT, 3000); },
  get host() { return str(process.env.HOST) || undefined; }, // empty = all interfaces
  get prod() { return str(process.env.NODE_ENV).trim() === 'production'; },
  get dryRun() { return bool(process.env.DRY_RUN); },
  get publicBaseUrl() { return str(process.env.PUBLIC_BASE_URL, 'http://localhost:3000').replace(/\/+$/, ''); },

  // ---- security ----
  get adminKey() { return str(process.env.INTERNAL_API_KEY); },
  get webhookSecret() { return str(process.env.BOLNA_WEBHOOK_TOKEN) || str(process.env.WEBHOOK_SECRET); },
  // How many reverse proxies sit in front (0 = none: the client address is taken from the socket, and a
  // forged X-Forwarded-For is ignored). The Compose files set 1. "true" is read as 1.
  get trustProxy() { const v = str(process.env.TRUST_PROXY).trim().toLowerCase(); return /^\d+$/.test(v) ? Number(v) : (/^(true|yes|on)$/.test(v) ? 1 : 0); },
  // Local experiments only: lets the admin API and webhooks work with no keys set. Never honoured in production.
  get allowInsecureDev() { return !this.prod && bool(process.env.ALLOW_INSECURE_DEV); },
  get rateLimitPerMin() { return num(process.env.RATE_LIMIT_PER_MIN, 120); },

  // ---- storage ----
  get databaseUrl() { return str(process.env.DATABASE_URL); },
  get dbSchema() { return str(process.env.DB_SCHEMA, 'voice'); },
  get dataDir() { return str(process.env.DATA_DIR); },
  get retentionDays() { return num(process.env.RETENTION_DAYS, 90); },

  // ---- engines ----
  get defaultEngine() { return str(process.env.DEFAULT_ENGINE, 'bolna'); },
  get bolnaKey() { return str(process.env.BOLNA_API_KEY); },
  get bolnaBase() { return str(process.env.BOLNA_BASE_URL, 'https://api.bolna.ai'); },
  get bolnaFrom() { return str(process.env.BOLNA_FROM_NUMBER); },
  get elevenKey() { return str(process.env.ELEVENLABS_API_KEY); },
  get elevenBase() { return str(process.env.ELEVENLABS_BASE_URL, 'https://api.elevenlabs.io'); },
  get elevenPhoneNumberId() { return str(process.env.ELEVENLABS_PHONE_NUMBER_ID); },
  get elevenTelephony() { return str(process.env.ELEVENLABS_TELEPHONY, 'twilio'); }, // twilio | sip
  get elevenWebhookSecret() { return str(process.env.ELEVENLABS_WEBHOOK_SECRET); },
  get elevenVoiceId() { return str(process.env.ELEVENLABS_VOICE_ID); },
  get llmProvider() { return str(process.env.BOLNA_LLM_PROVIDER, 'openai'); },
  get llmModel() { return str(process.env.BOLNA_LLM_MODEL, 'gpt-5.4-mini').trim(); }, // gpt-4.1-mini stops working at Bolna on 31 December 2026
  get bolnaTranscriber() { return str(process.env.BOLNA_TRANSCRIBER_MODEL, 'syl').trim(); },
  get bolnaVoiceModel() { return str(process.env.BOLNA_VOICE_MODEL, 'sonic-3.6').trim(); },
  get telephony() { return str(process.env.BOLNA_TELEPHONY_PROVIDER, 'plivo'); },

  // ---- compliance ----
  get windowStart() { return num(process.env.CALL_WINDOW_START, 9); },
  get salesWindowStart() { return num(process.env.SALES_WINDOW_START, 10); },
  get windowEnd() { return num(process.env.CALL_WINDOW_END, 21); },
  // How long a do-not-call request lasts, in days. 0 (the default) means it never ends by itself; only a positive
  // number brings an expiry back. Anything else (a negative number, a word) is read as 0, the safe side.
  get suppressionDays() { const n = num(process.env.OPTOUT_SUPPRESSION_DAYS, 0); return Number.isFinite(n) && n > 0 ? n : 0; },
  get requireDltForPromo() { return bool(process.env.REQUIRE_DLT_FOR_PROMO, this.prod); },
  get dndScrubUrl() { return str(process.env.DND_SCRUB_URL); },
  get dndScrubKey() { return str(process.env.DND_SCRUB_KEY); },

  // ---- economics / seller identity (GST invoice) ----
  get cogsPerMin() { return num(process.env.COGS_PER_MIN, 5.5); },
  get seller() {
    // The first two digits of a GSTIN are its state, so the seller's state comes from SELLER_GSTIN when that is
    // set: an invoice whose state disagrees with its own GSTIN charges the wrong tax. SELLER_STATE_CODE is only
    // used while there is no GSTIN (`billingConfigProblems` reports a disagreement).
    const gstin = str(process.env.SELLER_GSTIN).trim().toUpperCase();
    const fromGstin = /^\d{2}[A-Z0-9]{13}$/.test(gstin) ? gstin.slice(0, 2) : '';
    const declared = str(process.env.SELLER_STATE_CODE).trim();
    const stateCode = fromGstin || declared || '08'; // 08 = Rajasthan
    return {
      name: str(process.env.SELLER_NAME, 'The Consulting Crew'),
      gstin,
      stateCode,
      state: (fromGstin && stateName(fromGstin)) || str(process.env.SELLER_STATE).trim() || stateName(stateCode) || 'Rajasthan',
      address: str(process.env.SELLER_ADDRESS, 'Jaipur, Rajasthan, India'),
      email: str(process.env.SELLER_EMAIL),
      phone: str(process.env.SELLER_PHONE),
      pan: str(process.env.SELLER_PAN),
      bank: str(process.env.SELLER_BANK_DETAILS),
      upi: str(process.env.SELLER_UPI),
      invoicePrefix: str(process.env.INVOICE_PREFIX).trim() || 'TCC',
    };
  },

  // ---- integrations ----
  get razorpayKeyId() { return str(process.env.RAZORPAY_KEY_ID); },
  get razorpayKeySecret() { return str(process.env.RAZORPAY_KEY_SECRET); },
  get razorpayWebhookSecret() { return str(process.env.RAZORPAY_WEBHOOK_SECRET); },
  get slackWebhook() { return str(process.env.SLACK_WEBHOOK_URL); },
  get escalationWhatsapp() { return str(process.env.ESCALATION_WHATSAPP); },
  get interaktKey() { return str(process.env.INTERAKT_API_KEY); },
  get interaktBase() { return str(process.env.INTERAKT_BASE_URL, 'https://api.interakt.ai'); },
  get zohoRefresh() { return str(process.env.ZOHO_REFRESH_TOKEN); },

  // Alerts can also go to any web address of yours (an n8n or Make webhook, a chat bot): see integrations/notify.js.
  get alertUrl() { return str(process.env.TEAM_ALERT_URL).trim(); },
  get alertKey() { return str(process.env.TEAM_ALERT_KEY).trim(); },
  // WhatsApp messages to the clients themselves (monthly report, new appointment): integrations/client-message.js.
  get clientMessageUrl() { return str(process.env.CLIENT_MESSAGE_URL).trim(); },
  get clientMessageKey() { return str(process.env.CLIENT_MESSAGE_KEY).trim(); },
  get telegramToken() { return str(process.env.TELEGRAM_BOT_TOKEN).trim(); },
  get telegramChat() { return str(process.env.TELEGRAM_CHAT_ID).trim(); },

  // ---- practice calls (services/ai.js) and backups (services/backup.js) ----
  get aiKey() { return str(process.env.AI_KEY).trim(); },
  get aiUrl() { return str(process.env.AI_URL).trim(); },
  get aiModel() { return str(process.env.AI_MODEL).trim(); },
  get backupKey() { return str(process.env.BACKUP_KEY).trim(); },

  // ---- scheduler ----
  get schedulerEnabled() { return bool(process.env.SCHEDULER_ENABLED, true); },
  get autoInvoice() { return bool(process.env.AUTO_INVOICE, true); },
  get seedDemo() { return bool(process.env.SEED_DEMO, !this.prod); },
};

export const isDryRun = (liveKey) => cfg.dryRun || !liveKey || !!aside();

// GST rule 46: an invoice number has at most 16 characters, and only letters, digits, "-" and "/".
// Ours is PREFIX/YY-YY/0001 (the prefix plus 11), so the prefix can have 5 characters at most.
// Returns a plain sentence when the configured prefix would break that, otherwise null. Billing refuses
// to issue while this is set, so a number that cannot be filed is never handed out.
export function invoiceNumberProblem(prefix = cfg.seller.invoicePrefix) {
  if (!/^[A-Za-z0-9/-]+$/.test(prefix)) return `Invoices cannot be issued yet: the invoice prefix "${prefix}" has characters that are not allowed in a GST invoice number. Use only letters, digits, "-" and "/" in INVOICE_PREFIX, then restart.`;
  if (prefix.length > 5) return `Invoices cannot be issued yet: a GST invoice number can have 16 characters at most, and with the prefix "${prefix}" a number such as ${prefix}/26-27/0001 has ${prefix.length + 11}. Shorten INVOICE_PREFIX to 5 characters or fewer, then restart.`;
  return null;
}

// The seller's own GSTIN must be on every tax invoice, and GST can only be charged by a registered seller. While
// it is not set, or is not a real GSTIN (form, state code, check character), nothing is issued by any route:
// drafts, statistics and the register keep working. Returns a plain sentence, or null when it is fine.
const GSTIN_FAULTS = {
  form: 'a GSTIN has 15 characters, for example 08ABCDE1234F1Z0',
  state: 'its first two digits are not a GST state code',
  check: 'it does not pass its built-in check, so a character is probably mistyped or two are swapped',
};
export function sellerGstinProblem(gstin = cfg.seller.gstin) {
  if (!gstin) return "No invoice can be issued yet, because the seller's GSTIN is not set. A tax invoice must carry it. Set SELLER_GSTIN to your 15-character GSTIN and restart; until then drafts and statistics keep working, and nothing is sent to a client.";
  const fault = gstinFault(gstin);
  return fault ? `No invoice can be issued yet, because the seller's GSTIN (SELLER_GSTIN, "${gstin}") is not a valid GSTIN: ${GSTIN_FAULTS[fault]}. Copy it from your GST registration certificate into SELLER_GSTIN and restart; until then drafts and statistics keep working, and nothing is sent to a client.` : null;
}
// Everything that stops an invoice from being issued, most basic first; null when issuing can go ahead.
export const issuingProblem = () => invoiceNumberProblem() || sellerGstinProblem();

// A do-not-call request is kept for good unless this setting brings an expiry back. Said at start-up and by
// `doctor`, because an .env copied from an older example still carries OPTOUT_SUPPRESSION_DAYS=90.
export function suppressionWarning(days = cfg.suppressionDays) {
  return days > 0 ? `Do-not-call requests end after ${days} days because OPTOUT_SUPPRESSION_DAYS is set to ${days}: after that, a person who asked not to be called can be called again. To keep every request for good, remove OPTOUT_SUPPRESSION_DAYS (or leave it empty) and restart.` : null;
}

// The first versions of .env.example set this model by name, so a copied .env still asks for it.
export function oldModelWarning(model = cfg.llmModel) {
  return model === 'gpt-4.1-mini' ? 'BOLNA_LLM_MODEL is set to gpt-4.1-mini, which Bolna switches off on 31 December 2026: assistants that use it stop answering then. Remove that line, restart, and choose "Update assistants" for every client.' : null;
}

// Settings that would stop an invoice or put a wrong figure on one. Shown by `npm run tcc -- doctor` and at
// start-up, always as a warning: none of them stops the service from starting.
export function billingConfigProblems() {
  const out = [];
  const prefix = invoiceNumberProblem();
  if (prefix) out.push(prefix);
  const gstin = str(process.env.SELLER_GSTIN).trim().toUpperCase();
  const declared = str(process.env.SELLER_STATE_CODE).trim();
  const noGstin = sellerGstinProblem(gstin);
  if (noGstin) out.push(noGstin);
  if (/^\d{2}[A-Z0-9]{13}$/.test(gstin) && declared && declared !== gstin.slice(0, 2)) out.push(`SELLER_STATE_CODE is ${declared}, but SELLER_GSTIN starts with ${gstin.slice(0, 2)} (${stateName(gstin.slice(0, 2)) || 'unknown state'}). Invoices follow the GSTIN, so they use state ${gstin.slice(0, 2)}. Correct or remove SELLER_STATE_CODE.`);
  if (declared && !/^\d{2}$/.test(declared)) out.push(`SELLER_STATE_CODE ("${declared}") must be a two-digit GST state code such as 08.`);
  return out;
}

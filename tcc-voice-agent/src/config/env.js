// Central, lazily-evaluated configuration. Every getter reads process.env at call time so
// tests (and `docker compose` env overrides) never see stale values.
import 'dotenv/config';

const bool = (v, d = false) => (v == null || v === '' ? d : /^(1|true|yes|on)$/i.test(String(v)));
const num = (v, d) => (v == null || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const str = (v, d = '') => (v == null ? d : String(v));

export const cfg = {
  get port() { return num(process.env.PORT, 3000); },
  get host() { return str(process.env.HOST) || undefined; }, // empty = all interfaces
  get prod() { return process.env.NODE_ENV === 'production'; },
  get dryRun() { return bool(process.env.DRY_RUN); },
  get publicBaseUrl() { return str(process.env.PUBLIC_BASE_URL, 'http://localhost:3000').replace(/\/+$/, ''); },

  // ---- security ----
  get adminKey() { return str(process.env.INTERNAL_API_KEY); },
  get webhookSecret() { return str(process.env.BOLNA_WEBHOOK_TOKEN || process.env.WEBHOOK_SECRET); },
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
  get llmModel() { return str(process.env.BOLNA_LLM_MODEL, 'gpt-4.1-mini'); },
  get telephony() { return str(process.env.BOLNA_TELEPHONY_PROVIDER, 'plivo'); },

  // ---- compliance ----
  get windowStart() { return num(process.env.CALL_WINDOW_START, 9); },
  get windowEnd() { return num(process.env.CALL_WINDOW_END, 21); },
  get suppressionDays() { return num(process.env.OPTOUT_SUPPRESSION_DAYS, 90); },
  get requireDltForPromo() { return bool(process.env.REQUIRE_DLT_FOR_PROMO, this.prod); },
  get dndScrubUrl() { return str(process.env.DND_SCRUB_URL); },
  get dndScrubKey() { return str(process.env.DND_SCRUB_KEY); },

  // ---- economics / seller identity (GST invoice) ----
  get cogsPerMin() { return num(process.env.COGS_PER_MIN, 5.5); },
  get seller() {
    return {
      name: str(process.env.SELLER_NAME, 'The Consulting Crew'),
      gstin: str(process.env.SELLER_GSTIN),
      stateCode: str(process.env.SELLER_STATE_CODE, '08'), // 08 = Rajasthan
      state: str(process.env.SELLER_STATE, 'Rajasthan'),
      address: str(process.env.SELLER_ADDRESS, 'Jaipur, Rajasthan, India'),
      email: str(process.env.SELLER_EMAIL),
      phone: str(process.env.SELLER_PHONE),
      pan: str(process.env.SELLER_PAN),
      bank: str(process.env.SELLER_BANK_DETAILS),
      upi: str(process.env.SELLER_UPI),
      invoicePrefix: str(process.env.INVOICE_PREFIX, 'TCC'),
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

  // ---- scheduler ----
  get schedulerEnabled() { return bool(process.env.SCHEDULER_ENABLED, true); },
  get autoInvoice() { return bool(process.env.AUTO_INVOICE, true); },
  get seedDemo() { return bool(process.env.SEED_DEMO, !this.prod); },
};

export const isDryRun = (liveKey) => cfg.dryRun || !liveKey;

# Changelog

## v2.0.0 — A product you can resell

Version 1 was a single-firm middleware in front of Bolna. Version 2 is a multi-client platform with a website, a reseller console, a client portal and an API. Existing v1 integrations keep working.

### New

- **Clients as tenants.** Each client has its own account, API key, assistants, business facts, do-not-call list, call log and invoices. A key can read only its own client.
- **Six trades, thirteen assistants.** CA and tax, clinics, real estate, NBFC, e-commerce, education. Each trade brings its own assistants, wording and rules (`src/verticals/`). Plans limit how many assistants a client can switch on.
- **Two voice engines behind one interface.** Bolna and ElevenLabs Agents, chosen per client. Rules, call log and billing are the same for both.
- **Website** at `/`, **reseller console** at `/admin`, **client portal** at `/portal`. Plain HTML, CSS and JavaScript modules, no build step, strict content security policy.
- **Callback queue.** Every caller who asks for a person, sounds unhappy, is ready to buy, or leaves a message on an incoming call is listed until someone marks them called back.
- **Place a call by hand** from the console or the portal, through the same rules as every other call.
- **Campaigns.** Upload a list, set a pace and a start time. Invalid and duplicate numbers are set aside; each number is checked against the rules when it is dialled; no answer is retried; "call me tomorrow" is honoured.
- **GST billing.** Plan fee, extra minutes, setup fee; CGST+SGST or IGST from the client's GSTIN; sequential invoice numbers per financial year; issued invoices cannot be changed; a signed link to a printable invoice; optional Razorpay pay link that marks the invoice paid.
- **Call analysis.** Result, lead score, sentiment, rating, request for a person and opt-out are worked out from what the customer said, for both engines.
- **Privacy.** Export or erase everything held about a number; transcripts and recording links erased after 90 days; an activity log of every change.
- **Storage.** Postgres (including Supabase) or files, behind one interface. The Postgres schema is created on first start.
- **Scheduler** built in: campaigns, retries, data erasure, month-end invoices.
- **Command line**: `doctor`, `client:add`, `provision`, `webhooks`, `invoices`, `demo-data`.
- **Deployment**: Dockerfile (non-root, read-only filesystem), Compose stack with Postgres and automatic HTTPS, and a no-build file for a Hostinger VPS with Traefik.
- **Documents**: deploy, go-live checklist, compliance, client onboarding, API reference, reseller playbook, service agreement template with a data-processing annex.

### Changed

- **Webhook links are per assistant.** Each link carries a token derived from the client and assistant, so one client's link cannot be used to post calls for another. The single shared token from v1 is accepted only for your own account.
- **Sales calls need the client's own DLT details** in production, in addition to consent.
- **Reminder calls about money confirm who is speaking first** and do not mention a debt until they have.
- **A refused call explains itself in plain words** (`reason`) as well as a code.
- **Urgency needs an explicit signal.** "Abhi busy hoon" is no longer scored as a hot lead.
- n8n workflows read the service address from `TCC_VOICE_URL`.
- Node 20 or newer. Tests moved to `node:test`: 56 tests on files, 59 on Postgres, plus a 13-step end-to-end run.

### Fixed

- An opt-out on an outgoing call now blocks the number that was dialled, not whatever number the engine reported.
- Changing a client's GSTIN now changes the place of supply on the next invoice.
- Data erasure no longer stalls behind records that were already erased.
- Business facts saved in an unexpected shape (services as one line of text, incomplete questions) no longer break an assistant.

### Removed

- The single-file billing dashboard (`dashboard/`), replaced by `/admin`.
- `src/scripts/` (now commands of `src/cli.js`) and the shell smoke test (now `test/smoke.mjs`, with assertions).

### Upgrading from v1

1. Set `DATABASE_URL` (or keep file storage) and start the service. Your own account is created as `tcc`; an existing `src/config/agent-ids.json` is imported.
2. Run `node src/cli.js provision tcc` so your assistants get their new webhook links.
3. In n8n, set `TCC_VOICE_URL`. The v1 endpoints and header are unchanged.

## v1.1.0 — Production hardening (audit fixes)

A full senior-level review found and fixed the following before go-live.

### Fixed — blockers / compliance
- **Webhook double-billing (P0):** the Bolna webhook now dedupes by `executionId` (`billing.recordUsage`). Bolna retries no longer inflate client invoices. Added `unique(execution_id)` on `usage_events` in the SQL schema.
- **Wrong customer-phone field (P1, the "wrong file"):** `test/mock-webhook.json` and `server.js` used `user_number`/`agent_number`, which Bolna does **not** send. Bolna carries the number in `telephony_data.from_number` (inbound) / `to_number` (outbound). This bug meant the customer number resolved to empty in production, so **spoken opt-outs were never suppressed** (TRAI/DPDP risk) and lead/WhatsApp/escalation silently no-op'd. Fixed the mapping and the fixture.
- **Unauthenticated webhook (P1):** `/webhooks/bolna` now verifies a shared secret `?token=` (`BOLNA_WEBHOOK_TOKEN`), which `create-agents` bakes into every agent's webhook URL.
- **Call logs never persisted (P1):** every completed call is now written to a `call_logs` store (transcript, recording URL, extracted data) — the DPDP audit trail the docs promised.
- **n8n workflows would 401 (P1):** both HTTP nodes now send the `x-api-key` header (`{{$env.TCC_API_KEY}}`).
- **n8n consent bypass (P1):** workflow-2 no longer hardcodes `consent_ref` — it maps real per-lead consent and only proceeds when both phone **and** consent are present.
- **Secrets baked into image (P1):** added `.dockerignore` (excludes `.env`, `data/*.json`, `node_modules`, `.git`).

### Fixed — correctness / robustness
- Zoho endpoint bumped **v3 → v8** (`/crm/v8/Leads/upsert`).
- Billing month is now computed in **IST** (aligns with GST periods).
- `x-api-key` guard **fails closed** in `NODE_ENV=production` if unset (was fail-open); loud boot warnings for missing secrets.
- Robust name extraction from Bolna's nested `extracted_data` (`pickName`).
- Outbound `to_number` validated (E.164); malformed JSON bodies handled; Bolna calls get a 20s timeout.
- Graceful shutdown on SIGTERM/SIGINT; `Dockerfile` uses `npm ci`.
- Aligned billing-dashboard sample clients with `clients.sample.json`.

### Added — tests
- `npm test` — `node:test` unit suite (idempotency, invoice math, compliance gates, opt-out detection).
- Smoke test now isolates its data dir and asserts token auth + idempotency + `telephony_data` mapping.

## v1.0.0
Initial build: middleware, 7 agents, n8n workflows, billing dashboard, docs.

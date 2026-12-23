# API reference

Base address: your service host, for example `https://voice.yourfirm.in`. JSON in, JSON out. Every answer has `ok: true` or `ok: false` with an `error`.

## Signing in

Send the key in a header:

```
x-api-key: tcck_…          a client's key: sees and changes only that client
x-api-key: <admin key>     your key: everything under /api/admin
```

Your admin key also works on `/api/v1` when you add `x-client-id: <clientId>`, to act as that client.

A key is shown once when it is created. Replacing it (`POST /api/admin/clients/:id/rotate-key`) stops the old one immediately. Requests are limited to 120 a minute per key by default (`429` when exceeded).

## Client API: `/api/v1`

### Account

| | |
|---|---|
| `GET /me` | The client, its calling hours, and its assistants with the blanks each one needs |
| `PATCH /me/profile` | Update the business facts: `businessName`, `persona`, `language`, `city`, `address`, `hours`, `website`, `escalationPhone`, `services` (list), `faqs` (list of `{q, a}`), `policy` |
| `GET /stats?month=2026-07` | Figures for the portal overview |
| `GET /agents` | Assistants and whether each is set up on the voice engine |
| `GET /agents/:key/preview` | The exact script of one assistant |

### Calls

**Place a call**

```bash
curl -X POST https://<host>/api/v1/calls \
  -H "x-api-key: tcck_…" -H "content-type: application/json" \
  -d '{"agent":"appointment","to_number":"9829012345","variables":{"customer_name":"Meena","appointment_time":"kal 11 baje"}}'
```

Placed:

```json
{ "ok": true, "callId": "…", "engine": "bolna", "dryRun": false }
```

Refused by a rule. Note the HTTP status is `200`, so automation tools do not treat a rule as a crash; check `ok`:

```json
{ "ok": false, "blocked": true, "code": "OUTSIDE_WINDOW", "reason": "Outside calling hours (9:00 to 21:00, India time).", "retryable": true }
```

| Code | Meaning | Retry later? |
|---|---|---|
| `INVALID_NUMBER` | Not a phone number | No |
| `OUTSIDE_WINDOW` | Outside calling hours | Yes |
| `SUPPRESSED` | The person asked not to be called | No |
| `NO_CONSENT` | Sales call without recorded consent | After consent is recorded |
| `DLT_REQUIRED` | Sales call, client's DLT details missing | After they are added |
| `DND_BLOCKED` / `DND_UNAVAILABLE` | On the DND register / the check is down | No / Yes |
| `FREQUENCY_CAP` | Already called three times today | Tomorrow |
| `MINUTE_CAP` | Trial or monthly limit reached | No |
| `CLIENT_INACTIVE` | Account paused or closed | No |

For a sales call add `"consent_ref": "<your record id>"`, or record consent first (below).

| | |
|---|---|
| `GET /calls?limit=100&offset=0&status=&outcome=&direction=&agentKey=&campaignId=` | Newest first, without transcripts |
| `GET /calls/:engine/:callId` | One call with transcript, summary, captured details, recording link |
| `GET /followups` | People waiting for a callback |
| `POST /calls/:engine/:callId/followup` | Mark one as called back. Optional `{"note": "…"}` |
| `GET /leads` | Leads captured on calls |
| `GET /usage?month=2026-07` | Calls, seconds and minutes, by assistant and direction |

A call's `outcome` is one of: `completed`, `confirmed`, `callback`, `hot_lead`, `needs_human`, `not_interested`, `already_paid`, `wrong_number`, `opt_out`, `no_response`.

### Campaigns

```bash
curl -X POST https://<host>/api/v1/campaigns -H "x-api-key: tcck_…" -H "content-type: application/json" -d '{
  "name": "Appointment reminders, Friday",
  "agent": "appointment",
  "csv": "phone,customer_name,appointment_time\n9829012345,Meena,kal 11 baje\n9829054321,Arjun,kal 4 baje",
  "start_at": "2026-07-10T04:30:00Z",
  "rate_per_min": 10, "max_attempts": 2, "retry_minutes": 120,
  "start": true
}'
```

Send `contacts` (a list of `{to, vars}`) instead of `csv` if you prefer. `variables` gives defaults for every row. `consent_ref` covers every row of a sales campaign.

| | |
|---|---|
| `GET /campaigns` | All campaigns with progress |
| `GET /campaigns/:id` | One campaign with each contact's status |
| `POST /campaigns/:id/start` · `/pause` · `/cancel` | Control it |

### Do not call, consent, privacy

| | |
|---|---|
| `POST /optout` `{number, reason}` | Block a number for this client |
| `GET /suppression` | The do-not-call list |
| `POST /consent` `{number, ref, purpose, source, text}` | Record consent for sales calls |
| `POST /privacy/export` `{number}` | Everything held about one number |
| `POST /privacy/erase` `{number}` | Erase it. The do-not-call entry is kept. |

### Invoices

`GET /invoices` returns the running month (`current`) and issued invoices, each with a `url` that opens the printable invoice. The link is signed and works for 90 days; ask for the list again to get a fresh one.

## Events sent to the client

Set the client's `webhookUrl` (https only). The service posts two kinds of event:

- `call.completed`, after every call that connected
- `call.opt_out`, when a person asks not to be called again (`data` is `{callId, number}`)

```json
{
  "id": "evt_…", "type": "call.completed", "clientId": "demo-dental", "at": "2026-07-10T05:12:44.120Z",
  "data": {
    "callId": "…", "agent": "appointment", "direction": "outbound", "number": "+919829012345", "seconds": 48,
    "outcome": "confirmed", "score": 60, "sentiment": "positive", "needsHuman": false, "rating": null,
    "summary": "…", "extracted": { "name": "Meena" }, "recordingUrl": "https://…"
  }
}
```

Verify it before trusting it. The header `X-TCC-Signature` is `sha256=` followed by the HMAC-SHA256 of the raw body with the client's event signing secret:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
const expected = 'sha256=' + createHmac('sha256', EVENT_SECRET).update(rawBody).digest('hex');
const ok = expected.length === signature.length && timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
```

## Admin API: `/api/admin`

| | |
|---|---|
| `GET /overview?month=` | Revenue, profit, calls, callbacks waiting, per-client usage |
| `GET /catalog` | Trades, assistants, plans, engine status |
| `GET /clients` · `POST /clients` · `GET /clients/:id` · `PATCH /clients/:id` | Manage clients. Creating one returns its `apiKey` and `eventSecret` once and sets up its assistants. |
| `POST /clients/:id/provision` | Create or update the client's assistants on its engine |
| `POST /clients/:id/rotate-key` | New API key |
| `PUT /clients/:id/secrets` | Store the client's own WhatsApp key. Never returned. |
| `GET /calls` · `GET /campaigns` | Across all clients |
| `GET /invoices?month=` | Draft and issued invoices with margin |
| `POST /invoices/finalize` `{month, client_id?, force?}` | Issue numbered invoices. A month still running needs `force: true`. |
| `POST /invoices/:clientId/:month/paid` `{ref, method}` | Mark paid by hand |
| `GET /site-leads` | Enquiries from the website form |
| `GET /audit` | Activity log |
| `POST /scheduler/run` | Run campaigns, retries and housekeeping now |
| `GET /metrics` | Prometheus counters (at the root, not under `/api/admin`) |

Create a client:

```bash
curl -X POST https://<host>/api/admin/clients -H "x-api-key: <admin key>" -H "content-type: application/json" -d '{
  "name": "Demo Dental Care", "vertical": "clinic", "tier": "growth", "status": "trial",
  "gstin": "08ABCDE1234F1Z5", "contact": "Dr Sharma", "phone": "9829012345",
  "profile": { "hours": "Mon to Sat, 10 am to 8 pm", "city": "Jaipur", "services": ["Root canal", "Braces", "Cleaning"] }
}'
```

`vertical`: `ca_tax`, `clinic`, `real_estate`, `nbfc`, `ecommerce`, `education`. `tier`: `reception`, `growth`, `scale`. `status`: `trial`, `active`, `paused`, `churned`. `engine`: `bolna` or `elevenlabs`.

## Webhooks the service receives

| Address | From | Protected by |
|---|---|---|
| `POST /webhooks/bolna?client_id=&agent=&token=` | Bolna, after each call | A token unique to that client and assistant |
| `POST /webhooks/elevenlabs` | ElevenLabs post-call webhook | `ElevenLabs-Signature` (HMAC, 30-minute window) |
| `POST /webhooks/razorpay` | Razorpay, `payment_link.paid` | `X-Razorpay-Signature` |

A webhook delivered twice is counted once.

## Public

| | |
|---|---|
| `GET /health` · `GET /ready` | Liveness and storage check |
| `GET /api/public/catalog` | Plans, trades and sample lines for the website |
| `POST /api/public/lead` `{name, phone, business, vertical, plan, message, consent: true}` | Website enquiry. Five a minute per address. |
| `GET /invoice/:clientId/:month?t=<token>` | A printable invoice, by signed link (expires after 90 days) |

## Older endpoints

`POST /calls/outbound`, `POST /optout`, `GET /billing` and `GET /billing/:clientId` from version 1 still work with the same header and bodies. With the admin key, add `client_id` to the body; without it the call is for your own account (`tcc`).

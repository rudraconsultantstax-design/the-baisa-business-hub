# API reference

Base address: your service host, for example `https://voice.yourfirm.in`. JSON in, JSON out, UTF-8, up to 2 MB a request.

Every answer has `ok`. When `ok` is false there is an `error` sentence, or, for a call stopped by a calling rule, a `code` and a `reason`.

## Signing in

Send the key in a header (`Authorization: Bearer <key>` works too):

```
x-api-key: tcck_…          a client's key: sees and changes only that client
x-api-key: <admin key>     your key: everything under /api/admin
```

Your admin key also works on `/api/v1` when you add the header `x-client-id: <clientId>` (or `client_id` in the body or the query), to act as that client. Without it the admin key acts as your own account, `tcc`; an unknown id is answered `404`. A client key that names another client is refused (`403`).

A key is shown once when it is created. Replacing it (`POST /api/admin/clients/:id/rotate-key`) stops the old one immediately. The key of a closed (churned) account stops working. A wrong or missing key gets `401`.

**Rate limit.** Requests are counted per API key: 120 a minute by default (`RATE_LIMIT_PER_MIN`), counted separately for `/api/v1`, `/api/admin`, `/metrics` and the older endpoints. Beyond that the answer is `429` with a `Retry-After` header. Every answer carries `X-RateLimit-Limit` and `X-RateLimit-Remaining`. Requests turned away for a wrong or missing key are counted against the address they come from; an address that sends 120 of those in a minute gets `429` for its further wrong or missing keys for the rest of that minute. A request with a valid key is counted against that key only, so refused requests from the same office or proxy never lock it out. The work wrong keys can cause is bounded too: a wrong key that is sent again is looked up once a minute, and one address gets at most its allowance plus 120 key look-ups a minute; after those, a key the service has not seen is checked against a list of all client keys that is read at most once every five seconds: a valid key gets in (one created within those seconds can be answered `429` once), any other is answered `429` without a look-up. A client key that worked in the last ten minutes is recognised without one, so it keeps working from such an address; a valid key that has not been used for ten minutes and first arrives from such an address may get `429` until the minute ends. A replaced key, or the key of an account that was closed, is refused at once. These numbers are fixed, not settings. `RATE_LIMIT_PER_MIN` must be 1 or more; anything else means 120.

**When storage needs attention.** If the server cannot save (the disk is full or read-only, the data folder was lost, the file that holds the last invoice number needs putting right), the answer is `503` with a plain sentence. A client key gets "The server cannot do this right now because its storage needs attention. Please try again in a few minutes."; the reseller's key gets the sentence that says what to put right.

**Paging.** `limit` and `offset` must be whole numbers (`limit` 1 or more; a `limit` above the maximum is cut to it). Anything else is refused with `400`.

**Phone numbers.** Ten digits, with or without a leading `0` or `91`, are read as an Indian number. A number in any other country must be written in full with `+` and the country code. Anything else is refused.

## Client API: `/api/v1`

### Account

| | |
|---|---|
| `GET /me` | The client, its calling hours (`window`), and its assistants. Each assistant lists `vars` (every blank in its script) and `required` (the blanks a call must fill) |
| `PATCH /me/profile` | Update the business facts: `businessName`, `persona`, `language`, `city`, `address`, `hours`, `website`, `escalationPhone`, `services` (list), `faqs` (list of `{q, a}`), `policy`. The change is saved at once and sent to the voice engine straight away. The answer has `assistants`: `updated` (calls use the new details from now on), `updating` (the engine did not answer within about eight seconds; the update carries on), `failed` (calls still use the earlier details; the reseller's team has been alerted and the answer also has `assistantsNeedUpdate: true`), `held` (the service is in dry run, so an assistant that exists on the voice engine was not sent the change; the answer has `assistantsNeedUpdate: true`, and the change goes out with the next save once dry run is off) or `unchanged` (nothing was different). `note` says the same in a sentence. There is no need to save again after `failed` |
| `GET /stats?month=2026-07` | Figures for the portal overview. `invoice` is the issued invoice once the month has one, otherwise the draft so far |
| `GET /agents` | Assistants, their blanks, and whether each is set up on the voice engine (`provisioned`, `simulated`) |
| `GET /agents/:key/preview` | The exact script of one assistant |

### Calls

**Place a call**

```bash
curl -X POST https://<host>/api/v1/calls \
  -H "x-api-key: tcck_…" -H "content-type: application/json" \
  -d '{"agent":"appointment","to_number":"9829012345","variables":{"customer_name":"Meena","expert":"Dr Gupta","date":"12 August","time":"11"}}'
```

`variables` fills the blanks in the assistant's script. The names differ per assistant:

| Assistant (`agent`) | Blanks that must be filled | Used when sent |
|---|---|---|
| `appointment` | `expert`, `date`, `time` | `customer_name` |
| `payment_reminder` | `customer_name`, `invoice_no`, `amount`, `due_date` | |
| `gst_reminder` | `return_type`, `due_date` | `customer_name` |
| `recall_reminder` | `reason` | `customer_name` |
| `site_visit` | `project`, `date`, `time` | `customer_name` |
| `emi_reminder` | `customer_name`, `amount`, `due_date` | |
| `cod_confirm` | `order_id`, `amount`, `city` | `customer_name` |
| `ndr_resolution` | `order_id`, `attempt_reason` | `customer_name` |
| `feedback` | none | `customer_name` |
| `lead_qualify` (sales) | `interest` | `customer_name` |
| `reactivation` (sales) | `service` | `customer_name` |
| `cart_recovery` (sales) | `product` | `customer_name` |

`GET /me` returns the same lists for the assistants on the client's plan. The values are spoken as they are sent: the appointment script says "… {date} ko {time} baje …", so send `"time": "11"`, not `"11 baje"`.

Placed:

```json
{ "ok": true, "callId": "…", "execution_id": "…", "status": "queued", "agent": "appointment", "client_id": "demo-dental-care", "engine": "bolna", "dryRun": false }
```

Refused by a calling rule. Note the HTTP status is `200`, so automation tools do not treat a rule as a crash; check `ok`:

```json
{ "ok": false, "blocked": true, "code": "OUTSIDE_WINDOW", "reason": "Outside calling hours (9:00 to 21:00, India time).", "retryable": true, "scope": "time" }
```

`scope` says who has to act before the refusal goes away: `account` (you or the reseller must change something; nothing for this client goes through until then), `time` (nobody; it is outside calling hours), `contact` (it is about this one number only).

| Code | Meaning | `scope` | Retry later? |
|---|---|---|---|
| `INVALID_NUMBER` | Not a phone number | contact | No |
| `OUTSIDE_WINDOW` | Outside calling hours | time | Yes |
| `SUPPRESSED` | The number is on the do-not-call list | contact | No |
| `NO_CONSENT` | Sales call without recorded consent | contact | After consent is recorded |
| `DLT_REQUIRED` | Sales call, and the client's DLT entity ID or 140-series header is missing | account | After both are added |
| `DND_BLOCKED` | Sales call to a number the DND scrub service reports as registered, with no consent already on record | contact | After consent is recorded |
| `DND_UNAVAILABLE` | The DND scrub service did not give a usable answer, so the sales call was held | contact | Yes |
| `FREQUENCY_CAP` | Already called three times today | contact | Tomorrow |
| `MINUTE_CAP` | Trial or monthly minute limit reached | account | No. When the limit is only being held by calls still in progress, `retryable` is true and `scope` is `time`: try again in a few minutes |
| `CLIENT_INACTIVE` | Account paused or closed | account | No |

`DND_BLOCKED` and `DND_UNAVAILABLE` can only occur when a scrub service is connected (`DND_SCRUB_URL`).

Refused for another reason. These carry an HTTP error status and an `error` sentence:

| Status | `code` | Meaning |
|---|---|---|
| `400` | none | Unknown assistant, or one that is not on this client's plan. `valid` lists the ones that are |
| `400` | `MISSING_VARIABLES` | A blank the script speaks was not filled. `missing` lists the names. Nothing was dialled |
| `409` | `AGENT_NOT_LIVE` | Calls are live but this assistant has not been created on the voice engine yet. The reseller sets it up |
| `502` | none | The voice engine refused the call or could not be reached. Nothing was dialled. `retryable` is true |
| `502` | `DIAL_UNCONFIRMED` | The engine did not confirm whether the call started. The phone may have rung. The attempt is logged with status `unknown` and counts as one of today's calls to the number. `retryable` is false: check the call list (`callId`) before trying again |
| `502` | `CALL_FAILED` | The call was placed and failed at once. `failureReason` says why. `retryable` is true |

```json
{ "ok": false, "status": 400, "scope": "contact", "code": "MISSING_VARIABLES", "missing": ["expert", "date", "time"], "error": "This call was not placed because the script has blanks that were not filled in: who the appointment is with (expert), the date (date), the time (time). Send a value for each one and try again." }
```

The calling rules are checked before the blanks, so a call with a missing blank placed outside calling hours is answered `OUTSIDE_WINDOW`.

**Sales calls and consent.** `lead_qualify`, `reactivation` and `cart_recovery` are sales calls. Add `"consent_ref": "<your record id>"`, or record consent first with `POST /consent`.

- A `consent_ref` sent with a sales call is stored on the consent record once the voice engine has accepted the call. On any other call it is ignored.
- Consent recorded for a service purpose (for example `"purpose": "appointment"`) does not allow sales calls. Use `marketing`, `promotional` or `sales`.
- After a person has asked not to be called, their number is on the do-not-call list and every call is refused (`SUPPRESSED`). If that block later ends, a `consent_ref` alone is still refused (`NO_CONSENT`): consent must be recorded afresh with `POST /consent`.

| | |
|---|---|
| `GET /calls?limit=50&offset=0&status=&outcome=&direction=&agentKey=&campaignId=` | Newest first, without transcripts. `limit` up to 500 |
| `GET /calls/:engine/:callId` | One call with transcript, summary, captured details, recording link |
| `GET /followups?limit=100` | Calls to follow up: `{ ok, followups, total }`. `total` counts all of them, even when `limit` cuts the list. Each call has `followUpKind` and `followUpReason` (below) |
| `POST /calls/:engine/:callId/followup` | Mark one as handled. Optional `{"note": "…"}`. A second mark is refused with `409` and changes nothing, also when two people mark at the same moment |
| `GET /leads` | Leads captured on calls |
| `GET /usage?month=2026-07` | Calls, seconds and minutes, by assistant and direction |

A call's `status` is `queued` (placed, no result yet), `completed`, `failed` (did not connect) or `unknown` (the dial could not be confirmed). A campaign call listed as `unknown` under a stand-in id (`unconfirmed_…`) becomes the real call, under that call's own id, when the engine's report of it arrives; the call then carries `unconfirmedAs` with the stand-in id, and `GET /calls/:engine/<stand-in id>` answers `404`. Read the list again instead of keeping the old id.

A completed call's `outcome` is one of: `completed`, `confirmed`, `callback`, `hot_lead`, `needs_human`, `not_interested`, `already_paid`, `wrong_number`, `opt_out`, `no_response`. `callback` is given only when the customer's own words ask to be called later. A customer who asks for a different appointment time gets `needs_human` and joins the list of calls to follow up. So does a person who may have asked not to be called, when the call would otherwise have been `callback`, `no_response` or `completed`. "I told you not to call me" is not a hot lead and not a request for a call back, although it holds the words "call me"; "leave me alone for five minutes" is a `callback`. The customer's lines are told from the assistant's by the labels in the transcript: assistant/user, Agent/Customer, bot/human or AI/Caller.

`engineOptOut` is what the voice engine's own AI answered when it was asked whether the person wants no more calls: `yes` (the number was blocked), `unsure` (a person checks the call), `no` (the words were still read by the rules), `none` (it did not answer although the person spoke) or `null` (dry run, or nobody spoke).

A call on the follow-up list has `followUp` (`open`, then `done`), `followUpReason` (the reasons in words, joined with `; `) and `followUpKind`, which says what the person is waiting for:

| `followUpKind` | Shown as | Meaning |
|---|---|---|
| `callback` | Ring back | The caller asked for a person or a new time, gave a low rating, is a hot lead, or asked for a call back |
| `message` | Message | A message was taken on an incoming call |
| `check` | Check the call | Nothing was blocked; a person listens and decides. `optOutCheck` says what was heard: `stop` (the person may have asked not to be called again: an unclear "no" about calls, calls about somebody else's phone, an old number to be replaced by a new one) or `times` (not at certain hours or on certain days). The software keeps no such limit by itself. `optOutCheck` can also be set on a call of another kind, for example a `callback`: then both apply |
| `data_request` | Data request | The person asked what data is held about them (`dataRequest` is `access`) or for it to be deleted (`erase`). Nothing was sent or deleted |

Calls stored before these kinds existed have no `followUpKind`; treat them as `callback`.

### Campaigns

```bash
curl -X POST https://<host>/api/v1/campaigns -H "x-api-key: tcck_…" -H "content-type: application/json" -d '{
  "name": "Appointment reminders, Friday",
  "agent": "appointment",
  "csv": "phone,customer_name,expert,date,time\n9829012345,Meena,Dr Gupta,12 August,11\n9829054321,Arjun,Dr Gupta,12 August,4",
  "start_at": "2026-07-10T04:30:00Z",
  "rate_per_min": 10, "max_attempts": 2, "retry_minutes": 120,
  "start": true
}'
```

- `csv`: the list as text. The columns may be separated by commas, semicolons or tabs (rows pasted from Excel or Google Sheets have tabs); the first row and the row under it decide, counting only what stands outside quotes: tabs when both rows hold the same number of them; otherwise semicolons when the first row has more of them than commas, and otherwise commas (a separator that the two rows do not hold equally often is set aside, unless none fits; a list that is a heading row and nothing else is read by tabs when that row has at least as many tabs as commas). A sheet pasted with a heading such as `Name, Surname` is therefore still read by its tabs, and a comma file with a tab left at the end of its heading row, or with semicolons inside one heading, is still read by its commas. The first row is the column names. One column holds the phone number; it can be called `Phone`, `Mobile`, `Mobile No`, `Contact Number`, `WhatsApp`, `Customer Mobile` and similar, or in Hindi `मोबाइल`, `फोन`, `नंबर`, `मोबाइल नंबर`, `फोन नंबर`. The other columns fill the blanks of the script, so name them as in the table above. Capitals, spaces and punctuation in a column name are ignored: `Due Date` is read as `due_date`. A column called `name`, `नाम` or `ग्राहक का नाम` is used as `customer_name`. A column called `consent_ref` holds each person's consent reference.
- `contacts`: instead of `csv`, a list of `{"to": "…", "vars": {…}, "consent_ref": "…"}`.
- `variables`: a value used for every row that has none of its own. `consent_ref`: one reference for every row of a sales campaign.
- `start_at`: when calling may begin (ISO 8601). `start: true` starts the campaign; without it the campaign is a draft until `POST /campaigns/:id/start`.
- `rate_per_min`: 1 to 60, default 10. `max_attempts`: tries per number, 1 to 5, default 2. `retry_minutes`: wait before a retry, at least 15, default 120.

The answer (`201`) is `{ ok, campaign }`. Besides what you sent, `campaign` has `total` (contacts added), `duplicates` (rows that repeated a number), `invalid` (rows left out), `requiredColumns` (the blanks every row must fill) and `skipped`: the first 20 rows that were left out, each as `{ "row": 4, "reason": "no valid phone number" }`. `row` is the line in the file, or the place in the `contacts` list.

A row is left out when it has no valid number, when it repeats a number, or when one of the required blanks is empty. An upload from which no row can be added is refused with `400` and creates nothing. When the rows lack what the assistant speaks, the sentence names the blanks and, for a list sent as `csv`, ends with the columns that were found: "… Add them as columns in the file with exactly those column names, or send one value for everyone as variables. Columns found in the file: phone, customer_name, expert, date_day, time." ("Columns found in the file: none." when the first row is empty.)

What the dialer does with each contact:

- Each number passes the calling rules at the moment it is dialled. Outside calling hours the campaign waits.
- A refusal about one contact that a retry cannot cure (do-not-call, no consent, not a number, an empty blank) sets that contact aside (`blocked`). No attempt is used.
- A refusal that may pass later (daily limit for the number, the DND check out of reach) is tried again after six hours, without using an attempt.
- A minute limit that is only being held by calls still in progress ends this pass. The campaign stays running and carries on at its next pass; nobody is alerted.
- A refusal about the account (paused, minute limit used up, DLT details missing, assistant not set up) pauses the whole campaign. No contact is marked as tried. The campaign gets `pauseReason` and `pauseCode`, and the reseller's team is alerted. Start it again once the cause is put right.
- No answer, or a failed call, is retried after `retry_minutes` until `max_attempts` is used. "Call me later" is tried again about 20 hours later if an attempt is left.
- A dial that could not be confirmed counts as an attempt and is not tried again before the next day. Three of those in a row end that pass. When the engine's report of that call arrives after all, the contact takes the result of the real call and is not rung again for that attempt.
- Each contact and attempt is dialled by one pass only, also when two servers run the dialer. A claim left behind by a server that stopped is taken over after 30 minutes.

A contact's `status` is `queued`, `calling`, `retry`, `done`, `failed`, `blocked` or `cancelled`. A campaign's is `draft`, `running`, `paused`, `completed` or `cancelled`.

| | |
|---|---|
| `GET /campaigns` | All campaigns |
| `GET /campaigns/:id` | One campaign with its progress (`stats`) and each contact's status |
| `POST /campaigns/:id/start` · `/pause` · `/cancel` | Control it. Cancelling marks the contacts still waiting as `cancelled` |

### Do not call, consent, privacy

All five need one full phone number in `number`; anything else is refused with `400`.

| | |
|---|---|
| `POST /optout` `{number, reason}` | Block a number for this client. The block has no end date unless the installation sets one |
| `GET /suppression` | The client's do-not-call list |
| `POST /consent` `{number, ref, purpose, source, text}` | Record consent for sales calls. `ref` is required. `purpose` defaults to `marketing` |
| `POST /privacy/export` `{number}` | Everything held about one number, as `{ ok, data }`. `data` has `calls`, `leads`, `consent`, `suppression`, `withdrawals`, `campaignContacts`, `dialSlots` (today's count of calls to the number) and `siteLeads` (website enquiries; only the reseller's own account has any) |
| `POST /privacy/erase` `{number}` | Erase it. `erased` counts what was removed: calls, lead, consent records, campaign rows. The do-not-call entry is kept, and so is the note that the person withdrew consent (`suppressionKept`, `withdrawalKept`) |

A client key cannot take a number off the do-not-call list. The reseller can, with a written reason: `POST /api/admin/suppression/remove` (below).

### Invoices

`GET /invoices` returns the running month so far (`current`, a draft) and the issued invoices (`invoices`), each with a `url` that opens the printable invoice. The link is signed and works for 90 days (`INVOICE_LINK_DAYS`); ask for the list again to get a fresh one. When nothing is billed for the running month, `current` has `billable: false`, `total: 0` and `notBillable` with the reason; for the reseller's own account that is "This is your own account, so nothing is invoiced for it." A client key never receives the reseller's cost and margin figures, the notes written for whoever checks a draft (`warnings`, `setupNote`, `termsUntil`), or the payment provider's error text.

## Events sent to the client

Set the client's `webhookUrl` (a public https address). The service posts two kinds of event:

- `call.completed`, after every call that connected and ended, including one on which the person asked not to be called (`data.optOut` is then `true`). Calls that did not connect send no event.
- `call.opt_out`, in addition, when a person clearly asks not to be called again (`data` is `{callId, number}`). A request that was not clear blocks nothing and sends no `call.opt_out`; `data.needsHuman` of its `call.completed` is `true`, as it is for a request about personal data

```json
{
  "id": "evt_3f9c1a2b4d5e6f70", "type": "call.completed", "clientId": "demo-dental-care", "at": "2026-07-10T05:12:44.120Z",
  "data": {
    "callId": "…", "agent": "appointment", "direction": "outbound", "number": "+919829012345", "seconds": 48,
    "outcome": "confirmed", "score": 60, "sentiment": "positive", "needsHuman": false, "rating": null,
    "summary": "…", "extracted": { "confirmed": true }, "recordingUrl": "https://…", "optOut": false
  }
}
```

Delivery happens in the background, after the call has been logged. An event is tried up to three times when your address does not answer within five seconds, cannot be reached, or answers `429` or `5xx`. Any other answer that is not `2xx` ends the attempts at once, and redirects are not followed. An event that could not be delivered is not sent again later; read the call with `GET /calls/:engine/:callId` instead. The `id` is the same every time one event is sent, so you can drop a repeat.

Verify an event before trusting it. The header `X-TCC-Signature` is `sha256=` followed by the HMAC-SHA256 of the raw body with the client's event signing secret:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
const expected = 'sha256=' + createHmac('sha256', EVENT_SECRET).update(rawBody).digest('hex');
const ok = expected.length === signature.length && timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
```

## Admin API: `/api/admin`

| | |
|---|---|
| `GET /overview?month=` | Revenue, profit, calls to follow up (`followUps`), per-client usage. `notices` lists what needs putting right before it causes harm: an invoice counter that is missing or behind, a seller GSTIN that is missing or not valid, every month whose invoices are still waiting for the month-end run (whichever `month` is asked for) with the sentence for each client GSTIN that holds one back, do-not-call requests set to expire, a voice engine whose AI does not say whether people want no more calls. Each client row has `assistantsNeedUpdate` and `gstinWarning` (a sentence, or `null`). In `totals`, `calls` and `minutes` are the billable ones, as on the invoices; `callsLogged` and `minutesLogged` are the whole call log, your own account included |
| `GET /catalog` | Trades, assistants with their blanks, plans, engine status |
| `GET /clients` · `POST /clients` · `GET /clients/:id` · `PATCH /clients/:id` | Manage clients. Creating one returns its `apiKey` and `eventSecret` once and sets up its assistants |
| `POST /clients/:id/provision` | Create or update the client's assistants on its engine. Each entry of `results` has `action`: `created`, `updated`, `unchanged`, `error` (with `error`), or `held` (dry run is on and this assistant exists on the voice engine, so the change was not sent) |
| `POST /clients/:id/resume` | Resume a paused account: it goes back to what it was when it was paused. Answers `{ok, client, resumedTo, note}` with `resumedTo` `trial` or `active`. `400` when the account is not paused, `404` for an unknown id. (`PATCH` with `{"status": "active"}` makes it a paying client from today instead) |
| `POST /clients/:id/rotate-key` | New API key |
| `PUT /clients/:id/secrets` `{"interaktKey": "…"}` | Store the client's own WhatsApp (Interakt) key. Never returned |
| `GET /calls?clientId=&status=&outcome=&limit=&offset=` · `GET /campaigns` | Across all clients |
| `GET /invoices?month=` | The month's register: issued invoices and a draft for each client still to be invoiced, with margin. `billed` = `issuedTotal` + `draftTotal`. A draft may carry `warnings` to read before issuing (among them the sentence about a client GSTIN that cannot be right), `setupNote` (which invoice the one-time setup fee goes on) and `termsUntil` (the month is billed with the plan, prices, GSTIN and state the client had until that date). `notices` holds the same sentences about issuing as the overview's (invoice counter, seller GSTIN, months still waiting), without the one about do-not-call requests. `unusedNumbers` lists the invoice numbers taken for that month and never put on an invoice: `[{number, clientId, client, month, why, at}]` |
| `POST /invoices/finalize` `{month, client_id?, force?}` | Issue numbered invoices (below) |
| `POST /invoices/:clientId/:month/paid` `{ref, method}` | Mark paid by hand. `404` if that invoice has not been issued |
| `POST /suppression/remove` `{client_id, number, reason}` | Take a number off a client's do-not-call list (below). Admin key only |
| `GET /site-leads` | Enquiries from the website form |
| `GET /audit?action=&limit=&offset=` | Activity log, newest first. `action` narrows it to one kind of entry, for example `call.place`, or `invoice.number_unused` for the invoice numbers that were taken and not used (`target` is the number, `detail` is `{clientId, client, month, why}`) |
| `POST /scheduler/run` | One pass of the dialer and housekeeping now. Answers `{ok: true, skipped: "busy"}` when a pass is already under way. When the pass included the hourly month-end run, `invoiced` and `invoiceFailures` are sums over every month it went through, and `invoiceMonthsOpen` lists the months still open afterwards |
| `GET /metrics` | Prometheus counters (at the root, not under `/api/admin`). Rate limited like the rest |

Create a client:

```bash
curl -X POST https://<host>/api/admin/clients -H "x-api-key: <admin key>" -H "content-type: application/json" -d '{
  "name": "Demo Dental Care", "vertical": "clinic", "tier": "growth", "status": "trial",
  "gstin": "08ABCDE1234F1Z0", "contact": "Dr Sharma", "phone": "9829012345",
  "profile": { "hours": "Mon to Sat, 10 am to 8 pm", "city": "Jaipur", "services": ["Root canal", "Braces", "Cleaning"] }
}'
```

`vertical`: `ca_tax`, `clinic`, `real_estate`, `nbfc`, `ecommerce`, `education`. `tier`: `reception`, `growth`, `scale`. `status`: `trial`, `active`, `paused`, `churned`. `engine`: `bolna` or `elevenlabs`.

What `POST /clients` and `PATCH /clients/:id` check:

- `gstin` must be a real GSTIN: 15 characters, a GST state code, and its built-in check character. The state is taken from it.
- `stateCode` (two digits, for example `"27"`) is for a client without a GSTIN. Sent with a GSTIN, it must agree with it.
- `phone` and `fromNumber` must be phone numbers the service can use.
- `monthlyOverride`, `overageOverride` and `minuteCap` are numbers, 0 or more, or `null` to remove them.
- `setupBilledMonth` is a month, `"2026-07"`, or `null`.
- `callWindow` is `{"start": 10, "end": 19}`: whole hours that overlap the hours calls are allowed for the client's trade.
- `webhookUrl` must be a public https address.

The client record carries `createdAt`, `activatedAt` (the first time it became a paying client) and `churnedAt`. `GET /clients`, `GET /clients/:id` and the answer to a `PATCH` carry `gstinWarning` on a client whose saved GSTIN cannot be right (see "A client GSTIN that cannot be right" below); it is absent otherwise.

**What a `PATCH` does to the assistants.** A `PATCH` that changes what the assistants say (the name they use, `vertical`, `engine`, `profile`, `callWindow` or the list of assistants), any change of `tier`, and any `PATCH` to an account still marked `assistantsNeedUpdate` is sent to the voice engine by the save itself, exactly as a save in the portal is. The answer has `assistants`: `updated`, `updating` (the engine did not answer within about eight seconds; the update carries on), `failed`, `partly` (the new details are on the engine; only the questions its AI answers after each call could not be set up), `held` (dry run is on, and an assistant that exists on the voice engine was not sent the change) or `unchanged` (nothing that is spoken changed, so nothing was sent). `assistantsNeedUpdate: true` is there after `failed`, `partly` and `held`; the account is then marked, and `assistantsNeedUpdateWhy` on the client says `questions` after `partly`, `version` when the service was updated since the assistants were set up, and is empty otherwise. After `failed` your team is alerted, and `POST /clients/:id/provision` is the way to try again. After `held` nobody is alerted; the next save, or `POST /clients/:id/provision`, sends the change once dry run is off (in dry run that request answers `action: "held"` for each such assistant). `note` is there whenever something was sent or held back:

- "Saved. The assistants have been updated: calls from now on use the new details."
- "Saved. The assistants are being updated now, and calls will use the new details within a few minutes. If the update does not go through, the account is marked and the team is told."
- "Saved. The assistants could not be updated just now, so calls still use the earlier details. The account is marked and the team has been told. Choose "Update assistants" to try again."
- "Saved. The assistants have been updated: calls from now on use the new details. Only the questions the voice engine's AI answers after each call could not be set up, so a request not to be called again is looked for by rules only. The account is marked and the team has been told. Choose "Update assistants" to try again."
- "Saved. This is a dry run (DRY_RUN is on), so nothing was sent to the voice engine and the assistants there still use the earlier details. The account is marked: the assistants are updated with the next save once dry run is off, or when you choose "Update assistants" then."

**The name the assistants say** is `profile.businessName`; where the profile has none, it is `name`. A `PATCH` with a new `name` and no `profile.businessName` carries the new name into the profile when the two were the same, so a renamed client is renamed on calls (`assistants: "updated"`). When the assistants were given another name, it is left alone: the answer has `assistants: "unchanged"` and its `note` reads "Saved. The assistants still introduce the business as "…": that is the name in its profile. Send profile.businessName as well if callers should hear the new name."

A `PATCH` that changes `tier` also changes the client's assistants and answers with `client.planChange`: `{from, to, added, removed, assistantsNeedUpdate, note}`. Its `note` (the same as the one at the top of the answer) reads "The plan changed from Reception to Growth. Added: … ." or "… No longer included: … .", followed by the same sentence about the assistants without "Saved.".

A change to `tier`, a special price, `gstin` or `stateCode` applies from now on: a month before the change is still invoiced with what was on record then (`billingHistory` on the record keeps it). When the old value was a mistake, send `"correction": true` in the same `PATCH`: nothing is kept, and the new value also applies to earlier months that have not been invoiced yet. A GSTIN or state added where there was none applies to months not yet invoiced in any case. The record also carries `absences` (each time the client left and came back; the months in between are not billed), `pausedFrom` (the status it had when it was paused) and, while a change to its business facts has not reached the voice engine, `assistantsNeedUpdate` with `assistantsNeedUpdateSince`. A client that was put back on trial after it had been a paying one carries `trialAgainAt` (when that trial began), and `trials` (`[{from, to}]`) for such trials that have ended; the service writes both, they cannot be set through the API, and a client key never receives them. The months before `trialAgainAt` stay billable, the month it falls in is free, and the trial has its own minutes, counted from that moment. A record that an earlier version set back to trial without this date gets it the first time it is read: from the activity log (the change of status to trial) or, failing that, from the last change of the record; the activity log notes which (`client.stamp`). A record that says neither is read as a client that never paid; it is marked `trialUndated`, and when it is made active its months up to then stay trial months.

**Issuing invoices.** `POST /invoices/finalize` with `{"month": "2026-06"}`. `month` is required and must be text in the form `YYYY-MM`; anything else is refused with `400`.

- A month that is over is issued.
- The running month is issued only with `"force": true` (the JSON boolean). Minutes used after that are not billed for that month.
- A month that has not started is refused (`400`). An unknown `client_id` is refused (`404`).
- While the seller's GSTIN (`SELLER_GSTIN`) is missing or is not a valid GSTIN, nothing is issued: the answer is `400` with a sentence saying what to set. The same holds for an invoice prefix that cannot be filed. Drafts and the register keep working.

The answer is `{ok, month, issued, failed, waiting, invoices}`. Each entry of `invoices` is an invoice, or a draft with `skipped` (`"nothing to bill"` or `"internal account"`), or `{clientId, client, error}` for a client that got no invoice. Such an entry with `waiting` (`"client_gstin"`) was held back until a person has put something right, and `error` says what; `waiting` at the top counts them, and `failed` counts every entry with an `error`, the waiting ones included. A client that got no invoice can be issued again; a client that already has its invoice is not billed twice.

**A client GSTIN that cannot be right.** A GSTIN is checked when it is entered. One saved by an earlier version that fails the check gets no invoice on any route until it is corrected or cleared (cleared, the client is invoiced as unregistered). The sentence, on the draft's `warnings`, the client's `gstinWarning` and the refusal, is: "The GSTIN saved for <client> does not pass its built-in check, so a character is probably wrong. Compare it with the client's registration certificate and correct it, or clear it to invoice this client as unregistered." For the two other faults the middle reads "starts with NN, which is not a GST state code" or "is not in the form of a GSTIN (15 characters, for example 08ABCDE1234F1Z0)". Asked for that one client (`client_id`), `POST /invoices/finalize` answers `400` with `ok: false` and that sentence in `error`; the answer still carries `month`, `issued`, `failed`, `waiting` and `invoices`. Asked for every client it answers `200`, issues the others and counts this one under `waiting`. A past month is then invoiced with the GSTIN on the record today, not with the one that failed.

**Months that are still waiting.** The month-end run writes down every month whose run ended with invoices waiting or failed, and tries those months again every hour, the oldest first, together with last month. `notices` names them. A run made with `POST /invoices/finalize` for every client of a month on that list updates it at once: the month comes off after a clean run. With `client_id`, the list is updated for that one client: it is no longer counted as waiting once its invoice is issued, and the month comes off when it was the only one. A month that is not on the list is not put on it by a run made by hand. For the running month issued early with `force`, the message to your team says that the month-end run takes it up by itself on the 1st.

**An invoice number that was not used.** If a number is taken from the series and does not end up on an invoice, the activity log gets a row `invoice.number_unused` with one of three reasons: "Another run numbered the same invoice at the same moment. The invoice was issued once, under <number>, so this number was never on an invoice." / "It was reserved for an earlier attempt at this invoice. That attempt was withdrawn before the invoice was saved, so the number was never on an invoice." / "It was taken from the series, but the check that no earlier invoice already carries it could not be finished, so it was not put on an invoice. The invoice gets the next number when it is issued again." The month's register lists them (`unusedNumbers`), and so does the month's CSV. If storage cannot give out an invoice number (the counter needs putting right), a run for every client ends at the first client it happens to: that entry has `stopped: "storage"`, the answer has `stopped` with the sentence that says what to do, and the clients after it were not tried.

**Taking a number off the do-not-call list.** `POST /suppression/remove` with `{"client_id": "demo-dental-care", "number": "9829012345", "reason": "Customer asked in writing on 12 May to be called again"}`. The reason must be at least three words and fifteen characters; it is written to the activity log (`suppression.remove`) before anything is removed. The answer is `{ok, removed: true, client_id, number, stillBlocked, note}`. `stillBlocked` is `true` when the number is also on the list that covers every client, which this call does not touch. The record that the person withdrew consent is kept (for an entry made by an earlier version it is written before the entry is removed), so sales calls to the number still need fresh consent recorded after that. `400` for a missing client, number or reason; `404` when the client is unknown or the number is not on that client's list. A client key is answered `401`.

## Webhooks the service receives

| Address | From | Protected by |
|---|---|---|
| `POST /webhooks/bolna?client_id=&agent=&token=` | Bolna, after each call | A token unique to that client and assistant |
| `POST /webhooks/elevenlabs` | ElevenLabs post-call webhook | `ElevenLabs-Signature` (HMAC, 30-minute window) |
| `POST /webhooks/razorpay` | Razorpay, `payment_link.paid` | `X-Razorpay-Signature` |

A call result delivered twice is counted once. If the service cannot process a call result or a payment, it answers `500` so that the sender delivers it again; a repeat never bills a call twice. A failure status that arrives after a call was already completed is ignored (`ignored: "already_completed"`).

An invoice is marked paid only when the payment came through the link that was sent with that invoice and covers the full total. Any other payment that names the invoice is not recorded, and your team is alerted to check it by hand.

## Public

| | |
|---|---|
| `GET /health` | The process is up. Does not touch storage |
| `GET /ready` | `200` when storage can be reached, `503` when it cannot. With file storage that includes a disk that has refused a save (full, read-only) and still refuses |
| `GET /api/public/catalog` | Plans, trades and sample lines for the website |
| `POST /api/public/lead` `{name, phone, business, vertical, plan, message, consent: true, callMe}` | Website enquiry. Answers `201` with `{ok, id, calling, message}`. `consent` must be `true`; the consent is recorded for your own account. `callMe: true` asks for a demo call from your own account's lead follow-up assistant. It is made only when `SITE_DEMO_CALLS=true`, to an Indian mobile, once per number per day, within a daily limit and the calling rules; otherwise `calling` is false and `message` says the team will call. Five requests a minute per address, thirty a minute in all, and a daily limit for all visitors |
| `GET /invoice/:clientId/:month?t=<token>` | A printable invoice, by signed link. `404` when the link is wrong or expired, or when there is nothing to bill for that month |

## Older endpoints

`POST /calls/outbound`, `POST /optout`, `GET /billing` and `GET /billing/:clientId` from version 1 still work with the same header and bodies, and now answer with `ok` like every other endpoint. `/calls/outbound` and `/optout` take a client key, or the admin key with `client_id` in the body; with the admin key and no `client_id` the request is for your own account (`tcc`). With a client key, leave `client_id` out: another client's id is refused (`403`). `/billing` needs the admin key.

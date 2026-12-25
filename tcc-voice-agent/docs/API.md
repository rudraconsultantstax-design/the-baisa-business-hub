# API reference

Base address: your service host, for example `https://voice.yourfirm.in`. JSON in, JSON out, UTF-8, up to 2 MB a request.

Every answer has `ok`. When `ok` is false there is an `error` sentence, or, for a call stopped by a calling rule, a `code` and a `reason`. Three addresses answer with something else: `/metrics` (text), `/invoice/…` (a page) and `/backup` (a file).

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

**Paging and searching.** `limit` and `offset` must be whole numbers (`limit` 1 or more; a `limit` above the maximum is cut to it). Anything else is refused with `400`. The lists of calls, calls to follow up, leads and do-not-call entries also answer with `total`, which counts everything that fits the question even when `limit` cuts the list, and they take `q`, a text to search for (the first 60 characters count). A text made only of digits and the signs between them is looked for in the phone number, however it is typed: `98290 12345` finds `+919829012345`, and so do Hindi digits. Any other text is looked for in the name. Do-not-call entries hold no names, so only a number finds one there.

**Phone numbers.** Ten digits, with or without a leading `0` or `91`, are read as an Indian number. A number in any other country must be written in full with `+` and the country code. Anything else is refused.

## Client API: `/api/v1`

### Account

| | |
|---|---|
| `GET /me` | The client, its calling hours (`window`; a sales call starts at 10:00 at the earliest), and its assistants. Each assistant lists `vars` (every blank in its script) and `required` (the blanks a call must fill). `lines` holds the numbers people can ring to reach the assistant: `{phone, whatsapp}`, each `null` when there is none. `sharedVoice` is true when callers of every business on this installation hear the same voice, so the client's own choice changes nothing. On the client, `sampleFacts` names the facts that are still the samples of its trade (`hours`, `services`, `faqs`), and `factsLeftOut` is there when more is saved than an assistant can hold (below) |
| `PATCH /me/profile` | Update the business facts (the fields are listed below). The change is saved at once and sent to the voice engine straight away. The answer has `assistants`: `updated` (calls use the new details from now on), `updating` (the engine did not answer within about eight seconds; the update carries on), `failed` (calls still use the earlier details; the reseller's team has been alerted and the answer also has `assistantsNeedUpdate: true`), `held` (the service is in dry run, so an assistant that exists on the voice engine was not sent the change; the answer has `assistantsNeedUpdate: true`, and the change goes out with the next save once dry run is off) or `unchanged` (nothing was different). `note` says the same in a sentence. There is no need to save again after `failed` |
| `PATCH /me/alerts` `{alertOn, dailySummary, noticePhone, callNotice, bookingNotice, monthlyReport}` | What the client wants to be told. Send only what changes. `alertOn`: `urgent` (an alert goes out at once only about calls that need somebody) or `every_message` (about every message taken on an incoming call too). `dailySummary`: `true` or `false`, the evening summary (event `daily.summary`). `noticePhone`: the business's own WhatsApp number for the three messages that follow, an Indian number only; empty means the contact number, `phone`. `monthlyReport`: `true` or `false`, the report on the 1st. `callNotice`: `true` or `false`, a message for each caller who waits for an answer: somebody has to ring them or do what was agreed, or, with `alertOn` `every_message`, a message was taken. A call that is only `check` or `data_request` ([Calls](#calls)) sends none. `bookingNotice`: `true` or `false`, a message for each appointment booked on a call. Both count as `true` until they are switched off, and both need a way to send, which the reseller sets up. Anything else is refused with `400` |
| `GET /stats?month=2026-07` | Figures for the portal overview. `invoice` is the issued invoice once the month has one, otherwise the draft so far. `today` has `answered`, `notConnected`, `hotLeads`, `toCallBack` and `toCheck`. `before` has the `answered`, `minutes` and `hotLeads` of the month before, for comparison: of its first `days` days while the month asked for is still running, of the whole month (`days` is `null`) otherwise |
| `GET /agents` | Assistants, their blanks, and whether each is set up on the voice engine (`provisioned`, `simulated`) |
| `GET /agents/:key/preview` | Everything one assistant works with, as `spec`: its script (`systemPrompt`), its opening line as it is spoken (`welcome`, with Hindi in Hindi script) and in English letters (`welcomeRoman`), its voice, the hand-over to a person if there is one (`transfer`), and the questions that are answered after each call |

**The business facts.** These are the fields of `PATCH /me/profile`. The reseller sends the same ones as `profile` with `POST /api/admin/clients` and `PATCH /api/admin/clients/:id`. Send only the fields that change; a list replaces the whole list that was there.

| Field | What it holds | At most |
|---|---|---|
| `businessName`, `persona` | The name callers hear, and the name of the assistant | 80 and 30 characters |
| `language` | `hinglish`, `hindi` or `english` | |
| `voice` | `female`, `male`, or the id of a voice from `GET /api/admin/catalog`. Empty: the usual voice of the trade | |
| `city`, `address`, `hours`, `website` | One line each | 80, 240, 160 and 160 characters |
| `services` | A list of texts | 30, each 80 characters |
| `prices` | A list of `{item, price, note}`. A bare number is spoken as an amount: `1499` is saved as `Rs 1,499` | 40; 120, 60 and 200 characters |
| `documents` | What to bring for what: a list of `{for, list}` | 30; 120 and 500 characters |
| `faqs` | Questions and answers: a list of `{q, a}` | 40; 200 and 500 characters |
| `policy` | One text on policies | 1,000 characters |
| `languages` | Languages the team speaks, a list. The assistant itself speaks Hindi and English and offers a call back for the others | 8, each 30 characters |
| `bookingLink` | The web address of an online booking page. The assistant never reads it out; it offers to have the link sent | 300 characters |
| `firstFree` | `true` when the first step costs nothing: the first call with an expert (tax firm), the first check-up (clinic), a visit to the site (property) or the demo class (institute). The assistant then says so when it offers that step. Other trades have no such step, and the value changes nothing there | `true` or `false` |
| `escalationPhone` | The number for a call back by a person | 20 characters |
| `transferPhone`, `transferHours` | The person a call is handed over to while it is running, and when. An Indian number only; empty turns it off. Without `transferHours` the opening hours count. Works on Bolna only, when the caller asks for a person or it is an emergency | `transferHours` 160 characters |

A text that is too long, or a list with too many entries, is refused with `400` and a sentence that names it, and nothing of that request is saved. An assistant can hold about 12,000 characters of facts. When more is saved, the last questions are left out first, then the last documents, then the last prices; `factsLeftOut` says how many (`count`), which (`items`, each with `kind` and `what`) and what to do (`note`).

### Practice calls

A conversation with one assistant in writing: its real script, answered by an AI service, and judged at the end by the same rules as a phone call. No phone rings and no minute is used. The portal and the console do the listening and speaking in the browser. It works in a dry run too, and needs `AI_KEY` on the server.

| | |
|---|---|
| `GET /practice` | `{ok, ready, why, language, persona, assistants}`. `ready` is false while no AI service is set up; `why` says so. Each assistant has `key`, `label`, `category`, `welcome` (its opening line) `diary` (`true` when it can look into the diary and book) and `vars`, the blanks to fill: `{name, label, example, required}` |
| `POST /practice/reply` `{agent, vars, history}` | What the assistant says next: `{ok, text, end}`. `end` is true when it has said goodbye. `history` is the conversation so far, a list of `{"who": "assistant" or "user", "text": "…"}`, and its last line must be the user's. When the assistant has just booked an appointment, the answer also has `booked`: `{day, time, name, reason}`. Keep it on that line of `history` (`{"who": "assistant", "text": "…", "booked": {…}}`), or the rest of the call does not know of it |
| `POST /practice/finish` `{agent, vars, history, seconds, number, send, noted}` | How the call would have been judged: `outcome`, `score`, `temperature`, `sentiment`, `summary`, `transcript`, `answers` (what was noted, each `{ask, value}`) and `effects` (what a real call would have led to, each `{what, on, detail}`; `on` is false for a step that would do nothing). `booked` is there when an appointment was made: a list of `{day, time, name, reason, when}`, with `when` in words. `number` is optional and stands for the caller's number |

- Nothing of a practice call is stored: no call, lead, minute, do-not-call entry or line in the activity log. With the diary switched on, the assistant looks into the real one, but an appointment made in practice is not entered: the time stays free.
- With `"send": true`, `finish` really sends the message to the team and one `call.completed` event, so you can see them arrive. Both are marked: the message starts with "Practice call:", the event has `"practice": true` in its `data`. They go out in a dry run too. `sent` in the answer says what became of each. Hand back `noted` from an earlier answer to send exactly the result you were shown; otherwise the AI is asked again.
- One conversation may have 100 lines and 16,000 characters; a single line is cut at 500, a blank at 300. `reply` refuses a longer one with `400`; `finish` then judges its last part.
- Each client has 80 answers a day, the reseller's own account and the admin key 400 for each client. The judgement at the end takes one of them. Test messages: 10 a day. The count starts again at midnight, India time, and when the service restarts. Beyond it the answer is `429` with the code `PRACTICE_LIMIT`. `finish` still answers then, with the result of the fixed rules alone and a `note` that says so.
- When the AI service fails, `reply` answers `503` with a `code` (`AI_OFF`, `AI_KEY`, `AI_CREDIT`, `AI_BUSY`, `AI_MODEL`, `AI_REFUSED`, `AI_TIMEOUT`, `AI_DOWN` or `AI_UNUSABLE`) and an `error` sentence. That answer is not counted, except with `AI_UNUSABLE` (the AI answered, but with nothing that could be used).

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
| `pickup_confirm` | `city` (where the goods go), `date`, `time` | `customer_name` |
| `booking_confirm` | `booking` (a room, a table, a car service), `date`, `time` | `customer_name` |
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
| `NO_CONSENT` | Sales call without recorded consent, or on the strength of an enquiry that is more than seven days old. `reason` says which | contact | After consent is recorded |
| `DLT_REQUIRED` | Sales call, and the client's DLT entity ID or 140-series header is missing, or the number the call would go out from is not of the 140 series (`+91140…`, looked at on Bolna only) | account | After that is put right |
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
- An enquiry allows sales calls for seven days from the moment it was recorded, and no longer. A record counts as an enquiry when its `source` contains "enquiry" or "inquiry"; what the website form records counts as one too. After seven days the call is refused (`NO_CONSENT`), also with a `consent_ref`: record clear consent to sales calls with `POST /consent` and another `source`, or wait until the person enquires again. Other consent does not run out by itself.
- Consent recorded for a service purpose (for example `"purpose": "appointment"`) does not allow sales calls. Use `marketing`, `promotional` or `sales`.
- After a person has asked not to be called, their number is on the do-not-call list and every call is refused (`SUPPRESSED`). If that block later ends, a `consent_ref` alone is still refused (`NO_CONSENT`): consent must be recorded afresh with `POST /consent`.

| | |
|---|---|
| `GET /calls?limit=50&offset=0&q=&number=&status=&outcome=&direction=&agentKey=&campaignId=&followUp=` | `{ ok, calls, total }`, newest first, without transcripts. `limit` up to 500. `number`: every call with exactly this phone number (`400` if it is not one). `followUp`: `open` or `done` |
| `GET /calls/:engine/:callId` | One call with transcript, summary, captured details, and the address of its recording (`recordingUrl`, `null` when there is none) |
| `GET /calls/:engine/:callId/recording` | The sound of the call. `recordingUrl` is this address, here and in the events, so it needs the same key as every other request. The service fetches the sound from the voice engine at that moment, stores nothing of it, and notes in the activity log who listened. `404` when there is no recording, or the call is past the retention period or erased; `502` when the voice engine could not hand it out just now |
| `GET /followups?limit=100&offset=0&q=` | Calls to follow up: `{ ok, followups, total }`. `limit` up to 500. Each call has `followUpKind` and `followUpReason` (below) |
| `POST /calls/:engine/:callId/followup` | Mark one as handled. Optional `{"note": "…"}`. A second mark is refused with `409` and changes nothing, also when two people mark at the same moment |
| `GET /leads?limit=100&offset=0&q=&temperature=` | Leads captured on calls: `{ ok, leads, total }`. Besides `name`, `number`, `summary` and `temperature` a lead has what the caller said, as far as it came up: `intent` (what they want), `details` (their case), `neededBy`, `objection` (what holds them back), `callbackTime` and `promised` (what is to be sent on WhatsApp). For a clinic, a lender or an insurance office these stay empty. `limit` up to 500. `temperature`: `hot`, `warm` or `cold` |
| `POST /downloads` `{what, rows}` | Notes in the activity log that a list was saved to a file. `what` is `calls`, `leads`, `followups` or `bookings`, `rows` a whole number up to 5,000. It sends no file: **Download for Excel** in the portal and the console makes one in the browser from the lists above, with at most 5,000 rows, and calls this |
| `GET /usage?month=2026-07` | Calls, seconds and minutes, by assistant and direction |

**Before you ring somebody from a list.** A call, a call to follow up, a lead, a campaign contact and a website enquiry can carry one of two marks. `doNotCall: true`: the number is on this client's do-not-call list, or on the one for every client. `listenFirst: true`: a call with this person that nobody has marked as handled may have been a request for no more calls; listen to it first. The marks are worked out for each answer, so ask for the list again rather than keeping them.

A call's `status` is `queued` (placed, no result yet), `completed`, `failed` (did not connect) or `unknown` (the dial could not be confirmed). A campaign call listed as `unknown` under a stand-in id (`unconfirmed_…`) becomes the real call, under that call's own id, when the engine's report of it arrives; the call then carries `unconfirmedAs` with the stand-in id, and `GET /calls/:engine/<stand-in id>` answers `404`. Read the list again instead of keeping the old id.

A completed call's `outcome` is one of: `completed`, `confirmed`, `enquiry`, `callback`, `hot_lead`, `needs_human`, `not_interested`, `already_paid`, `wrong_number`, `opt_out`, `no_response`, `booked`. `booked` is given only when an appointment was really entered in the diary on this call, never because of what was said; the call then has `bookings`, a list of `{ref, day, time}`. Such a call joins the list of calls to follow up only when something else is left to do, for example when the person also asked for a person. If the person clearly asked for no more calls, the outcome stays `opt_out`. `enquiry` comes from the assistants that ask for no yes or no (reception, lead follow-up, win-back, abandoned cart, feedback): the person asked about something or wanted something. `callback` is given only when the customer's own words ask to be called later. When the assistant will not ring again by itself (an incoming call, a single call, the last try of a campaign), such a call joins the list of calls to follow up and the reseller's team is told. A customer who asks for a different appointment time gets `needs_human` and joins the list of calls to follow up. So does a person who may have asked not to be called, when the call would otherwise have been `callback`, `enquiry`, `no_response` or `completed`. "I told you not to call me" is not a hot lead and not a request for a call back, although it holds the words "call me"; "leave me alone for five minutes" is a `callback`. The customer's lines are told from the assistant's by the labels in the transcript: assistant/user, Agent/Customer, bot/human or AI/Caller.

`engineOptOut` is what the voice engine's own AI answered when it was asked whether the person wants no more calls: `yes` (the number was blocked), `unsure` (a person checks the call), `no` (the words were still read by the rules), `none` (it did not answer although the person spoke) or `null` (dry run, or nobody spoke).

A call on the follow-up list has `followUp` (`open`, then `done`), `followUpReason` (the reasons in words, joined with `; `) and `followUpKind`, which says what the person is waiting for:

| `followUpKind` | In the downloaded file, under "What to do" | Meaning |
|---|---|---|
| `callback` | Ring back | The caller asked for a person or a new time, gave a low rating, is a hot lead, or asked for a call back |
| `message` | Ring back | A message was taken on an incoming call |
| `to_do` | Do what was agreed | Something was agreed on the call that the assistant cannot do itself, for example to send a list of papers |
| `check` | Check the call | Nothing was blocked; a person listens and decides. `optOutCheck` says what was heard: `stop` (the person may have asked not to be called again: an unclear "no" about calls, calls about somebody else's phone, an old number to be replaced by a new one) or `times` (not at certain hours or on certain days). The software keeps no such limit by itself. `optOutCheck` can also be set on a call of another kind, for example a `callback`: then both apply |
| `data_request` | Data request | The person asked what data is held about them (`dataRequest` is `access`) or for it to be deleted (`erase`). Nothing was sent or deleted |

Calls stored before these kinds existed have no `followUpKind`; treat them as `callback`.

### The diary

The assistant looks into the business's diary while the caller is on the line, offers free times and books one. This works on Bolna only, and for the assistants that make appointments, as far as the client has them: receptionist, lead follow-up, win-back, follow-up and recall reminder, appointment confirmation and site-visit confirmation. The diary is either kept here (`kind: "own"`) or in the business's own Cal.com (`kind: "calcom"`). It is off until it is switched on. All times are India time.

| | |
|---|---|
| `GET /diary?from=2026-07-13&days=7` | The settings and the days asked for: `settings` (below), `configured` (somebody has saved settings), `on`, `engineCanBook`, `hours` (the opening hours line of the business facts), `proposedWeek` (that line read as opening times, or `null`; only a proposal, until settings are saved), `otherHours` (`{week}` when the saved opening times differ from that line, `{week: null}` when the line cannot be read, otherwise `null`), `forAssistants` (the ones that book, `{key, label}`), `hasCalcomKey`, `feedUrl` (the calendar address, `null` while the diary is off) and `days`. Each day has `day`, `label`, `open`, `blocks` (closed times) and `bookings`. `days` is 1 to 42, 7 unless you send it; without `from` it starts today |
| `PATCH /diary` | Change the settings; send only the fields that change. The answer is the same as of `GET /diary`, and `assistants` says what became of the change: `updated`, `updating`, `failed`, `held` or `unchanged`, as in `PATCH /me/profile`, and a `note` in words. The assistants are told only when the diary goes on or off, or when `meet` changes while it is on; the times are looked up fresh on every call. `400` when no opening time is long enough for one appointment, when Cal.com has neither a page nor a key, or no event type yet, when the event type cannot be booked on the phone (the sentence says why), when Cal.com is chosen and the client has no e-mail address, or when the client's voice engine cannot look into a diary |
| `POST /diary/bookings` `{date, time, name, number, reason, force}` | Enter an appointment by hand. `number` and `reason` are optional. Answers `201` with `{ok, booking}` |
| `PATCH /diary/bookings/:ref` `{date, time, force}` | Move one. Answers `{ok, booking, note}`. `404` when it is not in the diary any more |
| `POST /diary/bookings/:ref/cancel` `{force}` | Cancel one: `{ok, booking, note}`. It stays in the list with `status` `cancelled`, and its time is free again. One that the assistant booked in Cal.com is cancelled there too. When Cal.com cannot be reached, nothing is cancelled and the answer is `400`. When it refuses, for example because the appointment is cancelled there already, the answer is `409` with the code `ASK` (below) |
| `POST /diary/blocks` `{from, to, start, end, note}` | Close a time: a holiday, a day off, a lunch. Without `to` it is one day, without `start` and `end` the whole day. Up to 60 days at once. Answers `201` with `{ok, block, affected}`; `affected` lists the appointments that are in that time. They stay as they are |
| `DELETE /diary/blocks/:id` | Open it again |
| `POST /diary/feed` | A new calendar address: `{ok, feedUrl}`. The one before stops working at once. Switching the diary off does not stop an address that was given out; this does |
| `PUT /diary/calcom` `{user}` | Set the business's public Cal.com page: its name (`your-name`) or its address (`cal.com/your-name`). No key is needed for a page that anybody can book on. The page is looked up first; `400` when it shows no event type. An empty `user` removes it. Answers `{ok, hasCalcomKey, calcomUser, on, calcomEventTypeId, eventTypes, note}`. The page and the key have to belong to one account: entering one of another account removes the other. When the event type chosen before is not in the new list, it is taken out and the diary is switched off; `on` and `note` say so |
| `PUT /diary/calcom` `{key}` | Or store the business's Cal.com API key. It is tried first, and never returned. Answers the same; each event type has `id`, `title` and `minutes`, and where it applies `ask` (questions of its form that are answered with what the caller said), `cannot` (why the assistant cannot book it) and `toConfirm` (you confirm each booking in Cal.com). An empty `key` removes it; `400` while the diary books with it and no page is set |
| `GET /diary/calcom` | `{ok, hasCalcomKey, calcomUser, eventTypes}` |

The settings:

| Field | What it holds | At first |
|---|---|---|
| `on` | `true` or `false` | `false` |
| `kind` | `own` or `calcom` | `own` |
| `week` | The opening times for appointments: `{"mon": [["10:00", "14:00"], ["17:00", "21:00"]], "sun": []}`, up to four a day. A day that is left out is closed, so send all days | Monday to Saturday 10:00 to 19:00 |
| `slotMinutes` | Length of one appointment, 5 to 240 | 30 |
| `capacity` | How many can run at the same time, 1 to 20 | 1 |
| `noticeMinutes` | The shortest notice, 0 to 10080 (a week) | 60 |
| `daysAhead` | How far ahead callers can book, 1 to 90 | 30 |
| `meet` | How the two sides meet: `visit` (the caller comes to you), `phone` (you ring the caller at that time) or `online` (a video meeting; your team sends the link) | `visit` |
| `calcomUser` | With `calcom`: the name of the public page. Set it with `PUT /diary/calcom`; `PATCH /diary` refuses a change of it | `null` |
| `calcomEventTypeId` | With `calcom`: the event type callers are booked into | `null` |

With `calcom`, the free times and the length come from Cal.com, and `week`, `slotMinutes` and `capacity` are not used for booking.

An appointment:

```json
{ "ref": "bk_3f9c1a2b4d5e6f70", "status": "booked", "number": "+919829012345", "name": "Meena", "reason": "check-up", "callId": "…", "engine": "bolna", "agentKey": "receptionist",
  "minutes": 30, "source": "call", "day": "2026-07-14", "time": "16:30", "start": "2026-07-14T11:00:00.000Z", "end": "2026-07-14T11:30:00.000Z", "createdAt": "2026-07-13T06:20:11.000Z" }
```

`source` is `call` or `hand`. One entered by hand has `by` (the key that was used) and no `callId`. A cancelled one has `cancelledAt`. `inCalcom: true` says that it is in the business's Cal.com as well, and `meetUrl` is the meeting link Cal.com made for it.

- **When something speaks against it.** Entering or moving an appointment outside the opening times, into a closed time, into the past or into a full time is answered `409` with `"code": "ASK"` and a sentence that says why. Send it again with `"force": true` to do it all the same; a cancellation then takes the appointment out here only. The assistant itself never books such a time.
- **What the assistant may book.** Up to three appointments on one call, and none for a number that already has five coming up. When the person changes their mind during the call, the new time stands and the earlier one is given back.
- **What it cannot do.** It does not see, change or cancel appointments that were made earlier. For a caller who wants that it takes a message and marks the call for a person.
- **Nobody tells the customer.** When you move or cancel an appointment, or close a time that has appointments in it, no call or message goes to the person. There are no automatic reminders for appointments either.
- **With Cal.com**, entering and moving by hand and closed times are refused (`400`): do that in Cal.com. `bookings` lists only what the assistant booked, and a change made in Cal.com is not read back. For the booking, the client's `email` on record is given to Cal.com, because callers give none; the confirmation goes there. Without a key, only what anybody could book on the public page can be booked.
- **The calendar address** (`feedUrl`) shows the diary in a calendar app that can subscribe to an address, such as Google Calendar. It needs no key, so whoever has it can read names, numbers and reasons. It holds the appointments from 30 days ago on and changes nothing; how often it is fetched is up to the app. Nothing is read from that calendar: a time blocked there is still free here.

### The monthly report

| | |
|---|---|
| `GET /report?month=2026-06` | What the assistant did in one month, without `month` in the running one: `{ok, report, sent, monthly}`. `400` for a month that has not started |
| `POST /report/send` `{month}` | Send it now, by WhatsApp to the business. Answers `{ok, state, note}`, or `{ok: false, state, error}` when it did not go out. Three a day for each client (`429`). `400` when there is no number for it, or no way to send is set up |

`report` has:

- `month`, `label` ("June 2026") and `running` (the month is not over);
- `answered` (incoming calls), `whileClosed` (how many of them came outside the opening hours; `null` when no hours are known: while the diary is on its opening times count, otherwise the hours line of the business facts, if it names every day that is open), `byHour` (24 numbers), `busiest` (the hour with the most calls, or `null`);
- `reached` (people reached on calls the assistant placed), `calls` (all of them together), `avgSeconds`, `minutes`, `byDay`, `outcomes`;
- `booked` (appointments booked on calls that month; `null` when the diary is off and there were none), `messages`, `dealtWith`, `waiting`, `hotLeads`, `doNotCall`, `rating`;
- `plan` (`{name, includedMinutes, trial, trialMinutes, billable}`; `trialMinutes` is what has been used of the whole free trial, and `null` otherwise) and `before`, the month before for comparison (`{month, label, days, calls, minutes, booked}`, with `days` as in `GET /stats`), or `null`.

`sent` says what became of this month's message: `{state, detail, at, to}`, or `null` when there was none yet. `state` is `sent`, `dry` (dry run), `failed`, `skipped` (no number, or no way to send), `nothing` (no calls in that month) or `sending`. `monthly` is `{on, to, ready}`: whether the client gets it by itself, the masked number it goes to (`"team"` for your own account), and whether a way to send is set up.

The report for the month before goes out by itself from the 1st, between 10 am and 8 pm India time, once for each client. A server that was down catches up until the 5th. It goes to every client that has a number (`noticePhone`, otherwise `phone`), also on trial or paused, unless `monthlyReport` is `false`; not to a closed account, not to a client that was added in the running month, and not when there were no calls. One that was sent by hand while the month was still running does not replace it. Your own account's report goes to your team as an alert. Afterwards your team is told who got one and who did not. `CLIENT_MESSAGE_URL` and the templates are described in `.env.example`.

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

- `csv`: the list as text. The columns may be separated by commas, semicolons or tabs (rows pasted from Excel or Google Sheets have tabs); the first row and the row under it decide, counting only what stands outside quotes: tabs when both rows hold the same number of them; otherwise semicolons when the first row has more of them than commas, and otherwise commas (a separator that the two rows do not hold equally often is set aside, unless none fits; a list that is a heading row and nothing else is read by tabs when that row has at least as many tabs as commas). A sheet pasted with a heading such as `Name, Surname` is therefore still read by its tabs, and a comma file with a tab left at the end of its heading row, or with semicolons inside one heading, is still read by its commas. The first row is the column names. One column holds the phone number; it can be called `Phone`, `Mobile`, `Mobile No`, `Contact Number`, `WhatsApp`, `Customer Mobile` and similar, or in Hindi `मोबाइल`, `फोन`, `नंबर`, `मोबाइल नंबर`, `फोन नंबर`. The other columns fill the blanks of the script, so name them as in the table above. Capitals, spaces and punctuation in a column name are ignored: `Due Date` is read as `due_date`. A column called `name`, `नाम` or `ग्राहक का नाम` is used as `customer_name`. A column called `consent_ref` or `permission` holds each person's consent reference.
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
- A refusal about the account (paused, minute limit used up, DLT details missing, assistant not set up), or no credit left at the voice service (`NO_CREDIT`), pauses the whole campaign. No contact is marked as tried. The campaign gets `pauseReason` and `pauseCode`, and the reseller's team is alerted. Start it again once the cause is put right.
- No answer, or a failed call, is retried after `retry_minutes` until `max_attempts` is used. "Call me later" is tried again about 20 hours later if an attempt is left.
- A dial that could not be confirmed counts as an attempt and is not tried again before the next day. Three of those in a row end that pass. When the engine's report of that call arrives after all, the contact takes the result of the real call and is not rung again for that attempt.
- Each contact and attempt is dialled by one pass only, also when two servers run the dialer. A claim left behind by a server that stopped is taken over after 30 minutes.

A contact's `status` is `queued`, `calling`, `retry`, `done`, `failed`, `blocked` or `cancelled`. A campaign's is `draft`, `running`, `paused`, `completed` or `cancelled`.

| | |
|---|---|
| `GET /campaigns` | All campaigns |
| `GET /campaigns/:id?limit=200` | One campaign with its progress (`stats`) and each contact's status. `limit` is the number of contacts listed, up to 5,000 |
| `POST /campaigns/:id/start` · `/pause` · `/cancel` | Control it. Cancelling marks the contacts still waiting as `cancelled` |

### Do not call, consent, privacy

All of them but the list need one full phone number in `number`; anything else is refused with `400`.

| | |
|---|---|
| `POST /optout` `{number, reason}` | Block a number for this client. The block has no end date unless the installation sets one |
| `GET /suppression?limit=200&offset=0&q=` | The client's do-not-call list: `{ ok, suppression, total }`. `limit` up to 2,000 |
| `POST /consent` `{number, ref, purpose, source, text}` | Record consent for sales calls. `ref` is required. `purpose` defaults to `marketing`, `source` to `api`. With `enquiry` in the `source` it lasts seven days (above) |
| `POST /privacy/export` `{number}` | Everything held about one number, as `{ ok, data }`. `data` has `calls`, `leads`, `consent`, `suppression`, `withdrawals`, `campaignContacts`, `bookings` (appointments, cancelled ones too), `dialSlots` (today's count of calls to the number), `undeliveredEvents` (events about the person that the client's own system has not taken yet) and `siteLeads` (website enquiries; only the reseller's own account has any) |
| `POST /privacy/erase` `{number}` | Erase it. `erased` counts what was removed: calls, lead, consent records, campaign rows, appointments, today's count of calls to the number, events still waiting to be sent, website enquiries, and lines with the number in the console's list of the last alerts. The do-not-call entry is kept, and so is the note that the person withdrew consent (`suppressionKept`, `withdrawalKept`). When the assistant had booked appointments of this person in Cal.com, the answer has `inCalcom` (how many) and a `note`: they have to be deleted there |

Both look for the number, so an appointment that was entered by hand without one is not found. Its name and reason are removed when the retention period is over.

A client key cannot take a number off the do-not-call list. The reseller can, with a written reason: `POST /api/admin/suppression/remove` (below).

### Invoices

`GET /invoices` returns the running month so far (`current`, a draft) and the issued invoices (`invoices`), each with a `url` that opens the printable invoice. The link is signed and works for 90 days (`INVOICE_LINK_DAYS`); ask for the list again to get a fresh one. When nothing is billed for the running month, `current` has `billable: false`, `total: 0` and `notBillable` with the reason; for the reseller's own account that is "This is your own account, so nothing is invoiced for it." A client key never receives the reseller's cost and margin figures, the notes written for whoever checks a draft (`warnings`, `setupNote`, `termsUntil`), or the payment provider's error text.

## Events sent to the client

Set the client's `webhookUrl` (a public https address). The service then sends a `POST` with JSON for each of these:

| `type` | When | What `data` holds |
|---|---|---|
| `call.completed` | After every call that connected and ended, also one on which the person asked not to be called (`optOut` is then `true`) | `callId`, `agent`, `agentLabel`, `direction`, `number`, `name`, `seconds`, `outcome`, `score`, `temperature`, `sentiment`, `needsHuman`, `followUp` (`{kind, reason}`, or `null` when nobody has to do anything), `isLead`, `rating`, `summary`, `extracted`, `recordingUrl`, `optOut`, `attempt`, `campaignId`, `given` (what the assistant was told for an outgoing call: the columns of the list, for example `invoice_no`, `amount`, `due_date`, `email`; `null` on an incoming call), `paymentLink` (after a payment reminder of the reseller's own account, when Razorpay is connected and nothing was in dispute; otherwise `null`). `transcript` only when the reseller has switched it on for this client (`webhookTranscript`) |
| `call.failed` | A call did not connect | `callId`, `agent`, `agentLabel`, `direction`, `number`, `reason` (for example `no-answer`), `attempt`, `campaignId`. In rare cases the same call is later reported as connected; `call.completed` then follows, and that one counts |
| `lead.updated` | A call added a lead or changed one. Wrong numbers and calls on which nobody spoke do neither | `number`, `name`, `source`, `score`, `temperature`, `outcome`, `summary`, `lastCallId`, `calls`, `createdAt`, `at` |
| `call.opt_out` | A person clearly asked not to be called again. Sent in addition to `call.completed` | `callId` and `number` |
| `booking.created` | An appointment was entered in the diary: by the assistant (sent once the call is over; when no report of the call arrives, about a quarter of an hour later) or by hand | `ref`, `date`, `time`, `start`, `end`, `minutes`, `name`, `number`, `reason`, `status`, `source` (`call` or `hand`), `callId`, `agent`, and `toConfirm: true` when somebody still has to accept it in Cal.com. When the time was changed during the call, only the final one is sent |
| `booking.moved` | An appointment was moved by hand | The same, with the new time, and `from` (`{date, time}`) |
| `booking.cancelled` | An appointment was cancelled by hand | The same, with `status` `cancelled` |
| `enquiry.created` | The form on the website was sent. Only for the reseller's own account | `enquiryId`, `name`, `number`, `business`, `vertical`, `plan`, `message`, `wantsCall` |
| `daily.summary` | Once a day from 7 pm India time, when there is anything to report. `dailySummary: false` turns it off. For the reseller's own account it goes to the team as an alert instead | `day`, `answered`, `notConnected`, `hotLeads`, `doNotCall`, `minutes`, `afterLastSummary` (the same counts for calls that came in after the summary of the day before, or `null`), `openCallbacks`, `oldest` (up to five that wait longest, with the number masked), `text`. An outgoing call that reached only a voicemail, or nobody who spoke, counts under `notConnected` |
| `test` | Somebody pressed **Send a test event** in the console | `message` |

```json
{
  "id": "evt_3f9c1a2b4d5e6f70", "type": "call.completed", "clientId": "demo-dental-care", "at": "2026-07-10T05:12:44.120Z",
  "data": {
    "callId": "…", "agent": "appointment", "agentLabel": "Appointment confirmation / reschedule", "direction": "outbound",
    "number": "+919829012345", "name": "Meena", "seconds": 48, "outcome": "confirmed", "score": 60, "temperature": "warm",
    "sentiment": "positive", "needsHuman": false, "followUp": null, "isLead": false, "rating": null, "summary": "…",
    "extracted": { "confirmed": true }, "recordingUrl": "https://voice.yourfirm.in/api/v1/calls/bolna/…/recording", "optOut": false, "attempt": 1, "campaignId": null, "given": { "customer_name": "Meena", "date": "14 July", "time": "4:30" }, "paymentLink": null,
    "consoleUrl": "https://voice.yourfirm.in/admin"
  }
}
```

Appointments, one example each. The `data` of the three is the same, except that `booking.moved` also says from where:

```json
{ "id": "evt_5a1b2c3d4e5f6071", "type": "booking.created", "clientId": "demo-dental-care", "at": "2026-07-13T06:22:40.512Z",
  "data": { "ref": "bk_3f9c1a2b4d5e6f70", "date": "2026-07-14", "time": "16:30", "start": "2026-07-14T11:00:00.000Z", "end": "2026-07-14T11:30:00.000Z", "minutes": 30,
    "name": "Meena", "number": "+919829012345", "reason": "check-up", "status": "booked", "source": "call", "callId": "…", "agent": "receptionist" } }
```

```json
{ "id": "evt_6b2c3d4e5f607182", "type": "booking.moved", "clientId": "demo-dental-care", "at": "2026-07-13T09:05:02.118Z",
  "data": { "ref": "bk_3f9c1a2b4d5e6f70", "date": "2026-07-15", "time": "10:00", "start": "2026-07-15T04:30:00.000Z", "end": "2026-07-15T05:00:00.000Z", "minutes": 30,
    "name": "Meena", "number": "+919829012345", "reason": "check-up", "status": "booked", "source": "call", "callId": "…", "agent": "receptionist",
    "from": { "date": "2026-07-14", "time": "16:30" } } }
```

```json
{ "id": "evt_7c3d4e5f60718293", "type": "booking.cancelled", "clientId": "demo-dental-care", "at": "2026-07-14T03:41:19.007Z",
  "data": { "ref": "bk_3f9c1a2b4d5e6f70", "date": "2026-07-15", "time": "10:00", "start": "2026-07-15T04:30:00.000Z", "end": "2026-07-15T05:00:00.000Z", "minutes": 30,
    "name": "Meena", "number": "+919829012345", "reason": "check-up", "status": "cancelled", "source": "call", "callId": "…", "agent": "receptionist" } }
```

- A call on which an appointment was booked sends `call.completed` (outcome `booked`) and one `booking.created` for each appointment. With Cal.com, only what the assistant booked, or what was cancelled here, sends an event.
- A call to the reception that gives a lead sends both `call.completed` and `lead.updated`. Create the lead in your software from one of them, not from both.
- A request to stop that was not clear blocks nothing and sends no `call.opt_out`; `needsHuman` of its `call.completed` is `true`, as it is for a request about personal data.
- An event with `"practice": true` in its `data` comes from a practice call. Do not count it as a customer.
- Ignore a `type` you do not know. New ones may be added.
- The events about calls that connected or did not, about leads and about enquiries also carry `consoleUrl`. It leads to the reseller's console; a client key does not sign in there.
- `recordingUrl` opens only with an API key (`x-api-key`), like every address under `/api/v1`. It is `null` when there is no recording.
- Events are sent in a dry run (`DRY_RUN=true`) too.

**When an event does not arrive.** Answer with any `2xx` within five seconds and do your own work afterwards. If you answer `429` or `5xx`, or cannot be reached, the service tries twice more straight away. If that fails, or you give any other answer, the event is kept and tried again after about 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours: six times in all, over about 15 hours. Then it is given up, and the reseller's team is told, at most once a day for each client. An answer of `410` ends it at once. Redirects are not followed. Every try has the same `id` and the same body, signed with the secret that is in force at that moment. The reseller sees the latest events in the console and can send one again by hand; what was in an event is deleted once it has arrived.

**Check every event before you trust it.** The header `X-TCC-Signature` is `sha256=` followed by the HMAC-SHA256 of the raw body, in hexadecimal, with the client's event signing secret as the key. A receiver in Node that checks the signature and drops a repeat:

```js
import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
const seen = new Set(); // ids already handled; keep them in your database, or a restart forgets them
http.createServer(async (req, res) => {
  let raw = Buffer.alloc(0); for await (const part of req) raw = Buffer.concat([raw, part]);
  const want = Buffer.from('sha256=' + createHmac('sha256', process.env.EVENT_SECRET).update(raw).digest('hex'));
  const sent = Buffer.from(req.headers['x-tcc-signature'] || '');
  if (sent.length !== want.length || !timingSafeEqual(sent, want)) return res.writeHead(401).end();
  const event = JSON.parse(raw), repeat = seen.has(event.id); seen.add(event.id); res.writeHead(200).end(); // answer within five seconds
  if (!repeat && event.type === 'lead.updated') console.log(event.data.name, event.data.number); // your own work comes here
}).listen(process.env.PORT);
```

Put it behind https: the service sends only to a public https address. For n8n, see [DEPLOY.md](DEPLOY.md#connecting-n8n).

## Admin API: `/api/admin`

| | |
|---|---|
| `GET /overview?month=` | Revenue, profit, calls to follow up (`followUps`), per-client usage. `notices` lists what needs putting right before it causes harm: an invoice counter that is missing or behind, a seller GSTIN that is missing or not valid, every month whose invoices are still waiting for the month-end run (whichever `month` is asked for) with the sentence for each client GSTIN that holds one back, do-not-call requests set to expire, an AI model that the voice engine is about to switch off (`gpt-4.1-mini`), a voice engine whose AI does not say whether people want no more calls. Each client row has `assistantsNeedUpdate` and `gstinWarning` (a sentence, or `null`). In `totals`, `calls` and `minutes` are the billable ones, as on the invoices; `callsLogged` and `minutesLogged` are the whole call log, your own account included; `today` and `before` are as in `GET /api/v1/stats`, for all clients and your own account together |
| `GET /catalog` | Trades, assistants with their blanks, plans, engine status, and the voices a client can choose from (`voices`, each `{id, name, gender, suits}`). `fixedVoice` is the voice set for the whole installation (`BOLNA_VOICE_ID`), or `null` |
| `GET /clients` · `POST /clients` · `GET /clients/:id` · `PATCH /clients/:id` | Manage clients. Creating one returns its `apiKey` and `eventSecret` once and sets up its assistants |
| `POST /clients/:id/provision` | Create or update the client's assistants on its engine. Each entry of `results` has `action`: `created`, `updated`, `unchanged`, `error` (with `error`), or `held` (dry run is on and this assistant exists on the voice engine, so the change was not sent) |
| `POST /clients/:id/resume` | Resume a paused account: it goes back to what it was when it was paused. Answers `{ok, client, resumedTo, note}` with `resumedTo` `trial` or `active`. `400` when the account is not paused, `404` for an unknown id. (`PATCH` with `{"status": "active"}` makes it a paying client from today instead) |
| `POST /clients/:id/rotate-key` | New API key |
| `POST /clients/:id/rotate-event-secret` | New signing secret for the client's events: `{ok, eventSecret, note}`. Shown once. Every event from then on is signed with it, also those still waiting |
| `POST /clients/:id/events/test` | Send one `test` event now: `{ok, delivered, status, eventId, note}`. `note` says in words what the receiver answered. It is not tried again and not listed. `400` when the client has no `webhookUrl` |
| `GET /clients/:id/deliveries` | The latest 50 events: `{ok, deliveries}`, each with `eventId`, `type`, `status` (`waiting`, `delivered` or `given_up`), `tries`, `at`, `lastAt`, `nextAt`, `code` (the answer), `result` and `canResend`. Never what was in them |
| `POST /clients/:id/deliveries/:eventId/resend` | Send one again now: `{ok, delivered, status, note}`. It does not use up one of the six tries. `400` when it has already arrived, is being sent at this moment, or no address is set; `404` when there is no such event |
| `GET /phone-numbers` · `POST /clients/:id/phone` · `DELETE /clients/:id/phone` | The numbers of your Bolna account, and which client's receptionist answers which (below) |
| `POST /clients/:id/whatsapp-calls` · `DELETE /clients/:id/whatsapp-calls` | Which client's receptionist answers WhatsApp calls to which number (below) |
| `PUT /clients/:id/secrets` `{"interaktKey": "…"}` | Store the client's own WhatsApp (Interakt) key, for messages to its own customers after a call. Never returned. The names of its approved templates go into the client itself: `PATCH /clients/:id` with `{"whatsapp": {"templates": {"welcome": "…", "payment": "…", "gst": "…"}}}`. Each template has one blank, the customer's name. Without the key or the name nothing is sent ([CLIENT-ONBOARDING.md](CLIENT-ONBOARDING.md#6-hand-over)). (The Cal.com key is stored with `PUT /api/v1/diary/calcom`) |
| `GET /calls?clientId=&q=&status=&outcome=&direction=&followUp=&limit=&offset=` · `GET /campaigns` | Across all clients. The calls come with `total`; `limit` is 100 unless you send one, up to 500 |
| `POST /downloads` `{what, rows}` | As in the client API, for a list across all clients |
| `GET /invoices?month=` | The month's register: issued invoices and a draft for each client still to be invoiced, with margin. `billed` = `issuedTotal` + `draftTotal`. A draft may carry `warnings` to read before issuing (among them the sentence about a client GSTIN that cannot be right), `setupNote` (which invoice the one-time setup fee goes on) and `termsUntil` (the month is billed with the plan, prices, GSTIN and state the client had until that date). `notices` holds the same sentences about issuing as the overview's (invoice counter, seller GSTIN, months still waiting), without the one about do-not-call requests. `unusedNumbers` lists the invoice numbers taken for that month and never put on an invoice: `[{number, clientId, client, month, why, at}]` |
| `POST /invoices/finalize` `{month, client_id?, force?}` | Issue numbered invoices (below) |
| `POST /invoices/:clientId/:month/paid` `{ref, method}` | Mark paid by hand. `404` if that invoice has not been issued |
| `POST /suppression/remove` `{client_id, number, reason}` | Take a number off a client's do-not-call list (below). Admin key only |
| `GET /site-leads` | Enquiries from the website form: the latest 200, and `total` |
| `GET /audit?action=&limit=&offset=` | Activity log, newest first, with `total`. `action` narrows it to one kind of entry, for example `call.place`, or `invoice.number_unused` for the invoice numbers that were taken and not used (`target` is the number, `detail` is `{clientId, client, month, why}`) |
| `GET /setup` | The set-up checklist of the console: `{ok, items, done, total, open, account, checkedAt}`. Each item has `key`, `title`, `state` (`done`, `todo`, `optional`, or `waiting` when an earlier step has to come first), `detail`, `how` and `who` (`you`, or `us` for something that needs access to the server) |
| `POST /alerts/test` | Send a test alert on every channel that is set up, in a dry run too: `{ok, channels}`, each with `channel`, `label`, `delivered` and `error`. `ok` is false when one of them failed. `400` when no channel is set up. Six a minute |
| `POST /scheduler/run` | One pass of the dialer and housekeeping now. Answers `{ok: true, skipped: "busy"}` when a pass is already under way. When the pass included the hourly month-end run, `invoiced` and `invoiceFailures` are sums over every month it went through, and `invoiceMonthsOpen` lists the months still open afterwards. When it went through the monthly reports, `reports` is the number of clients it looked at |
| `GET /metrics` | Prometheus counters (at the root, not under `/api/admin`). Rate limited like the rest |

Create a client:

```bash
curl -X POST https://<host>/api/admin/clients -H "x-api-key: <admin key>" -H "content-type: application/json" -d '{
  "name": "Demo Dental Care", "vertical": "clinic", "tier": "growth", "status": "trial",
  "gstin": "08ABCDE1234F1Z0", "contact": "Dr Sharma", "phone": "9829012345",
  "profile": { "hours": "Mon to Sat, 10 am to 8 pm", "city": "Jaipur", "services": ["Root canal", "Braces", "Cleaning"] }
}'
```

`vertical`: `real_estate`, `transport`, `clinic`, `education`, `solar`, `automobile`, `hospitality`, `ca_tax`, `ecommerce`, `manufacturing`, `home_services`, `recruitment`, `travel`, `nbfc`, `salon_fitness`, `insurance`. `tier`: `reception`, `growth`, `scale`. `status`: `trial`, `active`, `paused`, `churned`. `engine`: `bolna` or `elevenlabs`.

What `POST /clients` and `PATCH /clients/:id` check:

- `gstin` must be a real GSTIN: 15 characters, a GST state code, and its built-in check character. The state is taken from it.
- `stateCode` (two digits, for example `"27"`) is for a client without a GSTIN. Sent with a GSTIN, it must agree with it.
- `phone` and `fromNumber` must be phone numbers the service can use.
- `salesNumber` is the number that sales calls go out from, and only they. It must be of the 140 series (`+91140…`). Without one they go out from `fromNumber`.
- `dlt` is `{"entityId": "…", "promoHeader": "…", "declaredOn": "2026-12-28"}`: the client's DLT registration, its 140-series header, and the day its automated calls were declared to the telecom company. It is stored as a whole: send all three.
- `monthlyOverride`, `overageOverride` and `minuteCap` are numbers, 0 or more, or `null` to remove them.
- `setupBilledMonth` is a month, `"2026-07"`, or `null`.
- `callWindow` is `{"start": 10, "end": 19}`: whole hours that overlap the hours calls are allowed for the client's trade.
- `webhookUrl` must be a public https address.
- `webhookTranscript` (`true` or `false`, off by default) adds what was said to the `call.completed` events. Only you can set it.
- `alertOn`, `dailySummary`, `noticePhone`, `callNotice`, `bookingNotice` and `monthlyReport` as in `PATCH /me/alerts`.
- `diary` takes the settings of `PATCH /diary`, or `null` to remove them; the calendar address that was given out does not come back. Switching a diary on or off here tells the assistants too.
- The number calls are handed over to (`profile.transferPhone`) must not be the number the assistant itself answers.

The client record carries `createdAt`, `activatedAt` (the first time it became a paying client) and `churnedAt`. `GET /clients`, `GET /clients/:id` and the answer to a `PATCH` carry `gstinWarning` on a client whose saved GSTIN cannot be right (see "A client GSTIN that cannot be right" below); it is absent otherwise.

**What a `PATCH` does to the assistants.** A `PATCH` that changes what the assistants say (the name they use, `vertical`, `engine`, `profile`, `callWindow`, the list of assistants, the diary going on or off, or its `meet` while it is on), any change of `tier`, and any `PATCH` to an account still marked `assistantsNeedUpdate` is sent to the voice engine by the save itself, exactly as a save in the portal is. The answer has `assistants`: `updated`, `updating` (the engine did not answer within about eight seconds; the update carries on), `failed`, `partly` (the new details are on the engine; only the questions its AI answers after each call could not be set up), `held` (dry run is on, and an assistant that exists on the voice engine was not sent the change) or `unchanged` (nothing that is spoken changed, so nothing was sent). `assistantsNeedUpdate: true` is there after `failed`, `partly` and `held`; the account is then marked, and `assistantsNeedUpdateWhy` on the client says `questions` after `partly`, `version` when the service was updated since the assistants were set up, and is empty otherwise. After `failed` your team is alerted, and `POST /clients/:id/provision` is the way to try again. After `held` nobody is alerted; the next save, or `POST /clients/:id/provision`, sends the change once dry run is off (in dry run that request answers `action: "held"` for each such assistant). `note` is there whenever something was sent or held back:

- "Saved. The assistants have been updated: calls from now on use the new details."
- "Saved. The assistants are being updated now, and calls will use the new details within a few minutes. If the update does not go through, the account is marked and the team is told."
- "Saved. The assistants could not be updated just now, so calls still use the earlier details. The account is marked and the team has been told. Choose "Update assistants" to try again."
- "Saved. The assistants have been updated: calls from now on use the new details. Only the questions the voice engine's AI answers after each call could not be set up, so a request not to be called again is looked for by rules only. The account is marked and the team has been told. Choose "Update assistants" to try again."
- "Saved. This is a dry run (DRY_RUN is on), so nothing was sent to the voice engine and the assistants there still use the earlier details. The account is marked: the assistants are updated with the next save once dry run is off, or when you choose "Update assistants" then."

**Phone numbers.** You buy a number, or connect your own, in the Bolna dashboard; these three requests decide which client's receptionist answers it.

- `GET /phone-numbers` answers `{ok, numbers, whatsapp}`. Each has `id`, `number`, `provider`, `price`, `renewsAt`, `client` (`{id, name}`, or `null`) and `inUse` (another assistant in your Bolna account answers it).
- `POST /clients/:id/phone` with `{"numberId": "…"}` connects one: the receptionist answers it from then on, and calls to the client's customers go out from it. The answer is `{ok, connected, number, note, client}`. A client has one number at a time.
- `DELETE /clients/:id/phone` disconnects it. Nobody answers the number then. It stays in your Bolna account and is still charged there.
- `400`: no `numberId`, a client on another voice engine, a closed account, a phone company other than Plivo, Vobiz, Exotel or Twilio, or the number the client hands calls over to. `404`: no such client or number, or no number to disconnect. `409`: another client has the number, this client already has one, or it has no receptionist on Bolna yet. `502`: Bolna did not accept it, or could not be reached.
- **WhatsApp calls.** `whatsapp` lists the WhatsApp Business numbers that were connected in the Bolna dashboard, each with `id`, `number`, `state` (`created`, `calling_enabled`, `live` or `error`), `problem`, `client` and `inUse`. `POST /clients/:id/whatsapp-calls` with `{"numberId": "…"}` lets the client's receptionist answer calls to one; `DELETE` ends that. Messages to the number are not affected. A line that is given or taken away in the Bolna dashboard is noticed within the hour. When the numbers could not be read, `whatsappProblem` says why.
- In a dry run nothing is sent to Bolna: the list is empty, no number is connected or disconnected, and the answer has `dryRun: true` and a `note` that says so.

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

During a call, the assistants on Bolna use `POST /tools/:clientId/:agentKey/free-times` and `POST /tools/:clientId/:agentKey/book` to look into the diary and to book. These two are only for the voice engine: each assistant has a key of its own, and your software should use `/api/v1/diary` instead.

## Backup

`GET /backup` hands out one encrypted file with everything in storage. It has a token of its own; the admin key does not open it. [DEPLOY.md](DEPLOY.md#backups) says how to switch it on, fetch the file every night and put it back.

```bash
curl -fsS -H "Authorization: Bearer <backup token>" -o voice.tccbackup https://<host>/backup
```

The answer is the file (`application/octet-stream`, named `tcc-voice-YYYYMMDD-HHMM.tccbackup`, UTC). `HEAD` checks the token without making a backup. Refusals are JSON: `401` for a missing or wrong token (only the `Authorization` header is read, never the address), `409` while another backup is being downloaded, `429` after six requests in a minute from one address, `503` when `BACKUP_KEY` is not set or is shorter than 32 characters. A download that takes nothing for 60 seconds is broken off.

## Public

| | |
|---|---|
| `GET /health` | The process is up. Does not touch storage |
| `GET /ready` | `200` when storage can be reached, `503` when it cannot. With file storage that includes a disk that has refused a save (full, read-only) and still refuses |
| `GET /demo/:trade` | A link to send to somebody of one trade: leads to the website, open on that trade at "Talk to it now". `:trade` is a `vertical` with `-` for `_`, for example `/demo/real-estate`; an unknown one leads to the website as it is |
| `GET /api/public/catalog` | Plans, trades and sample lines for the website. `line` holds the numbers of your own receptionist (`{phone, whatsapp}`) when `SITE_SHOW_LINE=true`, otherwise `null` |
| `GET /api/example/…` | The example portal: every reading request of the client API with made-up records of a dental clinic, without a key. Changes are refused with `403` and the code `EXAMPLE`; only `practice/reply` and `practice/finish` work, up to 10 a minute for each address. The assistant gives 24 answers a day to one address, 150 for one kind of business and 300 in all. Beyond it the answer is `429` with the code `PRACTICE_LIMIT`, or `PRACTICE_LIMIT_TRADE` when another kind of business still answers. `?trade=ca_tax`, or the key of another trade, asks the example of that trade instead. The records are kept apart from every real account, and nothing done here reaches a voice engine, a phone or a message service. Off with `SITE_EXAMPLE=false` |
| `POST /api/public/lead` `{name, phone, business, vertical, plan, message, consent: true, callMe}` | Website enquiry. Answers `201` with `{ok, id, calling, message}`. `consent` must be `true`; the consent is recorded for your own account and allows sales calls for seven days. The enquiry is also sent as the event `enquiry.created` when your own account has a `webhookUrl`. `callMe: true` asks for a demo call from your own account's lead follow-up assistant. It is made only when `SITE_DEMO_CALLS=true`, to an Indian mobile, once per number per day, within a daily limit and the calling rules; otherwise `calling` is false and `message` says the team will call; outside the calling hours the answer also has `hours` (`{start, end}`). Five requests a minute per address, thirty a minute in all, and a daily limit for all visitors |
| `GET /invoice/:clientId/:month?t=<token>` | A printable invoice, by signed link. `404` when the link is wrong or expired, or when there is nothing to bill for that month |
| `GET /diary/:clientId/<token>.ics` | The diary for a calendar app, by private address (`feedUrl` of `GET /api/v1/diary`). `404` when the address was replaced. Sixty requests a minute per address |

## Older endpoints

`POST /calls/outbound`, `POST /optout`, `GET /billing` and `GET /billing/:clientId` from version 1 still work with the same header and bodies, and now answer with `ok` like every other endpoint. `/calls/outbound` and `/optout` take a client key, or the admin key with `client_id` in the body; with the admin key and no `client_id` the request is for your own account (`tcc`). With a client key, leave `client_id` out: another client's id is refused (`403`). `/billing` needs the admin key.

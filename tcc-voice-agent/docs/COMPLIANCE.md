# Compliance: what the system enforces, and what stays with you

This is an operating guide, not legal advice. Rules change; have counsel confirm the current position before you sign your first client, and again each year.

## The short version

| Rule | Source | How the system handles it |
|---|---|---|
| Say it is an AI, and that the call may be recorded | Good practice; consent basis under DPDP | Fixed in the first sentence of every assistant. Cannot be edited out from the console or portal. |
| No commercial calls at night | TRAI commercial-communication rules; industry practice of 9 am to 9 pm | Outgoing calls are refused outside 9:00 to 21:00 India time. A trade or client can only be narrower. |
| Loan recovery calls only 8 am to 7 pm | RBI directions on recovery agents and Fair Practices Code | The NBFC trade is fixed to 8:00 to 19:00. |
| Do not disclose a debt to a third party | RBI Fair Practices Code; privacy | Payment and EMI reminders first confirm who is speaking, and say nothing about money until they do. |
| Honour "do not call me" | TRAI; DPDP right to withdraw consent | Detected in what the **customer** says. The number is blocked for that client for 90 days, starting when the call ends. Recorded consent for that number is withdrawn at the same moment. |
| Sales calls need consent | TRAI; DPDP | A promotional call is refused unless consent is on record for that number or a consent reference is supplied. |
| Sales callers must be registered | TRAI DLT framework | A promotional call is refused unless the client's DLT entity ID and 140-series header are on file. On by default in production. |
| Do not pester | Good practice | At most three calls to one number in a day, across all campaigns. Campaign retries are spaced out and capped. |
| Keep personal data only as long as needed | DPDP Act 2023 | Transcripts, recording links and captured details are erased after 90 days (`RETENTION_DAYS`). Usage totals and invoices are kept. |
| Let a person see or erase their data | DPDP Act 2023 | `POST /api/v1/privacy/export` and `/privacy/erase`, by phone number. Erasing keeps the do-not-call entry so the person is not called again. |
| Keep a record of who did what | Audit | Every change in the console and API is written to the activity log with who, what and when. |

## Two kinds of call

**Service calls** go to a client's own customers about something they already have: an appointment, a delivery, a due date, a payment, feedback. They need the calling-hours rule, the do-not-call list and the daily cap. They do not need DLT or fresh consent.

**Sales calls** offer something new: lead follow-up, win-back of old leads, abandoned cart. They need everything above **and** recorded consent **and** the client's DLT registration.

Each assistant is marked as one or the other in `src/verticals/index.js`. You cannot reclassify a sales assistant as service from the console.

## Consent

Record consent when you collect it, with a reference you can produce later (a form submission id, a signed order form number):

```bash
curl -X POST https://<host>/api/v1/consent -H "x-api-key: <client key>" -H "content-type: application/json" \
  -d '{"number":"9829012345","purpose":"marketing","source":"website_form","ref":"form-2026-07-0142","text":"I agree to be called about offers."}'
```

The website enquiry form on `/` does this itself: the box must be ticked, and the exact words shown are stored with the time and IP address.

Consent is per client and per number. It ends the moment the person says "do not call me" on any call.

## DLT and Do Not Disturb

- Each client that makes sales calls registers **itself** as a principal entity on a telecom operator's DLT portal. You do not register on their behalf, and you do not lend your registration.
- Your telephony provider will tell you which number series to use for promotional and for service calls. Follow it; the system records the header you enter but cannot check it against the operator.
- An optional DND scrub service can be connected (`DND_SCRUB_URL`). When it is connected and unreachable, sales calls are held rather than sent unchecked.

## Data protection (DPDP Act 2023)

Your client decides why its customers are called, so the client is the **data fiduciary**. You run the system for them, so you are the **data processor**. In practice:

- Sign a data-processing annex with every client. One is included in the [service agreement template](legal/SERVICE-AGREEMENT-TEMPLATE.md).
- Process a client's data only for that client. The system keeps every record under its client and an API key can read only its own.
- Tell the client within the agreed time if you learn of a breach. The activity log and call log give you the facts to report.
- The DPDP Rules are being brought into force in stages. Check which obligations apply on the date you sign.

Sub-processors you rely on, to list in your agreement: the voice engine (Bolna or ElevenLabs), the telephony provider, the speech and language-model providers they use, your hosting provider, and WhatsApp/CRM providers if you turn those on.

## Recordings

Recording links come from the voice engine and are stored with the call until the retention period ends. The system does not copy the audio. Set the engine's own retention to match yours.

## What the system does not do

- It does not check a DLT entity ID with the operator.
- It does not scrub the national DND register unless you connect a scrub service.
- It does not give legal, tax or medical advice on calls: every trade's script forbids it and hands those questions to a person.
- It does not decide whether a campaign is a good idea. Refusing a call is the software's job; choosing whom to call is yours and your client's.

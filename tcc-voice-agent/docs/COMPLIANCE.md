# Compliance: what the software does, and what stays with you

This is an operating guide, not legal advice. It describes what the software does. Whether that is enough for your calls, your clients and your state is a question for your own advocate. The rules for telephone calls and personal data change; have an advocate confirm the current position before you sign your first client, and again each year.

Where the software has a rule built in (calling hours, DLT, Do Not Disturb, consent, retention), that rule is one reading of the requirements, chosen by the people who wrote the software. It is not a ruling on what the law requires of you.

## The short version

| Subject | What the software does | Ask your advocate |
|---|---|---|
| Saying it is an AI, and that the call may be recorded | Both are in the opening line of every assistant. The line cannot be edited from the console or the portal. | Whether this wording is sufficient notice for your calls. |
| Calling hours | Outgoing calls are refused outside 9:00 to 21:00 India time (`CALL_WINDOW_START`, `CALL_WINDOW_END`). A trade or a client can only be narrower: the hours that apply to a call are the narrowest of the installation's, the trade's and the client's own. | Which hours apply to each kind of call you make. |
| Calling hours for lenders | For a client in the loans trade (NBFC) the hours end at 19:00, for every outgoing call of that client. They start at 8:00 or at the installation's start, whichever is later; with the default settings that is 9:00 to 19:00. | Which hours apply to recovery and reminder calls for that lender. |
| Not telling a third party about a debt | The payment-reminder and EMI-reminder scripts tell the assistant to confirm who is speaking before it mentions money, and to end the call without details if it is someone else. | Whether a reminder by an automated voice suits that client at all. |
| "Do not call me" | Looked for on every call, sales or service: in what the **customer** said (English, Hindi and Hinglish; Hindi in either script), in the assistant's own promise that the number will not be called again, and in the voice engine's own opt-out field. A clear request blocks the number for that client as soon as the call's result arrives. The block has no end date. Consent recorded for that number is withdrawn at the same moment. A request that is not clear blocks nothing and is put before a person (see "Do not call"). | How long a request must be honoured, and whether it should cover more than one client. |
| Consent for sales calls | A sales call is refused unless sales consent is on record for that number, or a consent reference is sent with the call. | What counts as valid consent, and what record of it you must keep. |
| Registration of sales callers (DLT) | A sales call is refused unless the client's DLT entity ID **and** 140-series header are both on file. On by default in production (`REQUIRE_DLT_FOR_PROMO`). | Which registrations and number series your clients need. |
| Do Not Disturb register | Checked only if you connect a scrub service (`DND_SCRUB_URL`). See below. | Whether you must scrub, and against what. |
| Repeated calls | At most three calls to one number in a day, for one client, across all its campaigns (`MAX_CALLS_PER_NUMBER_PER_DAY`). Campaign retries are spaced out and capped. | Whether a lower limit applies to you. |
| Keeping personal data only as long as needed | After 90 days (`RETENTION_DAYS`) the words of a call are erased. See "What is erased, and what is kept". | How long each kind of record may or must be kept. |
| A person's request to see or erase their data | `POST /api/v1/privacy/export` and `/privacy/erase`, by phone number; in the portal under **Do not call**. A person does this, on request. When someone asks on a call what is held about them, or asks for their data to be deleted, the call is put on the list of calls to follow up as **Data request** and your team gets one alert. Nothing is sent or erased automatically. | How quickly you must respond, and who answers the person. |
| A record of who did what | An activity log. See "The activity log" for what it covers. | Whether you need more than this. |

The scripts are instructions to an automated voice. It will sometimes mishear or say something other than what it was told. Listen to calls and read transcripts, especially in a client's first weeks.

## Two kinds of call

**Service calls** go to a client's own customers about something they already have: an appointment, a delivery, a due date, a payment, feedback. The software applies the calling hours, the do-not-call list, the daily limit and the minute limit to them. It does not ask for DLT details or consent.

**Sales calls** offer something new: lead follow-up, win-back of old leads, abandoned cart. The software applies everything above **and** asks for recorded consent **and** the client's DLT details, and uses the DND scrub service if one is connected.

Each assistant is marked as one or the other in `src/verticals/index.js`, and the mark cannot be changed from the console. Whether a particular call is a "service" or a "promotional" call in law depends on what is said and to whom. The follow-up and recall reminder, for example, is marked as a service call although it offers to book an appointment. Ask your advocate which of the assistants you use count as which, and before you use a service assistant for anything that sells.

## Do not call

- A number is added to a client's do-not-call list when the person clearly says so on a call, when the assistant promises them that their number will not be called again, when the voice engine reports an opt-out, or when someone adds it by hand (portal > **Do not call** > **Block number**; console > the client's page > **Do not call** > **Block a number**; or `POST /api/v1/optout`).
- Each thing the person says is read one of three ways. A clear request ("do not call me again", "call mat kiya karo", "mera number hata do") blocks the number. "Do not call on this number, call my other number" blocks this number; the other number is not added anywhere by the software. An everyday sentence, a question, "call me later", "not interested right now" or "don't bother, I will collect it" blocks nothing; nor does a borrower asking about loan interest ("interest nahi lagega na?"), a sentence about what to call something ("don't call me a defaulter", "don't call it late") or about the speaker's own calls ("I don't call customers on Sunday"). A request is read the same whether it comes with "now" or "today" ("from today don't call me", "abhi bol diya na, call mat karo"), with a tag at the end ("not interested, okay?", "call mat karo, samjhe?"), as a wish ("ab mujhe call na aaye") or about everybody ("nobody should call me again").
- The assistant's sentence counts only as its own promise, about this person or number, with nothing attached. "We will not call you again" and "Aapka number hata diya gaya hai, ab call nahi aayega" block the number. A promise with a condition ("if you pay today, we will not call you again"), with a time limit ("we will not call you again this week", "…until the 15th"), about somebody else ("the doctor will not call you again", "our delivery partner will not call you again"), asked as a question ("shall we stop calling you?") or said to be something it cannot promise blocks nothing. A sentence that holds a promise together with words the rules do not know, or that says it in another way ("your number has been removed", "hum call karna band kar denge", "you won't hear from us again"), is put before a person instead of blocking the number.
- Who said what is read from the labels in the transcript the voice engine sends: assistant/user, Agent/Customer, bot/human or AI/Caller. In a transcript without such labels every line is read as the customer's.
- A request that may be an opt-out, or that limits when or whom to call, blocks nothing. That covers a limit on hours or days ("do not call me on Sundays", "raat ko call mat karna"), a pause ("don't call me for two days", "do not call me till the 10th", "is mahine call mat karna"), one kind of call or one subject while the rest is welcome ("don't call me for offers, only for my appointments", "video call mat karna, normal call karo"), a "stop" that is about something else and comes with a request to carry on ("band karo ye bakwas, amount batao"), a question about stopping ("kya aap call karna band karoge?"), how the person wants to be addressed when more follows ("don't call me beta, I am older than you"), calls about somebody else's phone ("mere papa ko call mat karna"), an old or wrong number to be replaced by a new one ("galat number hata do, sahi number yeh hai"), a question such as "kitni baar call karoge", and a "no" beside a word for calling that no rule could read either way. The call is listed under **Calls to follow up** as **Check the call**, your team gets one alert, and a campaign does not ring that contact again by itself. A person listens and, if the caller wants no more calls, adds the number by hand. The software does not keep a limit on hours or days for you: until a person acts, the number can still be called in calling hours by another campaign or by hand, and the list entry says so.
- From then on every outgoing call to that number for that client is refused, service calls included.
- The entry does not expire. `OPTOUT_SUPPRESSION_DAYS` set to a positive number gives every entry an end date that many days after the request; it is off by default. While it is set, the service says so when it starts, `doctor` shows "Do-not-call requests are kept for good" as failed, and the console overview carries a notice. Check the `.env` of an installation set up from an older example: it may still carry `OPTOUT_SUPPRESSION_DAYS=90`. Entries made by earlier versions, which showed a 90-day end date, are treated the same way as new ones. An entry that ends this way ends the block only: the record that the person withdrew consent stays (for an entry of an earlier version it is written at that moment, dated the day of the request), so a sales call to that number still needs fresh consent.
- Three things look for an opt-out, one behind the other, so that one can catch what another misses. First the voice engine's own AI is asked after every call whether the person asked not to be called again, in any language and any wording: a "yes" blocks the number, a "yes" it is itself in doubt about or an "unsure" puts the call before a person, and a "no" decides nothing. Then the person's words are read by the rules described above, whatever the engine answered. (One exception: when the engine's AI is unsure because it heard a limit, and the words hold nothing final such as "again", "never" or "stop calling", a person decides instead of the rules.) Last, a refusal of calls that no rule recognises is put before a person rather than dropped.
- Taking consent back ("I withdraw my consent", "main apni sehmati wapas leta hoon") is read as a request to stop. Asked as a question or tied to one thing ("I withdraw my consent for recording"), it is put before a person.
- None of this is perfect. Measured on 390 made-up sentences that nobody had tuned for, in Hindi, Hinglish, English and some regional languages, with a small AI model standing in for the engine's: of 100 people who refused further calls in their own words, the rules alone blocked or put before a person 86, and the AI's answer and the rules together all 100; of 50 who made it plain without saying it ("let us live in peace"), 18 and 48. None of 200 everyday replies was blocked, and 8 were put before a person. Of 40 people who ruled out only certain times or subjects, 24 were put before a person, 7 went unnoticed and 9 were blocked for good although they had not asked for that. The rule was changed because of those 9, and on the same sentences they now go to a person (33, 7 and 0); that last result is therefore not a fresh measurement. These were single sentences written for the test, not real calls, and the engine's own model may do better or worse. So listen to a sample of real calls in the first weeks, look at the calls to follow up every day, and heed the notice in the console's **Overview** when the engine's AI does not answer: from then on only the rules are left. If a customer tells your client "stop calling" by any other route, add the number by hand.
- Only you can take a number off a client's list: console > the client's page > **Do not call** > **Remove from do-not-call list**, or `POST /api/admin/suppression/remove`. You must write the reason (at least a few words); it goes in the activity log before the number is removed. The client cannot do this from the portal or with its key. Think before you do: the person asked not to be called.
- Removing a number does not bring sales calls back. The record that the person withdrew consent is always kept (for an entry made by an earlier version, which had no such record, it is written before the entry is removed), so a sales call still needs consent recorded after the request. A number that is also on the list covering every client stays blocked, and the answer says so.

## Consent

Record consent when you collect it, with a reference you can produce later (a form submission id, a signed order form number):

```bash
curl -X POST https://<host>/api/v1/consent -H "x-api-key: <client key>" -H "content-type: application/json" \
  -d '{"number":"9829012345","purpose":"marketing","source":"website_form","ref":"form-2026-07-0142","text":"I agree to be called about offers."}'
```

- Only consent given for sales unlocks a sales call: purpose `marketing`, `promotional` or `sales`. Consent recorded for a service purpose does not.
- A consent reference sent with a sales call is taken on trust and stored on the consent record once the call is on its way. The software cannot check that the reference is genuine. That stays with the client.
- The website enquiry form on `/` records consent itself: the box must be ticked, and the exact words shown are stored with the time and the visitor's address.
- Consent is per client and per number. It ends the moment the person asks not to be called. After that, a consent reference alone is not accepted; consent must be recorded afresh.
- Consent records are kept, also after the retention period, until the person's data is erased on request.

## DLT and Do Not Disturb

- Each client that makes sales calls registers **itself** on a telecom operator's DLT portal. Enter its entity ID and its 140-series header on the client's page (**Edit details**). The software stores what you type and refuses sales calls while either is missing. It cannot check them with the operator.
- Your telephony provider will tell you which number series to use for promotional and for service calls. The software does not choose the number series.
- Without a scrub service, the software does not look at the national Do Not Disturb register at all.
- With one connected: a number the service reports as registered gets a sales call only if that person's own sales consent was already on record before the call. A consent reference sent with the call is not enough (`DND_BLOCKED`). If the service cannot be reached, or its answer cannot be read, the sales call is held (`DND_UNAVAILABLE`). The request and the answers the software understands are described in `.env.example`.

## What is erased, and what is kept

After `RETENTION_DAYS` (90 by default) the built-in scheduler erases, once an hour:

- from call records: the transcript, the link to the recording, captured details, the name given, the summary and the callback note;
- from leads: the name and the summary;
- from campaign rows that are finished: the values that were spoken (name, amounts, dates).

It keeps: phone numbers, call results and lengths, consent records, the do-not-call list, website enquiries, usage totals, invoices and the activity log. If any of these must go sooner, erase by number (below) or ask your advocate what to keep.

Erasing one person's data on request (`/privacy/erase`, or portal > **Do not call** > **Erase their data**) deletes that number's call records, lead, consent records and campaign rows for that client. It keeps the do-not-call entry, so the person is not called again, and a note that they withdrew consent. Usage totals and invoices stay; they hold call lengths and amounts, not the number.

**Recordings.** The audio stays with the voice engine. The software stores only a link and erases the link. It does not delete audio at the engine and does not control how long the engine keeps it. Set the retention period in the engine's own dashboard.

## The activity log

Console > **Activity log** (`GET /api/admin/audit`) records, with the time:

- clients added or changed (including a client's own changes to its business facts in the portal), API keys replaced, assistants set up or updated;
- campaigns created, started, paused (also when the dialer pauses one) and cancelled;
- invoices issued and marked paid, and invoice numbers that were taken and not used, each with the reason;
- calls placed through the API, the console or the portal;
- numbers added to the do-not-call list, by hand or because of what was said on a call, and numbers taken off it, with the reason that was given;
- consent recorded through the API, and website enquiries;
- follow-ups marked as handled;
- data exports and erasures.

"Who" is the key that was used: `admin`, `client:<id>`, or the part of the software that acted (`scheduler`, `call`, `website`, `cli`). Everyone who signs in to the console uses the same admin key, so the log cannot tell two people apart. Phone numbers in the log are masked.

Not in the log: calls placed by a campaign (they are in the call log), calls that were refused, ordinary reading of lists and transcripts, and the hourly erasure.

## Data protection (DPDP Act 2023)

In the usual arrangement your client decides why its customers are called, and you run the system for it. The agreement template treats the client as the data fiduciary and you as the data processor. Have your advocate confirm that this fits each client. For your own account, and for enquiries from your own website, there is no client: those decisions and duties are yours. In practice:

- Sign a data-processing annex with every client. One is included in the [service agreement template](legal/SERVICE-AGREEMENT-TEMPLATE.md), for your advocate to review.
- The software keeps every record under its client, and a client's API key reads only that client's records. Your admin key reads all of them.
- If you learn of a breach, the activity log and the call log give you facts to report. Deciding whom to tell, and when, is yours.
- Ask your advocate which obligations are in force on the date you sign.

Sub-processors you rely on, to list in your agreement: the voice engine (Bolna or ElevenLabs), the telephony provider, the speech and language-model providers they use, your hosting provider, and WhatsApp, CRM and payment providers if you turn those on.

## What the software does not do

- It does not check a DLT entity ID or header with the operator.
- It does not look at the national DND register unless you connect a scrub service.
- It does not verify that a consent reference is genuine.
- It does not answer a request to see or erase data made during a call. It notices the request, lists the call for a person and alerts your team; the answer, and any erasure, is done by a person. Recognising the request depends on words, like "do not call": a sentence is read by its parts in whatever order they come (a word for deleting, whose data it is, and what is held; or a question about where "my number" or "this number" came from), so it can still miss an unusual phrasing, and now and then it lists a call that held those words and meant something else. "Don't delete my records" is not taken for a request to erase.
- It does not add a number the person offers instead ("call my other number") to anything.
- It does not keep a limit a person sets on hours, days or whom to call. Such a call is listed for a person to check; nothing else changes.
- It does not stop incoming calls. A paused or closed account, or a trial that has used its minutes, places no outgoing calls, but the voice engine still answers that client's number until you detach it there. Those calls are logged and counted, and your team is reminded at most once a day per client. The software does not detach the number.
- It does not delete recordings held by the voice engine.
- It does not guarantee what the assistant says. Every script forbids legal, tax, medical and financial advice and hands those questions to a person, but that is an instruction to an automated voice.
- It does not decide whether a campaign is a good idea. Refusing a call is the software's job; choosing whom to call is yours and your client's.

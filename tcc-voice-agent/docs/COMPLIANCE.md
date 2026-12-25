# Compliance: what the software does, and what stays with you

This is an operating guide, not legal advice. It describes what the software does. Whether that is enough for your calls, your clients and your state is a question for your own advocate. The rules for telephone calls and personal data change; have an advocate confirm the current position before you sign your first client, and again each year.

Where the software has a rule built in (calling hours, DLT, Do Not Disturb, consent, retention), that rule is one reading of the requirements, chosen by the people who wrote the software. It is not a ruling on what the law requires of you.

## The short version

| Subject | What the software does | Ask your advocate |
|---|---|---|
| Saying it is an AI, and that the call may be recorded | Both are in the opening line of every assistant. The line cannot be edited from the console or the portal. | Whether this wording is sufficient notice for your calls. |
| Calling hours | Outgoing calls are refused outside 9:00 to 21:00 India time (`CALL_WINDOW_START`, `CALL_WINDOW_END`). A trade or a client can only be narrower: the hours that apply to a call are the narrowest of the installation's, the trade's and the client's own. A sales call is refused before 10:00 as well (`SALES_WINDOW_START`), because people who set nothing at their operator are taken to accept sales calls from 10:00 to 21:00. | Which hours apply to each kind of call you make. |
| Calling hours for lenders | For a client in the loans trade (NBFC) the hours end at 19:00, for every outgoing call of that client. They start at 8:00 or at the installation's start, whichever is later; with the default settings that is 9:00 to 19:00. | Which hours apply to recovery and reminder calls for that lender. |
| The 1600 number series for banks, lenders and insurers | Nothing. The software does not check that such a client calls from a 1600 number. See "Banks, lenders and insurers: the 1600 series". | Whether you may place any outgoing call for that client, and from which number. |
| Not telling a third party about a debt | The payment-reminder and EMI-reminder scripts tell the assistant to confirm who is speaking before it mentions money, and to end the call without details if it is someone else. | Whether a reminder by an automated voice suits that client at all. |
| "Do not call me" | Looked for on every call, sales or service: in what the **customer** said (English, Hindi and Hinglish; Hindi in either script), in the assistant's own promise that the number will not be called again, and in the voice engine's own opt-out field. A clear request blocks the number for that client as soon as the call's result arrives. The block has no end date. Consent recorded for that number is withdrawn at the same moment. A request that is not clear blocks nothing and is put before a person (see "Do not call"). | How long a request must be honoured, and whether it should cover more than one client. |
| Consent for sales calls | A sales call is refused unless sales consent is on record for that number, or a consent reference is sent with the call. An enquiry counts as consent for seven days and no longer. | What counts as valid consent, and what record of it you must keep. |
| Registration of sales callers (DLT) | A sales call is refused unless the client's DLT entity ID **and** 140-series header are both on file, and, on Bolna, unless the number it goes out from is of the 140 series (`+91140…`). That number has a box of its own, and only sales calls go out from it. On by default in production (`REQUIRE_DLT_FOR_PROMO`). | Which registrations and number series your clients need, and who tells the telecom provider that the calls are automated (see "DLT, automated calls and Do Not Disturb"). |
| Telling the telecom provider that calls are automated | It keeps the day on which you did it (**More** > **Edit details**) and lists it under **Setup** as open until then. It does not declare anything itself, does not check it, and does not hold back a call because the day is missing. | What has to be declared, by whom, and before which call. |
| Do Not Disturb register | Checked only if you connect a scrub service (`DND_SCRUB_URL`). See below. | Whether you must scrub, and against what. |
| Repeated calls | At most three calls to one number in a day, for one client, across all its campaigns (`MAX_CALLS_PER_NUMBER_PER_DAY`). Campaign retries are spaced out and capped. | Whether a lower limit applies to you. |
| Keeping personal data only as long as needed | After 90 days (`RETENTION_DAYS`) the words of a call are erased. See "What is erased, and what is kept". | How long each kind of record may or must be kept. |
| A person's request to see or erase their data | `POST /api/v1/privacy/export` and `/privacy/erase`, by phone number; in the portal under **Do not call**. A person does this, on request. When someone asks on a call what is held about them, or asks for their data to be deleted, the call is put on the list of calls to follow up, with that reason, and your team gets one alert. Nothing is sent or erased automatically. | How quickly you must respond, and who answers the person. |
| Appointments in the diary | Name, number, day, time and reason are kept. `RETENTION_DAYS` after the day of the appointment, the name and the reason are removed. See "Appointments in the diary". | Whether the reason is health data for a clinic, what notice and agreement that needs, and how long the client's own rules say it must be kept. |
| Practice calls in the browser | What is said goes to an AI service and to the maker of the browser. Nothing of it is stored here. The page asks for made-up details. | Whether your staff may ever practise with a real customer's details. |
| A record of who did what | An activity log. See "The activity log" for what it covers. | Whether you need more than this. |

The scripts are instructions to an automated voice. It will sometimes mishear or say something other than what it was told. Listen to calls and read transcripts, especially in a client's first weeks.

## Two kinds of call

**Service calls** go to a client's own customers about something they already have: an appointment, a delivery, a due date, a payment, feedback. The software applies the calling hours, the do-not-call list, the daily limit and the minute limit to them. It does not ask for DLT details or consent.

**Sales calls** offer something new: lead follow-up, win-back of old leads, abandoned cart. The software applies everything above **and** asks for recorded consent **and** the client's DLT details, and uses the DND scrub service if one is connected.

Each assistant is marked as one or the other in `src/verticals/index.js`, and the mark cannot be changed from the console. Whether a particular call is a "service" or a "promotional" call in law depends on what is said and to whom. The follow-up and recall reminder, for example, is marked as a service call although it offers to book an appointment. Ask your advocate which of the assistants you use count as which, and before you use a service assistant for anything that sells.

## Do not call

- A number is added to a client's do-not-call list when the person clearly says so on a call, when the assistant promises them that their number will not be called again, when the voice engine reports an opt-out, or when someone adds it by hand (portal > **Do not call** > **Block number**; console > the client's page > **Phone number** > **Do not call** > **Block a number**; or `POST /api/v1/optout`).
- Each thing the person says is read one of three ways. A clear request ("do not call me again", "call mat kiya karo", "mera number hata do") blocks the number. "Do not call on this number, call my other number" blocks this number; the other number is not added anywhere by the software. An everyday sentence, a question, "call me later", "not interested right now" or "don't bother, I will collect it" blocks nothing; nor does a borrower asking about loan interest ("interest nahi lagega na?"), a sentence about what to call something ("don't call me a defaulter", "don't call it late") or about the speaker's own calls ("I don't call customers on Sunday"). A request is read the same whether it comes with "now" or "today" ("from today don't call me", "abhi bol diya na, call mat karo"), with a tag at the end ("not interested, okay?", "call mat karo, samjhe?"), as a wish ("ab mujhe call na aaye") or about everybody ("nobody should call me again").
- The assistant's sentence counts only as its own promise, about this person or number, with nothing attached. "We will not call you again" and "Aapka number hata diya gaya hai, ab call nahi aayega" block the number. A promise with a condition ("if you pay today, we will not call you again"), with a time limit ("we will not call you again this week", "…until the 15th"), about somebody else ("the doctor will not call you again", "our delivery partner will not call you again"), asked as a question ("shall we stop calling you?") or said to be something it cannot promise blocks nothing. A sentence that holds a promise together with words the rules do not know, or that says it in another way ("your number has been removed", "hum call karna band kar denge", "you won't hear from us again"), is put before a person instead of blocking the number.
- Who said what is read from the labels in the transcript the voice engine sends: assistant/user, Agent/Customer, bot/human or AI/Caller. In a transcript without such labels every line is read as the customer's.
- A request that may be an opt-out, or that limits when or whom to call, blocks nothing. That covers a limit on hours or days ("do not call me on Sundays", "raat ko call mat karna"), a pause ("don't call me for two days", "do not call me till the 10th", "is mahine call mat karna"), one kind of call or one subject while the rest is welcome ("don't call me for offers, only for my appointments", "video call mat karna, normal call karo"), a "stop" that is about something else and comes with a request to carry on ("band karo ye bakwas, amount batao"), a question about stopping ("kya aap call karna band karoge?"), how the person wants to be addressed when more follows ("don't call me beta, I am older than you"), calls about somebody else's phone ("mere papa ko call mat karna"), an old or wrong number to be replaced by a new one ("galat number hata do, sahi number yeh hai"), a question such as "kitni baar call karoge", and a "no" beside a word for calling that no rule could read either way. The call is put on the list of calls to follow up, to be checked, your team gets one alert, and a campaign does not ring that contact again by itself. A person listens and, if the caller wants no more calls, adds the number by hand. The software does not keep a limit on hours or days for you: until a person acts, the number can still be called in calling hours by another campaign or by hand, and the list entry says so.
- From then on every outgoing call to that number for that client is refused, service calls included.
- The entry does not expire. `OPTOUT_SUPPRESSION_DAYS` set to a positive number gives every entry an end date that many days after the request; it is off by default. While it is set, the service says so when it starts, `doctor` shows "Do-not-call requests are kept for good" as failed, and the console overview carries a notice. Check the `.env` of an installation set up from an older example: it may still carry `OPTOUT_SUPPRESSION_DAYS=90`. Entries made by earlier versions, which showed a 90-day end date, are treated the same way as new ones. An entry that ends this way ends the block only: the record that the person withdrew consent stays (for an entry of an earlier version it is written at that moment, dated the day of the request), so a sales call to that number still needs fresh consent.
- Three things look for an opt-out, one behind the other, so that one can catch what another misses. First the voice engine's own AI is asked after every call whether the person asked not to be called again, in any language and any wording: a "yes" blocks the number, a "yes" it is itself in doubt about or an "unsure" puts the call before a person, and a "no" decides nothing. Then the person's words are read by the rules described above, whatever the engine answered. (One exception: when the engine's AI is unsure because it heard a limit, and the words hold nothing final such as "again", "never" or "stop calling", a person decides instead of the rules.) Last, a refusal of calls that no rule recognises is put before a person rather than dropped.
- A line in Hindi script is read twice: as it is written, and once more spelled in English letters, by the larger set of rules for Hinglish. When only the second reading finds a refusal, nothing final such as "never" was said, and the line names a place, a time, a purpose or somebody else, a person decides instead of the rules.
- Taking consent back ("I withdraw my consent", "main apni sehmati wapas leta hoon") is read as a request to stop. Asked as a question or tied to one thing ("I withdraw my consent for recording"), it is put before a person.
- None of this is perfect. The rules alone, without the AI, were measured on 170 made-up lines in Hindi script that nothing had been tuned for:

  | What the person meant | Lines | Number blocked | Put before a person | Not noticed |
  |---|---|---|---|---|
  | No more calls, said clearly | 38 | 31 | 7 | 0 |
  | No more calls, made plain without saying it | 26 | 2 | 9 | 15 |
  | Not at certain times, or not about certain things | 42 | 2 | 38 | 2 |
  | An everyday reply | 64 | 0 | 0 | 64 (as it should be) |

  So two of 42 people who only set a limit were blocked for good, which they had not asked for. On the set of lines before this one, 2 of 38 clear refusals were not noticed. `node --test test/hindi.test.js` prints these figures.
- The AI's answer comes on top of the rules. How much it adds was measured for version 2.0, on 390 other made-up sentences in Hindi, Hinglish, English and some regional languages, with a small AI model standing in for the engine's: of 100 people who refused further calls in their own words, the rules alone caught 86, and both together all 100; of 50 who made it plain without saying it ("let us live in peace"), 18 and 48. All of these were single sentences written for the test, not real calls, and the engine's own model may do better or worse.
- **So look every day, above all in the first weeks.** Go through the calls to follow up, and through the new entries of the do-not-call list. Listen to the call behind each new entry; if the person only wanted another time or another phone, take the number off again (below). Heed the notice in the console's **Overview** when the engine's AI does not answer: from then on only the rules are left. If a customer tells your client "stop calling" by any other route, add the number by hand.
- Only you can take a number off a client's list: console > the client's page > **Phone number** > **Do not call** > **Remove from do-not-call list**, or `POST /api/admin/suppression/remove`. You must write the reason (at least a few words); it goes in the activity log before the number is removed. The client cannot do this from the portal or with its key. Think before you do: the person asked not to be called.
- Removing a number does not bring sales calls back. The record that the person withdrew consent is always kept (for an entry made by an earlier version, which had no such record, it is written before the entry is removed), so a sales call still needs consent recorded after the request. A number that is also on the list covering every client stays blocked, and the answer says so.

## Consent

Record consent when you collect it, with a reference you can produce later (a form submission id, a signed order form number):

```bash
curl -X POST https://<host>/api/v1/consent -H "x-api-key: <client key>" -H "content-type: application/json" \
  -d '{"number":"9829012345","purpose":"marketing","source":"website_form","ref":"form-2026-07-0142","text":"I agree to be called about offers."}'
```

- Only consent given for sales unlocks a sales call: purpose `marketing`, `promotional` or `sales`. Consent recorded for a service purpose does not.
- **An enquiry allows sales calls for seven days, and no longer.** The telecom regulator, TRAI, changed its rules on 18 September 2026 ([press release](https://www.trai.gov.in/sites/default/files/2026-09/PR_No119of2026.pdf), [regulation](https://www.trai.gov.in/sites/default/files/2026-09/Regulation_18092026.pdf)): a business may call somebody who enquired for seven days from the enquiry. After that the person must have agreed to sales calls clearly. The enquiry has to be in writing or digital (a form, a message, an e-mail; not a telephone call), and you keep it as proof. That is our reading; ask your advocate to confirm it.
- The software counts the seven days from the moment the record was made, so record an enquiry when it arrives. The website form counts as an enquiry, and so does every consent record whose `source` contains "enquiry" or "inquiry". A record with any other source is taken as clear consent and does not run out by itself: never record an enquiry under another name. A new enquiry gives another seven days.
- After the seven days a sales call is refused (`NO_CONSENT`), also when a consent reference is sent with it, and a campaign sets that person aside. Record clear consent first.
- A consent reference sent with a sales call is taken on trust and stored on the consent record once the call is on its way. For a person known only from an enquiry it is not stored, so it cannot make the seven days longer. The software cannot check that a reference is genuine. That stays with the client.
- The website enquiry form on `/` records consent itself: the box must be ticked, and the exact words shown are stored with the time and the visitor's address.
- Consent is per client and per number. It ends the moment the person asks not to be called. After that, a consent reference alone is not accepted; consent must be recorded afresh.
- Consent records are kept, also after the retention period, until the person's data is erased on request.

## DLT, automated calls and Do Not Disturb

- **Declare automated calls before you make them.** Under the same change of rules, as we read it, calls made by a machine or an AI voice must be declared to the telecom provider beforehand, with the numbers they come from. Calls that were not declared are treated as spam. This is not only about sales calls: it covers every call that a machine dials, reminders and call-backs too, but not the calls it answers. The rule is [regulation 4 in the text of November 2026](https://trai.gov.in/sites/default/files/2026-11/CR_10112026.pdf). Ask the company your number comes from how to do it, for each number and before the first outgoing call, and keep the answer. Then write the day under **More** > **Edit details**. The software does not declare anything and does not check it.
- Each client that makes sales calls registers **itself** on a telecom operator's DLT portal. Enter its entity ID, its 140-series header and its 140 number on the client's page (**More** > **Edit details**). The software stores what you type and refuses sales calls while either is missing. It cannot check them with the operator.
- Sales calls go out from a number of the 140 series only. On Bolna the software refuses a sales call when the number it would go out from does not begin with `+91140`. That looks at the number itself, not at whom the operator gave it to. For a client on ElevenLabs the number is chosen there and the software does not know it: check it yourself.
- A 140 number can only make calls, and only sales calls. So a client that makes both kinds has two numbers: the one its receptionist answers, from which reminders go out, and the 140 number under **Number for sales calls**. Without an entry there, sales calls go out from the first one, and are refused if it is an ordinary number.
- **Reminders and other service calls from an ordinary number are a grey area.** Read strictly, business calls to customers belong on numbers of special series only: a [letter of TRAI of 18 June 2024](https://www.airtel.in/business/commercial-communication/assets/documents/Help_Modules/TRAI_Directive_For_Voice.pdf) says so for service calls too. But no such series is open to most small firms (1600 is for banks, insurers and government, 1601 for the firms named below), telecom companies accept landline numbers for service calls in their own guides, and TRAI itself wrote in September 2026 that many such calls are made from ordinary numbers. So ask for a written yes from the company your number comes from, register on DLT, declare the calls, sell nothing in them, keep the proof that the person is a customer or asked for the call, and keep the number of calls small. The software does not choose or check the series of these calls.
- **What happens after complaints.** Five complaints from different people within ten days, or three when the number has been flagged as well, stop the outgoing calls of a number and start an investigation; a proven case can bar all lines of the business for 15 days, a second one for a year.
- **Who is registered as what.** Each client is the caller of its own calls and registers itself ("Principal Entity"). Whether you, who run the calls for it, must register as well ("telemarketer"), or whether your voice or telecom company fills that place, ask them in writing before the first sales call for a client.
- Without a scrub service, the software does not look at the national Do Not Disturb register at all.
- With one connected: a number the service reports as registered gets a sales call only if that person's own sales consent was already on record before the call. A consent reference sent with the call is not enough (`DND_BLOCKED`). If the service cannot be reached, or its answer cannot be read, the sales call is held (`DND_UNAVAILABLE`). The request and the answers the software understands are described in `.env.example`.

## Banks, lenders and insurers: the 1600 series

By a [direction of TRAI of 19 November 2025](https://www.trai.gov.in/sites/default/files/2025-11/Direction_19112025_0.pdf) (F. No. G-6/(8)/2025-QoS-Part(1)), banks, NBFCs and other companies under the Reserve Bank may place service and transaction calls only from numbers of the 1600 series, even when the customer has agreed to be called. For commercial banks this holds since 1 January 2026, and for the last of the lenders since 1 March 2026. The same direction sets dates for several kinds of companies under SEBI and PFRDA. A [second direction, of 16 December 2025](https://trai.gov.in/sites/default/files/2025-12/Direction_16122025.pdf), says the same for companies under the insurance regulator, IRDAI, since 15 February 2026.

A payment reminder or an EMI reminder is such a service call. The software ends the calls of a lender at 19:00, but it does not know this rule and does not refuse a call from another number. So **do not sell outgoing calls to a bank, a lender or an insurer** unless the client has a 1600 number that your calls can go out from, and your advocate has agreed. As we read it, the direction is about calls the company makes; an assistant that only answers incoming calls does not fall under it. That is our reading of December 2026: ask your advocate about that too.

## Other service calls: the 1601 series

For companies outside banking, insurance and government the telecom regulator opened a further series, 1601, for service and transaction calls. As we read the papers in December 2026:

- **First step, [letter of 10 August 2026](https://trai.gov.in/sites/default/files/2026-08/PR_No113of2026_1.pdf):** utilities (electricity, water, gas) and **couriers, parcel, freight and logistics firms**. The telecom companies had 90 days to bring them over. The letter names no smallest size.
- **Second step, [direction of 27 November 2026](https://www.trai.gov.in/sites/default/files/2026-11/PR_No164of2026.pdf):** among others retail chains, online shops, hospitals, laboratories, car dealers and workshops, travel agencies. Only companies with a yearly turnover of Rs 500 crore or more.
- Such a number belongs to the client itself, needs its DLT registration, and may never be used for selling.

The software does not know this series and refuses nothing because of it. For a transport or logistics client ask its telecom company in writing whether its reminders have to go out from a 1601 number, before the first one. An assistant that only answers calls does not need one. Builders, clinics, schools, small shops and offices are in neither step.

## What is erased, and what is kept

After `RETENTION_DAYS` (90 by default) the built-in scheduler erases, once an hour:

- from call records: the transcript, the link to the recording, captured details, the name given, the summary and the callback note;
- from leads: the name, the summary, and what the caller said about the matter (wish, case, date, worry, time to ring, what was promised);
- from campaign rows that are finished: the values that were spoken (name, amounts, dates);
- from appointments: the name and the reason. The days are counted from the day the appointment was for, not from the day it was booked;
- events about a call that the client's own system never took. (What is in an event is deleted anyway as soon as it has arrived.)

It keeps: phone numbers, call results and lengths, the number, day and time of appointments, consent records, the do-not-call list, website enquiries, usage totals, invoices and the activity log. If any of these must go sooner, erase by number (below) or ask your advocate what to keep.

Erasing one person's data on request (`/privacy/erase`, or portal > **Do not call** > **Erase their data**) deletes that number's call records, lead, consent records, campaign rows, appointments and events still waiting to be sent, for that client. An appointment that is still to come is deleted too, and its time is free again. It keeps the do-not-call entry, so the person is not called again, and a note that they withdrew consent. For your own account it also deletes what that person sent with the form on your website. Usage totals and invoices stay; they hold call lengths and amounts, not the number.

What has already left the service is not called back: alerts to your team, messages to the client on WhatsApp, events a client's system has taken, appointments in Cal.com or in a calendar app, lists somebody saved to a file, and backups.

### Appointments in the diary

- **Ask only for what is needed.** The assistant asks for a name and, in a few words, what the appointment is about. For a clinic that reason can be health data ("root canal", "test results"). It goes to more places than the diary: the alert to your team, the WhatsApp message to the client, the client's own software and calendar apps. Agree with the client which of these it wants. What people enter by hand is up to them: a first name and "check-up" are often enough. Do not write findings or diagnoses into the reason, or into the note of a closed time.
- **A request to see or erase data** covers appointments too, cancelled ones included. They are found by phone number. An appointment that was entered by hand without a number is not found: look for the name in the diary. Its name and reason go when the retention period is over. The notes on closed times are not looked through and are not removed by themselves, so write no names there.
- **The private calendar address.** The diary can be shown in a calendar app through a secret address. Nothing else protects it: whoever has the address can read the names, numbers and reasons of the last 30 days and of everything to come. Give it only to people who may see the diary, and make a new address when somebody leaves (**Diary** > **Make a new address**). The old one stops at once. Switching the diary off does not stop it; then the button is **End the address**. The calendar app keeps a copy of its own, often at Google, Apple or Microsoft.
- **Cal.com.** When the client keeps its diary there, name, number, the client's own e-mail address and the reason go to Cal.com. The software does not remove anything there: not after the retention period, and not after an erasure. The answer to an erasure says how many appointments of that person are in Cal.com. Delete them there.
- **WhatsApp calls** run through Meta and the voice engine. They are handled like any incoming call: the same opening line, record, result and retention. Name Meta in your agreement when a client uses them.
- **Who is told.** The customer gets no message from this service about a booking, a change or a cancellation, and no reminder. The one message a customer can get is the follow-up on WhatsApp after a call, if you set it up for the client ([CLIENT-ONBOARDING.md](CLIENT-ONBOARDING.md#6-hand-over)).

**Recordings.** The audio stays with the voice engine. The software stores only a link. When somebody presses **Listen to the recording**, the service fetches the audio with your key and passes it on without storing it, and the activity log notes who listened. After the retention period, or an erasure, the link is gone and nobody can listen here any more. The software does not delete audio at the engine and does not control how long the engine keeps it. Set the retention period in the engine's own dashboard.

### Backups and erased data

A backup is one encrypted file with everything in storage, transcripts and phone numbers included. Only `BACKUP_KEY` opens it. ([DEPLOY.md](DEPLOY.md#backups) says how it is made and put back.)

- **An erasure does not reach the backups made before it.** Decide how long you keep backup files, delete older ones, and tell a person who asks for erasure how long that is.
- **Putting a backup into the storage that was in use until now** keeps people erased who were erased after the file was made (unless `BOLNA_WEBHOOK_TOKEN` was changed in between), and keeps every do-not-call entry and consent record that is there now. A number that was taken off the do-not-call list after the file was made is on it again.
- **Putting a backup on a new server brings people back.** Everyone whose data was erased on request after the file was made is there again, and do-not-call requests and consent made since then are missing. Repeat them by hand. Keep a list of the numbers to erase again away from the server: the activity log shows only the first digits of a number.
- In both cases the words that had passed the retention period since then are back until the next hourly run removes them. Campaigns that were running come back paused.
- The place where the files are kept (another server, a cloud drive) is one more place that holds your clients' data. Name it in your agreements.

## Practice calls

A practice call in the browser is a conversation with the real script, without a phone. What leaves the service:

- **To the AI service** (`AI_KEY`: Google, Groq, OpenAI or another one you chose): the assistant's script with the business facts, the values you fill in, and the conversation; at the end the whole conversation once more, to be judged. With the diary switched on, also the free times the assistant looks up, but not who has the other ones. On Google's free plan, what is sent may be used to improve its products and may be read by people.
- **To the maker of the browser** (Google, Microsoft or Apple): what you say, when you use the microphone. Typing instead avoids that.
- **To your team and the client's own system**: the result, only if you choose to send it as a test, and marked as practice.

The service itself stores nothing of a practice call. A phone number typed on the page is not sent to the AI service. Use made-up names, numbers and details; the page says so too.

## The activity log

Console > **Activity log** (`GET /api/admin/audit`) records, with the time:

- clients added or changed (including a client's own changes to its business facts in the portal), API keys and signing secrets replaced, assistants set up or updated, phone numbers connected and disconnected;
- campaigns created, started, paused (also when the dialer pauses one) and cancelled;
- invoices issued and marked paid, and invoice numbers that were taken and not used, each with the reason;
- calls placed through the API, the console or the portal;
- numbers added to the do-not-call list, by hand or because of what was said on a call, and numbers taken off it, with the reason that was given;
- consent recorded through the API, and website enquiries;
- follow-ups marked as handled;
- appointments booked by the assistant, and entered, moved or cancelled by hand; times closed and opened again; a new calendar address. Day and time are noted, not the person;
- monthly reports sent by hand;
- recordings listened to, and lists of calls, leads or follow-ups saved to a file: who, which list and how many rows, not whose;
- backups fetched, saved and put back, test alerts, and events sent again by hand;
- data exports and erasures.

"Who" is the key that was used: `admin`, `client:<id>`, or the part of the software that acted (`scheduler`, `call`, `website`, `cli`). Everyone who signs in to the console uses the same admin key, so the log cannot tell two people apart. Phone numbers in the log are masked.

Not in the log: calls placed by a campaign (they are in the call log), calls that were refused, ordinary reading of lists and transcripts, practice calls, and the hourly erasure.

## Data protection (DPDP Act 2023)

In the usual arrangement your client decides why its customers are called, and you run the system for it. The agreement template treats the client as the data fiduciary and you as the data processor. Have your advocate confirm that this fits each client. For your own account, and for enquiries from your own website, there is no client: those decisions and duties are yours. In practice:

- Sign a data-processing annex with every client. One is included in the [service agreement template](legal/SERVICE-AGREEMENT-TEMPLATE.md), for your advocate to review.
- The software keeps every record under its client, and a client's API key reads only that client's records. Your admin key reads all of them.
- If you learn of a breach, the activity log and the call log give you facts to report. Deciding whom to tell, and when, is yours.
- Ask your advocate which obligations are in force on the date you sign.

Sub-processors you rely on, to list in your agreement: the voice engine (Bolna or ElevenLabs), the telephony provider, the speech and language-model providers they use, your hosting provider, and, if you turn them on, WhatsApp, CRM and payment providers, Cal.com for a client that keeps its diary there, whatever sends the messages to your clients (`CLIENT_MESSAGE_URL` or Interakt, and Meta: a message about a new appointment or a waiting caller holds the person's name, number and what it is about), the services your team alerts go through (Slack, Telegram, n8n or another: an alert holds the caller's number, often the name and a summary), the place your backups are kept, and the AI service for practice calls if anybody uses real details there.

Two settings let more out, so agree them with the client. **Include what was said (the transcript) in the events**, on the client's page, sends every transcript to the client's own system; it is off until you switch it on. **Connect the caller to a person on this number**, in the client's details, hands a running call over to that phone.

## What the software does not do

- It does not check that a bank, a lender or an insurer calls from a number of the 1600 series.
- It does not check a DLT entity ID or header with the operator, and it does not declare your automated calls to the telecom provider.
- It does not look at the national DND register unless you connect a scrub service.
- It does not verify that a consent reference is genuine.
- It does not answer a request to see or erase data made during a call. It notices the request, lists the call for a person and alerts your team; the answer, and any erasure, is done by a person. Recognising the request depends on words, like "do not call": a sentence is read by its parts in whatever order they come (a word for deleting, whose data it is, and what is held; or a question about where "my number" or "this number" came from), so it can still miss an unusual phrasing, and now and then it lists a call that held those words and meant something else. "Don't delete my records" is not taken for a request to erase.
- It does not add a number the person offers instead ("call my other number") to anything.
- It does not keep a limit a person sets on hours, days or whom to call. Such a call is listed for a person to check; nothing else changes.
- It does not stop incoming calls. A paused or closed account, or a trial that has used its minutes, places no outgoing calls, but the voice engine still answers that client's number until you disconnect it: on the client's page under **Phone number**, or in the engine's own dashboard if the number was connected there. Those calls are logged and counted, and your team is reminded at most once a day per client. The software does not disconnect the number by itself.
- It does not delete recordings held by the voice engine, or appointments held by Cal.com or a calendar app.
- It does not remind anybody of an appointment by itself, and tells nobody when one is moved or cancelled in the diary.
- It does not guarantee what the assistant says. Every script forbids legal, tax, medical and financial advice and hands those questions to a person, but that is an instruction to an automated voice.
- It does not decide whether a campaign is a good idea. Refusing a call is the software's job; choosing whom to call is yours and your client's.

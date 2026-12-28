# Changelog

## v3.3.3 — Sahayak, as he speaks on live calls

- **"Update assistants" no longer puts an older script in place of the firm's own assistant.** What had been written for Sahayak in the voice engine's dashboard now stands in the code: his greeting, his rules on asking before anybody calls or writes back, and his closing rules.
- **Reminders and appointment calls know again what they are about.** His greeting only asks who is there; the return and its last date, or the day, time and expert, now stand in the script and are said once the right person has answered.
- As that greeting asks for the person by name, his reminder, appointment and feedback calls need one: a row without a name is left out of a list, with the reason.
- He does not ask "am I speaking to ...?" a second time after a "हाँ जी", and offers nothing more to somebody who said "no follow-up".
- If his voice fails, a man's voice takes over, not a woman's.
- Other clients' assistants are unchanged.

## v3.3.2 — The program works it out, not the AI

- Whether a due date is over or still to come, and that 1,00,000 is said "1 लाख", now stands in the script of each call. As a rule alone it was followed only sometimes.
- To a phone that answers for its owner, a reminder says one fixed sentence and waits.

## v3.3.1 — Names, dates and amounts the way people say them

From the first real reminder calls:

- **"PRASAD JI" in the list no longer becomes "PRASAD JI जी".** The assistant adds the "जी" itself; "ji", "sir" and "Mr" from the list are left out, and capitals are not spelled out.
- **"31 dec" and "25 DEC 2026" are said as "31 December" and "25 December"**, "gstr9" as "GSTR-9". The list, the bill and the messages keep what was written.
- **A bill that falls due tomorrow is no longer "due since" tomorrow**, and 50,000 is said as "50 हज़ार".
- **"Please stay on the line" from a phone that answers for its owner is not taken for the customer's answer.** The assistant says who it is, whom it wants, and waits.
- `docs/VOICE.md` says what a minute costs and what makes it cheaper.

## v3.3.0 — What was promised on the call can go out by itself

- **`call.completed` says what the call was about.** `given` holds the invoice, amount, return and last date the assistant was given, and any other column of the list (an email address, for example). With it, your own software can send the customer the right list of documents or the right bill straight after the call.
- **A payment link for the exact amount.** After a payment reminder of the reseller's own account, with Razorpay connected: `paymentLink`. None is made when the person says that it is paid or wrong. The team hears of a payment that came in through it.
- "Yes, I will call you later" on a reminder was entered as "confirmed". It is a call back now.
- The note of what was promised could name the wrong list, because an example of ours was copied. The example is gone.

## v3.2.4 — No sums on the phone

- **The assistant says the rate and leaves the total to the team.** On one practice call out of four, 300 kilos at ₹10 came to "₹1,000". An AI on the phone must not do sums that somebody pays for. This holds for every trade: kilos, plates, sets, and GST on top.

## v3.2.3 — "पक्का है ना?"

- In a third round the travel assistant still answered "sure" about a cab that nobody had confirmed. The question now stands in the script the way callers ask it, with the answer: the team calls to confirm.
- A complaint is asked for its number once, and not at all when the number was already named.
- What a price holds is taken from the business facts only: the assistant had once named packing because it stood in our own list of examples.

## v3.2.2 — Second look at the same conversations

- Somebody who has already named the flat, the bill or the booking is asked at once when the team may call, not for the name again.
- The assistant no longer says "I will find out right now", "everything is included", or "no, we have nothing there": it can know none of that.
- After a new version is installed, the message "assistants are from an earlier version" goes to the team only if they have not been updated within half an hour.

## v3.2.1 — Better answers to complaints, haggling and "is that sure?"

Sixteen practice conversations with the new trades showed four habits that lose a customer:

- **A complaint now gets a sorry first**, then the question for the bill, booking or bilty number, then a time for a call back. Before, one caller heard "the team is working on it", which nobody was, and another was asked for the name three times.
- **"Somebody else is cheaper" is answered with something the price holds** (a guarantee, a free survey, packing), taken from the business facts. Before, the assistant said that the team would tell what is included, although it knew.
- **"That is sure, isn't it?" never gets a yes** for a car, a room or a visit that nobody has confirmed: the team confirms it by phone.
- **Somebody who rings us is no longer asked whether we should stop calling.** That question stays on calls that we make.
- Hotels give the price of a room without saying that one is free, a property's future value is promised by nobody, and a first hair colour starts with the skin test.

## v3.2.0 — Sixteen trades to try, and a number of its own for sales calls

### On the website

- **Ten more trades to talk to**: transport and logistics (packers and movers too), solar, car dealers, hotels, restaurants and banquets, manufacturers and wholesalers, home repairs, recruitment, travel agents, salons and gyms, insurance offices. Sixteen in all.
- **Real estate is now made for developers and builders** as well: enquiries for a project, site visits, and people who have bought already and ask about construction, a demand letter or their keys.
- Every trade has an example business with prices, opening hours and answers of its own, so the assistant has something to say. All of them are invented, and nobody's name is used.
- **A link for each trade**: `/demo/transport`, `/demo/real-estate` and so on open the website on that trade. Send it to a prospect instead of explaining.
- On a phone the list shows the first seven trades and a button for all of them.

### For your team

- **Sales calls have a number of their own.** A number of the 140 series may be used for sales calls and for nothing else. Until now a client had one number for everything, so it could not have made both sales calls and reminders. Enter the 140 number under **More** > **Edit details** > **Number for sales calls**; reminders keep the ordinary number.
- A 140 number can no longer be given to a receptionist by mistake: nobody can ring it.
- **The day automated calls were declared** to the telecom company can be written down, and the **Setup** page lists it as open until then. Since the change of rules of September 2026 this is asked of every call that a machine dials, reminders too.
- **Two new kinds of call**: confirming a pickup, and confirming a booking (a hall, a room, a trip, a technician's visit).
- Example files for campaigns have sensible values for every column.

### Put right

- **Prices with "lakh" or "crore" were read wrongly**: "₹46 lakh" was said as "46 rupees lakh", and a comma after a price went astray. "₹46 lakh", "₹1.2 Cr", "₹16,000-22,000" and "Rs 1,499/-" are now said the way people say them.
- What somebody insured tells the assistant stays out of alerts, messages and leads, as it already did for a clinic and a lender.

### Guides

- [COMPLIANCE.md](docs/COMPLIANCE.md): the 1601 series for couriers, logistics firms and large companies; two numbers for one client; who registers as what.
- [RESELLER-PLAYBOOK.md](docs/RESELLER-PLAYBOOK.md): which trades to visit first, and a question to open with for each.

### After the update

1. Press **Update assistants** for every client.
2. Ask your telecom company to declare your automated calls, and enter the day.

## v3.1.0 — Better at winning people, and at looking after them

### What a caller notices

- **Every sales call leads to a next step.** Until now the assistant asked about the case again and again and forgot to agree on a time. Now it asks once, answers, offers a time with two choices, and then asks for the name.
- **"I will think about it" is taken as an answer.** It offers once to have the fee and the list sent, and does not push.
- **"Too expensive" gets a fair answer**: that comparing is right, and one thing your facts say is included. No discount, no hurry, no bad word about others.
- **Somebody who is upset is heard.** It says sorry for the very thing they told it and asks when the team may ring. It does not ask "what happened" when they have just said so, and promises no repair.
- **"I have paid already" is taken down** with the day and the way it was paid, and your team is asked to check it.
- Reminders, confirmations and feedback calls know what to do when somebody is busy, wants another day, or does not want it any more. They still sell nothing.
- It gives no number of days that your facts do not name. The scripts for English callers had an example with "about a week" in it, and it was copied.

### What your team notices

- **The message about a waiting caller says more**: the name, what they want, their case, by when, what holds them back, and what was promised. For a clinic and a lender it says only that somebody waits; the reason stays in the portal.
- **New reasons to ring somebody**: an old enquiry that is still open, papers promised for a day, an order that stopped at a failed payment, a delivery that never came, a rating of 3, a visit to be cancelled.
- **A time that was named counts.** When somebody on a list says "tomorrow at 11", the assistant rings at 11 and not a day later to the hour. A time it cannot work out ("after lunch") goes to a person.
- The **Leads** page and its file show the same details.
- A call-back that was asked for on a call that ended with a booking is not listed as well.
- Sales calls start at 10 in the morning (`SALES_WINDOW_START`).

### New

- **"The first step is free"**: a tick box under **What it knows** for a first call, a check-up, a site visit or a demo class. Only when it is ticked does the assistant say so.

### After the update

1. Press **Update assistants** for every client.
2. Look at **What it knows** and tick the box if the first step really is free. Write "plus GST" beside each price if it is added.
3. Tell clients who run reminder lists that people who name a time of their own now land on the list of calls to follow up.

## v3.0.0 — Sounds like a person, looks like a product

### The assistant on the phone

- **It answers about twice as fast and does not break off.** A new listener waits for a real pause instead of taking every breath for the end of a sentence, and the voice begins after the first few words instead of after the whole reply. On test calls the caller waited about 1 second where it was 2, and no sentence was left without an answer. [docs/VOICE.md](docs/VOICE.md) has the figures and how they were measured.
- **A new voice**, more like a person's: Kavita or Sagar, with nine others to choose from for each client. When the listener or the voice fails during a call, a second one takes over.
- **It hangs up by itself** once the caller has said goodbye. Before, the line could stay open until the silence ran out, and the minutes were paid for.
- **It does not make things up.** Asked about something your facts do not name, such as an area, a home visit or an extra charge, it says that the team will tell them. In the test calls before this it had said yes or no.
- **Private matters stay private.** Calls about health, a bill or a loan first ask who has picked up. A relative or a colleague is told nothing except that the call is for that person.
- **It never says "booked", "cancelled" or "sent" when it cannot do that itself.** It says that the team does it, and the team is told.
- **New scripts for every assistant and trade.** Shorter opening. It answers the question first, then asks one thing, offers an easy next step with two choices, and asks for the name after it has helped. It knows what people of each trade ring about and what to say when they hesitate. Reminders and other service calls never sell.
- **It never asks for the caller's number.** Your team sees it.
- It says short forms (GST, ROC, PAN, FSSAI) the way people say them, and does not mix up the days of the week any more.

### New

- **A new interface throughout**: website, client portal, console, practice call, sign-in. It is made for a phone first: a bar at the bottom for the pages used every day, tables that turn into cards, large buttons. On the first page stands who is waiting for a call back. Press Ctrl+K to look for a call, a client or a page.
- **An example portal** at `/portal/example`: a made-up month of calls, appointments and messages of a dental clinic, without signing in, and an assistant to talk to. It is kept apart from every real account and reaches no phone, voice engine or message service. `SITE_EXAMPLE=false` switches it off.
- **A message to the client when a caller waits.** At once after the call the business gets a WhatsApp: who rang, what they want, and when to ring back. It goes out when somebody has to ring the caller or do what was agreed, or for every message, if the client wants that. If it could not be sent, the team is told. It needs `CLIENT_MESSAGE_URL` or a third template at Interakt (`INTERAKT_TPL_CLIENT_CALL`).
- **Two new steps on the Setup page, three new lines in `doctor`**: the messages to your clients, how people reach you about their data, and (in `doctor`) whether the models are the standard of this version.
- **Cal.com without a key.** The address of the client's public booking page is enough. An event type that cannot be booked on the phone says why. This was tried with a real page: a booking was made and cancelled, and a second booking of the same time was refused.
- **How you meet**: at your place, by phone or online. The assistant tells the caller, and the alert to the team says what to do at that time, with the meeting link when Cal.com made one.
- **WhatsApp calls** (Bolna). The receptionist can answer WhatsApp calls to a client's WhatsApp Business number. The number is connected once in Bolna's dashboard and given to a client in the console.
- **Your own number on the website**, for visitors who want to ring your assistant: `SITE_SHOW_LINE=true`.
- **Terms in short** at `/terms.html`, beside the privacy notice.
- **A new offer sheet** in `marketing/`.

### Changed

- **What was agreed on a call reaches a person.** A wish for an appointment, a new address, another delivery day, a cancelled order, papers to be collected, or anything promised on WhatsApp now puts the call on the follow-up list, with what is to be done, and raises an alert. Before, such calls ended as "confirmed" and nobody was told.
- Somebody who wants a **GST number** taken off (or a number changed in PAN, Aadhaar or a bank account) is no longer put on the do-not-call list.
- Times, dates and amounts from your list are spoken the way people say them: "4 pm", "16:00" and "Rs 1,499/-" are fine.
- A client's account cannot be connected to your own Zoho any more; its leads would have landed in your CRM.
- Sales calls on Bolna go out only from a number of the 140 series, wherever the DLT details are asked for. The Setup page says so when your own number is another one.
- The example settings no longer write out the three models, so an update can bring better ones.
- The privacy notice, the terms and the agreement template name what 3.0 keeps and who gets it: appointments with their reason, website enquiries, the messages to the client, WhatsApp and Cal.com. The template has a clause on refunds.
- The guides say what a bank, a lender or an insurer needs before it may ring its customers: a number of the 1600 series.
- The set-up checklist names the identity check for an Indian number, and counts a WhatsApp line.
- A link to the website shared in a chat shows a picture.
- A customer who promises to pay or says yes to a reminder is no longer reported to the team as a "hot lead".
- Alerts to the team name the kind of call in words, not by its internal name.

### After the update

[docs/DEPLOY.md](docs/DEPLOY.md#from-22-to-30) has all steps in their order. In short:

1. Press **Update assistants** for every client: the new voice, listening and scripts reach the voice service only then. If your settings name the old models (`BOLNA_TRANSCRIBER_MODEL`, `BOLNA_VOICE_MODEL`, `BOLNA_VOICE_ID`, `BOLNA_LLM_MODEL`), remove those lines first.
2. On the Hostinger path, take the new `deploy/hostinger-traefik.yml`, or the new settings (`SITE_EXAMPLE`, `SITE_SHOW_LINE`, `INTERAKT_TPL_CLIENT_CALL`) do not reach the app.
3. For a client whose diary is on, choose **How you meet** in the diary settings. The script says how the two sides meet; until this is changed, that is a visit, as before.
4. A client that uses Cal.com with a key keeps working. To do without the key, enter the page's address in the diary settings and remove the key.
5. Look at `/terms.html` and `/privacy.html` with your own name and details in them, and let your advocate read them.

## v2.2.0 — Books appointments, and reports every month

### New

- **The assistant books appointments** (Bolna). With the diary switched on, it looks for a free time while the caller is on the line, offers at most three, and books one after the caller has said yes to the day, the time and the name. Two callers cannot get the last place.
- **A diary for each client.** Opening times for each day, length of an appointment, how many at the same time, shortest notice, how far ahead, holidays. Appointments can be entered, moved and cancelled by hand. If something speaks against a time, you are asked first.
- **Cal.com instead**, for a client that keeps its appointments there: its own key, and the event type callers are booked into. This was built from Cal.com's documentation and tested against a stand-in, not yet against a live account.
- **The diary in a calendar app**, through a private address that can be replaced at any time.
- **Who hears of a new appointment**: your team by an alert, the client on WhatsApp if you have set that up, and the client's software by the events `booking.created`, `booking.moved` and `booking.cancelled`. The alert says when the number has another appointment coming up.
- **Time enough to book.** A call of an assistant that books may last four minutes, where a reminder was cut off after one and a half. In a trial or under a minute limit, such a call also holds that much.
- **A new result, `booked`**, for a call on which an appointment was really entered. The call lists it under `bookings`.
- **Practice calls use the diary too.** The assistant looks into the real one; the appointment is shown in the result and not entered.
- **A monthly report** in the portal: calls answered, how many of them while closed, at which hours, appointments booked, messages taken, minutes used, beside the month before. A short version goes to the client on WhatsApp from the 1st at 10 am, once for each client and month. Your team is told who got one and who did not. Your own account's report goes to your team.
- **Messages to your clients** go through a web address of yours (`CLIENT_MESSAGE_URL`, `CLIENT_MESSAGE_KEY`) or through Interakt (`INTERAKT_TPL_CLIENT_REPORT`, `INTERAKT_TPL_CLIENT_APPOINTMENT`). For each client you or the client choose the number, and whether the report and the message about appointments are wanted.
- **Personal data**: appointments are part of an export and an erasure. The name and the reason are removed `RETENTION_DAYS` after the day of the appointment.

### What it does not do

- The assistant cannot see, move or cancel appointments that were made earlier, except to change the time of one it has just booked on the same call. For anything else it takes a message.
- The customer gets no reminder, and no message when an appointment is moved or cancelled.
- Google Calendar and other calendars can show the diary; they are not read.
- ElevenLabs assistants cannot book.

### After the update

1. Nothing changes for an account until its diary is switched on. Only for a client whose calls can be handed over to a person, press **Update assistants** once: the assistant then says in Hindi that it is connecting, where the voice engine used an English sentence of its own.
2. Switch the diary on for each client that wants it ([how](docs/CLIENT-ONBOARDING.md)). The save tells the assistants by itself. Only if the note says that this did not go through, press **Update assistants** on the client's page.
3. For the reports, set `CLIENT_MESSAGE_URL` and `CLIENT_MESSAGE_KEY`, or the two templates ([how](docs/GO-LIVE.md)). On the Hostinger path, take the new `deploy/hostinger-traefik.yml`, or the new settings do not reach the app.
4. **From then on a report goes out on the 1st to every client with a number, unless it is switched off for that client.** Look through your clients before the next 1st.
5. Software that receives events must ignore kinds it does not know. If it adds up results, the new one is `booked`.

## v2.1.2 — An English caller gets English

- **English is answered in English.** The script asked for this, but at the top, and an assistant that had opened the call in Hindi stayed in it: in practice calls, 25 of 33 English sentences got a Hindi answer. The rule is now the last thing the assistant reads, with an example: none of 22. Callers who speak Hindi or Hinglish get Hindi as before. These figures are from the practice model; the model on the phone is another one, so say a few English sentences on your next test call.
- **The receptionist no longer offers to confirm an appointment.** It cannot see a diary. It notes the day and time the caller would like and says that the team will confirm it.
- **A new offer sheet** (`marketing/`): two printed pages that promise only what the software does, with blanks for your own details. The earlier one promised a hundred calls at once, full legal compliance and data kept in India. Please do not use printed copies of it.

After the update, press **Set up assistants** for each client on Bolna once, so that the assistants get the new script.

## v2.1.1 — What the first real call taught us

- **The assistant no longer reads one of its own rules aloud.** On a real call it said "Before ending the call, briefly recap and say goodbye" to the caller. How a call ends is now described instead of ordered, and the script says that the caller hears every word.
- **"Are you still there?" is asked in Hindi** by an assistant that speaks Hindi, also when the voice service takes the caller for an English one: a phone's own "please stay on the line" was enough for that.

After the update, press **Set up assistants** for each client on Bolna once, so that the assistants get the new script.

## v2.1.0 — Practise first, then go live

Everything that is needed to try the product on your own firm before you sell it: practice calls in the browser, a Setup page that says what is missing, and a [test plan](docs/FIRST-TEST.md).

### New

- **Practice calls in the browser.** Talk or type to any assistant from the console or the portal, with a free AI key (`AI_KEY`). It uses the real script and the client's real facts, and shows the result a real call would have: outcome, lead, message to the team, do-not-call entry. No phone number, no voice engine; it works in dry run, and nothing is stored, counted or billed. The voice and the AI model are not the ones used on the phone.
- **Setup page.** 13 steps for your own account, from the web address to the first real call, each worked out from the real state, with what to do next. It shows the credit left at Bolna.
- **More facts for the assistant**: prices with a note for each, documents to bring for each service, a booking link, website, city, the languages the team speaks. Facts that are still the samples of the trade are marked, and so is what does not fit.
- **Handing over to a person.** The assistant can connect a caller who asks for a person, during the hours you set (Bolna, Indian numbers).
- **A voice for each client** on Bolna: a man's, a woman's or one by name. The assistant speaks of itself to match.
- **Phone numbers are connected in the console** (Bolna): choose a rented number on the client's page. Incoming calls reach the client's receptionist, and the client's calls go out from it. Vobiz was added as a phone company.
- **Alerts by Telegram or to any web address**, beside Slack and WhatsApp, and all of them at once if you like. **Send a test alert** tries each one. For each client you choose whether the team hears only of calls that need somebody, or of every message taken on an incoming call.
- **Encrypted backups.** `GET /backup` hands out one encrypted file for another machine to fetch every night; `backup:token`, `backup:save`, `backup:check` and `backup:restore` on the command line. A restore works between file storage and Postgres in both directions. As long as the earlier storage is still there, a restore loses no do-not-call entry, people who were erased since stay erased, and API keys that were replaced since stay replaced.
- **Events to a client's software arrive more reliably.** They are kept until they are taken, tried again for about 15 hours, listed on the client's page, and can be sent again by hand. New kinds: `call.failed`, `lead.updated`, `enquiry.created` (your own account), `daily.summary` and `test`.
- **An evening summary** at 7 pm: your own account's to the team, a client's to its own software.
- **Daily warnings** to your team when less than 2 dollars of credit is left at Bolna (less than 6 once a phone number is connected, because its rent is 5), or when no backup was fetched for two days.
- **Leads page in the console, and lists you can work with.** Calls, leads, follow-ups and blocked numbers can be searched and come 50 at a time. Calls and leads can be filtered. Calls, leads and follow-ups can be saved as a file for Excel (up to 5,000 rows).
- **Screens for the phone.** Tables become cards, a number has buttons for ringing and for WhatsApp, and a note can be written when a call was followed up. A number on the do-not-call list has no such buttons.
- **Overview** starts with today, sets the month beside the same days of the month before, and lists the last alerts.

### Changed

- **Hindi script is understood** as well as Hinglish when the service looks for a request not to be called, a request about personal data, a question or a wish. Figures are in the README under "Known limits".
- **An enquiry allows sales calls for 7 days**, not without an end. This covers the form on the website and consent records whose source says "enquiry". After that, sales calls need clear consent or a new enquiry.
- **A new result, "Enquiry"**, for a caller who asked about something. "Theek hai" to a receptionist no longer counts as "Confirmed".
- **Names of results on the screen**: "Wants a person", "Asked for a later call", "Nobody spoke", "Wants no more calls". The values in the API are the same as before.
- **Newer models at Bolna**: `gpt-5.4-mini`, `saaras:v4` for listening, `bulbul:v3` for speaking.
- **On the call**: the line closes by itself after the goodbye, the question after a silence is sent in Hindi for Hindi calls, replies are set to come sooner, a "haan" does not stop the assistant, and the receptionist has up to 5 minutes and a lead call up to 4.
- **Recordings are played on the page.** The service fetches them from the voice engine for whoever is signed in and notes in the activity log who listened. The link in the API and in events now leads to this service and needs the API key. Zoho no longer gets a link.
- **"Call me tomorrow" is not forgotten.** When the assistant will not ring again by itself (an incoming call, a single call, the last try of a campaign), the call goes on the follow-up list as "Ring back", with the time if one was named, and the team is told.
- **A wrong number, or a call on which nobody spoke, is no lead** any more, and does not change a lead that is there.
- **Without credit at Bolna a campaign waits.** It is paused with the reason, and nobody counts as tried.
- **A slow alert address no longer holds up a call's result.** The events of the call are on record first, and its alerts are waited for three seconds at most. An evening summary that reached nobody is tried again every hour until midnight.
- **The alert about a website enquiry** says when the visitor asked to be called and the assistant is not ringing them.
- **Less in the server log**: an alert is noted there without what it said.
- **Checked on every change** by GitHub's own code scanner and for known holes in the packages, and once a week as well.

### Upgrading from 2.0

Nothing in storage has to be changed by hand. After the new version runs:

1. Look at your settings. Remove `BOLNA_LLM_MODEL=gpt-4.1-mini`: Bolna switches that model off on 31 December 2026. If `BOLNA_VOICE_ID` is set, every client gets that one voice and the choice for each client does nothing: remove it if you want the choice. The voice of version 2.0 (`anushka`) belongs to an older model; if it is still named there, clients get a woman's voice of the new model.
2. Update the assistants once: **Update assistants** on each client's page, or `node src/cli.js provision all` (with file storage only while the service is stopped). Until then they keep the earlier scripts, models and voice. Clients that wait for it are marked **Assistants need updating**.
3. A number that you connected in Bolna's dashboard goes on working. Connect it once in the console as well, so that it is shown there and outgoing calls use it.
4. Move fees from **Policies** to **Prices** in each client's details, and replace what is marked as a sample.
5. Set `BACKUP_KEY`, keep a copy of it away from the server, and have `GET /backup` fetched every night. Set `AI_KEY` for practice calls.
6. Website enquiries older than 7 days stop allowing sales calls at once. Record clear consent where you have it.
7. Software that receives events must ignore kinds it does not know. If it adds up results, the new one is `enquiry`. If it opens recordings, it now has to send the API key.
8. If the console looks odd right after the update, reload the page: a browser may keep the earlier files for up to an hour.

## v2.0.0 — A product you can resell

Version 1 was a single-firm middleware in front of Bolna. Version 2 is a multi-client platform with a website, a reseller console, a client portal and an API. The version 1 endpoints still answer; see "Upgrading from v1" for what an existing automation has to send.

### New

- **Clients as tenants.** Each client has its own account, API key, assistants, business facts, do-not-call list, call log and invoices. A client's key reads only that client.
- **Six trades, thirteen assistants.** CA and tax, clinics, real estate, NBFC, e-commerce, education. Each trade brings its own assistants, wording and rules (`src/verticals/`). The plan decides how many assistants a client has (3, 7 or all); changing the plan changes the client's assistants.
- **Two voice engines behind one interface.** Bolna and ElevenLabs Agents, chosen per client. Rules, call log and billing are the same for both. One voice per installation and engine.
- **Website** at `/`, **reseller console** at `/admin`, **client portal** at `/portal`. Plain HTML, CSS and JavaScript modules, no build step. Scripts load only from the site itself.
- **Calls to follow up.** A caller who asks for a person, sounds unhappy, is ready to buy, or leaves a message on an incoming call is listed until someone marks the call as handled. So is a call on which the person may have asked not to be called, or asked what data is held about them or for it to be deleted. Each entry says what to do: ring back, check the call, or answer a data request.
- **Place a call by hand** from the console or the portal, through the same rules as every other call.
- **Campaigns.** Paste a list straight from Excel or Google Sheets, or upload a file separated by commas, semicolons or tabs (Hindi column headings such as मोबाइल and नाम are understood). Set the pace, when to start and how many tries each number gets. The heading row and the row under it decide how the list is read: tabs when both hold the same number of them; otherwise semicolons when the heading has more of them than commas; otherwise commas. A comma inside a pasted heading or value, or a tab or a few semicolons that strayed into a comma file, does not change that. Rows with no valid number, a repeated number or an empty required column are left out and listed with the reason. A list in which no row has what the assistant speaks is refused, and the refusal names the columns it found ("Columns found in the file: …"). Each number is checked against the rules when it is dialled. No answer is retried; "call me later" is tried again the next day if a try is left. A problem with the whole account pauses the campaign instead of using up the list; a minute limit that is only being held by calls still in progress does not pause it, the campaign simply carries on at its next pass. Two dialer passes at the same moment ring a contact once: each contact and try is claimed by one pass, and a claim left behind by a server that stopped is taken over after 30 minutes.
- **GST billing.** Plan fee, extra minutes, setup fee (once); CGST+SGST or IGST from the client's GSTIN or state; invoice numbers in sequence per financial year, with no gap or repeat when two runs overlap; issued invoices cannot be changed; no invoice is issued until the seller's own GSTIN is set and valid; a signed, expiring link to a printable invoice; optional Razorpay pay link that marks the invoice paid when the full amount is paid through it. Invoices for the month before are issued from the 1st, and tried again each hour until every client has one; a month whose run could not finish stays on a list and is tried every hour as well, however many month-ends go by.
- **Call analysis.** Result, lead score, sentiment, rating, request for a person, opt-out and a request about personal data are worked out from what the customer said, for both engines. The customer's lines are told from the assistant's by the labels in the transcript: assistant/user, Agent/Customer, bot/human, AI/Caller.
- **Privacy.** Export or erase what is held about a number: calls, lead, consent records, campaign rows, website enquiries. After 90 days the words of a call are erased (transcript, summary, name, captured details, recording link); numbers, results, consent records and the do-not-call list are kept. A request made on a call to see or erase data is noticed, in whatever order its words come, and put on the follow-up list with an alert to your team; a person answers it, nothing is erased or sent automatically.
- **Activity log** of the main actions: clients, keys, assistants, campaigns, invoices, invoice numbers that were taken and not used (with the reason), calls placed by hand or through the API, do-not-call entries and removals (with the reason given), consent, follow-ups handled, data exports and erasures. It records the key used, not a named person.
- **Events to the client's own system** (`call.completed`, `call.opt_out`), signed, sent in the background.
- **Storage.** Postgres (including Supabase) or files, behind one interface. The Postgres schema is created on first start. File storage is for one program at a time: a second copy, or a command run beside the service, is refused with a plain message. A damaged line in a data file is set aside in a `.damaged` file and reported; a counters file that cannot be read stops the start, so invoice numbers never begin again from 1. A counters file that is missing or behind the invoices already issued does not stop the start: everything else works, no invoice number is given out until the file is put right, and no restart is needed afterwards. Do-not-call requests, consent and invoices are on disk before they are confirmed; other records within a second.
- **Scheduler** built in: campaigns, retries, data erasure, month-end invoices, payment-link retries.
- **Command line**: `doctor`, `clients`, `client:add`, `client:key`, `provision`, `webhooks`, `invoices`, `demo-data`.
- **Deployment**: a Dockerfile that runs as a non-root user; a Compose stack with Postgres and automatic HTTPS, in which the app's filesystem is read-only; and a no-build file for a Hostinger VPS with Traefik, whose container is writable because it downloads and installs the release when it starts. Both give the app 60 seconds to stop, so a call being placed and results waiting to be sent are finished first.
- **Documents**: deploy, go-live checklist, compliance, client onboarding, API reference, reseller playbook, service agreement template with a data-processing annex.

### Calling rules in this version

What the software does. Whether it is enough for your calls is for your advocate to confirm ([docs/COMPLIANCE.md](docs/COMPLIANCE.md)).

- **Do-not-call has no end date** by default. Clearly asking not to be called, on any call, blocks the number for that client and withdraws its consent. The request is recognised from the person's words in English, Hindi and Hinglish (Hindi in either script), from the assistant's own promise that the number will not be called again, or from the engine's own opt-out field. The assistant's sentence counts only as a promise without a condition, a time limit or another subject, and not as a question: "if you pay today, we will not call you again", "we will not call you again this week", "the doctor will not call you again" and "shall we stop calling you?" block nothing. "Call me later", "not interested right now", "don't bother, I will collect it", "don't call me a defaulter", "I don't call customers on Sunday" and a borrower talking about loan interest are not treated as an opt-out. A request said with "now" or "today" ("from today don't call me"), with a tag after it ("not interested, okay?"), as a wish ("ab mujhe call na aaye", "call mat dena") or about everybody ("nobody should call me again") is one.
- **The voice engine's own AI is asked too.** Every assistant is set up, on Bolna and on ElevenLabs, with the questions its script captures, among them whether the person asked not to be called again (yes, unsure, no). On Bolna these are its "Extractions"; without them it reports nothing about a call but the transcript, which is how v1 ran. A "yes" blocks the number, an "unsure" goes to a person, and a "no" never overrules the person's own words. Bolna's call summary is switched on as well. The console's **Overview** warns when the engine's AI stops answering, and an assistant that still holds what an earlier version sent is marked **Assistants need updating**.
- **An unclear request blocks nothing and goes to a person.** "Do not call me on Sundays", a pause ("don't call me for two days", "is mahine call mat karna"), one kind of call ("don't call me for offers, only for my appointments"), a question about stopping ("call karna band karoge?"), "don't call my father", "kitni baar call karoge", an old number to be replaced by a new one ("galat number hata do, sahi number yeh hai") or a "no" about calls that no rule could read put the call on the follow-up list as **Check the call**, send your team one alert, and stop the campaign from ringing that contact again by itself. The entry says what to do, and says so when the person is also waiting for a ring back.
- **A number comes off the do-not-call list only by the reseller's hand**, from the client's page or `POST /api/admin/suppression/remove`, with a written reason kept in the activity log. The record that the person withdrew consent stays, also for an entry made by an earlier version, so sales calls still need fresh consent. A client cannot remove a number.
- **`OPTOUT_SUPPRESSION_DAYS` set to a number of days** still ends every block after that long, as before. The service now warns about it at start-up, in `doctor` and at the top of the console, because a settings file copied from an older example may carry it. A block that ends this way leaves the record that the person withdrew consent, also for an entry made by an earlier version, so sales calls still need fresh consent.
- **A trial is 100 minutes in all**, incoming calls included, not 100 a month; a minute limit set for one trial client is likewise one allowance for the whole trial. A client put back on trial after it had been a paying one starts a new trial with its own allowance: the minutes it used while it paid do not count against it. Each live call sets its minutes aside before it is dialled, so calls placed at the same moment cannot pass a limit together. Simulated calls set nothing aside.
- **Sales calls need consent given for sales**, and, in production, the client's DLT entity ID and 140-series header. Consent recorded for a service purpose does not unlock them. After an opt-out, a consent reference sent with the call is not enough.
- **Do Not Disturb** is checked only when a scrub service is connected. A registered number then gets a sales call only if consent was already on record; an unreadable answer holds the call.
- **Lenders:** a client in the loans trade is called only until 7 pm (9 am to 7 pm with the default hours).
- **Three calls a day to one number**, counted exactly, also when requests arrive together.
- **A call with an empty blank is not placed.** If the script would say "your appointment with … at …" with nothing filled in, the call is refused and the answer names the missing values.
- **An assistant that is not set up on the live engine places no call**; the answer says so, and a campaign using it is paused.
- **A dial that could not be confirmed is not repeated.** It is logged, counts as one of the day's calls, and is not tried again by a campaign before the next day. If the engine's report of that call arrives later, it is matched to the campaign contact that was being rung: the contact takes the result of the real call, the "not confirmed" entry in the call list becomes that call, and the person is not rung again for that try.
- **Incoming calls to an account that is paused, closed or out of trial minutes** are still answered by the voice engine and counted. Your team is reminded at most once a day per client to detach the number at the engine.
- **Every script** opens by saying it is an AI assistant and that the call may be recorded, and forbids legal, tax, medical and financial advice. Reminder calls about money confirm who is speaking before they mention an amount.
- **Phone numbers:** ten digits (optionally with 0 or 91) are read as Indian; any other country needs `+` and the country code.

### Billing, set-up and running it

- **Call results are not lost or counted twice.** If a result cannot be processed the engine is asked to send it again, and a repeat is metered once.
- **Billing follows the month, not today's status.** Trial months carry no plan fee; the month a client becomes active is billed in full; a closed account is invoiced through the month it left and not after; a client that left and came back is not billed for the months in between. A client put back on trial after it had paid is still billed for the months it paid for; the month it goes back on trial is free, and the month it becomes active again is billed in full. A record that an earlier version set back to trial has the date of that trial written down the first time it is read, from the activity log or, failing that, from the last change of the record. A record that says neither keeps being read as a trial from the start, and when it is made active its months up to then stay trial months: nothing older is billed by surprise. Your own account is never invoiced, and its portal says so: "This is your own account, so nothing is invoiced for it."
- **A past month is billed as it was.** Its invoice uses the plan, special prices, GSTIN and state the client had in that month. A change made to put a mistake right can be marked as a correction (`"correction": true`, or the tick box "This corrects a mistake (apply to months not yet invoiced)"), and then applies to earlier months not yet invoiced as well. A GSTIN from the client's past that fails its check is not put on an invoice for that month: the GSTIN on the record today is used.
- **No invoice without the seller's GSTIN.** While `SELLER_GSTIN` is missing or not a valid GSTIN, the console, the API, the command line and the month-end run issue nothing. Drafts, statistics and the register keep working. The month-end run waits, tells your team once a day, and issues the invoices by itself once the GSTIN is set: those of every month that waited, the oldest first.
- **The month-end run finishes what it started.** A month whose run ends with invoices waiting or failed is written down and tried again every hour, with last month, until a run goes through cleanly. The daily message to your team and the notices at the top of the console's **Overview** and **Billing** name every month that waits and why. A month that was never written down is not looked for, so an installation that is upgraded does not start issuing invoices for months long past. A run made by hand for a month on the list updates it at once, also when it is made for one client only. The console counts every invoice that waits, however many there are. When the running month is issued early on purpose and an invoice is held back, the message says that the month-end run takes it up on the 1st.
- **A client GSTIN that cannot be right holds that client's invoices, and only those.** A GSTIN saved by an earlier version that fails its built-in check (or has a state code that does not exist, or is not in the form of a GSTIN) no longer reaches an invoice. The client's record keeps working; the draft, the client's page and the overview carry the sentence, for example "The GSTIN saved for Demo Realtors LLP does not pass its built-in check, so a character is probably wrong. Compare it with the client's registration certificate and correct it, or clear it to invoice this client as unregistered." Correct or clear it and the invoices that waited are issued.
- **An invoice number is never given out twice**, also when the stored counter was lost or restored from an older backup: the number already on an invoice is skipped and your team is told. In a rare failure a number can be taken and left unused; your team is told which, the activity log keeps it with the reason, and the month's register in the console and the month's CSV list it as not used.
- **The setup fee is charged once**, on the first invoice issued for the month named on the client's record or for any later month. Until then every draft from that month on shows it, with a note.
- **A paused account is resumed to what it was.** An account paused during its trial goes back on trial (**Resume trial**), not onto a paid plan.
- **Business facts and plan changes reach the assistants at once**, whether they are saved in the portal or in the console. The screen says what happened: the assistants were updated, are still being updated, or could not be updated. If they could not, your team is alerted and the account is marked **Assistants need updating** until an update succeeds; **Update assistants** is the way to try again. While dry run is on, an assistant that exists on the voice engine is sent nothing: the save says so, the account is marked without an alert, and the change goes out with the next save once dry run is off. A client renamed through the API is renamed on calls too, unless its assistants were given a name of their own; then the answer says which name they still use.
- **A client reading its invoices** through the API no longer receives the reseller's margin figures, draft notes or the payment provider's error text.
- **Issuing invoices by hand** covers a month that is over. The running month needs a deliberate extra step (`"force": true`, `--force`, or "Issue this month early" in the console); a month that has not started is refused.
- **A GSTIN is checked** when it is entered, including its check character. A client without one can be given a state.
- **Provisioning** creates the assistants that existed only as simulated ones as soon as an engine is live, and updates the rest only when something changed, including a new webhook token or address. No `--force` needed.
- **Rate limits are per API key.** Requests with a wrong or missing key are counted per address, and never use up the allowance of a valid key coming from the same address. A flood of wrong keys costs a bounded amount of work: a wrong key that is repeated is looked up once a minute, and one address gets at most its allowance plus 120 key look-ups a minute, after which a key nobody has seen is checked against a list of all client keys that is read at most once every five seconds: a valid key gets in, any other is answered `429` without a look-up. `/metrics` is rate limited too. `RATE_LIMIT_PER_MIN` must be 1 or more; anything else means the default of 120.
- **Storage problems are said in plain words.** A full or read-only disk, a lost data folder or a counters file that needs attention is answered with `503` and a sentence saying what to do, and `/ready` reports it. A file-store server that loses its data folder stops with exit code 1 so that its supervisor starts a fresh copy.
- **`demo-data`** adds sample calls for the current month to every active client, your own account and real clients included (dry run only). It reports how many sample calls it really stored, skips those already there, and ends with an error and a reason when it could store none.
- **Settings.** An empty setting means "use the built-in default". In production the service refuses to start without `INTERNAL_API_KEY` and `BOLNA_WEBHOOK_TOKEN`; nothing else is needed to start. `DRY_RUN` counts as false when it is empty or missing: keep `DRY_RUN=true` until you go live.

### Changed since v1

- **Webhook links are per assistant.** Each link carries a token derived from the client and assistant, so one client's link cannot be used to post calls for another. The single shared token from v1 is accepted only for your own account.
- **A refused call explains itself**: a plain sentence (`reason` or `error`), a `code` where there is one, and `scope`, which says whether it is about the account, the time of day or the one number.
- **Urgency needs an explicit signal.** "Abhi busy hoon" is no longer scored as a hot lead.
- n8n workflows read the service address from `TCC_VOICE_URL`, the client from `TCC_CLIENT_ID`, and send the blanks each assistant's script needs.
- Node 20 or newer. Tests run on `node:test`, against file storage and against Postgres, plus an end-to-end run.

### Fixed

- An opt-out on an outgoing call blocks the number that was dialled, not whatever number the engine reported.
- Changing a client's GSTIN changes the place of supply on the next invoice.
- Data erasure no longer stalls behind records that were already erased.
- Business facts saved in an unexpected shape (services as one line of text, incomplete questions) no longer break an assistant.

### Removed

- The single-file billing dashboard (`dashboard/`), replaced by `/admin`.
- `src/scripts/` (now commands of `src/cli.js`) and the shell smoke test (now `test/smoke.mjs`, with assertions).

### Upgrading from v1

1. Set `DATABASE_URL` (or keep file storage) and start the service. Your own account is created as `tcc`; an existing `src/config/agent-ids.json` is imported.
2. Run `node src/cli.js provision tcc` so your assistants get their new scripts and webhook links. With file storage, stop the service first.
3. In n8n, import the two workflows again and set `TCC_VOICE_URL` and `TCC_API_KEY`. The v1 endpoints and the `x-api-key` header are unchanged, but a call must now fill the blanks its script speaks: `gst_reminder` needs `return_type` and `due_date`, `lead_qualify` needs `interest`, and the name goes in `customer_name`. A call that leaves one empty is answered `400` with the names that are missing. `check_dnd` is no longer read.
4. Do-not-call entries made by v1 with a 90-day end date now block without an end date.
5. After any later update, update the assistants once (`node src/cli.js provision all`). The service marks the accounts that are behind and tells your team if you forget.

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

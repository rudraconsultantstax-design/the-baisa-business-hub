# Go-live checklist

Testing on your own firm first? [FIRST-TEST.md](FIRST-TEST.md) leads you through it step by step. This page explains each part.

Two places tell you at any time what is missing. In the console, the **Setup** page lists 16 steps, says which are done and what to do for each of the others. It works this out from the real state; nothing is ticked by hand. On the server, this command checks the whole installation:

```bash
docker compose exec app node src/cli.js doctor      # or: node src/cli.js doctor
```

If you keep data in files instead of Postgres, stop the service before you run a command: the data folder can be open in only one program at a time, and the command says so and stops if the service is running.

Seven lines of the check must pass before real calls: storage reachable, invoice numbers can be given out, `INTERNAL_API_KEY`, `BOLNA_WEBHOOK_TOKEN`, `PUBLIC_BASE_URL` is https, a voice engine is connected, and invoice numbers fit the GST limit. The last line of the output says how many of these are missing, or "Ready to take real calls." The other lines make the product complete. Four of them deserve a look before you sell to anyone: "Seller GSTIN set and valid" (no invoice is issued without it, see section 4), "Contact for data questions set" (see section 1), "Clients hear about a waiting caller" (see section 5) and "Do-not-call requests are kept for good" (it fails when `OPTOUT_SUPPRESSION_DAYS` is set, which makes every do-not-call request end after that many days; remove the setting unless you mean it).

## 1. Server (required)

- [ ] The service answers on **https** at its own host name, and `PUBLIC_BASE_URL` is set to it.
- [ ] `INTERNAL_API_KEY` and `BOLNA_WEBHOOK_TOKEN` are long random values that exist nowhere else (`openssl rand -hex 24`).
- [ ] Storage is Postgres.
- [ ] A backup leaves the server every night, and you have opened one.
- [ ] `SELLER_EMAIL` and `SELLER_PHONE` are set. The privacy page and the terms on your website name them, so that people can ask you to show or erase what is kept about them. While both are empty, those pages say that no contact has been entered yet.

**The backup.** Set `BACKUP_KEY` to a long random text (`openssl rand -hex 32`, at least 32 characters) and restart. **Keep a copy of this key away from the server: without it no backup can be opened.** `GET /backup` then hands out one encrypted file with everything in storage, to whoever sends the right token. `node src/cli.js backup:token` prints that token. The token fetches the file but cannot open it. On another machine, every night:

```bash
curl -fsS -H "Authorization: Bearer <token>" -o voice-$(date +%F).tccbackup https://<your host>/backup
```

Open one file with `node src/cli.js backup:check <file>`. It must say that the backup is complete. If no backup is fetched for two days, your team is told once a day. The server settings are not in the backup, so keep a copy of them too. Restoring and the rest: [DEPLOY.md](DEPLOY.md).

## 2. A voice engine (required: at least one)

Until an engine has a key **and** `DRY_RUN=false`, every call is simulated.

### Bolna, for Indian numbers

1. Create an account at bolna.ai and make an API key. Set it as `BOLNA_API_KEY`. A new account starts with 5 dollars of free credit. You need no other key: listening, speaking and the AI model all run through your Bolna account and are part of its price per minute.
2. Set `DRY_RUN=false` and restart. The **Setup** page now shows whether Bolna accepts the key and how much credit is left.
3. Create the assistants: `node src/cli.js provision all`, or **Set up assistants** on each client's page.
4. Rent a +91 number in Bolna's dashboard, under Phone numbers. It costs about 5 dollars a month and needs an identity check first, with one of two phone companies. **Vobiz** takes persons (PAN and Aadhaar) and firms (company PAN and GST number). **Plivo** takes private limited companies only. A number you already have with Plivo, Vobiz, Exotel or Twilio can be connected to Bolna instead. The number that test calls come from before that is one Bolna shares among its customers: nobody can ring it back.
5. Connect the number **in the console**: the client's page > **Phone number** > **Connect a number**. From then on the client's receptionist answers it, and calls to that client's customers go out from it. Do not connect it in Bolna's dashboard: then outgoing calls would not use it.

Bolna takes the rent from your credit every 30 days. If there is not more than the rent in the account on that day, the number is lost at once. Keep enough credit there. Once your own account has a number, or `BOLNA_FROM_NUMBER` is set, your team is warned once a day while less than 6 dollars are left; without one, under 2 dollars.

**Before you have a number** you can already test. A trial account at Bolna rings only mobiles that were verified with a code in its dashboard ([FIRST-TEST.md](FIRST-TEST.md), stage 2).

About step 3: the plain command is enough. Every assistant that so far existed only as a simulated one is created at the engine now, and assistants that are already real are updated. No extra option is needed. After an upgrade from an earlier version, the first run reports every assistant as "updated" once; that is expected. To check, open a client's page in the console: under **Assistants**, the column "On the voice engine" should say **Live** for each one.

About step 5: the assistants have to be set up first, because the number needs a receptionist to answer it. One number belongs to one client. The console says when a number is taken, and it sets the client's assistants up for the phone company of the number by itself. **Disconnect** takes the number off again; it stays in your Bolna account and is still charged there.

**A number for everybody.** Clients without a number of their own call from the one in `BOLNA_FROM_NUMBER`. Set `BOLNA_TELEPHONY_PROVIDER` to its phone company: `plivo` (the default), `vobiz`, `exotel` or `twilio`.

**The models.** The defaults are `gpt-5.4-mini` for the AI (`BOLNA_LLM_MODEL`), `syl` for listening (`BOLNA_TRANSCRIBER_MODEL`) and `sonic-3.6` for speaking (`BOLNA_VOICE_MODEL`). You need not set them; [VOICE.md](VOICE.md) says why these. **If your settings still say `BOLNA_LLM_MODEL=gpt-4.1-mini`, remove that line and update the assistants: Bolna switches that model off on 31 December 2026.** While that line is there, the service warns you at start-up, in `doctor` and on **Overview**. After changing a model, choose **Update assistants** for each client, or run `node src/cli.js provision all`.

**The voice** is chosen for each client on its page under **More** > **Edit details** > **Voice**: a man's, a woman's, or one by name. The assistant speaks of itself as a man or a woman to match. `BOLNA_VOICE_ID` sets one voice for every client and switches that choice off.

Until an assistant is live, a call with it is refused ("This assistant has not been set up on the live calling service yet") and a campaign that uses it is paused.

Creating or updating an assistant also sets up, at Bolna, the questions its AI answers after every call: did the person ask not to be called again, do they need a person, did they confirm, when will they pay, and so on. You see them in Bolna's dashboard under the assistant's **Extractions**, in the category "Call result". Leave that category as it is; an update puts it right again. Questions of your own go in another category and are not touched. Do not give "Call result" a minimum call length: a call that ends with "stop calling me" is a short one. Bolna may charge for this extra reading of each call; its price list says how much. If the questions could not be set up, the assistant itself still works, the answer of `provision` says "error" with the reason, and the account is marked **Assistants need updating**: run the command again.

Each assistant's webhook link is set for you when it is created. `node src/cli.js webhooks <clientId>` prints the links if you ever need to paste one by hand. If you later change `BOLNA_WEBHOOK_TOKEN` or `PUBLIC_BASE_URL`, run `node src/cli.js provision all` again so the engine gets the new links. The private addresses of the clients' diaries for calendar apps change too: give them the new ones, which stand under **Diary** > **See it in your calendar app**.

**The diary.** An assistant on Bolna can look into the client's diary during a call and book appointments. It is off until it is switched on for a client ([CLIENT-ONBOARDING.md](CLIENT-ONBOARDING.md), step 3), and it needs no setting on the server. Switching it on tells the assistants by itself. Press **Update assistants** only if the note after saving says that they could not be told, or that the service is in test mode. During the call Bolna asks this service for free times, so the server has to be reachable at `PUBLIC_BASE_URL`. When it is not, the assistant notes the wished time instead.

### ElevenLabs Agents

1. Copy an API key with Agents access to `ELEVENLABS_API_KEY`.
2. ElevenLabs > Agents > Phone numbers: import a Twilio number or connect a SIP trunk. Put its id in `ELEVENLABS_PHONE_NUMBER_ID` and set `ELEVENLABS_TELEPHONY` to match: `twilio`, `sip` or `exotel`.
3. ElevenLabs > Agents > Settings > Webhooks: add a post-call webhook to `https://<your host>/webhooks/elevenlabs`. Copy its signing secret to `ELEVENLABS_WEBHOOK_SECRET`. Without the secret, call results from ElevenLabs are refused.
4. Choose a voice that speaks Hindi and set `ELEVENLABS_VOICE_ID`. It is used for every ElevenLabs assistant on this installation. On each such client's page, set **More** > **Edit details** > **Voice** to a man's or a woman's voice to match: here it decides only how the assistant speaks of itself ("raha hoon" or "rahi hoon").
5. Set `DRY_RUN=false` and restart. Then, in the console, open the client's page > **More** > **Edit details**, choose "Elevenlabs" under **Voice engine**, press **Save changes**, and then press **Set up assistants**.

Numbers for ElevenLabs are connected in ElevenLabs, not in this console. Handing a call over to a person and booking in the diary work only with Bolna. Check ElevenLabs' current plans for the call volume you expect.

## 3. Rules for sales calls (before any sales campaign)

Service calls to a client's own customers (appointment, delivery, due-date reminders) are not asked for any of this by the software. Sales calls (lead follow-up, win-back, abandoned cart) are.

- [ ] The client is registered on a telecom operator's **DLT** portal. On the client's page > **More** > **Edit details**, enter both the **DLT entity ID** and the **DLT 140-series header**. If either is missing, sales calls are refused.
- [ ] The number the sales calls go out from is itself of the **140 series**: it begins with `+91140`. The client gets it from its telecom company with the registration; enter it on the client's page > **More** > **Edit details** > **Number for sales calls**. Only sales calls go out from it; reminders keep the ordinary number, and nobody can ring a 140 number. On Bolna the software refuses a sales call that would go out from any other number. For ElevenLabs it does not know the number, so look there yourself. The 140 number has to be in the same Bolna account and with the same phone company as the client's other number, because an assistant is set up for one phone company.
- [ ] Every number in a sales campaign has **recorded consent** (`POST /api/v1/consent`, a column named `permission` in the list, or one `consent_ref` for the whole campaign).
- [ ] Consent that comes only from an **enquiry** counts for 7 days: the form on your website, or a consent record whose source contains "enquiry". After that, sales calls to that person are refused until clear consent is recorded or they enquire again.
- [ ] Optional: a DND scrub service in `DND_SCRUB_URL`. Without one, the software does not look at the Do Not Disturb register.

**Lenders.** Banks and other lenders under the Reserve Bank need a number of another series, 1600, even to remind their own customers. The software does not check that. Do not sell outgoing calls to a lender without such a number and your advocate's word ([COMPLIANCE.md](COMPLIANCE.md#banks-lenders-and-insurers-the-1600-series)).

For every kind of automated call, sales or not: tell your telecom company beforehand that you make such calls, and from which numbers. Calls that were not declared are treated as spam. Ask the company the number comes from (on Bolna: Bolna's support), keep the answer, and write the day on the client's page under **More** > **Edit details**.

This is what the software asks for. Whether a call counts as a sales call, and what registration, consent and scrubbing your clients need, is for your advocate to confirm. See [COMPLIANCE.md](COMPLIANCE.md).

## 4. Getting paid

- [ ] `SELLER_GSTIN` is set to your own valid GSTIN. **Without it no invoice is issued**, by the console, the API, the command line or the month-end run: each says what to set, and `doctor` shows "Seller GSTIN set and valid" as failed. Drafts, statistics and the register keep working. Your state, and with it CGST+SGST or IGST, is taken from the GSTIN.
- [ ] Your address, and bank or UPI details, are set. They print on every invoice.
- [ ] `INVOICE_PREFIX` has 5 characters or fewer (letters, digits, `-`, `/`). With a longer one no invoice is issued.
- [ ] Confirm the SAC code (`SAC_CODE`, default 998319) with your CA.
- [ ] Every client has a GSTIN, or a state in the **State, for GST** box on its page. Without either, the invoice assumes the client is in your state, and the draft says so under "Check before issuing".
- [ ] Optional: Razorpay keys, so each invoice carries a Pay link. Add the webhook `https://<your host>/webhooks/razorpay` for the event `payment_link.paid`, and its secret in `RAZORPAY_WEBHOOK_SECRET`.

**Automatic.** From the 1st of each month (India time) the service issues the invoices for the month before. It tries every hour until every client has one; if a client's invoice fails, your team is alerted once a day and the rest are still issued. `AUTO_INVOICE=false` turns this off.

A month whose run ends with invoices waiting or failed is written down, and the hourly run comes back for every such month, the oldest first, together with last month, however many month-ends have gone by. The month comes off the list when a run goes through cleanly. The console says which months are open at the top of **Overview** and **Billing**, under "Needs putting right", for example "3 invoices are waiting to be issued: 2 for October 2026, 1 for November 2026. The month-end run comes back for these months, the oldest first, every hour and issues them by itself once what holds them back is put right."

While `SELLER_GSTIN` is missing or not valid, the month-end run issues nothing and waits. Your team is told once a day which invoices are waiting, for every month that waits, in one message. Once the GSTIN is set and the service restarted, the next hourly run issues them by itself, also those of a month before last.

**A client GSTIN that needs correcting.** A client's GSTIN saved by an earlier version that fails its built-in check holds back that client's invoices and nobody else's. The draft, the client's page and the notices say why: "The GSTIN saved for <client> does not pass its built-in check, so a character is probably wrong. Compare it with the client's registration certificate and correct it, or clear it to invoice this client as unregistered." Correct or clear it, and the next hourly run issues what waited. Issuing by hand for the month says how many were issued and how many are waiting ("3 issued, 1 waiting"), with the sentence for each one that waits.

Only months the run wrote down are tried again. A month that was already long past when this version was installed, or one you issued only by hand, is not: issue it from **Billing** or the command line.

If storage cannot give out an invoice number (with file storage: the `counters.json` file is missing or behind the invoices already issued, see [DEPLOY.md](DEPLOY.md)), the run stops at the first client and says what to put right; the console overview shows the same sentence under "Needs putting right".

**By hand.** Console > **Billing**, and choose the month.

- A month that is over shows **Issue invoices**.
- The month that is still running shows **Issue this month early** instead. It asks you to tick a box first, because minutes used after that will not be billed for that month.
- A month that has not started shows neither.

From the command line, `node src/cli.js invoices --finalize` issues last month. The running month needs `--force` as well; a month that has not started is refused.

An issued invoice cannot be changed. Its date and due date are India-time dates, and its number comes from the series of the financial year of the invoice date. A number is never used twice. In a rare failure at the moment of issuing, a number can be taken and left unused. Your team is told which one, the **Activity log** keeps it ("Took an invoice number that was not used") with the reason, and the month's **Billing** page lists it under "Invoice numbers that were not used", as does the month's CSV (status `not used`, reason in the last column, `note`), so the gap in the series can be explained.

**What a month is billed at.** A past month is invoiced with the plan, special prices, GSTIN and state the client had in that month. A client that left and came back is not billed for the months in between. A paying client put back on trial is still billed for the months it paid for; the month it goes back on trial is free, and the month it becomes active again is billed in full. Your own account is never invoiced. If a value on the client's record was simply wrong, correct it with **This corrects a mistake (apply to months not yet invoiced)** ticked.

**Setup fee.** Set the month in **Charge setup fee in** on the client's page. The fee is charged once, on the first invoice issued for that month or for any later month. Until an invoice carries it, every draft from that month on shows the fee with a note.

**The advance payment.** Your offer asks for the setup fee and the first month in advance. The software knows nothing of that payment:

1. When the money comes, ask your CA what to give the client for it. Under GST that is normally a receipt voucher, not an invoice.
2. On the 1st of the next month the first invoice is issued by itself, with the full monthly fee and the setup fee. The client sees it in its portal as not paid, with a Pay link if you use Razorpay.
3. So open **Billing** that morning and press **Mark paid** on this invoice, before the client pays a second time. If minutes beyond the plan are on it, tell the client first what is left to pay, and press the button when that has come in.

From the second invoice on, a month is paid after it is over, as the invoice says, unless you agree something else with the client.

**Payment links.** An invoice is marked paid by itself only when the full total is paid through the link sent with that invoice; for any other payment your team is alerted to check it. If the link cannot be created when an invoice is issued, the invoice is still issued, your team is told once, and the link is tried again every hour. Otherwise mark an invoice paid by hand: Billing > **Mark paid**.

## 5. Alerts for your team

- [ ] At least one of these ways is set up, so that hot leads and callers asking for a person reach someone in minutes. You can use several at once; each alert goes to all of them.

| Way | Settings | How |
|---|---|---|
| Telegram (free) | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Make a bot with @BotFather, open the chat with it and press Start. Both settings are needed |
| Any web address of yours, for example n8n or Make, which can pass it on to WhatsApp | `TEAM_ALERT_URL`, and `TEAM_ALERT_KEY` if the receiver should be able to check who sent it | Use the final address. One that passes on to another address loses the message |
| Slack | `SLACK_WEBHOOK_URL` | A webhook link from Slack |
| WhatsApp through Interakt | `INTERAKT_API_KEY`, `ESCALATION_WHATSAPP`, `INTERAKT_TPL_TEAM_ALERT` | Needs an approved template with one blank |

- [ ] **Setup** > **Send a test alert** was pressed and the message arrived. **This sends a real message, also while calls are still simulated.** For each way it says "Sent" or what is wrong.

All other alerts are sent only when `DRY_RUN=false`. Without a way to send them, the same calls still stand on **Overview** in the console and the portal, and under **Calls** > **Show** > **To follow up**.

**Which calls raise an alert** is set for each client, on its page under **Alerts and connections** > **Alerts and summary**: "Only calls that need somebody", or "Every message taken on an incoming call". With the first choice, an alert goes out for hot leads, unhappy callers, and callers who ask for a person or a call back; a caller who only leaves a message is on the list to follow up, without an alert. Where a number for connecting callers to a person is set, the alert about a caller who asked for a person adds that the assistant may have connected them already: Bolna does not report whether it did.

**The evening summary.** At 7 pm your own account's figures for the day go to the team the same way: calls answered, hot leads, who is still waiting. A client's summary goes to its own software, if its address is set. A day without calls, and with nobody waiting, sends nothing. If the message to the team does not get through, it is tried again every hour until midnight. The summary can be switched off in the same place.

**A client's own software.** Results go to the address under **More** > **Edit details** > **Send call results to**. **Send a test event** on the client's page, under **Alerts and connections**, shows whether it arrives. What is not taken is tried again after about 1 minute, 5 minutes, 30 minutes, 2 hours and 12 hours; then your team is told, and **Send again** beside the event sends it once more.

**Messages to your clients.** Three WhatsApp messages can go to the business itself:

- one for each **caller who waits for an answer**, at once after the call: who rang, what they want and when to ring back. It goes out when somebody has to ring the caller or do what was agreed, or for every message, if that is chosen for the alerts. A call that only has to be checked, a question about personal data and a new do-not-call entry are told to your team only;
- one for each **appointment** the assistant booked on a call;
- the **report** of the month, on the 1st.

They come from your WhatsApp number and go to the client's number for them, or to its contact number, if that is an Indian number. The client can switch off each of them in its portal under **Report**. If the message about a waiting caller or a report could not be sent, your team is told. **Nobody is told when a message about an appointment could not be sent**: your team's own alert about that appointment comes all the same, and it stands in the diary.

- [ ] **Before your first client starts**, the message about a waiting caller works. It is what a client pays for: without it a client learns of a caller only in its portal, or when you ring. Set up one of these two ways. While it is missing, **Setup** and `doctor` say so.

| Way | Settings | How |
|---|---|---|
| A web address of yours, for example n8n or Make, which sends the message on WhatsApp | `CLIENT_MESSAGE_URL`, and `CLIENT_MESSAGE_KEY` so that it can check who sent it | One address for all three. It has to answer `{"ok": true}` once the message is on its way ([DEPLOY.md](DEPLOY.md#messages-to-your-clients-through-n8n)) |
| Interakt | `INTERAKT_API_KEY`, `INTERAKT_TPL_CLIENT_CALL`, `INTERAKT_TPL_CLIENT_APPOINTMENT`, `INTERAKT_TPL_CLIENT_REPORT` | The names of three approved templates, with 5, 5 and 8 blanks. A message without a template is not sent |

- [ ] The three templates are approved by Meta, the one about a waiting caller first. `.env.example` has a ready text for each and says what goes into which blank. Approval is up to Meta and can take time, so hand them in before you look for your first client.
- [ ] You sent one report by hand to your own mobile and it arrived ([FIRST-TEST.md](FIRST-TEST.md), stage 3).

The reports go out from the 1st of each month between 10 am and 8 pm, once for each client, and until the 5th if the server was down. **Every client with a number gets one, unless it is switched off for that client** (**Report** on the client's page or in its portal, under **On the 1st by WhatsApp**). A month without calls sends nothing. Afterwards your team gets one message that says who got a report and who did not. Your own account's report goes to your team. In a dry run nothing is sent.

## 6. Practice, then the first real call

**Practice calls in the browser** need no phone number, no voice engine and no credit, and work while calls are simulated. Set `AI_KEY` to a free key from Google (aistudio.google.com/apikey) or Groq (console.groq.com) and restart. Then choose **Practice call** in the console's menu, or on a client's page, and talk to an assistant. Clients have the same page in their portal, with 80 answers a day each. The script, the business facts and the way the result is worked out are the real ones; the voice and the AI model are not. Nothing is stored, counted or billed. Microsoft Edge has the best free Hindi voices. Use made-up details: what is said goes to the browser's maker and to the AI service.

**The first real call.** Use a mobile number that your own account will not need to call again: step 4 puts it on the do-not-call list. You can take it off again from your account's page (**Phone number** > **Do not call** > **Remove from do-not-call list**, with a written reason).

1. Console > **Clients** > your own account > **Assistants** > **Place a call** beside "Feedback / CSAT". Enter the mobile number.
2. Answer it. Say "mujhe manager se baat karni hai".
3. Shortly after you hang up, the call appears under **Calls** with its transcript, and the number stands on **Overview** as somebody who is waiting. Beside **Why** it says "Asked for a person".
4. Place the call again and say "mujhe dobara call mat karna". Try a third call. It is refused: "Not placed. This number asked not to be called. It is on the do-not-call list."

5. In Bolna, open that last call and look for "Call result" > `opt_out` = `true` in its extracted data. This shows that the voice engine's own AI is asked as well. If the category is missing there, run `node src/cli.js provision all` again and read its answer.

When those five things happen, calls, results and the do-not-call rule are working end to end.

## What only you can do

These need your identity, your money, your signature or your advocate, so no software can do them for you:

| Item | Where |
|---|---|
| Bolna account, API key, credit | bolna.ai |
| A +91 number, and the identity check for it | Bolna's dashboard, with Vobiz or Plivo |
| Telling your telecom company that you make automated calls | Your telecom company |
| A free AI key for practice calls | aistudio.google.com or console.groq.com |
| A copy of `BACKUP_KEY`, kept away from the server | Your password store |
| DLT registration and a 140-series number for each client that makes sales calls | The client's telecom company and its DLT portal |
| WhatsApp templates for messages to your clients, approved by Meta | Interakt, or whatever sends your WhatsApp messages |
| ElevenLabs plan and phone number, if used | elevenlabs.io |
| Razorpay live keys | Razorpay dashboard |
| GSTIN, bank details, SAC confirmation | Your CA |
| A check that the built-in calling rules fit your calls | Your advocate |
| A signed service agreement with each client | [template](legal/SERVICE-AGREEMENT-TEMPLATE.md), reviewed by your advocate |

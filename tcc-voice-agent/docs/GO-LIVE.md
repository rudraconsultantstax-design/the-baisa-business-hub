# Go-live checklist

Run this at any time. It tells you what is missing:

```bash
docker compose exec app node src/cli.js doctor      # or: node src/cli.js doctor
```

If you keep data in files instead of Postgres, stop the service before you run a command: the data folder can be open in only one program at a time, and the command says so and stops if the service is running.

Seven lines of the check must pass before real calls: storage reachable, invoice numbers can be given out, `INTERNAL_API_KEY`, `BOLNA_WEBHOOK_TOKEN`, `PUBLIC_BASE_URL` is https, a voice engine is connected, and invoice numbers fit the GST limit. The last line of the output says how many of these are missing, or "Ready to take real calls." The other lines make the product complete. Two of them deserve a look before you sell to anyone: "Seller GSTIN set and valid" (no invoice is issued without it, see section 4) and "Do-not-call requests are kept for good" (it fails when `OPTOUT_SUPPRESSION_DAYS` is set, which makes every do-not-call request end after that many days; remove the setting unless you mean it).

## 1. Server (required)

- [ ] The service answers on **https** at its own host name, and `PUBLIC_BASE_URL` is set to it.
- [ ] `INTERNAL_API_KEY` and `BOLNA_WEBHOOK_TOKEN` are long random values that exist nowhere else (`openssl rand -hex 24`).
- [ ] Storage is Postgres and a daily backup leaves the server.

## 2. A voice engine (required: at least one)

Until an engine has a key **and** `DRY_RUN=false`, every call is simulated.

### Bolna, for Indian numbers

1. Create a Bolna account and add credit. Copy the API key to `BOLNA_API_KEY`.
2. In Bolna, connect a telephony account (Plivo, Exotel or Twilio) and buy or port a +91 number. Put it in `BOLNA_FROM_NUMBER`.
3. In Bolna's provider settings, add your speech and model keys (Sarvam for the voices, your LLM provider).
4. Set `DRY_RUN=false`, restart, then create the assistants: `node src/cli.js provision all`.
5. In Bolna, point the number's incoming calls at the **receptionist** assistant.

About step 4: the plain command is enough. Every assistant that so far existed only as a simulated one is created at the engine now, and assistants that are already real are updated. No extra option is needed. After an upgrade from an earlier version, the first run reports every assistant as "updated" once; that is expected. To check, open a client's page in the console: under **Assistants**, the column "On the voice engine" should say **Live** for each one.

Until an assistant is live, a call with it is refused ("This assistant has not been set up on the live calling service yet") and a campaign that uses it is paused.

Creating or updating an assistant also sets up, at Bolna, the questions its AI answers after every call: did the person ask not to be called again, do they need a person, did they confirm, when will they pay, and so on. You see them in Bolna's dashboard under the assistant's **Extractions**, in the category "Call result". Leave that category as it is; an update puts it right again. Questions of your own go in another category and are not touched. Do not give "Call result" a minimum call length: a call that ends with "stop calling me" is a short one. Bolna may charge for this extra reading of each call; its price list says how much. If the questions could not be set up, the assistant itself still works, the answer of `provision` says "error" with the reason, and the account is marked **Assistants need updating**: run the command again.

Each assistant's webhook link is set for you when it is created. `node src/cli.js webhooks <clientId>` prints the links if you ever need to paste one by hand. If you later change `BOLNA_WEBHOOK_TOKEN` or `PUBLIC_BASE_URL`, run `node src/cli.js provision all` again so the engine gets the new links.

### ElevenLabs Agents

1. Copy an API key with Agents access to `ELEVENLABS_API_KEY`.
2. ElevenLabs > Agents > Phone numbers: import a Twilio number or connect a SIP trunk. Put its id in `ELEVENLABS_PHONE_NUMBER_ID` and set `ELEVENLABS_TELEPHONY` to match: `twilio`, `sip` or `exotel`.
3. ElevenLabs > Agents > Settings > Webhooks: add a post-call webhook to `https://<your host>/webhooks/elevenlabs`. Copy its signing secret to `ELEVENLABS_WEBHOOK_SECRET`. Without the secret, call results from ElevenLabs are refused.
4. Choose a voice that speaks Hindi and set `ELEVENLABS_VOICE_ID`. It is used for every ElevenLabs assistant on this installation.
5. Set `DRY_RUN=false` and restart. Then, in the console, open the client's page > **Edit details**, choose "Elevenlabs" under **Voice engine**, press **Save changes**, and then press **Set up assistants**.

Check ElevenLabs' current plans for the call volume you expect.

## 3. Rules for sales calls (before any sales campaign)

Service calls to a client's own customers (appointment, delivery, due-date reminders) are not asked for any of this by the software. Sales calls (lead follow-up, win-back, abandoned cart) are.

- [ ] The client is registered on a telecom operator's **DLT** portal. On the client's page > **Edit details**, enter both the **DLT entity ID** and the **DLT 140-series header**. If either is missing, sales calls are refused.
- [ ] Every number in a sales campaign has **recorded consent** (`POST /api/v1/consent`, a `consent_ref` column in the list, or one `consent_ref` for the whole campaign).
- [ ] Optional: a DND scrub service in `DND_SCRUB_URL`. Without one, the software does not look at the Do Not Disturb register.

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

**Payment links.** An invoice is marked paid by itself only when the full total is paid through the link sent with that invoice; for any other payment your team is alerted to check it. If the link cannot be created when an invoice is issued, the invoice is still issued, your team is told once, and the link is tried again every hour. Otherwise mark an invoice paid by hand: Billing > **Mark paid**.

## 5. Alerts for your team

- [ ] `SLACK_WEBHOOK_URL`, or WhatsApp through Interakt (`INTERAKT_API_KEY`, `ESCALATION_WHATSAPP` and `INTERAKT_TPL_TEAM_ALERT`), so hot leads and callers asking for a person reach someone in minutes.

Alerts are sent only when `DRY_RUN=false`. Without them, the same calls still appear in the console and the portal under **Calls to follow up**.

## 6. First real call

Use a mobile number that your own account will not need to call again: step 4 puts it on the do-not-call list. You can take it off again from your account's page (**Do not call** > **Remove from do-not-call list**, with a written reason).

1. Console > **Clients** > your own account > **Assistants** > **Place a call** beside "Feedback / CSAT". Enter the mobile number.
2. Answer it. Say "mujhe manager se baat karni hai".
3. Shortly after you hang up, the call appears under **Calls** with its transcript, and the number appears on **Overview** under **Calls to follow up**, marked **Ring back**.
4. Place the call again and say "mujhe dobara call mat karna". Try a third call. It is refused: "Not placed. This number asked not to be called. It is on the do-not-call list."

5. In Bolna, open that last call and look for "Call result" > `opt_out` = `true` in its extracted data. This shows that the voice engine's own AI is asked as well. If the category is missing there, run `node src/cli.js provision all` again and read its answer.

When those five things happen, calls, results and the do-not-call rule are working end to end.

## What only you can do

These need your identity, your money, your signature or your advocate, so no software can do them for you:

| Item | Where |
|---|---|
| Bolna account, API key, credit | bolna.ai |
| A +91 number (KYC with the telephony provider) | Plivo / Exotel / Twilio |
| DLT registration of each client that makes sales calls | The client's telecom operator's DLT portal |
| ElevenLabs plan and phone number, if used | elevenlabs.io |
| Razorpay live keys | Razorpay dashboard |
| GSTIN, bank details, SAC confirmation | Your CA |
| A check that the built-in calling rules fit your calls | Your advocate |
| A signed service agreement with each client | [template](legal/SERVICE-AGREEMENT-TEMPLATE.md), reviewed by your advocate |

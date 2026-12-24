# Onboarding a client

From signed agreement to first live call. The steps in the console take under an hour when the client has its list of facts ready; connecting the phone number takes as long as the telephony provider needs.

## Before you start: collect this from the client

| Ask for | Why |
|---|---|
| Legal name, GSTIN (if registered), billing address | The invoice. The GSTIN decides CGST+SGST or IGST. |
| If there is no GSTIN: the state the client is in | Without it the invoice assumes the client is in your state. |
| Trade and plan | Which assistants they get |
| Working hours, address, services, and the ten questions callers ask most, with answers | Everything the assistant is told it may say |
| Prices with a note for each, and the documents to bring for each service | It names a price only from this list. Without prices it is told to name none and to leave the answer to the team |
| A booking link, if they have one | It offers to have the link sent on WhatsApp; a person has to send it |
| A man's or a woman's voice, and the languages the team speaks | The assistant speaks of itself to match the voice |
| A number for callbacks that callers may be told | What the assistant says when somebody wants to ring back |
| If callers may be connected to a person during the call: that person's number, and the hours | Bolna only, Indian numbers only. Without it the assistant takes a message |
| The number callers should dial, or that calls should come from | Telephony set-up |
| For sales calls only: DLT entity ID and 140-series header; how consent is collected | Without both DLT details, and consent for each number, sales calls are refused |
| Signed service agreement | [Template](legal/SERVICE-AGREEMENT-TEMPLATE.md), reviewed by your advocate |

## 1. Create the account

Console > **Clients** > **Add client**. Enter the business name, type of business, plan and voice engine. Under **Start as**, choose "Free trial (100 minutes in all)" or "Paying from today". Enter the GSTIN, or, for a client without one, its state.

You are shown the client's **API key** once, with its event signing secret. Save both. Send the key to the client by a private channel; it is their portal sign-in.

Command line, if you prefer:

```bash
node src/cli.js client:add --name="Demo Dental Care" --vertical=clinic --tier=growth --gstin=08ABCDE1234F1Z0
```

A GSTIN is checked when you enter it, including its built-in check character, so a mistyped one is refused. With file storage, stop the service before you run a command; on Postgres (Docker Compose: `docker compose exec app node src/cli.js …`) there is no need.

## 2. Teach it the business

Client's page > **Edit details**, under "What the assistant knows". Or let the client do it in the portal under **What it knows**: hours, address, services, prices, documents, booking link, questions and answers, the callback number, and the number for connecting a caller to a person.

Write fees under **Prices**, one in a line: `ITR filing, salaried | Rs 1,499 | one Form 16`. Do not put them under Policies. Documents go in the same way: the service, then `|`, then what to bring. While hours, services or answers are still the samples of the trade, the page says "These are samples, and callers are told them." Replace them before the first call. If the list is too long for one assistant, the page says "Not everything fits." and what is left out.

The assistant is told to answer only from these facts, and to say that the team will confirm anything else on WhatsApp. So the quality of the first week depends on this list more than on anything else.

Saving the facts under **Edit details** sends them to the voice engine by itself, and the console says what happened: "Saved. The assistants have been updated: calls from now on use the new details.", or that they are still being updated, or, in a dialog headed "Saved, but the assistants were not updated", that calls still use the earlier details. Only in that last case is there something to do: press **Update assistants** (in the dialog or on the client's page) to try again. When nothing the assistants say was changed, the console answers "Saved." and nothing is sent. (The button reads **Set up assistants** until every assistant exists on the client's engine.) Use **Read script** on any assistant to see exactly what it is told to say. Then press **Practice call** on the client's page and ask it three of the client's own questions in the browser: this costs nothing and works before there is a number. The client can do the same in its portal.

When a client changes its facts in the portal, the change is saved and sent to the voice engine straight away. The portal tells the client what happened: the assistants were updated, are still being updated, or could not be updated just now. If the update fails, calls go on using the earlier details, your team is alerted, and the client's page shows the tag **Assistants need updating** until you press **Update assistants** there (or run `node src/cli.js provision all`) and it works. The client does not need to save again. The change is listed in the **Activity log**.

## 3. Connect the phone number

- **On Bolna**: rent a number for the client in your Bolna account (Phone numbers). Press **Set up assistants** on the client's page first, then **Phone number** > **Connect a number**, choose it and press **Connect this number**. The client's receptionist answers it from then on, and the client's outgoing calls leave from it. Do this in the console, not in Bolna's dashboard: a number connected there is not used for outgoing calls. This needs real calls to be switched on (`DRY_RUN=false`).
- **If the client keeps its existing number**, set call forwarding from it to the new number (always, or when it is busy or not answered). Try it once, and look under **Calls** whether the caller's own number is shown.
- **A client on Bolna without a number of its own** can still make calls: they leave from the shared number in `BOLNA_FROM_NUMBER`, if you have set one. Nobody can ring its receptionist.
- **On ElevenLabs**: connect the number to the client's receptionist in ElevenLabs' dashboard. Outgoing calls leave from the number in `ELEVENLABS_PHONE_NUMBER_ID`. For a client's own number, set its ElevenLabs phone number id as `enginePhoneNumberId` on the client (`PATCH /api/admin/clients/<id>`).

## 4. Test with the client on the line

Use a mobile number the client will not need its assistant to call again: step 4 puts it on the client's do-not-call list. You can take it off afterwards (client's page > **Do not call** > **Remove from do-not-call list**, with a written reason), but the note that the person withdrew consent stays, so sales calls to that number would need fresh consent.

Before that, hold one or two practice calls together (**Practice call** on the client's page): wrong facts show up there without a phone call.

1. Call the client's number. Ask two of their ten questions, and one thing that is not on the list.
2. Client's page > **Assistants** > **Place a call** beside a reminder assistant, to that mobile. (Also: console or portal > **Calls** > **Place a call**.) Fill in the blanks the dialog asks for; a call with an empty required blank is not placed.
3. On that call, say "manager se baat karni hai". Show them the entry under **Calls to follow up**, on the portal's **Overview**. The column **What to do** says **Ring back**. In the portal it is closed with **Mark as called back**, with a note if you like. The number beside it has buttons for ringing and for WhatsApp.
4. Say "dobara call mat karna" on another call. Show them the number in the portal under **Do not call**.

Tell the client what the list of calls to follow up holds. **Ring back** and **Message**: someone is waiting for a call. **Check the call**: the person may have asked not to be called, or not at certain times; nothing was blocked, so someone should listen and, if the person wants no more calls, block the number. **Data request**: the person asked what is held about them or asked for it to be deleted; someone answers with the tools under **Do not call** > "A customer's data request". The last two are closed with **Mark as handled**.

If calls are still simulated (dry run), steps 2 to 4 only log a simulated call: nobody's phone rings and nothing can be said. Practice calls work all the same. See [GO-LIVE.md](GO-LIVE.md).

## 5. Hand over

Give the client:

- The portal address (`https://<your host>/portal`) and their key.
- One sentence: "Open it every morning and call back the people listed at the top."
- For their developer, if they have one: [API.md](API.md), and the event signing secret if you set **Send call results to** on their page. Press **Send a test event** there and look at the answer together: it says in words whether it arrived.

Then decide with the client, on its page under **Alerts and summary**: should your team be told only about calls that need somebody, or about every message taken on an incoming call? And should the figures of the day go to the client's software at 7 pm?

**While on trial.** A trial has 100 minutes in all, for the whole trial, not for each month. Calls the assistant answers count too. When they are used up, outgoing calls are refused until the account is made a paying one; incoming calls are still answered. A trial pays no plan fee and no extra-minute charge. A minute limit you set for one trial client works the same way: one allowance for the whole trial.

**When the trial ends.** Client's page > **Edit details** > **Status** > **Active**. The month in which the account becomes active is billed in full; the trial months before it are not charged a plan fee. To bill the setup fee, choose the month under **Charge setup fee in**. It is charged once, on the first invoice issued for that month or for any later month. Until then every draft from that month on shows the fee, with a note saying which invoice it will go on.

**Pause and resume.** **Pause calling** on the client's page stops outgoing calls. Incoming calls are still answered by the voice engine, and a paying account that is paused is still invoiced its plan fee each month. Resuming puts the account back to what it was when it was paused. For a paying account the button reads **Resume calling**. For an account paused during its trial it reads **Resume trial**: the account goes back on its trial and nothing is billed until you set **Status** to **Active**.

**Changing the plan, a price, the GSTIN or the state.** A change under **Edit details** applies from now on. An invoice for an earlier month that has not been issued yet still uses what was on record in that month. If the old value was simply wrong, tick **This corrects a mistake (apply to months not yet invoiced)** before saving, and the new value is used for those months too. A GSTIN or state added where there was none is used for months not yet invoiced in any case.

**Changing the plan.** **Edit details** > **Plan**. The client's assistants follow the plan: a bigger plan adds assistants, a smaller one keeps the first ones that fit. The save tells the voice engine by itself. A dialog, "Saved. The plan has changed", says what was added or is no longer included and whether the assistants were updated; it offers **Update assistants** only if that did not go through.

**Back on trial.** **Edit details** > **Status** > **Trial** on a paying client starts a new free trial with its own minutes; what the client used while it paid does not count against them. The hint under **Status** says the rest: "this month is not billed, the months before it still are." When you set it to **Active** again, that month is billed in full. Pausing and resuming the trial does not renew its minutes.

**A GSTIN that needs correcting.** A client whose saved GSTIN fails its built-in check (one saved by an earlier version) carries the tag **GSTIN needs correcting** in the client list, and its page says "No invoice is issued for this client until its GSTIN is put right." with the reason and an **Edit details** button. Compare the GSTIN with the client's registration certificate and correct it, or clear it to invoice the client as unregistered. Everything else about the client keeps working meanwhile.

## Running campaigns for a client

Portal or console > **Campaigns** > **New campaign**:

- **Kind of call**: the assistant. A hint below it names the columns every row of the list needs, for example "phone, expert, date, time".
- **Contact list**: paste rows straight from Excel or Google Sheets, or use **Or choose a file** for a file separated by commas, semicolons or tabs (`.csv`, `.tsv` or `.txt`). The first row is the column names. One column holds the phone number; it may be headed Phone, Mobile, Number, मोबाइल, फोन or नंबर, and the name column Name or नाम. The other columns carry what the assistant says, one column per blank, named as the hint shows.
- **Calls per minute**: 1 to 60.
- **Start calling**: save it as a draft, start as soon as it is created, or start at a set India time.
- **Tries per number**: how many times to ring someone who does not answer, 1 to 5. Two unless you change it.

For a sales call, add a `consent_ref` column with the client's record of each person's permission, or record consent first.

The list is checked on upload. Rows with no valid number, rows that repeat a number, and rows with an empty value in a required column are left out, and a dialog lists them under "Rows left out, and why". If no row can be used, the campaign is not created and the message says which columns are needed and, for a pasted list or a file, which it found: "Columns found in the file: phone, naam, din." A list pasted from a sheet is read by its tabs, also when a heading has a comma in it; a file without tabs is read by semicolons when its first row has more of them than commas, otherwise by commas.

Each number then passes the calling rules at the moment it is dialled. Outside calling hours the campaign waits, so one that is still running at 9 pm carries on at 9 am. Someone who does not answer is tried again two hours later, up to the tries you set. "Call me later" is tried again about 20 hours later, if a try is left; otherwise the call goes to **Calls to follow up** as **Ring back**. A person who may have asked not to be called, or not at certain times, is not rung again by the campaign: the call goes to **Calls to follow up** as **Check the call**, for a person to listen to.

When the account is close to its minute limit and calls still in progress may use up the rest, the dialer holds the next calls back and carries on by itself a little later; nothing is paused and nobody is alerted.

If nothing can go through for the whole account (it is paused, its minutes are used up, DLT details are missing, the assistant is not set up, or the voice service has no credit left), the dialer pauses the campaign, alerts your team and marks nobody as tried. The campaign list shows "Paused by the dialer:" with the reason. Put it right, open the campaign and press **Start calling**.

## Each month

From the 1st, an invoice for the month before is issued for every client with something to bill: plan fee, extra minutes, setup fee if due, GST. No invoice is issued until your own GSTIN is set (`SELLER_GSTIN`, see [GO-LIVE.md](GO-LIVE.md), section 4), and none for a client whose own saved GSTIN needs correcting. A month in which an invoice had to wait is tried again every hour until it is done, and the top of **Billing** names it. The client sees it in the portal under **Invoices**, with a link to open and print it, and to pay it if you have connected Razorpay. Console > **Billing** shows what is awaiting payment and your margin per client. More in [GO-LIVE.md](GO-LIVE.md), section 4.

## When a client leaves

Client's page > **Edit details** > **Status** > **Churned**.

- Outgoing calls stop at once, and the client can no longer sign in to the portal or use its API key.
- **Incoming calls are still answered** by the voice engine, and their minutes are still counted, until you take the number off: **Phone number** > **Disconnect** on the client's page (for ElevenLabs, in its own dashboard). Do that the same day. The number stays in your Bolna account and is charged there until you give it up. While calls keep arriving, your team is reminded at most once a day; the software does not disconnect the number by itself. Minutes used after the month the client left are counted but not invoiced.
- The client is invoiced for the month in which it left, in full, and for no month after it. An account closed during its trial, without ever becoming active, is not charged a plan fee.
- If the client comes back, set **Status** to **Active** again. The month it left and the month it returned are billed; the months in between are not.
- The words of its calls are erased on the normal schedule (see [COMPLIANCE.md](COMPLIANCE.md)); phone numbers, call results, consent records and the do-not-call list are kept, and so are invoices. If the client asks for more to be erased sooner, use `POST /api/v1/privacy/erase` for each number, with your admin key and the header `x-client-id: <clientId>`. Use `POST /api/v1/privacy/export` first if they want a copy.

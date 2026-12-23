# Onboarding a client

From signed agreement to first live call in a day. Times are for a client with a list of facts ready.

## Before you start: collect this from the client (30 minutes)

| Ask for | Why |
|---|---|
| Legal name, GSTIN (if registered), billing address | The invoice. GSTIN decides CGST+SGST or IGST. |
| Trade and plan | Which assistants they get |
| Working hours, address, services, and the ten questions callers ask most, with answers | Everything the assistant is allowed to say |
| A person and mobile number for callbacks | Where hot leads and "I want to talk to someone" go |
| The number callers should dial, or that calls should come from | Telephony set-up |
| For sales calls only: DLT entity ID and header; how consent is collected | Without these, sales calls are refused |
| Signed service agreement | [Template](legal/SERVICE-AGREEMENT-TEMPLATE.md) |

## 1. Create the account (2 minutes)

Console > Clients > **Add client**. Enter the name, trade, plan and GSTIN. Start them on **Trial** if they get free minutes first.

You are shown the client's **API key** once. Send it to the client by a private channel; it is their portal sign-in.

Command line, if you prefer:

```bash
node src/cli.js client:add --name="Sharma Dental Care" --vertical=clinic --tier=growth --gstin=08ABCDE1234F1Z5
```

## 2. Teach it the business (15 minutes)

Client's page > **Edit details**, or let the client do it themselves in the portal under **What it knows**: hours, address, services, questions and answers, the callback number.

The assistant answers only from these facts. Anything else it promises to confirm on WhatsApp. So the quality of the first week depends on this list more than on anything else.

Press **Update assistants** to send the facts to the voice engine. Use **Read script** on any assistant to see exactly what it will say.

## 3. Connect the phone number (varies)

- **Incoming calls**: in the voice engine, point the client's number at their receptionist assistant. If the client keeps their existing number, set call forwarding from it to the new number (unconditional, or on busy/no answer).
- **Outgoing calls**: nothing per client on Bolna; calls leave from your connected number. For a client-specific caller ID, add their number in the engine and set `fromNumber` on the client (`PATCH /api/admin/clients/<id>`).

## 4. Test with the client on the line (15 minutes)

1. Call the number. Ask two of their ten questions, and one thing that is not on the list.
2. Console or portal > Calls > **Place a call** to the client's own mobile with a reminder assistant.
3. On that call, say "manager se baat karni hai". Show them the entry under **People to call back**.
4. Say "dobara call mat karna" on another call. Show them the number under **Do not call**.

## 5. Hand over (10 minutes)

Give the client:

- The portal address (`https://<your host>/portal`) and their key.
- One sentence: "Open it every morning and call back the people listed at the top."
- For their developer, if they have one: [API.md](API.md).

Set the account to **Active** when the trial ends. The setup fee is added to the invoice of the month you choose.

## Running campaigns for a client

Portal or console > Campaigns > **New campaign**: pick the kind of call, paste a list (`phone,customer_name,…` with one column per blank in the script), choose a start time and a calls-per-minute pace.

The list is checked on upload: invalid and duplicate numbers are set aside and counted. Each number then passes the calling rules at the moment it is dialled, so a campaign started at 8 pm simply continues at 9 am. "Call me tomorrow" is honoured once, about a day later. No answer is retried up to the limit you set.

## Each month

On the 1st, an invoice for the month before is issued for every active client: plan fee, extra minutes, setup fee if due, GST. The client sees it in their portal with a link to open, print or pay. Console > Billing shows what is awaiting payment and your margin per client.

## When a client leaves

Set the account to **Churned**. Calls stop at once. Their data is erased on the normal retention schedule; invoices are kept. If they ask for erasure sooner, use `POST /api/v1/privacy/erase` per number or ask for a full export first.

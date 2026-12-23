# Go-live checklist

Run this at any time. It tells you exactly what is missing:

```bash
docker compose exec app node src/cli.js doctor      # or: node src/cli.js doctor
```

The first five lines are required before real calls. The rest make the product complete.

## 1. Server (required)

- [ ] The service answers on **https** at its own host name, and `PUBLIC_BASE_URL` is set to it.
- [ ] `INTERNAL_API_KEY` and `BOLNA_WEBHOOK_TOKEN` are long random values that exist nowhere else.
- [ ] Storage is Postgres and a daily backup leaves the server.

## 2. A voice engine (required: at least one)

### Bolna, for Indian numbers

1. Create a Bolna account and add credit. Copy the API key to `BOLNA_API_KEY`.
2. In Bolna > Providers, connect a telephony account (Plivo, Exotel or Twilio) and buy or port a +91 number. Put it in `BOLNA_FROM_NUMBER`.
3. In Bolna > Providers, add your speech and model keys (Sarvam for Indian voices, your LLM provider).
4. Set `DRY_RUN=false`, restart, then create the assistants: `node src/cli.js provision all`.
5. Point the number's inbound calls at the **receptionist** assistant in Bolna.

Each assistant's webhook link is set for you when it is created. `node src/cli.js webhooks <clientId>` prints them if you ever need to paste one by hand.

### ElevenLabs Agents

1. Copy an API key with Agents access to `ELEVENLABS_API_KEY`.
2. ElevenLabs > Agents > Phone numbers: import a Twilio number or connect a SIP trunk. Put its id in `ELEVENLABS_PHONE_NUMBER_ID` and set `ELEVENLABS_TELEPHONY` to `twilio` or `sip`.
3. ElevenLabs > Agents > Settings > Webhooks: add a post-call webhook to `https://<your host>/webhooks/elevenlabs`. Copy its signing secret to `ELEVENLABS_WEBHOOK_SECRET`.
4. Choose a voice that speaks Hindi and set `ELEVENLABS_VOICE_ID`.
5. Set a client's engine to ElevenLabs in the console, then press **Set up assistants**.

A paid ElevenLabs plan is needed for meaningful call volume; the free plan is enough to hear an assistant in the browser.

## 3. Rules for sales calls (required before any promotional campaign)

Service calls to a client's own customers (appointment, delivery, due-date reminders) need none of this. Sales calls do.

- [ ] The client is registered on a telecom operator's **DLT** portal as a principal entity. Enter the entity ID on the client's page in the console. Without it, sales calls are refused.
- [ ] Every number in a sales campaign has **recorded consent** (`POST /api/v1/consent`, or a `consent_ref` on the campaign).
- [ ] Optional second layer: a DND scrub service in `DND_SCRUB_URL`.

## 4. Getting paid

- [ ] `SELLER_GSTIN`, address, and bank or UPI details are set. They print on every invoice.
- [ ] Confirm the SAC code (`SAC_CODE`, default 998319) with your CA.
- [ ] Optional: Razorpay keys, so each invoice carries a Pay link and marks itself paid. Add the webhook `https://<your host>/webhooks/razorpay` for the event `payment_link.paid`.

Invoices for the month before are issued automatically on the 1st (India time). To issue by hand: console > Billing > Issue invoices.

## 5. Alerts for your team

- [ ] `SLACK_WEBHOOK_URL`, or a WhatsApp template through Interakt, so hot leads and callers asking for a person reach someone in minutes. Without it they still appear in the console and portal under "People to call back".

## 6. First real call

1. Console > your own account (The Consulting Crew) > place a test call to your own mobile with the **feedback** assistant.
2. Answer it. Say "mujhe manager se baat karni hai".
3. Within a minute the call appears under Calls with its transcript, and you appear under "People waiting for a callback".
4. Call again and say "mujhe dobara call mat karna". Try a third call: it is refused with the reason SUPPRESSED.

When those four things happen, the system is live.

## What only you can do

These need your identity, your money or your signature, so no software can do them for you:

| Item | Where |
|---|---|
| Bolna account, API key, credit | bolna.ai |
| A +91 number (KYC with the telephony provider) | Plivo / Exotel / Twilio |
| DLT principal-entity registration | Your telecom operator's DLT portal |
| ElevenLabs paid plan and phone number, if used | elevenlabs.io |
| Razorpay live keys | Razorpay dashboard |
| GSTIN, bank details, SAC confirmation | Your CA |
| A signed service agreement with each client | [template](legal/SERVICE-AGREEMENT-TEMPLATE.md) |

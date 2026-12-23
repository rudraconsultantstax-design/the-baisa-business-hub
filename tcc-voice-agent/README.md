# TCC Voice Agent

An AI phone assistant you can run for your own firm and resell to other businesses. It answers every call in Hinglish, Hindi or English, takes a message, places reminder and follow-up calls, and bills each client with a GST invoice at the end of the month.

One small Node service. No build step. Three runtime dependencies.

| | |
|---|---|
| **Website** `/` | The page you send to prospects: what it does, trades served, prices, an enquiry form |
| **Reseller console** `/admin` | Your side: clients, assistants, calls, campaigns, invoices, profit |
| **Client portal** `/portal` | Your client's side: their calls, callbacks to make, leads, do-not-call list, invoices |
| **API** `/api/v1` | Everything the portal does, for the client's own software |

## Try it in two minutes

```bash
npm install
DRY_RUN=true SEED_DEMO=true INTERNAL_API_KEY=local-dev-key-please-change-0000 npm start
# in a second terminal, fill it with sample calls so the screens are not empty:
DRY_RUN=true node src/cli.js demo-data
```

Open <http://localhost:3000>, then `/admin` and sign in with the key above. In dry run nothing is dialled and nobody is charged; every other part (rules, billing, invoices, campaigns) is the real thing.

## Put it on a server

```bash
cp .env.example .env        # fill in the REQUIRED lines
docker compose --profile https up -d --build
docker compose exec app node src/cli.js doctor
```

That starts the app, Postgres and automatic HTTPS. `doctor` prints what is still missing before real calls. Full steps, including a Hostinger VPS that already runs Traefik: [docs/DEPLOY.md](docs/DEPLOY.md). The switch from simulated to real calls: [docs/GO-LIVE.md](docs/GO-LIVE.md).

## What a client gets

Each client is set up for its trade. A trade decides which assistants are available, how they speak, and which rules apply.

| Trade | Assistants |
|---|---|
| CA / tax and compliance firm | Receptionist, GST and compliance deadline reminder, payment reminder, appointment confirmation, feedback, lead follow-up, win-back of old leads |
| Clinic / dental / diagnostics | Receptionist, appointment confirmation, follow-up and recall reminder, payment reminder, feedback, win-back |
| Real estate / builders / brokers | Receptionist, lead follow-up, site-visit confirmation, appointment confirmation, feedback, win-back |
| NBFC / microfinance / loans | Receptionist, EMI due reminder, appointment confirmation, feedback, lead follow-up |
| E-commerce / D2C / retail | Receptionist, COD order confirmation, failed-delivery (NDR) rescue, abandoned-cart recovery, feedback |
| Coaching / schools / institutes | Receptionist, lead follow-up, appointment confirmation, fee reminder, feedback, win-back |

Every assistant says it is an AI and that the call may be recorded, in its first sentence. Reminder calls about money confirm who is on the line before saying anything about a debt.

## Plans

| Plan | Monthly | Minutes included | Extra minute | One-time setup | Assistants |
|---|---|---|---|---|---|
| Reception | ₹6,000 | 500 | ₹15 | ₹15,000 | 3 |
| Growth | ₹16,000 | 1,500 | ₹12 | ₹30,000 | 7 |
| Scale | ₹40,000 | 4,000 | ₹10 | ₹60,000 | All |

Prices are before 18% GST. A trial account gets 100 free minutes. Change any of this in `src/config/tiers.js`, or override the fee per client in the console.

## The rules it enforces on every outgoing call

A call that breaks a rule is not placed, and the reason is returned to whoever asked for it.

- Calling hours: 9 am to 9 pm India time (8 am to 7 pm for loan recovery). A client can be narrower, never wider.
- A number that said "do not call me" is blocked for 90 days, for that client. The block starts the moment the call ends.
- Sales calls need recorded consent for that number and the client's DLT registration on file.
- At most three calls to one number in a day.
- A trial account stops at its free minutes.

Details and the law behind each: [docs/COMPLIANCE.md](docs/COMPLIANCE.md).

## Voice engines

| Engine | Use it for | You need |
|---|---|---|
| **Bolna** (default) | Indian +91 numbers, Sarvam voices | Bolna API key, a number connected in Bolna |
| **ElevenLabs Agents** | Highest voice quality, browser demo link | ElevenLabs API key, a phone number in ElevenLabs |

Set per client. Both sit behind one adapter (`src/engines/`), so the rules, call log and billing are identical.

## Commands

```bash
npm test            # unit and integration tests (file storage)
npm run test:pg     # the same tests on a real Postgres
npm run smoke       # starts the real server and walks sign-up -> calls -> invoice over HTTP

node src/cli.js doctor                 # configuration check and go-live checklist
node src/cli.js client:add --name="Sharma Dental" --vertical=clinic --tier=growth
node src/cli.js provision all          # create or update every assistant on its engine
node src/cli.js webhooks <clientId>    # webhook links to paste into Bolna
node src/cli.js invoices 2026-07 --finalize
node src/cli.js demo-data              # sample calls (dry run only)
```

## Where things are

```
src/
  server.js, app.js        start-up and HTTP wiring
  config/                  settings (env.js) and plans (tiers.js)
  verticals/               the six trades and thirteen assistants, as data
  engines/                 Bolna and ElevenLabs adapters
  services/                calls, rules, call analysis, billing, campaigns, privacy, scheduler
  routes/                  public, webhooks, admin, client API
  db/                      storage: files or Postgres, same interface
  integrations/            Razorpay, Interakt (WhatsApp), Zoho CRM, Slack, DND scrub
public/                    website, console, portal (plain HTML, CSS and JS modules)
test/                      tests and the smoke test
deploy/, docker-compose.yml, Dockerfile
docs/                      deploy, go-live, compliance, client onboarding, API, reseller playbook, contract template
n8n/                       two ready workflows that place calls from your own schedule or lead form
```

## Documents

- [Deploy](docs/DEPLOY.md) and [go-live checklist](docs/GO-LIVE.md)
- [Compliance](docs/COMPLIANCE.md): TRAI, DLT, DPDP, RBI
- [Onboarding a client](docs/CLIENT-ONBOARDING.md)
- [API reference](docs/API.md)
- [Reseller playbook](docs/RESELLER-PLAYBOOK.md): who to sell to, what it costs you, the demo, the objections
- [Service agreement template](docs/legal/SERVICE-AGREEMENT-TEMPLATE.md)
- [Changelog](CHANGELOG.md)

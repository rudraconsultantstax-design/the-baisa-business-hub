# Deploy

The service is one container plus a Postgres database. Pick the path that matches your server.

On every path the app can start in **dry run** (`DRY_RUN=true`): every screen and rule works, but no call is dialled and no message, alert or payment link is sent. Turning on real calls is a separate, deliberate step: [GO-LIVE.md](GO-LIVE.md). Keep the `DRY_RUN=true` line until then; an empty or missing `DRY_RUN` counts as false.

## What you need first

- A server with Docker (1 vCPU and 1 GB of memory is enough to start).
- A DNS name for the service, for example `voice.yourfirm.in`, with an **A record pointing at the server**.
- Two long random secrets. Generate each with `openssl rand -hex 24`:
  - `INTERNAL_API_KEY`: your sign-in key for the console.
  - `BOLNA_WEBHOOK_TOKEN`: signs the webhook links of every assistant.

## Path A: a fresh server (app + Postgres + automatic HTTPS)

```bash
git clone <this repository> && cd tcc-voice-agent
cp .env.example .env
# edit .env: PUBLIC_BASE_URL, SITE_HOST, POSTGRES_PASSWORD, INTERNAL_API_KEY, BOLNA_WEBHOOK_TOKEN
docker compose --profile https up -d --build
docker compose exec app node src/cli.js doctor
```

Those five lines are the required ones. Every other line of `.env` can stay as it is; an empty line means "use the built-in default".

Caddy gets and renews the certificate for `SITE_HOST` by itself. Ports 80 and 443 must be open.

## Path B: a server that already has a reverse proxy

Leave out the `https` profile. The app then listens only on `127.0.0.1:3000` (change with `APP_PORT`) and your nginx, Caddy or Traefik forwards the host name to it. `SITE_HOST` is not used on this path.

```bash
docker compose up -d --build
```

## Path C: Hostinger VPS with the "Docker and Traefik" template

`deploy/hostinger-traefik.yml` needs no build on the server, so it can be pasted into **hPanel > VPS > Docker Manager > Compose**. The app container downloads one pinned release of this code and runs it; Traefik gives it HTTPS.

1. hPanel > Domains > DNS: add an **A record** `voice` pointing at the VPS IP address.
2. Docker Manager > Compose > paste `deploy/hostinger-traefik.yml`, project name `tcc-voice`.
3. In the Environment box:

   ```
   VOICE_HOST=voice.yourfirm.in
   VOICE_RELEASE=<commit id or tag of the release to run>
   POSTGRES_PASSWORD=<letters and digits>
   INTERNAL_API_KEY=<long random>
   BOLNA_WEBHOOK_TOKEN=<long random>
   DRY_RUN=true
   ```
4. Deploy. The first start of a release takes about a minute: it downloads the code from GitHub and installs three packages from the npm registry, so the server must be able to reach both. Later restarts of the same release need neither. Open `https://voice.yourfirm.in/health`.

The code is downloaded from the GitHub repository named in the file, without a sign-in, so that repository has to be public. If you run your own copy of the code, add `VOICE_REPO=<owner>/<repository>` to the Environment box.

Any other setting from `.env.example` can be added to the Environment box and reaches the app: engine keys, your GSTIN, Razorpay keys and so on. Six are fixed by the file and cannot be changed from the box: `NODE_ENV`, `PORT`, `DATA_DIR`, `TRUST_PROXY`, `DATABASE_URL` and `PUBLIC_BASE_URL`, which is always `https://<VOICE_HOST>`.

To update, change `VOICE_RELEASE` to the new commit or tag and redeploy. Data lives in the `pgdata` volume and is untouched.

To run a command: `docker compose -p tcc-voice exec app node src/cli.js doctor` on the server.

## Without Docker

Node 20 or newer.

```bash
npm ci --omit=dev
cp .env.example .env      # set DATABASE_URL, or leave it empty to store data in files under DATA_DIR
NODE_ENV=production node src/server.js
```

Run it under systemd or pm2, behind a reverse proxy that terminates HTTPS. With a proxy on the same machine, set `HOST=127.0.0.1` and `TRUST_PROXY=1` so the service is reachable only through the proxy and sees each visitor's real address.

## Starting and stopping

In production the service refuses to start unless `INTERNAL_API_KEY` and `BOLNA_WEBHOOK_TOKEN` are both set to 16 or more characters. Outside production it starts, but the console and webhooks stay closed until they are set.

No other setting is needed to start. A missing engine key or payment key leaves that part switched off or simulated. A missing or invalid seller GSTIN (`SELLER_GSTIN`) does not stop the service either, but **no invoice is issued until it is set**: the start-up log, `doctor` and the console overview say so, and the month-end run waits and then issues the invoices by itself. A billing setting that looks wrong (a seller state that disagrees with the GSTIN, an invoice prefix that is too long) is reported the same way.

If `OPTOUT_SUPPRESSION_DAYS` is set to a number of days, every do-not-call request ends after that long. The service warns about it at start-up, in `doctor` and in the console. A `.env` copied from an older example may still carry `OPTOUT_SUPPRESSION_DAYS=90`: remove the line unless you mean it.

When the service cannot start, it says why in one line and exits:

- the data folder is in use by another running copy (file storage);
- the data folder cannot be created or written to (file storage): check `DATA_DIR` and, on Docker, that the volume is mounted there and belongs to the user the app runs as;
- the counters file, which holds the last invoice number, cannot be read (file storage);
- `DATABASE_URL` is not a database address, or the database cannot be reached;
- `PORT` is a number that is not a port (it must be a whole number from 1 to 65535);
- the port is already in use.

A counters file that is missing, or behind the invoices already issued, does not stop the start; see "File storage, in detail".

When it is told to stop, the service finishes the call it is placing, sends the call results still waiting for the client's systems, and then closes storage. It allows itself 45 seconds for this (`SHUTDOWN_GRACE_MS`). Both Compose files give the container 60 seconds before Docker kills it (`stop_grace_period`); if you run it another way, allow at least 50 seconds.

## Storage

| Setting | Where data goes | Use it when |
|---|---|---|
| `DATABASE_URL` set | Postgres, in its own schema (`voice` by default). Tables are created on first start. | Production. Required if you ever run two copies, or want to run commands while the service is up. |
| `DATABASE_URL` empty | Append-only files under `DATA_DIR` | A demo or a single small server. Mount a volume. |

**File storage, in detail.**

- One program at a time. While the service is running, a command such as `node src/cli.js doctor` on the same folder stops with a message that begins `The data folder "…" is in use by another running copy of the voice agent`. Stop the service, run the command, start the service again. A second copy of the service on the same folder is refused the same way.
- Do-not-call requests, consent records, invoices and invoice numbers are on disk before the request that made them is answered. Every other record reaches the disk within a second, so a power cut can lose the last second of call results. For anything that must not lose a write, use Postgres.
- If the disk is full or has turned read-only, a save is refused: the request is answered `503` with a sentence saying so, `/ready` answers `503` for as long as nothing can be saved, and what was saved before is safe.
- If the data folder is taken over by another copy or removed while the service runs, the service prints one line saying so and stops with exit code 1. It does not restart itself: both Compose files restart it (`restart: unless-stopped`); if you run it another way, use a supervisor that does.
- A data file deleted while the service runs is written again from what the service holds in memory. A file changed in place by another program is not noticed; do not edit the `.jsonl` files while the service is running.
- Spaces around the `DATA_DIR` value are ignored.
- The folder holds one `.jsonl` file per kind of record, and `counters.json` with the last invoice number of each financial year. It can also hold `store.lock` (the mark that the folder is in use), `*.tmp` (a file being rewritten) and `*.jsonl.damaged` (lines that could not be read after a crash, kept for inspection). These three are not data to restore.
- After a crash or a power cut there is nothing to clean up: the next start sees that the earlier copy is gone and takes the folder over. Do not delete `store.lock` yourself while a copy may still be running.
- Back the folder up with the service stopped, and always include `counters.json` with the `.jsonl` files.
- **`counters.json` cannot be read at start-up:** the service does not start. Restore the file from a backup, or correct it by hand so that it holds the last numbers already used, then start again.
- **`counters.json` is missing, or behind the invoices in the folder** (a partial restore, a tidy-up by hand): the service starts and everything else works, but no invoice number is given out, and a number already on an invoice is never given out again. `doctor` shows "Invoice numbers can be given out" as failed, the console overview shows the reason under "Needs putting right", and issuing an invoice is answered with the same sentence, which names the file and the numbers to put in it. Put the file back from a backup, or write it by hand as one line with the last number used in each financial year's series, for example `{"invoice:26-27":41}`. A plain text editor such as Notepad is fine. No restart is needed: the next invoice reads the file again.

**Supabase**: use the pooler connection string from Project settings > Database. The service keeps to its own schema and turns on row-level security with no policies, so nothing in it is readable through the Supabase public API.

**Encryption to the database.** The connection to a database on another machine is encrypted. By default the service does not check that the server is the real one, and says so in a warning each time it starts. To check it:

- add `?sslmode=verify-full` to `DATABASE_URL` (or set `PGSSLMODE=verify-full`);
- for Supabase, Amazon RDS and others that sign their own certificates, also set `PGSSLROOTCERT` to the CA certificate file the provider gives you;
- `verify-ca` checks the certificate but not the host name; `no-verify` keeps the unchecked connection and hides the warning.

Add `?sslmode=disable` only for a database on a private network (the bundled Compose Postgres does this already).

## Backups

```bash
docker compose exec -T db pg_dump -U voice voice | gzip > voice-$(date +%F).sql.gz     # back up
gunzip -c voice-2026-07-01.sql.gz | docker compose exec -T db psql -U voice voice      # restore
```

Schedule the first line daily and keep the files off the server. Issued invoices are part of your books: ask your CA how long to keep those backups.

## Health and monitoring

| Address | Tells you |
|---|---|
| `GET /health` | The process is up; version; whether calls are simulated. It does not touch storage |
| `GET /ready` | `200` when storage can be reached, `503` when it cannot, including a disk that refuses saves (use this for load-balancer checks) |
| `GET /metrics` (admin key) | Counters in Prometheus text format: calls placed and blocked by rule, webhooks, HTTP requests. Rate limited like the API |

The container health check (in the Dockerfile and in the Hostinger file) asks `/health`, which does not touch storage. A file-store server that loses its data folder therefore does not turn "unhealthy"; it stops, and the restart policy starts a fresh copy.

Logs are one JSON object per line on standard output, with phone numbers masked. `LOG_LEVEL=silent` switches them off.

## Updating

```bash
git pull && docker compose up -d --build
```

Nothing to migrate by hand: the service adds what it needs at start-up. Issued invoices are never rewritten.

Then update the assistants once: `node src/cli.js provision all`, or in the console open each client and choose **Update assistants**. The assistants at the voice engine still hold the scripts and questions of the version before until you do; nothing there is changed behind your back. If you forget, the service says so by itself: at start-up it compares them, marks the accounts that are behind (**Assistants need updating**), and tells your team once, and `doctor` has a line "Assistants on the engine are up to date". Do the same after a change of `BOLNA_WEBHOOK_TOKEN` or `PUBLIC_BASE_URL`.

After updating an installation that has been running for a while, run `doctor` once and read three lines: "Seller GSTIN set and valid" (nothing is invoiced without it), "Do-not-call requests are kept for good" (it fails if your `.env` still sets `OPTOUT_SUPPRESSION_DAYS`) and "Invoice numbers can be given out". Then open the console's **Overview**: a client whose saved GSTIN fails its check now carries the tag **GSTIN needs correcting**, and gets no invoice until it is corrected or cleared. An update does not start issuing invoices for months that were over before it: only a month the month-end run itself left unfinished is tried again.

## Running more than one copy

Use Postgres, and set `SCHEDULER_ENABLED=false` on every copy but one. The scheduler runs campaigns, retries, data erasure, month-end invoicing and payment-link retries; two of them would dial a campaign twice as fast as you set. If two passes do run at the same moment, each contact is still rung once, and calls placed at the same moment cannot pass a minute limit together. Rate limits are counted by each copy on its own.

## Connecting n8n

The two workflows in `n8n/` place calls from a schedule or a new-lead form. They read their settings from n8n environment variables:

| Variable | Meaning |
|---|---|
| `TCC_VOICE_URL` | The service address, for example `https://voice.yourfirm.in` |
| `TCC_API_KEY` | A **client** API key, or your admin key |
| `TCC_CLIENT_ID` | Only with the admin key: the id of the client the calls are for. Empty means your own account (`tcc`). Leave it empty with a client key |
| `TCC_DUE_LIST_URL` | Workflow 1 only: an address of yours that returns the day's list as JSON |

If your n8n does not allow environment variables in expressions, type the values into the two HTTP nodes instead.

What each workflow sends, and what the rows must carry:

- **Workflow 1** (scheduled GST reminders) calls the `gst_reminder` assistant. Each row of your list needs `phone`, `return_type` and `due_date`; `name` is spoken when present. A row with an empty `return_type` or `due_date` is refused with `400` (`MISSING_VARIABLES`), and n8n stops the run at that row unless you set the HTTP node to continue on error.
- **Workflow 2** (new lead) calls the `lead_qualify` assistant, which is a sales call. The lead must carry `phone`, `interest` and `consent_ref`; leads without all three are not sent. `name` is spoken when present.

A call that a calling rule stops (outside hours, do-not-call, no consent) is answered with HTTP `200` and `"ok": false`, so n8n does not show it as an error. Look at `ok` and `reason` in the node's output. The assistant must be on the client's plan: `gst_reminder` exists only for the CA and tax trade.

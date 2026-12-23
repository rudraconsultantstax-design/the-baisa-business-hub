# Deploy

The service is one container plus a Postgres database. Pick the path that matches your server.

Whichever path you take, the app starts in **dry run**: every screen and rule works, but no call is dialled. Turning on real calls is a separate, deliberate step: [GO-LIVE.md](GO-LIVE.md).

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

Caddy gets and renews the certificate for `SITE_HOST` by itself. Ports 80 and 443 must be open.

## Path B: a server that already has a reverse proxy

Leave out the `https` profile. The app then listens only on `127.0.0.1:3000` (change with `APP_PORT`) and your nginx, Caddy or Traefik forwards the host name to it.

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
4. Deploy. The first start takes about a minute (it installs three packages). Open `https://voice.yourfirm.in/health`.

To update, change `VOICE_RELEASE` to the new commit or tag and redeploy. Data lives in the `pgdata` volume and is untouched.

## Without Docker

Node 20 or newer.

```bash
npm ci --omit=dev
cp .env.example .env      # set DATABASE_URL, or leave it empty to store data in files under DATA_DIR
NODE_ENV=production node src/server.js
```

Run it under systemd or pm2, behind a reverse proxy that terminates HTTPS. With a proxy on the same machine, set `HOST=127.0.0.1` and `TRUST_PROXY=1` so the service is reachable only through the proxy and sees each visitor's real address.

In production the service refuses to start unless `INTERNAL_API_KEY` and `BOLNA_WEBHOOK_TOKEN` are both set to 16 or more characters. Outside production it starts, but the console and webhooks stay closed until they are set.

## Storage

| Setting | Where data goes | Use it when |
|---|---|---|
| `DATABASE_URL` set | Postgres, in its own schema (`voice` by default). Tables are created on first start. | Production. Required if you ever run two copies. |
| `DATABASE_URL` empty | Append-only files under `DATA_DIR` | A demo or a single small server. Mount a volume. |

**Supabase**: use the pooler connection string from Project settings > Database. The service keeps to its own schema and turns on row-level security with no policies, so nothing is readable through the Supabase public API.

Add `?sslmode=disable` only for a database on a private network (the bundled Compose Postgres does this already).

## Backups

```bash
docker compose exec -T db pg_dump -U voice voice | gzip > voice-$(date +%F).sql.gz     # back up
gunzip -c voice-2026-07-01.sql.gz | docker compose exec -T db psql -U voice voice      # restore
```

Schedule the first line daily and keep the files off the server. Issued invoices are legal records: keep those backups for as long as your books require.

## Health and monitoring

| Address | Tells you |
|---|---|
| `GET /health` | The process is up; version; whether calls are simulated |
| `GET /ready` | Storage is reachable (use this for load-balancer checks) |
| `GET /metrics` (admin key) | Counters in Prometheus text format: calls placed and blocked by rule, webhooks, HTTP requests |

Logs are one JSON object per line on standard output, with phone numbers masked.

## Updating

```bash
git pull && docker compose up -d --build
```

Nothing to migrate by hand: the service adds what it needs at start-up. Issued invoices are never rewritten.

## Running more than one copy

Use Postgres, and set `SCHEDULER_ENABLED=false` on every copy but one. The scheduler runs campaigns, retries, data erasure and month-end invoicing; two of them would dial a campaign twice as fast as you set.

## Connecting n8n

The two workflows in `n8n/` place calls from a schedule or a new-lead form. In n8n set two environment variables: `TCC_VOICE_URL` (for example `https://voice.yourfirm.in`) and `TCC_API_KEY` (a **client** API key, or your admin key together with a `client_id` in the body).

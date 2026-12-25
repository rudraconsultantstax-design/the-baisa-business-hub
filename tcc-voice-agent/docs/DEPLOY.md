# Deploy

The service is one container plus a Postgres database. Pick the path that matches your server.

On every path the app can start in **dry run** (`DRY_RUN=true`): every screen and rule works, but no call is dialled, and no WhatsApp message, team alert or payment link is sent by itself. Three things do go out: a test alert you ask for, the result of a practice call when you choose to send it, and the events to a client's own system if that client has an address for them. Turning on real calls is a separate, deliberate step: [GO-LIVE.md](GO-LIVE.md). Keep the `DRY_RUN=true` line until then; an empty or missing `DRY_RUN` counts as false.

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

Any other setting from `.env.example` can be added to the Environment box and reaches the app: engine keys, your GSTIN, the key for practice calls, the backup key and so on. Six are fixed by the file and cannot be changed from the box: `NODE_ENV`, `PORT`, `DATA_DIR`, `TRUST_PROXY`, `DATABASE_URL` and `PUBLIC_BASE_URL`, which is always `https://<VOICE_HOST>`.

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

When it is told to stop, the service finishes the call it is placing, gives the events it is sending to clients' systems up to five more seconds, and then closes storage. An event that did not arrive is on record and is tried again after the restart. It allows itself 45 seconds for this (`SHUTDOWN_GRACE_MS`). Both Compose files give the container 60 seconds before Docker kills it (`stop_grace_period`); if you run it another way, allow at least 50 seconds.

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
- The encrypted backup (see "Backups") can be fetched while the service runs. If you copy the folder instead, stop the service first, and always include `counters.json` with the `.jsonl` files.
- **`counters.json` cannot be read at start-up:** the service does not start. Restore the file from a backup, or correct it by hand so that it holds the last numbers already used, then start again.
- **`counters.json` is missing, or behind the invoices in the folder** (a partial restore, a tidy-up by hand): the service starts and everything else works, but no invoice number is given out, and a number already on an invoice is never given out again. `doctor` shows "Invoice numbers can be given out" as failed, the console overview shows the reason under "Needs putting right", and issuing an invoice is answered with the same sentence, which names the file and the numbers to put in it. Put the file back from a backup, or write it by hand as one line with the last number used in each financial year's series, for example `{"invoice:26-27":41}`. A plain text editor such as Notepad is fine. No restart is needed: the next invoice reads the file again.

**Supabase**: use the pooler connection string from Project settings > Database. The service keeps to its own schema and turns on row-level security with no policies, so nothing in it is readable through the Supabase public API.

**Encryption to the database.** The connection to a database on another machine is encrypted. By default the service does not check that the server is the real one, and says so in a warning each time it starts. To check it:

- add `?sslmode=verify-full` to `DATABASE_URL` (or set `PGSSLMODE=verify-full`);
- for Supabase, Amazon RDS and others that sign their own certificates, also set `PGSSLROOTCERT` to the CA certificate file the provider gives you;
- `verify-ca` checks the certificate but not the host name; `no-verify` keeps the unchecked connection and hides the warning.

Add `?sslmode=disable` only for a database on a private network (the bundled Compose Postgres does this already).

## Backups

### The encrypted backup

One file with everything in storage: clients, calls and what was said on them, leads, consent, the do-not-call list, invoices, the last invoice numbers, the activity log. It works with Postgres and with file storage, while the service runs. The file is encrypted, and it can be put back on another server, also from one kind of storage to the other. The settings in `.env` are not in it: keep a copy of those yourself.

1. Make a key with `openssl rand -hex 32`, set it as `BACKUP_KEY` (at least 32 characters) and start the service again so that it reads the setting: `docker compose up -d`. **Keep a copy of the key away from this server**, for example in your password manager. Nobody can open a backup without it, you included.
2. Print the download token: `docker compose exec app node src/cli.js backup:token`. The token fetches the file but cannot open it. It is sent in a header, never in the address.
3. Let another machine fetch the file every night. Below are two ways.
4. Check a file once a month (below). Only then do you know that it can be opened.

Once the key is set, your team gets an alert, at most once a day, when no backup has been fetched for 48 hours. The console's **Setup** page shows when the last one was fetched.

**Every night with `curl`**, on a computer or server that is on at night and is not this one. Save the token there in a file of its own:

```bash
umask 077; mkdir -p ~/voice-backups
echo "Authorization: Bearer <token>" > ~/voice-backups/header
```

Save this as `~/voice-backup.sh`:

```sh
#!/bin/sh
set -eu
umask 077
cd "$HOME/voice-backups"
file="voice-$(date +%F).tccbackup"
curl -fsS --retry 3 -H @header -o "$file.part" https://voice.yourfirm.in/backup
mv "$file.part" "$file"
find . -name 'voice-*.tccbackup' -mtime +30 -delete
```

Run it once by hand (`sh ~/voice-backup.sh`), then add it to `crontab -e`: `15 2 * * * sh $HOME/voice-backup.sh`. It keeps 30 days. When the download is refused or breaks off, no file with the final name is written and the script ends with an error.

**Every night with n8n**: a **Schedule Trigger**, then an **HTTP Request** node (method GET, address `https://voice.yourfirm.in/backup`), then a node that saves the file somewhere else, for example Google Drive. In the HTTP Request node choose **Header Auth** and enter the name `Authorization` and the value `Bearer <token>`; under Options > Response set the response format to **File**. If n8n runs on the same server as this service, do not save the file on that server.

**By hand, on the server itself**: `node src/cli.js backup:save voice.tccbackup`. It never overwrites a file.

**Check a file.** This opens it with the key, reads it to the end and says what it holds. It changes nothing:

```bash
docker compose exec -T app sh -c 'cat > /tmp/check.tccbackup && node src/cli.js backup:check /tmp/check.tccbackup; rm -f /tmp/check.tccbackup' < voice-2026-07-01.tccbackup
```

**Put it back.** On a new server, set up the service first, with the same `BACKUP_KEY` and your saved settings. Then:

```bash
docker compose exec -T app sh -c 'cat > /app/data/restore.tccbackup' < voice-2026-07-01.tccbackup
docker compose exec app node src/cli.js backup:restore /app/data/restore.tccbackup --force
docker compose restart app
docker compose exec app rm /app/data/restore.tccbackup
```

(On the Hostinger path the folder is `/srv/data` and each command starts with `docker compose -p tcc-voice`. With file storage, stop the service, run `node src/cli.js backup:restore <file> --force`, and start it again.)

`--force` is needed because storage is never empty: the service adds your own account on its first start. What was in storage is first saved beside the file as `before-restore-<date and time>.tccbackup`; delete that file too once everything is right. The file is checked to the end before anything is changed; a wrong key or a damaged file changes nothing.

What to watch for:

- **Everything after the backup is missing**, for example calls, leads and invoices. When you put a backup into the storage that was in use until now, some things are kept: every do-not-call entry and consent record that is there now, how often each number was called today, and the API keys and signing secrets now in use. People whose data was erased after the backup was made stay erased, unless `BOLNA_WEBHOOK_TOKEN` was changed in between. A number you took off the do-not-call list after the backup was made is on it again: take it off once more.
- **A new server knows nothing of this; the command reminds you.** The keys of the backup count there. Block the numbers again that asked since then, erase the people again whose data you had erased, and make a new API key and signing secret for every client whose key or secret you had replaced: the old ones work again there.
- **Invoice numbers.** The service knows only the numbers in the backup. If you issued invoices after it was made, the next invoice would get a number that is already used. Look at the last invoice you sent before you issue a new one, and before the 1st of a month, when invoices are issued by themselves (`AUTO_INVOICE=false` holds that back). With Postgres, set the last number used, here 41 of 2026-27: `docker compose exec db psql -U voice voice -c "insert into voice.counters values ('invoice:26-27', 41) on conflict (name) do update set value = 41"`. With file storage, correct `counters.json` (see "File storage, in detail").
- **Campaigns that were running come back paused.** People rung after the backup was made would be rung again. Look at the list before you start one.
- **Never run the old and the new server at the same time.** Both would dial.
- **Another address or webhook token?** Choose **Update assistants** for each client, so that the voice engine sends its results to the new server.
- **A new `BACKUP_KEY`** also makes a new token, and older files still need the older key. Keep both until the last older file is deleted.
- The file holds personal data. Delete old files after a time you can stand behind, and see [COMPLIANCE.md](COMPLIANCE.md#backups-and-erased-data) for people whose data was erased.

### The database's own backup

```bash
docker compose exec -T db pg_dump -U voice voice | gzip > voice-$(date +%F).sql.gz     # back up
gunzip -c voice-2026-07-01.sql.gz | docker compose exec -T db psql -U voice voice      # put back, into an empty database
```

This file is not encrypted: anyone who has it can read it. Use it before an update, or if you prefer database tools.

Whichever way you choose, make one every day and keep the files off the server. Issued invoices are part of your books: ask your CA how long to keep those backups.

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

Make a backup first. Nothing to migrate by hand: the service adds what it needs at start-up. Issued invoices are never rewritten.

Then update the assistants once: in the console open each client and choose **Update assistants**, or run `node src/cli.js provision all` (with file storage only while the service is stopped). The assistants at the voice engine still hold the scripts and questions of the version before until you do; nothing there is changed behind your back. If you forget, the service says so by itself: at start-up it compares them, marks the accounts that are behind (**Assistants need updating**), and tells your team once, and `doctor` has a line "Assistants on the engine are up to date". Do the same after a change of `BOLNA_WEBHOOK_TOKEN` or `PUBLIC_BASE_URL`; the private addresses of the diaries for calendar apps change then as well.

After updating an installation that has been running for a while, run `doctor` once and read seven lines: "The AI model goes on working" (it fails if your `.env` still sets `gpt-4.1-mini`), "Models: the standard of this version" (it fails if your `.env` names other models than this version uses), "Contact for data questions set" and "Clients hear about a waiting caller" (both are needed before you have clients), "Seller GSTIN set and valid" (nothing is invoiced without it), "Do-not-call requests are kept for good" (it fails if your `.env` still sets `OPTOUT_SUPPRESSION_DAYS`) and "Invoice numbers can be given out". Then open the console's **Overview**: a client whose saved GSTIN fails its check now carries the tag **GSTIN needs correcting**, and gets no invoice until it is corrected or cleared. An update does not start issuing invoices for months that were over before it: only a month the month-end run itself left unfinished is tried again.

### From 2.2 to 3.0

1. Back up, but do not update yet.
2. **Take the old models out of your settings.** The example file of 2.2 had them written out, so an installation made from it stays on them, with the old voice and the longer waits. Delete the lines `BOLNA_LLM_MODEL`, `BOLNA_TRANSCRIBER_MODEL`, `BOLNA_VOICE_MODEL` and `BOLNA_VOICE_ID` from your `.env`, or empty them on the Hostinger path. Without them the service uses the standard of its version. Keep one only if you chose it on purpose ([VOICE.md](VOICE.md)).
3. Update as above. On the Hostinger path, take the new `deploy/hostinger-traefik.yml` as well: the older file does not hand the new settings to the app.
4. Run `doctor`. "Models: the standard of this version" must pass.
5. **Update the assistants once**: **Update assistants** on each client's page, or `node src/cli.js provision all`. The new voice, the new listener and the new scripts reach the voice service only then. Then ring your own number and listen.
6. **Set up the message about a waiting caller.** It is new: the client gets a WhatsApp when a caller waits for an answer. With Interakt, have the template approved and set `INTERAKT_TPL_CLIENT_CALL`. With `CLIENT_MESSAGE_URL` it comes by itself, as a new kind: your n8n workflow gets `"kind": "caller_waiting"` with five values and must know which template to use for it ([below](#messages-to-your-clients-through-n8n)). It is switched on for every client that has an Indian number; switch it off under **Report** on the page of a client that does not want it.
7. For a client whose diary is on, choose **How you meet** in the diary settings. Until then the assistant speaks of a visit, as before.
8. A client that uses Cal.com with a key keeps working. To do without the key, enter the address of the booking page in the diary settings and remove the key.
9. **A client that makes sales calls** needs a number of the 140 series that they go out from (`+91140…`). On Bolna they are now refused from any other number (`DLT_REQUIRED`), and a campaign that is running is paused.
10. Set `SELLER_EMAIL` and `SELLER_PHONE`, open `/privacy.html` and `/terms.html`, and let your advocate read them. Compare the agreement you use with the new [template](legal/SERVICE-AGREEMENT-TEMPLATE.md): refunds, appointments, the messages to the client and WhatsApp are new in it.

New settings, all optional:

| Setting | What it is for |
|---|---|
| `INTERAKT_TPL_CLIENT_CALL` | The name of the template for the message about a waiting caller, if you send through Interakt |
| `SITE_EXAMPLE` | `false` switches off the example portal at `/portal/example`. It is on otherwise |
| `SITE_SHOW_LINE` | `true` shows the number of your own receptionist on the website |

### From 2.1 to 2.2

Nothing changes for an account until its diary is switched on, and the assistants need no update for this version. (Coming from 2.1.1 or earlier, update them once, as above.)

1. Back up, and update as above.
2. **Look at who gets a monthly report.** From the next 1st, every client that has a contact number gets one on WhatsApp, as soon as one of the two ways below is set up. Switch it off for a client that does not want it, or enter another number for it: **Report** on the client's page, under **On the 1st by WhatsApp**. The message about a new appointment goes to the same number and is switched off in the same place.
3. For these messages, set `CLIENT_MESSAGE_URL` and `CLIENT_MESSAGE_KEY`, or the names of two approved templates at Interakt. [GO-LIVE.md](GO-LIVE.md), section 5, says how. On the Hostinger path, take the new `deploy/hostinger-traefik.yml` as well: the older file does not hand the new settings to the app.
4. Switch the diary on for the clients that want it ([CLIENT-ONBOARDING.md](CLIENT-ONBOARDING.md), step 3). "Update assistants" is needed only if the note after saving says that the assistants could not be told, or that the service is in test mode.
5. Software that receives events gets three new kinds, `booking.created`, `booking.moved` and `booking.cancelled`, and a new outcome, `booked`.

New settings, all optional:

| Setting | What it is for |
|---|---|
| `CLIENT_MESSAGE_URL`, `CLIENT_MESSAGE_KEY` | Monthly reports and new appointments to your clients, through a web address of yours that sends them on WhatsApp |
| `INTERAKT_TPL_CLIENT_REPORT`, `INTERAKT_TPL_CLIENT_APPOINTMENT` | The same through Interakt: the names of the two templates |

### From 2.0.0 to 2.1.0

1. **Back up with the database's own backup** (`pg_dump`, above). Version 2.0.0 has no backup command yet. With file storage, stop the service and copy the data folder.
2. **Look for `BOLNA_LLM_MODEL=gpt-4.1-mini` in your settings and delete the line.** The example file of 2.0.0 had it. Bolna switches that model off on 31 December 2026; without the line the assistants use the standard model of your version. Version 2.1.0 warns you at start-up, in `doctor` and on **Overview** while the line is still there.
3. Clients can now choose their own voice. As long as `BOLNA_VOICE_ID` is set, every client keeps that one voice, whatever is chosen in its details; leave it empty to let the choice count.
4. Update as above, and run `doctor`.
5. **Update the assistants once**: **Update assistants** on each client's page, or `node src/cli.js provision all`. Until then calls go on with the scripts of 2.0.0, without the new facts, the Hindi that is easier to listen to, and the new model.
6. **Sales calls on the strength of an enquiry now stop after seven days.** A campaign sets aside everyone whose enquiry is older (`NO_CONSENT`). Clear consent to sales calls is not affected. [COMPLIANCE.md](COMPLIANCE.md#consent) says why.
7. **Clients' own systems get new kinds of events** (`call.failed`, `lead.updated`, `daily.summary` and others), and an event that does not arrive is tried again for about 15 hours. Ask whoever looks after such a system to ignore kinds it does not know and to drop an `id` it has seen before. The evening summary can be switched off on the client's page.
8. **Recordings** are now fetched by the service with your key. The link in the API and in the events leads to this service and needs the API key; software that opened the old links has to send it.
9. A phone number you connected in Bolna's dashboard goes on working. Connect it once in the console as well (the client's page > **Phone number**), so that it is shown there and the client's outgoing calls use it.
10. If a screen looks odd after the update, reload the page.

New settings, all optional:

| Setting | What it is for |
|---|---|
| `AI_KEY` | Practice calls in the browser. A free key from Google AI Studio or Groq is enough |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Team alerts on Telegram, free |
| `TEAM_ALERT_URL`, `TEAM_ALERT_KEY` | Team alerts to a web address of yours, for example n8n |
| `BACKUP_KEY` | The encrypted backup |
| `AI_URL`, `AI_MODEL`, `BOLNA_TRANSCRIBER_MODEL`, `BOLNA_VOICE_MODEL` | Other models than the usual ones |

After changing `.env`, run `docker compose up -d`; a plain restart does not read the file again. The console's **Setup** page shows what is still missing and sends a test alert.

## Running more than one copy

Use Postgres, and set `SCHEDULER_ENABLED=false` on every copy but one. The scheduler runs campaigns, retries, data erasure, month-end invoicing and payment-link retries. It also tries events again that a client's system did not take, and sends the evening summaries, the daily warnings to your team and the monthly reports to your clients. It also announces an appointment whose call was never reported. Two of them would dial a campaign twice as fast as you set. If two passes do run at the same moment, each contact is still rung once, and calls placed at the same moment cannot pass a minute limit together. Rate limits and the daily allowance for practice calls are counted by each copy on its own.

## Connecting n8n

### Placing calls from n8n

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

### Getting call results into n8n

After each call the service can send the result to a workflow of yours: a new row in a sheet, a message to a colleague, a lead in your CRM.

1. In n8n, start a workflow with a **Webhook** node: method POST, and set it to respond immediately. The service waits five seconds for an answer, so the work has to come after it.
2. Switch the workflow on and copy the **production** address, not the test one.
3. In the console, open the client, choose **More** > **Edit details** and enter the address under **Send call results to**. It must be a public https address.
4. Under **Alerts and connections** > **Events to its own system** press **Send a test event**. The answer is shown there. "404" means the workflow is not switched on, or the address is the test one.

In the workflow, look at `body.type` first. `call.completed`, `call.failed`, `lead.updated`, `call.opt_out`, `booking.created`, `booking.moved`, `booking.cancelled`, `enquiry.created`, `daily.summary` and `test` are described in [API.md](API.md#events-sent-to-the-client). Use one of `call.completed` and `lead.updated` to add a lead, not both. Leave out events with `body.data.practice`: they come from practice calls. The same `body.id` can arrive twice.

Anyone who knows the address can post to it, so treat it like a password. To be sure that a message is from this service, check its signature as API.md shows, against the raw body.

### Team alerts through n8n

Set `TEAM_ALERT_URL` to the production address of another **Webhook** node, and `TEAM_ALERT_KEY` to a long random text. In that node choose **Header Auth** with the name `Authorization` and the value `Bearer <the same text>`. Each alert is one message with `text`, `clientId`, `callId`, `name`, `summary`, `practice` and `at`; `text` is ready to be passed on, for example to WhatsApp. An alert is tried twice. Send a test from the console's **Setup** page. **WhatsApp: "accepted" is not "delivered".** To somebody who has not written to your number for 24 hours, only a template gets through, and Meta holds many templates of the category Marketing back without saying so in its answer (error 131049 comes later, as a status). Use a template of the category Utility, or let the workflow answer with an error when the message may not have arrived, so that the Setup page does not show a tick that is not true. In a dry run only that test, and the results of practice calls you choose to send, go out.

### Messages to your clients through n8n

This is for the three messages that go to the business that rents the assistant: a caller waits for an answer, a new appointment, the monthly report. Set `CLIENT_MESSAGE_URL` to the production address of a **Webhook** node of its own, and `CLIENT_MESSAGE_KEY` to a long random text, checked with **Header Auth** as above.

1. The body has `kind` (`caller_waiting`, `new_appointment` or `monthly_report`), `to`, `clientId`, `client`, `values` and `text`. `.env.example` lists the values in order, with a ready text for each template.
2. Send the WhatsApp template for that `kind` to `to`, with `values` as its blanks in the same order.
3. **Answer after the sending, not before it.** In the Webhook node, set the answer to come from a **Respond to Webhook** node at the end: `{"ok": true}` when WhatsApp took the message, `{"ok": false, "error": "why"}` when it did not. Any other answer counts as not sent, also the one that n8n gives when a node responds immediately. The service waits 45 seconds.

A message is sent once. When the address does not answer in time, it is not tried again by itself, because the message may have gone out. When a message could not be sent, your team is told: send the report by hand, and ring the client about the caller or the appointment. When a client's record has no Indian number for messages, your team is told once a day. A report is tried again, up to three times in all, only when it certainly did not go out: the address could not be reached, refused the message (a 4xx status) or was not up (503). In a dry run nothing is sent.

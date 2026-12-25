import { cfg, envNum, envStr, suppressionWarning, oldModelWarning } from './config/env.js';
import { voiceWarning } from './engines/voices.js';
import { initDb, db, onStoreLost, storeLostLine } from './db/index.js';
import { seed, findOutdatedAssistants } from './services/clients.js';
import { createApp } from './app.js';
import * as scheduler from './services/scheduler.js';
import { flushClientEvents } from './services/events.js';
import { engineStatus } from './engines/index.js';
import { VERSION } from './version.js';

// A PORT that is a number but not a port (70000, -1, 80.5, 0) is said here, before anything is opened: Node would
// answer it with a stack trace. Left empty, or not a number at all, it counts as not set, like every other setting.
if (!(Number.isInteger(cfg.port) && cfg.port >= 1 && cfg.port <= 65535)) {
  console.error(`Could not start TCC Voice Agent: PORT must be a whole number between 1 and 65535 (it is set to "${envStr('PORT').trim()}").`);
  process.exit(1);
}
const weak = [['INTERNAL_API_KEY', cfg.adminKey], ['BOLNA_WEBHOOK_TOKEN', cfg.webhookSecret]].filter(([, v]) => v.length < 16).map(([k]) => k);
if (weak.length && cfg.prod) {
  console.error(`Refusing to start: ${weak.join(' and ')} must be set to a random value of 16 or more characters (openssl rand -hex 24).`);
  process.exit(1);
}
if (weak.length) console.warn(`⚠️  ${weak.join(' and ')} not set (or too short): ${cfg.allowInsecureDev ? 'ALLOW_INSECURE_DEV is on, so the admin API and webhooks are OPEN to anyone who can reach this port.' : 'the admin API and webhooks will refuse requests until you set them.'}`);
if (cfg.prod && !cfg.databaseUrl) console.warn('⚠️  DATABASE_URL is not set — using the single-node file store. Mount a volume on DATA_DIR.');

// Storage that cannot be opened (another copy of the server already has the data folder, the folder cannot be
// written to, the file that holds the last invoice number cannot be read, DATABASE_URL is not a database address,
// the database is down) is said in one plain line, not as a stack trace. The store's own sentences already say
// what happened and what to do, so they are printed as they are.
const PLAIN = ['STORE_LOCKED', 'STORE_UNUSABLE', 'COUNTERS_UNREADABLE', 'STORE_LOCK_LOST', 'DATABASE_URL_BAD'];
let seeded;
try { await initDb(); seeded = await seed(); } catch (e) {
  console.error(`Could not start TCC Voice Agent: ${PLAIN.includes(e?.code) ? e.message : `the data could not be opened or prepared (${e?.message || e}).`}`);
  await db.close().catch(() => {});
  process.exit(1);
}
const app = createApp();
const server = app.listen(cfg.port, cfg.host, async (err) => {
  if (err) {
    // The port is taken, or we may not use it: say what is wrong and stop, rather than announce a server that is not there.
    const why = err.code === 'EADDRINUSE' ? `port ${cfg.port} is already in use. Stop the other program that is using it, or set PORT to a free port.`
      : err.code === 'EACCES' ? `this user may not listen on port ${cfg.port}. Set PORT to a number above 1024.`
        : `${err.message}.`;
    console.error(`Could not start TCC Voice Agent: ${why}`);
    await db.close().catch(() => {});
    process.exit(1);
  }
  const e = engineStatus();
  console.log(`\n🚀 TCC Voice Agent v${VERSION} on :${cfg.port}`);
  console.log(`   storage=${db.kind}  DRY_RUN=${cfg.dryRun}  engines: bolna=${e.bolna} elevenlabs=${e.elevenlabs}  scheduler=${scheduler.start() ? 'on' : 'off'}${seeded.seeded ? '  (seeded first-run data)' : ''}`);
  console.log(`   Site /   ·  Console /admin   ·  Client portal /portal   ·  Health /health\n`);
  // A warning, never a reason not to start: an .env copied from an older example still sets an expiry for do-not-call requests.
  if (suppressionWarning()) console.warn(`⚠️  ${suppressionWarning()}\n`);
  if (oldModelWarning()) console.warn(`⚠️  ${oldModelWarning()}\n`);
  if (voiceWarning()) console.warn(`⚠️  ${voiceWarning()}\n`);
  // After an update of this software: which accounts have assistants on the engine from the version before? The log
  // says it at once. The team is told only if it is still so half an hour later: whoever installs a release updates
  // the assistants right after it, and three people got a WhatsApp message about it every time.
  const older = (mark) => findOutdatedAssistants({ mark }).catch(() => []); // storage trouble is reported by whatever needs it next
  older(false).then((old) => { if (old.length) console.warn(`⚠️  ${old.length} client(s) have assistants from an earlier version on the voice engine. Open each of them in the console and choose "Update assistants".\n`); });
  setTimeout(() => older(true), 30 * 60e3).unref();
});

// Shutting down: stop taking requests, let the call being placed finish and be recorded, let the events for
// calls already answered go out, and only then close storage. The last-resort timer is longer than the voice
// engine's own time limit (20 seconds) plus the few seconds given to open requests and events, so it never
// cuts a dial off half-way. Give the container at least as long before it is killed (SHUTDOWN_GRACE_MS).
const GRACE_MS = Math.max(1000, envNum('SHUTDOWN_GRACE_MS', 45000) || 45000);
let closing = false;
// The data folder was taken over by another copy, or removed (file storage only): nothing more can be read or
// saved, so this copy says so and stops with exit code 1, and whatever keeps the service running starts a fresh
// one. On its way out it starts no new dialer pass and lets the events for calls already answered go out: they
// are held in memory and need no storage. The request that ran into the loss is answered first (a 503).
onStoreLost((err) => {
  if (closing) return;
  closing = true;
  console.error(storeLostLine(err));
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 8000).unref(); // last resort: a client's address that never answers
  scheduler.stop().catch(() => {});
  setTimeout(() => { server.close(); flushClientEvents(5000).finally(() => process.exit(1)); }, 250);
});
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    console.log(`\n${sig} received — shutting down`);
    setTimeout(() => { console.error(`Shutdown did not finish in ${Math.round(GRACE_MS / 1000)} seconds — stopping now.`); process.exit(1); }, GRACE_MS).unref();
    const closed = new Promise((r) => server.close(r));
    await scheduler.stop();
    // Requests being answered get a few more seconds; a connection that just sits open is not waited for.
    await Promise.race([closed, new Promise((r) => setTimeout(r, 5000).unref())]);
    server.closeAllConnections?.();
    await flushClientEvents(5000);
    await db.close().catch(() => {});
    process.exit(0);
  });
}
export default app;

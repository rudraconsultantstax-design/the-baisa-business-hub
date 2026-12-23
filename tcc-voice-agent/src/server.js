import { cfg } from './config/env.js';
import { initDb, db } from './db/index.js';
import { seed } from './services/clients.js';
import { createApp } from './app.js';
import * as scheduler from './services/scheduler.js';
import { engineStatus } from './engines/index.js';
import { VERSION } from './version.js';

if (cfg.prod && !cfg.adminKey) console.warn('⚠️  INTERNAL_API_KEY is not set — admin and tenant APIs will refuse requests (fail-closed).');
if (cfg.prod && !cfg.webhookSecret) console.warn('⚠️  BOLNA_WEBHOOK_TOKEN is not set — Bolna webhooks will be rejected (fail-closed).');
if (cfg.prod && !cfg.databaseUrl) console.warn('⚠️  DATABASE_URL is not set — using the single-node file store. Mount a volume on DATA_DIR.');

await initDb();
const seeded = await seed();
const app = createApp();
const server = app.listen(cfg.port, () => {
  const e = engineStatus();
  console.log(`\n🚀 TCC Voice Agent v${VERSION} on :${cfg.port}`);
  console.log(`   storage=${db.kind}  DRY_RUN=${cfg.dryRun}  engines: bolna=${e.bolna} elevenlabs=${e.elevenlabs}  scheduler=${scheduler.start() ? 'on' : 'off'}${seeded.seeded ? '  (seeded first-run data)' : ''}`);
  console.log(`   Site /   ·  Console /admin   ·  Client portal /portal   ·  Health /health\n`);
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    console.log(`\n${sig} received — shutting down`);
    scheduler.stop();
    server.close(async () => { await db.close().catch(() => {}); process.exit(0); });
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
export default app;

import { cfg } from './config/env.js';
import { initDb, db } from './db/index.js';
import { seed } from './services/clients.js';
import { createApp } from './app.js';
import * as scheduler from './services/scheduler.js';
import { engineStatus } from './engines/index.js';
import { VERSION } from './version.js';

const weak = [['INTERNAL_API_KEY', cfg.adminKey], ['BOLNA_WEBHOOK_TOKEN', cfg.webhookSecret]].filter(([, v]) => v.length < 16).map(([k]) => k);
if (weak.length && cfg.prod) {
  console.error(`Refusing to start: ${weak.join(' and ')} must be set to a random value of 16 or more characters (openssl rand -hex 24).`);
  process.exit(1);
}
if (weak.length) console.warn(`⚠️  ${weak.join(' and ')} not set (or too short): ${cfg.allowInsecureDev ? 'ALLOW_INSECURE_DEV is on, so the admin API and webhooks are OPEN to anyone who can reach this port.' : 'the admin API and webhooks will refuse requests until you set them.'}`);
if (cfg.prod && !cfg.databaseUrl) console.warn('⚠️  DATABASE_URL is not set — using the single-node file store. Mount a volume on DATA_DIR.');

await initDb();
const seeded = await seed();
const app = createApp();
const server = app.listen(cfg.port, cfg.host, () => {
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

// What keeps the service running well: the backup download (its own token, no console key), and for the reseller
// the set-up checklist and the test alert.
import { Router } from 'express';
import { rateLimit, wrap } from '../middleware.js';
import { db } from '../db/index.js';
import { audit } from '../services/audit.js';
import { backupProblem, backupToken, noteBackup, writeBackup } from '../services/backup.js';
import { checklist } from '../services/setup.js';
import { channelsOn, channelLabel, halfSet, notifyTeam } from '../integrations/notify.js';
import { safeEqual } from '../util/ids.js';
import { log } from '../util/log.js';

export const opsApi = Router();
export const opsAdmin = Router();

// The token travels in a header only: an address ends up in logs, in browser histories and in other people's hands.
// It opens nothing: the file is encrypted with another key made from BACKUP_KEY (services/backup.js).
const STALL_MS = 60000; // a receiver that takes nothing for this long is hung up on: it would hold storage's snapshot open
let busy = false;
opsApi.get('/backup', rateLimit({ bucket: 'backup', perMin: 6 }), wrap(async (req, res) => {
  const off = backupProblem();
  if (off) return res.status(503).json({ ok: false, error: off });
  const given = /^Bearer\s+(\S+)\s*$/i.exec(req.header('authorization') || '')?.[1];
  if (!safeEqual(given, backupToken())) return res.status(401).json({ ok: false, error: 'This download needs the backup token. Print it on the server with "node src/cli.js backup:token", and send it in a header: Authorization: Bearer <token>.' });
  res.set('Cache-Control', 'no-store');
  if (req.method === 'HEAD') return res.end(); // "is it there?" is answered without reading all of storage
  if (busy) return res.status(409).json({ ok: false, error: 'A backup is being downloaded right now. Try again when it has finished.' });
  busy = true;
  let info = null;
  try {
    await db.ping(); // storage that is down is an error answer, not a broken download
    const at = new Date();
    res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="tcc-voice-${at.toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}.tccbackup"` });
    res.setTimeout(STALL_MS, () => res.destroy());
    try { info = await writeBackup(res, at); }
    catch (e) { if (!res.destroyed) throw e; log.warn('backup', 'A backup download was broken off before the end, so that file is not complete.', { error: e.message }); }
    if (info) await noteBackup(info);
    await audit('backup', 'backup.download', 'storage', { complete: !!info, bytes: info?.bytes ?? null, records: info?.records ?? null });
  } finally { busy = false; }
}));

opsAdmin.get('/setup', wrap(async (_req, res) => res.json({ ok: true, ...(await checklist()) })));

// Goes out in a dry run too: it is what the person asked for, and a dry run is when alerts are being set up.
opsAdmin.post('/alerts/test', rateLimit({ bucket: 'alert-test', perMin: 6 }), wrap(async (req, res) => {
  const on = channelsOn();
  if (!on.length) return res.status(400).json({ ok: false, error: `No alert channel is set up yet, so there is nothing to test. ${halfSet().join(' ') || 'The free way is Telegram: see "Alerts to your team" on the Setup page.'}` });
  const r = await notifyTeam('This is a test alert from your voice assistant, sent from the Setup page. If you can read it, alerts reach you here.', {}, { test: true });
  await audit(req.actor, 'alerts.test', 'team', { delivered: r.delivered, failed: r.failed.map((f) => f.channel) });
  res.json({ ok: !r.failed.length, channels: on.map((key) => ({ channel: key, label: channelLabel(key), delivered: r.delivered.includes(key), error: r.failed.find((f) => f.channel === key)?.error || null })) });
}));

// DPDP Act 2023 data-principal rights + storage limitation.
import { db } from '../db/index.js';
import { cfg } from '../config/env.js';
import { normalizePhone } from '../util/ids.js';
import { audit } from './audit.js';

// Right of access: everything we hold about one phone number for one client.
export async function exportSubject(clientId, number) {
  const n = normalizePhone(number);
  return {
    clientId, number: n, exportedAt: new Date().toISOString(),
    calls: await db.list('calls', { where: { clientId, customer: n } }),
    leads: [await db.get('leads', `${clientId}:${n}`)].filter(Boolean),
    consent: await db.list('consent', { where: { clientId, number: n } }),
    suppression: [await db.get('suppression', `${clientId}:${n}`)].filter(Boolean),
  };
}

// Right to erasure. The suppression entry is deliberately KEPT (it is how "never call me again" is honoured),
// and usage rows are kept because they carry no personal data — only seconds for billing.
export async function eraseSubject(clientId, number, actor = 'admin') {
  const n = normalizePhone(number);
  const counts = {
    calls: await db.delWhere('calls', { clientId, customer: n }),
    leads: (await db.del('leads', `${clientId}:${n}`)) ? 1 : 0,
    consent: await db.delWhere('consent', { clientId, number: n }),
    campaignContacts: await db.delWhere('campaign_contacts', { clientId, to: n }),
  };
  await audit(actor, 'privacy.erase', `${clientId}:${n.slice(0, 6)}****`, counts);
  return { clientId, erased: counts, suppressionKept: true };
}

// Storage limitation: after RETENTION_DAYS strip transcripts, recordings and extracted fields from call logs.
// Only un-purged logs are scanned (oldest first), so the job stays fast however much history accumulates.
export async function purgeExpired(now = new Date(), { batch = 1000, maxBatches = 20 } = {}) {
  const cutoff = new Date(now.getTime() - cfg.retentionDays * 86400000).toISOString();
  let purged = 0;
  for (let i = 0; i < maxBatches; i++) {
    const rows = await db.list('calls', { where: { purged: false }, sort: 'at', dir: 'asc', limit: batch });
    const expired = rows.filter((c) => c.at && c.at < cutoff);
    for (const c of expired) {
      await db.patch('calls', c.id, { transcript: '', recordingUrl: null, extracted: null, summary: null, name: '', purged: true, purgedAt: now.toISOString() });
      purged++;
    }
    if (expired.length < rows.length || rows.length < batch) break; // reached logs that are still within retention
  }
  return { purged, cutoff };
}

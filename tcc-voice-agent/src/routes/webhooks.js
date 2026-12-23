import { Router } from 'express';
import * as bolna from '../engines/bolna.js';
import * as eleven from '../engines/elevenlabs.js';
import * as razorpay from '../integrations/razorpay.js';
import { processCallEvent } from '../services/events.js';
import { markPaidByNumber } from '../services/billing.js';
import { wrap } from '../middleware.js';
import { inc } from '../util/metrics.js';
import { log } from '../util/log.js';

export const webhooks = Router();

async function handle(engineName, evt, res) {
  if (evt.unauthorized) { inc('webhooks_total', { engine: engineName, result: 'unauthorized' }); return res.status(401).json({ ok: false, error: 'bad token' }); }
  try {
    const out = await processCallEvent(evt);
    inc('webhooks_total', { engine: engineName, result: out.duplicate ? 'duplicate' : out.ignored ? 'ignored' : out.ok ? evt.kind : 'error' });
    return res.json(out);
  } catch (e) {
    log.error('webhook', 'processing failed', { engine: engineName, error: e.message });
    inc('webhooks_total', { engine: engineName, result: 'error' });
    return res.status(200).json({ ok: false, error: 'processing error' }); // 200 so the provider does not hammer retries
  }
}

// {PUBLIC_BASE_URL}/webhooks/bolna?client_id=<id>&agent=<key>&token=<per-agent token>
webhooks.post('/bolna', wrap(async (req, res) => handle('bolna', bolna.parseWebhook({ body: req.body, query: req.query }), res)));

// Workspace-level post-call webhook, HMAC-signed (ElevenLabs-Signature).
webhooks.post('/elevenlabs', wrap(async (req, res) => handle('elevenlabs', eleven.parseWebhook({ body: req.body, rawBody: req.rawBody, headers: req.headers }), res)));

// Razorpay payment-link paid -> mark the invoice paid.
webhooks.post('/razorpay', wrap(async (req, res) => {
  if (!razorpay.verifyWebhook(req.rawBody, req.header('x-razorpay-signature'))) return res.status(401).json({ ok: false, error: 'bad signature' });
  const ev = req.body?.event;
  const link = req.body?.payload?.payment_link?.entity;
  if (ev === 'payment_link.paid' && link?.reference_id) {
    const inv = await markPaidByNumber(link.reference_id, { ref: req.body?.payload?.payment?.entity?.id || link.id, method: 'razorpay', actor: 'razorpay' });
    return res.json({ ok: true, paid: !!inv, invoice: inv?.number || null });
  }
  res.json({ ok: true, ignored: ev || 'unknown' });
}));

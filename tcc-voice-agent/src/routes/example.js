// The door to the example portal: no key, nothing can be changed, and a store of its own (services/example.js).
// GET requests are answered by the portal's real functions. The only things that can be sent are the lines of a practice
// call, because talking to the assistant is what a visitor came for; they cost the free AI allowance, so there is a limit
// for each visitor and for all of them together (EXAMPLE_DAY in services/practice.js).
import { exampleStore, exampleId, PORTAL } from '../services/example.js';
import { inStore } from '../db/index.js';
import { getClient } from '../services/clients.js';
import { rateLimit, addressOf } from '../middleware.js';
import { envBool } from '../config/env.js';

const LOOK_ONLY = 'This is an example account, for looking around. Nothing is saved here.';
const TALK = new Set(['/practice/reply', '/practice/finish']);
const looking = rateLimit({ bucket: 'example', perMin: 90 }), talking = rateLimit({ bucket: 'example-talk', perMin: 10 });
// The page of an invoice is looked up among the real accounts, so the example hands out no link to one.
const withoutLinks = (res) => { const json = res.json.bind(res); res.json = (b) => json(Array.isArray(b?.invoices) ? { ...b, invoices: b.invoices.map(({ url, paymentLink, ...i }) => i) } : b); };

export function exampleGate(req, res, next) {
  if (envBool('SITE_EXAMPLE', true) === false) return res.status(404).json({ ok: false, error: 'not found' });
  const talk = req.method === 'POST' && TALK.has(req.path);
  if (req.method === 'POST' && req.path === '/downloads') return res.json({ ok: true }); // the note that a file was saved: there is nothing to note
  if (req.method !== 'GET' && !talk) return res.status(403).json({ ok: false, code: 'EXAMPLE', error: LOOK_ONLY });
  const enter = async () => {
    try {
      const trade = req.query.trade === undefined ? null : exampleId(String(req.query.trade));
      if (req.query.trade !== undefined && !trade) return res.status(404).json({ ok: false, error: 'There is no example for this kind of business.' });
      const store = await exampleStore();
      await inStore(store, async () => {
        req.client = { ...(await getClient(trade || PORTAL)), ...(talk ? { visitor: addressOf(req) } : {}) }; req.actor = 'example'; req.isAdmin = false;
        if (req.path === '/invoices') withoutLinks(res);
        if (talk && req.body && typeof req.body === 'object') { delete req.body.send; delete req.body.number; }
        next(); // everything after this, up to the answer, runs beside the real accounts
      });
    } catch (e) { next(e); }
  };
  looking(req, res, (e) => (e ? next(e) : talk ? talking(req, res, (e2) => (e2 ? next(e2) : enter())) : enter()));
}

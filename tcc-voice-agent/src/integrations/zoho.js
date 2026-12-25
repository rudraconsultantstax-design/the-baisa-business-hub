// Zoho CRM (India DC) — refresh-token OAuth, upsert a Lead by phone with the call summary.
import { cfg, isDryRun, envStr } from '../config/env.js';
import { httpJson } from '../util/http.js';

const ACCOUNTS = () => envStr('ZOHO_ACCOUNTS_URL', 'https://accounts.zoho.in').trim();
const API = () => envStr('ZOHO_API_DOMAIN', 'https://www.zohoapis.in').trim();
let _token = null, _exp = 0;

async function accessToken() {
  if (_token && Date.now() < _exp) return _token;
  const params = new URLSearchParams({ refresh_token: cfg.zohoRefresh, client_id: envStr('ZOHO_CLIENT_ID'), client_secret: envStr('ZOHO_CLIENT_SECRET'), grant_type: 'refresh_token' });
  // Asking for a token twice is harmless, so this POST may be retried. The address carries the refresh token and
  // client secret; httpJson names only the host when it fails.
  const j = await httpJson(`${ACCOUNTS()}/oauth/v2/token?${params}`, { method: 'POST', label: 'zoho-auth', idempotent: true });
  if (!j.access_token) throw new Error('Zoho token error: ' + (j.error || 'no access_token'));
  _token = j.access_token; _exp = Date.now() + 55 * 60 * 1000;
  return _token;
}

export const isDry = () => isDryRun(cfg.zohoRefresh);

export async function upsertLead({ name, phone, intent, source = 'AI Voice Agent', score, summary, transcript, recordingUrl }) {
  if (isDry()) return { id: 'dry-lead-' + Date.now(), dryRun: true };
  const token = await accessToken();
  const [first, ...rest] = String(name || 'Voice Lead').trim().split(/\s+/);
  const j = await httpJson(`${API()}/crm/v8/Leads/upsert`, {
    method: 'POST', label: 'zoho', idempotent: true, // an upsert keyed on Phone: repeating it updates the same lead
    headers: { Authorization: `Zoho-oauthtoken ${token}` },
    body: {
      data: [{
        Last_Name: rest.join(' ') || first || 'Lead', First_Name: rest.length ? first : undefined, Phone: phone, Lead_Source: source,
        Description: [intent && `Intent: ${intent}`, score != null && `Score: ${score}`, summary && `Summary: ${summary}`, recordingUrl && `Recording: ${recordingUrl}`, transcript && `Transcript:\n${String(transcript).slice(0, 6000)}`].filter(Boolean).join('\n'),
      }],
      duplicate_check_fields: ['Phone'],
    },
  });
  const id = j?.data?.[0]?.details?.id;
  if (!id) throw new Error('Zoho upsert failed: ' + JSON.stringify(j).slice(0, 200));
  return { id };
}

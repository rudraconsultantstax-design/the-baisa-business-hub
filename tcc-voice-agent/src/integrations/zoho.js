// Zoho CRM (India DC) — refresh-token OAuth, upsert a Lead by phone with the call summary.
import { cfg, isDryRun } from '../config/env.js';
import { httpJson } from '../util/http.js';

const ACCOUNTS = () => process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in';
const API = () => process.env.ZOHO_API_DOMAIN || 'https://www.zohoapis.in';
let _token = null, _exp = 0;

async function accessToken() {
  if (_token && Date.now() < _exp) return _token;
  const params = new URLSearchParams({ refresh_token: process.env.ZOHO_REFRESH_TOKEN, client_id: process.env.ZOHO_CLIENT_ID, client_secret: process.env.ZOHO_CLIENT_SECRET, grant_type: 'refresh_token' });
  const j = await httpJson(`${ACCOUNTS()}/oauth/v2/token?${params}`, { method: 'POST', label: 'zoho-auth' });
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
    method: 'POST', label: 'zoho', headers: { Authorization: `Zoho-oauthtoken ${token}` },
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

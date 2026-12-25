// Is this a public https address we are willing to POST to on someone else's say-so?
// Used for a client's own webhook URL, so the service cannot be pointed at itself, at the
// cloud metadata address or at anything on the private network.
import net from 'node:net';
import { lookup } from 'node:dns/promises';

const v4 = (ip) => ip.split('.').map(Number);
export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = v4(ip);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith('::ffff:');
  }
  return true; // not an IP at all
}

// Shape check, no network: https, a real host name or a public IP literal.
export function isPublicHttpsUrl(url) {
  let u; try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host)) return !isPrivateIp(host);
  if (!host.includes('.') || /(^|\.)(localhost|local|internal|lan|home|intranet)$/.test(host)) return false;
  return true;
}

// Shape check plus DNS: every address the name resolves to must be public. A name that does not
// resolve is treated as unsafe.
export async function resolvesPublic(url) {
  if (!isPublicHttpsUrl(url)) return false;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return true;
  try {
    const addrs = await lookup(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch { return false; }
}

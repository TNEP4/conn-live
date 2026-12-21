// Can a URL be shown inside Conn's stage (an iframe)? The browser hides cross-origin response headers from the app,
// so the server reads them: X-Frame-Options DENY / SAMEORIGIN, or a CSP frame-ancestors that does not allow any
// origin, means no. Answers true / false / null (unknown: the site did not answer in time). Cached 10 minutes.
// Local and tailnet addresses are the human's own tools: true, never fetched. Anything else goes out through
// safeFetch, which refuses private and local destinations however they are written or resolved, and vets every
// redirect (Codex v1.5 #1): a refused one is unknown (null), never fetched.
import { isLocalUrl } from './artifacts.mjs';
import { safeFetch, blockedLiteral } from './safe-fetch.mjs';

const TTL = 10 * 60 * 1000;
const cache = new Map(); // href -> { at, value }


/** the framing verdict from response headers alone (exported for tests) */
export function framableFrom(headers) {
  const get = (k) => (typeof headers.get === 'function' ? headers.get(k) : headers[k]) || '';
  const xfo = String(get('x-frame-options')).trim().toLowerCase();
  if (xfo === 'deny' || xfo === 'sameorigin') return false;
  const csp = String(get('content-security-policy'));
  const fa = /(?:^|;)\s*frame-ancestors\s+([^;]*)/i.exec(csp);
  if (fa) {
    const srcs = fa[1].trim().split(/\s+/).filter(Boolean).map((s) => s.toLowerCase());
    if (!srcs.includes('*')) return false; // 'none', 'self' or a fixed list: Conn's origin is not in it
  }
  return true;
}

export async function probeFramable(url, { fetchImpl, lookup, now = Date.now, timeoutMs = 4000 } = {}) {
  const get = fetchImpl || ((href, o) => safeFetch(href, { ...o, timeoutMs, ...(lookup ? { lookup } : {}) }));
  let u; try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (isLocalUrl(u.href) || u.hostname.endsWith('.ts.net')) return true;
  if (blockedLiteral(u)) return null; // a private IP literal in any notation: not probed, not cached
  const hit = cache.get(u.href);
  if (hit && now() - hit.at < TTL) return hit.value;
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
  let value = null;
  try {
    const r = await get(u.href, { method: 'GET', redirect: 'follow', signal: ac.signal, headers: { 'user-agent': 'Mozilla/5.0 (Conn link check)', accept: 'text/html' } });
    value = framableFrom(r.headers);
    try { await r.body?.cancel?.(); } catch { /* headers are all we need */ }
  } catch { value = null; } finally { clearTimeout(t); }
  cache.set(u.href, { at: now(), value });
  return value;
}

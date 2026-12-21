// B90 (11 Dec): Neon's sources came as Google grounding links, two hundred characters of token each: the tab he opened
// was named "auziyqesmdtyuhnkz-aievh3..." and he closed it after 8 s. An engine's redirect link is turned into the real
// address before anyone sees it (an answer landing in the room, a link opened as a tab), with the room's own fetch rules
// (server/safe-fetch.mjs). Only the redirect itself is asked, headers only: the page it points to is never fetched here.
import { safeFetch, hostReach } from './safe-fetch.mjs';

export const LINKS_MS = 2500; // an answer never waits longer than this for its links
const MAX_LINKS = 40;
const BlockedHere = Symbol('blocked');
const seen = new Map(); // redirect -> where it points

/** Is this address an engine's or a search page's redirect? -> { to } when the target is in it, { ask: true }, or null */
export function redirectOf(href) {
  let u; try { u = new URL(String(href)); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const h = u.hostname.toLowerCase();
  if (h === 'vertexaisearch.cloud.google.com' && u.pathname.startsWith('/grounding-api-redirect/')) return { ask: true };
  if (/(^|\.)google\.[a-z.]{2,6}$/.test(h) && u.pathname === '/url') { const to = u.searchParams.get('q') || u.searchParams.get('url'); return to ? { to } : null; }
  if (h === 'duckduckgo.com' && u.pathname.startsWith('/l/')) { const to = u.searchParams.get('uddg'); return to ? { to } : null; }
  return null;
}

/** What is behind a link -> { state, url? }: 'plain' (no redirect), 'real' (url: the page), 'unresolved' (the redirect does
 *  not answer in time), 'blocked' (it leads to a private or local address, by number or by name, or to something that is
 *  no web page): a blocked one is never opened, the wrapper included, since the browser would follow it there (review of
 *  round 5, part 2: 3). Remembered for the life of the process, except what did not answer. */
export async function resolveLink(href, { fetchImpl = safeFetch, lookup, ms = LINKS_MS } = {}) {
  let url = String(href); let hops = 0;
  for (;; hops++) {
    const r = redirectOf(url);
    if (!r) break;
    if (hops >= 3) return { state: 'blocked' }; // a wrapper in a wrapper in a wrapper: not a link anyone means
    let to = r.to;
    if (r.ask) {
      if (!seen.has(url)) {
        const got = await fetchImpl(url, { method: 'HEAD', manual: true, timeoutMs: ms }).then((x) => x.headers.get('location') || '', (e) => (e?.blocked ? BlockedHere : undefined));
        if (got === BlockedHere) return { state: 'blocked' }; // the wrapper itself is refused by the room's fetch rules
        if (!got) return { state: 'unresolved' };
        seen.set(url, got); if (seen.size > 1000) seen.delete(seen.keys().next().value);
      }
      to = seen.get(url);
    }
    let u; try { u = new URL(to, url); } catch { return { state: 'blocked' }; }
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return { state: 'blocked' };
    const reach = await hostReach(u, { ...(lookup ? { lookup } : {}), ms });
    if (reach === 'blocked') return { state: 'blocked' };
    if (reach === 'unknown') return { state: 'unresolved' };
    url = u.href;
  }
  return hops ? { state: 'real', url } : { state: 'plain', url };
}
/** "granola.ai/pricing": what a bare link reads as */
export function linkLabel(href) {
  try { const u = new URL(href); const p = u.pathname.replace(/\/+$/, ''); return `${u.hostname.replace(/^www\./, '')}${p.length > 1 && p.length <= 50 ? p : ''}`; } catch { return String(href); }
}
export const UNRESOLVED = 'Google search source';
export const BLOCKED = 'link left out: it leads to a private address';
/** The tab's name for a real page: the site first ("granola.ai: Pricing") */
export function pageTitle(href, label) { const site = linkLabel(new URL(href).origin); return label && label.toLowerCase() !== site && label !== new URL(href).host ? `${site}: ${label}` : site; }

const LINK = /https?:\/\/[^\s<>()[\]"'`|]+/g;
/** Every redirect link in a text replaced by the page it stands for, with a name people can read. A link that does not
 *  resolve keeps working and reads as what it is. Nothing to resolve: the text as it is, at once. */
export async function readableLinks(text, opts = {}) {
  const src = String(text || '');
  const all = [...new Set(src.match(LINK) || [])].map((u) => u.replace(/[.,;:!?]+$/, '')).filter((u) => redirectOf(u)).slice(0, MAX_LINKS);
  if (!all.length) return src;
  const real = new Map(await Promise.all(all.map(async (u) => [u, await resolveLink(u, opts).catch(() => ({ state: 'unresolved' }))])));
  const link = (u, label) => { const r = real.get(u); return r.state === 'blocked' ? `${label || 'a link'} (${BLOCKED})` : `[${label || (r.url ? linkLabel(r.url) : UNRESOLVED)}](${r.url || u}`; };
  // [label](link): a label that is itself the link is named too; then the bare ones
  let out = src.replace(/\[([^\]]*)\]\(\s*(https?:\/\/[^\s)]+)([^)]*)\)/g, (m, label, u, rest) => {
    if (!real.has(u)) return m;
    const s = link(u, /^\s*$|https?:\/\/|^[\w-]{30,}$/.test(label) ? '' : label);
    return real.get(u).state === 'blocked' ? s : `${s}${rest})`;
  });
  for (const u of [...real.keys()].sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(`(?<!\\]\\(\\s*)${u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w%/=&-])`, 'g'), () => (real.get(u).state === 'blocked' ? link(u) : `${link(u)})`));
  return out;
}

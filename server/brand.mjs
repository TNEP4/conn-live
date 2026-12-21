// Agents arrive looking like themselves (contract v1.5, CON-3). A participant named for a known brand gets its
// built-in mark; otherwise a logo found in the room's own repos (search_roots); otherwise Brandfetch, only with
// BRANDFETCH_API_KEY set and never blocking the add. Image avatars are files in the room's assets/ folder, served
// from /assets/<file>: a URL given at setup is fetched once and cached there, the app never fetches one at render.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { err } from './store.mjs';
import { safeFetch, readLimited } from './safe-fetch.mjs';

/** a file in the room's assets/ folder: no path, no dot-dot, an image extension */
export const IMG_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(svg|png|jpe?g|webp)$/i;
/** the marks the app ships (app/src/assets) */
export const LOGOS = ['claude', 'gemini', 'hermes', 'codex', 'antigravity'];
/** built-in brands: the mark, and the brand colour when the participant has none of its own */
export const BUILTIN = {
  gemini: { avatar: 'logo:gemini', color: '#4E82EE' },
  claude: { avatar: 'logo:claude', color: '#D97757' },
  hermes: { avatar: 'logo:hermes', color: 'oklch(0.66 0.14 70)' },
};

export function avatarOk(a) {
  if (typeof a !== 'string') return false;
  if (a === 'initial' || a === 'orb') return true;
  if (/^glyph:[\p{L}\p{N}]{1,2}$/u.test(a)) return true;
  if (/^logo:/.test(a)) return LOGOS.includes(a.slice(5));
  return a.startsWith('img:') && IMG_FILE.test(a.slice(4)) && !a.includes('..');
}
/** a letter, an initial or nothing: an avatar a real mark should replace */
export const placeholder = (a) => !a || a === 'initial' || /^glyph:/.test(a);

/** "Gemini", "Gemini (critic)", "hermes-ops" -> its built-in brand, if any */
export function builtinBrand(name, id) {
  for (const s of [name, id]) {
    const k = String(s || '').toLowerCase().trim().split(/[\s(_-]/)[0];
    if (BUILTIN[k]) return { key: k, ...BUILTIN[k] };
  }
  return null;
}

const slug = (s) => String(s || 'agent').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent';
const TYPES = { 'image/svg+xml': 'svg', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MAX_BYTES = 512 * 1024;
/** an SVG that could run anything is refused (it is shown in <img>, but a direct visit must stay inert too; /avatars/
 *  also serves it under a no-script sandbox CSP). Namespace-aware (Codex v1.5 #9): `<s:script xmlns:s="...svg">` is a
 *  script, so element and attribute names are checked with any prefix, after character references are decoded. */
const DANGER_EL = /<\s*(?:[\w.-]+:)?(script|foreignObject|iframe|embed|object|handler|listener|frame|frameset|applet|base|meta|link)\b/i;
const DANGER_ATTR = /[\s"'/](?:[\w.-]+:)?on[a-z]+\s*=/i;
const HREF = /[\s"'/](?:[\w.-]+:)?(?:href|src|action|formaction|from|to|values)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const decodeRefs = (t) => t
  .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
  .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
  .replace(/&(colon|tab|newline);/gi, (_, n) => ({ colon: ':', tab: '\t', newline: '\n' })[n.toLowerCase()]);
export function unsafeSvg(text) {
  const t = decodeRefs(String(text));
  if (/<!(DOCTYPE|ENTITY)|<\?xml-stylesheet/i.test(t)) return true; // entities can spell anything the checks look for
  if (DANGER_EL.test(t) || DANGER_ATTR.test(t)) return true;
  for (const m of t.matchAll(HREF)) {
    const v = (m[1] ?? m[2] ?? m[3] ?? '').replace(/[\s\0-\x1f]+/g, '').toLowerCase();
    if (/^(javascript|data|vbscript):/.test(v)) return true;
  }
  return /javascript:|vbscript:/i.test(t.replace(/[\s\0-\x1f]+/g, ''));
}

async function store(ctx, base, buf, ext) {
  if (buf.length > MAX_BYTES) throw err(400, `the image is ${Math.round(buf.length / 1024)} KB; the limit is 512 KB`);
  if (ext === 'svg' && unsafeSvg(buf.toString('utf8'))) throw err(400, 'that SVG carries script or embedded content; use a plain SVG or a PNG');
  const file = `${slug(base)}-${crypto.createHash('sha256').update(buf).digest('hex').slice(0, 8)}.${ext}`;
  await ctx.store.write(`assets/${file}`, buf);
  return `img:${file}`;
}

/** an https image URL, fetched once (5 s, 512 KB, image types only) into assets/; returns its img: avatar */
export async function cacheImage(ctx, url, base, fetchImpl) {
  let u;
  try { u = new URL(url); } catch { throw err(400, 'not a valid image URL'); }
  if (u.protocol !== 'https:') throw err(400, 'an image avatar URL must be https');
  // safeFetch: public addresses only, https on every hop, at most 3 redirects, 5 s for the chain (Codex v1.5 #1)
  const get = fetchImpl || ((href, o) => safeFetch(href, { ...o, protocols: ['https:'], timeoutMs: 5000 }));
  const r = await get(u.href, { signal: AbortSignal.timeout(5000), redirect: 'follow' }).catch((e) => { throw err(400, `could not fetch the image: ${e.message}`); });
  if (!r.ok) { try { await r.body?.cancel?.(); } catch { /* gone */ } throw err(400, `could not fetch the image (HTTP ${r.status})`); }
  const ext = TYPES[(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()];
  if (!ext) { try { await r.body?.cancel?.(); } catch { /* gone */ } throw err(400, 'the URL is not an SVG, PNG, JPEG or WebP image'); }
  // counted while it streams, cancelled past 512 KB: never buffered whole first (Codex v1.5 #10)
  const buf = await readLimited(r, MAX_BYTES).catch((e) => { throw err(400, e.tooBig ? 'the image is over 512 KB; the limit is 512 KB' : `could not read the image: ${e.message}`); });
  return store(ctx, base, buf, ext);
}

/** an avatar as given to agent.add / agents.mint: an https URL is cached; anything else must already be valid */
export async function normalizeAvatar(ctx, avatar, base, fetchImpl) {
  if (avatar === undefined || avatar === null || avatar === '') return undefined;
  const a = String(avatar).trim();
  if (/^img:https?:\/\//i.test(a)) return cacheImage(ctx, a.slice(4), base, fetchImpl);
  if (/^https?:\/\//i.test(a)) return cacheImage(ctx, a, base, fetchImpl);
  if (!avatarOk(a)) throw err(400, `avatar must be initial, glyph:<one or two letters>, logo:${LOGOS.join('|')}, img:<file in the room's assets/> or an https image URL`);
  return a;
}

const SKIP = new Set(['node_modules', '.git', 'dist', '.dist', '.local', '.next', 'build', 'coverage', '.cache', '.venv', 'vendor']);
/** a logo for `name` in the room's own repos: a file called logo/<name>-logo/<name>.svg|png under a folder that
 *  names the brand (the repo itself counts). Bounded: depth 5, 4000 entries per root. */
export function findLocalLogo(roots, name) {
  const want = slug(name).split('-')[0];
  if (!want || want.length < 3) return null;
  const NAME = new RegExp(`^(logo|${want}[-_]?(logo|mark|icon)?|(logo|mark|icon)[-_]?${want})\\.(svg|png)$`, 'i');
  const hits = [];
  for (const root of roots || []) {
    let seen = 0;
    const walk = (dir, depth, named) => {
      if (depth > 5 || seen > 4000) return;
      let ents;
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (++seen > 4000) return;
        if (e.name.startsWith('.') && e.name !== '.') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p, depth + 1, named || e.name.toLowerCase().includes(want)); }
        else if (e.isFile() && NAME.test(e.name) && (named || e.name.toLowerCase().includes(want))) hits.push(p);
      }
    };
    walk(root, 0, path.basename(root).toLowerCase().includes(want));
  }
  // the shortest path wins (design/logo.svg over a deep screenshot folder), SVG before PNG
  hits.sort((a, b) => a.split(path.sep).length - b.split(path.sep).length || (a.endsWith('.svg') ? -1 : 1));
  return hits[0] || null;
}

/** the brand colour of an SVG: its most used fill or stroke that is not black, white or grey */
export function svgColor(text) {
  const count = new Map();
  for (const m of String(text).matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    let h = m[1].toLowerCase();
    if (h.length === 3) h = [...h].map((c) => c + c).join('');
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    if (Math.max(r, g, b) - Math.min(r, g, b) < 24) continue; // a grey, black or white
    count.set(h, (count.get(h) || 0) + 1);
  }
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? `#${best[0].toUpperCase()}` : null;
}

/** Brandfetch (https://docs.brandfetch.com): the brand's icon or symbol and its accent colour; 4 s, never throws */
export async function brandfetch(name, key, fetchImpl = fetch) {
  if (!key) return null;
  const domain = /\./.test(name) ? name : `${slug(name).split('-')[0]}.com`;
  try {
    const r = await fetchImpl(`https://api.brandfetch.io/v2/brands/${encodeURIComponent(domain)}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(4000) });
    if (!r.ok) return null;
    const b = await r.json();
    const rank = { icon: 0, symbol: 1, logo: 2 };
    const logos = (b.logos || []).filter((l) => l.type in rank).sort((x, y) => rank[x.type] - rank[y.type]);
    let url = null;
    for (const l of logos) {
      const f = (l.formats || []).find((x) => x.format === 'svg') || (l.formats || []).find((x) => x.format === 'png');
      if (f?.src) { url = f.src; break; }
    }
    const c = (b.colors || []).find((x) => x.type === 'accent') || (b.colors || []).find((x) => x.type === 'brand') || (b.colors || [])[0];
    return url || c ? { url, color: c?.hex || null } : null;
  } catch { return null; }
}

/** What an agent called `name` should look like: { avatar, color, source } or null. Built-in first, then the
 *  room's repos, then Brandfetch. Files land in assets/. */
export async function lookupBrand(ctx, { name, id }, { fetchImpl, key = process.env.BRANDFETCH_API_KEY, web = true } = {}) {
  const b = builtinBrand(name, id);
  if (b) return { avatar: b.avatar, color: b.color, source: 'built-in' };
  const local = findLocalLogo(ctx.config?.search_roots, name || id);
  if (local) {
    const buf = fs.readFileSync(local);
    const ext = local.toLowerCase().endsWith('.svg') ? 'svg' : 'png';
    try {
      const avatar = await store(ctx, name || id, buf, ext);
      return { avatar, color: ext === 'svg' ? svgColor(buf.toString('utf8')) : null, source: `local: ${local}` };
    } catch { /* an unsafe or oversize file: try the web */ }
  }
  if (!web) return null;
  const bf = await brandfetch(name || id, key, fetchImpl);
  if (bf?.url) {
    try { return { avatar: await cacheImage(ctx, bf.url, name || id, fetchImpl), color: bf.color, source: 'brandfetch' }; } catch { /* the colour alone */ }
  }
  return bf?.color ? { avatar: null, color: bf.color, source: 'brandfetch' } : null;
}

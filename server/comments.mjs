// Highlights and comments on docs: artifacts/.comments/<name>.jsonl, one comment per line, rewritten whole inside
// store.serial (so every change is a transaction). Anchors are quotes from the rendered text; they re-locate after a
// rewrite by letters and digits only (markup, punctuation and whitespace ignored), prefix/suffix pick between repeats.
// On a page (.html, B99) a comment may sit on a whole part by name (a card, an image, a table row), or on words inside
// one; server/page-parts.mjs says where it is in each version: exact, close (reworded), part (the words went) or gone.
import { validName } from './artifacts.mjs';
import { isPage } from './pages.mjs';
import { findPart, partAround } from './page-parts.mjs';
import { err } from './store.mjs';

// the comparison key: letters and digits, lower case; link targets and tags dropped (rendered text has neither)
// (each bracket looks a bounded way ahead: a text full of "<" costs no more than its length)
export const keyOf = (s) => String(s ?? '').replace(/\]\([^)]{0,2000}\)/g, '').replace(/<[^<>]{0,2000}>/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// locate(text, anchor) -> the anchor's position in keyOf(text), or -1 (outdated)
export const locate = (text, anchor) => locateKey(keyOf(text), anchor);
/** the same, for a text whose key is already worked out (many comments on one page) */
export function locateKey(t, { quote, prefix = '', suffix = '' }) {
  const q = keyOf(quote); const p = keyOf(prefix); const s = keyOf(suffix);
  if (!q) return -1;
  let best = -1; let score = -1;
  for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + 1)) {
    let a = 0; while (a < p.length && t[i - 1 - a] === p[p.length - 1 - a]) a++;
    let b = 0; while (b < s.length && t[i + q.length + b] === s[b]) b++;
    if (a + b > score) { score = a + b; best = i; }
  }
  return best;
}

const STOP = new Set('the and for with that this was are but not from into about part bit line sentence paragraph where says said'.split(' '));
// nearest(text, about): the sentence a paraphrase ("the Q6 credit line") points at, by word overlap; null if none fits
export function nearest(text, about) {
  const words = (s) => [...new Set(String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])];
  const want = words(about).filter((w) => (w.length > 2 || /\d/.test(w)) && !STOP.has(w));
  if (!want.length) return null;
  const plain = String(text).replace(/```[\s\S]*?```/g, ' ').replace(/\]\([^)]*\)/g, ']').replace(/[#>*_`|[\]]/g, ' ');
  let best = null;
  for (const raw of plain.split(/(?<=[.!?])\s+|\n+/)) {
    const s = raw.replace(/\s+/g, ' ').replace(/^[-+\d.)\s]+(?=\S)/, '').trim();
    if (s.length < 4) continue;
    const have = new Set(words(s));
    const score = want.filter((w) => have.has(w)).length / want.length;
    if (score >= 0.5 && (!best || score > best.score || (score === best.score && s.length < best.s.length))) best = { s, score };
  }
  return best?.s || null;
}

export function createComments(ctx) {
  const file = (name) => `artifacts/.comments/${name}.jsonl`;
  async function load(name) {
    const out = [];
    for (const l of (await ctx.store.readText(file(name))).split('\n')) { if (!l.trim()) continue; try { const c = JSON.parse(l); if (c?.id) out.push(c); } catch { /* torn line */ } }
    return out;
  }
  // tx(name, fn(list) -> result): read, change in place, write back (only if something changed), in one transaction
  const tx = (name, fn) => ctx.store.serial(file(name), async () => {
    const list = await load(name); const before = JSON.stringify(list); const out = await fn(list);
    if (JSON.stringify(list) !== before) await ctx.store.write(file(name), list.map((c) => JSON.stringify(c)).join('\n') + '\n', { held: true });
    return out;
  });
  const docs = async () => (await ctx.store.list('artifacts/.comments')).map((f) => validName(f.replace(/\.jsonl$/, ''))).filter(Boolean);
  async function nameOf(id) {
    const hits = [];
    for (const name of await docs()) if ((await load(name)).some((c) => c.id === id)) hits.push(name);
    if (hits.length > 1) throw err(409, `${id} is on ${hits.join(' and ')}; pass name`);
    if (!hits.length) throw err(404, `no comment ${id}`);
    return hits[0];
  }
  // ids are unique across docs: the counter in state.json is saved on a debounce, so on start it is raised to the
  // highest id in any comment file (comments are written before the counter)
  const idNum = (c) => Number((String(c.id).match(/^cm(\d+)$/) || [])[1] || 0);
  let floor = null;
  const ready = () => (floor ||= (async () => {
    let n = 0;
    for (const name of await docs()) for (const c of await load(name)) n = Math.max(n, idNum(c));
    return n;
  })());
  const text = async (name) => (await ctx.store.readText(`artifacts/${name}`));

  // list(name, { all }) -> open comments (all: resolved too), each with outdated against the current text
  async function list(name, { all = false } = {}) {
    if (isPage(name)) { const p = await ctx.pages.at(name); return (await load(name)).filter((c) => all || c.status !== 'resolved').map((c) => { const spot = p.find(c.anchor); return { ...c, spot, outdated: spot.how === 'gone' }; }); }
    const t = await text(name);
    return (await load(name)).filter((c) => all || c.status !== 'resolved').map((c) => ({ ...c, outdated: locate(t, c.anchor) < 0 }));
  }
  // on a page: a part by name ("prices/pro", "the Option B card"), words, or both; words that are not there name a part,
  // else the nearest sentence
  async function anchorOn(name, a) {
    const { page } = await ctx.pages.at(name); const version = a.version ?? page.version;
    const on = (p) => ({ part: p.name, kind: p.kind, label: p.label, quote: '', prefix: '', suffix: '', version });
    const part = a.part ? findPart(page, a.part) : null;
    if (a.part && !part) throw err(404, `no part "${a.part}" in ${name}. Its parts: ${page.parts.filter((p) => !p.name.includes('/')).map((p) => p.name).slice(0, 40).join(', ')}`);
    const quote = a.quote?.trim();
    if (!quote) return on(part);
    const words = (q) => { const x = { quote: q, prefix: a.prefix || '', suffix: a.suffix || '' }; const p = part && locate(part.text, x) >= 0 ? part : partAround(page, x); return p || locate(page.text, x) >= 0 ? { ...(p ? { part: p.name, kind: p.kind, label: p.label } : {}), ...x, version } : null; };
    const named = !part && quote.length < 60 ? findPart(page, quote) : null;
    const s = words(quote) || (named && on(named)) || (nearest(part?.text || page.text, quote) ? words(nearest(part?.text || page.text, quote)) : null) || (part && on(part));
    if (!s) throw err(404, `"${quote.slice(0, 80)}" is not in ${name}; quote a phrase from it, or pass part`);
    return s;
  }
  // add(name, { quote, prefix, suffix, version, kind, text, to }, by): a quote that does not match exactly is anchored
  // to the nearest sentence (the voice paraphrases)
  async function add(name, a, by) {
    const paged = isPage(name); const t = paged ? '' : await text(name);
    let anchor = paged ? await anchorOn(name, a) : { quote: a.quote.trim(), prefix: a.prefix || '', suffix: a.suffix || '', version: a.version ?? ctx.artifacts.find(name)?.version ?? 0 };
    if (!paged && locate(t, anchor) < 0) {
      const s = nearest(t, a.quote);
      if (!s) throw err(404, `"${a.quote.slice(0, 80)}" is not in ${name}; quote a phrase from it`);
      anchor = { ...anchor, quote: s, prefix: '', suffix: '' };
    }
    const seen = await ready();
    return tx(name, (all) => {
      const n = Math.max(ctx.state.counters.comments || 0, seen, ...all.map(idNum)) + 1; // synchronous: no two adds share n
      ctx.state.counters.comments = n; ctx.saveState();
      const cur = ctx.artifacts.find(name)?.version ?? anchor.version;
      const c = { id: `cm${n}`, name, kind: a.kind || (a.text ? 'comment' : 'highlight'), anchor, by, text: a.text || '', ...(a.to ? { to: a.to } : {}),
        status: 'open', at: new Date(ctx.now()).toISOString(), replies: [], seen_in: cur, checked: cur };
      all.push(c);
      return c;
    });
  }
  async function change(id, nameArg, fn) {
    const name = nameArg || await nameOf(id);
    return tx(name, (all) => { const c = all.find((x) => x.id === id); if (!c) throw err(404, `no comment ${id} on ${name}`); fn(c); return c; });
  }
  // recheck(name, version) -> { reattached, outdated, changed }: after a new version of a doc (a write, a restore, a
  // direct edit), every open comment is looked for again in that version's text. seen_in = the last version its quote
  // was found in; outdated_since = the first one it was missing from (dropped when found again, back_in = that
  // version). Idempotent per version and order-safe: a comment already checked against a newer version is left alone.
  async function recheck(name, version) {
    if (!(await ctx.store.stat(file(name)))) return { reattached: [], outdated: [], changed: false };
    let found;
    try { if (isPage(name)) { const p = await ctx.pages.at(name, version); found = (x) => p.find(x).how !== 'gone'; } else { const t = (await ctx.artifacts.readVersion(name, version)).bytes.toString('utf8'); found = (x) => locate(t, x) >= 0; } } catch { return { reattached: [], outdated: [], changed: false }; }
    return tx(name, (all) => {
      let changed = false;
      for (const c of all) {
        if (c.status === 'resolved' || (c.checked ?? 0) >= version) continue;
        c.checked = version;
        if (found(c.anchor)) {
          if (c.outdated_since !== undefined) { delete c.outdated_since; c.back_in = version; changed = true; }
          c.seen_in = Math.max(c.seen_in ?? 0, version);
        } else if (c.outdated_since === undefined) { c.outdated_since = version; delete c.back_in; changed = true; }
      }
      const open = all.filter((c) => c.status !== 'resolved');
      return { reattached: open.filter((c) => c.back_in === version).map((c) => c.id), outdated: open.filter((c) => c.outdated_since !== undefined).map((c) => c.id), changed };
    });
  }
  // every new version of a doc that has comments is rechecked; the app refetches when one changed state
  ctx.bus.tap((type, p) => {
    const a = p?.artifact;
    if (type !== 'artifact' || !a || a.kind === 'board' || a.kind === 'image' || a.writing) return;
    recheck(a.id, a.version).then((r) => r.changed && ctx.bus.push('comments', { name: a.id })).catch(() => {});
  });

  const reply = (id, name, body, by) => change(id, name, (c) => c.replies.push({ by, text: body, at: new Date(ctx.now()).toISOString() }));
  const resolve = (id, name, status, by) => change(id, name, (c) => { c.status = status; c.resolved_by = status === 'resolved' ? by : undefined; });
  return { list, add, reply, resolve, recheck };
}

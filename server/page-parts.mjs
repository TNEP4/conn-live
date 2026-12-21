// The parts of a page (B99): what an HTML artifact is made of, by name, so a human or
// an agent can point at a section, a card, an image, a row or a sentence and comment on it. Pure functions, no I/O.
//
// The file stays exactly as the agent wrote it. Names are worked out here and kept beside it (server/pages.mjs):
//   parse(html)            a tolerant element tree with source offsets (never used for safety: the frame's CSP is)
//   readPage(html, memory) { parts, text, memory }: every part with a short stable name; `memory` is what the last version
//                          knew, so a part keeps its name when its words, its order or its markup change
//   annotate(html, parts)  the same HTML with data-part="<name>" on each part
//   resolveAnchor(page, anchor)  where a comment sits now: exact, close (reworded), part (the sentence went, its part is
//                          still there) or gone
//   findPart(page, ref)    "option b", "prices/pro", "setup/3-7", "the costs section" -> the part
//   outline(page)          what an agent reads before it points: the parts and the controls, by name
//   checkValue, calc, stateOf   the controls a page declares, and the figures it works out from them
import { keyOf, locateKey } from './comments.mjs';

const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const SHAPE = /^(path|circle|rect|line|polyline|polygon|ellipse|use|stop|g|text|image)$/; // <path/> closes itself inside a drawing
const NAME = /[a-zA-Z][^\s/><]*/y;
const RAW = new Set(['script', 'style', 'textarea', 'title']);
// a start tag that closes an open one the author left open: <li> closes <li>, up to its list
const CLOSES = { li: ['li', 'ul ol menu'], tr: ['tr td th', 'table'], td: ['td th', 'tr table'], th: ['td th', 'tr table'], dt: ['dt dd', 'dl div'], dd: ['dt dd', 'dl div'],
  tbody: ['thead tbody tr td th', 'table'], tfoot: ['tbody tr td th', 'table'], option: ['option', 'select'] };
const BLOCK = new Set('address article aside blockquote details div dl fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table ul'.split(' '));
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', times: 'x', middot: '·', euro: '€', pound: '£', rarr: '→', larr: '←', check: '✓', copy: '©', deg: '°' };
export const decode = (s) => String(s).replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (m, d, x, n) => {
  if (n) return ENT[n] ?? ENT[n.toLowerCase()] ?? m;
  const c = d ? Number(d) : parseInt(x, 16);
  return c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : '';
});

function attrsOf(s) {
  const out = {};
  for (const m of s.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) { const k = m[1].toLowerCase(); if (!(k in out)) out[k] = decode(m[2] ?? m[3] ?? m[4] ?? ''); }
  return out;
}

/** where the tag that starts at `lt` ends (the index of its ">"), quotes respected, or -1: one pass, whatever the length
 *  of an attribute (a picture inside the page is megabytes of it) */
function tagEnd(src, lt) {
  for (let i = lt + 1; i < src.length; i++) {
    const c = src[i];
    if (c === '>') return i;
    if (c === '<') return -1;
    if (c === '"' || c === "'") { const q = src.indexOf(c, i + 1); if (q < 0) return -1; i = q; }
  }
  return -1;
}
const DEEP = 200; // elements nested deeper than this keep their words, not their structure

/** html -> the root { children }; an element is { tag, attrs, start, open, close, end, children, parent }, a text node { text } */
export function parse(html) {
  const src = String(html ?? '');
  const root = { tag: '#root', attrs: {}, start: 0, open: 0, close: src.length, end: src.length, children: [], parent: null };
  let at = root; let i = 0; let depth = 0; let deep = 0;
  const text = (from, to) => { if (to > from) at.children.push({ text: src.slice(from, to), start: from, end: to, parent: at }); };
  const shut = (node, close, end) => { while (at !== node.parent) { at.close = close; at.end = at === node ? end : close; at = at.parent; depth -= 1; } };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { text(i, src.length); break; }
    if (src.startsWith('<!--', lt)) { text(i, lt); const e = src.indexOf('-->', lt + 4); i = e < 0 ? src.length : e + 3; continue; }
    if (src[lt + 1] === '!' || src[lt + 1] === '?') { text(i, lt); const e = src.indexOf('>', lt); i = e < 0 ? src.length : e + 1; continue; }
    const closing = src[lt + 1] === '/'; NAME.lastIndex = lt + (closing ? 2 : 1); const called = NAME.exec(src);
    const gt = called ? tagEnd(src, lt) : -1;
    if (gt < 0) { text(i, lt + 1); i = lt + 1; continue; }
    text(i, lt);
    const tag = called[0].toLowerCase(); const end = gt + 1; const rest = src.slice(NAME.lastIndex, gt); i = end;
    if (closing && deep) { deep -= 1; continue; }
    if (closing) { // an end tag closes the nearest open element of that name (and whatever was left open inside it)
      let n = at; while (n && n.tag !== tag) n = n.parent;
      if (n && n !== root) shut(n, lt, end);
      continue;
    }
    const c = CLOSES[tag];
    if (c) {
      const [same, stop] = c.map((x) => x.split(' ')); let top = null;
      for (let n = at; n && n !== root && !stop.includes(n.tag); n = n.parent) if (same.includes(n.tag)) top = n;
      if (top) shut(top, lt, lt);
    } else if (BLOCK.has(tag) && at.tag === 'p') shut(at, lt, lt);
    const empty = VOID.has(tag) || (/\/\s*$/.test(rest) && SHAPE.test(tag));
    if (depth >= DEEP && !empty && !RAW.has(tag)) { deep += 1; continue; }
    const node = { tag, attrs: attrsOf(rest), start: lt, open: end, close: end, end, children: [], parent: at };
    at.children.push(node);
    if (empty) continue;
    if (RAW.has(tag)) {
      const e = src.slice(end).search(new RegExp(`</${tag}[\\s>]`, 'i'));
      const close = e < 0 ? src.length : end + e; const last = src.indexOf('>', close);
      node.close = close; node.end = e < 0 || last < 0 ? src.length : last + 1; i = node.end;
      continue;
    }
    at = node; depth += 1;
  }
  while (at !== root) { at.close = src.length; at.end = src.length; at = at.parent; }
  return root;
}

const SILENT = new Set(['script', 'style', 'head', 'template', 'noscript']);
/** the words a reader sees, blocks separated by a newline */
export function textOf(node) {
  if (node.text !== undefined) return decode(node.text);
  if (SILENT.has(node.tag)) return '';
  if (node.tag === 'br') return '\n';
  const inner = node.children.map(textOf).join('');
  return BLOCK.has(node.tag) || /^(li|tr|td|th|dt|dd|figcaption|caption|summary|main)$/.test(node.tag) ? `\n${inner}\n` : inner;
}
const tidy = (s) => s.replace(/[ \t\r\f]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();
const line = (s, n = 80) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3).trimEnd()}...` : t; };

const has = (n, c) => (n.attrs.class || '').split(/\s+/).includes(c);
function* walk(n) { for (const c of n.children || []) if (c.tag) { yield c; yield* walk(c); } }
const first = (n, test) => { for (const c of walk(n)) if (test(c)) return c; return null; };
function up(n, test) { for (let p = n.parent; p; p = p.parent) if (test(p)) return p; return null; }
const inside = (n, ...tags) => up(n, (x) => tags.includes(x.tag));

// The vocabulary. A block has a short name of its own ("costs", "option-b"); a piece is named inside its block
// ("prices/pro", "prices/pro/cost", "costs/p2"), so nothing needs an id from the author.
const PIECES = new Set(['row', 'cell', 'number', 'bar', 'text', 'item', 'heading']);
/** what kind of part an element is, in the words the UI uses, or null */
function kindOf(n) {
  const p = n.parent; const t = n.tag;
  if (t === 'section') return 'section';
  if (t === 'header' && !inside(n, 'section', 'article')) return 'title';
  if (t === 'article' || has(n, 'card')) return 'card';
  if (has(n, 'bars')) return inside(n, 'figure') ? null : 'chart';
  if (t === 'figure') return has(n, 'chart') || first(n, (x) => has(x, 'bars')) ? 'chart' : first(n, (x) => x.tag === 'video') ? 'video' : first(n, (x) => x.tag === 'pre') ? 'code' : 'image';
  if (t === 'video') return inside(n, 'figure') ? null : 'video';
  if (t === 'img' || (t === 'svg' && (n.attrs['aria-label'] || first(n, (x) => x.tag === 'title')))) return inside(n, 'figure', 'svg', 'button', 'a') ? null : 'image';
  if (t === 'table') return 'table';
  if (t === 'pre') return inside(n, 'figure') ? null : 'code';
  if (t === 'aside' || t === 'blockquote') return 'note';
  if (t === 'details') return 'fold';
  if (has(n, 'facts')) return 'numbers';
  if (t === 'li' && has(p, 'steps')) return 'step';
  if (t === 'form' || t === 'fieldset' || has(n, 'controls')) return inside(n, 'form', 'fieldset') || up(n, (x) => has(x, 'controls')) ? null : 'controls';
  if (t === 'tr') return n.children.some((c) => c.tag === 'td') ? 'row' : null;
  if (t === 'td') return 'cell';
  if (t === 'th') return n.parent.children.some((c) => c.tag === 'td') ? 'cell' : null;
  if (t === 'div' && has(p, 'facts')) return 'number';
  if (t === 'div' && has(p, 'bars')) return 'bar';
  if (/^h[1-6]$/.test(t)) return inside(n, 'header') ? null : 'heading';
  if (t === 'li') return up(n, (x) => x.tag === 'li' || has(x, 'steps')) ? null : 'item';
  if (t === 'p') return inside(n, 'li', 'td', 'th', 'aside', 'blockquote', 'figure', 'fieldset') ? null : 'text';
  if (n.attrs.id && !/^(main|body|html|label|input|button|select|output|textarea)$/.test(t) && !inside(n, 'svg')) return 'part';
  return null;
}

// a label is the words of it, without the tag beside them ("Team", not "Team Our pick")
const untagged = (n) => (n.children ? { ...n, children: n.children.filter((c) => !(c.tag === 'mark' || (c.tag && has(c, 'tag')))).map(untagged) } : n);
const says = (x, n) => (x ? line(tidy(textOf(untagged(x))) || tidy(textOf(x)), n) : '');
function labelOf(n, kind) {
  if (kind === 'row') return says(n.children.find((c) => c.tag === 'th' || c.tag === 'td'));
  if (kind === 'number' || kind === 'bar') return says(first(n, (x) => /^(dt|span)$/.test(x.tag))) || says(n);
  if (PIECES.has(kind)) return says(n, 60);
  if (kind === 'numbers') return 'Key numbers';
  if (kind === 'controls') return says(first(n, (x) => x.tag === 'legend')) || 'Controls';
  const caption = ['table', 'image', 'video', 'chart', 'code'].includes(kind) && first(n, (x) => x.tag === 'caption' || x.tag === 'figcaption');
  if (caption) return says(caption);
  if (kind === 'table') return line([...walk(n)].filter((x) => x.tag === 'th').slice(0, 4).map((x) => says(x)).filter(Boolean).join(', '));
  if (kind === 'code') return 'Code';
  if (['image', 'video', 'chart'].includes(kind)) {
    const m = [n, ...walk(n)].find((x) => x.attrs.alt || x.attrs['aria-label'] || x.attrs.title);
    const file = [n, ...walk(n)].find((x) => x.attrs.src && !x.attrs.src.startsWith('data:'))?.attrs.src;
    return line(m ? m.attrs.alt || m.attrs['aria-label'] || m.attrs.title : file ? file.replace(/^.*\//, '').replace(/\.\w+$/, '').replace(/[-_]+/g, ' ') : says(first(n, (x) => x.tag === 'title')));
  }
  return says(first(n, (x) => /^(h[1-6]|summary)$/.test(x.tag))) || says(first(n, (x) => /^(b|strong|dt)$/.test(x.tag))) || says(n, 60);
}

const STOP = new Set('a an and are at by for from in is it of on or our that the this to we what which with you your'.split(' '));
/** "What it costs us each month" -> costs-us-each: at most three words that carry the meaning */
export function partName(label) {
  const words = String(label || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) || [];
  const keep = words.filter((w) => !STOP.has(w));
  return (/^(option|plan|phase|step|week|day|part|case|tier|version|variant|idea)$/.test(words[0]) && words[1] ? words.slice(0, 2) : (keep.length ? keep : words).slice(0, 3)).join('-').slice(0, 32).replace(/-+$/, '');
}
const ID = /^[a-z][\w-]{0,40}$/i;

const bag = (s) => { const m = new Map(); for (const w of String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []) m.set(w, (m.get(w) || 0) + 1); return m; };
const size = (m) => { let n = 0; for (const v of m.values()) n += v; return n; };
/** how alike two pieces of text are, 0 to 1 (shared words, Dice) */
export const alike = (a, b) => same(words(a), words(b));
const words = (t) => { const m = bag(t); return { m, n: size(m) }; };
function same(x, y) { let n = 0; for (const [w, k] of x.m) n += Math.min(k, y.m.get(w) || 0); return x.n + y.n ? (2 * n) / (x.n + y.n) : 0; }

const KEEP_GONE = 300; const SNIP = 600;
const COMPARED = 24_000; // how many times a revision compares the words of two parts, at most (about)
export const MOST_PARTS = 5000; // a page with more than this has its first ones named
/**
 * readPage(html, memory) -> { parts: [{ name, kind, label, text, in?, start, open, close, end }], text, alias, controls, outputs, memory }.
 * memory (from the version before): { parts: [{ name, kind, label, text, in }], gone: [...], alias: { old: new } }.
 * A part the author named (id="costs") has that name. Any other keeps the name of the part it was: same kind, same
 * place and label, else the most alike text of that kind; a new one is named from its label. A part that goes is
 * remembered, so a restore gives it its name back and nobody else takes it meanwhile.
 */
export function readPage(html, memory = null) {
  const root = parse(html);
  const found = []; const byNode = new Map();
  for (const n of walk(root)) {
    const kind = kindOf(n); if (!kind) continue;
    if (found.length >= MOST_PARTS) break;
    const f = { node: n, kind, label: labelOf(n, kind), text: tidy(textOf(n)), piece: PIECES.has(kind) };
    found.push(f); byNode.set(n, f);
  }
  for (const f of found) f.up = byNode.get(up(f.node, (x) => byNode.has(x))) || null;
  // What the last version knew, looked up and never searched: a revision of a page of any size costs about the same per
  // part (Codex review, 18: a thousand reworded blocks compared each with each held the whole room still).
  const alias = { ...(memory?.alias || {}) };
  const nameFor = (b) => { let n = b; for (let i = 0; i < 10 && alias[n]; i++) n = alias[n]; return n; };
  const before = [...(memory?.parts || []), ...(memory?.gone || [])].map((b) => ({ ...b, key: keyOf(b.label) }));
  const current = before.slice(0, memory?.parts?.length || 0);
  const group = (list, by) => { const m = new Map(); for (const x of list) { const k = by(x); const l = m.get(k); if (l) l.push(x); else m.set(k, [x]); } return m; };
  const oldNamed = new Map(); for (const b of before) if (!oldNamed.has(b.name)) oldNamed.set(b.name, b);
  const wordsOf = (x) => (x.words ||= words(x.text.slice(0, SNIP)));
  for (const f of found) f.key = keyOf(f.label);

  const taken = new Set(); const claimed = new Set(); const reserved = new Set(before.map((b) => b.name));
  const claim = (f, name, old) => { f.name = name; taken.add(name); if (old) claimed.add(old); };
  const free = (b) => !claimed.has(b) && !taken.has(b.name);
  const tried = new Map(); // "card" -> the last number given, so a thousand parts of one name are not counted from 2 each time
  const fresh = (f, base) => { let name = base; let i = tried.get(base) || 1; while (taken.has(name) || reserved.has(name)) name = `${base}-${i += 1}`; tried.set(base, i); claim(f, name); };
  /** the old parts worth comparing with the k-th of n new ones: all of a short list, those around the same place of a long one */
  const near = (list, k, n, most) => { if (!list) return []; if (list.length <= most) return list; const at = Math.round((k / Math.max(1, n)) * list.length); const from = Math.max(0, Math.min(list.length - most, at - (most >> 1))); return list.slice(from, from + most); };
  const most = (n) => Math.max(12, Math.floor(COMPARED / Math.max(1, n)));

  for (const f of found) { const id = f.node.attrs.id; if (id && ID.test(id) && !taken.has(id)) claim(f, id, oldNamed.get(id)); }
  // ----- blocks: label, then words, then "one went, one came in the same place" -----
  const blocks = found.filter((f) => !f.piece);
  // the author renamed a part (a new id on the same content): the old name still leads to it
  const renamed = group(blocks.filter((f) => f.name && !reserved.has(f.name)), (f) => f.kind);
  const lost = current.filter((b) => free(b) && !PIECES.has(b.kind) && renamed.has(b.kind));
  lost.forEach((b, k) => {
    let best = null; const list = renamed.get(b.kind);
    const said = b.key && list.find((f) => f.key === b.key); if (said) best = { f: said };
    else for (const f of near(list, k, lost.length, most(lost.length))) { const s = same(wordsOf(f), wordsOf(b)); if (s >= 0.6 && s > (best?.s || 0)) best = { f, s }; }
    if (best) { alias[b.name] = best.f.name; claimed.add(b); }
  });
  const take = (map, key) => { const l = map.get(key); while (l?.length) { const b = l.shift(); if (free(b)) return b; } return null; };
  const labelled = group(before.filter((b) => b.key && !PIECES.has(b.kind)), (b) => `${b.kind} ${b.key}`);
  for (const f of blocks) if (!f.name && f.key) { const b = take(labelled, `${f.kind} ${f.key}`); if (b) claim(f, b.name, b); }
  const open = group(blocks.filter((f) => !f.name), (f) => f.kind); const pairs = [];
  for (const [kind, list] of open) {
    const left = before.filter((b) => b.kind === kind && free(b)); const n = most(list.length);
    list.forEach((f, k) => {
      const good = [];
      for (const b of near(left, k, list.length, n)) { const s = same(wordsOf(f), wordsOf(b)); if (s >= (nameFor(b.in || '') === (f.up?.name || '') ? 0.33 : 0.4)) good.push({ f, b, s }); }
      pairs.push(...good.sort((x, y) => y.s - x.s).slice(0, 5));
    });
  }
  for (const { f, b } of pairs.sort((x, y) => y.s - x.s)) if (!f.name && free(b)) claim(f, b.name, b);
  const came = group(blocks.filter((f) => !f.name), (f) => `${f.kind} ${f.up?.name || ''}`); const went = group(current.filter((b) => free(b) && !PIECES.has(b.kind)), (b) => `${b.kind} ${nameFor(b.in || '')}`);
  for (const [k, l] of came) { const w = went.get(k); if (l.length === 1 && w?.length === 1 && same(wordsOf(l[0]), wordsOf(w[0])) >= 0.2) claim(l[0], w[0].name, w[0]); }
  for (const f of blocks) {
    if (f.name) continue;
    // a picture is called what its file is called; a table by its caption when that is a name, not a sentence
    const file = ['image', 'video'].includes(f.kind) && [f.node, ...walk(f.node)].find((x) => x.attrs.src && !/^(data|blob|https?):/.test(x.attrs.src))?.attrs.src;
    const slug = partName(file ? file.replace(/^.*\//, '').replace(/\.\w+$/, '') : f.label); const caption = f.kind === 'table' && first(f.node, (x) => x.tag === 'caption');
    fresh(f, ['title', 'numbers', 'code'].includes(f.kind) || (f.kind === 'table' && (!caption || says(caption).split(' ').length > 4)) ? f.kind : ID.test(slug) ? slug : slug ? `${f.kind}-${slug}` : f.kind);
  }
  // ----- pieces, inside their block (document order: a row is named before its cells) -----
  const columns = new Map(); // a table's column names, from its heading row
  const columnsOf = (table) => {
    if (!columns.has(table)) { const head = first(table, (x) => x.tag === 'tr' && !x.children.some((c) => c.tag === 'td')); columns.set(table, (head?.children || []).filter((c) => c.tag).map((c) => partName(says(c)))); }
    return columns.get(table);
  };
  const places = new Map(); const placeIn = (cell) => { const row = cell.parent; if (!places.has(row)) places.set(row, new Map(row.children.filter((c) => c.tag).map((c, i) => [c, i]))); return places.get(row).get(cell); };
  const oldPieces = before.filter((b) => PIECES.has(b.kind)).map((b) => Object.assign(b, { at: nameFor(b.in || '') }));
  const inPlace = group(oldPieces, (b) => `${b.kind} ${b.at}`); const saidThere = group(oldPieces.filter((b) => b.key), (b) => `${b.kind} ${b.at} ${b.key}`);
  const waiting = found.filter((f) => !f.name && f.kind !== 'cell').length; const order = new Map(); const many = new Map();
  for (const f of found) if (f.piece && f.kind !== 'cell') many.set(f.up, (many.get(f.up) || 0) + 1);
  for (const f of found) {
    if (f.name) continue;
    const at = f.up?.name || ''; const pre = at ? `${at}/` : '';
    if (f.kind === 'cell') {
      const i = placeIn(f.node); const base = `${pre}${columnsOf(up(f.node, (x) => x.tag === 'table'))[i] || `c${i + 1}`}`;
      claim(f, taken.has(base) ? `${base}-${i + 1}` : base); continue; // named by its row and its column, nothing to remember
    }
    const k = `${f.kind} ${at}`; order.set(k, (order.get(k) || 0) + 1); const i = order.get(k);
    let was = f.key ? take(saidThere, `${k} ${f.key}`) : null;
    if (!was) { let top = 0; for (const x of near(inPlace.get(k), i - 1, many.get(f.up), most(waiting))) if (free(x)) { const s = same(wordsOf(f), wordsOf(x)); if (s >= 0.5 && s > top) { top = s; was = x; } } }
    if (was) { const name = was.in && was.in !== at && was.name.startsWith(`${was.in}/`) ? pre + was.name.slice(was.in.length + 1) : was.name; if (!taken.has(name)) { if (name !== was.name) alias[was.name] = name; claim(f, name, was); continue; } }
    if (f.kind === 'text' || f.kind === 'item') { const w = `${pre}${f.kind === 'text' ? 'p' : 'item'}`; let j = Math.max(i, (tried.get(w) || 0) + (taken.has(`${w}${i}`) || reserved.has(`${w}${i}`) ? 1 : 0)); while (taken.has(`${w}${j}`) || reserved.has(`${w}${j}`)) j += 1; tried.set(w, j); claim(f, `${w}${j}`); }
    else fresh(f, pre + (f.kind === 'heading' && at && i === 1 ? 'heading' : partName(f.label) || `${f.kind}${i}`));
  }
  for (const k of Object.keys(alias)) if (taken.has(k)) delete alias[k];
  const parts = found.map((f) => ({ name: f.name, kind: f.kind, label: f.label || f.kind, text: f.text, ...(f.up ? { in: f.up.name } : {}), start: f.node.start, open: f.node.open, close: f.node.close, end: f.node.end,
    ...(f.kind === 'code' ? { code: codeOf(f.node) } : {}), ...(f.kind === 'table' ? { columns: columnsOf(f.node).filter(Boolean) } : {}) }));
  const keep = ({ name, kind, label, text, in: place }) => ({ name, kind, label, text: text.slice(0, SNIP), ...(place ? { in: place } : {}) });
  const gone = [...oldNamed.values()].filter((b) => !taken.has(b.name)).slice(0, KEEP_GONE).map(keep);
  return { parts, text: tidy(textOf(root)), alias, media: mediaOf(root), ...controlsOf(root, byNode), memory: { parts: parts.filter((p) => p.kind !== 'cell').map(keep), gone, alias } };
}
/** the room's pictures and clips a page declares in its markup: [{ name, src, start, open }]. Only these are ever handed to it. */
export const roomFile = (src) => { const n = String(src || '').replace(/^(\.\/|\/?artifacts\/)/, ''); return n && !/^[a-z][\w+.-]*:|[\\/?#\0-\x1f]/i.test(n) ? n : null; };
function mediaOf(root) {
  const out = [];
  for (const n of walk(root)) if (['img', 'video', 'source'].includes(n.tag) && !inside(n, 'template', 'noscript')) for (const src of [n.attrs.src, n.attrs.poster]) { const name = roomFile(src); if (name && /\.(png|jpe?g|gif|webp|avif|svg|mp4|webm|mov)$/i.test(name)) out.push({ name, src, start: n.start, open: n.open }); }
  return out.slice(0, 200);
}
const codeOf = (n) => { const raw = (x) => (x.text !== undefined ? decode(x.text) : (x.children || []).map(raw).join('')); const pre = n.tag === 'pre' ? n : first(n, (x) => x.tag === 'pre'); return raw(pre).replace(/^\n/, '').replace(/\s+$/, ''); };

// ---------- the controls a page declares ----------
// Nothing is clicked blind: a control is a native element with a name, so its kind, its choices and its limits are in
// the HTML, and the room can check a value before it touches the page.
//   choice  <input type=radio name=plan value=29> (several), <select name>     on/off  <input type=checkbox name>
//   number  <input type=range|number name min max step>                        text    <input name>, <textarea name>
//   fold    <details> (its part name)                                          button  <button name data-set="plan=29; seats=50">
// and what a page works out: <output name=total data-calc="seats * plan * 12" data-unit="$">
function controlsOf(root, byNode) {
  const controls = []; const outputs = []; const by = new Map();
  const labels = new Map(); for (const n of walk(root)) if (n.tag === 'label' && n.attrs.for) labels.set(n.attrs.for, says(n, 60));
  const labelFor = (n) => { const l = inside(n, 'label') ? up(n, (x) => x.tag === 'label') : null; return (l && says({ tag: 'span', children: l.children.filter((c) => c !== n && c.tag !== 'output' && c.tag !== 'input') }, 60)) || labels.get(n.attrs.id) || n.attrs['aria-label'] || ''; };
  const add = (c) => { if (!by.has(c.name)) { by.set(c.name, c); controls.push(c); } return by.get(c.name); };
  const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
  for (const n of walk(root)) {
    const t = n.tag; const a = n.attrs; const name = a.name || a.id;
    if (t === 'details') { const p = byNode.get(n); if (p) add({ name: p.name, kind: 'fold', label: p.label, options: ['open', 'closed'], value: 'open' in a ? 'open' : 'closed' }); continue; }
    if (t === 'output' && name) { outputs.push({ name, label: labelFor(n) || name, ...(a['data-calc'] ? { calc: a['data-calc'], unit: a['data-unit'] || '' } : {}), text: says(n) }); continue; }
    if (!name || 'disabled' in a) continue;
    if (t === 'button') add({ name, kind: 'button', label: says(n) || name, ...(a['data-set'] ? { set: settings(a['data-set']) } : {}) });
    else if (t === 'select') { const opts = [...walk(n)].filter((x) => x.tag === 'option'); const at = opts.find((x) => 'selected' in x.attrs) || opts[0]; const val = (o) => o.attrs.value ?? says(o); add({ name, kind: 'choice', label: labelFor(n) || name, options: opts.map(val), names: opts.map((o) => says(o)), value: at ? val(at) : '' }); }
    else if (t === 'textarea') add({ name, kind: 'text', label: labelFor(n) || name, value: says(n, 500) });
    else if (t === 'input') {
      const type = (a.type || 'text').toLowerCase();
      if (type === 'radio') { const g = up(n, (x) => x.tag === 'fieldset'); const c = add({ name, kind: 'choice', label: (g && says(first(g, (x) => x.tag === 'legend'))) || name, options: [], names: [], value: '' }); c.options.push(a.value ?? 'on'); c.names.push(labelFor(n) || a.value || ''); if ('checked' in a) c.value = a.value ?? 'on'; }
      else if (type === 'checkbox') add({ name, kind: 'on/off', label: labelFor(n) || name, options: ['on', 'off'], value: 'checked' in a ? 'on' : 'off' });
      else if (type === 'range' || type === 'number') { const min = num(a.min, type === 'range' ? 0 : undefined); const max = num(a.max, type === 'range' ? 100 : undefined); add({ name, kind: 'number', label: labelFor(n) || name, ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), step: num(a.step, 1), value: num(a.value, min !== undefined && max !== undefined ? (min + max) / 2 : 0) }); }
      else if (/^(text|search|email|url|tel|date|time)$/.test(type)) add({ name, kind: 'text', label: labelFor(n) || name, value: a.value || '' });
    }
  }
  return { controls, outputs };
}
/** "plan=29; seats=50" -> { plan: "29", seats: "50" } */
export const settings = (s) => Object.fromEntries(String(s || '').split(/[;,]/).map((x) => x.split('=').map((y) => y.trim())).filter((x) => x.length === 2 && x[0]));

/** A value an agent or a human sends, checked against what the control declares -> the value to set; throws in plain words. */
export function checkValue(c, value) {
  const v = value === undefined || value === null ? '' : String(value).trim(); const low = v.toLowerCase();
  const fail = (m) => { throw Object.assign(new Error(`${c.name}: ${m}`), { status: 400 }); };
  if (c.kind === 'button') return 'pressed';
  if (c.kind === 'fold' || c.kind === 'on/off') {
    const yes = /^(open|on|true|yes|1|show|checked)$/; const no = /^(closed?|off|false|no|0|hide|unchecked)$/; const [on, off] = c.options;
    return !v || low === 'toggle' ? (c.value === on ? off : on) : yes.test(low) ? on : no.test(low) ? off : fail(`${on} or ${off}`);
  }
  if (c.kind === 'choice') {
    let i = c.options.findIndex((o) => o.toLowerCase() === low); if (i < 0) i = c.names.findIndex((o) => keyOf(o) === keyOf(v));
    if (i < 0 && keyOf(v)) { const near = c.names.map((o, k) => [o, k]).filter(([o]) => keyOf(o).includes(keyOf(v))); if (near.length === 1) i = near[0][1]; }
    return i >= 0 ? c.options[i] : fail(`one of ${c.options.map((o, k) => (c.names[k] && c.names[k] !== o ? `${o} (${c.names[k]})` : o)).join(', ')}`);
  }
  if (c.kind === 'number') { const n = Number(v.replace(/[,$€£%\s]/g, '')); return !v || !Number.isFinite(n) ? fail('a number') : n < (c.min ?? -Infinity) || n > (c.max ?? Infinity) ? fail(`between ${c.min} and ${c.max}`) : n; }
  return v.length > 500 ? fail('at most 500 characters') : v;
}

/**
 * calc("seats * plan * 12", { seats: 25, plan: 29 }) -> 8700, or null. Numbers, names, + - * / ( ), comparisons (1 or 0)
 * and min max round floor ceil: read by hand, never eval. Its source also runs inside the page's frame, so it must not
 * use anything outside itself.
 */
export function calc(expr, vars) {
  const t = String(expr).match(/\d+(?:\.\d+)?|[a-zA-Z_][\w-]*(?=\s*\()|[a-zA-Z_]\w*|<=|>=|[-+*/(),<>]/g) || []; let i = 0;
  const fns = { min: Math.min, max: Math.max, round: Math.round, floor: Math.floor, ceil: Math.ceil };
  const list = () => { const out = [cmp()]; while (t[i] === ',') { i += 1; out.push(cmp()); } return out; };
  const atom = () => {
    const x = t[i++];
    if (x === undefined) throw new Error('incomplete');
    if (x === '(') { const v = cmp(); if (t[i++] !== ')') throw new Error('expected )'); return v; }
    if (x === '-') return -atom();
    if (/^\d/.test(x)) return Number(x);
    if (t[i] === '(' && Object.prototype.hasOwnProperty.call(fns, x)) { i += 1; const a = list(); if (t[i++] !== ')') throw new Error('expected )'); return fns[x](...a); }
    const v = Object.prototype.hasOwnProperty.call(vars, x) ? vars[x] : undefined;
    const n = v === 'on' ? 1 : v === 'off' ? 0 : Number(v);
    if (v === undefined || !Number.isFinite(n)) throw new Error(`unknown ${x}`);
    return n;
  };
  const mul = () => { let v = atom(); while (t[i] === '*' || t[i] === '/') { const o = t[i++]; const w = atom(); v = o === '*' ? v * w : v / w; } return v; };
  const sum = () => { let v = mul(); while (t[i] === '+' || t[i] === '-') { const o = t[i++]; const w = mul(); v = o === '+' ? v + w : v - w; } return v; };
  const cmp = () => { let v = sum(); while (/^[<>]=?$/.test(t[i] || '')) { const o = t[i++]; const w = sum(); v = Number(o === '<' ? v < w : o === '>' ? v > w : o === '<=' ? v <= w : v >= w); } return v; };
  try { const v = cmp(); return i === t.length && Number.isFinite(v) ? v : null; } catch { return null; }
}
/** 8700, "$" -> "$8,700"; 12.5, "%" -> "12.5%" (also runs in the frame) */
export function shown(n, unit) {
  if (n === null) return '';
  const u = unit || ''; const abs = Math.abs(n); const s = abs.toLocaleString('en-US', { maximumFractionDigits: abs >= 100 ? 0 : 2, minimumFractionDigits: /^[$€£]/.test(u) && abs < 100 && abs % 1 ? 2 : 0 });
  return `${n < 0 ? '-' : ''}${/^[$€£]/.test(u) ? `${u[0]}${s}${u.slice(1)}` : s + (u && u !== '%' ? ` ${u}` : u)}`;
}
/** every control's value now, and every figure the page works out from them */
export function stateOf(page, saved = {}) {
  const state = {};
  for (const c of page.controls) if (c.kind !== 'button') state[c.name] = saved[c.name] ?? c.value;
  const vars = { ...state };
  for (const o of page.outputs) if (o.calc) { const n = calc(o.calc, vars); if (n !== null) vars[o.name] = n; state[o.name] = shown(n, o.unit); } else state[o.name] = saved[o.name] ?? o.text;
  return state;
}

/** the same HTML, each part's start tag carrying data-part (right after the tag name, nothing else changes); `swap` puts
 *  other text in place of a piece of it: [{ start, end, text }] */
export function annotate(html, parts, swap = []) {
  const src = String(html); const edits = swap.map((x) => ({ ...x }));
  for (const p of parts) { NAME.lastIndex = p.start + 1; NAME.exec(src); const at = NAME.lastIndex || p.start + 1; edits.push({ start: at, end: at, text: ` data-part="${p.name}" data-kind="${p.kind}"` }); }
  const out = []; let i = 0;
  for (const e of edits.sort((x, y) => x.start - y.start || x.end - y.end)) { if (e.start < i) continue; out.push(src.slice(i, e.start), e.text); i = e.end; }
  return out.join('') + src.slice(i);
}

const named = new WeakMap(); // a page's parts -> by name
/** the part called `name` now (an old name follows its alias, and so does what is inside it) */
export function partOf(page, name) {
  let byName = named.get(page.parts); if (!byName) { byName = new Map(page.parts.map((p) => [p.name, p])); named.set(page.parts, byName); }
  const get = (n) => byName.get(n) || null;
  let n = String(name || '');
  for (let i = 0; i < 10; i++) {
    const hit = get(n); if (hit) return hit;
    if (page.alias?.[n]) { n = page.alias[n]; continue; }
    const cut = n.split('/'); let moved = false;
    for (let k = cut.length - 1; k > 0 && !moved; k--) { const head = cut.slice(0, k).join('/'); if (page.alias?.[head]) { n = `${page.alias[head]}/${cut.slice(k).join('/')}`; moved = true; } }
    if (!moved) return null;
  }
  return null;
}
/** lines of a code block: "setup/3-7" or "setup/3" -> { part, from, to, text } */
export function linesOf(page, name) {
  const m = /^(.+)\/(?:lines? ?)?(\d+)(?:\s*-\s*(\d+))?$/.exec(String(name || '')); const part = m && partOf(page, m[1]);
  if (!part || part.kind !== 'code') return null;
  const all = part.code.split('\n'); const from = Math.max(1, Number(m[2])); const to = Math.min(all.length, Number(m[3] || m[2]));
  return from > to ? null : { name: `${part.name}/${from === to ? from : `${from}-${to}`}`, kind: 'lines', label: `lines ${from}${from === to ? '' : ` to ${to}`} of ${part.label}`, in: part.name, text: all.slice(from - 1, to).join('\n') };
}

const KIND_WORDS = { section: 'section', card: 'card option', image: 'image picture drawing diagram figure', video: 'video clip', chart: 'chart graph bars', table: 'table', row: 'row', cell: 'cell', code: 'code snippet', note: 'note callout quote', fold: 'fold detail details', step: 'step', number: 'number figure', numbers: 'numbers figures', title: 'title header', controls: 'controls', heading: 'heading', text: 'paragraph text', item: 'item bullet', bar: 'bar', part: 'part' };
const kindsIn = (words) => Object.keys(KIND_WORDS).filter((k) => words.some((w) => KIND_WORDS[k].split(' ').includes(w) || KIND_WORDS[k].split(' ').includes(w.replace(/s$/, ''))));
/** "costs", "prices/pro", "setup/3-7", "Option B", "the costs section", "the second card" -> the part meant, or null when it is not clear */
export function findPart(page, ref) {
  const r = String(ref || '').trim().replace(/^#/, '');
  if (!r) return null;
  const exact = partOf(page, r) || partOf(page, r.toLowerCase()) || linesOf(page, r);
  if (exact) return exact;
  const key = keyOf(r); const top = page.parts.filter((p) => p.kind !== 'cell' && p.kind !== 'text' && p.kind !== 'item');
  const same = top.find((p) => keyOf(p.label) === key) || top.find((p) => keyOf(p.name) === key);
  if (same) return same;
  let words = (r.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => !['the', 'this', 'that', 'an', 'on', 'of', 'in', 'about'].includes(w));
  const nth = { first: 0, second: 1, third: 2, fourth: 3, fifth: 4, last: -1 };
  const kinds = kindsIn(words);
  const n = words.map((w) => nth[w]).find((x) => x !== undefined);
  if (n !== undefined && kinds.length) return page.parts.filter((p) => p.kind === kinds[0]).at(n) || null;
  const bare = words.filter((w) => !kindsIn([w]).length);
  if (!bare.length && kinds.length) { const only = page.parts.filter((p) => p.kind === kinds[0]); if (only.length === 1) return only[0]; }
  if (bare.length) words = bare;
  let best = null; let tie = false;
  for (const p of top) {
    if (p.kind === 'heading' && !kinds.includes('heading')) continue;
    const have = new Set(`${p.label} ${p.name}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
    const s = words.filter((w) => have.has(w)).length / Math.max(1, words.length) + (kinds.includes(p.kind) ? 0.2 : 0) - have.size * 0.001;
    if (s < 0.6) continue;
    if (!best || s > best.s + 1e-9) { best = { p, s }; tie = false; } else if (Math.abs(s - best.s) < 1e-9) tie = true;
  }
  return best && !tie ? best.p : null;
}
/** is `name` the part `around`, or inside it */
export function within(page, name, around) {
  for (let p = partOf(page, name) || linesOf(page, name), i = 0; p && i < 12; p = p.in ? partOf(page, p.in) : null, i++) if (p.name === around) return true;
  return false;
}

/** What an agent reads before it points: one line per block, pieces as names, then the controls with their values. */
export function outline(page, saved = {}) {
  const depth = (p) => { let d = 0; for (let x = p; x?.in && d < 6; x = partOf(page, x.in)) d += 1; return d; };
  const kids = new Map(); for (const x of page.parts) if (x.in) { const k = `${x.in} ${x.kind}`; const l = kids.get(k); if (l) l.push(x); else kids.set(k, [x]); }
  const inner = (p, kind) => (kids.get(`${p.name} ${kind}`) || []).map((x) => x.name.slice(p.name.length + 1));
  const some = (l, n = 14) => `${l.slice(0, n).join(', ')}${l.length > n ? `, +${l.length - n}` : ''}`;
  const out = [];
  for (const p of page.parts) {
    if (PIECES.has(p.kind)) continue;
    const bits = [];
    if (p.kind === 'table') bits.push(`rows: ${some(inner(p, 'row'))}`, `columns: ${p.columns.join(', ')}`);
    for (const [k, w] of [['bar', 'bars'], ['number', 'numbers']]) if (inner(p, k).length) bits.push(`${w}: ${some(inner(p, k))}`);
    if (p.kind === 'code') bits.push(`${p.code.split('\n').length} lines`);
    const texts = [...inner(p, 'text'), ...inner(p, 'item')]; if (texts.length && p.kind !== 'title') bits.push(texts.length > 3 ? `${texts[0]}..${texts.at(-1)}` : texts.join(' '));
    out.push(`${'  '.repeat(depth(p))}${p.name} (${p.kind}) ${p.label}${bits.length ? ` | ${bits.join(' | ')}` : ''}`);
  }
  if (page.controls.length || page.outputs.length) {
    const st = stateOf(page, saved);
    out.push('', 'Controls:');
    for (const c of page.controls) out.push(`  ${c.name} (${c.kind}) ${c.label}${c.kind === 'choice' ? `: ${c.options.map((o, i) => (c.names[i] && c.names[i] !== o ? `${o} "${c.names[i]}"` : o)).join(' | ')}` : c.kind === 'number' && c.max !== undefined ? `: ${c.min} to ${c.max}` : ''}${c.kind === 'button' ? '' : ` = ${st[c.name]}`}`);
    for (const o of page.outputs) out.push(`  ${o.name} (worked out) = ${st[o.name]}`);
  }
  return out.join('\n');
}

/** where an anchor is in a part or a whole page: the text's key is worked out once, however many comments there are */
export const locateIn = (x, anchor) => locateKey((x.textKey ??= keyOf(x.text)), anchor);
/** the innermost part that holds a passage */
export function partAround(page, anchor) {
  let best = null;
  for (const p of page.parts) if (locateIn(p, anchor) >= 0 && (!best || p.text.length <= best.text.length)) best = p;
  return best;
}

// letters and digits of a text, each with where it came from, so a match gives back the words as written
function keyMap(text) {
  let key = ''; const at = [];
  for (let i = 0; i < text.length; i++) if (/[\p{L}\p{N}]/u.test(text[i])) { const l = text[i].toLowerCase(); key += l; for (let k = 0; k < l.length; k++) at.push(i); }
  return { key, at };
}
/** The words now standing between the same neighbours ("14 days" -> "10 days"), or null (context first, as Hypothesis does) */
function between(text, { quote, prefix = '', suffix = '' }) {
  const { key, at } = keyMap(text); const p = keyOf(prefix).slice(-16); const s = keyOf(suffix).slice(0, 16); const q = keyOf(quote);
  if (p.length < 6 || s.length < 6) return null;
  for (let i = key.indexOf(p); i >= 0; i = key.indexOf(p, i + 1)) {
    const from = i + p.length; const to = key.indexOf(s, from);
    if (to > from && to - from <= q.length * 2 + 24) return text.slice(at[from], at[to - 1] + 1);
  }
  return null;
}
const sentences = (t) => t.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter((x) => x.length > 2);
function closest(text, quote, min) {
  let best = null;
  const q = words(quote); for (const s of sentences(text)) { const a = same(words(s), q); if (a >= min && a > (best?.a || 0)) best = { s, a }; }
  return best?.s || null;
}

/**
 * Where a comment sits in this version: { how, part?, quote?, prefix?, suffix? }.
 *   exact  the words (or the whole part) are there
 *   close  the words were changed: `quote` is what stands there now
 *   part   the words went, their part is still there: the comment stays on the part
 *   gone   neither is left
 */
export function resolveAnchor(page, anchor) {
  let part = anchor.part ? partOf(page, anchor.part) : null;
  const ln = !part && anchor.part ? linesOf(page, anchor.part) : null;
  if (!anchor.quote) {
    if (part || ln) return { how: 'exact', part: (part || ln).name };
    const around = outer(page, anchor.part);
    return around ? { how: 'part', part: around.name } : { how: 'gone' };
  }
  const same = { quote: anchor.quote, prefix: anchor.prefix || '', suffix: anchor.suffix || '' };
  if (part && locateIn(part, same) >= 0) return { how: 'exact', part: part.name, ...same };
  if (ln) part = partOf(page, ln.in);
  const there = locateIn(page, same) >= 0 && partAround(page, same);
  if (there) return { how: 'exact', part: there.name, ...same };
  part ||= outer(page, anchor.part);
  if (part) {
    const now = between(part.text, same) || closest(part.text, same.quote, 0.5);
    return now ? { how: 'close', part: part.name, quote: now } : { how: 'part', part: part.name };
  }
  const moved = closest(page.text, same.quote, 0.7);
  return moved ? { how: 'close', part: partAround(page, { quote: moved })?.name, quote: moved } : { how: 'gone' };
}
/** what still holds a piece that went: "prices/pro/cost" -> the row, else the table (never a whole section for a card) */
function outer(page, name) {
  const cut = String(name || '').split('/');
  for (let k = cut.length - 1; k > 0; k--) { const p = partOf(page, cut.slice(0, k).join('/')); if (p) return p; }
  return null;
}

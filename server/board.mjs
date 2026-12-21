// The whiteboard's server side (S18, 17 Dec Test 6: B256, B257, B258). Pure: no node imports, so the design canvas
// draws its scenes with the very same code.
//
// B257, sync. The app merges a board write into the live Excalidraw scene by element id, and Excalidraw keeps an element's
// local copy when its version is higher (or equal with a lower versionNonce). Two failures followed in Test 6: a full
// write that left out the old elements left them live (v9: the stacked mess), and a rewritten text kept its version 2
// while the open editor had bumped its own copy to 2 on re-measuring the fonts (v10: section 2 drawn blank). boardStamp
// makes every board write safe: an element the write changes (or adds) gets a version well above both the one it had and
// what an open editor adds on its own, and an element the write leaves out comes back as a tombstone (isDeleted, version
// bumped). An element the write leaves as it was keeps its version, so a stroke the human is making is never undone.
//
// B256, sections. A board is a timeline: each new piece of thinking is a section to the right of the last, the earlier
// ones stay. addSection lays one out (a numbered header with a time, then a body, cards, chips, score bars and vote
// circles in the orb colours), sized to its content, its top aligned with the others, 160 to the right of everything.
// checkBoard is the render check run after every write: sections that overlap, and text that does not fit its box.
//
// B258, focus. focusBounds resolves "the vote section", element ids or bounds to a rectangle the app scrolls and zooms to.

export const MARGIN = 100; // what a write's version stamp adds: above an open editor's own bumps (fonts, the last 800 ms)
export const GUTTER = 160;
export const PAD = 32;
const MAX_TOMBS = 2000;
const CHAR = 0.6; // estimated width of a character, in font sizes, for layout (generous: real fonts run narrower)
const CHECK = 0.55; // the same for the render check (a little less strict than layout, so the helper's own text passes)
const LINE = 1.25;
const err = (status, message) => Object.assign(new Error(message), { status });
const num = (v) => (Number.isFinite(v) ? v : 0);
const nonce = () => Math.floor(Math.random() * 2 ** 31);

/* ------------------------------------------------------------------ B257: version stamps and tombstones */

const IGNORED = new Set(['version', 'versionNonce', 'updated', 'seed']);
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => v[k] !== undefined && !IGNORED.has(k)).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
const sameElement = (a, b) => canon(a) === canon(b);
const parseBoard = (b) => { try { const j = JSON.parse(String(b ?? '')); return j && typeof j === 'object' && Array.isArray(j.elements) ? j : null; } catch { return null; } };

/** boardStamp(next, prev, { own }) -> the bytes to store for a board write (Buffer or string in, the same kind out).
 *  Unparseable input, or a write with nothing to stamp, is returned as it was.
 *  - an element the write leaves as it was keeps its version, never a lower one (S18 review P1: a writer copying an old
 *    version of it must not undo a stamp);
 *  - an element it changes or adds: `version + margin` above both its own and the stored one, so it beats every open
 *    editor. `own`: the write is the human's own editor saving (the app's PUT); that tab ignores its own echo, so its
 *    versions are kept as it sent them (raised by one only if below the stored one), or a later write would carry a
 *    version above the edits it has not saved yet (S18 review P1);
 *  - an element it leaves out comes back deleted. New deletions are always kept; older tombstones go first past
 *    MAX_TOMBS (S18 review P2). */
export function boardStamp(nextBuf, prevBuf, { now = Date.now(), margin = MARGIN, own = false } = {}) {
  const next = parseBoard(nextBuf); if (!next) return nextBuf;
  const prev = parseBoard(prevBuf);
  const before = new Map((prev?.elements || []).filter((e) => e && typeof e === 'object' && e.id).map((e) => [e.id, e]));
  const seen = new Set(); let changed = false;
  const elements = next.elements.map((e) => {
    if (!e || typeof e !== 'object' || !e.id) return e; // a hand-written skeleton without an id: nothing to win against
    seen.add(e.id);
    const p = before.get(e.id);
    if (p && sameElement(p, e)) { // as it was: an editor's copy (maybe mid-stroke) keeps winning; never a lower version
      if (num(e.version) >= num(p.version)) return e;
      changed = true; return { ...e, version: p.version, versionNonce: p.versionNonce };
    }
    changed = true;
    if (own) return num(e.version) > num(p?.version) ? e : { ...e, version: num(p?.version) + 1, versionNonce: nonce(), updated: now };
    return { ...e, version: Math.max(num(e.version), num(p?.version)) + margin, versionNonce: nonce(), updated: now };
  });
  const fresh = []; const old = [];
  for (const p of before.values()) {
    if (seen.has(p.id)) continue;
    changed = true;
    if (p.isDeleted) old.push(p); else fresh.push({ ...p, isDeleted: true, version: num(p.version) + margin, versionNonce: nonce(), updated: now });
  }
  if (!changed) return nextBuf;
  const keepOld = Math.max(0, MAX_TOMBS - fresh.length);
  const tombs = [...(keepOld ? old.slice(-keepOld) : []), ...fresh];
  const out = JSON.stringify({ ...next, elements: [...elements, ...tombs] }, null, /\n/.test(String(nextBuf)) ? 2 : 0);
  return typeof nextBuf === 'string' ? out : new TextEncoder().encode(out);
}
export { MAX_TOMBS };

/* ------------------------------------------------------------------ geometry */

/** an element's box (lines and arrows from their points) */
export function boxOf(e) {
  if (Array.isArray(e.points) && e.points.length) {
    const xs = e.points.map((p) => p[0]); const ys = e.points.map((p) => p[1]);
    return { x: e.x + Math.min(...xs), y: e.y + Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  }
  return { x: num(e.x), y: num(e.y), width: num(e.width), height: num(e.height) };
}
export function boundsOf(els) {
  const bs = els.map(boxOf); if (!bs.length) return null;
  const x = Math.min(...bs.map((b) => b.x)); const y = Math.min(...bs.map((b) => b.y));
  return { x, y, width: Math.max(...bs.map((b) => b.x + b.width)) - x, height: Math.max(...bs.map((b) => b.y + b.height)) - y };
}
const live = (els) => els.filter((e) => e && !e.isDeleted);
const contains = (o, i, slack = 1) => i.x >= o.x - slack && i.y >= o.y - slack && i.x + i.width <= o.x + o.width + slack && i.y + i.height <= o.y + o.height + slack;
const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const fl = (e) => e?.customData?.fl || null;

/** The board's sections, left to right: the helper's (customData.fl) and Excalidraw frames */
export function sectionsOf(elements) {
  const out = [];
  for (const e of live(elements)) {
    const f = fl(e);
    if (f?.part === 'section') out.push({ id: f.section, title: f.title || f.section, number: f.number ?? null, kind: f.kind || null, ...boxOf(e), el: e.id });
    else if (e.type === 'frame') out.push({ id: e.id, title: e.name || e.id, number: null, kind: 'frame', ...boxOf(e), el: e.id });
  }
  return out.sort((a, b) => a.x - b.x || a.y - b.y);
}

/* ------------------------------------------------------------------ text measure */

/** the estimated width of a text at a font size (its longest line) */
export const textWidth = (s, size, k = CHAR) => Math.ceil(Math.max(0, ...String(s).split('\n').map((l) => [...l].length)) * size * k);
/** wrap to a width: whole words, a word too long for a line is cut */
export function wrap(text, size, width, k = CHAR) {
  const max = Math.max(1, Math.floor(width / (size * k)));
  const out = [];
  for (const para of String(text ?? '').replace(/\r/g, '').split('\n')) {
    let line = '';
    for (let w of para.split(/\s+/).filter(Boolean)) {
      while ([...w].length > max) { if (line) { out.push(line); line = ''; } out.push([...w].slice(0, max).join('')); w = [...w].slice(max).join(''); }
      if (!line) line = w; else if ([...line].length + 1 + [...w].length <= max) line += ` ${w}`; else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

/* ------------------------------------------------------------------ B256: the visual vocabulary */

export const TONES = {
  structure: { stroke: '#1971c2', fill: '#e7f5ff' },
  decided: { stroke: '#2f9e44', fill: '#ebfbee' },
  open: { stroke: '#f08c00', fill: '#fff9db' },
  risk: { stroke: '#e03131', fill: '#fff5f5' },
  research: { stroke: '#9c36b5', fill: '#f8f0fc' },
  human: { stroke: '#1e1e1e', fill: '#ffffff' },
  folded: { stroke: '#868e96', fill: 'transparent' },
};
const TONE_ALIAS = { winner: 'decided', done: 'decided', ok: 'decided', question: 'open', parked: 'open', objection: 'risk', finding: 'research', raw: 'human', grey: 'folded', gray: 'folded', background: 'folded' };
const toneOf = (t) => TONES[TONE_ALIAS[String(t || '').toLowerCase()] || String(t || '').toLowerCase()] || TONES.structure;
export const CHIP = {
  ok: { stroke: '#2f9e44', fill: '#b2f2bb', text: '#1b5e20' },
  risk: { stroke: '#e03131', fill: '#ffc9c9', text: '#8a1c1c' },
  unknown: { stroke: '#868e96', fill: '#f1f3f5', text: '#495057' },
};
const CHIP_STATE = { ok: 'ok', free: 'ok', yes: 'ok', available: 'ok', good: 'ok', pass: 'ok', taken: 'risk', risk: 'risk', no: 'risk', clash: 'risk', bad: 'risk', fail: 'risk', unknown: 'unknown', check: 'unknown', '?': 'unknown', maybe: 'unknown' };
/** a chip: "conn.live", "conn.live:free" or { label, state } */
export function chipOf(c) {
  if (c && typeof c === 'object') return { label: String(c.label ?? c.text ?? ''), state: CHIP_STATE[String(c.state || '').toLowerCase()] || 'unknown' };
  const m = /^(.*?)\s*:\s*([a-z?]+)\s*$/i.exec(String(c));
  if (m && CHIP_STATE[m[2].toLowerCase()]) return { label: m[1], state: CHIP_STATE[m[2].toLowerCase()] };
  return { label: String(c), state: 'unknown' };
}
const scoreTone = (r) => (r >= 0.7 ? '#2f9e44' : r >= 0.4 ? '#f08c00' : '#e03131');
const SIZES = { title: 28, time: 16, body: 20, card: 22, note: 16, chip: 14, score: 14, vote: 15, badge: 20 };
const CARD_W = { cards: 280, list: 560 };
const CARD_GAP = 24;
const CARD_PAD = 16;

/** voters -> { name, color, initial } from the room's cast (castOf); an unknown voter is grey */
function voterOf(v, cast) {
  const key = String(v?.by ?? v ?? '').trim(); const low = key.toLowerCase();
  const c = (cast || []).find((x) => x.id.toLowerCase() === low || String(x.name).toLowerCase() === low);
  return c ? { name: c.name, color: c.color, initial: c.initial || (String(c.name)[0] || '?').toUpperCase(), human: c.kind === 'human' } : { name: key || '?', color: '#868e96', initial: (key[0] || '?').toUpperCase() };
}

/** A section's elements, laid out from (x, y). spec: { id, title, number, kind, body, items, columns, time, by }.
 *  -> { elements, bounds } */
export function renderSection(spec, { x = 0, y = 0, cast = [], now = Date.now() } = {}) {
  const sid = spec.id; const els = []; let seed = 1;
  const items = Array.isArray(spec.items) ? spec.items : [];
  const kind = spec.kind || (items.length ? 'cards' : 'text');
  const group = `g-${sid}`;
  const base = (type, id, bx, by, w, h, extra = {}) => ({
    id: `${sid}-${id}`, type, x: Math.round(bx), y: Math.round(by), width: Math.round(w), height: Math.round(h), angle: 0,
    strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 0, opacity: 100,
    groupIds: [group], frameId: null, roundness: null, seed: seed++, version: 1, versionNonce: nonce(), isDeleted: false, boundElements: null,
    updated: now, link: null, locked: false, ...extra, customData: { fl: { section: sid, ...(extra.customData?.fl || {}) } },
  });
  const text = (id, tx, ty, str, size, color, { width, align = 'left', box, groups } = {}) => {
    const lines = String(str).split('\n').length;
    const w = width ?? textWidth(str, size);
    const e = base('text', id, tx, ty, w, lines * size * LINE, {
      strokeColor: color, text: str, originalText: str, fontSize: size, fontFamily: 2, textAlign: align, verticalAlign: 'top', containerId: null, lineHeight: LINE,
      autoResize: width === undefined, customData: { fl: { box: box ? `${sid}-${box}` : `${sid}-frame` } },
    });
    if (groups) e.groupIds = [...groups, group];
    return add(e);
  };
  const add = (e) => (els.push(e), e);

  // width: the cards grid, the body, the title, whichever is widest
  const cols = kind === 'list' ? 1 : Math.max(1, Math.min(6, spec.columns || (items.length <= 2 ? Math.max(1, items.length) : items.length <= 4 ? 2 : items.length <= 9 ? 3 : 4)));
  const cw = kind === 'list' ? CARD_W.list : CARD_W.cards;
  const gridW = items.length ? cols * cw + (cols - 1) * CARD_GAP : 0;
  const inner = Math.max(gridW, kind === 'text' ? 640 : 0, 420 - 2 * PAD, spec.body ? Math.min(640, Math.max(gridW, 360)) : 0);
  const W = inner + 2 * PAD;

  // header: a numbered badge, the title, the time and who
  const badge = 44;
  const titleLines = wrap(spec.title, SIZES.title, inner - badge - 16);
  let cy = y + PAD;
  add(base('ellipse', 'badge', x + PAD, cy, badge, badge, { strokeColor: '#1e1e1e', backgroundColor: '#1e1e1e', customData: { fl: { part: 'badge' } } }));
  text('badge-n', x + PAD, cy + (badge - SIZES.badge * LINE) / 2, String(spec.number ?? ''), SIZES.badge, '#ffffff', { width: badge, align: 'center', box: 'badge' });
  text('title', x + PAD + badge + 16, cy + 2, titleLines.join('\n'), SIZES.title, '#1e1e1e');
  cy += Math.max(badge, titleLines.length * SIZES.title * LINE) + 6;
  const stamp = [spec.time || clock(now), spec.by].filter(Boolean).join('  ·  ');
  text('time', x + PAD + badge + 16, cy, stamp, SIZES.time, '#868e96');
  cy += SIZES.time * LINE + 20;

  if (spec.body) {
    const lines = wrap(spec.body, SIZES.body, inner);
    text('body', x + PAD, cy, lines.join('\n'), SIZES.body, '#1e1e1e');
    cy += lines.length * SIZES.body * LINE + 24;
  }

  // cards, row by row: a row is as tall as its tallest card
  const cards = items.map((it, i) => cardOf(it, i, cw, cast, sid));
  for (let r = 0; r * cols < cards.length; r++) {
    const row = cards.slice(r * cols, r * cols + cols);
    const rh = Math.max(...row.map((c) => c.height));
    row.forEach((c, k) => c.draw({ base, text, add }, x + PAD + k * (cw + CARD_GAP), cy, rh));
    cy += rh + CARD_GAP;
  }
  if (cards.length) cy -= CARD_GAP;
  const H = cy + PAD - y;
  // the section's box goes first (under everything else)
  els.unshift(base('rectangle', 'frame', x, y, W, H, { strokeColor: '#adb5bd', strokeWidth: 1, roundness: { type: 3 }, customData: { fl: { part: 'section', title: spec.title, number: spec.number ?? null, kind } } }));
  return { elements: els, bounds: { x, y, width: W, height: H } };
}

/** One card: its height, and how to draw it at (x, y) with its row's height */
function cardOf(item, i, cw, cast, sid) {
  const it = typeof item === 'string' ? { title: item } : (item || {});
  const w = cw - 2 * CARD_PAD; const id = `c${i}`;
  const title = wrap(it.title ?? it.name ?? '', SIZES.card, w);
  const note = it.note ?? it.text ?? it.why;
  const noteLines = note ? wrap(note, SIZES.note, w) : [];
  const chips = (Array.isArray(it.chips) ? it.chips : []).map(chipOf).filter((c) => c.label);
  const chipRows = []; let rowW = 0; // chips flow in rows
  for (const c of chips) {
    // (S18 review P2) a label wider than the card is cut to one line, never wrapped over the next row
    const room = Math.max(1, Math.floor((w - 20) / (SIZES.chip * CHAR)));
    if ([...c.label].length > room) c.label = `${[...c.label].slice(0, room - 1).join('')}…`;
    const cwid = Math.min(w, textWidth(c.label, SIZES.chip) + 20);
    if (!chipRows.length || rowW + 8 + cwid > w) { chipRows.push([]); rowW = 0; } else rowW += 8;
    chipRows.at(-1).push({ ...c, w: cwid, x: rowW }); rowW += cwid;
  }
  const hasScore = it.score !== null && it.score !== undefined && it.score !== '' && Number.isFinite(Number(it.score));
  const votes = (Array.isArray(it.votes) ? it.votes : []).map((v) => voterOf(v, cast));
  const D = 30; const perRow = Math.max(1, Math.floor((w + 6) / (D + 6)));
  let h = CARD_PAD + title.length * SIZES.card * LINE;
  if (noteLines.length) h += 6 + noteLines.length * SIZES.note * LINE;
  if (chipRows.length) h += 12 + chipRows.length * 32 - 6;
  if (hasScore) h += 14 + SIZES.score * LINE;
  if (votes.length) h += 14 + Math.ceil(votes.length / perRow) * (D + 6) - 6;
  h += CARD_PAD;
  const tone = toneOf(it.tone);
  return {
    height: Math.ceil(h),
    draw({ base, text, add }, x, y, rowH) {
      const g = [`g-${sid}-${id}`]; // (S18 review P2) group ids are scene-wide: scoped to the section
      const own = (e) => { e.groupIds = [...g, ...e.groupIds]; return add(e); };
      own(base('rectangle', id, x, y, cw, rowH, { strokeColor: tone.stroke, backgroundColor: tone.fill, roundness: { type: 3 }, customData: { fl: { part: 'card', item: i } } }));
      let cy = y + CARD_PAD; const ix = x + CARD_PAD;
      text(`${id}-t`, ix, cy, title.join('\n'), SIZES.card, '#1e1e1e', { box: id, groups: g });
      cy += title.length * SIZES.card * LINE;
      if (noteLines.length) { cy += 6; text(`${id}-n`, ix, cy, noteLines.join('\n'), SIZES.note, '#495057', { box: id, groups: g }); cy += noteLines.length * SIZES.note * LINE; }
      if (chipRows.length) {
        cy += 12;
        chipRows.forEach((row, r) => row.forEach((c, k) => {
          const s = CHIP[c.state]; const cid = `${id}-chip${r}-${k}`;
          own(base('rectangle', cid, ix + c.x, cy + r * 32, c.w, 26, { strokeColor: s.stroke, backgroundColor: s.fill, strokeWidth: 1, roundness: { type: 3 }, customData: { fl: { part: 'chip', state: c.state } } }));
          text(`${cid}-t`, ix + c.x, cy + r * 32 + (26 - SIZES.chip * LINE) / 2, c.label, SIZES.chip, s.text, { width: c.w, align: 'center', box: cid, groups: g });
        }));
        cy += chipRows.length * 32 - 6;
      }
      if (hasScore) {
        cy += 14;
        const max = Number(it.max) > 0 ? Number(it.max) : 5; const r = Math.max(0, Math.min(1, Number(it.score) / max));
        const label = `${+Number(it.score).toFixed(1)}/${max}`; const lw = textWidth(label, SIZES.score) + 4; const bw = w - lw - 10;
        const by = cy + (SIZES.score * LINE - 10) / 2;
        own(base('rectangle', `${id}-track`, ix, by, bw, 10, { strokeColor: '#e9ecef', backgroundColor: '#e9ecef', strokeWidth: 1, roundness: { type: 3 }, customData: { fl: { part: 'score-track' } } }));
        own(base('rectangle', `${id}-bar`, ix, by, Math.max(4, bw * r), 10, { strokeColor: scoreTone(r), backgroundColor: scoreTone(r), strokeWidth: 1, roundness: { type: 3 }, customData: { fl: { part: 'score', value: Number(it.score), max } } }));
        text(`${id}-s`, ix + bw + 10, cy, label, SIZES.score, '#495057', { width: lw, box: id, groups: g });
        cy += SIZES.score * LINE;
      }
      if (votes.length) {
        cy += 14;
        votes.forEach((v, k) => {
          const vx = ix + (k % perRow) * (D + 6); const vy = cy + Math.floor(k / perRow) * (D + 6); const vid = `${id}-v${k}`;
          // the human's vote is a ring in their colour, every agent's a disc in its orb colour: no two marks alike (S18)
          own(base('ellipse', vid, vx, vy, D, D, { strokeColor: v.color, backgroundColor: v.human ? '#ffffff' : v.color, strokeWidth: v.human ? 3 : 1, customData: { fl: { part: 'vote', by: v.name, color: v.color, ...(v.human ? { human: true } : {}) } } }));
          const vs = v.initial.length > 2 ? 12 : v.initial.length > 1 ? 14 : SIZES.vote;
          text(`${vid}-t`, vx, vy + (D - vs * LINE) / 2, v.initial, vs, v.human ? '#1e1e1e' : '#ffffff', { width: D, align: 'center', box: vid, groups: g });
        });
      }
    },
  };
}

const clock = (t) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/* ------------------------------------------------------------------ B256: adding a section to a board */

const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 32).replace(/-+$/, '') || 's';
/** find a section by id, number ("2", "section 2"), or title (exact, then a unique partial match) */
export function findSection(sections, ref) {
  const r = String(ref ?? '').trim().toLowerCase().replace(/^#/, ''); if (!r) return null;
  const n = /^(?:section\s*)?(\d+)$/.exec(r);
  if (n) { const hit = sections.find((s) => Number(s.number) === Number(n[1])); if (hit) return hit; }
  const exact = sections.find((s) => s.id.toLowerCase() === r || String(s.title).toLowerCase() === r);
  if (exact) return exact;
  const words = r.replace(/\b(?:the|section|part|board)\b/g, ' ').trim();
  const part = words ? sections.filter((s) => String(s.title).toLowerCase().includes(words) || s.id.includes(slug(words))) : [];
  return part.length === 1 ? part[0] : part.length > 1 ? part.at(-1) : null;
}

/** addSection(board, spec, { cast, now }) -> { board (the new JSON object), section: { id, title, number, bounds }, moved: [ids] }.
 *  The new section goes 160 to the right of everything on the board (or right after `after`, the later sections moving
 *  right to make room), its top aligned with the first section. Nothing that is there is overwritten. */
export function addSection(boardIn, spec, { cast = [], now = Date.now() } = {}) {
  const board = boardIn && typeof boardIn === 'object' ? boardIn : {};
  const elements = Array.isArray(board.elements) ? board.elements : [];
  const title = String(spec?.title ?? '').trim(); if (!title) throw err(400, 'a section needs a title');
  if (!(spec.body || (Array.isArray(spec.items) && spec.items.length))) throw err(400, 'a section needs a body or items');
  const secs = sectionsOf(elements);
  const ids = new Set(elements.map((e) => e?.id));
  const number = spec.number ?? (Math.max(0, ...secs.map((s) => Number(s.number) || 0)) + 1);
  const all = live(elements);
  const top = secs.length ? Math.min(...secs.map((s) => s.y)) : all.length ? boundsOf(all).y : 0;
  let x; let after = null;
  if (spec.after !== undefined && spec.after !== null && spec.after !== '') {
    after = findSection(secs, spec.after); if (!after) throw err(404, `no section ${JSON.stringify(spec.after)} on the board (sections: ${secs.map((s) => `${s.number ?? '-'} ${s.title}`).join('; ') || 'none'})`);
    x = after.x + after.width + GUTTER;
  } else x = all.length ? Math.max(...all.map((e) => { const b = boxOf(e); return b.x + b.width; })) + GUTTER : 0;
  // (S18 review P2) every id the section would make is free on the board (live or deleted), not only its box's
  let id; let drawn;
  for (let i = 1; ; i++) {
    id = i === 1 ? slug(spec.id || title) : `${slug(spec.id || title)}-${i}`;
    if (secs.some((s) => s.id === id)) continue;
    drawn = renderSection({ ...spec, id, title, number }, { x, y: top, cast, now });
    if (!drawn.elements.some((e) => ids.has(e.id) || (e.groupIds || []).some((g) => ids.has(g)))) break;
  }
  let out = elements; const moved = [];
  if (after) { // the sections right of it move right by the new one's width and a gutter
    const shift = drawn.bounds.width + GUTTER;
    const later = new Set(secs.filter((s) => s.x > after.x && s.id !== after.id).map((s) => s.id));
    // a helper section by its tag; a native Excalidraw frame by its id, with every element in it (S18 review P2)
    const whose = (e) => (fl(e)?.section && later.has(fl(e).section) ? fl(e).section : later.has(e.id) && e.type === 'frame' ? e.id : e.frameId && later.has(e.frameId) ? e.frameId : null);
    out = elements.map((e) => {
      const w = e && !e.isDeleted ? whose(e) : null;
      if (!w) return e;
      if (!moved.includes(w)) moved.push(w);
      return { ...e, x: e.x + shift, version: num(e.version) + 1, versionNonce: nonce(), updated: now };
    });
  }
  const next = { type: 'excalidraw', version: 2, source: 'conn-live', ...board, elements: [...out, ...drawn.elements], appState: board.appState || { viewBackgroundColor: '#ffffff' }, files: board.files || {} };
  return { board: next, section: { id, title, number, kind: spec.kind || (spec.items?.length ? 'cards' : 'text'), bounds: drawn.bounds }, moved };
}

/* ------------------------------------------------------------------ the render check */

/** checkBoard(elements) -> warnings (at most 12): boxes and sections that overlap, text that does not fit its box */
export function checkBoard(elements, { limit = 12 } = {}) {
  const els = live(Array.isArray(elements) ? elements : []);
  const byId = new Map(els.map((e) => [e.id, e]));
  const out = [];
  // (S18 review P2) labels indexed once, and the checks stop at the limit: a big raw board never blocks the room
  const label = new Map();
  for (const x of els) if (x.type === 'text') for (const k of [x.containerId, fl(x)?.box]) if (k && !label.has(k)) label.set(k, x);
  const name = (e) => { const f = fl(e); if (f?.part === 'section') return `section "${f.title}"`; if (e.type === 'frame') return `frame "${e.name || e.id}"`; const t = label.get(e.id); return t ? `${e.type} "${String(t.text).split('\n')[0].slice(0, 40)}"` : `${e.type} ${e.id}`; };
  // boxes: sections, frames and the outermost rectangles (a box inside another is part of it, not an overlap)
  const rects = els.filter((e) => ['rectangle', 'frame', 'diamond', 'ellipse'].includes(e.type) && num(e.width) > 0 && num(e.height) > 0);
  const outer = rects.filter((r) => fl(r)?.part === 'section' || r.type === 'frame' || !rects.some((o) => o !== r && contains(boxOf(o), boxOf(r), 0) && !contains(boxOf(r), boxOf(o), 0)));
  for (let i = 0; i < outer.length && out.length < limit; i++) for (let j = i + 1; j < outer.length && out.length < limit; j++) {
    const a = boxOf(outer[i]); const b = boxOf(outer[j]);
    if (intersects(a, b) && !contains(a, b) && !contains(b, a)) out.push({ kind: 'overlap', ids: [outer[i].id, outer[j].id], text: `${name(outer[i])} and ${name(outer[j])} overlap` });
  }
  // text: inside its container, its box (customData.fl.box), or the smallest box its first corner falls in
  for (const t of els.filter((e) => e.type === 'text' && String(e.text || '').trim())) {
    if (out.length >= limit) break;
    const size = num(t.fontSize) || 20; const lines = String(t.originalText ?? t.text).split('\n');
    // a fixed-width text wraps inside its width when Excalidraw restores it: count the lines it will have
    const shown = t.autoResize === false && num(t.width) > 0 ? wrap(lines.join('\n'), size, num(t.width), CHECK).length : lines.length;
    const need = { w: textWidth(lines.join('\n'), size, CHECK), h: shown * size * (t.lineHeight || LINE) };
    const own = byId.get(t.containerId) || byId.get(fl(t)?.box);
    if (t.containerId && own) {
      if (need.w > num(own.width) - 10 + 1 && !t.text.includes('\n')) out.push({ kind: 'overflow', ids: [t.id, own.id], text: `"${lines[0].slice(0, 40)}" is wider than its box (about ${need.w} for ${Math.round(own.width)})` });
      continue;
    }
    const at = { x: num(t.x), y: num(t.y), width: Math.max(1, t.autoResize === false ? num(t.width) : need.w), height: need.h };
    const host = own || rects.filter((r) => r.id !== t.id && contains(boxOf(r), { x: at.x, y: at.y, width: 1, height: 1 }, 0)).sort((p, q) => p.width * p.height - q.width * q.height)[0];
    if (!host) continue;
    const hb = boxOf(host);
    if (!contains(hb, at, 2)) out.push({ kind: 'overflow', ids: [t.id, host.id], text: `"${lines.find((l) => l.length * size * CHECK > 0)?.slice(0, 40) || ''}" runs out of ${name(host)}` });
  }
  return out.slice(0, limit);
}

/* ------------------------------------------------------------------ B258: focus */

/** focusBounds(elements, { section, ids, bounds }) -> { bounds, section? } (404 when nothing matches) */
export function focusBounds(elements, { section, ids, bounds } = {}) {
  if (bounds && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(Number(bounds[k])))) return { bounds: { x: +bounds.x, y: +bounds.y, width: Math.max(1, +bounds.width), height: Math.max(1, +bounds.height) } };
  const els = live(Array.isArray(elements) ? elements : []);
  if (Array.isArray(ids) && ids.length) {
    const want = new Set(ids.map(String));
    // an id names an element, or a section, or a group: all of it
    const hit = els.filter((e) => want.has(e.id) || want.has(fl(e)?.section) || (e.groupIds || []).some((g) => want.has(g)) || want.has(e.containerId));
    if (!hit.length) throw err(404, `no element ${[...want].join(', ')} on the board`);
    return { bounds: boundsOf(hit) };
  }
  if (section !== undefined && section !== null && String(section).trim()) {
    const secs = sectionsOf(els);
    const s = findSection(secs, section);
    if (s) return { bounds: { x: s.x, y: s.y, width: s.width, height: s.height }, section: { id: s.id, title: s.title, number: s.number } };
    // a board drawn by hand: the box around a heading with those words. A number is a section number, never a word to
    // find in any text (S18 review P2: "section 3" found the time "16:37" in section 1)
    const want = String(section).toLowerCase().replace(/\b(?:the|section|part)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const heading = (e) => e.type === 'text' && num(e.fontSize) >= 20 && !e.containerId;
    const t = want && !/^\d+$/.test(want) && els.find((e) => heading(e) && String(e.text || '').toLowerCase().includes(want));
    if (t) {
      const rects = els.filter((r) => ['rectangle', 'frame'].includes(r.type) && contains(boxOf(r), boxOf(t), 2));
      const outerMost = rects.filter((r) => !rects.some((o) => o !== r && contains(boxOf(o), boxOf(r), 0))).sort((p, q) => q.width * q.height - p.width * p.height)[0];
      const b = outerMost ? boxOf(outerMost) : boxOf(t);
      return { bounds: b, section: { id: outerMost?.id || t.id, title: String(t.text).split('\n')[0].slice(0, 80), number: null } };
    }
    throw err(404, `no section ${JSON.stringify(section)} on the board (sections: ${secs.map((x) => `${x.number ?? '-'} ${x.title}`).join('; ') || 'none'})`);
  }
  if (!els.length) throw err(404, 'the board is empty');
  return { bounds: boundsOf(els) };
}

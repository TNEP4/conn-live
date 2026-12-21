// B87 (11 Dec): "make me a four-slide deck" gave the human a written document. A named agent's job is read-only: it returns
// words. So it returns the slides as words (a headline, a few lines or a small inline picture, and what it says aloud),
// and the room makes the deck: one self-contained html artifact, one screen per slide, shown and talked through by the
// walkthrough player ("<deck>.html#2" is its slide 2). Plain on purpose: no scripts, no network, nothing to design.
//
//   ---DECK---
//   # How this room works
//   ## Who is here
//   - **Sam** decides
//   - **Neon** looks things up
//   Say: Five of us share this call, and you are the only one who decides.
//   ## How a request travels
//   <svg viewBox="0 0 400 200">...</svg>
//   Say: ...
import { oneLine } from './bus.mjs';

export const DECK_MARK = /^\s*---DECK---\s*$/m;
export const DECK_MAX = 12; // slides: one walkthrough's steps (DIRECTIVE_LIMITS.steps)
// he asks for slides: to have them made, not for a word about some that exist ("is the deck ready?")
const MAKE = /\b(make|build|create|draft|write|prepare|do|put together|turn (?:it|this|that) into|work on|need|want|give me|get me|redo|start(?: on)?)\b/i;
const SLIDES = /\b(deck|slides?|slide ?show|slide ?deck|presentation)\b/i;
export const deckAsked = (ask) => SLIDES.test(String(ask || '')) && MAKE.test(String(ask || ''));
/** ... and wants it talked through as soon as it is there */
export const presentAsked = (ask) => /\b(present (?:it|them|that|this|the)|(?:and|then|to|please) present\b|walk (?:me|us) through|talk (?:me|us) through|take (?:me|us) through|go through (?:it|them) with)/i.test(String(ask || ''));

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=[\s).,;:!?]|$)/g, '$1<i>$2</i>').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1');
const plain = (s) => oneLine(String(s).replace(/[*_`#]/g, ''), 900);
const SAY = /^\s*(?:[-*>]\s*)?(?:\*\*|_)?(?:say|voice(?:[- ]?over)?|aloud|talk track|speaker notes?|notes)(?:\*\*|_)?\s*:\s*(?:\*\*|_)?\s*(.*)$/i;

/** The slides as written -> { title, slides: [{ head, body, say }] }, or null when there are none. A heading opens a slide. */
export function parseDeck(text) {
  const src = String(text || '').replace(/\r/g, '').replace(/^\s*```(?:markdown|md)?\n([\s\S]*?)\n```\s*$/, '$1');
  const title = plain((src.match(/^#\s+(.+)$/m) || [])[1] || '');
  const parts = src.split(/^##\s+/m).slice(1);
  const slides = parts.slice(0, DECK_MAX).map((p) => {
    const [first, ...rest] = p.split('\n');
    const body = []; const say = []; let saying = false;
    for (const l of rest) {
      const m = l.match(SAY);
      if (m) { saying = true; if (m[1]) say.push(m[1]); continue; }
      if (/^\s*-{3,}\s*$/.test(l)) { saying = false; continue; } // a rule between slides
      if (saying && l.trim()) say.push(l.replace(/^\s*>\s?/, '')); else if (!saying) body.push(l);
    }
    return { head: plain(first.replace(/^slide\s+\d+\s*[:.-]\s*/i, '')), body: body.join('\n').trim(), say: plain(say.join(' ')).replace(/^["“]|["”]$/g, '') };
  }).filter((s) => s.head);
  return slides.length ? { title: title || slides[0].head, slides } : null;
}

// What an agent writes into a slide as html is shown, never run, and reaches nothing: no tag that loads, sends or goes
// somewhere, no handler, no address but a place in the slide itself. The page's own policy says it again (deckHtml), and the
// app frames a deck with no scripts at all.
const INERT = /<\/?(?:script|iframe|frame|object|embed|applet|form|input|button|textarea|select|meta|base|link|style|template|foreignObject|animate|set|audio|video|source|track|portal)\b[^>]*>?/gi;
const clean = (html) => {
  let s = String(html); let was;
  do { was = s; s = s.replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, '').replace(INERT, ''); } while (s !== was);
  return s.replace(/\s(?:on[\w-]+|srcdoc|formaction|ping|srcset)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:xlink:)?(?:href|src|action|background|poster|data)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (m, v) => (/^["']?(?:#|data:image\/(?:png|jpe?g|gif|webp);)/i.test(v) ? m : ''));
};
// the body of a slide: paragraphs, lists, a table, or a block of html/svg
function bodyHtml(md) {
  const out = [];
  for (const block of String(md || '').replace(/```(?:html|svg|xml)?\n([\s\S]*?)\n```/g, '$1').split(/\n\s*\n/)) {
    const b = block.trim(); if (!b) continue;
    const lines = b.split('\n');
    if (b.startsWith('<')) out.push(clean(b));
    else if (lines.every((l) => /^\s*\|.*\|\s*$/.test(l)) && lines.length > 1) {
      const rows = lines.filter((l) => !/^\s*\|[\s:|-]+\|\s*$/.test(l)).map((l) => l.trim().slice(1, -1).split('|').map((c) => inline(c.trim())));
      out.push(`<table>${rows.map((r, i) => `<tr>${r.map((c) => (i ? `<td>${c}</td>` : `<th>${c}</th>`)).join('')}</tr>`).join('')}</table>`);
    } else {
      let list = null; const para = [];
      const flush = () => { if (para.length) out.push(`<p>${inline(para.splice(0).join(' '))}</p>`); };
      const close = () => { if (list) out.push(`</${list}>`); list = null; };
      for (const l of lines) {
        const m = l.match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.+)$/);
        if (!m) { if (list && /^\s+\S/.test(l)) { out.push(`<small>${inline(l.trim())}</small>`); continue; } close(); para.push(l.replace(/^#+\s*/, '').trim()); continue; }
        flush(); const want = m[1] ? 'ul' : 'ol';
        if (list !== want) { close(); out.push(`<${want}>`); list = want; }
        out.push(`<li>${inline(m[3])}</li>`);
      }
      flush(); close();
    }
  }
  return out.join('\n');
}
// B113 (11 Dec, room12): "Agent answers" at font-size 18 in a circle of radius 40 ran over its edge. A label inside a
// circle, an ellipse or a rect of a slide's drawing is fitted to it: on two lines when it has a space and that keeps it
// bigger, else smaller. Widths are estimated (no fonts on the server), with a margin at the edges that shrinks with the
// label. Anything it cannot read exactly is left as written: a drawing with a transform, a coordinate or size with a unit
// (%, em), an anchor, size or baseline the label inherits, a label that would end up under half its size. Shapes in
// defs, clip paths, masks, markers, patterns and symbols hold no label.
const GLYPH = (c) => (/[ .,:;'!|ilj]/.test(c) ? 0.3 : /[frt]/.test(c) ? 0.38 : /[mwMW@%]/.test(c) ? 0.86 : /[A-Z0-9&#]/.test(c) ? 0.66 : 0.53);
export const labelWidth = (text, fs) => [...String(text)].reduce((w, c) => w + GLYPH(c), 0) * fs;
const attrsOf = (tag) => { const a = {}; for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[m[1].toLowerCase()] = m[2] ?? m[3]; return a; };
const styleOf = (a) => { const o = {}; for (const d of String(a.style || '').split(';')) { const i = d.indexOf(':'); if (i > 0) o[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim(); } return o; };
// a length in user units: a plain number or px; anything else (%, em, a missing value) is null, never a guess
const num = (v) => (v !== undefined && /^\s*-?(?:\d+\.?\d*|\.\d+)(?:px)?\s*$/i.test(String(v)) ? parseFloat(v) : null);
const r1 = (n) => Math.round(n * 10) / 10;
const down = (n) => Math.floor(n * 10) / 10; // a size, rounded down so it still fits
const LABEL_MIN = 0.5; // a label is never made smaller than half its size: a shape that small is the drawing's to fix
const MARGIN = 0.25; // of the font size, at each edge of the shape
const UNREAD = /<(defs|clipPath|mask|marker|pattern|symbol)\b[\s\S]*?<\/\1\s*>/gi;
// the shapes that can hold a label: where each spans across at a height y ([left, right]), or null outside it
function shapesIn(svg) {
  const out = [];
  for (const m of svg.matchAll(/<(circle|ellipse|rect)\b[^>]*>/gi)) {
    const a = attrsOf(m[0]); const k = m[1].toLowerCase();
    const has = (n) => a[n] === undefined || num(a[n]) !== null; // absent (0) or a plain length
    if (k === 'rect') {
      if (!['x', 'y', 'width', 'height'].every(has)) continue;
      const [x, y, w, h] = [num(a.x) ?? 0, num(a.y) ?? 0, num(a.width), num(a.height)];
      if (w > 0 && h > 0) out.push({ area: w * h, top: y, bottom: y + h, span: (yy) => (yy > y && yy < y + h ? [x, x + w] : null) });
    } else {
      if (!(k === 'circle' ? ['cx', 'cy', 'r'] : ['cx', 'cy', 'rx', 'ry']).every(has)) continue;
      const [cx, cy] = [num(a.cx) ?? 0, num(a.cy) ?? 0]; const rx = num(k === 'circle' ? a.r : a.rx); const ry = num(k === 'circle' ? a.r : a.ry);
      if (rx > 0 && ry > 0) out.push({ area: rx * ry, top: cy - ry, bottom: cy + ry, span: (yy) => { const d = 1 - ((yy - cy) / ry) ** 2; if (d <= 0) return null; const h = rx * Math.sqrt(d); return [cx - h, cx + h]; } });
    }
  }
  return out;
}
export function fitLabels(svg) {
  const s = String(svg);
  if (/\btransform\s*=/i.test(s)) return s;
  const parked = []; // defs and the like: kept out of the fitting, put back as they were
  const open = s.replace(UNREAD, (m) => { parked.push(m); return `<!--unread ${parked.length - 1}-->`; });
  const shapes = shapesIn(open);
  if (!shapes.length) return s;
  // what a label could inherit from a group or the svg itself: then only its own declaration counts, and without one
  // it is left alone
  const others = [...open.matchAll(/<(?!text\b|tspan\b|\/)([\w:-]+)\b[^>]*>/gi)].map((m) => { const a = attrsOf(m[0]); return { ...a, ...styleOf(a) }; });
  const inherited = (prop) => others.some((o) => o[prop] !== undefined || (prop !== 'text-anchor' && prop !== 'dominant-baseline' && o.font !== undefined));
  const fitted = open.replace(/<text\b([^>]*)>([^<]*)<\/text>/gi, (whole, attrs, content) => {
    const a = attrsOf(attrs); const st = styleOf(a); const text = content.trim();
    const own = (prop) => st[prop] ?? a[prop];
    if (!text || st.font !== undefined || a.dx !== undefined || a.dy !== undefined || a.textlength !== undefined || a.rotate !== undefined) return whole;
    const x = num(a.x); const y = num(a.y); const fs = num(own('font-size'));
    if (x === null || y === null || fs === null || !(fs > 0)) return whole; // a size it inherits or a unit: unknown
    if (own('text-anchor') === undefined && inherited('text-anchor')) return whole;
    if (own('dominant-baseline') === undefined && inherited('dominant-baseline')) return whole;
    const anchor = own('text-anchor') ?? 'start';
    if (!['start', 'middle', 'end'].includes(anchor)) return whole;
    const centered = /^(middle|central)$/.test(own('dominant-baseline') || '');
    const mid = centered ? y : y - 0.35 * fs; // the label's middle, from its baseline
    const shape = shapes.filter((sh) => { const sp = sh.span(mid); return sp && x > sp[0] && x < sp[1]; }).sort((p, q) => p.area - q.area)[0];
    if (!shape) return whole; // a free label: nothing to fit it to
    // the biggest size (up to fs) at which `line` fits at height yy: its width plus the margins, both in proportion to
    // the size, within the span the way the label is anchored
    const sizeAt = (yy, line) => {
      const sp = shape.span(yy); if (!sp) return 0;
      const w = labelWidth(line, 1);
      const sz = anchor === 'middle' ? (2 * Math.min(x - sp[0], sp[1] - x)) / (w + 2 * MARGIN) : (anchor === 'end' ? x - sp[0] : sp[1] - x) / (w + MARGIN);
      return Math.max(0, Math.min(fs, sz));
    };
    const one = sizeAt(mid, text);
    if (one >= fs) return whole;
    // two lines, split at the space nearest the middle; their heights depend on their size, so it settles in a few steps
    let two = 0; let lines = null;
    const sp = [...text.matchAll(/ /g)].map((m) => m.index);
    if (sp.length) {
      const cut = sp.sort((p, q) => Math.abs(p - text.length / 2) - Math.abs(q - text.length / 2))[0];
      lines = [text.slice(0, cut).trim(), text.slice(cut + 1).trim()];
      let f = fs;
      for (let k = 0; k < 4; k++) f = Math.min(...lines.map((l, i) => sizeAt(mid + ((i ? 1 : -1) * 1.15 * f) / 2, l)));
      two = f;
      if (shape.top > mid - 1.15 * two || shape.bottom < mid + 1.15 * two) two = 0; // two lines would not fit its height
    }
    const best = Math.max(one, two);
    if (best < LABEL_MIN * fs) return whole; // unreadable smaller: left as written
    const rest = attrs.replace(/\s(?:font-size|y)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '').replace(/(font-size\s*:\s*)[\d.]+(px)?/i, `$1${down(best)}$2`);
    if (two > one && lines) {
      const lh = 1.15 * two; const base = (c) => r1(centered ? c : c + 0.35 * two);
      return `<text${rest} y="${base(mid - lh / 2)}" font-size="${down(two)}"><tspan x="${x}" y="${base(mid - lh / 2)}">${lines[0]}</tspan><tspan x="${x}" y="${base(mid + lh / 2)}">${lines[1]}</tspan></text>`;
    }
    return `<text${rest} y="${r1(centered ? y : mid + 0.35 * one)}" font-size="${down(one)}">${content}</text>`;
  });
  return fitted.replace(/<!--unread (\d+)-->/g, (_, k) => parked[Number(k)]);
}

// svg blocks may hold blank lines: they are lifted out before the text is split into blocks
function slideHtml(s, i, n, title) {
  const kept = [];
  const md = s.body.replace(/<(svg|table|figure|div)\b[\s\S]*<\/\1>/gi, (m) => { kept.push(m); return `\n\n<!--keep ${kept.length - 1}-->\n\n`; });
  const body = bodyHtml(md).replace(/<!--keep (\d+)-->/g, (_, k) => `<div class="pic">${clean(kept[Number(k)] ?? '')}</div>`)
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, fitLabels); // B113: a label never runs over the shape it sits in
  return `<section id="${i + 1}"><header><span>${esc(title)}</span><span>${i + 1} / ${n}</span></header><h1>${inline(s.head)}</h1>\n<main>${body}</main></section>`;
}

/** The deck as one page: every slide fills the pane, "#3" goes to the third; light and dark; nothing loaded, no script. */
export function deckHtml(deck, { accent = '#2563eb', by = '' } = {}) {
  const color = /^(#[0-9a-f]{3,8}|[a-z]+\([\d\s.,%/a-z-]+\))$/i.test(String(accent || '')) ? accent : '#2563eb';
  const source = JSON.stringify({ title: deck.title, slides: deck.slides }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(deck.title)}</title>${by ? `<meta name="author" content="${esc(by).replace(/"/g, '&quot;')}">` : ''}
<style>
:root{--ink:#16181d;--soft:#667085;--line:#e6e8ec;--paper:#fff;--accent:${color};color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--ink:#f2f3f5;--soft:#98a2b3;--line:#2b2f37;--paper:#14161a;--accent:color-mix(in oklab,${color} 55%,white)}}
*{box-sizing:border-box}
html{scroll-snap-type:y mandatory;scroll-behavior:smooth;background:var(--paper)}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
body{margin:0;color:var(--ink);font:400 clamp(16px,1.9vw,27px)/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
section{min-height:100vh;min-height:100dvh;scroll-snap-align:start;display:flex;flex-direction:column;padding:clamp(20px,4.2vw,64px) clamp(24px,7vw,112px)}
header{display:flex;justify-content:space-between;gap:24px;color:var(--soft);font-size:clamp(11px,1vw,14px)}
h1{margin:auto 0 clamp(16px,2.6vw,40px);max-width:20ch;font-weight:640;font-size:clamp(30px,5.2vw,76px);line-height:1.06;letter-spacing:-.025em;text-wrap:balance}
h1::before{content:"";display:block;width:clamp(28px,3.4vw,52px);height:4px;margin-bottom:clamp(14px,2vw,30px);border-radius:2px;background:var(--accent)}
main{margin-bottom:auto;max-width:62ch}
main:has(.pic){max-width:none}
main>:first-child{margin-top:0}
p{margin:.6em 0;color:var(--soft);text-wrap:pretty}
p b,li b{color:var(--ink);font-weight:620}
ul,ol{margin:0;padding:0;list-style:none;counter-reset:n}
li{padding:.62em 0;border-top:1px solid var(--line);color:var(--soft)}
ul li:last-of-type,ol li:last-of-type{border-bottom:1px solid var(--line)}
ol li::before{counter-increment:n;content:counter(n);display:inline-block;width:1.7em;color:var(--accent);font-weight:620}
small{display:block;margin-top:-.4em;padding-bottom:.6em;color:var(--soft)}
code{font:.92em ui-monospace,SFMono-Regular,Menlo,monospace}
table{width:100%;border-collapse:collapse}
th,td{padding:.55em .8em .55em 0;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{color:var(--ink);font-weight:620}td{color:var(--soft)}
.pic svg{display:block;width:100%;height:auto;max-height:56vh}
</style></head>
<body>
${deck.slides.map((s, i) => slideHtml(s, i, deck.slides.length, deck.title)).join('\n')}
<script type="application/json" id="deck">${source}</script>
</body></html>
`;
}
/** The walkthrough of a deck: slide by slide, with the lines its author wrote for them */
// (S20 review: a slide's heading is its step's title: "Swing five" is found by its title, B289)
export const deckSteps = (name, deck) => deck.slides.map((s, i) => ({ show: `${name}#${i + 1}`, ...(s.head ? { title: String(s.head).slice(0, 120) } : {}), ...(s.say ? { say: s.say } : {}) }));
/** What a "show" names: "x.html#3" is slide 3 of x.html */
export function slideRef(show) {
  const m = String(typeof show === 'string' ? show : '').match(/^(.+\.html?)#(\d{1,3})$/i);
  return m ? { name: m[1], slide: Number(m[2]) } : null;
}

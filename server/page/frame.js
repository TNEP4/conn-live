// Runs inside a page's frame (B99): a sandboxed document of no origin, with no network, no token and no way out but
// postMessage to the room's app. It draws the page as it is written, moves the view when an agent points (and lets go
// the moment the human moves), shows comments, and reports what the human picks. It decides nothing: every comment, every
// change of a control and every link goes through the app and the server. Plain JS, no build step.
// `calc` and `shown` are prepended by server/pages.mjs (the same code the server runs). APP: a page with its own script.
(() => {
  const $ = (s, r = document) => r.querySelector(s); const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const root = document.documentElement; const alone = window.parent === window;
  const cam = APP ? document.body : $('#cam'); const page = APP ? document.body : $('#page');
  const over = $('#over') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'over' }));
  const post = (t, m = {}) => { if (!alone) window.parent.postMessage({ conn: 1, t, ...m }, '*'); };
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const clean = (s) => s.replace(/\s+/g, ' ').trim();

  /* ---------------------------------------------------------------- drawing the page (a patch, never a reload) */
  // nothing here is trusted to run or load: the frame's policy blocks script, network and frames; these are dropped too
  const DROP = 'script,iframe,frame,object,embed,link,meta,base,portal';
  let streaming = false;
  function draw(html, live) {
    if (live) html = html.replace(/<style\b(?:(?!<\/style>)[\s\S])*$/i, '').replace(/<[^>]*$/, '').replace(/&[#\w]{0,8}$/, ''); // the tail still being written
    const next = new DOMParser().parseFromString(`<body>${html}`, 'text/html').body;
    $$(DROP, next).forEach((n) => n.remove());
    const had = page.childNodes.length > 0 && !streaming;
    const keep = had ? anchorNow() : null;
    patch(page, next, { live, had });
    streaming = live;
    $$('img[src],video[src]', page).forEach(media);
    if (keep) backTo(keep);
    controls(); measure();
  }
  function patch(a, b, o) {
    const A = [...a.childNodes]; const B = [...b.childNodes]; let i = 0;
    // a named part is matched by its name, so a section added above does not rewrite everything below it
    const named = new Map(A.filter((n) => n.dataset?.part).map((n) => [n.dataset.part, n]));
    for (const n of B) {
      let at = a.childNodes[i]; const same = n.dataset?.part && named.get(n.dataset.part);
      if (same && same !== at && same.tagName === n.tagName) { a.insertBefore(same, at || null); at = same; }
      if (!at) { mark(a.appendChild(document.adoptNode(n)), o); i += 1; continue; }
      if (at.nodeType !== n.nodeType || at.nodeName !== n.nodeName || (at.dataset?.part && n.dataset?.part && at.dataset.part !== n.dataset.part)) { a.insertBefore(mark(document.adoptNode(n), o), at); i += 1; continue; }
      if (at.nodeType === 3) { if (at.data !== n.data) { at.data = n.data; changed(a, o); } i += 1; continue; }
      if (at.nodeType === 1) {
        for (const x of [...at.attributes]) if (!n.hasAttribute(x.name) && !KEEP.has(x.name)) at.removeAttribute(x.name);
        for (const x of n.attributes) if (at.getAttribute(x.name) !== x.value && !(KEEP.has(x.name) && at.hasAttribute(x.name)) && !(x.name === 'src' && at.dataset.src === x.value)) at.setAttribute(x.name, x.value);
        patch(at, n, o);
      }
      i += 1;
    }
    while (a.childNodes.length > i) a.lastChild.remove();
  }
  const KEEP = new Set(['open', 'data-in', 'data-changed', 'data-dim', 'data-value', 'data-src', 'hidden', 'style']);
  const mark = (n, o) => { if (n.nodeType === 1 && (o.live || o.had) && n.parentNode !== page.parentNode) flash(n, o.had ? 'data-changed' : 'data-in'); return n; };
  const changed = (el, o) => { if (o.had) flash(el.nodeType === 1 ? el : el.parentElement, 'data-changed'); };
  const flash = (el, a) => { el.setAttribute(a, ''); setTimeout(() => el.removeAttribute(a), 1700); };
  // a picture is a file of the room, by name: the app hands over its bytes (this frame can fetch nothing)
  const files = new Map();
  function media(el) {
    const src = el.getAttribute('src'); if (!src || /^(data|blob):/.test(src)) return;
    el.dataset.src = src; el.removeAttribute('src');
    if (files.get(src)) el.src = files.get(src); else if (!files.has(src)) { files.set(src, null); post('need', { src }); }
  }

  /* ---------------------------------------------------------------- finding things */
  const el = (name) => { const m = /^(.+)\/(\d+)(?:-(\d+))?$/.exec(name || ''); const hit = name && $(`[data-part="${CSS.escape(name)}"]`); return hit || (m ? $(`[data-part="${CSS.escape(m[1])}"]`) : null); };
  const linesIn = (name) => { const m = /^(.+)\/(\d+)(?:-(\d+))?$/.exec(name || ''); return m && !$(`[data-part="${CSS.escape(name)}"]`) ? [Number(m[2]), Number(m[3] || m[2])] : null; };
  function textIndex(scope) {
    const w = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT); let key = ''; const at = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.parentElement.closest('style,script')) continue; const t = n.data; for (let i = 0; i < t.length; i++) if (/[\p{L}\p{N}]/u.test(t[i])) { const l = t[i].toLowerCase(); key += l; for (let k = 0; k < l.length; k++) at.push([n, i]); } }
    return { key, at };
  }
  const keyOf = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  function rangeOf({ part, quote, prefix, suffix }) {
    const scope = el(part) || page; const r = document.createRange(); const ln = !quote && linesIn(part);
    if (ln) { // lines of a code block
      const w = document.createTreeWalker(scope.matches('pre') ? scope : $('pre', scope), NodeFilter.SHOW_TEXT); let line = 1; let from = null; let to = null;
      for (let n = w.nextNode(); n; n = w.nextNode()) for (let i = 0; i < n.data.length; i++) { if (!from && line >= ln[0]) from = [n, i]; if (n.data[i] === '\n') line += 1; else if (line <= ln[1]) to = [n, i + 1]; }
      if (!from || !to) return null; r.setStart(...from); r.setEnd(...to); return r;
    }
    if (!quote) { r.selectNode(scope); return r; }
    for (const s of scope === page ? [page] : [scope, page]) {
      const ix = textIndex(s); const q = keyOf(quote); const p = keyOf(prefix); const x = keyOf(suffix); let best = -1; let score = -1;
      for (let i = q ? ix.key.indexOf(q) : -1; i >= 0; i = ix.key.indexOf(q, i + 1)) { let a = 0; while (a < p.length && ix.key[i - 1 - a] === p[p.length - 1 - a]) a++; let b = 0; while (b < x.length && ix.key[i + q.length + b] === x[b]) b++; if (a + b > score) { score = a + b; best = i; } }
      if (best >= 0) { const e = ix.at[best + q.length - 1]; r.setStart(...ix.at[best]); r.setEnd(e[0], e[1] + 1); return r; }
    }
    return null;
  }
  /** a box in the page's own coordinates, whatever the zoom */
  const boxOf = (x) => { const r = x.getBoundingClientRect(); const c = cam.getBoundingClientRect(); return { x: (r.left - c.left) / S.scale, y: (r.top - c.top) / S.scale, w: r.width / S.scale, h: r.height / S.scale }; };
  const targetBox = (name) => { const ln = linesIn(name); const r = ln ? rangeOf({ part: name }) : el(name); if (!r) return null; const b = boxOf(r); if (ln) { const p = boxOf(el(name)); return { x: p.x, w: p.w, y: b.y - 3, h: b.h + 6 }; } return b; };

  /* ---------------------------------------------------------------- the view: scroll, zoom, text size */
  // S.scale is the camera. Everything an agent asks for is one move (a tween of scale and scroll together); the human's
  // wheel, touch, key or click ends it where it stands.
  const S = { scale: 1, look: { highlight: null, zoom: null, text: 1 }, move: null };
  const scroller = () => document.scrollingElement || root;
  const set = (k, x, y) => { S.scale = k; if (!APP) cam.style.transform = k === 1 ? '' : `scale(${k})`; const s = scroller(); s.scrollLeft = x; s.scrollTop = y; };
  function stop() { if (S.move) { cancelAnimationFrame(S.move.raf); S.move = null; return true; } return false; }
  function go(k, x, y, ms = 620) {
    stop(); const s = scroller(); const from = [S.scale, s.scrollLeft, s.scrollTop]; const to = [k, Math.max(0, x), Math.max(0, y)];
    if (still.matches || document.hidden) return set(...to);
    const t0 = performance.now(); const ease = (t) => 1 - (1 - t) ** 4;
    const step = (now) => { const t = Math.min(1, (now - t0) / ms); const e = ease(t); set(...from.map((v, i) => v + (to[i] - v) * e)); if (t < 1) S.move.raf = requestAnimationFrame(step); else S.move = null; };
    S.move = { raf: requestAnimationFrame(step) };
  }
  function frameFor(name, zoomed) {
    const W = innerWidth; const H = innerHeight; const t = el(name);
    // what already fills the width cannot grow by scaling: it is set narrower first, so its words get bigger
    if (zoomed && !APP && W > 700 && /^(table|section|controls|numbers|chart|note|code)$/.test(t?.dataset.kind || '') && !linesIn(name) && tight?.n !== t) { const w = (W - 48) / 1.45; if (boxOf(t).w > w) { tight = { n: t, was: t.style.width }; t.style.width = `${w}px`; } }
    const b = targetBox(name); if (!b) return null;
    const k = zoomed && !APP ? Math.max(1, Math.min(2.4, (W - 48) / b.w, Math.max((H - 72) / b.h, (W - 48) / b.w > 1.15 ? 1.15 : 1))) : 1;
    const tall = b.h * k > H - 60;
    return [k, (b.x + b.w / 2) * k - W / 2, tall ? b.y * k - 28 : (b.y + b.h / 2) * k - H / 2];
  }
  let tight = null; const loosen = (name) => { if (tight && tight.n !== el(name)) { tight.n.style.width = tight.was; tight = null; } };
  function look(next, by, again) {
    const prev = S.look; const anew = again !== S.again; S.again = again; S.look = { ...S.look, ...next }; const { highlight, zoom, text } = S.look;
    if (text !== prev.text) { const keep = anchorNow(); root.style.setProperty('--text', text || 1); if (APP) document.body.style.zoom = text || 1; backTo(keep); measure(); }
    loosen(zoom); dim(zoom); S.by = by; spot();
    const aim = zoom !== prev.zoom || highlight !== prev.highlight || anew;
    if (!aim) return;
    // a row highlighted inside a zoomed table stays in that zoom, and comes into view if it is not
    const f = zoom ? frameFor(zoom, true) : null;
    if (f && highlight && highlight !== zoom) { const b = targetBox(highlight); if (b && (b.y + b.h) * f[0] - f[2] > innerHeight - 24) f[2] = (b.y + b.h / 2) * f[0] - innerHeight / 2; }
    if (f) return go(...f);
    if (highlight) { const t = frameFor(highlight, false); if (t) return go(...t); }
    if (prev.zoom) { const b = targetBox(prev.zoom); return go(1, 0, b ? Math.max(0, b.y + b.h / 2 - innerHeight / 2) : 0); } // back out, to where it was
  }
  function dim(name) {
    $$('[data-dim]').forEach((n) => n.removeAttribute('data-dim'));
    for (let n = el(name); n && n !== page; n = n.parentElement) for (const x of n.parentElement.children) if (x !== n && x.id !== 'over') x.setAttribute('data-dim', '');
  }
  // the human moved: the agent's move ends here, and the room hears it (its 20 second rule)
  let told = 0;
  function human(e, how) { if (!e.isTrusted) return; stop(); const now = Date.now(); if (now - told > 2500) { told = now; post('moved', { how }); } }
  addEventListener('wheel', (e) => human(e, 'scrolled'), { passive: true }); addEventListener('touchmove', (e) => human(e, 'scrolled'), { passive: true });
  addEventListener('pointerdown', (e) => human(e, 'clicked'), { passive: true, capture: true });
  addEventListener('keydown', (e) => {
    if (/^(Arrow|Page|Home|End| )/.test(e.key)) human(e, 'scrolled');
    if (e.key === 'Escape') { if (S.look.zoom) post('zoom-out'); else clear(); }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && !/^(radio|checkbox|range)$/.test(e.target.type);
    // the room's own shortcuts keep working while the page has the keyboard (a page with its own script is not believed)
    if (!APP && !typing && !e.repeat && ((e.key.toLowerCase() === 'm' && !e.metaKey && !e.ctrlKey && !e.altKey) || ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && /^[1-4jtfy.]$/i.test(e.key)))) { e.preventDefault(); post('key', { key: e.key, mod: e.metaKey || e.ctrlKey }); }
  });
  // what the reader is looking at stays put when the page changes above it, or the text grows
  const anchorNow = () => { const s = scroller(); if (s.scrollTop < 8) return null; const n = $$('[data-part]', page).find((x) => x.getBoundingClientRect().bottom > 24 && x.getBoundingClientRect().height < innerHeight); return n ? { n, name: n.dataset.part, y: n.getBoundingClientRect().top } : null; };
  const backTo = (k) => { const n = k && (k.n.isConnected ? k.n : el(k.name)); if (n) scroller().scrollTop += n.getBoundingClientRect().top - k.y; };

  /* ---------------------------------------------------------------- what is drawn over the page */
  const style = document.createElement('style');
  style.textContent = `#over{position:absolute;inset:0;pointer-events:none;z-index:2147483000}#over *{box-sizing:border-box}
.c-spot,.c-pick{position:absolute;border-radius:12px;transition:left .35s,top .35s,width .35s,height .35s}.c-spot{--c:var(--by,#D97757);box-shadow:0 0 0 2px var(--c);background:color-mix(in oklab,var(--c) 9%,transparent)}
.c-spot[data-clear]{background:none}.c-spot i{position:absolute;left:10px;top:-11px;white-space:nowrap;padding:1px 9px;border-radius:99px;font:600 12px/20px "Geist Variable",system-ui,sans-serif;color:#fff;background:color-mix(in oklab,var(--c) 88%,#000)}
.c-pick{box-shadow:0 0 0 2px color-mix(in oklab,var(--accent,#3b5bdb) 70%,transparent);transition:none}
.c-dot{position:absolute;width:24px;height:24px;border-radius:50%;pointer-events:auto;cursor:pointer;border:2px solid var(--bg,#fff);color:#fff;font:600 11px/20px "Geist Variable",system-ui,sans-serif;text-align:center;padding:0;min-height:0;transition:transform .15s}.c-dot:hover{transform:scale(1.12)}.c-dot[aria-current=true]{box-shadow:0 0 0 2px var(--accent,#3b5bdb)}
.c-add{position:absolute;width:24px;height:24px;border-radius:50%;background:var(--ink,#222);color:var(--bg,#fff);opacity:0;display:grid;place-items:center;font:400 17px/1 system-ui;transition:opacity .12s}.c-add[data-on]{opacity:.7}
[data-dim]{opacity:.13!important;transition:opacity .4s}#page *{transition:opacity .3s}[data-pulse]{box-shadow:0 0 0 3px var(--by,#D97757)!important;transition:box-shadow .2s}
::highlight(c-comment){background-color:color-mix(in oklab,#D97757 24%,transparent)}::highlight(c-highlight){background-color:color-mix(in oklab,oklch(.85 .16 95) 50%,transparent)}::highlight(c-active){background-color:color-mix(in oklab,#D97757 46%,transparent)}::highlight(c-pending){background-color:color-mix(in oklab,var(--accent,#3b5bdb) 24%,transparent)}
@media (prefers-reduced-motion:reduce){.c-spot,[data-dim],#page *{transition:none}}`;
  document.head.append(style);
  const layer = { spot: null, pick: null, add: null, dots: [] };
  const place = (n, b, pad = 0) => Object.assign(n.style, { left: `${b.x - pad}px`, top: `${b.y - pad}px`, width: `${b.w + 2 * pad}px`, height: `${b.h + 2 * pad}px` });
  const node = (cls, html = '') => { const n = document.createElement(cls === 'c-dot' ? 'button' : 'div'); n.className = cls; n.innerHTML = html; over.append(n); return n; };
  function spot() {
    const name = S.look.highlight; const b = name && name !== S.look.zoom ? targetBox(name) : null;
    if (!b) { layer.spot?.remove(); layer.spot = null; return; }
    layer.spot ||= node('c-spot', '<i></i>'); const s = layer.spot; s.firstChild.style.left = ''; S.tag = null; if (S.by?.color) s.style.setProperty('--c', S.by.color); s.firstChild.textContent = S.by?.name || ''; s.firstChild.hidden = !S.by?.name;
    s.toggleAttribute('data-clear', /^(image|video|card|chart)$/.test(el(name)?.dataset.kind || ''));
    const t = el(name); const pad = linesIn(name) ? 3 : t?.matches('article,.card,aside,pre,fieldset') ? 0 : t?.matches('tr,td,th') ? 1 : 7; place(s, b, pad);
    // the name goes where it hides no words: along the top edge, else the bottom one, beside the part, or in an empty
    // corner of it; if there is no room for the name, its initial; if not even that, the ring says enough
    const tag = s.firstChild; if (tag.hidden) return; const B = { x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad }; const full = tag.textContent;
    for (const label of [full, full.slice(0, 1)]) { tag.textContent = label; const at = room(B, tag.offsetWidth, tag.offsetHeight); if (at) { tag.style.left = `${at.x - B.x}px`; tag.style.top = `${at.y - B.y}px`; S.tag = { ...at, w: tag.offsetWidth, h: tag.offsetHeight }; return; } }
    tag.hidden = true; S.tag = null;
  }
  /** where the words (and pictures' own edges) are, around a box: rectangles in the page's coordinates */
  function wordsNear(B, m = 34) {
    const c = cam.getBoundingClientRect(); const k = S.scale; const hits = (q) => (q.bottom - c.top) / k > B.y - m && (q.top - c.top) / k < B.y + B.h + m && q.width > 0; const out = []; const g = document.createRange();
    const w = document.createTreeWalker(page, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, (n) => (n.nodeType === 3 ? (n.data.trim() ? 1 : 3) : /^(STYLE|SCRIPT)$/.test(n.tagName) ? 2 : hits(n.getBoundingClientRect()) ? (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(n.tagName) ? 1 : 3) : 2));
    for (let n = w.nextNode(); n && out.length < 600; n = w.nextNode()) { let l; if (n.nodeType === 3) { g.selectNodeContents(n); l = g.getClientRects(); } else l = [n.getBoundingClientRect()]; for (const q of l) if (hits(q)) out.push({ x: (q.left - c.left) / k, y: (q.top - c.top) / k, w: q.width / k, h: q.height / k }); }
    return out;
  }
  /** a free place of w by h at a box, best first, or null */
  function room(B, w, h, first = []) {
    const busy = wordsNear(B, h + 14); const W = cam.offsetWidth; const at = [...first];
    const along = (y) => { for (let x = B.x + 10; x + w <= B.x + B.w - 6; x += 12) at.push({ x, y }); };
    along(B.y - h / 2); along(B.y + B.h - h / 2); along(B.y - h - 1); along(B.y + B.h + 1);
    at.push({ x: B.x + B.w + 4, y: B.y + (B.h - h) / 2 }, { x: B.x - w - 4, y: B.y + (B.h - h) / 2 }); for (let x = B.x + B.w - w - 6; x > B.x; x -= 12) at.push({ x, y: B.y + (B.h - h) / 2 }, { x, y: B.y + 4 });
    return at.find((p) => p.x >= 2 && p.x + w <= W - 2 && p.y >= 0 && !busy.some((q) => Math.min(p.x + w, q.x + q.w) - Math.max(p.x, q.x) > 1 && Math.min(p.y + h, q.y + q.h) - Math.max(p.y, q.y) > 2)) || null;
  }
  let marks = []; let active = null;
  const HL = 'highlights' in CSS;
  function drawMarks() {
    layer.dots.forEach((d) => d.remove()); layer.dots = []; const paint = { 'c-comment': [], 'c-highlight': [], 'c-active': [] }; const order = []; const used = [];
    for (const m of marks) {
      const r = rangeOf(m); if (!r) continue; const b = m.quote || linesIn(m.part) ? boxOf(r) : boxOf(el(m.part)); if (!b.w && !b.h) continue;
      if (m.quote || linesIn(m.part)) paint[m.id === active ? 'c-active' : m.kind === 'highlight' ? 'c-highlight' : 'c-comment'].push(r);
      const edge = boxOf(el(m.part)?.closest('article,.card,td,tr,figure,table,aside,pre,li,fieldset') || page); const pb = boxOf(page);
      const own = el(m.part); let x = m.quote && edge.w === pb.w ? (own ? boxOf(own).x + boxOf(own).w : pb.x + pb.w) + 6 : edge.x + edge.w - 12; x = Math.min(x, cam.offsetWidth - 26); let y = b.y - (m.quote ? 2 : 10);
      const free = room(m.quote ? { x: edge.x, y: b.y, w: edge.w, h: b.h } : edge, 24, 24, [{ x, y }, { x: edge.x + edge.w + 3, y: b.y - 2 }]); if (free) { x = free.x; y = free.y; } // never on the words
      if (S.tag && Math.abs(S.tag.x + S.tag.w / 2 - x - 12) < S.tag.w / 2 + 12 && Math.abs(S.tag.y + S.tag.h / 2 - y - 12) < S.tag.h / 2 + 12) x = Math.min(S.tag.x + S.tag.w + 4, cam.offsetWidth - 26);
      while (used.some((u) => Math.abs(u[0] - x) < 22 && Math.abs(u[1] - y) < 22)) y += 24; used.push([x, y]); order.push([b.y, m.id]);
      const d = node('c-dot'); d.textContent = m.who.initial; d.title = `${m.who.name}: ${m.text || 'highlight'}`; d.setAttribute('aria-label', `Comment by ${m.who.name}`); if (m.id === active) d.setAttribute('aria-current', 'true'); Object.assign(d.style, { left: `${x}px`, top: `${y}px`, background: m.who.color });
      d.addEventListener('pointerdown', (e) => e.stopPropagation()); d.addEventListener('click', (e) => { e.stopPropagation(); post('mark', { id: m.id }); }); layer.dots.push(d);
    }
    if (HL) for (const [k, v] of Object.entries(paint)) v.length ? CSS.highlights.set(k, new Highlight(...v)) : CSS.highlights.delete(k);
    post('order', { ids: order.sort((a, b) => a[0] - b[0]).map((o) => o[1]) });
  }
  let raf = 0; const measure = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { spot(); drawMarks(); if (picked) place(layer.pick, targetBox(picked) || { x: 0, y: 0, w: 0, h: 0 }, 5); }); };
  new ResizeObserver(measure).observe(page); document.fonts?.ready.then(measure); addEventListener('load', measure, true); addEventListener('toggle', measure, true);

  /* ---------------------------------------------------------------- what the human picks */
  let canPick = false; let picked = null;
  const SMALL = /^(card|step|note|title|number|fold|bar)$/; const CONTROL = 'a,button,input,select,textarea,label,summary,video,output';
  function chainAt(t, e) {
    const chain = []; let n = t.closest?.('[data-part]');
    const pre = t.closest?.('pre'); const c = pre?.closest('[data-kind="code"]');
    if (c && e && document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(e.clientX, e.clientY); if (r && pre.contains(r.startContainer)) { const h = document.createRange(); h.setStart(pre, 0); h.setEnd(r.startContainer, r.startOffset); const line = h.toString().replace(/^\n/, '').split('\n').length; chain.push({ part: `${c.dataset.part}/${line}`, kind: 'lines' }); } }
    for (; n; n = n.parentElement?.closest('[data-part]')) chain.push({ part: n.dataset.part, kind: n.dataset.kind });
    // a click on the words of a card means the card
    if (/^(text|heading|item)$/.test(chain[0]?.kind) && SMALL.test(chain[1]?.kind)) chain.push(chain.shift()), chain.sort((a, b) => depth(b.part) - depth(a.part)), chain.splice(0, 1);
    return chain;
  }
  const depth = (p) => { let d = 0; for (let n = el(p); n; n = n.parentElement) d++; return d; };
  const rectOf = (r) => { const b = r.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; };
  function pick(chain) { picked = chain[0].part; layer.pick ||= node('c-pick'); layer.pick.hidden = false; place(layer.pick, targetBox(picked), 5); const ln = linesIn(picked); post('pick', { chain, rect: rectOf(ln ? rangeOf({ part: picked }) : el(picked)) }); }
  function clear() { if (picked || HL) { picked = null; if (layer.pick) { layer.pick.remove(); layer.pick = null; } if (HL) CSS.highlights.delete('c-pending'); } post('clear'); }
  function selected() {
    const s = getSelection(); if (!s || s.isCollapsed || !s.rangeCount) return false; const r = s.getRangeAt(0); const quote = clean(r.toString()); if (quote.length < 2 || !page.contains(r.commonAncestorContainer)) return false;
    const b = document.createRange(); b.setStart(page, 0); b.setEnd(r.startContainer, r.startOffset); const a = document.createRange(); a.setStart(r.endContainer, r.endOffset); a.setEnd(page, page.childNodes.length);
    const at = (r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement).closest('[data-part]');
    if (HL) CSS.highlights.set('c-pending', new Highlight(r.cloneRange())); if (layer.pick) { layer.pick.remove(); layer.pick = null; picked = null; }
    post('select', { quote: quote.slice(0, 1900), prefix: b.toString().replace(/\s+/g, ' ').slice(-32), suffix: a.toString().replace(/\s+/g, ' ').slice(0, 32), part: at?.dataset.part || null, rect: rectOf(r) }); return true;
  }
  let selTimer;
  addEventListener('pointerup', () => canPick && setTimeout(selected, 0));
  document.addEventListener('selectionchange', () => { clearTimeout(selTimer); if (canPick && matchMedia('(pointer: coarse)').matches) selTimer = setTimeout(selected, 350); });
  document.addEventListener('click', (e) => {
    // every kind of link: in the text, in a drawing (SVG), on an area of a picture
    const a = e.target.closest?.('a,area'); const h = a && (a.getAttribute('href') ?? a.getAttributeNS('http://www.w3.org/1999/xlink', 'href') ?? a.getAttribute('xlink:href'));
    if (a && h !== null) { if (alone && !APP && e.isTrusted && /^https?:/i.test(h)) return; e.preventDefault(); const t = h.startsWith('#') && (el(h.slice(1)) || document.getElementById(h.slice(1))); if (t) { const b = boxOf(t); go(S.scale, scroller().scrollLeft, b.y * S.scale - 24); } else post('open', { href: h, text: clean(a.textContent).slice(0, 120) }); return; }
    const b = e.isTrusted ? e.target.closest?.('button') : null; if (b && APP) setTimeout(() => post('state', { state: report() }), 120); else if (b?.dataset.set) use(b.name || b.id, null); // a press is a person's: what an agent presses comes back as values
    if (!canPick || !e.isTrusted || e.target.closest?.(CONTROL) || e.target.closest?.('#over')) return;
    if (!getSelection().isCollapsed) return;
    const chain = chainAt(e.target, e); if (!chain.length || chain[0].part === picked) return clear(); pick(chain);
  });
  addEventListener('submit', (e) => e.preventDefault(), true);
  // a quiet plus beside the block under the pointer: anything here can be commented on
  let hoverAt = null;
  addEventListener('pointermove', (e) => {
    if (!canPick || e.pointerType !== 'mouse' || S.move) return; const c = chainAt(e.target, null)[0]; const name = c && c.kind !== 'section' ? c.part : null; if (name === hoverAt) return; hoverAt = name; const b = name && targetBox(name);
    if (!b) { layer.add?.removeAttribute('data-on'); return; } layer.add ||= node('c-add', '+'); const pb = boxOf(page); Object.assign(layer.add.style, { left: `${Math.min(b.x + b.w + 8, pb.x + pb.w - 28, cam.offsetWidth - 28)}px`, top: `${b.y}px` }); layer.add.setAttribute('data-on', '');
  });
  root.addEventListener('pointerleave', () => { hoverAt = null; layer.add?.removeAttribute('data-on'); });

  /* ---------------------------------------------------------------- the page's controls */
  // The room holds the values; a change here is a request to it. Agents use the same names through artifact.use.
  const V = {}; const fields = (name) => $$(`[name="${CSS.escape(name)}"],#${CSS.escape(name)}`, page).filter((n) => n.matches('input,select,textarea,button'));
  const read = (n) => (n.type === 'radio' ? $(`input[name="${CSS.escape(n.name)}"]:checked`, page)?.value ?? '' : n.type === 'checkbox' ? (n.checked ? 'on' : 'off') : n.value);
  const names = () => [...new Set($$('input,select,textarea', page).map((n) => n.name || n.id).filter(Boolean))];
  function controls() { for (const n of names()) if (!(n in V)) V[n] = read(fields(n)[0]); else write(n, V[n]); $$('details[data-part]', page).forEach((d) => { const k = d.dataset.part; if (k in V) d.open = V[k] === 'open'; else V[k] = d.open ? 'open' : 'closed'; }); work(); }
  function write(name, v, loud) {
    const d = el(name); if (d?.matches('details')) { d.open = v === 'open'; return d; }
    let hit = null;
    for (const n of fields(name)) { if (n.matches('button')) { if (loud && APP) n.click(); hit = n; continue; } if (n.type === 'radio') { const on = n.value === String(v); if (n.checked !== on) n.checked = on; if (on) hit = n.closest('label') || n; } else if (n.type === 'checkbox') { n.checked = v === 'on'; hit = n.closest('label') || n; } else { if (n.value !== String(v)) n.value = v; hit = n; } if (loud && APP) for (const t of ['input', 'change']) n.dispatchEvent(new Event(t, { bubbles: true })); }
    return hit;
  }
  /** the figures the page works out, and what shows only for some choices: data-calc, data-when="plan=annual" */
  function work() {
    if (!APP) {
      const vars = { ...V };
      for (const o of $$('output[data-calc]', page)) { const n = calc(o.dataset.calc, vars); if (n !== null && (o.name || o.id)) vars[o.name || o.id] = n; const s = shown(n, o.dataset.unit); if (o.textContent !== s) o.textContent = s; }
      for (const n of $$('[data-when]', page)) { const [k, v] = n.dataset.when.split('=').map((x) => x.trim()); n.hidden = !(v || '').split('|').includes(String(vars[k] ?? '')); }
      for (const n of $$('input[type=range]', page)) { const l = n.closest('label'); if (l) l.dataset.value = `${n.dataset.unit && /^[$€£]/.test(n.dataset.unit) ? n.dataset.unit : ''}${Number(n.value).toLocaleString('en-US')}${n.dataset.unit && !/^[$€£]/.test(n.dataset.unit) ? n.dataset.unit : ''}`; }
    }
    measure();
  }
  const report = () => { const st = {}; for (const n of names()) st[n] = read(fields(n)[0]); for (const d of $$('details[data-part]', page)) st[d.dataset.part] = d.open ? 'open' : 'closed'; for (const o of $$('output', page)) if (o.name || o.id) st[o.name || o.id] = clean(o.textContent); return st; };
  let useTimer; const waiting = {};
  function use(name, value) {
    if (APP) { V[name] = value; clearTimeout(useTimer); useTimer = setTimeout(() => post('state', { state: report() }), 160); return; } // its own script decides what that means: the page says what it shows
    const set = value === null ? Object.fromEntries((fields(name)[0]?.dataset.set || '').split(/[;,]/).map((x) => x.split('=').map((y) => y.trim())).filter((x) => x.length === 2)) : { [name]: value };
    Object.assign(V, set); if (value === null) for (const [k, v] of Object.entries(set)) write(k, v); work();
    waiting[name] = value; clearTimeout(useTimer); useTimer = setTimeout(() => { for (const [k, v] of Object.entries(waiting)) { post('use', { control: k, ...(v === null ? {} : { value: String(v) }) }); delete waiting[k]; } }, 160);
  }
  page.addEventListener('input', (e) => { const n = e.target; if (e.isTrusted && (n.name || n.id) && n.matches('input,select,textarea')) use(n.name || n.id, read(n)); });
  addEventListener('toggle', (e) => { const d = e.target; if (!d.matches?.('details[data-part]')) return; const v = d.open ? 'open' : 'closed'; if (d.dataset.part in V && V[d.dataset.part] !== v) use(d.dataset.part, v); }, true); // the values are set before the page is, so only his own click differs
  function state(next, by, control) {
    for (const [k, v] of Object.entries(next)) { if (k in waiting) continue; const is = el(k)?.matches('details') ? V[k] : fields(k).length && !fields(k)[0].matches('button') ? read(fields(k)[0]) : V[k]; if (String(is) !== String(v) || k === control) { V[k] = v; write(k, v, true); } } work();
    if (control && by) { const hit = el(control)?.matches('details') ? el(control) : fields(control).find((n) => n.type !== 'radio' || n.checked); const t = hit?.closest?.('label') || hit; if (t) { t.style.setProperty('--by', by.color); t.setAttribute('data-pulse', ''); setTimeout(() => t.removeAttribute('data-pulse'), 1100); const r = t.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) { const b = boxOf(t); go(S.scale, scroller().scrollLeft, (b.y + b.h / 2) * S.scale - innerHeight / 2); } } }
    if (APP) setTimeout(() => post('state', { state: report() }), 120);
  }

  /* ---------------------------------------------------------------- the app's messages */
  addEventListener('message', (e) => {
    if (e.source !== window.parent || alone) return; const m = e.data || {};
    if (m.t === 'page') { if (m.state) Object.assign(V, m.state); draw(m.html, !!m.streaming); if (m.paint) requestAnimationFrame(() => post('drawn', { paint: m.paint })); }
    else if (m.t === 'theme') root.dataset.theme = m.dark ? 'dark' : 'light';
    else if (m.t === 'look') look({ highlight: m.highlight || null, zoom: m.zoom || null, text: m.text || 1 }, m.by, m.again);
    else if (m.t === 'marks') { marks = m.items; if (m.active !== active) { active = m.active; const a = marks.find((x) => x.id === active); const r = a && m.follow && rangeOf(a); if (r) { const b = boxOf(a.quote ? r : el(a.part)); go(S.scale, scroller().scrollLeft, (b.y + Math.min(b.h, innerHeight * 0.6) / 2) * S.scale - innerHeight / 2); } } measure(); }
    else if (m.t === 'state') { const go_ = () => state(m.state || {}, m.by, m.control); if (APP && document.readyState !== 'complete') addEventListener('load', () => setTimeout(go_), { once: true }); else go_(); } // a page's own script is listening by then
    else if (m.t === 'file') { files.set(m.src, URL.createObjectURL(m.blob)); $$(`[data-src="${CSS.escape(m.src)}"]`, page).forEach((n) => { n.src = files.get(m.src); }); }
    else if (m.t === 'clear') { if (layer.pick) { layer.pick.remove(); layer.pick = null; } picked = null; getSelection()?.removeAllRanges(); if (HL) CSS.highlights.delete('c-pending'); }
    else if (m.t === 'can') canPick = !!m.pick;
    else if (m.t === 'pick' && el(m.part)) pick(chainAt(el(m.part), null).filter((c, i, l) => i >= l.findIndex((x) => x.part === m.part)));
  });
  if (alone) { const d = matchMedia('(prefers-color-scheme: dark)'); const t = () => { root.dataset.theme = d.matches ? 'dark' : 'light'; }; d.addEventListener('change', t); if (!APP) t(); }
  if (alone && $('#alone')) { const a = JSON.parse($('#alone').textContent); Object.assign(V, a.state); draw(a.html, false); }
  controls(); post('ready', { app: APP });
})();

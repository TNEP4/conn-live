// Pages (B99): an .html artifact the room knows from the inside. An agent writes plain
// HTML (no <html>, no styles); the room gives it the house look (server/page/house.css), a sandboxed frame
// (server/page/frame.js), a stable name for every part and the state of its controls. A complete document
// (<!doctype html>, or anything with a <script>) keeps its own look and its own script, in the same cage.
//
// The file is never rewritten. What the room worked out sits beside it, in artifacts/.pages/<name>.json:
//   { version, memory (the parts' names, server/page-parts.mjs), state { control: value } }
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { APP_DIST } from './config.mjs';
import { err } from './store.mjs';
import { readPage, annotate, resolveAnchor, findPart, partOf, linesOf, partAround, within, checkValue, stateOf, calc, shown, textOf, parse } from './page-parts.mjs';

export const isPage = (name) => /\.html?$/i.test(String(name || ''));
/** a page with a script or a whole document of its own: its own look, its script runs (caged), its figures are its own */
export function isApp(html) {
  const src = String(html); let out = ''; let i = 0; // comments go first, one pass
  for (;;) { const a = src.indexOf('<!--', i); if (a < 0) { out += src.slice(i); break; } out += `${src.slice(i, a)} `; const b = src.indexOf('-->', a + 4); if (b < 0) break; i = b + 3; }
  return /<!doctype\b|<html[\s>]|<script[\s>/]/i.test(out);
}
export function pageTitle(html) {
  for (const tag of ['h1', 'title']) {
    const a = new RegExp(`<${tag}(?:\\s[^<>]*)?>`, 'i').exec(html); if (!a) continue;
    const from = a.index + a[0].length; const n = html.slice(from, from + 2000).search(new RegExp(`</${tag}`, 'i')); if (n < 0) continue;
    const t = textOf(parse(html.slice(from, from + n))).replace(/\s+/g, ' ').trim(); if (t) return t.slice(0, 120);
  }
  return null;
}
export const PAGE_MAX = 1024 * 1024; // how much of a page is read for its parts, and how long one being written may get; the file itself is always kept whole
const HERE = path.join(import.meta.dirname, 'page');
const IDLE_MS = 3 * 60_000; // a page left half written is kept as it stands after this long

export function createPages(ctx) {
  const { store, bus } = ctx;
  const side = (name) => `artifacts/.pages/${name}.json`;
  const last = new Map(); // name -> the current version, read
  const turnOf = (name, fn) => store.serial(side(name), fn);

  // html is always the whole file. Only its first PAGE_MAX characters are read for parts; a part that reaches that line is
  // marked `cut`: where it ends is not known, so it is never edited (Codex review, 11)
  const partsOf = (html, memory) => { const page = readPage(html.length > PAGE_MAX ? html.slice(0, PAGE_MAX) : html, memory); if (html.length > PAGE_MAX) for (const p of page.parts) if (p.end >= PAGE_MAX) p.cut = true; return page; };
  /** The current version, read: its parts, controls and state. Names are settled here, once per version, in order. */
  const read = (name) => turnOf(name, async () => {
    const v = await ctx.artifacts.readVersion(name); const c = last.get(name);
    if (c?.version === v.version) return c;
    const html = v.bytes.toString('utf8');
    const was = c ? { version: c.version, memory: c.memory, state: c.state } : await store.readJson(side(name)).catch(() => null);
    const page = { name, version: v.version, by: v.by, html, app: isApp(html), ...partsOf(html, was?.memory || null) };
    page.state = {};
    for (const [k, val] of Object.entries(was?.state || {})) { const ctl = page.controls.find((x) => x.name === k); if (!ctl && !(page.app && page.outputs.some((o) => o.name === k))) continue; try { page.state[k] = ctl ? checkValue(ctl, val) : val; } catch { /* no longer a value it takes */ } }
    last.set(name, page);
    if (was?.version !== v.version) await save(page);
    return page;
  });
  const save = (p) => store.write(side(p.name), `${JSON.stringify({ version: p.version, memory: p.memory, state: p.state })}\n`, { held: true });
  /** an older version, with the names it has today (nothing is stored) */
  async function readOld(name, version) {
    const cur = await read(name); if (!version || version === cur.version) return cur;
    const v = await ctx.artifacts.readVersion(name, version); const html = v.bytes.toString('utf8');
    return { name, version, by: v.by, html, app: isApp(html), state: {}, ...partsOf(html, cur.memory) };
  }
  // names follow the page version by version, even when nobody looks in between
  bus.tap((type, p) => { const a = p?.artifact; if (type === 'artifact' && a && isPage(a.id) && a.version > 0 && !a.writing) read(a.id).catch(() => {}); if (type === 'artifact-removed') last.delete(p.id); });

  const need = (page, ref) => {
    const p = findPart(page, ref); if (p) return p;
    const q = { quote: String(ref) }; const around = String(ref).length > 8 ? partAround(page, q) : null; if (around) return around;
    const names = page.parts.filter((x) => !x.name.includes('/')).map((x) => x.name);
    throw err(404, `no part "${ref}" in ${page.name}. Its parts: ${names.slice(0, 40).join(', ') || 'none'}`);
  };

  /** "Bring the view to": a highlight, a zoom and a text size in words -> the fields view.change takes. */
  async function aim(name, { highlight, zoom, text }, now) {
    const out = {}; const page = highlight ? await read(name) : null;
    if (highlight !== undefined) out.highlight = highlight ? need(page, highlight).name : null;
    if (zoom === true) { out.zoom = out.highlight || now.highlight; if (!out.zoom) throw err(400, 'zoom into what? pass highlight with the name of a part'); } else if (zoom === false) out.zoom = null;
    if (zoom === undefined && out.highlight && now.zoom && !within(page, out.highlight, now.zoom)) out.zoom = null; // pointing elsewhere leaves the zoom
    if (text !== undefined) { const t = now.text || 1; const n = text === 'bigger' ? t * 1.2 : text === 'smaller' ? t / 1.2 : 1; out.text = Math.round(Math.min(2, Math.max(0.8, n)) * 100) / 100; }
    return out;
  }

  // ---------- controls ----------
  const waiters = new Set(); const touched = new Map(); // name -> when the human last used a control there
  // The human's veto here is about this page's controls alone: asking to see something else does not lift it (Codex
  // review, 16). It is checked and the value written in one turn, so his change and an agent's never cross.
  async function use(name, control, value, by) {
    const human = by === ctx.humanId; await read(name);
    const done = await turnOf(name, async () => {
      const page = last.get(name);
      if (human && page.app) throw err(400, `${name} runs its own script: what is changed in it is reported by the page (artifact.report), not set in ${ctx.names.human}'s name`);
      const c = page.controls.find((x) => x.name === control) || page.controls.find((x) => x.name.toLowerCase() === String(control).toLowerCase() || x.label.toLowerCase() === String(control).toLowerCase());
      if (!c) throw err(404, `no control "${control}" in ${name}. ${page.controls.length ? `Its controls: ${page.controls.map((x) => `${x.name} (${x.kind})`).join(', ')}` : 'It has none'}`);
      // the human's hand is on the controls: theirs wins, as with the view
      if (!human && ctx.now() - (touched.get(name) ?? -Infinity) < 20_000) return { page, c, veto: true };
      const v = checkValue({ ...c, value: page.state[c.name] ?? c.value }, value);
      if (c.kind === 'button' && !c.set && !page.app) throw err(400, `${c.name} does nothing: give it data-set="control=value"`);
      const sets = {}; for (const [k, x] of Object.entries(c.kind === 'button' ? c.set || {} : { [c.name]: v })) { const t = page.controls.find((y) => y.name === k && y.kind !== 'button'); if (t) sets[k] = checkValue(t, x); }
      Object.assign(page.state, sets); await save(page);
      if (human) touched.set(name, ctx.now());
      return { page, c, v };
    });
    const { page, c, v } = done;
    if (done.veto) return { applied: false, control: c.name, state: stateOf(page, page.state), note: `Not applied: ${ctx.names.human} used this page's controls in the last 20 s. Say what you suggest, or wait.` };
    const heard = page.app && bus.clients.size ? new Promise((r) => { const w = { name, r, t: setTimeout(() => { waiters.delete(w); r(null); }, 1500) }; waiters.add(w); }) : null;
    bus.push('page-state', { name, state: { ...page.state, ...(c.kind === 'button' ? { [c.name]: 'pressed' } : {}) }, control: c.name, by });
    const said = heard ? await heard : null;
    const state = stateOf(page, page.state);
    bus.emit(by, 'PAGE', `${ctx.nameOf(by)} ${c.kind === 'button' ? `pressed ${c.label}` : `set ${c.name} to ${v}`} in ${name}`, { data: { name, control: c.name, value: v, state } });
    return { applied: true, control: c.name, value: v, state, ...(page.app && !said ? { note: 'nobody has the page on screen, so what its own script worked out is not known yet' } : {}) };
  }
  /**
   * What a page with its own script shows now, as the app that has it on screen heard it. It is the page's word: it is never
   * written down as the human's (Codex review, 4), and only names the page declares, with values they take, are kept.
   * It never starts his 20 seconds: `used` does, which the app calls from what it saw itself (app/src/lib/frame-input.ts).
   */
  const used = (name, ago = 0) => touched.set(name, Math.max(touched.get(name) ?? -Infinity, ctx.now() - ago));
  async function report(name, state) {
    await read(name); const was = [...waiters].filter((w) => w.name === name);
    const { page, changed } = await turnOf(name, async () => {
      const p = last.get(name); const diff = {}; if (!p.app) return { page: p, changed: diff };
      for (const [k, v] of Object.entries(state || {}).slice(0, 200)) {
        const c = p.controls.find((x) => x.name === k && x.kind !== 'button'); if (!c && !p.outputs.some((o) => o.name === k)) continue;
        let x = String(v).slice(0, 500); if (c) { try { x = checkValue(c, x); } catch { continue; } }
        if (String(p.state[k] ?? c?.value ?? '') !== String(x)) diff[k] = x;
      }
      if (Object.keys(diff).length) { Object.assign(p.state, diff); await save(p); }
      return { page: p, changed: diff };
    });
    for (const w of was) { clearTimeout(w.t); waiters.delete(w); w.r(true); }
    if (ctx.now() - (touched.get(name) ?? -Infinity) < 20_000 && !was.length && Object.keys(changed).length) bus.emit('system', 'PAGE', `${name} now shows ${Object.entries(changed).slice(0, 6).map(([k, v]) => `${k} ${v}`).join(', ')}`, { data: { name, changed, page: true } });
    if (page.controls.some((c) => c.name in changed)) bus.push('page-state', { name, state: Object.fromEntries(page.controls.filter((c) => c.name in page.state).map((c) => [c.name, page.state[c.name]])) }); // his other screens
    return { ok: true };
  }

  // ---------- a page while it is being written ----------
  // It starts from a version (`base`, 0 for a new page) and is written as the next one only if that is still the current
  // one. If someone changed the page meanwhile, theirs stays and this one is kept beside it; nothing written is dropped.
  const drafts = new Map(); // name -> { by, text, sent, timer, idle, base, over?: someone else wrote a newer version, full?: too long to go on }
  const flush = (name) => { const d = drafts.get(name); if (!d) return; clearTimeout(d.timer); d.timer = null; if (!d.over && d.sent < d.text.length) { bus.push('page', { name, by: d.by, at: d.sent, text: d.text.slice(d.sent) }); d.sent = d.text.length; } };
  bus.tap((type, p) => { const a = type === 'artifact' ? p?.artifact : null; const d = a && drafts.get(a.id); if (d && a.version > d.base && !a.writing) d.over = true; });
  /** add to a page being written (starting it): it shows on the stage as it grows, and becomes a version when finished */
  function append(name, html, by, { base } = {}) {
    let d = drafts.get(name);
    if (d && d.by !== by) throw err(409, `${ctx.nameOf(d.by)} is writing ${name} right now`);
    if (!d) {
      ctx.leases?.check(`artifacts/${name}`, by); const cur = ctx.artifacts.find(name); const now = cur?.id === name ? cur : null;
      if (base === undefined && now?.version && now.writer === ctx.humanId) throw err(409, `${name} v${now.version} was written by the human: read it (artifact.read), then append with base_version ${now.version}, or use another name`);
      if (base !== undefined && base !== (now?.version || 0)) throw err(409, `${name} is at version ${now?.version || 0}, you started from version ${base}`);
      d = { by, text: '', sent: 0, base: now?.version || 0 }; drafts.set(name, d); ctx.artifacts.writing(name, by, true);
    }
    if (d.text.length + html.length > PAGE_MAX) { d.full = true; throw err(413, 'a page is written live up to 1 MB; write a longer one whole, with artifact.write'); }
    d.text += html; wait(name, d);
    if (!d.sent) flush(name); else d.timer ||= setTimeout(() => flush(name), 90);
    return { name, written: d.text.length };
  }
  const wait = (name, d) => { clearTimeout(d.idle); d.idle = setTimeout(() => unfinished(name).catch(() => {}), IDLE_MS); d.idle.unref?.(); };
  const close = (name) => { const d = drafts.get(name); if (!d) return; clearTimeout(d.timer); clearTimeout(d.idle); drafts.delete(name); ctx.artifacts.writing(name, d.by, false); };
  /** beside the page it was meant for: plan.html -> plan-neon.html */
  async function beside(name, html, by, reason) {
    const stem = name.replace(/\.html?$/i, ''); let n = `${stem}-${by}.html`;
    for (let i = 2; ctx.artifacts.find(n)?.id === n || await store.stat(`artifacts/${n}`); i++) n = `${stem}-${by}-${i}.html`;
    const art = await ctx.artifacts.write(n, html, by, { base: 0, reason });
    bus.emit(by, 'PAGE', `${name} changed while ${ctx.nameOf(by)} was writing it: theirs stays, this one is ${n}`, { data: { name, beside: n } });
    return { ...art, beside: name };
  }
  /** the page is written: the next version of what it started from, or a page beside it -> the artifact (beside: the name it was meant for) */
  async function finish(name, by, { reason, text } = {}) {
    const d = drafts.get(name); if (!d) throw err(404, `${name} is not being written`);
    if (d.full && text === undefined) return unfinished(name);
    flush(name); clearTimeout(d.idle); const html = text ?? d.text; let art;
    try { art = await ctx.artifacts.write(name, html, by, { reason, base: d.base }); } catch (e) {
      if (![409, 423].includes(e.status)) { wait(name, d); throw e; } // the disk, say: the draft is still here to try again
      try { art = await beside(name, html, by, reason); } catch (e2) { wait(name, d); throw e2; }
    }
    close(name); return art;
  }
  /** its writer stopped before the end (or went silent, or the room closes): what is there is kept, and says so. Never over a finished page. */
  async function unfinished(name) {
    const d = drafts.get(name); if (!d) return null;
    const html = `${d.text.replace(/<[^<>]*$/, '').trimEnd()}\n<aside class="warn"><h3>Unfinished</h3><p>${ctx.nameOf(d.by)} stopped before the end of this page.</p></aside>\n`; const why = 'stopped before the end'; let art;
    try { art = d.base || d.over ? await beside(name, html, d.by, why) : await ctx.artifacts.write(name, html, d.by, { base: 0, reason: why }); } catch (e) { if (e.status !== 409) { bus.emit('system', 'ERROR', `${name}: ${e.message}`); wait(name, d); throw e; } art = await beside(name, html, d.by, why); }
    close(name); return art;
  }

  // an engine's answer as it is typed (jobs.mjs): what follows ---PAGE--- goes to the stage at once. The page gets its
  // name from its <h1>, so it waits for that line; `named` picks a free file name and `show` brings it on screen.
  // `own`: the page it revises, { id, version } when the engine started; its answer is written over that version only.
  function listen({ by, named, show, own = null }) {
    let all = ''; let at = -1; let name = null; let sent = 0; let shut = false; let chain = Promise.resolve();
    const push = async (end) => {
      if (at < 0) { const m = /^[ \t]*---PAGE---[ \t]*\n/m.exec(all); if (!m) return; at = m.index + m[0].length; }
      const html = bodyOf(all.slice(at), !end);
      if (!name) { const title = pageTitle(html); if (!title && html.length < 600 && !end) return; const n = await named(title); append(n, html, by, own?.id === n ? { base: own.version } : {}); name = n; sent = html.length; await show?.(name); return; }
      if (html.length > sent) { append(name, html.slice(sent), by); sent = html.length; }
    };
    const step = (end) => { chain = chain.then(() => push(end)).catch((e) => { shut = true; bus.emit('system', 'ERROR', `page: ${e.message}`); }); return chain; };
    // a page ends with the message it is in: an engine may look something up and write again after it
    return { text: (t) => { if (shut) return chain; all += t; return step(false); }, stop: () => { if (/^[ \t]*---PAGE---[ \t]*\n/m.test(all)) shut = true; else all += '\n'; }, end: async () => { await step(true); return name; }, 
      own, fail: async () => { shut = true; await chain; return name && drafts.has(name) ? unfinished(name).catch(() => null) : null; } };
  }

  // ---------- what the browser loads ----------
  const font = () => { for (const [k, re] of [['Geist Variable', /^geist-latin-wght-normal.*\.woff2$/], ['Geist Mono Variable', /^geist-mono-latin-wght-normal.*\.woff2$/]]) { if (fonts[k] !== undefined) continue; fonts[k] = ''; try { const d = path.join(APP_DIST, 'assets'); const f = fs.readdirSync(d).find((x) => re.test(x)); if (f) fonts[k] = `@font-face{font-family:"${k}";font-weight:100 900;src:url(data:font/woff2;base64,${fs.readFileSync(path.join(d, f)).toString('base64')}) format("woff2")}`; } catch { /* the app is not built: the system face */ } } return Object.values(fonts).join(''); };
  const fonts = {};
  const script = (app) => `const APP=${app};${calc.toString()}\n${shown.toString()}\n${fs.readFileSync(path.join(HERE, 'frame.js'), 'utf8')}`;
  const look = () => fs.readFileSync(path.join(HERE, 'house.css'), 'utf8');
  // a page on its own travels as data and is drawn by the same code as on the stage (which drops what could load or leave)
  const shell = (nonce, alone = null, title = 'Page') => `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title.replace(/[<&]/g, '')}</title><style>${font()}</style><style>${look()}</style></head><body><div id="cam"><main id="page"></main><div id="over"></div></div>${alone ? `<script type="application/json" id="alone">${JSON.stringify(alone).replace(/</g, '\\u003c')}</script>` : ''}<script nonce="${nonce}">${script(false)}</script></body></html>`;
  // no origin, no network, no frames, no forms, no popups: a page can draw, and say what was picked
  const policy = (src) => `sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; script-src ${src}; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`;
  // a host named in a page is not looked up either: browsers do that ahead of a click unless told not to
  const headers = (src) => ({ 'X-DNS-Prefetch-Control': 'off', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), clipboard-read=()', 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': policy(src) });
  // a page outside the stage, or with its own script, has its pictures inside it: those it declares, and only where it does
  async function pictures(page) {
    const swap = []; const read_ = new Map();
    for (const m of page.media) {
      if (/\.(mp4|webm|mov)$/i.test(m.name)) continue;
      if (!read_.has(m.name)) read_.set(m.name, await store.read(`artifacts/${m.name}`).catch(() => null));
      const b = read_.get(m.name); if (!b || b.length > 5 * 1024 * 1024) continue;
      const tag = page.html.slice(m.start, m.open); const at = tag.indexOf(m.src, tag.search(/\s(?:src|poster)\s*=/i)); if (at < 0) continue;
      const kind = m.name.split('.').pop().toLowerCase(); swap.push({ start: m.start + at, end: m.start + at + m.src.length, text: `data:image/${kind === 'svg' ? 'svg+xml' : kind === 'jpg' ? 'jpeg' : kind};base64,${b.toString('base64')}` });
    }
    return swap;
  }
  /** GET /page-frame: the empty frame the app fills; GET /page/<name>: one page on its own (its own script only if it has one) */
  function frame() { const nonce = crypto.randomBytes(16).toString('base64'); return { headers: headers(`'nonce-${nonce}'`), body: shell(nonce) }; }
  // A page with its own script always sits one frame deeper, on the stage and in a tab of its own: this outer frame is ours
  // alone, and its policy lets the inner one go nowhere but to that page (/page-raw/), so a script cannot carry the page's
  // words out by changing its own address.
  // Outside the stage nobody else hands the page its saved values and the theme: the cage does, once the page is ready.
  function cage(name, version, origin, state = {}) {
    const nonce = crypto.randomBytes(16).toString('base64'); const src = `/page-raw/${encodeURIComponent(name)}${version ? `?v=${version}` : ''}`;
    const relay = `const k=document.querySelector('iframe');let n=0,tries=0;k.onload=()=>{if(++n>1&&tries++<3){n=0;k.src=${JSON.stringify(src)}}};if(parent!==window)addEventListener('message',(e)=>{if(e.source===parent)k.contentWindow.postMessage(e.data,'*');else if(e.source===k.contentWindow)parent.postMessage(e.data,'*')});else{const dark=matchMedia('(prefers-color-scheme: dark)'),tell=(t,m)=>k.contentWindow.postMessage({t,...m},'*'),theme=()=>tell('theme',{dark:dark.matches});dark.addEventListener('change',theme);addEventListener('message',(e)=>{if(e.source===k.contentWindow&&e.data&&e.data.t==='ready'){theme();tell('state',{state:${JSON.stringify(state).replace(/</g, '\\u003c')}})}})}k.src=${JSON.stringify(src)};`;
    return { headers: { ...headers(''), 'Content-Security-Policy': `default-src 'none'; frame-src ${origin}/page-raw/; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'` },
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${name.replace(/[<&]/g, '')}</title><style>html,body,iframe{margin:0;border:0;width:100%;height:100%;display:block;overflow:hidden}</style></head><body><iframe sandbox="allow-scripts" allow="focus-without-user-activation 'none'" referrerpolicy="no-referrer" title="Page"></iframe><script nonce="${nonce}">${relay}</script></body></html>` };
  }
  /** GET /page/<name>: a page on its own, safe to open in a tab; GET /page-raw/<name>: a scripted page itself, for the cage's frame only */
  async function serve(name, version, { origin, raw = false } = {}) {
    const page = await readOld(name, version);
    if (!page.app) { if (raw) return null; const nonce = crypto.randomBytes(16).toString('base64'); return { headers: headers(`'nonce-${nonce}'`), body: shell(nonce, { html: annotate(page.html, page.parts, await pictures(page)), state: page.state }, pageTitle(page.html) || name) }; }
    if (!raw) return cage(name, version, origin, page.state);
    const html = annotate(page.html, page.parts, await pictures(page));
    // its script may compute, never call out: no network by policy, and no peer connection either (no policy covers that one)
    const shut = '<script>for (const k of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"]) { try { Object.defineProperty(window, k, { value: undefined }); } catch {} }</script>';
    const tail = `<script>${script(true)}</script>`; const whole = /<html[\s>]|<!doctype/i.test(page.html); const end = whole ? html.toLowerCase().lastIndexOf('</body>') : -1;
    const body = whole ? (end >= 0 ? `${html.slice(0, end)}${tail}${html.slice(end)}` : html + tail)
      : `<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${font()}${look()}</style></head><body><div style="container:page/inline-size"><main id="page">${html}</main></div>${tail}</body></html>`;
    return { headers: headers("'unsafe-inline'"), body: /^\s*<!doctype[^>]*>/i.test(body) ? body.replace(/^\s*<!doctype[^>]*>/i, (m) => m + shut) : `<!doctype html>${shut}${body}` };
  }

  return {
    read, readOld, aim, use, used, report, append, finish, unfinished, listen, frame, cage, serve,
    draft: (name) => drafts.get(name) || null,
    /** who is writing it live, unless someone has written a newer version since */
    writing: (name) => { const d = drafts.get(name); return d && !d.over ? d : null; },
    part: (page, ref) => need(page, ref), partOf, linesOf,
    /** comments.mjs asks where an anchor sits in a version of a page */
    at: async (name, version) => { const page = await readOld(name, version); return { page, find: (a) => resolveAnchor(page, a) }; },
    /** the room closes: a page half written is kept */
    close: async () => { for (const w of waiters) clearTimeout(w.t); for (const name of [...drafts.keys()]) await unfinished(name).catch(() => {}); for (const d of drafts.values()) { clearTimeout(d.timer); clearTimeout(d.idle); } },
  };
}
/** the HTML of a page in an answer: the code fence some models put around it goes, and what follows it (a room block) */
export function bodyOf(text, live = false) {
  let t = text.replace(/^\s*```(?:html)?[ \t]*\n/i, '').replace(/^\s+/, '');
  const end = t.search(/\n[ \t]*(?:```|---(?:END|DOC|PAGE)---)/); if (end >= 0) t = t.slice(0, end);
  else if (live) t = t.replace(/\n[ \t]*(?:`{1,3}|-{1,3}\w*-{0,3})?$/, ''); // a marker may be starting: hold that line back
  // the room asks every answer for a "Sources:" list (B49): after a page it is plain text, so it is set as small print
  const tail = Math.max(0, t.length - 6000); const src = /\n[ \t]*(?:\*\*)?sources?(?:\*\*)?[ \t]*:([^<]*)$/i.exec(t.slice(tail));
  if (src) { const list = src[1].split('\n').map((l) => l.replace(/^[\s*-]+/, '').trim()).filter(Boolean).join('; '); t = t.slice(0, tail + src.index) + (live || !list ? '' : `\n<p><small>Sources: ${list}</small></p>`); }
  return t;
}

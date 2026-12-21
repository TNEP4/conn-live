// B127, B128: what the room knows of a Marver canvas's own files, read from the folder it runs in.
//
// Every running canvas has a registry file in ~/.marver/running/ (MARVER_HOME): its port and its folder (`root`). From
// the folder the room reads a frame's size (its `meta.viewport`, the canvas's `viewports` in design/config.ts) and makes
// a screenshot of the frame on screen (`marver shot <frame>`, with the canvas's own CLI; about 2 s on a running canvas).
//
// B127 (12 Dec, 15:40): Planner's tour played desktop pages at the laptop size; the human wanted Marver's Fill Window. A desktop
// page plays at `device: "fill"` unless a step names a device; a phone or tablet frame (or a slide) keeps its own size.
// B128 (15:49:48): "Could Codex please analyze the entire slide?": Codex guessed the wrong page and asked for a
// screenshot. A task about what is on screen carries the frame (the canvas state) and a screenshot path, or the page
// itself for a room page.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCli } from './canvas-allow.mjs';

export const SHOT_MS = 15_000; // a shot that takes longer than this is given up
export const SHOT_WAIT_MS = 2500; // how long a task about the screen waits for its screenshot before going out without it
export const SHOT_FRESH_MS = 60_000; // a shot of the same frame this recent is used again
const DEFAULT_WIDTHS = { mobile: 390, phone: 390, iphone: 390, android: 412, tablet: 768, ipad: 820, laptop: 1280, desktop: 1440, monitor: 1920, tv: 3840 };
export const SMALL_PX = 1000; // narrower than this: a phone or tablet frame, played at its own size

const homeOf = (ctx) => ctx?.marverHome || process.env.MARVER_HOME || path.join(os.homedir(), '.marver');
const portOf = (url) => { try { const u = new URL(url); return Number(u.port) || (u.protocol === 'https:' ? 443 : 80); } catch { return null; } };

/** The folder of the canvas served at `url` (its registry file names it), or null */
export function canvasRoot(ctx, url) {
  const port = portOf(url); if (!port) return null;
  const dir = path.join(homeOf(ctx), 'running');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return null; }
  for (const f of files) {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (r?.root && (Number(r.port) === port || portOf(r.url) === port)) return r.root;
    } catch { /* a torn file */ }
  }
  return null;
}

const cache = new Map(); // file (and what is read of it) -> { mtime, value }
function cached(file, read, key = file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  const c = cache.get(key);
  if (c && c.mtime === st.mtimeMs) return c.value;
  let value = null; try { value = read(fs.readFileSync(file, 'utf8')); } catch { value = null; }
  cache.set(key, { mtime: st.mtimeMs, value });
  return value;
}
/** The canvas's device widths (design/config.ts `viewports`), else Marver's usual names */
export function viewportsOf(root) {
  const v = cached(path.join(root, 'design', 'config.ts'), (text) => {
    const out = {};
    const block = text.match(/viewports\s*:\s*\{([\s\S]*?)\n\s*\}\s*,/);
    // (review: width anywhere in the entry, `tall: { icon: "mobile", width: 390 }` too)
    for (const m of (block ? block[1] : '').matchAll(/["']?([\w-]+)["']?\s*:\s*\{([^{}]*)\}/g)) { const wd = m[2].match(/\bwidth\s*:\s*(\d+)/); if (wd) out[m[1]] = Number(wd[1]); }
    return out;
  });
  return { ...DEFAULT_WIDTHS, ...(v || {}) };
}
// B160 (16:04:48, 16:06:41: "it should be in a proper phone frame"): a phone screen is played in a phone. A viewport is
// a phone's when the canvas says so: its name (mobile, phone, iphone, android, or phone-... as phone-scroll-xl), or its
// entry in design/config.ts marks it (`icon: "mobile"`, a label that says phone)
const PHONE_NAME = /(?:^|[-_])(?:mobile|phone|iphone|android)(?:$|[-_])/i;
/** The canvas's viewports that its config marks as a phone (icon mobile or phone, or a label naming a phone) */
export function phoneViewportsOf(root) {
  return cached(path.join(root, 'design', 'config.ts'), (text) => {
    const block = text.match(/viewports\s*:\s*\{([\s\S]*?)\n\s*\}\s*,/);
    const out = [];
    for (const m of (block ? block[1] : '').matchAll(/["']?([\w-]+)["']?\s*:\s*\{([^{}]*)\}/g)) {
      if (/\bicon\s*:\s*['"](?:mobile|phone)['"]/.test(m[2]) || /\blabel\s*:\s*['"][^'"]*\bphone\b/i.test(m[2])) out.push(m[1]);
    }
    return out;
  }, `${path.join(root, 'design', 'config.ts')}#phones`) || [];
}
export const isPhoneViewport = (root, viewport) => !!viewport && (PHONE_NAME.test(viewport) || (!!root && phoneViewportsOf(root).includes(viewport)));
/** A frame's file and what its meta says: { viewport, width, slide, title, kind: 'own' | 'desktop' | 'slide' | null, phone } */
export function frameInfo(root, frame) {
  const [scene, ...rest] = String(frame || '').split('/'); const name = rest.join('/');
  if (!root || !scene || !name || /\.\./.test(frame)) return null;
  const base = path.join(root, 'design', 'scenes', scene);
  const file = ['.tsx', '.jsx', '.html'].map((x) => path.join(base, name + x)).find((f) => fs.existsSync(f));
  if (!file) return null;
  const meta = cached(file, (text) => {
    const head = text.slice(0, 6000);
    return { viewport: head.match(/\bviewport\s*:\s*['"]([\w-]+)['"]/)?.[1] || null, slide: /\bslide\s*:\s*true\b/.test(head), title: head.match(/\btitle\s*:\s*['"]([^'"\n]{1,140})['"]/)?.[1] || null };
  }) || {};
  const widths = viewportsOf(root);
  const width = meta.viewport ? widths[meta.viewport] ?? null : null;
  const kind = meta.slide ? 'slide' : width ? (width < SMALL_PX ? 'own' : 'desktop') : null;
  return { file, viewport: meta.viewport || null, width, slide: !!meta.slide, title: meta.title || null, kind, phone: !meta.slide && isPhoneViewport(root, meta.viewport) };
}
/** B127: 'own' (a phone or tablet frame), 'desktop', 'slide', or null (not known) for the frame on the canvas at `url` */
export function frameKind(ctx, url, frame) {
  const root = canvasRoot(ctx, url);
  return root ? frameInfo(root, frame)?.kind ?? null : null;
}

/** B136 review: the viewport a phone or tablet frame names (`meta.viewport`), or null */
export function frameViewport(ctx, url, frame) {
  const root = canvasRoot(ctx, url);
  return root ? frameInfo(root, frame)?.viewport ?? null : null;
}

/** B160: is the frame a phone screen (its `meta.viewport` is one the canvas marks phone)? false when not known */
export function framePhone(ctx, url, frame) {
  const root = canvasRoot(ctx, url);
  return !!(root && frameInfo(root, frame)?.phone);
}

/** The canvas's own Marver CLI (its node_modules), or null */
function cliOf(root) {
  for (const d of [root, path.join(root, 'design')]) {
    const pkg = path.join(d, 'node_modules', '@marver-design', 'marver');
    try {
      const j = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
      const bin = typeof j.bin === 'string' ? j.bin : j.bin?.marver;
      if (bin && fs.existsSync(path.join(pkg, bin))) return path.join(pkg, bin);
    } catch { /* not there */ }
  }
  return null;
}
const shots = new Map(); // root|frame -> { at, p }
/** B128: a screenshot of one frame (`marver shot <frame> --json` in its folder) -> { path, width, height } or null.
 *  The same frame shot in the last minute is used again; one shot at a time per frame. */
export function shotFrame(ctx, root, frame, { run = ctx?.shotRun || runCli, timeout = SHOT_MS } = {}) {
  const key = `${root}|${frame}`; const c = shots.get(key);
  if (c && Date.now() - c.at < SHOT_FRESH_MS) return c.p;
  const cli = cliOf(root);
  const p = (cli ? Promise.resolve(run(process.execPath, [cli, 'shot', frame, '--json'], { cwd: root, timeout })) : Promise.resolve(null))
    .then((r) => {
      if (!r || r.code !== 0) return null;
      const out = String(r.out || ''); const j = JSON.parse(out.slice(out.indexOf('{')));
      const hit = (j.results || []).find((x) => x.ok && x.path);
      return hit ? { path: path.resolve(root, hit.path), width: hit.width || null, height: hit.height || null } : null;
    })
    .catch(() => null)
    .then((v) => { if (!v) shots.delete(key); return v; });
  shots.set(key, { at: Date.now(), p });
  return p;
}
/** The expected path of a frame's shot (Marver writes design/.local/shots/<scene>--<frame>--light.png) */
export const shotPath = (root, frame) => path.join(root, 'design', '.local', 'shots', `${String(frame).replace(/\//g, '--')}--light.png`);
/** Review r1 (Codex): the canvas's folder is not one an agent may read (a job reads the session folder and its roots; a
 *  remote agent is on another machine). The shot is copied into the session folder, shots/<scene>--<frame>.png, which
 *  every engine's job may read and the room serves at /shots/<name>. -> { path, name, url } or null */
export function roomShot(ctx, shot, frame) {
  if (!shot?.path || !ctx?.dir) return null;
  const name = `${String(frame).replace(/[^\w.-]+/g, '--')}.png`;
  const dir = path.join(ctx.dir, 'shots'); const dest = path.join(dir, name);
  try { fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(shot.path, dest); } catch { return null; }
  return { path: dest, name, url: `/shots/${encodeURIComponent(name)}`, width: shot.width || null, height: shot.height || null };
}
const roomShotPath = (ctx, frame) => (ctx?.dir ? path.join(ctx.dir, 'shots', `${String(frame).replace(/[^\w.-]+/g, '--')}.png`) : null);

// a turn about what is on screen ("analyze the entire slide", "what do you think of this page", "look at it")
const ABOUT_SCREEN = /\b(?:screen|slides?|pages?|frames?|canvas|views?|layout|mockup|design|on (?:the )?stage|what (?:i|we|you)(?:'re| are)? (?:see|seeing|looking at)|what'?s (?:on|here|showing)|this (?:one|page|slide|screen|design|section|version|frame|view)|look(?:ing)? at (?:this|it|that)|analy[sz]e|review (?:this|it)|showing)\b/i;
export const aboutScreen = (text) => ABOUT_SCREEN.test(String(text || ''));

/**
 * B128: what is on the stage, for an agent's ask -> { line, data } or null. A Marver canvas: its state (read fresh, else
 * the last known), its folder, the frame playing and a screenshot of it (waited for up to `wait` ms; past it, the path it
 * lands at). A room page: the file itself.
 */
export async function screenContext(ctx, { wait = SHOT_WAIT_MS, remote = false } = {}) {
  let v; try { v = ctx.view?.get?.(); } catch { return null; }
  if (!v?.stage?.tab) return null;
  const closed = v.layout?.stage === 'hidden';
  const list = ctx.artifacts?.list?.() || [];
  const find = (id) => (id ? ctx.artifacts?.find?.(id) || list.find((a) => a.id === id) || null : null);
  const isCanvas = (a) => !!a && /\.url$/i.test(a.id) && !!a.url;
  // review r1: the canvas the driver moves is the one he sees, on the stage or beside it (canvas.mjs target())
  const main = find(v.stage.tab); const side = find(v.stage.beside);
  const art = isCanvas(main) ? main : isCanvas(side) ? side : main;
  const other = art === main ? v.stage.beside : v.stage.tab;
  const h = ctx.names?.human || 'the human';
  const beside = other ? ` (with ${other} ${art === main ? 'beside it' : 'in the main pane'})` : '';
  if (!art) return null;
  if (isCanvas(art)) {
    // a canvas: what it says about itself now (a read, about 1 s at most), else what it said last
    let state = null;
    if (ctx.canvas && !closed) {
      const a = await Promise.resolve(ctx.canvas.drive([{ do: 'state' }], { tab: art.id, timeout: 1000, quiet: true })).catch(() => null);
      if (a?.ok && a.state) state = a.state;
    }
    if (!state) state = ctx.canvas?.status?.().canvases?.find((c) => c.tab === art.id)?.state || null;
    const root = canvasRoot(ctx, art.url);
    const frame = state?.frame || null;
    const info = root && frame ? frameInfo(root, frame) : null;
    const title = state?.title || info?.title || null;
    const where = !state ? 'its state is not known (an older Marver, or it did not answer)'
      : state.mode === 'canvas' || !frame ? `the board ${state.board || '?'}, as a canvas (no single frame)`
        : `${state.mode || 'play'} at the frame ${frame}${title ? ` ("${title}")` : ''}${state.slide ? `, slide ${state.slide.label || state.slide.n} of ${state.slide.of}` : ''}${info?.viewport ? `, a ${info.viewport} frame` : ''}`;
    let shot = null; let pending = false;
    if (root && frame && !closed) {
      const p = shotFrame(ctx, root, frame).then((x) => (x ? roomShot(ctx, x, frame) : null));
      shot = await Promise.race([p, new Promise((r) => { const t = setTimeout(() => r(undefined), Math.max(0, wait)); t.unref?.(); })]);
      if (shot === undefined) { shot = null; pending = !!ctx.dir; }
    }
    const where2 = (x) => (remote ? `the room serves it at ${x.url} (ask the room for it)` : x.path);
    const later = pending ? { path: roomShotPath(ctx, frame), url: `/shots/${encodeURIComponent(path.basename(roomShotPath(ctx, frame)))}` } : null;
    const pic = shot ? ` A screenshot of that frame (the frame alone, at its own size): ${where2(shot)}. Open it before you answer; never guess which page it is.`
      : pending ? ` A screenshot of that frame is being made and lands in a second or two: ${where2(later)}. Open it before you answer; never guess which page it is.`
        : '';
    const line = `${closed ? `The stage is closed; the canvas last on it` : `On the screen now (what ${h} is looking at)`}: the Marver canvas ${art.id}${beside} at ${art.url}: ${where}.${pic}`;
    return { line, data: { tab: art.id, url: art.url, root, closed, state, frame, title, viewport: info?.viewport || null, shot: shot?.path || later?.path || null, shot_url: shot?.url || later?.url || null, shot_pending: pending } };
  }
  // a room page: the file itself (agents read it), and the part he is pointed at
  const file = ctx.dir ? path.join(ctx.dir, 'artifacts', art.id) : null;
  const hl = v.stage.highlight ? `, pointing at ${typeof v.stage.highlight === 'string' ? v.stage.highlight : v.stage.highlight.part || v.stage.highlight.id || 'a part'}` : '';
  const line = `${closed ? 'The stage is closed; the page last on it' : `On the screen now (what ${h} is looking at)`}: ${art.id}${beside}${hl}${art.url && /^https?:/.test(art.url) ? ` (${art.url})` : ''}${file ? `. It is a room page: read it at ${file}` : ''}.`;
  return { line, data: { tab: art.id, closed, file, url: art.url || null } };
}

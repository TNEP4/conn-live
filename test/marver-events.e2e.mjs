// B136 in a real browser: a real Marver 0.47.1 canvas on the room's stage, and the room hearing what the canvas says by
// itself (visibility, held, reloading), fired the way the Marver team's own test does (TNEP4/marver
// test/drive-events-browser.test.ts at v0.47.1), over raw CDP: Playwright gives each page a window of its own and
// emulates focus, so a tab over the room never hides it there. npm run test:marver
//
// Opt-in. Needs: app/dist (npm run build), a Chromium (Playwright's Chrome for Testing, or CONN_LIVE_CHROME), and
// CONN_LIVE_MARVER_DIR: a repo with design/ and @marver-design/marver 0.47.1 or later (0.48 for the B193 tests) in its node_modules (a scratch
// one: `npm i @marver-design/marver react react-dom && npx marver init`), and for the B193 frame tests
// CONN_LIVE_MARVER_FRAME: one of its frames (scene/frame; a Doc frame scrolls nothing before Marver 0.48.1). Its canvas is started here on a spare port
// (CONN_LIVE_MARVER_PORT, default 4898; never a running canvas's); the room's origin is allowed for 30 minutes and
// forgotten at the end.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MDIR = process.env.CONN_LIVE_MARVER_DIR || '';
const MPORT = Number(process.env.CONN_LIVE_MARVER_PORT || 4898);
const skip = !MDIR ? 'set CONN_LIVE_MARVER_DIR to a repo with design/ and Marver 0.47.1 installed' : false;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-marver-events-')); const DIR = path.join(TMP, 'room');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1' });
const { startServer } = await import(pathToFileURL(path.join(ROOT, 'server/index.mjs')).href);
const { settlesMixed } = await import(pathToFileURL(path.join(ROOT, 'server/canvas.mjs')).href);

function chrome() {
  if (process.env.CONN_LIVE_CHROME) return process.env.CONN_LIVE_CHROME;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  for (const d of (fs.existsSync(cache) ? fs.readdirSync(cache) : []).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    if (fs.existsSync(p)) return p;
  }
  throw new Error('no Chromium found: set CONN_LIVE_CHROME');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 15000, what = 'it') => { const end = Date.now() + ms; while (!(await f())) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(50); } };
const cli = () => path.join(MDIR, 'node_modules', '@marver-design', 'marver', 'dist', 'cli.mjs');

/** A minimal CDP client on the browser's socket: send(method, params, sessionId), and every event kept */
async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const wait = new Map(); const events = [];
  ws.onmessage = (m) => { const x = JSON.parse(m.data); if (x.id && wait.has(x.id)) { const w = wait.get(x.id); wait.delete(x.id); if (x.error) w.j(new Error(x.error.message)); else w.r(x.result); } else if (x.method) events.push(x); };
  return { events, close: () => ws.close(), send: (method, params = {}, sessionId) => new Promise((r, j) => { const n = ++id; wait.set(n, { r, j }); ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) })); }) };
}

let S; let BASE; let canvas; let chromeProc; let C; let SID; let CTX_ID; let tab; const CANVAS = `http://localhost:${MPORT}/`;
const said = (re, since = 0) => S.ctx.bus.recent.some((e) => e.seq > since && e.tag === 'CANVAS' && re.test(e.text || ''));
const lastSeq = () => S.ctx.bus.recent.at(-1)?.seq || 0;
/** Run `expr` in the canvas iframe's own page (its newest default execution context) */
async function inCanvas(expr) {
  const tree = (await C.send('Page.getFrameTree', {}, SID)).frameTree;
  const find = (n) => (n.frame.url.startsWith(CANVAS) ? n.frame.id : (n.childFrames || []).map(find).find(Boolean));
  const frameId = find(tree);
  const ctxs = C.events.filter((e) => e.sessionId === SID && e.method === 'Runtime.executionContextCreated' && e.params.context.auxData?.frameId === frameId && e.params.context.auxData?.isDefault);
  const r = await C.send('Runtime.evaluate', { expression: expr, contextId: ctxs.at(-1).params.context.id, awaitPromise: true }, SID);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'evaluate failed');
  return r.result.value;
}

before(async () => {
  if (skip) return;
  assert.ok(fs.existsSync(path.join(ROOT, 'app/dist/index.html')), 'build the app first: npm run build');
  canvas = spawn(process.execPath, [cli(), 'dev', '--port', String(MPORT)], { cwd: MDIR, stdio: 'ignore' });
  await until(async () => (await fetch(CANVAS).catch(() => null))?.ok, 60000, 'the canvas');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Marver events', room: { ack: false }, host: { shadow: false }, participants: [{ id: 'human', kind: 'human', name: 'Ana' }, { id: 'voice', kind: 'voice', name: 'Vox' }, { id: 'director', kind: 'agent', name: 'Dir', mode: 'director', role: 'director' }] }));
  for (let port = 4551; port < 4559 && !S; port++) { try { S = await startServer({ dir: DIR, port, quiet: true }); BASE = `http://localhost:${port}`; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  execFileSync(process.execPath, [cli(), 'drive', 'allow', BASE, '--for', '30m'], { cwd: MDIR, stdio: 'ignore' });
  const r = await fetch(`${BASE}/api/do/artifact.open_url`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token }, body: JSON.stringify({ args: { url: CANVAS }, by: 'director' }) });
  assert.equal(r.status, 200, await r.text());
  chromeProc = spawn(chrome(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${path.join(TMP, 'chrome')}`, '--no-first-run', '--window-size=1300,850', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((res, rej) => { let err = ''; chromeProc.stderr.on('data', (d) => { err += d; const m = /DevTools listening on (ws:\S+)/.exec(err); if (m) res(m[1]); }); setTimeout(() => rej(new Error('Chromium did not start')), 20000); });
  C = await cdp(wsUrl);
  const page = (await C.send('Target.getTargets')).targetInfos.find((t) => t.type === 'page');
  CTX_ID = page.browserContextId;
  SID = (await C.send('Target.attachToTarget', { targetId: page.targetId, flatten: true })).sessionId;
  await C.send('Page.enable', {}, SID); await C.send('Runtime.enable', {}, SID);
  // the canvas's own Vite socket, kept where the test can reach it (to play Vite's full reload)
  await C.send('Page.addScriptToEvaluateOnNewDocument', { source: 'if (window !== top) { const W = WebSocket; window.WebSocket = class extends W { constructor(...a) { super(...a); (window.__sockets ||= []).push(this) } } }' }, SID);
  await C.send('Page.navigate', { url: BASE }, SID);
  await until(() => (tab = S.ctx.artifacts.list().find((a) => /\.url$/.test(a.id))?.id) && S.ctx.canvas.info(tab).status === 'ready', 40000, 'the canvas to say ready');
});
after(async () => {
  C?.close(); chromeProc?.kill(); await S?.close(); canvas?.kill();
  if (MDIR && BASE) { try { execFileSync(process.execPath, [cli(), 'drive', 'forget', BASE], { cwd: MDIR, stdio: 'ignore' }); } catch { /* nothing on file */ } }
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('B136 the room keeps ready.events from a real 0.47.1 canvas', { skip }, () => {
  for (const ev of ['reloading', 'visibility', 'held', 'ui']) assert.ok(S.ctx.canvas.info(tab).events.includes(ev), ev);
});

test('B136 visibility: a blank tab over the room is "out of sight", closing it "in sight again"', { skip }, async () => {
  const since = lastSeq();
  await C.send('Page.bringToFront', {}, SID);
  const { targetId } = await C.send('Target.createTarget', { url: 'about:blank', browserContextId: CTX_ID });
  await until(() => said(/out of sight/, since), 10000, 'out of sight');
  assert.equal(S.ctx.canvas.info(tab).visible, false);
  await C.send('Target.closeTarget', { targetId });
  await until(() => said(/in sight again/, since), 10000, 'in sight again');
  assert.equal(S.ctx.canvas.info(tab).visible, true);
});

test('B136 held: his words typed in the canvas hold it, cleared they free it', { skip }, async () => {
  const since = lastSeq();
  await inCanvas(`(() => { const i = document.createElement('input'); i.id = 'b136'; document.body.append(i); i.value = 'a word'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await until(() => said(/held \(Ana's words not sent yet\)/, since), 10000, 'held');
  assert.equal(S.ctx.canvas.info(tab).held, 'words');
  const free = S.ctx.canvas.until(tab, 'free', 10000);
  await inCanvas(`(() => { const i = document.getElementById('b136'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  assert.equal(await free, true);
  assert.ok(said(/free to move/, since));
});

test('B136 reloading: Vite\'s full reload is heard first, the canvas is greeted again, and the next move reads it first', { skip }, async () => {
  const since = lastSeq();
  await inCanvas(`window.__sockets.find((s) => s.protocol === 'vite-hmr').dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'full-reload', path: '*' }) }))`);
  await until(() => said(/is loading again: its pending answers dropped/, since), 10000, 'reloading');
  await until(() => S.ctx.canvas.info(tab).status === 'ready', 40000, 'ready again');
  const a = await S.ctx.canvas.drive([{ do: 'ui', all: true }], { by: 'director' });
  assert.equal(a.ok, true, JSON.stringify(a.error));
  assert.ok(said(/loaded again: reading where it is before moving it/, since));
});

// ---------- B193: Marver 0.48 from a real canvas (skipped on an older one) ----------
const v048 = () => { try { const v = JSON.parse(fs.readFileSync(path.join(MDIR, 'node_modules/@marver-design/marver/package.json'), 'utf8')).version; const [a, b] = v.split('.').map(Number); return a > 0 || b >= 48; } catch { return false; } };
const skip48 = skip || (!v048() && 'the canvas is older than Marver 0.48');
// review P3: a frame of that canvas (`scene/frame`), named by CONN_LIVE_MARVER_FRAME; a fresh `marver init` repo has none
// of this app's frames, so with none set (or none found) the frame tests skip. For this repo: call/01-ready
const FRAME = process.env.CONN_LIVE_MARVER_FRAME || '';
const frameFound = () => { const [scene, frame] = FRAME.split('/'); const dir = path.join(MDIR, 'design', 'scenes', scene || '-');
  return !!frame && fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.replace(/\.[^.]+$/, '') === frame); };
const skipFrame = skip48 || (!FRAME ? 'set CONN_LIVE_MARVER_FRAME to a frame of that canvas (scene/frame)' : !frameFound() ? `no frame ${FRAME} in ${MDIR}/design/scenes` : false);

test('B193 a real 0.48 canvas says ready.settle and ready.sleeps', { skip: skip48 }, () => {
  assert.equal(S.ctx.canvas.info(tab).settle, true);
  assert.equal(S.ctx.canvas.info(tab).sleeps, true);
});

test('B193 settle: a play goes with settle: true and answers settled; a read carries no settled', { skip: skipFrame }, async (t) => {
  const since = lastSeq();
  const a = await S.ctx.canvas.drive([{ do: 'play', frame: FRAME, as: 'prototype', device: 'fill' }], { by: 'director' });
  assert.equal(a.ok, true, JSON.stringify(a.error));
  assert.equal(typeof a.settled, 'boolean', 'settled is said');
  t.diagnostic(`play ${FRAME}: settled ${a.settled} in ${a.ms} ms`);
  assert.ok(said(/-> on screen, (settled|not settled)/, since));
  const r = await S.ctx.canvas.drive([{ do: 'state' }], { by: 'director' });
  assert.equal(r.ok, true); assert.equal(r.settled, undefined);
  assert.ok(r.state.view && typeof r.state.view.h === 'number' && typeof r.state.view.height === 'number', `state.view: ${JSON.stringify(r.state.view)}`);
});

test('B193 elements say seen and box; scroll {to, align: nearest} shows a part whole', { skip: skipFrame }, async (t) => {
  const e = await S.ctx.canvas.drive([{ do: 'elements' }], { by: 'director' });
  assert.equal(e.ok, true, JSON.stringify(e.error));
  assert.ok(e.elements?.length, 'some elements');
  assert.ok(e.elements.every((x) => ['full', 'part', 'out'].includes(x.seen) && x.box && typeof x.box.y === 'number'), JSON.stringify(e.elements.slice(0, 3)));
  const h = (await S.ctx.canvas.drive([{ do: 'state' }], { by: 'director' })).state.view?.h || 0;
  const hidden = e.elements.find((x) => x.seen !== 'full' && x.box.h < h * 0.8 && x.by !== 'words');
  t.diagnostic(`${e.elements.length} elements: ${['full', 'part', 'out'].map((k) => `${e.elements.filter((x) => x.seen === k).length} ${k}`).join(', ')}; view h ${h}`);
  if (!hidden) { t.diagnostic('every part already whole: no scroll to try'); return; } // everything already shows whole on this frame at this size
  t.diagnostic(`scrolling to ${hidden.name}${hidden.nth ? ` #${hidden.nth}` : ''} (seen ${hidden.seen})`);
  const s = await S.ctx.canvas.drive([{ do: 'scroll', to: hidden.nth ? { name: hidden.name, nth: hidden.nth } : hidden.name, align: 'nearest' }], { by: 'director' });
  assert.equal(s.ok, true, JSON.stringify(s.error));
  const again = await S.ctx.canvas.drive([{ do: 'elements' }], { by: 'director' });
  const it = again.elements.find((x) => x.name === hidden.name && (x.nth ?? null) === (hidden.nth ?? null));
  assert.equal(it?.seen, 'full', `${hidden.name}: ${JSON.stringify(it)}`);
});

test('B193 sleeps: the room hides the canvas frame (display: none) and hears it out of sight; shown, in sight again', { skip: skip48 }, async () => {
  const since = lastSeq();
  const frameSel = `[...document.querySelectorAll('iframe')].find((f) => f.src.startsWith(${JSON.stringify(CANVAS)}))`;
  const run = async (expr) => { const r = await C.send('Runtime.evaluate', { expression: expr, awaitPromise: true }, SID); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'evaluate failed'); return r.result.value; };
  await run(`(() => { const f = ${frameSel}; f.dataset.b193 = f.style.display; f.style.display = 'none'; return true })()`);
  await until(() => S.ctx.canvas.info(tab).visible === false, 10000, 'visibility false while hidden');
  await run(`(() => { const f = ${frameSel}; f.style.display = f.dataset.b193 || ''; return true })()`);
  await until(() => S.ctx.canvas.info(tab).visible === true, 10000, 'visibility true when shown');
  assert.ok(said(/in sight again/, since));
  const a = await S.ctx.canvas.drive([{ do: 'state' }], { by: 'director' });
  assert.equal(a.ok, true, 'woke as it was, no reload');
});

test('B193 review P1 / B194: a real [play, spotlight] settles: one command with settle on 0.48.1, the spotlight apart on 0.48.0', { skip: skipFrame }, async (t) => {
  const e = await S.ctx.canvas.drive([{ do: 'elements' }], { by: 'director' });
  const part = e.elements?.find((x) => x.by !== 'words' && x.seen === 'full');
  if (!part) { t.diagnostic('no named part to point at on this frame'); return; }
  const since = lastSeq();
  const a = await S.ctx.canvas.drive([{ do: 'play', frame: FRAME, as: 'prototype', device: 'fill' }, { do: 'spotlight', on: part.nth ? { name: part.name, nth: part.nth } : part.name }], { by: 'director' });
  assert.equal(a.ok, true, JSON.stringify(a.error));
  assert.equal(typeof a.settled, 'boolean', 'settled is said for a slide with its spotlight');
  assert.equal(a.done, 2);
  t.diagnostic(`play + spotlight ${part.name}: settled ${a.settled} in ${a.ms} ms`);
  const version = S.ctx.canvas.status().canvases.find((c) => c.tab === tab)?.version;
  t.diagnostic(`Marver ${version}: ${settlesMixed(version) ? 'one command' : 'the spotlight apart'}`);
  if (settlesMixed(version)) {
    // B194: Marver 0.48.1 settles the mixed command: one feed line for both steps, with its settled answer
    assert.ok(said(/drove .*: play .*spotlight .*-> on screen, (settled|not settled)/, since), 'the slide and its spotlight went as one command, settled said');
    assert.ok(!said(/drove .*: spotlight /, since), 'no spotlight of its own');
  } else assert.ok(said(/drove .*: spotlight /, since), '0.48.0: the spotlight went as its own command');
  await S.ctx.canvas.drive([{ do: 'spotlight', off: true }], { by: 'director' });
});

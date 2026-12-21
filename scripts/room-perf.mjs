// What the room's tab costs the machine (B134): node scripts/room-perf.mjs [--minutes 5] [--canvas http://localhost:4690/]
//   [--label before] [--out dir] [--headed]
// To compare two builds, run it from each checkout (a worktree of the older commit, its app built with
// `vite build --sourcemap hidden` for named functions): the server serves, and the profile reads, that checkout's app/dist.
// Offline: fake providers, a throwaway room on a port of its own (4640 and up), the built app in Chrome with a fake
// microphone and a fake realtime connection (no OpenAI call: the data channels are played from here). Four agents on the
// orbit, a page and a doc on the stage, a Marver canvas beside them when --canvas names one (a running `marver dev`).
// It measures, in order:
//   1. the call at rest (everyone idle, nobody speaks), 30 s: the renderer's main thread busy, frames drawn (requestAnimationFrame
//      callbacks per second), the renderer and GPU processes' CPU, and a CPU profile (which functions)
//   2. a call going on for --minutes: speech both ways every few seconds, agents at work, chat; every 30 s the JS heap
//      (after a GC), DOM nodes, listeners, events kept
//   3. the call at rest again (what the minutes left behind)
//   4. the canvas: the renderer's memory with it on the stage and after it is closed
// Prints a summary and writes <out>/<label>.json and a screenshot of the call <out>/<label>-call.png.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createRequire } from 'node:module';
const { SourceMapConsumer } = createRequire(import.meta.url)('../app/node_modules/source-map-js');
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../app/dist');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const MINUTES = Number(arg('minutes', '5'));
const CANVAS = arg('canvas', '');
const LABEL = arg('label', 'run');
const OUT = path.resolve(arg('out', path.join(os.tmpdir(), 'room-perf')));
const HEADED = process.argv.includes('--headed');
if (process.argv.includes('--dist')) { console.error('--dist is not supported: run this script from the checkout whose build you want to measure (its app/dist)'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'room-perf-'));
const DIR = path.join(TMP, 'room');
const fake = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: fake, CONN_LIVE_CODEX: fake });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chrome() {
  if (process.env.CONN_LIVE_CHROME) return process.env.CONN_LIVE_CHROME;
  const app = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(app)) return app;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  for (const d of (fs.existsSync(cache) ? fs.readdirSync(cache) : []).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    if (fs.existsSync(p)) return p;
  }
  throw new Error('no Chrome found: set CONN_LIVE_CHROME');
}

fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({
  schema: 1, title: 'Perf room', playbook: 'think', scope: 'work', runtimes_allowed: ['claude-code', 'codex'], room: { ack: false },
  participants: [
    { id: 'human', kind: 'human', name: 'Sam' },
    { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', model: 'gpt-realtime-2.1', voice: 'marin' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code', avatar: 'logo:claude', color: '#D97757', voice: 'cedar' },
    { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', avatar: 'glyph:A', color: '#0000ef', voice: 'ash' },
    { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'claude-code', avatar: 'logo:gemini', color: '#4E82EE', voice: 'sage' },
    { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', avatar: 'logo:codex', color: '#10A37F', voice: 'verse' },
  ],
  transcription: { enabled: true, live_captions: true },
}, null, 2));
fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Plans\n2. Prices\n3. Page layout\n');

let S;
for (let port = 4640; port < 4660 && !S; port++) { try { S = await startServer({ dir: DIR, port, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
const BASE = `http://localhost:${S.ctx.port}`;
const H = { 'Content-Type': 'application/json', 'x-conn-token': S.token };
const act = async (name, args = {}, by = 'director') => {
  const r = await fetch(`${BASE}/api/do/${name}`, { method: 'POST', headers: H, body: JSON.stringify({ args, by }) });
  const b = await r.json().catch(() => ({}));
  if (r.status !== 200) throw new Error(`${name} ${r.status}: ${JSON.stringify(b).slice(0, 200)}`);
  return b;
};

const PAGE = `<!doctype html><meta charset="utf-8"><style>body{font-family:system-ui;margin:0;padding:48px;color:#1b1c20;background:#fff}.g{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.c{border:1px solid #ddd;border-radius:14px;padding:20px}</style>
<header><h1>Pricing</h1><p>Pick the plan that fits.</p></header><section id="plans" class="g">${['Free', 'Pro', 'Team'].map((p, i) => `<div class="c"><h2>${p}</h2><p>$${i * 12}/mo</p><ul><li>Notes</li><li>Sync</li><li>Search</li></ul></div>`).join('')}</section>
<section id="faq"><h2>Questions</h2>${Array.from({ length: 8 }, (_, i) => `<h3>Question ${i + 1}</h3><p>${'An answer that runs a little long, as answers do. '.repeat(4)}</p>`).join('')}</section>`;
const DOC = `# Pricing brief\n\n${Array.from({ length: 12 }, (_, i) => `## Part ${i + 1}\n\n${'A paragraph of the brief, long enough to wrap twice on the stage. '.repeat(5)}\n`).join('\n')}`;
await act('artifact.write', { name: 'pricing-brief.md', content: DOC, title: 'Pricing brief' }, 'alpha');
await act('artifact.write', { name: 'pricing-page.html', content: PAGE, open: true }, 'neon');
let canvasTab = null;
if (CANVAS) { const r = await act('artifact.open_url', { url: CANVAS, title: 'Design canvas' }, 'director'); canvasTab = r.artifact?.id || r.result?.artifact?.id || S.ctx.artifacts.list().find((a) => /\.url$/.test(a.id))?.id; }
await act('artifact.open', { name: 'pricing-page.html', ...(canvasTab ? { beside: canvasTab } : {}) }, 'director');

/* ------------------------------------------------------------------ the browser, with a fake realtime connection */
const INIT = () => {
  // frames drawn: every requestAnimationFrame callback that runs in this document
  const raf = window.requestAnimationFrame.bind(window);
  window.__raf = 0;
  window.requestAnimationFrame = (cb) => raf((t) => { window.__raf++; cb(t); });
  // pictures drawn on the room's canvases (an orb's, the logo's, the tab icon's picture each start with a clear)
  window.__clears = 0;
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (...a) { window.__clears++; return clear.apply(this, a); };
  // a realtime connection that opens at once and plays what the script sends it
  let n = 0; const pcs = {};
  window.__rt = {};
  class FakeDC extends EventTarget { constructor() { super(); this.readyState = 'connecting'; this.label = 'oai-events'; } send() {} close() { this.readyState = 'closed'; this.onclose?.(); } }
  class FakePC extends EventTarget {
    constructor() { super(); this.id = `fake-${++n}`; pcs[this.id] = this; this.connectionState = 'new'; this.sctp = null; }
    addTrack() { return {}; } addTransceiver() { return {}; } getSenders() { return []; } getReceivers() { return []; } getStats() { return Promise.resolve(new Map()); }
    createDataChannel() { return (this.dc = new FakeDC()); }
    async createOffer() { return { type: 'offer', sdp: `v=0 ${this.id}` }; }
    async setLocalDescription() {}
    async setRemoteDescription() { setTimeout(() => { this.connectionState = 'connected'; this.dc.readyState = 'open'; this.dc.onopen?.(); }, 20); }
    close() { this.connectionState = 'closed'; }
  }
  window.RTCPeerConnection = FakePC;
  const f = window.fetch.bind(window);
  window.fetch = async (u, o) => {
    const url = String(u);
    if (url.startsWith('https://api.openai.com/v1/realtime/calls')) { const pc = pcs[String(o?.body || '').split(' ')[1]]; if (pc) window.__rt[url.includes('model=') ? 'host' : 'captions'] = pc.dc; return new Response('v=0 answer', { status: 201 }); }
    return f(u, o);
  };
  window.__emit = (kind, evs) => { const dc = window.__rt[kind]; for (const ev of evs) dc?.onmessage?.({ data: JSON.stringify(ev) }); };
};

// a silent microphone (Chrome's own fake one beeps, and the room would hear the human all the time)
const SILENCE = path.join(TMP, 'silence.wav');
{ const n = 48000 * 2, b = Buffer.alloc(44 + n * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40); fs.writeFileSync(SILENCE, b); }
const browser = await chromium.launch({ executablePath: chrome(), headless: !HEADED, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${SILENCE}`, '--autoplay-policy=no-user-gesture-required', '--enable-gpu', '--ignore-gpu-blocklist'] });
const context = await browser.newContext({ viewport: { width: 1512, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' });
await context.grantPermissions(['microphone'], { origin: BASE });
await context.addInitScript(INIT);
const P = await context.newPage();
const errors = [];
P.on('pageerror', (e) => errors.push(e.message));
const cdp = await context.newCDPSession(P);
const bcdp = await browser.newBrowserCDPSession();
await cdp.send('Performance.enable');
await P.goto(BASE);
await sleep(2500);
// join the call (the dock's Join)
await P.getByText('Join', { exact: true }).first().click().catch(async () => { await P.getByLabel('Join the call').first().click(); });
for (let i = 0; i < 60 && !(await P.evaluate(() => !!window.__rt.host)); i++) await sleep(100);
const live = await P.evaluate(() => !!window.__rt.host);
await sleep(3000);

/* ------------------------------------------------------------------ what to read */
const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
async function procs() {
  const { processInfo } = await bcdp.send('SystemInfo.getProcessInfo');
  const rss = (pid) => { try { return Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)]).toString().trim()) * 1024; } catch { return 0; } };
  return processInfo.map((p) => ({ type: p.type, pid: p.id, cpu: p.cpuTime, rss: rss(p.id) }));
}
/** the renderer that draws the room: the one whose CPU and memory are the largest of the renderers */
const sum = (list, type, k) => list.filter((p) => p.type === type).reduce((a, p) => a + p[k], 0);
const rafCount = () => P.evaluate(() => window.__raf);
const clearCount = () => P.evaluate(() => window.__clears);
async function window_(ms) {
  const m0 = await metrics(), p0 = await procs(), r0 = await rafCount(), c0 = await clearCount(), t0 = Date.now();
  await sleep(ms);
  const m1 = await metrics(), p1 = await procs(), r1 = await rafCount(), c1 = await clearCount(), s = (Date.now() - t0) / 1000;
  const cpu = (type) => (sum(p1, type, 'cpu') - sum(p0, type, 'cpu')) / s;
  return {
    seconds: s,
    mainThreadBusy: (m1.TaskDuration - m0.TaskDuration) / s, // share of one core
    script: (m1.ScriptDuration - m0.ScriptDuration) / s,
    layout: (m1.LayoutDuration - m0.LayoutDuration) / s,
    style: (m1.RecalcStyleDuration - m0.RecalcStyleDuration) / s,
    rafPerSec: (r1 - r0) / s,
    picturesPerSec: (c1 - c0) / s,
    rendererCpu: cpu('renderer'), gpuCpu: cpu('GPU'), browserCpu: cpu('browser'),
    rendererRss: sum(p1, 'renderer', 'rss'), gpuRss: sum(p1, 'GPU', 'rss'),
  };
}
async function heap() {
  await cdp.send('HeapProfiler.collectGarbage');
  const m = await metrics();
  const kept = await P.evaluate(() => ({ captions: document.querySelectorAll('[data-caption], .m-word').length }));
  return { heap: m.JSHeapUsedSize, nodes: m.Nodes, listeners: m.JSEventListeners, docs: m.Documents, frames: m.Frames, ...kept };
}
// the app's own names, when the build has its source maps beside it (vite build --sourcemap hidden)
const maps = new Map();
function placeOf(f) {
  const file = f.url.split('/').pop(), name = f.functionName || '(anonymous)';
  if (!file.endsWith('.js')) return `${name}${f.url ? ` ${file}` : ''}`;
  const mapFile = path.join(DIST, 'assets', `${file}.map`);
  if (!maps.has(file)) maps.set(file, fs.existsSync(mapFile) ? new SourceMapConsumer(JSON.parse(fs.readFileSync(mapFile, 'utf8'))) : null);
  const m = maps.get(file), o = m?.originalPositionFor({ line: f.lineNumber + 1, column: f.columnNumber });
  return o?.source ? `${o.name || name} ${o.source.replace(/^.*\/(src|node_modules)\//, '$1/')}:${o.line}` : `${name} ${file}:${f.lineNumber + 1}`;
}
async function profile(ms) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  await sleep(ms);
  const { profile: pr } = await cdp.send('Profiler.stop');
  const dt = pr.timeDeltas, self = new Map(), byId = new Map(pr.nodes.map((n) => [n.id, n]));
  const counts = new Map();
  pr.samples.forEach((id, i) => counts.set(id, (counts.get(id) || 0) + (dt[i] || 0)));
  for (const [id, us] of counts) { const n = byId.get(id), f = n.callFrame; const key = placeOf(f); self.set(key, (self.get(key) || 0) + us); }
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  return [...self.entries()].filter(([k]) => !/^\(idle\)|^\(program\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, us]) => ({ fn: k, ms: Math.round(us / 1000), pct: Math.round((us / total) * 1000) / 10 }));
}

/* ------------------------------------------------------------------ a call going on */
let turn = 0;
const words = 'so the question is whether the annual price shows first and how many plans we really need on the page'.split(' ');
async function humanSays() {
  const id = `h${++turn}`;
  await P.evaluate((id) => window.__emit('host', [{ type: 'input_audio_buffer.speech_started', item_id: id }]), id);
  for (let i = 0; i < 12; i++) { await P.evaluate(([id, w]) => window.__emit('captions', [{ type: 'conversation.item.input_audio_transcription.delta', item_id: id, delta: `${w} ` }]), [id, words[(turn + i) % words.length]]); await sleep(120); }
  await P.evaluate((id) => window.__emit('host', [{ type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: 'So the question is whether the annual price shows first.' }]), id);
}
async function connSays() {
  const id = `v${++turn}`, r = `r${turn}`;
  await P.evaluate(([id, r]) => window.__emit('host', [{ type: 'response.created', response: { id: r } }, { type: 'output_audio_buffer.started', response_id: r }]), [id, r]);
  for (let i = 0; i < 16; i++) { await P.evaluate(([id, w]) => window.__emit('host', [{ type: 'response.output_audio_transcript.delta', item_id: id, delta: `${w} ` }]), [id, words[(turn * 3 + i) % words.length]]); await sleep(110); }
  await P.evaluate(([id, r]) => window.__emit('host', [{ type: 'response.output_audio_transcript.done', item_id: id, transcript: 'Three plans, with the annual price first.' }, { type: 'response.done', response: { id: r, status: 'completed', output: [] } }, { type: 'output_audio_buffer.stopped', response_id: r }]), [id, r]);
}
const AGENTS = ['alpha', 'neon', 'codex'];
async function agentsWork(k) {
  const who = AGENTS[k % AGENTS.length];
  await act('director.status', { state: ['reading', 'thinking', 'writing', 'idle'][k % 4], note: `part ${k}` }, 'director').catch(() => {});
  if (k % 3 === 0) await act('room.chat', { text: `Step ${k}: looked at the ${words[k % words.length]} and wrote it down.` }, who).catch(() => {});
  if (k % 5 === 0) await act('artifact.write', { name: 'pricing-brief.md', content: `${DOC}\n\nEdit ${k}.\n`, base_version: (await act('artifact.read', { name: 'pricing-brief.md' })).version }, 'alpha').catch(() => {});
}

/* ------------------------------------------------------------------ run */
const result = { label: LABEL, live, canvas: !!canvasTab, chrome: chrome().split('/').slice(-1)[0], at: new Date().toISOString() };
console.log(`room ${BASE} live=${live} canvas=${!!canvasTab}`);
await P.screenshot({ path: path.join(OUT, `${LABEL}-call.png`) });
result.idle = await window_(30_000);
result.idleProfile = await profile(10_000);
result.heap0 = await heap();
console.log('idle', result.idle);

result.samples = [];
const end = Date.now() + MINUTES * 60_000;
let k = 0, nextSample = Date.now() + 30_000;
const busy0 = await metrics(), p0 = await procs(), r0 = await rafCount(), c0 = await clearCount(), t0 = Date.now();
while (Date.now() < end) {
  await humanSays(); await sleep(400); await agentsWork(k++); await connSays(); await sleep(900);
  if (Date.now() >= nextSample) { nextSample += 30_000; const h = await heap(); h.t = Math.round((Date.now() - t0) / 1000); result.samples.push(h); console.log('sample', h); }
}
const busy1 = await metrics(), p1 = await procs(), r1 = await rafCount(), c1 = await clearCount(), s = (Date.now() - t0) / 1000;
result.active = { seconds: s, mainThreadBusy: (busy1.TaskDuration - busy0.TaskDuration) / s, rafPerSec: (r1 - r0) / s, picturesPerSec: (c1 - c0) / s, rendererCpu: (sum(p1, 'renderer', 'cpu') - sum(p0, 'renderer', 'cpu')) / s, gpuCpu: (sum(p1, 'GPU', 'cpu') - sum(p0, 'GPU', 'cpu')) / s, turns: turn };
await sleep(4000);
result.heapAfter = await heap();
result.idleAfter = await window_(30_000);
result.idleAfterProfile = await profile(10_000);
await P.screenshot({ path: path.join(OUT, `${LABEL}-after.png`) });
console.log('active', result.active, 'idleAfter', result.idleAfter);

fs.writeFileSync(path.join(OUT, `${LABEL}.json`), JSON.stringify(result, null, 2));
if (canvasTab) {
  await cdp.send('HeapProfiler.collectGarbage'); await sleep(1000);
  result.withCanvas = { procs: await procs(), heap: await heap() };
  // closed by the human's hand (an agent's move would only be a proposal while the human is active)
  await doAction(S.ctx, 'artifact.open', { name: 'pricing-page.html', beside: '', expected_rev: S.ctx.view.get().rev }, { by: 'human', channel: 'app' });
  // a local app off the stage is let go after a minute (B134, lib/keep.ts): measured after that
  await sleep(66_000); await cdp.send('HeapProfiler.collectGarbage'); await sleep(2000);
  result.withoutCanvas = { procs: await procs(), heap: await heap() };
  result.viewAfterClose = S.ctx.view.get().stage;
  await P.screenshot({ path: path.join(OUT, `${LABEL}-closed.png`) });
  result.canvasIdle = await window_(20_000);
}
result.errors = errors.slice(0, 20);
fs.writeFileSync(path.join(OUT, `${LABEL}.json`), JSON.stringify(result, null, 2));
console.log(`wrote ${path.join(OUT, `${LABEL}.json`)}`);
await browser.close().catch(() => {});
await S.close();
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(0);

// Thin host end-to-end (opt-in, network, about $0.01 a run): npm run test:thin
// host.mode "thin" (contract v1.8): no realtime voice. A real server and the built app in headless Chromium, a fake
// microphone playing synthetic speech (macOS `say`), a real transcription-only session with its own turn detection,
// the real thin brain (openai1:gpt-6-luna) and real TTS. Agent engines are the fake runtime (no Claude spend).
// Passes when: the hearing check is answered aloud in the host's voice (a clip the browser plays), a named agent gets
// the floor through the host's own hand_floor, and the M key mutes the mic (the third utterance is never heard).
// Needs: an OpenAI key, app/dist (npm run build), a Chromium (CONN_LIVE_CHROME or the Playwright cache), `say` + ffmpeg.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-thin-'));
const DIR = path.join(TMP, 'session');
const OUT = path.join(ROOT, 'test', 'out');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.CONN_LIVE_FAKE_PROVIDERS;
const { startServer } = await import('../server/index.mjs');

const TURNS = ['Hey, can you hear me?', 'Alpha, can you walk me through the deck?', 'Alpha, stop now please, this should never be heard.'];
const GAPS = [10, 16, 10]; // seconds of silence after each turn (the M key is pressed in the second gap)
const LEAD_S = 7;

function chrome() {
  if (process.env.CONN_LIVE_CHROME) return process.env.CONN_LIVE_CHROME;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  for (const d of dirs) {
    const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    if (fs.existsSync(p)) return p;
  }
  throw new Error('no Chromium found: set CONN_LIVE_CHROME');
}
function speechWav() {
  const wav = path.join(ROOT, 'test/fixtures/thin-three-turns.wav');
  if (fs.existsSync(wav)) return wav;
  const parts = TURNS.map((t, i) => { const f = path.join(TMP, `t${i}.aiff`); execFileSync('say', ['-v', 'Samantha', '-o', f, t]); return f; });
  // the first words wait LEAD_S: the mic file starts with getUserMedia, before the transcription session is up
  const filter = parts.map((_, i) => `[${i}:a]aresample=48000,${i ? '' : `adelay=${LEAD_S * 1000},`}apad=pad_dur=${GAPS[i]}[a${i}]`).join(';') + `;${parts.map((_, i) => `[a${i}]`).join('')}concat=n=${parts.length}:v=0:a=1`;
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...parts.flatMap((f) => ['-i', f]), '-filter_complex', filter, '-ac', '1', wav]);
  return wav;
}

const events = () => fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms, label) {
  const t = Date.now();
  for (;;) { const hit = events().find(pred); if (hit) return hit; if (Date.now() - t > ms) throw new Error(`timed out waiting for ${label}`); await sleep(250); }
}

let S, browser, page;
before(async () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'app/dist/index.html')), 'build the app first: npm run build');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Thin host e2e', room: { ack: false }, runtimes_allowed: ['claude-code'], host: { mode: 'thin' },
    participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
      { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code' },
      { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' }] }));
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test room for the thin host.\n');
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4530 + i, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  browser = await chromium.launch({
    executablePath: chrome(),
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${speechWav()}%noloop`, '--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
});
after(async () => { await browser?.close(); await S?.close(); if (!process.env.KEEP) fs.rmSync(TMP, { recursive: true, force: true }); else console.log(`kept ${TMP}`); });

test('thin host: turns from a transcription session, a spoken hearing check, a hand-off, and M mutes', { timeout: 240000 }, async () => {
  await page.goto(`http://localhost:${S.ctx.port}/`);
  await page.locator('button[aria-label="Join the call"]').first().click(); // exact: the session clock's label also says "join"
  const conn = await until((e) => e.tag === 'CONNECT' && e.data?.mode === 'thin', 30000, 'the thin host connecting');
  console.log(`connect: ${conn.text}`);
  // 1. the hearing check: rule, then a clip in the host's voice that the browser plays
  const heard = await until((e) => e.tag === 'STT' && /hear me/i.test(e.text), 60000, 'the first transcript');
  const stop1 = events().filter((e) => e.tag === 'VAD' && /stopped/.test(e.text) && e.seq < heard.seq).at(-1);
  const th1 = await until((e) => e.tag === 'THIN' && e.data?.turn?.seq === heard.seq, 15000, 'its THIN line');
  console.log(`turn 1: "${heard.text}" -> ${th1.text}`);
  assert.equal(th1.data.mode, 'live'); assert.equal(th1.data.rule, 'hearing');
  const voice = await until((e) => e.tag === 'VOICE' && e.src === 'voice' && e.seq > heard.seq, 15000, 'the host line');
  const started = await until((e) => e.tag === 'CLIP' && e.data?.url === voice.data.url && e.data?.status === 'started', 15000, 'the clip starting in the browser');
  const played = await until((e) => e.tag === 'CLIP' && e.data?.url === voice.data.url && ['played', 'cut', 'dropped'].includes(e.data?.status), 20000, 'the clip fate');
  const t = (e) => Date.parse(e.ts);
  console.log(`  speech stopped -> transcript ${t(heard) - t(stop1)} ms -> THIN ${t(th1) - t(heard)} ms -> line issued ${t(voice) - t(th1)} ms -> audio started ${t(started) - t(voice)} ms (end of speech to sound ${t(started) - t(stop1)} ms); fate ${played.data.status}`);
  assert.equal(played.data.status, 'played');
  assert.equal(started.src, 'voice');
  await sleep(1500);
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, 'thin-e2e-1-listening.png') });
  // 2. a named agent gets the floor, through the host's own hand_floor
  const ask = await until((e) => e.tag === 'STT' && /alpha/i.test(e.text) && /deck|walk/i.test(e.text), 60000, 'the second transcript');
  const th2 = await until((e) => e.tag === 'THIN' && e.data?.turn?.seq === ask.seq, 15000, 'its THIN line');
  console.log(`turn 2: "${ask.text}" -> ${th2.text}`);
  // 3. M mutes the mic before the third utterance plays
  await page.keyboard.press('m');
  assert.equal(th2.data.decision, 'route:alpha');
  const tool = await until((e) => e.tag === 'TOOL' && e.src === 'voice' && e.data?.tool === 'hand_floor' && e.seq > ask.seq, 10000, 'the host hand_floor');
  const granted = await until((e) => e.tag === 'FLOOR' && e.data?.kind === 'granted' && e.data?.to === 'alpha' && e.seq > ask.seq, 10000, 'the floor to Alpha');
  console.log(`  ${tool.text}; ${granted.text}`);
  await sleep(1200);
  await page.screenshot({ path: path.join(OUT, 'thin-e2e-2-floor.png') });
  // one sentence is one task: the human's own "Alpha, ..." and the host's hand-off of it merge (10 Dec)
  const queued = fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    .filter((e) => e.tag === 'TASK' && e.data?.task?.to === 'alpha' && e.data.task.status === 'queued' && !e.data.merged);
  assert.equal(queued.length, 1, `tasks for Alpha: ${queued.map((e) => e.data.task.id).join(', ')}`);
  const muted = await page.evaluate(() => document.body.innerText.match(/Muted|muted/)?.[0] || null);
  console.log(`  after M: "${muted}" on screen`);
  await sleep(22000); // the third utterance plays into a muted mic
  const all = events();
  const third = all.filter((e) => e.tag === 'STT' && /stop now|never be heard/i.test(e.text));
  console.log(`third utterance transcripts while muted: ${third.length}`);
  assert.equal(third.length, 0, 'a muted mic is not heard');
  // nothing tried to start a realtime reply, and nothing failed
  const errs = all.filter((e) => e.tag === 'ERROR');
  for (const e of errs) console.log(`ERROR: ${e.text}`);
  assert.equal(all.filter((e) => e.tag === 'STALL').length, 0, 'no stall asks for a reply that never comes');
  assert.equal(errs.filter((e) => /realtime|thin/i.test(e.text)).length, 0);
  const thin = all.filter((e) => e.tag === 'THIN');
  console.log(`THIN lines: ${thin.length}; thin host spend $${S.ctx.state.counters.thin_host_usd}; room total ~$${S.ctx.state.counters.cost_usd}`);
});

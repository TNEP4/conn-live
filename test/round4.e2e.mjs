// Round 4 replay (opt-in, network, about $0.30 plus one Antigravity answer): npm run test:round4
// The moments Nic raised on 10 Dec, spoken into a real room: the realtime host, the built app in headless Chromium, a fake
// microphone with synthetic speech, real TTS and the real Antigravity engine for Neon.
// 1. a pause in the middle of a request to Neon is one request, and the host does not answer half of it (B46, B59)
// 2. Neon answers aloud, its answer is in the chat without quoting Nic, and no line points at the chat (B58, B59)
// 3. "can you add ..." to the host changes the agenda (B36, B54)
// 4. a short "Done: ..." delivery reaches the chat (Codex review, 10 Dec)
// Needs: an OpenAI key, agy signed in, app/dist (npm run build), a Chromium, macOS `say` + ffmpeg.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-round4-'));
const DIR = path.join(TMP, 'session');
const OUT = path.join(ROOT, 'test', 'out');
process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
delete process.env.CONN_LIVE_FAKE_PROVIDERS;
const { startServer } = await import('../server/index.mjs');

const PARTICIPANTS = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code' },
  { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'antigravity', voice: 'sage', aliases: ['Neon agent'] },
];
const TURNS = [
  ['Neon, in two sentences, what should a school app show parents first', 1.1], // a pause in the middle of the sentence
  ['on the home screen, when a child is behind in math?', 75],
  ['Conn, can you add an agenda item about hiring a designer?', 25],
];
const LEAD_S = 8;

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
  const files = TURNS.map(([text], i) => { const f = path.join(TMP, `${i}.aiff`); execFileSync('say', ['-v', 'Samantha', '-o', f, text]); return f; });
  const wav = path.join(TMP, 'round4.wav');
  const parts = TURNS.map(([, gap], i) => `[${i}:a]aresample=48000${i === 0 ? `,adelay=${LEAD_S * 1000}` : ''},apad=pad_dur=${gap}[t${i}]`);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...files.flatMap((f) => ['-i', f]), '-filter_complex',
    `${parts.join(';')};${TURNS.map((_, i) => `[t${i}]`).join('')}concat=n=${TURNS.length}:v=0:a=1`, '-ac', '1', wav]);
  return wav;
}

const events = () => fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms, label) {
  const t = Date.now();
  for (;;) { const hit = events().find(pred); if (hit) return hit; if (Date.now() - t > ms) throw new Error(`timed out waiting for ${label}`); await sleep(500); }
}
const act = async (name, args, as) => {
  const r = await fetch(`http://localhost:${S.ctx.port}/api/do/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token }, body: JSON.stringify({ args, ...(as ? { as } : {}) }) });
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};

let S, browser, page;
before(async () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'app/dist/index.html')), 'build the app first: npm run build');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({
    schema: 1, title: 'Round 4 replay', playbook: 'think', research: { verify: false }, names: { human: 'Nic' }, runtimes_allowed: ['antigravity', 'claude-code'],
    participants: PARTICIPANTS }));
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. What parents see first\n2. Decide\n');
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test room about a school app for parents.\n');
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4600 + i, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  browser = await chromium.launch({ executablePath: chrome(),
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${speechWav()}%noloop`, '--autoplay-policy=no-user-gesture-required'] });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
});
after(async () => {
  if (process.env.CONN_LIVE_KEEP) { fs.rmSync(process.env.CONN_LIVE_KEEP, { recursive: true, force: true }); fs.cpSync(DIR, process.env.CONN_LIVE_KEEP, { recursive: true }); }
  await browser?.close(); await S?.close(); fs.rmSync(TMP, { recursive: true, force: true });
});

test('round 4: a paused request stays one, Neon talks, the host does the agenda, a short answer is kept', { timeout: 300000 }, async () => {
  await page.goto(`http://localhost:${S.ctx.port}/`);
  await page.locator('button[aria-label="Join the call"]').first().click();
  const at = (e) => Date.parse(e.ts);
  const short = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

  await until((e) => e.tag === 'STT' && /math/i.test(e.text), 60000, 'the second half of the request');
  const spoke = await until((e) => e.tag === 'VOICE' && e.src === 'neon' && e.text.length > 60, 110000, 'Neon answering aloud').catch((e) => e);
  await page.screenshot({ path: path.join(OUT, 'round4-neon.png') }).catch(() => {});
  const agendaTurn = await until((e) => e.tag === 'STT' && /designer/i.test(e.text), 100000, 'the agenda request');
  const added = await until((e) => e.tag === 'AGENDA' && e.seq > agendaTurn.seq, 25000, 'the agenda changing').catch((e) => e);

  const { task } = await S.ctx.tasks.create({ to: 'director', ask: 'How many slides does the deck have?' }, 'human');
  await S.ctx.tasks.deliver(task.id, { summary: 'Done: the deck has 8 slides and the cover is new.' }, 'director');
  const kept = await page.getByText('the deck has 8 slides').first().waitFor({ state: 'attached', timeout: 10000 }).then(() => true, () => false);
  await page.screenshot({ path: path.join(OUT, 'round4-end.png') });

  const all = events();
  for (const e of all.filter((x) => /^(VAD|STT|SAY|VOICE|CLIP|PREEMPT|TOOL|TASK|FLOOR|CHAT|AGENDA|ERROR|BARGE|JOB\+|ANSWER|ACK)$/.test(x.tag)))
    console.log(`${((at(e) - at(all[0])) / 1000).toFixed(1).padStart(6)} ${e.tag} ${e.src}: ${short(e.text)}`);
  assert.ok(!(spoke instanceof Error), spoke?.message);
  assert.ok(all.some((e) => e.tag === 'CLIP' && e.src === 'neon' && e.text === 'played' && e.seq > spoke.seq), "Neon's answer was played to the end");
  // the voice model may hear one turn or two; either way it is one request, whole
  const asks = S.ctx.tasks.list().filter((x) => x.to === 'neon' && x.from === 'human');
  assert.equal(asks.length, 1, 'the pause did not split the request in two');
  assert.match(S.ctx.tasks.askOf(asks[0]), /school app[\s\S]*math/i, 'Neon got the whole sentence');
  const first = all.find((e) => e.tag === 'TASK' && e.src === 'human');
  assert.ok(!all.some((e) => e.tag === 'SAY' && e.seq > first.seq && e.seq < agendaTurn.seq), 'the host never spoke over the request or the answer');
  assert.ok(!(added instanceof Error), added?.message);
  assert.ok(!all.some((e) => /^(SAY|VOICE|CHAT)$/.test(e.tag) && /(in|see) the chat/i.test(e.text)), 'nobody points at the chat');
  assert.ok(!all.some((e) => e.tag === 'CHAT' && e.src === 'neon' && /Nic|Answering/.test(e.text.slice(0, 40))), "Neon's card does not quote Nic back");
  assert.ok(kept, 'a short "Done: ..." answer reaches the chat');
  assert.equal(all.filter((e) => e.tag === 'ERROR').length, 0, 'no errors');
});

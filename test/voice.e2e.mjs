// Voice end-to-end (opt-in, network, ~$0.10): npm run test:voice
// A real server and the built app in headless Chromium, a fake microphone playing synthetic speech (macOS `say`),
// and a real OpenAI Realtime session. Passes when the room hears the human, the voice agent answers out loud,
// and the agent drives the shared screen (choices card or view change) through the action registry. Live captions:
// the human's words must reach the caption line before the voice session hears the turn end.
// v1.2: a director steer sent the moment the voice's first reply is created must reach the voice (and, when nobody has
// heard that reply yet, replace it); no "no active response" ERROR may appear.
// Needs: an OpenAI key, app/dist (npm run build), a Chromium (CONN_LIVE_CHROME or the Playwright cache), macOS `say` + ffmpeg.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-voice-'));
const DIR = path.join(TMP, 'session');
const OUT = path.join(ROOT, 'test', 'out');
process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
delete process.env.CONN_LIVE_FAKE_PROVIDERS;
const { startServer } = await import('../server/index.mjs');

const SPEECH = 'Hi. I want to think through which market we should launch in first, the US or Europe. '
  + 'Can you put three ways of framing it on screen as options I can pick from?';
const PICK = 'Let us go with the first option.';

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

// Two turns in one file (Chrome plays a fake mic file once with %noloop): the ask, 30 s of silence while the agent
// answers and shows the card, then the pick.
function speechWav() {
  const wav = path.join(ROOT, 'test/fixtures/two-turns.wav');
  if (fs.existsSync(wav)) return wav;
  fs.mkdirSync(path.dirname(wav), { recursive: true });
  const a = path.join(TMP, 'a.aiff'), b = path.join(TMP, 'b.aiff');
  execFileSync('say', ['-v', 'Samantha', '-o', a, SPEECH]);
  execFileSync('say', ['-v', 'Samantha', '-o', b, PICK]);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', a, '-i', b, '-filter_complex',
    '[0:a]aresample=48000,apad=pad_dur=30[x];[1:a]aresample=48000,apad=pad_dur=10[y];[x][y]concat=n=2:v=0:a=1', '-ac', '1', wav]);
  return wav;
}

const events = () => fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, ms, label) {
  const t = Date.now();
  for (;;) { const hit = events().find(pred); if (hit) return hit; if (Date.now() - t > ms) throw new Error(`timed out waiting for ${label}`); await sleep(500); }
}

let S, browser, page;
before(async () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'app/dist/index.html')), 'build the app first: npm run build');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Voice e2e', playbook: 'think', research: { verify: false } }));
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Which market first\n2. Decide\n');
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test room. The human is choosing a first launch market for a small software product.\n');
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4590 + i, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  browser = await chromium.launch({
    executablePath: chrome(),
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${speechWav()}%noloop`, '--autoplay-policy=no-user-gesture-required'],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  // record when the human's words first show in the caption line (polled, wall clock like events.jsonl)
  await page.addInitScript(() => {
    const seen = (window.__captions = { first: null, listening: null, samples: [] });
    setInterval(() => {
      const text = [...document.querySelectorAll('[aria-live="polite"]')].map((n) => n.textContent || '').join(' ');
      if (!seen.listening && /listening\.\.\./.test(text)) seen.listening = Date.now();
      if (/market|launch|europe/i.test(text)) {
        if (!seen.first) seen.first = { at: Date.now(), text };
        if (seen.samples.at(-1)?.text !== text && seen.samples.length < 40) seen.samples.push({ at: Date.now(), text: text.slice(0, 160) });
      }
    }, 50);
  });
});
after(async () => { await browser?.close(); await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

// v1.2 steer timing: the director steers the instant the voice starts its first reply to the human
const STEER = 'Begin your very next sentence with the exact words "Quick note:" and then carry on exactly as you planned.';
const steer = { at: 0, status: 0 };
function armSteer() {
  let stopped = false;
  S.ctx.bus.onEmit((ev) => {
    if (ev.tag === 'VAD' && ev.text === 'speech stopped') stopped = true;
    if (steer.at || !stopped || ev.tag !== 'RT' || ev.text !== 'response.created') return;
    steer.at = Date.now();
    void fetch(`http://localhost:${S.ctx.port}/api/do/room.steer`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token }, body: JSON.stringify({ args: { text: STEER, respond: 'no' } }) })
      .then((r) => { steer.status = r.status; });
  });
}

test('a spoken turn: heard, answered aloud, and the agent drives the screen', { timeout: 240000 }, async () => {
  armSteer();
  await page.goto(`http://localhost:${S.ctx.port}/`);
  await page.locator('button[aria-label="Join the call"]').first().click(); // exact: the session clock's label also says "join"
  const heard = await until((e) => e.tag === 'STT' && /market|europe|launch/i.test(e.text), 90000, 'the human transcript');
  // live captions: a caption session connected, and the human's words were on screen before the turn ended
  const capConnect = events().find((e) => e.tag === 'CONNECT' && e.data?.captions);
  assert.ok(capConnect, 'the live captions session should connect');
  const stops = events().filter((e) => e.tag === 'VAD' && /stopped/.test(e.text) && e.seq < heard.seq);
  const stopAt = Date.parse(stops.at(-1)?.ts || heard.ts); const sttAt = Date.parse(heard.ts);
  const startAt = Date.parse(events().find((e) => e.tag === 'VAD' && /started/.test(e.text))?.ts || heard.ts);
  const cap = await page.evaluate(() => window.__captions);
  console.log(`live captions: ${capConnect.text}\n  first words on screen ${cap.first ? cap.first.at - startAt : 'never'} ms after speech started, ${cap.first ? stopAt - cap.first.at : '?'} ms before speech stopped (logged), ${cap.first ? sttAt - cap.first.at : '?'} ms before the final STT; "listening..." shown ${cap.listening ? `${cap.listening - startAt} ms after speech started` : 'never'}`);
  for (const x of cap.samples.slice(0, 12)) console.log(`  +${x.at - startAt} ms: ${x.text}`);
  assert.ok(cap.first, 'the human caption never showed their words');
  assert.ok(cap.first.at < stopAt, 'a live caption should show before the voice session hears the turn end');
  const said = await until((e) => e.tag === 'SAY' && e.seq > heard.seq, 60000, 'the voice agent speaking');
  const drove = await until((e) => (e.tag === 'TOOL' || e.tag === 'ACTION' || e.tag === 'CHOICE') && /choices|view|show_choices|set_view/i.test(`${e.text} ${JSON.stringify(e.data || {})}`), 60000, 'a screen action');
  await sleep(2500);
  fs.mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, 'voice-e2e.png') });
  const cards = fs.readdirSync(path.join(DIR, 'artifacts')).filter((f) => f.endsWith('.choices.json'));
  console.log(`heard: ${heard.text}\nsaid: ${said.text}\ndrove: ${drove.tag} ${drove.text}\nchoices cards: ${cards.join(', ') || 'none'}`);
  assert.ok(said.text.length > 0);
  assert.ok(cards.length > 0, 'the agent should have shown a choices card');
  // Turn two: the spoken pick is recorded on the card through pick_choice.
  const pickHeard = await until((e) => e.tag === 'STT' && /first option|go with/i.test(e.text), 60000, 'the spoken pick');
  await until((e) => e.seq > pickHeard.seq && (e.tag === 'CHOICE' || /pick_choice|choices\.pick/.test(`${e.text} ${JSON.stringify(e.data || {})}`)), 45000, 'the pick recorded');
  const card = JSON.parse(fs.readFileSync(path.join(DIR, 'artifacts', cards[0]), 'utf8'));
  console.log(`picked: ${JSON.stringify(card.picked)}`);
  assert.ok(card.picked.length === 1, 'one option picked on the card');
  await sleep(2000);
  await page.screenshot({ path: path.join(OUT, 'voice-e2e-picked.png') });

  // v1.2: the steer landed in the browser; when the reply had no audio yet it was replaced, never heard
  const all = events();
  const st = all.find((e) => e.tag === 'STEER');
  const landed = all.find((e) => e.tag === 'RT' && e.data?.steer && !e.data.whisper);
  const pre = all.find((e) => e.tag === 'PREEMPT');
  const stT = st ? Date.parse(st.ts) : 0;
  const audio = all.find((e) => e.tag === 'RT' && e.text === 'audio started' && Date.parse(e.ts) >= stT);
  const sayAfter = all.filter((e) => e.tag === 'SAY' && Date.parse(e.ts) >= stT);
  const usedIt = sayAfter.find((e) => /quick note/i.test(e.text));
  console.log(`steer: POST ${steer.status}, sent ${st ? stT - steer.at : '?'} ms after response.created; landed: ${landed ? `${landed.data.how} ${Date.parse(landed.ts) - stT} ms after the steer` : 'never'}; `
    + `pre-empted: ${pre ? `yes (${Date.parse(pre.ts) - stT} ms)` : 'no'}; first audio after the steer: ${audio ? `${Date.parse(audio.ts) - stT} ms` : 'none'}; `
    + `"Quick note" ${usedIt ? `said ${Date.parse(usedIt.ts) - stT} ms after the steer` : 'not said'}${sayAfter[0] ? `; first reply after it: "${sayAfter[0].text.slice(0, 90)}"` : ''}`);
  for (const e of all.filter((x) => Date.parse(x.ts) >= stT - 2000 && Date.parse(x.ts) <= stT + 4000 && /^(RT|PREEMPT|SAY|BARGE|STEER|TOOL)$/.test(x.tag)))
    console.log(`  ${String(Date.parse(e.ts) - stT).padStart(6)} ms ${e.tag} ${e.src}: ${String(e.text).slice(0, 80)}`);
  assert.equal(steer.status, 200);
  assert.ok(landed, 'the steer reached the voice in the browser (conn.steer)');
  if (pre) assert.ok(!all.some((e) => e.tag === 'BARGE' && e.data?.response_id === pre.data.response_id), 'a pre-emption is not logged as a barge-in');
  const cancelErrors = all.filter((e) => e.tag === 'ERROR' && /no active response/i.test(e.text));
  assert.equal(cancelErrors.length, 0, 'no "no active response" ERROR');
});

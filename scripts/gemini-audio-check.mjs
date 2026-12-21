#!/usr/bin/env node
// B213: a browser check of the Gemini host's audio path (app/src/lib/voice/gemini-link.ts) in Chromium:
// - the player through the loopback peer connection (the host's voice reaches the <audio> element as a WebRTC remote
//   track, which Chrome's echo cancellation sees, as OpenAI's voice does); its started/stopped reports; clear;
// - the B143 opener hold on the loopback's receiver (jitterBufferTarget);
// - the mic worklet (16 kHz PCM16, 40 ms chunks).
//   node scripts/gemini-audio-check.mjs                      fake devices, headless: no sound, no permission prompt
//   node scripts/gemini-audio-check.mjs --devices <name>     real devices: <name> must be a loopback audio device (its
//     output feeds its input, e.g. BlackHole): the host's voice is played into it through the loopback and through
//     plain Web Audio, and the mic's level is read with echo cancellation off and on. macOS asks once for the mic.
// CHROME=<path to a Chrome or Chromium binary> if Playwright's own is not installed.
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const di = process.argv.indexOf('--devices');
const MODE = di > 0 ? 'devices' : 'fake';
const DEVICE = di > 0 ? process.argv[di + 1] : '';
const si = process.argv.indexOf('--speech');
const { chromium } = await import('playwright-core');
const strip = (f) => stripTypeScriptTypes(fs.readFileSync(path.join(REPO, 'app/src/lib/voice', f), 'utf8'), { mode: 'transform' });
const files = {
  '/voice/gemini-link': strip('gemini-link.ts'),
  '/voice/gemini': strip('gemini.ts'),
  '/audio': 'let ctx; export const audioCtx = () => (ctx ??= new AudioContext());',
  '/': '<!doctype html><html><body><script type="module">import * as L from "/voice/gemini-link"; window.L = L; window.ready = true;</script></body></html>',
};
// a speech-like test signal when no recording is given: 3 s of syllable-paced, gliding tones
function synth() {
  const rate = 24000, n = rate * 3, pcm = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) { const t = i / rate; const env = Math.max(0, Math.sin(Math.PI * ((t * 4) % 1))); pcm.writeInt16LE(Math.round(9000 * env * Math.sin(2 * Math.PI * (180 + 60 * Math.sin(t * 3)) * t * 3)), i * 2); }
  const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
const wav = si > 0 ? fs.readFileSync(process.argv[si + 1]) : synth();
const args = ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'];
if (MODE === 'fake') args.push('--use-fake-device-for-media-stream');
const browser = await chromium.launch({ headless: true, args, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const page = await browser.newPage();
await page.route('http://localhost:9917/**', (route) => {
  const p = new URL(route.request().url()).pathname;
  if (p === '/speech.wav') return route.fulfill({ status: 200, contentType: 'audio/wav', body: wav });
  if (!(p in files)) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({ status: 200, contentType: p === '/' ? 'text/html' : 'text/javascript', body: files[p] });
});
page.on('console', (m) => { if (process.env.VERBOSE) console.log('page:', m.text()); });
await page.goto('http://localhost:9917/');
await page.waitForFunction(() => window.ready);
const out = await page.evaluate(async ({ MODE, DEVICE }) => {
  const L = window.L; const res = {};
  const ctx = new AudioContext();
  await ctx.resume();
  // a remote stream's level, every 10 ms
  const meter = (stream) => { const src = ctx.createMediaStreamSource(stream); const an = ctx.createAnalyser(); an.fftSize = 512; src.connect(an); const buf = new Float32Array(512); return () => { an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; return Math.sqrt(s / buf.length); }; };
  const tone = (ms, hz = 440) => { const n = Math.round(24000 * ms / 1000); const b = new Int16Array(n); for (let i = 0; i < n; i++) b[i] = Math.round(Math.sin(2 * Math.PI * hz * i / 24000) * 12000); let s = ''; const u = new Uint8Array(b.buffer); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let receiver, remote;
  const loop = await L.loopback(ctx, (r, s) => { receiver = r; remote = s; });
  for (let i = 0; i < 100 && !remote; i++) await sleep(20);
  const el = new Audio(); el.srcObject = remote; await el.play().catch(() => {});
  const level = meter(remote);
  const events = [];
  const player = new L.PcmPlayer(ctx, loop.input, (state, resp) => events.push({ state, resp, t: performance.now() }));
  // 1) the player through the loopback: sound arrives, started/stopped are reported
  async function onset(holdMs) {
    if (receiver && 'jitterBufferTarget' in receiver) receiver.jitterBufferTarget = holdMs;
    await sleep(holdMs ? 1500 : 300);
    const t = performance.now(); player.push('r' + holdMs, tone(800)); player.end('r' + holdMs);
    while (performance.now() - t < 4000) { if (level() > 0.05) return Math.round(performance.now() - t); await sleep(5); }
    return null;
  }
  res.onset_ms = await onset(0);
  await sleep(1200);
  res.held_onset_ms = await onset(400);
  await sleep(1500);
  res.player_events = events.map((e) => e.state + ':' + e.resp);
  res.jitterBufferTarget = receiver && 'jitterBufferTarget' in receiver;
  if (receiver) receiver.jitterBufferTarget = null;
  // 2) clear cuts the sound at once
  const t2 = performance.now(); player.push('c', tone(2000)); await sleep(500); player.clear(); const cutAt = performance.now();
  let silentAfter = null; while (performance.now() - cutAt < 1500) { if (level() < 0.01) { silentAfter = Math.round(performance.now() - cutAt); break; } await sleep(5); }
  res.clear_silent_after_ms = silentAfter;
  // 3) the mic worklet: 16 kHz PCM16 in 40 ms chunks
  const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const chunks = []; const stop = await L.micTap(ctx, mic, (b64) => chunks.push(b64));
  await sleep(1000); stop();
  res.mic_chunks_per_s = chunks.length; res.mic_chunk_bytes = chunks[0] ? atob(chunks[0]).length : 0;
  mic.getTracks().forEach((t) => t.stop());
  // 4) echo: the host's voice played (a) through the loopback into an <audio> element, (b) by plain Web Audio, into a
  //    loopback audio device whose input is the mic; the mic's level with echo cancellation on, and off
  if (MODE === 'devices') {
    const devs = await navigator.mediaDevices.enumerateDevices();
    res.devices = devs.map((d) => `${d.kind}:${d.label}`);
    const inDev = devs.find((d) => d.kind === 'audioinput' && d.label.includes(DEVICE));
    const outDev = devs.find((d) => d.kind === 'audiooutput' && d.label.includes(DEVICE));
    if (!inDev || !outDev) { res.echo = 'no loopback device ' + DEVICE; return res; }
    const speech = await ctx.decodeAudioData(await (await fetch('/speech.wav')).arrayBuffer());
    async function trial(path, aec) {
      const m = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: inDev.deviceId }, echoCancellation: aec, noiseSuppression: false, autoGainControl: false } });
      const lv = meter(m);
      const octx = new AudioContext(); await octx.resume();
      let stopPlay;
      if (path === 'loopback') {
        let rs; const lp = await L.loopback(octx, (_r, s) => { rs = s; });
        for (let i = 0; i < 100 && !rs; i++) await sleep(20);
        const a = new Audio(); a.srcObject = rs; await a.setSinkId(outDev.deviceId); await a.play();
        const src = octx.createBufferSource(); src.buffer = speech; src.connect(lp.input); src.start();
        stopPlay = () => { src.stop(); a.pause(); lp.close(); };
      } else {
        await octx.setSinkId(outDev.deviceId);
        const src = octx.createBufferSource(); src.buffer = speech; src.connect(octx.destination); src.start();
        stopPlay = () => src.stop();
      }
      await sleep(1500); // the canceller converges
      let sum = 0, n = 0; const t = performance.now(); while (performance.now() - t < 5000) { const v = lv(); sum += v * v; n++; await sleep(10); }
      stopPlay(); m.getTracks().forEach((x) => x.stop()); await octx.close();
      return +(20 * Math.log10(Math.sqrt(sum / n) + 1e-9)).toFixed(1);
    }
    res.echo_dbfs = {};
    for (const p of ['loopback', 'webaudio']) for (const aec of [false, true]) { res.echo_dbfs[`${p}${aec ? '+aec' : ''}`] = await trial(p, aec); await sleep(500); }
  }
  return res;
}, { MODE, DEVICE });
console.log(JSON.stringify(out, null, 1));
await browser.close();
const ok = out.onset_ms !== null && out.player_events.join() === 'started:r0,stopped:r0,started:r400,stopped:r400' && out.clear_silent_after_ms !== null && out.mic_chunk_bytes === 1280 && out.mic_chunks_per_s >= 20;
process.exitCode = ok ? 0 : 1;

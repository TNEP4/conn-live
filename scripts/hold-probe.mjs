#!/usr/bin/env node
// Opener hold probe (backlog B143). The app holds the host's first audio back in the WebRTC jitter buffer
// (RTCRtpReceiver.jitterBufferTarget) until its first words have passed the meta and filler checks, then lets it go.
// Does the hold take, how much later does the first sound play, and how fast does the delay drain once it is let go?
// A loopback in Chromium: one peer sends short tone bursts over continuous silence (as the realtime server sends
// between replies), the other receives them into Web Audio; each burst's onset is timed on both sides.
//
//   node scripts/hold-probe.mjs [holdMs=400] [idleMs=2000]        no network, no key, no cost.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const HOLD = Number(process.argv[2]) || 400;
const IDLE = Number(process.argv[3]) || 2000; // how long the hold is on before the first audio
function chrome() { // as test/thin.e2e.mjs
  if (process.env.CONN_LIVE_CHROME) return process.env.CONN_LIVE_CHROME;
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  for (const d of dirs) {
    const p = path.join(cache, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    if (fs.existsSync(p)) return p;
  }
  throw new Error('no Chromium found: set CONN_LIVE_CHROME');
}
const browser = await chromium.launch({ executablePath: chrome(), headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'] });
const page = await browser.newPage();
await page.setContent('<html><body></body></html>');
const out = await page.evaluate(async ([HOLD, IDLE]) => {
  const ctx = new AudioContext();
  await ctx.resume();
  const osc = ctx.createOscillator(); osc.frequency.value = 440;
  const gate = ctx.createGain(); gate.gain.value = 0;
  const dest = ctx.createMediaStreamDestination();
  osc.connect(gate).connect(dest); osc.start();
  const a = new RTCPeerConnection(); const b = new RTCPeerConnection();
  a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate);
  b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate);
  let receiver = null; let an = null;
  const got = new Promise((res) => {
    b.ontrack = (e) => {
      receiver = e.receiver;
      const el = document.createElement('audio'); el.srcObject = e.streams[0]; el.muted = true; void el.play().catch(() => {});
      an = ctx.createAnalyser(); an.fftSize = 256; ctx.createMediaStreamSource(e.streams[0]).connect(an);
      res();
    };
  });
  a.addTrack(dest.stream.getAudioTracks()[0], dest.stream);
  await a.setLocalDescription(); await b.setRemoteDescription(a.localDescription);
  await b.setLocalDescription(); await a.setRemoteDescription(b.localDescription);
  await got;
  const supported = 'jitterBufferTarget' in RTCRtpReceiver.prototype;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const buf = new Float32Array(256);
  const loud = () => { an.getFloatTimeDomainData(buf); let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v)); return p > 0.05; };
  // wait for silence, start a burst of `len` ms, return ms until the receiver hears it
  async function burst(len = 120) {
    while (loud()) await sleep(5);
    const t0 = performance.now();
    gate.gain.setValueAtTime(0.8, ctx.currentTime); gate.gain.setValueAtTime(0, ctx.currentTime + len / 1000);
    while (!loud()) { if (performance.now() - t0 > 3000) return null; await sleep(2); }
    return Math.round(performance.now() - t0);
  }
  const med = (xs) => { const s = xs.filter((x) => x !== null).sort((p, q) => p - q); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const set = (ms) => { receiver.jitterBufferTarget = ms; };
  await sleep(1500); // settle
  const res = { supported };
  // A: no hold
  set(null); await sleep(1500);
  const base = []; for (let i = 0; i < 6; i++) { base.push(await burst()); await sleep(600); }
  res.base_ms = med(base);
  // B: held while idle (set long before the reply)
  const idle = []; for (let i = 0; i < 5; i++) { set(null); await sleep(1500); set(HOLD); await sleep(IDLE); idle.push(await burst()); }
  res.held_idle_ms = med(idle);
  // C: held only from response.created (about 700 ms before the first audio)
  const late = [];
  for (let i = 0; i < 5; i++) { set(null); await sleep(1500); set(HOLD); await sleep(700); late.push(await burst()); }
  res.held_from_created_ms = med(late);
  // D: held while idle, let go as the first audio starts (the opener cleared late): how fast does it drain?
  // bursts every 250 ms after the let-go show the delay shrinking back to the baseline
  set(HOLD); await sleep(2000);
  const drain = [];
  { const first = burst(); await sleep(150); set(null); drain.push(await first); }
  for (let i = 0; i < 12; i++) { await sleep(150); drain.push(await burst(60)); }
  res.drain_ms = drain;
  // E: held while idle, let go 300 ms before the first audio (the opener cleared before any sound): what is left?
  const early = [];
  for (let i = 0; i < 5; i++) { set(HOLD); await sleep(2000); set(null); await sleep(300); early.push(await burst()); }
  res.let_go_early_ms = med(early);
  // F (B163): the tail. A muted reply plays on into the held buffer for seconds; once the server stops it, how long does
  // the receiver go on sounding it? (the app lifted the mute LOCAL_DRAIN_MS after the stop: what was left was heard)
  async function tail(len) {
    while (loud()) await sleep(5);
    gate.gain.setValueAtTime(0.8, ctx.currentTime);
    await sleep(len);
    gate.gain.setValueAtTime(0, ctx.currentTime);
    const t0 = performance.now();
    let last = t0;
    while (performance.now() - last < 150 && performance.now() - t0 < 3000) { if (loud()) last = performance.now(); await sleep(2); }
    return Math.round(last - t0);
  }
  const tailFree = []; for (let i = 0; i < 4; i++) { set(null); await sleep(1500); tailFree.push(await tail(2000)); }
  res.tail_free_ms = med(tailFree);
  const tailHeld = []; for (let i = 0; i < 4; i++) { set(HOLD); await sleep(IDLE); tailHeld.push(await tail(2000)); }
  res.tail_held_ms = med(tailHeld); res.tail_held_all = tailHeld;
  const st = await receiver.getStats(); st.forEach((s) => { if (s.type === 'inbound-rtp') res.jitterBufferTargetDelay = s.jitterBufferTargetDelay; });
  return res;
}, [HOLD, IDLE]);
await browser.close();
console.log(JSON.stringify({ hold_ms: HOLD, ...out }, null, 1));
console.log(`added at the first sound: held while idle +${out.held_idle_ms - out.base_ms} ms, held from response.created +${out.held_from_created_ms - out.base_ms} ms, let go 300 ms early +${out.let_go_early_ms - out.base_ms} ms; still sounding after a 2 s stream stops: ${out.tail_free_ms} ms free, ${out.tail_held_ms} ms held`);

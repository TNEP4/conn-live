#!/usr/bin/env node
// The handover bench (B93, B96; docs/specs/b96-handover.md): how long after the human's last word the room takes the
// turn, whether it cuts a thought, and what cuts an agent that is speaking, with and without a loud fan.
//
//   node scripts/handover-bench.mjs record [--out traces.json] [--scenes request,thought] [--snr none,10,0]
//        [--filter near_field,far_field,off] [--eagerness low,medium] [--stt]     network, about $0.02 a minute of audio
//   node scripts/handover-bench.mjs judge traces.json [--rows]                     offline: old rules and new on the same traces
//   node scripts/handover-bench.mjs live [same options]                            network: the new rules really close the turns
//
// `record` plays synthetic speech (scripts/handover-audio.mjs) in real time into a host session (the room's own turn
// detection, no reply ever asked for) and a live-captions session, and keeps every event with its time, plus the mic
// level. `judge` runs the app's own decision code (app/src/lib/voice/handover.ts) over them. Never prints a key.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openaiKey } from '../server/config.mjs';
import { captionsSession } from '../server/realtime.mjs';
import { CLIP_MS, CLIP_TEXT, RATE, rms, scene, SCENES, voiceBand } from './handover-audio.mjs';
import { HANDOVER, lineBetween, VoiceLevel } from '../app/src/lib/voice/handover.ts';
import { Interim } from '../app/src/lib/voice/interim.ts';
import { TurnKeeper } from '../app/src/lib/voice/turn.ts';

const STEP = 50; // ms: one audio frame, one level sample, one look at the turn
const dbOf = (x) => 20 * Math.log10(Math.max(1e-5, rms(x) / 32768));
const noise = (f) => (f && f !== 'off' ? { type: f } : null);

async function connect(url, session, on) {
  const ws = new WebSocket(url, ['realtime', `openai-insecure-api-key.${openaiKey()}`]);
  const wait = {};
  ws.addEventListener('message', (m) => { const e = JSON.parse(m.data); wait[e.type]?.(e); on(e); });
  await new Promise((res, rej) => { wait['session.created'] = res; ws.addEventListener('error', () => rej(new Error('could not connect'))); ws.addEventListener('close', () => rej(new Error('closed'))); });
  const ready = new Promise((res) => { wait['session.updated'] = res; });
  ws.send(JSON.stringify({ type: 'session.update', session })); await ready;
  return ws;
}

/** One scene through the provider. `live`: the new rules commit the turn as the app would. */
export async function play(job, { live = false, stt = false, patienceMs = 800 } = {}) {
  const x = scene({ ...SCENES[job.scene], ...job });
  const events = []; let t0 = 0; const now = () => Math.round(performance.now() - t0);
  const push = (type, o) => events.push({ t: now(), type, ...o });
  const host = await connect('wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1', { type: 'realtime', audio: { input: { format: { type: 'audio/pcm', rate: RATE },
    ...(stt || live ? { transcription: { model: 'gpt-transcribe' } } : {}), noise_reduction: noise(job.filter),
    turn_detection: { type: 'semantic_vad', eagerness: job.eagerness || 'low', create_response: false, interrupt_response: true } } } }, (e) => {
    if (e.type === 'input_audio_buffer.speech_started') push('start', { id: e.item_id });
    if (e.type === 'input_audio_buffer.speech_stopped') push('stop', { id: e.item_id });
    if (e.type === 'conversation.item.input_audio_transcription.completed') push('final', { id: e.item_id, text: e.transcript });
    if (e.type === 'error') push('error', { text: e.error?.message });
  });
  const cs = captionsSession({}).session; cs.audio.input.noise_reduction = noise(job.filter);
  const cap = await connect('wss://api.openai.com/v1/realtime?intent=transcription', cs, (e) => {
    if (e.type === 'conversation.item.input_audio_transcription.delta') push('word', { id: e.item_id, text: e.delta });
    if (e.type === 'conversation.item.input_audio_transcription.completed') push('sentence', { id: e.item_id, text: e.transcript });
  });
  const buf = Buffer.from(x.pcm.buffer); const F = (RATE * 2 * STEP) / 1000; const db = [];
  const band = voiceBand(x.pcm);
  const w = watcher({ patienceMs, leak: job.leak }); let seen = 0; const acts = [];
  t0 = performance.now();
  for (let i = 0, n = 0; i + F <= buf.length; i += F, n += 1) {
    const a = JSON.stringify({ type: 'input_audio_buffer.append', audio: buf.subarray(i, i + F).toString('base64') });
    host.send(a); cap.send(a);
    db.push(Math.round(dbOf(band.subarray(i / 2, (i + F) / 2)) * 10) / 10);
    for (; seen < events.length; seen += 1) { w.event(events[seen]); if (events[seen].type === 'stop') cap.send('{"type":"input_audio_buffer.commit"}'); }
    for (const act of w.look(now(), db.at(-1))) {
      acts.push(act);
      if (act.act === 'finish' || act.act === 'take') cap.send('{"type":"input_audio_buffer.commit"}');
      if (act.act === 'take' && live) host.send('{"type":"input_audio_buffer.commit"}');
    }
    const d = t0 + (n + 1) * STEP - performance.now(); if (d > 0) await new Promise((r) => setTimeout(r, d));
  }
  await new Promise((r) => setTimeout(r, 1500)); host.close(); cap.close();
  return { ...job, end: Math.round(x.end), spans: x.spans.map((s) => ({ from: Math.round(s.from), to: Math.round(s.to), text: s.text })), events, db, ...(live ? { live, acts } : {}) };
}

/** The app's own turn keeper (app/src/lib/voice/turn.ts), on events instead of a browser. */
export function watcher({ patienceMs = 800, tune = HANDOVER, leak = null } = {}) {
  const words = new Interim(); const level = new VoiceLevel(); let clock = 0; let out = []; let ended = 0; let playing = true; let from = 0;
  const note = (act, o = {}) => out.push({ t: clock, act, ...o });
  const keeper = new TurnKeeper({ now: () => clock, listening: () => true, captions: () => true, heard: () => ({ text: words.text(), lastWordAt: words.lastWordAt, finished: words.finishedText() }),
    voiceAt: () => level.at || null, clear: () => level.clear, names: () => ['Alpha', 'Conn'], patienceMs: () => patienceMs },
  { finish: () => note('finish'), cut: () => { playing = false; note('barge', { text: words.text() }); },
    take: (t, v) => { note('take', { why: v.why, cls: v.cls, text: words.text() }); keeper.stopped(t.id, true); words.stop(clock); ended = clock; },
    judged: (_t, v, text) => note(v.act, { why: v.why, cls: v.cls, text }) }, tune);
  // the leaking line starts 1.5 s into the scene; hums leak over a line the recognizers never hear. B223: ducked, as the app
  // ducks every clip on his first sound (the host's thresholds cut it)
  const over = () => (leak && playing ? { kind: 'clip', ducked: true, line: () => (leak === 'echo' ? lineBetween(CLIP_TEXT, from - 1500, clock - 1500, CLIP_MS) : ''), playing: () => playing && (leak !== 'echo' || clock < CLIP_MS + 1500) } : null);
  const start = (id, t) => { from = t; keeper.started(id, over()); words.start(id, t); };
  return {
    event(e) {
      clock = e.t;
      if (e.type === 'word') words.delta(e.id, e.text, e.t);
      if (e.type === 'sentence') words.completed(e.id, String(e.text || ''), e.t);
      if (e.type === 'start') start(e.id, e.t);
      if (e.type === 'stop' && keeper.stopped(e.id)) words.stop(e.t);
      if (e.type === 'final') keeper.final(e.id, String(e.text || ''));
    },
    look(now, db) {
      clock = now; out = []; const voice = level.push(db, now);
      // a replayed trace: the detector never reopened because it never closed; the voice going on is the new turn
      if (ended && voice && now - ended > 300 && (!keeper.turn || keeper.turn.closedAt)) { start(`again-${now}`, now); ended = 0; }
      keeper.look(); return out;
    },
  };
}

/* ------------------------------------------------------------------ old rules and new, over one trace */

const TRAILING_OLD = /(?:,|\.\.\.|…|\b(?:and|but|so|or|like|well|because|um+|uh+|hmm+|the|a|an|to|of|that|then))\s*$/i;
const LEAD_OLD = /^(?:what|why|how|when|where|who|whom|whose|which|can|could|would|will|should|is|are|was|were|do|does|did|have|has|right|agree)\b/i;
// B46's effectivePatience, frozen here as the "before"
function patienceOld(ms, text) {
  if (ms <= 0) return 0; const t = text.trim();
  if (!t || TRAILING_OLD.test(t)) return ms;
  return /\?\s*$/.test(t) || (t.split(/\s+/).length >= 3 && LEAD_OLD.test(t)) ? Math.min(ms, 150) : ms;
}
export function before(tr) {
  const patience = (tr.eagerness || 'low') === 'low' ? 800 : 0; const out = []; let from = null;
  const ev = tr.events.filter((e) => e.type === 'start' || e.type === 'stop');
  for (const [i, e] of ev.entries()) {
    const next = ev[i + 1];
    if (e.type === 'start') { from = e; const stop = next?.type === 'stop' ? next.t : Infinity; if (tr.leak && !out.some((o) => o.act === 'barge' && o.t > e.t) && stop - e.t >= 900) out.push({ t: e.t + 900, act: 'barge' }); continue; }
    const text = tr.events.filter((x) => x.type === 'word' && x.t <= e.t && x.t >= (from?.t ?? 0) - 1000).map((x) => x.text).join('');
    const at = e.t + patienceOld(patience, text);
    if (!(next && next.t < at)) out.push({ t: at, act: 'reply', text });
  }
  return out;
}
export function after(tr, opts = {}) {
  const w = watcher({ patienceMs: (tr.eagerness || 'low') === 'low' ? 800 : 0, leak: tr.leak, ...opts }); const out = []; let i = 0;
  for (let n = 0; n < tr.db.length; n += 1) {
    const now = (n + 1) * STEP;
    for (; i < tr.events.length && tr.events[i].t <= now; i += 1) w.event(tr.events[i]);
    out.push(...w.look(now, tr.db[n]));
  }
  return out;
}
// a reply's first sound comes at least this long after it is asked for (11 Dec log: 0.6 to 1.3 s after response.created);
// the human going on before that drops it unheard
const SOUND_MS = 700; const DETECT_MS = 250;
/** -> { handover: ms after the last word (null: never), cuts: replies that came before the human was done, barge } */
export function score(tr, acts) {
  const replies = acts.filter((a) => a.act === 'reply');
  const spoke = tr.spans.length > 0;
  return { handover: spoke ? (replies.find((r) => r.t >= tr.end)?.t ?? NaN) - tr.end : null, cuts: replies.filter((r) => r.t < tr.end).length,
    heard: replies.filter((r) => r.t < tr.end && !tr.spans.some((s) => s.to > r.t && s.from + DETECT_MS < r.t + SOUND_MS)).length, bargeMs: spoke && tr.leak ? (acts.find((a) => a.act === 'barge' && a.t > tr.spans[0].from)?.t ?? NaN) - tr.spans[0].from : null,
    falseReplies: spoke ? 0 : replies.length, barge: acts.filter((a) => a.act === 'barge' && !(spoke && a.t > tr.spans[0].from)).length };
}

const pct = (xs, p) => { const s = xs.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN; };
const sec = (ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : 'never');
function report(traces, rows) {
  const groups = new Map(); const one = (x) => `${sec(x.handover ?? NaN)} early ${x.cuts} heard ${x.heard} agent cut ${x.barge}${x.bargeMs !== null ? ` (real ${sec(x.bargeMs)})` : ''} idle ${x.falseReplies}`;
  for (const tr of traces) {
    const b = score(tr, before(tr)); const a = score(tr, tr.live ? tr.acts : after(tr));
    if (rows) console.log([tr.scene + (tr.leak ? `:${tr.leak}${tr.leakDb}` : ''), `snr ${tr.snr ?? 'clean'}`, tr.filter, tr.eagerness].join(' ').padEnd(46), `before ${one(b)}`.padEnd(66), `after ${one(a)}`);
    const k = `${tr.leak ? `${SCENES[tr.scene].kind} over an agent (${tr.leak})` : `${SCENES[tr.scene].kind}: ${tr.scene}`} | ${tr.eagerness}`;
    (groups.get(k) ?? groups.set(k, []).get(k)).push({ b, a });
  }
  console.log(`\n${'scene | eagerness'.padEnd(40)} runs | handover: before median, worst -> after | reply begun mid-thought (heard): before -> after | agent cut by noise | real cut-in heard after | noise answered`);
  for (const [k, g] of groups) {
    const h = (s, f, p) => sec(pct(g.map((x) => x[s][f]), p)); const sum = (s, f) => g.filter((x) => x[s][f]).length; const both = (f) => `${sum('b', f)} -> ${sum('a', f)}`;
    const miss = (s, f) => { const n = g.filter((x) => Number.isNaN(x[s][f])).length; return n ? ` (${n} never)` : ''; };
    const real = g.some((x) => x.b.bargeMs !== null) ? `${h('b', 'bargeMs', 0.5)}${miss('b', 'bargeMs')} -> ${h('a', 'bargeMs', 0.5)}, worst ${h('a', 'bargeMs', 1)}${miss('a', 'bargeMs')}` : '-';
    const over = g.some((x) => x.b.handover !== null) ? `${h('b', 'handover', 0.5)}, ${h('b', 'handover', 1)}${miss('b', 'handover')} -> ${h('a', 'handover', 0.5)}, ${h('a', 'handover', 1)}${miss('a', 'handover')}` : '-';
    console.log(`${k.padEnd(40)} ${String(g.length).padStart(4)} | ${over} | ${sum('b', 'cuts')} (${sum('b', 'heard')}) -> ${sum('a', 'cuts')} (${sum('a', 'heard')}) | ${both('barge')} | ${real} | ${both('falseReplies')}`);
  }
}

/* ------------------------------------------------------------------ the command line */

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [cmd, ...argv] = process.argv.slice(2);
  const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
  const list = (n, d) => String(opt(n, d)).split(',').filter(Boolean);
  if (cmd === 'judge') report(JSON.parse(fs.readFileSync(argv[0], 'utf8')), argv.includes('--rows'));
  else if (cmd === 'record' || cmd === 'live') {
    if (!openaiKey()) { console.error('no OpenAI key'); process.exit(1); }
    const jobs = [];
    for (const name of list('scenes', Object.keys(SCENES).join(','))) for (const snr of list('snr', 'none,10,0')) for (const filter of list('filter', 'near_field')) for (const eagerness of list('eagerness', 'low')) {
      const base = { scene: name, snr: snr === 'none' ? null : Number(snr), filter, eagerness };
      if (['noise', 'interrupt'].includes(SCENES[name].kind)) for (const leak of list('leaks', 'echo:-12,echo:-20,hums:-6,hums:-18')) { const [k, d] = leak.split(':'); jobs.push({ ...base, leak: k, leakDb: Number(d) }); } else jobs.push(base);
    }
    const out = []; let i = 0; let minutes = 0;
    await Promise.all(Array.from({ length: Number(opt('parallel', 12)) }, async () => {
      while (i < jobs.length) { const j = jobs[i++]; try { const r = await play(j, { live: cmd === 'live', stt: argv.includes('--stt'), patienceMs: j.eagerness === 'low' ? 800 : 0 }); out.push(r); minutes += r.db.length * STEP / 60000; } catch (e) { console.error('failed', JSON.stringify(j), e.message); } }
    }));
    out.sort((a, b) => jobs.findIndex((j) => j.scene === a.scene && j.snr === a.snr && j.filter === a.filter && j.eagerness === a.eagerness && j.leakDb === a.leakDb && j.leak === a.leak) - jobs.findIndex((j) => j.scene === b.scene && j.snr === b.snr && j.filter === b.filter && j.eagerness === b.eagerness && j.leakDb === b.leakDb && j.leak === b.leak));
    if (opt('out')) fs.writeFileSync(opt('out'), JSON.stringify(out));
    report(out, argv.includes('--rows'));
    console.log(`\n${out.length} scenes, ${minutes.toFixed(1)} min of audio: about $${(minutes * (0.017 + (cmd === 'live' || argv.includes('--stt') ? 0.0045 : 0))).toFixed(2)}`);
  } else { console.error('usage: handover-bench.mjs record|judge|live ...'); process.exit(2); }
}

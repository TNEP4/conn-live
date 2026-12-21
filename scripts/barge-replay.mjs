#!/usr/bin/env node
// B235: how fast an agent that is speaking stops when the human talks over it, before and after, on a room's own events.
//   node scripts/barge-replay.mjs <session dir> [--rows] [--json]
// Every sound of his that began over an agent (the host's voice, or a clip of the director, Alpha, Codex; the room logged
// "<human>'s sound began over X: ducked"): before is what the room did (its duck cut, plus the 120 ms fade on a clip, or the
// clip playing on to its end); after is the sound played again through the app's own turn keeper
// (app/src/lib/voice/turn.ts) on a 50 ms clock with B235's rules (a 400 ms run of strong voice in the mic's level cuts
// it, cleared at once; the human was on AirPods, a mic at the mouth). The events hold no level trace (from S17 the duck reports
// carry run_ms and voiced_ms), so his voice is taken as strong from the detector's start to its stop, and the captions'
// words as landing when the room logged them (the words that cut the agent, else the final transcript). The false barges
// are an upper bound for the same reason: in Test 5 none of them had 800 ms of voice in its first 1.2 s.
// Out: per sound, the time from his sound to the agent going silent, and a summary: how many agents spoke on more than
// 0.5 s over him (the scorecard's B124 bar), the longest, the median. A sound with no words (a breath, a "yeah") is a
// false barge: before, the line played on ducked; after, it is cut and picked up where it stopped (B93), and the gap is
// counted.
import fs from 'node:fs';
import path from 'node:path';
import { HANDOVER } from '../app/src/lib/voice/handover.ts';
import { TurnKeeper } from '../app/src/lib/voice/turn.ts';

export const STEP = 50;
export const BAR_MS = 500; // the scorecard's TALK_OVER_MS
const BEFORE = { tuning: { ...HANDOVER, bargeRunMs: 0 }, fadeMs: 120, near: false, name: 'before' };
const AFTER = { tuning: HANDOVER, fadeMs: 0, near: true, name: 'after' };

const T = (e) => Date.parse(e.ts);

/** The sounds of his that began over an agent: { item, start, stop, by, line, end (the clip's natural end), words: [{ at, text }], final, actual } */
export function barges(events, human = 'human') {
  const vs = new Map(); const ve = new Map(); const stt = new Map(); const cutWords = new Map(); const actual = new Map(); const dropped = new Set();
  const clips = []; // { start, end, text, who }
  const open = new Map();
  for (const e of events) {
    const d = e.data || {};
    if (e.tag === 'VAD' && e.src === human && d.item_id) (/started/.test(e.text) ? vs : ve).set(d.item_id, T(e));
    if (e.tag === 'STT' && e.src === human && d.item_id && !d.unsure) stt.set(d.item_id, { at: T(e), text: String(d.text ?? e.text) });
    if (e.tag === 'RT' && e.src === human && /^the agent speaking is cut by: "(.*)"$/.test(e.text)) cutWords.set(T(e), e.text.match(/"(.*)"/)[1]);
    if (e.tag === 'RT' && d.duck === 'cut' && d.item_id) actual.set(d.item_id, { after_ms: d.after_ms, why: d.why, fade_ms: d.fade_ms ?? 0 });
    if (e.tag === 'RT' && d.verdict === 'drop' && d.item_id) dropped.add(d.item_id);
    if (e.tag === 'CLIP' && d.url) {
      if ((d.status || e.text) === 'started') open.set(d.url, { start: T(e), text: d.text || '', who: e.src });
      else if (open.has(d.url)) { clips.push({ ...open.get(d.url), end: T(e), status: d.status || e.text }); open.delete(d.url); }
    }
  }
  const out = [];
  for (const e of events) {
    const d = e.data || {};
    if (!(e.tag === 'RT' && d.duck === 'on' && d.item_id)) continue;
    const item = d.item_id; const start = vs.get(item) ?? T(e); const stop = ve.get(item) ?? null;
    const clip = d.who ? clips.find((c) => c.who === d.who && c.start <= T(e) && c.end >= T(e) - 50) : null;
    const words = [];
    for (const [at, text] of cutWords) if (at >= start && (stop === null || at <= stop + 3000)) words.push({ at, text });
    const f = stt.get(item);
    out.push({ item, start, stop, by: d.who || 'voice', line: clip?.text || '', end: clip && clip.status !== 'cut' ? clip.end : null,
      words: words.sort((a, b) => a.at - b.at), final: f || null, actual: actual.get(item) || null, spoke: !dropped.has(item) && !!f?.text?.trim() });
  }
  return out;
}

/** One sound through the turn keeper with one set of rules: when the agent went silent (ms after his sound began), and how */
export function replay(b, rules) {
  let now = 0; let cutAt = null; let why = null;
  const rel = (at) => at - b.start;
  const stopAt = b.stop === null ? Infinity : rel(b.stop);
  const endAt = b.end === null ? Infinity : rel(b.end);
  const heard = () => { const w = b.words.filter((x) => rel(x.at) <= now).at(-1); return w ? { text: w.text, lastWordAt: rel(w.at), finished: false } : { text: '', lastWordAt: 0, finished: false }; };
  const k = new TurnKeeper(
    { now: () => now, listening: () => true, captions: () => true, heard, voiceAt: () => (now <= stopAt ? now : stopAt), clear: () => true, nearMic: () => rules.near, names: () => ['Claude', 'Alpha', 'Codex', 'Conn'], patienceMs: () => 800 },
    { finish() {}, take() {}, cut: (t) => { if (cutAt === null) { cutAt = now; why = t.heard ? 'words' : 'a voice'; } }, judged() {} },
    rules.tuning);
  k.started(b.item, { kind: b.by === 'voice' ? 'voice' : 'clip', line: () => b.line, playing: () => cutAt === null && now < endAt, ducked: true });
  for (now = STEP; now <= Math.min(20_000, Math.max(stopAt, 0) + 3000) && cutAt === null && now < endAt; now += STEP) {
    if (now >= stopAt && !k.turn?.closedAt) k.stopped(b.item);
    if (b.final && rel(b.final.at) <= now && k.turn && k.turn.final === null) k.final(b.item, b.final.text);
    k.look();
  }
  const fade = b.by === 'voice' ? 0 : rules.fadeMs;
  if (cutAt !== null) return { silent_ms: cutAt + fade, cut: true, why };
  return { silent_ms: Number.isFinite(endAt) ? Math.max(0, endAt) : null, cut: false, why: 'played on' };
}

/** Over him: how long the agent went on while he spoke (silence, capped by his own speech end; a sound with no words is no talk-over) */
const over = (b, r) => (!b.spoke || r.silent_ms === null ? 0 : Math.min(r.silent_ms, b.stop === null ? r.silent_ms : b.stop - b.start));

/** What the room really did (the log): silent at the cut plus its fade, else at the clip's end; null: not known */
function logged(b) {
  if (b.actual) return { silent_ms: b.actual.after_ms + (b.actual.fade_ms || 0), cut: true, why: `logged: ${b.actual.why}` };
  if (b.end !== null) return { silent_ms: Math.max(0, b.end - b.start), cut: false, why: 'logged: played on' };
  return null;
}

export function measure(events) {
  const rows = barges(events).map((b) => {
    // before: what the room did when the log says it; the old rules replayed only where it does not (they assume his
    // voice was heard all along, so they read faster than the room really was: 1320 ms where the log has 1675 and 1931)
    const before = logged(b) || replay(b, BEFORE); const after = replay(b, AFTER);
    return { at: new Date(b.start).toTimeString().slice(0, 8), by: b.by, spoke: b.spoke, words: b.final?.text?.slice(0, 60) || '', actual_ms: b.actual ? b.actual.after_ms + (b.actual.fade_ms || 0) : null,
      before_ms: before.silent_ms, before_how: before.why, after_ms: after.silent_ms, after_how: after.why, over_before_ms: over(b, before), over_after_ms: over(b, after),
      false_barge: !b.spoke && after.cut };
  });
  const sum = (key) => {
    const xs = rows.filter((r) => r.spoke).map((r) => r[key]).sort((a, b) => a - b);
    return { over_bar: xs.filter((x) => x > BAR_MS).length, longest_ms: xs.at(-1) ?? null, median_ms: xs.length ? xs[Math.floor((xs.length - 1) / 2)] : null, n: xs.length };
  };
  return { rows, before: sum('over_before_ms'), after: sum('over_after_ms'), false_barges: rows.filter((r) => r.false_barge).length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!dir) { console.error('usage: barge-replay.mjs <session dir> [--rows] [--json]'); process.exit(2); }
  const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const m = measure(events);
  if (process.argv.includes('--json')) { console.log(JSON.stringify(m, null, 1)); process.exit(0); }
  if (process.argv.includes('--rows')) for (const r of m.rows) console.log(`${r.at} ${r.by.padEnd(8)} ${r.spoke ? 'words' : 'none '} logged ${String(r.actual_ms ?? '-').padStart(5)} | before ${String(r.before_ms ?? '-').padStart(5)} ms (${r.before_how}) | after ${String(r.after_ms ?? '-').padStart(5)} ms (${r.after_how})${r.false_barge ? ' FALSE BARGE: picked up' : ''}  "${r.words}"`);
  const line = (k) => `${k.padEnd(6)} agents on over him for more than ${BAR_MS} ms: ${m[k].over_bar} of ${m[k].n}; longest ${m[k].longest_ms} ms; median ${m[k].median_ms} ms`;
  console.log(line('before')); console.log(line('after'));
  console.log(`after: ${m.false_barges} sound(s) with no words cut a line, which then picks up where it stopped (B93)`);
}

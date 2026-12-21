#!/usr/bin/env node
// Replays a room's events.jsonl through the holding lines (server/holding.mjs) on a virtual clock and counts the lines
// it would say (B132). The holding lines the room really said (HOLDING events, their VOICE and CLIP, the statuses the
// room set for agents) are taken out first, so the module decides afresh from the same human turns, tasks, statuses
// and speech.
//   node scripts/holding-replay.mjs <session dir> [path to a holding.mjs, default this checkout's] [--why]
// Prints the lines with their times and the count. Approximate: the floor and the host's speech are rebuilt from the
// log's own events (VAD, audio started/stopped, response.created/done, clips started and ended, room.say lines being
// rendered, from each action's span); the walkthrough's state and the floor's holder and requests from the WALK and
// FLOOR lines (B157).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const why = process.argv.includes('--why'); // also print each turn the room kept quiet on, and why (B157)
const [dir, modArg] = process.argv.slice(2).filter((a) => a !== '--why');
if (!dir) { console.error('usage: holding-replay.mjs <session dir> [holding.mjs]'); process.exit(2); }
const mod = modArg ? path.resolve(modArg) : path.join(path.dirname(fileURLToPath(import.meta.url)), '../server/holding.mjs');

// ---------- a virtual clock ----------
let now = 0;
const timers = [];
const realDateNow = Date.now;
globalThis.setTimeout = (fn, ms = 0) => { const t = { at: now + Math.max(0, ms), fn, unref() { return t; }, ref() { return t; } }; timers.push(t); return t; };
globalThis.clearTimeout = (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
Date.now = () => now;
const iso = (ms) => new Date(ms).toISOString();

const { createHolding } = await import(pathToFileURL(mod).href);

const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
const people = config.participants || [];
const nameOf = (id) => people.find((p) => p.id === id)?.name || id;
const hostId = (people.find((p) => p.kind === 'voice' && (p.role === 'host' || p.host)) || people.find((p) => p.kind === 'voice'))?.id || 'voice';
const all = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

// what the room's own holding lines produced: left out, so the module decides again
const heldUrls = new Set(all.filter((e) => e.tag === 'VOICE' && e.data?.holding).map((e) => e.data.url));
const input = all.filter((e) => e.tag !== 'HOLDING' && !(e.tag === 'VOICE' && e.data?.holding) && !(e.tag === 'CLIP' && heldUrls.has(e.data?.url)) && !(e.tag === 'STATUS' && e.data?.via === 'holding'));
const original = all.filter((e) => e.tag === 'HOLDING' && e.data?.text);

// ---------- the room as the module reads it ----------
const tasks = new Map(); const statuses = {}; let director = null; let walk = null;
const listeners = [];
const recent = [];
const playing = new Set();
// a room.say being rendered (actions.mjs sayChains): from its action's real start (the ACTION line is written when the
// action returns, its span says when it began) to the line's VOICE (issued before the action returns, or after it when
// the line waited for the floor), else to the action's end
const RENDER_MS = 8_000;
const renders = [];
for (const e of all) {
  if (e.tag !== 'ACTION' || !/^room\.say\b/.test(e.text || '')) continue;
  const end = Date.parse(e.ts); const start = end - (parseInt(e.dur, 10) || 0);
  const voice = all.find((v) => v.tag === 'VOICE' && v.src === e.src && !v.data?.holding && Date.parse(v.ts) >= start && Date.parse(v.ts) <= end + RENDER_MS);
  renders.push([start, voice ? Date.parse(voice.ts) : end]);
}
const sayChains = { get size() { return renders.filter(([a, b]) => now >= a && now < b).length; } };
const said = [];
const ctx = {
  config, directorId: people.find((p) => p.mode === 'director')?.id || 'director', humanId: people.find((p) => p.kind === 'human')?.id || 'human',
  state: {}, live: () => true, floorClosed: false, nameOf, chatPost: () => {},
  rtState: { speaking: false, responding: false }, floor: { clips: playing }, floorRequests: [], sayChains,
  // B157: the walkthrough and the floor holder, rebuilt from the WALK and FLOOR lines
  walk: { state: () => walk }, turns: { speechStoppedAt: 0 }, humanTalkingAt: 0,
  tasks: { list: ({ open } = {}) => [...tasks.values()].filter((t) => !open || ['queued', 'accepted', 'working'].includes(t.status)) },
  memory: {
    info: () => ({ statuses, director }),
    setDirector: (st, by) => { const entry = { ...st, at: iso(now), by }; if (by === ctx.directorId) director = entry; else statuses[by] = entry; push({ ts: iso(now), src: by, tag: 'STATUS', text: `${nameOf(by)}: ${st.state}`, data: entry }); },
  },
  bus: { recent, emit: (src, tag, text, o = {}) => push({ ts: iso(now), src, tag, text, data: o.data }), onEmit: (fn) => listeners.push(fn) },
};
const quiet = [];
function push(e) { if (e.tag === 'HOLDING' && e.data?.silent && e.src === 'system' && !original.includes(e)) quiet.push({ at: now, text: e.text });
  recent.push(e); if (recent.length > 400) recent.shift(); for (const fn of listeners) fn(e); return e; }

function apply(e) {
  const d = e.data || {};
  if (e.tag === 'TASK' && d.task?.id) tasks.set(d.task.id, d.task);
  if (e.tag === 'STATUS') { if (e.src === ctx.directorId) director = d; else statuses[e.src] = d; }
  if (e.tag === 'VAD' && e.text === 'speech started') ctx.humanTalkingAt = now;
  if (e.tag === 'VAD' && e.text === 'speech stopped') { ctx.humanTalkingAt = 0; ctx.turns.speechStoppedAt = now; }
  if (e.src === hostId && e.tag === 'RT') {
    if (e.text === 'audio started') ctx.rtState.speaking = true;
    if (e.text === 'audio stopped') ctx.rtState.speaking = false;
    if (e.text === 'response.created') ctx.rtState.responding = true;
    if (e.text.startsWith('response.done')) ctx.rtState.responding = false;
  }
  if (e.tag === 'BARGE' && e.src === hostId) ctx.rtState.speaking = false;
  if (e.tag === 'CLIP' && d.url) { if (d.status === 'started') playing.add(d.url); else playing.delete(d.url); }
  if (e.tag === 'WALK' && d.walkthrough && d.status) walk = { id: d.walkthrough, by: e.src, status: d.status };
  if (e.tag === 'FLOOR' && d.state) { ctx.floor.to = d.state.holder || undefined; ctx.floorRequests = (d.state.requests || []).map((who) => ({ who })); }
}

const holding = createHolding(ctx, {
  say: (by, text) => {
    said.push({ at: now, text });
    push({ ts: iso(now), src: by, tag: 'VOICE', text, data: { ack: true, holding: true, url: `/replay/${said.length}` } });
  },
});

// ---------- run ----------
const settle = async () => { for (let i = 0; i < 5; i++) await null; }; // the module says its line a microtask later
const runTimers = async (until) => {
  for (;;) {
    timers.sort((a, b) => a.at - b.at);
    const t = timers[0];
    if (!t || t.at > until) break;
    timers.shift(); now = t.at; t.fn(); await settle();
  }
};
for (const e of input) {
  const at = Date.parse(e.ts);
  await runTimers(at);
  now = at;
  apply(e);
  push(e);
  // a finished human turn (the transcript), as realtime.mjs hands it over; not an echo the app was unsure of
  if (e.tag === 'STT' && e.src === ctx.humanId && !e.data?.unsure) holding.onTurn(e.text);
}
await runTimers(now + 120_000);
Date.now = realDateNow;

const clock = (ms) => new Date(ms).toISOString().slice(11, 19);
console.log(`replay of ${path.basename(dir)} through ${path.relative(process.cwd(), mod) || mod}`);
for (const s of said) console.log(`  ${clock(s.at)}  ${s.text}`);
if (why) for (const q of quiet) console.log(`  ${clock(q.at)}  (quiet) ${q.text}`);
console.log(`holding lines said: ${said.length} (the call itself: ${original.length})`);

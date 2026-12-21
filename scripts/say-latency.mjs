#!/usr/bin/env node
// B119: how fast an agent's line is heard, measured from a session's own events (no API call).
//
//   node scripts/say-latency.mjs <session-dir>... [--json]
//
// For every room.say that was spoken: the render (from the call to its clip's VOICE, issued on the first audio bytes, B66)
// and the first sound (its clip's CLIP started, counted from the call; the call is the ACTION's end less its duration).
// Lines that waited behind someone (first sound over 3 s) are counted apart: that is the floor, not the speech.
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const json = args.includes('--json');
const dirs = args.filter((a) => !a.startsWith('--'));
if (!dirs.length) { console.error('usage: node scripts/say-latency.mjs <session-dir>... [--json]'); process.exit(1); }

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const p90 = (a) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.9))] : null);

export function measure(dir) {
  const rows = [];
  const lines = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean);
  const ev = []; for (const l of lines) { try { ev.push(JSON.parse(l)); } catch { /* a torn line */ } }
  const started = new Map(); const voiced = new Map();
  for (const e of ev) if (e.tag === 'CLIP' && e.data?.status === 'started' && !started.has(e.data.url)) started.set(e.data.url, Date.parse(e.ts));
  for (const e of ev) if (e.tag === 'VOICE' && e.data?.url && !voiced.has(e.data.url)) voiced.set(e.data.url, { at: Date.parse(e.ts), text: String(e.text || '') });
  for (const e of ev) {
    const d = e.data || {};
    if (e.tag !== 'ACTION' || d.action !== 'room.say' || !d.result?.url || !e.dur) continue;
    const t0 = Date.parse(e.ts) - parseInt(e.dur, 10); // the call (the action's end, less its duration)
    const v = voiced.get(d.result.url); // its clip issued: the first audio bytes are in (B66)
    const render = v ? v.at - t0 : parseInt(e.dur, 10);
    const s = started.get(d.result.url);
    // chars: what was rendered (after the cap, or a list's spoken version); written: what the agent sent
    rows.push({ chars: v ? v.text.length : String(d.args?.text || '').length, written: String(d.args?.text || '').length, render_ms: render, sound_ms: s ? s - t0 : null });
  }
  return rows;
}

const all = dirs.flatMap((d) => measure(d).map((r) => ({ ...r, session: path.basename(d) })));
const free = all.filter((r) => r.sound_ms !== null && r.sound_ms <= 3000);
const out = {
  lines: all.length,
  render_ms: { median: median(all.map((r) => r.render_ms)), p90: p90(all.map((r) => r.render_ms)), min: Math.min(...all.map((r) => r.render_ms)), max: Math.max(...all.map((r) => r.render_ms)) },
  render_short_ms: median(all.filter((r) => r.chars <= 170).map((r) => r.render_ms)),
  first_sound_free_floor_ms: { n: free.length, median: median(free.map((r) => r.sound_ms)), max: free.length ? Math.max(...free.map((r) => r.sound_ms)) : null },
  waited_behind_someone: all.filter((r) => r.sound_ms !== null && r.sound_ms > 3000).length,
};
if (json) console.log(JSON.stringify({ ...out, rows: all }, null, 2));
else {
  console.log(`${out.lines} spoken lines in ${dirs.length} session${dirs.length === 1 ? '' : 's'}`);
  console.log(`render to first audio bytes: median ${out.render_ms.median} ms, p90 ${out.render_ms.p90} ms (${out.render_ms.min} to ${out.render_ms.max}); lines up to 170 characters: median ${out.render_short_ms} ms`);
  console.log(`call to first sound, floor free: median ${out.first_sound_free_floor_ms.median} ms, max ${out.first_sound_free_floor_ms.max} ms (n ${out.first_sound_free_floor_ms.n}); ${out.waited_behind_someone} waited behind someone`);
}

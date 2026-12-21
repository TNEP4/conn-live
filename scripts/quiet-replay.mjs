#!/usr/bin/env node
// B143 replay: a room's events.jsonl through the host's quiet rules (app/src/lib/voice/logic.ts). For each human turn
// (STT): would the host be asked for a reply, or is the turn another agent's or praise only (quietTurn)? For each host
// line (SAY): would the guard mute it on its opener before the opener hold lets its audio go (hostGuard, openerSettled)?
// B157: for each host tool call, would its result be the whole answer, so the line after it is never asked for (the
// agenda shown or closed again once agreed; a note of a turn that was another agent's: server/floor.mjs turnFor, with
// the walkthrough rebuilt from the WALK lines)? Words only otherwise: the timing, the floor and the server's routing are
// not replayed.
//   node scripts/quiet-replay.mjs <session dir> [...more]      prints each decision and the counts
import fs from 'node:fs';
import path from 'node:path';
import { hostGuard, openerSettled, quietTurn } from '../app/src/lib/voice/logic.ts';
import { CONN_ALIASES, HOST_ALIASES } from '../server/config.mjs';
import { turnFor } from '../server/floor.mjs';

const dirs = process.argv.slice(2);
if (!dirs.length) { console.error('usage: quiet-replay.mjs <session dir> [...]'); process.exit(2); }
const total = { turns: 0, others: 0, ack: 0, says: 0, muted: 0, cant: 0, tool: 0 };
for (const dir of dirs) {
  let config; let lines;
  try { config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); lines = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean); } catch { continue; }
  const people = config.participants || [];
  const h = people.find((p) => p.kind === 'voice' && (p.role === 'host' || p.host)) || people.find((p) => p.kind === 'voice');
  if (!h) continue;
  // the host's names as the room fills them in (B158: its role, "live agent", and Conn's own, whatever the room stored)
  const host = [...new Set([h.name, ...(h.aliases || []), ...(h.name === 'Conn' ? CONN_ALIASES : []), ...HOST_ALIASES].filter(Boolean))];
  const ok = (p) => p.id !== h.id && p.kind === 'agent' && (p.mode === 'director' || p.id === config.director || !!p.voice);
  const others = people.filter(ok).map((p) => [p.name, ...(p.aliases || [])].filter(Boolean));
  const all = people.filter((p) => p.id !== h.id && p.kind !== 'human').flatMap((p) => [p.name, ...(p.aliases || [])]).filter(Boolean);
  const names = [...host, ...all];
  let asked = false;
  // B157: the room as turnFor reads it
  const room = { config: { participants: people.map((p) => (p.id === h.id ? { ...p, aliases: host.slice(1) } : p)) }, humanId: people.find((p) => p.kind === 'human')?.id || 'human',
    humanTurns: [], bus: { recent: [] }, rtState: { preempted: new Set() }, walk: { state: () => walk } };
  let walk = null; let agreed = false; let batch = null; // the host's tool calls since its last reply was done
  console.log(`\n# ${path.basename(dir)}`);
  for (const l of lines) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    const text = String(e.data?.text ?? e.text ?? '');
    const at = Date.parse(e.ts) || 0;
    room.bus.recent.push(e); if (room.bus.recent.length > 400) room.bus.recent.shift();
    if (e.tag === 'WALK' && e.data?.walkthrough && e.data.status) walk = { by: e.src, status: e.data.status };
    if (e.tag === 'PREEMPT' && e.data?.response_id) room.rtState.preempted.add(e.data.response_id);
    if (e.tag === 'STT' && e.src === room.humanId && !e.data?.unsure) { room.humanTurns.push({ text: String(e.text || ''), at }); batch = null; }
    if (e.src === h.id && e.tag === 'RT' && /^response\.done\b/.test(e.text || '')) batch = [];
    if (e.tag === 'TOOL' && e.src === h.id) {
      // as the app's runTools: the batch is the whole answer only when every call in it applied and is a screen change
      // or says no_reply; the B157 ones are the agenda again once agreed and a note of another agent's turn
      const name = String(e.data?.tool || String(e.text || '').split(' ')[0]);
      const res = e.data?.result || {};
      const okd = e.data?.ok !== false && !res.error && res.applied !== false && res.ok !== false;
      const why = !okd ? null : name === 'show_agenda' && agreed ? 'the agenda again' : name === 'record_note' && turnFor(room, at) ? `a note of ${turnFor(room, at)}'s turn` : null;
      if (name === 'show_agenda' && okd && e.data?.args?.open === false && (e.data?.by || e.src) === h.id) agreed = true;
      (batch ??= []).push({ name, why, quiet: okd && (!!why || name === 'set_view' || name === 'set_ui') });
      if (why) { total.tool += 1; console.log(`${e.ts.slice(11, 19)} tool  quiet  ${e.text.slice(0, 60)} (${why})`); }
      continue;
    }
    // the line the batch's continuation said: never asked for now, when the whole batch is quiet and B157 made it so
    if (batch?.length && e.tag === 'SAY' && e.src === h.id) {
      const gone = batch.every((c) => c.quiet) && batch.some((c) => c.why);
      batch = null;
      if (gone) { console.log(`${e.ts.slice(11, 19)} say   gone   ${String(e.text).slice(0, 100)}`); total.says += 1; total.gone = (total.gone || 0) + 1; continue; }
    }
    if (e.tag === 'STT' && e.src !== h.id && !e.data?.unsure) {
      total.turns += 1;
      const q = quietTurn(text, { host, others, all, asked });
      if (q) { total[q] += 1; console.log(`${e.ts.slice(11, 19)} turn  ${q.padEnd(6)} ${text.slice(0, 110)}`); }
    } else if (e.tag === 'SAY' && e.src === h.id) {
      total.says += 1;
      const words = text.split(' ');
      const resp = { id: 'r', at: 0, audio: false, tool: false, cancelled: false };
      let muted = 0; let why = null;
      for (let i = 1; i <= words.length && !muted; i++) {
        const t = words.slice(0, i).join(' ');
        if (openerSettled(t) && !(i === words.length)) { const w = hostGuard({ transcript: t, resp, now: 10, used: false, host: true, playing: false, names }); if (w) { muted = i; why = w; } break; }
        const w = hostGuard({ transcript: t, resp, now: 10, used: false, host: true, playing: false, names, done: i === words.length });
        if (w) { muted = i; why = w; }
      }
      if (muted) { total.muted += 1; if (why === 'cant') total.cant += 1; console.log(`${e.ts.slice(11, 19)} say   ${String(why).padEnd(6)} ${text.slice(0, 110)}`); }
      asked = !muted && /\?["'”’)\]]*\s*$/.test(text);
    }
  }
}
console.log(`\n${total.turns} human turns: ${total.others} for another agent, ${total.ack} praise only (no host reply); ${total.says} host lines: ${total.muted} muted on their opener (${total.cant} saying it cannot, asked again to hand it over); ${total.tool} host tool calls are the whole answer, ${total.gone || 0} lines after them never asked for`);

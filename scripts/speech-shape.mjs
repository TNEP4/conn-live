#!/usr/bin/env node
// Speak versus chat, measured (docs/specs/meeting-discipline.md, 4; B58 rule): every line said aloud in a session,
// classified by server/speech.mjs. Up to about 150 words is spoken whole; a list, table, link or code goes to the chat
// and is said as sentences. Agent lines (VOICE: the director and named agents, TTS) are what the room.say guard shapes;
// host lines (SAY: the realtime voice's transcript) have no guard in code, only the persona rule, so they are reported
// for the record. Lines inside a walkthrough (WALK started .. done/stopped) are presentations and exempt.
//
//   node scripts/speech-shape.mjs <session-dir>... [--md] [--examples 5] [--json]
// Reads events.jsonl only; writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { speechShape } from '../server/speech.mjs';

const argv = process.argv.slice(2);
const dirs = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--examples');
const md = argv.includes('--md'); const asJson = argv.includes('--json');
const nEx = argv.includes('--examples') ? Number(argv[argv.indexOf('--examples') + 1]) : 4;
if (!dirs.length) { console.error('usage: node scripts/speech-shape.mjs <session-dir>... [--md] [--examples N] [--json]'); process.exit(1); }

export function measure(events) {
  const walking = new Set(); // speakers presenting a walkthrough right now
  const out = { agent: [], host: [], walkthrough: 0 };
  for (const e of events) {
    if (e.tag === 'WALK') {
      const st = e.data?.status;
      if (/started/.test(e.text) || st === 'playing' || st === 'starting') walking.add(e.src);
      if (['done', 'stopped'].includes(st)) walking.delete(e.src);
      continue;
    }
    if (e.tag !== 'VOICE' && e.tag !== 'SAY') continue;
    const text = e.tag === 'SAY' ? e.data?.text ?? e.text : e.text;
    if (!text || !String(text).trim()) continue;
    if (e.tag === 'VOICE' && (e.data?.ack || e.data?.again)) continue; // a cached "On it.", or a replay of a line already counted
    if (e.tag === 'VOICE' && walking.has(e.src)) { out.walkthrough += 1; continue; }
    const s = speechShape(text);
    (e.tag === 'VOICE' ? out.agent : out.host).push({ ts: e.ts, src: e.src, text: String(text), ...s });
  }
  return out;
}

const summarise = (lines) => {
  const reasons = {};
  for (const l of lines) for (const r of l.reasons || []) reasons[r] = (reasons[r] || 0) + 1;
  const diverted = lines.filter((l) => !l.ok);
  const words = lines.map((l) => l.text.split(/\s+/).length).sort((a, b) => a - b);
  return { lines: lines.length, diverted: diverted.length, share: lines.length ? Math.round((100 * diverted.length) / lines.length) : 0, reasons,
    median_words: words.length ? words[Math.floor(words.length / 2)] : 0, max_words: words.at(-1) || 0, examples: diverted.slice(0, nEx) };
};

const all = { agent: [], host: [], walkthrough: 0 };
const per = [];
for (const d of dirs) {
  const f = path.join(d, 'events.jsonl');
  if (!fs.existsSync(f)) { console.error(`no events.jsonl in ${d}`); continue; }
  const events = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const m = measure(events);
  per.push({ session: path.basename(d), agent: summarise(m.agent), host: summarise(m.host), walkthrough: m.walkthrough });
  all.agent.push(...m.agent); all.host.push(...m.host); all.walkthrough += m.walkthrough;
}
const total = { agent: summarise(all.agent), host: summarise(all.host), walkthrough: all.walkthrough };

if (asJson) { console.log(JSON.stringify({ sessions: per, total }, null, 2)); process.exit(0); }
const clip = (s, n = 140) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };
const row = (name, s) => `| ${name} | ${s.lines} | ${s.diverted} (${s.share}%) | ${Object.entries(s.reasons).map(([k, v]) => `${k} ${v}`).join(', ') || '-'} | ${s.median_words} / ${s.max_words} |`;
const lines = [];
lines.push(md ? '| Session, speaker | Lines | To chat | Why | Words median / max |\n|---|---|---|---|---|' : 'Session, speaker | lines | to chat | why | words median / max');
for (const p of per) { lines.push(row(`${p.session}, agents`, p.agent)); lines.push(row(`${p.session}, host`, p.host)); }
lines.push(row('**All, agents (guarded)**', total.agent)); lines.push(row('**All, host (persona rule only)**', total.host));
lines.push(`\nWalkthrough lines (presentations, exempt): ${total.walkthrough}`);
lines.push('\nAgent lines the guard puts in the chat (what is said aloud, as sentences):');
for (const l of total.agent.examples) lines.push(`- ${l.ts.slice(0, 19)} ${l.src} [${l.reasons.join(', ')}; ${l.sentences} sentences, ${l.chars} chars]: "${clip(l.text)}"\n  -> said: "${clip(l.spoken || '(nothing speakable: the agent is asked for spoken)', 200)}"`);
lines.push('\nHost lines that would have gone to the chat:');
for (const l of total.host.examples) lines.push(`- ${l.ts.slice(0, 19)} [${l.reasons.join(', ')}]: "${clip(l.text)}"`);
console.log(lines.join('\n'));

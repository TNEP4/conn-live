#!/usr/bin/env node
// The usage ledger for one room (contract v1.11): harvest every source into <session>/usage.jsonl, then report.
//   node scripts/usage-ledger.mjs <session-dir> [--md] [--json] [--live] [--out <dir>] [--run N] [--item N]
//     [--from ISO] [--to ISO] [--no-transcripts]
// --out writes the ledger (and its cursor) elsewhere: the session folder is then only read.
// --live: the room is running (an open run ends now; a job still running is counted when it ends).
// Default output: one line per run, then the split (B52): paid by API key ($, $/h, per service), agents on plans as
// tokens (list-price equivalent, included in plan), build work outside the meeting. --md: the full report. --json:
// the summary object (paid, plan, build, total and the rest). Build work: see workFor in server/usage.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { harvest, summarize, toMarkdown, tok, usd } from '../server/usage.mjs';

const argv = process.argv.slice(2);
const flags = {}; const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) { pos.push(a); continue; }
  const k = a.slice(2);
  if (['out', 'run', 'item', 'from', 'to', 'title'].includes(k)) flags[k] = argv[++i]; else flags[k] = true;
}
if (!pos[0]) { console.error('usage: usage-ledger.mjs <session-dir> [--md] [--json] [--live] [--out <dir>] [--run N] [--item N] [--from ISO] [--to ISO] [--no-transcripts]'); process.exit(2); }
const dir = path.resolve(pos[0]);
const h = await harvest(dir, { out: flags.out ? path.resolve(flags.out) : dir, live: !!flags.live, transcripts: !flags['no-transcripts'] });
let names = {}; try { names = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).participants.map((p) => [p.id, p.name])); } catch { /* no config */ }
const run = flags.run !== undefined ? Number(flags.run) : null;
const s = summarize(h.records, { runs: h.runs, items: h.items, run, item: flags.item, from: flags.from, to: flags.to, names });
if (flags.json) console.log(JSON.stringify({ ...s, added: h.added, changed: h.changed, notes: h.notes }, null, 2));
else if (flags.md) console.log(toMarkdown(s, { title: flags.title || `Usage: ${path.basename(dir)}${run !== null ? `, run ${run}` : ''}`, notes: h.notes }));
else {
  console.log(`${h.records.length} records (${h.added} new, ${h.changed} updated) in ${path.join(flags.out ? path.resolve(flags.out) : dir, 'usage.jsonl')}`);
  for (const r of h.runs) { const a = s.by_run[String(r.n)]; if (a) console.log(`run ${r.n} ${new Date(r.start).toISOString().slice(0, 16)}: paid ${usd(a.paid_usd)}, ${tok(a.input)} in (${Math.round(a.cached_share * 100)}% cached), ${tok(a.output)} out`); }
  const p = s.paid; const pl = s.plan; const b = s.build;
  console.log(`paid (API keys) ${usd(p.cost_usd)}${p.per_hour !== null ? `, ${usd(p.per_hour)}/hour` : ''}: ${Object.values(p.by_service).map((v) => `${v.label} ${usd(v.cost_usd)}`).join(', ') || 'nothing'}`);
  console.log(`agents on plans: ${tok(pl.input)} in, ${Math.round(pl.cached_share * 100)}% cached, ${tok(pl.output)} out (list-price equivalent ${usd(pl.cost_usd)}, included in plan)`);
  const label = (k) => { const [id, sub] = k.split(' '); return `${names[id] || id}${sub ? ' subagents' : ''}`; };
  for (const [k, a] of Object.entries(pl.by_agent)) console.log(`  ${label(k)}: ${tok(a.input_uncached + a.cache_write)} in, ${tok(a.input_cached)} cached in, ${tok(a.output)} out (list ${usd(a.cost_usd)})`);
  if (b.calls) console.log(`build work (outside the meeting): ${tok(b.input)} in, ${Math.round(b.cached_share * 100)}% cached, ${tok(b.output)} out (list-price equivalent ${usd(b.cost_usd)})`);
  console.log(`blended list total ${usd(s.total.cost_usd)}${s.per_hour !== null ? `, ${usd(s.per_hour)}/hour` : ''}`);
}

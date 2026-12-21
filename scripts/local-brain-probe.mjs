#!/usr/bin/env node
// Local brain probe: can a model on this machine be the thin host's brain? Replays a session's labelled human turns
// (scripts/host-replay.mjs extract) through a local Ollama model with the thin host's own prompt (systemPrompt,
// turnMessage), and prints latency (time to first token, total) and the replay scorer's verdicts. No cloud call.
//   node scripts/local-brain-probe.mjs --turns <turns.jsonl> [--model qwen3:30b] [--limit 40] [--json]
//   (turns.jsonl from `node scripts/host-replay.mjs extract <session-dir>... --labels <labels.json> --out <turns.jsonl>`)
// Reads the session read-only; prints aggregates only (no turn text).
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { systemPrompt, turnMessage, parseDecision, scoreTurn } from '../server/thin-host.mjs';

const argv = process.argv.slice(2);
const flag = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const model = flag('model', 'qwen3:30b'); const limit = Number(flag('limit', 40));
const OLLAMA = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
const turns = fs.readFileSync(flag('turns'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)).filter((t) => t.expect && !t.expect.skip).slice(0, limit);
if (!turns.length) { console.error('no labelled turns'); process.exit(1); }
const FORMAT = '\n\nAnswer with ONE JSON object and nothing else: {"actions":[{"name":"hand_floor"|"set_view"|"go_quiet","args":{...}}],"say":null|"words"}. hand_floor args {"to":"<agent id>"}; set_view args {"panel":"settings"|"chat"|"files"|null,"artifact":"<name>"|null}. Most turns: {"actions":[],"say":null}.';

async function decide(system, user) {
  const t0 = performance.now(); let first = null; let text = ''; let evalCount = 0; let promptCount = 0;
  const r = await fetch(`${OLLAMA}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true, think: false, format: 'json', keep_alive: '10m', options: { temperature: 0, num_predict: 120 },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }) });
  if (!r.ok) throw new Error(`ollama ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value); let i;
    while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l);
      if (m.message?.content) { if (first == null) first = performance.now() - t0; text += m.message.content; }
      if (m.done) { evalCount = m.eval_count; promptCount = m.prompt_eval_count; } } }
  return { text, ttft: first, total: performance.now() - t0, evalCount, promptCount };
}

// warm the model (load into memory; not counted)
const s0 = systemPrompt(turns[0].state) + FORMAT;
const warm = performance.now(); await decide(s0, 'New turn from the human: "hello"'); const loadMs = Math.round(performance.now() - warm);
const rows = [];
for (const t of turns) {
  const r = await decide(systemPrompt(t.state) + FORMAT, turnMessage(t, t.state));
  const d = parseDecision(r.text);
  const sc = scoreTurn(t, d);
  rows.push({ ttft: r.ttft, total: r.total, prompt_tokens: r.promptCount, out_tokens: r.evalCount, verdict: sc.verdict, harmful: !!sc.harmful, parse_error: !!d.parse_error });
  process.stderr.write(sc.verdict === 'correct' ? '.' : sc.harmful ? 'H' : 'x');
}
process.stderr.write('\n');
const q = (a, p) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]) : null; };
const out = { model, turns: rows.length, first_load_ms: loadMs,
  ttft_ms: { p50: q(rows.map((r) => r.ttft), 0.5), p95: q(rows.map((r) => r.ttft), 0.95) },
  total_ms: { p50: q(rows.map((r) => r.total), 0.5), p95: q(rows.map((r) => r.total), 0.95), max: q(rows.map((r) => r.total), 1) },
  prompt_tokens_p50: q(rows.map((r) => r.prompt_tokens), 0.5),
  correct: rows.filter((r) => r.verdict === 'correct').length, harmful: rows.filter((r) => r.harmful).length, parse_errors: rows.filter((r) => r.parse_error).length };
console.log(argv.includes('--json') ? JSON.stringify(out, null, 2) : out);

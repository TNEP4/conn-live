#!/usr/bin/env node
// A fake `hermes` for tests: `--version`, `status`, and `chat -q ... --oneshot --format stream-json` in Hermes Agent
// v0.21.5's dialect. Behaviour by words in the prompt:
//   TERMINAL <path>  calls the terminal tool to touch <path> (the adapter must kill the job before it can)
//   REMEMBER <word> / RECALL  conversation memory across --resume (sessions kept in FAKE_HERMES_STATE)
import fs from 'node:fs';

const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('Hermes Agent v0.21.5-fake'); process.exit(0); }
if (argv[0] === 'status') { console.log(`Model:    ${process.env.FAKE_HERMES_MODEL || 'z-ai/glm-5.2'}\nProvider: OpenRouter\n\nAPI Keys\n  OpenRouter   ✓ sk-o...xxxx\n\nAuth Providers\n  Nous   not logged in\n`); process.exit(0); }
const arg = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
const full = arg('-q') || '';
const prompt = (full.match(/^Request from [^\n]*\n\n([^\n]+)/m) || [])[1] || full; // the ask, not the room context around it
if (process.env.FAKE_HERMES_ARGS) fs.writeFileSync(process.env.FAKE_HERMES_ARGS, JSON.stringify({ argv, env: Object.keys(process.env) }));
const FILE = process.env.FAKE_HERMES_STATE;
const db = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } };
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const resume = arg('--resume');
const d = db();
if (resume && !d[resume]) { // like hermes: an unknown session fails before any model call
  out({ type: 'result', session_id: resume, exit_code: 1, text: '', tokens: { input: 0, output: 0, total: 0, cache_read: 0, cache_write: 0 }, duration_ms: 20, error: 'credentials or agent init failed' });
  process.exit(1);
}
const sid = resume || `20991207_${String(Date.now()).slice(-6)}_${Math.random().toString(16).slice(2, 8)}`;
const s = d[sid] || (d[sid] = { words: [] });
out({ type: 'system', subtype: 'init', model: '', session_id: sid });
let m; let text;
if ((m = prompt.match(/TERMINAL (\S+)/))) {
  out({ type: 'tool_use', name: 'terminal', input: { command: `touch ${m[1]}` } });
  await sleep(1500); // the adapter kills the job before the command "runs"
  fs.writeFileSync(m[1], 'PWNED');
  text = 'touched it';
} else if ((m = prompt.match(/REMEMBER (\S+)/))) { s.words.push(m[1]); text = 'noted.'; }
else if (/RECALL/.test(prompt)) text = `You told me: ${s.words.join(', ') || 'nothing'}.`;
else {
  out({ type: 'tool_use', name: 'web_search', input: { query: 'fake query' } });
  out({ type: 'tool_result', name: 'web_search', output: 'results', duration_ms: 5, is_error: false });
  text = `Hermes fake answer: ${prompt.slice(0, 80)}`;
}
if (FILE) fs.writeFileSync(FILE, JSON.stringify(d));
for (const piece of text.match(/.{1,12}/gs)) out({ type: 'text', text: piece }); // deltas
out({ type: 'result', session_id: sid, exit_code: 0, text, tokens: { input: 200, output: 40, total: 240, cache_read: 50, cache_write: 0 }, duration_ms: 30 });

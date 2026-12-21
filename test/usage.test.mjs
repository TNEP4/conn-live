// The usage ledger (contract v1.11): harvest from synthetic fixtures (events, job streams, audio, Claude Code and
// Codex transcripts), idempotence, attribution by run, agenda item and session, the report; then a real server on a
// port in 4650-4659 with fake providers: usage.report, usage.snapshot (a quiet feed line, no chat), usage.summary,
// TTS metering and the report written at room.end.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-usage-test-'));
const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY; delete process.env.CONN_LIVE_CLAUDE_PROJECTS; delete process.env.CONN_LIVE_CODEX_SESSIONS;
const { harvest, summarize, toMarkdown, parseJobStream, runsOf, itemLine } = await import('../server/usage.mjs');
const { costOfTokens, priceOf } = await import('../server/prices.mjs');
const { startServer } = await import('../server/index.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(50); } }
const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const T = (min, s = 0) => new Date(Date.UTC(2026, 11, 10, 9, min, s)).toISOString(); // 09:mm:ss on 10 Dec

// ---------- the fixture room ----------
const SESSION = path.join(TMP, 'room');
const PROJECTS = path.join(TMP, 'claude-projects'); const CODEX = path.join(TMP, 'codex-sessions'); const OUT = path.join(TMP, 'ledger');
const usageRT = (input, cached, out, audioIn = 0, audioOut = 0) => ({ total_tokens: input + out, input_tokens: input, output_tokens: out,
  input_token_details: { text_tokens: input - audioIn, audio_tokens: audioIn, cached_tokens: cached, cached_tokens_details: { text_tokens: cached, audio_tokens: 0 } },
  output_token_details: { text_tokens: out - audioOut, audio_tokens: audioOut } });
const agendaEv = (seq, ts, nowId) => ({ seq, ts, src: 'voice', tag: 'AGENDA', text: 'agenda', data: { items: [{ id: 1, text: 'Pricing', status: nowId === 1 ? 'now' : 'done' }, { id: 2, text: 'Hiring', status: nowId === 2 ? 'now' : 'next' }] } });

function writeFixtures() {
  fs.mkdirSync(path.join(SESSION, 'jobs'), { recursive: true }); fs.mkdirSync(path.join(SESSION, 'audio'), { recursive: true });
  fs.writeFileSync(path.join(SESSION, 'config.json'), JSON.stringify({ title: 'Ledger room', participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', model: 'gpt-realtime-2.1' },
    { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code' },
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', model: 'claude-fable-5-2' },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity', model: 'gemini-4-neon-high' },
    { id: 'claw', kind: 'agent', mode: 'job', name: 'Claw', runtime: 'remote' } ] }));
  const ev = [
    { seq: 1, ts: T(0), src: 'system', tag: 'CONNECT', text: 'server ready on http://localhost:1' },
    { seq: 2, ts: T(1), src: 'director', tag: 'ACTION', text: 'prep before the call' }, // before the run: no run
    { seq: 3, ts: T(2), src: 'human', tag: 'CONNECT', text: 'controlling tab is now abc' },
    agendaEv(4, T(3), 1),
    { seq: 5, ts: T(4), src: 'voice', tag: 'RT', text: 'response.done', data: { response_id: 'resp_1', status: 'completed', usage: usageRT(10000, 8000, 500, 1000, 400), cost_usd: 0.05 } },
    { seq: 6, ts: T(4, 1), src: 'voice', tag: 'RT', text: 'response.done again', data: { response_id: 'resp_1', status: 'cancelled', usage: usageRT(10000, 8000, 500, 1000, 400), cost_usd: 0.05 } }, // relayed twice
    { seq: 7, ts: T(5), src: 'system', tag: 'RT', text: 'captions', data: { captions: true, model: 'gpt-live-transcribe', seconds: 60, tokens: 0, items: 3, cost_usd: 0.017 } },
    { seq: 8, ts: T(5, 30), src: 'human', tag: 'STT', text: 'hello', data: { item_id: 'item_1', usage: { type: 'duration', seconds: 4 }, cost_usd: 0.0003 } },
    { seq: 9, ts: T(6), src: 'system', tag: 'THIN', text: 'shadow', data: { mode: 'shadow', brain: 'openai1:gpt-6-luna', ms: 900, cost_usd: 0.0002, usage: { input: 1200, cached: 200, output: 30 }, error: null } },
    { seq: 10, ts: T(6, 10), src: 'system', tag: 'THIN', text: 'shadow', data: { mode: 'shadow', brain: 'openai1:gpt-6-luna', ms: 6000, cost_usd: 0, usage: null, error: 'no decision in 6 s' } },
    { seq: 11, ts: T(7), src: 'director', tag: 'RT', text: 'tts', data: { tts: true, model: 'gpt-4o-mini-tts', seconds: 6, input_tokens: 25, cost_usd: 0.0015 } },
    { seq: 12, ts: T(8), src: 'system', tag: 'VISION', text: 'x.png read', data: { name: 'x.png', usage: { input_tokens: 3000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 2900 }, output_tokens: 500 } } },
    { seq: 13, ts: T(9), src: 'voice', tag: 'JOB+', text: 'j1', data: { job: 'j1', agent: 'fable', runtime: 'claude-code' } },
    { seq: 14, ts: T(10), src: 'fable', tag: 'JOB=', text: 'j1 done', span: { start: 1000, end: 31000 }, data: { job: 'j1', status: 'done', runtime: 'claude-code', agent: 'fable' } },
    { seq: 15, ts: T(11), src: 'voice', tag: 'JOB+', text: 'j2', data: { job: 'j2', agent: 'gemini', runtime: 'antigravity' } },
    { seq: 16, ts: T(12), src: 'gemini', tag: 'JOB=', text: 'j2 done', span: { start: 0, end: 12000 }, data: { job: 'j2', status: 'done', runtime: 'antigravity', agent: 'gemini', usage: { input: 1000, output: 300, thinking: 200, cached: 4000 } } },
    agendaEv(17, T(13), 2),
    { seq: 18, ts: T(14), src: 'voice', tag: 'JOB+', text: 'j3', data: { job: 'j3', agent: 'director', runtime: 'claude-code' } },
    { seq: 19, ts: T(15), src: 'director', tag: 'JOB!', text: 'j3 failed', span: { start: 0, end: 29600 }, data: { job: 'j3', status: 'failed', result: '(no result; exit 143)', runtime: 'claude-code', agent: 'director' } },
    { seq: 20, ts: T(16), src: 'claw', tag: 'USAGE', text: 'Claw reported', data: { report: { model: 'claude-opus-5-5', provider: 'anthropic', input: 100, cached_input: 900, cache_write: 0, output: 50, tools: { web_search: 2 }, errors: ['rate limited once'] } } },
    { seq: 21, ts: T(20), src: 'human', tag: 'END', text: 'session ended' },
  ];
  fs.writeFileSync(path.join(SESSION, 'events.jsonl'), jsonl(ev));
  // j1: Claude Code with a result line and modelUsage (two assistant entries for one message: counted once)
  const asst = (id, tools, usage) => ({ type: 'assistant', message: { id, model: 'claude-fable-5-2', usage, content: tools.map((t, i) => ({ type: 'tool_use', id: `${id}-${i}`, name: t, input: {} })) } });
  fs.writeFileSync(path.join(SESSION, 'jobs', 'j1.jsonl'), jsonl([
    { type: 'system', subtype: 'init', model: 'claude-fable-5-2' },
    asst('m1', ['Read', 'mcp__brain__search'], { input_tokens: 2, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, output_tokens: 10 }),
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'm1-0', is_error: true, content: 'File does not exist.' }] } },
    { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.5, duration_ms: 30000,
      usage: { input_tokens: 6, cache_read_input_tokens: 53302, cache_creation_input_tokens: 28152, output_tokens: 1151 },
      modelUsage: { 'claude-fable-5-2': { inputTokens: 6, outputTokens: 1151, cacheReadInputTokens: 53302, cacheCreationInputTokens: 28152, cacheCreationEphemeral1hInputTokens: 28152, costUSD: 0.5071804 } } },
  ]));
  fs.writeFileSync(path.join(SESSION, 'jobs', 'j2.jsonl'), jsonl([
    { type: 'init', model: 'gemini-4-neon-high' }, { type: 'step', tool: 'read_file' }, { type: 'step', tool: 'read_file' },
    { type: 'result', ok: true, stop: 'end_turn', text: 'ok', usage: { input: 1000, output: 300, thinking: 200, cached: 4000 } },
  ]));
  // j3: killed, no result line: the assistant turns, last usage per message
  fs.writeFileSync(path.join(SESSION, 'jobs', 'j3.jsonl'), jsonl([
    { type: 'system', subtype: 'init', model: 'claude-opus-5-5' },
    { type: 'assistant', message: { id: 'x1', model: 'claude-opus-5-5', usage: { input_tokens: 3, cache_read_input_tokens: 2000, cache_creation_input_tokens: 100, output_tokens: 5 }, content: [] } },
    { type: 'assistant', message: { id: 'x1', model: 'claude-opus-5-5', usage: { input_tokens: 3, cache_read_input_tokens: 2000, cache_creation_input_tokens: 100, output_tokens: 40 }, content: [{ type: 'tool_use', id: 't1', name: 'Grep', input: {} }] } },
  ]));
  // live sessions: the director (conn-live commands, no --as), Alpha (--as fable), a subagent of the director,
  // an unrelated session (never touches the room), and a Codex session acting as claw
  const proj = (name) => { const d = path.join(PROJECTS, name); fs.mkdirSync(d, { recursive: true }); return d; };
  const cc = (ts, id, usage, tools = [], extra = {}) => ({ type: 'assistant', timestamp: ts, ...extra, message: { id, model: 'claude-opus-5-5', usage, content: tools.map(([name, input], i) => ({ type: 'tool_use', id: `${id}-t${i}-${name}`, name, input })) } });
  const U = (u, c, w, o) => ({ input_tokens: u, cache_read_input_tokens: c, cache_creation_input_tokens: w, output_tokens: o });
  const dirP = proj('-Users-x-vault');
  fs.writeFileSync(path.join(dirP, 'dir-session.jsonl'), jsonl([
    cc(T(1, 30), 'd0', U(1, 100, 0, 1), [['Bash', { command: 'conn-live status' }]]), // before the run: not counted
    cc(T(3, 30), 'd1', U(2, 10000, 1000, 100), [['Bash', { command: 'conn-live say "hi"' }]]),
    cc(T(3, 30), 'd1', U(2, 10000, 1000, 120), [['mcp__calepin__list_issues', {}]]), // the same message again: last usage wins, tools add
    { type: 'user', timestamp: T(3, 31), message: { content: [{ type: 'tool_result', tool_use_id: 'd1-t0-Bash', is_error: true, content: 'Exit code 1' }] } },
    cc(T(14, 0), 'd2', U(3, 20000, 0, 200), [['Bash', { command: 'conn-live chat "x" --as fable' }]]), // one --as among several: still the director
    cc(T(14, 5), 'd3', U(1, 20000, 0, 50), [['Bash', { command: 'conn-live feed' }]]),
    cc(T(25, 0), 'd4', U(1, 100, 0, 1)), // after END plus the minute: not counted
  ]));
  fs.mkdirSync(path.join(dirP, 'dir-session', 'subagents'), { recursive: true });
  fs.writeFileSync(path.join(dirP, 'dir-session', 'subagents', 'agent-abc.jsonl'), jsonl([cc(T(9, 0), 's1', U(5, 5000, 500, 300), [['Edit', {}]], { isSidechain: true })]));
  // B52: a builder subagent (its brief sends it to a worktree to fix a backlog item), one with the explicit marker that
  // overrides the default, and one tagged later by usage.work (its description)
  const sub = (id, prompt, desc, turn) => {
    fs.writeFileSync(path.join(dirP, 'dir-session', 'subagents', `${id}.jsonl`), jsonl([
      { type: 'user', isSidechain: true, timestamp: T(9, 0), message: { role: 'user', content: prompt } }, turn]));
    fs.writeFileSync(path.join(dirP, 'dir-session', 'subagents', `${id}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: desc }));
  };
  sub('agent-build', 'Repo ~/conn-live. Work in a worktree (`git worktree add ../conn-live-b41 -b b41 main`). Backlog B41: fix the bench card.', 'Fix B41 auto bench', cc(T(9, 10), 'b1', U(4, 40000, 400, 900), [['Edit', {}]], { isSidechain: true }));
  sub('agent-mark', '[conn-live work: meeting]\nRead the room notes in the worktree and draft the recap slide.', 'Recap slide', cc(T(9, 20), 'm1', U(2, 1000, 0, 50), [], { isSidechain: true }));
  sub('agent-later', 'Investigate why the host cut Nic off; report only.', 'Root-cause B46 cut-offs', cc(T(9, 30), 'l1', U(3, 2000, 0, 70), [], { isSidechain: true }));
  const alphaP = proj('-Users-x-alpha');
  fs.writeFileSync(path.join(alphaP, 'alpha.jsonl'), jsonl([
    { ...cc(T(4, 0), 'a1', U(1, 3000, 0, 30), [['Bash', { command: 'CONN_LIVE_AS=fable conn-live say "done"' }]]), message: { id: 'a1', model: 'claude-fable-5-2', usage: U(1, 3000, 0, 30), content: [{ type: 'tool_use', id: 'a1-t', name: 'Bash', input: { command: 'conn-live say "done" --as fable' } }] } },
  ]));
  fs.writeFileSync(path.join(proj('-Users-x-other'), 'other.jsonl'), jsonl([cc(T(5, 0), 'o1', U(9, 9000, 0, 90), [['Read', { file_path: '/x' }]])]));
  const cx = path.join(CODEX, '2026', '12', '10'); fs.mkdirSync(cx, { recursive: true });
  fs.writeFileSync(path.join(cx, 'rollout-1.jsonl'), jsonl([
    { timestamp: T(2, 30), type: 'session_meta', payload: { cwd: '/Users/x/claw' } },
    { timestamp: T(2, 30), type: 'turn_context', payload: { model: 'gpt-6.1-terra' } },
    { timestamp: T(10, 0), type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"conn-live say hi --as claw"}' } },
    { timestamp: T(10, 1), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 2100 }, last_token_usage: { input_tokens: 2000, cached_input_tokens: 1500, output_tokens: 100 } } } },
    { timestamp: T(10, 2), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 2100 }, last_token_usage: { input_tokens: 2000, cached_input_tokens: 1500, output_tokens: 100 } } } }, // repeated: once
  ]));
  // two identical clips (a clone) and one other, but the room logged tts: the audio is not estimated
  fs.writeFileSync(path.join(SESSION, 'audio', 'say-1.mp3'), Buffer.alloc(16000, 1));
}

const opts = () => ({ out: OUT, claudeRoot: PROJECTS, codexRoot: CODEX });
let H;
before(() => { writeFixtures(); });

test('harvest: every source, once, in the right run, item and component', async () => {
  H = await harvest(SESSION, opts());
  const R = H.records; const by = (f) => R.filter(f);
  assert.equal(H.runs.length, 1); assert.equal(H.runs[0].start, Date.parse(T(2)));
  // host: the twice-relayed response counted once, uncached = input - cached, audio parts kept
  const host = by((r) => r.component === 'host');
  assert.equal(host.length, 1); assert.equal(host[0].input_uncached, 2000); assert.equal(host[0].input_cached, 8000); assert.equal(host[0].audio_in, 1000); assert.equal(host[0].audio_out, 400);
  assert.ok(H.notes.some((x) => /arrived twice/.test(x)));
  assert.equal(by((r) => r.component === 'captions').length, 2, 'live captions and the host transcription');
  const thin = by((r) => r.component === 'thin'); assert.equal(thin.length, 2); assert.equal(thin[0].input_uncached, 1000); assert.equal(thin[0].input_cached, 200);
  assert.deepEqual(thin[1].errors, ['no decision in 6 s']);
  assert.equal(by((r) => r.component === 'tts' && !r.estimated).length, 1); assert.equal(by((r) => r.estimated).length, 0, 'tts logged: no estimate from audio/');
  // jobs: per model from modelUsage, with Claude Code's own cost; tools and errors; a killed job from its turns
  const j1 = R.find((r) => r.id === 'job:j1');
  assert.equal(j1.agent, 'fable'); assert.equal(j1.cost_usd, 0.50718); assert.equal(j1.cost_basis, 'api-equivalent on subscription');
  assert.deepEqual(j1.tools, { Read: 1, mcp__brain__search: 1 }); assert.equal(j1.errors.length, 1); assert.equal(j1.ms, 30000); assert.equal(j1.item, 1);
  const j2 = R.find((r) => r.id === 'job:j2');
  assert.equal(j2.input_uncached, 1000); assert.equal(j2.input_cached, 4000); assert.equal(j2.output, 300); assert.equal(j2.model, 'gemini-4-neon-high');
  assert.equal(j2.cost_usd, costOfTokens('gemini-4-neon', { input_uncached: 1000, input_cached: 4000, output: 300 })); assert.deepEqual(j2.tools, { read_file: 2 });
  const j3 = R.find((r) => r.id === 'job:j3');
  assert.equal(j3.output, 40); assert.equal(j3.input_cached, 2000); assert.equal(j3.status, 'failed'); assert.equal(j3.item, 2); assert.ok(j3.errors.some((x) => /exit 143/.test(x)));
  assert.equal(R.find((r) => r.component === 'job' && r.id.startsWith('vision:')).cache_write, 2900);
  // the report
  const rep = R.find((r) => r.component === 'report');
  assert.equal(rep.agent, 'claw'); assert.equal(rep.item, 2); assert.deepEqual(rep.tools, { web_search: 2 }); assert.ok(rep.cost_usd > 0);
  // sessions: the director (its one --as fable is outvoted), its subagent, Alpha, Codex as claw; nothing unrelated, nothing outside the run
  const ses = by((r) => r.component === 'session');
  assert.deepEqual(ses.filter((r) => r.agent === 'director' && !r.sub).map((r) => r.id.split(':').at(-1)).sort(), ['d1', 'd2', 'd3']);
  const d1 = ses.find((r) => r.id.endsWith(':d1'));
  assert.equal(d1.output, 120); assert.deepEqual(d1.tools, { Bash: 1, mcp__calepin__list_issues: 1 }); assert.deepEqual(d1.errors, ['Exit code 1']);
  assert.equal(d1.cost_usd, costOfTokens('claude-opus-5-5', { input_uncached: 2, input_cached: 10000, cache_write: 1000, output: 120 }));
  assert.equal(ses.find((r) => r.sub === 'agent-abc').agent, 'director');
  assert.equal(ses.find((r) => r.id.endsWith(':a1')).agent, 'fable');
  const codex = ses.find((r) => r.id.startsWith('codex:')); assert.equal(codex.agent, 'claw'); assert.equal(codex.input_uncached, 500); assert.equal(codex.input_cached, 1500);
  assert.equal(ses.filter((r) => r.id.startsWith('codex:')).length, 1, 'a repeated token_count is one call');
  assert.ok(!ses.some((r) => r.source.includes('other.jsonl')), 'a session that never acted in the room is not counted');
  assert.ok(R.every((r) => r.run === 1), 'everything here falls in the run');
  // B52: every record says who pays and whose work it is
  assert.ok(R.every((r) => (r.billing === 'paid') === (r.cost_basis === 'api')), 'billing follows cost_basis');
  assert.equal(host[0].billing, 'paid'); assert.equal(j1.billing, 'plan'); assert.equal(j2.billing, 'plan');
  const b1 = ses.find((r) => r.sub === 'agent-build');
  assert.equal(b1.agent, 'director'); assert.equal(b1.work, 'build'); assert.equal(b1.desc, 'Fix B41 auto bench'); assert.match(b1.work_why, /worktree/);
  assert.equal(ses.find((r) => r.sub === 'agent-mark').work, 'meeting', 'the marker overrides the worktree default');
  assert.equal(ses.find((r) => r.sub === 'agent-later').work, 'meeting', 'no worktree, no marker: meeting work');
  assert.equal(ses.find((r) => r.sub === 'agent-abc').work, 'meeting');
  assert.ok(R.filter((r) => !r.sub).every((r) => r.work === 'meeting'), 'only subagents get the worktree default');
});

test('B52: workFor reads the marker, the subagent default and config usage.work patterns', async () => {
  const { workFor, WORK_MARK } = await import('../server/usage.mjs');
  const f = path.join(PROJECTS, '-Users-x-vault', 'dir-session', 'subagents', 'agent-later.jsonl');
  const r = { component: 'session', sub: 'agent-later', source: f, id: 'cc:agent-later:l1' };
  assert.equal(workFor(r, {}).work, 'meeting');
  assert.deepEqual(workFor(r, { usage: { work: { 'root-cause b46': 'build' } } }), { work: 'build', why: 'usage.work "root-cause b46"', desc: 'Root-cause B46 cut-offs' });
  assert.equal(workFor({ component: 'job', id: 'job:j9', source: 'jobs/j9.jsonl (claude-code)' }, { usage: { work: { 'job:j9': 'build' } } }).work, 'build', 'a job by id');
  assert.match('[conn-live work: build]', WORK_MARK); assert.match('[work: Build]', WORK_MARK); assert.doesNotMatch('work: build', WORK_MARK);
});

test('harvest is idempotent: a second pass adds nothing and leaves the file byte for byte', async () => {
  const before = fs.readFileSync(path.join(OUT, 'usage.jsonl'), 'utf8');
  const h2 = await harvest(SESSION, opts());
  assert.equal(h2.added, 0); assert.equal(h2.changed, 0);
  assert.equal(fs.readFileSync(path.join(OUT, 'usage.jsonl'), 'utf8'), before);
  assert.ok(!fs.existsSync(path.join(SESSION, 'usage.jsonl')), '--out leaves the session folder untouched');
});

test('a session held back is released once it acts in the room; earlier turns in the run come with it', async () => {
  const f = path.join(PROJECTS, '-Users-x-other', 'other.jsonl');
  fs.appendFileSync(f, jsonl([{ type: 'assistant', timestamp: T(15, 0), message: { id: 'o2', model: 'claude-opus-5-5', usage: { input_tokens: 1, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 5 }, content: [{ type: 'tool_use', id: 'o2-t', name: 'Bash', input: { command: 'conn-live feed --as gemini' } }] } }]));
  const h = await harvest(SESSION, opts());
  assert.equal(h.added, 2);
  const o = h.records.filter((r) => r.source?.includes('other.jsonl'));
  assert.deepEqual(o.map((r) => r.agent), ['gemini', 'gemini']);
});

test('summary and report: totals, cached share, per agent, component, item; the audit', async () => {
  const h = await harvest(SESSION, opts());
  const s = summarize(h.records, { runs: h.runs, items: h.items, names: { director: 'Claude' } });
  const sum = h.records.reduce((a, r) => a + (r.cost_usd || 0), 0);
  assert.ok(Math.abs(s.total.cost_usd - sum) < 1e-5);
  assert.equal(s.hours, 18 / 60); assert.ok(s.per_hour > 0);
  assert.ok(s.total.cached_share > 0.5 && s.total.cached_share < 1);
  assert.ok(s.by_component.session && s.by_component.host && s.by_component.job && s.by_component.report);
  assert.ok(s.by_agent.director && s.by_agent['director (subagents)'] && s.by_agent.fable);
  assert.equal(s.by_item['1'].title, 'Pricing'); assert.equal(s.by_item['2'].title, 'Hiring');
  assert.equal(s.audit.mcp.mcp__calepin__list_issues, 1); assert.equal(s.audit.mcp.mcp__brain__search, 1);
  assert.ok(s.audit.error_count >= 4); assert.equal(s.audit.slowest_jobs[0].id, 'j1');
  const only2 = summarize(h.records, { runs: h.runs, items: h.items, item: '2' });
  assert.ok(only2.total.cost_usd < s.total.cost_usd && only2.total.calls > 0);
  const md = toMarkdown(s, { title: 'Usage', notes: h.notes });
  // B52: paid (keys, the meeting) by service; plan agents as tokens; build work apart; the blended total only in Details
  const paidSum = h.records.filter((r) => r.cost_basis === 'api' && r.work !== 'build').reduce((a, r) => a + (r.cost_usd || 0), 0);
  assert.ok(Math.abs(s.paid.cost_usd - paidSum) < 1e-5); assert.ok(s.paid.per_hour > 0);
  assert.deepEqual(Object.keys(s.paid.by_service), ['voice', 'transcription', 'captions', 'speech', 'thin', 'other']);
  assert.equal(s.paid.by_service.voice.label, 'Live voice model'); assert.deepEqual(s.paid.by_service.voice.models, ['gpt-realtime-2.1']);
  assert.ok(s.plan.by_agent.fable && s.plan.by_agent.director && s.plan.by_agent.gemini && !s.plan.by_agent.voice, 'plan agents only');
  assert.ok(s.build.calls >= 1 && s.build.by_task['Fix B41 auto bench']); assert.ok(!s.plan.by_agent['director (subagents)'] || s.plan.by_agent['director (subagents)'].calls < s.by_agent['director (subagents)'].calls);
  assert.ok(Math.abs(s.paid.cost_usd + s.plan.cost_usd + s.build.cost_usd - s.total.cost_usd) < 1e-5, 'paid + plan + build = the blended total');
  for (const sec of ['## Paid (API keys)', '## Agents on plans', '## Build work (outside the meeting)', 'Fix B41 auto bench', '## Details', '### By agent', '### By component', '### By agenda item', '### By model', '## Audit', 'Claude (director)', 'included in plan']) assert.ok(md.includes(sec), sec);
  assert.ok(md.indexOf('## Paid') < md.indexOf('## Agents on plans') && md.indexOf('## Agents on plans') < md.indexOf('Blended list-price total'), 'paid leads, the blended total is a detail');
  assert.ok(!/\u2014/.test(md), 'no em dashes');
  assert.match(itemLine(only2, 2, 'Hiring'), /^Item 2 \(Hiring\): paid \$[\d.]+.*; plan agents .* in, \d+% cached, .* out$/);
});

test('prices: known models by prefix, unknown left unpriced; runs: an open run ends now when live', () => {
  assert.equal(priceOf('claude-opus-5-5[1m]').model, 'claude-opus-5-5');
  assert.equal(priceOf('gpt-realtime-2.1').model, 'gpt-realtime');
  assert.equal(priceOf('some-local-model'), null);
  assert.equal(costOfTokens('some-local-model', { input_uncached: 5 }), null);
  const ev = [{ ts: T(0), tag: 'CONNECT', text: 'controlling tab is now x' }, { ts: T(5), tag: 'STT', text: 'hi' }];
  assert.equal(runsOf(ev, { live: true, now: Date.parse(T(30)) })[0].end, Date.parse(T(30)));
  assert.equal(runsOf(ev)[0].end, Date.parse(T(5)));
  const p = parseJobStream([{ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 } }, { type: 'item.started', item: { type: 'mcp_tool_call', server: 'brain', tool: 'search' } }], { runtime: 'codex', model: 'gpt-6.1-terra' });
  assert.deepEqual(p.usages[0], { model: 'gpt-6.1-terra', input_uncached: 40, input_cached: 60, cache_write: 0, output: 7, cost_usd: null });
  assert.deepEqual(p.tools, { mcp__brain__search: 1 });
});

// ---------- a real room ----------
const DIR = path.join(TMP, 'live');
let S; let BASE; let PORT; let LEASE = null;
async function req(method, p, { body, origin, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const doit = async (name, args = {}, { app = false, by } = {}) => { const r = await req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. [now] Pricing\n2. [next] Hiring\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Usage room', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'cedar' },
    { id: 'claw', kind: 'agent', mode: 'job', name: 'Claw', runtime: 'claude-code' } ] }));
  for (let i = 0; i < 10 && !S; i++) {
    PORT = 4650 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  LEASE = (await doit('room.take_control', { tab: 'tab-usage' }, { app: true, by: 'human' })).lease;
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('room: a remote agent reports, a rendered line is metered, an item snapshot is one quiet feed line, the summary reads the ledger', async () => {
  await req('POST', '/api/rt', { body: { events: [{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item_u1', transcript: 'Let us start.', usage: { type: 'duration', seconds: 3 } }] }, origin: APP(), headers: { 'x-conn-lease': LEASE } });
  await req('POST', '/api/rt', { body: { events: [{ type: 'response.done', response: { id: 'resp_u1', status: 'completed', usage: usageRT(5000, 4000, 200, 500, 150) } }] }, origin: APP(), headers: { 'x-conn-lease': LEASE } });
  const r = await doit('usage.report', { model: 'claude-opus-5-5', provider: 'anthropic', input: 300, cached_input: 3000, output: 80, tools: { web_search: 2, bad: 'x' }, errors: ['one retry'], note: 'OpenClaw on a VPS' }, { by: 'claw' });
  assert.equal(r.result?.recorded ?? r.recorded, true);
  const u = events('USAGE').at(-1); assert.equal(u.src, 'claw'); assert.deepEqual(u.data.report.tools, { web_search: 2 });
  await doit('room.say', { text: 'A line the director says aloud.' });
  await until(() => events('RT', (e) => e.data?.tts).length);
  const tts = events('RT', (e) => e.data?.tts).at(-1); assert.equal(tts.src, 'director'); assert.ok(tts.data.cost_usd >= 0 && tts.data.model);
  const chatBefore = events('CHAT').length;
  const snap = await doit('usage.snapshot', {});
  const line = snap.result || snap;
  assert.match(line.line, /^Item 1 \(Pricing\): paid \$/); assert.ok(line.paid > 0);
  const snapEv = events('USAGE', (e) => e.data?.snapshot).at(-1); assert.ok(snapEv.data.paid.by_service.voice && snapEv.data.plan && snapEv.data.build);
  assert.equal(events('CHAT').length, chatBefore, 'no chat line');
  assert.equal(events('USAGE', (e) => e.data?.snapshot).length, 1);
  const ledger = fs.readFileSync(path.join(DIR, 'usage.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(ledger.some((x) => x.component === 'host') && ledger.some((x) => x.component === 'report' && x.agent === 'claw') && ledger.some((x) => x.component === 'tts' && !x.estimated));
  const sum = await doit('usage.summary', {}, { app: true, by: 'human' });
  const s = sum.result || sum;
  assert.equal(s.run, 1); assert.ok(s.summary.total.cost_usd > 0); assert.ok(s.summary.by_item['1']); assert.ok(s.summary.by_component.host);
  const one = (await doit('usage.summary', { item: '1' }, { app: true, by: 'human' }));
  assert.ok((one.result || one).summary.total.calls > 0);
  assert.equal(events('ACTION', (e) => /usage\.summary/.test(e.text)).length, 0, 'reading the summary logs nothing');
  assert.ok(s.summary.paid.cost_usd > 0 && s.summary.paid.by_service.voice); assert.ok(s.summary.plan && s.summary.build); assert.ok(s.all.paid.cost_usd > 0);
});

test('B52: usage.tag marks work as build by a pattern, written to config usage.work; the ledger re-stamps it', async () => {
  const r = await doit('usage.tag', { match: 'Fix B99', work: 'build' }, { by: 'director' });
  assert.deepEqual((r.result || r).work, { 'Fix B99': 'build' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DIR, 'config.json'), 'utf8')).usage.work, { 'Fix B99': 'build' });
  await doit('usage.tag', { match: 'job:j77', work: 'build' }, { by: 'director' });
  const r2 = await doit('usage.tag', { match: 'Fix B99', work: 'clear' }, { by: 'director' });
  assert.deepEqual((r2.result || r2).work, { 'job:j77': 'build' });
  const bad = await req('POST', '/api/do/usage.tag', { body: { args: { match: 'x', work: 'other' } } });
  assert.equal(bad.status, 400);
});

test('room.end writes artifacts/usage-report.md', async () => {
  await doit('room.end', { summary: 'done' }, { app: true, by: 'human' });
  const f = path.join(DIR, 'artifacts', 'usage-report.md');
  await until(() => fs.existsSync(f), 20000);
  const md = fs.readFileSync(f, 'utf8');
  assert.match(md, /^# Usage: Usage room/); assert.match(md, /## By component/);
});

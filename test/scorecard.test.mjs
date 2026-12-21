// The session scorecard (scripts/scorecard.mjs, docs/north-star.md): the rules on their own, every metric on a small
// synthetic session, the usage ledger when a folder has one, windows, --live, and the task.turn link (B28) from a real
// room on a port in 4640-4649 with fake providers.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-scorecard-test-'));
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const SC = await import('../scripts/scorecard.mjs');
const { createTasks, TURN_LINK_MS } = await import('../server/tasks.mjs');
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', aliases: ['Con'] },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code' },
  { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' },
];
const R = SC.rosterOf({ participants: PEOPLE });

test('the request rule: asks are requests, thinking aloud is not', () => {
  for (const s of ['Conn, can you open the plan?', 'Alpha, please draft the summary.', 'Could we have an artifact for that?', "I'd like Claude to present it to me.",
    'Show me the deck.', 'Okay, so, next.', 'Neon, next slide', 'So, can Neon tell me if he has web tools?', 'Why don\'t you have a voice?', 'What are you working on, Alpha?', 'Let\'s move on.'])
    assert.equal(SC.isRequest(s, R), true, s);
  for (const s of ['It would be nice to have a way to flag things.', 'Okay, I like Claude.', 'Sweet.', 'I think that is the one, right?', 'We are at the start of slide three now.', 'Hmm interesting'])
    assert.equal(SC.isRequest(s, R), false, s);
  assert.equal(SC.namedIn('So, can Neon tell me', R), 'gemini');
  assert.equal(SC.namedIn('Con, shush', R), 'voice');
  assert.equal(SC.namedIn('alphabet soup', R), null, 'word-bounded');
});

test('lines that belonged in chat: the speech guard\'s own rule (server/speech.mjs)', () => {
  assert.deepEqual(SC.chatWorthy('It is at https://example.com/x.'), ['link']);
  assert.deepEqual(SC.chatWorthy('Run node scripts/x.mjs --md now, then const a = f();'), ['code']);
  assert.deepEqual(SC.chatWorthy('- the plan\n- the cost\n- the risk'), ['list']);
  assert.deepEqual(SC.chatWorthy('First, the plan. Second, the cost. Third, the risk.'), [], 'B58: a spoken list in sentences is talk');
  assert.deepEqual(SC.chatWorthy('word '.repeat(200).trim() + '.'), ['long']);
  assert.deepEqual(SC.chatWorthy('Done, the deck is on stage.'), []);
});

test('the longest stretch with nothing seen or heard', () => {
  assert.equal(SC.longestGap(0, 10_000, [2000, 3000], []), 7000);
  assert.equal(SC.longestGap(0, 10_000, [1000], [[1500, 9800]]), 1000, 'audio playing is feedback for as long as it plays');
  assert.equal(SC.longestGap(0, 0, [], []), 0);
});

// ---------- a synthetic session: every metric ----------
const T0 = Date.parse('2026-12-11T09:00:00.000Z');
function writeSession(dir, { usage } = {}) {
  fs.mkdirSync(path.join(dir, 'jobs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'Synthetic', participants: PEOPLE }));
  const ev = []; let seq = 0;
  const at = (s, src, tag, text, data) => ev.push({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  const turn = (s0, s1, id, text) => { at(s0, 'human', 'VAD', 'speech started', { item_id: id }); at(s1, 'human', 'VAD', 'speech stopped', { item_id: id }); at(s1 + 0.3, 'human', 'STT', text, { item_id: id, text, cost_usd: 0.001 }); };
  const reply = (s, status, id, cost = 0.1) => at(s, 'voice', 'RT', `response.done ${status} 900 tok`, { response_id: id, status, cost_usd: cost, usage: { input_tokens: 800, output_tokens: 100, input_token_details: { cached_tokens: 600 } } });
  at(1, 'voice', 'AGENDA', 'added 1', { item: { id: 1, text: 'Plan', status: 'now', outcome: '' }, items: [{ id: 1, status: 'now', outcome: '' }, { id: 2, status: 'next', outcome: '' }] });
  // A: Conn, can you open the plan? -> the host speaks 0.6 s later (ack and dispatch)
  turn(8, 10, 'iA', 'Conn, can you open the plan?');
  at(10.6, 'voice', 'RT', 'audio started'); at(12, 'voice', 'SAY', 'Okay, let me check that for you.', { text: 'Okay, let me check that for you.' }); at(12.5, 'voice', 'RT', 'audio stopped');
  reply(12.6, 'completed', 'r1');
  // B: Alpha drafts: the room's task at 0.2 s, then nothing until Alpha speaks 7 s after the request (dead air 6.8 s)
  turn(28, 30, 'iB', 'Alpha, please draft the summary.');
  at(30.5, 'human', 'TASK', 't1 Nic -> Alpha', { task: { id: 't1', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:iB', ms: 200 } } });
  at(31, 'director', 'JOB+', 'j1', { job: 'j1', agent: 'fable', runtime: 'claude-code' });
  // the human thinks aloud while two agents work
  turn(33, 35, 'iX', 'Hmm interesting');
  at(32, 'human', 'JOB+', 'j2', { job: 'j2', agent: 'gemini', runtime: 'antigravity' });
  at(37, 'fable', 'VOICE', 'The summary is in summary.md, see https://example.com/s.', { url: '/audio/a.mp3' });
  at(37, 'fable', 'CLIP', 'started', { url: '/audio/a.mp3', status: 'started' });
  at(37.5, 'fable', 'JOB=', 'j1 done', { job: 'j1', agent: 'fable', runtime: 'claude-code', status: 'done' });
  at(40, 'fable', 'CLIP', 'played', { url: '/audio/a.mp3', status: 'played' });
  at(50, 'gemini', 'JOB=', 'j2 done', { job: 'j2', agent: 'gemini', runtime: 'antigravity', status: 'done', usage: { input: 1000, output: 200, thinking: 50, cached: 4000 } });
  // C: a view he asked for, then made himself (manual fix); the host's reply was talked over
  turn(58, 60, 'iC', 'Can you show the deck on stage?');
  reply(61, 'cancelled', 'r2');
  at(65, 'human', 'LAYOUT', 'stage deck.md'); at(65, 'human', 'ACTION', 'view.focus target="deck.md"', { action: 'view.focus' });
  // D: asked twice in the same words (a repeat); the room cut a filler reply (not talked over)
  turn(88, 90, 'iD', 'Neon, what are you working on?');
  reply(91, 'cancelled', 'r3'); at(91, 'voice', 'PREEMPT', "Conn's reply opened with filler", { response_id: 'r3', why: 'filler' });
  turn(98, 100, 'iE', 'What are you working on, Neon?');
  at(101, 'voice', 'RT', 'audio started'); at(103, 'voice', 'RT', 'audio stopped'); reply(103, 'completed', 'r4');
  at(2, 'human', 'TIME', 'budget 30 min', { kind: 'budget', budget_min: 30, shares: { 1: 1 } });
  at(104, 'voice', 'OUTCOME', '1 closed', { item: 1, outcome: { decision: 'Agreed', confirmed: false }, parked: false, ms: 103_000 });
  at(104.5, 'voice', 'OUTCOME', '1 confirmed', { item: 1, outcome: { decision: 'Agreed', confirmed: true }, confirmed: true });
  at(105, 'voice', 'AGENDA', '1 done', { item: { id: 1, text: 'Plan', status: 'done', outcome: 'Agreed' }, items: [{ id: 1, status: 'done', outcome: 'Agreed' }, { id: 2, status: 'dropped', outcome: '' }] });
  at(110, 'fable', 'FILE', 'summary.md v1', { artifact: { name: 'summary.md', version: 1 } });
  at(120, 'director', 'END', 'session ended');
  fs.writeFileSync(path.join(dir, 'events.jsonl'), ev.map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'tasks.jsonl'), `${JSON.stringify({ id: 't1', from: 'human', to: 'fable', status: 'delivered' })}\n`);
  fs.writeFileSync(path.join(dir, 'jobs', 'j1.jsonl'), `${JSON.stringify({ type: 'result', total_cost_usd: 0.5, usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90, output_tokens: 300 } })}\n`);
  if (usage) fs.writeFileSync(path.join(dir, 'usage.jsonl'), usage.map((u) => JSON.stringify(u)).join('\n') + '\n');
  return ev;
}
const metric = (card, id) => card.metrics.find((m) => m.id === id);

test('every metric on a synthetic session', () => {
  const dir = path.join(TMP, 's1'); writeSession(dir);
  const card = SC.run(dir);
  const reqs = card.detail.requests;
  assert.equal(reqs.length, 5, 'A, B, C, D and its repeat E; thinking aloud is not a request');
  const [A, B, C, D, E] = reqs;
  assert.equal(A.target, 'voice'); assert.equal(A.ack_ms, 600); assert.equal(A.dispatch_ms, 600); assert.equal(A.met, true, JSON.stringify(A));
  assert.equal(B.target, 'fable'); assert.equal(B.how, 'task.turn', 'linked by the task\'s turn (B28)');
  assert.equal(B.ack_ms, 500, 'the task strip is the acknowledgement');
  assert.equal(B.dispatch_ms, 1000, 'its job starting is the right agent\'s first screen change'); assert.equal(B.sound_ms, 7000);
  assert.equal(B.task_status, 'delivered'); assert.equal(B.met, true);
  assert.ok(C.manual_fix, 'he made the view himself'); assert.equal(C.met, false);
  assert.equal(D.repeated.why, 'same words'); assert.equal(D.met, false); assert.equal(E.is_repeat, true);
  const ack = metric(card, 'ack').value; assert.equal(ack.of, 4, 'a repeat is not a new request');
  assert.equal(metric(card, 'met').value.met, 2); assert.equal(metric(card, 'met').verdict, 'red');
  assert.deepEqual(metric(card, 'repeats').value, { repeated: 1, manual_fix: 1, of: 4 });
  const dead = metric(card, 'dead_air').value; assert.ok(dead.over_3s >= 1); assert.ok(dead.longest_s >= 5);
  assert.deepEqual(metric(card, 'cancelled').value, { talked_over: 1, replies: 4, rate: 0.25, cancelled_all: 2, preempted_by_room: 1 });
  assert.deepEqual(metric(card, 'filler').value, { heard: 1, host_lines: 1, caught_by_guard: 1 });
  // a room after client.error shipped (v1.12) with no BUG event: measured, and clean
  assert.equal(metric(card, 'bugs').verdict, 'green'); assert.equal(metric(card, 'bugs').value.app_errors, 0);
  assert.deepEqual(metric(card, 'agenda').value, { closed_with_outcome: 1, closed: 1, dropped: 1, items: 2, confirmed: 1, budget_min: 30, over_budget_items: 1, session_over_budget: false });
  assert.equal(metric(card, 'agenda').verdict, 'amber', 'all closed or dropped, but item 1 ran past its 1-minute share');
  assert.deepEqual(card.detail.agenda.rows[0], { id: 1, status: 'done', outcome: true, confirmed: true, minutes: 1.7, budget_min: 1, over_budget: true, requests: 5, usd: 0.406 }, 'an item\'s $ is what keys paid (B52): the Claude Code job is on a plan');
  assert.match(SC.render(card, { md: true }), /\| 1 \| done \| yes, confirmed \| 1\.7 \| 1 \(over\) \|/);
  assert.equal(metric(card, 'deliverables').value.at_end, 1);
  assert.equal(metric(card, 'parallel').value.peak_while_talking, 2); assert.equal(metric(card, 'parallel').verdict, 'green');
  const chat = metric(card, 'chat_lines').value; assert.equal(chat.belonged_in_chat, 1); assert.equal(chat.by.Alpha.link, 1);
  const cost = card.detail.cost;
  assert.equal(cost.source, 'events');
  assert.equal(cost.by_agent.Conn.usd, 0.4); assert.equal(cost.by_agent.Conn.cached_share, 0.75);
  assert.equal(cost.by_agent.Alpha.usd, 0.5, 'a Claude Code job\'s price from its raw stream');
  assert.equal(cost.by_agent.Neon.unpriced_calls, 1, 'an engine with tokens and no price');
  assert.equal(cost.total_usd, 0.906, 'host 0.4, the job 0.5, six transcribed turns 0.006');
  // B52: the metric scores what API keys paid; the plan job is tokens, reported apart
  assert.equal(cost.paid_usd, 0.406, 'host 0.4 and transcription 0.006; the Claude Code job (0.5 at list) is plan-included');
  assert.equal(cost.plan.list_usd, 0.5); assert.ok(cost.plan.by_agent.Alpha && cost.plan.by_agent.Neon, 'plan agents by name');
  assert.equal(cost.plan.by_agent.Alpha.input_cached, 900);
  const sp = metric(card, 'spend');
  assert.equal(sp.value.paid_usd, 0.406); assert.equal(sp.value.plan_tokens.list_usd, 0.5); assert.equal(sp.value.build_tokens, null);
  assert.equal(sp.verdict, 'red', 'TTS not measured (a paid gap), and $0.41 in under 2 minutes is over $10 an hour');
  assert.match(sp.note, /agent voices/); assert.match(sp.note, /plan_tokens/);
  assert.match(SC.render(card), /Paid \(API keys\), per service/); assert.match(SC.render(card), /Agents on plans/);
  assert.equal(metric(card, 'follow').verdict, 'grey');
  // nothing in the output quotes what was said
  const out = JSON.stringify(card) + SC.render(card, { md: true });
  for (const said of ['open the plan', 'draft the summary', 'working on', 'let me check']) assert.ok(!out.includes(said), said);
  assert.match(SC.render(card, { md: true }), /\| Host replies cancelled \(talked over\) \| 1\/4 \(25%\)/);
});

// B51 (10 Dec ~10:27, "time to first valuable reaction"): the ask to the first slide of the walkthrough answering it
test('ask to first slide shown: one row per new walkthrough, a continued one is not a new ask', () => {
  const dir = path.join(TMP, 'walk'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'Walk', participants: PEOPLE }));
  const ev = []; let seq = 0;
  const at = (s, src, tag, text, data) => ev.push({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  at(8, 'human', 'VAD', 'speech started', { item_id: 'i1' }); at(10, 'human', 'VAD', 'speech stopped', { item_id: 'i1' });
  at(10.3, 'human', 'STT', 'Alpha, walk me through the deck.', { item_id: 'i1', text: 'Alpha, walk me through the deck.' });
  at(10.5, 'human', 'TASK', 't1 Nic -> Alpha', { task: { id: 't1', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:i1', ms: 200 } } });
  at(55, 'fable', 'WALK', "Alpha's walkthrough w1: started (3 steps, plays through): Alpha deck", { walkthrough: 'w1', op: 'start' });
  at(55.4, 'fable', 'LAYOUT', "stage deck.url - Alpha's walkthrough, step 1");
  at(70, 'fable', 'WALK', "Alpha's walkthrough w1: continued from slide 3 of 11 (2 steps, plays through)", { walkthrough: 'w1', op: 'continue' });
  at(71, 'fable', 'LAYOUT', "stage deck.url - Alpha's walkthrough, step 1");
  at(90, 'director', 'END', 'session ended');
  fs.writeFileSync(path.join(dir, 'events.jsonl'), ev.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const card = SC.run(dir);
  const m = metric(card, 'first_slide');
  assert.deepEqual(m.value, { median_s: 45.4, longest_s: 45.4, within: 1, of: 1 });
  assert.equal(m.verdict, 'green');
  assert.match(SC.render(card, { md: true }), /median 45.4 s, longest 45.4 s, 1\/1 walkthroughs in target/);
  assert.deepEqual(card.detail.first_slides.map((x) => [x.walkthrough, x.first_slide_s]), [['w1', 45.4]]);
});

test('the usage ledger, when the folder has one, is the cost source', () => {
  const dir = path.join(TMP, 's2');
  const ts = (s) => new Date(T0 + s * 1000).toISOString();
  writeSession(dir, { usage: [
    { ts: ts(12), agent: 'voice', component: 'host', model: 'gpt-realtime-2.1', input_uncached: 200, input_cached: 600, cache_write: 0, output: 100, audio_in: 0, audio_out: 0, cost_usd: 0.3 },
    { ts: ts(40), agent: 'director', component: 'session', input_uncached: 1000, input_cached: 9000, cache_write: 0, output: 500, cost_usd: 1.2 },
    { ts: ts(50), agent: 'director', component: 'session', item: 'follow', input_uncached: 100, input_cached: 2900, cache_write: 0, output: 0, cost_usd: 0.05 },
    { ts: ts(60), agent: 'fable', component: 'tts', input_uncached: 50, cost_usd: 0.01 },
    { ts: ts(9999), agent: 'voice', component: 'host', cost_usd: 99 }, // outside the window
  ] });
  const card = SC.run(dir);
  const c = card.detail.cost;
  assert.equal(c.source, 'usage.jsonl');
  assert.equal(c.total_usd, 1.56);
  assert.equal(c.by_agent.Claude.usd, 1.25); assert.equal(c.by_agent.Claude.cached_share, 0.92);
  assert.deepEqual(c.not_measured, [], 'TTS and sessions are in the ledger');
  assert.equal(metric(card, 'spend').verdict, 'red', 'complete (not amber), and $1.56 in 2 minutes is over $10 an hour');
  const f = metric(card, 'follow'); assert.equal(f.verdict, 'amber'); assert.ok(f.value.Claude > 0);
});

test('B52: the cost metric scores what API keys paid; plan agents are tokens; build work is apart', () => {
  const dir = path.join(TMP, 's2b');
  const ts = (s) => new Date(T0 + s * 1000).toISOString();
  const SUB = 'api-equivalent on subscription';
  writeSession(dir, { usage: [
    { ts: ts(12), agent: 'voice', component: 'host', model: 'gpt-realtime-2.1', input_uncached: 200, input_cached: 600, cache_write: 0, output: 100, cost_usd: 0.03, cost_basis: 'api' },
    { ts: ts(20), id: 'stt:1', agent: 'system', component: 'captions', input_uncached: 10, cost_usd: 0.001, cost_basis: 'api' },
    { ts: ts(40), agent: 'director', component: 'session', input_uncached: 1000, input_cached: 9000, cache_write: 0, output: 500, cost_usd: 1.2, cost_basis: SUB },
    { ts: ts(45), agent: 'director', sub: 'agent-b', component: 'session', input_uncached: 50, input_cached: 50000, cache_write: 500, output: 2000, cost_usd: 4, cost_basis: SUB, work: 'build' },
    { ts: ts(60), agent: 'fable', component: 'tts', input_uncached: 50, cost_usd: 0.01, cost_basis: 'api' },
  ] });
  const card = SC.run(dir);
  const c = card.detail.cost;
  assert.equal(c.paid_usd, 0.041, 'voice, transcription and speech only');
  assert.equal(c.total_usd, 5.241, 'the blended list total is still there, in the detail');
  assert.equal(c.plan.input_cached, 9000); assert.equal(c.plan.list_usd, 1.2); assert.ok(c.plan.by_agent.Claude);
  assert.equal(c.build.calls, 1); assert.equal(c.build.input_cached, 50000); assert.equal(c.build.list_usd, 4);
  assert.deepEqual(Object.keys(c.by_service).sort(), ['Live voice model', 'Speech (agent voices)', 'Transcription']);
  const sp = metric(card, 'spend');
  assert.equal(sp.verdict, 'green', '$0.04 paid in about 2 minutes is under $10 an hour; $5 of plan and build list price does not count');
  assert.equal(sp.value.build_tokens.output, 2000);
  assert.match(SC.render(card), /Build work \(outside the meeting\)/);
});

test('windows: --from and --to by seq or time', () => {
  const dir = path.join(TMP, 's3'); const ev = writeSession(dir);
  const firstHalf = SC.run(dir, { to: String(ev.find((e) => e.text === 'Hmm interesting').seq) });
  assert.equal(firstHalf.detail.requests.length, 2);
  const late = SC.run(dir, { from: new Date(T0 + 85_000).toISOString() });
  assert.equal(late.detail.requests.length, 2); assert.equal(late.window.from, new Date(T0 + 85_000).toISOString());
});

test('--live re-reads while the room runs, and survives a missing or half-written file', async () => {
  const dir = path.join(TMP, 's4'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ participants: PEOPLE }));
  const p = spawn(process.execPath, [path.join(ROOT, 'scripts/scorecard.mjs'), dir, '--live', '--every', '0.2', '--md'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); let err = ''; p.stderr.on('data', (d) => { err += d; });
  const until = async (re) => { const t = Date.now(); while (!re.test(out)) { if (Date.now() - t > 8000) throw new Error(`timed out on ${re}: ${out.slice(-400)} ${err}`); await new Promise((r) => setTimeout(r, 50)); } };
  try {
    await until(/waiting for .*events\.jsonl/);
    const src = path.join(TMP, 's1', 'events.jsonl');
    const lines = fs.readFileSync(src, 'utf8').split('\n');
    fs.writeFileSync(path.join(dir, 'events.jsonl'), `${lines.slice(0, 12).join('\n')}\n{"seq": 99, "ts": "2026`); // a line being written
    await until(/Request to visible acknowledgement \(voice or screen\) \| median 0\.6 s/);
    fs.writeFileSync(path.join(dir, 'events.jsonl'), lines.join('\n'));
    await until(/Host replies cancelled \(talked over\) \| 1\/4/);
    assert.equal(p.exitCode, null, 'still running');
  } finally { p.kill('SIGINT'); }
});

// ---------- B28: a task records the human turn it followed ----------
test('B28: tasks.create records the human turn it followed (within TURN_LINK_MS), never a stale one', async () => {
  const events = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })), tasks: {}, brain: { runtime: 'claude-code' } },
    directorId: 'director', humanId: 'human', names: { human: 'Nic' }, state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id, store: { readText: async () => '', append: async () => {} },
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, data: o?.data }), push() {}, clients: new Set() }, inject() {}, sysItem: (x) => x, chatPost: (m) => m, jobs: { cancel() {}, get: () => null },
  };
  ctx.tasks = await createTasks(ctx, { startJob: () => 'j1' });
  ctx.lastHuman = { text: 'Neon, check the churn', at: Date.now() - 300, ref: 'stt:item_q' };
  const a = (await ctx.tasks.create({ to: 'gemini', ask: 'check the churn' }, 'voice')).task;
  assert.equal(a.turn.ref, 'stt:item_q'); assert.ok(a.turn.ms >= 300 && a.turn.ms < 5000);
  assert.equal(events.find((e) => e.tag === 'TASK').data.task.turn.ref, 'stt:item_q', 'on the TASK event the scorecard reads');
  ctx.lastHuman = { text: 'old', at: Date.now() - TURN_LINK_MS - 1, ref: 'stt:item_old' };
  const b = (await ctx.tasks.create({ to: 'fable', ask: 'something later' }, 'director')).task;
  assert.equal(b.turn, undefined);
});

test('B28 end to end: a spoken address becomes a task linked to its turn, and the scorecard follows the link', async () => {
  const DIR = path.join(TMP, 'room'); fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Scorecard room', room: { ack: false }, runtimes_allowed: ['claude-code'], participants: PEOPLE.filter((p) => p.id !== 'gemini') }));
  const { startServer } = await import('../server/index.mjs');
  let S; let PORT;
  for (let i = 0; i < 10 && !S; i++) { PORT = 4640 + Math.floor(Math.random() * 10); try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  try {
    const BASE = `http://127.0.0.1:${PORT}`; const APP = BASE;
    const req = async (p, body, headers = {}) => (await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, Origin: APP, ...headers }, body: JSON.stringify(body) })).json();
    await S.ctx.markStarted();
    const lease = (await req('/api/do/room.take_control', { args: { tab: 'tab-sc' }, by: 'human' })).lease;
    await req('/api/rt', { events: [{ type: 'input_audio_buffer.speech_started', item_id: 'item_sc1' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'item_sc1' },
      { type: 'conversation.item.input_audio_transcription.completed', item_id: 'item_sc1', transcript: 'Alpha, please draft the summary.', usage: { type: 'duration', seconds: 2 } }] }, { 'x-conn-lease': lease });
    const t0 = Date.now(); let task;
    while (!(task = S.ctx.bus.recent.find((e) => e.tag === 'TASK' && e.data?.task?.to === 'fable')) && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 25));
    assert.ok(task, 'the address became a task');
    assert.equal(task.data.task.turn.ref, 'stt:item_sc1');
    let card; let r; const t1 = Date.now(); // events.jsonl is appended asynchronously
    while (!(r = (card = SC.run(DIR)).detail.requests.find((x) => x.target === 'fable' && x.task)) && Date.now() - t1 < 5000) await new Promise((res) => setTimeout(res, 50));
    assert.ok(r, JSON.stringify(card.detail.requests)); assert.equal(r.how, 'task.turn'); assert.equal(r.task, task.data.task.id);
  } finally { await S?.close(); }
});

test('client.error: app errors become BUG events and the scorecard counts them', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'sc-bug-'));
  const ev = [
    { seq: 1, ts: '2026-12-11T09:00:00.000Z', src: 'system', tag: 'CONNECT', text: 'server ready' },
    { seq: 2, ts: '2026-12-11T09:00:05.000Z', src: 'human', tag: 'BUG', text: 'error: x is undefined (App.tsx:10)', data: { kind: 'error', message: 'x is undefined' } },
    { seq: 3, ts: '2026-12-11T09:10:00.000Z', src: 'system', tag: 'END', text: 'room ended' },
  ];
  writeFileSync(join(dir, 'events.jsonl'), ev.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const out = JSON.parse(execFileSync(process.execPath, ['scripts/scorecard.mjs', dir, '--json'], { encoding: 'utf8' }));
  const all = (out.metrics || out.sessions?.[0]?.metrics || []);
  const bug = all.find((m) => m.id === 'bugs');
  assert.ok(bug, 'bugs metric present');
  assert.equal(bug.value.app_errors, 1);
  assert.equal(bug.verdict, 'red');
});

// ---------- B124, B125, B127, B129 (the wedding room, 12 Dec): what the human lived through, from events alone ----------
// Made-up words throughout. Each part is its own little room, checked on its own, then all of them in one folder.
const evAt = () => { const ev = []; let seq = 0; const at = (s, src, tag, text, data) => { ev.push({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) }); return ev; }; return { ev, at }; };
const said = (at, s0, s1, id, text, extra = {}) => { at(s0, 'human', 'VAD', 'speech started', { item_id: id }); at(s1, 'human', 'VAD', 'speech stopped', { item_id: id }); at(s1 + 0.3, 'human', 'STT', text, { item_id: id, text, ...extra }); };
const clip = (at, src, s0, s1, url, status = 'played') => { at(s0, src, 'CLIP', 'started', { url, status: 'started' }); at(s1, src, 'CLIP', status, { url, status }); };

function talkOverRoom() {
  const { ev, at } = evAt();
  clip(at, 'fable', 10, 15.2, '/a/1.mp3', 'cut'); said(at, 12, 13, 'o1', 'Neat.'); // Alpha goes on 3.2 s after his first word
  clip(at, 'fable', 20, 22.3, '/a/2.mp3', 'cut'); said(at, 22, 23, 'o2', 'Wait.'); // cut 0.3 s in: fine
  clip(at, 'voice', 30, 36, '/a/3.mp3'); said(at, 31, 32, 'o3', 'Right.'); // the host's own clip: the cancelled-replies metric's
  clip(at, 'gemini', 40, 45, '/a/4.mp3'); said(at, 41, 42, 'o4', 'Neon heard itself.', { unsure: true }); // its own line heard back
  clip(at, 'director', 50, 54, '/a/5.mp3'); said(at, 47, 51, 'o5', 'And so the plan is fine.'); // he was talking when it began
  return ev;
}
function stopRoom() {
  const { ev, at } = evAt();
  clip(at, 'gemini', 49, 56, '/s/1.mp3', 'cut'); said(at, 50, 52, 's1', 'Okay. Stop it, please.'); // still on 5 s after "stop"
  clip(at, 'fable', 58, 61, '/s/2.mp3', 'cut'); said(at, 60, 63, 's2', 'Hello there, stop it now.');
  at(61, 'human', 'RT', 'the agent speaking is cut by: "Hello there,"'); // cut before he got to "stop": it stopped
  at(69, 'voice', 'RT', 'audio started'); at(70, 'human', 'CHAT', 'Nic: stop', { msg: { id: 'c1', text: 'stop' } }); at(72, 'voice', 'RT', 'audio stopped'); // typed; the host went on 2 s
  said(at, 80, 81, 's3', "It doesn't stop when I ask."); said(at, 82, 83, 's4', "I'm going to stop here."); // talk about stopping
  return ev;
}
function navRoom() {
  const { ev, at } = evAt();
  at(100, 'fable', 'WALK', "Alpha's walkthrough w1: started (4 steps, plays through): The plan", { walkthrough: 'w1', at: 0, n: 4, status: 'starting', op: 'start' });
  said(at, 110, 112, 'n1', 'Please go back to the previous slide.');
  at(112.4, 'fable', 'CANVAS', 'Alpha drove deck.url: play plan/two -> on screen, 40 ms', { tab: 'deck.url', ok: true, visible: true, ms: 40 });
  said(at, 120, 120.5, 'n2', 'Next.');
  at(121, 'fable', 'CANVAS', 'Alpha drove deck.url: state -> on screen, 0 ms', { tab: 'deck.url', ok: true, visible: true, ms: 0 }); // a read, not a move
  at(121.5, 'fable', 'WALK', "Alpha's walkthrough w1: next (Alpha)", { walkthrough: 'w1', at: 2, n: 4, status: 'playing', op: 'next' }); // reported, never drove
  said(at, 130, 131, 'n0', "What's going on with the colours?"); // not a move
  said(at, 140, 141, 'n3', 'Go to the pricing page.');
  at(141.5, 'human', 'TASK', 't5', { task: { id: 't5', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:n3', ms: 0 } } });
  at(145, 'fable', 'TASK', 't5', { task: { id: 't5', from: 'human', to: 'fable', status: 'delivered', turn: { ref: 'stt:n3', ms: 0 } } }); // "done", nothing moved
  at(150, 'fable', 'WALK', "Alpha's walkthrough w1: stopped", { walkthrough: 'w1', at: 2, n: 4, status: 'stopped' });
  said(at, 160, 161, 'n4', 'Go back to the start.'); // no tour running: not a tour move
  return ev;
}
function routeRoom() {
  const { ev, at } = evAt();
  said(at, 200, 202, 'r1', 'Alpha, could you draft the intro?');
  at(202.3, 'human', 'TASK', 't1', { task: { id: 't1', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:r1', ms: 0 } } });
  at(220, 'fable', 'TASK', 't1', { task: { id: 't1', from: 'human', to: 'fable', status: 'delivered', turn: { ref: 'stt:r1', ms: 0 } } });
  said(at, 210, 212, 'r2', "I'd like Neon to look up the price."); // nobody: the director starts it by hand 18 s later
  at(230, 'director', 'JOB+', 'j2 [gemini] Neon: the price', { job: 'j2', agent: 'gemini', runtime: 'antigravity' });
  said(at, 240, 242, 'r3', 'Look how Neon was talking over me.'); // about Neon, not an ask
  said(at, 250, 251, 'r4', 'Claude, can you note that?');
  at(255, 'director', 'VOICE', 'Noted.'); // the director takes it from the feed itself
  said(at, 260, 270, 'r5', 'We spoke about the pricing a while ago, and I keep thinking about it. Neon, please compare the plans.');
  at(262, 'gemini', 'FLOOR', 'Neon holds the floor (one line)', { kind: 'granted', to: 'gemini', by: 'gemini' }); // its own older line, not this ask
  return ev;
}
function silentRoom() {
  const { ev, at } = evAt();
  const task = (s, src, id, to, status) => at(s, src, 'TASK', id, { task: { id, from: 'human', to, status } });
  task(300, 'human', 't9', 'fable', 'queued'); task(301, 'fable', 't9', 'fable', 'accepted');
  at(302, 'fable', 'STATUS', 'Alpha: writing building the page', { state: 'writing', note: 'building the page', by: 'fable' });
  at(330, 'system', 'HOLDING', 'Alpha owns the turn', { to: 'fable', text: 'Alpha is looking into it.' });
  at(330, 'fable', 'STATUS', 'Alpha: thinking looking into it', { state: 'thinking', note: 'looking into it', by: 'fable' }); // the room's, not Alpha's
  at(400, 'fable', 'CHAT', 'Alpha: halfway there'); // 98 s after its last own word
  task(420, 'fable', 't9', 'fable', 'delivered');
  task(300, 'human', 't10', 'gemini', 'queued'); task(350, 'gemini', 't10', 'gemini', 'delivered'); // 50 s: fine
  return ev;
}

test('B124: an agent clip still playing 0.5 s after his words start talks over him (the host and his own echo are apart)', () => {
  const r = SC.talkOver({ events: talkOverRoom() }, R);
  assert.equal(r.count, 2); assert.deepEqual(r.by, { Alpha: 1, Claude: 1 });
  assert.deepEqual(r.rows.map((x) => x.over_s), [3.2, 4]);
  assert.equal(r.longest_s, 4, 'a clip that starts while he talks counts from its own start');
});

test('B124: a stop that did not stop, and what is not a stop', () => {
  for (const s of ['Stop.', 'stop it please', 'Okay, Alpha, stop.', 'Could you stop talking?', 'Quiet, please.', 'Hello, stop it please.', 'Enough.']) assert.ok(SC.stopCommand(s, R), s);
  for (const s of ["It doesn't stop.", "I'm going to stop here.", 'The bus stop is near.', 'Stop by the market later.']) assert.equal(SC.stopCommand(s, R), null, s);
  const r = SC.stops({ events: stopRoom() }, R);
  assert.equal(r.said, 3); assert.equal(r.failed, 2);
  assert.deepEqual(r.rows.map((x) => [x.via, x.stopped, x.over_s ?? null]), [['voice', false, 5.5], ['voice', true, null], ['chat', false, 2]]);
  assert.deepEqual(r.rows[0].by, ['Neon']); assert.deepEqual(r.rows[2].by, ['Conn'], 'the host stops on "stop" too');
});

test('B127: tour navigation, request to the canvas answer, and moves reported done that never landed', () => {
  for (const s of ['Please go back to the previous screen.', 'Next.', 'back', 'Go to the pricing page.', 'Back to the lodge page.', 'next slide please']) assert.ok(SC.isNavigation(s), s);
  for (const s of ["What's going on?", "I'm going to stop here.", 'The last time we met.']) assert.equal(SC.isNavigation(s), false, s);
  assert.ok(SC.isNavigation('Let us move on.'), 'B127: in a tour, "move on" is the tour\'s own next');
  const r = SC.navigation({ events: navRoom() }, R);
  assert.equal(r.requests, 3, 'three moves asked in the tour; a question and a move after it stopped are not counted');
  assert.deepEqual(r.rows.map((x) => x.landed_s), [0.4, null, null]);
  assert.equal(r.median_s, 0.4); assert.equal(r.no_answer, 2);
  assert.deepEqual(r.unlanded.map((x) => x.what), ['tour next', 'task t5 delivered']);
});

test('B125: a named ask with no task for that agent within 10 s is a routing miss', () => {
  const r = SC.routingMisses({ events: routeRoom() }, R);
  assert.equal(r.named_asks, 4, 'Alpha, Neon, Claude and Neon again; "Neon was talking" is about Neon');
  assert.deepEqual(r.rows.map((x) => [x.to, x.later_s]), [['Neon', 18], ['Neon', null]]);
  assert.equal(r.rows[0].later_by, 'Claude');
});

test('B129: an agent holding an open task says nothing for over 60 s; the room\'s holding status is not its word', () => {
  const r = SC.silentAgents({ events: silentRoom() }, R, { end: T0 + 500_000 });
  assert.equal(r.count, 1); assert.equal(r.longest_s, 98); assert.equal(r.rows[0].agent, 'Alpha');
});

test('the five in one folder: verdicts, the table, and no words quoted', () => {
  const dir = path.join(TMP, 'lived'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'Lived', participants: PEOPLE }));
  const all = [talkOverRoom(), stopRoom(), navRoom(), routeRoom(), silentRoom()].flat().sort((a, b) => a.ts.localeCompare(b.ts)).map((e, i) => ({ ...e, seq: i + 1 }));
  fs.writeFileSync(path.join(dir, 'events.jsonl'), all.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const card = SC.run(dir);
  for (const id of ['talk_over', 'stop', 'navigation', 'routing', 'silent_agents']) assert.equal(metric(card, id).verdict, 'red', id);
  assert.deepEqual(metric(card, 'navigation').value, { median_s: 0.4, longest_s: 0.4, within: 1, of: 3, no_answer: 2, not_landed: 2 });
  assert.deepEqual(metric(card, 'routing').value, { missed: 2, of: 4 });
  const md = SC.render(card, { md: true });
  assert.match(md, /\| Tour navigation: .* \| 3 requests: median 0\.4 s, longest 0\.4 s, 1\/3 in 1 s, 2 never answered by the canvas; 2 moves that never reached the canvas \|/);
  assert.match(md, /\| Asks to a named agent with no task for it within 10 s \(B125\) \| 2 of 4 named asks \| none \| red \|/);
  assert.match(md, /\| Agents silent while holding an open task .* \| 1 stretch over 60 s, longest 98 s/);
  const out = JSON.stringify(card) + md;
  for (const w of ['pricing page', 'draft the intro', 'compare the plans', 'halfway there', 'Neat']) assert.ok(!out.includes(w), w);
  // a quiet room: nothing to measure is grey, never a pass
  const q = path.join(TMP, 'quiet'); fs.mkdirSync(q, { recursive: true });
  fs.writeFileSync(path.join(q, 'config.json'), JSON.stringify({ title: 'Quiet', participants: PEOPLE }));
  const { ev, at } = evAt(); said(at, 1, 2, 'q1', 'Hmm.'); fs.writeFileSync(path.join(q, 'events.jsonl'), ev.map((e) => JSON.stringify(e)).join('\n') + '\n');
  const c2 = SC.run(q);
  assert.deepEqual(['stop', 'navigation', 'routing'].map((id) => metric(c2, id).verdict), ['grey', 'grey', 'grey']);
  assert.deepEqual(['talk_over', 'silent_agents'].map((id) => metric(c2, id).verdict), ['green', 'green']);
});

// ---------- the review of B124 to B129 (Codex, 12 Dec): one sequence per finding, made-up words ----------
const one = (build) => { const { ev, at } = evAt(); build(at); return { events: ev }; };

test('review: a typed ask is routed by the task its CHAT line records, even when the TASK came first', () => {
  const S = one((at) => {
    at(10, 'human', 'TASK', 't3', { task: { id: 't3', from: 'human', to: 'gemini', status: 'queued', turn: { ref: 'chat:m1' } } });
    at(10.001, 'human', 'CHAT', 'Nic to Neon: Neon, please check the tide table. [task t3]', { msg: { id: 'm1', text: 'Neon, please check the tide table.' }, to: ['gemini'], task: 't3' });
    at(40, 'human', 'CHAT', 'Nic to Neon: Neon, please check the moon too. [job j4 started]', { msg: { id: 'm2', text: 'Neon, please check the moon too.' }, to: ['gemini'], job: 'j4' });
    at(39.999, 'director', 'JOB+', 'j4', { job: 'j4', agent: 'gemini', runtime: 'antigravity' });
  });
  assert.deepEqual(SC.routingMisses(S, R), { named_asks: 2, missed: 0, rows: [] });
});

test('review: a routine update to work the agent already had does not route a new ask', () => {
  const S = one((at) => {
    at(1, 'human', 'TASK', 't1', { task: { id: 't1', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:old' } } });
    said(at, 20, 22, 'r9', 'Alpha, could you sketch the garden gate?');
    at(25, 'fable', 'TASK', 't1', { task: { id: 't1', from: 'human', to: 'fable', status: 'working', turn: { ref: 'stt:old' } } }); // progress on t1
  });
  const r = SC.routingMisses(S, R);
  assert.equal(r.missed, 1, 'the new ask reached nobody');
  // his words joining an open task are its task
  const J = one((at) => {
    at(1, 'human', 'TASK', 't1', { task: { id: 't1', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:old' } } });
    said(at, 20, 22, 'r9', 'Alpha, could you also add a hinge?');
    at(22.4, 'fable', 'TASK', 't1 Nic went on (one task, not a new one): "also add a hinge"', { task: { id: 't1', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:old' } } });
  });
  assert.equal(SC.routingMisses(J, R).missed, 0);
});

test('review: a walkthrough control said to the presenter is navigation, not a missed ask', () => {
  const S = one((at) => {
    at(1, 'fable', 'WALK', "Alpha's walkthrough w1: started", { walkthrough: 'w1', status: 'starting', op: 'start' });
    said(at, 10, 11, 'c1', 'Alpha, next slide.');
    at(11.6, 'fable', 'CANVAS', 'Alpha drove deck.url: play plan/two -> on screen, 30 ms', { ok: true, visible: true });
    said(at, 20, 21, 'c2', 'Alpha, next');
    at(21.5, 'fable', 'CANVAS', 'Alpha drove deck.url: play plan/three -> on screen, 30 ms', { ok: true, visible: true });
  });
  assert.equal(SC.routingMisses(S, R).named_asks, 0);
  assert.deepEqual(SC.navigation(S, R).rows.map((x) => x.landed_s), [0.6, 0.5]);
});

test('review: a mention of another slide, or a refusal to move, is not a navigation request', () => {
  const S = one((at) => {
    at(1, 'fable', 'WALK', "Alpha's walkthrough w1: started", { walkthrough: 'w1', status: 'starting', op: 'start' });
    said(at, 10, 12, 'd1', 'What did you mean on the previous slide?');
    said(at, 20, 23, 'd2', "No, I'm not asking you to go to the next page. Stay here.");
  });
  assert.equal(SC.navigation(S, R).requests, 0);
});

test('review: a continued walkthrough (same id after it ended) is a tour again', () => {
  const S = one((at) => {
    at(1, 'fable', 'WALK', "Alpha's walkthrough w1: started", { walkthrough: 'w1', status: 'starting', op: 'start' });
    at(5, 'fable', 'WALK', "Alpha's walkthrough w1: done", { walkthrough: 'w1', status: 'done' });
    at(30, 'fable', 'WALK', "Alpha's walkthrough w1: continued from slide 3", { walkthrough: 'w1', status: 'starting', op: 'continue' });
    said(at, 40, 41, 'e1', 'Go back to the map page.');
    at(41.8, 'fable', 'CANVAS', 'Alpha drove deck.url: open plan/map -> on screen, 40 ms', { ok: true, visible: true });
  });
  assert.deepEqual(SC.tours(S.events).map((x) => [x.start - T0, x.end === Infinity ? null : x.end - T0]), [[1000, 5000], [30000, null]]);
  assert.deepEqual(SC.navigation(S, R).rows.map((x) => x.landed_s), [0.8]);
});

test('review: a later move\'s canvas answer is never credited to an earlier move', () => {
  const S = one((at) => {
    at(1, 'fable', 'WALK', "Alpha's walkthrough w1: started", { walkthrough: 'w1', status: 'starting', op: 'start' });
    at(10, 'fable', 'WALK', "Alpha's walkthrough w1: back (Alpha)", { walkthrough: 'w1', status: 'playing', op: 'back' }); // drives nothing
    at(14, 'fable', 'WALK', "Alpha's walkthrough w1: next (Alpha)", { walkthrough: 'w1', status: 'playing', op: 'next' });
    at(14.2, 'fable', 'CANVAS', 'Alpha drove deck.url: play plan/two -> on screen, 30 ms', { ok: true, visible: true });
  });
  assert.deepEqual(SC.navigation(S, R).unlanded.map((x) => x.what), ['tour back']);
});

test('review: canvas element reads are not a move', () => {
  assert.equal(SC.canvasMove({ src: 'fable', tag: 'CANVAS', text: 'Alpha drove deck.url: elements -> on screen, 0 ms', data: { ok: true, visible: true } }, R), false);
  assert.equal(SC.canvasMove({ src: 'fable', tag: 'CANVAS', text: 'Alpha drove deck.url: state, elements -> on screen, 0 ms', data: { ok: true, visible: true } }, R), false);
});

test('review: the host cut off by "audio cleared" after a stop did not stop in time', () => {
  const S = one((at) => {
    at(10, 'voice', 'RT', 'audio started');
    at(11, 'human', 'CHAT', 'Nic: stop', { msg: { id: 'm1', text: 'stop' } });
    at(13, 'voice', 'BARGE', 'audio cleared');
  });
  const r = SC.stops(S, R);
  assert.deepEqual([r.failed, r.longest_s, r.rows[0].by], [1, 2, ['Conn']]);
});

test('review: open-task silence keeps counting during a live call with no END yet', () => {
  const build = (at) => { at(1, 'human', 'TASK', 't1', { task: { id: 't1', from: 'human', to: 'fable', status: 'queued' } }); at(5, 'fable', 'TASK', 't1', { task: { id: 't1', from: 'human', to: 'fable', status: 'accepted' } }); };
  assert.equal(SC.silentAgents(one(build), R).count, 0, 'a finished record ends at its last event');
  const L = one(build); L.live = true;
  const r = SC.silentAgents(L, R);
  assert.equal(r.count, 1, 'live: watched to now'); assert.ok(r.longest_s > 60);
});

test('review: the room\'s automatic acknowledgement in the agent\'s voice is not the agent\'s progress', () => {
  const S = one((at) => {
    at(0, 'human', 'TASK', 't1', { task: { id: 't1', from: 'human', to: 'fable', status: 'accepted' } });
    at(45, 'fable', 'VOICE', 'On it.', { url: '/ack/1.mp3', ack: true });
    at(45.2, 'fable', 'CLIP', 'started', { url: '/ack/1.mp3', status: 'started' }); at(46, 'fable', 'CLIP', 'played', { url: '/ack/1.mp3', status: 'played' });
    at(90, 'fable', 'TASK', 't1', { task: { id: 't1', from: 'human', to: 'fable', status: 'delivered' } });
  });
  const r = SC.silentAgents(S, R);
  assert.deepEqual([r.count, r.longest_s], [1, 90]);
});

// ---------- B135 (the wedding room 2, 15 Dec): the scorecard reads the B124 and B127 event formats ----------
const walk = (at, s, text, data) => at(s, 'fable', 'WALK', `Alpha's walkthrough w1: ${text}`, { walkthrough: 'w1', n: 4, status: 'playing', ...data });

test('B135: a move\'s own outcome line is the canvas answer: "on screen" landed, "did not land" did not', () => {
  const S = one((at) => {
    walk(at, 1, 'started', { status: 'starting', op: 'start' });
    walk(at, 10, 'next (Alpha)', { op: 'next' });
    walk(at, 10.3, 'next on screen (step 3 of 4), 295 ms (Alpha)', { op: 'next', landed: true, ms: 295, how: 'drive' }); // no CANVAS line
    walk(at, 20, 'back (Nic)', { op: 'back' });
    at(20.5, 'fable', 'CANVAS', 'Alpha drove deck.url: play plan/two -> on screen, 400 ms', { ok: true, visible: true });
    walk(at, 20.6, 'back on screen (step 2 of 4), 578 ms (Nic)', { op: 'back', landed: true, ms: 578, how: 'drive' });
    walk(at, 30, 'next (Alpha)', { op: 'next' });
    walk(at, 38, 'next did not land (timeout: the canvas did not answer): the canvas did not move (Alpha)', { op: 'next', landed: false, why: 'timeout: the canvas did not answer' });
    walk(at, 40, 'goto (Nic)', { op: 'goto' });
    walk(at, 40.5, 'goto did not land (paused before it landed): the canvas did not move (Nic)', { op: 'goto', landed: false, why: 'paused before it landed' }); // he paused it: not a failure
  });
  const r = SC.navigation(S, R);
  assert.deepEqual(r.unlanded.map((x) => [x.what, x.why]), [['tour next', 'timeout: the canvas did not answer']]);
});

test('B135: an outcome line answers a spoken move; a remark in the same turn delivers no move', () => {
  const S = one((at) => {
    walk(at, 1, 'started', { status: 'starting', op: 'start' });
    said(at, 10, 12, 'm1', 'Can you go to the previous slide, please?');
    walk(at, 12.4, 'back (Nic)', { op: 'back' });
    walk(at, 13, 'back on screen (step 2 of 4), 578 ms (Nic)', { op: 'back', landed: true, ms: 578, how: 'drive' });
    // "Stop. I'm eating." then "Now back, the next slide" run into one turn; the remark's task is delivered with no move
    said(at, 15, 16.6, 'm2', "Stop. I'm eating."); said(at, 16.6, 23, 'm3', 'Okay. Now move back up to the next slide.');
    at(17.2, 'human', 'TASK', 't31', { task: { id: 't31', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:m2' } } });
    at(20.7, 'fable', 'TASK', 't31', { task: { id: 't31', from: 'human', to: 'fable', status: 'delivered', turn: { ref: 'stt:m2' } } });
    at(23.6, 'human', 'TASK', 't32', { task: { id: 't32', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:m3' } } });
    walk(at, 26.7, 'next (Alpha)', { op: 'next' });
    walk(at, 27.1, 'next on screen (step 3 of 4), 414 ms (Alpha)', { op: 'next', landed: true, ms: 414, how: 'drive' });
    at(28.8, 'fable', 'TASK', 't32', { task: { id: 't32', from: 'human', to: 'fable', status: 'delivered', turn: { ref: 'stt:m3' } } });
  });
  const r = SC.navigation(S, R);
  assert.deepEqual(r.rows.map((x) => x.landed_s), [1, 4.1]);
  assert.deepEqual(r.unlanded, [], 'every move landed; the remark delivered no move of its own');
});

test('B135: a stop is timed from the word reaching the room (the cut, a caption, the room\'s stop), not from his first sound', () => {
  const S = one((at) => {
    // the cut held "Stop": the clip ends with it, 0.9 s after he began to speak: it stopped
    clip(at, 'fable', 10, 16.9, '/b/1.mp3', 'cut'); at(16, 'human', 'VAD', 'speech started', { item_id: 'x1' });
    at(16.9, 'human', 'RT', 'the agent speaking is cut by: "Stop"', { turn_cut: true, item_id: 'x1', said: 'Stop' });
    at(17.6, 'human', 'VAD', 'speech stopped', { item_id: 'x1' }); at(18.5, 'human', 'STT', 'Stop.', { item_id: 'x1', text: 'Stop.' });
    // a live caption held it; the clip went on 1.5 s after: it did not stop
    clip(at, 'gemini', 30, 33.5, '/b/2.mp3', 'cut'); at(31, 'human', 'VAD', 'speech started', { item_id: 'x2' });
    at(32, 'human', 'PARTIAL', '(partial) ... okay stop ...', { partial: true, item_id: 'x2', text: 'okay stop' });
    at(32.5, 'human', 'VAD', 'speech stopped', { item_id: 'x2' }); at(33, 'human', 'STT', 'Okay, stop.', { item_id: 'x2', text: 'Okay, stop.' });
    // only the room's own stop on his final words: the host's audio stops 0.3 s after it
    at(40, 'voice', 'RT', 'audio started'); at(41, 'human', 'VAD', 'speech started', { item_id: 'x3' }); at(42, 'human', 'VAD', 'speech stopped', { item_id: 'x3' });
    at(43, 'human', 'RT', 'Nic said stop: every voice stopped at once (B124)', { turn_stop: true, item_id: 'x3' }); at(43.1, 'human', 'STT', 'Quiet, please.', { item_id: 'x3', text: 'Quiet, please.' });
    at(43.3, 'voice', 'RT', 'audio stopped');
  });
  const r = SC.stops(S, R);
  assert.deepEqual(r.rows.map((x) => [x.from, x.stopped, x.over_s ?? null]), [['cut', true, null], ['caption', false, 1.5], ['room stop', true, null]]);
  assert.equal(r.failed, 1);
});

test('B135: host reply latency pairs his turn with the reply to it; unsolicited and muted lines are apart', () => {
  const S = one((at) => {
    const host = (s, id, kind) => at(s, 'voice', 'RT', kind === 'created' ? 'response.created' : kind === 'audio' ? 'audio started' : `response.done ${kind}`, kind === 'audio' ? {} : { response_id: id });
    at(0, 'voice', 'RT', 'response.created', { response_id: 'r0' }); host(0.5, 'r0', 'audio'); host(2, 'r0', 'completed'); // the opener: nobody asked
    // a plain reply, 1.2 s after his speech ended
    at(10, 'human', 'VAD', 'speech started', { item_id: 'h1' }); at(12, 'human', 'VAD', 'speech stopped', { item_id: 'h1' });
    at(12.4, 'human', 'RT', 'turn taken', { turn_end: true, item_id: 'h1', verdict: 'reply' });
    host(12.5, 'r1', 'created'); host(13.2, 'r1', 'audio'); host(15, 'r1', 'completed');
    host(26, 'r2', 'created'); host(27, 'r2', 'audio'); host(29, 'r2', 'completed'); // 15 s later, on its own (a floor given back)
    // a filler opener muted, its tool call runs, the follow-up is the first thing he hears: 4.5 s
    at(40, 'human', 'VAD', 'speech started', { item_id: 'h2' }); at(42, 'human', 'VAD', 'speech stopped', { item_id: 'h2' });
    host(42.2, 'r3', 'created'); host(42.8, 'r3', 'audio'); at(42.82, 'voice', 'PREEMPT', 'filler', { response_id: 'r3', why: 'filler' }); host(46, 'r3', 'completed');
    host(46.3, 'r4', 'created'); host(46.5, 'r4', 'audio'); host(48, 'r4', 'completed');
    // replaced to use a steer: the new response carries the turn: 2 s
    at(60, 'human', 'VAD', 'speech started', { item_id: 'h3' }); at(61, 'human', 'VAD', 'speech stopped', { item_id: 'h3' });
    host(61.2, 'r5', 'created'); at(61.6, 'voice', 'PREEMPT', 'steer', { response_id: 'r5', why: 'steer' }); host(61.7, 'r5', 'cancelled');
    host(62.2, 'r6', 'created'); host(63, 'r6', 'audio'); host(64, 'r6', 'completed');
    // muted, and nothing else: no reply heard
    at(70, 'human', 'VAD', 'speech started', { item_id: 'h4' }); at(71, 'human', 'VAD', 'speech stopped', { item_id: 'h4' });
    host(71.2, 'r7', 'created'); at(71.5, 'voice', 'PREEMPT', 'filler', { response_id: 'r7', why: 'filler' }); host(71.8, 'r7', 'audio'); host(72, 'r7', 'cancelled');
    // a turn the room dropped (no words) is answered by nobody: a response after it is not its reply
    at(80, 'human', 'VAD', 'speech started', { item_id: 'h5' }); at(81, 'human', 'VAD', 'speech stopped', { item_id: 'h5' });
    at(81.5, 'human', 'RT', 'turn dropped', { turn_end: true, item_id: 'h5', verdict: 'drop' }); host(82, 'r8', 'created'); host(82.5, 'r8', 'audio'); host(83, 'r8', 'completed');
  });
  const { rows, ...r } = SC.hostLatency(S, R);
  assert.deepEqual(r, { n: 3, median_s: 2, p90_s: 4.5, longest_s: 4.5, unsolicited: 3, muted: 1 });
  assert.deepEqual(rows.map((x) => x.heard_s), [1.2, 4.5, 2, null]);
});

// ---------- the review of B135 (Codex, 15 Dec) ----------
test('review: host latency follows a tool that ends after the response, audio that starts after it is done, and a reply stopped before its audio', () => {
  const host = (at, s, id, kind) => at(s, 'voice', 'RT', kind === 'created' ? 'response.created' : kind === 'audio' ? 'audio started' : `response.done ${kind}`, kind === 'audio' ? {} : { response_id: id });
  const turn = (at, s0, s1, id) => { at(s0, 'human', 'VAD', 'speech started', { item_id: id }); at(s1, 'human', 'VAD', 'speech stopped', { item_id: id }); };
  const S = one((at) => {
    // a tool call that takes 2 s: its continuation comes 0.3 s after the tool ends (TOOL), 3.5 s after he stopped
    turn(at, 0, 2, 'h1'); host(at, 2.2, 'r1', 'created'); host(at, 2.5, 'r1', 'completed');
    at(4.5, 'voice', 'TOOL', 'ask_agent agent="codex"', { tool: 'ask_agent' }); host(at, 4.8, 'r2', 'created'); host(at, 5.5, 'r2', 'audio'); host(at, 7, 'r2', 'completed');
    // the response is done before its audio starts (scheduler.ts plays it after): still its reply, 1.5 s
    turn(at, 20, 22, 'h2'); host(at, 22.2, 'r3', 'created'); host(at, 22.9, 'r3', 'completed'); host(at, 23.5, 'r3', 'audio');
    // stopped by the room before any audio (floor.mjs preemptVoice): a muted turn
    turn(at, 40, 41, 'h3'); host(at, 41.2, 'r4', 'created'); at(41.25, 'voice', 'PREEMPT', 'floor', { response_id: 'r4', why: 'floor' }); host(at, 41.4, 'r4', 'cancelled');
  });
  const { rows, ...r } = SC.hostLatency(S, R);
  assert.deepEqual(rows.map((x) => x.heard_s), [3.5, 1.5, null]);
  assert.deepEqual([r.n, r.unsolicited, r.muted], [2, 0, 1]);
});

test('review: a move said across two segments keeps its task link; a confirmed room stop with no words this grammar reads is a stop', () => {
  const N = one((at) => {
    at(1, 'fable', 'WALK', "Alpha's walkthrough w1: started", { walkthrough: 'w1', status: 'starting', op: 'start' });
    said(at, 10, 11, 'g1', 'Could you go to the'); said(at, 11.2, 12, 'g2', 'pricing page?');
    at(12.5, 'human', 'TASK', 't7', { task: { id: 't7', from: 'human', to: 'fable', status: 'queued', turn: { ref: 'stt:g2' } } });
    at(15, 'fable', 'TASK', 't7', { task: { id: 't7', from: 'human', to: 'fable', status: 'delivered', turn: { ref: 'stt:g2' } } }); // nothing moved
  });
  assert.deepEqual(SC.navigation(N, R).unlanded.map((x) => x.what), ['task t7 delivered']);
  const S = one((at) => {
    clip(at, 'fable', 10, 13, '/h/1.mp3', 'played'); // went on 2.5 s past it
    at(10.2, 'human', 'VAD', 'speech started', { item_id: 'k1' });
    at(10.5, 'human', 'RT', 'Nic said stop: every voice stopped at once (B124)', { turn_stop: true, item_id: 'k1' }); // "hang on", captions only
    at(11, 'human', 'VAD', 'speech stopped', { item_id: 'k1' });
    clip(at, 'gemini', 20, 21.2, '/h/2.mp3', 'cut'); at(20.5, 'human', 'VAD', 'speech started', { item_id: 'k2' });
    at(21, 'human', 'RT', 'the agent speaking is cut by: "Hang on"', { turn_cut: true, item_id: 'k2', said: 'Hang on' });
    at(21.3, 'human', 'RT', 'Nic said stop', { turn_stop: true, item_id: 'k2' }); at(21.5, 'human', 'VAD', 'speech stopped', { item_id: 'k2' });
    at(22, 'human', 'STT', 'Hang on.', { item_id: 'k2', text: 'Hang on.' });
  });
  const r = SC.stops(S, R);
  assert.deepEqual(r.rows.map((x) => [x.from, x.stopped, x.over_s ?? null]), [['room stop', false, 2.5], ['cut', true, null]]);
});

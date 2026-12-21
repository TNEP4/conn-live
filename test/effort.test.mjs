import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTERS } from '../server/runtimes.mjs';

test('claude-code jobs pass --effort when one is set, and nothing otherwise', () => {
  const a = ADAPTERS['claude-code'];
  const low = a.args({ prompt: 'p', dirs: [], model: 'opus', effort: 'low' });
  assert.equal(low[low.indexOf('--effort') + 1], 'low');
  assert.ok(!a.args({ prompt: 'p', dirs: [], model: 'opus' }).includes('--effort'));
  assert.ok(!a.args({ prompt: 'p', dirs: [], model: 'opus', effort: 'bogus' }).includes('--effort'));
});

test('codex jobs map effort to model_reasoning_effort (xhigh and max become high)', () => {
  const a = ADAPTERS.codex;
  assert.ok(a.args({ prompt: 'p', cwd: '/tmp', effort: 'low' }).includes('model_reasoning_effort="low"'));
  assert.ok(a.args({ prompt: 'p', cwd: '/tmp', effort: 'max' }).includes('model_reasoning_effort="high"'));
  assert.ok(!a.args({ prompt: 'p', cwd: '/tmp' }).some((x) => String(x).startsWith('model_reasoning_effort')));
});

test('codex jobs default to GPT-6.3 Astra; an agent\'s own model wins, a Claude alias does not', () => {
  const a = ADAPTERS.codex; const m = (model) => { const x = a.args({ prompt: 'p', cwd: '/tmp', model }); return x[x.indexOf('-m') + 1]; };
  assert.equal(m(undefined), process.env.CONN_LIVE_CODEX_MODEL || 'gpt-6.3-astra');
  assert.equal(m('haiku'), process.env.CONN_LIVE_CODEX_MODEL || 'gpt-6.3-astra');
  assert.equal(m('gpt-6.2-sol'), 'gpt-6.2-sol');
});

// B66 (10 Dec: Neon thought 16 to 20 s before a short answer out loud)
test('B66: only a short spoken question runs on quick_model; work and tasks nobody waits for keep the agent\'s own', async () => {
  const { isQuickAsk, agentJob } = await import('../server/named-agents.mjs');
  for (const t of ['What do similar apps charge per month, roughly?', 'Neon, is fourteen days a normal trial?', 'What do you think of this?']) assert.ok(isQuickAsk(t), t);
  for (const t of ['', 'Neon, review these three frames', 'Compare the three plans for me', 'Build me a deck on pricing', 'Can you research trial lengths?', `So ${'and then '.repeat(30)}what do you think?`]) assert.ok(!isQuickAsk(t), t || '(nothing heard)');
  assert.ok(!isQuickAsk('Go ahead', 'present the pricing deck'), 'the reason for the hand-off counts too');

  const ctx = { dir: '/tmp', config: { title: 'T', participants: [{ id: 'human', kind: 'human', name: 'Nic' }], search_roots: [], memory_roots: [], outputs: {}, brain: {} }, names: { human: 'Nic', voice: 'Conn' }, nameOf: (x) => x, agenda: { text: () => '' }, now: () => Date.now() };
  const neon = { id: 'neon', kind: 'agent', name: 'Neon', runtime: 'antigravity', model: 'slow', quick_model: 'quick', voice: 'sage' };
  ctx.lastHuman = { text: 'Is fourteen days a normal trial?', at: Date.now() };
  const model = (task, p = neon) => agentJob(ctx, p, { ask: 'q', by: 'human', task }).model;
  assert.equal(model({ id: 't1', floor: { by: 'voice' } }), 'quick');
  assert.equal(model({ id: 't1' }), 'slow', 'no one waits in silence');
  // the everyday case: said to the agent by name, no floor handed over (11 Dec replay: 51 s for one line)
  assert.equal(model({ id: 't1', addressed: true, said: ['is fourteen days a normal trial?'] }), 'quick');
  assert.equal(model({ id: 't1', addressed: true, said: ['review the three frames'] }), 'slow');
  assert.equal(model({ id: 't1', addressed: true }), 'slow', 'typed: the chat can wait');
  const prompt = (task) => agentJob(ctx, neon, { ask: 'q', by: 'human', task }).prompt;
  assert.match(prompt({ id: 't1', addressed: true, said: ['is fourteen days a normal trial?'] }), /short question said aloud/);
  assert.doesNotMatch(prompt({ id: 't1', addressed: true, said: ['review the three frames'] }), /short question said aloud/);
  assert.equal(model({ id: 't1', floor: { by: 'voice' } }, { ...neon, quick_model: undefined }), 'slow');
});

// B83 (11 Dec): "what do similar apps charge per month" reached Neon as a research brief and took 106 s
test('B83: a short question the host passes on stays the human\'s question, on quick_model; real research stays research', async () => {
  const { agentJob, humanWords, quickTask } = await import('../server/named-agents.mjs');
  const { createTasks } = await import('../server/tasks.mjs');
  const people = [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }, { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'neon', kind: 'agent', name: 'Neon', runtime: 'antigravity', model: 'slow', quick_model: 'quick', voice: 'sage' }];
  const room = () => ({ dir: '/tmp', directorId: 'director', humanId: 'human', config: { title: 'T', participants: people, search_roots: [], memory_roots: [], outputs: {}, brain: {} }, names: { human: 'Nic', voice: 'Conn', director: 'Claude' }, nameOf: (x) => people.find((p) => p.id === x)?.name || x, agenda: { text: () => '' }, now: () => Date.now(),
    state: { counters: {} }, saveState() {}, live: () => true, requireLive() {}, inject() {}, sysItem: (x) => x, chatPost: (m) => m, store: { readText: async () => '', append: async () => {} }, bus: { lines: [], emit(s, t, x) { this.lines.push(x); }, push() {}, onEmit() {} } });
  const brief = 'Research typical monthly pricing for similar apps. Focus on per-month ranges for individual and team plans, with examples and sources.';
  const pass = async (turns, ask) => {
    const ctx = room(); ctx.humanTurns = turns.map((text, i) => ({ text, at: Date.now() - (turns.length - i) * 2000 }));
    let job = null;
    const tasks = await createTasks(ctx, { startJob: (t) => { job = agentJob(ctx, people[3], { ask: tasks.askOf(t), by: t.from, task: t }); return 'j1'; } });
    const { task } = await tasks.create({ to: 'neon', ask, expects: { kind: 'research' } }, 'voice');
    return { task, job, line: ctx.bus.lines[0], ctx };
  };
  // the case itself: his words go, on the fast model, and Neon is told the rest is not asked for
  let r = await pass(['Claude, could you say something?', "Sweet. Let's ask Neon, please tell us what do similar apps charge per month."], brief);
  assert.match(r.task.ask, /^Sweet\. Let's ask Neon, please tell us what do similar apps charge per month\.$/);
  assert.equal(r.task.passed_as, brief); assert.equal(r.task.expects.kind, 'other');
  assert.equal(r.job.model, 'quick'); assert.match(r.job.prompt, /short question said aloud/); assert.match(r.job.prompt, /Nic's own words, passed on by Conn: answer exactly what he asks, no more/);
  // he asked for research: research it is, with his words beside the brief
  r = await pass(['Can Neon research what similar apps charge per month, with sources?'], brief);
  assert.equal(r.task.ask, brief); assert.equal(r.job.model, 'slow'); assert.doesNotMatch(r.job.prompt, /short question said aloud/);
  assert.match(r.job.prompt, /What Nic really said: "Can Neon research what similar apps charge/);
  assert.match(r.line, /\(Nic said: "Can Neon research/);
  // it took him two turns to ask for it
  r = await pass(['What do similar apps charge per month?', 'And I want the sources, in a report.'], brief);
  assert.equal(r.job.model, 'slow');
  // "it" needs the host's version: quick, but the ask keeps its meaning
  r = await pass(['Could Neon check that one?'], 'Check the price of the middle tier');
  assert.equal(r.task.ask, 'Check the price of the middle tier'); assert.equal(r.job.model, 'quick');
  // nothing he said is about it, and the host asks for work: work
  r = await pass(['Nice, I like that.'], 'Compare three trial lengths in a table');
  assert.equal(r.task.words, undefined); assert.equal(r.job.model, 'slow');
  // a draft is never a quick answer, whatever the words
  assert.equal(quickTask(r.ctx, { from: 'voice', ask: 'x', words: 'Can you do the same for me?', expects: { kind: 'draft' } }), false);
  assert.equal(humanWords(r.ctx, 'pricing'), null);
});

// Fixes from the 9 Dec Alpha room (docs/reviews/dogfood-2026-12-09-alpha-room.md): an attached agent's tasks wait for
// its live session, one sentence is one task, each agent has its own status, a refusal is not a doc, a follow-up
// versions the agent's own doc, and the floor waits for the holder's line to play.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTasks, MERGE_MS } from '../server/tasks.mjs';
import { createMemory } from '../server/memory.mjs';
import { giveFloor, finishFloor, onClipIssued, onClipFate } from '../server/floor.mjs';
import { landResult, isRefusal, ownArtifact } from '../server/named-agents.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code' },
  { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' },
];

function room(extra = {}) {
  const events = []; const jobs = []; const cancelled = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })), tasks: { attach_ms: 60 }, brain: { runtime: 'claude-code' } },
    directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    store: { readText: async () => '', append: async () => {} },
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, payload) => events.push({ push: type, ...payload }) },
    inject() {}, sysItem: (x) => x, chatPost: (m) => m, artifacts: { list: () => [] },
    jobs: { cancel: (id) => cancelled.push(id), get: () => null },
    ...extra,
  };
  return { ctx, events, jobs, cancelled };
}
const tasksFor = async (r) => createTasks(r.ctx, { startJob: (t) => { r.jobs.push(t.id); return `j${r.jobs.length}`; } });

test('a named agent with a live session: its task waits for that session, then falls back to a job', async () => {
  const r = room(); const tasks = await tasksFor(r);
  r.ctx.agentSeen = new Map([['fable', Date.now()]]); // Alpha acted with --as fable a moment ago
  const a = await tasks.create({ to: 'fable', ask: 'Take the mic and give the status' }, 'human');
  assert.equal(a.routed, 'live'); assert.equal(a.task.status, 'queued'); assert.deepEqual(r.jobs, [], 'no stand-in job yet');
  await tasks.accept(a.task.id, 'fable');
  assert.equal(tasks.get(a.task.id).owner, 'fable');
  await sleep(90); assert.deepEqual(r.jobs, [], 'accepted in time: the job never starts');
  // nobody answers within the window: a job takes it after all
  const b = await tasks.create({ to: 'fable', ask: 'Another one' }, 'human');
  assert.deepEqual(r.jobs, []);
  await sleep(90);
  assert.deepEqual(r.jobs, [b.task.id]); assert.match(tasks.get(b.task.id).owner, /^job:/);
  // not attached (never seen, or config says attached: false): a job at once, as before
  r.ctx.agentSeen.clear();
  const c = await tasks.create({ to: 'gemini', ask: 'Summarise it' }, 'human');
  assert.equal(c.routed, 'agent'); assert.equal(r.jobs.length, 2);
});

test('the live session takes its task back from the stand-in job, which is stopped', async () => {
  const r = room(); const tasks = await tasksFor(r);
  const a = await tasks.create({ to: 'fable', ask: 'Status please' }, 'human'); // not attached yet: a job has it
  assert.match(tasks.get(a.task.id).owner, /^job:j1$/);
  await tasks.accept(a.task.id, 'fable');
  const t = tasks.get(a.task.id);
  assert.equal(t.owner, 'fable'); assert.equal(t.status, 'accepted'); assert.deepEqual(r.cancelled, ['j1']);
  // another agent still may not take it
  const b = await tasks.create({ to: 'gemini', ask: 'x y z' }, 'human');
  await assert.rejects(tasks.accept(b.task.id, 'fable'), (e) => e.status === 409);
});

test('one sentence, one task: the host handing off what the human just asked that agent merges into it', async () => {
  const r = room(); const tasks = await tasksFor(r);
  const a = await tasks.create({ to: 'gemini', ask: 'could you please remove the artifact you created?' }, 'human');
  const b = await tasks.create({ to: 'gemini', ask: 'Nic asked: Neon, could you please remove the artifact you created.' }, 'voice');
  assert.equal(b.routed, 'merged'); assert.equal(b.task.id, a.task.id);
  assert.equal(tasks.list().length, 1);
  assert.ok(r.events.some((e) => e.tag === 'TASK' && e.data?.merged));
  // the other way round (the host first, then the human's addressed line) merges too
  const c = await tasks.create({ to: 'director', ask: 'a list of what to test' }, 'voice');
  const d = await tasks.create({ to: 'director', ask: 'give me a list of things to test' }, 'human');
  assert.equal(d.task.id, c.task.id);
  // two asks from the human are two tasks; so is the same ask to another agent; and an old one is not merged
  const e = await tasks.create({ to: 'director', ask: 'and a second thing' }, 'human');
  assert.notEqual(e.task.id, c.task.id);
  const f = await tasks.create({ to: 'fable', ask: 'could you please remove the artifact you created?' }, 'voice');
  assert.notEqual(f.task.id, a.task.id);
  const later = room({ now: () => Date.now() + MERGE_MS + 1 }); const t2 = await tasksFor(later);
  const g = await t2.create({ to: 'gemini', ask: 'one' }, 'human');
  later.ctx.now = () => Date.now() + 2 * MERGE_MS + 10;
  assert.notEqual((await t2.create({ to: 'gemini', ask: 'one' }, 'voice')).task.id, g.task.id);
});

test('every agent has its own status: Alpha\'s never lands on the director\'s orb', () => {
  const r = room(); const m = createMemory(r.ctx);
  m.setDirector({ state: 'writing', note: 'test-list.md' }, 'director');
  m.setDirector({ state: 'delivered', note: 'three boards' }, 'fable');
  const info = m.info();
  assert.equal(info.director.state, 'writing'); assert.equal(info.director.note, 'test-list.md');
  assert.equal(info.statuses.fable.state, 'delivered'); assert.equal(info.statuses.fable.by, 'fable');
  assert.ok(r.events.some((e) => e.push === 'agent-status' && e.id === 'fable'));
  assert.ok(!r.events.some((e) => e.push === 'director' && e.status?.by === 'fable'));
  m.stop();
});

test('the floor waits for the holder\'s line: a release while its clip plays lands when the clip is done', () => {
  const r = room({ rtState: {} }); const ctx = r.ctx;
  giveFloor(ctx, 'fable', { by: 'fable' });
  onClipIssued(ctx, 'fable', '/audio/say-1.mp3');
  assert.equal(finishFloor(ctx, 'done'), 'after_line');
  assert.equal(ctx.floor?.to, 'fable', 'still held while the line plays');
  onClipFate(ctx, '/audio/say-1.mp3');
  assert.equal(ctx.floor, null);
  assert.ok(r.events.some((e) => e.tag === 'FLOOR' && /gave the floor back \(done, its line is done\)/.test(e.text)));
  // nothing playing: it goes back at once
  giveFloor(ctx, 'fable', { by: 'fable' });
  assert.equal(finishFloor(ctx, 'done'), true); assert.equal(ctx.floor, null);
  clearTimeout(ctx.floorTimer);
});

test('a job\'s answer: refusals and short answers stay in the chat; a doc is named from its content; a follow-up versions its own doc', async () => {
  const written = [];
  const arts = [{ id: 'four-parts-worth-reviewing.md', writer: 'gemini', version: 1, kind: 'markdown' }, { id: 'alpha-context.md', writer: 'fable', version: 2, kind: 'markdown' }];
  const ctx = { ...room().ctx, store: { stat: async () => null },
    artifacts: { list: () => arts, find: (n) => arts.find((a) => a.id === n) || null,
      write: async (name, content, by, o) => { written.push({ name, content, by, o }); return { id: name, version: (arts.find((a) => a.id === name)?.version || 0) + 1 }; } },
    view: { change: async () => {} } };
  const neon = PEOPLE.find((p) => p.id === 'gemini');
  assert.ok(isRefusal('I cannot remove artifacts because I am strictly read-only in this room.'));
  assert.ok(isRefusal('Nothing was removed - I am strictly read-only in this room and cannot delete files.'));
  assert.ok(!isRefusal('Four parts of the doc are most worth reviewing first.'));
  // a refusal to an "edit" handoff: a chat line, no file (9 Dec: it became gemini-nic-asked-neon-could-you-please-remove-t.md)
  const no = await landResult(ctx, neon, { ask: 'remove the artifact you created', expects: { kind: 'edit' } }, 'I cannot remove artifacts because I am strictly read-only in this room.');
  assert.equal(no.artifact, undefined); assert.equal(written.length, 0);
  // a short spoken status, even as a draft: chat only
  assert.equal((await landResult(ctx, neon, { ask: 'take the mic: status', expects: { kind: 'draft' } }, 'Status: v2 is on the stage.')).artifact, undefined);
  // a long new answer: named from its first heading, not from the ask
  const long = `# What Acme Academy is\n\n${'Acme Academy is a private school network. '.repeat(40)}`;
  const doc = await landResult(ctx, neon, { ask: 'Nic asked Neon to look over the shared picture', expects: { kind: 'research' } }, long);
  assert.equal(doc.artifact, 'what-acme-academy-is.md');
  // "the artifact you created": a new version of Neon's own latest doc, not another file
  const again = await landResult(ctx, neon, { ask: 'make the artifact you created into a summary of what Alpha is', expects: { kind: 'edit' } }, long);
  assert.equal(again.artifact, 'four-parts-worth-reviewing.md');
  assert.equal(written.at(-1).o.base, 1);
  // a doc another agent wrote is never Neon's to version
  assert.equal(ownArtifact(ctx, neon, { ask: 'edit it', context: { artifact: 'alpha-context.md' } }), null);
  assert.equal(ownArtifact(ctx, neon, { ask: 'edit it', context: { artifact: 'four-parts-worth-reviewing.md' } })?.id, 'four-parts-worth-reviewing.md');
});

// Private threads (the chat To: picker, design conn-calm-states/08): a message to one agent or a few is the human's
// and theirs alone. It never reaches the voice host, the feed text, the event log or chat.md; answers land in its thread.
test('a private chat message to one agent and to two: off the host, redacted in the log, answers in the right thread', async () => {
  const { doAction, threadKey } = await import('../server/actions.mjs');
  const os = await import('node:os'); const fs = await import('node:fs'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-threads-'));
  const chat = []; const specs = []; const injects = []; const appended = [];
  const r = room({
    dir, names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    inject: (item, respond) => injects.push({ item, respond }), userItem: (x) => x,
    store: { readText: async () => '', append: async (f, t) => appended.push(t) },
    chatPost: (m) => { const x = { time: new Date().toISOString(), id: m.id || `c${chat.length + 1}`, ...m }; const i = chat.findIndex((c) => c.id === x.id); if (i >= 0) chat[i] = x; else chat.push(x); return x; },
    chatList: () => chat.slice(), agenda: { list: () => [] }, view: { get: () => ({}) },
    jobs: { start: (spec) => { specs.push(spec); return `j${specs.length}`; }, cancel() {}, get: () => null },
  });
  Object.assign(r.ctx.config, { title: 'T', search_roots: [], memory_roots: [], outputs: { notes: 'notes.md' }, brain: { runtime: 'claude-code' } });
  r.ctx.bus.turn = { id: 't0', t0: Date.now() }; r.ctx.bus.newTurn = () => {};
  const human = { channel: 'app', by: 'human' };
  const leaked = (word) => r.events.some((e) => !e.push && (String(e.text).includes(word) || JSON.stringify(e.data || {}).includes(word)));

  // to one agent
  const one = await doAction(r.ctx, 'room.chat', { text: 'Is ZANZIBAR solid?', to: ['fable'] }, human);
  assert.equal(one.thread, 'fable'); assert.equal(one.private, true); assert.equal(specs.length, 1);
  const sent = chat.find((m) => m.id === one.id);
  assert.deepEqual([sent.private, sent.to, sent.thread, sent.who], [true, ['fable'], 'fable', 'human']);
  assert.equal(specs[0].private, true); assert.equal(specs[0].thread, 'fable'); assert.equal(specs[0].agent, 'fable');
  assert.match(specs[0].task, /PRIVATE/); assert.match(specs[0].task, /ZANZIBAR/);
  assert.deepEqual(injects, [], 'the host is never told');
  assert.ok(!leaked('ZANZIBAR'), 'redacted in the event log and the feed');
  assert.ok(r.events.some((e) => e.data?.action === 'room.chat' && e.data.args.text === '(private)'), 'the action line says (private)');
  specs[0].onDone({ result: 'A bet, honestly.' }, true);
  const ans = chat.find((m) => m.who === 'fable');
  assert.deepEqual([ans.private, ans.thread, ans.to], [true, 'fable', ['fable']]); assert.equal(ans.text, 'A bet, honestly.');

  // to two agents: a group thread, one secret ask each, with the thread so far; each answer in the same thread
  const two = await doAction(r.ctx, 'room.chat', { text: 'PAMPLEMOUSSE: restart or evolve?', to: ['gemini', 'fable'] }, human);
  assert.equal(two.thread, threadKey(['fable', 'gemini'])); assert.equal(two.thread, 'fable,gemini');
  assert.equal(specs.length, 3); assert.deepEqual(specs.slice(1).map((s) => s.agent).sort(), ['fable', 'gemini']);
  assert.ok(specs.slice(1).every((s) => s.private && s.thread === 'fable,gemini' && /PAMPLEMOUSSE/.test(s.task) && /Neon|Alpha/.test(s.task)));
  specs[1].onDone({ result: 'Evolve.' }, true); specs[2].onDone({ result: 'Restart onboarding only.' }, true);
  const group = chat.filter((m) => m.thread === 'fable,gemini');
  assert.equal(group.length, 3); assert.ok(group.every((m) => m.private));
  assert.deepEqual(group.filter((m) => m.who !== 'human').map((m) => m.who).sort(), ['fable', 'gemini']);
  // a follow-up carries the group's history to each recipient
  await doAction(r.ctx, 'room.chat', { text: 'Why?', to: ['fable', 'gemini'] }, human);
  assert.ok(specs.slice(3).every((s) => /thread so far/.test(s.task) && /Evolve\./.test(s.task) && /Restart onboarding only\./.test(s.task)));
  assert.equal(chat.filter((m) => m.thread === 'fable').length, 2, 'the one-agent thread is untouched');

  assert.deepEqual(injects, []); assert.ok(!leaked('PAMPLEMOUSSE')); assert.ok(!leaked('Evolve.'));
  assert.ok(!appended.some((t) => /ZANZIBAR|PAMPLEMOUSSE/.test(t)), 'nothing reaches chat.md');
  // a room message still reaches the host; to: is the human's only, and only to agents
  await doAction(r.ctx, 'room.chat', { text: 'hello room' }, human);
  assert.equal(injects.length, 1);
  await assert.rejects(doAction(r.ctx, 'room.chat', { text: 'x', to: ['voice'] }, human), /agents only/);
  fs.rmSync(dir, { recursive: true, force: true });
});

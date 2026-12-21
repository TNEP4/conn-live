// Host voice behaviour (9 Dec live test): silent hand-offs, room casting, faster turn-taking, proactive bench.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaults } from '../server/config.mjs';
import { instructions, patienceOf, PATIENCE_MS } from '../server/realtime.mjs';
import { voiceTools, doAction } from '../server/actions.mjs';
import { createMemory, parseCast, upsertCast } from '../server/memory.mjs';
import { createFileStore } from '../server/store.mjs';
import { createTasks } from '../server/tasks.mjs';
import { createWalkthrough } from '../server/walkthrough.mjs';
import { createBench, idleAgents } from '../server/bench.mjs';
import { agentPrompt } from '../server/named-agents.mjs';
import { addressedRecently, giveFloor } from '../server/floor.mjs';
import { fillerOpener, fillerGuard, heardVoice, heardLevel, mutedReplyOver, thinkingAfter, FILLER_AUDIO_MS, PREEMPT_MS, ResponseTrack, turnTakingOf, turnTakingDue, DEFAULT_EAGERNESS as APP_DEFAULT_EAGERNESS, PATIENCE_BY_EAGERNESS } from '../app/src/lib/voice/logic.ts';
import { createRealtimeLogger } from '../server/realtime.mjs';
import { tabStateOf } from '../app/src/lib/conn-mark.ts';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 2000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await sleep(5); } };

function makeRoom(extraParticipants = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-host-'));
  const store = createFileStore(dir);
  const cfg = defaults(dir);
  cfg.title = 'Design review';
  cfg.participants[0].name = 'Nic';
  cfg.participants.push(...extraParticipants);
  const events = []; const chat = []; const injects = [];
  const ctx = {
    dir, store, config: cfg, playbook: { body: '' },
    humanId: 'human', directorId: 'director',
    names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {}, status: 'active', started: new Date().toISOString() },
    saveState() {}, saveStateNow: async () => {},
    now: () => Date.now(), live: () => true, requireLive() {},
    nameOf: (id) => cfg.participants.find((p) => p.id === id)?.name || id,
    bus: {
      turn: { id: 't0', t0: Date.now() },
      emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }),
      push: (type, payload) => events.push({ push: type, ...payload }),
      clients: new Set(),
    },
    agenda: { text: () => '(none)', list: () => [] },
    artifacts: { list: () => [] },
    view: { get: () => ({ stage: {} }) },
    inject: (item, respond, opts) => { injects.push({ item, respond, opts }); return `inj-${injects.length}`; },
    sysItem: (text) => ({ type: 'message', role: 'system', content: [{ type: 'input_text', text }] }),
    chatPost: (m) => {
      const msg = { time: new Date().toISOString(), id: m.id || `c${chat.length + 1}`, ...m };
      const i = chat.findIndex((x) => x.id === msg.id);
      if (i >= 0) chat[i] = msg; else chat.push(msg);
      return msg;
    },
    chatList: () => chat.slice(),
    jobs: { list: () => [], cancel() {}, get: () => null },
  };
  ctx.memory = createMemory(ctx);
  const cleanup = () => { ctx.memory.stop(); clearTimeout(ctx.floorTimer); fs.rmSync(dir, { recursive: true, force: true }); };
  return { ctx, events, chat, injects, cleanup };
}

// ---------- 1. Silent hand-offs ----------
test('silent hand-offs: host instructions, tool descriptions and task notes forbid narration', async () => {
  const r = makeRoom([
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' },
  ]);
  try {
    const host = r.ctx.config.participants.find((p) => p.id === 'voice');
    const text = await instructions(r.ctx, host);
    assert.match(text, /Hand-offs are silent/i);
    assert.match(text, /at most two words/i);
    assert.match(text, /never announce the hand-off/i);
    assert.match(text, /holds the floor or presents a walkthrough, stay silent unless Nic calls you by name/i);

    const tools = new Map(voiceTools(r.ctx, 'voice').map((t) => [t.name, t.description]));
    for (const name of ['handoff', 'ask_director', 'ask_agent', 'hand_floor']) {
      assert.match(tools.get(name), /silent|say nothing/i, `${name} must instruct silent call`);
      assert.doesNotMatch(tools.get(name), /keep talking/i, `${name} must not invite chatter`);
    }
    assert.match(tools.get('hand_floor'), /walkthrough.*stay silent|stay silent until/i);

    // while a walkthrough or floor holder is active, # Right now reinforces staying silent
    r.ctx.walk = { state: () => ({ id: 'w1', by: 'fable', at: 1, n: 4, status: 'playing' }) };
    const duringWalk = await instructions(r.ctx, host);
    assert.match(duringWalk, /Alpha is presenting a walkthrough right now \(step 2 of 4\): stay silent unless Nic calls you by name/);

    r.ctx.walk = { state: () => null };
    r.ctx.floor = { to: 'director', since: Date.now() };
    const duringFloor = await instructions(r.ctx, host);
    assert.match(duringFloor, /Claude holds the floor right now: stay silent unless Nic calls you by name/);

    // task return notes never tell the voice to "Say one short line"
    const tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
    r.ctx.agentSeen = new Map([['fable', Date.now()]]);
    const live = await tasks.create({ to: 'fable', ask: 'Give the status' }, 'human');
    assert.doesNotMatch(live.note, /Say one short line/i);
    assert.match(live.note, /Say nothing/i);
    const merged = await tasks.create({ to: 'fable', ask: 'Give the status' }, 'voice');
    assert.equal(merged.routed, 'merged');
    assert.doesNotMatch(merged.note, /Say one short line/i);
    assert.match(merged.note, /Say nothing/i);
  } finally { r.cleanup(); }
});

// ---------- 2. Cast the room ----------
test('cast the room: parseCast/upsertCast preserve room.md, host asks when uncast, parts reach every agent', async () => {
  const r = makeRoom([
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code' },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' },
  ]);
  try {
    const host = r.ctx.config.participants.find((p) => p.id === 'voice');
    // seed other room memory sections first
    await r.ctx.memory.set('## Facts\n\n- Launch date is May 1.\n\n## Do not say\n\n- Never mention v0 pricing.\n', 'director');

    // before casting: host instructions ask to cast in one short line
    const before = await instructions(r.ctx, host);
    assert.match(before, /# Cast the room/);
    assert.match(before, /one short line who plays what/i);
    assert.match(before, /presenter, critic, researcher, builder/);
    assert.match(before, /set_cast/);
    assert.match(before, /One question, never a speech/i);

    // voice records the cast via memory.cast (set_cast)
    const saved = await doAction(r.ctx, 'memory.cast', {
      parts: [
        { who: 'Nic', part: 'decider' },
        { who: 'Claude', part: 'researcher' },
        { who: 'Alpha', part: 'presenter' },
        { who: 'Neon', part: 'critic' },
      ],
    }, { channel: 'voice', by: 'voice', tool: 'set_cast' });
    assert.equal(saved.cast.length, 4);

    // existing sections in room.md stay intact
    const mem = await r.ctx.memory.read();
    assert.match(mem, /Launch date is May 1/);
    assert.match(mem, /Never mention v0 pricing/);
    assert.match(mem, /## Cast/);
    assert.match(mem, /- Neon: critic/);

    // host instructions drop the ask cue and show recorded parts
    const after = await instructions(r.ctx, host);
    assert.doesNotMatch(after, /# Cast the room/);
    assert.match(after, /Nic \(id human\): the human in the room, part: decider/);
    assert.match(after, /Alpha \(id fable\):.*part: presenter/);
    assert.match(after, /Neon \(id gemini\):.*part: critic/);

    // named agent prompt carries its own part and others' parts
    const neon = r.ctx.config.participants.find((p) => p.id === 'gemini');
    const prompt = agentPrompt(r.ctx, neon, 'Review the deck', 'human');
    assert.match(prompt, /Your part in this room: critic\./);
    assert.match(prompt, /Alpha \(another agent, part: presenter\)/);

    // re-casting replaces ## Cast cleanly without duplicating it
    await doAction(r.ctx, 'memory.cast', {
      parts: [
        { who: 'Neon', part: 'builder' },
        { who: 'Alpha', part: 'critic' },
      ],
    }, { channel: 'voice', by: 'voice', tool: 'set_cast' });
    const mem2 = await r.ctx.memory.read();
    assert.equal((mem2.match(/^## Cast$/gm) || []).length, 1);
    const parsed = parseCast(mem2, r.ctx.config.participants);
    assert.equal(parsed.byId.get('gemini'), 'builder');
    assert.equal(parsed.byId.get('fable'), 'critic');
    assert.match(agentPrompt(r.ctx, neon, 'Build it', 'human'), /Your part in this room: builder\./);

    // direct upsertCast unit check
    const raw = upsertCast('## Notes\n\nKeep me.\n', [{ who: 'gemini', part: 'researcher' }], r.ctx.config.participants);
    assert.match(raw, /Keep me\./);
    assert.match(raw, /- Neon: researcher/);
  } finally { r.cleanup(); }
});

// B12 (10 Dec 06:50:22): Conn sent two parts each for Alpha and Neon; only the last survived
test('cast keeps several parts per agent: set_cast and room.md read back merge them', async () => {
  const r = makeRoom([
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code' },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' },
  ]);
  try {
    const saved = await doAction(r.ctx, 'memory.cast', {
      parts: [
        { who: 'Alpha', part: 'presenter' }, { who: 'Alpha', part: 'builder' },
        { who: 'Neon', part: 'critic' }, { who: 'Neon', part: 'researcher' },
        { who: 'Claude', part: 'live room assistant' }, { who: 'Nic', part: 'decider' },
        { who: 'Alpha', part: 'Builder' },
      ],
    }, { channel: 'voice', by: 'voice', tool: 'set_cast' });
    assert.equal(saved.cast.length, 4);
    const mem = await r.ctx.memory.read();
    assert.match(mem, /^- Alpha: presenter, builder$/m);
    assert.match(mem, /^- Neon: critic, researcher$/m);
    assert.equal((mem.match(/builder/gi) || []).length, 1, 'a duplicate part appears once');
    const parsed = parseCast(mem, r.ctx.config.participants);
    assert.equal(parsed.byId.get('fable'), 'presenter, builder');
    assert.equal(parsed.byId.get('gemini'), 'critic, researcher');
    const alpha = r.ctx.config.participants.find((p) => p.id === 'fable');
    assert.match(agentPrompt(r.ctx, alpha, 'Build it', 'human'), /Your part in this room: presenter, builder\./);
    // two lines for one agent in a hand-edited room.md merge on read
    const hand = parseCast('## Cast\n\n- Alpha: builder\n- Alpha: presenter\n- Neon: critic\n', r.ctx.config.participants);
    assert.equal(hand.entries.length, 2);
    assert.equal(hand.byId.get('fable'), 'builder, presenter');
    // a re-cast still replaces the whole block
    await doAction(r.ctx, 'memory.cast', { parts: [{ who: 'Neon', part: 'builder' }] }, { channel: 'voice', by: 'voice', tool: 'set_cast' });
    assert.equal(parseCast(await r.ctx.memory.read(), r.ctx.config.participants).byId.get('fable'), undefined);
  } finally { r.cleanup(); }
});

// ---------- 3. Faster turns ----------
test('turn taking: low semantic_vad default with 800 ms patience (B46), live settings update', async () => {
  const cfg = defaults('/tmp/room');
  const host = cfg.participants.find((p) => p.kind === 'voice');
  assert.equal(host.eagerness, 'low', 'B46: medium cut a think-aloud turn into fragments');
  assert.equal(patienceOf(host), 800);
  assert.equal(patienceOf({ eagerness: 'medium' }), 0, 'medium stays available, with no client wait');
  assert.equal(PATIENCE_MS.low, 800);
  assert.equal(PATIENCE_MS.medium, 0);

  // the waits by what was said (an ask at once, a thought its room) are the app's: handover.ts, test/handover.test.mjs
  // changing eagerness applies immediately (no reconnect required)
  const r = makeRoom();
  try {
    r.ctx.reload = async () => {};
    const out = await doAction(r.ctx, 'settings.set', { patch: { participants: [{ id: 'voice', eagerness: 'low', mic_filter: 'far_field' }] } }, { channel: 'app', by: 'human' });
    assert.equal(out.applies, 'now');
    assert.ok(out.applied.includes('participants.voice.eagerness') && out.applied.includes('participants.voice.mic_filter'));
    await assert.rejects(doAction(r.ctx, 'settings.set', { patch: { participants: [{ id: 'voice', mic_filter: 'loud' }] } }, { channel: 'app', by: 'human' }), /mic_filter must be/);
  } finally { r.cleanup(); }
});

// ---------- 4. Proactive bench ----------
test('proactive bench (opt-in, bench.auto_accept false): walkthrough invites idle named agents once silently, folds into one card, accept starts quiet work', async () => {
  const r = makeRoom([
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash', attached: true },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity', attached: true },
    { id: 'hermes', kind: 'agent', mode: 'job', name: 'Hermes', runtime: 'hermes', attached: true },
    { id: 'busy', kind: 'agent', mode: 'job', name: 'Busy', runtime: 'codex', attached: true },
  ]);
  r.ctx.config.runtimes_allowed = ['claude-code', 'codex', 'antigravity', 'hermes'];
  r.ctx.config.bench = { enabled: true, auto_accept: false }; // B132: off unless the room turns it on
  try {
    await r.ctx.memory.setCast([{ who: 'Neon', part: 'builder' }, { who: 'Hermes', part: 'researcher' }], 'human');
    const jobs = [];
    r.ctx.tasks = await createTasks(r.ctx, { startJob: (t) => { jobs.push(t); return `j${jobs.length}`; } });
    r.ctx.bench = createBench(r.ctx);
    r.ctx.paintMs = 0; r.ctx.clipWaitMs = 2000; r.ctx.floorWaitMs = 200;

    // B8: an attached agent whose live session is offline is never invited (its proposal would only queue)
    assert.deepEqual(idleAgents(r.ctx, 'fable').map((p) => p.id), []);
    r.ctx.agentSeen = new Map(['gemini', 'hermes', 'busy'].map((id) => [id, Date.now()]));
    // mark Busy with an open task so it is excluded from idle bench
    await r.ctx.tasks.create({ to: 'busy', ask: 'Already working on pricing' }, 'human');
    assert.deepEqual(idleAgents(r.ctx, 'fable').map((p) => p.id), ['gemini', 'hermes']);

    const issued = [];
    r.ctx.walk = createWalkthrough(r.ctx, {
      render: async () => `/audio/say-${issued.length + 1}.mp3`,
      clone: async (u) => `${u}-c`,
      issue: (by, text, url) => { issued.push({ by, text, url }); },
      show: async () => ({ ok: true }),
    });

    // B132: only a long walkthrough (six steps or more, or about four minutes of speech) gets a bench
    const w = r.ctx.walk.start('fable', ['Welcome to the deck.', 'Two.', 'Three.', 'Four.', 'Five.', 'Six.'].map((say) => ({ say })), { title: 'Q4 deck' });
    await until(() => r.ctx.tasks.list({ open: true }).filter((t) => t.bench).length === 2);

    const benchTasks = r.ctx.tasks.list({ open: true }).filter((t) => t.bench);
    assert.deepEqual(benchTasks.map((t) => t.to).sort(), ['gemini', 'hermes']);
    const neonTask = benchTasks.find((t) => t.to === 'gemini');
    assert.match(neonTask.ask, /Alpha just started presenting \("Q4 deck"\)/);
    assert.match(neonTask.ask, /your part is: builder/);
    assert.match(neonTask.ask, /ONE short plain-text line/i);
    assert.equal(addressedRecently(r.ctx, 'gemini'), false, 'bench invite never authorizes speaking aloud');

    // delivering both proposals folds them into ONE shared chat card with Accept buttons, no when_idle voice nudge
    const injectsBefore = r.injects.length;
    await r.ctx.tasks.deliver(neonTask.id, { summary: 'Sketch a cleaner mobile header while you review.' }, 'gemini');
    const hermesTask = benchTasks.find((t) => t.to === 'hermes');
    await r.ctx.tasks.deliver(hermesTask.id, { summary: 'Pull competitor pricing benchmarks for the next decision.' }, 'hermes');

    const benchCards = r.chat.filter((m) => m.id === `bench-${w.id}`);
    assert.equal(benchCards.length, 1, 'one shared chat card');
    const card = benchCards[0];
    assert.match(card.text, /\*\*Neon\*\*: Sketch a cleaner mobile header/);
    assert.match(card.text, /\*\*Hermes\*\*: Pull competitor pricing benchmarks/);
    assert.deepEqual(card.actions.map((a) => a.label), ['Accept Neon', 'Accept Hermes', 'Accept all 2']);
    assert.ok(r.injects.slice(injectsBefore).every((x) => x.respond === 'no'), 'proposals never wake the host aloud');

    // accepting Neon starts one quiet work task and marks only Neon's button done
    const acc1 = await doAction(r.ctx, 'bench.accept', { bench: w.id, agent: 'gemini', message: card.id, action: 'accept-gemini' }, { channel: 'app', by: 'human' });
    assert.equal(acc1.started.length, 1);
    assert.equal(acc1.started[0].agent, 'gemini');
    assert.equal(addressedRecently(r.ctx, 'gemini'), false, 'accepted bench work still stays quiet over presenter');
    const cardAfter1 = r.chat.find((m) => m.id === `bench-${w.id}`);
    // B41: an accepted proposal trades its Accept for a small Stop; Hermes still waits for its Accept
    assert.deepEqual(cardAfter1.actions.map((a) => a.id), ['stop-gemini', 'accept-hermes']);
    assert.equal(cardAfter1.actions[0].quiet, true);
    const neonWork = r.ctx.tasks.get(acc1.started[0].task);
    assert.equal(neonWork.title, 'Sketch a cleaner mobile header while you review.', 'the work task is titled by the proposal');
    assert.match(neonWork.ask, /Nic accepted your bench proposal/);

    // accepting all starts only Hermes (does not duplicate Neon) and marks every button done
    const acc2 = await doAction(r.ctx, 'bench.accept', { bench: w.id, message: card.id, action: 'accept-all' }, { channel: 'app', by: 'human' });
    assert.equal(acc2.started.length, 1);
    assert.equal(acc2.started[0].agent, 'hermes');
    const cardAfter2 = r.chat.find((m) => m.id === `bench-${w.id}`);
    assert.deepEqual(cardAfter2.actions.map((a) => a.label), ['Stop Neon', 'Stop Hermes']);
    assert.ok(!/Accept/.test(JSON.stringify(cardAfter2.actions)));

    // a presentation floor grant for the same presenter right after is deduped (no second invite)
    giveFloor(r.ctx, 'fable', { by: 'voice', why: 'presenting the Q4 deck' });
    await sleep(20);
    assert.equal(r.ctx.bench.list().length, 1);

    r.ctx.walk.stop('done');
    await w.done;
  } finally { r.cleanup(); }
});

// ---------- B41: bench work starts on its own; its cards show the proposal, never the prompt ----------
test('B41: a bench proposal starts on arrival, the card is one line per agent with a Stop, and no card shows the prompt', async () => {
  const r = makeRoom([
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash', attached: true },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity', attached: true, role: 'designer' },
    { id: 'hermes', kind: 'agent', mode: 'job', name: 'Hermes', runtime: 'hermes', attached: true },
  ]);
  r.ctx.config.runtimes_allowed = ['claude-code', 'antigravity', 'hermes'];
  r.ctx.config.bench = { enabled: true, offer_s: 0, auto_accept: true }; // B278: opt in; B132: on, and no offer wait (the offer is tested below)
  try {
    const cancelled = [];
    r.ctx.jobs.cancel = (id) => { cancelled.push(id); return true; };
    r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
    r.ctx.bench = createBench(r.ctx);
    r.ctx.agentSeen = new Map(['gemini', 'hermes'].map((id) => [id, Date.now()]));
    r.ctx.paintMs = 0; r.ctx.clipWaitMs = 2000; r.ctx.floorWaitMs = 200;

    const b = await r.ctx.bench.invite('fable', { key: 'w1', title: 'V1 deck', steps: 6 });
    assert.deepEqual(b.invited.sort(), ['gemini', 'hermes']);
    const invites = r.ctx.tasks.list({ open: true }).filter((t) => t.bench);
    const neonInvite = invites.find((t) => t.to === 'gemini');
    assert.match(neonInvite.ask, /verb ending in -ing/);
    assert.match(neonInvite.ask, /starts the work on its own/);
    assert.match(neonInvite.ask, /Be proactive within your role \(designer\)/, 'role-appropriate, its own call (Nic, 10:19)');
    assert.match(neonInvite.ask, /Nobody approves it/);
    assert.doesNotMatch(neonInvite.ask, /wait for Nic to accept/);

    // Neon proposes: the work starts with no click, titled by the proposal
    const injectsBefore = r.injects.length;
    await r.ctx.tasks.deliver(neonInvite.id, { summary: 'Reviewing the three V1 frames for item 2.' }, 'gemini');
    await until(() => r.ctx.tasks.list({ open: true }).some((t) => t.to === 'gemini' && t.context?.bench === 'w1'));
    const work = r.ctx.tasks.list({ open: true }).find((t) => t.to === 'gemini' && t.context?.bench === 'w1');
    assert.equal(work.title, 'Reviewing the three V1 frames for item 2.');
    assert.match(work.ask, /You proposed this bench work and the room started it/);
    assert.equal(addressedRecently(r.ctx, 'gemini'), false, 'bench work stays quiet over the presenter');

    // the card: informational, one line per agent, a small Stop, no Accept
    await until(() => r.chat.some((m) => m.id === 'bench-w1'));
    let card = r.chat.find((m) => m.id === 'bench-w1');
    assert.match(card.text, /\*\*Neon\*\* is reviewing the three V1 frames for item 2/);
    assert.doesNotMatch(card.text, /can work in the background|Accept/);
    assert.deepEqual(card.actions.map((a) => [a.label, a.action, a.quiet]), [['Stop Neon', 'bench.stop', true]]);

    // the host is told it started, never asked to wait for an acceptance; nothing wakes it aloud
    const told = r.injects.slice(injectsBefore);
    assert.ok(told.length && told.every((x) => x.respond === 'no'));
    const benchLine = told.map((x) => x.item.content[0].text).find((t) => t.startsWith('[BENCH]'));
    assert.match(benchLine, /Neon is reviewing the three V1 frames for item 2 in the background while Alpha presents/);
    assert.doesNotMatch(benchLine, /to accept;/);

    // Hermes proposes something that does not read as "-ing": its line still names it, its work starts too
    const hermesInvite = invites.find((t) => t.to === 'hermes');
    await r.ctx.tasks.deliver(hermesInvite.id, { summary: 'Competitor pricing pull for the next decision' }, 'hermes');
    await until(() => r.chat.find((m) => m.id === 'bench-w1').actions.length === 2);
    card = r.chat.find((m) => m.id === 'bench-w1');
    assert.match(card.text, /\*\*Hermes\*\*: Competitor pricing pull/);
    assert.equal(card.text.split('\n').filter((l) => l.startsWith('- ')).length, 2, 'one line per agent');

    // Stop cancels Neon's task and kills its job; the button reads done, Hermes keeps working
    const neonWork = r.ctx.tasks.get(work.id);
    neonWork.owner = 'job:j7'; neonWork.status = 'working';
    const st = await doAction(r.ctx, 'bench.stop', { bench: 'w1', agent: 'gemini', message: 'bench-w1', action: 'stop-gemini' }, { channel: 'app', by: 'human' });
    assert.deepEqual(st.stopped.map((x) => x.agent), ['gemini']);
    assert.equal(r.ctx.tasks.get(work.id).status, 'cancelled');
    assert.deepEqual(cancelled, ['j7']);
    await assert.rejects(r.ctx.tasks.deliver(work.id, { summary: 'late' }, 'gemini'), /already cancelled/);
    card = r.chat.find((m) => m.id === 'bench-w1');
    assert.match(card.text, /\*\*Neon\*\* stopped reviewing the three V1 frames for item 2/);
    assert.equal(card.actions.find((a) => a.id === 'stop-gemini').done, true);
    assert.equal(card.actions.find((a) => a.id === 'stop-hermes').done, undefined);

    // Hermes delivers: its line says done and its Stop goes; the answer card is the answer alone (B59: no heading, no prompt)
    const hermesWork = r.ctx.tasks.list({ open: true }).find((t) => t.to === 'hermes' && t.context?.bench === 'w1');
    await r.ctx.tasks.deliver(hermesWork.id, { summary: 'Three tiers, median $29.' }, 'hermes');
    card = r.chat.find((m) => m.id === 'bench-w1');
    assert.match(card.text, /\*\*Hermes\*\*: Competitor pricing pull for the next decision \(finished\)/);
    assert.deepEqual(card.actions.map((a) => a.id), ['stop-gemini']);
    const answer = r.chat.find((m) => m.task === hermesWork.id);
    assert.equal(answer.text, 'Three tiers, median $29.');
    for (const m of r.chat) assert.doesNotMatch(m.text || '', /Work on this in the background|Do not speak aloud|bench proposal/, `no card shows the prompt: ${m.id}`);
  } finally { r.cleanup(); }
});

// B132 (15 Dec, the wedding room): bench work started unasked during the director's 2-minute recap, one of it a build
// ("type-checking and building Lodge 7"); Nic never asked for the bench in two calls. Made-up agents and asks.
test('B132/B141: the bench is on by default; off when a room says so, a minimum when it asks, never the director\'s recap, never a build, and an offer he can decline', async () => {
  const { benchSkip, BENCH_MIN_STEPS, BENCH_MIN_WORDS } = await import('../server/bench.mjs');
  const r = makeRoom([
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash', attached: true },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity', attached: true },
    { id: 'hermes', kind: 'agent', mode: 'job', name: 'Hermes', runtime: 'hermes', attached: true },
  ]);
  r.ctx.config.runtimes_allowed = ['claude-code', 'antigravity', 'hermes'];
  try {
    r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
    r.ctx.bench = createBench(r.ctx);
    r.ctx.agentSeen = new Map(['gemini', 'hermes'].map((id) => [id, Date.now()]));
    const invites = () => r.ctx.tasks.list({ open: true }).filter((t) => t.bench);
    // B141 reversed by B283 (Test 8: t2 "Ideas for while Alpha presents", nobody asked): off by default, opt-in; a room
    // that turns it on gets one for any presentation, a short tour too
    assert.match(benchSkip(r.ctx, 'fable', { steps: 2, words: 40 }), /opt-in/, 'off by default');
    r.ctx.config.bench = { enabled: true };
    assert.equal(benchSkip(r.ctx, 'fable', { steps: 2, words: 40 }), null, 'opted in: a short tour too');
    r.ctx.config.bench = { enabled: false };
    assert.match(benchSkip(r.ctx, 'fable', { steps: 9 }), /off/);
    assert.equal(await r.ctx.bench.invite('fable', { key: 'w0', title: 'Garden tour', steps: 9 }), null);
    assert.equal(invites().length, 0);
    // a room may still ask for a minimum (bench.min_steps); the director's recap never gets one
    r.ctx.config.bench = { enabled: true, min_steps: 6, offer_s: 0.2, auto_accept: true };
    assert.equal(BENCH_MIN_STEPS, 6); assert.ok(BENCH_MIN_WORDS >= 500 && BENCH_MIN_WORDS <= 600, 'about four minutes of speech');
    assert.match(benchSkip(r.ctx, 'fable', { steps: 5, words: 120 }), /short/);
    assert.equal(benchSkip(r.ctx, 'fable', { steps: 3, words: 600 }), null, 'four minutes of speech is long');
    assert.match(benchSkip(r.ctx, 'director', { steps: 7, title: 'Where we are' }), /recap/);
    assert.equal(await r.ctx.bench.invite('fable', { key: 'w1', title: 'Garden tour', steps: 5 }), null);
    // a long one: the invite says never a build; a build proposal is dropped, never shown or started
    const b = await r.ctx.bench.invite('fable', { key: 'w2', title: 'Garden tour', steps: 7 });
    assert.deepEqual(b.invited.sort(), ['gemini', 'hermes']);
    const neon = invites().find((t) => t.to === 'gemini'); const hermes = invites().find((t) => t.to === 'hermes');
    assert.match(neon.ask, /never a build, a deploy, a publish/);
    assert.match(neon.ask, /as an offer he can decline/);
    await r.ctx.tasks.deliver(hermes.id, { summary: 'Type-checking and building the trellis page.' }, 'hermes');
    assert.ok(!r.chat.some((m) => m.id === 'bench-w2'), 'a build is never offered');
    assert.ok(!r.ctx.tasks.list({ open: true }).some((t) => t.to === 'hermes' && t.context?.bench));
    // a real proposal: a one-line offer with "Not now" first; nothing starts yet
    await r.ctx.tasks.deliver(neon.id, { summary: 'Reviewing the quince copy for typos.' }, 'gemini');
    let card = r.chat.find((m) => m.id === 'bench-w2');
    assert.match(card.text, /\*\*Neon\*\* could be reviewing the quince copy for typos; it starts in 0 s unless you say not now|\*\*Neon\*\* could be reviewing the quince copy for typos; it starts in \d+ s unless you say not now/);
    assert.deepEqual(card.actions.map((a) => [a.label, a.action]), [['Not now Neon', 'bench.stop']]);
    assert.ok(!r.ctx.tasks.list({ open: true }).some((t) => t.to === 'gemini' && t.context?.bench), 'not started before he could decline');
    // declined: it never starts, the card says so
    const st = await doAction(r.ctx, 'bench.stop', { bench: 'w2', agent: 'gemini', message: 'bench-w2', action: 'stop-gemini' }, { channel: 'app', by: 'human' });
    assert.equal(st.stopped[0].declined, true);
    await sleep(400);
    assert.ok(!r.ctx.tasks.list().some((t) => t.to === 'gemini' && t.context?.bench), 'declined: never started');
    card = r.chat.find((m) => m.id === 'bench-w2');
    assert.match(card.text, /\*\*Neon\*\*: Reviewing the quince copy for typos\. \(not now\)/);
    assert.deepEqual(card.actions, undefined);
    // not declined: it starts on its own once the offer has shown
    const b3 = await r.ctx.bench.invite('hermes', { key: 'w3', title: 'Orchard deck', words: 700 }); // (another presenter: the same one is deduped for a minute)
    const neon3 = invites().find((t) => t.to === 'gemini' && t.bench.id === 'w3');
    assert.ok(b3 && neon3, 'invited again: the declined offer waits for nothing');
    await r.ctx.tasks.deliver(neon3.id, { summary: 'Sketching a calmer orchard header.' }, 'gemini');
    assert.ok(!r.ctx.tasks.list({ open: true }).some((t) => t.to === 'gemini' && t.context?.bench === 'w3'));
    await until(() => r.ctx.tasks.list({ open: true }).some((t) => t.to === 'gemini' && t.context?.bench === 'w3'), 2000);
    // (the card says it once the start has landed: waited for, not raced; flaky on main before, B131 branch)
    await until(() => /is sketching/.test(r.chat.find((m) => m.id === 'bench-w3')?.text || ''), 2000).catch(() => {});
    card = r.chat.find((m) => m.id === 'bench-w3');
    assert.match(card.text, /\*\*Neon\*\* is sketching a calmer orchard header/);
  } finally { r.cleanup(); }
});

// The review of B132 (Codex, 15 Dec): a delayed bench start checks again that its own walkthrough runs and the agent is
// still free, a "Not now" while the task is being made stops it, and a failure in the timer never escapes it.
test('B132 review: a bench offer starts only during its own walkthrough, for a free agent; Not now holds during creation; failures settle it', async () => {
  const r = makeRoom([
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash', attached: true },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity', attached: true },
  ]);
  r.ctx.config.runtimes_allowed = ['claude-code', 'antigravity'];
  r.ctx.config.bench = { enabled: true, offer_s: 0.15, auto_accept: true };
  try {
    r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
    r.ctx.bench = createBench(r.ctx);
    r.ctx.agentSeen = new Map([['gemini', Date.now()]]);
    let tour = { id: 'w1', by: 'fable' }; let running = true;
    r.ctx.walk = { running: () => running, state: () => tour };
    const work = (key) => r.ctx.tasks.list().filter((t) => t.to === 'gemini' && t.context?.bench === key);
    const offer = async (key, text) => {
      await r.ctx.bench.invite('fable', { key, title: 'Garden tour', steps: 8 });
      const inv = r.ctx.tasks.list({ open: true }).find((t) => t.to === 'gemini' && t.bench?.id === key);
      await r.ctx.tasks.deliver(inv.id, { summary: text }, 'gemini');
    };
    const line = (key) => r.chat.find((m) => m.id === `bench-${key}`).text;
    // the long tour w1 ends and a short recap w2 begins before the offer is due: w1's work never starts
    await offer('w1', 'Reviewing the hedge copy.');
    tour = { id: 'w2', by: 'fable' };
    await sleep(300);
    assert.equal(work('w1').length, 0, 'not during another walkthrough');
    assert.match(line('w1'), /not started: the presentation ended/);
    // a proposal that lands after its tour ended is not even offered
    r.ctx.bench = createBench(r.ctx); tour = { id: 'w3', by: 'fable' };
    await r.ctx.bench.invite('fable', { key: 'w3', title: 'Pond tour', steps: 8 });
    const inv3 = r.ctx.tasks.list({ open: true }).find((t) => t.to === 'gemini' && t.bench?.id === 'w3');
    tour = { id: 'w9', by: 'fable' };
    await r.ctx.tasks.deliver(inv3.id, { summary: 'Reviewing the pond copy.' }, 'gemini');
    await sleep(300);
    assert.equal(work('w3').length, 0);
    assert.match(line('w3'), /not started: the presentation ended/);
    // the agent is asked for something by Nic during the offer: the offer is withdrawn, never started
    r.ctx.bench = createBench(r.ctx); tour = { id: 'w4', by: 'fable' };
    await offer('w4', 'Sketching a calmer pond header.');
    r.ctx.bench.yieldTo('gemini');
    await sleep(300);
    assert.equal(work('w4').length, 0, 'his ask comes first');
    assert.match(line('w4'), /not started: Nic needed Neon/);
    // busy by the time it is due (an open task of its own): withdrawn too
    r.ctx.bench = createBench(r.ctx); tour = { id: 'w5', by: 'fable' };
    await offer('w5', 'Checking the pond copy for typos.');
    const own = (await r.ctx.tasks.create({ to: 'gemini', ask: 'What is the pond depth?' }, 'human')).task;
    await sleep(300);
    assert.equal(work('w5').length, 0);
    assert.match(line('w5'), /not started/);
    await r.ctx.tasks.stop(own.id, {}, 'human');
    // Not now pressed while its task is being made: the task is stopped as soon as it exists
    r.ctx.bench = createBench(r.ctx); tour = { id: 'w6', by: 'fable' };
    const create = r.ctx.tasks.create; let release;
    r.ctx.tasks.create = (...a) => (a[0]?.context?.bench ? new Promise((res) => { release = () => res(create(...a)); }) : create(...a));
    await offer('w6', 'Reviewing the gate copy.');
    await until(() => release, 2000);
    await doAction(r.ctx, 'bench.stop', { bench: 'w6', agent: 'gemini' }, { channel: 'app', by: 'human' });
    release(); await sleep(100);
    r.ctx.tasks.create = create;
    assert.deepEqual(work('w6').map((t) => t.status), ['cancelled'], 'made, then stopped at once');
    // a failure inside the timer (a full inject queue throws at once) settles the offer and escapes nothing
    r.ctx.bench = createBench(r.ctx); tour = { id: 'w7', by: 'fable' };
    await offer('w7', 'Reviewing the path copy.');
    const inject = r.ctx.inject; const accepted = r.ctx.tasks.create;
    r.ctx.inject = () => { throw new Error('20 messages are waiting'); };
    r.ctx.tasks.create = () => { throw new Error('the queue is full'); };
    await sleep(300);
    r.ctx.inject = inject; r.ctx.tasks.create = accepted;
    assert.equal(work('w7').length, 0);
    assert.match(line('w7'), /could not start/);
    assert.ok(r.events.some((e) => e.tag === 'ERROR' && /bench work for Neon/.test(e.text)));
    running = false;
  } finally { r.cleanup(); }
});

test('B41: task and job cards show a headline, never the prompt (titled or not)', async () => {
  const { headline } = await import('../server/bus.mjs');
  const { headline: appHeadline, taskHeadline } = await import('../app/src/lib/crew.ts');
  const prompt = 'Nic accepted your bench proposal while Alpha presents (V1): "reviewing the frames"\nWork on this in the background now. Do not speak aloud or interrupt Alpha while they hold the floor; land your result as a concise card.';
  const long = `${'Look at the pricing page and compare it with the three competitors we listed earlier this morning, '.repeat(2)}then write it up.`;
  for (const f of [headline, appHeadline]) {
    assert.equal(f('Short ask'), 'Short ask');
    assert.doesNotMatch(f(prompt), /Work on this|Do not speak/, 'only the first line');
    assert.ok(f(long).length <= 100);
    assert.match(f(long), /\.\.\.$/);
    assert.equal(f('One full sentence that is long enough. And then a second sentence which pushes the whole first line past the cap easily.'), 'One full sentence that is long enough.');
  }
  assert.equal(headline(long), appHeadline(long), 'server and app agree');
  assert.equal(taskHeadline({ title: 'Reviewing the V1 frames', ask: prompt }), 'Reviewing the V1 frames');
  assert.equal(taskHeadline({ ask: prompt }), headline(prompt));

  // a remote agent's running card and a requeue: the title, else the headline, never the whole ask
  const r = makeRoom([{ id: 'rem', kind: 'agent', mode: 'job', name: 'Remote', runtime: 'claude-code', remote: { status: 'active' } }]);
  try {
    r.ctx.agents = { guard() {}, wake() {}, connected: () => true };
    r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
    const { task } = await r.ctx.tasks.create({ to: 'rem', ask: `${long}\n\nUse the room's notes. Do not speak aloud.` }, 'voice');
    const c = await r.ctx.tasks.remote.claim(task.id, 'rem');
    let card = r.chat.find((m) => m.id === `task-${task.id}`);
    assert.equal(card.text, `Working on: ${headline(long)}`);
    await r.ctx.tasks.remote.release(c.claim, 'rem');
    card = r.chat.find((m) => m.id === `task-${task.id}`);
    assert.equal(card.text, `Queued again: ${headline(long)}`);
    assert.doesNotMatch(JSON.stringify(r.chat), /Do not speak aloud/);
  } finally { r.cleanup(); }
});

// ---------- B14: the host's filler guard (10 Dec, Conn's spoken turns from 06:48Z, events.jsonl) ----------
const FILLER_TURNS = [
  'Got it, let me lock those roles in and make sure the lineup is complete.',
  'Okay, let me think through how to map those roles cleanly so we can keep moving.',
  'Okay, let me quickly lock that in so we can keep everything aligned.',
  "Okay, let me think about how to point you to the right artifact without stepping on other hands in the room.",
  "Let me think about how to connect that request to what\u2019s already in the room.",
  'Let me bring that into focus for you.',
  'Got it, let me route that to the right voices and keep things orderly while they present.',
  "Alright, let me think about how to help without stepping on anyone else's role.",
  "Sure, I\u2019ll route that to Neon and then we\u2019ll see what they can take on.",
  'Sure, I can unpack that a bit. Let me think it through and keep it simple.',
  'Let me think through how to explain that clearly without inventing details.',
  "Got it, I\u2019ll check with Claude about that and then we can go from there.",
  "Okay, I can look into that and see what\u2019s possible on your side.",
];
const REAL_TURNS = [
  'Who plays what: presenter, critic, researcher, builder, and your own part?',
  'I need you to assign roles in the room: who is the presenter, the critic, the researcher, the builder, and what is your own role?',
  "All set. You\u2019re the decider. Alpha is the presenter and builder.",
  'Mm-hm.',
  "It\u2019s in the chat as the existing artifact to use.",
  "It\u2019s now on stage as the focused artifact.",
  'Thin host is a streamlined hosting mode. It runs silently alongside the regular host at first.',
  'On it.',
  "I can\u2019t directly add or create a voice for Claude from here.",
  "Yes, it looks like a voice is configured, but that doesn\u2019t always mean it\u2019s active.",
  'If you want a reply now, you can ask Claude to switch Alpha to a background stand-in.',
  'Let me be clear about the deadline: it is May 1.',
];

test('filler guard: every recorded filler opener is caught on its first words; real answers never are', () => {
  for (const t of FILLER_TURNS) {
    assert.ok(fillerOpener(t), t);
    // streamed word by word, the opener is decided within its first eight words
    const words = t.split(' ');
    const at = words.findIndex((_, i) => fillerOpener(words.slice(0, i + 1).join(' ')));
    assert.ok(at >= 0 && at < 8, `${t}: decided at word ${at + 1}`);
  }
  for (const t of REAL_TURNS) {
    const words = t.split(' ');
    assert.ok(!words.some((_, i) => fillerOpener(words.slice(0, i + 1).join(' '))), t);
  }
});

test('filler guard: young replies only, before a tool call, at most one syllable heard, once per human turn', () => {
  const now = 10_000;
  const resp = (o = {}) => ({ id: 'r1', at: now - 400, audio: false, tool: false, cancelled: false, ...o });
  const base = { transcript: 'Okay, let me quickly lock', now, used: false, host: true, playing: false };
  assert.equal(fillerGuard({ ...base, resp: resp() }), true);
  assert.equal(fillerGuard({ ...base, resp: resp({ audio: true, audioAt: now - 100 }) }), true, 'its audio just started: muted at once');
  assert.equal(fillerGuard({ ...base, resp: resp({ audio: true, audioAt: now - FILLER_AUDIO_MS - 1 }) }), false, 'heard for longer: it plays');
  assert.equal(fillerGuard({ ...base, playing: true, resp: resp() }), false, 'an earlier reply still draining is never cut');
  assert.equal(fillerGuard({ ...base, resp: resp({ tool: true }) }), false, 'a tool call already made');
  assert.equal(fillerGuard({ ...base, resp: resp({ cancelled: true }) }), false);
  assert.equal(fillerGuard({ ...base, resp: resp({ at: now - PREEMPT_MS }) }), false, 'too old');
  assert.equal(fillerGuard({ ...base, used: true, resp: resp() }), false, 'once per human turn: the redo plays whatever it says');
  assert.equal(fillerGuard({ ...base, host: false, resp: resp() }), false, 'only the host');
  assert.equal(fillerGuard({ ...base, resp: null }), false);
  assert.equal(fillerGuard({ ...base, transcript: 'It is on stage now, and', resp: resp() }), false);
  assert.equal(fillerGuard({ ...base, transcript: `${'x '.repeat(50)}let me think`, resp: resp() }), false, 'the opener is settled after 90 characters');
  // the response track stamps when its audio started
  const tr = new ResponseTrack();
  tr.created('r9', 1); tr.output('audio', 500); tr.output('audio', 900);
  assert.equal(tr.active.audioAt, 500);
});

test('B118: a muted filler never shows the host speaking; the orb stays on thinking until audio is heard', () => {
  // 12 Dec 09:09:57.9: the reply opened with an announcement, was muted, and its audio buffer still started
  const host = { id: 'voice', playing: false }, alpha = { id: 'alpha', playing: false };
  let room = { conn: 'live', thinking: true, voice: null }; // the human's turn ended: Conn is thinking
  const step = (type, muted) => {
    const v = heardVoice([host, alpha], muted);
    const voiceTalking = !!v;
    const t = thinkingAfter(type, { heard: muted !== host.id, voiceTalking });
    room = { ...room, voice: v?.id ?? null, ...(t === false ? { thinking: false } : {}) };
    return tabStateOf(room).doing;
  };
  host.playing = true; // output_audio_buffer.started of the muted reply
  assert.equal(heardVoice([host, alpha], 'voice'), undefined, 'muted audio is nobody speaking');
  assert.equal(step('output_audio_buffer.started', 'voice'), 'thinking');
  assert.equal(step('response.done', 'voice'), 'thinking', 'its end (a tool call follows) keeps thinking');
  host.playing = false; // its buffer is cleared
  assert.equal(step('output_audio_buffer.cleared', 'voice'), 'thinking');
  // the tool's continuation: response.created lifts the mute, then its audio starts and is heard
  host.playing = true;
  assert.equal(step('output_audio_buffer.started', null), 'speaking');
  assert.equal(room.thinking, false);
  // an unmuted reply that ends with nothing playing ends thinking; one still playing leaves it to the audio
  assert.equal(thinkingAfter('response.done', { heard: true, voiceTalking: false }), false);
  assert.equal(thinkingAfter('response.done', { heard: true, voiceTalking: true }), undefined);
  // another voice playing while the host's filler is muted is heard as itself
  alpha.playing = true; host.playing = true;
  assert.equal(heardVoice([host, alpha], 'voice')?.id, 'alpha');
});

test('B118 review: a muted voice moves nothing on the orb, though its stream is analysed; a muted reply with nothing to follow ends thinking', () => {
  // the remote stream is analysed apart from its muted element: Conn's level is 0.42 while it is muted
  const levels = { mic: 0.01, director: 0, voice: 0.42, alpha: 0 };
  const muted = (id) => id === 'voice';
  assert.deepEqual(heardLevel(levels, ['voice', 'alpha'], null, muted), { level: 0, id: null }, 'no level, no tint from the muted voice');
  assert.deepEqual(heardLevel(levels, ['voice', 'alpha'], 'voice', muted), { level: 0, id: null }, 'even named as speaking');
  assert.deepEqual(heardLevel(levels, ['voice', 'alpha'], null, () => false), { level: 0.42, id: null }, 'unmuted, it is heard');
  assert.deepEqual(heardLevel({ ...levels, alpha: 0.3 }, ['voice', 'alpha'], 'alpha', muted), { level: 0.3, id: 'alpha' });
  // what follows a muted reply: its continuation or redo keeps thinking; nothing to follow ends it
  assert.equal(mutedReplyOver({ replying: true }), false, 'the redo is being made');
  assert.equal(mutedReplyOver({ tools: 1 }), false, 'its tool still runs: the continuation will come');
  assert.equal(mutedReplyOver({ responding: true }), false);
  assert.equal(mutedReplyOver({}), true, 'the 4 s cap with nothing running: never thinking forever');
  assert.equal(mutedReplyOver({ tools: 1, floorAway: true }), true, 'go_quiet: the floor left, its continuation is gated');
  assert.equal(mutedReplyOver({ ackFailed: true }), true, 'a tool result that never reached the voice: no continuation is asked');
});

test('filler guard telemetry: the server logs the muted reply as unheard filler, never as a barge-in', () => {
  const events = [];
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }] },
    humanId: 'human', names: { human: 'Nic' }, nameOf: (id) => (id === 'voice' ? 'Conn' : id), state: { counters: { cost_usd: 0 } }, saveState() {},
    bus: { emit: (src, tag, text, o) => { events.push({ src, tag, text, data: o?.data }); return { seq: events.length }; }, span: () => ({}), turn: { id: 't', t0: 0 }, newTurn() {} },
  };
  const { onEvent } = createRealtimeLogger(ctx);
  onEvent({ type: 'response.created', response: { id: 'resp_1' } }, 'voice');
  onEvent({ type: 'conn.preempt', response_id: 'resp_1', why: 'filler', said: 'Okay, let me quickly lock' }, 'voice');
  onEvent({ type: 'response.done', response: { id: 'resp_1', status: 'cancelled' } }, 'voice');
  const pre = events.find((e) => e.tag === 'PREEMPT');
  assert.match(pre.text, /opened with filler \("Okay, let me quickly lock"\): muted; a tool it calls still runs, words alone are asked again/);
  assert.equal(pre.data.why, 'filler');
  assert.ok(!events.some((e) => e.tag === 'BARGE'), 'not a barge-in');
});

test('B46: the host session\'s turn detection is on the record (created, then changes of type or eagerness)', () => {
  const events = [];
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }] },
    humanId: 'human', names: { human: 'Nic' }, nameOf: (id) => (id === 'voice' ? 'Conn' : id), state: { counters: { cost_usd: 0 } }, saveState() {},
    bus: { emit: (src, tag, text, o) => { events.push({ src, tag, text, data: o?.data }); return { seq: events.length }; }, span: () => ({}), turn: { id: 't', t0: 0 }, newTurn() {} },
  };
  const { onEvent } = createRealtimeLogger(ctx);
  const sess = (td) => ({ type: 'realtime', model: 'gpt-realtime-2.1', audio: { input: { turn_detection: td } } });
  const low = { type: 'semantic_vad', eagerness: 'low', create_response: false, interrupt_response: true };
  onEvent({ type: 'session.created', session: sess(low) }, 'voice');
  assert.deepEqual(events.find((e) => e.text.startsWith('session.created')).data.turn_detection, low);
  // the floor toggling create_response, or a vocabulary refresh echoing the same detection, logs nothing
  onEvent({ type: 'session.updated', session: sess({ ...low, create_response: true }) }, 'voice');
  onEvent({ type: 'session.updated', session: { type: 'realtime', audio: { input: { transcription: { model: 'gpt-transcribe' } } } } }, 'voice');
  assert.ok(!events.some((e) => e.text.startsWith('turn detection now')));
  // a change of eagerness (Settings) or of type (a reset to the server default) does
  onEvent({ type: 'session.updated', session: sess({ ...low, eagerness: 'medium' }) }, 'voice');
  onEvent({ type: 'session.updated', session: sess({ type: 'server_vad', silence_duration_ms: 200 }) }, 'voice');
  assert.deepEqual(events.filter((e) => e.text.startsWith('turn detection now')).map((e) => e.text), ['turn detection now semantic_vad (medium)', 'turn detection now server_vad']);
  // a turn the transcript lost is on the record, failed or empty (10 of 59 turns in the 10 Dec room left no trace)
  onEvent({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'item_1', error: { code: 'transcription_failed', message: 'audio unreadable' } }, 'voice');
  onEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item_2', transcript: '  ' }, 'voice');
  assert.match(events.find((e) => e.data?.transcription_failed).text, /transcription failed for a turn: audio unreadable/);
  assert.equal(events.find((e) => e.data?.empty_transcript).data.item_id, 'item_2');
  assert.ok(!events.some((e) => e.tag === 'STT'), 'no empty turn in the transcript');
});

test('B46: the host is minted at low eagerness with the app owning the reply start (source and defaults)', async () => {
  const { DEFAULT_EAGERNESS } = await import('../server/realtime.mjs');
  assert.equal(DEFAULT_EAGERNESS, 'low');
  const src = fs.readFileSync(new URL('../server/realtime.mjs', import.meta.url), 'utf8');
  assert.match(src, /eagerness: v\.eagerness \|\| DEFAULT_EAGERNESS, create_response: false/); // on every eagerness since B96
  // the vocabulary refresh (B11) sends only the transcription; probed 10 Dec, it leaves turn detection alone
  const logic = fs.readFileSync(new URL('../app/src/lib/voice/logic.ts', import.meta.url), 'utf8');
  const tu = logic.slice(logic.indexOf('export function transcriptionUpdate'), logic.indexOf('/** The session.update a refresh sends'));
  assert.ok(!/turn_detection/.test(tu));
  const settings = fs.readFileSync(new URL('../app/src/components/settings.tsx', import.meta.url), 'utf8');
  assert.match(settings, /voiceCfg\.eagerness \|\| "low"/, 'Settings shows the real default');
});

test('B46: a settings change to the host\'s turn taking reaches the live session, whoever made it', async () => {
  const { DEFAULT_EAGERNESS, PATIENCE_MS } = await import('../server/realtime.mjs');
  assert.equal(APP_DEFAULT_EAGERNESS, DEFAULT_EAGERNESS, 'app and server agree on the default');
  assert.deepEqual(PATIENCE_BY_EAGERNESS, PATIENCE_MS);
  assert.deepEqual(turnTakingOf({}), { eagerness: 'low', patienceMs: 800, key: 'low/800' });
  assert.deepEqual(turnTakingOf({ eagerness: 'medium' }), { eagerness: 'medium', patienceMs: 0, key: 'medium/0' });
  assert.equal(turnTakingOf({ eagerness: 'low', patience_ms: 99999 }).patienceMs, 3000);
  const medium = { turnDetection: { type: 'semantic_vad', eagerness: 'medium', create_response: true }, patienceMs: 0 };
  const low = turnTakingOf({ eagerness: 'low' });
  // 10 Dec, 10:16:57Z: the director set low; the session ran medium with no patience: due
  assert.equal(turnTakingDue(low, medium, undefined), true);
  assert.equal(turnTakingDue(low, medium, 'low/800'), false, 'once per value: an echo that differs cannot loop');
  assert.equal(turnTakingDue(low, { turnDetection: { type: 'semantic_vad', eagerness: 'low', create_response: false }, patienceMs: 800 }, undefined), false, 'already there');
  assert.equal(turnTakingDue(low, { turnDetection: { type: 'semantic_vad', eagerness: 'low' }, patienceMs: 0 }, undefined), true, 'the patience differs');
  assert.equal(turnTakingDue(low, { turnDetection: { type: 'server_vad' }, patienceMs: 800 }, undefined), true, 'a reset to server_vad is put back');
  assert.equal(turnTakingDue(low, { turnDetection: undefined, patienceMs: 0 }, undefined), false, 'not before session.created');
  assert.equal(turnTakingDue(low, { turnDetection: null, patienceMs: 0 }, undefined), false, 'push-to-talk never');
  // wiring (the app's voice module needs a browser): a store subscription applies it on the controlling tab's host
  const src = fs.readFileSync(new URL('../app/src/lib/voice/index.ts', import.meta.url), 'utf8');
  const sub = src.slice(src.indexOf('const turnTakingApplied'), src.indexOf('/* ------------------------------------------------------------------ from the server'));
  assert.match(sub, /subscribe\(\(\) => \{/);
  assert.match(sub, /s\.thin \|\| getState\(\)\.control !== "mine"/);
  assert.match(sub, /turnTakingDue\(want, s, turnTakingApplied\.get\(s\)\)/);
  assert.match(sub, /s\.setTurnDetection\(want\.eagerness, want\.patienceMs\)/);
});

// the guard's wiring (mute, never cancel a reply that may call a tool, ask again) runs for real in test/handover.test.mjs

test('B93: the noise filter follows the microphone the app opened, and the setting overrides it', async () => {
  const { noiseFilter, captionsSession, thinTurnSession } = await import('../server/realtime.mjs');
  assert.deepEqual(noiseFilter({}, 'far_field'), { type: 'far_field' });
  assert.deepEqual(noiseFilter({}, undefined), { type: 'near_field' }, 'an app that does not say keeps what it had');
  assert.deepEqual(noiseFilter({ mic_filter: 'near_field' }, 'far_field'), { type: 'near_field' });
  assert.equal(noiseFilter({ mic_filter: 'off' }, 'far_field'), null);
  assert.deepEqual(captionsSession({}, [], { type: 'far_field' }).session.audio.input.noise_reduction, { type: 'far_field' });
  assert.deepEqual(thinTurnSession({ host: {}, transcription: {} }, {}, [], 'far_field').audio.input.noise_reduction, { type: 'far_field' });
});

test('review 5: a transcript the app is unsure of is on the record, and nobody acts on it', async () => {
  const events = []; const acted = []; const said = [];
  const bus = { emit: (src, tag, text, o) => { events.push({ src, tag, text, data: o?.data }); return { seq: 1 }; }, recent: [], span: () => ({}), turn: { id: 't', t0: 0 }, newTurn() {} };
  const ctx = { config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }, { id: 'fable', kind: 'agent', name: 'Alpha' }], transcription: {} }, humanId: 'human', names: { human: 'Nic' }, nameOf: (id) => id,
    state: { counters: {} }, saveState() {}, bus, transcribe: (_n, t) => { said.push(t); return { time: '1', name: 'Nic' }; }, live: () => true, tasks: { create: async (t) => acted.push(t), goOn: async () => acted.push('on') } };
  createRealtimeLogger(ctx).onEvent({ type: 'conversation.item.input_audio_transcription.completed', event_id: 'u', item_id: 'i', transcript: 'Alpha, make four slides on how this works and present them to us.', unsure: true }, 'voice');
  const stt = events.find((e) => e.tag === 'STT');
  assert.deepEqual([said.length, acted.length, stt.data.unsure], [1, 0, true]);
  assert.match(stt.text, /^\(most likely an agent's own line heard back/, 'the director reads it in the feed for what it is');
  // a renewed host does not read it as the human's words, a real line beside it stays; the thin brain does not see it
  const { createRecord } = await import('../server/record.mjs'); const { resumeContext } = await import('../server/realtime.mjs'); const { roomTracker } = await import('../server/thin-host.mjs');
  const record = createRecord({ nameOf: (id) => id, kindOf: (id) => (id === 'human' ? 'human' : 'voice') }); const tracker = roomTracker(() => ctx.config);
  for (const [i, e] of [{ data: { item_id: 'r', text: 'Show me the price.' }, text: 'Show me the price.' }, stt].entries()) { const ev = { seq: i + 1, ts: new Date(1e12 + i * 1000).toISOString(), src: 'human', tag: 'STT', ...e }; record.add(ev); tracker.apply(ev); }
  assert.match(record.list().map(record.line).join('\n'), /Show me the price\.[\s\S]*make four slides/, 'both on the record');
  const resume = await resumeContext({ state: { started_at: 1 }, record });
  assert.match(resume, /Show me the price/); assert.doesNotMatch(resume, /make four slides/);
  assert.doesNotMatch(JSON.stringify(tracker.snapshot()), /make four slides/);
});

test('B86, B93, B96: how a turn ended, a line picked up again and a line overtaken are on the record', () => {
  const events = []; const chat = []; const injects = [];
  const bus = { emit: (src, tag, text, o) => { const e = { seq: events.length + 1, ts: new Date().toISOString(), src, tag, text, data: o?.data }; events.push(e); bus.recent.push(e); return e; }, recent: [], span: () => ({}), turn: { id: 't', t0: 0 }, newTurn() {} };
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }, { id: 'director', kind: 'agent', name: 'Claude' }] },
    humanId: 'human', names: { human: 'Nic' }, nameOf: (id) => ({ voice: 'Conn', director: 'Claude' }[id] || id), state: { counters: { cost_usd: 0 } }, saveState() {}, bus,
    chatPost: (m) => chat.push(m), inject: (item) => injects.push(item), sysItem: (t) => t,
  };
  const { onEvent } = createRealtimeLogger(ctx);
  onEvent({ type: 'conn.turn', event_id: 'a', item_id: 'i1', verdict: 'reply', why: 'a clear ask', words: 'ask', by: 'app', turn_ms: 2400, judged_ms: 0 }, 'voice');
  assert.equal(events.at(-1).text, 'turn taken: a clear ask, closed by the app after 2.4 s, judged in 0 s');
  assert.equal(events.at(-1).data.turn_end, true);
  onEvent({ type: 'conn.turn', event_id: 'b', item_id: 'i2', verdict: 'echo', said: 'I just called.' }, 'voice');
  assert.match(events.at(-1).text, /^not Nic: an agent's own line came back through the speakers \("I just called\."\)/);
  // one cut, one pick-up, one last fate
  const url = '/audio/say-1.mp3'; let n = 0;
  const clip = (status, o = {}) => onEvent({ type: 'conn.clip', event_id: `c${n += 1}`, url, status, ...o }, 'voice');
  bus.emit('director', 'VOICE', 'The deck is current.', { data: { url } });
  clip('started'); clip('cut', { heard_ms: 4000 }); clip('started', { resumed: true });
  assert.match(events.at(-1).text, /picked up again/);
  clip('played', { heard_ms: 9000 }); clip('started', { resumed: true }); clip('cut', { heard_ms: 1 });
  assert.deepEqual(events.filter((e) => e.tag === 'CLIP').map((e) => e.data.status), ['started', 'cut', 'started', 'played']);
  // overtaken: in the chat, marked; the voices know it was not said; the feed tells its author why
  const held = '/audio/say-2.mp3'; bus.emit('director', 'VOICE', 'Ask Alpha for a deck.', { data: { url: held } });
  onEvent({ type: 'conn.clip', event_id: 'o1', url: held, status: 'dropped', reason: 'overtaken' }, 'voice');
  assert.match(events.at(-1).text, /Nic has moved on since .*say it again if it still matters/);
  assert.match(chat[0].text, /Ask Alpha for a deck\.[\s\S]*the conversation moved on/);
  assert.match(String(injects[0]), /NOT SAID ALOUD.*moved on/);
});

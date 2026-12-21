// B62-B65 (10 Dec, Alpha V1 room round 4; contract "B62-B65 a walkthrough keeps the stage, silent unless named,
// outcomes from the chat, bench hygiene"): the real cases from that room, on stub rooms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFileStore } from '../server/store.mjs';
import { createView } from '../server/view.mjs';
import { docAsked, fileSlug, rootsMap, landResult } from '../server/named-agents.mjs';
import { setQuiet, onHumanTurn, onHumanSpeech, isQuiet, quietHeld, voiceGated, closeFloor } from '../server/floor.mjs';
import { createMeeting, harvestDecisions, itemQuestions, unansweredParts } from '../server/meeting.mjs';
import { createBench, sameProposal } from '../server/bench.mjs';
import { latestTurn, stallExcused } from '../app/src/lib/voice/logic.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-r4q-'));
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', voice: 'ash' },
  { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon' },
];
const nameOf = (id) => PEOPLE.find((p) => p.id === id)?.name || id;

// ---------- B62: a walkthrough keeps the stage ----------
async function viewRoom() {
  const dir = tmp();
  const arts = [{ id: 'walk.url', kind: 'url', url: 'http://localhost:4805/#/f/app-today/02-home' }, { id: 'v1-review.md' }, { id: 'pricing.md' }];
  const artifacts = { list: () => arts, find: (n) => arts.find((a) => a.id === n) || null };
  const events = []; const pushes = [];
  let walk = null;
  const ctx = {
    dir, store: createFileStore(dir), config: { layout: 'work', participants: PEOPLE, title: 'Alpha V1' }, now: () => Date.now() + 60_000, nameOf,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, p) => pushes.push({ type, ...p }) },
    walk: { running: () => !!walk && !['done', 'stopped'].includes(walk.status), state: () => walk },
  };
  ctx.view = await createView(ctx, { artifacts });
  await ctx.view.change({ focus: 'walk.url' }, 'human', { human: true });
  return { ctx, events, pushes, setWalk: (w) => { walk = w; }, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("B62: Neon's result during Alpha's walkthrough is a suggestion, the walkthrough stays on the stage; the presenter and the human still move it", async () => {
  const r = await viewRoom();
  try {
    // 10:08:41: Alpha on slide 6, Neon's bench review lands (asked: its ask said "or a doc if appropriate")
    r.setWalk({ id: 'w2', by: 'fable', status: 'playing' });
    const hijack = await r.ctx.view.change({ focus: 'v1-review.md' }, 'gemini', { human: false, asked: true, reason: 'Neon: review' });
    assert.equal(hijack.applied, false);
    assert.equal(r.ctx.view.get().stage.tab, 'walk.url', 'the walkthrough stays on the stage');
    assert.match(hijack.note, /Alpha's walkthrough holds the floor/);
    assert.ok(r.pushes.some((p) => p.type === 'view-proposal' && p.patch?.stage?.tab === 'v1-review.md'), 'a toast to open it');
    // a background deliverable (suggest, never asked) is a suggestion even while the tour is paused for a question
    r.setWalk({ id: 'w2', by: 'fable', status: 'paused' });
    assert.equal((await r.ctx.view.change({ focus: 'pricing.md' }, 'gemini', { human: false, suggest: true })).applied, false);
    // ... but a change the human asked for, during a paused tour, goes through
    assert.equal((await r.ctx.view.change({ focus: 'pricing.md' }, 'director', { human: false, asked: true })).applied, true);
    await r.ctx.view.change({ focus: 'walk.url' }, 'human', { human: true });
    r.setWalk({ id: 'w2', by: 'fable', status: 'playing' });
    // B57 gave Neon the floor mid-tour: what it shows to answer applies
    r.ctx.floor = { to: 'gemini' };
    assert.equal((await r.ctx.view.change({ focus: 'v1-review.md' }, 'gemini', { human: false, asked: true })).applied, true);
    r.ctx.floor = null;
    await r.ctx.view.change({ focus: 'walk.url' }, 'human', { human: true });
    // the human's own restage and the presenter's own steps always apply
    assert.equal((await r.ctx.view.change({ focus: 'v1-review.md' }, 'human', { human: true })).applied, true);
    r.ctx.now = () => Date.now() + 120_000; // past the 20 s human-wins window
    assert.equal((await r.ctx.view.change({ focus: 'walk.url' }, 'fable', { human: false, asked: true })).applied, true);
    // the tour over, an asked change applies again
    r.setWalk({ id: 'w2', by: 'fable', status: 'done' });
    assert.equal((await r.ctx.view.change({ focus: 'v1-review.md' }, 'gemini', { human: false, asked: true })).applied, true);
  } finally { r.cleanup(); }
});

test('B62: bench work never counts as a doc the human asked for; landResult during a walkthrough keeps the doc off the stage', async () => {
  const bench = { ask: 'Nic accepted your bench proposal ... land your result as a concise card in the chat (or a doc if appropriate) for the next seam.', context: { bench: 'w2' }, from: 'voice' };
  assert.equal(docAsked(bench), false);
  assert.equal(docAsked({ ask: 'Write a doc on pricing' }), true);
  const r = await viewRoom();
  try {
    r.setWalk({ id: 'w2', by: 'fable', status: 'playing' });
    const written = [];
    Object.assign(r.ctx, {
      store: Object.assign(r.ctx.store, { stat: async () => null }),
      artifacts: { list: () => [], find: () => null, write: async (name, content) => { written.push({ name, content }); return { id: name, version: 1 }; } },
      config: { ...r.ctx.config, participants: PEOPLE },
    });
    const body = `V1 review (ready for item 2): The 3 frames quietly pick a hybrid (new Home, Child, AskBar; keep today's Messages and Community) rather than a full restart.\n\n${'A finding about the frames and the parent-proof test. '.repeat(30)}`;
    const out = await landResult(r.ctx, PEOPLE[4], { id: 't4', ...bench }, body);
    assert.equal(written[0].name, 'v1-review.md', 'B65: a short title, not the first sentence');
    assert.equal(out.shown, false, 'not on the stage');
    assert.equal(r.ctx.view.get().stage.tab, 'walk.url');
  } finally { r.cleanup(); }
});

// ---------- B63: silent unless named ----------
function floorRoom() {
  const events = []; const injects = []; const pushes = [];
  const ctx = {
    config: { participants: PEOPLE }, humanId: 'human', directorId: 'director', names: { human: 'Nic', voice: 'Conn' }, state: {}, saveState() {}, nameOf,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, p) => pushes.push({ type, ...p }) },
    inject: (item) => injects.push(item.content[0].text), sysItem: (text) => ({ content: [{ text }] }),
  };
  return { ctx, events, injects, pushes };
}

test('B63: the director sets "silent unless named": it holds across turns, naming Conn lets it answer once, only "you can talk again" lifts it', () => {
  const r = floorRoom();
  setQuiet(r.ctx, true, 'director'); // conn-live quiet (10:17:19 was a whisper; Conn spoke 4 s later)
  assert.ok(isQuiet(r.ctx) && quietHeld(r.ctx));
  assert.match(r.injects.at(-1), /\[QUIET\] Silent unless named/);
  assert.equal(r.events.at(-1).data.held, true);
  onHumanTurn(r.ctx, 'So focus on mobile first, then the desktop features.');
  assert.ok(isQuiet(r.ctx) && voiceGated(r.ctx), 'an ordinary turn: still gated');
  onHumanTurn(r.ctx, 'Conn, how long do we have left?');
  assert.ok(isQuiet(r.ctx), 'named: the quiet holds');
  assert.ok(r.pushes.some((p) => p.kind === 'permit' && p.answer), 'and it may answer that turn');
  r.ctx.voicePermitUntil = 0; // the permit ran out
  assert.ok(voiceGated(r.ctx));
  onHumanTurn(r.ctx, 'Okay Conn, you can talk again.');
  assert.equal(isQuiet(r.ctx), false);
  assert.equal(r.ctx.state.quiet_held, false);
});

test('B63: naming Conn in held quiet gets one answer, not 30 s of them; a turn cut in two before it answered is still answered', () => {
  const r = floorRoom();
  try {
    setQuiet(r.ctx, true, 'director');
    onHumanTurn(r.ctx, 'Conn, how long do we have');
    onHumanSpeech(r.ctx, true); onHumanTurn(r.ctx, 'left on this item?');
    assert.equal(voiceGated(r.ctx), false, 'not answered yet: the same ask');
    r.ctx.lastSay = { text: 'Twelve minutes.', at: Date.now() };
    onHumanSpeech(r.ctx, true); // the next turn, 5 s later
    assert.ok(voiceGated(r.ctx)); assert.equal(r.pushes.at(-1).kind, 'permit_end');
    onHumanTurn(r.ctx, 'So focus on mobile first.');
    assert.ok(voiceGated(r.ctx));
    r.ctx.lastSay.at -= 1000;
    onHumanTurn(r.ctx, 'Conn, and the next item?');
    assert.equal(voiceGated(r.ctx), false, 'named again: one more');
  } finally { closeFloor(r.ctx); }
});

test("B63: the human's own shush still lifts on the host's name; the director can harden it", () => {
  const r = floorRoom();
  onHumanTurn(r.ctx, 'Shush.');
  assert.ok(isQuiet(r.ctx) && !quietHeld(r.ctx));
  onHumanTurn(r.ctx, 'Conn, what do you think?');
  assert.equal(isQuiet(r.ctx), false, 'v1.4: the name lifts a quiet the human set');
  onHumanTurn(r.ctx, 'Shush.');
  const lines = r.injects.length;
  setQuiet(r.ctx, true, 'director');
  assert.ok(quietHeld(r.ctx));
  assert.equal(r.injects.length, lines, 'no second [QUIET] line');
  onHumanTurn(r.ctx, 'Conn, quick one?');
  assert.ok(isQuiet(r.ctx));
});

test('B63: no stall reply while Alpha owns the ask (10:12:46 "Mm-hm."), in quiet or during a walkthrough; a real silence still gets one', () => {
  const now = Date.parse('2026-12-10T10:12:46.580Z');
  const t7 = { id: 't7', from: 'human', to: 'fable', status: 'accepted', created: '2026-12-10T10:11:56.430Z', updated: '2026-12-10T10:12:18.148Z' };
  // Alpha (10:12:20) asked "Is that the scope?"; Nic's answer ended at 10:12:40
  const turns = [{ who: 'human', text: 'Okay. Just to clarify, Alpha, I want you to create a net new slide deck.' }, { who: 'fable', text: 'Got it, a new deck. Is that the scope?' },
    { who: 'human', text: 'Absolutely.' }, { who: 'human', text: 'So we could have like a very good picture of everything, and you could narrate everything for me.' }];
  const turn = latestTurn(turns, 'human', now - 6000);
  const base = { quiet: false, walkthrough: null, tasks: [], host: 'voice', hostNames: ['Conn'], human: 'human', now, turn };
  assert.equal(stallExcused({ ...base, tasks: [t7] }), 'agent owns the ask');
  assert.equal(stallExcused({ ...base, quiet: true }), 'quiet');
  assert.equal(stallExcused({ ...base, walkthrough: { status: 'paused' } }), 'walkthrough');
  assert.equal(stallExcused(base), null, 'nobody owns it: the host answers');
  assert.equal(stallExcused({ ...base, walkthrough: { status: 'done' } }), null);
  assert.equal(stallExcused({ ...base, tasks: [{ ...t7, status: 'delivered' }] }), null);
  assert.equal(stallExcused({ ...base, tasks: [{ ...t7, to: 'voice' }] }), null, "the host's own task is its to answer");
  assert.equal(stallExcused({ ...base, tasks: [{ ...t7, created: '2026-12-10T09:50:00Z', updated: '2026-12-10T09:51:00Z' }] }), null, 'an old task does not mute the host');
  // Neon, round-4 review: t7 is open, and the latest turn is for Conn: dead air until the stall watch asks for the reply
  assert.equal(stallExcused({ ...base, tasks: [t7], turn: { ...turn, text: 'Conn, how long do we have?' } }), null, 'names the host');
  const ack = latestTurn([{ who: 'voice', text: 'Next is pricing.' }, { who: 'human', text: 'Alpha, review it.' }, { who: 'fable', text: 'On it.', ack: true }, { who: 'human', text: 'How long do we have?' }], 'human', now - 6000);
  assert.equal(stallExcused({ ...base, tasks: [t7], turn: ack }), null, 'he was talking with the host');
  assert.equal(stallExcused({ ...base, tasks: [{ ...t7, created: new Date(now - 5000).toISOString() }], turn: ack }), 'agent owns the ask', 'this turn made the task');
});

test('B63: the host persona bans verbatim restatement, bare backchannels and self-narration', () => {
  const persona = fs.readFileSync(new URL('../server/persona.md', import.meta.url), 'utf8');
  assert.match(persona, /Never repeat \{\{HUMAN\}\} back or open with "You said\.\.\."/);
  assert.match(persona, /No backchannels \("mm-hm" alone\)/);
  assert.match(persona, /"I'll pause here and stay quiet"/);
  assert.doesNotMatch(persona, /or say "mm-hm"/);
});

// ---------- B64: outcomes from the chat; an item with two questions ----------
function meetingRoom(chat) {
  let t = Date.parse('2026-12-10T10:45:00Z');
  let agenda = [
    { id: 1, text: 'Clarify the picture: what Acme Academy is and what the app looks like today, then evolve or restart (the answer for Ben)', status: 'now', outcome: '' },
    { id: 2, text: 'V1 shape: Home, navigation, agents', status: 'next', outcome: '' },
  ];
  const ctx = {
    config: { participants: PEOPLE, meeting: {}, title: 'Alpha V1' }, names: { human: 'Nic', voice: 'Conn', director: 'Claude' }, humanId: 'human', directorId: 'director',
    state: { started: '2026-12-10T09:55:00Z', status: 'active' }, saveState() {}, now: () => t, live: () => true, nameOf,
    bus: { emit() {}, push() {} }, inject() {}, sysItem: (x) => ({ content: [{ text: x }] }), memory: { refresh() {} },
    chatList: () => chat,
    artifacts: { list: () => [], write: async (name, md) => { ctx.written = md; return { name, version: 1 }; }, find: () => ({ version: 1 }) },
  };
  ctx.agenda = {
    list: () => agenda.map((x) => ({ ...x })),
    find: (ref) => agenda.find((x) => x.id === Number(ref)),
    setItem: async ({ item, status, outcome }) => { agenda = agenda.map((x) => (x.id === Number(item) ? { ...x, ...(status ? { status } : {}), ...(outcome !== undefined ? { outcome } : {}) } : x)); return { agenda: 'text', next: null }; },
  };
  ctx.meeting = createMeeting(ctx);
  return { ctx, tick: (ms) => { t += ms; } };
}

const CHAT = [
  { id: 'c1', who: 'director', time: '2026-12-10T10:17:53Z', text: 'Decision: mobile screens first for V1; desktop parked.' },
  { id: 'c2', who: 'director', time: '2026-12-10T10:18:36Z', text: "Correction: first today's product on real mobile screens (Alpha), then the desktop features." },
  { id: 'c3', who: 'fable', time: '2026-12-10T10:19:57Z', text: 'Correction from Alpha: earlier I said desktop web is where parents spend most of their time.' },
  { id: 'c4', who: 'gemini', time: '2026-12-10T10:40:42Z', text: 'Recommendation: a selective restart for Ben: keep Messages and posts, rebuild Home, Child progress and Alfie.' },
  { id: 'c5', who: 'gemini', time: '2026-12-10T10:41:22Z', text: 'Sorry Nic, here it is out loud. My take for Ben: a selective restart for Ben: keep Messages and posts, rebuild Home, Child progress and Alfie.' },
  { id: 'c6', who: 'human', time: '2026-12-10T10:42:00Z', text: 'Recommendation: we skip desktop.' },
  { id: 'c7', who: 'gemini', time: '2026-12-10T10:43:00Z', private: true, text: 'Decision: a private aside' },
  { id: 'c8', who: 'director', time: '2026-12-10T09:00:00Z', text: 'Decision: from an earlier call' },
];

test('B64: "Decision:" chat lines are decided (a correction replaces its author\'s), agent recommendations are proposed', () => {
  const got = harvestDecisions(CHAT, { isAgent: (id) => ['director', 'fable', 'gemini'].includes(id), since: Date.parse('2026-12-10T09:55:00Z') });
  assert.deepEqual(got.map((x) => [x.kind, x.who, x.text.slice(0, 30)]), [
    ['decided', 'director', "first today's product on real "],
    ['proposed', 'gemini', 'a selective restart for Ben: k'],
  ]);
  assert.equal(got[0].corrected, true);
});

test('B64: closing item 1 with only the picture keeps "evolve or restart" open; outcomes.md carries the chat decision and the proposal', async () => {
  assert.deepEqual(itemQuestions('Split the build: who, what, when'), ['Split the build: who, what, when']);
  assert.equal(itemQuestions('Clarify the picture: what the app looks like today, then evolve or restart').length, 2);
  const r = meetingRoom(CHAT);
  // 10:24:16: Conn closed item 1 with the picture only (the Ben answer came at 10:40 from Neon)
  const out = await r.ctx.meeting.close({ item: 1, decision: 'Alpha finalizes the real mobile screens, including the missing features, as the current product picture. Desktop review comes after.', next_steps: [{ step: 'Finalize the mobile screen set', owner: 'Alpha' }] }, 'voice', { kind: 'voice' });
  assert.deepEqual(out.unanswered, ['evolve or restart (the answer for Ben)']);
  assert.match(out.ask, /also asked "evolve or restart \(the answer for Ben\)"/);
  assert.match(out.outcome, /Open: evolve or restart \(the answer for Ben\)\?/, 'the read-back asks for it');
  // answered: nothing is left open
  const both = meetingRoom([]);
  const ok = await both.ctx.meeting.close({ item: 1, decision: 'The picture is the real mobile screens; for Ben, a selective restart.' }, 'voice', { kind: 'voice' });
  assert.equal(ok.unanswered, undefined);
  await r.ctx.meeting.deliverable({ reason: 'end' });
  const md = r.ctx.written;
  assert.match(md, /- ✅ Decided in the room \(Claude, \d\d:\d\d\): first today's product on real mobile screens \(Alpha\), then the desktop features\. _\(corrected\)_/);
  assert.match(md, /## Proposed, not yet decided\n\n- 💡 Neon, \d\d:\d\d: a selective restart for Ben/);
  assert.match(md, /## Open questions[\s\S]*evolve or restart \(the answer for Ben\)\? \(from 1\)/);
  assert.doesNotMatch(md, /private aside|earlier call|we skip desktop/);
  assert.deepEqual(unansweredParts('Pricing: what to charge', 'anything'), [], 'one question: nothing to check');
});

// ---------- B65: bench hygiene, short file names, the folder map ----------
test('B65: no new proposal while an earlier one waits; a repeated idea is dropped (j3 = j4, j8 = j9)', async () => {
  const chat = []; const events = []; const created = []; let t = Date.parse('2026-12-10T10:11:38Z');
  const ctx = {
    config: { participants: PEOPLE, bench: { enabled: true, auto_accept: false } }, names: { human: 'Nic' }, humanId: 'human', nameOf, live: () => true, now: () => t,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push() {} },
    inject() {}, sysItem: (x) => x, chatPost: (m) => { chat.push(m); return m; },
    tasks: { list: () => [], create: async (t) => { created.push(t); return { task: { id: `t${created.length}` } }; } },
    jobs: { list: () => [] },
  };
  const bench = createBench(ctx);
  await bench.invite('fable', { key: 'w3', title: 'The app today', steps: 8 });
  assert.deepEqual(created.map((t) => t.to), ['gemini']);
  bench.recordProposal('w3', 'gemini', "While Alpha walks through today's app, I can research 3 to 4 standout AI-native consumer apps (daily brief, calm navigation, and agent-prepared actions) to give you fresh blank-page references for the evolve-or-restart decision.", 't1');
  // w4 starts 2 min later: Neon's w3 proposal is still unanswered, so it is not asked again
  t += 140_000;
  assert.equal(await bench.invite('fable', { key: 'w4', title: 'Current screens', steps: 8 }), null);
  assert.equal(created.length, 1);
  // accepted, the next walkthrough may invite again; the same idea once more is dropped
  await bench.accept({ bench: 'w3', agent: 'gemini' }, 'human');
  t += 300_000;
  await bench.invite('fable', { key: 'w6', title: 'Rebuilt screens', steps: 8 });
  assert.equal(created.at(-1).bench.id, 'w6');
  const r = bench.recordProposal('w6', 'gemini', 'While Alpha walks through the current screens, I can research 3 to 4 standout AI-native consumer and family apps (daily brief, calm navigation, and agent-prepared actions) so you have concrete blank-page benchmarks ready for the evolve-or-restart decision.', 't3');
  assert.equal(r.repeat, 'w3');
  assert.ok(!chat.some((m) => m.id === 'bench-w6'), 'never shown');
  assert.ok(events.some((e) => /repeated an earlier proposal/.test(e.text)));
  // a new idea is shown
  bench.recordProposal('w6', 'gemini', 'While Alpha finishes, I can audit what parents actually use on desktop web today so a desktop breakdown is ready.', 't4');
  assert.ok(chat.some((m) => m.id === 'bench-w6'));
  assert.equal(sameProposal('Build a keep or replace scorecard across all 9 features', 'Map every data field needed for the V1 frames'), false);
});

test('B65: file names are short titles; a named job sees the real folders under its search roots', async () => {
  assert.equal(fileSlug('V1 review (ready for item 2): The 3 frames quietly pick a hybrid'), 'v1-review');
  assert.equal(fileSlug('Blank-page benchmarks (4 AI-native apps): None of the standouts win'), 'blank-page-benchmarks');
  assert.equal(fileSlug("Across Alpha's 9 features, V1 tomorrow should replace 3"), 'across-alphas-9-features-v1');
  const root = tmp();
  try {
    for (const d of ['design/scenes/v1', 'design/scenes/app-today', 'design/boards', 'context/plans', 'node_modules/x', '.git/objects']) fs.mkdirSync(path.join(root, d), { recursive: true });
    const map = rootsMap([root]);
    assert.match(map, new RegExp(`- ${root}/: context, design\\n`));
    assert.match(map, /\/design\/scenes\/: app-today, v1/);
    assert.doesNotMatch(map, /node_modules|\.git/);
    assert.ok(rootsMap([root], { budget: 60 }).length <= 60, 'within its budget');
    const { agentPrompt } = await import('../server/named-agents.mjs');
    const dir = tmp();
    const ctx = { dir, config: { participants: PEOPLE, search_roots: [root], memory_roots: [], outputs: { notes: 'notes.md' }, brain: {}, title: 'Alpha V1' }, names: { voice: 'Conn' }, nameOf, agenda: { text: () => '' }, artifacts: { list: () => [] } };
    const prompt = agentPrompt(ctx, { ...PEOPLE[4], runtime: 'antigravity' }, 'Review the V1 frames', 'human');
    assert.match(prompt, /never guess one/);
    assert.match(prompt, /design\/scenes\/: app-today, v1/);
    fs.rmSync(dir, { recursive: true, force: true });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

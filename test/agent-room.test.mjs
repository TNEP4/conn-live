// Smooth agents in a room (9 Dec): the agent guide, the room block (C), a floor hand-off to a named job agent (D),
// a code answer kept off the stage (E), the walkthrough the room plays itself, and the guide's install per engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDirectives, validateDirectives, answerPlan, agentGuide, speakable, playDirectives } from '../server/directives.mjs';
import { parseControl, isQuestion, createWalkthrough, frameOf, asksAutoPace } from '../server/walkthrough.mjs';
import { onClipIssued, onClipFate, onHumanTurn, giveFloor } from '../server/floor.mjs';
import { createTasks, RESTART_RECENT_MS } from '../server/tasks.mjs';
import { markAgentSeen, agentStreamOpened, agentSessions, SEEN_SAVE_MS } from '../server/presence.mjs';
import { landResult, agentPrompt } from '../server/named-agents.mjs';
import { createView } from '../server/view.mjs';
import { installSkill, bundle } from '../server/agent-skill.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 2000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timed out'); await sleep(5); } };
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
  { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
  { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' },
];
function room(extra = {}) {
  const events = []; const chat = []; const jobs = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })), tasks: { attach_ms: 60 }, brain: { runtime: 'claude-code' } },
    directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    store: { readText: async () => '', append: async () => {} },
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, payload) => events.push({ push: type, ...payload }), clients: new Set() },
    inject() {}, sysItem: (x) => x, chatPost: (m) => { chat.push(m); return m; }, artifacts: { list: () => [] },
    jobs: { cancel() {}, get: () => null },
    paintMs: 0, clipWaitMs: 3000, floorWaitMs: 300,
    ...extra,
  };
  return { ctx, events, chat, jobs };
}
const done = (ctx) => { clearTimeout(ctx.floorTimer); };

// ---------- C: the room block ----------
test('room block: parsed, validated strictly, stripped from what anyone sees', () => {
  const ok = parseDirectives('Two stops.\n\n```room\n{"steps": [{"show": "deck.url", "say": "This is the list."}, {"say": "And one canvas."}], "pace": "wait", "release": true}\n```\n');
  assert.equal(ok.text, 'Two stops.');
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.directives.plan.length, 2); assert.equal(ok.directives.release, true); assert.equal(ok.directives.pace, 'wait');
  // ~~~ fences and an unterminated block at the very end
  assert.equal(parseDirectives('Hi\n~~~room\n{"say": "Hello."}\n~~~').directives.plan[0].say, 'Hello.');
  assert.equal(parseDirectives('Hi\n```room\n{"say": "Hello."}').directives.plan[0].say, 'Hello.');
  // anything wrong drops the whole block, and the block never shows
  for (const bad of ['```room\n{"say": "x", "volume": 11}\n```', '```room\n{say: x}\n```', '```room\n{"say": "a"}\n```\n```room\n{"say": "b"}\n```',
    '```room\n{"steps": []}\n```', `\`\`\`room\n{"say": "${'x'.repeat(901)}"}\n\`\`\``, '```room\n{"pace": "fast", "say": "x"}\n```', '```room\n{"show": {"url": "javascript:alert(1)"}}\n```']) {
    const d = parseDirectives(`Answer.\n${bad}`);
    assert.equal(d.directives, null, bad); assert.ok(d.problems.length, bad); assert.equal(d.text, 'Answer.');
  }
  assert.equal(validateDirectives({ steps: Array.from({ length: 13 }, () => ({ say: 'x' })) }), null);
  assert.equal(parseDirectives('No block here.').directives, null);
});

test('the guide reaches every named agent\'s prompt; remote agents get it without the room block', () => {
  const full = agentGuide(); const remote = agentGuide({ block: false });
  assert.match(full, /room block/i); assert.doesNotMatch(remote, /The room block/);
  assert.match(remote, /Spoken-first/); assert.match(remote, /part \(presenter, critic, researcher, builder\)/);
  const r = room({ artifacts: { list: () => [{ id: 'alpha-canvas.url', kind: 'url', url: 'http://localhost:4805/' }] }, view: { get: () => ({ stage: { tab: 'alpha-canvas.url' } }) } });
  Object.assign(r.ctx.config, { title: 'T', search_roots: [], memory_roots: [], outputs: { notes: 'notes.md' } });
  for (const id of ['fable', 'gemini']) {
    const p = r.ctx.config.participants.find((x) => x.id === id);
    const prompt = agentPrompt(r.ctx, p, { id: 't1', ask: 'what do you think?', expects: { kind: 'other' } });
    assert.match(prompt, /```room/, id); assert.match(prompt, /alpha-canvas\.url/, id);
  }
  assert.ok(speakable('Yes, it went live in November. Here is a table:\n| a | b |').startsWith('Yes, it went live in November.'));
});

// ---------- the walkthrough: control parsing ----------
test('walkthrough controls: short spoken turns map to next, back, repeat, goto, pause, resume, stop', () => {
  const cases = {
    next: ['next', 'Next.', 'next slide', 'okay, next', 'next please', 'go on to the next slide', 'move on', 'Alpha, next', 'skip this one'],
    back: ['back', 'go back', 'previous slide', 'back one', 'go back a slide'],
    repeat: ['repeat that', 'say that again', 'again', 'sorry, I missed that', 'can you repeat it'],
    pause: ['pause', 'wait', 'hold on', 'hang on', 'one sec', 'stop', 'give me a minute'],
    resume: ['continue', 'yes, continue', 'go ahead', 'keep going', "okay, let's go", "I'm ready"],
    stop: ['stop the tour', 'end the presentation', "that's enough", "we're done"],
  };
  for (const [op, list] of Object.entries(cases)) for (const t of list) assert.equal(parseControl(t, { names: ['Alpha'] })?.op, op, t);
  for (const [t, n] of [['go back to slide five', 5], ['slide 3', 3], ['go to step 2', 2], ['jump to slide twelve', 12], ['the last slide', -1], ['take me to slide 4 please', 4], ['go to the third slide', 3]]) {
    assert.deepEqual(parseControl(t), { op: 'goto', n }, t);
  }
  // sentences that merely contain a control word are for the agent, not the player
  for (const t of ['What happens next with the pricing?', 'Can we go back to what you said about churn and compare it with last year?', 'slide', 'next week we launch', 'I like it', '']) {
    assert.equal(parseControl(t), null, t);
  }
  assert.ok(isQuestion('Why is the second screen where they stall?'));
  assert.ok(isQuestion('how does that work for new clients'));
  assert.ok(!isQuestion('okay'));
});

// ---------- the walkthrough: pacing ----------
function player(r) {
  const issued = []; const shown = []; let n = 0;
  const deps = {
    render: async (by, text) => { await sleep(5); return `/audio/say-${++n}.mp3`; },
    clone: async (url) => `${url.replace('.mp3', '')}-again-${++n}.mp3`,
    issue: (by, text, url) => { issued.push({ text, url }); onClipIssued(r.ctx, by, url); },
    show: async (by, s, o) => { shown.push({ s, asked: o.asked }); return { ok: true }; },
  };
  r.ctx.walk = createWalkthrough(r.ctx, deps);
  return { issued, shown, walk: r.ctx.walk };
}
const STEPS = [{ show: 'deck.url', say: 'One.' }, { show: 'deck.url', say: 'Two.' }, { say: 'Three.' }];

test('walkthrough pacing: lines rendered up front, each waits for the last clip, then the floor goes back', async () => {
  const r = room(); const { issued, shown, walk } = player(r);
  const w = walk.start('fable', STEPS, { pace: 'auto' });
  await until(() => issued.length === 1);
  assert.equal(r.ctx.floor?.to, 'fable', 'the walkthrough holds the floor');
  assert.deepEqual(shown.map((s) => s.s), ['deck.url']);
  await sleep(40); assert.equal(issued.length, 1, 'the next line waits for this clip');
  onClipFate(r.ctx, issued[0].url, 'played');
  await until(() => issued.length === 2); assert.equal(issued[1].text, 'Two.');
  onClipFate(r.ctx, issued[1].url, 'played');
  await until(() => issued.length === 3);
  onClipFate(r.ctx, issued[2].url, 'played');
  await w.done;
  assert.equal(walk.last().status, 'done'); assert.equal(walk.running(), false);
  assert.equal(r.ctx.floor, null, 'the floor goes back when it ends');
  assert.ok(r.events.some((e) => e.push === 'walkthrough' && e.walkthrough.status === 'done'));
  done(r.ctx);
});

test('walkthrough controls apply at once: back lands in silence (B156), "say that again" replays, goto jumps, the playing clip is cut, a cut pauses it', async () => {
  const r = room(); const { issued, walk } = player(r);
  const w = walk.start('fable', STEPS, { pace: 'auto' });
  await until(() => issued.length === 1);
  onClipFate(r.ctx, issued[0].url, 'played');
  await until(() => issued.length === 2);
  // "go back" while step 2 plays: its clip is cancelled on the app, step 1 is back on screen and waits, silent (B156:
  // "I just asked to go back. I didn't ask to present again"); "say that again" plays it again as a fresh clip
  assert.equal(onHumanTurn(r.ctx, 'go back').control, true, 'the turn is consumed: no task, no reply');
  assert.ok(r.events.some((e) => e.push === 'walkthrough' && e.cancel === issued[1].url));
  await until(() => walk.state()?.status === 'waiting' && walk.state().at === 0);
  await sleep(40); assert.equal(issued.length, 2, 'no line again');
  assert.equal(onHumanTurn(r.ctx, 'say that again').control, true);
  await until(() => issued.length === 3);
  assert.equal(issued[2].text, 'One.'); assert.notEqual(issued[2].url, issued[0].url, 'a replay is its own clip');
  // "go to slide three"
  walk.control('goto', { n: 3 });
  await until(() => issued.length === 4); assert.equal(issued[3].text, 'Three.');
  // the human talked over it for a second: the tour pauses on this step and listens
  onClipFate(r.ctx, issued[3].url, 'cut');
  await until(() => walk.state()?.status === 'paused');
  assert.equal(walk.state().at, 2);
  assert.throws(() => walk.control('goto', { n: 9 }), /there are 3 steps/);
  onHumanTurn(r.ctx, 'continue');
  await until(() => issued.length === 5); assert.equal(issued[4].text, 'Three.');
  onClipFate(r.ctx, issued[4].url, 'played');
  await w.done;
  assert.equal(walk.last().status, 'done');
  done(r.ctx);
});

test('walkthrough pace "wait": one step, then it waits for the human; a question pauses it and goes to the agent', async () => {
  const created = [];
  const r = room({ tasks: { create: async (spec, by) => { created.push({ spec, by }); return { task: { id: 't7' } }; } }, addressOf: () => null });
  const { issued, walk } = player(r);
  const w = walk.start('fable', STEPS, { pace: 'wait', title: 'The deck' });
  await until(() => issued.length === 1);
  onClipFate(r.ctx, issued[0].url, 'played');
  await until(() => walk.state()?.status === 'waiting');
  await sleep(40); assert.equal(issued.length, 1, 'waits for the human');
  assert.equal(walk.onHuman('next'), 'control');
  await until(() => issued.length === 2);
  onClipFate(r.ctx, issued[1].url, 'played');
  await until(() => walk.state()?.status === 'waiting');
  // a question: paused, and the agent gets it as a task with the step it was on
  assert.equal(walk.onHuman('Why is the second screen where they stall?'), 'task');
  await until(() => created.length === 1);
  assert.equal(created[0].spec.to, 'fable'); assert.match(created[0].spec.ask, /step 2 of 3/); assert.match(created[0].spec.ask, /second screen/);
  assert.ok(['paused', 'waiting'].includes(walk.state().status), 'it does not move on by itself');
  // "hmm" is for nobody; stop ends it and the floor goes back
  assert.equal(walk.onHuman('hmm'), null);
  walk.control('stop', { by: 'human' });
  await w.done;
  assert.equal(walk.last().status, 'stopped'); assert.equal(r.ctx.floor, null);
  assert.equal(walk.onHuman('next'), null, 'nothing running: not for the tour');
  done(r.ctx);
});

// B16 (10 Dec 06:57:22 to 06:57:32): Neon's step 1 was issued while Nic was mid-sentence, his question paused the tour,
// the clip was dropped unheard, and resume issued the same line a second time
test('walkthrough: a line waits for the human to finish; a resumed line nobody heard is not said twice', async () => {
  const created = [];
  const r = room({ tasks: { create: async (spec) => { created.push(spec); return { task: { id: 't23' } }; } }, addressOf: () => null });
  r.ctx.bus.recent = r.events;
  const issued = []; let n = 0;
  r.ctx.walk = createWalkthrough(r.ctx, {
    render: async () => `/audio/say-${++n}.mp3`, clone: async (url) => `${url.replace('.mp3', '')}-again-${++n}.mp3`,
    issue: (by, text, url, opts) => { issued.push({ text, url, again: !!opts?.again }); onClipIssued(r.ctx, by, url); },
    show: async () => ({ ok: true }),
  });
  const walk = r.ctx.walk;
  const LINE = 'Here is the round three test list from this morning, ten December.';
  giveFloor(r.ctx, 'gemini', { by: 'voice', why: 'Nic asked Neon to present' }); // hand_floor at 06:56:48
  r.ctx.humanTalkingAt = Date.now(); // Nic is mid-sentence (VAD 06:57:16.98 to 06:57:26.57)
  const w = walk.start('gemini', [{ show: 'test-list-round-3.md', say: LINE }, { say: 'Talking checks.' }], { pace: 'auto' });
  await sleep(250);
  assert.equal(issued.length, 0, 'no line starts into the human\'s sentence');
  r.ctx.humanTalkingAt = 0; r.ctx.turns = { speechStoppedAt: Date.now(), last: null }; // speech stopped, transcript on its way
  await sleep(150);
  assert.equal(issued.length, 0, 'nor before the turn\'s transcript is in');
  assert.equal(walk.onHuman('But the one I\'ve got is contest list run free 10 December morning. I think that\'s the one that Neon wants to view, right?'), 'task');
  r.ctx.turns.last = { text: 'x', at: Date.now() };
  await until(() => created.length === 1);
  await sleep(150);
  assert.equal(walk.state().status, 'paused'); assert.equal(issued.length, 0, 'the question paused it before its line went out');
  walk.control('resume', { by: 'human' });
  await until(() => issued.length === 1);
  assert.deepEqual([issued[0].text, issued[0].again], [LINE, false]);
  // paused before its audio started (the app drops the clip unheard): resume re-issues the audio only
  walk.control('pause', { by: 'human' });
  r.events.push({ src: 'gemini', tag: 'CLIP', text: 'not played', data: { url: issued[0].url, status: 'dropped', heard_ms: 0 } });
  onClipFate(r.ctx, issued[0].url, 'dropped');
  walk.control('resume', { by: 'human' });
  await until(() => issued.length === 2);
  assert.equal(issued[1].text, LINE); assert.notEqual(issued[1].url, issued[0].url); assert.equal(issued[1].again, true, 'not a second "said aloud"');
  // heard in part, then paused: "that line again" is a real repeat
  r.events.push({ src: 'gemini', tag: 'CLIP', text: 'started', data: { url: issued[1].url, status: 'started' } });
  walk.control('pause', { by: 'human' }); walk.control('resume', { by: 'human' });
  await until(() => issued.length === 3);
  assert.equal(issued[2].again, false);
  walk.control('stop', { by: 'human' });
  await w.done;
  done(r.ctx);
});

// ---------- round 4 (10 Dec, Alpha V1 room): B42, B43, B45, B48, B51 ----------
const FR = (n, slug = 'slide') => ({ url: `http://localhost:4805/#/f/alpha-walkthrough/${String(n).padStart(2, '0')}-${slug}`, tab: 'alpha-walkthrough.url' });
const DECK = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ show: FR(from + i), say: `Slide ${from + i}.` }));
const playAll = async (r, issued, k) => { await until(() => issued.length >= k); onClipFate(r.ctx, issued[k - 1].url, 'played'); };

test('B43: the bar carries the deck\'s own position; restarting on the same deck continues the same walkthrough; "go to slide 6" is the deck\'s slide 6', async () => {
  assert.deepEqual(frameOf(FR(6, 'child-record')), { deck: 'alpha-walkthrough', slide: 6 });
  assert.equal(frameOf('memo.md'), null);
  const r = room(); const { issued, walk } = player(r);
  // 10:06:37: w1, the 11-slide deck, then 10:07:59 a restart "Alpha deck, slides 3 to 11"
  walk.start('fable', DECK(1, 11), { pace: 'wait', title: 'Alpha: understand it before we redesign it' });
  await playAll(r, issued, 1);
  await until(() => walk.state()?.status === 'waiting');
  const first = walk.state();
  assert.deepEqual([first.deck, first.slide, first.slides], ['alpha-walkthrough', 1, 11]);
  const w2 = walk.start('fable', DECK(3, 11), { pace: 'auto', title: 'Alpha deck, slides 3 to 11' });
  assert.equal(w2.state.id, first.id, 'the same walkthrough');
  assert.equal(w2.state.title, 'Alpha: understand it before we redesign it', 'no new title');
  assert.deepEqual([w2.state.slide, w2.state.slides, w2.state.n], [3, 11, 9]);
  assert.ok(r.events.some((e) => e.tag === 'WALK' && /continued from slide 3 of 11/.test(e.text)));
  assert.ok(!r.events.some((e) => e.push === 'walkthrough' && e.walkthrough.status === 'stopped'), 'the bar never drops out');
  await until(() => issued.length === 2); assert.equal(issued[1].text, 'Slide 3.');
  assert.equal(r.ctx.floor?.to, 'fable', 'the floor stays with the presenter');
  // "go to slide six" is the deck's slide 6 (step 4 of this run), and the bar says so
  assert.equal(onHumanTurn(r.ctx, 'go to slide six').control, true);
  await until(() => issued.length === 3); assert.equal(issued[2].text, 'Slide 6.');
  assert.deepEqual([walk.state().slide, walk.state().slides], [6, 11]);
  assert.throws(() => walk.control('goto', { n: 2 }), /slide 2 is not in this walkthrough \(slides 3 to 11\)/);
  walk.control('stop', { by: 'human' });
  await until(() => !walk.running());
  done(r.ctx);
});

test('B42: a waiting deck told "continue autonomously and fully through the slide deck" plays on by itself', async () => {
  assert.ok(asksAutoPace('Continue autonomously and fully through the slide deck, one slide at a time.'));
  assert.ok(!asksAutoPace('continue'));
  assert.ok(!asksAutoPace('I like the one on your own screen'));
  const r = room(); const { issued, walk } = player(r);
  const w = walk.start('fable', DECK(1, 3), { pace: 'wait' });
  await playAll(r, issued, 1);
  await until(() => walk.state()?.status === 'waiting');
  assert.equal(walk.onHuman('Continue autonomously and fully through the slide deck, one slide at a time.'), 'control', 'no task, no restart');
  assert.equal(walk.state().pace, 'auto');
  await playAll(r, issued, 2);
  await playAll(r, issued, 3);
  await w.done;
  assert.equal(walk.last().status, 'done');
  done(r.ctx);
});

test('B45 + B48: a question pauses the deck (never stops it); the answer is one inserted clip with its slide, then the next slide plays trimmed', async () => {
  const created = [];
  const r = room({ tasks: { create: async (spec) => { created.push(spec); return { task: { id: 't12' } }; } }, addressOf: () => null });
  const { issued, shown, walk } = player(r);
  const w = walk.start('fable', DECK(1, 4), { pace: 'auto', title: 'The app today' });
  await playAll(r, issued, 1);
  await until(() => issued.length === 2);
  // 10:20:44: Nic cuts in with a question on slide 2
  assert.equal(walk.onHuman('Why do parents open the messages tab first?'), 'task');
  await until(() => created.length === 1);
  assert.equal(walk.state().status, 'paused');
  assert.match(created[0].ask, /never stop or restart it/); assert.match(created[0].ask, /walkthrough\.insert/);
  assert.match(created[0].ask, /slide 2 of 4/); assert.match(created[0].ask, /The next step's line now: "Slide 3\."/);
  // the answer: one step, a new slide, the next slide's line trimmed against it
  const s = walk.insert('fable', [{ show: FR(2, 'answer-messages'), say: 'Because the school writes there first.' }], { at: 'now', thenSay: 'And the record follows.' });
  assert.equal(s.id, w.id); assert.equal(s.inserted, true); assert.equal(s.slide, 2);
  await until(() => issued.length === 3);
  assert.equal(issued[2].text, 'Because the school writes there first.', 'one clip for the answer');
  assert.equal(shown.at(-1).s.url, FR(2, 'answer-messages').url);
  onClipFate(r.ctx, issued[2].url, 'played');
  // B127: the question held the page: the tour waits after the answer until he says continue (or next)
  await until(() => walk.state().status === 'waiting');
  assert.equal(walk.state().pace, 'wait'); assert.equal(walk.state().held, true);
  await sleep(60); assert.equal(issued.length, 3, 'never on past the page by itself');
  assert.equal(walk.onHuman('continue'), 'control');
  await until(() => issued.length === 4);
  assert.equal(walk.state().pace, 'auto', 'his continue gives back the pace it had');
  assert.equal(issued[3].text, 'And the record follows.', 'the resumed slide does not say it again');
  assert.equal(walk.state().slide, 3);
  await playAll(r, issued, 4);
  await playAll(r, issued, 5);
  await w.done;
  assert.equal(walk.last().status, 'done');
  assert.ok(!r.events.some((e) => e.tag === 'WALK' && /stopped/.test(e.text)));
  // resume with a trimmed line (the agent answered aloud before the human said "continue")
  const r2 = room(); const p2 = player(r2);
  const w2 = p2.walk.start('fable', DECK(1, 2), { pace: 'auto' });
  await until(() => p2.issued.length === 1);
  p2.walk.control('pause', { by: 'human' });
  p2.walk.control('resume', { by: 'fable', say: 'Only the rest of it.' });
  await until(() => p2.issued.length === 2); assert.equal(p2.issued[1].text, 'Only the rest of it.');
  p2.walk.control('stop'); await w2.done; done(r2.ctx);
  done(r.ctx);
});

test('B45: a read-only job\'s answer while its own tour waits on a question is played inside the tour, which carries on', async () => {
  const r = room({ tasks: { create: async () => ({ task: { id: 't3' } }) }, addressOf: () => null });
  const { issued, walk } = player(r);
  const w = walk.start('fable', DECK(1, 2), { pace: 'auto' });
  await until(() => issued.length === 1);
  walk.onHuman('What does the cover mean for parents?');
  await until(() => walk.state()?.status === 'paused');
  const out = await playDirectives(r.ctx, 'fable', { plan: [{ say: 'It is the first thing they see.' }] }, {});
  assert.equal(out.walkthrough, w.id);
  await until(() => issued.length === 2); assert.equal(issued[1].text, 'It is the first thing they see.');
  await playAll(r, issued, 2);
  // B155 (15:01:12 to 15:02:26): a spoken answer at a tour that played on its own: it plays on after it
  await until(() => issued.length === 3); assert.equal(issued[2].text, 'Slide 2.');
  onClipFate(r.ctx, issued[2].url, 'played');
  await w.done; assert.equal(walk.last().status, 'done');
  done(r.ctx);
});

// B112, 11 Dec test call: the question's ask names then_say, Alpha's room block carried it, and the block was refused as
// an unknown field: the answer went to the chat only, and nothing was said
test('B112: an answer during its own slides may carry then_say: it is spoken in the tour, and the next slide says the trimmed line', async () => {
  const r = room({ tasks: { create: async () => ({ task: { id: 't4' } }) }, addressOf: () => null });
  const { issued, walk } = player(r);
  const w = walk.start('fable', DECK(1, 2), { pace: 'auto' });
  await until(() => issued.length === 1);
  walk.onHuman('Wait, who decides in this room?');
  await until(() => walk.state()?.status === 'paused');
  const p = parseDirectives('Nic decides.\n```room\n{"steps": [{"say": "Nic decides."}], "then_say": "Slide 2, trimmed."}\n```');
  assert.deepEqual(p.problems, []); assert.equal(p.directives.thenSay, 'Slide 2, trimmed.');
  const out = await playDirectives(r.ctx, 'fable', p.directives, {});
  assert.equal(out.walkthrough, w.id);
  await until(() => issued.length === 2); assert.equal(issued[1].text, 'Nic decides.');
  await playAll(r, issued, 2);
  // B155: the tour played on its own, so it plays on after the answer
  await until(() => issued.length === 3); assert.equal(issued[2].text, 'Slide 2, trimmed.');
  onClipFate(r.ctx, issued[2].url, 'played');
  await w.done;
  assert.equal(validateDirectives({ say: 'x', then_say: 5 }), null);
  done(r.ctx);
});

test('B51: a presenter starts with the first slides and adds the rest as they land; the bar counts the whole deck', async () => {
  const r = room(); const { issued, walk } = player(r);
  const w = walk.start('fable', DECK(1, 3), { pace: 'auto', title: 'Alpha deck', slides: 11 });
  await until(() => issued.length === 1);
  assert.deepEqual([walk.state().slide, walk.state().slides], [1, 11]);
  walk.insert('fable', DECK(4, 5)); // two more slides land while slide 1 plays
  assert.equal(walk.state().n, 5);
  for (let k = 1; k <= 5; k++) await playAll(r, issued, k);
  await w.done;
  assert.deepEqual(issued.map((x) => x.text), ['Slide 1.', 'Slide 2.', 'Slide 3.', 'Slide 4.', 'Slide 5.']);
  // the tour ran out before slide 6 landed: adding it continues the same walkthrough
  const s = walk.insert('fable', DECK(6, 6));
  assert.equal(s.id, w.id); assert.equal(s.title, 'Alpha deck'); assert.equal(s.slide, 6);
  await until(() => issued.length === 6); assert.equal(issued[5].text, 'Slide 6.');
  walk.control('stop');
  await until(() => !walk.running());
  assert.equal(walk.insert('gemini', DECK(1, 1)), null, 'not its walkthrough');
  done(r.ctx);
});

test('issueLine again: VOICE and the app\'s say, but no second context copy for the voices', async () => {
  const { issueLine } = await import('../server/actions.mjs');
  const injects = [];
  const r = room({ inject: (item) => injects.push(item) });
  issueLine(r.ctx, 'gemini', 'Step one.', '/audio/a.mp3');
  issueLine(r.ctx, 'gemini', 'Step one.', '/audio/b.mp3', { again: true });
  assert.equal(injects.length, 1);
  const voices = r.events.filter((e) => e.tag === 'VOICE');
  assert.equal(voices.length, 2); assert.equal(voices[1].data.again, true); assert.equal(voices[0].data.again, undefined);
  assert.equal(r.events.filter((e) => e.push === 'say').length, 2);
});

test('a room block with several steps is played by the walkthrough player; no voice of its own: lines go to the chat', async () => {
  const r = room(); const { issued } = player(r);
  const play = playDirectives(r.ctx, 'fable', { plan: STEPS.slice(0, 2), release: true }, { asked: true });
  await until(() => issued.length === 1);
  onClipFate(r.ctx, issued[0].url, 'played');
  await until(() => issued.length === 2);
  onClipFate(r.ctx, issued[1].url, 'played');
  const out = await play;
  assert.equal(out.said, 2); assert.ok(out.walkthrough); assert.equal(r.ctx.floor, null);
  // Neon has no voice: nothing is spoken, its lines land in the chat, marked
  const n = await playDirectives(r.ctx, 'gemini', { plan: [{ say: 'Hello there.' }], release: false }, {});
  assert.equal(n.said, 0); assert.ok(r.chat.some((m) => m.who === 'gemini' && /not said aloud/.test(m.text)));
  done(r.ctx);
});

test('a room block "highlight" pins passages on a doc as the agent (B5: a job agent could not highlight at all)', async () => {
  const ok = parseDirectives('Two things to test.\n```room\n{"show": "test-list.md", "say": "Two to test.", "highlight": [{"quote": "Thin host shadow"}, {"quote": "Show beside", "note": "New today"}], "release": true}\n```');
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.directives.highlight, [{ quote: 'Thin host shadow' }, { quote: 'Show beside', note: 'New today' }]);
  assert.ok(parseDirectives('x\n```room\n{"highlight": [{"quote": "Only this"}]}\n```').directives, 'a highlight alone is a whole block');
  for (const bad of ['{"highlight": []}', '{"highlight": [{"quote": ""}]}', '{"highlight": [{"quote": "a", "color": "red"}]}', `{"highlight": [{"quote": "${'x'.repeat(301)}"}]}`, '{"highlight": "Thin host"}'])
    assert.equal(parseDirectives(`x\n\`\`\`room\n${bad}\n\`\`\``).directives, null, bad);
  // a floor answer with no spoken line keeps its highlights
  const r = room();
  r.ctx.floor = { to: 'gemini' };
  assert.deepEqual(answerPlan(r.ctx, 'gemini', { summary: 'Done.', directives: { plan: [], release: false, highlight: [{ quote: 'q' }] } }, { floor: true }).highlight, [{ quote: 'q' }]);
  r.ctx.floor = null;
  // played as Neon (a job agent, antigravity): comment.add, on the doc the block shows
  const added = [];
  const docs = [{ id: 'test-list.md', kind: 'markdown' }, { id: 'other.md', kind: 'markdown' }];
  Object.assign(r.ctx, { artifacts: { list: () => docs, find: (n) => docs.find((d) => d.id === n) || null },
    view: { get: () => ({ layout: { stage: 'open' }, stage: { tab: 'other.md' } }), change: async () => ({ applied: true }) },
    comments: { add: async (name, c, by) => { added.push({ name, ...c, by }); return { id: `cm${added.length}`, kind: c.kind, text: c.text, anchor: { quote: c.quote } }; } } });
  r.ctx.bus.turn = { id: 'turn-1', t0: Date.now() }; r.ctx.bus.span = () => ({});
  const out = await playDirectives(r.ctx, 'gemini', ok.directives, { asked: true });
  assert.equal(out.highlighted, 2);
  assert.deepEqual(added.map((a) => [a.name, a.quote, a.kind, a.text, a.by]), [['test-list.md', 'Thin host shadow', 'highlight', undefined, 'gemini'], ['test-list.md', 'Show beside', 'comment', 'New today', 'gemini']]);
  // no show and no doc: the doc on the stage
  added.length = 0;
  await playDirectives(r.ctx, 'gemini', { plan: [], release: false, highlight: [{ quote: 'Elsewhere' }] }, {});
  assert.equal(added[0].name, 'other.md');
  // the job agent's prompt teaches the field
  assert.match(agentGuide(), /"highlight"/);
  done(r.ctx);
});

// ---------- D: the floor handed to a named job agent ----------
test('floor.hand to a named job agent: a task with the human\'s recent turns and the stage; its answer is spoken and the floor comes back', async () => {
  const { REGISTRY } = await import('../server/actions.mjs');
  const r = room({ view: { get: () => ({ layout: { orb: 'side', stage: 'open', panel: 'hidden' }, stage: { tab: 'test-list.md', highlight: null, beside: null } }) } });
  r.ctx.tasks = await createTasks(r.ctx, { startJob: (t) => { r.jobs.push(t); return `j${r.jobs.length}`; } });
  // B5, 10 Dec: the request came turns before "could you ask Neon to do this?", and only that last line reached Neon
  r.ctx.humanTurns = [{ text: 'An old turn from five minutes ago.', at: Date.now() - 300_000 }];
  onHumanTurn(r.ctx, 'Present the pricing page to me, and highlight the important parts.');
  onHumanTurn(r.ctx, 'The middle tier especially.');
  r.ctx.lastHuman = { text: 'What does Alpha think of the pricing page? Could Alpha do this?', at: Date.now() };
  onHumanTurn(r.ctx, r.ctx.lastHuman.text);
  const out = await REGISTRY.get('floor.hand').handler(r.ctx, { to: 'Alpha', why: 'Nic asked for Alpha' }, { by: 'voice', kind: 'voice' });
  assert.equal(out.to, 'fable'); assert.ok(out.task); assert.match(out.note, /preparing its answer/);
  assert.equal(r.ctx.floor?.to, 'fable');
  const t = r.ctx.tasks.list().find((x) => x.id === out.task);
  assert.equal(t.to, 'fable'); assert.ok(t.floor); assert.match(t.ask, /pricing page/); assert.match(t.ask, /Nic asked for Alpha/);
  // the earlier turns, oldest first and marked, then the stage; the stale turn left out
  assert.match(t.ask, /last 3 turns, oldest first/);
  const at = (s) => t.ask.indexOf(s);
  assert.ok(at('1. (just now) "Present the pricing page to me, and highlight the important parts."') >= 0, t.ask);
  assert.ok(at('highlight the important parts') < at('The middle tier especially') && at('The middle tier especially') < at('Could Alpha do this?'));
  assert.match(t.ask, /3\. \(just now\) "What does Alpha think of the pricing page\? Could Alpha do this\?"  <- the latest/);
  assert.doesNotMatch(t.ask, /five minutes ago/);
  assert.match(t.ask, /On the stage now \(what Nic is looking at\): test-list\.md\./);
  // people see a short title, not the agent's whole prompt (10 Dec)
  assert.equal(t.title, 'Answering Nic', 'B59: the card never quotes Nic; the ask carries his words');
  await until(() => r.jobs.length === 1); // no live session attached: a job takes it
  // its answer had no room block: the floor's answer is still spoken (its opening), then released
  const plan = answerPlan(r.ctx, 'fable', { summary: 'The pricing page works. The middle tier is the anchor.\n\n| tier | price |' }, { floor: true });
  assert.equal(plan.release, true); assert.match(plan.plan[0].say, /^The pricing page works\./); assert.doesNotMatch(plan.plan[0].say, /\|/);
  // the human turned to somebody else while it worked: he still waits for it, so it is said when the room is free (B88)
  r.ctx.floor = null;
  assert.equal(answerPlan(r.ctx, 'fable', { summary: 'The middle tier is the anchor.' }, { floor: true }).plan[0].say, 'The middle tier is the anchor.');
  // he called it off: a plain answer, nothing forced aloud
  onHumanTurn(r.ctx, 'Never mind, Alpha.');
  assert.equal(answerPlan(r.ctx, 'fable', { summary: 'x' }, { floor: true }), null);
  done(r.ctx);
});

test('attached: true routes tasks to the live session: no read-only stand-in job', async () => {
  const r = room();
  r.ctx.config.participants.find((p) => p.id === 'fable').attached = true;
  r.ctx.tasks = await createTasks(r.ctx, { startJob: (t) => { r.jobs.push(t); return `j${r.jobs.length}`; } });
  const { task } = await r.ctx.tasks.create({ to: 'fable', ask: 'Check the churn numbers', expects: { kind: 'research' } }, 'human');
  await sleep(150);
  assert.equal(r.jobs.length, 0, 'no stand-in job');
  assert.equal(r.ctx.tasks.list().find((x) => x.id === task.id).status, 'queued', 'it waits for the live session');
  const { check, REGISTRY } = await import('../server/actions.mjs');
  assert.ok(REGISTRY.get('settings.set'));
  assert.doesNotThrow(() => check(REGISTRY.get('settings.set').schema, { patch: { participants: [{ id: 'fable', attached: true }] } }));
  done(r.ctx);
});

// ---------- B8 / B19: an attached agent whose live session is offline ----------
function offlineRoom(tasksCfg) {
  const lines = []; const injects = [];
  const r = room({ inject: (item, respond = 'no', o = {}) => injects.push({ text: item, respond, ...o }) });
  r.ctx.store = { readText: async () => '', append: async (_f, line) => { lines.push(JSON.parse(line)); } };
  r.ctx.config.tasks = { attach_ms: 60, ...tasksCfg };
  r.ctx.config.participants.find((p) => p.id === 'fable').attached = true;
  return { ...r, lines, injects };
}

test('B8 + B19: a task to an attached agent whose session is offline waits, is saved with its note, the host is told once, a reminder at 60 s, a failure at the cap', async () => {
  const r = offlineRoom({ offline_remind_s: 0.05, attached_wait_s: 0.25, presence_wait_s: 0 }); // B38's window off: B8 at once
  r.ctx.tasks = await createTasks(r.ctx, { startJob: (t) => { r.jobs.push(t); return `j${r.jobs.length}`; } });
  const out = await r.ctx.tasks.create({ to: 'fable', ask: 'What are you working on right now?' }, 'voice');
  assert.equal(out.routed, 'offline');
  assert.match(out.note, /Alpha's live session is offline: t1 waits for it/);
  assert.match(out.note, /Say so in one short line, once \("Alpha's session is offline; the task waits"\), and offer Claude or Neon/);
  assert.match(out.note, /never promise Alpha is on it/);
  // B19: the first snapshot (tasks.jsonl, the SSE push, the app) already carries the note
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].note, "waiting: Alpha's session is offline"); assert.equal(r.lines[0].offline, true);
  assert.equal(r.events.find((e) => e.push === 'task').task.note, "waiting: Alpha's session is offline");
  assert.equal(r.jobs.length, 0, 'never a stand-in job');
  // the reminder: one feed line, one chat line, one silent line for the host
  await until(() => r.events.some((e) => e.tag === 'TASK' && /t1 still waiting: Alpha's session is offline/.test(e.text)));
  assert.equal(r.chat.filter((m) => m.who === 'system' && /\*\*t1\*\* is still waiting: Alpha's session is offline/.test(m.text)).length, 1);
  const remind = r.injects.filter((x) => /^\[TASK t1 waiting\]/.test(x.text));
  assert.equal(remind.length, 1); assert.equal(remind[0].respond, 'no');
  // the cap: failed, with a clear note
  await until(() => r.ctx.tasks.get('t1').status === 'failed', 2000);
  assert.match(r.ctx.tasks.get('t1').note, /Alpha's session did not come back within/);
  assert.equal(r.lines.at(-1).status, 'failed'); assert.equal(r.lines.at(-1).offline, undefined);
  done(r.ctx);
});

test('B8: the human addressing an offline agent: the host is told to say so (when idle), not to stay silent', async () => {
  const r = offlineRoom({ presence_wait_s: 0 });
  r.ctx.tasks = await createTasks(r.ctx, { startJob: (t) => { r.jobs.push(t); return `j${r.jobs.length}`; } });
  r.ctx.acks = { acknowledge: (t) => r.acked = t };
  await r.ctx.tasks.create({ to: 'fable', ask: 'what are you working on?', addressedTurn: 'chat:c1' }, 'human');
  const told = r.injects.filter((x) => /^\[TASK t1 addressed to Alpha\]/.test(x.text));
  assert.equal(told.length, 1);
  assert.match(told[0].text, /Alpha's live session is offline/); assert.doesNotMatch(told[0].text, /Say nothing/);
  assert.equal(told[0].respond, 'when_idle'); assert.equal(told[0].solicited, true);
  assert.equal(r.acked.offline, true, 'the acknowledgement sees the task is waiting on an offline session (B15)');
  done(r.ctx);
});

test('B8: the session comes back: its waiting tasks say so, one AGENT line names them, the cap no longer fails them', async () => {
  const r = offlineRoom({ attached_wait_s: 0.15, presence_wait_s: 0 });
  r.ctx.tasks = await createTasks(r.ctx, { startJob: (t) => { r.jobs.push(t); return `j${r.jobs.length}`; } });
  await r.ctx.tasks.create({ to: 'fable', ask: 'First thing' }, 'voice');
  await r.ctx.tasks.create({ to: 'fable', ask: 'Second thing' }, 'voice');
  r.ctx.agentSeen = new Map([['fable', Date.now()]]);
  r.ctx.tasks.sessionSeen('fable');
  r.ctx.tasks.sessionSeen('fable'); // a second action: nothing new to say
  const back = r.events.filter((e) => e.tag === 'AGENT' && e.data?.event === 'session_back');
  assert.equal(back.length, 1); assert.match(back[0].text, /Alpha's session is back: 2 tasks waiting \(t1, t2\)/);
  await until(() => r.lines.filter((l) => /it is back/.test(l.note)).length === 2);
  assert.equal(r.ctx.tasks.get('t1').offline, undefined);
  // a new task now waits for the live session (B19: that note is saved too)
  const live = await r.ctx.tasks.create({ to: 'fable', ask: 'Third thing' }, 'voice');
  assert.equal(live.routed, 'live'); assert.equal(r.lines.at(-1).note, "waiting for Alpha's live session");
  await sleep(250);
  assert.ok(['t1', 't2', 't3'].every((id) => r.ctx.tasks.get(id).status === 'queued'), 'the live session still has them');
  done(r.ctx);
});

// ---------- B38: a watching session is present; not seen lately is not offline yet ----------
test('B38: a task to an attached agent not seen lately waits presence_wait_s silently, then becomes B8\'s offline task and the host is told once', async () => {
  const r = offlineRoom({ presence_wait_s: 0.15, offline_remind_s: 30 });
  r.ctx.tasks = await createTasks(r.ctx, { startJob: (t) => { r.jobs.push(t); return `j${r.jobs.length}`; } });
  const out = await r.ctx.tasks.create({ to: 'fable', ask: 'Walk Nic through the deck' }, 'voice');
  assert.equal(out.routed, 'checking');
  assert.match(out.note, /Say nothing now/); assert.match(out.note, /never say Alpha is offline/); assert.doesNotMatch(out.note, /session is offline/);
  assert.equal(r.lines[0].checking, true); assert.equal(r.lines[0].offline, undefined); assert.equal(r.lines[0].note, "waiting for Alpha's live session");
  assert.equal(r.injects.length, 0, 'nobody is told anything inside the window');
  await until(() => r.ctx.tasks.get('t1').offline === true, 2000);
  const t = r.ctx.tasks.get('t1');
  assert.equal(t.checking, undefined); assert.equal(t.note, "waiting: Alpha's session is offline"); assert.equal(t.status, 'queued');
  await until(() => r.lines.at(-1).offline === true);
  const told = r.injects.filter((x) => /^\[TASK t1 waiting\]/.test(x.text));
  assert.equal(told.length, 1); assert.match(told[0].text, /Alpha's live session is offline/); assert.equal(told[0].respond, 'when_idle');
  assert.equal(r.jobs.length, 0, 'never a stand-in job');
  done(r.ctx);
});

test('B38: the session shows up inside the window (a heartbeat as it): never called offline, no "back" line', async () => {
  const r = offlineRoom({ presence_wait_s: 0.15 });
  r.ctx.tasks = await createTasks(r.ctx, { startJob: (t) => { r.jobs.push(t); return `j${r.jobs.length}`; } });
  await r.ctx.tasks.create({ to: 'fable', ask: 'What are you working on?', addressedTurn: 'chat:c9' }, 'human');
  assert.match(r.injects[0].text, /^\[TASK t1 addressed to Alpha\].*Say nothing/);
  markAgentSeen(r.ctx, 'fable', 'heartbeat');
  await until(() => r.ctx.tasks.get('t1').checking === undefined);
  await sleep(250);
  const t = r.ctx.tasks.get('t1');
  assert.equal(t.offline, undefined); assert.equal(t.status, 'queued'); assert.equal(t.note, "waiting for Alpha's live session");
  assert.equal(r.injects.filter((x) => /offline/.test(x.text)).length, 0, 'the host never hears offline');
  assert.equal(r.events.filter((e) => e.data?.event === 'session_back').length, 0);
  assert.equal(r.ctx.agentSeenVia.get('fable'), 'heartbeat');
  done(r.ctx);
});

test('B38: last seen is kept in state.json (throttled) and a restart keeps the session live for a grace period', async () => {
  const r = offlineRoom();
  let saves = 0; r.ctx.saveState = () => { saves++; };
  r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
  markAgentSeen(r.ctx, 'fable'); markAgentSeen(r.ctx, 'fable');
  assert.equal(saves, 1, `one write per ${SEEN_SAVE_MS} ms`);
  assert.ok(Date.now() - Date.parse(r.ctx.state.agent_seen.fable) < 1000);
  // the server restarts: a session seen 40 s before it is live for restart_grace_s, without a new sign
  const r2 = offlineRoom({ restart_grace_s: 1 });
  r2.ctx.state.agent_seen = { fable: new Date(Date.now() - 40_000).toISOString() };
  r2.ctx.tasks = await createTasks(r2.ctx, { startJob: () => 'j1' });
  assert.equal(r2.ctx.tasks.sessionLive('fable'), true);
  assert.equal(r2.ctx.tasks.sessionInfo('fable').restart_grace, true);
  assert.equal((await r2.ctx.tasks.create({ to: 'fable', ask: 'x' }, 'voice')).routed, 'live');
  await sleep(1050);
  assert.equal(r2.ctx.tasks.sessionLive('fable'), false, 'the grace ends');
  // a session already gone well before the restart gets no grace
  const r3 = offlineRoom();
  r3.ctx.state.agent_seen = { fable: new Date(Date.now() - RESTART_RECENT_MS - 1000).toISOString() };
  r3.ctx.tasks = await createTasks(r3.ctx, { startJob: () => 'j1' });
  assert.equal(r3.ctx.tasks.sessionLive('fable'), false);
  assert.equal(r3.ctx.tasks.sessionInfo('fable').last_seen, r3.ctx.state.agent_seen.fable);
  done(r.ctx); done(r2.ctx); done(r3.ctx);
});

test('B38: an SSE stream as the agent keeps it live while open; closing it counts as its last sign', async () => {
  const r = offlineRoom();
  r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
  const res = new (await import('node:events')).EventEmitter();
  agentStreamOpened(r.ctx, 'fable', res);
  r.ctx.agentSeen.set('fable', Date.now() - 10 * 60_000); // long ago: only the open stream says it is here
  assert.equal(r.ctx.tasks.sessionLive('fable'), true);
  assert.deepEqual(Object.keys(agentSessions(r.ctx)), ['fable']);
  assert.equal(agentSessions(r.ctx).fable.streaming, true);
  res.emit('close');
  assert.equal(r.ctx.agentStreams.has('fable'), false);
  assert.equal(r.ctx.tasks.sessionLive('fable'), true, 'seen when its stream closed');
  done(r.ctx);
});

// ---------- E: a code answer ----------
test('a mostly-JSON answer is kept as a file named for the agent, never titled from the JSON, never on the stage', async () => {
  const written = []; const changes = [];
  const r = room();
  const ctx = { ...r.ctx, store: { stat: async () => null },
    artifacts: { list: () => [], find: () => null, write: async (name, content, by) => { written.push({ name, content, by }); return { id: name, version: 1 }; } },
    view: { get: () => ({ stage: { tab: 'alpha-canvas.url' } }), change: async (patch, who, o) => { changes.push({ patch, o }); return { applied: true }; } } };
  const alpha = ctx.config.participants.find((p) => p.id === 'fable');
  const tour = JSON.stringify({ url: 'http://localhost:4805/#/boards', steps: Array.from({ length: 6 }, (_, i) => ({ show: `#/b/${i}`, say: `Stop ${i}` })) }, null, 2);
  const x = await landResult(ctx, alpha, { ask: 'give Nic a tour of the canvas', expects: { kind: 'other' } }, tour);
  assert.equal(x.artifact, 'fable-data.json');
  assert.ok(!/url|localhost|^\{/.test(written[0].name), 'never titled from the JSON');
  assert.equal(x.shown, false); assert.equal(changes.length, 0, 'the stage is left alone');
  assert.match(x.summary, /lines of JSON instead of words/);
  assert.doesNotMatch(x.summary, /localhost/);
});

test('a job answer that was not asked for suggests a stage change instead of covering the human\'s canvas', async () => {
  const { createFileStore } = await import('../server/store.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-view-'));
  const r = room({ store: createFileStore(dir) });
  const arts = [{ id: 'alpha-canvas.url', kind: 'url' }, { id: 'notes.md', kind: 'markdown' }];
  r.ctx.artifacts = { list: () => arts, find: (n) => arts.find((a) => a.id === n) || null, get: (n) => arts.find((a) => a.id === n) || null };
  r.ctx.config.layout = 'talk';
  r.ctx.view = await createView(r.ctx, { artifacts: r.ctx.artifacts });
  await r.ctx.view.change({ layout: { stage: 'open' }, focus: 'alpha-canvas.url' }, 'human', { human: true });
  await sleep(5);
  r.ctx.now = () => Date.now() + 60_000; // the human's own move is a minute old
  const res = await r.ctx.view.change({ focus: 'notes.md' }, 'fable', { human: false, suggest: true });
  assert.equal(res.applied, false, 'a suggestion, not a takeover');
  assert.equal(r.ctx.view.get().stage.tab, 'alpha-canvas.url');
  const asked = await r.ctx.view.change({ focus: 'notes.md' }, 'fable', { human: false, suggest: false });
  assert.equal(asked.applied, true, 'asked for: it shows');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- v1.10: agents drive the human's controls ----------
test('v1.10: a named agent drives the human\'s controls through the registry: captions mode, mute, archive; it cannot unmute by default', async () => {
  const { createFileStore } = await import('../server/store.mjs');
  const { doAction } = await import('../server/actions.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-ui-'));
  const r = room({ store: createFileStore(dir) });
  const arts = [{ id: 'plan.md', kind: 'markdown', at: '2026-12-10T10:00:00Z' }, { id: 'notes.md', kind: 'markdown', at: '2026-12-10T10:01:00Z' }];
  const view = (id) => ({ ...arts.find((a) => a.id === id), ...(r.ctx.state.archived?.[id] ? { archived: true } : {}) });
  r.ctx.artifacts = { list: () => arts.map((a) => view(a.id)), find: (n) => (arts.some((a) => a.id === n) ? view(n) : null), view };
  r.ctx.config.layout = 'talk'; r.ctx.config.room = {}; r.ctx.bus.turn = { id: null, t0: Date.now() };
  r.ctx.view = await createView(r.ctx, { artifacts: r.ctx.artifacts });
  await r.ctx.view.change({ focus: 'plan.md' }, 'human', { human: true });
  const as = { channel: 'cli', by: 'fable' };
  const c = await doAction(r.ctx, 'ui.set', { captions_mode: 'agents', reason: 'only us' }, as);
  assert.equal(c.ui.captions_mode, 'agents'); assert.equal(r.ctx.view.get().captions_mode, 'agents');
  const m = await doAction(r.ctx, 'ui.set', { mute: true }, as);
  assert.equal(m.ui.muted, true);
  assert.deepEqual(r.events.filter((e) => e.push === 'ui').map((e) => [e.mute, e.by]), [[true, 'fable']], 'the controlling tab is told');
  await assert.rejects(doAction(r.ctx, 'ui.set', { mute: false }, as), /only Nic or the host voice can unmute/);
  const a = await doAction(r.ctx, 'artifact.archive', { name: 'plan.md' }, as);
  assert.equal(a.archived, true); assert.equal(r.ctx.view.get().stage.tab, 'notes.md', 'the stage moved to the newest artifact still in the bar');
  assert.ok(r.events.some((e) => e.tag === 'ARCHIVE' && /Alpha archived plan\.md/.test(e.text)));
  assert.equal((await doAction(r.ctx, 'artifact.archive', { name: 'notes.md' }, as)).archived, true);
  assert.equal(r.ctx.view.get().layout.stage, 'hidden', 'nothing left in the bar: the stage closes');
  assert.deepEqual((await doAction(r.ctx, 'artifact.list', { archived: true }, as)).artifacts.map((x) => x.id), ['plan.md', 'notes.md']);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- F: the guide installed per engine ----------
test('agent skill install: a skill folder for Claude Code, a bundled file and one pointer block elsewhere, idempotent', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-skill-'));
  try {
    for (const e of ['claude-code', 'codex', 'antigravity', 'grok', 'hermes']) installSkill(e, { home });
    const link = path.join(home, '.claude', 'skills', 'conn-live-agent');
    assert.ok(fs.lstatSync(link).isSymbolicLink()); assert.ok(fs.existsSync(path.join(link, 'SKILL.md')));
    assert.match(fs.readFileSync(path.join(link, 'SKILL.md'), 'utf8'), /^---\nname: conn-live-agent\n/);
    for (const [dir, instr] of [['.codex', 'AGENTS.md'], ['.gemini', 'GEMINI.md']]) {
      const g = fs.readFileSync(path.join(home, dir, 'conn-live-agent.md'), 'utf8');
      assert.match(g, /You are a voice in a live room/); assert.match(g, /Teaching with a deck/); assert.doesNotMatch(g, /^---\nname:/);
      installSkill(dir === '.codex' ? 'codex' : 'antigravity', { home }); // again
      const p = fs.readFileSync(path.join(home, dir, instr), 'utf8');
      assert.equal(p.match(/conn-live-agent: begin/g).length, 1, 'one pointer block, never two');
    }
    // an existing AGENTS.md keeps its own text
    fs.writeFileSync(path.join(home, '.codex', 'AGENTS.md'), '# Mine\n\nKeep this.\n');
    installSkill('codex', { home });
    const p = fs.readFileSync(path.join(home, '.codex', 'AGENTS.md'), 'utf8');
    assert.match(p, /Keep this\./); assert.match(p, /conn-live-agent\.md first/);
    assert.match(installSkill('grok', { home }).join('\n'), /add this line to Grok's instructions/);
    assert.throws(() => installSkill('clippy', { home }), /unknown engine/);
    assert.ok(!bundle().includes(String.fromCharCode(0x2014)), 'no em dashes');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('a long line keeps the floor past 45 s (9 Dec: 199 words cut at 45.0 s)', async () => {
  const { clipMsOf } = await import('../server/floor.mjs');
  assert.ok(clipMsOf('word '.repeat(199)) > 80_000);
  assert.equal(clipMsOf(''), 0);
});

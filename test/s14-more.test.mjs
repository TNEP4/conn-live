// S14 (16 Dec, Test 2), the deep study's server items: B185 room questions stay the host's and an unused floor's
// question is answered by the host, B186 action steers are acted on and a parked steer says so, B188 a chat job answers
// in the chat only and a swallowed time nudge is never marked spoken, B189 a capped line brings the chat on screen,
// B191 the scorecard's blind spots. A real server on a port in 4960-4969 for the live parts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s14b-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;
const F = await import('../server/floor.mjs');
const D = await import('../server/diagnose.mjs');
const SC = await import('../scripts/scorecard.mjs');
const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(40); } }

// ---------- B185, on a stub room ----------
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true, aliases: ['Con'] },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', voice: 'coral' },
];
const AGENDA = [{ id: 1, title: "Conn's voice", text: "Conn's voice: a few quick asks", status: 'done' }, { id: 2, title: 'Bubbles', text: 'Bubbles: everyone posts in chat', status: 'next' }, { id: 3, title: 'Wrap', text: 'Wrap: what felt better', status: 'now' }];
function room() {
  const events = []; const injects = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, rtState: {}, agenda: { list: () => AGENDA },
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data }; events.push(e); return e; }, push() {}, recent: events },
    inject: (item, respond, o) => injects.push({ text: item, respond, ...o }), sysItem: (x) => x, chatPost: (m) => m,
  };
  const turn = (text, at = Date.now()) => { const to = F.recentAddressee(ctx, text, at); F.onHumanTurn(ctx, text); ctx.humanTurns.at(-1).at = at; F.noteTurnTarget(ctx, text, to ?? F.turnTarget(ctx, text)); return to; };
  return { ctx, events, injects, turn };
}

test('B185 (21:16:38, 21:18:59): a question about the agenda, the time or the screen is the host\'s, whoever his last turns spoke to', () => {
  const r = room(); const T = Date.now();
  try {
    r.turn('Claude, we need a bit more vertical gap between messages.', T - 11_000);
    assert.equal(F.recentAddressee(r.ctx, "And now, what's the last item in the agenda?", T), null);
    assert.equal(F.recentAddressee(r.ctx, "All right, now where's the last one? Is that the bubbles?", T), null, 'an item by its title');
    assert.equal(F.recentAddressee(r.ctx, 'Okay, can you please close the agenda?', T), null);
    assert.equal(F.recentAddressee(r.ctx, 'How much time is left?', T), null);
    assert.equal(F.recentAddressee(r.ctx, 'Can you switch to dark mode?', T), null);
    // everything else still follows the exchange (B120, B153)
    assert.equal(F.recentAddressee(r.ctx, 'What do you think?', T), 'director');
    assert.equal(F.recentAddressee(r.ctx, 'And make it a bit tighter.', T), 'director');
    assert.equal(F.recentAddressee(r.ctx, 'Can you put that in the chat?', T), 'director', 'his content to post: still Claude\'s');
    assert.equal(F.roomQuestion(r.ctx, 'The bubbles look better.'), false, 'a remark is not a question');
  } finally { F.closeFloor(r.ctx); }
});

test('B185 (21:16:50): a floor handed over and not used comes back, and the host is told to answer his question itself', async () => {
  const r = room(); r.ctx.firstLineMs = 60;
  try {
    F.giveFloor(r.ctx, 'director', { by: 'voice', why: 'Nic asked Claude' });
    await until(() => r.injects.find((x) => /\[FLOOR\]/.test(x.text)));
    const inj = r.injects.find((x) => /\[FLOOR\]/.test(x.text));
    assert.equal(r.ctx.floor, null);
    assert.match(inj.text, /answer Nic's last question or ask yourself now, in a line or two, from what you know and what the room shows/);
    assert.match(inj.text, /Only if it needs Claude's own work, say in one line that Claude is not answering right now/);
    assert.equal(inj.respond, 'now');
  } finally { F.closeFloor(r.ctx); }
});

// ---------- B186: action steers ----------
test('B186: a steer that asks for an action now is an action steer; deferred ones and prohibitions are not', () => {
  assert.deepEqual(D.actionSteer("Finish Nic's last ask now, both remaining parts, no words: set the theme to dark, then open the chat panel."), ['finish', 'set', 'open']);
  assert.deepEqual(D.actionSteer('Bubbles test: post one short line in chat now (room chat), say nothing aloud.'), ['post']);
  for (const t of ['When Wedding is done, introduce yourself in one line, then hand the floor to Codex.', 'Never say that you are staying quiet. Say nothing at all.',
    'Drop it; just wait for the chat lines, then move to the hand-off.', 'slow down', 'Mention the deadline', 'Stay completely quiet until told otherwise'])
    assert.deepEqual(D.actionSteer(t), [], t);
});

test('B181 + B185/B186: diagnose finds unused floors and parked action steers', () => {
  let seq = 0; const T0 = Date.parse('2026-12-16T21:19:00Z');
  const ev = (s, src, tag, text, data) => ({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  const hits = D.diagnose([
    ev(0, 'human', 'STT', "All right, now where's the last one? Is that the bubbles?", { text: "All right, now where's the last one? Is that the bubbles?" }),
    ev(1, 'voice', 'FLOOR', 'Claude holds the floor', { kind: 'granted', to: 'director', state: { holder: 'director' } }),
    ev(11, 'director', 'FLOOR', 'Claude gave the floor back (did not start speaking within 10 s)', { kind: 'released', from: 'director', why: 'did not start speaking within 10 s', state: { holder: null } }),
    ev(17, 'director', 'STEER', '[no] Bubbles test: post one short line in chat now (room chat), say nothing aloud.', { text: 'Bubbles test: post one short line in chat now (room chat), say nothing aloud.', respond: 'no' }),
    ev(17.1, 'voice', 'RT', 'steer landed: ahead', { steer: true, how: 'ahead', respond: 'no' }),
    ev(30, 'system', 'STEER', '[no] This is for Claude: hand_floor to Claude, say nothing yourself.', { text: 'This is for Claude: hand_floor to Claude, say nothing yourself.', respond: 'no', auto: true }),
    ev(30.1, 'voice', 'RT', 'steer landed: now', { steer: true, how: 'now', respond: 'no' }),
    ev(40, 'director', 'STEER', '[when_idle] Open the chat panel.', { text: 'Open the chat panel.', respond: 'when_idle' }),
    ev(40.1, 'voice', 'RT', 'steer landed: now', { steer: true, how: 'now', respond: 'when_idle' }),
  ], { human: 'human', host: 'voice', nameOf: (id) => ({ director: 'Claude' })[id] || id });
  assert.deepEqual(hits.map((h) => h.code), ['floor-unused', 'steer-parked']);
  assert.match(hits[0].text, /Claude was handed it and never started speaking; the question: "All right, now where's the last one\? Is that the bubbles\?"/);
  assert.match(hits[1].text, /Claude's steer asks for an action \(post\) but went in as silent context \(respond no, ahead\)/);
});

// ---------- B191: the scorecard ----------
test('B191: questions with no "you" are requests; a repeat in other words is a repeat; a muted reply is no acknowledgement; a remark about captions is no view ask', () => {
  const R = SC.rosterOf({ participants: PEOPLE });
  for (const s of ["What's Conn's voice? What's the first one?", "And now, what's the last item in the agenda?", "All right, now where's the last one? Is that the bubbles?", 'So I think that would be everything else we need to test. Is that correct?'])
    assert.equal(SC.isRequest(s, R), true, s);
  for (const s of ['I think that is the one, right?', 'Sweet.', 'It would be nice to have a way to flag things.']) assert.equal(SC.isRequest(s, R), false, s);
  // a session: a request, a muted filler reply whose audio started, then the screen change; a repeat in other words;
  // the human toggling captions while he talks about them
  const dir = path.join(TMP, 'card'); fs.mkdirSync(dir, { recursive: true });
  const T0 = Date.parse('2026-12-16T21:10:00Z'); let seq = 0;
  const ev = (s, src, tag, text, data) => ({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  const events = [
    ev(0, 'system', 'CONNECT', 'ready'),
    ev(1, 'human', 'VAD', 'speech started', { item_id: 'a' }), ev(4, 'human', 'VAD', 'speech stopped', { item_id: 'a' }),
    ev(4.5, 'human', 'STT', 'Con, could you open up the agenda in the UI?', { item_id: 'a', text: 'Con, could you open up the agenda in the UI?' }),
    ev(5.0, 'voice', 'RT', 'audio started'), ev(5.01, 'voice', 'PREEMPT', 'Conn\'s reply opened with filler ("Sure, I\'ll bring"): muted', { response_id: 'r1', why: 'filler' }),
    ev(6.4, 'voice', 'SAY', "Sure, I'll bring that up.", { response_id: 'r1', text: "Sure, I'll bring that up." }),
    ev(7.2, 'voice', 'LAYOUT', 'agenda drawer open'),
    ev(20, 'human', 'VAD', 'speech started', { item_id: 'b' }), ev(23, 'human', 'VAD', 'speech stopped', { item_id: 'b' }),
    ev(23.5, 'human', 'STT', 'Now close the side panel and open up the whiteboard, please.', { item_id: 'b', text: 'Now close the side panel and open up the whiteboard, please.' }),
    ev(24.5, 'voice', 'LAYOUT', 'panel closed'),
    ev(34, 'human', 'VAD', 'speech started', { item_id: 'c' }), ev(37, 'human', 'VAD', 'speech stopped', { item_id: 'c' }),
    ev(37.5, 'human', 'STT', 'I ask you to open up the whiteboard.', { item_id: 'c', text: 'I ask you to open up the whiteboard.' }),
    ev(39, 'voice', 'LAYOUT', 'whiteboard on stage'),
    ev(60, 'human', 'VAD', 'speech started', { item_id: 'd' }), ev(70, 'human', 'VAD', 'speech stopped', { item_id: 'd' }),
    ev(70.5, 'human', 'STT', 'Claude, it would be good if you can work on improving the caption. Feedback for the next iteration.', { item_id: 'd', text: 'Claude, it would be good if you can work on improving the caption. Feedback for the next iteration.' }),
    ev(71, 'director', 'CHAT', 'Claude: logged.'),
    ev(75, 'human', 'LAYOUT', 'captions off'), ev(75, 'human', 'ACTION', 'view.set', { action: 'view.set' }),
  ];
  fs.writeFileSync(path.join(dir, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ participants: PEOPLE }));
  const card = SC.run(dir);
  const [A, B] = card.detail.requests; const Dq = card.detail.requests.at(-1);
  assert.equal(card.detail.requests.length, 3, '"I ask you to open up the whiteboard" is the repeat, not a request of its own');
  assert.equal(A.ack_ms, 3200, 'the muted reply\'s audio start and its SAY are not the acknowledgement: the agenda opening is');
  assert.equal(B.repeated?.why, 'same words', 'open the whiteboard, asked again in other words');
  assert.equal(Dq.manual_fix, undefined, 'captions toggled while talking about them: no manual fix');
});

// ---------- the live room ----------
let S; let ctx;
const DIRECTOR = { channel: 'cli' };
const HUMAN = { channel: 'app', by: 'human' };
const events = (tag, f = () => true) => ctx.bus.recent.filter((e) => e.tag === tag && f(e));
before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Voice\n2. Wrap\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S14b room', participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code', voice: 'cedar' },
    { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', voice: 'coral' }] })); // (S18: B189's cap is an agent's; the director's long line is split, B267)
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4960 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; ctx.endGraceMs = 300;
  await ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B186: room.steer with no respond: an action steer is acted on when idle, anything else is silent context; an explicit respond wins', async () => {
  ctx.dropInjects?.();
  const a = await doAction(ctx, 'room.steer', { text: "Finish Nic's last ask now: set the theme to dark, then open the chat panel." }, DIRECTOR);
  assert.equal(a.respond, 'when_idle'); assert.match(a.note, /An action steer \(finish, set, open\)/);
  assert.equal(ctx.pendingInjects().find((i) => i.id === a.inject)?.respond, 'when_idle');
  assert.match(events('STEER').at(-1).text, /^\[when_idle\] Finish/); assert.deepEqual(events('STEER').at(-1).data.action, ['finish', 'set', 'open']);
  const b = await doAction(ctx, 'room.steer', { text: 'Never mention the budget.' }, DIRECTOR);
  assert.equal(b.respond, 'no');
  const c = await doAction(ctx, 'room.steer', { text: 'Open the chat panel.', respond: 'no' }, DIRECTOR);
  assert.equal(c.respond, 'no', 'explicit');
});

test('B188: a chat job answers in the chat only, never as a [DIRECTOR RESULT] to the host', async () => {
  ctx.directorWatchSeen = 0; ctx.directorSeen = 0; // the director away: a research-like chat starts its stand-in job
  ctx.dropInjects?.();
  const r = await doAction(ctx, 'room.chat', { text: 'What is the latest on the pricing @Claude ?' }, HUMAN);
  assert.ok(r.job);
  await until(() => ['done', 'failed'].includes(ctx.jobs.get?.(r.job)?.status || ctx.jobs.list().find((j) => j.id === r.job)?.status));
  await sleep(100);
  assert.ok(!ctx.pendingInjects().some((i) => /\[DIRECTOR RESULT/.test(i.item?.content?.[0]?.text || '')), 'no relay to Conn');
});

test('B188: a time nudge asked aloud is logged asked, then "said" when the host says it, or "never said" when another reply took it', async () => {
  ctx.nudgeSaidMs = 250;
  ctx.lastHuman = null; // B240 (S17): a nudge waits 10 s after his last words; the chat above was his
  ctx.meeting.setBudget({ minutes: 1 }, 'human');
  ctx.meeting.sweep({ t: Date.now() + 70_000 }); // past the end
  const asked = await until(() => events('TIME', (e) => e.data?.asked === true).at(-1));
  assert.equal(asked.data.spoken, false, 'never marked spoken when asked');
  const swallowed = await until(() => events('TIME', (e) => e.data?.swallowed).at(-1));
  assert.match(swallowed.text, /asked aloud, never said/); assert.equal(swallowed.data.spoken, false);
  // a second one, said this time
  ctx.meeting.setBudget({ minutes: 2 }, 'human');
  ctx.meeting.sweep({ t: Date.now() + 130_000 });
  await until(() => events('TIME', (e) => e.data?.asked === true).length >= 2);
  ctx.bus.emit('voice', 'SAY', "We're at time. Wrap up now, or take ten more minutes?", { data: { text: "We're at time. Wrap up now, or take ten more minutes?" } });
  const said = await until(() => events('TIME', (e) => e.data?.said === true).at(-1));
  assert.equal(said.data.spoken, true);
  await sleep(400);
  assert.equal(events('TIME', (e) => e.data?.swallowed).length, 1, 'the said one is not also swallowed');
});

test('B189: a line capped at about 20 s brings the chat, which holds the whole answer, on screen', async () => {
  ctx.floor = null;
  await ctx.view.change({ close: 'panel' }, 'human', { human: true });
  assert.equal(ctx.view.get().layout.panel, 'hidden');
  const LONG = Array.from({ length: 14 }, (_, i) => `This is sentence number ${i + 1} of a long explanation that keeps going for a while.`).join(' ');
  F.markAddressed(ctx, 'alpha'); // (S18, B267: the director's long line is split, not capped: the cap is an agent's)
  const r = await doAction(ctx, 'room.say', { text: LONG }, { by: 'alpha', channel: 'room' });
  assert.equal(r.capped, true, JSON.stringify(r));
  const v = ctx.view.get();
  const shown = v.layout.panel !== 'hidden' && v.panel.tab === 'chat';
  const offered = events('LAYOUT', (e) => /proposed/.test(e.text) && e.data?.proposal).length > 0;
  assert.ok(shown || offered, 'the chat is on screen, or offered when he just moved the view');
  assert.ok(ctx.chatList().some((m) => m.text === LONG), 'the whole answer is in the chat');
});

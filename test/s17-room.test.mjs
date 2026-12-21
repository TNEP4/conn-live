// S17 (17 Dec, Test 5: Gemini Conn and new agent voices): the orchestration rows B234 to B250. Timings, words and turns
// are Test 5's own (events.jsonl and feed.log of 2026-12-17-test-5).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { room } from './fixtures/scheduler-room.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s17-')));
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const T = await import('../app/src/lib/voice/turn.ts');
const H = await import('../app/src/lib/voice/handover.ts');
const S = await import('../app/src/lib/voice/scheduler.ts');
const F = await import('../server/floor.mjs');
const TK = await import('../server/tasks.mjs');
const HL = await import('../server/held-lines.mjs');
const A = await import('../server/attachments.mjs');
const D = await import('../server/directives.mjs');
const { createDetector } = await import('../server/diagnose.mjs');
const { refusal } = await import('../server/agenda-keeper.mjs');
const { measure } = await import('../scripts/barge-replay.mjs');

// ---------- B235: agents stop on barge-in like Conn, about 0.5 s ----------
/** a turn keeper with a steady voice in the level from t = 0: when it cut the agent */
function keeperCut({ near = true, heard = '', kind = 'clip', strong = true, ms = 3000, tuning } = {}) {
  let now = 0; let cutAt = null;
  const k = new T.TurnKeeper(
    { now: () => now, listening: () => true, captions: () => true, heard: () => ({ text: now > 300 ? heard : '', lastWordAt: heard && now > 300 ? 300 : 0, finished: false }), voiceAt: () => now, strongAt: () => (strong ? now : null), clear: () => true, nearMic: () => near, names: () => ['Claude', 'Codex'], patienceMs: () => 800 },
    { finish() {}, take() {}, cut: () => { if (cutAt === null) cutAt = now; }, judged() {} }, tuning);
  k.started('t', { kind, line: () => 'Here is what I measured: Conn stopped one point two seconds after you started.', playing: () => cutAt === null, ducked: true });
  for (now = 50; now <= ms && cutAt === null; now += 50) k.look();
  return cutAt;
}

test('B235 (13:47:48, 13:48:24): a ducked clip or Conn\'s voice is cut by a 400 ms run of strong voice, not by the captions\' words', () => {
  assert.equal(H.HANDOVER.bargeRunMs, 400);
  const clip = keeperCut();
  assert.ok(clip >= 400 && clip <= 450, `clip cut at ${clip} ms (was 1555 and 1811 ms in Test 5, by words)`);
  const voice = keeperCut({ kind: 'voice' });
  assert.ok(voice >= 400 && voice <= 450, `Conn cut at ${voice} ms (was 1241 ms)`);
  assert.equal(clip, voice, 'the same timer for Conn and the agents');
});

test('B235 keeps B173\'s protection: a laptop mic (echo), a weak sound, a "yeah" along with the agent do not cut on the run', () => {
  assert.ok(keeperCut({ near: false }) >= T.HOST_SILENT_MS, 'far mic: the old captioned fallback (the echo\'s words show first)');
  assert.ok(keeperCut({ strong: false }) >= T.HOST_SILENT_MS, 'a voice that never stands 10 dB over the floor: no run');
  assert.equal(keeperCut({ heard: 'Yeah.', ms: 1000 }), null, 'a "yeah" in the captions does not cut it');
  assert.ok(keeperCut({ tuning: { ...H.HANDOVER, bargeRunMs: 0 } }) >= T.HOST_SILENT_MS, 'off: as before');
});

test('B235: the level\'s strong voice needs 10 dB over the floor and -50 dBFS', () => {
  const l = new H.VoiceLevel();
  for (let i = 0; i < 40; i++) l.push(-70, i * 50);
  for (let i = 40; i < 45; i++) l.push(-55, i * 50); // a voice over this floor, but quiet
  assert.ok(l.at > 0); assert.equal(l.strongAt, 0);
  for (let i = 45; i < 50; i++) l.push(-30, i * 50);
  assert.equal(l.strongAt, 49 * 50);
});

test('B235: the scheduler cuts an agent\'s clip at once (no fade) on a near mic, about 0.45 s after his sound', async () => {
  const x = room();
  S.setNearMic(true);
  try {
    x.r.db = -70; await x.pass(2000);
    // S21 B298: a presentation step (a walkthrough's own line); a clip that is no step is also held at 250 ms
    await x.clip('/audio/say-measured.mp3', 'Here is what I measured: Conn stopped one point two seconds after you started, and I took one point eight.', 'director', { step: true });
    await x.clipStarts();
    x.r.db = -25; x.start('n1'); const t0 = Date.now();
    await x.pass(T.HOST_SILENT_MS);
    const cut = x.fates.find((f) => f.status === 'cut');
    assert.ok(cut, 'cut');
    const zero = x.r.ducks.find((d) => d.g === 0 && d.at >= t0);
    assert.ok(zero && zero.s === 0 && zero.at - t0 <= 500, JSON.stringify(zero && { at: zero.at - t0, s: zero.s }));
    assert.ok(x.r.clipEl.pausedAt - t0 <= 500, 'paused in the same breath');
    const rep = x.reports.find((e) => e.type === 'conn.duck' && e.state === 'cut');
    assert.equal(rep.fade_ms, 0); assert.ok(rep.run_ms >= 400, 'the run is reported (the next test can measure it)');
  } finally {
    S.setNearMic(false);
    // the fixture mocks the clock: the tests after this one need the real one back
    mock.timers.reset();
    Object.defineProperty(performance, 'now', { value: () => Date.now(), configurable: true });
  }
});

test('B235: before and after on Test 5\'s own barges (scripts/barge-replay.mjs)', () => {
  const ts = (s) => `2026-12-17T${s}Z`;
  const ev = [];
  const barge = (start, item, cutMs, words, clipEnd) => {
    ev.push({ ts: ts(`12:${start}`), src: 'director', tag: 'CLIP', text: 'started', data: { url: `/a/${item}.mp3`, status: 'started', text: 'Psalm twenty-three, the Lord is my shepherd.' } });
    const s0 = Date.parse(ts(`12:${start}`)) + 500;
    const at = (ms) => new Date(s0 + ms).toISOString();
    ev.push({ ts: at(0), src: 'human', tag: 'VAD', text: 'speech started', data: { item_id: item } });
    ev.push({ ts: at(80), src: 'voice', tag: 'RT', text: 'ducked', data: { duck: 'on', item_id: item, who: 'director' } });
    if (cutMs) {
      ev.push({ ts: at(cutMs), src: 'human', tag: 'RT', text: `the agent speaking is cut by: "${words}"` });
      ev.push({ ts: at(cutMs), src: 'voice', tag: 'RT', text: 'cut', data: { duck: 'cut', item_id: item, after_ms: cutMs, why: 'words', who: 'director', fade_ms: 120 } });
      ev.push({ ts: at(cutMs), src: 'director', tag: 'CLIP', text: 'cut', data: { url: `/a/${item}.mp3`, status: 'cut' } });
    } else ev.push({ ts: at(clipEnd), src: 'director', tag: 'CLIP', text: 'played', data: { url: `/a/${item}.mp3`, status: 'played' } });
    ev.push({ ts: at(3000), src: 'human', tag: 'VAD', text: 'speech stopped', data: { item_id: item } });
    ev.push({ ts: at(3300), src: 'human', tag: 'STT', text: words, data: { item_id: item, text: `${words} and more.` } });
  };
  barge('47:40.000', 'i1', 1555, 'So this is very');
  barge('48:20.000', 'i2', 1811, 'Okay, and now I');
  barge('03:20.000', 'i3', 0, 'That would be part', 1780);
  const m = measure(ev);
  assert.equal(m.before.over_bar, 3); assert.equal(m.before.longest_ms, 1931);
  assert.equal(m.after.over_bar, 0); assert.ok(m.after.longest_ms <= 450, JSON.stringify(m.after));
});

// ---------- B244: a name used as an object is not an address ----------
const ROSTER = { config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' }, { id: 'director', kind: 'agent', name: 'Claude', mode: 'director' }, { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', voice: 'auto' }, { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', voice: 'auto' }] }, directorId: 'director' };
test('B244 (13:56:12, 13:58:14): "Codex could be bigger" and "Codex used to put the agenda" address nobody; vocatives and asks still do', () => {
  const codex = { name: 'Codex' };
  const no = ['And Codex could be bigger as well. So try to figure out how we can optically align the logos being used.',
    'Now, I want you to even pull the whiteboard for me. It is too simple, but Codex used to put some like the agenda or whatnot.',
    'Codex should be faster.', "Codex's page is nice.", 'could Codex be any slower'];
  const yes = ['Codex, go ahead.', 'Can Codex draw the board?', 'Thanks, Codex.', 'Hey Codex what do you think', 'Codex please show the list', 'I want Codex to draw it',
    'Codex should draw the diagram', 'Ask Codex to check it.', "Let's take ten more minutes: Codex, go ahead.", 'Sweet. Maybe can Codex use the whiteboard to just list the things we need to test?', 'What does Codex think?'];
  for (const t of no) assert.equal(F.addressesAgent(codex, t), false, t);
  for (const t of yes) assert.equal(F.addressesAgent(codex, t), true, t);
  assert.equal(TK.requestOf(ROSTER, no[0]), null, 'no task for Codex (t12)');
  assert.equal(TK.requestOf(ROSTER, 'Codex should be faster.'), null);
  assert.equal(TK.requestOf(ROSTER, 'And Codex could draw it too.')?.to, 'codex', 'a modal with a verb is still an ask');
});

// ---------- B243: a held line is re-checked ----------
test('B243 (13:53:07 to 13:53:21): a line held over 4 s is re-checked against what was said since: kept, dropped or rewritten, and logged', async () => {
  const emitted = []; const t0 = Date.parse('2026-12-17T12:53:07Z');
  const recent = [
    { ts: new Date(t0 + 200).toISOString(), src: 'codex', tag: 'CLIP', text: 'started', data: { status: 'started', text: 'I love that moment in a clean code review when I can see exactly why the bug happened.' } },
  ];
  const ctx = { humanId: 'human', names: { human: 'Nic' }, nameOf: (id) => ({ director: 'Claude', codex: 'Codex', human: 'Nic' }[id] || id), config: {}, bus: { recent, emit: (src, tag, text, o) => emitted.push({ src, tag, text, data: o?.data }) } };
  const line = 'So I just sent it a new task, and it should speak in about ten seconds.';
  assert.equal((await HL.recheckHeld(ctx, 'director', line, t0, { now: t0 + 3000 })).by, 'none', 'held under 4 s: no check');
  ctx.heldJudge = async (input) => { assert.match(input.said.map((s) => s.text).join(' '), /clean code review/); return { action: 'drop', text: '', why: 'Codex already spoke' }; };
  let r = await HL.recheckHeld(ctx, 'director', line, t0, { now: t0 + 12_000 });
  assert.equal(r.action, 'drop');
  assert.match(emitted.at(-1).text, /Claude's line, held 12\.0 s, re-checked: dropped \(model: Codex already spoke\).*\(B243\)/);
  ctx.heldJudge = async () => ({ action: 'rewrite', text: 'Codex just spoke.', why: 'shorter' });
  r = await HL.recheckHeld(ctx, 'director', line, t0, { now: t0 + 12_000 });
  assert.deepEqual([r.action, r.text], ['rewrite', 'Codex just spoke.']);
  ctx.heldJudge = () => new Promise(() => {}); ctx.heldJudgeMs = 50;
  r = await HL.recheckHeld(ctx, 'director', line, t0, { now: t0 + 12_000 });
  assert.deepEqual([r.action, r.by], ['keep', 'timeout'], 'a slow model keeps the line');
  // the rules, before any model
  recent.push({ ts: new Date(t0 + 900).toISOString(), src: 'human', tag: 'STT', text: 'never mind', data: { text: 'Never mind, skip it.' } });
  r = await HL.recheckHeld(ctx, 'director', line, t0, { now: t0 + 12_000 });
  assert.deepEqual([r.action, r.by], ['drop', 'rule']);
});

// ---------- B248: image questions against private threads ----------
test('B248 (img8, 13:47:22): the image dedupe reads the private threads too; the room chat alone stays as it was', () => {
  const chat = [{ who: 'human', text: 'Can we make the thinking state one line high?', private: true, thread: 'pt-claude' }, { who: 'director', text: 'Yes: one line, three dots.', private: true, thread: 'pt-claude' }];
  assert.ok(!A.chatQuestions(chat).includes('Can we make the thinking state one line high?'));
  assert.ok(A.chatQuestions(chat, { threads: true }).includes('Can we make the thinking state one line high?'));
});

// ---------- B249: quieter agenda-early flags, the keeper in order ----------
test('B249 (Test 5: 6 agenda-early hits): the director\'s end-of-call sweep and repeats are not flagged; the keeper closes in order', () => {
  const det = createDetector({ human: 'human', host: 'voice', seed: [1, 2, 3, 4].map((id) => ({ id, status: 'next', text: `Item ${id}` })) });
  const items = (s) => s.map((st, i) => ({ id: i + 1, status: st, text: `Item ${i + 1}` }));
  const ag = (src, via, it, list) => det.push({ ts: '2026-12-17T12:48:49Z', src, tag: 'AGENDA', text: '', data: { via, item: { id: it, status: list[it - 1] }, items: items(list) } });
  const hits = [];
  const run = (...a) => hits.push(...(ag(...a) || []));
  run('system', 'keeper', 2, ['next', 'now', 'next', 'next']);
  run('system', 'keeper', 2, ['next', 'done', 'next', 'next']); // 1 never started: flagged once
  run('system', 'keeper', 3, ['next', 'done', 'now', 'next']);
  run('system', 'keeper', 3, ['next', 'done', 'done', 'next']); // 1 again: not flagged again
  run('director', null, 1, ['done', 'done', 'done', 'next']); // the end sweep
  run('director', null, 4, ['done', 'done', 'done', 'done']);
  const early = hits.filter((h) => h.code === 'agenda-early');
  assert.equal(early.length, 1, JSON.stringify(early.map((h) => h.text)));
  const agenda = items(['next', 'now', 'next', 'next']);
  assert.match(refusal({ op: 'close', item: 2, outcome: 'Voices tested' }, { agenda, been: new Set([2]), started: new Set([2]) }), /out of order: 1 never started/, 'the keeper put 2 on itself (12:48:15)');
  assert.equal(refusal({ op: 'close', item: 2, outcome: 'Voices tested', asked: true }, { agenda, been: new Set([2]), started: new Set([2]) }), null, 'asked: his to close');
  assert.equal(refusal({ op: 'close', item: 2, outcome: 'Voices tested' }, { agenda, been: new Set([2]), started: new Set() }), null, 'put on by the room: closed as before');
});

// ---------- B240: the time nudge waits for his answer ----------
test('B240 (13:51:47 to 13:51:58): the time nudge never lands on top of his direct ask; it waits, then is said once', async () => {
  const { createMeeting } = await import('../server/meeting.mjs');
  let t = Date.parse('2026-12-17T12:41:00Z');
  const injects = []; const events = [];
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }], meeting: { budget_min: 10, nudges: true }, title: 'Test 5' },
    names: { human: 'Nic', voice: 'Conn' }, humanId: 'human', state: { status: 'active' }, saveState() {}, now: () => t, live: () => true, nameOf: (id) => id,
    bus: { emit: (src, tag, text, o) => events.push({ tag, text, data: o?.data }), push() {}, onEmit() {} },
    inject: (item, respond) => injects.push({ text: item.content?.[0]?.text ?? item, respond }), sysItem: (x) => ({ content: [{ text: x }] }),
    memory: { refresh() {} }, artifacts: { list: () => [], write: async () => ({}), find: () => ({ version: 1 }) },
    agenda: { list: () => [], find: () => null },
  };
  ctx.meeting = createMeeting(ctx);
  ctx.state.started_at = new Date(t).toISOString();
  t += 10 * 60_000 + 1000;
  ctx.lastHuman = { text: 'All right, what about Codex now?', at: Date.now() };
  ctx.meeting.sweep();
  assert.equal(injects.filter((i) => i.respond === 'when_idle').length, 0, 'not while his ask waits for its answer');
  ctx.lastHuman.at = Date.now() - 11_000;
  ctx.meeting.sweep();
  const said = injects.filter((i) => i.respond === 'when_idle');
  assert.equal(said.length, 1); assert.match(said[0].text, /Do not repeat the time/);
  ctx.meeting.sweep(); t += 60_000; ctx.meeting.sweep();
  assert.equal(injects.filter((i) => i.respond === 'when_idle').length, 1, 'once');
});

// ---------- the server: B234, B236, B237, B238, B239, B242, B245, B246, B247 ----------
test('S17 server: views, voices, the room block artifact, dedupe, acks, refusals, cancel, a stale replay', async () => {
  const { startServer } = await import('../server/index.mjs');
  const { doAction, closeGuard, idleJobAddressed } = await import('../server/actions.mjs');
  const dir = path.join(TMP, 'room');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), 'S17 room.');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S17 room', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
    { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex' },
    { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', attached: true },
    { id: 'mute', kind: 'agent', name: 'Muted', mode: 'job', runtime: 'claude-code', voice: 'none' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 5130 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  const ctx = srv.ctx;
  await ctx.markStarted();
  ctx.sayHoldGraceMs = 50;
  const DIRECTOR = { channel: 'cli' }; const VOICE = { channel: 'voice' }; const HUMAN = { channel: 'app' };
  const p = (id) => ctx.config.participants.find((x) => x.id === id);
  try {
    // B236 (13:49:25): Alpha and Codex had no voice field: every speaking agent is cast one; "none" keeps one chat-only
    assert.equal(p('alpha').voice, 'auto'); assert.equal(p('codex').voice, 'auto');
    assert.ok(F.canHoldFloor(ctx, p('alpha')));
    assert.equal(p('mute').voice, undefined); assert.equal(p('mute').speak_aloud, false);
    assert.equal(F.canHoldFloor(ctx, p('mute')), false);

    // B239: a task the director makes gets the "On it." too (13:45:13); B238: the same ask from Conn and the director is one task (13:44:35)
    const acks = []; ctx.acks = { acknowledge: (t, turn) => acks.push([t.id, turn]), warm: async () => {}, stop() {} };
    ctx.lastHuman = { text: 'Sweet. Maybe can Alpha use the whiteboard to just list the things we need to test using the agenda?', at: Date.now(), ref: 'stt:i1' };
    const r1 = await doAction(ctx, 'task.create', { to: 'alpha', ask: 'Use the whiteboard to list the things we need to test using the agenda.' }, VOICE);
    const r2 = await doAction(ctx, 'task.create', { to: 'alpha', ask: 'Nic asks: put the list of things we need to test today on the whiteboard, from the agenda: Speed, Agent voices, Barge-in, Wrap.' }, DIRECTOR);
    assert.equal(r2.task.id, r1.task.id, 'not sent again'); assert.equal(r2.deduped, true);
    assert.ok(acks.some(([id, turn]) => id === r1.task.id && turn === `task:${r1.task.id}`), JSON.stringify(acks));
    const other = await doAction(ctx, 'task.create', { to: 'alpha', ask: 'Draft the release notes for the voice casting.' }, DIRECTOR);
    assert.notEqual(other.task.id, r1.task.id, 'a different ask is its own task');
    assert.ok(acks.some(([id]) => id === other.task.id), 'the director\'s own task is acknowledged');

    // B245: the human and the director cancel; an agent cannot
    await assert.rejects(doAction(ctx, 'task.cancel', { id: other.task.id }, { channel: 'cli', by: 'codex' }), /only the human or the director/);
    const c = await doAction(ctx, 'task.cancel', { id: other.task.id, reason: 'sent by mistake' }, HUMAN);
    assert.equal(c.task.status, 'cancelled');
    assert.equal((await doAction(ctx, 'task.cancel', { id: other.task.id }, DIRECTOR)).note, `${other.task.id} is already cancelled: nothing to cancel`);

    // B242 (13:52:28): the director's "Codex, go ahead." with no task for Codex is refused, with the fix
    const say = await doAction(ctx, 'room.say', { text: "You are right. Let's take ten more minutes: Codex, go ahead." }, DIRECTOR);
    assert.equal(say.refused, true); assert.match(say.note, /task\.create to "codex"/);
    assert.equal(idleJobAddressed(ctx, 'Codex is on it, it should speak soon.'), null);

    // B247 (13:59:29): Conn replays "Now let's listen Alpha and then Codex" 9.5 min after he said it: refused
    const old = Date.now() - 9.5 * 60_000;
    ctx.bus.recent.push({ seq: 1e6, ts: new Date(old).toISOString(), src: 'human', tag: 'STT', text: "Now let's listen Alpha and then Codex. I want to hear the voices.", data: { text: "Now let's listen Alpha and then Codex. I want to hear the voices." } });
    ctx.bus.recent.push({ seq: 1e6 + 1, ts: new Date().toISOString(), src: 'human', tag: 'STT', text: 'What is the live interview playbook in my vault?', data: { text: 'Yeah, that is fair. What is the live interview playbook in my vault?' } });
    await assert.rejects(doAction(ctx, 'task.create', { ask: "Now let's listen Alpha and then Codex. I want to hear the voices." }, VOICE), /said that 10 min ago|said that 9 min ago|not his ask now/);
    const fresh = await doAction(ctx, 'task.create', { ask: 'What is the live interview playbook in my vault?' }, VOICE);
    assert.ok(fresh.task, 'his last ask goes through');

    // B246 (13:49:36): Conn closes the wrap with an invented decision, confirmed, Nic silent: refused
    const w = await ctx.agenda.addItems({ items: ['Speed', 'Wrap: voices, speed, keep or change'] }, 'human').catch(() => null);
    const wrap = ctx.agenda.list().find((x) => /Wrap/.test(x.text));
    ctx.humanTurns = []; ctx.lastHuman = null;
    let g = closeGuard(ctx, { item: wrap.id, decision: 'Keep agent voices and speeds as tested', confirmed: true });
    assert.equal(g.refused, true); assert.match(g.note, /has said nothing/);
    ctx.humanTurns = [{ text: 'I love the voices. Keep Elio for Claude and make Codex faster.', at: Date.now() }];
    g = closeGuard(ctx, { item: wrap.id, decision: 'Switch every agent to ElevenLabs next week', confirmed: true });
    assert.equal(g.refused, true); assert.match(g.note, /not what Nic said/);
    g = closeGuard(ctx, { item: wrap.id, decision: 'Keep Elio for Claude and make Codex faster', confirmed: true });
    assert.equal(g.refused, undefined); assert.equal(g.args.confirmed, undefined, 'read back first: his yes confirms it');
    // review P1: the yes must follow the read-back of THIS item, and one yes confirms one item
    ctx.lastHuman = { text: 'Yeah, can you show the demo?', at: Date.now() };
    assert.equal(closeGuard(ctx, { item: wrap.id, confirmed: true }).refused, true, 'a yes before any read-back confirms nothing');
    ctx.readBacks = new Map([[String(wrap.id), { at: Date.now() }], ['1', { at: Date.now() }]]);
    await new Promise((r) => setTimeout(r, 3));
    ctx.lastHuman = { text: 'Yes, that works.', at: Date.now() };
    assert.equal(closeGuard(ctx, { item: wrap.id, confirmed: true }).args.confirmed, true);
    assert.equal(closeGuard(ctx, { item: 1, confirmed: true }).refused, true, 'the same yes does not confirm another item');
    // review P2: next steps and a parked decision are grounded too; only a bare park is exempt
    g = closeGuard(ctx, { item: wrap.id, next_steps: [{ step: 'Hire 50 people', owner: 'Nic' }] });
    assert.equal(g.refused, true, 'next steps nobody said');
    g = closeGuard(ctx, { item: wrap.id, park: true, decision: 'Move to ElevenLabs for everyone' });
    assert.equal(g.refused, true, 'a parked decision nobody said');
    assert.equal(closeGuard(ctx, { item: wrap.id, park: true }).refused, undefined, 'a bare park');
    void w;

    // B234 (13:43:26 to 13:43:39): he moved the view by hand, then asked aloud: Conn's change applies, not a proposal
    ctx.view.moved();
    ctx.turns.speechStoppedAt = 0; ctx.lastHuman = null;
    let v = await doAction(ctx, 'view.focus', { target: 'telemetry' }, VOICE);
    assert.equal(v.applied, false, 'unsolicited, right after his move: a proposal');
    assert.match(v.note, /NOT done: never say "done"/);
    await new Promise((r) => setTimeout(r, 5));
    ctx.turns.speechStoppedAt = Date.now(); // his turn ended after his move, its words not in yet
    v = await doAction(ctx, 'view.focus', { target: 'chat' }, VOICE);
    assert.notEqual(v.applied, false, 'answering his words: applied');
    // review P2: once his words are known and ask nothing of the screen (or say no), the guard holds again
    ctx.view.moved(); await new Promise((r) => setTimeout(r, 5));
    ctx.turns.speechStoppedAt = Date.now(); ctx.lastHuman = { text: 'Do not open the telemetry tab.', at: Date.now() + 1 };
    v = await doAction(ctx, 'view.focus', { target: 'telemetry' }, VOICE);
    assert.equal(v.applied, false, 'his words are in, and they ask nothing: the guard holds');
    // review P1: a proposal made for one turn applies when that turn's words ask to see it; another turn's never does
    ctx.view.moved(); ctx.turns.speechStoppedAt = 0; ctx.lastHuman = null;
    ctx.turns.latest = 'item_old';
    const oldP = await doAction(ctx, 'view.focus', { target: 'settings' }, VOICE);
    ctx.turns.latest = 'item_t1';
    v = await doAction(ctx, 'view.focus', { target: 'telemetry' }, VOICE);
    assert.equal(v.applied, false);
    ctx.lastHuman = { text: 'Conn, open the telemetry usage tab.', at: Date.now() + 1 };
    assert.deepEqual(await ctx.view.applyAsked('voice', 'item_t1'), [v.proposal.id]);
    assert.equal(ctx.view.get().panel.tab, 'telemetry');
    assert.ok(ctx.view.proposals().some((p) => p.id === oldP.proposal.id), 'the earlier turn\'s proposal is not applied');
    assert.deepEqual(await ctx.view.applyAsked('voice', 'item_nope'), []);

    // B237: a job's room block writes the whiteboard, conflict-safe on base_version
    const board = JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'a', type: 'rectangle', x: 0, y: 0, width: 100, height: 40 }] });
    const parsed = D.parseDirectives(`Here it is.\n\n\`\`\`room\n${JSON.stringify({ artifact: { name: 'board.excalidraw', content: board, base_version: 0, open: true }, say: 'It is on the board.' })}\n\`\`\``);
    assert.deepEqual(parsed.problems, []); assert.equal(parsed.directives.artifact.name, 'board.excalidraw');
    const out = await D.playDirectives(ctx, 'codex', { ...parsed.directives, plan: [] }, { floor: false });
    assert.equal(out.written, 'board.excalidraw');
    assert.equal(ctx.artifacts.find('board.excalidraw').version, 1);
    const stale = await D.playDirectives(ctx, 'codex', { plan: [], release: false, artifact: { name: 'board.excalidraw', content: board, base_version: 0 } });
    assert.equal(stale.written, undefined, 'a stale base_version overwrites nothing');
    assert.ok(D.parseDirectives('```room\n{"artifact":{"name":"board.excalidraw","content":"not json"}}\n```').problems.some((x) => /not valid JSON/.test(x)));
  } finally { await srv.close(); }
});

// ---------- the review round (Codex, 17 Dec): 9 P1, 17 P2 ----------
test('S17 review: units (directive shape, address, held-line rules and overlap, the barge run, the keeper\'s replay)', async () => {
  // P1: a job never writes a .url tab through the room block
  assert.ok(D.parseDirectives('```room\n{"artifact":{"name":"evil.url","content":"https://example.com"}}\n```').problems.some((x) => /cannot be a \.url tab/.test(x)));
  // P2: "look up / into" is an ask; an unpunctuated "Codex what do you think?" is an address
  assert.equal(TK.requestOf(ROSTER, 'Can Codex look up the latest price?')?.to, 'codex');
  assert.equal(TK.requestOf(ROSTER, 'Could Codex look into this?')?.to, 'codex');
  assert.equal(F.addressesAgent({ name: 'Codex' }, 'Codex what do you think?'), true);
  assert.equal(F.addressesAgent({ name: 'Codex' }, 'Codex could look better'), false);
  // P2: only a real call-off of this speaker's line drops it by rule; the rest goes to the judge
  const ctx = { config: { participants: ROSTER.config.participants }, names: { human: 'Nic' }, humanId: 'human' };
  const said = (t) => [{ who: 'Nic', text: t, human: true }];
  assert.equal(HL.heldRule('Here is the plan.', said('How do I stop a recording?'), 'codex', ctx), null);
  assert.equal(HL.heldRule('Here is the plan.', said("Don't stop."), 'codex', ctx), null);
  assert.equal(HL.heldRule('Here is the plan.', said('Codex, never mind.'), 'codex', ctx)?.action, 'drop');
  assert.equal(HL.heldRule('Here is the plan.', said('Codex, never mind.'), 'alpha', ctx), null, 'a call-off to another agent');
  // P2: a clip already playing when the line began to wait counts, matched to its end by url
  const t0 = Date.parse('2026-12-17T12:53:07Z'); const iso = (ms) => new Date(t0 + ms).toISOString();
  const hctx = { humanId: 'human', nameOf: (x) => x, bus: { recent: [
    { ts: iso(-3000), src: 'codex', tag: 'CLIP', text: 'started', data: { url: '/a/c.mp3', status: 'started', text: 'I love a clean code review.' } },
    { ts: iso(9000), src: 'codex', tag: 'CLIP', text: 'played', data: { url: '/a/c.mp3', status: 'played' } },
    { ts: iso(-9000), src: 'alpha', tag: 'CLIP', text: 'started', data: { url: '/a/a.mp3', status: 'started', text: 'Old line.' } },
    { ts: iso(-8000), src: 'alpha', tag: 'CLIP', text: 'played', data: { url: '/a/a.mp3', status: 'played' } }] } };
  assert.deepEqual(HL.saidSince(hctx, t0).map((x) => x.text), ['I love a clean code review.']);
  // P2: trailing silence never completes a run: 250 ms of strong voice, then quiet, does not cut at 400 ms
  let now = 0; let cut = null;
  const k = new T.TurnKeeper({ now: () => now, listening: () => true, captions: () => true, heard: () => ({ text: '', lastWordAt: 0, finished: false }), voiceAt: () => Math.min(now, 250), strongAt: () => Math.min(now, 250), clear: () => true, nearMic: () => true, names: () => [], patienceMs: () => 800 },
    { finish() {}, take() {}, cut: () => { cut ??= now; }, judged() {} });
  k.started('t', { kind: 'clip', line: () => 'A long line.', playing: () => cut === null, ducked: true });
  for (now = 50; now <= 450; now += 50) k.look();
  assert.equal(cut, null, 'a 250 ms run and 150 ms of silence is not a 400 ms run');
  // P2: the keeper's own starts are restored from the log after a restart (Test 5: it put item 2 on at 12:48:15)
  const { createAgendaKeeper } = await import('../server/agenda-keeper.mjs');
  const items = (s) => s.map((st, i) => ({ id: i + 1, status: st, text: `Item ${i + 1}` }));
  const kctx = { config: { participants: ROSTER.config.participants, meeting: {} }, humanId: 'human', names: { human: 'Nic' }, nameOf: (x) => x, agenda: { list: () => items(['next', 'now', 'next']), find: () => null },
    bus: { recent: [{ ts: iso(0), src: 'system', tag: 'AGENDA', text: '2 now', data: { via: 'keeper', item: { id: 2, status: 'now' }, items: items(['next', 'now', 'next']) } },
      { ts: iso(100), src: 'system', tag: 'AGENDA', text: '2 reworded', data: { via: 'keeper', item: { id: 2, status: 'now' }, items: items(['next', 'now', 'next']) } }], onEmit() {}, emit() {} } };
  const keeper = createAgendaKeeper(kctx, { brain: { model: 'fake', decide: async () => ({ op: 'none' }) } });
  assert.deepEqual(keeper.started(), [2]); keeper.stop();
});

test('S17 review: the server (artifact writes, dedupe context, confirmations, cancel, held lines, chat-only, replays)', async () => {
  const { startServer } = await import('../server/index.mjs');
  const { doAction, idleJobAddressed } = await import('../server/actions.mjs');
  const dir = path.join(TMP, 'review');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), 'S17 review room.');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S17 review', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
    { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex' },
    { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', attached: true },
    { id: 'mute', kind: 'agent', name: 'Muted', mode: 'job', runtime: 'claude-code', voice: 'none' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 5150 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  const ctx = srv.ctx;
  await ctx.markStarted();
  const DIRECTOR = { channel: 'cli' }; const VOICE = { channel: 'voice' }; const HUMAN = { channel: 'app' };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const chatHas = (re) => ctx.chatList().some((m) => re.test(m.text || ''));
  try {
    // P1: a board that exists is never replaced without base_version; a failed write stops the rest of the block and the
    // task says so (P2)
    const board = (n) => JSON.stringify({ type: 'excalidraw', version: 2, elements: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'rectangle', x: i * 10, y: 0, width: 10, height: 10 })) });
    await doAction(ctx, 'artifact.write', { name: 'board.excalidraw', content: board(1), base_version: 0 }, HUMAN);
    const tk = await doAction(ctx, 'task.create', { to: 'alpha', ask: 'Draw the request flow on the board.' }, DIRECTOR);
    const said0 = ctx.bus.recent.filter((e) => e.tag === 'VOICE' && e.src === 'alpha').length;
    const out = await D.playDirectives(ctx, 'alpha', { plan: [{ say: 'It is on the board now.' }], release: true, artifact: { name: 'board.excalidraw', content: board(3) } }, { answers: tk.task.id });
    assert.equal(out.failed, 'board.excalidraw'); assert.equal(ctx.artifacts.find('board.excalidraw').version, 1, 'the human\'s board stays');
    assert.equal(ctx.bus.recent.filter((e) => e.tag === 'VOICE' && e.src === 'alpha').length, said0, '"it is on the board" is not said');
    assert.equal(ctx.tasks.get(tk.task.id).write_failed, true);

    // P1: a similar ask on another doc is its own task; P2: an identical short ask is one task
    const a1 = await doAction(ctx, 'task.create', { to: 'alpha', ask: 'Check the launch plan for conflicts.', artifact: 'plan-a.md' }, DIRECTOR);
    const a2 = await doAction(ctx, 'task.create', { to: 'alpha', ask: 'Check the launch plan for conflicts.', artifact: 'plan-b.md' }, DIRECTOR);
    assert.notEqual(a2.task.id, a1.task.id);
    ctx.lastHuman = { text: 'Check pricing.', at: Date.now(), ref: 'stt:p1' };
    const s1 = await doAction(ctx, 'task.create', { to: 'alpha', ask: 'Check pricing' }, VOICE);
    const s2 = await doAction(ctx, 'task.create', { to: 'alpha', ask: 'Check pricing.' }, DIRECTOR);
    assert.equal(s2.task.id, s1.task.id);

    // P1: a cancelled task's queued answer is discarded, never posted; P1: a director task's tagged line too; a late
    // room.say for it is refused
    F.giveFloor(ctx, 'director', { by: 'director' });
    const owedTask = await doAction(ctx, 'task.create', { to: 'alpha', ask: 'What does the pro plan cost per seat?' }, HUMAN);
    F.requestFloor(ctx, 'alpha', { line: 'The pro plan is nine dollars a seat.', answers: owedTask.task.id, task: owedTask.task.id });
    F.requestFloor(ctx, 'alpha', { line: 'The launch plan has two conflicts.', task: a1.task.id });
    await doAction(ctx, 'task.cancel', { id: owedTask.task.id }, HUMAN);
    await doAction(ctx, 'task.cancel', { id: a1.task.id }, DIRECTOR);
    assert.ok(!chatHas(/nine dollars a seat/), 'not posted to the chat');
    assert.ok(!(ctx.floorRequests || []).some((r) => r.who === 'alpha' && r.lines.length), 'nothing of alpha\'s left in line');
    const late = await doAction(ctx, 'room.say', { text: 'The launch plan has two conflicts.', task: a1.task.id }, { channel: 'cli', by: 'alpha' });
    assert.equal(late.refused, true); assert.ok(!chatHas(/two conflicts/));
    F.releaseFloor(ctx, 'test');

    // P2: cancelling a background task never takes the stick handed for another answer
    F.giveFloor(ctx, 'alpha', { by: 'voice', why: 'Nic asked Alpha' }); ctx.floor.task = s1.task.id;
    await doAction(ctx, 'task.cancel', { id: a2.task.id }, HUMAN);
    assert.equal(ctx.floor?.to, 'alpha', 'its own answer keeps the floor');
    F.releaseFloor(ctx, 'test');

    // P1: a line checked while held is not issued once Stop was pressed during the check
    const spoken = []; ctx.floorSpeak = async (who, text) => { spoken.push(text); return { ok: true }; };
    F.giveFloor(ctx, 'director', { by: 'director' });
    F.requestFloor(ctx, 'alpha', { line: 'An answer that waited.' });
    ctx.floorRequests.find((r) => r.who === 'alpha').lines[0].at = Date.now() - 6000;
    ctx.bus.emit('codex', 'CLIP', 'started', { data: { url: '/a/x.mp3', status: 'started', text: 'Codex said something meanwhile.' } });
    ctx.heldJudge = async () => { await sleep(80); return { action: 'keep', text: '', why: 'fine' }; };
    F.releaseFloor(ctx, 'done'); await sleep(5);
    F.stopSpeaking(ctx);
    await sleep(150);
    assert.deepEqual(spoken, [], 'Stop during the check: never issued');
    delete ctx.floorSpeak; delete ctx.heldJudge; F.releaseFloor(ctx, 'test');

    // P1: a chat-only agent never borrows the director's voice
    const m = await doAction(ctx, 'room.say', { text: 'I would say this aloud.' }, { channel: 'cli', by: 'mute' });
    assert.equal(m.spoken, false); assert.match(m.note, /chat-only/);

    // P2: a job agent with a live session here is not an idle job
    (ctx.agentSeen ??= new Map()).set('codex', Date.now());
    assert.equal(idleJobAddressed(ctx, 'Codex, go ahead.'), null);
    ctx.agentSeen.delete('codex');

    // P2: a replay of an ask answered since is refused, however recent
    ctx.bus.emit('human', 'STT', 'Check the release notes for voice casting.', { data: { text: 'Check the release notes for voice casting.' } });
    const rn = await doAction(ctx, 'task.create', { ask: 'Check the release notes for voice casting.' }, VOICE);
    await doAction(ctx, 'task.accept', { id: rn.task.id }, DIRECTOR).catch(() => {});
    await doAction(ctx, 'task.deliver', { id: rn.task.id, summary: 'They are fine.' }, DIRECTOR);
    await sleep(5);
    await assert.rejects(doAction(ctx, 'task.create', { ask: 'Check the release notes for voice casting.' }, VOICE), /already answered it/);

    // P2: an answer held behind another speaker is re-checked once it has the floor; dropped as stale, it closes no task
    ctx.heldRecheckMs = 20; ctx.heldJudge = async () => ({ action: 'drop', text: '', why: 'Codex already said it' });
    F.giveFloor(ctx, 'director', { by: 'director' });
    const play = D.playDirectives(ctx, 'alpha', { plan: [{ say: 'Codex should speak in about ten seconds.' }], release: true }, {});
    await sleep(60); F.releaseFloor(ctx, 'its line is done');
    const res = await play;
    assert.equal(res.dropped, true, JSON.stringify(res));
    // ... and a director line dropped after its hold leaves its task open
    const dt = await ctx.tasks.create({ to: 'director', ask: 'Tell me when Codex is ready.', addressedTurn: 'chat:c9' }, 'human'); // typed: its own task
    await doAction(ctx, 'task.accept', { id: dt.task.id }, DIRECTOR).catch(() => {});
    ctx.sayHoldGraceMs = 10; F.onHumanSpeech(ctx, true); setTimeout(() => F.onHumanSpeech(ctx, false), 40);
    const r = await doAction(ctx, 'room.say', { text: 'Codex should speak in about ten seconds.', task: dt.task.id }, DIRECTOR);
    assert.equal(r.dropped, true, JSON.stringify(r));
    assert.notEqual(ctx.tasks.get(dt.task.id).status, 'delivered', 'nobody heard it: the task stays open');
  } finally { await srv.close(); }
});

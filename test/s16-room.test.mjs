// S16 (17 Dec, Test 4: Gemini Conn): B223 an agent's clip stops as Conn does when the human barges in (ducked at once,
// faded to zero on words, a stop or a voice that goes on, back up when it was no speech), B219 a time nudge about an item
// that has closed is dropped, B222 the chat's name row sits close to its text, B225 room.end waits for the human's turn.
// The real scheduler with a mocked clock (test/fixtures/scheduler-room.mjs); the timings are Test 4's own
// (events.jsonl of 2026-12-17-test-4).
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { room } from './fixtures/scheduler-room.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// review P1: the runtime home is set before any server module loads (config.mjs reads it once): never the user's own
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s16-')));
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;
const T = await import('../app/src/lib/voice/turn.ts');
const S = await import('../app/src/lib/voice/scheduler.ts');

// ---------- B223: an agent's clip, barged in on ----------
// 11:16:55.136 Claude's clip started; 11:17:03.998 Nic's sound began; 11:17:06.117 the captions had "Okay, thank you,
// Claude." and the clip was cut, after 2.1 s at full volume (scorecard B124: Claude 1, 2.1 s). Conn, a minute before
// (11:16:37.714), was ducked 79 ms after his sound and cut on his words.
const CAESAR = 'Caesar was a brilliant general who broke the rules he was meant to protect. He crossed the Rubicon, won the civil war, and was killed by men who feared he would be king. His story is the classic warning.';
async function clipPlaying(x, who = 'director', opts = {}) {
  x.r.db = -70; await x.pass(2000); // the room's quiet first, so the level knows its floor (wedding-room.test.mjs)
  await x.clip('/audio/say-caesar.mp3', CAESAR, who, opts);
  await x.clipStarts();
  x.r.clipEl.currentTime = 8.86; // 11:17:03.998 is 8.86 s into it
}
/** from his first sound (t0): when the clip was ducked, when its fade to zero ended, when it was paused */
function timing(x, t0) {
  const duck = x.r.ducks.find((d) => d.g === S.DUCK_GAIN && d.at >= t0);
  const zero = x.r.ducks.find((d) => d.g === 0 && d.at >= t0);
  return { duck_ms: duck ? duck.at - t0 : null, silent_ms: zero ? zero.at - t0 + zero.s * 1000 : null, paused_ms: x.r.clipEl.pausedAt ? x.r.clipEl.pausedAt - t0 : null };
}
const cutFate = (x) => x.fates.find((f) => f.status === 'cut');

test('B223 (11:17:03.998, Test 4): Claude\'s clip is ducked at once on Nic\'s sound, then fades to zero on his words', async () => {
  const x = room();
  await clipPlaying(x);
  x.start('n1');
  const t0 = Date.now();
  await x.pass(50);
  assert.equal(x.r.clipEl.duck, S.DUCK_GAIN, 'ducked within one 50 ms look (was: full volume until the cut)');
  assert.ok(x.reports.some((e) => e.type === 'conn.duck' && e.state === 'on' && e.who === 'director'), 'logged, with the agent');
  // "Okay, thank you" goes along with the agent: no cut, still ducked
  await x.pass(850); x.words('Okay, thank you'); await x.pass(100);
  assert.equal(cutFate(x), undefined, 'not cut on "okay, thank you"');
  assert.equal(x.r.clipEl.duck, S.DUCK_GAIN);
  // 2.12 s: the words that cut it in the call
  await x.pass(1100); x.words('Okay, thank you, Claude.'); await x.pass(50);
  assert.ok(cutFate(x), 'cut on his words');
  // B235 (S17): no fade any more: cleared at once, as Conn's voice is, then the element back to full for the next clip
  assert.equal(S.CUT_FADE_MS, 0);
  assert.ok(x.r.ducks.some((d) => d.g === 0 && d.s === 0 && d.at >= t0), 'cleared at once');
  assert.notEqual(x.r.clipEl.pausedAt, null, 'paused in the same breath');
  await x.pass(150);
  const m = timing(x, t0);
  assert.ok(m.paused_ms >= m.silent_ms - 50 && m.paused_ms <= m.silent_ms + 50, JSON.stringify(m));
  assert.equal(x.r.clipEl.duck, 1, 'after the fade the element is back to full for the next clip');
  assert.ok(m.duck_ms <= 50 && m.silent_ms <= 2100 + 50 + S.CUT_FADE_MS + 10, JSON.stringify(m));
  assert.ok(x.reports.some((e) => e.type === 'conn.duck' && e.state === 'cut' && e.who === 'director' && e.fade_ms === S.CUT_FADE_MS));
});

test('B223: a voice with no words yet cuts a clip on Conn\'s timer (1.2 s, was 1.5 s); with no captions at all, 0.7 s (was 0.9 s)', async () => {
  // S21 B298: these are a presentation step's thresholds (a walkthrough's own line, `step`); a clip that is no step is
  // also held silent about 0.3 s into his voice, then cut by the same rules (test/s21-audio.test.mjs)
  const x = room();
  await clipPlaying(x, 'fable', { step: true });
  x.r.db = -25; // the mic's level says a voice
  x.start('v1'); const t0 = Date.now();
  await x.pass(T.HOST_SILENT_MS - 100);
  assert.equal(cutFate(x), undefined, 'not before the captions\' lag');
  await x.pass(150);
  assert.ok(cutFate(x), 'cut by a voice that goes on, as Conn is (HOST_SILENT_MS)');
  const m = timing(x, t0);
  assert.ok(m.silent_ms <= T.HOST_SILENT_MS + 50 + S.CUT_FADE_MS && m.silent_ms < T.SILENT_CAPTIONS_MS, JSON.stringify(m));
  // no live captions: the blind threshold Conn has
  const y = room();
  y.r.listening = false; y.r.connected = false;
  await clipPlaying(y, 'codex', { step: true });
  y.r.db = -25; y.start('b1'); const t1 = Date.now();
  await y.pass(T.HOST_BLIND_MS - 100);
  assert.equal(cutFate(y), undefined);
  await y.pass(150);
  assert.ok(cutFate(y), 'cut at HOST_BLIND_MS');
  assert.ok(timing(y, t1).silent_ms < T.BLIND_BARGE_MS + S.CUT_FADE_MS);
});

test('B223: "stop" over a clip fades it out within 100 ms of the word', async () => {
  const x = room();
  await clipPlaying(x, 'neon');
  x.start('s1'); const t0 = Date.now();
  await x.pass(850); x.words('Stop.'); const tw = Date.now(); await x.pass(50);
  assert.ok(cutFate(x));
  const m = timing(x, t0);
  assert.ok(m.silent_ms - (tw - t0) <= 50 + S.CUT_FADE_MS, JSON.stringify(m));
});

test('B223: a sound that is no speech (a cough, his "mm", the clip\'s own echo) lets the clip finish at full volume', async () => {
  const x = room();
  await clipPlaying(x);
  x.start('c1'); await x.pass(400);
  assert.equal(x.r.clipEl.duck, S.DUCK_GAIN);
  x.stop('c1');
  assert.deepEqual([x.r.ducks.at(-1).g, x.r.ducks.at(-1).s > 0], [1, true], 'his sound is over: back up (a short glide)');
  x.sched.hearFinal('c1', ''); await x.pass(1000);
  assert.equal(cutFate(x), undefined, 'never cut');
  assert.equal(x.r.clipEl.pausedAt, null);
  assert.ok(x.reports.some((e) => e.type === 'conn.duck' && e.state === 'off' && e.who === 'director'));
  // an echo of the line itself in the captions: ducked, never cut
  const y = room();
  await clipPlaying(y);
  y.start('e1'); await y.pass(900);
  y.words('won the civil war, and was killed by'); await y.pass(600); // the clip's words around 8.9 s, misheard back
  assert.equal(cutFate(y), undefined, 'its own words came back: not a cut');
  y.stop('e1'); y.sched.hearFinal('e1', 'won the civil war, and was killed by'); await y.pass(500);
  assert.equal(y.r.clipEl.duck, 1);
});

test('B223: Stop fades the clip too; a clip that starts while the last one still fades plays undimmed and is not paused', async () => {
  const x = room();
  await clipPlaying(x);
  x.sched.interrupt('stop'); // the dock's Stop
  assert.equal(cutFate(x)?.status, 'cut');
  assert.ok(x.r.ducks.some((d) => d.g === 0 && d.s === 0), 'cleared at once (B235: no fade)');
  assert.notEqual(x.r.clipEl.pausedAt, null, 'paused at once');
  x.r.clipEl.pausedAt = null;
  // the next line, at once
  await x.clip('/audio/say-next.mp3', 'Napoleon next.', 'fable'); await x.clipStarts();
  assert.equal(x.r.clipEl.src, '/audio/say-next.mp3');
  assert.equal(x.r.clipEl.duck, 1, 'the new line plays at full volume');
  await x.pass(300);
  assert.equal(x.r.clipEl.pausedAt, null, 'the old fade did not pause the new line');
  assert.ok(!x.fates.some((f) => f.url === '/audio/say-next.mp3' && f.status !== 'started'), JSON.stringify(x.fates));
});

test('B223: the turn keeper cuts a ducked clip on the host\'s thresholds; an unducked one keeps B124\'s', () => {
  const run = (ducked) => {
    let now = 0; let cutAt = null;
    const k = new T.TurnKeeper(
      { now: () => now, listening: () => false, captions: () => false, heard: () => ({ text: '', lastWordAt: 0, finished: false }), voiceAt: () => now, clear: () => true, names: () => ['Claude'], patienceMs: () => 800 },
      { finish() {}, take() {}, cut: () => { cutAt = now; }, judged() {} });
    k.started('t', { kind: 'clip', line: () => '', playing: () => cutAt === null, ...(ducked ? { ducked: true } : {}) });
    for (now = 50; now <= 2000 && cutAt === null; now += 50) k.look();
    return cutAt;
  };
  assert.equal(run(true), T.HOST_BLIND_MS);
  assert.equal(run(false), T.BLIND_BARGE_MS);
});

test('B223: Test 4\'s two clip barges replayed: loud over him 2.1 s and 1.7 s before, 50 ms now; silent at the cut plus the fade', async () => {
  // events.jsonl, 2026-12-17-test-4: VAD speech started, then "the agent speaking is cut by" with the captions' words
  const rows = [
    { start: '11:17:03.998', cut: '11:17:06.117', said: 'Okay, thank you, Claude.' },
    { start: '11:20:05.731', cut: '11:20:07.419', said: 'And maybe code' },
  ];
  const ms = (t) => { const [h, m, sec] = t.split(':'); return ((+h * 60 + +m) * 60 + +sec) * 1000; };
  const out = [];
  for (const row of rows) {
    const before = ms(row.cut) - ms(row.start); // full volume until the cut, then stopped at once
    const x = room();
    await clipPlaying(x);
    x.start(`r${out.length}`); const t0 = Date.now();
    await x.pass(Math.floor(before / 50) * 50); x.words(row.said); await x.pass(50); // his words reach the captions when they did
    await x.pass(200);
    const m = timing(x, t0);
    assert.ok(cutFate(x), row.start);
    assert.ok(m.duck_ms <= 50, `${row.start}: ducked in ${m.duck_ms} ms`);
    assert.ok(m.silent_ms <= before + 50 + S.CUT_FADE_MS, `${row.start}: silent at ${m.silent_ms} ms`);
    out.push({ at: row.start, before_full_ms: before, after_full_ms: m.duck_ms, after_silent_ms: m.silent_ms });
  }
  console.log('B223 Test 4 replay', JSON.stringify(out));
});

test('B223: the server logs a ducked clip by the agent\'s name', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server/realtime.mjs'), 'utf8');
  assert.match(src, /case 'conn\.duck': \{[^]*?ctx\.nameOf\(ev\.who \|\| vid\)/);
});

test('B223 review: a reset (disconnect, control moved) stops the clip now, not after a fade it then cancels', async () => {
  const x = room();
  await clipPlaying(x);
  x.sched.reset();
  assert.ok(x.r.clipEl.pausedAt !== null, 'paused at once');
  assert.equal(x.r.clipEl.duck, 1, 'and the next clip will play at full volume');
});

test('B223 review: a ducked clip stopped by something else (a tour moving on) keeps fading when his sound ends; the duck goes with the clip', async () => {
  const x = room();
  await clipPlaying(x, 'alpha');
  x.start('w1'); await x.pass(300);
  assert.equal(x.r.clipEl.duck, S.DUCK_GAIN);
  x.sched.cancelClipUrl('/audio/say-caesar.mp3'); // the walkthrough moved on
  const n = x.r.ducks.length;
  x.stop('w1'); // right after it (B235: cleared at once, no fade left to lift)
  assert.ok(!x.r.ducks.slice(n).some((d) => d.g === S.DUCK_GAIN || (d.g === 1 && d.s > 0)), 'his speech end lifts nothing: the cut clip does not come back up');
  await x.pass(200);
  assert.ok(x.r.clipEl.pausedAt !== null);
  x.sched.hearFinal('w1', ''); await x.pass(500);
  assert.ok(!x.reports.some((e) => e.type === 'conn.duck' && e.state === 'off' && !e.who), 'no report without its speaker');
});

// ---------- B219: a time nudge about an item that has closed ----------
const { createMeeting } = await import('../server/meeting.mjs');
const MIN = 60_000;
function meetingRoom({ thin = false } = {}) {
  let t = Date.parse('2026-12-17T12:13:00');
  const events = []; const injects = []; const pushes = []; const listeners = [];
  let agenda = ['Speed and voice', 'Actions: one spoken ask with three actions', 'Barge-in and echo', 'Room awareness', 'Wrap'].map((text, i) => ({ id: i + 1, text, status: 'next', outcome: '' }));
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }, { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }], meeting: { budget_min: 10, nudges: true }, title: 'Test 4' },
    names: { human: 'Nic', voice: 'Conn', director: 'Claude' }, humanId: 'human', directorId: 'director', hostThin: thin,
    state: { status: 'active' }, saveState() {}, now: () => t, live: () => true,
    nameOf: (id) => ({ human: 'Nic', voice: 'Conn', director: 'Claude' }[id] || id),
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data }; events.push(e); for (const f of listeners) f(e); }, push: (type, p) => pushes.push({ type, ...p }), onEmit: (f) => listeners.push(f) },
    inject: (item, respond) => injects.push({ text: item.content?.[0]?.text ?? item, respond }), sysItem: (x) => ({ content: [{ text: x }] }),
    memory: { refresh() {} }, artifacts: { list: () => [], write: async () => ({}), find: () => ({ version: 1 }) },
  };
  const find = (ref) => agenda.find((x) => x.id === Number(ref));
  ctx.agenda = {
    list: () => agenda.map((x) => ({ ...x })), find,
    setItem: async ({ item, status }) => {
      agenda = agenda.map((x) => (x.id === Number(item) ? { ...x, status } : status === 'now' && x.status === 'now' ? { ...x, status: 'next' } : x));
      ctx.meeting?.agendaChanged();
      return {};
    },
  };
  ctx.meeting = createMeeting(ctx);
  return { ctx, events, injects, pushes, tick: (ms) => { t += ms; }, start: () => { ctx.state.started_at = new Date(t).toISOString(); } };
}

test('B219 (12:15:55 to 12:16:02, Test 4): the over-time nudge for Actions is withdrawn when Conn closes Actions before saying it', async () => {
  const r = meetingRoom();
  r.start();
  await r.ctx.agenda.setItem({ item: 2, status: 'now' });
  r.tick(2 * MIN + 10_000);
  assert.equal(r.ctx.meeting.sweep(), 'over:2');
  const nudge = r.injects.at(-1);
  assert.equal(nudge.respond, 'when_idle');
  assert.match(nudge.text, /Keep digging or move on\?.*If 2\. Actions is no longer the current item by then, say nothing about its time\./s, 'the nudge carries its own condition');
  // 2.6 s later Conn closes Actions and opens item 3 (set_agenda_item): before its reply to that call
  r.tick(2600);
  await r.ctx.agenda.setItem({ item: 2, status: 'done' });
  const drop = r.injects.at(-1);
  assert.equal(drop.respond, 'no', 'context only: nobody is asked to speak');
  assert.match(drop.text, /^\[TIME\] \d\d:\d\d: 2\. Actions is closed, so the time note about it no longer applies\. Say nothing about its time\.$/);
  const t = r.events.filter((e) => e.tag === 'TIME').at(-1);
  assert.match(t.text, /dropped, 2\. Actions is closed \(B219\)/);
  assert.equal(t.data.stale, true);
  await r.ctx.agenda.setItem({ item: 3, status: 'now' });
  assert.equal(r.injects.filter((i) => /no longer applies/.test(i.text)).length, 1, 'once');
  // its 30 s "was it said" check does not report it as swallowed later
  assert.ok(!r.events.some((e) => e.tag === 'TIME' && /never said/.test(e.text)));
});

test('B219: a nudge still waiting for the floor is never delivered once its item closes; one already said is left alone', async () => {
  const r = meetingRoom();
  r.start();
  await r.ctx.agenda.setItem({ item: 2, status: 'now' });
  r.tick(2 * MIN + 10_000);
  r.ctx.floor = { to: 'director' }; // Claude holds the floor: the nudge waits
  assert.equal(r.ctx.meeting.sweep(), null);
  await r.ctx.agenda.setItem({ item: 3, status: 'now' }); // Actions stops being now
  r.ctx.floor = null;
  assert.equal(r.ctx.meeting.sweep(), null, 'dropped, not delivered');
  assert.ok(!r.injects.some((i) => /past the time/.test(i.text)));
  assert.match(r.events.filter((e) => e.tag === 'TIME').at(-1).text, /2\. Actions no longer the current item: its time note was dropped before it was said \(B219\)/);
  // still the current item: nothing withdrawn
  const y = meetingRoom();
  y.start();
  await y.ctx.agenda.setItem({ item: 1, status: 'now' });
  y.tick(2 * MIN + 10_000);
  assert.equal(y.ctx.meeting.sweep(), 'over:1');
  y.tick(1000);
  await y.ctx.agenda.setItem({ item: 4, status: 'next' }); // an unrelated change
  assert.ok(!y.injects.some((i) => /no longer applies/.test(i.text)));
});

const flushAll = async () => { for (let i = 0; i < 20; i += 1) await new Promise((res) => setImmediate(res)); };
test('B219 review: a thin host\'s nudge withdrawn while it renders is never issued, and its fate is reported once', async () => {
  const r = meetingRoom({ thin: true });
  let release; const rendered = new Promise((res) => { release = res; });
  const issued = [];
  r.ctx.hostSayFn = async (_ctx, text, { cancelled } = {}) => { await rendered; if (cancelled?.()) return { ok: true, spoken: false, withdrawn: true }; issued.push(text); return { ok: true, spoken: true, url: '/audio/nudge.mp3' }; };
  r.start();
  await r.ctx.agenda.setItem({ item: 2, status: 'now' });
  r.tick(2 * MIN + 10_000);
  assert.equal(r.ctx.meeting.sweep(), 'over:2');
  await flushAll();
  await r.ctx.agenda.setItem({ item: 2, status: 'done' }); // while the line renders
  release(); await flushAll();
  assert.deepEqual(issued, [], 'the stale line was never issued');
  const times = r.events.filter((e) => e.tag === 'TIME');
  assert.equal(times.filter((e) => e.data?.dropped).length, 1);
  assert.ok(!times.some((e) => /never said/.test(e.text)), 'not also reported as swallowed');
  // issued before the close: the close cancels its clip by url, once
  const y = meetingRoom({ thin: true });
  y.ctx.hostSayFn = async () => ({ ok: true, spoken: true, url: '/audio/nudge2.mp3' });
  y.start();
  await y.ctx.agenda.setItem({ item: 2, status: 'now' });
  y.tick(2 * MIN + 10_000);
  y.ctx.meeting.sweep(); await flushAll();
  await y.ctx.agenda.setItem({ item: 3, status: 'now' });
  assert.deepEqual(y.pushes.filter((p) => p.type === 'walkthrough').map((p) => p.cancel), ['/audio/nudge2.mp3']);
  await flushAll();
  assert.ok(!y.events.some((e) => e.tag === 'TIME' && /never said/.test(e.text)));
});

test('B219 review: a reply that only seemed to say the nudge and turns out unheard (PREEMPT) still withdraws it', async () => {
  const r = meetingRoom();
  r.start();
  await r.ctx.agenda.setItem({ item: 2, status: 'now' });
  r.tick(2 * MIN + 10_000);
  r.ctx.meeting.sweep();
  r.ctx.bus.emit('voice', 'SAY', "We've hit the time limit for actions. Keep digging or move on?", { data: { response_id: 'resp_9' } });
  await r.ctx.agenda.setItem({ item: 2, status: 'done' });
  assert.ok(!r.injects.some((i) => /no longer applies/.test(i.text)), 'a candidate: not yet');
  r.ctx.bus.emit('voice', 'PREEMPT', 'muted', { data: { response_id: 'resp_9' } });
  assert.equal(r.injects.filter((i) => /no longer applies/.test(i.text)).length, 1, 'nobody heard it: withdrawn now');
});

test('B219 review: past the 30 s report a nudge not said is still withdrawn when its item closes', async () => {
  const r = meetingRoom();
  r.start();
  await r.ctx.agenda.setItem({ item: 2, status: 'now' });
  r.tick(2 * MIN + 10_000);
  r.ctx.meeting.sweep();
  mock.timers.tick(31_000); // the B188 report: asked aloud, never said
  assert.ok(r.events.some((e) => e.tag === 'TIME' && /never said/.test(e.text)));
  await r.ctx.agenda.setItem({ item: 3, status: 'now' });
  assert.equal(r.injects.filter((i) => /no longer applies/.test(i.text)).length, 1, 'the request may still be pending: withdrawn');
});

// ---------- B222: the chat's name row and its text ----------
test('B222: the chat\'s name row sits right on its text: a 16 px row, no margin between them (shot s16-chat-gap.png)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'app/src/components/chat.tsx'), 'utf8');
  const body = src.slice(src.indexOf('function SpeakerMessage'), src.indexOf('function Actions'));
  assert.match(body, /className="flex items-baseline gap-2 text-\[13px\] leading-4"/, 'the name row is 16 px tall (was the 13 px text\'s 19.5 px)');
  const prose = /className="prose-chat ([^"]+)"/.exec(body)[1];
  assert.ok(!/\bmt-/.test(prose.split(' ')[0] + ' ' + prose.split(' ').slice(0, 3).join(' ')), 'no margin under the name row');
  assert.ok(!/className="mt-1 flex min-w-0 items-start/.test(body), 'nor above a said-aloud line');
  assert.ok(fs.existsSync(path.join(ROOT, 'app/design/scenes/s16-ui/01-chat-gap.tsx')), 'a design scene shows it');
  assert.match(fs.readFileSync(path.join(ROOT, 'app/design/boards/panels.json'), 'utf8'), /s16-ui\/01-chat-gap/, 'pinned beside the chat screens (review)');
});

// ---------- B225: room.end waits for the human's turn ----------
// (last in this file: it needs the real clock, and gives it back from the scheduler's mocked one)
test('B225 (12:20:11, Test 4): room.end from the director waits while Nic talks, then ends; a cap; his own End never waits', async () => {
  mock.timers.reset();
  Object.defineProperty(performance, 'now', { value: () => Date.now(), configurable: true }); // real Date again
  const F = await import('../server/floor.mjs');
  const { startServer } = await import('../server/index.mjs');
  const { doAction, END_HOLD_MAX_MS } = await import('../server/actions.mjs');
  assert.ok(END_HOLD_MAX_MS <= 6000, 'a short cap');
  const DIRECTOR = { channel: 'cli' };
  const open = async (n) => {
    const dir = path.join(TMP, `s${n}`);
    fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'brief.md'), 'B225 room.');
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S16 room', room: { ack: false }, participants: [
      { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
      { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' }] }));
    let srv = null;
    for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 4990 + ((n * 3 + i) % 10), quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
    await srv.ctx.markStarted();
    srv.ctx.sayHoldGraceMs = 150;
    return srv;
  };
  const speech = (ctx) => ctx.bus.recent?.().filter?.((e) => e.tag === 'SPEECH') ?? null;
  try {
    // he is talking: the end waits for his turn to end
    let srv = await open(0); let ctx = srv.ctx;
    F.onHumanSpeech(ctx, true);
    setTimeout(() => F.onHumanSpeech(ctx, false), 500);
    let t0 = Date.now();
    let r = await doAction(ctx, 'room.end', {}, DIRECTOR);
    assert.equal(r.status, 'ending');
    assert.ok(r.held_ms >= 550 && r.held_ms < 3000, JSON.stringify(r));
    assert.match(r.held, /^held \d+\.\d s: Nic was talking$/);
    assert.ok(Date.now() - t0 >= 550);
    void speech;
    await srv.close();
    // he keeps talking: the cap, and the room ends anyway
    srv = await open(1); ctx = srv.ctx;
    ctx.endHoldMaxMs = 400;
    F.onHumanSpeech(ctx, true);
    r = await doAction(ctx, 'room.end', {}, DIRECTOR);
    assert.equal(r.status, 'ending');
    assert.ok(r.held_ms >= 400 && r.held_ms < 1500, JSON.stringify(r));
    assert.match(r.held, /still talking at the cap: the room ends/);
    await srv.close();
    // his own End: at once
    srv = await open(2); ctx = srv.ctx;
    F.onHumanSpeech(ctx, true);
    t0 = Date.now();
    r = await doAction(ctx, 'room.end', {}, { channel: 'app' });
    assert.equal(r.status, 'ending');
    assert.equal(r.held_ms, undefined);
    assert.ok(Date.now() - t0 < 400);
    await srv.close();
    // not talking: no wait, no held field
    srv = await open(3); ctx = srv.ctx;
    t0 = Date.now();
    r = await doAction(ctx, 'room.end', {}, DIRECTOR);
    assert.equal(r.held_ms, undefined);
    assert.ok(Date.now() - t0 < 400);
    await srv.close();
  } finally { /* TMP goes at the end of the file */ }
});

test('B225 review: an end that waited never closes a call reopened meanwhile; his End through the host is never held; a withdrawn host line is not issued', async () => {
  const F = await import('../server/floor.mjs');
  const { startServer } = await import('../server/index.mjs');
  const { doAction, hostSay } = await import('../server/actions.mjs');
  const dir = path.join(TMP, 'review');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), 'B225 review room.');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S16 review', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 4990 + ((7 + i) % 10), quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  const ctx = srv.ctx;
  try {
    await ctx.markStarted();
    ctx.sayHoldGraceMs = 100; ctx.endHoldMaxMs = 3000;
    // the director's end waits while he talks; he ends the room himself, reopens it, then stops talking
    F.onHumanSpeech(ctx, true);
    const waiting = doAction(ctx, 'room.end', {}, { channel: 'cli' });
    await new Promise((res) => setTimeout(res, 150));
    assert.equal((await doAction(ctx, 'room.end', {}, { channel: 'app' })).status, 'ending');
    await doAction(ctx, 'room.reopen', {}, { channel: 'app' });
    assert.equal(ctx.state.status, 'active');
    F.onHumanSpeech(ctx, false);
    const r = await waiting;
    assert.match(r.note, /reopened/, JSON.stringify(r));
    assert.equal(ctx.state.status, 'active', 'the reopened call is still open');
    // his End button with a connected host: room.end_intent, then the voice's end_session; he talks again: no hold
    await ctx.markStarted();
    await doAction(ctx, 'room.end_intent', {}, { channel: 'app' });
    F.onHumanSpeech(ctx, true);
    const t0 = Date.now();
    const e = await doAction(ctx, 'room.end', { summary: 'done' }, { channel: 'voice' });
    assert.equal(e.status, 'ending'); assert.equal(e.held_ms, undefined);
    assert.ok(Date.now() - t0 < 1000);
    F.onHumanSpeech(ctx, false);
    // the real hostSay: a line withdrawn before it is issued says nothing
    await doAction(ctx, 'room.reopen', {}, { channel: 'app' }); await ctx.markStarted();
    const n0 = ctx.bus.clients.size; void n0;
    const w = await hostSay(ctx, 'We are past the time for actions. Keep digging or move on?', { cancelled: () => true });
    assert.equal(w.withdrawn, true, JSON.stringify(w)); assert.equal(w.spoken, false);
  } finally { await srv.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
});

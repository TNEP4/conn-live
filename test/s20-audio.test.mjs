// S20 (17 Dec, Tests 8 and 9: Alpha presents the non-Alpha-parent deck): docs/backlog.md B288, B290, B291, B292.
// - B288: slide 16's narration never played (T9 20:28:52). Its clip was on disk since 20:21:12, byte for byte the one
//   that played on repeat at 20:30:03, so it was neither missing nor late. Conn's Gemini session was renewed at
//   20:28:50 (B277: "a quiet moment", the 2 s gap between two tour steps); the renewal tears the voice down and opens a
//   new one (session.created at 20:28:53). The step's `say` landed at 20:28:52.8, while no host session was open, and
//   sayFromServer dropped it (mine() needs connected()): no CLIP line ever came for it, and the tour waited on it.
//   Fixed: a running tour or any agent clip is not quiet; a renewal keeps agent clips playing and takes new ones; a
//   step whose line has not started 3 s after it was sent is sent again once, with a feed line.
// - B290: the floor goes back as soon as a tour ends (the lost clip of B288 held it 2 min, until "idle").
// - B291: diagnose floor-unused counts a tour's lines after the hand (or the ask) as the floor used.
// - B292: an attached agent's call carries its session; a room refuses one stamped for another session.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s20-')));
const DIR = path.join(TMP, 'test-9'); const OLD = path.join(TMP, 'test-8');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1' });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const { createWalkthrough } = await import('../server/walkthrough.mjs');
const { createDetector, clock } = await import('../server/diagnose.mjs');
const T = await import('../server/target.mjs');
const L = await import('../app/src/lib/voice/logic.ts');
const C = await import('../app/src/lib/voice/gemini-conn.ts');
const G = await import('../app/src/lib/voice/gemini.ts');
const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(5); } }

/* ---------------------------------------------------------------- B288: the cause, in Test 9's own order */

// Test 9's events, 20:28:50 to 20:28:53 (events.jsonl seq 349 to 354)
const T9 = [
  { at: '19:28:50.361', what: 'CLIP played (the last scroll of 04-invitation)' },
  { at: '19:28:50.372', what: 'RT renewed at a quiet moment (B277)' },
  { at: '19:28:51.433', what: 'CONNECT the new Gemini session minted' },
  { at: '19:28:52.842', what: 'VOICE swing five (the say)' },
  { at: '19:28:53.492', what: 'session.created (the new host open)' },
];

test('B288 cause: slide 16\'s line landed in the renewal\'s gap, and a tab with no open host session dropped it', () => {
  const ms = (s) => Date.parse(`2026-12-17T${s}Z`);
  const say = ms(T9[3].at); const gone = ms(T9[1].at); const open = ms(T9[4].at);
  assert.ok(say > gone && say < open, 'the say came while the old session was gone and the new one not open');
  // the rule before: the controlling tab, connected (a host session open). In the gap it was false: dropped, no fate
  const before = (o) => o.control === 'mine' && o.connected;
  const inGap = { control: 'mine', connected: false, renewing: true };
  assert.equal(before(inGap), false, 'the old rule dropped it');
  assert.equal(L.takesSay(inGap), true, 'a renewing tab takes it');
  assert.equal(L.takesSay({ control: 'mine', connected: false, renewing: false }), false, 'a paused room still plays nothing');
  assert.equal(L.takesSay({ control: 'other', connected: true, renewing: true }), false, 'an observer tab never plays');
  // the app wiring: sayFromServer asks takesSay, and the renewal's teardown keeps agent clips
  const idx = src('app/src/lib/voice/index.ts');
  assert.match(idx, /if \(!takesSay\(\{ control: getState\(\)\.control, connected: connected\(\), renewing: renewing \|\| scheduler\.keepingClips\(\) \}\)\) return;/);
  assert.match(idx, /teardown\(opts\.renew === true\)/);
  assert.match(idx, /scheduler\.reset\(\{ keepClips: renewal \}\)/);
});

test('B288 (a): a tour that is playing is never quiet for a renewal; a paused or waiting one is', async () => {
  assert.equal(L.tourRunning({ status: 'playing' }), true);
  assert.equal(L.tourRunning({ status: 'starting' }), true);
  for (const status of ['paused', 'waiting', 'done', 'stopped']) assert.equal(L.tourRunning({ status }), false, status);
  assert.equal(L.tourRunning(null), false);
  // the connection waits for it: never renewed between two pages, only at the hard deadline
  let t = 0; let tour = { status: 'playing' };
  const renewed = [];
  const conn = new C.GeminiConn({ url: 'wss://x', model: 'm', uses: 3, socket: () => ({}), gate: new G.SetupGate(), bridge: { serverMessage() {}, reconnecting() {}, reconnected() {}, quiet: () => true },
    giveUp() {}, renew: (why) => renewed.push(why), roomQuiet: () => !L.tourRunning(tour), now: () => t, tickMs: 5 });
  conn.since = 0;
  conn.renewWithin(200, 'the session nears its maximum duration', true);
  await sleep(40);
  assert.equal(renewed.length, 0, 'not between two tour steps');
  tour = { status: 'waiting' };
  await until(() => renewed.length === 1);
  assert.match(renewed[0], /at a quiet moment/);
  conn.close();
});

/* ---------------------------------------------------------------- B288 (c), B290: the tour (a stub room) */

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'coral' },
];
function stubRoom(extra = {}) {
  const events = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) }, directorId: 'director', humanId: 'human', names: { human: 'Nic' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (s, tag, text, o) => events.push({ src: s, tag, text, data: o?.data, at: Date.now() }), push() {}, clients: new Set(['tab']), recent: [] },
    chatPost: (m) => m, artifacts: { list: () => [], find: () => null }, view: { get: () => ({ stage: {} }) },
    tasks: { create: async () => ({ task: { id: 't1' } }), list: () => [] }, addressOf: () => null,
    handFloor: async () => {}, inject() {}, sysItem: (x) => x, paintMs: 0, clipWaitMs: 5000, floorWaitMs: 300, nudgeMs: 0,
    ...extra,
  };
  return { ctx, events };
}
/** The app: `lost(url, o)` true for a line that never reaches a tab (no CLIP line, no fate); every other line starts and plays */
function player(r, { lost = () => false, broken = () => false } = {}) {
  const issued = []; let n = 0;
  const clip = (url, status) => { r.ctx.bus.recent.push({ tag: 'CLIP', data: { url, status } }); if (status !== 'started') F.onClipFate(r.ctx, url, status); };
  r.ctx.walk = createWalkthrough(r.ctx, {
    render: async () => { await sleep(2); return `/audio/say-${++n}.mp3`; }, clone: async (u) => `${u}-again-${++n}`, broken,
    issue: (by, text, url, o = {}) => {
      issued.push({ text, url, o, at: Date.now() }); if (!o.resend) F.onClipIssued(r.ctx, by, url, text, { again: !!o.again });
      if (lost(url, o)) return;
      setTimeout(() => clip(url, 'started'), 5); setTimeout(() => clip(url, 'played'), 25);
    },
    show: async () => ({ ok: true }),
  });
  return { issued, walk: r.ctx.walk };
}
const walks = (r) => r.events.filter((e) => e.tag === 'WALK').map((e) => e.text);
// Test 9's lines around slide 16 (feed.log 20:28:40 to 20:28:52)
const SWINGS = [
  { say: "Sarah's own note, and one switch to bring your partner." },
  { say: 'And who is going, each person with their yes.' },
  { say: 'Swing five: founding families. In a city without a campus, the waiting list becomes a movement.' },
  { say: 'Swing six: the kids\' business fair, as a kit.' },
];

test('B288 (c): a step whose line has not started 3 s after it was sent is sent again once, with a feed line, and the tour goes on', async () => {
  const r = stubRoom({ stepStartMs: 120 });
  let firstSwing = true;
  const { issued, walk } = player(r, { lost: (url, o) => { if (/Swing five/.test(issued.at(-1)?.text) && !o.resend && firstSwing) { firstSwing = false; return true; } return false; } });
  walk.start('alpha', SWINGS, { pace: 'auto', slides: 23 });
  await until(() => walk.last()?.status === 'done', 8000);
  const five = issued.filter((x) => /Swing five/.test(x.text));
  assert.equal(five.length, 2, 'slide 16\'s line went out again, once');
  assert.equal(five[1].url, five[0].url, 'the same clip: a tab that has it queued plays it once');
  assert.equal(five[1].o.resend, true, 'the app\'s say only: no second VOICE, no second utterance (review)');
  assert.ok(five[1].at - five[0].at >= 100, 'after the wait, not at once');
  assert.ok(walks(r).some((x) => /step 3: its line had not started 0\.1 s after it was sent: sent again, once \(B288\)/.test(x)), walks(r).join('\n'));
  assert.ok(issued.some((x) => /business fair/.test(x.text)), 'the tour went on to the next step');
  assert.equal(issued.filter((x) => /who is going/.test(x.text)).length, 1, 'a line that started is never sent again');
});

test('B288 (c): a line whose audio broke is rendered again instead; a line the app holds while he talks is left alone', async () => {
  const r = stubRoom({ stepStartMs: 80 });
  const broke = new Set(); // its audio broke once it was out (a stream that failed partway, B66)
  const { issued, walk } = player(r, { lost: (url) => { if (/say-2\.mp3$/.test(url) && !broke.has(url)) { broke.add(url); return true; } return false; }, broken: (url) => broke.has(url) });
  walk.start('alpha', SWINGS.slice(0, 2), { pace: 'auto' });
  await until(() => walk.last()?.status === 'done', 8000);
  // (render is called for every step up front: say-1, say-2; the broken one is rendered again: say-3)
  const second = issued.filter((x) => /who is going/.test(x.text));
  assert.equal(second.length, 2);
  assert.notEqual(second[1].url, second[0].url, 'a new clip');
  assert.ok(walks(r).some((x) => /rendered again, once \(B288\)/.test(x)), walks(r).join('\n'));
  assert.equal(second[1].o.retry_of, second[0].url, 'the record keeps one utterance (review)');
  // he is talking: the app holds the line for him, the room never sends it again
  const r2 = stubRoom({ stepStartMs: 60 });
  const p2 = player(r2, { lost: () => true });
  p2.walk.start('alpha', SWINGS.slice(0, 1), { pace: 'auto' });
  await until(() => p2.issued.length === 1);
  r2.ctx.humanTalkingAt = Date.now(); // he began speaking as it was sent
  await sleep(200);
  assert.equal(p2.issued.length, 1, 'held for him, not sent again');
  assert.ok(!walks(r2).some((x) => /B288/.test(x)));
  p2.walk.stop();
});

test('B290: a tour that is done gives the floor back at once, even with a line that never reached a tab (T9 20:35:04)', async () => {
  const r = stubRoom({ stepStartMs: 60_000 });
  let first = true;
  const { issued, walk } = player(r, { lost: () => { if (first) { first = false; return true; } return false; } });
  walk.start('alpha', SWINGS.slice(1), { pace: 'auto' });
  await until(() => issued.length === 1);
  assert.equal(r.ctx.floor?.to, 'alpha', 'the presenter holds the floor for its tour');
  // Nic paused on the silent page, then went on (20:29:15 to 20:30:03): its line never got a fate
  walk.control('next', { by: 'human' });
  await until(() => walk.last()?.status === 'done');
  await sleep(30);
  assert.equal(r.ctx.floor, null, 'the floor went back with the tour');
  assert.ok(r.events.some((e) => e.tag === 'FLOOR' && /Alpha gave the floor back \(its walkthrough is done\)/.test(e.text)), r.events.filter((e) => e.tag === 'FLOOR').map((e) => e.text).join('\n'));
  // stopped mid-line: the same
  const r2 = stubRoom({ stepStartMs: 60_000 });
  const p2 = player(r2, { lost: () => true });
  p2.walk.start('alpha', SWINGS, { pace: 'auto' });
  await until(() => p2.issued.length === 1 && r2.ctx.floor?.to === 'alpha');
  p2.walk.stop();
  await until(() => r2.ctx.floor === null, 2000);
});

test('B288 review: a stop during a slow re-render goes at once; he begins talking during it: nothing is sent', async () => {
  const r = stubRoom({ stepStartMs: 60 });
  const broke = new Set(); let renders = 0; let hang = false;
  const issued = [];
  // a provider that hangs on the second render (the retry)
  r.ctx.walk = createWalkthrough(r.ctx, {
    render: async () => { renders += 1; if (renders > 1) { hang = true; return new Promise(() => {}); } return '/audio/say-1.mp3'; }, clone: async (u) => `${u}-c`, broken: (url) => broke.has(url),
    issue: (by, text, url, o = {}) => { issued.push({ text, url, o }); broke.add(url); F.onClipIssued(r.ctx, by, url, text); }, show: async () => ({ ok: true }),
  });
  r.ctx.walk.start('alpha', SWINGS.slice(0, 1), { pace: 'auto' });
  await until(() => hang);
  const t0 = Date.now();
  r.ctx.walk.stop();
  await until(() => r.ctx.walk.last()?.status === 'stopped', 1000);
  assert.ok(Date.now() - t0 < 500, 'not held by the provider');
  assert.equal(issued.length, 1, 'nothing sent after the stop');
  // he starts talking while it renders: the new clip is not sent into his sentence
  const r2 = stubRoom({ stepStartMs: 60 }); const out = []; let release;
  r2.ctx.walk = createWalkthrough(r2.ctx, {
    render: (() => { let k = 0; return async () => (++k === 1 ? '/audio/x-1.mp3' : new Promise((res) => { release = () => res('/audio/x-2.mp3'); })); })(),
    clone: async (u) => u, broken: (url) => url === '/audio/x-1.mp3' && out.some((x) => x.url === url), issue: (by, text, url, o = {}) => { out.push({ url, o }); F.onClipIssued(r2.ctx, by, url, text); }, show: async () => ({ ok: true }),
  });
  r2.ctx.walk.start('alpha', SWINGS.slice(0, 1), { pace: 'auto' });
  await until(() => typeof release === 'function');
  r2.ctx.humanTalkingAt = Date.now(); release();
  await sleep(100);
  assert.deepEqual(out.map((x) => x.url), ['/audio/x-1.mp3'], 'held for him');
  r2.ctx.walk.stop();
});

test('B290 review: a continued tour takes over the lines still out; its end retires them from the floor and from live playback', async () => {
  const r = stubRoom({ stepStartMs: 60_000 });
  const deck = (n, say) => ({ show: `http://localhost:4805/#/f/na-deck/${n}-slide`, say });
  let first = true;
  const { issued, walk } = player(r, { lost: () => { if (first) { first = false; return true; } return false; } });
  walk.start('alpha', [deck(16, 'Swing five.'), deck(17, 'Swing six.')], { pace: 'auto', slides: 23 });
  await until(() => issued.length === 1);
  const lost = issued[0].url;
  assert.ok(r.ctx.liveClips.has(lost));
  // the presenter re-plans the same deck: the first plan is continued, not finished
  walk.start('alpha', [deck(16, 'Swing five, again.'), deck(17, 'Swing six.')], { pace: 'auto', slides: 23 });
  await until(() => walk.last()?.status === 'done' && !walk.running());
  await sleep(30);
  assert.equal(r.ctx.floor, null, 'the floor went back');
  assert.ok(!r.ctx.liveClips.has(lost), 'no longer counted as playing');
});

test('B290 review: forgetClips retires a line from live playback even when the floor has moved on', () => {
  const ctx = { liveClips: new Map([['/a.mp3', { who: 'alpha' }], ['/b.mp3', { who: 'alpha' }]]), floor: { to: 'director', clips: new Set(['/c.mp3']) } };
  F.forgetClips(ctx, ['/a.mp3']);
  assert.deepEqual([...ctx.liveClips.keys()], ['/b.mp3']);
  assert.deepEqual([...ctx.floor.clips], ['/c.mp3'], 'another holder\'s lines untouched');
  F.forgetClips({ liveClips: new Map([['/a.mp3', {}]]), floor: null }, ['/a.mp3']); // no floor at all: fine
});

test('B288 review: a line sent again is one utterance: no second VOICE, and a re-rendered one joins the first in the record', async () => {
  const { issueLine } = await import('../server/actions.mjs');
  const { createRecord } = await import('../server/record.mjs');
  const emitted = []; const pushed = [];
  const ctx = { bus: { emit: (...a) => emitted.push(a), push: (type, p) => pushed.push({ type, ...p }), recent: [] }, inject() { throw new Error('no voices copy'); } };
  issueLine(ctx, 'alpha', 'Swing five: founding families.', '/audio/s16.mp3', { resend: true });
  assert.equal(emitted.length, 0, 'no VOICE');
  assert.deepEqual(pushed.map((x) => [x.type, x.url, x.resend]), [['say', '/audio/s16.mp3', true]], 'the app gets its say again');
  const rec = createRecord();
  const at = '2026-12-17T19:28:52.842Z';
  rec.add({ seq: 1, ts: at, src: 'alpha', tag: 'VOICE', text: 'Swing five: founding families.', data: { url: '/audio/s16.mp3' } });
  rec.add({ seq: 2, ts: at, src: 'alpha', tag: 'VOICE', text: 'Swing five: founding families.', data: { url: '/audio/s16-b.mp3', again: true, retry_of: '/audio/s16.mp3' } });
  rec.add({ seq: 3, ts: at, src: 'alpha', tag: 'CLIP', text: 'cut off', data: { url: '/audio/s16-b.mp3', status: 'cut' } });
  const said = rec.list().filter((e) => e.kind === 'speech');
  assert.equal(said.length, 1, 'one utterance');
  assert.equal(said[0].cut, true, 'the new clip\'s fate is its fate');
});

/* ---------------------------------------------------------------- B291: diagnose floor-unused */

// Test 9's own events (events.jsonl), abridged to what the detector reads
const ev = (seq, ts, src, tag, text, data = {}) => ({ seq, ts: `2026-12-17T${ts}Z`, src, tag, text, data });
const T9_TAIL = [
  ev(240, '19:22:53.363', 'alpha', 'FLOOR', 'Alpha holds the floor: a walkthrough', { kind: 'granted', to: 'alpha', by: 'alpha', state: { holder: 'alpha' } }),
  ev(241, '19:22:53.400', 'alpha', 'WALK', "Alpha's walkthrough w1: started", { walkthrough: 'w1', status: 'playing' }),
  ev(449, '19:29:58.100', 'human', 'STT', "All right, let's restart from here.", { text: "All right, let's restart from here." }),
  ev(461, '19:30:03.677', 'alpha', 'WALK', "Alpha's walkthrough w1: repeat (Alpha)", { walkthrough: 'w1', status: 'playing', op: 'repeat' }),
  ev(465, '19:30:03.695', 'alpha', 'CLIP', 'started', { url: '/audio/say-1797535803677-3mu6.mp3', status: 'started' }),
  ev(470, '19:30:23.500', 'alpha', 'CLIP', 'played', { url: '/audio/say-1797535803677-3mu6.mp3', status: 'played' }),
  ev(600, '19:34:53.100', 'alpha', 'CLIP', 'started', { url: '/audio/say-23.mp3', status: 'started' }),
  ev(601, '19:35:04.900', 'alpha', 'CLIP', 'played', { url: '/audio/say-23.mp3', status: 'played' }),
  ev(602, '19:35:04.912', 'alpha', 'WALK', "Alpha's walkthrough w1: done", { walkthrough: 'w1', status: 'done' }),
  ev(631, '19:37:04.912', 'alpha', 'FLOOR', 'Alpha gave the floor back (idle)', { kind: 'released', from: 'alpha', why: 'idle', state: { holder: null } }),
  ev(634, '19:37:09.136', 'voice', 'FLOOR', 'Alpha holds the floor: Alpha needs to complete its walkthrough', { kind: 'granted', to: 'alpha', by: 'voice', state: { holder: 'alpha' } }),
  ev(641, '19:37:17.138', 'alpha', 'FLOOR', 'Alpha gave the floor back (not used within 8 s: its answer asks for the floor when it is ready)', { kind: 'released', from: 'alpha', why: 'not used within 8 s: its answer asks for the floor when it is ready', state: { holder: null } }),
];
const unused = (events) => { const d = createDetector({ nameOf: (id) => ({ alpha: 'Alpha' }[id] || id) }); return events.flatMap((e) => d.push(e)).filter((h) => h.code === 'floor-unused'); };

test('B291: T9 20:37:17 is not "floor came back unused": Alpha\'s tour played after "restart from here", to the end', () => {
  assert.deepEqual(unused(T9_TAIL), [], 'the tour\'s steps used the floor');
  // without the tour's lines after his ask, the same hand-back is still a hit
  const noTour = T9_TAIL.filter((e) => !(e.tag === 'CLIP' && e.ts > '2026-12-17T19:29:58'));
  const hits = unused(noTour);
  assert.equal(hits.length, 1);
  const at = clock('2026-12-17T19:37:17.138Z'); // (review: the machine's own time zone, as diagnose prints it)
  assert.equal(hits[0].text, `floor came back unused at ${at}: Alpha was handed it and did not use it; the question: "All right, let's restart from here."`);
  // a new question after the tour: its hand-back is judged on its own
  const later = [...T9_TAIL.slice(0, -2), ev(633, '19:37:05.000', 'human', 'STT', 'Alpha, what did that cost?', { text: 'Alpha, what did that cost?' }), ...T9_TAIL.slice(-2)];
  assert.equal(unused(later).length, 1, 'the tour played before this ask: it answers nothing of it');
  // review P3: a new question in the chat counts the same
  const chat = [...T9_TAIL.slice(0, -2), ev(633, '19:37:05.000', 'human', 'CHAT', 'Alpha, what did that cost?', { msg: { who: 'human', text: 'Alpha, what did that cost?' } }), ...T9_TAIL.slice(-2)];
  assert.equal(unused(chat).length, 1, 'a chat ask after the tour is judged on its own');
});

/* ---------------------------------------------------------------- B292: a call stamped for another session */

test('B292: the CLI pins an agent to the room it attached to; a new agent session never inherits it', () => {
  const RT = path.join(TMP, 'rt-pins');
  assert.notEqual(T.sessionStamp(OLD), T.sessionStamp(DIR), 'every room its own stamp');
  assert.equal(T.sessionStamp(DIR), T.sessionStamp(DIR + '/'), 'the same room, the same stamp (a restart keeps it)');
  assert.equal(T.stampFor(RT, { as: 'alpha', agentSession: 'cc-1' }), null, 'never attached: unstamped, as before');
  T.pinAgent(RT, 'alpha', { dir: OLD, agentSession: 'cc-1', names: ['alpha', 'Alpha', 'Alpha agent'] }); // conn-live watch --as alpha, in Test 8
  // Test 9 opens on the same port: the CLI finds it by port, the call still carries Test 8's stamp
  const rt9 = { port: 4482, dir: DIR, why: 'the only live room' };
  assert.equal(T.stampFor(RT, { as: 'Alpha', rt: rt9, agentSession: 'cc-1' }).session, T.sessionStamp(OLD), 'by name or id');
  assert.equal(T.stampFor(RT, { as: 'alpha agent', rt: rt9, agentSession: 'cc-1' }).session, T.sessionStamp(OLD), 'by an alias (review P2)');
  assert.equal(T.stampFor(RT, { as: 'alpha', rt: rt9, agentSession: 'cc-2' }), null, 'another Claude Code session: no pin');
  // review P1: the CLI's own cached lookup reads "--dir ..." but nobody named a folder: never an attach
  assert.equal(T.stampFor(RT, { as: 'alpha', rt: { ...rt9, why: `--dir ${DIR}` }, explicitDir: false, agentSession: 'cc-1' }).session, T.sessionStamp(OLD), 'an implicit lookup keeps the pin');
  assert.equal(T.stampFor(RT, { as: 'alpha', rt: { ...rt9, why: `--dir ${DIR}` }, explicitDir: true, agentSession: 'cc-1' }).session, T.sessionStamp(DIR), 'a folder the caller named attaches');
  assert.equal(T.stampFor(RT, { as: 'alpha', rt: rt9, agentSession: 'cc-1' }).session, T.sessionStamp(DIR), 'and stays');
  assert.equal(T.stampFor(RT, { as: 'alpha', session: 's-explicit', agentSession: 'cc-1' }).session, 's-explicit');
  // review P2: an alias resolved to the participant id when it attaches: one pin, found by every name
  T.stampFor(RT, { as: 'Alpha', rt: { ...rt9, why: `--dir ${DIR}` }, explicitDir: true, agentSession: 'cc-9', identity: () => ({ id: 'fable', names: ['fable', 'Alpha'] }) });
  assert.equal(T.agentPin(RT, 'fable', 'cc-9')?.session, T.sessionStamp(DIR), 'watch --as Alpha, then do --as fable');
  assert.equal(T.agentPin(RT, 'Alpha', 'cc-9')?.as, 'fable');
  const cli = src('bin/conn-live.mjs');
  assert.match(cli, /'x-conn-session': pin\.session/);
  assert.match(cli, /const explicitDir = !!\(fl\.dir \|\| process\.env\.CONN_LIVE_DIR\);/, 'explicit, never rt.why');
  assert.doesNotMatch(cli, /rt\?\.why/, 'the cached lookup\'s why decides nothing');
  assert.match(cli, /if \(asAgent\) await pinHere\(dir, asAgent\)/, 'watch --as attaches');
  assert.match(cli, /'x-conn-session-dir': encodeDir\(pin\.dir\)/, 'the folder goes ASCII-safe (review P2)');
});

test('B292 review (P1): a second agent session attaching as the same agent never disables the first one\'s pin', () => {
  const RT = path.join(TMP, 'rt-two');
  T.pinAgent(RT, 'alpha', { dir: OLD, agentSession: 'cc-old', names: ['alpha'] }); // Test 8's Alpha
  T.pinAgent(RT, 'alpha', { dir: DIR, agentSession: 'cc-new', names: ['alpha'] }); // a new Claude Code session joins Test 9 as Alpha
  assert.equal(T.agentPin(RT, 'alpha', 'cc-old')?.session, T.sessionStamp(OLD), 'the old session still stamps its calls for Test 8');
  assert.equal(T.agentPin(RT, 'alpha', 'cc-new')?.session, T.sessionStamp(DIR));
  assert.equal(T.agentPin(RT, 'alpha', null), null, 'a session with no id has its own pins');
  assert.equal(T.decodeDir(T.encodeDir('/tmp/会議/café')), '/tmp/会議/café');
  assert.match(T.encodeDir('/tmp/会議'), /^[\x20-\x7e]+$/, 'ASCII only');
});

let S; let ctx;
before(async () => {
  for (const d of [DIR, OLD]) fs.mkdirSync(path.join(d, 'artifacts'), { recursive: true });
  for (const d of [DIR, OLD]) {
    fs.writeFileSync(path.join(d, 'brief.md'), 'Alpha presents.'); fs.writeFileSync(path.join(d, 'agenda.md'), '1. The deck\n');
    fs.writeFileSync(path.join(d, 'config.json'), JSON.stringify({ title: 'S20 room', participants: [
      { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
      { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
      { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', attached: true }] }));
  }
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5290 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; await ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B292: the room refuses an action stamped for another session, with a clear error; its own, a read and no stamp go through', async () => {
  assert.equal(ctx.session, T.sessionStamp(DIR));
  assert.equal(ctx.status().session, ctx.session, 'room.status says it');
  const cli = (session, extra = {}) => ({ by: 'alpha', channel: 'cli', ...(session ? { session } : {}), ...extra });
  const stale = T.sessionStamp(OLD);
  await assert.rejects(doAction(ctx, 'director.status', { state: 'writing', note: 'restart from slide 5' }, cli(stale, { session_dir: OLD })), (e) => {
    assert.equal(e.status, 409);
    assert.match(e.message, new RegExp(`director\\.status was sent for the room in ${OLD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, not for this room \\(${DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, session ${ctx.session}\\): it was not applied`));
    assert.match(e.message, /attach to it first \(conn-live watch --as alpha, or pass --dir /);
    return true;
  });
  assert.ok(ctx.bus.recent.some((e) => e.tag === 'ACTION' && /^director\.status refused: sent for another session \(s-\w+\), not this room's \(s-\w+\) \(B292\)$/.test(e.text) && e.data.refused === 'session'), 'the feed keeps the refused call');
  assert.notEqual(ctx.status().sessions?.alpha?.via, 'action', 'a refused call is no sign of the agent');
  await doAction(ctx, 'room.status', {}, cli(stale)); // a read: harmless
  await doAction(ctx, 'director.status', { state: 'idle' }, cli(ctx.session));
  await doAction(ctx, 'director.status', { state: 'idle' }, cli(null)); // unstamped: as every caller today
  // over HTTP: the CLI's headers
  const post = (headers) => fetch(`http://127.0.0.1:${ctx.port}/api/do/director.status`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...headers }, body: JSON.stringify({ args: { state: 'idle' }, by: 'alpha' }) });
  const bad = await post({ 'x-conn-session': stale, 'x-conn-session-dir': T.encodeDir(OLD) });
  assert.equal(bad.status, 409);
  assert.match((await bad.json()).error, /was sent for the room in .*test-8, not for this room/);
  // review P2: a folder name outside Latin-1 travels encoded, and the error names it whole
  const far = await post({ 'x-conn-session': stale, 'x-conn-session-dir': T.encodeDir('/rooms/会議-8') });
  assert.equal(far.status, 409);
  assert.match((await far.json()).error, /was sent for the room in \/rooms\/会議-8, not for this room/);
  assert.equal((await post({ 'x-conn-session': ctx.session })).status, 200);
  assert.equal((await post({})).status, 200);
});

test('B292 review (P1, P2): a refused call leaves no trace of its payload in this room, and counts for no one\'s presence', async () => {
  const stale = T.sessionStamp(OLD);
  const SECRET = 'Test 8 private notes: the pricing nobody else may see';
  const n0 = ctx.bus.recent.length;
  await assert.rejects(doAction(ctx, 'artifact.write', { name: 'notes.md', content: SECRET }, { by: 'alpha', channel: 'cli', session: stale, reason: 'carry the notes over' }), (e) => e.status === 409);
  const after = ctx.bus.recent.slice(n0);
  assert.ok(after.some((e) => e.tag === 'ACTION' && /^artifact\.write refused/.test(e.text)), 'one audit line');
  assert.ok(!JSON.stringify(after).includes('pricing nobody'), 'never its arguments');
  assert.ok(!JSON.stringify(after).includes('carry the notes over'), 'never its reason');
  await sleep(300);
  assert.ok(!fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').includes('pricing nobody'), 'nor in events.jsonl');
  assert.ok(!fs.existsSync(path.join(DIR, 'artifacts', 'notes.md')), 'and nothing written');
  // a stale call from the director's CLI never makes an absent director look live
  ctx.directorSeen = 0;
  await assert.rejects(doAction(ctx, 'director.status', { state: 'idle' }, { channel: 'cli', session: stale }), (e) => e.status === 409);
  assert.equal(ctx.directorSeen, 0, 'presence untouched');
  await doAction(ctx, 'director.status', { state: 'idle' }, { channel: 'cli', session: ctx.session });
  assert.ok(ctx.directorSeen > 0, 'its own call counts');
});

/* ---------------------------------------------------------------- B288 (b): the scheduler (mock timers: runs last) */

test('B288 (b): a renewal never touches agent clip playback; a clip that lands before the new host opens plays; a tour is not quiet', async () => {
  const { mock } = await import('node:test');
  const { room } = await import('./fixtures/scheduler-room.mjs'); // enables mock timers: this test runs last
  try {
    let r = room();
    r.r.state.walkthrough = { status: 'playing' };
    assert.equal(r.sched.roomQuiet(), false, 'a tour between two pages is not quiet (T9 20:28:50)');
    r.r.state.walkthrough = { status: 'waiting' };
    assert.equal(r.sched.roomQuiet(), true);
    r.r.state.walkthrough = null;
    // a clip playing when the voice is renewed plays on: no cut, no pause, no fate
    await r.clip('/audio/swing-four.mp3', 'Swing four: handpicked rooms.', 'fable');
    await r.clipStarts();
    const before = r.fates.length;
    r.sched.reset({ keepClips: true }); // the renewal's teardown
    assert.equal(r.r.clipEl.pausedAt, null, 'not paused');
    assert.equal(r.fates.length, before, 'no cut, no dropped');
    assert.equal(r.sched.keepingClips(), true);
    // it ends while no host is registered: its fate goes, and the next line (slide 16's) plays at once
    r.r.clipEl.onended?.(); await r.pass(50);
    assert.ok(r.fates.some((f) => f.url === '/audio/swing-four.mp3' && f.status === 'played'));
    await r.clip('/audio/swing-five.mp3', 'Swing five: founding families.', 'fable');
    assert.equal(r.r.clipEl.src, '/audio/swing-five.mp3', 'it plays with no host open (T9 20:28:52)');
    await r.clipStarts();
    assert.ok(r.fates.some((f) => f.url === '/audio/swing-five.mp3' && f.status === 'started'));
    // the old teardown, for contrast: the playing clip is cut, and a line with no host waits for nothing
    r = room();
    await r.clip('/audio/a.mp3', 'A line.', 'fable'); await r.clipStarts();
    r.sched.reset();
    assert.ok(r.fates.some((f) => f.url === '/audio/a.mp3' && f.status === 'cut'), 'a plain teardown cuts it');
    assert.equal(r.sched.keepingClips(), false);
    r.r.clipEl.src = 'none';
    r.sched.enqueueClip('/audio/b.mp3', '/audio/b.mp3', 'B line.', 'fable'); await r.pass(50);
    assert.equal(r.r.clipEl.src, 'none', 'no host, no renewal: it waits');
    // review P2: a clip ducked under his sound when the voice is renewed comes back up (its turn is gone)
    r = room();
    await r.clip('/audio/duck.mp3', 'A ducked line.', 'fable'); await r.clipStarts();
    r.r.clipEl.duck = 0.25;
    r.sched.reset({ keepClips: true });
    assert.equal(r.r.clipEl.duck, 1, 'full volume again');
    // review P2: its echo history survives the renewal and the new host's registration (B263's guard keeps working)
    assert.ok(r.sched.playedLines().includes('A ducked line.'));
    r.sched.register({ ...r.s, id: 'voice', host: true, close() {} });
    assert.ok(r.sched.playedLines().includes('A ducked line.'), 'still known after the new host registered');
    r = room();
    assert.deepEqual(r.sched.playedLines(), [], 'a plain teardown forgets it');
    // review P2: a line that already played is never played again by a late re-send of the same clip
    await r.clip('/audio/once.mp3', 'Once.', 'fable'); await r.clipStarts();
    r.r.clipEl.onended?.(); await r.pass(50);
    r.r.clipEl.src = 'after';
    await r.clip('/audio/once.mp3', 'Once.', 'fable'); await r.pass(50);
    assert.equal(r.r.clipEl.src, 'after', 'not replayed');
    await r.clip('/audio/once-again.mp3', 'Once.', 'fable');
    assert.equal(r.r.clipEl.src, '/audio/once-again.mp3', 'a deliberate repeat (a new url) plays');
  } finally { mock.timers.reset(); }
});

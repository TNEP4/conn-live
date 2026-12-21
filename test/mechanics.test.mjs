import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { coalesceClip, playedClip, takeClip, STALE_CLIP_MS } from '../app/src/lib/voice/logic.ts';
import { HOST_SCALE, PRESENCE_BOX, orbLabelTop, crewLabelW, crewSizeFor, crewStates, hostBoxFor, hostRFor, layoutCrew } from '../app/src/lib/crew.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const TMP = fs.mkdtempSync('/private/tmp/fermi-mechanics-');
const DIR = path.join(TMP, 'room');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'runtime'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1',
  CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
const { createAcknowledgements, ACK_LINES, ACK_MS } = await import('../server/acknowledgements.mjs');
const { giveFloor, releaseFloor, requestFloor, tryGrant, closeFloor, REQUEST_STALE_MS } = await import('../server/floor.mjs');
const { createSession } = await import('../server/session.mjs');
const { createAgenda } = await import('../server/agenda.mjs');
const { createArtifacts } = await import('../server/artifacts.mjs');
const { createView } = await import('../server/view.mjs');
const { createTasks } = await import('../server/tasks.mjs');
const { createRealtimeLogger } = await import('../server/realtime.mjs');
const { doAction, renderLine, cloneLine, issueLine } = await import('../server/actions.mjs');
const { _setFetch } = await import('../server/providers.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error('timed out'); await sleep(10); }
  return fn();
}
let S, logger;
const act = (name, args = {}, by = 'director') => doAction(S.ctx, name, args, { by, channel: by === 'human' ? 'app' : 'cli' });
const rt = async (events) => { for (const ev of events) logger.onEvent(ev); };
const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), ...args],
  { env: { ...process.env }, timeout: 10000 })).stdout);
const ackEvents = () => S.ctx.bus.recent.filter((e) => e.tag === 'VOICE' && e.data?.ack);
const fate = (url) => rt([{ type: 'conn.clip', url, status: 'started' }, { type: 'conn.clip', url, status: 'played', heard_ms: 500 }]);

describe('room mechanics through the action registry and transcript logger', () => {
before(async () => {
  fs.mkdirSync(DIR);
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'You' }, { id: 'voice', kind: 'voice', name: 'Conn' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', voice: 'cedar', auto_accept: true },
    { id: 'alpha', kind: 'agent', name: 'Alpha', runtime: 'claude-code', voice: 'ash', attached: true },
    { id: 'neon', kind: 'agent', name: 'Neon', runtime: 'claude-code', voice: 'coral', attached: false },
  ] }));
  const ctx = await createSession(DIR); S = { ctx };
  ctx.directorId = 'director'; ctx.humanId = 'human'; ctx.tts = new Set(); ctx.endGraceMs = 60;
  ctx.agenda = await createAgenda(ctx); ctx.artifacts = createArtifacts(ctx);
  ctx.view = await createView(ctx, { artifacts: ctx.artifacts });
  ctx.jobs = { get: () => ({ runtime: 'claude-code' }), cancelAll() {} };
  let jobs = 0;
  ctx.tasks = await createTasks(ctx, { startJob: () => `j${++jobs}` });
  ctx.acks = createAcknowledgements(ctx, { render: (by, text, options) => renderLine(ctx, by, text, options),
    clone: (url) => cloneLine(ctx, url), issue: (by, text, url, options) => issueLine(ctx, by, text, url, options) });
  const reload = ctx.reload; ctx.reload = async () => { await reload(); void ctx.acks.warm(); };
  logger = createRealtimeLogger(ctx);
});
after(async () => {
  if (!S) return;
  const ctx = S.ctx; clearTimeout(ctx.endTimer); closeFloor(ctx); ctx.acks.stop();
  for (const ac of ctx.tts) ac.abort();
  await ctx.artifacts.flush(); await ctx.saveStateNow(); await ctx.record.flush(); await ctx.store.flush(); ctx.store.unlock();
});

test('say queue: all three lines play in order, even after a long preceding clip; holds still expire', () => {
  const line = (n, who = 'alpha') => ({ id: `${n}`, url: `/audio/${n}.mp3`, text: `line ${n}`, who, at: 100 });
  let q = [];
  for (let i = 1; i <= 3; i++) { const next = coalesceClip(q, line(i)); q = next.queue; assert.equal(next.replaced.length, 0); }
  const one = takeClip(q, 200); assert.equal(one.clip.id, '1');
  const two = takeClip(playedClip(one.queue, 'alpha', 200, 20200), 20200);
  assert.equal(two.clip.id, '2'); assert.equal(two.stale.length, 0);
  const three = takeClip(playedClip(two.queue, 'alpha', 20200, 40200), 40200);
  assert.equal(three.clip.id, '3'); assert.equal(three.stale.length, 0);
  const held = takeClip([line(4)], 101 + STALE_CLIP_MS);
  assert.equal(held.clip, null); assert.equal(held.stale.length, 1);
  const replacement = coalesceClip([line(1), line(2, 'director'), line(3)], line(4), true);
  assert.deepEqual(replacement.queue.map((c) => c.id), ['2', '4']);
  assert.deepEqual(replacement.replaced.map((c) => c.id), ['1', '3']);
  assert.equal(takeClip([{ ...line(5), ack: true }], 1101).clip, null, 'acknowledgements expire after one second');
});

test('floor requests retain every line, replace explicitly, and drop every stale line to chat', async () => {
  const ctx = S.ctx; const spoken = []; const speak = ctx.floorSpeak;
  ctx.floorSpeak = async (by, text) => { spoken.push([by, text]); };
  try {
    giveFloor(ctx, 'director');
    for (const text of ['one', 'two', 'three']) requestFloor(ctx, 'alpha', { line: text });
    releaseFloor(ctx, 'done'); tryGrant(ctx);
    assert.deepEqual(spoken, [['alpha', 'one'], ['alpha', 'two'], ['alpha', 'three']]);
    for (const text of ['old one', 'old two']) requestFloor(ctx, 'director', { line: text });
    requestFloor(ctx, 'director', { line: 'new', replace: true });
    assert.deepEqual(ctx.floorRequests[0].lines.map((l) => l.text), ['new']);
    requestFloor(ctx, 'director', { line: 'last' });
    // B56: behind a holder a line is in line, not stale; its clock runs only while the floor is free
    ctx.floorRequests[0].at -= REQUEST_STALE_MS + 1; tryGrant(ctx);
    assert.equal(ctx.floorRequests.length, 1, 'still waiting behind Alpha');
    ctx.floor = null; ctx.floorRequests[0].since = ctx.floorRequests[0].at; tryGrant(ctx);
    assert.deepEqual(ctx.chatList().slice(-2).map((m) => m.text.split('\n')[0]), ['new', 'last']);
  } finally { closeFloor(ctx); ctx.floor = null; ctx.floorRequests = []; ctx.floorClosed = false; ctx.floorSpeak = speak; }
});

test('room.say orders concurrent TTS results and keeps the floor until all clips report back', async () => {
  const pushes = []; S.ctx.bus.tap((type, p) => { if (type === 'say') pushes.push(p); });
  const call = (text) => act('room.say', { text });
  const renders = []; let unblock;
  const firstRender = new Promise((r) => { unblock = r; });
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.CONN_LIVE_FAKE_PROVIDERS = '0'; process.env.OPENAI_API_KEY = 'test-key';
  _setFetch(async (_url, req) => {
    const { input } = JSON.parse(req.body); renders.push(input);
    if (input === 'first') await firstRender;
    return new Response(Buffer.from('ID3fake-mp3'));
  });
  let results;
  try {
    const lines = ['first', 'middle', 'last'].map(call);
    await until(() => renders.length === 3);
    assert.deepEqual(renders, ['first', 'middle', 'last']); assert.equal(S.ctx.floor.pending, 3);
    assert.equal(pushes.length, 0, 'later, faster renders wait for the first line');
    unblock(); results = await Promise.all(lines);
  } finally {
    unblock(); _setFetch(null); process.env.CONN_LIVE_FAKE_PROVIDERS = '1';
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = oldKey;
  }
  assert.deepEqual(pushes.map((p) => p.text), ['first', 'middle', 'last']);
  await fate(results[0].url); assert.equal(S.ctx.floor.to, 'director');
  await fate(results[1].url); assert.equal(S.ctx.floor.to, 'director');
  await fate(results[2].url); assert.equal(S.ctx.floor, null);
  const r = await act('room.say', { text: 'explicit replacement', replace: true });
  assert.equal(pushes.at(-1).replace, true); await fate(r.url);
  // An existing request waiting on human speech must not disappear when its speaker adds another line.
  S.ctx.humanTalkingAt = Date.now(); requestFloor(S.ctx, 'director', { line: 'waiting first' });
  assert.ok((await call('waiting second')).queued);
  assert.deepEqual(S.ctx.floorRequests[0].lines.map((l) => l.text), ['waiting first', 'waiting second']);
  S.ctx.humanTalkingAt = 0; tryGrant(S.ctx);
  await until(() => pushes.length === 6);
  await fate(pushes[4].url); await fate(pushes[5].url);
});

test('B15: an agent whose live session is offline never says "On it."; the host says it is offline instead', async () => {
  await act('settings.set', { patch: { room: { ack: true } } });
  await S.ctx.acks.warm();
  S.ctx.config.tasks = { ...(S.ctx.config.tasks || {}), presence_wait_s: 0.3 }; // B38: a short presence window first
  const injects = []; let on = true;
  S.ctx.bus.tap((type, p) => { if (on && type === 'inject') injects.push(p); });
  const count = ackEvents().length;
  await act('room.chat', { text: 'Alpha, what are you working on right now?' }, 'human');
  // B38: inside the window it is not offline yet, and nobody says it is
  const early = S.ctx.tasks.list().filter((t) => t.to === 'alpha').at(-1);
  assert.equal(early.checking, true); assert.equal(early.offline, undefined); assert.equal(early.note, "waiting for Alpha's live session");
  await sleep(ACK_MS + 100); on = false;
  assert.equal(ackEvents().length, count, 'no acknowledgement for work nobody has taken');
  const task = S.ctx.tasks.list().filter((t) => t.to === 'alpha').at(-1);
  assert.equal(task.status, 'queued'); assert.equal(task.offline, true); assert.equal(task.note, "waiting: Alpha's session is offline");
  const lines = injects.map((m) => m.item.content[0].text).filter((x) => x.startsWith(`[TASK ${task.id} addressed to Alpha]`));
  assert.equal(lines.length, 2); assert.match(lines[0], /Say nothing/);
  const line = lines[1];
  assert.match(line, /Alpha's live session is offline/); assert.match(line, /Say so in one short line, once/);
  const orb = crewStates({ members: [{ id: 'alpha' }], tasks: [task], events: [], now: Date.now() }).get('alpha');
  assert.equal(orb.state, 'offline'); assert.equal(orb.note, 'Offline, 1 waiting');
  // its session acts (conn-live ... --as alpha): back, one AGENT line, and taking the task clears the offline mark
  await act('task.list', {}, 'alpha');
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'AGENT' && e.data?.event === 'session_back' && e.data.tasks.includes(task.id)));
  await act('task.accept', { id: task.id }, 'alpha');
  assert.equal(S.ctx.tasks.get(task.id).offline, undefined);
  await act('task.deliver', { id: task.id, summary: 'Reviewing the notes.' }, 'alpha');
  delete S.ctx.config.tasks.presence_wait_s;
});

test('addressed spoken and typed turns acknowledge once, in the agent voice, and show thinking', async () => {
  await act('settings.set', { patch: { room: { ack: true } } });
  await S.ctx.acks.warm();
  const cache = fs.readdirSync(path.join(DIR, 'audio')).filter((f) => f.startsWith('ack-'));
  assert.equal(cache.length, ACK_LINES.length * 3);
  // B15: Alpha's live session is here and takes each task as it lands: only then does "On it." play
  let take = true;
  S.ctx.bus.tap((type, p) => { if (take && type === 'task' && p.task.to === 'alpha' && p.task.status === 'queued') act('task.accept', { id: p.task.id }, 'alpha').catch(() => {}); });
  await act('task.list', {}, 'alpha');
  const started = Date.now();
  const event = { type: 'conversation.item.input_audio_transcription.completed', item_id: 'address-1', transcript: 'Alpha, can you check the notes?' };
  await rt([event]); await until(() => ackEvents().length === 1);
  const first = ackEvents()[0];
  assert.ok(Date.parse(first.ts) - started < ACK_MS); assert.equal(first.src, 'alpha'); assert.equal(first.data.voice, 'ash');
  const task = S.ctx.tasks.list().filter((t) => t.to === 'alpha' && t.addressed).at(-1);
  assert.equal(task.status, 'accepted');
  assert.equal(crewStates({ members: [{ id: 'alpha' }], tasks: [task], events: [], now: Date.now() }).get('alpha').state, 'thinking');
  await rt([{ ...event, event_id: 'replayed-transcript' }]); await sleep(30);
  assert.equal(ackEvents().length, 1);
  await fate(first.data.url);
  await act('room.chat', { text: 'Alpha, check the next section please.' }, 'human');
  await until(() => ackEvents().length === 2);
  assert.notEqual(ackEvents()[1].text, first.text); assert.notEqual(ackEvents()[1].data.url, first.data.url);
  assert.deepEqual(fs.readdirSync(path.join(DIR, 'audio')).filter((f) => f.startsWith('ack-')), cache, 'the same prepared audio is reused');
  await fate(ackEvents()[1].data.url);
  S.ctx.tasks.seen(); S.ctx.tasks.watching();
  await act('room.chat', { text: 'Claude, please check this conclusion.' }, 'human');
  await until(() => ackEvents().length === 3);
  assert.equal(ackEvents()[2].data.voice, 'cedar'); await fate(ackEvents()[2].data.url);
  await act('room.chat', { text: 'Neon, check the conclusion in a job.' }, 'human');
  await until(() => ackEvents().length === 4);
  assert.equal(ackEvents()[3].src, 'neon'); assert.equal(ackEvents()[3].data.voice, 'coral'); await fate(ackEvents()[3].data.url);
  take = false;
});

test('acknowledgements skip busy audio, human speech, incidental names, muted agents and the off setting', async () => {
  const count = ackEvents().length;
  const busy = await act('room.say', { text: 'Already speaking.' });
  await act('room.chat', { text: 'Alpha, look at this while it plays.' }, 'human'); await fate(busy.url);
  await rt([{ type: 'input_audio_buffer.speech_started' }]);
  await act('room.chat', { text: 'Alpha, wait while I keep talking.' }, 'human');
  await rt([{ type: 'input_audio_buffer.speech_stopped' }]);
  await act('room.chat', { text: 'I heard Alpha mention this earlier.' }, 'human');
  await act('settings.set', { patch: { participants: [{ id: 'alpha', speak_aloud: false }] } });
  await act('room.chat', { text: 'Alpha, your speech is disabled now.' }, 'human');
  await act('settings.set', { patch: { participants: [{ id: 'alpha', speak_aloud: true }], room: { ack: false } } });
  await act('room.chat', { text: 'Alpha, acknowledgements are off now.' }, 'human');
  await sleep(50); assert.equal(ackEvents().length, count);
});

test('a cold acknowledgement never lands late, and a failed warmup can retry', async () => {
  const p = { id: 'alpha', kind: 'agent', voice: 'ash' }; const spoken = []; let resolve;
  const ctx = { config: { participants: [p] }, state: { counters: {} }, live: () => true,
    store: { stat: async () => null }, bus: { emit() {}, push() {} }, nameOf: (id) => id };
  const acks = createAcknowledgements(ctx, { render: () => new Promise((r) => { resolve = r; }), clone: async (url) => url, issue: (...a) => spoken.push(a) });
  acks.acknowledge({ to: p.id, status: 'working' }, 'turn-1');
  await sleep(ACK_MS + 20); resolve('/audio/late.mp3'); await sleep(10);
  assert.equal(spoken.length, 0);
  let calls = 0;
  const retry = createAcknowledgements(ctx, { render: async () => { calls++; if (calls <= ACK_LINES.length) throw new Error('offline'); return '/audio/ready.mp3'; }, clone: async (url) => url, issue() {} });
  await retry.warm(); await retry.warm(); assert.equal(calls, ACK_LINES.length * 2);
});

test('B15: "On it." waits for someone to take the task: queued past the deadline stays silent, accepted in time plays', async () => {
  const p = { id: 'alpha', kind: 'agent', voice: 'ash' }; const spoken = [];
  const ctx = { config: { participants: [p] }, state: { counters: {} }, live: () => true,
    store: { stat: async () => null }, bus: { emit() {}, push() {} }, nameOf: (id) => id };
  const acks = createAcknowledgements(ctx, { render: async () => '/audio/ack.mp3', clone: async (url) => url, issue: (...a) => spoken.push(a) });
  acks.acknowledge({ to: p.id, status: 'queued' }, 'turn-q');
  await sleep(ACK_MS + 60); assert.equal(spoken.length, 0, 'nobody took it: no promise');
  const t = { to: p.id, status: 'queued' };
  acks.acknowledge(t, 'turn-a'); await sleep(200); assert.equal(spoken.length, 0);
  t.status = 'accepted'; await until(() => spoken.length === 1, ACK_MS);
  acks.acknowledge({ to: p.id, status: 'queued', offline: true }, 'turn-o'); await sleep(ACK_MS + 60);
  assert.equal(spoken.length, 1, 'an offline session never acknowledges');
});

test('artifact.write keeps an explicit title across scans and later edits', async () => {
  const content = '# A different heading\n\nBody.\n';
  const out = await act('artifact.write', { name: 'some-title.md', title: 'Some title', content });
  assert.equal(out.artifact.id, 'some-title.md'); assert.equal(out.artifact.kind, 'markdown'); assert.equal(out.artifact.title, 'Some title');
  assert.equal(fs.readFileSync(path.join(DIR, 'artifacts/some-title.md'), 'utf8'), content);
  fs.writeFileSync(path.join(DIR, 'artifacts/some-title.md'), '# Changed heading\n\nUpdated.');
  await S.ctx.artifacts.scan(); assert.equal(S.ctx.artifacts.find('some-title.md').title, 'Some title');
  const plain = await act('artifact.write', { name: 'source.md', content }); assert.equal(plain.artifact.title, 'A different heading');
});

test('reopen works during the goodbye and after end, preserves history, and cannot be undone by the end timer', async () => {
  const tasks = S.ctx.tasks.list().length; const artifacts = S.ctx.artifacts.list().length;
  await act('room.end', { summary: 'A kept summary.' }, 'human');
  const prior = fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8');
  assert.equal((await act('room.reopen')).status, 'active');
  await sleep(100);
  const state = JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8'));
  assert.equal(state.status, 'active'); assert.ok(!('ended' in state)); assert.equal(state.summary, 'A kept summary.');
  assert.equal(S.ctx.tasks.list().length, tasks); assert.equal(S.ctx.artifacts.list().length, artifacts);
  await S.ctx.store.flush(); assert.ok(fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').startsWith(prior));
  assert.ok(S.ctx.bus.recent.some((e) => e.tag === 'REOPEN'));
  await act('room.end'); await until(() => S.ctx.state.status === 'ended');
  assert.equal((await act('room.reopen', {}, 'human')).status, 'active');
  assert.equal((await act('room.reopen')).note, 'already active');
  const line = await act('room.say', { text: 'We are back.' }); await fate(line.url);
});

test('offline reopen takes the session lock, keeps its event history, and persists the active state', async () => {
  const dir = path.join(TMP, 'offline'); fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'config.json'), '{}');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ status: 'ended', ended: '2026-12-09', counters: { chat: 12 } }));
  const event = `${JSON.stringify({ seq: 1, ts: new Date().toISOString(), src: 'human', tag: 'STT', text: 'Keep this history.', data: { item_id: 'old', text: 'Keep this history.' } })}\n`;
  fs.writeFileSync(path.join(dir, 'events.jsonl'), event);
  const r = await cli('reopen', dir); assert.equal(r.status, 'active');
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(state.status, 'active'); assert.ok(!('ended' in state)); assert.equal(state.counters.chat, 12);
  assert.ok(fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').startsWith(event));
  assert.match(fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8'), /Keep this history/);
  assert.ok(!fs.existsSync(path.join(dir, '.conn-live.lock')));
});
});

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// 10 Dec (Nic: "text / orbs don't collide"): the crew layout keeps every orb and its label off the host and each other
test('layoutCrew: no orb or label overlaps the host, its status line or another orb, in a wide and a narrow pane', () => {
  const LABEL_H = 34;
  const check = (o) => {
    const out = layoutCrew(o);
    const W = Math.max(out.size, crewLabelW(out.size));
    const box = (p) => ({ l: p.x - W / 2, r: p.x + W / 2, t: p.y - out.size / 2, b: p.y + orbLabelTop(out.size * PRESENCE_BOX) + LABEL_H });
    const hits = (a, b) => Math.min(a.r, b.r) > Math.max(a.l, b.l) && Math.min(a.b, b.b) > Math.max(a.t, b.t);
    out.at.forEach((p, i) => {
      const b = box(p);
      const nx = Math.max(b.l, Math.min(o.cx, b.r)), ny = Math.max(b.t, Math.min(o.cy, b.b));
      assert.ok(Math.hypot(nx - o.cx, ny - o.cy) >= o.hostR, `orb ${i} on the host`);
      assert.ok(!hits(b, { l: o.cx - 110, r: o.cx + 110, t: o.cy + o.hostR, b: o.cy + o.hostR + 44 }), `orb ${i} on the host's line`);
      out.at.forEach((q, j) => j > i && assert.ok(!hits(b, box(q)), `orbs ${i} and ${j} overlap`));
      assert.ok(b.l >= 0 && b.r <= o.w, `orb ${i} off the pane`);
    });
    return out;
  };
  const wide = check({ n: 3, cx: 640, cy: 420, w: 1280, top: 44, bottom: 900, hostR: 210, size: 124 });
  assert.equal(wide.size, 124, 'room to spare: full size');
  check({ n: 3, cx: 480, cy: 520, w: 960, top: 44, bottom: 1100, hostR: 210, size: 124 }); // Nic's narrow window, 10 Dec
  check({ n: 3, cx: 306, cy: 300, w: 612, top: 44, bottom: 560, hostR: 108, size: 84 }); // the stage open beside it (Nic's 10 Dec screen)
  check({ n: 4, cx: 270, cy: 230, w: 540, top: 44, bottom: 470, hostR: 108, size: 84 }); // tighter, four agents
});

// B47 (10 Dec, Nic: "the live agent orb could be smaller / better integrated with the other agents"): Conn is one of the
// crew, at most 1.2x an agent's orb, and the orbit leaves the agent who speaks room to step forward
test('B47: the host is at most 1.2x a crew orb, and a speaking orb clears its neighbour on the orbit', () => {
  for (const [orbSize, compact] of [[320, false], [210, false], [160, true]]) {
    const crew = crewSizeFor(orbSize, compact);
    const box = hostBoxFor(crew);
    assert.ok(box / PRESENCE_BOX <= crew * HOST_SCALE + 1, `host ${box / PRESENCE_BOX} vs crew ${crew}`);
    assert.ok(HOST_SCALE <= 1.2);
  }
  for (const o of [{ n: 3, cx: 800, cy: 365, w: 1600, top: 44, bottom: 770, size: 124 }, { n: 3, cx: 270, cy: 400, w: 540, top: 44, bottom: 770, size: 84 }]) {
    const out = layoutCrew({ ...o, hostR: hostBoxFor(o.size) / 2 + 4 });
    // slots -30 and 30 are the two orbs on the right: one above the other
    const gap = out.at[2].y - out.at[1].y;
    const down = orbLabelTop(out.size * PRESENCE_BOX) + 34; // B76: the label starts under the orb's lines
    assert.ok(gap >= down * 1.12 + out.size * 0.42, `speaking orb (x1.12) and its label overlap the one below: ${gap}`);
  }
  // a crew that has to shrink takes the host with it: laid out around the host it will be drawn with (Codex, round-4 review)
  const tight = { n: 4, cx: 270, cy: 230, w: 540, top: 44, bottom: 470, size: 124 };
  const fit = layoutCrew({ ...tight, hostR: hostRFor });
  assert.ok(fit.size < 124);
  assert.deepEqual(fit, layoutCrew({ ...tight, size: fit.size, hostR: hostBoxFor(fit.size) / 2 + 4 }));
});

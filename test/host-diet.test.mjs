// The host's instruction budget and router mode (v1.7, from the 9 Dec evening room: replies grew from 8.3k to 25.3k
// input tokens and 32 of 79 had no cached tokens). Offline: no server, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaults, buildConfig } from '../server/config.mjs';
import { instructions, fittedParts, instructionParts, tokensOf, HOST_BUDGET, maxOutputOf, hostMode, ROUTER_MAX_OUTPUT, mintSession, resumeContext } from '../server/realtime.mjs';
import { doAction } from '../server/actions.mjs';
import { createMemory, MEMORY_VOICE_MAX } from '../server/memory.mjs';
import { createFileStore } from '../server/store.mjs';
import { RefreshGate, refreshUpdate, transcriptionUpdate, REFRESH_MIN_MS, REFRESH_POLL_MS } from '../app/src/lib/voice/logic.ts';
import { roomVocab, vocabPrompt, vocabFor, mintCaptions } from '../server/realtime.mjs';
import { fakeMints } from '../server/providers.mjs';

const words = (n, seed = 'word') => Array.from({ length: n }, (_, i) => `${seed}${i % 37}`).join(' ');

// A busy room an hour in: three named agents, a long brief, a full room memory, twenty attachments with readings,
// forty artifacts, a 25-item agenda, tasks in flight, a whisper, a delivery, two hundred turns said.
function busyRoom({ clock = { t: Date.parse('2026-12-09T18:40:00Z') } } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-diet-'));
  const store = createFileStore(dir);
  const cfg = defaults(dir);
  cfg.title = 'Acme Academy: new design build';
  cfg.participants[0].name = 'Nic';
  cfg.participants.push(
    { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
    { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'antigravity' },
    { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', runtime: 'codex' },
  );
  fs.writeFileSync(path.join(dir, 'brief.md'), `# Acme Academy\n\n${words(1400, 'brief')}\n`);
  fs.mkdirSync(path.join(dir, 'attachments'), { recursive: true });
  for (let i = 0; i < 20; i++) {
    const f = path.join(dir, 'attachments', `shot-${String(i).padStart(2, '0')}.png`);
    fs.writeFileSync(f, 'x');
    fs.utimesSync(f, new Date(clock.t - (20 - i) * 60e3), new Date(clock.t - (20 - i) * 60e3));
  }
  const turns = Array.from({ length: 200 }, (_, i) => ({ kind: 'speech', time: `18:${String(i % 60).padStart(2, '0')}:00`, name: i % 2 ? 'Conn' : 'Nic', text: `turn ${i}: ${words(40, `t${i}-`)}` }));
  const agendaItems = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, status: i < 15 ? 'done' : i === 15 ? 'now' : 'next', text: `Agenda question ${i + 1}: ${words(30, `a${i}-`)}`, outcome: i < 15 ? words(20, `o${i}-`) : '' }));
  const ctx = {
    dir, store, config: cfg, playbook: { body: `# Playbook: think\n\n${words(400, 'play')}` },
    humanId: 'human', directorId: 'director',
    names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {}, status: 'active', started: '2026-12-09T17:00:00.000Z', started_at: '2026-12-09T17:05:00.000Z' },
    saveState() {}, saveStateNow: async () => {},
    now: () => clock.t, live: () => true, requireLive() {},
    nameOf: (id) => cfg.participants.find((p) => p.id === id)?.name || id,
    bus: { turn: { id: 't0', t0: 0 }, emit() {}, push() {}, clients: new Set(), recent: [] },
    agenda: { list: () => agendaItems.map((x) => ({ ...x })), text: () => agendaItems.map((it) => `${it.id}. [${it.status}] ${it.text}`).join('\n') },
    artifacts: { list: () => Array.from({ length: 40 }, (_, i) => ({ id: `doc-${i}.md`, version: 1 })) },
    view: { get: () => ({ stage: { tab: 'doc-39.md', highlight: 'Pricing' } }) },
    reader: { line: (f) => `text: ${f} shows a long screen. ${words(200, 'read')}` },
    tasks: { summary: () => `# Tasks (handoffs in flight; never answer these yourself)\n\n${Array.from({ length: 8 }, (_, i) => `- t${i} queued (Alpha): "${words(25, `k${i}-`)}"`).join('\n')}` },
    record: { list: () => turns, line: (e) => `${e.time} ${e.name}: ${e.text}` },
    joined: new Set(), markStarted: async () => {},
  };
  ctx.memory = createMemory(ctx);
  const cleanup = () => { ctx.memory.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { ctx, clock, turns, agendaItems, cleanup };
}
const hostOf = (ctx) => ctx.config.participants.find((p) => p.id === 'voice');
async function fill(ctx) {
  await ctx.memory.set(`## Facts\n\n${Array.from({ length: 120 }, (_, i) => `- fact ${i}: ${words(25, `m${i}-`)}`).join('\n')}\n`, 'director');
  ctx.memory.setDirector({ state: 'writing', note: 'the overnight plan' }, 'director');
  ctx.memory.setWhisper('Alpha is presenting: stay silent unless Nic names Conn.', 'director');
}
const commonPrefix = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };

test('busy room: the host instructions stay under the budget, every section still there, stable parts first', async (t) => {
  const r = busyRoom();
  try {
    await fill(r.ctx);
    const v = hostOf(r.ctx);
    const resume = await resumeContext(r.ctx);
    const raw = await instructionParts(r.ctx, v, { resume });
    const text = await instructions(r.ctx, v, { resume });
    const parts = await fittedParts(r.ctx, v, { resume });
    assert.ok(tokensOf(text) <= HOST_BUDGET, `host instructions ${tokensOf(text)} tokens, budget ${HOST_BUDGET}`);
    assert.ok(HOST_BUDGET <= 6000);
    t.diagnostic(`busy room: ${tokensOf(raw.map((p) => p.text).join('\n\n'))} tokens built, ${tokensOf(text)} sent: ${parts.map((p) => `${p.name} ${tokensOf(p.text)}`).join(', ')}`);
    // nothing is dropped: each growing list is capped, never removed
    // B168: 15 items done, so the agenda is under way: no roles question (cast), every other section is there
    assert.ok(!parts.some((p) => p.name === 'cast'), 'no cast cue once agenda items are done');
    for (const name of ['persona', 'participants', 'playbook', 'brief', 'room', 'resume', 'attachments', 'memory', 'agenda', 'tasks', 'now']) {
      assert.ok(parts.some((p) => p.name === name && p.text.length > 0), `section ${name} present`);
    }
    // the persona (the host's rules) is never cut
    assert.equal(parts.find((p) => p.name === 'persona').text, raw.find((p) => p.name === 'persona').text);
    assert.match(text, /Hand-offs are silent/);
    // stable first, then volatile, the most volatile (tasks, right now) last
    const names = parts.map((p) => p.name);
    assert.deepEqual(names, ['persona', 'participants', 'playbook', 'brief', 'room', 'resume', 'attachments', 'memory', 'agenda', 'tasks', 'now']);
    const firstVolatile = parts.findIndex((p) => p.volatile);
    assert.ok(parts.slice(0, firstVolatile).every((p) => !p.volatile) && parts.slice(firstVolatile).every((p) => p.volatile));
    // caps: memory head plus a pointer, newest attachments with readings, newest artifacts, folded agenda, newest turns
    const mem = parts.find((p) => p.name === 'memory').text;
    assert.ok(mem.length < MEMORY_VOICE_MAX + 400 && /more characters in room\.md/.test(mem), 'room memory capped with a pointer');
    const att = parts.find((p) => p.name === 'attachments').text;
    assert.match(att, /older not listed/);
    assert.match(att, /shot-19\.png/); assert.doesNotMatch(att, /shot-05\.png/);
    assert.ok(att.indexOf('shot-19.png') < att.indexOf('shot-18.png'), 'newest first');
    const now = parts.find((p) => p.name === 'now').text;
    assert.match(now, /30 older not listed/); assert.match(now, /doc-39\.md/); assert.doesNotMatch(now, /doc-5\.md/);
    assert.doesNotMatch(now, /ago\b/, 'clock times, never "N s ago"');
    const agenda = parts.find((p) => p.name === 'agenda').text;
    assert.match(agenda, /earlier items done/); assert.match(agenda, /16\. \[now\]/); assert.match(agenda, /17\. \[next\]/); assert.match(agenda, /25\. \[next\]|more items in agenda\.md/);
    const res = parts.find((p) => p.name === 'resume').text;
    assert.match(res, /turn 199:/); assert.doesNotMatch(res, /turn 100:/);
  } finally { r.cleanup(); }
});

test('cache design: an unchanged room gives identical text; a change only rewrites the tail; the resume block is frozen', async () => {
  const r = busyRoom();
  try {
    await fill(r.ctx);
    const v = hostOf(r.ctx);
    r.ctx.resumeOf = new Map([['voice', await resumeContext(r.ctx)]]); // as frozen at mint
    const a = await instructions(r.ctx, v);
    r.clock.t += 7 * 60e3; // minutes pass, nothing changes
    const b = await instructions(r.ctx, v);
    assert.equal(a, b, 'byte-identical: a refresh does not bust the cache');
    // more said: the frozen resume does not move (the conversation already holds those turns)
    r.turns.push({ kind: 'speech', time: '18:59:00', name: 'Nic', text: 'a brand new turn' });
    assert.equal(await instructions(r.ctx, v), b);
    // a whisper changes only # Right now, the very end
    r.ctx.memory.setWhisper('New guidance.', 'director');
    const c = await instructions(r.ctx, v);
    assert.ok(commonPrefix(b, c) >= b.indexOf('# Right now'), 'everything before # Right now is still cached');
    // an agenda move keeps persona through room memory
    r.agendaItems[15].status = 'done'; r.agendaItems[16].status = 'now';
    const d = await instructions(r.ctx, v);
    assert.ok(commonPrefix(c, d) >= c.indexOf('# Agenda'));
    // the stable prefix (persona, participants, playbook, brief) is most of a quiet room's instructions
    const parts = await fittedParts(r.ctx, v);
    const stable = parts.filter((p) => !p.volatile).reduce((n, p) => n + tokensOf(p.text), 0);
    assert.ok(stable > tokensOf(d) / 2, `stable prefix ${stable} of ${tokensOf(d)} tokens`);
  } finally { r.cleanup(); }
});

test('router mode: default off; on, a router section replaces the talk-running parts and replies are capped', async () => {
  const r = busyRoom();
  try {
    const v = hostOf(r.ctx);
    assert.equal(defaults().host.mode, 'conversational');
    assert.equal(hostMode(r.ctx.config), 'conversational');
    assert.equal(maxOutputOf(r.ctx.config, v), 'inf');
    const conv = await instructions(r.ctx, v);
    assert.doesNotMatch(conv, /# Router mode/);
    assert.match(conv, /# Opening and closing/);

    r.ctx.config.host = { mode: 'router' };
    assert.equal(maxOutputOf(r.ctx.config, v), ROUTER_MAX_OUTPUT);
    const router = await instructions(r.ctx, v);
    assert.match(router, /# Router mode/);
    assert.match(router, /Route by tool calls/);
    assert.match(router, /at most one short sentence/);
    assert.match(router, /Never narrate/);
    assert.match(router, /Never answer for an agent/);
    assert.match(router, new RegExp(`capped at ${ROUTER_MAX_OUTPUT} tokens`));
    assert.doesNotMatch(router, /# Opening and closing|# The loop, for every topic/);
    assert.match(router, /# Hard rules[\s\S]*# Tools[\s\S]*# Router mode[\s\S]*# Participants/, 'the router section sits in the stable prefix');
    assert.ok(tokensOf(router) < tokensOf(conv));

    // a panel voice is never capped; an explicit cap wins
    const panel = { id: 'panel', kind: 'voice', name: 'Echo', model: 'gpt-realtime-2.1', voice: 'ash' };
    r.ctx.config.participants.push(panel);
    assert.equal(maxOutputOf(r.ctx.config, panel), 'inf');
    assert.doesNotMatch(await instructions(r.ctx, panel), /# Router mode/);
    r.ctx.config.host = { mode: 'router', max_output_tokens: 250 };
    assert.equal(maxOutputOf(r.ctx.config, v), 250);

    // the refresh path carries the cap, so a toggle applies to the live session
    const got = await doAction(r.ctx, 'voice.instructions', {}, { channel: 'app', by: 'human' });
    assert.equal(got.max_output_tokens, 250);
    assert.match(got.instructions, /# Router mode/);

    // the mint sets it on the session (fake provider: no network)
    const prev = process.env.CONN_LIVE_FAKE_PROVIDERS; process.env.CONN_LIVE_FAKE_PROVIDERS = '1';
    const events = []; r.ctx.bus.emit = (src, tag, text, o) => events.push({ tag, text, data: o?.data });
    try {
      const m = await mintSession(r.ctx);
      assert.equal(m.max_output_tokens, 250); assert.equal(m.mode, 'router');
      const c = events.find((e) => e.tag === 'CONNECT');
      assert.match(c.text, /router \(replies capped at 250 tokens\)/); assert.equal(c.data.max_output_tokens, 250);
      assert.equal(r.ctx.resumeOf.get('voice'), await resumeContext(r.ctx), 'the resume block is frozen at mint');
    } finally { if (prev === undefined) delete process.env.CONN_LIVE_FAKE_PROVIDERS; else process.env.CONN_LIVE_FAKE_PROVIDERS = prev; }
  } finally { r.cleanup(); }
});

test('router mode config is validated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-diet-cfg-'));
  try {
    assert.equal(buildConfig(dir, { host: { mode: 'router' } }).config.host.mode, 'router');
    assert.equal(buildConfig(dir, {}).config.host.mode, 'conversational');
    assert.throws(() => buildConfig(dir, { host: { mode: 'loud' } }), /host\.mode must be one of/);
    assert.throws(() => buildConfig(dir, { host: { mode: 'router', max_output_tokens: 5000 } }), /host\.max_output_tokens/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('instruction refreshes coalesce: one per interval, never during speech, a whisper waits only for the speech', () => {
  let t = 100_000; let busy = false;
  const g = new RefreshGate(() => busy, REFRESH_MIN_MS, () => t);
  assert.equal(g.wait(), 0, 'the first refresh goes at once');
  g.sent();
  t += 3000;
  assert.equal(g.wait(), REFRESH_MIN_MS - 3000, 'the next waits out the interval');
  assert.equal(g.wait(true), 0, 'a whisper does not wait for the interval');
  busy = true;
  assert.equal(g.wait(true), REFRESH_POLL_MS, 'nothing goes while someone speaks');
  assert.equal(g.wait(), REFRESH_POLL_MS);
  busy = false; t += REFRESH_MIN_MS;
  assert.equal(g.wait(), 0);
  // the same text is never sent twice; the cap rides along
  const first = refreshUpdate(undefined, 'abc', 400);
  assert.deepEqual(first.event, { type: 'session.update', session: { type: 'realtime', instructions: 'abc', max_output_tokens: 400 } });
  assert.equal(refreshUpdate(first.key, 'abc', 400), null);
  assert.ok(refreshUpdate(first.key, 'abc', 'inf'), 'a mode toggle is a change');
  assert.ok(refreshUpdate(first.key, 'abcd', 400));
});

// B11 (10 Dec): "contest list run free 10 December" for "test list round 3", "FinOst" for "thin host"
test('room vocabulary: artifact titles and names, agenda items and cast parts reach every recognizer, under 1,000 characters', async () => {
  const r = busyRoom();
  const prev = process.env.CONN_LIVE_FAKE_PROVIDERS; process.env.CONN_LIVE_FAKE_PROVIDERS = '1';
  try {
    r.ctx.config.transcription.vocab = ['Globex'];
    const arts = Array.from({ length: 60 }, (_, i) => ({ id: `doc-${i}.md`, name: `doc-${i}.md`, version: 1, at: `2026-12-10T05:${String(i % 60).padStart(2, '0')}:00.000Z` }));
    arts.push({ id: 'test-list-round-3.md', name: 'test-list-round-3.md', title: 'Conn test list, round 3', version: 1, at: '2026-12-10T06:40:00.000Z' });
    arts.push({ id: 'thin-host-benchmark.md', name: 'thin-host-benchmark.md', version: 1, at: '2026-12-10T06:41:00.000Z' });
    r.ctx.artifacts = { list: () => arts };
    await r.ctx.memory.set('## Cast\n\n- Alpha: presenter, builder\n- Neon: critic\n', 'director');
    const vocab = await roomVocab(r.ctx);
    assert.deepEqual(vocab.slice(0, 2), ['Nic', 'Conn'], 'names first');
    for (const w of ['Conn test list, round 3', 'test list round 3', 'thin host benchmark', 'presenter', 'critic', 'Globex']) assert.ok(vocab.includes(w), w);
    assert.ok(!vocab.includes('doc 0'), 'only the newest 20 artifacts');
    assert.ok(vocab.length <= 100);
    const prompt = vocabPrompt(vocab);
    assert.ok(prompt.length <= 1000 && prompt.startsWith('Vocabulary: Nic, Conn'));
    assert.match(prompt, /thin host benchmark/);
    // the host's session and the live captions are minted with it
    fakeMints.length = 0;
    await mintSession(r.ctx);
    const host = fakeMints.at(-1).audio.input.transcription;
    assert.equal(host.prompt, prompt);
    await mintCaptions(r.ctx);
    const cap = fakeMints.at(-1).audio.input.transcription;
    assert.equal(cap.prompt, prompt); assert.ok(cap.keywords.includes('test list round 3'));
    // the refresh reads it from voice.instructions: the host only, captions input without its format
    const out = await doAction(r.ctx, 'voice.instructions', {}, { channel: 'app', by: 'human' });
    const res = out.result ?? out;
    assert.deepEqual(res.transcription, { model: 'gpt-transcribe', prompt });
    assert.equal(res.captions_input.transcription.prompt, prompt); assert.equal(res.captions_input.format, undefined);
    assert.equal(res.captions_input.turn_detection, null);
    assert.deepEqual(await vocabFor(r.ctx, r.ctx.config.participants.find((p) => p.id === 'director')), {});
    r.ctx.config.transcription.enabled = false;
    assert.deepEqual(await vocabFor(r.ctx, hostOf(r.ctx)), {}, 'transcription off: nothing to refresh');
  } finally { if (prev === undefined) delete process.env.CONN_LIVE_FAKE_PROVIDERS; else process.env.CONN_LIVE_FAKE_PROVIDERS = prev; r.cleanup(); }
});

test('vocabulary refresh: its own session.update, sent only when the vocabulary changed; the instructions update is unchanged', () => {
  const tr = { transcription: { model: 'gpt-transcribe', prompt: 'Vocabulary: Nic, Conn' } };
  const first = transcriptionUpdate(undefined, 'realtime', tr);
  assert.deepEqual(first.event, { type: 'session.update', session: { type: 'realtime', audio: { input: tr } } });
  assert.equal(transcriptionUpdate(first.key, 'realtime', { transcription: { ...tr.transcription } }), null);
  assert.ok(transcriptionUpdate(first.key, 'realtime', { transcription: { model: 'gpt-transcribe', prompt: 'Vocabulary: Nic, Conn, thin host' } }));
  assert.equal(transcriptionUpdate(undefined, 'realtime', undefined), null);
  assert.equal(transcriptionUpdate(undefined, 'transcription', { transcription: { model: 'gpt-live-transcribe', keywords: ['Nic'] } }).event.session.type, 'transcription');
  assert.deepEqual(refreshUpdate(undefined, 'abc', 400).event, { type: 'session.update', session: { type: 'realtime', instructions: 'abc', max_output_tokens: 400 } });
});

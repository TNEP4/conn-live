// S15 (17 Dec, Test 3) server fixes: B202 the agenda keeper never reopens someone else's close and reads praise after
// the asked change as done, B203 image questions skip what the chat already holds, B204 a spoken delivery posts nothing,
// B205 a room block's chat lines, B207 the director's 15 s first-line window, B208 a live session's say waits for the
// human's turn, B209 his own controls are no manual fix, B210 a chime barge with words is no flag, B211 the host's
// tools come first. A real server on a port in 4980-4989 for the live parts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s15-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;
const K = await import('../server/agenda-keeper.mjs');
const A = await import('../server/attachments.mjs');
const D = await import('../server/diagnose.mjs');
const F = await import('../server/floor.mjs');
const SC = await import('../scripts/scorecard.mjs');
const { parseDirectives, validateDirectives, playDirectives } = await import('../server/directives.mjs');
const { landResult } = await import('../server/named-agents.mjs');
const { createTasks } = await import('../server/tasks.mjs');
const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(30); } }

// ---------- B202: the keeper's rules ----------

test('B202: a close someone else made is reopened only on the human\'s own words; the keeper\'s own close it may undo', () => {
  const agenda = [{ id: 1, status: 'done', text: 'Multi-step', outcome: 'All three' }, { id: 3, status: 'done', text: 'Bubbles', outcome: 'Lanes good' }, { id: 4, status: 'now', text: 'Wrap' }];
  const closedBy = new Map([[3, 'Claude'], [1, 'keeper']]);
  const reopen = (o = {}) => K.refusal({ op: 'reopen', item: 3, asked: false, ...o }, { agenda, closedBy, turn: o.turn ?? '' });
  // Test 3, 08:58:54: "Does it check out, Claude? Is that correct?" reopened 3 seven seconds after Claude closed it
  assert.match(reopen({ turn: 'Does it check out, Claude? Is that correct?' }), /item 3 was closed by Claude: only the human reopens it/);
  assert.match(reopen({ asked: true, turn: 'Does it check out, Claude? Is that correct?' }), /closed by Claude/, 'the model saying he asked is not enough');
  assert.match(reopen({ turn: 'Wait, the bubbles are not done.' }), /closed by Claude/, 'his words, but the model did not say he asked');
  assert.equal(reopen({ asked: true, turn: 'Wait, the bubbles are not done, I have more.' }), null);
  assert.equal(reopen({ asked: true, turn: "Let's go back to the bubbles." }), null);
  assert.equal(K.refusal({ op: 'reopen', item: 1, asked: false }, { agenda, closedBy, turn: 'Hmm, one more thing on that.' }), null, 'its own close, it may undo');
  assert.equal(K.refusal({ op: 'reopen', item: 3, asked: false }, { agenda }), null, 'no record of who closed it: the old rule (offline, replays)');
  assert.ok(K.REOPEN_ASK.test("it isn't finished")); assert.ok(!K.REOPEN_ASK.test('Is that correct?'));
  assert.match(K.keeperPrompt({ human: 'Nic' }), /An item someone else closed \(the director, the host, Nic\) stays closed/);
});

test('B202: praise right after the asked change landed on screen is worth a look; the log shows the screen change', () => {
  const kinds = { human: 'human', voice: 'voice', director: 'agent' };
  const log = K.roomLog({ nameOf: (id) => ({ human: 'Nic', voice: 'Conn', director: 'Claude' })[id], kindOf: (id) => kinds[id] });
  const t0 = Date.parse('2026-12-17T07:50:33.000Z'); const ts = (s) => new Date(t0 + s * 1000).toISOString();
  log.apply({ ts: ts(0), src: 'human', tag: 'STT', text: 'Hey Conn, open up the agenda, then turn light mode, then open the chat.', data: { text: 'Hey Conn, open up the agenda, then turn light mode, then open the chat.' } });
  log.apply({ ts: ts(3.0), src: 'voice', tag: 'TOOL', text: 'show_agenda open=true', data: { action: 'agenda.show', tool: 'show_agenda', ok: true } });
  log.apply({ ts: ts(3.1), src: 'voice', tag: 'TOOL', text: 'set_ui theme="light"', data: { action: 'ui.set', tool: 'set_ui', ok: true } });
  log.apply({ ts: ts(3.2), src: 'voice', tag: 'TOOL', text: 'set_view panel="chat"', data: { action: 'view.set', tool: 'set_view', ok: true } });
  log.apply({ ts: ts(4), src: 'human', tag: 'ACTION', text: 'view.focus target="chat"', data: { action: 'view.focus', ok: true } }); // his own click: not work landing
  log.apply({ ts: ts(5), src: 'voice', tag: 'TOOL', text: 'set_view panel="nope"', data: { action: 'view.set', ok: false } }); // refused: nothing changed
  const lines = log.tail(t0 + 7000);
  const screen = lines.filter((l) => /changed the screen/.test(l));
  assert.deepEqual(screen, ['[done] Conn changed the screen: show_agenda open=true; set_ui theme="light"; set_view panel="chat"'], 'one reply\'s three calls are one line');
  assert.equal(log.doneAt, t0 + 3200);
  assert.ok(K.praiseAfterWork('Sweet.', log.doneAt, t0 + 7000), 'Test 3, 08:50:40: "Sweet." four seconds after');
  assert.ok(K.praiseAfterWork('Nice, love it', log.doneAt, t0 + 7000));
  assert.ok(!K.praiseAfterWork('Sweet.', log.doneAt, t0 + 3200 + K.KEEPER_PRAISE_MS + 1), 'long after: not a reaction to it');
  assert.ok(!K.praiseAfterWork('Now could you switch to telemetry?', log.doneAt, t0 + 7000));
  assert.ok(!K.worthAsking('Sweet.', [], 'Nic'), 'the word filter alone would skip it');
  assert.match(K.keeperPrompt({ human: 'Nic' }), /Praise right after work Nic asked for landed .*close the item whose work that was/);
});

// ---------- B203: image questions ----------

test('B203: questions the chat already holds (the message an image rides with, an earlier proposal) are not new', () => {
  const chat = [
    { who: 'human', text: '@Claude - what does the green bubble mean on an orb? [attached: image.png]' },
    { who: 'system', text: '**A question from image-mxr9hr1h.png** is not on the agenda yet:\n\n1. Claude - what does the green bubble mean on an orb?' },
    { who: 'director', text: '@Nic It is the unread-chat dot. Why does it stay? Because you have not opened the chat.' },
    { who: 'human', text: 'A private one: how much is Pro?', private: true },
  ];
  const qs = A.chatQuestions(chat);
  assert.ok(qs.includes('Claude - what does the green bubble mean on an orb?'));
  assert.ok(qs.includes('Why does it stay?'), 'each sentence of a message');
  assert.deepEqual(A.freshQuestions(['Claude - what does the green bubble mean on an orb?', 'Why does it stay?', 'How much is Pro per seat?'], qs), ['How much is Pro per seat?'], 'a private thread is not the room chat');
});

test('B203: a shot of the composer proposes nothing; a new question in a shot still is', async () => {
  const emitted = []; const posted = []; const chat = [{ id: 'c1', who: 'human', text: '@Claude - what does the green bubble mean on an orb?', via: 'chat' }];
  const ctx = {
    config: { attachments: {} }, humanId: 'human', names: { human: 'Nic', director: 'Claude' }, now: () => Date.now(), live: () => true, attachBatchMs: 30,
    store: { list: async () => [], writeJson: async () => {} },
    jobs: { start: ({ work, onDone }) => { Promise.resolve().then(() => work()).then((r) => onDone({ result: r }, true), (e) => onDone({ result: e.message }, false)); return { id: 'j1' }; } },
    bus: { emit: (src, tag, text, o) => emitted.push({ src, tag, text, data: o?.data }) },
    inject: () => {}, sysItem: (t) => t,
    agenda: { list: () => [{ id: 1, text: 'Multi-step', status: 'now' }], addItems: async () => ({ added: [] }) },
    chatList: () => chat, chatPost: (m) => { posted.push(m); return { id: `p${posted.length}`, ...m }; },
  };
  const reader = A.createReader(ctx);
  await reader.read('image-mxr9hr1h.png', Buffer.from('PNG FAKE-QUESTIONS:Claude - what does the green bubble mean on an orb?'));
  const v = await until(() => emitted.find((e) => e.tag === 'VISION' && /in image-mxr9hr1h\.png/.test(e.text)));
  assert.match(v.text, /1 question in image-mxr9hr1h\.png \(1 already in the chat\): all already in the chat/);
  assert.equal(posted.length, 0, 'no "A question from image ... is not on the agenda yet"');
  await reader.read('image-2.png', Buffer.from('PNG FAKE-QUESTIONS:Claude - what does the green bubble mean on an orb?|How much does Pro cost per seat?'));
  const v2 = await until(() => emitted.find((e) => e.tag === 'VISION' && /in image-2\.png/.test(e.text)));
  assert.match(v2.text, /proposed in the chat/);
  assert.equal(posted.length, 1); assert.match(posted[0].text, /How much does Pro cost per seat\?/); assert.doesNotMatch(posted[0].text, /green bubble/);
});

// ---------- B204: a spoken delivery posts nothing ----------

function room() {
  const events = []; const chat = []; const injects = [];
  const people = [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true, voice: 'marin' },
    { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' },
    { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash', attached: true },
    { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', runtime: 'codex', voice: 'cedar' },
  ];
  const ctx = {
    config: { participants: people, tasks: {}, brain: { runtime: 'claude-code' } },
    directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {}, status: 'active' }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {},
    nameOf: (id) => people.find((p) => p.id === id)?.name || id,
    store: { readText: async () => '', append: async () => {} },
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: () => {}, clients: new Set() },
    inject: (item, respond) => { injects.push({ text: item.content?.[0]?.text || '', respond }); },
    sysItem: (text) => ({ type: 'message', role: 'system', content: [{ type: 'input_text', text }] }),
    chatPost: (m) => {
      const msg = { time: new Date().toISOString(), id: m.id || `c${chat.length + 1}`, ...m };
      const i = chat.findIndex((x) => x.id === msg.id);
      if (msg.gone) { if (i >= 0) chat.splice(i, 1); } else if (i >= 0) chat[i] = msg; else chat.push(msg);
      return msg;
    },
    chatList: () => chat,
    artifacts: { list: () => [] },
    agentSeen: new Map([['alpha', Date.now()]]),
    jobs: { cancel: () => true, get: () => null },
  };
  return { ctx, events, chat, injects };
}

test('B204: Alpha said its lines, then delivered "Said aloud: ...": nothing in the chat; a written answer with more still posts', async () => {
  const r = room();
  r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j1' });
  const ask = 'Caption test: say aloud, in your own voice, three plain sentences about what Alpha does for referrals. No chat line, no screen.';
  const { task } = await r.ctx.tasks.create({ to: 'alpha', ask }, 'director');
  await r.ctx.tasks.accept(task.id, 'alpha');
  assert.equal(r.ctx.tasks.voicedTarget('alpha', null), task.id, 'its room.say, for the one task it holds');
  r.ctx.tasks.noteVoiced('alpha', task.id, 'For referrals, I design how Alpha families bring other families to the school.');
  await r.ctx.tasks.deliver(task.id, { summary: 'Said aloud: three sentences on Alpha and referrals.' }, 'alpha');
  assert.equal(r.chat.length, 0, 'no "Said aloud: ..." line (it lit the unread dot in Test 3)');
  assert.equal(r.ctx.tasks.get(task.id).status, 'delivered');
  assert.equal(r.injects.at(-1).respond, 'no'); assert.match(r.injects.at(-1).text, /Alpha said it aloud in its own voice\. Say nothing about it/);

  // the same words again in the summary: nothing either
  const t2 = (await r.ctx.tasks.create({ to: 'alpha', ask: 'Say the pilot date.' }, 'director')).task;
  await r.ctx.tasks.accept(t2.id, 'alpha');
  r.ctx.tasks.noteVoiced('alpha', t2.id, 'The pilot went live in November.');
  await r.ctx.tasks.deliver(t2.id, { summary: 'The pilot went live in November.' }, 'alpha');
  assert.equal(r.chat.length, 0);

  // a line about something else, then a written answer: that answer is posted
  const t3 = (await r.ctx.tasks.create({ to: 'alpha', ask: 'Compare the tiers.' }, 'human')).task;
  await r.ctx.tasks.accept(t3.id, 'alpha');
  r.ctx.tasks.noteVoiced('alpha', r.ctx.tasks.voicedTarget('alpha', null), 'On it, two minutes.');
  const long = 'Three tiers. Basic at $9 has no export; Pro at $29 adds export and SSO; Team at $79 adds seats and audit logs.';
  await r.ctx.tasks.deliver(t3.id, { summary: long }, 'alpha');
  assert.equal(r.chat.length, 1); assert.equal(r.chat[0].text, long);

  // two tasks held, no task named: the line is for neither (never a guess)
  const a = (await r.ctx.tasks.create({ to: 'alpha', ask: 'One.' }, 'human')).task; const b = (await r.ctx.tasks.create({ to: 'alpha', ask: 'Two.' }, 'human')).task;
  await r.ctx.tasks.accept(a.id, 'alpha'); await r.ctx.tasks.accept(b.id, 'alpha');
  assert.equal(r.ctx.tasks.voicedTarget('alpha', null), null);
  assert.equal(r.ctx.tasks.voicedTarget('alpha', b.id), b.id);
  assert.equal(r.ctx.tasks.voicedTarget('director', b.id), null, 'never another agent\'s task');
});

test('B204: a Codex job that said its lines (room block say) posts no copy of them; its job card goes', async () => {
  const r = room();
  r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j2' });
  const { task } = await r.ctx.tasks.create({ to: 'codex', ask: 'Caption test: three sentences on how you review code, aloud.' }, 'director');
  await until(() => r.ctx.tasks.get(task.id).owner === 'job:j2');
  r.chat.push({ id: 'job-j2', who: 'codex', text: 'Caption test', status: 'running', job: 'j2' });
  const said = 'I start by checking what the change should do for the user. Then I trace the code. If I find a bug, I explain how to reproduce it.';
  await r.ctx.tasks.deliver(task.id, { summary: said, aloud: true, plan: { plan: [{ say: said }], release: true } }, 'job:j2');
  assert.equal(r.chat.length, 0, 'Test 3, 08:52:18: the spoken lines were posted too');
  assert.match(r.injects.at(-1).text, /Codex is saying it aloud in its own voice\. Say nothing/);
});

// ---------- B205: a room block's chat lines ----------

test('B205: the room block takes one chat line or a list; each is checked', () => {
  const p = parseDirectives('```room\n{"chat": ["🫧 Up we go.", "🫧 Floating higher.", "🫧 Pop!"], "release": true}\n```');
  assert.deepEqual(p.problems, []); assert.deepEqual(p.directives.chat, ['🫧 Up we go.', '🫧 Floating higher.', '🫧 Pop!']);
  assert.deepEqual(validateDirectives({ chat: 'One line.' }).chat, ['One line.'], 'a string is one line, and a block of chat alone is not empty');
  const bad = (obj) => { const problems = []; validateDirectives(obj, problems); return problems.join('; '); };
  assert.match(bad({ chat: [] }), /chat must be a string or a list of 1 to 10/);
  assert.match(bad({ chat: ['ok', ''] }), /chat\[1\] must be a non-empty string/);
  assert.match(bad({ chat: Array.from({ length: 11 }, (_, i) => `l${i}`) }), /1 to 10/);
  assert.match(bad({ chat: ['x'.repeat(2001)] }), /too long/);
  assert.match(bad({ chats: ['x'] }), /"chats" is not a known field/);
});

// ---------- B209: his own controls are no manual fix ----------

test('B209: opening the chat to type and muting are his own controls, not fixing a request by hand', () => {
  const dir = path.join(TMP, 'sc'); fs.mkdirSync(dir, { recursive: true });
  const T0 = Date.parse('2026-12-17T07:51:00.000Z'); let seq = 0; const ev = [];
  const at = (s, src, tag, text, data) => ev.push({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  const turn = (s0, s1, id, text) => { at(s0, 'human', 'VAD', 'speech started', { item_id: id }); at(s1, 'human', 'VAD', 'speech stopped', { item_id: id }); at(s1 + 0.3, 'human', 'STT', text, { item_id: id, text }); };
  // A: a view ask, then he opens the chat to type (view.focus chat and its LAYOUT line)
  turn(0, 2, 'iA', 'Conn, can you switch to the stage?');
  at(2.5, 'voice', 'RT', 'audio started');
  at(9, 'human', 'LAYOUT', 'orb side, stage hidden, panel open; panel chat'); at(9, 'human', 'ACTION', 'view.focus target="chat"', { action: 'view.focus', args: { target: 'chat', expected_rev: 9 }, ok: true });
  // B: a view ask, then he mutes and unmutes himself
  turn(60, 62, 'iB', 'Conn, open the telemetry tab.');
  at(62.5, 'voice', 'RT', 'audio started');
  at(70, 'human', 'UI', 'Nic is muted, listening', { mute: true }); at(70, 'human', 'ACTION', 'ui.set mute=true', { action: 'ui.set', args: { mute: true }, ok: true });
  at(72, 'human', 'ACTION', 'ui.set mute=false', { action: 'ui.set', args: { mute: false }, ok: true });
  // C: a view ask he really made himself: still a manual fix
  turn(120, 122, 'iC', 'Conn, close the side panel.');
  at(130, 'human', 'LAYOUT', 'orb full, stage hidden, panel hidden'); at(130, 'human', 'ACTION', 'view.set patch={}', { action: 'view.set', args: { patch: { layout: { panel: 'hidden' } } }, ok: true });
  at(200, 'director', 'END', 'session ended');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'B209', participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }, { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }] }));
  fs.writeFileSync(path.join(dir, 'events.jsonl'), `${ev.map((e) => JSON.stringify(e)).join('\n')}\n`);
  const reqs = SC.run(dir).detail.requests;
  assert.equal(reqs.length, 3);
  assert.equal(reqs[0].manual_fix, undefined, 'opening the chat to type');
  assert.equal(reqs[1].manual_fix, undefined, 'mute and unmute');
  assert.ok(reqs[2].manual_fix, 'hiding the panel he asked to close is still a fix');
  assert.ok(SC.notAFix(ev.find((e) => e.tag === 'LAYOUT' && /panel chat/.test(e.text)), ev), 'the LAYOUT line of his chat click');
  assert.ok(!SC.notAFix({ tag: 'ACTION', src: 'human', data: { action: 'ui.set', args: { theme: 'dark' } } }, ev), 'a theme change is a view he made');
});

// ---------- B210: chime barge only without words ----------

test('B210: a barge right after a chat line is flagged only when it had no words', () => {
  const T0 = Date.parse('2026-12-17T07:56:48.000Z'); let seq = 0;
  const ev = (s, src, tag, text, data) => ({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  const opts = { human: 'human', host: 'voice', names: ['Nic', 'Conn', 'Claude'], nameOf: (id) => ({ voice: 'Conn', director: 'Claude' })[id] || id };
  // Test 3, 08:56:49: Claude's chat line, Nic cuts in 0.6 s later and says "Now do it."
  const real = [ev(0.4, 'director', 'CHAT', 'Claude: Round one, bubble one, from Claude.'), ev(1, 'human', 'BARGE', 'Nic cut in'), ev(1, 'human', 'VAD', 'speech started', { item_id: 'i1' }),
    ev(2, 'human', 'VAD', 'speech stopped', { item_id: 'i1' }), ev(3, 'human', 'STT', 'Now do it.', { item_id: 'i1', text: 'Now do it.' }), ev(30, 'human', 'STT', 'ok', { text: 'ok' })];
  assert.deepEqual(D.diagnose(real, opts).filter((h) => h.code === 'chime-barge'), []);
  // the same, but the turn had no words: an empty transcript, or none at all
  seq = 0;
  const empty = [ev(0.4, 'director', 'CHAT', 'Claude: Logged.'), ev(1, 'human', 'BARGE', 'Nic cut in'), ev(1, 'human', 'VAD', 'speech started', { item_id: 'i2' }),
    ev(1.5, 'human', 'VAD', 'speech stopped', { item_id: 'i2' }), ev(2, 'human', 'RT', 'a turn was transcribed as nothing', { item_id: 'i2', empty_transcript: true })];
  const h = D.diagnose(empty, opts).filter((x) => x.code === 'chime-barge');
  assert.equal(h.length, 1); assert.match(h[0].text, /Claude's chat line came 0\.6 s before the barge, and the barge had no words \(the turn transcribed as nothing\)/);
  assert.equal(h[0].ts, empty[1].ts);
  seq = 0;
  const none = [ev(0.4, 'director', 'CHAT', 'Claude: Logged.'), ev(1, 'human', 'BARGE', 'Nic cut in'), ev(1, 'human', 'VAD', 'speech started', { item_id: 'i3' }),
    ev(1.5, 'human', 'VAD', 'speech stopped', { item_id: 'i3' }), ev(20, 'voice', 'RT', 'something later')];
  assert.match(D.diagnose(none, opts).find((x) => x.code === 'chime-barge').text, /no transcript came/);
  // a long turn: its transcript comes 20 s after the barge, after the speech stopped: words, no flag
  seq = 0;
  const long = [ev(0.4, 'director', 'CHAT', 'Claude: Logged.'), ev(1, 'human', 'BARGE', 'Nic cut in'), ev(1, 'human', 'VAD', 'speech started', { item_id: 'i4' }),
    ev(21, 'human', 'VAD', 'speech stopped', { item_id: 'i4' }), ev(22, 'human', 'STT', 'So what felt off was the flashing.', { item_id: 'i4', text: 'So what felt off was the flashing.' }), ev(40, 'voice', 'RT', 'x')];
  assert.deepEqual(D.diagnose(long, opts).filter((x) => x.code === 'chime-barge'), []);
});

// ---------- B211: the host calls the tool first ----------

test('B211: the host\'s rules and screen tools say: the call first, no opener, the screen is the answer (B143 kept)', () => {
  const persona = fs.readFileSync(path.join(ROOT, 'server/persona.md'), 'utf8');
  assert.match(persona, /A screen ask is answered by the tool call alone: call it first, no word before it \(never "Sure, switching over", "Got it, let me"\) and none after: the screen changing is the answer\./);
  const src = fs.readFileSync(path.join(ROOT, 'server/actions.mjs'), 'utf8');
  assert.match(src, /name: 'set_view'[^\n]*Call it first, with no words before it and none after: the screen changing is the answer\./);
  assert.match(src, /name: 'set_ui'[^\n]*Call it first, with no words before it\./);
  assert.match(src, /name: 'show_agenda'[^\n]*Call it with no words before it\./);
});

// ---------- B206, B207: the director's guide ----------

test('B206, B207: the skills carry the chat-and-aloud rule and the command card; the director has 15 s to start', () => {
  const dir = fs.readFileSync(path.join(ROOT, 'skill/SKILL.md'), 'utf8');
  const agent = fs.readFileSync(path.join(ROOT, 'skill/agent/SKILL.md'), 'utf8');
  assert.match(dir, /Written to you, answer both ways \(B206\)/);
  assert.match(dir, /Run every command from the session folder, with no folder\nargument/);
  assert.match(dir, /"aloud":false\}'   # aloud is a boolean/); assert.match(dir, /respond: "now", "when_idle" or "no" \(a string\), or left out/);
  assert.match(dir, /conn-live do agenda\.set_item '\{"item":3,"status":"done"/);
  assert.match(agent, /An answer to what they wrote to you in the chat .* Both \(B206\)/);
  assert.match(agent, /Live session command card \(B207\)/);
  assert.equal(F.DIRECTOR_FIRST_LINE_MS, 15_000); assert.equal(F.FIRST_LINE_MS, 10_000);
  const ctx = { directorId: 'director' };
  assert.equal(F.firstLineMs(ctx, 'director'), 15_000); assert.equal(F.firstLineMs(ctx, 'alpha'), 10_000);
  assert.equal(F.firstLineMs({ ...ctx, firstLineMs: 40 }, 'director'), 40, 'tests still set their own');
});

// ---------- the live room ----------

let S; let ctx;
const DIRECTOR = { channel: 'cli' };
const events = (tag, f = () => true) => ctx.bus.recent.filter((e) => e.tag === tag && f(e));
before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Multi-step\n2. Captions\n3. Bubbles\n4. Wrap\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S15 room', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
    { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
    { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', runtime: 'codex', voice: 'cedar' }] }));
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4980 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx;
  await ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B202 live: "Sweet." after the asked screen change is judged with it in the log; the director\'s close is not reopened by a check', async () => {
  const inputs = []; const decisions = [];
  const brain = { model: 'given', decide: async (turn, input) => { inputs.push({ turn, input }); return { ...(decisions.shift() || { op: 'none', reason: 'none' }), cost_usd: 0 }; } };
  ctx.agendaKeeper?.stop?.();
  const keeper = K.createAgendaKeeper(ctx, { brain, settleMs: 0 });
  await doAction(ctx, 'agenda.set_item', { item: 1, status: 'now' }, DIRECTOR);
  for (const [text, action] of [['show_agenda open=true', 'agenda.show'], ['set_ui theme="light"', 'ui.set'], ['set_view panel="chat"', 'view.set']]) ctx.bus.emit('voice', 'TOOL', text, { data: { action, tool: text.split(' ')[0], ok: true } });
  decisions.push({ changes: [{ op: 'close', item: 1, outcome: 'One ask did the agenda, light mode and the chat.', reason: 'Nic: Sweet.' }] });
  const k1 = await keeper.onTurn({ text: 'Sweet.', item_id: 'item_s1', seq: 1, lines: [] });
  assert.ok(k1, 'praise right after the change is worth a look');
  assert.match(inputs[0].input.lines.join('\n'), /\[done\] Conn changed the screen: show_agenda open=true; set_ui theme="light"; set_view panel="chat"/);
  assert.equal(k1.result, 'done', JSON.stringify(k1.results)); assert.equal(ctx.agenda.find(1).status, 'done');
  // Claude closes 3 and starts 4; "Does it check out, Claude? Is that correct?" brings a reopen from the model: refused
  await doAction(ctx, 'agenda.set_item', { item: 3, status: 'now' }, DIRECTOR);
  await doAction(ctx, 'agenda.set_item', { item: 3, status: 'done', outcome: 'Lanes good; a burst from one agent flashes.' }, DIRECTOR);
  await doAction(ctx, 'agenda.set_item', { item: 4, status: 'now' }, DIRECTOR);
  decisions.push({ changes: [{ op: 'reopen', item: 3, asked: false, reason: 'Nic returns to the bubble flashing' }] });
  const k2 = await keeper.onTurn({ text: 'Does it check out, Claude? Is that correct?', item_id: 'item_s2', seq: 2, lines: [] });
  assert.match(k2.results[0], /skipped: item 3 was closed by Claude: only the human reopens it/);
  assert.equal(ctx.agenda.find(3).status, 'done');
  const keep = events('KEEP').at(-1); assert.match(keep.text, /reopen 3 -> skipped: item 3 was closed by Claude/);
  // his own words to go back: it reopens
  decisions.push({ changes: [{ op: 'reopen', item: 3, asked: true, reason: 'Nic: not done' }] });
  const k3 = await keeper.onTurn({ text: 'Actually the bubbles are not done, I want to look again.', item_id: 'item_s3', seq: 3, lines: [] });
  assert.equal(k3.result, 'done', JSON.stringify(k3.results)); assert.equal(ctx.agenda.find(3).status, 'now');
  keeper.stop();
});

test('B204 live: an agent\'s room.say for the task it holds marks it spoken; its delivery posts nothing', async () => {
  const { task } = await ctx.tasks.create({ to: 'alpha', ask: 'Caption test: say three sentences aloud. No chat line.' }, 'director');
  await doAction(ctx, 'task.accept', { id: task.id }, { channel: 'cli', by: 'alpha' });
  const said = await doAction(ctx, 'room.say', { text: 'For referrals, I design how families bring other families to the school.' }, { channel: 'cli', by: 'alpha' });
  assert.ok(said.spoken || said.queued || said.granted, JSON.stringify(said));
  assert.equal(ctx.tasks.get(task.id).voiced.length, 1);
  const before = ctx.chatList().length;
  await doAction(ctx, 'task.deliver', { id: task.id, summary: 'Said aloud: three sentences on Alpha and referrals.' }, { channel: 'cli', by: 'alpha' });
  assert.equal(ctx.chatList().length, before, 'no chat line for a spoken delivery');
  assert.equal(events('CHAT', (e) => /Said aloud/.test(e.text)).length, 0);
});

test('B205 live: a block\'s chat lines post as separate messages, as the agent; answer text that repeats them is not posted again', async () => {
  const before = events('CHAT', (e) => e.src === 'codex').length;
  const out = await playDirectives(ctx, 'codex', { plan: [], chat: ['🫧 Up we go.', '🫧 Floating higher.', '🫧 Pop!'], release: true });
  assert.equal(out.chatted, 3);
  const lines = events('CHAT', (e) => e.src === 'codex').slice(before).map((e) => e.data.msg.text);
  assert.deepEqual(lines, ['🫧 Up we go.', '🫧 Floating higher.', '🫧 Pop!']);
  const p = ctx.config.participants.find((x) => x.id === 'codex');
  const landed = await landResult(ctx, p, { id: 't99', ask: 'Post three short chat lines.', from: 'director' }, '🫧 Up we go.\n\n🫧 Floating higher.\n\n🫧 Pop!\n\n```room\n{"chat": ["🫧 Up we go.", "🫧 Floating higher.", "🫧 Pop!"], "release": true}\n```');
  assert.equal(landed.summary, '', 'the lines are the answer: no fourth, merged message');
  assert.deepEqual(landed.directives.chat, ['🫧 Up we go.', '🫧 Floating higher.', '🫧 Pop!']);
  const other = await landResult(ctx, p, { id: 't98', ask: 'Post a line.', from: 'director' }, 'The review found two bugs.\n\n```room\n{"chat": "Bubble from Codex."}\n```');
  assert.equal(other.summary, 'The review found two bugs.', 'text with more in it is still the answer');
});

test('B208 live: the director\'s say waits while Nic is talking, then goes; it says how long it held; a cap holds', async () => {
  if (ctx.floor) F.releaseFloor(ctx, 'test: a free floor');
  ctx.sayHoldGraceMs = 150; ctx.sayHoldMaxMs = 4000;
  F.onHumanSpeech(ctx, true);
  setTimeout(() => F.onHumanSpeech(ctx, false), 400);
  const t0 = Date.now();
  const r = await doAction(ctx, 'room.say', { text: "I'd drop the dot." }, DIRECTOR);
  const took = Date.now() - t0;
  assert.ok(r.held_ms >= 450 && r.held_ms < 2000, JSON.stringify(r)); assert.ok(took >= 450);
  assert.match(r.held, /^held \d+\.\d s: Nic was talking$/);
  assert.match(events('SPEECH').at(-1).text, /Claude's line held \d+\.\d s: Nic was talking/);
  // not talking: no wait, no held field
  const r2 = await doAction(ctx, 'room.say', { text: 'Next one.' }, DIRECTOR);
  assert.equal(r2.held_ms, undefined);
  // he keeps talking: the cap, and it says so
  ctx.sayHoldMaxMs = 300;
  F.onHumanSpeech(ctx, true);
  const r3 = await doAction(ctx, 'room.say', { text: 'Capped.' }, DIRECTOR);
  assert.ok(r3.held_ms >= 300 && r3.held_ms < 1500, JSON.stringify(r3)); assert.match(r3.held, /still talking at the cap/);
  F.onHumanSpeech(ctx, false);
  // a job's line (channel room) never waits here: its own player stops on his words
  F.onHumanSpeech(ctx, true);
  const t1 = Date.now();
  await doAction(ctx, 'room.say', { text: 'From a job.' }, { channel: 'room', by: 'director' }).catch(() => null);
  assert.ok(Date.now() - t1 < 250);
  F.onHumanSpeech(ctx, false);
  delete ctx.sayHoldGraceMs; delete ctx.sayHoldMaxMs;
});

// ---------- the review round (Codex on fix/s15-server) ----------

test('review: a speech note is set aside, what follows it still posts; explicitly named follow-up lines bind to a room-closed task', async () => {
  const { answerAfterNote } = await import('../server/tasks.mjs');
  assert.equal(answerAfterNote('Said aloud: three sentences on Alpha and referrals.'), '');
  assert.equal(answerAfterNote('I said it aloud. The shortlist is Mark and Anne. Sources: Project plan page 3.'), 'The shortlist is Mark and Anne. Sources: Project plan page 3.');
  assert.equal(answerAfterNote('The pilot went live in November.'), 'The pilot went live in November.');
  const r = room();
  r.ctx.tasks = await createTasks(r.ctx, { startJob: () => 'j9' });
  const { task } = await r.ctx.tasks.create({ to: 'alpha', ask: 'Who is on the shortlist?' }, 'human');
  await r.ctx.tasks.accept(task.id, 'alpha');
  r.ctx.tasks.noteVoiced('alpha', r.ctx.tasks.voicedTarget('alpha'), 'Give me a moment.');
  await r.ctx.tasks.deliver(task.id, { summary: 'I said it aloud. The shortlist is Mark and Anne.' }, 'alpha');
  assert.equal(r.chat.at(-1).text, 'The shortlist is Mark and Anne.', 'the details he never heard are posted, the note is not');
  // a first line closes the task it answers (B133, closeHeld); a second line naming it still counts as said for it
  const d = (await r.ctx.tasks.create({ to: 'alpha', ask: 'Is step one done?' }, 'human')).task;
  await r.ctx.tasks.accept(d.id, 'alpha');
  r.ctx.tasks.noteVoiced('alpha', r.ctx.tasks.voicedTarget('alpha', d.id), 'Yes, step one is done.');
  await r.ctx.tasks.closeHeld('alpha', 'said its answer', d.id);
  assert.equal(r.ctx.tasks.voicedTarget('alpha', d.id), d.id, 'a room-closed task, named');
  assert.equal(r.ctx.tasks.voicedTarget('alpha'), null, 'unnamed: it holds nothing now');
  r.ctx.tasks.noteVoiced('alpha', d.id, 'Conn ran all three actions in one go.');
  const n = r.chat.length;
  await r.ctx.tasks.deliver(d.id, { summary: 'Yes, step one is done. Conn ran all three actions in one go.', aloud: true }, 'alpha');
  assert.equal(r.chat.length, n, 'both spoken sentences: nothing posted again');
});

test('review: a stand-in\'s chat-only block is its answer, labelled; repeated text means whole lines, not parts of words', async () => {
  const { standInAnswer, repeatsChat } = await import('../server/directives.mjs');
  const r = room();
  const block = 'Two lines.\n\n```room\n{"chat": ["One", "Two"]}\n```';
  for (const floor of [false, true]) {
    const x = standInAnswer(r.ctx, { id: 't5', ask: 'Post two lines.', floor }, '```room\n{"chat": ["One", "Two"]}\n```');
    assert.deepEqual(x.plan?.chat, ['One', 'Two'], `floor ${floor}`); assert.equal(x.plan.standin, true); assert.equal(x.summary, '');
  }
  assert.equal(standInAnswer(r.ctx, { id: 't6', ask: 'x' }, block).summary, 'Two lines.', 'text that is not the lines stays');
  assert.equal(repeatsChat('Ann.', ['Joanne will review it.']), false);
  assert.equal(repeatsChat('🫧', ['🫧 Up we go.']), false, 'a symbol is not every line');
  assert.equal(repeatsChat('🫧', ['🫧']), true);
  assert.equal(repeatsChat('🫧 Up we go.\n\n🫧 Pop!', ['🫧 Up we go.', '🫧 Pop!']), true);
  assert.equal(repeatsChat('Up we go, pop', ['🫧 Up we go.', '🫧 Pop!']), true, 'all of them, as one');
});

test('review: chat duplicates keep their question word; reopen cues cover typographic quotes and "open again"; the keeper logs only applied changes', () => {
  assert.equal(A.sameChatQuestion('Who approved the Q3 marketing budget?', 'What is the Q3 marketing budget?'), false);
  assert.equal(A.sameChatQuestion('Claude - what does the green bubble mean on an orb?', 'Claude - what does the green bubble mean on an orb?'), true);
  assert.equal(A.sameChatQuestion('What does the green bubble mean', 'Quick one: what does the green bubble mean on an orb?'), true, 'cut short by the screenshot');
  for (const t of ['Please mark item three as open again.', 'The bubbles aren’t done', 'Reopen item three.']) {
    assert.ok(K.REOPEN_ASK.test(t), t); assert.ok(K.worthAsking(t, [], 'Nic'), t);
  }
  const agenda = [{ id: 3, status: 'done', text: 'Bubbles' }];
  assert.equal(K.refusal({ op: 'reopen', item: 3, asked: true }, { agenda, closedBy: new Map([[3, 'Claude']]), turn: 'Please mark item three as open again.' }), null);
  const log = K.roomLog({ nameOf: () => 'Conn', kindOf: () => 'voice' });
  const ts = new Date().toISOString();
  log.apply({ ts, src: 'voice', tag: 'TOOL', text: 'set_view preset="focus"', data: { action: 'view.set', ok: true, result: { applied: false, suggested: true } } });
  log.apply({ ts, src: 'voice', tag: 'TOOL', text: 'set_ui theme="light"', data: { action: 'ui.set', ok: true, result: { changed: [] } } });
  log.apply({ ts, src: 'voice', tag: 'TOOL', text: 'view.get', data: { action: 'view.get', ok: true } });
  log.apply({ ts, src: 'voice', tag: 'TOOL', text: 'canvas.drive', data: { action: 'canvas.drive', ok: true, result: { ok: false } } });
  assert.equal(log.doneAt, -Infinity, 'a suggestion, a control already so, a read and a failed drive change nothing');
  log.apply({ ts, src: 'voice', tag: 'TOOL', text: 'set_ui theme="dark"', data: { action: 'ui.set', ok: true, result: { changed: ['theme dark'] } } });
  assert.ok(Number.isFinite(log.doneAt));
});

test('review: chime candidates are kept per turn; a non-Latin transcript is words', () => {
  const T0 = Date.parse('2026-12-17T07:56:48.000Z'); let seq = 0;
  const ev = (s, src, tag, text, data) => ({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, ...(data ? { data } : {}) });
  const opts = { human: 'human', host: 'voice', names: ['Nic', 'Claude'], nameOf: (id) => ({ director: 'Claude' })[id] || id };
  const jp = [ev(0.4, 'director', 'CHAT', 'Claude: x'), ev(1, 'human', 'BARGE', 'Nic cut in'), ev(1, 'human', 'VAD', 'speech started', { item_id: 'j1' }),
    ev(2, 'human', 'VAD', 'speech stopped', { item_id: 'j1' }), ev(3, 'human', 'STT', 'ちょっと待ってください', { item_id: 'j1', text: 'ちょっと待ってください' }), ev(30, 'voice', 'RT', 'x')];
  assert.deepEqual(D.diagnose(jp, opts).filter((h) => h.code === 'chime-barge'), []);
  seq = 0;
  // two barges after chat lines, both pending: the first turns out empty, the second has words
  const two = [ev(0.4, 'director', 'CHAT', 'Claude: a'), ev(1, 'human', 'BARGE', 'Nic cut in'), ev(1, 'human', 'VAD', 'speech started', { item_id: 'a1' }), ev(1.4, 'human', 'VAD', 'speech stopped', { item_id: 'a1' }),
    ev(2, 'director', 'CHAT', 'Claude: b'), ev(2.5, 'human', 'BARGE', 'Nic cut in'), ev(2.5, 'human', 'VAD', 'speech started', { item_id: 'a2' }), ev(3.5, 'human', 'VAD', 'speech stopped', { item_id: 'a2' }),
    ev(4, 'human', 'RT', 'a turn was transcribed as nothing', { item_id: 'a1', empty_transcript: true }), ev(4.2, 'human', 'STT', 'Now do it.', { item_id: 'a2', text: 'Now do it.' }), ev(30, 'voice', 'RT', 'x')];
  const hits = D.diagnose(two, opts).filter((h) => h.code === 'chime-barge');
  assert.equal(hits.length, 1); assert.equal(hits[0].ts, two[1].ts); assert.equal(hits[0].data.item_id, 'a1');
});

test('review live: Stop cancels a held line; a later line never passes a held one; held time keeps the handed floor', async () => {
  if (ctx.floor) F.releaseFloor(ctx, 'test: a free floor');
  ctx.sayHoldGraceMs = 150; ctx.sayHoldMaxMs = 3000;
  // Stop while it waits: never said
  F.onHumanSpeech(ctx, true);
  const p = doAction(ctx, 'room.say', { text: 'A line Stop cancels.' }, DIRECTOR);
  await sleep(200); F.stopSpeaking(ctx); F.onHumanSpeech(ctx, false);
  const r = await p;
  assert.equal(r.spoken, false, JSON.stringify(r)); assert.match(r.note, /Stop/);
  assert.equal(events('VOICE', (e) => /A line Stop cancels/.test(e.text)).length, 0);
  if (ctx.floor) F.releaseFloor(ctx, 'test: a free floor');
  // order: the first, sent while he talks, plays before a second sent just after he stopped
  F.onHumanSpeech(ctx, true);
  const first = doAction(ctx, 'room.say', { text: 'First held line.' }, DIRECTOR);
  await sleep(150); F.onHumanSpeech(ctx, false);
  const second = doAction(ctx, 'room.say', { text: 'Second line.' }, DIRECTOR);
  await Promise.all([first, second]);
  const said = events('VOICE', (e) => /First held line|Second line/.test(e.text)).map((e) => e.text);
  assert.match(said[0], /First held line/); assert.match(said[1], /Second line/);
  if (ctx.floor) F.releaseFloor(ctx, 'test: a free floor');
  // a floor handed to the director: its held line counts as on its way, so the first-line deadline does not take it back
  ctx.firstLineMs = 200;
  F.giveFloor(ctx, 'director', { by: 'voice', why: 'Nic asked Claude' });
  F.onHumanSpeech(ctx, true);
  const held = doAction(ctx, 'room.say', { text: 'The answer, after his turn.' }, DIRECTOR);
  await sleep(600); F.onHumanSpeech(ctx, false);
  const h = await held;
  assert.ok(h.held_ms >= 500, JSON.stringify(h));
  assert.equal(events('FLOOR', (e) => /did not start speaking/.test(e.text) && e.src === 'director').length, 0);
  delete ctx.firstLineMs; delete ctx.sayHoldGraceMs; delete ctx.sayHoldMaxMs;
  if (ctx.floor) F.releaseFloor(ctx, 'test: a free floor');
});

test('review live: a spoken job answer whose speech fails lands in the chat; block chat lines reach the host under the agent\'s own name', async () => {
  const { fakeSpeech } = await import('../server/providers.mjs');
  if (ctx.floor) F.releaseFloor(ctx, 'test: a free floor');
  fakeSpeech.fail_at = 0;
  try {
    const out = await playDirectives(ctx, 'director', { plan: [{ say: 'Line one of the answer. Line two of the answer.' }], release: true });
    assert.equal(out.stopped, 'its speech failed', JSON.stringify(out));
    const m = ctx.chatList().findLast((x) => x.who === 'director' && /Line one of the answer\. Line two of the answer\./.test(x.text));
    assert.ok(m, 'the answer is in the chat'); assert.match(m.text, /not said aloud: its speech failed/);
  } finally { fakeSpeech.fail_at = null; }
  if (ctx.floor) F.releaseFloor(ctx, 'test: a free floor');
  await playDirectives(ctx, 'codex', { plan: [], chat: ['A public line from Codex.'] });
  const inj = ctx.pendingInjects().map((x) => x.item?.content?.[0]?.text || '').filter((t) => /A public line from Codex/.test(t));
  assert.ok(inj.length); assert.match(inj[0], /^\[Codex posted in the chat, visible to Nic\]/); assert.doesNotMatch(inj[0], /\[DIRECTOR\]/);
});

test('review live: a direct ask to a named agent shows its answer without the room block, and its chat lines once each', async () => {
  const r = await doAction(ctx, 'agent.ask', { agent: 'codex', question: 'Post two lines. FAKEROOM:{"chat": ["Bubble one.", "Bubble two."]}' }, DIRECTOR);
  const card = await until(() => ctx.chatList().find((m) => m.id === `job-${r.job_id}` && m.status === 'done'));
  assert.doesNotMatch(card.text, /```room|"chat"/); assert.match(card.text, /fake answer/);
  await until(() => events('CHAT', (e) => e.src === 'codex' && e.data?.msg?.text === 'Bubble two.')[0]);
  assert.equal(ctx.chatList().filter((m) => m.who === 'codex' && /^Bubble (one|two)\.$/.test(m.text)).length, 2);
});

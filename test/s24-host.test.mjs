// S24 (21 Dec): the host-voice turn and agenda fixes from the S23 test room (2026-12-21-s23b-test).
// B317 an agenda move is said aloud; B318 the opening yes starts item 1, one close per item, no close mid-test; B319 an
// empty or noise-cut reply to a clear ask is made again; B320 "dark mode" is the theme; B321 a held director line sees the
// room's state and gives way to a newer ask of the host; B327 a confirmation to another agent still closes the item;
// B328 the scorecard counts the host's UI, MODE and PAGE changes, an empty transcript ends the transcript wait, and a
// Gemini host's [ROOM NOW] notes go as updates.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s24host-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const A = await import('../server/actions.mjs');
const K = await import('../server/agenda-keeper.mjs');
const HL = await import('../server/held-lines.mjs');
const G = await import('../app/src/lib/voice/gemini.ts');
const SC = await import('../scripts/scorecard.mjs');
const { startServer } = await import('../server/index.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con'], role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', attached: true, voice: 'en-gb-storyteller-2' },
];
const ROSTER = () => ({ directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn' }, nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id, bus: { recent: [] }, config: { participants: PEOPLE.map((p) => ({ ...p })) } });

// ---------- B318: Nic testing the clock's dials is a control of the room, never an agenda move ----------
test('B318 (13:09:02 to 13:09:43): each of the clock-test asks is a room control, so an agenda move in reply is refused', () => {
  const ctx = ROSTER();
  for (const t of ['Sweet, now can you move to presentation?', 'Con, please move it to panel now.', 'Hello, back to presentation.', 'And switch on recording.', 'Add five minutes.', 'And then switch off recording and go back to working.'])
    assert.equal(F.screenOnly(ctx, t), true, t);
  for (const t of ['I think the presentation went well, let\'s move on to the next item.', 'Close item two, the clock works.', 'Let us talk about the panel discussion.'])
    assert.equal(F.screenOnly(ctx, t), false, t);
});

// ---------- B320: "dark mode" is the theme ----------
test('B320 (13:10:38): "move to dark mode" is the theme, never a layout; the tools say so', () => {
  for (const [t, th] of [['Con, can you move to dark mode again?', 'dark'], ['Can you move to dark mode, please, Con?', 'dark'], ['switch to light mode', 'light'], ['go back to dark', 'dark'], ['night mode please', 'dark']]) assert.equal(A.themeAsked(t), th, t);
  for (const t of ['Move to presentation.', 'Open the talk layout.', 'It is dark outside.']) assert.equal(A.themeAsked(t), null, t);
  const tools = A.voiceTools ? A.voiceTools({ config: { participants: PEOPLE } }) : null;
  const src = fs.readFileSync(path.join(ROOT, 'server/actions.mjs'), 'utf8');
  assert.match(src, /preset changes the whole layout \(never the colours: "dark mode", "light mode" is set_ui theme\)/);
  assert.match(src, /theme: "dark mode", "night mode", "light mode", "move to dark" are the theme \(dark or light\), never a set_view preset/);
  void tools;
});

// ---------- B321: the held line sees the room's state, and gives way to a newer ask of the host ----------
test('B321 (13:10:59): a held director line gives way to "open up the SpaceX website"; the judge sees dark already applied', () => {
  const ctx = ROSTER();
  const now = Date.now();
  const at = (s) => new Date(now - s * 1000).toISOString();
  ctx.bus.recent = [
    { ts: at(9), src: 'voice', tag: 'UI', text: 'Conn theme dark', data: { theme: 'dark' } },
    { ts: at(30), src: 'voice', tag: 'LAYOUT', text: 'proposed (it would hide board.excalidraw): orb full', data: {} },
    { ts: at(120), src: 'voice', tag: 'UI', text: 'Conn theme light', data: {} },
  ];
  const done = HL.roomDone(ctx, now);
  assert.deepEqual(done.map((d) => d.text), ['Conn theme dark'], 'the last minute, applied changes only (never a proposal)');
  const input = HL.heldInput({ who: 'Claude', line: 'Try once more: switch the theme to dark.', said: [{ who: 'Nic', text: 'And then can you open up the SpaceX website?', human: true }], done, human: 'Nic' });
  assert.match(input, /Done in the room in the last minute .*\n- Conn: Conn theme dark/);
  // the rule: a newer ask of the host's comes first
  const line = 'Conn heard dark mode but switched to the talk layout instead. Try once more: switch the theme to dark.';
  const r = HL.heldRule(line, [{ who: 'Nic', text: 'And then can you open up the SpaceX website?', human: true }], 'director', ctx);
  assert.equal(r?.action, 'drop'); assert.match(r.why, /the host answers first$/);
  // an ask of the line's own speaker, or talk with no ask of the host, is the judge's as before
  assert.equal(HL.heldRule(line, [{ who: 'Nic', text: 'Claude, can you open up the SpaceX website?', human: true }], 'director', ctx), null);
  assert.equal(HL.heldRule(line, [{ who: 'Nic', text: 'I think the panel is a bit too wide.', human: true }], 'director', ctx), null);
});

// ---------- B327 and the keeper ----------
test('B327 (13:20:19): with no item on, the keeper may start the item the room is on even if it was left a moment ago', () => {
  const agenda = [{ id: 4, status: 'done', text: 'All agents', outcome: 'x' }, { id: 5, status: 'next', text: 'Usage and the panel' }, { id: 6, status: 'next', text: 'What still feels wrong' }];
  const left = new Map([[5, 48_000]]);
  assert.equal(K.refusal(K.normalise({ op: 'start', item: 5, reason: 'r' }), { agenda, left }), null, 'nothing is on: no flip-flop to fear');
  const on = agenda.map((x) => (x.id === 6 ? { ...x, status: 'now' } : x));
  assert.match(K.refusal(K.normalise({ op: 'start', item: 5, reason: 'r' }), { agenda: on, left }), /was left 48 s ago/, 'another item on: the rule holds');
  assert.match(K.keeperPrompt({ human: 'Nic' }), /A confirmation that an item's goal is met closes it, whoever Nic said it to/);
});

// ---------- B328: the measurement and the context ----------
test('B328: the scorecard counts the host\'s UI, MODE, PAGE and TIME changes as its answer (the clock asks read 12 to 45 s)', () => {
  const R = { host: 'voice', human: 'human' };
  for (const tag of ['UI', 'MODE', 'PAGE', 'TIME']) assert.equal(SC.byAgent({ src: 'voice', tag, text: 'x', data: {} }, 'voice', R), true, tag);
  for (const tag of ['UI', 'MODE', 'PAGE']) assert.equal(SC.visibleKind({ src: 'voice', tag, text: 'x', data: {} }, R), 'screen', tag);
  assert.equal(SC.visibleKind({ src: 'human', tag: 'UI', text: 'x', data: {} }, R), null, 'his own clicks never count');
});

test('B328: a Gemini host\'s [ROOM NOW] goes as an update of the last one; whole again every NOW_FULL_EVERY, or when most of it moved', () => {
  const HEAD = '[ROOM NOW] What is true at this moment.';
  const FACTS = Array.from({ length: 12 }, (_, i) => `- Fact ${i}: something true in the room that does not move from one note to the next.`).join('\n');
  const note = (agenda, tasks, now = `# Right now\n\n- On screen: board.\n${FACTS}`) => `${HEAD}\n\n# Agenda\n\n${agenda}\n\n# Tasks\n\n${tasks}\n\n${now}`;
  const a = note('1. [now] Hello', '(none)');
  assert.equal(G.nowDelta('', a), null, 'the first note goes whole');
  assert.equal(G.nowDelta(a, a), '', 'nothing changed: nothing goes');
  const b = note('1. [done] Hello\n2. [now] The clock', '(none)');
  const d = G.nowDelta(a, b);
  assert.ok(d.startsWith(G.NOW_UPDATE_HEAD));
  assert.match(d, /# Agenda\n\n1\. \[done\] Hello\n2\. \[now\] The clock/);
  assert.doesNotMatch(d, /# Tasks|# Right now/, 'unchanged sections stay out');
  const gone = `${HEAD}\n\n# Agenda\n\n1. [now] Hello\n\n# Right now\n\n- On screen: board.\n${FACTS}`;
  assert.match(G.nowDelta(a, gone), /No longer in the note: "Tasks"/);
  assert.equal(G.nowDelta(a, `[ROOM NOW] Other head.\n\n# Agenda\n\n1. [now] Hello`), null, 'a moved head: whole');

  // in the bridge: whole, then updates, then whole again after NOW_FULL_EVERY updates
  const wire = [];
  const out = [];
  const player = { push() {}, end() {}, clear() {} };
  const br = new G.GeminiBridge({ send: (m, cb) => { wire.push(m); cb?.(); } }, { send() {} }, player, (e) => out.push(e), { instructions: '# Who\n\nConn.' });
  const sendNow = (i, text) => br.clientEvent({ type: 'conversation.item.create', event_id: `now_${i}`, item: { id: `now_${i}`, type: 'message', role: 'system', content: [{ type: 'input_text', text }] } });
  const texts = () => wire.filter((m) => m.clientContent && !m.clientContent.turnComplete).map((m) => m.clientContent.turns[0].parts[0].text);
  const notes = [a];
  for (let i = 1; i <= G.NOW_FULL_EVERY + 1; i++) notes.push(note(`1. [now] Hello ${i}`, '(none)'));
  notes.forEach((t, i) => sendNow(i, t));
  const sent = texts();
  assert.equal(sent[0], a, 'whole');
  for (let i = 1; i <= G.NOW_FULL_EVERY; i++) assert.ok(sent[i].startsWith(G.NOW_UPDATE_HEAD), `update ${i}`);
  assert.equal(sent[G.NOW_FULL_EVERY + 1], notes.at(-1), 'whole again');
  const whole = notes.reduce((n, t) => n + t.length, 0);
  const went = sent.reduce((n, t) => n + t.length, 0);
  assert.ok(went < whole, `${went} characters went instead of ${whole}`);
  // the same facts again: nothing on the wire, still acknowledged
  const before = wire.length;
  sendNow(99, notes.at(-1));
  assert.equal(wire.length, before);
  return new Promise((r) => setImmediate(() => { assert.ok(out.some((e) => e.type === 'conversation.item.added' && e.item?.id === 'now_99'), 'acknowledged'); r(); }));
});

// ---------- the room (a real server) ----------
let S; let LEASE = null; let item = 0;
const act = (name, args = {}, call = {}) => A.doAction(S.ctx, name, args, call);
const VOICE = { channel: 'voice', by: 'voice' };
const rt = async (evs) => {
  const r = await fetch(`http://127.0.0.1:${S.port}/api/rt`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, Origin: `http://127.0.0.1:${S.port}`, 'x-conn-lease': LEASE }, body: JSON.stringify({ events: evs }) });
  assert.equal(r.status, 200, await r.text());
};
const turnSaid = (text) => { const id = `fx_${++item}`; return rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]); };
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const calm = async () => {
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0, lastHuman: null, closeRefusals: new Map() });
  S.ctx.owed?.clear(); S.ctx.turns?.starts?.clear?.();
  if (S.ctx.turns) S.ctx.turns.speechStoppedAt = 0;
};
const said = (text) => { S.ctx.lastHuman = { text, at: Date.now() }; };

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'Purpose: the S24 host fixes.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Hello, one line each (2 min)\n2. The clock: open it and switch the floor (5 min)\n3. Usage numbers (3 min)\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S24 host', room: { ack: false }, runtimes_allowed: ['claude-code'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 12 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5410 + i, quiet: true, tailnet: false }); S.port = 5410 + i; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await S.ctx.markStarted();
  LEASE = (await act('room.take_control', { tab: 'tab-s24host' }, { channel: 'app', by: 'human' })).lease;
  await act('director.ping', { watch: true }, { channel: 'cli' });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B318 (13:07:30): "Sounds good." to the plan never closes item 1 nor starts item 2; it starts item 1, and the host says so', async () => {
  await calm();
  said('Sounds good.');
  const done = await act('agenda.set_item', { item: 1, status: 'done' }, VOICE);
  assert.equal(done.refused, true); assert.match(done.note, /item 1 was never on.*set_agenda_item\(\{ item: 1, status: "now" \}\)/);
  const skip = await act('agenda.set_item', { item: 2, status: 'now' }, VOICE);
  assert.equal(skip.refused, true); assert.match(skip.note, /starts item 1/);
  const closed = await act('agenda.close', { item: 1, outcome: 'Sounds good', next: true }, VOICE);
  assert.equal(closed.refused, true, 'close_item too');
  assert.equal(S.ctx.agenda.list().find((x) => x.id === 1).status, 'next', 'nothing moved');
  // B317: the start is said aloud, one line
  const on = await act('agenda.set_item', { item: 1, status: 'now' }, VOICE);
  assert.equal(on.item.status, 'now');
  assert.match(on.note, /^Say one short line now: item 1 is on/);
  // his own words naming item 2 still move it
  said('Let\'s skip the hellos and go to item two, the clock.');
  const two = await act('agenda.set_item', { item: 2, status: 'now' }, VOICE);
  assert.equal(two.item?.status, 'now', JSON.stringify(two));
});

test('B317: a host close by set_agenda_item asks for one line, the outcome and the next step; a reword stays silent', async () => {
  await calm();
  said('The clock works, we are done with it.');
  const r = await act('agenda.set_item', { item: 2, status: 'done', outcome: 'The clock works' }, VOICE);
  assert.equal(r.item.status, 'done');
  assert.match(r.note, /^Say one short line now: what item 2 came to, then the next step \(item 3, /);
  const w = await act('agenda.set_item', { item: 3, text: 'Usage numbers match' }, VOICE);
  assert.equal(w.note, undefined, 'a reword: silent');
});

test('B318 (13:09:13 to 13:09:15): a close refused once is refused at once again until he speaks; mid-test asks refuse it first', async () => {
  await calm();
  await S.ctx.agenda.setItem({ item: 3, status: 'now' }, 'human');
  // mid-test: his last words were a room control
  await turnSaid('Con, please move it to panel now.');
  const mid = await act('agenda.close', { item: 3, decision: 'Clock opened and floor switched to panel', next: true }, VOICE);
  assert.equal(mid.screen_only, true, JSON.stringify(mid));
  // words that are not his: refused, then refused at once on the repeat (a different wording, same turn)
  said('Okay, so the numbers look right to me.');
  const r1 = await act('agenda.close', { item: 3, decision: 'Usage numbers match, verified and checked off' }, VOICE);
  assert.equal(r1.refused, true); assert.match(r1.note, /is not what Nic said/);
  const t0 = Date.now();
  const r2 = await act('agenda.close', { item: 3, decision: 'Numbers match' }, VOICE);
  assert.equal(r2.repeat, true); assert.match(r2.note, /Do not call close_item again until he speaks/);
  assert.ok(Date.now() - t0 < 300);
  // he speaks again: judged afresh
  await sleep(5);
  said('Yes, the numbers look right, which is good.');
  const r3 = await act('agenda.close', { item: 3, decision: 'The numbers look right' }, VOICE);
  assert.notEqual(r3.repeat, true); assert.equal(r3.refused, undefined, JSON.stringify(r3));
  assert.equal(S.ctx.agenda.list().find((x) => x.id === 3).status, 'done');
});

test('B318: the host\'s room-mode and budget changes are their own answer (no continuation)', async () => {
  await calm();
  const m = await act('room.mode', { floor: 'presentation' }, VOICE);
  assert.equal(m.no_reply, true);
  await act('meeting.budget', { minutes: 30 }, { channel: 'app', by: 'human' });
  const b = await act('meeting.budget', { add: 5 }, VOICE);
  assert.equal(b.no_reply, true);
  const mh = await act('room.mode', { floor: 'working' }, { channel: 'app', by: 'human' });
  assert.equal(mh.no_reply, undefined, 'the human\'s own: as before');
});

test('B320 (13:10:38): set_view preset "talk" in reply to "move to dark mode" applies the theme and leaves the layout', async () => {
  await calm();
  const layout = JSON.stringify(S.ctx.view.get().layout);
  said('Con, can you move to dark mode again?');
  const r = await act('view.set', { preset: 'talk', reason: 'switching to talk mode' }, VOICE);
  assert.equal(r.theme, 'dark'); assert.equal(r.applied, true);
  assert.match(r.note, /the theme, not a layout/);
  assert.equal(S.ctx.state.ui.theme, 'dark');
  assert.equal(JSON.stringify(S.ctx.view.get().layout), layout, 'no talk layout, nothing hidden');
  assert.ok(events('STEER', (e) => /S24 B320/.test(e.text)).length);
  // a preset he names is a preset
  said('Switch to the talk layout.');
  const p = await act('view.set', { preset: 'talk', reason: 'asked' }, VOICE);
  assert.equal(p.theme, undefined);
});

test('B328 (13:09:11): a turn transcribed as nothing ends close_item\'s wait for its words at once, not after 2 s', async () => {
  await calm();
  await S.ctx.agenda.setItem({ item: 1, status: 'now' }, 'human');
  said('Okay.');
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'fx_empty' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'fx_empty' }]);
  const t0 = Date.now();
  const p = act('agenda.close', { item: 1, outcome: 'x' }, VOICE);
  await sleep(150);
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'fx_empty', transcript: '', usage: { type: 'duration', seconds: 1 } }]);
  await p;
  assert.ok(Date.now() - t0 < 1200, `waited ${Date.now() - t0} ms`);
  assert.ok(S.ctx.turns.emptyAt >= S.ctx.turns.speechStoppedAt);
});

test('B317 and B327: the keeper\'s close is said aloud when the host is free, and stays context when the floor is held', async () => {
  await calm();
  await S.ctx.agendaKeeper?.idle?.();
  const list = S.ctx.agenda.list();
  const open = list.find((x) => x.status !== 'done') || (await S.ctx.agenda.addItem({ text: 'Wrap', status: 'next' }, 'human')).item;
  await S.ctx.agenda.setItem({ item: open.id, status: 'now' }, 'human');
  const other = (await S.ctx.agenda.addItem({ text: 'What still feels wrong', status: 'next' }, 'human')).item;
  await S.ctx.agenda.setItem({ item: other.id, status: 'now' }, 'human');
  await S.ctx.agenda.setItem({ item: open.id, status: 'now' }, 'human');
  let clock = Date.now() + 10 * 60_000;
  const decisions = [
    { op: 'close', item: open.id, outcome: 'The two numbers are the same, which is good.', reason: 'Nic: the two numbers are the same, which is good' },
    { op: 'close', item: other.id, outcome: 'The two numbers are the same here as well.', reason: 'Nic: the same' },
  ];
  S.ctx.config.meeting = { ...(S.ctx.config.meeting || {}), agenda_follow: true };
  S.ctx.agendaKeeper = K.createAgendaKeeper(S.ctx, { settleMs: 0, now: () => (clock += 60_000), brain: { model: 'given', decide: async () => ({ ...K.normalise(decisions.shift()), cost_usd: 0 }) } });
  // said to Claude, who asked him to check: the keeper closes it, and the host is asked for one line
  await turnSaid('Yes, the bottom right and the U pay number are both the same, the two numbers are the same, which is good.');
  await until(() => S.ctx.agenda.list().find((x) => x.id === open.id).status === 'done');
  const inj = await until(() => S.ctx.pendingInjects().find((x) => /an item is closed\. Say one short line now/.test(x.item?.content?.[0]?.text || '')));
  assert.equal(inj.respond, 'now'); assert.equal(inj.to, 'voice');
  // the floor held by the director: context only
  await S.ctx.agenda.setItem({ item: other.id, status: 'now' }, 'human');
  S.ctx.floor = { to: 'director', by: 'director', clips: new Set(), pending: 0, at: Date.now() };
  const n = S.ctx.pendingInjects().length;
  await turnSaid('Yes, and the two numbers are the same here as well, which is good.');
  await until(() => S.ctx.agenda.list().find((x) => x.id === other.id).status === 'done');
  const quietInj = await until(() => S.ctx.pendingInjects().slice(n).find((x) => /\[AGENDA\] The agenda followed/.test(x.item?.content?.[0]?.text || '')));
  assert.equal(quietInj.respond, 'no'); assert.match(quietInj.item.content[0].text, /do not announce it/);
  S.ctx.floor = null;
  S.ctx.config.meeting.agenda_follow = false;
});

// (last: the scheduler fixture mocks the clock for the rest of this process)
// ---------- B319: the scheduler makes an empty or noise-cut reply again ----------
test('B319 (13:14:00): a clear ask whose reply comes back empty is asked once more, with his words', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const x = room();
  x.start('t1'); await x.pass(300); x.words('Can you please open the usage panel, Conn?'); x.stop('t1'); await x.pass(900);
  assert.equal(x.creates(), 1, 'the reply to the turn');
  x.reply('', 'r1');
  x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [] } });
  await x.pass(1800);
  const note = x.sent.find((e) => e.type === 'inject' && /came out empty/.test(e.text));
  assert.ok(note, 'a private note with his words');
  assert.match(note.text, /Nic said: "Can you please open the usage panel, Conn\?"/);
  assert.equal(x.creates(), 2, 'made once more');
  assert.ok(x.reports.some((e) => e.type === 'conn.retry' && e.why === 'empty'));
  // the retry comes back empty too: never a third
  x.reply('', 'r2');
  x.ev('response.done', { response: { id: 'r2', status: 'completed', output: [] } });
  await x.pass(1800);
  assert.equal(x.creates(), 2, 'once per turn');
});

test('B319: an empty reply to talk that asks nothing, or a silent tool continuation, is not asked again', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const x = room();
  x.start('t1'); await x.pass(300); x.words('I like how the clock looks now.'); x.stop('t1'); await x.pass(1200);
  const n = x.creates();
  if (n) { x.reply('', 'r1'); x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [] } }); }
  await x.pass(2000);
  assert.equal(x.creates(), n, 'silence was its answer');
  assert.ok(!x.reports.some((e) => e.type === 'conn.retry'));
});

test('B319 (13:07:31): a reply a sound cut before a word was heard is made again when the sound had no words', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const x = room();
  x.s.turnDetection = { type: 'server_vad', create_response: false, interrupt_response: false }; // a Gemini host: the app cancels
  x.start('t1'); await x.pass(300); x.words('Yes, please start the first item.'); x.stop('t1'); await x.pass(900);
  assert.equal(x.creates(), 1);
  x.reply('', 'r1'); // its agenda calls ran; now the continuation is being made
  x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [{ type: 'function_call', name: 'set_agenda_item', call_id: 'c1', arguments: '{"item":1,"status":"now"}' }] } });
  await x.pass(300);
  assert.equal(x.creates(), 2, 'the continuation after the tool');
  x.reply('', 'r2');
  // a sound begins: the continuation is cut before a word of it was heard
  x.start('t2'); await x.pass(200);
  assert.ok(x.sent.some((e) => e.type === 'response.cancel'), 'cut');
  x.ev('response.done', { response: { id: 'r2', status: 'cancelled', output: [] } });
  x.stop('t2'); await x.pass(1500); // no words: a noise
  x.ev('conversation.item.input_audio_transcription.completed', { item_id: 't2', transcript: '' });
  await x.pass(2500);
  assert.ok(x.reports.some((e) => e.type === 'conn.retry' && e.why === 'cut'), x.reports.map((e) => e.type).join(','));
  assert.equal(x.creates(), 3, 'made again');
  assert.ok(x.sent.some((e) => e.type === 'inject' && /A noise cut your reply/.test(e.text)));
});


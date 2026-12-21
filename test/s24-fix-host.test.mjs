// S24 review fixes, host side (findings 8 to 21 and 23 of the S24 review): the empty-reply retry belongs to its own turn
// and stops with Stop, a late final decides, the room's controls count in a compound ask, the opening yes and repeated
// closes never move the agenda, the keeper's line follows what applied, an older empty transcript settles nothing, a
// newer ask of the host's beats a short-held line, a close is held to what he asked to close, the theme takes only an
// affirmative theme ask, explicit floor switches only, "paddle" everywhere, duplicate headings go whole, and a refused
// page's Wikipedia alternative names the right site.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s24fixhost-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const A = await import('../server/actions.mjs');
const K = await import('../server/agenda-keeper.mjs');
const HL = await import('../server/held-lines.mjs');
const RM = await import('../server/room-mode.mjs');
const V = await import('../server/view.mjs');
const PO = await import('../server/page-open.mjs');
const G = await import('../app/src/lib/voice/gemini.ts');
const L = await import('../app/src/lib/voice/logic.ts');
const { startServer } = await import('../server/index.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con'], role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', attached: true, voice: 'en-gb-storyteller-2' },
];
const ROSTER = () => ({ directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn' }, nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id, bus: { recent: [] }, config: { participants: PEOPLE.map((p) => ({ ...p })), meeting: {} } });

// ---------- 19 and 20: explicit floor switches only; "paddle" is the panel in every reading of his words ----------
test('review 19: "change the title of my presentation" and "go over the presentation" are agent work, not room controls', () => {
  const ctx = ROSTER();
  for (const t of ['Please change the title of my presentation.', 'Can you go over the presentation?', 'Can you set up the working doc for the presentation?'])
    assert.equal(F.screenOnly(ctx, t), false, t);
  for (const t of ['Sweet, now can you move to presentation?', 'Con, please move it to panel now.', 'Hello, back to presentation.', 'Switch over to presentation mode.', 'And then switch off recording and go back to working.'])
    assert.equal(F.screenOnly(ctx, t), true, t);
});

test('review 20: "close the paddle" is a screen ask, and his own "And now to paddle." moves the floor to the panel', () => {
  const ctx = ROSTER();
  assert.equal(F.screenOnly(ctx, 'Close the paddle.'), true);
  assert.equal(F.screenOnly(ctx, "Okay, let's close the paddle then."), true);
  assert.equal(RM.asksPanelFloor('And now to paddle.'), true);
  assert.equal(RM.asksPanelFloor('Con, please move it to panel now.'), true);
  for (const t of ['Add this to the panel.', 'Put the chart on the panel.', 'Can you move to panel?', 'No panel please.', "Okay, let's close the paddle then.", 'The panel discussion was great.'])
    assert.equal(RM.asksPanelFloor(t), false, t);
});

// ---------- 21: duplicate headings ----------
test('review 21: a [ROOM NOW] note with a heading twice goes whole, never as an empty update', () => {
  const HEAD = '[ROOM NOW] What is true at this moment.';
  const note = (mem) => `${HEAD}\n\n# Right now\n\n- From room.md: ${mem}\n\n# Agenda\n\n1. [now] Hello\n\n# Right now\n\n- On screen: board.`;
  assert.equal(G.dupHeadings(note('a')), true);
  assert.equal(G.nowDelta(note('old'), note('new')), null, 'whole: the change is in the first of the two');
});

// ---------- 23: the Wikipedia alternative ----------
test('review 23: the Wikipedia alternative searches the registrable domain, the whole host when unsure', () => {
  const q = (u) => decodeURIComponent(new URL(PO.framableAlternative(u).url).searchParams.get('search'));
  assert.equal(q('https://help.x.com/en'), 'x');
  assert.equal(q('https://news.bbc.com'), 'bbc');
  assert.equal(q('https://www.bbc.co.uk/news'), 'bbc');
  assert.equal(q('https://www.abc.net.au'), 'abc');
  assert.equal(q('https://spacex.com'), 'spacex');
  assert.equal(q('https://news.lemonde.fr'), 'lemonde');
  assert.equal(q('https://shop.foo.co.zz'), 'shop.foo.co.zz', 'an unlisted country code with a short second level: the whole host');
  assert.equal(PO.framableAlternative('https://en.wikipedia.org/wiki/X'), null);
});

// ---------- 17 and 18, the parsers ----------
test('review 17: "Close the panel and open the board" closes the panel only; the close verb stays in its clause', () => {
  assert.deepEqual(V.closesAsked('Close the panel and open the board.'), ['panel']);
  assert.deepEqual(V.closesAsked('Can you close the panel and show the board?'), ['panel']);
  assert.deepEqual(V.closesAsked('Close the panel and the board.'), ['panel', 'stage']);
  assert.deepEqual(V.closesAsked('Close the panel and hide the board.'), ['panel', 'stage']);
  assert.deepEqual(V.closesAsked("Close the board but don't close the panel."), ['stage']);
});

test('review 18: the theme takes a preset only on an affirmative, theme-only ask', () => {
  assert.equal(A.themeOnly("Don't change dark mode, just make the board full screen."), null);
  assert.equal(A.themeOnly('Keep it in dark mode and open the board.'), null);
  assert.equal(A.themeOnly('Dark mode, and the board full screen.'), null, 'a layout asked too');
  assert.equal(A.themeOnly('Con, can you move to dark mode again?'), 'dark');
  assert.equal(A.themeOnly('Switch to light mode and open the telemetry.'), 'light');
});

// ---------- 16, the rule ----------
test('review 16: a director line held 2 s gives way to a newer ask of the host (no duration shortcut first)', async () => {
  const now = Date.now();
  const ctx = { ...ROSTER(), bus: { recent: [{ ts: new Date(now - 1000).toISOString(), src: 'human', tag: 'STT', text: 'x', data: { text: 'And then can you open up the SpaceX website?' } }], emit() {} } };
  const r = await HL.recheckHeld(ctx, 'director', 'Try once more: switch the theme to dark.', now - 2000, { now });
  assert.equal(r.action, 'drop'); assert.match(r.why, /the host answers first$/);
  assert.match(r.post.text, /not said aloud: Nic asked Conn something newer/);
  assert.equal(HL.newerHostAsk(ctx, 'director', now - 2000)?.text, 'And then can you open up the SpaceX website?');
  // talk with no ask of the host: the short hold still plays as it is
  ctx.bus.recent[0].data.text = 'I think the panel is a bit too wide.';
  assert.equal((await HL.recheckHeld(ctx, 'director', 'A line.', now - 2000, { now })).action, 'keep');
});

// ---------- the room (a real server) ----------
let S; let LEASE = null; let item = 0;
const act = (name, args = {}, call = {}) => A.doAction(S.ctx, name, args, call);
const VOICE = { channel: 'voice', by: 'voice' };
const rt = async (evs) => {
  const r = await fetch(`http://127.0.0.1:${S.port}/api/rt`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, Origin: `http://127.0.0.1:${S.port}`, 'x-conn-lease': LEASE }, body: JSON.stringify({ events: evs }) });
  assert.equal(r.status, 200, await r.text());
};
const turnSaid = (text) => { const id = `fh_${++item}`; return rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]); };
const calm = async () => {
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0, lastHuman: null, closeRefusals: new Map(), closesDone: new Map() });
  S.ctx.owed?.clear(); S.ctx.turns?.starts?.clear?.();
  if (S.ctx.turns) S.ctx.turns.speechStoppedAt = 0;
};
const said = async (text) => { await sleep(3); S.ctx.lastHuman = { text, at: Date.now() }; };
const status = (id) => S.ctx.agenda.list().find((x) => x.id === id).status;

before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'Purpose: the S24 review fixes.');
  fs.writeFileSync(path.join(DIR, 'artifacts', 'notes.md'), '# Notes\n\nHello.\n');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Hello, one line each (2 min)\n2. The clock: open it and switch the floor (5 min)\n3. Usage numbers (3 min)\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S24 fix host', room: { ack: false }, runtimes_allowed: ['claude-code'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 12 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5430 + i, quiet: true, tailnet: false }); S.port = 5430 + i; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await S.ctx.markStarted();
  LEASE = (await act('room.take_control', { tab: 'tab-s24fixhost' }, { channel: 'app', by: 'human' })).lease;
  await act('director.ping', { watch: true }, { channel: 'cli' });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('review 12: "Sounds good." with close_item({ confirmed: false, next: true }) never closes item 1 nor starts item 2', async () => {
  await calm();
  await said('Sounds good.');
  const r = await act('agenda.close', { item: 1, outcome: 'Sounds good', confirmed: false, next: true }, VOICE);
  assert.equal(r.refused, true, JSON.stringify(r)); assert.match(r.note, /item 1 was never on/);
  assert.equal(status(1), 'next'); assert.equal(status(2), 'next');
  // a bare confirmation closes nothing, and is not this guard's
  assert.equal(A.agendaOrderGuard(S.ctx, { item: 1, confirmed: true }, VOICE), null);
});

test('review 13: a second close of the same item in the same turn changes nothing; a correction in a newer turn still lands', async () => {
  await calm();
  await S.ctx.agenda.setItem({ item: 1, status: 'now' }, 'human');
  await said('The hellos are done, item one is finished.');
  const r1 = await act('agenda.close', { item: 1, outcome: 'The hellos are done', next: true }, VOICE);
  assert.equal(r1.ok, true, JSON.stringify(r1)); assert.equal(status(1), 'done'); assert.equal(status(2), 'now');
  const r2 = await act('agenda.close', { item: 1, outcome: 'Hellos finished, everyone spoke', next: true }, VOICE);
  assert.equal(r2.already, true, JSON.stringify(r2)); assert.match(r2.note, /Do not call close_item again until he speaks/);
  assert.equal(status(2), 'now', 'item 2 stays on'); assert.equal(status(3), 'next', 'item 3 is not skipped to');
  assert.equal(S.ctx.agenda.find(1).outcome, 'The hellos are done', 'the first outcome stands');
  // a newer turn: the correction applies, and still never moves the agenda past the item on now
  await said('Correction: the hellos ran long.');
  const r3 = await act('agenda.close', { item: 1, outcome: 'The hellos ran long', next: true }, VOICE);
  assert.equal(r3.ok, true, JSON.stringify(r3)); assert.equal(S.ctx.agenda.find(1).outcome, 'The hellos ran long');
  assert.equal(status(2), 'now'); assert.equal(status(3), 'next');
});

test('review 15: an older turn\'s empty transcript, landing after a newer turn stopped, does not end the wait for the newer words', async () => {
  await calm();
  await said('Okay.');
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'fh_A' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'fh_A' },
    { type: 'input_audio_buffer.speech_started', item_id: 'fh_B' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'fh_B' }]);
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'fh_A', transcript: '', usage: { type: 'duration', seconds: 1 } }]);
  assert.ok(!(S.ctx.turns.emptyAt >= S.ctx.turns.speechStoppedAt), 'A\'s empty transcript settles nothing of B');
  const t0 = Date.now();
  const p = act('agenda.close', { item: 2, outcome: 'The clock works' }, VOICE);
  await sleep(300);
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'fh_B', transcript: 'Can you open the usage panel?', usage: { type: 'duration', seconds: 1 } }]);
  const r = await p;
  assert.ok(Date.now() - t0 >= 280, `waited ${Date.now() - t0} ms for B's words`);
  assert.equal(r.screen_only, true, `B's words decide: ${JSON.stringify(r)}`);
  assert.equal(status(2), 'now');
});

test('review 17: "Close the panel" with the panel and the stage open closes the panel only, whatever the call says', async () => {
  await calm();
  await S.ctx.view.change({ focus: 'notes.md', panel: 'chat' }, 'human', { human: true });
  const v0 = S.ctx.view.get().layout;
  assert.notEqual(v0.panel, 'hidden'); assert.notEqual(v0.stage, 'hidden');
  await sleep(5);
  await said('Close the panel.');
  const r = await act('view.set', { close: 'all', reason: 'asked' }, VOICE);
  const v = S.ctx.view.get().layout;
  assert.equal(v.panel, 'hidden', JSON.stringify(r)); assert.notEqual(v.stage, 'hidden', 'the stage stays');
  assert.deepEqual(r.kept, ['stage']); assert.match(r.note, /Closed only the panel/);
});

test('review 18: a layout ask that says "don\'t change dark mode" keeps its preset; an affirmative theme ask keeps its other arguments', async () => {
  await calm();
  await said("Don't change dark mode, just make the board full screen.");
  const r = await act('view.set', { preset: 'focus', reason: 'asked' }, VOICE);
  assert.equal(r.theme, undefined, JSON.stringify(r));
  await said('Switch to dark mode and open the telemetry, please.');
  const t = await act('view.set', { preset: 'talk', panel: 'telemetry', reason: 'asked' }, VOICE);
  assert.equal(t.theme, 'dark'); assert.equal(S.ctx.state.ui.theme, 'dark');
  assert.equal(S.ctx.view.get().panel.tab, 'telemetry'); assert.notEqual(S.ctx.view.get().layout.panel, 'hidden', 'the panel he asked for opened too');
});

test('review 20: his own "And now to paddle." sets the panel floor on his turn', async () => {
  await calm();
  RM.setRoom(S.ctx, { floor: 'working' }, 'human');
  await turnSaid('And now to paddle.');
  await until(() => RM.floorOf(S.ctx) === 'panel');
  await turnSaid('Add this to the panel.');
  RM.setRoom(S.ctx, { floor: 'working' }, 'human');
  await turnSaid('Put the chart on the panel.');
  await sleep(50);
  assert.equal(RM.floorOf(S.ctx), 'working', 'a mention is no floor');
});

test('review 16: a short-held line is checked when the host was asked something since, and goes to the chat', async () => {
  await calm();
  const ctx = S.ctx; const spoken = []; const speak = ctx.floorSpeak;
  ctx.floorSpeak = async (who, text) => { spoken.push(text); return { ok: true }; };
  try {
    F.giveFloor(ctx, 'alpha', { by: 'alpha' });
    F.requestFloor(ctx, 'director', { line: 'Try once more: switch the theme to dark.' });
    ctx.floorRequests.find((r) => r.who === 'director').lines[0].at = Date.now() - 2000;
    ctx.bus.emit('human', 'STT', 'And then can you open up the SpaceX website?', { data: { text: 'And then can you open up the SpaceX website?' } });
    F.releaseFloor(ctx, 'done');
    await until(() => ctx.chatList().some((m) => /Try once more: switch the theme to dark\.[\s\S]*something newer/.test(m.text || '')));
    assert.deepEqual(spoken, [], 'not said aloud');
  } finally { ctx.floorSpeak = speak; F.releaseFloor(ctx, 'test'); }
});

test('review 14: a keeper batch whose last change is skipped still tells the voices what applied', async () => {
  await calm();
  await S.ctx.agendaKeeper?.idle?.();
  const list = S.ctx.agenda.list();
  for (const x of list.filter((y) => y.status === 'now')) await S.ctx.agenda.setItem({ item: x.id, status: 'done', outcome: 'x' }, 'human');
  const a1 = (await S.ctx.agenda.addItem({ text: 'Usage tab check', status: 'next' }, 'human')).item;
  const a2 = (await S.ctx.agenda.addItem({ text: 'Voices compared', status: 'next' }, 'human')).item;
  await S.ctx.agenda.setItem({ item: a1.id, status: 'now' }, 'human');
  const open = () => S.ctx.agenda.list().filter((x) => x.status === 'now' || x.status === 'next').length;
  S.ctx.config.meeting = { ...(S.ctx.config.meeting || {}), agenda_follow: true, agenda_max: open() };
  let clock = Date.now() + 10 * 60_000;
  const decisions = [{ changes: [
    { op: 'close', item: a1.id, outcome: 'The usage numbers match', reason: 'Nic: the usage numbers match', asked: true },
    { op: 'add', text: 'Latency of the first reply', reason: 'Nic asked', asked: true },
    { op: 'add', text: 'Cost per minute of the room', reason: 'Nic asked', asked: true },
  ], reason: 'Nic closed one and asked for two' }];
  S.ctx.agendaKeeper = K.createAgendaKeeper(S.ctx, { settleMs: 0, now: () => (clock += 60_000), brain: { model: 'given', decide: async () => ({ ...decisions.shift(), cost_usd: 0 }) } });
  const n = S.ctx.pendingInjects().length;
  await turnSaid('Yes, the usage numbers match. Add the latency of the first reply and the cost per minute of the room.');
  const k = await until(() => S.ctx.bus.recent.filter((e) => e.tag === 'KEEP').at(-1)?.data?.changes?.length === 3 && S.ctx.bus.recent.filter((e) => e.tag === 'KEEP').at(-1));
  const results = k.data.changes.map((c) => c.result);
  assert.deepEqual(results.slice(0, 2), ['done', 'done'], JSON.stringify(results)); assert.match(results[2], /^skipped: the agenda is full/);
  const inj = await until(() => S.ctx.pendingInjects().slice(n).find((x) => /\[AGENDA\] The agenda followed/.test(x.item?.content?.[0]?.text || '')));
  assert.match(inj.item.content[0].text, /an item is closed\. Say one short line now/);
  assert.match(inj.item.content[0].text, /Latency of the first reply/, 'the agenda as it is now');
  assert.equal(S.ctx.pendingInjects().slice(n).filter((x) => /\[AGENDA\] The agenda followed/.test(x.item?.content?.[0]?.text || '')).length, 1, 'one line per batch');
  S.ctx.config.meeting.agenda_follow = false;
});

// (last: the scheduler fixture mocks the clock for the rest of this process)
// ---------- 8 to 11: the scheduler ----------
const quietTools = (x) => { const was = x.r.api.tool; x.r.api.tool = async (name) => { x.r.tools.push(name); return { output: { ok: true, no_reply: true } }; }; return () => { x.r.api.tool = was; }; };

test('review 8: after "Add five minutes." got its call, a later empty reply (a steer\'s) is not taken for that turn\'s answer', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const x = room(); const restore = quietTools(x);
  try {
    x.start('t1'); await x.pass(300); x.words('Add five minutes.'); x.stop('t1'); await x.pass(900);
    assert.equal(x.creates(), 1);
    x.reply('', 'r1');
    x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [{ type: 'function_call', name: 'set_time_budget', call_id: 'c1', arguments: '{"add":5}' }] } });
    await x.pass(400);
    assert.equal(x.creates(), 1, 'the clock is the answer');
    x.sched.request('voice', 'now', { unsolicited: false, reason: 'steer' });
    await x.pass(100);
    assert.equal(x.creates(), 2);
    x.reply('', 'r2');
    x.ev('response.done', { response: { id: 'r2', status: 'completed', output: [] } });
    await x.pass(2000);
    assert.equal(x.creates(), 2, 'never "add five minutes" again');
    assert.ok(!x.reports.some((e) => e.type === 'conn.retry'));
  } finally { restore(); }
});

test('review 9: Stop during the wait for the final words cancels the empty reply\'s retry', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const x = room();
  x.start('t1'); await x.pass(300); x.words('Can you please open the usage panel, Conn?'); x.stop('t1'); await x.pass(900);
  assert.equal(x.creates(), 1);
  x.reply('', 'r1');
  x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [] } });
  await x.pass(300);
  x.sched.interrupt('stop');
  await x.pass(2000);
  assert.equal(x.creates(), 1, 'no response.create after Stop');
  assert.ok(!x.reports.some((e) => e.type === 'conn.retry'));
});

test('review 10: a reply made on "I see the clock." is retried once the final words add "Can you please open Usage?"', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const x = room();
  x.start('t1'); await x.pass(300); x.words('I see the clock.'); x.stop('t1'); await x.pass(1500);
  if (!x.creates()) x.sched.request('voice', 'reply', { unsolicited: false, reason: 'turn end' }); // (a point may be quiet: the reply is asked here)
  await x.pass(100);
  assert.equal(x.creates(), 1);
  x.reply('', 'r1');
  x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [] } });
  await x.pass(300);
  x.sched.hearFinal('t1', 'I see the clock. Can you please open Usage?');
  await x.pass(1800);
  const note = x.sent.find((e) => e.type === 'inject' && /came out empty/.test(e.text));
  assert.ok(note, x.reports.map((e) => e.type).join(','));
  assert.match(note.text, /Can you please open Usage\?/);
  assert.equal(x.creates(), 2);
});

test('review 11: "Add five minutes and then open Usage": set_time_budget alone asks for the rest; "Add five minutes." alone does not', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  assert.ok(L.CONTROL_TOOLS.has('set_time_budget') && L.CONTROL_TOOLS.has('set_room_mode'));
  assert.equal(L.callEffects('set_room_mode', '{"floor":"presentation","recording":true}'), 2);
  const x = room(); const restore = quietTools(x);
  try {
    x.start('t1'); await x.pass(300); x.words('Add five minutes and then open Usage.'); x.stop('t1'); await x.pass(900);
    assert.equal(x.creates(), 1);
    x.reply('', 'r1');
    x.ev('response.done', { response: { id: 'r1', status: 'completed', output: [{ type: 'function_call', name: 'set_time_budget', call_id: 'c11', arguments: '{"add":5}' }] } });
    await x.pass(600);
    assert.ok(x.reports.some((e) => e.type === 'conn.rest' && e.acts === 1), x.reports.map((e) => e.type).join(','));
    assert.equal(x.creates(), 2, 'the rest of the ask');
  } finally { restore(); }
});

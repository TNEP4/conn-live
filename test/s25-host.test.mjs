// S25 host and routing (the S24 test room, 21 Dec, 2026-12-21-s24-test): the opening yes in its spoken forms never marks
// an item done (B329), an ask already answered on a handed floor is never handed off again (B330), an address with no
// DNS answer is respelled from the room's names once (B331), the board has a clear action and "empty the whiteboard"
// maps to it (B332), several agents asked each for a part each get a task (B333), "go ahead and present, Codex" never
// pauses Codex's tour (B334), "open the agenda again and tell me what's next" opens it (B335), diagnose counts the tools
// called before the transcript (B336), and a highlight he asked an agent for applies over his own scroll (B337).
// A real room on ports 5730-5741, fake providers, no paid call.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s25host-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const A = await import('../server/actions.mjs');
const K = await import('../server/agenda-keeper.mjs');
const D = await import('../server/diagnose.mjs');
const { startServer } = await import('../server/index.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con'], role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', voice: 'en-gb-storyteller-2' },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', voice: 'en-us-techagent-4' },
];

// ---------- B336: diagnose (pure) ----------
test('B336: the tools a Gemini host calls before his transcript count for his turn; a dial call with two dials is two; a taken-back ask is not one', () => {
  const t0 = Date.parse('2026-12-21T14:41:05.000Z');
  const at = (ms) => new Date(t0 + ms).toISOString();
  const run = (evs) => { const det = D.createDetector({ human: 'human', host: 'voice' }); return evs.flatMap((e, i) => det.push({ seq: i + 1, ...e }) || []).filter((h) => h.code === 'dropped-ask'); };
  const turn = (item, ms) => ({ ts: at(ms), src: 'human', tag: 'RT', text: 'turn taken', data: { turn_end: true, item_id: item } });
  const stt = (item, ms, text) => ({ ts: at(ms), src: 'human', tag: 'STT', text, data: { item_id: item, text } });
  const tool = (ms, name, args) => ({ ts: at(ms), src: 'voice', tag: 'TOOL', text: name, data: { tool: name, args } });
  const quiet = (item, ms) => ({ ts: at(ms), src: 'voice', tag: 'RT', text: 'the screen changed', data: { quiet: 'view', item_id: item } });
  // 15:41:05: one set_room_mode with the floor and recording, before the transcript
  assert.equal(run([turn('a', 0), tool(70, 'set_room_mode', { floor: 'panel', recording: true }), stt('a', 820, 'Okay, then can you move the floor mode to panel and turn on recording.'), quiet('a', 821)]).length, 0);
  // 15:41:25: both calls before the transcript
  assert.equal(run([turn('b', 0), tool(340, 'set_room_mode', { floor: 'working' }), tool(350, 'set_ui', { clock: false }), stt('b', 700, 'Perfect. Now go back to working and close the block drop down.'), quiet('b', 701)]).length, 0);
  // 15:53:40: "or actually" takes the first ask back
  assert.equal(run([turn('c', 0), stt('c', 140, 'Close the everything, or actually put us in focus view.'), tool(150, 'set_view', { preset: 'focus' }), quiet('c', 170)]).length, 0);
  // 15:53:54: one call before the transcript, one after
  assert.equal(run([turn('d', 0), tool(140, 'set_ui', { theme: 'light' }), stt('d', 500, 'Go to light mode and close everything.'), tool(520, 'set_view', { close: 'all' }), quiet('d', 540)]).length, 0);
  // still found: two asks, one change, and the last turn's tools never count for the next one
  assert.equal(run([turn('e', 0), stt('e', 300, 'Close the panel and open the whiteboard.'), tool(320, 'set_view', { close: 'panel' }), quiet('e', 330)]).length, 1);
  assert.equal(run([turn('f', 0), stt('f', 300, 'Open the chat.'), tool(320, 'set_view', { panel: 'chat' }), turn('g', 2000), stt('g', 2400, 'Close the panel and open the whiteboard.'), tool(2410, 'set_view', { close: 'panel' }), quiet('g', 2420)]).length, 1);
  assert.equal(D.asksOfTurn('Close the everything, or actually put us in focus view.').length, 1);
});

// ---------- the room ----------
let S; let LEASE = null; let item = 0;
const act = (name, args = {}, call = {}) => A.doAction(S.ctx, name, args, call);
const VOICE = { channel: 'voice', by: 'voice' };
const CLI = (by) => ({ channel: 'cli', by });
const rt = async (evs) => {
  const r = await fetch(`http://127.0.0.1:${S.port}/api/rt`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, Origin: `http://127.0.0.1:${S.port}`, 'x-conn-lease': LEASE }, body: JSON.stringify({ events: evs }) });
  assert.equal(r.status, 200, await r.text());
};
const turnSaid = (text) => { const id = `s25_${++item}`; return rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]); };
const fate = (url, status = 'played') => rt([{ type: 'conn.clip', url, status: 'started' }, { type: 'conn.clip', url, status, heard_ms: 900 }]);
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const calm = async () => {
  S.ctx.walk?.stop?.('test'); await sleep(20);
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0, lastHuman: null, closeRefusals: new Map(), closesDone: new Map() });
  S.ctx.owed?.clear(); S.ctx.turns?.starts?.clear?.();
  if (S.ctx.turns) S.ctx.turns.speechStoppedAt = 0;
};
/** his words, as the room heard them (the STT line too: what a hand-off is checked against) */
const said = async (text) => { await sleep(3); S.ctx.lastHuman = { text, at: Date.now() }; S.ctx.bus.emit('human', 'STT', text, { data: { text } }); };
const status = (id) => S.ctx.agenda.list().find((x) => x.id === id).status;
const liveEls = async (name = 'board.excalidraw') => JSON.parse((await S.ctx.artifacts.readVersion(name)).bytes.toString('utf8')).elements.filter((e) => !e.isDeleted).length;

before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'Purpose: the S25 host fixes.');
  fs.writeFileSync(path.join(DIR, 'artifacts', 'page.html'), '<section id="intro"><h2>Intro</h2><p>Hello there, this is the intro.</p></section><section id="bring"><h2>What would you bring?</h2><p>Choose a meeting.</p></section>');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Hello, one line each (2 min)\n2. Talk and control: the clock and the floor (5 min)\n3. All agents (4 min)\n4. Speed (3 min)\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S25 host', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 12 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5730 + i, quiet: true, tailnet: false }); S.port = 5730 + i; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await S.ctx.markStarted();
  LEASE = (await act('room.take_control', { tab: 'tab-s25host' }, { channel: 'app', by: 'human' })).lease;
  await act('director.ping', { watch: true }, CLI('director'));
  Object.assign(S.ctx, { clipWaitMs: 1500, holdingMs: 60_000, firstLineMs: 60_000, paintMs: 0 });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

// ---------- B329 (15:40:29) ----------
test('B329: "Sounds about right." to the plan: set_agenda_item never marks item 1 done nor starts item 2; "skip the first one" still closes it', async () => {
  await calm();
  assert.ok(K.AGREE.test('Sounds about right.'));
  await said('Sounds about right.');
  const done = await act('agenda.set_item', { item: 1, status: 'done' }, VOICE);
  assert.equal(done.refused, true, JSON.stringify(done)); assert.match(done.note, /item 1 was never on/);
  const now2 = await act('agenda.set_item', { item: 2, status: 'now' }, VOICE);
  assert.equal(now2.refused, true, JSON.stringify(now2));
  assert.equal(status(1), 'next'); assert.equal(status(2), 'next');
  // his own words to close it still do
  await said("Let's skip the first one, go.");
  const skip = await act('agenda.set_item', { item: 1, status: 'parked' }, VOICE);
  assert.notEqual(skip.refused, true, JSON.stringify(skip)); assert.equal(status(1), 'parked');
  await S.ctx.agenda.setItem({ item: 2, status: 'now' }, 'human');
});

// ---------- B330 (15:42:13 to 15:42:55) ----------
test('B330: an ask the room handed to Claude, who answered it, is never handed off again by the host', async () => {
  await calm();
  const ask = 'Draw exactly how the live room works, including the lightweight harness thing.';
  await said("Now, let's have Claude draw exactly how the live room works, including like the lightweight harness thing.");
  F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'Nic asked Claude' });
  assert.ok(S.ctx.floor.turn, 'the handed floor carries his turn');
  Object.assign(S.ctx.floor, { spoke: true, heard: true }); // "Drawing it now." ... "It's up." (played: s25-fix-b)
  F.releaseFloor(S.ctx, 'its answer is done');
  await sleep(5);
  await said("Okay, and what's left on the agenda?");
  await assert.rejects(act('task.create', { ask, kind: 'draft', artifact: 'board.excalidraw' }, VOICE), (e) => e.status === 409 && /already answered it/.test(e.message));
  assert.ok(events('TASK', (e) => e.data?.refused && /had the floor for it \(S25 B330\)/.test(e.text)).length);
  // a floor that came back unused answers nothing: his ask still goes
  await said('Claude, sketch the agenda as a timeline on the board.');
  F.giveFloor(S.ctx, 'director', { by: 'voice', why: 'Nic asked Claude' }); F.releaseFloor(S.ctx, 'not used within 8 s');
  const r = await act('task.create', { ask: 'Sketch the agenda as a timeline on the board.', kind: 'draft', artifact: 'board.excalidraw' }, VOICE);
  assert.ok(r.ok !== false && !r.refused, JSON.stringify(r));
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
});

// ---------- B331 (15:43:03) ----------
test('B331: "con.live" with no address is tried once as conn.live (the host\'s name), query dropped, said aloud; a spelled-out name is his', async () => {
  await calm();
  const looked = [];
  S.ctx.linkLookup = async (h) => { looked.push(h); if (/^con\.live$/.test(h)) throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); return [{ address: '93.184.216.34', family: 4 }]; };
  S.ctx.probeFetch = async () => ({ headers: new Headers() });
  try {
    await said('And now open up the con.live website.');
    const r = await act('page.open', { url: 'https://con.live/?ref=x#top', reason: 'opening the website' }, VOICE);
    assert.equal(r.url, 'https://conn.live/', JSON.stringify(r));
    assert.equal(r.respelled?.to, 'conn.live'); assert.equal(r.confirm, true);
    assert.ok(looked.includes('con.live') && looked.includes('conn.live'), 'his spelling first, then the room\'s');
    assert.ok(events('PAGE', (e) => e.data?.retry && e.data?.to === 'conn.live' && e.data?.ok).length);
    // he spelled it out: his, no retry
    await said('Open c o n dot live, the letters C O N.');
    await assert.rejects(act('page.open', { url: 'https://con.live', reason: 'opening it' }, VOICE), (e) => e.status === 403);
    assert.equal(A.spelledOut('it is C O N N dot live', 'conn'), true);
  } finally { S.ctx.linkLookup = null; S.ctx.probeFetch = null; }
});

// ---------- B332 (15:54:13) ----------
test('B332: "empty the whiteboard" clears it (never a view change), versioned so artifact.restore brings it back; every participant may clear', async () => {
  await calm();
  await act('board.section', { title: 'How the room works', items: ['You', 'Conn', 'Agents'], focus: false }, CLI('director'));
  await S.ctx.view.change({ focus: 'board.excalidraw' }, 'human', { human: true });
  const before = await liveEls();
  assert.ok(before > 0);
  await said('Nice, now empty the whiteboard.');
  const rev = S.ctx.view.get().rev;
  const r = await act('view.set', { close: 'stage', focus: 'board.excalidraw', reason: 'Clearing the board' }, VOICE);
  assert.equal(r.cleared, before, JSON.stringify(r)); assert.equal(r.no_reply, true);
  assert.equal(await liveEls(), 0);
  assert.equal(S.ctx.view.get().rev, rev, 'the view did not change'); assert.equal(S.ctx.view.get().stage.tab, 'board.excalidraw');
  assert.equal(S.ctx.view.proposals().length, 0, 'no proposal to hide the board');
  // the undo
  await act('artifact.restore', { name: 'board.excalidraw', version: r.undo.args.version }, CLI('director'));
  assert.equal(await liveEls(), before);
  // the host's own tool, and an agent's
  const v = await act('board.clear', {}, VOICE); assert.equal(v.cleared, before); assert.equal(await liveEls(), 0);
  const again = await act('board.clear', {}, CLI('alpha')); assert.equal(again.already, true);
  assert.ok(A.clearsBoard('wipe the board please') && A.clearsBoard('Can you clear the whiteboard?') && !A.clearsBoard("Don't clear the board.") && !A.clearsBoard('Close the whiteboard.'));
  assert.ok(A.ACTIONS.find((x) => x.name === 'board.clear').voice.some((t) => t.name === 'clear_board'));
});

// ---------- B333 (15:48:12) ----------
test('B333: an ask naming Alpha and Claude, each for a part, makes a task for each, each with its own part', async () => {
  await calm();
  const had = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid("Claude, this is something we need to add to the playbook for all agents. Maybe Alpha could comment two things on the web artifact, and then maybe you, Claude, could also highlight a few things you think are important in that web page.");
  const made = await until(() => { const m = S.ctx.tasks.list().filter((t) => !had.has(t.id)); return m.length >= 2 ? m : null; });
  assert.deepEqual(made.map((t) => t.to).sort(), ['alpha', 'director']);
  assert.match(made.find((t) => t.to === 'alpha').ask, /Alpha, your part: "Maybe Alpha could comment two things/);
  assert.match(made.find((t) => t.to === 'director').ask, /Claude, your part: .*highlight a few things/);
  // a joint ask stays the host's to coordinate
  const TK = await import('../server/tasks.mjs');
  assert.equal(TK.askedEach(S.ctx, 'Can Codex and Claude compare their notes?'), null);
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
});

// ---------- B334 (15:51:46, 15:51:48) ----------
test('B334: "You can go ahead and present now, Codex" in a turn for Claude never pauses the tour; "But you can keep talking, Codex." resumes it', async () => {
  await calm();
  const had = events('VOICE', (e) => e.src === 'codex').length;
  await act('walkthrough.start', { title: 'Meet Conn', steps: [{ say: 'Step one: talk to your agents.' }, { say: 'Step two: they work together.' }, { say: 'Step three: you steer.' }] }, CLI('codex'));
  const v = await until(() => events('VOICE', (e) => e.src === 'codex').slice(had).find((e) => /Step one/.test(e.text)));
  const tasks0 = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('And Claude, did you understand the uniform bottom bar I asked for? You can go ahead and present now, Codex, but that was just also a message for Claude.');
  await sleep(150);
  assert.notEqual(S.ctx.walk.state()?.status, 'paused', 'the tour plays on');
  assert.ok(events('WALK', (e) => e.data?.playsOn).length, 'the room says it plays on');
  await until(() => S.ctx.tasks.list().some((t) => t.to === 'director' && /uniform bottom bar/.test(t.ask)), 4000); // Claude still gets his question
  // paused by him, then told to keep talking: it resumes, and nothing is asked of Codex
  S.ctx.walk.control('pause', { by: 'human' }); await fate(v.data.url, 'cut');
  await until(() => S.ctx.walk.state()?.status === 'paused');
  const tasks1 = new Set(S.ctx.tasks.list().map((t) => t.id));
  await turnSaid('But you can keep talking, Codex.');
  await until(() => S.ctx.walk.state()?.status !== 'paused');
  await sleep(100);
  assert.equal(S.ctx.tasks.list().filter((t) => !tasks1.has(t.id) && t.to === 'codex').length, 0, 'no question task for Codex');
  S.ctx.walk.stop('test');
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
});

// ---------- B335 (15:53:08) ----------
test('B335: "open up the agenda again and tell me what\'s next": the host\'s agenda move opens it, and show_agenda asks for the line', async () => {
  await calm();
  S.ctx.agendaAgreed = true;
  if (S.ctx.view.get().agenda) await S.ctx.view.setAgenda(false, 'human', 'test');
  await said("Awesome. Con, can you please open up the agenda again and tell me what's next?");
  const r = await act('agenda.set_item', { item: 3, status: 'now' }, VOICE);
  assert.equal(r.agenda_opened, true, JSON.stringify(r)); assert.equal(S.ctx.view.get().agenda, true);
  await S.ctx.view.setAgenda(false, 'human', 'test');
  const s = await act('agenda.show', { open: true }, VOICE);
  assert.notEqual(s.no_reply, true, JSON.stringify(s)); assert.match(s.note, /Now answer the rest of his words in one short line: item \d, .* is on/);
  // opening it again with nothing to hear stays silent
  await S.ctx.view.setAgenda(false, 'human', 'test');
  await said('Open the agenda.');
  assert.equal((await act('agenda.show', { open: true }, VOICE)).no_reply, true);
});

// ---------- B337 (15:48:12 to 15:49:00) ----------
test('B337: a zoom he asked Claude for by name applies though he scrolled; the same zoom unasked stays a suggestion', async () => {
  await calm();
  await S.ctx.view.change({ focus: 'page.html' }, 'human', { human: true });
  await sleep(5);
  // unasked: his scroll wins for 20 s
  await said('Okay, nice page.');
  S.ctx.view.moved(0);
  const p = await act('artifact.highlight', { highlight: 'bring', zoom: true, reason: 'pointing' }, CLI('director'));
  assert.equal(p.applied, false, JSON.stringify(p)); assert.ok(p.proposal);
  // he asked Claude, then scrolled looking for it
  await said("I'm not seeing what you highlighted when it's focused on by the way, Claude.");
  S.ctx.view.moved(0);
  const r = await act('artifact.highlight', { highlight: 'bring', zoom: true, reason: 'Nic cannot see the highlight' }, CLI('director'));
  assert.notEqual(r.applied, false, JSON.stringify(r)); assert.equal(S.ctx.view.get().stage.zoom, 'bring');
  // another agent's zoom is not his ask of Claude
  await S.ctx.view.change({ focus: 'page.html', zoom: false }, 'human', { human: true }); S.ctx.view.moved(0);
  assert.equal((await act('artifact.highlight', { highlight: 'bring', zoom: true }, CLI('alpha'))).applied, false);
});

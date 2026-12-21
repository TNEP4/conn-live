// S13, the 16 Dec quick test (docs/backlog.md B164, B166, B167):
// - B164: a bubble's pointer points at its own orb: its x follows the orb, clamped at the bubble's edge; close orbs (the
//   live pill) get the outer bubbles hugging their orbs from outside and the one between them a row lower.
// - B166: "open the whiteboard" in a room with no board makes a blank board.excalidraw, only for the whiteboard, only
//   for real boards, and only once the view request is valid.
// - B167: a delivery that only repeats the agent's own chat line for the task, or only says it posted there, adds no
//   second chat line; any other summary is posted. A job's "Done: <ask>" card never reaches chat.md.
// A real server on a port in 4780-4789 with fake providers and the fake runtime (no paid call).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const B = await import('../app/src/lib/chat-bubbles.ts');

/* ------------------------------------------------------------------ B164: the pointer */

test('B164: the pointer sits under the orb, or at the near edge when the bubble had to move', () => {
  const w = 200;
  assert.equal(B.tailX(500, 400, w), 100, 'centred: under the orb');
  assert.equal(B.tailX(700, 400, w), w - B.TAIL_EDGE, 'pushed left of its orb: at its far right');
  assert.equal(B.tailX(300, 400, w), B.TAIL_EDGE, 'pushed right of its orb: at its far left');
  // clamped at the window's right edge: the orb is past the bubble, the pointer at its far right
  const [at] = B.placeBubbles([{ cx: 1395, top: 60, w, h: 50 }], 1400);
  assert.equal(at.left, 1400 - 8 - w);
  assert.equal(at.tailX, w - B.TAIL_EDGE);
  assert.equal(at.corner, 'right', 'the corner it replaces squares off');
  // and at the left edge
  const [l] = B.placeBubbles([{ cx: 3, top: 60, w, h: 50 }], 1400);
  assert.equal(l.left, 8); assert.equal(l.tailX, B.TAIL_EDGE); assert.equal(l.corner, 'left');
  // a centred one keeps its round corners
  const [c] = B.placeBubbles([{ cx: 700, top: 60, w, h: 50 }], 1400);
  assert.deepEqual([c.left, c.tailX, c.corner, c.tail], [600, 100, null, 'up']);
});

const box = (p, it) => ({ l: p.left, t: p.top, r: p.left + it.w, b: p.top + it.h });
const apart = (out, items) => {
  for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++)
    assert.ok(!B.covers({ ...out[i], w: items[i].w, h: items[i].h }, box(out[j], items[j])), `bubbles ${i} and ${j} overlap: ${JSON.stringify(out)}`);
};
const under = (p, it) => Math.abs(p.left + p.tailX - it.cx) <= 1;

test('B164: three bubbles under the live pill (orbs 28 px apart, the quick test): the outer two hug their orbs, the middle one drops a row', () => {
  const items = [{ cx: 711, top: 49, w: 280, h: 74 }, { cx: 739, top: 49, w: 259, h: 56 }, { cx: 767, top: 49, w: 280, h: 74 }];
  const out = B.placeBubbles(items, 1440);
  apart(out, items);
  assert.ok(under(out[0], items[0]) && out[0].left + 280 <= 739, `the left one ends by its orb, pointing from its far right: ${JSON.stringify(out[0])}`);
  assert.ok(under(out[2], items[2]) && out[2].left >= 739, `the right one starts at its orb, pointing from its far left: ${JSON.stringify(out[2])}`);
  assert.equal(out[1].top, 49 + 74 + 8, 'the middle one a row lower');
  assert.ok(under(out[1], items[1]), 'still pointing up at its own orb, through the gap');
  assert.ok(out[1].left + out[1].tailX > out[0].left + 280 && out[1].left + out[1].tailX < out[2].left, 'its pointer sits in the gap between the two above');
  // no pointer sits under another orb (the quick test: Claude's pointed at Conn's orb)
  for (const [i, p] of out.entries()) for (const [j, it] of items.entries()) if (i !== j) assert.ok(Math.abs(p.left + p.tailX - it.cx) > 10, `${i} points at ${j}`);
});

test('B164: unequal widths: after the middle one drops, the outer two still hug their orbs and its pointer is in the gap', () => {
  const items = [{ cx: 711, top: 49, w: 280, h: 74 }, { cx: 739, top: 49, w: 259, h: 56 }, { cx: 767, top: 49, w: 240, h: 74 }];
  const out = B.placeBubbles(items, 1440);
  apart(out, items);
  for (const i of [0, 1, 2]) assert.ok(under(out[i], items[i]), `${i} points at its orb: ${JSON.stringify(out)}`);
  const pointer = out[1].left + out[1].tailX;
  assert.ok(out[0].left + 280 < pointer && pointer < out[2].left, `the middle pointer (${pointer}) sits in the gap: ${JSON.stringify(out)}`);
  assert.ok(out[1].top >= 49 + 74 + 8, 'a row lower');
});

test('B164: two bubbles from neighbouring pill orbs point at their own orbs, side by side', () => {
  const items = [{ cx: 711, top: 49, w: 176, h: 56 }, { cx: 739, top: 49, w: 280, h: 74 }];
  const out = B.placeBubbles(items, 1440);
  apart(out, items);
  assert.equal(out[0].top, out[1].top, 'one row');
  assert.ok(under(out[0], items[0]) && under(out[1], items[1]), JSON.stringify(out));
  assert.deepEqual([out[0].corner, out[1].corner], ['right', 'left']);
});

test('B164: in the orbit, a bubble that would hide another orb goes above its own, pointing down; the others stay under theirs', () => {
  // the quick test's orbit at 1440: Claude top left, Alpha top right, Codex under Alpha, Conn in the middle
  const glass = { claude: { x: 515, y: 206, r: 52 }, alpha: { x: 925, y: 206, r: 52 }, codex: { x: 921, y: 420, r: 52 }, conn: { x: 720, y: 331, r: 63 } };
  const others = (me) => Object.entries(glass).filter(([k]) => k !== me).map(([, g]) => g);
  const items = [
    { cx: 515, top: 332, w: 280, h: 74, above: 154 - 14, avoid: others('claude') },
    { cx: 925, top: 332, w: 259, h: 56, above: 154 - 14, avoid: others('alpha') },
    { cx: 921, top: 546, w: 280, h: 74, above: 368 - 14, avoid: others('codex') },
  ];
  const out = B.placeBubbles(items, 1440);
  apart(out, items);
  assert.deepEqual(out.map((p) => p.tail), ['up', 'down', 'up'], JSON.stringify(out));
  assert.equal(out[1].top, 140 - 56, 'Alpha\'s sits over Alpha');
  for (const [i, p] of out.entries()) {
    assert.ok(under(p, items[i]), `${i} points at its orb`);
    assert.ok(!items[i].avoid.some((g) => B.hides({ ...p, w: items[i].w, h: items[i].h }, g)), `${i} hides no orb`);
    assert.equal(p.through, false);
  }
  // no room above (the top bar): it stays, and lets clicks through to the orb under it
  const [stuck] = B.placeBubbles([{ ...items[1], above: 70 }], 1440);
  assert.deepEqual([stuck.tail, stuck.through], ['up', true]);
});

test('B164: a narrow window still wraps a row too wide for it, every bubble inside and apart', () => {
  const items = [{ cx: 380, top: 60, w: 340, h: 90 }, { cx: 410, top: 60, w: 340, h: 90 }, { cx: 440, top: 60, w: 340, h: 90 }];
  const out = B.placeBubbles(items, 768);
  for (const q of out) assert.ok(q.left >= 8 && q.left + 340 <= 760, JSON.stringify(out));
  apart(out, items);
});

/* ------------------------------------------------------------------ a real room */

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-s13-ui-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { whiteboardFor, makeBlankBoard, EMPTY_BOARD } = await import('../server/artifacts.mjs');
const { show } = await import('../server/directives.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(20); } }
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Sam' },
  { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', voice: 'marin' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', voice: 'cedar' },
  { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'coral' },
  { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', runtime: 'codex', voice: 'ash' },
];
let S; let BASE; let PORT; let LEASE = null;
async function req(method, p, { body, origin, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const call = (name, args = {}, { app = false, by } = {}) => req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} });
const doit = async (name, args, o) => { const r = await call(name, args, o); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-s13' }, { app: true, by: 'human' })).lease);
const rt = async (evs) => req('POST', '/api/rt', { body: { events: evs }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const chatMd = () => fs.readFileSync(path.join(DIR, 'chat.md'), 'utf8');
const chats = (re) => S.ctx.chatList().filter((m) => re.test(m.text || ''));

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S13 UI', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 10; i++) {
    PORT = 4780 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  await doit('director.ping', { watch: true });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

/* ------------------------------------------------------------------ B166 */

test('B166: a request that fails (a stale rev, a missing other target) makes no board', async () => {
  assert.equal(S.ctx.artifacts.list().length, 0, 'no artifact yet');
  const stale = await call('view.set', { focus: 'board.excalidraw', expected_rev: S.ctx.view.get().rev + 5 }, { by: 'director' });
  assert.equal(stale.status, 409);
  const missing = await call('view.set', { focus: 'missing.md', beside: 'whiteboard' }, { by: 'director' });
  assert.equal(missing.status, 404);
  assert.equal(S.ctx.artifacts.list().length, 0, 'nothing made');
  assert.ok(!fs.existsSync(path.join(DIR, 'artifacts/board.excalidraw')));
});

test('B166: focusing the whiteboard in a room with no board makes a blank board.excalidraw and opens it; a dashboard is not the board', async () => {
  await doit('artifact.write', { name: 'dashboard.html', content: '<!doctype html><title>Dashboard</title><p>numbers</p>' }, { by: 'director' });
  assert.equal(S.ctx.artifacts.find('board.excalidraw')?.id, 'dashboard.html', '(the loose lookup would have taken it)');
  // the quick test's call, 15:11:36: set_view preset work, focus board.excalidraw
  const r = await doit('view.set', { preset: 'work', focus: 'board.excalidraw', reason: 'the whiteboard' }, { by: 'director' });
  assert.equal(r.view.stage.tab, 'board.excalidraw');
  assert.deepEqual(S.ctx.artifacts.list().map((a) => a.id).sort(), ['board.excalidraw', 'dashboard.html']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DIR, 'artifacts/board.excalidraw'), 'utf8')).elements, [], 'blank');
  // "the whiteboard" now finds that board: no second one
  await doit('view.focus', { target: 'dashboard.html' }, { by: 'director' });
  await doit('view.focus', { target: 'whiteboard' }, { by: 'director' });
  assert.equal(S.ctx.view.get().stage.tab, 'board.excalidraw');
  assert.equal(S.ctx.artifacts.list().length, 2);
});

test('B166: an archived board an agent shows as "the whiteboard" comes back from the archive', async () => {
  await doit('view.focus', { target: 'dashboard.html' }, { by: 'director' });
  await doit('artifact.archive', { name: 'board.excalidraw' }, { by: 'director' });
  assert.equal(S.ctx.artifacts.list().find((a) => a.id === 'board.excalidraw').archived, true);
  const r = await show(S.ctx, 'director', 'whiteboard', { asked: true, reason: 'the whiteboard' });
  assert.equal(r.applied, true);
  assert.equal(S.ctx.view.get().stage.tab, 'board.excalidraw');
  assert.ok(!S.ctx.artifacts.list().find((a) => a.id === 'board.excalidraw').archived, 'out of the archive');
});

test('B166: any other missing name is still a 404, and nothing is made', async () => {
  const before = S.ctx.artifacts.list().length;
  for (const name of ['notes.md', 'sketch.excalidraw', 'boardroom']) {
    const r = await call('view.set', { focus: name }, { by: 'director' });
    assert.equal(r.status, 404, name);
    assert.match(r.body.error || JSON.stringify(r.body), /nothing to focus/);
  }
  assert.equal(S.ctx.artifacts.list().length, before);
});

test('B166: whiteboardFor: only the whiteboard names, only real boards; makeBlankBoard passes on all but a concurrent creation', async () => {
  const fake = (list) => ({ list: () => list, find: () => { throw new Error('no loose lookup'); } });
  assert.equal(whiteboardFor(fake([]), 'notes.md'), null);
  assert.equal(whiteboardFor(fake([]), 'the board game'), null);
  for (const n of ['whiteboard', 'the whiteboard', 'White board', 'board', 'board.excalidraw', 'whiteboard.excalidraw']) assert.deepEqual(whiteboardFor(fake([]), n), { name: 'board.excalidraw', create: true }, n);
  assert.deepEqual(whiteboardFor(fake([{ id: 'dashboard.html', kind: 'page' }]), 'board'), { name: 'board.excalidraw', create: true }, 'a page is no board');
  // the room's own board: by its very name, else board.excalidraw, else the newest
  const boards = [{ id: 'old.excalidraw', kind: 'board', at: '2026-12-16T10:00:00Z' }, { id: 'plan.excalidraw', kind: 'board', at: '2026-12-16T11:00:00Z' }];
  assert.deepEqual(whiteboardFor(fake(boards), 'whiteboard'), { name: 'plan.excalidraw', create: false });
  assert.deepEqual(whiteboardFor(fake([...boards, { id: 'board.excalidraw', kind: 'board', at: '2026-12-16T09:00:00Z' }]), 'the whiteboard'), { name: 'board.excalidraw', create: false });
  assert.deepEqual(whiteboardFor(fake([...boards, { id: 'whiteboard.excalidraw', kind: 'board', at: '2026-12-16T08:00:00Z' }]), 'whiteboard.excalidraw'), { name: 'whiteboard.excalidraw', create: false });
  // creation: someone made it meanwhile (409) is fine; a lease (423) is passed on with its words
  const writer = (e) => ({ write: async (n, data) => { if (e) throw e; return { id: n, data: String(data) }; } });
  await makeBlankBoard(writer(null), 'x');
  await makeBlankBoard(writer(Object.assign(new Error('board.excalidraw is at version 1'), { status: 409 })), 'x');
  await assert.rejects(makeBlankBoard(writer(Object.assign(new Error('Alpha holds board.excalidraw'), { status: 423 })), 'x'), /Alpha holds/);
  assert.equal(JSON.parse(EMPTY_BOARD).type, 'excalidraw');
});

/* ------------------------------------------------------------------ B167 */

async function taskFor(to, ask) {
  await doit('director.ping', { watch: true }, { by: to }); // its live session is here
  const { task } = await doit('task.create', { to, ask }, { by: 'director' });
  if (task.status === 'queued') await doit('task.accept', { id: task.id }, { by: to });
  return task.id;
}

test('B167: an agent that answered with its own chat line and delivers a note about it: one line in the chat, the note in the feed', async () => {
  const id = await taskFor('alpha', 'Write one short line in chat to test the chat bubble.');
  await doit('room.chat', { text: 'Chat bubble test from Alpha: one line, as asked.' }, { by: 'alpha' });
  await doit('task.deliver', { id, summary: 'posted the line in chat' }, { by: 'alpha' });
  await sleep(100);
  assert.equal(chats(/posted the line in chat/).length, 0, 'no second chat line');
  assert.equal(chats(/Chat bubble test from Alpha/).length, 1);
  assert.ok(events('TASK', (e) => e.text.startsWith(`${id} delivered`) && /posted the line in chat/.test(e.text)).length, 'the note stays on the TASK line');
  assert.equal(S.ctx.tasks.list({ open: false }).find((t) => t.id === id).result, 'posted the line in chat', 'and in the task');
  await until(() => chatMd().includes('Chat bubble test from Alpha'));
  assert.ok(!chatMd().includes('posted the line in chat'));
  // other acknowledgements from the list, each the whole summary
  for (const ack of ['Said it in chat already.', 'Done, posted.', 'I posted my line in the chat']) {
    const k = await taskFor('alpha', `One more line, please (${ack}).`);
    await doit('room.chat', { text: `Line for ${ack}` }, { by: 'alpha' });
    await doit('task.deliver', { id: k, summary: ack }, { by: 'alpha' });
    await sleep(60);
    assert.equal(chats(new RegExp(`^${ack.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)).length, 0, ack);
  }
  // the same words again as its summary (case and punctuation aside): one line too
  const id2 = await taskFor('alpha', 'Once more in the chat, please.');
  await doit('room.chat', { text: 'Second chat bubble test from Alpha.' }, { by: 'alpha' });
  await doit('task.deliver', { id: id2, summary: 'second chat bubble test, from Alpha' }, { by: 'alpha' });
  await sleep(100);
  assert.equal(chats(/second chat bubble test/i).length, 1);
});

test('B167: a delivery whose summary is the answer still posts it, chat line or not', async () => {
  const id = await taskFor('alpha', 'What is the venue capacity?');
  await doit('task.deliver', { id, summary: 'The venue holds 180 seated, 240 standing.' }, { by: 'alpha' });
  await until(() => chats(/holds 180 seated/).length === 1);
  // an aside in the chat first, then a real answer: the answer is posted
  const id2 = await taskFor('alpha', 'And the parking?');
  await doit('room.chat', { text: 'Looking into it.' }, { by: 'alpha' });
  await doit('task.deliver', { id: id2, summary: 'Parking: 60 spaces behind the hall, free after 6 pm.' }, { by: 'alpha' });
  await until(() => chats(/60 spaces behind the hall/).length === 1);
  // the review's counter-examples: an aside, then an answer that starts with the aside or mentions the chat
  const id3 = await taskFor('alpha', 'What does the venue cost?');
  await doit('room.chat', { text: 'Checking.' }, { by: 'alpha' });
  await doit('task.deliver', { id: id3, summary: 'Checking complete: the venue costs $6,000.' }, { by: 'alpha' });
  await until(() => chats(/venue costs \$6,000/).length === 1);
  const id4 = await taskFor('alpha', 'Does the quote include tax?');
  await doit('room.chat', { text: 'On it.' }, { by: 'alpha' });
  await doit('task.deliver', { id: id4, summary: "The quote in chat doesn't include tax; the total is $6,000." }, { by: 'alpha' });
  await until(() => chats(/doesn't include tax/).length === 1);
  // a line it posted before this task is no reason to drop a summary with the same words
  const id5 = await taskFor('alpha', 'Say it again for this one.');
  await doit('task.deliver', { id: id5, summary: 'Looking into it.' }, { by: 'alpha' });
  await until(() => chats(/^Looking into it\.$/).length === 2);
});

test('B167: a job\'s task answer is one line in chat.md, never a "Done: <the ask>" line before it', async () => {
  const { task: t } = await doit('task.create', { to: 'codex', ask: 'Write one short line in chat to test the chat bubble.' }, { by: 'director' });
  const done = await until(() => S.ctx.tasks.list({ open: false }).find((x) => x.id === t.id && x.status === 'delivered'), 15000);
  await until(() => chatMd().includes(done.result.slice(0, 30)));
  await sleep(100);
  assert.ok(!/Codex:\*\* Done: /.test(chatMd()), chatMd());
  const card = S.ctx.chatList().filter((m) => m.task === t.id || (m.job && m.who === 'codex'));
  assert.equal(card.length, 1, 'one message in the app chat too');
});

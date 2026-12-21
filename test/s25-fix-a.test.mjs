// S25 review fixes (a), the last round before v0.1: a question about the board never clears it, and a clear is read from
// his words once, for a board view change only (P1 1); a respelled address after a DNS failure is probed and opened at
// its root, the path held for his confirmation (P1 3); the host's clear_board clears the board on screen, never a hidden
// default, and refuses a guess (P1 4); the clear's snapshot, count and write are one transaction (P1 5); host-only voice
// tools are the host's at execution (P2); a read-back is confirmed by a plain yes only (P2); an item is closed, skipped or
// parked by his affirmative words about that item (P2); show_agenda narrates only for a follow-up, and answers one when
// the drawer is open already (P3); diagnose counts close "all" as two (P3); a silent step at pace wait is no flash (P3).
// A real room on ports 5770-5781, fake providers, no paid call.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s25fixa-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const A = await import('../server/actions.mjs');
const K = await import('../server/agenda-keeper.mjs');
const D = await import('../server/diagnose.mjs');
const P = await import('../server/page-open.mjs');
const T = await import('../server/tour-focus.mjs');
const { startServer } = await import('../server/index.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con'], role: 'host' },
  { id: 'muse', kind: 'voice', name: 'Muse' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', voice: 'en-gb-storyteller-2' },
];

// ---------- pure ----------
test('P1 (1): only an affirmative ask clears the board: a question about it, a condition or a negation never does', () => {
  for (const t of ['Is the whiteboard empty? Open it so I can check', 'Did you clear the board?', 'If you clear the board we lose the sketch.', "Don't clear the board.", 'Is the board clear yet?', 'Open the whiteboard.', 'Was the board wiped?'])
    assert.equal(A.clearsBoard(t), false, t);
  for (const t of ['Nice, now empty the whiteboard.', 'Can you clear the whiteboard?', 'wipe the board please', "Let's clear the board and start again.", 'Okay. Erase the drawing.'])
    assert.equal(A.clearsBoard(t), true, t);
});

test('P2: a read-back is confirmed by a plain yes only; "Let\'s go back and change that decision" is none', () => {
  for (const t of ["Let's go back and change that decision.", "Yes, but change the owner to Alpha.", 'Right, wait, not quite.', 'Okay, actually make it Friday.', "Let's go.", 'Sounds about right?'])
    assert.equal(K.confirmsReadBack(t), false, t);
  for (const t of ['Yes.', "Yeah, that's right.", 'Correct.', 'Sounds good.', 'Perfect.']) assert.equal(K.confirmsReadBack(t), true, t);
  const now = Date.now();
  const ctx = (text) => ({ names: { human: 'Nic' }, agenda: { find: () => null }, readBacks: new Map([['2', { at: now - 1000 }]]), lastHuman: { text, at: now } });
  assert.equal(A.closeGuard(ctx("Let's go back and change that decision."), { item: 2, confirmed: true }).refused, true);
  assert.notEqual(A.closeGuard(ctx('Yes, that is right.'), { item: 2, confirmed: true }).refused, true);
});

test('P2: an item is closed, skipped or parked only by his affirmative words about that very item', () => {
  const it = { id: 1, title: 'Hello, one line each' };
  assert.equal(A.closesItemAsked("Sounds about right, don't skip the first one.", it), false);
  assert.equal(A.closesItemAsked('Should we skip the first one?', it), false);
  assert.equal(A.closesItemAsked('Skip it. The first one is fine.', it), false, 'the verb and the item in one clause');
  assert.equal(A.closesItemAsked('Park the first item.', it), true);
  assert.equal(A.closesItemAsked("Let's skip the first one, go.", it), true);
  assert.equal(A.closesItemAsked('Can we skip item one?', it), true);
});

test('P3: diagnose counts set_view close "all" as two changes, as the app does; the split goes with the stage', () => {
  assert.equal(D.toolEffects('set_view', { close: 'all' }), 2);
  assert.equal(D.toolEffects('set_view', { close: ['stage', 'beside'] }), 1);
  assert.equal(D.toolEffects('set_view', { close: 'panel, stage', artifact: 'x.md' }), 3);
  const t0 = Date.parse('2026-12-21T15:00:00.000Z'); const at = (ms) => new Date(t0 + ms).toISOString();
  const det = D.createDetector({ human: 'human', host: 'voice' });
  const evs = [
    { ts: at(0), src: 'human', tag: 'RT', text: 'turn taken', data: { turn_end: true, item_id: 'x' } },
    { ts: at(300), src: 'human', tag: 'STT', text: 'Close the chat and close the whiteboard.', data: { item_id: 'x', text: 'Close the chat and close the whiteboard.' } },
    { ts: at(320), src: 'voice', tag: 'TOOL', text: 'set_view', data: { tool: 'set_view', args: { close: 'all' } } },
    { ts: at(330), src: 'voice', tag: 'RT', text: 'the screen changed', data: { quiet: 'view', item_id: 'x' } },
  ];
  assert.equal(D.asksOfTurn(evs[1].text).length, 2);
  assert.equal(evs.flatMap((e, i) => det.push({ seq: i + 1, ...e }) || []).filter((h) => h.code === 'dropped-ask').length, 0);
});

test('P3: a silent intermediate zoom at pace wait waits for him, so it is never warned as flashing past', async () => {
  const ctx = { pages: { read: async () => ({ html: '<section id="a"></section><section id="b"></section>', parts: [{ kind: 'section', name: 'a' }, { kind: 'section', name: 'b' }] }) } };
  const plan = [{ show: 'p.html#a zoom', say: 'First, this part.' }, { show: 'p.html#a' }, { show: 'p.html#b zoom', say: 'Then this one.' }];
  assert.ok((await T.tourFocusWarnings(ctx, plan)).some((w) => /flashes past/.test(w)), 'at pace auto it flashes past');
  assert.equal((await T.tourFocusWarnings(ctx, plan, { pace: 'wait' })).filter((w) => /flashes past/.test(w)).length, 0);
});

test('P1 (3): a site nobody named gets the root only: a token path never goes to it', () => {
  const r = P.respellSite('https://con.live/invite/SecretInviteToken', { vocab: ['Conn'], said: '' });
  assert.equal(r.url, 'https://conn.live/'); assert.equal(r.path_held, true);
  assert.equal(P.respellSite('https://marvel.design/docs', { vocab: ['Marver'], said: 'open up marver.design' }).url, 'https://marver.design/docs', 'a site his words spell keeps a plain path');
});

// ---------- the room ----------
let S; let LEASE = null;
const act = (name, args = {}, call = {}) => A.doAction(S.ctx, name, args, call);
const VOICE = { channel: 'voice', by: 'voice' };
const CLI = (by) => ({ channel: 'cli', by });
const said = async (text) => { await sleep(3); S.ctx.lastHuman = { text, at: Date.now() }; S.ctx.bus.emit('human', 'STT', text, { data: { text } }); };
const calm = async () => {
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], humanTalkingAt: 0, namedTurn: null, lastHuman: null, closeRefusals: new Map(), closesDone: new Map() });
  S.ctx.turns?.starts?.clear?.();
};
const live = async (name = 'board.excalidraw', v) => JSON.parse((await S.ctx.artifacts.readVersion(name, v)).bytes.toString('utf8')).elements.filter((e) => !e.isDeleted);
const el = (id, x = 0) => ({ id, type: 'rectangle', x, y: 0, width: 40, height: 40, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, roughness: 1, opacity: 100, seed: 1, version: 1, versionNonce: 1, isDeleted: false, groupIds: [], boundElements: null, updated: 1, link: null, locked: false });
const boardWith = (...els) => Buffer.from(JSON.stringify({ type: 'excalidraw', version: 2, source: 'test', elements: els, appState: { viewBackgroundColor: '#ffffff' }, files: {} }));
const addStroke = (name, id) => S.ctx.artifacts.write(name, (buf) => { const j = JSON.parse(String(buf)); j.elements.push(el(id, 200)); return Buffer.from(JSON.stringify(j)); }, 'human');
const stage = (patch) => S.ctx.view.change({ patch: { stage: patch } }, 'human', { human: true });

before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'Purpose: the S25 review fixes.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Hello, one line each (2 min)\n2. Talk and control: the clock and the floor (5 min)\n3. All agents (4 min)\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S25 fix a', room: { ack: false }, runtimes_allowed: ['claude-code'], meeting: { agenda_follow: false }, participants: PEOPLE }));
  for (let i = 0; i < 12 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5770 + i, quiet: true, tailnet: false }); S.port = 5770 + i; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await S.ctx.markStarted();
  LEASE = (await act('room.take_control', { tab: 'tab-s25fixa' }, { channel: 'app', by: 'human' })).lease;
  await act('director.ping', { watch: true }, CLI('director'));
  Object.assign(S.ctx, { clipWaitMs: 1500, holdingMs: 60_000, firstLineMs: 60_000, paintMs: 0 });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

const status = (id) => S.ctx.agenda.list().find((x) => x.id === id).status;

test('P2 (room): "Sounds about right, don\'t skip the first one" never marks item 1 done; "Park the first item" parks it', async () => {
  await calm();
  await said("Sounds about right, don't skip the first one.");
  const done = await act('agenda.set_item', { item: 1, status: 'done' }, VOICE);
  assert.equal(done.refused, true, JSON.stringify(done)); assert.equal(status(1), 'next');
  await said('Park the first item.');
  const park = await act('agenda.set_item', { item: 1, status: 'parked' }, VOICE);
  assert.notEqual(park.refused, true, JSON.stringify(park)); assert.equal(status(1), 'parked');
  await S.ctx.agenda.setItem({ item: 2, status: 'now' }, 'human');
});

test('P3 (room): "Can you open the agenda?" is answered by the drawer alone; with it open, "tell me what\'s next" is still answered', async () => {
  await calm();
  S.ctx.agendaAgreed = true;
  if (S.ctx.view.get().agenda) await S.ctx.view.setAgenda(false, 'human', 'test');
  await said('Can you open the agenda?');
  const r = await act('agenda.show', { open: true }, VOICE);
  assert.equal(r.no_reply, true, JSON.stringify(r)); assert.equal(S.ctx.view.get().agenda, true);
  await said("Open the agenda and tell me what's next.");
  const again = await act('agenda.show', { open: true }, VOICE);
  assert.notEqual(again.no_reply, true, JSON.stringify(again));
  assert.match(again.note, /Now answer the rest of his words in one short line: item 2/);
  await S.ctx.view.setAgenda(false, 'human', 'test');
});

test('P1 (1): "Is the whiteboard empty? Open it so I can check" opens the board and erases nothing; an unrelated view change is never a clear; a clear is read once', async () => {
  await calm();
  await act('board.section', { title: 'How the room works', items: ['You', 'Conn', 'Agents'], focus: false }, CLI('director'));
  const n = (await live()).length; assert.ok(n > 0);
  await said('Is the whiteboard empty? Open it so I can check');
  const r = await act('view.set', { focus: 'board.excalidraw', reason: 'showing the board' }, VOICE);
  assert.equal(r.cleared, undefined, JSON.stringify(r)); assert.equal((await live()).length, n);
  assert.equal(S.ctx.view.get().stage.tab, 'board.excalidraw');
  // his clear, then within 20 s a view change of the panel: no clear read into it
  await said('Clear the board.');
  await act('view.set', { panel: 'chat', reason: 'the chat' }, VOICE);
  assert.equal((await live()).length, n, 'opening the chat cleared nothing');
  // the board view change on his words clears it, once
  const c = await act('view.set', { close: 'stage', focus: 'board.excalidraw', reason: 'Clearing the board' }, VOICE);
  assert.equal(c.cleared, n, JSON.stringify(c));
  await act('artifact.restore', { name: 'board.excalidraw', version: c.undo.args.version }, CLI('director'));
  assert.equal((await live()).length, n);
  const twice = await act('view.set', { focus: 'board.excalidraw', reason: 'the board' }, VOICE);
  assert.equal(twice.cleared, undefined, 'the same words are never read as a clear twice'); assert.equal((await live()).length, n);
});

test('P1 (4): with another board focused, the host\'s clear_board clears that one and never the hidden board.excalidraw; two on screen is a question', async () => {
  await calm();
  await S.ctx.artifacts.write('sketch.excalidraw', boardWith(el('s1'), el('s2', 60)), 'director');
  const main = (await live()).length; assert.ok(main > 0);
  await stage({ tab: 'sketch.excalidraw', beside: null });
  await said('Clear the board.');
  const r = await act('board.clear', {}, VOICE);
  assert.equal(r.name, 'sketch.excalidraw', JSON.stringify(r)); assert.equal(r.cleared, 2);
  assert.equal((await live('sketch.excalidraw')).length, 0); assert.equal((await live()).length, main, 'the hidden board is untouched');
  // the host naming the hidden one while another is on screen: refused, nothing cleared
  await assert.rejects(act('board.clear', { name: 'board.excalidraw' }, VOICE), (e) => e.status === 409);
  // two boards on screen: refused
  await S.ctx.artifacts.write('sketch.excalidraw', boardWith(el('s3')), 'director');
  await stage({ tab: 'sketch.excalidraw', beside: 'board.excalidraw' });
  await assert.rejects(act('board.clear', {}, VOICE), (e) => e.status === 409 && /two boards are on screen/.test(e.message));
  // none on screen, two in the room: refused
  await stage({ tab: null, beside: null });
  await assert.rejects(act('board.clear', {}, VOICE), (e) => e.status === 409 && /which one/.test(e.message));
  assert.equal((await live()).length, main); assert.equal((await live('sketch.excalidraw')).length, 1);
});

test('P1 (5): a stroke landing while the board is cleared is either kept in the undo version or survives the clear', async () => {
  await calm();
  await S.ctx.artifacts.write('race.excalidraw', boardWith(el('r1'), el('r2', 60)), 'director');
  await stage({ tab: 'race.excalidraw', beside: null });
  const arts = S.ctx.artifacts; const orig = { readVersion: arts.readVersion, update: arts.update };
  let stroke = null;
  // the stroke is sent right after the clear's first artifact call (where the old snapshot and the write were apart)
  const hook = (k) => (...args) => { const p = orig[k](...args); if (!stroke && args[0] === 'race.excalidraw') stroke = addStroke('race.excalidraw', 'r3'); return p; };
  arts.readVersion = hook('readVersion'); arts.update = hook('update');
  let r;
  try { r = await act('board.clear', {}, VOICE); await stroke; } finally { Object.assign(arts, orig); }
  assert.ok(stroke, 'the stroke was sent during the clear');
  const after = (await live('race.excalidraw')).map((e) => e.id);
  const undo = (await live('race.excalidraw', r.undo.args.version)).map((e) => e.id);
  for (const id of ['r1', 'r2', 'r3']) assert.ok(after.includes(id) || undo.includes(id), `${id} is lost: after ${after}, undo ${undo}`);
  assert.equal(r.cleared, undo.length, 'the count is of the undo version');
});

test('P2: a secondary voice cannot clear the board, nor call any host-only voice tool, at execution', async () => {
  await calm();
  await S.ctx.artifacts.write('race.excalidraw', boardWith(el('m1')), 'director');
  await assert.rejects(act('board.clear', {}, { channel: 'voice', by: 'muse', tool: 'clear_board' }), (e) => e.status === 403);
  await assert.rejects(act('board.clear', {}, { channel: 'voice', by: 'muse' }), (e) => e.status === 403);
  await assert.rejects(act('agenda.show', { open: true }, { channel: 'voice', by: 'muse', tool: 'show_agenda' }), (e) => e.status === 403 && /host's tool/.test(e.message));
  assert.equal((await live('race.excalidraw')).length, 1);
  assert.ok(!A.voiceTools(S.ctx, 'muse').some((t) => t.name === 'clear_board'));
});

test('P1 (3): after a DNS failure, the respelled site is probed and opened at its root; the invite path is held for his yes', async () => {
  await calm();
  const looked = []; const fetched = [];
  S.ctx.linkLookup = async (h) => { looked.push(h); if (/^con\.live$/.test(h)) throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); return [{ address: '93.184.216.34', family: 4 }]; };
  S.ctx.probeFetch = async (href) => { fetched.push(String(href)); return { headers: new Headers() }; };
  try {
    await said('Open my con.live invite link.');
    const r = await act('page.open', { url: 'https://con.live/invite/SecretInviteToken?x=1#y', reason: 'opening the invite' }, VOICE);
    assert.equal(r.url, 'https://conn.live/', JSON.stringify(r)); assert.equal(r.confirm, true); assert.equal(r.respelled?.path_held, true);
    assert.ok(looked.includes('conn.live'));
    assert.ok(!fetched.some((u) => /conn\.live\/./.test(u) || /SecretInviteToken/.test(u) && /conn\.live/.test(u)), `fetched: ${fetched}`);
    assert.ok(!S.ctx.artifacts.list().some((x) => /SecretInviteToken/.test(x.url || '')), 'no tab carries the token');
    assert.match(r.note, /path\) was not sent to conn\.live/);
  } finally { S.ctx.linkLookup = null; S.ctx.probeFetch = null; }
});

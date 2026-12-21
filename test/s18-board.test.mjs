// S18, the 17 Dec Test 6 (naming Conn Live): the whiteboard rows B256 to B259 (docs/backlog.md). The board versions
// are the room's own (2026-12-17-test-6, artifacts/.versions/board.excalidraw v8, v9, v10, in test/fixtures/s18-board).
// - B257: a full write tombstones what it leaves out and stamps what it changes above any open editor's versions.
// - B258: a write keeps the human's view; board.focus (and a new section) eases it to a section.
// - B256: board.section lays a timeline out: sections to the right, a 160 gutter, tops aligned, sized to their content;
//   the render check finds overlaps and text that does not fit.
// - B259: one colour per participant, the orb's: in state.json, status, the board's vote circles; agent.add color works.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s18-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const B = await import('../server/board.mjs');
const O = await import('../server/orb-colors.mjs');
const D = await import('../server/directives.mjs');
const F = await import('../app/src/lib/board-focus.ts');
const LOOK = await import('../app/src/lib/orb-look.ts');
const { startServer } = await import('../server/index.mjs');
const { doAction, voiceTools, voiceAction } = await import('../server/actions.mjs');

const fixture = (v) => fs.readFileSync(path.join(ROOT, `test/fixtures/s18-board/v${v}.excalidraw`), 'utf8');
const els = (s) => JSON.parse(String(s)).elements;
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
/** an open editor that loaded a board: Excalidraw re-measures the text once the fonts load and bumps every element by
 *  one with a fresh versionNonce (whiteboard.tsx refresh); a low nonce makes the tie go its way, as it did in the room */
const openEditor = (content) => els(content).map((e) => ({ ...e, version: e.version + 1, versionNonce: 0 }));
const shown = (list) => list.filter((e) => !e.isDeleted);

/* ------------------------------------------------------------------ B257: sync */

test('B257: the stacked mess (v8 to v9): a full write that leaves elements out leaves them live; stamped, they are tombstones', () => {
  const editor = openEditor(fixture(8));
  const v9 = fixture(9);
  // as it was in the room: the write named only its 13 new elements, so the 17 old ones stayed drawn under them
  const before = F.reconcile(editor, els(v9));
  assert.equal(shown(before).length, 30, 'v9 drawn over v8: 13 new + 17 old elements live');
  assert.ok(shown(before).some((e) => e.id === 'must'), 'the old "What the name must say" box is still drawn');
  // stamped against v8: every left-out element comes back deleted, with a version above the editor's
  const stamped = B.boardStamp(v9, fixture(8));
  const tombs = els(stamped).filter((e) => e.isDeleted);
  assert.equal(tombs.length, 17);
  for (const t of tombs) assert.ok(t.version > editor.find((e) => e.id === t.id).version, `${t.id} wins`);
  const after = F.reconcile(editor, els(stamped));
  assert.deepEqual(shown(after).map((e) => e.id).sort(), els(v9).map((e) => e.id).sort(), 'only v9 is drawn');
  // the render check saw the mess: v8 stacked boxes over each other
  const merged = shown(before);
  assert.ok(B.checkBoard(merged).some((w) => w.kind === 'overlap'), 'the stacked board fails the render check');
});

test('B257: the blank section 2 (v9 to v10): a rewritten text at version 2 lost to the editor\'s re-measured copy; stamped, it wins', () => {
  const editor = openEditor(fixture(9));
  const v10 = fixture(10);
  const s1b = (list) => list.find((e) => e.id === 's1b');
  assert.equal(s1b(els(v10)).version, 2); assert.equal(s1b(editor).version, 2, 'the same version: the tie goes to the editor');
  const before = F.reconcile(editor, els(v10));
  assert.notEqual(s1b(before).text, s1b(els(v10)).text, 'in the room: section 2 kept the old copy, not what was written');
  const stamped = els(B.boardStamp(v10, fixture(9)));
  assert.ok(s1b(stamped).version >= 2 + B.MARGIN, `a changed element is stamped above any editor (v${s1b(stamped).version})`);
  assert.equal(s1b(F.reconcile(editor, stamped)).text, s1b(els(v10)).text, 'the write wins: section 2 shows its text');
  // an element the write leaves as it was keeps its version: a stroke the human is making there is not undone
  const title = stamped.find((e) => e.id === 's1h');
  assert.equal(title.version, els(fixture(9)).find((e) => e.id === 's1h').version);
  const editing = editor.map((e) => (e.id === 's1h' ? { ...e, version: e.version + 3, text: 'his edit' } : e));
  assert.equal(F.reconcile(editing, stamped).find((e) => e.id === 's1h').text, 'his edit');
  // nothing to stamp: the bytes come back as they were
  assert.equal(B.boardStamp(fixture(9), fixture(9)), fixture(9));
  assert.equal(B.boardStamp('not json', fixture(9)), 'not json');
});

/* ------------------------------------------------------------------ B256: sections and the render check */

const CAST = O.castOf({ participants: [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code', avatar: 'logo:claude', color: '#D97757' },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', avatar: 'logo:codex', color: '#5B63F2' },
  { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'antigravity', model: 'gemini-4-neon-high', avatar: 'logo:gemini', color: '#1F9D55' }] });
const TIMELINE = [
  { title: 'What the name must say', body: 'Short, sayable, easy to spell by ear. Works as a CLI command. Could double as the host\'s name.' },
  { title: 'Candidates', items: [
    { title: 'Stagedoor', note: 'the door the crew walks through to the show', chips: ['stagedoor.dev:free', 'getstagedoor.com:free'], score: 3.4 },
    { title: 'Flyloft', note: 'where the crew works above the stage', chips: ['flyloft.dev:free', 'getflyloft.com:unknown'], score: 3.0 },
    { title: 'Bandstand', note: 'leading an ensemble of voices', chips: ['getbandstand.com:free', { label: 'band.ai', state: 'risk' }], score: 3.8 },
    { title: 'Parley', note: 'already a multi-agent chat room', chips: ['parley:taken'], score: 1.5, tone: 'folded' }] },
  { title: 'Blind vote', items: [
    { title: 'Bandstand', votes: ['codex', 'neon', 'director'], score: 17, max: 20, tone: 'decided' },
    { title: 'Stagedoor', votes: ['codex', 'Neon'], score: 13, max: 20 },
    { title: 'Slot', votes: ['neon'], score: 9, max: 20 }] },
  { title: 'Nic\'s picks', kind: 'list', items: [{ title: 'Bandstand', note: 'the room as a band: one lead, many voices', tone: 'decided', votes: ['human'] }, { title: 'Stagedoor', note: 'runner-up, the .dev is free', tone: 'open', votes: ['human'] }] },
];

test('B256: four sections in a timeline: to the right, a 160 gutter, tops aligned, each sized to its content, nothing overwritten', () => {
  let board = { type: 'excalidraw', version: 2, elements: [] }; const made = [];
  for (const s of TIMELINE) { const r = B.addSection(board, s, { cast: CAST, now: Date.parse('2026-12-17T15:05:00Z') }); board = r.board; made.push(r.section); }
  assert.deepEqual(made.map((s) => s.number), [1, 2, 3, 4]);
  for (let i = 1; i < made.length; i++) {
    assert.equal(made[i].bounds.x, made[i - 1].bounds.x + made[i - 1].bounds.width + B.GUTTER, `section ${i + 1} sits a gutter to the right`);
    assert.equal(made[i].bounds.y, made[0].bounds.y, 'tops aligned');
  }
  assert.notEqual(made[1].bounds.height, made[2].bounds.height, 'each section is as tall as its content');
  for (const s of made) {
    const mine = board.elements.filter((e) => e.customData?.fl?.section === s.id);
    const b = B.boundsOf(mine);
    assert.ok(b.x >= s.bounds.x && b.y >= s.bounds.y && b.x + b.width <= s.bounds.x + s.bounds.width && b.y + b.height <= s.bounds.y + s.bounds.height, `${s.title}: everything inside its box`);
  }
  assert.deepEqual(B.checkBoard(board.elements), [], 'the render check passes');
  // the vocabulary: chips by state, score bars, vote circles in the orb colours with initials, a numbered header
  const by = (part) => board.elements.filter((e) => e.customData?.fl?.part === part);
  assert.deepEqual([...new Set(by('chip').map((e) => e.customData.fl.state))].sort(), ['ok', 'risk', 'unknown']);
  assert.equal(by('chip').find((e) => e.customData.fl.state === 'ok').backgroundColor, B.CHIP.ok.fill);
  assert.equal(by('score').length, 7);
  const neon = by('vote').filter((e) => e.customData.fl.by === 'Neon');
  assert.equal(neon.length, 3); assert.ok(neon.every((e) => e.backgroundColor === '#1F9D55'), 'Neon votes in its own green, not purple');
  assert.ok(by('vote').some((e) => e.backgroundColor === '#E07A55'), 'Claude in its orb\'s orange');
  const initials = board.elements.filter((e) => e.type === 'text' && /-v\d+-t$/.test(e.id)).map((e) => e.text);
  assert.ok(initials.includes('Ne') && initials.includes('Ni') && initials.includes('Cod') && initials.includes('Cl'), 'Neon and Nic, Codex and Claude told apart');
  const nic = by('vote').filter((e) => e.customData.fl.human);
  assert.equal(nic.length, 2); assert.ok(nic.every((e) => e.backgroundColor === '#ffffff' && e.strokeWidth === 3), 'the human\'s vote is a ring, every agent\'s a disc');
  assert.equal(board.elements.find((e) => e.id === 'blind-vote-badge-n').text, '3');
  assert.match(board.elements.find((e) => e.id === 'blind-vote-time').text, /^\d\d:\d\d$/);
  // a section added after section 2 moves 3 and 4 to the right; 1 and 2 stay; still no overlap
  const at3 = made[2].bounds.x;
  const r = B.addSection(board, { title: 'Domains', after: '2', items: ['conn.live'] }, { cast: CAST });
  assert.equal(r.section.bounds.x, made[1].bounds.x + made[1].bounds.width + B.GUTTER);
  assert.deepEqual(r.moved, ['blind-vote', 'nics-picks']);
  assert.equal(B.sectionsOf(r.board.elements).find((s) => s.id === 'blind-vote').x, at3 + r.section.bounds.width + B.GUTTER);
  assert.deepEqual(B.checkBoard(r.board.elements), []);
  assert.throws(() => B.addSection(board, { title: 'x' }), /body or items/);
  assert.throws(() => B.addSection(board, { title: 'x', body: 'y', after: 'nope' }), /no section/);
});

test('B256: the render check: overlapping boxes and text that runs out of its box', () => {
  const box = (id, x, y, w, h) => ({ id, type: 'rectangle', x, y, width: w, height: h, version: 1, versionNonce: 1 });
  const text = (id, x, y, t, extra = {}) => ({ id, type: 'text', x, y, width: 10, height: 25, text: t, fontSize: 20, version: 1, versionNonce: 1, ...extra });
  const w = B.checkBoard([box('a', 0, 0, 400, 300), box('b', 200, 100, 400, 300), box('inner', 20, 20, 100, 50), text('t', 20, 200, 'Agents run the room: agenda, whiteboard, pages')]);
  assert.ok(w.some((x) => x.kind === 'overlap' && x.ids.includes('a') && x.ids.includes('b')), 'two boxes cross');
  assert.ok(!w.some((x) => x.ids.includes('inner')), 'a box inside another is part of it');
  assert.ok(w.some((x) => x.kind === 'overflow' && x.ids[0] === 't'), 'the long line runs out of its box');
  const bound = B.checkBoard([box('c', 0, 0, 120, 40), text('ct', 0, 0, 'a label far too long for it', { containerId: 'c' })]);
  assert.ok(bound.some((x) => x.kind === 'overflow'), 'a bound label wider than its box');
  assert.equal(B.textWidth('abcd', 20), 48);
  assert.deepEqual(B.wrap('one two three four', 20, 100), ['one two', 'three', 'four']);
});

/* ------------------------------------------------------------------ B258: focus (pure) */

test('B258: focus targets, by section, ids or bounds; the app keeps the view on a write', () => {
  let board = { elements: [] };
  for (const s of TIMELINE) board = B.addSection(board, s, { cast: CAST }).board;
  const vote = B.focusBounds(board.elements, { section: 'vote' });
  assert.equal(vote.section.title, 'Blind vote'); assert.equal(vote.section.number, 3);
  assert.deepEqual(B.focusBounds(board.elements, { section: '3' }).bounds, vote.bounds);
  assert.deepEqual(B.focusBounds(board.elements, { section: 'section 3' }).bounds, vote.bounds);
  assert.deepEqual(B.focusBounds(board.elements, { ids: ['blind-vote'] }).bounds, vote.bounds, 'a section id frames the section');
  assert.deepEqual(B.focusBounds(board.elements, { bounds: { x: 1, y: 2, width: 3, height: 4 } }).bounds, { x: 1, y: 2, width: 3, height: 4 });
  assert.throws(() => B.focusBounds(board.elements, { section: 'pricing' }), /no section/);
  // a board drawn by hand (Test 6's own): the box around a heading
  const hand = B.focusBounds(els(fixture(10)), { section: 'Candidates' });
  assert.equal(hand.bounds.x, 600); assert.equal(hand.bounds.width, 520);
  // the app: a padded target, a focus that waits for its board to mount, consumed once
  const t = F.focusTarget({ bounds: { x: 100, y: 50, width: 400, height: 300 }, padding: 48 });
  assert.deepEqual([t.x, t.y, t.width, t.height], [52, 2, 496, 396]);
  const seen = [];
  const off = F.onBoardFocus((f) => seen.push(f.name));
  F.boardFocusFromServer({ name: 'board.excalidraw', bounds: { x: 0, y: 0, width: 10, height: 10 } }, 1000);
  F.boardFocusFromServer({ name: 'board.excalidraw', bounds: { x: 0, y: 0 } }, 1000);
  off();
  assert.deepEqual(seen, ['board.excalidraw'], 'a focus without bounds is dropped');
  assert.ok(F.pendingFocus('board.excalidraw', 1000 + F.FOCUS_FRESH_MS - 1));
  assert.equal(F.pendingFocus('board.excalidraw', 1000 + F.FOCUS_FRESH_MS + 1), null, 'too old to replay');
  F.consumeFocus(F.pendingFocus('board.excalidraw', 1001));
  assert.equal(F.pendingFocus('board.excalidraw', 1001), null);
  // whiteboard.tsx: a remote write refits only an empty board (or a restore); a focus eases there, animated
  const wb = src('app/src/components/whiteboard.tsx');
  assert.match(wb, /b\.onRemote = \(wasEmpty\) => \(!wasEmpty \? undefined/);
  assert.match(wb, /scrollToContent\(focusTarget\(f\) as never, \{ fitToViewport: true.*animate: true/);
  assert.match(src('app/src/lib/live.ts'), /case "board-focus":\s*\n\s*boardFocusFromServer\(msg\)/);
});

/* ------------------------------------------------------------------ B259: one colour */

test('B259: the orb colour as the app paints it: the server port matches orb-look, and a Gemini spark wears its own colour', () => {
  const neon = CAST.find((c) => c.id === 'neon');
  assert.equal(neon.mark, 'logo:antigravity'); assert.equal(neon.color, '#1F9D55', 'Neon, added with green, is green');
  assert.equal(LOOK.lookOf('logo:antigravity', '#1F9D55').paint.hue, '#1F9D55', 'the app paints Antigravity\'s mark green too (B265)');
  assert.equal(LOOK.lookOf('logo:antigravity', '').paint.hue, LOOK.ORB.gemini.hue, 'with no colour it stays Neon\'s purple');
  assert.equal(LOOK.lookOf('spark', '#1F9D55').paint.hue, '#1F9D55', 'the Gemini spark too');
  assert.equal(LOOK.hueOf('spark', '#1F9D55'), undefined, 'the roster keeps its own colour');
  assert.equal(LOOK.lookOf('spark', '').paint.hue, LOOK.ORB.gemini.hue, 'a spark with no colour stays purple');
  assert.equal(LOOK.lookOf('claude', '#0000ef').paint.hue, LOOK.ORB.claude.hue, 'Claude keeps its own');
  // parity: the server's hue for a member is the app's lookOf(markOf(member), its hex).paint.hue
  const members = [
    { id: 'codex', name: 'Codex', avatar: 'logo:codex', runtime: 'codex', color: '#5B63F2' },
    { id: 'neon', name: 'Neon', avatar: 'logo:gemini', runtime: 'antigravity', color: '#1F9D55' },
    { id: 'dark', name: 'Dark', avatar: 'initial', runtime: 'claude-code', color: '#0000ef' },
    { id: 'pale', name: 'Pale', avatar: 'glyph:p', runtime: 'claude-code', color: '#fafafa' },
    { id: 'herm', name: 'Hermes', avatar: 'logo:hermes', runtime: 'hermes', color: '#8A6A3B' },
    { id: 'alpha', name: 'Alpha', avatar: 'initial', runtime: 'claude-code', color: '#16794B' }];
  for (const m of members) {
    const appMark = LOOK.markOf({ ...m, mode: 'job' });
    assert.equal(O.markOf({ ...m, mode: 'job' }), appMark, `${m.name}: the same mark`);
    assert.equal(O.orbHue(appMark, m.color), LOOK.lookOf(appMark, m.color).paint.hue, `${m.name}: the same hue`);
  }
  assert.equal(O.toHex('oklch(0.62 0.17 258)').length, 7);
  assert.equal(O.namedColor('green'), '#2f9e44'); assert.equal(O.namedColor('#123456'), '#123456');
  assert.match(src('app/src/lib/roster.ts'), /hueOf\(markOf\([^;]*\), x\.color\)/, 'the roster lets the spark keep its colour');
});

/* ------------------------------------------------------------------ the room: actions, state.json, the voice tool, jobs */

let S; let ctx;
const pushes = [];
const CONFIG = { title: 'S18 room', participants: [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', avatar: 'logo:codex', color: '#5B63F2' }] };
const DIRECTOR = { channel: 'cli' }; const HUMAN = { channel: 'app' }; const VOICE = { channel: 'voice', by: 'voice' };
before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(CONFIG));
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5230 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; ctx.endGraceMs = 300;
  await ctx.markStarted();
  ctx.bus.tap((type, p) => { if (type === 'board-focus') pushes.push(p); });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B257 in the room: every write path stamps the board (an action, the director\'s own file edit)', async () => {
  const w1 = await doAction(ctx, 'artifact.write', { name: 'board.excalidraw', content: fixture(8), base_version: 0 }, HUMAN);
  const w2 = await doAction(ctx, 'artifact.write', { name: 'board.excalidraw', content: fixture(9), base_version: w1.artifact.version, reason: 'Clean rebuild' }, DIRECTOR);
  const stored = els(fs.readFileSync(path.join(DIR, 'artifacts/board.excalidraw'), 'utf8'));
  assert.equal(stored.filter((e) => e.isDeleted).length, 17, 'v8\'s elements are tombstones in the stored file');
  assert.ok(stored.filter((e) => !e.isDeleted).every((e) => e.version > B.MARGIN), 'the new elements are stamped');
  assert.ok(w2.warnings === undefined || Array.isArray(w2.warnings));
  // the director edits the file itself (watched): the same stamp
  const raw = fixture(10);
  fs.writeFileSync(path.join(DIR, 'artifacts/board.excalidraw'), raw);
  const a = await ctx.artifacts.check('board.excalidraw', 'director');
  assert.equal(a.version, w2.artifact.version + 1);
  const after = els(fs.readFileSync(path.join(DIR, 'artifacts/board.excalidraw'), 'utf8'));
  assert.ok(after.find((e) => e.id === 's1b').version > B.MARGIN, 'section 2\'s rewritten text wins');
  assert.ok(after.find((e) => e.id === 'resbox').isDeleted, 'old tombstones are carried forward');
  // the kept version is the stamped one
  const kept = await doAction(ctx, 'artifact.read', { name: 'board.excalidraw', version: a.version }, DIRECTOR).catch(() => null);
  if (kept?.content) assert.ok(els(kept.content).find((e) => e.id === 's1b').version > B.MARGIN);
  // a raw write that stacks boxes gets warnings back
  const stacked = JSON.stringify({ type: 'excalidraw', elements: [...els(fixture(9)), ...els(fixture(8))] });
  const w3 = await doAction(ctx, 'artifact.write', { name: 'board.excalidraw', content: stacked, base_version: a.version }, DIRECTOR);
  assert.ok(w3.warnings?.some((x) => /overlap/.test(x)), 'the render check answers the write');
  fs.rmSync(path.join(DIR, 'artifacts/board.excalidraw'));
  await ctx.artifacts.check('board.excalidraw');
});

test('B256 + B258 + B259 in the room: board.section draws in orb colours and focuses; board.focus moves the view; the voice tool', async () => {
  // B259: state.json and status carry the orb colours; agent.add's colour is the orb's
  const add = await doAction(ctx, 'agent.add', { preset: 'gemini', id: 'neon', name: 'Neon', avatar: 'logo:gemini', color: '#1F9D55', aliases: ['Nion'] }, DIRECTOR);
  assert.equal(add.orb_color, '#1F9D55', 'agent.add says the colour its orb wears');
  await ctx.saveStateNow();
  const cast = JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8')).cast;
  assert.equal(cast.find((c) => c.id === 'neon').color, '#1F9D55', 'state.json cast');
  assert.equal(cast.find((c) => c.id === 'director').color, O.ORB_HUE.claude);
  assert.equal(ctx.status().cast.find((p) => p.id === 'codex').color, '#5B63F2', 'room.status');
  const green = await doAction(ctx, 'agent.add', { id: 'leaf', name: 'Leaf', runtime: 'antigravity', color: 'green' }, DIRECTOR);
  assert.equal(green.agent.color, '#2f9e44'); assert.equal(green.orb_color, '#2f9e44');

  pushes.length = 0;
  const made = [];
  for (const s of TIMELINE) made.push(await doAction(ctx, 'board.section', s, DIRECTOR));
  assert.deepEqual(made.map((m) => m.section.number), [1, 2, 3, 4]);
  assert.ok(made.every((m) => m.warnings.length === 0), 'no warnings');
  assert.equal(made.at(-1).artifact.id, 'board.excalidraw', 'the board is made on first use');
  assert.equal(made.at(-1).sections.length, 4);
  assert.equal(pushes.length, 4, 'each new section brings the view to it');
  assert.deepEqual(pushes.at(-1).bounds, made.at(-1).section.bounds);
  assert.equal(ctx.view.get().stage.tab, 'board.excalidraw', 'and the board is on stage');
  const board = els(fs.readFileSync(path.join(DIR, 'artifacts/board.excalidraw'), 'utf8'));
  assert.ok(board.filter((e) => e.customData?.fl?.part === 'vote' && e.customData.fl.by === 'Neon').every((e) => e.backgroundColor === '#1F9D55'));
  // sections never overwrite: an agent's raw write on top keeps working, and the next section goes to its right
  const raw = await doAction(ctx, 'artifact.read', { name: 'board.excalidraw' }, DIRECTOR);
  const j = JSON.parse(raw.content);
  j.elements.push({ id: 'note', type: 'text', x: made.at(-1).section.bounds.x + made.at(-1).section.bounds.width + 40, y: 0, width: 200, height: 25, text: 'raw note', fontSize: 20, version: 1, versionNonce: 5 });
  await doAction(ctx, 'artifact.write', { name: 'board.excalidraw', content: JSON.stringify(j), base_version: raw.version }, DIRECTOR);
  const fifth = await doAction(ctx, 'board.section', { title: 'Next steps', body: 'Register stagedoor.dev today.', focus: false }, DIRECTOR);
  assert.ok(fifth.section.bounds.x >= made.at(-1).section.bounds.x + made.at(-1).section.bounds.width + 40 + B.GUTTER);
  assert.equal(pushes.length, 4, 'focus: false only draws');

  // B258: board.focus by section, from the director and from Conn's voice tool
  const f = await doAction(ctx, 'board.focus', { section: 'vote' }, DIRECTOR);
  assert.equal(f.section.number, 3); assert.equal(f.applied, true);
  assert.deepEqual(pushes.at(-1).bounds, made[2].section.bounds);
  assert.equal(pushes.at(-1).padding, 48);
  assert.ok(ctx.bus.recent.some((e) => e.tag === 'LAYOUT' && /focus on section 3 "Blind vote"/.test(e.text)));
  assert.ok(voiceTools(ctx, 'voice').some((t) => t.name === 'show_board_section'));
  const v = voiceAction('show_board_section');
  assert.equal(v.action.name, 'board.focus');
  await doAction(ctx, 'board.focus', { section: '2' }, VOICE);
  assert.equal(pushes.at(-1).section.title, 'Candidates');
  await assert.rejects(doAction(ctx, 'board.focus', {}, DIRECTOR), /section, ids or bounds/);
  await assert.rejects(doAction(ctx, 'board.focus', { section: 'pricing' }, DIRECTOR), /no section/);
  // the board's lock: two sections at once both land, side by side
  const [p1, p2] = await Promise.all([doAction(ctx, 'board.section', { title: 'Codex round', body: 'a', focus: false }, DIRECTOR), doAction(ctx, 'board.section', { title: 'Neon round', body: 'b', focus: false }, DIRECTOR)]);
  assert.notEqual(p1.section.bounds.x, p2.section.bounds.x);
  assert.deepEqual(B.checkBoard(els(fs.readFileSync(path.join(DIR, 'artifacts/board.excalidraw'), 'utf8'))).filter((w) => w.kind === 'overlap'), []);
});

test('B256: a job draws a section through its room block', async () => {
  const block = (o) => `Done.\n\n\`\`\`room\n${JSON.stringify(o)}\n\`\`\``;
  const ok = D.parseDirectives(block({ section: { title: 'Codex shortlist', items: [{ title: 'Rolling', chips: ['rolling.dev:free'] }] }, say: 'Section on the board.' }));
  assert.deepEqual(ok.problems, []); assert.equal(ok.directives.section.title, 'Codex shortlist');
  assert.ok(D.parseDirectives(block({ section: { title: 'x' } })).problems.some((p) => /body or items/.test(p)));
  assert.ok(D.parseDirectives(block({ section: { title: 'x', body: 'y', color: 'red' } })).problems.some((p) => /section\.color is not a known field/.test(p)));
  const out = await D.playDirectives(ctx, 'codex', { plan: [], release: false, section: ok.directives.section });
  assert.ok(out.section, 'drawn');
  const board = els(fs.readFileSync(path.join(DIR, 'artifacts/board.excalidraw'), 'utf8'));
  assert.ok(board.some((e) => e.customData?.fl?.part === 'section' && e.customData.fl.title === 'Codex shortlist'));
  assert.ok(ctx.bus.recent.some((e) => e.src === 'codex' && /drew section \d+ "Codex shortlist"/.test(e.text)));
});

test('skills: the whiteboard skill is built on sections, the director presents the board', () => {
  const wb = src('skill/agent/whiteboard.md');
  for (const w of ['board.section', 'board.focus', 'timeline', 'never rebuild', 'warnings', '"section"']) assert.ok(wb.toLowerCase().includes(w.toLowerCase()), w);
  const vis = src('skill/director/visuals.md');
  assert.match(vis, /## Present the board/);
  assert.match(vis, /board\.focus/);
  for (const f of ['skill/agent/whiteboard.md', 'skill/director/visuals.md', 'server/board.mjs', 'server/board-actions.mjs', 'server/orb-colors.mjs']) assert.doesNotMatch(src(f), /\u2014/, `${f}: no em dash`);
});

/* ------------------------------------------------------------------ the S18 review round (Codex, 18 items) and Nic's two */

test('review P1: a human save keeps its versions (its tab never adopts the echo), so a later write cannot undo an unsaved move', () => {
  const el = (id, version, x = 0) => ({ id, type: 'rectangle', x, y: 0, width: 10, height: 10, version, versionNonce: 7 });
  const scene = (...e) => JSON.stringify({ type: 'excalidraw', elements: e });
  const stored1 = B.boardStamp(scene(el('a', 2, 5)), scene(el('a', 1)), { own: true });
  assert.equal(els(stored1)[0].version, 2, 'the human\'s save is stored as the tab holds it');
  // the tab moves it again (v3, not saved yet); an agent adds an unrelated element with a copy of what it read
  const agent = B.boardStamp(scene(el('a', 2, 5), el('n', 1)), stored1);
  assert.equal(els(agent).find((e) => e.id === 'a').version, 2);
  const tab = [el('a', 3, 9)];
  assert.equal(F.reconcile(tab, els(agent)).find((e) => e.id === 'a').x, 9, 'the unsaved move survives');
  // an agent's own change is still stamped above everyone
  assert.ok(els(B.boardStamp(scene(el('a', 2, 7)), stored1)).find((e) => e.id === 'a').version >= 2 + B.MARGIN);
});

test('review P1: an unchanged element never goes back to a lower version', () => {
  const el = (version) => ({ id: 'a', type: 'text', x: 0, y: 0, width: 10, height: 10, text: 'hi', version, versionNonce: 3 });
  const out = els(B.boardStamp(JSON.stringify({ elements: [el(2)] }), JSON.stringify({ elements: [el(102)] })));
  assert.equal(out[0].version, 102, 'a writer copying v2 over the stamped v102 keeps 102');
  const next = els(B.boardStamp(JSON.stringify({ elements: [{ ...el(2), text: 'new' }] }), JSON.stringify({ elements: out })));
  assert.ok(next[0].version > 103, 'so its next change still beats an editor\'s re-measured 103');
});

test('review P1: tombstones skip the skeleton conversion (which sets isDeleted false)', () => {
  const convert = (list) => list.map((e) => ({ id: e.id || 'gen', version: 1, ...e, isDeleted: false, label: undefined }));
  const out = F.normalizeElements([{ type: 'rectangle', x: 0, y: 0, label: { text: 'new' } }, { id: 'old', type: 'rectangle', version: 140, isDeleted: true }], convert, (l) => l);
  assert.equal(out.find((e) => e.id === 'old').isDeleted, true, 'the deleted box stays deleted');
  assert.equal(out.length, 2);
  assert.match(src('app/src/components/whiteboard.tsx'), /normalizeElements\(els,/);
});

test('review P2: the board helper: scoped groups, frames moved on insert, free ids, cut chips, honest numbers, fresh deletions', () => {
  let board = { elements: [] };
  board = B.addSection(board, { title: 'Round one', items: ['A', 'B'] }, { cast: CAST }).board;
  board = B.addSection(board, { title: 'Round two', items: ['C', 'D'] }, { cast: CAST }).board;
  const groups = (sec) => new Set(board.elements.filter((e) => e.customData?.fl?.section === sec && e.customData.fl.part === 'card').flatMap((e) => e.groupIds));
  const g1 = groups('round-one'); const g2 = groups('round-two');
  assert.ok([...g1].every((g) => !g2.has(g)), 'no card group is shared across sections');
  const first = [...g1].find((g) => /-c0$/.test(g));
  const f = B.focusBounds(board.elements, { ids: [first] });
  assert.equal(f.bounds.x, board.elements.find((e) => e.id === 'round-one-c0').x, 'a card group frames that card only');
  // a native frame after section 1 moves with its children when a section is inserted after 1
  const s1 = B.sectionsOf(board.elements)[0];
  const fx = s1.x + s1.width + 40;
  const raw = { elements: [...board.elements.filter((e) => e.customData?.fl?.section === 'round-one'), { id: 'fr', type: 'frame', name: 'Flow', x: fx, y: 0, width: 300, height: 200, version: 1 }, { id: 'kid', type: 'rectangle', frameId: 'fr', x: fx + 20, y: 20, width: 50, height: 50, version: 1 }] };
  const ins = B.addSection(raw, { title: 'Inserted', body: 'x', after: '1' }, { cast: CAST });
  const moved = (id) => ins.board.elements.find((e) => e.id === id).x;
  assert.ok(moved('fr') > fx && moved('kid') - moved('fr') === 20, 'the frame and its child moved together');
  assert.deepEqual(B.checkBoard(ins.board.elements).filter((w) => w.kind === 'overlap'), []);
  // a raw element with an id the section would make: the section takes another id
  const taken = B.addSection({ elements: [{ id: 'vote-title', type: 'text', x: 0, y: 0, width: 10, height: 10, text: 'x', version: 1 }] }, { title: 'Vote', body: 'y' }, { cast: CAST });
  assert.equal(taken.section.id, 'vote-2');
  // a chip label wider than its card is cut to one line
  const long = B.addSection({ elements: [] }, { title: 'Chips', items: [{ title: 'X', chips: ['a-very-long-domain-name-that-will-never-fit-on-one-chip.example'] }] }, { cast: CAST });
  const chip = long.board.elements.find((e) => /-chip0-0-t$/.test(e.id));
  assert.match(chip.text, /…$/); assert.deepEqual(B.checkBoard(long.board.elements), []);
  // the check counts the lines a fixed-width text will wrap to
  const wrapped = B.checkBoard([{ id: 'b', type: 'rectangle', x: 0, y: 0, width: 100, height: 30, version: 1 }, { id: 't', type: 'text', x: 0, y: 2, width: 100, height: 25, autoResize: false, text: 'a label far too long to stay on one line', fontSize: 20, version: 1 }]);
  assert.ok(wrapped.some((w) => w.kind === 'overflow'), 'a wrapped label taller than its box');
  // a section number that is not there is not found in a timestamp
  const one = B.addSection({ elements: [] }, { title: 'Only', body: 'x', time: '16:37' }, { cast: CAST }).board;
  assert.throws(() => B.focusBounds(one.elements, { section: 'section 3' }), /no section/);
  assert.throws(() => B.focusBounds(one.elements, { section: '37' }), /no section/);
  // fresh deletions are kept past the tombstone limit; the oldest go first
  const old = Array.from({ length: B.MAX_TOMBS }, (_, i) => ({ id: `d${i}`, type: 'rectangle', version: 5, isDeleted: true }));
  const stamped = els(B.boardStamp(JSON.stringify({ elements: [] }), JSON.stringify({ elements: [...old, { id: 'live', type: 'rectangle', x: 0, y: 0, width: 1, height: 1, version: 3 }] })));
  assert.ok(stamped.find((e) => e.id === 'live')?.isDeleted, 'the new deletion is there');
  assert.equal(stamped.length, B.MAX_TOMBS); assert.ok(!stamped.some((e) => e.id === 'd0'), 'the oldest tombstone made room');
  // a big raw board: the check stops at its limit, fast
  const many = Array.from({ length: 900 }, (_, i) => ({ id: `r${i}`, type: 'rectangle', x: i * 5, y: i * 3, width: 400, height: 300, version: 1 }));
  const t0 = performance.now(); const w = B.checkBoard(many);
  assert.equal(w.length, 12); assert.ok(performance.now() - t0 < 400, `${Math.round(performance.now() - t0)} ms`);
});

test('Nic (a): every voter\'s mark is unique in the room; (b): the first view puts the content at the top', () => {
  assert.deepEqual(O.uniqueInitials(['Nic', 'Neon', 'Codex', 'Claude', 'Conn', 'Alpha']), ['Ni', 'Ne', 'Cod', 'Cl', 'Con', 'A']);
  assert.deepEqual(O.uniqueInitials(['Nic', 'Codex']), ['N', 'C']);
  const v = F.fitTop({ x: 0, y: 0, width: 4000, height: 600 }, { width: 1400, height: 800 }, { top: 72 });
  assert.ok(Math.abs((0 + v.scrollY) * v.zoom - 72) < 1e-6, 'the top of the content sits under the toolbar');
  assert.ok(Math.abs((v.scrollX + 2000) * v.zoom - 700) < 1e-6, 'centred across');
  assert.deepEqual(F.liveBounds([{ x: 10, y: 20, width: 5, height: 5 }, { x: 0, y: 0, width: 999, height: 999, isDeleted: true }]), { x: 10, y: 20, width: 5, height: 5 });
  assert.match(src('app/src/components/whiteboard.tsx'), /fitTop\(box, \{ width: st\.width, height: st\.height \}\)/);
});

test('review P2: the cast matches the roster for every colour source; the voice tool is a screen tool; jobs learn the section field', async () => {
  const cfg = { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' },
    { id: 'gemini', kind: 'agent', name: 'Gemini', runtime: 'antigravity', avatar: 'logo:gemini', color: 'oklch(0.62 0.17 258)' },
    { id: 'plain', kind: 'agent', name: 'Plain', runtime: 'antigravity' },
    { id: 'neon', kind: 'agent', name: 'Neon', runtime: 'antigravity', avatar: 'logo:gemini', color: '#1F9D55' }] };
  const cast = O.castOf(cfg);
  assert.equal(cast.find((c) => c.id === 'gemini').color, LOOK.ORB.gemini.hue, 'the Gemini preset (oklch) is the purple spark, as the app draws it');
  assert.equal(cast.find((c) => c.id === 'plain').color, LOOK.ORB.gemini.hue);
  assert.equal(cast.find((c) => c.id === 'neon').color, '#1F9D55');
  // the app's path, member by member: roster.ts (drawn = hueOf(mark, x.color), else the configured CSS colour), then the
  // orb's glass (lookOf with that colour as hex); roster.ts itself imports the store, so its rule is checked in its source
  assert.match(src('app/src/lib/roster.ts'), /color: drawn \?\? \(isCss\(x\.color\) \? x\.color : base\)/);
  for (const x of cfg.participants.filter((p) => p.kind === 'agent')) {
    const avatar = x.avatar || 'logo:gemini'; // roster.ts ENGINE_LOGO for antigravity
    const mark = LOOK.markOf({ id: x.id, name: x.name, avatar, runtime: x.runtime });
    const drawn = LOOK.hueOf(mark, x.color);
    const hue = drawn ?? LOOK.lookOf(mark, O.toHex(x.color) || '#8a93a8').paint.hue;
    assert.equal(cast.find((c) => c.id === x.id).color, hue, `${x.name}: the roster's colour`);
  }
  assert.match(src('app/src/lib/voice/scheduler.ts'), /VIEW_TOOLS = new Set\(\[[^\]]*"show_board_section"/);
  assert.match(src('app/src/lib/voice/logic.ts'), /SCREEN_TOOLS = new Set\(\[[^\]]*"show_board_section"/);
  assert.match(src('skill/agent/prompt.md'), /"section" \(\{"title"/);
  assert.match(D.agentGuide?.() ?? src('skill/agent/prompt.md'), /section/);
});

test('review P2: a room block\'s section is checked against the whole schema before anything is played', async () => {
  const block = (o) => `Done.\n\n\`\`\`room\n${JSON.stringify(o)}\n\`\`\``;
  for (const bad of [{ title: 'x', body: 'y', columns: 8 }, { title: 'x', body: 'y', focus: 'yes' }, { title: 'x', items: [{ title: 3 }] }, { title: 'x', items: [{ title: 'a', chips: [{ label: 'a', state: 'green' }] }] }]) {
    const r = D.parseDirectives(block({ section: bad, artifact: { name: 'other.md', content: 'x', base_version: 0 } }));
    assert.equal(r.directives, null, JSON.stringify(bad)); assert.ok(r.problems.length);
  }
  assert.ok(!fs.existsSync(path.join(DIR, 'artifacts/other.md')), 'nothing was written');
});

test('review P2/P3 in the room: a proposed focus lands when applied; an unasked job section is only a suggestion; an archived board comes back; the cast follows remote agents', async () => {
  const HUMAN_ID = ctx.humanId;
  await doAction(ctx, 'artifact.write', { name: 'notes.md', content: '# Notes\n\nA doc.\n' }, DIRECTOR);
  // the human just put the doc on stage: the director's focus on the board is a proposal, its focus waits for it
  await ctx.view.change({ focus: 'notes.md' }, HUMAN_ID, { human: true });
  pushes.length = 0;
  const f = await doAction(ctx, 'board.focus', { section: 'vote' }, DIRECTOR);
  assert.equal(f.applied, false); assert.equal(pushes.length, 0); assert.equal(ctx.view.get().stage.tab, 'notes.md');
  const p = ctx.view.proposals().at(-1);
  await ctx.view.accept(p.id, HUMAN_ID);
  assert.equal(ctx.view.get().stage.tab, 'board.excalidraw');
  assert.equal(pushes.length, 1, 'applied: the board eases to the section');
  assert.equal(pushes[0].section.title, 'Blind vote');

  // a job's section nobody asked to see: drawn, and only suggested over the doc on stage
  // (the human's last move is 25 s old: nothing recent holds it back, only that nobody asked)
  await ctx.view.change({ focus: 'notes.md' }, HUMAN_ID, { human: true });
  ctx.lastHuman = null;
  const realNow = ctx.now; ctx.now = () => realNow() + 25_000;
  try {
    pushes.length = 0;
    const out = await D.playDirectives(ctx, 'codex', { plan: [], release: false, section: { title: 'Unasked round', body: 'Three more names.' } });
    assert.ok(out.section, 'drawn');
    assert.equal(ctx.view.get().stage.tab, 'notes.md', 'the doc stays on stage');
    assert.equal(pushes.length, 0);
    assert.ok(ctx.view.proposals().some((x) => x.by === 'codex'), 'the board is offered, not forced');
  } finally { ctx.now = realNow; }

  // an archived board: focusing it brings it back
  await doAction(ctx, 'artifact.archive', { name: 'board.excalidraw' }, DIRECTOR);
  assert.ok(ctx.state.archived?.['board.excalidraw']);
  ctx.lastHuman = { text: 'show me the vote section on the board', at: Date.now() };
  const back = await doAction(ctx, 'board.focus', { section: 'vote' }, DIRECTOR);
  assert.equal(back.applied, true);
  assert.ok(!ctx.state.archived?.['board.excalidraw'], 'unarchived');

  // P3: a remote agent joins without a reload: the persisted cast has it
  await doAction(ctx, 'agents.mint', { name: 'Delos', runtime: 'claude-code', color: '#2563eb' }, HUMAN);
  await ctx.saveStateNow();
  const cast = JSON.parse(fs.readFileSync(path.join(DIR, 'state.json'), 'utf8')).cast;
  assert.ok(cast.some((c) => c.id === 'delos'), 'state.json cast');
});

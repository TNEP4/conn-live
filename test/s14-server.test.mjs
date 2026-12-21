// S14 (16 Dec, Test 2) server fixes: B181 diagnose (detectors offline and live), B179 the keeper's early close and its
// attribution, B180 automatic usage snapshots by "system", B182 an @Claude chat with the director here starts no job,
// B183 a restart takes config.json's budget. A real server on a port in 4950-4959 for the live parts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s14-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;
const D = await import('../server/diagnose.mjs');
const K = await import('../server/agenda-keeper.mjs');
const { configBudget } = await import('../server/meeting.mjs');
const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');
const CLI = await import('../scripts/diagnose.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(40); } }

// ---------- B181: the detectors, on the shapes of the Test 2 log ----------

const T0 = Date.parse('2026-12-16T21:11:00.000Z');
let seq = 0;
const at = (s) => new Date(T0 + s * 1000).toISOString();
const ev = (s, src, tag, text, data) => ({ seq: ++seq, ts: at(s), src, tag, text, ...(data ? { data } : {}) });
const items = (now, done = []) => [1, 2, 3].map((id) => ({ id, text: ['Conn\'s voice', 'Bubbles', 'Wrap: what felt better'][id - 1], title: ['Conn\'s voice', 'Bubbles', 'Wrap'][id - 1], status: done.includes(id) ? 'done' : id === now ? 'now' : 'next' }));
const agenda = (s, id, status, list) => ev(s, 'system', 'AGENDA', `${id} ${status}`, { item: list.find((x) => x.id === id), items: list, via: 'keeper' });

function test2() {
  seq = 0;
  return [
    // 21:11:03: four asks, one tool, B143 ends the turn; then a barge 1.5 s later with no words
    ev(3.8, 'human', 'STT', 'All right, could you guys take it away and walk me through it? You can close the agenda UI, but then help me introduce what I\'m supposed to be doing.', { text: 'All right, could you guys take it away and walk me through it? You can close the agenda UI, but then help me introduce what I\'m supposed to be doing.' }),
    ev(6.9, 'voice', 'TOOL', 'show_agenda open=false', { tool: 'show_agenda', action: 'agenda.show' }),
    ev(7.05, 'voice', 'RT', 'the screen changed (show_agenda): that is the answer, Conn says nothing more (B143)', { quiet: 'view', said: 'show_agenda' }),
    ev(7.6, 'director', 'CHAT', 'Claude: Noted.'), // a chat line that chimes just before the wordless barge (chime-barge)
    ev(8.54, 'human', 'BARGE', 'Nic cut in'),
    ev(8.54, 'human', 'VAD', 'speech started', { item_id: 'item_A' }),
    ev(8.565, 'voice', 'BARGE', 'audio cleared'),
    ev(10.16, 'human', 'RT', 'a turn was transcribed as nothing: its words are not in the transcript', { item_id: 'item_A', empty_transcript: true }),
    ev(10.16, 'human', 'RT', 'turn dropped, nobody spoke: no words', { item_id: 'item_A', verdict: 'drop', why: 'no words' }),
    // a real barge: words came, so no hit, though a chat line came 1 s before it (B210: no chime-barge either)
    ev(20, 'director', 'CHAT', 'Claude: Logged.'),
    ev(21, 'human', 'BARGE', 'Nic cut in'),
    ev(21, 'human', 'VAD', 'speech started', { item_id: 'item_B' }),
    ev(21.05, 'voice', 'BARGE', 'audio cleared'),
    ev(23, 'human', 'STT', 'Okay, we will figure out if it is annoying or not. Con, can you please turn the UI light mode?', { text: 'Okay, we will figure out if it is annoying or not. Con, can you please turn the UI light mode?' }),
    ev(24, 'voice', 'TOOL', 'set_ui theme="light"', { tool: 'set_ui' }),
    ev(24.2, 'voice', 'RT', 'the screen changed (set_ui)', { quiet: 'view', said: 'set_ui' }),
    // 21:12:22: the keeper closes 3. Wrap; item 1 never started
    agenda(60, 3, 'now', items(3)),
    agenda(82, 3, 'done', items(null, [3])),
    agenda(82.1, 1, 'now', items(1, [3])),
    // 21:13:01 two asks, one tool; 21:13:15 the same ask again
    ev(121.8, 'human', 'STT', 'Now close the side panel and open up the whiteboard, please.', { text: 'Now close the side panel and open up the whiteboard, please.' }),
    ev(123.2, 'voice', 'TOOL', 'set_view close="panel"', { tool: 'set_view' }),
    ev(123.3, 'voice', 'RT', 'the screen changed (set_view)', { quiet: 'view', said: 'set_view' }),
    ev(135.6, 'human', 'STT', 'I ask you to open up the whiteboard.', { text: 'I ask you to open up the whiteboard.' }),
    ev(153.3, 'human', 'STT', 'Con, can you please close the whiteboard, turn the app dark mode, and then open up the chat.', { text: 'Con, can you please close the whiteboard, turn the app dark mode, and then open up the chat.' }),
    // a floor handed to Claude: its line ends at 200 and the floor goes back at once (Test 2: no floor-held)
    ev(190, 'voice', 'FLOOR', 'Claude holds the floor', { kind: 'granted', to: 'director', state: { holder: 'director' } }),
    ev(191, 'director', 'CLIP', 'started', { status: 'started' }),
    ev(200, 'director', 'CLIP', 'played', { status: 'played' }),
    ev(200, 'director', 'FLOOR', 'Claude gave the floor back (its line is done)', { kind: 'released', state: { holder: null } }),
    // another one that stays: floor-held 20 s after the line
    ev(300, 'voice', 'FLOOR', 'Alpha holds the floor', { kind: 'granted', to: 'alpha', state: { holder: 'alpha' } }),
    ev(301, 'alpha', 'CLIP', 'started', { status: 'started' }),
    ev(305, 'alpha', 'CLIP', 'played', { status: 'played' }),
    ev(330, 'human', 'STT', 'Sweet.', { text: 'Sweet.' }),
  ];
}
const OPTS = { human: 'human', host: 'voice', names: ['Nic', 'Conn', 'Con', 'Claude', 'Alpha'], nameOf: (id) => ({ voice: 'Conn', director: 'Claude', alpha: 'Alpha' })[id] || id };

test('B181: the detectors find Test 2\'s failure shapes, and nothing where the room behaved', () => {
  const hits = D.diagnose(test2(), OPTS);
  const by = (c) => hits.filter((h) => h.code === c);
  assert.deepEqual(by('false-barge').map((h) => h.ts), [at(8.54)], 'one false barge: the one with no words');
  assert.deepEqual(by('dropped-ask').map((h) => h.ts), [at(3.8), at(121.8)]);
  assert.deepEqual(by('dropped-ask')[0].data.asks, ['take', 'walk', 'close', 'help']);
  assert.equal(by('chime-barge').length, 1); assert.match(by('chime-barge')[0].text, /Claude's chat line came 0\.9 s before the barge, and the barge had no words/);
  assert.equal(by('chime-barge')[0].ts, at(8.54), 'the wordless barge, not the real one at 21 s');
  assert.equal(by('agenda-early').length, 1); assert.match(by('agenda-early')[0].text, /the agenda keeper closed 3\. Wrap, but 1\. Conn's voice, 2\. Bubbles never started/);
  assert.equal(by('repeat-ask').length, 1); assert.deepEqual(by('repeat-ask')[0].data, { first_seq: by('repeat-ask')[0].data.first_seq, verb: 'open', obj: ['whiteboard'] });
  assert.equal(by('floor-held').length, 1, 'Claude gave its floor back; Alpha kept it');
  assert.match(by('floor-held')[0].text, /Alpha still holds the floor \d+ s after its line ended/);
  for (const h of hits) assert.match(D.hitLine(h), /^\d\d:\d\d:\d\d \S+ +.+\(B1\d\d\)$/);
});

test('B181: the asks heuristic counts imperative verbs at a clause start, not every verb', () => {
  assert.deepEqual(D.asksOf('Now close the side panel and open up the whiteboard, please.'), ['close', 'open']);
  assert.deepEqual(D.asksOf('close the whiteboard, turn the app dark mode, and then open up the chat'), ['close', 'turn', 'open']);
  assert.equal(D.countAsks('Okay, we will figure out if it is annoying. Con, can you please turn the UI light mode?'), 1);
  assert.equal(D.countAsks('I ask you to open up the whiteboard.'), 0, 'after "to": not counted (it undercounts, never over)');
  assert.equal(D.countAsks('Something I need to add to Claude.'), 0);
  assert.ok(D.sameAsk('close the side panel and open up the whiteboard', 'I ask you to open up the whiteboard'));
  assert.equal(D.sameAsk('open up the whiteboard', 'close the whiteboard and open up the chat'), null, 'another verb on it, or the same verb on another thing');
});

test('B181: a walkthrough holds its floor between pages: no floor-held', () => {
  seq = 0;
  const hits = D.diagnose([
    ev(0, 'alpha', 'WALK', 'started', { status: 'playing' }),
    ev(0, 'alpha', 'FLOOR', 'Alpha holds the floor', { kind: 'granted', to: 'alpha', state: { holder: 'alpha' } }),
    ev(1, 'alpha', 'CLIP', 'started', { status: 'started' }), ev(5, 'alpha', 'CLIP', 'played', { status: 'played' }),
    ev(60, 'human', 'STT', 'ok', { text: 'ok' }),
  ], OPTS);
  assert.equal(hits.length, 0);
});

test('B181: the CLI prints one line per hit and the counts; --json and --code', () => {
  const dir = path.join(TMP, 'diag'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'events.jsonl'), `${test2().map((e) => JSON.stringify(e)).join('\n')}\n{torn`);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' }, { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'alpha', kind: 'agent', name: 'Alpha' }] }));
  let out = ''; const w = { write: (s) => { out += s; } };
  assert.equal(CLI.main([dir], w), 0);
  assert.match(out, /false-barge +false barge at/); assert.match(out, /\n7 hits: false-barge 1, dropped-ask 2, chime-barge 1, floor-held 1, agenda-early 1, repeat-ask 1\n$/);
  out = ''; CLI.main([dir, '--code', 'false-barge'], w); assert.equal(out.trim().split('\n').length, 2);
  out = ''; CLI.main([dir, '--json'], w); assert.equal(JSON.parse(out).counts['dropped-ask'], 2);
  out = ''; assert.equal(CLI.main([], w), 2);
});

// ---------- B179: the keeper's rules ----------

test('B179: the keeper never closes an item the room was never on, unless asked; the wrap waits for the items before it', () => {
  const list = items(null);
  const been = new Set();
  const close = { op: 'close', item: 3, outcome: 'Captions move too fast', asked: false };
  assert.match(K.refusal(close, { agenda: list, been }), /item 3 was never on/);
  assert.equal(K.refusal({ ...close, asked: true }, { agenda: list, been }), null, 'Nic said so');
  assert.equal(K.refusal(close, { agenda: list, been: new Set([3]) }), null, 'it was on');
  assert.equal(K.refusal(close, { agenda: list }), null, 'no record of what was on: the old rule (tests, offline)');
  const start = { op: 'start', item: 3, asked: false };
  assert.match(K.refusal(start, { agenda: list, been }), /item 3 closes the meeting: 1, 2 not on yet/);
  assert.equal(K.refusal({ ...start, asked: true }, { agenda: list, been }), null);
  assert.equal(K.refusal(start, { agenda: items(null, [1, 2]), been }), null, 'the others are done');
  assert.equal(K.refusal({ op: 'start', item: 2, asked: false }, { agenda: list, been }), null, 'not a closing item: the keeper may follow the room');
  assert.ok(K.closingItem({ text: 'Wrap: what felt better' })); assert.ok(K.closingItem({ title: 'Next steps' })); assert.ok(!K.closingItem({ text: 'Bubbles' }));
  assert.equal(K.KEEPER_BY, 'keeper');
  assert.match(fs.readFileSync(path.join(ROOT, 'server/agenda-keeper.mjs'), 'utf8'), /was never now is closed only when/);
});

// ---------- B183: the budget on a restart ----------

test('B183: a restart takes config.json\'s budget when the config changed; a budget set in the room survives an unchanged config', () => {
  const ctxOf = (b) => ({ config: { meeting: { budget_min: b } }, now: () => 0, saveState() {} });
  const st = {};
  assert.equal(configBudget(ctxOf(10), st), true); assert.equal(st.budget_min, 10); assert.equal(st.config_budget, 10);
  // Test 2: the room's first start had 10; config.json said 5 at the restart
  assert.equal(configBudget(ctxOf(5), st), true); assert.equal(st.budget_min, 5); assert.equal(st.set_by, 'config');
  // set in the room to 8, restarted with the config still at 5: the room's 8 stays
  Object.assign(st, { budget_min: 8, set_by: 'voice' });
  assert.equal(configBudget(ctxOf(5), st), false); assert.equal(st.budget_min, 8);
  // and the config changed again: it wins
  assert.equal(configBudget(ctxOf(15), st), true); assert.equal(st.budget_min, 15);
  // an older state.json (no config_budget): set by the config at 10, the config now says 5
  const old = { budget_min: 10, set_by: 'config', nudged: { wrap: true } };
  assert.equal(configBudget(ctxOf(5), old), true); assert.equal(old.budget_min, 5); assert.equal(old.nudged.wrap, true, 'an earlier end keeps nudges passed');
  // an older state set in the room: kept
  const room = { budget_min: 30, set_by: 'human' };
  assert.equal(configBudget(ctxOf(5), room), false); assert.equal(room.budget_min, 30);
});

// ---------- the live room ----------

let S; let ctx;
const HUMAN = { channel: 'app', by: 'human' };
const DIRECTOR = { channel: 'cli' };
const events = (tag, f = () => true) => fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.tag === tag && f(e));
const CONFIG = (budget) => ({ title: 'S14 room', meeting: { budget_min: budget }, participants: [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' }] });
async function start() {
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4950 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; ctx.endGraceMs = 300;
}
before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Voice\n2. Wrap\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(CONFIG(10)));
  await start();
  await ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B181 live: the server runs the detectors on what it emits, one FLAG line per hit, out of the record', async () => {
  ctx.bus.emit('human', 'BARGE', 'Nic cut in');
  ctx.bus.emit('human', 'VAD', 'speech started', { data: { item_id: 'item_live' } });
  ctx.bus.emit('voice', 'BARGE', 'audio cleared');
  ctx.bus.emit('human', 'RT', 'a turn was transcribed as nothing', { data: { item_id: 'item_live', empty_transcript: true } });
  const f = await until(() => events('FLAG', (e) => e.data?.diagnose === 'false-barge')[0]);
  assert.equal(f.src, 'system'); assert.match(f.text, /^diagnose false-barge: false barge at \d\d:\d\d:\d\d: a sound with no words cleared Conn's audio .*\(B173\)$/);
  assert.equal(f.data.bug, 'B173');
  const { quietFilter } = await import('../server/watch-filter.mjs');
  assert.ok(quietFilter()(f), 'the director\'s quiet watch shows it');
  const rec = await doAction(ctx, 'transcript.read', { format: 'md' }, DIRECTOR);
  assert.doesNotMatch(rec.markdown, /false barge/, 'the record is the room\'s, the FLAG the director\'s');
});

test('B180: an item closed (by the voice, the keeper or anyone) takes its usage snapshot as "system", with no ACTION line', async () => {
  const before = events('ACTION', (e) => /usage\.snapshot/.test(e.text)).length;
  ctx.lastHuman = { text: 'Conn did each ask, good.', at: Date.now() }; // B246 (S17): the decision is in his words
  await doAction(ctx, 'agenda.close', { item: 1, decision: 'Conn did each ask' }, { channel: 'voice', by: 'voice' });
  const u = await until(() => events('USAGE', (e) => e.data?.snapshot).at(-1));
  assert.equal(u.src, 'system');
  ctx.meeting.noteOutcome(2, 'Wrap said', 'system'); // the keeper's close
  await until(() => events('USAGE', (e) => e.data?.snapshot).length >= 2);
  assert.ok(events('USAGE', (e) => e.data?.snapshot).every((e) => e.src === 'system'));
  assert.equal(events('ACTION', (e) => /usage\.snapshot/.test(e.text)).length, before);
});

test('B182: an @Claude chat starts no job while the director is here; a research-like one does while it is away', async () => {
  await doAction(ctx, 'director.ping', { watch: true }, DIRECTOR);
  const jobs0 = ctx.jobs.list().length;
  const r = await doAction(ctx, 'room.chat', { text: 'What\'s that then @Claude ?' }, HUMAN);
  assert.equal(r.job, undefined); assert.equal(ctx.jobs.list().length, jobs0);
  const line = await until(() => events('CHAT', (e) => /What's that then/.test(e.text))[0]);
  assert.equal(line.data.to_director, true, 'it reaches the director\'s watch'); assert.doesNotMatch(line.text, /\[job/);
  ctx.directorWatchSeen = 0; ctx.directorSeen = 0; // away
  const r2 = await doAction(ctx, 'room.chat', { text: 'What\'s the latest on the pricing @Claude ?' }, HUMAN);
  assert.ok(r2.job, 'its stand-in job');
});

test('B183: a restart with config.json\'s budget changed from 10 to 5 runs on 5', async () => {
  assert.equal(ctx.meeting.status().budget_min, 10);
  await S.close(); S = null;
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(CONFIG(5)));
  await start();
  assert.equal(ctx.meeting.status().budget_min, 5);
  assert.match(ctx.meeting.status().line, /of 5|5 min budget/);
});

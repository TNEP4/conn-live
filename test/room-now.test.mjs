// B104: what moves in the room reaches the host voice as one note at the end of the conversation, never by rewriting the
// instructions (that made the model read the whole talk again at full price: two thirds of the voice's cost on 11 Dec).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CONN_LIVE_FAKE_PROVIDERS = '1';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-now-'));
process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
const { startServer } = await import('../server/index.mjs');
const { splitInstructions, instructions, NOW_HEAD } = await import('../server/realtime.mjs');
const { openingSection } = await import('../server/opening.mjs');
const { doAction } = await import('../server/actions.mjs');
const { host } = await import('../server/config.mjs');
const DIR = path.join(TMP, 'room');
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Now', participants: [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director' }, { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'antigravity' }] }));
fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Prices\n2. Trial\n');
let S;
for (let p = 4660; !S; p++) { try { S = await startServer({ dir: DIR, port: p, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
test.after(async () => { await S.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
const split = () => splitInstructions(S.ctx, host(S.ctx.config));
const act = (name, args, by = 'director') => doAction(S.ctx, name, args, { channel: 'cli', by });

test('B104: agenda, cast, tasks, status and the screen change the note; the instructions stay byte for byte', async () => {
  // mid-call: the host was minted, so its opening is the one it was given (B116); it names who was here then (B130),
  // and the director showing up later does not rewrite it
  S.ctx.openingFrozen ??= openingSection(S.ctx, { brief: (await S.ctx.store.readText('brief.md')).trim() });
  const before = await split();
  assert.ok(before.live.startsWith(NOW_HEAD)); assert.match(before.live, /Prices/);
  assert.match(before.base, /# Cast the room[\s\S]*answer Nic first/); assert.doesNotMatch(before.live, /# Cast the room/, 'never next to the question');
  assert.doesNotMatch(before.base, /Prices/); assert.match(before.base, /begins with \[ROOM NOW\]/);
  await act('agenda.set_item', { item: 1, status: 'now' });
  await act('agenda.add_item', { text: 'Refunds' });
  await act('director.status', { state: 'writing', note: 'the plan' });
  await act('memory.set', { text: '## Cast\n\n- Neon: researcher\n' });
  fs.writeFileSync(path.join(DIR, 'artifacts', 'plan.md'), '# Plan\n');
  await act('room.whisper', { text: 'Ask about refunds' });
  const after = await split();
  assert.equal(after.base, before.base, 'nothing the room does mid-call rewrites the instructions');
  for (const x of [/Refunds/, /writing: the plan/, /Neon: researcher/, /Ask about refunds/]) assert.match(after.live, x);
});

test('B104: together they hold everything the full instructions hold', async () => {
  const full = await instructions(S.ctx, host(S.ctx.config)); const { base, live } = await split();
  for (const h of full.match(/^# .+$/gm)) assert.ok(base.includes(h) || live.includes(h), h);
});

test('B104, B80: a change of the screen is in the note the next reply reads, at once', async () => {
  fs.writeFileSync(path.join(DIR, 'artifacts', 'beta.md'), '# Beta\n'); await S.ctx.artifacts.scan?.();
  await S.ctx.artifacts.write('beta.md', '# Beta\n', 'director');
  const pushes = []; const push = S.ctx.bus.push; S.ctx.bus.push = (t, d) => { pushes.push([t, d?.why]); return push(t, d); };
  try { await act('view.focus', { target: 'beta.md' }); } finally { S.ctx.bus.push = push; }
  assert.ok(pushes.some(([t, why]) => t === 'context' && why === 'screen'), 'the app is told in the same breath');
  assert.match((await split()).live, /beta\.md/);
});

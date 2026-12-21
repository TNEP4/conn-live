// B142 (15 Dec: Codex answered every job in 4 to 10 s with "I couldn't verify"): a Codex job can look. It runs in
// workspace-write with a private scratch folder as its working folder (the only place it may write, deleted after the
// job), a Marver canvas's design/.local writable for `marver shot` (and the network for `marver dev`), the room's
// roots named in its prompt (codex reads them through its shell; its --add-dir means writable, so roots never go there),
// and a prompt that lets it run read commands and look before answering a check.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-codex-sight-'));
const DIR = path.join(TMP, 'session');
const CANVAS = path.join(TMP, 'wedding'); // a Marver canvas: design/config.ts and its design/.local
const PLAIN = path.join(TMP, 'notes'); // a plain folder
const ARCHIVE = path.join(TMP, 'old-canvas'); // a Marver canvas kept only as memory: never writable (review r1, P1)
const ARGS = path.join(TMP, 'args.json');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1',
  CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), FAKE_ARGS_FILE: ARGS });
delete process.env.OPENAI_API_KEY;
const { ADAPTERS, canvasLocals, makeScratch, dropScratch } = await import('../server/runtimes.mjs');
const { startServer } = await import('../server/index.mjs');
const { agentPrompt, isCheckAsk, checkTask, shellLine } = await import('../server/named-agents.mjs');
const { runOnce } = await import('../server/runtimes.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(25); } }
const after1 = (argv, flag) => argv[argv.indexOf(flag) + 1];
const cfgs = (argv) => argv.flatMap((x, i) => (x === '-c' ? [argv[i + 1]] : []));

let S;
before(async () => {
  for (const c of [CANVAS, ARCHIVE]) { fs.mkdirSync(path.join(c, 'design', '.local'), { recursive: true }); fs.writeFileSync(path.join(c, 'design', 'config.ts'), 'export default {}\n'); }
  fs.mkdirSync(path.join(CANVAS, 'design', 'scenes', 'artsy-home'), { recursive: true });
  fs.mkdirSync(PLAIN, { recursive: true });
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Codex sight', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'],
    search_roots: [CANVAS, PLAIN], memory_roots: [ARCHIVE],
    participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
      { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code' },
      { id: 'codex', kind: 'agent', name: 'Codex', runtime: 'codex', model: 'gpt-6.3-astra' },
      { id: 'neon', kind: 'agent', name: 'Neon', runtime: 'claude-code', model: 'fable' },
      { id: 'herm', kind: 'agent', name: 'Herm', runtime: 'hermes' }] }));
  for (let i = 0; i < 20 && !S; i++) {
    try { S = await startServer({ dir: DIR, port: 4740 + Math.floor(Math.random() * 20), quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  await S.ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B142: codex args: workspace-write in its own scratch folder; a canvas root gets design/.local and the network; the roots themselves are never writable', () => {
  const scratch = makeScratch('t');
  try {
    const x = ADAPTERS.codex.args({ prompt: 'p', cwd: DIR, dirs: [DIR, CANVAS, PLAIN, ARCHIVE], roots: [CANVAS, PLAIN], scratch });
    assert.equal(after1(x, '--sandbox'), 'workspace-write');
    assert.equal(after1(x, '-C'), scratch, 'it works in its scratch folder, not the session folder');
    const added = x.flatMap((v, i) => (v === '--add-dir' ? [x[i + 1]] : []));
    assert.deepEqual(added, [path.join(CANVAS, 'design', '.local')], 'only the canvas\'s design/.local is writable');
    for (const d of [DIR, CANVAS, PLAIN, ARCHIVE, path.join(ARCHIVE, 'design', '.local')]) assert.ok(!added.includes(d), `${d} stays read-only`);
    const c = cfgs(x);
    assert.ok(c.includes('sandbox_workspace_write.exclude_tmpdir_env_var=true') && c.includes('sandbox_workspace_write.exclude_slash_tmp=true'), '$TMPDIR and /tmp stay read-only');
    assert.ok(c.includes('sandbox_workspace_write.network_access=true'), 'marver shot reaches marver dev on localhost');
    assert.ok(c.includes('approval_policy="never"') && x.includes('--ignore-user-config') && x.includes('--ignore-rules') && x.includes('--ephemeral'));
    assert.equal(x.at(-2), '--');
    // review r1: the configured cwd is not -C any more, so the prompt names it as the project folder
    assert.ok(x.at(-1).startsWith('p\n\n') && x.at(-1).includes(`The project folder is ${DIR}`), x.at(-1));
    // no canvas among the roots: no extra writable folder, no network
    const y = ADAPTERS.codex.args({ prompt: 'p', cwd: DIR, dirs: [DIR, PLAIN], roots: [PLAIN], scratch });
    // P1: a canvas among the readable folders but not a search root (session folder, memory root) gets nothing
    const w = ADAPTERS.codex.args({ prompt: 'p', cwd: CANVAS, dirs: [CANVAS, ARCHIVE], scratch });
    assert.ok(!w.includes('--add-dir') && !cfgs(w).some((v) => v.includes('network_access')));
    assert.ok(!y.includes('--add-dir') && !cfgs(y).some((v) => v.includes('network_access')));
    // no scratch folder (an older caller): read-only in cwd, as before
    const z = ADAPTERS.codex.args({ prompt: 'p', cwd: DIR, dirs: [DIR, CANVAS], roots: [CANVAS] });
    assert.equal(after1(z, '--sandbox'), 'read-only'); assert.equal(after1(z, '-C'), DIR); assert.ok(!z.includes('--add-dir')); assert.equal(z.at(-1), 'p');
    assert.deepEqual(canvasLocals([CANVAS, PLAIN, path.join(TMP, 'missing')]), [path.join(CANVAS, 'design', '.local')]);
  } finally { dropScratch(scratch); }
  assert.ok(!fs.existsSync(scratch));
});

test('B142: a codex file change inside its scratch folder is a step; anywhere else it ends the job', () => {
  const scratch = makeScratch('t');
  try {
    const ev = (p) => ({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: p, kind: 'add' }] } });
    const ok = ADAPTERS.codex.parse(ev(path.join(scratch, 'notes.md')), { scratch });
    assert.equal(ok[0].kind, 'step'); assert.match(ok[0].label, /scratch: notes\.md/);
    assert.equal(ADAPTERS.codex.parse(ev(path.join(CANVAS, 'design', 'x.tsx')), { scratch })[0].kind, 'error');
    assert.equal(ADAPTERS.codex.parse(ev(path.join(scratch, '..', 'escape.md')), { scratch })[0].kind, 'error');
    assert.equal(ADAPTERS.codex.parse(ev(path.join(scratch, 'notes.md')))[0].kind, 'error', 'no scratch: every change is a violation');
  } finally { dropScratch(scratch); }
});

test('B142: the codex prompt lets it read with commands, names the roots and the canvas; a check is looked at, not answered from memory', () => {
  const codex = S.ctx.config.participants.find((p) => p.id === 'codex');
  const neon = S.ctx.config.participants.find((p) => p.id === 'neon');
  const prompt = agentPrompt(S.ctx, codex, 'would this work on a phone?', 'human');
  assert.ok(prompt.includes(CANVAS) && prompt.includes(PLAIN), 'the search roots are named');
  assert.ok(!/never write, edit, move or delete files, run commands/.test(prompt), 'nothing tells it not to run commands');
  assert.match(prompt, /read them freely with shell commands \(ls, rg, cat/);
  assert.match(prompt, /scratch folder of your own/);
  assert.ok(prompt.includes(`A Marver canvas: ${CANVAS}`) && /npx marver shot <scene>\/<frame> --json/.test(prompt));
  assert.ok(!shellLine(S.ctx).includes(ARCHIVE), 'a memory root is never offered for screenshots (P1)');
  assert.equal(shellLine(S.ctx), shellLine(S.ctx)); // stable
  // a Claude job keeps its strict line (it has no shell at all)
  assert.match(agentPrompt(S.ctx, neon, 'what is in the brief?', 'human'), /Work STRICTLY READ-ONLY: never write, edit, move or delete files, run commands/);
  // a short spoken check: look first; a short question that is not one: answer from what it knows
  for (const t of ['would this on-page work on a phone?', 'Is there a mobile version?', 'Can you check the RSVP form?', 'Does the home page scroll on mobile?']) assert.ok(isCheckAsk(t), t);
  // review r1: general questions stay quick; a check names the room's work
  for (const t of ['What do similar apps charge per month, roughly?', 'Neon, is fourteen days a normal trial?', 'What do you think of this?', 'Are you there?', 'Can you hear me?',
    'What do similar mobile apps charge per month?', 'Is there a standard free trial length?', 'How does DNS work?', 'Check the weather in Paris']) assert.ok(!isCheckAsk(t), t);
  const quick = { id: 't1', from: 'human', ask: 'would this work on a phone?', said: ['would this work on a phone?'], addressed: true, expects: { kind: 'other' } };
  assert.ok(checkTask(S.ctx, quick));
  const p1 = agentPrompt(S.ctx, codex, quick.ask, 'human', { task: quick });
  assert.match(p1, /look before you answer/); assert.match(p1, /Never answer a check from memory/);
  assert.doesNotMatch(p1, /from what you already know/);
  const chat = { id: 't2', from: 'human', ask: 'what do similar apps charge per month?', said: ['what do similar apps charge per month?'], addressed: true, expects: { kind: 'other' } };
  assert.ok(!checkTask(S.ctx, chat));
  assert.match(agentPrompt(S.ctx, codex, chat.ask, 'human', { task: chat }), /from what you already know/);
  // an ask that came with the screen (B128) is a check too
  assert.ok(checkTask(S.ctx, { ...chat, screen: { line: 'On the screen now: the Marver canvas' } }));
  const dns = { ...chat, ask: 'How does DNS work?', said: ['How does DNS work?'] };
  assert.ok(!checkTask(S.ctx, dns)); assert.match(agentPrompt(S.ctx, codex, dns.ask, 'human', { task: dns }), /from what you already know/);
  // review r1: an engine that cannot read (Hermes) is never told to open files; it may say plainly what it cannot inspect
  const herm = S.ctx.config.participants.find((p) => p.id === 'herm');
  const ph = agentPrompt(S.ctx, herm, quick.ask, 'human', { task: quick });
  assert.match(ph, /You cannot open files or the screen/); assert.match(ph, /say so plainly in one line/);
  assert.doesNotMatch(ph, /look before you answer|Never answer a check from memory/);
});

test('B142: a codex job in a room runs with its scratch folder and the canvas, and the folder is gone when it ends', async () => {
  fs.rmSync(ARGS, { force: true });
  const r = await S.ctx.tasks.create({ to: 'codex', ask: 'list design/scenes/artsy-home' }, 'director');
  const t = await until(() => { const x = S.ctx.tasks.get(r.task.id); return ['delivered', 'failed'].includes(x.status) && x; }, 15000);
  assert.equal(t.status, 'delivered', t.note || t.result);
  const { argv } = JSON.parse(fs.readFileSync(ARGS, 'utf8'));
  assert.equal(argv[0], 'exec');
  assert.equal(after1(argv, '--sandbox'), 'workspace-write');
  const scratch = after1(argv, '-C');
  assert.ok(scratch.startsWith(path.join(os.tmpdir(), 'conn-live-')), scratch);
  assert.ok(argv.includes(path.join(CANVAS, 'design', '.local')));
  assert.ok(!argv.includes(path.join(ARCHIVE, 'design', '.local')), 'a memory root canvas stays read-only (P1)');
  assert.ok(argv.at(-1).includes(CANVAS), 'the roots are in its prompt');
  await until(() => !fs.existsSync(scratch), 5000);
});

test('B142 review r1: "would this work on a phone?" said to Codex carries the frame on screen into its prompt', async () => {
  fs.rmSync(ARGS, { force: true });
  const was = S.ctx.screenContext;
  S.ctx.screenContext = async () => ({ line: 'On the screen now (what Nic is looking at): the Marver canvas wedding.url at http://localhost:4809/: play at the frame artsy-home/home-mobile.', data: { frame: 'artsy-home/home-mobile', tab: 'wedding.url' } });
  try {
    const r = await S.ctx.tasks.create({ to: 'codex', ask: 'would this work on a phone?', addressedTurn: 'stt:sight1' }, 'human'); // said to Codex by name
    assert.equal(r.task.screen?.frame, 'artsy-home/home-mobile', 'the task carries the frame');
    const t = await until(() => { const x = S.ctx.tasks.get(r.task.id); return ['delivered', 'failed'].includes(x.status) && x; }, 15000);
    assert.equal(t.status, 'delivered', t.note || t.result);
    const { argv } = JSON.parse(fs.readFileSync(ARGS, 'utf8'));
    assert.match(argv.at(-1), /the frame artsy-home\/home-mobile/); assert.match(argv.at(-1), /look before you answer/);
    // a general question gets no screen
    const g = await S.ctx.tasks.create({ to: 'codex', ask: 'How does DNS work?', addressedTurn: 'stt:sight2' }, 'human');
    assert.ok(!g.task.screen);
    await until(() => ['delivered', 'failed'].includes(S.ctx.tasks.get(g.task.id).status), 15000);
  } finally { S.ctx.screenContext = was; }
});

test('B142 review r1: a scratch folder that cannot be made fails the run through its result', async () => {
  const tmp = process.env.TMPDIR;
  process.env.TMPDIR = path.join(TMP, 'no-such-dir', 'x'); // os.tmpdir() follows TMPDIR: mkdtemp fails
  let run;
  try { run = runOnce(ADAPTERS.codex, { prompt: 'p', cwd: DIR, dirs: [DIR], timeoutMs: 5000 }); } finally { if (tmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = tmp; }
  const out = await run.done;
  assert.equal(out.ok, false); assert.match(out.text, /could not make a scratch folder for codex/);
});

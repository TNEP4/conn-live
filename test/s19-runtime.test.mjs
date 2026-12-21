// S19 (17 Dec, Test 7): the runtime fixes. B277 Gemini Live renewed before its maximum duration, at a quiet moment, and
// a turn caught in a reconnection replayed (app/src/lib/voice/gemini-conn.ts and gemini.ts against a mocked socket);
// B278 sub-agents inherit a read-only job's gate, and bench work starts only on the human's yes; B280 a Codex write
// grant, staged and put in place by the room under a lease (a real server, fake engines); B281 a group signal only ever
// reaches a job's own process group.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s19-')));
const DIR = path.join(TMP, 'session'); const DECK = path.join(TMP, 'deck');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
const AGY = path.join(ROOT, 'test/fixtures/fake-agy.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE, CONN_LIVE_AGY: AGY });
delete process.env.OPENAI_API_KEY; delete process.env.FAKE_SIGNED_OUT;

const G = await import('../app/src/lib/voice/gemini.ts');
const C = await import('../app/src/lib/voice/gemini-conn.ts');
const R = await import('../server/runtimes.mjs');
const { createBench } = await import('../server/bench.mjs');
const { startServer } = await import('../server/index.mjs');
const { doAction } = await import('../server/actions.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(20); } }

/* ---------------------------------------------------------------- B277: the connection */

/** A Bidi socket: answers a setup (or refuses it), records what is sent, can GoAway or drop. */
function sockets({ refuseResume = false } = {}) {
  const all = [];
  let n = 0;
  class Sock {
    constructor(url) {
      this.url = url; this.readyState = 0; this.sent = []; this.onopen = this.onmessage = this.onerror = this.onclose = null;
      all.push(this);
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    send(s) {
      const m = JSON.parse(s); this.sent.push(m);
      if (m.setup) {
        if (refuseResume && m.setup.sessionResumption) return queueMicrotask(() => this.drop(1008, 'BidiGenerateContent session not found or expired'));
        queueMicrotask(() => { this.serve({ setupComplete: {} }); this.serve({ sessionResumptionUpdate: { newHandle: `h${++n}`, resumable: true } }); });
      }
    }
    serve(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
    drop(code, reason = '') { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code, reason }); }
    close(code = 1000) { this.drop(code); }
  }
  return { all, make: (url) => new Sock(url) };
}
function conn({ quiet = () => true, refuseResume = false, onGap = () => {}, ...o } = {}) {
  const S = sockets({ refuseResume });
  const calls = []; const gate = new G.SetupGate(); const msgs = [];
  const bridge = { serverMessage: (m) => msgs.push(m), reconnecting: () => { calls.push('reconnecting'); onGap(gate); }, reconnected: () => calls.push('reconnected'), quiet };
  const c = new C.GeminiConn({ url: 'wss://gemini.test/bidi?access_token=t', model: 'gemini-live-1', uses: 4, socket: S.make, gate, bridge,
    giveUp: (why) => calls.push(`giveUp: ${why}`), renew: (why) => calls.push(`renew: ${why}`), log: (l) => calls.push(`log: ${l}`), tickMs: 5, ...o });
  return { c, S, calls, gate, msgs };
}

test('B277: the session is renewed whole before its maximum duration, at a quiet moment, never mid-line', async () => {
  let quiet = false;
  const { c, calls } = conn({ quiet: () => quiet, renewAfterMs: 40, hardAfterMs: 5000 });
  await c.start();
  await sleep(120);
  assert.ok(!calls.some((x) => x.startsWith('renew')), 'not while someone speaks or a reply is in flight');
  quiet = true;
  await until(() => calls.some((x) => x.startsWith('renew')), 1000);
  assert.match(calls.find((x) => x.startsWith('renew')), /the session nears its maximum duration, .* min into the session: renewed at a quiet moment/);
  assert.equal(calls.filter((x) => x.startsWith('renew')).length, 1, 'once');
  assert.ok(!calls.some((x) => x.startsWith('giveUp') || x === 'reconnecting'), 'renewed whole, not resumed (a resumption does not restart the clock)');
  c.close();
});

test('B277: past the hard limit it renews even mid-line (an end it cannot resume would cost more)', async () => {
  const { c, calls } = conn({ quiet: () => false, renewAfterMs: 20, hardAfterMs: 80 });
  await c.start();
  await until(() => calls.some((x) => x.startsWith('renew')), 1000);
  assert.match(calls.find((x) => x.startsWith('renew')), /renewed at its deadline/);
  c.close();
});

test('B277 review: a whole renewal also waits for the room (a clip, a tool batch); the hard deadline overrides it', async () => {
  let room = false;
  const { c, calls } = conn({ quiet: () => true, roomQuiet: () => room, renewAfterMs: 30, hardAfterMs: 5000 });
  await c.start();
  await sleep(120);
  assert.ok(!calls.some((x) => x.startsWith('renew')), 'Alpha\'s clip plays: no renewal');
  room = true;
  await until(() => calls.some((x) => x.startsWith('renew')), 1000);
  c.close();
  // a timer the browser ran late (a suspended tab): already past the deadline, it renews at once, busy or not
  let skew = 0;
  const late = conn({ quiet: () => false, roomQuiet: () => false, renewAfterMs: 30, hardAfterMs: 5000, now: () => Date.now() + skew });
  await late.c.start();
  skew = 60_000;
  await until(() => late.calls.some((x) => x.startsWith('renew')), 1000);
  assert.match(late.calls.find((x) => x.startsWith('renew')), /renewed at its deadline/);
  late.c.close();
});

test('B277: a GoAway resumes the same session (its handle) at a quiet moment; the session clock runs on', async () => {
  let quiet = false;
  // what the bridge sends in the gap (a replayed turn) waits behind the gate for the new connection
  const note = JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'a note' }] }], turnComplete: false } });
  const { c, S, calls } = conn({ quiet: () => quiet, renewAfterMs: 400, hardAfterMs: 2000, onGap: (g) => g.send(note) });
  const t0 = Date.now();
  await c.start();
  assert.equal(c.handle, 'h1');
  S.all[0].serve({ goAway: { timeLeft: '10s' } });
  await sleep(40);
  assert.equal(S.all.length, 1, 'waits for a quiet moment');
  quiet = true;
  await until(() => calls.includes('reconnected'), 1000);
  assert.deepEqual(calls.filter((x) => !x.startsWith('log')), ['reconnecting', 'reconnected']);
  assert.match(calls.find((x) => x.startsWith('log')), /GoAway.*resuming at a quiet moment/);
  assert.deepEqual(S.all[1].sent[0], { setup: { model: 'models/gemini-live-1', sessionResumption: { handle: 'h1' } } });
  assert.ok(S.all[1].sent.some((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === 'a note'), 'what waited behind the gate reaches the new connection');
  assert.ok(!S.all[0].sent.some((m) => m.clientContent), 'never the old one');
  // the whole renewal still comes at the session's age, counted from its first connection
  await until(() => calls.some((x) => x.startsWith('renew')), 2000);
  assert.ok(Date.now() - t0 >= 390, 'not restarted by the resumption');
  c.close();
});

test('B277: a dropped connection whose resumption is refused (1008, Test 7) renews the whole voice', async () => {
  const { c, S, calls } = conn({ refuseResume: true, renewAfterMs: 60_000 });
  await c.start();
  S.all[0].drop(1011, 'Deadline expired before operation could complete.');
  await until(() => calls.some((x) => x.startsWith('giveUp')), 1000);
  assert.match(calls.find((x) => x.startsWith('giveUp')), /1008: BidiGenerateContent session not found or expired/);
  c.close();
});

/* ---------------------------------------------------------------- B277: the turn caught in the gap */

function bridge() {
  let t = 1_000_000; const wire = []; const out = [];
  const player = { push() {}, end() {}, clear() {} };
  const b = new G.GeminiBridge({ send: (m, cb) => { wire.push(m); cb?.(); } }, { send() {} }, player, (e) => out.push(e), { turns: 'hybrid', now: () => t, instructions: 'Conn.' });
  const speak = (chunks) => { for (let i = 0; i < chunks; i++) { t += 40; b.micChunk(`c${i}`, t); } };
  const kinds = (from = 0) => wire.slice(from).map((m) => (m.realtimeInput?.activityStart ? 'start' : m.realtimeInput?.activityEnd ? 'end' : m.realtimeInput?.audio ? 'audio' : m.clientContent?.turnComplete ? 'trigger' : m.clientContent ? 'note' : '?'));
  return { b, wire, out, speak, kinds, tick: (ms) => { t += ms; } };
}

test('B277: a turn asked for and not answered when the connection went is heard again whole (longer than the 6 s ring)', async () => {
  const { b, wire, speak, kinds, tick } = bridge();
  b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'it1' });
  speak(200); // 8 s: "Conn, please focus us back on the canvas, and Alpha, continue from there."
  b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'it1' });
  tick(500);
  b.clientEvent({ type: 'response.create' });
  assert.equal(kinds().at(-1), 'end', 'the activity closed: the answer is asked for');
  const at = wire.length;
  b.reconnecting(); // the connection ends before Gemini said a word
  const replay = kinds(at);
  assert.equal(replay[0], 'start'); assert.equal(replay.at(-1), 'end');
  assert.equal(replay.filter((k) => k === 'audio').length, 200, 'every chunk of the turn, not only the last 6 s');
  assert.equal(wire[at + 1].realtimeInput.audio.data, 'c0', 'from its first word');
  const after = wire.length;
  b.reconnected();
  assert.ok(!kinds(after).includes('trigger'), 'its end asked for the answer already: no second request');
  // Gemini answers it on the new connection: the replay is let go
  b.serverMessage({ serverContent: { outputTranscription: { text: 'Back on the canvas.' } } });
  const at2 = wire.length;
  b.reconnecting();
  assert.deepEqual(kinds(at2), [], 'an answered turn is never heard twice');
  b.close();
});

test('B277: a turn still being spoken when the connection goes opens again from its first word, and carries on', async () => {
  const { b, wire, speak, kinds } = bridge();
  b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'it2' });
  speak(180);
  const at = wire.length;
  b.reconnecting();
  const re = kinds(at);
  assert.equal(re[0], 'start'); assert.equal(re.filter((k) => k === 'audio').length, 180);
  speak(10);
  assert.equal(kinds(at).filter((k) => k === 'audio').length, 190, 'the mic goes on into the reopened turn');
  b.reconnected();
  b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'it2' });
  b.clientEvent({ type: 'response.create' });
  assert.equal(kinds().at(-1), 'end');
  assert.equal(kinds(at).filter((k) => k === 'start').length, 1, 'one activity, not two');
  b.close();
});

test('B277 review: a retired activity (a turn for another agent) is quiet once he stops; its replay keeps the marker', async () => {
  const { b, wire, speak, kinds, tick } = bridge();
  b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'r1' });
  speak(20); // "Alpha, go on."
  b.clientEvent({ type: 'conn.quiet', item_id: 'r1', why: 'others' });
  b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'r1' });
  tick(20_000);
  assert.equal(b.quiet(), true, 'not held until the hard deadline');
  // he speaks again in the same (retired) activity and asks Conn: the note says to ignore what came before
  b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'r2' });
  speak(20);
  b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'r2' });
  tick(500);
  b.clientEvent({ type: 'response.create' });
  const at = wire.length;
  b.reconnecting();
  const re = kinds(at);
  assert.deepEqual([re[0], re.at(-2), re.at(-1)], ['start', 'note', 'end'], 'the retired marker before the replayed end');
  assert.equal(wire.at(-2).clientContent.turns[0].parts[0].text, G.RETIRED_NOTE);
  b.close();
});

test('B277 review: the reply watchdog starts only once the ask reaches the socket (a reconnection can hold it)', async () => {
  const timers = []; const held = []; let t = 1_000_000;
  const b = new G.GeminiBridge({ send: (m, cb) => held.push([m, cb]) }, { send() {} }, { push() {}, end() {}, clear() {} }, () => {},
    { turns: 'hybrid', now: () => t, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer() {} });
  b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'w1' });
  for (let i = 0; i < 10; i++) { t += 40; b.micChunk(`c${i}`, t); }
  b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'w1' });
  t += 500;
  b.clientEvent({ type: 'response.create' });
  assert.equal(timers.filter((x) => x.ms === G.WATCHDOG_MS).length, 0, 'nothing armed while the end waits behind the gate');
  for (const [, cb] of held.splice(0)) cb?.(); // the new connection answers its setup: the queue is written
  assert.equal(timers.filter((x) => x.ms === G.WATCHDOG_MS).length, 1);
  b.close();
});

test('B277: quiet() is false while the human speaks or a reply is in flight', async () => {
  const { b, speak, tick } = bridge();
  assert.equal(b.quiet(), true);
  b.earsEvent({ type: 'input_audio_buffer.speech_started', item_id: 'it3' });
  speak(5);
  assert.equal(b.quiet(), false, 'the human is speaking');
  b.earsEvent({ type: 'input_audio_buffer.speech_stopped', item_id: 'it3' });
  assert.equal(b.quiet(), false, 'the tail after his last syllable');
  tick(500);
  b.clientEvent({ type: 'response.create' });
  assert.equal(b.quiet(), false, 'a reply is asked for');
  b.serverMessage({ serverContent: { turnComplete: true } });
  await sleep(5);
  assert.equal(b.quiet(), true);
  b.close();
});

/* ---------------------------------------------------------------- B278 */

const BRIDGE = path.join(ROOT, 'server/engines/agy-acp.mjs');
function runBridge(args, prompt, { lease } = {}) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [BRIDGE, '--state', path.join(TMP, 'eng'), ...args, '--', prompt], { env: { ...process.env, CONN_LIVE_AGY: AGY }, stdio: ['pipe', 'pipe', 'pipe'] });
    let o = ''; const lines = [];
    c.stdout.on('data', (x) => {
      o += x; let i;
      while ((i = o.indexOf('\n')) >= 0) {
        const l = JSON.parse(o.slice(0, i)); o = o.slice(i + 1); lines.push(l);
        if (l.type === 'lease' && lease) c.stdin.write(`${JSON.stringify({ type: 'lease_reply', id: l.id, ok: lease(l.path) })}\n`);
      }
    });
    c.on('close', (code) => resolve({ code, lines }));
  });
}

test('B278: a sub-agent is not a read-only violation; its own write still meets the gate', async () => {
  const d = path.join(TMP, 'agy'); fs.mkdirSync(d, { recursive: true });
  const target = path.join(d, 'sub.txt');
  let r = await runBridge(['--allow', d], `SUBAGENT ${target}`);
  assert.equal(r.code, 0);
  assert.ok(!r.lines.some((l) => l.type === 'violation'), 'Test 7 j4: "invoke_subagent completed in a read-only job" no more');
  assert.ok(r.lines.some((l) => l.type === 'step' && l.tool === 'invoke_subagent' && /^sub-agent: Read-only scan/.test(l.label)));
  assert.ok(r.lines.some((l) => l.type === 'refused' && l.tool === 'write_file'), 'the sub-agent inherits read-only');
  assert.ok(!fs.existsSync(target));
  assert.equal(r.lines.at(-1).type, 'result'); assert.equal(r.lines.at(-1).ok, true);
  // with a write grant, the sub-agent's write asks the room for a lease, like the parent's
  const asked = [];
  r = await runBridge(['--allow', d, '--write', d], `SUBAGENT ${target}`, { lease: (p) => { asked.push(p); return true; } });
  assert.deepEqual(asked, [fs.realpathSync(d) + '/sub.txt']);
  assert.equal(fs.readFileSync(target, 'utf8'), 'SUB');
  assert.ok(r.lines.some((l) => l.type === 'wrote' && l.path.endsWith('sub.txt')));
});

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha' },
  { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon' }, { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex' },
  { id: 'panel', kind: 'voice', name: 'Panel' },
];
function benchRig(bench = { enabled: true }) {
  const created = []; const chat = []; const events = [];
  const ctx = {
    config: { participants: PEOPLE, bench }, names: { human: 'Nic' }, humanId: 'human', directorId: 'director', nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id, live: () => true, now: () => Date.now(),
    bus: { emit: (src, tag, text) => events.push({ src, tag, text }), push() {} }, inject() {}, sysItem: (x) => x, chatPost: (m) => { chat.push(m); return m; },
    tasks: { list: () => [], create: async (t, by) => { created.push({ ...t, by }); return { task: { id: `t${created.length}` } }; } }, jobs: { list: () => [] },
  };
  return { ctx, created, chat, events, bench: createBench(ctx) };
}

test('B278: a bench proposal waits for the human\'s yes; no agent starts it, his yes (or the host relaying it) does', async () => {
  const { created, chat, bench } = benchRig();
  await bench.invite('fable', { key: 'w1', title: 'Alpha parent referrals - the walkthrough', steps: 12 });
  assert.deepEqual(created.map((t) => t.to).sort(), ['codex', 'gemini']);
  assert.match(created[0].ask, /wait for Nic to accept/);
  const r = bench.recordProposal('w1', 'gemini', 'reviewing referral analytics and stakeholder feedback for key risks', 't1');
  assert.ok(!r.auto && !r.started, 'Test 7 t6: never started on arrival');
  assert.equal(created.length, 2, 'no work task');
  const card = chat.at(-1);
  assert.ok(card.actions.some((a) => a.action === 'bench.accept' && a.label === 'Accept Neon'));
  // a named agent cannot say yes for him (its own proposal, or another's)
  await assert.rejects(bench.accept({ bench: 'w1', agent: 'gemini' }, 'gemini'), (e) => e.status === 403 && /only Nic starts bench work/.test(e.message));
  await assert.rejects(bench.accept({ bench: 'w1', agent: 'gemini' }, 'codex'), (e) => e.status === 403);
  assert.equal(created.length, 2);
  // his yes, relayed by the host voice
  const ok = await bench.accept({ bench: 'w1', agent: 'gemini' }, 'voice');
  assert.equal(ok.started.length, 1);
  assert.match(created.at(-1).ask, /^Nic accepted your bench proposal/);
  // review: a panel voice is not the host, and the CLI fallback identity (no director configured) is not a director
  await assert.rejects(bench.accept({ bench: 'w1', agent: 'codex' }, 'panel'), (e) => e.status === 403);
  const nodir = benchRig();
  nodir.ctx.config.participants = PEOPLE.filter((p) => p.mode !== 'director'); nodir.ctx.directorId = 'fable';
  await nodir.bench.invite('voice', { key: 'w9', title: 'Deck', steps: 12 });
  nodir.bench.recordProposal('w9', 'fable', 'reviewing the deck for gaps', 't1');
  await assert.rejects(nodir.bench.accept({ bench: 'w9', agent: 'fable' }, 'fable'), (e) => e.status === 403, 'the first agent cannot approve its own proposal');
  // the room that asks for the old B41 behaviour still gets it
  const old = benchRig({ enabled: true, auto_accept: true });
  await old.bench.invite('fable', { key: 'w2', title: 'Deck', steps: 12 });
  old.bench.recordProposal('w2', 'gemini', 'reviewing the deck for gaps', 't1');
  await until(() => old.created.length === 3, 1000);
  assert.match(old.created.at(-1).ask, /room started it/);
});

/* ---------------------------------------------------------------- B280: Codex writes, staged */

let S; let ctx;
const HUMAN = { channel: 'app', by: 'human' };
const human = (name, args = {}) => doAction(ctx, name, args, HUMAN);
const director = (name, args = {}) => doAction(ctx, name, args, { channel: 'cli' });
const task = async (to, ask) => { const r = await director('task.create', { to, ask }); return until(() => { const t = ctx.tasks.get(r.task.id); return ['delivered', 'failed'].includes(t.status) && t; }, 20000); };

before(async () => {
  for (const d of [DIR, DECK, path.join(DIR, 'artifacts')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. The deck\n');
  fs.writeFileSync(path.join(DECK, 'slide-3.md'), '# Slide three\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S19 room', search_roots: [DECK], runtimes_allowed: ['claude-code', 'codex', 'antigravity'], remote: { port: 0 }, participants: [
    { id: 'human', kind: 'human', name: 'Ana' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
    { id: 'cody', kind: 'agent', name: 'Cody', mode: 'job', runtime: 'codex' }, { id: 'neony', kind: 'agent', name: 'Neony', mode: 'job', runtime: 'antigravity' }] }));
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5250 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; ctx.endGraceMs = 300;
  await ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B280: Codex holds a write grant: it stages, the room puts each file in place under a lease; the folders stay read-only to it', async () => {
  const r = await human('agent.grant_write', { agent: 'cody', roots: [DECK] });
  assert.deepEqual(r.write.roots, [DECK]);
  // the prompt names the staging folder, and the sandbox gets no granted folder
  const args = R.ADAPTERS.codex.args({ prompt: 'p', cwd: DIR, scratch: path.join(TMP, 'scr'), write: [DECK] });
  assert.ok(!args.includes(DECK), 'never --add-dir a granted folder');
  assert.match(args.at(-1), new RegExp(`- ${DECK} -> stage in ${path.join(TMP, 'scr', 'write', '1-deck')}`));
  // a file reported as it lands, one written by the shell (swept at the end), and one someone else holds
  await doAction(ctx, 'lease.claim', { path: path.join(DECK, 'slide-3.md') }, HUMAN);
  const t = await task('cody', `Edit the deck. STAGE slide-9.md NINE SHELLSTAGE notes/extra.md EXTRA STAGE slide-3.md CLOBBER INPLACE ${path.join(DECK, 'slide-3.md')}`);
  assert.equal(t.status, 'delivered', 'an in-place attempt the sandbox refused does not end the job');
  assert.equal(fs.readFileSync(path.join(DECK, 'slide-9.md'), 'utf8'), '# NINE\n');
  assert.equal(fs.readFileSync(path.join(DECK, 'notes', 'extra.md'), 'utf8'), '# EXTRA\n', 'a shell write in the staging folder lands when the job ends');
  assert.equal(fs.readFileSync(path.join(DECK, 'slide-3.md'), 'utf8'), '# Slide three\n', 'a file another writer holds is refused');
  const lines = () => { try { return fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  await until(() => lines().some((e) => e.tag === 'FILE' && /slide-9\.md written by Cody/.test(e.text)), 3000);
  await until(() => lines().some((e) => e.tag === 'FILE' && /refused .*slide-3\.md: .*being written by Ana/.test(e.text)), 3000);
  assert.ok(!fs.readdirSync(DECK).some((f) => f.includes('.fermi-')), 'no temp file left');
  await doAction(ctx, 'lease.release', { path: path.join(DECK, 'slide-3.md') }, HUMAN);
  // revoked: what it stages next is refused
  await human('agent.grant_write', { agent: 'cody', off: true });
  const t2 = await task('cody', 'STAGE slide-10.md TEN');
  assert.equal(t2.status, 'delivered');
  assert.ok(!fs.existsSync(path.join(DECK, 'slide-10.md')), 'no grant, nothing staged is applied');
});

test('B280 review: a stopped or failed job publishes nothing; hidden paths, symlinks and a symlinked staging folder are refused; modes kept', async () => {
  await human('agent.grant_write', { agent: 'cody', roots: [DECK] });
  // failed: its shell write is never swept in
  let t = await task('cody', 'SHELLSTAGE failed.md HALF FAILJOB');
  assert.equal(t.status, 'failed');
  assert.ok(!fs.existsSync(path.join(DECK, 'failed.md')));
  // cancelled while it runs
  const r = await director('task.create', { to: 'cody', ask: 'SHELLSTAGE cut.md HALF SLEEP' });
  await until(() => ctx.jobs.list().some((j) => j.agent === 'cody' && j.status === 'running'));
  await sleep(300);
  await director('task.cancel', { id: r.task.id });
  await until(() => ['cancelled', 'failed', 'delivered'].includes(ctx.tasks.get(r.task.id).status) && !ctx.jobs.list().some((j) => j.agent === 'cody' && j.status === 'running'));
  await sleep(200);
  assert.ok(!fs.existsSync(path.join(DECK, 'cut.md')), 'a stopped job leaves the folder as it was');
  // hidden folders and files, a symlinked destination
  fs.mkdirSync(path.join(DECK, '.git'), { recursive: true }); fs.writeFileSync(path.join(DECK, '.git', 'config'), '[core]\n');
  fs.symlinkSync(path.join(DECK, 'slide-3.md'), path.join(DECK, 'link.md'));
  fs.writeFileSync(path.join(DECK, 'run.sh'), '#!/bin/sh\n'); fs.chmodSync(path.join(DECK, 'run.sh'), 0o750);
  t = await task('cody', 'STAGE .git/config EVIL STAGE .env KEY STAGE link.md THROUGH STAGE run.sh NEW');
  assert.equal(t.status, 'delivered');
  assert.equal(fs.readFileSync(path.join(DECK, '.git', 'config'), 'utf8'), '[core]\n');
  assert.ok(!fs.existsSync(path.join(DECK, '.env')));
  assert.equal(fs.readFileSync(path.join(DECK, 'slide-3.md'), 'utf8'), '# Slide three\n', 'never written through a symlink');
  assert.equal(fs.readFileSync(path.join(DECK, 'run.sh'), 'utf8'), '# NEW\n');
  assert.equal(fs.statSync(path.join(DECK, 'run.sh')).mode & 0o777, 0o750, 'its permission bits kept');
  const job = ctx.jobs.list().filter((j) => j.agent === 'cody').at(-1);
  assert.ok(job.steps.some((x) => /refused .*link\.md: .*symlink/.test(x)), 'a refused symlink is a failed step');
  assert.ok(job.steps.some((x) => /refused .*\.git\/config: .*hidden/.test(x)));
  assert.ok(!ctx.leases.list().some((l) => /slide-3|link/.test(l.path)), 'no lease left on the file behind the link');
  // the staging folder swapped for a symlink to a folder outside: nothing is read through it
  const OUT = path.join(TMP, 'outside'); fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, 'secret.md'), 'SECRET\n');
  t = await task('cody', `LINKSTAGE ${OUT}`);
  assert.equal(t.status, 'delivered');
  assert.ok(!fs.existsSync(path.join(DECK, 'secret.md')), 'nothing copied from the redirected folder');
  await human('agent.grant_write', { agent: 'cody', off: true });
});

test('B278 review: a private ask\'s sub-agent brief stays off the feed; accept_bench_work is the host\'s tool only', async () => {
  const { voiceTools } = await import('../server/actions.mjs');
  assert.ok(voiceTools(ctx, 'voice').some((t) => t.name === 'accept_bench_work'));
  const target = path.join(DECK, 'sub-private.txt');
  const sent = await human('room.chat', { text: `SUBAGENT ${target}`, to: ['neony'] });
  assert.equal(sent.jobs.length, 1, JSON.stringify(ctx.chatList().filter((m) => m.private).map((m) => m.text)));
  await until(() => ctx.jobs.list().some((j) => j.agent === 'neony' && j.status !== 'running' && j.status !== 'queued'), 20000);
  const job = ctx.jobs.list().filter((j) => j.agent === 'neony').at(-1);
  assert.ok(job.steps.includes('sub-agent: (a private brief)'), job.steps.join(' | '));
  await sleep(200);
  assert.ok(!fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').includes('Read-only scan'), 'the brief never reaches the feed');
});

/* ---------------------------------------------------------------- B281 */

test('B281: a group signal only reaches a job\'s own group: never pid 0, 1 or ourselves', (t) => {
  const kills = [];
  t.mock.method(process, 'kill', (pid, sig) => { kills.push([pid, sig]); return true; });
  const child = (pid) => ({ pid, got: [], kill(sig) { this.got.push(sig); return true; } });
  for (const pid of [0, 1, undefined, NaN, -5, process.pid]) {
    const c = child(pid); R.signalGroup(c, 'SIGTERM');
    assert.deepEqual(c.got, ['SIGTERM'], `pid ${pid}: the child alone`);
  }
  assert.deepEqual(kills, [], 'kill(0) would signal our own group, kill(-1) everyone');
  const c = child(424242); R.signalGroup(c, 'SIGKILL');
  assert.deepEqual(kills, [[-424242, 'SIGKILL']]); assert.deepEqual(c.got, []);
});

test('B281: stopping a job leaves a bystander in its own process group alive', async () => {
  const bystander = spawn('sleep', ['600'], { detached: true, stdio: 'ignore' });
  const sibling = spawn('sleep', ['600'], { stdio: 'ignore' }); // in this process's own group
  try {
    const run = R.runOnce(R.ADAPTERS['claude-code'], { prompt: 'SLEEP STUBBORN', cwd: TMP, timeoutMs: 60_000 });
    await sleep(300);
    run.stop('SIGTERM'); // escalates to SIGKILL after 3 s
    const r = await run.done;
    assert.equal(r.ok, false);
    for (const p of [bystander, sibling]) assert.doesNotThrow(() => process.kill(p.pid, 0), `pid ${p.pid} still alive`);
  } finally { bystander.kill('SIGKILL'); sibling.kill('SIGKILL'); }
});

/* ---------------------------------------------------------------- B277 review: the scheduler's side (mock timers: last) */

test('B277 review: an owed question carries its words into a fresh session; an unsolicited nudge is never owed; a clip keeps the room busy', async () => {
  const { mock } = await import('node:test');
  const { room } = await import('./fixtures/scheduler-room.mjs'); // enables mock timers: this test runs last
  try {
    let r = room();
    assert.equal(r.sched.roomQuiet(), true);
    r.start('t1'); r.words('Conn, please focus us back on the canvas.', true);
    await r.pass(400); r.stop('t1'); await r.pass(2500);
    assert.ok(r.creates() >= 1, 'the reply was asked for');
    const u = r.sched.unheardReply();
    assert.equal(u?.open, false);
    assert.equal(u.id, 't1'); assert.match(u.words, /focus us back on the canvas/);
    r = room();
    r.sched.request('voice', 'nudge', { unsolicited: true });
    await r.pass(100);
    assert.ok(r.creates() >= 1);
    assert.equal(r.sched.unheardReply(), null, 'a nudge cut by a renewal is not a debt');
    r = room();
    await r.clip('clip1.mp3', 'Alpha presents slide nine.', 'fable');
    assert.equal(r.sched.roomQuiet(), false, 'a clip playing or waiting: a whole renewal would cut it');
  } finally { mock.timers.reset(); }
});

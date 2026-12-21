// B169, B170, B171 (16 Dec quick test): an attached agent's watch woke its Claude Code session on every room event (42
// turns in 7 minutes for 5 one-line tasks); the director's own watch took 79 turns; Alpha's session was not here when
// the room was called ready. The watch filters are pure (server/watch-filter.mjs); the presence of attached agents is
// in room.status `attached` and the start banner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { watchFilter, agentFilter, quietFilter, directorFilter, taskConcerns, taskBookkeeping, resolveAs, names } = await import('../server/watch-filter.mjs');
const { loadConfig } = await import('../server/config.mjs');
const { attachedPresence } = await import('../server/presence.mjs');

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con'] },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', attached: true, aliases: ['Alfa', 'the Alpha agent'] },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job' },
];
const CONFIG = { participants: PEOPLE };
let seq = 0;
const ev = (src, tag, text, data) => ({ seq: ++seq, ts: '2026-12-16T14:10:00.000Z', src, tag, text, ...(data ? { data } : {}) });
// like tasks.mjs save(): the event's src is the task's owner, else whoever asked, whoever acted
const task = (id, to, status, extra = {}) => { const from = extra.from || 'voice'; const owner = extra.owner ?? null; return ev(owner || from, 'TASK', extra.text || `${id} ${status}`, { task: { id, from, to, ask: extra.ask || 'Write one short line in chat.', status, owner, ...(extra.said ? { said: extra.said } : {}) }, ...(extra.merged ? { merged: true } : {}) }); };
const run = (f, events) => events.filter((e) => f(e)).map((e) => e.seq);

// ---------- B169: --as <id> ----------

test('B169 review: every line of a task to the agent, its own accept and deliver included; never another agent\'s task', () => {
  const f = watchFilter({ as: 'alpha', config: CONFIG });
  const created = task('t1', 'alpha', 'queued', { text: 't1 Conn -> Alpha: Write one short line in chat.' });
  const back = task('t1', 'alpha', 'queued', { text: "t1 Alpha's session is back; waiting for it to accept" });
  const accepted = task('t1', 'alpha', 'accepted', { owner: 'alpha', text: 't1 accepted by Alpha' });
  const delivered = task('t1', 'alpha', 'delivered', { owner: 'alpha', text: 't1 delivered by Alpha' });
  const other = task('t2', 'codex', 'queued');
  const otherTaken = task('t2', 'codex', 'working', { owner: 'job:j1' });
  assert.deepEqual(run(f, [created, back, other, otherTaken, accepted, delivered]), [created.seq, back.seq, accepted.seq, delivered.seq]);
});

test('B169 review (P1): a cancellation or a continuation after it accepted reaches it, though src is its own id', () => {
  const f = agentFilter({ me: 'alpha', participants: PEOPLE });
  const accepted = task('t3', 'alpha', 'accepted', { owner: 'alpha' });
  // joinFragment and stop() emit with src = the owner (alpha), not the human who acted
  const grown = task('t3', 'alpha', 'accepted', { owner: 'alpha', said: ['first', 'and then'], text: 't3 Nic went on (one task, not a new one): "and then"' });
  const stopped = task('t3', 'alpha', 'cancelled', { owner: 'alpha', text: 't3 cancelled by Nic: Nic called it off' });
  assert.equal(grown.src, 'alpha'); assert.equal(stopped.src, 'alpha');
  assert.deepEqual(run(f, [accepted, grown, stopped]), [accepted.seq, grown.seq, stopped.seq]);
});

test('B169 review (P1): an early "already asked" merge never hides the assignment; bookkeeping repeats go', () => {
  const f = agentFilter({ me: 'alpha', participants: PEOPLE });
  const merged = task('t4', 'alpha', 'queued', { merged: true, text: "Conn's handoff to Alpha is t4 (already asked)" });
  const assigned = task('t4', 'alpha', 'queued', { text: 't4 Nic -> Alpha: what is on this slide? [on screen: deck/03]' });
  const addressed = task('t4', 'alpha', 'queued', { text: 't4 addressed to Alpha' });
  const offline = task('t4', 'alpha', 'queued', { text: "t4 waiting: Alpha's session is offline (not seen within 12 s)" });
  assert.deepEqual(run(f, [merged, assigned, addressed, offline]), [assigned.seq]);
  assert.equal(taskBookkeeping(merged), true); assert.equal(taskBookkeeping(assigned), false);
});

test('B169 review (P2): a task it gave out reaches it at every step, a decline included, also on a fresh watch', () => {
  const fresh = agentFilter({ me: 'alpha', participants: PEOPLE }); // re-armed: it never saw t5 created
  const taken = task('t5', 'codex', 'working', { from: 'alpha', owner: 'job:j2' });
  const landed = task('t5', 'codex', 'delivered', { from: 'alpha', owner: 'job:j2' });
  const declined = task('t6', 'codex', 'declined', { from: 'alpha', text: 't6 declined by Codex: meant for Claude' }); // owner cleared: src is alpha
  assert.equal(declined.src, 'alpha');
  assert.deepEqual(run(fresh, [taken, landed, declined]), [taken.seq, landed.seq, declined.seq]);
  // a stand-in taking its own task, and a task it now owns though addressed to someone else
  const standin = task('t7', 'alpha', 'working', { owner: 'job:j9' });
  const tookOver = task('t8', 'director', 'accepted', { owner: 'alpha', text: 't8 taken over by Alpha' });
  assert.deepEqual(run(fresh, [standin, tookOver]), [standin.seq, tookOver.seq]);
  assert.equal(taskConcerns(task('t9', 'codex', 'queued'), 'alpha'), false);
});

test('B169: chat to it, an @mention, or the human naming it; never its own chat, never chat about others', () => {
  const f = agentFilter({ me: 'alpha', participants: PEOPLE });
  const toIt = ev('human', 'CHAT', 'Nic to Alpha: try this', { msg: { who: 'human', text: '@Alpha try this' }, to: ['alpha'] });
  const privateToIt = ev('human', 'CHAT', 'Nic: (private)', { msg: { who: 'human', text: 'just you', private: true, to: ['alpha'] } });
  const mention = ev('director', 'CHAT', 'Claude: @alpha can you check the copy?', { msg: { who: 'director', text: '@alpha can you check the copy?' } });
  const humanNames = ev('human', 'CHAT', 'Nic: what does Alfa think?', { msg: { who: 'human', text: 'what does Alfa think?' } });
  const agentNames = ev('director', 'CHAT', 'Claude: Alpha posted its line', { msg: { who: 'director', text: 'Alpha posted its line' } });
  const own = ev('alpha', 'CHAT', 'Alpha: @Alpha here', { msg: { who: 'alpha', text: 'Alpha here' } });
  const others = ev('codex', 'CHAT', 'Codex: testing the bubble', { msg: { who: 'codex', text: 'testing the bubble' } });
  const toDirector = ev('human', 'CHAT', 'Nic to Claude: hi', { msg: { who: 'human', text: '@Claude hi' }, to: ['director'], to_director: true });
  assert.deepEqual(run(f, [toIt, privateToIt, mention, humanNames, agentNames, own, others, toDirector]), [toIt.seq, privateToIt.seq, mention.seq, humanNames.seq]);
});

test('B169: the human words that name it (name or alias, whole word, any case); never a suspected echo, other STT, SAY, TOOL or PARTIAL', () => {
  const f = agentFilter({ me: 'alpha', participants: PEOPLE });
  const named = ev('human', 'STT', 'Alpha, what do you think?', { text: 'Alpha, what do you think?' });
  const alias = ev('human', 'STT', 'ask alfa to check', { text: 'ask alfa to check' });
  const phrase = ev('human', 'STT', 'and The Alpha  Agent should look', { text: 'and The Alpha  Agent should look' });
  const inside = ev('human', 'STT', 'the alphabet soup', { text: 'the alphabet soup' });
  const notNamed = ev('human', 'STT', 'Could you guys each send a message?', { text: 'Could you guys each send a message?' });
  const partial = ev('human', 'PARTIAL', '(partial) ... Alpha, could', { partial: true, text: 'Alpha, could' });
  const say = ev('voice', 'SAY', 'Over to Alpha', { text: 'Over to Alpha' });
  const tool = ev('voice', 'TOOL', 'show_agenda', { action: 'agenda.show' });
  const job = ev('codex', 'JOB=', 'j1 done', { job: 'j1', agent: 'codex', named: true });
  const echo = ev('human', 'STT', "(most likely an agent's own line heard back through the speakers, not a request) Alpha, go on", { text: 'Alpha, go on', unsure: true });
  assert.deepEqual(run(f, [named, alias, phrase, inside, notNamed, partial, say, tool, job, echo]), [named.seq, alias.seq, phrase.seq]);
  assert.equal(watchFilter({ quiet: true, config: CONFIG })(echo), true, 'the director keeps the suspected echo');
  assert.equal(watchFilter({ config: CONFIG })(echo), true);
});

test('B169: every floor granted to it (a queued request of its own included), its dropped line, a question to it, errors about it, the human muted, the end', () => {
  const f = agentFilter({ me: 'alpha', participants: PEOPLE });
  const given = ev('voice', 'FLOOR', 'Alpha holds the floor', { kind: 'granted', to: 'alpha', by: 'voice' });
  const ownGrab = ev('alpha', 'FLOOR', 'Alpha holds the floor (one line)', { kind: 'granted', to: 'alpha', by: 'alpha', auto: true });
  const queuedGrant = ev('alpha', 'FLOOR', 'Alpha holds the floor: its answer', { kind: 'granted', to: 'alpha', by: 'alpha', auto: false }); // its floor.request, granted later
  const codexFloor = ev('codex', 'FLOOR', 'Codex holds the floor', { kind: 'granted', to: 'codex', by: 'voice' });
  const released = ev('alpha', 'FLOOR', 'Alpha gave the floor back', { kind: 'released', from: 'alpha' });
  const dropped = ev('alpha', 'FLOOR', "Alpha's line was NOT said aloud", { kind: 'dropped', who: 'alpha' });
  const ask = ev('human', 'ASK', 'Nic to Alpha, on memo.md: why?', { to: 'alpha' });
  const errAbout = ev('system', 'ERROR', 'floor task for Alpha: boom');
  const errOther = ev('system', 'ERROR', 'chat to Codex: boom');
  const stall = ev('voice', 'STALL', 'no response 700ms after Nic');
  const end = ev('voice', 'END', 'Session ended', { summary: 'done' });
  const muted = ev('human', 'UI', 'Nic is muted, listening', { mute: true, by: 'human', human: true });
  const voiceUi = ev('voice', 'UI', 'Conn opened the board', { by: 'voice' });
  assert.deepEqual(run(f, [given, ownGrab, queuedGrant, codexFloor, released, dropped, ask, errAbout, errOther, stall, muted, voiceUi, end]), [given.seq, ownGrab.seq, queuedGrant.seq, dropped.seq, ask.seq, errAbout.seq, muted.seq, end.seq]);
});

test('B169: --all with --as prints every event but the director-only PARTIAL; $CONN_LIVE_AS works like --as', () => {
  const f = watchFilter({ as: 'alpha', all: true, config: CONFIG });
  assert.equal(f(ev('voice', 'SAY', 'hi')), true);
  assert.equal(f(ev('voice', 'RT', 'response.done')), true);
  assert.equal(f(ev('human', 'PARTIAL', '...')), false);
});

test('B169: an agent missing from the config is still matched by its id', () => {
  const f = agentFilter({ me: 'neon', participants: PEOPLE });
  assert.equal(f(ev('human', 'STT', 'Neon, look', { text: 'Neon, look' })), true);
  assert.equal(f(task('t1', 'neon', 'queued')), true);
});

test('names(): whole words, any case, spaces flexible', () => {
  assert.equal(names('Hey ALPHA!', ['Alpha']), true);
  assert.equal(names('alphanumeric', ['Alpha']), false);
  assert.equal(names('the alpha  agent', ['the Alpha agent']), true);
  assert.equal(names('', ['Alpha']), false);
});

// ---------- B171: --quiet ----------

test('B171: --quiet keeps the human, the director\'s own tasks, what is sent to it, errors, stalls, flags, the end', () => {
  const f = watchFilter({ quiet: true, config: CONFIG });
  const keep = [
    ev('human', 'STT', 'Okay, let us go', { text: 'Okay, let us go' }),
    ev('human', 'PARTIAL', '(partial) ...', { partial: true, text: '...' }),
    task('t5', 'director', 'queued', { from: 'human' }),
    task('t5', 'director', 'accepted', { from: 'human', owner: 'director', text: 't5 accepted by Claude on arrival (it is watching the room)' }),
    ev('director', 'FLOOR', 'Claude holds the floor (one line)', { kind: 'granted', to: 'director', by: 'director', auto: true }),
    ev('voice', 'TO-DIRECTOR', 'Nic wants the board'),
    ev('system', 'ERROR', 'boom'),
    ev('voice', 'STALL', 'no response'),
    ev('voice', 'END', 'ended'),
    ev('human', 'FLAG', 'Nic flagged x.md FYI', { name: 'x.md', on: true, by: 'human' }),
    ev('human', 'COMMENT', 'Nic on memo.md: why?', { from_kind: 'human', comment: { kind: 'note' } }),
    ev('human', 'CHAT', 'Nic to Claude: hi', { msg: { text: '@Claude hi' }, to: ['director'], to_director: true }),
    ev('voice', 'FLOOR', 'Claude holds the floor', { kind: 'granted', to: 'director', by: 'voice' }),
    ev('director', 'JOB=', 'j1 done', { job: 'j1', status: 'done' }),
    ev('human', 'ATTACH', 'plan.png'),
  ];
  const drop = [
    ev('voice', 'SAY', 'Okay, let us kick off'),
    ev('alpha', 'SAY', 'Alpha here'),
    ev('voice', 'TOOL', 'show_agenda', { action: 'agenda.show' }),
    ev('codex', 'JOB=', 'j2 done', { job: 'j2', agent: 'codex', named: true }),
    task('t6', 'alpha', 'queued'),
    task('t6', 'alpha', 'delivered', { owner: 'alpha' }),
    ev('alpha', 'CHAT', 'Alpha: line', { msg: { who: 'alpha', text: 'line' } }),
    ev('codex', 'FLOOR', 'Codex holds the floor', { kind: 'granted', to: 'codex', by: 'codex' }),
    ev('alpha', 'COMMENT', 'Alpha on memo.md', { from_kind: 'agent', comment: { kind: 'note' } }),
    ev('alpha', 'FILE', 'memo.md v2', { by_agent: true }),
    ev('voice', 'UI', 'Conn opened the board', { by: 'voice' }),
  ];
  assert.deepEqual(keep.filter((e) => !f(e)).map((e) => e.tag), []);
  assert.deepEqual(drop.filter((e) => f(e)).map((e) => `${e.tag} ${e.src}`), []);
});

test('B171 review (P1): --quiet finds the director the way the server does (role, defaults, the first agent)', () => {
  const lead = loadConfig(os.tmpdir(), {}, JSON.stringify({ participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' }, { id: 'lead', kind: 'agent', name: 'Lead', role: 'director' }] })).config;
  assert.equal(watchFilter({ quiet: true, config: lead })(task('t1', 'lead', 'queued', { from: 'human' })), true);
  const firstAgent = { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' }, { id: 'scout', kind: 'agent', name: 'Scout', mode: 'job' }] };
  assert.equal(watchFilter({ quiet: true, config: firstAgent })(task('t2', 'scout', 'queued', { from: 'human' })), true);
  assert.equal(watchFilter({ quiet: true, config: firstAgent })(task('t3', 'other', 'queued', { from: 'human' })), false);
  // a task the director gave out: every step
  const q = quietFilter();
  assert.equal(q(task('t7', 'alpha', 'accepted', { from: 'director', owner: 'alpha' })), true);
  assert.equal(q(task('t7', 'alpha', 'delivered', { from: 'director', owner: 'alpha' })), true);
});

test('B169 review (P2): --as resolves a name, alias or case to the id, as the heartbeat does', () => {
  const people = [...PEOPLE.filter((p) => p.id !== 'alpha'), { id: 'fable', kind: 'agent', name: 'Alpha', mode: 'job', aliases: ['Alfa'] }];
  const cfg = { participants: people };
  for (const as of ['fable', 'Alpha', 'ALPHA', 'alfa']) {
    assert.equal(resolveAs(cfg, as), 'fable', as);
    assert.equal(watchFilter({ as, config: cfg })(task('t1', 'fable', 'queued')), true, as);
  }
  assert.equal(resolveAs(cfg, 'director'), 'director');
  assert.equal(resolveAs({ participants: [] }, 'human'), 'human', 'never throws');
});

test('B171: the default watch is unchanged (the director filter)', () => {
  const f = watchFilter({ config: CONFIG });
  const d = directorFilter();
  const sample = [ev('voice', 'SAY', 'hi'), ev('voice', 'TOOL', 'x', { action: 'agenda.show' }), ev('voice', 'TOOL', 'x', { action: 'director.message' }), ev('alpha', 'CHAT', 'a', { msg: { text: 'a' } }),
    ev('voice', 'FLOOR', 'x', { kind: 'dropped' }), ev('voice', 'FLOOR', 'x', { kind: 'granted' }), ev('voice', 'RT', 'x'), ev('human', 'PARTIAL', 'x'), task('t1', 'alpha', 'queued')];
  assert.deepEqual(sample.map(f), sample.map(d));
  assert.deepEqual(sample.map(f), [true, true, false, false, true, false, false, true, true]);
  assert.equal(quietFilter()(ev('voice', 'SAY', 'hi')), false);
});

test('B169/B171: a room shaped like the 16 Dec quick test: Alpha wakes for its own task lines and the end only', () => {
  // 5 tasks to Alpha (each created, accepted, delivered, with its chat), 5 to Codex, Conn talking
  const evs = [];
  for (let i = 0; i < 5; i++) {
    evs.push(ev('human', 'STT', 'everybody send a message', { text: 'everybody send a message' }));
    evs.push(ev('voice', 'SAY', 'Okay, on it.'));
    evs.push(task(`a${i}`, 'alpha', 'queued'), task(`c${i}`, 'codex', 'queued'));
    evs.push(task(`c${i}`, 'codex', 'working', { owner: 'job:j' }));
    evs.push(task(`a${i}`, 'alpha', 'accepted', { owner: 'alpha' }), ev('alpha', 'CHAT', 'Alpha: hi', { msg: { who: 'alpha', text: 'hi' } }));
    evs.push(task(`a${i}`, 'alpha', 'delivered', { owner: 'alpha' }), task(`c${i}`, 'codex', 'delivered', { owner: 'job:j' }));
    evs.push(ev('codex', 'JOB=', 'done', { agent: 'codex', named: true }), ev('voice', 'TOOL', 'x', { action: 'ui.set' }));
  }
  evs.push(ev('voice', 'END', 'ended'));
  const old = directorFilter({ agent: true });
  const now = watchFilter({ as: 'alpha', config: CONFIG });
  assert.ok(evs.filter(old).length >= 40);
  assert.equal(evs.filter(now).length, 16); // 3 lines per task, and the end
});

// ---------- B170: attached agents' presence ----------

test('B170: attachedPresence says here or not yet for each attached named agent, and only those', () => {
  const info = { alpha: { live: true }, beta: { live: true, restart_grace: true }, gamma: { live: false }, delta: { live: true, streaming: true, restart_grace: true } };
  const ctx = {
    directorId: 'director',
    config: { participants: [...PEOPLE.filter((p) => p.id !== 'alpha'), { id: 'alpha', kind: 'agent', name: 'Alpha', attached: true },
      { id: 'beta', kind: 'agent', name: 'Beta', attached: true }, { id: 'gamma', kind: 'agent', name: 'Gamma', attached: true }, { id: 'delta', kind: 'agent', name: 'Delta', attached: true },
      { id: 'remote1', kind: 'agent', name: 'R', attached: true, remote: true }] },
    tasks: { sessionInfo: (id) => info[id] || { live: false } },
  };
  // a session only remembered from before a restart is "not yet" until its heartbeat lands
  // an open stream is here, restart grace or not (review P3)
  assert.deepEqual(attachedPresence(ctx), { alpha: 'here', beta: 'not yet', gamma: 'not yet', delta: 'here' });
  assert.deepEqual(attachedPresence({ config: { participants: PEOPLE } }), { alpha: 'not yet' });
});

// ---------- the CLI, end to end on a session folder (no room needed) ----------

test('B169: conn-live watch --as ALFA (an alias) prints only Alpha\'s lines from a live events.jsonl', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-watch-test-'));
  const dir = path.join(tmp, 'session');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(CONFIG));
  fs.writeFileSync(path.join(dir, 'events.jsonl'), '');
  const child = spawn(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'watch', dir, '--as', 'ALFA'], { env: { ...process.env, CONN_LIVE_HOME: path.join(tmp, 'home'), CONN_LIVE_AS: '' } });
  let out = ''; child.stdout.on('data', (b) => { out += b; });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    for (let i = 0; i < 80 && !out.includes('watching'); i++) await sleep(50);
    const lines = [ev('voice', 'SAY', 'Okay'), task('t1', 'alpha', 'queued', { ask: 'Write one line' }), task('t2', 'codex', 'queued'), task('t1', 'alpha', 'accepted', { owner: 'alpha' }), ev('voice', 'END', 'Session ended')];
    fs.appendFileSync(path.join(dir, 'events.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    for (let i = 0; i < 80 && !out.includes('END'); i++) await sleep(50);
  } finally { child.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
  const printed = out.split('\n').filter(Boolean);
  assert.match(printed[0], /as alpha: only what concerns it/);
  assert.equal(printed.length, 4, out);
  assert.match(printed[1], /TASK .*t1 queued/);
  assert.match(printed[2], /TASK .*t1 accepted/);
  assert.match(printed[3], /END/);
});

test('B170: room.status `attached` on a real room: not yet, then here once its heartbeat lands', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-attached-test-'));
  const dir = path.join(tmp, 'session');
  fs.mkdirSync(dir, { recursive: true });
  Object.assign(process.env, { CONN_LIVE_HOME: path.join(tmp, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
  delete process.env.OPENAI_API_KEY;
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'Attached room', runtimes_allowed: ['claude-code'], participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code' },
    { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', attached: true },
    { id: 'codex', kind: 'agent', mode: 'job', name: 'Codex', runtime: 'claude-code' }] }));
  const { startServer } = await import('../server/index.mjs');
  const { markAgentSeen } = await import('../server/presence.mjs');
  let S;
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir, port: 4930 + Math.floor(Math.random() * 10), quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  try {
    assert.deepEqual(S.ctx.status().attached, { alpha: 'not yet' });
    markAgentSeen(S.ctx, 'alpha', 'heartbeat');
    assert.deepEqual(S.ctx.status().attached, { alpha: 'here' });
  } finally { await S?.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

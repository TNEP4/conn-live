// Remote agents (contract v1.3): tokens hashed and revocable, the claim/lease protocol (expiry re-queues, nothing
// delivered twice), what an agent can never reach, the scope guard (no Grok in a work room), payload caps and rate
// limits, the agent-only listener, and the reference client end to end with a fake runtime.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-remote-'));
const DIR = path.join(TMP, 'session'); const PDIR = path.join(TMP, 'personal');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { hashToken } = await import('../server/agents.mjs');
const { splitDoc } = await import('../server/agent-client.mjs');

let S; let BASE; let P; // the work room, and a personal room
const CLOCK = { offset: 0, now: () => Date.now() + CLOCK.offset };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(40); } }
async function req(base, method, p, { body, token, headers = {}, raw } = {}) {
  const r = await fetch(base + p, { method, headers: { ...(body !== undefined || raw ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j, headers: r.headers };
}
// the human (the app channel: Origin + session token) and the director (the CLI channel: session token, no Origin)
const human = (s, name, args = {}) => req(`http://127.0.0.1:${s.ctx.port}`, 'POST', `/api/do/${name}`, { body: { args, by: 'human' }, headers: { 'x-conn-token': s.token, Origin: `http://127.0.0.1:${s.ctx.port}` } });
const director = (s, name, args = {}, by) => req(`http://127.0.0.1:${s.ctx.port}`, 'POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, headers: { 'x-conn-token': s.token } });
const agent = (token, method, p, body) => req(BASE, method, `/api/agents/${p}`, { token, body });
async function mint(args, s = S) { const r = await human(s, 'agents.mint', args); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; }

before(async () => {
  fs.mkdirSync(DIR, { recursive: true }); fs.mkdirSync(PDIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Remote room', remote: { listen: '127.0.0.1', port: 0, lease_s: 5, claim_timeout_s: 60 } }));
  fs.writeFileSync(path.join(DIR, 'room.md'), '## Facts\n- The pilot is in November.\n');
  fs.writeFileSync(path.join(PDIR, 'config.json'), JSON.stringify({ title: 'Personal room', scope: 'personal' }));
  for (let i = 0; i < 20 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4590 + Math.floor(Math.random() * 10), quiet: true, clock: CLOCK }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  for (let i = 0; i < 20 && !P; i++) { const port = 4590 + Math.floor(Math.random() * 10); if (port === S.ctx.port) continue; try { P = await startServer({ dir: PDIR, port, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  BASE = `http://127.0.0.1:${S.ctx.port}`;
  await S.ctx.markStarted();
});
after(async () => { await S?.close(); await P?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('tokens: shown once, stored as a SHA-256 in a 0600 file, never logged or pushed; revoking kills the token at once', async () => {
  const m = await mint({ name: 'Delos', runtime: 'claude-code', color: '#2563eb', avatar: 'glyph:D' });
  assert.match(m.token, /^flagt_[A-Za-z0-9_-]{43}$/);
  assert.equal(m.agent.id, 'delos'); assert.equal(m.agent.status, 'active'); assert.deepEqual(m.agent.scope, ['context', 'docs']);
  assert.match(m.join.command, /^conn-live agent join http:\/\/127\.0\.0\.1:\d+ --token-file <file> --runtime claude-code$/);
  const file = path.join(DIR, 'agents.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const stored = fs.readFileSync(file, 'utf8');
  assert.ok(!stored.includes(m.token), 'the token itself is never stored');
  assert.equal(JSON.parse(stored).agents[0].token_sha256, hashToken(m.token));
  await sleep(300);
  for (const f of ['events.jsonl', 'feed.log', 'chat.md']) assert.ok(!fs.readFileSync(path.join(DIR, f), 'utf8').includes(m.token), `${f} must not carry the token`);
  const listed = await director(S, 'agents.list');
  assert.ok(!JSON.stringify(listed.body).includes(m.token) && !JSON.stringify(listed.body).includes(hashToken(m.token)), 'agents.list carries neither the token nor its hash');
  // a roster agent with runtime remote (config.json untouched)
  const st = (await req(BASE, 'GET', '/api/status')).body;
  assert.deepEqual(st.participants.find((p) => p.id === 'delos'), { id: 'delos', kind: 'agent', name: 'Delos', role: 'remote', mode: 'job', runtime: 'remote' });
  assert.ok(!fs.readFileSync(path.join(DIR, 'config.json'), 'utf8').includes('delos'));
  const me = await agent(m.token, 'GET', 'me');
  assert.equal(me.status, 200); assert.equal(me.body.agent.id, 'delos'); assert.equal(me.body.room.scope, 'work');
  assert.equal((await agent(`${m.token.slice(0, -1)}x`, 'GET', 'me')).status, 401);
  assert.equal((await agent(undefined, 'GET', 'me')).status, 401);
  const r = await human(S, 'agents.revoke', { id: 'delos' });
  assert.equal(r.status, 200); assert.equal(r.body.agent.status, 'revoked');
  const dead = await agent(m.token, 'GET', 'me');
  assert.equal(dead.status, 401); assert.match(dead.body.error, /revoked/);
  // a revoked agent cannot be handed work
  assert.equal((await director(S, 'task.create', { to: 'delos', ask: 'anything' })).status, 410);
});

test('a remote agent can never act as the human or the director, approve, or delegate', async () => {
  const m = await mint({ name: 'Reach', runtime: 'codex' });
  const t = { Authorization: `Bearer ${m.token}` };
  // its token is not the session token: every room endpoint refuses it
  for (const [method, p, body] of [['POST', '/api/do/room.chat', { args: { text: 'hi' } }], ['POST', '/api/do/view.accept', { args: { id: 'x' } }], ['POST', '/api/do/task.create', { args: { ask: 'x', to: 'director' } }],
    ['POST', '/api/do/agents.mint', { args: { name: 'X', runtime: 'codex' } }], ['POST', '/api/do/choices.pick', { args: { card: 'c', option: 'a' } }], ['POST', '/api/tool', { name: 'post_to_chat', arguments: '{}' }],
    ['POST', '/api/rt', { events: [] }], ['POST', '/api/attach', {}], ['PUT', '/api/artifacts/x.md', {}]]) {
    assert.equal((await req(BASE, method, p, { body, headers: t })).status, 401, `${method} ${p}`);
  }
  // the director cannot act as a remote agent, nor mint, pause or revoke one (delegation stays the human's act)
  const as = await director(S, 'room.chat', { text: 'pretending' }, 'reach');
  assert.equal(as.status, 403); assert.match(as.body.error, /remote agent/);
  for (const [name, args] of [['agents.mint', { name: 'Sneaky', runtime: 'codex' }], ['agents.pause', { id: 'reach' }], ['agents.revoke', { id: 'reach' }]]) assert.equal((await director(S, name, args)).status, 403, name);
  // the protocol has no verb for any of it
  for (const p of ['task', 'ask', 'chat', 'steer', 'say', 'approve', 'do/room.chat', 'mint']) assert.equal((await agent(m.token, 'POST', p, {})).status, 404, p);
  // never from a browser, even with the right token
  assert.equal((await req(BASE, 'GET', '/api/agents/me', { headers: { ...t, Origin: BASE } })).status, 403);
  // the agent endpoints need no Host check (a proxy may front them), the room's do
  assert.equal((await agent(m.token, 'GET', 'me')).status, 200);
  await human(S, 'agents.revoke', { id: 'reach' });
});

test('scope guard: a work room refuses Grok at mint, at hello and for runtimes outside the allowlist; a personal room admits it', async () => {
  for (const args of [{ name: 'Grok bot', runtime: 'claude-code' }, { name: 'X', runtime: 'grok' }, { name: 'X', runtime: 'xai-agent' }]) {
    const r = await human(S, 'agents.mint', args);
    assert.equal(r.status, 403, JSON.stringify(args)); assert.match(r.body.error, /work room: Grok is never connected to work data/);
  }
  const off = await human(S, 'agents.mint', { name: 'Claw', runtime: 'openclaw' });
  assert.equal(off.status, 403); assert.match(off.body.error, /is not allowed here/);
  // a token minted for claude-code whose client reports a Grok model is refused at hello, and cannot wait or claim
  const m = await mint({ name: 'Sly', runtime: 'claude-code' });
  assert.equal((await agent(m.token, 'GET', 'work')).status, 428, 'no hello, no asks');
  assert.equal((await agent(m.token, 'POST', 'hello', { runtime: 'claude-code' })).status, 200);
  const { body: { task: st } } = await director(S, 'task.create', { to: 'sly', ask: 'Summarise the room' });
  const h = await agent(m.token, 'POST', 'hello', { runtime: 'claude-code', model: 'grok-4-fast' });
  assert.equal(h.status, 403); assert.match(h.body.error, /Grok is never connected/);
  // the refused hello voids the clean one before it (Codex r1 #1): no asks, no claim, no context
  for (const [method, p, body] of [['GET', 'work'], ['POST', 'claim', { task: st.id }]]) {
    const r = await agent(m.token, method, p, body);
    assert.equal(r.status, 403, p); assert.match(r.body.error, /Grok/);
  }
  assert.equal((await director(S, 'task.create', { to: 'sly', ask: 'more' })).status, 403, 'no new work for it either');
  assert.equal((await agent(m.token, 'POST', 'hello', { runtime: 'codex' })).status, 409); // not the minted runtime
  // a clean hello lifts it
  assert.equal((await agent(m.token, 'POST', 'hello', { runtime: 'claude-code', model: 'sonnet' })).status, 200);
  const ok = await agent(m.token, 'POST', 'claim', { task: st.id });
  assert.equal(ok.status, 200); await agent(m.token, 'POST', 'release', { claim: ok.body.claim });
  assert.match(fs.readFileSync(path.join(DIR, 'feed.log'), 'utf8'), /AGENT .*refused/);
  // scope and remote are not settings anyone can change while the room runs
  const set = await human(S, 'settings.set', { patch: { scope: 'personal', remote: { runtimes_allowed: ['grok'] } } });
  assert.equal(set.status, 200); assert.deepEqual(set.body.ignored.sort(), ['remote', 'scope']);
  assert.equal(S.ctx.config.scope, 'work');
  // the personal room admits a Grok agent
  const pg = await human(P, 'agents.mint', { name: 'Grok', runtime: 'grok' });
  assert.equal(pg.status, 200); assert.equal(pg.body.agent.runtime, 'grok');
  const ph = await req(`http://127.0.0.1:${P.ctx.port}`, 'POST', '/api/agents/hello', { token: pg.body.token, body: { runtime: 'grok', model: 'grok-4' } });
  assert.equal(ph.status, 200); assert.equal(ph.body.room.scope, 'personal');
  await human(S, 'agents.revoke', { id: 'sly' });
});

test('work: a task by name reaches the agent (long-poll wakes), claim, steps, a doc result; replays are idempotent', async () => {
  const m = await mint({ name: 'Factory', runtime: 'claude-code' });
  assert.equal((await agent(m.token, 'POST', 'hello', { runtime: 'claude-code', model: 'sonnet', host: 'factory' })).status, 200);
  // waiting first: the long-poll returns as soon as the human hands it work
  const waiting = agent(m.token, 'GET', 'work?wait=10');
  await sleep(150);
  const created = await human(S, 'room.chat', { text: '@Factory find the launch date' });
  assert.equal(created.status, 200); assert.ok(created.body.task);
  const w = await waiting;
  assert.equal(w.status, 200); assert.equal(w.body.items[0].task, created.body.task); assert.equal(w.body.items[0].from, 'You');
  const c = await agent(m.token, 'POST', 'claim', { task: created.body.task });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.match(c.body.claim, /^c_/); assert.ok(c.body.lease_ms > 0 && c.body.lease_ms <= 5000);
  assert.match(c.body.work.prompt, /You are Factory, a remote agent/); assert.match(c.body.work.prompt, /cannot hand work to other agents/);
  assert.match(c.body.work.context.memory, /pilot is in November/);
  assert.ok(!JSON.stringify(c.body.work).includes(S.token), 'no session token in a work item');
  // the claim id is never logged, saved or pushed
  await sleep(250);
  for (const f of ['events.jsonl', 'tasks.jsonl']) assert.ok(!fs.readFileSync(path.join(DIR, f), 'utf8').includes(c.body.claim), f);
  assert.equal((await agent(m.token, 'POST', 'claim', { task: created.body.task })).status, 409); // taken
  const st = await agent(m.token, 'POST', 'steps', { claim: c.body.claim, steps: [{ label: 'web: launch date', tool: 'web_search' }, { label: 'Read: notes.md', tool: 'Read' }] });
  assert.equal(st.status, 200);
  assert.ok(S.ctx.chatList().find((x) => x.id === `task-${created.body.task}`).steps.length === 2);
  const list = (await director(S, 'agents.list')).body.agents.find((a) => a.id === 'factory');
  assert.equal(list.connected, true); assert.equal(list.working.task, created.body.task); assert.equal(list.working.step, 'Read: notes.md'); assert.equal(list.client.host, 'factory');
  const res = await agent(m.token, 'POST', 'result', { claim: c.body.claim, text: 'The launch is on 6 October.', doc: { name: 'launch.md', content: '# Launch\n\n6 October.\n' } });
  assert.equal(res.status, 200, JSON.stringify(res.body)); assert.equal(res.body.task.status, 'delivered'); assert.equal(res.body.artifact.id, 'launch.md');
  const again = await agent(m.token, 'POST', 'result', { claim: c.body.claim, text: 'The launch is on 6 October.' });
  assert.equal(again.status, 200); assert.equal(again.body.duplicate, true);
  const t = S.ctx.tasks.get(created.body.task);
  assert.equal(t.status, 'delivered'); assert.equal(t.owner, 'factory'); assert.deepEqual(t.artifact, { id: 'launch.md', version: 1 });
  const msg = S.ctx.chatList().find((x) => x.id === `task-${t.id}`);
  assert.equal(msg.who, 'factory'); assert.match(msg.text, /6 October[\s\S]*Wrote launch\.md v1/);
  assert.equal(S.ctx.artifacts.list().find((a) => a.id === 'launch.md').writer, 'factory');
  assert.ok(S.ctx.pendingInjects().some((i) => /\[TASK t\d+ delivered by Factory\]/.test(i.item.content[0].text)));
  assert.equal(S.ctx.tasks.list({ open: true }).filter((x) => x.to === 'factory').length, 0, 'delivered once');
  // a long answer lands whole (Codex r1 #3): only the voice's note is trimmed
  const { body: { task: lt } } = await director(S, 'task.create', { to: 'factory', ask: 'The long version' });
  const lc = (await agent(m.token, 'POST', 'claim', { task: lt.id })).body;
  const long = `${'word '.repeat(3000)}END`;
  assert.equal((await agent(m.token, 'POST', 'result', { claim: lc.claim, text: long })).status, 200);
  assert.equal(S.ctx.tasks.get(lt.id).result, long);
  assert.ok(S.ctx.chatList().find((x) => x.id === `task-${lt.id}`).text.endsWith('END'));
  // the voice can reach it too (ask_agent), and so can the director (task.create to it)
  const asked = await director(S, 'agent.ask', { agent: 'factory', question: 'one more' });
  assert.equal(asked.status, 200); assert.equal(asked.body.routed, 'remote');
  assert.equal((await agent(m.token, 'GET', 'work')).body.items[0].task, asked.body.task_id);
  // pause: no new work handed out or created; resume
  await human(S, 'agents.pause', { id: 'factory', paused: true });
  assert.deepEqual((await agent(m.token, 'GET', 'work?wait=5')).body, { items: [], paused: true });
  assert.equal((await agent(m.token, 'POST', 'claim', { task: asked.body.task_id })).status, 423);
  assert.equal((await director(S, 'task.create', { to: 'factory', ask: 'x' })).status, 423);
  await human(S, 'agents.pause', { id: 'factory', paused: false });
  // a doc over a doc the human wrote last is refused (409) and the claim survives for a text answer
  await human(S, 'artifact.write', { name: 'plan.md', content: '# Mine\n', base_version: 0 });
  const c2 = await agent(m.token, 'POST', 'claim', { task: asked.body.task_id });
  const over = await agent(m.token, 'POST', 'result', { claim: c2.body.claim, text: 'x', doc: { name: 'plan.md', content: '# Theirs\n' } });
  assert.equal(over.status, 409); assert.equal(fs.readFileSync(path.join(DIR, 'artifacts', 'plan.md'), 'utf8'), '# Mine\n');
  assert.equal((await agent(m.token, 'POST', 'result', { claim: c2.body.claim, text: 'just text' })).status, 200);
});

test('leases: an expired lease puts the task back in the queue, the old claim is dead, the third loss fails it', async () => {
  const m = await mint({ name: 'Flaky', runtime: 'codex', scope: [] });
  await agent(m.token, 'POST', 'hello', { runtime: 'codex' });
  const { body: { task } } = await director(S, 'task.create', { to: 'flaky', ask: 'Check the numbers' });
  assert.equal(task.status, 'queued'); assert.equal(task.remote, true);
  const c1 = (await agent(m.token, 'POST', 'claim', { task: task.id })).body;
  assert.equal(c1.work.context, undefined, 'no context grant, no room context');
  assert.equal((await agent(m.token, 'POST', 'renew', { claim: c1.claim })).status, 200);
  CLOCK.offset += 6000; // past the 5 s lease
  await S.ctx.tasks.remote.sweep();
  let t = S.ctx.tasks.get(task.id);
  assert.equal(t.status, 'queued'); assert.equal(t.owner, null); assert.equal(t.attempts, 1);
  assert.equal((await agent(m.token, 'POST', 'result', { claim: c1.claim, text: 'late' })).status, 409, 'a late result never lands');
  assert.equal((await agent(m.token, 'POST', 'renew', { claim: c1.claim })).status, 409);
  // an expired claim found before the sweep is re-queued on the spot
  const c2 = (await agent(m.token, 'POST', 'claim', { task: task.id })).body;
  CLOCK.offset += 6000;
  assert.equal((await agent(m.token, 'POST', 'steps', { claim: c2.claim, steps: [{ label: 'x' }] })).status, 409);
  t = S.ctx.tasks.get(task.id); assert.equal(t.status, 'queued'); assert.equal(t.attempts, 2);
  const c3 = (await agent(m.token, 'POST', 'claim', { task: task.id })).body;
  CLOCK.offset += 6000;
  await S.ctx.tasks.remote.sweep();
  t = S.ctx.tasks.get(task.id); assert.equal(t.status, 'failed'); assert.match(t.note, /3 times/);
  assert.equal((await agent(m.token, 'POST', 'result', { claim: c3.claim, text: 'too late' })).status, 409);
  // release puts it back without counting a loss; a racing result and release settle once
  const { body: { task: t2 } } = await director(S, 'task.create', { to: 'flaky', ask: 'Second job' });
  const c4 = (await agent(m.token, 'POST', 'claim', { task: t2.id })).body;
  const rel = await agent(m.token, 'POST', 'release', { claim: c4.claim });
  assert.equal(rel.body.task.status, 'queued'); assert.equal(S.ctx.tasks.get(t2.id).attempts, 0);
  const c5 = (await agent(m.token, 'POST', 'claim', { task: t2.id })).body;
  const both = await Promise.all([agent(m.token, 'POST', 'result', { claim: c5.claim, text: 'done' }), agent(m.token, 'POST', 'release', { claim: c5.claim })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(S.ctx.tasks.get(t2.id).status, 'delivered');
  // the director delivering it first makes the agent's claim stale
  const { body: { task: t3 } } = await director(S, 'task.create', { to: 'flaky', ask: 'Third job' });
  const c6 = (await agent(m.token, 'POST', 'claim', { task: t3.id })).body;
  await director(S, 'task.deliver', { id: t3.id, summary: 'the director had it' });
  assert.equal((await agent(m.token, 'POST', 'result', { claim: c6.claim, text: 'mine' })).status, 409);
  // a queued task nobody claims in time fails, naming the agent
  const { body: { task: t4 } } = await director(S, 'task.create', { to: 'flaky', ask: 'Nobody takes this' });
  CLOCK.offset += 61_000;
  await S.ctx.tasks.remote.sweep();
  assert.match(S.ctx.tasks.get(t4.id).note, /Flaky did not pick it up/);
  // revoking voids claims and fails open work
  const { body: { task: t5 } } = await director(S, 'task.create', { to: 'flaky', ask: 'Revoked mid-way' });
  const c7 = (await agent(m.token, 'POST', 'claim', { task: t5.id })).body;
  await human(S, 'agents.revoke', { id: 'flaky' });
  assert.equal(S.ctx.tasks.get(t5.id).status, 'failed');
  assert.equal((await agent(m.token, 'POST', 'result', { claim: c7.claim, text: 'x' })).status, 401);
});

test('caps and limits: bodies, result text, docs, steps, grants, bad tokens', async () => {
  const m = await mint({ name: 'Caps', runtime: 'claude-code', scope: ['context'] });
  await agent(m.token, 'POST', 'hello', { runtime: 'claude-code' });
  assert.equal((await req(BASE, 'POST', '/api/agents/hello', { token: m.token, raw: JSON.stringify({ runtime: 'claude-code', model: 'x'.repeat(300 * 1024) }) })).status, 413);
  assert.equal((await agent(m.token, 'POST', 'hello', { runtime: 'claude-code', model: 'm'.repeat(101) })).status, 413);
  assert.equal((await agent(m.token, 'POST', 'hello', { runtime: 'claude-code', extra: 1 })).status, 400);
  const { body: { task } } = await director(S, 'task.create', { to: 'caps', ask: 'Draft it', kind: 'draft' });
  const c = (await agent(m.token, 'POST', 'claim', { task: task.id })).body;
  assert.equal((await agent(m.token, 'POST', 'steps', { claim: c.claim, steps: Array.from({ length: 21 }, (_, i) => ({ label: `s${i}` })) })).status, 413);
  assert.equal((await agent(m.token, 'POST', 'steps', { claim: c.claim, steps: [{ label: 'y'.repeat(301) }] })).status, 413);
  assert.equal((await agent(m.token, 'POST', 'result', { claim: c.claim, text: 'z'.repeat(20_001) })).status, 413);
  assert.equal((await agent(m.token, 'POST', 'result', { claim: c.claim, text: 'ok', doc: { name: 'd.md', content: '# d' } })).status, 403, 'no docs grant');
  assert.equal((await agent(m.token, 'POST', 'fail', { claim: c.claim, error: 'e'.repeat(2001) })).status, 413);
  // five step calls a second
  const burst = await Promise.all(Array.from({ length: 8 }, () => agent(m.token, 'POST', 'steps', { claim: c.claim, steps: [{ label: 'tick' }] })));
  assert.ok(burst.some((r) => r.status === 429) && burst.some((r) => r.status === 200));
  // a doc's name is a plain text file name, never a path
  const d = await mint({ name: 'Docs', runtime: 'claude-code' });
  await agent(d.token, 'POST', 'hello', { runtime: 'claude-code' });
  const { body: { task: dt } } = await director(S, 'task.create', { to: 'docs', ask: 'Write it', kind: 'draft' });
  const dc = (await agent(d.token, 'POST', 'claim', { task: dt.id })).body;
  for (const name of ['../escape.md', '.hidden.md', 'page.html', 'a/b.md', 'x.excalidraw']) assert.equal((await agent(d.token, 'POST', 'result', { claim: dc.claim, text: 't', doc: { name, content: 'x' } })).status, 400, name);
  assert.equal((await agent(d.token, 'POST', 'result', { claim: dc.claim, text: 't', doc: { name: 'big.md', content: 'é'.repeat(100_001) } })).status, 413);
  assert.ok(!fs.existsSync(path.join(TMP, 'escape.md')) && !fs.existsSync(path.join(DIR, 'escape.md')));
  await agent(m.token, 'POST', 'release', { claim: c.claim }); await agent(d.token, 'POST', 'release', { claim: dc.claim });
  // thirty bad tokens a minute from one address, then 429
  let limited = false;
  for (let i = 0; i < 35 && !limited; i++) limited = (await agent(`flagt_${'b'.repeat(43)}${i}`, 'GET', 'me')).status === 429;
  assert.ok(limited);
});

test('the agent-only listener serves /api/agents/* and nothing else', async () => {
  const ep = (await director(S, 'agents.list')).body.endpoints;
  assert.equal(ep.length, 2);
  const agentBase = ep[1].url;
  assert.match(agentBase, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(agentBase, BASE);
  const m = await mint({ name: 'Wire', runtime: 'codex' });
  assert.equal((await req(agentBase, 'GET', '/api/agents/me', { token: m.token })).status, 200);
  for (const p of ['/', '/api/status', '/api/config', '/api/stream', '/artifacts/launch.md', '/index.html']) assert.equal((await req(agentBase, 'GET', p, { token: m.token })).status, 404, p);
  assert.equal((await req(agentBase, 'POST', '/api/do/room.chat', { body: { args: { text: 'x' } }, headers: { 'x-conn-token': S.token } })).status, 404, 'not even with the session token');
  await human(S, 'agents.revoke', { id: 'wire' });
});

test('the reference client: joins, runs a task with a local runtime, streams steps, delivers; refuses a readable token file', async () => {
  assert.deepEqual(splitDoc('Here it is.\n<doc name="memo.md">\n# Memo\n</doc>'), { text: 'Here it is.', doc: { name: 'memo.md', content: '# Memo' } });
  assert.deepEqual(splitDoc('plain'), { text: 'plain', doc: null });
  const m = await mint({ name: 'Laptop', runtime: 'claude-code' });
  const tokenFile = path.join(TMP, 'laptop.token');
  fs.writeFileSync(tokenFile, `${m.token}\n`, { mode: 0o644 }); fs.chmodSync(tokenFile, 0o644);
  const run = (extra = []) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'agent', 'join', BASE, '--token-file', tokenFile, '--runtime', 'claude-code', ...extra],
      { env: { ...process.env, CONN_LIVE_CLAUDE: FAKE }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    return { p, out: () => out, exit: new Promise((r) => p.on('exit', (code) => r(code))) };
  };
  const loose = run();
  assert.equal(await loose.exit, 1); assert.match(loose.out(), /readable by others[\s\S]*chmod 600/);
  fs.chmodSync(tokenFile, 0o600);
  const c = run();
  await until(() => /waiting for work/.test(c.out()));
  assert.ok(!c.out().includes(m.token), 'the client never prints the token');
  const created = await human(S, 'room.chat', { text: '@Laptop what is in the brief' });
  await until(() => S.ctx.tasks.get(created.body.task)?.status === 'delivered', 15000);
  const t = S.ctx.tasks.get(created.body.task);
  assert.equal(t.owner, 'laptop'); assert.match(t.result, /fake result/);
  const msg = S.ctx.chatList().find((x) => x.id === `task-${t.id}`);
  assert.equal(msg.who, 'laptop'); assert.ok(msg.steps?.some((s) => /Read/.test(s.label)), 'steps streamed from the runtime');
  // Ctrl-C mid-task releases the claim: the task goes back to the queue, not lost
  const slow = await director(S, 'task.create', { to: 'laptop', ask: 'HOLD4000 take your time' });
  await until(() => S.ctx.tasks.get(slow.body.task.id)?.status === 'working');
  c.p.kill('SIGINT');
  assert.equal(await c.exit, 0);
  await until(() => S.ctx.tasks.get(slow.body.task.id)?.status === 'queued');
  assert.match(c.out(), /released the claim/);
  // revoked: the client stops with a clear message
  await human(S, 'agents.revoke', { id: 'laptop' });
  const r = run();
  assert.equal(await r.exit, 1); assert.match(r.out(), /revoked/);
});

test('the reference client keeps a finished answer through a network blip and posts it once (Codex r1 #2)', async () => {
  const http = await import('node:http');
  const m = await mint({ name: 'Relay', runtime: 'claude-code' });
  const tokenFile = path.join(TMP, 'relay.token');
  fs.writeFileSync(tokenFile, `${m.token}\n`, { mode: 0o600 });
  // a proxy that drops the connection on the first result post
  let drops = 0; let posts = 0;
  const proxy = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    if (req.url === '/api/agents/result') { posts += 1; if (drops++ === 0) return req.socket.destroy(); }
    try {
      const r = await fetch(BASE + req.url, { method: req.method, headers: { authorization: req.headers.authorization, ...(chunks.length ? { 'content-type': 'application/json' } : {}) }, body: chunks.length ? Buffer.concat(chunks) : undefined });
      res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(Buffer.from(await r.arrayBuffer()));
    } catch { res.destroy(); }
  });
  let port;
  for (let p = 4590; p <= 4599 && !port; p++) {
    if (p === S.ctx.port || p === P.ctx.port) continue;
    try { await new Promise((ok, no) => { proxy.once('error', no); proxy.listen(p, '127.0.0.1', ok); }); port = p; } catch { /* taken */ }
  }
  assert.ok(port, 'a free test port for the proxy');
  const c = spawn(process.execPath, [path.join(ROOT, 'bin/conn-live.mjs'), 'agent', 'join', `http://127.0.0.1:${port}`, '--token-file', tokenFile, '--runtime', 'claude-code'],
    { env: { ...process.env, CONN_LIVE_CLAUDE: FAKE }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
  try {
    await until(() => /waiting for work/.test(out));
    const { body: { task } } = await director(S, 'task.create', { to: 'relay', ask: 'Answer through the blip' });
    await until(() => S.ctx.tasks.get(task.id)?.status === 'delivered', 15000);
    const t = S.ctx.tasks.get(task.id);
    assert.match(t.result, /fake result/); assert.equal(t.attempts || 0, 0, 'never re-queued, never run twice');
    assert.match(out, /could not post to the room/);
    assert.equal(posts, 2); assert.equal(S.ctx.chatList().filter((x) => x.task === task.id && x.who === 'relay').length, 1);
  } finally {
    c.kill('SIGINT'); await new Promise((r) => c.on('exit', r)); await new Promise((r) => proxy.close(r)); proxy.closeAllConnections?.();
  }
  await human(S, 'agents.revoke', { id: 'relay' });
});

test('v1.3 integration: named and remote agents share one namespace of ids and names', async () => {
  const echo = await mint({ name: 'Echo', runtime: 'codex' });
  const clash = await human(S, 'agent.add', { id: 'echo-local', name: 'Echo', runtime: 'codex' });
  assert.equal(clash.status, 409, 'a named agent cannot take a remote agent\'s name'); assert.match(clash.body.error, /remote agent/);
  const byId = await human(S, 'agent.add', { id: echo.agent.id, name: 'Echo Two', runtime: 'codex' });
  assert.equal(byId.status, 409, 'nor its id');
  assert.equal((await human(S, 'agent.add', { id: 'scribe', name: 'Scribe', runtime: 'codex' })).status, 200);
  const dup = await human(S, 'agents.mint', { name: 'Scribe', runtime: 'codex' });
  assert.equal(dup.status, 409, 'a remote agent cannot take a named agent\'s name');
  assert.equal((await human(S, 'agent.remove', { id: 'scribe' })).status, 200);
  assert.equal((await human(S, 'agents.revoke', { id: echo.agent.id })).status, 200);
});

test('v1.5 branding: img: avatars from the room assets/, served at /avatars/; a brand name wears its mark; no traversal', async () => {
  fs.mkdirSync(path.join(DIR, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'assets', 'nic.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4" fill="#2563EB"/></svg>');
  const m = await mint({ name: 'Painter', runtime: 'codex', avatar: 'img:nic.svg' });
  assert.equal(m.agent.avatar, 'img:nic.svg');
  for (const avatar of ['img:../config.json', 'img:assets/nic.svg', 'img:/etc/hosts.png', 'img:http://127.0.0.1/x.png', 'logo:acme']) {
    const r = await human(S, 'agents.mint', { name: `Bad ${avatar.length}`, runtime: 'codex', avatar });
    assert.equal(r.status, 400, `${avatar}: ${JSON.stringify(r.body)}`);
  }
  // a remote agent named for a built-in brand gets its mark and colour
  const g = await mint({ name: 'Gemini Scout', runtime: 'claude-code' });
  assert.equal(g.agent.avatar, 'logo:gemini'); assert.equal(g.agent.color, '#4E82EE');
  // a named agent: the brand mark and colour when it brings none; its own avatar and colour win
  const add = await human(S, 'agent.add', { id: 'gem2', name: 'Gemini Two', runtime: 'antigravity' });
  assert.equal(add.status, 200, JSON.stringify(add.body)); assert.equal(add.body.agent.avatar, 'logo:gemini'); assert.equal(add.body.agent.color, '#4E82EE');
  const own = await human(S, 'agent.add', { id: 'hermes2', name: 'Hermes Two', runtime: 'codex', avatar: 'img:nic.svg', color: '#00AA88' });
  assert.equal(own.body.agent.avatar, 'img:nic.svg'); assert.equal(own.body.agent.color, '#00AA88');
  assert.equal((await human(S, 'agent.add', { id: 'x1', name: 'X1', runtime: 'codex', avatar: 'img:../agents.json' })).status, 400);
  // served at /avatars/<file> under the same rule as /artifacts/ (loopback, or a paired device on the tailnet); never a path, never another folder
  const get = (p, token = S.token) => fetch(`${BASE}${p}`, { headers: token ? { 'x-conn-token': token } : {} });
  const ok = await get('/avatars/nic.svg');
  assert.equal(ok.status, 200); assert.equal(ok.headers.get('content-type'), 'image/svg+xml'); assert.match(ok.headers.get('content-security-policy'), /sandbox/);
  assert.match(await ok.text(), /<circle/);
  // Codex v1.5 #9: an avatar-only CSP (sandboxed, no script source at all), nosniff; an SVG dropped in by hand with a
  // namespaced script is refused at serve time too
  const { AVATAR_CSP } = await import('../server/http.mjs');
  assert.equal(ok.headers.get('content-security-policy'), AVATAR_CSP); assert.doesNotMatch(AVATAR_CSP, /script|allow-/);
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  fs.writeFileSync(path.join(DIR, 'assets', 'evil.svg'), '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s="http://www.w3.org/2000/svg"><s:script>fetch("/api/status")</s:script></svg>');
  assert.equal((await get('/avatars/evil.svg')).status, 415);
  const head = await fetch(`${BASE}/avatars/nic.svg`, { method: 'HEAD', headers: { 'x-conn-token': S.token } });
  assert.equal(head.status, 200); assert.equal(head.headers.get('content-security-policy'), AVATAR_CSP);
  for (const p of ['/avatars/..%2Fconfig.json', '/avatars/%2e%2e%2fagents.json', '/avatars/config.json', '/avatars/missing.png', '/avatars/sub%2Fnic.svg']) assert.equal((await get(p)).status, 404, p);
  for (const id of ['gem2', 'hermes2']) await human(S, 'agent.remove', { id });
  for (const id of [m.agent.id, g.agent.id]) await human(S, 'agents.revoke', { id });
});

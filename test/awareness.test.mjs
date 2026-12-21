// Round-4 room awareness (contract "B40, B49, B50: what the room knows about its people"): a model limit is a room
// fact (B40), the human's own mute is a room fact (B50), every figure an agent states carries its source (B49).
// A real server on a port in 4700-4719 with fake providers and the fake runtime (test/fixtures/fake-runtime.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-aware-test-'));
const DIR = path.join(TMP, 'session');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { limitOf } = await import('../server/limits.mjs');
const { idleAgents } = await import('../server/bench.mjs');
const { agentPrompt, SOURCES_RULE } = await import('../server/named-agents.mjs');
const { speakable } = await import('../server/directives.mjs');
const { feedLine } = await import('../server/bus.mjs');
const { crewStates } = await import('../app/src/lib/crew.ts');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(25); } }

let S; let PORT; let LEASE = null;
async function req(p, { body, origin, headers = {} } = {}) {
  const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: JSON.stringify(body ?? {}) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const doit = async (name, args = {}, { app = false, by } = {}) => {
  const r = await req(`/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} });
  assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body;
};
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const rightNow = async () => (await doit('voice.instructions', {}, { app: true, by: 'human' })).instructions;

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Awareness room', room: { ack: false }, runtimes_allowed: ['claude-code'],
    participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
      { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'cedar' },
      { id: 'alpha', kind: 'agent', name: 'Alpha', runtime: 'claude-code', model: 'fable', fallback_model: 'fallback-opus' },
      { id: 'neon', kind: 'agent', name: 'Neon', runtime: 'claude-code', model: 'fable', voice: 'coral' }] }));
  for (let i = 0; i < 20 && !S; i++) {
    PORT = 4700 + Math.floor(Math.random() * 20);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  await S.ctx.markStarted();
  LEASE = (await doit('room.take_control', { tab: 'tab-aware' }, { app: true, by: 'human' })).lease;
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

// ---------- B40: a model limit is a room fact ----------
test('B40: the engines\' limit errors are read; ordinary text is not', () => {
  assert.deepEqual(limitOf("You've hit your limit · resets Dec 13 (America/New_York)"), { detail: "You've hit your limit · resets Dec 13 (America/New_York)", until: 'Dec 13' });
  assert.ok(limitOf('Claude AI usage limit reached|1765600000'));
  assert.ok(limitOf('{"error":{"code":"rate_limit_exceeded","message":"Rate limit reached"}}'), 'codex');
  assert.ok(limitOf('RESOURCE_EXHAUSTED: Quota exceeded for quota metric'), 'gemini / agy');
  assert.equal(limitOf('The answer is 42, on an unlimited plan.'), null);
});

test('B40: a live session says it hit its limit: AGENT event, the orb chip, the host\'s Right now; real output clears it, bowing out does not', async () => {
  const r = await doit('agent.status', { state: 'limited', detail: 'Fable usage limit', until: 'Dec 13' }, { by: 'alpha' });
  assert.equal(r.limited.fallback_model, 'fallback-opus');
  const ev = events('AGENT', (e) => e.data?.event === 'limited' && e.data.agent === 'alpha').at(-1);
  assert.match(ev.text, /^Alpha: model limit \(resets Dec 13\): Fable usage limit; its jobs switch to fallback-opus$/);
  // the orb: "Alpha" with "Model limit, resets Dec 13" under it
  const orb = crewStates({ members: [{ id: 'alpha' }], events: S.ctx.bus.recent, tasks: [], now: Date.now() }).get('alpha');
  assert.equal(orb.state, 'waiting'); assert.equal(orb.note, 'Model limit, resets Dec 13');
  // the host: one line, tell the human and offer someone else
  assert.match(await rightNow(), /- Alpha hit its model limit \(since \d\d:\d\d, resets Dec 13\): it cannot answer live; its background jobs run on fallback-opus\. If Nic waits on it, tell them in one line and offer someone else\./);
  // bowing out is not being back (Neon, round-4 review: the floor.release and task.decline wiped the flag)
  const { task } = await S.ctx.tasks.create({ to: 'alpha', ask: 'HOLD1500 read it' }, 'human');
  await doit('floor.release', {}, { by: 'alpha' });
  assert.match(await rightNow(), /Alpha hit its model limit/);
  // an answer is
  await doit('task.deliver', { id: task.id, summary: 'Back on Opus: three events, sorted by date.' }, { by: 'alpha' });
  assert.ok(events('AGENT', (e) => e.data?.event === 'limit_cleared' && e.data.agent === 'alpha').length);
  assert.doesNotMatch(await rightNow(), /Alpha hit its model limit/);
  assert.notEqual(crewStates({ members: [{ id: 'alpha' }], events: S.ctx.bus.recent, tasks: [], now: Date.now() }).get('alpha').note, 'Model limit, resets Dec 13');
});

test('B40: a job that hits a limit runs again on the agent\'s fallback_model; with none, the limit stays and the host is told', async () => {
  await doit('agent.ask', { agent: 'alpha', question: 'LIMITJOB what is the desktop share?', deliver: 'no' });
  const done = await until(() => events('JOB=', (e) => e.data?.agent === 'alpha' && /LIMITJOB/.test(e.data?.task || '')).at(-1));
  assert.match(done.data.result, /answered on fallback-opus/);
  assert.ok(events('AGENT', (e) => e.data?.event === 'limited' && e.data.agent === 'alpha' && e.data.source === 'claude-code' && e.data.until === 'Dec 13').length, 'the limit was a room fact');
  assert.ok(events('AGENT', (e) => e.data?.event === 'limit_cleared' && e.data.agent === 'alpha').length > 1, 'the fallback answer cleared it');
  // Neon has no fallback_model: the job fails, the limit stays on its orb and in the host's context
  await doit('agent.ask', { agent: 'neon', question: 'LIMITJOB and the mobile share?', deliver: 'no' });
  await until(() => events('JOB!', (e) => e.data?.agent === 'neon').at(-1));
  assert.match(await rightNow(), /- Neon hit its model limit \(since \d\d:\d\d, resets Dec 13\): it cannot answer\. If Nic waits on it/);
  assert.equal(crewStates({ members: [{ id: 'neon' }], events: S.ctx.bus.recent, tasks: [], now: Date.now() }).get('neon').note, 'Model limit, resets Dec 13');
  // it cannot answer: no floor, no "On it.", no holding line, no bench invite; Conn is told to say so
  const floor = await doit('floor.hand', { to: 'neon' }, { by: 'director' });
  assert.equal(floor.ok, false); assert.match(floor.note, /Neon hit its model limit/);
  assert.ok(!idleAgents(S.ctx, 'alpha').some((p) => p.id === 'neon'));
  const asked = await S.ctx.tasks.create({ to: 'neon', ask: 'HOLD1500 and the tablet share?', addressedTurn: 'stt:lim1' }, 'human');
  assert.match(asked.note, /Neon hit its model limit \(resets Dec 13\) and cannot answer\. Tell Nic in one short line/);
  const told = S.ctx.pendingInjects().find((i) => i.item.content[0].text.startsWith(`[TASK ${asked.task.id} addressed to Neon]`));
  assert.equal(told.respond, 'when_idle'); assert.match(told.item.content[0].text, /offer /);
  await S.ctx.tasks.stop(asked.task.id, {}, 'human');
  await doit('agent.status', { state: 'ok' }, { by: 'neon' });
  assert.doesNotMatch(await rightNow(), /Neon hit its model limit/);
});

// ---------- B50: the human's own mute is a room fact ----------
test('B50: Nic mutes himself: a UI event as him, "Nic is muted, listening" for the host, every job and the watch feed; unmute clears it', async () => {
  await doit('ui.set', { mute: true }, { app: true, by: 'human' });
  const ev = events('UI', (e) => e.src === 'human' && e.data?.mute === true).at(-1);
  assert.ok(ev, 'logged, src human');
  assert.match(feedLine(ev), /UI\s+human: Nic is muted, listening$/, 'what conn-live watch prints');
  assert.match(await rightNow(), /- Nic is muted, listening \(since \d\d:\d\d\): Nic hears everything but cannot answer aloud\. Keep going \(a presenter carries on\); put any question for Nic in the chat/);
  const alpha = S.ctx.config.participants.find((p) => p.id === 'alpha');
  assert.match(agentPrompt(S.ctx, alpha, 'Present the deck', 'human'), /Right now: Nic is muted, listening/);
  await doit('ui.set', { mute: false }, { app: true, by: 'human' });
  assert.ok(events('UI', (e) => e.src === 'human' && e.data?.mute === false).length);
  assert.doesNotMatch(await rightNow(), /is muted, listening/);
  assert.doesNotMatch(agentPrompt(S.ctx, alpha, 'Present the deck', 'human'), /is muted/);
});

// ---------- B49: a source per figure ----------
test('B49: research and review prompts require a source per figure; the host never repeats an uncited one; the Sources list is never spoken', () => {
  const alpha = S.ctx.config.participants.find((p) => p.id === 'alpha');
  const prompt = agentPrompt(S.ctx, alpha, 'What share of parent time is on desktop?', 'human');
  assert.ok(prompt.includes(SOURCES_RULE));
  assert.match(SOURCES_RULE, /one line per figure/); assert.match(SOURCES_RULE, /derived:/); assert.match(SOURCES_RULE, /Never fill a gap with a plausible number/);
  assert.match(fs.readFileSync(path.join(ROOT, 'server/persona.md'), 'utf8'), /Repeat a figure from an agent or a result only when it names its source; an uncited figure is never said\./);
  assert.match(fs.readFileSync(path.join(ROOT, 'skill/agent/SKILL.md'), 'utf8'), /Every figure has a source \(B49\)/);
  // the Neon case: the answer's figures map to lines; what is said stops before them
  const answer = 'Desktop is 36.2% of parent time.\nSources:\n- 36.2% desktop share: research/usage.md, table 2';
  assert.equal(speakable(answer), 'Desktop is 36.2% of parent time.');
});

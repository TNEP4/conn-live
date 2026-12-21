// Meeting discipline (contract v1.9, docs/specs/meeting-discipline.md): the time budget and the clock per item, the
// nudges at thresholds, outcomes closed, read back and confirmed, outcomes.md, and speak versus chat. Unit tests on a
// stub room with a fake clock, then a real server on a port in 4620-4629 with fake providers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-meeting-test-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { createMeeting, outcomeLine } = await import('../server/meeting.mjs');
const { speechShape } = await import('../server/speech.mjs');
const { voiceTools } = await import('../server/actions.mjs');

const MIN = 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(25); } }

// ---------- a stub room with a fake clock and a fake agenda ----------
function room({ budget, items = ['Who is it for', 'Pricing: what to charge', 'Launch plan'] } = {}) {
  let t = Date.parse('2026-12-10T14:00:00');
  const events = []; const injects = []; const pushes = [];
  let agenda = items.map((text, i) => ({ id: i + 1, text, status: 'next', outcome: '' }));
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }, { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }], meeting: budget ? { budget_min: budget, nudges: true } : { nudges: true }, title: 'Pricing room' },
    names: { human: 'Nic', voice: 'Conn', director: 'Claude' }, humanId: 'human', directorId: 'director',
    state: { started: new Date(t - 10 * MIN).toISOString(), status: 'active' }, saveState() {}, now: () => t, live: () => true,
    nameOf: (id) => ({ human: 'Nic', voice: 'Conn', director: 'Claude', fable: 'Alpha' }[id] || id),
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }), push: (type, p) => pushes.push({ type, ...p }) },
    inject: (item, respond) => injects.push({ text: item.content?.[0]?.text ?? item, respond }), sysItem: (x) => ({ content: [{ text: x }] }),
    memory: { refresh() {} },
    artifacts: { list: () => [{ id: 'pricing.md', version: 3, writer: 'fable', at: new Date(t).toISOString() }, { id: 'old.md', version: 1, writer: 'director', at: '2020-01-01T00:00:00Z' }], write: async (name, md) => { ctx.written = { name, md }; return { name, version: 1 }; }, find: () => ({ version: 1 }) },
  };
  const find = (ref) => { const it = agenda.find((x) => x.id === Number(ref)); if (!it) throw new Error(`no agenda item ${ref}`); return it; };
  ctx.agenda = {
    list: () => agenda.map((x) => ({ ...x })), find,
    setItem: async ({ item, status, outcome }) => {
      agenda = agenda.map((x) => (x.id === Number(item) ? { ...x, ...(status ? { status } : {}), ...(outcome !== undefined ? { outcome } : {}) } : status === 'now' && x.status === 'now' ? { ...x, status: 'next' } : x));
      ctx.meeting?.agendaChanged();
      const nx = agenda.find((x) => x.status === 'next');
      return { agenda: 'text', next: nx ? `${nx.id}. ${nx.text}` : null };
    },
  };
  ctx.meeting = createMeeting(ctx);
  return { ctx, events, injects, pushes, tick: (ms) => { t += ms; }, at: () => t, start: () => { ctx.state.started_at = new Date(t).toISOString(); } };
}

test('budget: from config or the action; planned shares split what explicit shares leave; changeable; 0 clears', async () => {
  const r = room({ budget: 30 });
  assert.equal(r.ctx.meeting.state().budget_min, 30);
  assert.deepEqual(r.ctx.meeting.planned(), { 1: 10, 2: 10, 3: 10 });
  const out = r.ctx.meeting.setBudget({ shares: [{ item: 2, minutes: 16 }] }, 'human');
  assert.deepEqual(out.planned, { 1: 7, 2: 16, 3: 7 });
  r.ctx.meeting.setBudget({ add: 15 }, 'voice');
  assert.equal(r.ctx.meeting.state().budget_min, 45);
  const ev = r.events.filter((e) => e.tag === 'TIME').at(-1);
  assert.match(ev.text, /budget 30 -> 45 min/); assert.equal(ev.data.by, 'voice');
  assert.throws(() => r.ctx.meeting.setBudget({}, 'human'), /give minutes/);
  assert.throws(() => r.ctx.meeting.setBudget({ minutes: 999 }, 'human'), /0 to 480/);
  r.ctx.meeting.setBudget({ minutes: 0 }, 'human');
  assert.equal(r.ctx.meeting.state().budget_min, null);
  assert.throws(() => r.ctx.meeting.setBudget({ add: 5 }, 'human'), /no budget yet/);
});

test('clock: time per item counts only while it is now and the human has joined; the host line is byte-stable clock times', async () => {
  const r = room({ budget: 30 });
  await r.ctx.agenda.setItem({ item: 1, status: 'now' });
  r.tick(5 * MIN); // before the call: nothing counts
  assert.equal(r.ctx.meeting.spentOf(1), 0);
  r.start();
  const line = r.ctx.meeting.line();
  assert.match(line, /^- Time: 30 min budget, 14:05 to 14:35\. On 1\. Who is it for since 14:05, planned 10 min\. Next: 2\. Pricing \(10 min\), 3\. Launch plan \(10 min\)\./);
  r.tick(4 * MIN);
  assert.equal(r.ctx.meeting.line(), line, 'byte-identical while nothing changes (the realtime cache holds)');
  assert.equal(Math.round(r.ctx.meeting.spentOf(1) / MIN), 4);
  await r.ctx.agenda.setItem({ item: 2, status: 'now' });
  r.tick(3 * MIN);
  assert.equal(Math.round(r.ctx.meeting.spentOf(1) / MIN), 4, 'banked when it stopped being now');
  assert.equal(Math.round(r.ctx.meeting.spentOf(2) / MIN), 3);
  const s = r.ctx.meeting.status();
  assert.equal(s.line, '23 min left of 30 (7 spent); on 2. Pricing 3/10 min; 3 open');
  const snap = r.ctx.meeting.snapshot();
  assert.equal(snap.now.id, '2'); assert.equal(snap.items.find((x) => x.id === 1).spent_ms, 4 * MIN);
  assert.ok(r.pushes.some((p) => p.type === 'meeting'), 'the app hears it');
});

test('nudges: half time, ten minutes, wrap, end, an item over its share; one at a time, most urgent first; never over the floor', async () => {
  const r = room({ budget: 40 });
  r.start();
  await r.ctx.agenda.setItem({ item: 1, status: 'now' });
  r.tick(10 * MIN);
  assert.equal(r.ctx.meeting.sweep(), null, 'nothing due at 10 of 40 (item 1 planned 13)');
  r.tick(4 * MIN);
  assert.equal(r.ctx.meeting.sweep(), 'over:1');
  let inj = r.injects.at(-1);
  assert.equal(inj.respond, 'when_idle', 'the host speaks only at a natural pause');
  assert.match(inj.text, /^\[TIME\] 14:14: 1\. Who is it for has run 14 min against a plan of 13\. At the next natural pause .*ONE line.*"We're past the time for who is it for\. Keep digging or move on\?"/);
  assert.equal(r.ctx.meeting.sweep(), null, 'once per item');
  r.tick(6 * MIN);
  assert.equal(r.ctx.meeting.sweep(), 'half');
  // an agent holds the floor: the ten-minute nudge waits for it, then lands spoken
  r.tick(10 * MIN);
  r.ctx.floor = { to: 'director' };
  assert.equal(r.ctx.meeting.sweep(), null);
  r.ctx.floor = null;
  assert.equal(r.ctx.meeting.sweep(), 'ten');
  assert.match(r.injects.at(-1).text, /"Ten minutes left, three items open: dig into who is it for or move on\?"/);
  // quiet: context only
  r.ctx.quiet = { since: 0 };
  r.tick(6 * MIN);
  assert.equal(r.ctx.meeting.sweep(), 'wrap');
  assert.equal(r.injects.at(-1).respond, 'no'); assert.match(r.injects.at(-1).text, /Context only/);
  r.ctx.quiet = null;
  r.tick(4 * MIN);
  assert.equal(r.ctx.meeting.sweep(), 'end');
  assert.match(r.injects.at(-1).text, /We're at time\. Wrap up now, or take ten more minutes\?/);
  const times = r.events.filter((e) => e.tag === 'TIME').map((e) => e.data.kind);
  assert.deepEqual(times, ['over:1', 'half', 'ten', 'wrap', 'end'], 'the director sees each as a TIME line');
  // a later end re-arms the thresholds ahead
  r.ctx.meeting.setBudget({ add: 10 }, 'human');
  assert.equal(r.ctx.meeting.state().nudged.end, undefined);
});

test('nudges: several due at once say only the most urgent; a short budget has no half-time call', async () => {
  const r = room({ budget: 12 });
  r.start(); await r.ctx.agenda.setItem({ item: 1, status: 'now' });
  r.tick(11 * MIN);
  assert.equal(r.ctx.meeting.sweep(), 'wrap');
  assert.equal(r.ctx.meeting.sweep(), null);
  assert.ok(r.ctx.meeting.state().nudged['over:1'], 'the item nudge is covered by the wrap call');
  assert.equal(r.injects.filter((i) => i.respond === 'when_idle').length, 1);
});

test('outcomes: an agent\'s close is read back by the host and confirmed by the human; the human\'s own close is confirmed; next starts the next item', async () => {
  const r = room({ budget: 30 });
  r.start(); await r.ctx.agenda.setItem({ item: 2, status: 'now' });
  const out = await r.ctx.meeting.close({ item: 2, decision: 'Solo founders first, $20 a month', next_steps: [{ step: 'Draft the pricing page', owner: 'Nic', due: 'Friday' }, { step: 'Check churn data' }], next: true }, 'director', { kind: 'agent' });
  assert.equal(out.status, 'done'); assert.equal(out.confirmed, false);
  assert.equal(out.outcome, 'Decision: Solo founders first, $20 a month. Next: Draft the pricing page (Nic, Friday); Check churn data');
  assert.equal(r.ctx.agenda.list().find((x) => x.id === 2).outcome, out.outcome, 'the agenda shows the one line');
  assert.equal(r.ctx.agenda.list().find((x) => x.status === 'now').id, 1, 'next: true started the first next item');
  const rb = r.injects.at(-1);
  assert.equal(rb.respond, 'when_idle');
  assert.match(rb.text, /^\[OUTCOME\] Claude closed 2\. Pricing: Decision: .*read it back to Nic in one line \("Pricing: Decision: .*Right\?"\).*close_item\(\{ item: 2, confirmed: true \}\)/);
  // the host closing it reads back itself, from its tool output; no inject
  const n = r.injects.length;
  const v = await r.ctx.meeting.close({ item: 1, outcome: 'Agencies, not solo founders' }, 'voice', { kind: 'voice' });
  assert.equal(r.injects.length, n); assert.match(v.read_back, /^Who is it for: Agencies, not solo founders\. Right\?$/);
  // a yes confirms
  const c = await r.ctx.meeting.close({ item: 2, confirmed: true }, 'voice', { kind: 'voice' });
  assert.equal(c.confirmed, true);
  assert.ok(r.events.some((e) => e.tag === 'OUTCOME' && /confirmed/.test(e.text)));
  // the human's own close needs no read-back
  const h = await r.ctx.meeting.close({ item: 3, park: true, open_question: 'Which channel first?' }, 'human', { kind: 'human' });
  assert.equal(h.status, 'parked'); assert.equal(h.confirmed, true);
  await assert.rejects(r.ctx.meeting.close({ item: 1 }, 'voice', { kind: 'voice' }), /needs a decision/);
  await assert.rejects(r.ctx.meeting.close({ item: 9, decision: 'x' }, 'voice', { kind: 'voice' }), /no agenda item 9/);
  assert.equal(outcomeLine({ outcome: 'Just a line' }), 'Just a line');
});

test('deliverable: decisions, next steps with owners, artifacts made, open questions, time against plan; no spend', async () => {
  const r = room({ budget: 30 });
  r.start(); await r.ctx.agenda.setItem({ item: 1, status: 'now' });
  r.tick(12 * MIN);
  await r.ctx.meeting.close({ item: 1, decision: 'Solo founders', next_steps: [{ step: 'Draft the page', owner: 'Nic' }, { step: 'Ask three customers' }], next: true }, 'director', { kind: 'agent' });
  r.tick(5 * MIN);
  await r.ctx.meeting.deliverable({ reason: 'end', by: 'human' });
  const md = r.ctx.written.md;
  assert.equal(r.ctx.written.name, 'outcomes.md');
  assert.match(md, /^# Outcomes: Pricing room\n/);
  assert.match(md, /17 min of a 30 min budget\. Written when the room ended\./);
  assert.match(md, /## Decisions\n\n- \*\*1\. Who is it for\*\*: Solo founders _\(not confirmed\)_/);
  assert.match(md, /\| Draft the page \| Nic \| {2}\| 1\. Who is it for \|/);
  assert.match(md, /\| Ask three customers \| \*\*no owner\*\* \|/);
  assert.match(md, /## Artifacts made\n\n- pricing\.md, v3, Alpha\n/, 'only artifacts written in this session');
  assert.match(md, /- \*\*2\. Pricing: what to charge\*\*: not closed/);
  assert.match(md, /- Confirm the outcome of 1\. Who is it for/);
  assert.match(md, /- Who owns "Ask three customers"\?/);
  assert.match(md, /\| 1\. Who is it for \| 10 min \| 12 min \(over\) \| ✅ Done \|/);
  assert.match(md, /\| 2\. Pricing: what to charge \| 10 min \| 5 min \| ⚙️ Doing now \|/);
  assert.match(md, /\| \*\*Total\*\* \| 30 min \| 17 min \| \|/);
  assert.doesNotMatch(md, /\$|token|spend/i, 'spend lives in Telemetry and the usage report');
});

test('B58 talk, never point at the chat: answers up to 150 words speak whole; lists, tables, links and code are said as sentences', () => {
  // real lines from the 8, 9 and 10 Dec rooms (scripts/speech-shape.mjs): all spoken whole now, numbers and ordinals included
  assert.equal(speechShape("Got it, we'll stop here. I have your notes and I'll turn them into the next version. Thanks, Nic.").ok, true);
  assert.equal(speechShape('Messages are built and used, at about a third of all parent time. Reading a post in the feed is the biggest single use, at 19 to 22 percent.').ok, true);
  assert.equal(speechShape("Delos is almost ready to join. Two things need you. First, Claude on the House isn't signed in: SSH to delos, run claude, and log in once. Second, the agent token.").ok, true);
  assert.equal(speechShape('Q1 was 12, Q2 14, Q3 19, Q4 22, then 31 and 40 in the new year.').ok, true, 'numbers are spoken');
  // the line the old guard cut at 300 characters (10 Dec, B58): about 60 words, spoken whole
  const answer = "Here is what happened. Your Alpha session in the alpha referrals folder is the real Alpha, and it is building your deck right now. Earlier a background helper answered in its name and it was wrong. That's fixed: the room waits for the live session now. I've logged it for the iteration entry and the next test.";
  assert.deepEqual(speechShape(answer).reasons, []);
  assert.equal(speechShape(answer).spoken, answer);
  assert.deepEqual(speechShape('word '.repeat(200).trim() + '.').reasons, ['long'], 'past about 150 words');
  // a list: the chat keeps it, the room says it in sentences, never a pointer
  const list = speechShape('Three options:\n- Ship **now** with the waitlist\n- Wait for pricing\n- Run a pilot at https://example.com/pilot');
  assert.deepEqual(list.reasons, ['list', 'link']);
  assert.equal(list.spoken, 'Three options: Ship now with the waitlist. Wait for pricing. Run a pilot at example.com.');
  const table = speechShape('Time by area:\n| Area | Share |\n|---|---|\n| Home | 20.3% |\n| Posts | 17.5% |');
  assert.deepEqual(table.reasons, ['table']);
  assert.equal(table.spoken, 'Time by area: Home, 20.3%. Posts, 17.5%.');
  const code = speechShape('Here is the fix:\n```js\nconst x = load(1);\n```');
  assert.deepEqual(code.reasons, ['code']); assert.equal(code.spoken, 'Here is the fix.');
  assert.equal(speechShape('```\nconst x = 1;\n```').spoken, '', 'nothing speakable: the agent is asked for spoken');
  assert.equal(speechShape('The doc is at https://www.example.com/x.').spoken, 'The doc is at example.com.');
  assert.equal(speechShape('Done.\nSources:\n- 36.2%: usage.md').spoken, 'Done.', 'the Sources list is never spoken');
  const many = speechShape(Array.from({ length: 9 }, (_, i) => `- item ${i + 1}`).join('\n'));
  assert.match(many.spoken, /item 6\. And 3 more\.$/);
  for (const t of [list, table, code, many]) assert.doesNotMatch(t.spoken, /chat/i, 'never points at the chat');
});

test('voice tools: set_time_budget, close_item and write_outcomes are the host\'s only', () => {
  const ctx = { config: { participants: [{ id: 'voice', kind: 'voice', name: 'Conn', host: true }, { id: 'panel', kind: 'voice', name: 'P' }] } };
  const names = (id) => voiceTools(ctx, id).map((t) => t.name);
  for (const n of ['set_time_budget', 'close_item', 'write_outcomes']) { assert.ok(names('voice').includes(n), n); assert.ok(!names('panel').includes(n), `${n} is not a panel voice's`); }
});

// ---------- a real room ----------
let S; let BASE; let PORT; let LEASE = null;
async function req(method, p, { body, origin, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const doit = async (name, args = {}, { app = false, by } = {}) => { const r = await req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-meeting' }, { app: true, by: 'human' })).lease);
const tool = async (body) => (await req('POST', '/api/tool', { body, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } })).body.output;
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Who is it for\n2. Pricing\n3. Launch\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Meeting room', room: { ack: false }, meeting: { budget_min: 45 }, runtimes_allowed: ['claude-code'],
    participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }, { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'cedar' }] }));
  for (let i = 0; i < 10; i++) {
    PORT = 4620 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('room: the budget from config reaches status, the snapshot and the host\'s Right now; the voice changes it', async () => {
  const st = (await req('GET', '/api/status')).body;
  assert.equal(st.time.budget_min, 45); assert.match(st.time.line, /min left of 45/);
  assert.equal((await req('GET', '/api/config')).status, 200);
  const { instructions } = await doit('voice.instructions', {}, { app: true, by: 'human' });
  assert.match(instructions, /- Time: 45 min budget, \d\d:\d\d to \d\d:\d\d\./);
  const out = await tool({ name: 'set_time_budget', arguments: JSON.stringify({ add: 15 }), call_id: 'call_tb1' });
  assert.equal(out.budget_min, 60, JSON.stringify(out));
  assert.ok(events('TIME', (e) => /45 -> 60/.test(e.text)).length);
});

test('room: close_item from the voice moves the agenda, reads back, confirms; room.say speaks a long answer whole and a list as sentences', async () => {
  await doit('agenda.set_item', { item: 1, status: 'now' });
  // B246 (S17): the host records a decision only from his words, and confirms only on his yes
  S.ctx.lastHuman = { text: 'Solo founders first. I will draft the page.', at: Date.now() };
  const out = await tool({ name: 'close_item', arguments: JSON.stringify({ item: 1, decision: 'Solo founders first', next_steps: [{ step: 'Draft the page', owner: 'Nic' }], next: true }), call_id: 'call_ci1' });
  assert.match(out.read_back, /^Who is it for: Decision: Solo founders first\. Next: Draft the page \(Nic\)\. Right\?$/, JSON.stringify(out));
  assert.equal(S.ctx.agenda.list().find((x) => x.status === 'now').id, 2);
  S.ctx.lastHuman = { text: 'Yes, that works.', at: Date.now() };
  const ok = await tool({ name: 'close_item', arguments: JSON.stringify({ item: 1, confirmed: true }), call_id: 'call_ci2' });
  assert.equal(ok.confirmed, true);
  // B58: the director's 60-word answer is spoken whole (the old guard cut it at 300 characters)
  const long = 'Here is the plan for launch. We start with the waitlist in week one, then open the paid tier to the first fifty founders in week two, then press in week three. Each step has an owner in the doc. The risks are pricing pushback and support load, and both have a fallback written next to them. We review it all on Monday.';
  const r = await doit('room.say', { text: long });
  assert.equal(r.diverted, undefined, JSON.stringify(r));
  const voice = await until(() => events('VOICE', (e) => e.src === 'director' && e.text === long).at(-1));
  assert.ok(voice, 'said whole');
  // a list: the chat keeps it as written, the room says the agent's own sentences
  const md = 'Launch steps:\n- Waitlist, week one\n- Paid tier, week two\n- Press, week three';
  const spoken = 'Three steps: the waitlist in week one, the paid tier in week two, and press in week three.';
  const r2 = await doit('room.say', { text: md, spoken, replace: true });
  assert.deepEqual(r2.diverted, ['list']); assert.equal(r2.said, spoken);
  assert.ok(S.ctx.chatList().some((m) => m.who === 'director' && m.text === md), 'the list is in the chat as written');
  assert.ok(await until(() => events('VOICE', (e) => e.src === 'director' && e.text === spoken).at(-1)), 'its sentences are said');
  const short = await doit('room.say', { text: 'Pricing is next.', replace: true });
  assert.equal(short.diverted, undefined);
});

test('room: room.end writes outcomes.md and puts it on the stage', async () => {
  await doit('room.end_intent', {}, { app: true, by: 'human' });
  await doit('room.end', { summary: 'done' }, { app: true, by: 'human' });
  const md = fs.readFileSync(path.join(DIR, 'artifacts', 'outcomes.md'), 'utf8');
  assert.match(md, /^# Outcomes: Meeting room/);
  assert.match(md, /\*\*1\. Who is it for\*\*: Solo founders first\n/);
  assert.match(md, /\| Draft the page \| Nic \|/);
  assert.match(md, /- \*\*2\. Pricing\*\*: not closed/);
  assert.match(md, /of a 60 min budget\. Written when the room ended\./);
  assert.equal(S.ctx.view.get().stage.tab, 'outcomes.md');
});

test('the session clock counts this call: room.reopen resets it, the next join starts it again', async () => {
  const { startServer } = await import('../server/index.mjs');
  const fs2 = await import('node:fs'); const os2 = await import('node:os'); const path2 = await import('node:path');
  const dir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'clock-'));
  fs2.writeFileSync(path2.join(dir, 'config.json'), JSON.stringify({ schema: 1, title: 'Clock', participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }] }));
  let S;
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir, port: 4620 + i, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  try {
    await S.ctx.setState({ started_at: '2026-12-01T10:00:00.000Z', call_started_at: '2026-12-01T10:00:00.000Z' });
    assert.ok(S.ctx.meeting.status().elapsed_min > 60, 'the old call shows its age');
    await S.ctx.setState({ status: 'ended', ended: '2026-12-01T11:00:00.000Z' });
    const { reopenRoom } = await import('../server/reopen.mjs');
    await reopenRoom(S.ctx, 'human');
    assert.equal(S.ctx.state.call_started_at, undefined);
    await S.ctx.markStarted();
    assert.equal(S.ctx.state.started_at, '2026-12-01T10:00:00.000Z', 'the room keeps its first start');
    assert.ok(Date.now() - Date.parse(S.ctx.state.call_started_at) < 5000, 'this call starts now');
    assert.equal(S.ctx.room().started_at, S.ctx.state.call_started_at);
    assert.ok(S.ctx.meeting.status().elapsed_min < 1, 'the clock counts this call');
  } finally { await S.close(); }
});

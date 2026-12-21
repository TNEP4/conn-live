// S23 (21 Dec, the S22 test room 2026-12-21-s22-test): routing and the director, docs/backlog.md "S23".
// - B308: "Please all agents in that room analyze this screenshot" (11:30:36) reached Claude alone: an ask to every
//   agent is one task per agent, on the first ask.
// - B309: the director's private notes to Alpha and Codex (11:31:27-28) became tasks t7 and t8: a note is context.
// - B314: a screen request ("open up a web artifact of the con.live website", 11:37:15) advanced the agenda and asked
//   Alpha and Codex what the homepage should say, with his open-page words as theirs.
// - B315: conn.live's refusal said only "the room could not check where it leads"; Conn opened marvel.design and tried
//   marva.design for "marver.design" (Marver in the vocabulary).
// Words are Nic's own (transcript.md and events.jsonl of 2026-12-21-s22-test).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s23-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const { startServer } = await import('../server/index.mjs');
const { doAction, ACTIONS } = await import('../server/actions.mjs');
const { humanWords } = await import('../server/named-agents.mjs');
const { respellSite, unreachableWhy } = await import('../server/page-open.mjs');
const { agentFilter } = await import('../server/watch-filter.mjs');
const { spellingLine, instructionParts } = await import('../server/realtime.mjs');

const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

// the S22 test room's roster (config.json), voices given so each agent can hold the floor
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con', 'Khan', 'Kon'], role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', aliases: ['Alpha agent', 'the Alpha agent', 'Alfa'], attached: true, voice: 'en-gb-storyteller-2' },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', aliases: ['Codex agent', 'OpenAI', 'Astra'], voice: 'auto' },
];
const VOCAB = ['Alpha', 'Alfie', 'Codex', 'Conn', 'Marver', 'Claude', 'Odile'];

// Nic's exact words
const T1 = "Thank you. All right. Now I'm gonna try the... So this is what I see in the clock. I'm gonna share in the chat. You guys tell me if that's all right. Maybe all of you guys have a quick look and make some critique on the current clock dropdown."; // 11:30:29
const T2 = "Okay, all of you review it. It's now shared. Please all agents in that room analyze this screenshot."; // 11:30:36
const T3 = 'I asked explicitly all agents in the room to give feedback to the screenshot, so please Codex and Alpha also contribute.'; // 11:31:15
const CLOSE_AGENDA = 'Conn, can you please close the agenda?'; // 11:37:08
const OPEN_SITE = 'And then open up a web artifact of the con.live website.'; // 11:37:15
const MARVER = 'We, we, we actually learned from Claude what happened. Can you please calm down, open up the web page of marver.design.'; // 11:38:45
const ROSTER = () => ({ directorId: 'director', humanId: 'human', config: { participants: PEOPLE.map((p) => ({ ...p })) } });

// ---------- B308: an ask to every agent ----------
test('B308: "all of you", "all agents", "everyone" asking for something is a call to every agent; thanks, hearing checks and moves are not', () => {
  const ctx = ROSTER();
  for (const t of [T1, T2]) assert.deepEqual(F.everyAgentAsk(ctx, t), ['director', 'alpha', 'codex'], t);
  assert.deepEqual(F.everyAgentAsk(ctx, T3), ['alpha', 'codex'], 'the ones he names, when he names two');
  for (const t of ['What does everyone think?', 'Each of you, give me one line on the homepage.', 'Everybody, introduce yourselves.']) assert.ok(F.everyAgentAsk(ctx, t), t);
  for (const t of ['Thanks everyone.', 'Hi everyone.', 'Can you all hear me?', 'Okay everyone, let\'s move on.', "Don't all of you answer at once.", 'I like all of you.']) assert.equal(F.everyAgentAsk(ctx, t), null, t);
  assert.equal(F.everyAgentAsk(ctx, 'Conn, ask everyone what they think.'), null, 'asked to run it, the host does');
  // a paused agent is not asked
  ctx.config.participants.find((p) => p.id === 'codex').paused = true;
  assert.deepEqual(F.everyAgentAsk(ctx, T2), ['director', 'alpha']);
});

test('B308: a call to every agent never inherits the last addressee (11:30:29 went to Claude, who had been asked last)', () => {
  const ctx = ROSTER();
  ctx.humanTurns = [{ text: 'Claude, what do you see in the voice picker?', at: Date.now() - 20_000, to: 'director' }];
  assert.equal(F.inheritedAddressee(ctx), 'director');
  assert.equal(F.recentAddressee(ctx, T1), null);
  assert.equal(F.recentAddressee(ctx, T2), null);
  assert.equal(F.recentAddressee(ctx, 'And the colours too.'), 'director', 'an unnamed remark still goes on with Claude');
});

// ---------- the room (a real server) ----------
let S;
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const pushes = [];
let LEASE = null; let item = 0;
const act = (name, args = {}, call = {}) => doAction(S.ctx, name, args, call);
const rt = async (evs) => {
  const r = await fetch(`http://127.0.0.1:${S.port ?? S.ctx.port}/api/rt`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, Origin: `http://127.0.0.1:${S.port ?? S.ctx.port}`, 'x-conn-lease': LEASE }, body: JSON.stringify({ events: evs }) });
  assert.equal(r.status, 200, await r.text());
};
/** One spoken turn of his, as the app reports it: its speech, then its transcript */
const turnSaid = (text) => { const id = `s23_${++item}`; return rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]); };
const open = (to) => S.ctx.tasks.list({ open: true }).filter((t) => !to || t.to === to);
const calm = async () => {
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0, lastHuman: null });
  S.ctx.owed?.clear(); S.ctx.addressedAt?.clear(); S.ctx.turns?.starts?.clear?.();
  pushes.length = 0;
};

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'Purpose: try the room on the latest version (S22).');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Warm-up: everyone says hello, one line each (3 min)\n2. Try the room status (6 min)\n3. Muted and Done (3 min)\n4. Real work: what should the conn.live homepage say? Alpha and Codex each pitch one line (10 min)\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S23 routing', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'], meeting: { agenda_follow: false }, transcription: { vocab: VOCAB }, participants: PEOPLE }));
  for (let i = 0; i < 12 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5330 + i, quiet: true, tailnet: false }); S.port = 5330 + i; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await S.ctx.markStarted();
  LEASE = (await act('room.take_control', { tab: 'tab-s23' }, { channel: 'app', by: 'human' })).lease;
  await act('director.ping', { watch: true }, { channel: 'cli' }); // the director follows the room
  await act('director.ping', { watch: true }, { channel: 'cli', by: 'alpha' }); // Alpha's live session is attached
  Object.assign(S.ctx, { clipWaitMs: 4000, holdingMs: 60_000, firstLineMs: 60_000, paintMs: 0 });
  S.ctx.bus.tap((type, p) => { if (type === 'floor') pushes.push({ type, ...p }); });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B308 (11:30:29 to 11:31:15, replayed): the first call to every agent is one task each, Claude\'s included; the host is told it is not its turn', async () => {
  await calm();
  // Claude was the last addressee, 30 s before (on the call: "@Claude group on voice selector", 11:29:40)
  S.ctx.humanTurns = [{ text: 'Claude, what do you think of the voice picker?', at: Date.now() - 30_000, to: 'director' }];
  await turnSaid(T1);
  const made = await until(() => (open().length >= 3 ? open() : null));
  assert.deepEqual(made.map((t) => t.to).sort(), ['alpha', 'codex', 'director']);
  assert.ok(made.every((t) => t.from === 'human' && t.ask === T1 && t.said?.[0] === T1), 'each is his own ask, in his words');
  assert.ok(!events('STEER', (e) => e.data?.addressee === 'director' && e.data?.auto && Date.now() - Date.parse(e.ts) < 3000).length, 'no hand-off to Claude alone');
  assert.ok(pushes.some((p) => p.kind === 'not_yours'), 'the host stays out of it');
  assert.ok(events('ROUTE', (e) => e.data?.fanout).length, 'the feed says so');
  // his second, more insistent call goes on with the same asks (it joins them): still one open task each
  const ids = new Set(made.map((t) => t.id));
  await turnSaid(T2);
  await sleep(150);
  const since = S.ctx.tasks.list({ all: true }).filter((t) => !ids.has(t.id) && Date.now() - Date.parse(t.created) < 3000);
  assert.deepEqual(since.map((t) => t.to), [], 'no second set (a job already done keeps its answer)');
  for (const id of ['director', 'alpha']) assert.equal(open(id).length, 1, id);
});

test('B308: the second call alone (11:30:36) asks all three; one agent\'s answer never closes the others\'', async () => {
  await calm();
  await turnSaid(T2);
  const made = await until(() => (open().length >= 3 ? open() : null));
  assert.deepEqual(made.map((t) => t.to).sort(), ['alpha', 'codex', 'director']);
  const director = made.find((t) => t.to === 'director');
  await act('task.accept', { id: director.id }, { channel: 'cli' });
  await act('task.deliver', { id: director.id, summary: 'Three things: the time line wraps, the budget buttons wrap, the Recording switch vanishes in dark mode.' }, { channel: 'cli' });
  assert.ok(open('alpha').length === 1, 'Alpha still owes its own answer');
  assert.ok(S.ctx.tasks.get(made.find((t) => t.to === 'codex').id), 'Codex too');
  assert.ok(F.humanAsked(S.ctx, 'alpha') && F.humanAsked(S.ctx, 'codex'), 'both are still waited for');
});

test('B308: typed, "all of you, review the clock dropdown" is one task per agent too', async () => {
  await calm();
  await act('room.chat', { text: 'All of you, please review the clock dropdown.' }, { channel: 'app', by: 'human' });
  const made = await until(() => (open().length >= 3 ? open() : null));
  assert.deepEqual(made.map((t) => t.to).sort(), ['alpha', 'codex', 'director']);
});

// ---------- B309: a private note is context ----------
test('B309 (11:31:27-28): the director\'s private note makes no task, no job and no busy state; the agent reads it (live) or gets it with its next ask (job)', async () => {
  await calm();
  const tasks0 = S.ctx.tasks.list().length; const jobs0 = S.ctx.jobs.list().length;
  const a = await act('room.chat', { text: 'GECKO Claude covered the wrap and the budget row: add only what it missed.', to: ['alpha'] }, { channel: 'cli' });
  const c = await act('room.chat', { text: 'OTTER keep to the add-time versus set-budget point.', to: ['codex'] }, { channel: 'cli' });
  assert.equal(a.task, null); assert.equal(c.task, null);
  await sleep(100);
  assert.equal(S.ctx.tasks.list().length, tasks0, 'no task'); assert.equal(S.ctx.jobs.list().length, jobs0, 'no job');
  assert.equal(open('alpha').length, 0, 'Alpha is not busy');
  assert.ok(!events('TASK', (e) => /Answering privately/.test(e.text) && Date.now() - Date.parse(e.ts) < 2000).length);
  // its watch says a note waits, never its words; another agent's watch says nothing
  const note = events('NOTE', (e) => e.data?.to === 'alpha').at(-1);
  assert.ok(note); assert.doesNotMatch(JSON.stringify(note), /GECKO/);
  assert.equal(agentFilter({ me: 'alpha', participants: PEOPLE })(note), true);
  assert.equal(agentFilter({ me: 'codex', participants: PEOPLE })(note), false);
  assert.ok(!S.ctx.bus.recent.some((e) => /GECKO|OTTER/.test(JSON.stringify(e))), 'the words stay off the feed');
  const read = await act('note.read', {}, { channel: 'cli', by: 'alpha' });
  assert.match(read.notes[0].text, /GECKO/); assert.match(read.note, /not a task/);
  // Codex's next job carries its note
  const t = (await act('task.create', { to: 'codex', ask: 'One line on the budget row.' }, { channel: 'cli' })).task;
  const owner = await until(() => String(S.ctx.tasks.get(t.id)?.owner || '').startsWith('job:') && S.ctx.tasks.get(t.id).owner);
  assert.match(S.ctx.jobs.get(owner.slice(4)).spec.prompt, /OTTER keep to the add-time/);
  // the director can still give work explicitly
  assert.ok(t.id && S.ctx.tasks.get(t.id).from === 'director');
  assert.match(src('skill/agent/SKILL.md'), /note\.read/);
  // (S23 review P1: reading takes the notes, so it is no readonly action; its result is still never logged)
  assert.ok(!ACTIONS.find((x) => x.name === 'note.read').readonly && ACTIONS.find((x) => x.name === 'note.read').redact === true, 'reading a note is never logged with its words');
});

// ---------- B314: a screen request is only that ----------
test('B314: a screen request names no agent and moves no agenda item', () => {
  const ctx = ROSTER();
  for (const t of [OPEN_SITE, CLOSE_AGENDA, MARVER, 'Pull up the whiteboard.', 'Open stripe.com please.']) assert.equal(F.screenOnly(ctx, t), true, t);
  for (const t of ['Open the board and let\'s move on to item 4.', 'Alpha, open the page.', 'What should the homepage say?', 'Close the agenda. Codex, what do you think?', T2]) assert.equal(F.screenOnly(ctx, t), false, t);
});

test('B314 (11:37:15 to 11:37:20, replayed): after a screen request the host can neither move the agenda nor ask an agent; his words are never another ask\'s', async () => {
  await calm();
  await act('agenda.set_item', { item: 3, status: 'now' }, { channel: 'cli' });
  const VOICE = { channel: 'voice', by: 'voice' };
  await turnSaid(CLOSE_AGENDA);
  await turnSaid(OPEN_SITE);
  const tasks0 = S.ctx.tasks.list().length;
  const close = await act('agenda.close', { item: 3, decision: 'Add a one-second loading state when unmuting', next: true, confirmed: true }, { ...VOICE, tool: 'close_item' });
  assert.equal(close.refused, true); assert.match(close.note, /asked for a change on screen/);
  const start = await act('agenda.set_item', { item: 4, status: 'now' }, { ...VOICE, tool: 'set_agenda_item' });
  assert.equal(start.refused, true);
  assert.equal(S.ctx.agenda.list().find((x) => x.id === 3).status, 'now', 'item 3 is still the one on');
  assert.equal((await act('agenda.add_item', { text: 'Homepage pitch' }, VOICE)).refused, true);
  for (const agent of ['alpha', 'codex']) {
    const r = await act('agent.ask', { agent, question: 'What should the conn.live homepage say?' }, { ...VOICE, tool: 'ask_agent' });
    assert.equal(r.refused, true, agent); assert.match(r.note, /never goes to an agent/);
  }
  assert.equal(S.ctx.tasks.list().length, tasks0, 'no ask was made');
  assert.ok(events('STEER', (e) => e.data?.screen_only).length >= 4, 'each refusal is on the record');
  // his words are not the words behind an ask about something else
  assert.equal(humanWords(S.ctx, 'What should the conn.live homepage say?'), null);
  // the director still acts; and once he moves on, so does the host
  await turnSaid("Let's move to item 4 now.");
  const ok = await act('agenda.set_item', { item: 4, status: 'now' }, { ...VOICE, tool: 'set_agenda_item' });
  assert.notEqual(ok.refused, true);
  assert.match(ACTIONS.find((x) => x.name === 'page.open').voice[0].description, /never move the agenda or ask an agent because of a page/);
});

// ---------- B315: web pages ----------
test('B315 (a): conn.live redirects to www.conn.live, whose TLS fails: the refusal says so in plain words, and the link stays in the chat', async () => {
  await calm();
  const tls = Object.assign(new Error('Client network socket disconnected before secure TLS connection was established'), { code: 'ECONNRESET', at: 'https://www.conn.live/', hops: 1 });
  assert.equal(unreachableWhy('https://conn.live/', tls), "its address redirects to www.conn.live, which doesn't answer securely");
  assert.equal(unreachableWhy('https://conn.live/', { ...tls, message: tls.message, code: tls.code, at: 'https://conn.live/', hops: 0 }), "it doesn't answer securely");
  assert.equal(unreachableWhy('https://a.example/', Object.assign(new Error('timed out'), { at: 'https://b.example/', hops: 2 })), 'its address redirects to b.example, which did not answer in time');
  assert.equal(unreachableWhy('https://a.example/', Object.assign(new Error('more than 3 redirects'), { loop: true })), 'its address redirects too many times');
  // through page.open, the real chain error (safe-fetch marks where it broke)
  S.ctx.linkLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  S.ctx.probeFetch = async () => { throw tls; };
  const chat = []; const post = S.ctx.chatPost; S.ctx.chatPost = (m, o) => { const out = post(m, o); chat.push(out); return out; };
  try {
    S.ctx.lastHuman = { text: OPEN_SITE, at: Date.now() };
    await assert.rejects(act('page.open', { url: 'https://conn.live', reason: 'Opening conn.live' }, { channel: 'voice', by: 'voice', tool: 'open_page' }), /redirects to www\.conn\.live, which doesn't answer securely/);
    assert.ok(chat.some((m) => /\[conn\.live\]\(https:\/\/conn\.live\/\)/.test(m.text) && /www\.conn\.live, which doesn't answer securely/.test(m.text)), 'the link, with why');
    assert.ok(events('PAGE', (e) => /doesn't answer securely/.test(e.text)).length);
  } finally { S.ctx.chatPost = post; S.ctx.probeFetch = null; S.ctx.linkLookup = null; }
  // safe-fetch marks the hop where a chain broke
  assert.match(src('server/safe-fetch.mjs'), /Object\.assign\(e, \{ at: url\.href, hops: n \}\)/);
});

test('B315 (b): an address the host heard is spelled as the room spells its names (marvel.design, marva.design: marver.design)', async () => {
  assert.deepEqual(respellSite('https://marvel.design/', { vocab: VOCAB, said: MARVER }), { url: 'https://marver.design/', from: 'marvel.design', to: 'marver.design', by: 'transcript' });
  assert.equal(respellSite('https://marva.design/', { vocab: VOCAB, said: 'Not marvel, marver.' }).to, 'marver.design');
  assert.equal(respellSite('https://marvel.design/', { vocab: VOCAB, said: 'open marvel.design' }), null, 'his own words spell it so');
  assert.equal(respellSite('https://conn.live/', { vocab: VOCAB, said: OPEN_SITE }), null, 'already the room\'s spelling');
  assert.equal(respellSite('https://con.live/', { vocab: VOCAB, said: '' }).to, 'conn.live');
  for (const u of ['https://band.ai/', 'https://stripe.com/', 'https://example.org/']) assert.equal(respellSite(u, { vocab: VOCAB, said: '' }), null, u);
  // the transcript's spelling, when no name of the room's is near
  assert.equal(respellSite('https://lumena.io/', { vocab: VOCAB, said: 'open up lumina.io' }).to, 'lumina.io');
  // through page.open: Gemini's audio said marvel, his transcript marver
  await calm();
  S.ctx.linkLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  S.ctx.probeFetch = async () => ({ headers: new Headers() });
  try {
    S.ctx.lastHuman = { text: MARVER, at: Date.now() };
    const r = await act('page.open', { url: 'https://marvel.design', reason: 'Opening marvel.design website' }, { channel: 'voice', by: 'voice', tool: 'open_page' });
    assert.equal(r.url, 'https://marver.design/'); assert.deepEqual([r.respelled.from, r.respelled.to], ['marvel.design', 'marver.design']);
    assert.match(r.note, /own words spell it marver\.design, and marver\.design is on screen\. Ask him/); // (S23 review: a confirmation, asked for aloud)
    assert.ok(!S.ctx.artifacts.list().some((a) => /marvel/.test(a.url || '')), 'no marvel.design tab');
    // the human's own open is his as typed
    const h = await act('page.open', { url: 'marvel.design' }, { channel: 'app', by: 'human' });
    assert.equal(h.url, 'https://marvel.design/');
  } finally { S.ctx.probeFetch = null; S.ctx.linkLookup = null; }
  // the host's instructions carry the room's spelling
  assert.equal(spellingLine(S.ctx), 'Spelling: besides the names above, words spoken here are written Alfie, Marver, Odile. A web address made from a name is spelled the same, never as a word that sounds like it.');
  const parts = await instructionParts(S.ctx, PEOPLE[1]);
  assert.match(parts.find((p) => p.name === 'room').text, /Spelling: .*Marver/);
  assert.match(parts.find((p) => p.name === 'participants').text, /- Alpha \(id alpha\)/, 'the names themselves are spelled under # Participants');
  assert.equal(spellingLine({ config: { participants: PEOPLE, transcription: { vocab: ['Conn', 'Claude'] } } }), '', 'nothing more to say: no line');
});

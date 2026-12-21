// S23 review-fix round (server): the review of the S23 routing work, findings 1-14 of the server's part.
// P1: (1) fan-out false positives, (2) note.read across sessions, (3) notes leaking to a replacement agent, (4) a respelled
// address going to the wrong domain with its query. P2: (5) screen requests inheriting the last addressee, (6) spoken
// fan-out under an agent's ordinary floor, (7) group asks dropped or narrowed, (8) screen-guard bypasses, (9) agenda
// moves racing the transcript, (10) explicit agenda changes refused, (11) notes to remote agents, (12) respelled pages
// confirmed aloud. P3: (13) DNS failures read as TLS, (14) the room status promising points while recording.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s23fix-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const { startServer } = await import('../server/index.mjs');
const { doAction, ACTIONS, confirmRespelled } = await import('../server/actions.mjs');
const { respellSite, unreachableWhy, sitesSaid } = await import('../server/page-open.mjs');
const RM = await import('../server/room-mode.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(10); } }

const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con', 'Khan', 'Kon'], role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director', runtime: 'claude-code', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', aliases: ['Alpha agent', 'Alfa'], attached: true, voice: 'en-gb-storyteller-2' },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', aliases: ['Codex agent'], voice: 'auto' },
];
const VOCAB = ['Alpha', 'Codex', 'Conn', 'Marver', 'Claude', 'Lumens'];
const ROSTER = () => ({ directorId: 'director', humanId: 'human', config: { participants: PEOPLE.map((p) => ({ ...p })) } });
const ALL3 = ['alpha', 'codex', 'director'];
const B308 = "Okay, all of you review it. It's now shared. Please all agents in that room analyze this screenshot.";

// ---------- (1), (7): who a group ask reaches ----------
test('S23 fix (1): a group named as the object of an ask, or thanked, is not called; an ask to one agent stays its own', () => {
  const ctx = ROSTER();
  for (const t of ['Alpha, can you tell everyone what changed?', 'Thanks everyone for the review', 'Thanks everyone for the review.', 'Codex, please send everyone the link.', 'I want to thank all of you for the help.', 'Everyone loves the new clock.']) {
    assert.equal(F.groupAsks(t), false, t); assert.equal(F.everyAgentAsk(ctx, t), null, t);
  }
});

test('S23 fix (7): a group-directed imperative reaches every agent; only an explicit subset address narrows it', () => {
  const ctx = ROSTER();
  const sorted = (x) => [...(x || [])].sort();
  for (const t of ['All agents, please test this', 'All agents, please test this.', 'Everyone, compare Claude and Codex', 'All of you, check the pricing page.', 'Each of you, try the new clock.', 'Review this, everyone.', 'Could all of you test the unmute button?', 'I want all of you to test this.']) assert.deepEqual(sorted(F.everyAgentAsk(ctx, t)), ALL3, t);
  // an explicit subset, addressed: those alone
  assert.deepEqual(F.everyAgentAsk(ctx, 'I asked explicitly all agents in the room to give feedback to the screenshot, so please Codex and Alpha also contribute.'), ['alpha', 'codex']);
  assert.deepEqual(F.everyAgentAsk(ctx, 'All agents, please review this. Alpha, Codex, you first.'), ['alpha', 'codex']);
  // a name the ask is about never narrows it
  assert.deepEqual(sorted(F.everyAgentAsk(ctx, 'Everyone, what do you make of Alpha and Codex\'s drafts?')), ALL3);
});

// ---------- (5), (10): screen requests and the room's status are the host's ----------
test('S23 fix (5): after speaking to Alpha, a page, the clock and a room-status question are the host\'s, not inherited', () => {
  const ctx = ROSTER();
  ctx.humanTurns = [{ text: 'Alpha, what do you think of the clock?', at: Date.now() - 10_000, to: 'alpha' }];
  for (const t of ['Please open stripe.com', 'Open the clock popup', 'Are we recording?', 'What\'s the floor right now?', 'Pull up conn.live please.']) assert.equal(F.recentAddressee(ctx, t), null, t);
  assert.equal(F.recentAddressee(ctx, 'And the colours too?'), 'alpha', 'an unnamed follow-up still goes on with Alpha');
  assert.equal(F.recentAddressee(ctx, 'Could you show me the page you wrote?'), 'alpha', 'an agent\'s own page is no website');
});

test('S23 fix (10): screen-only is judged clause by clause; an explicit agenda change, or another ask, is more than the screen', () => {
  const ctx = ROSTER();
  for (const t of ['Show the agenda and add a new item for pricing', 'Show the agenda and add pricing to the agenda.', 'Open stripe.com and tell me what they charge.', 'Open the board and remove item 2.', 'Show me a diagram of the flow on the board.']) assert.equal(F.screenOnly(ctx, t), false, t);
  for (const t of ['Open the clock popup.', 'Open the board and the chat.', 'Please open stripe.com', 'Can you please calm down, open up the web page of marver.design.']) assert.equal(F.screenOnly(ctx, t), true, t);
});

// ---------- (4), (13): addresses ----------
test('S23 fix (4): the latest address he spelled wins; the vocabulary only when he spelled none; no query to a changed origin', () => {
  // the review's case: Lumens in the vocabulary, lumina.io in his words, lumena.io from the host
  assert.deepEqual(respellSite('https://lumena.io/invite?code=example', { vocab: VOCAB, said: 'Please open lumina.io for me.' }),
    { url: 'https://lumina.io/invite', from: 'lumena.io', to: 'lumina.io', by: 'transcript' });
  // the latest he said, of two
  assert.equal(respellSite('https://lumena.io/', { vocab: VOCAB, said: 'Not lumen.io. Open lumina.io.' }).to, 'lumina.io');
  // he spelled addresses, none like the host's: nothing guessed
  assert.equal(respellSite('https://lumena.io/', { vocab: VOCAB, said: 'Open stripe.com' }), null);
  // he spelled none: the vocabulary, and no query, fragment or token-like path goes with it
  assert.equal(respellSite('https://lumena.io/', { vocab: VOCAB, said: 'open the lumena site' }), null, 'his own words spell it so');
  const w = respellSite('https://lumena.io/invite/a1b2c3?code=example#x', { vocab: VOCAB, said: 'open it' });
  assert.deepEqual([w.url, w.by], ['https://lumens.io/', 'vocab']);
  assert.equal(respellSite('https://marvel.design/docs?ref=1', { vocab: VOCAB, said: 'open up marver.design' }).url, 'https://marver.design/docs');
  // the host spelled it as the room does: a transcript's near miss never undoes that (conn.live, heard "con.live")
  assert.equal(respellSite('https://conn.live/', { vocab: VOCAB, said: 'open up a web artifact of the con.live website.' }), null);
  assert.deepEqual(sitesSaid('Open www.Lumina.io, then marver.design and v1.2'), ['lumina.io', 'marver.design']);
});

test('S23 fix (13): a structured error code is read before the words, and a hostname is never a word', () => {
  assert.equal(unreachableWhy('https://a.example/', Object.assign(new Error('could not resolve secure.example: ENOTFOUND'), { at: 'https://secure.example/', hops: 1 })), 'its address redirects to secure.example, which has no address on the internet');
  assert.equal(unreachableWhy('https://secure.example/', Object.assign(new Error('getaddrinfo ENOTFOUND secure.example'), { code: 'ENOTFOUND' })), 'it has no address on the internet');
  assert.equal(unreachableWhy('https://tls.example/', Object.assign(new Error('fetch failed'), { cause: { code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'Hostname/IP does not match certificate\'s altnames' } })), "it doesn't answer securely");
  assert.equal(unreachableWhy('https://x.example/', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })), 'it refuses the connection');
  assert.equal(unreachableWhy('https://ssl.example/', Object.assign(new Error('socket hang up at ssl.example'), { code: 'ECONNRESET' })), 'it cut the connection');
});

// ---------- (14) ----------
test('S23 fix (14): while recording, the room\'s status never promises the agents\' points', () => {
  const ctx = (floor, recording) => ({ state: { floor, recording }, meeting: { status: () => ({ line: '27 min left' }) } });
  assert.equal(RM.statusLine(ctx('panel', true)), 'panel floor (the agents wait until recording stops), recording (nothing interrupts the presenter); 27 min left');
  assert.doesNotMatch(RM.roomLine(ctx('working', true)), /open session|points/);
  assert.match(RM.statusLine(ctx('panel', false)), /panel floor \(agents' points at the pauses\), not recording/);
  assert.match(RM.roomLine(ctx('presentation', true)), /presentation floor \(the presenter alone\), recording/);
});

// ---------- (12): the confirmation's wording ----------
test('S23 fix (12): a corrected address asks him to confirm, worded from what happened to the tab', () => {
  const said = []; const ctx = { names: { human: 'Nic' }, bus: { emit: () => {} }, inject: (item, respond) => said.push({ item, respond }), sysItem: (t) => t };
  const r = { from: 'marvel.design', to: 'marver.design', by: 'transcript' };
  const call = { kind: 'voice', by: 'voice' };
  const on = confirmRespelled(ctx, call, r, { applied: true, framable: true });
  assert.equal(on.confirm, true); assert.match(on.note, /marver\.design is on screen\. Ask him in one short line whether marver\.design is the site he meant/);
  assert.equal(said.length, 1, 'the app answers a working view change with no line: the host is told to say it'); assert.match(said[0].item, /^\[PAGE\] /); assert.notEqual(said[0].respond, 'no');
  const prop = confirmRespelled(ctx, call, r, { applied: false });
  assert.match(prop.note, /ready as a tab, not on screen yet/); assert.doesNotMatch(prop.note, /is on screen/);
  const err = confirmRespelled(ctx, call, r, { applied: false, view_error: 'the stage is locked' });
  assert.match(err.note, /not on screen \(the stage is locked\)/);
  const unframed = confirmRespelled(ctx, call, r, { applied: true, framable: false, note: 'marver.design does not allow being shown inside the room.' });
  assert.match(unframed.note, /^marver\.design does not allow .* Open in browser .* Ask him/);
  assert.equal(said.length, 1, 'a result the app already answers aloud is said once, from its note');
});

// ---------- the room (a real server) ----------
let S;
let LEASE = null; let item = 0;
const act = (name, args = {}, call = {}) => doAction(S.ctx, name, args, call);
const VOICE = { channel: 'voice', by: 'voice' };
const rt = async (evs) => {
  const r = await fetch(`http://127.0.0.1:${S.port}/api/rt`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, Origin: `http://127.0.0.1:${S.port}`, 'x-conn-lease': LEASE }, body: JSON.stringify({ events: evs }) });
  assert.equal(r.status, 200, await r.text());
};
const turnSaid = (text) => { const id = `fx_${++item}`; return rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }, { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text, usage: { type: 'duration', seconds: 2 } }]); };
const open = (to) => S.ctx.tasks.list({ open: true }).filter((t) => !to || t.to === to);
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const calm = async () => {
  for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human').catch(() => {});
  if (S.ctx.floor) F.releaseFloor(S.ctx, 'test');
  Object.assign(S.ctx, { floor: null, floorRequests: [], humanTurns: [], dropReply: null, humanTalkingAt: 0, namedTurn: null, steeredFrom: 0, lastHuman: null });
  S.ctx.owed?.clear(); S.ctx.addressedAt?.clear(); S.ctx.turns?.starts?.clear?.();
  if (S.ctx.turns) S.ctx.turns.speechStoppedAt = 0;
};

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'Purpose: the S23 review fixes.');
  fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Warm-up (3 min)\n2. The clock (6 min)\n3. The homepage (10 min)\n');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'S23 fixes', room: { ack: false }, runtimes_allowed: ['claude-code', 'codex'], meeting: { agenda_follow: false }, transcription: { vocab: VOCAB }, participants: PEOPLE }));
  for (let i = 0; i < 12 && !S; i++) { try { S = await startServer({ dir: DIR, port: 5350 + i, quiet: true, tailnet: false }); S.port = 5350 + i; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await S.ctx.markStarted();
  LEASE = (await act('room.take_control', { tab: 'tab-s23fix' }, { channel: 'app', by: 'human' })).lease;
  await act('director.ping', { watch: true }, { channel: 'cli' });
  await act('director.ping', { watch: true }, { channel: 'cli', by: 'alpha' });
  Object.assign(S.ctx, { clipWaitMs: 4000, holdingMs: 60_000, firstLineMs: 60_000, paintMs: 0 });
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('S23 fix (1) through room.chat: "tell everyone" asks Alpha alone; "thanks everyone for the review" asks nobody', async () => {
  await calm();
  await act('room.chat', { text: 'Thanks everyone for the review' }, { channel: 'app', by: 'human' });
  await sleep(150);
  assert.equal(open().length, 0, 'no task');
  assert.ok(!events('ROUTE', (e) => e.data?.fanout && Date.now() - Date.parse(e.ts) < 1000).length);
  await act('room.chat', { text: 'Alpha, can you tell everyone what changed?' }, { channel: 'app', by: 'human' });
  await until(() => open('alpha').length === 1);
  await sleep(100);
  assert.deepEqual(open().map((t) => t.to), ['alpha'], 'Alpha\'s ask, nobody else\'s');
});

test('S23 fix (7) through room.chat: "All agents, please test this" and "Everyone, compare Claude and Codex" reach all three', async () => {
  for (const text of ['All agents, please test this', 'Everyone, compare Claude and Codex']) {
    await calm();
    await act('room.chat', { text }, { channel: 'app', by: 'human' });
    const made = await until(() => (open().length >= 3 ? open() : null));
    assert.deepEqual(made.map((t) => t.to).sort(), ALL3, text);
  }
});

test('S23 fix (6): spoken, the B308 request fans out while Alpha holds an ordinary floor; the floor stays Alpha\'s', async () => {
  await calm();
  assert.ok(F.giveFloor(S.ctx, 'alpha', { by: 'voice', why: 'Nic asked Alpha' }));
  assert.equal(S.ctx.floor?.to, 'alpha'); assert.ok(!S.ctx.floor.auto);
  await turnSaid(B308);
  const made = await until(() => (open().length >= 3 ? open() : null));
  assert.deepEqual(made.map((t) => t.to).sort(), ALL3);
  assert.equal(S.ctx.floor?.to, 'alpha', 'nobody cuts in: each answer waits for the floor');
  F.releaseFloor(S.ctx, 'test');
});

test('S23 fix (2): note.read takes notes away, so a call stamped for another session is refused and the notes stay', async () => {
  await calm();
  await act('room.chat', { text: 'HERON keep it short.', to: ['alpha'] }, { channel: 'cli' });
  assert.ok(S.ctx.session);
  await assert.rejects(act('note.read', {}, { channel: 'cli', by: 'alpha', session: 'another-room-session' }), (e) => e.status === 409);
  const read = await act('note.read', {}, { channel: 'cli', by: 'alpha', session: S.ctx.session });
  assert.match(read.notes[0]?.text || '', /HERON/, 'this room\'s session still reads it');
  // its words are never on the feed
  assert.ok(!S.ctx.bus.recent.some((e) => /HERON/.test(JSON.stringify(e))));
  assert.ok(events('ACTION', (e) => e.data?.action === 'note.read' && e.data?.ok && e.data?.result === '(not logged)').length);
});

test('S23 fix (3): an agent removed with a note unread takes it with it; a new agent under its id reads nothing', async () => {
  await calm();
  await act('agent.add', { id: 'scout', name: 'Scout', runtime: 'codex' }, { channel: 'app', by: 'human' });
  await act('room.chat', { text: 'OSPREY the budget is secret.', to: ['scout'] }, { channel: 'cli' });
  await act('agent.remove', { id: 'scout' }, { channel: 'app', by: 'human' });
  await act('agent.add', { id: 'scout', name: 'Ranger', runtime: 'codex' }, { channel: 'app', by: 'human' });
  const read = await act('note.read', {}, { channel: 'cli', by: 'scout' });
  assert.deepEqual(read.notes, []);
  // and a note left between two adds is still the new agent's own
  await act('room.chat', { text: 'KESTREL hello.', to: ['scout'] }, { channel: 'cli' });
  assert.match((await act('note.read', {}, { channel: 'cli', by: 'scout' })).notes[0].text, /KESTREL/);
  await act('agent.remove', { id: 'scout' }, { channel: 'app', by: 'human' });
});

test('S23 fix (8): after a screen request, ask_director, an untargeted handoff and hand_floor are refused like an ask to a named agent', async () => {
  await calm();
  await turnSaid('Open conn.live.');
  const tasks0 = S.ctx.tasks.list().length;
  const dir = await act('agent.ask', { question: 'What should the homepage say?' }, { ...VOICE, tool: 'ask_director' });
  assert.equal(dir.refused, true); assert.match(dir.note, /never goes to an agent/);
  const plain = await act('task.create', { ask: 'Draft the homepage line.' }, { ...VOICE, tool: 'handoff' });
  assert.equal(plain.refused, true);
  const floor = await act('floor.hand', { to: 'alpha', why: 'the homepage' }, { ...VOICE, tool: 'hand_floor' });
  assert.equal(floor.refused, true); assert.match(floor.note, /hands the floor to an agent/);
  assert.equal(S.ctx.floor, null, 'nobody holds the floor');
  assert.equal(S.ctx.tasks.list().length, tasks0, 'no task made');
  // the director acting on its own, and the human, are never guarded
  const own = await act('task.create', { to: 'codex', ask: 'One line on the homepage.' }, { channel: 'cli' });
  assert.ok(own.task?.id);
});

test('S23 fix (9): an agenda move made before the screen request\'s transcript waits for it, then is refused', async () => {
  await calm();
  await act('agenda.set_item', { item: 1, status: 'now' }, { channel: 'cli' });
  await turnSaid('Let\'s talk about the warm-up.');
  const id = `fx_${++item}`;
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: id }, { type: 'input_audio_buffer.speech_stopped', item_id: id }]);
  // Gemini moves the agenda before the transcript lands
  const moving = act('agenda.set_item', { item: 2, status: 'now' }, { ...VOICE, tool: 'set_agenda_item' });
  await sleep(250);
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: 'Open the clock popup.', usage: { type: 'duration', seconds: 1 } }]);
  const r = await moving;
  assert.equal(r.refused, true); assert.equal(r.screen_only, true);
  assert.equal(S.ctx.agenda.list().find((x) => x.id === 1).status, 'now', 'item 1 is still the one on');
});

test('S23 fix (10): "Show the agenda and add a new item for pricing" adds the item', async () => {
  await calm();
  await turnSaid('Show the agenda and add a new item for pricing');
  const r = await act('agenda.add_item', { text: 'Pricing' }, { ...VOICE, tool: 'add_agenda_item' });
  assert.notEqual(r.refused, true);
  assert.ok(S.ctx.agenda.list().some((x) => /pricing/i.test(x.title || x.text)));
});

test('S23 fix (12): a respelled page that opened is confirmed aloud (the host is told to say it), never left to a quiet tool', async () => {
  await calm();
  S.ctx.linkLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  S.ctx.probeFetch = async () => ({ headers: new Headers() });
  const told = []; const inject = S.ctx.inject;
  S.ctx.inject = (it, respond, o) => { told.push({ it, respond }); return inject(it, respond, o); };
  try {
    S.ctx.lastHuman = { text: 'Please open lumina.io for me.', at: Date.now() };
    const r = await act('page.open', { url: 'https://lumena.io/invite?code=example' }, { ...VOICE, tool: 'open_page' });
    assert.equal(r.url, 'https://lumina.io/invite'); assert.equal(r.confirm, true);
    assert.ok(!S.ctx.artifacts.list().some((a) => /lumena|code=example/.test(a.url || '')), 'nothing went to the host\'s guess, no query carried');
    assert.ok(told.some((x) => /\[PAGE\].*lumina\.io.*is the site he meant/.test(JSON.stringify(x.it)) && x.respond !== 'no'), 'the host is asked to say it');
  } finally { S.ctx.inject = inject; S.ctx.probeFetch = null; S.ctx.linkLookup = null; }
});

test('S23 fix (11): a remote agent\'s note comes with the work it claims; a revoked one is refused and its notes go', async () => {
  await calm();
  const m = await act('agents.mint', { name: 'Reach', runtime: 'codex' }, { channel: 'app', by: 'human' });
  const id = m.agent.id; const BASE = `http://127.0.0.1:${S.port}`;
  const agent = async (method, p, body) => { const r = await fetch(`${BASE}/api/agents/${p}`, { method, headers: { Authorization: `Bearer ${m.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => null) }; };
  const n = await act('room.chat', { text: 'PELICAN mind the budget row.', to: [id] }, { channel: 'cli' });
  assert.equal(n.delivered, 'next_claim'); assert.equal(n.task, null);
  assert.equal((await agent('POST', 'hello', { runtime: 'codex', model: 'gpt' })).status, 200);
  const t = (await act('task.create', { to: id, ask: 'One line on the budget row.' }, { channel: 'cli' })).task;
  const c = await agent('POST', 'claim', { task: t.id });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.match(c.body.work.prompt, /PELICAN mind the budget row/);
  assert.match(c.body.work.prompt, /not a request, nothing to answer/);
  // read once
  assert.equal(S.ctx.agentNotes?.get(id), undefined);
  // revoked: its waiting notes go, and a new note is refused rather than reported delivered
  await act('room.chat', { text: 'GANNET one more thing.', to: [id] }, { channel: 'cli' });
  await act('agents.revoke', { id }, { channel: 'app', by: 'human' });
  assert.equal(S.ctx.agentNotes?.get(id), undefined);
  await assert.rejects(act('room.chat', { text: 'too late', to: [id] }, { channel: 'cli' }), /revoked/);
});

test('S23 fix: the review-fix suite runs with the rest', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'), /test\/s23-fix-server\.test\.mjs/);
  assert.ok(ACTIONS.find((x) => x.name === 'note.read').redact === true);
});

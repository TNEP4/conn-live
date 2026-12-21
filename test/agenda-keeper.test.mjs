// The agenda keeper (contract v1.15, B36/B37; server/agenda-keeper.mjs): the agenda follows the room's consensus.
// Offline: the word filter, the rules code holds, the replay cases on the fake brain; then a real server on a port in
// 4670-4679, a temp session and fake providers: the exact B36 turn rewords the item (AGENDA src system, via keeper,
// a reason, one chat line, a context-only line to the host), thinking aloud changes nothing, the host acting first
// wins, the human's own wording wins, unasked changes are spaced, a full agenda gets no add, the flag turns it off,
// and the usage ledger prices every keeper call.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-keeper-test-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const K = await import('../server/agenda-keeper.mjs');
const { loadFixture, replayCase, replaySession } = await import('../scripts/agenda-replay.mjs');
const { harvest } = await import('../server/usage.mjs');
const { systemPrompt } = await import('../server/thin-host.mjs');

const B36 = 'Okay, so someone needs to update the agenda for today, which is clarified the understanding.';
let S; let BASE; let PORT; let LEASE = null; let clock = 1_000_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(20); } }
async function req(method, p, { body, origin, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const doit = async (name, args = {}, { app = false, by } = {}) => { const r = await req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} }); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-keeper' }, { app: true, by: 'human' })).lease);
const rt = async (events) => req('POST', '/api/rt', { body: { events }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
const tool = async (name, args) => req('POST', '/api/tool', { body: { name, arguments: JSON.stringify(args), call_id: `call_${name}_${Date.now()}` }, origin: APP(), headers: { 'x-conn-lease': LEASE || await takeControl() } });
let n = 0;
async function say(text) {
  const item = `item_k${++n}`;
  const r = await rt([{ type: 'input_audio_buffer.speech_started', item_id: item }, { type: 'input_audio_buffer.speech_stopped', item_id: item },
    { type: 'conversation.item.input_audio_transcription.completed', item_id: item, transcript: text, usage: { type: 'duration', seconds: 2 } }]);
  assert.equal(r.status, 200);
  return item;
}
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const keepFor = (item) => until(() => events('KEEP', (e) => e.data?.turn?.item_id === item)[0]);
/** a fresh agenda: the made-up one of the replay cases (after the 10 Dec round-4 room) */
async function resetAgenda() {
  await S.ctx.agendaKeeper.idle();
  const items = S.ctx.agenda.list();
  for (const it of items) if (it.status !== 'done') await doit('agenda.set_item', { item: it.id, status: 'done' });
  const fx = loadFixture();
  const ids = [];
  for (const x of fx.agenda) ids.push((await doit('agenda.add_item', { text: x.text, status: x.status })).item.id);
  return ids;
}
/** a keeper with a controllable clock and settle window, in place of the room's */
function freshKeeper({ settleMs = 0 } = {}) {
  S.ctx.agendaKeeper = K.createAgendaKeeper(S.ctx, { settleMs, now: () => clock });
  return S.ctx.agendaKeeper;
}

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Keeper room', room: { ack: false }, runtimes_allowed: ['claude-code'],
    participants: [
      { id: 'human', kind: 'human', name: 'Sam' },
      { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
      { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code' },
      { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash' },
    ] }));
  for (let i = 0; i < 10; i++) {
    PORT = 4670 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

// ---------- offline ----------
test('the word filter: B36 and goal statements reach the model; "Stop.", "Yeah." after his own line and short fragments do not', () => {
  assert.equal(K.worthAsking(B36), true);
  assert.equal(K.worthAsking('I think this is something that.'), true); // six words: the model says none (replay case neg-fragment)
  assert.equal(K.worthAsking('Stop.'), false);
  assert.equal(K.worthAsking('I just said it.'), false);
  assert.equal(K.worthAsking('Yeah.', ['Sam: so maybe'], 'Sam'), false);
  assert.equal(K.worthAsking('Yeah.', ['Conn: Should we go to the day one plan now?'], 'Sam'), true); // a yes to someone else's line
  assert.equal(K.worthAsking('Park it.'), true); // an agenda word
  assert.equal(K.worthAsking(''), false);
});

test('the rules code holds: no duplicate, a cap, the human\'s wording, spacing, done items, asked overrides the spacing', () => {
  const agenda = loadFixture().agenda.map((x) => ({ ...x }));
  const r = (d, o = {}) => K.refusal({ ...K.normalise(d), ...(d.asked !== undefined ? { asked: d.asked } : {}) }, { agenda, ...o });
  assert.equal(r({ op: 'none' }), null);
  assert.match(r({ op: 'add', text: 'The day one plan for the offsite, sessions and meals and how teams travel' }), /already on the agenda as 2/);
  assert.equal(r({ op: 'add', text: 'Catering' }), null);
  assert.match(r({ op: 'add', text: 'Catering' }, { max: 3 }), /full \(3 of 3 open\)/);
  assert.match(r({ op: 'reword', item: 1, text: 'Clarify the picture' }, { locked: new Set([1]) }), /human's own wording/);
  assert.equal(r({ op: 'reword', item: 1, text: 'Clarify the picture', asked: true }, { locked: new Set([1]) }), null); // he asks now: his call
  assert.match(r({ op: 'reword', item: 2, text: 'Split the work: who books what, by when' }), /that is item 3/);
  assert.match(r({ op: 'start', item: 2 }, { sinceChange: 5000 }), /unasked change 5 s ago/);
  assert.equal(r({ op: 'start', item: 2, asked: true }, { sinceChange: 5000 }), null);
  assert.match(r({ op: 'park', item: 3 }, { sinceHuman: 10_000 }), /edited the agenda just now/);
  assert.match(r({ op: 'start', item: 1 }), /already on/);
  assert.match(r({ op: 'park', item: 9 }), /no item 9/);
  assert.match(K.refusal(K.normalise({ op: 'reword', item: 1, text: 'x' }), { agenda: [{ id: 1, status: 'done', text: 'Old' }] }), /is done/);
  assert.match(r({ op: 'add', text: 'x'.repeat(K.KEEPER_TEXT_MAX + 1) }), /over/);
});

test('the prompt and the message: the agenda with open slots and the human\'s wording marked; the thin host leaves agenda asks to the keeper', () => {
  const p = K.keeperPrompt({ human: 'Sam', max: 5 });
  assert.match(p, /never ask back/); assert.match(p, /Most of the time it already does: then no changes/); assert.match(p, /At most 5 open items/);
  const m = K.keeperMessage({ text: B36 }, { human: 'Sam', agenda: [{ id: 1, status: 'now', text: 'Pricing', human: true }, { id: 2, status: 'done', text: 'Who' }], lines: ['Conn: Ready?'] });
  assert.match(m, /Agenda \(1 of 5 open items\):\n1\. \[now\] Pricing \(Sam's wording\)\n2\. \[done\] Who/);
  assert.match(m, /New turn from Sam: "Okay, so someone needs to update the agenda/);
  const state = { human: 'Sam', host: 'Conn', crew: [{ id: 'director', name: 'Claude', director: true }] };
  assert.doesNotMatch(systemPrompt(state), /agenda keeper/); // the replay benchmark's prompt is unchanged
  assert.match(systemPrompt({ ...state, agenda_keeper: true }), /made by the agenda keeper on its own: stay silent, never hand them to the director/);
});

test('replay cases on the fake brain (B36 and the negatives); the real model: node scripts/agenda-replay.mjs', async () => {
  const fx = loadFixture(); const brain = K.makeKeeper('fake');
  for (const c of fx.cases.filter((x) => x.fake)) {
    const o = await replayCase(brain, fx, c);
    assert.equal(o.decision.op, c.fake.op, `${c.id}: ${JSON.stringify(o.decision)}`);
    if (c.fake.item) assert.equal(o.decision.item, c.fake.item, c.id);
    assert.equal(o.ok, true, c.id);
    assert.equal(o.refused, null, `${c.id}: ${o.refused}`);
  }
});

// ---------- live, on a real server ----------
test('B36 on a real server: the exact turn rewords the item at once, with a reason, one chat line, and a quiet line to the host', async () => {
  const ids = await resetAgenda();
  freshKeeper();
  // thinking aloud first: the model is asked (six words or more), says none, nothing changes
  const rev0 = S.ctx.agenda.rev();
  const k0 = await keepFor(await say('So the team, I mean, they arrive in the morning and kind of want coffee first.'));
  assert.match(k0.text, /agenda keeper: none -> none/);
  assert.equal(S.ctx.agenda.rev(), rev0);
  // a fragment never reaches the model
  const frag = await say('Stop.');
  await sleep(150); await S.ctx.agendaKeeper.idle();
  assert.equal(events('KEEP', (e) => e.data?.turn?.item_id === frag).length, 0);
  // the exact B36 line
  const item = await say(B36);
  const k = await keepFor(item);
  assert.equal(k.data.result, 'done', k.text);
  assert.equal(k.data.decision.op, 'reword'); assert.equal(k.data.decision.item, ids[0]); assert.equal(k.data.decision.asked, true);
  assert.equal(S.ctx.agenda.find(ids[0]).text, 'Clarify the understanding');
  const ag = events('AGENDA').at(-1);
  assert.equal(ag.src, 'system'); assert.equal(ag.data.via, 'keeper'); assert.equal(ag.data.asked, true);
  assert.match(ag.data.reason, /update the agenda/); assert.equal(ag.data.turn.item_id, item);
  assert.equal(ag.data.reworded, 'Keep or move: decide the offsite date for Dana');
  // one quiet chat line, rebuilt from the KEEP event
  assert.match(k.data.msg.text, /^Agenda \d+ now reads "Clarify the understanding" \(was "Keep or move/);
  assert.equal(S.ctx.chatList().filter((m) => m.id === k.data.msg.id).length, 1);
  // B152: a room event, not a message, never "system"; B179: the actor is the keeper ("Agenda keeper reworded 1: ..."), not the host
  assert.equal(k.data.msg.event, 'agenda'); assert.equal(k.data.msg.by, 'keeper'); assert.equal(k.data.msg.who, 'system'); // who stays for older readers
  // the host hears it as context only, told not to announce it
  const inj = S.ctx.pendingInjects().find((x) => /The agenda followed Sam/.test(x.item?.content?.[0]?.text || ''));
  assert.ok(inj, 'an inject to the voices'); assert.equal(inj.respond, 'no');
  assert.match(inj.item.content[0].text, /do not announce it.*at most "Done\."/s);
  assert.match(inj.item.content[0].text, /\[now\] Clarify the understanding/);
  // the same ask again finds nothing to change
  const again = await keepFor(await say(B36));
  assert.match(again.data.result, /same wording|nothing to change/);
});

test('the host acts first: its own change inside the settle window wins and the keeper drops its own', async () => {
  const ids = await resetAgenda();
  freshKeeper({ settleMs: 400 });
  const item = await say(B36);
  // Conn calls set_agenda_item itself (B36: the host may now reword), within the window
  const t = await tool('set_agenda_item', { item: ids[0], text: 'Clarify why we hold the offsite and what the last one looked like' });
  assert.equal(t.status, 200); assert.equal(t.body.output?.error, undefined, JSON.stringify(t.body));
  const k = await keepFor(item);
  assert.match(k.data.result, /skipped: the agenda changed since the turn/);
  assert.equal(S.ctx.agenda.find(ids[0]).text, 'Clarify why we hold the offsite and what the last one looked like');
  // a voice add of an item already open in other words writes nothing
  const before = S.ctx.agenda.rev();
  const dup = await tool('add_agenda_item', { text: 'The day one plan for the offsite: sessions, meals and how teams travel' });
  assert.equal(dup.status, 200); assert.equal(dup.body.output.duplicate, ids[1]);
  assert.equal(S.ctx.agenda.rev(), before);
});

test('human edits win, unasked changes are spaced, a full agenda gets no add, an explicit park goes through', async () => {
  const ids = await resetAgenda();
  freshKeeper();
  // the human rewords item 1 by hand: an unasked reword of it is refused (and for a minute, any unasked change)
  await doit('agenda.set_item', { item: ids[0], text: 'Clarify the offsite first' }, { app: true, by: 'human' });
  assert.deepEqual(S.ctx.agendaKeeper.locked(), [ids[0]]);
  let k = await keepFor(await say('Okay so the goal here is to understand the budget.'));
  assert.match(k.data.result, /skipped: the human edited the agenda just now/);
  clock += K.KEEPER_HUMAN_HOLD_MS + 1;
  k = await keepFor(await say('Okay so the goal here is to understand the budget.'));
  assert.match(k.data.result, /skipped: item \d+ is in the human's own wording/);
  assert.equal(S.ctx.agenda.find(ids[0]).text, 'Clarify the offsite first');
  // an unasked change, then another within KEEPER_GAP_MS: the second waits its turn
  k = await keepFor(await say("Let's move on to the day one plan now."));
  assert.equal(k.data.result, 'done', k.text); assert.equal(S.ctx.agenda.find(ids[1]).status, 'now');
  clock += 5000;
  k = await keepFor(await say("Let's go to the work split."));
  assert.match(k.data.result, /skipped: an unasked change 5 s ago/);
  // asked: always (park), and the agenda full: no add
  k = await keepFor(await say('Park the work split for today.'));
  assert.equal(k.data.result, 'done', k.text); assert.equal(S.ctx.agenda.find(ids[2]).status, 'parked');
  await doit('settings.set', { patch: { meeting: { agenda_max: 2 } } }, { by: 'human', app: true });
  k = await keepFor(await say('Please add catering to the agenda.'));
  assert.match(k.data.result, /skipped: the agenda is full \(2 of 2 open\)/);
  await doit('settings.set', { patch: { meeting: { agenda_max: 5 } } }, { by: 'human', app: true });
  k = await keepFor(await say('Please add catering to the agenda.'));
  assert.equal(k.data.result, 'done'); assert.equal(S.ctx.agenda.list().at(-1).text, 'Catering');
  k = await keepFor(await say('Please add catering to the agenda.'));
  assert.match(k.data.result, /skipped: already on the agenda/);
});

// B53: the keeper names what it writes: a short title for the dropdown, the full wording as the text
test('the keeper writes a short title with what it adds or rewords (the dropdown shows it on one line)', async () => {
  const ids = await resetAgenda();
  assert.ok(K.KEEPER_TOOL.parameters.properties.changes.items.required.includes('title'));
  assert.match(K.keeperPrompt({ human: 'Sam' }), /title: for reword and add, the item's name in two to five words/);
  const decisions = [
    { op: 'reword', item: ids[0], text: 'Clarify what the offsite is for, for the first ten people who sign up, and what it is not', title: 'What the offsite is for', asked: true, reason: 'Sam: update the agenda' },
    { op: 'add', text: 'Pricing for the pilot: per seat, per agent hour, or flat while we learn usage', title: 'Pilot pricing', status: 'next', asked: true, reason: 'Sam: add pricing' },
  ];
  await S.ctx.agenda.setItem({ item: ids[0], title: 'The old name', detail: 'An older question?' }, 'director'); // a reword drops both
  S.ctx.agendaKeeper = K.createAgendaKeeper(S.ctx, { settleMs: 0, now: () => clock, brain: { model: 'given', decide: async () => ({ ...K.normalise(decisions.shift()), cost_usd: 0 }) } });
  let k = await keepFor(await say('Okay, update the agenda: clarify what the offsite is for.'));
  assert.equal(k.data.result, 'done', k.text); assert.equal(k.data.decision.title, 'What the offsite is for');
  const one = S.ctx.agenda.list().find((x) => x.id === ids[0]);
  assert.deepEqual([one.title, one.detail], ['What the offsite is for', 'Clarify what the offsite is for, for the first ten people who sign up, and what it is not']);
  k = await keepFor(await say('Please add pricing for the pilot to the agenda.'));
  assert.equal(k.data.result, 'done', k.text);
  assert.equal(S.ctx.agenda.list().at(-1).title, 'Pilot pricing');
});

// ---------- B92 (11 Dec): the agenda keeps itself: it follows what was done as well as what was said ----------
const scripted = (...steps) => ({ model: 'given', inputs: [], async decide(turn, input) { this.inputs.push({ turn, input }); const d = steps.shift(); return { ...(typeof d === 'function' ? d(input) : d || { changes: [] }), cost_usd: 0 }; } });

test('B92: an outcome may only use words and numbers the room said', () => {
  const log = ['Sam: I like the orbs, much better than before.', 'Claude: Neon answered in eight seconds.', '[done] Alpha answered "make me a deck" with deck.html: four slides'];
  assert.deepEqual(K.ungrounded('Sam likes the orbs, much better than before.', log), []);
  assert.deepEqual(K.ungrounded('Neon answered in 8 s; Alpha made four slides.', log), []); // a number word or a digit: the same number
  assert.deepEqual(K.ungrounded('Neon answered in 12 seconds.', log), ['12']);
  assert.deepEqual(K.ungrounded('Decided to ship the orbs.', log), ['Decided']); // nobody decided anything
  assert.ok(K.ungrounded('Pricing settled at launch with enterprise customers first.', log).length >= 3);
  const agenda = [{ id: 1, status: 'now', text: 'The orbs' }];
  assert.match(K.refusal(K.normalise({ op: 'close', item: 1, outcome: 'Agreed to launch on Friday.' }), { agenda, sources: log }), /says what nobody said/);
  assert.match(K.refusal(K.normalise({ op: 'close', item: 1 }), { agenda, sources: log }), /no outcome/);
});

test('B92: code holds the moves: no flip-flop, closing is never held back, an ask to an agent is never an item', () => {
  const agenda = [{ id: 1, status: 'now', text: 'The orbs' }, { id: 2, status: 'next', text: 'Talking' }, { id: 3, status: 'done', text: 'The deck', outcome: 'Four slides.' }];
  const r = (d, o = {}) => K.refusal(K.normalise(d), { agenda, sources: ['Sam: the orbs are great, four slides of it'], ...o });
  assert.match(r({ op: 'start', item: 2 }, { left: new Map([[2, 20_000]]) }), /was left 20 s ago/);
  assert.equal(r({ op: 'start', item: 2, asked: true }, { left: new Map([[2, 20_000]]) }), null);
  assert.equal(r({ op: 'close', item: 1, outcome: 'The orbs are great.' }, { sinceChange: 2000 }), null); // what is done is done, at once
  assert.equal(r({ op: 'start', item: 2 }, { sinceChange: 2000, sinceStart: 90_000 }), null); // a reworded item does not hold the room where it was
  assert.equal(r({ op: 'reopen', item: 3 }, { sinceChange: 2000 }), null);
  assert.match(r({ op: 'reopen', item: 2 }), /is not done/);
  assert.match(r({ op: 'start', item: 3 }), /is done/);
  assert.match(r({ op: 'close', item: 3, outcome: 'The orbs are great.' }), /closed by someone else/);
  assert.equal(r({ op: 'close', item: 3, outcome: 'The orbs are great.' }, { mine: new Set([3]) }), null); // its own words, corrected
  assert.match(r({ op: 'add', text: 'Look up what apps charge', why_new: 'request' }), /a task for an agent/);
  assert.match(r({ op: 'add', text: 'Record the audio', why_new: 'idea' }), /belongs to the item/);
  assert.equal(r({ op: 'add', text: 'Record the audio', why_new: 'idea', asked: true }), null); // he asked for it to be there
});

test('B92: one decision closes an item with its outcome and starts the next: one chat line, one line to the voices, unconfirmed in the record', async () => {
  const ids = await resetAgenda();
  const brain = scripted((input) => {
    assert.match(input.lines.join('\n'), /Conn: Should we look at the date for Dana first\?/); // what was said is in the log
    assert.doesNotMatch(input.lines.join('\n'), /We keep it/); // the new turn is given apart, not twice
    return { changes: [{ op: 'close', item: ids[0], outcome: 'Sam: we keep it, we do not move it.', reason: 'Sam answered it' }, { op: 'start', item: ids[1], reason: 'he moved on' }], reason: 'answered' };
  });
  S.ctx.agendaKeeper = K.createAgendaKeeper(S.ctx, { brain, settleMs: 0, now: () => clock });
  await rt([{ type: 'response.output_audio_transcript.done', item_id: 'say_b92', transcript: 'Should we look at the date for Dana first?' }]);
  const injects = S.ctx.pendingInjects().filter((x) => /\[AGENDA\]/.test(x.item?.content?.[0]?.text || '')).length;
  const k = await keepFor(await say('We keep it, we do not move it. Okay, the day one plan now.'));
  assert.equal(k.data.result, 'done', k.text);
  assert.deepEqual(k.data.changes.map((c) => [c.op, c.item, c.result]), [['close', ids[0], 'done'], ['start', ids[1], 'done']]);
  const list = S.ctx.agenda.list();
  assert.deepEqual(list.filter((x) => ids.includes(x.id)).map((x) => x.status), ['done', 'now', 'next']);
  assert.equal(list.find((x) => x.id === ids[0]).outcome, 'Sam: we keep it, we do not move it.');
  assert.match(k.data.msg.text, /closed \d+\..+we keep it[\s\S]+on \d+\. /);
  assert.equal(S.ctx.pendingInjects().filter((x) => /\[AGENDA\]/.test(x.item?.content?.[0]?.text || '')).length, injects + 1);
  const o = S.ctx.meeting.state().outcomes[ids[0]];
  assert.equal(o.confirmed, false); assert.equal(o.auto, true);
  assert.equal(events('OUTCOME').length, 0); // no read-back aloud for it
});

test('B92: work that lands moves the agenda with no word said; a turn judged first replaces that look', async () => {
  const ids = await resetAgenda();
  const brain = scripted((input) => { assert.match(input.lines.at(-1), /\[done\] Alpha answered "[^"]*work split/i); return { changes: [{ op: 'start', item: ids[2], reason: 'Alpha delivered the split' }] }; });
  S.ctx.agendaKeeper = K.createAgendaKeeper(S.ctx, { brain, settleMs: 0, landedMs: 60, now: () => clock });
  const task = (n, extra = {}) => S.ctx.bus.emit('job:j9', 'TASK', `t90${n} delivered by Alpha`, { data: { task: { id: `t90${n}`, from: 'human', to: 'alpha', ask: 'Make me the work split', status: 'delivered', result: 'Three people, two days each.', ...extra } } });
  task(1);
  const k = await until(() => events('KEEP', (e) => e.data?.turn?.landed === 't901')[0]);
  assert.equal(k.data.result, 'done', k.text); assert.equal(S.ctx.agenda.find(ids[2]).status, 'now');
  // private work, bench work and work nobody asked for aloud are not the agenda's business
  task(2, { private: { to: ['alpha'] } }); task(3, { bench: { id: 'b1' } }); task(4, { from: 'director' });
  await sleep(150); await S.ctx.agendaKeeper.idle();
  assert.equal(brain.inputs.length, 1);
  // he speaks before the look: his turn reads the same log, so there is no second call
  task(5);
  await keepFor(await say('Okay, so that is three people for two days then.'));
  await sleep(150); await S.ctx.agendaKeeper.idle();
  assert.equal(brain.inputs.length, 2);
});

test('B92: an outcome somebody already wrote stays; a wrong close is reopened by a word', async () => {
  const ids = await resetAgenda();
  await doit('agenda.set_item', { item: ids[0], outcome: 'The date for Dana, in the words of Claude' });
  const brain = scripted({ op: 'close', item: ids[0], outcome: 'We keep it.', reason: 'Sam answered' });
  S.ctx.agendaKeeper = K.createAgendaKeeper(S.ctx, { brain, settleMs: 0, now: () => clock });
  await doit('agenda.set_item', { item: ids[0], outcome: 'Keep it, says Claude, after the call with Dana' }); // written while it is open
  let k = await keepFor(await say('We keep it, that is settled for me.'));
  assert.equal(k.data.result, 'done', k.text);
  assert.equal(S.ctx.agenda.find(ids[0]).outcome, 'Keep it, says Claude, after the call with Dana');
  clock += 5000; // seconds later, unasked: a correction never waits
  freshKeeper();
  k = await keepFor(await say('Wait, the date question is not done, I have more to say.'));
  assert.equal(k.data.result, 'done', k.text); assert.equal(k.data.decision.op, 'reopen');
  assert.equal(S.ctx.agenda.find(ids[0]).status, 'now');
  assert.match(k.data.msg.text, /back on \d+\./);
});

test('B92: a whole recorded room is replayed with the keeper alone (scripts/agenda-replay.mjs --session)', async () => {
  const config = { participants: [{ id: 'human', kind: 'human', name: 'Sam' }, { id: 'voice', kind: 'voice', name: 'Conn' }, { id: 'alpha', kind: 'agent', name: 'Alpha' }] };
  const at = (s) => new Date(Date.UTC(2026, 11, 11, 10, 0, s)).toISOString();
  const items = [{ id: 1, text: 'The orbs', status: 'next' }, { id: 2, text: 'A deck', status: 'next' }];
  const events1 = [
    { ts: at(0), src: 'director', tag: 'AGENDA', text: 'added 1-2', data: { items } },
    { ts: at(5), src: 'human', tag: 'STT', text: "Let's go to the orbs.", data: {} },
    { ts: at(20), src: 'director', tag: 'AGENDA', text: '2 done', data: { items: [] } }, // somebody else's change: ignored
    { ts: at(40), src: 'human', tag: 'STT', text: "We're done with the orbs: I like them.", data: {} },
    { ts: at(60), src: 'job:j1', tag: 'TASK', text: 't1 delivered', data: { task: { id: 't1', from: 'human', to: 'alpha', ask: 'a deck', status: 'delivered', result: 'Four slides.' } } },
    { ts: at(90), src: 'human', tag: 'VAD', text: 'speech started' },
  ];
  const r = await replaySession(K.makeKeeper('fake'), events1, config);
  assert.equal(r.turns, 2); assert.equal(r.asked, 3); // two turns and the delivery
  assert.deepEqual(r.agenda.map((x) => [x.status, x.outcome]), [['done', 'I like them'], ['next', '']]);
});

test('meeting.agenda_follow false turns it off; a failed call is one KEEP error line and nothing else', async () => {
  await resetAgenda();
  freshKeeper();
  await doit('settings.set', { patch: { meeting: { agenda_follow: false } } }, { by: 'human', app: true });
  const rev = S.ctx.agenda.rev();
  const off = await say(B36);
  await sleep(200); await S.ctx.agendaKeeper.idle();
  assert.equal(events('KEEP', (e) => e.data?.turn?.item_id === off).length, 0);
  assert.equal(S.ctx.agenda.rev(), rev);
  await doit('settings.set', { patch: { meeting: { agenda_follow: true } } }, { by: 'human', app: true });
  const k = await keepFor(await say('keeper-fake-fail: the agenda for today please'));
  assert.equal(k.data.result, 'error'); assert.match(k.data.error, /fake keeper failure/);
  assert.equal(S.ctx.agenda.rev(), rev);
});

test('every keeper call is priced: state counters and the usage ledger (component keeper)', async () => {
  await S.ctx.agendaKeeper.idle();
  const c = S.ctx.state.counters;
  assert.ok(c.keeper_turns >= 5); assert.ok(c.keeper_usd > 0);
  const out = path.join(TMP, 'ledger'); fs.mkdirSync(out, { recursive: true });
  await S.ctx.store.flush?.();
  await until(() => fs.readFileSync(path.join(DIR, 'events.jsonl'), 'utf8').includes('"KEEP"'));
  await harvest(DIR, { out, home: HOME, transcripts: false });
  const recs = fs.readFileSync(path.join(out, 'usage.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.component === 'keeper');
  assert.ok(recs.length >= 5, `keeper records: ${recs.length}`);
  assert.equal(recs[0].provider, 'openai'); assert.ok(recs.some((r) => r.cost_usd > 0));
});

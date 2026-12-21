// B168 (16 Dec, the quick test): the opening named "Claude the director and Codex" and left out Alpha, whose session had
// not joined yet; and Conn asked "who plays presenter, critic..." in a 5-minute room whose agenda was set and agreed.
// A real server with fake providers (no paid API is called).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.CONN_LIVE_FAKE_PROVIDERS = '1';
process.env.CONN_LIVE_NO_KEYCHAIN = '1';
// any job a hand-off starts runs the fake runtime, never a real engine
process.env.CONN_LIVE_CLAUDE = new URL('./fixtures/fake-runtime.mjs', import.meta.url).pathname;
process.env.CONN_LIVE_CODEX = process.env.CONN_LIVE_CLAUDE;
delete process.env.OPENAI_API_KEY;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-b168-'));
process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
const { startServer } = await import('../server/index.mjs');
const { splitInstructions } = await import('../server/realtime.mjs');
const { castLine, castOf, castWanted, whoIsHere, openingSection, CAST_MIN_BUDGET } = await import('../server/opening.mjs');
const { doAction } = await import('../server/actions.mjs');
const { host } = await import('../server/config.mjs');
const DIR = path.join(TMP, 'room');
fs.mkdirSync(DIR, { recursive: true });
fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ schema: 1, title: 'Quick test', meeting: { budget_min: 5 }, participants: [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', role: 'director' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', attached: true },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex' }] }));
fs.writeFileSync(path.join(DIR, 'agenda.md'), '1. Chat bubbles\n2. Hand-off\n3. What felt better\n');
let S;
for (let p = 4790; !S; p++) { try { S = await startServer({ dir: DIR, port: p, quiet: true }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
test.after(async () => { await S.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
const base = async () => (await splitInstructions(S.ctx, host(S.ctx.config))).base;

test('B168 (a): the opening names the whole cast, and says who has not joined yet; nobody absent is said to be here', async () => {
  const ctx = S.ctx;
  await doAction(ctx, 'director.ping', { watch: true }, { channel: 'cli', by: 'director' }); // the director is watching, as in the call
  assert.equal(castOf(ctx)[0].where, 'here', 'the director first');
  const alpha = castOf(ctx).find((c) => c.id === 'alpha');
  assert.equal(alpha.where, 'joining', 'attached, its live session not seen yet');
  assert.ok(!/Alpha/.test(whoIsHere(ctx)), 'not said to be here');
  assert.match(castLine(ctx), /Codex; Alpha is joining$/);
  const s = openingSection(ctx);
  assert.match(s, /1\. Hello, and who is here, by name, in one short line: .*Codex; Alpha is joining\. Name everyone listed; whoever is joining or away is not here yet/);
  // once its session is live it is simply here
  const was = ctx.tasks.sessionLive;
  ctx.tasks.sessionLive = (id) => id === 'alpha' || was(id);
  try {
    assert.equal(castOf(ctx).find((c) => c.id === 'alpha').where, 'here');
    assert.match(castLine(ctx), /Codex and Alpha$|Alpha and Codex$|Alpha, Codex$|Codex, Alpha$/);
    assert.doesNotMatch(openingSection(ctx), /Name everyone listed/, 'all here: no extra words');
  } finally { ctx.tasks.sessionLive = was; }
});

test('B168 (b): no roles question in a room under 15 minutes, nor once the agenda is agreed; the cached instructions never change for it', async () => {
  const ctx = S.ctx;
  const split = () => splitInstructions(ctx, host(ctx.config));
  const SKIP = /Roles: do not ask who plays what/;
  assert.equal(CAST_MIN_BUDGET, 15);
  assert.equal(ctx.state.meeting.budget_min, 5);
  assert.equal(castWanted(ctx), false, '5 minutes');
  ctx.openingShort = 5; // B184: the opening's length is frozen when the host is minted (realtime.mjs), as in the call
  const first = await split();
  assert.match(first.base, /# Cast the room\n\nNamed agents are on the roster \(Alpha, Codex\)\. If the newest \[ROOM NOW\] note has no "## Cast" and does not say "Roles: do not ask"/);
  assert.doesNotMatch(first.base, /Named agents are here/, 'review: presence is the opening\'s to say (castOf), never "here" in the casting rule');
  assert.match(first.live, SKIP, 'the live note says: do not ask');
  // a budget cleared in the call stays cleared (review): the config's 5 minutes does not come back
  assert.equal(ctx.config.meeting.budget_min, 5);
  ctx.state.meeting.budget_min = null;
  try {
    assert.equal(castWanted(ctx), true, 'cleared: no budget, asked');
    const open = await split();
    assert.equal(open.base, first.base, 'review: the cached instructions are byte for byte the same');
    assert.doesNotMatch(open.live, SKIP);
    ctx.state.meeting.budget_min = 30;
    assert.equal(castWanted(ctx), true, '30 minutes: asked');
    // the opening closes the agenda once Nic agrees: the work is set, no roles question
    await doAction(ctx, 'agenda.show', { open: true }, { channel: 'voice', by: 'voice', tool: 'show_agenda' });
    const closed = await doAction(ctx, 'agenda.show', { open: false }, { channel: 'voice', by: 'voice', tool: 'show_agenda' });
    assert.match(closed.note, /Start the first item, with no roles question/);
    assert.equal(castWanted(ctx), false, 'agreed');
    const agreed = await split();
    assert.equal(agreed.base, first.base);
    assert.match(agreed.live, SKIP);
  } finally { ctx.state.meeting.budget_min = 5; ctx.agendaAgreed = false; }
  // never set in the call: the config's budget is the default
  assert.equal(castWanted({ ...ctx, state: { meeting: {} }, config: { meeting: { budget_min: 5 } }, agendaAgreed: false, agenda: { list: () => [] } }), false);
  // an item already done also means the agenda is under way
  assert.equal(castWanted({ ...ctx, state: { meeting: {} }, config: { meeting: {} }, agendaAgreed: false, agenda: { list: () => [{ id: 1, status: 'done' }] } }), false);
});

test('B168 review: a paused remote agent is away, never joining or here', () => {
  const ctx = { config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'moss', kind: 'agent', mode: 'job', name: 'Moss', remote: { status: 'paused' } }, { id: 'fern', kind: 'agent', mode: 'job', name: 'Fern', remote: { status: 'active' } }] },
    agents: { connected: (id) => id === 'moss' }, tasks: { sessionLive: () => true, directorLive: () => true } };
  assert.equal(castOf(ctx).find((c) => c.id === 'moss').where, 'away', 'connected, but paused');
  assert.equal(castOf(ctx).find((c) => c.id === 'fern').where, 'joining', 'not connected');
  assert.equal(castLine(ctx), 'Fern is joining; Moss is away');
});

test('B165 review: a voice hand-off is quiet only when its result needs no words; an agent at its model limit still gets its line', async () => {
  const ctx = S.ctx;
  await doAction(ctx, 'director.ping', { watch: true }, { channel: 'cli', by: 'director' });
  const ask = (question) => doAction(ctx, 'agent.ask', { question }, { channel: 'voice', by: 'voice', tool: 'ask_director' });
  const ok = await ask('What is the venue capacity?');
  assert.equal(ok.no_reply, true, `routed ${ok.routed}: the task shows on screen, nothing to say`);
  assert.ok(!ok.reply_required);
  ctx.state.limits = { director: { since: new Date().toISOString(), detail: 'usage limit', until: 'Dec 17' } };
  try {
    const limited = await ask('And the parking?');
    assert.equal(limited.reply_required, true, 'tasks.create says the host has words to say');
    assert.equal(limited.no_reply, undefined, 'so the app asks for the line');
    assert.match(limited.note, /hit its model limit/);
  } finally { ctx.state.limits = {}; }
});

test('B184 review: in a short room the agenda\'s tool result never asks to read the items out, as the opening says', async () => {
  const ctx = S.ctx;
  const was = { agreed: ctx.agendaAgreed, short: ctx.openingShort };
  try {
    ctx.agendaAgreed = false;
    ctx.openingShort = 5; // frozen at mint
    const r = await doAction(ctx, 'agenda.show', { open: true }, { channel: 'voice', by: 'voice', tool: 'show_agenda' });
    assert.match(r.note, /never read the items out/);
    assert.doesNotMatch(r.note, /Name the items/);
    ctx.openingShort = 0; // a longer room
    const s = await doAction(ctx, 'agenda.show', { open: true }, { channel: 'voice', by: 'voice', tool: 'show_agenda' });
    assert.match(s.note, /Name the items in one sentence/);
  } finally {
    await doAction(ctx, 'agenda.show', { open: false }, { channel: 'cli', by: 'director' });
    ctx.agendaAgreed = was.agreed; ctx.openingShort = was.short;
  }
});

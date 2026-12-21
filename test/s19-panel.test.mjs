// S19 (17 Dec, Test 7: Alpha presents the non-Alpha-parent deck): B273 room modes and the panel protocol, B274 the
// doubled task, B275 the board taking the stage mid-tour, B276 the held-line re-check. Words, times and turns are
// Test 7's own (feed.log and tasks.jsonl of 2026-12-17-test-7, 17:58 to 18:16).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s19-')));
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const R = await import('../server/reasoning.mjs');
const H = await import('../server/held-lines.mjs');
const P = await import('../server/panel.mjs');
const M = await import('../server/room-mode.mjs');
const D = await import('../server/directives.mjs');
const { createSwarm } = await import('../server/swarm.mjs');
const { createWalkthrough, PANEL_HANDOFF } = await import('../server/walkthrough.mjs');
const { validate, buildConfig } = await import('../server/config.mjs');
const AM = await import('../app/src/lib/room-mode.ts');

// the room's own timers are unref'd (a real room has its HTTP server to keep it alive): this stands in for it
const KEEP = setInterval(() => {}, 60_000); after(() => clearInterval(KEEP));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 20) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await sleep(step); } }
const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// Test 7's roster (config.json): Alpha presents; Codex and Neon are the panel
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con', 'Khan', 'Kon'], role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', voice: 'en-us-elio' },
  { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code', voice: 'auto', attached: true },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', voice: 'auto' },
  { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'antigravity', voice: 'auto' },
];
function room({ mode = 'working', tour = null, createMs = 0 } = {}) {
  const events = []; const pushes = []; const chat = []; const created = []; const tasks = new Map();
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })), panel: {} },
    directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {}, status: 'active', mode }, saveState() {}, now: () => Date.now(), live: () => true, requireLive() {}, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data, ts: new Date().toISOString() }; events.push(e); return e; }, push: (type, p) => pushes.push({ type, ...p }), recent: events, clients: new Set() },
    inject() {}, sysItem: (x) => x, chatPost: (m) => { chat.push(m); return m; }, floorSpeak: async () => ({ spoken: true }),
    tasks: {
      create: async (spec, by) => { if (createMs) await sleep(createMs); const t = { id: `t${created.length + 1}`, from: by, to: spec.to, ask: spec.ask, context: spec.context || {}, status: 'queued', created: new Date().toISOString() }; created.push(t); tasks.set(t.id, t); return { task: t }; },
      get: (id) => tasks.get(id), deliver: async (id) => { tasks.get(id).status = 'delivered'; }, list: () => [...tasks.values()],
      stop: async (id) => { const t = tasks.get(id); t.status = 'cancelled'; return t; },
    },
    walk: { state: () => tour },
    panelPollMs: 10, panelMinPrepMs: 0,
  };
  return { ctx, events, pushes, chat, created, tasks, setTour: (t) => { tour = t; } };
}
const say = (n, words = 60) => Array.from({ length: words }, (_, i) => (i ? 'word' : `Slide${n}`)).join(' ') + '.';

/* ------------------------------------------------------------------ B276 */
test('B276 (18:13:24, "Unsupported value: \'minimal\' is not supported with the \'gpt-6-luna\'"): every model gets an effort it accepts', () => {
  R.forgetRefusals();
  assert.equal(R.effortFor('gpt-6-luna', 'minimal'), 'none', 'luna has no minimal: the nearest, the faster on a tie');
  assert.equal(R.effortFor('gpt-5-nano', 'none'), 'minimal', 'nano has no none');
  assert.equal(R.effortFor('gpt-6.1-terra', 'low'), 'low');
  assert.equal(R.effortFor('gpt-4.1-mini', 'low'), null, 'no reasoning field at all');
  assert.deepEqual(R.reasoningFor('gpt-4.1-mini', 'low'), {});
  assert.equal(R.effortFor('gpt-9-unknown', 'minimal'), 'low', 'an unknown model: low, which every reasoning model takes');
  assert.equal(R.effortFor('gpt-9-unknown', 'high'), 'high');
  // a refusal is learnt: the same 400 never happens twice
  assert.equal(R.learnRefusal('gpt-6-luna', "Unsupported value: 'none' is not supported with the 'gpt-6-luna' model."), 'none');
  assert.equal(R.effortFor('gpt-6-luna', 'minimal'), 'low');
  assert.equal(R.learnRefusal('gpt-6-luna', 'Rate limit reached'), null);
  R.forgetRefusals();
});

test('B276: the held-line check asks luna for "none", learns a refusal and asks again once', async () => {
  R.forgetRefusals();
  process.env.OPENAI_API_KEY = 'sk-test';
  const bodies = [];
  const answer = (o) => ({ ok: true, status: 200, json: async () => ({ output: [{ type: 'function_call', name: 'held_line', arguments: JSON.stringify(o) }], usage: {} }) });
  const refuse = (e) => ({ ok: false, status: 400, json: async () => ({ error: { message: `Unsupported value: '${e}' is not supported with the 'gpt-6-luna' model.` } }) });
  try {
    const fetchImpl = async (_u, o) => { const b = JSON.parse(o.body); bodies.push(b); return answer({ action: 'drop', text: '', why: 'already said' }); };
    const r = await H.heldModel('gpt-6-luna', { who: 'Claude', line: 'Neon, go.', said: [{ who: 'Neon', text: 'On Swing five ...' }] }, { fetchImpl });
    assert.equal(r.action, 'drop');
    assert.deepEqual(bodies[0].reasoning, { effort: 'none' }, 'never minimal on luna');
    assert.equal(bodies[0].service_tier, 'priority', 'no 5 s stalls of the default tier (B13)');
    bodies.length = 0;
    let n = 0;
    const once = async (_u, o) => { const b = JSON.parse(o.body); bodies.push(b); return n++ ? answer({ action: 'keep', text: '', why: 'fine' }) : refuse(b.reasoning.effort); };
    const k = await H.heldModel('gpt-6-luna', { who: 'Claude', line: 'x', said: [] }, { fetchImpl: once });
    assert.equal(k.action, 'keep'); assert.equal(bodies.length, 2);
    assert.equal(bodies[1].reasoning.effort, 'low', 'asked again with an effort it takes');
  } finally { delete process.env.OPENAI_API_KEY; R.forgetRefusals(); }
});

test('B276: a failed check drops a line held over 30 s (its words to the chat) and keeps a younger one', async () => {
  const chat = []; const events = [];
  const now = Date.now();
  const ctx = { config: {}, names: { human: 'Nic' }, nameOf: (id) => ({ director: 'Claude', neon: 'Neon' })[id] || id, chatPost: (m) => chat.push(m), humanId: 'human',
    bus: { recent: [{ tag: 'SAY', src: 'alpha', ts: new Date(now - 5_000).toISOString(), data: { text: 'To start, we need four answers. Questions from the panel?' } }], emit: (src, tag, text, o) => events.push({ src, tag, text, data: o?.data }) } };
  const LINE = "Agreed. I'll act as the filter: of what the panel prepared, one point earns the floor. Neon's: the founding promise. Neon, go.";
  ctx.heldJudge = async () => { throw new Error("openai 400: Unsupported value: 'minimal' is not supported with the 'gpt-6-luna' model."); };
  const r = await H.recheckHeld(ctx, 'director', LINE, now - 63_200, { now });
  assert.equal(r.action, 'drop', 'held 63.2 s and unchecked: not played as written');
  assert.equal(r.by, 'error');
  assert.equal(chat.length, 0, 'review P2: never posted here, before the caller checked nothing ended it');
  assert.match(r.post.text, /not said aloud: it waited 63 s/); assert.equal(r.post.who, 'director');
  assert.match(events.at(-1).text, /dropped/);
  const young = await H.recheckHeld(ctx, 'director', LINE, now - 10_000, { now });
  assert.equal(young.action, 'keep', 'held 10 s: kept as before');
  // no answer in time is a failed check too (17:50:55: a line held 43 s was kept on a timeout)
  ctx.heldJudge = () => new Promise(() => {}); ctx.heldJudgeMs = 30;
  const late = await H.recheckHeld(ctx, 'director', 'Noted for the presenting guide: read the visual first.', now - 43_000, { now });
  assert.equal(late.action, 'drop'); assert.equal(late.by, 'timeout');
});

/* ------------------------------------------------------------------ B273: modes */
test('B273: the mode is in config.json (B286: unset by default, the room purpose decides) and room.mode switches it; only the human, the director or Conn', () => {
  const c = buildConfig('/tmp/x', { participants: PEOPLE }).config;
  assert.equal(c.mode, undefined, 'B286: no default mode; the brief decides the floor');
  assert.deepEqual(validate({ ...c, mode: 'recording' }), []);
  assert.ok(validate({ ...c, mode: 'paused' }).some((e) => /mode must be one of working, recording/.test(e)));
  assert.ok(validate({ ...c, panel: { ...c.panel, top: 'two' } }).some((e) => /panel\.top/.test(e)));
  const r = room();
  r.ctx.state.mode = undefined; r.ctx.config.mode = 'recording';
  assert.equal(M.modeOf(r.ctx), 'recording', 'the start mode from config.json');
  const out = M.setMode(r.ctx, 'working', 'human');
  assert.equal(out.changed, true); assert.equal(M.modeOf(r.ctx), 'working', 'switched during the session (18:16:00)');
  assert.ok(r.pushes.some((p) => p.type === 'room-mode' && p.mode === 'working'));
  assert.ok(r.events.some((e) => e.tag === 'MODE' && /Nic set the room to working/.test(e.text)));
  assert.equal(M.setMode(r.ctx, 'working', 'human').changed, false);
  assert.throws(() => M.setMode(r.ctx, 'paused', 'human'), /mode must be one of/);
  for (const [by, ok] of [['human', true], ['director', true], ['voice', true], ['neon', true], ['alpha', true], ['stranger', false]]) assert.equal(M.maySetMode(r.ctx, by), ok, by); // S23: agents are first-class
});

test('B273 recording (18:15:01): the presenter alone; Neon and the director wait for the end unless Nic asks them', async () => {
  const tour = { id: 'w2', by: 'alpha', status: 'playing' };
  const r = room({ mode: 'recording', tour });
  const { ctx } = r;
  try {
    F.giveFloor(ctx, 'alpha', { by: 'alpha', why: 'a walkthrough' });
    F.requestFloor(ctx, 'neon', { lines: ['[thoughtfully] On Swing five, the Denver header promises a campus opens at three hundred families.'], why: 'a line to say' });
    F.requestFloor(ctx, 'director', { lines: ["Agreed. I'll act as the filter."], why: 'a line to say' });
    assert.equal(F.heldByRecording(ctx, 'neon'), true); assert.equal(F.heldByRecording(ctx, 'alpha'), false, 'the presenter is never held');
    // the tour waits for Nic between slides: the floor is free, and still nobody else speaks
    tour.status = 'waiting'; F.releaseFloor(ctx, 'a pause');
    await sleep(20);
    assert.equal(ctx.floor, null, 'nobody took the floor in a recording');
    // stale clocks do not run while recording holds them
    for (const q of ctx.floorRequests) q.since = Date.now() - 31_000;
    F.tryGrant(ctx);
    assert.equal(ctx.floorRequests.length, 2, 'held, not dropped');
    // Nic asks Neon by name: Neon may speak
    ctx.namedTurn = { at: Date.now(), ids: ['neon'], answered: new Set() };
    F.tryGrant(ctx);
    assert.equal(ctx.floor?.to, 'neon');
    F.releaseFloor(ctx, 'its line is done'); ctx.namedTurn = null;
    await sleep(20);
    assert.equal(ctx.floor, null, 'the director still waits');
    tour.status = 'done'; // the end of the presentation
    F.tryGrant(ctx);
    assert.equal(ctx.floor?.to, 'director', 'its line plays after the presentation');
  } finally { F.closeFloor(ctx); }
});

test('B273 (18:12:29 to 18:12:59): a panel request during Alpha\'s tour waits for its next seam; it is never withdrawn after 30 s', async () => {
  const tour = { id: 'w2', by: 'alpha', status: 'playing' };
  const r = room({ tour });
  const { ctx } = r;
  try {
    F.giveFloor(ctx, 'alpha', { by: 'alpha', why: 'a walkthrough' });
    let got = null;
    const p = F.holdFloor(ctx, 'neon', 'Neon answers t29', { waitMs: 150 }).then((x) => { got = x; });
    await sleep(500);
    assert.equal(got, null, 'still waiting, three times past its wait');
    assert.ok(ctx.floorRequests.some((q) => q.who === 'neon'));
    assert.ok(r.events.some((e) => e.tag === 'FLOOR' && /Neon's request waits for Alpha's walkthrough/.test(e.text)));
    assert.ok(!r.events.some((e) => /withdrawn/.test(e.text)), 'not withdrawn (Test 7: 18:12:59)');
    tour.status = 'waiting'; F.releaseFloor(ctx, 'a panel seam'); // the seam
    await until(() => got !== null); await p;
    assert.equal(got, true); assert.equal(ctx.floor?.to, 'neon');
  } finally { F.closeFloor(ctx); }
});

/* ------------------------------------------------------------------ B273: the panel */
const TOUR6 = () => [0, 1, 2, 3, 4, 5].map((i) => ({ say: say(i + 1), slide: i + 15, ...(i === 4 ? { panel: true, seam: 'w2#1' } : {}) }));
const CODEX_POINT = { point: 'Who runs the return afternoons?', say: '[curious] If every showcase guest wants to bring their child back, who runs those afternoons without adding work for campus staff?' };
const NEON_POINT = { point: 'The 300-family promise breaks', say: '[thoughtfully] On Swing five the header promises a campus at three hundred families, free, while Alfie says three hundred only starts a building search.' };
const openVote = (ctx, key) => until(() => [...ctx.swarm.votes.values()].find((x) => x.status === 'open' && x.panel === key));
const itemOf = (v, re) => v.items.find((x) => re.test(x));

test('B273: the panel is every job agent with a voice but the presenter, the director and attached sessions; the pre-read goes out about two minutes before the seam', async () => {
  const r = room();
  const { ctx } = r;
  ctx.swarm = createSwarm(ctx);
  const panel = P.createPanel(ctx);
  assert.deepEqual(P.panelMembers(ctx, 'alpha'), ['codex', 'neon']);
  assert.deepEqual(P.panelMembers(ctx, 'codex'), ['neon'], 'review P2: Alpha, attached to a live session, cannot hand in a sealed point');
  ctx.config.panel = { agents: ['neon'] };
  assert.deepEqual(P.panelMembers(ctx, 'alpha'), ['neon'], 'panel.agents narrows it');
  ctx.config.panel = {};
  const steps = TOUR6();
  assert.deepEqual(P.seamsOf(steps), [4]);
  assert.equal(P.secondsBetween(steps, 0, 4), Math.round(5 * (60 / 2.5 + 1.5)));
  const tour = { id: 'w2', by: 'alpha', at: 0, gap: 0, title: 'Alpha parent referrals', steps };
  panel.onStep(tour);
  await sleep(20);
  assert.equal(r.created.length, 0, 'over two minutes ahead: not yet');
  panel.onStep({ ...tour, at: 1 });
  await until(() => r.created.length === 2);
  assert.deepEqual(r.created.map((t) => t.to).sort(), ['codex', 'neon'], 'never Alpha, never the director');
  const ask = r.created[0].ask;
  assert.match(ask, /pauses for the panel after slide 19/);
  assert.match(ask, /slide 15[^\n]*shown/); assert.match(ask, /slide 17[^\n]*coming/);
  assert.match(ask, /Prepare ONE point/); assert.match(ask, /"panel"/); assert.match(ask, /board section/);
  assert.equal(r.created[0].context.panel, 'w2#1', 'keyed by the seam\'s own id');
  panel.onStep({ ...tour, at: 2 });
  await sleep(20);
  assert.equal(r.created.length, 2, 'one pre-read per seam');
  // recording: no pre-read at all
  const q = room({ mode: 'recording' }); q.ctx.swarm = createSwarm(q.ctx);
  P.createPanel(q.ctx).onStep({ ...tour, at: 3 });
  await sleep(20);
  assert.equal(q.created.length, 0);
});

test('B273 (design change): the blind vote runs in the lead time; at the seam the winner is known and the only one to speak', async () => {
  const r = room();
  const { ctx } = r;
  ctx.swarm = createSwarm(ctx);
  const spoke = [];
  const panel = P.createPanel(ctx, { speak: async (who, c) => { spoke.push({ who, say: c.say, draft: c.draft || null }); }, render: async (who) => `/audio/${who}.mp3` });
  const steps = [{ say: 'Every proud parent who shares brings the next family in.', slide: 20 }, { say: 'To start, we need four answers. Questions from the panel?', slide: 23, panel: true, seam: 'w2#7' }];
  const tour = { id: 'w2', by: 'alpha', at: 0, gap: 0, steps };
  const st = await panel.sendPreRead(tour, 1, 90);
  await st.dispatched;
  assert.equal(panel.candidate('codex', CODEX_POINT, st.tasks.codex).ok, true);
  assert.equal(panel.candidate('neon', { ...NEON_POINT, draft: { section: { title: 'Swing 5: the promise', body: '300 families, free; Alfie: a building search.' } } }, st.tasks.neon).ok, true);
  assert.equal(panel.candidate('alpha', { point: 'x', say: 'y' }).ok, false, 'the presenter is not on its own panel');
  // every point in: the vote opens at once, long before the seam (90 s ahead)
  const v = await openVote(ctx, 'w2#7');
  assert.ok(v, 'a vote opened before the seam'); assert.equal(v.blind, true); assert.equal(v.board, false, 'a seam\'s tally stays off the board');
  assert.deepEqual(v.voters, ['codex', 'neon']); assert.ok(v.items.includes(P.PASS_ITEM));
  await ctx.swarm.voteCast({ id: v.id, scores: { [itemOf(v, /300-family/)]: 9, [itemOf(v, /afternoons/)]: 8, [P.PASS_ITEM]: 3 } }, 'codex');
  await ctx.swarm.voteCast({ id: v.id, scores: { [itemOf(v, /300-family/)]: 10, [itemOf(v, /afternoons/)]: 5, [P.PASS_ITEM]: 4 } }, 'neon');
  await until(() => st.status === 'decided');
  assert.deepEqual(st.winners.map((w) => w.who), ['neon'], "Codex's own 8 does not count; Neon's 5 for it is under the bar");
  assert.equal(await st.cands.get('neon').clip, '/audio/neon.mp3', 'its line is rendered ahead: it speaks at once');
  // the seam: decided already, no wait
  const t0 = Date.now();
  const ready = await panel.seamReady(tour, 1, 'w2#7');
  assert.ok(Date.now() - t0 < 200, 'no silence at the seam');
  assert.deepEqual(ready.winners.map((w) => w.who), ['neon']);
  await panel.seam(tour, 1, 'w2#7');
  assert.equal(spoke.length, 1, 'one speaker'); assert.equal(spoke[0].who, 'neon');
  assert.match(spoke[0].say, /three hundred families/); assert.equal(spoke[0].draft.section.title, 'Swing 5: the promise', 'its draft, shown first');
  assert.ok(r.chat.some((m) => /Vote v1: Panel, slide 23/.test(m.text)), 'the tally posts to the chat');
});

test('B273 (design change): votes still missing at the seam get at most 5 s, then it is decided with what is in; no winner, the presenter goes on', async () => {
  const r = room();
  const { ctx } = r;
  ctx.swarm = createSwarm(ctx); ctx.panelArriveMs = 150;
  const panel = P.createPanel(ctx, { speak: async () => {}, render: async () => null });
  const steps = [{ say: 'One.', slide: 1 }, { say: 'Two.', slide: 2, panel: true, seam: 'w3#1' }];
  const tour = { id: 'w3', by: 'alpha', at: 0, gap: 0, steps };
  const st = await panel.sendPreRead(tour, 1, 90);
  await st.dispatched;
  panel.candidate('codex', CODEX_POINT, st.tasks.codex); panel.candidate('neon', NEON_POINT, st.tasks.neon);
  const v = await openVote(ctx, 'w3#1');
  await ctx.swarm.voteCast({ id: v.id, scores: { [itemOf(v, /afternoons/)]: 6, [itemOf(v, /300-family/)]: 6, [P.PASS_ITEM]: 7 } }, 'codex'); // Neon never votes
  const t0 = Date.now();
  const ready = await panel.seamReady(tour, 1, 'w3#1');
  const waited = Date.now() - t0;
  assert.ok(waited >= 120 && waited < 1500, `waited ${waited} ms: the arrive wait, no more`);
  assert.deepEqual(ready.winners, [], 'nothing beat "go on": the presenter goes on');
  assert.equal(v.status, 'closed');
});

test('B273 review (P1): recording starts mid-seam: the seam stops, its vote closes, nobody speaks', async () => {
  const r = room();
  const { ctx } = r;
  ctx.swarm = createSwarm(ctx);
  ctx.panel = P.createPanel(ctx, { speak: async (who) => { throw new Error(`${who} spoke`); } });
  const steps = [{ say: 'One.', slide: 1 }, { say: 'Two.', slide: 2, panel: true, seam: 'w4#1' }];
  const st = await ctx.panel.sendPreRead({ id: 'w4', by: 'alpha', at: 0, gap: 0, steps }, 1, 90);
  await st.dispatched;
  ctx.panel.candidate('codex', CODEX_POINT, st.tasks.codex); ctx.panel.candidate('neon', NEON_POINT, st.tasks.neon);
  const v = await openVote(ctx, 'w4#1');
  M.setMode(ctx, 'recording', 'human');
  await until(() => v.status === 'closed');
  assert.equal(st.status, 'retired'); assert.match(st.why, /recording/);
  assert.deepEqual((await ctx.panel.seamReady({ id: 'w4', by: 'alpha', at: 1, steps }, 1, 'w4#1')).winners, []);
  assert.deepEqual((await ctx.panel.seam({ id: 'w4', by: 'alpha', at: 1, steps }, 1, 'w4#1')).winners, [], 'nothing spoken');
});

test('B273 review (P1): a prepared point and its draft stay sealed: nothing on the feed, nothing drawn, before the vote', async () => {
  const r = room();
  const { ctx } = r;
  ctx.swarm = createSwarm(ctx);
  ctx.panel = P.createPanel(ctx);
  Object.assign(ctx, { config: { ...ctx.config }, live: () => true });
  const steps = [{ say: 'One.', slide: 1 }, { say: 'Two.', slide: 2, panel: true, seam: 'w5#1' }];
  const st = await ctx.panel.sendPreRead({ id: 'w5', by: 'alpha', at: 0, gap: 0, steps }, 1, 600);
  await st.dispatched;
  const drawn = [];
  ctx.artifacts = { write: async (...a) => { drawn.push(a); }, update: async (...a) => { drawn.push(a); }, find: () => null, list: () => [] };
  const parsed = D.parseDirectives('```room\n{"panel":' + JSON.stringify(NEON_POINT) + ',"section":{"title":"Swing 5: the secret promise","body":"300 families"}}\n```');
  // as the room lands a pre-read answer (named-agents landPanel: the draft sealed inside the point), then plays it as Neon
  const out = await D.playDirectives(ctx, 'neon', { plan: [], release: false, panel: { ...parsed.directives.panel, draft: { section: parsed.directives.section } } }, { answers: st.tasks.neon });
  assert.equal(out.panel, 'w5#1');
  assert.equal(drawn.length, 0, 'its section is not drawn before it wins');
  const feed = JSON.stringify(r.events);
  assert.ok(!/300-family|three hundred|secret promise/.test(feed), 'neither its point nor its draft reaches the feed');
  assert.ok(r.events.some((e) => e.tag === 'PANEL' && /a panel point is in \(1 of 2, sealed/.test(e.text)));
});

test('B273 review (P1): every seam has its own id: a continued tour gets new seams, an insert keeps them', async () => {
  const r = room();
  const { ctx } = r;
  ctx.config.participants.find((p) => p.id === 'alpha').voice = 'coral';
  Object.assign(ctx, { artifacts: { list: () => [], find: () => null }, view: { get: () => ({ stage: { tab: 'x' } }) }, addressOf: () => null, handFloor: async () => {}, paintMs: 0, clipWaitMs: 5000, floorWaitMs: 300 });
  const tours = [];
  let n = 0;
  ctx.walk = createWalkthrough(ctx, { render: async () => `/audio/s-${++n}.mp3`, clone: async (u) => `${u}-2`, issue: (by, text, url) => { F.onClipIssued(ctx, by, url); }, show: async () => ({ ok: true }), onStep: (t) => tours.push(t) });
  try {
    const plan = [{ show: 'a.md', say: 'One.' }, { show: 'b.md', say: 'Two.', panel: true }];
    ctx.walk.start('alpha', plan, { pace: 'wait' });
    await until(() => tours.length);
    const first = tours.at(-1).steps[1].seam;
    assert.match(first, /^w1#\d+$/);
    ctx.walk.insert('alpha', [{ show: 'c.md', say: 'An answer.' }], { at: 'now' });
    await until(() => tours.at(-1).steps.length === 3);
    assert.equal(tours.at(-1).steps.find((s) => s.panel).seam, first, 'an insert before it keeps its id');
    const prev = ctx.walk.state();
    ctx.walk.start('alpha', plan, { pace: 'wait', continues: { ...prev, id: 'w1', steps: [], by: 'alpha' } });
    await until(() => tours.at(-1).steps.length === 2 && tours.at(-1).steps[1].seam !== first);
    assert.notEqual(tours.at(-1).steps[1].seam, first, 'a continuation never reopens the old seam');
    // the panel keys on it: the old seam's points never come back
    ctx.swarm = createSwarm(ctx);
    const panel = P.createPanel(ctx, { speak: async () => {} });
    const a = await panel.sendPreRead({ id: 'w1', by: 'alpha', at: 0, gap: 0, steps: [{ say: 'One.' }, { say: 'Two.', panel: true, seam: first }] }, 1, 600);
    const b = await panel.sendPreRead({ id: 'w1', by: 'alpha', at: 0, gap: 0, steps: [{ say: 'One.' }, { say: 'Two.', panel: true, seam: 'w1#99' }] }, 1, 600);
    assert.notEqual(a, b);
  } finally { ctx.walk.stop('test'); F.closeFloor(ctx); }
});

test('B273 review (P2): a seam waits for its pre-reads to be sent and its points to be registered', async () => {
  const r = room({ createMs: 150 });
  const { ctx } = r;
  ctx.swarm = createSwarm(ctx); ctx.panelDeliveredGraceMs = 300;
  const panel = P.createPanel(ctx);
  const st = await panel.sendPreRead({ id: 'w6', by: 'alpha', at: 0, gap: 0, steps: [{ say: 'One.' }, { say: 'Two.', panel: true, seam: 'w6#1' }] }, 1, 600);
  await sleep(60);
  assert.equal(st.status, 'prep', 'no task created yet is not "nothing to wait for"');
  await st.dispatched;
  r.tasks.get(st.tasks.codex).status = 'delivered'; // delivered, its point not registered yet (playAnswer comes after)
  await sleep(60);
  assert.equal(st.status, 'prep');
  panel.candidate('codex', CODEX_POINT, st.tasks.codex);
  panel.noPoint(st.tasks.neon); // Neon's block had no point
  await until(() => st.status !== 'prep');
  assert.notEqual(st.status, 'prep');
});

test('B273 review (P2): unreachable seams retire their pre-reads; a vote never waits behind an unfinished pre-read', async () => {
  const r = room();
  const { ctx } = r;
  ctx.swarm = createSwarm(ctx);
  const panel = P.createPanel(ctx);
  const steps = [{ say: 'One.' }, { say: 'Two.', panel: true, seam: 'w7#1' }, { say: 'Three.' }];
  const st = await panel.sendPreRead({ id: 'w7', by: 'alpha', at: 0, gap: 0, steps }, 1, 600);
  await st.dispatched;
  panel.onStep({ id: 'w7', by: 'alpha', at: 2, gap: 0, steps }); // he jumped past it
  await until(() => st.status === 'retired');
  assert.ok(await until(() => Object.values(st.tasks).every((id) => r.tasks.get(id).status === 'cancelled')), 'its pre-reads are cancelled');
  const st2 = await panel.sendPreRead({ id: 'w8', by: 'alpha', at: 0, gap: 0, steps: [{ say: 'One.' }, { say: 'Two.', panel: true, seam: 'w8#1' }] }, 1, 600);
  await st2.dispatched;
  panel.onEnd({ id: 'w8' }); // the tour stopped
  await until(() => st2.status === 'retired');
  assert.ok(await until(() => Object.values(st2.tasks).every((id) => r.tasks.get(id).status === 'cancelled')));
  // the prep window ends with only Codex in: Neon's pre-read is cancelled before the ballots go out
  ctx.panelVoteMs = 1000;
  const st3 = await panel.sendPreRead({ id: 'w9', by: 'alpha', at: 0, gap: 0, steps: [{ say: 'One.' }, { say: 'Two.', panel: true, seam: 'w9#1' }] }, 1, 1.5);
  await st3.dispatched;
  panel.candidate('codex', CODEX_POINT, st3.tasks.codex);
  const v = await openVote(ctx, 'w9#1');
  const ballots = r.created.filter((t) => t.context.vote === v.id);
  assert.equal(r.tasks.get(st3.tasks.neon).status, 'cancelled', 'cancelled before the vote');
  assert.ok(ballots.every((b) => r.created.indexOf(b) > r.created.findIndex((t) => t.id === st3.tasks.neon)));
});

test('B273 review (P2): a winner waiting for the floor is called off when the tour moves; it never speaks later', async () => {
  const r = room();
  const { ctx } = r;
  ctx.swarm = createSwarm(ctx);
  const panel = P.createPanel(ctx, { render: async () => '/audio/neon.mp3' });
  F.giveFloor(ctx, 'director', { by: 'director', why: 'a line' }); // someone else holds it
  const st = await panel.sendPreRead({ id: 'wa', by: 'alpha', at: 0, gap: 0, steps: [{ say: 'One.' }, { say: 'Two.', panel: true, seam: 'wa#1' }] }, 1, 600);
  await st.dispatched;
  panel.candidate('codex', CODEX_POINT, st.tasks.codex); panel.candidate('neon', NEON_POINT, st.tasks.neon);
  const v = await openVote(ctx, 'wa#1');
  await ctx.swarm.voteCast({ id: v.id, scores: { [itemOf(v, /300-family/)]: 9, [itemOf(v, /afternoons/)]: 2, [P.PASS_ITEM]: 1 } }, 'codex');
  await ctx.swarm.voteCast({ id: v.id, scores: { [itemOf(v, /300-family/)]: 9, [itemOf(v, /afternoons/)]: 2, [P.PASS_ITEM]: 1 } }, 'neon');
  await until(() => st.status === 'decided');
  let moved = false;
  const p = panel.seam({ id: 'wa', by: 'alpha', at: 1, steps: [] }, 1, 'wa#1', { aborted: () => moved });
  await until(() => (ctx.floorRequests || []).some((q) => q.who === 'neon'));
  moved = true; // he said next
  await p;
  F.releaseFloor(ctx, 'done'); await sleep(50);
  assert.ok(!r.events.some((e) => e.tag === 'VOICE' && e.src === 'neon'), 'not said after the tour moved');
  assert.ok(!(ctx.floorRequests || []).some((q) => q.who === 'neon'), 'its request withdrawn');
  F.closeFloor(ctx);
});

test('B273: the winners rule: the mean of the other voters, the bar, "go on", the top two in order, compared unrounded', () => {
  const cands = [{ who: 'codex', item: 'A' }, { who: 'neon', item: 'B' }, { who: 'gem', item: 'C' }];
  const ballots = { codex: { scores: { A: 10, B: 8, C: 9, [P.PASS_ITEM]: 2 } }, neon: { scores: { A: 7, B: 10, C: 9, [P.PASS_ITEM]: 2 } }, gem: { scores: { A: 9, B: 8, C: 10, [P.PASS_ITEM]: 2 } } };
  assert.deepEqual(P.pickWinners(ballots, cands, { bar: 7, top: 2 }).map((w) => [w.who, w.score]), [['gem', 9], ['codex', 8]]);
  assert.deepEqual(P.pickWinners(ballots, cands, { bar: 9.5 }), [], 'nothing clears the bar: nobody speaks');
  const pass = { codex: { scores: { A: 9, B: 8, [P.PASS_ITEM]: 9 } }, neon: { scores: { A: 8, B: 9, [P.PASS_ITEM]: 9 } } };
  assert.deepEqual(P.pickWinners(pass, cands.slice(0, 2)), [], '"go on" beats them');
  assert.deepEqual(P.pickWinners({ codex: { scores: { A: 8 } } }, [cands[0]]).map((w) => w.who), ['codex'], 'alone on the panel: its own score');
  // review P3: 6.96 rounds to 7.0 but is under the bar; 7.04 against "go on" at 7 wins
  assert.deepEqual(P.pickWinners({ neon: { scores: { A: 6.96 } } }, [cands[0]], { bar: 7 }), []);
  assert.deepEqual(P.pickWinners({ neon: { scores: { A: 7.04, [P.PASS_ITEM]: 7 } } }, [cands[0]], { bar: 7 }).map((w) => w.score), [7]);
});

function tourRoom() {
  const r = room();
  const { ctx } = r;
  ctx.config.participants.find((p) => p.id === 'alpha').voice = 'coral';
  Object.assign(ctx, { artifacts: { list: () => [], find: () => null }, view: { get: () => ({ stage: { tab: 'alpha-canvas.url' } }) }, addressOf: () => null, handFloor: async () => {}, paintMs: 0, clipWaitMs: 5000, floorWaitMs: 300 });
  return r;
}
const player = (ctx, issued, extra) => { let n = 0; return createWalkthrough(ctx, {
  render: async () => `/audio/say-${++n}.mp3`, clone: async (u) => `${u}-again-${++n}`,
  issue: (by, text, url) => { issued.push(text); F.onClipIssued(ctx, by, url); setTimeout(() => F.onClipFate(ctx, url, 'played'), 10); },
  show: async () => ({ ok: true }), ...extra }); };

test('B273: at a seam with winners the presenter says "Over to the panel." and the panel speaks at once; with none it goes on', async () => {
  const r = tourRoom(); const { ctx } = r;
  const issued = []; const seams = []; let release;
  let winners = [{ who: 'neon', score: 9 }];
  ctx.walk = player(ctx, issued, {
    seamReady: async () => ({ winners }),
    seam: (tour, i, seam) => { seams.push({ i, seam, floor: ctx.floor?.to || null, status: ctx.walk.state().status, why: ctx.walk.state().why }); return new Promise((res) => { release = res; }); },
    seamWanted: () => true,
  });
  try {
    ctx.walk.start('alpha', [{ show: 'a.md', say: 'Slide twenty.' }, { show: 'b.md', say: 'Questions from the panel?', panel: true }, { show: 'c.md', say: 'Thank you.' }, { show: 'd.md', say: 'And the next part.', panel: true }, { show: 'e.md', say: 'The end.' }], { pace: 'auto' });
    await until(() => seams.length === 1);
    assert.deepEqual(issued, ['Slide twenty.', 'Questions from the panel?', PANEL_HANDOFF], 'one short line, then the panel');
    assert.equal(seams[0].floor, null, 'the floor given back'); assert.equal(seams[0].status, 'waiting'); assert.equal(seams[0].why, 'the panel');
    assert.match(seams[0].seam, /^w\d+#\d+$/);
    winners = [];
    release({ winners: [] });
    await until(() => ctx.walk.state()?.status === 'done' || issued.length === 6);
    assert.deepEqual(issued.slice(3), ['Thank you.', 'And the next part.', 'The end.'], 'no winner: no handover line, it just goes on');
    assert.equal(seams.length, 1);
  } finally { ctx.walk.stop('test'); F.closeFloor(ctx); }
});

test('B273 review (P2): a tour stepped by hand (pace wait, next, goto) schedules the panel on every step it enters', async () => {
  const r = tourRoom(); const { ctx } = r;
  const issued = []; const entered = [];
  ctx.walk = player(ctx, issued, { onStep: (t) => entered.push(t.at) });
  try {
    ctx.walk.start('alpha', [{ show: 'a.md', say: 'One.' }, { show: 'b.md', say: 'Two.' }, { show: 'c.md', say: 'Three.', panel: true }, { show: 'd.md', say: 'Four.' }], { pace: 'wait' });
    await until(() => ctx.walk.state()?.status === 'waiting');
    ctx.walk.control('next', { by: 'human' });
    await until(() => entered.includes(1));
    ctx.walk.control('goto', { n: 4, by: 'human' });
    await until(() => entered.includes(3));
    assert.deepEqual(entered, [0, 1, 3]);
  } finally { ctx.walk.stop('test'); F.closeFloor(ctx); }
});

test('B273: the room block takes a panel point and a seam on a step; bad shapes are refused', () => {
  const ok = D.parseDirectives('Ready.\n\n```room\n{"panel":{"point":"The 300-family promise breaks","say":"[thoughtfully] On Swing five the promise and Alfie disagree."},"section":{"title":"Swing 5: the promise","body":"300 families, free, versus a building search"}}\n```');
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.directives.panel.point, 'The 300-family promise breaks');
  assert.ok(ok.directives.section);
  assert.equal(D.parseDirectives('```room\n{"panel":{"point":"none"}}\n```').directives.panel.none, true);
  assert.ok(D.parseDirectives('```room\n{"panel":{"point":"A point"}}\n```').problems.some((p) => /panel\.say/.test(p)), 'a point needs its line');
  assert.ok(D.parseDirectives('```room\n{"panel":{"point":"A","say":"B","tone":"x"}}\n```').problems.some((p) => /panel\.tone/.test(p)));
  const steps = D.parseDirectives('```room\n{"steps":[{"show":"a.md","say":"One."},{"show":"b.md","say":"Two.","panel":true}]}\n```').directives.plan;
  assert.equal(steps[1].panel, true); assert.equal(steps[0].panel, undefined);
  assert.ok(D.parseDirectives('```room\n{"steps":[{"say":"One.","panel":"yes"}]}\n```').problems.some((p) => /panel must be true or false/.test(p)));
});

/* ------------------------------------------------------------------ the server: B273, B274, B275 */
test('S19 server: room.mode, the doubled task (B274), the board kept off the stage mid-tour (B275), a panel point landed', async () => {
  const { startServer } = await import('../server/index.mjs');
  const { doAction, voiceTools } = await import('../server/actions.mjs');
  const { playDirectives } = await import('../server/directives.mjs');
  const dir = path.join(TMP, 'room');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), 'Purpose: S19 room.');
  fs.writeFileSync(path.join(dir, 'artifacts', 'notes.md'), '# Notes\n');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S19 room', room: { ack: false }, mode: 'recording', participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
    { id: 'alpha', kind: 'agent', name: 'Alpha', mode: 'job', runtime: 'claude-code' },
    { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', aliases: ['Codex agent', 'OpenAI', 'Astra'] },
    { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'codex' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 5190 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  const ctx = srv.ctx;
  await ctx.markStarted();
  const DIRECTOR = { channel: 'cli' }; const VOICE = { channel: 'voice' };
  ctx.clipWaitMs = 300; ctx.panelPollMs = 20; // (no app tab plays the clips here: their fate is not waited for)
  try {
    // B273: the start mode from config.json, in the status and the snapshot; the director, Conn and Nic switch it
    assert.equal(ctx.status().mode.mode, 'recording');
    assert.ok(voiceTools(ctx, 'voice').some((t) => t.name === 'set_room_mode'), 'Conn can switch it');
    // S23: an agent in the room may switch it too (agents are first-class); a caller that is not in the room may not
    await assert.rejects(doAction(ctx, 'room.mode', { mode: 'working' }, { channel: 'cli', by: 'stranger' }), /cannot set the room's mode|unknown participant/);
    const w = await doAction(ctx, 'room.mode', { mode: 'working', reason: 'Nic: we are working together' }, VOICE);
    assert.equal(w.mode, 'working'); assert.equal(w.changed, true);
    assert.equal((await doAction(ctx, 'room.mode', { mode: 'recording' }, DIRECTOR)).mode, 'recording');
    await ctx.saveStateNow();
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).mode, 'recording', 'kept across a restart');
    await doAction(ctx, 'room.mode', { mode: 'working' }, DIRECTOR);

    // B274 (17:58:35 and 17:58:39): "Codex, please." made t15; the director's "Nic is calling on you now" 4 s later is t15
    const t15 = (await ctx.tasks.create({ to: 'codex', ask: 'please.', addressedTurn: 'stt:i58' }, 'human')).task;
    const t16 = await doAction(ctx, 'task.create', { to: 'codex', ask: 'Nic is calling on you now: say your panel question aloud, in one sentence, with a [tag]: If every showcase guest wants to bring their child back, who runs those afternoons without adding work for campus staff? Speech only.' }, DIRECTOR);
    assert.equal(t16.task.id, t15.id, 'one task: Codex speaks once');
    assert.equal(t16.deduped, true); assert.match(t16.note, /Nic's own ask/);
    assert.ok(ctx.bus.recent.some((e) => e.tag === 'TASK' && /B274/.test(e.text)));
    // past about 10 s it is a new ask
    ctx.tasks.get(t15.id).created = new Date(Date.now() - 11_000).toISOString();
    const later = await doAction(ctx, 'task.create', { to: 'codex', ask: 'Nic is calling on you now: say your panel question aloud.' }, DIRECTOR);
    assert.notEqual(later.task.id, t15.id);
    // his real ask and a different director ask, within 10 s: two tasks
    const his = (await ctx.tasks.create({ to: 'neon', ask: 'Check the guest pass numbers for Denver.', addressedTurn: 'stt:i59' }, 'human')).task;
    const other = await doAction(ctx, 'task.create', { to: 'neon', ask: 'Draft three names for the play-first idea.' }, DIRECTOR);
    assert.notEqual(other.task.id, his.id);
    const same = await doAction(ctx, 'task.create', { to: 'neon', ask: 'Nic asks: check the Denver guest pass numbers.' }, DIRECTOR);
    assert.equal(same.task.id, his.id, 'his ask, spelled out');
    // review P1: two shared words in otherwise different asks, or another document, are two tasks
    const rev = (await ctx.tasks.create({ to: 'codex', ask: 'Check the revenue forecast.', context: { artifact: 'plan.md' }, addressedTurn: 'stt:i60' }, 'human')).task;
    const guide = await ctx.tasks.create({ to: 'codex', ask: 'Check the revenue forecast.', context: { artifact: 'guide.md' } }, 'director');
    assert.notEqual(guide.task.id, rev.id, 'another document');
    const guide2 = await doAction(ctx, 'task.create', { to: 'codex', ask: 'Write a training guide for the revenue forecast team, with onboarding exercises.' }, DIRECTOR);
    assert.notEqual(guide2.task.id, rev.id, 'another intent');
    const short = (await ctx.tasks.create({ to: 'neon', ask: 'pricing?', addressedTurn: 'stt:i61' }, 'human')).task;
    const other2 = await doAction(ctx, 'task.create', { to: 'neon', ask: 'Draft a launch tweet.' }, DIRECTOR);
    assert.notEqual(other2.task.id, short.id, 'a short real ask is not a bare call');

    // B275 (18:07:21): the director's section during Alpha's tour stays off the stage; asked, it shows
    await ctx.view.change({ focus: 'notes.md' }, 'human', { human: true });
    const realState = ctx.walk.state;
    ctx.walk.state = () => ({ id: 'w2', by: 'alpha', status: 'playing', at: 29, n: 41 });
    try {
      ctx.lastHuman = { text: 'And the right emotions to get the kid excited.', at: Date.now() };
      const s1 = await doAction(ctx, 'board.section', { title: 'Idea from Nic: play first', body: 'Kids who are not at Alpha play Alpha games and lessons with the Alpha AI, Duolingo-style.' }, DIRECTOR);
      assert.equal(s1.focus.applied, false); assert.equal(s1.focus.held, 'walkthrough');
      assert.equal(ctx.view.get().stage.tab, 'notes.md', 'the canvas stays on the stage');
      assert.ok(ctx.bus.recent.some((e) => e.tag === 'LAYOUT' && /kept off the stage \(Alpha's walkthrough is running; B275\)/.test(e.text)));
      ctx.lastHuman = { text: 'Hide the chat, please.', at: Date.now() };
      const s15 = await doAction(ctx, 'board.section', { title: 'Not asked', body: 'A layout ask that is not about the board.' }, DIRECTOR);
      assert.equal(s15.focus.held, 'walkthrough', 'review P2: "hide the chat" is no ask to see the board');
      ctx.lastHuman = { text: 'Claude, show me the board.', at: Date.now() };
      const s2 = await doAction(ctx, 'board.section', { title: 'Second', body: 'Asked to see it.' }, DIRECTOR);
      assert.notEqual(s2.focus?.held, 'walkthrough', 'he asked: it shows');
      assert.equal(ctx.view.get().stage.tab, 'board.excalidraw');
    } finally { ctx.walk.state = realState; }

    // B273: a pre-read and a panel point through the room block, as Neon's job would land it
    const steps = [{ say: 'This all becomes a movement, city by city.', slide: 20 }, { say: 'To start, we need four answers. Questions from the panel?', slide: 23, panel: true, seam: 'w9#1' }];
    ctx.panelMinPrepMs = 0; ctx.panelPollMs = 20;
    const st = await ctx.panel.sendPreRead({ id: 'w9', by: 'alpha', at: 0, gap: 0, steps }, 1, 600);
    await st.dispatched;
    assert.deepEqual(st.members.sort(), ['codex', 'neon']);
    const tn = st.tasks.neon;
    assert.equal(ctx.tasks.get(tn).context.panel, 'w9#1');
    const boardBefore = ctx.artifacts.find('board.excalidraw')?.version;
    const out = await playDirectives(ctx, 'neon', { plan: [], release: false, panel: { point: 'The 300-family promise breaks', say: 'On Swing five the promise and Alfie disagree.', draft: { section: { title: 'Swing 5: the promise', body: '300 families, free, no deposit; Alfie: 300 only starts a building search.' } } } }, { answers: tn });
    assert.equal(out.panel, 'w9#1');
    assert.equal(ctx.artifacts.find('board.excalidraw')?.version, boardBefore, 'its draft is not drawn before it wins');
    assert.ok(!ctx.bus.recent.some((e) => /300-family|Swing 5: the promise/.test(e.text)), 'nothing of it on the feed');
    ctx.panel.candidate('codex', { point: 'Who runs the return afternoons?', say: 'Who runs those afternoons without adding work for campus staff?' }, st.tasks.codex);
    await ctx.view.change({ focus: 'notes.md' }, 'human', { human: true });
    const v = await until(() => [...ctx.swarm.votes.values()].find((x) => x.status === 'open' && x.panel === 'w9#1'));
    const it = (re) => v.items.find((x) => re.test(x));
    await ctx.swarm.voteCast({ id: v.id, scores: { [it(/300-family/)]: 9, [it(/afternoons/)]: 6, [it(/go on/)]: 2 } }, 'codex');
    await ctx.swarm.voteCast({ id: v.id, scores: { [it(/300-family/)]: 10, [it(/afternoons/)]: 6, [it(/go on/)]: 2 } }, 'neon');
    const ready = await ctx.panel.seamReady({ id: 'w9', by: 'alpha', at: 1, steps }, 1, 'w9#1');
    assert.deepEqual(ready.winners.map((x) => x.who), ['neon']);
    const res = await ctx.panel.seam({ id: 'w9', by: 'alpha', at: 1, steps }, 1, 'w9#1');
    assert.deepEqual(res.spoke, ['neon']);
    assert.equal(ctx.view.get().stage.tab, 'board.excalidraw', 'its section drawn and on the stage, at its seam');
    assert.ok(ctx.bus.recent.some((e) => e.src === 'neon' && e.tag === 'VOICE' && /Swing five/.test(e.text)), 'Neon says its point');
    assert.ok(!ctx.bus.recent.some((e) => e.src === 'codex' && e.tag === 'VOICE' && /afternoons/.test(e.text)), 'Codex does not');

    // review P2: a second voice in the room cannot switch the mode; only the host
    ctx.config.participants.push({ id: 'ada', kind: 'voice', name: 'Ada' });
    const { maySetMode } = await import('../server/room-mode.mjs');
    assert.equal(maySetMode(ctx, 'ada'), false); assert.equal(maySetMode(ctx, 'voice'), true);
    ctx.config.participants.pop();

    // review P1: recording holds every way onto the floor: a room block's fast path, a hand-off, an acknowledgement
    const realState2 = ctx.walk.state;
    ctx.walk.state = () => ({ id: 'w2', by: 'alpha', status: 'waiting', at: 3, n: 9 }); // paused between slides, the floor free
    await doAction(ctx, 'room.mode', { mode: 'recording' }, DIRECTOR);
    try {
      ctx.namedTurn = null; ctx.owed?.clear?.();
      if (ctx.floor) F.releaseFloor(ctx, 'test');
      assert.equal(F.giveFloor(ctx, 'neon', { by: 'neon', why: 'test' }), false);
      assert.notEqual(ctx.floor?.to, 'neon');
      const block = playDirectives(ctx, 'neon', { plan: [{ say: 'A point nobody asked for.' }], release: true }, { answers: null });
      await sleep(150);
      assert.notEqual(ctx.floor?.to, 'neon', 'the fast path is closed too');
      assert.ok(!ctx.bus.recent.some((e) => e.tag === 'VOICE' && /nobody asked for/.test(e.text)));
      const hand = await doAction(ctx, 'floor.hand', { to: 'codex', why: 'a point' }, VOICE);
      assert.equal(hand.ok, false); assert.equal(hand.held, 'recording');
      ctx.walk.state = () => ({ id: 'w2', by: 'alpha', status: 'done' }); // the presentation ends: it plays
      F.tryGrant(ctx);
      await until(() => ctx.floor?.to === 'neon' || ctx.bus.recent.some((e) => e.tag === 'VOICE' && /nobody asked for/.test(e.text)), 3000);
      void block;
    } finally { ctx.walk.state = realState2; await doAction(ctx, 'room.mode', { mode: 'working' }, DIRECTOR); }
  } finally { await srv.close(); }
});

/* ------------------------------------------------------------------ the app */
test('B273: the top bar shows the mode and switches it; the app follows the server\'s pushes', () => {
  assert.equal(AM.modeFrom({ mode: 'recording', by: 'director' }), 'recording');
  assert.equal(AM.modeFrom('nonsense'), 'working');
  assert.equal(AM.modeLabel('recording'), 'Recording'); assert.equal(AM.modeLabel('working'), 'Working');
  assert.equal(AM.otherMode('working'), 'recording');
  assert.match(AM.modeHint('recording'), /presenter speaks alone/);
  // B286: two dials, both in the top bar
  assert.deepEqual(AM.dialsFrom({ mode: 'recording' }), { floor: 'presentation', recording: true });
  assert.deepEqual(AM.dialsFrom({ mode: 'working', floor: 'presentation', recording: false }), { floor: 'presentation', recording: false });
  assert.equal(AM.dialsLabel({ floor: 'presentation', recording: true }), 'Presentation · Rec');
  const bar = src('app/src/components/topbar.tsx');
  // S22: no badge; both dials sit in the clock's popover
  assert.doesNotMatch(bar, /<ModePill \/>/); assert.match(bar, /<RoomRows readOnly=\{readOnly\} \/>/);
  assert.match(bar, /setRoomMode\(\{ floor: f as RoomFloor \}\)/); assert.match(bar, /setRoomMode\(\{ recording: v \}\)/);
  const live = src('app/src/lib/live.ts');
  assert.match(live, /case "room-mode":/); assert.match(live, /snap\.room_mode/);
  assert.match(src('app/src/lib/meeting.ts'), /act\("room\.mode"/);
});

test('B273: the playbook and the presenter guide say how the panel works', () => {
  const swarm = src('skill/director/swarm.md');
  assert.match(swarm, /## The panel: when an agent presents \(B273\)/);
  for (const w of [/recording/, /pre-read/, /blind/, /"panel": true/, /never withdrawn after 30 s/]) assert.match(swarm, w);
  const making = src('skill/agent/making.md');
  assert.match(making, /Panel seams \(B273\)/);
  assert.match(src('skill/agent/room-block.md'), /\| `panel` \|/);
});

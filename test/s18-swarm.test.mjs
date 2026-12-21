// S18 (17 Dec, Test 6: naming Conn Live): the swarm round, B254, B255, B261, B262, B265, B266, B267. Words, times and
// turns are Test 6's own (feed.log, tasks.jsonl and the naming ledgers of 2026-12-17-test-6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s18-')));
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const F = await import('../server/floor.mjs');
const TK = await import('../server/tasks.mjs');
const SW = await import('../server/swarm.mjs');
const SP = await import('../server/speech.mjs');
const D = await import('../server/directives.mjs');
const { createDetector, CODES } = await import('../server/diagnose.mjs');
const { fastPath } = await import('../server/thin-host.mjs');
const { briefTemplate, purposeMissing, PURPOSE_TODO } = await import('../server/config.mjs');
const { ADAPTERS, AGENT_MCP, agentMcpEnv } = await import('../server/runtimes.mjs');
const { fetchUrl, FETCH_TOOL } = await import('../server/engines/fetch-mcp.mjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, step = 25) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await sleep(step); } }

// Test 6's roster (config.json): Conn with its misheard names, Codex and Neon with theirs
const PEOPLE = [
  { id: 'human', kind: 'human', name: 'Nic' },
  { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con', 'Khan', 'Kon'], role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', voice: 'cedar' },
  { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex', aliases: ['Codex agent', 'OpenAI', 'Astra'], voice: 'auto' },
  { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'antigravity', aliases: ['Neon agent', 'Neeon', 'Nion'], voice: 'auto' },
];
function room() {
  const events = []; const injects = [];
  const ctx = {
    config: { participants: PEOPLE.map((p) => ({ ...p })) },
    directorId: 'director', humanId: 'human', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { counters: {} }, saveState() {}, now: () => Date.now(), live: () => true, rtState: {},
    nameOf: (id) => PEOPLE.find((p) => p.id === id)?.name || id,
    bus: { emit: (src, tag, text, o) => { const e = { src, tag, text, data: o?.data }; events.push(e); return e; }, push() {}, recent: events },
    inject: (item, respond, o) => injects.push({ text: item, respond, ...o }), sysItem: (x) => x, chatPost: (m) => m,
  };
  // as realtime.mjs routes a spoken turn: who his last turns spoke to (read first), then what this one records
  const turn = (text, at) => {
    const directTo = TK.requestOf(ctx, text)?.to || null;
    const addressee = F.recentAddressee(ctx, text, at, directTo ? [directTo] : null);
    F.onHumanTurn(ctx, text); ctx.humanTurns.at(-1).at = at;
    const target = directTo ? F.turnTarget(ctx, text, [directTo]) : F.agentTarget(ctx, text, F.turnTarget(ctx, text));
    F.noteTurnTarget(ctx, text, addressee ?? (target === null ? F.namedAsk(ctx, text) : target));
    return { addressee, recorded: ctx.humanTurns.at(-1).to };
  };
  return { ctx, events, injects, turn };
}

// ---------- B262: misroutes ----------
test('B262 (15:42:52 to 15:44:29): a remark about what Codex said is not Codex\'s turn; "is it capable? can we find good domains" stays with the room', () => {
  const r = room(); const T = Date.now() - 300_000; const at = (mmss) => T + mmss * 1000;
  try {
    r.turn('So, again, so the principle here is that we create this product where it\'s very easy for a human to think and to be leveraged with agent Live.', at(0));
    r.turn('But, and I think, like, we need to find the right word for it. Like, family live is bad, con live is really not ideal.', at(33));
    r.turn('So you\'ve got some ideas here. Maybe one of us should be doing some proper, like, research on coming up with a good name, looking at the past products that were successful in the past 18 months. Do not, we don\'t want to have an AI slop name.', at(54));
    const voxraft = r.turn('And in, like, what Codex just said, Voxraft is pretty bad. Just to be simple, we could leverage some, like, government play as well. Like, coin.live is not too bad.', at(67));
    assert.notEqual(voxraft.recorded, 'codex', 'Codex named as the subject of a remark: not an address');
    const live = r.turn('Live is a good idea potentially. But again, the whole idea is kind of like awesome experience. To collaborate with agents in real time, talking, seeing things, interacting with things, and even like potentially agent presenting things. So that\'s kind of the spirit here.', at(89));
    assert.notEqual(live.addressee, 'codex', '15:43:14 was steered "This was for Codex, not you"');
    const atrium = r.turn('This is interesting, but I think that atrium.', at(138));
    assert.notEqual(atrium.addressee, 'codex', '15:44:03 likewise');
    const capable = 'We have to see, is it capable? Can we find good domains for that, and I can understand it? And also, it needs to be easy to spell, easy to understand, easy to pronounce. That\'s like part of it, and fairly short.';
    assert.equal(F.recentAddressee(r.ctx, capable, at(160)), null, '15:44:25 handed Codex the floor (unused at 15:44:37): now the host\'s');
    // an address still is one
    r.turn('Codex, I\'ll let you speak now.', at(182));
    assert.equal(r.ctx.humanTurns.at(-1).to, 'codex');
    assert.equal(F.recentAddressee(r.ctx, 'What do you think of the domains?', at(190)), 'codex', 'a follow-up right after addressing Codex is still Codex\'s');
  } finally { F.closeFloor(r.ctx); }
});

test('B262 (15:47:14, 15:47:55, 16:11:26 to 16:11:36): a call to all the agents is the room\'s; "neon has a purple orb" does not make the next turn Neon\'s', () => {
  const r = room(); const T = Date.now() - 300_000;
  try {
    r.turn('Codex, I\'ll let you speak now.', T);
    for (const t of ['Okay, so can we do another round of thinking and brainstorming? Now I think here could be helpful to think about, like, obviously, like the fact that all the agents in the human gather here, like all the things that come with the different angles to it.',
      'Now, what I\'m saying is that we, all the different agents in this room should be going off and brainstorm and try to, like, get different ideas from different spaces and angles and different types of industries.']) {
      assert.equal(F.recentAddressee(r.ctx, t, T + 107_000), null, t.slice(0, 60));
      assert.equal(F.allAgents(t), true);
    }
    assert.equal(F.allAgents('Can Codex check the domains?'), false);
    const r2 = room();
    r2.turn('Could we have like a little circle of sorts?', T + 200_000);
    const orb = r2.turn('Okay, just FYI here, neon has a purple orb, so it should have a purple circle.', T + 241_000);
    assert.notEqual(orb.recorded, 'neon');
    assert.notEqual(F.recentAddressee(r2.ctx, 'So we need to just make sure that, you know, we follow the color of the albs across different artifacts we\'re creating.', T + 251_000), 'neon', '16:11:36 was handed to Neon');
    // a bare summons and a vocative still record the agent
    assert.equal(r2.turn('Neon.', T + 260_000).recorded, 'neon');
    assert.equal(r2.turn('Neon, what is your pick?', T + 270_000).recorded, 'neon');
    F.closeFloor(r2.ctx);
  } finally { F.closeFloor(r.ctx); }
});

// ---------- B266: a pause ----------
test('B266 (15:39:11 to 15:39:19): "Pause for a second" makes the room quiet: Conn\'s reply stopped, the floor held, until he speaks again', async () => {
  const yes = ['Give me a second. Pause for a second.', 'Pause for a second.', 'Yes, this is good. Right now we have Con as I have the Con. Give me a second. Pause for a second.', 'Hold on.', 'One sec.', 'Okay, give me a sec.', 'Bear with me.', 'Conn, pause for a second.', 'Hang on a moment.'];
  const no = ['Can you give me a second version of the doc?', 'Pause the video', 'Give me a minute to think about it, then show the board.', 'wait a second, that is wrong', 'Codex, hold on to that list and check the domains.'];
  for (const t of yes) assert.equal(F.pauseIntent(t), true, t);
  for (const t of no) assert.equal(F.pauseIntent(t), false, t);
  assert.deepEqual(fastPath('Pause for a second.', {}), { actions: [], say: null, rule: 'pause' }, 'the thin host stays silent too');
  const r = room(); const { ctx } = r;
  try {
    F.pauseRoom(ctx, 'Pause for a second.');
    F.pauseRoom(ctx, 'Pause for a second.'); // transcribed three times: one PAUSE line
    assert.equal(r.events.filter((e) => e.tag === 'PAUSE').length, 1);
    assert.match(r.events.find((e) => e.tag === 'PAUSE').text, /quiet until he speaks again/);
    assert.ok(r.injects.some((i) => /Say nothing at all, not even "I'll wait"/.test(i.text) && i.respond === 'no'), 'Conn is steered to silence');
    assert.equal(F.voiceGated(ctx), true, 'every host reply is gated');
    assert.equal(F.floorFree(ctx), false);
    const q = F.requestFloor(ctx, 'director', { line: 'The team board is up on the screen.', why: 'a line to say' });
    assert.equal(q.granted, false, 'the director\'s line waits');
    assert.ok(!ctx.floor);
    F.onHumanSpeech(ctx, true); // he speaks again
    assert.equal(F.roomPaused(ctx), false);
    assert.match(r.events.filter((e) => e.tag === 'PAUSE').at(-1).text, /pause over/);
    F.onHumanSpeech(ctx, false);
    await until(() => ctx.floor?.to === 'director', 3000);
    assert.equal(ctx.floor?.to, 'director', 'its waiting line has the floor once his turn ends');
  } finally { F.closeFloor(ctx); }
});

// ---------- B255: the director's floor is released when no line follows ----------
test('B255 (16:12:46 to 16:13:06): the director\'s next line waited unplayed and it held the floor 22 s; now it is released 3 s after its line', async () => {
  assert.equal(F.FOLLOW_MS, 3000);
  const r = room(); const { ctx } = r; ctx.followMs = 60;
  try {
    F.giveFloor(ctx, 'director', { by: 'voice', why: 'Open a new web artifact to browse band.ai.' });
    F.onClipIssued(ctx, 'director', '/audio/embed.mp3', 'The room can\'t embed a live website yet.');
    F.onClipIssued(ctx, 'director', '/audio/note.mp3', 'Quick note: band dot AI blocks being shown inside another page.');
    F.onClipFate(ctx, '/audio/embed.mp3', 'played');
    assert.equal(ctx.floor?.to, 'director');
    await sleep(150);
    assert.equal(ctx.floor, null, 'its next line never started: the floor went back');
    assert.match(r.events.filter((e) => e.tag === 'FLOOR').at(-1).text, /no line of its followed.*B255/);
    // its next line started in time: it keeps speaking
    F.giveFloor(ctx, 'director', { by: 'voice' });
    F.onClipIssued(ctx, 'director', '/audio/a.mp3', 'Neon and Codex are hunting for more in the background.');
    F.onClipIssued(ctx, 'director', '/audio/b.mp3', 'Here is the shortlist.');
    F.onClipFate(ctx, '/audio/a.mp3', 'played');
    ctx.liveClips.get('/audio/b.mp3').started = true;
    await sleep(150);
    assert.equal(ctx.floor?.to, 'director', 'its second clip plays');
    F.onClipFate(ctx, '/audio/b.mp3', 'played');
    F.releaseFloor(ctx, 'test');
    // a named agent's held stick is not the director's: unchanged
    F.giveFloor(ctx, 'codex', { by: 'voice' });
    F.onClipIssued(ctx, 'codex', '/audio/c1.mp3', 'Atrium works beautifully.');
    F.onClipIssued(ctx, 'codex', '/audio/c2.mp3', 'My pick is Atrium.');
    F.onClipFate(ctx, '/audio/c1.mp3', 'played');
    await sleep(150);
    assert.equal(ctx.floor?.to, 'codex');
  } finally { F.closeFloor(ctx); }
});

// ---------- B267: long director lines ----------
test('B267 (15:51:53 to 15:52:16): a director line past 20 s is split into clips at sentences, nothing cut', () => {
  const said = 'Neon and Codex are hunting for more in the background. Here\'s the shortlist. First, conn dot live. It comes from the naval line \'I have the conn\': the one in command. The product and the host share one name, and the domain is free today. The risk is spelling: people may hear con. Second, Caucus: a closed meeting where a group talks things through and agrees before deciding. Third, Bandstand: a stage for a band of voices, and bandstand dot live is free.';
  const parts = SP.splitSpoken(said, 20_000);
  assert.ok(parts.length >= 2, `${parts.length} parts`);
  assert.equal(parts.join(' '), said.replace(/\s+/g, ' '), 'every word, in order');
  for (const p of parts) assert.ok(SP.spokenMs(p) <= 20_000 || !/[.!?] /.test(p), `${SP.spokenMs(p)} ms: ${p.slice(0, 40)}`);
  assert.deepEqual(SP.splitSpoken('Short line.', 20_000), ['Short line.']);
});

// ---------- B254: the ledger and the vote, pure ----------
test('B254: the ledger merges rows on its key, records who proposed each, sorts by score', () => {
  let { ledger: L, added } = SW.mergeRows(null, [{ Name: 'Bosun', Domain: 'bosun.live', Angle: 'sailing' }, { Name: 'Chef', Domain: 'chef.live' }], { by: 'codex', columns: ['Name', 'Score', 'Domain', 'Angle'] });
  assert.equal(added, 2); assert.equal(L.key, 'Name');
  ({ ledger: L } = SW.mergeRows(L, [{ name: 'bosun', Score: '7' }, { Name: 'Slot', Score: '9', Angle: 'newsrooms' }], { by: 'neon' }));
  const bosun = L.rows.find((r) => r.cells.Name === 'Bosun');
  assert.deepEqual(bosun.by, ['codex', 'neon'], 'first proposer first');
  assert.equal(bosun.cells.Domain, 'bosun.live'); assert.equal(bosun.cells.Score, '7');
  assert.deepEqual(SW.sortedRows(L).map((r) => r.cells.Name), ['Slot', 'Bosun', 'Chef']);
  const md = SW.renderLedger(L, { title: 'Naming ledger', nameOf: (id) => ({ codex: 'Codex', neon: 'Neon' }[id]) });
  assert.match(md, /\| # \| Name \| Score \| Domain \| Angle \| Proposed by \|/);
  assert.match(md, /\| 2 \| Bosun \| 7 \| bosun\.live \| sailing \| Codex, Neon \|/);
  assert.equal(SW.ledgerName('naming-ledger'), 'naming-ledger.md'); assert.equal(SW.ledgerName('../x.md'), null); assert.equal(SW.ledgerName('board.excalidraw'), null);
  assert.ok(SW.checkRows([{}]).problems.length);
});

test('B254: a blind vote tallies by mean, then total, and names each voter\'s score (vote 1, 16:07:43 to 16:07:54)', () => {
  const v = { id: 'v1', items: ['Stagedoor', 'Flyloft', 'Slot', 'Bandstand', 'Take'], voters: ['codex', 'neon', 'director'], blind: true, scale: 10, ballots: {} };
  v.ballots.codex = { scores: SW.checkScores(v.items, { Stagedoor: 8, Flyloft: 6, Slot: 4, Bandstand: 9, Take: 6 }).scores };
  v.ballots.neon = { scores: SW.checkScores(v.items, { stagedoor: 7, FLYLOFT: 6, Slot: 7, Bandstand: 8, Take: 9 }).scores, note: 'Take is the cleanest everyday word.' };
  assert.ok(SW.checkScores(v.items, { Rim: 3 }).problems[0].includes('not an item'));
  assert.ok(SW.checkScores(v.items, { Slot: 42 }).problems[0].includes('0 to 10'));
  const rows = SW.tally(v);
  assert.equal(rows[0].item, 'Bandstand'); assert.equal(rows[0].mean, 8.5); assert.equal(rows[0].total, 17);
  const text = SW.tallyText(v, rows, (id) => ({ codex: 'Codex', neon: 'Neon', director: 'Claude' }[id]));
  assert.match(text, /\*\*Vote v1\*\* \(blind, 2 of 3 voted; no ballot from Claude\)/);
  assert.match(text, /1\. \*\*Bandstand\*\* 8\.5 avg, 17 total \(Co 9, Ne 8\)/);
  assert.match(text, /_Neon: Take is the cleanest everyday word\._/);
  assert.match(SW.ballotAsk(v), /Blind vote v1: rate EVERY item.*```room\n\{"vote":\{"id":"v1"/s);
});

test('B254: an agent idle for 30 s while the director has an open goal is flagged once per idle stretch', () => {
  assert.equal(CODES['agent-idle'], 'B254');
  const det = createDetector({ human: 'human', host: 'voice', director: 'director', agents: ['director', 'codex', 'neon'], nameOf: (id) => ({ codex: 'Codex', neon: 'Neon' }[id] || id) });
  const t0 = Date.parse('2026-12-17T15:47:00Z'); const ts = (s) => new Date(t0 + s * 1000).toISOString();
  assert.deepEqual(det.tick(t0 + 60_000), [], 'no goal: nobody is flagged');
  det.push({ ts: ts(0), src: 'director', tag: 'GOAL', data: { goal: { id: 'g1', status: 'open', text: 'Name the product: short, sayable, a free domain' } } });
  det.push({ ts: ts(1), src: 'director', tag: 'TASK', data: { task: { id: 't6', to: 'codex', status: 'working' } } });
  let hits = det.tick(t0 + 31_000);
  assert.deepEqual(hits.map((h) => h.data.who), ['neon']);
  assert.match(hits[0].text, /Neon has had no task for 31 s while the goal is open/);
  assert.deepEqual(det.tick(t0 + 45_000), [], 'once per idle stretch');
  det.push({ ts: ts(40), src: 'job:j6', tag: 'TASK', data: { task: { id: 't6', to: 'codex', status: 'delivered' } } });
  assert.deepEqual(det.tick(t0 + 69_000), []);
  assert.deepEqual(det.tick(t0 + 71_000).map((h) => h.data.who), ['codex']);
  det.push({ ts: ts(72), src: 'director', tag: 'GOAL', data: { goal: { id: 'g1', status: 'done' } } });
  det.push({ ts: ts(73), src: 'director', tag: 'TASK', data: { task: { id: 't7', to: 'neon', status: 'working' } } });
  det.push({ ts: ts(74), src: 'job', tag: 'TASK', data: { task: { id: 't7', to: 'neon', status: 'delivered' } } });
  assert.deepEqual(det.tick(t0 + 200_000), [], 'goal done: nothing');
});

// ---------- B261: the fetch tool and where answers land, pure ----------
test('B261 (15:53:14, "no HTTP/RDAP client"): Antigravity jobs get the room\'s fetch tool, keyless, public internet only', async () => {
  assert.deepEqual(Object.keys(AGENT_MCP), ['exa', 'fetch']);
  assert.deepEqual(ADAPTERS.antigravity.defaultMcp, ['fetch']);
  assert.deepEqual(agentMcpEnv(['fetch']), { names: ['fetch'], env: {}, missing: [] });
  const a = ADAPTERS.antigravity.args({ prompt: 'p', cwd: '/c', state: '/st', mcp: ['fetch'] });
  assert.deepEqual(a.filter((x, i) => a[i - 1] === '--mcp'), ['fetch']);
  assert.equal(FETCH_TOOL.name, 'fetch_url'); assert.match(FETCH_TOOL.description, /rdap/i);
  assert.match((await fetchUrl({ url: 'http://127.0.0.1:4482/api/room' })).text, /private or local address/);
  assert.equal((await fetchUrl({ url: 'https://example.org', method: 'POST' })).isError, true);
  const fake = async () => new Response('{"objectClassName":"domain","ldhName":"conn.live"}', { status: 200, headers: { 'content-type': 'application/rdap+json' } });
  const r = await fetchUrl({ url: 'https://rdap.org/domain/conn.live' }, { fetchImpl: fake });
  assert.equal(r.isError, false); assert.match(r.text, /^HTTP 200 application\/rdap\+json\n\n\{"objectClassName":"domain"/);
  const html = async () => new Response('<html><script>x()</script><h1>Band</h1><p>Agent rooms &amp; more</p></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  assert.match((await fetchUrl({ url: 'https://www.band.ai' }, { fetchImpl: html })).text, /Band\s+Agent rooms & more/);
});

test('B261: the agy bridge offers the fetch server to ACP and allows its tool; the server answers over MCP', async () => {
  const bridge = path.join(ROOT, 'server/engines/agy-acp.mjs');
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'agy-')));
  const r = await new Promise((resolve) => {
    const c = spawn(process.execPath, [bridge, '--state', path.join(d, 'eng'), '--allow', d, '--mcp', 'fetch', '--', 'MCPCALL fetch fetch_url'], {
      env: { ...process.env, CONN_LIVE_AGY: path.join(ROOT, 'test/fixtures/fake-agy.mjs'), FAKE_AGY_MCP: path.join(d, 'mcp.json') } });
    let o = ''; c.stdout.on('data', (x) => { o += x; });
    c.on('close', (code) => resolve({ code, lines: o.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) }));
  });
  assert.equal(r.code, 0, JSON.stringify(r.lines.at(-1)));
  assert.equal(r.lines.at(-1).text, 'MCP ok: fetch/fetch_url');
  const servers = JSON.parse(fs.readFileSync(path.join(d, 'mcp.json'), 'utf8'));
  assert.deepEqual(servers, [{ name: 'fetch', command: process.execPath, args: [path.join(ROOT, 'server/engines/fetch-mcp.mjs')], env: [] }]);
  // the server itself, over stdio
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 's18-test', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'server/engines/fetch-mcp.mjs')] }));
  try {
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name), ['fetch_url']);
    const out = await client.callTool({ name: 'fetch_url', arguments: { url: 'http://localhost:9/' } });
    assert.equal(out.isError, true); assert.match(out.content[0].text, /refused/);
  } finally { await client.close(); }
});

test('B261 and B254: the room block takes "ledger" and "vote"; unknown shapes are refused', () => {
  const ok = D.parseDirectives('Round 4 done.\n\n```room\n{"ledger":{"name":"naming-ledger.md","columns":["Name","Domain"],"rows":[{"Name":"Bosun","Domain":"bosun.live"}]}}\n```');
  assert.deepEqual(ok.problems, []); assert.equal(ok.directives.ledger.name, 'naming-ledger.md');
  const vote = D.parseDirectives('Bandstand: vivid.\n```room\n{"vote":{"id":"v2","scores":{"conn.live":9,"Bandstand":8}}}\n```');
  assert.deepEqual(vote.directives.vote, { id: 'v2', scores: { 'conn.live': 9, Bandstand: 8 } });
  assert.ok(D.parseDirectives('```room\n{"vote":{"scores":{"a":"nine"}}}\n```').problems.some((p) => /vote.scores/.test(p)));
  assert.ok(D.parseDirectives('```room\n{"ledger":{"name":"x.md","rows":[],"by":"me"}}\n```').problems.length >= 2);
});

test('B265: a new room\'s brief asks for its purpose and a cast chosen for it', () => {
  const b = briefTemplate({ title: 'Naming Conn Live' });
  assert.match(b, /^# Naming Conn Live\n\nPurpose: TODO/);
  assert.match(b, /Cast \(chosen for this purpose and the agenda, never copied from another room/);
  assert.equal(purposeMissing(b), true);
  assert.equal(purposeMissing(briefTemplate({ title: 'x', purpose: 'Name the product before it goes open source' })), false);
  assert.equal(purposeMissing('# Brief\n\nNo purpose here.'), true);
  assert.ok(PURPOSE_TODO.startsWith('TODO'));
  const skill = fs.readFileSync(path.join(ROOT, 'skill/SKILL.md'), 'utf8');
  assert.match(skill, /Cast every room from its agenda/); assert.match(skill, /director\/swarm\.md/); assert.match(skill, /never blocks/i);
  const swarm = fs.readFileSync(path.join(ROOT, 'skill/director/swarm.md'), 'utf8');
  for (const w of ['ledger.append', 'vote.open', 'swarm.goal', 'every 20 s', 'naming']) assert.ok(swarm.includes(w), w);
  assert.ok(!/\u2014/.test(swarm + skill), 'no em dashes');
});

// ---------- the server ----------
test('S18 server: fan-out tasks, the ledger, a blind vote with a job\'s ballot, goals, job answers, a paused room, a split line', async () => {
  const { startServer } = await import('../server/index.mjs');
  const { doAction } = await import('../server/actions.mjs');
  const { landResult } = await import('../server/named-agents.mjs');
  const dir = path.join(TMP, 'room');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), '# Naming\n\nPurpose: name the product before it goes open source.');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S18 room', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
    { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex' },
    { id: 'scout', kind: 'agent', name: 'Scout', mode: 'job', runtime: 'claude-code' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 5180 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  const ctx = srv.ctx;
  await ctx.markStarted();
  ctx.sayHoldGraceMs = 50;
  const DIRECTOR = { channel: 'cli' }; const HUMAN = { channel: 'app' };
  const ev = (tag, pred = () => true) => ctx.bus.recent.filter((e) => e.tag === tag && pred(e));
  try {
    assert.equal(ev('FLAG', (e) => e.data?.diagnose === 'no-purpose').length, 0, 'the brief has its purpose');

    // B254: one ask, every agent at once, one task each
    const fan = await doAction(ctx, 'task.create', { to: ['codex', 'Scout'], ask: 'Round 3 of naming: find short real words in aviation, theatre and newsrooms. FAKEROOM:{"release":true}' }, DIRECTOR);
    assert.equal(fan.fanout, true); assert.equal(fan.ids.length, 2); assert.notEqual(fan.ids[0], fan.ids[1]);
    assert.deepEqual(fan.tasks.map((x) => x.to), ['codex', 'scout'], 'names become ids');
    await assert.rejects(doAction(ctx, 'task.create', { to: ['codex', 'nobody'], ask: 'x' }, DIRECTOR), /"nobody" is not an agent/);
    // B261: plain answer text before a room block with no chat field always posts (vote 2, 16:10:18)
    const posted = await until(() => ev('CHAT', (e) => e.src === 'codex' && /fake answer/.test(e.text)).length);
    assert.ok(posted, 'Codex\'s plain answer is in the chat');

    // B254: the ledger, from the director and from a job's room block
    const l1 = await doAction(ctx, 'ledger.append', { name: 'naming-ledger', columns: ['Name', 'Score', 'Domain'], rows: [{ Name: 'Bandstand', Domain: 'bandstand.live' }, ['Stagedoor', '', 'stagedoor.dev']] }, DIRECTOR);
    assert.deepEqual([l1.ledger, l1.added, l1.rows], ['naming-ledger.md', 2, 2]);
    const played = await D.playDirectives(ctx, 'codex', { plan: [], release: false, ledger: { name: 'naming-ledger.md', rows: [{ Name: 'bandstand', Score: '8' }, { Name: 'Bosun', Domain: 'bosun.live' }] } });
    assert.equal(played.ledger, 'naming-ledger.md');
    const md = fs.readFileSync(path.join(dir, 'artifacts', 'naming-ledger.md'), 'utf8');
    assert.match(md, /\| 1 \| Bandstand \| 8 \| bandstand\.live \| Claude, Codex \|/);
    assert.match(md, /Bosun \|  \| bosun\.live \| Codex \|/);
    assert.ok(fs.existsSync(path.join(dir, 'ledgers', 'naming-ledger.json')));

    // B254: a blind vote; Codex's ballot comes back from its job as a room block "vote", Claude casts its own and Nic's
    const v = await doAction(ctx, 'vote.open', { title: 'FAKEROOM:{"vote":{"id":"v1","scores":{"Bandstand":8,"Stagedoor":6}}}', items: ['Bandstand', 'Stagedoor'], voters: ['codex', 'director', 'human'], ledger: 'naming-ledger.md' }, DIRECTOR);
    assert.equal(v.vote, 'v1'); assert.ok(v.ballots.codex, 'Codex got its ballot as a task');
    await until(() => ev('VOTE', (e) => e.data?.status === 'cast' && e.data.voter === 'codex').length);
    const cast = ev('VOTE', (e) => e.data?.status === 'cast' && e.data.voter === 'codex')[0];
    assert.ok(cast, 'Codex voted through its room block');
    assert.equal(cast.data.scores, undefined, 'blind: no scores on the record before the tally');
    assert.ok(!ev('CHAT', (e) => e.src === 'codex' && /Bandstand.?8/.test(e.text)).length, 'its ballot was not posted');
    await assert.rejects(doAction(ctx, 'vote.cast', { id: 'v1', voter: 'codex', scores: { Bandstand: 1 } }, DIRECTOR), /cannot cast Codex's vote/);
    await doAction(ctx, 'vote.cast', { id: 'v1', scores: { Bandstand: 9, Stagedoor: 7 } }, DIRECTOR);
    const last = await doAction(ctx, 'vote.cast', { id: 'v1', voter: 'human', scores: { Bandstand: 7, Stagedoor: 8 } }, DIRECTOR);
    assert.equal(last.tally[0].item, 'Bandstand'); assert.equal(last.tally[0].mean, 8);
    const tallyLine = ev('CHAT', (e) => e.data?.vote === 'v1')[0];
    assert.ok(tallyLine && /Vote v1/.test(tallyLine.data.msg.text) && /Bandstand\*\* 8 avg/.test(tallyLine.data.msg.text), tallyLine?.text);
    assert.match(fs.readFileSync(path.join(dir, 'artifacts', 'naming-ledger.md'), 'utf8'), /\| 1 \| Bandstand \| 8 \|/, 'the tally is the ledger\'s score');
    assert.equal((await doAction(ctx, 'vote.list', {}, DIRECTOR)).votes[0].status, 'closed');
    // (merge with fix/s18-board) the tally is a board section: cards, scores, a circle on each voter's top pick
    const board = await until(() => { const f = path.join(dir, 'artifacts', 'board.excalidraw'); return fs.existsSync(f) && fs.readFileSync(f, 'utf8'); }, 4000);
    assert.ok(board && /Vote v1/.test(board), 'the tally section is on the board');
    assert.ok(ev('ACTION', (e) => e.data?.action === 'board.section' && /Vote v1/.test(e.data?.args?.title || '')).length);

    // B254: the goal, and the live idle check on the director's watch
    await assert.rejects(doAction(ctx, 'swarm.goal', { intent: 'x' }, { channel: 'cli', by: 'codex' }), /only the director/);
    const g = await doAction(ctx, 'swarm.goal', { intent: 'Name the product: short, sayable, a free domain' }, DIRECTOR);
    assert.equal(g.goal.status, 'open');
    const idle = ctx.diagnose.detector.tick(Date.now() + 31_000).filter((h) => h.code === 'agent-idle').map((h) => h.data.who);
    assert.ok(idle.includes('scout') && !idle.includes('director'), JSON.stringify(idle));
    await doAction(ctx, 'swarm.goal', { id: g.goal.id, done: true }, DIRECTOR);

    // B261: an ask for the chat never becomes a file; text beside a room block artifact is the chat answer, not a 2nd file
    const codex = ctx.config.participants.find((p) => p.id === 'codex');
    const long = `**My pick is Voxraft.** Short, distinctive. ${'- **Talkloom**: weaving conversation into tangible work. '.repeat(30)}`;
    const files = () => ctx.artifacts.list().map((a) => a.id).sort();
    const before = files();
    const chatTask = { id: 't90', from: 'director', to: 'codex', ask: 'Naming brainstorm. Propose 6 short names in chat with a one-line reason each.', expects: { kind: 'other' } };
    let x = await landResult(ctx, codex, chatTask, long);
    assert.equal(x.artifact, undefined); assert.ok(x.summary.length > 900, 'the whole answer, in the chat');
    const ledgerTask = { id: 't91', from: 'director', to: 'codex', ask: 'Naming pipeline, run your own slice.', expects: { kind: 'other' } };
    x = await landResult(ctx, codex, ledgerTask, `Saved 42 scored names. ${'Slot leads. '.repeat(120)}\n\n\`\`\`room\n{"ledger":{"name":"naming-ledger.md","rows":[{"Name":"Slot","Score":"7"}]}}\n\`\`\``);
    assert.equal(x.artifact, undefined, 'no saved-42-scored-names-across.md beside the ledger');
    x = await landResult(ctx, codex, { ...ledgerTask, id: 't92' }, 'Take is the cleanest word.\n```room\n{"vote":{"id":"v1","scores":{"Bandstand":8}}}\n```');
    assert.equal(x.summary, ''); assert.equal(x.directives.vote.note, 'Take is the cleanest word.');
    assert.deepEqual(files(), before, 'no file was written');

    // B266: while he asked for a moment the director's line waits in order, and it plays once he has spoken again
    F.pauseRoom(ctx, 'Pause for a second.');
    const held = await doAction(ctx, 'room.say', { text: 'The team board is up on the screen.' }, DIRECTOR);
    assert.equal(held.spoken, false); assert.match(held.note, /asked for a moment/);
    F.onHumanSpeech(ctx, true); F.onHumanSpeech(ctx, false);
    assert.ok(await until(() => ev('VOICE', (e) => e.src === 'director' && /team board is up/.test(e.text)).length, 4000), 'said after the pause');

    // B267: the director's 40 s shortlist walkthrough goes as clips in a row, nothing cut
    await until(() => !ctx.floor, 4000);
    const walk = 'Neon and Codex are hunting for more in the background. Here\'s the shortlist. First, conn dot live. It comes from the naval line, I have the conn: the one in command. The product and the host share one name, and the domain is free today. The risk is spelling: people may hear con. Second, Caucus: a closed meeting where a group talks things through and agrees before deciding. The catch is that the word is unfamiliar outside America. Third, Bandstand: a stage for a band of voices, easy to say and to spell.';
    const n0 = ev('VOICE', (e) => e.src === 'director').length;
    const out = await doAction(ctx, 'room.say', { text: walk }, DIRECTOR);
    assert.ok(out.split >= 2 && out.spoken, JSON.stringify(out));
    const voiced = ev('VOICE', (e) => e.src === 'director').slice(n0).map((e) => e.text);
    assert.equal(voiced.length, out.split); assert.equal(voiced.join(' '), walk.replace(/\s+/g, ' '));
    assert.ok(!ev('SPEECH', (e) => e.data?.capped && e.src === 'director' && Date.parse(e.ts) > Date.now() - 5000).length, 'not capped');
    assert.ok(ev('SPEECH', (e) => e.data?.split === out.split).length);
  } finally { await srv.close(); }
});

test('B265: a room with no purpose is flagged on the director\'s watch at start', async () => {
  const { startServer } = await import('../server/index.mjs');
  const dir = path.join(TMP, 'room-nopurpose');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), briefTemplate({ title: 'Copied room' }));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'Copied room', participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }, { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 5195 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  try {
    const f = await until(() => srv.ctx.bus.recent.find((e) => e.tag === 'FLAG' && e.data?.diagnose === 'no-purpose'), 3000);
    assert.ok(f); assert.match(f.text, /room has no purpose.*B265/);
  } finally { await srv.close(); }
});

// ---------- the review round (Codex, 17 Dec): 8 P1, 15 P2, 2 P3 ----------
test('S18 review P2: pauses need a real ask (no negation, no question about one, a name only as a vocative)', () => {
  for (const t of ['Never pause.', 'No pause.', 'What pause?', 'Do not pause for a second.', 'Neon pause for a second']) assert.equal(F.pauseIntent(t), false, t);
  for (const t of ['Conn, pause for a second.', 'Can you pause for a second?', 'Hold on.']) assert.equal(F.pauseIntent(t), true, t);
});

test('S18 review P1: a split line is queued in one request: a grant on the first part never loses the others', async () => {
  const r = room(); const { ctx } = r; const spoken = [];
  ctx.floorSpeak = (by, text, o) => { spoken.push([by, text, o.task || null]); return Promise.resolve({ ok: true }); };
  try {
    F.requestFloor(ctx, 'codex', { line: 'Codex waits too.' }); // someone else waits: the queue path
    F.releaseFloor(ctx, 'x');
    const q = F.requestFloor(ctx, 'director', { lines: ['Part one.', 'Part two.', 'Part three.'], task: 't9', answers: 't9' });
    assert.ok(q.granted !== undefined);
    const lines = ctx.floorRequests.find((x) => x.who === 'director')?.lines || [];
    await until(() => ctx.floor?.to === 'director' || lines.length === 3, 3000);
    if (ctx.floor?.to === 'director') { await until(() => spoken.filter(([b]) => b === 'director').length === 3, 3000); assert.deepEqual(spoken.filter(([b]) => b === 'director').map((x) => x[1]), ['Part one.', 'Part two.', 'Part three.']); }
    else assert.deepEqual(lines.map((l) => [l.text, l.task]), [['Part one.', 't9'], ['Part two.', 't9'], ['Part three.', 't9']], 'all three in the queue, each with its task');
    assert.equal(lines.filter((l) => l.answers).length <= 1, true, 'only the first settles the answer');
  } finally { F.closeFloor(ctx); }
});

test('S18 review P2: the hold covers every clip of a split line; the follow timer leaves a walkthrough started meanwhile alone', async () => {
  const f = { auto: true, clipMs: 20_000, lens: new Map([['/a', 20_000], ['/b', 20_000], ['/c', 20_000]]) };
  assert.equal(F.holdWait(f), 75_000, 'three clips of 20 s in a row, plus the margin (was 45 s)');
  const r = room(); const { ctx } = r; ctx.followMs = 60;
  try {
    F.giveFloor(ctx, 'director', { by: 'voice' });
    F.onClipIssued(ctx, 'director', '/audio/1.mp3', 'One.'); F.onClipIssued(ctx, 'director', '/audio/2.mp3', 'Two.');
    F.onClipFate(ctx, '/audio/1.mp3', 'played');
    ctx.walk = { state: () => ({ by: 'director', status: 'playing' }), running: () => true }; // it started a tour within the 3 s
    await sleep(150);
    assert.equal(ctx.floor?.to, 'director');
  } finally { F.closeFloor(ctx); }
});

test('S18 review P2: a long chat answer is posted whole, in parts; a remote agent cannot vote; a ballot fails closed', async () => {
  const { chatWhole, landResult } = await import('../server/named-agents.mjs');
  const long = Array.from({ length: 120 }, (_, i) => `Name ${i}: a reason that is long enough to count here.`).join('\n\n');
  const w = chatWhole(long, {});
  assert.ok(w.summary.length <= 3800); assert.ok(w.directives.chat.every((c) => c.length <= 2000));
  assert.equal([w.summary, ...w.directives.chat].join('\n\n').replace(/\s+/g, ' '), long.replace(/\s+/g, ' '), 'nothing lost');
  const ev = []; const stub = { config: { participants: [{ id: 'remo', kind: 'agent', name: 'Remo', mode: 'job', remote: true }, { id: 'director', kind: 'agent', mode: 'director' }] }, directorId: 'director', nameOf: (x) => x, bus: { emit: (...a) => ev.push(a) } };
  await assert.rejects(SW.createSwarm(stub).voteOpen({ items: ['a', 'b'], voters: ['remo'] }, 'director'), /remote agent and cannot cast/);
  // a ballot job: plain scores, a block without a vote, a vote with a say, another round's vote: none counted, nothing posted
  const p = { id: 'neon', name: 'Neon' }; const t = { id: 't40', context: { vote: 'v3' }, ask: 'Blind vote v3' };
  const ctx = { bus: { emit: (...a) => ev.push(a) }, tasks: { writeFailed: async () => null } };
  for (const bad of ['conn.live=3, Bandstand=8', 'ok\n```room\n{"release":true}\n```', '```room\n{"vote":{"id":"v3","scores":{"a":1}},"say":"I vote a"}\n```', '```room\n{"vote":{"id":"v2","scores":{"a":1}}}\n```']) {
    const x = await landResult(ctx, p, t, bad);
    assert.equal(x.summary, ''); assert.ok(x.ballot_invalid, bad); assert.equal(x.directives, undefined, 'nothing is played');
  }
  const ok = await landResult(ctx, p, t, 'A is cleaner.\n```room\n{"vote":{"scores":{"a":7,"b":5}}}\n```');
  assert.deepEqual(ok.directives.vote, { id: 'v3', scores: { a: 7, b: 5 }, note: 'A is cleaner.', complete: true });
  assert.equal(ok.summary, '');
});

test('S18 review: the server (sealed ballots, ledger safety, ballot dedupe, pause before routing and for the holder, split lines, purpose on attach)', async () => {
  const { startServer } = await import('../server/index.mjs');
  const { doAction } = await import('../server/actions.mjs');
  const { playDirectives } = D;
  const dir = path.join(TMP, 'room-review');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), briefTemplate({ title: 'Review room' })); // no purpose: flagged at start and on attach
  fs.writeFileSync(path.join(dir, 'artifacts', 'memo.md'), '# Memo\n\nThe human wrote this.\n');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'Review room', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
    { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex' },
    { id: 'scout', kind: 'agent', name: 'Scout', mode: 'job', runtime: 'claude-code' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 5210 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  const ctx = srv.ctx; await ctx.markStarted(); ctx.sayHoldGraceMs = 50;
  const DIRECTOR = { channel: 'cli' };
  const ev = (tag, pred = () => true) => ctx.bus.recent.filter((e) => e.tag === tag && pred(e));
  try {
    // P2: the missing purpose is said again when the director's watch attaches
    await until(() => ev('FLAG', (e) => e.data?.diagnose === 'no-purpose').length === 1, 3000);
    await doAction(ctx, 'director.ping', { watch: true }, DIRECTOR);
    assert.equal(await until(() => ev('FLAG', (e) => e.data?.diagnose === 'no-purpose').length === 2, 3000), true);

    // P1: a ledger never writes over a document, nor over an edit made outside it
    ctx.artifacts.rescan?.();
    await until(() => ctx.artifacts.find('memo.md'), 3000);
    await assert.rejects(doAction(ctx, 'ledger.append', { name: 'memo.md', rows: [{ Name: 'X' }] }, DIRECTOR), /already exists and is not a ledger/);
    assert.match(fs.readFileSync(path.join(dir, 'artifacts', 'memo.md'), 'utf8'), /The human wrote this/);
    await doAction(ctx, 'ledger.append', { name: 'names.md', title: 'Our names', columns: ['Choice', 'Rating'], rows: [{ Choice: 'Bandstand' }] }, DIRECTOR);
    assert.equal((await D.playDirectives(ctx, 'codex', { plan: [], release: false, ledger: { name: 'names.md', rows: [{ Choice: 'Take' }] } })).ledger, 'names.md'); // (a job's block: Codex has no live session here)
    assert.match(fs.readFileSync(path.join(dir, 'artifacts', 'names.md'), 'utf8'), /^# Our names/, 'P3: the title stays');
    await ctx.artifacts.write('other.md', '# hand-made', 'human');
    await doAction(ctx, 'ledger.append', { name: 'edited.md', rows: [{ Name: 'A' }] }, DIRECTOR);
    await ctx.artifacts.write('edited.md', '# Nic edited this table by hand', 'human');
    await assert.rejects(doAction(ctx, 'ledger.append', { name: 'edited.md', rows: [{ Name: 'B' }] }, DIRECTOR), /edited outside the ledger/);
    assert.match(fs.readFileSync(path.join(dir, 'artifacts', 'edited.md'), 'utf8'), /edited this table by hand/);
    // P1: a refused write leaves the ledger as it was: its rows never surface later
    const real = ctx.artifacts.write; ctx.artifacts.write = async () => { throw Object.assign(new Error('artifacts/names.md is leased to Scout'), { status: 423 }); };
    await assert.rejects(doAction(ctx, 'ledger.append', { name: 'names.md', rows: [{ Choice: 'Rejected row' }] }, DIRECTOR), /leased/);
    ctx.artifacts.write = real;
    await doAction(ctx, 'ledger.append', { name: 'names.md', rows: [{ Choice: 'Stagedoor' }] }, DIRECTOR);
    const names = fs.readFileSync(path.join(dir, 'artifacts', 'names.md'), 'utf8');
    assert.doesNotMatch(names, /Rejected row/); assert.doesNotMatch(fs.readFileSync(path.join(dir, 'ledgers', 'names.json'), 'utf8'), /Rejected row/);
    // P2: an unreadable ledger is an error, never a fresh one
    fs.writeFileSync(path.join(dir, 'ledgers', 'broken.json'), '{ not json');
    await assert.rejects(doAction(ctx, 'ledger.append', { name: 'broken.md', rows: [{ Name: 'A' }] }, DIRECTOR));
    assert.equal(fs.readFileSync(path.join(dir, 'ledgers', 'broken.json'), 'utf8'), '{ not json');
    // P2: a failed ledger directive is a failed delivery: nothing said after it
    const said0 = ev('VOICE', (e) => e.src === 'codex').length;
    const out = await playDirectives(ctx, 'codex', { plan: [{ say: 'My rows are in.' }], release: false, ledger: { name: 'memo.md', rows: [{ Name: 'X' }] } }, { floor: true });
    assert.equal(out.failed, 'ledger'); assert.equal(ev('VOICE', (e) => e.src === 'codex').length, said0, 'not said');
    assert.ok(ctx.chatList().some((m) => /rows were not added to memo\.md/.test(m.text)));

    // P2: the tally goes into the ledger's own key and score columns, as saved, after a restart; proposers untouched
    const { createSwarm } = SW;
    ctx.swarm = createSwarm(ctx); // a restart: nothing in memory
    const v = await doAction(ctx, 'vote.open', { items: ['Bandstand', 'Take'], voters: ['director'], ledger: 'names.md', dispatch: false }, DIRECTOR);
    await doAction(ctx, 'vote.cast', { id: v.vote, scores: { Bandstand: 9, Take: 6 } }, DIRECTOR);
    const L = JSON.parse(fs.readFileSync(path.join(dir, 'ledgers', 'names.json'), 'utf8'));
    assert.equal(L.key, 'Choice'); assert.ok(!L.columns.includes('Name') && !L.columns.includes('Score'), JSON.stringify(L.columns));
    const take = L.rows.find((r) => r.cells.Choice === 'Take');
    assert.equal(take.cells.Rating, '6'); assert.deepEqual(take.by, ['codex'], 'only who proposed it');

    // P1: a blind ballot is sealed: the ACTION line, a refused cast, the job's JOB= line and the jobs list
    const v2 = await doAction(ctx, 'vote.open', { items: ['Bandstand', 'Stagedoor'], voters: ['director', 'codex'], title: 'FAKEROOM:{"vote":{"scores":{"Bandstand":7,"Stagedoor":4}}}' }, DIRECTOR);
    await assert.rejects(doAction(ctx, 'vote.cast', { id: v2.vote, scores: { Bandstand: 42, Stagedoor: 3 } }, DIRECTOR), /not counted/);
    await doAction(ctx, 'vote.cast', { id: v2.vote, scores: { Bandstand: 8, Stagedoor: 3 }, note: 'Stagedoor is weak' }, DIRECTOR);
    const acts = ev('ACTION', (e) => e.data?.action === 'vote.cast');
    assert.ok(acts.length >= 2);
    for (const e of acts) { assert.doesNotMatch(JSON.stringify(e), /Stagedoor is weak|"Bandstand":\s*(8|42)|Bandstand=8/, e.text); }
    await until(() => ev('VOTE', (e) => e.data?.vote === v2.vote && e.data.status === 'closed').length, 8000);
    const jobDone = ev('JOB=', (e) => e.data?.task_id === v2.ballots.codex)[0];
    assert.ok(jobDone); assert.match(jobDone.text, /sealed ballot/); assert.equal(jobDone.data.result, '');
    assert.equal(ctx.jobs.list().find((j) => j.id === jobDone.data.job).result, undefined);

    // P1: two rounds' ballots for the same voter are two tasks; closing one leaves the other's alone
    const a1 = await doAction(ctx, 'vote.open', { items: ['One', 'Two'], voters: ['director', 'scout'], title: 'HOLD4000 round A' }, DIRECTOR);
    const a2 = await doAction(ctx, 'vote.open', { items: ['Three', 'Four'], voters: ['director', 'scout'], title: 'HOLD4000 round B' }, DIRECTOR);
    assert.notEqual(a1.ballots.scout, a2.ballots.scout);
    await doAction(ctx, 'vote.close', { id: a2.vote }, DIRECTOR);
    assert.equal(ctx.tasks.get(a2.ballots.scout).status, 'cancelled');
    assert.notEqual(ctx.tasks.get(a1.ballots.scout).status, 'cancelled', 'round A\'s ballot is still its own');
    assert.ok(ev('CHAT', (e) => e.data?.msg?.gone && e.data.msg.task === a2.ballots.scout).length, 'P2: its card withdrawn');
    // P2: a job's ballot must score every item, in range, or it is not counted
    await assert.rejects(ctx.swarm.ballotFromBlock('scout', { id: a1.vote, scores: { One: 5 } }), /no score for Two/);
    await assert.rejects(ctx.swarm.ballotFromBlock('scout', { id: a1.vote, scores: { One: 5, Two: 99 } }), /0 to 10/);
    assert.deepEqual(ctx.swarm.voteList().find((x) => x.id === a1.vote).cast, []);
    // P2: an agent casting itself settles its ballot task
    await doAction(ctx, 'vote.cast', { id: a1.vote, scores: { One: 5, Two: 6 } }, { channel: 'cli', by: 'scout' });
    assert.equal(ctx.tasks.get(a1.ballots.scout).status, 'delivered');

    // P1: "Hold on." pauses before routing: the line waiting for the floor is kept, not dropped as a stop
    ctx.floor = null; ctx.floorRequests = [];
    F.giveFloor(ctx, 'codex', { by: 'codex', why: 'busy' });
    await doAction(ctx, 'room.say', { text: 'Section ten is up on the board.' }, DIRECTOR);
    const lease = (await doAction(ctx, 'room.take_control', { tab: 'tab-s18' }, { channel: 'app', by: 'human' })).lease;
    const rt = (evs) => fetch(`http://127.0.0.1:${ctx.port}/api/rt`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-conn-token': srv.token, Origin: `http://127.0.0.1:${ctx.port}`, 'x-conn-lease': lease }, body: JSON.stringify({ events: evs }) });
    await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'p1' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'p1' }, { type: 'conversation.item.input_audio_transcription.completed', item_id: 'p1', transcript: 'Hold on.' }]);
    assert.equal(F.roomPaused(ctx), true, 'paused');
    assert.deepEqual((ctx.floorRequests.find((x) => x.who === 'director')?.lines || []).map((l) => l.text), ['Section ten is up on the board.'], 'the waiting line is kept');
    F.liftPause(ctx, 'test'); F.releaseFloor(ctx, 'test'); ctx.floorRequests = [];
    await until(() => !ctx.floor, 3000);

    // P1: the pause holds the floor holder's own next line until he speaks again
    ctx.floor = null; F.giveFloor(ctx, 'director', { by: 'voice', why: 'x' });
    F.pauseRoom(ctx, 'Give me a second.');
    const n0 = ev('VOICE', (e) => e.src === 'director').length;
    const p = doAction(ctx, 'room.say', { text: 'Bandstand leads.' }, DIRECTOR);
    await sleep(400);
    assert.equal(ev('VOICE', (e) => e.src === 'director').length, n0, 'held while paused');
    F.onHumanSpeech(ctx, true); F.onHumanSpeech(ctx, false);
    await p;
    assert.equal(ev('VOICE', (e) => e.src === 'director' && /Bandstand leads/.test(e.text)).length, 1, 'said after');
    F.releaseFloor(ctx, 'test'); await until(() => !ctx.floor, 3000);

    // P2: a director line past 900 characters is not shortened before it is split; every clip carries its inferred task
    await ctx.tasks.create({ to: 'director', ask: 'Walk me through every name, please.' }, 'human');
    ctx.floor = null; ctx.floorRequests = [];
    const walk = Array.from({ length: 16 }, (_, i) => `Name ${i + 1} is a real word with a clean domain and an easy sound.`).join(' ');
    assert.ok(walk.length > 900);
    const n1 = ev('VOICE', (e) => e.src === 'director').length;
    const o = await doAction(ctx, 'room.say', { text: walk }, DIRECTOR);
    const clips = ev('VOICE', (e) => e.src === 'director').slice(n1);
    assert.equal(clips.map((e) => e.text).join(' '), walk, `${o.split} clips, the whole line`);
    assert.ok(clips.length >= 3 && clips.every((e) => e.data.task && e.data.task === clips[0].data.task), JSON.stringify(clips.map((e) => e.data.task)));
  } finally { await srv.close(); }
});

test('merge with fix/s18-board: the tally section uses the board\'s voter marks (Ni and Ne) and circles each voter\'s top pick', async () => {
  const { castOf } = await import('../server/orb-colors.mjs');
  const cast = castOf({ participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' }, { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'neon', kind: 'agent', name: 'Neon', runtime: 'antigravity' }, { id: 'codex', kind: 'agent', name: 'Codex', runtime: 'codex' }] });
  const mark = (id) => cast.find((c) => c.id === id).initial;
  assert.equal(mark('human'), 'Ni'); assert.equal(mark('neon'), 'Ne');
  const v = { id: 'v2', title: 'Finalists', items: ['Bandstand', 'Take', 'conn.live'], voters: ['neon', 'codex', 'human'], blind: true, scale: 10, ballots: {
    neon: { scores: { Bandstand: 8, Take: 9, 'conn.live': 3 } }, codex: { scores: { Bandstand: 8, Take: 6, 'conn.live': 9 } }, human: { scores: { Bandstand: 9, Take: 7, 'conn.live': 8 } } } };
  const sec = SW.tallySection(v, SW.tally(v), mark);
  const { check } = await import('../server/schema.mjs'); const { SECTION_SCHEMA } = await import('../server/board-actions.mjs');
  assert.deepEqual(check(SECTION_SCHEMA, sec, 'section'), [], 'a valid board.section');
  assert.equal(sec.kind, 'cards'); assert.equal(sec.items[0].title, 'Bandstand'); assert.equal(sec.items[0].tone, 'decided');
  assert.deepEqual(sec.items[0].votes, ['human'], 'Nic\'s top pick'); assert.equal(sec.items[0].max, 10);
  assert.match(sec.items[0].note, /Ne 8, Cod 8, Ni 9/, "(Codex is Cod beside Conn and Claude)");
  assert.deepEqual(sec.items.find((x) => x.title === 'Take').votes, ['neon']);
  assert.match(SW.tallyText(v, SW.tally(v), (id) => id, mark), /\(Ne 8, Cod 8, Ni 9\)/, 'the chat uses the same marks');
});

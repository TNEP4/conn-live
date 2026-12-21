// Round 5 (11 Dec, the Conn test room; docs/backlog.md): B87 a deck is slides, B97 the settings agents change, and the
// rest of the round's small fixes. Offline first, then a real server on a port in 4690-4699, a temp session, fake
// providers and the fake runtime. (B83 is in effort.test.mjs, B88 in floor-round4, B92 in agenda-keeper.)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-round5-test-'));
const DIR = path.join(TMP, 'session'); const HOME = path.join(TMP, 'home');
Object.assign(process.env, { CONN_LIVE_HOME: HOME, CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: path.join(ROOT, 'test/fixtures/fake-runtime.mjs'), CONN_LIVE_CODEX: path.join(ROOT, 'test/fixtures/fake-runtime.mjs') });
delete process.env.OPENAI_API_KEY;
const { startServer } = await import('../server/index.mjs');
const { oweAnswer, owed, callOff } = await import('../server/floor.mjs');
const D = await import('../server/deck.mjs');
const { docAsked, agentPrompt } = await import('../server/named-agents.mjs');
const { takesOffer, frameOf } = await import('../server/walkthrough.mjs');

let S; let BASE; let PORT; let LEASE = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(20); } }
async function req(method, p, { body, origin, headers = {} } = {}) {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', 'x-conn-token': S.token, ...(origin ? { Origin: origin } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
const APP = () => `http://127.0.0.1:${PORT}`;
const raw = (name, args = {}, { app = false, by } = {}) => req('POST', `/api/do/${name}`, { body: { args, ...(by ? { by } : {}) }, origin: app ? APP() : undefined, headers: app && LEASE ? { 'x-conn-lease': LEASE } : {} });
const doit = async (name, args, o) => { const r = await raw(name, args, o); assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`); return r.body; };
const takeControl = async () => (LEASE = (await doit('room.take_control', { tab: 'tab-round5' }, { app: true, by: 'human' })).lease);
const rt = (events) => req('POST', '/api/rt', { body: { events }, origin: APP(), headers: { 'x-conn-lease': LEASE } });
const tool = async (name, args) => (await req('POST', '/api/tool', { body: { name, arguments: JSON.stringify(args), call_id: `call_${name}_${Math.random()}` }, origin: APP(), headers: { 'x-conn-lease': LEASE } })).body.output;
let n = 0;
const say = (text) => rt([{ type: 'input_audio_buffer.speech_started', item_id: `item_r${++n}` }, { type: 'input_audio_buffer.speech_stopped', item_id: `item_r${n}` },
  { type: 'conversation.item.input_audio_transcription.completed', item_id: `item_r${n}`, transcript: text, usage: { type: 'duration', seconds: 2 } }]);
const events = (tag, f = () => true) => S.ctx.bus.recent.filter((e) => e.tag === tag && f(e));
const injected = (re) => S.ctx.pendingInjects().filter((x) => re.test(x.item?.content?.[0]?.text || ''));

before(async () => {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({ title: 'Round 5', room: { ack: false }, runtimes_allowed: ['claude-code'], meeting: { agenda_follow: false },
    participants: [
      { id: 'human', kind: 'human', name: 'Nic' },
      { id: 'voice', kind: 'voice', name: 'Conn', aliases: ['Con'], role: 'host', voice: 'marin' },
      { id: 'director', kind: 'agent', mode: 'director', name: 'Claude', runtime: 'claude-code', voice: 'cedar' },
      { id: 'fable', kind: 'agent', mode: 'job', name: 'Alpha', runtime: 'claude-code', voice: 'ash', color: '#0000ef' },
      { id: 'gemini', kind: 'agent', mode: 'job', name: 'Neon', runtime: 'claude-code', voice: 'coral' },
    ] }));
  for (let i = 0; i < 10; i++) {
    PORT = 4690 + Math.floor(Math.random() * 10);
    try { S = await startServer({ dir: DIR, port: PORT, quiet: true }); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  BASE = `http://127.0.0.1:${PORT}`;
  await S.ctx.markStarted();
  await takeControl();
  S.ctx.paintMs = 0;
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

// ---------- B87: "make me a deck" gives slides ----------
test('B87: slides as an agent writes them become a deck: headlines, what is shown, what is said', () => {
  const deck = D.parseDeck('# Pricing\n\n## Slide 1: Three tiers\n- **Free** for one room\n- **Pro** at 20 dollars\n\n**Say:** Most people stay on the middle one.\n\n---\n\n## Why the middle\nIt is the anchor <b>.\n\nVoice-over: "Nobody picks the first price they see."\n');
  assert.equal(deck.title, 'Pricing');
  assert.deepEqual(deck.slides.map((s) => [s.head, s.say]), [['Three tiers', 'Most people stay on the middle one.'], ['Why the middle', 'Nobody picks the first price they see.']]);
  const html = D.deckHtml(deck, { accent: '#0000ef', by: 'Alpha' });
  assert.match(html, /<section id="2">/); assert.match(html, /<li><b>Free<\/b> for one room<\/li>/);
  assert.match(html, /It is the anchor &lt;b&gt;\./); // words are words
  assert.doesNotMatch(html.split('<script')[0], /Most people stay/); // the voice is not on the slide
  assert.doesNotMatch(html, /https?:\/\//); // nothing loaded from anywhere
  assert.match(D.deckHtml(deck, { accent: 'red;}body{display:none' }), /--accent:#2563eb/);
  // a picture stays a picture, blank lines and all
  assert.match(D.deckHtml(D.parseDeck('## A\n<svg viewBox="0 0 9 9">\n\n<rect/></svg>\nSay: x')), /<div class="pic"><svg viewBox="0 0 9 9">\n\n<rect\/><\/svg><\/div>/);
  assert.equal(D.parseDeck('Just words.'), null);
  assert.deepEqual(frameOf('how-it-works.html#3'), { deck: 'how-it-works.html', slide: 3 });
});

test('B113: a label in a slide drawing is fitted to its shape: two lines, or smaller; what fits and free labels are left alone', () => {
  // room12, 11 Dec: Alpha's slide 2, "Agent answers" at 18 in a circle of radius 40 (it measured 118 wide in Chromium)
  const svg = '<svg viewBox="0 0 400 140"><circle cx="70" cy="70" r="40" fill="none" stroke="currentColor" stroke-width="3"/><text x="70" y="76" text-anchor="middle" font-size="18" fill="currentColor">Nic asks</text><circle cx="210" cy="70" r="40" fill="var(--accent)"/><text x="210" y="76" text-anchor="middle" font-size="18" fill="currentColor">Agent answers</text><text x="300" y="130" font-size="18">a free caption under the drawing</text></svg>';
  const out = D.fitLabels(svg);
  assert.match(out, /<text x="70" y="76" text-anchor="middle" font-size="18" fill="currentColor">Nic asks<\/text>/, 'a label that fits is untouched');
  const fitted = out.match(/<text x="210"[^>]*>(.*?)<\/text>/)[0];
  const lines = [...fitted.matchAll(/<tspan x="210" y="([\d.]+)">([^<]+)<\/tspan>/g)].map((m) => [Number(m[1]), m[2]]);
  assert.deepEqual(lines.map((l) => l[1]), ['Agent', 'answers'], 'two lines');
  const fs_ = Number(fitted.match(/font-size="([\d.]+)"/)[1]);
  assert.ok(fs_ <= 18 && fs_ > 14, `about the size it was: ${fs_}`);
  for (const [y, word] of lines) {
    const mid = y - 0.35 * fs_; const half = Math.sqrt(40 ** 2 - (mid - 70) ** 2);
    assert.ok(D.labelWidth(word, fs_) <= 2 * half, `${word} fits the circle at its height`);
  }
  assert.ok(Math.abs((lines[0][0] + lines[1][0]) / 2 - 76) < 2, 'centred where the one line was');
  assert.match(out, /<text x="300" y="130" font-size="18">a free caption under the drawing<\/text>/, 'a label in no shape is left alone');
  // one long word: smaller, on one line, the same middle, its margins included
  const word = D.fitLabels('<svg><rect x="0" y="0" width="60" height="30"/><text x="30" y="20" text-anchor="middle" font-size="14">Throughput</text></svg>');
  const f = Number(word.match(/font-size="([\d.]+)"/)[1]);
  assert.ok(f < 14 && f >= 7 && D.labelWidth('Throughput', f) + 0.5 * f <= 60.1, String(f));
  assert.doesNotMatch(word, /tspan/);
  // review (Codex, 12 Dec): what it cannot read exactly, it leaves as written
  const same = (svg, why) => assert.equal(D.fitLabels(svg), svg, why);
  same('<svg><rect width="100%" height="100%"/><text x="10" y="20" font-size="16">A long label over the background</text></svg>', 'a 100% background is no box to fit to');
  same('<svg><rect width="20em" height="2em"/><text x="10" y="20" font-size="16">A long label over the background</text></svg>', 'nor one in em');
  same('<svg><circle cx="50" cy="20" r="30"/><text x="50" y="25" font-size="1.2em">Agent answers</text></svg>', 'a size in em');
  same('<svg><circle cx="50" cy="20" r="30"/><text x="50" y="25">Agent answers</text></svg>', 'a size it inherits');
  same('<svg><g text-anchor="end"><circle cx="50" cy="20" r="30"/><text x="60" y="25" font-size="16">Agent answers</text></g></svg>', 'an anchor it inherits');
  same('<svg style="font: 16px sans-serif"><circle cx="50" cy="20" r="30"/><text x="50" y="25" font-size="16">Agent answers</text></svg>'.replace('font-size="16"', 'style="font:16px serif"'), 'a font shorthand');
  same('<svg><defs><clipPath id="c"><rect width="5" height="5"/></clipPath><marker id="m"><circle cx="3" cy="3" r="2"/></marker></defs><text x="2" y="4" font-size="16">Agent answers</text></svg>', 'shapes in defs hold no label');
  same('<svg><circle cx="10" cy="10" r="5"/><text x="10" y="17" text-anchor="middle" font-size="20">1</text></svg>', 'under half its size: left as written, never invisible');
  // its own style is read: an end-anchored label fits from its anchor leftwards, never to size 0
  const end = D.fitLabels('<svg><circle cx="50" cy="20" r="30"/><text x="60" y="25" style="text-anchor:end" font-size="16">Agent answers</text></svg>');
  const fe = Number(end.match(/font-size="([\d.]+)"/)[1]);
  assert.ok(fe >= 8 && fe < 16, String(fe));
  // a drawing with transforms is left as it is; so is the whole deck path: the slide carries the fitted label
  const moved = '<svg><g transform="translate(10 0)"><circle cx="20" cy="20" r="10"/></g><text x="30" y="24" font-size="18">Agent answers</text></svg>';
  assert.equal(D.fitLabels(moved), moved);
  const html = D.deckHtml(D.parseDeck(`## Speak only when given the floor\n${svg}\nSay: x`));
  assert.match(html, /<tspan x="210" y="[\d.]+">Agent<\/tspan><tspan x="210" y="[\d.]+">answers<\/tspan>/);
});

test('B87: who asked for slides, who asked to have them presented, and what counts as asked for', () => {
  for (const t of ['could you please work on making a four-slide deck for how this room works, please?', 'Alpha, make me a deck', 'turn that into slides']) assert.ok(D.deckAsked(t), t);
  for (const t of ['is the deck ready?', 'what is on slide three?', 'go to the next slide']) assert.ok(!D.deckAsked(t), t);
  assert.ok(D.presentAsked('make a short deck on pricing and present it')); assert.ok(!D.presentAsked('make a short deck on the present state of pricing'));
  for (const ask of ['could you work on making a four-slide deck, please?', 'make me a comparison table', 'draw a map of it']) assert.ok(docAsked({ ask }), ask);
  for (const ask of ['what do you think we should do?', 'can you check the price?']) assert.ok(!docAsked({ ask }), ask);
  for (const t of ['Go ahead.', 'Yes please, Alpha.', 'Alpha, go ahead and present it', 'Okay, walk me through the slides', 'Present it please']) assert.ok(takesOffer(t, ['Alpha']), t);
  for (const t of ['Go ahead and change the second slide', 'Yes but first the pricing', 'What is next?', 'present company excepted I think']) assert.ok(!takesOffer(t, ['Alpha']), t);
});

test('room: B87 a deck he asks Alpha for is a real deck on the stage, and "go ahead" presents it with no model', async () => {
  await S.ctx.artifacts.write('notes.md', '# Notes\n\nWhat he is reading.', 'director');
  await doit('view.focus', { target: 'notes.md', expected_rev: S.ctx.view.get().rev }, { app: true, by: 'human' }); // he is looking at something, and clicked just now
  await say('Alpha, could you please make a two-slide deck on how this room works? FAKEDECK');
  const art = await until(() => S.ctx.artifacts.list().find((a) => a.id === 'how-this-room-works-deck.html'));
  assert.equal(art.writer, 'fable'); assert.equal(art.title, 'How this room works');
  await until(() => S.ctx.view.get().stage.tab === art.id); // he asked for it by name: it is not a mere suggestion
  const line = await until(() => events('VOICE', (e) => e.src === 'fable')[0]);
  assert.match(line.text, /2 slides are up\. Say "go ahead" and I'll take you through them\./);
  await rt([{ type: 'conn.clip', url: line.data.url, status: 'played', heard_ms: 2500 }]);
  const jobs = events('JOB+', (e) => e.data?.agent === 'fable').length;
  await say('Yes, go ahead.');
  const first = await until(() => events('VOICE', (e) => /Two of us, and one decides/.test(e.text))[0]);
  assert.equal(S.ctx.view.get().stage.highlight, 'slide 1');
  const w = S.ctx.walk.state(); assert.equal(w.title, 'How this room works'); assert.equal(w.slide, 1); assert.equal(w.slides, 2);
  await rt([{ type: 'conn.clip', url: first.data.url, status: 'played', heard_ms: 2500 }]);
  const second = await until(() => events('VOICE', (e) => /the room routes it/.test(e.text))[0]);
  assert.equal(S.ctx.view.get().stage.highlight, 'slide 2');
  await rt([{ type: 'conn.clip', url: second.data.url, status: 'played', heard_ms: 2500 }]);
  await until(() => !S.ctx.walk.running());
  assert.equal(events('JOB+', (e) => e.data?.agent === 'fable').length, jobs, 'no model was asked');
  assert.equal(events('TASK', (e) => /Yes, go ahead/.test(e.text)).length, 0);
  // the same deck again is the same file, never a second one
  await say('Alpha, could you make the deck again please? FAKEDECK');
  await until(() => events('TASK', (e) => /^t\d+ delivered by Alpha/.test(e.text)).length === 2);
  assert.equal(S.ctx.artifacts.list().filter((a) => /how-this-room-works/.test(a.id)).length, 1);
});

test('room: B87 asked to present it too, it is presented as soon as it is made; the prompt asks for slides', async () => {
  const before0 = events('WALK', (e) => /started|continued/.test(e.text)).length;
  S.ctx.owed?.clear(); S.ctx.floorRequests = []; S.ctx.floor = null; // (the last test's line was never reported played)
  await say('Alpha, make me a deck on how this room works and present it please. FAKEDECK');
  await until(() => events('WALK', (e) => /started|continued/.test(e.text)).length > before0);
  assert.equal(S.ctx.walk.state().by, 'fable');
  S.ctx.walk.stop('test over');
  const p = S.ctx.config.participants.find((x) => x.id === 'fable');
  const prompt = agentPrompt(S.ctx, p, 'make a deck on pricing', 'human', { task: { id: 't9', ask: 'make a deck on pricing' } });
  assert.match(prompt, /wants SLIDES, not a document/); assert.match(prompt, /---DECK---/);
  assert.match(prompt, /read artifacts\/how-this-room-works-deck\.html/); // to change the one it made
  assert.doesNotMatch(agentPrompt(S.ctx, p, 'what do you think?', 'human', { task: { id: 't9', ask: 'what do you think?' } }), /SLIDES/);
});

// ---------- B97: agents run the settings, he is told once, and can undo it ----------
test('B114: a room opens in Talk whatever was on the stage, the think playbook included; the artifact stays; reopen does the same', async () => {
  const { createSession } = await import('../server/session.mjs');
  const { createArtifacts } = await import('../server/artifacts.mjs');
  const { createView } = await import('../server/view.mjs');
  const { reopenRoom } = await import('../server/reopen.mjs');
  const dir = path.join(TMP, 'b114');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  // 12 Dec: the conn-test room (playbook think, which said "layout: work") opened in Work with test-list.md on the stage
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ playbook: 'think', participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' }] }));
  fs.writeFileSync(path.join(dir, 'artifacts', 'test-list.md'), '# Test list\n');
  fs.writeFileSync(path.join(dir, 'view.json'), JSON.stringify({ layout: { orb: 'side', stage: 'open', panel: 'open' }, stage: { tab: 'test-list.md', highlight: null, beside: null }, panel: { tab: 'chat' }, captions: false, rev: 12 }));
  const ctx = await createSession(dir);
  try {
    assert.equal(ctx.config.layout, 'talk', 'a playbook no longer picks the first layout');
    ctx.humanId = 'human'; ctx.artifacts = createArtifacts(ctx); await ctx.artifacts.scan();
    ctx.view = await createView(ctx, { artifacts: ctx.artifacts });
    let v = ctx.view.get();
    assert.deepEqual(v.layout, { orb: 'full', stage: 'hidden', panel: 'hidden' }, 'Talk');
    assert.equal(v.stage.tab, 'test-list.md', 'the artifact last shown is kept, hidden');
    assert.equal(v.captions, false, 'only the layout is reset');
    assert.equal(v.rev, 13); assert.equal(v.by, 'system');
    assert.ok(ctx.bus.recent.some((e) => e.tag === 'LAYOUT' && /opens in the talk layout/.test(e.text)));
    assert.ok(ctx.artifacts.find('test-list.md'), 'still in the tab bar');
    // asked for, it is on the stage again; the room ends and is reopened: Talk again
    await ctx.view.change({ focus: 'test-list.md' }, 'human', { human: true });
    assert.equal(ctx.view.get().layout.stage, 'open');
    await ctx.setState({ status: 'ended', ended: new Date().toISOString() });
    await reopenRoom(ctx, 'human');
    v = ctx.view.get();
    assert.equal(v.layout.stage, 'hidden'); assert.equal(v.layout.orb, 'full'); assert.equal(v.stage.tab, 'test-list.md');
    // the human's own first layout still counts
    ctx.config.layout = 'work';
    const again = await createView(ctx, { artifacts: ctx.artifacts });
    assert.equal(again.get().layout.stage, 'open');
  } finally { clearTimeout(ctx.endTimer); await ctx.saveStateNow?.(); await ctx.record?.flush?.(); await ctx.store.flush(); ctx.store.unlock?.(); }
});

test('B114 review: a reopen whose layout write fails leaves the room ended and can be tried again; the reset is the system\'s, quiet, the reopen the caller\'s; a kept tab is not "on screen"', async () => {
  const { createSession } = await import('../server/session.mjs');
  const { createArtifacts } = await import('../server/artifacts.mjs');
  const { createView } = await import('../server/view.mjs');
  const { reopenRoom } = await import('../server/reopen.mjs');
  const { resumeContext } = await import('../server/realtime.mjs');
  const { roomTracker, turnMessage } = await import('../server/thin-host.mjs');
  const dir = path.join(TMP, 'b114-review');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' }] }));
  fs.writeFileSync(path.join(dir, 'artifacts', 'test-list.md'), '# Test list\n');
  const ctx = await createSession(dir);
  try {
    ctx.humanId = 'human'; ctx.artifacts = createArtifacts(ctx); await ctx.artifacts.scan();
    ctx.view = await createView(ctx, { artifacts: ctx.artifacts });
    await ctx.view.change({ focus: 'test-list.md' }, 'human', { human: true });
    await ctx.setState({ status: 'ended', ended: new Date().toISOString() });
    // the layout write fails: the room stays ended, nothing half-done; the retry reopens it
    const write = ctx.store.writeJson.bind(ctx.store); let fail = true;
    ctx.store.writeJson = (name, ...rest) => { if (name === 'view.json' && fail) { fail = false; return Promise.reject(new Error('disk full')); } return write(name, ...rest); };
    await assert.rejects(reopenRoom(ctx, 'fable'), /disk full/);
    assert.equal(ctx.state.status, 'ended'); assert.equal(ctx.live(), false);
    const pushes = []; const push = ctx.bus.push.bind(ctx.bus); ctx.bus.push = (type, p) => { pushes.push({ type, ...p }); return push(type, p); };
    assert.equal((await reopenRoom(ctx, 'fable')).status, 'active');
    assert.equal(ctx.view.get().layout.stage, 'hidden');
    const lay = ctx.bus.recent.filter((e) => e.tag === 'LAYOUT').at(-1); const re = ctx.bus.recent.filter((e) => e.tag === 'REOPEN').at(-1);
    assert.equal(lay.src, 'system'); assert.equal(re.src, 'fable');
    const vp = pushes.find((p) => p.type === 'view');
    assert.equal(vp.by, 'system'); assert.equal(vp.quiet, true); assert.equal(vp.undo, undefined, 'no Undo toast for a reset nobody asked for');
    // the voice that joins is not told the kept tab is on screen
    ctx.state.started_at = new Date().toISOString();
    ctx.record = { list: () => [{ kind: 'turn' }], line: () => 'Nic: hello' };
    const resume = await resumeContext(ctx);
    assert.doesNotMatch(resume, /On screen when you joined: test-list\.md/);
    assert.match(resume, /nothing on the stage \(it is closed; test-list\.md was last on it\)/);
  } finally { clearTimeout(ctx.endTimer); delete ctx.record; await ctx.saveStateNow?.(); await ctx.store.flush(); ctx.store.unlock?.(); }
  // the thin host's room state: a layout change alone closes or opens the stage
  const t = roomTracker(() => ({ participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn' }] }));
  t.apply({ tag: 'LAYOUT', src: 'human', data: { patch: { layout: { stage: 'open' }, stage: { tab: 'test-list.md' } } } });
  assert.equal(t.snapshot().stage, 'test-list.md');
  t.apply({ tag: 'LAYOUT', src: 'system', data: { patch: { layout: { orb: 'full', stage: 'hidden' } } } });
  assert.equal(t.snapshot().stage, null); assert.equal(t.snapshot().stage_closed, 'test-list.md');
  assert.match(turnMessage({ text: 'hi' }, { ...t.snapshot(), last_lines: [] }), /On stage: nothing \(the stage is closed; test-list\.md was last on it\)/);
  t.apply({ tag: 'LAYOUT', src: 'human', data: { patch: { layout: { orb: 'side', stage: 'open' } } } });
  assert.equal(t.snapshot().stage, 'test-list.md');
});

test('B97: a change in his words, and one line for a batch', async () => {
  const L = await import('../server/settings-log.mjs');
  const names = (id) => ({ voice: 'Conn', fable: 'Alpha' }[id] || id);
  assert.equal(L.labelOf(['participants', 'voice', 'eagerness'], names, 'voice'), 'turn taking');
  assert.equal(L.labelOf(['participants', 'fable', 'voice'], names, 'voice'), "Alpha's voice");
  assert.equal(L.labelOf(['transcription', 'live_captions'], names), 'live captions');
  const a = { label: 'turn taking', from: 'low', to: 'medium' }; const b = { label: 'live captions', from: true, to: false, applies: 'next_session' };
  assert.equal(L.batchLine('Claude', [a]), 'Claude changed a setting: turn taking from Low to Medium.');
  assert.equal(L.batchLine('Claude', [a, b]), 'Claude changed 2 settings: turn taking from Low to Medium, live captions off. It takes effect the next time you join.');
  assert.equal(L.sayChange({ label: 'the words to listen for', from: [], to: ['Marver'] }), 'the words to listen for');
});

test('room: B97 what Claude changes is one chat line with Undo and a badge until he looks; his own changes are neither', async () => {
  S.ctx.settingsBatchMs = 120;
  const v = () => S.ctx.config.participants.find((p) => p.id === 'voice');
  const lines = () => S.ctx.chatList().filter((m) => /^settings-/.test(m.id));
  const injects = S.ctx.pendingInjects().length;
  await doit('settings.set', { patch: { participants: [{ id: 'voice', eagerness: 'medium' }] } });
  await doit('settings.set', { patch: { meeting: { nudges: false } } });
  assert.equal(lines().length, 0, 'not told one by one');
  const m = await until(() => lines()[0]);
  assert.equal(m.text, 'Claude changed 2 settings: turn taking from Low to Medium, time reminders off.');
  assert.equal(m.actions[0].action, 'settings.undo');
  assert.equal(S.ctx.pendingInjects().length, injects, 'the host voice is not told');
  assert.equal(S.ctx.settingsLog.snapshot().unseen, 2);
  await doit('settings.seen', {}, { app: true, by: 'human' });
  assert.equal(S.ctx.settingsLog.snapshot().unseen, 0);
  assert.equal(S.ctx.settingsLog.snapshot().recent.length, 2, 'the record stays');
  // he changes one of them himself since: undo puts back the other, and leaves his
  await doit('settings.set', { patch: { participants: [{ id: 'voice', eagerness: 'high' }] } }, { app: true, by: 'human' });
  assert.equal(S.ctx.settingsLog.snapshot().unseen, 0, 'his own change is not news to him');
  const u = await doit('settings.undo', { ...m.actions[0].args, message: m.id, action: 'undo' }, { app: true, by: 'human' });
  assert.deepEqual(u.kept, ['turn taking']); assert.equal(v().eagerness, 'high'); assert.equal(S.ctx.config.meeting.nudges, true);
  assert.match(lines()[0].text, /undone, except what changed since/); assert.deepEqual(lines()[0].actions, []);
  // the same setting twice is one change; back to what it was is none
  await doit('settings.set', { patch: { participants: [{ id: 'fable', voice: 'sage' }] } });
  await doit('settings.set', { patch: { participants: [{ id: 'fable', voice: 'ash' }] } });
  await sleep(250);
  assert.equal(lines().length, 1); assert.equal(S.ctx.settingsLog.snapshot().unseen, 0);
  // a field that had no value goes back to none
  await doit('settings.set', { patch: { participants: [{ id: 'fable', tts_instructions: 'Slower.' }] } });
  await until(() => lines().length === 2);
  assert.equal(lines()[1].text, "Claude changed a setting: Alpha's speaking style.");
  await doit('settings.undo', {});
  assert.equal(S.ctx.config.participants.find((p) => p.id === 'fable').tts_instructions, undefined);
  assert.equal((await raw('settings.undo', { batch: 'nope' })).status, 404);
  assert.equal((await tool('settings_set', { patch: {} }))?.ok, undefined); // the host voice has no such tool
});

// ---------- B89: talking about Conn is not talking to it ----------
test('B89: what calls the host and what only mentions it', async () => {
  const { callsHost } = await import('../server/floor.mjs');
  const ctx = { config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', role: 'host', name: 'Conn', aliases: ['Con', 'Khan', 'Kon'] }, { id: 'director', kind: 'agent', name: 'Claude' }, { id: 'gemini', kind: 'agent', name: 'Neon' }] } };
  for (const t of ['Conn, can you please stay quiet?', 'Thanks, Conn, but that is enough.', 'It went through. Con, now please open the settings.', 'Actually, Conn, could you present it yourself?', 'Conn can you hear me?', 'What do you think, Conn?', 'Can you open the settings Conn?', 'Hey Conn.', 'Conn?', 'Okay so Conn, what is next?', 'Let Conn answer that.', 'Back to Conn.', '@Conn your turn']) assert.equal(callsHost(ctx, t), true, t);
  for (const t of ['I think it worked because Con listened quietly and turned green.', 'Even when I pause, the Con live agent is still listening, which is annoying.', 'Maybe Con could do it, but I prefer not.', 'I tried the links inside Conn, which works.', 'It went to Claude through Con, I think.', 'Conn was too loud.', 'Conn, Neon and Claude were all good.', 'Claude, Neon, and Conn all took part.', 'Is that the live agent that Con is?', 'What is next?']) assert.equal(callsHost(ctx, t), false, t);
});

test('room: B89 quiet mode survives a remark about Conn, is not set by one, and ends when he speaks to it', async () => {
  S.ctx.floor = null; S.ctx.floorRequests = [];
  const quiet = () => !!S.ctx.state.quiet;
  await say('The Conn live agent goes quiet sometimes, which is annoying.');
  assert.equal(quiet(), false);
  await say('Conn, please stay quiet.');
  assert.equal(quiet(), true);
  await say('I think it worked because Con listened quietly and turned green.');
  assert.equal(quiet(), true);
  await say('Conn, what do you think?');
  assert.equal(quiet(), false);
});

// ---------- B80: the host knows what is on the screen right now ----------
test('room: B80 with the stage closed the host is not told an artifact is on screen; a change reaches it before its next reply', async () => {
  const { instructions } = await import('../server/realtime.mjs');
  S.ctx.screenSettleMs = 60_000; // only talking brings it forward here
  const voice = S.ctx.config.participants.find((p) => p.id === 'voice');
  const view = (args) => doit('view.set', { ...args, expected_rev: S.ctx.view.get().rev }, { app: true, by: 'human' });
  await view({ focus: 'notes.md' });
  S.ctx.screen.flush();
  assert.match(await instructions(S.ctx, voice), /- On screen: notes\.md/);
  const before0 = injected(/^\[SCREEN\]/).length;
  await view({ patch: { layout: { orb: 'full', stage: 'hidden', panel: 'hidden' } } });
  assert.match(await instructions(S.ctx, voice), /- On screen: only the agents \(Talk view\): no artifact is visible \(notes\.md is the last one/);
  assert.equal(injected(/^\[SCREEN\]/).length, before0);
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'item_b80' }]);
  const told = injected(/^\[SCREEN\]/);
  assert.equal(told.length, before0 + 1); assert.equal(told.at(-1).respond, 'no');
  assert.match(told.at(-1).item.content[0].text, /Nic sees now: only the agents \(Talk view\): no artifact is visible/);
  await rt([{ type: 'input_audio_buffer.speech_stopped', item_id: 'item_b80' }]);
  // flipping there and back is no news; a change under a reply says so
  await view({ focus: 'notes.md' }); await view({ patch: { layout: { orb: 'full', stage: 'hidden', panel: 'hidden' } } });
  S.ctx.screen.flush();
  assert.equal(injected(/^\[SCREEN\]/).length, before0 + 1);
  S.ctx.rtState.speaking = true; await view({ focus: 'notes.md' }); S.ctx.rtState.speaking = false; S.ctx.screen.flush();
  assert.match(injected(/^\[SCREEN\]/).at(-1).item.content[0].text, /notes\.md\..* changed it while you were speaking/);
  S.ctx.screenSettleMs = undefined;
});

// ---------- B100: a name wherever an id is taken ----------
test('room: B100 "Claude", "Alpha" or an alias work wherever an id is taken; a stranger is refused with who is here', async () => {
  const h = await tool('handoff', { to: 'Claude', ask: 'Fix the arrow on the board' });
  assert.ok(!h.error, JSON.stringify(h));
  assert.equal(S.ctx.tasks.list().at(-1).to, 'director');
  const q = await tool('ask_agent', { agent: 'neon', question: 'What time is it?' });
  assert.ok(!q.error, JSON.stringify(q)); assert.equal(S.ctx.tasks.list().at(-1).to, 'gemini');
  await doit('room.steer', { text: 'One thing.', respond: 'no', to: 'Con' });
  await doit('settings.set', { patch: { participants: [{ id: 'Alpha', effort: 'high' }] } });
  assert.equal(S.ctx.config.participants.find((p) => p.id === 'fable').effort, 'high');
  await doit('room.chat', { text: 'As Alpha.' }, { by: 'Alpha' });
  assert.equal(S.ctx.chatList().at(-1).who, 'fable');
  const bad = await raw('task.create', { to: 'Gonzo', ask: 'anything' });
  assert.equal(bad.status, 400); assert.match(bad.body.error, /"Gonzo" is not an agent in this room \(here: Claude, Alpha, Neon\)/);
});

// ---------- B90: an engine's redirect links become the real pages ----------
const G = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/';
test('B90: redirect links in an answer become the page they stand for, with a name people can read', async () => {
  const { readableLinks, resolveLink, redirectOf } = await import('../server/links.mjs');
  const lookup = async (h) => [{ address: /intranet/.test(h) ? '10.0.0.7' : '93.184.216.34', family: 4 }];
  const asked = [];
  const fetchImpl = async (u, o) => { asked.push([u, o.method, o.manual]); if (/DEAD/.test(u)) throw new Error('timed out'); return new Response(null, { status: 302, headers: { location: /EVIL/.test(u) ? 'http://169.254.169.254/latest' : 'https://www.granola.ai/pricing' } }); };
  const out = await readableLinks(`Sources:\n- $14 Granola: ${G}AUZone-x_y\n- again [the page](${G}AUZone-x_y), and ${G}AUZone-x_yz.\n- [${G}DEAD1](${G}DEAD1)\n- plain https://otter.ai/pricing`, { fetchImpl, lookup });
  assert.equal(out, `Sources:\n- $14 Granola: [granola.ai/pricing](https://www.granola.ai/pricing)\n- again [the page](https://www.granola.ai/pricing), and [granola.ai/pricing](https://www.granola.ai/pricing).\n- [Google search source](${G}DEAD1)\n- plain https://otter.ai/pricing`);
  assert.deepEqual(asked[0].slice(1), ['HEAD', true]); // headers of the redirect only
  assert.equal(asked.filter(([u]) => u === `${G}AUZone-x_y`).length, 1);
  assert.deepEqual(await resolveLink(`${G}EVIL`, { fetchImpl, lookup }), { state: 'blocked' }); // never a private address
  assert.deepEqual(await resolveLink('https://www.google.com/url?q=https%3A%2F%2Fotter.ai%2Fpricing&sa=U', { fetchImpl, lookup }), { state: 'real', url: 'https://otter.ai/pricing' });
  assert.equal(redirectOf('https://www.google.com/search?q=x'), null);
  assert.equal(await readableLinks('No links here.', { fetchImpl: () => assert.fail('nothing to ask') }), 'No links here.');
});

test('room: B90 a redirect opened as a tab shows the real page under its site\'s name; one that fails still has a readable name', async () => {
  S.ctx.linkLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  S.ctx.linkFetch = async (u) => { if (/DEAD/.test(u)) throw new Error('no'); return new Response(null, { status: 302, headers: { location: 'https://www.granola.ai/pricing' } }); };
  const a = await doit('artifact.open_url', { url: `${G}AUZroom1`, title: `${G}AUZroom1` }, { app: true, by: 'human' });
  assert.equal(a.artifact.url, 'https://www.granola.ai/pricing'); assert.equal(a.artifact.title, 'granola.ai: Pricing');
  const b = await doit('artifact.open_url', { url: `${G}AUZroom2DEAD` }, { app: true, by: 'human' });
  assert.equal(b.artifact.title, 'Google search source'); assert.doesNotMatch(b.artifact.id, /auz/i);
  const c = await doit('artifact.open_url', { url: 'https://example.org/a/EsMdtyuhnkZ-AIEvH3sIC2Q3sPFkE0yXJUhuxYzGlPHv2kUaIs0_4QOSKdrCuzmjAHQ4roQz4mc8' }, { app: true, by: 'human' });
  assert.equal(c.artifact.title, 'example.org');
  S.ctx.linkFetch = S.ctx.linkLookup = null;
});

// ---------- B102, and the words of a long turn for the director ----------
test('B102: hiding the captions keeps their session a while; a long turn opens one; the mic off closes it', async () => {
  const { captionsPlan, Partials } = await import('../app/src/lib/voice/captions-plan.ts');
  assert.equal(captionsPlan({ can: true, shown: true, longTurn: false }), 'open');
  assert.equal(captionsPlan({ can: true, shown: false, longTurn: false }), 'linger');
  assert.equal(captionsPlan({ can: true, shown: false, longTurn: true }), 'open');
  assert.equal(captionsPlan({ can: false, shown: true, longTurn: true }), 'close');
  const p = new Partials();
  assert.equal(p.next('nobody talks', 0), null);
  p.start('it1', 1000);
  assert.deepEqual(p.next('So the idea is to ma', 21_000), { item_id: 'it1', text: 'So the idea is to', ms: 20_000 }); // the word still growing waits
  assert.equal(p.next('So the idea is to make', 41_000), null);
  assert.deepEqual(p.next('So the idea is to make one page for it all', 61_000), { item_id: 'it1', text: 'make one page for it', ms: 60_000 });
  p.end(); assert.equal(p.next('So the idea is to make one page for it all and more', 81_000), null);
});

test('room: the words of a long turn reach the director marked partial, and nothing else', async () => {
  const before0 = { turns: S.ctx.humanTurns.length, last: S.ctx.lastHuman.text };
  const streamed = { alpha: '', director: '' };
  const listen = async (who, as) => { const ctl = new AbortController(); const r = await fetch(`${BASE}/api/stream${as ? `?as=${as}` : ''}`, { headers: { 'x-conn-token': S.token }, signal: ctl.signal }); const rd = r.body.getReader(); (async () => { for (;;) { const { value, done } = await rd.read(); if (done) return; streamed[who] += new TextDecoder().decode(value); } })().catch(() => {}); return () => ctl.abort(); };
  const stops = [await listen('alpha', 'fable'), await listen('director')];
  await sleep(50); streamed.alpha = ''; streamed.director = '';
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'item_long' }, { type: 'conn.partial', item_id: 'item_long', text: 'Alpha, could you make a deck about', ms: 20_000 }]);
  const e = events('PARTIAL').at(-1);
  assert.match(e.text, /^\(partial, Nic is still talking, 20 s so far\) \.\.\. Alpha, could you make a deck about \.\.\.$/);
  assert.equal(e.data.partial, true);
  // no task, no transcript, no turn, nothing to the voices, and not on an agent's own stream
  assert.deepEqual({ turns: S.ctx.humanTurns.length, last: S.ctx.lastHuman.text }, before0);
  const words = /could you make a deck about/;
  assert.ok(!S.ctx.tasks.list().some((t) => words.test(t.ask))); assert.ok(!S.ctx.record.list().some((x) => words.test(x.text))); assert.equal(injected(words).length, 0);
  await until(() => /PARTIAL/.test(streamed.director));
  assert.doesNotMatch(streamed.alpha, /PARTIAL/);
  await rt([{ type: 'input_audio_buffer.speech_stopped', item_id: 'item_long' }, { type: 'conn.partial', item_id: 'item_long', text: 'too late', ms: 21_000 }]);
  assert.equal(events('PARTIAL').length, 1);
  for (const stop of stops) stop();
});

test('B87: what an agent writes into a slide is shown, never run, and reaches nothing', async () => {
  const { deckHtml, parseDeck } = await import('../server/deck.mjs');
  const nasty = ['<svg viewBox="0 0 10 10" onload="x()"><script>fetch("https://evil.example")</script><image href="https://evil.example/a.png"/><circle r="4" fill="red"/><use href="#ok"/></svg>',
    '<scr<script>ipt>alert(1)</scr</script>ipt>', '<meta http-equiv="refresh" content="0;url=https://evil.example">', '<a href="javascript:x()">go</a>', '<img src=https://evil.example/b.png onerror=x()>', '<form action="https://evil.example"><input name=a></form>', '<iframe srcdoc="<script>x()</script>"></iframe>'];
  const html = deckHtml(parseDeck(`# T\n${nasty.map((x, i) => `## Slide ${i}\n${x}\n`).join('')}`));
  const body = html.slice(html.indexOf('<body>'), html.indexOf('<script type="application/json"'));
  assert.doesNotMatch(body, /evil\.example|<script|onload|onerror|javascript:|<meta|<form|<iframe|srcdoc/i);
  assert.match(body, /<circle r="4" fill="red"\/>/); assert.match(body, /href="#ok"/);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
});

test('room: a question during a presentation is never taken for the hand-off that started it (final check call, 11 Dec)', async () => {
  await S.ctx.walk.stop?.('test');
  const t = (await S.ctx.tasks.create({ to: 'fable', ask: 'Answering Nic: go ahead', expects: { kind: 'other' } }, 'voice')).task;
  // earlier tests acted as Alpha, so the room may be waiting for its live session: it answers as that session
  if (S.ctx.tasks.get(t.id).status === 'queued' && /live session/.test(t.note || '')) await S.ctx.tasks.deliver(t.id, { summary: 'Starting.' }, 'fable');
  await until(() => ['delivered', 'failed'].includes(S.ctx.tasks.get(t.id).status));
  await doit('walkthrough.start', { steps: [{ say: 'One of three.' }, { say: 'Two of three.' }] }, { by: 'fable' });
  const had = new Set(S.ctx.tasks.list().map((x) => x.id)); await sleep(5);
  await say('Wait, who decides in this room?');
  const line = await until(() => events('WALK', (e) => /(asked|went on to) Alpha: t\d+$/.test(e.text)).at(-1));
  assert.match(line.text, /asked Alpha/); assert.ok(!had.has(line.data.task), 'its own task, so somebody answers it');
  S.ctx.walk.stop('test');
});

test('room: an answer its agent says aloud asks nothing of Conn; a short word of Conn\'s does not void the offer', async () => {
  const t = (await S.ctx.tasks.create({ to: 'gemini', ask: 'a thing', expects: { kind: 'other' } }, 'human')).task;
  const sent = []; const inject = S.ctx.inject; S.ctx.inject = (item, respond, o) => { sent.push([JSON.stringify(item), respond]); return inject(item, respond, o); };
  try { await S.ctx.tasks.deliver(t.id, { summary: 'Fifteen dollars, most of them.', aloud: true }, S.ctx.tasks.get(t.id).owner || 'gemini').catch(() => {}); } finally { S.ctx.inject = inject; }
  for (const [item, respond] of sent.filter(([x]) => /saying it aloud in its own voice/.test(x))) assert.equal(respond, 'no', item.slice(0, 80));
  S.ctx.walk.offer('fable', [{ say: 'Slide one, as offered.' }], { title: 'Offered', slides: 1 });
  S.ctx.bus.emit('fable', 'VOICE', "Your slides are ready. Say the word and I'll present them."); S.ctx.bus.emit('voice', 'SAY', 'Alright.');
  await say('Yes, go ahead.');
  await until(() => S.ctx.walk.state()?.title === 'Offered'); S.ctx.walk.stop('test');
});

// ---------- the second review of round 5 (codex-round5-2.md, part 2: 1, 3 to 6, 8 to 12) ----------
const speakStart = (id) => rt([{ type: 'input_audio_buffer.speech_started', item_id: id }]);
const speakStop = (id) => rt([{ type: 'input_audio_buffer.speech_stopped', item_id: id }]);
const clip = (url, status, extra = {}) => rt([{ type: 'conn.clip', url, status, ...extra }]);
const spoken = (re, from = 0) => events('VOICE', (e) => re.test(e.text)).slice(from);
const calm = async () => { S.ctx.walk.stop('test'); await sleep(20); S.ctx.owed?.clear(); S.ctx.floorRequests = []; S.ctx.floor = null; S.ctx.stoppedAt = 0; S.ctx.lastSpoken = null; S.ctx.liveClips?.clear(); S.ctx.heldAt = 0; S.ctx.humanTalkingAt = 0; S.ctx.agentSeen?.clear(); };

test('review 1: a line a noise cut early plays once: the app picks it up, and the room takes its own retry back', async () => {
  await calm(); oweAnswer(S.ctx, 'gemini', 'what did you find', 't901');
  const { url } = await doit('room.say', { text: 'Once and only once, please.', task: 't901' }, { by: 'gemini' });
  await clip(url, 'started'); await speakStart('rv1');
  await clip(url, 'cut', { heard_ms: 1000 });
  assert.equal(S.ctx.floorRequests.filter((r) => r.who === 'gemini').length, 1, 'kept, in case the app does not pick it up');
  await speakStop('rv1');
  assert.ok(S.ctx.floorRequests[0].after > Date.now() + 4000, 'and it gives the app the time to');
  await clip(url, 'started', { resumed: true });
  assert.equal(S.ctx.floorRequests.length, 0);
  await clip(url, 'played', { heard_ms: 4000 });
  await sleep(1500);
  assert.equal(spoken(/Once and only once/).length, 1); assert.equal(owed(S.ctx, 't901'), null);
});

test('review 1: Stop ends it: what was cut, what waits in line and what is still being made; the words stay in the chat', async () => {
  await calm(); oweAnswer(S.ctx, 'gemini', 'a', 't902'); oweAnswer(S.ctx, 'fable', 'b', 't903');
  const { url } = await doit('room.say', { text: 'Cut by Stop, very early.', task: 't902' }, { by: 'gemini' });
  await doit('room.say', { text: 'Waiting behind it.', task: 't903' }, { by: 'fable' }); // the floor is Neon's: in line
  await clip(url, 'started');
  // the cut's report and the Stop come in either order
  const cancelled = []; S.ctx.bus.tap((type, p) => { if (type === 'walkthrough' && p.cancel) cancelled.push(p.cancel); });
  await clip(url, 'cut', { heard_ms: 700 });
  await until(() => spoken(/Waiting behind it/)[0]); // the floor was free for an instant: its line is on its way to the app
  await doit('ui.set', { stop: true }, { app: true, by: 'human' });
  assert.equal(S.ctx.floorRequests.length, 0);
  const late = spoken(/Waiting behind it/)[0].data.url; assert.ok(cancelled.includes(late), 'and is taken back');
  await clip(late, 'dropped');
  await sleep(1500);
  assert.equal(spoken(/Cut by Stop/).length, 1); assert.equal(spoken(/Waiting behind it/).length, 1);
  for (const re of [/Cut by Stop, very early\.[\s\S]*pressed Stop/, /Waiting behind it\.[\s\S]*stopped before it was heard/]) assert.equal(S.ctx.chatList().filter((m) => re.test(m.text)).length, 1, String(re));
  await calm(); oweAnswer(S.ctx, 'gemini', 'a', 't904');
  const two = await doit('room.say', { text: 'Stop first, then its report.', task: 't904' }, { by: 'gemini' });
  await clip(two.url, 'started'); await doit('ui.set', { stop: true }, { app: true, by: 'human' }); await clip(two.url, 'cut', { heard_ms: 700 });
  await sleep(1300); assert.equal(spoken(/Stop first, then/).length, 1); assert.equal(owed(S.ctx, 't904'), null); assert.equal(S.ctx.floorRequests.length, 0);
});

test('review 1: cut early by his words to somebody else, it is still said again (never lost)', async () => {
  await calm(); oweAnswer(S.ctx, 'gemini', 'a', 't905');
  const { url } = await doit('room.say', { text: 'You still wait for this one.', task: 't905' }, { by: 'gemini' });
  await clip(url, 'started'); await speakStart('rv5'); await clip(url, 'cut', { heard_ms: 600 }); await speakStop('rv5');
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'rv5', transcript: 'The second slide looks nice to me.' }]);
  const again = await until(() => spoken(/You still wait for this one/)[1], 6000);
  assert.equal(again.data.answers, 't905'); await clip(again.data.url, 'played', { heard_ms: 2000 });
  assert.equal(owed(S.ctx, 't905'), null);
});

test('review 3: a redirect that leads to a private address, by number or by name, never reaches the stage', async () => {
  S.ctx.linkLookup = async (h) => { if (/gone/.test(h)) throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); return [{ address: /intranet/.test(h) ? '10.0.0.7' : '93.184.216.34', family: 4 }]; };
  const to = { R3lit: 'http://192.168.1.1/admin', R3name: 'https://intranet.example.com/secret', R3local: 'http://localhost:4482/', R3js: 'file:///etc/passwd' };
  S.ctx.linkFetch = async (u) => new Response(null, { status: 302, headers: { location: to[u.slice(G.length)] } });
  const before0 = S.ctx.artifacts.list().length; const on = S.ctx.view.get().stage.tab;
  for (const url of [...Object.keys(to).map((k) => G + k), 'https://www.google.com/url?q=http%3A%2F%2F10.1.1.1%2F', 'https://www.google.com/url?q=https%3A%2F%2Fintranet.example.com%2F']) {
    for (const [name, args] of [['artifact.open_url', { url }], ['artifact.set_url', { name: 'anything.url', url }]]) {
      const r = await raw(name, args, { app: true, by: 'human' });
      assert.equal(r.status, 403, `${name} ${url}`); assert.match(r.body.error, /private address/);
    }
  }
  assert.equal(S.ctx.artifacts.list().length, before0); assert.equal(S.ctx.view.get().stage.tab, on);
  const { readableLinks } = await import('../server/links.mjs');
  assert.equal(await readableLinks(`See [the page](${G}R3name).`, { fetchImpl: S.ctx.linkFetch, lookup: S.ctx.linkLookup }), 'See the page (link left out: it leads to a private address).');
  S.ctx.linkFetch = S.ctx.linkLookup = null;
});

test('review 4: "Neon, never mind" is no task: the work it was about stops, and nobody is asked anything', async () => {
  await calm(); S.ctx.tasks.list({ open: true }).forEach((t) => S.ctx.tasks.stop(t.id, {}, 'human')); await sleep(50);
  await say('Neon, what do the other apps charge, HOLD4000?');
  const t = await until(() => S.ctx.tasks.list({ open: true }).find((x) => x.to === 'gemini' && x.status === 'working'));
  const n0 = S.ctx.tasks.list().length;
  await say('Neon, never mind.');
  await until(() => S.ctx.tasks.get(t.id).status === 'cancelled');
  assert.match(S.ctx.tasks.get(t.id).note, /Nic called it off/);
  assert.equal(S.ctx.tasks.list().length, n0); assert.equal(owed(S.ctx, t.id), null);
  assert.deepEqual(S.ctx.tasks.get(t.id).said, ['what do the other apps charge, HOLD4000?'], 'nor a fragment of it');
  await doit('room.chat', { text: 'Neon, forget about it.' }, { app: true, by: 'human' }); // typed, with nothing left to call off
  assert.equal(S.ctx.tasks.list().length, n0);
  // what only looks like one is an ask; one with an ask in it does both
  const c = (x) => callOff(S.ctx, x);
  for (const x of ['Neon, never mind.', 'Never mind, Neon, I don\'t need it.', 'Okay, forget about it.', 'Thanks, I don\'t need that anymore, Neon.', 'Neon, stop.']) assert.equal(c(x)?.only, true, x);
  for (const x of ["Neon, don't stop until you find it.", 'Neon, can you cancel that subscription?', 'What should we stop doing?']) assert.equal(c(x), null, x);
  assert.equal(c('Never mind, Neon, check the yearly price instead.').only, false);
});

test('review 5: two questions to the same agent are two answers: hearing one settles that one only', async () => {
  await calm(); oweAnswer(S.ctx, 'gemini', 'first', 't911');
  const one = await doit('room.say', { text: 'The answer to the first.' }, { by: 'gemini' }); // no task named: the oldest
  oweAnswer(S.ctx, 'gemini', 'second', 't912'); // asked while the first is playing
  await clip(one.url, 'played', { heard_ms: 3000 });
  assert.equal(owed(S.ctx, 't911'), null); assert.ok(owed(S.ctx, 't912'));
  S.ctx.addressedAt.clear(); // more than a minute later
  const two = await doit('room.say', { text: 'The answer to the second.' }, { by: 'gemini' });
  assert.equal(two.spoken, true, two.note); assert.equal(spoken(/answer to the second/)[0].data.answers, 't912');
  await clip(two.url, 'played', { heard_ms: 3000 }); assert.equal(owed(S.ctx, 't912'), null);
});

test('review 6: a deck that lands while another agent presents waits, and is offered when that one is done', async () => {
  await calm();
  await doit('walkthrough.start', { title: 'Alpha first', steps: [{ say: 'Alpha one.' }, { say: 'Alpha two.' }] }, { by: 'fable' });
  const { playDirectives } = await import('../server/directives.mjs');
  oweAnswer(S.ctx, 'gemini', 'a deck, presented', 't921');
  const done = playDirectives(S.ctx, 'gemini', { plan: [{ say: 'Neon one.' }, { say: 'Neon two.' }], pace: 'auto', title: 'Neon deck', asked: true }, { asked: true, answers: 't921' });
  await sleep(50);
  assert.equal(S.ctx.walk.state().title, 'Alpha first'); assert.equal(S.ctx.walk.state().by, 'fable');
  for (const re of [/^Alpha one/, /^Alpha two/]) { const v = await until(() => spoken(re)[0]); await clip(v.data.url, 'played', { heard_ms: 900 }); }
  const ready = await until(() => spoken(/"Neon deck" is ready\. Say "go ahead"/)[0]);
  await clip(ready.data.url, 'played', { heard_ms: 900 }); assert.equal((await done).kept, true);
  await say('Go ahead.');
  await until(() => S.ctx.walk.state()?.title === 'Neon deck');
  await calm();
});

test('review 8: what may be an echo of an agent stays on the record and out of the agenda keeper\'s evidence', async () => {
  const { roomLog } = await import('../server/agenda-keeper.mjs'); const { roomTracker } = await import('../server/thin-host.mjs');
  await calm(); const seen = []; S.ctx.bus.onEmit((e) => seen.push(e));
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'rv8', transcript: 'We decided to launch on Friday with three plans.', unsure: true }]);
  const e = seen.find((x) => x.tag === 'STT'); assert.equal(e.data.unsure, true);
  const log = roomLog({ nameOf: () => 'Nic', kindOf: () => 'human' }); log.apply(e); assert.equal(log.size, 0);
  const tr = roomTracker(() => S.ctx.config); tr.apply(e); assert.deepEqual(tr.snapshot().last_lines, []);
  assert.ok(S.ctx.record.list().some((x) => /launch on Friday/.test(x.text)));
});

test('review 9: Undo never reverses a choice he made since, even when the value is the same again', async () => {
  const nudges = (v, o) => doit('settings.set', { patch: { meeting: { nudges: v } } }, o); const me = { app: true, by: 'human' };
  await nudges(true, me); await nudges(false); // Claude turns them off
  await nudges(true, me); await nudges(false, me); // he tries them on, and turns them off himself
  const u = await doit('settings.undo', {}, me);
  assert.deepEqual(u.kept, ['time reminders']); assert.equal(S.ctx.config.meeting.nudges, false);
  // two changes of an agent's, undone one after the other
  await doit('settings.set', { patch: { meeting: { agenda_max: 4 } } }); S.ctx.settingsLog.tell('director');
  await doit('settings.set', { patch: { meeting: { agenda_max: 3 } } }); S.ctx.settingsLog.tell('director');
  await doit('settings.undo', {}, me); assert.equal(S.ctx.config.meeting.agenda_max, 4);
  await doit('settings.undo', {}, me); assert.equal(S.ctx.config.meeting.agenda_max, 5);
  await nudges(true, me);
});

test('review 10: an agent revising its own deck revises it; changed by somebody else meanwhile, both are kept', async () => {
  const { agentJob, landResult } = await import('../server/named-agents.mjs');
  const alpha = S.ctx.config.participants.find((p) => p.id === 'fable');
  const deck = (s) => `Done.\n\n---DECK---\n# Pricing\n## Tiers\n- ${s}\nSay: Three tiers.\n## Why\n- anchor\nSay: The middle one.`;
  const t = { id: 't931', from: 'human', to: 'fable', ask: 'make a pricing deck', expects: { kind: 'other' } };
  await landResult(S.ctx, alpha, t, deck('first'));
  const id = 'pricing-deck.html'; assert.equal(S.ctx.artifacts.find(id).version, 1);
  const t2 = { ...t, id: 't932', ask: 'make your pricing deck shorter' };
  const pen = agentJob(S.ctx, alpha, { ask: t2.ask, by: 'human', task: t2 }).pen;
  const r = await landResult(S.ctx, alpha, t2, deck('second'), pen);
  assert.equal(r.artifact, id); assert.equal(S.ctx.artifacts.find(id).version, 2); assert.equal(S.ctx.artifacts.find('pricing-deck-2.html'), null);
  const pen3 = agentJob(S.ctx, alpha, { ask: t2.ask, by: 'human', task: t2 }).pen;
  await S.ctx.artifacts.write(id, '<!doctype html><p>His own hand</p>', 'human');
  const r3 = await landResult(S.ctx, alpha, { ...t2, id: 't933' }, deck('third'), pen3);
  assert.notEqual(r3.artifact, id); assert.match(String(await S.ctx.store.readText(`artifacts/${id}`)), /His own hand/);
});

test('review 11: closing an item makes the room for the one that replaces it', async () => {
  const K = await import('../server/agenda-keeper.mjs');
  for (const it of S.ctx.agenda.list()) if (it.status !== 'done') await doit('agenda.set_item', { item: it.id, status: 'done' });
  const a = (await doit('agenda.add_item', { text: 'Pricing', status: 'now' })).item.id;
  await doit('settings.set', { patch: { meeting: { agenda_follow: true, agenda_max: 1 } } }, { app: true, by: 'human' });
  const keeper = K.createAgendaKeeper(S.ctx, { settleMs: 0, brain: { model: 'given', decide: async () => ({ changes: [{ op: 'close', item: a, outcome: 'Pricing is done.', reason: 'r' }, { op: 'add', text: 'Accessibility', status: 'now', asked: true, why_new: 'asked', reason: 'r' }, { op: 'add', text: 'A third thing', asked: true, why_new: 'asked', reason: 'r' }], cost_usd: 0 }) } });
  const r = await keeper.onTurn({ text: 'Close pricing, it is done, and add accessibility to the agenda.', lines: [] });
  assert.deepEqual(r.results.slice(0, 2), ['done', 'done']); assert.match(r.results[2], /full \(1 of 1 open\)/);
  assert.deepEqual(S.ctx.agenda.list().filter((x) => x.status !== 'done').map((x) => x.text), ['Accessibility']);
  await doit('settings.set', { patch: { meeting: { agenda_follow: false, agenda_max: 5 } } }, { app: true, by: 'human' });
});

test('review 12: a plan with a price is a quick question; a plan to be made is work', async () => {
  const { isQuickAsk } = await import('../server/named-agents.mjs');
  for (const t of ['How much is the monthly plan?', 'Neon, what does the team plan cost?', 'Which plan is the cheapest?', 'Is the yearly plan worth it?']) assert.ok(isQuickAsk(t), t);
  for (const t of ['Make a plan for the launch', 'Neon, plan the launch for us', 'Can you plan my week?', 'I need a launch plan', 'Come up with a plan', "Let's plan the next call", 'Give me a plan for tomorrow']) assert.ok(!isQuickAsk(t), t);
  await calm(); for (const t of S.ctx.tasks.list()) t.twinned = true; // (nothing from the tests before is this same question)
  await say('How much is the monthly plan?');
  const o = await tool('ask_agent', { agent: 'gemini', question: 'Research monthly plan pricing across the market, with examples and sources' });
  const t = S.ctx.tasks.get(o.task_id); assert.equal(t.ask, 'How much is the monthly plan?'); assert.equal(t.expects.kind, 'other');
});

test("room: Conn passes on his newer question, and it is not folded into the one he asked by name just before", async () => {
  const sameAgent = async (first, then, handoff) => {
    await until(() => S.ctx.tasks.list().every((x) => x.to !== 'gemini' || ['delivered', 'failed', 'cancelled'].includes(x.status))); // nothing open to join
    await say(first); const a = await until(() => S.ctx.tasks.list().find((x) => x.to === 'gemini' && x.from === 'human' && first.includes(x.ask.slice(0, 20))));
    await sleep(5); if (then) await say(then);
    return [a, await S.ctx.tasks.create({ to: 'gemini', ask: handoff, expects: { kind: 'other' } }, 'voice')];
  };
  const [a, b] = await sameAgent('Neon, how many teams use Slite today?', 'And who runs the trial elsewhere?', 'Who offers the longest free trial?');
  assert.notEqual(b.task.id, a.id); assert.notEqual(b.routed, 'merged');
  const [c, d] = await sameAgent('Neon, what does Notion charge per seat?', 'Take your time.', "Find Notion's price per seat for small teams");
  assert.equal(d.task.id, c.id, 'the same question, passed on twice, stays one task');
});

test('room: words that arrive after he has begun to speak again still belong to the sentence they came from', async () => {
  await until(() => S.ctx.tasks.list().every((x) => x.to !== 'gemini' || ['delivered', 'failed', 'cancelled'].includes(x.status)));
  const ask = 'which of these apps has an offline mode?';
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'item_late' }, { type: 'input_audio_buffer.speech_stopped', item_id: 'item_late' }]); await sleep(5);
  const { task } = await S.ctx.tasks.create({ to: 'gemini', ask, expects: { kind: 'other' } }, 'voice'); await sleep(5);
  await rt([{ type: 'input_audio_buffer.speech_started', item_id: 'item_next' }]); const count = S.ctx.tasks.list().length;
  await rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: 'item_late', transcript: `Neon, ${ask}`, usage: { type: 'duration', seconds: 2 } }]);
  await until(() => events('TASK', (e) => e.data?.merged && e.text.includes(task.id)).length); assert.equal(S.ctx.tasks.list().length, count, 'one question, one task');
});

// ---------- the third review (codex-round5-3.md): the fixes of the fixes ----------
const owe = (who, ask, id) => oweAnswer(S.ctx, who, ask, id);
const transcript = (id, text) => rt([{ type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript: text }]);
const openTask = async (ask) => { const had = new Set(S.ctx.tasks.list().map((t) => t.id)); for (const t of S.ctx.tasks.list()) { t.twinned = true; delete t.said; } await say(`Neon, ${ask}`); return until(() => S.ctx.tasks.list().find((t) => !had.has(t.id) && t.status === 'working')); };
const clear = async () => { await calm(); for (const t of S.ctx.tasks.list({ open: true })) await S.ctx.tasks.stop(t.id, {}, 'human'); S.ctx.owed?.clear(); S.ctx.walk.takeBack?.(null); };

test('review 3: "never mind" is about the answer being said or just cut, then the one its words name; unsure, it kills no job', async () => {
  await clear();
  const job = await openTask('look at the yearly prices, HOLD5000');
  owe('gemini', 'how long are the trials', 't951'); S.ctx.owed.get('t951').at = S.ctx.owed.get(job.id).at - 1000;
  const { url } = await doit('room.say', { text: 'Fourteen days, most of them, and some give thirty.', task: 't951' }, { by: 'gemini' });
  await clip(url, 'started'); await speakStart('n1'); await clip(url, 'cut', { heard_ms: 2100 }); await speakStop('n1');
  const n0 = S.ctx.tasks.list().length;
  await transcript('n1', 'Never mind, keep working on the other one.');
  assert.equal(S.ctx.tasks.get(job.id).status, 'working'); assert.ok(owed(S.ctx, job.id)); assert.equal(S.ctx.tasks.list().length, n0);
  // two on their way and nothing to tell them apart: none is stopped, and he is told
  S.ctx.agentSeen?.clear(); S.ctx.lastSpoken = null; owe('gemini', 'who are the competitors', 't952');
  await say('Neon, never mind.');
  assert.equal(S.ctx.tasks.get(job.id).status, 'working'); assert.ok(owed(S.ctx, 't952'));
  assert.match(S.ctx.chatList().at(-1).text, /^Nothing was stopped: more than one answer is on its way \(Neon: "look at the yearly prices/);
  // its words tell them apart
  await say('Neon, never mind the competitors.');
  assert.equal(owed(S.ctx, 't952'), null); assert.equal(S.ctx.tasks.get(job.id).status, 'working');
  await say('Neon, never mind the yearly price question.');
  await until(() => S.ctx.tasks.get(job.id).status === 'cancelled');
  assert.equal(S.ctx.tasks.list().length, n0, 'none of it is an ask');
});

test('review 3: a call-off with its subject is whole; one with an ask behind it, or an order in the same words, is an ask', () => {
  const c = (x) => callOff(S.ctx, x);
  for (const x of ['Neon, never mind the pricing question.', 'Never mind about the yearly prices for now, Neon.', 'Neon, forget about what they charge.', 'Never mind checking the yearly price.', 'Neon, never mind, keep going with the other one.']) assert.equal(c(x)?.only, true, x);
  for (const x of ['Never mind, check the yearly price.', 'Neon, never mind the pricing question and check the trials.', 'Never mind check the yearly price instead.', "I don't need the table, just the total."]) assert.equal(c(x)?.only, false, x);
  assert.deepEqual(c('Neon, never mind the pricing.').about, ['pricing']);
});

test('room: an order that starts like a call-off reaches its agent', async () => {
  await clear(); const n0 = S.ctx.tasks.list().length;
  await say('Neon, cancel that subscription in the example.');
  await until(() => S.ctx.tasks.list().length === n0 + 1);
});

test('review 3: the report of a clip Stop ended comes seconds late: nothing is said again; a line sent after Stop is its own', async () => {
  await clear(); owe('gemini', 'a', 't961');
  const { url } = await doit('room.say', { text: 'Ended by Stop, reported late.', task: 't961' }, { by: 'gemini' });
  await clip(url, 'started'); await doit('ui.set', { stop: true }, { app: true, by: 'human' });
  S.ctx.stoppedAt -= 60_000; // a minute later
  await clip(url, 'cut', { heard_ms: 800 });
  assert.equal(S.ctx.floorRequests.length, 0); assert.equal(owed(S.ctx, 't961'), null);
  assert.ok(S.ctx.chatList().some((m) => /Ended by Stop, reported late\.[\s\S]*stopped before it was heard/.test(m.text)));
  // a new answer right after Stop, cut early by his words: that one is still owed
  await clear(); await doit('ui.set', { stop: true }, { app: true, by: 'human' }); owe('gemini', 'b', 't962');
  const two = await doit('room.say', { text: 'Asked for after Stop.', task: 't962' }, { by: 'gemini' });
  await clip(two.url, 'started'); await clip(two.url, 'cut', { heard_ms: 500 });
  assert.equal(S.ctx.floorRequests.length, 1); await clear();
});

test('review 3: the original picked up after its retry was heard, or while it is, is taken back', async () => {
  const cancelled = []; S.ctx.bus.tap((type, p) => { if (type === 'walkthrough' && p.cancel) cancelled.push(p.cancel); });
  for (const heard of [true, false]) {
    await clear(); const id = heard ? 't963' : 't964'; owe('gemini', 'a', id); const re = new RegExp(`Said twice ${heard}`);
    const { url } = await doit('room.say', { text: `Said twice ${heard}, never.`, task: id }, { by: 'gemini' });
    await clip(url, 'started'); await clip(url, 'cut', { heard_ms: 900 });
    S.ctx.floorRequests[0].after = 1; S.ctx.bus.emit('human', 'VAD', 'x'); await rt([{ type: 'input_audio_buffer.speech_started', item_id: `p${id}` }, { type: 'input_audio_buffer.speech_stopped', item_id: `p${id}` }]);
    S.ctx.floorRequests.forEach((r) => { r.after = 1; });
    const again = await until(() => spoken(re)[1]);
    await clip(again.data.url, 'started'); if (heard) await clip(again.data.url, 'played', { heard_ms: 3000 });
    await clip(url, 'started', { resumed: true });
    assert.ok(cancelled.includes(url)); assert.ok(!cancelled.includes(again.data.url));
  }
  await clear();
});

test('review 3: two lines made at the same time, with no task named, are two answers', async () => {
  await clear(); owe('gemini', 'one', 't971'); owe('gemini', 'two', 't972');
  const { doAction } = await import('../server/actions.mjs'); const line = (text) => doAction(S.ctx, 'room.say', { text }, { by: 'gemini', channel: 'room' });
  const [a, b] = await Promise.all([line('Same time, one.'), line('Same time, two.')]);
  const ids = [a, b].map((r) => events('VOICE', (e) => e.data?.url === r.url)[0].data.answers);
  assert.deepEqual([...ids].sort(), ['t971', 't972']); await clear();
});

test('review 3: an answer that waits during a hold is said after Resume, however long it was', async () => {
  await clear(); owe('gemini', 'a', 't981'); giveFloorTo('fable');
  await doit('room.say', { text: 'Kept through the hold.', task: 't981' }, { by: 'gemini' });
  const hold = (on) => doit('ui.set', { hold: on }, { app: true, by: 'human' });
  await hold(true); S.ctx.floor = null;
  const r = S.ctx.floorRequests[0]; r.at -= 60_000; r.since = Date.now() - 60_000; // a minute of it
  const chats = S.ctx.chatList().length;
  await sleep(100); assert.equal(spoken(/Kept through the hold/).length, 0);
  await hold(false);
  await until(() => spoken(/Kept through the hold/)[0], 3000);
  assert.equal(S.ctx.chatList().length, chats); await clear();
});
const giveFloorTo = (who) => { S.ctx.floor = { to: who, by: who, since: Date.now(), auto: true, clips: new Set() }; };

test('review 3: "Okay" does not cancel a walkthrough he asked for that waits for the floor; "never mind" does', async () => {
  await clear(); owe('gemini', 'walk me through the prices', 't983'); giveFloorTo('fable');
  await doit('walkthrough.start', { title: 'The prices', steps: [{ say: 'Price one.' }, { say: 'Price two.' }] }, { by: 'gemini' });
  await say('Okay.');
  assert.equal(S.ctx.floorRequests.length, 1); S.ctx.floorRequests[0].after = 1; S.ctx.floor = null;
  await speakStart('ok2'); await speakStop('ok2'); S.ctx.floorRequests[0].after = 1;
  await until(() => spoken(/^Price one/)[0], 4000);
  await clear(); owe('gemini', 'walk me through the trials', 't984'); giveFloorTo('fable');
  await doit('walkthrough.start', { title: 'The trials', steps: [{ say: 'Trial one.' }, { say: 'Trial two.' }] }, { by: 'gemini' });
  await say('Neon, never mind.'); await until(() => !S.ctx.walk.running());
  assert.equal(spoken(/^Trial one/).length, 0); await clear();
});

test('review 3: a deck kept for later says nothing once he called it off; a stand-in does not end another\'s tour', async () => {
  const { playDirectives } = await import('../server/directives.mjs');
  for (const [who, name, floor] of [['gemini', 'Neon', false], ['director', 'Claude', true]]) {
    await clear(); const id = `t99${floor ? 1 : 0}`;
    await doit('walkthrough.start', { title: 'Alpha presents', steps: [{ say: `Alpha here ${floor}.` }, { say: 'Alpha on.' }] }, { by: 'fable' });
    owe(who, 'a deck, presented', id);
    const done = playDirectives(S.ctx, who, { plan: [{ say: 'Kept one.' }, { say: 'Kept two.' }], pace: 'auto', title: `Kept ${name}`, asked: true }, { asked: true, floor, answers: id });
    await sleep(50); assert.equal(S.ctx.walk.state()?.by, 'fable', 'still the one who presents');
    await say(`${name}, never mind.`);
    S.ctx.walk.stop('done'); await done; await sleep(100);
    assert.equal(spoken(new RegExp(`Kept ${name}" is ready`)).length, 0);
  }
  await clear();
});

test('review 3: a wrapper the room\'s own fetch refuses is refused; Undo keeps his choice through two undos, and works after an equal write', async () => {
  const { resolveLink } = await import('../server/links.mjs');
  assert.deepEqual(await resolveLink(`${G}R4refused`, { fetchImpl: async () => { throw Object.assign(new Error('refused'), { blocked: true }); } }), { state: 'blocked' });
  const set = (v, o) => doit('settings.set', { patch: { meeting: { nudges: v } } }, o); const me = { app: true, by: 'human' }; const tell = () => { S.ctx.settingsLog.tell('director'); S.ctx.settingsLog.tell('fable'); };
  await set(true, me); await set(false); tell(); await set(true, me); await set(false, me); // his own choice: off
  await set(true, { by: 'fable' }); tell();
  await doit('settings.undo', {}, me); assert.equal(S.ctx.config.meeting.nudges, false, 'back to his choice');
  await doit('settings.undo', {}, me); assert.equal(S.ctx.config.meeting.nudges, false, 'and no further');
  await set(true, me); await set(false); await set(false); tell(); // the same agent, the same value twice
  await doit('settings.undo', {}, me); assert.equal(S.ctx.config.meeting.nudges, true);
});

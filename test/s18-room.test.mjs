// S18 (17 Dec, Test 6: naming Conn Live): B260 and B264 (a website opened as a tab: page.open, Conn's open_page),
// B263 (Conn's own line heard back as Nic's turn) and B265 (the Codex logo's weight, Neon's own Antigravity mark).
// Words and timings are Test 6's own (feed.log and events.jsonl of 2026-12-17-test-6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s18-')));
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const H = await import('../app/src/lib/voice/handover.ts');
const W = await import('../app/src/lib/mark-weight.ts');
const O = await import('../app/src/lib/orb-look.ts');
const P = await import('../server/page-open.mjs');
const D = await import('../server/directives.mjs');
const { voiceTools, voiceAction, doAction } = await import('../server/actions.mjs');
const { createRealtimeLogger } = await import('../server/realtime.mjs');
const { avatarOk } = await import('../server/brand.mjs');

// ---------- B260, B264: the tool ----------
test('B260: Conn\'s tools include open_page, host only, and it is page.open; "open band.ai as a tab" is in its description', () => {
  const ctx = { config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }, { id: 'panel', kind: 'voice', name: 'Ada' }] } };
  const tool = voiceTools(ctx, 'voice').find((t) => t.name === 'open_page');
  assert.ok(tool, 'Conn can open a website');
  assert.match(tool.description, /"open band\.ai as a tab"/);
  assert.match(tool.description, /never set_view/);
  assert.deepEqual(tool.parameters.required, ['url']);
  assert.equal(voiceAction('open_page').action.name, 'page.open');
  assert.deepEqual(voiceAction('open_page').action.who, ['human', 'voice', 'agent'], 'agents and the director call the action');
  assert.ok(!voiceTools(ctx, 'panel').some((t) => t.name === 'open_page'), 'a panel voice does not');
});

test('B260: an address as said, and what set_view may take for a website', () => {
  assert.equal(P.pageAddress('band.ai'), 'https://band.ai/');
  assert.equal(P.pageAddress('www.band.ai/pricing.'), 'https://www.band.ai/pricing');
  assert.equal(P.pageAddress('localhost:3000'), 'http://localhost:3000/');
  assert.equal(P.pageAddress('https://band.ai/x'), 'https://band.ai/x');
  for (const bad of ['javascript:alert(1)', 'mailto:someone@example.com', 'file:///etc/passwd', 'https://user:pw@band.example', 'band', 'band ai', '']) assert.equal(P.pageAddress(bad), null, bad);
  assert.equal(P.siteIn('band.ai'), 'https://band.ai/', 'Test 6: Conn\'s set_view focus "band.ai"');
  assert.equal(P.siteIn('https://example.org'), 'https://example.org/');
  for (const doc of ['notes.md', 'board.excalidraw', 'deck.html', 'conn.url', 'naming-ledger', 'settings']) assert.equal(P.siteIn(doc), null, doc);
});

// ---------- the scheduler: "open band.ai" is one silent call ----------
test('B264 in the scheduler: "Con, can you please open band.ai as a web artifact tab, please?" is open_page, and the tab is the answer', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const x = room();
  const called = [];
  x.r.api.tool = async (name, args) => { x.r.tools.push(name); called.push(JSON.parse(args)); return { output: { artifact: { id: 'band-ai.url' }, url: 'https://band.ai/', framable: true } }; };
  // 16:12:07: the turn as the call heard it, and the model's reply scripted as the tool now asks for
  x.start('t1'); await x.pass(300); x.words('Con, can you please open band.ai as an artifact, web artifact tab, please?'); x.stop('t1'); await x.pass(900);
  const id = 'r1';
  x.ev('response.created', { response: { id } });
  x.ev('response.output_item.added', { item: { type: 'function_call' } });
  x.ev('response.done', { response: { id, status: 'completed', output: [{ type: 'function_call', name: 'open_page', call_id: 'op1', arguments: JSON.stringify({ url: 'band.ai' }) }] } });
  await x.pass(600);
  assert.deepEqual(x.r.tools, ['open_page']);
  assert.deepEqual(called, [{ url: 'band.ai' }]);
  assert.equal(x.creates(), 1, 'nothing more is said: not "You\'ve got the latest board v20" (16:12:15)');
  assert.ok(x.reports.some((e) => e.type === 'conn.quiet' && e.why === 'view'), 'a screen change, its own answer');
  // a site that refuses being framed: its tab says so, and Conn says it in one line (not quiet)
  const y = room();
  y.r.api.tool = async (name) => { y.r.tools.push(name); return { output: { url: 'https://band.ai/', framable: false, note: 'band.ai does not allow being shown inside the room' } }; };
  y.start('t2'); await y.pass(300); y.words('Open band.ai.'); y.stop('t2'); await y.pass(900);
  y.ev('response.created', { response: { id: 'r2' } });
  y.ev('response.output_item.added', { item: { type: 'function_call' } });
  y.ev('response.done', { response: { id: 'r2', status: 'completed', output: [{ type: 'function_call', name: 'open_page', call_id: 'op2', arguments: '{"url":"band.ai"}' }] } });
  await y.pass(600);
  assert.equal(y.creates(), 2, 'its result is spoken: the site cannot be shown here, the link is in the chat');
});

// ---------- B263: the echo guard ----------
const T6_LINE = 'Understood. I will wait.';
const T6_HEARD = 'I understand. I wait.';
test('B263: the short echo match: Test 6\'s pair, and the near misses that are his', () => {
  assert.equal(H.wholeEcho(T6_HEARD, T6_LINE, H.ECHO_WORDS_AFTER), false, 'what let it through: four words, misheard');
  assert.equal(H.shortEcho(T6_HEARD, T6_LINE), true);
  assert.equal(H.shortEcho('Understood, I will wait.', T6_LINE), true);
  for (const his of ['I don\'t understand. Wait.', 'No, don\'t wait.', 'Understood. I will wait for Codex and the board first.', 'Wait.', 'I understand.', 'Wait two minutes.'])
    assert.equal(H.shortEcho(his, T6_LINE), false, his);
  // a reply made of the line's words is an answer to its question, not its echo
  assert.equal(H.shortEcho('Open band.ai as a tab.', 'Should I open band.ai as a tab?'), false);
  assert.equal(H.shortEcho('Ship Friday.', 'The plan is to ship it on Friday.'), false, 'two words of a long line');
  assert.equal(H.ECHO_GAP_MS, 8000);
});

test('B263 in the scheduler (15:39:19 to 15:39:28): Conn\'s line heard back is dropped as echo; the same words after a long gap, and a near miss, are his', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const S = await import('../app/src/lib/voice/scheduler.ts');
  // Test 6: Conn says the line, Nic's sound begins as it plays (15:39:19), the line stops, his "turn" closes 8.4 s later
  const conn = async (x) => { x.reply(T6_LINE, 'r_wait'); x.ev('output_audio_buffer.started'); await x.pass(1600); };
  let x = room();
  await conn(x);
  x.start('i_echo'); await x.pass(100); x.ev('output_audio_buffer.stopped');
  await x.pass(8300); x.stop('i_echo'); await x.pass(900);
  assert.equal(S.hearFinal('i_echo', T6_HEARD), 'echo', 'not his turn');
  const rep = x.reports.find((e) => e.type === 'conn.turn' && e.item_id === 'i_echo' && e.verdict === 'echo');
  assert.equal(rep.verdict, 'echo'); assert.equal(rep.why, 'short'); assert.equal(rep.line, T6_LINE); assert.equal(rep.gap_ms, 0);
  assert.ok(x.sent.some((e) => e.type === 'conversation.item.delete'), 'out of Conn\'s conversation too');

  // a near miss in the same moment: his own words, kept
  x = room();
  await conn(x);
  x.start('i_his'); await x.pass(100); x.ev('output_audio_buffer.stopped');
  await x.pass(2000); x.stop('i_his'); await x.pass(900);
  assert.equal(S.hearFinal('i_his', 'No, I don\'t want you to wait.'), null);
  assert.ok(!x.reports.some((e) => e.type === 'conn.turn' && e.verdict === 'echo'));

  // the same words, begun 20 s after the line ended: a real repeat of his, kept
  x = room();
  await conn(x);
  x.ev('output_audio_buffer.stopped'); await x.pass(20_000);
  x.start('i_late'); await x.pass(1500); x.stop('i_late'); await x.pass(900);
  assert.equal(S.hearFinal('i_late', T6_HEARD), null);
  assert.ok(!x.reports.some((e) => e.type === 'conn.turn' && e.verdict === 'echo'));

  // an agent's clip (not only Conn) is an echo source too: begun 3 s after it ended
  x = room();
  await x.clip('/audio/say-wait.mp3', 'Understood. I will wait.', 'director'); await x.clipStarts();
  x.r.clipEl.onended?.(); await x.pass(3000);
  x.start('i_clip'); await x.pass(1200); x.stop('i_clip'); await x.pass(900);
  assert.equal(S.hearFinal('i_clip', T6_HEARD), 'echo');
  S.reset();
});

test('B263: the server logs a short echo as an ECHO line', () => {
  const events = [];
  const bus = { emit: (src, tag, text, o) => { const e = { seq: events.length + 1, ts: new Date().toISOString(), src, tag, text, data: o?.data }; events.push(e); bus.recent.push(e); return e; }, recent: [], span: () => ({}), turn: { id: 't', t0: 0 }, newTurn() {} };
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', host: true }] },
    humanId: 'human', names: { human: 'Nic' }, nameOf: (id) => ({ voice: 'Conn' }[id] || id), state: { counters: { cost_usd: 0 } }, saveState() {}, bus,
    chatPost: () => {}, inject: () => {}, sysItem: (t) => t,
  };
  const { onEvent } = createRealtimeLogger(ctx);
  onEvent({ type: 'conn.turn', event_id: 'e1', item_id: 'i1', verdict: 'echo', why: 'short', said: T6_HEARD, line: T6_LINE, gap_ms: 0 }, 'voice');
  const e = events.at(-1);
  assert.equal(e.tag, 'ECHO');
  assert.match(e.text, /^not Nic: "I understand\. I wait\." is the line just said \("Understood\. I will wait\."\)/);
  assert.equal(e.data.short, true); assert.equal(e.data.line, T6_LINE);
});

// ---------- B265: the logos ----------
test('B265: Codex\'s >_ is held at x1.6; Claude and the others are as they were', () => {
  const codex = { area: 0.0401, bw: 0.4188, bh: 0.3438, bx: 0.5, by: 0.5 };
  assert.ok(W.weightScale(codex) > 1.9, `the weight formula alone (x${W.weightScale(codex).toFixed(2)}, B231)`);
  assert.equal(W.MARK_MAX['logo:codex'], 1.6);
  assert.equal(W.markFit(codex, W.CLAUDE_INK, W.MARK_MAX['logo:codex']).scale, 1.6);
  assert.equal(W.markFit(W.CLAUDE_INK).scale, 1);
  const alpha = { area: 0.0938, bw: 0.75, bh: 0.5188, bx: 0.5, by: 0.47 };
  assert.equal(W.markFit(alpha).scale, W.weightScale(alpha), 'no cap for the others');
  const orb = fs.readFileSync(path.join(ROOT, 'app/src/components/living-orb.tsx'), 'utf8');
  const glass = fs.readFileSync(path.join(ROOT, 'app/src/components/primitives.tsx'), 'utf8');
  assert.match(orb, /fitOfCanvas\(raw, who && MARK_MAX\[who\]\)/); assert.match(glass, /useMarkFit\(file, MARK_MAX\[look\.mark\]\)/);
});

test('B265: Neon wears Antigravity\'s own mark (Test 6: avatar logo:gemini, runtime antigravity); a plain Gemini engine keeps the spark', () => {
  const m = (o) => ({ id: 'x', name: 'X', avatar: '', runtime: '', model: '', mode: 'job', role: '', ...o });
  assert.equal(O.markOf(m({ id: 'neon', name: 'Neon', avatar: 'logo:antigravity', runtime: 'antigravity', model: 'gemini-4-neon-high' })), 'logo:antigravity');
  assert.equal(O.markOf(m({ id: 'neon', name: 'Neon', runtime: 'antigravity' })), 'logo:antigravity', 'by its engine');
  assert.equal(O.markOf(m({ id: 'neon', name: 'Neon', avatar: 'logo:gemini', runtime: 'antigravity', model: 'gemini-4-neon-high' })), 'logo:antigravity', 'Test 6\'s own config: logo:gemini was the stand-in');
  assert.equal(O.markOf(m({ name: 'G', model: 'gemini-3.8-flash' })), 'spark');
  assert.equal(O.LOOK.gemini.mark, 'logo:antigravity');
  assert.deepEqual(O.lookOf('logo:antigravity', '').paint, O.LOOK.gemini.paint, 'in Neon\'s own glass');
  assert.equal(O.lookOf('spark', '').mark, 'spark', 'the spark keeps its own mark in that glass');
  // (merged with S18 board, B259) an agent given a colour of its own wears it, Antigravity's mark in that colour
  assert.equal(O.lookOf('logo:antigravity', '#1F9D55').paint.hue, '#1F9D55'); assert.equal(O.lookOf('logo:antigravity', '#1F9D55').mark, 'logo:antigravity');
  assert.ok(avatarOk('logo:antigravity') && avatarOk('logo:codex'));
  const svg = fs.readFileSync(path.join(ROOT, 'app/src/assets/antigravity.svg'), 'utf8');
  assert.match(svg, /<title>Google Antigravity<\/title>/); assert.match(svg, /fill="#FFFFFF"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'app/src/lib/roster.ts'), 'utf8'), /antigravity: "logo:antigravity"/);
});

// ---------- the server: page.open, set_view on a website, the room block's page ----------
test('S18 server: page.open as Conn, an agent and the human; the room\'s URL rules; set_view "band.ai"; the room block\'s page', async () => {
  const { startServer } = await import('../server/index.mjs');
  const dir = path.join(TMP, 'room');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), 'S18 room.');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S18 room', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
    { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex' },
    { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'antigravity' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 5180 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  const ctx = srv.ctx;
  await ctx.markStarted();
  // the web, as this test sees it: band.ai refuses being framed (frame-ancestors 'self', as on 17 Dec), example.org does not
  ctx.linkLookup = async (h) => [{ address: /intranet/.test(h) ? '10.0.0.7' : '93.184.216.34', family: 4 }];
  const probes = [];
  ctx.probeFetch = async (u) => { probes.push(u); return { headers: new Headers(/band\.ai/.test(u) ? { 'content-security-policy': "frame-ancestors 'self'" } : {}) }; };
  const chat = []; const post = ctx.chatPost; ctx.chatPost = (m, o) => { const out = post(m, o); chat.push(out); return out; };
  const VOICE = { channel: 'voice' }; const HUMAN = { channel: 'app' }; const CODEX = { channel: 'cli', by: 'codex' };
  const pages = () => ctx.bus.recent.filter((e) => e.tag === 'PAGE');
  try {
    // 16:12:08, Conn: "can you please open band.ai as an artifact, web artifact tab, please?"
    ctx.lastHuman = { text: 'Con, can you please open band.ai as an artifact, web artifact tab, please?', at: Date.now() };
    const r = await doAction(ctx, 'page.open', { url: 'band.ai' }, VOICE);
    assert.equal(r.url, 'https://band.ai/'); assert.equal(r.framable, false);
    assert.match(r.artifact.id, /\.url$/); assert.equal(ctx.artifacts.find(r.artifact.id).url, 'https://band.ai/');
    assert.equal(ctx.view.get().stage.tab, r.artifact.id, 'the tab is on the stage: its card offers Open in browser');
    const card = chat.find((m) => m.id === r.card);
    assert.ok(card && card.who === 'voice' && /\[band\.ai\]\(https:\/\/band\.ai\/\)/.test(card.text) && /forbids being shown/.test(card.text), 'a chat card with the link');
    assert.match(r.note, /Open in browser/);
    assert.ok(pages().some((e) => /refuses being framed/.test(e.text)));

    // a site that frames: a tab, no card; asked again, the same tab comes forward
    const n = chat.length;
    const e1 = await doAction(ctx, 'page.open', { url: 'https://example.org', title: 'Example' }, { channel: 'cli' });
    assert.equal(e1.framable, true); assert.equal(chat.length, n, 'no card');
    const e2 = await doAction(ctx, 'page.open', { url: 'example.org' }, VOICE);
    assert.equal(e2.artifact.id, e1.artifact.id); assert.equal(e2.existing, true, 'one tab per address');

    // the room's URL rules, for anyone but the human
    await assert.rejects(doAction(ctx, 'page.open', { url: 'javascript:alert(1)' }, CODEX), /not a web address/);
    await assert.rejects(doAction(ctx, 'page.open', { url: 'https://user:secret@band.example' }, VOICE), /not a web address/);
    await assert.rejects(doAction(ctx, 'page.open', { url: 'http://localhost:3000/admin' }, CODEX), /private or local address/);
    await assert.rejects(doAction(ctx, 'page.open', { url: 'intranet.corp.example' }, VOICE), /private or local address/, 'a name that leads to 10.0.0.7');
    await assert.rejects(doAction(ctx, 'page.open', { url: 'http://192.168.1.1' }, CODEX), /private or local address/);
    // the human's own local app: his to open; once the room shows it, an agent may open another page of it
    const mine = await doAction(ctx, 'page.open', { url: 'localhost:3000', reason: 'my app' }, { ...HUMAN, by: 'human' });
    assert.equal(ctx.artifacts.find(mine.artifact.id).kind, 'app');
    const theirs = await doAction(ctx, 'page.open', { url: 'http://localhost:3000/#/settings' }, CODEX);
    assert.ok(theirs.artifact.id);

    // B264 (16:12:07): Conn's set_view focus "band.ai" opens it (it was a 404); a missing doc is still a 404
    const sv = await doAction(ctx, 'view.set', { focus: 'linear.app', reason: 'Opening linear.app as requested by Nic' }, VOICE);
    assert.equal(sv.via, 'set_view'); assert.equal(ctx.artifacts.find(sv.artifact.id).url, 'https://linear.app/');
    const again = await doAction(ctx, 'view.set', { focus: 'band.ai', reason: 'Opening band.ai as requested by Nic' }, VOICE);
    assert.notEqual(again.applied, false); assert.equal(ctx.view.get().stage.tab, r.artifact.id, 'a site already open: its tab comes forward');
    await assert.rejects(doAction(ctx, 'view.set', { focus: 'naming-notes.md', reason: 'x' }, VOICE), /nothing to focus called/);

    // B260: a read-only job's room block opens a website when he asked to see it; otherwise it is a link
    const parsed = D.parseDirectives(`Here.\n\n\`\`\`room\n${JSON.stringify({ page: { url: 'band.ai/pricing', title: 'Band pricing' }, say: 'It is on the stage.' })}\n\`\`\``);
    assert.deepEqual(parsed.problems, []); assert.deepEqual(parsed.directives.page, { url: 'https://band.ai/pricing', title: 'Band pricing' });
    ctx.lastHuman = { text: 'Codex, open their pricing page.', at: Date.now() };
    const out = await D.playDirectives(ctx, 'codex', { ...parsed.directives, plan: [] }, { asked: true });
    assert.ok(out.page && ctx.artifacts.find(out.page).url === 'https://band.ai/pricing', JSON.stringify(out));
    ctx.lastHuman = { text: 'Good. Keep going with the names.', at: Date.now() };
    const before = chat.length;
    const quiet = await D.playDirectives(ctx, 'codex', { plan: [], release: false, page: { url: 'https://stripe.com/' } }, { asked: false });
    assert.equal(quiet.page, undefined);
    assert.ok(chat.slice(before).some((m) => /wanted to show \[https:\/\/stripe\.com\/\]/.test(m.text)), 'a link he can click');
    const local = await D.playDirectives(ctx, 'codex', { plan: [], release: false, page: { url: 'http://10.1.2.3/' } }, { asked: true });
    assert.equal(local.page, undefined, 'a private address is never opened from a room block');
    assert.ok(D.parseDirectives('```room\n{"page": {"url": "javascript:alert(1)"}}\n```').problems.includes('page.url must be a web address, e.g. https://band.ai'));
    assert.ok(D.parseDirectives('```room\n{"page": "band.ai"}\n```').directives.page, 'a bare address is enough');
  } finally {
    await srv.close();
  }
});

// ---------- the Codex review of fix/s18-room (21 items, 6 P1) ----------
test('review P1: a correction that drops a "not" or changes an amount is never an echo; a question inside a line is matched as one', () => {
  assert.equal(H.shortEcho('Stop it.', 'Do not stop it.'), false);
  assert.equal(H.shortEcho('Send fifty dollars.', 'Send fifty thousand dollars.'), false);
  assert.equal(H.shortEcho('Open it.', 'Open it? I can.'), false, 'his answer to the question in the line');
  assert.equal(H.shortEcho(T6_HEARD, T6_LINE), true, 'Test 6 still');
});

test('review P1 and P2 in the scheduler: a line begun after his sound, and a muted filler, are no echo source', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const S = await import('../app/src/lib/voice/scheduler.ts');
  // "Friday at four." and Conn's answer "Friday at four is confirmed." begun after his sound: his turn stays
  let x = room();
  x.start('i_fri'); await x.pass(1200); x.stop('i_fri');
  x.reply('Friday at four is confirmed.', 'r_fri'); x.ev('output_audio_buffer.started'); await x.pass(600);
  assert.equal(S.hearFinal('i_fri', 'Friday at four.'), null);
  assert.ok(!x.reports.some((e) => e.type === 'conn.turn' && e.verdict === 'echo'));
  // a muted filler nobody heard: the same words said right after are his
  x = room();
  x.start('t1'); await x.pass(300); x.words('Why is it still loading?'); x.stop('t1'); await x.pass(900);
  x.reply('Let me think about how to explain this.', 'r_mute');
  assert.equal(x.r.voiceEl.muted, true, 'muted, unheard');
  x.ev('output_audio_buffer.started'); await x.pass(800); x.ev('output_audio_buffer.stopped'); await x.pass(500);
  x.start('i_his'); await x.pass(1500); x.stop('i_his'); await x.pass(300);
  assert.equal(S.hearFinal('i_his', 'Let me think about how to explain this.'), null);
  S.reset();
});

test('review P1 in the scheduler: captions that look like Conn\'s line wait for the final; no reply is made on them', async () => {
  const { room } = await import('./fixtures/scheduler-room.mjs');
  const S = await import('../app/src/lib/voice/scheduler.ts');
  const T = await import('../app/src/lib/voice/turn.ts');
  const x = room();
  x.reply(T6_LINE, 'r_wait'); x.ev('output_audio_buffer.started'); x.ev('response.done', { response: { id: 'r_wait', status: 'completed', output: [] } }); await x.pass(1600);
  const before = x.creates();
  x.start('i_cap'); await x.pass(100); x.ev('output_audio_buffer.stopped');
  x.words(T6_HEARD); await x.pass(400); x.stop('i_cap'); await x.pass(1500);
  assert.equal(x.creates(), before, 'held: the captions alone ask nothing of Conn');
  assert.equal(S.hearFinal('i_cap', T6_HEARD), 'echo');
  await x.pass(T.ECHO_FINAL_WAIT_MS + 500);
  assert.equal(x.creates(), before, 'and nothing after the final either');
  // his own words in the same moment are answered as ever
  const y = room();
  y.reply(T6_LINE, 'r_wait2'); y.ev('output_audio_buffer.started'); y.ev('response.done', { response: { id: 'r_wait2', status: 'completed', output: [] } }); await y.pass(1600);
  const b2 = y.creates();
  y.start('i_q'); await y.pass(100); y.ev('output_audio_buffer.stopped');
  y.words('What time is the call tomorrow?'); await y.pass(400); y.stop('i_q'); await y.pass(300);
  assert.equal(S.hearFinal('i_q', 'What time is the call tomorrow?'), null); await y.pass(3000);
  assert.equal(y.creates(), b2 + 1);
  S.reset();
});

test('review P1: a job\'s page needs his affirmative ask; review P2: "browse" is a screen change; P3: a written URL keeps its marks', async () => {
  for (const yes of ['Con, can you please open band.ai as an artifact, web artifact tab, please?', 'Codex, open their pricing page.', 'My request here is that you open up a new web artifact where we browse band.ai.', 'Could you browse band.ai?'])
    assert.equal(P.asksToOpen(yes, ['Codex', 'Neon']), true, yes);
  for (const no of ['Do not open any websites.', 'We have three open questions.', 'Good. Keep going with the names.', "Don't show me their site."])
    assert.equal(P.asksToOpen(no, ['Codex']), false, no);
  const L = await import('../app/src/lib/voice/logic.ts');
  assert.deepEqual(L.askLeft('Could you browse band.ai?', 1, false), null, 'the tab is the whole answer');
  assert.equal(P.pageAddress('https://example.org/#!'), 'https://example.org/#!');
  assert.equal(P.pageAddress('https://example.org/?q=yes!'), 'https://example.org/?q=yes!');
  assert.equal(P.pageAddress('band.ai.'), 'https://band.ai/', 'a spoken one loses the sentence\'s mark');
  assert.ok(D.parseDirectives('```room\n{"page": {"url": ["example.org"]}}\n```').problems.includes('page.url must be a web address, e.g. https://band.ai'));
  assert.ok(D.parseDirectives(`\`\`\`room\n${JSON.stringify({ page: `example.org/${'a'.repeat(2100)}` })}\n\`\`\``).problems.some((p) => /page\.url is too long/.test(p)));
  // the stage's known host list and page.open's are one list
  const rules = fs.readFileSync(path.join(ROOT, 'app/src/lib/link-rules.ts'), 'utf8');
  const appList = [...rules.match(/UNFRAMABLE = \[([\s\S]*?)\];/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(P.UNFRAMABLE, appList);
});

test('S18 review, server: verified destinations only, redirects checked before the tab, host-only, archived tabs, proposals, set_view options, the stand-in and the confirmations', async () => {
  const { startServer } = await import('../server/index.mjs');
  const { BlockedError } = await import('../server/safe-fetch.mjs');
  const dir = path.join(TMP, 'room2');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'artifacts', 'notes.md'), '# Notes\n');
  fs.writeFileSync(path.join(dir, 'brief.md'), 'S18 review room.');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S18 review', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }, { id: 'panel', kind: 'voice', name: 'Ada' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' },
    { id: 'codex', kind: 'agent', name: 'Codex', mode: 'job', runtime: 'codex' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: 5190 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  const ctx = srv.ctx;
  await ctx.markStarted();
  ctx.linkLookup = async (h) => { if (/nowhere/.test(h)) throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }); return [{ address: '93.184.216.34', family: 4 }]; };
  const fetched = [];
  ctx.probeFetch = async (u) => { fetched.push(u); if (/redir\.example/.test(u)) throw new BlockedError('refused: 10.0.0.9 is a private or local address'); if (/github\.com/.test(u)) throw new Error('timed out'); return { headers: new Headers() }; };
  const chat = []; const post = ctx.chatPost; ctx.chatPost = (m, o) => { const out = post(m, o); chat.push(out); return out; };
  const VOICE = { channel: 'voice' }; const CODEX = { channel: 'cli', by: 'codex' };
  const tabs = () => ctx.artifacts.list().filter((a) => /\.url$/.test(a.id)).map((a) => a.url);
  try {
    ctx.lastHuman = { text: 'Conn, open their site.', at: Date.now() };
    // P1: a name the server could not resolve is not public: refused, and its link is in the chat for him
    await assert.rejects(doAction(ctx, 'page.open', { url: 'nowhere.example' }, VOICE), /could not check where it leads/);
    assert.ok(chat.some((m) => /\[nowhere\.example\]\(https:\/\/nowhere\.example\/\)/.test(m.text)), 'a link he can open');
    // P1: a redirect to a private address is refused before any tab exists
    await assert.rejects(doAction(ctx, 'page.open', { url: 'https://redir.example/go' }, CODEX), /redirects to a private or local address/);
    assert.ok(!tabs().some((u) => /redir/.test(u)), 'no tab was written');
    assert.ok(fetched.some((u) => /redir\.example/.test(u)), 'the chain was fetched (and vetted) first');
    // P2: open_page is the host's: a panel voice reaches it neither directly nor through set_view
    await assert.rejects(doAction(ctx, 'page.open', { url: 'example.org' }, { channel: 'voice', by: 'panel' }), /host's/);
    await assert.rejects(doAction(ctx, 'view.set', { focus: 'example.org', reason: 'x' }, { channel: 'voice', by: 'panel' }), /host's/);
    // P2: an archived tab is not an open site
    await doAction(ctx, 'page.open', { url: 'localhost:4400' }, { channel: 'app', by: 'human' });
    const local = ctx.artifacts.list().find((a) => /localhost:4400/.test(a.url));
    assert.ok((await doAction(ctx, 'page.open', { url: 'http://localhost:4400/b' }, CODEX)).artifact, 'open: allowed');
    for (const a of ctx.artifacts.list().filter((x) => /localhost:4400/.test(x.url))) await doAction(ctx, 'artifact.archive', { name: a.id }, { channel: 'app', by: 'human' }).catch(() => doAction(ctx, 'ui.set', { archive: a.id }, { channel: 'app', by: 'human' }));
    void local;
    await assert.rejects(doAction(ctx, 'page.open', { url: 'http://localhost:4400/c' }, CODEX), /private or local address/);
    // P2: the probe timed out on a known unframable host: the stage's list decides, as the tab does, and the card is posted
    const gh = await doAction(ctx, 'page.open', { url: 'https://github.com/org/repo' }, CODEX).catch((e) => e);
    assert.ok(gh instanceof Error, 'unverified (a timeout) is not public either');
    ctx.probeFetch = async (u) => { fetched.push(u); return { headers: new Headers() }; };
    const probe = await import('../server/probe.mjs');
    void probe;
    // P2: set_view on a website keeps its other options (beside: the split)
    const sv = await doAction(ctx, 'view.set', { focus: 'example.org', beside: 'notes.md', reason: 'side by side' }, VOICE);
    assert.equal(sv.via, 'set_view'); assert.equal(ctx.view.get().stage.beside, 'notes.md', 'the split is made');
    // P2: a proposal is said as one, never as opened on screen
    ctx.view.moved(); ctx.lastHuman = null; ctx.turns.speechStoppedAt = 0;
    const prop = await doAction(ctx, 'page.open', { url: 'example.net' }, VOICE);
    assert.equal(prop.applied, false); assert.ok(prop.proposal, 'the proposal is passed on');
    assert.ok(ctx.bus.recent.some((e) => e.tag === 'PAGE' && /not on screen/.test(e.text)));
    // P1: a job's page needs his affirmative ask; "Do not open any websites" is none, even with asked: true
    ctx.lastHuman = { text: 'Do not open any websites.', at: Date.now() };
    const n = tabs().length;
    let out = await D.playDirectives(ctx, 'codex', { plan: [{ say: 'It is on the stage.' }], release: false, page: { url: 'https://example.com/' } }, { asked: true });
    assert.equal(out.page, undefined); assert.equal(tabs().length, n);
    // P2: and its "It is on the stage." is not said
    assert.equal(out.said, 0); assert.equal(out.stopped, 'its page is not on screen');
    // P2: a stand-in never opens a page over his own paused tour
    ctx.lastHuman = { text: 'Codex, open their pricing page.', at: Date.now() };
    const walk = ctx.walk; ctx.walk = { ...walk, state: () => ({ by: 'codex', status: 'paused' }), running: () => false };
    out = await D.playDirectives(ctx, 'codex', { plan: [], release: false, page: { url: 'https://example.com/pricing' } }, { standin: true });
    ctx.walk = walk;
    assert.equal(out.page, undefined, 'a link, not a page');
    // P2: a page-only answer of the director's stand-in, handed the floor, is played
    const st = D.standInAnswer(ctx, { id: 't9', floor: true }, '```room\n{"page": "example.com/about"}\n```');
    assert.ok(st.plan && st.plan.page, 'not dropped as empty');
  } finally {
    await srv.close();
  }
});

// S17, the 17 Dec Test 5 (docs/backlog.md B227 to B233): the room's UI.
// - B227: the caption has no line above it; the speaker's orb and name are larger; the human's last line from the call is
//   corrected in the chat.
// - B228: the stage bar's proposal chip has a divider only when something sits before it.
// - B229: a press anywhere in the composer that is not a control focuses the input.
// - B230: a card waiting for its answer is "thinking" and three dots, one line high; a private ask's answer takes its
//   card's place (no "Working on a private ask" left, no "Answered privately").
// - B231: every logo on the orbs at Claude's visual weight.
// - B232: Conn's voice picker lists the voices of its model; a model change fixes a voice that does not belong.
// - B233: the maker's mark beside every model; a gradient avatar for every voice, from its catalog tags.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-s17-')));
const DIR = path.join(TMP, 'session');
const FAKE = path.join(ROOT, 'test/fixtures/fake-runtime.mjs');
Object.assign(process.env, { CONN_LIVE_HOME: path.join(TMP, 'home'), CONN_LIVE_FAKE_PROVIDERS: '1', CONN_LIVE_NO_KEYCHAIN: '1', CONN_LIVE_CLAUDE: FAKE, CONN_LIVE_CODEX: FAKE });
delete process.env.OPENAI_API_KEY;

const L = await import('../app/src/lib/chat-list.ts');
const NL = await import('../app/src/lib/notify-logic.ts');
const SB = await import('../app/src/lib/stage-bar.ts');
const W = await import('../app/src/lib/mark-weight.ts');
const V = await import('../app/src/lib/voice-catalog.ts');
const G = await import('../server/gemini-live.mjs');
const { privateAnswer } = await import('../server/actions.mjs');
const { startServer } = await import('../server/index.mjs');

const src = (f) => fs.readFileSync(path.join(ROOT, 'app/src', f), 'utf8');
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'server/voices.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 10000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timed out waiting'); await sleep(40); } }

/* ------------------------------------------------------------------ B227: captions */

const turn = (id, who, text, done = true) => ({ id, who, text, done });

test('B227: the chat shows the human\'s last finished line from the call; a line still being said leaves the one before', () => {
  const turns = [turn('t1', 'human', 'First thing.'), turn('t2', 'voice', 'Sure.'), turn('t3', 'human', 'In terms of the model and then the names.')];
  assert.equal(L.lastSpoken(turns, 'human').id, 't3', 'his newest line, even with an agent line after it');
  assert.equal(L.lastSpoken([...turns, turn('t4', 'human', 'And the', false)], 'human').id, 't3', 'still talking: the finished one stays (no flicker)');
  assert.equal(L.lastSpoken([...turns, turn('say-human-3', 'human', 'typed')], 'human').id, 't3', 'not a say- line');
  assert.equal(L.lastSpoken([...turns, turn('stt-1', 'human', 'live words')], 'human').id, 't3', 'not a live-captions line');
  assert.equal(L.lastSpoken([turn('t1', 'human', '   ')], 'human'), undefined, 'nothing said: no line');
  assert.equal(L.lastSpoken([turn('t1', 'voice', 'Hi.')], 'human'), undefined);
});

test('B227: the spoken line sits among the chat messages by when it was heard', () => {
  const chat = [{ time: '2026-12-17T12:00:00.000Z' }, { time: '2026-12-17T12:01:00.000Z' }, { time: '2026-12-17T12:03:00.000Z' }];
  assert.equal(L.spokenIndex(chat, '2026-12-17T12:02:00.000Z'), 2, 'after the lines before it, before the one after');
  assert.equal(L.spokenIndex(chat, '2026-12-17T12:09:00.000Z'), 3, 'last when newest');
  assert.equal(L.spokenIndex([], '2026-12-17T12:09:00.000Z'), 0);
});

test('B227: no line above the caption; the tag is larger with more air; the correction lives in the chat', () => {
  const c = src('components/call.tsx');
  assert.doesNotMatch(c, /function Previous\b|<Previous\b/, 'the line above the caption is gone');
  assert.doesNotMatch(c, /function Correctable\b|<Correctable\b/, 'the caption is only read');
  assert.match(c, /const \{ current, listening \} = useCaptionTurns\(\);/);
  assert.match(c, /const size = small \? 20 : 30;/, 'the orb: 30 px (was 20), 20 px small (was 16)');
  assert.match(c, /small \? "gap-2 text-\[12\.5px\]" : "gap-2\.5 text-\[16px\]"/, 'the name: 16 px (was 13) with more room from the orb');
  assert.match(c, /big \? "mb-1" : "mb-0\.5"/, 'air under the tag (B339 took about half of B227\'s mb-4 / mb-2 back)');
  const chat = src('components/chat.tsx');
  assert.match(chat, /function SpokenLine\(/);
  assert.match(chat, /api\.correct\(turn\.id, text\)/, 'the voice is told what he actually said');
  assert.match(chat, /const spoken = members\.length \|\| !kept \? undefined : kept;/, 'the room\'s chat only, never a private thread');
  assert.match(chat, /said on the call\{saving \? ", saving\.\.\." : fixedTo !== undefined \? ", corrected" : ""\}/);
});

/* ------------------------------------------------------------------ B228: the proposal's divider */

test('B228: a divider only between two parts of the bar', () => {
  assert.equal(SB.dividerBefore(['proposal'], 'proposal'), false, 'a proposal alone: no divider (Test 5, 13:46:01)');
  assert.equal(SB.dividerBefore(['tour', 'proposal'], 'proposal'), true);
  assert.equal(SB.dividerBefore(['address', 'proposal', 'more'], 'proposal'), true);
  assert.equal(SB.dividerBefore(['address', 'proposal', 'more'], 'more'), true);
  assert.equal(SB.dividerBefore(['tour'], 'tour'), false);
  assert.equal(SB.dividerBefore(null, 'proposal'), false);
  const c = src('components/stage-bar.tsx');
  assert.match(c, /\{lead && <Sep \/>\}/);
  assert.match(c, /if \(part === "proposal"\) return chip\(true, dividerBefore\(parts, part\)\);/);
  assert.match(c, /\{chip\(false, true\)\}/, 'while an address is typed, the form sits before it');
});

/* ------------------------------------------------------------------ B229: the composer */

test('B229: a press in the composer focuses the input unless it lands on a control or in the input', () => {
  // an element as the DOM sees it: what `closest` finds for each selector in COMPOSER_CONTROLS
  const el = (...matches) => ({ closest: (sel) => (sel.split(',').some((s) => matches.includes(s.trim())) ? {} : null) });
  assert.equal(L.composerPressFocuses(el()), true, 'the box, its padding, the hint line: focus');
  assert.equal(L.composerPressFocuses(el('button')), false, 'Send, Attach, Mention, a chip\'s remove');
  assert.equal(L.composerPressFocuses(el('a')), false);
  assert.equal(L.composerPressFocuses(el('[aria-label="Message"]')), false, 'in the input: the caret goes where it was pressed');
  assert.equal(L.composerPressFocuses(el('[contenteditable="true"]')), false);
  assert.equal(L.composerPressFocuses(null), false);
  const c = src('components/chat.tsx');
  assert.match(c, /if \(!composerPressFocuses\(e\.target as Element\)\) return;\s*e\.preventDefault\(\);[^\n]*\n\s*prompt\.focus\(\{ at: "end" \}\);/);
  assert.match(c, /data-composer-box=""/);
});

/* ------------------------------------------------------------------ B230: thinking */

test('B230: a card waiting for its answer is thinking; an answer, an ended card or a withdrawn one is not', () => {
  assert.equal(L.thinkingCard({ status: 'running', job: 'j1' }), true, 'Working on a private ask / Working on: ...');
  assert.equal(L.thinkingCard({ status: 'queued', job: 'j1' }), true, 'Queued: ...');
  assert.equal(L.thinkingCard({ status: 'done', job: 'j1', placeholder: true }), true, 'a task\'s Done: ... until its answer');
  assert.equal(L.thinkingCard({ status: 'done', job: 'j1' }), false, 'its answer');
  assert.equal(L.thinkingCard({}), false, 'a plain message');
  assert.equal(L.thinkingCard({ status: 'failed', job: 'j1' }), false, 'a failure says so');
  assert.equal(L.thinkingCard({ status: 'running', job: 'j1', gone: true }), false);
  const c = src('components/chat.tsx');
  assert.match(c, /const waiting = thinkingCard\(m\);/);
  assert.match(c, /\{waiting && <Thinking color=\{ink\(who\.color\) \?\? who\.color\} \/>\}/, 'the dots in the agent\'s colour');
  assert.match(c, /className="flex h-\[22\.75px\] items-center gap-1\.5 text-\[14px\] leading-relaxed/, 'one line of a message (14 px, relaxed): nothing jumps when the answer comes');
  assert.match(c, /\{!waiting && toolRowsShown\(m\) && <Steps/, 'no tool rows under it');
  assert.match(src('styles.css'), /@keyframes thinking-dot/);
});

test('B230 server: privateAnswer posts the answer under its card\'s id; an empty answer or a room that ended withdraws the card', () => {
  const posts = []; let live = true;
  const ctx = { live: () => live, chatPost: (m, o) => (posts.push({ m, o }), m) };
  privateAnswer(ctx, { id: 'j8' }, { who: 'alpha', where: { thread: 'alpha', to: ['alpha'] }, text: 'Honestly, "like" may be too strong a word.' });
  assert.deepEqual(posts[0].m, { id: 'job-j8', who: 'alpha', via: 'chat', private: true, thread: 'alpha', to: ['alpha'], text: 'Honestly, "like" may be too strong a word.' });
  assert.deepEqual(posts[0].o, { persist: false }, 'a private answer never reaches chat.md');
  privateAnswer(ctx, { id: 'j9' }, { who: 'alpha', where: null, text: 'Yes.' });
  assert.equal(posts[1].m.id, 'job-j9');
  assert.match(posts[1].m.text, /^_Private answer_\n\nYes\.$/);
  privateAnswer(ctx, { id: 'j10' }, { who: 'alpha', where: { thread: 'alpha', to: ['alpha'] }, text: '' });
  assert.equal(posts[2].m.gone, true, 'nothing to say: the card leaves');
  live = false;
  privateAnswer(ctx, { id: 'j11' }, { who: 'alpha', where: { thread: 'alpha', to: ['alpha'] }, text: 'late' });
  assert.equal(posts[3].m.gone, true, 'the room ended: the card leaves, no answer');
  const jobs = fs.readFileSync(path.join(ROOT, 'server/jobs.mjs'), 'utf8');
  assert.doesNotMatch(jobs, /'Answered privately\.'/, 'the placeholder text is gone from the job card');
});

let S; let ctx;
const CONFIG = { title: 'S17 room', participants: [
  { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
  { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' }] };
before(async () => {
  fs.mkdirSync(path.join(DIR, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'brief.md'), 'A test brief.');
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify(CONFIG));
  for (let i = 0; i < 10 && !S; i++) { try { S = await startServer({ dir: DIR, port: 4990 + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  ctx = S.ctx; ctx.endGraceMs = 300;
  await ctx.markStarted();
});
after(async () => { await S?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('B230 server: a private ask in a thread is one card, working then its answer in place; no "Answered privately."', async () => {
  const { askAgent } = await import('../server/actions.mjs');
  const seen = [];
  const post = ctx.chatPost;
  ctx.chatPost = (m, o) => { seen.push({ ...m }); return post(m, o); };
  try {
    const r = askAgent(ctx, { question: 'Are you here?', deliver: 'none', thread: 'director', to: ['director'] }, 'human');
    const id = `job-${r.job_id}`;
    await until(() => seen.some((m) => m.id === id && !m.status && m.text), 20000);
    const card = seen.filter((m) => m.id === id);
    assert.ok(card[0].status === 'queued' || card[0].status === 'running', 'it starts as a working card (the app draws it thinking)');
    assert.ok(card.every((m) => m.text !== 'Answered privately.'), 'no placeholder answer');
    assert.equal(seen.filter((m) => m.thread === 'director' && m.who === 'director').every((m) => m.id === id), true, 'one message in the thread for the ask: its card, then its answer');
    const last = ctx.chatList().filter((m) => m.id === id);
    assert.equal(last.length, 1);
    assert.equal(last[0].private, true);
    assert.equal(last[0].thread, 'director');
    assert.ok(last[0].text && !last[0].status, 'the answer took the card\'s place');
  } finally { ctx.chatPost = post; }
});

/* ------------------------------------------------------------------ B231: the logos' weight */

test('B231: each logo scaled to Claude\'s visual weight, kept inside its square, its ink centred', () => {
  assert.equal(W.weightScale(W.CLAUDE_INK), 1, 'Claude is the reference');
  // measured at FIT (17 Dec): a room's wide bird logo (padded viewBox), the bundled Codex >_ (a padded 64 square)
  const wide = { area: 0.0938, bw: 0.75, bh: 0.5188, bx: 0.5, by: 0.47 };
  const codex = { area: 0.0401, bw: 0.4188, bh: 0.3438, bx: 0.5, by: 0.5 };
  const heavy = { area: 0.442, bw: 0.7625, bh: 0.8, bx: 0.5, by: 0.5 }; // a filled square mark
  const a = W.weightScale(wide), x = W.weightScale(codex), g = W.weightScale(heavy);
  assert.ok(a > 1.25, `the wide bird grows (x${a.toFixed(2)})`);
  assert.ok(wide.bw * a <= W.MAX_SIDE + 1e-9, 'and stays inside its square');
  assert.ok(x > 1.7 && x < 2.2, `Codex grows by about two (x${x.toFixed(2)})`);
  assert.ok(g < 1, `a heavy filled mark shrinks a little (x${g.toFixed(2)})`);
  const f = W.markFit(wide);
  assert.ok(Math.abs(f.dy - 0.03 * f.scale) < 1e-9, 'its ink box is moved to the middle');
  assert.equal(W.weightScale({ area: 0, bw: 0, bh: 0, bx: 0.5, by: 0.5 }), 1, 'an empty mark: as it is');
});

test('B231: the ink of a buffer', () => {
  const N = 10; const px = new Uint8ClampedArray(N * N * 4);
  for (let y = 2; y < 6; y++) for (let x = 3; x < 9; x++) px[(y * N + x) * 4 + 3] = 255; // a 6x4 block
  const k = W.inkOf(px, N);
  assert.equal(k.area, 24 / 100);
  assert.equal(k.bw, 0.6); assert.equal(k.bh, 0.4);
  assert.equal(k.bx, 0.6); assert.equal(k.by, 0.4);
  assert.deepEqual(W.inkOf(new Uint8ClampedArray(N * N * 4), N), { area: 0, bw: 0, bh: 0, bx: 0.5, by: 0.5 });
});

test('B231: the canvas orbs and the CSS glass both weigh their marks', () => {
  const orb = src('components/living-orb.tsx');
  assert.match(orb, /masks\.set\(who, weighed\(c\)\);/, 'a logo file');
  assert.match(orb, /if \(who === "spark"\)[^\n]*masks\.set\(who, weighed\(c\)\)/, 'the spark too');
  assert.doesNotMatch(orb, /who === "alpha" \? 0\.96 : 0\.8/, 'no hand-tuned size for one mark');
  const glass = src('components/primitives.tsx');
  assert.match(glass, /const fit = useMarkFit\(file(?:, MARK_MAX\[look\.mark\])?\);/); // (B265: with a mark's cap)
  assert.match(glass, /scale\(\$\{fit\.scale\}\)/);
  assert.doesNotMatch(glass, /look\.mark === "alpha" \? 0\.66 : 0\.56/);
});

/* ------------------------------------------------------------------ B232: Conn's voices follow its model */

const LIB = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/src/lib/gemini-voices.json'), 'utf8')).voices;

test('B232: the cached Gemini library has the voices Live 1 takes, English, with their own fields', () => {
  assert.ok(LIB.length > 700, `${LIB.length} English voices`);
  const ids = new Set(LIB.map((v) => v.id));
  for (const id of ['zephyr', 'puck', 'kore', 'erinome', 'charon', 'achird', 'en-us-elio', 'en-gb-storyteller-2', 'en-us-techagent-4']) assert.ok(ids.has(id), `${id} (page 2 of the API holds puck, kore, zephyr, erinome)`);
  assert.ok(LIB.every((v) => /^en-/.test(v.language)), 'English only');
  assert.ok(LIB.every((v) => v.id && v.name && v.persona && v.gender && v.pitch && v.description), 'every voice has its persona, gender, pitch and description');
  assert.equal(ids.size, LIB.length, 'no duplicates');
  const s = fs.readFileSync(path.join(ROOT, 'scripts/gemini-voices.mjs'), 'utf8');
  assert.match(s, /token = d\.nextPageToken \|\| d\.next_page_token/, 'the refresh follows every page');
  assert.match(s, /--probe/, 'and checks a voice with one live session');
});

test('B232: Conn on gemini-live-1 defaults to Zephyr, the Live API default (verified live); marin maps to it', () => {
  assert.equal(V.GEMINI_DEFAULT_VOICE, G.GEMINI_DEFAULT_VOICE, 'one default, app and server');
  assert.equal(V.GEMINI_DEFAULT_VOICE, 'zephyr');
  assert.ok(LIB.some((v) => v.id === V.GEMINI_DEFAULT_VOICE));
  assert.equal(V.hostVoiceFor('gemini-live-1', 'marin'), 'zephyr', 'Test 5: marin on Gemini shows (and saves) Zephyr');
  assert.equal(V.hostVoiceFor('gemini-live-1', 'en-us-elio'), 'en-us-elio', 'any library voice is kept, the personas too');
  assert.equal(V.hostVoiceFor('gemini-live-1', 'iP95p4xoKVk53GoZ742B'), 'zephyr', 'an ElevenLabs ID is not one');
  assert.equal(V.hostVoiceFor('gemini-live-1', ''), 'zephyr');
  assert.equal(V.hostVoiceFor('gpt-realtime-2.1', 'zephyr'), 'marin');
  assert.equal(V.hostVoiceFor('gpt-realtime', 'cedar'), 'cedar');
  assert.deepEqual(V.hostVoices('gpt-realtime-2.1').map((v) => v.value), ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse']);
  const setup = G.geminiSetup({ model: 'gemini-live-1', instructions: 'x', voice: 'marin' });
  assert.equal(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'zephyr', 'the server names it too (marin is refused by Live 1 with 1007)');
  const c = src('components/settings.tsx');
  assert.match(c, /isGeminiLive\(hostModel\) \? <GeminiVoicePick value=\{hostVoice\}/);
  assert.match(c, /saveVoice\(hostModelPatch\(v, /, 'a model change saves a voice that belongs (review S17: from the stored one)');
});

test('B232: the picker groups by language then persona family, US and UK first, companions first; search finds by any field', () => {
  const groups = V.groupVoices(LIB);
  assert.equal(groups[0].language, 'en-US');
  assert.equal(groups[0].persona, 'Companion & Peer');
  assert.ok(groups.findIndex((g) => g.language === 'en-GB') < groups.findIndex((g) => g.language === 'en-IN'));
  assert.equal(groups.reduce((n, g) => n + g.voices.length, 0), LIB.length, 'every voice in one group');
  const warmUk = V.groupVoices(LIB, 'warm british');
  assert.ok(warmUk.length && warmUk.every((g) => g.voices.every((v) => /warm/i.test(`${v.description} ${v.persona}`))), 'every word must match');
  assert.ok(V.groupVoices(LIB, 'zephyr')[0].voices.some((v) => v.id === 'zephyr'));
  assert.deepEqual(V.groupVoices(LIB, 'no-such-voice-anywhere'), []);
  assert.equal(V.personaFamily('Companion & Peer / Digital Assistant (Parent)'), 'Companion & Peer');
  assert.equal(V.languageName('en-GB'), 'British English');
});

test('B232, B233: the app\'s TTS voice tags are the catalog\'s (server/voices.json)', () => {
  const g = Object.fromEntries(CATALOG.google.map((x) => [x.id, x])); const e = Object.fromEntries(CATALOG.elevenlabs.map((x) => [x.id, x]));
  const same = (v, x) => assert.deepEqual(v.tags, { energy: x.energy, warmth: x.warmth, register: x.register, accent: x.accent }, v.value);
  for (const v of V.TTS_VOICES.google) same(v, g[v.value]);
  for (const v of V.TTS_VOICES.elevenlabs) same(v, e[v.value]);
  for (const v of V.TTS_VOICES.openai) assert.ok(v.tags, `${v.value} has tags`);
});

/* ------------------------------------------------------------------ B233: makers' marks and voice avatars */

test('B233: every model in every picker has its maker', () => {
  assert.equal(V.providerOf('gemini-live-1'), 'google');
  assert.equal(V.providerOf('gpt-realtime-2.1'), 'openai');
  assert.equal(V.providerOf('eleven_v4_turbo'), 'elevenlabs');
  assert.equal(V.providerOf('gemini-3.8-flash-lite-tts'), 'google');
  assert.equal(V.providerOf('gpt-transcribe'), 'openai');
  assert.equal(V.providerOf('opus'), 'anthropic');
  for (const m of [...V.HOST_MODELS, ...V.TTS_MODELS, ...V.STT_MODELS, ...V.BRAIN_MODELS]) assert.equal(V.providerOf(m.value), m.provider, m.value);
  const c = src('components/settings.tsx');
  for (const label of ['Voice model', 'Transcription model', 'Director speech model', 'Research model']) assert.match(c, new RegExp(`label="${label}"[^\\n]*icon=\\{modelIcon\\}`), label);
  assert.match(c, /label="Voice" value=\{hostVoice\}[^\n]*icon=\{voiceIcon\}/);
  assert.match(c, /label="Director voice"[^\n]*icon=\{voiceIcon\}/);
  for (const f of ['openai.svg', 'gemini-color.svg', 'elevenlabs.svg', 'claude.svg']) assert.ok(fs.existsSync(path.join(ROOT, 'app/src/assets', f)), f);
  assert.match(fs.readFileSync(path.join(ROOT, 'app/src/assets/elevenlabs.svg'), 'utf8'), /<title>ElevenLabs<\/title>/, 'the official mark (Simple Icons)');
});

test('B233: a voice\'s avatar is made from its tags, the same every time, and tells voices apart', () => {
  const a = V.voiceAvatar('en-us-elio');
  assert.deepEqual(V.voiceAvatar('en-us-elio'), a, 'deterministic');
  assert.equal(V.voiceAvatar('EN-US-ELIO').background, a.background, 'by name, any case');
  assert.equal(a.shape, 'conversational', 'its first register');
  assert.equal(V.voiceAvatar('en-gb-storyteller-2').shape, 'narrator');
  assert.equal(V.voiceAvatar('en-us-techagent-4').shape, 'technical');
  const lib = (id) => V.geminiTags(LIB.find((v) => v.id === id));
  assert.equal(V.voiceAvatar('achernar', lib('achernar')).shape, 'narrator', 'a Gemini voice: its persona (Storyteller & Narrator)');
  assert.equal(V.voiceAvatar('kore', lib('kore')).shape, 'authoritative', 'News & Podcast Host');
  assert.equal(V.voiceAvatar('achird', lib('achird')).shape, 'conversational', 'Companion & Peer');
  const hue = (s) => Number(/oklch\([\d.]+ [\d.]+ ([\d.]+)\)/.exec(s)[1]);
  const light = (s) => Number(/oklch\(([\d.]+)/.exec(s)[1]);
  assert.equal(lib('sulafat').warmth, 'high', '"Warm, inviting, and comforting"');
  assert.equal(lib('kore').warmth, 'low', '"Firm, direct, and authoritative"');
  assert.equal(lib('puck').energy, 'high', '"Upbeat, energetic, and cheerful"');
  const hi = { ...lib('achird'), pitch: 'high' }, lo = { ...lib('achird'), pitch: 'low' };
  assert.ok(light(V.voiceAvatar('achird', hi).first) > light(V.voiceAvatar('achird', lo).first), 'a higher pitch, a lighter circle');
  const warm = hue(V.voiceAvatar('sulafat', lib('sulafat')).first), cool = hue(V.voiceAvatar('kore', lib('kore')).first);
  assert.ok(warm < 60 || warm > 340, `warm voices are coral (${warm})`);
  assert.ok(cool > 200 && cool < 270, `cool voices are blue (${cool})`);
  const all = [...V.TTS_VOICES.google, ...V.TTS_VOICES.elevenlabs, ...V.REALTIME_VOICES].map((v) => v.value);
  assert.equal(new Set(all.map((v) => V.voiceAvatar(v).background)).size, new Set(all.map((v) => v.toLowerCase())).size, 'no two voices look the same');
  const library = LIB.map((v) => V.voiceAvatar(v.id, V.geminiTags(v)).background);
  assert.equal(new Set(library).size, LIB.length, `the ${LIB.length} library voices all look different`);
  assert.ok(V.voiceAvatar('a-voice-id-nobody-tagged').background.includes('oklch'), 'an unknown voice still gets one (from its name)');
  assert.match(src('components/settings-ui.tsx'), /icon\?: \(value: string\) => ReactNode/, 'Pick shows it in the list and the closed field');
});

/* ------------------------------------------------------------------ review S17 (Codex, 12 items) */

test('review S17: the spoken line is kept apart from the six caption turns; a newer finished line of his replaces it', () => {
  const human = turn('h1', 'human', 'Put the yearly price first.');
  let kept = L.nextSpoken(null, human, 'human');
  for (let i = 0; i < 8; i++) kept = L.nextSpoken(kept, turn(`a${i}`, 'voice', `Agent line ${i}.`), 'human');
  assert.equal(kept.id, 'h1', 'eight agent clips later it is still there (the caption buffer holds six)');
  kept = L.nextSpoken(kept, turn('h2', 'human', 'And the', false), 'human');
  assert.equal(kept.id, 'h1', 'his next line still being said leaves it');
  kept = L.nextSpoken(kept, turn('h2', 'human', 'And the trial stays.'), 'human');
  assert.equal(kept.id, 'h2', 'a newer finished line replaces it');
  assert.equal(L.nextSpoken(kept, { ...turn('h3', 'human', '(inaudible)'), empty: true }, 'human').id, 'h2', 'an empty transcript ("(inaudible)") is nothing to correct');
});

test('review S17: a caption update stamps a finished turn and keeps the human\'s last line through any number of agent clips', () => {
  let st = { turns: [], spoken: null };
  const up = (id, who, f) => (st = L.applyCaption(st, id, who, f, 'human', () => '2026-12-17T13:43:06.000Z'));
  up('h1', 'human', () => ({ text: 'Put the yearly price first.', done: true }));
  assert.equal(st.spoken.doneAt, '2026-12-17T13:43:06.000Z', 'when it finished: the chat places it (and shows its clock) by that, not by when the chat was opened');
  for (let i = 0; i < 9; i++) up(`a${i}`, 'voice', () => ({ text: `Line ${i}.`, done: true }));
  assert.equal(st.turns.length, 6);
  assert.equal(st.spoken.id, 'h1');
  const before = st.spoken;
  up('a9', 'voice', (t) => ({ text: `${t.text} more` }));
  assert.equal(st.spoken, before, 'an agent delta leaves it the same object: the chat does not redraw');
  up('h2', 'human', () => ({ text: '(inaudible)', done: true, empty: true }));
  assert.equal(st.spoken.id, 'h1', 'an empty transcript does not displace it');
  assert.match(src('lib/voice/index.ts'), /text: text \|\| "\(inaudible\)", done: true, empty: !text/);
  assert.match(src('lib/store.ts'), /const r = applyCaption\(s, id, who, update, humanId\(\)\);\s*return r\.spoken === s\.spoken \? \{ turns: r\.turns \} : r;/);
  assert.match(src('components/chat.tsx'), /const kept = useStore\(\(s\) => s\.spoken\);/, 'the chat reads only the spoken line, not every caption turn');
});

test('review S17: the spoken line sits in one keyed list with the messages', () => {
  const rows = L.withSpoken(['a', 'b', 'c'], 'S', 2);
  assert.deepEqual(rows.map((r) => (r.kind === 'spoken' ? r.s : r.m)), ['a', 'b', 'S', 'c']);
  assert.deepEqual(L.withSpoken(['a'], undefined, -1).map((r) => r.m), ['a']);
  assert.deepEqual(L.withSpoken(['a'], 'S', 9).map((r) => r.kind), ['msg', 'spoken']);
  assert.doesNotMatch(src('components/chat.tsx'), /chat\.slice\(at\)/, 'no second list');
});

test('review S17: a correction shows the corrected words, counts only once saved, and can be tried again', () => {
  const c = src('components/chat.tsx');
  assert.match(c, /const fixedTo = useStore\(\(s\) => s\.corrected\[turn\.id\]\);\s*const shown = fixedTo \?\? turn\.text;/, 'the corrected words wherever they were corrected (Telemetry too)');
  assert.match(c, /if \(getState\(\)\.control === "other"\) \{ putBack\(\); return setFailed/, 'control rechecked when he presses Enter');
  assert.match(c, /await api\.correct\(turn\.id, text\);\s*setState\(/, 'marked corrected only after the room took it');
  assert.match(c, /catch \(e\) \{\s*putBack\(\);\s*setFailed/, 'a failure puts the words back');
  assert.match(c, />Try again</);
  assert.match(c, /if \(!text \|\| text === shown\) return putBack\(\);/, 'the same words again after a failure are sent (compared with what shows, not the edited turn)');
});

test('review S17: a private answer replacing its thinking card is news in its thread; a thinking card is not', () => {
  const key = (m) => m.thread || 'room';
  const working = [{ id: 'p1', thread: 'alpha' }, { id: 'job-j8', thread: 'alpha', job: 'j8', status: 'running' }];
  const answered = [{ id: 'p1', thread: 'alpha' }, { id: 'job-j8', thread: 'alpha', text: 'The answer.' }];
  assert.equal(L.settledCounts(working, key).get('alpha'), 1, 'the card does not count');
  assert.equal(L.settledCounts(answered, key).get('alpha'), 2, 'its answer does: the thread shows unread');
  assert.match(src('components/threads.tsx'), /settledCounts\(chat, threadOf\)/);
  const room = { panelOpen: true, tab: 'chat', visible: true, thread: 'room' };
  assert.equal(NL.chatShows(room, 'alpha'), false, 'the room\'s chat open: an answer in Alpha\'s thread still chimes');
  assert.equal(NL.chatShows(room, 'room'), true);
  assert.equal(NL.chatShows({ ...room, thread: 'alpha' }, 'alpha'), true);
  assert.equal(NL.chatShows({ ...room, panelOpen: false }, 'room'), false);
});

test('review S17: a model change compares the stored voice, not the one shown', () => {
  assert.deepEqual(V.hostModelPatch('gpt-realtime-2.1-mini', 'Kore'), { model: 'gpt-realtime-2.1-mini', voice: 'marin' }, 'a stale Kore on an OpenAI host is fixed (OpenAI would get Kore)');
  assert.deepEqual(V.hostModelPatch('gpt-realtime', 'marin'), { model: 'gpt-realtime' });
  assert.deepEqual(V.hostModelPatch('gemini-live-1', 'marin'), { model: 'gemini-live-1', voice: 'zephyr' });
  assert.deepEqual(V.hostModelPatch('gemini-live-1', 'en-us-elio'), { model: 'gemini-live-1' });
  assert.deepEqual(V.hostModelPatch('gpt-realtime', undefined), { model: 'gpt-realtime', voice: 'marin' });
  assert.match(src('components/settings.tsx'), /saveVoice\(hostModelPatch\(v, voiceCfg\.voice \? String\(voiceCfg\.voice\) : undefined\)\)/);
});

test('review S17: the S17 frames are on a board; the correction frames let an edit stick; the comparisons wrap', () => {
  const board = JSON.parse(fs.readFileSync(path.join(ROOT, 'app/design/boards/s17-ui.json'), 'utf8'));
  const on = new Set(board.nodes.map((n) => n.frame));
  for (const f of fs.readdirSync(path.join(ROOT, 'app/design/scenes/s17-ui')).filter((f) => /^\d+-.*\.tsx$/.test(f))) assert.ok(on.has(`s17-ui/${f.replace(/\.tsx$/, '')}`), f);
  const scene = (f) => fs.readFileSync(path.join(ROOT, 'app/design/scenes/s17-ui', f), 'utf8');
  for (const f of ['02-correct-in-chat.tsx', '03-correcting.tsx']) assert.match(scene(f), /\bloose\b/, f);
  assert.match(scene('08-orb-marks.tsx'), /flex-wrap/);
  assert.match(scene('11-voice-avatars.tsx'), /grid-cols-1 gap-10 sm:grid-cols-2 xl:grid-cols-4/);
});

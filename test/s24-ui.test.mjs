// S24 (21 Dec): the smaller items from the S23 test room (2026-12-21-s23b-test).
// B322: "panel" heard as "paddle" (13:09:08 "And now to paddle.", 13:16:09 "let's close the paddle then"): the floor's
//   words are in every recognizer's vocabulary, and where the room reads his words for the dials, "paddle" is the panel.
// B323: "close the paddle" (the side panel) became a proposal ("it would hide telemetry") and Conn asked for a confirmation:
//   a close he asked for applies; the hide-guard stays for what he did not ask to hide.
// B324: the side panel at 480 px was "a bit too generous": 456, the names still clear of the close X.
// B325: "the usage tab" is the panel, Telemetry, Usage: the host's set_view and the agents' skill say so.
// B326: spacex.com and openai.com refuse framing; Conn said only "refuses to open inside the room": the room says why in
//   plain words, keeps the link in the chat, and offers a page that frames (its Wikipedia article).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const RM = await import('../server/room-mode.mjs');
const RT = await import('../server/realtime.mjs');
const V = await import('../server/view.mjs');
const PO = await import('../server/page-open.mjs');
const { ACTIONS, doAction } = await import('../server/actions.mjs');
const voiceTool = (action, name) => ACTIONS.find((a) => a.name === action).voice.find((t) => t.name === name);

test('B322: the floor words reach every recognizer, and "paddle" is the panel where his words set the dials', async () => {
  assert.deepEqual([...RM.FLOOR_WORDS], ['panel', 'presentation', 'working', 'recording']);
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }],
      transcription: { enabled: true, model: 'gpt-transcribe', vocab: ['Marver'], live_captions: true, captions_model: 'gpt-live-transcribe' } },
    store: { readText: async () => '' }, artifacts: { list: () => [] }, agenda: { list: () => [], text: () => '' },
  };
  const vocab = await RT.roomVocab(ctx);
  assert.deepEqual(vocab.slice(0, 7), ['Nic', 'Conn', 'Marver', 'panel', 'presentation', 'working', 'recording'], 'names, the room\'s own vocabulary, then the floor');
  // the host's turns (gpt-transcribe prompt) and the live captions (prompt and keywords) both get them
  assert.match(RT.vocabPrompt(vocab), /\bpanel\b.*\bpresentation\b.*\bworking\b.*\brecording\b/);
  const cap = RT.captionsSession(ctx.config.transcription, vocab).session.audio.input.transcription;
  for (const w of RM.FLOOR_WORDS) assert.ok(cap.keywords.includes(w), `captions keyword ${w}`);
  assert.match(RT.thinTurnSession(ctx.config, ctx.config.participants[1], vocab).audio.input.transcription.prompt, /panel/);

  // his words for the dials, as the recognizer wrote them in the S23 room
  assert.equal(RM.heardFloor('And now to paddle.'), 'And now to panel.');
  assert.deepEqual(RM.roomFromWords('And now to paddle.'), { floor: 'panel' });
  assert.deepEqual(RM.roomFromWords('Con, please move it to panel now.'), { floor: 'panel' });
  assert.equal(RM.asksPresentation('No paddle please. This is a presentation.'), true);
  assert.deepEqual(RM.roomFromWords('No paddles, this is a presentation.'), { floor: 'presentation' });
  // never a panel floor from a mention, nor from a close of the side panel
  assert.equal(RM.roomFromWords('The panel discussion was great.'), null);
  assert.equal(RM.roomFromWords("Okay, let's close the paddle then."), null);
  assert.equal(RM.roomFromWords('Add this to the panel notes.'), null);
  // the host is told too
  assert.match(voiceTool('room.mode', 'set_room_mode').description, /"paddle".*panel floor/);
  assert.match(voiceTool('view.set', 'set_view').description, /"Paddle" in the transcript is the panel/);
});

test('B323: the regions his words ask to close', () => {
  const c = V.closesAsked;
  assert.deepEqual(c("Okay, let's close the paddle then."), ['panel']);
  assert.deepEqual(c('Close the panel.'), ['panel']);
  assert.deepEqual(c('Can you close the panel?'), ['panel'], 'a polite question is an ask');
  assert.deepEqual(c('Hide the telemetry please'), ['panel']);
  assert.deepEqual(c('Close the usage tab.'), ['panel']);
  assert.deepEqual(c('Hide the board please'), ['stage']);
  assert.deepEqual(c('Close everything.'), ['panel', 'stage']);
  assert.deepEqual(c('Close it all'), ['panel', 'stage']);
  for (const no of ['Should we close the panel?', "Don't close the panel.", 'Keep the panel, close nothing.', 'Close the clock.', 'I closed the deal with the panel members', 'The panel is fine.', '']) assert.deepEqual(c(no), [], no);
});

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-s24-'));
process.env.CONN_LIVE_HOME = path.join(TMP, 'home');
async function boot(port) {
  const { startServer } = await import('../server/index.mjs');
  const dir = fs.mkdtempSync(path.join(TMP, 'room-'));
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'brief.md'), 'S24 room.');
  fs.writeFileSync(path.join(dir, 'artifacts', 'notes.md'), '# Notes\n\nHello.\n');
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ title: 'S24 room', room: { ack: false }, participants: [
    { id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' },
    { id: 'director', kind: 'agent', name: 'Claude', mode: 'director', runtime: 'claude-code' }] }));
  let srv = null;
  for (let i = 0; i < 10 && !srv; i++) { try { srv = await startServer({ dir, port: port + i, quiet: true, tailnet: false }); } catch (e) { if (e.code !== 'EADDRINUSE') throw e; } }
  await srv.ctx.markStarted();
  return srv;
}
const VOICE = { channel: 'voice' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('B323: an explicit close applies; the hide-guard still holds what he did not ask to hide', async () => {
  const srv = await boot(5240);
  const ctx = srv.ctx;
  ctx.turns ||= {};
  const panelOpen = async () => {
    await ctx.view.change({ panel: 'telemetry' }, 'human', { human: true });
    assert.equal(ctx.view.get().layout.panel, 'open');
  };
  try {
    // 13:16:08: Conn closes the panel on the audio, his words not in yet; 13:16:09 they land: "close the paddle"
    await panelOpen();
    ctx.now = () => Date.now() + 60_000; // his own move on the view is a minute old
    ctx.lastHuman = null; ctx.turns.speechStoppedAt = 0; ctx.turns.latest = 'item_close';
    let v = await doAction(ctx, 'view.set', { close: 'panel', reason: 'Closing the side panel per user prompt' }, VOICE);
    assert.equal(v.applied, false, 'unasked (yet): it would hide telemetry, so a proposal');
    assert.deepEqual(v.proposal.hides, ['panel']);
    ctx.lastHuman = { text: "Okay, let's close the paddle then.", at: Date.now() + 1 };
    assert.deepEqual(await ctx.view.applyAsked('voice', 'item_close'), [v.proposal.id], 'his words asked for it: it applies');
    assert.equal(ctx.view.get().layout.panel, 'hidden');

    // a close that hides more than he asked (the stage too) stays a proposal
    await ctx.view.change({ focus: 'notes.md', panel: 'telemetry' }, 'human', { human: true });
    ctx.lastHuman = null; ctx.turns.latest = 'item_all';
    v = await doAction(ctx, 'view.set', { close: 'all' }, VOICE);
    assert.equal(v.applied, false);
    ctx.lastHuman = { text: 'Close the panel.', at: Date.now() + 1 };
    assert.deepEqual(await ctx.view.applyAsked('voice', 'item_all'), [], 'he asked for the panel only: the stage is not his ask');
    assert.equal(ctx.view.get().layout.stage, 'open');

    // the words already in: an explicit close applies at once, no proposal, nothing to confirm
    await ctx.view.change({ panel: 'telemetry' }, 'human', { human: true });
    ctx.lastHuman = { text: 'Conn, close the paddle please.', at: Date.now() + 1 }; ctx.turns.speechStoppedAt = 0;
    v = await doAction(ctx, 'view.set', { close: 'panel' }, VOICE);
    assert.notEqual(v.applied, false); assert.equal(ctx.view.get().layout.panel, 'hidden');

    // his words late: the host's close waits for them briefly (a Gemini host acts on the audio), then applies
    await ctx.view.change({ panel: 'telemetry' }, 'human', { human: true }); await sleep(5);
    ctx.lastHuman = null; ctx.turns.last = null; ctx.turns.speechStoppedAt = Date.now();
    setTimeout(() => { const at = Date.now(); ctx.lastHuman = { text: 'Close the panel.', at }; ctx.turns.last = { text: 'Close the panel.', at }; }, 300);
    v = await doAction(ctx, 'view.set', { close: 'panel' }, VOICE);
    assert.notEqual(v.applied, false, 'the words landed while it waited: applied'); assert.equal(ctx.view.get().layout.panel, 'hidden');

    // his words never land in time: a proposal, and the host is told to say nothing (not "waiting for your confirmation")
    await ctx.view.change({ panel: 'telemetry' }, 'human', { human: true }); await sleep(5);
    ctx.lastHuman = null; ctx.turns.last = null; ctx.turns.speechStoppedAt = Date.now();
    v = await doAction(ctx, 'view.set', { close: 'panel' }, VOICE);
    assert.equal(v.applied, false);
    assert.match(v.note, /applies by itself as soon as their words are in\. Say nothing about it\./);
    assert.doesNotMatch(v.note, /waiting for them/);
  } finally { await srv.close(); }
});

test('B324: the side panel is 456 px beside the stage, the tab names clear of the close X', () => {
  const app = src('app/src/App.tsx');
  const panel = src('app/src/components/panel.tsx');
  assert.match(app, /const panelDefault = layout\.panelTab === "settings" \|\| stageShown \? 456 : 620;/);
  const at = Number(panel.match(/const TAB_NAME = "@max-\[(\d+)px\]\/head:sr-only";/)?.[1]);
  // measured in Chromium with the built CSS (21 Dec): the four named tabs, the 8px gap and the two buttons take 427px
  // inside the header's padding. From 340 px up the tabs never ran under the buttons: icons only under the threshold,
  // names at and over it with at least 9px clear; the X keeps the header's own 8px margin at every width
  const NAMED = 427;
  assert.ok(at >= NAMED + 8, `names only with room to spare (${at}px)`);
  assert.ok(456 - 2 - 16 >= at, 'the default 456px panel shows the names');
  assert.equal(panel.match(/<span className=\{TAB_NAME\}>/g)?.length, 4, 'the icon fallback is kept');
  assert.match(src('app/src/components/primitives.tsx'), /export const PANEL_HEAD = "flex h-12 shrink-0 items-center gap-2 border-b px-2";/);
  assert.match(src('app/src/lib/columns.ts'), /export const MIN_PANEL = 320;/);
});

test('B325: "the usage tab" is the panel, Telemetry, Usage, for the host and the agents', () => {
  const d = voiceTool('view.set', 'set_view');
  assert.match(d.description, /Telemetry has three views.*stream.*trace.*usage/);
  assert.match(d.description, /"open the usage tab" or "show usage" = panel telemetry, telemetry view usage/);
  assert.match(d.schema.properties.telemetry.properties.view.description, /usage \(latency, tokens, cost: "the usage tab"\)/);
  const skill = src('skill/agent/directing.md');
  assert.match(skill, /## The panel/);
  assert.match(skill, /"The usage tab" means the panel, Telemetry, Usage/);
  assert.match(skill, /\{"panel":"telemetry","telemetry":\{"view":"usage"\}\}/);
  assert.match(src('skill/SKILL.md'), /Open a Telemetry view/);
});

test('B325: set_view with panel telemetry and view usage opens Telemetry on Usage', async () => {
  const srv = await boot(5250);
  try {
    srv.ctx.lastHuman = { text: 'Conn, open the usage tab.', at: Date.now() };
    const v = await doAction(srv.ctx, 'view.set', { panel: 'telemetry', telemetry: { view: 'usage' } }, VOICE);
    assert.notEqual(v.applied, false);
    assert.equal(srv.ctx.view.get().panel.tab, 'telemetry'); assert.equal(srv.ctx.view.get().panel.telemetry.view, 'usage');
  } finally { await srv.close(); }
});

test('B326: a refused page says why in plain words, keeps its link, and offers a page that frames', async () => {
  assert.equal(PO.refusedWhy('spacex.com'), 'spacex.com forbids being shown inside other apps (its own setting, not a fault of the room)');
  assert.deepEqual(PO.framableAlternative('https://spacex.com'), { site: 'en.wikipedia.org', url: 'https://en.wikipedia.org/wiki/Special:Search?search=spacex&go=Go' });
  assert.equal(PO.framableAlternative('https://www.openai.com/research').url, 'https://en.wikipedia.org/wiki/Special:Search?search=openai&go=Go');
  assert.equal(PO.framableAlternative('https://bbc.co.uk').url, 'https://en.wikipedia.org/wiki/Special:Search?search=bbc&go=Go');
  for (const none of ['https://en.wikipedia.org/wiki/SpaceX', 'http://localhost:4805/', 'not a url']) assert.equal(PO.framableAlternative(none), null, none);

  const srv = await boot(5260);
  const ctx = srv.ctx;
  ctx.linkLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  ctx.probeFetch = async (u) => ({ headers: new Headers(/^https:\/\/(?:www\.)?spacex\.com/.test(String(u)) ? { 'content-security-policy': "frame-ancestors 'self' https://www.spacex.com" } : {}) });
  const chat = []; const post = ctx.chatPost; ctx.chatPost = (m, o) => { const out = post(m, o); chat.push(out); return out; };
  try {
    // 13:11:20: "Can you please open up the SpaceX website?"
    ctx.lastHuman = { text: 'Can you please open up the SpaceX website?', at: Date.now() };
    const r = await doAction(ctx, 'page.open', { url: 'https://spacex.com', reason: 'opening SpaceX website' }, VOICE);
    assert.equal(r.framable, false);
    assert.match(r.why, /forbids being shown inside other apps/);
    assert.equal(r.alternative, 'https://en.wikipedia.org/wiki/Special:Search?search=spacex&go=Go');
    assert.match(r.note, /^spacex\.com forbids being shown inside other apps \(its own setting, not a fault of the room\)\./);
    assert.match(r.note, /the link is in the chat/);
    assert.match(r.note, /Wikipedia article.*open https:\/\/en\.wikipedia\.org\/wiki\/Special:Search\?search=spacex&go=Go with open_page only if they say yes/);
    const card = chat.find((m) => m.id === r.card);
    assert.ok(card && /\[spacex\.com\]\(https:\/\/spacex\.com\/?\)/.test(card.text) && /forbids being shown inside other apps/.test(card.text), 'the link stays in the chat, with why');
    // the alternative frames: opened, it is on the stage, no card
    const n = chat.length;
    const w = await doAction(ctx, 'page.open', { url: r.alternative }, VOICE);
    assert.equal(w.framable, true); assert.equal(chat.length, n);
    assert.match(voiceTool('page.open', 'open_page').description, /forbids being shown inside other apps.*offer the result\\?'s alternative/);
  } finally { ctx.chatPost = post; await srv.close(); fs.rmSync(TMP, { recursive: true, force: true }); }
});

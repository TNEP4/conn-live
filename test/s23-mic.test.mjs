// S23 (21 Dec, the S22 test room): the mic. B310: words lost after unmuting (the live-caption transcriber is closed
// while muted and reconnects on unmute): the mic says "Unmuting" until it hears him. R1: the Done goes under Conn when the
// caption cannot show it. R5: "You're muted" under Conn whenever Conn's label does not say it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const M = await import('../app/src/lib/mic-status.ts');

test('B310: Unmuting lasts at least the floor, ends when the transcriber hears him, never past the cap', () => {
  const { unmuteSettled, UNMUTE_FLOOR_MS: F, UNMUTE_CAP_MS: C } = M;
  assert.equal(F, 1000);
  assert.ok(C > F && C <= 5000);
  assert.equal(unmuteSettled(0, true), false, 'ready at once still shows a clean second');
  assert.equal(unmuteSettled(F - 1, true), false);
  assert.equal(unmuteSettled(F, true), true);
  assert.equal(unmuteSettled(F + 500, false), false, 'still reconnecting: keeps waiting');
  assert.equal(unmuteSettled(2500, true), true);
  assert.equal(unmuteSettled(C, false), true, 'a slow or failed reconnect never holds the button');
});

test('B310: nothing is billed while muted: the transcriber still closes then, and readiness is its own connection', () => {
  const cap = src('app/src/lib/voice/captions.ts');
  assert.match(cap, /s\.control === "mine" && !s\.ended && !s\.muted &&/, 'plan() still closes the live captions while muted');
  assert.match(cap, /export const ready = \(\) => plan\(\) !== "open" \|\| connected\(\);/);
  const idx = src('app/src/lib/voice/index.ts');
  assert.match(idx, /const unmuting = !muted && was && !!mic && getState\(\)\.conn === "live";/);
  assert.match(idx, /setState\(\{ muted, unmuting \}\);\n  if \(unmuting\) watchUnmute\(Date\.now\(\)\);/);
  assert.match(idx, /unmuteSettled\(elapsed, liveCaptions\.ready\(\)\)/);
  assert.match(idx, /agentBusy: false, unmuting: false \}/, 'a hang-up clears it');
  // the mic track itself is enabled at once: the host's record never waited for this
  assert.match(idx, /mic\?\.getAudioTracks\(\)\.forEach\(\(t\) => \(t\.enabled = !muted\)\);/);
});

test('B310: the dock and the phone mic say Unmuting with a spinner, then the live bars', () => {
  const call = src('app/src/components/call.tsx');
  assert.match(call, /const unmuting = useStore\(\(s\) => s\.unmuting\) && live && !muted && !held;/);
  assert.match(call, /mic\.unmuting \? <CircleNotchIcon size=\{19\} className="animate-spin text-muted-foreground" \/>/);
  assert.match(call, /mic\.unmuting \? <span className="text-muted-foreground">Unmuting<\/span> : <LevelBars \/>/);
  assert.match(call, /\$\{mic\.unmuting\}/, 'the word folds in and out with the state');
  const phone = src('app/src/components/phone.tsx');
  assert.match(phone, /mic\.unmuting \? "Unmuting" : "Mute"/);
  assert.match(phone, /mic\.conn === "connecting" \|\| \(mic\.unmuting && !mic\.off\) \?/);
});

test('R1: the Done sits in the caption when it shows his words, else under Conn; one place only', () => {
  const { doneWhere } = M;
  const human = 'human';
  const open = { who: human, done: false };
  const base = { due: true, captionsOn: true, current: open, words: true, human };
  assert.equal(doneWhere({ ...base, due: false }), null);
  assert.equal(doneWhere(base), 'caption');
  assert.equal(doneWhere({ ...base, captionsOn: false }), 'status', 'captions off');
  assert.equal(doneWhere({ ...base, words: false }), 'status', '"listening..." (no words yet, transcription off)');
  assert.equal(doneWhere({ ...base, current: { who: 'voice', done: true } }), 'status', 'agents-only captions');
  assert.equal(doneWhere({ ...base, current: { who: human, done: true } }), 'status');
  assert.equal(doneWhere({ ...base, current: null }), 'status');
  const call = src('app/src/components/call.tsx');
  assert.match(call, /const doneHere = useDonePlace\(\)\.place === "status";/);
  assert.match(call, /return place === "caption" && id === turn\.id;/);
  // the pill under Conn is the one from before S22
  assert.match(call, /data-done-under=""\n\s+className="rounded-full border bg-background px-2\.5 py-0\.5 text-\[12px\] font-medium text-foreground hover:bg-muted">/);
  // the caption's, the one under Conn and (S23 review) the live pill's when the orb is minimised: one place at a time
  assert.equal((call.match(/onClick=\{\(\) => finishTurn\(\)\}/g) || []).length, 3);
});

test('R1 review: the 15 s survive a caption that remounts (a module ref, not component state)', () => {
  const call = src('app/src/components/call.tsx');
  assert.match(call, /^let talkingSince = 0;\nsubscribe\(\(\) => \{/m);
  assert.doesNotMatch(call, /useLongTrue/);
  assert.equal(M.DONE_AFTER_MS, 15000);
});

test('R5: "You\'re muted" under Conn whenever his label does not say it, never twice', () => {
  const { mutedLine, MUTED_LABEL } = M;
  const n = { muted: true, live: true, held: false, label: 'Alpha has the floor' };
  assert.equal(mutedLine(n), true);
  assert.equal(mutedLine({ ...n, label: 'Conn is speaking' }), true);
  assert.equal(mutedLine({ ...n, label: 'Thinking' }), true);
  assert.equal(mutedLine({ ...n, label: MUTED_LABEL }), false, 'the label says it already');
  assert.equal(mutedLine({ ...n, muted: false }), false);
  assert.equal(mutedLine({ ...n, held: true }), false, 'on hold has its own line');
  assert.equal(mutedLine({ ...n, live: false }), false);
  const call = src('app/src/components/call.tsx');
  assert.match(call, /label = "You're muted";/);
  assert.match(call, /const mutedEl = mutedLine\(\{ muted, live: conn === "live", held, label \}\) \? <span className=\{cn\(UNDER, "text-muted-foreground"\)\} data-muted-line="">You're muted<\/span> : null;/);
});

// The real voice stack (index.ts, captions.ts) over the fixture's fake peers: the captions channel opens 150 ms after
// its answer, as a real one opens a moment after the SDP exchange.
test('B310 (voice stack): muted closes the transcriber; unmuting holds the floor, then ends once it hears him', async () => {
  const { join, pass } = await import('./fixtures/voice-room.mjs');
  const x = await join();
  assert.equal(x.r.state.liveCaptions, 'live');
  const caps = () => x.peers.filter((p) => p.isCaptions && !p.closed).length;
  assert.equal(caps(), 1);
  x.voice.setMuted(true);
  await pass(5000);
  assert.equal(caps(), 0, 'no transcriber while muted: nothing billed');
  assert.equal(x.r.state.unmuting, false);
  x.voice.setMuted(false);
  assert.equal(x.r.state.unmuting, true, 'Unmuting from the click');
  await pass(600);
  assert.equal(x.r.state.liveCaptions, 'live', 'reconnected within the second');
  assert.equal(x.r.state.unmuting, true, 'the floor: a clean second, no flicker');
  await pass(600);
  assert.equal(x.r.state.unmuting, false);
  assert.equal(caps(), 1);
});

test('B310 (voice stack): a reconnect that hangs ends Unmuting at the cap; muting again ends it at once', async () => {
  const { join, pass } = await import('./fixtures/voice-room.mjs');
  const x = await join();
  const real = x.r.api.captionsSession;
  x.r.api.captionsSession = () => new Promise(() => {});
  try {
    x.voice.setMuted(true);
    await pass(200);
    x.voice.setMuted(false);
    await pass(M.UNMUTE_CAP_MS - 300);
    assert.equal(x.r.state.unmuting, true);
    await pass(400);
    assert.equal(x.r.state.unmuting, false, 'the cap');
    x.voice.setMuted(true);
    await pass(200);
    x.voice.setMuted(false);
    assert.equal(x.r.state.unmuting, true);
    x.voice.setMuted(true);
    assert.equal(x.r.state.unmuting, false);
  } finally {
    x.r.api.captionsSession = real;
  }
});

test('B310 (voice stack): with live captions off nothing reconnects, so Unmuting is just the floor', async () => {
  const { join, pass } = await import('./fixtures/voice-room.mjs');
  const x = await join({ captions: false });
  x.voice.setMuted(true);
  await pass(200);
  x.voice.setMuted(false);
  await pass(700);
  assert.equal(x.r.state.unmuting, true);
  await pass(400);
  assert.equal(x.r.state.unmuting, false);
});

// S22 (21 Dec): the room's status, not a badge. Nic on the orb-states board: "we don't want this new badge ... it should
// be more hidden away"; "Nest it in the timer"; muted said once (grey under Conn, "Muted" on the button); Still hearing
// you becomes a Done at the end of the human's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('S22: the floor and recording live in the clock, the badge is gone', () => {
  const bar = src('app/src/components/topbar.tsx');
  assert.doesNotMatch(bar, /function ModePill/);
  assert.doesNotMatch(bar, /data-room-mode=/);
  assert.match(bar, /function RoomRows/);
  assert.match(bar, /<RoomRows readOnly=\{readOnly\} \/>/);
  // the clock's dot is red only while recording (it used to pulse red whenever the call was live)
  assert.match(bar, /rec \? cn\("bg-rec", conn === "live" && "animate-pulse"\) : "bg-muted-foreground\/40"/);
  assert.match(bar, /data-recording=\{rec \? "on" : "off"\}/);
});

test('S22: a dial change speaks once, quietly, under Conn', async () => {
  const RM = await import('../app/src/lib/room-mode.ts').catch(() => null);
  const call = src('app/src/components/call.tsx');
  assert.match(call, /function useDialChange/);
  assert.match(call, /setTimeout\(\(\) => setLine\(null\), 4000\)/);
  // S23 R2, R3: only a real push counts, and never while the call is not live
  assert.match(call, /const change = useStore\(\(s\) => s\.dialChange\);/);
  assert.match(call, /if \(!live\) \{ seen\.current = change\?\.n \?\? 0; setLine\(null\); return; \}/);
  if (RM) {
    const W = { floor: 'working', recording: false };
    assert.equal(RM.changeLine(W, W), null);
    assert.match(RM.changeLine(W, { floor: 'presentation', recording: false }), /^Presentation now/);
    assert.equal(RM.changeLine(W, { floor: 'working', recording: true }), 'Recording now');
    assert.deepEqual(RM.ROOM_FLOORS_SHOWN, ['working', 'presentation', 'panel']);
  }
});

test('S22: muted is said once under Conn, in grey, and the button says Muted', () => {
  const call = src('app/src/components/call.tsx');
  assert.doesNotMatch(call, /You're muted · the agents keep talking/);
  assert.match(call, /label = "You're muted";/);
  assert.match(call, /mic\.muted \? <span className="font-medium">Muted<\/span>/);
});

test('S22: Still hearing you is a Done at the end of the words', () => {
  const call = src('app/src/components/call.tsx');
  assert.doesNotMatch(call, /Still hearing you\n/);
  assert.match(call, /function DoneTail/);
  // S23: the 15 s run from a module ref (lib/mic-status.ts DONE_AFTER_MS), the caption's own line only (s23-mic.test.mjs)
  assert.match(call, /DONE_AFTER_MS - \(Date\.now\(\) - talkingSince\)/);
  assert.match(call, /return place === "caption" && id === turn\.id;/);
  assert.equal((call.match(/tail=\{done \? <DoneTail \/>/g) || []).length, 2);
});

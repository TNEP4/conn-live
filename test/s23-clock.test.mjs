// S23 (21 Dec): the clock, from the S22 test room (2026-12-21-s22-test) and the Codex review of S22.
// - B306: "Conn, can you please open up the clock pop-up?" opened Settings. Every participant opens and closes the
//   clock's pop-up (ui.set clock), the host by set_ui; the host knows the room's status (Right now) and says it.
// - B307: the pop-up says less: a one-line detail, labelled Add and Budget rows, an off switch visible in dark.
// - R2-R4, R6-R9: the line under Conn (disconnect, snapshots, both dials, recording), the floor as a radio group, a
//   click on the choice already made, the observer's switch, a live region.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const { setUi, uiOf } = await import('../server/ui.mjs');
const RM = await import('../server/room-mode.mjs');
const { ACTIONS } = await import('../server/actions.mjs');
const AM = await import('../app/src/lib/room-mode.ts');
const L = await import('../app/src/lib/voice/logic.ts');
const action = (name) => ACTIONS.find((a) => a.name === name);

function room({ state = {}, meeting } = {}) {
  const events = []; const pushes = []; const refreshed = [];
  const ctx = {
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host' }, { id: 'director', kind: 'agent', mode: 'director', name: 'Claude' }, { id: 'alpha', kind: 'agent', mode: 'job', name: 'Alpha' }] },
    humanId: 'human', directorId: 'director', names: { human: 'Nic', voice: 'Conn', director: 'Claude' },
    state: { ui: {}, ...state }, saveState() {}, now: () => Date.now(),
    nameOf: (id) => ({ human: 'Nic', voice: 'Conn', director: 'Claude', alpha: 'Alpha' })[id] || id,
    view: { get: () => ({ captions: false, captions_mode: 'both' }) },
    bus: { emit: (src0, tag, text, o) => events.push({ src: src0, tag, text, data: o?.data }), push: (type, p) => pushes.push({ type, ...p }) },
    memory: { refresh: (why) => refreshed.push(why) },
    meeting: meeting ?? { status: () => ({ line: '27 min left of 30 (3 spent); on Room status 2/6 min' }) },
    control: { owner: () => 'tab1' },
  };
  return { ctx, events, pushes, refreshed };
}

test('B306: any participant opens and closes the clock pop-up; every tab is told; the human\'s own click reports', async () => {
  for (const [by, kind] of [['alpha', 'agent'], ['director', 'agent'], ['voice', 'voice']]) {
    const r = room();
    const out = await setUi(r.ctx, { clock: true }, { by, kind });
    assert.deepEqual(out.changed, ['opened the clock']);
    assert.equal(r.ctx.state.ui.clock, true); assert.equal(uiOf(r.ctx).clock, true);
    assert.ok(r.pushes.some((p) => p.type === 'ui' && p.clock === true && p.by === by && p.ui.clock === true));
    assert.match(r.events.find((e) => e.tag === 'UI').text, /opened the clock/);
    // whoever opens it reads the room's status with it
    assert.match(out.room, /^working floor \(an open session\), not recording; 27 min left of 30/);
    const shut = await setUi(r.ctx, { clock: false }, { by, kind });
    assert.deepEqual(shut.changed, ['closed the clock']); assert.equal(uiOf(r.ctx).clock, false);
  }
  // the human's own click: stored and pushed (the other tabs follow), no UI line in the feed
  const h = room();
  await setUi(h.ctx, { clock: true }, { by: 'human', kind: 'human' });
  assert.equal(uiOf(h.ctx).clock, true); assert.ok(h.pushes.some((p) => p.type === 'ui' && p.clock === true));
  assert.equal(h.events.filter((e) => e.tag === 'UI').length, 0);
  // it never outlives the server
  assert.match(src('server/session.mjs'), /if \(state\.ui\?\.clock\) state\.ui\.clock = false;/);
});

test('B306: the host opens it by voice and says the status when asked; asked again, nothing changed and it never says Done', async () => {
  const r = room({ state: { floor: 'panel', recording: true } });
  const out = await setUi(r.ctx, { clock: true }, { by: 'voice', kind: 'voice' });
  assert.match(out.note, /^Done\. Confirm in two or three words at most\. The room now: panel floor \(the agents wait until recording stops\), recording \(nothing interrupts the presenter\); 27 min left/);
  assert.match(out.note, /If Nic asked about the room, its status or the time, say that in one short sentence instead\./);
  const again = await setUi(r.ctx, { clock: true }, { by: 'voice', kind: 'voice' });
  assert.equal(again.already, true); assert.match(again.note, /never "Done"\. The room now: panel floor/);
  // closing says no status
  const shut = await setUi(r.ctx, { clock: false }, { by: 'voice', kind: 'voice' });
  assert.equal(shut.note, 'Done. Confirm in two or three words at most.');
  // the tools: ui.set (anyone) and the host's set_ui both take clock; set_ui says it is not Settings
  const ui = action('ui.set');
  assert.deepEqual(ui.who, ['human', 'voice', 'agent']);
  assert.equal(ui.schema.properties.clock.type, 'boolean');
  const setUiTool = ui.voice.find((v) => v.name === 'set_ui');
  assert.equal(setUiTool.schema.properties.clock.type, 'boolean');
  assert.match(setUiTool.description, /clock: the clock pop-up \(the timer, top right: the room's status\), not Settings/);
  assert.match(action('ui.get').description, /the clock's pop-up open/);
  // one operation of the human's ask each (B172 counts what is left of it)
  assert.equal(L.callEffects('set_ui', '{"clock":true}'), 1);
  assert.equal(L.callEffects('set_ui', '{"clock":true,"theme":"dark"}'), 2);
});

test('B306: the budget is anyone\'s; the dials stay the human\'s, the director\'s and the host\'s', () => {
  const b = action('meeting.budget');
  assert.deepEqual(b.who, ['human', 'voice', 'agent']);
  assert.ok(b.voice.some((v) => v.name === 'set_time_budget'));
  assert.ok(action('room.mode').voice.some((v) => v.name === 'set_room_mode'));
  assert.match(action('room.mode').description, /The clock\\?'s pop-up shows both/);
});

test('B306: the host\'s Right now carries the room\'s status, byte-stable, refreshed when a dial changes', () => {
  const r = room();
  const line = RM.roomLine(r.ctx);
  assert.equal(line, '- The room: working floor (an open session), not recording. The clock pop-up shows it (set_ui clock).');
  assert.equal(RM.roomLine(r.ctx), line);
  r.ctx.state.floor = 'presentation'; r.ctx.state.recording = true;
  assert.match(RM.roomLine(r.ctx), /presentation floor \(the presenter alone\), recording \(nothing interrupts the presenter\)\./);
  assert.match(src('server/memory.mjs'), /now_\.push\(roomLine\(ctx\)\);\n\s*if \(now_\.length\) out\.now/);
  // in a busy room it goes first, before the artifacts (realtime.mjs fit)
  assert.match(src('server/realtime.mjs'), /if \(p\.name === 'now'\) \{ const i = p\.text\.lastIndexOf\(`\\n\$\{ROOM_LINE\}`\);/);
  // a dial that changes refreshes the voices' context
  const s = room();
  RM.setRoom(s.ctx, { floor: 'panel' }, 'human');
  assert.deepEqual(s.refreshed, ['mode']);
  // no budget, no meeting: the status still reads
  const n = room({ meeting: { status: () => ({ line: '4 min in, no budget set' }) } });
  assert.equal(RM.statusLine(n.ctx), 'working floor (an open session), not recording; 4 min in, no budget set');
});

test('B306: the app: the pop-up is controlled by the room and obeys ui pushes and snapshots', () => {
  const bar = src('app/src/components/topbar.tsx');
  assert.match(bar, /<Popover open=\{open\} onOpenChange=\{onOpenChange\}>/);
  assert.match(bar, /const roomOpen = useStore\(\(s\) => s\.clockOpen\);/);
  assert.match(bar, /if \(readOnly\) setLocal\(next\);\n\s*else clockByHuman\(next\);/);
  // opened by someone else it never takes the human's focus; by keyboard the checked floor does
  assert.match(bar, /initialFocus=\{how === "key" \? "\[data-room-floor\]\[data-checked\]" : how === "mouse" \? "content" : "none"\}/);
  const ui = src('app/src/lib/ui.ts');
  // S23 review: only the clicking tab's own echo is skipped (s23-fix-client.test.mjs)
  assert.match(ui, /if \(typeof msg\.clock === "boolean" && !\(own && clockEchoes\.skip\(msg\.clock\)\)\) setState\(\{ clockOpen: msg\.clock \}\);/);
  assert.match(ui, /export function clockByHuman\(open: boolean\) \{\n\s*setState\(\{ clockOpen: open \}\);\n.*clockEchoes\.sent\(open\);.*\n\s*reportUi\(\{ clock: open \}\);/);
  assert.match(ui, /setState\(\{ clockOpen: !!ui\.clock \}\);/);
  // the push must reach a tab that is not the controlling one: handled before the observer's early return
  assert.ok(ui.indexOf('msg.clock === "boolean"') < ui.indexOf('if (st.control === "other" || own)'));
});

test('B307: one detail line, Add and Budget rows, the current budget selected, None as a choice', () => {
  const bar = src('app/src/components/topbar.tsx');
  assert.match(bar, /className="flex min-w-0 items-baseline whitespace-nowrap[^"]*" data-clock-detail=""/);
  assert.match(bar, /<span className="min-w-0 truncate">\{item\.name\}<\/span>/);
  assert.doesNotMatch(bar, /a \$\{c\.budgetMin\} min budget/);
  assert.doesNotMatch(bar, /No budget<\/button>/);
  assert.match(bar, /<span className="text-\[13px\]">Add<\/span>/);
  assert.match(bar, /<span className="text-\[13px\]">Budget<\/span>/);
  // None and the presets (S23 review: plus a budget no preset matches, checked: lib/room-mode.ts budgetChoices)
  assert.match(bar, /value=\{budget\.value\} attr="data-budget" options=\{budget\.options\}/);
  assert.deepEqual(AM.BUDGET_PRESETS, [15, 30, 45, 60, 90]);
  assert.match(bar, /onPick=\{\(v\) => void setBudget\(\{ minutes: Number\(v\) \}\)\}/);
  assert.match(bar, /onClick=\{\(\) => void setBudget\(\{ add: m \}\)\}/);
  // the off switch reads in dark: a light thumb on a stronger track, for every switch
  const sw = src('app/src/components/settings-ui.tsx');
  assert.match(sw, /dark:bg-muted-foreground\/40/);
  assert.match(sw, /dark:data-\[unchecked\]:bg-foreground\/90/);
});

test('R6, R7, R8: the floor is a radio group with a keyboard ring; the choice made still submits; the observer\'s switch is disabled', () => {
  const bar = src('app/src/components/topbar.tsx');
  assert.match(bar, /import \{ Radio, RadioGroup \} from "@ui-sdk\/react\/radio";/);
  assert.match(bar, /<Segments label="Floor" value=\{dials\.floor\} attr="data-room-floor" disabled=\{readOnly\}/);
  assert.match(bar, /focus-visible:ring-2 focus-visible:ring-ring data-\[checked\]:bg-foreground/);
  assert.match(bar, /onClick=\{\(\) => v === value && onPick\(v\)\}/);
  assert.doesNotMatch(bar, /dials\.floor !== f &&/);
  assert.match(bar, /<OnOff label=\{recHint\(rec\)\} on=\{rec\} disabled=\{readOnly\}/);
  const sw = src('app/src/components/settings-ui.tsx');
  assert.match(sw, /<Switch checked=\{on\} onCheckedChange=\{onChange\} disabled=\{disabled\}/);
  // the server keeps an explicit choice that changes nothing (S20 review P2), so the re-submit is not lost
  const r = room({ state: { floor: 'working' } });
  const out = RM.setRoom(r.ctx, { floor: 'working' }, 'human');
  assert.equal(out.changed, false);
});

test('R4: both dials changed together are both said; while recording no line promises the agents\' points', () => {
  const W = { floor: 'working', recording: false };
  assert.equal(AM.changeLine(W, W), null);
  assert.equal(AM.changeLine(W, { floor: 'presentation', recording: false }), 'Presentation now · the agents wait to be asked');
  assert.equal(AM.changeLine(W, { floor: 'presentation', recording: true }), 'Presentation now, recording · nothing interrupts the presenter');
  assert.equal(AM.changeLine({ floor: 'presentation', recording: true }, { floor: 'panel', recording: false }), 'Panel now, recording stopped · the agents bring points at the pauses');
  assert.equal(AM.changeLine({ floor: 'working', recording: true }, { floor: 'panel', recording: true }), 'Panel now · recording, so the agents wait');
  assert.equal(AM.changeLine(W, { floor: 'working', recording: true }), 'Recording now');
  assert.equal(AM.changeLine({ floor: 'panel', recording: true }, { floor: 'panel', recording: false }), 'Recording stopped · the agents bring points at the pauses');
  for (const f of AM.ROOM_FLOORS) {
    assert.equal(AM.floorLine(f, true), 'Recording: the agents wait until it stops.');
    assert.doesNotMatch(AM.floorLine(f, true), /points|join in/);
  }
  assert.match(AM.floorLine('panel'), /best points at the pauses/);
});

test('R2, R3, R9: the line under Conn: real pushes only, gone when not live, in a live region', () => {
  const live = src('app/src/lib/live.ts');
  // a snapshot sets the dials silently; only a 'room-mode' push that changes them is a change
  assert.match(live, /if \(snap\.room_mode\) setState\(\{ roomMode: dialsFrom\(snap\.room_mode\) \}\);/);
  assert.match(live, /return same \? \{ roomMode: next \} : \{ roomMode: next, dialChange: \{ n: \(st\.dialChange\?\.n \?\? 0\) \+ 1, prev: st\.roomMode, next \} \};/);
  const snapFn = live.slice(live.indexOf('function applySnapshot'), live.indexOf('\n}\n', live.indexOf('function applySnapshot')));
  assert.doesNotMatch(snapFn, /dialChange/);
  const call = src('app/src/components/call.tsx');
  assert.match(call, /\}, \[change, live\]\);/);
  assert.match(call, /if \(!live\) \{ seen\.current = change\?\.n \?\? 0; setLine\(null\); return; \}/);
  assert.match(call, /<span role="status" className="sr-only" data-dial-status="">\{line \?\? ""\}<\/span>/);
  assert.match(call, /<StatusExtra \/>\n\s*<DialStatus \/>/);
  assert.match(src('app/src/components/phone.tsx'), /<PhoneStatus \/>\n\s*<DialStatus \/>/);
  assert.match(call, /data-dial-change="" aria-hidden>/);
});

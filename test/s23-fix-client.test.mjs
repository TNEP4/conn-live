// S23 review, the client and usage findings (review-s23-findings, P2 and P3):
// P2 1: the Done under Conn was unreachable with the orb minimised (Focus, Review): it rides in the live pill then.
// P2 2: the 5 s meter grace charged a new call's first meter to the call before: exact membership first, grace capped.
// P2 3: Gemini hybrid ears with transcription off (conn.stt), and billed empty or stray turns, were in the counters but
//   not in the ledger, so the one paid total left them out: a usage-only event (no words), read by fromEvents.
// P2 4: an older usage poll answering late put an older total back on screen: generations, and a new call drops the old.
// P3 5: a reconnect's snapshot that contradicts the dial line ends it. 6: the clock syncs between unclaimed tabs (only the
//   clicking tab skips its own echo). 7: the phone has the clock too. 8: a budget no preset matches is checked. 9: the
//   dial line never hides "You're muted". 10: the columns fit the window, the stage keeps its minimum.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const U = await import('../server/usage.mjs');
const { createRealtimeLogger } = await import('../server/realtime.mjs');
const M = await import('../app/src/lib/mic-status.ts');
const RM = await import('../app/src/lib/room-mode.ts');
const { createLedgerPoll } = await import('../app/src/lib/ledger-poll.ts');
const { createEchoes, ECHO_TTL_MS } = await import('../app/src/lib/clock-echo.ts');
const C = await import('../app/src/lib/columns.ts');

const T0 = Date.parse('2026-12-21T12:00:00.000Z');
const T = (s) => new Date(T0 + s * 1000).toISOString();
const CONFIG = { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', name: 'Conn', role: 'host', model: 'gemini-live-1' }] };
const cap = (seq, s, cost) => ({ seq, ts: T(s), src: 'system', tag: 'RT', text: 'captions', data: { captions: true, model: 'gpt-live-transcribe', seconds: 3, tokens: 0, cost_usd: cost } });

test('P2 1: the Done goes in the live pill when Conn\'s line is not on screen; one place only', () => {
  assert.equal(M.doneSlot('status', true), 'status');
  assert.equal(M.doneSlot('status', false), 'pill', 'the orb minimised: the pill');
  assert.equal(M.doneSlot('caption', false), 'caption', 'the floating caption shows it');
  assert.equal(M.doneSlot('caption', true), 'caption');
  assert.equal(M.doneSlot(null, false), null);
  const call = src('app/src/components/call.tsx');
  // Conn's line counts itself on screen; the Done's place reads that count
  assert.match(call, /useStatusHost\(\); \/\/ this line is on screen/);
  assert.match(call, /place: doneSlot\(doneWhere\(\{ due, captionsOn, current, words: !listening, human \}\), statusShown\)/);
  assert.match(call, /export function PillDone\(\) \{\n\s*const here = useDonePlace\(\)\.place === "pill";/);
  assert.match(call, /if \(!here \|\| !live \|\| held\) return null;/);
  const bar = src('app/src/components/topbar.tsx');
  const pill = bar.slice(bar.indexOf('export function LivePill'), bar.indexOf('export function SessionClock'));
  assert.match(pill, /<PillDone \/>\n\s*<button type="button" aria-label=\{mic\.label\}/);
});

test('P2 2: a meter after END belongs to the next call once it has begun (exact membership first, grace capped)', () => {
  const events = [
    { seq: 1, ts: T(0), src: 'human', tag: 'CONNECT', text: 'controlling tab is now a' },
    cap(2, 10, 0.001),
    { seq: 3, ts: T(60), src: 'human', tag: 'END', text: 'session ended' },
    cap(4, 60.007, 0.002), // the first call's last meter, 7 ms after its END (B313)
    { seq: 5, ts: T(62), src: 'human', tag: 'CONNECT', text: 'controlling tab is now a' }, // reopened 2 s later
    cap(6, 63.5, 0.004), // 3.5 s after the first END: the second call's speech
    { seq: 7, ts: T(120), src: 'human', tag: 'END', text: 'session ended' },
    cap(8, 123, 0.008), // after the second END, inside its grace
    cap(9, 200, 0.016), // far after: no call
  ];
  const runs = U.runsOf(events);
  assert.deepEqual(runs.map((r) => r.n), [1, 2]);
  const recs = U.liveRecords(events, CONFIG, { runs });
  const runOf = (seq) => recs.find((r) => r.id === `cap:${seq}`).run;
  assert.equal(runOf(2), 1);
  assert.equal(runOf(4), 1, 'the grace still keeps the flushed meter');
  assert.equal(runOf(6), 2, 'never charged to the call before');
  assert.equal(runOf(8), 2);
  assert.equal(runOf(9), null);
  assert.ok(Math.abs(U.summarize(recs, { runs, run: 1 }).paid.cost_usd - 0.003) < 1e-9);
  assert.ok(Math.abs(U.summarize(recs, { runs, run: 2 }).paid.cost_usd - 0.012) < 1e-9);
});

function logger(extra = {}) {
  const events = [];
  const ctx = {
    config: { ...CONFIG, transcription: { model: 'gpt-transcribe' } }, humanId: 'human', names: { human: 'Nic' }, nameOf: (id) => id,
    state: { counters: { cost_usd: 0 } }, saveState() {}, ...extra,
    bus: { emit: (src, tag, text, o) => { events.push({ seq: events.length + 1, ts: T(events.length + 1), src, tag, text, data: o?.data }); return { seq: events.length }; }, span: () => ({}), turn: { id: 't', t0: 0 }, newTurn() {} },
  };
  return { ctx, events, onEvent: createRealtimeLogger(ctx).onEvent };
}

test('P2 3: billed transcription with no words (hybrid ears, empty and stray turns) is on the ledger, usage only', () => {
  const { ctx, events, onEvent } = logger({ hostEars: 'gpt-transcribe' });
  // Gemini hybrid: transcription off, the ears still billed (the app's conn.stt, gemini.ts)
  onEvent({ type: 'conn.stt', item_id: 'g1', usage: { type: 'duration', seconds: 120 } }, 'voice');
  // a turn transcribed as nothing, and the stray silence after a turn the app closed: billed, no words
  onEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'e1', transcript: '  ', usage: { type: 'duration', seconds: 4 } }, 'voice');
  onEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 's1', transcript: '', stray: true, usage: { type: 'duration', seconds: 2 } }, 'voice');
  const billed = events.filter((e) => e.data?.stt);
  assert.deepEqual(billed.map((e) => e.data.item_id), ['g1', 'e1', 's1']);
  for (const e of billed) {
    assert.equal(e.tag, 'RT');
    assert.ok(!('text' in e.data) && !('transcript' in e.data), 'never the words');
    assert.ok(e.data.cost_usd > 0);
  }
  assert.ok(events.find((e) => e.data?.item_id === 'e1').data.empty_transcript, 'the empty turn is still on the record as such');
  assert.ok(!events.some((e) => e.tag === 'STT'), 'nothing in the transcript');
  // the ledger's paid total now equals what the counters say the transcription cost
  const all = [{ seq: 0, ts: T(0), src: 'human', tag: 'CONNECT', text: 'controlling tab is now a' }, ...events];
  const runs = U.runsOf(all);
  const s = U.summarize(U.liveRecords(all, ctx.config, { runs }), { runs, run: 1 });
  assert.ok(Math.abs(s.paid.by_service.transcription.cost_usd - ctx.state.counters.transcription_usd) < 1e-6,
    `ledger ${s.paid.by_service.transcription.cost_usd} = counters ${ctx.state.counters.transcription_usd}`);
  assert.equal(s.paid.by_service.transcription.calls, 3);
  // an unbilled empty turn (no usage) adds nothing
  const z = logger();
  z.onEvent({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'e2', transcript: '' }, 'voice');
  assert.ok(!z.events.some((e) => e.data?.stt));
  // a usage event never starts a call (only the controlling tab or a spoken turn do)
  assert.equal(U.runsOf(events).length, 0);
});

test('P2 4: an older poll answering late never replaces a newer total; a new call drops the old one', async () => {
  const pending = [];
  let call = 1;
  const poll = createLedgerPoll(() => new Promise((res) => pending.push(res)), () => call, 60_000);
  let seen = 0;
  const off = poll.subscribe(() => { seen += 1; });
  poll.load(); // a second request while the first is out
  assert.equal(pending.length, 2);
  pending[1]({ paid: 0.52 }); await null; await null;
  assert.deepEqual(poll.get(), { paid: 0.52 });
  pending[0]({ paid: 0.35 }); await null; await null;
  assert.deepEqual(poll.get(), { paid: 0.52 }, 'the older answer is dropped');
  // the call changes: the old number goes at once, an answer asked for the old call is dropped, the new one shows
  poll.load(); // out for call 1
  call = 2; poll.check();
  assert.equal(poll.get(), null);
  assert.equal(pending.length, 4, 'asked again for the new call');
  pending[2]({ paid: 0.9 }); await null; await null;
  assert.equal(poll.get(), null, 'the old call\'s answer never shows');
  pending[3]({ paid: 0.01 }); await null; await null;
  assert.deepEqual(poll.get(), { paid: 0.01 });
  assert.ok(seen >= 3);
  off();
  const led = src('app/src/lib/ledger.ts');
  assert.match(led, /const poll = createLedgerPoll<Ledger>\(/);
  assert.match(led, /\(\) => getState\(\)\.startedAt \?\? null,/);
  assert.match(led, /storeSubscribe\(\(\) => poll\.check\(\)\);/);
  assert.match(led, /useSyncExternalStore\(poll\.subscribe, poll\.get\)/);
});

test('P3 5: a reconnect\'s snapshot that contradicts the dial line ends it', () => {
  const rec = { floor: 'working', recording: true }, off = { floor: 'working', recording: false };
  assert.equal(RM.sameDials(rec, { ...rec }), true);
  assert.equal(RM.sameDials(rec, off), false);
  assert.equal(RM.sameDials(rec, { floor: 'panel', recording: true }), false);
  const call = src('app/src/components/call.tsx');
  assert.match(call, /const stale = !!change && !sameDials\(change\.next, dials\);/);
  assert.match(call, /useEffect\(\(\) => \{ if \(stale\) setLine\(null\); \}, \[stale\]\);/);
  assert.match(call, /return stale \? null : line;/);
});

test('P3 6: only the clicking tab skips its own clock echo; another tab\'s click applies', () => {
  // two unclaimed tabs: A opens; B never sent anything, so A's echo applies in B
  const a = createEchoes(), b = createEchoes();
  a.sent(true, 0);
  assert.equal(b.skip(true, 10), false, 'B follows A');
  assert.equal(a.skip(true, 10), false, 'its own, nothing newer of its own: the room\'s state applies (it is the same)');
  // a quick open-close in A: the first echo never undoes the second click
  a.sent(true, 100); a.sent(false, 120);
  assert.equal(a.skip(true, 150), true, 'skipped: its own close is on its way');
  assert.equal(a.skip(false, 160), false);
  // a click that changed nothing never echoes: it expires instead of eating someone else's change
  a.sent(true, 1000);
  assert.equal(a.skip(false, 1000 + ECHO_TTL_MS + 1), false);
  assert.equal(a.skip(true, 1000 + ECHO_TTL_MS + 2), false, 'expired: B\'s open applies in A');
  const ui = src('app/src/lib/ui.ts');
  assert.match(ui, /if \(getState\(\)\.control !== "other"\) clockEchoes\.sent\(open\);/);
  assert.doesNotMatch(ui, /!\(own && st\.control !== "other"\)/);
});

test('P3 7: the phone\'s top bar has the clock, so an agent that opens it opens it there', () => {
  const phone = src('app/src/components/phone.tsx');
  const top = phone.slice(phone.indexOf('function PhoneTop'), phone.indexOf('/** This phone takes the room'));
  assert.match(top, /<SessionClock phone \/>/);
  assert.match(phone, /import \{ SessionClock \} from "\.\/topbar";/);
  const bar = src('app/src/components/topbar.tsx');
  assert.match(bar, /export function SessionClock\(\{ phone \}: \{ phone\?: boolean \} = \{\}\) \{/);
  assert.match(bar, /const roomOpen = useStore\(\(s\) => s\.clockOpen\);/);
  assert.match(bar, /phone \? "min-h-11 shrink-0 px-2" : "px-1"/);
  assert.match(bar, /w-\[312px\] max-w-\[calc\(100vw-16px\)\]/);
  assert.match(bar, /<SessionClock \/>/);
});

test('P3 8: a budget no preset matches (30, then +5) is the checked choice', () => {
  const ids = (b) => b.options.map(([v]) => v);
  assert.deepEqual(RM.budgetChoices(30), { value: '30', options: [['0', 'None'], ['15', '15'], ['30', '30'], ['45', '45'], ['60', '60'], ['90', '90']] });
  const b = RM.budgetChoices(35);
  assert.equal(b.value, '35');
  assert.deepEqual(ids(b), ['0', '15', '30', '35', '45', '60', '90'], 'in its place');
  assert.ok(ids(b).includes(b.value), 'one choice is always checked');
  assert.deepEqual(ids(RM.budgetChoices(105)).at(-1), '105');
  assert.equal(RM.budgetChoices(0).value, '0');
  assert.equal(RM.budgetChoices(null).value, '0');
  const bar = src('app/src/components/topbar.tsx');
  assert.match(bar, /tight=\{budget\.options\.length > 6\}/);
  assert.match(bar, /tight \? "px-1\.5" : "px-2"/);
});

test('P3 9: the dial line never hides "You\'re muted": both show', () => {
  const call = src('app/src/components/call.tsx');
  const fn = call.slice(call.indexOf('export function StatusExtra'), call.indexOf('/** The director\'s own status'));
  assert.match(fn, /return mutedEl \? <span className="flex flex-col items-center gap-0\.5" data-dial-and-muted="">\{dial\}\{mutedEl\}<\/span> : dial;/);
  assert.ok(fn.indexOf('const mutedEl') < fn.indexOf('if (dialChange && conn === "live")'));
});

test('P3 10: the columns fit the window; the stage keeps its minimum', () => {
  // 900 px, orb + stage + panel: the stored 400 and 480 no longer leave the stage nothing
  const avail = C.availWidth(900, { columns: 3, padding: 12 });
  assert.equal(avail, 900 - 12 - 24);
  const f = C.fitColumns({ avail, orb: 400, panel: 480, minFlex: C.MIN_STAGE });
  assert.ok(avail - f.orb - f.panel >= C.MIN_STAGE, `stage ${avail - f.orb - f.panel}`);
  assert.ok(f.orb > 0 && f.panel > 0);
  // a wide window changes nothing
  assert.deepEqual(C.fitColumns({ avail: 1800, orb: 400, panel: 480, minFlex: C.MIN_STAGE }), { orb: 400, panel: 480 });
  // the orb gives way first, then the panel
  const g = C.fitColumns({ avail: 1100, orb: 400, panel: 480, minFlex: C.MIN_STAGE });
  assert.deepEqual(g, { orb: 300, panel: 480 });
  // at the desktop's narrowest (640) the stage still keeps its minimum
  const n = C.availWidth(640, { columns: 3, padding: 12 });
  const h = C.fitColumns({ avail: n, orb: 400, panel: 480, minFlex: C.MIN_STAGE });
  assert.ok(n - h.orb - h.panel >= C.MIN_STAGE);
  // no stage: the panel beside the orb leaves the orb its minimum
  const p = C.fitColumns({ avail: C.availWidth(900, { columns: 2, padding: 12 }), orb: null, panel: 620, minFlex: C.MIN_ORB_FLEX });
  assert.equal(p.orb, null);
  assert.ok(C.availWidth(900, { columns: 2, padding: 12 }) - p.panel >= C.MIN_ORB_FLEX);
  const app = src('app/src/App.tsx');
  assert.match(app, /style=\{stageShown \? \{ width: orbFit \} : undefined\}/);
  assert.match(app, /style=\{panelFixed \? \{ width: panelFit \} : undefined\}/);
  assert.match(app, /minFlex: stageShown \? MIN_STAGE : MIN_ORB_FLEX/);
});

// B107: drive an open Marver canvas without reloading it (Marver 0.47 "agent drive", its docs/agent-drive.md).
//
// 9 Dec: an 11-slide deck loaded the canvas 19 times. Every step changed the canvas tab's address, the stage remounted
// its iframe (a full boot and a white flash), and the room waited a flat 1.5 s before it spoke, since nothing said when
// a slide was on screen. Now the stage keeps one iframe per canvas, says hello to it by postMessage, and once the canvas
// answers `ready` the room moves it with `drive` commands: lists of steps ({do:"play", frame}, {do:"spotlight", on},
// {do:"go", label}, {do:"ui", all:false} ...), each answered once the change is on screen.
//
//   the server (here)        pending commands, what each canvas tab said about itself, the human's hand on it
//   the app (lib/canvas-drive.ts)   the iframe side: hello / ready, posts the command, reports every answer back
//                            (action canvas.report), and the human's own input inside the canvas (Marver's `hand`)
//
// SSE `canvas { drive: { tab, client, cmd } }` asks one browser tab (`client`: the controlling one, else the last to
// report) to send one command; `canvas { hello: tab }` asks it to say hello again (after the room allowed its origin).
// Review r1 (Codex): only a canvas he sees is moved (an app iframe kept behind another tab never is); a command waiting
// for a canvas to be ready is called off when its tour stops (`alive`); a ready without `play` in its steps is not
// drivable, and a step a canvas does not list is refused. A command nobody answers ends here, about one second after
// its own timeout, as `no-answer`: a tour never hangs on a canvas. Anything but ok falls back to the address (the
// walkthrough does that, server/walkthrough.mjs).
//
// B136 (Marver 0.47.1): a canvas lists what else it sends in `ready.events` (feature-tested, never by version):
// `reloading` (about to load again: its pending answers are dropped, it is greeted again, and its state is read before
// the next move), `visibility {visible}` and `held {held}` (waited on instead of polled: `until(tab, 'visible' | 'free')`),
// `ui {by: "person"}` (he brought the UI back or picked his device: the tour leaves both alone), and `hand {kind: "esc"}`
// (he wants out: the tour stops). A 0.47.0 canvas sends none of them and is driven as before.
//
// B193 (Marver 0.48): a canvas whose `ready` says `settle` gets `settle: true` on every move (never on a read or a
// prepare): its answer then comes once the slide's entrance is over, `settled: true` (or false: still moving when its
// settle wait ran out, at most 4 s and never past the command's own timeout less 250 ms), so whoever speaks after the
// answer never talks over a moving slide. Marver 0.48.0 settles only a command whose last step is the move: steps after
// it go in a second command, once the slide is still. Since 0.48.1 (B194) a command with a move anywhere among its steps
// settles once all of them are done (`[play, spotlight]` answers `settled`), so the move and what it shows go as one;
// 0.48.1 says so by nothing but its version, so that is what is read. On both, a click or a type after a move waits for
// the move's answer and goes only if its caller is still alive (a tour paused while the slide loaded clicks nothing).
// An older canvas never gets the field. A
// canvas whose `ready` says `sleeps` tells the truth when the stage keeps it hidden behind another tab (visibility false:
// asleep, its timers stopped); the room reports it asleep, not "out of sight". `scroll by` is in screens, -3 to 3.
import crypto from 'node:crypto';
import { err } from './store.mjs';
import { oneLine } from './bus.mjs';

export const DRIVE_STEPS = ['open', 'zoom', 'pan', 'play', 'next', 'back', 'go', 'prepare', 'exit', 'scroll', 'click', 'type', 'spotlight', 'ui', 'reset', 'state', 'elements'];
const READS = new Set(['state', 'elements']);
/** B193: the moves Marver 0.48 settles (`settle: true`: answered once the slide is still) */
export const SETTLES = new Set(['play', 'next', 'back', 'go']);
/** B194: the steps that act on what plays (the person's own input, done for him): after a move, never sent past the
 *  caller's alive check, so a tour paused while the slide loaded does not click or type */
export const HANDS = new Set(['click', 'type']);
/** B194: Marver 0.48.1 settles a command with a move anywhere among its steps (0.48.0: only one whose last step moves).
 *  No ready flag says it, so the version does: 0.48.1 or later */
export function settlesMixed(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version || ''));
  if (!m) return false;
  const [a, b, c] = m.slice(1).map(Number);
  return a > 0 || b > 48 || (b === 48 && c >= 1);
}
/** B194: a settling command in the parts it is sent in, in order. A click or a type after a move starts a new part (the
 *  alive check goes before it); on a canvas that settles only a last-step move (0.48.0), a part also ends at its last
 *  move, and the steps after it go next, once the slide is still */
export function settleParts(steps, mixed) {
  const parts = [];
  let cur = [], moved = false;
  for (const s of steps) {
    if (HANDS.has(s.do) && moved) { parts.push(cur); cur = []; moved = false; }
    cur.push(s); if (SETTLES.has(s.do)) moved = true;
  }
  if (cur.length) parts.push(cur);
  if (mixed) return parts;
  return parts.flatMap((p) => {
    const last = p.findLastIndex((s) => SETTLES.has(s.do));
    return last < 0 || last === p.length - 1 ? [p] : [p.slice(0, last + 1), p.slice(last + 1)];
  });
}
export const SCROLL_BY_MAX = 3; // Marver 0.48: `scroll by` is in screens, -3 to 3
export const DRIVE_TIMEOUT_MS = 12_000; // Marver's own default and maximum, per command
export const DRIVE_GRACE_MS = 1000; // the room's own timer runs this much past the command's: never hang a tour
export const HAND_WINS_MS = 20_000; // after the human's own move on the canvas, an agent waits this long (or until asked)
// B131 (15 Dec 08:11:56): a scroll is him reading the page, not taking it over: after his wheel an agent's move waits this
// long and then runs (never refused for it), and the tour neither pauses nor cuts its line (walkthrough.mjs onCanvasHand)
export const WHEEL_MS = 1_500;
const MAX_JSON = 4000;
// B127 (15:40:40 to 15:41:07): the human asked Planner for Fill Window, touched the device menu while it worked, and its three
// moves were refused for 20 s. The hold is for moves nobody asked for: a move the human asked this agent for (an open ask
// of his, of the last few minutes, that says to show, switch, go or change the view) goes through; any other open ask of
// his to it waits the hold out and then runs, instead of failing.
export const ASKED_MS = 180_000;
// (review r1, the coordinator: only an ask that asks for a change of view: a verb of moving or wanting, then what the
// view is, in one clause: "switch to fill window", "I wanted the fill window view", "go back to the lodge page"; or Fill
// Window / full screen named outright. "What do you think of this page?" lifts nothing.)
const MOVE_VERB = '(?:go|going|back|show|open|switch|bring|take|jump|return|zoom|scroll|present|play)';
const VIEW_NOUN = '(?:view|page|screen|slide|frame|window|layout|device|laptop|mobile|phone|tablet|desktop|size|full ?screen|fill)';
const WANT_VERB = '(?:want|wanted|need|prefer|change|set|make|see)';
const VIEW_ONLY = '(?:view|window|layout|device|mode|laptop|mobile|phone|tablet|desktop|full ?screen)';
const MOVE_ASK = new RegExp(`\\b(?:fill(?:ed)?(?: the)? window|full ?window|full ?screen)\\b|\\b${MOVE_VERB}\\b[^.?!;]{0,60}?\\b${VIEW_NOUN}\\b|\\b${WANT_VERB}\\b[^.?!;]{0,60}?\\b${VIEW_ONLY}\\b`, 'i');
export const asksForMove = (text) => MOVE_ASK.test(String(text || ''));
export const CONNECT_WAIT_MS = 4000; // a canvas being greeted (just opened, or reloaded) gets this long to say ready
/** B134: a canvas the stage unloaded (off the stage for a minute, app/src/lib/keep.ts) and has just shown again loads from
 *  nothing: a cold Marver boot. A move waits this long for it to come back and say ready (then reads where it is first) */
export const RETURN_WAIT_MS = 10_000;

/** A drive command's steps -> problems (empty: fine). Checked here so a bad room block is dropped before anything moves. */
export function checkSteps(steps, at = 'drive') {
  const p = [];
  if (!Array.isArray(steps) || !steps.length || steps.length > 12) return [`${at} must be an array of 1 to 12 steps`];
  steps.forEach((s, i) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) { p.push(`${at}[${i}] must be an object like {"do": "play", "frame": "deck/01-cover"}`); return; }
    if (!DRIVE_STEPS.includes(s.do)) p.push(`${at}[${i}].do must be one of ${DRIVE_STEPS.join(', ')}`);
    if (READS.has(s.do) && steps.length > 1) p.push(`${at}[${i}]: ${s.do} is a read and goes alone in its command`);
    // B149/B193: `by` is in screens (0.25 a quarter screen), never a percent; Marver 0.48 refuses past 3
    if (s.do === 'scroll' && s.by !== undefined && !(typeof s.by === 'number' && Math.abs(s.by) <= SCROLL_BY_MAX)) p.push(`${at}[${i}].by is in screens, -${SCROLL_BY_MAX} to ${SCROLL_BY_MAX} (0.25 is a quarter screen), never a percent: to show a part, scroll {to: "<name>", align: "nearest"}`);
  });
  if (!p.length && JSON.stringify(steps).length > MAX_JSON) p.push(`${at} is too long (at most ${MAX_JSON} characters of JSON)`);
  return p;
}

/** "deck/06-price" -> { deck: "deck", slide: 6 } (the slide a drive step plays or goes to), else null */
export function frameOfDrive(steps) {
  for (const s of Array.isArray(steps) ? steps : []) {
    const f = (s?.do === 'play' || s?.do === 'go' || s?.do === 'open') && typeof s.frame === 'string' ? s.frame : null;
    const m = f && f.match(/^([^/?#]+)\/0*(\d+)[^/?#]*$/);
    if (m) return { deck: m[1], slide: Number(m[2]), frame: f };
  }
  return null;
}

/** The address that shows what a drive step shows, on the canvas at `base` (its tab's URL): the fallback when the
 *  canvas cannot be driven. Only a frame can be shown by address (Marver's focus view, `#/f/<scene>/<frame>`). */
export function fallbackUrl(steps, base) {
  const f = (Array.isArray(steps) ? steps : []).find((s) => (s?.do === 'play' || s?.do === 'go' || s?.do === 'open') && typeof s.frame === 'string')?.frame;
  if (!f || !base) return null;
  try { const u = new URL(base); u.hash = `/f/${f.split('/').map(encodeURIComponent).join('/')}`; return u.href; } catch { return null; }
}

/** What a command does, in a few words, for the feed: "play deck/06-price, spotlight price" */
export const describeSteps = (steps) => (steps || []).map((s) => [s.do, s.frame || s.on || s.label || s.n || s.board || s.scene || (s.do === 'ui' && s.all !== undefined ? (s.all ? 'shown' : 'hidden') : '') || (s.off ? 'off' : '')]
  .filter((x) => x !== '' && x !== undefined).join(' ')).join(', ');

const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/;

export function createCanvas(ctx, { now = () => Date.now(), allow = null } = {}) {
  // tab id -> { clients: Map(browser tab -> { status, version, hands, steps, origin, at }), last, state, hand }. Each browser
  // tab that may drive (the controlling one, or one of a room nobody controls) reports what its own iframe said; the
  // room's controlling tab is the one that executes, else the last to report (review r1: one executor per command)
  const tabs = new Map();
  const pending = new Map(); // command id -> { resolve, timer, tab, steps, by, t0 }
  const allowed = new Map(); // origin -> 'allowed' | 'refused' | 'error' | 'trying' (this room run)
  const tries = new Map(); // origin -> allows run after a refused hello
  const waiting = new Map(); // origin -> Set(canvas tab): refused, greeted again once the origin is allowed
  let seq = 0;
  const delayed = new Map(); // timer -> end: moves waiting out the hold after his own input (B127)
  const waiters = new Map(); // tab id -> [resolve]: commands waiting for a canvas still being greeted
  const whenReady = (tab, ms) => new Promise((resolve) => {
    const list = waiters.get(tab) || []; waiters.set(tab, list);
    const done = () => { clearTimeout(timer); const i = list.indexOf(done); if (i >= 0) list.splice(i, 1); resolve(); };
    const timer = setTimeout(done, ms); timer.unref?.();
    list.push(done);
  });
  const wake = (tab) => { for (const f of [...(waiters.get(tab) || [])]) f(); };
  const human = () => ctx.names?.human || 'the human';
  const emit = (by, text, data = {}) => ctx.bus.emit(by || 'system', 'CANVAS', text, { data });
  const small = (st) => (st && typeof st === 'object' ? { page: st.page, place: st.place, input: st.input, board: st.board, mode: st.mode, frame: st.frame, title: st.title,
    slide: st.slide || null, ui: st.ui, over: st.over ?? null, held: st.held ?? null, hand: st.hand ?? null, zoom: st.zoom, spotlight: st.spotlight ?? null, device: st.device ?? null,
    ...(st.view !== undefined ? { view: st.view } : {}) } : null); // B193: 0.48's view (what plays: w, h, top, height)
  const entry = (tab) => { let t = tabs.get(tab); if (!t) { t = { clients: new Map(), last: null, state: null, hand: null, visible: null, held: null, reloaded: false }; tabs.set(tab, t); } return t; };
  // B136: commands waiting for the canvas to say it is in sight (`visibility`) or free (`held: null`)
  const watchers = new Map(); // tab id -> Set({ ok, done })
  /** B193 review: whether the canvas is in sight, as the browser tab that executes for it last said (null: not known). A
   *  word from another tab (the controller before) is not this one's: its iframe may be shown where the other's was not */
  const sightOf = (tab) => { const t = tabs.get(tab); return t && t.visible !== null && t.visibleBy === eff(tab)?.client ? t.visible : null; };
  const signal = (tab) => { for (const x of [...(watchers.get(tab) || [])]) if (x.ok()) x.done(true); };
  /** Resolves true once the canvas `tab` is in sight ('visible') or nothing holds it ('free'), false after `ms`. At once
   *  when it already is. Only a canvas that sends those events (ready.events) ever changes it by itself. */
  function until(tab, kind, ms) {
    const t = entry(tab);
    const ok = () => (kind === 'visible' ? sightOf(tab) !== false : kind === 'free' ? !t.held : true);
    if (ok()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const set = watchers.get(tab) || watchers.set(tab, new Set()).get(tab);
      const x = { ok, done: (v) => { clearTimeout(timer); set.delete(x); resolve(v); } };
      const timer = setTimeout(() => x.done(false), ms); // bounded: kept (its caller waits on it)
      set.add(x);
    });
  }
  /** What the executing browser tab says about this canvas: { client, status, version, hands, steps, origin } */
  function eff(tab) {
    const t = tabs.get(tab); if (!t || !t.clients.size) return null;
    const owner = ctx.control?.owner?.();
    const client = owner && t.clients.has(owner) ? owner : t.clients.has(t.last) ? t.last : [...t.clients.keys()].pop();
    return { client, ...t.clients.get(client) };
  }

  const urlTab = (a) => !!a && /\.url$/i.test(a.id);
  /** a local app (a Marver canvas, another dev server): a frame the stage loads, as opposed to a site shown by address */
  const localApp = (id) => { const a = ctx.artifacts?.find?.(id) || (ctx.artifacts?.list?.() || []).find((x) => x.id === id); return !!a && (a.kind === 'app' || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(a.url || '')); };
  /** The canvas tabs the human can see now: the stage's, and the one beside it (review r1: an app iframe that is not
   *  shown stays mounted, ready, and must never be moved behind his back) */
  function visible() {
    const v = ctx.view?.get?.(); if (!v || v.layout?.stage === 'hidden') return [];
    const list = ctx.artifacts?.list?.() || [];
    return [v.stage?.tab, v.stage?.beside].filter(Boolean).map((id) => list.find((a) => a.id === id)).filter(urlTab).map((a) => ({ id: a.id, url: a.url }));
  }
  /** The canvas a command goes to: the one named, else the one the human sees (the stage's, then the one beside). null: none */
  function target(name) {
    if (name) { const list = ctx.artifacts?.list?.() || []; const a = ctx.artifacts.find?.(name) || list.find((x) => x.id === name); return urlTab(a) ? { id: a.id, url: a.url } : null; }
    return visible()[0] || null;
  }
  /** Where a step not driven may be shown by its address: the named tab, the one on stage, else the canvas tab the room
   *  knows best (ready, then the newest local app). It is shown, never moved unseen. */
  function candidate(name) {
    const t = target(name); if (t || name) return t;
    const list = ctx.artifacts?.list?.() || [];
    const ready = [...tabs.keys()].map((id) => list.find((a) => a.id === id)).find((a) => urlTab(a) && eff(a.id)?.status === 'ready');
    // B134 (review P2): a canvas the stage let go of is still the one the room knows, before any other local app
    const known = ready || [...tabs.keys()].map((id) => list.find((a) => a.id === id)).find((a) => urlTab(a) && tabs.get(a.id)?.unloaded);
    const app = known || [...list].reverse().find((a) => urlTab(a) && a.kind === 'app');
    return app ? { id: app.id, url: app.url } : null;
  }
  const onStage = (id) => visible().some((x) => x.id === id);

  function finish(id, answer) {
    const p = pending.get(id); if (!p) return false;
    pending.delete(id); clearTimeout(p.timer);
    const a = { ...answer, ms: answer.ms ?? now() - p.t0, tab: p.tab, url: p.url };
    const what = describeSteps(p.steps);
    if (a.ok && p.quiet) { /* a prepare while a line plays: nothing to tell */ } else if (a.ok) emit(p.by, `${ctx.nameOf?.(p.by) || p.by} drove ${p.tab}: ${what} -> on screen${a.settled === true ? ', settled' : a.settled === false ? ', not settled (its settle wait ran out)' : ''}${a.visible === false ? ' (not in sight)' : ''}, ${a.ms} ms`, { tab: p.tab, id, ok: true, visible: a.visible, ms: a.ms, ...(typeof a.settled === 'boolean' ? { settled: a.settled } : {}) });
    else emit(p.by, `${ctx.nameOf?.(p.by) || p.by} drove ${p.tab}: ${what} -> ${a.error?.code || 'failed'}${a.error?.message ? ` (${oneLine(a.error.message, 140)})` : ''}`, { tab: p.tab, id, ok: false, code: a.error?.code });
    { const t = tabs.get(p.tab); if (t) {
      if (a.state) { t.state = small(a.state); t.held = t.state.held || null; }
      if (a.error?.code === 'held') t.held = t.held || a.state?.held || 'words';
      if (typeof a.visible === 'boolean') { t.visible = a.visible; t.visibleBy = p.client; }
      signal(p.tab); // review: a command's own answer may free a wait (a reset that closes what covered the canvas)
    } }
    p.resolve(a);
    return true;
  }
  const fail = (code, message, extra = {}) => ({ ok: false, done: 0, ms: 0, error: { code, message }, ...extra });

  /**
   * Send one command to the canvas tab `tab` (default: the one the human sees). -> its answer, always (never throws for
   * the canvas's own reasons): { ok, visible, state, tab, url, ... } or { ok: false, error: { code, message } }. Codes of
   * the room's own: no-canvas, off-stage (named, not shown), not-ready, refused, no-drive, unsupported (a step this
   * canvas does not have), no-app, no-answer, hand (the human moved it lately), cancelled (`alive()` said no before it
   * went: a stopped tour never moves the canvas).
   */
  function drive(steps, { tab, motion, timeout, by = null, humanWins = false, quiet = false, unless = null, alive = null, settle = true } = {}) {
    const problems = checkSteps(steps);
    if (problems.length) throw Object.assign(err(400, `invalid drive steps: ${problems.join('; ')}`), { body: { problems } });
    if (timeout !== undefined && !(Number.isInteger(timeout) && timeout >= 100 && timeout <= DRIVE_TIMEOUT_MS)) throw err(400, `timeout is in ms, 100 to ${DRIVE_TIMEOUT_MS}`);
    const t = target(tab);
    if (!t) return Promise.resolve(fail('no-canvas', tab ? `no URL tab named ${tab}` : 'no canvas is on the stage', { candidate: candidate(tab) }));
    const o = { motion, timeout, by, humanWins, quiet, unless, alive, settle };
    // still greeting it (just opened, or it reloaded itself): it gets a few seconds to say ready
    // B134: a local app on the stage that has not said a word yet is mounting: shown for the first time (the stage loads an
    // app only when it is shown), or back after the stage let it go. Its frame is greeted once its document is in. A move
    // waits for its ready through the whole cold boot (RETURN_WAIT_MS, the greeting included); a read keeps its own short
    // budget, so a slow canvas never holds up an answer about the screen (review P2). A canvas back from the unload is
    // read before it is moved (`reloaded`).
    const st = eff(t.id)?.status;
    const mounting = !st && onStage(t.id) && localApp(t.id) && !!ctx.bus.clients?.size;
    if (mounting) entry(t.id).cold = true;
    if (st === 'connecting' || mounting) {
      const reads = steps.every((s) => READS.has(s.do) || s.do === 'prepare');
      const connect = ctx.connectWaitMs ?? CONNECT_WAIT_MS, short = Math.min(timeout || connect, connect);
      const ms = reads ? short : tabs.get(t.id)?.cold ? (ctx.returnWaitMs ?? RETURN_WAIT_MS) : connect;
      return whenReady(t.id, ms).then(() => sendNow(steps, t, o));
    }
    return sendNow(steps, t, o);
  }
  /** The human's open ask of agent `by` from the last ASKED_MS: { id, move } (move: it asks for a move), else null */
  function askedOf(by) {
    if (!by || !ctx.tasks?.list) return null;
    const recent = (ctx.tasks.list({ open: true }) || []).filter((x) => x.to === by && (x.from === ctx.humanId || x.words || x.floor) && Date.now() - Date.parse(x.created || 0) < ASKED_MS);
    if (!recent.length) return null;
    // his own words: what he said (a walkthrough question), what the host passed on, or the ask he addressed himself
    const words = (x) => [...(x.said || []), x.words, x.from === ctx.humanId && x.addressed ? x.ask : '', x.floor ? [...String(x.ask || '').matchAll(/"([^"]{3,})"/g)].map((m) => m[1]).join(' ') : ''].filter(Boolean).join(' ');
    const mover = [...recent].reverse().find((x) => asksForMove(words(x)));
    return mover ? { id: mover.id, move: true } : { id: recent.at(-1).id, move: false };
  }
  function sendNow(steps, t, o) {
    const { motion, timeout, by, humanWins, quiet, unless, alive, waited, settle } = o;
    const base = { tab: t.id, url: t.url };
    if (alive && !alive()) return Promise.resolve(fail('cancelled', 'called off before it was sent', base));
    const reads = steps.every((s) => READS.has(s.do) || s.do === 'prepare');
    // B136: the canvas loaded again since the last move: it may be somewhere else, so its state is read first (Marver's
    // docs/agent-drive.md, "When the canvas loads again")
    // Review: one read per new document, shared; the moves that come meanwhile wait behind it and go in their order, and
    // only once it answered (a read that fails moves nothing: `not-read`, and the next move reads again)
    const tt = tabs.get(t.id);
    if (tt?.reloaded && !reads && eff(t.id)?.status === 'ready') {
      if (!tt.rereading) {
        emit(by, `canvas ${t.id} loaded again: reading where it is before moving it`, { tab: t.id, reread: true });
        tt.rereading = sendNow([{ do: 'state' }], t, { by, quiet: true, timeout: 3000 }).then((a) => { tt.rereading = null; if (a?.ok) tt.reloaded = false; return a; });
      }
      return tt.rereading.then((a) => (a?.ok ? sendNow(steps, t, o) : fail('not-read', `the canvas in ${t.id} loaded again and its state could not be read (${a?.error?.code || 'no answer'}): not moved`, base)));
    }
    // what moves nothing (a read, a prepare) or only gives the UI back may go to a canvas he does not see; nothing else
    const safe = reads || steps.every((s) => s.do === 'ui' && Object.entries(s).every(([k, v]) => k === 'do' || v === true));
    if (!safe && !onStage(t.id)) return Promise.resolve(fail('off-stage', `${t.id} is not on the stage: show it first`, base));
    const st = eff(t.id);
    if (!st || st.status !== 'ready') {
      const why = !st || st.status === 'gone' ? `${t.id} is not on the stage` : st.status === 'refused' ? `the canvas refused this room (npx marver drive allow ${st.origin || '<room origin>'} --hands)` : st.status === 'none' ? 'the canvas never answered hello (a Marver older than 0.47, or it did not load)' : 'the canvas is still loading';
      return Promise.resolve(fail(st?.status === 'refused' ? 'refused' : st?.status === 'none' ? 'no-drive' : 'not-ready', why, base));
    }
    const missing = Array.isArray(st.steps) ? steps.map((s) => s.do).filter((d) => !st.steps.includes(d)) : [];
    if (missing.length) return Promise.resolve(fail('unsupported', `this canvas (Marver ${st.version || '?'}) has no ${[...new Set(missing)].join(', ')}`, base));
    if (!ctx.bus.clients?.size) return Promise.resolve(fail('no-app', 'no tab has the room open', base));
    const wheel = tabs.get(t.id)?.wheel; const wheelMs = ctx.wheelMs ?? WHEEL_MS;
    if (!reads && wheel && now() - wheel.at < wheelMs) { // (every move: a tour's own steps too, whatever the hand rule)
      const left = Math.max(20, wheelMs - (now() - wheel.at) + 20);
      return new Promise((r) => { const timer = setTimeout(() => { delayed.delete(timer); r(true); }, left); delayed.set(timer, () => r(false)); }).then((go) => {
        if (!go || ctx.live?.() === false || (alive && !alive())) return fail('cancelled', go ? 'called off while it waited for his scroll' : 'the room closed', base);
        return sendNow(steps, target(t.id) || t, { motion, timeout, by, humanWins, quiet, unless, alive, waited, settle });
      });
    }
    const hand = tabs.get(t.id)?.hand;
    const winsMs = ctx.handWinsMs ?? HAND_WINS_MS;
    // the human wins (Marver's guide: move again after 20 quiet seconds, or when they ask)
    if (humanWins && !reads && hand && now() - hand.at < winsMs && !((ctx.lastHuman?.at || 0) > hand.wall)) {
      const ask = askedOf(by);
      if (ask?.move) emit(by, `${human()} asked ${ctx.nameOf?.(by) || by} for this (${ask.id}): the hold after their own move is lifted`, { tab: t.id, asked: ask.id, lifted: true });
      else if (ask && (waited || 0) < 3) {
        const left = Math.max(50, winsMs - (now() - hand.at) + 50);
        emit(by, `${human()} moved the canvas lately and asked ${ctx.nameOf?.(by) || by} for something (${ask.id}): the move waits ${Math.round(left / 1000)} s for the hold to end`, { tab: t.id, asked: ask.id, waits_ms: left });
        // review r1: a delayed move is tracked (the room's close ends it) and checked again when its time comes: its ask
        // still open, the room still live, its caller still alive
        return new Promise((r) => { const timer = setTimeout(() => { delayed.delete(timer); r(true); }, left); delayed.set(timer, () => r(false)); }).then((go) => {
          const still = go && ctx.live?.() !== false && (!alive || alive()) && askedOf(by)?.id === ask.id;
          if (!still) return fail('cancelled', go ? `${ask.id} was settled or withdrawn while the move waited` : 'the room closed', base);
          return sendNow(steps, target(t.id) || t, { motion, timeout, by, humanWins, quiet, unless, alive, waited: (waited || 0) + 1, settle });
        });
      } else {
        return Promise.resolve(fail('hand', `${human()} moved the canvas ${Math.round((now() - hand.at) / 1000)} s ago: let them look; move again after ${winsMs / 1000} quiet seconds or when they ask`, base));
      }
    }
    const cond = unless && typeof unless === 'object' && typeof unless.page === 'string' ? { page: unless.page, ...(Number.isInteger(unless.place) ? { place: unless.place } : {}), ...(Number.isInteger(unless.input) ? { input: unless.input } : {}) } : null;
    const post = (list, { settles = false, cond: c = null } = {}) => new Promise((resolve) => {
      const id = `fl-${crypto.randomBytes(4).toString('hex')}-${++seq}`;
      const cmd = { marver: 'drive', v: 1, id, steps: list, ...(motion === 'none' ? { motion: 'none' } : {}), ...(timeout ? { timeout } : {}), ...(c ? { if: c } : {}), ...(settles ? { settle: true } : {}) };
      const wait = (timeout || DRIVE_TIMEOUT_MS) + DRIVE_GRACE_MS;
      const timer = setTimeout(() => finish(id, fail('no-answer', `the canvas did not answer in ${wait} ms`, { ms: wait })), wait);
      timer.unref?.();
      pending.set(id, { resolve, timer, tab: t.id, url: t.url, client: st.client, steps: list, by, quiet, t0: now() });
      ctx.bus.push('canvas', { drive: { tab: t.id, client: st.client, cmd } }); // one browser tab executes it
    });
    // B193: a move on a canvas that reads `settle` (ready.settle, Marver 0.48) answers once the slide is still; never a read.
    // B194: sent in parts (settleParts): on 0.48.1 the move and the steps that show it in one command, a click or a type
    // after it in the next, once the slide is still and only if its caller is still alive; on 0.48.0, also the steps after
    // the last move apart, since it would answer them without `settled`. One answer for the whole command.
    if (settle === false || st.settle !== true || reads || !steps.some((s) => SETTLES.has(s.do))) return post(steps, { cond });
    const parts = settleParts(steps, settlesMixed(st.version));
    const settles = (p) => p.some((s) => SETTLES.has(s.do));
    if (parts.length === 1) return post(steps, { settles: true, cond });
    return (async () => {
      let done = 0, ms = 0, settled, last = null;
      for (const [i, p] of parts.entries()) {
        if (i > 0 && alive && !alive()) return fail('cancelled', 'called off once its slide was still', { ...base, done, state: last?.state, ...(typeof settled === 'boolean' ? { settled } : {}) });
        const a = await post(p, { settles: settles(p), cond: i === 0 ? cond : null });
        if (typeof a.settled === 'boolean') settled = a.settled;
        ms += Number(a.ms) || 0;
        if (!a.ok) return { ...a, done: done + (Number(a.done) || 0), ms, ...(typeof settled === 'boolean' ? { settled } : {}),
          ...(a.error && Number.isInteger(a.error.step) ? { error: { ...a.error, step: a.error.step + done } } : {}) };
        done += Number(a.done) || p.length; last = a;
      }
      return { ...last, done, ms, ...(typeof settled === 'boolean' ? { settled } : {}) };
    })();
  }

  /** The app's word about a canvas tab (action canvas.report): its status, an answer, or the human's hand on it.
   *  `client`: the browser tab that says it (lib/control.ts TAB_ID) */
  function report(a, by) {
    const tab = String(a.tab || '');
    if (!tab) throw err(400, 'tab is required');
    if (a.answer) {
      const ans = a.answer;
      if (!ans || typeof ans !== 'object' || typeof ans.id !== 'string') throw err(400, 'answer must be the canvas answer, with its id');
      const known = finish(ans.id, { ok: ans.ok === true, done: ans.done, ms: ans.ms, visible: ans.visible, state: ans.state, ...(ans.edge ? { edge: true } : {}), ...(ans.elements ? { elements: ans.elements } : {}), ...(typeof ans.warm === 'boolean' ? { warm: ans.warm } : {}), ...(typeof ans.settled === 'boolean' ? { settled: ans.settled } : {}), ...(ans.error ? { error: ans.error } : {}) });
      return { ok: true, known };
    }
    const t = entry(tab);
    if (a.event) return onEvent(tab, t, a, by);
    if (a.hand) {
      const h = { kind: String(a.hand).slice(0, 20), at: now(), wall: Date.now() };
      if (h.kind === 'wheel') t.wheel = h; else t.hand = h; // B131: a scroll holds moves for a moment only (WHEEL_MS)
      if (a.state) t.state = small(a.state);
      ctx.walk?.onCanvasHand?.(tab, h.kind, t.state);
      emit(by, `${human()} moved the canvas in ${tab} (${h.kind})`, { tab, hand: h.kind, human: true });
      return { ok: true };
    }
    if (a.status) {
      const client = String(a.client || 'app').slice(0, 64);
      const was = eff(tab)?.status; const executor = eff(tab)?.client;
      const prev = t.clients.get(client) || {};
      // a canvas that says ready without the steps a tour sends (play) is not one the room can drive (Marver's ready.steps)
      const steps = Array.isArray(a.steps) ? a.steps.filter((x) => typeof x === 'string').slice(0, 60) : prev.steps;
      const status = a.status === 'ready' && steps && !steps.includes('play') ? 'none' : a.status;
      // B136: what else it sends (ready.events), as said at its last ready
      const events = Array.isArray(a.events) ? a.events.filter((x) => typeof x === 'string').slice(0, 30) : status === 'ready' ? [] : prev.events;
      // B193: what a 0.48 ready says it does (settle, sleeps), as said at its last ready (a new ready replaces both)
      const feats = status === 'ready' ? { settle: a.settle === true, sleeps: a.sleeps === true } : {};
      const next = { ...prev, status, at: now(), ...feats, ...(a.version ? { version: String(a.version).slice(0, 40) } : {}), ...(a.hands !== undefined ? { hands: !!a.hands } : {}),
        ...(steps ? { steps } : {}), ...(events ? { events } : {}), ...(a.origin ? { origin: String(a.origin).slice(0, 100) } : {}) };
      if (status === 'gone') t.clients.delete(client); else { t.clients.set(client, next); t.last = client; }
      // B134: the stage let go of a canvas it had loaded (off the stage a minute): its next document starts from its own
      // first view, so it is read before the next move, a move made as it comes back waits for it (drive, RETURN_WAIT_MS),
      // and a tour's page on it is no longer on screen (review P1: a resumed step plays it again before its line). Only
      // the browser tab that executes for it speaks for it (review P2): another tab's frame going leaves this one as it is
      const after = eff(tab);
      if (status === 'gone' && prev.status === 'ready' && executor === client && after?.status !== 'ready') {
        t.reloaded = true; t.visible = null; t.held = null; t.unloaded = true; t.cold = true;
        ctx.walk?.onCanvasReload?.(tab);
      }
      if (status === 'ready') t.unloaded = false;
      if (status !== 'connecting' && status !== 'gone') t.cold = false;
      if (a.state) t.state = small(a.state);
      const now2 = eff(tab)?.status || 'gone';
      if (status === 'gone') { for (const [id, p] of pending) if (p.tab === tab && p.client === client) finish(id, fail('no-page', `${tab} left the stage`)); }
      if (status === 'connecting' && prev.status === 'ready') { // the canvas reloaded itself (a cold Vite boot does): what it had pending died with it
        for (const [id, p] of pending) if (p.tab === tab && p.client === client) finish(id, fail('no-page', `the canvas in ${tab} reloaded`));
        t.reloaded = true; t.visible = null; t.held = null; ctx.walk?.onCanvasReload?.(tab);
        emit(by, `canvas ${tab} reloaded: greeting it again`, { tab, status: 'connecting' });
      }
      if (now2 !== 'connecting') wake(tab);
      if (was !== now2 && now2 !== 'connecting') {
        const e = eff(tab) || {};
        const said = { ready: `ready to be driven (Marver ${e.version || '?'}${e.hands ? ', hands' : ''})`, refused: 'refused this room: shown by address', none: 'cannot be driven (no answer to hello, or no play step: a Marver older than 0.47?): shown by address', gone: 'left the stage' }[now2];
        if (said) emit(by, `canvas ${tab} ${said}`, { tab, status: now2, version: e.version || null });
      }
      if (status === 'refused' && a.origin) onRefused(tab, String(a.origin));
      return { ok: true };
    }
    throw err(400, 'say status, answer, hand or event');
  }

  /** B136: what a Marver 0.47.1 canvas says by itself (the app passes it on as `canvas.report {tab, event, ...}`) */
  function onEvent(tab, t, a, by) {
    const kind = String(a.event);
    const client = String(a.client || 'app').slice(0, 64);
    // review: only the browser tab that executes commands for this canvas speaks for it; another tab's iframe reloading
    // is that tab's own (its status), and its sight, hold or UI never move this canvas's waits or the tour
    const exec = eff(tab)?.client;
    if (exec && client !== exec) {
      if (kind === 'reloading') { const prev = t.clients.get(client); if (prev && prev.status === 'ready') t.clients.set(client, { ...prev, status: 'connecting', at: now() }); }
      return { ok: true, ignored: 'not the executing tab' };
    }
    if (a.state) t.state = small(a.state);
    if (kind === 'reloading') {
      // about to load again: an answer still to come never comes; it is greeted again on its load, read before a move
      const prev = t.clients.get(client);
      if (prev && prev.status === 'ready') t.clients.set(client, { ...prev, status: 'connecting', at: now() });
      for (const [id, p] of pending) if (p.tab === tab && p.client === client) finish(id, fail('no-page', `the canvas in ${tab} is loading again`));
      t.reloaded = true; t.visible = null; t.held = null;
      ctx.walk?.onCanvasReload?.(tab);
      emit(by, `canvas ${tab} is loading again: its pending answers dropped, greeting it again`, { tab, status: 'connecting', reloading: true });
    } else if (kind === 'visibility') {
      t.visible = a.visible === true; t.visibleBy = client;
      // B193: a canvas that sleeps (0.48) and is kept off the stage is asleep: hidden by the room, its timers stopped
      const asleep = !t.visible && eff(tab)?.sleeps === true && !onStage(tab);
      emit(by, `canvas ${tab} ${t.visible ? 'in sight again' : asleep ? 'asleep (kept off the stage)' : 'out of sight'}`, { tab, visible: t.visible, ...(asleep ? { asleep: true } : {}) });
      signal(tab);
    } else if (kind === 'held') {
      t.held = a.held && a.held !== 'none' ? String(a.held).slice(0, 20) : null;
      if (t.state) t.state.held = t.held;
      emit(by, t.held ? `canvas ${tab} held (${t.held === 'words' ? `${human()}'s words not sent yet` : t.held})` : `canvas ${tab} free to move`, { tab, held: t.held });
      signal(tab);
    } else if (kind === 'ui') {
      // he brought back what an agent hid, or picked his device (never a command's doing)
      t.person = { at: now(), device: t.state?.device ?? null };
      emit(by, `${human()} brought the canvas UI back in ${tab}${t.person.device ? ` (device ${t.person.device})` : ''}: left as it is for the rest of the tour`, { tab, ui: 'person', device: t.person.device });
      ctx.walk?.onCanvasUi?.(tab, t.state);
    } else throw err(400, `unknown event ${kind}`);
    return { ok: true };
  }

  // A refused hello: the room allows its own origin (only a loopback origin: the page the human opened), then every
  // canvas that refused it is greeted again, those that refused while an allow was running too (review r1). A "no" the human
  // gave Marver before stays a no (exit 1): final, shown by address. At most twice per origin a run.
  const greet = (origin) => { const set = waiting.get(origin); if (!set) return; waiting.delete(origin); for (const tab of set) ctx.bus.push('canvas', { hello: tab }); };
  function onRefused(tab, origin) {
    if (!LOOPBACK.test(origin)) return;
    const state = allowed.get(origin);
    if (state === 'refused') return;
    (waiting.get(origin) || waiting.set(origin, new Set()).get(origin)).add(tab);
    if (state === 'trying') return; // greeted when it lands
    if ((tries.get(origin) || 0) >= 2) return;
    tries.set(origin, (tries.get(origin) || 0) + 1);
    if (state === 'allowed') { greet(origin); return; } // allowed meanwhile (the start's own allow raced this hello)
    const run = allow || ctx.canvasAllow; // set by a real start (index.mjs runForeground), never in a test room
    if (!run) return;
    allowed.set(origin, 'trying');
    Promise.resolve().then(() => run(origin)).then((r) => noteAllowed(origin, r?.ok ? 'allowed' : r?.final ? 'refused' : 'error', r))
      .catch((e) => { allowed.set(origin, 'error'); emit('system', `allowing ${origin} failed: ${e.message}`, { origin }); });
  }
  function noteAllowed(origin, how, r = null) {
    allowed.set(origin, how);
    if (how === 'allowed') { if (waiting.has(origin)) { emit('system', `${origin} may drive local canvases now: saying hello again`, { origin }); greet(origin); } }
    else if (how === 'refused' || how === 'error') { if (r) emit('system', `could not allow ${origin} to drive canvases: ${r.why || 'unknown'}${how === 'refused' ? ' (the human said no to it in Marver before: shown by address)' : ''}`, { origin, final: how === 'refused' }); waiting.delete(origin); }
  }

  const status = () => ({ canvases: [...tabs.keys()].map((id) => { const e = eff(id); const t = tabs.get(id); return { tab: id, status: e?.status || 'gone', ...(e?.version ? { version: e.version } : {}), ...(e?.hands !== undefined ? { hands: e.hands } : {}),
    ...(e?.steps ? { steps: e.steps } : {}), ...(e?.events ? { events: e.events } : {}), ...(e?.settle ? { settle: true } : {}), ...(e?.sleeps ? { sleeps: true } : {}),
    on_stage: onStage(id), ...(sightOf(id) !== null ? { visible: sightOf(id) } : {}), ...(e?.sleeps && sightOf(id) === false && !onStage(id) ? { asleep: true } : {}), ...(t.state ? { state: t.state } : {}), ...(t.hand ? { hand: { kind: t.hand.kind, ago_ms: now() - t.hand.at } } : {}) }; }), pending: pending.size,
    stage: target()?.id || null, allowed: Object.fromEntries(allowed) });
  const ready = (tab) => eff(tab)?.status === 'ready';
  /** B148: resolves true once canvas `tab` says ready (at once when it is), false after `ms` */
  async function readyWithin(tab, ms) {
    const end = now() + ms;
    while (!ready(tab) && now() < end) await whenReady(tab, Math.max(1, end - now()));
    return ready(tab);
  }
  /** B136: what the room knows of a canvas tab: { status, events, steps, state, visible, held } (the walkthrough feature-tests
   *  events, and B160 the `ui` step) */
  const info = (tab) => { const t = tabs.get(tab); const e = eff(tab); return { status: e?.status || 'gone', events: e?.events || [], ...(e?.steps ? { steps: e.steps } : {}), settle: e?.settle === true, sleeps: e?.sleeps === true, state: t?.state || null, visible: sightOf(tab), held: t?.held ?? null }; };
  const close = () => { for (const set of watchers.values()) for (const x of [...set]) x.done(false); for (const [timer, end] of [...delayed]) { clearTimeout(timer); delayed.delete(timer); end(); } for (const id of [...pending.keys()]) finish(id, fail('no-page', 'the room closed')); for (const t of [...waiters.keys()]) wake(t); };
  return { drive, report, target, candidate, status, ready, readyWithin, info, until, close, noteAllowed };
}

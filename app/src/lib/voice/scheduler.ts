// The speech scheduler (decision 10): the one place that starts a response. Host auto-response, floor grants,
// research landings / injected nudges, tool continuations and director TTS clips all queue here.
// - One speaker at a time. A grant holds the floor until that voice's playback drains
//   (output_audio_buffer.stopped), with a 45 s timeout and a return to the host on failure or an empty response.
// - While anyone but the host owns the floor (a granted voice, a director clip), the host's create_response is off.
// - Barge-in stops playback at once, clears queued grants and tells the other voices what was actually heard.
// - During a pause (view.pause) unsolicited speech (nudges, director clips) waits; the human speaking ends the pause.
// - After End (room ending/ended) nothing new starts and queued clips are dropped (decision 5).
// - A session is blocked while its injected items or its tool batch (calls + output acks) are in flight.
// - v1.2: a cancel only ever names the active response (never "no active response"); the host's own barge-in is
//   cancelled by the realtime server (interrupt_response), the app only backs it up. A director steer or whisper that
//   lands before anyone heard the reply replaces it (pre-emption); a hold (room.hold) keeps the host's next reply
//   waiting for the steer, at most 5 s; a response absorbs the steer requests acked before it (no double speech).
// - B96: the human's turn is kept by TurnKeeper (turn.ts, handover.ts): it says when the turn is over (often before the
//   detector does), whether words mean to cut an agent, and whether anything was said at all. The app starts every reply.
import { api } from "../api";
import { directorAudio, duckClip, forgetVoice, micDb, routeDirectorAudio, voiceAudio } from "../audio";
import { applyClipGain, clipPauses, measureClip, wholeClip } from "../clip-level";
import { getIds, nameOf, participantConfig } from "../roster";
import { captionTurn, getState, setState, subscribe } from "../store";
import { revealed, type Pace } from "../caption-pace.ts";
import { showToast } from "../toast";
import { endPause } from "../view";
import { absorbedBy, askLeft, behindHost, callEffects, CANT_STEER, carriedSteer, hostPart, REST_MAX, restSteer, SCREEN_TOOLS, CONTROL_TOOLS, clipFates, coalesceClip, FILLER_STEER, FILLER_WORDS_CHARS, hostGuard, MUTED_TAIL_MS, OPENER_HOLD_MS, openerSettled, unheardFor, quietTurn, heardVoice, heldBack, mutedReplyOver, heldClips, holdMs, latestTurn, mayPlayClip, mayRespond, MUTED_STEER, owesAnswer, playedClip, preemptable, READBACK_STEER, roomOver, stallExcused, takeClip, tourRunning, type Outcome, type QueuedClip } from "./logic";
import * as liveCaptions from "./captions";
import { asksAnywhere, bargesIn, classifyTurn, HANDOVER, lineBetween, overtaken, pickUpAt, ECHO_GAP_MS, ECHO_WORDS, ECHO_WORDS_AFTER, mostlyEcho, saysSomething, shortEcho, stopCommand, VoiceLevel, wholeEcho } from "./handover";
import { believed, TurnKeeper, type HumanTurn, type Over } from "./turn";
import type { RtEvent, VoiceSession } from "./session";

export type ReqKind = "greet" | "nudge" | "reply" | "now" | "grant" | "tool" | "goodbye";
type Req = { n: number; session: string; kind: ReqKind; unsolicited: boolean; reason?: string; at: number; mute?: boolean; note?: string };

const FLOOR_TIMEOUT = 45000;
/** past FLOOR_TIMEOUT, how often a clip that still plays is looked at again */
const STUCK_MS = 10000;
let clipAt = 0; // how far the clip was at the last look
// A finished human turn that gets no response within this long is answered anyway (H2 dogfood #24).
const STALL_MS = 6000;
// The floor came back to the host with the human's turn still unanswered: it waits only this long for someone else.
const OWED_MS = 700; // the final transcript has landed by then, and with it a task for an agent they named
// Unprompted speech is capped: at most this many unsolicited responses per voice between two human turns, so a
// stack of nudges can never turn into a monologue while the human reads (H2 dogfood #25, #26).
const UNSOLICITED_PER_TURN = 1;
const unsolicitedSpoken = new Map<string, number>();
let stallTimer: ReturnType<typeof setTimeout> | undefined;
let lastResponseAt = 0;

export const sessions = new Map<string, VoiceSession>();
let queue: Req[] = [];
let reqN = 0;
let floor: { owner: string; timer?: ReturnType<typeof setTimeout> } | null = null;
/** when the human's last turn ended, so a gate that opens late still answers it (owesAnswer) */
let lastTurnEndAt = 0;
/** the same, of the last turn in which something was said, and when an answer to it was last heard or acted on (B81) */
let lastSaidAt = 0;
let answeredAt = 0;
/** when that answer began to be made: what reached the conversation later, it could not know (review of round 5, 6 and 8) */
let answerFrom = 0;
let talkingSince = 0;
// queued aloud lines: per speaker at most one waits (a newer one replaces it), and one queued past STALE_CLIP_MS is
// not played (v1.4, the 13:39 deck room: three hellos from one agent played back to back for 30 s)
let clips: QueuedClip[] = [];
// started: its audio actually began playing (the `playing` event), not just play() being asked
let clip: { id: string; url: string; text: string; at: number; who: string; started: boolean; born?: number; from?: number; src?: string; step?: boolean } | null = null;
// the director's hold (room.hold): until then the host's next reply waits for a steer
let holdUntil = 0;
let holdSince = 0;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
const holding = () => holdUntil > Date.now();
// v1.4: the director or an agent with its own voice holds the floor (hand_floor): the host makes no response at all
// (not even the continuation of the hand_floor call) until the human speaks to it by name and the server gives it back
let heldBy: string | null = null;
// the app's telemetry to the server (/api/rt, in order with the session's own events); set by index.ts
let report: (s: VoiceSession | null, ev: { type: string; [k: string]: unknown }) => void = () => {};
export const setReporter = (fn: typeof report) => (report = fn);
// clip fates go straight to the server, not through a session's batch: they must still land after teardown and after
// the lease moved to another tab (the server accepts a final fate of a clip it issued without the lease); set by index.ts
let clipSink: (ev: { type: string; [k: string]: unknown }, participant: string | undefined) => void = () => {};
export const setClipSink = (fn: typeof clipSink) => (clipSink = fn);
let beforeTool: (s: VoiceSession) => Promise<void> = async () => {};
export const setBeforeTool = (fn: typeof beforeTool) => (beforeTool = fn);
const toolCalls = new Set<string>();
// sessions whose unheard reply was just pre-empted: audio that still starts for it is cleared at once (the cancel stops
// generation, not what the server already put in the output buffer)
const preempting = new Map<string, number>();
// responses pre-empted before anyone heard them: their late transcript never becomes a caption (bounded)
const preemptedResp = new Set<string>();
export const wasPreempted = (responseId: string | undefined) => !!responseId && preemptedResp.has(responseId);
// response id -> the caption ids (output item ids) its transcript wrote, so a pre-emption removes even a finished one
const respItems = new Map<string, Set<string>>();
function noteItem(responseId: string | undefined, itemId: string | undefined) {
  if (!responseId || !itemId) return;
  const set = respItems.get(responseId) ?? respItems.set(responseId, new Set()).get(responseId)!;
  set.add(itemId);
  while (respItems.size > 50) respItems.delete(respItems.keys().next().value!);
}

const host = () => [...sessions.values()].find((s) => s.host) ?? null;
const multi = () => sessions.size > 1;
const systemItem = (text: string) => ({ type: "message", role: "system", content: [{ type: "input_text", text }] });

// B288 (17 Dec, Test 9, 20:28:50 to 20:28:53): the voice is being renewed whole (a fresh session, B277). Agent clips are
// not the voice's: they play on their own element, so a renewal keeps the one playing and the queue, and a clip that
// arrives while no host is registered yet plays all the same
let renewalKeeps = false;
export const keepingClips = () => renewalKeeps;
/** B288 review: clips that already had their fate here (played, cut, dropped). The room sends a step's line again when
 *  no word of it came within 3 s, and a fate can still be on its way (the reports go one after another): a line that
 *  was already over never plays twice. A deliberate repeat always has a new url. Bounded */
const overClips = new Set<string>();
function clipOver(id: string) {
  overClips.add(id);
  while (overClips.size > 200) overClips.delete(overClips.values().next().value!);
}
/** B288 review: the agent lines heard lately (their echo is told from his words), kept across a renewal */
export const playedLines = () => played.map((p) => p.text);

export function register(s: VoiceSession) {
  sessions.set(s.id, s);
  if (s.host) { startBeat(); renewalKeeps = false; }
  holdOpener(s); // B143: its first reply's opener is held too
}
/** `keepClips` (B288): a whole renewal of the voice. Agent clip playback is left alone: the clip playing plays on, the
 *  queued ones keep their place, and the director's stick for them is kept. Everything of the voice still goes. */
export function reset(o: { keepClips?: boolean } = {}) {
  const keep = !!o.keepClips;
  stopBeat(keep); // (review: a clip kept playing stays in the echo history)
  renewalKeeps = keep;
  // the clips' fates first, while the host's id is still known: the one playing was cut (or never started), the
  // queued ones never play. Without this the record keeps lines nobody heard (a handover, a pause, a lost connection).
  // The floor goes first, so stopping the clip hands nothing back to a host that is closing.
  if (!keep || floor?.owner !== "director") {
    if (floor?.timer) clearTimeout(floor.timer);
    floor = null;
  }
  if (!keep) {
    stopClip("cut");
    heldOnce.clear(); // (S21 B298)
    dropClips();
  }
  for (const s of sessions.values()) s.close();
  sessions.clear();
  queue = [];
  askedKind = respKind = null;
  replyTo = null;
  cutUnheard = null; // S24 B319
  retried.clear();
  resolved.clear(); // S24 review 8
  respTurn = null;
  carried = null;
  hostHeardFor = "";
  owedReadBack = null;
  quiet = null;
  rest = null;
  restMuted = null;
  spokeFor = "";
  earlyTail = Promise.resolve();
  duckFor = null;
  if (!keep) {
    clearTimeout(fadeTimer);
    directorAudio.pause(); // review: teardown stops a clip now (stopClip's fade would be cancelled just above)
    duckClip(1);
  } else if (clip) {
    resumeHeld(); // (S21 review P2) a hold's turn is gone with the voice: the line goes on
    duckClip(1); // B288 review: the turn that ducked it is gone with the voice, and nothing else would lift it
    duckClipId = null;
  }
  hostAsked = false;
  openerHeld.clear();
  routedAway.clear();
  mutedDrainAt = 0;
  clearTimeout(drainTimer);
  mutedResp = audioResp = "";
  holdUntil = 0;
  clearTimeout(holdTimer);
  lastSaidAt = answeredAt = answerFrom = 0; // a new connection reads the last turns itself (resumeContext)
  stoppedTurns.clear();
  lastBegun = "";
  releaseStop(false);
  redoTurn = -1; // a new connection's first reply is guarded too (B124: the muted line came right after a join)
  metaDraining = null;
  fillerCut.clear();
  fillerUnmute();
  fillerThinking = null;
  preempting.clear();
  heldBy = null; // the gate belongs to the server's floor: a host that opens later reconciles it (syncFloor)
  hostAudioFrom = 0;
  if (!keep) overClips.clear(); // a fresh connection starts with no history (a renewal keeps it)
  sync();
}

/** Ask for a response on a session. Nudges collapse; `now`/`tool`/`goodbye` jump the queue. */
export function request(session: string, kind: ReqKind, opts: { unsolicited?: boolean; reason?: string; mute?: boolean; note?: string } = {}) {
  if (!sessions.has(session)) return;
  if (sessions.get(session)!.thin) return pump(); // v1.8 thin host: it never makes a response (the server decides)
  // one pending request of a kind per voice: a second nudge, grant or `now` adds nothing the first one does not
  if ((kind === "nudge" || kind === "reply" || kind === "grant" || kind === "now") && queue.some((r) => r.session === session && r.kind === kind)) return pump();
  const r: Req = { n: ++reqN, session, kind, unsolicited: opts.unsolicited ?? kind === "nudge", reason: opts.reason, at: Date.now(), ...(opts.mute ? { mute: true } : {}), ...(opts.note ? { note: opts.note } : {}) };
  if (kind === "now" || kind === "tool" || kind === "goodbye") queue.unshift(r);
  else queue.push(r);
  pump();
}

function anyoneSpeaking() {
  if (clip) return true;
  for (const s of sessions.values()) if (s.responding || s.playing) return true;
  return false;
}

const gate = () => ({ room: getState().room, paused: !!getState().view.pause, held: !!getState().held });
const overBudget = (r: Req) => r.unsolicited && (unsolicitedSpoken.get(r.session) ?? 0) >= UNSOLICITED_PER_TURN;
const eligible = (r: Req) => !(Date.now() < factsBy && r.kind !== "goodbye" && r.session === host()?.id) && !(heldBy && r.session === host()?.id) && !overBudget(r) && !heldBack(r.kind, r.session === host()?.id, holding()) && mayRespond(r.kind, r.unsolicited, sessions.get(r.session), gate());

// The floor just changed hands, or let the host in: what the host is told of the room is being fetched, and a reply made
// without it would obey the old facts ("Claude holds the floor: stay silent"). It waits for them, at most FACTS_MS; a
// reply that follows no such change waits for nothing.
let factsBy = 0;
let factsTimer: ReturnType<typeof setTimeout> | undefined;
let factsLate: () => void = () => {}; // the limit came first: index.ts puts the floor right in the note, from what it knows
export const setFactsLate = (fn: typeof factsLate) => (factsLate = fn);
export const FACTS_MS = 400;
export function awaitFacts() {
  factsBy = Date.now() + FACTS_MS;
  clearTimeout(factsTimer);
  factsTimer = setTimeout(() => {
    factsLate();
    factsLanded();
  }, FACTS_MS);
}
/** Only for facts asked for after the change (index.ts): an older answer still says who had the floor before. */
export function factsLanded() {
  clearTimeout(factsTimer);
  if (!factsBy) return;
  factsBy = 0;
  pump();
}

export function pump() {
  const st = getState();
  // a turn that just closed is being judged: nothing jumps in ahead of its answer, and nothing speaks over a thought
  if (st.humanTalking || anyoneSpeaking() || (keeper.turn && !keeper.turn.thin)) return sync();
  // B124: his captions said only "stop": nothing plays until its final says whether it was one
  if (stopPending) return sync();
  // an answer waiting for its facts keeps its place: no line of an agent slips in ahead of it
  if (Date.now() < factsBy && !heldBy && queue.some((r) => r.session === host()?.id && !r.unsolicited)) return sync();
  // director clips wait for a free floor and the room's leave, but come before unsolicited voice nudges
  const first = queue.find(eligible);
  // (B288: a renewal keeps agent clips playing: no host is registered for a moment, and the line goes all the same)
  if (clips.length && (host() || renewalKeeps) && (!first || first.unsolicited) && mayPlayClip(gate())) return playClip(); // no call here, no sound
  if (!first) return sync();
  // B163 review (P1): a muted line still plays out here (MUTED_TAIL_MS after its stop): the host's next reply is not
  // created until it has, so it is never muted itself
  const drain = first.session === host()?.id ? drainLeft() : 0;
  if (drain > 0) {
    clearTimeout(drainTimer);
    drainTimer = setTimeout(pump, drain);
    return sync();
  }
  if (first.note) {
    // B172 review: a request's private note goes in only when it is the one to be made (a new turn may drop it before):
    // the session waits for its ack, then this request is made
    const note = first.note;
    first.note = undefined;
    void sessions.get(first.session)?.inject(`note:${first.n}`, systemItem(note)).then(() => pump());
    return sync();
  }
  queue = queue.filter((r) => r !== first);
  pickingUp = first.reason === "pickup";
  askedKind = first.kind; // B213: what the reply about to be made is (a greeting that only changes the screen says more)
  askedUnsolicited = first.unsolicited; // B277 review: an unsolicited reply cut by a renewal is not owed
  const s = sessions.get(first.session)!;
  restMuted = first.mute ? s.id : null; // B172 review: the mute is this request's, taken by the response it creates
  if (first.unsolicited) unsolicitedSpoken.set(s.id, (unsolicitedSpoken.get(s.id) ?? 0) + 1);
  takeFloor(s.id);
  s.responding = true; // optimistic; response.created confirms
  s.createResponse();
  sync();
}

function takeFloor(owner: string) {
  if (floor?.timer) clearTimeout(floor.timer);
  floor = { owner, timer: setTimeout(() => floorTimeout(owner), FLOOR_TIMEOUT) };
  const h = host();
  if (h && owner !== h.id) h.setAutoResponse(false);
}

function release(owner: string) {
  if (floor?.owner !== owner) return;
  if (floor.timer) clearTimeout(floor.timer);
  floor = null;
  if (!holding() && !heldBy) host()?.setAutoResponse(true);
  // what the human said over a clip that played on is answered now that it is over
  if (owner !== host()?.id && !heldBy) owedSoon();
  sync();
  setTimeout(pump, 0);
}

function floorTimeout(owner: string) {
  // a spoken line may run a minute (about 150 words, B58): it is cut only when its sound has really stopped moving
  if (owner === "director" && clip && ((!directorAudio.paused && !directorAudio.ended && directorAudio.currentTime > clipAt + 0.5) || heldNow())) {
    clipAt = directorAudio.currentTime;
    floor = { owner, timer: setTimeout(() => floorTimeout(owner), STUCK_MS) };
    return;
  }
  const s = sessions.get(owner);
  if (s) {
    s.cancelResponse();
    if (s.playing) s.send({ type: "output_audio_buffer.clear" });
    if (s.host) creditHost();
    s.responding = s.playing = false;
  }
  if (owner === "director") stopClip("cut");
  console.warn("floor timeout, back to the host", owner);
  release(owner);
}

/** Stop everything that is speaking. `speech` = the human barged in; `stop` = the dock's Stop button. `unheard`: the
 *  realtime server did not hear them start (wentOn), so it cancels nothing by itself. */
export function interrupt(why: "speech" | "stop", unheard = false) {
  if (why === "stop") {
    stopGen += 1;
    clearTimeout(stallTimer);
    dropPickUp();
    dropCarried(); // B220 review: Stop means none of it, the host's carried part included
    cutUnheard = null; // S24 review 9: Stop means no retry of a cut reply either (retryEmpty rechecks stopGen)
  }
  queue = why === "stop" ? [] : queue.filter((r) => r.kind !== "grant");
  duckFor = null; // B173: cut now (its volume comes back once its audio is cleared)
  for (const s of sessions.values()) {
    if (!s.responding && !s.playing && !s.resp.busy) continue;
    const heard = s.transcript.trim();
    // S24 B319: the host's reply to him, cut by his sound before a word of it was heard (nothing playing, nothing said):
    // if the sound turns out to be no words, it is made again (retryCut)
    const cutKind = askedKind ?? respKind; // (not created yet: the request being made)
    if (why === "speech" && s.host && !s.thin && !s.playing && !heard && cutKind && cutKind !== "nudge" && cutKind !== "greet" && cutKind !== "goodbye" && !askedUnsolicited && fillerMuted !== s.id && !pickingUp)
      cutUnheard = { kind: cutKind === "tool" ? "tool" : "now", turn: lastSaidAt };
    if (why === "speech" && s.host && serverInterrupts(s) && s.resp.active && !unheard) backUpCancel(s);
    else s.cancelResponse();
    if (s.playing) s.send({ type: "output_audio_buffer.clear" });
    s.interrupted = true;
    if (heard && multi()) broadcast(s.id, `[${nameOf(s.id)} was cut off after saying] ${heard}`, `cut:${s.id}:${heard.length}:${Date.now()}`);
  }
  if (clip) stopClip("cut");
  if (why === "stop") dropClips();
  if (getState().view.pause && why === "speech") endPause("the human spoke");
  sync();
}

/** B124: the human's turn, by its final transcript, is only a stop (handover.ts stopCommand): everything speaking stops
 *  and every queued line is dropped, as the dock's Stop does, and nobody answers it. The server does its part from the
 *  same transcript (floor.mjs: its waiting lines and holding lines, no task). Once per turn. */
const stoppedTurns = new Set<string>();
let lastBegun = ""; // the last turn whose speech began (its provider id)
// B124: a turn whose captions said only "stop" and whose final is not in: the queue waits for it (at most STOP_WAIT_MS,
// then its caption words decide, as when its transcription fails)
let stopPending: string | null = null;
let stopTimer: ReturnType<typeof setTimeout> | undefined;
const STOP_WAIT_MS = 4000;
function holdForStop(id: string) {
  stopPending = id;
  clearTimeout(stopTimer);
  stopTimer = setTimeout(() => transcriptFailed(id), STOP_WAIT_MS);
}
function releaseStop(go = true) {
  stopPending = null;
  clearTimeout(stopTimer);
  if (go) setTimeout(pump, 0);
}
/** The provider could not transcribe a turn (or its final never came): a pending stop is decided on its captions. */
export function transcriptFailed(itemId: string | undefined) {
  if (!itemId || stopPending !== itemId) return;
  const words = heardWords.get(itemId) || "";
  if (stopCommand(words, agentNames()) && itemId === lastBegun) spokenStop(itemId);
  else { releaseStop(); if (words) lateWords(itemId, words); }
}
// B124 review: speech stopped by a spoken stop stays stopped: work begun before it (a tool batch, a muted filler's redo)
// asks for no new reply when it lands
let stopGen = 0;
function spokenStop(turnId: string) {
  if (stopPending === turnId) releaseStop(false);
  if (stoppedTurns.has(turnId)) return;
  stoppedTurns.add(turnId);
  if (stoppedTurns.size > 50) stoppedTurns.delete(stoppedTurns.values().next().value!);
  if (keeper.turn?.id === turnId) keeper.turn.cut = true;
  unsettled.delete(turnId);
  lost = lostVoice = null;
  interrupt("stop");
  answeredAt = lastSaidAt = Date.now(); // nothing is owed for it: no stall asks the host to answer it
  onStopCb?.(); // index.ts: no first audio is coming, the orb stops thinking
  report(host(), { type: "conn.turn", event_id: `stop_${turnId}`, item_id: turnId, verdict: "stop" });
}
let onStopCb: (() => void) | null = null;
/** index.ts: a stop was consumed, nothing will answer it */
export const onSpokenStop = (cb: () => void) => { onStopCb = cb; };

/** The host's VAD start already made the realtime server cancel its response (interrupt_response): cancelling it again
 *  is what produced "Cancellation failed: no active response found" on most barge-ins (dogfood #2). Back it up only
 *  if that response is somehow still going a moment later. */
const serverInterrupts = (s: VoiceSession) => s.turnDetection !== null && (s.turnDetection as { interrupt_response?: boolean } | undefined)?.interrupt_response !== false;
const BACKUP_CANCEL_MS = 600;
/* B173: the human's sound over the host's voice, while it is not words yet: the turn it is, the host's volume meanwhile.
 * B223: the same for an agent's clip (the director, Alpha, Codex, Neon): one duck, one set of thresholds (turn.ts), so an
 * agent stops as Conn does (17 Dec, Test 4: Claude's clip played on at full volume 2.1 s over the human, Conn ducked in 80 ms) */
let duckFor: string | null = null;
/** what is ducked for that turn: the host's voice or the clip playing (that clip, and whose it is) */
let duckOn: "voice" | "clip" = "voice";
let duckClipId: string | null = null;
let duckWho: string | undefined;
/** review of B223: the ducked clip ended or was stopped by something else (a tour moved on, the room ended): its duck is
 *  over with it, so his speech end lifts nothing (a fading clip would come back up) */
function retireClipDuck(id: string) {
  if (duckFor && duckOn === "clip" && duckClipId === id) { duckFor = null; duckClipId = null; }
  if (heldClip === id) { settleHeld(); heldClip = null; } // (S21 B298: a held clip that ended or was stopped is no longer held)
}
/** about -12 dB: out of his way, still heard going on, so a line that was not meant to stop never seems cut */
export const DUCK_GAIN = 0.25;
/** B223: a clip cut while it is heard faded to nothing over 120 ms. B235 (17 Dec, Test 5): Conn's voice is cleared at
 *  once and the agents now stop alike: an instant clear (0), the element paused in the same breath */
export const CUT_FADE_MS = 0;
/** B223: a ducked clip whose sound was no speech comes back up over this long */
const UNDUCK_S = 0.08;
let fadeTimer: ReturnType<typeof setTimeout> | undefined;
function unduck(s: VoiceSession) {
  const el = voiceAudio(s.id);
  if (el.volume !== 1) el.volume = 1;
}
/** His sound turned out to be no speech (so far): what was ducked for it is heard in full again (B173, B223). */
function liftDuck(s: VoiceSession | null | undefined) {
  if (duckOn === "clip") { duckClip(1, UNDUCK_S); resumeHeld(); }
  else if (s) unduck(s);
}
/** S21 B298: the clip held, silent where it stood, while his voice went on (once per clip) */
let heldClip: string | null = null;
const heldOnce = new Set<string>();
let heldSince = 0;
function holdClip(s: VoiceSession | null | undefined, t: HumanTurn) {
  if (!clip?.started || duckOn !== "clip" || duckClipId !== clip.id || heldClip || heldOnce.has(clip.id)) return;
  heldClip = clip.id; heldSince = Date.now();
  heldOnce.add(clip.id); if (heldOnce.size > 50) heldOnce.delete(heldOnce.values().next().value!);
  directorAudio.pause();
  report(s ?? null, { type: "conn.duck", event_id: `duck_hold_${t.id}`, item_id: t.id, state: "hold", who: clip.who, after_ms: Math.round(performance.now() - t.startedAt), run_ms: Math.round(t.maxRun ?? 0) });
}
/** (S21 review P1) the time a clip stood held is not time heard: its clock moves on by it, so every heard_ms after
 *  (its cut, its end) counts only what played */
function settleHeld() {
  if (!heldClip || !heldSince) return;
  if (clip?.id === heldClip) clip.at += Date.now() - heldSince;
  heldSince = 0;
}
/** a held clip goes on from where it stood (his sound was no speech, so far) */
function resumeHeld() {
  if (!heldClip) return;
  settleHeld();
  const id = heldClip; heldClip = null;
  // (S21 review P3) a play the browser refuses ends the line as a failed play does (identity-checked), never a silent hang
  if (clip?.id === id) directorAudio.play().catch(() => { if (clip?.id === id) (directorAudio.onerror as ((e: Event) => void) | null)?.(new Event("error")); });
}
/** (S21 review P2) the floor watchdog: a clip held on purpose is not stuck */
const heldNow = () => !!clip && heldClip === clip.id;
/** B223: his first sound over an agent's clip ducks it at once; the turn keeper cuts it by words, a stop, or a voice that
 *  goes on (the host's thresholds), and a sound with no words lets it finish at full volume. */
function duckClipOver(s: VoiceSession, turnId: string, over: Over): Over {
  duckFor = turnId;
  duckOn = "clip";
  duckClipId = clip?.id ?? null;
  duckWho = clip?.who;
  duckClip(DUCK_GAIN);
  report(s, { type: "conn.duck", event_id: `duck_on_${turnId}`, item_id: turnId, state: "on", who: duckWho });
  return { ...over, ducked: true };
}
function backUpCancel(s: VoiceSession) {
  const id = s.resp.active?.id;
  setTimeout(() => {
    if (sessions.get(s.id) === s && id && s.resp.active?.id === id && !s.resp.active.cancelled) s.cancelResponse();
  }, BACKUP_CANCEL_MS);
}

/* ------------------------------------------------------------------ director steers: pre-empt, hold, absorb */

/** A reply nobody has heard yet (no audio, no tool call, under 2.5 s old) is replaced so it can use what just landed.
 *  B143: on a turn that is not the host's (quietNow) it is only stopped, never asked again, unless `force` (a director
 *  steer that asks for a reply now). */
function preempt(s: VoiceSession, why: string, inject?: string, force = false): boolean {
  // s.playing: audio from an earlier response is still draining, and this one may follow straight on in the same buffer
  if (roomOver(getState().room) || s.playing || clip) return false;
  // our create is still on its way: the pre-emption applies the moment the response exists
  if (!s.resp.active && s.resp.defer(why, Date.now())) return false;
  if (!preemptable(s.resp.active, Date.now())) return false;
  const id = s.resp.active!.id;
  preemptedResp.add(id);
  if (preemptedResp.size > 200) preemptedResp.delete(preemptedResp.values().next().value!);
  report(s, { type: "conn.preempt", event_id: `pre_${id}`, response_id: id, why, inject });
  s.interrupted = true; // its few words were never heard: nobody is told it said them
  s.cancelResponse();
  preempting.set(s.id, Date.now());
  // its caption, if a word showed, goes: unfinished, or finished already (its transcript can complete before any audio)
  const items = respItems.get(id);
  setState((st) => ({ turns: st.turns.filter((t) => !(t.who === s.id && (!t.done || items?.has(t.id)))) }));
  if (force || !quietNow()) request(s.id, "now", { unsolicited: false, reason: "preempt" });
  return true;
}

/* ------------------------------------------------------------------ B14: the filler guard */

// The host's reply opened with an announcement ("Okay, let me think through how to..."): it is muted at once, and goes on
// being made, because a tool call often follows ("Sure, I'll bring that", then the list opens). B81, 11 Dec: the guard
// cancelled it there, and the human's request went with it. Once it is done: a tool call runs and its continuation is
// heard; a reply of words alone is asked again with a private note. Once per human turn. docs/specs/b14-host-filler.md
// B165: the turn's one retry is spent once fillerDone asks for a redo; from then on every reply of that turn is "used"
// (it plays). A mute that asked for no redo (its reply called a tool) spends nothing, so the tool's continuation is
// guarded in full: "Okay, I'll send them each a quick prompt" before an ask_agent is muted too (16 Dec 14:11:13)
let redoTurn = -1;
const fillerCut = new Map<string, string>(); // session id -> the response it muted
let fillerMuted: string | null = null;
type MuteWhy = "filler" | "readback" | "muted" | "meta" | "others" | "ack" | "cant" | "rest";
// B143: a reply muted as a bare acknowledgement ("Understood.") that went on to say more in another output item: that
// part was the answer, so it is asked again (as a filler is), never dropped
let ackFollowed = false;
let fillerWhy: MuteWhy = "filler"; // B82, B115: a reply that restated the turn is muted the same way; B124: one that says he is muted when he is not; B132: one about its own silence or role, never asked again
// the turn the next reply answers (kept when it is judged: keeper.turn is cleared by then), its words updated when its
// final transcript lands; and an outcome read-back the room asked for, which may say his words again
let replyTo: { id: string; words: string; final?: boolean; ask?: boolean } | null = null; // final: words from the final transcript (B217); ask: the turn keeper heard a clear ask (S24 B319)
/** B220: the host's part of a turn that went to another agent first ("Claude, did you get that? ... Conn, tell me about
 *  yourself"): asked for once the floor is the host's again, unless he has spoken since or the host was heard */
let carried: { turn: string; part: string; at: number } | null = null;
/** B220: a carried part older than this is not asked for any more (the talk has moved on) */
export const CARRIED_MAX_MS = 90_000;
/** the turn the host was last heard answering (review: a late routing verdict never carries what it already said) */
let hostHeardFor = "";
/** B220: the host's part of turn `id`, from these words (the final ones replace the captions'): kept, or cleared */
function carry(h: VoiceSession, id: string, words: string) {
  if (hostHeardFor === id) return;
  const others = routable(h).flat();
  const part = words ? hostPart(words, hostNames(h), others.length ? others : agentNames(h.id)) : null;
  if (part) carried = { turn: id, part, at: carried?.turn === id ? carried.at : Date.now() };
  else if (carried?.turn === id) carried = null;
}
/** B220 review: Stop, a spoken stop, a typed turn or a newer spoken one: a carried part, kept or already asked for, goes */
function dropCarried() {
  carried = null;
  queue = queue.filter((r) => r.reason !== "carried");
}
/** the floor is the host's again: its carried part, if any, is asked for (true: a request was made). The part becomes
 *  the ask being answered, so a screen change in it is not the whole answer while words or more changes are owed */
function askCarried(h: VoiceSession): boolean {
  const c = carried;
  carried = null;
  if (!c || Date.now() - c.at > CARRIED_MAX_MS || replyTo?.id !== c.turn || stoppedTurns.has(c.turn)) return false;
  report(h, { type: "conn.carried", event_id: `carried_${c.turn}`, item_id: c.turn, said: c.part.slice(0, 120) });
  replyTo = { id: c.turn, words: c.part, final: true };
  if (quiet?.id === c.turn) quiet = null;
  rest = null;
  request(h.id, "now", { unsolicited: false, reason: "carried", note: carriedSteer(nameOf(getIds().human), c.part) });
  return true;
}
let owedReadBack: string | null = null;
/** The room asked the host to read an outcome back (close_item's result, an [OUTCOME] note): not a read-back to mute. */
export function expectReadBack(text: string | null) {
  if (text) owedReadBack = text;
}
let fillerMuteTimer: ReturnType<typeof setTimeout> | undefined;
/** B143 review: when the muted voice's audio last stopped or was cleared at the server, and how long what was already
 *  sent may still play here */
let mutedDrainAt = 0;
let drainTimer: ReturnType<typeof setTimeout> | undefined;
let mutedResp = ""; // the response the last mute silenced
let audioResp = ""; // the host response whose audio started last
/** ms until a muted line's audio has played out here (0: none muted, or not stopped at the server yet) */
const drainLeft = () => (fillerMuted && mutedDrainAt ? Math.max(0, mutedDrainAt + LOCAL_DRAIN_MS - Date.now()) : 0);
// B163: was 350 ms, less than what the held buffer still queues (436 ms measured): the end of the muted line was heard
const LOCAL_DRAIN_MS = MUTED_TAIL_MS;
const FILLER_MUTE_MAX_MS = 4000; // never longer: a redo that does not come must not leave the host silent
// B118: the voice whose muted reply holds the orb on "thinking", until it is heard or nothing more is coming
let fillerThinking: string | null = null;
let onHeardCb: ((s: VoiceSession) => void) | null = null;
/** index.ts: audio the human hears has begun (its first-audio time, the end of thinking) */
export const onHeard = (cb: (s: VoiceSession) => void) => { onHeardCb = cb; };
function thinkingDone(id: string) {
  if (fillerThinking !== id) return;
  fillerThinking = null;
  setState({ thinking: false });
}
/** `replying`: the next response for this voice is being made (the redo, the tool's continuation) */
function fillerUnmute(replying = false) {
  clearTimeout(fillerMuteTimer);
  // B143 review: the server's stop or clear says nothing of what the jitter buffer here still holds (the opener hold
  // keeps up to about 320 ms of it, scripts/hold-probe.mjs): the mute stays until that has played out, unheard
  const wait = fillerMuted ? mutedDrainAt + LOCAL_DRAIN_MS - Date.now() : 0;
  if (wait > 0) {
    // B163 review (P1): when the wait ends, "replying" is what is true then: a reply that was made and ended meanwhile
    // settles thinking
    const id0 = fillerMuted;
    fillerMuteTimer = setTimeout(() => fillerUnmute(replying && !!(id0 && sessions.get(id0)?.resp.busy)), wait);
    return;
  }
  const id = fillerMuted;
  if (id) voiceAudio(id).muted = false;
  fillerMuted = null;
  const s = id ? sessions.get(id) : undefined;
  if (s?.playing) {
    // audio still playing when the mute lifts is heard from now on: its first audio, as if it had just started
    if (s.host && hostLine) hostLine.audible = true; // B263: from now on it can come back as an echo
    fillerThinking = null;
    onHeardCb?.(s);
  } else if (s && mutedReplyOver({ replying, responding: s.responding, tools: s.toolBatches })) thinkingDone(s.id);
  else if (replying) fillerThinking = null; // that reply's own end or audio settles it
  sync();
}
/** B118: false while this voice's reply is a muted filler (its audio, if any, plays unheard). */
export const heard = (id: string) => fillerMuted !== id;
let fillerGen = 0;
function muteFiller(s: VoiceSession, why: MuteWhy = "filler") {
  const r = s.resp.active!;
  fillerGen = stopGen;
  fillerWhy = why;
  ackFollowed = false;
  voiceAudio(s.id).muted = true; // its text and its first audio arrive together: muted before the ear gets it
  forgetVoice(s.id);
  fillerMuted = s.id;
  mutedResp = r.id;
  fillerThinking = s.id;
  clearTimeout(fillerMuteTimer);
  fillerMuteTimer = setTimeout(fillerUnmute, FILLER_MUTE_MAX_MS);
  preemptedResp.add(r.id);
  report(s, { type: "conn.preempt", event_id: `pre_${r.id}`, response_id: r.id, why, said: s.transcript.slice(0, 120) });
  s.interrupted = true; // nobody heard it: nobody is told it was said
  fillerCut.set(s.id, r.id);
  const items = respItems.get(r.id);
  // B118: its first syllable may have started already and shown the host speaking: the answer is still to come
  setState((st) => ({ thinking: true, turns: st.turns.filter((t) => !(t.who === s.id && (!t.done || items?.has(t.id)))) }));
  sync();
}
/* B132 review (P1): a muted meta reply has no redo, so nothing else unmutes it. Its audio may still be playing when it
   is done (the clear is asked for, not yet acknowledged): the voice stays muted until its buffer has stopped or been
   cleared, so not a syllable of it is heard and it never shows as speaking. */
let metaDraining: string | null = null;
const META_DRAIN_MS = 1500; // the clear is asked for again this often while its audio still plays
function metaDrain(s: VoiceSession) {
  clearTimeout(fillerMuteTimer);
  if (!s.playing) { metaDraining = null; return fillerUnmute(); }
  metaDraining = s.id;
  const again = () => {
    if (metaDraining !== s.id) return;
    if (!s.playing) { metaDraining = null; fillerUnmute(); return; }
    s.send({ type: "output_audio_buffer.clear" });
    fillerMuteTimer = setTimeout(again, META_DRAIN_MS);
  };
  fillerMuteTimer = setTimeout(again, META_DRAIN_MS);
}
/** Its audio has stopped or been cleared: a draining meta reply is over, and the voice may be heard again. */
function metaDrained(s: VoiceSession) {
  if (metaDraining !== s.id) return;
  metaDraining = null;
  if (fillerMuted === s.id) fillerUnmute();
}
/** B165: this reply is the turn's guarded redo (once per human turn, so the guard can never loop) */
const redoUsed = () => redoTurn === lastTurnEndAt;
/** The muted reply is done: what it called runs, else the human is answered again, this time without the announcement. */
function fillerDone(s: VoiceSession, calls: number) {
  fillerCut.delete(s.id);
  if (s.playing) s.send({ type: "output_audio_buffer.clear" });
  // B132: a line about itself meant to say nothing; B143: so does any reply to a turn that is not the host's
  const meta = fillerWhy === "meta" || fillerWhy === "others" || fillerWhy === "rest" || (fillerWhy === "ack" && !ackFollowed) || quietNow();
  report(s, { type: "conn.filler", event_id: `filler_${Date.now()}`, outcome: calls ? "tool" : getState().humanTalking ? "human" : meta ? "meta" : "again" });
  if (calls || getState().humanTalking) return; // the next response (the tool's continuation, the next turn's) unmutes
  if (meta) return metaDrain(s); // B132: it meant to say nothing, so nothing is said: no redo
  if (fillerGen !== stopGen) return fillerUnmute(); // he said stop since: no redo
  clearTimeout(fillerMuteTimer);
  fillerMuteTimer = setTimeout(fillerUnmute, FILLER_MUTE_MAX_MS);
  redoTurn = lastTurnEndAt; // B165: this turn's one retry is spent
  void s.inject(`filler:${lastTurnEndAt}:${reqN}`, systemItem(fillerWhy === "readback" ? READBACK_STEER : fillerWhy === "muted" ? MUTED_STEER : fillerWhy === "cant" ? CANT_STEER : FILLER_STEER));
  request(s.id, "now", { unsolicited: false, reason: "preempt" });
}

/* ------------------------------------------------------------------ B143: turns that are not the host's, the opener hold */

// A turn that names another agent and not the host, or only praises or thanks, gets no host reply at all: none is asked
// for, the stall watch and a floor coming back do not ask for one, and a reply already being made that nobody has heard
// is stopped and never asked again. The room routes the turn (server/realtime.mjs); the server may also say a turn was
// not the host's ("Sam was talking to Claude", notYours). logic.ts quietTurn.
let quiet: { id: string; at: number; why: string; answeredAt: number; answerFrom: number } | null = null;
/** turns the server routed (not_yours, by turn id) before the app judged them: no reply is asked when they are */
const routedAway = new Set<string>();
/** B157 review (P3): a room with a director to hand "I can't" to (a human-and-voice room has none) */
const hasDirector = () => !!getIds().director;
/** the human's latest turn is not the host's to answer */
const quietNow = () => !!quiet && quiet.at >= lastSaidAt;
/** the host's last heard line asked something: a bare "yeah" may answer it */
let hostAsked = false;
function hostNames(h: VoiceSession): string[] {
  return [nameOf(h.id), ...((participantConfig(getState().config, h.id).aliases as string[] | undefined) ?? [])];
}
/** B143 review: the agents a turn may be routed to by the room, one name list each: an agent (not another voice) that
 *  can hold the floor (the director, or one with its own voice). A turn naming another kind of participant, or two of
 *  them, stays the host's to answer or coordinate. */
function routable(h: VoiceSession): string[][] {
  const cfg = getState().config;
  const director = getIds().director;
  return ((Array.isArray(cfg.participants) ? cfg.participants : []) as { id?: string; kind?: string; name?: string; aliases?: string[]; voice?: unknown; mode?: string }[])
    .filter((p) => p.id && p.id !== getIds().human && p.id !== h.id && (p.kind === undefined || p.kind === "agent") && (p.id === director || p.mode === "director" || !!p.voice))
    .map((p) => [p.name ?? "", ...(p.aliases ?? [])].filter(Boolean));
}
function quietWhy(h: VoiceSession, words: string): "others" | "ack" | null {
  return words ? quietTurn(words, { host: hostNames(h), others: routable(h), all: agentNames(h.id), asked: hostAsked }) : null;
}
/** Silence is this turn's answer: nothing more is asked for it. */
function quietTurnNow(h: VoiceSession, id: string, why: string, said: string) {
  quiet = { id, at: lastSaidAt, why, answeredAt, answerFrom };
  if (why === "others" || why === "server") carry(h, id, replyTo?.id === id ? replyTo.words || said : said); // B220
  answeredAt = answerFrom = Date.now();
  clearTimeout(stallTimer);
  onStopCb?.(); // index.ts: no first audio is coming for it, the orb stops thinking (B143 review)
  queue = queue.filter((r) => !(r.session === h.id && !r.unsolicited && (r.kind === "reply" || r.kind === "now") && r.reason !== "steer"));
  report(h, { type: "conn.quiet", event_id: `quiet_${id}_${why}`, item_id: id, why, said: said.slice(0, 120) });
}
/** The host's reply being made for that turn is stopped, if nobody has heard it yet (its audio still held, or none). */
function quietReply(h: VoiceSession) {
  const r = h.resp.active;
  if (!r) {
    if (h.resp.pending) h.cancelResponse(); // cancelled the moment it exists
    return;
  }
  if (r.cancelled || r.tool || fillerCut.get(h.id) === r.id || roomOver(getState().room)) return;
  if (r.audio ? Date.now() - (r.audioAt ?? 0) > unheardFor(holdTook(h)) : h.playing) return; // heard already (B163: or maybe heard): never cut what he hears
  muteFiller(h, "others");
  h.cancelResponse();
}
/** The final transcript of the turn being answered: it may name another agent after all, or not. */
function finalQuiet(id: string, text: string) {
  const h = host();
  if (!h || h.thin || replyTo?.id !== id) return;
  const why = quietWhy(h, text);
  if (why && quiet?.id !== id) {
    quietTurnNow(h, id, why, text);
    quietReply(h);
  } else if (quiet?.id === id && (why || quiet.why === "server")) {
    carry(h, id, text); // B220 review: the final words say whether the host has a part, not the captions'
  } else if (!why && quiet?.id === id && quiet.why !== "server") {
    // the captions heard another agent's name or praise only; the final words are the host's after all: it owes them
    // an answer again, now or when its gate opens (B143 review)
    ({ answeredAt, answerFrom } = quiet);
    quiet = null;
    if (carried?.turn === id) carried = null; // the whole turn is the host's now
    if (h.autoResponse) request(h.id, "reply", { unsolicited: false, reason: "late words" });
    else if (holding()) request(h.id, "reply", { unsolicited: false, reason: "held" });
  }
}
/** SSE floor `not_yours`: the server routed the human's last turn to an agent ("Sam was talking to Claude"). */
export function notYours(why: string, item?: string) {
  const h = host();
  if (!h || h.thin) return;
  if (item) {
    // B143 review: the decision is that turn's only. Not judged yet (the patience wait, the final transcript awaited):
    // its verdict asks for nothing. Being answered: its unheard reply stops. An older turn: nothing changes now.
    if (keeper.turn?.id === item || (unsettled.has(item) && replyTo?.id !== item)) {
      routedAway.add(item);
      if (routedAway.size > 20) routedAway.delete(routedAway.values().next().value!);
      return;
    }
    if (replyTo?.id !== item) return;
    if (quiet?.id !== item) quietTurnNow(h, item, "server", why);
    return quietReply(h);
  }
  if (getState().humanTalking) return;
  if (!quietNow()) quietTurnNow(h, replyTo?.id ?? `srv_${lastSaidAt}`, "server", why);
  quietReply(h);
}

// The opener hold: the host's audio waits in the jitter buffer while it is idle, and is let go once its opener has passed
// the guards (openerSettled) or the reply is done. Measured by scripts/hold-probe.mjs.
const openerHeld = new Set<string>();
/** B163 review: the hold was asked for and the receiver took it (session.ts hold: false where jitterBufferTarget is
 *  missing or refused); only then does the reply's first sound come late enough for the held grace */
const holdTook = (s: VoiceSession) => openerHeld.has(s.id) && !!s.holdApplied;
function holdOpener(s: VoiceSession) {
  if (!s.host || s.thin || openerHeld.has(s.id)) return;
  openerHeld.add(s.id);
  s.hold?.(OPENER_HOLD_MS);
}
function letOpenerGo(s: VoiceSession, why: "settled" | "done") {
  if (!openerHeld.delete(s.id)) return;
  s.hold?.(null);
  const r = s.resp.active;
  report(s, { type: "conn.opener", event_id: `opener_${r?.id ?? Date.now()}`, response_id: r?.id, why, after_audio_ms: r?.audio ? Date.now() - (r.audioAt ?? 0) : null });
}

/* ------------------------------------------------------------------ B96: the human's turn */

const TICK_MS = 50;
const level = new VoiceLevel();
let measured = false; // the mic's level is known (Web Audio runs)
let beat: ReturnType<typeof setInterval> | undefined;
let beats = 0;
// the app's own end of a turn, sent through the same door as the provider's events (index.ts): captions, state, server
let synth: (s: VoiceSession, ev: RtEvent) => void = (s, ev) => onEvent(s, ev);
export const setSynth = (fn: typeof synth) => (synth = fn);
// After a turn we closed, the detector is still inside its own idea of it (live bench, 11 Dec): it says "stopped" once more,
// seconds later, under an id nobody has seen; and if the human went on at that very moment, it never says "started".
let takenAt = 0; // performance.now() of our last close, while the detector has not caught up
const taken = new Set<string>(); // the turns we closed
/** A turn this app closed: the provider's own end of it, crossing ours on the wire, changes nothing. */
export const tookTurn = (itemId: string | undefined) => !!itemId && taken.has(itemId);
const known = new Set<string>(); // turns whose start was seen (ours or the detector's)
const alias = new Map<string, string>(); // the provider's item id -> the turn we opened ourselves
const uncommitted: { event: string; id: string }[] = []; // our commits of turns we opened, until the provider names them
const CATCH_UP_MS = 12_000;
/** The provider refused one of our commits: it had just closed that turn itself. */
export function commitRefused(event: string) {
  const i = uncommitted.findIndex((c) => c.event === event);
  if (i >= 0) uncommitted.splice(i, 1);
}
function nameTurn(itemId: string, ours: string) {
  alias.set(itemId, ours);
  if (alias.size > 50) alias.delete(alias.keys().next().value!);
  return ours;
}
/** Whose turn an event of the provider belongs to: its own id, the id of the turn we opened for it, or null when it only
 *  closes the silence after a turn we had already taken. */
export function turnIdOf(type: string, itemId: string | undefined): string | null {
  if (!itemId || known.has(itemId)) return itemId ?? null;
  const ours = alias.get(itemId);
  if (ours) return ours;
  if (type !== "input_audio_buffer.speech_stopped" && type !== "input_audio_buffer.committed") return itemId;
  // commits are acknowledged in the order they were sent, often after the turn was judged and answered
  const sent = uncommitted.shift();
  if (sent) return nameTurn(itemId, sent.id);
  const t = keeper.turn;
  if (t?.id.startsWith("app_") && !t.closedAt) return nameTurn(itemId, t.id); // the detector closed the turn we opened
  if (type === "input_audio_buffer.speech_stopped") takenAt = 0;
  if (!unsettled.has(itemId)) unsettle(itemId, Date.now(), null); // a tail: if words turn up in it, they are owed an answer
  return null;
}
const providerId = (id: string) => [...alias].find(([, ours]) => ours === id)?.[0] ?? id;

/** The human went on just as we closed their turn: the detector will not say so, their words do. Never the mic's level:
 *  in the browser a breathing fan crossed it and stopped a good reply (11 Dec, test room). */
function wentOn() {
  const h = host();
  const now = performance.now();
  if (!takenAt || keeper.turn || !h?.open) return;
  if (now - takenAt > CATCH_UP_MS) takenAt = 0;
  else {
    const said = liveCaptions.saidSince(takenAt + HANDOVER.lagMs) ?? "";
    const line = overNow(h)?.line(); // while an agent speaks, its echo is not them
    if (line !== undefined ? bargesIn(said, line, agentNames(), true) : classifyTurn(said) !== "none") synth(h, { type: "input_audio_buffer.speech_started", event_id: `app_start_${Math.round(now)}`, item_id: `app_${Math.round(now)}`, by: "app" });
  }
}

/** Names the human may call: every agent but the human. `except`: not this one. */
function agentNames(except?: string): string[] {
  const cfg = getState().config;
  const ids = getIds();
  return ((Array.isArray(cfg.participants) ? cfg.participants : []) as { id?: string; name?: string; aliases?: string[] }[]).filter((p) => p.id !== ids.human && p.id !== except).flatMap((p) => [p.name ?? "", ...(p.aliases ?? [])]).filter(Boolean);
}

/** Who was speaking when a sound began, and the words it could echo. */
function overNow(h: VoiceSession): Over | null {
  if (clip?.started) {
    const c = clip;
    const from = directorAudio.currentTime * 1000 - 1500;
    // S21 B298: a line the walkthrough itself issued (the server marks it `step`) is a presentation step: never held. A
    // line its presenter says beside a paused tour is not one (S21 review P2)
    return { kind: "clip", step: !!c.step, playing: () => clip?.id === c.id, line: () => lineBetween(c.text, from, (clip?.id === c.id ? directorAudio.currentTime : Infinity) * 1000, (directorAudio.duration || 0) * 1000) };
  }
  if (h.playing) {
    const text = h.transcript;
    return { kind: "voice", playing: () => false, line: () => text };
  }
  return null;
}

/** B235: the mic is at the mouth (a headset, AirPods): no agent's line comes back into it, so a run of voice cuts an agent
 *  without waiting for words. Unknown or a laptop's own mic: false, and B173's echo guard (the captions' words) holds. */
let nearMic = false;
export function setNearMic(on: boolean) { nearMic = !!on; }
/* S24 B319 (21 Dec, 13:07:31 and 13:14:00): a clear ask whose reply came out empty, or was cut by a noise before a word
   played, was never asked again: "Sounds good." got its agenda moves and then silence (the reply after them cut by a sound
   that turned out to be no words), and "Can you please open the usage panel, Conn?" got a reply made before its words were
   final that came back empty. Each is made again, once per turn, with his words in a private note. */
let cutUnheard: { kind: ReqKind; turn: number } | null = null; // the host's solicited reply a sound cut before any of it was heard
const retried = new Map<string, number>(); // `${why}:${turn}` -> when: one retry of each kind per turn
/* S24 review 8 (scheduler.ts:903-913): after "add five minutes" got its set_time_budget call (the whole answer, no_reply),
   a later empty `now` reply (a steer, a stall watch) was taken for the answer to that turn and asked "add five minutes"
   again. A reply belongs to the turn it was made for (respTurn, taken when it is created), and a turn that already got
   words or an action is resolved: only an unresolved turn's own empty reply is made again. */
const resolved = new Set<string>(); // turns of his that got speech or an action from the host
let respTurn: string | null = null; // the turn the host's reply being made answers (replyTo when it was created)
function resolveTurn(id: string | null | undefined) {
  if (!id) return;
  resolved.add(id);
  while (resolved.size > 40) resolved.delete(resolved.values().next().value!);
}
/** S24 review 10: whether these words ask for something (any sentence of them), the final transcript's say */
const asksIn = (words: string) => classifyTurn(words, agentNames()) === "ask" || asksAnywhere(words, agentNames());
const retriedOnce = (key: string) => {
  if (retried.has(key)) return true;
  retried.set(key, Date.now());
  while (retried.size > 40) retried.delete(retried.keys().next().value!);
  return false;
};
/** the note that goes with a retry: his words, so the reply is made with them in view */
export function retryNote(why: "empty" | "cut", words: string, human = "the human"): string {
  const said = words.trim() ? ` ${human} said: "${words.trim().slice(0, 300)}".` : "";
  return why === "empty"
    ? `[ROOM] Your reply to ${human}'s last turn came out empty: nothing was said or done.${said} Answer it now: call the tool it asks for, or say one short line. Never mention this note.`
    : `[ROOM] A noise cut your reply before a word of it was heard; nobody spoke.${said} Make that reply again now, as you meant it. Never mention the noise or this note.`;
}
function retryCut(h: VoiceSession | null) {
  const c = cutUnheard;
  cutUnheard = null;
  if (!c || !h || h.thin || !h.autoResponse || heldBy || quietNow() || c.turn !== lastSaidAt || roomOver(getState().room) || getState().view.pause) return;
  if (retriedOnce(`cut:${c.turn}`)) return;
  report(h, { type: "conn.retry", event_id: `retry_cut_${c.turn}`, why: "cut", kind: c.kind, item_id: replyTo?.id });
  request(h.id, c.kind, { unsolicited: false, reason: "retry", note: retryNote("cut", replyTo?.words || "", nameOf(getIds().human)) });
}
/** The host's reply to his clear ask completed with nothing in it (no words, no call): asked once more, once his final
 *  words are in (at most FINAL_FOR_REST_MS). */
// S24 review 9: Stop during the wait for the final words ends it (stopGen), and so does a typed turn (typedAt).
// S24 review 10: a reply made on the captions' first sentence ("I see the clock.") is judged on the final words ("I see
// the clock. Can you please open Usage?"): the wait comes first, then whether they ask.
async function retryEmpty(s: VoiceSession, kind: ReqKind | null, from: number, forTurn: string | null) {
  const turn = replyTo;
  if (!s.host || s.thin || !turn || (kind !== "reply" && kind !== "now") || from < lastSaidAt) return;
  if (forTurn !== turn.id || resolved.has(turn.id)) return; // S24 review 8: another turn's reply, or this one is answered
  if (quietNow() || heldBy || typedAt > lastSaidAt || pickingUp) return;
  if (turn.final && !turn.ask) return; // the final words are in and ask nothing
  const said = lastSaidAt;
  const gen = stopGen;
  const doneAt = Date.now();
  for (let t = 0; t < FINAL_FOR_REST_MS && replyTo === turn && !turn.final && !getState().humanTalking && gen === stopGen; t += 50) await new Promise((r) => setTimeout(r, 50));
  // he spoke again, pressed Stop, typed, another reply was made meanwhile, or the session went: that decides
  if (gen !== stopGen || typedAt > said || sessions.get(s.id) !== s || replyTo !== turn || lastSaidAt !== said || getState().humanTalking || lastResponseAt > doneAt || quietNow() || heldBy) return;
  if (resolved.has(turn.id) || !turn.ask || !turn.words.trim()) return;
  if (retriedOnce(`empty:${turn.id}`)) return;
  report(s, { type: "conn.retry", event_id: `retry_empty_${turn.id}`, why: "empty", kind, item_id: turn.id });
  request(s.id, "now", { unsolicited: false, reason: "retry", note: retryNote("empty", turn.words, nameOf(getIds().human)) });
}

const keeper = new TurnKeeper(
  {
    now: () => performance.now(),
    listening: liveCaptions.listening,
    captions: liveCaptions.connected,
    heard: liveCaptions.heard,
    voiceAt: () => (measured ? level.at : null),
    clear: () => level.clear,
    nearMic: () => nearMic,
    strongAt: () => (measured && level.strongAt ? level.strongAt : null),
    names: () => agentNames(),
    patienceMs: () => host()?.patienceMs ?? 0,
    // B263 review (P1): the captions' words of a turn that look like a line just said wait for the final transcript
    echoOf: (t, text) => !!shortEchoOf(t.startedAt, text),
  },
  {
    finish: liveCaptions.finishSentence,
    take: (t, v) => takeTurn(t, v.why),
    hold: (t) => holdClip(host(), t),
    cut: (t) => {
      report(host(), { type: "conn.turn", event_id: `cut_${t.id}`, item_id: t.id, verdict: "cut", said: t.final || t.heard, line: t.over?.line() });
      // (a "Stop" here may be the start of "Stop the timer": the lines queued behind wait for the turn's end, which
      // stops them too when the turn is only a stop, B124)
      if (clip && !getState().walkthrough && !pickedUp.has(clip.url)) lost = { clip: { id: clip.id, url: clip.url, text: clip.text, who: clip.who, at: 0 }, heardS: directorAudio.currentTime };
      const h = host();
      if (duckFor === t.id) { // B173: the host's ducked voice (B223: or a clip), cut now that the sound is speech
        if (duckOn === "voice" && h) noteLostVoice(h); // cut before its end: if the turn has no words after all, it picks up (B93)
        duckFor = null;
        report(h ?? null, { type: "conn.duck", event_id: `duck_cut_${t.id}`, item_id: t.id, state: "cut", why: (t.final || t.heard) ? "words" : "a voice", after_ms: Math.round(performance.now() - t.startedAt), run_ms: Math.round(t.maxRun ?? 0), voiced_ms: Math.round(t.voiced ?? 0), ...(duckOn === "clip" ? { who: duckWho, fade_ms: CUT_FADE_MS } : {}) });
      }
      interrupt("speech");
    },
    judged: (t, v, text) => {
      const h = host();
      if (duckFor === t.id) { // B173: no words cut it: the host's line (B223: or the clip) goes on, heard again in full
        duckFor = null;
        liftDuck(h);
        report(h ?? null, { type: "conn.duck", event_id: `duck_off_${t.id}`, item_id: t.id, state: "off", run_ms: Math.round(t.maxRun ?? 0), voiced_ms: Math.round(t.voiced ?? 0), ...(duckOn === "clip" ? { who: duckWho } : {}) });
      }
      const asked = v.act === "reply";
      if (asked || t.final !== null) unsettled.delete(t.id); // given up on without a transcript: it may still land (lateWords)
      if (h?.thin) { // v1.8: the server answers; only the line a noise cut is ours to look after
        if (asked) lost = null;
        else pickUp(h);
        return pump();
      }
      report(h, { type: "conn.turn", event_id: `turn_${t.id}`, item_id: t.id, verdict: v.act, why: v.why, words: v.cls, by: t.mine ? "app" : "detector", turn_ms: Math.round(t.closedAt - t.startedAt), judged_ms: Math.round(performance.now() - t.closedAt) });
      // B124: the captions say only "stop", and the final transcript is not in: nothing is asked of the host until it is
      // (it may be "Stop the timer."); the turn stays unsettled, so its final is answered then (lateWords) or stops all
      if (asked && t.final === null && !stoppedTurns.has(t.id) && stopCommand(text ?? "", agentNames())) {
        if (text) heardWords.set(t.id, text);
        clearTimeout(stallTimer);
        unsettle(t.id, lastTurnEndAt, turnLines.get(t.id) ?? null);
        holdForStop(t.id);
        return pump();
      }
      if (asked && stoppedTurns.has(t.id)) { // B124: its final said stop: nobody answers it
        if (text && t.final === null) heardWords.set(t.id, text); // its words still reach the record
        clearTimeout(stallTimer);
        spokenStop(t.id);
        return pump();
      }
      if (asked) {
        // B172 review: a new turn with words decides; the rest of the last ask is not made (a sound with none keeps it)
        if (rest && rest.turn !== t.id) { queue = queue.filter((r) => r.reason !== "rest"); rest = null; }
        replyTo = { id: t.id, words: t.final ?? text ?? "", final: t.final !== null, ask: v.cls === "ask" || (t.final !== null && asksIn(t.final)) };
        if (v.cls !== "none") cutUnheard = null; // S24 B319: he said more: the answer to that is the reply
        if (v.cls !== "none" && carried?.turn !== t.id) dropCarried(); // B220: he has spoken since (a carry kept or queued)
        owedReadBack = null; // a new turn: an outcome read back before it is over
        if (v.cls !== "none") dropPickUp(); // they spoke: the line a noise had cut is over
        if (text && t.final === null) heardWords.set(t.id, text);
        if (heardWords.size > 20) heardWords.delete(heardWords.keys().next().value!);
        lastSaidAt = lastTurnEndAt;
        lost = lostVoice = null;
        // B143: for another agent, or praise only: no reply is asked for
        const why = h ? (routedAway.delete(t.id) ? "server" : quietWhy(h, t.final ?? text ?? "")) : null;
        if (h && why) quietTurnNow(h, t.id, why, t.final ?? text ?? "");
        else if (h?.autoResponse) request(h.id, "reply", { unsolicited: false, reason: "turn end" });
        // a hold turned the auto-response off: the reply is ours to start, once the steer lands or the hold ends
        else if (h && holding()) request(h.id, "reply", { unsolicited: false, reason: "held" });
      } else {
        // nobody spoke: no answer, no stall to ask about, and whoever the noise cut picks the line up
        clearTimeout(stallTimer);
        lastTurnEndAt = lastSaidAt;
        pickUp(h);
        retryCut(h); // S24 B319: a reply the noise cut before a word was heard is made again
      }
      pump();
    },
  },
);

/** Close the human's turn now: the detector still holds it open. The provider commits the audio under the same item id
 *  and listens for the next turn by itself (probed 11 Dec, scripts/handover-bench.mjs live). */
function takeTurn(t: HumanTurn, why: string) {
  const h = host();
  if (!h?.open) return;
  takenAt = performance.now();
  taken.add(t.id);
  if (taken.size > 100) taken.delete(taken.values().next().value!);
  const event = `take_${Date.now().toString(36)}`;
  if (t.id.startsWith("app_")) uncommitted.push({ event, id: t.id });
  h.send({ type: "input_audio_buffer.commit", event_id: event });
  synth(h, { type: "input_audio_buffer.speech_stopped", event_id: `app_stop_${t.id}`, item_id: t.id, by: "app", why });
}

// B93: the line a noise cut, kept until the turn is judged; each line picks up once
let lost: { clip: QueuedClip; heardS: number } | null = null;
let lostVoice: { id: string } | null = null;
const pickedUp = new Set<string>();
let voiceSince = 0; // when the host's audio now playing began
// B120 (b): when the host's voice began playing without a break (several starts in a row count from the first), so the
// lines of a speaker he is addressing are credited all of that time, on every way its playing ends
let hostAudioFrom = 0;
function creditHost() {
  if (!hostAudioFrom) return;
  clips = behindHost(clips, hostAudioFrom, Date.now());
  hostAudioFrom = 0;
}
let hostResp = ""; // the host's latest response
let askedUnsolicited = false;
let askedKind: ReqKind | null = null; // B213: the request the next response answers, and the one the host's latest answered
let respKind: ReqKind | null = null;
let respFrom = 0; // and when it began to be made
const PICKUP_STEER = "[DIRECTOR] A noise cut you off; nobody spoke. Finish that thought from where you stopped, in one or two sentences. Do not start it over, apologise or mention the noise.";
const PICKUP_MIN_MS = 2000; // less than this left to say is let go
const WORD_MS = 385; // the host says about 2.6 words a second

/** The human's sound cut the host's own voice: worth picking up if there was still something to say. */
function noteLostVoice(h: VoiceSession) {
  lostVoice = null;
  const id = h.resp.active?.id ?? hostResp;
  if (!h.playing || !voiceSince || !id || pickedUp.has(id) || fillerMuted === h.id) return;
  const left = h.resp.active ? Infinity : h.transcript.trim().split(/\s+/).length * WORD_MS - (Date.now() - voiceSince);
  if (left >= PICKUP_MIN_MS) lostVoice = { id };
}

let copying: AbortController | null = null; // the copy of a cut line on its way (pickUp)
let cutLine: { who: string; text: string } | null = null; // and which line that is
let pickingUp = false; // the reply being made only finishes a thought a noise cut: it answers nobody
/** Nothing that was cut is picked up any more: the copy on its way, or waiting, is let go. */
function dropPickUp() {
  lost = lostVoice = null; // cut, and not judged yet: Stop ends it too
  copying?.abort();
  copying = null;
  for (const c of clips.filter((x) => x.src)) letGo(c);
  clips = clips.filter((c) => !c.src);
}
const letGo = (c: { src?: string }) => void (c.src && URL.revokeObjectURL(c.src));

function pickUp(h: VoiceSession | null) {
  const c = lost;
  const v = lostVoice;
  lost = lostVoice = null;
  const st = getState();
  if (roomOver(st.room) || st.held || st.view.pause) return;
  if (c) {
    pickedUp.add(c.clip.url);
    const from = pickUpAt(c.heardS, clipPauses(c.clip.url));
    // the room's audio route only plays from the start, so the rest of the line is played from a copy held here
    cutLine = c.clip;
    const fetching = (copying = new AbortController());
    void wholeClip(c.clip.url, fetching.signal).then((src) => {
      // Stop, End, a hang-up, another tab, or the human's own words came first: this line is over
      if (copying !== fetching || !h?.open || sessions.get(h.id) !== h || getState().control !== "mine" || roomOver(getState().room)) return URL.revokeObjectURL(src);
      copying = null;
      clips.unshift({ ...c.clip, at: Date.now(), born: performance.now(), from, src });
      pump();
    }).catch(() => {}); // gone: it stays cut off on the record
  } else if (v && h?.autoResponse) {
    pickedUp.add(v.id);
    void h.inject(`pickup:${v.id}`, systemItem(PICKUP_STEER));
    request(h.id, "now", { unsolicited: false, reason: "pickup" });
  }
  if (pickedUp.size > 100) pickedUp.delete(pickedUp.values().next().value!);
}

/** Their final words (the voice session's transcript), for when no captions run: what was said since a line was made. */
const finals: { at: number; text: string }[] = [];
const CAPTION_LAG_MS = 900; // words that land this soon after a line was made were said before it
/** The lines the agents have said aloud lately, to tell their echo in the captions from the human's words. */
const played: { at: number; text: string; from?: number }[] = [];
/** B263: the host's own lines heard in the room, when each began and ended (Infinity: still playing), the one playing
 *  now (`audible`: some of it was heard, never a muted filler's, review P2), and when each human turn began */
const hostSaid: { from: number; at: number; text: string }[] = [];
let hostLine: { from: number; audible: boolean } | null = null;
const begunAt = new Map<string, number>();
/**
 * B263 (Test 6, 15:39:19 to 15:39:28): "Understood. I will wait." came back as the human's "I understand. I wait." A short
 * turn begun while a line of the host or an agent played, or within ECHO_GAP_MS of its end, that is that line misheard
 * (`shortEcho`): the line, and how long after it ended the turn began. The same words after a longer gap are his.
 */
function shortEchoOf(from: number, text: string): { line: string; gapMs: number } | null {
  const h = host();
  const now = h?.playing && hostLine?.audible && heard(h.id) && h.transcript.trim() ? [{ from: hostLine.from, at: Infinity, text: h.transcript }] : [];
  // only a line that was already playing when his sound began (review P1: Conn's answer to "Friday at four", begun after
  // it, is not its echo), and that ended at most ECHO_GAP_MS before
  const lines = [...hostSaid, ...played, ...now].filter((p) => (p.from ?? Infinity) <= from && p.at >= from - ECHO_GAP_MS);
  const hit = lines.reverse().find((p) => shortEcho(text, p.text));
  return hit ? { line: hit.text, gapMs: Number.isFinite(hit.at) ? Math.max(0, Math.round(from - hit.at)) : 0 } : null;
}
function saidSince(born: number): string {
  const live = liveCaptions.saidSince(born + CAPTION_LAG_MS);
  if (live === null) return finals.filter((f) => f.at > born).map((f) => f.text).join(" ");
  const lines = played.filter((p) => p.at > born).map((p) => p.text).join(" ");
  return lines && !saysSomething(live, lines, agentNames()) ? "" : live;
}

function startBeat() {
  stopBeat(renewalKeeps); // (a host that registers in a renewal: the echo history of the clip still playing stays)
  beat = setInterval(() => {
    if (getState().muted) {
      level.reset(); // silence would teach it a floor the fan then towers over
      measured = false;
    } else {
      const db = micDb();
      measured = db !== null;
      if (db !== null) level.push(db, performance.now());
    }
    keeper.look();
    wentOn();
    // B81: a request that waits never depends on one more event coming: once a second the queue is looked at anyway
    if (++beats % (1000 / TICK_MS) === 0 && (queue.length || clips.length)) pump();
  }, TICK_MS);
}
function stopBeat(keepPlayed = false) {
  clearInterval(beat);
  beat = undefined;
  takenAt = 0;
  known.clear();
  taken.clear();
  alias.clear();
  uncommitted.length = 0;
  unsettled.clear();
  heardWords.clear();
  turnLines.clear();
  if (!keepPlayed) played.length = 0;
  hostSaid.length = 0;
  hostLine = null;
  begunAt.clear();
  clearTimeout(factsTimer);
  factsBy = 0;
  dropPickUp();
  keeper.clear();
  level.reset();
  lost = lostVoice = null;
}
/** the agent's words that were in the room during a turn; `on`: still playing, or cut by it, when it ended */
type Line = { text: string; on: boolean; clip?: string };
const turnLines = new Map<string, Line>();
// Turns that closed and were never answered: when, and the agent's words in the room meanwhile. A final transcript may
// land long after the turn was given up on as a noise, or after another sound took its place.
const unsettled = new Map<string, { at: number; line: Line | null }>();
function unsettle(id: string, at: number, line: Line | null) {
  unsettled.set(id, { at, line });
  if (unsettled.size > 20) unsettled.delete(unsettled.keys().next().value!);
}
/** Words for a turn nobody is judging any more: answered, unless an answer made after it closed already covers it. */
function lateWords(id: string, text: string) {
  const u = unsettled.get(id);
  const h = host();
  if (!u || !h || h.thin || keeper.turn?.id === id) return;
  unsettled.delete(id);
  if (!(u.line?.on ? saysSomething(text, u.line.text, agentNames()) : classifyTurn(text) !== "none" && !mostlyEcho(text, u.line?.text ?? "", agentNames()))) return;
  const coming = queue.some((r) => r.session === h.id && (r.kind === "reply" || r.kind === "now") && r.reason !== "pickup");
  if (coming || answerFrom >= u.at || (respFrom >= u.at && !pickingUp && (h.responding || h.playing))) return;
  dropPickUp(); // somebody did speak
  // they meant to stop the agent, and it still speaks: another sound had taken the place of their turn (test room, 11 Dec)
  if (u.line?.clip && clip?.id === u.line.clip && bargesIn(text, u.line.text, agentNames())) {
    if (keeper.turn) keeper.turn.cut = true;
    report(h, { type: "conn.turn", event_id: `cut_${id}`, item_id: id, verdict: "cut", said: text, line: u.line.text });
    interrupt("speech");
  }
  lastSaidAt = Date.now();
  // B143 review: a late final that names another agent, is praise only, or a turn the room routed asks nothing either
  const late = routedAway.delete(id) ? "server" : quietWhy(h, text);
  if (late) return quietTurnNow(h, id, late, text);
  const room = classifyTurn(text, agentNames()) === "open" ? u.at + HANDOVER.openMs - Date.now() : 0;
  if (keeper.turn) keeper.turn.owes = true; // another sound is open: its verdict answers both
  else if (h.autoResponse && room > 0) armStallWatch(h, room, lastSaidAt); // a thought left open keeps its pause
  else if (h.autoResponse) request(h.id, "reply", { unsolicited: false, reason: "late words" });
  else if (holding()) request(h.id, "reply", { unsolicited: false, reason: "held" });
  // else an agent has the floor: answered when it comes back (owedSoon)
}
// turn id -> the words the live captions heard, of a turn answered before its final transcript landed
const heardWords = new Map<string, string>();
/** A final transcript that came back empty although the live captions heard a question or a sentence: those words, for the
 *  record (10 of 59 turns came back empty on 10 Dec). Not over an agent's clip, where they may be its echo. */
export function wordsFor(itemId: string | undefined): string {
  const t = keeper.turn?.id === itemId ? keeper.turn : null;
  // (over a clip that was not cut, its words may be its echo; a stop is not: "Hang on." over an agent, B124)
  const words = (t ? (t.over?.kind === "clip" && !t.cut && !stopCommand(t.heard, agentNames()) ? "" : t.heard) : heardWords.get(itemId ?? "")) ?? "";
  // (a stop is believed however short: "Be quiet." over an agent, B124)
  return (believed(words, agentNames()) || stopCommand(words, agentNames())) && classifyTurn(words) !== "none" ? words : "";
}
/**
 * The final transcript of a human turn, before anything else reads it. "echo": every word of it is an agent's own line
 * coming back through the speakers, in order (`wholeEcho`), so it is nobody's turn: off the record and out of the
 * conversation, and the log keeps what was heard. "unsure": most likely that line, misheard here and there
 * (`mostlyEcho`): on the record as the human's, but nobody acts on it. Anything else is the human's.
 */
export function hearFinal(itemId: string | undefined, transcript: string | undefined): "echo" | "unsure" | null {
  const text = String(transcript || "").trim();
  if (!itemId) return null;
  const line = turnLines.get(itemId);
  const whole = !!line && wholeEcho(text, line.text, line.on ? ECHO_WORDS : ECHO_WORDS_AFTER);
  const short = !whole && text ? shortEchoOf(begunAt.get(itemId) ?? performance.now(), text) : null; // B263
  const echo = whole || !!short;
  const unsure = !echo && !!line && mostlyEcho(text, line.text, agentNames());
  if (text && replyTo?.id === itemId && !echo) { replyTo.words = text; replyTo.final = true; replyTo.ask = asksIn(text); } // the read-back guard compares with the final words (S24 review 10: and they say whether it asked)
  if (text && !echo && !unsure) finalQuiet(itemId, text); // B143
  if (text && !echo && !unsure) {
    finals.push({ at: performance.now(), text });
    if (finals.length > 40) finals.shift();
  }
  keeper.final(itemId, text, echo);
  // B124: decided on the final words only (a caption "Stop" may be "Stop the timer."), and never for a turn older than the
  // last one he began: that turn's answer is not stopped
  const stop = !echo && !unsure && stopCommand(text, agentNames());
  if (stop && itemId === lastBegun) spokenStop(itemId);
  else if (stop) unsettled.delete(itemId); // an older turn's stop: it stops nothing now, and asks nothing either
  if (stopPending === itemId) releaseStop(); // not a stop after all: what waited plays, its words are answered below
  if (echo) {
    unsettled.delete(itemId);
    const h = host();
    h?.send({ type: "conversation.item.delete", item_id: providerId(itemId) });
    report(h, { type: "conn.turn", event_id: `echo_${itemId}`, item_id: itemId, verdict: "echo", said: text, ...(short ? { why: "short", line: short.line, gap_ms: short.gapMs } : {}) });
    setState((st) => ({ turns: st.turns.filter((t) => t.id !== itemId) }));
  } else if (text) lateWords(itemId, text);
  return echo ? "echo" : unsure ? "unsure" : null;
}

/** The human's last turn has no answer yet, nor one on its way, and it is the host's to give (13). `open`: they were
 *  still in the middle of it, or of the thought. `words`: what the captions have of it when no final transcript landed. */
export function owedTurn(): { open: boolean; id?: string; words?: string } | null {
  const h = host();
  if (!h || h.thin) return null;
  const t = keeper.turn;
  if (t) {
    const along = t.over?.kind === "clip" && !t.cut && t.over.playing() && !saysSomething(t.final ?? t.heard, t.over.line(), agentNames());
    const said = !along && (t.final || t.heard);
    return said || t.owes ? { open: !t.closedAt || classifyTurn(said || "", agentNames()) === "open", ...(said && t.final === null ? { id: t.id, words: t.heard } : {}) } : null;
  }
  const asked = queue.some((r) => r.session === h.id && !r.unsolicited && (r.kind === "reply" || r.kind === "now"));
  return asked || (lastSaidAt > answeredAt && !excused(h, lastSaidAt)) ? { open: false } : null;
}
/** B277: the host was asked for a reply nobody has heard yet (a solicited one: asked for or being made, no audio yet): a
 *  session that ends now takes it along, so the next one is asked for it (index.ts renew). Review: an unsolicited nudge
 *  is never carried, and the pending turn's words come too (answered before its final transcript, they are only in the
 *  live captions), so the new session's record has the question. null: nothing owed. */
export function unheardReply(): { open: false; id?: string; words?: string } | null {
  const h = host();
  if (!h || h.thin || h.playing) return null;
  const making = (h.responding || !!h.resp.active) && !askedUnsolicited;
  const queued = queue.some((r) => r.session === h.id && !r.unsolicited && (r.kind === "reply" || r.kind === "now"));
  if (!making && !queued) return null;
  const r = replyTo && replyTo.id !== hostHeardFor && !replyTo.final ? replyTo : null;
  const words = r ? wordsFor(r.id) || "" : "";
  return { open: false, ...(r && words ? { id: r.id, words } : {}) };
}
/** B277 review: nothing a whole renewal (scheduler.reset) would cut: no clip playing or waiting, no tool batch running, no
 *  voice making or playing a reply, no turn being judged, no reply asked for, the human not speaking */
export function roomQuiet(): boolean {
  if (clip || clips.length || (keeper.turn && !keeper.turn.thin) || getState().humanTalking) return false;
  // B288 (Test 9, 20:28:50): a tour between two of its pages is not quiet: its next line is seconds away
  if (tourRunning(getState().walkthrough)) return false;
  for (const s of sessions.values()) if (s.toolBatches > 0 || s.playing || s.responding) return false;
  return !queue.some((r) => !r.unsolicited);
}
/** A turn is open or being judged: no moment to renew the session. */
export const turnPending = () => !!keeper.turn && !keeper.turn.thin;
/** The new session takes over the answer the old one owed: at once, or once an open thought had its room. */
export function carryOwed(open: boolean) {
  const h = host();
  if (!h) return;
  lastSaidAt = Date.now();
  if (!heldBy) armStallWatch(h, open ? HANDOVER.openMs : CARRY_MS, lastSaidAt);
}
const CARRY_MS = 300;
function owedSoon() {
  const h = host();
  if (h && !h.thin && owesAnswer(lastSaidAt, Math.max(lastResponseAt, answeredAt), getState().humanTalking)) armStallWatch(h, OWED_MS, lastSaidAt);
}

/** A director steer (an inject marked `steer`) or whisper (fresh instructions) reached a voice. */
/** `route` (B120): the room's own routing steer: it never ends the director's hold, which waits for the director's steer. */
export function steerLanded(sessionId: string, o: { respond?: string; inject?: string; whisper?: boolean; route?: boolean }) {
  const s = sessions.get(sessionId);
  if (!s) return;
  const wasHeld = holding();
  if (wasHeld && s.host && !o.route) endHold("steer");
  let how: string;
  if (preempt(s, o.whisper ? "whisper" : "steer", o.inject, o.respond === "now" && !o.route)) how = "preempted";
  else {
    how = getState().humanTalking || wasHeld ? "ahead" : s.responding || s.playing ? "next" : "now";
    if (o.respond === "now") request(s.id, "now", { unsolicited: false, reason: "steer" });
    else if (o.respond === "when_idle") request(s.id, "nudge", { unsolicited: true, reason: "steer" });
    else pump();
  }
  report(s, { type: "conn.steer", event_id: `steer_${o.inject || Date.now()}_${s.id}`, inject: o.inject, how, whisper: !!o.whisper, respond: o.respond || "no" });
}

/** room.hold: the director has a steer coming; the host's next reply waits for it (at most HOLD_MAX_MS). */
export function holdNext(ms: number) {
  const h = host();
  if (!h || roomOver(getState().room)) return;
  // a reply the human is already hearing is not stopped: the steer will shape the next one
  if (h.playing || h.resp.active?.audio) return report(h, { type: "conn.hold", event_id: `hold_late_${Date.now()}`, state: "late" });
  const len = holdMs(ms);
  holdSince = Date.now();
  holdUntil = holdSince + len;
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => endHold("expired"), len + 5);
  h.setAutoResponse(false);
  report(h, { type: "conn.hold", event_id: `hold_${holdUntil}`, state: "on", ms: len });
  preempt(h, "hold"); // a reply nobody heard yet waits for the steer too (its redo is held back until the hold ends)
}

function endHold(why: "steer" | "expired") {
  if (!holdUntil) return;
  const waited = Date.now() - holdSince;
  holdUntil = 0;
  clearTimeout(holdTimer);
  const h = host();
  if (h && !heldBy && (!floor || floor.owner === h.id)) h.setAutoResponse(true);
  report(h, { type: "conn.hold", event_id: `hold_end_${Date.now()}`, state: "off", why, waited_ms: waited });
  setTimeout(pump, 0);
}

/** Tell every voice except `from` what was said (they hear the room as text; no response). */
export function broadcast(from: string, text: string, key: string) {
  for (const s of sessions.values()) if (s.id !== from) void s.inject(`${key}:${s.id}`, systemItem(text));
}

/* ------------------------------------------------------------------ director clips */

/** `who`: the agent speaking (the director unless a roster agent with its own voice said it). */
export function enqueueClip(id: string, url: string, text: string, who = getIds().director, options: { replace?: boolean; ack?: boolean; addressed?: boolean; step?: boolean } = {}) {
  if (roomOver(getState().room)) return; // late results are never spoken
  if (clips.some((c) => c.id === id) || clip?.id === id || overClips.has(id)) return;
  void measureClip(url); // B60: its loudness, measured before it plays
  // An acknowledgement is useful now only; the actual answer keeps the ordinary queue rules.
  if (options.ack) {
    if (getState().humanTalking || keeper.turn || clip || [...sessions.values()].some((s) => s.playing) || clips.length || !mayPlayClip(gate())) return clipReport("dropped", url);
    clips.push({ id, url, text, who, at: Date.now(), ack: true });
    return pump(); // a host reply being cancelled may still be marked responding for a moment
  }
  // the same line again: the server has it said anew because nobody heard it, so the cut one is not picked up as well,
  // however late its verdict or its copy lands
  const cut = lost?.clip ?? (copying ? cutLine : clips.find((c) => c.src));
  if (cut && cut.who === who && cut.text === text) dropPickUp();
  const next = coalesceClip(clips, { id, url, text, who, at: Date.now(), born: performance.now(), ...(options.addressed ? { addressed: true } : {}), ...(options.step ? { step: true } : {}) }, options.replace === true);
  clips = next.queue;
  for (const c of next.replaced) clipReport("dropped", c.url, 0, "replaced");
  pump();
}

const clipCaption = (id: string) => `say-${id}`;

function playClip() {
  // B86: a line made before the human went on talking is played only if it still fits what they said since
  const t = takeClip(clips, Date.now(), (c) => c.born !== undefined && overtaken(saidSince(c.born), agentNames(), agentNames(c.who)));
  clips = t.queue;
  for (const st of t.stale) clipReport("dropped", st.url, 0, "stale");
  for (const c of [...t.stale, ...t.overtaken]) letGo(c);
  for (const c of t.overtaken) clipReport("dropped", c.url, 0, "overtaken");
  // an answer never just vanishes: the server puts it in the chat, and the human sees that there is one
  const unheard = t.overtaken.at(-1) ?? t.stale.filter((c) => !c.ack).at(-1);
  if (unheard) showToast({ who: unheard.who, text: `${nameOf(unheard.who)} had an answer while you were talking: it is in the chat` });
  const c = t.clip;
  if (!c) {
    sync();
    setTimeout(pump, 0); // the floor is still free: a voice may go
    return;
  }
  routeDirectorAudio();
  clip = { id: c.id, url: c.url, text: c.text, at: Date.now(), who: c.who, started: false, born: c.born, from: c.from, src: c.src, ...(c.step ? { step: true } : {}) };
  applyClipGain(c.url, c.who, () => clip?.id === c.id); // B60: as loud as the realtime voice, never clipping
  // the floor is the director's: the host's auto-response is off until the clip ends (it does not answer the clip).
  // Every voice already has the clip's text from the server ([DIRECTOR said aloud], context only), so nothing is
  // injected here: one copy, durable across reconnects.
  clipAt = 0;
  takeFloor("director");
  // B174: the line's words show as its audio gets to them (onplaying starts the clock), not all at once
  captionTurn(clipCaption(c.id), c.who, () => ({ text: c.text, done: true, cut: false, pace: { born: Date.now(), pos: clipPos(c.id) }, ...(c.ack ? { ack: true } : {}) }));
  const done = (failed: boolean) => {
    if (clip?.id !== c.id) return;
    retireClipDuck(c.id); // B223 review: a line that ended has no duck left to lift
    directorAudio.onended = directorAudio.onerror = directorAudio.onplaying = directorAudio.onloadedmetadata = null;
    // a failed load or a refused play() was not heard: dropped if nothing played, cut if it broke off partway
    letGo(c);
    lineOver();
    const heard = clip.started && directorAudio.currentTime > 0.3;
    const status = !failed ? "played" : heard ? "cut" : "dropped";
    clipReport(status, c.url, Date.now() - clip.at);
    clipFate(c.id, status);
    clipOver(c.id);
    if (clip.started) clips = playedClip(clips, c.who, clip.at, Date.now());
    clip = null;
    release("director");
  };
  clearTimeout(fadeTimer); // B223: a clip still fading out is replaced now, and the new one plays undimmed
  duckClip(1);
  directorAudio.src = c.src ?? c.url;
  if (c.from) directorAudio.onloadedmetadata = () => { directorAudio.currentTime = c.from!; }; // picked up after a noise (B93)
  // playback really began: observer tabs show the line now (a queued clip or a VOICE event is not speech yet)
  directorAudio.onplaying = () => {
    if (clip?.id !== c.id || clip.started) return;
    clip.started = true;
    if (c.from === undefined) lastResponseAt = answeredAt = answerFrom = Date.now(); // a line the human hears answers the turn: the stall watch does not ask the host too (B44)
    clip.at = Date.now() - (c.from ?? 0) * 1000; // heard_ms counts the line, not this playing of it
    const len = directorAudio.duration;
    clipPace(c.id, { ...(Number.isFinite(len) && len > 0 ? { ms: len * 1000 } : {}) });
    clipReport("started", c.url, 0, undefined, c.from !== undefined);
    played.push({ from: performance.now(), at: Infinity, text: c.text }); // until it ends
    if (played.length > 12) played.shift();
  };
  directorAudio.onended = () => done(false);
  directorAudio.onerror = () => done(true);
  directorAudio.play().catch(() => done(true));
  sync();
}

/** `reason` (dropped only): "replaced" by a newer line from the same speaker, "stale" (queued too long) or "overtaken" (the
 *  human has moved on since). `resumed` (started only): the line picks up after a noise cut it. */
function clipReport(status: "started" | "played" | "cut" | "dropped", url: string, heardMs = 0, reason?: "replaced" | "stale" | "overtaken", resumed = false) {
  clipSink({ type: "conn.clip", event_id: `clip_${status}_${url}${pickedUp.has(url) ? "_2" : ""}`, url, status, heard_ms: Math.round(heardMs), ...(reason ? { reason } : {}), ...(resumed ? { resumed: true } : {}) }, host()?.id);
}

/** review S14: a clip caption's clock is its audio's own position (ms into the line), null until it has started */
const clipPos = (id: string) => () => (clip?.id === id && clip.started ? directorAudio.currentTime * 1000 : null);

/** B174: the clock of a clip's caption (its audio started, its length, it ended) */
function clipPace(id: string, p: Partial<Pace>) {
  setState((st) => ({ turns: st.turns.map((t) => (t.id === clipCaption(id) && t.pace ? { ...t, pace: { ...t.pace, ...p } } : t)) }));
}

/** The caption of a clip that ended early: marked cut off, or gone when nothing of it was heard. */
function clipFate(id: string, status: "played" | "cut" | "dropped") {
  // B174: a line cut off keeps the words its voice had reached; one played out shows all of them
  if (status === "cut") {
    const now = Date.now();
    // (review S14: nothing heard yet, stopped at once: the line goes, never shown whole)
    setState((st) => ({
      turns: st.turns
        .map((t) => (t.id === clipCaption(id) ? { ...t, cut: true, text: t.pace && !t.pace.over ? t.text.slice(0, revealed(t.text, t.pace, now)).trimEnd() : t.text, ...(t.pace ? { pace: { ...t.pace, over: true, cut: true } } : {}) } : t))
        .filter((t) => t.id !== clipCaption(id) || t.text),
    }));
  } else if (status === "played") clipPace(id, { over: true });
  else if (status === "dropped") setState((st) => ({ turns: st.turns.filter((t) => t.id !== clipCaption(id)) }));
}

/** `cut`: the human spoke over it, Stop, End or teardown (the record marks the line cut off; a clip whose audio had not
 *  started yet is `dropped`: nobody heard any of it). */
const lineOver = () => played.forEach((p) => p.at === Infinity && (p.at = performance.now()));
function stopClip(why: "cut" | "quiet" = "quiet") {
  if (!clip) return;
  retireClipDuck(clip.id); // B223 review: stopped by anything (a tour, End, Stop): its duck goes with it
  lineOver();
  if (clip.started) clips = playedClip(clips, clip.who, clip.at, Date.now());
  // B223: a line he hears is not chopped: it fades to nothing over CUT_FADE_MS (from its ducked level when he spoke over
  // it), then stops; one not heard yet stops at once
  if (why === "cut" && clip.started) fadeOut();
  else directorAudio.pause();
  directorAudio.onended = directorAudio.onerror = directorAudio.onplaying = directorAudio.onloadedmetadata = null;
  if (why !== "cut") clipPace(clip.id, { over: true }); // (B174) stopped without a cut: its line shows whole, as before
  clipOver(clip.id);
  if (why === "cut") {
    for (const f of clipFates(clip, [], Date.now())) {
      clipReport(f.status, f.url, f.heard_ms);
      clipFate(clip.id, f.status);
    }
    letGo(clip);
  }
  clip = null;
  if (floor?.owner === "director") release("director");
}

function fadeOut() {
  duckClip(0, CUT_FADE_MS / 1000);
  clearTimeout(fadeTimer);
  if (!(CUT_FADE_MS > 0)) { // B235: an instant clear, as Conn's voice is cleared
    directorAudio.pause();
    duckClip(1); // the next clip plays at full volume
    return;
  }
  fadeTimer = setTimeout(() => {
    directorAudio.pause();
    duckClip(1); // the next clip plays at full volume
  }, CUT_FADE_MS);
}

/** The room's walkthrough moved on (next, back, pause): its line still playing or queued is cut now. A clip that
 *  already ended is left alone. */
export function cancelClipUrl(url: string) {
  const queued = clips.filter((c) => c.url === url);
  queued.forEach(letGo);
  if (queued.length) {
    clips = clips.filter((c) => c.url !== url);
    for (const c of queued) clipReport("dropped", c.url);
  }
  if (clip?.url === url) stopClip("cut");
  sync();
}

/** Queued clips that will never play (Stop, End, teardown): the record leaves them out. */
function dropClips() {
  dropPickUp(); // a line already cut off has its fate
  for (const f of clipFates(null, clips, Date.now())) clipReport(f.status, f.url);
  for (const c of clips) clipOver(c.id);
  clips = [];
}

// A pause ending or the room changing re-checks the queue; End (ending/ended) drops every director clip.
let lastGate = "";
subscribe(() => {
  const g = gate();
  const sig = `${g.room}:${g.paused}:${g.held}`;
  if (sig === lastGate) return;
  lastGate = sig;
  if (roomOver(g.room)) {
    dropClips();
    stopClip("cut");
  }
  setTimeout(pump, 0);
});

/* ------------------------------------------------------------------ realtime events */

export function onEvent(s: VoiceSession, ev: RtEvent) {
  switch (ev.type) {
    case "fermi.settled":
    case "fermi.open":
      // a host (re)connecting while the director or an agent holds the floor starts quiet (v1.4)
      if (heldBy && s.host && ev.type === "fermi.open") {
        s.autoResponse = true;
        s.setAutoResponse(false);
      }
      pump();
      break;
    case "input_audio_buffer.speech_started":
      if (s.host) {
        setState({ humanTalking: true });
        talkingSince = Date.now();
        lastBegun = ev.item_id || ""; // B124: a stop speaks for its own turn only
        if (ev.item_id) { begunAt.set(ev.item_id, performance.now()); if (begunAt.size > 40) begunAt.delete(begunAt.keys().next().value!); } // B263
        clearTimeout(stallTimer);
        if (s.thin) {
          // the same keeper watches the clip (words cut it, a noise and its own echo do not, B93); the turn is the server's
          let over = overNow(s);
          if (over?.kind === "clip" && ev.item_id) over = duckClipOver(s, ev.item_id, over); // B223
          if (over && ev.item_id) keeper.started(ev.item_id, over, false, true);
          else keeper.clear();
          if (!clip?.started) interrupt("speech");
        } else {
          // over a clip the turn keeper waits for words (an echo, a cough and a fan have none, B93); the host's own voice
          // was already cut by the realtime server
          let over = overNow(s);
          takenAt = 0;
          if (ev.item_id) known.add(ev.item_id);
          if (known.size > 100) known.delete(known.values().next().value!);
          const turnId = ev.item_id || `turn_${talkingSince}`;
          // B173: a sound over the host's own voice (the provider no longer clears it): ducked, and cut as a clip is, by
          // words or a voice that goes on (turn.ts); an echo, a cough or a noise leaves it to finish. The app's own start
          // (wentOn) already heard words: it cuts at once
          const duck = !clip && over?.kind === "voice" && ev.by !== "app" && !serverInterrupts(s) && fillerMuted !== s.id;
          if (duck) {
            duckFor = turnId;
            duckOn = "voice";
            duckClipId = null;
            over = { kind: "voice", ducked: true, line: () => s.transcript, playing: () => duckFor === turnId && s.playing };
            voiceAudio(s.id).volume = DUCK_GAIN;
            lostVoice = null;
            report(s, { type: "conn.duck", event_id: `duck_on_${turnId}`, item_id: turnId, state: "on" });
          } else {
            noteLostVoice(s);
            if (over?.kind === "clip") over = duckClipOver(s, turnId, over); // B223: an agent's clip, ducked as Conn is
          }
          keeper.started(turnId, over, lastSaidAt > answeredAt && s.autoResponse && !excused(s, lastSaidAt));
          if (clip && !clip.started) { // not a sound of it was heard: it waits its turn again, whole
            const { id, url, text, who, born, from, src } = clip;
            stopClip("quiet");
            clips.unshift({ id, url, text, who, born, from, src, at: Date.now() });
          }
          if (!clip && !duck) interrupt("speech", ev.by === "app");
        }
        // a new human turn: the unprompted budget resets, and queued nudges are dropped, because what they carry is
        // already in the voice's context and its answer to this turn will use it
        unsolicitedSpoken.clear();
        queue = queue.filter((r) => !r.unsolicited);
      }
      break;
    case "input_audio_buffer.speech_stopped":
      if (s.host) {
        if (keeper.turn && !keeper.stopped(ev.item_id || keeper.turn.id, ev.by === "app") && !s.thin) break; // an earlier turn's late end
        if (duckFor) liftDuck(s); // B173, B223: his sound is over and cut nothing so far: the line is heard in full again (his final words may still cut it)
        setState({ humanTalking: false });
        lastTurnEndAt = Date.now();
        clips = heldClips(clips, talkingSince, lastTurnEndAt); // nobody could have played meanwhile
        // an agent's clip was playing when the sound began: the words may be its own (hearFinal).
        // Never the host's own voice: that stops the moment a sound begins, so a sentence after it is the human's
        const t = keeper.turn;
        // B173 review: the ducked host's line too, so a final transcript that is its echo is never his turn
        const line = t?.over?.kind === "clip" || t?.over?.ducked ? { text: t.over.line(), on: t.cut || t.over.playing(), clip: t.over.kind === "clip" ? clip?.id : undefined } : null;
        if (t && line !== null) {
          turnLines.set(t.id, line);
          if (turnLines.size > 20) turnLines.delete(turnLines.keys().next().value!);
        }
        if (s.thin) {
          // v1.8 thin host: no realtime reply is coming, so nothing waits for one and no stall is asked about
          pump();
          break;
        }
        if (t) unsettle(t.id, lastTurnEndAt, line);
        armStallWatch(s);
        keeper.look();
        pump();
      }
      break;
    case "response.created":
      preempting.delete(s.id); // the replacement (or any later reply) plays normally
      if (s.host) cutUnheard = null; // S24 B319: a reply is being made again
      if (s.host && !duckFor) unduck(s); // B173
      if (fillerMuted === s.id && metaDraining === s.id) { /* B132: a meta reply's audio still drains: its own stop unmutes */ }
      else if (fillerMuted === s.id && fillerCut.get(s.id) !== ev.response?.id) fillerUnmute(true); // the redo is heard
      else if (fillerThinking === s.id && fillerCut.get(s.id) !== ev.response?.id) fillerThinking = null; // a continuation after the unmute
      lastResponseAt = Date.now();
      if (s.host) {
        hostResp = ev.response?.id || "";
        respFrom = lastResponseAt;
        respKind = askedKind;
        respTurn = replyTo && respFrom >= lastSaidAt ? replyTo.id : null; // S24 review 8: the turn this reply answers
        askedKind = null;
      }
      clearTimeout(stallTimer);
      // a response sees every item injected before it: nudges, replies and steer requests queued earlier for this voice
      // have nothing left to add (a steer that landed while the human talked rides on the answer, it never adds one)
      queue = queue.filter((r) => !absorbedBy(r, s.id, lastResponseAt));
      s.responding = true;
      s.transcript = "";
      s.interrupted = false;
      if (restMuted === s.id && ev.response?.id && s.resp.active?.id === ev.response.id) {
        // B172: the rest of the ask, with no words owed: whatever it says is not heard (B143's silence after a screen
        // change) and never reaches the other voices (review P3: after the reset above, so it stays interrupted)
        muteFiller(s, "rest");
      }
      restMuted = null;
      if (!floor) takeFloor(s.id); // the host's own auto-response
      {
        // a hold or steer landed while this response was being created: it is replaced before anyone hears it
        const why = s.resp.takeDeferred(Date.now());
        if (why) preempt(s, why);
      }
      sync();
      break;
    case "response.output_audio_transcript.delta":
      noteItem(ev.response_id, ev.item_id);
      if (fillerWhy === "ack" && fillerMuted === s.id && fillerCut.get(s.id) === s.resp.active?.id) ackFollowed = true; // B143
      s.transcript += ev.delta || "";
      {
        // the human's words the reply answers: the turn's final transcript, else what the captions heard of it
        const heard = replyTo?.words || "";
        // B157 review (P1): a reply already muted as "I can't" keeps that reason over its next deltas (its own mute made
        // the turn's redo "used", which would read it as a meta line and drop the hand-over)
        const keep = (fillerWhy === "cant" || fillerWhy === "rest") && fillerMuted === s.id && fillerCut.get(s.id) === s.resp.active?.id; // B172: so is the rest of an ask said with no words
        const why = keep ? null : hostGuard({ transcript: s.transcript, resp: s.resp.active, now: Date.now(), used: redoUsed(), host: s.host && !s.thin, playing: s.playing, heard, owed: owedReadBack, muted: getState().muted, names: agentNames(), director: hasDirector(), grace: unheardFor(holdTook(s)) });
        if (why) muteFiller(s, why);
        // B143: past its opener with no guard fired: its held audio may play now
        else if (openerHeld.has(s.id) && fillerMuted !== s.id && openerSettled(s.transcript)) letOpenerGo(s, "settled");
      }
      // muted, long, and still no tool: it is words only, so it is asked again without waiting for its end
      if (fillerCut.get(s.id) === s.resp.active?.id && s.resp.active && !s.resp.active.tool && s.transcript.length > FILLER_WORDS_CHARS) s.cancelResponse();
      break;
    case "response.output_audio_transcript.done":
      noteItem(ev.response_id, ev.item_id);
      if (s.host && !s.thin) {
        // B143: this item is all said: an acknowledgement and nothing else ("Understood.") is muted; never asked again,
        // unless the reply goes on in another item (ackFollowed)
        const why = fillerMuted === s.id ? null : hostGuard({ transcript: s.transcript, resp: s.resp.active, now: Date.now(), used: redoUsed(), host: true, playing: s.playing, heard: replyTo?.words || "", owed: owedReadBack, muted: getState().muted, names: agentNames(), done: true, director: hasDirector(), grace: unheardFor(holdTook(s)) });
        if (why) muteFiller(s, why);
        else if (fillerMuted !== s.id) {
          letOpenerGo(s, "done");
          if (!s.interrupted && replyTo && String(ev.transcript || s.transcript).trim()) spokeFor = replyTo.id; // B172 review: words heard for this turn
          if (!s.interrupted) hostAsked = /\?["'”’)\]]*\s*$/.test(String(ev.transcript || s.transcript));
        }
      }
      if (!s.interrupted && multi() && ev.transcript) broadcast(s.id, `[${nameOf(s.id)} said] ${ev.transcript}`, `said:${ev.item_id}`);
      break;
    case "response.output_item.done":
      if (ev.item?.type === "function_call") runEarly(s, ev.item); // B190: the screen changes now, not when the reply ends
      break;
    case "output_audio_buffer.started":
      // audio of a reply we just pre-empted (it raced the cancel): cut it before more than a syllable plays
      if (Date.now() - (preempting.get(s.id) ?? 0) < 1500) {
        s.send({ type: "output_audio_buffer.clear" });
        report(s, { type: "conn.preempt_audio", event_id: `pa_${Date.now()}` });
      }
      // a muted filler that was already done when its audio reached us
      else if (fillerMuted === s.id && !s.resp.active) s.send({ type: "output_audio_buffer.clear" });
      if (s.host) audioResp = s.resp.active?.id ?? audioResp; // B163 review: whose audio this is
      if (s.host && !hostAudioFrom) hostAudioFrom = Date.now(); // B120 (b): the first start of this uninterrupted playing
      if (s.host && (!s.playing || !hostLine)) hostLine = { from: performance.now(), audible: heard(s.id) }; // B263
      else if (s.host && hostLine && heard(s.id)) hostLine.audible = true;
      s.playing = true;
      if (s.host) voiceSince = Date.now();
      if (s.host && fillerMuted !== s.id && !pickingUp) {
        answeredAt = voiceSince;
        answerFrom = respFrom;
        hostHeardFor = replyTo?.id ?? "";
        carried = null; // B220: the host was heard after it
      }
      sync();
      break;
    case "output_audio_buffer.stopped":
    case "output_audio_buffer.cleared":
      if (s.host) creditHost(); // B120 (b)
      // B263: the line the host was saying, and when it stopped: its echo may come back as a turn begun just after
      if (s.host && s.playing && hostLine?.audible && s.transcript.trim()) { hostSaid.push({ from: hostLine.from, at: performance.now(), text: s.transcript }); if (hostSaid.length > 12) hostSaid.shift(); }
      if (s.host) hostLine = null;
      s.playing = false;
      if (s.host) unduck(s); // B173: nothing of a cut line is left to play at the low volume
      // B143 review: its last packets still play out here, muted (B163 review: the muted reply's own stop only, never a
      // newer reply's, which plays after it in the buffer)
      if (fillerMuted === s.id && audioResp === mutedResp) mutedDrainAt = Date.now();
      metaDrained(s); // B132: a muted meta reply's audio is over
      if (!s.resp.active) holdOpener(s); // B143: quiet again: the next reply's opener waits in the buffer (one being made already was not held)
      release(s.id);
      // B81: always look at the queue. A cleared reply's audio can start and be cleared once more after its floor was
      // given back; release() then has nothing to release, and the reply asked for meanwhile waited for an event that
      // never came (11 Dec 13:31:36, until the human spoke again 8 s later).
      setTimeout(pump, 0);
      sync();
      break;
    case "response.done": {
      s.responding = false;
      const r = ev.response || {};
      const calls = (r.output || []).filter((o: any) => o.type === "function_call");
      // S24 review 8: a call, or words, resolve the turn this reply was made for (never asked again)
      const spoke = !!s.transcript.trim() || (r.output || []).some((o: any) => o.type === "message" && String(o.content?.[0]?.transcript || "").trim());
      if (s.host && !s.thin && (calls.length || spoke) && hostResp === (r.id || hostResp)) resolveTurn(respTurn);
      if (calls.length) void runTools(s, calls); // first: it marks the session busy before the floor is released
      // S24 B319: completed with nothing in it, as the answer to his clear ask: asked once more, with his words
      else if (s.host && !s.thin && r.status === "completed" && !spoke && !s.playing && audioResp !== r.id && fillerCut.get(s.id) !== r.id) void retryEmpty(s, respKind, respFrom, respTurn);
      if (r.id && fillerCut.get(s.id) === r.id) fillerDone(s, calls.length);
      // acting on it, or choosing to say nothing, answers a turn as much as a word does
      else if (s.host && !pickingUp && (calls.length || r.status === "completed")) {
        answeredAt = Date.now();
        answerFrom = respFrom;
      }
      if (!s.playing) release(s.id); // empty, cancelled, failed or text-only: nothing will drain
      // B143: its audio still playing is let go (its words are all known and checked); nothing playing: held for the next
      if (s.playing) { if (fillerMuted !== s.id) letOpenerGo(s, "done"); }
      else holdOpener(s);
      sync();
      pump();
      break;
    }
    case "fermi.create_failed":
      // our response.create was refused (e.g. one already active): nothing of ours is pending
      if (!s.resp.active) s.responding = false;
      if (!s.responding && !s.playing) release(s.id);
      sync();
      pump();
      break;
    case "fermi.closed":
    case "fermi.lost":
      if (s.host) creditHost();
      s.responding = s.playing = false;
      release(s.id);
      break;
  }
}

/** The human says they are done (the "Done" under the orb): commit what was heard and answer it. For the case where
 *  keyboard or room noise keeps the turn open (dogfood #11). */
export function finishTurn() {
  const h = host();
  if (!h?.open || !getState().humanTalking) return;
  const t = keeper.turn;
  keeper.clear(); // the verdict is theirs
  if (t) takeTurn(t, "Done pressed");
  else {
    h.send({ type: "input_audio_buffer.commit" });
    setState({ humanTalking: false });
  }
  lastSaidAt = lastTurnEndAt;
  request(h.id, "now", { unsolicited: false, reason: "done" });
}

/** Hold: queued unprompted speech is dropped (its content is already in context). */
export function dropUnsolicited() {
  queue = queue.filter((r) => !r.unsolicited);
  clearTimeout(stallTimer);
  sync();
}

/** A typed message or a pick is a human turn too: the unprompted budget resets and stale nudges go. */
export function humanTurn() {
  quiet = null; // B143 review: a typed turn is a new turn; the silence of a spoken one is not its own
  rest = null; // B172: and the rest of a spoken ask is not owed any more
  dropCarried(); // B220 review: nor the host's carried part of it
  typedAt = Date.now();
  unsolicitedSpoken.clear();
  queue = queue.filter((r) => !r.unsolicited);
}

/** B63: quiet, a walkthrough, or an agent owns the human's ask: silence is the answer, not a forced "Mm-hm". */
function excused(s: VoiceSession, since: number) {
  if (quiet && since <= quiet.at) return true; // B143: that turn was not the host's
  const st = getState();
  const human = getIds().human;
  const hostNames = [nameOf(s.id), ...((participantConfig(st.config, s.id).aliases as string[] | undefined) ?? [])];
  return !!stallExcused({ quiet: st.quiet, walkthrough: st.walkthrough, tasks: st.tasks, host: s.id, hostNames, human, now: Date.now(), turn: latestTurn(st.turns, human, since) });
}

/** A finished human turn must get an answer: if none has started after STALL_MS with the floor free, ask for one. */
function armStallWatch(s: VoiceSession, ms = STALL_MS, since = Date.now()) {
  clearTimeout(stallTimer);
  stallTimer = setTimeout(() => {
    if (sessions.get(s.id) !== s || !s.open || lastResponseAt >= since || heldBy || keeper.turn) return;
    if (getState().humanTalking || anyoneSpeaking() || roomOver(getState().room) || getState().view.pause) return;
    if (excused(s, since)) return;
    console.warn("no response to the human's turn; asking for one");
    void api.rt([{ type: "conn.stall", event_id: `stall_${since}`, after_ms: ms } as never], s.id).catch(() => {}); // telemetry only
    request(s.id, "now", { unsolicited: false, reason: "stall" });
  }, ms);
}

/* B190 (16 Dec, Test 2): a muted filler held the screen change it came with until the whole muted reply was done, 0.8 to
   1.5 s. A call now runs the moment its arguments are complete (response.output_item.done); its output still reaches the
   voice with the batch at response.done, in order, so the conversation and the continuation are as before. */
const early = new Map<string, Promise<unknown>>();
// review P1: one after another, in the order the voice made them (a panel closed before Settings opens), as runTools did
let earlyTail: Promise<unknown> = Promise.resolve();
function runEarly(s: VoiceSession, c: { name?: string; arguments?: string; call_id?: string }) {
  if (!c.call_id || !c.name || toolCalls.has(c.call_id) || early.has(c.call_id) || s.thin || sessions.get(s.id) !== s) return;
  const { name, call_id } = c;
  const gone = { error: "the voice session ended before this call ran" };
  const p = earlyTail.then(() => beforeTool(s).catch(() => {})).then(() => {
    // review P2: the flush may outlast the session (a hang-up, a renewal): a call of an ended session never runs
    if (sessions.get(s.id) !== s) return gone;
    return api.tool(name, c.arguments || "{}", call_id, multi() ? s.id : undefined).then((r) => r.output);
  }).catch((e) => ({ error: String((e as Error)?.message || e) }));
  earlyTail = p;
  early.set(call_id, p);
  while (early.size > 50) early.delete(early.keys().next().value!);
}

/** The whole batch runs and every output is acknowledged before the continuation is requested (decision 9). */
async function runTools(s: VoiceSession, calls: { name: string; arguments?: string; call_id: string }[]) {
  const gen = stopGen;
  const live = () => sessions.get(s.id) === s;
  s.toolBatches++;
  let ran = 0;
  let failed = 0;
  let shown = 0; // B143: calls that only changed the screen, and did (B157: or whose result says nothing follows)
  const from = respFrom; // the reply that called them (B157 review: a quiet batch answers its turn)
  const greeting = s.host && respKind === "greet" && !s.transcript.trim(); // B213: the greeting, and no word of it yet

  try {
    if (calls.some((c) => !toolCalls.has(c.call_id))) await beforeTool(s).catch(() => {});
    for (const c of calls) {
      if (toolCalls.has(c.call_id) || !live()) continue;
      toolCalls.add(c.call_id);
      ran++;
      let output: unknown;
      const started = early.get(c.call_id); // B190: already running since its arguments were complete
      early.delete(c.call_id);
      try {
        output = started ? await started : (await api.tool(c.name, c.arguments || "{}", c.call_id, multi() ? s.id : undefined)).output;
      } catch (e) {
        output = { error: String((e as Error).message || e) };
      }
      const o = output as { ok?: unknown; error?: unknown; note?: unknown } | null;
      if (quietTool(c.name, o)) shown++;
      const rb = (output as { read_back?: unknown } | null)?.read_back;
      if (typeof rb === "string" && rb) expectReadBack(rb); // close_item asks for this line: the guard lets it through
      const item = { type: "function_call_output", call_id: c.call_id, output: typeof output === "string" ? output : JSON.stringify(output ?? null) };
      let out: Outcome = "rejected";
      for (let i = 0; i < 3 && out !== "ok" && live(); i++) out = await s.inject(`out:${c.call_id}`, item);
      if (out !== "ok") failed++;
    }
  } finally {
    s.toolBatches = Math.max(0, s.toolBatches - 1);
  }
  if (!live()) return;
  if (failed) {
    console.warn(`${failed} tool output(s) never reached ${s.id}`);
    showToast({ who: s.id, tone: "error", text: `${nameOf(s.id)} did not receive a tool result. Ask again, or press Stop.` });
    if (mutedReplyOver({ ackFailed: true })) thinkingDone(s.id); // B118: no continuation will be asked for
    return pump();
  }
  // B143: the screen changed and that is all it did: the change is the answer ("Done. The chat panel is closed." was a
  // second line for one click). No continuation is asked for, so nothing more is said.
  if (ran && gen === stopGen && shown === ran && shown === calls.length) {
    // B172: unless the ask had more in it ("close the side panel and open up the whiteboard"; "close the agenda, then
    // walk me through it"): the rest is asked for, with a private note of what is done
    // S24 review 11: the room's own controls (the time budget, the floor and recording dials) are counted the same way:
    // "Add five minutes and then open Usage" is two changes, and set_time_budget alone is not all of it
    const screen = s.host && !s.thin && calls.every((c) => SCREEN_TOOLS.has(c.name) || CONTROL_TOOLS.has(c.name));
    // B217 (Test 4, 12:14:58): Gemini acts on his audio before the final transcript lands, so the ask was judged on the
    // live captions' half sentence and "words owed" sent Conn talking after the screen change. On a Gemini host the
    // final words decide: waited for, at most FINAL_FOR_REST_MS, and the turn's own words are judged if it never comes
    // (an OpenAI host's transcript comes with its reply, as B172 was tuned on)
    if (screen && s.gemini && replyTo && !replyTo.final) {
      const turn = replyTo.id;
      const said = lastSaidAt;
      for (let t = 0; t < FINAL_FOR_REST_MS && replyTo?.id === turn && !replyTo.final && !getState().humanTalking; t += 50) await new Promise((r) => setTimeout(r, 50));
      if (!live() || gen !== stopGen) return pump();
      // review P1: he began another turn meanwhile: it decides; this batch reports nothing that could rule on it
      if (replyTo?.id !== turn || lastSaidAt !== said || getState().humanTalking) return pump();
    }
    const left = screen ? restOfAsk(calls, from) : null;
    if (left) {
      report(s, { type: "conn.rest", event_id: `rest_${calls[0]?.call_id}`, acts: left.acts, talk: left.talk, said: calls.map((c) => c.name).join(", ") });
      request(s.id, "tool", { unsolicited: false, reason: "rest", mute: !left.talk, note: restSteer(calls.map((c) => `${c.name} ${oneArgs(c.arguments)}`).join("; "), left) });
      return;
    }
    // B213: a greeting that only opened the agenda has not opened the call: Gemini Live calls show_agenda first and speaks
    // after its result (smoke test, 17 Dec). Its words are asked for once; any other screen change stays the answer
    if (greeting && !s.thin) {
      request(s.id, "tool", { unsolicited: false, reason: "opening" });
      return;
    }
    report(s, { type: "conn.quiet", event_id: `quiet_view_${calls[0]?.call_id}`, why: "view", ...(replyTo ? { item_id: replyTo.id } : {}), said: calls.map((c) => c.name).join(", ") });
    // B157 review: the turn is answered by what it did (a muted filler before it took the fillerDone path, which marks
    // nothing): nothing is owed for it, so no stall and no renewal carries it on
    if (s.host && !s.thin && !pickingUp) { answeredAt = Date.now(); answerFrom = Math.max(answerFrom, from); }
    if (fillerMuted === s.id) metaDrain(s); // a muted announcement before it: heard again once its audio is gone
    else if (mutedReplyOver({ replying: false, responding: s.responding, tools: s.toolBatches })) thinkingDone(s.id);
    return pump();
  }
  if (ran && gen === stopGen) request(s.id, "tool", { unsolicited: false });
  else pump();
}
/** B217: how long the rest of an ask waits for its final transcript (it lands 0.5 to 0.8 s after the ears' end) */
export const FINAL_FOR_REST_MS = 1500;
/* B172: the rest of a multi-part ask, after a screen change. One record per human turn: how many changes its calls
   made, whether an answer in words was heard for it, how many times the rest was asked. */
let rest: { turn: string; effects: number; n: number } | null = null;
let restMuted: string | null = null; // the voice whose next response is the muted rest (set when pump creates it)
let spokeFor = ""; // B172 review: the turn an answer in words was heard for (a reply's words nobody muted)
let typedAt = 0; // a typed turn: the spoken one before it is not owed more
function restOfAsk(calls: { name: string; arguments?: string }[], from: number): { acts: number; talk: boolean } | null {
  const turn = replyTo;
  const h = host();
  if (!turn?.words || !h || quietNow() || typedAt > lastSaidAt || from < lastSaidAt) return null;
  if (rest?.turn !== turn.id) rest = { turn: turn.id, effects: 0, n: 0 };
  rest.effects += calls.reduce((n, c) => n + callEffects(c.name, c.arguments), 0);
  if (rest.n >= REST_MAX) return null;
  const left = askLeft(turn.words, rest.effects, spokeFor === turn.id, hostNames(h));
  if (!left) return null;
  rest.n++;
  return left;
}
const oneArgs = (a?: string) => {
  try {
    const o = JSON.parse(a || "{}") as Record<string, unknown>;
    delete o.reason;
    return JSON.stringify(o).slice(0, 120);
  } catch { return ""; }
};

/** B143: the host's tools that only change what is on the human's screen (not show_agenda: the opening goes on to name
 *  the items and ask for agreement, B143 review) */
const VIEW_TOOLS = new Set(["set_view", "set_ui", "open_page", "show_board_section"]); // S18: moving the board is a view change too
/** A call whose result is the whole answer: a screen change that applied (B143), or one the room marks `no_reply` (B157:
 *  the agenda shown or closed again once agreed, a note of a turn that was another agent's). */
function quietTool(name: string, o: unknown): boolean {
  if (!o || typeof o !== "object") return false;
  const r = o as { ok?: unknown; error?: unknown; applied?: unknown; no_reply?: unknown };
  if (r.ok === false || r.error || r.applied === false) return false;
  // B260: a site that refuses being shown inside the room opened as a tab with Open in browser: one short line says so
  if ((r as { framable?: unknown }).framable === false) return false;
  return VIEW_TOOLS.has(name) || r.no_reply === true;
}

/** v1.4: the floor goes to the director or an agent with its own voice. The host goes silent at once: its queued
 *  requests (the hand_floor continuation, nudges) are dropped and its auto-response stays off, so it never says
 *  "X has it" after the call. `quiet`: from a snapshot, nothing to cancel. */
export function agentFloor(who: string, o: { quiet?: boolean } = {}) {
  heldBy = who;
  const h = host();
  // B220: the floor went to another agent before the host answered a turn that also asked the host: its part is carried
  if (h && !o.quiet && replyTo && !carried && answeredAt < lastSaidAt) carry(h, replyTo.id, replyTo.words);
  if (h) {
    queue = queue.filter((r) => r.session !== h.id);
    h.setAutoResponse(false);
    if (!o.quiet && (h.responding || h.resp.busy) && !h.playing) h.cancelResponse(); // a continuation nobody heard yet
    if (mutedReplyOver({ floorAway: true })) thinkingDone(h.id); // B118: a muted reply's continuation will not come
  }
  sync();
}

/** The floor is the host's again (the human named it, or the holder handed it back): it answers the turn that named it. */
export function floorBack(o: { quiet?: boolean } = {}) {
  if (!heldBy) {
    // the gate already opened (Conn named while quiet: "loud" lands before its permit) and the turn that named the host
    // is still unanswered: answer it now, not after the 6 s stall watch (9 Dec, two stalls)
    const h = host();
    if (h && !h.thin && !getState().humanTalking && askCarried(h)) return; // B220: its part of a turn that went elsewhere first
    if (!o.quiet && h && owesAnswer(lastTurnEndAt, lastResponseAt, getState().humanTalking)) request(h.id, "now", { unsolicited: false, reason: "floor back" });
    return;
  }
  heldBy = null;
  const h = host();
  if (h) {
    if (!floor && !holding()) h.setAutoResponse(true);
    if (!h.thin && !getState().humanTalking && askCarried(h)) { sync(); return; } // B220: its part of the turn, now
    if (!o.quiet) request(h.id, "now", { unsolicited: false, reason: "floor back" });
    // an agent gave the floor back and the human's last turn got nothing (its line was overtaken, 11 Dec 14:00:29):
    // nobody else is about to speak, so the host does not sit out the whole stall watch
    else if (owesAnswer(lastSaidAt, Math.max(lastResponseAt, answeredAt), getState().humanTalking)) armStallWatch(h, OWED_MS, lastSaidAt);
  }
  sync();
}
export const floorHeldBy = () => heldBy;

/** Set the host's gate to the server's floor as it is now, with nothing cancelled and nothing asked for: a host
 *  opening (join, rejoin, renewal) before it greets or answers anything (review v1.5 #4). */
export function syncFloor(gate: string | null) {
  if (gate) return agentFloor(gate, { quiet: true });
  heldBy = null;
  const h = host();
  if (h && !floor && !holding()) h.setAutoResponse(true);
  sync();
}

/** The server preempted a host response that started while the floor was gated (v1.4): cancel it, unless audio is
 *  already playing (then the human hears it, and barge-in is theirs). */
export function cancelHost(id?: string) {
  const h = host();
  if (!h || h.playing) return;
  if (id ? h.resp.active?.id === id && !h.resp.active.cancelled : h.responding || h.resp.busy) h.cancelResponse();
}

/** Floor grant from the server (SSE `floor { to }`): queued until the current speaker finishes. */
export function grant(to: string, reason?: string) {
  if (!sessions.has(to)) return;
  request(to, "grant", { unsolicited: false, reason });
}

export const hostId = () => host()?.id;

/** Mirror the scheduler into the store for the UI. */
function sync() {
  const playing = heardVoice(sessions.values(), fillerMuted); // B118: a muted filler's audio is nobody speaking
  const draining = [...sessions.values()].some((s) => s.playing);
  const responding = [...sessions.values()].some((s) => s.responding);
  const speakingId = clip ? clip.who : (playing?.id ?? null);
  const st = getState();
  const next = {
    voiceTalking: !!playing,
    directorTalking: !!clip,
    speakingId,
    responding,
    agentBusy: !!clip || draining || responding || queue.some((r) => !r.unsolicited || !st.view.pause),
  };
  if (Object.entries(next).some(([k, v]) => (st as unknown as Record<string, unknown>)[k] !== v)) setState(next);
}

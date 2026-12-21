// The human's turn, kept from the detector's start to a verdict (B93, B96): looked at every 50 ms, it decides through
// handover.ts when to close the turn, whether the words mean to cut the agent that is speaking, and whether anything was
// said that needs an answer. No DOM and no store: the scheduler gives it its senses and hands, and
// scripts/handover-bench.mjs drives the same class with recorded or live audio.
import { bargesIn, classifyTurn, HANDOVER, judgeTurn, mostlyEcho, saysSomething, wantsFinish, wordsOf, type Tuning, type TurnView, type Verdict } from "./handover.ts";

/** An agent was speaking when the sound began: its `line` around now, and whether it still plays. A `clip` plays on
 *  until words mean to stop it; so does a `voice` (the host's own) that the app ducked (B173: `playing` true), while one
 *  the realtime server already cut is never playing. `ducked`: the app lowered it on his first sound (the host's voice,
 *  B173; an agent's clip, B223), and the HOST_* thresholds cut it, the same for every voice. */
export type Over = { kind: "clip" | "voice"; line: () => string; playing: () => boolean; ducked?: boolean; step?: boolean };
/** S21 B298 (19 Dec: Codex's clip played on 1.6 s into the human's words, ducked): an agent's clip that is no presentation
 *  step (`step`: its own walkthrough's line) is held, silent where it stands, once this much unbroken voice is in the
 *  mic's level, about 0.3 s after his first sound, on any mic. A hold is not a cut: words (or B235, or the B173
 *  fallbacks) still cut it, and a sound that turns out to be no speech (a "yeah", a cough, its own echo on a laptop
 *  mic, which stops with it) lets it go on from where it stood when his sound ends, as the duck does (B93, B173). Once
 *  per clip. A presentation step keeps its tolerance (B235, B173). */
export const CLIP_HOLD_RUN_MS = 250;
export type HumanTurn = {
  id: string;
  startedAt: number;
  closedAt: number;
  /** the app closed it, not the detector */
  mine: boolean;
  final: string | null;
  over: Over | null;
  /** their words cut the agent */
  cut: boolean;
  /** an earlier turn has no answer yet: if this one turns out to be a noise, that answer is still due */
  owes: boolean;
  /** something was said in it */
  spoke: boolean;
  /** its final transcript is the agent's own line coming back */
  echo: boolean;
  askedAt: number;
  /** the captions' newest words of it and when they landed: kept here, the captions let go of a turn at its final */
  heard: string;
  lastWordAt: number;
  finished: boolean;
  /** the thin host's: the server takes the turn and answers it, only the agent that was speaking is looked after here */
  thin: boolean;
  /** B124: how long the mic's level heard a voice in it, and when it was last looked at */
  voiced?: number;
  lookedAt?: number;
  /** B235: when the unbroken run of voice now going on began (the level's), null: none; the longest run so far */
  runFrom?: number | null;
  /** its last strong sample (the run is runTo - runFrom) */
  runTo?: number | null;
  maxRun?: number;
  /** S21 B298: the clip was held for this turn (once) */
  held?: boolean;
};
export type Senses = {
  now: () => number;
  /** the live captions: writing words as they are spoken, and what they have of this turn */
  listening: () => boolean;
  /** live captions of any kind are connected, the ones that write after a pause included: speech will show in them */
  captions: () => boolean;
  heard: () => { text: string; lastWordAt: number; finished: boolean };
  /** the last moment the mic's level was a voice (null: not measured), and whether a voice stands out of the noise */
  voiceAt: () => number | null;
  clear: () => boolean;
  /** B235: the mic is at the mouth (no agent's line comes back into it): a run of voice may cut an agent */
  nearMic?: () => boolean;
  /** B235: the last moment the level was a strong voice (well over the floor); unset: voiceAt stands in */
  strongAt?: () => number | null;
  names: () => string[];
  patienceMs: () => number;
  /** B263: these words of the turn may be a line just said, misheard (handover.ts shortEcho, the scheduler's timing) */
  echoOf?: (t: HumanTurn, text: string) => boolean;
};
/** B263 review (P1): captions that look like the echo of a line just said wait at most this long after the turn closed
 *  for the final transcript, which decides (hearFinal); none by then, the captions decide as before */
export const ECHO_FINAL_WAIT_MS = 2500;
export type Hands = {
  /** ask the captions to finish their sentence */
  finish: () => void;
  /** close the turn now (the detector still holds it); calls back `stopped(id, true)` */
  take: (t: HumanTurn, v: Verdict) => void;
  /** the human means to cut the agent's clip */
  cut: (t: HumanTurn) => void;
  /** S21 B298: his voice goes on over an agent's clip that is no presentation step: hold it, silent, where it stands */
  hold?: (t: HumanTurn) => void;
  /** the verdict: `reply` (answer it) or `drop` (nothing was said) */
  judged: (t: HumanTurn, v: Verdict, text: string) => void;
};
/** without live captions, a sound this long over a clip is taken for speech (a blip is not: 9 Dec) */
export const BLIND_BARGE_MS = 900;
/** B124 (12 Dec 15:49:57 to 15:50:03): the captions wrote nothing of his first sentence for 5.7 s while the detector held
 *  his turn open and Codex talked on. A turn over a clip in which the captions have no word yet, but the detector and the
 *  mic's level both hear a voice, is speech once it has lasted this long with at least VOICED_MS of voice: the captions
 *  are behind, not the room silent. A cough, a "nice" or a breath is over sooner; a fan is under the level's floor; an
 *  echo of the agent has words in the captions, which decide as ever. */
export const SILENT_CAPTIONS_MS = 1500;
export const VOICED_MS = 1000;
/** B173 (16 Dec, Test 2, 22:11:08 and 22:13:36): a sound with no words began 1.5 s into Conn's line, the provider cleared
 *  its audio at once, and the turn came back empty. The host's voice is now ducked under a sound and cut like a clip: by
 *  words (the captions' first words, about 0.85 s behind the voice), or by a voice that goes on without them. Its
 *  thresholds are shorter than a clip's, because the ducked line is already out of his way and his question should not
 *  wait: with no captions, 700 ms of sound the level calls a voice (a cough or a "mm" is over by then); with captions
 *  live and still empty, 1.2 s of which 800 ms voiced (the captions trail the voice by at most about 1.2 s, HANDOVER.lagMs:
 *  real speech is cut by its words first, and a loud echo's words arrive in time to show it is the host's own line). An echo of the host has the host's words in the captions: it cuts nothing. */
export const HOST_BLIND_MS = 700;
export const HOST_SILENT_MS = 1200; // review: above the captions' lag (HANDOVER.lagMs), so an echo's words land first
export const HOST_VOICED_MS = 800;
/** B235: a gap in the level's voice longer than this ends a run (the level is looked at every 50 ms; a voice is 3 of 5
 *  samples, so one quiet sample inside a word never breaks it) */
export const RUN_GAP_MS = 150;

/** An empty final transcript beside live captions that did hear words: a question, or three words, are believed (10 of 59
 *  turns came back empty on 10 Dec); one or two are what a recognizer makes of a hum. */
export const believed = (captions: string, names: string[]) => wordsOf(captions).length >= 3 || classifyTurn(captions, names) === "ask";

export class TurnKeeper {
  turn: HumanTurn | null = null;
  private s: Senses;
  private h: Hands;
  private w: Tuning;
  constructor(senses: Senses, hands: Hands, tuning: Tuning = HANDOVER) {
    this.s = senses;
    this.h = hands;
    this.w = tuning;
  }

  /** The detector heard a sound. `owes`: the turn before it was never answered. */
  started(id: string, over: Over | null = null, owes = false, thin = false) {
    const prev = this.turn;
    this.turn = { id, startedAt: this.s.now(), closedAt: 0, mine: false, final: null, over, cut: false, owes: owes || !!(prev && (prev.spoke || prev.owes)), spoke: false, echo: false, askedAt: 0, heard: "", lastWordAt: 0, finished: false, thin };
  }
  /** The turn closed, by the detector or by us (`mine`). False: not the turn being kept (a late event for one we took). */
  stopped(id: string, mine = false): boolean {
    const t = this.turn;
    if (!t || t.id !== id || t.closedAt) return false;
    t.closedAt = this.s.now();
    t.mine = mine;
    return true;
  }
  final(id: string, text: string, echo = false) {
    if (this.turn?.id !== id) return;
    this.listen(this.turn); // the captions close the turn next, and its last word with it
    this.turn.final = echo ? "" : text.trim();
    this.turn.echo = echo;
  }
  /** Settled elsewhere (a reply already began, the call went down). */
  clear() {
    this.turn = null;
  }

  private listen(t: HumanTurn) {
    const h = this.s.heard();
    if (!h.text) return;
    t.heard = h.text;
    t.lastWordAt = h.lastWordAt;
    t.finished = h.finished;
  }

  /** B124: the captions have no word of this open turn, yet a voice has been heard in it long enough: speech. */
  private voiceUnwritten(t: HumanTurn, now: number, voiceAt: number | null, quick = false): boolean {
    // only captions that write words as they are spoken: silence in the ones that write after a pause means nothing
    return this.s.listening() && !t.closedAt && t.final === null && !t.heard.trim() && voiceAt !== null && now - voiceAt < this.w.voiceMs
      && now - t.startedAt >= (quick ? HOST_SILENT_MS : SILENT_CAPTIONS_MS) && (t.voiced ?? 0) >= (quick ? HOST_VOICED_MS : VOICED_MS);
  }

  /** B235: a ducked agent (Conn's voice, any agent's clip) is cut by an unbroken run of voice of `bargeRunMs` in the
   *  mic's level, before the captions have a word: Conn and the agents stop alike, about 0.5 s after his first sound.
   *  Not when the captions already hold words that do not cut it (the agent's own line heard back, a "yeah" along with
   *  it). Only with the mic at the mouth (AirPods, a headset): on a laptop's own mic the agent's line can come back loud
   *  into it, and its captions are what show it is an echo (B173), so the words and the HOST_* fallbacks decide there.
   *  B173 still holds: a sound that turns out to have no words picks the cut line up where it stopped (B93). */
  /** S21 B298: an unbroken run of voice of CLIP_HOLD_RUN_MS in the level, whatever the mic, and no words yet in the
   *  captions that do not cut (a "yeah" along with it, its own line heard back) */
  private holdRun(t: HumanTurn, line: string, names: string[]): boolean {
    if (t.closedAt || t.runFrom == null || t.runTo == null || t.runTo - t.runFrom < CLIP_HOLD_RUN_MS) return false;
    return !(t.heard.trim() && !bargesIn(t.heard, line, names, true));
  }

  private voiceRun(t: HumanTurn, now: number, line: string, names: string[], quick: boolean): boolean {
    const run = this.w.bargeRunMs ?? 0;
    if (!quick || !(run > 0) || t.closedAt || t.runFrom == null || t.runTo == null || t.runTo - t.runFrom < run || !this.s.nearMic?.()) return false;
    void now;
    if (t.heard.trim() && !bargesIn(t.heard, line, names, true)) return false;
    return true;
  }

  look(): void {
    const t = this.turn;
    if (!t) return;
    this.listen(t);
    const now = this.s.now();
    const names = this.s.names();
    const line = t.over?.line() ?? "";
    const listening = this.s.listening();
    const voiceAt = this.s.voiceAt();
    // B124: the voice heard in this turn so far, by the level: a look after which a new voiced sample came counts its time
    // (a silence between bursts counts nothing, review of B124)
    if (voiceAt !== null && !t.closedAt) {
      if (t.lookedAt && voiceAt > t.lookedAt) t.voiced = (t.voiced ?? 0) + Math.min(now - t.lookedAt, 100);
      t.lookedAt = now;
    }
    // B235: the run of strong voice going on now, unbroken (a gap over RUN_GAP_MS ends it)
    const strong = this.s.strongAt ? this.s.strongAt() : voiceAt;
    if (strong !== null && !t.closedAt && now - strong <= RUN_GAP_MS && strong >= t.startedAt - RUN_GAP_MS) { t.runFrom ??= Math.max(t.startedAt, strong - 50); t.runTo = strong; }
    else t.runFrom = t.runTo = null;
    // (review P2) the run ends at its last strong sample: the gap allowance bridges a dip inside it, never trailing silence
    if (t.runFrom != null && t.runTo != null) t.maxRun = Math.max(t.maxRun ?? 0, t.runTo - t.runFrom);
    if (t.over && !t.cut && t.over.playing()) {
      // B173: the host's ducked voice; B223: a ducked clip too (Conn and the agents stop alike); an unducked clip keeps B124's
      const quick = t.over.kind === "voice" || !!t.over.ducked;
      const meant = this.s.captions() || t.final !== null ? bargesIn(t.heard, line, names, true) || bargesIn(t.final ?? "", line, names) || this.voiceUnwritten(t, now, voiceAt, quick) || this.voiceRun(t, now, line, names, quick)
        : (!t.closedAt && now - t.startedAt >= (quick ? HOST_BLIND_MS : BLIND_BARGE_MS) && (voiceAt === null || voiceAt > t.startedAt)) || this.voiceRun(t, now, line, names, quick);
      if (meant) {
        t.cut = true;
        this.h.cut(t);
      } else {
        // S21 B298: an agent's clip that is no presentation step is held, silent, on a run of his voice (any mic)
        if (!t.held && t.over.kind === "clip" && t.over.ducked && !t.over.step && this.holdRun(t, line, names)) { t.held = true; this.h.hold?.(t); }
        if (!t.closedAt) return; // the agent plays on (or waits, held), and so far nobody spoke over it
      }
    }
    // the agent still has the floor: a "yeah", a hum and an echo are no turn, and only the final transcript says whether
    // anything else was in it (answered once the agent is done)
    const along = !!t.over && !t.cut && t.over.playing();
    // the line was over, or cut, before the sound was: a short sentence is the human's, a long one may be the line itself
    const line0 = (t.over?.kind === "clip" || t.over?.ducked) && !along ? line : ""; // B173 review: the ducked host's line is an echo source too
    const text = along || t.echo || mostlyEcho(t.heard, line0, names) || (t.final === "" && !believed(t.heard, names)) ? "" : t.heard;
    const view: TurnView = { startedAt: t.startedAt, closedAt: t.closedAt, mine: t.mine, text, lastWordAt: text ? t.lastWordAt : 0, finished: t.finished,
      final: t.final === null || (t.final === "" && text) ? null : t.echo || (along && !saysSomething(t.final, line, names)) || mostlyEcho(t.final, line0, names) ? "" : t.final, witness: listening, voiceAt, clear: this.s.clear(), names };
    if (t.thin) {
      if (!t.closedAt || (t.final === null && now - t.closedAt < this.w.finalMs)) return;
      const nothing = classifyTurn(view.final || text, names) === "none";
      this.turn = null;
      return this.h.judged(t, { act: nothing ? "drop" : "reply", cls: "none", why: "the server answers" }, view.final || text);
    }
    // B263 review (P1): no reply on captions that may be a line just said: the final transcript is judged first
    if (t.final === null && text && (!t.closedAt || now - t.closedAt < ECHO_FINAL_WAIT_MS) && this.s.echoOf?.(t, text)) return;
    let v = judgeTurn(view, now, this.s.patienceMs(), this.w);
    if (v.cls !== "none") t.spoke = true;
    if (v.act === "wait") {
      if (wantsFinish(view, now, this.w) && (!t.askedAt || t.lastWordAt > t.askedAt + this.w.lagMs)) {
        t.askedAt = now;
        this.h.finish();
      }
      return;
    }
    if (v.act === "take") {
      this.h.take(t, v);
      if (this.turn === t && t.closedAt) this.look(); // an ask is answered in the same breath
      return;
    }
    const said = t.closedAt && view.final ? view.final : text;
    if (v.act === "drop" && t.owes) v = { act: "reply", cls: v.cls, why: "the turn before it has no answer yet" };
    this.turn = null;
    this.h.judged(t, v, said);
  }
}

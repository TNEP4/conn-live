// The call: orb stage, captions, the dock, and the pieces the live pill reuses.
import { ArrowLineUpIcon, ChalkboardSimpleIcon, CheckIcon, CircleNotchIcon, ClosedCaptioningIcon, MicrophoneIcon, MicrophoneSlashIcon, PauseIcon, PhoneXIcon, PlayIcon, StopIcon, XIcon } from "@phosphor-icons/react";
import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuSeparator } from "@ui-sdk/react/menu";
import { Toggle, ToggleIcon } from "@ui-sdk/react/toggle";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "@ui-sdk/react/toolbar";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api } from "@/lib/api";
import { visibleArtifacts } from "@/lib/artifact-kind";
import { levels, signal } from "@/lib/audio";
import { memberOf, useIds, useRoster } from "@/lib/roster";
import { getState, subscribe, useStore, type CaptionTurn } from "@/lib/store";
import { DONE_AFTER_MS, doneSlot, doneWhere, mutedLine } from "@/lib/mic-status";
import type { DirectorStatus } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CAPTION_HOLD_MS, PREVIOUS_HOLD_MS, captionSettled } from "@/lib/caption-fade";
import { useInk } from "@/lib/ink";
import { CAPTION_LABEL, focusArtifact, setCaptionsMode, setCaptionsVisible, setLayout } from "@/lib/view";
import { connect, requestEnd, transcriptionEnabled } from "@/lib/voice";
import { holdByHuman, muteByHuman, stopByHuman } from "@/lib/ui";
import { finishTurn } from "@/lib/voice/scheduler";
import { changeLine, sameDials } from "@/lib/room-mode";
import { CrewOrbit, MiniOrb, bodyOf, useCrewMembers } from "./crew";
import { FOOT, HOST_SCALE, crewSizeFor, hostBoxFor, orbLabelTop } from "@/lib/crew";
import { CSS_MS } from "@/lib/spring";
import { onFrame } from "@/lib/motion";
import { AMBIENT_FPS, pacer, writer } from "@/lib/pace";
import { Stay, useEdges, useGlide, useLast, useStay } from "./motion";
import { StableLines } from "./words";
import { heardSoFar } from "@/lib/caption-pace";
import { HostPresence, nameColor } from "./presence";
import { StatusIcon } from "./status-icon";
import { HOST_DOING, hostOwnsStatus } from "@/lib/status-label";

/* ------------------------------------------------------------------ state */

type CallState = "idle" | "listening" | "thinking" | "speaking" | "asleep";
const HUMAN_TINT = "var(--live)";
const DIRECTOR_TINT = "var(--director)";
const MUTED_TINT = "var(--muted-foreground)";

export function useCallState() {
  const conn = useStore((s) => s.conn);
  const ended = useStore((s) => s.ended);
  const speakingId = useStore((s) => s.speakingId);
  const directorTalking = useStore((s) => s.directorTalking);
  const floorHolder = useStore((s) => s.floorHolder);
  const quiet = useStore((s) => s.quiet);
  const humanTalking = useStore((s) => s.humanTalking);
  const thinking = useStore((s) => s.thinking);
  const muted = useStore((s) => s.muted);
  const held = useStore((s) => s.held);
  const thinHost = useStore((s) => s.hostMode === "thin");
  const busy = useStore((s) => s.presence.director === "busy");
  const roster = useRoster();
  const ids = useIds();
  let state: CallState;
  let label: string;
  let short: string;
  let whoId: string | null = null;
  let color = MUTED_TINT;
  if (conn === "ready" || conn === "connecting") {
    state = "idle";
    label = short = conn === "connecting" ? "Connecting" : "Ready";
    whoId = ids.host;
  } else if (conn === "paused" || conn === "ended") {
    state = "asleep";
    label = short = ended || conn === "ended" ? "Session ended" : "Paused";
    whoId = ids.host;
  } else if (held) {
    // on hold the mic is off and nobody speaks: it never says "Listening" (design board, 10 Dec)
    state = "asleep";
    label = "On hold";
    short = "on hold";
    whoId = ids.host;
  } else if (directorTalking || (speakingId && speakingId === ids.director)) {
    // an aloud clip: the speaker is whoever said it (room.say by), the director only when it was the director's
    // (v1.4: a roster agent's line showed in the director's orb, "Claude is speaking" over another agent's voice)
    const who = directorTalking && speakingId ? speakingId : ids.director;
    state = "speaking";
    whoId = who;
    short = "speaking";
    label = `${memberOf(roster, who).name} is speaking`;
    color = who === ids.director ? DIRECTOR_TINT : memberOf(roster, who).color;
  } else if (speakingId) {
    state = "speaking";
    whoId = speakingId;
    short = "speaking";
    label = `${memberOf(roster, speakingId).name} is speaking`;
    color = memberOf(roster, speakingId).color;
  } else if (floorHolder) {
    // v1.4: the director or an agent holds the floor (hand_floor): its orb, its colour, the host quiet
    state = "idle";
    whoId = floorHolder;
    short = "has the floor";
    label = `${memberOf(roster, floorHolder).name} has the floor`;
    color = floorHolder === ids.director ? DIRECTOR_TINT : memberOf(roster, floorHolder).color;
  } else if (quiet && !thinking) {
    // v1.4 quiet mode: the voice listens and speaks only when named, or for a result the human asked for
    state = "asleep";
    whoId = ids.host;
    short = "quiet";
    label = `${memberOf(roster, ids.host).name} is listening quietly`;
  } else if (thinking) {
    state = "thinking";
    label = "Thinking";
    short = "thinking";
    whoId = ids.host;
  } else if (muted) {
    state = "asleep";
    label = "You're muted";
    short = "muted";
    whoId = ids.human;
  } else {
    state = "listening";
    label = thinHost ? "Listening (thin host)" : "Listening"; // v1.8: no realtime voice; the server routes and speaks
    short = "listening";
    whoId = ids.human;
    if (humanTalking) color = HUMAN_TINT;
  }
  if (state === "listening") color = HUMAN_TINT;
  // (9 Dec) Conn's own states (Thinking, quiet, Ready) once took the director's colour while it worked: read as
  // Claude thinking. The director's work has its own line below the orb; these stay neutral.
  void busy;
  const aloud = state === "speaking" && (directorTalking || whoId === ids.director);
  return { state, label, short, whoId, whoName: whoId ? memberOf(roster, whoId).name : "", color, conn, aloud };
}

/** B197 (S15: Conn's caption should look like the other agents'): every voice but the human's carries its orb and
 *  its name above its words, in its own colour (Conn: its own bright blue, the one its name has in the chat). Only the
 *  human's caption has no tag. */
const tagged = (t: CaptionTurn | undefined, human: string) => !!t && t.who !== human;
/** the colour a caption is written in: the human in ink; an agent as its name is everywhere; Conn in its own blue
 *  (its glass's pale text read as the human's words) */
function useCaptionColor() {
  const roster = useRoster();
  const ids = useIds();
  const dark = useStore((s) => s.dark);
  const ink = useInk();
  return (who: string): string | undefined => {
    if (who === ids.human) return undefined;
    const m = memberOf(roster, who);
    return who === ids.host ? ink(m.color) : nameColor(m, false, dark);
  };
}
function CaptionTag({ who, small, still }: { who: string; small?: boolean; /** its caption has faded: the orb stops drawing (its place stays) */ still?: boolean }) {
  const roster = useRoster();
  const m = memberOf(roster, who);
  const ids = useIds();
  const color = useCaptionColor()(who);
  // B227 (Test 5): bigger, with more room between the orb and the name
  const size = small ? 20 : 30;
  return (
    <span className={cn("inline-flex items-center font-medium tracking-tight", small ? "gap-2 text-[12.5px]" : "gap-2.5 text-[16px]")} style={{ color }} data-testid="caption-tag" data-caption-tag={who} data-still={still ? "" : undefined}>
      {still ? <span aria-hidden className="shrink-0" style={{ width: size, height: size }} /> : <MiniOrb m={m} state="speaking" size={size} voice={who === ids.host} />}
      {m.name}
    </span>
  );
}

/* ------------------------------------------------------------------ captions */

/** An open line shows the live-captions words while the human talks (else the host's own deltas); the host's final
 * transcript replaces them. A long monologue shows its latest lines (the oldest roll off the top, B174), not a wall.
 * The words come with single spaces, so a line's characters line up with the whole (lib/caption-lines.ts). */
const norm = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
const shownText = (t: CaptionTurn) => norm(t.done ? t.text : t.interim || t.text);

/** B174: an agent's line as far as its voice has got (lib/caption-pace.ts), ticking while the voice speaks. A line
 *  without a voice clock (the human's, an observer's copy) is what it is. */
function usePaced(t: CaptionTurn): { text: string; pacing: boolean } {
  const pacing = !!t.pace && !t.pace.over;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!pacing) return;
    const i = setInterval(() => tick((n) => n + 1), 80);
    return () => clearInterval(i);
  }, [pacing]);
  if (!pacing) return { text: shownText(t), pacing };
  return { text: norm(heardSoFar(t, Date.now()).text), pacing };
}

const splitPartial = (t: CaptionTurn) => {
  if (t.done) return { final: t.text, partial: "" };
  const text = shownText(t);
  const m = /^([\s\S]*[.!?…])(\s+[\s\S]*)?$/.exec(text);
  if (!m) return { final: "", partial: text };
  return { final: m[1], partial: (m[2] || "").trimStart() };
};

/** How much of an open line is settled: whole sentences, and everything but its two newest words (they may still change). */
const said = (t: CaptionTurn) => Math.max(splitPartial(t).final.length, /\S+\s+\S+\s*$/.exec(shownText(t))?.index ?? 0);

/** what a line cut off ends with */
const CUT_TEXT = " (cut off)";

/** caption colour: the human in ink, every agent in its own colour (B197: Conn in its own blue) */
function useTone() {
  const color = useCaptionColor();
  return (who: string) => {
    const c = color(who);
    return c ? { color: c } : undefined;
  };
}

function useCaptionTurns() {
  const turns = useStore((s) => s.turns);
  const mode = useStore((s) => s.captionsMode);
  const human = useIds().human;
  // v1.10: whose words (10 Dec test: only the human's own caption, to check the transcription is working well)
  const visible = turns.filter((t) => (t.text || !t.done) && (mode === "both" || (mode === "me") === (t.who === human)));
  const current = visible[visible.length - 1];
  // the human is talking and no words exist yet (live captions off, failed or still connecting): never a bare cursor
  const listening = !!current && current.who === human && !current.done && !shownText(current);
  return { current, listening };
}

/** B35, 10 Dec: 0 both lines shown, 1 the dimmed previous line faded, 2 all faded. A few seconds after the newest line's
 *  speaker stops (lib/caption-fade.ts); back at once when anyone it shows speaks again or the line changes. */
function useCaptionFade(current: CaptionTurn | undefined): 0 | 1 | 2 {
  const human = useIds().human;
  const humanTalking = useStore((s) => s.humanTalking);
  const speaking = useStore((s) => !!s.speakingId || s.directorTalking);
  const settled = captionSettled(current, { human, humanTalking, speaking });
  const sig = `${settled}\n${current?.id ?? ""}\n${current?.text.length ?? 0}`;
  const [phase, setPhase] = useState<0 | 1 | 2>(0);
  const [seen, setSeen] = useState(sig);
  if (seen !== sig) {
    // during render, not in an effect: the line is back on the very frame its speaker starts again
    setSeen(sig);
    setPhase(0);
  }
  useEffect(() => {
    if (!settled) return;
    const a = setTimeout(() => setPhase(1), PREVIOUS_HOLD_MS); // 1: no caption shows it since B227 (no line above)
    const b = setTimeout(() => setPhase(2), CAPTION_HOLD_MS);
    return () => (clearTimeout(a), clearTimeout(b));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
  return phase;
}

const LISTEN_BARS = [6, 11, 16, 12, 8];
/** The fallback while the human talks and no words exist yet: the mic level and "listening...". */
function Listening({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2 align-middle text-muted-foreground/60", className)}>
      <LevelBars heights={LISTEN_BARS} />
      <span>listening...</span>
    </span>
  );
}

/** A caption line is one thing (B101): it is said large, then steps up and back to make room for the next one, or goes to
 *  the floating line when the call is minimised. `size` is its letters, so it shrinks on the way and is never swapped. */
const LINE = { lg: 24, sm: 15, float: 17 };
const lineBody = (t: CaptionTurn) => `caption:${t.id}`;
const letters = (px: number) => ({ size: () => px, rows: (el: HTMLElement) => Math.round(el.offsetHeight / (px * 1.4)) });

/** The newest line. Rows roll up from below as it grows; the lines already shown stay as they are (B174), and an
 *  agent's words come as its voice says them. */
function Current({ turn, big, listening }: { turn: CaptionTurn; big: boolean; listening: boolean }) {
  const tone = useTone();
  const px = big ? LINE.lg : LINE.sm;
  const done = useDoneTail(turn);
  const ref = useGlide<HTMLDivElement>({ body: lineBody(turn), feel: "word", track: "bottom", ...letters(px), arrive: "rise" });
  const rows = useGlide<HTMLDivElement>({ roll: true, feel: "word" });
  const { text, pacing } = usePaced(turn);
  return (
    // subtitles (10 Dec test): at most three lines, the oldest clipped off the top so the newest words always show
    <div ref={ref} className={cn("flex flex-col justify-end overflow-hidden", big ? "max-h-[calc(3*1.375*24px)]" : "max-h-[calc(3*1.375*15px)]")}>
    <div ref={rows} className={cn("leading-snug", big ? "text-[24px] font-medium tracking-tight" : "text-[15px] font-medium")}>
      {listening ? (
        <Listening />
      ) : (
        // B227: the caption is only read; the human's last line is corrected in the chat (chat.tsx SpokenLine)
        <div style={tone(turn.who)}>
          <StableLines text={text} said={turn.done || pacing ? undefined : said(turn)} style={tone(turn.who)} caret={!turn.done || pacing} tail={done ? <DoneTail /> : turn.cut && !pacing ? <span className="text-muted-foreground/55"> (cut off)</span> : undefined} tailText={done ? DONE_TEXT : CUT_TEXT} />
        </div>
      )}
    </div>
    </div>
  );
}

export function Captions({ size = "lg" }: { size?: "lg" | "sm" }) {
  const { current, listening } = useCaptionTurns();
  const phase = useCaptionFade(current);
  const human = useIds().human;
  const big = size === "lg";
  if (!current) return null;
  // B227 (Test 5, 13:43:06): no line above the current one any more (the human's last line is corrected in the chat);
  // the speaker's orb and name are larger. B339 (S24 test, 21 Dec: "we need to reduce it a bit"): the air under them is
  // about half what B227 gave (mb-1 under the big tag, mb-0.5 under the small one; the line's own leading adds the rest).
  // A faded line keeps its room (nothing jumps); it fades out slowly and comes back at once (duration-0)
  return (
    <div data-caption-phase={phase} className={cn("mx-auto w-full text-center transition-opacity", big ? "max-w-3xl" : "max-w-md", phase === 2 ? "opacity-0 duration-700" : "duration-0")} aria-live="polite">
      {/* B197: an agent's line, Conn's too, wears its orb and name above its words; the human's has none */}
      {tagged(current, human) && <div key={`tag:${current.who}`} className={cn("m-fade", big ? "mb-1" : "mb-0.5")} data-caption-tag-row=""><CaptionTag who={current.who} small={!big} still={phase === 2} /></div>}
      <Current key={current.id} turn={current} big={big} listening={listening} />
    </div>
  );
}

/** When the orb is minimised: one floating glass subtitle line, above whatever owns the bottom edge. */
export function FloatingCaption({ bottom, shown }: { bottom: number; shown: boolean }) {
  const { current } = useCaptionTurns();
  const on = useStore((s) => s.captionsOn);
  const show = shown && on && !!current && !!(current.text || !current.done);
  const turn = useLast(current);
  return <Stay show={show} data-floating-caption="" className="m-out pointer-events-none absolute inset-x-0 z-30 flex justify-center px-8" style={{ bottom }}>{turn && <FloatingLine turn={turn} />}</Stay>;
}
function FloatingLine({ turn }: { turn: CaptionTurn }) {
  const phase = useCaptionFade(turn);
  const glass = useEdges<HTMLDivElement>();
  return (
    <div data-caption-phase={phase} className={cn("relative max-w-3xl px-5 py-2.5 text-center text-[17px] font-medium leading-snug transition-opacity", phase === 2 ? "opacity-0 duration-500" : "duration-0")}>
      <div ref={glass} className="m-fade absolute inset-0 rounded-2xl border border-foreground/[0.06] bg-background/70 shadow-[0_10px_40px_-16px_rgb(0_0_0/0.3)] backdrop-blur-2xl" aria-hidden />
      <FloatingWords key={turn.id} turn={turn} still={phase === 2} />
    </div>
  );
}
function FloatingWords({ turn, still }: { turn: CaptionTurn; still?: boolean }) {
  const tone = useTone();
  const { listening } = useCaptionTurns();
  const human = useIds().human;
  const ref = useGlide<HTMLDivElement>({ body: lineBody(turn), feel: "word", track: "bottom", ...letters(LINE.float), arrive: "rise" });
  const rows = useGlide<HTMLDivElement>({ roll: true, feel: "word" });
  const { text, pacing } = usePaced(turn);
  const done = useDoneTail(turn);
  return (
    // two lines at most: the newest words always show. An agent line's tag sits above them, outside the rows that roll
    // (review S14: inside them it rolled away with the first line)
    <div className="relative">
    {tagged(turn, human) && (
      <div className="mb-0.5" data-caption-tag-row="">
        <CaptionTag who={turn.who} small still={still} />
      </div>
    )}
    <div ref={ref} className="relative flex max-h-[calc(2*1.375*17px)] flex-col justify-end overflow-hidden">
    <div ref={rows}>
      {listening ? <Listening /> : <StableLines text={text} said={turn.done || pacing ? undefined : said(turn)} style={tone(turn.who)} caret={pacing} room={floatRoom} tail={done ? <DoneTail /> : turn.cut && !pacing ? <span className="text-muted-foreground/60"> (cut off)</span> : undefined} tailText={done ? DONE_TEXT : CUT_TEXT} />}
    </div>
    </div>
    </div>
  );
}
/** the floating line hugs its words: its lines may take the width of the window's middle (max-w-3xl, less its padding) */
const floatRoom = (el: HTMLElement) => {
  const band = el.closest<HTMLElement>("[data-floating-caption]");
  const cs = band && getComputedStyle(band);
  const avail = band ? band.clientWidth - parseFloat(cs!.paddingLeft) - parseFloat(cs!.paddingRight) : innerWidth - 64;
  return Math.min(avail, 768) - 40;
};

/* ------------------------------------------------------------------ orb stage */

/** the line under Conn stays inside the orbit: it wraps before it reaches an agent beside it */
const UNDER = "max-w-[15.5rem] text-balance leading-snug";
export function StatusExtra() {
  const presence = useStore((s) => s.presence);
  const transcription = useStore((s) => s.config.transcription?.enabled !== false);
  const multi = useIds().voices.length > 1;
  const conn = useStore((s) => s.conn);
  const err = useStore((s) => s.connError);
  const control = useStore((s) => s.control);
  const director = useStore((s) => s.names.director);
  // v1.5 crew: the director has its own orb on the orbit with its status under it, so the line under Conn would only
  // repeat it, and it ran under the neighbouring agent's label (9 Dec QA shots)
  const crewIds = useCrewMembers().map((m) => m.id);
  const directorId = useIds().director;
  const directorInCrew = crewIds.includes(directorId);
  const directorStatus = useStore((s) => s.directorStatus);
  const held = useStore((s) => s.held);
  const dialChange = useDialChange();
  const now = useNow(directorStatus ? 15000 : 0);
  const doneHere = useDonePlace().place === "status";
  const { label } = useCallState();
  const muted = useStore((s) => s.muted);
  useStatusHost(); // this line is on screen: the Done that has no caption sits here, not in the pill
  if (err && conn !== "live") return <span className={cn(UNDER, "text-destructive")}>{err}</span>;
  if (control === "other" && conn !== "live") return <span className="text-muted-foreground">Watching from another tab</span>;
  if (conn === "ready") return <span className="text-muted-foreground">Press the mic to join</span>;
  if (held && conn === "live") return <span className={cn(UNDER, "text-muted-foreground")}>The mic is off and nobody speaks until you press Resume</span>;
  if (conn === "paused") return <span className={cn(UNDER, "text-muted-foreground")}>Everything is kept. Press the mic to come back</span>;
  // S23 (R1): the Done the caption cannot show (the pill it was before S22)
  if (doneHere && conn === "live")
    return (
      <button type="button" onClick={() => finishTurn()} aria-label="Done: end my turn" data-still-hearing="" data-done-under=""
        className="rounded-full border bg-background px-2.5 py-0.5 text-[12px] font-medium text-foreground hover:bg-muted">
        Done
      </button>
    );
  // S22 (21 Dec test: the room said muted twice): Conn's own line says "You're muted" in grey. S23 (R5): that label
  // loses to speaking, thinking and the floor holder, so then this line says it (never both). S23 review: a dial change's
  // 4 s line never hides it: both show, the dial line above
  const mutedEl = mutedLine({ muted, live: conn === "live", held, label }) ? <span className={cn(UNDER, "text-muted-foreground")} data-muted-line="">You're muted</span> : null;
  if (dialChange && conn === "live") {
    const dial = <span className={cn(UNDER, "text-muted-foreground")} data-dial-change="" aria-hidden>{dialChange}</span>;
    return mutedEl ? <span className="flex flex-col items-center gap-0.5" data-dial-and-muted="">{dial}{mutedEl}</span> : dial;
  }
  if (mutedEl) return mutedEl;
  const live = directorInCrew ? null : directorLine(directorStatus, director, now);
  if (live)
    return (
      <span className="flex max-w-[26rem] items-center gap-1.5 opacity-90" style={{ color: DIRECTOR_TINT }} title={directorStatus?.note}>
        {live.done ? <CheckIcon size={12} weight="bold" className="shrink-0" /> : <CircleNotchIcon size={12} className="shrink-0 animate-spin" />}
        <span className="truncate">{live.text}</span>
      </span>
    );
  if (presence.director === "busy" && !directorInCrew)
    return (
      <span className="flex max-w-[26rem] items-center gap-1.5 opacity-90" style={{ color: DIRECTOR_TINT }} title={presence.activity}>
        <CircleNotchIcon size={12} className="shrink-0 animate-spin" />
        <span className="truncate">{humanActivity(presence.activity, director, presence.jobs)}</span>
      </span>
    );
  if (!transcription && conn === "live") return <span className={cn(UNDER, "text-muted-foreground")}>Transcription is off{multi ? ": other voices and the director can't hear your words" : ": the director can't read what you say"}</span>;
  return null;
}

/** The director's own status (director.status): working states stay up to 15 minutes, a delivery for 2. */
const STATE_VERB: Record<string, string> = { reading: "is reading", thinking: "is thinking", writing: "is writing" };
export function directorLine(st: DirectorStatus | null, director: string, now: number): { text: string; done: boolean } | null {
  if (!st?.at) return null;
  const age = now - Date.parse(st.at);
  if (st.state === "delivered" && age < 120_000) return { text: `${director} delivered${st.note ? ` ${st.note}` : ""}`, done: true };
  if (STATE_VERB[st.state] && age < 15 * 60_000) return { text: `${director} ${STATE_VERB[st.state]}${st.note ? ` · ${st.note}` : ""}`, done: false };
  return null;
}
/** S22 (21 Dec test, on "Still hearing you · Done": should it stay?): the escape hatch stays, the line goes. After
 *  15 s of the human's voice (noise can hold a turn open), a small Done sits at the end of their words in the caption.
 *  S23 (R1): when the caption cannot show it (captions off, the agents' only, "listening...", transcription off: the
 *  stuck turns themselves) it sits under Conn instead (lib/mic-status.ts doneWhere): one Done on screen, never two. */
const DONE_TEXT = "  Done";
/** when the human's voice began (0: not talking). A module ref, not a component's (S23 review): a caption that remounts
 *  (the orb minimised, the line handed to the floating caption) keeps the time already run. */
let talkingSince = 0;
subscribe(() => {
  const on = getState().humanTalking;
  if (!on) talkingSince = 0;
  else if (!talkingSince) talkingSince = Date.now();
});
/** his voice has run DONE_AFTER_MS on a live call */
function useDoneDue() {
  const talking = useStore((s) => s.humanTalking);
  const live = useStore((s) => s.conn === "live");
  const [, tick] = useState(0);
  if (talking && !talkingSince) talkingSince = Date.now();
  const left = talking ? DONE_AFTER_MS - (Date.now() - talkingSince) : Infinity;
  const waiting = talking && left > 0;
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => tick((n) => n + 1), left);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);
  return live && talking && left <= 0;
}
/** where the Done goes now: the caption's line, under Conn, in the live pill (S23 review: the orb minimised, Conn's line
 *  is not drawn), or nowhere */
function useDonePlace() {
  const due = useDoneDue();
  const { current, listening } = useCaptionTurns();
  const captionsOn = useStore((s) => s.captionsOn);
  const human = useIds().human;
  const statusShown = useStatusShown();
  return { place: doneSlot(doneWhere({ due, captionsOn, current, words: !listening, human }), statusShown), id: current?.id };
}
/** S23 review: how many of Conn's status lines (StatusExtra) are on screen. The orb column is unmounted in Focus and
 *  Review, and the phone draws its own: counting the mounted ones says where the Done can go. */
let statusHosts = 0;
const statusSubs = new Set<() => void>();
const statusChanged = () => { for (const f of statusSubs) f(); };
function useStatusHost() {
  useEffect(() => {
    statusHosts += 1; statusChanged();
    return () => { statusHosts -= 1; statusChanged(); };
  }, []);
}
const useStatusShown = () => useSyncExternalStore((f) => { statusSubs.add(f); return () => void statusSubs.delete(f); }, () => statusHosts > 0);
/** S23 review: the Done in the live pill, when neither the caption nor Conn's line can show it (lib/mic-status.ts doneSlot) */
export function PillDone() {
  const here = useDonePlace().place === "pill";
  const live = useStore((s) => s.conn === "live");
  const held = useStore((s) => s.held);
  if (!here || !live || held) return null;
  return (
    <button type="button" onClick={() => finishTurn()} aria-label="Done: end my turn" data-still-hearing="" data-done-pill=""
      className="relative h-7 shrink-0 rounded-full border bg-background px-2.5 text-[12px] font-medium text-foreground hover:bg-muted">
      Done
    </button>
  );
}
function useDoneTail(turn: CaptionTurn) {
  const { place, id } = useDonePlace();
  return place === "caption" && id === turn.id;
}
function DoneTail() {
  return (
    <button type="button" onClick={() => finishTurn()} aria-label="Done: end my turn" data-still-hearing=""
      className="pointer-events-auto ml-3 inline-flex h-6 -translate-y-[0.15em] items-center rounded-full border bg-background px-2.5 align-middle text-[12px] font-medium tracking-normal text-foreground hover:bg-muted">
      Done
    </button>
  );
}
/** S22: the quiet line under Conn for 4 s after the floor or recording changes (from anyone); never on arrival.
 *  S23 R3: only a real 'room-mode' push counts (the store's dialChange), never a reconnect's snapshot; R2: the line goes
 *  the moment the call is not live, and a change made meanwhile is never said late */
function useDialChange() {
  const change = useStore((s) => s.dialChange);
  const live = useStore((s) => s.conn === "live");
  const dials = useStore((s) => s.roomMode);
  const [line, setLine] = useState<string | null>(null);
  // S23 review: a reconnect's snapshot that says the room is not as the line announced (recording stopped elsewhere
  // while the stream was down) ends the line at once
  const stale = !!change && !sameDials(change.next, dials);
  useEffect(() => { if (stale) setLine(null); }, [stale]);
  const seen = useRef(change?.n ?? 0);
  useEffect(() => {
    if (!live) { seen.current = change?.n ?? 0; setLine(null); return; }
    if (!change || change.n === seen.current) return;
    seen.current = change.n;
    const l = changeLine(change.prev, change.next);
    if (!l) return;
    setLine(l);
    const t = setTimeout(() => setLine(null), 4000);
    return () => clearTimeout(t);
  }, [change, live]);
  return stale ? null : line;
}
/** S23 R9: the dial line for a screen reader, in a live region that stays in the page (the visible line comes and goes) */
export function DialStatus() {
  const line = useDialChange();
  return <span role="status" className="sr-only" data-dial-status="">{line ?? ""}</span>;
}
function useNow(every: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!every) return;
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

/** Tool-step labels ("Grep: /Users/.../session") read as plain progress ("Claude is searching the session"). */
const VERBS: Record<string, string> = { Grep: "searching", Glob: "looking through", Read: "reading", Bash: "running a check", Edit: "editing", Write: "writing", WebFetch: "reading the web", WebSearch: "searching the web", Agent: "asking a helper" };
export function humanActivity(activity: string | undefined, director: string, jobs: number) {
  const more = jobs > 1 ? ` · ${jobs} tasks` : "";
  if (!activity) return `${director} is working${more}`;
  const m = activity.match(/^(\w+):\s*(.*)$/);
  if (!m || !VERBS[m[1]]) return `${director}: ${activity}${more}`;
  const target = m[2].split(/[\\/]/).filter(Boolean).at(-1)?.replace(/\.(md|json|tsx?|mjs)$/, "").replace(/^\d{4}-\d{2}-\d{2}-/, "").replace(/[-_]/g, " ");
  return `${director} is ${VERBS[m[1]]}${target && m[1] !== "Bash" ? ` ${target}` : ""}${more}`;
}

export function OrbStage({ orbSize = 300, compact, minimizable, stageShown }: { orbSize?: number; compact?: boolean; minimizable?: boolean; stageShown?: boolean }) {
  const { conn, state } = useCallState();
  const captionsOn = useStore((s) => s.captionsOn);
  const control = useStore((s) => s.control);
  const canJoin = (conn === "ready" || conn === "paused") && control !== "other";
  const orbBox = useRef<HTMLDivElement>(null);
  const hostId = useIds().host;
  // B47 (10 Dec): Conn is one of the crew: the same body, name and status line as the agents, at most 1.2x their size
  // (the size that fits: a crew that shrank takes Conn with it). Its place in the column keeps the full size, so drawing it
  // smaller never moves the orbit's centre, and its label keeps its distance from the orb as drawn
  const want = crewSizeFor(orbSize, compact);
  const [crew, setCrew] = useState(want);
  const box = hostBoxFor(crew);
  const sphere = Math.round(want * HOST_SCALE);
  const drop = orbLabelTop(box) - sphere / 2;
  return (
    // the captions sit above the dock like subtitles (10 Dec: under the orb they ran into the crew orbit); the stage keeps
    // their room free so the orb and crew centre in what is left
    <section data-orb-stage="" className={cn("group/orb relative flex min-w-0 flex-1 flex-col items-center justify-center px-8")} style={{ paddingBottom: !captionsOn ? FOOT.room.none : compact ? FOOT.room.sm : FOOT.room.lg }}>
      {minimizable && (
        <button
          type="button"
          aria-label="Minimise the orb to the top bar"
          title="Minimise"
          onClick={() => setLayout({ orb: "mini" }, "orb")}
          className="absolute right-3 top-3 grid size-8 place-items-center rounded-lg text-muted-foreground/60 opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/orb:opacity-100"
        >
          <ArrowLineUpIcon size={16} />
        </button>
      )}
      {/* B279 (17 Dec, a test screenshot): no status pill above the orbs: each orb wears its own status. The pill rides in the
          top bar only while the orbs are hidden (topbar.tsx, taskPillShown) */}
      <div ref={orbBox} className="relative z-[11]" style={{ width: sphere, height: sphere }}>
        <HostPresence size={box} thinking={state === "thinking"} onClick={canJoin ? () => void connect() : undefined} label="Join the call" body={bodyOf(hostId)} style={{ margin: -(box - sphere) / 2 }} />
      </div>
      {/* v1.5: the crew on the orbit (after the orb box, so its ref is attached when the orbit measures) */}
      <CrewOrbit orbRef={orbBox} orbSize={orbSize} onFit={setCrew} compact={compact} stageShown={stageShown} />
      <HostLabel drop={drop} />
      <Stay show={captionsOn} className="m-out pointer-events-auto absolute inset-x-0 z-[12] px-6" style={{ bottom: FOOT.captions[compact ? "sm" : "lg"] }}>
        <Captions size={compact ? "sm" : "lg"} />
      </Stay>
    </section>
  );
}

/** Conn's status line, the same on the desktop and the phone (B121): its mark and its words. Whoever holds the floor is
 *  named in its colour; Conn thinking marks it in Conn's own colour (never the director's: 9 Dec), its words grey; paused,
 *  on hold, muted, quiet and ended show their words alone. `watching`: another tab has the call. */
export function HostStatusLine({ className, mark: size = 10, watching, own, children }: { className?: string; /** the mark's size in px */ mark?: number; watching?: boolean; /** B198: under Conn's own orb: only Conn's (and the human's) status, never another member's */ own?: boolean; children?: ReactNode }) {
  const { state, label, color, whoId } = useCallState();
  const ink = useInk();
  const roster = useRoster();
  const ids = useIds();
  const dark = useStore((s) => s.dark);
  const who = whoId ? memberOf(roster, whoId) : null;
  // in the colour its name has everywhere else (9 Dec: "Alpha has the floor" in #4B6BFF was hard to read on near-black)
  const tone = who && (color === who.color || (whoId === ids.director && color === DIRECTOR_TINT)) ? nameColor(who, whoId === ids.host, dark) : ink(color);
  const self = state === "speaking" && whoId === ids.host;
  const quiet = color === MUTED_TINT || !!watching;
  const doing = watching ? "rest" : HOST_DOING[state];
  const mark = state === "thinking" ? nameColor(memberOf(roster, ids.host), true, dark) : undefined;
  // B198: another member speaks or holds the floor: its own orb says so; Conn's line keeps its place and shows nothing
  if (own && !watching && !hostOwnsStatus(whoId, ids)) return <span className={cn("block", className)} data-floor-label="" data-status="rest" aria-hidden />;
  return (
    <span className={cn("m-ink flex items-center justify-center gap-1.5", quiet ? "text-foreground/65" : "font-medium", className)} style={{ color: quiet ? undefined : tone }} data-floor-label="" data-status={doing}>
      {children}
      <StatusIcon doing={doing} color={mark} size={size} />
      {watching ? "Watching" : self ? "Speaking" : label}
    </span>
  );
}

/** Conn's name and status line, in the crew's own label style (components/presence.tsx), and the room's extra line
 *  under it (Still hearing you · Done, muted, paused). */
function HostLabel({ drop }: { drop: number }) {
  const { state, color, whoId } = useCallState();
  const ink = useInk();
  const roster = useRoster();
  const ids = useIds();
  const dark = useStore((s) => s.dark);
  const host = memberOf(roster, ids.host);
  const self = state === "speaking" && whoId === ids.host;
  const ref = useGlide<HTMLDivElement>({ track: "top" });
  return (
    <div ref={ref} className="m-fade m-late relative z-[13] flex flex-col items-center text-center leading-tight" style={{ top: drop }} data-host-label="">
      <span className="text-[13px] font-medium text-foreground" style={self ? { color: color === host.color ? nameColor(host, true, dark) : ink(color) } : undefined}>
        {host.name}
      </span>
      <HostStatusLine className="mt-0.5 h-4 text-[12px]" own />
      <div className="mt-1 flex min-h-5 items-center justify-center text-[12px]">
        <StatusExtra />
        <DialStatus />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ controls */

/** Bars that move with a live level: the mic (dock) or whoever is producing sound (pill). */
export function LevelBars({ source = "mic", heights = [5, 9, 14, 11, 7, 12, 4], className, barClass = "w-[3px]", color }: { source?: "mic" | "signal"; heights?: number[]; className?: string; barClass?: string; color?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let smooth = 0, last = -1;
    const max = Math.max(...heights), pace = pacer(), put = writer();
    // B134: the room's one clock, 30 pictures a second (a level meter needs no more), and a bar's height is written only
    // when it changed: a still mic costs nothing
    return onFrame((t) => {
      if (!pace.due(t, AMBIENT_FPS)) return;
      const dt = last < 0 ? 1 / 60 : Math.min(0.1, t - last);
      last = t;
      const s = getState();
      const lv = s.conn !== "live" ? 0 : source === "mic" ? (s.muted ? 0 : Math.min(1, levels.mic * 2.2)) : signal().level;
      smooth += (lv - smooth) * (1 - Math.pow(0.7, dt * 60)); // the same glide as 0.3 a frame at 60
      const kids = ref.current?.children;
      if (kids)
        for (let i = 0; i < kids.length; i++)
          put(kids[i] as HTMLElement, "height", `${Math.round(2 + (max - 2) * (heights[i] / max) * Math.max(0.22, smooth * (0.75 + 0.25 * Math.sin(performance.now() / (90 + i * 17)))))}px`);
    });
  }, [source, heights]);
  return (
    <span ref={ref} className={cn("flex items-center gap-[2px]", className)} style={{ height: Math.max(...heights) }} aria-hidden>
      {heights.map((h, i) => (
        <span key={i} className={cn("rounded-full", barClass, !color && "bg-live/80")} style={{ height: h, backgroundColor: color }} />
      ))}
    </span>
  );
}

/** Mic: joins the call when not connected, mutes and unmutes when live. */
export function useMic() {
  const conn = useStore((s) => s.conn);
  const muted = useStore((s) => s.muted);
  const held = useStore((s) => s.held);
  const observer = useStore((s) => s.control === "other");
  const live = conn === "live";
  // S23 (B310): just unmuted, the transcriber is not hearing him yet (lib/mic-status.ts)
  const unmuting = useStore((s) => s.unmuting) && live && !muted && !held;
  const onClick = () => {
    if (observer) return;
    if (conn === "ready" || conn === "paused") void connect();
    else if (live && getState().held) holdByHuman(false); // the mic while on hold means: carry on
    else if (live) muteByHuman(!muted);
  };
  const off = live && held; // on hold: the mic is off, whatever the mute says
  const label = observer ? "Another tab has the microphone" : off ? "On hold: the mic is off. Click to carry on" : conn === "ready" || conn === "paused" ? "Join the call" : muted ? "You're muted: the agents keep talking and can't hear you. Click to talk (M)" : unmuting ? "Unmuting: your words show in a moment. Click to mute (M)" : "Mute yourself: the agents keep talking (M)";
  return { conn, muted, unmuting, live, off, onClick, label, disabled: observer || conn === "ended" || conn === "connecting" };
}

/** A button's word, which folds away when the bar gets narrow (the button keeps its name for screen readers). */
function Fold({ away, tight, children }: { away?: boolean; /** one more word in the same label */ tight?: boolean; children: ReactNode }) {
  return <span className="m-fold" data-folded={away ? "" : undefined} aria-hidden={away}><span><span className={cn("flex items-center", tight ? "pl-1" : "pl-2")}>{children}</span></span></span>;
}

/** A button that is only there sometimes: the bar opens for it and closes behind it. */
function Slot({ show, children }: { show: boolean; children: ReactNode }) {
  const stay = useStay(show, CSS_MS.calm);
  return stay && <span className="m-fold m-slot" data-folded={stay === "out" ? "" : undefined} inert={stay === "out"}><span className="flex w-max">{children}</span></span>;
}

/** End, with an inline confirmation. Disabled until the human has joined. */
export function EndButton({ size = "lg" }: { size?: "lg" | "sm" }) {
  const [confirm, setConfirm] = useState(false);
  const conn = useStore((s) => s.conn);
  const observer = useStore((s) => s.control === "other");
  const room = useStore((s) => s.room);
  const disabled = observer || conn === "ready" || conn === "connecting" || conn === "ended" || room === "ending";
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(false), 5000);
    return () => clearTimeout(t);
  }, [confirm]);
  const sm = size === "sm";
  const open = confirm && !disabled;
  const armed = useRef(0);
  return (
    <span className="flex items-center">
      <Slot show={open}>
        <button type="button" aria-label="Keep going" onClick={() => setConfirm(false)} className={cn("grid place-items-center rounded-full text-muted-foreground hover:bg-muted", sm ? "size-8" : "size-11")}>
          <XIcon size={sm ? 13 : 16} />
        </button>
      </Slot>
      {/* one button: it opens to say what a second click does. A double click never ends the room */}
      <button
        type="button"
        aria-label="End session"
        title={conn === "ready" ? "Join first" : open ? "Click to end the session" : "End session"}
        disabled={disabled}
        onClick={() => {
          if (!open) return (armed.current = performance.now()), setConfirm(true);
          if (performance.now() - armed.current < 450) return;
          setConfirm(false);
          requestEnd();
        }}
        className={cn("flex items-center justify-center rounded-full bg-rec font-medium text-white hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:brightness-100", sm ? "h-8 px-[12.5px] text-[12px]" : "h-11 px-[18px] text-sm")}
      >
        <PhoneXIcon size={sm ? 15 : 20} weight="fill" className="shrink-0" />
        <Fold away={!open}>End session</Fold>
      </button>
    </span>
  );
}

const EMPTY_BOARD = JSON.stringify({ type: "excalidraw", version: 2, source: "conn-live", elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} });

/** The Board button: show the board, or create one (the human did it, so the app opens it itself). */
export async function openBoard() {
  const s = getState();
  if (s.control === "other") return;
  const board = s.artifacts.find((a) => a.kind === "board" || a.name.endsWith(".excalidraw"));
  if (board) {
    if (s.layout.stage !== "hidden" && s.layout.stageTab === board.id) setLayout({ stage: "hidden" }, "stage");
    else focusArtifact(board.id);
    return;
  }
  await api.saveArtifact("board.excalidraw", EMPTY_BOARD, 0).catch(() => {});
  for (let i = 0; i < 30; i++) {
    const b = getState().artifacts.find((a) => a.kind === "board" || a.name.endsWith(".excalidraw"));
    if (b) return focusArtifact(b.id);
    await new Promise((r) => setTimeout(r, 100));
  }
}

const CAPTION_ITEM = "flex h-8 cursor-default items-center gap-2.5 rounded-lg px-2 text-[13px] outline-none data-[highlighted]:bg-muted data-[disabled]:opacity-40";

export function Dock({ compact }: { compact?: boolean }) {
  const mic = useMic();
  const captionsOn = useStore((s) => s.captionsOn);
  const captionsMode = useStore((s) => s.captionsMode);
  const busy = useStore((s) => s.agentBusy && s.conn === "live");
  const observer = useStore((s) => s.control === "other");
  const held = useStore((s) => s.held);
  const boardOpen = useStore((s) => s.layout.stage !== "hidden" && visibleArtifacts(s.artifacts).find((a) => a.id === s.layout.stageTab)?.kind === "board");
  const bar = useGlide<HTMLDivElement>({ feel: "pane" });
  const btn = "grid h-11 min-w-11 place-items-center rounded-full px-3 text-sm text-foreground/80 transition-[background-color] hover:bg-muted data-[pressed]:bg-foreground data-[pressed]:text-background disabled:opacity-40";
  return (
    <div className="m-rise absolute inset-x-0 z-20 flex justify-center" style={{ bottom: FOOT.bar }}>
      <Toolbar ref={bar} aria-label="Call controls" className="flex items-center gap-1 rounded-full border border-foreground/[0.07] bg-background/55 p-1.5 shadow-[0_10px_40px_-16px_rgb(0_0_0/0.3),inset_0_1px_0_rgb(255_255_255/0.35)] backdrop-blur-2xl backdrop-saturate-150 dark:inset-shadow-none">
        {/* 9 Dec: the human could not tell whether this muted them or the agents. Muted reads as a state of the human: a red
            pill that says so, and the agents keep talking (only the human's mic is off). */}
        <ToolbarButton aria-label={mic.label} title={mic.label} disabled={mic.disabled} onClick={mic.onClick} className={cn(btn, "flex", mic.live && mic.muted && !mic.off && "bg-destructive/15 text-destructive hover:bg-destructive/25")}>
          {mic.off ? <MicrophoneSlashIcon size={19} weight="fill" className="text-muted-foreground" /> : mic.muted ? <MicrophoneSlashIcon size={19} weight="fill" className={mic.live ? "text-destructive" : "text-muted-foreground"} /> : mic.unmuting ? <CircleNotchIcon size={19} className="animate-spin text-muted-foreground" /> : <MicrophoneIcon size={19} weight="fill" className={mic.live ? "text-live" : "text-foreground/70"} />}
          <Fold away={compact} key={`${mic.off} ${mic.live} ${mic.muted} ${mic.unmuting} ${mic.conn === "live" || mic.conn}`}>{mic.off ? <span className="text-muted-foreground">Mic off</span> : mic.live ? (mic.muted ? <span className="font-medium">Muted</span> : mic.unmuting ? <span className="text-muted-foreground">Unmuting</span> : <LevelBars />) : <span>{observer ? "Watching" : mic.conn === "connecting" ? "Joining" : mic.conn === "ended" ? "Ended" : "Join"}</span>}</Fold>
        </ToolbarButton>
        <Slot show={busy}>
          <ToolbarButton aria-label="Stop speaking" title="Stop: cut whoever is speaking" onClick={() => stopByHuman()} className={cn(btn, "flex")}>
            <StopIcon size={18} weight="fill" />
            <Fold away={compact}>Stop</Fold>
          </ToolbarButton>
        </Slot>
        <Slot show={mic.live || held}>
          <Toggle aria-label={held ? "Resume" : "Pause the room"} title={held ? "Resume (Cmd+.)" : "Pause: the voice stops and stops listening; everything else keeps running (Cmd+.)"} disabled={observer} pressed={held} onPressedChange={() => holdByHuman(!held)} className={cn(btn, "flex")}>
            <ToggleIcon>{held ? <PlayIcon size={18} weight="fill" /> : <PauseIcon size={18} weight="fill" />}</ToggleIcon>
            <Fold away={compact}>{held ? "Resume" : "Pause"}</Fold>
          </Toggle>
        </Slot>
        {/* v1.10: right click picks whose words (everyone, just me, just the agents); the same choice is in Settings */}
        <Menu>
          <MenuContextTrigger className="flex" data-captions-menu="">
            <Toggle aria-label="Live captions" title={`Captions: ${captionsOn ? CAPTION_LABEL[captionsMode].toLowerCase() : "off"} · right click to choose whose words`} disabled={observer} pressed={captionsOn} onPressedChange={(p) => setCaptionsVisible(p)} className={cn(btn, "flex")}>
              <ToggleIcon>
                <ClosedCaptioningIcon size={19} weight={captionsOn ? "fill" : "regular"} />
              </ToggleIcon>
              <Fold away={compact}>{captionsMode === "me" ? "My captions" : captionsMode === "agents" ? "Agent captions" : "Captions"}<Fold away={captionsOn} tight>off</Fold></Fold>
            </Toggle>
          </MenuContextTrigger>
          <MenuContent side="top" sideOffset={8} className="z-50 min-w-[210px] rounded-xl border bg-popover p-1 text-popover-foreground shadow-[0_20px_60px_-20px_rgb(0_0_0/0.35)] outline-none">
            <div className="px-2 pb-1 pt-1.5 text-[11.5px] font-medium text-muted-foreground">Captions show</div>
            {(["both", "me", "agents"] as const).map((m) => (
              <MenuItem key={m} value={m} disabled={observer} onSelect={() => setCaptionsMode(m)} className={CAPTION_ITEM}>
                <span className="flex-1">{CAPTION_LABEL[m]}</span>
                {captionsOn && captionsMode === m && <CheckIcon size={14} weight="bold" />}
              </MenuItem>
            ))}
            <MenuSeparator className="my-1 h-px bg-border" />
            <MenuItem value="off" disabled={observer} onSelect={() => setCaptionsVisible(!captionsOn)} className={CAPTION_ITEM}>
              {captionsOn ? "Hide captions" : "Show captions"}
            </MenuItem>
          </MenuContent>
        </Menu>
        <Toggle aria-label="Whiteboard" disabled={observer} pressed={!!boardOpen} onPressedChange={() => void openBoard()} className={cn(btn, "flex")}>
          <ToggleIcon>
            <ChalkboardSimpleIcon size={19} />
          </ToggleIcon>
          <Fold away={compact}>Board</Fold>
        </Toggle>
        <ToolbarSeparator className="mx-1 h-6 w-px bg-border" />
        <EndButton />
      </Toolbar>
    </div>
  );
}

export { transcriptionEnabled };

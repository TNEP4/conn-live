// Everyone on the call, as a living orb (design "Living orbs", 11 Dec: Glass, the clear favourite; it
// replaced the spheres of dots). Two channels, never mixed:
//   who   = the colour of the glass and the real logo in it (lib/orb-look.ts). Conn is the pearl with no logo: it is the
//           room's voice, and it turns green while it hears you.
//   doing = the lines outside and the light inside (components/living-orb.tsx): one gesture per verb. The brightest orb
//           has the floor, amber waits for you.
// This file joins the room's live state to the orb: which verb, whose voice, and the words under it.
import { useRef, type CSSProperties } from "react";
import { ORB_SHARE, orbLabelTop } from "@/lib/crew";
import { signal } from "@/lib/audio";
import { useIds, useMember, getIds, type Member } from "@/lib/roster";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { lookOf, markOf, textOf, type Mark } from "@/lib/orb-look";
import { useGlide } from "./motion";
import { LivingOrb, voiceLevel, type Doing } from "./living-orb";
import { StatusIcon } from "./status-icon";
import { statusLabel } from "@/lib/status-label";


export { markOf } from "@/lib/orb-look";

export { DOING_OF } from "@/lib/status-label";

/* ------------------------------------------------------------------ colour: any CSS colour, as hex, resolved once */

let probeCtx: CanvasRenderingContext2D | null = null;
const resolved = new Map<string, string>();
/** a roster colour may be a variable or oklch(): the glass is mixed from hex */
export function hexOf(css: string, dark: boolean): string {
  if (/^#[0-9a-f]{6}$/i.test(css)) return css;
  const key = `${dark ? "d" : "l"}|${css}`;
  const hit = resolved.get(key);
  if (hit) return hit;
  const probe = document.createElement("span");
  probe.style.color = css;
  probe.style.display = "none";
  document.body.appendChild(probe);
  const computed = getComputedStyle(probe).color; // vars resolved; may still be oklch() or color-mix() output
  probe.remove();
  probeCtx ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  let hex = "#808080";
  if (probeCtx) {
    probeCtx.fillStyle = "#808080";
    probeCtx.fillStyle = computed;
    probeCtx.fillRect(0, 0, 1, 1);
    const d = probeCtx.getImageData(0, 0, 1, 1).data;
    hex = `#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  }
  resolved.set(key, hex);
  return hex;
}
/** A member's glass, and the colour its name is written in on this theme. `theme`: a theme of its own (a design frame
 *  shows one theme whatever the room's is). */
export function useLook(m: Member, mark?: Mark, theme?: "dark" | "light") {
  const room = useStore((s) => s.dark), dark = theme ? theme === "dark" : room;
  const mk = mark ?? markOf(m);
  const hex = hexOf(m.color, dark);
  return { look: lookOf(mk, hex), text: textOf(mk, hex, dark), dark };
}
/** the same, for code that is not a component of one member */
export const nameColor = (m: Member, host: boolean, dark: boolean) => textOf(markOf(m, host), hexOf(m.color, dark), dark);

/* ------------------------------------------------------------------ the voice */

/** How long a speaking orb waits for its first sound before it moves on its own: the voice may play in another window
 *  (a watcher hears nothing, and should still see who speaks). Once heard, it follows the real sound, pauses included. */
const SILENT_MS = 900;
/** The level of what this member is saying right now, from the sound this window plays. */
function useVoiceOf(id: string, speaking: boolean) {
  const turn = useRef<{ from: number; heard: boolean } | null>(null);
  if (!speaking) turn.current = null;
  return () => {
    if (!speaking) return 0;
    const now = performance.now();
    const t = (turn.current ??= { from: now, heard: false });
    const s = signal();
    const level = (s.speaker === "director" && id === getIds().director) || (s.speaker === "voice" && s.id === id) ? s.level : 0;
    if (level > 0.02) t.heard = true;
    return t.heard || now - t.from < SILENT_MS ? level : voiceLevel(now / 1000) * 0.7;
  };
}

/* ------------------------------------------------------------------ the presence */

export type PresenceProps = {
  m: Member;
  doing?: Doing;
  /** a second verb at the same time: it speaks while it writes */
  also?: Doing;
  /** the box in CSS px: the glass is ORB_SHARE of it, the rest is room for its lines */
  size?: number;
  /** the glass itself in CSS px, for the small ones that sit in a row */
  orb?: number;
  mark?: Mark;
  /** the name and one line under the orb */
  label?: boolean;
  note?: string;
  elapsed?: string;
  /** the label line's width (the crew orbit sets it so labels never run into each other) */
  labelW?: number;
  /** the orb goes with its agent: between the orbit and the pill, and to its new place when the crew makes room (B101).
   *  One place on screen at a time; `order`: who leaves first */
  body?: string;
  order?: number;
  /** a step forward: the one who speaks */
  lift?: boolean;
  /** drawn for this theme rather than the room's (design frames) */
  theme?: "dark" | "light";
  className?: string;
  style?: CSSProperties;
};

const LIFT = 1.12;
const seedOf = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 97, 7); // no two orbs breathe in step

/** "done" lands its check, holds it long enough to be seen, then the orb rests; its words stay as long as the state does */
const DONE_MS = 6000;

export function Presence({ m, doing = "rest", also, size = 112, orb, mark, label, note, elapsed, labelW, body, order, lift, theme, className, style }: PresenceProps) {
  const glass = Math.round((orb ?? size * ORB_SHARE) * (lift ? LIFT : 1));
  const orbRef = useGlide<HTMLDivElement>(body ? { body, order, size: () => glass, arrive: "grow" } : null);
  const nameRef = useGlide<HTMLDivElement>(body ? { order } : null);
  const { look, text: tone, dark } = useLook(m, mark, theme);
  const speaking = doing === "speaking";
  const level = useVoiceOf(m.id, speaking);
  const since = useRef({ doing, at: performance.now() });
  if (since.current.doing !== doing) since.current = { doing, at: performance.now() };
  const live = () => ({ level: level(), doing: doing === "done" && performance.now() - since.current.at > DONE_MS ? ("rest" as const) : doing });
  // B121: every state's line has its mark in the colour Speaking has; only Speaking and Needs you colour their words too
  const line = statusLabel(doing, note), text = line.text;
  return (
    <div className={cn("relative flex flex-col items-center", className)} style={style} data-presence-of={m.id} data-doing={doing}>
      <div ref={orbRef} className="relative grid place-items-center" style={{ width: size, height: size }} role="img" aria-label={`${m.name}: ${speaking ? "speaking" : text || "resting"}`}>
        <LivingOrb who={look} doing={doing} also={also} size={glass} light={!dark} seed={seedOf(m.id)} live={live} body={body} />
      </div>
      {label && (
        <div ref={nameRef} className="m-fade m-late relative flex flex-col items-center leading-tight" style={{ marginTop: orbLabelTop(size) - size / 2 }}>
          <span className={cn("text-[13px] font-medium", doing === "away" ? "text-muted-foreground" : "text-foreground")} style={speaking ? { color: tone } : undefined}>
            {m.name}
          </span>
          <span className={cn("m-ink mt-0.5 flex h-4 max-w-[160px] items-center justify-center gap-1.5 text-[12px] tabular-nums", line.words === "amber" ? "font-medium text-amber-700 dark:text-amber-400" : line.words === "self" ? "font-medium" : "text-foreground/65")} style={{ ...(labelW ? { maxWidth: labelW } : null), color: line.words === "self" ? tone : undefined }} data-status={doing}>
            {text && <StatusIcon doing={doing} color={line.mark === "self" ? tone : undefined} />}
            <span className="min-w-0 truncate">{text}</span>
            {elapsed && text && !speaking && doing !== "rest" && doing !== "done" && doing !== "away" ? <span className="shrink-0 font-normal text-foreground/40"> · {elapsed}</span> : null}
          </span>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Conn: the host voice */

/** Conn, driven by the live signal every frame: green with the sound coming in while you talk, bright with its own rings
 *  while it speaks, at rest otherwise. Clicking joins the call. */
export function HostPresence({ size, orb, onClick, label, className, thinking, body, style }: { /** see PresenceProps */ body?: string; size: number; orb?: number; onClick?: () => void; label?: string; className?: string; thinking?: boolean; style?: CSSProperties }) {
  const ids = useIds();
  const host = useMember(ids.host);
  const { look, dark } = useLook(host, "conn");
  const hostId = ids.host;
  const glass = orb ?? Math.round(size * ORB_SHARE);
  const orbRef = useGlide<HTMLDivElement>(body ? { body, size: () => glass, arrive: "grow" } : null);
  const live = () => {
    const s = signal();
    if (s.speaker === "human") return { doing: "listening" as const, level: s.level, tint: "human" as const };
    if (s.speaker === "voice" && (!s.id || s.id === hostId)) return { doing: "speaking" as const, level: s.level };
    return { doing: thinking ? ("thinking" as const) : ("rest" as const), level: 0 };
  };
  return (
    <div
      ref={orbRef}
      className={cn("relative grid place-items-center", onClick && "cursor-pointer", className)}
      onClick={onClick}
      role={onClick ? "button" : undefined}
      aria-label={onClick ? label : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? (e) => (e.key === "Enter" || e.key === " ") && onClick() : undefined}
      data-host-presence=""
      data-presence-of={hostId}
      style={{ width: size, height: size, ...style }}
    >
      <LivingOrb who={look} size={glass} light={!dark} live={live} body={body} />
    </div>
  );
}

// The crew orbs (contract v1.5, design conn-live-crew, option A "orbit" picked on 8 Dec): every participant but the
// human and the host voice gets a small orb in its colour, floating on an orbit around the voice's big orb. An orb's
// motion is its state (lib/crew.ts derives it from real events); a thread runs to the stage while it works on the
// artifact there; hovering lifts the orb, a click opens its chat and a right-click its menu (10 Dec: no hover cards). Each orb is a
// Presence (components/presence.tsx): a glass orb in its colour with its logo, whose lines and light are the verb. Minimised, the crew rides in the live
// pill and the presence stack as small presences.
import { ArrowSquareOutIcon, ChatCircleIcon, HandWavingIcon, PauseIcon, PlayIcon, SpeakerHighIcon, SpeakerSlashIcon } from "@phosphor-icons/react";
import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuSeparator } from "@ui-sdk/react/menu";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { FOOT, PRESENCE_BOX, STATE_TEXT, crewBlockH, crewLabelW, crewSizeFor, crewStates, elapsed, hostRFor, layoutCrew, type CrewEntry, type CrewState } from "@/lib/crew";
import { doAction } from "@/lib/api";
import { showToast } from "@/lib/toast";
import { useIds, useRoster, type Member } from "@/lib/roster";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { openThread } from "@/lib/threads";
import { focusArtifact } from "@/lib/view";
import { gapOf, onFrame, paneGap } from "@/lib/motion";
import { useLeaving, useStay } from "./motion";
import { DOING_OF, Presence } from "./presence";

/* ------------------------------------------------------------------ data */

// one query for the page: asked in the hook, every render made a new one and listened to it again
const still = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
export function useReducedMotion() {
  const [reduce, set] = useState(!!still?.matches);
  useEffect(() => {
    const on = () => set(!!still?.matches);
    still?.addEventListener?.("change", on);
    return () => still?.removeEventListener?.("change", on);
  }, []);
  return reduce;
}

/** the crew: roster agents (and any voice but the host), not revoked */
export function useCrewMembers(): Member[] {
  const roster = useRoster();
  const ids = useIds();
  return useMemo(() => roster.filter((m) => m.id !== ids.human && m.id !== ids.host && m.kind !== "human" && m.remote?.status !== "revoked"), [roster, ids]);
}

/* B134: eight parts of the page read the crew (the orbit, the pill, the tab icon, the threads...). One second hand for all
 * of them, and the states worked out once per change of the room, not once per reader. */
const second = { now: Date.now(), subs: new Set<() => void>(), timer: undefined as ReturnType<typeof setInterval> | undefined };
function onSecond(l: () => void) {
  second.subs.add(l);
  if (!second.timer) {
    second.now = Date.now();
    second.timer = setInterval(() => { second.now = Date.now(); second.subs.forEach((f) => f()); }, 1000);
  }
  return () => {
    second.subs.delete(l);
    if (!second.subs.size) { clearInterval(second.timer); second.timer = undefined; }
  };
}
const noClock = () => () => {};
let shared: { deps: unknown[]; states: Map<string, CrewEntry> } | null = null;
/** the states for these inputs: the last ones worked out when every input is the same object (another reader asked) */
function sharedStates(deps: unknown[], work: () => Map<string, CrewEntry>) {
  if (shared && shared.deps.length === deps.length && shared.deps.every((d, i) => d === deps[i])) return shared.states;
  shared = { deps, states: work() };
  return shared.states;
}

/** each crew member's live state, re-derived every second while anyone is busy */
export function useCrew(): { members: Member[]; states: Map<string, CrewEntry>; now: number } {
  const members = useCrewMembers();
  const ids = useIds();
  const config = useStore((s) => s.config);
  const names = useStore((s) => s.names);
  const events = useStore((s) => s.events);
  const tasks = useStore((s) => s.tasks);
  const agents = useStore((s) => s.agents);
  const speakingId = useStore((s) => s.speakingId);
  const floorHolder = useStore((s) => s.floorHolder);
  const humanTalking = useStore((s) => s.humanTalking);
  const voiceTalking = useStore((s) => s.voiceTalking);
  const conn = useStore((s) => s.conn);
  const director = useStore((s) => s.directorStatus);
  const away = useStore((s) => s.directorPresence?.live === false);
  const statuses = useStore((s) => s.agentStatus);
  const artifacts = useStore((s) => s.artifacts);
  const stageTab = useStore((s) => (s.layout.stage !== "hidden" ? s.layout.stageTab : null));
  const now = useSyncExternalStore(members.length ? onSecond : noClock, () => second.now);
  // the roster comes from config and names: the same two objects make the same members, whoever reads them
  const deps = [config, names, away, events, tasks, agents, speakingId, floorHolder, conn, humanTalking, voiceTalking, director, statuses, stageTab, artifacts, now];
  const states = useMemo(
    () =>
      sharedStates(deps, () =>
        crewStates({
          members: members.map((m) => ({ id: m.id, director: m.id === ids.director, remote: !!m.remote, paused: !!m.paused, away: m.id === ids.director && away })),
          events: events.slice(-1500),
          tasks,
          agents,
          speakingId,
          floorHolder,
          talking: conn === "live" && (humanTalking || voiceTalking),
          director,
          statuses,
          stageTab,
          artifacts,
          now,
        }),
      ),
    deps, // eslint-disable-line react-hooks/exhaustive-deps
  );
  return { members, states, now };
}

/* ------------------------------------------------------------------ one presence (design conn-calm-states) */

const BOX = PRESENCE_BOX;

/** A crew member on the orbit: its orb, its name and one line under it. `size` is the footprint the orbit lays out;
 *  the box is larger, for its lines. */
export function CrewOrb({ m, state, also, size = 48, label, note, elapsed: since, float = true, body, order, className, style }: { body?: string; order?: number; m: Member; state: CrewState; also?: CrewState; size?: number; label?: boolean; note?: string; elapsed?: string; float?: boolean; className?: string; style?: CSSProperties }) {
  if (size <= 30) return <MiniOrb m={m} state={state} size={size} className={className} style={style} />;
  const off = state === "offline";
  const box = Math.round(size * BOX);
  return (
    <div data-crew={m.id} data-state={state} className={cn("crew-motion relative flex flex-col items-center", className)} style={{ ...style, animation: float && !off ? "crew-float 5s ease-in-out infinite" : undefined }}>
      {/* the one speaking steps forward a little (9 Dec test: the speaking state must be unmistakable) */}
      <Presence
        lift={state === "speaking"} body={body} order={order} m={m} doing={DOING_OF[state]} also={also && DOING_OF[also]} size={box} label={label} note={note ?? (state === "idle" ? "" : STATE_TEXT[state])} elapsed={since} labelW={crewLabelW(size)} style={{ margin: -(box - size) / 2 }} />
    </div>
  );
}

/** between two small orbs in a row (gap-1.5) */
const ROW_GAP = 6;
const idOf = (m: Member) => m.id;
/** A small presence for the top bar and the pill: the same orb, nothing beside it. `voice` marks the host (its pearl). */
export function MiniOrb({ m, state, size = 24, className, style, voice, body, order, gone }: { /** it just left the room: it goes, and the row closes */ gone?: boolean; body?: string; order?: number; m: Member; state: CrewState; size?: number; className?: string; style?: CSSProperties; voice?: boolean }) {
  return (
    <span data-crew-mini={m.id} data-state={state} data-leaving={gone ? "" : undefined} className={cn("m-leave relative grid shrink-0 place-items-center", className)} style={{ width: size, height: size, ...(gone ? { marginRight: -(size + ROW_GAP) } : null), ...style }} title={`${m.name}: ${STATE_TEXT[state]}`}>
      <Presence m={m} doing={DOING_OF[state]} size={size} orb={Math.round(size * 0.9)} mark={voice ? "conn" : undefined} body={body} order={order} className="pointer-events-none" />
    </span>
  );
}

/* ------------------------------------------------------------------ the orb menu (10 Dec test: no hover cards) */

const MENU = "z-50 min-w-[190px] rounded-xl border bg-popover p-1 text-popover-foreground shadow-[0_20px_60px_-20px_rgb(0_0_0/0.35)] outline-none";
const MENU_ITEM = "flex h-8 cursor-default items-center gap-2.5 rounded-lg px-2 text-[13px] outline-none data-[highlighted]:bg-muted data-[disabled]:text-muted-foreground";

const run = (p: Promise<unknown>, ok?: string) =>
  p.then(() => ok && showToast({ text: ok }), (e: Error) => showToast({ text: e.message || "That did not work", tone: "error" }));

/** Right-click on a crew orb: Chat, Nudge, Mute, Pause, Its work. The director is never paused or muted from here. */
function CrewMenu({ m, e }: { m: Member; e: CrewEntry }) {
  const ids = useIds();
  const artifacts = useStore((s) => s.artifacts);
  const work = [...artifacts].reverse().find((a) => a.writer === m.id);
  const director = m.id === ids.director;
  const paused = m.remote ? m.remote.status === "paused" : !!m.paused;
  const muted = m.speakAloud === false;
  const engine = [m.runtime, m.model].filter(Boolean).join(" · ");
  return (
    <MenuContent sideOffset={6} className={MENU}>
      <div className="px-2 pb-1.5 pt-1 leading-tight">
        <div className="text-[13px] font-medium">{m.name}</div>
        <div className="truncate text-[11.5px] text-muted-foreground">{e.state === "offline" && e.note ? e.note : STATE_TEXT[e.state]}{engine ? ` · ${engine}` : ""}{m.remote ? " · remote" : ""}</div>
      </div>
      <MenuSeparator className="my-1 h-px bg-border" />
      <MenuItem value="chat" onSelect={() => openThread([m.id])} className={MENU_ITEM}>
        <ChatCircleIcon size={15} className="text-muted-foreground" /> Chat with {m.name}
      </MenuItem>
      <MenuItem value="nudge" disabled={paused} onSelect={() => run(doAction("room.chat", { text: "Nudge: one line on where you are, please.", to: [m.id] }), `Nudged ${m.name}`)} className={MENU_ITEM}>
        <HandWavingIcon size={15} className="text-muted-foreground" /> Nudge
      </MenuItem>
      {!director && (
        <MenuItem value="mute" onSelect={() => run(doAction("settings.set", { patch: { participants: [{ id: m.id, speak_aloud: muted }] } }), muted ? `${m.name} speaks aloud again` : `${m.name} is muted: answers land in the chat`)} className={MENU_ITEM}>
          {muted ? <SpeakerHighIcon size={15} className="text-muted-foreground" /> : <SpeakerSlashIcon size={15} className="text-muted-foreground" />} {muted ? "Unmute" : "Mute"}
        </MenuItem>
      )}
      {!director && (
        <MenuItem value="pause" onSelect={() => run(doAction("agents.pause", { id: m.id, paused: !paused }), paused ? `${m.name} resumed` : `${m.name} paused: no new work`)} className={MENU_ITEM}>
          {paused ? <PlayIcon size={15} className="text-muted-foreground" /> : <PauseIcon size={15} className="text-muted-foreground" />} {paused ? "Resume" : "Pause"}
        </MenuItem>
      )}
      <MenuSeparator className="my-1 h-px bg-border" />
      <MenuItem value="work" disabled={!work} onSelect={() => work && focusArtifact(work.id)} className={MENU_ITEM}>
        <ArrowSquareOutIcon size={15} className="text-muted-foreground" /> {work ? `Its work: ${work.title || work.name}` : "Nothing written yet"}
      </MenuItem>
    </MenuContent>
  );
}

/* ------------------------------------------------------------------ the orbit */

type Geo = { w: number; h: number; cx: number; cy: number };
/** the name of a member's orb, wherever it is drawn (lib/motion.ts) */
export const bodyOf = (id: string) => `orb:${id}`;
const same = (a: Geo | null, b: Geo) => !!a && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5 && Math.abs(a.cx - b.cx) < 0.5 && Math.abs(a.cy - b.cy) < 0.5;

/** A thread to the stage for an agent working on the artifact there (design 01-c). Its ends are the orb and the stage's
 *  edge as they are drawn, so it stays tied to both while the room makes way. */
function Thread({ m, on, x, y, w, h, reduce }: { m: Member; on: boolean; x: number; y: number; w: number; h: number; reduce: boolean }) {
  const stay = useStay(on);
  const g = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    let last = "";
    const draw = () => {
      if (!g.current) return;
      const at = gapOf(bodyOf(m.id)), px = x + at.x, py = y + at.y, x2 = w + 6 + paneGap(1), y2 = Math.max(40, Math.min(h - 40, y - 40));
      const d = `M${px.toFixed(1)},${py.toFixed(1)} Q${((px + x2) / 2).toFixed(1)},${(Math.min(py, y2) - Math.abs(x2 - px) * 0.18 - 20).toFixed(1)} ${x2.toFixed(1)},${y2}`;
      if (d === last) return;
      last = d;
      const [path, end, dot] = [g.current.querySelector("path"), g.current.querySelector("[data-end-dot]"), g.current.querySelector("animateMotion")];
      path?.setAttribute("d", d); dot?.setAttribute("path", d); end?.setAttribute("cx", String(x2)); end?.setAttribute("cy", String(y2));
    };
    draw();
    return onFrame(draw);
  }, [m.id, x, y, w, h, stay === null]);
  if (!stay) return null;
  return (
    <g ref={g} data-thread={m.id} className="m-fade" data-leaving={stay === "out" ? "" : undefined}>
      <path fill="none" stroke={m.color} strokeOpacity={0.75} strokeWidth={2} strokeDasharray="10 8" strokeLinecap="round" className="crew-flow" />
      {!reduce && (
        <circle r="4" fill={m.color}>
          <animateMotion dur="1.6s" repeatCount="indefinite" />
        </circle>
      )}
      <circle data-end-dot="" r="4" fill={m.color} />
    </g>
  );
}

/** The crew on an orbit around the host. `orbRef` is the host's box; the layer fills the orb section. `onFit`
 *  hears the orb size that fits, so the host is drawn to match. */
export function CrewOrbit({ orbRef, orbSize, onFit, compact, stageShown }: { orbRef: RefObject<HTMLElement | null>; orbSize: number; onFit: (size: number) => void; compact?: boolean; stageShown?: boolean }) {
  const { members, states, now } = useCrew();
  const reduce = useReducedMotion();
  const layer = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState<Geo | null>(null);
  const [retry, setRetry] = useState(0);
  const captionsOn = useStore((s) => s.captionsOn);
  const measure = () => {
    const a = layer.current?.getBoundingClientRect(), b = orbRef.current?.getBoundingClientRect();
    if (!a?.width || !b) return;
    const next = { w: a.width, h: a.height, cx: b.left - a.left + b.width / 2, cy: b.top - a.top + b.height / 2 };
    setGeo((g) => (same(g, next) ? g : next));
  };
  // after every change of the layout, before it is painted: the crew never spends a frame in the old column's places
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const el = layer.current;
    const orb = orbRef.current;
    if (!el || !orb) {
      const r = requestAnimationFrame(() => setRetry((n) => n + 1)); // the orb's box mounts in the same commit
      return () => cancelAnimationFrame(r);
    }
    const ro = new ResizeObserver(() => flushSync(measure));
    ro.observe(el);
    ro.observe(orb);
    return () => ro.disconnect();
  }, [orbRef, members.length, retry]);
  // the room the orbs may use: below the task pill, above the caption band (or the dock), clear of the host and its line
  const want = crewSizeFor(orbSize, compact);
  const room = !captionsOn ? FOOT.room.none : compact ? FOOT.room.sm : FOOT.room.lg;
  const plan = useMemo(
    () => (geo && members.length ? layoutCrew({ n: members.length, cx: geo.cx, cy: geo.cy, w: geo.w, top: 44, bottom: geo.h - room + 20, hostR: hostRFor, size: want }) : null),
    [geo, members.length, room, want],
  );
  const size = plan?.size ?? want;
  useLayoutEffect(() => onFit(size), [onFit, size]);
  // an agent that leaves the room goes from where it was, at the size it had, while the others make new places
  const crew = useLeaving(members, idOf);
  const places = useRef(new Map<string, { x: number; y: number; size: number }>());
  if (!crew.length) return null;
  const pos = (i: number) => plan?.at[i] ?? { x: 0, y: 0 };
  if (plan) members.forEach((m, i) => places.current.set(m.id, { ...pos(i), size }));
  return (
    <div ref={layer} className="pointer-events-none absolute inset-0 z-[12]" data-crew-orbit="">
      {geo && plan && (
        <svg className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
          <ellipse className="m-orbit" style={{ cx: geo.cx, cy: geo.cy, rx: plan.rx, ry: plan.ry } as CSSProperties} fill="none" stroke="currentColor" strokeOpacity=".08" strokeDasharray="3 7" />
          {members.map((m, i) => <Thread key={m.id} m={m} on={!!stageShown && !!states.get(m.id)?.onStage} {...pos(i)} w={geo.w} h={geo.h} reduce={reduce} />)}
        </svg>
      )}
      {geo &&
        crew.map(({ item: m, gone }, i) => {
          const e = states.get(m.id) ?? { id: m.id, state: "idle" as CrewState };
          const p = places.current.get(m.id);
          if (!p) return null;
          return (
            // a point, not a box: the orb and its name are centred on it
            <div key={m.id} inert={gone} data-leaving={gone ? "" : undefined} className={cn("m-leave absolute flex w-0 justify-center", gone ? "pointer-events-none" : "pointer-events-auto")} style={{ left: p.x, top: p.y - crewBlockH(p.size) / 2 }}>
              <Menu>
                {/* hover is the orb itself (lifts and brightens); click chats, right-click opens the menu */}
                <MenuContextTrigger className="block shrink-0">
                  <button
                    type="button"
                    aria-label={`${m.name}: ${STATE_TEXT[e.state]}${e.note ? `, ${e.note}` : ""}. Click to chat, right-click for more`}
                    title={`${m.name}: click to chat, right-click for more`}
                    className="block rounded-full outline-none transition-[translate,scale,filter] duration-200 ease-out hover:-translate-y-0.5 hover:scale-[1.05] hover:brightness-125 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:hover:transform-none"
                    onClick={() => openThread([m.id])}
                  >
                    <CrewOrb m={m} state={e.state} also={e.also} size={p.size} label note={e.note} elapsed={e.task?.since ? elapsed(e.task.since, now) : undefined} float={!reduce} body={bodyOf(m.id)} order={i + 1} style={{ animationDelay: `${i * -1.3}s` }} />
                  </button>
                </MenuContextTrigger>
                <CrewMenu m={m} e={e} />
              </Menu>
            </div>
          );
        })}
    </div>
  );
}

/* ------------------------------------------------------------------ minimised: the crew in the live pill */

/** The crew's small orbs with their state rings, for the live pill (design 05); the speaker is left out (it leads). */
export function CrewMinis({ size = 22, skip, first }: { size?: number; skip?: string | null; /** whoever else rides along (Conn, while an agent leads) */ first?: ReactNode }) {
  const { members, states } = useCrew();
  const shown = useLeaving(members, idOf).filter(({ item: m }) => m.id !== skip);
  if (!shown.length && !first) return null;
  return (
    <span className="flex items-center gap-1.5 px-1" data-crew-minis="">
      {first}
      {shown.map(({ item: m, gone }, i) => {
        const e = states.get(m.id);
        return <MiniOrb key={m.id} gone={gone} m={m} state={e?.state ?? "idle"} size={size} body={bodyOf(m.id)} order={i + 1} />;
      })}
    </span>
  );
}

/** The line a crew member is saying aloud (its latest clip or VOICE line), for the pill's lead slot. */
export function useSpokenLine(id: string | null): string {
  const events = useStore((s) => s.events);
  return useMemo(() => {
    if (!id) return "";
    for (let i = events.length - 1; i >= Math.max(0, events.length - 400); i--) {
      const e = events[i];
      if (e.src !== id) continue;
      const d = (e.data || {}) as { text?: string };
      if (e.tag === "CLIP" && d.text) return d.text;
      if (e.tag === "VOICE") return e.text;
    }
    return "";
  }, [events, id]);
}

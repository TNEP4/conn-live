// B152, chat A (design chat-reactions/a-fading-bubble, 15 Dec): a written line hangs under its speaker's orb like a
// speech bubble, the thin line at its foot the time it has left, and fades after a few seconds (the pointer on it holds
// it; a click opens it in the chat). An agenda move hangs under the agenda pill as one muted row that names who moved it.
// A burst from one speaker is one still bubble with a "+N" (B195). No unread indicator, on the orbs or the chat's
// buttons (B199, 17 Dec: the bubble and the orb states are enough). The bubbles find their orb wherever the room
// draws it (the orbit, the live pill, the presence stack) and follow it every frame; they never sit over the middle of
// the stage.
// The state is lib/bubbles.ts, the rules lib/chat-bubbles.ts.
import { ChatCircleTextIcon, GearSixIcon, GlobeIcon, InfoIcon, ListChecksIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { clearBubbles, holdBubble, openBubble, tickBubbles, useBubbles, type RoomEvent } from "@/lib/bubbles";
import { left as timeLeft, placeBubbles, type Bubble, type EventLine, type Glass, type Hang } from "@/lib/chat-bubbles";
import { ORB_SHARE } from "@/lib/crew";
import { useInk } from "@/lib/ink";
import { onFrame } from "@/lib/motion";
import { memberOf, useRoster } from "@/lib/roster";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------------ the row of a room event (here and in the chat) */

const EVENT_ICON = { agenda: ListChecksIcon, settings: GearSixIcon, room: InfoIcon } as const;

export function EventIcon({ kind, size = 14, className }: { kind: EventLine["kind"]; size?: number; className?: string }) {
  const Icon = EVENT_ICON[kind];
  return <Icon size={size} className={cn("shrink-0", className)} aria-hidden />;
}

/** what happened, the one who did it first: "Conn closed 5. Feedback" */
export function EventWords({ line, children }: { line: EventLine; children?: ReactNode }) {
  return (
    <>
      {line.actor && <span className="font-medium text-foreground/80">{line.actor} </span>}
      {children ?? line.text}
    </>
  );
}

/* ------------------------------------------------------------------ where the orbs are */

// the places an orb is drawn, the room's eye first: the call column, the live pill, the presence stack
const RANKS: [string, number][] = [["[data-crew-orbit],[data-orb-stage]", 3], ["[data-live-pill]", 2], ["[data-presence]", 1]];
function anchorOf(id: string): HTMLElement | null {
  let best: HTMLElement | null = null, rank = 0;
  for (const el of document.querySelectorAll<HTMLElement>(`[data-presence-of="${CSS.escape(id)}"]`)) {
    if (el.closest("[data-leaving],[inert]")) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
    const k = RANKS.find(([sel]) => el.closest(sel))?.[1] ?? 0;
    if (k > rank) (best = el), (rank = k);
  }
  return best;
}
const visible = (el: HTMLElement | null) => !!el?.isConnected && el.getBoundingClientRect().width > 0;
/** the round glass inside an orb's box: an orbit orb's glass fills ORB_SHARE of its box, a small one most of it */
function glassOf(el: HTMLElement, r: DOMRect): Glass {
  const g = (r.width * (el.closest("[data-crew-orbit],[data-orb-stage]") ? ORB_SHARE : 0.9)) / 2; // (its glow may pass under a bubble's edge)
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: g };
}
/** the orb as it is drawn now: its glass gliding to a new place (Presence moves the inner box and its label, not the
 *  wrapper that names it), the foot of its label (the bubble hangs under it) and the top of its glass (or over it) */
function orbOf(a: HTMLElement) {
  const glass = a.querySelector<HTMLElement>(":scope > [role=img]") ?? a;
  const r = glass.getBoundingClientRect();
  const label = glass === a ? null : (glass.nextElementSibling as HTMLElement | null)?.getBoundingClientRect();
  return { r, cx: r.left + r.width / 2, foot: Math.max(r.bottom, label?.height ? label.bottom : 0), crown: ((g) => g.y - g.r)(glassOf(a, r)) };
}
/** every other orb the room draws (a bubble never sits on one: it would take its clicks), looked up twice a second */
function orbsOnScreen(): { id: string; el: HTMLElement; wrap: HTMLElement }[] {
  return [...document.querySelectorAll<HTMLElement>("[data-presence-of]")]
    .filter((el) => !el.closest("[data-leaving],[inert]") && RANKS.some(([sel]) => el.closest(sel)) && visible(el))
    .map((el) => ({ id: el.dataset.presenceOf || "", el: el.querySelector<HTMLElement>(":scope > [role=img]") ?? el, wrap: el }));
}

/** each id's orb, looked up again when it leaves the page or every half second (the room moves things) */
function useAnchors() {
  const cache = useRef(new Map<string, { el: HTMLElement | null; at: number }>());
  return (id: string, find: () => HTMLElement | null, now: number) => {
    const c = cache.current.get(id);
    if (c && now - c.at < 500 && (c.el ? c.el.isConnected : true)) return c.el;
    const el = find();
    cache.current.set(id, { el, at: now });
    return el;
  };
}

/* ------------------------------------------------------------------ the layer */

export function ChatBubbles() {
  const { bubbles, event } = useBubbles();
  const chatOpen = useStore((s) => s.layout.panel !== "hidden" && s.layout.panelTab === "chat");
  const ended = useStore((s) => s.ended);
  useEffect(() => {
    if (chatOpen || ended) clearBubbles();
    // a line that came while the tab was hidden (the chat open but not seen): read once the tab is back
    const back = () => document.visibilityState === "visible" && chatOpen && clearBubbles();
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [chatOpen, ended]);
  const busy = bubbles.length > 0 || !!event;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => tickBubbles(), 200);
    return () => clearInterval(t);
  }, [busy]);

  const els = useRef(new Map<string, HTMLElement>());
  const anchor = useAnchors();
  const others = useRef({ at: -1e9, list: [] as { id: string; el: HTMLElement; wrap: HTMLElement }[] });
  const live = useRef({ bubbles, event });
  live.current = { bubbles, event };
  const place = () => {
    const { bubbles, event } = live.current;
    const now = performance.now();
    if (now - others.current.at > 500) others.current = { at: now, list: orbsOnScreen() };
    // the other orbs' glass, for a bubble not to hide them (an orbit puts some under others)
    const avoid = (who: string): Glass[] => others.current.list.filter((o) => o.id !== who && o.el.isConnected).map((o) => glassOf(o.wrap, o.el.getBoundingClientRect()));
    const items: (Hang & { el: HTMLElement; b?: Bubble })[] = [];
    for (const b of bubbles) {
      const el = els.current.get(b.id);
      if (!el) continue;
      const a = anchor(b.who, () => anchorOf(b.who), now) ?? anchor("@presence", () => document.querySelector<HTMLElement>("[data-presence]"), now);
      const o = a ? orbOf(a) : null;
      items.push({ el, cx: o ? o.cx : innerWidth / 2, top: o ? o.foot + 10 : 64, w: el.offsetWidth, h: el.offsetHeight, b, above: o ? o.crown - 14 : undefined, avoid: avoid(b.who) });
    }
    if (event) {
      const el = els.current.get(`event:${event.b.id}`);
      const a = anchor("@agenda", () => document.querySelector<HTMLElement>("[data-agenda-anchor]"), now);
      if (el) {
        const r = visible(a) ? a!.getBoundingClientRect() : null;
        items.push({ el, cx: (r ? r.left : 20) + el.offsetWidth / 2, top: r ? r.bottom + 10 : 64, w: el.offsetWidth, h: el.offsetHeight });
      }
    }
    // where each goes, which way its pointer points and where on its edge (lib/chat-bubbles.ts placeBubbles, tested)
    const at = placeBubbles(items, innerWidth);
    const wall = Date.now();
    items.forEach((it, i) => {
      const p = at[i];
      it.el.style.transform = `translate(${p.left}px, ${p.top}px)`;
      it.el.dataset.tail = p.tail;
      // a pointer at the very side takes that corner's place: the corner squares off (tl, tr, bl, br)
      if (p.corner) it.el.dataset.corner = `${p.tail === "up" ? "t" : "b"}${p.corner[0]}`;
      else delete it.el.dataset.corner;
      it.el.toggleAttribute("data-through", p.through);
      it.el.style.setProperty("--tail", `${p.tailX}px`);
      if (it.b) it.el.style.setProperty("--left", String(timeLeft(it.b, wall)));
      it.el.style.visibility = "visible";
    });
  };
  useLayoutEffect(() => {
    if (!busy) return;
    place();
    return onFrame(place); // the orbs' own clock: they glide, and what hangs from them goes with them
  }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(place); // a new bubble is placed before it is painted

  const ref = (key: string) => (el: HTMLElement | null) => void (el ? els.current.set(key, el) : els.current.delete(key));
  return (
    <div data-chat-bubbles="" aria-live="polite" className="pointer-events-none fixed inset-0 z-[45] overflow-hidden">
      {bubbles.map((b) => <BubbleView key={b.id} b={b} at={ref(b.id)} />)}
      {event && <EventPill key={event.b.id} e={event} at={ref(`event:${event.b.id}`)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ a bubble */

function BubbleView({ b, at }: { b: Bubble; at: (el: HTMLElement | null) => void }) {
  const m = memberOf(useRoster(), b.who);
  const ink = useInk();
  const name = b.standin ? `${m.name} (stand-in)` : m.name; // B7: as the chat names it
  return (
    <div ref={at} data-bubble={b.id} data-leaving={b.leaving ? "" : undefined} className="group/bubble m-fade absolute left-0 top-0" style={{ visibility: "hidden" }}>
      <button
        type="button"
        aria-label={`${name}: ${b.text}${b.count ? `, and ${b.count} more` : ""}. Open in chat`}
        onClick={() => openBubble(b)}
        onPointerEnter={() => holdBubble(b.id, true)}
        onPointerLeave={() => holdBubble(b.id, false)}
        onFocus={() => holdBubble(b.id, true)}
        onBlur={() => holdBubble(b.id, false)}
        className={cn(
          "pointer-events-auto relative block rounded-2xl group-data-[corner=tl]/bubble:rounded-tl-[5px] group-data-[corner=tr]/bubble:rounded-tr-[5px] group-data-[corner=bl]/bubble:rounded-bl-[5px] group-data-[corner=br]/bubble:rounded-br-[5px] group-data-[through]/bubble:pointer-events-none border bg-popover px-3 pb-2.5 pt-2 text-left text-[13px] leading-snug text-popover-foreground shadow-[0_14px_40px_-16px_rgb(0_0_0/0.45)] outline-none focus-visible:ring-2 focus-visible:ring-ring",
          b.long ? "w-[340px]" : "w-max min-w-[120px] max-w-[280px]",
        )}
      >
        {/* the tail points at the orb, wherever the bubble had to move to: up from under it, down from above it */}
        <span aria-hidden className="absolute -top-[5px] size-2.5 -translate-x-1/2 rotate-45 border-l border-t bg-popover group-data-[tail=down]/bubble:-bottom-[5px] group-data-[tail=down]/bubble:top-auto group-data-[tail=down]/bubble:rotate-[225deg]" style={{ left: "var(--tail, 50%)" }} />
        <span className="flex items-baseline gap-2 text-[11.5px] font-semibold">
          <span className="min-w-0 truncate" style={{ color: ink(m.color) }}>{name}</span>
          {/* B195: the burst's other lines (in the chat). Its room is there from the first render, so a count that comes
              later never widens the bubble (a wider one would be packed again, and move) */}
          <span data-bubble-more={b.count || undefined} aria-hidden={!b.count} title={b.count ? `${b.count} more in the chat` : undefined} className={cn("ml-auto w-[2.5em] shrink-0 text-right font-medium tabular-nums text-muted-foreground", !b.count && "invisible")}>
            +{Math.min(b.count ?? 0, 99)}
          </span>
        </span>
        <span className="mt-0.5 line-clamp-2 break-words">{b.text}</span>
        {b.link && (
          <span className="mt-1.5 flex max-w-full items-center gap-1.5 rounded-lg border bg-muted/50 py-1 pl-1.5 pr-2 text-[12px]">
            <GlobeIcon size={13} className="shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{b.link.title}</span>
            {b.link.host && b.link.host !== b.link.title && <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{b.link.host}</span>}
          </span>
        )}
        {b.long && (
          <span className="mt-2 flex items-center gap-2 border-t pt-1.5 text-[12px]">
            <span className="flex items-center gap-1 font-medium text-foreground"><ChatCircleTextIcon size={13} />Open in chat</span>
            <span className="text-muted-foreground">{b.more === 1 ? "1 more line" : `${b.more} more lines`}</span>
          </span>
        )}
        {/* the time it has left (the frame sets --left); a still screen has no running line */}
        <span aria-hidden className="absolute inset-x-3 bottom-1 h-[2px] overflow-hidden rounded-full bg-muted motion-reduce:hidden">
          <span className="block h-full rounded-full bg-muted-foreground/40" style={{ width: "calc(var(--left, 1) * 100%)" }} />
        </span>
      </button>
    </div>
  );
}

/** an agenda move, as it hangs under the agenda pill: the row on a small pill of its own so it reads over the canvas */
function EventPill({ e, at }: { e: RoomEvent; at: (el: HTMLElement | null) => void }) {
  return (
    <div ref={at} data-room-event={e.b.id} data-leaving={e.b.leaving ? "" : undefined} className="m-fade absolute left-0 top-0" style={{ visibility: "hidden" }}>
      <div
        onPointerEnter={() => holdBubble(e.b.id, true)}
        onPointerLeave={() => holdBubble(e.b.id, false)}
        className="pointer-events-auto flex w-max max-w-[420px] items-center gap-1.5 rounded-full border bg-background/95 px-3 py-1.5 text-[12px] text-muted-foreground shadow-sm backdrop-blur"
      >
        <EventIcon kind={e.line.kind} />
        <span className="min-w-0 truncate" title={`${e.line.actor ? `${e.line.actor} ` : ""}${e.line.text}`}><EventWords line={e.line} /></span>
      </div>
    </div>
  );
}

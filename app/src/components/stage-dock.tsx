// B123: the stage has one header row (the artifact tabs and the stage's own buttons). Everything that belongs to the
// artifact on show (its version, text size, comments, history, edit, its address, open elsewhere) floats in a small pill
// at the bottom right of its pane: quiet at rest (a faint border, no shadow, text still readable), lifted under the
// pointer or the keyboard. Each pane of a split has its own. What the stage adds to a pane (Swap and Close for a split;
// the name, Archive, Expand and Close edge to edge) comes through DockExtras, so a pane never gets two pills.
// The pill fits its pane: it wraps onto a second line rather than clip a control, and the address shrinks first. While a
// walkthrough plays it rides above the walkthrough bar (DockFloor). An embedded app's pill can go to the bottom left.
import { ArrowLineLeftIcon, ArrowLineRightIcon, ArrowsLeftRightIcon, CircleNotchIcon, ClockCounterClockwiseIcon, XIcon } from "@phosphor-icons/react";
import { createContext, useContext, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { DOCK_GAP, dockSide, flipDock, onDockSide, versionText } from "@/lib/dock";
import { memberOf, useIds, useRoster, type Member } from "@/lib/roster";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { closeLeft, showBeside, swapSplit } from "@/lib/view";
import { ago } from "./doc-comments";
import { Presence } from "./presence";

/** what the stage adds to the artifact's own pill in this pane */
export const DockExtras = createContext<ReactNode>(null);
export const useDockExtras = () => useContext(DockExtras);
/** how far above the pane's foot the pill sits (higher while the walkthrough bar is there) */
export const DockFloor = createContext(DOCK_GAP);

/** A pill button: an icon, or an icon and a short count. Pressed (a drawer open) reads as such. */
export const DOCK_BTN =
  "flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-1.5 text-[12px] text-inherit outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted aria-pressed:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-inherit pointer-coarse:h-9 pointer-coarse:min-w-9";

/** a round icon button in the stage bar (stage-bar.tsx); a finger gets a bigger one */
export const BAR_BTN =
  "grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-9";

/** a member's orb at the stage bar's size: the same glass as the top bar */
export function BarOrb({ id, size = 18 }: { id: string; size?: number }) {
  const m = memberOf(useRoster(), id);
  const host = useIds().host;
  return (
    <span className="grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <Presence m={m} size={size} orb={Math.round(size * 0.92)} mark={m.id === host ? "conn" : undefined} className="pointer-events-none" />
    </span>
  );
}

export function DockSep() {
  return <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />;
}

/** The floating pill, in a row as wide as its pane (minus its margins) that lets every click through but the pill's.
 *  `bottom`: its own floor (a board's sits above Excalidraw's footer); `right`: room kept on the right (a drawer). */
export function StageDock({ children, label = "Artifact controls", side = "right", bottom, right = DOCK_GAP }: { children?: ReactNode; label?: string; side?: "left" | "right"; bottom?: number; right?: number }) {
  const extras = useDockExtras();
  const floor = useContext(DockFloor);
  if (!children && !extras) return null;
  const row: CSSProperties = { bottom: Math.max(bottom ?? DOCK_GAP, floor), left: DOCK_GAP, right };
  return (
    <div data-stage-dock-row="" style={row} className={cn("@container/dock pointer-events-none absolute z-20 flex", side === "left" ? "justify-start" : "justify-end")}>
      <div
        role="toolbar"
        aria-label={label}
        data-stage-dock=""
        data-side={side}
        className={cn("m-dock pointer-events-auto flex min-w-0 max-w-full flex-wrap items-center gap-0.5 rounded-[19px] border bg-background/95 p-1 text-[12px] backdrop-blur", side === "left" ? "justify-start" : "justify-end")}
      >
        {children}
        {children && extras && <DockSep />}
        {extras}
      </div>
    </div>
  );
}

/** "v3 by Codex, 2 min ago" (for a tab's tooltip and the chip's label) */
export const versionLine = (a: Artifact, roster: Member[]) => versionText(a, a.writer ? memberOf(roster, a.writer).name : null, ago);

/** The version chip: the version and who wrote it; a click opens the history. While an agent writes, it says so. */
export function VersionChip({ a, on, onClick }: { a: Artifact; on: boolean; onClick: () => void }) {
  const roster = useRoster();
  const line = versionLine(a, roster);
  return (
    <button type="button" onClick={onClick} aria-pressed={on} aria-label={`History: ${line}`} title={`${a.name}\n${line}\nVersion history`} data-version-chip="" className={cn(DOCK_BTN, "px-2")}>
      {a.writing ? <CircleNotchIcon size={13} className="shrink-0 animate-spin text-director" /> : <ClockCounterClockwiseIcon size={14} className="shrink-0" />}
      {a.writing ? (
        <span className="text-director">writing</span>
      ) : (
        <span className="tabular-nums">
          {a.version ? `v${a.version}` : "new"}
          {a.writer && <span className="@max-[360px]/dock:hidden"> · {memberOf(roster, a.writer).name}</span>}
        </span>
      )}
    </button>
  );
}

/** A split pane's own controls: the right one swaps or closes the split, the left one closes its side. */
export function SplitControls({ side, name }: { side: "left" | "right"; name: string }) {
  return (
    <>
      {side === "right" && (
        <button type="button" aria-label="Swap sides" title="Swap sides" className={DOCK_BTN} onClick={() => swapSplit()}>
          <ArrowsLeftRightIcon size={14} />
        </button>
      )}
      <button
        type="button"
        aria-label={side === "right" ? "Close the split" : `Close ${name} on this side`}
        title={side === "right" ? "Close the split" : "Close this side"}
        className={DOCK_BTN}
        onClick={() => (side === "right" ? showBeside(null) : closeLeft())}
      >
        <XIcon size={13} />
      </button>
    </>
  );
}

/** Which corner this artifact's pill is in, and the button that moves it (an embedded app may have its own controls there). */
export function useDockSide(id: string) {
  return useSyncExternalStore(onDockSide, () => dockSide(id), () => "right" as const);
}
export function CornerButton({ id, side }: { id: string; side: "left" | "right" }) {
  const label = side === "right" ? "Move these controls to the bottom left" : "Move these controls to the bottom right";
  return (
    <button type="button" aria-label={label} title={label} className={DOCK_BTN} onClick={() => flipDock(id)}>
      {side === "right" ? <ArrowLineLeftIcon size={14} /> : <ArrowLineRightIcon size={14} />}
    </button>
  );
}

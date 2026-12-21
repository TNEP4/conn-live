// The stage: artifacts. One artifact with the panel closed = edge to edge (`bare`: the board's native chrome; a name
// pill at the bottom); otherwise a tabbed card with ONE header row, the tabs and the stage's buttons (B123). What belongs
// to the artifact on show (version, text size, comments, history, edit) floats in its pill (stage-dock.tsx); a web tab's
// or a local app's address, the walkthrough and a view proposal share one bar at the stage's foot (stage-bar.tsx).
// Both are the same tree, so a layout change never reloads a page or loses the reader's place (B101). The card can split to show two artifacts side by side. A `writing` artifact shows a spinner in its tab.
// Excalidraw and Mermaid are code-split: they load when first shown.
import {
  AppWindowIcon,
  ArchiveIcon,
  ArrowCounterClockwiseIcon,
  ArrowSquareLeftIcon,
  ArrowsLeftRightIcon,
  CheckIcon,
  SquareSplitHorizontalIcon,
  BrowserIcon,
  ChalkboardSimpleIcon,
  CircleNotchIcon,
  CodeIcon,
  CornersOutIcon,
  FileTextIcon,
  FlagIcon,
  FlowArrowIcon,
  GlobeIcon,
  ImageIcon,
  ListNumbersIcon,
  SquaresFourIcon,
  StairsIcon,
  XIcon,
} from "@phosphor-icons/react";
import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { Tabs, TabsList, TabsTab } from "@ui-sdk/react/tabs";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { renderKind, visibleArtifacts, type RenderKind } from "@/lib/artifact-kind";
import { memberOf, useRoster, type Member } from "@/lib/roster";
import { useStore } from "@/lib/store";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { doAction } from "@/lib/api";
import { nameOf } from "@/lib/roster";
import { showToast } from "@/lib/toast";
import { focusArtifact, setLayout, showBeside, swapSplit } from "@/lib/view";
import { splitPanes } from "@/lib/split";
import { keepState, keptApps } from "@/lib/keep";
import { canvasMayUnload } from "@/lib/canvas-drive";
import { archiveArtifact } from "@/lib/ui";
import { followHand } from "@/lib/motion";
import { CSS_MS } from "@/lib/spring";
import { useGlide, useStay } from "./motion";
import { ICON_BTN, PANEL, PANEL_HEAD, RegionControls, TAB } from "./primitives";
import { DocView } from "./doc";
import { PageView } from "./page";
import { ChoicesView } from "./renderers/choices";
import { LadderView } from "./renderers/ladder";
import { AppView, CodeView, FrameView, ImageView, MermaidView, SvgView } from "./renderers/media";
import { DOCK_BTN, DockExtras, DockFloor, SplitControls, StageDock, versionLine } from "./stage-dock";
import { BARE_PILL_TOP, DOCK_GAP, dockFloor, STAGE_BAR, tourBand } from "@/lib/dock";
import { pillsLifted } from "@/lib/stage-bar";
import { useProposal } from "@/lib/proposal";
import { isBarPage, PageInBar, StageBar } from "./stage-bar";

const Whiteboard = lazy(() => import("./whiteboard").then((m) => ({ default: m.Whiteboard })));

export const tabLabel = (a: Artifact) => {
  const k = renderKind(a);
  if (k === "board") return /^board(\.excalidraw)?$/i.test(a.name) ? "Whiteboard" : a.name.replace(/\.excalidraw$/i, "");
  if ((k === "url" || k === "app") && a.title) return a.title;
  if (k === "url" || k === "app") return a.name.replace(/\.url$/i, "").replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (k === "code") return a.name;
  if (k === "choices") return /^c\d+\.choices\.json$/i.test(a.name) ? "Choices" : a.name.replace(/\.choices\.json$/i, "");
  if ((k === "markdown" || k === "html") && a.title) return a.title.length > 48 ? `${a.title.slice(0, 46).trimEnd()}...` : a.title; // its first heading (9 Dec)
  const base = a.name.replace(/\.(choices\.json|ladder\.md|[a-z0-9]+)$/i, "").replace(/[-_]+/g, " ").trim() || a.name;
  return base[0].toUpperCase() + base.slice(1) + (k === "ladder" ? " ladder" : "");
};

export const KIND_ICON: Record<RenderKind, ReactNode> = {
  board: <ChalkboardSimpleIcon size={16} />,
  markdown: <FileTextIcon size={16} />,
  ladder: <StairsIcon size={16} />,
  choices: <SquaresFourIcon size={16} />,
  mermaid: <FlowArrowIcon size={16} />,
  image: <ImageIcon size={16} />,
  svg: <ImageIcon size={16} />,
  html: <BrowserIcon size={16} />,
  url: <GlobeIcon size={16} />,
  app: <AppWindowIcon size={16} />,
  code: <CodeIcon size={16} />,
};
export const iconOf = (a: Artifact) => KIND_ICON[renderKind(a)] ?? <ListNumbersIcon size={16} />;

/** B10: flag an artifact FYI (or take the flag off). The room learns it silently: no task, no speech, no stage change. */
export function setFlag(name: string, on: boolean) {
  doAction("artifact.flag", { name, on }).catch((e: Error) => showToast({ text: `Could not ${on ? "flag" : "unflag"} it: ${e.message.replace(/^\d+ [^:]*: /, "")}`, tone: "error" }));
}
const flagTitle = (f: { by: string; at: string } | undefined) => (f ? `Flagged FYI by ${nameOf(f.by)} at ${new Date(f.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "");

/** A tab's tooltip (B123): what the second header row used to say (the file or address, its version, who wrote it,
 *  when), then what a right click offers. */
function tabTitle(a: Artifact, roster: Member[], onRight: boolean, flag: { by: string; at: string } | undefined) {
  if (a.id.startsWith("job:")) return `Generating: ${a.name}`;
  const k = renderKind(a);
  const what = k === "url" || k === "app" ? a.url : a.name;
  const lines = [what, versionLine(a, roster), onRight ? "On the right" : "Right click to flag FYI, show beside or archive"];
  if (flag) lines.push(flagTitle(flag));
  return lines.join("\n");
}

/** Kinds that draw their own floating pill (B123); the others get a bare one when the stage adds controls to their pane. */
const OWN_DOCK = new Set<RenderKind>(["board", "markdown", "html", "url", "app", "code"]);

export function ArtifactView({ a }: { a: Artifact }) {
  const view = <ArtifactBody a={a} />;
  if (OWN_DOCK.has(renderKind(a))) return view;
  return (
    <div className="relative size-full">
      {view}
      <StageDock />
    </div>
  );
}

function ArtifactBody({ a }: { a: Artifact }) {
  const dark = useStore((s) => s.dark);
  const highlight = useStore((s) => (s.view.stage.tab === a.id ? s.view.stage.highlight : null));
  switch (renderKind(a)) {
    case "board":
      return (
        <Suspense fallback={<div className="grid size-full place-items-center text-muted-foreground"><CircleNotchIcon className="animate-spin" /></div>}>
          <Whiteboard artifact={a} theme={dark ? "dark" : "light"} highlight={highlight} />
        </Suspense>
      );
    case "markdown":
      return <DocView a={a} />;
    case "ladder":
      return <LadderView a={a} />;
    case "choices":
      return <ChoicesView a={a} />;
    case "mermaid":
      return <MermaidView a={a} />;
    case "image":
      return <ImageView a={a} />;
    case "svg":
      return <SvgView a={a} />;
    case "app":
      return <AppView a={a} />;
    case "url":
      return <FrameView a={a} external />;
    case "html":
      // a deck the room made (B87, server/deck.mjs): one screen a slide; every other page has parts to point at (B99)
      if (/-deck(-\d+)?\.html$/i.test(a.id)) return <FrameView a={a} deck slide={Number(/^slide (\d+)$/.exec(highlight ?? "")?.[1]) || undefined} />;
      return <PageView a={a} />;
    default:
      return <CodeView a={a} />;
  }
}

/** The stage as a tabbed card: several artifacts, or any time it shares the row with the panel. With a split
 *  (view.stage.beside) two artifacts sit side by side: the focused one on the left, the other on the right, a gutter
 *  between them. Open a split from a tab's menu (right click), the Split button, or by dragging a tab onto the right
 *  half; close it from the right pane's X or the Split button. */
export function StageCard({ full, bare }: { full?: boolean; bare?: boolean }) {
  const files = visibleArtifacts(useStore((s) => s.artifacts));
  const jobs = useStore((s) => s.imageJobs);
  const artifacts = jobs.length ? [...files, ...jobs] : files;
  const active = useStore((s) => s.layout.stageTab);
  const stage = useStore((s) => s.view.stage);
  const roster = useRoster();
  const walking = useStore((s) => !!s.walkthrough);
  const proposing = !!useProposal();
  const shown = useStore((s) => s.layout.stage !== "hidden");
  // a running image job has no artifact yet, so peeking at its tab is local, not a view action
  const [peek, setPeek] = useState<string | null>(null);
  useEffect(() => setPeek(null), [active]);
  const ids = artifacts.map((a) => a.id);
  const panes = splitPanes({ ...stage, tab: active ?? stage.tab }, files.map((a) => a.id), files[files.length - 1]?.id ?? null);
  const leftId = (peek && ids.includes(peek) ? peek : null) ?? panes.left ?? ids[ids.length - 1] ?? null;
  const rightId = panes.right && panes.right !== leftId ? panes.right : null;
  const current = artifacts.find((a) => a.id === leftId);
  const right = rightId ? artifacts.find((a) => a.id === rightId) : undefined;
  const [ratio, setRatio] = useSplitRatio();
  // a split that closes: the page that goes leaves to its own side, over the one that stays and takes the room
  const pair = useRef<[left: string, right: string] | null>(null);
  if (right && leftId) pair.current = [leftId, right.id];
  const closing = useStay(!!right, CSS_MS.calm) === "out";
  const goneId = closing && pair.current ? ([pair.current[1], pair.current[0]].find((id) => id !== leftId) ?? null) : null;
  const goneSide = goneId === pair.current?.[1] ? "right" : "left";
  // B134: a local app off the stage stays loaded for a minute after it left (a quick look elsewhere and back is instant),
  // then it is let go only when nothing can be lost: no walkthrough on, and a canvas that says it holds nothing unsent
  // (lib/keep.ts, lib/canvas-messages.ts mayUnload). A hidden frame keeps running; one that may not go yet is kept.
  const keepRef = useRef(keepState());
  const touring = useStore((s) => !!s.walkthrough);
  const [, wake] = useState(0);
  const lingering = keptApps(keepRef.current, [leftId, rightId, goneId], artifacts.filter((a) => renderKind(a) === "app").map((a) => a.id), Date.now(), { mayGo: (id) => !touring && canvasMayUnload(id) });
  useEffect(() => {
    if (lingering.next === null) return;
    const t = setTimeout(() => wake((n) => n + 1), Math.max(0, lingering.next - Date.now()) + 50);
    return () => clearTimeout(t);
  }, [lingering.next]);
  const body = useRef<HTMLDivElement>(null);
  const [drop, setDrop] = useState<"left" | "right" | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const canSplit = files.length > 1;
  const onDrop = (side: "left" | "right", id: string) => {
    if (!ids.includes(id) || id.startsWith("job:")) return;
    if (side === "right") {
      if (id === rightId) return;
      if (id === leftId) return rightId ? swapSplit() : undefined; // the focused one cannot sit beside itself
      return showBeside(id);
    }
    if (id !== leftId) focusArtifact(id); // focusing the right-hand one swaps the panes (server rule)
  };
  const tabMenu = menuFor ? artifacts.find((a) => a.id === menuFor) : undefined;
  // the stage bar holds one page's address: the focused pane's, else the other's (stage-bar.tsx)
  const barPage = [current, right].find(isBarPage) ?? null;
  const bareBoard = !!bare && !!current && renderKind(current) === "board";
  // B340: while a walkthrough runs, its bar docks in a band of its own at the stage's bottom edge: the panes end above
  // it, so the bar covers no page and no pane's pill sits on it (a bare board keeps its own pill there: the bar rides above)
  const docked = walking && !bareBoard;
  // otherwise every pane's pill rides above the bar whenever it shows, by the bar's measured height (it wraps on a narrow stage)
  const lifted = !docked && pillsLifted({ tour: walking, page: !!barPage, proposal: proposing });
  const [barHeight, setBarHeight] = useState<number>(STAGE_BAR.height);
  const flags = useStore((s) => s.flags);
  const flagOf = (id: string) => flags.find((f) => f.name === id);
  return (
    <section className={cn(PANEL, "size-full", bare && "bg-background")} data-split={right ? "" : undefined}>
      <Tabs value={current?.id ?? null} onValueChange={(v) => {
          if (!v) return;
          if (String(v).startsWith("job:")) return setPeek(String(v));
          setPeek(null);
          if (v === rightId) return; // already on screen, on the right
          focusArtifact(v as string);
        }} className="flex h-full flex-col">
        {!bare && <div className={cn(PANEL_HEAD, "m-fade")}>
          <Menu>
            <MenuContextTrigger
              className="flex min-w-0 flex-1"
              onContextMenuCapture={(e) => setMenuFor((e.target as HTMLElement).closest<HTMLElement>("[data-artifact-tab]")?.dataset.artifactTab ?? null)}
            >
              <TabsList aria-label="Artifacts" className="flex min-w-0 gap-0.5 overflow-x-auto [scrollbar-width:none]">
                {artifacts.map((a) => (
                  <TabsTab
                    key={a.id}
                    value={a.id}
                    data-artifact-tab={a.id}
                    data-beside={a.id === rightId ? "" : undefined}
                    draggable={!a.id.startsWith("job:")}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DRAG_TYPE, a.id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnd={() => setDrop(null)}
                    className={cn(TAB, "data-[beside]:bg-muted data-[beside]:text-foreground")}
                    data-flagged={flagOf(a.id) ? "" : undefined}
                    title={tabTitle(a, roster, a.id === rightId, flagOf(a.id))}
                  >
                    {a.writing ? <CircleNotchIcon size={15} className="animate-spin text-director" aria-label={`${a.writer ? memberOf(roster, a.writer).name : "An agent"} is writing`} /> : iconOf(a)}
                    <span className="max-w-[180px] truncate">{tabLabel(a)}</span>
                    {flagOf(a.id) && <FlagIcon size={13} weight="fill" className="-ml-0.5 shrink-0 text-amber-500 dark:text-amber-400" aria-label="Flagged FYI" data-flag-glyph="" />}
                    {right && (a.id === leftId || a.id === rightId) && <SideGlyph right={a.id === rightId} />}
                  </TabsTab>
                ))}
              </TabsList>
            </MenuContextTrigger>
            <MenuContent sideOffset={4} className={MENU}>
              {tabMenu && !tabMenu.id.startsWith("job:") ? (
                <>
                  {tabMenu.id !== leftId && tabMenu.id !== rightId && (
                    <MenuItem value="here" onSelect={() => focusArtifact(tabMenu.id)} className={MENU_ITEM}>
                      <ArrowSquareLeftIcon size={15} className="text-muted-foreground" /> Open on the left
                    </MenuItem>
                  )}
                  {tabMenu.id !== rightId && tabMenu.id !== leftId && (
                    <MenuItem value="beside" onSelect={() => showBeside(tabMenu.id)} className={MENU_ITEM}>
                      <SquareSplitHorizontalIcon size={15} className="text-muted-foreground" /> Show beside
                    </MenuItem>
                  )}
                  {right && (
                    <MenuItem value="swap" onSelect={() => swapSplit()} className={MENU_ITEM}>
                      <ArrowsLeftRightIcon size={15} className="text-muted-foreground" /> Swap sides
                    </MenuItem>
                  )}
                  {right && (
                    <MenuItem value="close" onSelect={() => showBeside(null)} className={MENU_ITEM}>
                      <XIcon size={15} className="text-muted-foreground" /> Close the split
                    </MenuItem>
                  )}
                  {!right && tabMenu.id === leftId && files.length > 1 && (
                    <MenuItem value="none" disabled className={MENU_ITEM}>
                      Right click another tab to show it beside this one
                    </MenuItem>
                  )}
                  {(right || tabMenu.id !== leftId || files.length > 1) && <MenuSeparator className="my-1 h-px bg-border" />}
                  <MenuItem value="flag" onSelect={() => setFlag(tabMenu.id, !flagOf(tabMenu.id))} className={MENU_ITEM} title="The room learns it is relevant, silently: nobody is asked to do anything">
                    <FlagIcon size={15} weight={flagOf(tabMenu.id) ? "regular" : "fill"} className={flagOf(tabMenu.id) ? "text-muted-foreground" : "text-amber-500 dark:text-amber-400"} />
                    {flagOf(tabMenu.id) ? "Remove flag" : "Flag FYI"}
                  </MenuItem>
                  <MenuItem value="archive" onSelect={() => void archiveArtifact(tabMenu, true, tabLabel(tabMenu))} className={MENU_ITEM} title="Off the tab bar; the file stays, and it comes back from Archived">
                    <ArchiveIcon size={15} className="text-muted-foreground" /> Archive
                  </MenuItem>
                </>
              ) : (
                <MenuItem value="none" disabled className={MENU_ITEM}>
                  Nothing to split yet
                </MenuItem>
              )}
            </MenuContent>
          </Menu>
          <RegionControls full={full} label="artifacts" onToggleFull={() => setLayout({ stage: full ? "open" : "full" }, "stage")} onClose={() => setLayout({ stage: "hidden" }, "stage")}>
            <ArchivedMenu />
            {canSplit && <SplitMenu files={files} leftId={leftId} rightId={rightId} />}
          </RegionControls>
        </div>}
        <div
          ref={body}
          data-mid={right || goneId ? undefined : ""}
          // B279: the stage bar's tour controls show while the pointer is over the stage (CSS hover, which holds over a
          // canvas iframe too)
          className="group/stage relative flex min-h-0 flex-1"
          data-tour-band={docked ? "" : undefined}
          style={docked ? { paddingBottom: tourBand(barHeight || STAGE_BAR.height) } : undefined}
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
            e.preventDefault();
            const r = body.current!.getBoundingClientRect();
            setDrop(e.clientX - r.left > r.width / 2 ? "right" : "left");
          }}
          onDragLeave={(e) => {
            if (!body.current?.contains(e.relatedTarget as Node)) setDrop(null);
          }}
          onDrop={(e) => {
            const id = e.dataTransfer.getData(DRAG_TYPE);
            const side = drop;
            setDrop(null);
            if (id && side) {
              e.preventDefault();
              onDrop(side, id);
            }
          }}
        >
          {artifacts.map((a) => {
            const kind = renderKind(a);
            const keep = kind === "board" || (kind === "app" && lingering.keep.has(a.id));
            const side = a.id === leftId ? "left" : a.id === rightId ? "right" : null;
            const gone = !side && a.id === goneId;
            if (!side && !keep && !gone) return null;
            return (
              <div
                key={a.id}
                data-pane={side ?? undefined}
                data-leaving={gone ? "" : undefined}
                inert={gone}
                className={cn("min-w-0 flex-col", side || gone ? "flex" : "hidden", (side ?? goneSide) === "right" ? "m-side" : "m-side-left", side === "right" && "relative z-10 bg-card", gone && "pointer-events-none absolute inset-y-0 z-10 bg-card", gone && (goneSide === "right" ? "right-0" : "left-0"))}
                style={gone ? { width: `${(goneSide === "right" ? 1 - ratio : ratio) * 100}%` } : side ? { order: side === "right" ? 2 : 0, flex: right ? `${side === "left" ? ratio : 1 - ratio} 1 0` : "1 1 0" } : undefined}
              >
                <Half side={gone ? goneSide : right && side ? side : "whole"}>
                  {/* B123: no pane header; a split pane's Swap and Close, and an edge-to-edge app's Expand and Close, ride in its pill */}
                  <DockExtras.Provider value={(right && side) || gone ? <SplitControls side={side ?? goneSide} name={tabLabel(a)} /> : bare && kind !== "board" ? <BareControls a={a} /> : null}>
                    <DockFloor.Provider value={dockFloor(lifted, DOCK_GAP, barHeight || STAGE_BAR.height)}>
                      <PageInBar.Provider value={barPage?.id ?? null}>
                        <ArtifactView a={a} />
                      </PageInBar.Provider>
                    </DockFloor.Provider>
                  </DockExtras.Provider>
                </Half>
              </div>
            );
          })}
          {right && <SplitGutter order={1} onDrag={(dx) => (followHand(), setRatio(ratio + dx / Math.max(1, body.current?.clientWidth ?? 1)))} />}
          {drop && canSplit && (
            <div className="pointer-events-none absolute inset-0 z-40 flex gap-2 p-2" aria-hidden>
              <div className={cn("flex flex-1 items-center justify-center rounded-xl border-2 border-dashed text-[13px] font-medium transition-colors", drop === "left" ? "border-ring bg-ring/10 text-foreground" : "border-transparent text-transparent")}>Show here</div>
              <div className={cn("flex flex-1 items-center justify-center gap-2 rounded-xl border-2 border-dashed text-[13px] font-medium transition-colors", drop === "right" ? "border-ring bg-ring/10 text-foreground" : "border-foreground/15 text-muted-foreground")}>
                <SquareSplitHorizontalIcon size={16} /> Show beside
              </div>
            </div>
          )}
          {bareBoard && current && <BarePill a={current} />}
          {/* the tour, a proposal and the page's address: one bar at the foot (option B, 15 Dec); above a bare board's own pill */}
          <StageBar page={barPage} lift={bareBoard ? BARE_PILL_TOP - STAGE_BAR.bottom : 0} docked={docked} active={shown} onHeight={setBarHeight} />
        </div>
      </Tabs>
    </section>
  );
}

/** What a pane shows. When a second one opens beside it, it glides to its half, and back when that one leaves; when the two swap, they fade in. */
function Half({ side, children }: { side: "left" | "right" | "whole"; children: ReactNode }) {
  const ref = useGlide<HTMLDivElement>({ within: side, feel: "pane" });
  return <div ref={ref} className="relative min-h-0 flex-1">{children}</div>;
}

const DRAG_TYPE = "application/x-fermi-artifact";
const MENU = "z-50 min-w-[200px] rounded-xl border bg-popover p-1 text-popover-foreground shadow-[0_20px_60px_-20px_rgb(0_0_0/0.35)] outline-none";
const MENU_ITEM = "flex h-8 cursor-default items-center gap-2.5 rounded-lg px-2 text-[13px] outline-none data-[highlighted]:bg-muted data-[disabled]:text-muted-foreground data-[disabled]:text-[12px]";

/** which half a tab is on, while split */
function SideGlyph({ right }: { right: boolean }) {
  return (
    <span className="ml-0.5 flex h-3 w-4 shrink-0 overflow-hidden rounded-[3px] border border-current opacity-60" aria-label={right ? "on the right" : "on the left"}>
      <span className={cn("h-full w-1/2", right ? "ml-auto bg-current" : "bg-current")} />
    </span>
  );
}

/** The split's ratio (the left pane's share), kept for the session. */
function useSplitRatio() {
  const KEY = "conn-live:split";
  const [r, setR] = useState(() => {
    const v = Number(sessionStorage.getItem(KEY));
    return v > 0.2 && v < 0.8 ? v : 0.5;
  });
  const set = (n: number) => {
    const c = Math.max(0.25, Math.min(0.75, n));
    setR(c);
    sessionStorage.setItem(KEY, c.toFixed(3));
  };
  return [r, set] as const;
}

function SplitGutter({ order, onDrag }: { order: number; onDrag: (dx: number) => void }) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the split"
      tabIndex={0}
      style={{ order }}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onDrag(-32);
        if (e.key === "ArrowRight") onDrag(32);
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        let x = e.clientX;
        const move = (ev: PointerEvent) => {
          onDrag(ev.clientX - x);
          x = ev.clientX;
        };
        const up = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
      }}
      className="group/split relative z-20 w-px shrink-0 cursor-col-resize bg-border outline-none before:absolute before:inset-y-0 before:-left-1.5 before:w-3 before:content-['']"
    >
      <span className="absolute inset-y-0 left-1/2 w-[3px] -translate-x-1/2 rounded-full bg-transparent transition-colors group-hover/split:bg-ring group-focus-visible/split:bg-ring" />
    </div>
  );
}

/** v1.10: the archived artifacts (off the tab bar), one click brings one back and opens it. Only when there are some. */
export function ArchivedMenu() {
  const all = useStore((s) => s.artifacts);
  const archived = all.filter((a) => a.archived);
  if (!archived.length) return null;
  return (
    <Menu>
      <MenuTrigger aria-label={`Archived (${archived.length})`} title={`Archived (${archived.length})`} data-archived-menu="" className={cn(ICON_BTN, "flex w-auto items-center gap-1 px-2 text-[12px] data-[popup-open]:bg-muted data-[popup-open]:text-foreground")}>
        <ArchiveIcon size={16} />
        <span className="tabular-nums">{archived.length}</span>
      </MenuTrigger>
      <MenuContent align="end" sideOffset={6} className={MENU}>
        <div className="px-2 pb-1 pt-1.5 text-[11.5px] text-muted-foreground">Archived: click to bring back</div>
        {archived.map((a) => (
          <MenuItem key={a.id} value={a.id} onSelect={() => void archiveArtifact(a, false).then(() => focusArtifact(a.id))} className={MENU_ITEM}>
            <span className="text-muted-foreground [&>svg]:size-[15px]">{iconOf(a)}</span>
            <span className="max-w-[220px] flex-1 truncate">{tabLabel(a)}</span>
            <ArrowCounterClockwiseIcon size={13} className="text-muted-foreground" />
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** The Split button in the stage header: show another artifact beside the focused one, swap, or close the split. */
function SplitMenu({ files, leftId, rightId }: { files: Artifact[]; leftId: string | null; rightId: string | null }) {
  const others = files.filter((a) => a.id !== leftId).slice().reverse();
  return (
    <Menu>
      <MenuTrigger
        aria-label={rightId ? "Split view" : "Show two side by side"}
        title={rightId ? "Split view" : "Show two side by side"}
        className={cn(ICON_BTN, "data-[popup-open]:bg-muted data-[popup-open]:text-foreground", rightId && "text-foreground")}
      >
        <SquareSplitHorizontalIcon size={16} weight={rightId ? "fill" : "regular"} />
      </MenuTrigger>
      <MenuContent align="end" sideOffset={6} className={MENU}>
        <div className="px-2 pb-1 pt-1.5 text-[11.5px] text-muted-foreground">{rightId ? "On the right" : "Show beside"}</div>
        {others.map((a) => (
          <MenuItem key={a.id} value={a.id} onSelect={() => a.id !== rightId && showBeside(a.id)} className={MENU_ITEM}>
            <span className="text-muted-foreground [&>svg]:size-[15px]">{iconOf(a)}</span>
            <span className="max-w-[220px] flex-1 truncate">{tabLabel(a)}</span>
            {a.id === rightId && <CheckIcon size={13} weight="bold" />}
          </MenuItem>
        ))}
        {rightId && (
          <>
            <MenuSeparator className="my-1 h-px bg-border" />
            <MenuItem value="swap" onSelect={() => swapSplit()} className={MENU_ITEM}>
              <ArrowsLeftRightIcon size={15} className="text-muted-foreground" /> Swap sides
            </MenuItem>
            <MenuItem value="close" onSelect={() => showBeside(null)} className={MENU_ITEM}>
              <XIcon size={15} className="text-muted-foreground" /> Close the split
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}

/** One artifact, panel closed: edge to edge, with no tab bar. Its name and the stage's buttons ride in the artifact's own
 *  pill (B123: one pill, so the two never meet). */
function BareControls({ a }: { a: Artifact }) {
  const roster = useRoster();
  return (
    <>
      <span className="flex min-w-0 shrink items-center gap-1.5 px-1.5" title={a.name}>
        <span className="shrink-0 [&>svg]:size-[14px]">{a.writing ? <CircleNotchIcon className="animate-spin text-director" /> : iconOf(a)}</span>
        <span className="min-w-0 max-w-[min(220px,40cqw)] truncate">{tabLabel(a)}</span>
        {a.writer && <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: memberOf(roster, a.writer).color }} />}
      </span>
      <button type="button" aria-label="Archive" title="Archive: off the tab bar, the file stays" className={DOCK_BTN} onClick={() => void archiveArtifact(a, true, tabLabel(a))}>
        <ArchiveIcon size={14} />
      </button>
      <button type="button" aria-label="Expand artifacts" title="Expand" className={DOCK_BTN} onClick={() => setLayout({ stage: "full" }, "stage")}>
        <CornersOutIcon size={14} />
      </button>
      <button type="button" aria-label="Close artifacts" title="Close" className={DOCK_BTN} onClick={() => setLayout({ stage: "hidden" }, "stage")}>
        <XIcon size={13} />
      </button>
    </>
  );
}

/** A board edge to edge keeps its name pill in the middle, clear of Excalidraw's zoom (bottom left) and of its own pill
 *  (bottom right, above Excalidraw's footer). */
function BarePill({ a }: { a: Artifact }) {
  const roster = useRoster();
  const names = useStore((s) => s.names);
  return (
    <div className="m-fade pointer-events-none absolute bottom-4 left-1/2 z-10 flex max-w-[calc(100%-260px)] -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border bg-background/90 py-1 pl-3 pr-1 text-[12px] text-muted-foreground shadow-sm backdrop-blur">
      {a.writing ? <CircleNotchIcon size={14} className="shrink-0 animate-spin text-director" /> : <span className="shrink-0">{iconOf(a)}</span>}
      <span className="min-w-0 truncate">{a.name} · you, {names.voice} and {names.director} draw here</span>
      {a.writer && <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: memberOf(roster, a.writer).color }} />}
      <span className="pointer-events-auto ml-1 flex shrink-0 items-center border-l pl-1">
        <button type="button" aria-label="Archive" title="Archive: off the tab bar, the file stays" className={cn(ICON_BTN, "size-6 rounded-full")} onClick={() => void archiveArtifact(a, true, tabLabel(a))}>
          <ArchiveIcon size={13} />
        </button>
        <button type="button" aria-label="Expand artifacts" title="Expand" className={cn(ICON_BTN, "size-6 rounded-full")} onClick={() => setLayout({ stage: "full" }, "stage")}>
          <CornersOutIcon size={13} />
        </button>
        <button type="button" aria-label="Close artifacts" title="Close" className={cn(ICON_BTN, "size-6 rounded-full")} onClick={() => setLayout({ stage: "hidden" }, "stage")}>
          <XIcon size={12} />
        </button>
      </span>
    </div>
  );
}

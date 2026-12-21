// The room. Regions: orb (left), stage (artifacts), panel (chat / telemetry / files / settings).
// The view state lives in lib/view.ts (server-owned view.json); this file only turns it into columns.
import { CircleNotchIcon, EyeIcon, UploadSimpleIcon } from "@phosphor-icons/react";
import { createFileInputController, FileInput, FileInputDropzone } from "@ui-sdk/react/file-input";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { visibleArtifacts } from "@/lib/artifact-kind";
import { requestTakeover, TAB_ID } from "@/lib/control";
import { api } from "@/lib/api";
import { getState, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { showPanel } from "@/lib/view";
import { connect } from "@/lib/voice";
import { StageCard } from "./components/artifacts";
import { Dock, FloatingCaption, OrbStage } from "./components/call";
import { addFiles } from "./components/chat";
import { Panel } from "./components/panel";
import { PauseOverlay } from "./components/pause";
import { ToastView } from "./components/toast";
import { ChatBubbles } from "./components/chat-bubbles";
import { TopBar } from "./components/topbar";
import { TabIcon } from "./components/conn-mark";
import { JoinPhoneDialog } from "./components/join-phone";
import { LinkDialog } from "./components/link-dialog";
import { preloadMarkdown } from "./components/markdown";
import { PhoneRoom, Unpaired } from "./components/phone";
import { remote } from "@/lib/device";
import { useNarrow } from "@/lib/mobile";
import { FOOT } from "@/lib/crew";
import { followHand, touch } from "@/lib/motion";
import { useBarHeight } from "@/lib/proposal";
import { Column, Pane } from "./components/motion";
import { MIN_ORB_FLEX, MIN_STAGE, availWidth, fitColumns } from "@/lib/columns";

/** A drag handle on a gutter. Widths are remembered per layout shape for the session. */
/** the window's width, kept as it resizes */
function useWindowWidth() {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}

function useWidth(key: string, initial: number) {
  const storageKey = `conn-live:w:${key}`;
  const [w, setW] = useState<number | null>(() => {
    const v = Number(sessionStorage.getItem(storageKey));
    return v > 0 ? v : null;
  });
  useEffect(() => {
    const v = Number(sessionStorage.getItem(storageKey));
    setW(v > 0 ? v : null);
  }, [storageKey]);
  const set = (n: number) => {
    setW(n);
    sessionStorage.setItem(storageKey, String(Math.round(n)));
  };
  return [w ?? initial, set, w !== null] as const;
}

function Gutter({ side, onDrag: drag, label }: { side: "right" | "left"; onDrag: (dx: number) => void; label: string }) {
  const onDrag = (dx: number) => { followHand(); drag(dx); };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onDrag(-24);
        if (e.key === "ArrowRight") onDrag(24);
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
      className={cn("group/gutter absolute inset-y-0 z-30 w-3 cursor-col-resize outline-none", side === "right" ? "-right-3" : "-left-3")}
    >
      <span className="absolute inset-y-8 left-1/2 w-px -translate-x-1/2 rounded-full bg-transparent transition-colors group-hover/gutter:bg-ring group-focus-visible/gutter:bg-ring" />
    </div>
  );
}

/** Observer tabs and a dropped stream get one slim strip under the top bar. */
function RoomStrip() {
  const control = useStore((s) => s.control);
  const sse = useStore((s) => s.sse);
  const [taking, setTaking] = useState(false);
  if (control === "other")
    return (
      <div className="mx-3 mb-2 flex h-9 shrink-0 items-center gap-2.5 rounded-xl border bg-muted/50 pl-3 pr-1 text-[12.5px] text-muted-foreground animate-in fade-in-0 slide-in-from-top-1 duration-200">
        <EyeIcon size={15} className="shrink-0 text-foreground/70" />
        <span className="font-medium text-foreground">Watching</span>
        <span className="truncate">This room is live in another tab: the microphone, the voices and every change happen there.</span>
        <button
          type="button"
          disabled={taking}
          onClick={async () => {
            setTaking(true);
            await api.takeControl(TAB_ID).catch((e) => console.warn("take control failed", e));
            await requestTakeover();
            setTaking(false);
            if (getState().control !== "other") void connect();
          }}
          className="ml-auto flex h-7 shrink-0 items-center gap-1.5 rounded-lg bg-foreground px-3 font-medium text-background disabled:opacity-60"
        >
          {taking && <CircleNotchIcon size={12} className="animate-spin" />}
          Take over here
        </button>
      </div>
    );
  if (sse === "reconnecting")
    return (
      <div className="mx-3 mb-2 flex h-8 shrink-0 items-center gap-2 rounded-xl bg-muted/50 px-3 text-[12px] text-muted-foreground">
        <CircleNotchIcon size={12} className="animate-spin" />
        Reconnecting to the room. Nothing is lost: it catches up from where it left off.
      </div>
    );
  return null;
}

export function App() {
  const loaded = useStore((s) => s.loaded);
  const loadError = useStore((s) => s.loadError);
  const layout = useStore((s) => s.layout);
  const artifacts = visibleArtifacts(useStore((s) => s.artifacts));
  const imageJobs = useStore((s) => s.imageJobs.length);
  const captionShowing = useStore((s) => s.captionsOn && s.turns.some((t) => t.text || !t.done));
  const dark = useStore((s) => s.dark);
  const [fileController] = useState(createFileInputController);
  const narrow = useNarrow();

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  useEffect(() => {
    if (loaded) preloadMarkdown();
  }, [loaded]);

  useLayoutEffect(touch); // anything this draws may have moved: one look, before the paint (lib/motion.ts)

  const orbShown = layout.orb !== "mini";
  const stageShown = layout.stage !== "hidden";
  const panelShown = layout.panel !== "hidden";
  const bareArtifact = orbShown && layout.stage === "open" && !panelShown && artifacts.length === 1 && !imageJobs ? artifacts[0] : null;
  // a split stage (two artifacts side by side) leaves the orb column narrower so each pane keeps a reading width
  const split = useStore((s) => !!s.view.stage.beside && visibleArtifacts(s.artifacts).some((a) => a.id === s.view.stage.beside));
  const shape = `${layout.orb}-${layout.stage}-${layout.panel}-${bareArtifact ? "bare" : split ? "split" : "card"}`;

  const orbDefault = stageShown ? (panelShown ? 400 : bareArtifact ? 540 : split ? 380 : 480) : 0;
  const [orbW, setOrbW] = useWidth(`orb:${shape}`, orbDefault);
  // S23 B312: 480 beside the stage (was 440): the four tabs and the panel's buttons fit with their margins (test call: the
  // panel slightly bigger, so it can be properly displayed). S24 B324: 456 (13:10:29: 480 was a bit too generous, a few
  // pixels tighter); the names still fit (panel.tsx TAB_NAME)
  const panelDefault = layout.panelTab === "settings" || stageShown ? 456 : 620;
  const [panelW, setPanelW] = useWidth(`panel:${shape}`, panelDefault);
  const mainRef = useRef<HTMLElement>(null);
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const mainW = () => mainRef.current?.clientWidth || window.innerWidth;
  // S23 review: the fixed columns fit the window, so the stage (else the orb) keeps its minimum (lib/columns.ts)
  const winW = useWindowWidth();
  const orbFixed = orbShown && stageShown;
  const panelFixed = panelShown && layout.panel === "open" && (stageShown || orbShown);
  const fit = fitColumns({
    avail: availWidth(winW, { columns: +orbShown + +stageShown + +panelShown, padding: bareArtifact ? 0 : orbShown || !(stageShown || panelShown) ? 12 : 24 }),
    orb: orbFixed ? orbW : null, panel: panelFixed ? panelW : null, minFlex: stageShown ? MIN_STAGE : MIN_ORB_FLEX,
  });
  const orbFit = fit.orb ?? orbW;
  const panelFit = fit.panel ?? panelW;

  const orbSize = !stageShown ? (panelShown ? (layout.panelTab === "settings" ? 240 : 210) : 320) : panelShown ? 150 : bareArtifact ? 170 : 160;
  const compact = stageShown || panelShown;
  // the bottom edge when the orb is minimised: the chat composer (if on screen) owns it, then the caption, then the toast
  const composerOnScreen = panelShown && layout.panelTab === "chat";
  // review / a full panel: clear the panel footer and telemetry's jump-to-latest pill too
  // the stage bar (a tour, a proposal, a page's address) sits at the foot of the stage: the floating caption rides above it
  const barHeight = useBarHeight();
  const presenting = barHeight > 0 && stageShown && !orbShown;
  // 34 + a one-line bar (38) = 72; a bar a narrow stage wraps onto two lines lifts it further
  const captionBottom = presenting && !composerOnScreen ? 34 + barHeight : composerOnScreen ? 168 : panelShown && layout.panelTab === "telemetry" ? 96 : panelShown ? 56 : 32;
  const toastBottom = captionBottom + (captionShowing ? 84 : 0);

  let body: ReactNode;
  if (!loaded) body = <div className="grid flex-1 place-items-center text-sm text-muted-foreground">Opening the room</div>;
  else if (loadError)
    body = (
      <div className="grid flex-1 place-items-center px-8 text-center text-sm text-muted-foreground">
        <p className="max-w-md text-balance leading-relaxed">
          Could not reach the Conn Live server ({loadError}). Is <span className="font-mono">conn-live start</span> running?
        </p>
      </div>
    );
  else
    body = (
      <main ref={mainRef} className={cn("relative flex min-h-0 flex-1 border-t transition-colors", bareArtifact ? "" : cn("gap-3 border-transparent pb-3", orbShown || !(stageShown || panelShown) ? "pr-3" : "px-3"), !orbShown || stageShown || panelShown ? "" : "pr-0")}>
        {/* the call reaches the window's edge in every layout: its foot is measured from there (FOOT, lib/crew.ts) */}
        <Column show={orbShown} className={cn("relative flex min-w-0 flex-col", stageShown ? "shrink-0" : "flex-1", !bareArtifact && "-mb-3")} style={stageShown ? { width: orbFit } : undefined}>
          <OrbStage orbSize={orbSize} compact={compact} minimizable={stageShown || panelShown} stageShown={stageShown} />
          <Dock compact={compact} />
          <ToastView bottom={captionShowing ? FOOT.room[compact ? "sm" : "lg"] : FOOT.toast} />
          {stageShown && <Gutter side="right" label="Resize the orb column" onDrag={(dx) => setOrbW(clamp(orbFit + dx, 300, mainW() - 360))} />}
        </Column>
        <Pane order={1} show={stageShown} bare={!!bareArtifact} className="flex-1">
          <StageCard full={layout.stage === "full"} bare={!!bareArtifact} />
        </Pane>
        <Pane
          order={2}
          show={panelShown}
          className={layout.panel === "full" || (!stageShown && !orbShown) ? "flex-1" : "shrink-0"}
          style={panelFixed ? { width: panelFit } : undefined}
          over={layout.panel === "open" && (stageShown || orbShown) && <Gutter side="left" label="Resize the panel" onDrag={(dx) => setPanelW(clamp(panelFit - dx, 340, mainW() - 360))} />}
        >
          <Panel fileController={fileController} />
        </Pane>
        <FloatingCaption shown={!orbShown} bottom={captionBottom} />
        {!orbShown && <ToastView bottom={toastBottom} />}
        <PauseOverlay />
      </main>
    );

  return (
    <FileInput
      multiple
      controller={fileController}
      value={[]}
      onValueChange={(files) => {
        if (!files.length) return;
        addFiles(files);
        const l = getState().layout;
        if (l.panel === "hidden" || l.panelTab !== "chat") showPanel("chat");
      }}
    >
      {loaded && loadError === "unpaired" ? (
        <Unpaired />
      ) : narrow && loaded && !loadError ? (
        <PhoneRoom fileController={fileController} />
      ) : (
        <div className="flex h-dvh w-screen flex-col overflow-hidden bg-background text-foreground antialiased">
          {!narrow && <TopBar />}
          {!narrow && <RoomStrip />}
          {body}
        </div>
      )}
      {loaded && <TabIcon />}
      {loaded && !loadError && !narrow && <ChatBubbles />}
      {!remote && <JoinPhoneDialog />}
      <LinkDialog />
      <FileInputDropzone
        target="document"
        pasteTarget="document"
        className="pointer-events-none fixed inset-0 z-[70] hidden place-items-center bg-background/60 backdrop-blur-sm data-[dragging]:grid"
      >
        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed bg-background/90 px-10 py-8 text-sm shadow-xl">
          <UploadSimpleIcon size={22} className="text-muted-foreground" />
          Drop to attach to the chat
        </div>
      </FileInputDropzone>
    </FileInput>
  );
}

// The phone room (contract v1.3): one screen, one hand. The orb, its status and the caption in the middle; the room
// title and the current agenda item on top; Chat, Stage, the microphone, Pause and End at the thumb. Chat, the
// transcript, the agenda, the stage and Settings are sheets. Everything here is local to the phone: opening a sheet
// never moves the laptop's view.
import {
  CaretDownIcon,
  ChatsCircleIcon,
  CircleNotchIcon,
  EyeIcon,
  GearSixIcon,
  MicrophoneIcon,
  MicrophoneSlashIcon,
  PauseIcon,
  PhoneXIcon,
  PlayIcon,
  SquaresFourIcon,
  StopIcon,
  XIcon,
} from "@phosphor-icons/react";
import type { createFileInputController } from "@ui-sdk/react/file-input";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { visibleArtifacts } from "@/lib/artifact-kind";
import { requestTakeover, TAB_ID } from "@/lib/control";
import { unlockAudio } from "@/lib/mobile";
import { useIds } from "@/lib/roster";
import { getState, useStore } from "@/lib/store";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { connect, requestEnd } from "@/lib/voice";
import { holdByHuman, stopByHuman } from "@/lib/ui";
import { agendaProgress } from "@/lib/agenda-progress";
import { STATE_TEXT } from "@/lib/crew";
import { setThread } from "@/lib/threads";
import { AgendaList, shortLabel } from "./agenda";
import { ArtifactView, iconOf, tabLabel } from "./artifacts";
import { Captions, DialStatus, HostStatusLine, LevelBars, StatusExtra, useCallState, useMic } from "./call";
import { ChatPanel } from "./chat";
import { CrewOrb, useCrew } from "./crew";
import { CSS_MS } from "@/lib/spring";
import { Stay } from "./motion";
import { HostPresence } from "./presence";
import { PauseOverlay } from "./pause";
import { Avatar } from "./primitives";
import { SettingsPanel } from "./settings";
import { ToastView } from "./toast";
import { isBarPage, PageInBar, StageBar } from "./stage-bar";
import { DockFloor } from "./stage-dock";
import { DOCK_GAP, dockFloor, STAGE_BAR } from "@/lib/dock";
import { pillsLifted } from "@/lib/stage-bar";
import { onAccepted, useProposal } from "@/lib/proposal";
import { TranscriptPanel } from "./transcript";
import { SessionClock } from "./topbar";

type SheetKind = "chat" | "stage" | "agenda" | "settings" | null;
type FileController = ReturnType<typeof createFileInputController>;

/* ------------------------------------------------------------------ sheets */

/** A bottom sheet (or a full-screen one). Drag the handle down, tap outside, press Escape or the X to close. */
function Sheet({ open, onClose, title, full, bare, header, children }: { open: boolean; onClose: () => void; title: string; full?: boolean; bare?: boolean; header?: ReactNode; children: ReactNode }) {
  const [dy, setDy] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // on open only: a re-render (the chat moving) must never pull focus out of the composer
  useEffect(() => {
    if (!open) return;
    setDy(0);
    const k = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    addEventListener("keydown", k);
    panel.current?.focus({ preventScroll: true });
    return () => removeEventListener("keydown", k);
  }, [open]);
  const drag = (e: React.PointerEvent) => {
    // only the bare header drags: a capture started on a button would retarget its click to the header
    if (full || (e.target as HTMLElement).closest("button, a, input, [role=tab]")) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    let d = 0;
    const move = (ev: PointerEvent) => setDy((d = Math.max(0, ev.clientY - y0)));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (d > 110) onClose();
      else setDy(0);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <Stay show={open} ms={CSS_MS.calm} className="m-sheet fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-label={title}>
      {!full && <div className="m-shade absolute inset-0 bg-black/35" onClick={onClose} aria-hidden />}
      <div
        ref={panel}
        tabIndex={-1}
        data-held={dy ? "" : undefined}
        className={cn(
          "m-sheet-body absolute inset-x-0 bottom-0 flex flex-col overflow-hidden bg-background outline-none",
          full ? "top-0" : "top-[calc(env(safe-area-inset-top)+2.75rem)] rounded-t-[22px] border-t shadow-[0_-20px_60px_-20px_rgb(0_0_0/0.35)]",
        )}
        style={{ transform: dy ? `translateY(${dy}px)` : undefined, paddingTop: full ? "env(safe-area-inset-top)" : undefined, paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        {!bare && (
          <div className="shrink-0 touch-none select-none" onPointerDown={drag}>
            {!full && <div className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-muted-foreground/30" aria-hidden />}
            <div className="flex h-14 items-center gap-2 pl-4 pr-2">
              <div className="min-w-0 flex-1">{header ?? <span className="text-[17px] font-semibold">{title}</span>}</div>
              <button type="button" aria-label={`Close ${title.toLowerCase()}`} onClick={onClose} className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted active:bg-muted">
                <XIcon size={20} />
              </button>
            </div>
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </div>
    </Stay>
  );
}

/** Two or more segments, at touch size (Chat | Transcript). */
function Segments<T extends string>({ value, items, onChange, label }: { value: T; items: { value: T; label: string; badge?: number }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex rounded-xl bg-muted p-1">
      {items.map((i) => (
        <button
          key={i.value}
          type="button"
          role="tab"
          aria-selected={value === i.value}
          onClick={() => onChange(i.value)}
          className={cn("flex h-9 items-center gap-1.5 rounded-lg px-4 text-[14px] font-medium", value === i.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}
        >
          {i.label}
          {!!i.badge && <span className="rounded-full bg-voice px-1.5 text-[11px] leading-[18px] text-white tabular-nums">{i.badge}</span>}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ top, middle, bottom */

function PhoneTop({ onAgenda, onSettings }: { onAgenda: () => void; onSettings: () => void }) {
  const title = useStore((s) => s.config.title) || "Conn Live";
  const agenda = useStore((s) => s.agenda);
  const changed = useStore((s) => s.settingsLog.unseen);
  const conn = useStore((s) => s.conn);
  const now = agenda.find((a) => a.status === "now");
  return (
    <header className="flex h-[60px] shrink-0 items-center gap-1 pl-2 pr-1">
      <button type="button" onClick={onAgenda} aria-label="Agenda" className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 text-left active:bg-muted">
        <span className={cn("conn-pearl size-3.5 shrink-0 rounded-full", conn === "live" && "ring-2 ring-rec/60 ring-offset-2 ring-offset-background")} aria-hidden />
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[15px] font-semibold leading-tight">{title}</span>
          <span className="flex min-w-0 items-center gap-1 text-[12.5px] leading-tight text-muted-foreground">
            <span className="truncate">{now ? <>Now: <span className="text-foreground">{shortLabel(now.title)}</span></> : agenda.length ? `Agenda: ${agendaProgress(agenda).short}` : "Agenda"}</span>
            <CaretDownIcon size={11} className="shrink-0" />
          </span>
        </span>
      </button>
      {/* S23 review: the room's status (floor, recording, time budget), here too: an agent that opens it opens it here */}
      <SessionClock phone />
      <button type="button" aria-label="Settings" onClick={onSettings} className="grid size-11 shrink-0 place-items-center rounded-xl text-muted-foreground active:bg-muted">
        <span className="relative">
          <GearSixIcon size={22} />
          {changed > 0 && <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-live ring-2 ring-background" />}
        </span>
      </button>
    </header>
  );
}

/** This phone takes the room from the tab that has it (the strip's button, and a proposal it could not apply yet). */
async function takeOverHere() {
  unlockAudio(); // this tap is the one iOS needs for the audio that follows
  await api.takeControl(TAB_ID).catch((e) => console.warn("take control failed", e));
  await requestTakeover();
  if (getState().control !== "other") void connect();
}

/** Watching (another tab has the room) or reconnecting: one card under the top bar. */
function PhoneStrip() {
  const control = useStore((s) => s.control);
  const sse = useStore((s) => s.sse);
  const ended = useStore((s) => s.ended);
  const [taking, setTaking] = useState(false);
  if (control === "other" && !ended)
    return (
      <div className="mx-3 mb-1 flex shrink-0 items-center gap-3 rounded-2xl border bg-muted/50 py-2 pl-3.5 pr-2 animate-in fade-in-0 slide-in-from-top-1 duration-200">
        <EyeIcon size={18} className="shrink-0 text-foreground/70" />
        <span className="min-w-0 flex-1 text-[13px] leading-snug text-muted-foreground">
          <span className="font-medium text-foreground">Live on another screen.</span> The microphone and the voices are there; jobs keep running either way.
        </span>
        <button
          type="button"
          disabled={taking}
          onClick={async () => {
            setTaking(true);
            await takeOverHere();
            setTaking(false);
          }}
          className="flex h-11 shrink-0 items-center gap-1.5 rounded-xl bg-foreground px-3.5 text-[14px] font-medium text-background disabled:opacity-60"
        >
          {taking && <CircleNotchIcon size={14} className="animate-spin" />}
          Take over here
        </button>
      </div>
    );
  if (sse === "reconnecting")
    return (
      <div className="mx-3 mb-1 flex h-9 shrink-0 items-center gap-2 rounded-xl bg-muted/50 px-3 text-[12.5px] text-muted-foreground">
        <CircleNotchIcon size={13} className="animate-spin" />
        Reconnecting to the room. Nothing is lost.
      </div>
    );
  return null;
}

/** The agents, under the top bar: the same orbs as on the laptop, with what each one is doing (10 Dec test). Tap one to
 *  write to it. Nothing at all while there are none, and on a very short screen the call keeps the room. */
function PhoneCrew({ onOpen }: { onOpen: (id: string) => void }) {
  const { members, states } = useCrew();
  if (!members.length) return null;
  return (
    <div role="group" aria-label="Agents" className="flex shrink-0 overflow-x-auto px-3 pb-2 pt-4 [scrollbar-width:none] [@media(max-height:600px)]:hidden" data-phone-crew="">
      <div className="mx-auto flex gap-1">
        {members.map((m) => {
          const e = states.get(m.id);
          const state = e?.state ?? "idle";
          // the state in a word; why, in short, only when it needs something or is not there
          const line = state === "idle" ? "" : (state === "waiting" || state === "offline") && e?.note ? e.note.split(",")[0] : STATE_TEXT[state];
          return (
            <button key={m.id} type="button" onClick={() => onOpen(m.id)} aria-label={`${m.name}: ${STATE_TEXT[state]}${e?.note ? `, ${e.note}` : ""}. Tap to write to it`} className="flex min-h-[104px] w-[112px] shrink-0 justify-center rounded-2xl pt-1 active:bg-muted">
              <CrewOrb m={m} state={state} size={48} label note={line} float={false} className="pointer-events-none" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PhoneOrb({ size }: { size: number }) {
  const { state, conn, aloud, whoId } = useCallState();
  const control = useStore((s) => s.control);
  const captionsOn = useStore((s) => s.captionsOn);
  const err = useStore((s) => s.connError);
  const canJoin = (conn === "ready" || conn === "paused") && control !== "other";
  return (
    <section className="flex w-full min-w-0 flex-col items-center">
      <HostPresence size={Math.round(size * 1.3)} thinking={state === "thinking"} className="-my-4" onClick={canJoin ? () => void connect() : undefined} label="Join the call" />
      <div className="mt-1 flex w-full min-w-0 flex-col items-center gap-1 px-2 text-center [&_*]:max-w-full">
        <HostStatusLine className="text-[16px]" mark={13} watching={control === "other" && conn !== "live"}>
          {aloud && whoId && <Avatar who={whoId} size={20} status="speaking" />}
        </HostStatusLine>
        {err && conn !== "live" ? (
          <p className="max-w-[22rem] text-[13.5px] leading-snug text-destructive">{err}</p>
        ) : (
          <span className="flex min-h-5 w-full justify-center overflow-hidden text-[13.5px]">
            <PhoneStatus />
            <DialStatus />
          </span>
        )}
      </div>
      {captionsOn && (
        <div className="mt-5 w-full min-w-0 px-1">
          <Captions size="sm" />
        </div>
      )}
    </section>
  );
}

/** The line under the orb, in phone words (taps, no keyboard shortcuts); the rest is the desktop's status line. */
function PhoneStatus() {
  const conn = useStore((s) => s.conn);
  const control = useStore((s) => s.control);
  const held = useStore((s) => s.held);
  if (control === "other" && conn !== "live") return <span className="text-muted-foreground">Watching. The call is on another screen.</span>;
  if (conn === "ready") return <span className="text-muted-foreground">Tap the mic to join</span>;
  if (conn === "paused") return <span className="text-muted-foreground">Not listening. Tap the mic to resume: everything is kept.</span>;
  if (held && conn === "live") return <span className="text-muted-foreground">On hold. Nobody speaks until you tap Resume.</span>;
  return <StatusExtra />;
}

/** "On stage: Plan" when someone puts a doc on the stage while the stage sheet is closed. */
function StageChip({ onOpen, stageOpen }: { onOpen: (id: string) => void; stageOpen: boolean }) {
  const tab = useStore((s) => (s.view.layout.stage !== "hidden" ? s.view.stage.tab : null));
  const artifacts = visibleArtifacts(useStore((s) => s.artifacts));
  const [fresh, setFresh] = useState<string | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false; // what was already on stage at load is not news
      return;
    }
    if (!tab || stageOpen) return;
    setFresh(tab);
    const t = setTimeout(() => setFresh(null), 15000);
    return () => clearTimeout(t);
  }, [tab, stageOpen]);
  const a = fresh ? artifacts.find((x) => x.id === fresh) : undefined;
  if (!a || stageOpen) return null;
  return (
    <button
      type="button"
      onClick={() => (setFresh(null), onOpen(a.id))}
      className="absolute bottom-3 left-1/2 z-20 flex h-11 max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-full border bg-background/90 pl-3.5 pr-1.5 text-[14px] shadow-[0_10px_40px_-16px_rgb(0_0_0/0.35)] backdrop-blur-xl m-fade"
    >
      <span className="shrink-0 text-muted-foreground [&_svg]:size-4">{a.writing ? <CircleNotchIcon className="animate-spin text-director" /> : iconOf(a)}</span>
      <span className="min-w-0 truncate">
        On stage: <span className="font-medium">{tabLabel(a)}</span>
      </span>
      <span className="shrink-0 rounded-full bg-foreground px-3 py-1.5 text-[13px] font-medium text-background">Open</span>
    </button>
  );
}

function BarItem({ label, onClick, disabled, badge, pressed, children, className }: { label: string; onClick: () => void; disabled?: boolean; badge?: number; pressed?: boolean; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn("relative flex h-14 w-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-2xl text-[11px] font-medium text-foreground/75 active:bg-muted disabled:opacity-35", pressed && "bg-muted text-foreground", className)}
    >
      {children}
      <span className="leading-none">{label}</span>
      {!!badge && <span className="absolute right-1.5 top-1 min-w-[18px] rounded-full bg-voice px-1 text-center text-[11px] leading-[18px] text-white tabular-nums">{badge > 9 ? "9+" : badge}</span>}
    </button>
  );
}

function MicButton() {
  const mic = useMic();
  const control = useStore((s) => s.control);
  const label = mic.conn === "connecting" ? "Joining" : mic.off ? "Mic off" : mic.live ? (mic.muted ? "Unmute" : mic.unmuting ? "Unmuting" : "Mute") : control === "other" ? "Watching" : mic.conn === "ended" ? "Ended" : "Join";
  return (
    <div className="flex shrink-0 flex-col items-center">
      <button
        type="button"
        aria-label={mic.label}
        disabled={mic.disabled}
        onClick={() => {
          unlockAudio();
          mic.onClick();
        }}
        className={cn(
          "-mt-7 grid size-[72px] place-items-center rounded-full border-4 border-background shadow-[0_10px_30px_-10px_rgb(0_0_0/0.45)] transition-colors disabled:opacity-40",
          mic.live ? (mic.muted || mic.off || mic.unmuting ? "bg-muted text-muted-foreground" : "bg-live text-white") : "bg-foreground text-background",
        )}
      >
        {mic.conn === "connecting" || (mic.unmuting && !mic.off) ? (
          <CircleNotchIcon size={28} className="animate-spin" />
        ) : mic.live && !mic.muted && !mic.off ? (
          <span className="flex flex-col items-center gap-1">
            <MicrophoneIcon size={26} weight="fill" />
            <LevelBars heights={[3, 6, 9, 6, 3]} barClass="w-[3px] bg-white/85" color="rgb(255 255 255 / 0.85)" />
          </span>
        ) : mic.muted || mic.off ? (
          <MicrophoneSlashIcon size={28} weight="fill" />
        ) : (
          <MicrophoneIcon size={28} weight="fill" />
        )}
      </button>
      <span className="mt-1 text-[11px] font-medium leading-none text-foreground/75">{label}</span>
    </div>
  );
}

function PhoneEnd() {
  const [confirm, setConfirm] = useState(false);
  const conn = useStore((s) => s.conn);
  const observer = useStore((s) => s.control === "other");
  const room = useStore((s) => s.room);
  const disabled = observer || conn === "ready" || conn === "connecting" || conn === "ended" || room === "ending";
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(false), 4000);
    return () => clearTimeout(t);
  }, [confirm]);
  return (
    <BarItem
      label={confirm ? "End now?" : "End"}
      disabled={disabled}
      onClick={() => (confirm ? (setConfirm(false), requestEnd()) : setConfirm(true))}
      className={cn(confirm ? "bg-rec text-white active:bg-rec" : "text-rec")}
    >
      <PhoneXIcon size={22} weight="fill" />
    </BarItem>
  );
}

function PhoneBar({ unread, onChat, onStage, stageCount }: { unread: number; onChat: () => void; onStage: () => void; stageCount: number }) {
  const live = useStore((s) => s.conn === "live");
  const held = useStore((s) => s.held);
  const busy = useStore((s) => s.agentBusy && s.conn === "live");
  const observer = useStore((s) => s.control === "other");
  return (
    <nav aria-label="Call controls" className="relative z-30 shrink-0 border-t bg-background/92 px-2 pt-2 backdrop-blur-xl" style={{ paddingBottom: "max(10px, env(safe-area-inset-bottom))" }}>
      {busy && (
        <button
          type="button"
          onClick={() => stopByHuman()}
          className="absolute -top-14 left-1/2 flex h-11 -translate-x-1/2 items-center gap-2 rounded-full border bg-background/95 px-4 text-[14px] font-medium shadow-[0_10px_30px_-12px_rgb(0_0_0/0.35)] animate-in fade-in-0 zoom-in-95 duration-150"
        >
          <StopIcon size={16} weight="fill" />
          Stop speaking
        </button>
      )}
      <div className="mx-auto flex max-w-md items-start justify-between">
        <BarItem label="Chat" onClick={onChat} badge={unread}>
          <ChatsCircleIcon size={23} />
        </BarItem>
        <BarItem label="Stage" onClick={onStage} disabled={!stageCount} badge={stageCount}>
          <SquaresFourIcon size={23} />
        </BarItem>
        <MicButton />
        <BarItem label={held ? "Resume" : "Pause"} onClick={() => holdByHuman(!held)} disabled={observer || !(live || held)} pressed={held}>
          {held ? <PlayIcon size={22} weight="fill" /> : <PauseIcon size={22} weight="fill" />}
        </BarItem>
        <PhoneEnd />
      </div>
    </nav>
  );
}

function AgendaHead() {
  const agenda = useStore((s) => s.agenda);
  return (
    <span className="flex items-baseline gap-2">
      <span className="text-[17px] font-semibold">Agenda</span>
      {agenda.length > 0 && <span className="text-[13px] tabular-nums text-muted-foreground">{agendaProgress(agenda).full}</span>}
    </span>
  );
}

/* ------------------------------------------------------------------ the stage sheet */

function StageSheet({ open, onClose, pick, setPick }: { open: boolean; onClose: () => void; pick: string | null; setPick: (id: string) => void }) {
  const artifacts = visibleArtifacts(useStore((s) => s.artifacts));
  const serverTab = useStore((s) => s.view.stage.tab);
  const current: Artifact | undefined = artifacts.find((a) => a.id === pick) ?? artifacts.find((a) => a.id === serverTab) ?? artifacts[artifacts.length - 1];
  const proposing = !!useProposal();
  const [barHeight, setBarHeight] = useState<number>(STAGE_BAR.height);
  const header = (
    <div className="-ml-2 flex min-w-0 gap-1.5 overflow-x-auto py-1 pl-0.5 [scrollbar-width:none]" role="tablist" aria-label="On stage">
      {artifacts.map((a) => (
        <button
          key={a.id}
          type="button"
          role="tab"
          aria-selected={a.id === current?.id}
          onClick={() => setPick(a.id)}
          className={cn("flex h-10 max-w-[14rem] shrink-0 items-center gap-1.5 rounded-xl border px-3 text-[14px]", a.id === current?.id ? "border-foreground/20 bg-muted font-medium text-foreground" : "text-muted-foreground")}
        >
          <span className="shrink-0 [&_svg]:size-4">{a.writing ? <CircleNotchIcon className="animate-spin text-director" /> : iconOf(a)}</span>
          <span className="truncate">{tabLabel(a)}</span>
        </button>
      ))}
    </div>
  );
  return (
    <Sheet open={open} onClose={onClose} title="Stage" full header={header}>
      <div className="relative min-h-0 flex-1 border-t">
        <PageInBar.Provider value={isBarPage(current) ? current.id : null}>
          {/* a page's own pill rides above the bar while a proposal waits there */}
          <DockFloor.Provider value={dockFloor(pillsLifted({ tour: false, page: isBarPage(current), proposal: proposing }), DOCK_GAP, barHeight || STAGE_BAR.height)}>
            {current ? <ArtifactView key={current.id} a={current} /> : <div className="grid h-full place-items-center px-8 text-center text-[15px] text-muted-foreground">Nothing on stage yet. Docs, boards and images the room makes show up here.</div>}
          </DockFloor.Provider>
        </PageInBar.Provider>
        {/* the page's address and a view proposal, in the same bar as the desktop's stage (stage-bar.tsx); no tour here */}
        <StageBar page={isBarPage(current) ? current : null} tour={false} active={open} takeOver={takeOverHere} onHeight={setBarHeight} />
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ the room */

function useOrbSize() {
  const [h, setH] = useState(() => (typeof innerHeight === "number" ? innerHeight : 800));
  useEffect(() => {
    const on = () => setH(innerHeight);
    addEventListener("resize", on);
    return () => removeEventListener("resize", on);
  }, []);
  return Math.round(Math.max(150, Math.min(240, h * 0.27)));
}

export function PhoneRoom({ fileController }: { fileController: FileController }) {
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [chatTab, setChatTab] = useState<"chat" | "transcript">("chat");
  const [stagePick, setStagePick] = useState<string | null>(null);
  // a proposal applied here that puts another artifact in focus: the stage sheet shows that one, not its own pick (review P2)
  useEffect(() => onAccepted((p) => p.tab && setStagePick(p.tab)), []);
  const chat = useStore((s) => s.chat);
  const human = useIds().human;
  const [seen, setSeen] = useState(chat.length);
  const stageCount = visibleArtifacts(useStore((s) => s.artifacts)).length;
  const orb = useOrbSize();
  useEffect(() => {
    if (sheet === "chat" && chatTab === "chat") setSeen(chat.length);
  }, [sheet, chatTab, chat.length]);
  const unread = chat.slice(seen).filter((m) => m.who !== human).length;
  const close = () => setSheet(null);
  return (
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-background text-foreground antialiased" style={{ paddingTop: "env(safe-area-inset-top)", paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)" }} data-testid="phone-room">
      <PhoneTop onAgenda={() => setSheet("agenda")} onSettings={() => setSheet("settings")} />
      <PhoneStrip />
      <PhoneCrew onOpen={(id) => (setThread(id), setChatTab("chat"), setSheet("chat"))} />
      <main className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-4 pb-6">
        <PhoneOrb size={orb} />
        <StageChip stageOpen={sheet === "stage"} onOpen={(id) => (setStagePick(id), setSheet("stage"))} />
        <ToastView bottom={64} />
        <PauseOverlay />
      </main>
      <PhoneBar unread={unread} stageCount={stageCount} onChat={() => (setChatTab("chat"), setSheet("chat"))} onStage={() => setSheet("stage")} />

      <Sheet
        open={sheet === "chat"}
        onClose={close}
        title="Chat"
        header={
          <Segments
            label="Chat or transcript"
            value={chatTab}
            onChange={setChatTab}
            items={[
              { value: "chat", label: "Chat", badge: chatTab === "chat" ? 0 : unread },
              { value: "transcript", label: "Transcript" },
            ]}
          />
        }
      >
        <div className="phone-sheet min-h-0 flex-1">{chatTab === "chat" ? <ChatPanel fileController={fileController} /> : <TranscriptPanel />}</div>
      </Sheet>
      <Sheet open={sheet === "agenda"} onClose={close} title="Agenda" header={<AgendaHead />}>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          <AgendaList big />
        </div>
      </Sheet>
      <StageSheet open={sheet === "stage"} onClose={close} pick={stagePick} setPick={setStagePick} />
      <Sheet open={sheet === "settings"} onClose={close} title="Settings" full bare>
        <div className="phone-sheet flex min-h-0 flex-1 flex-col [&>aside]:rounded-none [&>aside]:border-0">
          <SettingsPanel onClose={close} />
        </div>
      </Sheet>
    </div>
  );
}

/** A phone whose pairing was removed (or expired): one plain screen with the way back. */
export function Unpaired() {
  return (
    <div className="fixed inset-0 grid place-items-center bg-background px-8 text-center text-foreground" style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}>
      <div className="max-w-sm space-y-4">
        <div className="conn-pearl mx-auto size-12 rounded-full" aria-hidden />
        <h1 className="text-[22px] font-semibold leading-tight">This phone is no longer paired with the room</h1>
        <p className="text-[15px] leading-relaxed text-muted-foreground">It was removed on the laptop, or it was not used for 30 days. On the laptop, open the room and choose Join from phone, then scan the new code.</p>
        <a href="/pair" className="inline-flex h-12 items-center rounded-xl bg-foreground px-5 text-[15px] font-medium text-background">
          Pair again
        </a>
      </div>
    </div>
  );
}

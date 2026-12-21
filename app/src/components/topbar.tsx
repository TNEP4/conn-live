// The top bar (design 15): product mark, title and the agenda row on the left; the centre is empty unless the
// orb is minimised (then only the live pill); timer, presence, the Settings cog and the view menu on the right.
import { DeviceMobileIcon, GearSixIcon, MicrophoneIcon, MicrophoneSlashIcon } from "@phosphor-icons/react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { type ReactNode, useEffect, useState } from "react";
import { useIds, useRoster } from "@/lib/roster";
import { setState, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { useInk } from "@/lib/ink";
import { STATE_TEXT } from "@/lib/crew";
import { setLayout, showPanel } from "@/lib/view";
import { AgendaRow, shortLabel } from "./agenda";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover";
import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { clockText, fmtMin, leftLabel, setBudget, setRoomMode, useClock } from "@/lib/meeting";
import { ROOM_FLOORS_SHOWN, budgetChoices, dialsLabel, floorLabel, floorLine, recHint, type RoomFloor } from "@/lib/room-mode";
import { clockByHuman } from "@/lib/ui";
import { OnOff } from "./settings-ui";
import { EndButton, LevelBars, PillDone, useCallState, useMic } from "./call";
import { HostPresence } from "./presence";
import { ConnMark } from "./conn-mark";
import { Avatar } from "./primitives";
import { CrewMinis, MiniOrb, bodyOf, useCrew, useSpokenLine } from "./crew";
import { Stay, useEdges, useLeaving } from "./motion";
import { MOD, ViewMenu } from "./viewmenu";
import { TaskStrip } from "./tasks";
import { TourCue } from "./walkthrough";
import { taskPillShown } from "@/lib/tour-cue";

const TIP = "z-50 rounded-md bg-foreground px-2 py-1 text-[12px] text-background shadow-md";

/** The live voice pill: orb, who is speaking, state, a small level meter, mic, End. Click restores the orb. */
export function LivePill() {
  const { state, short, whoName, color, conn } = useCallState();
  const mic = useMic();
  const ink = useInk();
  const idle = conn !== "live";
  // v1.5: a crew member saying a line takes the lead slot with its words; the rest of the crew ride as small orbs
  const crew = useCrew();
  const speakingId = useStore((s) => s.speakingId);
  const lead = speakingId ? crew.members.find((m) => m.id === speakingId) : undefined;
  const line = useSpokenLine(lead?.id ?? null);
  const glass = useEdges<HTMLDivElement>();
  const conn1 = bodyOf(useIds().host);
  return (
    <div data-live-pill="" className="relative flex h-10 min-w-0 shrink items-center gap-1 p-[5px] pr-[7px]">
      {/* the glass is a layer of its own: it opens with its words, and the orbs land in it (B101) */}
      <div ref={glass} aria-hidden className="m-fade absolute inset-0 rounded-full border border-foreground/[0.07] bg-background/70 shadow-[0_8px_30px_-14px_rgb(0_0_0/0.35),inset_0_1px_0_rgb(255_255_255/0.06)] backdrop-blur-2xl backdrop-saturate-150" />
      <Tooltip>
        <TooltipTrigger render={<button type="button" aria-label="Bring the orb back" onClick={() => setLayout({ orb: "side" }, "orb")} />} className="relative flex h-8 min-w-0 items-center gap-2.5 rounded-full pl-1 pr-3 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
          {lead ? (
            <MiniOrb key={lead.id} m={lead} state="speaking" size={26} body={bodyOf(lead.id)} />
          ) : (
            <span className="relative grid size-7 shrink-0 place-items-center" data-pill-host="">
              {/* Conn, the same orb as the call view */}
              <HostPresence size={28} orb={24} thinking={state === "thinking"} body={conn1} className="pointer-events-none" />
            </span>
          )}
          <span key={`${lead?.id ?? whoName} ${lead ? "" : short}`} data-said="" className="m-fade flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[13px] leading-none">
            {lead ? (
              <>
                <span className="font-medium" style={{ color: ink(lead.color) }}>{lead.name}</span>
                {line && <span className="min-w-0 max-w-[clamp(72px,calc(50vw-440px),320px)] truncate text-foreground/85">{line}</span>}
              </>
            ) : (
              <>
                {!idle && <span className="font-medium">{whoName}</span>}
                <span style={{ color: idle ? undefined : ink(color) }} className={cn(idle && "text-muted-foreground")}>
                  {short}
                </span>
              </>
            )}
          </span>
          <LevelBars source="signal" heights={[5, 11, 7, 13, 6]} barClass="w-[2px]" color={idle ? "var(--muted-foreground)" : color} className={cn(idle && "opacity-30")} />
        </TooltipTrigger>
        <TooltipContent className={TIP}>Bring the orb back · {MOD}2</TooltipContent>
      </Tooltip>
      {crew.members.length > (lead ? 1 : 0) && (
        // a narrow window already shows them once, in the presence stack (B74)
        <span className="relative flex items-center max-[1180px]:hidden">
          <span className="mx-0.5 h-4 w-px bg-border" />
          <CrewMinis size={22} skip={lead?.id} first={lead && <HostPresence size={22} orb={20} thinking={state === "thinking"} body={conn1} className="pointer-events-none" />} />
        </span>
      )}
      <span className="mx-0.5 h-4 w-px bg-border" />
      {/* S23 review: the orb minimised, Conn's line is not drawn: the Done the caption cannot show sits here */}
      <PillDone />
      <button type="button" aria-label={mic.label} title={mic.label} disabled={mic.disabled} onClick={mic.onClick} className={cn("relative grid size-8 place-items-center rounded-full transition-colors hover:bg-muted disabled:opacity-40", mic.live && !mic.muted && !mic.off ? "text-live" : "text-muted-foreground")}>
        {mic.muted || mic.off ? <MicrophoneSlashIcon size={16} weight="fill" /> : <MicrophoneIcon size={16} weight="fill" />}
      </button>
      <span className="relative flex"><EndButton size="sm" /></span>
    </div>
  );
}

/** The session clock (v1.9): one quiet element. Without a budget, time since the human joined; with one, the time left
 *  (amber in the wrap-up, red when over). Click for the room's status: the floor, recording and the time budget.
 *  S23 B306: the pop-up is the room's (ui.set clock): any agent or the host opens or closes it, every tab follows, and
 *  the human's own click reports there too. An observing tab keeps its own until the room moves it again.
 *  S23 review: the phone's top bar has it too (phone): an agent that opens the clock opens it there as well. */
export function SessionClock({ phone }: { phone?: boolean } = {}) {
  const startedAt = useStore((s) => s.startedAt);
  const conn = useStore((s) => s.conn);
  const agenda = useStore((s) => s.agenda);
  const readOnly = useStore((s) => s.control === "other");
  const roomOpen = useStore((s) => s.clockOpen);
  const [local, setLocal] = useState<boolean | null>(null);
  // how it opened: by keyboard the checked floor takes focus (its ring shows); by mouse the panel does (no ring on a
  // segment, aa07fd3); opened by someone else it leaves the human's focus where it is
  const [how, setHow] = useState<"key" | "mouse" | "room">("room");
  useEffect(() => setLocal(null), [roomOpen]);
  const open = readOnly && local !== null ? local : roomOpen;
  useEffect(() => { if (!open) setHow("room"); }, [open]);
  const onOpenChange = (next: boolean, details?: { source?: string }) => {
    setHow(details?.source === "keyboard" ? "key" : "mouse");
    if (readOnly) setLocal(next);
    else clockByHuman(next);
  };
  const c = useClock();
  const cur = c.nowId ? agenda.find((a) => a.id === c.nowId) : undefined;
  const ci = cur ? c.item(cur.id) : null;
  // S23 B307: one line ("2:44 of 30 min · Room status 2 of 6"); a long item name gives way, never the time
  const time = startedAt ? `${clockText(c.elapsedMs)}${c.budgetMin ? ` of ${c.budgetMin} min` : " in"}` : c.budgetMin ? `${c.budgetMin} min · starts when you join` : "Starts when you join";
  const item = cur && ci ? { name: shortLabel(cur.text), spent: ci.plannedMin ? `${fmtMin(ci.spentMs)} of ${ci.plannedMin}` : `${fmtMin(ci.spentMs)} min` } : null;
  const detail = `${time}${item ? ` · ${item.name} ${item.spent}` : ""}`;
  const over = useStore((s) => s.ended); // the session is over: how long it ran, no countdown
  const rec = useStore((s) => s.roomMode.recording);
  const txt = over && startedAt ? `${fmtMin(c.elapsedMs)} min` : c.leftMs !== null && startedAt ? leftLabel(c.leftMs) : c.budgetMin ? `${c.budgetMin} min` : clockText(c.elapsedMs);
  // S23 review: a budget no preset matches (30, then +5) is its own checked choice (lib/room-mode.ts budgetChoices)
  const budget = budgetChoices(c.budgetMin);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        aria-label={`Session clock: ${detail}${rec ? " · Recording" : ""}`}
        title={`${detail}${rec ? " · Recording" : ""}`}
        data-clock={c.tone}
        data-recording={rec ? "on" : "off"}
        className={cn("flex items-center gap-1.5 whitespace-nowrap rounded-md font-mono text-xs tabular-nums outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
          over ? "text-muted-foreground" : c.tone === "over" ? "text-rec" : c.tone === "late" ? "text-amber-600 dark:text-amber-400" : startedAt ? "text-muted-foreground" : "text-muted-foreground/50", phone ? "min-h-11 shrink-0 px-2" : "px-1")}
      >
        <span className={cn("size-1.5 rounded-full", rec ? cn("bg-rec", conn === "live" && "animate-pulse") : "bg-muted-foreground/40")} />
        {txt}
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} initialFocus={how === "key" ? "[data-room-floor][data-checked]" : how === "mouse" ? "content" : "none"}
        data-clock-popover="" className="z-50 w-[312px] max-w-[calc(100vw-16px)] rounded-xl border bg-popover p-2.5 text-popover-foreground shadow-[0_20px_60px_-20px_rgb(0_0_0/0.35)] outline-none">
        <div className="flex min-w-0 items-baseline whitespace-nowrap px-0.5 pb-2 text-[12px] tabular-nums text-muted-foreground" data-clock-detail="">
          <span className="shrink-0">{time}</span>
          {item && <><span className="shrink-0">&nbsp;·&nbsp;</span><span className="min-w-0 truncate">{item.name}</span><span className="shrink-0">&nbsp;{item.spent}</span></>}
        </div>
        <RoomRows readOnly={readOnly} />
        {!readOnly && (
          <div className="space-y-2 border-t px-0.5 pt-2.5" aria-label="Time budget" role="group">
            {c.budgetMin ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-[13px]">Add</span>
                <span className="flex gap-1">
                  {[5, 15].map((m) => (
                    <button key={m} type="button" aria-label={`Add ${m} minutes`} onClick={() => void setBudget({ add: m })} data-budget-add={m}
                      className="h-[26px] rounded-[7px] border px-2.5 text-[12px] font-medium tabular-nums outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">+{m}</button>
                  ))}
                </span>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13px]">Budget</span>
              <Segments label="Time budget in minutes" value={budget.value} attr="data-budget" options={budget.options} tight={budget.options.length > 6}
                onPick={(v) => void setBudget({ minutes: Number(v) })} />
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** S23 R6: a row of segments that is one radio group: one tab stop, arrow keys move the choice, a ring only for the
 *  keyboard. R7: the choice already made still submits on a click (the server keeps an explicit choice, room-mode.mjs). */
function Segments({ label, value, options, onPick, disabled, attr, tight }: { label: string; value: string | null; options: [string, string][]; onPick: (v: string) => void; disabled?: boolean; attr: string; tight?: boolean }) {
  return (
    <RadioGroup value={value} aria-label={label} disabled={disabled} onValueChange={(v) => v != null && onPick(v)} className="flex shrink-0 gap-0.5 rounded-[9px] bg-muted p-0.5">
      {options.map(([v, text]) => (
        <Radio key={v} value={v} {...{ [attr]: v }} onClick={() => v === value && onPick(v)}
          className={cn("h-[26px] whitespace-nowrap rounded-[7px] text-[12px] font-medium tabular-nums text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[checked]:bg-foreground data-[checked]:text-background data-[disabled]:opacity-60 data-[disabled]:hover:text-muted-foreground", tight ? "px-1.5" : "px-2")}>
          {text}
        </Radio>
      ))}
    </RadioGroup>
  );
}

/** S22 (21 Dec test: no badge, the dials read as a status of the room): the two dials live
 *  in the clock's popover, nowhere else in the chrome. The floor (Working, Presentation, Panel) as three segments with
 *  one line on what it means; recording as a switch. The clock's dot is red only while the room records. */
function RoomRows({ readOnly }: { readOnly: boolean }) {
  const dials = useStore((s) => s.roomMode);
  const rec = dials.recording;
  return (
    <div className="space-y-2.5 border-t px-0.5 py-2.5" role="group" aria-label={`Room: ${dialsLabel(dials)}`} data-room-status={dialsLabel(dials)}>
      <div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px]">Floor</span>
          <Segments label="Floor" value={dials.floor} attr="data-room-floor" disabled={readOnly} options={ROOM_FLOORS_SHOWN.map((f) => [f, floorLabel(f)])}
            onPick={(f) => void setRoomMode({ floor: f as RoomFloor })} />
        </div>
        <div className="mt-1 text-[12px] text-muted-foreground">{floorLine(dials.floor, rec)}</div>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-1.5 text-[13px]">
          <span className={cn("size-1.5 rounded-full", rec ? "bg-rec" : "bg-muted-foreground/40")} />
          Recording
        </span>
        <OnOff label={recHint(rec)} on={rec} disabled={readOnly} onChange={(v) => !readOnly && void setRoomMode({ recording: v })} />
      </div>
    </div>
  );
}

function BarButton({ label, pressed, onClick, children }: { label: string; pressed?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<button type="button" aria-label={label} aria-pressed={pressed} data-pressed={pressed ? "" : undefined} onClick={onClick} />}
        className="grid size-9 place-items-center rounded-lg text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[pressed]:bg-muted data-[pressed]:text-foreground"
      >
        {children}
      </TooltipTrigger>
      <TooltipContent className={TIP}>{label}</TooltipContent>
    </Tooltip>
  );
}

/** The presence stack (v1.5): one size for everyone; the human's face (photo or initial), the host voice as a real
 *  mini orb, and each crew member as its small orb wearing its live state as a ring. */
function PresenceStack() {
  const roster = useRoster();
  const ids = useIds();
  const humanTalking = useStore((s) => s.humanTalking);
  const speakingId = useStore((s) => s.speakingId);
  const voiceTalking = useStore((s) => s.voiceTalking);
  const conn = useStore((s) => s.conn);
  const agents = useStore((s) => s.agents);
  const { states } = useCrew();
  const SIZE = 26;
  const thinking = useCallState().state === "thinking";
  const present = useLeaving(roster.filter((m) => m.remote?.status !== "revoked"), (m) => m.id);
  return (
    <div className="flex items-center gap-1.5" data-presence="">
      {present.map(({ item: m, gone }) => {
          const ra = m.remote ? agents.find((a) => a.id === m.id) : undefined;
          const e = states.get(m.id);
          if (m.id === ids.human || m.kind === "human")
            return (
              <span key={m.id} title={`${m.name}${humanTalking ? " is speaking" : ""}`} className="relative grid place-items-center rounded-full" style={{ width: SIZE, height: SIZE }} data-presence-of={m.id}>
                <Avatar who={m.id} size={SIZE} />
                {humanTalking && <span className="crew-motion pointer-events-none absolute -inset-[3px] rounded-full border-2" style={{ borderColor: "var(--live)", animation: "crew-ripple 1.4s ease-out infinite" }} />}
              </span>
            );
          if (m.kind === "voice" && !e) {
            const st = speakingId === m.id || (m.id === ids.host && voiceTalking && !speakingId) ? "speaking" : conn === "live" ? "listening" : "idle";
            // Conn's is live, like the big one: green only while it hears you (11 Dec: it stayed green all call long)
            if (m.id === ids.host)
              return (
                <span key={m.id} title={`${m.name}: ${STATE_TEXT[st]}`} className="relative grid shrink-0 place-items-center" style={{ width: SIZE, height: SIZE }} data-crew-mini={m.id} data-state={st}>
                  <HostPresence size={SIZE} orb={Math.round(SIZE * 0.9)} thinking={thinking} className="pointer-events-none" />
                </span>
              );
            return <MiniOrb key={m.id} m={m} state={st} size={SIZE} voice gone={gone} />;
          }
          const title = ra ? `${m.name} (remote, ${ra.runtime}): ${ra.working ? `working on ${ra.working.task}, ${ra.working.ask}` : ra.status === "paused" ? "paused" : ra.connected ? "connected" : "offline"}` : undefined;
          return (
            <span key={m.id} title={title} className="flex">
              <MiniOrb m={m} state={e?.state ?? "idle"} size={SIZE} gone={gone} />
            </span>
          );
        })}
    </div>
  );
}

export function TopBar() {
  const title = useStore((s) => s.config.title) || "Conn Live";
  const layout = useStore((s) => s.layout);
  const mini = layout.orb === "mini";
  const settingsOpen = layout.panel !== "hidden" && layout.panelTab === "settings";
  const tailnet = useStore((s) => s.tailnet);
  const changed = useStore((s) => s.settingsLog.unseen);
  return (
    <header className="relative z-20 flex h-14 shrink-0 items-center gap-4 px-5">
      {/* with the pill: two equal sides hold it in the middle, and it gives way instead of covering them (B74) */}
      <div className={cn("flex min-w-0 items-center gap-4", mini && "min-w-[92px] flex-1 basis-0 overflow-hidden")}>
      <div className="flex shrink-0 items-center gap-2">
        <ConnMark size={24} />
        <span className="text-[15px] font-semibold tracking-tight">Conn</span>
        <span className="text-[15px] text-muted-foreground">Live</span>
      </div>
      <span className="h-4 w-px shrink-0 bg-border" />
      <div className={cn("flex min-w-0 items-center gap-2 text-sm", !mini && "max-w-[calc(100vw-520px)]")}>
        <span className={cn("truncate font-medium", mini ? "min-w-0" : "shrink-0")}>{title}</span>
        <span className={cn("flex min-w-0", mini && "shrink-0 max-[1180px]:hidden")} data-agenda-anchor=""><AgendaRow compact={mini} /></span>
        {/* B279: where the tour is, now that its controls show only over the stage */}
        {!mini && <span className="flex min-w-0"><TourCue /></span>}
      </div>
      </div>
      {/* on its way out it keeps its place in the middle, out of the row */}
      <Stay show={mini} className={cn("m-out flex min-w-0 items-center gap-2", !mini && "absolute inset-y-0 left-1/2 -translate-x-1/2")}>
        <LivePill />
        {/* B279: the orb minimised: the live pill says who has the floor, the cue where the tour is ("7/23 · waiting") */}
        {mini && <span className="flex shrink-0 max-[1180px]:hidden"><TourCue compact /></span>}
        {/* B279: the orbs are hidden, so the pill of what is in flight rides beside the live pill */}
        {taskPillShown(layout.orb) && <span className="flex shrink-0 max-[1180px]:hidden"><TaskStrip compact /></span>}
      </Stay>
      <div className={cn("flex items-center gap-4", mini ? "flex-1 basis-0 shrink-0 justify-end" : "ml-auto shrink-0")}>
        {/* B279 review: the list of tasks in flight and its Cancel stay one hover away in every layout: a quiet count here
            while the orbs show (or the pill beside the live pill has no room) */}
        <span className={cn("flex", mini && "min-[1180px]:hidden")}><TaskStrip icon /></span>
        <SessionClock />
        <PresenceStack />
        <div className="flex items-center gap-1">
          {tailnet && (
            <BarButton label="Join from phone" onClick={() => setState({ joinPhoneOpen: true })}>
              <DeviceMobileIcon size={18} />
            </BarButton>
          )}
          <BarButton label={changed ? `Settings: ${changed} changed for you` : "Settings"} pressed={settingsOpen} onClick={() => showPanel("settings")}>
            <span className="relative">
              <GearSixIcon size={18} />
              {changed > 0 && <span data-testid="settings-badge" aria-hidden className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-live ring-2 ring-background" />}
            </span>
          </BarButton>
          <ViewMenu />
        </div>
      </div>
    </header>
  );
}

// Who hears this (design conn-calm-states/08, Zoom's meeting chat): the tiles row across the top of the chat (the room,
// then one tile per private thread, a dot when a thread moves while you are elsewhere), the To pill on the composer and
// its picker (the room, or any mix of crew agents with their live state; two or more make a group).
import { settledCounts } from "@/lib/chat-list";
import { CaretDownIcon, CheckIcon, LockSimpleIcon, PlusIcon, SpeakerHighIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useStore } from "@/lib/store";
import { memberOf, useIds, useRoster } from "@/lib/roster";
import { useInk } from "@/lib/ink";
import { STATE_TEXT } from "@/lib/crew";
import { keyOf, membersOf, setThread, threadOf, useThread, type ThreadKey } from "@/lib/threads";
import { cn } from "@/lib/utils";
import { MiniOrb, useCrew } from "./crew";
import { Avatar } from "./primitives";

/** "Alpha", "Alpha and Neon", "Alpha, Neon and Claude" */
export const andList = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** names in their readable colours, comma separated */
export function Names({ ids, sep = ", " }: { ids: string[]; sep?: string }) {
  const roster = useRoster();
  const ink = useInk();
  return (
    <>
      {ids.map((id, i) => {
        const m = memberOf(roster, id);
        return (
          <Fragment key={id}>
            {i > 0 && <span className="text-muted-foreground">{sep}</span>}
            <span style={{ color: ink(m.color) }}>{m.name}</span>
          </Fragment>
        );
      })}
    </>
  );
}

/** the threads in the chat: the room first, then each private thread in order of first appearance (and the open one) */
export function useThreads(): ThreadKey[] {
  const chat = useStore((s) => s.chat);
  const current = useThread();
  return useMemo(() => {
    const keys: ThreadKey[] = ["room"];
    for (const m of chat) {
      const k = threadOf(m);
      if (!keys.includes(k)) keys.push(k);
    }
    if (!keys.includes(current)) keys.push(current);
    return keys;
  }, [chat, current]);
}

/** threads with messages you have not seen: a thread counts as seen while it is open */
function useUnread(): Set<ThreadKey> {
  const chat = useStore((s) => s.chat);
  const current = useThread();
  // review S17: settled messages only: a private ask's thinking card is not news, its answer (same id) is
  const counts = useMemo(() => settledCounts(chat, threadOf), [chat]);
  const seen = useRef<Map<ThreadKey, number> | null>(null);
  if (!seen.current) seen.current = new Map(counts); // what was there on mount is history, not news
  const [, bump] = useState(0);
  useEffect(() => {
    const had = seen.current!.get(current);
    const now = counts.get(current) || 0;
    if (had !== now) {
      seen.current!.set(current, now);
      bump((n) => n + 1);
    }
  }, [current, counts]);
  const out = new Set<ThreadKey>();
  for (const [k, n] of counts) if (k !== current && n > (seen.current.get(k) || 0)) out.add(k);
  return out;
}

function Face({ ids, size }: { ids: string[]; size: number }) {
  if (!ids.length) return <UsersThreeIcon size={Math.round(size * 0.5)} weight="fill" className="text-foreground/85" />;
  if (ids.length === 1) return <Avatar who={ids[0]} size={size} />;
  return (
    <div className="flex -space-x-2.5">
      {ids.slice(0, 3).map((id) => (
        <span key={id} className="rounded-full ring-2 ring-card">
          <Avatar who={id} size={Math.round(size * 0.72)} />
        </span>
      ))}
    </div>
  );
}

export function ThreadTiles({ onNew }: { onNew: () => void }) {
  const threads = useThreads();
  const current = useThread();
  const unread = useUnread();
  const roster = useRoster();
  return (
    <div className="flex shrink-0 items-start gap-1.5 overflow-x-auto border-b border-foreground/[.06] px-4 pb-3 pt-3" role="tablist" aria-label="Conversations">
      {threads.map((k) => {
        const ids = membersOf(k);
        const on = k === current;
        const label = ids.length ? ids.map((id) => memberOf(roster, id).name).join(", ") : "The room";
        return (
          <button key={k} type="button" role="tab" aria-selected={on} title={ids.length ? `Private: ${andList(ids.map((id) => memberOf(roster, id).name))}` : "The room"} onClick={() => setThread(k)} className="flex w-[64px] shrink-0 flex-col items-center gap-1 outline-none">
            <span className={cn("relative grid size-11 place-items-center rounded-2xl transition-colors", on ? "bg-foreground/[.09] ring-1 ring-white/25" : "bg-foreground/[.03] hover:bg-foreground/[.06]")}>
              <Face ids={ids} size={30} />
              {unread.has(k) && <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-foreground" aria-label="new messages" />}
            </span>
            <span className={cn("max-w-full truncate text-[11.5px]", on ? "text-foreground" : "text-muted-foreground")}>{label}</span>
          </button>
        );
      })}
      <button type="button" aria-label="New private conversation" title="New private conversation" onClick={onNew} className="ml-auto mt-1.5 grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-foreground/[.05]">
        <PlusIcon size={16} />
      </button>
    </div>
  );
}

/** "Only you, Alpha and Neon see this", at the head of a private thread */
export function PrivateLine({ ids }: { ids: string[] }) {
  const roster = useRoster();
  return (
    <div className="flex items-center justify-center gap-1.5 text-[12px] text-muted-foreground">
      <LockSimpleIcon size={12} /> Only {andList(["you", ...ids.map((id) => memberOf(roster, id).name)])} see this
    </div>
  );
}

/** the To row on the composer: the pill (opens the picker) and whether the host may voice it */
export function ToRow({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const current = useThread();
  const ids = membersOf(current);
  const host = useStore((s) => s.names.voice);
  const priv = ids.length > 0;
  return (
    <div className="mb-2 flex items-center gap-2 px-1 text-[12px] text-muted-foreground">
      <span>To</span>
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={onToggle} className={cn("flex min-w-0 items-center gap-1 rounded-full px-2.5 py-1 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring", open ? "bg-foreground/[.14] text-foreground" : "bg-foreground/[.07] text-foreground/90 hover:bg-foreground/[.1]")}>
        {priv && <LockSimpleIcon size={12} weight="bold" className="shrink-0" />}
        <span className="truncate">{priv ? <Names ids={ids} /> : "The room"}</span>
        <CaretDownIcon size={11} className="shrink-0" />
      </button>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {priv ? (
          <>
            <LockSimpleIcon size={12} /> {host} won't say it aloud
          </>
        ) : (
          <>
            <SpeakerHighIcon size={12} /> {host} may say it aloud
          </>
        )}
      </span>
    </div>
  );
}

/** the picker: the room, then each crew agent with its live state and a checkbox; Start opens that thread */
export function ToPicker({ onClose }: { onClose: () => void }) {
  const current = useThread();
  const { members, states } = useCrew();
  const ids = useIds();
  const roster = useRoster();
  const host = memberOf(roster, ids.host);
  const [picked, setPicked] = useState<string[]>(() => membersOf(current));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node) && !(e.target as HTMLElement).closest?.("[aria-haspopup=dialog]")) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [onClose]);
  const agents = members.filter((m) => m.kind === "agent");
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const go = (k: ThreadKey) => {
    setThread(k);
    onClose();
  };
  const names = picked.map((id) => memberOf(roster, id).name);
  return (
    <div ref={box} role="dialog" aria-label="Send to" className="absolute inset-x-0 bottom-full z-40 mb-2 max-h-[60vh] overflow-y-auto rounded-2xl border border-foreground/[.08] bg-popover p-2 text-popover-foreground shadow-[0_24px_60px_-16px_rgba(0,0,0,.8)]">
      <button type="button" onClick={() => go("room")} className={cn("flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-foreground/[.05]", current === "room" && "bg-foreground/[.04]")}>
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-foreground/[.06]">
          <UsersThreeIcon size={16} weight="fill" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px]">The room</span>
          <span className="block text-[12px] text-muted-foreground">Everyone, and {host.name} may say it aloud</span>
        </span>
        {current === "room" && <CheckIcon size={14} className="text-muted-foreground" />}
      </button>
      <div className="mx-2.5 my-1 h-px bg-foreground/[.06]" />
      {agents.length === 0 && <div className="px-2.5 py-2 text-[12.5px] text-muted-foreground">No agents in the room yet.</div>}
      {agents.map((m) => {
        const on = picked.includes(m.id);
        const st = states.get(m.id);
        const line = st ? `${STATE_TEXT[st.state]}${st.note ? ` · ${st.note}` : ""}` : "";
        return (
          <button key={m.id} type="button" role="checkbox" aria-checked={on} onClick={() => toggle(m.id)} className={cn("flex w-full items-center gap-3 rounded-xl px-2.5 py-1.5 text-left hover:bg-foreground/[.05]", on && "bg-foreground/[.05]")}>
            {st ? <MiniOrb m={m} state={st.state} size={30} /> : <Avatar who={m.id} size={30} />}
            <span className="min-w-0 flex-1">
              <span className="block text-[13.5px]">{m.name}</span>
              <span className="block truncate text-[12px] text-muted-foreground">{line}</span>
            </span>
            <span className={cn("grid size-[18px] shrink-0 place-items-center rounded-md border", on ? "border-transparent bg-foreground text-background" : "border-foreground/25")}>{on && <CheckIcon size={12} weight="bold" />}</span>
          </button>
        );
      })}
      {host.id && (
        <div className="flex items-center gap-3 rounded-xl px-2.5 py-1.5 opacity-60">
          <Avatar who={host.id} size={30} />
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px]">{host.name}</span>
            <span className="block truncate text-[12px] text-muted-foreground">Host · hears everything said aloud</span>
          </span>
        </div>
      )}
      <div className="mt-1.5 flex items-center justify-between gap-2 rounded-xl bg-foreground/[.03] px-3 py-2 text-[12.5px]">
        <span className="truncate text-muted-foreground">{picked.length ? `${andList(names)}, privately` : "Pick one agent, or a few"}</span>
        <button type="button" disabled={!picked.length} onClick={() => go(keyOf(picked))} className="shrink-0 rounded-full bg-foreground px-3 py-1 font-medium text-background disabled:bg-foreground/10 disabled:text-muted-foreground">
          Start
        </button>
      </div>
    </div>
  );
}

/** "to Alpha, Neon" beside a private message's author */
export function ToLabel({ ids }: { ids: string[] }): ReactNode {
  if (!ids.length) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 truncate text-muted-foreground">
      <LockSimpleIcon size={11} className="shrink-0" /> to <Names ids={ids} />
    </span>
  );
}

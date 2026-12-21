// Chat beside the call: history + `chat` SSE, Streamdown, steps, attachments; the composer with
// @mentions of the two agents, Enter to send, Shift+Enter for a new line, files by button, paste or drop.
import { ArrowUpIcon, AtIcon, PencilSimpleIcon, CheckCircleIcon, CircleNotchIcon, FileTextIcon, ImageIcon, PaperclipIcon, SpeakerHighIcon, StopIcon, WarningCircleIcon, XCircleIcon, XIcon } from "@phosphor-icons/react";
import { FileInputTrigger, type createFileInputController } from "@ui-sdk/react/file-input";
import { createTokenInputController, TokenInput, TokenInputEditor, TokenInputToken, type TokenInputValue } from "@ui-sdk/react/token-input";
import { TriggerMenu, TriggerMenuContent, TriggerMenuItem, TriggerMenuList, type TriggerMenuDataItem } from "@ui-sdk/react/trigger-menu";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, doAction, HttpError } from "@/lib/api";
import { showToast } from "@/lib/toast";
import { getState, setState, useStore, type CaptionTurn, type Draft } from "@/lib/store";
import type { Attachment, ChatAction, ChatMessage, Step } from "@/lib/types";
import { cn } from "@/lib/utils";
import { memberOf, useIds, useRoster } from "@/lib/roster";
import { cleanChatText } from "@/lib/text";
import { useInk } from "@/lib/ink";
import { membersOf, threadOf, useThread } from "@/lib/threads";
import { Markdown } from "./markdown";
import { AgentTag, Avatar, fmtClock, fmtSize } from "./primitives";
import { andList, PrivateLine, ThreadTiles, ToLabel, ToPicker, ToRow } from "./threads";
import { EventIcon, EventWords } from "./chat-bubbles";
import { eventLines } from "@/lib/chat-bubbles";
import { mentionName, serializeTokens, type Named } from "@/lib/mentions";
import { composerPressFocuses, spokenIndex, thinkingCard, toolRowsShown, withSpoken } from "@/lib/chat-list";

/* ------------------------------------------------------------------ attachments */

let draftN = 0;
export function addFiles(files: File[]) {
  for (const f of files) {
    const id = `d${++draftN}`;
    const kind = f.type.startsWith("image/") ? "image" : "file";
    const d: Draft = { id, name: f.name, size: f.size, kind, status: "uploading", preview: kind === "image" ? URL.createObjectURL(f) : undefined };
    setState((s) => ({ drafts: [...s.drafts, d] }));
    api
      .attach(f)
      .then((att) => setState((s) => ({ drafts: s.drafts.map((x) => (x.id === id ? { ...x, status: "done", att } : x)) })))
      .catch(() => setState((s) => ({ drafts: s.drafts.map((x) => (x.id === id ? { ...x, status: "failed" } : x)) })));
  }
}
const removeDraft = (id: string) => setState((s) => ({ drafts: s.drafts.filter((d) => d.id !== id) }));

/* ------------------------------------------------------------------ messages */

// 9 Dec: a delivered answer carried its 20 tool-trace lines under it. Finished work folds to one line ("20 steps");
// the steps stay one click away. Work still running, or short lists, show in full.
function Steps({ steps }: { steps: Step[] }) {
  const finished = steps.every((s) => s.state === "done" || s.state === "failed");
  if (finished && steps.length > 3)
    return (
      <details className="mt-2 rounded-lg border bg-muted/40 px-3 py-1.5 font-mono text-[11.5px] text-muted-foreground">
        <summary className="cursor-pointer select-none">
          {steps.length} steps{steps.some((s) => s.state === "failed") ? ` (${steps.filter((s) => s.state === "failed").length} failed)` : ""}
        </summary>
        <StepList steps={steps} />
      </details>
    );
  return (
    <div className="mt-2 rounded-lg border bg-muted/40 px-3 py-2 font-mono text-[11.5px] text-muted-foreground">
      <StepList steps={steps} />
    </div>
  );
}

function StepList({ steps }: { steps: Step[] }) {
  return (
    <ol className="space-y-1 py-1">
      {steps.map((s, i) => (
        <li key={`${i}-${s.label}`} className="flex items-center gap-2">
          {s.state === "done" ? (
            <CheckCircleIcon size={13} weight="fill" className="shrink-0 text-director" />
          ) : s.state === "failed" ? (
            <XCircleIcon size={13} weight="fill" className="shrink-0 text-destructive" />
          ) : (
            <CircleNotchIcon size={13} className="shrink-0 animate-spin text-director" />
          )}
          <span className={cn("truncate", s.state === "running" && "text-foreground")}>{s.label}</span>
        </li>
      ))}
    </ol>
  );
}

function AttachmentView({ a }: { a: Attachment }) {
  if (a.kind === "image")
    return (
      <a href={a.url} target="_blank" rel="noreferrer" className="block w-[172px] overflow-hidden rounded-lg border bg-card">
        <img src={a.url} alt={a.name} loading="lazy" className="h-[132px] w-full bg-muted/40 object-cover" />
        <span className="flex items-center gap-1.5 border-t px-2 py-1.5 text-[11px] text-muted-foreground">
          <ImageIcon size={12} className="shrink-0" />
          <span className="truncate">{a.name}</span>
          <span className="ml-auto shrink-0">{fmtSize(a.size)}</span>
        </span>
      </a>
    );
  return (
    <a href={a.url} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1.5 rounded-lg border bg-muted/50 py-1 pl-1.5 pr-2 text-[12px] hover:bg-muted">
      <FileTextIcon size={14} className="shrink-0 text-muted-foreground" />
      <span className="truncate">{a.name}</span>
      <span className="shrink-0 text-muted-foreground">{fmtSize(a.size)}</span>
    </a>
  );
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** B176: an agent named in a message ("@Claude", made bold below) shows as its tag: a tiny orb and its name, on the line */
function MentionStrong({ children, node: _node, ...rest }: React.HTMLAttributes<HTMLElement> & { node?: unknown }) {
  const roster = useRoster();
  const text = typeof children === "string" ? children : Array.isArray(children) && children.length === 1 && typeof children[0] === "string" ? children[0] : null;
  const m = text && /^@/.test(text) ? roster.find((r) => r.kind !== "human" && r.name.toLowerCase() === text.slice(1).toLowerCase()) : undefined;
  if (m) return <AgentTag who={m.id} />;
  return <strong {...rest}>{children}</strong>;
}
const CHAT_MD = { strong: MentionStrong };

/** a line said aloud is shown as plain words: its @names as tags too */
function withTags(text: string, re: RegExp | null, idOf: (name: string) => string | undefined): ReactNode[] {
  if (!re) return [text];
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    const id = idOf(m[2]);
    if (!id) continue;
    const start = m.index! + m[1].length;
    out.push(text.slice(at, start), <AgentTag key={start} who={id} />);
    at = start + 1 + m[2].length;
  }
  out.push(text.slice(at));
  return out;
}

// the line a bubble opened (lib/bubbles.ts openBubble) lights up a moment
const REVEAL = "-m-2 rounded-xl p-2 transition-colors duration-700 data-[revealed]:bg-muted/70 data-[revealed]:duration-150";

/** B152: a room event (the agenda moved, a setting changed, a note from the room): one muted row per change, its icon in
 *  the avatar's column, the one who did it named in the sentence. Never a message from "system". Its buttons stay. */
function EventMessage({ m }: { m: ChatMessage }) {
  const roster = useRoster();
  const ids = useIds();
  const lines = eventLines(m, (id) => memberOf(roster, id).name, memberOf(roster, ids.host).name);
  return (
    <div className={cn("space-y-1.5", REVEAL)} data-chat-msg={m.id} data-chat-event="">
      {lines.map((l, i) => (
        <div key={i} className="flex items-start gap-3 text-[12.5px] leading-snug text-muted-foreground">
          <span className="grid h-[18px] w-7 shrink-0 place-items-center"><EventIcon kind={l.kind} size={15} /></span>
          {l.kind === "agenda" ? (
            <span className="min-w-0 flex-1 break-words"><EventWords line={l} /></span>
          ) : (
            <div className="min-w-0 flex-1 break-words [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-4 [&_p]:my-0.5 [&_strong]:font-medium [&_strong]:text-foreground/80 [&_ul]:list-disc [&_ul]:pl-4">
              {l.actor && <span className="font-medium text-foreground/80">{l.actor} </span>}
              <Markdown>{l.text}</Markdown>
            </div>
          )}
          {i === 0 && <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/70">{fmtClock(m.time)}</span>}
        </div>
      ))}
      {(!!m.attachments?.length || toolRowsShown(m) || !!m.actions?.length) && (
        <div className="pl-10">
          {!!m.attachments?.length && (
            <div className="mt-1 flex flex-wrap gap-2">
              {m.attachments.map((a) => (
                <AttachmentView key={a.url || a.name} a={a} />
              ))}
            </div>
          )}
          {toolRowsShown(m) && <Steps steps={m.steps!} />}
          {!!m.actions?.length && <Actions m={m} />}
        </div>
      )}
    </div>
  );
}

export function ChatMessageView({ m }: { m: ChatMessage }) {
  if (m.who === "system") return <EventMessage m={m} />;
  return <SpeakerMessage m={m} />;
}

function SpeakerMessage({ m }: { m: ChatMessage }) {
  const roster = useRoster();
  const who = memberOf(roster, m.who);
  const ink = useInk();
  const role =
    m.spoken ? "said aloud" : who.kind === "voice" ? (m.via === "voice" ? "from the call" : "live voice") : m.standin ? `stand-in: ${who.name} is away` : who.mode === "director" ? "director, local" : who.kind === "agent" && who.role ? who.role : who.kind === "human" && m.via === "voice" ? "said on the call" : "";
  const { text, spokenText } = useMemo(() => {
    const agents = roster.filter((r) => r.kind !== "human").map((r) => escapeRe(r.name));
    const raw = cleanChatText(m.text || "", who.name); // "Alpha: Alpha here", "**t5** ..." (9 Dec)
    if (!agents.length) return { text: raw, spokenText: [raw] };
    const re = new RegExp(`(^|[^*\\w])@(${agents.join("|")})\\b`, "gi");
    const idOf = (name: string) => roster.find((r) => r.kind !== "human" && r.name.toLowerCase() === name.toLowerCase())?.id;
    return { text: raw.replace(re, "$1**@$2**"), spokenText: withTags(raw, re, idOf) };
  }, [m.text, roster, who.name]);
  // a private message of yours: "You to Alpha, Neon" (design conn-calm-states/08)
  const mineTo = m.private && who.kind === "human" && m.to?.length ? m.to : null;
  const waiting = thinkingCard(m);
  return (
    <article className={cn("flex gap-3", REVEAL)} data-chat-msg={m.id}>
      <Avatar who={m.who} size={28} />
      <div className="min-w-0 flex-1">
        {/* B222 (Test 4, 12:19:54): the name row sits right on its text: a 16 px row, no margin under it */}
        <div className="flex items-baseline gap-2 text-[13px] leading-4">
          <span className="font-semibold" style={mineTo ? undefined : { color: ink(who.color) }}>{mineTo ? "You" : m.standin ? `${who.name} (stand-in)` : who.name}</span>
          {mineTo ? <ToLabel ids={mineTo} /> : !waiting && <span className="truncate text-muted-foreground">{role}</span>}
          <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground/70 tabular-nums">{fmtClock(m.time)}</span>
        </div>
        {waiting && <Thinking color={ink(who.color) ?? who.color} />}
        {!waiting && m.text && m.spoken && (
          // B59: a quiet copy of what the agent said aloud (the transcript has the VOICE line), never a second message
          <div className="flex min-w-0 items-start gap-1.5 text-[13px] italic leading-relaxed text-muted-foreground">
            <SpeakerHighIcon size={13} weight="fill" className="mt-[3px] shrink-0 opacity-70" aria-label="said aloud" />
            <span className="min-w-0 break-words">{spokenText}</span>
          </div>
        )}
        {!waiting && m.text && !m.spoken && (
          <div className="prose-chat min-w-0 break-words text-[14px] leading-relaxed [&_a]:underline [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12.5px] [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-1.5 [&_pre_code]:bg-transparent [&_strong]:font-semibold [&_table]:my-2 [&_table]:w-full [&_table]:text-[12.5px] [&_td]:border-t [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted-foreground [&_ul]:list-disc [&_ul]:pl-5">
            <Markdown components={CHAT_MD}>{text}</Markdown>
          </div>
        )}
        {!!m.attachments?.length && (
          <div className="mt-2 flex flex-wrap gap-2">
            {m.attachments.map((a) => (
              <AttachmentView key={a.url || a.name} a={a} />
            ))}
          </div>
        )}
        {/* B200: an ask the human made reads as an answer: its tool rows stay in the feed and Telemetry */}
        {!waiting && toolRowsShown(m) && <Steps steps={m.steps!} />}
        {!!m.actions?.length && <Actions m={m} />}
      </div>
    </article>
  );
}

/** where a line with no finish time (one from before this tab) sits: when this tab first showed it */
const firstShown = new Map<string, string>();
const heardAt = (t: CaptionTurn) => {
  if (t.doneAt) return t.doneAt;
  let at = firstShown.get(t.id);
  if (!at) firstShown.set(t.id, (at = new Date().toISOString()));
  return at;
};

/** B227 (Test 5, 13:43:06): the human's last line from the call, as his own line in the chat. The caption lost the line
 *  above it, where a mis-heard line was fixed; the fix is here now: a click (or its pencil) edits the words in place,
 *  Enter keeps them, Escape gives up. The voice is told what he actually said (room.correct). Review S17: the words shown
 *  are the corrected ones wherever they were corrected (Telemetry too); a correction counts only once the room took it
 *  (a failure or a lost control puts the words back and offers another try). */
function SpokenLine({ turn, time }: { turn: CaptionTurn; time: string }) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<{ text: string; why: string } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const observer = useStore((s) => s.control === "other"); // fixing needs control
  const fixedTo = useStore((s) => s.corrected[turn.id]);
  const shown = fixedTo ?? turn.text;
  useEffect(() => {
    const el = ref.current;
    if (!editing || !el) return;
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(r);
  }, [editing]);
  const putBack = () => { if (ref.current) ref.current.textContent = shown; };
  const commit = async () => {
    const text = (ref.current?.textContent || "").trim();
    setEditing(false);
    if (!text || text === shown) return putBack();
    if (getState().control === "other") { putBack(); return setFailed({ text, why: "another tab has the room" }); }
    setSaving(true); setFailed(null);
    try {
      await api.correct(turn.id, text);
      setState((s) => ({ turns: s.turns.map((t) => (t.id === turn.id ? { ...t, text } : t)), spoken: s.spoken?.id === turn.id ? { ...s.spoken, text } : s.spoken, corrected: { ...s.corrected, [turn.id]: text } }));
    } catch (e) {
      putBack();
      setFailed({ text, why: e instanceof HttpError && e.status === 409 ? "another tab has the room" : (e as Error).message || "it did not go through" });
    } finally {
      setSaving(false);
    }
  };
  const retry = () => {
    const t = failed?.text;
    setFailed(null);
    if (ref.current && t) ref.current.textContent = t;
    setEditing(true);
  };
  return (
    <article className="group flex gap-3" data-chat-msg={`spoken:${turn.id}`} data-spoken-line="">
      <Avatar who={turn.who} size={28} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 text-[13px] leading-4">
          <span className="font-semibold">You</span>
          <span className="truncate text-muted-foreground">said on the call{saving ? ", saving..." : fixedTo !== undefined ? ", corrected" : ""}</span>
          {!observer && !editing && !saving && (
            <button type="button" aria-label="Correct what you said" title="Correct the transcription" onClick={() => setEditing(true)} className="grid size-4 translate-y-[2px] place-items-center rounded text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100">
              <PencilSimpleIcon size={12} />
            </button>
          )}
          <span className="ml-auto shrink-0 font-mono text-[11px] text-muted-foreground/70 tabular-nums">{fmtClock(time)}</span>
        </div>
        <div
          ref={ref}
          title={editing || observer ? undefined : "Click to correct the transcription"}
          contentEditable={editing ? "plaintext-only" : false}
          suppressContentEditableWarning
          onClick={() => !observer && !saving && setEditing(true)}
          onBlur={() => editing && void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.preventDefault(), void commit());
            if (e.key === "Escape") (putBack(), setEditing(false));
          }}
          className={cn("min-w-0 break-words rounded-md text-[14px] leading-relaxed", !observer && "cursor-text decoration-dotted underline-offset-4 hover:underline", editing && "-mx-1.5 bg-muted px-1.5 no-underline outline-none ring-1 ring-ring")}
        >
          {shown}
        </div>
        {failed && (
          <div role="alert" className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-destructive">
            <span>Not saved: {failed.why}.</span>
            <button type="button" onClick={retry} className="rounded-full px-1.5 font-medium underline-offset-2 hover:underline">Try again</button>
          </div>
        )}
      </div>
    </article>
  );
}

/** B230 (Test 5, 13:47:29: "a thinking state with just thinking and some three dots"): a card still waiting for its
 *  answer (a private ask, a room card) is one quiet line in the agent's colour, the height of one line of a message, and
 *  its answer takes its place. No "Working on a private ask", no "Answered privately". */
function Thinking({ color }: { color: string }) {
  return (
    <div className="flex h-[22.75px] items-center gap-1.5 text-[14px] leading-relaxed text-muted-foreground" data-thinking="" aria-label="thinking" role="status">
      <span>thinking</span>
      <span className="inline-flex items-center gap-[3px] pt-[3px]" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span key={i} className="size-[4px] animate-[thinking-dot_1.2s_ease-in-out_infinite] rounded-full" style={{ backgroundColor: color, animationDelay: `${i * 0.16}s` }} />
        ))}
      </span>
    </div>
  );
}

/** One-click buttons under a message; the server marks a button done once it has run (the chat upsert). */
function Actions({ m }: { m: ChatMessage }) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (a: ChatAction) => {
    if (busy || a.done) return;
    setBusy(a.id);
    try {
      await doAction(a.action, { ...a.args, message: m.id, action: a.id });
    } catch (e) {
      showToast({ text: e instanceof HttpError && e.status === 409 ? "Another tab controls this room" : `That did not work: ${(e as Error).message}`, tone: "error" });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {m.actions!.map((a) => (
        <button
          key={a.id}
          type="button"
          disabled={a.done || !!busy}
          onClick={() => void run(a)}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border font-medium transition-colors",
            a.quiet ? "px-2 py-0.5 text-[11.5px]" : "px-3 py-1 text-[12.5px]",
            a.done ? "border-transparent bg-muted text-muted-foreground" : a.quiet ? "bg-background text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60" : "bg-background hover:bg-muted disabled:opacity-60",
          )}
        >
          {a.done ? <CheckCircleIcon size={a.quiet ? 12 : 14} weight="fill" /> : busy === a.id ? <CircleNotchIcon size={a.quiet ? 12 : 14} className="animate-spin" /> : a.quiet && /^Stop\b/.test(a.label) ? <StopIcon size={11} weight="fill" /> : null}
          {a.done ? a.label.replace(/^Add\b/, "Added").replace(/^Accept\b/, "Accepted").replace(/^Stop\b/, "Stopped") : a.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ composer */

type MentionItem = TriggerMenuDataItem<string> & { hint: string };

/** the text sent: a mention names the agent its tag shows (lib/mentions.ts) */
const serialize = (value: TokenInputValue, roster: Named[]) => serializeTokens(value as Parameters<typeof serializeTokens>[0], roster);

function DraftChip({ d }: { d: Draft }) {
  return (
    <span className={cn("inline-flex max-w-[240px] items-center gap-1.5 rounded-lg border bg-muted/50 py-1 pl-1.5 pr-1 text-[12px]", d.status === "failed" && "border-destructive/40")}>
      {d.preview ? <img src={d.preview} alt="" className="size-4 rounded-sm object-cover" /> : <FileTextIcon size={14} className="shrink-0 text-muted-foreground" />}
      <span className="truncate">{d.name}</span>
      <span className="shrink-0 text-muted-foreground">{d.status === "uploading" ? <CircleNotchIcon size={11} className="animate-spin" /> : d.status === "failed" ? <WarningCircleIcon size={12} className="text-destructive" /> : fmtSize(d.size)}</span>
      <button type="button" aria-label={`Remove ${d.name}`} onClick={() => removeDraft(d.id)} className="grid size-4 place-items-center rounded text-muted-foreground hover:bg-background hover:text-foreground">
        <XIcon size={10} />
      </button>
    </span>
  );
}

export function Composer({ fileController, picking, setPicking }: { fileController: ReturnType<typeof createFileInputController>; picking?: boolean; setPicking?: (on: boolean) => void }) {
  const names = useStore((s) => s.names);
  // who hears it: the room, or a private thread (lib/threads.ts); after a private send you stay in that thread
  const thread = useThread();
  const to = membersOf(thread);
  const agentNames = useRoster().filter((m) => m.kind === "agent" && m.mode !== "director").map((m) => m.name);
  const drafts = useStore((s) => s.drafts);
  const [prompt] = useState(createTokenInputController);
  const [sending, setSending] = useState(false);
  const roster = useRoster();
  // every non-human participant can be @mentioned; the director first, as in the design
  const ids = useIds();
  const observer = useStore((s) => s.control === "other");
  const HINT: Record<string, string> = { [ids.director]: "The director on this machine: files, research, the board", [ids.host]: "The live voice: takes it into the conversation" };
  const items: MentionItem[] = roster
    .filter((m) => m.kind !== "human")
    .sort((a, b) => Number(b.mode === "director") - Number(a.mode === "director"))
    .map((m) => ({
      value: m.id,
      label: m.name,
      hint: HINT[m.id] || (m.kind === "voice" ? "A voice in the room" : m.role ? `Background agent · ${m.role}` : "Background agent"),
      keywords: [m.id, m.kind, m.role || "", m.mode === "director" ? "director" : ""].filter(Boolean),
    }));
  const send = async () => {
    const text = serialize(prompt.getValue(), roster);
    const ready = getState().drafts.filter((d) => d.status === "done" && d.att);
    if (observer || sending || (!text && !ready.length) || getState().drafts.some((d) => d.status === "uploading")) return;
    setSending(true);
    try {
      await api.chat(text, ready.map((d) => d.att!.name), to);
      prompt.clear();
      setState((s) => ({ drafts: s.drafts.filter((d) => !ready.includes(d)) }));
    } catch (e) {
      console.warn("chat send failed", e);
      if (to.length) showToast({ text: `Not sent: ${(e as Error).message}`, tone: "error" });
    } finally {
      setSending(false);
    }
  };
  return (
    <TokenInput
      controller={prompt}
      onSubmit={() => void send()}
      submitShortcut="enter"
      renderToken={(token) => (
        // B176: an agent named here reads as it will in the message: its tiny orb and its name, on the text's line
        token.type === "mention" ? (
          <TokenInputToken className="mx-px">
            <AgentTag who={String(token.value)} name={mentionName(String(token.value), token.label, roster)} />
          </TokenInputToken>
        ) : (
          <TokenInputToken className="mx-0.5 inline-flex translate-y-[-1px] items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[13px] font-medium text-foreground">
            <FileTextIcon size={12} />
            {token.label}
          </TokenInputToken>
        )
      )}
    >
      <div className="relative">
      {setPicking && <ToRow open={!!picking} onToggle={() => setPicking(!picking)} />}
      {setPicking && picking && <ToPicker onClose={() => setPicking(false)} />}
      {/* B229 (Test 5, 13:46:31): a press anywhere in the box that is not a button or a chip's own control types */}
      <div
        data-composer-box=""
        onMouseDown={(e) => {
          if (!composerPressFocuses(e.target as Element)) return;
          e.preventDefault(); // no blur and refocus: the caret lands at the end at once
          prompt.focus({ at: "end" });
        }}
        className="cursor-text rounded-2xl border bg-background shadow-[0_1px_0_rgb(0_0_0/0.02)] focus-within:border-ring"
      >
        {drafts.length > 0 && (
          <div className="flex flex-wrap gap-2 px-3 pt-3">
            {drafts.map((d) => (
              <DraftChip key={d.id} d={d} />
            ))}
          </div>
        )}
        <TokenInputEditor
          aria-label="Message"
          placeholder={observer ? "Watching: chat from the tab that runs the room" : to.length ? `Message ${andList(to.map((id) => memberOf(roster, id).name))} privately` : `Message @${names.voice} or @${names.director}${agentNames.length ? `, or start with "${agentNames[0]}, ..."` : ""}. Drop files anywhere.`}
          className="relative block max-h-[15rem] min-h-[4.5rem] w-full overflow-y-auto whitespace-pre-wrap break-words px-3.5 py-2.5 text-[14px] leading-[1.5rem] outline-none data-empty:before:pointer-events-none data-empty:before:absolute data-empty:before:text-muted-foreground data-empty:before:content-[attr(aria-placeholder)]"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <FileInputTrigger controller={fileController} aria-label="Attach files" title="Attach files" className="grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted">
            <PaperclipIcon size={17} />
          </FileInputTrigger>
          <button
            type="button"
            aria-label="Mention"
            title="Mention"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              prompt.focus({ at: "end" });
              prompt.insert("@");
            }}
            className="grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted"
          >
            <AtIcon size={17} />
          </button>
          <span className="ml-1 hidden truncate text-[11px] text-muted-foreground sm:inline">Shift+Enter for a new line · up to 10 lines</span>
          <button type="button" aria-label="Send" disabled={sending || observer} onMouseDown={(e) => e.preventDefault()} onClick={() => void send()} className="ml-auto grid size-8 shrink-0 place-items-center rounded-full bg-foreground text-background disabled:opacity-50">
            {sending ? <CircleNotchIcon size={15} className="animate-spin" /> : <ArrowUpIcon size={16} weight="bold" />}
          </button>
        </div>
      </div>
      </div>
      <TriggerMenu triggers={[{ char: "@", type: "mention", items }]} autoHighlight>
        <TriggerMenuContent className="z-50 w-[340px] overflow-hidden rounded-xl border bg-popover p-1 text-popover-foreground shadow-xl outline-none">
          <TriggerMenuList>
            {(state) =>
              (state.items as MentionItem[]).map((it) => (
                <TriggerMenuItem key={it.value} value={it.value} label={it.label} className="flex cursor-default items-center gap-2.5 rounded-lg px-2 py-2 outline-none data-[highlighted]:bg-muted">
                  <Avatar who={it.value} size={24} />
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium">@{it.label}</div>
                    <div className="truncate text-[11.5px] text-muted-foreground">{it.hint}</div>
                  </div>
                </TriggerMenuItem>
              ))
            }
          </TriggerMenuList>
        </TriggerMenuContent>
      </TriggerMenu>
    </TokenInput>
  );
}

export function ChatPanel({ fileController }: { fileController: ReturnType<typeof createFileInputController> }) {
  const all = useStore((s) => s.chat);
  const thread = useThread();
  const members = membersOf(thread);
  const chat = useMemo(() => all.filter((m) => threadOf(m) === thread), [all, thread]);
  // B227: the human's last line from the call, correctable here (the room's chat only, never a private thread)
  // review S17: only the spoken line itself is read from the store: a caption's words changing never redraws the chat
  const kept = useStore((s) => s.spoken);
  const spoken = members.length || !kept ? undefined : kept;
  const spokenAt = spoken ? heardAt(spoken) : "";
  const rows = useMemo(() => withSpoken(chat, spoken, spoken ? spokenIndex(chat, spokenAt) : -1), [chat, spoken, spokenAt]);
  const [picking, setPicking] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [chat, spoken?.id]);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    stick.current = true;
  }, [thread]);
  return (
    <div className="flex h-full flex-col">
      <ThreadTiles onNew={() => setPicking(true)} />
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4"
      >
        {members.length ? (
          <PrivateLine ids={members} />
        ) : (
          <div className="text-center text-[11px] text-muted-foreground">
            Chat runs beside the call. Everything here is saved to <span className="font-mono">chat.md</span>.
          </div>
        )}
        {/* one keyed list: the spoken line moving never remounts a message (review S17) */}
        {rows.map((r) => (r.kind === "spoken" ? <SpokenLine key={`spoken:${r.s.id}`} turn={r.s} time={spokenAt} /> : <ChatMessageView key={r.m.id} m={r.m} />))}
      </div>
      <div className="px-4 pb-4">
        <Composer fileController={fileController} picking={picking} setPicking={setPicking} />
      </div>
    </div>
  );
}

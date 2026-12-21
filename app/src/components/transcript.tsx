// The record, live: everything said (voice and chat, by everyone) and done (docs, agenda, tasks, jobs, steering) in one
// timeline, built by the server from the events (server/record.mjs). Agenda moves are chapters with their duration;
// actions are quiet lines between turns.
// - Show: Speech (turns only), Conversation (turns, chapters and what got done; the default), Everything (plus the
//   director's steering and the voice's notes to it).
// - Clean: hesitations, comma-bounded fillers and stutters out (display only; transcript.md stays verbatim).
// - Find: filters to matching lines.
// - Fix a misheard line in place (your own speech): it rewrites the record and tells the voice.
// - A "wrote answers.md (v7)" line opens the doc; while you talk, your words show live at the bottom.
import { CheckIcon, CopyIcon, DownloadSimpleIcon, MagnifyingGlassIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, doAction } from "@/lib/api";
import { getIds, isHuman } from "@/lib/roster";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { focusArtifact } from "@/lib/view";
import { pieces, plainText } from "@/lib/inline-marks";
import { ConnLink } from "./link-dialog";

type Part = { item_id: string; text: string; corrected_from?: string };
type Entry = {
  id: string; rev: number; time: string; kind: "speech" | "note" | "section"; who: string; name: string; via?: string; text: string;
  chapter?: number; n?: number; minutes?: number; outcome?: string; aside?: boolean; file?: string; version?: number; items?: Part[];
  cut_off?: boolean; corrected_from?: string; attachments?: string[];
};
type Read = { rev: number; entries: Entry[] };
type Show = "speech" | "conversation" | "everything";

const hm = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
const unwrap = <T,>(r: unknown) => ((r as { result?: T }).result ?? r) as T;
const SHOWS: [Show, string][] = [["speech", "Speech"], ["conversation", "Conversation"], ["everything", "Everything"]];
const pref = (k: string, d: string) => localStorage.getItem(`fermi.transcript.${k}`) ?? d;

export function TranscriptPanel() {
  const rev = useStore((s) => s.recordRev);
  const [data, setData] = useState<Read | null>(null);
  const [show, setShowState] = useState<Show>(() => pref("show", "conversation") as Show);
  const [clean, setCleanState] = useState(() => pref("clean", "0") === "1");
  const [find, setFind] = useState("");
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const setShow = (v: Show) => (localStorage.setItem("fermi.transcript.show", v), setShowState(v));
  const setClean = (v: boolean) => (localStorage.setItem("fermi.transcript.clean", v ? "1" : "0"), setCleanState(v));

  // throttled, never starved: a room that never goes quiet still refreshes every half second
  const busy = useRef(false);
  const again = useRef(false);
  const mounted = useRef(true);
  const cleanRef = useRef(clean);
  cleanRef.current = clean;
  useEffect(() => () => { mounted.current = false; }, []);
  const load = useRef(() => {});
  load.current = () => {
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    doAction("transcript.read", { last: 500, ...(cleanRef.current ? { clean: true } : {}) })
      .then((r) => mounted.current && setData(unwrap<Read>(r)))
      .catch(() => {})
      .finally(() => setTimeout(() => { busy.current = false; if (again.current && mounted.current) { again.current = false; load.current(); } }, 500));
  };
  useEffect(() => { load.current(); }, [rev, clean]);

  const q = find.trim().toLowerCase();
  const shown = (data?.entries || []).filter((e) =>
    (e.kind !== "note" || show === "everything" || (show === "conversation" && !e.aside)) &&
    (!q || e.kind === "section" || e.text.toLowerCase().includes(q)));
  // while finding, a chapter heading stays only if something under it matched
  const entries = q ? shown.filter((e, k) => e.kind !== "section" || (shown[k + 1] && shown[k + 1].kind !== "section")) : shown;

  // the human's live words (captions) at the bottom while they talk
  const humanId = getIds().human;
  const live = useStore((s) => s.turns.filter((t) => t.who === humanId && !t.done).slice(-1)[0]);
  const liveText = live ? (live.text || live.interim || "").trim() : "";

  useLayoutEffect(() => {
    const el = box.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [data, show, q, liveText]);

  const plain = () => entries.map((e) => (e.kind === "section" ? `\n== ${e.text} ==` : e.kind === "note" ? `${hm(e.time)} · ${e.text}` : `${hm(e.time)} ${e.name}${e.via === "chat" ? " (chat)" : ""}: ${e.via === "chat" ? plainText(e.text) : e.text}`)).join("\n");
  const copy = () => void navigator.clipboard.writeText(plain()).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
  const download = async () => {
    const { markdown } = unwrap<{ markdown: string }>(await doAction("transcript.read", { format: "md", ...(clean ? { clean: true } : {}) }));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
    a.download = `transcript${clean ? "-clean" : ""}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const turns = entries.filter((e) => e.kind === "speech").length;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-[12.5px] text-muted-foreground">
        <div role="radiogroup" aria-label="Show" className="flex rounded-full border p-0.5">
          {SHOWS.map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={show === v} onClick={() => setShow(v)}
              className={cn("rounded-full px-2.5 py-0.5", show === v ? "bg-foreground text-background" : "hover:text-foreground")}>
              {label}
            </button>
          ))}
        </div>
        <label className="flex cursor-pointer select-none items-center gap-1.5" title="Hesitations, fillers between commas and stutters out. The saved transcript stays word for word.">
          <input type="checkbox" checked={clean} onChange={(e) => setClean(e.target.checked)} className="accent-foreground" />
          Clean
        </label>
        <div className="flex min-w-[7rem] flex-1 items-center gap-1.5 rounded-full border px-2.5 py-0.5 focus-within:border-foreground/40">
          <MagnifyingGlassIcon size={13} className="shrink-0" />
          <input value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setFind("")} placeholder="Find" aria-label="Find in transcript"
            className="w-full bg-transparent text-foreground outline-none placeholder:text-muted-foreground" />
          {find && <button type="button" aria-label="Clear" onClick={() => setFind("")}><XIcon size={12} /></button>}
        </div>
        <span className="tabular-nums">{q ? `${turns} found` : `${turns} turns`}</span>
        <button type="button" onClick={copy} disabled={!entries.length} title="Copy what is shown, as plain text" className="flex items-center gap-1 rounded-full px-1.5 py-0.5 hover:bg-muted hover:text-foreground disabled:opacity-40">
          {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" onClick={() => void download()} title="Download the whole transcript as markdown" aria-label="Download" className="rounded-full p-1 hover:bg-muted hover:text-foreground">
          <DownloadSimpleIcon size={14} />
        </button>
      </div>
      <div ref={box} onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
        className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[14px] leading-[1.55]">
        {!data && <p className="text-muted-foreground">Loading the transcript...</p>}
        {data && !entries.length && !liveText && (
          <p className="text-muted-foreground">{q ? `Nothing matches "${find}".` : "Nothing said yet. Everything spoken, typed and done in the room shows here as it happens."}</p>
        )}
        {entries.map((e) => <Line key={e.id} e={e} q={q} />)}
        {liveText && (
          <div className="my-3 opacity-70">
            <div className="text-[12px] text-muted-foreground">You, speaking</div>
            <p className="text-foreground/80">{liveText}<span className="ml-0.5 inline-block h-3.5 w-[2px] translate-y-0.5 animate-pulse bg-foreground/50" /></p>
          </div>
        )}
      </div>
    </div>
  );
}

// bare URLs in what was said or typed become links that open in Conn first (contract v1.5)
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/g;
function Mark({ text, q, noLinks }: { text: string; q: string; noLinks?: boolean }) {
  if (!noLinks && URL_RE.test(text)) {
    URL_RE.lastIndex = 0;
    const out: React.ReactNode[] = [];
    let i = 0;
    for (const m of text.matchAll(URL_RE)) {
      const k = m.index ?? 0;
      if (k > i) out.push(<Highlight key={`t${k}`} text={text.slice(i, k)} q={q} />);
      out.push(<ConnLink key={`l${k}`} href={m[0]} className="font-normal">{m[0]}</ConnLink>);
      i = k + m[0].length;
    }
    if (i < text.length) out.push(<Highlight key="end" text={text.slice(i)} q={q} />);
    return <>{out}</>;
  }
  return <Highlight text={text} q={q} />;
}

/** a chat line: its words, with bold, code and links, and none of the marks that make them (B72) */
function Chat({ text, q }: { text: string; q: string }) {
  return (
    <>
      {pieces(text).map((p, k) =>
        p.href ? <ConnLink key={k} href={p.href} className="font-normal">{p.text}</ConnLink>
          : p.code ? <code key={k} className="rounded bg-muted px-1 font-mono text-[0.92em]"><Highlight text={p.text} q={q} /></code>
            : p.bold ? <strong key={k} className="font-semibold text-foreground"><Highlight text={p.text} q={q} /></strong>
              : <Mark key={k} text={p.text} q={q} />)}
    </>
  );
}

function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const out: React.ReactNode[] = [];
  const low = text.toLowerCase();
  let i = 0;
  for (let k = low.indexOf(q); k >= 0; k = low.indexOf(q, k + q.length)) {
    out.push(text.slice(i, k), <mark key={`m${k}`} className="rounded bg-yellow-200/70 px-0.5 text-foreground dark:bg-yellow-500/30">{text.slice(k, k + q.length)}</mark>);
    i = k + q.length;
  }
  out.push(text.slice(i));
  return <>{out.map((x, k) => <Fragment key={k}>{x}</Fragment>)}</>;
}

function Line({ e, q }: { e: Entry; q: string }) {
  const [editing, setEditing] = useState(false);
  const observer = useStore((s) => s.control === "other");
  if (e.kind === "section")
    return (
      <div className="mb-2 mt-6 border-t pt-4 first:mt-0 first:border-0 first:pt-0">
        <h3 className="text-[13px] font-semibold tracking-tight text-foreground">
          {e.text}
          {e.minutes ? <span className="ml-2 font-normal tabular-nums text-muted-foreground">{e.minutes < 1.5 ? "1 min" : `${Math.round(e.minutes)} min`}</span> : null}
        </h3>
      </div>
    );
  if (e.kind === "note") {
    const file = e.file;
    return (
      <p className={cn("my-1.5 flex gap-2 text-[12.5px] leading-snug text-muted-foreground", e.aside && "italic")}>
        <span className="shrink-0 font-mono tabular-nums opacity-70">{hm(e.time)}</span>
        {file ? (
          <button type="button" onClick={() => focusArtifact(file)} className="text-left underline decoration-muted-foreground/40 underline-offset-2 hover:text-foreground" title={`Open ${file}`}>
            <Mark text={e.text} q={q} noLinks />
          </button>
        ) : (
          <span className="line-clamp-3 whitespace-pre-line" title={e.text}><Mark text={e.text} q={q} /></span>
        )}
      </p>
    );
  }
  const human = isHuman(e.who);
  const fixable = human && e.via === "voice" && !!e.items?.length && !observer; // fixing needs this tab to have control
  const heard = e.corrected_from || e.items?.find((x) => x.corrected_from)?.corrected_from;
  return (
    <div className="group my-3">
      <div className="flex items-baseline gap-2 text-[12px]">
        <span className={cn("font-semibold", human ? "text-foreground" : "text-live")}>{e.name}</span>
        {e.via === "chat" && <span className="rounded border px-1 text-[10.5px] text-muted-foreground">chat</span>}
        {e.via === "aloud" && <span className="rounded border px-1 text-[10.5px] text-muted-foreground">aloud</span>}
        <span className="font-mono tabular-nums text-muted-foreground/80">{hm(e.time)}</span>
        {fixable && !editing && (
          <button type="button" onClick={() => setEditing(true)} title="Fix what was misheard" aria-label="Fix what was misheard"
            className="ml-auto flex items-center gap-1 rounded px-1 text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100">
            <PencilSimpleIcon size={12} /> Fix
          </button>
        )}
      </div>
      {editing ? (
        <Fix parts={e.items!} onDone={() => setEditing(false)} />
      ) : (
        <p className="whitespace-pre-line text-foreground/90">
          {e.via === "chat" ? <Chat text={e.text} q={q} /> : <Mark text={e.text} q={q} />}
          {e.cut_off && <span className="text-muted-foreground"> (cut off)</span>}
          {heard && <span className="text-muted-foreground" title={`Heard: ${heard}`}> (corrected)</span>}
        </p>
      )}
      {!!e.attachments?.length && <p className="mt-0.5 text-[12px] text-muted-foreground">Attached: {e.attachments.join(", ")}</p>}
    </div>
  );
}

/** One field per utterance of a merged turn, keyed by item id. Only fields you changed are sent (each becomes a
 *  correction the voice hears); if a line changed elsewhere while you edited it, yours is not sent over it. */
function Fix({ parts, onDone }: { parts: Part[]; onDone: () => void }) {
  const base = useRef(new Map(parts.map((p) => [p.item_id, p.text])));
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const valueOf = (p: Part) => drafts[p.item_id] ?? p.text;
  const save = async () => {
    setSaving(true); setError("");
    const clashes: string[] = [];
    try {
      for (const p of parts) {
        const v = (drafts[p.item_id] ?? "").trim();
        const was = base.current.get(p.item_id) ?? p.text;
        if (!v || v === was) continue; // not edited
        if (p.text !== was) { clashes.push(p.text); continue; } // changed elsewhere meanwhile
        await api.correct(p.item_id, v);
      }
      if (clashes.length) setError("A line changed while you edited it; yours was not saved over it. Check it and fix again.");
      else onDone();
    } catch (x) { setError(x instanceof Error ? x.message : "Could not save"); } finally { setSaving(false); }
  };
  return (
    <div className="mt-1 space-y-1.5">
      {parts.map((p, k) => (
        <textarea key={p.item_id} value={valueOf(p)} rows={Math.min(6, Math.max(1, Math.ceil(valueOf(p).length / 70)))} autoFocus={k === 0}
          onChange={(ev) => setDrafts((d) => ({ ...d, [p.item_id]: ev.target.value }))}
          onKeyDown={(ev) => { if (ev.key === "Escape") onDone(); if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) void save(); }}
          className="w-full resize-y rounded-md border bg-background px-2.5 py-1.5 text-[14px] leading-snug outline-none focus:border-foreground/40" />
      ))}
      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        <button type="button" disabled={saving} onClick={() => void save()} className="rounded-full bg-foreground px-3 py-0.5 font-medium text-background disabled:opacity-50">{saving ? "Saving..." : "Save"}</button>
        <button type="button" onClick={onDone} className="rounded-full px-2 py-0.5 text-muted-foreground hover:text-foreground">Cancel</button>
        <span className="text-muted-foreground">The voice is told what you actually said.</span>
        {error && <span className="text-destructive">{error}</span>}
      </div>
    </div>
  );
}

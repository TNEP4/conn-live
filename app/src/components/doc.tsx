// A Markdown doc you can work in: the version chip (in the stage's floating pill, B123) and history drawer (view any version, diff it against the
// current one, restore it as a new version), an Edit toggle that saves with base_version and never clobbers an
// agent's write, and highlights / comments / asks on the rendered text (doc-comments.tsx).
import { ArrowUUpLeftIcon, ChatCircleTextIcon, CircleNotchIcon, PencilSimpleIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { doAction, HttpError } from "@/lib/api";
import { memberOf, useRoster } from "@/lib/roster";
import { useStore } from "@/lib/store";
import { showToast } from "@/lib/toast";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { createDrafts, fmtDraftTime, hashText } from "@/lib/drafts";
import { CommentLayer, CommentList, useComments } from "./doc-comments";
import { ICON_BTN, fmtClock, fmtSize } from "./primitives";
import { DOCK_BTN, DockSep, StageDock, VersionChip } from "./stage-dock";
import { DocLoading, HighlightBox, MarkdownBody, MEASURE, toggleTask, useText } from "./renderers/common";

// Prose keeps a readable measure that grows with the type: 44 times the doc's font size is about 85 to 90 characters a
// line at any size, never more. Tables (and their wrappers) break out to the full pane width. The type scales with
// the pane (a container query): 14.5 px in a narrow stage or one side of a split, 16 px from 860 px, 17 px from 1240 px;
// from 1200 px a contents rail uses the margin (9 Dec test: text artifacts read too narrow on a wide stage), pinned
// to the stage's left edge; while it shows, the page (tables included) lives right of it (styles.css, .doc-frame; B33).
const BREAKOUT = "relative [&>*>*]:mx-auto [&>*>*]:max-w-[calc(var(--doc-size,14.5px)*44)] [&>*>table]:max-w-none [&>*>div:has(table)]:max-w-none [&>*>*:has(>table)]:max-w-none";
const SCALE = "[--doc-size:14.5px] @min-[860px]/doc:[--doc-size:16px] @min-[1240px]/doc:[--doc-size:17px]";
const PRIMARY = "rounded-full bg-foreground px-3 py-1 text-[12px] font-medium text-background disabled:opacity-40";
const QUIET = "rounded-full px-3 py-1 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground";

type Version = { v: number; by?: string; at?: string; reason?: string; size?: number; live?: boolean };
type Block = { op: "same" | "add" | "del" | "change"; text: string; words?: { op: "same" | "add" | "del"; text: string }[] };

const fail = (e: unknown) => showToast({ text: (e as Error).message.replace(/^\d+ [^:]*: /, ""), tone: "error" });
function useNow(ms: number) {
  const [, set] = useState(0);
  useEffect(() => {
    const t = setInterval(() => set((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}

/* ------------------------------------------------------------------ diff */

function DiffView({ name, from, to }: { name: string; from: number; to: number }) {
  const [d, setD] = useState<{ added: number; removed: number; blocks: Block[] } | null>(null);
  const [opened, setOpened] = useState<Set<number>>(new Set());
  useEffect(() => {
    setD(null);
    doAction("artifact.diff", { name, from, to }).then((r) => setD(r as never)).catch(fail);
  }, [name, from, to]);
  if (!d) return <p className="h-4 w-1/2 rounded bg-muted/70" />;
  if (!d.added && !d.removed) return <p className="text-[13px] text-muted-foreground">No changes between v{from} and v{to}.</p>;
  // runs of more than two unchanged paragraphs fold into a "N unchanged" line
  const out: ReactNode[] = [];
  for (let i = 0; i < d.blocks.length; ) {
    let j = i;
    while (j < d.blocks.length && d.blocks[j].op === "same") j++;
    if (j - i > 2 && !opened.has(i)) {
      out.push(
        <button key={`fold-${i}`} type="button" onClick={() => setOpened((s) => new Set(s).add(i))} className="my-1 block w-full rounded-md border border-dashed py-1 text-center text-[12px] text-muted-foreground hover:bg-muted">
          {j - i} unchanged paragraphs
        </button>,
      );
      i = j;
      continue;
    }
    const b = d.blocks[i];
    out.push(
      <div
        key={i}
        className={cn(
          "-mx-3 whitespace-pre-wrap rounded-md border-l-2 px-3 py-1.5",
          b.op === "same" && "border-transparent text-foreground/50",
          b.op === "add" && "border-live bg-live/10",
          b.op === "del" && "border-destructive/60 bg-destructive/5 text-muted-foreground line-through decoration-destructive/50",
          b.op === "change" && "border-voice/60 bg-voice/[0.05]",
        )}>
        {b.op === "change"
          ? b.words!.map((w, k) => (
              <span key={k} className={cn(w.op === "add" && "rounded-sm bg-live/25", w.op === "del" && "mr-0.5 rounded-sm bg-destructive/10 text-destructive/80 line-through")}>{w.text}</span>
            ))
          : b.text}
      </div>,
    );
    i++;
  }
  return (
    <div className="flex flex-col gap-1 text-[14px] leading-relaxed">
      <p className="mb-2 text-[12px] text-muted-foreground">
        v{from} to v{to}:{" "}
        {(["change", "add", "del"] as const)
          .map((op) => [op, d.blocks.filter((b) => b.op === op).length] as const)
          .filter(([, n]) => n)
          .map(([op, n]) => `${n} ${op === "change" ? "changed" : op === "add" ? "added" : "removed"}`)
          .join(" · ")}
      </p>
      {out}
    </div>
  );
}

/* ------------------------------------------------------------------ history */

/** The version list (docs and boards): newest first, the current one marked, a pick shows that version. */
export function HistoryList({ a, picked, onPick }: { a: Artifact; picked: number | null; onPick: (v: number | null) => void }) {
  const roster = useRoster();
  const [h, setH] = useState<{ versions: Version[] } | null>(null);
  useEffect(() => {
    doAction("artifact.history", { name: a.id }).then((r) => setH(r as never)).catch(() => setH({ versions: [] }));
  }, [a.id, a.version]);
  if (!h) return <div className="p-4"><CircleNotchIcon className="animate-spin text-muted-foreground" /></div>;
  return (
    <ol className="flex flex-col gap-0.5 p-2">
      {[...h.versions].reverse().map((x) => {
        const current = x.v === a.version;
        const on = picked === x.v || (picked === null && current);
        return (
          <li key={x.v}>
            <button type="button" onClick={() => onPick(current ? null : x.v)} aria-current={on}
              className={cn("w-full rounded-lg px-2.5 py-2 text-left text-[12.5px] hover:bg-muted", on && "bg-muted")}>
              <span className="flex items-center gap-1.5">
                <span className="font-medium tabular-nums text-foreground">v{x.v}</span>
                {x.by && (
                  <>
                    <span className="size-1.5 rounded-full" style={{ backgroundColor: memberOf(roster, x.by).color }} />
                    <span className="text-foreground/85">{memberOf(roster, x.by).name}</span>
                  </>
                )}
                {current && <span className="rounded-full bg-foreground/10 px-1.5 text-[10.5px] text-foreground/70">current</span>}
                <span className="ml-auto shrink-0 text-[11.5px] text-muted-foreground" title={x.at}>{x.at ? fmtClock(x.at) : ""}</span>
              </span>
              {(x.reason || x.size !== undefined) && (
                <span className="mt-0.5 flex gap-2 text-[11.5px] text-muted-foreground">
                  <span className="min-w-0 flex-1 truncate">{x.reason}</span>
                  {x.size !== undefined && <span className="shrink-0">{fmtSize(x.size)}</span>}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** A past version, read-only: rendered, or as a diff against the current one; Restore makes it the next version. */
function PastVersion({ a, v, onBack }: { a: Artifact; v: number; onBack: () => void }) {
  const [mode, setMode] = useState<"diff" | "view">("diff");
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setText(null);
    doAction("artifact.read", { name: a.id, version: v }).then((r) => setText(String(r.content ?? ""))).catch(fail);
  }, [a.id, v]);
  const restore = async () => {
    setBusy(true);
    try {
      const r = await doAction("artifact.restore", { name: a.id, version: v, base_version: a.version });
      const back = ((r.comments as { reattached?: string[] } | undefined)?.reattached || []).length;
      showToast({ text: `Restored v${v} as v${(r.artifact as Artifact).version}${back ? ` · ${back} comment${back === 1 ? "" : "s"} back on the text` : ""}` });
      onBack();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const seg = (m: typeof mode, label: string) => (
    <button type="button" onClick={() => setMode(m)} className={cn("rounded-full px-2.5 py-0.5", mode === m ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>{label}</button>
  );
  return (
    <>
      <div className={cn(MEASURE, "sticky top-0 z-10 -mx-2 mb-4 flex items-center gap-2 rounded-xl border bg-card/95 px-2 py-1.5 text-[12px] backdrop-blur")}>
        <span className="pl-1 font-medium">v{v}</span>
        <span className="text-muted-foreground">read-only</span>
        <span className="flex rounded-full bg-muted p-0.5 text-[11.5px]">{seg("diff", `Changes to v${a.version}`)}{seg("view", "As it was")}</span>
        <span className="ml-auto flex items-center gap-1">
          <button type="button" onClick={onBack} className={QUIET}>Back to current</button>
          <button type="button" onClick={() => void restore()} disabled={busy} className={cn(PRIMARY, "flex items-center gap-1")}><ArrowUUpLeftIcon size={12} />Restore v{v}</button>
        </span>
      </div>
      <div className={MEASURE}>
        {mode === "diff" ? <DiffView name={a.id} from={v} to={a.version} /> : text === null ? <p className="h-4 w-2/3 rounded bg-muted/70" /> : <MarkdownBody text={text} className={BREAKOUT} />}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ editing */

/** The human's draft. An agent write meanwhile never clobbers it: view the diff, take theirs, or keep mine. */
function Editor({ a, base, text, restored, onText, onDone, onDismiss }: {
  a: Artifact; base: number; text: string; restored?: number; onText: (t: string) => void; onDone: () => void; onDismiss: () => void;
}) {
  const roster = useRoster();
  const [saving, setSaving] = useState(false);
  const [diff, setDiff] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const conflict = a.version !== base;
  useLayoutEffect(() => {
    const t = ref.current;
    if (t) (t.style.height = "auto"), (t.style.height = `${t.scrollHeight + 2}px`);
  }, [text]);
  const save = async (on: number) => {
    setSaving(true);
    try {
      await doAction("artifact.write", { name: a.id, content: text, base_version: on, reason: "edited by hand" });
      onDone();
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 409)) fail(e); // a 409 shows as the banner once the new version arrives
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className={cn(MEASURE, "mt-4")}>
      {restored !== undefined && (
        <div role="status" className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border bg-muted/40 px-3 py-2 text-[12.5px]">
          <span className="flex-1">Restored your unsaved edit from {fmtDraftTime(restored)}, based on v{base}.</span>
          <button type="button" onClick={onDone} className={QUIET}>Discard</button>
          <button type="button" onClick={onDismiss} className={QUIET}>OK</button>
        </div>
      )}
      {conflict && (
        <div role="alert" className="mb-3 rounded-xl border border-director/40 bg-director/[0.06] px-3 py-2 text-[12.5px]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="flex-1">
              <span className="font-medium">{a.writer ? memberOf(roster, a.writer).name : "Someone"}</span> wrote v{a.version} while you were editing.
            </span>
            <button type="button" onClick={() => setDiff((x) => !x)} className={QUIET}>{diff ? "Hide diff" : "View diff"}</button>
            <button type="button" onClick={onDone} className={QUIET}>Take theirs</button>
            <button type="button" onClick={() => void save(a.version)} disabled={saving} className={PRIMARY}>Keep mine</button>
          </div>
          {diff && <div className="mt-3 border-t pt-3"><DiffView name={a.id} from={base} to={a.version} /></div>}
        </div>
      )}
      <textarea
        ref={ref} value={text} onChange={(e) => onText(e.target.value)} spellCheck autoFocus aria-label={`Edit ${a.name}`}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "s") (e.preventDefault(), !conflict && void save(base));
        }}
        className="block min-h-[50vh] w-full resize-none rounded-xl border bg-background px-4 py-3 font-mono text-[13px] leading-relaxed text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      <div className="mt-2 flex items-center gap-1 text-[11.5px] text-muted-foreground">
        Markdown · editing v{base} · {navigator.platform.startsWith("Mac") ? "Cmd" : "Ctrl"}+S saves
        <span className="ml-auto flex gap-1">
          <button type="button" onClick={onDone} className={QUIET}>Cancel</button>
          <button type="button" onClick={() => void save(base)} disabled={saving || conflict} className={PRIMARY}>{saving ? "Saving" : "Save"}</button>
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ the doc */

// Unsaved drafts outlive the component (an agent's new artifact or a layout / tab switch remounts the doc) and the
// page (contract v1.2 gaps, 1): kept in memory, and in localStorage per room and doc, so a reload restores them.
type Draft = { base: number; text: string; orig: string; restored?: number };
const drafts = new Map<string, Draft>();
const stored = createDrafts(typeof localStorage !== "undefined" ? localStorage : null);
stored.prune();
const pending = new Map<string, { room: string; id: string; d: Draft }>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;
/** the revision of the stored draft this tab wrote or restored, per doc: clearing removes only that one */
const owned = new Map<string, string>();
function flushDrafts() {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  for (const [key, { room, id, d }] of pending) {
    const rev = stored.save(room, id, d);
    if (rev) owned.set(key, rev);
  }
  pending.clear();
}
if (typeof addEventListener !== "undefined") addEventListener("pagehide", flushDrafts);
function useDraft(id: string, canWrite: boolean) {
  const room = useStore((s) => s.folder || location.host);
  const key = `${room}\n${id}`;
  const [edit, set] = useState<Draft | null>(() => drafts.get(key) ?? null);
  // a draft left by an earlier page load opens again (not in an observer tab: it cannot save)
  useEffect(() => {
    if (drafts.has(key) || !canWrite) return;
    const d = stored.load(room, id);
    if (!d) return;
    const draft = { base: d.base, text: d.text, orig: d.orig, restored: d.at };
    drafts.set(key, draft);
    owned.set(key, d.rev);
    set(draft);
  }, [key, room, id, canWrite]);
  // persist = false: only the banner changed, the stored draft (and its time) stays as it is
  const setEdit = (d: Draft | null, persist = true) => {
    if (d) {
      drafts.set(key, d);
      if (persist && canWrite) { // a tab that lost control keeps its view but no longer stores over the new owner's
        pending.set(key, { room, id, d });
        flushTimer ??= setTimeout(flushDrafts, 400);
      }
    } else {
      drafts.delete(key);
      pending.delete(key);
      stored.clear(room, id, owned.get(key) ?? null);
      owned.delete(key);
    }
    set(d);
  };
  return [edit, setEdit] as const;
}

/** The doc's sections down the left margin when the pane is wide (two headings or more): click to jump, the one
 *  you are reading is marked. Hidden in a narrow pane, one side of a split, or while editing. */
function ContentsRail({ root, scroller, deps }: { root: RefObject<HTMLDivElement | null>; scroller: RefObject<HTMLDivElement | null>; deps: unknown[] }) {
  const [heads, setHeads] = useState<{ text: string; level: number; el: HTMLElement }[]>([]);
  const [on, setOn] = useState(0);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    // the Markdown renders after its chunk loads and while an agent streams: read the headings whenever it changes
    const read = () => {
      const els = [...el.querySelectorAll<HTMLElement>(".artifact-doc h2, .artifact-doc h3")];
      const next = els.map((h) => ({ text: h.textContent?.trim() || "", level: h.tagName === "H3" ? 3 : 2, el: h })).filter((h) => h.text);
      setHeads((cur) => (cur.length === next.length && cur.every((c, i) => c.el === next[i].el && c.text === next[i].text) ? cur : next));
    };
    read();
    const mo = new MutationObserver(read);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    const sc = scroller.current;
    if (!sc || heads.length < 2) return;
    const spy = () => {
      const top = sc.getBoundingClientRect().top + 96;
      let k = 0;
      heads.forEach((h, i) => {
        if (h.el.getBoundingClientRect().top <= top) k = i;
      });
      setOn(k);
    };
    spy();
    sc.addEventListener("scroll", spy, { passive: true });
    return () => sc.removeEventListener("scroll", spy);
  }, [heads, scroller]);
  if (heads.length < 2) return null;
  return (
    <nav aria-label="Contents" data-contents-rail="" className="absolute inset-y-0 left-6 m-fade hidden w-[180px] @min-[1200px]/doc:block">
      <div className="sticky top-6 mt-[calc(var(--doc-size,14.5px)*4.6)] flex max-h-[calc(100vh-200px)] flex-col gap-0.5 overflow-y-auto border-l pl-3 text-[12.5px] leading-snug">
        <span className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">Contents</span>
        {heads.map((h, i) => (
          <button
            key={i}
            type="button"
            onClick={() => h.el.scrollIntoView({ behavior: "smooth", block: "start" })}
            className={cn("-ml-[13px] border-l-2 py-1 pl-3 text-left outline-none transition-colors hover:text-foreground focus-visible:text-foreground", h.level === 3 && "pl-5", i === on ? "border-foreground text-foreground" : "border-transparent text-muted-foreground")}
          >
            <span className="line-clamp-2">{h.text}</span>
          </button>
        ))}
      </div>
    </nav>
  );
}

// B34, 10 Dec: where each doc was scrolled to, so a tab switch (which remounts the view) comes back to the same place
const SCROLL = new Map<string, number>();

export function DocView({ a }: { a: Artifact }) {
  const text = useText(a);
  const canWrite = useStore((s) => s.control !== "other");
  const highlight = useStore((s) => (s.view.stage.tab === a.id ? s.view.stage.highlight : null));
  const body = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [drawer, setDrawer] = useState<"comments" | "history" | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [edit, setEdit] = useDraft(a.id, canWrite);
  const [opening, setOpening] = useState(false);
  // the draft starts from what the server says it is: content and version read together under the artifact's lock
  // (the SSE version can run ahead of the text this view has fetched), so base_version is the version of these bytes
  const startEdit = async () => {
    setOpening(true);
    try {
      const r = await doAction("artifact.read", { name: a.id });
      setPicked(null);
      const content = String(r.content ?? "");
      setEdit({ base: Number(r.version), text: content, orig: hashText(content) });
    } catch (e) {
      fail(e);
    } finally {
      setOpening(false);
    }
  };
  useLayoutEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    const save = () => SCROLL.set(a.id, sc.scrollTop);
    sc.addEventListener("scroll", save, { passive: true });
    return () => sc.removeEventListener("scroll", save);
  }, [a.id]);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || text === null) return;
    restored.current = true;
    const top = SCROLL.get(a.id);
    if (!top || highlight) return; // a highlight scrolls to its own section
    // the Markdown can still be growing (its renderer loads on first use): a few more frames until the place exists
    let n = 0;
    const go = () => {
      const sc = scroller.current;
      if (!sc) return;
      sc.scrollTop = top;
      if (Math.abs(sc.scrollTop - top) > 2 && ++n < 20) requestAnimationFrame(go);
    };
    go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  const [active, setActive] = useState<string | null>(null);
  const [order, setOrder] = useState<string[]>([]);
  const { comments } = useComments(a);
  const open = comments.filter((c) => c.status === "open").length;
  useNow(30_000);
  const toggle = (d: "comments" | "history") => setDrawer((x) => (x === d ? null : d));
  useEffect(() => void (drawer !== "history" && setPicked(null)), [drawer]);
  const past = picked !== null && picked !== a.version && !edit;
  return (
    <div className="flex h-full min-h-0">
      <div className="relative min-w-0 flex-1">
      <div ref={scroller} className="@container/doc size-full overflow-y-auto">
        {/* B33, 10 Dec: the rail is pinned to the stage's left edge (doc-frame), not to the centred page; while it shows,
            the frame pads it off and the page centres in the space that is left (styles.css, .doc-frame) */}
        <div className={cn("doc-frame relative", SCALE)}>
          {!edit && !past && <ContentsRail root={body} scroller={scroller} deps={[text]} />}
        <div data-page="" className="doc-page relative mx-auto max-w-[1400px] px-10 pb-20 pt-9 @min-[1240px]/doc:px-14 @min-[1240px]/doc:pt-12">
          {/* the reading column, measured: the page's first child is what lib/motion.ts reads the reader's line and the
              resize from (it was the head line before B123 moved it into the pill) */}
          <div aria-hidden data-measure="" className={cn(MEASURE, "h-0")} />
          {edit ? (
            <Editor a={a} base={edit.base} text={edit.text} restored={edit.restored} onText={(t) => setEdit({ ...edit, text: t })} onDone={() => setEdit(null)} onDismiss={() => setEdit({ ...edit, restored: undefined }, false)} />
          ) : past ? (
            <PastVersion a={a} v={picked} onBack={() => setPicked(null)} />
          ) : (
            <div className="relative">
              <div ref={body} className="relative">
                <HighlightBox root={body} highlight={highlight} deps={[text]} />
                {text === null ? <DocLoading /> : <MarkdownBody text={text} streaming={a.writing} className={BREAKOUT}
                  onTask={canWrite && !a.writing ? (i) => {
                    const next = toggleTask(text, i);
                    if (next !== null) void doAction("artifact.write", { name: a.id, content: next, base_version: a.version, reason: "ticked a box" }).catch((e) => { if (!(e instanceof HttpError && e.status === 409)) fail(e); });
                  } : undefined} />}
                {a.writing && <span className="ml-0.5 inline-block h-4 w-[2px] translate-y-[3px] animate-pulse bg-director" />}
              </div>
              {text !== null && (
                <CommentLayer root={body} a={a} comments={comments} active={active} canWrite={canWrite} deps={[text, drawer]}
                  onOrder={(ids) => setOrder((o) => (o.join() === ids.join() ? o : ids))}
                  onActivate={(id, list) => (setActive(id), list && setDrawer("comments"))} />
              )}
            </div>
          )}
        </div>
        </div>
      </div>
      <StageDock>
        <VersionChip a={a} on={drawer === "history"} onClick={() => toggle("history")} />
        <DockSep />
        <button type="button" className={DOCK_BTN} onClick={() => toggle("comments")} aria-pressed={drawer === "comments"} aria-label={open ? `Comments (${open} open)` : "Comments"} title="Comments">
          <ChatCircleTextIcon size={15} />
          {open > 0 && <span className="tabular-nums">{open}</span>}
        </button>
        {canWrite && !edit && text !== null && (
          <button type="button" className={DOCK_BTN} onClick={() => void (!opening && !a.writing && startEdit())} disabled={!!a.writing} aria-label="Edit" title={a.writing ? "Edit (once it is written)" : "Edit"}>
            {opening ? <CircleNotchIcon size={15} className="animate-spin" /> : <PencilSimpleIcon size={15} />}
          </button>
        )}
      </StageDock>
      </div>
      {drawer && (
        <aside aria-label={drawer === "comments" ? "Comments" : "Version history"} className="flex w-[300px] shrink-0 flex-col border-l bg-card">
          <div className="flex h-11 shrink-0 items-center gap-1 border-b px-2 text-[12.5px]">
            {(["comments", "history"] as const).map((d) => (
              <button key={d} type="button" onClick={() => setDrawer(d)} className={cn("rounded-lg px-2.5 py-1", drawer === d ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}>
                {d === "comments" ? `Comments${open ? ` ${open}` : ""}` : "History"}
              </button>
            ))}
            <button type="button" aria-label="Close" onClick={() => setDrawer(null)} className={cn(ICON_BTN, "ml-auto size-7")}><XIcon size={13} /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {drawer === "comments" ? (
              <CommentList comments={comments} order={order} active={active} onActivate={setActive} canWrite={canWrite} />
            ) : (
              <HistoryList a={a} picked={picked} onPick={setPicked} />
            )}
          </div>
        </aside>
      )}
    </div>
  );
}

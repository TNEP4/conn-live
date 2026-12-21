// Highlights and comments on a rendered doc (contract: "Docs you can work in"). Anchors are quotes of the rendered
// text, located by letters and digits only, so they survive markup and rewrites elsewhere. Marks are drawn with the
// CSS Custom Highlight API (no DOM surgery inside the Markdown renderer); the margin carries one bubble per comment.
import { ChatCircleTextIcon, CheckIcon, HighlighterCircleIcon, SparkleIcon, ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { doAction } from "@/lib/api";
import { memberOf, useRoster } from "@/lib/roster";
import { useStore } from "@/lib/store";
import { showToast } from "@/lib/toast";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Avatar } from "./primitives";

/** on a page (B99) a comment can sit on a whole part: part is its name, quote is then empty */
export type Anchor = { quote: string; prefix?: string; suffix?: string; version?: number; part?: string; kind?: string; label?: string };
export type DocComment = {
  id: string; name: string; kind: "highlight" | "comment"; anchor: Anchor; by: string; text: string; to?: string;
  status: "open" | "resolved"; at: string; replies: { by: string; text: string; at: string }[]; outdated?: boolean;
  /** contract v1.2 gaps 4: the last version its quote was found in, the first it was missing from, and a restore that brought it back */
  seen_in?: number; outdated_since?: number; back_in?: number;
  /** on a page: where it is in the current version (exact, close = reworded, part = the words went, gone) */
  spot?: { how: "exact" | "close" | "part" | "gone"; part?: string; quote?: string; prefix?: string; suffix?: string };
};
/** the parts of a page, in the words a reader uses */
export const KIND_LABEL: Record<string, string> = { section: "Section", card: "Card", image: "Image", video: "Video", chart: "Chart", table: "Table", row: "Row", cell: "Cell", code: "Code", lines: "Lines", note: "Note", fold: "Detail", step: "Step", number: "Number", numbers: "Numbers", title: "Title", controls: "Controls", heading: "Heading", text: "Text", item: "Item", bar: "Bar", part: "Part" };

/* ------------------------------------------------------------------ anchoring */

const KEY = /[\p{L}\p{N}]/u;
const keyOf = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
type TextIndex = { key: string; at: { node: Text; off: number }[] };

function indexText(root: HTMLElement): TextIndex {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let key = "";
  const at: TextIndex["at"] = [];
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
    const t = n.data;
    for (let i = 0; i < t.length; i++) {
      if (!KEY.test(t[i])) continue;
      const l = t[i].toLowerCase();
      key += l;
      for (let k = 0; k < l.length; k++) at.push({ node: n, off: i });
    }
  }
  return { key, at };
}

/** the server's locate(): the occurrence whose surroundings best match prefix/suffix, or -1 */
function locate(t: string, a: Anchor) {
  const q = keyOf(a.quote), p = keyOf(a.prefix || ""), s = keyOf(a.suffix || "");
  if (!q) return -1;
  let best = -1, score = -1;
  for (let i = t.indexOf(q); i >= 0; i = t.indexOf(q, i + 1)) {
    let x = 0;
    while (x < p.length && t[i - 1 - x] === p[p.length - 1 - x]) x++;
    let y = 0;
    while (y < s.length && t[i + q.length + y] === s[y]) y++;
    if (x + y > score) (score = x + y), (best = i);
  }
  return best;
}

function rangeFor(ix: TextIndex, a: Anchor): Range | null {
  const i = locate(ix.key, a);
  if (i < 0) return null;
  const s = ix.at[i], e = ix.at[i + keyOf(a.quote).length - 1];
  const r = document.createRange();
  r.setStart(s.node, s.off);
  r.setEnd(e.node, e.off + 1);
  return r;
}

/** the anchor of a selection inside root: the quote plus up to 32 characters either side */
function anchorOf(root: HTMLElement, r: Range, version: number): Anchor | null {
  const quote = r.toString().replace(/\s+/g, " ").trim();
  if (quote.length < 2 || !root.contains(r.commonAncestorContainer)) return null;
  const before = document.createRange();
  before.setStart(root, 0);
  before.setEnd(r.startContainer, r.startOffset);
  const after = document.createRange();
  after.setStart(r.endContainer, r.endOffset);
  after.setEnd(root, root.childNodes.length);
  const squash = (s: string) => s.replace(/\s+/g, " ");
  return { quote, prefix: squash(before.toString()).slice(-32), suffix: squash(after.toString()).slice(0, 32), version };
}

const HL = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
function paint(name: string, ranges: Range[]) {
  if (!HL) return;
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
  else CSS.highlights.delete(name);
}

/* ------------------------------------------------------------------ data */

export function useComments(a: Artifact) {
  const [comments, setComments] = useState<DocComment[]>([]);
  const rev = useStore((s) => s.commentsRev[a.id] || 0);
  const reload = useCallback(() => {
    doAction("comment.list", { name: a.id, all: true })
      .then((r) => setComments((r.comments as DocComment[]) || []))
      .catch(() => {});
  }, [a.id]);
  useEffect(reload, [reload, rev, a.version]);
  return { comments, reload };
}

const fail = (e: unknown) => showToast({ text: `Could not save: ${(e as Error).message.replace(/^\d+ [^:]*: /, "")}`, tone: "error" });

/* ------------------------------------------------------------------ the box over a selection (docs and pages) */

export type BoxMode = "menu" | "comment" | "ask";
/** Highlight, Comment or Ask, then the words: over a selection in a doc, or a part of a page. */
export function CommentBox({ mode, onMode, about, director, onSubmit, onClose, style, head, tail }: {
  mode: BoxMode; onMode: (m: BoxMode) => void; about: string; director?: { id: string; name: string }; onSubmit: (kind: "highlight" | "comment" | "ask", text: string) => void; onClose: () => void;
  style: CSSProperties; head?: ReactNode; tail?: ReactNode;
}) {
  const [draft, setDraft] = useState("");
  useEffect(() => void (mode === "menu" && setDraft("")), [mode, about]);
  const kind = mode === "ask" ? "ask" : "comment";
  const btn = "flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12.5px] text-foreground/85 hover:bg-muted";
  return (
    <div
      data-doc-popover role="dialog" aria-label="Comment on the selection"
      className="absolute z-20 -translate-x-1/2 rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg animate-in fade-in-0 zoom-in-95"
      style={style} onMouseDown={(e) => mode === "menu" && e.preventDefault()}>
      {mode === "menu" ? (
        <>
          {head}
          <div className="flex items-center gap-0.5">
            <button type="button" className={btn} onClick={() => onSubmit("highlight", "")}><HighlighterCircleIcon size={15} />Highlight</button>
            <button type="button" className={btn} onClick={() => onMode("comment")}><ChatCircleTextIcon size={15} />Comment</button>
            {director && <button type="button" className={btn} onClick={() => onMode("ask")}><SparkleIcon size={15} className="text-director" />Ask {director.name}</button>}
            {tail}
          </div>
        </>
      ) : (
        <form className="flex w-[300px] flex-col gap-1.5 p-1" onSubmit={(e) => (e.preventDefault(), draft.trim() && onSubmit(kind, draft.trim()))}>
          <p className="line-clamp-2 border-l-2 pl-2 text-[12px] italic text-muted-foreground">{about}</p>
          <textarea
            autoFocus rows={3} value={draft} onChange={(e) => setDraft(e.target.value)}
            placeholder={kind === "ask" ? `What should ${director?.name} do here?` : "Add a comment"}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), draft.trim() && onSubmit(kind, draft.trim())); if (e.key === "Escape") onClose(); }}
            className="resize-none rounded-lg border bg-background px-2 py-1.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          <div className="flex justify-end gap-1">
            <button type="button" onClick={onClose} className="rounded-full px-3 py-1 text-[12px] text-muted-foreground hover:bg-muted">Cancel</button>
            <button type="submit" disabled={!draft.trim()} className="rounded-full bg-foreground px-3 py-1 text-[12px] font-medium text-background disabled:opacity-40">{kind === "ask" ? "Ask" : "Comment"}</button>
          </div>
        </form>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ in the doc */

type Popover = { top: number; below: number; left: number; anchor: Anchor; mode: BoxMode };

/**
 * Marks the doc's open comments, puts a bubble in the margin for each, and offers Highlight / Comment / Ask on a
 * selection. `root` is the rendered body; its parent is the positioning box.
 */
export function CommentLayer({ root, a, comments, active, onActivate, onOrder, canWrite, deps }: {
  root: RefObject<HTMLDivElement | null>; a: Artifact; comments: DocComment[]; active: string | null;
  onActivate: (id: string | null, openList?: boolean) => void; onOrder: (ids: string[]) => void; canWrite: boolean; deps: unknown[];
}) {
  const roster = useRoster();
  const director = roster.find((m) => m.mode === "director") ?? roster.find((m) => m.kind === "agent");
  const [marks, setMarks] = useState<{ c: DocComment; top: number; range: Range }[]>([]);
  const [wide, setWide] = useState(true); // room for the margin bubbles beside the 680px measure
  const [pop, setPop] = useState<Popover | null>(null);
  const [tick, setTick] = useState(0);
  const pending = useRef<Range | null>(null);

  // the renderer loads lazily and diagrams resize: re-measure when the content changes
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const bump = () => (clearTimeout(t), (t = setTimeout(() => setTick((n) => n + 1), 80)));
    const mo = new MutationObserver(bump);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    const ro = new ResizeObserver(bump);
    ro.observe(el);
    return () => (clearTimeout(t), mo.disconnect(), ro.disconnect());
  }, [root]);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ix = indexText(el);
    const base = el.getBoundingClientRect().top;
    const found = comments
      .filter((c) => c.status === "open")
      .map((c) => ({ c, range: rangeFor(ix, c.anchor) }))
      .filter((x): x is { c: DocComment; range: Range } => !!x.range)
      .map((x) => ({ ...x, top: x.range.getBoundingClientRect().top - base }));
    paint("fl-highlight", found.filter((x) => x.c.kind === "highlight").map((x) => x.range));
    paint("fl-comment", found.filter((x) => x.c.kind === "comment").map((x) => x.range));
    paint("fl-active", found.filter((x) => x.c.id === active).map((x) => x.range));
    setMarks(found.sort((x, y) => x.top - y.top));
    onOrder(found.map((x) => x.c.id));
    setWide((el.parentElement?.clientWidth || 0) >= 680 + 2 * 48);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comments, active, tick, ...deps]);
  // the active comment scrolls into view (from the list or a bubble)
  useEffect(() => {
    const m = marks.find((x) => x.c.id === active);
    m?.range.startContainer.parentElement?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  useEffect(() => () => ["fl-highlight", "fl-comment", "fl-active", "fl-pending"].forEach((n) => paint(n, [])), []);

  // a selection inside the doc opens the popover above it
  useEffect(() => {
    const el = root.current;
    if (!el || !canWrite) return;
    const onUp = () =>
      setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.rangeCount) return;
        const r = sel.getRangeAt(0);
        const anchor = anchorOf(el, r, a.version);
        const box = el.parentElement?.getBoundingClientRect();
        if (!anchor || !box) return;
        const rect = r.getBoundingClientRect();
        pending.current = r.cloneRange();
        setPop({ top: rect.top - box.top - 44, below: rect.bottom - box.top + 8, left: Math.min(Math.max(rect.left + rect.width / 2 - box.left, 120), box.width - 120), anchor, mode: "menu" });
      });
    // clicking marked text opens its comment
    const onClick = (e: MouseEvent) => {
      if (!window.getSelection()?.isCollapsed) return;
      const hit = marks.find((m) => [...m.range.getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
      if (hit) onActivate(hit.c.id, true);
    };
    el.addEventListener("mouseup", onUp);
    el.addEventListener("click", onClick);
    return () => (el.removeEventListener("mouseup", onUp), el.removeEventListener("click", onClick));
  }, [root, canWrite, a.version, marks, onActivate]);

  // a click elsewhere closes the menu (not a half-written comment)
  useEffect(() => {
    if (!pop || pop.mode !== "menu") return;
    const close = (e: MouseEvent) => !(e.target as HTMLElement).closest("[data-doc-popover]") && window.getSelection()?.isCollapsed !== false && setPop(null);
    const onSel = () => window.getSelection()?.isCollapsed && setPop((p) => (p?.mode === "menu" ? null : p));
    document.addEventListener("mousedown", close);
    document.addEventListener("selectionchange", onSel);
    return () => (document.removeEventListener("mousedown", close), document.removeEventListener("selectionchange", onSel));
  }, [pop]);
  useEffect(() => paint("fl-pending", pop && pop.mode !== "menu" && pending.current ? [pending.current] : []), [pop]);

  const submit = async (kind: "highlight" | "comment" | "ask", text = "") => {
    if (!pop) return;
    try {
      await doAction("comment.add", { name: a.id, ...pop.anchor, kind: kind === "highlight" ? "highlight" : "comment", ...(text ? { text } : {}), ...(kind === "ask" && director ? { to: director.id } : {}) });
      window.getSelection()?.removeAllRanges();
      setPop(null);
    } catch (e) {
      fail(e);
    }
  };

  return (
    <>
      {/* margin bubbles, one per located comment (highlights get a dot). Narrow (B71): in the page's own padding, never on the words */}
      <div aria-label="Comments in the margin" className={cn("pointer-events-none absolute inset-y-0 w-8", wide ? "left-[calc(50%+352px)]" : "-right-9")}>
        {marks.map(({ c, top }) => (
          <button
            key={c.id} type="button" onClick={() => onActivate(c.id, true)} title={c.kind === "highlight" ? "Highlight" : c.text}
            aria-label={`${c.kind === "highlight" ? "Highlight" : "Comment"} by ${memberOf(roster, c.by).name}`}
            className={cn("group pointer-events-auto absolute rounded-full shadow-sm ring-2 ring-transparent transition hover:scale-110", active === c.id && "ring-director")}
            style={{ top }}>
            {/* the author's avatar marks the passage (9 Dec test): who said it, at a glance; hover shows what */}
            <Avatar who={c.by} size={22} />
            {c.text && (
              <span className="pointer-events-none absolute right-full top-1/2 z-30 mr-2 hidden w-64 -translate-y-1/2 rounded-xl border bg-popover p-2.5 text-left text-[12.5px] leading-snug text-popover-foreground shadow-lg group-hover:block">
                <span className="mb-1 block font-medium">{memberOf(roster, c.by).name}</span>
                <span className="line-clamp-6 block text-foreground/85">{c.text}</span>
              </span>
            )}
          </button>
        ))}
      </div>
      {pop && (
        <CommentBox mode={pop.mode} onMode={(mode) => setPop({ ...pop, mode })} about={pop.anchor.quote} director={director} onSubmit={submit} onClose={() => setPop(null)}
          style={{ top: pop.mode === "menu" ? pop.top : pop.below, left: pop.left }} />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ the list (drawer) */

const ago = (iso: string) => {
  const s = (Date.now() - +new Date(iso)) / 1000;
  return isNaN(s) ? "" : s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(iso).toLocaleDateString();
};
export { ago };

function CommentCard({ c, active, onActivate, canWrite }: { c: DocComment; active: boolean; onActivate: (id: string | null) => void; canWrite: boolean }) {
  const roster = useRoster();
  const [reply, setReply] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => void (active && ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })), [active]);
  const act = (name: string, args: Record<string, unknown>) => doAction(name, { id: c.id, name: c.name, ...args }).catch(fail);
  const who = memberOf(roster, c.by);
  return (
    <div
      ref={ref} onClick={() => onActivate(active ? null : c.id)}
      className={cn("cursor-pointer rounded-xl border bg-card p-3 text-[13px] transition-colors", active ? "border-director/60 shadow-sm" : "hover:border-foreground/20", c.status === "resolved" && "opacity-60")}>
      <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
        <Avatar who={c.by} size={20} />
        <span className="font-medium text-foreground">{who.name}</span>
        {c.to && <span className="flex items-center gap-1 text-director"><SparkleIcon size={11} />asked {memberOf(roster, c.to).name}</span>}
        {c.kind === "highlight" && <span>highlighted</span>}
        <span className="ml-auto shrink-0">{ago(c.at)}</span>
      </div>
      <p className={cn("mt-1.5 line-clamp-3 border-l-2 pl-2 text-[12.5px] italic text-muted-foreground", c.outdated && "line-through decoration-muted-foreground/50")}>{c.anchor.quote || `${KIND_LABEL[c.anchor.kind ?? "part"] ?? "Part"}: ${c.anchor.label || c.anchor.part}`}</p>
      {!c.outdated && c.spot?.how === "close" && <p className="mt-1 text-[11.5px] text-muted-foreground">Now reads: {c.spot.quote}</p>}
      {!c.outdated && c.spot?.how === "part" && <p className="mt-1 text-[11.5px] text-muted-foreground">Those words are gone; the comment stays on this part.</p>}
      {c.outdated && c.status === "open" && (
        <p className="mt-1 text-[11.5px] text-muted-foreground">
          {c.outdated_since ? `Outdated: this passage changed in v${c.outdated_since}.` : `Outdated: this passage changed since v${c.anchor.version}.`}
        </p>
      )}
      {c.text && <p className="mt-1.5 whitespace-pre-wrap text-foreground/90">{c.text}</p>}
      {c.replies.map((r, i) => (
        <p key={i} className="mt-1.5 flex gap-1.5 whitespace-pre-wrap text-foreground/85">
          <span className="shrink-0 font-medium">{memberOf(roster, r.by).name}</span>
          {r.text}
        </p>
      ))}
      {canWrite && (
        <div className="mt-2 flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {reply === null ? (
            <>
              {c.status === "open" && c.kind === "comment" && <button type="button" onClick={() => setReply("")} className="rounded-full px-2 py-0.5 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground">Reply</button>}
              <button type="button" onClick={() => void act("comment.resolve", { status: c.status === "open" ? "resolved" : "open" })}
                className="ml-auto flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground">
                {c.status === "open" ? <><CheckIcon size={12} />{c.kind === "highlight" ? "Remove" : "Resolve"}</> : <><ArrowCounterClockwiseIcon size={12} />Reopen</>}
              </button>
            </>
          ) : (
            <form className="flex w-full gap-1" onSubmit={(e) => (e.preventDefault(), reply.trim() && act("comment.reply", { text: reply.trim() }).then(() => setReply(null)))}>
              <input autoFocus value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setReply(null)} placeholder="Reply"
                className="min-w-0 flex-1 rounded-lg border bg-background px-2 py-1 text-[12.5px] outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              <button type="submit" disabled={!reply.trim()} className="rounded-full bg-foreground px-3 text-[12px] font-medium text-background disabled:opacity-40">Send</button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

/** Open comments in doc order (outdated last), then the resolved ones on demand. */
export function CommentList({ comments, order, active, onActivate, canWrite, empty = "No comments yet. Select text in the doc to highlight, comment or ask." }: {
  comments: DocComment[]; order: string[]; active: string | null; onActivate: (id: string | null) => void; canWrite: boolean; empty?: string;
}) {
  const [showResolved, setShowResolved] = useState(false);
  const pos = (c: DocComment) => (order.includes(c.id) ? order.indexOf(c.id) : 1e6);
  const open = comments.filter((c) => c.status === "open").sort((x, y) => pos(x) - pos(y));
  const resolved = comments.filter((c) => c.status === "resolved");
  return (
    <div className="flex flex-col gap-2 p-3">
      {!open.length && <p className="px-1 py-6 text-center text-[12.5px] text-muted-foreground">{empty}</p>}
      {open.map((c) => <CommentCard key={c.id} c={c} active={active === c.id} onActivate={onActivate} canWrite={canWrite} />)}
      {resolved.length > 0 && (
        <button type="button" onClick={() => setShowResolved((v) => !v)} className="mt-1 self-start rounded-full px-2 py-0.5 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground">
          {showResolved ? "Hide" : "Show"} resolved ({resolved.length})
        </button>
      )}
      {showResolved && resolved.map((c) => <CommentCard key={c.id} c={c} active={active === c.id} onActivate={onActivate} canWrite={canWrite} />)}
    </div>
  );
}

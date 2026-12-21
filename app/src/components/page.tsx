// A page on the stage (B99): an .html artifact in a frame that can reach nothing (no token, no network, no origin).
// The frame draws and reports; everything that counts happens here: the comment box, the links, the human's zoom and
// text size, the controls (each a request to the server). An agent points at a part by its name through the view state
// (stage.highlight, stage.zoom, stage.text), and the human's own scroll or click ends its move at once.
import { ArrowsInIcon, ArrowSquareOutIcon, ArrowUUpLeftIcon, ChatCircleTextIcon, MagnifyingGlassPlusIcon, TextAaIcon, XIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { doAction, withVersion } from "@/lib/api";
import { isImageName } from "@/lib/artifact-kind";
import { linkKind, openInConn, promptLink } from "@/lib/links";
import { watchFrameInput } from "@/lib/frame-input";
import { draftOf, endDraft, hearPage, plainColor } from "@/lib/pages";
import { memberOf, useRoster } from "@/lib/roster";
import { getState, useStore } from "@/lib/store";
import { showToast } from "@/lib/toast";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { humanView } from "@/lib/view";
import { HistoryList } from "./doc";
import { CommentBox, CommentList, KIND_LABEL, useComments, type BoxMode } from "./doc-comments";
import { ICON_BTN } from "./primitives";
import { DOCK_BTN, DockSep, StageDock, VersionChip } from "./stage-dock";

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type Link = { part: string; kind: string };
/** what the human picked: a part (and what it is in), or words */
type Picked = { chain: Link[]; quote?: string; prefix?: string; suffix?: string; rect: Rect; mode: BoxMode };
/** media: the room's pictures and clips this version declares, the only ones its frame is ever given */
type Drawn = { version: number; app: boolean; html: string; media: string[]; state: Record<string, string | number>; labels: Record<string, string> };

const fail = (e: unknown) => showToast({ text: (e as Error).message.replace(/^\d+ [^:]*: /, ""), tone: "error" });
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** what a frame sends is data from outside: each field is read as what it should be, or not at all */
const rectFrom = (r: any): Rect => ({ left: num(r?.left), top: num(r?.top), right: num(r?.right), bottom: num(r?.bottom), width: num(r?.width), height: num(r?.height) });
const chainFrom = (c: unknown): Link[] => (Array.isArray(c) ? c : []).slice(0, 8).filter((x) => x && typeof x.part === "string").map((x) => ({ part: x.part.slice(0, 200), kind: String(x.kind ?? "part").slice(0, 20) }));
/** the pictures a page still being written declares (it has no script, and no version to ask the server about) */
const mediaIn = (html: string) => [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("img[src],video[src],video[poster],source[src]")].flatMap((n) => [n.getAttribute("src"), n.getAttribute("poster")]).filter((x): x is string => !!x).map(bare);
const bare = (src: string) => src.replace(/^(\.\/|\/?artifacts\/)/, "");
const VIDEO = /\.(mp4|webm|mov)$/i;

export function PageView({ a }: { a: Artifact }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const roster = useRoster();
  const dark = useStore((s) => s.dark);
  const canWrite = useStore((s) => s.control !== "other");
  const stage = useStore((s) => s.view.stage);
  const aim = useStore((s) => s.aim);
  const here = stage.tab === a.id;
  const zoom = here ? stage.zoom || null : null;
  const size = stage.text || 1;
  const [page, setPage] = useState<Drawn | null>(null);
  const [old, setOld] = useState<Drawn | null>(null);
  const [ready, setReady] = useState(false);
  const [nonce, setNonce] = useState(0);
  const [paused, setPaused] = useState(false);
  const loads = useRef(0);
  const [drawer, setDrawer] = useState<"comments" | "history" | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [pick, setPick] = useState<Picked | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [order, setOrder] = useState<string[]>([]);
  const { comments } = useComments(a);
  const director = roster.find((m) => m.mode === "director") ?? roster.find((m) => m.kind === "agent");
  const shown = version !== null ? old : page;
  const app = !!shown?.app;
  const send = useCallback((t: string, m: Record<string, unknown> = {}) => frame.current?.contentWindow?.postMessage({ t, ...m }, "*"), []);

  /** the controls as they stand now: what the page came with, and every change heard since */
  const values = useRef<Record<string, string | number>>({});
  /* ------------------------------------------------ the page: as it is written, then each version (a patch, no reload) */
  useEffect(() => {
    if (a.writing && !a.version) return;
    let alive = true;
    doAction("artifact.page", { name: a.id }).then((r) => {
      if (!alive || r.writing) return;
      endDraft(a.id);
      values.current = (r as unknown as Drawn).state;
      setPage(r as unknown as Drawn);
    }).catch((e) => alive && !a.writing && fail(e));
    return () => void (alive = false);
  }, [a.id, a.version, a.writing]);
  useEffect(() => {
    setOld(null);
    if (version === null) return;
    let alive = true;
    doAction("artifact.page", { name: a.id, version }).then((r) => alive && setOld(r as unknown as Drawn)).catch(fail);
    return () => void (alive = false);
  }, [a.id, version]);
  useEffect(() => void (drawer !== "history" && setVersion(null)), [drawer]);
  // a page with its own script comes in a cage (/page/ serves it so); one without is drawn in the room's own empty frame
  const src = app ? `${withVersion(`/page/${encodeURIComponent(a.id)}`, shown!.version)}&n=${nonce}` : `/page-frame?n=${nonce}`;
  const srcNow = useRef(src);
  srcNow.current = src;
  useEffect(() => {
    setReady(false);
    loads.current = 0;
  }, [src, paused]);
  const first = useRef(true);
  useEffect(() => {
    if (!ready || app) return;
    let raf = 0;
    const draft = (text: string) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => (send("page", { html: text, streaming: true, ...(first.current ? { paint: "first" } : {}) }), (first.current = false)));
    };
    const d = draftOf(a.id);
    if (a.writing && d) draft(d.text);
    else if (shown) send("page", { html: shown.html, state: version === null ? values.current : shown.state, paint: "whole" });
    return () => cancelAnimationFrame(raf);
  }, [ready, app, shown, a.id, a.writing, send]); // eslint-disable-line react-hooks/exhaustive-deps
  // a page with its own script starts from what its author wrote: it is given the values it was left with (no press is repeated)
  useEffect(() => void (ready && app && version === null && Object.keys(values.current).length && send("state", { state: values.current })), [ready, app, version, send]);
  useEffect(() => {
    let raf = 0;
    return hearPage(a.id, {
      draft: (d) => {
        if (!ready) return;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => (send("page", { html: d.text, streaming: true, ...(first.current ? { paint: "first" } : {}) }), (first.current = false)));
      },
      state: (s) => {
        values.current = { ...values.current, ...Object.fromEntries(Object.entries(s.state).filter(([, v]) => v !== "pressed")) };
        if (!ready || version !== null) return;
        const m = s.by ? memberOf(getRoster.current, s.by) : null;
        send("state", { state: s.state, control: s.control, by: m && m.kind !== "human" ? { name: m.name, color: plainColor(m.color) } : null });
      },
    });
  }, [ready, a.id, version, send]);
  const getRoster = useRef(roster);
  getRoster.current = roster;

  /* ------------------------------------------------ what the frame is told */
  useEffect(() => void (ready && send("theme", { dark })), [ready, dark, send]);
  useEffect(() => void (ready && send("can", { pick: canWrite && version === null && !a.writing })), [ready, canWrite, version, a.writing, send]);
  useEffect(() => {
    if (!ready || (!shown && !a.writing)) return;
    const m = aim.by ? memberOf(getRoster.current, aim.by) : null;
    const t = setTimeout(() => send("look", { highlight: here ? stage.highlight : null, zoom, text: size, again: aim.n, by: m && m.kind !== "human" ? { name: m.name, color: plainColor(m.color) } : null }), 30);
    return () => clearTimeout(t);
  }, [ready, here, stage.highlight, zoom, size, aim, send, !!shown]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!ready) return;
    const items = version !== null ? [] : comments.filter((c) => c.status === "open" && c.spot?.how !== "gone").map((c) => {
      const m = memberOf(getRoster.current, c.by);
      return { id: c.id, part: c.spot?.part ?? c.anchor.part ?? null, quote: c.spot ? c.spot.quote || "" : c.anchor.quote, prefix: c.spot?.prefix || "", suffix: c.spot?.suffix || "", kind: c.kind, text: c.text, who: { name: m.name, color: m.kind === "human" ? "#3f3f46" : plainColor(m.color), initial: (m.name.trim()[0] || "?").toUpperCase() } };
    });
    send("marks", { items, active, follow: true });
  }, [ready, comments, active, version, dark, send]);

  /* ------------------------------------------------ what the frame says: never believed further than a click */
  // A page without a script has only the room's code in its frame. A page with its own can send anything, so what it says
  // never counts as his: his 20 seconds start from what the room itself observes (lib/frame-input.ts), whatever the page
  // sends or keeps to itself (Codex review, 4). A fresh click or key of his in the tab only lets it open the room's own
  // boxes (a comment, a link's question), where he decides.
  const touched = useCallback(() => document.activeElement === frame.current && !!navigator.userActivation?.isActive, []);
  const labels = useMemo(() => shown?.labels ?? {}, [shown]);
  const given = useRef(new Set<string>());
  const told = useRef<{ t?: ReturnType<typeof setTimeout>; at: number; state?: Record<string, unknown> }>({ at: 0 });
  useEffect(() => void (given.current = new Set()), [src]);
  useEffect(() => {
    const here = src;
    const on = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow || e.data?.conn !== 1) return;
      const m = e.data as { t: string; [k: string]: any };
      const focused = document.activeElement === frame.current;
      const his = app ? touched() : true;
      if (m.t === "ready") return setReady(true);
      if (m.t === "need") return void give(String(m.src));
      if (m.t === "order") return setOrder((o) => { const ids = (Array.isArray(m.ids) ? m.ids : []).filter((x: unknown): x is string => typeof x === "string").slice(0, 500); return o.join() === ids.join() ? o : ids; });
      if (m.t === "state") return app && canWrite && version === null ? says(m.state && typeof m.state === "object" ? m.state : {}) : undefined;
      if (m.t === "drawn") return void (!app && performance.mark(`page-${String(m.paint)}`, { detail: a.id }));
      if (!his) return;
      if (m.t === "pick" && canWrite) { const chain = chainFrom(m.chain); if (chain.length) setPick({ chain, rect: rectFrom(m.rect), mode: "menu" }); }
      else if (m.t === "select" && canWrite) setPick({ chain: typeof m.part === "string" ? [{ part: m.part.slice(0, 200), kind: "text" }] : [], quote: String(m.quote ?? "").slice(0, 1900), prefix: String(m.prefix ?? "").slice(0, 64), suffix: String(m.suffix ?? "").slice(0, 64), rect: rectFrom(m.rect), mode: "menu" });
      else if (m.t === "clear") setPick((p) => (p?.mode === "menu" ? null : p));
      else if (m.t === "mark") (setActive(String(m.id)), setDrawer("comments"));
      else if (m.t === "moved") (canWrite && !app && void doAction("view.moved", { how: String(m.how).slice(0, 40) }).catch(() => {}), setPick((p) => (p?.mode === "menu" && m.how === "scrolled" ? null : p)));
      else if (m.t === "zoom-out" && focused) zoomOut();
      else if (m.t === "use" && !app && canWrite && version === null) void doAction("artifact.use", { name: a.id, control: String(m.control), ...(m.value !== undefined ? { value: String(m.value) } : {}) }).catch(fail);
      else if (m.t === "key" && focused && !app) document.body.dispatchEvent(new KeyboardEvent("keydown", { key: String(m.key), metaKey: !!m.mod, bubbles: true }));
      else if (m.t === "open" && focused) follow(String(m.href), String(m.text ?? ""));
    };
    // what a scripted page shows, at most once a second, kept as the page's word
    const says = (state: Record<string, unknown>) => {
      const w = told.current;
      w.state = state;
      w.t ??= setTimeout(() => {
        const st = w.state;
        Object.assign(w, { t: undefined, at: Date.now(), state: undefined });
        void doAction("artifact.report", { name: a.id, state: st }).catch(() => {});
      }, Math.max(0, w.at + 1000 - Date.now()));
    };
    // A picture is a file of this room, by name: the app hands over its bytes, so the frame never asks the network. Only
    // what this version declares in its markup, once each, and only to the page that asked (Codex review, 3).
    const give = async (name: string) => {
      const file = bare(name), win = frame.current?.contentWindow, turn = loads.current;
      const allowed = shown ? shown.media : mediaIn(draftOf(a.id)?.text ?? "");
      if (!allowed.includes(file) || !(isImageName(file) || /\.svg$/i.test(file) || VIDEO.test(file)) || /[\\/]/.test(file) || (app && given.current.has(file))) return;
      given.current.add(file);
      const r = await fetch(`/artifacts/${encodeURIComponent(file)}`).catch(() => null);
      const blob = r?.ok ? (VIDEO.test(file) ? new Blob([await r.arrayBuffer()], { type: "video/mp4" }) : await r.blob()) : null;
      if (blob && win && frame.current?.contentWindow === win && srcNow.current === here && loads.current === turn) send("file", { src: name, blob });
    };
    const follow = (href: string, text: string) => {
      const art = getState().artifacts.find((x) => x.id === href.replace(/^(\.\/|\/?artifacts\/)/, ""));
      if (art && !app) return void openInConn(`/artifacts/${encodeURIComponent(art.id)}`);
      if (!/^https?:\/\//i.test(href)) return;
      if (linkKind(href) !== "local" || app) promptLink(href, text && text !== href ? text : undefined);
      else void openInConn(href, text || undefined);
    };
    addEventListener("message", on);
    return () => removeEventListener("message", on);
  }, [a.id, app, canWrite, version, send, shown, src, touched]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => (app && canWrite ? watchFrameInput(() => frame.current, (ago) => void doAction("view.moved", { how: "used the page", name: a.id, ago_ms: ago }).catch(() => {})) : undefined), [app, canWrite, a.id]);
  // A scripted page cannot keep the keyboard from where he is writing: focus that jumps from a field of the room into the
  // frame, without his pointer there and without Tab, goes straight back, and a page that does it again and again is paused.
  useEffect(() => {
    if (!app || paused) return;
    let was: HTMLElement | null = null, tab = false;
    const thefts: number[] = [];
    const field = (n: Element | EventTarget | null): n is HTMLElement => n instanceof HTMLElement && (n.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName));
    if (field(document.activeElement)) was = document.activeElement;
    const inn = (e: FocusEvent) => void (e.target !== frame.current && (was = field(e.target) ? e.target : null));
    const key = (e: KeyboardEvent) => void (tab = e.key === "Tab");
    const back = () => {
      if (document.activeElement !== frame.current || !was?.isConnected || tab || frame.current?.matches(":hover")) return;
      frame.current?.blur();
      window.focus();
      was.focus();
      const now = Date.now();
      thefts.push(now);
      if (thefts.filter((t) => now - t < 3000).length >= 3) setPaused(true);
    };
    const later = () => void setTimeout(back); // once the browser is done moving the focus: earlier, the field looks focused and the keys still go to the page
    document.addEventListener("focusin", inn);
    document.addEventListener("keydown", key, true);
    addEventListener("blur", later);
    return () => (document.removeEventListener("focusin", inn), document.removeEventListener("keydown", key, true), removeEventListener("blur", later));
  }, [app, src, paused]);

  const direct = (args: Record<string, unknown>, st: Record<string, unknown>) => humanView("artifact.highlight", { name: a.id, ...args }, (v) => ({ ...v, stage: { ...v.stage, ...st } }));
  const zoomOut = () => direct({ zoom: false, highlight: "" }, { zoom: null, highlight: null });
  const resize = (text: "bigger" | "smaller" | "normal") => direct({ text }, { text: text === "normal" ? 1 : Math.min(2, Math.max(0.8, Math.round(size * (text === "bigger" ? 1.2 : 1 / 1.2) * 100) / 100)) });
  const done = () => (setPick(null), send("clear"));
  const submit = async (kind: "highlight" | "comment" | "ask", text: string) => {
    if (!pick) return;
    try {
      await doAction("comment.add", { name: a.id, ...(pick.chain[0] ? { part: pick.chain[0].part } : {}), ...(pick.quote ? { quote: pick.quote, prefix: pick.prefix, suffix: pick.suffix } : {}), version: shown?.version, kind: kind === "highlight" ? "highlight" : "comment", ...(text ? { text } : {}), ...(kind === "ask" && director ? { to: director.id } : {}) });
      done();
    } catch (e) {
      fail(e);
    }
  };
  const restore = async () => {
    try {
      await doAction("artifact.restore", { name: a.id, version, base_version: a.version });
      setVersion(null);
    } catch (e) {
      fail(e);
    }
  };
  const open = comments.filter((c) => c.status === "open").length;
  const box = frame.current?.getBoundingClientRect();
  const W = box?.width ?? 800, H = box?.height ?? 600;
  const toggle = (d: "comments" | "history") => setDrawer((x) => (x === d ? null : d));
  const at = pick?.chain[0];
  return (
    <div className="relative flex h-full min-h-0" data-page-view="">
      <div className="flex min-w-0 flex-1 flex-col">
        {version !== null && (
          <div className="flex shrink-0 items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-[12px]">
            <span className="font-medium">v{version}</span><span className="text-muted-foreground">read-only</span>
            <button type="button" onClick={() => setVersion(null)} className="ml-auto rounded-full px-3 py-1 text-muted-foreground hover:bg-muted hover:text-foreground">Back to current</button>
            {canWrite && <button type="button" onClick={() => void restore()} className="flex items-center gap-1 rounded-full bg-foreground px-3 py-1 font-medium text-background"><ArrowUUpLeftIcon size={12} />Restore v{version}</button>}
          </div>
        )}
        <div className="relative min-h-0 flex-1">
          {/* a page with its own script comes in a cage of ours (/page/): the sandbox is on the frame inside it */}
          {paused ? (
            <div role="status" className="grid size-full place-items-center p-8 text-center text-[13.5px] text-muted-foreground">
              <span className="flex flex-col items-center gap-3">This page kept taking the keyboard while you were writing, so it is paused.<button type="button" onClick={() => setPaused(false)} className="rounded-lg border bg-background px-3 py-1.5 text-foreground hover:bg-muted">Show it again</button></span>
            </div>
          ) : <iframe
            key={src} ref={frame} src={src} title={a.title || a.name} sandbox={app ? undefined : "allow-scripts"} allow={app ? "focus-without-user-activation 'none'" : ""} referrerPolicy="no-referrer" className="size-full bg-background"
            onLoad={() => {
              // the page went somewhere else (its own script can do that): put it back
              if (++loads.current > 1) setNonce((n) => n + 1);
            }}
          />}
          {!ready && !paused && <div aria-hidden className="pointer-events-none absolute inset-0 bg-background" />}
          <StageDock>
            {/* zoomed into a part: the way back is the pill's first button (B123: it used to float above the page, where the pill now is) */}
            {zoom && (
              <>
                <button type="button" onClick={zoomOut} data-whole-page="" className={cn(DOCK_BTN, "bg-foreground px-2.5 font-medium text-background hover:bg-foreground/90 hover:text-background")}>
                  <ArrowsInIcon size={14} /> Whole page
                </button>
                <DockSep />
              </>
            )}
            <VersionChip a={a} on={drawer === "history"} onClick={() => toggle("history")} />
            <DockSep />
            <span className="flex items-center" role="group" aria-label="Text size">
              <button type="button" className={DOCK_BTN} onClick={() => resize("smaller")} disabled={!canWrite} aria-label="Smaller text" title="Smaller text"><TextAaIcon size={12} /></button>
              {size !== 1 && <button type="button" className={cn(DOCK_BTN, "tabular-nums")} onClick={() => resize("normal")} aria-label={`Text at ${Math.round(size * 100)}%: back to the normal size`} title="Back to the normal size">{Math.round(size * 100)}%</button>}
              <button type="button" className={DOCK_BTN} onClick={() => resize("bigger")} disabled={!canWrite} aria-label="Bigger text" title="Bigger text"><TextAaIcon size={17} /></button>
            </span>
            <button type="button" className={DOCK_BTN} onClick={() => toggle("comments")} aria-pressed={drawer === "comments"} aria-label={open ? `Comments (${open} open)` : "Comments"} title="Comments"><ChatCircleTextIcon size={15} />{open > 0 && <span className="tabular-nums">{open}</span>}</button>
            <a className={DOCK_BTN} href={withVersion(`/page/${encodeURIComponent(a.id)}`, shown?.version ?? a.version)} target="_blank" rel="noreferrer" aria-label="Open in a browser tab" title="Open in a browser tab"><ArrowSquareOutIcon size={15} /></a>
          </StageDock>
          {pick && (
            <CommentBox
              mode={pick.mode} onMode={(mode) => setPick({ ...pick, mode })} director={director} onSubmit={submit} onClose={done}
              about={pick.quote || labels[at?.part ?? ""] || KIND_LABEL[at?.kind ?? "part"]}
              style={app ? { left: W / 2, bottom: 20 } : { left: Math.min(Math.max(pick.rect.left + Math.min(pick.rect.width, W) / 2, 160), W - 160), ...(pick.mode === "menu" ? { top: pick.rect.top > 90 ? pick.rect.top - (pick.quote ? 46 : 78) : Math.min(pick.rect.bottom + 10, H - 90) } : pick.rect.bottom + 190 < H ? { top: pick.rect.bottom + 10 } : { bottom: Math.max(12, H - Math.max(pick.rect.top, 200) + 10) }) }}
              head={!pick.quote && at && (
                <div className="flex items-center gap-0.5 px-1.5 pb-0.5 pt-1 text-[11.5px] text-muted-foreground">
                  {pick.chain.map((c, i) => (
                    <button key={c.part} type="button" title={labels[c.part] || c.part} onClick={() => i > 0 && send("pick", { part: c.part })} className={cn("rounded px-1 py-0.5", i === 0 ? "font-medium text-foreground" : "hover:bg-muted hover:text-foreground")}>
                      {c.kind === "lines" ? `Line ${c.part.split("/").pop()}` : KIND_LABEL[c.kind] || "Part"}
                    </button>
                  ))}
                </div>
              )}
              tail={at && !pick.quote && !app && (
                <button type="button" title="Zoom in" aria-label="Zoom in" className="grid size-8 place-items-center rounded-lg text-foreground/85 hover:bg-muted" onClick={() => (direct({ highlight: at.part, zoom: true }, { highlight: at.part, zoom: at.part }), done())}><MagnifyingGlassPlusIcon size={15} /></button>
              )}
            />
          )}
        </div>
      </div>
      {drawer && (
        <aside aria-label={drawer === "comments" ? "Comments" : "Version history"} className="flex w-[300px] shrink-0 flex-col border-l bg-card max-[639px]:absolute max-[639px]:inset-0 max-[639px]:z-20 max-[639px]:w-full">
          <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2 text-[12.5px]">
            {(["comments", "history"] as const).map((d) => (
              <button key={d} type="button" onClick={() => setDrawer(d)} className={cn("rounded-lg px-2.5 py-1", drawer === d ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}>{d === "comments" ? `Comments${open ? ` ${open}` : ""}` : "History"}</button>
            ))}
            <button type="button" aria-label="Close" onClick={() => setDrawer(null)} className={cn(ICON_BTN, "ml-auto size-7")}><XIcon size={13} /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {drawer === "comments" ? <CommentList comments={comments} order={order} active={active} onActivate={setActive} canWrite={canWrite} empty="No comments yet. Click a card, a picture, a table cell, or select words, to comment." /> : <HistoryList a={a} picked={version} onPick={setVersion} />}
          </div>
        </aside>
      )}
    </div>
  );
}

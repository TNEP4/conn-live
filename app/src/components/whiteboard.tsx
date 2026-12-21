// The board: an Excalidraw scene backed by artifacts/<file>.excalidraw. Loaded lazily (its own chunk).
// The scene, its base version and any pending save live in a module-level store keyed by file, so they survive
// the editor unmounting (a hidden stage, a layout change) and remounting. Remote updates are reconciled with
// local edits; local edits save debounced 800ms via PUT /api/artifacts/:file with the base version, and an
// unmount flushes the pending save at once. A 409 (someone else wrote first) keeps the human's draft and offers
// "Reload" or "Keep mine" (decision 1). The tab's own echo is ignored.

import { ArrowUUpLeftIcon, CircleNotchIcon, XIcon } from "@phosphor-icons/react";
import { StageDock, VersionChip } from "./stage-dock";

/** the History drawer's width (its aside, below): the board's pill keeps left of it */
const HISTORY_W = 300;
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  Excalidraw,
  exportToSvg,
  hashElementsVersion,
  reconcileElements,
  restoreElements,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { useEffect, useReducer, useRef, useState } from "react";
import { api, artifactFile, doAction, HttpError, withVersion } from "@/lib/api";
import { useStore } from "@/lib/store";
import { consumeFocus, fitTop, focusTarget, liveBounds, normalizeElements, onBoardFocus, pendingFocus, type BoardFocus } from "@/lib/board-focus";
import { showToast } from "@/lib/toast";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { HistoryList } from "./doc";
import { ICON_BTN } from "./primitives";

// Fonts are self-hosted under /fonts (scripts/copy-excalidraw-fonts.mjs); CJK falls back to the CDN.
(window as unknown as { EXCALIDRAW_ASSET_PATH: string[] }).EXCALIDRAW_ASSET_PATH = ["/", "https://esm.sh/@excalidraw/excalidraw@0.18.1/dist/prod/"];

type Api = Parameters<NonNullable<React.ComponentProps<typeof Excalidraw>["excalidrawAPI"]>>[0];
type Scene = { elements: any[]; appState?: Record<string, unknown>; files?: Record<string, any> };

/** Accepts full elements or the skeleton form ({ type, x, y, label }) a director may write by hand. */
function normalize(raw: unknown): Scene {
  const j = (raw && typeof raw === "object" ? raw : {}) as Scene;
  const els: any[] = Array.isArray(j.elements) ? j.elements : [];
  // (S18 review P1) tombstones skip the skeleton conversion, which would bring them back to life
  const elements = normalizeElements(els, (x) => convertToExcalidrawElements(x as never, { regenerateIds: false }) as any[], (x) => restoreElements(x as never, null, { refreshDimensions: true, repairBindings: true }) as any[]);
  return { elements, appState: j.appState, files: j.files };
}

async function load(url: string, version: number): Promise<Scene> {
  const res = await fetch(withVersion(url, version), { cache: "no-store" });
  if (!res.ok) return { elements: [] };
  const t = await res.text();
  if (!t.trim()) return { elements: [] };
  return normalize(JSON.parse(t));
}

type Board = {
  url: string;
  /** the latest scene: local edits and applied remote changes */
  scene: Scene | null;
  /** the server version the scene is based on, and the newest one announced */
  base: number;
  want: number;
  /** versions this tab wrote (their echo is not a remote change) */
  own: Set<number>;
  /** hash of the scene last loaded, applied or marked: an onChange with the same hash is not an edit */
  sig: number | null;
  dirty: boolean;
  saving: boolean;
  timer?: ReturnType<typeof setTimeout>;
  conflict: { server?: number } | null;
  /** the mounted editor, if any; notify re-renders the mounted component */
  api: Api | null;
  notify?: () => void;
  /** a write that was not this tab's own save landed; `wasEmpty`: the board had nothing on it before (B258: only then
   *  does the view fit the new scene; otherwise the human's view stays where it is) */
  onRemote?: (wasEmpty: boolean) => void;
};
const boards = new Map<string, Board>();
function boardOf(file: string, url: string, version: number): Board {
  let b = boards.get(file);
  if (!b) boards.set(file, (b = { url, scene: null, base: version, want: version, own: new Set(), sig: null, dirty: false, saving: false, conflict: null, api: null }));
  b.url = url;
  return b;
}

function schedule(file: string, b: Board, ms = 800) {
  clearTimeout(b.timer);
  b.timer = setTimeout(() => void save(file, b), ms);
}

async function save(file: string, b: Board) {
  clearTimeout(b.timer);
  b.timer = undefined;
  if (!b.dirty || b.conflict || !b.scene) return;
  if (b.saving) return schedule(file, b);
  b.saving = true;
  b.dirty = false;
  const { elements, appState, files } = b.scene;
  try {
    const body = serializeAsJSON(elements.filter((e) => !e.isDeleted) as never, (appState ?? {}) as never, (files ?? {}) as never, "local");
    const { version } = await api.saveArtifact(file, body, b.base);
    if (typeof version === "number") {
      b.own.add(version);
      b.base = Math.max(b.base, version);
    }
  } catch (e) {
    b.dirty = true;
    if (e instanceof HttpError && e.status === 409) {
      const server = Number(e.body?.version ?? e.body?.current ?? b.want);
      b.conflict = { server: Number.isFinite(server) ? server : undefined };
    } else {
      console.warn("board save failed", e);
      schedule(file, b, 3000);
    }
  } finally {
    b.saving = false;
    b.notify?.();
    if (!b.conflict && b.want !== b.base && !b.own.has(b.want)) void applyRemote(b, b.want);
  }
}

/** Merge a newer server version into the scene (and the editor, if mounted). */
async function applyRemote(b: Board, version: number, replace = false) {
  const remote = await load(b.url, version).catch(() => null);
  if (!remote || !b.scene) return;
  b.base = version;
  const a = b.api;
  const local = a ? a.getSceneElementsIncludingDeleted() : b.scene.elements;
  const wasEmpty = !local.some((e: { isDeleted?: boolean }) => !e.isDeleted);
  const elements = replace ? remote.elements : (reconcileElements(local as never, remote.elements as never, (a ? a.getAppState() : (b.scene.appState ?? {})) as never) as any[]);
  b.scene = { ...b.scene, elements, files: { ...b.scene.files, ...remote.files } };
  if (a) {
    if (remote.files) a.addFiles(Object.values(remote.files));
    a.updateScene({ elements: elements as never, captureUpdate: CaptureUpdateAction.NEVER });
  }
  b.sig = hashElementsVersion(elements as never);
  b.onRemote?.(wasEmpty || replace);
}

/* ------------------------------------------------------------------ history (contract v1.2 gaps, 5) */

/** A kept version of the board, drawn read-only (an SVG export of its scene). */
function BoardPreview({ a, v, dark }: { a: Artifact; v: number; dark: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "empty" | "failed">("loading");
  useEffect(() => {
    let alive = true;
    setState("loading");
    doAction("artifact.read", { name: a.id, version: v })
      .then(async (r) => {
        const scene = normalize(JSON.parse(String(r.content || "{}")));
        const elements = scene.elements.filter((e) => !e.isDeleted);
        if (!alive) return;
        if (!elements.length) return setState("empty");
        const svg = await exportToSvg({ elements: elements as never, files: (scene.files ?? null) as never, appState: { exportBackground: true, viewBackgroundColor: "#ffffff", exportWithDarkMode: dark } as never, exportPadding: 24 });
        if (!alive || !host.current) return;
        // natural size, scaled down (never up) to fit the pane
        svg.style.maxWidth = "100%";
        svg.style.maxHeight = "100%";
        svg.style.width = "auto";
        svg.style.height = "auto";
        host.current.replaceChildren(svg);
        setState("ready");
      })
      .catch(() => alive && setState("failed"));
    return () => {
      alive = false;
    };
  }, [a.id, v, dark]);
  return (
    <div className="relative min-h-0 flex-1 p-6">
      <div ref={host} className="grid size-full place-items-center" />
      {state !== "ready" && (
        <div className="absolute inset-0 grid place-items-center text-[13px] text-muted-foreground">
          {state === "loading" ? <CircleNotchIcon className="animate-spin" /> : state === "empty" ? "Empty board" : "Could not draw this version"}
        </div>
      )}
    </div>
  );
}

function BoardHistory({ a, b, onClose }: { a: Artifact; b: Board; onClose: () => void }) {
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const dark = useStore((s) => s.dark);
  const canWrite = useStore((s) => s.control !== "other");
  const past = picked !== null && picked !== a.version;
  const restore = async (v: number) => {
    let wasDirty = false;
    setBusy(true);
    try {
      // the restore replaces the scene: unsaved strokes in this tab go with it (if it fails, they save as before)
      wasDirty = b.dirty;
      clearTimeout(b.timer);
      b.timer = undefined;
      b.dirty = false;
      const r = await doAction("artifact.restore", { name: a.id, version: v, base_version: b.base });
      const nv = Number((r.artifact as Artifact).version);
      await applyRemote(b, nv, true);
      showToast({ text: `Restored v${v} as v${nv}` });
      setPicked(null);
    } catch (e) {
      if (wasDirty && !b.dirty) {
        b.dirty = true;
        schedule(artifactFile(a.url), b);
      }
      showToast({ text: (e as Error).message.replace(/^\d+ [^:]*: /, ""), tone: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {past && (
        <div className="absolute inset-y-0 left-0 right-[300px] z-20 flex flex-col bg-background">
          <div className="flex items-center gap-2 border-b px-4 py-2 text-[12px]">
            <span className="font-medium">v{picked}</span>
            <span className="text-muted-foreground">read-only</span>
            <span className="ml-auto flex items-center gap-1">
              <button type="button" onClick={() => setPicked(null)} className="rounded-full px-3 py-1 text-[12px] text-muted-foreground hover:bg-muted hover:text-foreground">Back to current</button>
              {canWrite && (
                <button type="button" onClick={() => void restore(picked)} disabled={busy} className="flex items-center gap-1 rounded-full bg-foreground px-3 py-1 text-[12px] font-medium text-background disabled:opacity-40">
                  <ArrowUUpLeftIcon size={12} />
                  Restore v{picked}
                </button>
              )}
            </span>
          </div>
          <BoardPreview a={a} v={picked} dark={dark} />
        </div>
      )}
      <aside aria-label="Board history" className="absolute inset-y-0 right-0 z-20 flex w-[300px] flex-col border-l bg-card">
        <div className="flex h-11 shrink-0 items-center gap-1 border-b px-3 text-[12.5px]">
          <span className="font-medium">History</span>
          <span className="text-muted-foreground">· one version per editing burst</span>
          <button type="button" aria-label="Close history" onClick={onClose} className={cn(ICON_BTN, "ml-auto size-7")}><XIcon size={13} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <HistoryList a={a} picked={picked} onPick={setPicked} />
        </div>
      </aside>
    </>
  );
}

export function Whiteboard({ artifact, theme, highlight }: { artifact: Artifact; theme: "light" | "dark"; highlight?: string | null }) {
  const file = artifactFile(artifact.url);
  const b = boardOf(file, artifact.url, artifact.version);
  const [ready, setReady] = useState(!!b.scene);
  const [history, setHistory] = useState(false);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  // Excalidraw fixes its viewport at mount, so wait until the host has a real size,
  // and re-fit on resize (layout changes) until the human pans or zooms.
  const hostRef = useRef<HTMLDivElement>(null);
  const [sized, setSized] = useState(false);
  const touched = useRef(false);
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(([e]) => {
      const ok = e.contentRect.width > 40 && e.contentRect.height > 40;
      setSized(ok);
      clearTimeout(t);
      if (ok && !touched.current) t = setTimeout(fit, 220);
    });
    ro.observe(el);
    return () => (ro.disconnect(), clearTimeout(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  useEffect(() => {
    if (!sized) b.api = null; // the editor unmounted; the store keeps its scene
  }, [sized, b]);
  const fit = () => {
    const a = b.api;
    // fits in as well as out, capped so two stickies do not fill the pane; S18: the content sits at the top of the pane,
    // under the floating toolbar (a wide timeline centred in a tall pane sat far below it)
    const box = a && liveBounds(a.getSceneElements() as never);
    if (!a || !box) return;
    const st = a.getAppState();
    const v = fitTop(box, { width: st.width, height: st.height });
    a.updateScene({ appState: { zoom: { value: v.zoom }, scrollX: v.scrollX, scrollY: v.scrollY } as never, captureUpdate: CaptureUpdateAction.NEVER });
  };
  // B258 (17 Dec, Test 6, 16:14: "every edit zooms out"): a write keeps the human's view. The board fits the pane once,
  // when it opens or when a write lands on an empty board (and after a restore); after that the view moves only when
  // the room says where (board.focus, a new board.section), eased there. A move landing mid-gesture waits for the
  // pointer to lift. The human's own drawing never moves it.
  const pointerDown = useRef(false);
  const fitPending = useRef(false);
  const focusWaiting = useRef<BoardFocus | null>(null);
  const refit = () => {
    fitPending.current = false;
    touched.current = false;
    setTimeout(fit, 60); // after Excalidraw has applied the scene
  };
  const focus = (f: BoardFocus) => {
    const a = b.api;
    if (!a || pointerDown.current) return void (focusWaiting.current = f);
    focusWaiting.current = null;
    touched.current = true; // a resize no longer refits: the view is where the room put it
    consumeFocus(f);
    setTimeout(() => a.scrollToContent(focusTarget(f) as never, { fitToViewport: true, viewportZoomFactor: 0.92, maxZoom: 2, canvasOffsets: { top: 64 }, animate: true, duration: 650 }), 80);
  };
  useEffect(() => onBoardFocus((f) => f.name === artifact.id && focus(f)), [artifact.id]);
  useEffect(() => {
    b.onRemote = (wasEmpty) => (!wasEmpty ? undefined : pointerDown.current ? (fitPending.current = true) : refit());
    const up = () => {
      if (!pointerDown.current) return;
      pointerDown.current = false;
      if (fitPending.current) refit();
      if (focusWaiting.current) focus(focusWaiting.current);
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      if (b.onRemote) b.onRemote = undefined;
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [b]);

  useEffect(() => {
    b.notify = rerender;
    if (!b.scene)
      load(artifact.url, artifact.version)
        .catch(() => ({ elements: [] }) as Scene)
        .then((s) => {
          if (!b.scene) Object.assign(b, { scene: s, base: artifact.version });
          setReady(true);
        });
    return () => {
      b.notify = undefined;
      b.api = null;
      if (b.timer) void save(file, b); // flush now, on the current base: a conflict still answers 409 and keeps the draft
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  // remote change: reload unless it is the echo of our own save
  useEffect(() => {
    b.want = artifact.version;
    if (!ready || artifact.version === b.base) return;
    if (b.saving || b.conflict) return; // checked again when the save returns / the conflict resolves
    if (b.own.has(artifact.version)) {
      b.base = artifact.version;
      return;
    }
    void applyRemote(b, artifact.version);
  }, [artifact.version, ready, b]);

  /** Conflict: take the file as it is now (drops the local draft). */
  const reloadRemote = async () => {
    const v = Math.max(b.want, b.conflict?.server ?? 0);
    b.conflict = null;
    b.dirty = false;
    rerender();
    await applyRemote(b, v, true);
  };
  /** Conflict: write the draft over the newer version. */
  const keepMine = async () => {
    b.base = Math.max(b.want, b.conflict?.server ?? 0);
    b.conflict = null;
    b.dirty = true;
    rerender();
    await save(file, b);
  };

  // highlight: an element id, or the text of a label on the board
  useEffect(() => {
    const a = b.api;
    if (!a || !highlight || !sized) return;
    const want = highlight.replace(/^#/, "").toLowerCase();
    const els = a.getSceneElements();
    const hit = els.find((e) => e.id === highlight.replace(/^#/, "")) ?? els.find((e) => e.type === "text" && (e as { text?: string }).text?.toLowerCase().includes(want));
    if (!hit) return;
    const target = (hit as { containerId?: string | null }).containerId ? (els.find((e) => e.id === (hit as { containerId?: string }).containerId) ?? hit) : hit;
    touched.current = true;
    a.scrollToContent([target], { fitToViewport: false, animate: true });
    a.updateScene({ appState: { selectedElementIds: { [target.id]: true } } as never, captureUpdate: CaptureUpdateAction.NEVER });
  }, [highlight, sized, ready, b]);

  if (!ready || !b.scene) return <div className="excalidraw-host relative size-full" />;

  return (
    <div
      ref={hostRef}
      onWheelCapture={() => (touched.current = true)}
      onPointerDownCapture={() => {
        touched.current = true;
        pointerDown.current = true;
      }}
      className="excalidraw-host relative size-full [&_.excalidraw]:!font-sans"
    >
      {sized && <Excalidraw
        theme={theme}
        initialData={{
          elements: b.scene.elements as never,
          files: b.scene.files as never,
          appState: { viewBackgroundColor: "#ffffff" /* Excalidraw inverts the canvas in dark theme */, currentItemFontFamily: 5 },
          scrollToContent: true,
        }}
        excalidrawAPI={(a) => {
          b.api = a;
          const markApplied = () => (b.sig = hashElementsVersion(a.getSceneElementsIncludingDeleted()));
          // Text is measured when elements are created; re-measure once Excalifont has loaded,
          // otherwise labels are sized for the fallback font and clip.
          const refresh = () => {
            if (b.api !== a) return; // unmounted meanwhile
            // re-wrap bound text from its original (unwrapped) text, not the fallback-font wrapping
            const els = a.getSceneElementsIncludingDeleted().map((e) => (e.type === "text" && e.containerId ? { ...e, text: e.originalText ?? e.text } : e));
            if (!els.length) return;
            const fresh = (restoreElements(els as never, null, { refreshDimensions: true, repairBindings: true /* refresh only runs with repair */ }) as any[]).map((e) => ({ ...e, version: e.version + 1, versionNonce: (Math.random() * 2 ** 31) | 0 }));
            a.updateScene({ elements: fresh as never, captureUpdate: CaptureUpdateAction.NEVER });
            markApplied();
            if (!touched.current) fit();
          };
          setTimeout(markApplied, 0);
          // a focus that came with the change that opened this board (board.section, board.focus) lands once it is drawn
          setTimeout(() => { const f = focusWaiting.current ?? pendingFocus(artifact.id); if (f && b.api === a) focus(f); }, 260);
          document.fonts.load("20px Excalifont").then(() => document.fonts.ready).then(() => setTimeout(refresh, 120));
          setTimeout(refresh, 1500);
        }}
        onChange={(elements, appState, files) => {
          b.scene = { elements: elements as any[], appState: appState as never, files: files as never };
          const sig = hashElementsVersion(elements);
          if (b.sig === null || sig === b.sig) {
            b.sig = sig;
            return;
          }
          b.sig = sig;
          b.dirty = true;
          schedule(file, b);
        }}
        UIOptions={{ canvasActions: { loadScene: false, export: false, saveToActiveFile: false, toggleTheme: false } }}
      />}
      {history && <BoardHistory a={artifact} b={b} onClose={() => setHistory(false)} />}
      {sized && (
        // B123: the board's own pill, above Excalidraw's footer; a split adds its Swap and Close here, and it moves left of
        // the History drawer while that is open, so they stay in reach
        <StageDock bottom={76} right={history ? HISTORY_W + 12 : 16} label="Board controls">
          {!history && <VersionChip a={artifact} on={false} onClick={() => setHistory(true)} />}
        </StageDock>
      )}
      {b.conflict && (
        <div role="alert" className="absolute left-1/2 top-16 z-20 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border bg-background/95 py-1 pl-4 pr-1 text-[12.5px] shadow-lg backdrop-blur">
          <span>The board changed while you were drawing.</span>
          <button type="button" onClick={() => void reloadRemote()} className="rounded-full px-2.5 py-1 text-muted-foreground hover:bg-muted hover:text-foreground">
            Reload
          </button>
          <button type="button" onClick={() => void keepMine()} className="rounded-full bg-foreground px-3 py-1 font-medium text-background">
            Keep mine
          </button>
        </div>
      )}
    </div>
  );
}

// Frames, images, local apps, Mermaid files and code.
// - HTML and SVG artifacts are untrusted: sandboxed iframes WITHOUT allow-same-origin (the server adds a CSP),
//   so they can never reach the room API (decision 7).
// - URL tabs (.url artifacts) have an editable address (v1.5), in the stage bar (stage-bar.tsx, option B, 15 Dec): click
//   it, or "Type another address" behind its "...", type or paste an address, Enter moves the tab. A page the bar does not
//   hold (the second web tab of a split, nothing else) keeps the address in its own pill (B123).
//   An outside site that refuses framing shows a card with Copy link / Open in browser instead of a blank frame.
// - External URLs keep the v1 behaviour. Local apps (kind "app", or a .url on localhost) are trusted tools the
//   human runs (a design canvas...): full-height, allow-same-origin, its address in the stage bar. If an app URL is on
//   the room's own origin, allow-same-origin is dropped so it cannot read the session token.
// - B107: a local app is loaded once; a Marver 0.47 canvas in it is driven by postMessage (lib/canvas-drive.ts).
// - Images show a caption: "generated · <prompt>" from the <slug>.json sidecar, or the attribution line.
import { ArrowClockwiseIcon, ArrowLeftIcon, ArrowSquareOutIcon, CircleNotchIcon, CodeIcon, CopyIcon, ImageIcon, ProhibitIcon, SparkleIcon } from "@phosphor-icons/react";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { sidecarUrl } from "@/lib/artifact-kind";
import { withVersion } from "@/lib/api";
import { attachCanvas, withView } from "@/lib/canvas-drive";
import { canFrame, copyLink, openInBrowser } from "@/lib/links";
import { renderMermaid } from "@/lib/mermaid";
import { useStore } from "@/lib/store";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useText } from "./common";
import { CornerButton, DOCK_BTN, StageDock, useDockExtras, useDockSide } from "../stage-dock";
import { PageInBar, useAddress } from "../stage-bar";
import { setPageControls } from "@/lib/proposal";


/* ------------------------------------------------------------------ untrusted frames */

/** slide: a deck the room made (server/deck.mjs) goes to that slide by its address, with no reload */
export function FrameView({ a, external, slide, deck }: { a: Artifact; external?: boolean; slide?: number; deck?: boolean }) {
  const src = external ? a.url : withVersion(a.url, a.version);
  const shown = external ? a.url.replace(/^https?:\/\//, "") : `${location.host}${a.url}`;
  const [blocked, setBlocked] = useState(false);
  const [nonce, setNonce] = useState(0);
  const loading = useFrameLoading(`${src}#${nonce}`);
  const web = external && /\.url$/i.test(a.id);
  // a page that refuses being framed has no frame to reload: no Reload then (review P3)
  const reload = blocked ? undefined : () => setNonce((n) => n + 1);
  useLendToBar(web ? a.id : null, loading.on && !blocked, reload);
  useEffect(() => {
    if (!external) return;
    let alive = true;
    setBlocked(false);
    void canFrame(a.url).then((v) => alive && setBlocked(v === false));
    return () => void (alive = false);
  }, [a.url, external]);
  return (
    <div className="relative flex h-full flex-col">
      {blocked ? (
        <div className="grid min-h-0 flex-1 place-items-center bg-muted/20 p-8" data-testid="frame-blocked">
          <div className="flex max-w-[380px] flex-col items-center gap-3 text-center text-[13.5px] text-muted-foreground">
            <ProhibitIcon size={28} />
            <span>
              <b className="font-medium text-foreground">{hostOf(a.url)}</b> does not allow being shown inside another app.
            </span>
            <div className="flex gap-2">
              <button type="button" onClick={() => void copyLink(a.url)} className="flex h-9 items-center gap-1.5 rounded-lg border bg-background px-3 text-[13px] text-foreground hover:bg-muted">
                <CopyIcon size={14} /> Copy link
              </button>
              <button type="button" onClick={() => openInBrowser(a.url)} className="flex h-9 items-center gap-1.5 rounded-lg bg-foreground px-3 text-[13px] font-medium text-background hover:bg-foreground/90">
                <ArrowSquareOutIcon size={14} /> Open in browser
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="relative min-h-0 flex-1">
          <iframe
            key={`${src}#${nonce}`}
            title={a.name}
            src={slide ? `${src}#${slide}` : src}
            onLoad={loading.done}
            className="size-full bg-white"
            sandbox={external ? "allow-scripts allow-same-origin allow-forms allow-popups" : deck ? "" : "allow-scripts allow-forms"}
            referrerPolicy="no-referrer"
          />
          <LoadingVeil on={loading.on} label={external ? hostOf(a.url) : a.name} />
        </div>
      )}
      {web ? (
        <AddressDock a={a} loading={loading.on && !blocked} onReload={reload} />
      ) : (
        <StageDock>
          <a href={src} target="_blank" rel="noreferrer" aria-label={`Open ${shown} in a new tab`} title={`${shown}\nOpen in a new tab`} className={DOCK_BTN}>
            <ArrowSquareOutIcon size={14} />
          </a>
        </StageDock>
      )}
    </div>
  );
}

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

/** B34, 10 Dec: an iframe is blank until its page loads. Loading is true from each new address until the frame's load
 *  event (or 10 s, so a page that never reports one is never hidden behind the veil). */
function useFrameLoading(key: string) {
  const [on, setOn] = useState(true);
  const [shown, setShown] = useState(key);
  if (shown !== key) {
    setShown(key);
    setOn(true);
  }
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => setOn(false), 10_000);
    return () => clearTimeout(t);
  }, [on, key]);
  return { on, done: () => setOn(false) };
}

/** Over a loading iframe: the stage's own background and a quiet line (after a beat), instead of a white flash. */
function LoadingVeil({ on, label }: { on: boolean; label: string }) {
  return (
    <div aria-hidden data-frame-loading={on ? "" : undefined} className={cn("pointer-events-none absolute inset-0 grid place-items-center bg-background transition-opacity duration-300", on ? "opacity-100" : "opacity-0")}>
      {on && (
        <span className="doc-loading flex items-center gap-2 text-[12.5px] text-muted-foreground">
          <CircleNotchIcon size={14} className="animate-spin" /> Loading {label}
        </span>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ the address (contract v1.5) */

/** A page on the stage tells the stage bar whether it is loading and how to reload it, if it can (lib/proposal.ts). */
function useLendToBar(id: string | null, loading: boolean, reload: (() => void) | undefined) {
  const again = useRef(reload);
  again.current = reload;
  const can = !!reload;
  useEffect(() => {
    if (!id) return;
    setPageControls(id, { loading, reload: can ? () => again.current?.() : undefined });
  }, [id, loading, can]);
  useEffect(() => (id ? () => setPageControls(id, null) : undefined), [id]);
}

/** A web tab's address. In the stage bar when the bar holds this page: its pane keeps only what the stage adds to it (a
 *  split's Swap and Close, an edge-to-edge tab's name and buttons) and the corner button. Otherwise (the second web tab of
 *  a split) its own pill as before (B123): Back, the address (click it, type or paste, Enter moves this tab; Esc cancels;
 *  while typing it widens), Reload when the page can be reloaded, Open in browser. */
export function AddressDock({ a, loading, onReload }: { a: Artifact; loading?: boolean; onReload?: () => void }) {
  const inBar = useContext(PageInBar) === a.id;
  return inBar ? <PanePill a={a} /> : <OwnAddressDock a={a} loading={loading} onReload={onReload} />;
}

/** what is left of a page's pill once its address is in the stage bar: the stage's own buttons for this pane, if any */
function PanePill({ a }: { a: Artifact }) {
  const extras = useDockExtras();
  const side = useDockSide(a.id);
  return <StageDock label="Page controls" side={side}>{extras ? <CornerButton id={a.id} side={side} /> : null}</StageDock>;
}

function OwnAddressDock({ a, loading, onReload }: { a: Artifact; loading?: boolean; onReload?: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(a.url);
  const { error, setError, canGoBack, goBack, submit } = useAddress(a);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing) setText(a.url);
  }, [a.url, editing]);
  useLayoutEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);
  const shown = a.url.replace(/^https?:\/\//, "");
  const side = useDockSide(a.id);
  return (
    <StageDock label="Address and page controls" side={side}>
      <button type="button" aria-label="Back" title="Back" disabled={!canGoBack} className={DOCK_BTN} onClick={() => void goBack()}>
        <ArrowLeftIcon size={14} />
      </button>
      {editing ? (
        <form className="flex min-w-0 max-w-full items-center" onSubmit={(e) => (e.preventDefault(), void submit(text).then((ok) => ok && setEditing(false)))}>
          <input
            ref={input}
            value={text}
            onChange={(e) => (setText(e.target.value), setError(null))}
            onKeyDown={(e) => e.key === "Escape" && (setEditing(false), setError(null))}
            onBlur={() => !error && setEditing(false)}
            aria-label="Address"
            aria-invalid={!!error}
            data-testid="address-input"
            spellCheck={false}
            className={cn("h-7 w-[max(140px,min(440px,calc(100cqw-120px)))] min-w-0 max-w-full rounded-full border bg-background px-3 font-mono text-[11.5px] text-foreground outline-none focus:ring-2 focus:ring-ring/40", error && "border-destructive")}
          />
        </form>
      ) : (
        <button type="button" aria-label={`Address: ${shown}. Click to type another address`} title={`${a.url}\nClick to type another address`} onClick={() => setEditing(true)} data-testid="address"
          className={cn(DOCK_BTN, "min-w-0 max-w-[min(260px,55cqw)] shrink grow basis-24 justify-start px-2 font-mono text-[11.5px]")}>
          {loading ? <CircleNotchIcon size={11} className="shrink-0 animate-spin" /> : <span className="size-1.5 shrink-0 rounded-full bg-live" />}
          <span className="min-w-0 truncate">{shown}</span>
        </button>
      )}
      {error && <span role="alert" className="min-w-0 max-w-[min(240px,100cqw)] shrink truncate px-1 text-[11.5px] text-destructive" title={error}>{error}</span>}
      {onReload && (
        <button type="button" aria-label="Reload" title="Reload" className={DOCK_BTN} onClick={onReload}>
          <ArrowClockwiseIcon size={14} />
        </button>
      )}
      <a href={a.url} target="_blank" rel="noreferrer" aria-label="Open in browser" title="Open in browser" className={DOCK_BTN}>
        <ArrowSquareOutIcon size={14} />
      </a>
      <CornerButton id={a.id} side={side} />
    </StageDock>
  );
}

export function SvgView({ a }: { a: Artifact }) {
  return (
    <div className="grid h-full place-items-center bg-muted/30 p-6">
      <iframe key={a.version} title={a.name} src={withVersion(a.url, a.version)} sandbox="" referrerPolicy="no-referrer" className="size-full rounded-xl border bg-white" />
    </div>
  );
}

/* ------------------------------------------------------------------ local apps */

export function AppView({ a }: { a: Artifact }) {
  const [nonce, setNonce] = useState(0);
  // B107: one iframe per page: an address that differs only after "#" (a Marver canvas's frame) moves the page in place,
  // with no reload; a Marver 0.47 canvas is moved by postMessage instead (lib/canvas-drive.ts) and its address never changes
  const src = withView(a.url); // `?view=conn`: Marver names the room's page by it (npx marver drive --page conn)
  const doc = `${docOf(src)}#${nonce}`;
  const frame = useFrameLoading(doc); // another page, or a reload, loads again
  const loading = frame.on;
  const ref = useRef<HTMLIFrameElement>(null);
  const detach = useRef<(() => void) | null>(null);
  useEffect(() => () => (detach.current?.(), void (detach.current = null)), [a.id, doc]);
  const loaded = () => {
    frame.done();
    if (!ref.current) return;
    detach.current = attachCanvas(a.id, ref.current, src); // each new document is greeted again (the old greeting stops)
  };
  let sameOrigin = false;
  try {
    sameOrigin = new URL(a.url, location.href).origin === location.origin;
  } catch {
    /* keep false */
  }
  const sandbox = sameOrigin ? "allow-scripts allow-forms allow-popups" : "allow-scripts allow-same-origin allow-forms allow-popups";
  const reload = () => setNonce((n) => n + 1);
  const side = useDockSide(a.id);
  useLendToBar(a.id, loading, reload);
  const inBar = useContext(PageInBar) === a.id;
  return (
    <div className="relative flex h-full flex-col">
      <div className="relative min-h-0 flex-1">
        <iframe key={doc} ref={ref} title={a.name} src={src} sandbox={sandbox} allow="clipboard-read; clipboard-write; fullscreen" onLoad={loaded} className="size-full border-0 bg-background" />
        <LoadingVeil on={loading} label={a.url.replace(/^https?:\/\//, "").replace(/\/.*$/, "")} />
      </div>
      {/\.url$/i.test(a.id) ? (
        <AddressDock a={a} loading={loading} onReload={reload} />
      ) : inBar ? (
        <PanePill a={a} />
      ) : (
        <StageDock label="Page controls" side={side}>
          <span className="flex min-w-0 max-w-[min(260px,55cqw)] shrink grow basis-24 items-center gap-1.5 px-2 font-mono text-[11.5px]" title={a.url}>
            {loading ? <CircleNotchIcon size={11} className="shrink-0 animate-spin" /> : <span className="size-1.5 shrink-0 rounded-full bg-live" />}
            <span className="min-w-0 truncate">{a.url.replace(/^https?:\/\//, "")}</span>
          </span>
          <button type="button" aria-label="Reload" title="Reload" className={DOCK_BTN} onClick={reload}>
            <ArrowClockwiseIcon size={14} />
          </button>
          <a href={a.url} target="_blank" rel="noreferrer" aria-label="Open in a new tab" title="Open in a new tab" className={DOCK_BTN}>
            <ArrowSquareOutIcon size={14} />
          </a>
          <CornerButton id={a.id} side={side} />
        </StageDock>
      )}
    </div>
  );
}

/** A page's address without what follows "#": the same document */
const docOf = (url: string) => {
  try {
    const u = new URL(url, location.href);
    u.hash = "";
    return u.href;
  } catch {
    return url.split("#")[0];
  }
};

/* ------------------------------------------------------------------ images */

type Sidecar = { prompt?: string; provider?: string; model?: string; title?: string; creator?: string; author?: string; license?: string; source?: string; url?: string; attribution?: string };

/** The v1.0 server attaches the sidecar as `artifact.meta`; an older one lists <slug>.json as its own artifact. */
function useSidecar(a: Artifact): Sidecar | null {
  const [meta, setMeta] = useState<Sidecar | null>(null);
  const listed = useStore((s) => !a.meta && s.artifacts.some((x) => x.url.split("?")[0] === sidecarUrl(a.url)));
  useEffect(() => {
    let alive = true;
    if (a.writing || !listed) return;
    fetch(withVersion(sidecarUrl(a.url), a.version), { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && setMeta(j && typeof j === "object" ? j : null))
      .catch(() => alive && setMeta(null));
    return () => {
      alive = false;
    };
  }, [a.url, a.version, a.writing, listed]);
  return meta;
}

function Credit({ a, meta }: { a: Artifact; meta: Sidecar | null }): ReactNode {
  const prompt = a.meta?.prompt ?? meta?.prompt;
  if (prompt) {
    const short = prompt.length > 110 ? `${prompt.slice(0, 107).trimEnd()}...` : prompt;
    return (
      <span className="flex min-w-0 items-center gap-1.5" title={[prompt, meta?.provider || a.meta?.provider, meta?.model || a.meta?.model].filter(Boolean).join(" · ")}>
        <SparkleIcon size={12} className="shrink-0" />
        <span className="shrink-0">generated</span>
        <span>·</span>
        <span className="truncate">{short}</span>
      </span>
    );
  }
  const att = a.attribution ?? meta?.attribution ?? (meta?.creator || meta?.author || meta?.license ? meta : undefined);
  if (!att) return null;
  if (typeof att === "string") return <span className="truncate">{att}</span>;
  const o = att as Sidecar;
  const link = o.source || o.url;
  return (
    <span className="truncate">
      {o.title ? `"${o.title}"` : "Image"}
      {(o.creator || o.author) && ` by ${o.creator || o.author}`}
      {o.license && ` · ${o.license}`}
      {link && (
        <>
          {" · "}
          <a href={link} target="_blank" rel="noreferrer" className="underline hover:text-foreground">
            source
          </a>
        </>
      )}
    </span>
  );
}

export function ImageView({ a }: { a: Artifact }) {
  const meta = useSidecar(a);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [a.version]);
  // B34, 10 Dec: the image fades in once decoded (a quiet spinner meanwhile), never a half-painted pop-in; one already
  // in the browser's cache (a tab switch back) shows at once
  const src = withVersion(a.url, a.version);
  const img = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = img.current;
    if (el?.complete && el.naturalWidth > 0) setLoaded(src);
  }, [src, a.writing, failed]);
  if (a.writing || failed)
    return (
      <div className="grid h-full place-items-center">
        <div className="flex flex-col items-center gap-3 text-[13px] text-muted-foreground">
          <div className="grid size-40 place-items-center rounded-2xl border border-dashed bg-muted/30">{a.writing ? <CircleNotchIcon size={22} className="animate-spin text-director" /> : <ImageIcon size={22} />}</div>
          {a.writing ? "Generating the image" : "The image could not be loaded"}
        </div>
      </div>
    );
  return (
    <figure className="flex h-full flex-col items-center justify-center gap-3 overflow-hidden p-8">
      <div className="relative min-h-0 w-full flex-1">
        {loaded !== src && <span className="doc-loading absolute inset-0 grid place-items-center text-muted-foreground"><CircleNotchIcon size={20} className="animate-spin" /></span>}
        <img ref={img} src={src} alt={a.meta?.prompt ?? a.name} onLoad={() => setLoaded(src)} onError={() => setFailed(true)}
          className={cn("absolute inset-0 m-auto max-h-full max-w-full rounded-xl shadow-[0_20px_60px_-30px_rgb(0_0_0/0.45)] transition-opacity duration-200", loaded === src ? "opacity-100" : "opacity-0")} />
      </div>
      <figcaption className="flex max-w-[80%] items-center text-[12px] text-muted-foreground">
        <Credit a={a} meta={meta} />
      </figcaption>
    </figure>
  );
}

/* ------------------------------------------------------------------ mermaid files */

export function MermaidView({ a }: { a: Artifact }) {
  const text = useText(a);
  const dark = useStore((s) => s.dark);
  const [svg, setSvg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (text === null) return;
    let alive = true;
    renderMermaid(text, dark)
      .then((s) => alive && (setSvg(s), setErr(null)))
      .catch((e) => alive && setErr(String((e as Error).message || e)));
    return () => {
      alive = false;
    };
  }, [text, dark]);
  if (err)
    return (
      <div className="h-full overflow-auto p-8">
        <div className="text-[13px] text-destructive">The diagram has a syntax error: {err.split("\n")[0]}</div>
        <pre className="mt-3 rounded-lg border bg-muted/40 p-3 font-mono text-[12px]">{text}</pre>
      </div>
    );
  if (!svg) return <div className="grid h-full place-items-center text-muted-foreground"><CircleNotchIcon className="animate-spin" /></div>;
  return <div className="grid h-full place-items-center overflow-auto p-10 [&_svg]:h-auto [&_svg]:max-h-full [&_svg]:max-w-full" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/* ------------------------------------------------------------------ code (with a highlighted line range) */

function lineRange(h?: string | null): [number, number] | null {
  const m = /^\s*(?:L|lines?\s*)?(\d+)(?:\s*[-:]\s*L?(\d+))?\s*$/i.exec(h || "");
  if (!m) return null;
  const a = Number(m[1]);
  return [a, m[2] ? Number(m[2]) : a];
}

export function CodeView({ a }: { a: Artifact }) {
  const text = useText(a) ?? "";
  const highlight = useStore((s) => (s.view.stage.tab === a.id ? s.view.stage.highlight : null));
  const range = lineRange(highlight);
  const first = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => first.current?.scrollIntoView({ block: "center", behavior: "smooth" }), [highlight, text]);
  const lines = text.replace(/\n$/, "").split("\n");
  return (
    <div className="relative h-full">
    <div className="h-full overflow-auto">
      <pre className="min-w-max pb-16 pt-3 font-mono text-[12.5px] leading-[1.6]">
        {lines.map((l, i) => {
          const on = range && i + 1 >= range[0] && i + 1 <= range[1];
          return (
            <div key={i} ref={on && i + 1 === range![0] ? first : undefined} className={cn("flex px-4 hover:bg-muted/40", on && "bg-voice/10 hover:bg-voice/15")}>
              <span className="w-10 shrink-0 select-none pr-4 text-right text-muted-foreground/50 tabular-nums">{i + 1}</span>
              <code>{l || " "}</code>
            </div>
          );
        })}
      </pre>
    </div>
    <StageDock label="File">
      <span className="flex items-center gap-1.5 px-2 font-mono text-[11.5px]" title={a.name}>
        <CodeIcon size={13} className="shrink-0" />
        {lines.length} lines
      </span>
    </StageDock>
    </div>
  );
}

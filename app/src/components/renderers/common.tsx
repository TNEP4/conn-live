// Shared by the renderers: load an artifact's text (refetched on every version), resolve relative image paths
// under /artifacts/, the Markdown body, and the highlight box (view.stage.highlight).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { withVersion } from "@/lib/api";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Markdown } from "../markdown";

// B34, 10 Dec: the last text read per artifact URL. A tab switch remounts the view; it starts from what it showed last
// (no skeleton flash, no layout settling) and the fetch below brings it up to date. Never another artifact's text.
const TEXTS = new Map<string, string>();
const remember = (url: string, t: string) => {
  TEXTS.delete(url);
  TEXTS.set(url, t);
  if (TEXTS.size > 40) TEXTS.delete(TEXTS.keys().next().value!);
};

export function useText(a: Artifact) {
  const [text, setText] = useState<string | null>(() => TEXTS.get(a.url) ?? null);
  const [url, setUrl] = useState(a.url);
  if (url !== a.url) {
    // the same view on another artifact: drop the old text at once (stale content), use the new one's if known
    setUrl(a.url);
    setText(TEXTS.get(a.url) ?? null);
  }
  useEffect(() => {
    let alive = true;
    fetch(withVersion(a.url, a.version), { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((t) => (remember(a.url, t), alive && setText(t)))
      .catch(() => alive && setText((prev) => prev ?? ""));
    return () => {
      alive = false;
    };
  }, [a.url, a.version]);
  return text;
}

/** `![x](pics/a.png)` -> `![x](/artifacts/pics/a.png)`; absolute, data: and http(s) URLs are left alone. */
/** a path an artifact mentions, resolved under /artifacts/ unless it is absolute */
export const resolveUrl = (u: string) => (/^(https?:|\/|data:|blob:)/.test(u) ? u : `/artifacts/${u.replace(/^\.\//, "")}`);
export const resolveArtifactUrls = (md: string) => md.replace(/(!\[[^\]]*\]\()(?!https?:|\/|data:|blob:)([^)\s]+)/g, "$1/artifacts/$2");

export const DOC_CLASSES =
  "artifact-doc text-[length:var(--doc-size,14.5px)] leading-relaxed text-foreground/85 [&_a]:text-voice [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.9em] [&_h1]:mb-1 [&_h1]:text-[1.8em] [&_h1]:leading-tight [&_h1]:font-semibold [&_h1]:tracking-tight [&_h1]:text-foreground [&_h1+p]:mt-1 [&_h1+p]:text-[0.97em] [&_h1+p]:text-muted-foreground [&_h2]:mb-1.5 [&_h2]:mt-7 [&_h2]:text-[1.1em] [&_h2]:scroll-mt-6 [&_h2]:font-semibold [&_h2]:text-foreground [&_h3]:mt-5 [&_h3]:text-[1em] [&_h3]:scroll-mt-6 [&_h3]:font-semibold [&_h3]:text-foreground [&_hr]:my-6 [&_img]:my-3 [&_img]:max-h-[360px] [&_img]:rounded-lg [&_img]:border [&_li]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre_code]:bg-transparent [&_strong]:font-semibold [&_strong]:text-foreground [&_div:has(>table)]:max-h-none! [&_div:has(>table)]:overflow-y-visible! [&_td]:align-top [&_table]:my-3 [&_table]:w-full [&_table]:text-[0.9em] [&_td]:border-t [&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted-foreground [&_ul]:list-disc [&_ul]:pl-5 [&_li:has(>input[type=checkbox])]:list-none [&_li:has(>input[type=checkbox])]:-ml-5";

/** the reading column of a document */
export const MEASURE = "mx-auto max-w-[calc(var(--doc-size,14.5px)*44)]";

/** While a doc's text loads: a few soft lines in the reading column, faded in after a beat so a quick load shows nothing. */
export function DocLoading() {
  return (
    <div data-doc-loading="" aria-label="Loading" className={cn(MEASURE, "doc-loading flex flex-col gap-3 pt-2")}>
      <p className="h-7 w-1/2 rounded bg-muted/70" />
      <p className="h-4 w-full rounded bg-muted/60" />
      <p className="h-4 w-11/12 rounded bg-muted/60" />
      <p className="h-4 w-2/3 rounded bg-muted/60" />
    </div>
  );
}

export function MarkdownBody({ text, streaming, className, onTask }: { text: string; streaming?: boolean; className?: string; onTask?: (i: number) => void }) {
  const click = onTask && ((e: React.MouseEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (!(t instanceof HTMLInputElement) || !t.hasAttribute("data-task")) return;
    e.preventDefault(); // the new version, not the click, decides what shows
    onTask([...e.currentTarget.querySelectorAll("input[data-task]")].indexOf(t));
  });
  return (
    <div className={cn(DOC_CLASSES, className)} onClick={click}>
      <Markdown streaming={streaming} tasks={!!onTask} fallback={<DocLoading />}>{resolveArtifactUrls(text)}</Markdown>
    </div>
  );
}

/** Flip the i-th task box (`- [ ]` / `- [x]`) in Markdown source, skipping fenced code. */
export function toggleTask(src: string, i: number): string | null {
  let n = -1, fence = false;
  const lines = src.split("\n");
  for (let k = 0; k < lines.length; k++) {
    if (/^\s*(```|~~~)/.test(lines[k])) fence = !fence;
    if (fence) continue;
    const m = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/.exec(lines[k]);
    if (m && ++n === i) {
      lines[k] = m[1] + (m[2] === " " ? "x" : " ") + m[3] + lines[k].slice(m[0].length);
      return lines.join("\n");
    }
  }
  return null;
}

const norm = (s: string) =>
  s
    .replace(/^#+\s*/, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();

/**
 * Draws a soft box behind the section a highlight names ("## Options", "Options", or an element id) inside
 * `root`, and scrolls it into view. The box spans the heading and everything up to the next heading of the
 * same or a higher level.
 */
export function HighlightBox({ root, highlight, deps }: { root: RefObject<HTMLElement | null>; highlight?: string | null; deps: unknown[] }) {
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  // the Markdown renderer loads lazily and diagrams resize: re-measure when the content changes
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const el = root.current;
    if (!el || !highlight) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const bump = () => (clearTimeout(t), (t = setTimeout(() => setTick((n) => n + 1), 60)));
    const mo = new MutationObserver(bump);
    mo.observe(el, { childList: true, subtree: true });
    const ro = new ResizeObserver(bump);
    ro.observe(el);
    return () => (clearTimeout(t), mo.disconnect(), ro.disconnect());
  }, [root, highlight]);
  const scrolled = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || !highlight) return setBox(null);
    const want = norm(highlight);
    const byId = el.querySelector<HTMLElement>(`[id="${CSS.escape(highlight.replace(/^#/, ""))}"]`);
    const heads = [...el.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")];
    const head = byId ?? heads.find((h) => norm(h.textContent || "") === want) ?? heads.find((h) => norm(h.textContent || "").includes(want));
    if (!head) return setBox(null);
    const level = Number(head.tagName[1]) || 6;
    let last: Element = head;
    for (let n = head.nextElementSibling; n; n = n.nextElementSibling) {
      if (/^H[1-6]$/.test(n.tagName) && Number(n.tagName[1]) <= level) break;
      last = n;
    }
    const base = el.getBoundingClientRect().top - el.scrollTop;
    const top = head.getBoundingClientRect().top - base;
    const bottom = last.getBoundingClientRect().bottom - base;
    setBox((prev) => (prev && Math.abs(prev.top - (top - 12)) < 1 && Math.abs(prev.height - (bottom - top + 24)) < 1 ? prev : { top: top - 12, height: bottom - top + 24 }));
    if (scrolled.current !== highlight) {
      scrolled.current = highlight;
      head.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight, tick, ...deps]);
  if (!box) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute -inset-x-4 rounded-xl bg-voice/[0.06] ring-1 ring-voice/30 transition-[top,height] duration-300 animate-in fade-in-0"
      style={{ top: box.top, height: box.height }}
    />
  );
}

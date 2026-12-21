// Links open inside Conn first (contract v1.5, dogfood 8 Dec #5). One decision for every link the room shows:
// chat, deliveries, task results, documents, the transcript.
// - the room's own artifacts focus that artifact; localhost, 127.0.0.1, ::1 and *.ts.net open on the stage on a
//   plain click (they are the human's own tools and machines);
// - any other http(s) link asks first, with "Open in Conn" as the primary button, "Copy link" and "Open in browser"
//   beside it; a site known (or probed) to refuse being framed says so and offers the browser;
// - a link an agent marks for the stage (Markdown title "stage" or "conn") opens on the stage without asking;
// - modified clicks (cmd, ctrl, shift, middle) keep the browser's own behaviour.
import { useSyncExternalStore, type MouseEvent } from "react";
import { doAction } from "./api";
import { getState } from "./store";
import { artifactIn, kindIn, knownUnframable, parseUrl, type LinkKind } from "./link-rules";
import { showToast } from "./toast";

export type { LinkKind } from "./link-rules";
export { knownUnframable, normalizeTyped, STAGE_MARK } from "./link-rules";

const parse = (url: string) => parseUrl(url, location.href);

/** the room's own origins: this page, and its tailnet address when served there */
function roomOrigins(): string[] {
  const out = [location.origin];
  const t = getState().tailnet?.url;
  const u = t ? parseUrl(t) : null;
  if (u) out.push(u.origin);
  return out;
}

export const artifactOf = (url: string) => artifactIn(url, location.href, roomOrigins());
export const linkKind = (url: string): LinkKind => kindIn(url, location.href, roomOrigins());

/** Can this URL be shown on the stage? true / false / null (unknown). Asks the server once per URL (it reads the
 * X-Frame-Options and CSP frame-ancestors headers the browser hides from us), falls back to the host list. */
const framable = new Map<string, Promise<boolean | null>>();
export function canFrame(url: string): Promise<boolean | null> {
  const kind = linkKind(url);
  if (kind === "artifact" || kind === "local" || kind === "tailnet") return Promise.resolve(true);
  if (kind !== "external") return Promise.resolve(false);
  let p = framable.get(url);
  if (!p) {
    p = doAction("artifact.probe_url", { url })
      .then((r) => {
        const v = (r.framable ?? r.result?.framable) as boolean | null | undefined;
        return typeof v === "boolean" ? v : knownUnframable(url) ? false : null;
      })
      .catch(() => (knownUnframable(url) ? false : null));
    framable.set(url, p);
  }
  return p;
}

/** open on the stage: a room artifact is focused, anything else becomes (or brings forward) a URL tab */
export async function openInConn(url: string, title?: string) {
  const art = artifactOf(url);
  try {
    if (art) await doAction("artifact.open", { name: art });
    else {
      const abs = parse(url)?.href ?? url;
      await doAction("artifact.open_url", { url: abs, ...(title ? { title: title.slice(0, 120) } : {}) });
    }
  } catch (e) {
    showToast({ text: `Could not open it in Conn: ${String((e as Error).message || e).replace(/^\d+ [^:]*: /, "")}`, tone: "error" });
  }
}

export function openInBrowser(url: string) {
  window.open(parse(url)?.href ?? url, "_blank", "noopener,noreferrer");
}

export async function copyLink(url: string) {
  try {
    await navigator.clipboard.writeText(parse(url)?.href ?? url);
    showToast({ text: "Link copied" });
  } catch {
    showToast({ text: "Could not copy the link", tone: "error" });
  }
}

/* ------------------------------------------------------------------ the "Open in Conn?" prompt */

export type LinkPrompt = { url: string; title?: string };
let prompt: LinkPrompt | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function promptLink(url: string, title?: string) {
  prompt = { url, title };
  emit();
}
export const promptNow = () => prompt;
export function closeLinkPrompt() {
  prompt = null;
  emit();
}
export function useLinkPrompt(): LinkPrompt | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => prompt,
    () => prompt,
  );
}

/**
 * The click handler every link in the room uses. Returns without touching the event when the browser should
 * handle it (a modified click, a non-http link).
 */
export function onLinkClick(e: MouseEvent<HTMLElement>, url: string, opts: { title?: string; stage?: boolean } = {}) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const kind = linkKind(url);
  if (kind === "other") return;
  e.preventDefault();
  if (opts.stage || kind !== "external") void openInConn(url, opts.title);
  else promptLink(url, opts.title);
}

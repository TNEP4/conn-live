// What to render for an artifact. The file name decides (contract: "Artifact conventions rendered specially"),
// the server's `kind` breaks ties. Sidecars (<slug>.json beside <slug>.png) are metadata, never tabs.
import type { Artifact } from "./types";

export type RenderKind = "board" | "markdown" | "ladder" | "choices" | "mermaid" | "image" | "svg" | "html" | "code" | "url" | "app";

const IMAGE = /\.(png|jpe?g|gif|webp|avif)$/i;
export const isImageName = (n: string) => IMAGE.test(n);

/** localhost / 127.0.0.1 / [::1], any port */
export function isLocalUrl(u: string) {
  try {
    const h = new URL(u, location.href).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
  } catch {
    return false;
  }
}

export function renderKind(a: Artifact): RenderKind {
  const n = a.name.toLowerCase();
  if (a.kind === "app") return "app";
  if (a.kind === "board" || n.endsWith(".excalidraw")) return "board";
  if (n.endsWith(".choices.json") || a.kind === "choices") return "choices";
  if (n.endsWith(".ladder.md") || a.kind === "ladder") return "ladder";
  if (n.endsWith(".mmd") || n.endsWith(".mermaid") || a.kind === "mermaid") return "mermaid";
  if (n.endsWith(".svg") || a.kind === "svg") return "svg";
  if (IMAGE.test(n) || a.kind === "image") return "image";
  if (a.kind === "url" || n.endsWith(".url")) return isLocalUrl(a.url) && /^https?:/i.test(a.url) && !a.url.startsWith(location.origin) ? "app" : "url";
  if (n.endsWith(".html") || n.endsWith(".htm") || a.kind === "html") return "html";
  if (n.endsWith(".md") || n.endsWith(".markdown") || a.kind === "markdown") return "markdown";
  return "code";
}

const stem = (n: string) => n.replace(/\.[^.]+$/, "");

/** <slug>.json next to <slug>.<image>: the generation / attribution sidecar */
export function isSidecar(a: Artifact, all: Artifact[]) {
  const n = a.name.toLowerCase();
  if (!n.endsWith(".json") || n.endsWith(".choices.json")) return false;
  const s = stem(n);
  return all.some((b) => b !== a && IMAGE.test(b.name) && stem(b.name.toLowerCase()) === s);
}

let memo: { all: Artifact[]; out: Artifact[] } | null = null;
export function visibleArtifacts(all: Artifact[]): Artifact[] {
  if (memo?.all === all) return memo.out;
  const out = all.filter((a) => !a.archived && !isSidecar(a, all)); // v1.10: archived ones leave the tab bar
  memo = { all, out };
  return out;
}

/** "/artifacts/q3.png" -> "/artifacts/q3.json" */
export const sidecarUrl = (url: string) => url.split("?")[0].replace(/\.[^./]+$/, ".json");

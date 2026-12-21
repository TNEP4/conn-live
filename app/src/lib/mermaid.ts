// Mermaid, loaded only when a diagram is on screen (its own chunk). Used by *.mmd artifacts and, through a
// Streamdown diagram plugin, by fenced ```mermaid blocks in Markdown.
import type { DiagramPlugin } from "streamdown";

type Mermaid = typeof import("mermaid").default;
let loading: Promise<Mermaid> | null = null;
export const loadMermaid = () => (loading ??= import("mermaid").then((m) => m.default));

const font = '"Geist Variable", ui-sans-serif, system-ui, sans-serif';
let n = 0;

export async function renderMermaid(source: string, dark: boolean): Promise<string> {
  const m = await loadMermaid();
  m.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "neutral", fontFamily: font });
  const { svg } = await m.render(`fl-mmd-${++n}`, source);
  return svg;
}

/** Streamdown asks for a mermaid instance synchronously; this one loads the library on first render. */
export const mermaidPlugin: DiagramPlugin = {
  name: "mermaid",
  type: "diagram",
  language: "mermaid",
  getMermaid(config) {
    let cfg = config || {};
    return {
      initialize(c) {
        cfg = c;
      },
      async render(id, source) {
        const m = await loadMermaid();
        const dark = document.documentElement.classList.contains("dark");
        m.initialize({ ...cfg, theme: dark ? "dark" : "neutral", startOnLoad: false, securityLevel: "strict", fontFamily: font } as Parameters<Mermaid["initialize"]>[0]);
        return m.render(id, source);
      },
    };
  },
};

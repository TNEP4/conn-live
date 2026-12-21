// Streamdown (and its Markdown pipeline) loads on first use: chat and documents are rarely on screen at
// the start of a call. Until it arrives, the text shows as plain pre-wrapped text, so nothing jumps.
import { lazy, Suspense, type ReactNode } from "react";
import { mermaidPlugin } from "@/lib/mermaid";
import { ConnLink } from "./link-dialog";
import { useStore } from "@/lib/store";

const load = () => import("streamdown");
const Streamdown = lazy(() => load().then((m) => ({ default: m.Streamdown })));
/** fetched once the room is up, so the first document never waits for it */
export const preloadMarkdown = () => void load().catch(() => {});

// links: Conn's own Open in Conn flow (lib/links.ts) replaces Streamdown's "Open external link?" dialog
const LINKS_OFF = { enabled: false };
const COMPONENTS = { a: ConnLink };
// task-list boxes the reader can tick (9 Dec test): GFM renders them disabled; a doc that can be written turns them on
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const TaskBox = ({ node, disabled, ...p }: React.InputHTMLAttributes<HTMLInputElement> & { node?: unknown }) =>
  p.type === "checkbox" ? <input {...p} onChange={() => {}} data-task className="mr-1.5 size-3.5 cursor-pointer accent-[var(--director,#D97757)] align-[-2px]" /> : <input {...p} disabled={disabled} />;
const TASK_COMPONENTS = { a: ConnLink, input: TaskBox };

/** A vault page's YAML frontmatter (--- key: value ... ---) is metadata, never shown as a paragraph (10 Dec). */
export const stripFrontmatter = (md: string) => {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(md);
  return m && /^[A-Za-z_][\w-]*\s*:/m.test(m[1]) ? md.slice(m[0].length).replace(/^\s*\n/, "") : md;
};

/** `components`: more element overrides (the chat's agent tags); keep the object stable (a module constant) */
export function Markdown({ children, streaming, tasks, fallback, components }: { children: string; streaming?: boolean; tasks?: boolean; fallback?: ReactNode; components?: Record<string, unknown> }) {
  const dark = useStore((s) => s.dark); // diagrams re-render in the new theme
  return (
    <Suspense fallback={fallback ?? <div className="whitespace-pre-wrap">{stripFrontmatter(children)}</div>}>
      <Streamdown
        key={dark ? "dark" : "light"} parseIncompleteMarkdown={!!streaming} plugins={{ mermaid: mermaidPlugin }} controls={{ mermaid: false }}
        linkSafety={LINKS_OFF} components={components ? { ...(tasks ? TASK_COMPONENTS : COMPONENTS), ...components } : tasks ? TASK_COMPONENTS : COMPONENTS}>
        {stripFrontmatter(children)}
      </Streamdown>
    </Suspense>
  );
}

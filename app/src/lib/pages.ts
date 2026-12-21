// Pages (B99): what the server pushes about an .html artifact while it is on screen. A page being written arrives in
// pieces (SSE `page`, each with its offset); a control that changed arrives as the whole state (SSE `page-state`).
import { doAction } from "./api";

export type PageDraft = { text: string; by?: string };
export type PageState = { state: Record<string, string | number>; control?: string; by?: string };
type Hear = { draft?: (d: PageDraft) => void; state?: (s: PageState) => void };

const drafts = new Map<string, PageDraft>();
const ears = new Map<string, Set<Hear>>();
const tell = (name: string, f: (h: Hear) => void) => ears.get(name)?.forEach(f);

export function pageFromServer(m: { name: string; at: number; text: string; by?: string }) {
  const d = drafts.get(m.name);
  if (m.at !== 0 && (!d || d.text.length !== m.at)) return void catchUp(m.name); // joined in the middle, or missed a piece
  const next = { text: m.at === 0 ? m.text : d!.text + m.text, by: m.by };
  drafts.set(m.name, next);
  tell(m.name, (h) => h.draft?.(next));
}
async function catchUp(name: string) {
  const r = await doAction("artifact.page", { name }).catch(() => null);
  if (!r?.writing) return;
  const d = { text: String(r.html ?? ""), by: r.by as string | undefined };
  drafts.set(name, d);
  tell(name, (h) => h.draft?.(d));
}
export const pageStateFromServer = (m: { name: string } & PageState) => tell(m.name, (h) => h.state?.(m));
export const draftOf = (name: string) => drafts.get(name);
export const endDraft = (name: string) => void drafts.delete(name);
export function hearPage(name: string, h: Hear) {
  const s = ears.get(name) ?? new Set<Hear>();
  ears.set(name, s.add(h));
  return () => void s.delete(h);
}

/** a roster colour (`var(--voice)`, a mix) as a plain one: a page's frame does not have the app's variables */
export function plainColor(c: string) {
  const s = document.createElement("span");
  s.style.color = c;
  document.body.append(s);
  const out = getComputedStyle(s).color;
  s.remove();
  return out;
}

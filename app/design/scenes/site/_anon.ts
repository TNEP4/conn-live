// Marketing shots: the recorded room's human goes by "You", never a real name. Import this before <Room>.
import { room } from "../../harness/room";
import made from "../../fixtures/s18-board.json";

const anon = (s: string) => s.replace(/\bNic's\b/g, "Your").replace(/\bNic\b/g, "You");
// in place: the harness server holds references into the room (its files), so every object stays the same object
const scrub = (o: Record<string, any>) => {
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (typeof v === "string") o[k] = anon(v);
    else if (v && typeof v === "object") scrub(v);
    const a = anon(k);
    if (a !== k) { o[a] = o[k]; delete o[k]; }
  }
};
scrub(room);

/** the S18 naming board, its human renamed too (header, byline and vote initials) */
export function useNamingBoard() {
  const content = JSON.parse((made as { content: string }).content);
  for (const e of content.elements) {
    if (typeof e.text === "string") {
      const t = e.text === "Ni" ? "You" : anon(e.text);
      if (t !== e.text) { e.text = t; if (typeof e.originalText === "string") e.originalText = t; }
    }
  }
  (room.files as Record<string, string>)["board.excalidraw"] = JSON.stringify(content);
}
/** a fresh board version, so no cached copy of the recorded board is reused */
export const freshBoard = (h: Record<string, any>) => { h.artifacts = h.artifacts.map((a: Record<string, any>) => (a.id === "board.excalidraw" ? { ...a, version: 18 } : a)); };

/** the shot waits for the whiteboard: Excalidraw is its own chunk, and the view fits (or eases) after it draws */
export function holdShot(ms: number) {
  let until = 0;
  (window as unknown as { __mvPosterBusy: () => number }).__mvPosterBusy = () => {
    if (!document.querySelector(".excalidraw canvas")) return 1;
    if (!until) until = Date.now() + ms;
    return Date.now() < until ? 1 : 0;
  };
}

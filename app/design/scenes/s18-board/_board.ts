// The S18 board: four sections of the Test 6 naming room, laid out by the room's sections helper (server/board.mjs),
// recorded by fixtures/s18-board.mjs. Import this before <Room>: the board file the frame serves is this one.
import { room } from "../../harness/room";
import made from "../../fixtures/s18-board.json";

export const BOARD = made as { content: string; sections: { id: string; title: string; number: number; bounds: { x: number; y: number; width: number; height: number } }[]; cast: { id: string; name: string; color: string; initial: string }[] };
(room.files as Record<string, string>)["board.excalidraw"] = BOARD.content;
// a fresh version, so no cached copy of the recorded board is reused
export const before = (h: Record<string, any>) => { h.artifacts = h.artifacts.map((a: Record<string, any>) => (a.id === "board.excalidraw" ? { ...a, version: 18 } : a)); };

/** the shot waits for the board: Excalidraw is its own chunk, and the view fits (or eases) after it draws. Marver's
 *  settle pass waits while a frame reports itself busy; this frame is busy until `ms` after the board's canvas is up. */
export function holdShot(ms: number) {
  let until = 0;
  (window as unknown as { __mvPosterBusy: () => number }).__mvPosterBusy = () => {
    if (!document.querySelector(".excalidraw canvas")) return 1;
    if (!until) until = Date.now() + ms;
    return Date.now() < until ? 1 : 0;
  };
}

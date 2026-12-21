// Hold (dogfood #35): one press freezes the room without breaking anything. The voice stops mid-word, the mic stops
// sending, the host stops auto-answering and nothing queued starts; the realtime sessions, the director, jobs and the
// timer keep running, and everything that lands meanwhile goes into the voice's context. Resume restores the mic as it
// was and stays quiet until the human speaks. Button in the dock, Cmd/Ctrl+. anywhere.
import { getState, setState } from "../store";
import { refreshInstructions, setMuted } from "./index";
import * as scheduler from "./scheduler";
import { holdByHuman } from "../ui";

let mutedBefore = false;

export function setHeld(on: boolean) {
  const st = getState();
  if (on === st.held || st.conn !== "live") return;
  if (on) {
    mutedBefore = st.muted;
    setState({ held: true });
    scheduler.interrupt("stop");
    scheduler.dropUnsolicited();
    for (const s of scheduler.sessions.values()) if (s.host) s.setAutoResponse(false);
    setMuted(true);
  } else {
    setState({ held: false });
    for (const s of scheduler.sessions.values()) if (s.host) s.setAutoResponse(true);
    setMuted(mutedBefore);
    void refreshInstructions(); // what changed while held is in context; nobody speaks until the human does
  }
}

export const toggleHeld = () => setHeld(!getState().held);

window.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key !== ".") return;
  e.preventDefault();
  holdByHuman(!getState().held); // v1.10: reported, so the agents know the room is paused
});

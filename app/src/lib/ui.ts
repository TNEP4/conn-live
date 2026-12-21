// The human's own controls, driven by anyone (contract v1.10, agent-native parity). The server keeps what it knows
// (ui.get) and pushes SSE `ui` when someone else changes it; the controlling tab obeys (the mic and the hold live
// here). The human's own clicks report through ui.set, so the agents read the truth.
import { doAction } from "./api";
import { isHuman, nameOf } from "./roster";
import { getState, setState, setTheme, type ThemePref } from "./store";
import { showToast } from "./toast";
import { createEchoes } from "./clock-echo";
import type { ArchivedEntry, Artifact, UiState } from "./types";
import { setMuted, stopSpeech } from "./voice";
import { setHeld } from "./voice/hold";

/** Tell the room what the human just did themselves (fire and forget: the local change already happened). */
export function reportUi(patch: { mute?: boolean; hold?: boolean; theme?: ThemePref; stop?: boolean; clock?: boolean }) {
  if (getState().control === "other") return;
  doAction("ui.set", patch).catch((e) => console.warn("ui.set not reported", e));
}

/** The human presses Stop: cut here at once, and the room knows it was Stop, not talk, so nothing is said again. */
export function stopByHuman() {
  stopSpeech();
  reportUi({ stop: true });
}

/** The human mutes or unmutes themselves (the dock, the pill, M). */
export function muteByHuman(muted: boolean) {
  setMuted(muted);
  reportUi({ mute: muted });
}

/** S23 B306: the human opens or closes the clock's pop-up: this tab at once, then the room (agents read it in ui.get). */
export function clockByHuman(open: boolean) {
  setState({ clockOpen: open });
  if (getState().control !== "other") clockEchoes.sent(open); // S23 review: only this tab's own echo is skipped
  reportUi({ clock: open });
}
const clockEchoes = createEchoes<boolean>();

/** The human picks a theme (Settings): this device at once, then the room. */
export function themeByHuman(pref: ThemePref) {
  setTheme(pref);
  reportUi({ theme: pref });
}

/** A snapshot (boot, reconnect): the room's theme if someone set one, and whether the human was muted. */
export function uiFromSnapshot(ui: UiState | undefined) {
  if (!ui) return;
  if (ui.theme && ui.theme !== getState().themePref) setTheme(ui.theme);
  if (getState().conn !== "live") setState({ muted: !!ui.muted }); // a muted human comes back muted
  // a hold lives in a tab: this tab reloaded, so it is not held any more; say so (an observer is refused, harmlessly)
  if (ui.held && !getState().held) doAction("ui.set", { hold: false }).catch(() => {});
  setState({ clockOpen: !!ui.clock }); // S23 B306: the clock's pop-up is the room's, as anyone left it
}

/** SSE `ui`: an agent or a voice changed the human's controls. */
export function uiFromServer(msg: { mute?: boolean; hold?: boolean; theme?: ThemePref; stop?: boolean; clock?: boolean; by: string; reason?: string | null; ui?: UiState }) {
  if (msg.theme) setTheme(msg.theme); // every tab follows the room's theme
  const st = getState();
  const own = isHuman(msg.by);
  // S23 B306: anyone opens or closes the clock's pop-up and every tab follows; the human's own click is already applied
  // in the tab that made it (its echo would undo a quick second click). S23 review: only that tab's echo is skipped, by
  // what it sent (lib/clock-echo.ts): a click in another tab, both still free before the call, applies here too
  if (typeof msg.clock === "boolean" && !(own && clockEchoes.skip(msg.clock))) setState({ clockOpen: msg.clock });
  if (st.control === "other" || own) {
    // a watching tab mirrors the state; the human's own click was already applied where it happened
    if (st.control === "other" && msg.ui) setState({ muted: msg.ui.muted });
    return;
  }
  const who = nameOf(msg.by);
  const why = msg.reason ? `: ${msg.reason}` : "";
  if (typeof msg.mute === "boolean") {
    setMuted(msg.mute);
    showToast({
      who: msg.by,
      text: msg.mute ? `${who} muted you${why}` : `${who} unmuted you${why}`,
      action: msg.mute ? { label: "Unmute", kind: "plain", run: () => muteByHuman(false) } : { label: "Mute", kind: "plain", run: () => muteByHuman(true) },
    });
  }
  if (typeof msg.hold === "boolean" && st.conn === "live") {
    setHeld(msg.hold);
    if (msg.hold) showToast({ who: msg.by, text: `${who} paused the room${why}`, action: { label: "Resume", kind: "plain", run: () => holdByHuman(false) } });
  }
  if (msg.stop) stopSpeech();
}

/** The human pauses or resumes the room (the dock, Cmd+.). */
export function holdByHuman(on: boolean) {
  setHeld(on);
  if (getState().held === on) reportUi({ hold: on });
}

/** Archive an artifact (the tab's menu) or bring it back (the Archived menu, the Assets list). */
export async function archiveArtifact(a: Pick<Artifact, "id" | "name">, on: boolean, label = a.name) {
  try {
    await doAction("artifact.archive", { name: a.id, on });
    if (on) showToast({ text: `Archived ${label}. It stays in Assets > Archived.`, action: { label: "Undo", kind: "undo", run: () => void archiveArtifact(a, false, label) } });
  } catch (e) {
    showToast({ text: `Could not ${on ? "archive" : "bring back"} ${label}: ${(e as Error).message.replace(/^\d+ [^:]*: /, "")}`, tone: "error" });
  }
}

/** SSE `archived`: someone else archived a tab the human could see; say so, with Undo. */
export function archivedFromServer(msg: { archived: ArchivedEntry[]; name?: string; on?: boolean; by?: string }) {
  if (!msg.name || !msg.by || isHuman(msg.by) || getState().control === "other") return;
  if (msg.on) showToast({ who: msg.by, text: `${nameOf(msg.by)} archived ${msg.name}`, action: { label: "Undo", kind: "undo", run: () => void archiveArtifact({ id: msg.name!, name: msg.name! }, false) } });
}

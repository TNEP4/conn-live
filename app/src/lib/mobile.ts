// Phones (contract v1.3, "Mobile audio"): audio unlocked from a tap, the screen kept on during a call, and what
// happens when the page goes to the background. The phone layout itself is components/phone.tsx.
import { useSyncExternalStore } from "react";
import { audioCtx, directorAudio, hasAudioCtx, voiceAudio } from "./audio";
import { getIds } from "./roster";
import { getState, setState, subscribe } from "./store";

/* ------------------------------------------------------------------ the phone layout breakpoint */

const NARROW = "(max-width: 639px)";
const mq = typeof matchMedia !== "undefined" ? matchMedia(NARROW) : null;
/** true on a phone-sized viewport (narrower than 640 CSS px) */
export function useNarrow() {
  return useSyncExternalStore(
    (l) => (mq?.addEventListener("change", l), () => mq?.removeEventListener("change", l)),
    () => !!mq?.matches,
    () => false,
  );
}

/* ------------------------------------------------------------------ audio unlock */

// 0.05 s of silence as a WAV data URI: what a media element plays once from a tap so later play() calls are allowed
const SILENT = (() => {
  const n = 1200; const b = new Uint8Array(44 + n * 2); const v = new DataView(b.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 24000, true); v.setUint32(28, 48000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  let s = ""; b.forEach((x) => (s += String.fromCharCode(x)));
  return `data:audio/wav;base64,${btoa(s)}`;
})();

const primed = new WeakSet<HTMLAudioElement>();
function prime(el: HTMLAudioElement) {
  if (primed.has(el) || el.srcObject || (el.src && el.src !== SILENT) || !el.paused) return;
  primed.add(el);
  el.src = SILENT;
  el.play()
    .then(() => {
      if (el.src !== SILENT || el.srcObject) return; // a clip or the voice took it meanwhile: never load() over it
      el.pause();
      el.removeAttribute("src");
      el.load();
    })
    .catch(() => primed.delete(el)); // try again on the next tap
}

/** From a tap (call it first thing in the handler, before any await): resume Web Audio, play a silent buffer through
 *  it, and prime the director's clip element and the host voice's element so they may play later without a tap. */
export function unlockAudio() {
  try {
    const ctx = audioCtx();
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, 22050);
    src.connect(ctx.destination);
    src.start(0);
    prime(directorAudio);
    prime(voiceAudio(getIds().host));
  } catch (e) {
    console.warn("audio unlock", e);
  }
}
const unlocked = () => hasAudioCtx() && audioCtx().state === "running" && primed.has(directorAudio);
// the first activating gesture anywhere unlocks; iOS can suspend the context again (a call, the lock screen), so the
// listener stays until it runs and is re-armed when the page comes back
const ACTIVATING = ["pointerup", "touchend", "click", "keydown"] as const;
function onGesture() {
  unlockAudio();
  if (unlocked()) ACTIVATING.forEach((t) => removeEventListener(t, onGesture, true));
}
const arm = () => ACTIVATING.forEach((t) => addEventListener(t, onGesture, { capture: true, passive: true }));
arm();

/* ------------------------------------------------------------------ the screen stays on during a call */

type Sentinel = { release: () => Promise<void>; released?: boolean; addEventListener?: (t: string, f: () => void) => void };
let lock: Sentinel | null = null;
let wanting = false;
async function syncWakeLock() {
  const want = getState().conn === "live" && document.visibilityState === "visible";
  if (want === wanting && (!want || lock)) return;
  wanting = want;
  const wl = (navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<Sentinel> } }).wakeLock;
  if (!wl) return;
  if (want && !lock) {
    try {
      lock = await wl.request("screen");
      lock.addEventListener?.("release", () => (lock = null));
      if (!wanting) void lock.release().catch(() => {}); // the call ended while asking
    } catch {
      lock = null; // battery saver, or not allowed: the screen may dim, nothing else changes
    }
  } else if (!want && lock) {
    const l = lock;
    lock = null;
    await l.release().catch(() => {});
  }
}
let lastConn = getState().conn;
subscribe(() => {
  const c = getState().conn;
  if (c !== lastConn) {
    lastConn = c;
    void syncWakeLock();
  }
});

/* ------------------------------------------------------------------ background and lock */

let hiddenAt = 0;
let onVisible: (() => void) | null = null;
/** what to do when the page is visible again after being hidden (set by voice/index.ts: check the call) */
export const setOnVisible = (fn: () => void) => (onVisible = fn);
let onStreamWake: (() => void) | null = null;
/** reopen the event stream at once (set by live.ts) */
export const setOnStreamWake = (fn: () => void) => (onStreamWake = fn);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    hiddenAt = Date.now();
    void syncWakeLock();
    return;
  }
  void syncWakeLock();
  if (!hiddenAt) return;
  hiddenAt = 0;
  if (getState().sse !== "open") onStreamWake?.();
  if (hasAudioCtx() && audioCtx().state !== "running") {
    void audioCtx().resume().catch(() => {});
    arm();
  }
  onVisible?.();
});

/** the microphone error in plain words (getUserMedia's DOMException names) */
export function micError(e: unknown): string | null {
  const name = (e as { name?: string })?.name;
  if (!navigator.mediaDevices?.getUserMedia) return "The microphone needs a secure page: open the room's https address (on a phone, the ts.net link).";
  if (!(e as { fromMic?: boolean })?.fromMic) return null;
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Microphone blocked. Allow it for this site (iPhone: Settings > Apps > Safari > Microphone; Chrome: the icon left of the address > Permissions), then press Join.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone found. Plug one in or pick another in Settings > Audio, then press Join.";
  if (name === "NotReadableError" || name === "AbortError") return "The microphone is busy in another app (a call?). Close it, then press Join.";
  return null;
}

export const markPaused = (text: string) => setState({ conn: "paused", connError: text });

/** The provider refused for a reason a person can act on, in plain words; null for anything else. */
export function refusedFor(e: unknown): string | null {
  const t = String((e as Error)?.message || e);
  if (/spend_limit|spend limit/i.test(t)) return "OpenAI's spending limit for this project is reached. Raise it in OpenAI's settings, under Limits, then join again.";
  if (/insufficient_quota|exceeded your current quota/i.test(t)) return "The OpenAI account has no credit left. Add some in OpenAI's billing settings, then join again.";
  if (/invalid_api_key|incorrect api key/i.test(t)) return "OpenAI does not accept this room's key. Run conn-live doctor to check it.";
  return null;
}

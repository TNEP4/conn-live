// How often the room draws what moves by itself (B134). Pure (no DOM), so it is tested without a browser.
//
// The browser asks for a frame as often as the screen refreshes: 60 times a second, 120 on a ProMotion screen. Nothing in
// the room needs more than 60, and an orb at rest (its lines breathing over six seconds, its shadows turning once a
// minute) looks the same at 30. Every picture skipped is a large canvas the GPU does not paint, and the backdrop blur
// over it does not recompute.

/** a voice, a spring on its way, a bead going round: as smooth as the eye asks */
export const ACTIVE_FPS = 60;
/** an orb at rest, away, done or asking: slow motion only */
export const AMBIENT_FPS = 30;
/** the logo beside the name: a breath so slow that fifteen pictures a second are plenty */
export const LOGO_FPS = 15;
/** a frame may come this early and still count (the browser's clock wobbles by a millisecond or two) */
const SLACK_S = 0.004;

/** A pacer: `due(t, fps)` says whether a picture is due at time `t` (seconds) for this many pictures a second, and when it
 *  is, counts it as drawn. Pictures keep to a grid of deadlines 1/fps apart (review P2: restarting the interval at each
 *  frame drawn, less the slack, drifted: 45 a second on a 90 Hz screen), so any refresh rate gives the pace asked for, or
 *  its own rate when that is slower. The first frame is always due; after a long gap the grid starts again from there. */
export function pacer() {
  let next = -Infinity;
  return {
    due(t: number, fps: number) {
      if (t < next - SLACK_S) return false;
      const every = 1 / fps;
      next = next === -Infinity || t - next >= every ? t + every : next + every;
      return true;
    },
    /** draw at the next frame whatever the pace (a state changed) */
    now() { next = -Infinity; },
  };
}

/** Write a style value only when it changed: the same height written again still costs a style pass. */
export function writer() {
  const seen = new WeakMap<object, Record<string, string>>();
  return (el: { style: { setProperty(key: string, value: string): void } }, key: string, value: string) => {
    let m = seen.get(el);
    if (!m) seen.set(el, (m = {}));
    if (m[key] === value) return false;
    m[key] = value;
    el.style.setProperty(key, value);
    return true;
  };
}

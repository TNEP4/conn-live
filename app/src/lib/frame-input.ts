// When did the human last use a frame whose own script we do not believe (Codex review of round 5, 4)? Nothing the frame
// says is asked. The browser gives the room one fact a script cannot make: `navigator.userActivation.isActive` turns on
// at a real click, tap or key anywhere in the tab, frames included, and off LASTS ms after the last one. So:
//   it turns on, and the room's own document saw no input: that input was in a frame, now;
//   it turns off: the last input was LASTS ms ago; if the room's document had none that late, it was in a frame, then.
// Which frame: the one with the focus (and, with other frames around, the one under the pointer). What is unclear does not
// count. Clicks between the two edges are placed by the second one; a wheel never shows, no browser tells the room about it.
export const LASTS = 5000;
const TICK = 100;

/** the two edges, without a browser: feed it the flag and the room's own inputs; -> how long ago the frame was used, or null */
export function inputEdges() {
  let was = false, own = -Infinity;
  return {
    own: (now: number) => void (own = now),
    tick(active: boolean, now: number): number | null {
      if (active === was) return null;
      was = active;
      const at = active ? now : now - LASTS;
      return at > own + 3 * TICK ? now - at : null;
    },
  };
}

/** calls `used(ago)` when the human used this frame, `ago` ms back */
export function watchFrameInput(frame: () => HTMLIFrameElement | null, used: (ago: number) => void) {
  const ua = navigator.userActivation;
  if (!ua) return () => {}; // an older browser: nothing can be known, so nothing counts
  const edges = inputEdges();
  const own = (e: Event) => e.isTrusted && edges.own(performance.now());
  const kinds = ["pointerdown", "pointerup", "mousedown", "touchend", "keydown"];
  kinds.forEach((k) => addEventListener(k, own, true));
  edges.tick(ua.isActive, performance.now());
  if (ua.isActive) edges.own(performance.now()); // the click that opened this page was not one in it
  const t = setInterval(() => {
    const ago = edges.tick(ua.isActive, performance.now());
    const f = frame();
    if (ago === null || !f || document.activeElement !== f) return;
    const others = [...document.querySelectorAll("iframe")].some((x) => x !== f && x.offsetParent);
    if (!others || f.matches(":hover")) used(Math.round(ago));
  }, TICK);
  return () => (clearInterval(t), kinds.forEach((k) => removeEventListener(k, own, true)));
}

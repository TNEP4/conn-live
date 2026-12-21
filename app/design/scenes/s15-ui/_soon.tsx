import { useEffect } from "react";

/** Run `f` once `sel` is on the page (the harness's `then` waits 350 ms, and a shot can come before it ends). Bounded: past
 *  `ms` (a phone frame hides the composer) it stops looking and says so in the console, never polling for the frame's life. */
export function Soon({ sel, f, ms = 3000 }: { sel: string; f: () => void | Promise<void>; ms?: number }) {
  useEffect(() => {
    let done = false;
    const until = Date.now() + ms;
    const look = () => {
      if (done) return;
      if (document.querySelector(sel)) { done = true; void f(); }
      else if (Date.now() > until) { done = true; console.warn(`design frame: ${sel} never showed (this viewport may not draw it)`); }
      else setTimeout(look, 20);
    };
    look();
    return () => void (done = true);
  }, []);
  return null;
}

// B279 (17 Dec, Test 7, 17:57, test screenshot images/150): the tour controls now hide until the pointer is over the stage,
// so the top bar carries a small cue of where the tour is, beside the agenda pill: "Alpha presents · 7/23 · waiting".
// And the status pill above the orbs is gone while the orbs show (each orb already wears its own status): only with the
// orbs hidden (the orb minimised to the top bar) does a pill say what is in flight.
// Pure, no imports: the unit tests load it as TypeScript (test/s19-tour.test.mjs).

type Tour = { status: string; at: number; n: number; slide?: number; slides?: number; inserted?: boolean };

/** "Alpha presents · 7/23 · waiting": who presents, where (the deck's slide, else the step), and why it is still (a
 *  playing tour says nothing more). null when no tour runs. */
export function tourCue(w: Tour | null | undefined, name: string): string | null {
  if (!w || w.status === "done" || w.status === "stopped") return null;
  const where = w.slide ? `${w.slide}/${w.slides ?? w.slide}` : `${w.at + 1}/${w.n}`;
  const state = w.status === "waiting" ? "waiting" : w.status === "paused" ? "paused" : w.status === "starting" ? "starting" : w.inserted ? "an answer" : null;
  return [`${name} presents`, where, state].filter(Boolean).join(" · ");
}

/** The pill of handoffs in flight: only when the orbs are hidden (orb minimised); the orbs say it themselves otherwise */
export const taskPillShown = (orb: "full" | "side" | "mini") => orb === "mini";

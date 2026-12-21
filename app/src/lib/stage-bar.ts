// The stage bar (design board stage-bar, option B, 15 Dec): one slot at the foot of the stage, filled by weight. A
// view proposal first (a chip: the agent's orb, a three-word ask, Apply, Not now), then the tour (its words and back /
// play / next / stop), then the page on show (a web tab or a local app: its host and page). The page never takes room
// of its own while a tour runs: Back, Reload, Copy, Open and Type another address sit behind the "..." at the bar's end.
// Pure, no imports: the unit tests load it as TypeScript (test/stage-dock.test.mjs).

/** What fills the bar, left to right. `null`: nothing to show, no bar. */
export type BarPart = "tour" | "address" | "proposal" | "more";
export function barParts({ tour, page, proposal }: { tour: boolean; page: boolean; proposal: boolean }): BarPart[] | null {
  const parts: BarPart[] = [];
  if (tour) parts.push("tour");
  else if (page) parts.push("address");
  if (proposal) parts.push("proposal");
  if (page) parts.push("more");
  return parts.length ? parts : null;
}

/** B279 (17 Dec, Test 7, 17:57, a test screenshot: the bar covered the slide): a bar that carries only the tour (its words
 *  and back / play / next / stop, the page's "..." with it) stays out of sight until the pointer is over the stage, and
 *  fades in and out; a proposal waits for an answer, so a bar with one always shows. The top bar keeps a small cue of
 *  where the tour is (lib/tour-cue.ts). */
export const revealOnHover = (parts: BarPart[] | null) => !!parts && parts.includes("tour") && !parts.includes("proposal");

/** B228 (Test 5, 13:46:01: the proposal chip wore a divider with nothing before it): a part leads with a divider only
 *  when another part sits before it on the bar. */
export const dividerBefore = (parts: BarPart[] | null, part: BarPart) => !!parts && parts.indexOf(part) > 0;

/** Every pane's own pill (a split's Swap and Close, a page's version, an edge-to-edge tab's buttons) rides above the bar
 *  whenever the bar shows anything, the pane whose address it holds included: the bar is centred on the stage and a
 *  pill at the right of a half-width pane ends right under it (review P1, 15 Dec). */
export const pillsLifted = (s: { tour: boolean; page: boolean; proposal: boolean }) => barParts(s) !== null;

/** A proposal in a few words, as a question: "Close the split?". `what` is the server's summary ("closing the split
 *  (hides checklist.html)") or the app's own words for the change ("opened signup-flow.mmd"). The full sentence stays
 *  in the chip's tooltip. */
export function proposalAsk(what: string): string {
  const w = what.replace(/\s*\(hides [^)]*\)\s*$/i, "").replace(/\s+/g, " ").trim();
  const rules: [RegExp, (m: RegExpExecArray) => string][] = [
    [/^clos(?:ing|ed) the split\b/i, () => "Close the split?"],
    [/^the (\S+) (?:layout|view)$/i, (m) => `Switch to ${m[1]}?`],
    [/^switched to the (\S+) view$/i, (m) => `Switch to ${m[1]}?`],
    [/^went back to the call$/i, () => "Back to the call?"],
    [/^(?:a layout change|changed the layout)$/i, () => "Change the layout?"],
    [/^zoom(?:ed)? into (.+)$/i, (m) => `Zoom into ${m[1]}?`],
    [/^zoom(?:ed)? (?:back )?out$/i, () => "Zoom back out?"],
    [/^make the text (bigger|smaller)$/i, (m) => `${m[1][0].toUpperCase()}${m[1].slice(1)} text?`],
    [/^(?:point at|highlighted) (.+)$/i, (m) => `Point at ${m[1]}?`],
    [/^clear the highlight$/i, () => "Clear the highlight?"],
    [/^put (.+) beside .+$/i, (m) => `Show ${m[1]} beside?`],
    [/^(?:opened|show) (.+)$/i, (m) => `Show ${m[1]}?`],
    [/^\S+$/, (m) => `Show ${m[0]}?`], // a tab: "signup-flow.mmd"
  ];
  for (const [re, say] of rules) {
    const m = re.exec(w);
    if (m) return say(m);
  }
  return w ? `${w[0].toUpperCase()}${w.slice(1)}?` : "Change the view?";
}

/** "localhost:4809" and "site-artsy" for http://localhost:4809/#/b/site-artsy?f=home-hero: the host, and the page's own
 *  name when it has one (a Marver board, the last part of the path). `full` is the address without its scheme. */
export function addressParts(url: string): { host: string; page: string; full: string } {
  const full = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  let u: URL | null = null;
  try {
    u = new URL(url);
  } catch {
    /* a bare address */
  }
  if (!u) return { host: full.split(/[/?#]/)[0] || full, page: "", full };
  const host = u.host.replace(/^www\./, "");
  const last = (path: string) => path.split(/[?]/)[0].split("/").filter(Boolean).pop() ?? "";
  // a hash route (#/b/site-artsy) names the page better than the path does
  const page = (u.hash.startsWith("#/") ? last(u.hash.slice(1)) : "") || last(u.pathname);
  return { host, page: decodeURIComponentSafe(page), full };
}

function decodeURIComponentSafe(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

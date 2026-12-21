import { propose, Room } from "../../harness/room";

export const meta = { title: "Built: a tour running, a proposal waiting", viewport: "laptop", description: "Option B in the real app: a canvas split with a page, Alpha's tour waiting, Claude's suggestion as a chip inside the one bar at the stage's foot. The page's address is behind the ..." };

// a Marver canvas on the stage, as a web tab: the harness serves any localhost address from the recorded page
const canvas = { id: "site-artsy.url", name: "site-artsy.url", kind: "url", url: "http://localhost:4809/#/b/site-artsy?f=home-hero", version: 1, writer: "claude", title: "The wedding site", at: new Date().toISOString() };
const tour = { id: "w1", by: "alpha", at: 1, n: 7, status: "waiting", pace: "wait", title: "The wedding site" };

export default () => (
  <Room
    orb="mini"
    stage="full"
    tab="site-artsy.url"
    beside="pricing-page.html"
    before={(h) => { h.artifacts.push(canvas); }}
    state={{ floorHolder: "alpha", walkthrough: tour as never }}
    then={async (ui) => { await ui.wait(400); propose("director", "closing the split (hides pricing-page.html)"); }}
  />
);

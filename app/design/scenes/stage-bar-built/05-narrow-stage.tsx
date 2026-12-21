import { propose, Room } from "../../harness/room";

export const meta = { title: "Built: a narrow stage", viewport: "tablet", description: "Review P1 (15 Dec): Work on a tablet leaves the stage about 260 px. The bar wraps, the tour on one line, the proposal and the ... on the next; the words shrink, never a button." };

const canvas = { id: "site-artsy.url", name: "site-artsy.url", kind: "url", url: "http://localhost:4809/#/b/site-artsy?f=home-hero", version: 1, writer: "director", title: "The wedding site", at: new Date().toISOString() };
const tour = { id: "w1", by: "alpha", at: 1, n: 7, status: "waiting", pace: "wait", title: "The wedding site" };

export default () => (
  <Room orb="side" stage="open" tab="site-artsy.url" before={(h) => { h.artifacts.push(canvas); }} state={{ floorHolder: "alpha", walkthrough: tour as never }}
    then={async (ui) => { await ui.wait(400); propose("director", "closing the split (hides pricing-page.html)"); }} />
);

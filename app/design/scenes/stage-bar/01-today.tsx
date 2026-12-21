import { propose, Room } from "../../harness/room";

export const meta = { title: "Today: three things at the bottom", viewport: "laptop", description: "The real app (Nic, 15 Dec): a canvas on the full stage, a tour waiting, and Claude's view suggestion. The URL pill, the tour bar and the toast stacked at the foot. It boots the app as it is, so since option B was built it shows the one bar (stage-bar-built has its states)." };

// a Marver canvas on the stage, as a web tab: the harness serves any localhost address from the recorded page
const canvas = { id: "site-artsy.url", name: "site-artsy.url", kind: "url", url: "http://localhost:4809/#/b/site-artsy?f=home-hero", version: 1, writer: "claude", title: "The wedding site", at: new Date().toISOString() };
const tour = { id: "w1", by: "alpha", at: 1, n: 7, status: "waiting", pace: "wait", title: "The wedding site", inserted: true };

export default () => (
  <Room
    orb="mini"
    stage="full"
    tab="site-artsy.url"
    before={(h) => { h.artifacts.push(canvas); }}
    state={{ floorHolder: "alpha", walkthrough: tour as never }}
    then={async (ui) => { await ui.wait(500); propose("director", "closing the split (hides checklist.html)"); }}
  />
);

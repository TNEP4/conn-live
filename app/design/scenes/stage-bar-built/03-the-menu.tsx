import { Room } from "../../harness/room";

export const meta = { title: "Built: the ... holds the page", viewport: "laptop", description: "Option B in the real app: a tour on a canvas, the ... open. Back, Reload, Copy the address, Open in the browser, Type another address, under the full address." };

const canvas = { id: "site-artsy.url", name: "site-artsy.url", kind: "url", url: "http://localhost:4809/#/b/site-artsy?f=home-hero", version: 1, writer: "claude", title: "The wedding site", at: new Date().toISOString() };
const tour = { id: "w1", by: "alpha", at: 1, n: 7, status: "waiting", pace: "wait", title: "The wedding site" };

export default () => (
  <Room orb="mini" stage="full" tab="site-artsy.url" before={(h) => { h.artifacts.push(canvas); }} state={{ floorHolder: "alpha", walkthrough: tour as never }}
    then={async (ui) => { await ui.wait(400); await ui.click("The page: address"); }} />
);

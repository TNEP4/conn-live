import { propose, Room } from "../../harness/room";

export const meta = { title: "Built: typing an address, a proposal lands", viewport: "laptop", description: "Review P2 (15 Dec): while an address is typed in the bar, a proposal that lands stays in sight beside the field." };

const canvas = { id: "site-artsy.url", name: "site-artsy.url", kind: "url", url: "http://localhost:4809/#/b/site-artsy?f=home-hero", version: 1, writer: "director", title: "The wedding site", at: new Date().toISOString() };

export default () => (
  <Room orb="mini" stage="full" tab="site-artsy.url" before={(h) => { h.artifacts.push(canvas); }}
    then={async (ui) => { await ui.wait(400); await ui.click("Address:"); await ui.wait(200); propose("director", "opened pricing-page.html", { hides: false, text: "Claude wants to show pricing-page.html" }); }} />
);

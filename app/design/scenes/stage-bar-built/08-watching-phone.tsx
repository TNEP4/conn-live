import { propose, Room } from "../../harness/room";

export const meta = { title: "Built: a watching phone, a proposal", viewport: "mobile", description: "Review P2 (15 Dec): a phone that only watches the room cannot apply a proposal. Apply keeps it, and the chip says so with Take over, in the sheet that covers the strip." };

const canvas = { id: "site-artsy.url", name: "site-artsy.url", kind: "url", url: "http://localhost:4809/#/b/site-artsy?f=home-hero", version: 1, writer: "director", title: "The wedding site", at: new Date().toISOString() };

export default () => (
  <Room stage="open" orb="side" tab="site-artsy.url" conn="ready" state={{ control: "other" }} before={(h) => { h.artifacts.push(canvas); }}
    then={async (ui) => { await ui.click(/^Stage/); await ui.wait(300); propose("director", "the focus layout (hides the chat)"); await ui.wait(200); await ui.click("Apply:"); }} />
);

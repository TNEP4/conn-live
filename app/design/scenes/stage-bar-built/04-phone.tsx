import { propose, Room } from "../../harness/room";

export const meta = { title: "Built: the phone's stage", viewport: "mobile", description: "Option B on the phone: the stage sheet on a canvas, a proposal waiting. The same bar, no tour (the phone never had one): the address, the chip, the ..." };

const canvas = { id: "site-artsy.url", name: "site-artsy.url", kind: "url", url: "http://localhost:4809/#/b/site-artsy?f=home-hero", version: 1, writer: "claude", title: "The wedding site", at: new Date().toISOString() };

export default () => (
  <Room stage="open" orb="side" tab="site-artsy.url" before={(h) => { h.artifacts.push(canvas); }}
    then={async (ui) => { await ui.click(/^Stage/); await ui.wait(300); propose("director", "the focus layout (hides the chat)"); }} />
);

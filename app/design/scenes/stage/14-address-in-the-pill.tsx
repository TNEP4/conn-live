import { Room } from "../../harness/room";

export const meta = { title: "A web address, in the stage bar", viewport: "laptop", description: "B123, then option B of the stage-bar board (15 Dec): a web tab's address lives in the bar at the stage's foot; click it to type another. Back, Reload, Copy, Open and Type another address are behind its ..." };

// an outside page from a recorded fixture (fixtures/web-page.ts), so the frame needs no network
const tab = { id: "example-pricing.url", name: "example-pricing.url", kind: "url", url: "https://example.com/pricing", version: 1, writer: "neon", title: "Example Notes pricing", at: new Date().toISOString() };

export default () => <Room orb="mini" stage="full" tab="example-pricing.url" before={(h) => { h.artifacts.push(tab); }} then={async (ui) => { await ui.wait(700); await ui.click("Address:"); }} />;

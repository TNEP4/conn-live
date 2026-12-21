import { Room } from "../../harness/room";

export const meta = { title: "Two side by side, narrow", viewport: "tablet", description: "B123: in a narrow split each pill fits its pane and wraps rather than cut a control off; the web tab's address is in the stage bar, its pane keeps Swap and Close." };

// an outside page from a recorded fixture (fixtures/web-page.ts), so the frame needs no network
const tab = { id: "example-pricing.url", name: "example-pricing.url", kind: "url", url: "https://example.com/pricing/plans-and-features-for-teams", version: 1, writer: "neon", title: "Example Notes pricing", at: new Date().toISOString() };

export default () => <Room orb="mini" stage="full" tab="pricing-page.html" beside="example-pricing.url" before={(h) => { h.artifacts.push(tab); }} />;

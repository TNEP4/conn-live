import { Room } from "../../harness/room";

export const meta = { title: "Your local app", viewport: "laptop", description: "Anything on localhost opens as an app, its address in the bar at the stage's foot (Reload and Open behind its ...)." };

export default () => <Room orb="mini" stage="full" tab="local-app.url" before={(h) => { h.artifacts.push({ id: "local-app.url", name: "local-app.url", kind: "app", url: "http://localhost:3000/pricing", version: 1, writer: "alpha", title: "Pricing app", at: new Date().toISOString() }); }} />;

import { Room } from "../../harness/room";

export const meta = { title: "Built: a canvas on the left of a split", viewport: "laptop", description: "Review P1 (15 Dec): the canvas's own pane keeps Close this side and the corner button; they ride above the bar, never under its centre." };

const canvas = { id: "site-artsy.url", name: "site-artsy.url", kind: "url", url: "http://localhost:4809/#/b/site-artsy?f=home-hero", version: 1, writer: "director", title: "The wedding site", at: new Date().toISOString() };

export default () => <Room orb="mini" stage="full" tab="site-artsy.url" beside="pricing-page.html" before={(h) => { h.artifacts.push(canvas); }} />;

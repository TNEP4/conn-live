import { Room } from "../../harness/room";

export const meta = { title: "Built: just a canvas", viewport: "laptop", description: "Option B in the real app: no tour, no proposal. The bar is the host and the page, then the ...; nothing else sits on the canvas." };

const canvas = { id: "site-artsy.url", name: "site-artsy.url", kind: "url", url: "http://localhost:4809/#/b/site-artsy?f=home-hero", version: 1, writer: "claude", title: "The wedding site", at: new Date().toISOString() };

export default () => <Room orb="mini" stage="full" tab="site-artsy.url" before={(h) => { h.artifacts.push(canvas); }} />;

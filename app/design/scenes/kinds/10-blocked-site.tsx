import { Room } from "../../harness/room";

export const meta = { title: "A site that refuses", viewport: "laptop", description: "Some sites cannot be shown inside another app." };

export default () => <Room orb="mini" stage="full" tab="repo.url" before={(h) => { h.artifacts.push({ id: "repo.url", name: "repo.url", kind: "url", url: "https://github.com/about", version: 1, writer: "neon", title: "GitHub", at: new Date().toISOString() }); }} />;

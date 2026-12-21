import { Room } from "../../harness/room";

export const meta = { title: "A brand new room", viewport: "laptop", description: "No documents, no chat, no agents but Claude." };

export default () => <Room panel="open" panelTab="chat" conn="ready" before={(h) => { h.artifacts = []; h.chat = []; h.events = []; h.agenda = []; h.meeting = { ...h.meeting, budget_min: null, now: null, items: [], outcomes: {} }; }} state={(s) => ({ startedAt: undefined, config: { ...s.config, participants: (s.config.participants as { id: string }[]).filter((x) => !["alpha", "neon"].includes(x.id)) } })} />;

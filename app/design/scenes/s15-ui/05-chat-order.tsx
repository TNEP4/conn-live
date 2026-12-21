import { Room } from "../../harness/room";

export const meta = { title: "B200 and B201: the chat in post order, no tool rows", viewport: "laptop", description: "Nic asked Neon in the chat; Neon's card started at 08:55:25, Claude wrote at 08:55:33, Neon answered at 08:55:43 (pushed as the server pushes it). The answer sits last, where it was posted, and shows no shell rows (they stay in Telemetry)." };

const at = (hms: string) => `2026-12-17T${hms}.000Z`;
const card = { id: "job-j9", who: "neon", via: "chat" as const, job: "j9", asked: "human" as const };
const SHELL = "shell: /bin/zsh -lc cat ~/.codex/conn-live-agent.md";

export default () => (
  <Room
    panel="open"
    panelTab="chat"
    before={(h) => {
      h.chat = [
        { id: "c-ask", time: at("08:55:20"), who: "human", via: "chat", text: "**@Neon** what does Notion charge for a team?" },
        { ...card, time: at("08:55:25"), text: "Working on: Notion team price", status: "running", steps: [{ label: SHELL, state: "running" }] },
        { id: "c-dir", time: at("08:55:33"), who: "director", via: "chat", text: "While Neon looks: the brief already has three plans." },
      ];
    }}
    pushes={[{ ...card, time: at("08:55:43"), text: "Notion Plus is $10 a seat a month, billed yearly; Business is $15.", status: "done", steps: [{ label: SHELL, state: "done" }, { label: "web: notion pricing", state: "done" }] }]}
  />
);

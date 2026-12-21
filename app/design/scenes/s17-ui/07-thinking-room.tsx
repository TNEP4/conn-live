import { Room } from "../../harness/room";

export const meta = { title: "B230: a room card is thinking, then its answer", viewport: "laptop", description: "A card for an ask in the room reads the same way: thinking and three dots in the agent's colour, one message line high, until its answer replaces it (or it leaves, when the agent said the answer aloud). Its tool rows stay in Telemetry." };

const at = (s: number) => new Date(Date.now() - s * 1000).toISOString();

export default () => (
  <Room
    panel="open"
    panelTab="chat"
    before={(h) => {
      h.chat = [
        { id: "r1", time: at(90), who: "human", via: "chat", text: "@Neon what do similar apps charge for a yearly plan?" },
        { id: "job-j3", time: at(80), who: "neon", via: "chat", task: "t3", text: "Most show two or three plans; the yearly price is usually a quarter lower per month.", status: "done", asked: "human" },
        { id: "r3", time: at(30), who: "human", via: "chat", text: "@Alpha draft the checklist from the agenda." },
        { id: "job-j4", time: at(28), who: "alpha", via: "chat", text: "Working on: the checklist from the agenda", job: "j4", status: "running", asked: "human", steps: [{ label: "Read agenda.md", state: "done" }, { label: "Writing the checklist", state: "running" }] },
      ];
    }}
  />
);

import { Room } from "../../harness/room";

export const meta = { title: "Today: chat in the side panel", viewport: "laptop", description: "The real app (Nic, 15 Dec): every written line, an agent's answer or the agenda moving, lands in the chat panel beside the stage. The agenda's moves arrive from \"system\" with an empty grey avatar." };

const at = (s: number) => new Date(Date.now() - s * 1000).toISOString();

export default () => (
  <Room
    orb="mini"
    stage="open"
    tab="pricing-page.html"
    panel="open"
    panelTab="chat"
    before={(h) => {
      h.chat.push(
        { id: "x1", who: "system", time: at(240), text: "Agenda: closed 5. Feedback: the hero photo stays, the headline gets shorter." },
        { id: "x2", who: "director", time: at(200), text: "Done. The headline is one line now: **Lina & Omar, Marrakech**. See [the wedding site](http://localhost:4809/#/b/site-artsy?f=home-hero)." },
        { id: "x3", who: "system", time: at(150), text: "Agenda: back on 5. Feedback" },
        { id: "x4", who: "alpha", time: at(90), text: "Back on feedback: you wanted to see the rooms page once more.", spoken: true },
        { id: "x5", who: "director", time: at(30), text: "Looks good." },
      );
    }}
  />
);

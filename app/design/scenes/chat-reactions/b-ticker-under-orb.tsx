import { ChatCircleTextIcon, GlobeIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Caption, Case, CLAUDE, cn, EventRow, FloorPill, Label, Orb, OrbRoom, Page } from "./_mock";

export const meta = { title: "B. A short ticker under the orb", viewport: "monitor", description: "Option B (Nic, 15 Dec): in orb layout, what an agent writes runs as a short ticker under its orb, three lines at most, the oldest fading out. Long messages fold to one line and Open in chat." };

/** one line of the ticker: the older, the fainter */
function Line({ age = 0, children }: { age?: number; children: ReactNode }) {
  return <div className={cn("max-w-[320px] truncate text-center leading-snug", age === 0 ? "text-[13.5px] text-foreground" : "text-[12.5px] text-muted-foreground")} style={{ opacity: [1, 0.7, 0.4][age] }}>{children}</div>;
}
export function Ticker({ children }: { children: ReactNode }) { return <div className="flex w-[320px] flex-col items-center gap-1">{children}</div>; }

/** a long message, folded to one line: its first words, its link, the way to the rest */
function Folded() {
  return (
    <div className="flex w-[340px] flex-col items-center gap-1.5">
      <div className="max-w-full truncate text-[13.5px]">I tried three headlines on the hero. The one-line...</div>
      <div className="flex items-center gap-2 text-[12px]">
        <span className="flex items-center gap-1.5 rounded-full border bg-muted/50 px-2 py-0.5"><GlobeIcon size={12} className="text-muted-foreground" />The wedding site</span>
        <span className="flex items-center gap-1 font-medium"><ChatCircleTextIcon size={13} />Open in chat</span>
        <span className="text-muted-foreground">4 more lines</span>
      </div>
    </div>
  );
}

export default () => (
  <Page title="B. A short ticker under the orb" line="In orb layout every agent already has its name and state under its orb. What it writes runs there too, as a short ticker: three lines at most, the newest at the bottom, the oldest fading away. Room events run under Conn's orb in the same place, as muted rows.">
    <div className="flex gap-12">
      <div>
        <Label>In the room: Claude has written three times, the agenda just moved</Label>
        <OrbRoom
          doing={{ director: "done", wedding: "reading" }}
          notes={{ director: "Delivered", wedding: "Reading the rooms page" }}
          under={{
            director: <Ticker><Line age={2}>On it.</Line><Line age={1}>The hero photo keeps its full height.</Line><Line>Done. The headline is one line now.</Line></Ticker>,
            conn: <Ticker><EventRow className="justify-center">closed 5. Feedback: the hero photo stays</EventRow></Ticker>,
          }}
        />
        <Caption className="max-w-[1100px]">No bubbles, no panel: text set like captions, in the agent's place. Each line leaves after about 20 seconds or when a fourth arrives. Conn's ticker carries the room's own events (the agenda moving), one muted row with the agenda icon and who did it.</Caption>
      </div>
      <div className="flex w-[660px] flex-col gap-6">
        <Case label="Three lines at most, the oldest fades">
          <div className="flex flex-col items-center">
            <Orb m={CLAUDE} size={64} doing="done" label note="Delivered" />
            <div className="mt-2"><Ticker><Line age={2}>On it.</Line><Line age={1}>The hero photo keeps its full height.</Line><Line>Done. The headline is one line now.</Line></Ticker></div>
          </div>
        </Case>
        <Case label="A long message folds to its first line" caption="The first words, the link as a chip you can click right there, and Open in chat for the rest: the panel opens on this message.">
          <div className="flex flex-col items-center">
            <Orb m={CLAUDE} size={64} label note="Delivered" doing="done" />
            <div className="mt-2"><Folded /></div>
          </div>
        </Case>
        <Case label="With a canvas on stage: one line under the floor pill" caption="When the stage is open the orbs are small and in the top bar: the ticker shrinks to its newest line, under the pill, and goes after 6 seconds." h={120}>
          <div className="flex justify-center"><FloorPill under={{ director: <div className="w-max max-w-[420px] rounded-full border bg-background/95 px-3 py-1 text-[13px] shadow-sm"><span className="font-medium" style={{ color: CLAUDE.color }}>Claude</span> Done. The headline is one line now.</div> }} doing={{ director: "done" }} /></div>
        </Case>
      </div>
    </div>
  </Page>
);

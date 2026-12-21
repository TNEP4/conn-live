import { ListChecksIcon, SpeakerHighIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import type { Member } from "@/lib/roster";
import { AgendaPill, CLAUDE, cn, EventRow, Label, Orb, WEDDING } from "./_mock";

export const meta = { title: "Room events: \"system\" messages vs event rows", viewport: "laptop", description: "Nic, 15 Dec: no messages from \"system\". The agenda moving becomes one muted row with the agenda icon and who did it; agents' own lines stay theirs." };

/** a chat message, as chat.tsx draws one */
function Msg({ m, time, spoken, children }: { m: Member | "system"; time: string; spoken?: boolean; children: ReactNode }) {
  const sys = m === "system";
  return (
    <article className="flex gap-3">
      {sys ? <span className="size-7 shrink-0 rounded-full bg-muted" /> : <span className="shrink-0"><Orb m={m} size={28} /></span>}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 text-[13px]">
          <span className={cn("font-semibold", sys && "text-muted-foreground")} style={sys ? undefined : { color: m.color }}>{sys ? "system" : m.name}</span>
          {spoken && <span className="text-muted-foreground">said aloud</span>}
          <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/70">{time}</span>
        </div>
        {spoken ? (
          <div className="mt-1 flex items-start gap-1.5 text-[13px] italic leading-relaxed text-muted-foreground"><SpeakerHighIcon size={13} weight="fill" className="mt-[3px] shrink-0 opacity-70" />{children}</div>
        ) : <div className="mt-1 text-[14px] leading-relaxed">{children}</div>}
      </div>
    </article>
  );
}

/** the same moment as an event: no avatar, no name line; the icon sits where avatars sit */
function Event({ time, children }: { time: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 text-[12.5px] text-muted-foreground">
      <span className="grid w-7 shrink-0 place-items-center"><ListChecksIcon size={15} /></span>
      <span className="min-w-0 flex-1 leading-snug">{children}</span>
      <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/70">{time}</span>
    </div>
  );
}

const Claude1 = () => <Msg m={CLAUDE} time="13:32">Done. The headline is one line now: <b>Lina &amp; Omar, Marrakech</b>. See <u>the wedding site</u>.</Msg>;
const Claude2 = () => <Msg m={CLAUDE} time="13:34" spoken>Back on feedback: you wanted to see the rooms page once more.</Msg>;
const Wedding1 = () => <Msg m={WEDDING} time="13:35">Six photos in one row now, and Lodge 7 is wider.</Msg>;

function Panel({ children }: { children: ReactNode }) {
  return <div className="w-[400px] space-y-5 rounded-[14px] border bg-card px-5 py-5">{children}</div>;
}

export default () => (
  <div className="h-screen w-screen overflow-hidden bg-background px-12 py-9 text-foreground antialiased">
    <h1 className="text-[26px] font-semibold tracking-tight">Room events: not a message from "system"</h1>
    <p className="mt-1.5 max-w-[1000px] text-[14px] leading-relaxed text-muted-foreground">A message is someone talking; an event is something that happened. Today the agenda's moves arrive as messages from "system", with an empty grey avatar, and weigh as much as Claude's answers. Proposed: one muted row, the agenda icon in the avatar's place, the one who did it named in the sentence.</p>
    <div className="mt-7 flex gap-10">
      <div>
        <Label>Today</Label>
        <Panel>
          <Msg m="system" time="13:31">Agenda: closed 5. Feedback: the hero photo stays, the headline gets shorter.</Msg>
          <Claude1 />
          <Msg m="system" time="13:33">Agenda: back on 5. Feedback</Msg>
          <Claude2 />
          <Wedding1 />
        </Panel>
      </div>
      <div>
        <Label>Proposed: event rows</Label>
        <Panel>
          <Event time="13:31"><span className="font-medium text-foreground/80">Conn</span> closed 5. Feedback: the hero photo stays, the headline gets shorter.</Event>
          <Claude1 />
          <Event time="13:33"><span className="font-medium text-foreground/80">Conn</span> moved back to 5. Feedback</Event>
          <Claude2 />
          <Wedding1 />
        </Panel>
      </div>
      <div className="w-[380px] pt-7 text-[13px] leading-relaxed text-muted-foreground">
        <div className="font-medium text-foreground">The rule</div>
        <ul className="mt-2 list-disc space-y-1.5 pl-4">
          <li>An event names its actor: <span className="text-foreground">Conn</span> closed, <span className="text-foreground">Nic</span> parked, <span className="text-foreground">Claude</span> added. Never "system", never "Agenda:".</li>
          <li>One line, muted, no avatar, no name header. The agenda icon sits in the avatar's column, so the eye skips it.</li>
          <li>A click opens that agenda item.</li>
          <li>Agents' own lines stay theirs, with their orb and colour, written or said aloud.</li>
        </ul>
        <div className="mt-6 font-medium text-foreground">The same row by the orbs</div>
        <p className="mt-1">In each option the row shows where the room's eye is, not in a panel:</p>
        <div className="mt-3 space-y-3">
          <div><div className="mb-1 text-[11.5px]">A. Under the agenda pill, then fades</div><div className="w-max rounded-full border bg-background px-3 py-1.5 shadow-sm"><EventRow>closed 5. Feedback</EventRow></div></div>
          <div><div className="mb-1 text-[11.5px]">B. In Conn's ticker, under its orb</div><EventRow>moved back to 5. Feedback</EventRow></div>
          <div><div className="mb-1 text-[11.5px]">C. In the agenda pill itself, for 4 seconds</div><AgendaPill><span className="flex items-center gap-1.5"><ListChecksIcon size={13} className="text-muted-foreground" /><span className="font-medium">Conn</span><span className="text-muted-foreground">closed 5. Feedback</span></span></AgendaPill></div>
        </div>
      </div>
    </div>
  </div>
);

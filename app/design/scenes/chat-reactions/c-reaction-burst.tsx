import { ChatCircleTextIcon, ListChecksIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { AgendaPill, Bubble, Burst, Caption, Case, CLAUDE, Label, LinkChip, NEON, OpenInChat, Orb, Page, StageRoom, WEDDING } from "./_mock";

export const meta = { title: "C. Reactions burst from the orb", viewport: "monitor", description: "Option C (Nic, 15 Dec): a short reply becomes a reaction that rises from the agent's orb and fades; anything longer leaves a badge on the orb and a peek on hover. The agenda pill says its own moves." };

/** a burst: the same emoji three times, larger to smaller, drifting down and away from the orb, fading */
function Spray({ emoji }: { emoji: string }) {
  return (
    <>
      <Burst emoji={emoji} size={26} className="left-1/2 top-[30px] -translate-x-1/2" />
      <Burst emoji={emoji} size={18} className="left-[calc(50%+16px)] top-[62px]" style={{ opacity: 0.55 }} />
      <Burst emoji={emoji} size={13} className="left-[calc(50%-22px)] top-[84px]" style={{ opacity: 0.28 }} />
    </>
  );
}
/** a reaction that has landed: it sits on the orb's shoulder for a while */
const Sticker = ({ emoji }: { emoji: string }) => <span aria-hidden className="absolute -bottom-2 -right-2.5 grid size-[18px] place-items-center rounded-full bg-background text-[11px] leading-none shadow ring-1 ring-border">{emoji}</span>;
/** something longer is waiting: a badge on the orb */
const Badge = () => <span className="absolute -right-2 -top-1.5 flex h-4 items-center gap-0.5 rounded-full bg-foreground px-1 text-[9.5px] font-semibold text-background"><ChatCircleTextIcon size={9} weight="fill" />1</span>;

const AgendaSays = ({ children }: { children: ReactNode }) => <span className="flex items-center gap-1.5"><ListChecksIcon size={13} className="text-muted-foreground" /><span className="font-medium">Conn</span><span className="text-muted-foreground">{children}</span></span>;

const WORDS: [string, string][] = [["Looks good", "👍"], ["Done", "✅"], ["On it", "👀"], ["Not sure", "🤔"], ["Ha", "😄"]];

export default () => (
  <Page title="C. Reactions burst from the orb" line="Most of what agents write in a live room is a nod: looks good, done, on it. Those become a reaction that rises out of the agent's orb and fades, the way a face would answer. Anything longer leaves a badge on the orb; hover it for a peek, click it for the chat.">
    <div className="flex gap-12">
      <div>
        <Label>In the room: Claude says looks good, Neon is on it, Wedding wrote more</Label>
        <StageRoom
          on={{ director: <Spray emoji="👍" />, neon: <Sticker emoji="👀" />, wedding: <Badge /> }}
          doing={{ director: "done" }}
          agenda={<AgendaSays>closed 5. Feedback</AgendaSays>}
        />
        <Caption className="max-w-[1100px]">Claude's "Looks good." is a thumbs up rising from its orb; Neon's "On it." sits on its orb's shoulder; Wedding's longer answer is a badge. The agenda pill says its own move for 4 seconds (who, and what), then goes back to "Now · 4 of 5 done". Every word is still in the chat.</Caption>
      </div>
      <div className="flex w-[660px] flex-col gap-5">
        <Case label="A reaction: rises, holds on the orb, goes">
          <div className="flex items-start justify-around">
            {[{ t: "0 s", s: 26, y: 2, o: 1 }, { t: "0.5 s", s: 22, y: -20, o: 0.9 }, { t: "3 s", s: 0, y: 0, o: 1 }, { t: "8 s", s: -1, y: 0, o: 0 }].map((k) => (
              <div key={k.t} className="flex flex-col items-center gap-3">
                <span className="relative mt-8 grid place-items-center">
                  <Orb m={CLAUDE} size={28} />
                  {k.s > 0 && <Burst emoji="👍" size={k.s} className="left-1/2 -translate-x-1/2" style={{ top: k.y - 6, opacity: k.o }} />}
                  {k.s === 0 && <Sticker emoji="👍" />}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">{k.t}</span>
              </div>
            ))}
          </div>
        </Case>
        <Case label="Short words that become reactions">
          <div className="flex justify-between px-2">
            {WORDS.map(([w, e]) => (
              <div key={w} className="flex flex-col items-center gap-1.5">
                <span className="relative"><Orb m={NEON} size={26} /><Sticker emoji={e} /></span>
                <span className="mt-1 text-[12px] text-muted-foreground">"{w}"</span>
              </div>
            ))}
          </div>
        </Case>
        <Case label="Anything longer: a badge, a peek on hover, then the chat" caption="The peek shows two lines and the link. Open in chat opens the panel on this message. The badge stays until you read it, so nothing is lost when you look away.">
          <div className="flex items-start gap-8">
            <span className="relative mt-2 ml-4"><Orb m={WEDDING} size={28} /><Badge /></span>
            <Bubble m={WEDDING} w={360} tail="left" className="-ml-4 mt-0">
              <span className="line-clamp-2">The rooms page now has all six photos in one row, and the Lodge 7 details are wider. Two questions on the prices:</span>
              <LinkChip title="Rooms page" />
              <OpenInChat more="6 more lines" />
            </Bubble>
          </div>
        </Case>
        <Case label="Room events: the agenda pill says it, for 4 seconds">
          <div className="flex items-center gap-3">
            <AgendaPill><AgendaSays>closed 5. Feedback</AgendaSays></AgendaPill>
            <span className="text-[12px] text-muted-foreground">then</span>
            <AgendaPill />
          </div>
        </Case>
      </div>
    </div>
  </Page>
);

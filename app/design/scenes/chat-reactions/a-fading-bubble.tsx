import { AgendaPill, Bubble, Caption, Case, CLAUDE, EventRow, Label, LinkChip, OpenInChat, Orb, Page, StageRoom } from "./_mock";

export const meta = { title: "A. A bubble by the orb that fades", viewport: "monitor", description: "Option A (Nic, 15 Dec): an agent's written line hangs under its orb in the top bar for a few seconds, then fades into the orb. Long ones show two lines and Open in chat." };

/** an event, as it hangs under the agenda pill: the row on a small pill of its own so it reads over the canvas */
export const EventPill = ({ children }: { children: React.ReactNode }) => <div className="w-max max-w-[420px] rounded-full border bg-background/95 px-3 py-1.5 shadow-sm backdrop-blur"><EventRow>{children}</EventRow></div>;

const Step = ({ t, children }: { t: string; children: React.ReactNode }) => (
  <div className="flex flex-col items-center gap-2.5">
    {children}
    <span className="font-mono text-[11px] text-muted-foreground">{t}</span>
  </div>
);

export default () => (
  <Page title="A. A bubble by the orb that fades" line="When an agent writes something short, it hangs under that agent's orb in the top bar, like a speech bubble, and fades back into the orb after a few seconds. The chat panel stays closed; everything still lands in it, one click away.">
    <div className="flex gap-12">
      <div>
        <Label>In the room: Claude answers, the agenda moves</Label>
        <StageRoom under={{ director: <Bubble m={CLAUDE} timer={0.62}>Done. The headline is one line now.</Bubble>, agenda: <EventPill>closed 5. Feedback: the hero photo stays</EventPill> }} doing={{ director: "done" }} />
        <Caption className="max-w-[1100px]">Claude's line hangs from Claude's orb, the thin line at its foot is the time left (6 seconds, longer for more words; the pointer on it holds it). The agenda's move hangs from the agenda pill as one muted row: the agenda icon, who did it, what moved. No "system", no avatar.</Caption>
      </div>
      <div className="flex w-[660px] flex-col gap-6">
        <Case label="A short line: it shows, it fades, it is in the chat">
          <div className="flex items-start justify-around">
            <Step t="0 s"><Orb m={CLAUDE} size={22} /><Bubble m={CLAUDE} w={170} timer={1}>Looks good.</Bubble></Step>
            <Step t="5 s"><Orb m={CLAUDE} size={22} /><Bubble m={CLAUDE} w={170} opacity={0.4} timer={0.12}>Looks good.</Bubble></Step>
            <Step t="6 s"><span className="relative"><Orb m={CLAUDE} size={22} /><span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-live ring-2 ring-background" /></span><span className="h-[52px] w-[170px] text-center text-[12px] leading-snug text-muted-foreground">Gone; a dot on the orb until you open the chat</span></Step>
          </div>
        </Case>
        <Case label="A long message: two lines, the link, then Open in chat" caption="Never more than two lines and one link chip. The rest is behind Open in chat, which opens the panel scrolled to this message. A long one stays until you look at it (click, or 12 seconds of the pointer away).">
          <div className="flex flex-col items-center gap-2.5">
            <Orb m={CLAUDE} size={22} />
            <Bubble m={CLAUDE} w={340}>
              <span className="line-clamp-2">I tried three headlines on the hero. The one-line version reads best at phone width, and the photo keeps its full height. Here it is:</span>
              <LinkChip />
              <OpenInChat more="4 more lines" />
            </Bubble>
          </div>
        </Case>
        <Case label="Room events: the agenda says what moved, and who moved it">
          <div className="flex flex-col gap-3">
            <div><AgendaPill /><div className="mt-2.5"><EventPill>closed 5. Feedback: the hero photo stays</EventPill></div></div>
            <div><AgendaPill>Now <span className="text-muted-foreground">· 3 of 5 done</span></AgendaPill><div className="mt-2.5"><EventPill>moved back to 5. Feedback</EventPill></div></div>
          </div>
        </Case>
      </div>
    </div>
  </Page>
);

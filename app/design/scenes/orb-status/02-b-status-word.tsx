import { OptionPage, useLight } from "./_kit";
import { B, B_PALETTE, VERDICT } from "./_options";

export const meta = { title: "b. A status word, coloured per state", viewport: "monitor", description: "Under each name, one word for what it is doing, in a colour per state rather than per agent: grey at rest, blue while working, violet for an unread line, amber while it waits for you. The most urgent state wins the line." };

function Palette() {
  const light = useLight();
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
      <span className="text-muted-foreground">The inks:</span>
      {B_PALETTE.map((p) => <span key={p.text} className="font-medium" style={{ color: p.ink(light) }}>{p.text}</span>)}
      <span className="text-muted-foreground">· one line, most urgent first: waiting, speaking, unread, working, listening, idle</span>
    </div>
  );
}

export default () => (
  <OptionPage
    letter="b"
    title={VERDICT.b.title}
    line="The words under the name carry the colour, not the orb. Grey says nothing needs you, blue says busy, violet says a line you have not read, amber says it waits on you. The orb keeps its own colour for who it is; the word's colour is what it is doing."
    opt={B}
    good={VERDICT.b.good}
    bad={VERDICT.b.bad}
    extra={<Palette />}
  />
);

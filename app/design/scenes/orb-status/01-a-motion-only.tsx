import { OptionPage } from "./_kit";
import { A, VERDICT } from "./_options";

export const meta = { title: "a. Motion and glow only", viewport: "monitor", description: "No dot and no status words: each state is only the orb's own rings and light (the app's LivingOrb). A missed chat line leaves the orb entirely and shows as a count on a Chat button in the dock." };

export default () => (
  <OptionPage
    letter="a"
    title={VERDICT.a.title}
    line="Nothing is added to the orb. Its own motion carries the state: rings that answer a voice for speaking, a slow orbit for working, a calm breathe at rest, amber while it waits for you. The name stays, the status line goes. A line you missed is counted on a Chat button in the dock, never on an orb."
    opt={A}
    good={VERDICT.a.good}
    bad={VERDICT.a.bad}
    extra={<p className="text-[13px] leading-relaxed text-muted-foreground">The Chat button is new in the dock (today chat lives behind the panel toggle). Its count is every unread line in the room; clicking it opens the chat at the first one.</p>}
  />
);

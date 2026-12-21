import { O, PR, ALPHA } from "./_m";

export const meta = { title: "Today: the badge", viewport: "laptop", description: "Before. \"Presentation · ● Rec\" beside the title, and a red dot on the clock whenever the call is live." };

export default () => <O dials={PR} state={ALPHA} />;

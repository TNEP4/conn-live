import { O, W, Gone, NO_PILL, QUIET_DOT } from "./_m";

export const meta = { title: "A · Working, not recording", viewport: "laptop", description: "No badge. The clock's dot goes grey: a red dot now means one thing, recording." };

export default () => <><O dials={W} /><Gone css={NO_PILL + QUIET_DOT} /></>;

import { O, PR, ALPHA, Gone, NO_PILL, REC_DOT } from "./_m";

export const meta = { title: "A · Recording", viewport: "laptop", description: "Recording is the only dial you can see: the clock's dot turns red. The floor (presentation) shows nowhere; you hear it." };

export default () => <><O dials={PR} state={ALPHA} /><Gone css={NO_PILL + REC_DOT} /></>;

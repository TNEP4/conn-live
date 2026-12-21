import { O, Gone, byText, NO_PILL, QUIET_DOT } from "./_m";

export const meta = { title: "Muted: said once", viewport: "laptop", description: "Only the mic button says it, where you unmute. Conn is not muted, so nothing under Conn changes." };

export default () => <><O state={{ muted: true }} /><Gone css={NO_PILL + QUIET_DOT} els={[() => byText("Muted"), () => byText("You're muted · the agents keep talking")]} /></>;

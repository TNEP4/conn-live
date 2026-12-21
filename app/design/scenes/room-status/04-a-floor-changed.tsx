import { O, P, Gone, At, byText, ink, NO_PILL, QUIET_DOT } from "./_m";

export const meta = { title: "A · The floor just changed", viewport: "laptop", description: "When anyone changes the floor (you, the director, Conn), one quiet line under Conn for 4 seconds, then nothing." };

export default () => (
  <>
    <O dials={P} />
    <Gone css={NO_PILL + QUIET_DOT} />
    <At at={() => byText("Conn")} place={(r) => ({ left: r.left + r.width / 2, top: r.bottom + 24, transform: "translateX(-50%)" })}>
      <div style={{ whiteSpace: "nowrap", fontSize: 13, color: ink.mute }}>Presentation now · the agents wait to be asked</div>
    </At>
  </>
);

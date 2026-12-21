import { O, says, Gone, At, byText, ink, NO_PILL, QUIET_DOT } from "./_m";

const LINE = "and then the other thing is that people on the team plan would want to";
export const meta = { title: "Still hearing you: a Done at the end of your words", viewport: "laptop", description: "Keep the escape hatch (noise can hold your turn open), drop the line. A small Done sits where your words end." };

export default () => (
  <>
    <O timers={{ 15000: 30 }} state={{ humanTalking: true, turns: [{ ...says("human", ""), interim: LINE }] }} />
    <Gone css={NO_PILL + QUIET_DOT} els={[() => byText("Still hearing youDone")]} />
    <At at={() => { const r = document.createRange(); const e = byText(LINE, "body"); if (!e) return null; r.selectNodeContents(e); const rs = r.getClientRects(); const last = rs[rs.length - 1]; return last ? ({ getBoundingClientRect: () => last } as unknown as Element) : null; }} place={(r) => ({ left: r.right + 14, top: r.top + r.height / 2, transform: "translateY(-50%)" })}>
      <span style={{ display: "inline-flex", alignItems: "center", height: 24, padding: "0 10px", borderRadius: 99, border: `1px solid ${ink.line}`, background: ink.bg, fontSize: 12, fontWeight: 500, color: ink.fg }}>Done</span>
    </At>
  </>
);

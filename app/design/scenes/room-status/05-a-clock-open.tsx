import { O, PR, ALPHA, Gone, At, ink, NO_PILL, REC_DOT } from "./_m";

const seg = (on: boolean) => ({ height: 26, padding: "0 9px", borderRadius: 7, fontSize: 12, fontWeight: 500, background: on ? ink.fg : "transparent", color: on ? ink.bg : ink.mute, border: 0 });

export const meta = { title: "A · Click the clock: the room's status", viewport: "laptop", description: "The clock is where the room's status lives. Its popover gains two rows: the floor and recording. Nowhere else." };

export default () => (
  <>
    <O dials={PR} state={ALPHA} />
    <Gone css={NO_PILL + REC_DOT} />
    <At at={() => document.querySelector("[data-clock]")} place={(r) => ({ left: r.right - 312, top: r.bottom + 8 })}>
      <div style={{ width: 312, borderRadius: 12, border: `1px solid ${ink.line}`, background: ink.pop, padding: 10, boxShadow: "0 20px 60px -20px rgb(0 0 0/.35)", fontSize: 13 }}>
        <div style={{ fontSize: 12, color: ink.mute, padding: "0 2px 10px" }}>4 min in of 25 · Price points, 4 of 6 min</div>
        <div style={{ borderTop: `1px solid ${ink.line}`, padding: "10px 2px 4px", display: "grid", gap: 10 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span>Floor</span>
              <span style={{ display: "flex", gap: 2, padding: 2, borderRadius: 9, background: ink.muted }}>
                <button style={seg(false)}>Working</button><button style={seg(true)}>Presentation</button><button style={seg(false)}>Panel</button>
              </span>
            </div>
            <div style={{ fontSize: 12, color: ink.mute, marginTop: 4 }}>Alpha speaks alone. The others wait to be asked.</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ display: "flex", alignItems: "center", gap: 6 }}><span style={{ width: 6, height: 6, borderRadius: 9, background: ink.rec }} />Recording</span>
            <span style={{ width: 36, height: 20, borderRadius: 99, background: ink.fg, position: "relative" }}><span style={{ position: "absolute", top: 2, left: 18, width: 16, height: 16, borderRadius: 99, background: ink.bg }} /></span>
          </div>
        </div>
        <div style={{ borderTop: `1px solid ${ink.line}`, marginTop: 8, paddingTop: 8, display: "flex", gap: 4 }}>
          {["+5 min", "+15 min", "No budget"].map((t) => <span key={t} style={{ height: 28, display: "inline-flex", alignItems: "center", padding: "0 8px", borderRadius: 6, border: t === "No budget" ? 0 : `1px solid ${ink.line}`, fontSize: 12, color: t === "No budget" ? ink.mute : ink.fg }}>{t}</span>)}
        </div>
      </div>
    </At>
  </>
);

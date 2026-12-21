// S23 review (B312): the panel went to 480 px beside the stage (S24 B324: 456). At a 900 px window the orb column (400), the panel (480),
// the gaps and the padding left the stage nothing: both side columns refuse to shrink. The fixed columns now fit the
// window: the orb gives way first (to MIN_ORB), then the panel (to MIN_PANEL), then both alike, so the column that flexes
// (the stage, else the orb) always keeps its minimum. Pure: unit-tested.

export const MIN_STAGE = 320;
export const MIN_ORB_FLEX = 280;
export const MIN_ORB = 240;
export const MIN_PANEL = 320;
export const GAP = 12;

/** avail: the room's width less its padding and gaps; orb / panel: the fixed widths (null: that column is not fixed);
 *  minFlex: what the flexible column keeps. -> the widths to draw. */
export function fitColumns({ avail, orb, panel, minFlex }: { avail: number; orb: number | null; panel: number | null; minFlex: number }) {
  let o = orb ?? 0, p = panel ?? 0;
  const room = Math.max(0, avail - minFlex);
  let over = o + p - room;
  if (over > 0 && orb !== null) { const cut = Math.min(over, Math.max(0, o - MIN_ORB)); o -= cut; over -= cut; }
  if (over > 0 && panel !== null) { const cut = Math.min(over, Math.max(0, p - MIN_PANEL)); p -= cut; over -= cut; }
  if (over > 0 && o + p > 0) { const k = room / (o + p); o *= k; p *= k; }
  return { orb: orb === null ? null : Math.floor(o), panel: panel === null ? null : Math.floor(p) };
}

/** The room's width the columns share: the window less the padding and a gap between each two columns shown. */
export const availWidth = (width: number, { columns, padding }: { columns: number; padding: number }) => Math.max(0, width - padding - GAP * Math.max(0, columns - 1));

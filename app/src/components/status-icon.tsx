// The small mark beside the words under an orb (B121): one per state, all from one family. Ten pixels high, drawn in the
// colour of the words (currentColor), with the same fine round strokes; each one makes the orb's gesture in miniature
// and loops calmly (styles.css, "B121 the status marks"). Under reduced motion every one holds a still pose that still
// says its state (.crew-motion: the room's one reduced-motion rule). The table of which state shows which mark is
// lib/status-label.ts.
import { cn } from "@/lib/utils";
import { STATUS, type Doing, type StatusIcon as Icon } from "@/lib/status-label";

const SW = 1.25; // the stroke of every mark: as fine as the bars are wide

/** Three bars that bounce while a presence speaks: the label says it, not only the orb. */
export function SpeakBars({ color, size = 10 }: { color?: string; size?: number }) {
  const w = size / 5;
  return (
    <span className="crew-motion flex shrink-0 items-end" aria-hidden style={{ height: size, gap: w, ...(color ? { color } : null) }}>
      {[0.6, 1, 0.75].map((still, i) => (
        <span key={i} className="rounded-full bg-current" style={{ width: w, height: "100%", transform: `scaleY(${still})`, transformOrigin: "bottom", animation: `speak-bar 0.9s ease-in-out ${i * -0.3}s infinite` }} />
      ))}
    </span>
  );
}

function Mark({ icon }: { icon: Exclude<Icon, "bars"> }) {
  const line = { fill: "none", stroke: "currentColor", strokeWidth: SW, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  switch (icon) {
    case "waves": // rings close in on a dot: the sound comes in
      return (<>
        <circle cx="5" cy="5" r="1.35" fill="currentColor" />
        <circle className="st-wave" cx="5" cy="5" r="4.2" {...line} style={{ opacity: 0.45 }} />
        <circle className="st-wave" cx="5" cy="5" r="4.2" {...line} style={{ opacity: 0.8, transform: "scale(.62)", animationDelay: "-1.1s" }} />
      </>);
    case "dots": // three dots breathe one after another
      return (<>{[1.5, 5, 8.5].map((x, i) => <circle key={i} className="st-dot" cx={x} cy="5" r="1.32" fill="currentColor" style={{ opacity: i === 1 ? 1 : 0.5, animationDelay: `${i * 0.22 - 1.5}s` }} />)}</>);
    case "lines": // lines of text, lit one after another, top to bottom
      return (<>{[[2.4, 8.8], [5, 7.2], [7.6, 8]].map(([y, x2], i) => <line key={i} className="st-line" x1="1.2" y1={y} x2={x2} y2={y} {...line} style={{ opacity: i === 0 ? 1 : 0.5, animationDelay: `${i * 0.3 - 1.8}s` }} />)}</>);
    case "pen": // a stroke that writes itself, rests, and goes
      return <path className="st-pen" pathLength={1} d="M1 7.4 C2.2 3 3.4 2.6 4.2 5.2 S6.2 8.4 7.4 5.4 L9 2.4" {...line} />;
    case "check": // drawn once, then it stays
      return <path className="st-check" pathLength={1} d="M1.6 5.3 L4 7.6 L8.6 2.6" {...line} strokeWidth={SW * 1.1} />;
    case "beacon": // an amber dot, a ring that breathes slowly around it
      return (<>
        <circle cx="5" cy="5" r="2.1" fill="currentColor" />
        <circle className="st-beacon" cx="5" cy="5" r="4.1" {...line} style={{ opacity: 0.45 }} />
      </>);
    case "seat": // an empty ring, still: its place is kept
      return <circle cx="5" cy="5" r="3.4" {...line} style={{ opacity: 0.75 }} />;
  }
}

/** The mark for a state, in `color` (else the colour of the words), `size` px square (10 beside 12 px words). Nothing at
 *  rest. A new state's mark fades in. */
export function StatusIcon({ doing, color, size = 10, className }: { doing: Doing; color?: string; size?: number; className?: string }) {
  const icon = STATUS[doing].icon;
  if (!icon) return null;
  if (icon === "bars") return <SpeakBars color={color} size={size} />;
  return (
    <svg key={icon} viewBox="0 0 10 10" width={size} height={size} aria-hidden data-status-icon={icon} className={cn("crew-motion m-fade shrink-0 overflow-visible", className)} style={color ? { color } : undefined}>
      <Mark icon={icon} />
    </svg>
  );
}

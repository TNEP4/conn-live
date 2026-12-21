// The logo in use: the two versions still in the running, and the one that is both. `wakes` is 1 while Conn is away and 3
// while it is in the call. Drawn by the app's own drawMark; the change between the two is a true cross-fade.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { drawMark } from "@/lib/conn-mark";
import { onFrame, reduced } from "@/lib/motion";
import { ORB } from "@/lib/orb-look";
import { useStore } from "@/lib/store";

export type Choice = "calm" | "colour" | "wakes";
export const CHOICES: { id: Choice; tag: string; name: string }[] = [
  { id: "calm", tag: "1", name: "Always grey" },
  { id: "colour", tag: "3", name: "Always in colour" },
  { id: "wakes", tag: "1 + 3", name: "Wakes with the call" },
];

export function Logo({ choice, awake = true, size = 24, zoom = 1, light }: { choice: Choice; awake?: boolean; size?: number; zoom?: number; light?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const to = choice === "calm" ? 0 : choice === "colour" ? 1 : awake ? 1 : 0;
  const goal = useRef(to), k = useRef(to), woke = useRef(-9);
  useEffect(() => { if (to > goal.current) woke.current = -1; goal.current = to; }, [to]);
  useEffect(() => {
    const cv = ref.current!, g = cv.getContext("2d")!, px = Math.round(size * zoom * 2), u = px / size;
    cv.width = cv.height = px;
    const layer = () => { const c = document.createElement("canvas"); c.width = c.height = px; return c.getContext("2d")!; };
    const grey = layer(), colour = layer();
    let last = -1;
    return onFrame((t) => {
      const dt = last < 0 ? 0 : Math.min(0.05, t - last); last = t;
      if (woke.current === -1) woke.current = t;
      // waking is quick, settling is slow: the orb's own rule
      const d = goal.current - k.current;
      k.current = reduced() ? goal.current : Math.abs(d) < 0.002 ? goal.current : k.current + d * (1 - Math.exp(-dt * (d > 0 ? 5 : 2.2)));
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, px, px); g.globalCompositeOperation = "lighter";
      for (const [c, style, a] of [[grey, 1, 1 - k.current], [colour, 3, k.current]] as const) {
        if (a <= 0) continue;
        c.setTransform(u, 0, 0, u, 0, 0); drawMark(c, size, t, { style, light }); g.globalAlpha = a; g.drawImage(c.canvas, 0, 0);
      }
      const p = (t - woke.current) / 1.1;
      if (p > 0 && p < 1 && !reduced()) { // one ring leaves it as it wakes
        g.globalAlpha = (1 - p) * 0.8; g.strokeStyle = light ? ORB.conn.lo : ORB.conn.hue; g.lineWidth = Math.max(1, px * 0.03);
        g.beginPath(); g.arc(px / 2, px / 2, px * (0.3 + 0.18 * (1 - (1 - p) ** 3)), 0, Math.PI * 2); g.stroke();
      }
      g.globalAlpha = 1;
    });
  }, [size, zoom, light]);
  return <canvas ref={ref} aria-hidden className="block shrink-0" style={{ width: size * zoom, height: size * zoom }} />;
}

/** Puts a version in the real top bar, in the place of the app's own mark. */
export function InTheBar({ choice }: { choice: Choice }) {
  const [slot, setSlot] = useState<Element | null>(null);
  const dark = useStore((s) => s.dark), awake = useStore((s) => s.conn === "live" && !s.held);
  useEffect(() => {
    const t = setInterval(() => { const e = document.querySelector("header > div:first-child > div:first-child"); if (e) { setSlot(e); clearInterval(t); } }, 50);
    return () => clearInterval(t);
  }, []);
  return <><style>{"header > div:first-child > div:first-child > canvas { display: none }"}</style>{slot && createPortal(<span className="-order-1" data-logo={choice}><Logo choice={choice} awake={awake} light={!dark} /></span>, slot)}</>;
}

export function Pick({ now, pick }: { now: Choice; pick: (c: Choice) => void }) {
  return (
    <div className="flex items-center gap-2">
      {CHOICES.map((c) => (
        <button key={c.id} type="button" aria-pressed={now === c.id} onClick={() => pick(c.id)}
          className={`flex h-11 items-center gap-2.5 rounded-full px-5 text-[15px] transition-colors focus-visible:outline-2 ${now === c.id ? "bg-foreground text-background" : "bg-foreground/[.07] text-foreground/85 hover:bg-foreground/[.14]"}`}>
          <b className="font-semibold">{c.tag}</b>{c.name}
        </button>
      ))}
    </div>
  );
}

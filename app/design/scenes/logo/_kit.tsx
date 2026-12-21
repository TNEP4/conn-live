import { useEffect, useRef } from "react";
import { drawMark, type MarkStyle, type TabState } from "@/lib/conn-mark";
import { tabPainter } from "@/components/conn-mark";
import { onFrame } from "@/lib/motion";

/** the top bar's mark, drawn at `size` and shown `zoom` times larger (the same pixels on a sharper screen) */
export function Mark({ size = 24, zoom = 1, style, light }: { size?: number; zoom?: number; style: MarkStyle; light?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current!, g = cv.getContext("2d")!, k = 2 * zoom;
    cv.width = cv.height = size * k;
    return onFrame((t) => { g.setTransform(k, 0, 0, k, 0, 0); drawMark(g, size, t, { style, light }); });
  }, [size, zoom, style, light]);
  return <canvas ref={ref} style={{ width: size * zoom, height: size * zoom }} />;
}

/** the tab icon: the very pixels the browser gets, at the size it shows them */
export function Tab({ state, size = 16, px = 32 }: { state: TabState; size?: number; px?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const p = useRef<ReturnType<typeof tabPainter> | null>(null);
  useEffect(() => { const mine = (p.current = tabPainter(ref.current!, () => {}, px)); return () => mine.stop(); }, [px]);
  useEffect(() => p.current?.set(state), [state, px]);
  return <canvas ref={ref} style={{ width: size, height: size }} />;
}

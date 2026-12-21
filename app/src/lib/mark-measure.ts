// B231: a logo file's fit on an orb (lib/mark-weight.ts), measured once per file in the browser and kept. The canvas
// orbs (components/living-orb.tsx) and the CSS glass of the avatars and tags (components/primitives.tsx) use the same
// numbers, so a mark is the same size everywhere.
import { useEffect, useState } from "react";
import { FIT, inkOf, markFit } from "./mark-weight";

export type Fit = { scale: number; dx: number; dy: number };
const SIZE = 160;
const fits = new Map<string, Fit>();
const pending = new Map<string, Promise<Fit>>();
const NONE: Fit = { scale: 1, dx: 0, dy: 0 };

/** The ink of a drawn square canvas, weighed (the canvas orbs draw their own marks and measure them here) */
export function fitOfCanvas(c: HTMLCanvasElement, max?: number): Fit {
  const g = c.getContext("2d", { willReadFrequently: true });
  if (!g) return NONE;
  try {
    return markFit(inkOf(g.getImageData(0, 0, c.width, c.height).data, c.width), undefined, max);
  } catch {
    return NONE; // a tainted canvas: as it is
  }
}

/** A logo file's fit, once known (undefined until then) */
export const knownFit = (src: string) => fits.get(src);

/** Measure a logo file: drawn "contain" at FIT of a square, as the orbs draw it; `max` caps its scale (MARK_MAX) */
export function measureFit(src: string, max?: number): Promise<Fit> {
  const have = fits.get(src);
  if (have) return Promise.resolve(have);
  let p = pending.get(src);
  if (!p) {
    p = new Promise<Fit>((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = c.height = SIZE;
        const g = c.getContext("2d", { willReadFrequently: true })!;
        const w = img.width || 24, h = img.height || 24, k = (SIZE * FIT) / Math.max(w, h);
        g.drawImage(img, (SIZE - w * k) / 2, (SIZE - h * k) / 2, w * k, h * k);
        const fit = fitOfCanvas(c, max);
        fits.set(src, fit);
        resolve(fit);
      };
      img.onerror = () => (fits.set(src, NONE), resolve(NONE));
      img.src = src;
    });
    pending.set(src, p);
  }
  return p;
}

/** A logo file's fit in a component: as it is until measured (one frame, then never again for that file) */
export function useMarkFit(src: string | undefined, max?: number): Fit {
  const [fit, setFit] = useState<Fit>(() => (src && fits.get(src)) || NONE);
  useEffect(() => {
    if (!src) return void setFit(NONE);
    let live = true;
    void measureFit(src, max).then((f) => live && setFit(f));
    return () => {
      live = false;
    };
  }, [src]);
  return fit;
}

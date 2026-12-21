// Participant colours are identity, chosen for orbs. As TEXT on the room's background some are unreadable
// (#0000ef on near-black, 9 Dec). readable() keeps the hue and walks it toward white or black until it
// clears ~4.5:1. Pure, no imports: unit-tested directly.

type RGB = [number, number, number];

const parse = (c: string): RGB | null => {
  const h = c.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16)) as RGB;
  if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
  return null;
};
const lum = ([r, g, b]: RGB) => {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
export const contrast = (a: string, b: string) => {
  const x = parse(a), y = parse(b);
  if (!x || !y) return 0;
  const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
};
const mix = (a: RGB, b: RGB, t: number): RGB => a.map((v, i) => Math.round(v + (b[i] - v) * t)) as RGB;
const hex = (c: RGB) => `#${c.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

export const DARK_BG = "#111113";
export const LIGHT_BG = "#ffffff";

/** `color` as text: unchanged when it already reads on the theme's background, else mixed toward white (dark) or black (light). */
export function readable(color: string | undefined, dark: boolean, min = 4.5): string | undefined {
  const c = color ? parse(color) : null;
  if (!c) return color;
  const bg = dark ? DARK_BG : LIGHT_BG;
  if (contrast(hex(c), bg) >= min) return color;
  const to: RGB = dark ? [255, 255, 255] : [0, 0, 0];
  for (let t = 0.05; t < 1; t += 0.05) {
    const m = hex(mix(c, to, t));
    if (contrast(m, bg) >= min) return m;
  }
  return hex(to);
}

// Who an orb is (design "Living orbs", 11 Dec): its glass and its mark, the only two things that never change.
// Names, avatars and dots take their colour from here too, so an agent is one colour everywhere in the room.
// Pure (no DOM, no assets): unit-tested directly.
import { readable } from "./contrast.ts";
import type { Member } from "./roster";

export type OrbWho = "claude" | "gemini" | "conn" | "human";
export type Mark = "claude" | "spark" | "conn" | `logo:${string}` | `img:${string}` | `letter:${string}`;
/** the four colours of a glass: where the light falls, its body, its shade, and the colour the far edge catches */
export type Glass = { hi: string; hue: string; lo: string; alt: string };
export type Paint = Glass & { name: string; /** the colour as words, on the dark and the light theme */ text: string; textLight: string };
/** one look per identity: `id` tells two looks apart */
export type Look = { id: string; mark: Mark; paint: Glass & { text: string; textLight: string } };

export const ORB: Record<OrbWho, Paint> = {
  claude: { name: "Claude", hi: "#FFD2BC", hue: "#E07A55", lo: "#8E3A20", alt: "#FFB27A", text: "#F2A184", textLight: "#A94A28" },
  gemini: { name: "Gemini", hi: "#E9E2FF", hue: "#9A7BFF", lo: "#4A2A9E", alt: "#FF8FCB", text: "#BFA9FF", textLight: "#6A45D6" },
  conn: { name: "Conn", hi: "#F4F7FF", hue: "#B4C4F6", lo: "#3D4A8F", alt: "#8DE8DD", text: "#DCE4FA", textLight: "#44527E" },
  human: { name: "You", hi: "#D4FBE3", hue: "#3FC27A", lo: "#0F6B3C", alt: "#A6F0B8", text: "#6FDC9E", textLight: "#15803D" },
};
// B265 (Test 6, 15:35: an agent on Antigravity had no logo of its own): it wears Google Antigravity's own mark
// (assets/antigravity.svg, the arch, from the Lobe Icons set; Simple Icons has none). The Gemini spark stays for an agent
// on a plain Gemini engine, in the same glass.
const MARK_OF: Record<OrbWho, Mark> = { claude: "claude", gemini: "logo:antigravity", conn: "conn", human: "letter:Y" };
const known = (id: OrbWho): Look => ({ id, mark: MARK_OF[id], paint: ORB[id] });
export const LOOK: Record<OrbWho, Look> = { claude: known("claude"), gemini: known("gemini"), conn: known("conn"), human: known("human") };
const KNOWN: Partial<Record<Mark, OrbWho>> = { claude: "claude", "logo:antigravity": "gemini", spark: "gemini", conn: "conn" };

/** logos drawn white in the glass, beside the known marks (the app ships their files) */
const LOGO_MARKS = ["hermes", "codex", "antigravity"];

/** The mark in a member's glass: its real logo, else its first letter. */
export function markOf(m: Pick<Member, "id" | "name" | "avatar" | "runtime" | "model" | "mode" | "role">, host?: boolean): Mark {
  if (host) return "conn";
  // 12 Dec: an agent wears its own identity. An `img:` avatar is the agent's own mark (a file in the room's assets),
  // and it comes first (15 Dec: an agent that chose its own colour and logo was given a built-in drawn look instead, and
  // the colour in config.json was ignored)
  if (/^img:[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.svg$/i.test(m.avatar)) return `img:${m.avatar.slice(4)}`;
  const logo = m.avatar.startsWith("logo:") ? m.avatar.slice(5) : "";
  if (LOGO_MARKS.includes(logo)) return `logo:${logo}`;
  const engine = `${m.runtime || ""} ${m.model || ""} ${m.avatar}`.toLowerCase();
  // B265: on Antigravity the engine's own mark, logo:gemini included (it was the stand-in for one in Test 6)
  if (/antigravity/.test(engine)) return "logo:antigravity";
  if (/gemini/.test(engine)) return "spark";
  if (/\bcodex\b|gpt-/.test(engine) && m.mode !== "director") return "logo:codex";
  // the Claude mark is the director's (or an agent that asks for it): a Claude Code session with its own project is not "Claude"
  if (logo === "claude" || m.mode === "director" || m.role === "director") return "claude";
  const glyph = m.avatar.startsWith("glyph:") ? m.avatar.slice(6) : m.name.trim()[0] || m.id[0] || "?";
  return `letter:${glyph.toUpperCase()}`;
}

const HEX = /^#[0-9a-f]{6}$/i;
/** B259 (17 Dec, Test 6, 16:11: an agent added with green stayed purple): the Gemini spark and the Antigravity mark (B265)
 *  are engines' marks, worn by any agent on them, so one with a colour of its own (hex) wears that colour; the identity
 *  marks (Claude, Conn) keep theirs. server/orb-colors.mjs holds the same rule for the agents and the board. */
export const ownsColor = (mark: Mark, color?: string | null): boolean => (mark === "spark" || mark === "logo:antigravity") && HEX.test(color || "");
/** The colour of a known mark, for everything else that shows who (dots, threads, bars); undefined for the others
 *  (and for a spark with its own colour). */
export const hueOf = (mark: Mark, color?: string | null): string | undefined => { const k = ownsColor(mark, color) ? undefined : KNOWN[mark]; return k && ORB[k].hue; };

/** The drawn text colour that goes with a known mark's hue (names written from a roster colour), else undefined. */
export const textOfHue = (hue: string, dark: boolean): string | undefined => { const p = Object.values(ORB).find((x) => x.hue === hue); return p && (dark ? p.text : p.textLight); };

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a: string, b: string, k: number) => { const x = rgb(a), y = rgb(b); return `#${x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, "0")).join("")}`; };
/** the same colour, a step round the wheel: the glint on the far edge of the glass */
function turned(h: string, by: number): string {
  const [r, g, b] = rgb(h).map((v) => v / 255), hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo, l = (hi + lo) / 2;
  if (d < 0.02) return mix(h, "#ffffff", 0.4);
  const s = d / (1 - Math.abs(2 * l - 1)), hue = (hi === r ? ((g - b) / d + 6) % 6 : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + by;
  const L = Math.min(0.78, l + 0.16), c = (1 - Math.abs(2 * L - 1)) * s, f = (n: number) => { const k = (n + hue / 30 + 12) % 12; return Math.round((L - (c / 2) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255); };
  return `#${[f(0), f(8), f(4)].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("")}`;
}

/** A member's look: the drawn pair for a known mark, or a glass made from its own colour (hex). A very dark or very
 *  pale colour is first brought to where glass still shows a light inside and an edge. */
export function lookOf(mark: Mark, color: string): Look {
  const who = ownsColor(mark, color) ? undefined : KNOWN[mark]; // B259: a spark with its own colour wears it
  if (who) return LOOK[who].mark === mark ? LOOK[who] : { ...LOOK[who], id: `${who}|${mark}`, mark }; // the spark in the Gemini glass
  const base = /^#[0-9a-f]{6}$/i.test(color) ? color : "#8a93a8";
  const hue = readable(readable(base, true, 3.4)!, false, 2.2)!;
  const paint = { hi: mix(hue, "#ffffff", 0.7), hue, lo: mix(hue, "#05060a", 0.58), alt: turned(hue, 34), text: readable(mix(hue, "#ffffff", 0.3), true, 6)!, textLight: readable(hue, false, 5)! };
  return { id: `${mark}|${hue}`, mark, paint };
}

/** The colour a member's name is written in, readable on the theme. Any CSS colour that is not hex is left as it is. */
export function textOf(mark: Mark, color: string, dark: boolean): string {
  if ((!KNOWN[mark] || ownsColor(mark, color)) && !HEX.test(color)) return color;
  const p = lookOf(mark, color).paint;
  return dark ? p.text : p.textLight;
}

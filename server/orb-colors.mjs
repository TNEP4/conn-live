// B259 (17 Dec, Test 6, 16:11): an agent was added with green (#1F9D55) but its orb stayed purple, and the board used the
// wrong colour for its votes. One source for a participant's colour: the hue of its orb, as the app paints it
// (app/src/lib/orb-look.ts and roster.ts). This is a port of those few lines, kept pure (no node imports) so the
// design canvas can import it too; test/s18-board.test.mjs checks it against the app's own functions.
//   castOf(config) -> [{ id, name, kind, role?, mark, color, initial }]   color: the orb's hue, #rrggbb

/** the known marks' hues (ORB in app/src/lib/orb-look.ts) */
export const ORB_HUE = { claude: '#E07A55', gemini: '#9A7BFF', conn: '#B4C4F6', human: '#3FC27A' };
const KNOWN = { claude: 'claude', 'logo:antigravity': 'gemini', spark: 'gemini', conn: 'conn' };
const LOGO_MARKS = ['hermes', 'codex', 'antigravity'];
const ENGINE_LOGO = { 'claude-code': 'logo:claude', antigravity: 'logo:antigravity', hermes: 'logo:hermes' };
/** roster.ts EXTRA: extra agents' colours when they bring none */
const EXTRA = ['oklch(0.6 0.17 300)', 'oklch(0.6 0.13 165)', 'oklch(0.68 0.15 70)', 'oklch(0.6 0.19 355)', 'oklch(0.58 0.12 230)', 'oklch(0.62 0.14 120)'];
const HEX = /^#[0-9a-f]{6}$/i;

/** The mark in a member's glass (orb-look.ts markOf) */
export function markOf(m, host = false) {
  if (host) return 'conn';
  const avatar = String(m.avatar || '');
  if (/^img:[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.svg$/i.test(avatar)) return `img:${avatar.slice(4)}`;
  const logo = avatar.startsWith('logo:') ? avatar.slice(5) : '';
  if (LOGO_MARKS.includes(logo)) return `logo:${logo}`;
  const engine = `${m.runtime || ''} ${m.model || ''} ${avatar}`.toLowerCase();
  if (/antigravity/.test(engine)) return 'logo:antigravity'; // B265: Antigravity's own mark
  if (/gemini/.test(engine)) return 'spark';
  if (/\bcodex\b|gpt-/.test(engine) && m.mode !== 'director') return 'logo:codex';
  if (logo === 'claude' || m.mode === 'director' || m.role === 'director') return 'claude';
  const glyph = avatar.startsWith('glyph:') ? avatar.slice(6) : String(m.name || '').trim()[0] || String(m.id || '')[0] || '?';
  return `letter:${glyph.toUpperCase()}`;
}
/** B259: the Gemini spark and the Antigravity mark are engines' marks, worn by any agent on them: one with a colour of
 *  its own wears that colour */
export const ownsColor = (mark, color) => (mark === 'spark' || mark === 'logo:antigravity') && HEX.test(String(color || ''));

// contrast.ts readable(), for hex colours
const parse = (c) => { const h = String(c || '').trim().replace(/^#/, ''); return /^[0-9a-f]{6}$/i.test(h) ? [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) : null; };
const lum = ([r, g, b]) => { const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const contrast = (a, b) => { const x = parse(a), y = parse(b); if (!x || !y) return 0; const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
const mixRgb = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const hex = (c) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
export function readable(color, dark, min = 4.5) {
  const c = parse(color); if (!c) return color;
  const bg = dark ? '#111113' : '#ffffff';
  if (contrast(hex(c), bg) >= min) return color;
  const to = dark ? [255, 255, 255] : [0, 0, 0];
  for (let t = 0.05; t < 1; t += 0.05) { const m = hex(mixRgb(c, to, t)); if (contrast(m, bg) >= min) return m; }
  return hex(to);
}

/** A CSS colour as #rrggbb: hex as it is, oklch() converted (sRGB, clipped), anything else null */
export function toHex(c) {
  const s = String(c || '').trim();
  if (HEX.test(s)) return s;
  if (/^#[0-9a-f]{3}$/i.test(s)) return `#${[1, 2, 3].map((i) => s[i] + s[i]).join('')}`;
  const m = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*(?:\/\s*[\d.%]+\s*)?\)$/i.exec(s);
  if (!m) return null;
  const L = Number(m[1]) / (m[2] ? 100 : 1); const C = Number(m[3]); const h = (Number(m[4]) * Math.PI) / 180;
  const a = C * Math.cos(h); const b = C * Math.sin(h);
  const l_ = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3; const m_ = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3; const s_ = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_, -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_, -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_];
  const gam = (v) => { const x = Math.max(0, Math.min(1, v)); return Math.round((x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055) * 255); };
  return hex(lin.map(gam));
}

/** The hue of a member's orb (orb-look.ts lookOf(...).paint.hue) from its mark and its colour as configured (any CSS
 *  colour: a known mark keeps its own unless it owns a hex colour, as roster.ts decides on the raw value) */
export function orbHue(mark, color) {
  const who = ownsColor(mark, color) ? null : KNOWN[mark];
  if (who) return ORB_HUE[who];
  const base = toHex(color) || '#8a93a8';
  return readable(readable(base, true, 3.4), false, 2.2);
}
const isCss = (c) => typeof c === 'string' && /^(#|oklch|rgb|hsl|var\(|color-mix)/.test(c);

/** S18 (the human and an agent were both "N" on the board): each participant's mark on the board is unique in the room: its
 *  initial, or as many letters of its name as tell it apart ("Ne", "Ni") */
export function uniqueInitials(names) {
  const out = names.map((n) => (String(n || '?').trim()[0] || '?').toUpperCase());
  for (let len = 2; len <= 3; len++) {
    const dup = new Set(out.filter((x, i) => out.indexOf(x) !== i));
    if (!dup.size) break;
    out.forEach((x, i) => { if (dup.has(x)) { const w = String(names[i] || '?').trim().replace(/\s+/g, ''); out[i] = (w[0] || '?').toUpperCase() + w.slice(1, len).toLowerCase(); } });
  }
  return out;
}

/** Every participant's orb colour, in roster order (roster.ts deriveRoster, then the orb's glass). */
export function castOf(config) {
  const raw = Array.isArray(config?.participants) ? config.participants : [];
  let voiceSeen = false; let extra = 0;
  const list = raw.filter((x) => x && x.id).map((x) => {
    const kind = x.kind === 'human' || x.kind === 'voice' ? x.kind : 'agent';
    const director = kind === 'agent' && (x.mode === 'director' || x.role === 'director');
    const host = kind === 'voice' && !voiceSeen && (voiceSeen = true);
    const runtime = x.runtime || x.remote?.runtime;
    const avatar = x.avatar || (kind === 'human' ? 'initial' : kind === 'voice' ? 'orb' : director ? 'logo:claude' : (runtime && ENGINE_LOGO[runtime]) || 'initial');
    const name = x.name || x.id;
    const base = kind === 'agent' && !director ? EXTRA[extra++ % EXTRA.length] : null;
    const given = isCss(x.color) ? x.color : base; // roster.ts: the configured colour, else the roster's next one
    const mark = kind === 'human' ? 'human' : markOf({ id: x.id, name, avatar, runtime, model: x.model, mode: x.mode, role: x.role }, host);
    let color;
    if (kind === 'human') color = ORB_HUE.human;
    else if (host) color = ORB_HUE.conn;
    else color = orbHue(mark, given);
    return { id: x.id, name, kind, ...(x.role ? { role: x.role } : {}), ...(director ? { director: true } : {}), mark, color };
  });
  const initials = uniqueInitials(list.map((c) => c.name));
  return list.map((c, i) => ({ ...c, initial: initials[i] }));
}

/** CSS colour names agents say ("green") -> hex, for agent.add and settings (B259: a colour the orb can wear) */
export const NAMED = { green: '#2f9e44', red: '#e03131', blue: '#1971c2', purple: '#9c36b5', violet: '#7048e8', orange: '#f08c00', yellow: '#f5b700', pink: '#e64980', teal: '#0c8599', cyan: '#1098ad', indigo: '#4263eb', grey: '#868e96', gray: '#868e96', black: '#1e1e1e', brown: '#8a5a2b', lime: '#66a80f' };
export const namedColor = (c) => (typeof c === 'string' && NAMED[c.trim().toLowerCase()]) || c;

// B152, chat A (design chat-reactions/a-fading-bubble, 15 Dec: a reaction wherever the orb is). A written line
// hangs under its speaker's orb for a few seconds, then fades; the chat panel stays closed and keeps everything. Room
// events (the agenda moving) are not messages from "system" ("system" reads badly): they are one muted row that
// names who did it. Pure, so the tests import it: what gets a bubble, how long it stays, how several share the room,
// and how an event reads.
import { plainText } from "./inline-marks.ts";

/** a short line stays this long; more words, a little longer */
export const BUBBLE_MS = 6000;
/** a long one (more than two lines) stays until it is looked at, or this long */
export const LONG_MS = 12000;
/** the room's eye holds a few at once: the oldest goes first */
export const MAX_BUBBLES = 3;
/** after its time, the fade out before it leaves the list */
export const FADE_MS = 240;
/** the pointer left a bubble it held: a moment more to read the end */
export const AFTER_HOLD_MS = 1500;
/** a bubble shows two lines of about this many characters */
const LINE_CHARS = 46;
/** B195: a line from the same speaker this soon after its last one joins the bubble already up (a burst), never
 *  replacing it: about the time it takes to read a short line */
export const BURST_MS = 1800;

export type BubbleMsg = { id: string; who: string; text?: string; spoken?: boolean; standin?: boolean; gone?: boolean; job?: string; status?: string; via?: string; private?: boolean; thread?: string; to?: string[]; event?: string; by?: string };
export type Link = { title: string; url: string; host: string };
export type Bubble = {
  id: string;
  who: string;
  /** the words, plain, on one line (the bubble clamps them to two) */
  text: string;
  link: Link | null;
  long: boolean;
  /** lines past the two shown, for "Open in chat" */
  more: number;
  /** its whole time, for the line at its foot */
  ms: number;
  until: number;
  /** fading out: it leaves the list FADE_MS later */
  leaving?: boolean;
  /** the private thread it belongs to, for Open in chat */
  thread?: string;
  /** B7: the director's stand-in answered (the director was away): named as the chat names it */
  standin?: boolean;
  /** B195: the lines of the same burst that joined it after its own (the "+N"): they are in the chat */
  count?: number;
  /** B195: when its newest line came (its own or one that joined it) */
  last?: number;
};

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/** the first link in a message: a markdown link, else a bare address */
export function firstLink(text: string): Link | null {
  const md = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(text);
  if (md) return { title: md[1], url: md[2], host: hostOf(md[2]) };
  const bare = /https?:\/\/[^\s)>\]]+/.exec(text);
  if (bare) {
    const url = bare[0].replace(/[.,;:!?]+$/, "");
    return { title: hostOf(url), url, host: hostOf(url) };
  }
  return null;
}

/** The words as a bubble shows them: a task answer ("**t18** the ask\n\nthe answer") is its answer, links are their
 *  titles, no markdown marks (the transcript's own reading, inline-marks.ts: a path in code keeps its ~ _ and *), one
 *  line. */
export function plainOf(text: string): string {
  const t = /^\*\*t\d+\*\*/.test(text) && text.includes("\n\n") ? text.slice(text.indexOf("\n\n") + 2) : text;
  const body = t.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/^[ \t]{0,3}>[ \t]?/gm, "");
  return plainText(body).replace(/^[ \t]*• /gm, "").replace(/\s+/g, " ").trim();
}

/** about how many lines the words take at a bubble's width */
export const linesOf = (plain: string) => Math.max(1, Math.ceil(plain.length / LINE_CHARS));

/** how long a bubble stays: six seconds, a quarter second more per word past ten, never past LONG_MS */
export function lifetimeMs(plain: string, long: boolean): number {
  if (long) return LONG_MS;
  const words = plain ? plain.split(" ").length : 0;
  return Math.min(LONG_MS, BUBBLE_MS + Math.max(0, words - 10) * 250);
}

/** Whether a chat push gets a bubble: someone's own written line. Not a copy of speech (the caption has it), not the
 *  human's words from the call, not a job's progress card, not a withdrawn card, not a room event. A voice's written
 *  post (post_to_chat: a list, a link) is a line like any other: `via: "voice"` only drops the human's. */
export function bubbleWorthy(m: BubbleMsg, humanId = "human"): boolean {
  if (m.who === "system" || m.event) return false;
  if (m.spoken || m.gone || (m.via === "voice" && m.who === humanId)) return false;
  if (m.job || m.status === "queued" || m.status === "running") return false;
  return !!plainOf(m.text || "");
}

export function makeBubble(m: BubbleMsg, now: number): Bubble {
  const text = plainOf(m.text || "");
  const link = firstLink(m.text || "");
  const more = Math.max(0, linesOf(text) - 2);
  const long = more > 0;
  const ms = lifetimeMs(text, long);
  return { id: m.id, who: m.who, text, link, long, more, ms, until: now + ms, last: now, ...(m.thread || m.private ? { thread: m.thread || m.who } : {}), ...(m.standin ? { standin: true } : {}) };
}

/** A new bubble joins the room: it replaces the one its speaker already has (one per orb, never a pile), and the room
 *  keeps the newest few. `evicted`: the speakers the cap pushed out before their time (a dot on their orb). */
export function admit(list: Bubble[], b: Bubble, max = MAX_BUBBLES): { list: Bubble[]; evicted: string[] } {
  const all = [...list.filter((x) => x.who !== b.who && x.id !== b.id), b];
  const cut = Math.max(0, all.length - max);
  return { list: all.slice(cut), evicted: all.slice(0, cut).map((x) => x.who) };
}
export const pushBubble = (list: Bubble[], b: Bubble, max = MAX_BUBBLES): Bubble[] => admit(list, b, max).list;

/** B195 (S15: seven lines in 2 s from one agent each replaced the last, and its bubble flickered). A line that comes
 *  within BURST_MS of its speaker's last one joins the bubble already up instead: that bubble keeps its words, its size
 *  and its place (it never moves or blinks), counts the line ("+N", all of them in the chat, in order) and stays long
 *  enough to be read after the newest. A line after a pause gets a bubble of its own, as before (admit). Null: no burst,
 *  admit it. Merging over queueing: a queue at a readable dwell shows seven lines in about 12 s, swapping the words (and
 *  the size, and the lanes around it) under the reader's eye seven times; one still bubble and the chat one click away
 *  is calmer and loses nothing. */
export function join(list: Bubble[], b: Bubble, now: number): Bubble[] | null {
  const i = list.findIndex((x) => x.who === b.who && !x.leaving && x.thread === b.thread);
  if (i < 0) return null;
  const up = list[i];
  if (now - (up.last ?? up.until - up.ms) >= BURST_MS) return null;
  // the newest line is read in the chat: the bubble stays at least a short line's time after it
  const until = Math.max(up.until, now + BUBBLE_MS);
  return list.map((x, k) => (k === i ? { ...up, count: (up.count ?? 0) + 1, last: now, until, ms: up.ms + (until - up.until) } : x));
}

/** The message changed while its bubble is up (an upsert): new words, the same time left. */
export function retext(list: Bubble[], m: BubbleMsg): Bubble[] {
  const i = list.findIndex((b) => b.id === m.id);
  if (i < 0 || !bubbleWorthy(m, "")) return list; // a bubble already up stays one
  const b = list[i];
  const next = makeBubble(m, 0);
  if (next.text === b.text) return list;
  // its time, and its burst (B195: the lines that joined it and when the newest came) stay as they were
  return list.map((x, k) => (k === i ? { ...next, ms: b.ms, until: b.until, leaving: b.leaving, last: b.last, ...(b.count ? { count: b.count } : {}) } : x));
}

/** One tick of the clock. A bubble past its time starts fading (unless the pointer holds it); one that has faded leaves
 *  (`gone`: its speakers). */
export function tick(list: Bubble[], now: number, held?: string | null): { list: Bubble[]; gone: string[] } {
  const gone: string[] = [];
  const next: Bubble[] = [];
  for (const b of list) {
    if (b.id === held) next.push(b.leaving ? { ...b, leaving: false } : b); // held: it stays, its time runs on
    else if (b.leaving && now >= b.until + FADE_MS) gone.push(b.who);
    else if (!b.leaving && now >= b.until) next.push({ ...b, leaving: true });
    else next.push(b);
  }
  const same = gone.length === 0 && next.length === list.length && next.every((b, i) => b === list[i]);
  return { list: same ? list : next, gone };
}

/** The pointer let go of a bubble: it stays a moment more. */
export const release = (b: Bubble, now: number): Bubble => ({ ...b, leaving: false, until: Math.max(b.until, now + AFTER_HOLD_MS) });

/** the part of its time left, 0 to 1, for the line at its foot */
export const left = (b: Bubble, now: number) => (b.leaving ? 0 : Math.max(0, Math.min(1, (b.until - now) / b.ms)));

/* ------------------------------------------------------------------ room events */

export type EventKind = "agenda" | "settings" | "room";
/** One room event as a row: what kind (its icon), who did it (named in the sentence), what happened. */
export type EventLine = { kind: EventKind; actor: string | null; text: string };

/** a chat message that is a room event, not someone talking */
export const isEvent = (m: BubbleMsg) => m.who === "system" || !!m.event;
export const isAgendaEvent = (m: BubbleMsg) => m.event === "agenda" || (m.who === "system" && /^Agenda[: ]/.test(m.text || ""));

/** the agenda keeper's sentence ("Agenda: closed 5. Feedback ...") as what its actor did ("closed 5. Feedback ...") */
export function agendaVerb(line: string): string {
  const t = line.trim();
  let r: RegExpExecArray | null;
  if ((r = /^Agenda: closed ([\s\S]*)$/.exec(t))) return `closed ${r[1]}`;
  if ((r = /^Agenda: back on ([\s\S]*)$/.exec(t))) return `moved back to ${r[1]}`;
  if ((r = /^Agenda: on ([\s\S]*?)(?: now\.)?$/.exec(t))) return `moved on to ${r[1]}`;
  if ((r = /^Agenda: parked ([\s\S]*?)\.?$/.exec(t))) return `parked ${r[1]}`;
  if ((r = /^Agenda: added ([\s\S]*?)\.?$/.exec(t))) return `added ${r[1]}`;
  if ((r = /^Agenda (\S+) now reads ([\s\S]*?)\.?$/.exec(t))) return `reworded ${r[1]}: ${r[2]}`;
  if ((r = /^Agenda (\S+), outcome corrected: ([\s\S]*)$/.exec(t))) return `corrected the outcome of ${r[1]}: ${r[2]}`;
  if ((r = /^Agenda: ([\s\S]*)$/.exec(t))) return r[1];
  return t;
}

/** who the agenda keeper's rows name (B179: the server's `by: "keeper"`; the keeper is nobody's voice) */
export const KEEPER_NAME = "Agenda keeper";
/** A room event as rows: an agenda decision is one row per change, its actor the one who made it (`by`; the keeper is
 *  "Agenda keeper", B179; an old message without `by` names the host, `hostName`); any other event is one row as
 *  written, no actor. Never "system". */
export function eventLines(m: BubbleMsg, nameOf: (id: string) => string, hostName: string): EventLine[] {
  const text = (m.text || "").trim();
  if (isAgendaEvent(m)) {
    const actor = m.by === "keeper" ? KEEPER_NAME : m.by ? nameOf(m.by) : hostName;
    return text.split(/\n\s*\n/).filter((l) => l.trim()).map((l) => ({ kind: "agenda" as const, actor, text: agendaVerb(l) }));
  }
  return [{ kind: m.id.startsWith("settings-") ? "settings" : "room", actor: m.by ? nameOf(m.by) : null, text }];
}

/* ------------------------------------------------------------------ places */

/** a bubble to place: its orb's centre (x), its top, its size */
export type Place = { cx: number; top: number; w: number; h: number };
const GAP = 8;

/** a pointer sits at least this far in from a bubble's side (there the corner is squared off: the pointer is its tip) */
export const TAIL_EDGE = 10;
/** past this far in, the corner keeps its round (16 px) */
export const TAIL_INSET = 22;
/* B175 (16 Dec test 2: treat them as horizontal lanes, and squeeze them onto a lane when there is room).
 * The bubbles are packed into lanes: each takes the lane nearest its orb where it fits beside the others, never a new row
 * just because another bubble shares its height. Inside a lane a bubble may slide sideways only as far as its pointer
 * still reaches its own orb (B164); a bubble a lane lower points up through a gap the lane above leaves for its pointer
 * (its corridor), so no pointer runs through another bubble. When nothing fits that way (a narrow window, an orb at the
 * window's edge), a bubble keeps to the window and its pointer sits at its near edge, as before. */

/** a bubble a lane lower keeps this much of the lane above free around its pointer (the pointer is a 10 px square on
 *  its corner: about 14 px across), plus GAP each side */
const POST = 8;
/** what a lane's worth of drop costs against a pixel of sliding sideways: the lane nearest the orbs comes first */
const DROP_COST = 3, SLIDE_COST = 0.5, LOOSE_COST = 1e4;
/** past this many bubbles only the natural order is tried (the room holds MAX_BUBBLES and one event) */
const MAX_ORDERS = 5;

type Spot = { y: number; loose: boolean };
type Solved = { x: number[]; cost: number };

/** each bubble's sideways range: where its pointer still reaches its orb, inside the window ("loose": only the window) */
function rangeOf(p: Place, vw: number, loose: boolean): [number, number] {
  const wlo = GAP, whi = Math.max(GAP, vw - GAP - p.w);
  if (loose) return [wlo, whi];
  const lo = Math.max(wlo, p.cx - p.w + TAIL_EDGE), hi = Math.min(whi, p.cx - TAIL_EDGE);
  if (lo <= hi) return [lo, hi];
  const at = Math.max(wlo, Math.min(whi, p.cx - p.w / 2)); // its orb is past the window's edge: as near as it gets
  return [at, at];
}
const wish = (p: Place, r: [number, number]) => Math.max(r[0], Math.min(r[1], p.cx - p.w / 2));

/** Sideways places for bubbles whose lanes are known (spots), or null when they cannot all fit. Two bubbles are kept
 *  apart sideways only when their heights meet (review S14: lanes joined through a third bubble pushed apart two that
 *  never touch), and a bubble stays out of the corridor a lower bubble's pointer goes up through. Bubbles that all meet
 *  each other are placed together left to right: those that would touch become a block placed where they want it on
 *  average, inside what every member allows. Others are pushed apart pair by pair. */
function solve(items: Place[], spots: (Spot | undefined)[], vw: number): number[] | null {
  type Item = { id: number; c: number; w: number; lo: number; hi: number; want: number; t: number; b: number; post: boolean };
  const row: Item[] = [];
  items.forEach((p, i) => {
    const s = spots[i];
    if (!s) return;
    const r = rangeOf(p, vw, s.loose);
    row.push({ id: i, c: p.cx, w: p.w, lo: r[0], hi: r[1], want: wish(p, r), t: s.y, b: s.y + p.h, post: false });
    // its corridor: a bubble a lane lower (not a loose one) points up through here to its orb
    if (!s.loose && s.y > p.top + 0.5) row.push({ id: -1, c: p.cx, w: POST, lo: p.cx - POST / 2, hi: p.cx - POST / 2, want: p.cx - POST / 2, t: p.top, b: s.y, post: true });
  });
  const clash = (p: Item, q: Item) => !(p.post && q.post) && p.t < q.b + (p.post || q.post ? 0 : GAP) && q.t < p.b + (p.post || q.post ? 0 : GAP);
  const group = row.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
  row.forEach((p, i) => row.forEach((q, j) => j > i && clash(p, q) && (group[root(j)] = root(i))));
  const x: number[] = items.map(() => NaN);
  const groups = new Map<number, Item[]>();
  row.forEach((p, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), p]));
  for (const members of groups.values()) {
    members.sort((p, q) => p.c - q.c);
    const all = members.every((p, i) => members.every((q, j) => j <= i || clash(p, q)));
    const got = (all ? null : apart(members, clash)) ?? side(members);
    if (!got) return null;
    members.forEach((it, n) => it.id >= 0 && (x[it.id] = got[n]));
  }
  return x;
}

type Span = { c: number; w: number; lo: number; hi: number; want: number };
/** left to right, every one apart from the next: blocks placed where their members want them on average */
function side(row: Span[]): number[] | null {
  type Block = { of: number[]; offs: number[]; w: number; lo: number; hi: number; sum: number; left: number };
  const blocks: Block[] = [];
  const fit = (k: Block) => k.lo <= k.hi + 0.01 && ((k.left = Math.max(k.lo, Math.min(k.hi, k.sum / k.of.length))), true);
  for (const [n, it] of row.entries()) {
    const k: Block = { of: [n], offs: [0], w: it.w, lo: it.lo, hi: it.hi, sum: it.want, left: 0 };
    if (!fit(k)) return null;
    blocks.push(k);
    for (let a = blocks[blocks.length - 2], c = blocks[blocks.length - 1]; a && a.left + a.w + GAP > c.left + 0.01; a = blocks[blocks.length - 2], c = blocks[blocks.length - 1]) {
      const off = a.w + GAP;
      a.of.push(...c.of);
      a.offs.push(...c.offs.map((o) => o + off));
      a.lo = Math.max(a.lo, c.lo - off);
      a.hi = Math.min(a.hi, c.hi - off);
      a.sum += c.sum - off * c.of.length;
      a.w += GAP + c.w;
      blocks.pop();
      if (!fit(a)) return null;
    }
  }
  const x = row.map(() => 0);
  for (const k of blocks) k.of.forEach((n, m) => (x[n] = k.left + k.offs[m]));
  return x;
}

/** only the pairs that meet kept apart: each starts where it wants to be, and a pair that touches is pushed apart, half
 *  each way (all of it to the one free to move), until none touches; null when that does not settle */
function apart<T extends Span>(row: T[], clash: (p: T, q: T) => boolean): number[] | null {
  const x = row.map((p) => p.want);
  const pairs: [number, number][] = [];
  row.forEach((p, i) => row.forEach((q, j) => j > i && clash(p, q) && pairs.push([i, j])));
  const clamp = (n: number, v: number) => Math.max(row[n].lo, Math.min(row[n].hi, v));
  const short = (i: number, j: number) => x[i] + row[i].w + GAP - x[j];
  for (let round = 0; round < 120; round++) {
    let moved = false;
    for (const [i, j] of pairs) {
      const need = short(i, j);
      if (need <= 0.01) continue;
      moved = true;
      const fi = row[i].hi - row[i].lo > 0.01, fj = row[j].hi - row[j].lo > 0.01;
      const di = fi && fj ? need / 2 : fi ? need : 0;
      x[i] = clamp(i, x[i] - di);
      x[j] = clamp(j, x[j] + (need - di));
      const left = short(i, j); // one hit its edge: the other takes the rest
      if (left > 0.01) x[i] = clamp(i, x[i] - left);
      if (short(i, j) > 0.01) x[j] = clamp(j, x[j] + short(i, j));
    }
    if (!moved) break;
  }
  return pairs.every(([i, j]) => short(i, j) <= 0.5) ? x : null;
}

/** One order of placing: each bubble in turn takes the nearest lane where everything placed so far still fits (the
 *  others may slide within their ranges to make room); only if none does is it loose. */
function pack(items: Place[], order: number[], vw: number): (Solved & { spots: Spot[] }) | null {
  const spots: (Spot | undefined)[] = items.map(() => undefined);
  let x: number[] | null = null;
  for (const i of order) {
    let done = false;
    for (const loose of [false, true]) {
      const ys = [items[i].top, ...items.flatMap((_, j) => (spots[j] ? [spots[j]!.y + items[j].h + GAP] : []))].filter((y) => y >= items[i].top).sort((a, b) => a - b);
      for (const y of ys) {
        spots[i] = { y, loose };
        const got = solve(items, spots, vw);
        if (got) { x = got; done = true; break; }
      }
      if (done) break;
    }
    if (!done) return null;
  }
  const cost = items.reduce((s, p, i) => s + DROP_COST * (spots[i]!.y - p.top) + SLIDE_COST * Math.abs(x![i] - wish(p, rangeOf(p, vw, false))) + (spots[i]!.loose ? LOOSE_COST : 0), 0);
  return { x: x!, cost, spots: spots as Spot[] };
}

function orders(n: number): number[][] {
  if (n <= 1) return [[...Array(n).keys()]];
  const out: number[][] = [];
  for (const rest of orders(n - 1)) for (let k = 0; k <= rest.length; k++) out.push([...rest.slice(0, k), n - 1, ...rest.slice(k)]);
  return out;
}

/** Where each bubble goes (B175 lanes): under its orb on the nearest lane with room, its pointer reaching its orb. The
 *  natural order (top to bottom, left to right) is tried first; when it had to drop or loosen a bubble, every other
 *  order is tried too and the one that keeps the bubbles nearest their orbs wins. */
export function spread(items: Place[], vw: number): { left: number; top: number }[] {
  if (!items.length) return [];
  const natural = items.map((_, i) => i).sort((a, b) => items[a].top - items[b].top || items[a].cx - items[b].cx);
  let best = pack(items, natural, vw);
  if (best && items.length <= MAX_ORDERS && best.spots.some((s, i) => s.loose || s.y > items[i].top + 0.5))
    for (const o of orders(items.length)) {
      const order = o.map((k) => natural[k]);
      const got = pack(items, order, vw);
      if (got && got.cost < best.cost - 0.01) best = got;
    }
  return items.map((p, i) => ({ left: Math.round(best ? best.x[i] : Math.max(GAP, p.cx - p.w / 2)), top: Math.round(best ? best.spots[i].y : p.top) }));
}

/** B164: the pointer's x inside a bubble at `left`, `w` wide: under the orb's centre, or as near it as the bubble's edge
 *  allows (a bubble off to the left of its orb points from its far right, and the other way round) */
export const tailX = (cx: number, left: number, w: number) => Math.round(w <= 2 * TAIL_EDGE ? w / 2 : Math.max(TAIL_EDGE, Math.min(w - TAIL_EDGE, cx - left)));
/** the corner a pointer that close to the side takes the place of (squared off), else null */
export const tailCorner = (x: number, w: number): "left" | "right" | null => (x < TAIL_INSET ? "left" : x > w - TAIL_INSET ? "right" : null);

/** a box on screen: does a bubble at (left, top, w, h) cover it */
export type Box = { l: number; t: number; r: number; b: number };
export const covers = (x: { left: number; top: number; w: number; h: number }, o: Box) => x.left < o.r && o.l < x.left + x.w && x.top < o.b && o.t < x.top + x.h;

/** an orb's round glass on screen: its centre and radius */
export type Glass = { x: number; y: number; r: number };
/** does a bubble at (left, top, w, h) lie over a round glass (the nearest point of the box is inside the circle) */
export const hides = (x: { left: number; top: number; w: number; h: number }, g: Glass) => {
  const dx = g.x - Math.max(x.left, Math.min(g.x, x.left + x.w));
  const dy = g.y - Math.max(x.top, Math.min(g.y, x.top + x.h));
  return dx * dx + dy * dy < g.r * g.r;
};

/** A bubble to lay out: where it hangs under its orb (Place), the line its foot may reach above the orb (`above`: the
 *  bubble's bottom when it sits over its orb instead), and the other orbs it must not hide (`avoid`). */
export type Hang = Place & { above?: number; avoid?: Glass[] };
export type Hung = { left: number; top: number; tail: "up" | "down"; tailX: number; corner: "left" | "right" | null; through: boolean };
/** the highest a bubble may go when it moves above its orb (under the top bar) */
export const MIN_TOP = 60;

/** Every bubble's place, pointer and side. Under its orb, the rows spread as above; a bubble that would hide another orb
 *  (an orbit puts one under another) goes above its own orb, pointing down, when that is clear of the top bar, the
 *  other orbs and the other bubbles; else it stays and lets clicks through to the orb under it. */
export function placeBubbles(items: Hang[], vw: number): Hung[] {
  const at = spread(items, vw);
  const out: Hung[] = items.map((it, i) => {
    const x = tailX(it.cx, at[i].left, it.w);
    return { left: at[i].left, top: at[i].top, tail: "up", tailX: x, corner: tailCorner(x, it.w), through: false };
  });
  const box = (i: number, top = out[i].top) => ({ left: out[i].left, top, w: items[i].w, h: items[i].h });
  const asBox = (x: { left: number; top: number; w: number; h: number }): Box => ({ l: x.left, t: x.top, r: x.left + x.w, b: x.top + x.h });
  items.forEach((it, i) => {
    const onOrb = (top: number) => (it.avoid ?? []).some((g) => hides(box(i, top), g));
    if (!onOrb(out[i].top)) return;
    const up = it.above !== undefined ? Math.round(it.above - it.h) : -1;
    const free = up >= MIN_TOP && !onOrb(up) && out.every((_, j) => j === i || !covers(box(i, up), asBox(box(j))));
    if (free) Object.assign(out[i], { top: up, tail: "down" as const });
    else out[i].through = true;
  });
  return out;
}

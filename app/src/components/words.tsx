// A spoken line, word by word (B101). The words come in a few at a time and the line is centred, so every new word used to
// jerk the whole row to the left. Here each word keeps its body: it glides to its new place in the row, a new one
// fades in where it lands, and the part not settled yet is dimmer until its sentence is done.
import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { layLines, lineTexts, tailFits, tokensOf, type Lines } from "@/lib/caption-lines";
import { cn } from "@/lib/utils";
import { FEEL, advance, still, type Gap } from "@/lib/spring";
import { onFrame, reduced } from "@/lib/motion";

/** `said`: how many characters are settled (all of them when absent) */
export function Words({ text, said = Infinity, style, caret, fresh }: { text: string; said?: number; style?: CSSProperties; /** more is coming: a cursor after the last word */ caret?: boolean; /** a new line of a caption already being said: its first words fade in too */ fresh?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const pen = useRef<HTMLSpanElement>(null);
  const places = useRef<{ x: number; y: number }[]>([]);
  const gaps = useRef(new Map<HTMLElement, Gap>());
  const stop = useRef<(() => void) | null>(null);
  // the line slides its window over a long monologue ("...the latest words"): then the words are new ones, not moved ones
  const parts = text.split(/(\s+)/);
  useLayoutEffect(() => {
    const els = [...(ref.current?.children ?? [])] as HTMLElement[];
    const was = places.current;
    places.current = els.map((e) => ({ x: e.offsetLeft, y: e.offsetTop }));
    if (reduced()) return;
    els.forEach((e, i) => {
      const a = was[i], b = places.current[i], left = gaps.current.get(els[i - 1]);
      if (!a && i && left && Math.abs(places.current[i - 1].y - b.y) < 4) { // a new word holds on to the one before it
        gaps.current.set(e, { ...left });
        e.style.translate = `${left.x.toFixed(2)}px`;
        return;
      }
      if (!a || Math.abs(a.y - b.y) > 4 || Math.abs(a.x - b.x) < 0.6 || Math.abs(a.x - b.x) > 160) return; // to another row: it is simply there
      const g = gaps.current.get(e) ?? { x: 0, v: 0 };
      gaps.current.set(e, { x: g.x + a.x - b.x, v: g.v });
      e.style.translate = `${(g.x + a.x - b.x).toFixed(2)}px`;
    });
    const follow = () => { if (pen.current) pen.current.style.translate = (ref.current?.lastElementChild as HTMLElement | null)?.style.translate ?? ""; };
    follow();
    if (!gaps.current.size || stop.current) return;
    let last = -1;
    stop.current = onFrame((t) => {
      const dt = last < 0 ? 1 / 60 : Math.min(1 / 30, t - last);
      last = t;
      for (const [e, g] of gaps.current) {
        const n = advance(g, FEEL.word, dt), done = still(n) || !e.isConnected;
        if (done) gaps.current.delete(e); else gaps.current.set(e, n);
        e.style.translate = done ? "" : `${n.x.toFixed(2)}px`;
      }
      follow();
      if (!gaps.current.size) { stop.current?.(); stop.current = null; }
    });
  }, [text]);
  useLayoutEffect(() => () => { stop.current?.(); stop.current = null; }, []);
  // a line that comes from another place (the pill's, the orbit's) is already said: only words that join it later fade in
  const joined = useRef(false);
  useLayoutEffect(() => { joined.current = true; }, []);
  const late = joined.current || !!fresh;
  const there = useRef(0);
  const before = there.current;
  useLayoutEffect(() => { there.current = parts.length; });
  let at = 0;
  return (
    <><span ref={ref} style={style}>
      {parts.map((w, i) => {
        at += w.length;
        if (!w) return null;
        return /^\s+$/.test(w) ? " " : <span key={i} data-new={late && i >= before ? "" : undefined} className={cn("m-word inline-block", at > said && "opacity-55")}>{w}</span>;
      })}
    </span>{caret && <span ref={pen} className="inline-block"><span className="ml-0.5 inline-block h-[0.9em] w-[2px] translate-y-[0.1em] animate-pulse bg-current opacity-50" /></span>}</>
  );
}

/* ------------------------------------------------------------------ B174: lines that stay */

let pen: CanvasRenderingContext2D | null | undefined;
/** how wide a line of text is in a font (the canvas measures it; letter spacing where the browser can) */
function widthOf(font: string, spacing: string, text: string) {
  if (pen === undefined) pen = document.createElement("canvas").getContext("2d");
  if (!pen) return text.length * 9;
  pen.font = font;
  if ("letterSpacing" in pen) (pen as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = spacing === "normal" ? "0px" : spacing;
  return pen.measureText(text).width;
}
/** a line leaves this much room at its end: the cursor, and what the canvas and the page round differently */
const SLACK = 10;

const Line = memo(function Line({ text, said, style, caret, fresh, tail }: { text: string; said: number; style?: CSSProperties; caret: boolean; fresh: boolean; tail?: ReactNode }) {
  return (
    <div className="whitespace-nowrap">
      <Words text={text} said={said} style={style} caret={caret} fresh={fresh} />
      {tail}
    </div>
  );
});

/** B174 (16 Dec test 2: a caption that restructures itself mid-line reads as weird): a
 *  caption that breaks its own lines (lib/caption-lines.ts). A line once shown keeps its words: new ones go on the end of
 *  the last line, and one that does not fit starts a new line under it, so the full line above moves up whole. Each
 *  line is centred and never wrapped by the browser. `room`: the width the lines may take (default: this box's own). */
export function StableLines({ text, said = Infinity, style, caret, tail, tailText, room }: { text: string; said?: number; style?: CSSProperties; caret?: boolean; /** after the last word: "(cut off)" */ tail?: ReactNode; /** the tail's words, to see if it fits on the last line (else it has a row of its own) */ tailText?: string; room?: (el: HTMLElement) => number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; font: string; spacing: string } | null>(null);
  const roomOf = useRef(room);
  roomOf.current = room;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      const cs = getComputedStyle(el);
      const w = Math.floor(roomOf.current ? roomOf.current(el) : el.clientWidth);
      const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      setBox((b) => (b && b.w === w && b.font === font && b.spacing === cs.letterSpacing ? b : { w, font, spacing: cs.letterSpacing }));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    const fonts = document.fonts;
    fonts?.addEventListener?.("loadingdone", read);
    addEventListener("resize", read);
    return () => (ro.disconnect(), fonts?.removeEventListener?.("loadingdone", read), removeEventListener("resize", read));
  }, []);
  const words = useMemo(() => tokensOf(text), [text]);
  const laid = useRef<{ key: string; lines: Lines } | null>(null);
  const key = box ? `${box.w}|${box.font}|${box.spacing}` : "";
  const fits = (s: string) => !!box && widthOf(box.font, box.spacing, s) <= box.w - SLACK;
  const lines = useMemo(() => {
    if (!box || box.w <= 0) return { words, starts: [0] };
    // the same room and letters: the lines shown so far stay; else (the window changed) they are laid again
    const l = layLines(laid.current?.key === key ? laid.current.lines : null, words, fits);
    laid.current = { key, lines: l };
    return l;
  }, [words, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = lineTexts(lines);
  // review S14: "(cut off)" on the last line only when the line still fits with it
  const own = !!tail && !!tailText && !!box && !tailFits(rows[rows.length - 1].text, tailText, fits);
  return (
    <div ref={ref} data-caption-lines={rows.length}>
      {rows.map((r, n) => (
        <Line key={r.start} text={r.text} said={said - r.from} style={style} caret={!!caret && n === rows.length - 1} fresh={n > 0} tail={n === rows.length - 1 && !own ? tail : undefined} />
      ))}
      {own && <div className="whitespace-nowrap" data-caption-tail="">{tail}</div>}
    </div>
  );
}

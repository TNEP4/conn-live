// The motion system as React parts (B101): lib/spring.ts is the maths, lib/motion.ts the page, this file the hooks.
//   useGlide  this thing goes to its new place when the layout moves it (with `body`: also from one place to another)
//   useEdges  this surface grows and shrinks with its content (an absolute layer under it)
//   useStay   keep something on screen while it leaves; CSS does the leaving (styles.css, "motion")
//   Pane      a region of the room: it opens out of the edge it shares with its neighbour, and closes back into it
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { CSS_MS } from "@/lib/spring";
import { keepLeaving, type Kept } from "@/lib/leaving";
import { addEdges, addGlide, reduced, touch, type GlideOptions } from "@/lib/motion";

/** false inside something that is on its way out: its orbs and captions may already live elsewhere */
const Here = createContext(true);

/** `null`: this one stays where the layout puts it. */
export function useGlide<T extends HTMLElement>(o: GlideOptions | null = {}): RefObject<T | null> {
  const ref = useRef<T>(null);
  const g = useRef<ReturnType<typeof addGlide> | null>(null);
  const on = useContext(Here);
  useLayoutEffect(() => {
    if (!ref.current || !o) return;
    const mine = (g.current = addGlide(ref.current, o));
    return () => mine.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o?.body, !o]);
  useLayoutEffect(() => { if (o) g.current?.set(o, on); });
  return ref;
}

export function useEdges<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  const on = useContext(Here);
  const e = useRef<ReturnType<typeof addEdges> | null>(null);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const mine = (e.current = addEdges(ref.current, {}));
    return () => mine.remove();
  }, []);
  useLayoutEffect(() => e.current?.set({}, on));
  return ref;
}

/** "in" while shown, "out" for the moment it takes to leave, then null. Shown again on its way out, it turns round. */
export function useStay(show: boolean, ms: number = CSS_MS.quick): "in" | "out" | null {
  const [stay, setStay] = useState(show);
  if (show && !stay) setStay(true);
  useEffect(() => {
    if (show || !stay) return;
    const t = setTimeout(() => setStay(false), reduced() ? 0 : ms + 20);
    return () => clearTimeout(t);
  }, [show, stay, ms]);
  return show ? "in" : stay ? "out" : null;
}

/** A list whose members leave one by one: the ones that just left stay a moment, marked `gone` (class m-leave). */
export function useLeaving<T>(list: T[], id: (x: T) => string): Kept<T>[] {
  const key = list.map(id).join("\n");
  const [seen, setSeen] = useState(key);
  const [kept, setKept] = useState(() => keepLeaving([], list, id));
  if (seen !== key) { setSeen(key); setKept(keepLeaving(kept, list, id)); }
  const leaving = kept.some((k) => k.gone);
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setKept((k) => k.filter((x) => !x.gone)), reduced() ? 0 : CSS_MS.calm + 20);
    return () => clearTimeout(t);
  }, [leaving, key]);
  return kept.map((k) => (k.gone ? k : { item: list.find((x) => id(x) === id(k.item)) ?? k.item, gone: false }));
}

/** The last thing there was, for what is leaving. */
export function useLast<T>(value: T | null | undefined): T | null {
  const last = useRef<T | null>(value ?? null);
  if (value !== null && value !== undefined) last.current = value;
  return last.current;
}

/** Something that comes and goes with `show`. How is in its class (styles.css): m-fade and m-rise both ways, m-out only on
 *  the way out (what is in it arrives by itself). While it leaves it keeps its last content, takes no clicks, and gives
 *  its orbs and captions away. */
export function Stay({ show, className, ms, children, ...rest }: { show: boolean; ms?: number } & HTMLAttributes<HTMLDivElement>) {
  const stay = useStay(show, ms);
  const kept = useRef<ReactNode>(children); // let go of it once it has left
  if (show) kept.current = children;
  if (!stay) return (kept.current = null);
  return (
    <div {...rest} className={cn(className, stay === "out" && "pointer-events-none")} data-leaving={stay === "out" ? "" : undefined} inert={stay === "out"}>
      <Here.Provider value={show}>{kept.current}</Here.Provider>
    </div>
  );
}

/** The column of the call: no surface of its own, so it does not slide. Its orbs go where they live next, the rest fades
 *  out in the place it had. */
export function Column({ show, className, style, children }: { show: boolean; className?: string; style?: CSSProperties; children: ReactNode }) {
  const stay = useStay(show);
  const ref = useRef<HTMLDivElement>(null);
  const kept = useRef({ children, box: {} as CSSProperties });
  if (show) kept.current.children = children;
  useLayoutEffect(() => {
    const e = ref.current;
    if (show && e) kept.current.box = { position: "absolute", left: e.offsetLeft, top: e.offsetTop, width: e.offsetWidth, height: e.offsetHeight };
  });
  if (!stay) return (kept.current.children = null);
  return (
    <div ref={ref} className={cn(className, "m-out", !show && "pointer-events-none")} style={show ? style : kept.current.box} data-leaving={show ? undefined : ""} inert={!show}>
      <Here.Provider value={show}>{kept.current.children}</Here.Provider>
    </div>
  );
}

/** A region of the room. Its place in the row is the layout's at once; the frame's edges follow (lib/motion.ts). */
export function Pane({ show, order, bare, className, style, over, children }: {
  show: boolean;
  /** its place in the row, left to right */
  order: number;
  /** edge to edge: no card around it */
  bare?: boolean;
  className?: string;
  style?: CSSProperties;
  /** what belongs to the pane but sticks out of it (a drag handle) */
  over?: ReactNode;
  children: ReactNode;
}) {
  const [alive, setAlive] = useState(show);
  if (show && !alive) setAlive(true);
  const frame = useRef<HTMLDivElement>(null);
  const edges = useRef<ReturnType<typeof addEdges> | null>(null);
  const kept = useRef({ children, bare });
  if (show) kept.current = { children, bare };
  useLayoutEffect(() => {
    if (!frame.current) return;
    const mine = (edges.current = addEdges(frame.current, { order }));
    return () => mine.remove();
  }, [alive, order]);
  useLayoutEffect(() => edges.current?.set({ order, onGone: () => setAlive(false) }, show));
  if (!show && !alive) return (kept.current.children = null);
  const was = edges.current?.local;
  const flat = kept.current.bare;
  return (
    <div data-pane-slot={order} className={show ? cn("relative min-w-0", className) : "pointer-events-none absolute"} style={show ? style : was && { left: was.left, top: was.top, width: was.width, height: was.height }} inert={!show}>
      <div ref={frame} data-pane-frame="" className={cn("m-frame absolute inset-0 overflow-hidden border", flat ? "rounded-none border-y-transparent border-r-transparent bg-background" : "rounded-2xl bg-card")}>
        <div data-pane-content="" className="absolute left-0 top-0 size-full">
          <Here.Provider value={show}>{kept.current.children}</Here.Provider>
        </div>
      </div>
      {show && over}
    </div>
  );
}

export { touch };

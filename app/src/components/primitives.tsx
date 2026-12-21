// Shared bits: participant avatars, the panel card, the tab style, region controls.
import { CornersInIcon, CornersOutIcon, XIcon } from "@phosphor-icons/react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import type { ReactNode } from "react";
import claudeLogo from "@/assets/claude.svg";
import geminiLogo from "@/assets/gemini.svg";
import hermesLogo from "@/assets/hermes.svg";
import codexLogo from "@/assets/codex.svg";
import antigravityLogo from "@/assets/antigravity.svg";
import { cn } from "@/lib/utils";
import { useMember, type Member } from "@/lib/roster";
import type { Mark } from "@/lib/orb-look";
import { useLook } from "./presence";
import { useInk } from "@/lib/ink";
import { FIT, MARK_MAX } from "@/lib/mark-weight";
import { useMarkFit } from "@/lib/mark-measure";

export type Who = string;

const mask = (src: string) => ({ mask: `url("${src}") center/contain no-repeat`, WebkitMask: `url("${src}") center/contain no-repeat` });
const MARKS: Partial<Record<Mark, string>> = { claude: claudeLogo, spark: geminiLogo, "logo:hermes": hermesLogo, "logo:codex": codexLogo, "logo:antigravity": antigravityLogo };
/** an `img:<file>` avatar: a file in the room's assets/ folder, served at /avatars/<file> (never a remote URL) */
export const imgSrc = (avatar: string) => (/^img:[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.(svg|png|jpe?g|webp)$/i.test(avatar) ? `/avatars/${avatar.slice(4)}` : undefined);

const isMarkFile = (src: string) => /\.svg$/i.test(src);

/** An agent's orb as a still: the same glass and the same white logo, in CSS (a chat has dozens). 11 Dec: the avatars wore
 *  the raw roster colour, and Alpha's #0000ef on the dark theme could not be read. */
function Glass({ m, size }: { m: Member; size: number }) {
  const { look } = useLook(m, m.kind === "voice" ? "conn" : undefined);
  const { hi, hue, lo, alt } = look.paint;
  const file = MARKS[look.mark] ?? (look.mark.startsWith("img:") ? `/avatars/${look.mark.slice(4)}` : undefined);
  // B231: every logo at Claude's visual weight, its ink centred (lib/mark-weight.ts), as on the canvas orbs. The box is
  // the mark's square at FIT (0.8), so Claude's mark keeps its old size here (0.56 of the glass)
  const fit = useMarkFit(file, MARK_MAX[look.mark]); // B265: Codex's >_ held at x1.6
  const box = (size * 0.56) / FIT;
  return (
    <span className="grid size-full place-items-center rounded-full" style={{ background: `radial-gradient(circle at 70% 96%, color-mix(in srgb, ${alt} 55%, transparent), transparent 42%), radial-gradient(circle at 32% 24%, ${hi}, ${hue} 42%, ${lo} 108%)` }}>
      {file ? (
        <span className="block bg-white" data-mark-scale={fit.scale.toFixed(2)} style={{ width: box * FIT, height: box * FIT, transform: `translate(${fit.dx * box}px, ${fit.dy * box}px) scale(${fit.scale})`, ...mask(file) }} />
      ) : look.mark.startsWith("letter:") ? (
        <span className="font-semibold leading-none text-white [text-shadow:0_1px_2px_rgb(0_0_0/.45)]" style={{ fontSize: Math.round(size * 0.46) }}>{look.mark.slice(7)}</span>
      ) : null}
    </span>
  );
}

/** B176 (16 Dec test 2: it could just be a tiny orb that looks like the orb of the agent): an agent named in a
 *  message or in the composer. A tiny copy of its own orb (the same glass, colour and logo) and its name, in its colour,
 *  on the line like any word: no chip, no box, never taller than the text. */
export function AgentTag({ who, className, name }: { who: Who; className?: string; /** the name to show, when it is not the roster's (a token from another room) */ name?: string }) {
  const m = useMember(who);
  const ink = useInk();
  // B196 (S15: the orb sat low against the text): the tag is a row whose baseline is its name's, so it sits on the line
  // like any word, and the orb, 1em, is centred on that line (not on the baseline). The same in the composer and the chat.
  return (
    <span data-agent-tag={m.id} className={cn("inline-flex items-baseline gap-[0.25em] whitespace-nowrap font-medium", className)} style={{ color: ink(m.color) }}>
      <span aria-hidden data-agent-orb="" className="relative block size-[1em] shrink-0 self-center rounded-full">
        <Glass m={m} size={TAG_PX} />
      </span>
      <span>{name ?? m.name}</span>
    </span>
  );
}
/** the size the tag's glass draws its mark for (the glass itself is 1em of whatever text it sits in) */
const TAG_PX = 14;

/** A participant's avatar, drawn from the roster entry (unknown ids get a tinted initial). */
export function Avatar({ who, size = 28, status }: { who: Who; size?: number; status?: "speaking" | "busy" }) {
  const m = useMember(who);
  const s = { width: size, height: size };
  const img = imgSrc(m.avatar);
  const glyph = m.avatar.startsWith("glyph:") ? m.avatar.slice(6) : undefined;
  const initial = (m.name.trim()[0] || "?").toUpperCase();
  const tint = { backgroundColor: `color-mix(in oklab, ${m.color}, var(--background) 86%)`, color: m.color };
  const photo = img && !isMarkFile(img);
  let face: ReactNode;
  if (!photo && m.kind !== "human" && m.avatar !== "tool" && m.avatar !== "system") face = <Glass m={m} size={size} />;
  else if (m.avatar === "initial" && m.kind === "human")
    face = <span className="grid size-full place-items-center rounded-full bg-foreground font-semibold text-background" style={{ fontSize: Math.round(size * 0.4) }}>{initial}</span>;
  else if (img && isMarkFile(img))
    face = (
      <span className="grid size-full place-items-center rounded-full" style={{ backgroundColor: m.color }}>
        <img src={img} alt="" draggable={false} className="object-contain" style={{ width: size * 0.6, height: size * 0.6 }} />
      </span>
    );
  else if (img) face = <img src={img} alt="" draggable={false} className="size-full rounded-full bg-muted object-cover" />;
  else if (m.avatar === "system") face = <span className="size-full rounded-full bg-muted" />;
  else
    face = (
      <span className="grid size-full place-items-center rounded-full font-semibold" style={{ ...tint, fontSize: Math.round(size * 0.42) }}>
        {glyph && glyph.length <= 2 ? glyph : initial}
      </span>
    );
  return (
    <span className="relative grid shrink-0 place-items-center rounded-full ring-2 ring-background" style={s}>
      {face}
      {status && <span className={cn("absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-background", status === "speaking" ? "bg-live" : "animate-pulse bg-director")} />}
    </span>
  );
}

/** Colour dot for any source. */
export function Dot({ who, className }: { who: string; className?: string }) {
  const m = useMember(who);
  return <span className={cn("shrink-0 rounded-full", className ?? "size-1.5")} style={{ backgroundColor: m.color, opacity: m.id === "system" ? 0.6 : undefined }} />;
}

/* Every region right of the orb is the same card: same top, same 48px header, same tab style */
export const PANEL = "flex min-h-0 flex-col overflow-hidden bg-card"; // its border and corners are the pane's (motion.tsx)
export const PANEL_HEAD = "flex h-12 shrink-0 items-center gap-2 border-b px-2";
export const TAB =
  "flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-muted-foreground outline-none hover:text-foreground data-[selected]:bg-muted data-[selected]:text-foreground focus-visible:ring-2 focus-visible:ring-ring";
export const ICON_BTN = "grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function Tip({ label, children }: { label: ReactNode; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent className="z-50 rounded-md bg-foreground px-2 py-1 text-[12px] text-background shadow-md">{label}</TooltipContent>
    </Tooltip>
  );
}

/** The buttons at the right of a region's header (`children` come first). They keep to its right edge while it changes size. */
export function RegionControls({ full, label, onToggleFull, onClose, children }: { full?: boolean; label: string; onToggleFull: () => void; onClose: () => void; children?: ReactNode }) {
  return (
    <div data-end="" className="relative ml-auto flex items-center gap-0.5 bg-card">
      {children}
      <button type="button" aria-label={full ? `Restore ${label}` : `Expand ${label}`} title={full ? "Restore" : "Expand"} className={ICON_BTN} onClick={onToggleFull}>
        {full ? <CornersInIcon size={16} /> : <CornersOutIcon size={16} />}
      </button>
      <button type="button" aria-label={`Close ${label}`} title="Close" className={ICON_BTN} onClick={onClose}>
        <XIcon size={15} />
      </button>
    </div>
  );
}

export const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
export const fmtClock = (iso: string) => {
  const d = new Date(iso);
  return isNaN(+d) ? iso : d.toTimeString().slice(0, 5);
};

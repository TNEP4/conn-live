// *.choices.json: 2-4 options as cards. A click is choices.pick({ card, option }) with the card's revision
// (decision 15); a pick said aloud arrives as a new artifact version. The pick shows on the card either way.
import { CheckIcon, CircleNotchIcon } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { doAction, HttpError } from "@/lib/api";
import { isHuman, memberOf, useRoster } from "@/lib/roster";
import { useStore } from "@/lib/store";
import { showToast } from "@/lib/toast";
import type { Artifact } from "@/lib/types";
import { cn } from "@/lib/utils";
import { resolveUrl, useText } from "./common";

type Option = { id?: string; title: string; detail?: string; sketch?: string; image?: string };
type Card = { id?: string; title?: string; prompt?: string; options?: Option[]; multi?: boolean; picked?: unknown; selection?: unknown; choice?: unknown; picked_by?: string; by?: string; rev?: number };

const LETTERS = "ABCD";
const toIds = (x: unknown): string[] => (x == null ? [] : Array.isArray(x) ? x.map(String) : typeof x === "object" ? toIds((x as { option?: unknown; id?: unknown }).option ?? (x as { id?: unknown }).id) : [String(x)]);

export function ChoicesView({ a }: { a: Artifact }) {
  const text = useText(a);
  const roster = useRoster();
  const observer = useStore((s) => s.control === "other");
  const [optimistic, setOptimistic] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setOptimistic(null), [a.version]);
  const card = useMemo<Card | null>(() => {
    if (!text) return null;
    try {
      return JSON.parse(text) as Card;
    } catch {
      return null;
    }
  }, [text]);
  if (text === null) return <div className="grid h-full place-items-center text-muted-foreground"><CircleNotchIcon className="animate-spin" /></div>;
  if (!card?.options?.length) return <div className="grid h-full place-items-center text-[13px] text-muted-foreground">This choices card is empty or not valid JSON.</div>;
  const options = card.options.slice(0, 4).map((o, i) => ({ ...o, id: o.id ?? String(i + 1) }));
  const picked = optimistic ?? toIds(card.picked ?? card.selection ?? card.choice);
  const pickedBy = card.picked_by ?? card.by;
  const cardId = card.id ?? a.name.replace(/\.choices\.json$/i, "");
  const cols = options.length === 3 ? "grid-cols-3" : "grid-cols-2";

  const pick = async (id: string) => {
    if (observer || busy) return;
    const next = card.multi ? (picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]) : [id];
    setOptimistic(next);
    setBusy(true);
    try {
      await doAction("choices.pick", { card: cardId, option: id }, { expected_rev: card.rev ?? a.version });
    } catch (e) {
      setOptimistic(null);
      showToast({ text: e instanceof HttpError && e.status === 409 ? "That card changed meanwhile: showing the latest" : "Could not record the pick", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-[860px] flex-col justify-center px-10 py-10">
        <div className="text-[12px] font-medium uppercase tracking-[0.08em] text-muted-foreground">{card.multi ? "Pick any" : "Pick one"}</div>
        <h2 className="mt-2 text-balance text-[26px] font-semibold leading-tight tracking-tight">{card.title || card.prompt || "Which way?"}</h2>
        {card.prompt && card.title && <p className="mt-1.5 text-[14px] text-muted-foreground">{card.prompt}</p>}
        <div className={cn("mt-7 grid gap-3", cols)}>
          {options.map((o, i) => {
            const on = picked.includes(o.id);
            const dim = picked.length > 0 && !on && !card.multi;
            const img = o.image || (o.sketch && /\.(png|jpe?g|gif|webp|svg)$/i.test(o.sketch) ? o.sketch : undefined);
            return (
              <button
                key={o.id}
                type="button"
                disabled={observer}
                aria-pressed={on}
                onClick={() => void pick(o.id)}
                className={cn(
                  "group/opt relative flex flex-col rounded-2xl border bg-card p-4 text-left outline-none transition-[box-shadow,opacity,transform] duration-150 hover:-translate-y-px hover:shadow-[0_10px_30px_-16px_rgb(0_0_0/0.3)] focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:translate-y-0",
                  on && "border-transparent ring-2 ring-voice",
                  dim && "opacity-55",
                )}
              >
                <span className="flex items-center gap-2">
                  <span className={cn("grid size-6 place-items-center rounded-full font-mono text-[11.5px] font-medium", on ? "bg-voice text-white" : "bg-muted text-muted-foreground")}>{on ? <CheckIcon size={12} weight="bold" /> : LETTERS[i]}</span>
                  {on && <span className="text-[11.5px] font-medium text-voice">{pickedBy && !isHuman(pickedBy) ? `Picked by ${memberOf(roster, pickedBy).name}` : "Picked"}</span>}
                </span>
                {img && <img src={resolveUrl(img)} alt="" className="mt-3 h-28 w-full rounded-lg border bg-muted/40 object-contain" />}
                {o.sketch && !img && <span className="mt-3 block whitespace-pre font-mono text-[11px] leading-tight text-muted-foreground">{o.sketch}</span>}
                <span className="mt-3 text-[15px] font-semibold leading-snug">{o.title}</span>
                {o.detail && <span className="mt-1 text-[13px] leading-snug text-muted-foreground">{o.detail}</span>}
              </button>
            );
          })}
        </div>
        <p className="mt-5 text-[12.5px] text-muted-foreground">{observer ? "Watching: picks happen in the controlling tab." : picked.length ? "Click another card or say so to change it." : "Click a card, or just say which one."}</p>
      </div>
    </div>
  );
}

// The one toast. It lives above whatever owns the bottom edge and never covers an input: above the dock
// when the orb column is on screen, otherwise above the floating caption and the chat composer.
// A view proposal waits in the stage bar (stage-bar.tsx); with no stage bar on screen it shows here, under any toast.
import { ArrowCounterClockwiseIcon, XIcon } from "@phosphor-icons/react";
import { dismissToast, showToast, useToast, type Toast } from "@/lib/toast";
import { acceptProposal, dismissProposal, useBarOnScreen, useProposal, type Proposal } from "@/lib/proposal";
import { cn } from "@/lib/utils";
import { Stay, useGlide } from "./motion";
import { Avatar } from "./primitives";

export function ToastView({ bottom, className }: { bottom: number; className?: string }) {
  const t = useToast();
  const p = useProposal();
  const barred = useBarOnScreen();
  const card = t ? toastOf(t) : p && !barred ? fromProposal(p) : null;
  return (
    <Stay show={!!card} className={cn("m-out pointer-events-none absolute inset-x-0 z-[60] flex justify-center px-4", className)} style={{ bottom }}>
      {card && <ToastCard key={card.key} t={card.t} act={card.act} close={card.close} />}
    </Stay>
  );
}

/** `act`: what its button does; `close`: what its dismiss does */
type Card = { key: string; t: Toast; act: () => void; close: () => void };
const toastOf = (t: Toast): Card => ({ key: `t${t.id}`, t, act: () => (dismissToast(t.id), t.action?.run()), close: () => dismissToast(t.id) });
/** a proposal as a toast: Apply (or Show), and a way to say no. A watching tab cannot apply it: it stays, and a toast
 *  says how to take over (review P2). */
const fromProposal = (p: Proposal): Card => ({
  key: `p${p.id}`,
  t: { id: 0, who: p.who, text: p.text, duration: p.duration, action: { label: p.label, kind: "show", run: () => {} } },
  act: () => void (acceptProposal(p) === "watching" && showToast({ text: "This tab is watching. Take over to change the room." })),
  close: () => dismissProposal(p.id),
});
function ToastCard({ t, act, close }: { t: Toast; act: () => void; close: () => void }) {
  const ref = useGlide<HTMLDivElement>({ feel: "pane" }); // whatever owns the bottom edge may change under it
  return (
    <div ref={ref} className="flex max-w-full">
      <div
        role="status"
        aria-live="polite"
        className={cn(
          "m-rise pointer-events-auto flex max-w-full items-center gap-3 rounded-full border bg-background/85 py-1.5 pl-1.5 pr-1.5 text-[13px] shadow-[0_10px_40px_-16px_rgb(0_0_0/0.3)] backdrop-blur-2xl",
          !t.who && "pl-4",
          t.tone === "error" && "border-destructive/40",
        )}
      >
        {t.who && <Avatar who={t.who} size={24} />}
        <span className="min-w-0 truncate">{t.text}</span>
        {t.action?.kind === "show" ? (
          <>
            <button
              type="button"
              onClick={act}
              className="shrink-0 rounded-full bg-foreground px-3 py-1 font-medium text-background"
            >
              {t.action.label}
            </button>
            <button type="button" aria-label="Not now" title="Not now" onClick={close} className="-ml-2 grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
              <XIcon size={12} />
            </button>
          </>
        ) : t.action ? (
          <button
            type="button"
            onClick={act}
            className="flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {t.action.kind === "undo" && <ArrowCounterClockwiseIcon size={13} />}
            {t.action.label}
          </button>
        ) : (
          <button type="button" aria-label="Dismiss" onClick={close} className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
            <XIcon size={12} />
          </button>
        )}
      </div>
    </div>
  );
}

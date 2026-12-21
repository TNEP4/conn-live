// "Open in Conn?" for an outside link (contract v1.5): Open in Conn is the primary button, with Copy link and Open in
// browser beside it. A site that refuses to be framed (the server reads its headers, a host list backs it up) says
// so and makes the browser the primary button instead. Nothing is asked of the site until a button is pressed: the address
// can come from a generated page and carry what is in it (Codex review of round 5, 1). Esc or a click outside closes it.
import { AppWindowIcon, ArrowSquareOutIcon, CircleNotchIcon, CopyIcon, ProhibitIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useState, type AnchorHTMLAttributes, type ReactNode } from "react";
import { canFrame, closeLinkPrompt, copyLink, knownUnframable, onLinkClick, openInBrowser, openInConn, promptNow, STAGE_MARK, useLinkPrompt } from "@/lib/links";
import { cn } from "@/lib/utils";
import { Stay } from "./motion";

export function LinkDialog() {
  const p = useLinkPrompt();
  return (
    <Stay show={!!p} className="m-fade fixed inset-0 z-[85] grid place-items-center bg-black/40 p-4" onClick={closeLinkPrompt} role="dialog" aria-modal="true" aria-label="Open link">
      {p && <LinkCard p={p} />}
    </Stay>
  );
}

function LinkCard({ p }: { p: NonNullable<ReturnType<typeof useLinkPrompt>> }) {
  const [frame, setFrame] = useState<boolean | null | "checking">(null);
  useEffect(() => {
    setFrame(knownUnframable(p.url) ? false : null); // by the list of known sites: no request
    const k = (e: KeyboardEvent) => e.key === "Escape" && closeLinkPrompt();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [p]);
  const blocked = frame === false;
  const host = (() => {
    try {
      return new URL(p.url).hostname.replace(/^www\./, "");
    } catch {
      return p.url;
    }
  })();
  const btn = "flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl text-[14px] font-medium transition-colors";
  const primary = "bg-foreground text-background hover:bg-foreground/90";
  const secondary = "border bg-background hover:bg-muted";
  const run = (f: () => void) => () => (f(), closeLinkPrompt());
  // his click: now the site may be asked whether it can be shown, and is opened if so
  const open = async () => {
    setFrame("checking");
    const ok = await canFrame(p.url);
    if (promptNow() !== p) return;
    if (ok === false) return setFrame(false);
    closeLinkPrompt();
    void openInConn(p.url, p.title);
  };
  return (
      <div className="m-rise relative w-full max-w-[440px] rounded-2xl border bg-background p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <button type="button" aria-label="Close" onClick={closeLinkPrompt} className="absolute right-3 top-3 grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted">
          <XIcon size={16} />
        </button>
        <div className="flex items-center gap-2 text-[16px] font-semibold">
          <AppWindowIcon size={20} />
          Open {p.title ? `"${p.title}"` : host}
        </div>
        <div className="mt-3 break-all rounded-xl bg-muted/60 px-3.5 py-2.5 font-mono text-[12.5px] text-foreground/85">{p.url}</div>
        <p className={cn("mt-3 flex min-h-5 items-center gap-1.5 text-[12.5px]", blocked ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")} data-testid="link-frame">
          {frame === "checking" ? (
            <>
              <CircleNotchIcon size={12} className="animate-spin" /> Checking whether {host} can show inside Conn
            </>
          ) : blocked ? (
            <>
              <ProhibitIcon size={13} /> {host} does not allow being shown inside another app. Open it in your browser.
            </>
          ) : (
            <>It opens as a tab on the stage, beside your other work. Everyone in the room sees it.</>
          )}
        </p>
        <div className="mt-4 flex flex-col gap-2">
          <button type="button" autoFocus={!blocked} disabled={blocked || frame === "checking"} onClick={() => void open()} className={cn(btn, blocked ? "cursor-not-allowed border bg-muted/40 text-muted-foreground" : primary)} data-testid="open-in-conn">
            <AppWindowIcon size={17} /> Open in Conn
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={run(() => void copyLink(p.url))} className={cn(btn, "flex-1", secondary)}>
              <CopyIcon size={16} /> Copy link
            </button>
            <button type="button" autoFocus={blocked} onClick={run(() => openInBrowser(p.url))} className={cn(btn, "flex-1", blocked ? primary : secondary)}>
              <ArrowSquareOutIcon size={16} /> Open in browser
            </button>
          </div>
        </div>
      </div>
  );
}

/** Every link the room renders: Open in Conn first. Streamdown's `a`, and the transcript's bare URLs. */
export function ConnLink({ href, title, children, className, node: _node, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown; children?: ReactNode }) {
  const url = href ?? "";
  const stage = !!title && STAGE_MARK.test(title);
  const label = typeof children === "string" ? children : undefined;
  return (
    <a
      {...rest}
      href={url}
      title={stage ? `Opens on the stage: ${url}` : title || url}
      target="_blank"
      rel="noreferrer"
      className={cn("wrap-anywhere cursor-pointer font-medium text-primary underline", className, stage && "inline-flex items-baseline gap-1")}
      data-streamdown="link"
      data-conn-link={stage ? "stage" : ""}
      onClick={(e) => onLinkClick(e, url, { title: label && label !== url ? label : undefined, stage })}
    >
      {stage && <AppWindowIcon size={12} className="relative top-[1px] shrink-0 self-center" />}
      {children}
    </a>
  );
}

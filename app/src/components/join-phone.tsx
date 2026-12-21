// "Join from phone" (contract v1.3): on the laptop, a QR code of a one-time pairing link and its 8-letter code, with a
// countdown. It closes itself when the phone pairs. The QR is drawn by the server (server/qr.mjs, our own SVG).
import { CheckCircleIcon, CircleNotchIcon, DeviceMobileIcon, XIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { makePairing, type Pairing } from "@/lib/device";
import { setState, useStore } from "@/lib/store";
import { Stay } from "./motion";

export function JoinPhoneDialog() {
  const open = useStore((s) => s.joinPhoneOpen);
  const tailnet = useStore((s) => s.tailnet);
  const paired = useStore((s) => s.paired);
  const [p, setP] = useState<Pairing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [done, setDone] = useState<string | null>(null);
  const openedAt = useRef(0);
  const close = useCallback(() => setState({ joinPhoneOpen: false }), []);
  const fresh = useCallback(async () => {
    setError(null);
    setP(null);
    try {
      setP(await makePairing());
    } catch (e) {
      setError(String((e as Error).message || e).replace(/^\d+ [^:]*: /, ""));
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    openedAt.current = Date.now();
    setDone(null);
    void fresh();
    const t = setInterval(() => setNow(Date.now()), 1000);
    const k = (e: KeyboardEvent) => e.key === "Escape" && close();
    addEventListener("keydown", k);
    return () => (clearInterval(t), removeEventListener("keydown", k));
  }, [open, fresh, close]);
  useEffect(() => {
    if (!open || !paired || paired.at < openedAt.current) return;
    setDone(paired.name);
    const t = setTimeout(close, 1800);
    return () => clearTimeout(t);
  }, [paired, open, close]);
  const left = p ? Math.max(0, Math.floor((Date.parse(p.expires_at) - now) / 1000)) : 0;
  const expired = !!p && left === 0;
  return (
    <Stay show={open} className="m-fade fixed inset-0 z-[80] grid place-items-center bg-black/40 p-4" onClick={close} role="dialog" aria-modal="true" aria-label="Join from phone">
      <div className="m-rise relative w-full max-w-[380px] rounded-2xl border bg-background p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <button type="button" aria-label="Close" onClick={close} className="absolute right-3 top-3 grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-muted">
          <XIcon size={16} />
        </button>
        <div className="flex items-center gap-2 text-[16px] font-semibold">
          <DeviceMobileIcon size={20} />
          Join from your phone
        </div>
        <p className="mt-1 text-[13px] leading-snug text-muted-foreground">Scan with the phone's camera. The phone has to be on your tailnet (Tailscale on).</p>
        <div className="mt-4 grid aspect-square w-full place-items-center overflow-hidden rounded-xl border bg-white">
          {done ? (
            <div className="flex flex-col items-center gap-2 text-[15px] font-medium text-neutral-900">
              <CheckCircleIcon size={44} weight="fill" className="text-live" />
              {done} is paired
            </div>
          ) : error ? (
            <div className="px-6 text-center text-[13.5px] text-neutral-700">{error}</div>
          ) : !p ? (
            <CircleNotchIcon size={24} className="animate-spin text-neutral-500" />
          ) : (
            <div className={expired ? "opacity-15" : ""} style={{ width: "100%", height: "100%" }} data-testid="pair-qr" dangerouslySetInnerHTML={{ __html: p.svg }} />
          )}
        </div>
        {p && !done && (
          <div className="mt-4 text-center">
            <div className="font-mono text-[26px] font-semibold tracking-[0.12em]" aria-label={`Code ${p.code.split("").join(" ")}`}>
              {p.code}
            </div>
            <div className="mt-1 text-[12.5px] text-muted-foreground">
              or open <span className="font-mono text-foreground">{tailnet?.url.replace(/^https:\/\//, "").replace(/\/$/, "")}</span> and type the code
            </div>
          </div>
        )}
        <div className="mt-4 flex items-center justify-between gap-3 border-t pt-3 text-[12.5px] text-muted-foreground">
          <span className="tabular-nums">{done ? "Opening the room on the phone" : expired ? "This code expired" : p ? `Works once, for ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : " "}</span>
          {!done && (
            <button type="button" onClick={() => void fresh()} className="h-8 rounded-lg border px-3 font-medium text-foreground hover:bg-muted">
              New code
            </button>
          )}
        </div>
      </div>
    </Stay>
  );
}

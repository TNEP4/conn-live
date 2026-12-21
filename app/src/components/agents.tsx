// Settings > Agents (contract v1.3): remote agents on other machines. The human adds one (a token shown once, with the
// command to run on that machine), sees who is connected and what each is working on, and pauses or revokes them.
// The room's scope is shown, never changed here: a work room never connects to Grok.
import { CheckIcon, CopyIcon, PlusIcon, ShieldCheckIcon, WarningIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { doAction, HttpError } from "@/lib/api";
import { setState, useStore } from "@/lib/store";
import type { AgentsListing, RemoteAgent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Avatar } from "./primitives";
import { OnOff, Pick, Row, Section } from "./settings-ui";

const RUNTIMES = ["claude-code", "codex", "hermes", "openclaw", "delta", "grok", "other"];
const COLORS = ["#2563eb", "#0d9488", "#7c3aed", "#db2777", "#ea580c", "#65a30d"];
const isGrok = (s: string) => /grok|xai|x\.ai/i.test(s);

function ago(iso: string | null | undefined, now: number) {
  if (!iso) return "never connected";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  return s < 60 ? "last seen just now" : s < 3600 ? `last seen ${Math.floor(s / 60)} min ago` : s < 86400 ? `last seen ${Math.floor(s / 3600)} h ago` : `last seen ${new Date(iso).toLocaleDateString()}`;
}

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => navigator.clipboard?.writeText(text).then(() => (setDone(true), setTimeout(() => setDone(false), 1500)))}
      className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      {done ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
    </button>
  );
}

function Code({ text, label }: { text: string; label: string }) {
  return (
    <div className="flex items-start gap-1 rounded-lg border bg-muted/40 py-1 pl-2.5 pr-1">
      <code className="min-w-0 flex-1 break-all py-1 font-mono text-[11.5px] leading-snug">{text}</code>
      <Copy text={text} label={label} />
    </div>
  );
}

function status(a: RemoteAgent, now: number) {
  if (a.status === "revoked") return { text: "Revoked", tone: "muted" as const };
  if (a.refused) return { text: a.refused, tone: "bad" as const };
  if (a.working) return { text: `Working on ${a.working.task}: ${a.working.ask}${a.working.step ? ` · ${a.working.step}` : ""}`, tone: "busy" as const };
  if (a.status === "paused") return { text: `Paused${a.connected ? ", connected" : ""}`, tone: "muted" as const };
  const c = a.client;
  if (a.connected) return { text: `Connected${c?.model ? ` · ${c.model}` : ""}${c?.host ? ` on ${c.host}` : ""}`, tone: "ok" as const };
  return { text: `Offline · ${ago(a.last_seen, now)}`, tone: "muted" as const };
}

function AgentRow({ a, now, onError }: { a: RemoteAgent; now: number; onError: (m: string) => void }) {
  const [confirm, setConfirm] = useState(false);
  const st = status(a, now);
  const act = (name: string, args: Record<string, unknown>) => doAction(name, args).catch((e) => onError(e instanceof HttpError ? String(e.body?.error || e.message) : String(e)));
  return (
    <div className={cn("flex items-start gap-3 rounded-xl border px-3 py-2.5", a.status === "revoked" && "opacity-55")}>
      <span className={cn("mt-0.5", !a.connected && a.status !== "revoked" && "opacity-60")}>
        <Avatar who={a.id} size={28} status={a.working ? "busy" : undefined} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-[13.5px] font-medium">{a.name}</span>
          <span className="shrink-0 rounded-md bg-muted px-1.5 py-px font-mono text-[11px] text-muted-foreground">{a.runtime}</span>
          {a.connected && a.status !== "revoked" && <span className="size-1.5 shrink-0 rounded-full bg-live" title="connected" />}
        </div>
        <div className={cn("mt-0.5 line-clamp-2 text-[12px]", st.tone === "bad" ? "text-destructive" : st.tone === "busy" ? "text-foreground" : "text-muted-foreground")}>{st.text}</div>
        <div className="mt-0.5 text-[11.5px] text-muted-foreground/80">
          {a.scope.length ? `Grants: ${a.scope.map((g) => (g === "context" ? "room context" : "write docs")).join(", ")}` : "No grants: the ask only, text answers"}
          {a.token_hint ? ` · ${a.token_hint}` : ""}
        </div>
      </div>
      {a.status !== "revoked" && (
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" onClick={() => act("agents.pause", { id: a.id, paused: a.status !== "paused" })} className="h-7 rounded-md border px-2 text-[12px] hover:bg-muted">
            {a.status === "paused" ? "Resume" : "Pause"}
          </button>
          {confirm ? (
            <button type="button" onClick={() => (setConfirm(false), act("agents.revoke", { id: a.id }))} onBlur={() => setConfirm(false)} className="h-7 rounded-md bg-destructive px-2 text-[12px] text-white">
              Revoke now
            </button>
          ) : (
            <button type="button" onClick={() => setConfirm(true)} className="h-7 rounded-md border px-2 text-[12px] text-destructive hover:bg-destructive/10">
              Revoke
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type Minted = { name: string; id: string; token: string; command: string; runtime: string };

function AddAgent({ listing, onDone, onError }: { listing: AgentsListing; onDone: (m: Minted) => void; onError: (m: string) => void }) {
  const work = listing.room.scope !== "personal";
  const [name, setName] = useState("");
  const [runtime, setRuntime] = useState("claude-code");
  const [other, setOther] = useState("");
  const [color, setColor] = useState(COLORS[0]);
  const [letter, setLetter] = useState("");
  const [context, setContext] = useState(true);
  const [docs, setDocs] = useState(true);
  const [busy, setBusy] = useState(false);
  const rt = runtime === "other" ? other.trim().toLowerCase() : runtime;
  const refused = work && rt ? (isGrok(rt) || isGrok(name) ? "A work room never connects to Grok." : !listing.room.runtimes_allowed.includes(rt) ? `Not allowed in this work room (allowed: ${listing.room.runtimes_allowed.join(", ")}).` : "") : "";
  const items = RUNTIMES.map((r) => ({ value: r, label: work && r !== "other" && (isGrok(r) || !listing.room.runtimes_allowed.includes(r)) ? `${r} (not in a work room)` : r }));
  const mint = () => {
    setBusy(true);
    const glyph = (letter.trim() || name.trim()[0] || "").toUpperCase();
    doAction("agents.mint", { name: name.trim(), runtime: rt, color, ...(glyph ? { avatar: `glyph:${glyph}` } : {}), scope: [...(context ? ["context"] : []), ...(docs ? ["docs"] : [])] })
      .then((r) => {
        const out = r as unknown as { agent: RemoteAgent; token: string; join: { command: string } };
        onDone({ name: out.agent.name, id: out.agent.id, token: out.token, command: out.join.command, runtime: out.agent.runtime });
      })
      .catch((e) => onError(e instanceof HttpError ? String(e.body?.error || e.message) : String(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="space-y-3 rounded-xl border px-3 py-3">
      <Row label="Name" hint="How you and the voice call it">
        <input aria-label="Agent name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Scout" className="h-8 w-[180px] rounded-lg border bg-background px-2.5 text-[12.5px] outline-none focus:border-ring" />
      </Row>
      <Row label="Runtime" hint="What it runs on its machine">
        <Pick label="Agent runtime" mono value={runtime} items={items} onChange={setRuntime} />
      </Row>
      {runtime === "other" && (
        <Row label="Runtime id">
          <input aria-label="Runtime id" value={other} maxLength={32} onChange={(e) => setOther(e.target.value)} placeholder="my-harness" className="h-8 w-[180px] rounded-lg border bg-background px-2.5 font-mono text-[12px] outline-none focus:border-ring" />
        </Row>
      )}
      <Row label="Look">
        <div className="flex items-center gap-1.5">
          {COLORS.map((c) => (
            <button key={c} type="button" aria-label={`Colour ${c}`} onClick={() => setColor(c)} className={cn("size-5 rounded-full ring-offset-2 ring-offset-background", color === c && "ring-2 ring-foreground")} style={{ backgroundColor: c }} />
          ))}
          <input aria-label="Letter" value={letter} maxLength={2} onChange={(e) => setLetter(e.target.value.replace(/[^\p{L}\p{N}]/gu, ""))} placeholder={(name.trim()[0] || "A").toUpperCase()} className="ml-1 h-7 w-9 rounded-md border bg-background text-center text-[12.5px] outline-none focus:border-ring" />
        </div>
      </Row>
      <Row label="Room context" hint="Its work carries the room memory, agenda, recent record and the doc in question">
        <OnOff label="Room context" on={context} onChange={setContext} />
      </Row>
      <Row label="Write docs" hint="It may deliver a Markdown doc with its answer">
        <OnOff label="Write docs" on={docs} onChange={setDocs} />
      </Row>
      {refused && (
        <div className="flex items-center gap-1.5 text-[12px] text-destructive">
          <WarningIcon size={13} /> {refused}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => onDone({ name: "", id: "", token: "", command: "", runtime: "" })} className="h-8 rounded-lg px-3 text-[12.5px] text-muted-foreground hover:bg-muted">
          Cancel
        </button>
        <button type="button" disabled={busy || !name.trim() || !rt || !!refused} onClick={mint} className="h-8 rounded-lg bg-foreground px-3 text-[12.5px] text-background disabled:opacity-40">
          Add agent
        </button>
      </div>
    </div>
  );
}

export function AgentsSection() {
  const agents = useStore((s) => s.agents);
  const observer = useStore((s) => s.control === "other");
  const [listing, setListing] = useState<AgentsListing | null>(null);
  const [adding, setAdding] = useState(false);
  const [minted, setMinted] = useState<Minted | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    doAction("agents.list")
      .then((r) => {
        const l = r as unknown as AgentsListing;
        setListing(l);
        setState({ agents: l.agents });
      })
      .catch(() => setListing(null));
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  if (!listing) return null;
  const work = listing.room.scope !== "personal";
  const shown = [...agents].sort((x, y) => Number(x.status === "revoked") - Number(y.status === "revoked"));
  const joinUrl = listing.endpoints.at(-1)?.url || "";
  return (
    <Section title="Agents on other machines">
      <div className="flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-[12.5px]">
        <ShieldCheckIcon size={15} className="mt-px shrink-0" />
        <span>
          {work ? (
            <>
              <b className="font-medium">Work room.</b> Grok is never connected. Remote agents may run: {listing.room.runtimes_allowed.join(", ") || "nothing"}.
            </>
          ) : (
            <>
              <b className="font-medium">Personal room.</b> Any runtime may join.
            </>
          )}{" "}
          Set in config.json, not here.
        </span>
      </div>
      <div className="space-y-1">
        <div className="text-[13.5px]">
          Agents connect to <span className="text-[12px] text-muted-foreground">outbound, with their own token</span>
        </div>
        {listing.endpoints.map((e) => (
          <div key={e.url} className="flex items-center gap-2 font-mono text-[11.5px] text-muted-foreground">
            <span className="text-foreground">{e.url}</span> <span className="font-sans">({e.reach})</span>
          </div>
        ))}
        {listing.endpoints.length < 2 && !listing.listen_error && <div className="text-[12px] text-muted-foreground">Other machines need "remote": {"{"} "listen": "tailscale" {"}"} in config.json, or start with --agents-listen tailscale.</div>}
        {listing.listen_error && <div className="text-[12px] text-destructive">{listing.listen_error}</div>}
      </div>
      {shown.length > 0 && (
        <div className="space-y-2">
          {shown.map((a) => (
            <AgentRow key={a.id} a={a} now={now} onError={setError} />
          ))}
        </div>
      )}
      {minted?.token ? (
        <div className="space-y-2 rounded-xl border border-foreground/20 px-3 py-3">
          <div className="text-[13.5px] font-medium">Token for {minted.name}</div>
          <div className="text-[12px] text-muted-foreground">Shown once. The room keeps only a fingerprint of it.</div>
          <Code text={minted.token} label="Copy token" />
          <div className="pt-1 text-[12.5px]">1. On the agent's machine, save it to a file only you can read:</div>
          <Code text={`mkdir -p ~/.config/conn-live && umask 077 && cat > ~/.config/conn-live/${minted.id}.token`} label="Copy save command" />
          <div className="text-[12px] text-muted-foreground">Paste the token, press Enter, then Ctrl-D.</div>
          <div className="pt-1 text-[12.5px]">2. Join the room:</div>
          <Code text={`conn-live agent join ${joinUrl} --token-file ~/.config/conn-live/${minted.id}.token --runtime ${minted.runtime}`} label="Copy join command" />
          <div className="flex justify-end">
            <button type="button" onClick={() => setMinted(null)} className="h-8 rounded-lg bg-foreground px-3 text-[12.5px] text-background">
              Done
            </button>
          </div>
        </div>
      ) : adding ? (
        <AddAgent
          listing={listing}
          onError={setError}
          onDone={(m) => {
            setAdding(false);
            setError("");
            if (m.token) setMinted(m);
          }}
        />
      ) : (
        <button
          type="button"
          disabled={observer}
          title={observer ? "Watching: add agents in the controlling tab" : undefined}
          onClick={() => (setAdding(true), setError(""))}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-dashed px-3 text-[12.5px] text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          <PlusIcon size={12} />
          Add an agent
        </button>
      )}
      {error && <div className="text-[12px] text-destructive">{error}</div>}
    </Section>
  );
}

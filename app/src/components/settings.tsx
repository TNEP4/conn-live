// Settings: everything technical lives here (and in Telemetry), never in the call view.
// Server-side settings POST /api/settings with a partial config patch; theme and audio devices are local.
import { DeviceMobileIcon, LockSimpleIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { chatSoundOn, chime } from "@/lib/notify";
import { useEffect, useState, type ReactNode } from "react";
import { api, doAction } from "@/lib/api";
import { participantConfig, participantPatch, useIds } from "@/lib/roster";
import { setCaptionsMode, setCaptionsVisible, setLayout } from "@/lib/view";
import { themeByHuman } from "@/lib/ui";
import { applyTranscription, applyTurnTaking, audioPrefs, giveBack, setAudioInput, setAudioOutput } from "@/lib/voice";
import { refreshDevices, remote, revokeDevice, thisDevice } from "@/lib/device";
import { setState, useStore, type ThemePref } from "@/lib/store";
import type { CaptionsMode, Config, DeviceInfo } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Avatar, PANEL, PANEL_HEAD } from "./primitives";
import { AgentsSection as RemoteAgentsSection } from "./agents";
import { OnOff, Pick, Row, Section } from "./settings-ui";
import { GeminiVoicePick, ProviderLogo, VoiceAvatar } from "./voice-art";
import { BRAIN_MODELS, HOST_MODELS, STT_MODELS, TTS_DEFAULT_VOICE, TTS_MODELS, TTS_VOICES, hostModelPatch, hostVoiceFor, hostVoices, isGeminiLive, providerOf, ttsProvider } from "@/lib/voice-catalog";

function Segments({ value, items, onChange, label }: { value: string; items: { value: string; label: string }[]; onChange: (v: string) => void; label: string }) {
  return (
    <SegmentedControl value={value} onValueChange={(v) => v && onChange(v as string)} aria-label={label} className="relative isolate inline-flex rounded-lg bg-muted p-0.5 text-[12.5px]">
      <SegmentedControlIndicator className="absolute -z-10 rounded-md bg-background shadow-[0_0_0_1px_var(--border)] [height:var(--segmented-control-indicator-height,0)] [inset-inline-start:var(--segmented-control-indicator-left,0)] [top:var(--segmented-control-indicator-top,0)] [width:var(--segmented-control-indicator-width,0)]" />
      {items.map((i) => (
        <SegmentedControlItem key={i.value} value={i.value} className="h-7 rounded-md px-2.5 text-muted-foreground data-[checked]:text-foreground">
          {i.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}

/** B97: what agents changed here, newest first, each with its Undo. Opening the settings is seeing it: the badge goes. */
function ChangedForYou() {
  const log = useStore((s) => s.settingsLog);
  const list = log.recent.filter((c) => !c.undone).slice(0, 5);
  useEffect(() => {
    if (log.unseen) void doAction("settings.seen", {}).catch(() => {});
  }, [log.unseen]);
  if (!list.length) return null;
  return (
    <Section title="Changed for you">
      {list.map((c) => (
        <Row key={c.id} label={c.text.charAt(0).toUpperCase() + c.text.slice(1)} hint={`${c.who}, ${new Date(c.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}>
          <button type="button" onClick={() => void doAction("settings.undo", { id: c.id }).catch(() => {})} className="h-8 rounded-lg border bg-background px-2.5 text-[12.5px] hover:bg-muted">
            Undo
          </button>
        </Row>
      ))}
    </Section>
  );
}

function TextField({ value, onCommit, label }: { value: string; onCommit: (v: string) => void; label: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => v.trim() && v.trim() !== value && onCommit(v.trim());
  return (
    <input
      aria-label={label}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
      size={Math.max(4, v.length)}
      className="field-sizing-content h-8 min-w-12 max-w-[200px] rounded-lg border bg-background px-2.5 text-[12.5px] outline-none focus:border-ring"
    />
  );
}

function Mono({ children }: { children: ReactNode }) {
  return <div className="flex min-h-8 items-center break-all rounded-lg border bg-muted/40 px-2.5 py-1 font-mono text-[11.5px] text-muted-foreground">{children}</div>;
}

function Chips({ items, onChange, label }: { items: string[]; onChange?: (next: string[]) => void; label: string }) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const add = () => {
    const t = draft.trim();
    setAdding(false);
    setDraft("");
    if (t && !items.includes(t)) onChange?.([...items, t]);
  };
  return (
    <div className="flex flex-wrap gap-1.5" aria-label={label}>
      {items.map((i) => (
        <span key={i} className="group/chip inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 font-mono text-[11.5px]">
          {i}
          {onChange && (
            <button type="button" aria-label={`Remove ${i}`} onClick={() => onChange(items.filter((x) => x !== i))} className="-mr-1 hidden size-3.5 place-items-center rounded text-muted-foreground hover:text-foreground group-hover/chip:grid">
              <XIcon size={9} />
            </button>
          )}
        </span>
      ))}
      {onChange &&
        (adding ? (
          <input
            autoFocus
            aria-label={`Add to ${label}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={add}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
              if (e.key === "Escape") (setAdding(false), setDraft(""));
            }}
            className="h-[22px] w-28 rounded-md border bg-background px-1.5 font-mono text-[11.5px] outline-none focus:border-ring"
          />
        ) : (
          <button type="button" onClick={() => setAdding(true)} className="inline-flex items-center gap-0.5 rounded-md border border-dashed px-2 py-0.5 text-[11.5px] text-muted-foreground hover:text-foreground">
            <PlusIcon size={9} />
            add
          </button>
        ))}
    </div>
  );
}

// B232, B233: the models and voices, their makers and the voices' avatars (lib/voice-catalog.ts)
const modelIcon = (m: string) => <ProviderLogo provider={providerOf(m)} />;
const voiceIcon = (v: string) => <VoiceAvatar voice={v} />;

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

function useDevices() {
  const [devs, setDevs] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const load = () => navigator.mediaDevices?.enumerateDevices().then(setDevs).catch(() => {});
    load();
    navigator.mediaDevices?.addEventListener("devicechange", load);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", load);
  }, []);
  const list = (kind: MediaDeviceKind) => [
    { value: "default", label: "System default" },
    ...devs.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== "default").map((d, i) => ({ value: d.deviceId, label: d.label || `${kind === "audioinput" ? "Microphone" : "Speakers"} ${i + 1}` })),
  ];
  return { inputs: list("audioinput"), outputs: list("audiooutput") };
}

const ago = (iso?: string) => {
  if (!iso) return "";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 2 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

function DeviceRow({ d }: { d: DeviceInfo }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex items-center gap-3 rounded-lg border px-3 py-2">
      <DeviceMobileIcon size={18} className="shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px]">{d.name}</div>
        <div className="text-[12px] text-muted-foreground">last seen {ago(d.last_seen)}</div>
      </div>
      {confirm ? (
        <span className="flex items-center gap-1">
          <button type="button" onClick={() => setConfirm(false)} className="h-8 rounded-lg px-2.5 text-[12.5px] text-muted-foreground hover:bg-muted">
            Keep
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await revokeDevice(d.id).catch(() => {});
              setBusy(false);
            }}
            className="h-8 rounded-lg bg-rec px-2.5 text-[12.5px] font-medium text-white disabled:opacity-60"
          >
            Remove
          </button>
        </span>
      ) : (
        <button type="button" onClick={() => setConfirm(true)} className="h-8 rounded-lg border px-2.5 text-[12.5px] hover:bg-muted">
          Remove
        </button>
      )}
    </div>
  );
}

/** Settings > Devices (the laptop): the room's tailnet address, Join from phone, and the paired phones with Remove. */
function DevicesSection() {
  const tailnet = useStore((s) => s.tailnet);
  const devices = useStore((s) => s.devices);
  useEffect(() => {
    void refreshDevices().catch(() => {});
  }, []);
  return (
    <Section title="Devices">
      {tailnet ? (
        <>
          <div className="space-y-1.5">
            <div className="text-[13.5px]">
              On your tailnet <span className="text-[12px] text-muted-foreground">only your own devices can reach it</span>
            </div>
            <Mono>{tailnet.url}</Mono>
          </div>
          <button type="button" onClick={() => setState({ joinPhoneOpen: true })} className="flex h-9 items-center gap-2 rounded-lg bg-foreground px-3 text-[13px] font-medium text-background">
            <DeviceMobileIcon size={16} />
            Join from phone
          </button>
          {devices.length ? devices.map((d) => <DeviceRow key={d.id} d={d} />) : <div className="text-[12.5px] text-muted-foreground">No phones paired yet.</div>}
        </>
      ) : (
        <div className="text-[12.5px] leading-relaxed text-muted-foreground">
          To join from a phone on your tailnet, start the room with <span className="font-mono text-foreground">conn-live start {"<folder>"} --tailnet</span>. It is served only to your tailnet, over HTTPS, and stops with the room.
          {devices.length > 0 && <div className="mt-3 space-y-2">{devices.map((d) => <DeviceRow key={d.id} d={d} />)}</div>}
        </div>
      )}
    </Section>
  );
}

type Engine = { id: string; installed?: boolean; signed_in?: boolean | null; allowed?: boolean; version?: string; model?: string; note?: string; blocked?: boolean };
type AgentRow = { id: string; name: string; mode?: string; runtime?: string; model?: string | null; memory?: { turns?: number } | null; can_write?: boolean; write?: string[] };
type EnginesData = { engines: Engine[]; agents: AgentRow[]; presets: string[]; write_bases?: string[] };
const PRESET_ENGINE: Record<string, string> = { gemini: "antigravity", hermes: "hermes" };
const PRESET_NAME: Record<string, string> = { gemini: "Gemini", hermes: "Hermes" };

/** Named agents: who is in the room on which engine, and adding Gemini or Hermes in one click (contract v1.3). */
function NamedAgentsSection({ observer, roster }: { observer: boolean; roster: unknown }) {
  const [data, setData] = useState<EnginesData | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    doAction("agent.engines", {}).then((r) => live && setData(r as unknown as EnginesData)).catch(() => live && setError("could not check the engines"));
    return () => { live = false; };
  }, [roster]);
  const run = (key: string, name: string, args: Record<string, unknown>) => {
    if (observer) return setError("watching: change agents in the controlling tab");
    setBusy(key); setError(null);
    doAction(name, args).catch((e: Error) => setError(e.message || "refused")).finally(() => setBusy(null));
  };
  const engine = (id?: string) => data?.engines.find((e) => e.id === id);
  const named = (data?.agents || []).filter((a) => a.mode !== "director");
  const addable = (data?.presets || []).filter((p) => !named.some((a) => a.id === p));
  const state = (e?: Engine) => (!e ? "" : !e.installed ? "not installed" : e.blocked ? e.note || "blocked" : e.signed_in === false ? "not signed in" : "ready");
  return (
    <Section title="Agents">
      <div className="text-[12px] text-muted-foreground">Call one by name ("Gemini, can you ..."), in the chat or aloud. Agents read and search; their answers land in the chat and, when long, on the stage. One you let edit writes only in the folders you name, one file at a time.</div>
      {named.map((a) => (
        <div key={a.id} className="space-y-2">
          <Row label={a.name} hint={`${a.runtime}${a.model || engine(a.runtime)?.model ? ` · ${a.model || engine(a.runtime)?.model}` : ""}${a.memory?.turns ? ` · ${a.memory.turns} turn${a.memory.turns === 1 ? "" : "s"} in this room` : ""}`}>
            <span className="flex items-center gap-2">
              <Avatar who={a.id} size={22} />
              {a.memory?.turns ? (
                <button type="button" disabled={!!busy} onClick={() => run(`f:${a.id}`, "agent.forget", { agent: a.id })} className="h-7 rounded-md border px-2 text-[12px] hover:bg-muted disabled:opacity-50">
                  Forget
                </button>
              ) : null}
              <button type="button" disabled={!!busy} onClick={() => run(`r:${a.id}`, "agent.remove", { id: a.id })} aria-label={`Remove ${a.name}`} className="h-7 rounded-md border px-2 text-[12px] hover:bg-muted disabled:opacity-50">
                Remove
              </button>
            </span>
          </Row>
          {a.can_write && <WriteGrant agent={a} bases={data?.write_bases || []} busy={!!busy} run={run} />}
        </div>
      ))}
      {addable.map((p) => {
        const e = engine(PRESET_ENGINE[p]);
        // a paired phone can add an agent only on an engine this room already allows (the laptop widens the list)
        const phoneBlocked = remote && !!e && e.allowed === false;
        const ready = state(e) === "ready" && !phoneBlocked;
        return (
          <Row key={p} label={`Add ${PRESET_NAME[p] || p}`} hint={e ? `${e.id}${e.model ? ` · ${e.model}` : ""} · ${phoneBlocked ? "allow it on the laptop" : state(e)}` : "checking the engine"}>
            <button
              type="button"
              disabled={!!busy || !ready}
              onClick={() => run(`a:${p}`, "agent.add", { preset: p })}
              className="flex h-7 items-center gap-1 rounded-md border px-2 text-[12px] hover:bg-muted disabled:opacity-50"
            >
              <PlusIcon size={12} /> {busy === `a:${p}` ? "Adding" : "Add"}
            </button>
          </Row>
        );
      })}
      {error && <div className="text-[12px] text-destructive">{error}</div>}
    </Section>
  );
}

/** A named agent's write grant (contract v1.5): off by default; on, it edits only in the folders listed, one file at a
 *  time under a lease. A paired phone sees it but cannot change it (the laptop's call). */
function WriteGrant({ agent: a, bases, busy, run }: { agent: AgentRow; bases: string[]; busy: boolean; run: (key: string, name: string, args: Record<string, unknown>) => void }) {
  const roots = a.write || [];
  const grant = (next: string[]) => run(`w:${a.id}`, "agent.grant_write", next.length ? { agent: a.id, roots: next } : { agent: a.id, off: true });
  return (
    <div className="ml-3 space-y-2 border-l pl-3">
      <Row label={`${a.name} can edit files`} hint={remote ? "change this on the laptop" : roots.length ? "one writer per file: it takes a lease before each write" : `read-only; folders it could edit: ${bases.join(", ") || "artifacts"}`}>
        {remote ? (
          <span className="text-[12px] text-muted-foreground">{roots.length ? "on" : "off"}</span>
        ) : (
          <OnOff on={roots.length > 0} label={`Let ${a.name} edit files`} onChange={(on) => !busy && grant(on ? [bases[0] || "artifacts"] : [])} />
        )}
      </Row>
      {roots.length > 0 && <Chips items={roots} label={`Folders ${a.name} may edit`} onChange={remote || busy ? undefined : grant} />}
    </div>
  );
}

/** Settings > This phone (a paired phone): its name, and giving the room back to the laptop. */
function ThisPhoneSection() {
  const mine = useStore((s) => s.control === "mine");
  const live = useStore((s) => s.conn === "live" || s.conn === "connecting");
  return (
    <Section title="This phone">
      <Row label={thisDevice?.name || "This phone"} hint="Paired with this room over your tailnet">
        <DeviceMobileIcon size={18} className="text-muted-foreground" />
      </Row>
      <Row label="Give the room back" hint={mine ? "The microphone and the voices move back to the laptop; jobs keep running" : "This phone does not have the room right now"}>
        <button type="button" disabled={!mine && !live} onClick={() => void giveBack()} className="h-11 shrink-0 rounded-xl border px-3.5 text-[14px] font-medium disabled:opacity-40">
          Give back
        </button>
      </Row>
      <div className="text-[12.5px] text-muted-foreground">To remove this phone, use Settings &gt; Devices on the laptop.</div>
    </Section>
  );
}

export function SettingsPanel({ onClose }: { onClose?: () => void } = {}) {
  const cfg = useStore((s) => s.config);
  const names = useStore((s) => s.names);
  const themePref = useStore((s) => s.themePref);
  const captionsOn = useStore((s) => s.captionsOn);
  const captionsMode = useStore((s) => s.captionsMode);
  const quiet = useStore((s) => s.quiet);
  const folder = useStore((s) => s.folder);
  const { inputs, outputs } = useDevices();
  const [status, setStatus] = useState<string>("saved to config.json");
  const [mic, setMic] = useState(audioPrefs.input || "default");
  const [spk, setSpk] = useState(audioPrefs.output || "default");
  const [echo, setEcho] = useState(audioPrefs.echoCancellation);
  const [chatSound, setChatSound] = useState(chatSoundOn);
  const ids = useIds();
  const voiceCfg = participantConfig(cfg, ids.host, "voice");
  const hostModel = String(voiceCfg.model || "gpt-realtime-2.1");
  const hostVoice = hostVoiceFor(hostModel, voiceCfg.voice ? String(voiceCfg.voice) : undefined);
  const directorCfg = participantConfig(cfg, ids.director, "director");
  const directorTts = String(directorCfg.tts_model || "gemini-3.8-flash-lite-tts"); const directorProvider = ttsProvider(directorTts);
  const transcription = cfg.transcription?.enabled !== false;
  const unmuteBy = String((cfg.room as { unmute_by?: string } | undefined)?.unmute_by || "host");
  const multi = ids.voices.length > 1;
  const observer = useStore((s) => s.control === "other");
  const saveVoice = (patch: Record<string, unknown>) => save(participantPatch(cfg, ids.host, "voice", patch) as Config);
  const saveDirector = (patch: Record<string, unknown>) => save(participantPatch(cfg, ids.director, "director", patch) as Config);

  // optimistic: merge locally, then ask the server (it answers with `config` SSE when it applies)
  const save = (patch: Config) => {
    if (observer) return setStatus("watching: change settings in the controlling tab");
    if (!Array.isArray(patch.participants)) setState((s) => ({ config: deepMerge(s.config, patch) }));
    setStatus("saving");
    api
      .settings(patch as Record<string, unknown>)
      .then((r) => setStatus(r.applies === "next_session" ? "applies next session" : "saved to config.json"))
      .catch(() => setStatus("not saved: the server refused the change"));
  };

  return (
    <aside className={cn(PANEL, "size-full m-fade")}>
      <div className={cn(PANEL_HEAD, "px-4")}>
        <span className="text-[14px] font-medium">Settings</span>
        <span className={cn("truncate text-[12px] text-muted-foreground", status.startsWith("not") && "text-destructive")}>{status}</span>
        <button type="button" aria-label="Close settings" onClick={onClose ?? (() => setLayout({ panel: "hidden" }, "panel"))} className={cn("ml-auto grid shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted", onClose ? "size-11" : "size-8")}>
          <XIcon size={onClose ? 20 : 16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {remote && <ThisPhoneSection />}
        <ChangedForYou />
        <Section title="Appearance">
          <Row label="Theme">
            <Segments label="Theme" value={themePref} onChange={(v) => themeByHuman(v as ThemePref)} items={["system", "light", "dark"].map((v) => ({ value: v, label: cap(v) }))} />
          </Row>
        </Section>
        <Section title="Voice agent">
          <Row label="Name" hint="How it introduces itself and how you @mention it">
            <TextField label="Voice agent name" value={names.voice} onCommit={(v) => saveVoice({ name: v })} />
          </Row>
          <Row label="Model" hint="Applies from the next session">
            <Pick label="Voice model" mono value={hostModel} items={HOST_MODELS} icon={modelIcon} onChange={(v) => saveVoice(hostModelPatch(v, voiceCfg.voice ? String(voiceCfg.voice) : undefined))} />
          </Row>
          <Row label="Voice">
            {/* B232: the voices of the model Conn runs on; a voice from another model shows as that model's default */}
            {isGeminiLive(hostModel) ? <GeminiVoicePick value={hostVoice} onChange={(v) => saveVoice({ voice: v })} /> : <Pick label="Voice" value={hostVoice} items={hostVoices(hostModel)} icon={voiceIcon} onChange={(v) => saveVoice({ voice: v })} />}
          </Row>
          <Row label="Turn taking" hint="A clear request is answered at once on any of them. Low (default) gives a pause the most room; Medium and High end a thought sooner">
            <Segments
              label="Turn taking"
              value={String(voiceCfg.eagerness || "low")}
              onChange={(v) => {
                saveVoice({ eagerness: v });
                applyTurnTaking(v, voiceCfg.patience_ms);
              }}
              items={["low", "medium", "high"].map((v) => ({ value: v, label: cap(v) }))}
            />
          </Row>
          <Row label="Microphone" hint="Which noise filter fits it. Auto goes by the microphone's name: a headset is close to your mouth, a laptop's own is across the desk">
            <Segments
              label="Microphone noise filter"
              value={String(voiceCfg.mic_filter || "auto")}
              onChange={(v) => saveVoice({ mic_filter: v })}
              items={[
                { value: "auto", label: "Auto" },
                { value: "near_field", label: "Headset" },
                { value: "far_field", label: "Laptop" },
                { value: "off", label: "Off" },
              ]}
            />
          </Row>
          <Row
            label="Host mode"
            hint={
              cfg.host?.mode === "thin"
                ? `Thin: no realtime voice. A cheap text model (${cfg.host?.thin_brain || "openai1:gpt-6-luna"}) routes each turn and says a few words at most, in a TTS voice. Applies when you rejoin the call`
                : cfg.host?.mode === "router"
                  ? "Router: it routes each turn to an agent and says one short sentence at most (replies are capped)"
                  : "Conversational: it runs the conversation itself"
            }
          >
            <Segments
              label="Host mode"
              value={cfg.host?.mode === "thin" ? "thin" : cfg.host?.mode === "router" ? "router" : "conversational"}
              onChange={(v) => save({ host: { mode: v as "conversational" | "router" | "thin" } })}
              items={[
                { value: "conversational", label: "Talk" },
                { value: "router", label: "Router" },
                { value: "thin", label: "Thin" },
              ]}
            />
          </Row>
          <Row label="Background helper" hint={cfg.host?.shadow === false ? "Off" : "A small, cheap model reads along and notes who it thinks should answer. It never speaks or acts"}>
            <OnOff label="Background helper" on={cfg.host?.shadow !== false} onChange={(v) => save({ host: { shadow: v } })} />
          </Row>
          <Row label="Quiet" hint={quiet ? "It listens, and speaks only when you say its name or for a result you asked for" : "Off: it answers your turns. Say \"shush\" to turn it on"}>
            <OnOff label="Quiet" on={quiet} onChange={(v) => void doAction("voice.quiet", { on: v }).catch(() => {})} />
          </Row>
        </Section>
        <Section title="Captions and transcription">
          <Row label="Show captions" hint="Only hides them: transcription keeps running">
            <OnOff label="Show captions" on={captionsOn} onChange={(v) => setCaptionsVisible(v)} />
          </Row>
          <Row label="Whose words" hint={captionsMode === "me" ? "Only yours: check the transcription is hearing you" : captionsMode === "agents" ? "Only the agents' speech" : "You and the agents"}>
            <Segments label="Whose words" value={captionsMode} onChange={(v) => setCaptionsMode(v as CaptionsMode)} items={(["both", "me", "agents"] as const).map((v) => ({ value: v, label: v === "both" ? "Everyone" : v === "me" ? "Me" : "Agents" }))} />
          </Row>
          <Row label="Transcription" hint={transcription ? "Your words reach the director and the transcript" : multi ? "Off: the other voices and the director can't hear your words" : "Off: the director can't read what you say, no transcript"}>
            <OnOff
              label="Transcription"
              on={transcription}
              onChange={(v) => {
                save({ transcription: { enabled: v } });
                applyTranscription(v);
              }}
            />
          </Row>
          <Row label="Live captions" hint={cfg.transcription?.live_captions !== false ? "Your words appear while you talk (a second transcription session, about $1 an hour)" : "Off: your words appear once you stop talking"}>
            <OnOff label="Live captions" on={cfg.transcription?.live_captions !== false} onChange={(v) => save({ transcription: { live_captions: v } })} />
          </Row>
          <Row label="Model">
            <Pick label="Transcription model" mono value={cfg.transcription?.model || "gpt-transcribe"} items={STT_MODELS} icon={modelIcon} onChange={(v) => save({ transcription: { model: v } })} />
          </Row>
          <div>
            <div className="mb-1.5 text-[13.5px]">
              Vocabulary <span className="text-[12px] text-muted-foreground">names it should spell right</span>
            </div>
            <Chips label="Vocabulary" items={cfg.transcription?.vocab || []} onChange={(vocab) => save({ transcription: { vocab } })} />
          </div>
        </Section>
        <Section title="Director">
          <Row label="Name">
            <TextField label="Director name" value={names.director} onCommit={(v) => saveDirector({ name: v })} />
          </Row>
          <Row label="Speak aloud" hint="Lets the director talk in the room in its own voice">
            <OnOff label="Speak aloud" on={directorCfg.speak !== false && directorCfg.speak_aloud !== false} onChange={(v) => saveDirector({ speak_aloud: v })} />
          </Row>
          <Row label="Speech model" hint="Gemini sounds the most natural; ElevenLabs answers fastest">
            <Pick label="Director speech model" value={directorTts} items={TTS_MODELS} icon={modelIcon} onChange={(v) => saveDirector({ tts_model: v, ...(ttsProvider(v) !== directorProvider ? { voice: TTS_DEFAULT_VOICE[ttsProvider(v)] } : {}) })} />
          </Row>
          <Row label="Voice">
            <Pick label="Director voice" value={String(directorCfg.voice || TTS_DEFAULT_VOICE[directorProvider])} items={TTS_VOICES[directorProvider]} icon={voiceIcon} onChange={(v) => saveDirector({ voice: v })} />
          </Row>
          <Row label="Voice ID" hint={directorProvider === "elevenlabs" ? "Any ElevenLabs voice ID (from its Voice Library)" : directorProvider === "google" ? "Any Gemini voice name (its voice library)" : "An OpenAI voice name"}>
            <TextField label="Director voice ID" value={String(directorCfg.voice || TTS_DEFAULT_VOICE[directorProvider])} onCommit={(v) => saveDirector({ voice: v })} />
          </Row>
        </Section>
        <NamedAgentsSection observer={observer} roster={cfg.participants} />
        {!remote && <RemoteAgentsSection />}
        <Section title="Background research">
          <Row label="Model">
            <Pick label="Research model" mono value={cfg.brain?.model || "opus"} items={BRAIN_MODELS} icon={modelIcon} onChange={(v) => save({ brain: { model: v } })} />
          </Row>
          <Row label="Access" hint="Jobs can read and search, never write">
            <span className="flex items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-[12px]">
              <LockSimpleIcon size={12} />
              Read-only
            </span>
          </Row>
          {/* a paired phone cannot widen what the room's jobs on the laptop can reach (contract v1.3) */}
          <Chips label="Allowed tools" items={cfg.brain?.allowed_tools || ["Read", "Grep", "Glob", "WebSearch", "WebFetch"]} onChange={remote ? undefined : (allowed_tools) => save({ brain: { allowed_tools } })} />
        </Section>
        {!remote && <DevicesSection />}
        <Section title="Audio">
          <Row label="Who can unmute you" hint={unmuteBy === "human" ? "Only you: an agent can mute you, never unmute you" : unmuteBy === "agents" ? "Any agent or voice may give you your mic back" : `${names.voice} may, right after you ask (type "unmute me"); agents can only mute`}>
            <Segments label="Who can unmute you" value={unmuteBy} onChange={(v) => save({ room: { unmute_by: v } })} items={[{ value: "host", label: names.voice || "Host" }, { value: "agents", label: "Agents" }, { value: "human", label: "Only me" }]} />
          </Row>
          <Row label="Microphone" hint="Applies when you next join">
            <Pick label="Microphone" value={mic} items={inputs} onChange={(v) => (setMic(v), setAudioInput(v === "default" ? undefined : v))} />
          </Row>
          <Row label="Speakers">
            <Pick label="Speakers" value={spk} items={outputs} onChange={(v) => (setSpk(v), void setAudioOutput(v))} />
          </Row>
          <Row label="Echo cancellation">
            <OnOff label="Echo cancellation" on={echo} onChange={(v) => ((audioPrefs.echoCancellation = v), setEcho(v), audioPrefs.persist())} />
          </Row>
          <Row label="Chat sound" hint="A soft chime when someone writes in the chat while it is closed">
            <OnOff label="Chat sound" on={chatSound} onChange={(v) => { localStorage.setItem("fermi.chatSound", v ? "on" : "off"); setChatSound(v); if (v) chime(); }} />
          </Row>
        </Section>
        <Section title="Session">
          <div className="space-y-1.5">
            <div className="text-[13.5px]">Folder</div>
            <Mono>{folder || cfg.brain?.cwd || "(the session folder)"}</Mono>
          </div>
          <div className="space-y-1.5">
            <div className="text-[13.5px]">
              Search roots <span className="text-[12px] text-muted-foreground">what the agents may read</span>
            </div>
            {(cfg.search_roots?.length ? cfg.search_roots : ["(none)"]).map((r) => (
              <Mono key={r}>{r}</Mono>
            ))}
          </div>
        </Section>
      </div>
    </aside>
  );
}

function deepMerge<T>(a: T, b: unknown): T {
  if (!b || typeof b !== "object" || Array.isArray(b)) return b as T;
  const out: Record<string, unknown> = { ...((a as Record<string, unknown>) || {}) };
  for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === "object" && !Array.isArray(v) ? deepMerge(out[k], v) : v;
  return out as T;
}

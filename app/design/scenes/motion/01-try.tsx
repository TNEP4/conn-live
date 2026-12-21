import { useState } from "react";
import { PRESET_ORDER, currentPreset } from "@/lib/view";
import { useStore } from "@/lib/store";
import { Room } from "../../harness/room";
import { captions, layout, panel, quiet, speak, thinks, useDemo, type Voice } from "./_play";

export const meta = { title: "Try every move", viewport: "laptop-tall", description: "Press P, then click anything, as fast as you like. Until you click, it plays on its own." };

const VOICES: [Voice, string][] = [["human", "You"], ["voice", "Conn"], ["director", "Claude"], ["alpha", "Alpha"], ["neon", "Neon"]];
export default function Frame() {
  const [mine, take] = useState(false);
  useDemo(!mine);
  const view = useStore((s) => s.layout), on = useStore((s) => s.captionsOn);
  const speaking = useStore((s) => (s.humanTalking ? "human" : s.voiceTalking ? "voice" : s.speakingId));
  const thinking = useStore((s) => s.thinking);
  const preset = currentPreset(view);
  const open = (t: string) => view.panel !== "hidden" && view.panelTab === t;
  const chip = (pressed: boolean) => `h-9 rounded-full px-4 text-[14px] transition-colors focus-visible:outline-2 ${pressed ? "bg-foreground text-background" : "bg-foreground/[.07] text-foreground/85 hover:bg-foreground/[.14]"}`;
  const b = (label: string, pressed: boolean, f: () => void) => <button key={label} type="button" className={chip(pressed)} aria-pressed={pressed} data-try={label} onClick={() => { take(true); f(); }}>{label}</button>;
  const group = "flex items-center gap-1.5";
  return (
    <div className="h-dvh overflow-hidden bg-background text-foreground [&_.h-dvh]:!h-[900px]">
      <Room loose />
      <div className="relative z-[100] flex h-[calc(100dvh-900px)] flex-col justify-center gap-2.5 border-t-2 border-foreground/15 bg-muted/40 px-5">
        <div className="flex items-center gap-7">
          <div className={group}>{PRESET_ORDER.map((p) => b(p[0].toUpperCase() + p.slice(1), preset === p, () => layout(p)))}</div>
          <div className={group}>{b("Settings", open("settings"), () => panel("settings"))}{b("Chat", open("chat"), () => panel("chat"))}{b("Captions", on, () => captions(!on))}</div>
          <button type="button" className={`${chip(false)} ml-auto`} disabled={!mine} style={{ opacity: mine ? 1 : 0.55 }} onClick={() => take(false)}>{mine ? "Play it for me" : "Playing. Click anything to take over"}</button>
        </div>
        <div className={group}><span className="mr-2 text-[14px] text-foreground/65">Speaking</span>{VOICES.map(([id, name]) => b(name, speaking === id, () => (speaking === id ? quiet() : speak(id))))}{b("Conn thinks", thinking, () => (thinking ? quiet() : thinks()))}{b("Nobody", !speaking && !thinking, quiet)}</div>
      </div>
    </div>
  );
}

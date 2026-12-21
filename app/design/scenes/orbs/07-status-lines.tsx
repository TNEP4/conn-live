import { useEffect, useState } from "react";
import { Presence } from "@/components/presence";
import { STATUS } from "@/lib/status-label";
import { CREW, NOTES, STATES } from "./_fixtures";

export const meta = { title: "The line under every orb, in every state", viewport: "monitor", description: "B121: every state has its own small animated mark beside its words, in the agent's colour like Speaking's bars. Only Speaking and Needs you colour their words; the rest stay grey. The real crew orbs, in this frame's theme." };

/** the theme this frame is shown in (the canvas sets it on the page), passed to the orbs as a prop: the room's store is
 *  never touched */
function useFrameTheme(): "dark" | "light" {
  const read = (): "dark" | "light" => { const r = document.documentElement; const t = r.dataset.theme || r.style.colorScheme || (r.classList.contains("dark") ? "dark" : ""); return (t ? t.includes("dark") : matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light"; };
  const [theme, set] = useState(read);
  useEffect(() => {
    const o = new MutationObserver(() => set(read()));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
    return () => o.disconnect();
  }, []);
  return theme;
}

export default function Frame() {
  const theme = useFrameTheme();
  return (
    <div className="h-screen w-screen overflow-auto bg-background text-foreground antialiased">
      <div className="min-w-[1180px] px-16 py-12">
        <h1 className="text-[34px] font-semibold tracking-tight">The line under every orb, in every state</h1>
        <p className="mt-2 text-[17px] text-foreground/65">Each state has its own small mark in the agent's colour, the family of Speaking's bars. Only Speaking and Needs you colour their words, so a room that listens stays calm.</p>
        <div className="mt-8 grid grid-cols-[110px_repeat(9,1fr)] items-start gap-y-2">
          <span />
          {STATES.map((s) => (
            <div key={s.doing} className="text-center leading-tight">
              <p className="text-[15px] font-semibold">{s.name}</p>
              <p className="mt-1 text-[12.5px] text-foreground/55">{s.mark}</p>
              <p className="mt-0.5 font-mono text-[11px] text-foreground/40">{STATUS[s.doing].icon ?? "none"}</p>
            </div>
          ))}
          {CREW.map((m) => (
            <div key={m.id} className="contents">
              <span className="self-center text-[14px] text-foreground/55">{m.id === "scout" ? "Any colour" : m.name}</span>
              {STATES.map((s) => (
                <div key={s.doing} className="grid h-[150px] place-items-center">
                  <Presence m={m} doing={s.doing} size={92} label theme={theme} />
                </div>
              ))}
            </div>
          ))}
        </div>
        <p className="mt-3 text-[15px] font-semibold">With what it is doing</p>
        <div className="mt-1 grid grid-cols-8">
          {NOTES.map((n, i) => (
            <div key={i} className="grid h-[150px] place-items-center">
              <Presence m={CREW[n.m]} doing={n.doing} note={n.note} elapsed={n.elapsed} size={92} label labelW={180} theme={theme} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

import { Room } from "../../harness/room";
import { pressSoon } from "./_open";

export const meta = { title: "B232: searching the Gemini library", viewport: "panel-tall", description: "Every word typed must match a voice's name, persona, accent, gender, pitch or description: \"warm british\" leaves the warm voices of British English (and any other described as British), grouped by persona." };

// Test 5's Conn: gemini-live-1, with OpenAI's marin left in its config (the config holds a list or a map by role)
const gemini = (ps: unknown) => {
  const host = (p: Record<string, unknown>) => ({ ...p, model: "gemini-live-1", voice: "marin" });
  if (Array.isArray(ps)) return ps.map((p) => (p?.id === "voice" ? host(p) : p));
  const m = { ...(ps as Record<string, Record<string, unknown>>) };
  m.voice = host(m.voice || {});
  return m;
};
const type = () => {
  const t0 = Date.now();
  const go = () => {
    const f = document.querySelector<HTMLInputElement>('[aria-label="Search voices"]');
    if (!f) return void (Date.now() - t0 < 3000 && setTimeout(go, 30));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(f, "warm british");
    f.dispatchEvent(new Event("input", { bubbles: true }));
  };
  setTimeout(go, 0);
};

export default () => (
  <Room
    orb="mini"
    panel="full"
    panelTab="settings"
    state={(s) => (pressSoon(() => [...document.querySelectorAll("button")].find((e) => /^Zephyr:/.test((e.textContent || "").trim()))), type(), { config: { ...s.config, participants: gemini(s.config.participants) } as typeof s.config })}
  />
);

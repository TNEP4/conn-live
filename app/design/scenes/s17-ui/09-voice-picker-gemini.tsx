import { Room } from "../../harness/room";
import { openSoon } from "./_open";

export const meta = { title: "B232: Conn on gemini-live-1 picks from the Gemini library", viewport: "panel-tall", description: "Test 5, 14:04:13: Conn ran on gemini-live-1 and its picker listed OpenAI's voices (its config still said marin). On gemini-live-1 the picker is the Gemini library (770 English voices, cached by scripts/gemini-voices.mjs), searchable, grouped by language then persona, each with its avatar, gender, pitch, accent and description. marin shows as Zephyr, the Live API's default (checked with a live session), and a model change saves a voice that belongs." };

// Test 5's Conn: gemini-live-1, with OpenAI's marin left in its config (the config holds a list or a map by role)
const gemini = (ps: unknown) => {
  const host = (p: Record<string, unknown>) => ({ ...p, model: "gemini-live-1", voice: "marin" });
  if (Array.isArray(ps)) return ps.map((p) => (p?.id === "voice" ? host(p) : p));
  const m = { ...(ps as Record<string, Record<string, unknown>>) };
  m.voice = host(m.voice || {});
  return m;
};

export default () => (
  <Room
    orb="mini"
    panel="full"
    panelTab="settings"
    state={(s) => (openSoon(/^Zephyr:/), { config: { ...s.config, participants: gemini(s.config.participants) } as typeof s.config })}
  />
);

// What the buttons and the demo do to the room: the same calls a click in the app makes, and for the voices what the
// speech scheduler puts in the store.
import { useEffect, useState } from "react";
import { getState, setState, useStore, type CaptionTurn } from "@/lib/store";
import { applyPreset, setCaptionsVisible, showPanel } from "@/lib/view";
import type { PresetName } from "@/lib/types";

export type Voice = "human" | "voice" | "director" | "alpha" | "neon";
const LINES: Record<Voice, string[]> = {
  human: ["Alpha, show me the page with the yearly price first.", "And what do the others charge for a small team?"],
  voice: ["Alpha is on it. Claude, can you take the descriptions?", "Three of the four topics are done. Shall we close the last one?"],
  director: ["I wrote the three plan descriptions. They are in the brief, under the table.", "The brief is up to date with what you just decided."],
  alpha: ["I put the yearly price first, because most teams compare that one before anything else on the page.", "The table is the part to read first."],
  neon: ["Most tools in this group charge between fourteen and twenty dollars a month for each person.", "Two of them give a longer trial when you ask."],
};
let n = 0, timer: ReturnType<typeof setTimeout> | undefined;
const silence = { humanTalking: false, voiceTalking: false, directorTalking: false, speakingId: null, agentBusy: false, thinking: false } as const;

export const layout = (p: PresetName) => applyPreset(p);
export const panel = (t: "settings" | "chat") => showPanel(t);
export const panelOpen = (t: "settings" | "chat") => { const l = getState().layout; return l.panel !== "hidden" && l.panelTab === t; };
export const captions = (on: boolean) => setCaptionsVisible(on);
export function quiet() {
  clearTimeout(timer);
  setState((s) => ({ ...silence, turns: s.turns.map((t) => (t.done ? t : { ...t, done: true })) }));
}
export function thinks() { quiet(); setState({ thinking: true }); }

/** someone speaks: the words come in a few at a time, as they do in the room */
export function speak(who: Voice, then?: () => void) {
  quiet();
  const text = LINES[who][n % 2], words = text.split(" "), id = who === "human" || who === "voice" ? `t${++n}` : `say-${++n}`;
  const line = (t: Partial<CaptionTurn>) => setState((s) => ({ turns: [...s.turns.filter((x) => x.id !== id), { id, who, text: "", done: false, ...t }].slice(-6) }));
  setState(who === "human" ? { humanTalking: true } : who === "voice" ? { voiceTalking: true, agentBusy: true } : { speakingId: who, directorTalking: true, agentBusy: true });
  let i = 0;
  const step = () => {
    i = Math.min(words.length, i + 1 + (i % 3 === 0 ? 1 : 0));
    line({ text: words.slice(0, i).join(" "), done: i === words.length });
    if (i < words.length) timer = setTimeout(step, 150);
    else timer = setTimeout(() => { quiet(); then?.(); }, 1500);
  };
  step();
}

/** the demo: [what happens, how, how long it stays] */
const DEMO: [string, () => void, number][] = [
  ["Alpha speaks: the words land one by one", () => speak("alpha"), 3400],
  ["To Work: the document comes in and the call makes room", () => layout("work"), 2300],
  ["You speak: the line before steps up and back", () => speak("human"), 2000],
  ["To Focus: the orbs fly into the bar at the top", () => layout("focus"), 2800],
  ["Back to Talk: the same orbs come back out", () => layout("talk"), 2400],
  ["Settings in", () => panel("settings"), 2000],
  ["Settings out", () => panel("settings"), 1700],
  ["Neon speaks, and Review opens meanwhile", () => { speak("neon"); setTimeout(() => layout("review"), 700); }, 3400],
  ["To Work", () => layout("work"), 2100],
  ["The chat beside it", () => panel("chat"), 2100],
  ["And away", () => panel("chat"), 1600],
  ["Captions off", () => captions(false), 1500],
  ["Captions on", () => captions(true), 1500],
  ["A change of mind: Focus, Talk, Work, Talk in one second", () => { layout("focus"); setTimeout(() => layout("talk"), 260); setTimeout(() => layout("work"), 520); setTimeout(() => layout("talk"), 800); }, 3000],
];
/** plays the demo in a circle while `on`; gives the line that says what is happening */
export function useDemo(on: boolean) {
  const loaded = useStore((s) => s.loaded), [i, next] = useState(-1);
  useEffect(() => {
    if (!on || !loaded) return;
    const t = setTimeout(() => { const k = (i + 1) % DEMO.length; DEMO[k][1](); next(k); }, i < 0 ? 1400 : DEMO[i][2]);
    return () => clearTimeout(t);
  }, [on, i, loaded]);
  return i < 0 ? "" : DEMO[i][0];
}

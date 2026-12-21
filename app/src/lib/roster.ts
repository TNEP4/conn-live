// The roster: who is in the room. Everything that draws a participant (avatars, name colours,
// the telemetry source filter, the presence stack, @mentions) reads it from here, never from a
// fixed trio. Today it is derived from the v1 config shape (participants.human/voice/director);
// the v2 roster (an array of {id, kind, name, avatar, color, role, mode}) is accepted as-is.
import { useMemo } from "react";
import { getState, setHumanResolver, useStore } from "./store";
import type { Config, Names, Participant, Role } from "./types";
import { hueOf, markOf } from "./orb-look";

export type Kind = "human" | "voice" | "agent";
export type Member = {
  id: string;
  kind: Kind;
  name: string;
  /** any CSS colour */
  color: string;
  /** "initial" | "orb" | "logo:claude|gemini|hermes|codex|antigravity" | "glyph:<x>" | "img:<file in the room's assets/>" | "tool" | "system" */
  avatar: string;
  /** v1.5: the engine it runs on, for the crew card */
  runtime?: string;
  model?: string;
  role?: string;
  mode?: string;
  /** v1.3: a remote agent (another machine): what it runs and whether it is active, paused or revoked */
  remote?: { runtime?: string; status?: "active" | "paused" | "revoked" };
  /** 10 Dec: a local agent paused from its orb menu (no new work) */
  paused?: boolean;
  /** false: its answers land in the chat, never aloud (the orb menu's Mute) */
  speakAloud?: boolean;
};

const HUMAN = "var(--human)";
const VOICE = "var(--voice)";
const DIRECTOR = "var(--director)";
const TOOL = "color-mix(in oklch, var(--voice), var(--director))";
const SYSTEM = "var(--muted-foreground)";
/** for extra agents beyond the first voice and the director */
const EXTRA = ["oklch(0.6 0.17 300)", "oklch(0.6 0.13 165)", "oklch(0.68 0.15 70)", "oklch(0.6 0.19 355)", "oklch(0.58 0.12 230)", "oklch(0.62 0.14 120)"];

const isCss = (c: unknown): c is string => typeof c === "string" && /^(#|oklch|rgb|hsl|var\(|color-mix)/.test(c);
const hash = (s: string) => [...s].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7);

type RawMember = { id?: string; kind?: string; name?: string; color?: string; avatar?: string; role?: string; mode?: string; runtime?: string; model?: string; remote?: Member["remote"]; paused?: boolean; speak_aloud?: boolean };
/** an engine's own mark when the agent has no avatar of its own (B265: Antigravity's own, no longer Gemini's spark) */
const ENGINE_LOGO: Record<string, string> = { "claude-code": "logo:claude", antigravity: "logo:antigravity", hermes: "logo:hermes" };

export function deriveRoster(cfg: Config, names: Names): Member[] {
  const raw = cfg.participants as unknown;
  if (Array.isArray(raw)) {
    let voiceSeen = false;
    let extra = 0;
    return (raw as RawMember[]).filter((x) => x && x.id).map((x) => {
      const kind: Kind = x.kind === "human" || x.kind === "voice" ? x.kind : "agent";
      const director = kind === "agent" && (x.mode === "director" || x.role === "director");
      const host = kind === "voice" && !voiceSeen && (voiceSeen = true);
      const avatar = x.avatar || (kind === "human" ? "initial" : kind === "voice" ? "orb" : director ? "logo:claude" : (x.runtime && ENGINE_LOGO[x.runtime]) || "initial");
      // 11 Dec: a known mark has one colour everywhere, the one of its orb (a config's #0000ef made an unreadable avatar)
      // B259: except a Gemini spark with a colour of its own, which wears it (agent.add color)
      const drawn = kind === "agent" ? hueOf(markOf({ id: x.id!, name: x.name || x.id!, avatar, runtime: x.runtime || x.remote?.runtime, model: x.model, mode: x.mode, role: x.role }), x.color) : undefined;
      const base = kind === "human" ? HUMAN : host ? VOICE : director ? DIRECTOR : EXTRA[extra++ % EXTRA.length];
      return {
        id: x.id!,
        kind,
        name: x.name || x.id!,
        color: drawn ?? (isCss(x.color) ? x.color : base),
        avatar,
        role: x.role,
        mode: x.mode,
        ...(x.runtime || x.remote?.runtime ? { runtime: x.runtime || x.remote?.runtime } : {}),
        ...(x.model ? { model: x.model } : {}),
        ...(x.remote ? { remote: x.remote } : {}),
        ...(x.paused ? { paused: true } : {}),
        ...(x.speak_aloud === false ? { speakAloud: false } : {}),
      };
    });
  }
  return [
    { id: "human", kind: "human", name: names.human, color: HUMAN, avatar: "initial" },
    { id: "voice", kind: "voice", role: "host", name: names.voice, color: VOICE, avatar: "orb" },
    { id: "director", kind: "agent", role: "director", mode: "director", name: names.director, color: hueOf("claude") ?? DIRECTOR, avatar: "logo:claude" },
  ];
}

/** Display names for the three roles the call view still speaks about (host voice, director, human). */
export function namesFrom(cfg: Config, given: Partial<Names> | undefined, fallback: Names): Names {
  const raw = cfg.participants as unknown;
  if (Array.isArray(raw)) {
    const r = deriveRoster(cfg, fallback);
    return {
      human: given?.human || r.find((m) => m.kind === "human")?.name || fallback.human,
      voice: given?.voice || r.find((m) => m.kind === "voice")?.name || fallback.voice,
      director: given?.director || r.find((m) => m.mode === "director")?.name || fallback.director,
    };
  }
  const p = (raw || {}) as Record<string, { name?: string } | undefined>;
  return {
    human: given?.human || p.human?.name || fallback.human,
    voice: given?.voice || p.voice?.name || fallback.voice,
    director: given?.director || p.director?.name || fallback.director,
  };
}

/** Any event source, known or not: roster members, then tools and system, then a stable generic entry. */
export function memberOf(roster: Member[], id: string): Member {
  const m = roster.find((x) => x.id === id);
  if (m) return m;
  if (id === "tool") return { id, kind: "agent", name: "tools", color: TOOL, avatar: "tool" };
  if (id === "system") return { id, kind: "agent", name: "system", color: SYSTEM, avatar: "system" };
  return { id, kind: "agent", name: id, color: EXTRA[Math.abs(hash(id)) % EXTRA.length], avatar: "initial" };
}

let cache: { cfg: Config; names: Names; roster: Member[] } | null = null;
export function getRoster(): Member[] {
  const { config, names } = getState();
  if (!cache || cache.cfg !== config || cache.names !== names) cache = { cfg: config, names, roster: deriveRoster(config, names) };
  return cache.roster;
}
export const nameOf = (id: string) => memberOf(getRoster(), id).name;

export function useRoster(): Member[] {
  const config = useStore((s) => s.config);
  const names = useStore((s) => s.names);
  return useMemo(() => deriveRoster(config, names), [config, names]);
}
export function useMember(id: string): Member {
  const roster = useRoster();
  return useMemo(() => memberOf(roster, id), [roster, id]);
}

/** The ids the call view speaks about: the human, the host voice, every voice, the director. */
export type Ids = { human: string; host: string; director: string; voices: Member[] };
export function idsOf(roster: Member[]): Ids {
  const voices = roster.filter((m) => m.kind === "voice");
  return {
    human: roster.find((m) => m.kind === "human")?.id ?? "human",
    host: voices.find((m) => m.role === "host")?.id ?? voices[0]?.id ?? "voice",
    director: roster.find((m) => m.mode === "director" || m.role === "director")?.id ?? "director",
    voices,
  };
}
export const getIds = () => idsOf(getRoster());
setHumanResolver(() => getIds().human); // the spoken line (B227) knows whose lines to keep
export function useIds(): Ids {
  const roster = useRoster();
  return useMemo(() => idsOf(roster), [roster]);
}
/** true for the human, however the server spells it (id, "human", or a v1 role) */
export const isHuman = (by: string | undefined) => !by || by === "human" || by === getIds().human || memberOf(getRoster(), by).kind === "human";

/** A participant's config entry, from the v2 roster (by id) or the v1 object (by role). */
export function participantConfig(cfg: Config, id: string, role?: Role): Participant & Record<string, unknown> {
  const raw = cfg.participants as unknown;
  if (Array.isArray(raw)) return ((raw as Record<string, unknown>[]).find((x) => x?.id === id) as Participant & Record<string, unknown>) || {};
  return ((raw as Record<string, Participant> | undefined)?.[role ?? id] as Participant & Record<string, unknown>) || {};
}
/** A settings patch for one participant, in the shape the config already uses. */
export function participantPatch(cfg: Config, id: string, role: Role, patch: Participant): Record<string, unknown> {
  return Array.isArray(cfg.participants) ? { participants: [{ id, ...patch }] } : { participants: { [role]: patch } };
}

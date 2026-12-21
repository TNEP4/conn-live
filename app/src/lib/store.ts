// One small external store for the whole room. Components read slices with useStore(selector).
import { useSyncExternalStore } from "react";
import { appendEvents, batcher } from "./event-window";
import { applyCaption, placeChat } from "./chat-list";
import type { Pace } from "./caption-pace";
import type { RoomDials } from "./room-mode";
import type { AgendaItem, Artifact, Attachment, CaptionsMode, ChatMessage, Config, DeviceInfo, DirectorPresence, DirectorStatus, Flag, SettingsLog, Meeting, Task, FermiEvent, Layout, Names, Presence, RemoteAgent, RoomStatus, Tailnet, View, Walkthrough } from "./types";

export type Conn = "ready" | "connecting" | "live" | "paused" | "ended";
/** `who` is a participant id (the human, a voice session, the director). `interim`: the live-captions session's
 * words while the human is still talking; `text` (the host's own transcript) replaces it once `done`. */
export type CaptionTurn = { id: string; who: string; text: string; done: boolean; /** when it finished (ISO): where the chat puts it (B227) */ doneAt?: string; /** a finished transcript with no words ("(inaudible)"): nothing to correct */ empty?: boolean; interim?: string; cut?: boolean; /** a short acknowledgement ("On it."), not something to answer */ ack?: boolean; /** B174: an agent's line follows its voice (lib/caption-pace.ts) */ pace?: Pace };
/** the live-captions session (contract "Live captions"): failed = gave up, the caption shows "listening..." */
export type LiveCaptions = "off" | "connecting" | "live" | "failed";
/** who controls audio and tools: this tab, another tab, or nobody yet (decision 12) */
export type Control = "free" | "mine" | "other";
export type ThemePref = "system" | "light" | "dark";
export type Draft = { id: string; name: string; size: number; kind: "image" | "file"; status: "uploading" | "done" | "failed"; att?: Attachment; preview?: string };

export type RtUsage = { input: number; output: number; cachedIn: number; audioIn: number; audioOut: number; textIn: number; textOut: number; lastInput: number; responses: number; usd?: number };

export type State = {
  loaded: boolean;
  loadError?: string;
  config: Config;
  folder?: string;
  names: Names;
  events: FermiEvent[];
  eventTotal: number;
  chat: ChatMessage[];
  artifacts: Artifact[];
  agenda: AgendaItem[];
  /** the agenda's revision as the server last sent it (a human save sends it as expected_rev); null until known */
  agendaRev: number | null;
  /** view.json as last confirmed (or optimistically applied) */
  view: View;
  captionsOn: boolean;
  /** v1.10: whose words the captions show (view.captions_mode) */
  captionsMode: CaptionsMode;
  presence: Presence;
  /** the director's own status line (director.status), null until it sets one */
  directorStatus: DirectorStatus | null;
  /** every other agent's own status line, by id (9 Dec: one shared status put Alpha's on the director's orb) */
  agentStatus: Record<string, DirectorStatus>;
  /** B7: is the director following the room (null until the server says) */
  directorPresence: DirectorPresence | null;
  /** the walkthrough the room is playing, null when none (prev / pause / next on the stage) */
  walkthrough: Walkthrough | null;
  /** B10: artifacts flagged FYI, newest first (SSE `flags`, the snapshot) */
  flags: Flag[];
  /** B97: settings agents changed (SSE `settings_log`, the snapshot) */
  settingsLog: SettingsLog;
  /** v1.9: the time budget, time per agenda item and outcomes (SSE `meeting`, the snapshot) */
  meeting: Meeting | null;
  tasks: Task[];
  /** v1.3: remote agents with presence (SSE `agents`) */
  agents: RemoteAgent[];
  /** the human pressed Pause: nothing speaks, the mic is off, everything else runs */
  held: boolean;
  /** the server's record moved (transcript.read has something new) */
  recordRev: number;
  room: RoomStatus;
  control: Control;
  sse: "connecting" | "open" | "reconnecting";
  ended: boolean;
  conn: Conn;
  connError?: string;
  muted: boolean;
  /** S23 (B310): just unmuted, the live-caption transcriber is not hearing him yet (lib/mic-status.ts): the mic says "Unmuting" */
  unmuting: boolean;
  humanTalking: boolean;
  /** any voice session is playing audio */
  voiceTalking: boolean;
  directorTalking: boolean;
  /** whose audio is playing now: a voice participant id, the director id, or null */
  speakingId: string | null;
  /** v1.4: the director or an agent holds the floor (hand_floor); the host stays quiet until named again */
  floorHolder: string | null;
  /** v1.4 quiet mode: the voice listens and speaks only when named or for a result the human asked for */
  quiet: boolean;
  /** B273, B286: the room's dials (server/room-mode.mjs): the floor (presentation, panel, working) and recording */
  roomMode: RoomDials;
  /** S23 R3: the last real change of the dials (a 'room-mode' push, never a snapshot): what the line under Conn says */
  dialChange: { n: number; prev: RoomDials; next: RoomDials } | null;
  /** S23 B306: the clock's pop-up (the room's status) is open: anyone opens it (ui.set clock), every tab follows */
  clockOpen: boolean;
  floorRequests: string[];
  /** an agent response is queued, generating or playing: the dock shows Stop */
  agentBusy: boolean;
  /** background image jobs (IMAGE started, not yet ready): shown as spinner tabs */
  imageJobs: Artifact[];
  responding: boolean;
  thinking: boolean;
  turns: CaptionTurn[];
  /** B227: the human's last finished line from the call, kept apart from the six caption turns (lib/chat-list.ts nextSpoken) */
  spoken: CaptionTurn | null;
  liveCaptions: LiveCaptions;
  corrected: Record<string, string>;
  /** when the human joined (the timer starts here, decision brief 5) */
  startedAt?: number;
  endedAt?: number;
  model?: string;
  /** v1.8: "thin" when this tab's host is the thin host (a transcription session, the server decides and speaks) */
  hostMode?: "conversational" | "router" | "thin";
  rtUsage: RtUsage;
  rtt: number[]; // ms, speech end -> first audio
  captionLag: number[]; // ms, speech end -> transcript completed
  speechMs: number; // total human speech this page load (transcription minutes)
  /** the effective layout: view.layout, with the stage hidden while there are no artifacts */
  layout: Layout;
  drafts: Draft[]; // files attached to the next chat message
  /** bumped per doc when its comments change (SSE `comments`): the doc refetches */
  commentsRev: Record<string, number>;
  /** B99: someone pointed at a part of a page (again): the view goes there, even if it was the last part named */
  aim: { n: number; by?: string };
  themePref: ThemePref;
  dark: boolean;
  /** v1.3: the room's tailnet URL (null: not on the tailnet), its paired devices, the last device that paired */
  tailnet: Tailnet | null;
  devices: DeviceInfo[];
  paired: (DeviceInfo & { at: number }) | null;
  /** the laptop's Join from phone dialog is open */
  joinPhoneOpen: boolean;
};


const prefersDark = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches;
const storedTheme = (): ThemePref => {
  try {
    const t = localStorage.getItem("conn-live:theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
};

let state: State = {
  loaded: false,
  config: {},
  names: { human: "You", voice: "Conn", director: "Claude" },
  events: [],
  eventTotal: 0,
  chat: [],
  artifacts: [],
  agenda: [],
  agendaRev: null,
  view: { layout: { orb: "full", stage: "hidden", panel: "hidden" }, stage: {}, panel: { tab: "chat" }, captions: true, pause: null, rev: 0 },
  captionsOn: true,
  captionsMode: "both",
  presence: { director: "idle", jobs: 0 },
  directorStatus: null,
  agentStatus: {},
  directorPresence: null,
  walkthrough: null,
  flags: [],
  settingsLog: { unseen: 0, recent: [] },
  meeting: null,
  tasks: [],
  agents: [],
  held: false,
  recordRev: 0,
  room: "active",
  control: "free",
  sse: "connecting",
  ended: false,
  conn: "ready",
  muted: false,
  unmuting: false,
  humanTalking: false,
  voiceTalking: false,
  directorTalking: false,
  speakingId: null,
  floorHolder: null,
  quiet: false,
  roomMode: { floor: "working", recording: false },
  dialChange: null,
  clockOpen: false,
  floorRequests: [],
  agentBusy: false,
  imageJobs: [],
  responding: false,
  thinking: false,
  turns: [],
  spoken: null,
  liveCaptions: "off",
  corrected: {},
  rtUsage: { input: 0, output: 0, cachedIn: 0, audioIn: 0, audioOut: 0, textIn: 0, textOut: 0, lastInput: 0, responses: 0 },
  rtt: [],
  captionLag: [],
  speechMs: 0,
  layout: { orb: "full", stage: "hidden", panel: "hidden", panelTab: "chat" },
  drafts: [],
  commentsRev: {},
  aim: { n: 0 },
  themePref: storedTheme(),
  dark: storedTheme() === "dark" || (storedTheme() === "system" && prefersDark()),
  tailnet: null,
  devices: [],
  paired: null,
  joinPhoneOpen: false,
};

const listeners = new Set<() => void>();
export const getState = () => state;
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...p };
  listeners.forEach((l) => l());
}
export const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state), () => sel(state));
}

/* ------------------------------------------------------------------ reducers */

/** B134: events that arrive together change the store once (lib/event-window.ts) */
const incoming = batcher<FermiEvent>((add) => setState((s) => { const r = appendEvents(s.events, add); return r.added ? { events: r.events, eventTotal: s.eventTotal + r.added } : {}; }));
export function addEvent(ev: FermiEvent) {
  incoming.push(ev);
}
/** the events still on their way to the store, now (a snapshot is about to be merged) */
export const flushEvents = () => incoming.flush();

/** B59: a withdrawn card leaves; B201: a card that becomes its answer goes to its post time (lib/chat-list.ts) */
export function upsertChat(msg: ChatMessage) {
  setState((s) => {
    const chat = placeChat(s.chat, msg);
    return chat === s.chat ? {} : { chat };
  });
}

/** Returns true when the artifact is new. The app never opens the stage for an agent's artifact: the server does (view). */
export function upsertArtifact(a: Artifact): boolean {
  const isNew = !state.artifacts.some((x) => x.id === a.id);
  setState((s) => {
    const i = s.artifacts.findIndex((x) => x.id === a.id);
    const artifacts = s.artifacts.slice();
    if (i < 0) artifacts.push(a);
    else artifacts[i] = { ...artifacts[i], ...a, archived: !!a.archived, writing: !!a.writing }; // the server sends the whole artifact: no archived = back in the bar
    return { artifacts };
  });
  return isNew;
}

export const bumpComments = (name: string) => setState((s) => ({ commentsRev: { ...s.commentsRev, [name]: (s.commentsRev[name] || 0) + 1 } }));

export function removeArtifact(id: string) {
  setState((s) => ({ artifacts: s.artifacts.filter((a) => a.id !== id) }));
}

/** who the human is, for the spoken line (lib/roster.ts sets it: the roster imports the store, not the other way) */
let humanId = () => "human";
export const setHumanResolver = (f: () => string) => void (humanId = f);

/** Caption turns: keep the last few, update by item id. A turn that finishes is stamped (doneAt); the human's last
 *  finished line is also kept apart (spoken, B227). */
export function captionTurn(id: string, who: string, update: (t: CaptionTurn) => Partial<CaptionTurn>) {
  setState((s) => {
    const r = applyCaption(s, id, who, update, humanId());
    return r.spoken === s.spoken ? { turns: r.turns } : r;
  });
}

export function setTheme(pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem("conn-live:theme");
    else localStorage.setItem("conn-live:theme", pref);
  } catch {
    /* private mode */
  }
  setState({ themePref: pref, dark: pref === "dark" || (pref === "system" && prefersDark()) });
}

if (typeof matchMedia !== "undefined") {
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
    if (state.themePref === "system") setState({ dark: e.matches });
  });
}


export function upsertTask(t: Task) {
  setState((s) => {
    const i = s.tasks.findIndex((x) => x.id === t.id);
    const tasks = i < 0 ? [...s.tasks, t] : s.tasks.map((x) => (x.id === t.id ? t : x));
    return { tasks: tasks.slice(-40) };
  });
}

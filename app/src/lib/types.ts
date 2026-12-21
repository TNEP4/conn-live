// Shapes from docs/contract.md (v1.0 decisions win). The contract is the source of truth; keep these in step with it.

export type Role = "human" | "voice" | "director";
/** a participant id from the roster, or "tool" / "system"; unknown ids render generically */
export type Src = Role | "tool" | "system" | (string & {});

export type Span = { id: string; parent?: string; start?: number; end?: number };

export type FermiEvent = {
  seq: number;
  ts: string;
  src: Src;
  tag: string;
  text: string;
  dur?: string;
  span?: Span;
  data?: unknown;
};

export type Attachment = { name: string; url: string; kind: "image" | "file"; size: number };
export type Step = { label: string; state: "running" | "done" | "failed" };

export type ChatMessage = {
  id: string;
  /** a participant id (v2) or a v1 role */
  who: Src;
  time: string;
  text: string;
  attachments?: Attachment[];
  steps?: Step[];
  via?: "voice" | "chat";
  /** v1.2: one-click buttons under a message (e.g. "Add to agenda" for questions read from a screenshot) */
  actions?: ChatAction[];
  /** a private message or answer (the To: picker, a crew card's Privately): the human and its agents only */
  private?: boolean;
  /** a private thread's members (agent ids); absent for the room */
  to?: string[];
  /** the private thread it belongs to (keyOf in lib/threads.ts); absent for the room */
  thread?: string;
  /** a job's chat card */
  job?: string;
  status?: string;
  /** B7: the director's stand-in answered (the director was away) */
  standin?: boolean;
  /** B59: a quiet copy of words the agent said aloud (not a second message) */
  spoken?: boolean;
  /** B59: the server withdrew this card (its task carried nothing for the human) */
  gone?: boolean;
  /** B200: the card answers an ask the human made (in the chat or aloud): shown without its tool rows */
  asked?: "human";
  /** B201: a task's "Done: ..." job card, which the task's delivery replaces with the answer */
  placeholder?: boolean;
  /** the task a card belongs to */
  task?: string;
  /** B152: a room event ("agenda": the agenda moved), drawn as a muted row, never as a message from "system" */
  event?: string;
  /** B152: who made the event happen (a participant id), named in its row */
  by?: string;
};
/** quiet: a small secondary control (B41: the bench card's Stop) */
export type ChatAction = { id: string; label: string; action: string; args: Record<string, unknown>; done?: boolean; quiet?: boolean };

/** what the server says; the app also derives a render kind from the file name (lib/artifact-kind.ts) */
export type ArtifactKind = "board" | "markdown" | "html" | "code" | "url" | "app" | "image" | "svg" | "choices" | "ladder" | "mermaid" | (string & {});
export type Artifact = {
  id: string;
  name: string;
  kind: ArtifactKind;
  url: string;
  version: number;
  writer?: Src;
  /** when the current version landed (ISO) */
  at?: string;
  writing?: boolean;
  /** display title (.url artifacts: the second line of the file) */
  title?: string;
  /** optional credit for images (image.find) */
  attribution?: string | { title?: string; creator?: string; license?: string; source?: string; url?: string };
  /** optional generation metadata for generated images (also read from the <slug>.json sidecar) */
  meta?: { prompt?: string; provider?: string; model?: string; [k: string]: unknown };
  /** v1.10: off the tab bar (artifact.archive); still on disk, listed, restorable */
  archived?: boolean;
};

/** One topic model (decision 4): stable ids, now|next|parked|done, an outcome line. */
export type AgendaStatus = "now" | "next" | "parked" | "done";
/** B53: title is one line in the dropdown (the server derives it from text when none was given); detail is one line under it */
export type AgendaItem = { id: string; text: string; title: string; detail?: string; status: AgendaStatus; outcome?: string };
/** the v1 shape, migrated on arrival */
export type LegacyAgendaItem = { n: number; q: string; status: "open" | "live" | "done" };

export type Presence = { director: "idle" | "busy"; jobs: number; activity?: string };
export type Names = Record<Role, string>;

export type PanelTab = "chat" | "transcript" | "telemetry" | "files" | "settings";
export type Layout = {
  orb: "full" | "side" | "mini";
  stage: "hidden" | "open" | "full";
  panel: "hidden" | "open" | "full";
  stageTab?: string;
  panelTab?: PanelTab;
};
export type PresetName = "talk" | "work" | "focus" | "review";

export type TelemetryView = "stream" | "trace" | "usage";
/** view.json: presentation state, the server is its only writer (decisions 1-3) */
export type View = {
  layout: { orb: Layout["orb"]; stage: Layout["stage"]; panel: Layout["panel"] };
  /** beside: a second artifact shown to the right of the focused one (split view), or null */
  /** zoom, text (B99): on a page, the part that fills the screen and the text size (1 = normal) */
  stage: { tab?: string | null; highlight?: string | null; beside?: string | null; zoom?: string | null; text?: number };
  panel: {
    tab?: PanelTab;
    telemetry?: { view?: TelemetryView; source?: string; query?: string; paused?: boolean; expanded?: number | null };
    files?: { path?: string };
  };
  captions: boolean;
  /** v1.10: whose words the captions show */
  captions_mode?: CaptionsMode;
  /** B116: the agenda drawer is open (the host opens it to go over the agenda, and closes it once agreed) */
  agenda?: boolean;
  pause: { question: string; seconds?: number; until?: string | number; since?: string | number; by?: string } | null;
  rev: number;
  by?: string;
  reason?: string;
};

export type RoomStatus = "active" | "paused" | "ending" | "ended";
/** v1.10: the captions show everyone, only the human (to check the transcription), or only the agents */
export type CaptionsMode = "both" | "me" | "agents";
/** v1.10: the human's controls as the server knows them (ui.get); theme null = each device keeps its own */
export type UiState = { captions: boolean; captions_mode: CaptionsMode; muted: boolean; held: boolean; clock?: boolean; theme: "system" | "light" | "dark" | null; unmute_by: "host" | "agents" | "human" };
export type ArchivedEntry = { name: string; by: string; at: string };

export type Participant = { name?: string; model?: string; voice?: string; eagerness?: string; patience_ms?: number; mic_filter?: string; tts_model?: string; speak?: boolean; speak_aloud?: boolean };
export type Config = {
  title?: string;
  playbook?: string;
  participants?: Partial<Record<Role, Participant>> | unknown[];
  transcription?: { model?: string; vocab?: string[]; enabled?: boolean; live_captions?: boolean; captions_model?: string };
  /** v1.7: the host voice routes by tool calls and speaks at most one short sentence (router), or runs the talk */
  host?: { mode?: "router" | "conversational" | "thin"; max_output_tokens?: number | null; shadow?: boolean; thin_brain?: string; thin_vad?: "semantic_vad" | "server_vad" };
  search_roots?: string[];
  brain?: { model?: string; cwd?: string; allowed_tools?: string[]; extra_prompt?: string };
  outputs?: { notes?: string };
  port?: number;
  folder?: string;
  dir?: string;
  [k: string]: unknown;
};

/** A snapshot: on boot (GET /api/config) and on every SSE (re)connect (`snapshot`). Every key is optional. */
/** A walkthrough the room is playing (server/walkthrough.mjs): its stage controls and its step */
export type Walkthrough = {
  id: string;
  by: string;
  at: number;
  n: number;
  status: "starting" | "playing" | "paused" | "waiting" | "done" | "stopped";
  pace: "auto" | "wait";
  title?: string;
  why?: string;
  /** B43: the Marver deck its steps show, and the deck's own slide at this step (of `slides`) */
  deck?: string;
  slide?: number;
  slides?: number;
  /** this step was added mid-tour (an answer to a question, B45) */
  inserted?: boolean;
  step?: { show?: string | null; say?: string | null; drive?: string };
};

/** B10: an artifact flagged FYI (artifact.flag): the room knows it is relevant; nobody is asked for anything */
export type Flag = { name: string; by: string; at: string; note?: string };

/** v1.9 meeting discipline (server/meeting.mjs): the session's time budget, time per agenda item, outcomes */
export type MeetingOutcome = { decision?: string; next_steps?: { step: string; owner?: string; due?: string }[]; outcome?: string; open_question?: string; by: string; at: string; confirmed: boolean; line: string };
export type Meeting = {
  budget_min: number | null;
  started_at: string | null;
  ended_at: string | null;
  now: { id: string; since: string } | null;
  items: { id: string | number; planned_min: number | null; spent_ms: number }[];
  outcomes: Record<string, MeetingOutcome>;
};

export type Snapshot = {
  /** B273, B286: the room's dials (floor and recording; mode, the old single value), who set them and when */
  room_mode?: { mode?: string; floor?: string; recording?: boolean; by?: string | null; since?: string | null };
  meeting?: Meeting | null;
  flags?: Flag[];
  settings_log?: SettingsLog | null;
  /** v1.10: the human's controls (ui.get) */
  ui?: UiState;
  walkthrough?: Walkthrough | null;
  /** v1.4: the floor handed to the director or an agent with its own voice; the host is quiet meanwhile */
  floor?: FloorState | null;
  record_rev?: number;
  seq?: number;
  tasks?: Task[];
  director?: DirectorStatus | null;
  agent_status?: Record<string, DirectorStatus>;
  /** B7: whether the director is following the room */
  director_presence?: DirectorPresence;
  cursor?: number;
  view?: Partial<View>;
  events?: FermiEvent[];
  chat?: ChatMessage[];
  artifacts?: Artifact[];
  agenda?: (AgendaItem | LegacyAgendaItem)[];
  agenda_rev?: number;
  presence?: Presence;
  room?: { status?: RoomStatus; started_at?: string | number; ended_at?: string | number };
  /** the v1.0 server: lifecycle as a bare status, live view proposals, injects no session has acknowledged */
  status?: RoomStatus;
  proposals?: ViewProposal[];
  pending_injects?: InjectMsg[];
  events_reset?: boolean;
  control?: { tab?: string | null };
  captions?: boolean;
  layout?: Layout;
  config?: Config;
  names?: Partial<Names>;
  /** v1.3: remote agents with presence */
  agents?: RemoteAgent[];
  /** v1.3: the room's tailnet URL when it is served to the tailnet */
  tailnet?: Tailnet | null;
};

/** v1.3: the room on the tailnet, and the phones paired with it */
export type Tailnet = { url: string };
export type DeviceInfo = { id: string; name: string; created?: string; last_seen?: string };

export type ConfigResponse = {
  config: Config;
  names?: Partial<Names>;
  token?: string;
  view?: Partial<View>;
  room?: Snapshot["room"];
  seq?: number;
  history?: Snapshot;
  ended?: boolean | string | null;
  status?: RoomStatus;
  layout?: Layout;
  state?: { layout?: Layout; status?: RoomStatus; started_at?: string | number; [k: string]: unknown };
  folder?: string;
  dir?: string;
  tailnet?: Tailnet | null;
  device?: DeviceInfo | null;
};

export type InjectMsg = { id?: string; item: Record<string, unknown>; respond?: "now" | "when_idle" | "no"; to?: string; waiting?: string[]; solicited?: boolean; steer?: boolean; route?: boolean };
export type ViewProposal = { id: string; patch: Partial<View> & Record<string, unknown>; by: string; reason?: string; expires?: string | number;
  /** v1.2: regions the change would hide, and the server's words for it ("the focus layout (hides the chat)") */
  hides?: ("stage" | "panel" | "beside")[]; summary?: string };

export type ServerMessage =
  | { type: "event"; ev: FermiEvent }
  | { type: "chat"; msg: ChatMessage }
  | { type: "artifact"; artifact: Artifact }
  | { type: "artifact-removed"; id: string }
  | { type: "comments"; name: string }
  | { type: "agenda"; items: (AgendaItem | LegacyAgendaItem)[]; rev?: number }
  | { type: "inject"; id?: string; item: Record<string, unknown>; respond?: "now" | "when_idle" | "no"; to?: string; steer?: boolean }
  | { type: "hold"; ms?: number; by?: string; note?: string }
  | { type: "chat-thread"; thread?: string; by?: string }
  | { type: "say"; id?: string; url: string; text: string; by?: string; replace?: boolean; ack?: boolean }
  | { type: "presence"; director: "idle" | "busy"; jobs: number; activity?: string }
  | { type: "captions"; on: boolean }
  | { type: "config"; config: Config; names?: Partial<Names> }
  | { type: "layout"; layout: Partial<Layout>; by: string; reason?: string }
  | ({ type: "view"; view: Partial<View>; by?: string; reason?: string; applied?: boolean; undo?: { rev: number } | number; aimed?: boolean; quiet?: boolean })
  | { type: "page"; name: string; at: number; text: string; by?: string }
  | { type: "page-state"; name: string; state: Record<string, string | number>; control?: string; by?: string }
  | ({ type: "view-proposal" } & ViewProposal)
  | { type: "view-proposal-gone"; id: string }
  | ({ type: "snapshot" } & Snapshot)
  | ({ type: "floor" } & FloorMsg)
  | { type: "walkthrough"; walkthrough?: Walkthrough | null; cancel?: string }
  | { type: "control"; tab?: string | null; released?: string | null; offer?: string }
  | { type: "devices"; devices: DeviceInfo[]; paired?: DeviceInfo; revoked?: DeviceInfo }
  | { type: "room"; status: RoomStatus; started_at?: string | number }
  | { type: "end"; status?: RoomStatus; by?: string }
  | { type: "context"; why?: string; version?: number }
  | { type: "task"; task: Task }
  | { type: "flags"; flags: Flag[] }
  | { type: "settings_log"; settings_log: SettingsLog }
  | ({ type: "meeting" } & Meeting)
  | { type: "ui"; mute?: boolean; hold?: boolean; theme?: "system" | "light" | "dark"; stop?: boolean; clock?: boolean; by: string; reason?: string | null; ui?: UiState }
  | { type: "archived"; archived: ArchivedEntry[]; name?: string; on?: boolean; by?: string }
  | { type: "director"; status: DirectorStatus }
  | { type: "agent-status"; id: string; status: DirectorStatus }
  | ({ type: "director-presence" } & DirectorPresence)
  | { type: "record"; rev: number }
  | { type: "caption"; turn: string; who: string; text: string; end?: boolean }
  | { type: "memory"; memory: { version: number; by?: string | null; at?: string | null } }
  | { type: "agents"; agents: RemoteAgent[] }
  | { type: "room-mode"; mode: string; floor?: string; recording?: boolean; by?: string | null; since?: string | null; was?: string }
  | { type: "board-focus"; name: string; bounds: { x: number; y: number; width: number; height: number }; padding?: number; by?: string; n?: number }
  | { type: "canvas"; drive?: { tab: string; cmd: { marver: string; v: number; id: string; [k: string]: unknown } }; hello?: string };

/** A remote agent (contract v1.3): on another machine, joined with its own token; never the token itself here. */
export type RemoteAgent = {
  id: string; name: string; color?: string | null; avatar?: string; runtime: string; scope: string[]; status: "active" | "paused" | "revoked";
  connected: boolean; last_seen?: string | null; working?: { task: string; ask: string; step?: string | null; lease_until?: string } | null;
  client?: { runtime?: string; model?: string; vendor?: string; client?: string; version?: string; host?: string }; token_hint?: string; created?: string; refused?: string;
};
/** agents.list */
export type AgentsListing = { agents: RemoteAgent[]; room: { scope: "work" | "personal"; runtimes_allowed: string[]; enabled: boolean }; endpoints: { url: string; reach: string }[]; listen_error?: string; grants: string[] };
/** What the director says it is doing (director.status), shown beside its name and given to the voice as context. */
/** B7: the director's presence, derived by the server: live (acted or pinged in the last 3 minutes), watching
 *  (`conn-live watch` pinged in the last 95 s), and its last action or ping (ISO) */
export type DirectorPresence = { live: boolean; watching: boolean; last_seen: string | null };
export type DirectorStatus = { state: "idle" | "reading" | "thinking" | "writing" | "delivered" | "away"; note?: string; at?: string | null; by?: string; /** "holding" or "room": the room set it, not the agent (B129, B159) */ via?: string };

/** A handoff (task.create, the voice's handoff, a direct "Claude, ..."): one owner until it lands. */
export type Task = {
  addressed?: boolean;
  /** B8: it waits for an attached agent whose live session is offline */
  offline?: boolean;
  id: string; from: string; to: string; ask: string; title?: string; bench?: { id: string; presenter: string }; status: "queued" | "accepted" | "working" | "delivered" | "declined" | "failed" | "cancelled";
  owner?: string | null; note?: string; result?: string; artifact?: { id: string; version: number }; created: string; updated?: string;
  /** B59: when the human's last words joined it */
  said_at?: string;
  expects?: { kind: string; artifact?: string }; context?: { artifact?: string; quote?: string };
};

/** The floor (contract v1.4): who holds the talking stick, who asked for it, whether the voice is quiet. */
/** B97: what agents changed in the settings (server/settings-log.mjs). unseen: not looked at yet (the badge) */
export type SettingsChange = { id: number; batch: string; by: string; who: string; at: string; text: string; undone?: string };
export type SettingsLog = { unseen: number; recent: SettingsChange[] };
export type FloorState = { holder: string | null; requests: string[]; quiet: boolean };
/** A `floor` SSE message. With `kind`, the talking stick moved (granted, released, requested, preempted, quiet, loud,
 *  permit...) and `state` is the whole floor; without it, a voice-to-voice grant (`to`, `reason`). */
export type FloorMsg = {
  kind?: string; state?: FloorState; to?: string; by?: string | null; from?: string; reason?: string | null; why?: string;
  auto?: boolean; cancel?: string; ms?: number; answer?: boolean; id?: string; item?: string;
};

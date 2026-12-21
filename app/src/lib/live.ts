// Boot and the stream. GET /api/config gives the token (fallback for dev; the served index.html injects
// window.__FERMI__), names, history and the view. Then SSE: each (re)connect asks for deltas after the last
// seen event seq (`?cursor=`); the server answers with a `snapshot` and then deltas (decision 12).
import { dialsFrom } from "./room-mode";
import { agendaFrom } from "./agenda";
import { setActor, setLease, setToken, api } from "./api";
import { relinquish, serverControl, TAB_ID } from "./control";
import { getIds, namesFrom } from "./roster";
import { addEvent, flushEvents, getState, removeArtifact, bumpComments, setState, upsertArtifact, upsertChat, upsertTask } from "./store";
import { appendEvents } from "./event-window";
import type { Artifact, FermiEvent, RoomStatus, ServerMessage, Snapshot, View, Walkthrough } from "./types";
import { applyServerView, normalizeView, onProposal, refreshLayout } from "./view";
import { dismissProposal } from "./proposal";
import { onChatMessage } from "./notify";
import { setThread } from "./threads";
import { pageFromServer, pageStateFromServer } from "./pages";
import { captionEvent, captionFrame } from "./voice/relay";
import { cancelClipUrl } from "./voice/scheduler";
import { disconnect, floorFromServer, floorFromSnapshot, holdFromServer, injectFromServer, offeredBack, refreshInstructions, onEnded, onReopened, pendingFromServer, sayFromServer } from "./voice";
import { devicesFromServer, remote } from "./device";
import { setOnStreamWake } from "./mobile";
import { canvasFromServer } from "./canvas-drive";
import { boardFocusFromServer } from "./board-focus";
import { archivedFromServer, uiFromServer, uiFromSnapshot } from "./ui";

let lastSeq = 0;
/** once the server has sent a v1.0 `view`, its legacy `layout` / `captions` echoes are ignored */
let sawView = false;
const seenProposals = new Set<string>();

/** IMAGE events -> spinner tabs while image.generate runs (the artifact only exists once it is ready) */
function trackJob(ev: FermiEvent) {
  const d = (ev.data || {}) as { id?: string; label?: string; name?: string };
  if (!d.id || (ev.tag !== "IMAGE" && ev.tag !== "ERROR")) return;
  const jobId = `job:${d.id}`;
  if (ev.tag === "IMAGE" && d.label && !d.name) {
    if (getState().imageJobs.some((j) => j.id === jobId)) return;
    const job: Artifact = { id: jobId, name: d.label.replace(/^image:\s*/, ""), kind: "image", url: "", version: 0, writing: true, writer: ev.src };
    setState((s) => ({ imageJobs: [...s.imageJobs, job] }));
  } else if (getState().imageJobs.some((j) => j.id === jobId)) setState((s) => ({ imageJobs: s.imageJobs.filter((j) => j.id !== jobId) }));
}
const ts = (x: string | number | undefined) => (x === undefined ? undefined : typeof x === "number" ? x : Date.parse(x) || undefined);

/** The legacy history carried layout + captions; v1.0 carries `view`. */
function viewFrom(snap: Snapshot & { view?: Partial<View> }, artifacts: Artifact[]): Partial<View> | undefined {
  if (snap.view) return snap.view;
  if (!snap.layout && snap.captions === undefined) return undefined;
  const l = snap.layout;
  return {
    ...(l ? { layout: { orb: l.orb, stage: l.stage, panel: l.panel }, stage: { tab: l.stageTab ?? artifacts[artifacts.length - 1]?.id ?? null }, panel: { tab: l.panelTab ?? "chat" } } : {}),
    ...(snap.captions !== undefined ? { captions: snap.captions } : {}),
  };
}

function mergeEvents(incoming: FermiEvent[]) {
  if (!incoming.length) return;
  flushEvents();
  setState((s) => {
    const r = appendEvents(s.events, incoming);
    if (!r.added) return {};
    return { events: r.events, eventTotal: Math.max(s.eventTotal + r.added, r.events[r.events.length - 1]?.seq || 0) };
  });
  lastSeq = Math.max(lastSeq, ...incoming.map((e) => e.seq || 0));
  for (const e of [...incoming].sort((a, b) => (a.seq || 0) - (b.seq || 0))) trackJob(e);
}

/** Apply a snapshot (boot or reconnect). Never toasts. */
const liveWalk = (w: Walkthrough | null) => (w && w.status !== "done" && w.status !== "stopped" ? w : null);

function applySnapshot(snap: Snapshot, boot = false) {
  if (snap.config) setState((s) => ({ config: snap.config!, names: namesFrom(snap.config!, snap.names, s.names) }));
  if (snap.events) mergeEvents(snap.events);
  if (snap.chat) setState({ chat: snap.chat });
  if (snap.artifacts) setState({ artifacts: snap.artifacts });
  if (snap.agenda) setState({ agenda: agendaFrom(snap.agenda), agendaRev: typeof snap.agenda_rev === "number" ? snap.agenda_rev : null });
  if (snap.presence) setState({ presence: snap.presence });
  if (snap.tasks) setState({ tasks: snap.tasks });
  if (snap.flags) setState({ flags: snap.flags });
  if (snap.settings_log) setState({ settingsLog: snap.settings_log });
  if (snap.meeting !== undefined) setState({ meeting: snap.meeting ?? null });
  if (snap.room_mode) setState({ roomMode: dialsFrom(snap.room_mode) }); // B273, B286: both dials
  if (snap.ui) uiFromSnapshot(snap.ui);
  if (snap.agents) setState({ agents: snap.agents });
  if (snap.floor !== undefined) floorFromSnapshot(snap.floor ?? null);
  if (snap.walkthrough !== undefined) setState({ walkthrough: liveWalk(snap.walkthrough ?? null) });
  void refreshInstructions(); // context pushes are not replayed after a reconnect
  if (snap.director !== undefined) setState({ directorStatus: snap.director?.at ? snap.director : null });
  if (snap.agent_status) setState({ agentStatus: snap.agent_status });
  if (snap.director_presence) setState({ directorPresence: snap.director_presence });
  if (snap.record_rev !== undefined) setState({ recordRev: snap.record_rev }); // a reconnect catches the Transcript tab up
  if (snap.room) roomFrom(snap.room.status, snap.room.started_at, snap.room.ended_at);
  else if (snap.status) roomFrom(snap.status);
  if (Array.isArray(snap.pending_injects)) pendingFromServer(snap.pending_injects);
  // a proposal still live after a reconnect gets its toast (once)
  const live = (snap.proposals || []).filter((p) => !seenProposals.has(p.id) && (!p.expires || Date.parse(String(p.expires)) > Date.now()));
  if (!boot && live.length) {
    live.forEach((p) => seenProposals.add(p.id));
    onProposal(live[live.length - 1]);
  } else live.forEach((p) => seenProposals.add(p.id));
  if (snap.control) serverControl(snap.control.tab);
  if (snap.tailnet !== undefined) setState({ tailnet: snap.tailnet ?? null });
  const cur = typeof snap.seq === "number" ? snap.seq : snap.cursor;
  if (typeof cur === "number") lastSeq = Math.max(lastSeq, cur);
  const v = viewFrom(snap, snap.artifacts ?? getState().artifacts);
  if (v) applyServerView(v, { quiet: true, force: boot || typeof v.rev !== "number" });
  else refreshLayout();
}

function roomFrom(status?: RoomStatus, started?: string | number, ended?: string | number) {
  if (status === "active" && getState().ended) onReopened();
  setState((s) => ({
    ...(status ? { room: status } : {}),
    ...(ts(started) && (!s.startedAt || ts(started)! > s.startedAt) ? { startedAt: ts(started) } : {}), // a reopened room starts a new call
    ...(ts(ended) ? { endedAt: ts(ended) } : {}),
  }));
  if (status === "ended" && !getState().ended) onEnded();
}

export async function boot() {
  try {
    const c = await api.config();
    setToken(c.token);
    const cfg = c.config || {};
    const names = namesFrom(cfg, c.names, { human: "You", voice: "Conn", director: "Claude" });
    const h: Snapshot = c.history || {};
    const ended = !!c.ended || c.status === "ended" || c.state?.status === "ended" || c.room?.status === "ended";
    setState({
      loaded: true,
      config: cfg,
      folder: c.folder || c.dir || (cfg.folder as string) || (cfg.dir as string),
      names,
      ended,
      conn: ended ? "ended" : "ready",
      tailnet: c.tailnet ?? null,
    });
    setActor(getIds().human);
    applySnapshot(
      {
        ...h,
        view: c.view ?? h.view ?? viewFrom({ layout: h.layout ?? c.layout ?? c.state?.layout, captions: h.captions }, h.artifacts || []),
        room: c.room ?? h.room ?? (c.status ? { status: c.status } : c.state ? { status: c.state.status, started_at: c.state.started_at } : undefined),
        seq: c.seq ?? h.seq,
      },
      true,
    );
    document.title = `${cfg.title || "Conn Live"} - Conn Live`;
  } catch (e) {
    if (remote && (e as { status?: number }).status === 401) return unpaired();
    setState({ loaded: true, loadError: String((e as Error).message || e) });
  }
  openStream();
}

/* ------------------------------------------------------------------ SSE with reconnect */

let es: EventSource | null = null;
let backoff = 500;
function openStream() {
  es?.close();
  // the server resumes after ?since=<seq> (snapshot first, then the missed events)
  const url = `/api/stream?since=${lastSeq}&tab=${TAB_ID}`;
  es = new EventSource(url);
  es.onopen = () => {
    backoff = 500;
    setState({ sse: "open" });
  };
  es.onmessage = (m) => {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(m.data);
    } catch {
      return;
    }
    dispatch(msg);
  };
  es.onerror = () => {
    if (es?.readyState === EventSource.CONNECTING || es?.readyState === EventSource.CLOSED) {
      es.close();
      setState({ sse: "reconnecting" });
      const wait = backoff;
      backoff = Math.min(backoff * 2, 8000);
      // a phone whose pairing was removed gets 401 from now on: say so instead of reconnecting forever
      if (remote)
        void fetch("/api/status", { cache: "no-store" })
          .then((r) => (r.status === 401 ? unpaired() : void setTimeout(openStream, wait)))
          .catch(() => void setTimeout(openStream, wait));
      else setTimeout(openStream, wait);
    }
  };
}
let gone = false;
function unpaired() {
  gone = true;
  es?.close();
  // a phone removed mid-call: its microphone, peer connections and playback stop before the screen changes
  if (getState().conn !== "ready" && getState().conn !== "ended") disconnect();
  setLease(undefined);
  relinquish("free");
  setState({ loaded: true, loadError: "unpaired" });
}
// the page is visible again (a phone back from the lock screen): reconnect now, not after the backoff
setOnStreamWake(() => {
  if (gone) return;
  backoff = 500;
  openStream();
});

function dispatch(msg: ServerMessage) {
  switch (msg.type) {
    case "snapshot":
      applySnapshot(msg);
      break;
    case "event":
      addEvent(msg.ev);
      lastSeq = Math.max(lastSeq, msg.ev.seq || 0);
      trackJob(msg.ev);
      captionEvent(msg.ev); // observer tabs: the human's final words and each voice's line
      break;
    case "caption":
      captionFrame(msg); // observer tabs: the human's live words, relayed by the controlling tab
      break;
    case "chat": {
      const prev = getState().chat.find((m) => m.id === msg.msg.id);
      upsertChat(msg.msg);
      onChatMessage(msg.msg, prev);
      break;
    }
    case "artifact":
      if (!getState().artifacts.some((a) => a.id === msg.artifact?.id) || msg.artifact?.version === 1) refreshInstructions("vocab"); // a new title for the recognizers (B11)
      upsertArtifact(msg.artifact);
      refreshLayout();
      break;
    case "artifact-removed":
      removeArtifact(msg.id);
      refreshLayout();
      break;
    case "comments":
      bumpComments(msg.name);
      break;
    case "view": {
      sawView = true;
      const undo = typeof msg.undo === "number" ? msg.undo : msg.undo?.rev;
      if (msg.aimed) setState((s) => ({ aim: { n: s.aim.n + 1, by: msg.by } }));
      applyServerView(msg.view || {}, { by: msg.by, reason: msg.reason, undoRev: undo, quiet: msg.quiet === true || msg.applied === false || (!!getState().walkthrough && getState().walkthrough?.by === msg.by) }); // a presenter turning its slides is no news
      break;
    }
    case "page":
      pageFromServer(msg);
      break;
    case "page-state":
      pageStateFromServer(msg);
      break;
    case "view-proposal":
      seenProposals.add(msg.id);
      onProposal(msg);
      break;
    case "view-proposal-gone": // B234: applied by the room once his words landed: the chip goes
      dismissProposal(msg.id);
      break;
    case "layout": {
      if (sawView) break;
      // v1 server: the layout alone, no rev
      const l = msg.layout || {};
      const v = getState().view;
      applyServerView(
        normalizeView({ layout: { orb: l.orb ?? v.layout.orb, stage: l.stage ?? v.layout.stage, panel: l.panel ?? v.layout.panel }, stage: { tab: l.stageTab ?? v.stage.tab }, panel: { tab: l.panelTab ?? v.panel.tab } }, v),
        { by: msg.by, reason: msg.reason, force: true },
      );
      break;
    }
    case "captions":
      if (sawView) break;
      applyServerView({ captions: msg.on }, { quiet: true, force: true });
      break;
    case "config":
      setState((s) => {
        const cfg = msg.config || s.config;
        return { config: cfg, names: namesFrom(cfg, msg.names, s.names) };
      });
      break;
    case "agenda":
      setState((s) => ({ agenda: agendaFrom(msg.items || []), agendaRev: typeof msg.rev === "number" ? msg.rev : s.agendaRev }));
      refreshInstructions("vocab"); // agenda items are recognizer vocabulary (B11)
      break;
    case "inject":
      injectFromServer(msg);
      break;
    case "say":
      sayFromServer(msg);
      break;
    case "floor":
      floorFromServer(msg);
      break;
    case "walkthrough":
      // a step skipped, a pause: the line still playing is cut here, before the next one comes
      if (msg.cancel) cancelClipUrl(msg.cancel);
      setState({ walkthrough: liveWalk(msg.walkthrough ?? null) });
      break;
    case "control":
      serverControl(msg.tab);
      if (msg.offer && msg.offer === TAB_ID) void offeredBack();
      break;
    case "devices":
      devicesFromServer(msg);
      break;
    case "room":
      roomFrom(msg.status, msg.started_at);
      break;
    case "presence":
      setState({ presence: { director: msg.director, jobs: msg.jobs, activity: msg.activity } });
      break;
    case "end":
      onEnded(msg.status);
      break;
    case "context":
      refreshInstructions(msg.why);
      break;
    case "hold":
      holdFromServer(msg);
      break;
    case "chat-thread": // B189 review: the room revealed the chat for a public line: show the room thread, never a private one
      setThread(msg.thread || "room");
      break;
    case "record":
      setState({ recordRev: msg.rev });
      break;
    case "director":
      setState({ directorStatus: msg.status });
      break;
    case "room-mode": // B273, B286: the floor and recording, switched by the human, the director or Conn
      // S23 R3: only a real change announces itself (a snapshot sets the dials silently)
      setState((st) => {
        const next = dialsFrom(msg);
        const same = next.floor === st.roomMode.floor && next.recording === st.roomMode.recording;
        return same ? { roomMode: next } : { roomMode: next, dialChange: { n: (st.dialChange?.n ?? 0) + 1, prev: st.roomMode, next } };
      });
      break;
    case "director-presence":
      setState({ directorPresence: { live: msg.live, watching: msg.watching, last_seen: msg.last_seen } });
      break;
    case "agent-status":
      setState((s) => ({ agentStatus: { ...s.agentStatus, [msg.id]: msg.status } }));
      break;
    case "task":
      upsertTask(msg.task);
      break;
    case "flags":
      setState({ flags: msg.flags || [] });
      break;
    case "settings_log":
      setState({ settingsLog: msg.settings_log });
      break;
    case "meeting": {
      const { type: _t, ...m } = msg;
      setState({ meeting: m });
      break;
    }
    case "ui":
      uiFromServer(msg);
      break;
    case "archived":
      archivedFromServer(msg);
      break;
    case "agents":
      setState({ agents: msg.agents });
      break;
    case "canvas":
      canvasFromServer(msg); // B107: a command for the canvas on stage, or a hello to say again
      break;
    case "board-focus":
      boardFocusFromServer(msg); // B258: the room moves the board's view to a section
      break;
  }
}

// The view state (contract: "The view state" and decisions 1-3). view.json is the truth and the server is its
// only writer; the app renders from it. Human changes are actions (view.set / view.preset / view.focus /
// view.telemetry) sent with expected_rev, applied optimistically and reconciled with the server's rev;
// a 409 refetches and reapplies. Agent changes arrive as SSE `view` (applied: Undo toast) or `view-proposal`
// (blocked by the 20 s human-wins rule: a chip in the stage bar). Human actions are serialised so each carries the latest rev.
import { doAction, HttpError } from "./api";
import { visibleArtifacts } from "./artifact-kind";
import { look } from "./motion";
import { isHuman, nameOf } from "./roster";
import { getState, setState } from "./store";
import { showToast } from "./toast";
import { showProposal } from "./proposal";
import { proposalAsk } from "./stage-bar";
import { splitAfterFocus, splitWith } from "./split";
import type { CaptionsMode, Layout, PanelTab, PresetName, View, ViewProposal } from "./types";

export const DEFAULT_VIEW: View = {
  layout: { orb: "full", stage: "hidden", panel: "hidden" },
  stage: { tab: null, highlight: null, beside: null, zoom: null, text: 1 },
  panel: { tab: "chat", telemetry: { view: "stream", source: "all", query: "" } },
  captions: true,
  pause: null,
  rev: 0,
};

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
/** RFC 7386 merge patch */
export function mergePatch<T>(target: T, patch: unknown): T {
  if (!isObj(patch)) return patch as T;
  const out: Record<string, unknown> = isObj(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = isObj(v) ? mergePatch(out[k], v) : v;
  }
  return out as T;
}

/** A complete view from whatever the server sent (full or partial), on top of `base`. */
export function normalizeView(raw: Partial<View> | undefined, base: View = DEFAULT_VIEW): View {
  const v = mergePatch(base, raw || {}) as View;
  v.layout = { ...DEFAULT_VIEW.layout, ...(v.layout || {}) };
  v.stage = { ...(v.stage || {}) };
  if (!v.stage.beside || v.stage.beside === v.stage.tab) v.stage.beside = null;
  v.panel = { tab: "chat", ...(v.panel || {}) };
  v.panel.telemetry = { ...DEFAULT_VIEW.panel.telemetry, ...(v.panel.telemetry || {}) };
  v.captions = v.captions !== false;
  v.captions_mode = v.captions_mode === "me" || v.captions_mode === "agents" ? v.captions_mode : "both";
  v.agenda = v.agenda === true;
  v.pause = raw && "pause" in raw ? (raw.pause ?? null) : (v.pause ?? null);
  v.rev = typeof v.rev === "number" ? v.rev : base.rev;
  return v;
}

/* ------------------------------------------------------------------ layout rules */

export const PRESETS: Record<PresetName, (l: Layout) => Partial<Layout>> = {
  talk: () => ({ orb: "full", stage: "hidden", panel: "hidden" }),
  work: (l) => ({ orb: "side", stage: "open", panel: l.panel === "full" ? "open" : l.panel }),
  focus: () => ({ orb: "mini", stage: "full", panel: "hidden" }),
  review: () => ({ orb: "mini", stage: "hidden", panel: "full" }),
};
export const PRESET_ORDER: PresetName[] = ["talk", "work", "focus", "review"];

export function currentPreset(l: Layout): PresetName | null {
  if (l.stage === "full") return "focus";
  if (l.panel === "full") return "review";
  if (l.stage === "open") return "work";
  if (l.stage === "hidden" && l.panel === "hidden") return "talk";
  return null;
}

/** One region full at most; full minimises the orb; collapsing the last open region returns to talk. */
export function normalizeLayout(l: Layout, changed?: "orb" | "stage" | "panel"): Layout {
  const n = { ...l };
  if (n.stage === "full" && n.panel === "full") {
    if (changed === "panel") n.stage = "hidden";
    else n.panel = "hidden";
  }
  if (n.stage === "full") n.panel = "hidden";
  if (n.panel === "full") n.stage = "hidden";
  if (n.stage === "full" || n.panel === "full") n.orb = "mini";
  else if (n.stage === "hidden" && n.panel === "hidden") n.orb = "full";
  else if (n.orb === "full") n.orb = "side";
  return n;
}

const layoutOf = (v: View): Layout => ({ ...v.layout, stageTab: v.stage?.tab ?? undefined, panelTab: v.panel?.tab ?? "chat" });
const withLayout = (v: View, l: Layout): View => ({
  ...v,
  layout: { orb: l.orb, stage: l.stage, panel: l.panel },
  stage: { ...v.stage, tab: l.stageTab ?? v.stage.tab ?? null },
  panel: { ...v.panel, tab: l.panelTab ?? v.panel.tab },
});

/** What the app draws: the stage stays hidden while there is nothing on it. */
export function effectiveLayout(v: View, artifactCount: number): Layout {
  const l = layoutOf(v);
  if (!artifactCount && l.stage !== "hidden") return normalizeLayout({ ...l, stage: "hidden", orb: l.orb === "mini" && l.panel !== "full" ? "side" : l.orb }, "stage");
  return l;
}

function commit(v: View) {
  look(); // the reader keeps the line they are on when the stage changes its width (B101)
  setState((s) => ({ view: v, captionsOn: v.captions, captionsMode: v.captions_mode ?? "both", layout: effectiveLayout(v, visibleArtifacts(s.artifacts).length) }));
}
/** Recompute the effective layout after the artifact list changed. */
export const refreshLayout = () => commit(getState().view);

/* ------------------------------------------------------------------ describing a change (toasts) */

function artifactName(id?: string | null) {
  const a = getState().artifacts.find((x) => x.id === id);
  return a ? a.name : "the stage";
}
const PANEL_NAME: Record<PanelTab, string> = { chat: "the chat", transcript: "the transcript", telemetry: "telemetry", files: "the files", settings: "settings" };

/** "opened answers.md", "filtered telemetry to Claude", ... or null when nothing visible changed */
export function describe(prev: View, next: View): string | null {
  const a = layoutOf(prev);
  const b = layoutOf(next);
  const sa = prev.stage.beside || null, sb = next.stage.beside || null;
  if (b.stage !== "hidden" && sb && sa !== sb) return `put ${artifactName(sb)} beside ${artifactName(b.stageTab)}`;
  if (b.stage !== "hidden" && (a.stage === "hidden" || a.stageTab !== b.stageTab)) return `opened ${artifactName(b.stageTab)}`;
  if (b.stage !== "hidden" && sa && !sb) return `closed the split (${artifactName(sa)})`;
  if (b.panel !== "hidden" && (a.panel === "hidden" || a.panelTab !== b.panelTab)) return `opened ${PANEL_NAME[b.panelTab || "chat"]}`;
  const ta = prev.panel.telemetry || {};
  const tb = next.panel.telemetry || {};
  if (ta.source !== tb.source || ta.query !== tb.query || ta.view !== tb.view) {
    const bits = [tb.source && tb.source !== "all" ? nameOf(tb.source) : "", tb.query ? `"${tb.query}"` : ""].filter(Boolean).join(" · ");
    return bits ? `filtered telemetry to ${bits}` : `showed telemetry ${tb.view || "stream"}`;
  }
  if ((next.stage.highlight || "") !== (prev.stage.highlight || "") && next.stage.highlight) return `highlighted ${String(next.stage.highlight).replace(/^#+\s*/, "")}`;
  if (next.captions !== prev.captions) return next.captions ? "turned captions on" : "hid the captions";
  if ((next.captions_mode ?? "both") !== (prev.captions_mode ?? "both")) return `set the captions to ${CAPTION_LABEL[next.captions_mode ?? "both"].toLowerCase()}`;
  if (a.orb !== b.orb || a.stage !== b.stage || a.panel !== b.panel) {
    const p = currentPreset(b);
    return p === "talk" ? "went back to the call" : p ? `switched to the ${p} view` : "changed the layout";
  }
  return null;
}

/* ------------------------------------------------------------------ server -> app */

let confirmedRev = 0;
let pending = 0;
let latest: View | null = null;

/** An agent moved inside the page that is already on screen: the move is the message, no toast for each step (B99). */
function insidePage(a: View, b: View) {
  const id = b.stage.tab;
  const same = { ...a.stage, highlight: null, zoom: null, text: 1 }, next = { ...b.stage, highlight: null, zoom: null, text: 1 };
  return !!id && /\.html?$/i.test(id) && a.layout.stage !== "hidden" && JSON.stringify([a.layout, same.tab, same.beside]) === JSON.stringify([b.layout, next.tab, next.beside]) && JSON.stringify(a.stage) !== JSON.stringify(b.stage);
}

/** SSE `view`, a snapshot, or a legacy `layout`/`captions` message. */
export function applyServerView(raw: Partial<View>, opts: { by?: string; reason?: string; quiet?: boolean; undoRev?: number; force?: boolean } = {}) {
  const prev = getState().view;
  const v = normalizeView(raw, prev);
  if (!opts.force && typeof raw.rev === "number" && raw.rev <= confirmedRev && confirmedRev > 0) return;
  confirmedRev = Math.max(confirmedRev, v.rev || 0);
  if (pending > 0) {
    latest = v; // a human action is in flight: its response reconciles, then this lands
    return;
  }
  commit(v);
  const by = opts.by ?? raw.by;
  if (opts.quiet || isHuman(by) || insidePage(prev, v)) return;
  const what = describe(prev, v);
  if (!what) return;
  const reason = opts.reason ?? raw.reason;
  showToast({
    who: by,
    text: `${nameOf(by!)} ${what}${reason ? `: ${reason}` : ""}`,
    action: { label: "Undo", kind: "undo", run: () => humanView("view.undo", { rev: opts.undoRev ?? v.rev }, undefined, { revisioned: false }) },
  });
}

/** SSE `view-proposal`: an agent asked within 20 s of the human's last view action (decision 3), or its change would hide
 *  something (v1.2). It waits in the stage bar as a chip (lib/proposal.ts; the toast row when no stage is on screen). */
export function onProposal(p: ViewProposal) {
  const cur = getState().view;
  const next = normalizeView(p.patch as Partial<View>, cur);
  const what = describe(cur, next) || "a new view";
  const exp = p.expires ? (typeof p.expires === "number" ? p.expires : Date.parse(p.expires)) : NaN;
  const left = Number.isFinite(exp) ? Math.max(2000, Math.min(60000, exp - Date.now())) : 30000;
  showProposal({
    id: p.id,
    who: p.by,
    ask: proposalAsk(p.summary || what),
    // a change that would hide something the human is using is a suggestion (dogfood #9): say what it would hide
    text: p.summary ? `${nameOf(p.by)} ${p.hides?.length ? "suggests" : "wants to"} ${p.summary}${p.reason ? `: ${p.reason}` : ""}` : `${nameOf(p.by)} wants to show ${what.replace(/^opened /, "")}${p.reason ? `: ${p.reason}` : ""}`,
    duration: left,
    label: p.hides?.length ? "Apply" : "Show",
    tab: next.stage.tab && next.stage.tab !== cur.stage.tab ? next.stage.tab : null,
    run: () => humanView("view.accept", { id: p.id }, (v) => normalizeView(p.patch as Partial<View>, v), { revisioned: false }),
  });
}

/* ------------------------------------------------------------------ app -> server */

let chain: Promise<void> = Promise.resolve();

async function fetchView(): Promise<View | null> {
  try {
    const r = await doAction("view.get", {});
    const raw = (r.view ?? r.result?.view ?? r.result ?? r) as Partial<View>;
    return raw && typeof raw === "object" && "layout" in raw ? normalizeView(raw, getState().view) : null;
  } catch {
    return null;
  }
}

/**
 * A human view action: optimistic `apply`, then the action with expected_rev; 409 -> refetch, reapply, retry.
 */
export function humanView(name: string, args: Record<string, unknown>, apply?: (v: View) => View, { revisioned = true, reason }: { revisioned?: boolean; reason?: string } = {}) {
  if (getState().control === "other") return observerHint();
  if (apply) commit(apply(getState().view));
  pending++;
  chain = chain.then(async () => {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await doAction(name, args, { expected_rev: revisioned ? confirmedRev : undefined, reason });
          const raw = (r.view ?? r.result?.view) as Partial<View> | undefined;
          if (raw) {
            const nv = normalizeView(raw, getState().view);
            confirmedRev = Math.max(confirmedRev, nv.rev);
            if (!latest || nv.rev >= latest.rev) latest = nv;
          } else if (typeof r.rev === "number") confirmedRev = Math.max(confirmedRev, r.rev);
          return;
        } catch (e) {
          if (e instanceof HttpError && e.status === 409) {
            const fresh = await fetchView();
            if (!revisioned) {
              // accept / undo against a view that moved on: nothing to retry, show what is there now
              if (fresh) (confirmedRev = fresh.rev), (latest = fresh);
              showToast({ text: name === "view.undo" ? "The view has moved on since: nothing to undo" : "That proposal is no longer current" });
              return;
            }
            if (fresh) {
              confirmedRev = fresh.rev;
              latest = null;
              commit(apply ? apply(fresh) : fresh);
            }
            continue;
          }
          console.warn(`${name} failed`, e);
          if (e instanceof HttpError && (e.status === 401 || e.status === 403)) showToast({ text: "The server refused that change (session token)", tone: "error" });
          return;
        }
      }
    } finally {
      pending--;
      if (pending === 0 && latest) {
        const l = latest;
        latest = null;
        commit(l);
      }
    }
  });
}

function observerHint() {
  showToast({ text: "This tab is watching. Take over to change the room." });
}

/** Region changes (expand, close, minimise). `changed` says which region wins a conflict. */
export function setLayout(patch: Partial<Layout> | ((l: Layout) => Partial<Layout>), changed?: "orb" | "stage" | "panel") {
  const v = getState().view;
  const cur = getState().layout;
  const p = typeof patch === "function" ? patch(cur) : patch;
  const next = normalizeLayout({ ...layoutOf(v), ...cur, ...p }, changed);
  const nv = withLayout(v, next);
  if (JSON.stringify(nv.layout) === JSON.stringify(v.layout) && nv.stage.tab === v.stage.tab && nv.panel.tab === v.panel.tab) return;
  const vp: Record<string, unknown> = { layout: nv.layout };
  if (nv.stage.tab !== v.stage.tab) vp.stage = { tab: nv.stage.tab };
  if (nv.panel.tab !== v.panel.tab) vp.panel = { tab: nv.panel.tab };
  humanView("view.set", { patch: vp }, (base) => withLayout(base, normalizeLayout({ ...layoutOf(base), ...p }, changed)));
}

export function applyPreset(name: PresetName) {
  const apply = (base: View) => {
    const l = layoutOf(base);
    const next = withLayout(base, normalizeLayout({ ...l, ...PRESETS[name](l) }));
    // B148: focus is one artifact full screen: the split goes (as the server does)
    return name === "focus" ? { ...next, stage: { ...next.stage, beside: null } } : next;
  };
  humanView("view.preset", { name }, apply);
}

/** Open the panel on a tab, or close it when that tab is already showing. */
export function showPanel(tab: PanelTab) {
  const l = getState().layout;
  if (l.panel !== "hidden" && l.panelTab === tab) return setLayout({ panel: "hidden" }, "panel");
  focusTarget(tab);
}

export function focusArtifact(id: string) {
  focusTarget(id);
}

/** Split view: show `id` beside the focused artifact (null closes the split). */
export function showBeside(id: string | null) {
  const apply = (base: View) => {
    const l = layoutOf(base);
    const next = id ? normalizeLayout({ ...l, stage: l.stage === "full" ? "full" : "open" }, "stage") : l;
    return { ...withLayout(base, next), stage: splitWith(base.stage, id) };
  };
  humanView("view.set", { beside: id ?? "" }, apply);
}

/** Swap the two panes of a split. */
export function swapSplit() {
  const st = getState().view.stage;
  if (!st.tab || !st.beside) return;
  const [tab, beside] = [st.beside, st.tab];
  humanView("view.set", { patch: { stage: { tab, beside, highlight: null } } }, (base) => ({ ...base, stage: { ...base.stage, tab, beside, highlight: null } }));
}

/** Close the left page of a split: the right one takes the room. (Focusing it alone swapped the two, the split's own rule.) */
export function closeLeft() {
  const { beside } = getState().view.stage;
  if (!beside) return;
  const stage = { tab: beside, beside: null, highlight: null };
  humanView("view.set", { patch: { stage } }, (base) => ({ ...base, stage: { ...base.stage, ...stage } }));
}

function focusTarget(target: string) {
  const isPanel = ["chat", "transcript", "telemetry", "files", "settings"].includes(target);
  const apply = (base: View) => {
    const l = layoutOf(base);
    const next = isPanel
      ? normalizeLayout({ ...l, panel: l.panel === "full" ? "full" : "open", panelTab: target as PanelTab }, "panel")
      : normalizeLayout({ ...l, stage: l.stage === "full" ? "full" : "open", stageTab: target }, "stage");
    const v = withLayout(base, next);
    return isPanel ? v : { ...v, stage: splitAfterFocus(base.stage, target) };
  };
  humanView("view.focus", { target }, apply);
}

export function setTelemetry(patch: { view?: string; source?: string; query?: string }) {
  if (patch.source === "all") patch = { ...patch, source: "" }; // the server's "no filter"
  humanView("view.telemetry", patch, (base) => ({ ...base, panel: { ...base.panel, telemetry: { ...base.panel.telemetry, ...(patch as object) } } }));
}

/** v1.10: whose words the captions show. Choosing a mode turns the captions on. */
export const CAPTION_LABEL: Record<CaptionsMode, string> = { both: "Everyone", me: "Just me", agents: "Just the agents" };
export function setCaptionsMode(mode: CaptionsMode) {
  humanView("view.set", { patch: { captions: true, captions_mode: mode } }, (base) => ({ ...base, captions: true, captions_mode: mode }));
}

/** Caption visibility only. Transcription is a separate setting (decision 11). */
export function setCaptionsVisible(on: boolean) {
  humanView("view.set", { patch: { captions: on } }, (base) => ({ ...base, captions: on }));
}

export function endPause(reason = "resumed") {
  if (!getState().view.pause) return;
  humanView("pause.end", {}, (base) => ({ ...base, pause: null }), { revisioned: false, reason });
}

/* ------------------------------------------------------------------ shortcuts: Cmd+1..4, Cmd+J/T/F */

window.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  const i = ["1", "2", "3", "4"].indexOf(e.key);
  if (i >= 0) {
    e.preventDefault();
    return applyPreset(PRESET_ORDER[i]);
  }
  const tab = ({ j: "chat", t: "telemetry", f: "files", y: "transcript" } as const)[e.key.toLowerCase() as "j" | "t" | "f" | "y"];
  if (tab) {
    e.preventDefault();
    showPanel(tab);
  }
});

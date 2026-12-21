// The crew's live states (contract v1.5): what each non-human, non-host participant is doing right now, derived only
// from real room events (tasks, job steps, clips, asks, remote presence). Pure (no DOM, no store, no imports but
// types), unit-tested under node:test in test/unit.test.mjs.
import type { Artifact, DirectorStatus, FermiEvent, RemoteAgent, Task } from "./types";

export type CrewState = "idle" | "listening" | "handoff" | "thinking" | "reading" | "writing" | "speaking" | "delivered" | "waiting" | "offline";

export const STATE_TEXT: Record<CrewState, string> = {
  idle: "Idle",
  listening: "Listening",
  handoff: "Taking a task",
  thinking: "Thinking",
  reading: "Reading",
  writing: "Writing",
  speaking: "Speaking",
  delivered: "Delivered",
  waiting: "Needs you",
  offline: "Offline",
};

/** B198: the words on the orb of the member that holds the floor, before it speaks */
export const FLOOR_NOTE = "Has the floor";

/** states that carry a busy ring in the small orbs */
export const BUSY: CrewState[] = ["handoff", "thinking", "reading", "writing", "speaking"];

/** away (B7): the director is not following the room (no action or ping within 3 minutes) */
export type CrewMember = { id: string; director?: boolean; remote?: boolean; paused?: boolean; away?: boolean };
export type CrewInput = {
  members: CrewMember[];
  events: FermiEvent[];
  tasks: Task[];
  agents?: RemoteAgent[];
  /** who is saying a clip aloud (v1.4 floor) */
  speakingId?: string | null;
  /** B198: who holds the floor (hand_floor) and has not spoken yet: its own orb says so, Conn's line stays blank */
  floorHolder?: string | null;
  /** the human is talking, or another voice: idle agents listen */
  talking?: boolean;
  director?: DirectorStatus | null;
  /** every other agent's own status (director.status called as itself), by id */
  statuses?: Record<string, DirectorStatus>;
  /** the artifact on the stage, and the artifacts (writer, writing) */
  stageTab?: string | null;
  artifacts?: Artifact[];
  now: number;
};
export type CrewEntry = {
  id: string;
  state: CrewState;
  /** what it goes on doing while it speaks */
  also?: CrewState;
  /** a short line for the label: "Reading decisions.md", "t6 · slide 06" */
  note?: string;
  /** the open task, and since when (ms) */
  task?: { id: string; ask: string; since: number } | null;
  /** the last delivered task */
  last?: { id: string; ask: string; at: number } | null;
  /** it works on the artifact on the stage: draw the thread */
  onStage?: boolean;
  paused?: boolean;
};

const DELIVERED_MS = 4000;
const STEP_FRESH_MS = 8000;
const WAITING_MS = 10 * 60_000; // "needs you" holds until the human answers, or ten minutes
const WRITE_TOOL = /^(Edit|MultiEdit|Write|NotebookEdit|write_file|write_to_file|replace|replace_file_content|edit_file|create_file|apply_patch|str_replace\w*)$/i;
const STEP_TAGS = new Set(["READ", "GREP", "WEB", "MCP", "BASH"]);
const OPEN: Task["status"][] = ["queued", "accepted", "working"];
/** B41: one line of text, never a prompt: the first line, cut at a sentence end or a word boundary within max
 *  characters (server/bus.mjs headline, the same rule) */
export function headline(s: string | undefined | null, max = 100): string {
  const first = String(s ?? "").split(/\n/).map((l) => l.replace(/^[\s>#*_-]+/, "").replace(/\s+/g, " ").trim()).find(Boolean) || "";
  if (first.length <= max) return first;
  const sentence = first.slice(0, max).match(/^(.{20,}?[.?!])(?=\s)/);
  if (sentence) return sentence[1];
  const cut = first.slice(0, max - 3);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:]+$/, "")}...`;
}
/** what people see of a task: its short title when it has one, else a headline of the ask, never the agent's whole
 *  prompt (10 Dec; B41: Neon's bench card printed its work prompt) */
export const taskHeadline = (x: Pick<Task, "title" | "ask">) => (x.title ? headline(x.title, 120) : headline(x.ask));
const head = taskHeadline;

const t = (iso: string | undefined) => (iso ? Date.parse(iso) || 0 : 0);
const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;
const clip = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
type D = Record<string, unknown>;
const data = (e: FermiEvent) => ((e as FermiEvent & { data?: D }).data || {}) as D;

/** "j1 read_file: globex/design/02-answer.tsx" -> { tool, target } */
export function parseStep(text: string): { tool: string; target: string } {
  const m = /^(?:\S+\s+)?([\w.:-]+):\s*(.*)$/.exec(text.trim());
  return m ? { tool: m[1], target: m[2] } : { tool: "", target: text.trim() };
}

/** One job's latest step, as a crew state and a note. */
export function stepState(tool: string, target: string): { state: "reading" | "writing"; note: string } {
  const what = base(target.split(/\s+/)[0] || target);
  if (WRITE_TOOL.test(tool)) return { state: "writing", note: clip(`Writing ${what}`) };
  if (/^(Grep|Glob|LS|grep_search|find_by_name|list_dir)$/i.test(tool)) return { state: "reading", note: clip(`Searching ${what}`) };
  if (/web|url|fetch|search/i.test(tool)) return { state: "reading", note: clip("Reading the web") };
  return { state: "reading", note: clip(`Reading ${what}`) };
}

export function crewStates(inp: CrewInput): Map<string, CrewEntry> {
  const { members, events, tasks, now } = inp;
  const out = new Map<string, CrewEntry>();
  const ids = new Set(members.map((m) => m.id));
  const directorId = members.find((m) => m.director)?.id;

  // jobs: which agent runs which job, which are still open, and each job's latest step
  const jobAgent = new Map<string, string>();
  const jobOpen = new Map<string, number>();
  const lastStep = new Map<string, { job: string; tool: string; target: string; at: number }>(); // by agent
  const lastDone = new Map<string, number>(); // a job's end (JOB= or JOB!) by agent
  const asks = new Map<string, { at: number; text: string }>(); // ASK / CHOICE / ERROR / refusal by agent
  const lost = new Map<string, number>(); // lease lost
  const wrote = new Map<string, { at: number; name: string }>(); // FILE by agent
  const limited = new Map<string, { at: number; until: string }>(); // B40: a usage or rate limit, until it clears
  for (const e of events) {
    const d = data(e);
    const at = t(e.ts);
    if (e.tag === "JOB+" && typeof d.job === "string") {
      const who = typeof d.agent === "string" ? d.agent : directorId;
      if (who) jobAgent.set(d.job, who);
      jobOpen.set(d.job, at);
    } else if ((e.tag === "JOB=" || e.tag === "JOB!") && typeof d.job === "string") {
      // both end a job: JOB= done, JOB! failed or cancelled (review v1.5 #11). Its running step ends with it.
      jobOpen.delete(d.job);
      const who = (typeof d.agent === "string" && d.agent) || jobAgent.get(d.job);
      if (who) {
        if (lastStep.get(who)?.job === d.job) lastStep.delete(who);
        const status = String(d.status || (e.tag === "JOB!" ? "failed" : "done"));
        // a cancel is someone's decision, not a problem: the orb goes back to idle. A failure needs the human.
        if (status === "done") lastDone.set(who, at);
        else if (status !== "cancelled") asks.set(who, { at, text: `Job ${d.job} ${status}` });
      }
    } else if (STEP_TAGS.has(e.tag) && typeof d.job === "string") {
      const who = jobAgent.get(d.job);
      const p = parseStep(e.text);
      if (who && jobOpen.has(d.job)) lastStep.set(who, { job: d.job, tool: typeof d.tool === "string" ? d.tool : p.tool, target: p.target, at });
    } else if ((e.tag === "ASK" || e.tag === "CHOICE") && ids.has(e.src)) {
      asks.set(e.src, { at, text: clip(e.text.replace(/^[^:]*:\s*/, ""), 50) });
    } else if (e.tag === "ERROR" && ids.has(e.src)) {
      asks.set(e.src, { at, text: clip(e.text, 50) });
    } else if (e.tag === "AGENT" && typeof d.agent === "string") {
      if (d.event === "lease_lost") lost.set(d.agent, at);
      if (d.event === "refused") asks.set(d.agent, { at, text: "Refused" });
      if (d.event === "limited") limited.set(d.agent, { at, until: typeof d.until === "string" ? d.until : "" });
      if (d.event === "limit_cleared") limited.delete(d.agent);
    } else if (e.tag === "FILE" && ids.has(e.src)) {
      const name = (d.artifact as { id?: string } | undefined)?.id || e.text.replace(/\s+v\d+$/, "");
      wrote.set(e.src, { at, name });
    } else if ((e.tag === "TASK" || e.tag === "CHAT" || e.tag === "VOICE") && ids.has(e.src)) {
      // the agent spoke up after an ask: it no longer waits on the human
      const a = asks.get(e.src);
      if (a && at > a.at && e.tag !== "TASK") asks.delete(e.src);
    }
  }
  // a human's reply (any chat or speech after the ask) answers it
  const humanAt = Math.max(0, ...events.filter((e) => e.tag === "STT" || (e.tag === "CHAT" && e.src === "human")).map((e) => t(e.ts)));

  for (const m of members) {
    const mine = tasks.filter((x) => x.to === m.id);
    const dirSt = m.director ? inp.director : inp.statuses?.[m.id] ?? null;
    // B159 (16:23:45, "clean up your states"): the agent's own word that it is idle (never one the room set: `via`) outranks
    // every open task that last moved before it: no "thinking", no task line, no clock for those (the room closes or lapses
    // them itself). A task it took up again, or a new one, still shows (review: each task against the idle, not the newest)
    const idleAt = dirSt?.state === "idle" && !dirSt.via && dirSt.at ? t(dirSt.at) : 0;
    const open = mine.filter((x) => OPEN.includes(x.status) && !(idleAt && idleAt >= t(x.updated || x.created))).sort((a, b) => t(b.created) - t(a.created))[0];
    const done = mine.filter((x) => x.status === "delivered").sort((a, b) => t(b.updated || b.created) - t(a.updated || a.created))[0];
    const failed = mine.filter((x) => x.status === "failed" || x.status === "declined").sort((a, b) => t(b.updated || b.created) - t(a.updated || a.created))[0];
    const ra = m.remote ? inp.agents?.find((a) => a.id === m.id) : undefined;
    const e: CrewEntry = {
      id: m.id,
      state: "idle",
      task: open ? { id: open.id, ask: head(open), since: t(open.created) } : ra?.working ? { id: ra.working.task, ask: ra.working.ask, since: 0 } : null,
      last: done ? { id: done.id, ask: head(done), at: t(done.updated || done.created) } : null,
      paused: ra?.status === "paused" || !!m.paused,
    };
    const step = lastStep.get(m.id);
    const jobRunning = [...jobOpen.keys()].some((j) => jobAgent.get(j) === m.id);
    const ask = asks.get(m.id);

    if (m.paused && !m.remote) {
      e.state = "offline"; // a local agent paused from its orb menu: dimmed, and says so
      e.note = "Paused";
      out.set(m.id, e);
      continue;
    }
    // B8: an attached agent whose live session is offline, with tasks waiting for it: dimmed, and says how many
    const parked = m.remote ? 0 : mine.filter((x) => x.status === "queued" && x.offline).length;
    if (parked) {
      e.state = "offline";
      e.note = `Offline, ${parked} waiting`;
    } else if (m.remote && (!ra || !ra.connected || ra.status === "paused" || ((lost.get(m.id) || 0) > now - 60_000 && !ra.working))) {
      e.state = "offline";
      e.note = ra?.status === "paused" ? "Paused" : (lost.get(m.id) || 0) > now - 60_000 ? "Lease lost" : "Offline";
    } else if (inp.speakingId === m.id) {
      e.state = "speaking";
      // it speaks while it writes: its own status says so, or a file it is changing right now (never the step that made it speak)
      if (dirSt?.state === "writing" || (step && step.at > now - STEP_FRESH_MS && WRITE_TOOL.test(step.tool))) e.also = "writing";
    } else if (inp.floorHolder === m.id) {
      // B198: handed the floor, about to speak (the line under Conn no longer names it)
      e.state = "thinking";
      e.note = FLOOR_NOTE;
    } else if (limited.has(m.id) && !((lastDone.get(m.id) || 0) > limited.get(m.id)!.at)) {
      // B40: "Alpha: model limit" on its orb, so silence never reads as absence
      const l = limited.get(m.id)!;
      e.state = "waiting";
      e.note = clip(`Model limit${l.until ? `, resets ${l.until}` : ""}`);
    } else if (ask && ask.at > now - WAITING_MS && ask.at > humanAt) {
      e.state = "waiting";
      e.note = ask.text;
    } else if (failed && t(failed.updated || failed.created) > now - 60_000 && !open) {
      e.state = "waiting";
      e.note = clip(`${head(failed)}: ${failed.status}${failed.note ? `, ${failed.note}` : ""}`, 50);
    } else if (open && !open.addressed && (open.status === "queued" || open.status === "accepted") && !jobRunning && t(open.created) > now - 60_000) { // a minute at most: a task nobody picks up is shown as thinking
      e.state = "handoff";
      e.note = clip(head(open)); // the ask, never the raw task id (9 Dec test)
    } else if (step && step.at > now - STEP_FRESH_MS) {
      const s = stepState(step.tool, step.target);
      e.state = s.state;
      e.note = s.note;
    } else if (ra?.working?.step) {
      const p = parseStep(ra.working.step);
      const s = stepState(p.tool, p.target);
      e.state = s.state;
      e.note = s.note;
    } else if (dirSt && (dirSt.state === "reading" || dirSt.state === "writing" || dirSt.state === "thinking")) {
      e.state = dirSt.state;
      e.note = dirSt.note ? clip(dirSt.note) : undefined;
    } else if (open || jobRunning || ra?.working) {
      e.state = "thinking";
      e.note = open ? clip(head(open)) : ra?.working ? clip(ra.working.ask) : undefined;
    } else if (Math.max(lastDone.get(m.id) || 0, done ? t(done.updated || done.created) : 0, (wrote.get(m.id)?.at || 0)) > now - DELIVERED_MS) {
      e.state = "delivered";
      e.note = done && t(done.updated || done.created) > now - DELIVERED_MS ? clip(`Delivered: ${head(done)}`) : wrote.get(m.id)?.name;
    }
    // B7: the director is away. Idle, its orb says so (dimmed); its stand-in at work keeps the busy state, marked as the stand-in
    if (m.director && m.away) {
      if (e.state === "idle" || e.state === "listening") {
        e.state = "offline";
        e.note = "Away";
      } else if (e.state !== "offline" && e.state !== "waiting") e.note = "Stand-in"; // short: the label is narrow (and the orb shows the verb)
    }
    // no room-wide "listening": every orb lit up whenever Conn spoke was noise, and it never fired for the human (9 Dec)
    // the thread to the stage: it writes the artifact on the stage, or its open work names it
    const stage = inp.stageTab;
    if (stage && e.state !== "offline" && e.state !== "idle" && e.state !== "listening") {
      const art = inp.artifacts?.find((a) => a.id === stage);
      e.onStage =
        (!!art?.writing && art.writer === m.id) ||
        (!!open && (open.context?.artifact === stage || open.expects?.artifact === stage)) ||
        (!!step && step.at > now - STEP_FRESH_MS && step.target.includes(stage)) ||
        (e.state === "delivered" && wrote.get(m.id)?.name === stage);
    }
    out.set(m.id, e);
  }
  return out;
}

/** "0:41" since a task opened */
export function elapsed(since: number, now: number): string {
  if (!since) return "";
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Where the crew sit on the orbit around the voice: angles in degrees (0 = right, 90 = down), the top kept for the
 *  task strip and the bottom for the voice's label. */
export function orbitSlots(n: number): number[] {
  const ANGLES = [-150, -30, 30, 150, 180, 0, -120, -60, 120, 60];
  return ANGLES.slice(0, Math.min(n, ANGLES.length));
}

/** 10 Dec (test: text and orbs never collide): where each crew orb goes. Start on the orbit's slots, then push apart:
 *  each orb with its name and note below it is a box; the host's orb (its rings included) is a circle with its status
 *  line under it; the pane's edges and the caption band are walls. If they cannot all fit, the orbs shrink and it
 *  tries again. Pure, so it is tested without a browser. */
export type CrewBox = { x: number; y: number };
/** The box around an orb: its glass is ORB_SHARE of it, the rest is room for its lines. */
export const PRESENCE_BOX = 1.45;
export const ORB_SHARE = 0.58;
/** How far under an orb's middle its name starts, for a box of the given size: clear of its lines, also while it
 *  speaks (they reach about 1.4 times the glass). */
export const orbLabelTop = (box: number) => Math.round(((box * ORB_SHARE) / 2) * 1.42 + 8);
/** B47 (10 Dec test: the live agent orb could be smaller and better integrated with the other agents): Conn is one of
 *  the crew, at most this much larger than an agent's orb. */
export const HOST_SCALE = 1.2;
/** A crew orb's footprint for an orb section of the given size (the crew reads at a glance, 9 Dec). */
export const crewSizeFor = (orbSize: number, compact?: boolean) => Math.round(Math.max(84, Math.min(124, orbSize * (compact ? 0.42 : 0.5))));
/** The host's box (its glass plus the room for its lines) for a crew of the given footprint. */
export const hostBoxFor = (crewSize: number) => Math.round(crewSize * HOST_SCALE * PRESENCE_BOX);
/** The host's radius on the orbit, its rings included, for a crew of the given footprint. */
export const hostRFor = (crewSize: number) => hostBoxFor(crewSize) / 2 + 4;
/** the width of an orb's name and note line: narrower when the orbs shrink to fit */
export const crewLabelW = (size: number) => Math.round(Math.min(160, Math.max(96, size * 1.5)));
/** An orb with its name and note, top to bottom, as it is drawn: `layoutCrew` places its middle. */
export const crewBlockH = (size: number) => { const box = Math.round(size * PRESENCE_BOX); return size + orbLabelTop(box) - box / 2 + 34; };

/** The foot of the call (B94): the command bar sits this far above the window's edge, in every layout, and everything
 *  above it keeps its distance to the bar. Heights are measured from the window's edge. */
export const FOOT = {
  bar: 14,
  /** where the captions end: 18 px above the bar, 14 in a narrow column */
  captions: { lg: 90, sm: 86 },
  /** what the orbs leave free: the bar with the captions, or the bar alone */
  room: { lg: 236, sm: 176, none: 98 },
  toast: 90,
} as const;

/** `hostR`: the host's radius, or (hostRFor) what it is for each size tried: the host shrinks with its crew. */
export function layoutCrew(o: { n: number; cx: number; cy: number; w: number; top: number; bottom: number; hostR: number | ((size: number) => number); size: number; minSize?: number }): { size: number; at: CrewBox[]; rx: number; ry: number } {
  const slots = orbitSlots(o.n).map((d) => (d * Math.PI) / 180);
  const LABEL_H = 34, GAP = 10;
  let size = o.size;
  for (;;) {
    const hostR = typeof o.hostR === "function" ? o.hostR(size) : o.hostR;
    const W = Math.max(size, crewLabelW(size)), up = size / 2, down = orbLabelTop(size * PRESENCE_BOX) + LABEL_H;
    // B47: the host is no bigger than its crew, so the orbit's height comes from the crew stacked on one side (an orb, its
    // label, and room for the one speaking to step forward), not from the host
    const rx = Math.min(hostR + W / 2 + GAP + 30, o.w / 2 - W / 2 - 8), ry = Math.max(hostR + size * 0.2, up + down + size * 0.2 + GAP);
    const at = slots.map((a) => ({ x: o.cx + Math.max(rx, W / 2) * Math.cos(a), y: o.cy + ry * Math.sin(a) }));
    const hostLabel = { l: o.cx - 110, r: o.cx + 110, t: o.cy + hostR, b: o.cy + hostR + 44 };
    const box = (p: CrewBox) => ({ l: p.x - W / 2, r: p.x + W / 2, t: p.y - up, b: p.y + down });
    const clamp = (p: CrewBox) => {
      p.x = Math.max(W / 2 + 8, Math.min(o.w - W / 2 - 8, p.x));
      p.y = Math.max(o.top + up, Math.min(o.bottom - down, p.y));
    };
    const overlap = (a: ReturnType<typeof box>, b: typeof a) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > -GAP && Math.min(a.b, b.b) - Math.max(a.t, b.t) > -GAP;
    const hostHit = (p: CrewBox) => {
      const b = box(p);
      const nx = Math.max(b.l, Math.min(o.cx, b.r)), ny = Math.max(b.t, Math.min(o.cy, b.b));
      return Math.hypot(nx - o.cx, ny - o.cy) < hostR + GAP;
    };
    for (let it = 0; it < 80; it++) {
      let moved = false;
      for (const p of at) {
        // out of the host's circle: straight away from its centre
        for (let k = 0; k < 40 && hostHit(p); k++) {
          const dx = p.x - o.cx || 0.01, dy = p.y + (down - up) / 2 - o.cy || 0.01, d = Math.hypot(dx, dy);
          p.x += (dx / d) * 4; p.y += (dy / d) * 4; moved = true;
        }
        // off the host's status line: sideways
        const hb = box(p);
        if (overlap(hb, hostLabel)) {
          // off the host's status line along the shorter way: sideways, or above / below it
          const ox = Math.min(hb.r, hostLabel.r) - Math.max(hb.l, hostLabel.l) + GAP, oy = Math.min(hb.b, hostLabel.b) - Math.max(hb.t, hostLabel.t) + GAP;
          if (ox <= oy) p.x += p.x >= o.cx ? ox : -ox;
          else p.y += hb.t + hb.b >= hostLabel.t + hostLabel.b ? oy : -oy;
          moved = true;
        }
        clamp(p);
      }
      for (let i = 0; i < at.length; i++)
        for (let j = i + 1; j < at.length; j++) {
          const a = box(at[i]), b = box(at[j]);
          if (!overlap(a, b)) continue;
          // apart along the axis that needs less
          const ox = Math.min(a.r, b.r) - Math.max(a.l, b.l) + GAP, oy = Math.min(a.b, b.b) - Math.max(a.t, b.t) + GAP;
          if (oy <= ox) { const s = at[i].y <= at[j].y ? -1 : 1; at[i].y += (s * oy) / 2; at[j].y -= (s * oy) / 2; }
          else { const s = at[i].x <= at[j].x ? -1 : 1; at[i].x += (s * ox) / 2; at[j].x -= (s * ox) / 2; }
          clamp(at[i]); clamp(at[j]); moved = true;
        }
      if (!moved) break;
    }
    const clean = at.every((p, i) => !hostHit(p) && !overlap(box(p), hostLabel) && at.every((q, j) => j <= i || !overlap(box(p), box(q))));
    if (clean || size <= (o.minSize ?? 64)) {
      // the dashed orbit: an ellipse through the orbs, as near as it gets
      const rxs = at.map((p, i) => Math.abs(Math.cos(slots[i])) > 0.2 ? Math.abs(p.x - o.cx) / Math.abs(Math.cos(slots[i])) : 0).filter(Boolean);
      const rys = at.map((p, i) => Math.abs(Math.sin(slots[i])) > 0.2 ? Math.abs(p.y - o.cy) / Math.abs(Math.sin(slots[i])) : 0).filter(Boolean);
      const mid = (v: number[], d: number) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : d);
      return { size, at, rx: mid(rxs, rx), ry: mid(rys, ry) };
    }
    size = Math.max(o.minSize ?? 64, size - 8);
  }
}

// Is the director here? (B7, 10 Dec)
//
// The human asked for Claude to present and speak; the floor went to the director at 06:54:02 and nothing came until it
// timed out two minutes later, because the director session was building instead of following the room. Nothing in
// the room said so. The liveness the tasks already derive (directorLive: it acted or pinged in the last 3 minutes;
// watchingNow: a `conn-live watch` ping in the last 95 s) now reaches the host's context, the app (the crew orb) and
// the feed, and a floor hand-off to an absent director goes to its stand-in (or is declined) instead of dead air.

export const PRESENCE_CHECK_MS = 5_000;

/** The director's presence: { live, watching, last_seen } (last_seen: its last action or ping, ISO, or null). */
export function directorPresence(ctx) {
  const t = ctx.tasks;
  if (!ctx.directorId || !t?.directorLive) return { live: false, watching: false, last_seen: null };
  return { live: !!t.directorLive(), watching: !!t.watchingNow?.(), last_seen: ctx.directorSeen ? new Date(ctx.directorSeen).toISOString() : null };
}

/** B182: the director is here to answer for itself: its watch is running, or it acted or pinged lately. */
export function directorHere(ctx) {
  if (!ctx.directorId) return false;
  const p = directorPresence(ctx);
  return p.watching || p.live;
}

/** The room has a director and it is not following the room (no action or ping within 3 minutes). */
export const directorAway = (ctx) => !!ctx.directorId && !!ctx.tasks?.directorLive && !ctx.tasks.directorLive();

/** What a floor hand-off to an absent director does: "standin" (default: a background job answers, aloud in the
 *  director's voice, labelled as its stand-in) or "decline" (the host says the director is away). */
export const awayFloor = (ctx) => (ctx.config?.director?.away_floor === 'decline' ? 'decline' : 'standin');

/** Push the presence when it changes (the app's orb, the host's context) and log the change in the feed. */
export function checkPresence(ctx, { quiet = false } = {}) {
  const p = directorPresence(ctx);
  const key = `${p.live}|${p.watching}`;
  if (key === ctx.presenceKey) return p;
  const was = ctx.presenceKey;
  ctx.presenceKey = key;
  ctx.bus?.push?.('director-presence', p);
  ctx.memory?.refresh?.('director');
  if (!quiet && was !== undefined && was.split('|')[0] !== String(p.live)) {
    const name = ctx.nameOf?.(ctx.directorId) || 'the director';
    ctx.bus?.emit?.(ctx.directorId, 'AGENT', p.live ? `${name} is back in the room` : `${name} is away: no action or watch ping in the last 3 minutes; a floor hand-off ${awayFloor(ctx) === 'decline' ? 'is declined' : 'goes to its stand-in'}`,
      { data: { agent: ctx.directorId, event: p.live ? 'back' : 'away', presence: p } });
  }
  return p;
}

/** Check every few seconds (liveness also lapses with no event to say so). */
export function watchPresence(ctx, ms = PRESENCE_CHECK_MS) {
  clearInterval(ctx.presenceTimer);
  checkPresence(ctx, { quiet: true });
  ctx.presenceTimer = setInterval(() => { try { checkPresence(ctx); } catch { /* the room is closing */ } }, ms);
  ctx.presenceTimer.unref?.();
}
export const stopPresence = (ctx) => { clearInterval(ctx.presenceTimer); ctx.presenceTimer = null; };

// ---------- B38: a named agent's live session (10 Dec, round 4) ----------
// Alpha was watching the room for its tasks, and the room called it offline when the human handed it the floor: the room had
// restarted at 09:58 and Alpha had not acted since. Watching is presence: a heartbeat as the agent (`conn-live watch`,
// `feed -f`, `transcript -f` or `status` with --as, an SSE stream with ?as=) counts like an action, its last sign is kept
// in state.json (`agent_seen`) so a restart has a grace period (tasks.mjs), and a hand-off to one not seen lately waits
// a few seconds for it (the floor in actions.mjs, a task in tasks.mjs) before anyone says it is offline.

export const SEEN_SAVE_MS = 15_000; // state.json is written at most this often per agent for a heartbeat

/** May this participant id show presence as a named agent's live session? (not the director, not remote, not a voice) */
export function sessionAgent(ctx, id) {
  const p = (ctx.config?.participants || []).find((x) => x.id === id);
  return !!p && p.kind === 'agent' && p.id !== ctx.directorId && p.mode !== 'director' && !p.remote;
}

/** A sign of a named agent's live session: an action, a heartbeat or a stream as it. Its waiting tasks and any floor
 *  hand-off waiting for it hear at once; the time is kept for a restart. */
export function markAgentSeen(ctx, id, via = 'action') {
  const now = Date.now();
  (ctx.agentSeen ??= new Map()).set(id, now);
  (ctx.agentSeenVia ??= new Map()).set(id, via);
  if (ctx.state) {
    const kept = (ctx.state.agent_seen ??= {});
    if (now - (Date.parse(kept[id] || '') || 0) >= SEEN_SAVE_MS) { kept[id] = new Date(now).toISOString(); ctx.saveState?.(); }
  }
  ctx.tasks?.sessionSeen?.(id);
  const waits = ctx.presenceWaits?.get(id);
  if (waits?.size) {
    ctx.presenceWaits.delete(id);
    for (const fn of waits) { try { fn(via); } catch { /* one waiter's failure is not the others' */ } }
  }
}

/** Call fn once, the next time this agent shows a sign of its live session. Returns a function that stops waiting. */
export function onAgentSeen(ctx, id, fn) {
  const all = (ctx.presenceWaits ??= new Map());
  if (!all.has(id)) all.set(id, new Set());
  all.get(id).add(fn);
  return () => { all.get(id)?.delete(fn); if (!all.get(id)?.size) all.delete(id); };
}

/** An SSE stream opened as a named agent: it is live while the stream is open, and seen when it closes. */
export function agentStreamOpened(ctx, id, res) {
  const n = (ctx.agentStreams ??= new Map());
  n.set(id, (n.get(id) || 0) + 1);
  markAgentSeen(ctx, id, 'stream');
  let closed = false;
  res?.on?.('close', () => {
    if (closed) return; closed = true;
    const left = (n.get(id) || 1) - 1;
    if (left > 0) n.set(id, left); else n.delete(id);
    (ctx.agentSeen ??= new Map()).set(id, Date.now());
  });
}

/** Every attached named agent's live session, for room.status: id -> { live, last_seen, via?, streaming?, restart_grace? } */
export function agentSessions(ctx) {
  if (!ctx.tasks?.sessionInfo) return {};
  return Object.fromEntries((ctx.config?.participants || []).filter((p) => sessionAgent(ctx, p.id) && (p.attached === true || ctx.agentSeen?.has(p.id) || ctx.state?.agent_seen?.[p.id]))
    .map((p) => [p.id, ctx.tasks.sessionInfo(p.id)]));
}

/** B170: each attached named agent (config `attached: true`), "here" or "not yet", for `room.status` `attached` and the
 *  start banner. Here means a sign of its live session since this server started, or an open stream; a session only
 *  remembered from before a restart (restart_grace) is "not yet" until its heartbeat lands, so the director pings a
 *  session that stopped watching instead of telling the human the room is ready without it (16 Dec quick test). */
export function attachedPresence(ctx) {
  const out = {};
  for (const p of ctx.config?.participants || []) {
    if (p.attached !== true || !sessionAgent(ctx, p.id)) continue;
    const s = ctx.tasks?.sessionInfo?.(p.id);
    out[p.id] = s?.streaming || (s?.live && !s.restart_grace) ? 'here' : 'not yet'; // an open stream is here, grace or not
  }
  return out;
}

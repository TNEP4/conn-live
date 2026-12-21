// B40 (10 Dec round 4): Alpha's Claude Code session hit its Fable usage limit mid-readout ("resets Dec 13") and the room
// never knew: it looked like a silent or offline agent, and the human switched the session to Opus by hand. A model limit is
// now a room fact: an AGENT event `limited` (the orb says "Model limit"), a "Right now" line that has the host tell the
// human in one line and offer someone else, and for jobs a switch to the agent's `fallback_model` when it has one.
//
// Two ways in: a live session says it (`agent.status { state: "limited", detail, until }`, skill/agent/SKILL.md), and a
// job's failure text is read for the engines' limit errors (claude-code, codex, antigravity). It clears when the agent
// says `ok`, puts real output in the room (task.deliver, room.say), or one of its jobs succeeds; bowing out (a
// floor.release, a task.decline) does not.
import { oneLine } from './bus.mjs';

// the engines' own words: Claude Code ("Claude AI usage limit reached", "You've hit your limit · resets 3pm"), Codex
// ("You've hit your usage limit", "rate_limit_exceeded", "429 Too Many Requests"), Gemini/agy ("RESOURCE_EXHAUSTED", "Quota exceeded")
const LIMIT = /\b(usage limit|rate[ _-]?limit(?:ed)?|hit your (?:usage )?limit|limit reached|quota exceeded|exceeded your (?:current )?quota|resource[_ ]exhausted|too many requests)(?![a-z])/i;
const UNTIL = /\bresets?\s+(?:at\s+|on\s+)?([^.·|\n()]{2,40})/i;

/** A limit error in some engine output -> { detail, until } or null */
export function limitOf(text) {
  const t = String(text || '');
  const m = LIMIT.exec(t);
  if (!m) return null;
  const line = t.split(/\r?\n/).find((l) => LIMIT.test(l)) || m[0];
  const until = UNTIL.exec(t)?.[1]?.trim() || null;
  return { detail: oneLine(line, 160), until };
}

const limits = (ctx) => (ctx.state.limits ||= {});
export const limitedNow = (ctx, id) => limits(ctx)[id] || null;

/** Limited with no model to fall back on: it cannot answer at all, so nothing is played or asked for it. */
export const cannotAnswer = (ctx, id) => !!ctx.state?.limits?.[id] && !(ctx.config.participants || []).find((x) => x.id === id)?.fallback_model;

/** The model a job for this agent runs on: its fallback while it is limited, else its own (B40 auto-switch). */
export function jobModel(ctx, p, model) {
  const l = p && limitedNow(ctx, p.id);
  return l && p.fallback_model ? p.fallback_model : model;
}

export function setLimit(ctx, id, { detail = '', until = null, source = 'session', job = null } = {}) {
  const p = (ctx.config.participants || []).find((x) => x.id === id);
  const prev = limits(ctx)[id];
  const entry = { detail: oneLine(detail, 160) || 'model limit', until: until ? oneLine(until, 40) : null, source, at: new Date().toISOString(), ...(p?.fallback_model ? { fallback_model: p.fallback_model } : {}), ...(job ? { job } : {}) };
  limits(ctx)[id] = entry; ctx.saveState();
  if (prev && prev.detail === entry.detail && prev.until === entry.until) return entry; // already said
  const name = ctx.nameOf(id);
  ctx.bus.emit(id, 'AGENT', `${name}: model limit${entry.until ? ` (resets ${entry.until})` : ''}: ${entry.detail}${entry.fallback_model ? `; its jobs switch to ${entry.fallback_model}` : ''}`,
    { data: { agent: id, event: 'limited', ...entry } });
  ctx.memory?.refresh?.('limit', { now: true });
  return entry;
}

export function clearLimit(ctx, id, why = 'ok') {
  if (!limits(ctx)[id]) return false;
  delete limits(ctx)[id]; ctx.saveState();
  ctx.bus.emit(id, 'AGENT', `${ctx.nameOf(id)} is working again (${why})`, { data: { agent: id, event: 'limit_cleared', why } });
  ctx.memory?.refresh?.('limit', { now: true });
  return true;
}

/** The host's "Right now" lines: one per limited agent, clock times only (byte-stable). */
export function limitLines(ctx, clock) {
  return Object.entries(ctx.state.limits || {}).map(([id, l]) => `- ${ctx.nameOf(id)} hit its model limit (since ${clock(l.at)}${l.until ? `, resets ${l.until}` : ''}): it cannot answer${l.fallback_model ? ` live; its background jobs run on ${l.fallback_model}` : ''}. If ${ctx.names.human} waits on it, tell them in one line and offer someone else.`);
}

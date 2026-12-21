// What `conn-live watch` prints (B169, B171). Every printed line wakes the session that runs the watch under a
// background monitor, a full turn at its whole context. In the 16 Dec quick test Alpha's watch used the director's
// filter: 42 turns in 7 minutes for 5 one-line tasks (18.7M cached tokens, about $11.50 list), and the director's own
// watch took 79 turns ($4.28). So each seat sees only what it acts on:
//   - directorFilter: the default, unchanged (what a director acts on, every agent's lines included)
//   - quietFilter (--quiet): the director's live view, the human and the director's own work only
//   - agentFilter (--as <id>): a named agent's live session, only what concerns that agent
// --all prints everything, whichever seat. The filters are pure and stateless: an event in, true or false out.

import { idOf, human, directorIdOf } from './config.mjs';
import { participantOf } from './floor.mjs';

const ACT = new Set(['STT', 'SAY', 'TOOL', 'TO-DIRECTOR', 'JOB=', 'JOB!', 'ERROR', 'END', 'CHOICE', 'RESEARCH', 'TASK', 'ASK', 'COMMENT', 'ATTACH', 'STALL', 'VISION', 'LEASE', 'FLAG', 'ARCHIVE', 'UI', 'PAUSE', 'VOTE', 'GOAL']); // S18: a pause (B266), a vote round and a goal (B254)
const OPEN = new Set(['queued', 'accepted', 'working']);

/** The director's watch, as it always was. `agent`: a named agent watching with this filter (no PARTIAL lines). */
export function directorFilter({ all = false, agent = false } = {}) {
  return (e) => {
    if (!e?.tag) return false;
    if (e.tag === 'PARTIAL') return !agent; // a long turn's words so far: the director's alone, never an ask
    if (all) return true;
    if (e.tag === 'CHAT') return !!e.data?.to_director || (Array.isArray(e.data?.to) && e.data.to.includes('director'));
    if (e.tag === 'TOOL' && /^(director\.message|comment\.)/.test(e.data?.action || '')) return false; // TO-DIRECTOR / COMMENT carries it
    if (e.tag === 'FLOOR') return e.data?.kind === 'dropped'; // B56: a line of yours that was not said aloud
    if (e.tag === 'VISION') return !e.data?.done; // what an image showed and what the room did with it
    if (e.tag === 'FILE') return !!e.data?.by_agent; // a named agent edited a file (v1.5): the director may build on it
    if (e.tag === 'COMMENT') return e.data?.from_kind !== 'agent' && e.data?.comment?.kind !== 'highlight'; // the human's notes on a doc
    return ACT.has(e.tag);
  };
}

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Does this text name one of these names, as a whole word (any case)? */
export function names(text, list) {
  const t = String(text || '');
  return list.filter(Boolean).some((n) => new RegExp(`(^|[^\\p{L}\\p{N}])${esc(n).replace(/\s+/g, '\\s+')}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(t));
}
const atMention = (text, list) => list.filter(Boolean).some((n) => new RegExp(`(^|[^\\w@])@${esc(n).replace(/\s+/g, '[\\s_-]?')}(?![\\w])`, 'i').test(String(text || '')));

/** The room's bookkeeping repeats on a task, recognised from the line alone: the host's handoff merged into a task
 *  already asked ("already asked"), "tN addressed to <Agent>", "tN waiting: <Agent>'s session is offline". The task
 *  itself is always on another line. ("session is back / here; waiting for it to accept" is kept: after a restart of
 *  the watch it is the only line that says a task is waiting.) */
export const taskBookkeeping = (e) => !!e?.data?.merged || / (addressed to [^:]+|waiting: .+'s session is offline.*)$/.test(String(e?.text || ''));

/** A TASK line that concerns `me`: addressed to me, owned by me, or given out by me, every status (B169 review: no
 *  per-task state and no reliance on `src`, which is the task's owner, not the actor). Only bookkeeping repeats go. */
export const taskConcerns = (e, me) => {
  const t = e?.data?.task;
  if (e?.tag !== 'TASK' || !t?.id || !me) return false;
  if (t.to !== me && t.owner !== me && t.from !== me) return false;
  return !taskBookkeeping(e);
};

/** --quiet: the director's live view (B171). The human's words and acts, its own tasks, what is sent to it, errors,
 *  stalls, the end. Other agents' SAY, TOOL, JOB and FILE lines stay in the full feed, read after the call. */
export function quietFilter({ director = 'director', human = 'human' } = {}) {
  return (e) => {
    if (!e?.tag) return false;
    const d = e.data || {};
    switch (e.tag) {
      case 'STT': case 'PARTIAL': return true;
      case 'TO-DIRECTOR': case 'ERROR': case 'STALL': case 'END': case 'FLAG': case 'PAUSE': return true; // B266: he asked for a moment
      case 'VOTE': return d.status === 'closed'; // B254: a tally landed
      case 'TASK': return taskConcerns(e, director);
      case 'CHAT': return !!d.to_director || (Array.isArray(d.to) && d.to.includes(director));
      case 'COMMENT': return d.from_kind !== 'agent' && d.comment?.kind !== 'highlight';
      case 'ASK': return d.to === director;
      case 'FLOOR': return (d.kind === 'granted' && d.to === director) || (d.kind === 'dropped' && d.who === director); // a queued grant of its own request included
      case 'JOB=': case 'JOB!': return !d.named && (!d.agent || d.agent === director); // the director's own background jobs
      case 'ATTACH': case 'CHOICE': case 'UI': return e.src === human;
      default: return false;
    }
  };
}

/** --as <id>: a named agent's live session (B169). Only what concerns it: every line of a task to it, owned by it or
 *  given out by it (bookkeeping repeats aside), chat to it (sent to it, @mentioned, or the human's chat naming it), the floor given to it, its line dropped,
 *  a question on a doc to it, the human's words naming it (name or alias; never a suspected echo, `unsure`), errors about it, the human's mute or stop,
 *  the end. */
export function agentFilter({ me, participants = [], human = 'human' } = {}) {
  const p = participants.find((x) => x.id === me) || {};
  const called = [p.name || me, ...(Array.isArray(p.aliases) ? p.aliases : [])];
  return (e) => {
    if (!e?.tag) return false;
    const d = e.data || {};
    switch (e.tag) {
      case 'END': case 'PAUSE': return true; // B266: hold until he speaks again
      case 'TASK': return taskConcerns(e, me);
      case 'STT': return e.src === human && !d.unsure && names(typeof d.text === 'string' ? d.text : e.text, called);
      case 'CHAT': {
        if (e.src === me) return false;
        if (Array.isArray(d.to) && d.to.includes(me)) return true;
        if (Array.isArray(d.msg?.to) && d.msg.to.includes(me)) return true;
        const text = d.msg?.text ?? e.text;
        return atMention(text, called) || (e.src === human && names(text, called));
      }
      case 'FLOOR': return (d.kind === 'granted' && d.to === me) || (d.kind === 'dropped' && d.who === me); // its queued floor.request granted included
      case 'ASK': return d.to === me;
      case 'NOTE': return d.to === me; // S23 B309: a private note from the director waits (its words: note.read)
      case 'ERROR': return e.src === me || names(e.text, [...called, me]);
      case 'UI': return e.src === human; // the human muted or unmuted (B50), or said stop: every voice stopped (rare)
      default: return false;
    }
  };
}

/** The filter for a watch: `as` an agent reference (id, name or alias, any case: resolved like the heartbeat's
 *  `--as`), `all`, `quiet`; `config` the room's effective config (config.mjs loadConfig: participant defaults filled). */
export function watchFilter({ as = null, all = false, quiet = false, config = {} } = {}) {
  const cfg = { ...config, participants: Array.isArray(config.participants) ? config.participants : [] };
  const people = cfg.participants;
  const me = as ? resolveAs(cfg, as) : null;
  if (all) return directorFilter({ all: true, agent: !!as });
  if (as) return agentFilter({ me, participants: people, human: human(cfg)?.id || 'human' });
  if (quiet) return quietFilter({ director: directorIdOf(cfg) || 'director', human: human(cfg)?.id || 'human' });
  return directorFilter();
}

/** `--as` to a participant id, as doAction resolves `by` (actions.mjs): a role word or id, else a name or alias. */
export const resolveAs = (config, as) => { try { return idOf(config, as) || participantOf({ config }, as)?.id || String(as); } catch { return String(as); } };

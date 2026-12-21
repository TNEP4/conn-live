// Holding lines (B44, B55; 10 Dec round 4): when an agent owns what the human just asked and nobody has said anything
// for a while, the room says one short line for it in the host's voice and shows the agent's doing state:
// - B44 (10:12:41): the human answered Alpha's scoping question, Alpha went off to build the deck, and nobody said a word
//   until the app's 6 s stall made the host say "Mm-hm."
// - B55 (10:34:54): the human asked Alpha, paused mid-walkthrough, "could you infer it from the codebase?"; 58 s of silence.
// B132 (15 Dec, a planning room: 13 holding lines in 17 minutes, "Conn is repeating itself too much"): the line only
// ever says the agent's own doing note ("Planner is auditing the site, about two minutes."), never a stock line ("is
// looking into it"); none when the agent answers within HOLDING_MS (5 s); at most one per request, and never twice in a
// minute for the same agent (an answer to his own "what's going on?" excepted).
//
// B157 (15 Dec, the Alpha room: "Alpha is presenting the reviewer's feedback." four times, "Alpha is shooting the phone frames.",
// "Alpha is still presenting the reviewer's feedback, about 2 minutes in.", each 5 s after the human spoke to Alpha, who was presenting,
// held the floor, had just spoken or had already accepted the ask): a holding line now answers only his own "what's
// going on?" (B129), or an ask nobody has acknowledged after SILENT_ASK_MS of silence. Never while the agent presents a
// walkthrough (paused too), holds or asks for the floor, or spoke in the JUST_SPOKE_MS before his turn; an ask it
// accepted, a status it set since, or its words since are its acknowledgement. The doing state still shows on its orb.
//
// Who owns the turn: a task to an agent from the human's own words (an addressed turn, a walkthrough question) or a
// floor hand-off made for it, created since the turn; or the agent the human was answering (the last voice heard before
// the turn) setting a busy status since. Never over the human: the human silent for HOLDING_MS first, and the line goes
// out as an acknowledgement (the app drops it unplayed if anyone is speaking by then). Never in quiet mode (the doing
// state still shows). Something said since the turn (an "On it.", an answer, the host's own reply) means nothing to hold.
import { host } from './config.mjs';
import { isQuiet, heardLine, roomPaused } from './floor.mjs';
import { cannotAnswer } from './limits.mjs';

export const HOLDING_MS = 5_000; // B132: silence after the human's turn before the room speaks for the agent
export const OWNER_MS = 12_000; // an owner showing up later than this (a slow hand-off) gets no holding line
export const NOTE_WAIT_MS = 15_000; // B132: the line waits this long for the agent's own doing note, then says nothing
export const HOLDING_GAP_MS = 60_000; // B132: never two holding lines for the same agent within this
export const PROGRESS_MS = 20_000; // a progress answer waits this long for a quiet room, then goes to the chat
export const SILENT_ASK_MS = 20_000; // B157: an ask nobody acknowledged gets a line only after this much silence
export const JUST_SPOKE_MS = 30_000; // B157: an agent heard this soon before his turn needs no line said for it
// S21 B295 (19 Dec 16:48:04 to 16:48:13): the human asked Alpha, an attached live session, for a new deck; Alpha accepted 28 s
// later and its first sign came 9 s in. A task to an attached agent with no accept, line or screen change from it within
// ATTACHED_ACK_MS of his last words gets one short host line ("Alpha's on it."), once per task, never over speech
export const ATTACHED_ACK_MS = 4_000;
// heard from the agent, or something it did itself: an action it called (only actions that change something are logged,
// ACTION). Never a WALK, CANVAS or LAYOUT line alone: the room writes those in the presenter's name when it routes his
// question or plays the tour (S21 review P2)
const SIGNS = new Set(['VOICE', 'CLIP', 'CHAT', 'FILE', 'DRAW', 'PAGE']);
const OPEN = new Set(['queued', 'accepted', 'working']);
const RETRY_MS = 500;
const BUSY = new Set(['reading', 'thinking', 'writing']);
const CODE = /\b(code ?base|code|repo|source)\b/i;
const BUILD = /\b(build|make|create|draft|deck|slides?|mock ?up|prototype|narrate)\b/i;

// B129 (12 Dec, a planning room): Planner waited on a deploy for about 3 minutes while the human asked "What's the update?",
// "can you speak?", "what's going on?": each became a task queued behind the work, and the room said "Planner is looking
// into it." So a question about progress, to an agent already busy before it, is answered from that agent's own doing
// note and its open task: before any task is made (progress(), called by the routing), so nothing queues behind the
// work and no model round trip; a turn with a progress question in it is still answered the same way by check().
const WHAT = "what(?:'s|s| is| was)";
const PROGRESS = [
  // (B131, 15 Dec 08:16:14: "Can you please tell me what's the actual status?")
  `${WHAT} (?:going on|happening|up|the (?:(?:actual|current|real|overall|latest) )?(?:update|updates|status|news|progress|process|latest|eta|state of (?:it|play|things)))`,
  '(?:any|an) (?:update|updates|news|progress)', 'status update',
  "(?:is|are|was) (?:it|you|they|he|she|that|this|the \\w+) (?:done|finished|ready|live|up|deployed|built)(?: yet)?",
  "how(?:'s| is| are) (?:it|that|this|things|you|the \\w+) (?:going|coming(?: along)?|doing)", 'how far along',
  "where (?:are|is) (?:we|it|you|things|that|this) (?:on|with|at)", "are you still (?:there|working|on it|looking|busy|deploying|building|at it)",
  'how (?:much )?longer', 'how long (?:will it|until|till|left)',
];
export const STATUS_ASK = new RegExp(`\\b(?:${PROGRESS.join('|')})\\b`, 'i');
const plain = (t) => String(t || '').replace(/[\u2018\u2019\u02BC`]/g, "'").replace(/\s+/g, ' ').trim();
export const asksProgress = (text) => STATUS_ASK.test(plain(text));
const NOISE = /^(?:(?:ok(?:ay)?|so|and|but|hey|hi|hello|yeah|yes|right|well|um+|uh+|please|now|then|guys|there)\b[\s,.!?]*)+/i;
/** Every sentence of the turn is a progress question, or a greeting, a name or a word or two: nothing else is asked.
 *  `names`: the participants' names, dropped first ("Hey, Planner."). */
export function progressOnly(text, names = []) {
  const sentences = plain(text).split(/(?<=[.!?])\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x));
  if (!sentences.some((x) => asksProgress(x))) return false;
  const esc = (n) => String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return sentences.every((x) => {
    if (asksProgress(x)) return true;
    let r = x; for (const n of names.filter(Boolean)) r = r.replace(new RegExp(`\\b${esc(n)}\\b`, 'ig'), ' ');
    r = r.replace(NOISE, '').replace(/[^\p{L}\p{N}' ]+/gu, ' ').trim();
    return r.split(/\s+/).filter(Boolean).length <= 2 && !/\?\s*$/.test(x);
  });
}
const ago = (ms) => { const m = Math.round(ms / 60_000); return ms < 45_000 ? 'under a minute in' : m <= 1 ? 'about a minute in' : `about ${m} minutes in`; };
const short = (t, n = 10) => { const w = String(t || '').replace(/\s+/g, ' ').trim().split(' '); return w.length > n ? `${w.slice(0, n).join(' ')}...` : w.join(' '); };
/** What a busy agent is doing, as one spoken line: its own doing note, else its open task's title. */
export function statusLine(name, { note = '', title = '', since = null, now = Date.now() } = {}) {
  const n = spokenNote(note);
  const doing = n ? (/^\w+ing\b/i.test(n) ? n : `on ${n}`) : title ? `on ${short(title)}` : 'on your last ask';
  return { text: `${name} is still ${doing}${since != null ? `, ${ago(now - since)}` : ''}.`, state: 'writing', note: n || (title ? short(title, 6) : 'working') };
}

// B132: a note that says nothing about the work is no doing note (the room's own "looking into it" above all)
const GENERIC = /^(?:looking into it|on it|working(?: on it)?|thinking|busy|checking|reading|writing|building it|checking the code|one (?:sec|second|moment))$/i;
const NUM = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
/** A doing note as it is said: "auditing the site for gaps, ~2 min" -> "auditing the site for gaps, about two minutes" */
export function spokenNote(note) {
  return String(note || '').replace(/\s+/g, ' ').trim()
    .replace(/[,;]?\s*\(?\s*~\s*(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)\b\.?\s*\)?/gi, (_, d, u) => {
      const k = Number(d); const unit = /^h/i.test(u) ? 'hour' : /^s/i.test(u) ? 'second' : 'minute';
      return k === 1 ? `, about ${unit === 'hour' ? 'an' : 'a'} ${unit}` : `, about ${NUM[k] || k} ${unit}s`;
    })
    .replace(/^[,;\s]+/, '').replace(/[.!,;\s]+$/, '');
}
/** B132: the holding line, from the agent's own doing note only ("Planner is auditing the site, about two minutes.");
 *  null when there is none worth saying (no note, or a stock one): then the room says nothing. */
export function doingLine(name, note) {
  const n = spokenNote(note);
  if (!n || GENERIC.test(n)) return null;
  return { text: `${name} is ${/^\w+ing\b/i.test(n) ? n : `on ${n}`}.`, note: n };
}
/** The doing state the room shows on the agent's orb while it owns the turn (no words are said for it). */
export function holdingState(text = '', state = null) {
  if (CODE.test(text)) return { state: 'reading', note: 'checking the code' };
  if (state === 'writing' || BUILD.test(text)) return { state: 'writing', note: 'building it' };
  return { state: 'thinking', note: 'looking into it' };
}

export function createHolding(ctx, { say }) {
  let turn = null;
  const done = new Set();
  const ms = () => ctx.holdingMs ?? HOLDING_MS;
  const at = (e) => Date.parse(e.ts) || 0;
  // B124 (12 Dec 15:45:53): "Planner is looking into it." right after Planner's own line, issued before his last words and
  // played after them: a line heard since the turn (its clip started or played) counts as said, whenever it was issued
  const spoken = (e) => e.tag === 'VOICE' || e.tag === 'SAY' || (e.tag === 'CLIP' && (e.data?.status === 'started' || e.data?.status === 'played'));
  // the statuses this file set, by agent: the room said it, so the room takes it back when the agent's work ends or it
  // answers (11 Dec: Neon's orb kept thinking for minutes after its answer). A status the agent set itself is its own.
  const given = new Map();
  ctx.bus.onEmit?.((e) => {
    if (!given.size) return;
    const id = e.tag === 'JOB=' || e.tag === 'JOB!' ? e.data?.agent : (e.tag === 'VOICE' && !e.data?.ack) || e.tag === 'CHAT' ? e.src : null;
    if (!id || !given.has(id)) return;
    const mine = statusOf(id)?.at === given.get(id);
    given.delete(id);
    if (mine) try { ctx.memory?.setDirector?.({ state: 'idle', via: 'room' }, id); } catch { /* best effort */ }
  });
  const statusOf = (id) => { const m = ctx.memory?.info?.(); return id === ctx.directorId ? m?.director : m?.statuses?.[id]; };
  // B132: the agent's own busy note (never one the room set for it), the only words a holding line may say
  const ownNote = (id) => { const s = statusOf(id); return s && s.via !== 'holding' && BUSY.has(s.state) ? s.note || '' : ''; };
  const lastSaid = new Map(); // agent id -> when the room last said a holding line for it

  /** A finished human turn (spoken, not a walkthrough control). */
  function onTurn(text) {
    if (turn) { clearTimeout(turn.timer); clearTimeout(turn.ackTimer); turn.ackOver = true; }
    const recent = ctx.bus.recent || [];
    // the agent the human was answering: the last voice heard before this turn
    const lastVoice = [...recent].reverse().find(spoken);
    turn = { text: String(text || ''), at: Date.now(), answering: lastVoice?.src || null };
    arm(turn, ms());
    const t = turn; t.ackTimer = setTimeout(() => attachedAck(t), ctx.attachedAckMs ?? ATTACHED_ACK_MS); t.ackTimer.unref?.();
  }

  /** S21 B295: the task this turn made for an attached agent, still waiting on it with no sign from it: one short line. */
  const acked = new Set();
  function attachedAck(t, tries = 0) {
    // (S21 review P2) its own lifecycle: a newer turn or stop() ends it, never the doing-note line's settle (B157)
    if (t.ackOver || !ctx.live?.() || ctx.floorClosed) return;
    const o = owner(t);
    if (!o || !o.key || o.key.startsWith('status:') || acked.has(o.key)) return;
    const task = (ctx.tasks?.list?.({}) || []).find((x) => x.id === o.key);
    const p = (ctx.config.participants || []).find((x) => x.id === o.id);
    if (!task || !p || o.id === ctx.directorId || !(p.attached === true || ctx.tasks?.attached?.(o.id)) || String(task.owner || '').startsWith('job:')) return;
    if (cannotAnswer(ctx, o.id)) return; // at its model limit: the host says so instead (B40)
    const name = ctx.nameOf?.(o.id) || o.id;
    const quiet = (why) => { acked.add(o.key); ctx.bus.emit('system', 'HOLDING', `${name} owns ${o.key}: ${why}, so no "on it" line (B295)`, { data: { to: o.id, key: o.key, silent: true, attached: true, why } }); };
    // its own sign since his words: it accepted the task (never the room's auto-accept), said or posted something, called
    // an action, or set a status of its own
    if (task.status !== 'queued' && !task.auto) return;
    const signed = (e) => e.src === o.id && at(e) >= t.at && !e.data?.ack && (SIGNS.has(e.tag) || (e.tag === 'ACTION' && e.data?.ok !== false));
    if ((ctx.bus.recent || []).some(signed)) return;
    const st = statusOf(o.id);
    if (st && st.via !== 'holding' && st.via !== 'room' && Date.parse(st.at) >= t.at) return;
    // (S21 review P2) its session is not known to be here (still being checked, or not seen): no promise it is on it
    if (task.checking || task.offline || (ctx.tasks?.sessionLive && !ctx.tasks.sessionLive(o.id))) return quiet('its session is not known to be here');
    // something is heard (a line playing, the host answering, his own voice): this is no silence; wait a little, then let go
    const now = Date.now();
    const talking = ctx.humanTalkingAt && now - ctx.humanTalkingAt < 15_000;
    const busy = ctx.rtState?.speaking || ctx.rtState?.responding || ctx.sayChains?.size || (ctx.floor?.clips?.size && ctx.floor.to !== o.id) || [...(ctx.liveClips?.values?.() || [])].some((c) => c.started);
    if (talking || busy) {
      if (tries < 8) { t.ackTimer = setTimeout(() => attachedAck(t, tries + 1), RETRY_MS); t.ackTimer.unref?.(); return; }
      return quiet('the room was not quiet');
    }
    if (isQuiet(ctx)) return quiet('quiet mode');
    if (roomPaused(ctx)) return quiet(`${ctx.names?.human || 'the human'} paused the room`); // (S21 review P2: B266's pause)
    // (S21 review P2) B132's gap: never two holding lines for one agent within a minute
    const gap = ctx.holdingGapMs ?? HOLDING_GAP_MS;
    if (now - (lastSaid.get(o.id) ?? -Infinity) < gap) return quiet(`a holding line for it was said ${Math.round((now - lastSaid.get(o.id)) / 1000)} s ago`);
    acked.add(o.key); if (acked.size > 500) acked.delete(acked.values().next().value);
    const text = `${name}'s on it.`;
    lastSaid.set(o.id, now);
    ctx.bus.emit('system', 'HOLDING', `${name} owns ${o.key} and nothing came from it for ${Math.round((now - t.at) / 100) / 10} s: "${text}" (B295)`, { data: { to: o.id, key: o.key, text, attached: true } });
    Promise.resolve().then(() => say(host(ctx.config).id, text)).catch((e) => ctx.bus.emit('system', 'ERROR', `holding line: ${e.message}`));
  }
  function arm(t, wait) { t.timer = setTimeout(() => check(t), wait); t.timer.unref?.(); }

  function owner(t) {
    const agent = (id) => (ctx.config.participants || []).find((p) => p.id === id && p.kind === 'agent');
    const task = (ctx.tasks?.list?.({ open: true }) || []).filter((x) => agent(x.to) && !x.private && !x.bench && !x.offline && Date.parse(x.said_at || x.created) >= t.at - 1_000
      && (x.from === ctx.humanId || x.floor)).at(-1);
    if (task) return { id: task.to, key: task.id };
    const s = t.answering && agent(t.answering) ? statusOf(t.answering) : null;
    if (s && BUSY.has(s.state) && Date.parse(s.at) >= t.at) return { id: t.answering, key: `status:${t.answering}:${s.at}`, state: s.state };
    return null;
  }

  /** The agent was already at work before `at`: an open task from earlier, or its own busy status (the room's memory,
   *  the authority: a status the room set for it, via holding, is not its word). How long: from the task's start, else
   *  from when it set the status. -> { note, title, since } or null */
  function busyBefore(id, at, skip = null) {
    const earlier = (ctx.tasks?.list?.({ open: true }) || []).filter((x) => x.to === id && x.id !== skip && !x.private && ['accepted', 'working'].includes(x.status)
      && Date.parse(x.created) < at - 1_000).sort((a, b) => Date.parse(a.created) - Date.parse(b.created))[0];
    const st = statusOf(id);
    const doing = st && st.via !== 'holding' && BUSY.has(st.state) && Date.parse(st.at) < at ? st : null;
    if (!earlier && !doing) return null;
    return { note: doing?.note || '', title: earlier?.title || '', since: earlier ? Date.parse(earlier.created) : Date.parse(doing.at), now: Date.now() };
  }

  /** B129: a turn that only asks how an agent's work is going, while it is at work: the room answers it from the
   *  agent's status (the holding line, once he is quiet) and the caller makes no task of it. true: answered here. */
  function progress(text, to) {
    const p = (ctx.config.participants || []).find((x) => x.id === to && x.kind === 'agent');
    if (!p || p.paused || !ctx.live?.() || cannotAnswer(ctx, to)) return false;
    const names = (ctx.config.participants || []).flatMap((x) => [x.name, ...(x.aliases || [])]);
    if (!progressOnly(text, names)) return false;
    const prior = busyBefore(to, Date.now());
    if (!prior) return false;
    if (turn) { clearTimeout(turn.timer); clearTimeout(turn.ackTimer); turn.ackOver = true; }
    turn = { text: String(text || ''), at: Date.now(), answering: null, progress: { id: to, prior } };
    ctx.bus.emit('system', 'HOLDING', `${ctx.nameOf?.(to) || to} is at work: the room answers from its status, no task`, { data: { to, progress: true } });
    arm(turn, ms());
    return true;
  }

  // the doing state shows whether or not a line is said, once per turn (the agent's own status, newer or still busy, wins)
  function showState(t, o, name, prior) {
    if (t.shown) return;
    t.shown = true;
    const look = prior ? statusLine(name, prior) : holdingState(t.text, o.state);
    const s = statusOf(o.id);
    if (!(s && BUSY.has(s.state) && (Date.parse(s.at) >= t.at || given.get(o.id) !== s.at))) {
      try { ctx.memory?.setDirector?.({ state: look.state, note: look.note, via: 'holding' }, o.id); given.set(o.id, statusOf(o.id)?.at); } catch { /* status is best effort */ }
    }
  }
  const QUIET_WHY = { presenting: 'it is presenting a walkthrough, so no holding line', floor: 'it holds or asked for the floor, so no holding line',
    just_spoke: 'it was heard just before the turn, so no holding line', acknowledged: 'it acknowledged the ask, so no holding line' };

  /** B157: why the room says nothing for the agent that owns a turn (not a progress answer): it presents, holds or asks
   *  for the floor, was just heard, or acknowledged the ask. null: nobody has answered him. */
  function quietReason(o, t) {
    const w = ctx.walk?.state?.();
    if (w && w.by === o.id && w.status !== 'done' && w.status !== 'stopped') return 'presenting';
    if (ctx.floor?.to === o.id || (ctx.floorRequests || []).some((r) => r.who === o.id)) return 'floor';
    const justMs = ctx.justSpokeMs ?? JUST_SPOKE_MS;
    const heard = heardLine(ctx); // (review: a line issued and then dropped unheard is not "just spoken")
    if ((ctx.bus.recent || []).some((e) => e.src === o.id && heard(e) && at(e) < t.at && t.at - at(e) <= justMs)) return 'just_spoke';
    if (o.key.startsWith('status:')) return 'acknowledged'; // its own busy status, set since: on its orb
    const task = (ctx.tasks?.list?.({}) || []).find((x) => x.id === o.key);
    // taken by the agent itself: accepted or working, never the room's auto-accept or a job it started (review)
    if (task && (!OPEN.has(task.status) || (task.status !== 'queued' && !task.auto && !String(task.owner || '').startsWith('job:')))) return 'acknowledged';
    const s = statusOf(o.id);
    if (s && s.via !== 'holding' && s.via !== 'room' && Date.parse(s.at) >= t.at) return 'acknowledged';
    return null;
  }

  function check(t) {
    if (turn !== t || !ctx.live?.() || ctx.floorClosed) return;
    const now = Date.now();
    // something was said: nothing to hold (a progress answer only gives way to the agent's own words)
    if ((ctx.bus.recent || []).some((e) => spoken(e) && at(e) >= t.at && (!t.progress || (e.src === t.progress.id && !e.data?.ack)))) return;
    const o = t.progress ? { id: t.progress.id, key: `progress:${t.progress.id}:${t.at}` } : owner(t);
    const silentMs = ctx.holdingSilentMs ?? SILENT_ASK_MS;
    const name = o ? ctx.nameOf?.(o.id) || o.id : null;
    const settle = (why, data = {}) => {
      done.add(o.key); if (done.size > 500) done.delete(done.values().next().value);
      turn = null;
      if (why) ctx.bus.emit('system', 'HOLDING', `${name} owns the turn: ${why}`, { data: { to: o.id, key: o.key, silent: true, ...data } });
    };
    if (o && !t.progress && !done.has(o.key)) {
      if (cannotAnswer(ctx, o.id)) return; // at its model limit: no line, no busy status either (B40; review)
      showState(t, o, name, null);
      // B157: it presents, holds the floor, was just heard or acknowledged the ask: the room says nothing for it
      const quiet = quietReason(o, t);
      if (quiet) return settle(QUIET_WHY[quiet], { why: quiet });
      // his own "how is it going?" in a turn that asks more is answered as he is quiet; any other ask waits for the long silence
      if (!asksProgress(t.text) && now - t.at < silentMs) return arm(t, RETRY_MS);
    }
    const talking = (ctx.humanTalkingAt && now - ctx.humanTalkingAt < 15_000) || (ctx.turns?.speechStoppedAt && now - ctx.turns.speechStoppedAt < ms() && ctx.turns.speechStoppedAt > t.at);
    const busy = ctx.rtState?.speaking || ctx.rtState?.responding || ctx.sayChains?.size || ctx.floor?.clips?.size || ctx.floor?.pending;
    if (!o || talking || busy) {
      if (now - t.at < (t.progress ? PROGRESS_MS : o ? silentMs + OWNER_MS : OWNER_MS)) return arm(t, RETRY_MS);
      // he asked and no task was made: an answer the room could not say goes to the chat, never nowhere
      if (t.progress && o && turn === t) { turn = null; const line = statusLine(ctx.nameOf?.(o.id) || o.id, { ...busyBefore(o.id, t.at) || t.progress.prior, now }); ctx.chatPost?.({ who: 'system', via: 'chat', text: line.text }); }
      return;
    }
    if (done.has(o.key) || cannotAnswer(ctx, o.id)) return; // at its model limit: the host says so instead (B40)
    // a turn that also asks how it is going: its status, from its own doing note (B132: never a task's title in its place;
    // that is kept only for a turn that asks nothing else, which gets no task and so no other answer)
    const before = t.progress ? busyBefore(o.id, t.at) || t.progress.prior : asksProgress(t.text) ? busyBefore(o.id, t.at, o.key) : null;
    const prior = before && (t.progress || doingLine(name, before.note)) ? before : null; // a stock note is no note (B132 review)
    showState(t, o, name, prior);
    // B132: the agent's own doing note, or nothing. It may set one a little later: the room waits for it, then lets go
    const line = prior ? statusLine(name, prior) : doingLine(name, ownNote(o.id));
    if (!line) {
      if (now - t.at < (ctx.holdingNoteMs ?? NOTE_WAIT_MS)) return arm(t, RETRY_MS);
      return settle('no doing note of its own, so no holding line', { why: 'no_note' });
    }
    const gap = ctx.holdingGapMs ?? HOLDING_GAP_MS;
    if (!t.progress && now - (lastSaid.get(o.id) ?? -Infinity) < gap) return settle(`a holding line for it was said ${Math.round((now - lastSaid.get(o.id)) / 1000)} s ago, so none now`, { why: 'gap' });
    settle(null);
    if (isQuiet(ctx)) { ctx.bus.emit('system', 'HOLDING', `${name} owns the turn; quiet mode, so no holding line`, { data: { to: o.id, key: o.key, quiet: true } }); return; }
    lastSaid.set(o.id, now);
    ctx.bus.emit('system', 'HOLDING', `${name} owns the turn and nothing was said for ${Math.round((now - t.at) / 100) / 10} s: "${line.text}"`, { data: { to: o.id, key: o.key, text: line.text, ...(prior ? { from_status: true } : {}) } });
    Promise.resolve().then(() => say(host(ctx.config).id, line.text)).catch((e) => ctx.bus.emit('system', 'ERROR', `holding line: ${e.message}`));
  }

  return { onTurn, progress, stop: () => { if (turn) { clearTimeout(turn.timer); clearTimeout(turn.ackTimer); turn.ackOver = true; } turn = null; } };
}

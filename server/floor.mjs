import { host, member } from './config.mjs';
import { cannotAnswer } from './limits.mjs';
import { growing } from './clips.mjs';
import { stripTags } from './speech.mjs';
import { oneLine } from './bus.mjs';
import { HELD_RECHECK_MS, recheckHeld, newerHostAsk } from './held-lines.mjs';
import { roomOnWords, presenterAlone, heardFloor } from './room-mode.mjs';

// The floor (contract v1.4): one speaker at a time, and a voice that can stay quiet.
//
// The 8 Dec deck room is why. Three Globex lines queued behind the voice and played back to back for 30 s, while the
// voice kept answering and nothing could hand the floor to the director. The test feedback afterwards: the voice struggles
// to stay quiet, and the speakers bid against each other.
//
// - A talking stick. At most one agent holds it. An agent asks for it (floor.request, or a room.say while the floor is
//   busy, which becomes a request carrying that line). An agent the human just named gets it first; the director comes
//   before the others. A line (room.say) from an agent that holds nothing gets a short "auto" stick, which is
//   given back when that line has played. The human always takes the stick back by speaking: barge-in cuts a clip,
//   and naming the voice returns the floor to it.
// - The realtime voice is gated while an agent holds the stick, while a request is pending, and in quiet mode unless
//   it is permitted. Permission comes from being named by the human or from a delivery the human asked for. The app
//   obeys the gate it is pushed. The server also checks every response.created the voice reports: one that starts
//   while gated is preempted, counted, and the app is told to cancel it.
// - FLOOR events (requested, granted, released, preempted) carry counters (state.counters.floor), so overlaps become
//   a number to watch fall.

export const ADDRESSED_MS = 60_000; // an agent the human named may speak aloud this long
export const REQUEST_STALE_MS = 30_000; // a request still waiting after this is dropped; its line goes to the chat
export const GRANT_GRACE_MS = 1_200; // after the human stops talking, before the stick moves (their turn may go on)
export const PERMIT_MS = 30_000; // a quiet voice, once permitted, may answer (with its tool continuations) this long
export const AUTO_HOLD_MS = 45_000; // a one-line stick whose clip never reports a fate is given back after this
export const HOLD_IDLE_MS = 120_000; // a held stick (floor.request, hand_floor) with no line for this long goes back
// B7 (10 Dec): the floor handed to a director that was building, not following the room, sat silent for 2 min. A floor
// someone else handed over must start: no line (and no answer being prepared for it) after this, and it goes back.
export const FIRST_LINE_MS = 10_000;
// B207 (17 Dec, Test 3, 08:51:21 to 08:51:34): the director, handed the floor, spoke 13 s later, after it came back
// unused at 10 s. A director composes its line by hand (and runs a CLI): its window is 15 s; agents keep 10 s
export const DIRECTOR_FIRST_LINE_MS = 15_000;
export const firstLineMs = (ctx, who) => ctx.firstLineMs ?? (who && who === ctx.directorId ? DIRECTOR_FIRST_LINE_MS : FIRST_LINE_MS);
// B154 (15 Dec 15:07:41 to 15:09:53): the room handed Alpha the floor for a turn; Alpha accepted its task 23 s later,
// built for two minutes and held the floor all along, while the director's answers waited mute behind it. A floor
// handed over that its holder does not use (no line, no floor.request, no walkthrough of its own) within this long goes
// back quietly, if its answer is being prepared: that answer asks for the floor when it is ready, like any line. Not
// being prepared, B7's deadline (FIRST_LINE_MS) still says it is not answering.
export const UNUSED_FLOOR_MS = 8_000;

// B88 (11 Dec): Neon's answer waited for the floor while the human turned to Alpha; when Neon got the floor, "the human spoke"
// ended it unheard. An answer the human asked for is owed: what he says to someone else meanwhile neither drops it nor stops
// it. It lets the reply to his newer words go first, then plays at the next free moment. Only he ends it: he says so
// (cancelled), or it has waited OWED_WAIT_MS; then it goes to the chat with the reason.
export const OWED_MS = 10 * 60_000; // an ask older than this is no longer waited for
export const OWED_WAIT_MS = 5 * 60_000; // an owed answer waits this long for a free moment
export const YIELD_MS = 3_000; // after his newer words: whoever answers those starts first
export const HEARD_MS = 1_500; // a line cut sooner than this was not heard

const esc = (n) => String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
const word = (n) => new RegExp(`(^|[^\\p{L}\\p{N}])@?${esc(n)}(?![\\p{L}\\p{N}])`, 'iu');
const hostOf = (ctx) => host(ctx.config);
const requests = (ctx) => (ctx.floorRequests ??= []);
export const isQuiet = (ctx) => { if (ctx.quiet === undefined) ctx.quiet = ctx.state?.quiet ? { since: 0, by: null } : null; return !!ctx.quiet; };

/* ------------------------------------------------------------------ who was addressed */

/** Note every agent the human's words name (whole words, name or alias); returns their ids. */
export function noteAddressed(ctx, text, at = Date.now()) {
  const hit = agentsNamed(ctx, text);
  for (const id of hit) markAddressed(ctx, id, at);
  return hit;
}
/** The agents a line names (whole words, name or alias), in roster order; nothing is marked. */
export function agentsNamed(ctx, text) {
  if (!text) return [];
  return (ctx.config.participants || []).filter((p) => p.kind === 'agent' && [p.name, ...(p.aliases || [])].filter(Boolean).some((n) => word(n).test(text))).map((p) => p.id);
}
export function markAddressed(ctx, id, at = Date.now()) { if (id) (ctx.addressedAt ??= new Map()).set(id, at); }
// (or it still owes him an answer he asked for, however long that took: B88)
// (B126: or it presents a tour that is paused or waits for him: its lines are the tour's, however long ago he named it)
export const addressedRecently = (ctx, id, now = Date.now()) => ctx.floor?.to === id || owes(ctx, id, now) || now - (ctx.addressedAt?.get(id) || 0) <= ADDRESSED_MS || presenterPaused(ctx, id);
/** The agent presents a tour that is paused, or waits for him between steps */
export const presenterPaused = (ctx, who) => { const w = ctx.walk?.state?.(); return !!w && w.by === who && (w.status === 'paused' || w.status === 'waiting'); };

/* ------------------------------------------------------------------ B273: tours, recording mode and the panel */

/** The walkthrough running now (not done, not stopped), or null */
export const tourOf = (ctx) => { const w = ctx.walk?.state?.(); return w && w.status !== 'done' && w.status !== 'stopped' ? w : null; };

/** The human asked `who` for something it has not said yet: an answer he waits for, or his latest turn named it */
export const humanAsked = (ctx, who, now = Date.now()) => owes(ctx, who, now) || (!!ctx.namedTurn && now - ctx.namedTurn.at < ADDRESSED_MS && ctx.namedTurn.ids.includes(who));
/** B273, B286: the presenter alone (floor presentation, or recording on): a line from `who` waits for the end of the
 *  presentation. Every agent but the presenter (the director too), unless the human asked it (he cut in and pulled it
 *  in: it answers, then the presenter goes on); nothing is held when no walkthrough runs. */
export function heldByRecording(ctx, who, now = Date.now()) {
  if (!presenterAlone(ctx)) return false;
  const w = tourOf(ctx);
  if (!w || w.by === who) return false;
  const p = (ctx.config.participants || []).find((x) => x.id === who);
  return !!p && p.kind === 'agent' && !humanAsked(ctx, who, now);
}
// B273 (17 Dec, Test 7, 18:12:29 to 18:12:59): Neon's point, asked for during Alpha's tour, waited 30 s for the floor and
// was withdrawn ("not said aloud: the floor stayed busy"), though the tour ended 24 s later. A request made while another
// agent's walkthrough runs waits for that tour's next free moment (a panel seam, a pause for the human, its end), however
// long that is, up to TOUR_WAIT_MAX_MS; its 30 s start counting only once no tour holds it.
export const TOUR_WAIT_MAX_MS = 20 * 60_000;
export const waitsForTour = (ctx, who) => { const w = tourOf(ctx); return !!w && w.by !== who; };

/** A participant by id, name or alias (case ignored): what the voice says ("Claude") is rarely the id. */
export function participantOf(ctx, ref) {
  const r = String(ref || '').trim().toLowerCase();
  if (!r) return null;
  const all = ctx.config.participants || [];
  return all.find((p) => p.id.toLowerCase() === r) || all.find((p) => String(p.name || '').toLowerCase() === r) || all.find((p) => (p.aliases || []).some((a) => String(a).toLowerCase() === r)) || null;
}
/** May hold the floor aloud: the director, or an agent that has its own voice. */
export const canHoldFloor = (ctx, p) => !!p && p.kind === 'agent' && (p.id === ctx.directorId || !!p.voice);

/** The human's words name the host voice (name or alias, whole word). */
export function namesHost(ctx, text) {
  const h = hostOf(ctx);
  return !!h && !!text && [h.name, ...(h.aliases || [])].filter(Boolean).some((n) => word(n).test(text));
}

// B89 (11 Dec): "I think it worked because Con listened quietly" ended quiet mode, and "the Con live agent is still
// listening" turned it on: he was talking ABOUT the host. It is spoken TO when its name is a call: it opens a sentence
// (after "okay, so") before a comma or a request, closes one after a comma, stands between commas, or follows "hey",
// "thanks"; or when he asks for it ("let Conn answer", "back to Conn").
const LEAD = '(?:(?:ok(?:ay)?|hey|hi|hello|so|and|but|yes|yeah|yep|no|well|right|alright|all right|now|then|please|sorry|wait|thanks|thank you|good|great|perfect|cool|nice|also|actually|um+|uh+|oh)[\\s,]+)*';
const REQUEST = "(?:(?:can|could|would|will|should|do|did|are|were|have) (?:you|we|i|the|they|someone)\\b|(?:please|you|your|what|why|how|when|where|who|which|let'?s|let me|tell|give|show|open|close|stop|stay|keep|be quiet|go|say|speak|talk|start|shush|hush|help|don'?t|ask|put|move|take|read|never mind)\\b)";
export function callsHost(ctx, text) {
  const h = hostOf(ctx);
  const names = h ? [h.name, ...(h.aliases || [])].filter(Boolean).map(esc).join('|') : '';
  if (!names || !namesHost(ctx, text)) return false;
  const n = `@?(?:${names})`; const others = (ctx.config.participants || []).filter((p) => p.id !== h.id).map((p) => esc(p.name)).join('|') || '(?!)';
  const re = (s) => new RegExp(s, 'iu');
  return String(text).split(/(?<=[.!?])\s+/).some((s) => (re(`^\\W*${LEAD}${n}\\s*(?:[.!?;:]|$|,(?!\\s*(?:and\\s+)?(?:${others})\\b)|${REQUEST})`).test(s)
    || re(`,\\s*${n}\\s*(?:,|[.!?]*$)`).test(s) && !re(`(?:${others})\\s*,\\s*(?:and\\s+)?${n}`).test(s)
    || re(`\\b(?:hey|hi|hello|ok|okay|thanks|thank you|please|sorry|quiet|shush|hush)\\s+${n}\\s*(?:[,.!?]|$)`).test(s)
    || re(`^\\W*(?:can|could|would|will|do|are|what|why|how|where|when|who)\\b.*(?<!\\b(?:to|with|about|from|by|for|of|than|and|like|is|was|call(?:ed)?))\\s+${n}\\s*[?!.]*$`).test(s)
    || re(`(?:\\b(?:ask|let|want|hear from|over to|back to|bring back|your turn)\\s+${n}\\b|@(?:${names})\\b)`).test(s)));
}

/* ------------------------------------------------------------------ answers the human is waiting for (B88) */

// Each ask is one debt, by its task's id (or a name of its own): hearing, retrying or calling off one answer never touches
// another one of the same agent's (review of round 5, part 2: 1, 4, 5). `line`: the clip saying it now, or 'waiting'.
let debts = 0;
export function oweAnswer(ctx, who, ask = '', id = null) {
  if (!who) return null;
  const key = id || `${who}#${++debts}`;
  (ctx.owed ??= new Map()).set(key, { id: key, who, at: Date.now(), ask: String(ask || ''), again: 0, line: null });
  return key;
}
const clockOf = (ctx, now) => (ctx.heldAt ? Math.min(now, ctx.heldAt) : now); // the room's hold stops it
export const owed = (ctx, id, at = Date.now()) => { const now = clockOf(ctx, at); const o = id ? ctx.owed?.get(id) : null; return o && now - o.at < OWED_MS ? o : null; };
const owedBy = (ctx, who, now = Date.now()) => [...(ctx.owed?.values() || [])].filter((o) => o.who === who && clockOf(ctx, now) - o.at < OWED_MS);
export const owes = (ctx, who, now = Date.now()) => owedBy(ctx, who, now).length > 0;
/** He heard it (or it is not coming any more): this one is settled. */
export const answerHeard = (ctx, id) => (id && ctx.owed?.delete(id)) || false;
/** Which of its answers a line is, when its speaker did not say: the oldest one nobody is saying yet (a line that replaces
 *  the one before answers the same). */
export const nextAnswer = (ctx, who, { replace = false } = {}) => (replace && owedBy(ctx, who).findLast((o) => o.line)?.id) || owedBy(ctx, who).find((o) => !o.line)?.id || null;

const LEAVE_IT = /\b(never ?mind|forget (?:it|that|about)|skip (?:it|that|this|him|her)|leave it|no need|(?:don'?t|do not) (?:need|want|bother)|stop|shush|hush|be quiet|stay quiet|enough|drop (?:it|that)|cancel (?:it|that|this)|(?:already|just) (?:saw|read|know|got|heard) (?:it|that|this))\b/i;
const HUSH = /^(?:stop|shush|hush|be quiet|stay quiet|enough)$/i; // about the voice, not about the work
// what may stand around it and say nothing more
const OPENERS = /^(?:(?:ok(?:ay)?|yes|yeah|no|well|right|alright|all right|hey|so|and|but|oh|actually|sorry|wait|thanks|thank you|please|you know what|i|we|that'?s|it'?s)[\s,.!]+)*/i;
const TRAILERS = new Set("it that this them one a an the your my answer reply question ask please thanks thank you now then anymore any more for me i we just ok okay sorry all talking speaking working on need want about to more do don't either right there really actually".split(' '));
const BREAK = /[,;:.!?]|\s(?:and|but|just|instead|rather|actually)\s/i; // what comes after it is something else he says
const NAMES_IT = /^(?:the|that|this|those|these|your|my|our|his|her|their|about|for|with|on|of|to|what|why|how|when|where|who|which|any|all|\p{L}+ing)$/iu;
const ANY_WORK = new Set('question questions answer answers request task job search lookup research thing things stuff bit part'.split(' '));
const KEEP_ON = /\b(?:keep|carry on|go on|continue)\b(?: (?:working|going))?(?: (?:on|with))?(?: (?:the|that|your))?(?: other(?: (?:one|thing|question))?s?)?/gi; // "keep working on the other one": nothing new
/** Does this turn call something off? null, or { words, only, about, loose }. Said at its start. about: what it names ("never
 *  mind the pricing question" -> pricing). only: it says nothing else, so it is no ask of its own ("never mind, check the
 *  price" is both, "don't stop until you find it" is neither). loose: words that also give orders ("cancel that
 *  subscription"): with something named, they call off only what they match. */
export function callOff(ctx, text) {
  let t = String(text || '').replace(/[’]/g, "'");
  for (const p of ctx.config.participants || []) if (p.kind !== 'human') for (const n of [p.name, ...(p.aliases || [])].filter(Boolean)) t = t.replace(new RegExp(`(^|[^\\p{L}\\p{N}])@?${esc(n)}(?![\\p{L}\\p{N}])`, 'giu'), '$1');
  t = t.replace(/^[\s,.!:;-]+/, '').replace(OPENERS, '').replace(/^[\s,.!:;-]+/, '');
  const m = t.match(LEAVE_IT);
  if (!m || m.index !== 0) return null;
  const more = (x) => (x.toLowerCase().match(/[\p{L}\p{N}']+/gu) || []).filter((w) => !TRAILERS.has(w));
  const after = t.slice(m[0].length).replace(LEAVE_IT, ' ').replace(KEEP_ON, ' ');
  const cut = after.search(BREAK);
  let head = cut < 0 ? after : after.slice(0, cut); let rest = cut < 0 ? '' : after.slice(cut);
  const first = (head.match(/[\p{L}\p{N}']+/u) || [])[0];
  if (first && !NAMES_IT.test(first) && !TRAILERS.has(first.toLowerCase()) && !/\b(?:that|this|it|about)$/i.test(m[0])) { rest = head + rest; head = ''; } // "never mind check the price": an ask
  return { words: m[0], about: more(head), only: !more(rest).length, loose: !/^(?:never ?mind|forget|leave it|no need)/i.test(m[0]), hush: HUSH.test(m[0]), quiet: /quiet|shush|hush/i.test(m[0]) };
}
/** Does this turn call off what `who` was about to say? Said to it by name, or to nobody in a few words ("Never mind."). */
export function callsOff(ctx, text, who) {
  if (!callOff(ctx, text)) return false;
  const named = agentsNamed(ctx, text);
  return named.length ? named.includes(who) : !callsHost(ctx, text) && String(text).trim().split(/\s+/).length <= 8;
}
const JUST_MS = 10_000; // an answer that ended this lately is still what "never mind" is about
const stem = (w) => w.toLowerCase().slice(0, 5);
/** What a call-off means (review of round 5, part 3): the answer its words name; with none named, the one being spoken or just
 *  cut, then the one in line, then the only one there is. More than one left: nothing is stopped, and he is told: a lost
 *  answer is worse than one too many. "Stop" and "be quiet" are about the voice first. null: no call-off after all. */
function calledOff(ctx, text) {
  const c = callOff(ctx, text); if (!c) return null;
  const named = agentsNamed(ctx, text);
  const mine = [...(ctx.owed?.values() || [])].filter((o) => owed(ctx, o.id) && callsOff(ctx, text, o.who));
  const inLine = mine.filter((o) => o.line || requests(ctx).some((r) => r.answers?.includes(o.id)));
  const about = c.about.filter((w) => w.length > 3 && !ANY_WORK.has(w));
  const match = about.length ? mine.filter((o) => { const ask = new Set((o.ask.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).map(stem)); return about.some((w) => ask.has(stem(w))); }) : [];
  if (c.loose && c.about.length && !match.length && about.length) return null; // "cancel that subscription": an order
  const live = [...(ctx.liveClips?.values() || [])].findLast((l) => callsOff(ctx, text, l.who)) || null;
  const last = ctx.lastSpoken && Date.now() - ctx.lastSpoken.at < JUST_MS && callsOff(ctx, text, ctx.lastSpoken.who) && !mine.some((o) => o.at > ctx.lastSpoken.at) ? ctx.lastSpoken : null; // (asked since: that is the newer thing)
  const speaking = live || last;
  let ids = []; let unclear = false;
  if (c.quiet) ids = inLine.map((o) => o.id);
  else if (match.length) { if (match.length === 1) ids = [match[0].id]; else unclear = true; } else if (about.length) { if (mine.length === 1 && !speaking) ids = [mine[0].id]; else unclear = mine.length > 0; } else if (speaking) ids = speaking.id ? [speaking.id] : [];
  else if (c.hush && inLine.length) ids = inLine.map((o) => o.id);
  else if (inLine.length === 1) ids = [inLine[0].id];
  else if (mine.length === 1) ids = [mine[0].id];
  else unclear = mine.length > 1;
  return { ids, only: c.only && (named.length > 0 || ids.length > 0 || unclear), named, unclear: unclear ? mine : null, voice: c.quiet || (c.hush && !!speaking) }; // voice: about the talking only, no work stops
}
/** One answer leaves the line (called off, stopped, its task over): its words go to the chat with the reason. */
// `silent` (B245 review): a cancelled task's lines are discarded, never posted to the chat
export function withdrawAnswer(ctx, id, why, { silent = false } = {}) {
  for (const r of [...requests(ctx)]) {
    if (!r.answers?.includes(id) && !r.lines.some((l) => l.task === id)) continue;
    const mine = r.lines.filter((l) => l.answers === id || (silent && l.task === id));
    if (mine.length === r.lines.length) { if (silent) { r.lines = []; ctx.floorRequests = requests(ctx).filter((x) => x !== r); emit(ctx, r.who, 'withdrawn', `${nameOf(ctx, r.who)}'s request left the queue (${why})`, { who: r.who, why }); scheduleWake(ctx); } else dropRequest(ctx, r, why, [id]); continue; }
    r.lines = r.lines.filter((l) => !mine.includes(l)); r.answers = r.answers.filter((x) => x !== id);
    if (!silent) for (const l of mine) notSaid(ctx, r.who, l.text, why);
  }
  return answerHeard(ctx, id);
}
const notSaid = (ctx, who, text, why) => ctx.chatPost?.({ who, text: `${stripTags(text)}\n\n_(not said aloud: ${why})_`, via: 'chat' });
/** B131 (15 Dec 08:16:22 to 08:16:37): Planner's own answer, said while its tour was paused, waited 15 s behind Codex
 *  saying again a line the human had moved on from. The presenter of a paused tour speaks at once: a floor held only to say again
 *  what nobody heard (a `retry`) gives way, its clip ends, and what it said goes to the chat (not owed any more). */
export function yieldRetry(ctx, to) {
  const f = ctx.floor;
  if (!f?.retry || f.to === to || f.pending) return false;
  for (const url of f.clips || []) {
    const l = ctx.liveClips?.get(url);
    if (l?.id) answerHeard(ctx, l.id);
    (ctx.stoppedClips ??= new Set()).add(url);
    ctx.bus.push('walkthrough', { walkthrough: ctx.walk?.state?.() || null, cancel: url });
  }
  releaseFloor(ctx, `${nameOf(ctx, to)} answers ${ctx.names?.human || 'the human'} first: it was only saying again what nobody heard`);
  return true;
}
/** B131: the presenter answered inside its tour (walkthrough.insert at "now"): its lines for that ask that nobody has
 *  started hearing (waiting for the floor, or sent and not started) are dropped, so the answer is not said twice (15 Dec
 *  08:16:37). `task`: that ask; none: every such line of its. -> how many */
export function replaceLines(ctx, who, task = null, why = null) {
  const mine = (id, t = null) => !task || id === task || t === task;
  let n = 0;
  for (const r of [...requests(ctx)]) {
    if (r.who !== who) continue;
    const drop = r.lines.filter((l) => mine(l.answers, l.task));
    if (!drop.length) continue;
    r.lines = r.lines.filter((l) => !mine(l.answers, l.task));
    for (const l of drop) { if (l.answers) answerHeard(ctx, l.answers); n += 1; }
    r.answers = r.answers.filter((id) => r.lines.some((l) => l.answers === id));
    if (!r.lines.length && !r.holding) ctx.floorRequests = requests(ctx).filter((x) => x !== r);
  }
  for (const r of ctx.rendering || []) { // still being made: never issued (actions.mjs, speakAloud)
    if (r.who !== who || r.replaced || !mine(r.id, r.task)) continue;
    r.replaced = true; if (why) r.why = why; if (r.id) answerHeard(ctx, r.id); n += 1;
  }
  for (const [url, l] of ctx.liveClips || []) {
    if (l.who !== who || l.started || !mine(l.id, l.task)) continue;
    if (l.id) answerHeard(ctx, l.id); // its late report changes nothing (nothing owed: never said again)
    ctx.bus.push('walkthrough', { walkthrough: ctx.walk?.state?.() || null, cancel: url });
    n += 1;
  }
  if (n) emit(ctx, who, 'replaced', why ? `${nameOf(ctx, who)}: ${n} line${n === 1 ? '' : 's'} not heard yet dropped (${why})` : `${nameOf(ctx, who)} answered inside its tour: ${n} line${n === 1 ? '' : 's'} of its not heard yet ${n === 1 ? 'is' : 'are'} dropped, not said twice`, { who, task, lines: n });
  scheduleWake(ctx);
  return n;
}
/** The human pressed Stop (ui.set stop): whatever was being said, or was about to be, is over. It ends the clips that are out
 *  now, by their urls: a report of one of them that comes late finds it ended, and a line sent after it is not touched. */
export function stopSpeaking(ctx, why = `${ctx.names?.human || 'the human'} pressed Stop`) {
  ctx.stoppedAt = Date.now(); // (a line still being rendered: actions.mjs, speakAloud; a holding line, index.mjs)
  ctx.stoppedWhy = why;
  ctx.holding?.stop?.(); // B124: no "<agent> is looking into it" after a stop
  for (const r of [...requests(ctx)]) dropRequest(ctx, r, why);
  const ended = (ctx.stoppedClips ??= new Set());
  for (const [url, l] of ctx.liveClips || []) {
    ended.add(url); answerHeard(ctx, l.id); // nothing is owed for it any more
    // one sent out in the same instant as his Stop never starts (the app reports it dropped, and it goes to the chat)
    ctx.bus.push('walkthrough', { walkthrough: ctx.walk?.state?.() || null, cancel: url });
  }
  while (ended.size > 200) ended.delete(ended.values().next().value);
}

// B124 (12 Dec, a planning room, 15:50:05): "Hello, stop it please." became a walkthrough question for Planner while Codex
// talked on. A turn that is only a stop (stop, stop it, stop please, quiet, enough, hold on, "Codex, stop", greetings
// around it) stops all speech and is nobody's task. The same words as the app's (app/src/lib/voice/handover.ts
// stopCommand), which stops the tab's own speech and asks no reply from the same final transcript. A stop with other
// words in the turn is an ordinary turn: the barge-in already cut the speech.
const STOP_LEAD = /^(?:(?:okay|ok|hey|hello|hi|so|and|but|no|now|guys|everyone|everybody|please|just|oh|um+|uh+)\b[\s,.!]*)+/i;
const STOP_SAY = /^(?:stop(?:\s+(?:it|that|this|now|please|talking|speaking|there|everyone|everybody|all of you|right now|right there))*|(?:be\s+)?quiet(?:\s+(?:please|now))*|enough(?:\s+(?:now|please))*|hold on|hang on|silence)(?:[\s,!]+(?:stop(?:\s+(?:it|that|this|now|please|talking|speaking|there|everyone|everybody|all of you|right now|right there))*|(?:be\s+)?quiet(?:\s+(?:please|now))*|enough(?:\s+(?:now|please))*|hold on|hang on|silence))*(?:[\s,]+(?:please|now|thanks|thank you))*$/i // (repeated: "Stop, stop, stop!");
export function stopCommand(ctx, text) {
  const names = (ctx.config?.participants || []).filter((p) => p.kind !== 'human').flatMap((p) => [p.name, ...(p.aliases || [])]).filter(Boolean);
  const nameRe = names.length ? new RegExp(`(?:^|[\\s,])@?(?:${names.map(esc).join('|')})(?=[\\s,.!?]|$)`, 'giu') : null;
  const bare = (x) => (nameRe ? x.replace(nameRe, ' ') : x).replace(/[.?!]+$/, '').replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '').replace(STOP_LEAD, '').replace(/[\s,]+$/, '');
  const parts = String(text || '').replace(/[’]/g, "'").split(/(?<=[.?!])\s+/).map((x) => bare(x.trim()));
  return parts.some((x) => STOP_SAY.test(x)) && parts.every((x) => !x || STOP_SAY.test(x));
}
/** A spoken turn that is not the last one he began (by identity: realtime.mjs ctx.turns.latest): its transcript came
 *  late, and it touches nothing of the newer turn's (its answer, its lines, the quiet, the steer). */
export const lateTurn = (ctx, item) => !!item && !!ctx.turns?.latest && item !== ctx.turns.latest;

/** On hold nothing is said, so nothing grows old: what he waits for keeps its place, and Resume wakes the line. */
export function onHold(ctx, on) {
  if (on) { ctx.heldAt = Date.now(); return; }
  const held = Date.now() - (ctx.heldAt || Date.now()); ctx.heldAt = 0;
  for (const o of ctx.owed?.values() || []) o.at += held;
  for (const r of requests(ctx)) if (waited(ctx, r)) { r.at += held; r.since = Date.now(); if (r.after) r.after = Math.max(r.after, Date.now() + 500); }
  tryGrant(ctx);
}

/* ------------------------------------------------------------------ state, events */

// a request that yields (B88) waits in line without holding anybody back: the host may answer his newer words first
const hostBusy = (ctx) => !!(ctx.rtState?.responding || ctx.rtState?.speaking);
const yielding = (ctx, r, now = Date.now()) => !!r.after && (r.after > now || hostBusy(ctx));
/** Somebody asked for what this request wants to say (B88) */
const waited = (ctx, r) => (r.answers || []).some((id) => owed(ctx, id));
const gating = (ctx, now = Date.now()) => requests(ctx).filter((r) => !yielding(ctx, r, now));
export const floorState = (ctx) => ({ holder: ctx.floor?.to || null, requests: gating(ctx).map((r) => r.who), quiet: isQuiet(ctx) });

function count(ctx, kind) {
  if (!['requested', 'granted', 'released', 'preempted', 'dropped'].includes(kind)) return;
  const c = (ctx.state.counters.floor ??= { requested: 0, granted: 0, released: 0, preempted: 0 });
  c[kind] = (c[kind] || 0) + 1;
  ctx.saveState?.();
}
function emit(ctx, src, kind, text, data = {}, push = {}) {
  count(ctx, kind);
  const state = floorState(ctx);
  ctx.bus.emit(src || 'system', 'FLOOR', text, { data: { kind, ...data, state } });
  ctx.bus.push('floor', { kind, ...push, state });
}
const nameOf = (ctx, id) => ctx.nameOf?.(id) || id;

/** The voice is gated: an agent holds the stick, a request is pending, or it is quiet and not permitted now. */
export const voiceGated = (ctx, now = Date.now()) => !!ctx.floor || gating(ctx, now).length > 0 || (isQuiet(ctx) && now > (ctx.voicePermitUntil || 0)) || roomPaused(ctx, now);

// B266 (17 Dec, Test 6, 15:39:11 to 15:39:19): "Give me a second. Pause for a second." was transcribed three times, and
// Conn answered "Understood. I will wait." A turn that ends by asking for a moment ("pause for a second", "give me a
// second", "hold on", "one sec", "bear with me") makes the room go quiet: no reply from the host (its reply to that
// turn is stopped, and every reply is gated while the pause holds), no grant of the floor (agents' lines wait in order,
// their clocks stopped), until the human speaks again (his next speech start lifts it; a turn that asks for a pause
// again sets it again). At most PAUSE_MAX_MS.
export const PAUSE_MAX_MS = 300_000;
const MOMENT = '(?:a|one|just a|a quick|a little|a couple of|two)\\s+(?:sec|secs|second|seconds|moment|moments|minute|minutes|min|bit)';
const PAUSE_ASK = new RegExp(`^\\W*(?:(?:ok(?:ay)?|so|um+|uh+|and|but|now|right|alright|all right|sorry|wait|hey|guys|everyone|please|just|actually)[\\s,]+)*(?:@?[\\p{L}]+\\s*,\\s*)?(?:(?:can|could|would) (?:you|we|everyone) (?:all )?(?:please )?|let'?s |please )?(?:(?:pause|hold|wait|stop)(?: (?:on|up|here|there|everyone|everybody|all))?(?: for)? ${MOMENT}|(?:give|gimme|grant) (?:me|us) ${MOMENT}|(?:hold|hang) on(?: ${MOMENT})?|(?:wait|one|just) (?:a )?(?:sec|second|moment|minute)|${MOMENT}(?: please)?|bear with me(?: ${MOMENT})?|let me think(?: for)?(?: ${MOMENT})?|pause(?: please)?)(?: please)?\\W*$`, 'iu');
const lastSentence = (t) => String(t || '').replace(/[’]/g, "'").split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => /\p{L}/u.test(x)).at(-1) || '';
/** B266: does this turn end by asking the room for a moment? (its last sentence is the ask, and nothing else) */
// (S18 review P2) a name before the ask is a vocative only with its comma ("Conn, pause for a second"); a negation or a
// question about a pause ("Never pause.", "No pause.", "What pause?") asks for nothing
const NOT_A_PAUSE = /\b(?:no|not|never|don'?t|do not|doesn'?t|won'?t|without|stop pausing)\b|^\W*(?:what|why|which|who|whose|how|when|where|is|was|did)\b/i;
export function pauseIntent(text) {
  const last = lastSentence(text);
  return !!last && last.split(/\s+/).length <= 12 && !NOT_A_PAUSE.test(last) && PAUSE_ASK.test(last);
}
export const roomPaused = (ctx, now = Date.now()) => !!ctx.humanPause && now - ctx.humanPause.at < PAUSE_MAX_MS;
/** B266: the human asked for a moment: the host's reply is stopped, the room holds until he speaks again */
export function pauseRoom(ctx, text = '') {
  const again = roomPaused(ctx);
  ctx.humanPause = { at: Date.now(), text: oneLine(text, 200) };
  const human = ctx.names?.human || 'the human';
  dropReply(ctx, `${human} asked for a moment`);
  if (!again) {
    ctx.bus.emit('system', 'PAUSE', `${human} asked for a moment: the room is quiet until he speaks again (B266)`, { data: { paused: true, text: oneLine(text, 200) } });
    try { ctx.inject?.(ctx.sysItem(`[DIRECTOR] ${human} asked for a moment. Say nothing at all, not even "I'll wait": stay silent until he speaks again.\n(Private steering. Never read it out or mention a director.)`), 'no', { steer: true }); } catch { /* a full inject queue */ }
  }
  return true;
}
/** B266: he speaks again: the pause is over, and waiting lines may have the floor once his turn ends */
/** S18 review (P1): a line about to be issued while the room is paused waits for the pause to lift (it is kept, never
 *  dropped), at most PAUSE_MAX_MS. -> ms waited */
export async function waitPause(ctx, { cancelled = () => false, pollMs = 100 } = {}) {
  const t0 = Date.now();
  while (roomPaused(ctx) && !cancelled() && ctx.live?.() !== false) await new Promise((r) => setTimeout(r, pollMs));
  return Date.now() - t0;
}
export function liftPause(ctx, why = 'he speaks again') {
  if (!ctx.humanPause) return false;
  const was = ctx.humanPause; ctx.humanPause = null;
  ctx.bus.emit('system', 'PAUSE', `pause over (${why}) after ${Math.round((Date.now() - was.at) / 100) / 10} s`, { data: { paused: false, why, ms: Date.now() - was.at } });
  setImmediate(() => tryGrant(ctx));
  return true;
}

/** Let the voice answer (quiet mode): it was named, or a delivery the human asked for arrived. `answer`: the human's
 *  turn is waiting for it (its auto-response was off, so the app starts the reply). */
export function permitVoice(ctx, why, { answer = false } = {}) {
  ctx.voicePermitAt = Date.now();
  ctx.voicePermitUntil = ctx.voicePermitAt + PERMIT_MS;
  ctx.bus.push('floor', { kind: 'permit', why, ms: PERMIT_MS, answer, state: floorState(ctx) });
}

/** A permit is for one answer (Codex, round-4 review): once the voice has given it, the human's next words end it. Until
 *  then it stands, so a turn cut in two by a pause is still answered. */
function endPermit(ctx) {
  if (!isQuiet(ctx) || Date.now() > (ctx.voicePermitUntil || 0) || !((ctx.lastSay?.at || 0) >= ctx.voicePermitAt)) return;
  ctx.voicePermitUntil = 0;
  ctx.bus.push('floor', { kind: 'permit_end', state: floorState(ctx) });
}

/** Something the host should tell the human on its own ("Alpha is not answering"). In held quiet ("silent unless named")
 *  it is context only: the room shows the state, nobody says it. */
export function tellHost(ctx, text, respond = 'when_idle') {
  if (quietHeld(ctx)) return ctx.inject?.(ctx.sysItem(`${text}\n(Silent unless named: do not say this now. The screen shows it.)`), 'no');
  return ctx.inject?.(ctx.sysItem(text), respond, { solicited: true });
}

/* ------------------------------------------------------------------ the stick */

/** How long a stick waits for its lines' fates: the longest clip, or (S18 review P2) all the clips still to play when
 *  several were issued together (a split line plays them in a row), plus a margin */
export function holdWait(f) {
  const left = [...(f?.lens?.values() || [])].reduce((a, b) => a + b, 0);
  const span = Math.max(f?.clipMs || 0, left);
  return f?.auto ? Math.max(AUTO_HOLD_MS, span + 15_000) : Math.max(HOLD_IDLE_MS, span + 15_000);
}
function armHold(ctx) {
  clearTimeout(ctx.floorTimer);
  const f = ctx.floor; if (!f) return;
  if (ctx.floorClosed) return;
  // 9 Dec: two long lines (130 and 199 words) were cut at exactly 45 s, the fixed wait for a clip's fate. The wait now
  // covers the longest clip in flight (about 2.3 words a second) plus a margin.
  // (S18 review P2: clips issued together play in a row: the hold covers all that is still to play, refreshed at each fate)
  const wait = holdWait(f);
  ctx.floorTimer = setTimeout(() => { if (ctx.floor === f) releaseFloor(ctx, f.auto ? 'its line never reported back' : 'idle'); }, wait);
  ctx.floorTimer.unref?.();
}

export function giveFloor(ctx, who, { by = null, why = null, auto = false } = {}) {
  const p = (ctx.config.participants || []).find((x) => x.id === who);
  if (!p) return false;
  // B273 review (P1): recording holds every way onto the floor (a hand-off, an acknowledgement, a room block's fast path),
  // not only the queue: an agent the human did not ask waits for the end of the presentation
  if (heldByRecording(ctx, who)) { ctx.bus.emit(by || who, 'FLOOR', `${nameOf(ctx, who)} was not given the floor: the room is recording ${nameOf(ctx, tourOf(ctx)?.by)}'s presentation (B273)`, { data: { kind: 'held', who, recording: true } }); return false; }
  // B56: a waiting line of the new holder is said, never lost with its request (10:38:20, the hand to Alpha)
  const waiting = requests(ctx).find((r) => r.who === who)?.lines || [];
  ctx.floorRequests = requests(ctx).filter((r) => r.who !== who);
  // B56: handed the floor it already holds (its one line still playing): the same stick, now held, so the clip in
  // flight keeps its fate and nothing it said is forgotten
  const same = ctx.floor?.to === who ? ctx.floor : null;
  // B146 (15 Dec 12:07:13): a stick someone else handed over (the host's hand_floor, the tour's routing) is `handed`: it is
  // for an answer, and goes back once that answer is said (answeredFloor). Taken for several lines (holdFloor: a tour, a
  // room block) it is the holder's own again
  const handed = !auto && !!by && by !== who;
  if (same) Object.assign(same, { by, reason: why, auto: same.auto && auto, releasing: null, retry: false, handed });
  // (B131: a stick taken only to say again what nobody heard is a `retry`: the paused presenter's answer goes before it)
  else ctx.floor = { to: who, by, since: Date.now(), reason: why, auto, handed, clips: new Set(), retry: waiting.length > 0 && waiting.every((l) => l.again) };
  // S25 B330: a stick handed over for his turn carries that turn, so its answer is known once the holder has spoken
  if (handed && ctx.lastHuman?.text && Date.now() - ctx.lastHuman.at < HANDED_TURN_MS) ctx.floor.turn = { text: ctx.lastHuman.text, at: ctx.lastHuman.at };
  markAddressed(ctx, who);
  armHold(ctx);
  emit(ctx, by || who, 'granted', `${p.name} holds the floor${why ? `: ${why}` : ''}${auto ? ' (one line)' : `; ${nameOf(ctx, hostOf(ctx)?.id)} stays quiet until ${ctx.names?.human || 'the human'} speaks to it again`}`,
    { to: who, by, auto, reason: why }, { to: who, by, auto, reason: why });
  preemptVoice(ctx, 'the floor moved');
  // handed over by someone else (hand_floor): the holder must start within FIRST_LINE_MS (B7)
  if (!auto && by && by !== who) { armFirstLine(ctx, ctx.floor); armUnused(ctx, ctx.floor); }
  // B132: a floor grant never invites a bench (its length is unknown): only a long walkthrough does (walkthrough.mjs).
  // B7 still holds there: no bench for a presenter that is not there.
  // B243: a line that waited more than HELD_RECHECK_MS while others spoke is re-checked first (kept, dropped or
  // rewritten, held-lines.mjs); the lines keep their order (each decided before the next is issued)
  const speak = (line, text) => ctx.floorSpeak?.(who, text, { replace: line.replace, ...(line.again ? { again: true } : {}), ...(line.answers ? { answers: line.answers } : {}), ...(line.task ? { task: line.task } : {}) }).catch((e) => ctx.bus.emit('system', 'ERROR', `${nameOf(ctx, who)}'s line: ${e.message}`));
  // (S24 review 16: a line held under HELD_RECHECK_MS is checked too when the human asked the host something since it
  // was made: the host answers first, whatever the duration)
  const recheck = (l) => l.at && !l.again && (Date.now() - l.at > (ctx.heldRecheckMs ?? HELD_RECHECK_MS) || (ctx.config?.meeting?.held_recheck !== false && newerHostAsk(ctx, who, l.at)));
  if (!waiting.some(recheck)) { for (const line of waiting) speak(line, line.text); return true; }
  // (review P1) the lines stay pending on this stick while they are checked, and are issued only if nothing ended them
  // meanwhile: the same grant, no Stop, the same room (speech epoch), their task not cancelled
  const grant = ctx.floor; const stop0 = ctx.stoppedAt || 0; const epoch0 = ctx.speechEpoch || 0;
  grant.pending = (grant.pending || 0) + 1;
  const over = (line) => ctx.floor !== grant || (ctx.stoppedAt || 0) !== stop0 || (ctx.speechEpoch || 0) !== epoch0 || ctx.live?.() === false || (line.task && ctx.tasks?.get?.(line.task)?.status === 'cancelled');
  let chain = Promise.resolve(); let said = 0;
  for (const line of waiting) {
    chain = chain.then(async () => {
      if (over(line)) return;
      const r = line.at && !line.again ? await recheckHeld(ctx, who, line.text, line.at) : { action: 'keep', text: line.text };
      if (over(line)) { if (line.answers && owed(ctx, line.answers) && (ctx.stoppedAt || 0) !== stop0) { notSaid(ctx, who, line.text, ctx.stoppedWhy || 'Stop'); answerHeard(ctx, line.answers); } return; }
      if (r.action !== 'drop') { said += 1; return void speak(line, r.text); }
      // an answer he asked for is never lost: dropped from the speech, it is in the chat, marked
      if (r.post) { ctx.chatPost?.(r.post); if (line.answers) answerHeard(ctx, line.answers); } // (B276: a failed check's drop, posted only now that nothing ended it)
      else if (line.answers && owed(ctx, line.answers)) { ctx.chatPost?.({ who, text: `${stripTags(line.text)}\n\n_(not said aloud: ${r.why || 'stale'})_`, via: 'chat' }); answerHeard(ctx, line.answers); }
    }).catch((e) => ctx.bus.emit('system', 'ERROR', `${nameOf(ctx, who)}'s held line: ${e.message}`));
  }
  void chain.then(() => {
    grant.pending = Math.max(0, (grant.pending || 1) - 1);
    if (ctx.floor === grant && grant.auto && !grant.clips?.size && !grant.pending) releaseFloor(ctx, said ? 'its lines are done' : 'its held line was stale (B243)');
  });
  return true;
}

/** An `attached: true` named agent whose own live session is not here (B8's signal, tasks.sessionLive). */
export const sessionOffline = (ctx, p) => !!p && p.kind === 'agent' && p.id !== ctx.directorId && p.mode !== 'director' && !p.remote && p.attached === true && !!ctx.tasks?.sessionLive && !ctx.tasks.sessionLive(p.id);
/** Who else could take the floor or the ask: the other agents that are here (not paused, not offline), by name. */
export const othersThan = (ctx, id) => (ctx.config.participants || []).filter((p) => p.kind === 'agent' && p.id !== id && !p.paused && !(p.remote && !ctx.agents?.connected?.(p.id)) && !sessionOffline(ctx, p) && !cannotAnswer(ctx, p.id)).map((p) => p.name);

// B7: the first-line deadline. Started: a clip issued or rendering, a walkthrough of its own, or touchFloor. Exempt
// while its answer is being prepared: an open floor task to it that someone is working on (a named agent's job, the
// director's stand-in), or one still inside its live session's accept window.
function armFirstLine(ctx, f) {
  clearTimeout(ctx.floorFirst);
  if (ctx.floorClosed || !f) return;
  ctx.floorFirst = setTimeout(() => firstLineDue(ctx, f), firstLineMs(ctx, f.to));
  ctx.floorFirst.unref?.();
}
function preparing(ctx, who) {
  const wait = (Number(ctx.config.tasks?.attach_ms) || 20_000) + firstLineMs(ctx, who);
  // a task waiting for an offline session (B8) is not being prepared by anyone
  return (ctx.tasks?.list?.({ open: true }) || []).some((t) => t.to === who && t.floor && !t.offline && (t.status !== 'queued' || Date.now() - Date.parse(t.created) < wait));
}
function firstLineDue(ctx, f) {
  ctx.floorFirst = null;
  if (ctx.floor !== f || ctx.floorClosed || f.spoke || f.clips?.size || f.pending) return;
  const w = ctx.walk?.state?.();
  if (w && w.by === f.to && w.status !== 'done' && w.status !== 'stopped') return;
  if (preparing(ctx, f.to)) { armFirstLine(ctx, f); return; }
  const s = Math.round((Date.now() - f.since) / 1000);
  releaseFloor(ctx, `did not start speaking within ${s} s`);
  notAnswering(ctx, f.to, s);
}
/** B7: the host is told, in one line, that `who` (handed the floor `s` s ago) is not answering */
function notAnswering(ctx, who, s) {
  const name = nameOf(ctx, who);
  const p = (ctx.config.participants || []).find((x) => x.id === who);
  const away = (who === ctx.directorId && !!ctx.tasks?.directorLive && !ctx.tasks.directorLive()) || sessionOffline(ctx, p);
  const others = othersThan(ctx, who);
  try {
    // B185 (16 Dec 21:16:50 UTC): told to say "Claude is not answering", Conn's line was muted as talk about its own role
    // (B132) and his question went unanswered. The host answers it itself when it can; only else says who is not answering
    const h = ctx.names?.human || 'the human';
    ctx.inject?.(ctx.sysItem(`[FLOOR] ${name} was handed the floor ${s} s ago and has not started speaking${away ? ` (${name} is away: it is not following the room, or its session is offline)` : ''}. The floor is yours again: answer ${h}'s last question or ask yourself now, in a line or two, from what you know and what the room shows (the agenda, the screen, the time). Only if it needs ${name}'s own work, say in one line that ${name} is not answering right now and offer ${others.length ? `${others.join(', ')} or yourself` : 'to take it yourself'}. Do not wait for ${name}.`), 'now', { solicited: true });
  } catch { /* a full inject queue: the release still holds */ }
}

// B154: a handed floor not used within UNUSED_FLOOR_MS goes back (its answer, still being prepared, asks for it later)
function armUnused(ctx, f) {
  clearTimeout(ctx.floorUnused);
  if (ctx.floorClosed || !f) return;
  ctx.floorUnused = setTimeout(() => unusedDue(ctx, f), ctx.unusedFloorMs ?? UNUSED_FLOOR_MS);
  ctx.floorUnused.unref?.();
}
function unusedDue(ctx, f) {
  ctx.floorUnused = null;
  // used: a line said or on its way, its own walkthrough, or taken as its own (floor.request, holdFloor: no longer handed)
  if (ctx.floor !== f || ctx.floorClosed || !f.handed || f.spoke || f.clips?.size || f.pending) return;
  const w = ctx.walk?.state?.();
  if (w && w.by === f.to && w.status !== 'done' && w.status !== 'stopped') return;
  if (!preparing(ctx, f.to)) return; // nobody is preparing it: B7's deadline tells the host it is not answering
  releaseFloor(ctx, `not used within ${Math.round((Date.now() - f.since) / 1000)} s: its answer asks for the floor when it is ready`);
  armAnswerWatch(ctx, f.to, f.since, Date.now());
}
// B154 review: B7's deadline outlives the floor it no longer holds. Its floor task still open, nothing of it said or on its
// way, and nobody preparing it any more (a queued task its live session never accepted): the host is told it is not answering
function armAnswerWatch(ctx, who, since, released) {
  clearTimeout(ctx.floorWatch);
  if (ctx.floorClosed) return;
  ctx.floorWatch = setTimeout(() => {
    ctx.floorWatch = null;
    if (ctx.floorClosed || ctx.live?.() === false) return;
    const answering = ctx.floor?.to === who || requests(ctx).some((r) => r.who === who) || [...(ctx.liveClips?.values() || [])].some((l) => l.who === who)
      || (ctx.lastSpoken?.who === who && ctx.lastSpoken.at >= released) || (ctx.walk?.state?.()?.by === who && !['done', 'stopped'].includes(ctx.walk.state().status));
    if (answering || !(ctx.tasks?.list?.({ open: true }) || []).some((t) => t.to === who && t.floor)) return;
    if (preparing(ctx, who)) { armAnswerWatch(ctx, who, since, released); return; }
    notAnswering(ctx, who, Math.round((Date.now() - since) / 1000));
  }, firstLineMs(ctx, who));
  ctx.floorWatch.unref?.();
}

// S25 B330 (21 Dec, 15:42:13 to 15:42:55): "let's have Claude draw exactly how the live room works" was handed to
// Claude by the room (no task: the host was told to say nothing), Claude drew it and said so; 40 s later, on "close the
// whiteboard", Conn's handoff sent "Draw exactly how the live room works" to the board again (refused there only because
// his words were a screen request). The host's history keeps his ask with no answer of its own, so it looks open. A
// turn handed to an agent whose holder then spoke is answered: recorded here, and a hand-off of its words is refused as
// a replay (tasks.mjs staleAsk, B247), as a delivered task's is.
export const HANDED_TURN_MS = 30_000; // his turn a hand-over is for: said at most this long before it
export const ANSWERED_KEEP = 20;
// S25 review P2 (floor.mjs:585): a line issued is not an answer heard: a dropped clip (or one cut before HEARD_MS, or an
// ack) left the turn unanswered, and his retry was refused (409). Only a substantive line of the holder's that played
// (onFate: `heard`) answers it.
export function noteAnswered(ctx, f) {
  if (!f?.handed || !f.spoke || !f.heard || !f.turn?.text) return;
  const list = (ctx.answeredTurns ??= []);
  list.push({ to: f.to, text: f.turn.text, at: f.turn.at, done: Date.now() });
  if (list.length > ANSWERED_KEEP) list.shift();
}
export function releaseFloor(ctx, why) {
  if (!ctx.floor) return false;
  noteAnswered(ctx, ctx.floor);
  const was = ctx.floor.to;
  ctx.floor = null;
  clearTimeout(ctx.floorTimer); clearTimeout(ctx.floorFirst); ctx.floorFirst = null; clearTimeout(ctx.floorUnused); ctx.floorUnused = null; clearTimeout(ctx.floorFollow); ctx.floorFollow = null;
  emit(ctx, was, 'released', `${nameOf(ctx, was)} gave the floor back (${why})`, { from: was, why }, { from: was, why });
  setImmediate(() => tryGrant(ctx));
  return true;
}

/** Ask for the stick. Lines keep their order; only an explicit replacement clears the waiting lines. */
// S18 review (P1): `lines` queues several lines at once (a director line split into clips, B267): every one is in the
// request before the grant runs, so a grant on the first never loses the rest
export function requestFloor(ctx, who, { why = null, line = null, lines = null, replace = false, again = false, after = 0, answers = null, task = null } = {}) {
  const texts = lines?.length ? lines : line ? [line] : [];
  const entries = texts.map((text, i) => ({ text, replace: i === 0 && replace, again, at: Date.now(), ...(answers && i === 0 ? { answers } : {}), ...(task ? { task } : {}) })); // at: when it was made (B243); task: its task, owed or not (B245 review)
  line = texts[0] || null;
  if (line && owed(ctx, answers)) ctx.owed.get(answers).line = 'waiting';
  if (ctx.floor?.to === who) {
    // B146 review: an explicit floor.request by the holder reserves it for several lines, until its floor.release
    if (!line) { Object.assign(ctx.floor, { handed: false, auto: false, by: who }); armHold(ctx); }
    return { granted: true };
  }
  const list = requests(ctx);
  const had = list.find((r) => r.who === who);
  if (had) {
    if (line && replace && had.lines.length) {
      emit(ctx, who, 'replaced', `${nameOf(ctx, who)}'s waiting lines were explicitly replaced`, { who, lines: had.lines });
      had.lines = [];
    }
    had.lines.push(...entries);
    if (answers && !had.answers.includes(answers)) had.answers.push(answers);
    had.why = why ?? had.why;
  } else {
    list.push({ who, at: Date.now(), why, lines: entries, answers: answers ? [answers] : [], after });
    emit(ctx, who, 'requested', `${nameOf(ctx, who)} asks for the floor${why ? `: ${why}` : ''}`, { who, why, line: !!line }, { who });
    if (!after) preemptVoice(ctx, `${nameOf(ctx, who)} asked for the floor`);
  }
  tryGrant(ctx);
  return { granted: ctx.floor?.to === who, queued: requests(ctx).findIndex((r) => r.who === who) + 1 };
}

/** The floor is free: nobody holds it, the human is not talking, the voice's audio is not playing. */
// (the voice's own audio does not block a grant: it is gated from then on, and the app plays the line after it)
export const HUMAN_TALK_MS = 15_000; // a speech_started with no stop is not believed longer than this
export const floorFree = (ctx, now = Date.now()) => !ctx.floor && !(ctx.humanTalkingAt && now - ctx.humanTalkingAt < HUMAN_TALK_MS) && ctx.live?.() !== false && !roomPaused(ctx, now); // B266: a pause holds every grant
/** The human is talking now (a speech_started with no stop, believed up to HUMAN_TALK_MS). */
export const humanTalking = (ctx, now = Date.now()) => !!ctx.humanTalkingAt && now - ctx.humanTalkingAt < HUMAN_TALK_MS;

// B208 (17 Dec, Test 3, 08:54:19): the director's `conn-live say` took the floor while the human was mid-sentence. A line said
// from a live session waits for the human's turn to end (and GRANT_GRACE_MS more, in case it goes on), at most
// SAY_HOLD_MAX_MS; then it takes its usual path. -> { held_ms, talking } (talking: he still was at the cap)
export const SAY_HOLD_MAX_MS = 10_000;
export async function waitHumanTurn(ctx, { maxMs = ctx.sayHoldMaxMs ?? SAY_HOLD_MAX_MS, graceMs = ctx.sayHoldGraceMs ?? GRANT_GRACE_MS, pollMs = 100, cancelled = () => false } = {}) {
  const t0 = Date.now();
  if (!humanTalking(ctx)) return { held_ms: 0, talking: false };
  let quietSince = null;
  while (Date.now() - t0 < maxMs && ctx.live?.() !== false && !cancelled()) { // (cancelled: Stop, review of B208)
    if (humanTalking(ctx)) quietSince = null;
    else if (quietSince === null) quietSince = Date.now();
    else if (Date.now() - quietSince >= graceMs) break;
    await new Promise((r) => setTimeout(r, pollMs));
  }
  return { held_ms: Date.now() - t0, talking: humanTalking(ctx) };
}

/** Give the stick to the best request when the floor is free: the agent the human just named, then the director,
 *  then the oldest. Stale requests leave first; their lines go to the chat, marked as not said aloud. */
export function tryGrant(ctx) {
  const now = Date.now();
  // B56: a line waiting behind a holder is in line, not stale: its clock runs only while the floor is free
  // (an owed answer's clock also stops while the human talks, and it yields to the host's reply to his newer words)
  // B241 (17 Dec, Test 5): every waiting line's clock stops while he talks too, not only an owed answer's: a long turn of
  // his never drops a line waiting for the floor (it is re-checked before it plays instead, B243)
  for (const r of requests(ctx)) if (ctx.floor || humanTalking(ctx, now) || roomPaused(ctx, now) || heldByRecording(ctx, r.who, now) || (waited(ctx, r) && (ctx.humanTalkingAt || yielding(ctx, r, now) || ctx.state?.ui?.held))) r.since = now; // (B266: and through a pause; B273: and while recording holds it)
  // B273 review (P2): the time another agent's tour (or a recording) held it does not count against an owed answer's wait
  for (const r of requests(ctx)) {
    const held = waitsForTour(ctx, r.who) || heldByRecording(ctx, r.who, now);
    if (held && r.tourAt == null) r.tourAt = now;
    else if (!held && r.tourAt != null) { r.tourMs = (r.tourMs || 0) + now - r.tourAt; r.tourAt = null; }
  }
  const tourHeld = (r) => (r.tourMs || 0) + (r.tourAt != null ? now - r.tourAt : 0);
  for (const r of [...requests(ctx)]) if (waited(ctx, r) && clockOf(ctx, now) - r.at - tourHeld(r) > OWED_WAIT_MS) dropRequest(ctx, r, `it waited ${Math.round(OWED_WAIT_MS / 60_000)} minutes for a free moment`);
  for (const r of [...requests(ctx)]) if (now - (r.since ?? r.at) > REQUEST_STALE_MS) dropRequest(ctx, r, 'it waited too long for the floor');
  if (ctx.floorClosed) return null;
  if (!floorFree(ctx) || !requests(ctx).length) { scheduleWake(ctx, now); return null; }
  // B56: the agent the human named in his latest turn goes first, then one addressed lately, the director, the oldest;
  // while that agent is still preparing its answer, an agent he did not name waits for it (at most NAMED_FIRST_MS)
  const named = namedWaiting(ctx, now);
  const rank = (r) => (named.includes(r.who) ? 0 : addressedRecently(ctx, r.who, now) ? 1 : r.who === ctx.directorId ? 2 : 3);
  const ready = requests(ctx).filter((r) => !yielding(ctx, r, now) && !(ctx.state?.ui?.held && waited(ctx, r)) && !heldByRecording(ctx, r.who, now)); // the room is on hold: an answer he waits for keeps (B273: recording holds the others' lines)
  if (!ready.length) { scheduleWake(ctx, now); return null; }
  const next = ready.sort((a, b) => rank(a) - rank(b) || a.at - b.at)[0];
  if (named.length && !named.includes(next.who)) { scheduleWake(ctx, now); return null; }
  giveFloor(ctx, next.who, { by: next.who, why: next.why, auto: !!next.lines.length }); // its waiting lines play
  scheduleWake(ctx);
  return next.who;
}

// B56 (10:38:10): the human named Claude; Alpha's line for an older question took the floor 2 s later and Claude's answer
// waited behind it. The agent the human just named answers first: an unnamed agent's request waits this long for it.
export const NAMED_FIRST_MS = 10_000;
/** The agents named in the human's latest turn that have not said their answer yet (an ack does not count). */
export function namedWaiting(ctx, now = Date.now()) {
  const n = ctx.namedTurn;
  if (!n || now - n.at >= NAMED_FIRST_MS) return [];
  return n.ids.filter((id) => !n.answered.has(id) && canHoldFloor(ctx, (ctx.config.participants || []).find((p) => p.id === id)));
}

/** The next moment the floor can change with no event to say so: a request expires, or a speech_started that never
 *  got its stop stops being believed. A pending request never gates the host past that moment (review v1.5 #5). */
export function nextDeadline(ctx, now = Date.now()) {
  const at = [];
  for (const r of requests(ctx)) { at.push((r.since ?? r.at) + REQUEST_STALE_MS + 1); if (r.after > now) at.push(r.after + 1); if (waited(ctx, r)) at.push(Math.max(now + 1, r.at + OWED_WAIT_MS + 1)); }
  const n = ctx.namedTurn;
  if (requests(ctx).length && n && now - n.at < NAMED_FIRST_MS) at.push(n.at + NAMED_FIRST_MS + 1);
  if (requests(ctx).length && ctx.humanTalkingAt && now - ctx.humanTalkingAt < HUMAN_TALK_MS) at.push(ctx.humanTalkingAt + HUMAN_TALK_MS + 1);
  return at.length ? Math.min(...at) : null;
}
export function scheduleWake(ctx, now = Date.now()) {
  clearTimeout(ctx.floorWake); ctx.floorWake = null;
  if (ctx.floorClosed) return;
  const at = nextDeadline(ctx, now);
  if (at === null) return;
  ctx.floorWake = setTimeout(() => { ctx.floorWake = null; tryGrant(ctx); }, Math.max(0, at - now));
  ctx.floorWake.unref?.();
}
/** The room is closing: no floor timer may fire after it. */
export function closeFloor(ctx) {
  ctx.floorClosed = true;
  clearTimeout(ctx.floorTimer); clearTimeout(ctx.floorWake); clearTimeout(ctx.floorGrace); clearTimeout(ctx.floorFirst); clearTimeout(ctx.floorUnused); clearTimeout(ctx.floorWatch); clearTimeout(ctx.floorFollow);
  ctx.floorTimer = ctx.floorWake = ctx.floorGrace = ctx.floorFirst = ctx.floorUnused = ctx.floorWatch = ctx.floorFollow = null;
}

export function withdrawRequest(ctx, who) {
  const r = requests(ctx).find((x) => x.who === who);
  if (r) dropRequest(ctx, r, 'withdrawn');
  return !!r;
}

function dropRequest(ctx, r, why, settled = r.answers || []) {
  r.dropped = why; // whoever waits on it says why (holdFloor)
  for (const id of settled) answerHeard(ctx, id); // its words are in the chat now
  ctx.floorRequests = requests(ctx).filter((x) => x !== r);
  for (const line of r.lines) ctx.chatPost?.({ who: r.who, text: `${stripTags(line.text)}\n\n_(not said aloud: ${why})_`, via: 'chat' }); // B226: no audio tags in the chat
  // B56: a line nobody heard is never lost quietly: one FLOOR "dropped" event names the speaker and carries its lines
  // (conn-live watch shows it), so the speaker can say it again with room.say if it still matters
  if (r.lines.length) {
    const first = stripTags(r.lines[0].text); const cut = first.length > 80 ? `${first.slice(0, 78).trimEnd()}...` : first;
    emit(ctx, r.who, 'dropped', `${nameOf(ctx, r.who)}'s line was NOT said aloud (${why}): "${cut}"${r.lines.length > 1 ? ` and ${r.lines.length - 1} more` : ''}. It is in the chat; say it again with room.say if it still matters.`,
      { who: r.who, why, lines: r.lines.map((l) => stripTags(l.text)) });
  } else emit(ctx, r.who, 'withdrawn', `${nameOf(ctx, r.who)}'s request left the queue (${why})`, { who: r.who, why });
  scheduleWake(ctx);
}

/** The voice started a response while gated (or the stick just moved while it was preparing one, not yet audible):
 *  it is preempted, counted, and the app cancels it. */
export function preemptVoice(ctx, why, responseId = ctx.rtState?.respId) {
  const rt = ctx.rtState;
  if (!rt?.responding || rt.speaking || !responseId || rt.preempted?.has(responseId)) return false;
  rt.preempted?.add(responseId); // its transcript stays out of the record, and its cancel is not a barge-in
  ctx.bus.emit(hostOf(ctx)?.id, 'PREEMPT', `${nameOf(ctx, hostOf(ctx)?.id)}'s reply was stopped before anyone heard it (${why})`, { data: { response_id: responseId, why: 'floor' } });
  emit(ctx, hostOf(ctx)?.id, 'preempted', `${nameOf(ctx, hostOf(ctx)?.id)}'s reply was stopped before anyone heard it (${why})`, { response_id: responseId, why }, { cancel: responseId });
  return true;
}

/* ------------------------------------------------------------------ hooks from the realtime logger and the chat */

/** The host's reply to the turn that just ended is not wanted: stop it, or the one about to be created (the transcript and
 *  the reply race each other by milliseconds). The human speaking again lifts it. */
export const DROP_REPLY_MS = 2500;
export function dropReply(ctx, why) {
  if (!preemptVoice(ctx, why)) ctx.dropReply = { why, until: Date.now() + DROP_REPLY_MS };
  notYours(ctx, why); // B143: the app asks nothing more for that turn (no redo, no stall reply, nothing when the floor comes back)
}

/* ------------------------------------------------------------------ B143: turns the room routes, the host silent */

// The app asks the host for no reply to a turn that names one other agent (app/src/lib/voice/logic.ts quietTurn). The
// room routes it: a direct request (requestOf), a bare name (summoned), a reply to the agent that just spoke (repliesTo),
// or, here, a turn that asks the one agent it names something (namedAsk), handed by roomHand.
/** B143: the app is told the human's turn went to an agent: the host's unheard reply to it stops, and nothing more is
 *  asked for it. `item`: that turn (the realtime logger sets ctx.turnItem while it routes a spoken turn); the app keeps
 *  the decision for that turn only. */
export function notYours(ctx, why, item = ctx.turnItem ?? null) {
  ctx.bus.push('floor', { kind: 'not_yours', why, ...(item ? { item } : {}) });
}
const ARTICLE = '(?:the|a|an|our|my|your|this|that|his|her|its|their|about|of|by|from|with|like|than)';
/** `p`'s name or an alias in the words as an agent's, not a common noun ("the planner page"; "the planner agent", an
 *  alias, still is one), a product or topic named after it ("Claude Code", "Alpha Academy"), its work ("Codex's page") or
 *  what a sentence is about ("talking about Alpha"). Mirrors the app's quietTurn. */
export function namedAsAgent(p, text) {
  const raw = String(text || '').replace(/[’]/g, "'");
  for (const n of [p?.name, ...(p?.aliases || [])].filter(Boolean)) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}'])(?<!(?<![\\p{L}\\p{N}])${ARTICLE}\\s+)@?${esc(n)}(?![\\p{L}\\p{N}])`, 'giu');
    for (let m; (m = re.exec(raw));) {
      const after = raw.slice(m.index + m[0].length);
      if (/^'s\b/i.test(after) || /^ +(?!I\b)[A-Z]/.test(after)) continue;
      return true;
    }
  }
  return false;
}
// B244 (17 Dec, Test 5, 13:56:12 and 13:58:14): "And Codex could be bigger as well" (Codex's logo) made a task for Codex,
// and "...but Codex used to put the agenda or whatnot" in a turn for Claude handed Codex the floor. A name used as a
// subject or an object is not an address. Address is a vocative ("Codex, ...", "..., Codex?", "hey Codex") or a request
// to the agent ("Codex, go ahead", "Codex please ...", "Codex can you ...", "can Codex ...", "ask Codex to ...", "I want
// Codex to ...", "Codex should <do>"); "Codex could be bigger", "Codex used to", "Codex's page" are about it.
const ADDR_LEAD = '(?:(?:ok(?:ay)?|hey|hi|hello|yo|so|and|but|now|then|right|alright|all right|well|yes|yeah|please|thanks|thank you|also|actually|maybe|perhaps|um+|uh+)[\\s,]+)*';
const ADDR_DO = '(?:please|go|do|show|tell|give|take|make|put|open|close|draw|write|draft|build|create|check|look|read|find|search|explain|walk|present|say|speak|talk|answer|start|stop|try|run|use|add|list|compare|summari[sz]e|update|fix|help)\\b';
export const DESCRIBES = '(?:\\s+(?:also|maybe|probably|really|just|still|even|definitely|then|actually))*\\s+(?:be|been|being|looks?(?!\\s+(?:up|into|at|over|through|for|in|around)\\b)|seem|seems|appear|appears|feel|feels|sound|sounds|get\\s+\\w+er|have\\s+been|has\\s+been)\\b'; // (review P2: "look up / into / at" is an ask)
export function addressesAgent(p, text) {
  const raw = String(text || '').replace(/[’]/g, "'");
  const names = [p?.name, ...(p?.aliases || [])].filter(Boolean).map(esc);
  if (!names.length) return false;
  const N = `@?(?:${names.join('|')})(?![\\p{L}\\p{N}'])`;
  const res = [
    `(?:^|[.!?:;]\\s+|\\s[-–]\\s+)\\W*${ADDR_LEAD}${N}\\s*[,:!?]`, // "Codex, ..." opening a sentence or a clause after a colon
    `,\\s*${N}\\s*(?:[.!?]+\\s*|$)`, // "..., Codex?" closing one
    `,\\s*${N}\\s*,`, // "So, Codex, could you ..."
    `\\b(?:hey|hi|hello|yo|ok(?:ay)?|thanks|thank you)\\s+${N}`, // "hey Codex"
    `(?:^|[.!?,;]\\s*)\\W*${ADDR_LEAD}${N}\\s+(?:${ADDR_DO}|(?:can|could|would|will|do|did|are)\\s+you\\b|(?:what|why|how|when|where|who|which)\\b)`, // "Codex please ...", "Codex can you", "Codex what do you think?" (no comma: review P2)
    `\\b(?:can|could|would|will)\\s+(?:you\\s+)?(?:please\\s+)?(?:ask\\s+|get\\s+|have\\s+|let\\s+)?${N}(?!${DESCRIBES})\\s+\\p{L}`, // "can Codex ...", "could you ask Codex ...", never "can Codex be"
    `\\b(?:ask|tell|get|have|want|need|like|let)\\s+${N}\\s+(?:to\\b|${ADDR_DO})`, // "ask Codex to", "I want Codex to", "let Codex show"
    `(?:^|[.!?,;]\\s*)\\W*${ADDR_LEAD}${N}\\s+(?:should|must|needs?\\s+to|has\\s+to)(?!${DESCRIBES})`, // "Codex should draw", never "should be"
    `\\b(?:what|how)\\s+(?:does|do|would|did|will)\\s+${N}\\s+(?:think|say|reckon|feel|suggest|recommend|propose)\\b`, // "what does Codex think?": its view is asked for
  ];
  return res.some((x) => new RegExp(x, 'iu').test(raw));
}
/** B143: the one agent this turn names and asks something (one that can hold the floor), with the host not named and
 *  the room not called; null else. B244: the agent must be addressed (a vocative, or asked to act), not only named. */
export function namedAsk(ctx, text) {
  const t = String(text || '');
  const h = hostOf(ctx);
  if (!t.trim() || toRoom(t) || namedAsAgent(h, t.replace(new RegExp(`\\bnot\\s+(?:you[\\s,]+)?(?:${[h?.name, ...(h?.aliases || [])].filter(Boolean).map(esc).join('|') || '(?!)'})\\b`, 'giu'), ' '))) return null;
  const ids = agentsNamed(ctx, t).filter((id) => id !== h?.id && namedAsAgent(member(ctx.config, id), t));
  if (ids.length !== 1 || !canHoldFloor(ctx, member(ctx.config, ids[0])) || !asksSomething(t) || !addressesAgent(member(ctx.config, ids[0]), t)) return null;
  return ids[0];
}
/** response.created from the host voice: true if it was preempted. */
export function onVoiceResponse(ctx, responseId) {
  const drop = ctx.dropReply; ctx.dropReply = null;
  if (drop && Date.now() < drop.until) return preemptVoice(ctx, drop.why, responseId);
  if (!voiceGated(ctx)) return false;
  const why = ctx.floor ? `${nameOf(ctx, ctx.floor.to)} holds the floor` : requests(ctx).length ? `${nameOf(ctx, requests(ctx)[0].who)} asked for the floor` : 'quiet mode';
  return preemptVoice(ctx, why, responseId);
}
export function onHumanSpeech(ctx, talking) {
  ctx.humanTalkingAt = talking ? Date.now() : 0;
  if (talking) { endPermit(ctx); ctx.dropReply = null; liftPause(ctx); } // B266: he speaks again
  if (ctx.floorClosed) return;
  if (!talking) for (const r of requests(ctx)) if (r.parked) { r.parked = false; r.after = Date.now() + (r.cut ? PICKUP_WAIT_MS : YIELD_MS); }
  if (!talking) { clearTimeout(ctx.floorGrace); ctx.floorGrace = setTimeout(() => { ctx.floorGrace = null; tryGrant(ctx); }, GRANT_GRACE_MS); ctx.floorGrace.unref?.(); }
  else scheduleWake(ctx);
}
export function onVoiceAudio(ctx) { if (!ctx.rtState?.speaking) setImmediate(() => tryGrant(ctx)); }

// the human's recent turns, oldest first: an ask handed to an agent carries them, so "do this" still resolves (B5).
// 10 Dec: the request (present it, highlight on it) came 2 min 46 s and three turns before "could you ask Neon to do this?"
const HUMAN_KEPT = 40; // B153: a dictation of many pieces stays whole (recentHumanTurns still hands on 4)
export const RECENT_TURNS = 4; export const RECENT_MS = 180_000;
export function recentHumanTurns(ctx, { n = RECENT_TURNS, ms = RECENT_MS } = {}) {
  const since = Date.now() - ms;
  const list = (ctx.humanTurns || []).filter((h) => h.at >= since);
  const last = ctx.lastHuman; // set on every turn; a caller that set only it (or a turn not seen here) still counts
  if (last?.text && last.at >= since && !list.some((h) => h.text === last.text.trim() && Math.abs(h.at - last.at) < 5_000)) list.push({ text: last.text.trim(), at: last.at });
  return list.sort((a, b) => a.at - b.at).slice(-n);
}
// B153 (15 Dec 15:04:36 to 15:07:20): a three-minute brief to Alpha came as ten pieces of transcript; the last one asked
// Alpha for a web artifact, yet its hand-off carried only his last 4 turns, and the turn that named Alpha was taken as a
// call to the room ("we move on to maybe the next one"), so nobody was handed anything. A dictation is his pieces with
// no line heard between them and no long pause: handed to an agent, it goes in full.
export const DICTATION_GAP_MS = 20_000; // a silence longer than this before a piece ends the dictation
export const DICTATION_MAX = 20_000; // characters of his own words carried whole (three minutes of speech is ~2,500)
export const DICTATION_WORDS = 60; // a single turn this long is a dictation too
/** A line was heard (an agent's clip played or was cut, a host reply nobody muted): it ends a dictation. */
export function noteHeard(ctx, at = Date.now()) { const h = (ctx.heardAt ??= []); h.push(at); if (h.length > 50) h.shift(); }
/** His last pieces in the order he said them (by when each began: transcripts can land out of order), oldest first: no
 *  line heard between two of them, none after a silence longer than DICTATION_GAP_MS (the speech gap before it, else the
 *  time between transcripts), DICTATION_MAX characters at most. */
export function dictation(ctx) {
  const begun = (h) => h.start ?? h.at;
  const turns = [...(ctx.humanTurns || [])].sort((a, b) => begun(a) - begun(b));
  if (!turns.length) return [];
  const heard = ctx.heardAt || [];
  const run = [turns.at(-1)];
  let chars = run[0].text.length;
  for (let i = turns.length - 2; i >= 0; i -= 1) {
    const a = turns[i]; const b = turns[i + 1];
    if (heard.some((x) => x > begun(a) && x <= begun(b))) break; // a reply was heard between them
    const gap = b.gap ?? b.at - a.at;
    if (gap > DICTATION_GAP_MS || (chars += a.text.length + 1) > DICTATION_MAX) break;
    run.unshift(a);
  }
  return run;
}
const wordCount = (s) => String(s || '').split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
/** B153: a dictation (several pieces, or one long turn) whose last sentences ask the one agent it names as an agent:
 *  that agent, even when the brief on the way reads as a call to the room. null else. */
export function dictationAsk(ctx, text) {
  const run = dictation(ctx);
  if (run.length < 2 && wordCount(text) < DICTATION_WORDS) return null;
  if (callsHost(ctx, text)) return null; // (review: "Conn, this one is for you. ... Alpha is busy today. Could you ...?")
  const tail = sentencesOf(text).slice(-3).join(' ');
  const to = namedAsk(ctx, tail);
  const h = hostOf(ctx);
  const ids = agentsNamed(ctx, text).filter((id) => id !== h?.id && namedAsAgent(member(ctx.config, id), text));
  return to && ids.length === 1 && ids[0] === to ? to : null;
}

// B120 (12 Dec, 09:17 to 09:22 UTC): the human talked with Claude for three minutes, then asked "What do you think?"; Conn
// answered it at once, and Claude's line, sent the same second, was dropped. No new floor state: each human turn records
// who it was for (`to` on its ctx.humanTurns entry: an agent id, or null for the host or the room). A turn that names
// nobody inherits the last one's, if it came within ADDRESSEE_MS; then the room steers the host before it replies:
// hand_floor to that agent, say nothing yourself. The host is not gated; the floor's own rules carry out the hand-off.
export const ADDRESSEE_MS = 120_000;
const GROUP = "(?:everyone|everybody|all of you|you all|y'?all|you guys|guys|folks|team|both of you|you two|you both|the room|anyone|anybody)";
const ROOM_LEAD = "(?:(?:ok(?:ay)?|so|and|but|well|right|alright|all right|now|hey|hi|hello|thanks|thank you)[\\s,]+)*";
// a call to the group (B120 review: "what does the team plan cost?" names a plan, not the room), a hearing check, or a
// move on: the turn is the room's, and the host's
const ROOM_CALL = [
  new RegExp(`^\\W*${ROOM_LEAD}${GROUP}\\s*[,.!?:]`, 'i'), // "Okay everyone, ..."
  new RegExp(`,\\s*${GROUP}\\s*[.!?]*$`, 'i'), // "..., everyone?"
  new RegExp(`\\b(?:hey|hi|hello|thanks|thank you)\\s+${GROUP}\\b`, 'i'),
  /^\W*(?:does|do|can|could|would|will|has|have|is|did)\s+(?:anyone|anybody|everyone|everybody)\b/i,
  /\bwhat (?:do|does) (?:everyone|everybody|you all|you guys|you two|both of you|the room) think\b/i,
  /\b(?:let'?s move on|move on to|next item|(?:can|do|could) you (?:all )?hear me|are you (?:still )?there|is (?:this|it) (?:thing )?(?:on|working))\b/i,
];
const sentencesOf = (t) => String(t || '').split(/(?<=[.!?])\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x));
export const toRoom = (text) => sentencesOf(text).some((x) => ROOM_CALL.some((re) => re.test(x)));
/** B144: a call to the whole group by its words ("everyone", "all of you", "guys", "take turns"), not a hearing check */
export const groupCall = (text) => sentencesOf(text).some((x) => ROOM_CALL.slice(0, 5).some((re) => re.test(x))) || /\b(?:all of you|each of you|you all|both of you|everyone|everybody)\b/i.test(String(text || ''));
// A turn that asks for something (B120 review: as the app's request detection, app/src/lib/voice/handover.ts QUESTION,
// AUX_ASK, VERB, in any of its sentences): a question or request hands the agent the floor; anything else only keeps
// the host out of it.
const ASK_LEAD = /^(?:(?:okay|ok|alright|all right|right|yes|yeah|yep|no|so|well|and|but|then|now|also|hey|hi|great|perfect|cool|good|sure|thanks|thank you|sorry|actually|please|um+|uh+|hmm+)\b[\s,.!]*)+/i;
const ASK_QUESTION = /^(?:(?:what|why|how|when|where|who|whom|which)(?:'s| \w+)? )?(?:can|could|would|will|should|shall|is|are|was|were|do|does|did|have|has)\s+(?:i|you|we|it|this|that|he|she|they|there)\b/i;
// B125: "I want a separate page", "I'd love a second version", "we need the list": a want is a request (the steer hands it over)
const ASK_AUX = /^(?:can|could|would|will)\s+(?:you|we|i|someone)\b|^(?:i|we)\s*(?:'d| would)? ?(?:want|need|like|love)\s+(?:you|it|that|this|us|everyone)\b.*\bto\b|^(?:i|we)(?:'d| would) (?:like|love|want)\b|^(?:i|we) (?:really |also |just )?(?:want|need)\b|^let(?:'s| us)\b/i;
const ASK_VERB = /^(?:open|show|put|make|give|tell|do|go|stop|start|close|bring|take|add|remove|delete|change|move|switch|find|search|check|read|write|draft|create|build|explain|summari[sz]e|list|compare|play|pause|continue|repeat|send|save|archive|scroll|zoom|highlight|focus|present|ask|update|rename|try|run|use|keep|turn|hide|skip|mute|undo|redo|walk|confirm|describe|answer|share|fix|shorten|rewrite|look)\s+\S/i;
const ASK_WANTS = /\b(?:please|tell me|show me|walk me|talk me|your (?:take|view|thoughts?)|what do you think|any thoughts)\b/i;
const ASK_THINKING = /\b(?:you know|i mean|i guess)\W*$/i;
export function asksSomething(text) {
  return sentencesOf(text).some((x) => {
    const s = x.trim().replace(ASK_LEAD, '');
    return (/\?\s*$/.test(s) && !ASK_THINKING.test(s.replace(/\?\s*$/, ''))) || ASK_QUESTION.test(s) || ASK_AUX.test(s) || ASK_VERB.test(s) || /^(?:what|why|how|when|where|who|which)\b/i.test(s) || ASK_WANTS.test(s);
  });
}
/** Who a turn is for, from its own words: an agent id (one agent that can hold the floor), null (the host, the room,
 *  several agents, or an agent the host relays), or undefined (it names nobody). `named`: the recipients already
 *  resolved for it (a direct address with the director's STT aliases, typed @mentions), which win. */
export function turnTarget(ctx, text, named = null) {
  const t = String(text || '');
  if (namesHost(ctx, t) || toRoom(t)) return null;
  const ids = named?.length ? named : agentsNamed(ctx, t);
  if (!ids.length) return undefined;
  return ids.length === 1 && canHoldFloor(ctx, member(ctx.config, ids[0])) ? ids[0] : null;
}
// B185 (16 Dec, Test 2, 21:16:38 and 21:18:59 UTC): "what's the last item in the agenda?" and "where's the last one? Is
// that the bubbles?" came within two minutes of a turn for Claude, so they inherited Claude: the host was told to hand
// over and say nothing, Claude's floor came back unused, and the answers came 14.7 s and 18.5 s later. A question about
// the room itself (the agenda, the time, what is on screen) or an ask to change the screen is the host's to answer,
// whoever his last turns spoke to. (A long exchange with an agent keeps it for everything else: B120, B153.)
// (review: "this one", "that one", "the last one" and "how long" alone are not about the room: "Could you rewrite this
// one in French?", "How long will the migration take?" stay with the agent. They count only beside an agenda word or an
// item's title, which the title check below finds anyway)
const AGENDA_Q = /\b(?:agenda|(?:next|last|first|current) (?:item|topic)|items? left|where are we (?:on|in) the|what(?:'s| is) next on|time left|minutes? left|how (?:much time|long) (?:is |do we have |have we got |we have )?left|how much time do we have|what time is it|are we (?:on|over|out of) time)\b/i;
// (S23 review P2: the clock pop-up is part of the screen: "Open the clock popup")
const SCREEN_ASK = /\b(?:open|close|show|hide|switch|turn|bring up|pull up|put up|go (?:back )?to|focus|zoom)\b[^.?!]{0,40}?\b(?:agenda|whiteboard|board|panel|chat|tab|layout|theme|captions?|settings|telemetry|transcript|screen|stage|clock|timer|pop-?up|popover|(?:light|dark) mode)\b|\b(?:light|dark) mode\b/i;
// S23 review P2 (floor.mjs recentAddressee): after speaking to Alpha, "Are we recording?" steered Conn to hand Alpha the
// floor. A question about the room's own status (recording, the floor, the time budget) is the host's to answer.
const ROOM_STATUS = /\b(?:are we (?:still |now )?(?:recording|being recorded|live)|is (?:the room|this|it) (?:still |now )?(?:recording|being recorded)|(?:is )?recording (?:on|off)|what(?:'s| is) the (?:floor|room(?:'s)? (?:mode|status)|mode|budget)|which floor|(?:room|floor) (?:mode|status|setting)|(?:how much|what(?:'s| is) (?:the|our)) (?:time )?budget)\b/i;
// (review: a question about what the screen shows now: "What is on my screen?", "Is the chat open?")
const SCREEN_STATE = /\b(?:on (?:my|the|your) screen|on the (?:stage|board|whiteboard)|what am i (?:looking at|seeing)|(?:is|are) (?:the )?(?:chat|panel|agenda|whiteboard|board|stage|transcript|telemetry|settings|captions?|side panel)\b[^?]{0,30}\b(?:open|closed|on|off|showing|shown|visible|hidden|up))\b/i;
const TITLE_SKIP = new Set('what that this with from have does your about when then them they their there where which should would could'.split(' '));
/** B185: a turn that asks about the room itself (the agenda, an agenda item by its title, the time) or asks to change
 *  the screen: the host's, never inherited by the agent his last turns spoke to. */
export function roomQuestion(ctx, text) {
  const t = String(text || '');
  if (!t.trim() || !asksSomething(t)) return false;
  if (AGENDA_Q.test(t) || SCREEN_ASK.test(t) || ROOM_STATUS.test(t)) return true;
  if (sentencesOf(t).some((x) => SITE_ASK.test(x) && !workAsk(x))) return true; // (S23 review P2: "Please open stripe.com")
  if (sentencesOf(t).some((x) => /\?\s*$/.test(x) && SCREEN_STATE.test(x))) return true;
  // an agenda item named by its title, in a question ("Is that the bubbles?")
  const asked = sentencesOf(t).filter((x) => /\?\s*$/.test(x));
  if (!asked.length) return false;
  const titles = (ctx.agenda?.list?.() || []).flatMap((it) => String(it.title || it.text || '').split(':')[0].toLowerCase().match(/\p{L}{4,}/gu) || []).filter((w) => !TITLE_SKIP.has(w));
  return titles.some((w) => asked.some((x) => new RegExp(`(^|[^\\p{L}])${w}(?=$|[^\\p{L}])`, 'iu').test(x)));
}

/** The agent a turn that names nobody is for: the last turn's, if it came within ADDRESSEE_MS (an unnamed turn carries
 *  the agent it inherited, so a long exchange keeps it whatever the history's length). Read before the turn joins
 *  ctx.humanTurns. null: the host's, as ever (and for a question about the room itself, B185). */
export function recentAddressee(ctx, text, now = Date.now(), named = null) {
  if (turnTarget(ctx, text, named) !== undefined || !String(text || '').trim()) return null;
  if (roomQuestion(ctx, text) || allAgents(text) || groupAsks(text)) return null; // (B262, S23 B308: a call to every agent is the room's; S23 review P2: a website, the clock, the room's status are room questions)
  return inheritedAddressee(ctx, now);
}
/** Whom his last turns spoke to (within ADDRESSEE_MS): an agent id, or null (the host's, the room's, nobody's). */
export function inheritedAddressee(ctx, now = Date.now()) {
  for (const h of [...(ctx.humanTurns || [])].reverse()) {
    if (now - h.at > ADDRESSEE_MS) return null;
    if (h.to !== undefined) return h.to; // (a call-off or a turn with no record yet says nothing: look further back)
  }
  return null;
}
// B154 (15 Dec 15:07:37 to 15:07:41): "Maybe Claude, could you please sort it?" then "And send the full transcript of
// what I just said to Alpha.": the room handed Alpha the floor, for a turn that was Claude's to act on. An agent named
// only as where something goes ("send it to Alpha", "show this to Codex") is the object of the ask, not its addressee:
// when his last turns spoke to another agent, the turn is that agent's.
const NOT_ASKED = /\b(?:not|never|don'?t|doesn'?t|didn'?t|won'?t|wouldn'?t|shouldn'?t|no need)\b/i;
const TRANSFER = '(?:send|give|forward|pass|share|show|hand|post|email|mail|tell|explain|read|copy|paste|relay|transfer)';
/** The agent this turn is for, when every agent it names is only where something goes and his last turns spoke to
 *  another agent (one that can hold the floor); null else. Read before the turn joins ctx.humanTurns. */
export function objectAddressee(ctx, text, now = Date.now()) {
  const t = String(text || '').replace(/[’]/g, "'");
  if (!t.trim() || namesHost(ctx, t) || toRoom(t)) return null;
  const ids = agentsNamed(ctx, t);
  if (!ids.length) return null;
  // (review: only in a sentence that asks for it, not negated: "I promised to send my notes to Alpha" asks nothing)
  const sentences = sentencesOf(t);
  const count = (x, re) => [...x.matchAll(re)].length;
  const objectOnly = (p) => [p.name, ...(p.aliases || [])].filter(Boolean).every((n) => {
    const all = sentences.reduce((k, x) => k + count(x, new RegExp(`(^|[^\\p{L}\\p{N}])@?${esc(n)}(?![\\p{L}\\p{N}])`, 'giu')), 0);
    const as = sentences.filter((x) => asksSomething(x) && !NOT_ASKED.test(x))
      .reduce((k, x) => k + count(x, new RegExp(`\\b${TRANSFER}\\b[^.!?]*?\\s(?:to|with)\\s+(?:the\\s+)?@?${esc(n)}(?![\\p{L}\\p{N}])`, 'giu')), 0);
    return as >= all;
  });
  if (!ids.every((id) => objectOnly(member(ctx.config, id)))) return null;
  const to = inheritedAddressee(ctx, now);
  return to && !ids.includes(to) && canHoldFloor(ctx, member(ctx.config, to)) ? to : null;
}
/** B154 review: the target a turn records, when its words name one agent only as a product or topic ("the Alpha Academy
 *  session"): whom his last turns spoke to, as for a turn naming nobody. Any other target as it is. */
// B262 (17 Dec, Test 6, 15:42:52 to 15:44:29): "And in, like, what Codex just said, Voxraft is pretty bad" named Codex
// only as the subject of a remark, yet the turn was recorded as Codex's; the next three unnamed turns inherited Codex, and
// "is it capable? Can we find good domains for that ...?" handed Codex the floor (unused). At 16:11:26 "neon has a purple
// orb" did the same for Neon, and "we follow the color of the orbs" went to Neon. A turn records an agent it names only
// when it addresses it (a vocative, an ask to it: addressesAgent, B244) or only calls it (summoned); a name used as a
// subject or an object leaves the turn with whom his last turns spoke to.
export function agentTarget(ctx, text, target) {
  if (typeof target !== 'string') return target;
  const p = member(ctx.config, target);
  if (namedAsAgent(p, text) && (addressesAgent(p, text) || summoned(ctx, text) === target)) return target;
  return inheritedAddressee(ctx);
}
// B262: "Can we do another round ... all the agents in this room should be going off and brainstorm" (15:47:14, 15:47:55)
// inherited Codex from "Codex, I'll let you speak now" two minutes earlier: a call to every agent is the room's, never the
// last addressee's
const ALL_AGENTS = /\b(?:all|each|every|both)\s+(?:of\s+)?(?:the\s+|our\s+|my\s+|these\s+|you\s+)?(?:\w+\s+)?agents?\b|\b(?:everyone|everybody)\s+(?:here\s+|in\s+(?:the|this)\s+room\s+)?(?:should|could|can|must|needs?\s+to)\b|\bthe\s+(?:whole\s+)?(?:team|swarm|crew)\s+(?:should|could|can|must|needs?\s+to)\b/i;
export const allAgents = (text) => ALL_AGENTS.test(String(text || ''));
// S23 B308 (21 Dec, the S22 test room, 11:30:29 and 11:30:36): "Maybe all of you guys have a quick look and make some
// critique on the current clock dropdown" inherited Claude (the last addressee: "all of you guys" was no call to every
// agent), then "Okay, all of you review it ... Please all agents in that room analyze this screenshot" was left to Conn,
// which stayed silent under Claude's floor. Claude alone answered; the human asked again 40 s later. A turn that asks every
// agent ("all agents", "all of you", "everyone", "each of you") for something is one task per agent, made by the room on
// the first ask (realtime.mjs, actions.mjs humanChat): one agent's answer never stands for the others'.
const EVERY = /\b(?:all|each|every|both)\s+(?:of\s+)?(?:the\s+|our\s+|my\s+|these\s+|you\s+)?(?:\w+\s+)?agents?\b|\b(?:all|each|every\s+one|both)\s+of\s+you\b|\b(?:everyone|everybody|every\s+one\s+of\s+you|you\s+all|y'?all)\b/i;
const HEARING = /\b(?:hear me|see (?:me|my screen)|are you (?:all |guys )?(?:still )?(?:there|here|ready|with me)|(?:let'?s|we) move on|move on to|next item)\b/i;
// S23 review P1/P2 (floor.mjs:1032, 1031-1044): "Alpha, can you tell everyone what changed?" and "Thanks everyone for the
// review" fanned out to the whole roster (a group word anywhere, a verb anywhere), while "All agents, please test this"
// made nothing ("test" was no verb of the list). The group must be ADDRESSED: called at the head of a sentence before a
// comma or what they are to do ("All agents, please test this", "all of you review it", "Please all agents in that
// room analyze this"), the subject of a question ("What does everyone think?"), the ones he wants or asked to do it
// ("I asked all agents to give feedback"), or a closing vocative ("Review this, everyone."). A group named as the object
// of someone else's verb ("tell everyone", "thanks everyone", "for everyone") is not called.
const GROUP_PH = "(?:(?:all|each|every|both)\\s+(?:of\\s+)?(?:the\\s+|our\\s+|my\\s+|these\\s+|you\\s+)?(?:\\w+\\s+)?agents?|(?:all|each|every\\s+one|both)\\s+of\\s+you|every\\s+one\\s+of\\s+you|everyone|everybody|you\\s+all|y'?all)(?:\\s+(?:guys|folks|here|together|in\\s+(?:the|this|that)\\s+room))*";
const GROUP_LEAD = /^\W*(?:(?:ok(?:ay)?|so|and|but|now|then|right|alright|all right|well|yes|yeah|please|maybe|perhaps|also|actually|hey|hi|hello|um+|uh+|thanks|thank you)\b[\s,.!]*)*/i;
const GROUP_VERBS = 'review|analy[sz]e|critique|critici[sz]e|look|have(?!\\s+(?:been|done|had|got|made|seen|\\w+ed)\\b)|take|give|share|say|introduce|present|pitch|weigh|chime|comment|vote|tell|check|read|think|brainstorm|answer|respond|reply|propose|suggest|contribute|help|try|test|rate|rank|compare|explain|describe|summari[sz]e|draft|write|go|do|make|send|post|put|find|search|research|list|build|draw|sketch|run|use|evaluate|assess|judge|grade|score|consider|discuss|debate|imagine|pick|choose|name|offer|add|fix|improve|jump|dig|work|focus|prepare|come|show|let|play|start|keep|note|flag|spot|catch|point|raise|ask';
const GROUP_THEN = new RegExp(`^(?:(?:please|also|just|now|quickly|each|both|all)\\s+)*(?:should|must|needs?\\s+to|have\\s+to|got\\s+to|(?:can|could)(?!\\s+(?:see|hear|tell|be)\\b)|${GROUP_VERBS})\\b`, 'i'); // ("everyone will love it", "all of you have done great", "everyone can see it": no ask)
const GROUP_HEAD = new RegExp(`^${GROUP_PH}\\b\\s*([,:;-])?\\s*(.*)$`, 'i');
const GROUP_SUBJ = new RegExp(`^(?:(?:what|how|which|who|where|when|why)\\b[^?]{0,30}?\\s)?(?:do|does|did|can|could|would|will|should|shall)\\s+${GROUP_PH}\\b`, 'i');
const GROUP_WANT = new RegExp(`\\b(?:want|need|like|love|ask|asked|asking|invite|invited|get)\\s+(?:\\w+ly\\s+)?${GROUP_PH}\\s+to\\b`, 'i');
const GROUP_TAIL = new RegExp(`^(.*\\S)\\s*,\\s*${GROUP_PH}\\s*[.!?]*$`, 'i');
const groupAddressed = (s) => {
  const x = s.trim().replace(GROUP_LEAD, '');
  const head = x.match(GROUP_HEAD);
  if (head) {
    const rest = head[2].trim();
    if (rest && (head[1] ? asksSomething(rest) || GROUP_THEN.test(rest) || /\?\s*$/.test(rest) : GROUP_THEN.test(rest))) return true;
  }
  if (GROUP_SUBJ.test(x) || GROUP_WANT.test(x)) return true;
  const tail = x.match(GROUP_TAIL);
  return !!tail && (asksSomething(tail[1]) || GROUP_THEN.test(tail[1]));
};
/** S23 B308: the turn's words ask every agent for something: a sentence that addresses them all (S23 review: the group
 *  called, never only named) and asks or tells them to do something, not negated, never a hearing check or a move on.
 *  Text only (no roster). */
export function groupAsks(text) {
  const t = String(text || '').replace(/[’]/g, "'");
  if (!EVERY.test(t) || HEARING.test(t)) return false;
  return sentencesOf(t).some((s) => EVERY.test(s) && !NOT_ASKED.test(s) && groupAddressed(s));
}
/** S23 review P2: the agents a turn addresses by name as a list ("so please Codex and Alpha also contribute", "Codex and
 *  Alpha, ..."), or one by one as vocatives: a subset of the room he calls. A name as the object of the ask ("Everyone,
 *  compare Claude and Codex") is not one. */
function addressedSubset(ctx, t, ids) {
  const ps = ids.map((id) => member(ctx.config, id)).filter(Boolean);
  const alt = (p) => [p.name, ...(p.aliases || [])].filter(Boolean).map(esc).join('|');
  const N = `@?(?:${ps.map(alt).join('|')})(?![\\p{L}\\p{N}'])`;
  const list = new RegExp(`(?:^|[.!?,;:]\\s*|\\b(?:please|so|and|now|then|also|okay|ok)\\s+)\\W*(${N}(?:\\s*,\\s*${N})*\\s*,?\\s*(?:and|&)\\s+${N})(?=\\s*(?:[,:]|(?:also|both|too|please|just|each|should|could|can|must|will|would|need|${GROUP_VERBS})\\b))`, 'giu');
  const inList = new Set();
  for (const m of String(t).replace(/[’]/g, "'").matchAll(list)) for (const p of ps) if (word(p.name).test(m[1]) || (p.aliases || []).some((a) => word(a).test(m[1]))) inList.add(p.id);
  return ps.filter((p) => inList.has(p.id) || addressesAgent(p, t)).map((p) => p.id);
}
/** S23 B308: the agents a turn asks all at once: every agent that can take an ask now (not paused, not a paused or
 *  revoked remote, not at its model limit), or the ones it addresses when it calls two or more by name ("all agents ...
 *  so please Codex and Alpha also contribute"; S23 review: a name the ask is about never narrows it). null: not a call to
 *  every agent, one the host is asked to run ("Conn, ask everyone"), or fewer than two agents to ask. */
export function everyAgentAsk(ctx, text) {
  const t = String(text || '');
  if (!groupAsks(t) || callsHost(ctx, t)) return null;
  const h = hostOf(ctx)?.id;
  const able = (p) => !!p && p.kind === 'agent' && p.id !== h && !p.paused && !(p.remote && p.remote.status && p.remote.status !== 'active') && !cannotAnswer(ctx, p.id);
  const named = agentsNamed(ctx, t).filter((id) => id !== h && namedAsAgent(member(ctx.config, id), t));
  const subset = (named.length >= 2 ? addressedSubset(ctx, t, named) : []).map((id) => member(ctx.config, id)).filter(able).map((p) => p.id);
  const ids = subset.length >= 2 ? subset : (ctx.config.participants || []).filter(able).map((p) => p.id);
  return ids.length >= 2 ? ids : null;
}
/** S23 B308: his turn asks every agent in `ids`: one task each, from his own words (`ref`: the turn, stt:<item> or
 *  chat:<id>), the host told it is not its turn, and every one of them waited for (one agent's answer is not the
 *  others'). -> Promise of the tasks made */
// S25 B333: `parts` (id -> his words that ask it): several agents each asked for its own part ("Alpha could comment ...,
// and then you, Claude, highlight ...").
// S25 review P1 (floor.mjs:1123): each task carried his whole turn, so "Claude, review the confidential acquisition.
// Alpha, don't do anything" sent remote Alpha the confidential clause. Each agent gets its own part and nothing else (the
// others' clauses never leave the room's record); one agent asked beside one told to hold off is a partition of one.
// S25 review P2 (floor.mjs:1124): a partitioned ask is whole: it never joins an earlier task as a spoken fragment (two
// multi-agent asks within seconds are two), and a typed one is no fragment for later words either (no `said`).
export function fanOut(ctx, ids, text, ref, { parts = null } = {}) {
  const who = ctx.names?.human || 'the human';
  const named = ids.map((id) => nameOf(ctx, id));
  const what = parts ? (named.length > 1 ? `asked ${named.slice(0, -1).join(', ')} and ${named.at(-1)}, each for its part` : `asked ${named[0]} for its part`) : 'asked every agent';
  if (/^stt:/.test(ref || '')) notYours(ctx, `${who} ${what}`);
  for (const id of ids) markAddressed(ctx, id);
  ctx.namedTurn = { ids: [...ids], at: Date.now(), answered: new Set() };
  ctx.bus.emit('system', 'ROUTE', `${who} ${what}: one task each for ${named.join(', ')} (${parts ? 'S25 B333' : 'S23 B308'})`, { data: { fanout: true, to: [...ids], ref, ...(parts ? { each: true } : {}) } });
  const askOf = (id) => (parts?.[id] ? `${nameOf(ctx, id)}, your part: "${oneLine(parts[id], 2000)}"${ids.length > 1 ? ' (the others he named were asked for theirs)' : ''}` : text);
  return Promise.all(ids.map((id) => ctx.tasks.create({ ask: askOf(id), to: id, expects: { kind: 'other' }, addressedTurn: ref, ...(parts ? { parted: true, ...(/^stt:/.test(ref || '') ? { said: parts[id] } : {}) } : {}) }, ctx.humanId)
    .then((r) => r?.task || null).catch((e) => { ctx.bus.emit('system', 'ERROR', `asking ${nameOf(ctx, id)}: ${e.message}`); return null; })));
}
// S23 B314 (21 Dec, 11:37:15 to 11:37:20): "And then open up a web artifact of the con.live website." Conn's open_page
// failed; Conn then closed agenda item 3, started item 4 and asked Alpha and Codex "What should the conn.live homepage
// say?", his open-page words attached as theirs (Codex tried to open the page; the human: "I didn't talk to you, Codex. I
// talked to Conn"). A screen request (open a page, show or close the agenda, a panel, the board) asks for the screen and
// nothing else: the host's agenda moves and asks to agents in reply to it are refused (actions.mjs screenGuard).
const PAGE_ASK = /\b(?:open|show|pull up|bring up|put up|load|go to|navigate to|browse|visit)\b[^.?!]{0,60}?(?:\b(?:web ?page|page|site|website|url|link|web artifact|homepage|home page|tab)\b|https?:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|live|design|io|ai|app|dev|org|net|co|so|sh|xyz|me|tv)\b)/i;
// (a website by its address: never "the page" alone, which may be an agent's work)
const SITE_ASK = /\b(?:open|show|pull up|bring up|put up|load|go to|navigate to|browse|visit)\b[^.?!]{0,60}?(?:\b(?:web ?page|web ?site|homepage|home page|url)\b|https?:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|live|design|io|ai|app|dev|org|net|co|so|sh|xyz|me|tv)\b)/i;
const AGENDA_MOVE = /\b(?:next (?:item|topic|one|question)|move on|moving on|let'?s (?:start|begin|go to|do|move|talk|discuss)|(?:start|begin|close|open|finish|park|skip) (?:item|topic|number|point)\b|item (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b|close (?:it|this|that) (?:out|off)|we'?re done|done with (?:this|that|it|item)|wrap (?:it |this )?up|mark (?:it|this|that) (?:done|closed)|ask (?:the )?agents?|ask (?:him|her|them))\b/i;
// S23 review P2 (floor.mjs:1074): "Show the agenda and add a new item for pricing" was screen-only, so the agenda keeper's
// add was refused. Each clause of his words counts: an explicit agenda change (add, remove, rename, park an item; put
// something on the agenda) or an ask that is no screen change ("Open stripe.com and tell me what they charge") makes the
// turn more than a screen request. Work on a screen thing ("show me a diagram of the flow on the board") is work.
const AGENDA_EDIT = /\b(?:add|put|insert|create|remove|delete|drop|rename|reword|reorder|park|split|merge)\b[^.?!,;]{0,40}?\b(?:items?|topics?|points?)\b|\b(?:add|put|insert|remove|delete|drop|move|take)\b[^.?!,;]{0,40}?\b(?:to|on|onto|in|into|from|off)\s+(?:the\s+|our\s+)?agenda\b/i;
const WORK_WORDS = /\b(?:draw|sketch|diagram|chart|graph|draft|write|make|create|build|design|generate|compare|comparing|summari[sz]e|research|look (?:up|into)|find|analy[sz]e|explain|mock ?up|prototype)\b/i;
const workAsk = (x) => WORK_WORDS.test(String(x || '').replace(/\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\b\S*/gi, ' ')); // (an address is no word: "marver.design")
const clausesOf = (t) => sentencesOf(t).flatMap((x) => x.split(/\s*[,;]?\s+(?:and then|and also|and|then|but|also|plus)\s+(?=(?:please\s+)?[a-z]+\b)/i)).filter((x) => /[\p{L}\p{N}]/u.test(x));
/** S23 B314: his words ask only for a change on screen (a page, the agenda drawer, a panel, the clock), name no agent and
 *  move or change no agenda item; every clause that asks something asks for the screen (S23 review). */
// S24 B318 (21 Dec, 13:09:02 to 13:09:43): "now can you move to presentation?", "move it to panel now", "switch on
// recording", "add five minutes", "go back to working": the human testing the clock's dials, one ask after another. Each is a
// control of the room, never an agenda move: Conn's three close_item calls on the clock item in between were not his ask
// S24 review 19 (floor.mjs:1124-1132): any verb up to 25 characters before "presentation" matched, so "Please change the
// title of my presentation" and "Can you go over the presentation?" read as room controls and the agents' work was
// refused. Only an explicit switch of the floor: a verb, then where to ("to", "into", "onto", "on") the floor's name
// ("move it to panel", "switch over to presentation mode", "go back to working"), or "back to" it.
const FLOOR_NAME = String.raw`(?:presentation|panel|working)(?:\s+(?:mode|floor|session))?`;
export const ROOM_CONTROL = new RegExp(String.raw`\b(?:move|switch|go|change|set|put|turn|get)\b(?:\s+(?:it|us|this|things|everything|the (?:room|floor|mode)|over|now|back|please))*\s+(?:to|into|onto|on)\s+(?:the\s+)?${FLOOR_NAME}\b|\bback to (?:the\s+)?${FLOOR_NAME}\b|\b(?:switch|turn)\s+(?:on|off)\s+(?:the\s+)?recording\b|\b(?:start|stop)\s+recording\b|\brecording\s+(?:on|off)\b|\b(?:add|take off|give (?:us|me))\s+(?:\w+\s+)?(?:more\s+)?minutes?\b`, 'i');
export function screenOnly(ctx, text) {
  const t = heardFloor(text).replace(/[’]/g, "'"); // (S24 review 20: "close the paddle" is the panel here too)
  if (!t.trim() || AGENDA_MOVE.test(t) || AGENDA_EDIT.test(t) || groupAsks(t)) return false;
  const h = hostOf(ctx)?.id;
  if (agentsNamed(ctx, t).some((id) => id !== h && namedAsAgent(member(ctx.config, id), t))) return false;
  const screen = (x) => (SCREEN_ASK.test(x) || PAGE_ASK.test(x) || ROOM_CONTROL.test(x)) && !workAsk(x);
  const asks = clausesOf(t).filter((x) => asksSomething(x) || screen(x)); // ("Pull up the whiteboard." asks)
  return asks.length > 0 && asks.every(screen);
}
/** Record who the turn that just joined ctx.humanTurns was for (its own words, else what it inherited). */
export function noteTurnTarget(ctx, text, to) {
  const h = ctx.humanTurns?.at(-1);
  if (h && h.text === String(text || '').trim()) h.to = to ?? null;
}
/** B157 (15 Dec 14:56:58, the Alpha room): the agent the human's latest turn was for, not the host: the one it was routed
 *  or carried to (its ctx.humanTurns record), else, while its tour waits paused for him, the presenter whose line was the
 *  last heard before it ("Paused on slide five. Go ahead, I'm listening." then his decision). null: the host's (named,
 *  or nobody's). Its answer is that agent's: the host's bookkeeping for it is said by nobody. */
export function turnFor(ctx, now = Date.now(), h = ctx.humanTurns?.at(-1)) {
  const hid = hostOf(ctx)?.id;
  if (!h || now - h.at > ADDRESSEE_MS || namesHost(ctx, h.text) || toRoom(h.text)) return null;
  if (h.to && h.to !== hid && member(ctx.config, h.to)?.kind === 'agent') return h.to;
  const w = ctx.walk?.state?.();
  if (!w || (w.status !== 'paused' && w.status !== 'waiting')) return null;
  const heard = heardLine(ctx);
  const last = [...(ctx.bus.recent || [])].reverse().find((e) => (Date.parse(e.ts) || 0) < h.at && e.src !== ctx.humanId && heard(e));
  return last?.src === w.by ? w.by : null;
}
/** B157 review: a line the human heard, by the room's record: a clip that started, a host line nobody muted, or a line
 *  issued (VOICE: issuance, not playback) whose clip was never dropped or cut before it was heard. The room's holding
 *  lines are not anyone's words. -> (event) => boolean */
export function heardLine(ctx, recent = ctx.bus?.recent || []) {
  const hid = hostOf(ctx)?.id; const unheard = ctx.rtState?.preempted;
  const lost = new Set(recent.filter((e) => e.tag === 'CLIP' && e.data?.url && (e.data.status === 'dropped' || (e.data.status === 'cut' && (e.data.heard_ms ?? 0) < HEARD_MS))).map((e) => e.data.url));
  return (e) => (e.tag === 'VOICE' && !e.data?.holding && !(e.data?.url && lost.has(e.data.url)))
    || (e.tag === 'CLIP' && (e.data?.status === 'started' || e.data?.status === 'played') && !lost.has(e.data?.url))
    || (e.tag === 'SAY' && e.src === hid && !(e.data?.response_id && unheard?.has?.(e.data.response_id)));
}
/** The steer for that turn, sent before the host replies (a reply nobody heard yet is redone with it, the app's steer
 *  rule; marked `route`, so a director's own room.hold still waits for the director): for a question or request, hand
 *  the agent the floor and say nothing; for anything else, say nothing. Nothing when the agent already holds the floor,
 *  someone else presents, the room is quiet, or the agent is paused or at its model limit (the host answers, as ever).
 *  `start`: when its speech began; a transcript that lands after a newer one's steer does not override it (B120
 *  review: on the call a remark's transcript came 0.5 s after the question's). -> { to, hand } or null */
export function steerToAddressee(ctx, to, said = '', { start = Date.now(), item = null } = {}) {
  // B124 review: an older remark, transcribed after he began again, steers nothing (its "say nothing" would silence the
  // answer to his newer turn); an older question still hands its agent the floor
  if (lateTurn(ctx, item) && !asksSomething(said)) return null;
  const p = member(ctx.config, to);
  if (!p || p.paused || cannotAnswer(ctx, to) || isQuiet(ctx)) return null;
  // B145: a reply to its answer, even while that answer still plays (its line holds the floor), unless a tour runs or an
  // answer of its for the floor is still on its way (his words are for that one)
  if (!asksSomething(said) && !ctx.walk?.running?.() && !(ctx.floor && !ctx.floor.auto && ctx.floor.to !== to) && start >= (ctx.steeredFrom || 0)
    && !(ctx.tasks?.list?.({ open: true }) || []).some((t) => t.to === to && t.floor) && repliesTo(ctx, to, said)) {
    ctx.steeredFrom = start;
    return roomHand(ctx, to, `${ctx.names?.human || 'the human'} replied to ${nameOf(ctx, to)}'s answer`, { reply: true });
  }
  if (ctx.floor?.to === to) return null; // its turn already: the host is gated
  if ((ctx.floor && !ctx.floor.auto) || ctx.walk?.running?.()) return null; // someone presents: his words are theirs
  markAddressed(ctx, to); // its line may be said aloud, and it is waited for (B120 (b))
  if (start < (ctx.steeredFrom || 0)) return null; // an older utterance, transcribed late: the newer one's steer stands
  ctx.steeredFrom = start;
  const name = nameOf(ctx, to);
  const hand = asksSomething(said);
  const text = hand ? `This is for ${name}: hand_floor to ${name}, say nothing yourself.` : `This was for ${name}, not you: say nothing.`;
  ctx.bus.emit('system', 'STEER', `[no] ${text}`, { data: { text, respond: 'no', addressee: to, hand, auto: true } });
  if (hand) ctx.steeredTurn = { to, turnAt: ctx.lastHuman?.at || 0 }; // its hand-off is this turn's own task (floor.hand, B57 twins)
  // B124 (12 Dec 15:52:08): told to say nothing, Conn said "Got it, I'm staying out of this one". Its reply to this turn,
  // being made or about to be, is stopped before anyone hears it (his speaking again, or his next turn, lifts it)
  else dropReply(ctx, `${ctx.names?.human || 'the human'} was talking to ${name}`);
  try { ctx.inject?.(ctx.sysItem(`[DIRECTOR] ${text}\n(Private steering. Act on it; never read it out or mention a director.)`), 'no', { steer: true, route: true }); } catch { /* a full inject queue */ }
  return { to, hand };
}

// B145 (15 Dec 12:09:22): "Hey dumdum, actually we should have designed this frame to work on the phone", said right
// after Codex's answer, asked nothing, so it was only "for Codex, not you: say nothing", and Codex never heard it. A turn
// with something in it, going on with the answer of the agent that just spoke, is that agent's: the room hands it the
// floor itself (steerToAddressee, roomHand: its task carries his last turns). What follows an agent's answer. REPLY_MS: how long after its last line ended (or while it still plays) a turn
// that names nobody, said to it, is a reply to it. Thanks and acknowledgements alone are not: they ask for nothing
export const REPLY_MS = 30_000;
const ACK = /^(?:(?:ok(?:ay)?|yes|yeah|yep|yup|no|nope|sure|right|alright|all right|great|good|cool|nice|perfect|awesome|sweet|lovely|wow|oh|ah|hmm+|uh+|um+|interesting|exactly|indeed|true|correct|fair(?: enough)?|got it|understood|makes sense|sounds good|i see|thanks|thank you(?: (?:so|very) much)?|that'?s (?:great|good|fine|right|it|true|correct|perfect|nice|cool))\s*)+$/i;
/** The turn goes on with what `to` (a named agent, not the director) just said: its line ended within REPLY_MS (or is
 *  playing), and the turn says something (four words or more besides thanks and acknowledgements) */
export function repliesTo(ctx, to, said, now = Date.now()) {
  if (to === ctx.directorId) return false; // the director follows every turn: its remarks stay context (B120)
  const last = ctx.lastSpoken;
  const playing = [...(ctx.liveClips?.values() || [])].some((l) => l.who === to);
  if (!playing && !(last?.who === to && now - last.at <= REPLY_MS)) return false;
  const clauses = String(said || '').replace(/[’]/g, "'").split(/[.!?,;:]+/).map((c) => c.trim()).filter((c) => /\p{L}/u.test(c));
  const words = clauses.filter((c) => !ACK.test(c)).join(' ').split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
  return words >= 4;
}
// B145 (15 Dec 12:10:20): "Codex." alone made nothing (no ask after the name, nobody steered); Conn said "I'm staying
// out of the way so Codex can answer directly." A bare name is a summons: what may stand around it says nothing more
const SUMMON_WORDS = new Set("hey hi hello yo ok okay so and oh ah um uh hmm hmmm please now then well right dear buddy mate you there are your turn over to".split(' '));
/** The agent a turn only calls by name ("Codex.", "Hey Codex?", "Codex, you there?"): one agent that can hold the floor
 *  and is not paused, and nothing else said. null: anything else. */
export function summoned(ctx, text) {
  const t = String(text || '').replace(/[’]/g, "'");
  const ids = agentsNamed(ctx, t);
  if (ids.length !== 1 || namesHost(ctx, t)) return null;
  const p = member(ctx.config, ids[0]);
  if (!canHoldFloor(ctx, p) || p.paused || cannotAnswer(ctx, p.id)) return null;
  let rest = t;
  for (const n of [p.name, ...(p.aliases || [])].filter(Boolean)) rest = rest.replace(new RegExp(`(^|[^\\p{L}\\p{N}])@?${esc(n)}(?![\\p{L}\\p{N}])`, 'giu'), '$1 ');
  const words = rest.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  return words.length <= 4 && words.every((w) => SUMMON_WORDS.has(w)) ? p.id : null;
}
/** B145: the room itself hands `to` the floor for his turn (floor.hand as the host: a named agent's task carries his last
 *  turns), and the host is told to say nothing. -> { to, hand: true, room: true } */
export function roomHand(ctx, to, why, extra = {}) {
  const name = nameOf(ctx, to);
  markAddressed(ctx, to);
  ctx.steeredTurn = { to, turnAt: ctx.lastHuman?.at || 0 }; // its floor task is this turn's own (B120)
  if (ctx.floor?.to === to) ctx.floor.by = to; // (still saying its answer: this hand-off is a new ask, not that one again)
  const text = `This is for ${name}: the room handed ${name} the floor. Say nothing yourself.`;
  ctx.bus.emit('system', 'STEER', `[no] ${text}`, { data: { text, respond: 'no', addressee: to, hand: true, auto: true, room: true, why, ...extra } });
  dropReply(ctx, `${ctx.names?.human || 'the human'} was talking to ${name}`);
  try { ctx.inject?.(ctx.sysItem(`[DIRECTOR] ${text}\n(Private steering. Act on it; never read it out or mention a director.)`), 'no', { steer: true, route: true }); } catch { /* a full inject queue */ }
  Promise.resolve().then(() => ctx.handFloor?.(to, why)).catch((e) => ctx.bus.emit('system', 'ERROR', `handing ${name} the floor: ${e.message}`));
  return { to, hand: true, room: true, ...extra };
}

const QUIET_WORDS = /\b(quiet|shush|hush|silence|stop talking|be still)\b/i;
const LOUD = /\byou can (talk|speak) again\b/i;

/** A human turn (spoken or typed): who it names, quiet mode on or off, the floor back to the voice, and requests the
 *  conversation moved past (their lines go to the chat). */
/** B153: a spoken turn's place in his speech (its item, when its speech began, the silence before it) */
const spoken = (ctx, item) => { const st = item ? ctx.turns?.starts?.get?.(item) : null; return item ? { item, ...(st ? { start: st.at, gap: st.gap } : {}) } : {}; };
/** `to`: whom the caller resolved the turn to be for (B154: "send it to Alpha" after asking Claude is Claude's) */
export function onHumanTurn(ctx, text, { item = null, typed = false, to = null } = {}) {
  const t = String(text || '');
  // B286 (Test 8, 20:18:52, "no panel please. This is a presentation."): his words set the room's dials at once,
  // before anything else reads the turn (a panel seam or another agent's line never gets in after them)
  try { roomOnWords(ctx, t); } catch { /* the turn goes on */ }
  const named = noteAddressed(ctx, t);
  // B144: "everyone", "all of you", "guys": every agent is spoken to (an agent's room.say is addressed, not chat)
  if (groupCall(t)) for (const p of ctx.config.participants || []) if (p.kind === 'agent') markAddressed(ctx, p.id);
  const who = ctx.names?.human || 'the human';
  ctx.dropReply = null; // a reply dropped for his last turn is not this one's (a typed turn has no speech start to lift it)
  // B124: a turn that is only a stop: all speech stops (unless a newer turn has begun since: its answer stands), the tour
  // pauses on its step, nobody's task or steer; typed, the tab is told to stop too (spoken, it acts on the same final)
  if (stopCommand(ctx, t)) {
    const turns = (ctx.humanTurns ??= []); turns.push({ text: t.trim(), at: Date.now(), ...spoken(ctx, item) }); if (turns.length > HUMAN_KEPT) turns.splice(0, turns.length - HUMAN_KEPT);
    if (lateTurn(ctx, item)) return Object.assign(named, { control: true, stop: true, late: true }); // nothing of the newer turn changes
    {
      stopSpeaking(ctx, `${who} said stop`);
      const w = ctx.walk?.state?.();
      // (B155 review: a tour already paused, by his voice cutting its line, is told too: his stop is his own hold)
      if (w && (w.status === 'playing' || w.status === 'starting')) { try { ctx.walk.control('pause', { by: ctx.humanId }); } catch { /* ended meanwhile */ } }
      else if (w && (w.status === 'paused' || w.status === 'waiting')) ctx.walk.holdHis?.('pause');
      if (typed) ctx.bus.push('ui', { stop: true, by: 'system', reason: `${who} said stop` });
      ctx.bus.emit(ctx.humanId || 'system', 'UI', `${who} said stop: every voice stopped, the waiting lines dropped`, { data: { stop: true, spoken: !typed } });
    }
    if (callsHost(ctx, t) && QUIET_WORDS.test(t)) setQuiet(ctx, true, ctx.humanId);
    ctx.namedTurn = null;
    endPermit(ctx);
    return Object.assign(named, { control: true, stop: true });
  }
  // a call-off is not an ask ("Claude, never mind" became a new task for Claude): what it means is withdrawn here, and the
  // caller stops the work (tasks.stop) and routes the turn nowhere. Before the tour's own words, unless it is one of them
  const off = calledOff(ctx, t);
  const consumed = !!off?.only && !/^\W*(shush|hush)\b/i.test(t) && !(ctx.walk?.running?.() && callOff(ctx, t).hush);
  const call = () => { for (const id of off.ids) { ctx.walk?.takeBack?.(id); withdrawAnswer(ctx, id, `${who} called it off`); } return off.voice ? [] : off.ids; };
  if (off?.unclear && off.only) { // which one? Nothing is stopped, and he sees why
    const list = off.unclear.slice(0, 4).map((o) => `${nameOf(ctx, o.who)}: "${o.ask.length > 70 ? `${o.ask.slice(0, 68).trimEnd()}...` : o.ask}"`).join(', ');
    ctx.chatPost?.({ who: 'system', via: 'chat', text: `Nothing was stopped: more than one answer is on its way (${list}). Say which one to drop.` });
  }
  if (consumed && !callsHost(ctx, t)) {
    const ids = call();
    if (off.named.length) dropReply(ctx, `${who} called it off`); // said to an agent: nobody has anything to add
    if (ids.length || off.named.length || off.unclear) { ctx.humanTurns = [...(ctx.humanTurns || []), { text: t.trim(), at: Date.now(), ...spoken(ctx, item) }].slice(-HUMAN_KEPT); endPermit(ctx); return Object.assign(named, { cancelled: ids }); }
  }
  // a walkthrough running (walkthrough.mjs): "next", "back", "go to slide five" steer it here, with no model round
  // trip; such a turn is consumed (no handoff, no reply), and the floor stays with the presenter
  const presenter = ctx.walk?.running?.() ? ctx.walk.state()?.by : null; // (review: a control may end the tour now)
  // S20 review (P1): "Over to you, Codex" while Alpha presents: the tour hands Codex the floor at once, and the floor's
  // presentation check must already see that he asked Codex (this turn), not his turn before
  { const pulled = (to ? [to] : named.filter((id) => namedAsAgent(member(ctx.config, id), t))); if (pulled.length) ctx.namedTurn = { ids: [...pulled], at: Date.now(), answered: new Set() }; }
  const tour = ctx.walk?.onHuman?.(t) || null;
  // B131: whom he is talking to now, by the tour's reckoning (the presenter after a control or a question about its
  // page); a consumed control is on record too (review: after "Claude, check the dates." then "Next.", the turn after
  // the tour is not Claude's)
  const running = ctx.walk?.running?.();
  const tourTo = running ? ctx.walk.addressee() ?? null : tour === 'control' ? presenter ?? ctx.walk?.state?.()?.by ?? null : undefined;
  if (tour === 'control') {
    if (t.trim()) { const turns = (ctx.humanTurns ??= []); turns.push({ text: t.trim(), at: Date.now(), to: tourTo, ...spoken(ctx, item) }); if (turns.length > HUMAN_KEPT) turns.splice(0, turns.length - HUMAN_KEPT); }
    return Object.assign(named, { control: true, tourTo });
  }
  // what the tour made of it ('task', 'routed', 'joins': the presenter's, another agent's, the rest of that agent's ask;
  // null: the host's, or context)
  if (tourTo !== undefined) Object.assign(named, { tour, tourTo });
  // B154 (15:09:03, "the Alpha Academy session?"): a product named after an agent is no call to it, and no agent's
  // answer waits for it (namedAsAgent); his words naming nobody as an agent are for whom his last turns spoke to
  const called = to ? [to] : named.filter((id) => namedAsAgent(member(ctx.config, id), t));
  const wordsFor = called.length ? called : namesHost(ctx, t) || toRoom(t) || roomQuestion(ctx, t) ? [] : [inheritedAddressee(ctx)].filter(Boolean); // (B185 review: a room question is the host's here too)
  ctx.namedTurn = called.length ? { ids: [...called], at: Date.now(), answered: new Set() } : null;
  if (t.trim()) { const turns = (ctx.humanTurns ??= []); turns.push({ text: t.trim(), at: Date.now(), ...spoken(ctx, item) }); if (turns.length > HUMAN_KEPT) turns.splice(0, turns.length - HUMAN_KEPT); }
  const toHost = callsHost(ctx, t); // talking about the host is not talking to it (B89)
  endPermit(ctx); // a typed turn has no speech start
  const quietCmd = /^\W*(shush|hush)\b/i.test(t) || (toHost && QUIET_WORDS.test(t));
  const wasGated = voiceGated(ctx); // its auto-response was off: the app starts the reply when it is let in
  if (quietCmd) {
    setQuiet(ctx, true, ctx.humanId);
    // "Conn, shush, I want the director to talk to me": the rest of the turn is an ask the voice acts on (silently)
    const rest = t.replace(QUIET_WORDS, ' ').replace(/^\W*(shush|hush)\b/i, ' ');
    const left = [hostOf(ctx)?.name, ...(hostOf(ctx)?.aliases || [])].filter(Boolean).reduce((s, n) => s.replace(new RegExp(esc(n), 'ig'), ' '), rest).split(/\s+/).filter((w) => /\p{L}/u.test(w));
    // (the quiet push cancels any reply already starting, so the app asks for a fresh one that has heard [QUIET])
    if (left.length > 3) permitVoice(ctx, 'asked something along with quiet', { answer: true });
  // B63: a quiet the director (or an agent) set is "silent unless named": naming the host lets it answer that turn
  // (the permit below) and the quiet holds; only "you can talk again" or turning it off lifts it
  } else if (isQuiet(ctx) && (LOUD.test(t) || (toHost && !quietHeld(ctx)))) setQuiet(ctx, false, ctx.humanId);
  if (toHost && ctx.floor) releaseFloor(ctx, `${ctx.names?.human || 'the human'} spoke to ${nameOf(ctx, hostOf(ctx)?.id)}`);
  if (toHost && !quietCmd && wasGated) permitVoice(ctx, 'named by the human', { answer: true });
  if (off?.ids.length) named.stopped = call(); // called off, and something else asked in the same breath
  let yields = false;
  for (const r of [...requests(ctx)]) {
    // B154 (15:09:58): his newest words are for this agent (named, or going on with what he asked it): the answer it
    // queued is the answer to them, never held "until his last words are answered"
    if (wordsFor.includes(r.who)) { if (r.cut) r.after = Date.now() + YIELD_MS; continue; }
    // B88: an answer he asked for stays in line; the reply to what he just said goes first
    if (waited(ctx, r)) { r.after = Date.now() + YIELD_MS; yields = true; } else dropRequest(ctx, r, 'the conversation moved on');
  }
  if (yields) {
    emit(ctx, 'system', 'yield', `${requests(ctx).filter((r) => waited(ctx, r)).map((r) => nameOf(ctx, r.who)).join(', ')}: the answer ${who} asked for waits until his last words are answered`, {}, {});
    // the host's own reply was off while the request gated it: it answers now, unless his words were for an agent
    if (wasGated && !ctx.floor && !named.length && !isQuiet(ctx)) ctx.bus.push('floor', { kind: 'permit', why: 'his newer words first', ms: YIELD_MS, answer: true, state: floorState(ctx) });
    scheduleWake(ctx);
  }
  return named;
}

/** What an answer's clip came to (realtime.mjs, conn.clip), by the id on its VOICE line:
 *  'heard' (settled), 'again' (nobody heard it: it goes back in line), 'stopped' (Stop: over), 'other' (another playing of
 *  the same answer is the live one), null (not an answer he waits for, or tried SAY_AGAIN_MAX times: the usual way). */
export const SAY_AGAIN_MAX = 3;
export const PICKUP_WAIT_MS = 6_000; // a cut that brought no words: the app picks the same line up again itself (B93) in this time
export function answerFate(ctx, { id, url, status, heard_ms = 0, reason = null, text = '' }) {
  if (ctx.stoppedClips?.has(url)) return id && !(status === 'played' || heard_ms >= HEARD_MS) ? 'stopped' : null; // ended by Stop, however late its report
  const o = owed(ctx, id); if (!o) return null;
  if (status === 'played' || (status === 'cut' && heard_ms >= HEARD_MS)) { dropRetry(ctx, url); answerHeard(ctx, id); const done = (ctx.saidBy ??= new Map()); done.set(id, url); if (done.size > 100) done.delete(done.keys().next().value); return 'heard'; }
  if (reason === 'replaced') { o.line = null; return null; }
  // B132 (15 Dec, 08:16:00): Codex's headlines were dropped as "the human has moved on since" and said anyway 20 s later. A
  // line he moved on from goes to the chat (realtime.mjs) and is never rendered and said again
  if (o.line && o.line !== url) return 'other';
  if (reason === 'overtaken') { answerHeard(ctx, id); return null; }
  if (sayAgain(ctx, { id, text, url, cut: status === 'cut' })) return 'again';
  answerHeard(ctx, id);
  return null;
}
/** The line goes back in line, for after he has stopped. `cut`: his sound cut it. If it brought no words the app picks the
 *  clip up by itself, so the retry first gives it the time to (lineResumed takes the retry back). */
export function sayAgain(ctx, { id, text, url = null, cut = false }) {
  const o = owed(ctx, id);
  if (!o || ctx.live?.() === false || ctx.floorClosed || (o.again += 1) > SAY_AGAIN_MAX) return false;
  const talking = !!ctx.humanTalkingAt;
  const after = Date.now() + (talking ? 60_000 : cut ? PICKUP_WAIT_MS : YIELD_MS); // a long turn: his stop wakes it
  const line = { text, replace: false, again: true, answers: id, src: url };
  o.line = 'waiting';
  const had = requests(ctx).find((r) => r.who === o.who);
  if (had) { had.lines.push(line); if (!had.answers.includes(id)) had.answers.push(id); Object.assign(had, { after: Math.max(had.after || 0, after), parked: had.parked || talking, cut: had.cut || cut }); }
  else { requests(ctx).push({ who: o.who, at: Date.now(), why: 'the answer nobody heard yet', lines: [line], answers: [id], after, parked: talking, cut }); emit(ctx, o.who, 'requested', `${nameOf(ctx, o.who)} says again what nobody heard, when the room is free`, { who: o.who, line: true, again: true }, { who: o.who }); }
  scheduleWake(ctx);
  return true;
}
/** The retry of this clip is taken back: it plays, or played, after all */
function dropRetry(ctx, url) {
  for (const r of [...requests(ctx)]) {
    const left = r.lines.filter((l) => !l.src || l.src !== url);
    if (left.length === r.lines.length) continue;
    r.lines = left; r.answers = r.answers.filter((id) => left.some((l) => l.answers === id));
    if (!left.length) { ctx.floorRequests = requests(ctx).filter((x) => x !== r); emit(ctx, r.who, 'withdrawn', `${nameOf(ctx, r.who)}'s line plays after all: it is not said twice`, { who: r.who }); }
  }
}
/** The app picked the cut clip up where it stopped: that one is the answer, and any other playing of it is not. */
export function lineResumed(ctx, id, url) {
  const cancel = (x) => ctx.bus.push('walkthrough', { walkthrough: ctx.walk?.state?.() || null, cancel: x });
  const said = ctx.saidBy?.get(id);
  if (said && said !== url) return cancel(url); // too late: he has heard the answer, said again, in full
  const o = owed(ctx, id); if (!o) return;
  const other = o.line && o.line !== url && o.line !== 'waiting' ? o.line : null;
  if (other && ctx.liveClips?.get(other)?.started) return cancel(url); // the retry is being heard: this one gives way
  dropRetry(ctx, url);
  if (other) cancel(other);
  o.line = url;
}

/** B63: quiet set by the director or an agent (not the human, not the voice itself) holds when the host is named */
export const quietHeld = (ctx) => isQuiet(ctx) && !!ctx.state?.quiet_held;
export function setQuiet(ctx, on, by = null) {
  const held = !!on && !!by && by !== ctx.humanId && member(ctx.config, by)?.kind === 'agent';
  if (isQuiet(ctx) === !!on) {
    // already quiet: the director making it "silent unless named" hardens the human's quiet (no second [QUIET] line)
    if (on && held && !ctx.state.quiet_held) { ctx.state.quiet_held = true; ctx.saveState?.(); }
    return false;
  }
  ctx.quiet = on ? { since: Date.now(), by } : null;
  if (on) ctx.voicePermitUntil = 0; // an earlier permit does not outlive the ask to be quiet
  ctx.state.quiet = !!on; ctx.state.quiet_held = held; ctx.saveState?.();
  const hn = nameOf(ctx, hostOf(ctx)?.id);
  const human = ctx.names?.human || 'the human';
  emit(ctx, by || 'system', on ? 'quiet' : 'loud', on ? `${hn} is listening quietly: it speaks when named${held ? ' (and stays quiet after)' : ''}, or for a result ${human} asked for` : `${hn} may speak again`, { by, ...(on ? { held } : {}) }, {});
  const quietLine = held
    ? `[QUIET] Silent unless named (set by ${nameOf(ctx, by)}). Say nothing on every turn, however long the pause, until ${human} says your name; then answer that one turn in a line and go silent again. Naming you does not lift it: only "you can talk again" or ${human} turning it off does. A result ${human} asked for may be given in one line.`
    : `[QUIET] ${human === 'the human' ? 'The human' : human} asked you to listen quietly. Do not speak on ordinary turns. Speak only when they say your name, or to give them a result they asked for. "You can talk again" or your name lifts it.`;
  try { ctx.inject?.(ctx.sysItem(on ? quietLine : `[QUIET OFF] You may speak on ordinary turns again.`), 'no'); } catch { /* a full inject queue: the gate still holds */ }
  return true;
}

/** A clip's final fate: whoever waits on it hears it (a walkthrough's next line, contract: the room block), and a
 *  one-line stick goes back once its lines are done. */
export function onClipFate(ctx, url, status = 'played', heardMs = null) {
  const l = ctx.liveClips?.get(url);
  if (l) { ctx.liveClips.delete(url); if (status !== 'dropped') { ctx.lastSpoken = { id: l.id, who: l.who, at: Date.now() }; noteHeard(ctx); } }
  const w = ctx.clipWaiters?.get(url);
  if (w) { ctx.clipWaiters.delete(url); for (const fn of w) fn(status); }
  onFate(ctx, url, status, heardMs);
  return !!w;
}
function onFate(ctx, url, status = 'played', heardMs = null) {
  const f = ctx.floor;
  if (!f?.clips?.has(url)) return;
  // (heard_ms unknown on a cut: not heard, as answerFate)
  if (!f.acks?.has(url) && (status === 'played' || (status === 'cut' && Number(heardMs ?? 0) >= HEARD_MS))) f.heard = true;
  f.clips.delete(url); f.lens?.delete(url); f.acks?.delete(url);
  if (f.clips.size || f.pending) { armHold(ctx); armFollow(ctx, f, url); return; }
  if (f.auto) releaseFloor(ctx, 'its line is done');
  else if (f.releasing) releaseFloor(ctx, `${f.releasing}, its line is done`);
  else if (answeredFloor(ctx, f)) releaseFloor(ctx, 'its answer is done');
  else armFollow(ctx, f, url);
}
// B255 (17 Dec, Test 6, 16:12:46 to 16:13:06): the director's line ended, its next one waited unplayed behind the human, and
// the director held the floor 22 s (diagnose floor-held) while he talked and nobody could answer him. A director that
// holds the floor after a line of its ended, with no line of its own playing FOLLOW_MS later (a next line not started,
// one still being made or held behind his turn, or nothing at all), gives the floor back: its lines still play when the
// room is free, and a later line of its takes a stick again. Never during its own walkthrough (a tour holds the floor
// between pages by design).
export const FOLLOW_MS = 3_000;
// S21 B300 (19 Dec 16:48:52 to 16:49:23): Alpha, an attached agent, paused its own tour to build a new deck, said one line
// ("The five slides are on the canvas now...") and kept the floor 31 s while it built: its paused tour held it. B255 now
// covers an attached agent as it does the director, and a line said beside its own paused or waiting tour (not one of the
// tour's lines) gives the floor back as any line does: the task stays its own, and the tour takes the floor again when it
// plays on. A tour that plays, or one of its own lines between its pages, still holds the floor by design.
const ENDED = ['done', 'stopped', 'ended', 'failed'];
const attachedAgent = (ctx, id) => !!id && id !== ctx.directorId && member(ctx.config, id)?.kind === 'agent' && !!ctx.tasks?.attached?.(id);
function tourHolds(ctx, f, url) {
  const w = ctx.walk?.state?.();
  if (!w || w.by !== f.to || ENDED.includes(w.status)) return false;
  if (f.to === ctx.directorId) return true; // (B255 as built: the director's own tour holds it, whatever its state)
  return !(w.status === 'paused' || w.status === 'waiting') || (!!url && !!ctx.walk?.owns?.(url));
}
function armFollow(ctx, f, url = null) {
  if (!f || !(f.to === ctx.directorId || attachedAgent(ctx, f.to))) return;
  // (S21 review P2) a tour line that followed takes the floor back for the tour: a release armed by an earlier line is off
  if (tourHolds(ctx, f, url)) { clearTimeout(ctx.floorFollow); ctx.floorFollow = null; return; }
  clearTimeout(ctx.floorFollow);
  const ms = ctx.followMs ?? FOLLOW_MS;
  ctx.floorFollow = setTimeout(() => {
    ctx.floorFollow = null;
    if (ctx.floor !== f) return;
    if (tourHolds(ctx, f, null)) return; // (S18 review P2: a walkthrough it started or resumed meanwhile holds the floor by design)
    if ([...f.clips].some((u) => ctx.liveClips?.get(u)?.started)) return; // its next line is playing: it still speaks
    releaseFloor(ctx, `no line of its followed within ${Math.round(ms / 100) / 10} s: the room is free (${f.to === ctx.directorId ? 'B255' : 'B300'})`);
  }, ms);
  ctx.floorFollow.unref?.();
}
/** B146 (15 Dec 12:07:13 to 12:08:55): the host handed Claude the floor while Claude's one line was playing; that stick
 *  became a held one, and two more one-line answers later it was still Claude's: Planner's tour stopped ("the floor stayed
 *  busy") and Codex's answer waited 40 s for a manual floor.release. A handed stick is for an answer: once its holder has
 *  spoken, every line of it has played or been dropped, nothing of it is being made, no tour of its own runs and no answer
 *  it was handed the floor for is still being prepared, it goes back. A later line of its gets a one-line stick, as any. */
export function answeredFloor(ctx, f = ctx.floor) {
  if (!f?.handed || !f.spoke || f.clips?.size || f.pending) return false;
  const w = ctx.walk?.state?.();
  if (w && w.by === f.to && w.status !== 'done' && w.status !== 'stopped') return false;
  return !preparing(ctx, f.to);
}
/** The holder gives the floor back. While its line still plays, the stick stays with it until the clip's fate
 *  (9 Dec: Alpha released the moment its clip started, and its status was cut off after 20 s). */
export function finishFloor(ctx, why) {
  const f = ctx.floor;
  if (!f) return false;
  if (f.clips?.size || f.pending) { f.releasing = why; armHold(ctx); return 'after_line'; }
  return releaseFloor(ctx, why);
}
/** B290: lines the holder no longer waits for (a tour that ended: its lines are done, cut, or never reached a tab) */
export function forgetClips(ctx, urls) {
  const f = ctx.floor;
  for (const u of urls) {
    ctx.liveClips?.delete(u); // (review: a retired line no longer counts as playing: repliesTo, armAnswerWatch)
    if (f?.clips) { f.clips.delete(u); f.lens?.delete(u); }
  }
}
/** A line the holder issued (VOICE): tracked until its fate. */
export const clipMsOf = (text) => Math.round((String(text || '').trim().split(/\s+/).filter(Boolean).length / 2.3) * 1000);
export function onClipIssued(ctx, by, url, text = '', { ack = false, answers = null, again = false, task = null } = {}) {
  if (!ack) { const live = (ctx.liveClips ??= new Map()); live.set(url, { who: by, id: answers || null, ...(task ? { task } : {}), at: Date.now() }); if (live.size > 50) live.delete(live.keys().next().value); } // out now, until its fate
  const o = owed(ctx, answers); if (o) o.line = url;
  if (!ack) ctx.namedTurn?.answered.add(by); // its answer is out: the others may go after it (B56)
  if (ctx.floor?.to !== by) return;
  if (ctx.floorFollow && ctx.walk?.owns?.(url)) { clearTimeout(ctx.floorFollow); ctx.floorFollow = null; } // (S21 review P2: its tour speaks again)
  if (!again) ctx.floor.retry = false; // B131 review: a fresh line of its own: no longer a stick held only to say a line again
  ctx.floor.spoke = true;
  ctx.floor.clips.add(url);
  if (ack) (ctx.floor.acks ??= new Set()).add(url); // an "On it." answers nothing (noteAnswered)
  ctx.floor.clipMs = Math.max(ctx.floor.clipMs || 0, clipMsOf(text));
  (ctx.floor.lens ??= new Map()).set(url, clipMsOf(text));
  armHold(ctx);
}

/** B66: a line is issued while its audio is still coming in. Now it is whole, its real length is known, and the hold is
 *  counted from here, as it was when a line was only issued whole. */
export function onClipWhole(ctx, url, ms) {
  const f = ctx.floor;
  if (!f?.clips?.has(url)) return;
  f.clipMs = Math.max(f.clipMs || 0, Math.round(ms));
  f.lens?.set(url, Math.round(ms));
  armHold(ctx);
}

/** The holder is still busy (a walkthrough waiting for the human): its held stick does not go back as idle yet. */
export function touchFloor(ctx, who) { if (ctx.floor?.to === who && !ctx.floor.auto) { ctx.floor.spoke = true; armHold(ctx); } }

/** Wait for a clip's final fate (played | cut | dropped); after `ms` with none (no tab is playing), 'timeout'. A clip
 *  still growing (B66) starts that clock when it is whole. */
export function waitClip(ctx, url, ms = AUTO_HOLD_MS) {
  return new Promise((resolve) => {
    const map = (ctx.clipWaiters ??= new Map());
    const list = map.get(url) || []; map.set(url, list);
    let timer; let over = false;
    const start = () => { if (over) return; timer = setTimeout(expire, ms); timer.unref?.(); };
    function expire() { const l = map.get(url); if (l) { const i = l.indexOf(done); if (i >= 0) l.splice(i, 1); if (!l.length) map.delete(url); } resolve('timeout'); }
    function done(status) { over = true; clearTimeout(timer); resolve(status); }
    list.push(done);
    const clip = growing(ctx, url);
    if (clip) clip.whole.then(start, start); else start();
  });
}

/** Take the stick for several lines (a walkthrough, an answer the host handed the floor for): held already, free now,
 *  or granted within `waitMs` after a request. false: the floor stayed busy, or the request was dropped (the
 *  conversation moved on). A one-line stick it already had becomes a held one. */
export async function holdFloor(ctx, who, why = null, opts = {}) {
  const { waitMs = owed(ctx, opts.answers) ? OWED_WAIT_MS + 5_000 : REQUEST_STALE_MS } = opts;
  if (ctx.floorClosed || ctx.live?.() === false) return false;
  if (ctx.floor?.to === who) { Object.assign(ctx.floor, { handed: false, by: who }); if (ctx.floor.auto) { ctx.floor.auto = false; armHold(ctx); } return true; } // (B146: held for its lines now, its own)
  if (floorFree(ctx) && !requests(ctx).length && !heldByRecording(ctx, who)) { giveFloor(ctx, who, { by: who, why }); return true; } // (B273 review P1: never past a recording)
  requestFloor(ctx, who, { why, answers: opts.answers || null });
  const mine = requests(ctx).find((r) => r.who === who);
  if (mine) mine.holding = true; // (B131: replaceLines keeps a request someone waits on, its lines gone or not)
  let end = Date.now() + waitMs;
  const cap = Date.now() + (ctx.tourWaitMaxMs ?? TOUR_WAIT_MAX_MS);
  let told = false;
  while (Date.now() < end) {
    if (ctx.floor?.to === who) { if (ctx.floor.auto) ctx.floor.auto = false; Object.assign(ctx.floor, { handed: false, by: who }); return true; }
    if (!requests(ctx).some((r) => r.who === who)) { opts.dropped = mine?.dropped || null; return false; } // the human moved on
    if (opts.cancelled?.()) { withdrawRequest(ctx, who); opts.dropped = 'called off'; return false; } // (B273 review: a panel point whose seam ended)
    // B273: another agent's tour (or recording) holds it: it waits for the tour's next seam, never withdrawn meanwhile
    if (waitsForTour(ctx, who) || heldByRecording(ctx, who)) {
      end = Math.min(cap, Math.max(end, Date.now() + waitMs));
      if (!told) { told = true; const w = tourOf(ctx); emit(ctx, who, 'waiting', `${nameOf(ctx, who)}'s request waits for ${nameOf(ctx, w?.by)}'s walkthrough: it plays at its next seam, pause or end${heldByRecording(ctx, who) ? ' (recording: at its end)' : ''}`, { who, tour: w?.id || null, recording: heldByRecording(ctx, who) }); }
    }
    await new Promise((r) => { const t = setTimeout(r, 100); t.unref?.(); });
  }
  withdrawRequest(ctx, who);
  return false;
}

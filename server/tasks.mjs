// Handoff (docs/design/handoff.md): an ask is a task with one owner, visible to everyone until it lands.
// - The voice hands off with `handoff`; the human can address the director by name ("Claude, ...") and the ask is
//   routed verbatim; `ask_director` and an "Ask Claude" comment become tasks too.
// - A live director (one that acted or pinged within DIRECTOR_LIVE_MS) gets a TASK line on its watch feed and has
//   accept_ms to `task.accept`; otherwise, or on decline, a background job on the room's brain runtime takes it.
// - Whoever delivers writes the artifact and calls `task.deliver`; the voice gets one context line and says it once.
// Persistence: tasks.jsonl, one full snapshot per change; the last line per id wins on load.
// Remote agents (contract v1.3): a task addressed to a remote agent waits in that agent's queue; the agent claims it
// with a lease (claim ids live only in memory here: never saved, logged or pushed), renews it, streams steps and posts
// a result. A lease that runs out puts the task back in the queue; the third loss fails it. No local job fallback.
import crypto from 'node:crypto';
import { aboutScreen } from './canvas-frames.mjs';
import { err } from './store.mjs';
import { member } from './config.mjs';
import { markAddressed, oweAnswer, withdrawAnswer, owed, releaseFloor, tellHost, dropReply, othersThan, namesHost, agentsNamed, DICTATION_MAX, DESCRIBES } from './floor.mjs';
import { cannotAnswer, limitedNow } from './limits.mjs';
import { oneLine, headline } from './bus.mjs';
import { stripTags } from './speech.mjs';
import { stepTag } from './runtimes.mjs';
import { chatAnswer, humanAsk, sameWords } from './chat-answer.mjs';
import { humanWords, quickTask, isCheckAsk } from './named-agents.mjs';
import { parseControl } from './walkthrough.mjs';

export const TASK_STATUSES = ['queued', 'accepted', 'working', 'delivered', 'declined', 'failed', 'cancelled'];
export const TASK_KINDS = ['draft', 'edit', 'research', 'decision', 'other'];
const REMOTE_RESULT_MAX = 20_000; // the protocol's result_chars (server/agents.mjs LIMITS)
const OPEN = new Set(['queued', 'accepted', 'working']);
/** B204: an answer with its opening note about speaking set aside: the note's own sentence goes (with what it says it
 *  said, "Said aloud: three sentences on referrals"), the sentences after it stay. '' when it was only the note. */
export function answerAfterNote(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  const parts = s.split(/(?<=[.!?])\s+/);
  return SAID_NOTE.test(parts[0]) && parts[0].length <= 200 ? parts.slice(1).join(' ').trim() : s;
}
// B204: a delivery summary that opens with a note that the answer was spoken ("Said aloud: three sentences on referrals.")
const SAID_NOTE = /^\W*(?:i\s+|i've\s+|(?:have|has|just|already)\s+)*(?:said|spoke|spoken|voiced|read|answered|replied)\s+(?:(?:it|this|that|the answer|my answer|the line|my lines?|three|two|a few|\w+ sentences?)\s+)*(?:aloud|out loud|by voice|in (?:my|its) (?:own )?voice)\b/i;
const FILE = 'tasks.jsonl';
export const DIRECTOR_LIVE_MS = 3 * 60_000;
export const WATCH_MS = 95_000; // three missed watch pings: the director is no longer watching
export const ATTACH_MS = 20_000; // a named agent with a live session gets this long to accept before a stand-in job does
export const MERGE_MS = 15_000; // the host's handoff of what the human just asked that agent is the same task
export const ASK_MAX_AGE_MS = 120_000; // B247: an ask the voice hands on must be one of his last 2 minutes
export const DEDUPE_MS = 60_000; // B238: the same ask to the same agent, still open, made this recently by anyone, is not sent again
export const HUMAN_DEDUPE_MS = 10_000; // B274: the director's task to an agent the human asked this recently, for the same thing, is his task
// B59 (10 Dec, round 4): during Alpha's walkthrough every fragment of the human's speech became its own task and card ("Alpha
// keeps messaging the same thing"). The human's own words to the same agent within FRAGMENT_S of the last fragment, while
// that task is still open, are one task: its text grows (config tasks.fragment_merge_s; 0 turns it off)
export const FRAGMENT_S = 8;
export const RESUME_MS = 1500; // speaking again this soon is the same breath: the wording need not look like a continuation
export const TURN_LINK_MS = 120_000; // a task made within this long of a human turn records it (task.turn: { ref, ms })
// B8 (10 Dec): an `attached: true` agent whose live session is not here: its task waits, the room is told, a reminder at
// OFFLINE_REMIND_S, and the task fails at ATTACHED_WAIT_S (config tasks.offline_remind_s / tasks.attached_wait_s)
export const OFFLINE_REMIND_S = 60;
export const ATTACHED_WAIT_S = 600;
// B38 (10 Dec, round 4): Alpha was watching the room and still read as offline (a restart lost its last action, and
// watching was no evidence). Presence now counts heartbeats (watch, feed, transcript -f, status and the SSE stream as
// it), survives a restart for RESTART_GRACE_S when the session was seen within RESTART_RECENT_MS of the boot, and a
// task to an attached agent not seen lately waits PRESENCE_WAIT_S for it before anyone is told it is offline.
export const PRESENCE_WAIT_S = 12;
export const RESTART_GRACE_S = 120;
export const RESTART_RECENT_MS = 5 * 60_000;

/** Does this spoken turn read as the rest of the last one ("Neon, check the Q3 numbers..." then "...specifically desktop
 *  versus mobile web")? Conservative: a question, a request or a word about the room itself is a new turn, for the host. */
const OPENS_NEW = /^(?:can|could|would|will|should|what|why|how|when|where|who|which|is|are|do|does|did|please|let'?s|let me|i|i'?m|i'?d|we|you|it|it'?s|that|that'?s|this|there|he|she|they|ok|okay|yes|yeah|yep|no|nope|thanks|thank|great|good|cool|nice|sweet|awesome|perfect|absolutely|stop|wait|sorry|hold|um+|uh+|hm+|open|show|close|go|move|start|pause|play|skip|next|back|continue|switch|hide|add|remove|tell|give|read)\b/i;
const ABOUT_ROOM = /\b(?:agenda|budget|timer|captions?|mute|unmute|stage|screen|notes|tab|let'?s)\b/i;
const GOES_ON = /^(?:specifically|especially|particularly|in particular|mainly|mostly|ideally|preferably|including|excluding|except|versus|vs|compared (?:to|with)|broken down|split by|with(?! that)|without|for(?! now)|from|by|such as|as well as|not just|only|because|and|or|but|plus)\b[\s,]*/i;
const TRAILS_OFF = /(?:,|\.\.\.|…|\b(?:and|or|but|for|the|a|an|of|to|on|with|about|from|in|between|because|like))\s*$/i;
export function goesOn(before, text, { resumed = false } = {}) {
  const t = String(text || '').trim();
  const lead = /^(?:\.\.\.|…)/.test(t) || /^[a-z]/.test(t);
  const s = t.replace(/^(?:\.\.\.|…)\s*/, '');
  const opener = GOES_ON.test(s);
  const rest = /^(?:and|or|but|plus|only)\b/i.test(s) ? s.replace(GOES_ON, '') : ''; // "And can you open..." is a request
  if (s.split(/\s+/).length < 2 || OPENS_NEW.test(s) || OPENS_NEW.test(rest) || (ABOUT_ROOM.test(s) && !resumed)) return false; // "on the home screen" in the same breath is not the room's
  if (resumed) return true; // the transcriber ends a half sentence with "?" and starts the next with a capital (round 4 replay)
  return lead || ((opener || TRAILS_OFF.test(String(before || ''))) && !/\?\s*$/.test(s));
}

export const PRIVATE_RESULT = '(answered privately)'; // S20 review (P1): what the record keeps of a private answer
export async function createTasks(ctx, { startJob }) {
  // a named agent (a job agent in the roster) works its own tasks on its own engine; the director's go to it live
  const isNamedId = (id) => { const p = ctx.config.participants.find((x) => x.id === id); return !!p && p.kind === 'agent' && p.mode !== 'director' && !p.remote && id !== ctx.directorId; };
  const tasks = new Map();
  const raw = (await ctx.store.readText(FILE)) || '';
  // a torn last line (a crash mid-append) is closed off, so the next snapshot does not glue onto it
  if (raw && !raw.endsWith('\n')) await ctx.store.append(FILE, '\n');
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { const t = JSON.parse(line); if (t?.id) tasks.set(t.id, t); } catch { /* a torn last line */ }
  }
  // anything left open by a previous server has no one waiting on it any more
  // jobs are not resumed across restarts: their tasks fail too; a director's accepted task stays theirs
  // a remote agent still holds the work: its open tasks go back to its queue (it must say hello again to claim)
  const queuedAt = new Map(); // remote task id -> when it (re)entered the queue (claim_timeout_s)
  for (const t of tasks.values()) {
    if (t.remote && OPEN.has(t.status)) {
      if (ctx.agents?.usable(t.to)) { Object.assign(t, { status: 'queued', owner: null, lease_until: null, note: 'the room restarted; back in the queue' }); queuedAt.set(t.id, ctx.now()); }
      else Object.assign(t, { status: 'failed', note: 'the room restarted and the agent is no longer available' });
      continue;
    }
    if (t.status === 'queued' || (OPEN.has(t.status) && String(t.owner).startsWith('job:'))) Object.assign(t, { status: 'failed', note: 'the server restarted before it was done' });
  }
  let seq = Math.max(0, ...[...tasks.keys()].map((id) => Number(id.slice(1)) || 0));
  const timers = new Map();
  const iso = () => new Date(ctx.now()).toISOString();
  const acceptMs = () => Number(ctx.config.tasks?.accept_ms) || 10_000;
  const attachMs = () => Number(ctx.config.tasks?.attach_ms) || ATTACH_MS;
  // a named agent that has a live session in the room (it acts with --as <id>, or its config says attached): a task to
  // it waits for that session, and only then falls back to a job (9 Dec: a stand-in answered as Alpha, wrongly)
  const agentAttached = (id) => {
    if (!isNamedId(id)) return false;
    const p = ctx.config.participants.find((x) => x.id === id);
    if (p.attached === false) return false; // config opt-out: always a job
    return p.attached === true || Date.now() - (ctx.agentSeen?.get(id) || 0) < DIRECTOR_LIVE_MS || sessionLive(id);
  };
  // B8: is its own live session here right now? Evidence only, never the config's word (`attached: true` says its tasks
  // wait for it, not that it is connected). B38: the evidence is any sign of it within WATCH_MS (a CLI action, a watch or
  // feed heartbeat, a status poll as it), an open SSE stream as it, or, just after a restart, having been here before it
  const bootAt = Date.now();
  const before = { ...(ctx.state?.agent_seen || {}) }; // state.json: id -> ISO of its last sign before this server started
  const graceMs = () => (Number(ctx.config.tasks?.restart_grace_s) || RESTART_GRACE_S) * 1000;
  const graced = (id) => { const at = Date.parse(before[id] || '') || 0; return !!at && bootAt - at < RESTART_RECENT_MS && Date.now() - bootAt < graceMs(); };
  const streaming = (id) => (ctx.agentStreams?.get(id) || 0) > 0;
  const sessionLive = (id) => Date.now() - (ctx.agentSeen?.get(id) || 0) < WATCH_MS || streaming(id) || graced(id);
  /** B38: what the room knows of a named agent's live session: { live, last_seen (ISO or null), via?, streaming?, restart_grace? } */
  const sessionInfo = (id) => {
    const at = ctx.agentSeen?.get(id) || Date.parse(before[id] || '') || 0;
    return { live: sessionLive(id), last_seen: at ? new Date(at).toISOString() : null, ...(ctx.agentSeenVia?.get(id) ? { via: ctx.agentSeenVia.get(id) } : {}), ...(streaming(id) ? { streaming: true } : {}), ...(graced(id) && !(Date.now() - (ctx.agentSeen?.get(id) || 0) < WATCH_MS) ? { restart_grace: true } : {}) };
  };
  // config tasks.presence_wait_s (0 turns the wait off: the room says it is offline at once, as B8 did)
  const presenceWaitMs = () => { const v = ctx.config.tasks?.presence_wait_s; return (v === 0 ? 0 : Number(v) || PRESENCE_WAIT_S) * 1000; };
  const remindMs = () => (Number(ctx.config.tasks?.offline_remind_s) || OFFLINE_REMIND_S) * 1000;
  const waitCapMs = () => (Number(ctx.config.tasks?.attached_wait_s) || ATTACHED_WAIT_S) * 1000;
  const waitTimers = new Map(); // task id -> [reminder, cap]: an offline attached agent's task (B8)
  const checkTimers = new Map(); // task id -> the end of its presence window (B38)
  const others = (id) => ctx.config.participants.filter((p) => p.kind === 'agent' && p.id !== id && !p.paused && !p.remote && !(p.attached === true && p.id !== ctx.directorId && !sessionLive(p.id))).map((p) => p.name).slice(0, 2);
  const isVoice = (id) => ctx.config.participants.find((p) => p.id === id)?.kind === 'voice';
  // one human sentence became two tasks (t7/t8, t9/t10): the addressed line, then the host's handoff of it seconds later
  // `began`: when the human started the sentence this task is made from. A twin made before that is about something else: "Wait,
  // who decides in this room?" joined the hand-off of "go ahead", already delivered, and nobody ever answered it (11 Dec)
  // The other way round: he named Neon, spoke again, and the host passes Neon something. If it shares no word with the first ask it
  // is his newer question, not the same one twice.
  const lastBegan = () => [...(ctx.turns?.starts?.values?.() || [])].at(-1)?.at || 0;
  // when THIS sentence began, not the newest sound: its words can arrive after he has started to speak again
  const beganAt = (ref) => ctx.turns?.starts?.get?.(String(ref || '').replace(/^stt:/, ''))?.at ?? lastBegan();
  const content = (v) => new Set((String(v || '').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []).filter((w) => !/^(?:what|which|when|where|this|that|these|those|with|from|have|does|please|about|would|could|should|there|their|your|ours|them|they|then|also|just|want|wants|tell|give|find|check|asks?|asked|answer)$/.test(w)));
  const related = (a, b) => { const x = content(a); const y = content(b); return !x.size || !y.size || [...x].some((w) => y.has(w) || y.has(`${w}s`) || y.has(w.replace(/s$/, ''))); };
  const twin = (to, by, began = 0, ask = '') => {
    const from = isVoice(by) ? ctx.humanId : by === ctx.humanId ? 'voice' : null;
    if (!from) return null;
    // a task already delivered counts too: a fast agent can answer before the host's hand-off of the same sentence lands (thin e2e, 10 Dec)
    return [...tasks.values()].reverse().find((x) => x.to === to && !x.bench && !x.context?.bench && !x.context?.vote && !x.context?.panel && (OPEN.has(x.status) || x.status === 'delivered') && !x.twinned && ctx.now() - Date.parse(x.created) < MERGE_MS && Date.parse(x.created) >= began
      && (from === 'voice' ? isVoice(x.from) : x.from === from)
      && (from === 'voice' || lastBegan() <= Date.parse(x.created) || related(x.ask, ask))) || null;
  };

  // B238 (17 Dec, Test 5, 13:44:35 and 13:44:42): Conn handed Codex "use the whiteboard to list the things we need to
  // test" (t2), and the director sent Codex the same job 7 s later (t3): two jobs, two boards. The same ask to the same
  // agent, while the first is still open and was made in the last DEDUPE_MS, is that task: from the same human turn, or
  // with most of its words. A task that already landed is not (an ask made again after its answer is a new one).
  const ASK_WORDS = (v) => new Set([...content(v)].map((w) => w.replace(/(?:ing|ed|es|s)$/, '')).filter((w) => w.length > 3));
  const shared = (a, b) => { const x = ASK_WORDS(a); const y = ASK_WORDS(b); return [...x].filter((w) => y.has(w)).length; };
  const sameAsk = (a, b) => { const x = ASK_WORDS(a); const y = ASK_WORDS(b); if (!x.size || !y.size) return false; const n = [...x].filter((w) => y.has(w)).length; return n >= 2 && n / Math.min(x.size, y.size) >= 0.5; };
  // review P1: only a task about the same thing: the same artifact, passage, agenda item and expected output (two "check
  // the launch plan for conflicts" on two different docs are two tasks); review P2: an identical short ask ("Check
  // pricing", one content word) is the same before any fuzzy match
  const norm = (v) => String(v || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // compatible: a field both name must agree (one naming the board and one naming nothing is the same ask, Test 5's t2/t3)
  const art = (v) => (v == null ? null : String(v).replace(/^artifacts\//, '').toLowerCase());
  const agree = (a, b) => a == null || b == null || a === b;
  const kindOf = (e) => (TASK_KINDS.includes(e?.kind) && e.kind !== 'other' ? e.kind : null);
  const sameContext = (x, context = {}, expects = {}) => agree(art(x.context?.artifact), art(context?.artifact)) && agree(x.context?.quote ?? null, context?.quote ?? null)
    && agree(x.context?.agenda_item ?? null, context?.agenda_item ?? null) && agree(kindOf(x.expects), kindOf(expects)) && agree(art(x.expects?.artifact), art(expects?.artifact));
  // (the human's own task and the host's hand-off of it are twin()'s, within MERGE_MS: not this)
  // (S18 review P1: a ballot is never a twin of anything: two rounds' ballots read alike, and one must not stand in for the other)
  const dupeOf = (to, by, ask, ref, context, expects) => (context?.vote || context?.panel ? null : [...tasks.values()].reverse().find((x) => x.to === to && OPEN.has(x.status) && x.from !== ctx.humanId && !x.bench && !x.context?.bench && !x.private && !x.context?.walkthrough && !x.context?.vote && !x.context?.panel
    && ctx.now() - Date.parse(x.created) < DEDUPE_MS && sameContext(x, context, expects)
    && (norm(x.ask) === norm(ask) || (x.words && norm(x.words) === norm(ask)) || (!!ref && x.turn?.ref === ref && x.from !== by && shared(x.ask, ask) >= 2) || sameAsk(x.ask, ask) || (x.words && sameAsk(x.words, ask)))) || null);

  // B274 (17 Dec, Test 7, 17:58:35 and 17:58:39): the human said "Codex, please." (t15), and 4 s later the director sent
  // Codex "Sam is calling on you now: say your panel question aloud" (t16): two jobs, and Codex asked its question twice. B238
  // skips the human's own tasks. The director's task to an agent the human asked within HUMAN_DEDUPE_MS is his task when
  // it is the same intent: most of the same words, or his ask was a bare call ("Codex, please": no content word at
  // all), which the director's can only spell out. Open or just answered: the agent speaks once.
  // (review P1) only about the same thing (the same artifact, passage, agenda item and expected output, as B238), and
  // only the same intent: a bare call (no content word at all, his name for the agent aside), or most of the words of
  // BOTH asks in common (two shared words in otherwise different asks are two tasks)
  const named = (to) => new Set([to, ...[member(ctx.config, to)?.name, ...(member(ctx.config, to)?.aliases || [])].flatMap((n) => String(n || '').toLowerCase().split(/\s+/))].filter(Boolean));
  const bareCall = (his, to) => { const own = named(to); return [...ASK_WORDS(his)].filter((w) => !own.has(w)).length === 0; };
  const sameIntent = (his, ask) => { const x = ASK_WORDS(his); const y = ASK_WORDS(ask); const n = [...x].filter((w) => y.has(w)).length; return n >= 2 && n / Math.max(x.size, y.size) >= 0.5; };
  const humanTwinOf = (to, ask, context = {}, expects = {}) => [...tasks.values()].reverse().find((x) => x.to === to && x.from === ctx.humanId && (OPEN.has(x.status) || x.status === 'delivered')
    && !x.private && !x.bench && !x.context?.bench && !x.context?.vote && !x.context?.panel && ctx.now() - Date.parse(x.created) < HUMAN_DEDUPE_MS
    && sameContext(x, context, expects)
    && (() => { const his = [x.words, ...(x.said || []), x.ask].filter(Boolean).join(' '); return bareCall(his, to) || sameIntent(his, ask); })()) || null;

  // B247 (17 Dec, Test 5, 13:59:29): after the restart, Conn handed Claude "Now let's listen Alpha and then Codex. I want
  // to hear the voices" as a new task, 9.5 minutes after the human said it (13:49:43) and long after both had spoken: its own
  // history replayed. An ask the voice passes on must be one of his last ASK_MAX_AGE_MS: one that only matches older
  // words of his (the room's log survives a restart) is refused, and so is one already answered since.
  const humanSaid = () => (ctx.bus?.recent || []).filter((e) => e.src === ctx.humanId && ((e.tag === 'STT' && !e.data?.unsure) || (e.tag === 'CHAT' && e.data?.msg?.text && !e.data.msg.private)))
    .map((e) => ({ at: Date.parse(e.ts) || 0, text: String(e.tag === 'CHAT' ? e.data.msg.text : e.data?.text ?? e.text) }));
  const covers = (said, ask) => { const x = ASK_WORDS(ask); const y = ASK_WORDS(said); if (x.size < 2) return 0; return [...x].filter((w) => y.has(w)).length / x.size; };
  // (review P2) a replay of an ask already answered is refused however recent it is: delivered after his latest words
  // that ask it, it is the answer to them
  function staleAsk(ask) {
    const now = ctx.now(); const turns = humanSaid();
    const close = (h) => now - h.at < ASK_MAX_AGE_MS && covers(h.text, ask) >= 0.5 && covers(h.text, ask) < 0.7; // a recent turn close to it: his
    const last = turns.filter((h) => covers(h.text, ask) >= 0.7).at(-1);
    if (!last) return null;
    const answered = [...tasks.values()].find((x) => x.status === 'delivered' && Date.parse(x.updated || x.created) > last.at && (sameAsk(x.ask, ask) || norm(x.ask) === norm(ask)))
      // S25 B330: or the turn itself was handed to an agent, who answered it (floor.mjs noteAnswered)
      || (ctx.answeredTurns || []).filter((x) => x.at >= last.at - 1000 && covers(x.text, ask) >= 0.7).map((x) => ({ id: 'its floor', to: x.to, floor: true, done: x.done })).at(-1) || null;
    // S25 review P2 (tasks.mjs:208): an answered ask is checked before the partial-overlap exemption: "Does the live room
    // work on mobile?" said before Claude drew "exactly how the live room works" never makes the drawing his ask again.
    // Only a close turn of his after the answer (asking it again in other words) is his.
    if (answered) {
      const at = Math.max(last.at, (answered.floor ? answered.done : Date.parse(answered.updated || answered.created)) || 0);
      return turns.some((h) => close(h) && h.at > at) ? null : { at: last.at, text: last.text, answered };
    }
    if (turns.some(close)) return null;
    if (now - last.at < ASK_MAX_AGE_MS) return null;
    return { at: last.at, text: last.text, answered: null };
  }

  // B59: the open task the human's last fragment to this agent made, if it is recent enough to join
  const fragmentMs = () => { const v = ctx.config.tasks?.fragment_merge_s; return (v === 0 ? 0 : Number(v) || FRAGMENT_S) * 1000; };
  const fragmentOf = (to, context = {}) => {
    const ms = fragmentMs();
    if (!ms) return null;
    return [...tasks.values()].reverse().find((x) => x.to === to && x.from === ctx.humanId && OPEN.has(x.status) && x.said?.length && !x.private && !x.bench
      && ctx.now() - Date.parse(x.said_at || x.created) < ms && (x.context?.walkthrough || null) === (context?.walkthrough || null)) || null;
  };
  // the fragment joins the task: the human's words in its ask grow, its agent sees one TASK line saying so; a job that
  // already took the shorter ask is restarted with the whole of it (its card withdrawn, no "Stopped" line)
  const joinFragment = (pend, said) => serial(pend.id, async () => {
    if (!OPEN.has(pend.status)) return null; // it landed meanwhile: the fragment is a new task
    const before = pend.said.join(' ');
    pend.said = [...pend.said, said];
    const all = pend.said.join(' ');
    const ask = askOf(pend);
    const grown = ask.includes(before) ? ask.replace(before, () => all) : `${ask}\n(${ctx.names.human} went on: "${said}")`;
    if (secrets.has(pend.id)) secrets.set(pend.id, grown); else pend.ask = grown;
    pend.said_at = iso();
    const job = String(pend.owner || '').startsWith('job:') ? pend.owner.slice(4) : null;
    if (job) {
      const j = ctx.jobs?.get?.(job);
      if (j?.spec) j.spec.silent = true;
      Object.assign(pend, { status: 'queued', owner: null });
      ctx.jobs?.cancel?.(job);
      ctx.chatPost({ id: `job-${job}`, who: pend.to, via: 'chat', task: pend.id, text: '', status: 'cancelled', gone: true }, { persist: false });
    }
    await save(pend, 'TASK', `${pend.id} ${ctx.names.human} went on (one task, not a new one): "${oneLine(said, 200)}"`);
    if (job) fallback(pend, `${ctx.names.human} went on: restarted with the whole ask`);
    return { task: pend, routed: 'merged', note: `${ctx.nameOf(pend.to)} already has this as ${pend.id}; the human's new words joined it. Say nothing.` };
  });

  /** The open task this spoken turn goes on with: it names nobody, starts within the merge window of the human's last words
   *  to an agent, and reads as their continuation (goesOn) or follows in the same breath. `start`: { at, gap } of its speech. */
  const continues = (text, start) => {
    const ms = fragmentMs();
    if (!ms || namesHost(ctx, text) || agentsNamed(ctx, text).length) return null;
    const t = [...tasks.values()].filter((x) => x.said?.length).sort((a, b) => Date.parse(b.said_at) - Date.parse(a.said_at))[0];
    return t && OPEN.has(t.status) && (start?.at ?? ctx.now()) - Date.parse(t.said_at) < ms && goesOn(t.said.at(-1), text, { resumed: start?.gap < RESUME_MS }) ? t : null;
  };
  /** ... joins it, and the host stays out of it. null: not a continuation, or the task landed meanwhile. */
  // `late` (B124 review): an older turn's words, transcribed after he began another: they join, and the answer to his
  // newer turn is not dropped or silenced for them
  const goOn = async (text, start, { late = false } = {}) => {
    const t = continues(text, start);
    if (!t) return null;
    markAddressed(ctx, t.to);
    const joined = joinFragment(t, oneLine(text, DICTATION_MAX));
    if (late) return joined;
    dropReply(ctx, `${ctx.names.human} went on with ${t.id}`);
    if (await joined) ctx.inject(ctx.sysItem(`[TASK ${t.id} addressed to ${ctx.nameOf(t.to)}] ${ctx.names.human}'s last words went on with that ask and joined it. They were not for you: say nothing.`), 'no');
    return joined;
  };

  ctx.directorSeen = 0;
  const directorLive = () => !!ctx.directorId && Date.now() - ctx.directorSeen < DIRECTOR_LIVE_MS;
  // v1.5 auto-accept: a director attached through `conn-live watch` (it pings with watch: true every 30 s) sees every
  // TASK line, so a task addressed to it is accepted on arrival: no 10 s race with the background job. So is one whose
  // config says auto_accept and that is live. Without either, the accept window and the job fallback stay.
  ctx.directorWatchSeen = 0;
  const watching = () => { ctx.directorWatchSeen = Date.now(); };
  const watchingNow = () => !!ctx.directorId && Date.now() - ctx.directorWatchSeen < WATCH_MS;
  const autoAccept = () => {
    const d = ctx.config.participants.find((p) => p.id === ctx.directorId);
    return !!d && d.kind === 'agent' && d.mode === 'director' && (watchingNow() || (d.auto_accept === true && directorLive()));
  };

  async function save(t, tag, text) {
    t.updated = iso();
    if (t.offline && t.status !== 'queued') { delete t.offline; if (/^waiting/.test(t.note || '')) t.note = ''; } // B8: taken or settled
    if (t.checking && t.status !== 'queued') { delete t.checking; clearTimeout(checkTimers.get(t.id)); checkTimers.delete(t.id); if (/^waiting/.test(t.note || '')) t.note = ''; } // B38
    tasks.set(t.id, t);
    await ctx.store.append(FILE, `${JSON.stringify(t)}\n`);
    ctx.bus.emit(t.owner || t.from, tag, text, { data: { task: t } });
    ctx.bus.push('task', { task: t });
    ctx.memory?.refresh?.('task');
    return t;
  }

  // every transition of one task runs alone and re-reads its state (no await can slip a delivery in between)
  const locks = new Map();
  const serial = (id, fn) => {
    const prev = locks.get(id) || Promise.resolve();
    const next = prev.then(fn, fn);
    locks.set(id, next.catch(() => {}));
    return next;
  };
  const get = (id) => { const t = tasks.get(id); if (!t) throw err(404, `no task "${id}"`); return t; };
  const mustBeOpen = (t) => { if (!OPEN.has(t.status)) throw err(409, `task ${t.id} is already ${t.status}`); };

  function fallback(t, why) {
    clearTimeout(timers.get(t.id)); timers.delete(t.id);
    if (!OPEN.has(t.status) || t.status !== 'queued') return;
    if (!ctx.live()) return;
    try {
      const named = isNamedId(t.to);
      // landed: what a named agent's answer became ({ summary, artifact? }): its doc is already written
      const job = startJob(t, (j, ok, landed) => {
        const cur = tasks.get(t.id);
        if (!OPEN.has(cur?.status) || cur.owner !== `job:${j.id}`) return; // superseded: this job no longer owns it
        // a named agent's answer: delivered, then the room plays what it asked for (its room block; a floor hand-off
        // always speaks and gives the floor back; directives.mjs)
        if (ok) deliver(t.id, landed || { summary: j.result }, `job:${j.id}`).then((d) => (named || landed?.standin ? ctx.playAnswer?.(d, landed) : null))
          .catch((e) => (tasks.get(t.id)?.status === 'delivered' ? ctx.bus.emit('system', 'ERROR', `${t.id} answer: ${e.message}`) : fail(t.id, e.message).catch(() => {})));
        else {
          fail(t.id, `${named ? ctx.nameOf(t.to) : 'the background job'} failed: ${oneLine(j.result, 200)}`).catch(() => {});
          if (t.floor && ctx.floor?.to === t.to) releaseFloor(ctx, 'its answer failed');
        }
      });
      Object.assign(t, { status: 'working', owner: `job:${job}`, runtime: ctx.jobs?.get?.(job)?.runtime || ctx.config.brain.runtime, note: why });
      save(t, 'TASK', `${t.id} taken by ${named ? `${ctx.nameOf(t.to)} (${t.runtime})` : `a background job (${why})`}`).catch(() => {});
    } catch (e) { fail(t.id, e.message).catch(() => {}); }
  }

  // a private thread's message to a remote agent (the To: picker): the words live here only, never in the task the room,
  // the record and the voice see; the task itself reads "Answering privately" and its cards stay in the thread
  const secrets = new Map();
  const askOf = (t) => secrets.get(t.id) ?? t.ask;
  /** What an agent is given: the ask, and what was on screen when it was asked (B128; never part of the ask itself) */
  const promptOf = (t) => `${askOf(t)}${t.screen?.line ? `\n\n${t.screen.line}` : ''}`;
  // what people see: the task's short title when it has one (10 Dec test: a floor hand-off showed the agent's whole
  // prompt, "Sam just said ... Conn handed you the floor ... Answer Sam aloud, now"); the agent still gets the full ask
  // B41: a card never shows the ask itself either (Neon's bench card printed its whole work prompt): the title, else the
  // ask's first line, at most ~100 characters; the full ask stays on the task and in the feed
  const head = (t) => (t.title ? headline(t.title, 120) : headline(t.ask));
  const working = (t) => (t.title ? headline(t.title, 120) : `Working on: ${headline(t.ask)}`);
  // B59: the room's agent names (a note "for Neon; Alpha holding" names them) and the lines a delivery said aloud
  const agentNames = () => ctx.config.participants.filter((p) => p.kind !== 'human').map((p) => p.name).filter(Boolean);
  const spokenOf = (d) => stripTags((d?.plan?.plan || []).map((s) => s.say).filter(Boolean).join(' ')).trim();
  // B200: a card for an ask the human made (chat or speech) says so: the app shows no tool rows under it
  const where = (t) => ({ ...(t.private ? { private: true, to: t.private.to, thread: t.private.thread } : {}), ...(humanAsk(ctx, t.from) ? { asked: 'human' } : {}) });
  const keep = (t) => (t.private ? { persist: false } : undefined);
  // floor: the host handed this agent the floor for it (floor.hand, D): its answer is spoken, then the floor goes back
  // bench: a silent background proposal while another agent presents (server/bench.mjs)
  // the human turn this task followed (B28, scripts/scorecard.mjs): links a request to its first visible response
  const turnOf = (h) => (h?.ref && Date.now() - h.at < TURN_LINK_MS ? { turn: { ref: h.ref, ms: Date.now() - h.at } } : {});
  // B40: an agent at its model limit, with no model to fall back on, takes the task but cannot answer it now
  const limitLine = (m) => {
    const l = limitedNow(ctx, m.id); const alt = othersThan(ctx, m.id).slice(0, 2);
    return `${m.name} hit its model limit${l?.until ? ` (resets ${l.until})` : ''} and cannot answer. Tell ${ctx.names.human} in one short line, once, and offer ${alt.length ? `${alt.join(' or ')}, or yourself` : 'to answer yourself'}. Never promise ${m.name} is on it.`;
  };
  async function create(args, by) {
    const r = await createNow(args, by);
    const m = ctx.config.participants.find((p) => p.id === r.task.to);
    // reply_required (B165 review): the host has words to say about this hand-off, so the app asks for its line
    return cannotAnswer(ctx, m.id) && !args.bench && !args.context?.bench ? { ...r, note: limitLine(m), reply_required: true } : r;
  }
  async function createNow({ to, ask, title, context = {}, expects = {}, private: priv, floor, bench, addressedTurn, said: saidIn, since = null, heard = null, floorSaid = null, parted = false }, by) {
    ctx.requireLive();
    const humanTurn = ctx.lastHuman;
    const target = to || ctx.directorId;
    if (!target) throw err(400, 'no director in this room to hand off to');
    const m = ctx.config.participants.find((p) => p.id === target);
    if (!m || m.kind !== 'agent') throw err(400, `"${target}" is not an agent in this room (here: ${ctx.config.participants.filter((p) => p.kind === 'agent').map((p) => p.name).join(', ')})`);
    if (m.remote) ctx.agents.guard(m.id); // paused (423), revoked (410), refused by the room's scope (403)
    else if (m.paused) throw err(423, `${m.name} is paused (right-click its orb to resume)`);
    if (!bench && !context?.bench && !context?.panel) markAddressed(ctx, target); // a task to it: it may report aloud for a minute (v1.4); bench work stays silent
    if (!bench && !context?.bench && (by === ctx.humanId || isVoice(by) || floor)) ctx.bench?.yieldTo?.(target); // its unasked bench work never makes this wait
    // B59: the human's spoken words (a walkthrough question passes them; a spoken "Alpha, ..." turn is its own ask; a
    // typed message never merges): a fragment seconds after the last one, to the same agent, joins that task
    const said = by === ctx.humanId && !priv && !bench && !context?.bench && !floor && !m.remote ? oneLine(saidIn ?? (/^stt:/.test(addressedTurn || '') ? ask : ''), DICTATION_MAX) : ''; // B153: his own words are never cut short (a cap far above minutes of speech)
    if (said && !parted) { // (S25 review P2: a partitioned ask is whole, never the rest of an earlier one)
      const pend = fragmentOf(target, context);
      const joined = pend ? await joinFragment(pend, said) : null;
      if (joined) return joined;
    }
    // bench work is never a twin of anything (B41: accepting within 15 s merged the work into its delivered invite)
    // (since: the turn this task is for began then; B120, a hand-off the room steered for one new question)
    const began = since ?? (by !== ctx.humanId ? 0 : /^chat:/.test(addressedTurn || '') ? ctx.now() : beganAt(addressedTurn || turnOf(humanTurn)?.turn?.ref));
    const same = !m.remote && !bench && !context?.bench && !context?.vote && !context?.panel && twin(target, by, began, ask);
    if (same) {
      if (OPEN.has(same.status) && !owed(ctx, same.id)) oweAnswer(ctx, target, ask, same.id); // B88
      same.twinned = true; // one merge per task: the human's next ask is a new one
      if (floor) same.floor = floor; // the host handed it the floor for the human's own ask: that answer is spoken
      // review (B131): his spoken words, merged into the floor task the host made for them, mark it as his, so the rest
      // of his ask finds it (tasks.continues)
      if (said && !same.said?.length) { same.said = [said]; same.said_at = iso(); }
      if (addressedTurn && by === ctx.humanId && !priv) {
        same.addressed = true;
        await save(same, 'TASK', `${same.id} addressed to ${m.name}`);
        ctx.acks?.acknowledge(same, addressedTurn, humanTurn);
      }
      ctx.bus.emit(by, 'TASK', `${ctx.nameOf(by)}'s handoff to ${m.name} is ${same.id} (already asked)`, { data: { task: same, merged: true } });
      return { task: same, routed: 'merged', note: `${m.name} already has this as ${same.id}, from ${ctx.names.human}'s own words. Say nothing (the task shows on screen); do not hand it off again.` };
    }
    // B247: a stale ask the voice replays (its history after a restart, a carried or resumed ask) is not his ask now
    if (isVoice(by) && !bench && !context?.bench && !priv) {
      const st = staleAsk(ask);
      if (st) {
        const mins = Math.max(1, Math.round((ctx.now() - st.at) / 60_000));
        const how = st.answered?.floor ? `answered since by ${ctx.nameOf(st.answered.to)}, who had the floor for it (S25 B330)` : st.answered ? `answered since as ${st.answered.id}` : '';
        ctx.bus.emit(by, 'TASK', `${ctx.nameOf(by)}'s hand-off to ${m.name} refused: "${oneLine(ask, 120)}" is what ${ctx.names.human} said ${mins} min ago${how ? `, ${how}` : ''}, not his ask now (B247)`, { data: { refused: true, stale: true, ask: oneLine(ask, 300), said_at: new Date(st.at).toISOString(), ...(st.answered ? { answered: st.answered.floor ? `floor:${st.answered.to}` : st.answered.id } : {}) } });
        throw err(409, `Not handed off: ${ctx.names.human} said that ${mins} min ago${st.answered ? ` and ${ctx.nameOf(st.answered.to)} already answered it${st.answered.floor ? '' : ` (${st.answered.id})`}` : ''}; it is not his ask now. Answer his last turn instead, or say nothing.`);
      }
    }
    // B274: the director's task right after his own ask to the same agent, for the same thing: his task
    const hisTask = !m.remote && !bench && !context?.bench && !context?.vote && !context?.panel && !priv && !floor && by === ctx.directorId && target !== ctx.directorId ? humanTwinOf(target, ask, context, expects) : null;
    if (hisTask) {
      const s0 = Math.round((ctx.now() - Date.parse(hisTask.created)) / 1000);
      ctx.bus.emit(by, 'TASK', `${ctx.nameOf(by)}'s ask to ${m.name} is ${hisTask.id} (${ctx.names.human} asked ${m.name} ${s0} s ago): not sent again (B274)`, { data: { task: hisTask, merged: true, dedupe: true, human: true, ask: oneLine(ask, 300) } });
      return { task: hisTask, routed: 'merged', deduped: true, note: `${m.name} already has ${ctx.names.human}'s own ask as ${hisTask.id} (${s0} s ago): not sent again, so ${m.name} speaks once. Say nothing about it; if yours adds something he needs, send it after ${hisTask.id} lands.` };
    }
    // B238: Conn and the director (or anyone) dispatching the same ask to the same agent: one task
    const dupe = !m.remote && !bench && !context?.bench && !priv && !floor && !context?.walkthrough && by !== ctx.humanId ? dupeOf(target, by, ask, turnOf(humanTurn)?.turn?.ref, context, expects) : null;
    if (dupe) {
      ctx.bus.emit(by, 'TASK', `${ctx.nameOf(by)}'s ask to ${m.name} is ${dupe.id} (already sent by ${ctx.nameOf(dupe.from)} ${Math.round((ctx.now() - Date.parse(dupe.created)) / 1000)} s ago): not sent again (B238)`, { data: { task: dupe, merged: true, dedupe: true, ask: oneLine(ask, 300) } });
      return { task: dupe, routed: 'merged', deduped: true, note: `${m.name} already has this as ${dupe.id} (sent by ${ctx.nameOf(dupe.from)}). Not sent again. Say nothing about it; to change the ask, cancel ${dupe.id} (task.cancel) and send the new one.` };
    }
    const live = target === ctx.directorId && directorLive();
    // waits for its own live session (B19: the note is decided here, so the first snapshot carries it)
    const waits = !m.remote && !live && agentAttached(target);
    const unseen = waits && m.attached === true && !sessionLive(target);
    // B38: not seen lately is not offline yet: it gets presenceWaitMs to show up (a heartbeat or any action as it)
    // before the room calls it offline; until then the task is `checking` and nobody is told anything
    const checking = unseen && presenceWaitMs() > 0;
    const offline = unseen && !checking;
    const t = { id: `t${++seq}`, from: by, to: target, ask: String(ask).trim(), ...(title && !priv ? { title: oneLine(String(title), 140) } : {}), context, expects: { kind: TASK_KINDS.includes(expects.kind) ? expects.kind : 'other', ...(expects.artifact ? { artifact: expects.artifact } : {}) },
      ...turnOf(humanTurn), ...(said ? { said: [said], said_at: iso() } : floor && floorSaid && !priv && !m.remote ? { said: [oneLine(floorSaid, DICTATION_MAX)], said_at: iso() } : {}), ...(heard ? { heard: oneLine(String(heard), DICTATION_MAX) } : {}), status: 'queued', owner: null, note: m.remote ? `waiting for ${m.name} (remote) to claim it` : offline ? `waiting: ${m.name}'s session is offline` : waits ? `waiting for ${m.name}'s live session` : '', created: iso(), ...(offline ? { offline: true } : {}), ...(checking ? { checking: true } : {}), ...(m.remote ? { remote: true } : {}), ...(floor && !m.remote ? { floor } : {}), ...(bench ? { bench } : {}) };
    // B83: what the host passes on carries the human's own words; a short question stays his question, not the host's brief
    // (kept as passed_as, for the record). It is never made longer on the way.
    if (isVoice(by) && !priv && !bench && !context?.bench && !floor) {
      const words = humanWords(ctx, t.ask);
      if (words) t.words = oneLine(words.text, 600);
      // (two words in common at least: "can Neon check that?" needs the host's version to mean anything)
      if (words?.shared > 1 && !m.remote && quickTask(ctx, t) && t.ask !== t.words) { t.passed_as = t.ask; t.ask = t.words; if (t.expects.kind === 'research') t.expects.kind = 'other'; }
    }
    // B128 (15:49:48, "Could Codex please analyze the entire slide?": Codex guessed the wrong page): an ask about what is
    // on screen, or a question during a walkthrough (said to the presenter by name too), carries the frame on screen and a
    // screenshot of it (or the page file). Review r1 (Codex): judged on his own words only (what he said, what the host
    // passed on, the turns a floor hand-off quotes; never the room's text around them); kept in `screen`, apart from the
    // ask (the ask stays his: what reads his intent, a show or a deck, never sees the room's line); the task is reserved
    // before the screenshot is awaited, so the same words a second time join it (tasks.mjs twin)
    const his = !priv && !bench && !context?.bench && (by === ctx.humanId || isVoice(by) || floor)
      ? (said || [t.words, by === ctx.humanId || (isVoice(by) && !t.words && !floor) ? t.ask : '', floor ? [...t.ask.matchAll(/"([^"]{3,})"/g)].map((x) => x[1]).join(' ') : ''].filter(Boolean).join(' ')) : null;
    const tour = his !== null && (!!context?.walkthrough || (ctx.walk?.running?.() && ctx.walk.state?.()?.by === target));
    if (his !== null && ctx.screenContext && (tour || aboutScreen(his) || isCheckAsk(his))) { // B142 review r1: "would this work on a phone?" carries the frame too
      tasks.set(t.id, t); // reserved: a twin of these words now finds it
      // a tour question never waits for the shot (its path is given as on its way); an ask about the screen waits a little
      const sc = await ctx.screenContext({ wait: tour ? 0 : undefined, remote: !!m.remote }).catch(() => null);
      if (sc?.line) t.screen = { line: sc.line, ...sc.data };
      if (tour && !context?.walkthrough) { const w = ctx.walk.state?.(); if (w) t.context = { ...t.context, walkthrough: w.id, step: w.at + 1 }; }
    }
    if (priv) { secrets.set(t.id, t.ask); t.ask = 'Answering privately'; t.private = { thread: priv.thread, to: priv.to }; }
    if (addressedTurn && by === ctx.humanId && !priv) t.addressed = true;
    if (!bench && !context?.bench && !priv && (by === ctx.humanId || isVoice(by) || floor)) oweAnswer(ctx, target, t.ask, t.id); // B88: he waits for this one
    await save(t, 'TASK', `${t.id} ${ctx.nameOf(by)} -> ${m.name}: ${oneLine(t.ask, 300)}${t.words && t.words !== t.ask ? ` (${ctx.names.human} said: "${oneLine(t.words, 300)}")` : ''}${t.screen ? ` [on screen: ${t.screen.frame || t.screen.tab}${t.screen.shot ? `, screenshot ${t.screen.shot}` : t.screen.file ? `, file ${t.screen.file}` : ''}; the task's screen says more]` : ''}`);
    const offlineNote = offline ? offlineLine(t, m) : null;
    // B239 (17 Dec, Test 5, 13:45:13, the human: "I would have expected Codex to acknowledge the ask and then get to work"): every
    // task gets the instant "On it." in its agent's voice, the ones the director or Conn makes too, not only his own
    // addressed asks. Never bench or private work, a question inside a walkthrough, or a task an agent gives itself
    // (B254: nor a ballot: a vote round's "On it." from every voter is noise, and its tally is the answer)
    if (!t.addressed && !t.private && !bench && !context?.bench && !context?.walkthrough && !context?.vote && !context?.panel && by !== target) ctx.acks?.acknowledge(t, `task:${t.id}`, humanTurn);
    if (t.addressed) {
      ctx.acks?.acknowledge(t, addressedTurn, humanTurn); // B15: never plays for a task nobody has taken (acknowledgements.mjs)
      if (cannotAnswer(ctx, m.id)) tellHost(ctx, `[TASK ${t.id} addressed to ${m.name}] ${limitLine(m)}`);
      else if (offline) tellHost(ctx, `[TASK ${t.id} addressed to ${m.name}] ${offlineNote}`);
      else ctx.inject(ctx.sysItem(`[TASK ${t.id} addressed to ${m.name}] The room routed the human's turn to ${m.name}. Say nothing: no handoff announcement and no answer on its behalf.`), 'no');
    }
    if (m.remote) {
      // the human chose who reads this: it waits for that agent, never falls back to a local job
      queuedAt.set(t.id, ctx.now());
      ctx.agents.wake(m.id);
      const on = ctx.agents.connected(m.id);
      return { task: t, routed: 'remote', note: `${m.name} (a remote agent) has it${on ? '' : '; it is offline right now and picks it up when it connects'}. Say nothing (the task shows on screen); the result lands as [TASK ${t.id} delivered].` };
    }
    if (live && autoAccept()) {
      const how = watchingNow() ? 'it is watching the room' : 'auto_accept';
      Object.assign(t, { status: 'accepted', owner: target, auto: true, note: `accepted on arrival (${how})` });
      await save(t, 'TASK', `${t.id} accepted by ${m.name} on arrival (${how})`);
      rescueIfDetached(t);
      return { task: t, routed: 'live', note: `${m.name} has it (live). Say nothing (the task shows on screen); drop the topic until it lands.` };
    }
    if (waits) {
      // attached: true in its config is the human's word that a live session IS this agent: never a read-only stand-in
      // (it declines to hand the task to a job); seen acting recently, it gets attach_ms before a job takes it
      if (m.attached !== true) {
        const timer = setTimeout(() => fallback(t, `${m.name}'s live session did not accept within ${Math.round(attachMs() / 1000)} s`), attachMs());
        timer.unref?.(); timers.set(t.id, timer);
      }
      if (offline) {
        armOfflineWait(t);
        return { task: t, routed: 'offline', note: offlineNote, reply_required: true };
      }
      if (checking) {
        // a floor task's window is the floor hand-off's own (actions.mjs): it gives the floor or cancels the task
        if (!t.floor) armPresenceCheck(t);
        const s = Math.round(presenceWaitMs() / 1000);
        return { task: t, routed: 'checking', note: `${m.name} has it; its live session has not been seen in the last minute or so, and the room gives it ${s} s to pick ${t.id} up. Say nothing now (the task shows on screen), never answer it yourself, and never say ${m.name} is offline or away: if it does not pick it up, you will be told.` };
      }
      return { task: t, routed: 'live', note: `${m.name} has it (its live session). Say nothing (the task shows on screen), never answer it yourself; the answer lands as [TASK ${t.id} delivered by ${m.name}].` };
    }
    if (live) {
      const timer = setTimeout(() => fallback(t, `${m.name} did not accept within ${Math.round(acceptMs() / 1000)} s`), acceptMs());
      timer.unref?.(); timers.set(t.id, timer);
    } else fallback(t, isNamedId(target) ? `${m.name} took it` : `${m.name} is not attached to the room`);
    const note = live ? `${m.name} has it (live). Say nothing (the task shows on screen); drop the topic until it lands.`
      : isNamedId(target) ? `${m.name} has it. Say nothing (the task shows on screen) and never answer it yourself; the answer lands as [TASK ${t.id} delivered by ${m.name}].`
        : `A background job has it. Say nothing (the task shows on screen); the result lands as [TASK ${t.id} delivered].`;
    return { task: t, routed: live ? 'live' : isNamedId(target) ? 'agent' : 'job', note };
  }

  // B8: what the host is told, once, when a task goes to an attached agent whose session is offline
  function offlineLine(t, m) {
    const alt = others(m.id);
    return `${m.name}'s live session is offline: ${t.id} waits for it (it fails if the session is not back within ${Math.round(waitCapMs() / 60000)} min). Say so in one short line, once ("${m.name}'s session is offline; the task waits")${alt.length ? `, and offer ${alt.join(' or ')} if ${ctx.names.human} needs it now` : ''}. Never answer it yourself and never promise ${m.name} is on it.`;
  }
  // B38: the end of a `checking` task's presence window. Seen meanwhile: nothing to say (sessionSeen cleared it). Not
  // seen: it becomes B8's offline task (the note, the reminder, the cap), and the host is told once, as B8 did at once
  function armPresenceCheck(t) {
    const timer = setTimeout(() => {
      checkTimers.delete(t.id);
      const cur = tasks.get(t.id);
      if (cur?.status !== 'queued' || !cur.checking || !ctx.live()) return;
      if (sessionLive(cur.to)) { delete cur.checking; return; }
      serial(cur.id, async () => {
        const x = tasks.get(t.id);
        if (x?.status !== 'queued' || !x.checking) return;
        const m = ctx.config.participants.find((p) => p.id === x.to) || { id: x.to, name: ctx.nameOf(x.to) };
        delete x.checking;
        Object.assign(x, { offline: true, note: `waiting: ${m.name}'s session is offline` });
        await save(x, 'TASK', `${x.id} waiting: ${m.name}'s session is offline (not seen within ${Math.round(presenceWaitMs() / 1000)} s)`);
        armOfflineWait(x);
        // the host hears it when it was the one that handed it over, or the human asked that agent directly
        if (x.addressed) tellHost(ctx, `[TASK ${x.id} addressed to ${m.name}] ${offlineLine(x, m)}`);
        else if (isVoice(x.from)) tellHost(ctx, `[TASK ${x.id} waiting] ${offlineLine(x, m)}`);
      }).catch(() => {});
    }, presenceWaitMs());
    timer.unref?.();
    checkTimers.set(t.id, timer);
  }
  // B8: a reminder at remindMs (feed, chat, and a silent line for the host) and the cap at waitCapMs that fails the task
  function armOfflineWait(t) {
    const name = ctx.nameOf(t.to);
    const remind = setTimeout(() => {
      const cur = tasks.get(t.id);
      if (cur?.status !== 'queued' || !cur.offline || !ctx.live()) return;
      const left = Math.max(1, Math.round((waitCapMs() - remindMs()) / 60000));
      ctx.bus.emit(t.to, 'TASK', `${t.id} still waiting: ${name}'s session is offline`, { data: { task: cur, waiting: 'offline' } });
      const msg = ctx.chatPost({ who: 'system', via: 'chat', task: t.id, text: `**${t.id}** is still waiting: ${name}'s session is offline. It fails in ${left} min unless the session comes back.` });
      ctx.bus.emit('system', 'CHAT', `system: ${oneLine(msg.text, 300)}`, { data: { msg } });
      ctx.inject(ctx.sysItem(`[TASK ${t.id} waiting] ${name}'s session is still offline. If ${ctx.names.human} is waiting on it, one line saying so; otherwise say nothing.`), 'no');
    }, remindMs());
    const cap = setTimeout(() => {
      waitTimers.delete(t.id);
      const cur = tasks.get(t.id);
      if (cur?.status !== 'queued' || sessionLive(t.to) || !ctx.live()) return;
      fail(t.id, `${name}'s session did not come back within ${Math.round(waitCapMs() / 60000)} min`).catch(() => {});
    }, waitCapMs());
    remind.unref?.(); cap.unref?.();
    waitTimers.set(t.id, [remind, cap]);
  }
  // B8: the agent's own session acted (a CLI action or watch ping as it): its offline tasks wait for it again, and its
  // watch feed gets one line naming them. The cap stays armed; it only fails a task while the session is gone.
  function sessionSeen(id) {
    // B38: a task still inside its presence window: the session showed up in time, so nobody hears anything
    for (const t of [...tasks.values()].filter((x) => x.to === id && x.checking && x.status === 'queued')) {
      clearTimeout(checkTimers.get(t.id)); checkTimers.delete(t.id);
      delete t.checking;
      serial(t.id, () => save(t, 'TASK', `${t.id} ${ctx.nameOf(id)}'s session is here; waiting for it to accept`)).catch(() => {});
    }
    const waiting = [...tasks.values()].filter((t) => t.to === id && t.offline && t.status === 'queued');
    if (!waiting.length) return;
    const name = ctx.nameOf(id);
    for (const t of waiting) {
      delete t.offline;
      clearTimeout(waitTimers.get(t.id)?.[0]);
      Object.assign(t, { note: `waiting for ${name}'s live session (it is back)` });
      serial(t.id, () => save(t, 'TASK', `${t.id} ${name}'s session is back; waiting for it to accept`)).catch(() => {});
    }
    const ids = waiting.map((t) => t.id).join(', ');
    ctx.bus.emit(id, 'AGENT', `${name}'s session is back: ${waiting.length} task${waiting.length > 1 ? 's' : ''} waiting (${ids})`, { data: { agent: id, event: 'session_back', tasks: waiting.map((t) => t.id) } });
    ctx.inject(ctx.sysItem(`[AGENT ${name} back] ${name}'s live session is back and has ${ids}. Say nothing unless ${ctx.names.human} asks.`), 'no');
  }

  // an auto-accepted task the director has not started (no update) while it stopped watching goes to a job after all
  function rescueIfDetached(t) {
    const timer = setInterval(() => {
      const cur = tasks.get(t.id);
      if (!cur || cur.status !== 'accepted' || !cur.auto) { clearInterval(timer); timers.delete(t.id); return; }
      if (autoAccept() || !ctx.live()) return;
      clearInterval(timer); timers.delete(t.id);
      serial(t.id, async () => {
        const x = tasks.get(t.id);
        if (x?.status !== 'accepted' || !x.auto) return;
        Object.assign(x, { status: 'queued', owner: null, auto: false });
        fallback(x, `${ctx.nameOf(x.to)} stopped watching the room before starting it`);
      }).catch(() => {});
    }, Math.min(30_000, acceptMs()));
    timer.unref?.(); timers.set(t.id, timer);
  }

  const acceptNow = async (t, by) => {
    mustBeOpen(t);
    // the agent's own live session wins over the stand-in job that took its task: the job is stopped, its answer dropped
    if (t.owner?.startsWith('job:') && by === t.to && isNamedId(by)) {
      const job = t.owner.slice(4);
      ctx.jobs?.cancel?.(job);
      Object.assign(t, { status: 'accepted', owner: by, auto: false, note: `${ctx.nameOf(by)}'s live session took it over from ${t.owner}` });
      return save(t, 'TASK', `${t.id} taken over by ${ctx.nameOf(by)} (its live session; job ${job} stopped)`);
    }
    if (t.owner?.startsWith('job:')) throw err(409, `task ${t.id} was already taken by a background job (${t.owner}); deliver a better answer with task.deliver if you have one`);
    if (t.owner && t.owner !== by) throw err(409, `task ${t.id} is owned by ${ctx.nameOf(t.owner)}`);
    clearTimeout(timers.get(t.id)); timers.delete(t.id);
    Object.assign(t, { status: 'accepted', owner: by, auto: false });
    return save(t, 'TASK', `${t.id} accepted by ${ctx.nameOf(by)}`);
  };

  const accept = (id, by) => serial(id, () => acceptNow(get(id), by));

  const update = (id, { note, status }, by) => serial(id, async () => {
    const t = get(id); mustBeOpen(t);
    if (t.status === 'queued') await acceptNow(t, by);
    else if (t.owner !== by) throw err(409, `task ${id} is owned by ${String(t.owner).startsWith('job:') ? t.owner : ctx.nameOf(t.owner)}`);
    // the owner is working on it (any update, a note alone included): an auto-accepted task is no longer rescued
    if (t.auto) { clearInterval(timers.get(id)); clearTimeout(timers.get(id)); timers.delete(id); }
    Object.assign(t, { auto: false, ...(note ? { note: String(note).slice(0, 500) } : {}), ...(status === 'working' ? { status: 'working' } : {}) });
    return save(t, 'TASK', `${id} ${t.status}${note ? `: ${oneLine(note, 200)}` : ''}`);
  });

  // B167 (16 Dec quick test: "Alpha: <its line>" then "Alpha: posted the line in chat"). A delivery adds no chat line of
  // its own only when it adds nothing: its summary is word for word a line the agent already posted in the room chat
  // for this task (case, spaces and punctuation aside), or the whole summary is a posting acknowledgement from the short
  // list below. Anything else is an answer and is posted (a lost answer is worse than a doubled line). The summary stays
  // on the TASK line in the feed and in the task. -> { line } (the agent's chat line, when there is one), or null
  const POSTED = [
    /^(?:i\s+)?(?:have\s+|i've\s+|just\s+|already\s+)*(?:posted|sent|wrote|written|put|dropped|said)\s+(?:it|that|this|the line|my line|a line|one line|the message|my message|the answer|my answer)\s+(?:in|to|into|on)\s+(?:the\s+)?(?:room\s+)?chat(?:\s+already)?$/,
    /^(?:posted|sent)\s+(?:in|to)\s+(?:the\s+)?(?:room\s+)?chat(?:\s+already)?$/,
    /^done,?\s+posted(?:\s+(?:it|in\s+(?:the\s+)?chat))?$/,
  ];
  const plain = (x) => String(x ?? '').toLowerCase().replace(/[‘’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  function inChatAlready(t, by) {
    const summary = String(t.result || '').trim();
    if (!summary || by !== t.to || typeof ctx.chatList !== 'function') return null;
    const since = Date.parse(t.created || '') || 0;
    const lines = ctx.chatList().filter((m) => m.who === by && m.via === 'chat' && !m.private && !m.job && !m.task && !m.spoken && !m.gone && !m.thread
      && String(m.text || '').trim() && (Date.parse(m.time || '') || 0) >= since);
    const same = lines.findLast((m) => plain(m.text) === plain(summary));
    if (same) return { line: same };
    const ack = summary.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').replace(/[\s.!]+$/, '').trim();
    return POSTED.some((re) => re.test(ack)) ? { line: lines.at(-1) || null } : null;
  }

  // a delivery from the director after a job already answered is allowed: the better answer wins
  const deliver = (id, d, by) => serial(id, () => deliverNow(get(id), d, by));
  // aloud: the agent says its answer itself (its room block, or a floor hand-off); shown: false, its doc was not put on
  // the stage (a job's answer never replaces what the human is looking at unless they asked for a doc)
  async function deliverNow(t, d, by) {
    const { artifact, summary = '', aloud = false, shown } = d || {};
    const id = t.id;
    const improving = t.status === 'delivered' && String(t.owner).startsWith('job:') && !String(by).startsWith('job:');
    // B133: a task the room closed for its holder (it acted on it) still takes the holder's own delivery once, in full
    // (its artifact, its summary, the host's note): the room only closed it so the orb stops thinking
    const reclosed = t.status === 'delivered' && !!t.closed_by_room && by === t.owner;
    if (!OPEN.has(t.status) && !improving && !reclosed) throw err(409, `task ${id} is already ${t.status}`);
    const art = artifact ? ctx.artifacts.list().find((a) => a.id === artifact) : null;
    if (artifact && !art) throw err(404, `no artifact "${artifact}" (write it first)`); // before anything changes
    if (reclosed) delete t.closed_by_room; // its one delivery, used only once it is valid (B132 review)
    clearTimeout(timers.get(id)); timers.delete(id);
    // S20 review (P1): a private task's answer goes to its thread alone: the task, tasks.jsonl, the feed and the pushes
    // carry only that it was answered privately
    const full = String(summary).slice(0, t.remote ? REMOTE_RESULT_MAX : 4000);
    Object.assign(t, { status: 'delivered', owner: by, result: t.private ? (full ? PRIVATE_RESULT : '') : full, ...(art ? { artifact: { id: art.id, version: art.version } } : {}) });
    const byJob = String(by).startsWith('job:');
    // a named agent's own job, or a remote agent: it delivers as itself
    const named = (byJob && isNamedId(t.to)) || !!t.remote;
    // B59: what may reach the chat (the answer alone); a note-only delivery keeps its words on the TASK line (the feed)
    const said = t.private || t.bench || art ? null : inChatAlready(t, by);
    const answer = t.private || t.bench ? t.result : said ? '' : chatAnswer(t.result, { human: ctx.names.human, ask: askOf(t), names: agentNames() });
    const noteOnly = !!t.result && !answer;
    await save(t, 'TASK', `${id} delivered by ${named && byJob ? `${ctx.nameOf(t.to)} (${by})` : byJob ? `background ${by}` : ctx.nameOf(by)}${art ? `: ${art.id} v${art.version}` : ''}${noteOnly ? ` (its note, kept out of the chat: ${oneLine(t.result, 240)})` : ''}`);
    if (t.context?.bench) ctx.bench?.settled?.(t); // B41: bench work landed: its card line says done, its Stop goes
    const standin = byJob && !named && t.to === ctx.directorId; // the director's stand-in (B7): labelled as such
    const who = named ? ctx.nameOf(t.to) : standin ? `${ctx.nameOf(t.to)}'s stand-in` : byJob ? `background research (${by})` : ctx.nameOf(by);
    if (t.private) { // the answer goes to the thread alone: no room chat, no record line, nothing for the voice
      const steps = (progress.get(id) || []).map((x) => ({ label: x.label, state: 'done' }));
      ctx.chatPost({ id: `task-${id}`, status: 'done', ...(steps.length ? { steps } : {}), who: t.to, via: 'chat', task: id, ...where(t), text: `${full || ''}${art ? `${full ? '\n\n' : ''}Wrote ${art.id} v${art.version}.` : ''}`.trim() }, keep(t));
      progress.delete(id); secrets.delete(id);
      return t;
    }
    if (t.bench) { // a bench proposal: folded into one shared chat card, silent (never spoken aloud over the presenter)
      ctx.bench?.recordProposal?.(t.bench.id, t.to, t.result, id);
      progress.delete(id);
      return t;
    }
    // B59: a card carries only an answer meant for the human: no quote of the human, no task text, no "Answering Sam:"
    // preamble; an internal note (holding, handed over, said aloud, for <agent>) stays in the feed (the TASK line above).
    // Said aloud (B204), there is no card: the spoken answer is the answer; the agent's own card is withdrawn.
    // B204 (17 Dec, Test 3, 08:51:45 and 08:52:18): Alpha said its three sentences, then delivered "Said aloud: three
    // sentences..." (a chat line that lit the unread dot); Codex said its lines and the room posted them to the chat too.
    // A delivery whose answer was spoken posts nothing to the chat: no copy of the spoken words, no note that it spoke.
    // Spoken: its own room block (aloud), task.deliver aloud, or a room.say of its own for this task (voiced). A written
    // answer with more in it than what was said (not the same words, not a note about speaking) is still posted.
    const voiced = by === t.to && Array.isArray(t.voiced) && t.voiced.length > 0;
    const spokenText = spokenOf(d) || (voiced ? t.voiced.join(' ') : '');
    const saidAloud = !!aloud || voiced;
    // (review: a note about speaking is set aside, and only what is left is compared: "I said it aloud. The shortlist is
    // Mark and Anne." still posts the shortlist)
    const rest = answerAfterNote(answer);
    const spoken = saidAloud && (!rest || (spokenText ? sameWords(rest, spokenText) : true));
    // the agent's own progress card (a remote task's, or a named agent's job card): replaced by the answer, one message
    // per task, or withdrawn when there is nothing for the human
    const jid = (named || standin) && byJob ? String(by).slice(4) : null;
    const cardId = t.remote ? `task-${id}` : jid ? `job-${jid}` : null;
    const artLine = art ? (t.remote || shown === false ? `Wrote ${art.id} v${art.version}.` : `On the stage: ${art.id}`) : '';
    // a remote agent's card keeps its steps: with nothing for the human it just reads done
    const body = spoken ? '' : (saidAloud ? rest : answer) || (t.remote && !art ? 'Done.' : '');
    // an answer without a doc goes in the chat, where the human can read it; a named or remote agent answers there as
    // itself, pointing at its doc when it wrote one
    const posts = body ? (!art || named || t.remote) : !!art && (named || t.remote);
    let posted = false;
    if (posts) {
      const steps = (progress.get(id) || []).map((x) => ({ label: x.label, state: 'done' }));
      const jobSteps = jid ? (ctx.jobs?.get?.(jid)?.steps || []).map(({ label }) => ({ label, state: 'done' })) : [];
      const text = [body, artLine].filter(Boolean).join('\n\n');
      const msg = ctx.chatPost({ ...(t.remote ? { id: cardId, status: 'done', ...(steps.length ? { steps } : {}) } : jid ? { id: cardId, status: 'done', ...(jobSteps.length ? { steps: jobSteps } : {}) } : {}), who: t.to, via: 'chat', task: id, text, ...(humanAsk(ctx, t.from) ? { asked: 'human' } : {}), ...(standin ? { standin: true } : {}) });
      ctx.bus.emit(t.to, 'CHAT', `${ctx.nameOf(t.to)}: ${oneLine(msg.text, 300)}`, { data: { msg } }); // the chat is rebuilt from events
      posted = true;
    } else if (cardId) {
      const msg = ctx.chatPost({ id: cardId, who: t.to, via: 'chat', task: id, text: '', status: 'done', gone: true }, { persist: false });
      ctx.bus.emit(t.to, 'CHAT', `${ctx.nameOf(t.to)}'s card for ${id} withdrawn (nothing for ${ctx.names.human} in it)`, { data: { msg } });
    }
    progress.delete(id);
    // no recaps (9 Dec: "I don't need you"): the answer is already in the chat, and an artifact on the stage
    const staged = art && shown !== false;
    const solicited = t.from === ctx.humanId || ctx.config.participants.find((p) => p.id === t.from)?.kind === 'voice';
    if (!answer && !art && !saidAloud) { // B59: only a note: the host knows it landed, and says nothing
      ctx.inject(ctx.sysItem(`[TASK ${id} delivered by ${who}] For "${oneLine(t.ask, 160)}": ${said?.line ? `its answer is its own line in the chat: "${oneLine(said.line.text, 300)}"` : t.result ? `${who}'s own note: ${oneLine(t.result, 300)}` : 'no answer'}. (${said?.line ? `${ctx.names.human} reads it there` : `Nothing for ${ctx.names.human} in it`}: say nothing about it.)`), 'no');
      return t;
    }
    const where2 = posted ? 'in the chat' : '';
    const tell = saidAloud
      ? `(${who} ${voiced && !aloud ? 'said' : 'is saying'} it aloud in its own voice${posted ? `, and ${art && spoken ? 'its doc' : 'the written answer'} is in the chat` : ''}. Say nothing about it: no relay, no recap, no "${who} says". If ${ctx.names.human} asks you about it afterwards, answer briefly.)`
      : `(It is already ${[where2, staged ? 'on the stage' : ''].filter(Boolean).join(' and ') || 'with the room'}: ${ctx.names.human} reads it there. Do not recap, summarise or advise on it. If ${ctx.names.human} is waiting on it, one line on where it is${named ? `, credited to ${who}` : ''} ("${staged ? "It's on the stage." : "It's in the chat."}"); otherwise say nothing.)`;
    const shownText = answer || t.result;
    ctx.inject(ctx.sysItem(`[TASK ${id} delivered by ${who}] For "${oneLine(t.ask, 160)}":\n${shownText ? (shownText.length > 4000 ? `${shownText.slice(0, 4000)}\n(... the full answer is in the chat)` : shownText) : '(see the artifact)'}${art ? `\nArtifact: ${art.id} v${art.version}.` : ''}\n${tell}`), saidAloud ? 'no' : 'when_idle', { solicited }); // said aloud by its agent: the host has nothing to add, and asking it for a line got "Alright." after every answer (test call, 11 Dec)
    return t;
  }

  /** B133 (15 Dec, a planning room: Claude left t1, t2 and t20 accepted after doing them; its orb said "could y... 2:33"
   *  for minutes). A task an agent holds (accepted or working, its own, not private or bench work). */
  const heldBy = (by) => [...tasks.values()].filter((x) => x.to === by && x.owner === by && ['accepted', 'working'].includes(x.status) && !x.private && !x.bench && !x.context?.bench);
  /** The task an act answers, decided before the act runs (a task taken meanwhile is never the one it answered): the one
   *  it names (room.say `task`), else the only task it holds. Several held and none named: null, nothing closes. */
  const answering = (by, named = null) => {
    const held = heldBy(by);
    if (named) return held.find((x) => x.id === named)?.id || null;
    return held.length === 1 ? held[0].id : null;
  };
  /** B204: the task a line of `by` is said for: the one it names (also one the room already closed for it after its
   *  first line, B133: until its own delivery), else the only one it holds. -> the task id, or null */
  const voicedTarget = (by, named = null) => {
    if (named) {
      const t = tasks.get(named);
      return t && t.to === by && (OPEN.has(t.status) || (t.status === 'delivered' && !!t.closed_by_room && t.owner === by)) ? t.id : null;
    }
    return answering(by, null);
  };
  /** B204: `by` said a line aloud (room.say) for task `id` (voicedTarget, fixed when the line was asked for): the task
   *  remembers it, so its delivery posts nothing to the chat. -> the task id, or null */
  const noteVoiced = (by, id, text) => {
    const t = id ? tasks.get(id) : null;
    if (!t || t.to !== by || !String(text || '').trim()) return null;
    t.voiced = [...(t.voiced || []), String(text).trim().slice(0, 1200)].slice(-6);
    return id;
  };
  /** Close task `id` that `by` answered by acting on it (it started the walkthrough, posted the page, said the answer):
   *  quietly, since the act was the answer (no chat card, nothing for the host). `why`: what it did. With nothing else
   *  held, its busy status goes back to idle. -> the task closed, or null */
  const closeHeld = async (by, why, id) => {
    if (!id || !tasks.has(id)) return null;
    const done = await serial(id, async () => {
      const cur = get(id);
      if (!['accepted', 'working'].includes(cur.status) || cur.owner !== by || cur.to !== by) return null;
      clearTimeout(timers.get(cur.id)); timers.delete(cur.id);
      Object.assign(cur, { status: 'delivered', closed_by_room: why });
      progress.delete(cur.id);
      return save(cur, 'TASK', `${cur.id} closed: ${ctx.nameOf(by)} ${why} (B133)`);
    });
    if (!done) return null;
    const still = [...tasks.values()].some((x) => x.to === by && x.owner === by && ['accepted', 'working'].includes(x.status));
    const st = by === ctx.directorId ? ctx.memory?.info?.()?.director : ctx.memory?.info?.()?.statuses?.[by];
    if (!still && st && ['reading', 'thinking', 'writing'].includes(st.state)) try { ctx.memory?.setDirector?.({ state: 'idle', via: 'room' }, by); } catch { /* best effort */ }
    return done;
  };

  // B131 (15 Dec 08:07:27): Planner's live session declined t14, "meant for Claude, not Planner", and a stand-in job of
  // Planner's took it, spoke, and moved its paused tour on. A named agent's decline goes to the host with one line (the
  // reason names whom it was for: the host hands it on or answers), never to a stand-in job of the agent that said no.
  // Its answer is no longer owed, and a floor it holds (a paused tour's) goes back, the tour still paused. Only the
  // director's decline keeps the background job (contract v1.1).
  const decline = (id, { reason = '' }, by) => serial(id, async () => {
    const t = get(id); mustBeOpen(t);
    if (String(t.owner).startsWith('job:')) throw err(409, `task ${id} is already with a background job (${t.owner})`);
    if (t.owner ? t.owner !== by : t.to !== by) throw err(409, `task ${id} is not yours to decline`);
    clearTimeout(timers.get(t.id)); timers.delete(t.id); // (review: its accept window may not hand it to a job meanwhile)
    const why = `${ctx.nameOf(by)} declined${reason ? `: ${oneLine(reason, 200)}` : ''}`;
    if (!isNamedId(t.to)) {
      Object.assign(t, { status: 'queued', owner: null, note: why });
      await save(t, 'TASK', `${id} declined by ${ctx.nameOf(by)}${reason ? `: ${oneLine(reason, 200)}` : ''}`);
      fallback(t, `${ctx.nameOf(by)} declined`);
      return t;
    }
    withdrawAnswer(ctx, id, `${ctx.nameOf(by)} declined it`);
    if (ctx.floor?.to === by) releaseFloor(ctx, `${ctx.nameOf(by)} declined ${id}`);
    if (t.bench || t.context?.bench) { // (review: work the room started is nothing he said: settled quietly, its card too)
      Object.assign(t, { status: 'cancelled', owner: null, note: why });
      await save(t, 'TASK', `${id} declined by ${ctx.nameOf(by)}${reason ? `: ${oneLine(reason, 200)}` : ''}`);
      if (t.context?.bench) ctx.bench?.settled?.(t);
      return t;
    }
    Object.assign(t, { status: 'cancelled', owner: null, note: `${why}; the host has it` });
    await save(t, 'TASK', `${id} declined by ${ctx.nameOf(by)}${reason ? `: ${oneLine(reason, 200)}` : ''}; the host has it`);
    const words = t.said?.length ? t.said.join(' ') : t.words || t.heard || t.ask; // his own words, never the room's prompt around them
    tellHost(ctx, `[TASK ${id} declined by ${ctx.nameOf(by)}${reason ? `: ${oneLine(reason, 200)}` : ''}] ${ctx.names.human} had said: "${oneLine(words, 400)}". It is yours now: if it was meant for someone else, hand it to them; if it asks for an answer, give it in one line; otherwise say nothing.`, 'when_idle');
    return t;
  });

  const fail = (id, note) => serial(id, () => failNow(get(id), note));
  async function failNow(t, note) {
    const id = t.id; if (!OPEN.has(t.status)) return t;
    Object.assign(t, { status: 'failed', note: String(note).slice(0, 500), ...(t.remote ? { lease_until: null } : {}) });
    queuedAt.delete(id);
    withdrawAnswer(ctx, t.id, 'the task failed'); // B88: no answer is coming
    await save(t, 'TASK', `${id} failed: ${oneLine(note, 200)}`);
    if (t.context?.bench) ctx.bench?.settled?.(t);
    if (t.remote) {
      const steps = (progress.get(id) || []).map((x) => ({ label: x.label, state: 'done' }));
      const msg = ctx.chatPost({ id: `task-${id}`, who: t.to, via: 'chat', task: id, status: 'failed', ...(steps.length ? { steps } : {}), ...where(t), text: t.private ? `Could not answer: ${oneLine(note, 400)}` : `**${id}** failed: ${oneLine(note, 400)}` }, keep(t));
      ctx.bus.emit(t.to, 'CHAT', `${ctx.nameOf(t.to)}: ${oneLine(msg.text, 300)}`, { data: { msg } });
      progress.delete(id);
    }
    ctx.inject(ctx.sysItem(`[TASK ${id} failed] "${oneLine(t.ask, 160)}": ${note}. If it matters, say it could not be done yet.`), 'no');
    return t;
  }

  /** B38: take back a task nobody started (a floor hand-off whose agent never showed up): cancelled, no host line. */
  const cancel = (id, note) => serial(id, async () => {
    const t = get(id); if (t.status !== 'queued') return t;
    clearTimeout(timers.get(id)); clearTimeout(checkTimers.get(id)); checkTimers.delete(id);
    for (const x of waitTimers.get(id) || []) clearTimeout(x); waitTimers.delete(id); queuedAt.delete(id);
    delete t.checking; delete t.offline; withdrawAnswer(ctx, t.id, 'the task was cancelled');
    Object.assign(t, { status: 'cancelled', note: String(note || 'cancelled').slice(0, 500) });
    return save(t, 'TASK', `${id} cancelled: ${oneLine(t.note, 200)}`);
  });
  async function cancelAll() { for (const t of tasks.values()) if (t.status === 'queued') { clearTimeout(timers.get(t.id)); clearTimeout(checkTimers.get(t.id)); checkTimers.delete(t.id); for (const x of waitTimers.get(t.id) || []) clearTimeout(x); waitTimers.delete(t.id); queuedAt.delete(t.id); delete t.checking; Object.assign(t, { status: 'cancelled' }); await save(t, 'TASK', `${t.id} cancelled (room ended)`); } }

  // B41: stop one open task, started or not (the bench card's Stop; B38's cancel only takes back a queued one): its job
  // is killed, a remote claim dropped, and a live session's later delivery refused (409). Nothing is said aloud.
  // silent (B245 review): a cancel discards its lines, never posts them to the chat; its job is marked silent before it
  // is killed, so no "Stopped" card comes back when it finishes
  const stop = (id, { note = '', silent = false } = {}, by) => serial(id, async () => {
    const t = get(id);
    if (!OPEN.has(t.status)) return t;
    clearTimeout(timers.get(id)); clearInterval(timers.get(id)); timers.delete(id); clearTimeout(checkTimers.get(id)); checkTimers.delete(id);
    for (const x of waitTimers.get(id) || []) clearTimeout(x);
    waitTimers.delete(id); queuedAt.delete(id);
    for (const [c, x] of claims) if (x.task === id) claims.delete(c);
    delete t.checking; delete t.offline; withdrawAnswer(ctx, t.id, silent ? 'the task was cancelled' : 'the task was stopped', { silent });
    const job = String(t.owner || '').startsWith('job:') ? t.owner.slice(4) : null;
    if (job && silent) { const j = ctx.jobs?.get?.(job); if (j?.spec) j.spec.silent = true; }
    Object.assign(t, { status: 'cancelled', note: String(note || `stopped by ${ctx.nameOf(by)}`).slice(0, 500), ...(t.remote ? { lease_until: null } : {}) });
    await save(t, 'TASK', `${id} cancelled by ${ctx.nameOf(by)}${note ? `: ${oneLine(note, 200)}` : ''}`);
    if (job) ctx.jobs?.cancel?.(job);
    if (t.remote) ctx.chatPost({ id: `task-${id}`, who: t.to, via: 'chat', task: id, status: 'cancelled', ...where(t), text: `Stopped: ${head(t)}`, steps: [] }, { persist: false });
    progress.delete(id);
    if (t.context?.bench) ctx.bench?.settled?.(t);
    return t;
  });

  // ---------- remote agents: claim, renew, steps, result, fail, release (contract v1.3) ----------
  const claims = new Map(); // claim id -> { task, agent, expires } (memory only)
  const finals = new Map(); // claim id -> the answer to its result: a replayed result returns it
  const progress = new Map(); // task id -> steps a remote agent streamed (shown on its chat message)
  const leaseMs = () => (Number(ctx.config.remote?.lease_s) || 60) * 1000;
  const LOST_MAX = 3;
  const STEPS_MAX = 200;
  const gone = () => err(409, 'this claim is no longer valid (the lease ran out, the task was settled or taken over); wait for work again');
  const held = (c, agent) => { const x = claims.get(c); if (!x || x.agent !== agent) throw gone(); return x; };
  // inside the task's serial section: is this claim still the task's current one?
  async function current(c, x) {
    const t = tasks.get(x.task);
    if (claims.get(c) !== x || !t || t.status !== 'working' || t.owner !== x.agent) { claims.delete(c); throw gone(); }
    if (ctx.now() > x.expires) { claims.delete(c); await requeueNow(t, `${ctx.nameOf(x.agent)} stopped renewing its claim`, true); throw gone(); }
    return t;
  }
  async function requeueNow(t, note, lost) {
    const attempts = (t.attempts || 0) + (lost ? 1 : 0);
    t.attempts = attempts;
    if (lost && attempts >= LOST_MAX) return failNow(t, `${note} (${LOST_MAX} times)`);
    Object.assign(t, { status: 'queued', owner: null, lease_until: null, note: String(note).slice(0, 500) });
    queuedAt.set(t.id, ctx.now());
    await save(t, 'TASK', `${t.id} back in the queue: ${oneLine(note, 200)}`);
    ctx.bus.emit(t.to, 'AGENT', `${ctx.nameOf(t.to)}: ${t.id} ${lost ? 'lease lost' : 'released'}, back in the queue`, { data: { agent: t.to, task: t.id, event: lost ? 'lease_lost' : 'released', attempts } });
    ctx.chatPost({ id: `task-${t.id}`, who: t.to, via: 'chat', task: t.id, status: 'queued', ...where(t), text: `Queued again: ${oneLine(head(t), 200)}`, steps: [] }, { persist: false });
    progress.delete(t.id);
    ctx.agents?.wake(t.to);
    return t;
  }
  const remoteTask = (id, agent) => { const t = tasks.get(id); if (!t || !t.remote || t.to !== agent) throw err(404, `no task "${id}" for you`); return t; };
  const remote = {
    // queued tasks addressed to this agent, oldest first
    queued: (agent) => [...tasks.values()].filter((t) => t.remote && t.to === agent && t.status === 'queued'),
    holding: (agent) => [...claims.values()].filter((x) => x.agent === agent),
    lastStep: (id) => progress.get(id)?.at(-1)?.label || null,
    claim: (id, agent, { max = 2 } = {}) => serial(id, async () => {
      const t = remoteTask(id, agent);
      if (t.status !== 'queued') throw err(409, `task ${id} is already ${t.status}`);
      if (remote.holding(agent).length >= max) throw Object.assign(err(429, `you already hold ${max} claims; finish one first`), { body: { retry_after: 5 } });
      const expires = ctx.now() + leaseMs();
      const c = `c_${crypto.randomBytes(24).toString('base64url')}`;
      const x = { task: id, agent, expires };
      claims.set(c, x); // reserved before the write, so two claims racing on different tasks both see it
      const before = { ...t };
      Object.assign(t, { status: 'working', owner: agent, lease_until: new Date(expires).toISOString(), note: `${ctx.nameOf(agent)} is on it` });
      try { await save(t, 'TASK', `${id} claimed by ${ctx.nameOf(agent)} (remote)`); } catch (e) { claims.delete(c); Object.assign(t, before); throw e; }
      queuedAt.delete(id);
      ctx.chatPost({ id: `task-${id}`, who: agent, via: 'chat', task: id, status: 'running', ...where(t), text: working(t), steps: [] }, { persist: false });
      return { claim: c, expires, task: t };
    }),
    renew: async (c, agent) => {
      const x = held(c, agent);
      return serial(x.task, async () => {
        const t = await current(c, x);
        x.expires = ctx.now() + leaseMs();
        t.lease_until = new Date(x.expires).toISOString(); // memory only: a renewal is not a change worth a snapshot
        return { expires: x.expires, task: t };
      });
    },
    steps: async (c, agent, list) => {
      const x = held(c, agent);
      return serial(x.task, async () => {
        const t = await current(c, x);
        const p = progress.get(t.id) || [];
        for (const s of list) {
          if (p.length >= STEPS_MAX) break;
          p.push({ label: s.label, tool: s.tool || 'Read' });
          ctx.bus.emit('tool', stepTag(s.tool || 'Read'), `${t.id} ${s.label}`, { data: { task: t.id, agent, tool: s.tool || null, remote: true } });
        }
        progress.set(t.id, p);
        ctx.chatPost({ id: `task-${t.id}`, who: agent, via: 'chat', task: t.id, status: 'running', ...where(t), text: working(t),
          steps: p.map((s, i) => ({ label: s.label, state: i === p.length - 1 ? 'running' : 'done' })) }, { persist: false });
        return { ok: true, steps: p.length };
      });
    },
    // writeDoc(t) -> the artifact or null: runs inside the serial section, after the claim is re-checked
    result: async (c, agent, { text, writeDoc }) => {
      if (finals.has(c)) return { ...finals.get(c), duplicate: true };
      const x = held(c, agent);
      return serial(x.task, async () => {
        if (finals.has(c)) return { ...finals.get(c), duplicate: true };
        const t = await current(c, x);
        const art = writeDoc ? await writeDoc(t) : null;
        claims.delete(c);
        await deliverNow(t, { artifact: art?.id, summary: text }, agent);
        const out = { task: t, ...(art ? { artifact: { id: art.id, version: art.version } } : {}) };
        finals.set(c, out); if (finals.size > 200) finals.delete(finals.keys().next().value);
        return out;
      });
    },
    fail: async (c, agent, error) => {
      const x = held(c, agent);
      return serial(x.task, async () => { const t = await current(c, x); claims.delete(c); return { task: await failNow(t, `${ctx.nameOf(agent)} could not do it: ${oneLine(error, 400)}`) }; });
    },
    release: async (c, agent) => {
      const x = held(c, agent);
      return serial(x.task, async () => { const t = await current(c, x); claims.delete(c); return { task: await requeueNow(t, `${ctx.nameOf(agent)} released it`, false) }; });
    },
    // the agent was revoked: its claims die and its open tasks fail (nobody else may read them)
    drop: async (agent, why) => {
      for (const [c, x] of claims) if (x.agent === agent) claims.delete(c);
      for (const t of [...tasks.values()].filter((y) => y.remote && y.to === agent && OPEN.has(y.status))) await serial(t.id, () => failNow(t, why));
    },
    // leases that ran out go back to the queue; queued tasks nobody claimed in time fail
    sweep: async (now = ctx.now()) => {
      const work = [];
      for (const [c, x] of claims) {
        if (now <= x.expires) continue;
        claims.delete(c);
        work.push(serial(x.task, async () => { const t = tasks.get(x.task); if (t?.status === 'working' && t.owner === x.agent) await requeueNow(t, `${ctx.nameOf(x.agent)} stopped renewing its claim`, true); }));
      }
      const limit = (Number(ctx.config.remote?.claim_timeout_s) || 600) * 1000;
      for (const [id, at] of queuedAt) {
        if (now - at <= limit) continue;
        queuedAt.delete(id);
        work.push(serial(id, async () => {
          const t = tasks.get(id);
          if (t?.status !== 'queued' || !t.remote) return;
          await failNow(t, `${ctx.nameOf(t.to)} did not pick it up within ${Math.round(limit / 60000)} min${ctx.agents?.connected(t.to) ? '' : ' (it is offline)'}`);
        }));
      }
      await Promise.all(work.map((p) => p.catch((e) => ctx.bus.emit('system', 'ERROR', `remote sweep: ${e.message}`))));
    },
  };

  const list = ({ open } = {}) => [...tasks.values()].filter((t) => !open || OPEN.has(t.status));

  // the voice's view of the work in flight (part of its instructions)
  function summary() {
    const open = list({ open: true }).slice(-6);
    const done = [...tasks.values()].filter((t) => t.status === 'delivered').slice(-2);
    if (!open.length && !done.length) return '';
    const line = (t) => `- ${t.id} ${t.status}${t.owner ? ` (${String(t.owner).startsWith('job:') ? (isNamedId(t.to) ? ctx.nameOf(t.to) : 'background job') : ctx.nameOf(t.owner)})` : ''}: "${oneLine(t.ask, 140)}"${t.artifact ? ` -> ${t.artifact.id} v${t.artifact.version}` : ''}`;
    return `# Tasks (handoffs in flight; never answer these yourself)\n\n${[...open, ...done].map(line).join('\n')}`;
  }

  // B237 review: a job's room block whose artifact write failed after its task was delivered: the task says so
  const writeFailed = (id, note) => serial(id, async () => {
    const t = tasks.get(id); if (!t) return null;
    Object.assign(t, { write_failed: true, note: String(note).slice(0, 500) });
    return save(t, 'TASK', `${id}: ${oneLine(note, 200)} (its answer said it was done; it is not)`);
  });
  /** S20 review (P1): a task as `agent` may see it: a private one's own ask to its recipient alone (a live session's
   *  task.list and task.accept; a local job gets it from askOf) */
  const forAgent = (t, agent) => (t?.private && agent && agent === t.to && secrets.has(t.id) ? { ...t, ask: secrets.get(t.id) } : t);
  return { writeFailed, askOf, promptOf, forAgent, create, continues, goOn, accept, update, deliver, answering, voicedTarget, noteVoiced, closeHeld, decline, fail, cancel, stop, cancelAll, list, get: (id) => tasks.get(id) || null, summary, directorLive, watching, watchingNow, autoAccept, attached: agentAttached, sessionLive, sessionInfo, presenceWaitMs, sessionSeen, seen: () => { ctx.directorSeen = Date.now(); }, remote };
}

// "Claude, can you ..." or "Gemini, dig into ..." at the start of a human turn addresses that agent directly
// (dogfood #29, contract v1.3): every agent by its name and aliases; the director also by its STT mishearings
const reEsc = (n) => n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
export function addressOf(ctx, text) {
  const agents = ctx.config.participants.filter((p) => p.kind === 'agent');
  const table = [];
  for (const p of agents) {
    const names = [p.name, ...(p.aliases || [])].filter(Boolean);
    if (p.id === ctx.directorId && /^claude$/i.test(p.name)) names.push('cloud', 'claude code', 'clyde', 'the code session', 'the claude code session');
    for (const n of names) table.push([n, p.id]);
  }
  if (!table.length) return null;
  table.sort((a, b) => b[0].length - a[0].length); // the longest name wins ("claude code" before "claude")
  const re = new RegExp(`^\\s*(?:ok(?:ay)?|hey|so|and)?[\\s,]*(${table.map(([n]) => reEsc(n)).join('|')})\\s*[,:!.]\\s+(.{6,})$`, 'is');
  const m = String(text).match(re);
  if (!m) return null;
  const said = m[1].toLowerCase().replace(/\s+/g, ' ');
  const hit = table.find(([n]) => n.toLowerCase().replace(/\s+/g, ' ') === said);
  return hit ? { to: hit[1], ask: m[2].trim() } : null;
}
// B125 (12 Dec, a planning room): "I'd like Codex to set up an alternative to the rooms page" (15:37:40) and "I want a
// separate artifact that would be made by Codex" (15:51:52) named Codex, asked it for work, and nobody got it: only
// "Codex, ..." at the start of a turn was a task. A sentence that asks ONE named agent for work makes that agent's task
// through the same path; the whole turn is the ask. Asking: "can / could / would / will <agent> ...", "I'd like / I want /
// I need <agent> to ...", "ask / tell / get / have <agent> to ...", "<agent> should / can / must / please ...",
// "<agent>, please / can you / I want you ...", or a sentence that wants something ("I want", "we need", "I'd like",
// "I'd love") made by, from or for <agent>. Not asking: talking about an agent ("while Codex was speaking"), its work
// ("Codex's page"), a request said no to in its own clause ("don't ask Codex to"), a preference ("I'd prefer Codex"),
// praise ("I love the design by Codex"). Only an agent's own name counts here: its aliases and the director's
// mishearings ("cloud") only where they open the turn (addressOf). Two agents asked, together or in turn: the host
// coordinates it (null).
const REQ_LEAD = "(?:(?:ok(?:ay)?|so|and|but|also|now|then|hey|well|yeah|yes|right|alright|please|actually|maybe|perhaps|um+|uh+)[\\s,]+)*"; // (S25 B333: "Maybe Alpha could comment")
const WANT = "(?:i|we)\\s+(?:really\\s+|also\\s+|just\\s+)?(?:want|need)|(?:i|we)(?:'d|\\s+would)\\s+(?:really\\s+|also\\s+)?(?:like|love|want)";
const WANT_LEAD = new RegExp(`^\\W*${REQ_LEAD}(?:${WANT})\\b`, 'i');
const NEGATED = /\b(?:don'?t|do not|doesn'?t|does not|didn'?t|never|no need|shouldn'?t|should not|won'?t|can'?t|cannot|couldn'?t|wouldn'?t|not)\b/i;
const MODAL = "(?:can|could|would|will)(?!n?'t)";
const SEP = "(?:^|[,;:]|\\b(?:and|but|then|also|so)\\b)"; // where a request may begin inside a sentence
/** Which agents a sentence asks for work, each as a subject ("Can Mango and Orchard ..." asks both; "compare Orchard and
 *  Claude" asks neither: they are what is compared). `names`: [name, id] of every agent, by its own name. */
function askedIn(s, names) {
  const one = `@?(?:${names.map(([n]) => reEsc(n)).join('|')})(?![\\p{L}\\p{N}'’])`; // an agent, never its work ("Codex's page")
  const SUBJ = `(${one}(?:\\s*(?:,|&|\\band\\b|\\bor\\b|\\bplus\\b)\\s*(?:the\\s+)?${one})*)`;
  const res = [
    `${SEP}\\s*${REQ_LEAD}${MODAL}\\s+(?:you\\s+)?(?:please\\s+)?(?:ask\\s+|get\\s+|have\\s+|let\\s+)?${SUBJ}(?!${DESCRIBES})`,
    `\\b(?:${WANT})\\s+${SUBJ}\\s+to\\b`,
    `\\b(?:ask|tell|get|have)\\s+${SUBJ}\\s+to\\b`,
    `${SEP}\\s*${REQ_LEAD}${SUBJ}\\s*(?:,\\s*)?(?:should|${MODAL}|must|needs? to|has to|please)\\b(?!${DESCRIBES})`, // B244: never "Codex could be bigger"
    `${SUBJ}\\s*,\\s*(?:please\\b|${MODAL} you\\b|i\\s+(?:want|need)\\s+you\\b|i'?d like you\\b)`,
    // S21 B297 (19 Dec 16:44:01): "And then, in the meantime, please Alpha get ready for presentation later on." asked
    // Alpha and made no task: "please <agent> <does something>", and "can you please, <agent>, ..."
    // (review P2) only where a request starts (a sentence or a clause after a comma, "and", "then": never "to please Alpha
    // customers"), and the words after the name are looked at, not taken, so "Please Alpha don't ..." stays a refusal
    `${SEP}\\s*(?:(?:ok(?:ay)?|so|and|but|also|now|then|hey|well|yeah|yes|right|alright|actually|um+|uh+)[\\s,]+)*please[\\s,]+${SUBJ}(?!${DESCRIBES})(?=\\s*,?\\s+(?!(?:is|was|are|were|has|had|did|does|and|or|too|as well)\\b)\\p{Ll})`,
    `\\b${MODAL}\\s+you\\s+(?:please\\s*)?,\\s*${SUBJ}\\s*,`,
    // S25 review P2 (tasks.mjs:1126): "... and then you, Claude, highlight a few things" (or "maybe you, Claude, could
    // also highlight"): "you, <agent>," then an imperative or a modal, where a request starts ("Thank you, Claude, that
    // was great" is no request: "you" follows no request start, and "that" is no verb)
    `${SEP}\\s*${REQ_LEAD}you\\s*,\\s*${SUBJ}\\s*,\\s*(?=(?:(?:please|also|just|then|now|maybe|perhaps)\\s+)*(?:${MODAL}\\b|(?!(?:is|was|are|were|has|had|have|did|does|do|and|or|too|that|this|it|i|we|you|thanks?)\\b)\\p{Ll}))`,
    ...(WANT_LEAD.test(s) ? [`\\b(?:by|from|for)\\s+${SUBJ}`] : []),
  ];
  const ids = new Set();
  for (const x of res) {
    const re = new RegExp(x, 'giu');
    for (let m; (m = re.exec(s));) {
      // said no to: before it in its clause ("don't ask Codex to"), or in its first words ("Codex should definitely not",
      // "can Codex please not"); "why the page does not load" is no refusal
      const before = s.slice(0, m.index).split(/[,;]|\bbut\b/i).at(-1);
      const after = s.slice(m.index + m[0].length).split(/\s+/).filter(Boolean).slice(0, 3).join(' ');
      if (NEGATED.test(`${before} ${m[0]} ${after}`)) continue;
      // (S21 review P2) "please Alpha Academy parents": a product or topic named after the agent is no address
      if (/\bplease[\s,]+@?\S+$/i.test(m[0]) && /^\s*,?\s+(?!I\b)[A-Z]/.test(s.slice(m.index + m[0].length))) continue;
      for (const [n, id] of names) if (new RegExp(`(?<![\\p{L}\\p{N}])@?${reEsc(n)}(?![\\p{L}\\p{N}'’])`, 'iu').test(m[1])) ids.add(id);
    }
  }
  return ids;
}
/** The agent a spoken or typed turn asks for something, and the ask: "Codex, ..." (addressOf: the words after the name)
 *  or a sentence asking one named agent for work (the whole turn). null: none, or more than one agent asked. */
export function requestOf(ctx, text) {
  const { a, hit, t } = asked(ctx, text);
  if (hit.size !== 1) return null;
  return a || { to: [...hit][0], ask: t };
}
/** B131 review: every agent the turn asks, as ones to act ("Can Orchard and Mango compare notes?" asks both) */
export const askedAll = (ctx, text) => [...asked(ctx, text).hit];
/** S25 B333 (21 Dec, 15:48:12): "Claude, ... Maybe Alpha could comment two things on the web artifact, and then maybe
 *  you, Claude, could also highlight a few things" made one task, Claude's. A turn whose sentences or clauses (split at a
 *  full stop, a semicolon, "then", or "but"/"and" before an agent called by name) each ask one agent, two or more agents in all,
 *  asks each of them for its own part: -> [{ to, part }] (the clauses asking it, and the unnamed ones that follow them;
 *  the order he said them in), or null. A joint ask, two agents in one clause ("Can Codex and Claude compare their
 *  notes?"), is not this: the host coordinates it (B125).
 *  S25 review P1 (tasks.mjs:1130): "Claude, review the confidential acquisition. Alpha, don't do anything" made Alpha (a
 *  remote agent) a task holding the whole turn. A clause that tells an agent not to act ("don't", "no need", "not you",
 *  "wait", "stand by") assigns it nothing, nor does a control of the tour it presents ("Codex, keep talking": the tour's,
 *  walkthrough.mjs); the agents asked still get only their own clauses: one agent asked beside one held or steered is a
 *  partition too. */
const HOLD = /^\W*(?:(?:and|but|so|ok(?:ay)?|please|just|you|for now)[\s,]+)*(?:(?:don'?t|do not|never)\b(?!\s+forget\b)|no need\b|not (?:you|yet|now|for you)\b|nothing (?:for|from) you\b|never ?mind\b|(?:(?:can|could|should|may|will)\s+)?(?:wait|hold(?: on| off| back)?|stand by|stay (?:out|quiet|put|out of it)|sit (?:this|it) out)\b(?!\s+(?:for|until|till|on)\b))/i;
export const holdsOff = (rest) => HOLD.test(String(rest || '').replace(/[’]/g, "'"));
export function askedEach(ctx, text) {
  const t = String(text || '').replace(/[’]/g, "'").trim();
  if (!t) return null;
  const host = ctx.config.participants.find((p) => p.kind === 'voice' && (p.role === 'host' || p.host))?.id;
  const agents = ctx.config.participants.filter((p) => p.kind === 'agent' && p.name);
  if (!agents.length) return null;
  const alt = (p) => [p.name, ...(p.aliases || [])].filter(Boolean).map(reEsc).join('|');
  const ANY = new RegExp(`(?<![\\p{L}\\p{N}])@?(?:${agents.map(alt).join('|')})(?![\\p{L}\\p{N}'])`, 'iu');
  const byName = new RegExp(`\\s*[,;]?\\s+(?:but|and|while|whereas)\\s+(?=@?(?:${agents.map(alt).join('|')})(?![\\p{L}\\p{N}'])\\s*[,:])`, 'giu'); // (only a name said to: "but Codex, wait"; never "and Codex should review it")
  const clauses = t.split(/(?<=[.!?;])\s+|\s*[,;]\s*(?:and\s+)?then\b\s*|\s+and then\b\s*/i).flatMap((x) => x.split(byName)).map((x) => x.trim()).filter((x) => /\p{L}/u.test(x));
  if (clauses.length < 2) return null;
  const w = ctx.walk?.state?.();
  const presenter = w && !['done', 'stopped', 'ended', 'failed'].includes(w.status) ? w.by : null;
  const out = []; const off = [];
  let cur = null; // the part the unnamed clauses that follow go on
  for (const c of clauses) {
    const hit = [...asked(ctx, c).hit].filter((id) => id !== host);
    if (hit.length > 1) return null; // a joint ask in one of them: the host's to coordinate
    if (hit.length !== 1) {
      const named = agents.filter((p) => p.id !== host && new RegExp(`(?<![\\p{L}\\p{N}])@?(?:${alt(p)})(?![\\p{L}\\p{N}'])`, 'iu').test(c));
      if (named.length === 1 && (NEGATED.test(c) || holdsOff(c.replace(new RegExp(`^\\W*${REQ_LEAD}`, 'i'), '').replace(ANY, '').replace(/^\W+/, '')))) { off.push(named[0].id); cur = null; continue; } // "Alpha shouldn't touch it"
      if (!named.length && cur) cur.part = `${cur.part} ${c}`; // his words go on with the last agent he asked
      else if (named.length) cur = null;
      continue;
    }
    const p = member(ctx.config, hit[0]);
    const rest = c.replace(new RegExp(`^\\W*${REQ_LEAD}(?:you\\s*,\\s*)?@?(?:${alt(p)})(?![\\p{L}\\p{N}'])\\s*[,:]?\\s*`, 'iu'), '').replace(new RegExp(`[\\s,]*@?(?:${alt(p)})[\\s.!?]*$`, 'iu'), '');
    // said no to, or told to wait: nothing for it (and nothing of the others' for it)
    if (holdsOff(rest)) { off.push(hit[0]); cur = null; continue; }
    // a control of the tour it presents ("Codex, keep talking"): the tour's (walkthrough.mjs), never a task
    const ctl = hit[0] === presenter && rest ? parseControl(rest, { names: [p.name, ...(p.aliases || [])] }) : null;
    if (ctl && !ctl.rest) { off.push(hit[0]); cur = null; continue; }
    const had = out.find((x) => x.to === hit[0]);
    if (had) had.part = `${had.part} ${c}`; else out.push({ to: hit[0], part: c });
    cur = out.find((x) => x.to === hit[0]);
  }
  return out.length >= 2 || (out.length === 1 && off.some((id) => id !== out[0].to)) ? out : null;
}
function asked(ctx, text) {
  const t = String(text || '').replace(/[’]/g, "'").trim();
  const a = addressOf(ctx, t);
  const names = ctx.config.participants.filter((p) => p.kind === 'agent' && p.name).map((p) => [p.name, p.id]);
  const hit = new Set(a ? [a.to] : []);
  if (names.length) {
    for (const s of t.split(/(?<=[.!?])\s+/)) {
      for (const id of askedIn(s, names)) hit.add(id);
      // "..., Orchard, check the numbers." or "Orchard: check it" opening a sentence
      for (const [n, id] of names) if (new RegExp(`^\\W*${REQ_LEAD}@?${reEsc(n)}\\s*[,:]`, 'iu').test(s)) hit.add(id);
    }
  }
  return { a, hit, t };
}
// the ask, when the turn addresses the director (kept for its callers)
export function directAddress(ctx, text) {
  const a = addressOf(ctx, text);
  return a && a.to === ctx.directorId ? a.ask : null;
}

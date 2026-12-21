#!/usr/bin/env node
// The session scorecard (docs/north-star.md, "The scorecard"): every metric of the north-star table, computed from a
// session folder's events.jsonl (plus tasks.jsonl, jobs/, usage.jsonl and config.json when present).
//
//   node scripts/scorecard.mjs <session-dir> [--md] [--json] [--live] [--from <seq|iso>] [--to <seq|iso>] [--run N | --all] [--every <s>]
//
//   (no flag)  a plain table per pillar, coloured on a terminal
//   --md       a compact markdown table per pillar: value, target, verdict as a colour word (green, amber, red, grey)
//   --json     everything, for machines
//   --live     re-reads the folder every 30 s (--every to change) and reprints: read-only, for the director during a call
//   --from/--to  a window inside one folder (one folder can hold several calls: S4, S5 and S6 share alpha-design)
//
// Anything not derivable from what the room logs is "not measured", with the event that would make it measurable.
// Never a guess. Read-only: it writes nothing anywhere. Session folders hold client material: never commit output
// that quotes them (the md and json carry numbers and artifact names only, no transcript text).
import fs from 'node:fs';
import path from 'node:path';
import { fillerOpener } from '../app/src/lib/voice/logic.ts';
import { speechShape } from '../server/speech.mjs';
import { runsOf, billingOf, workOf, serviceOf, SERVICES, PLAN_RUNTIMES } from '../server/usage.mjs';
import { parseControl } from '../server/walkthrough.mjs';
import { sameAsk } from '../server/diagnose.mjs';

// ---------------------------------------------------------------- the north-star targets
export const TARGETS = {
  ack_s: 1, dispatch_s: 5, first_slide_s: 120, dead_air_s: 3, cancelled_rate: 0.10, met_rate: 0.95, parallel: 2, usd_per_hour: 10, usd_per_day: 20,
};
const RESPONSE_WINDOW_MS = 120_000; // a request's response counts within this long of the end of the request
const DEAD_AIR_CAP_MS = 60_000; // an unanswered request is watched this long (or until the human speaks again)
const LINK_MS = 15_000; // a task or floor made this long after a request answers it (when the task carries no turn)
const REPEAT_MS = 180_000; // a later turn this close that asks the same again is a repeat
const SAME_ASK_MS = 30_000; // B191: the same verb on the same thing, this soon, is a repeat in other words (diagnose's repeat-ask)
const MANUAL_FIX_MS = 90_000; // the human doing by hand what he asked for, this soon after, is a manual fix
const MERGE_GAP_MS = 1500; // two transcript segments this close are one turn
const END_WINDOW_MS = 10 * 60_000; // deliverables "at the end": written in the call's last 10 minutes or after

// ---------------------------------------------------------------- reading
const readJsonl = (f) => {
  let txt; try { txt = fs.readFileSync(f, 'utf8'); } catch { return []; }
  const out = [];
  for (const l of txt.split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch { /* a line being written */ } }
  return out;
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const T = (e) => Date.parse(e.ts);
const norm = (s) => String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean);
const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const median = (xs) => pct(xs, 50);
const r1 = (x) => (x == null ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x == null ? null : Math.round(x * 100) / 100);
const r4 = (x) => (x == null ? null : Math.round(x * 1e4) / 1e4);

/** The roster from config.json: who is the human, the host, the agents, and every name each answers to. */
export function rosterOf(config) {
  const P = Array.isArray(config?.participants) ? config.participants
    : Object.entries(config?.participants || {}).map(([k, v]) => ({ id: k, kind: k === 'human' ? 'human' : k === 'voice' ? 'voice' : 'agent', ...v }));
  const human = P.find((p) => p.kind === 'human')?.id || 'human';
  const voices = P.filter((p) => p.kind === 'voice');
  const host = (voices.find((p) => p.role === 'host' || p.host) || voices[0])?.id || 'voice';
  const agents = P.filter((p) => p.kind === 'agent').map((p) => p.id);
  const names = new Map(P.map((p) => [p.id, p.name || p.id]));
  const callNames = P.filter((p) => p.kind !== 'human').map((p) => ({ id: p.id, names: [p.name, ...(p.aliases || [])].filter(Boolean).map(norm) }));
  return { human, host, agents, names, callNames, participants: P };
}

/** --from / --to: a seq number or an ISO time; both inclusive */
export function inWindow(e, { from, to } = {}) {
  const at = (v, side) => {
    if (v == null || v === true) return true;
    if (/^\d+$/.test(String(v))) return side === 'from' ? e.seq >= Number(v) : e.seq <= Number(v);
    const ms = Date.parse(v); return side === 'from' ? T(e) >= ms : T(e) <= ms;
  };
  return at(from, 'from') && at(to, 'to');
}

export function loadSession(dir, win = {}) {
  const config = readJson(path.join(dir, 'config.json')) || {};
  const all = readJsonl(path.join(dir, 'events.jsonl'));
  const events = all.filter((e) => e && e.ts && inWindow(e, win));
  const tasksLog = readJsonl(path.join(dir, 'tasks.jsonl'));
  const usage = fs.existsSync(path.join(dir, 'usage.jsonl')) ? readJsonl(path.join(dir, 'usage.jsonl')) : null;
  const jobFile = (id) => { const f = path.join(dir, 'jobs', `${id}.jsonl`); return fs.existsSync(f) ? readJsonl(f) : null; };
  return { dir, config, events, allEvents: all, tasksLog, usage, jobFile };
}

// ---------------------------------------------------------------- what the human sees and hears
// S24 B328: UI (the theme, the clock, mute), MODE (the floor, recording) and PAGE (a website opened) are screen changes too:
// left out, the S23 room's clock asks (each done in about 40 ms) read as 12 to 45 s waits
const SCREEN_TAGS = new Set(['LAYOUT', 'FILE', 'DRAW', 'COMMENT', 'CHAT', 'STATUS', 'FLOOR', 'TASK', 'JOB+', 'JOB=', 'JOB!', 'WALK', 'AGENDA', 'SETTINGS', 'CAPTIONS', 'READ', 'GREP', 'WEB', 'MCP', 'BASH', 'VISION', 'SAY', 'VOICE', 'ASK', 'UI', 'MODE', 'PAGE']);
const VISIBLE_ACTION = /^(view\.|ui\.|artifact\.(open|write|set_url|open_url|show|focus|flag|remove|archive)|comment\.|agenda\.|settings\.|captions|walkthrough\.|floor\.|stage)/;
/** 'sound', 'screen' or null: how an event reaches the human. The human's own events never count, except a TASK
 *  (the room routing his words shows on the task strip). */
export function visibleKind(e, R) {
  if (e.tag === 'TASK') return 'screen';
  if (e.src === R.human) return null;
  if (e.tag === 'RT') return /^audio started/.test(e.text || '') ? 'sound' : null;
  if (e.tag === 'CLIP') return e.data?.status === 'started' || /^started/.test(e.text || '') ? 'sound' : null;
  if (e.tag === 'ACTION') return VISIBLE_ACTION.test(e.data?.action || e.text || '') ? 'screen' : null;
  return SCREEN_TAGS.has(e.tag) ? 'screen' : null;
}

// B191 (16 Dec 21:10:47, 21:12:25): a reply muted as a filler opener (PREEMPT ... muted) started its audio and was cut
// within the opener hold: nobody heard it. Its "audio started" and its SAY are no acknowledgement; the screen change
// (or the reply said after it) is. -> the Set of such events
export const MUTED_MS = 800; // a host's audio start this soon before its reply is muted is that muted reply's
export function unheardOf(events, R) {
  const out = new Set(); const muted = new Set();
  const isMute = (e) => e.tag === 'PREEMPT' && e.src === R.host && /\bmuted\b|before anyone heard/.test(e.text || '');
  for (const e of events) if (isMute(e) && e.data?.response_id) muted.add(e.data.response_id);
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.src !== R.host) continue;
    if (e.tag === 'SAY' && e.data?.response_id && muted.has(e.data.response_id)) out.add(e);
    else if (e.tag === 'RT' && /^audio started/.test(e.text || '')) {
      // (review: a start that names its reply is matched by id, the PREEMPT before or after it; an older log's start,
      // with no id, by a mute within MUTED_MS after it)
      if (e.data?.response_id) { if (muted.has(e.data.response_id)) out.add(e); continue; }
      for (let j = i + 1; j < events.length && T(events[j]) - T(e) <= MUTED_MS; j++) {
        const x = events[j];
        if (x.src === R.host && x.tag === 'RT' && /^audio started/.test(x.text || '')) break;
        if (isMute(x)) { out.add(e); break; }
      }
    }
  }
  return out;
}

/** Audio that keeps playing is feedback for as long as it plays: [start, end] intervals for the host and agent clips */
export function soundIntervals(events, R, unheard = unheardOf(events, R)) {
  const out = []; let open = null;
  const clips = new Map();
  for (const e of events) {
    if (unheard.has(e)) continue;
    if (e.tag === 'RT' && e.src === R.host) {
      if (/^audio started/.test(e.text)) { if (open != null) out.push([open, open]); open = T(e); }
      else if (/^audio stopped/.test(e.text) && open != null) { out.push([open, T(e)]); open = null; }
    } else if (e.tag === 'CLIP' && e.data?.url) {
      if (e.data.status === 'started') clips.set(e.data.url, T(e));
      else if (clips.has(e.data.url)) { out.push([clips.get(e.data.url), T(e)]); clips.delete(e.data.url); }
    }
  }
  if (open != null) out.push([open, open]);
  for (const s of clips.values()) out.push([s, s]);
  return out;
}

// ---------------------------------------------------------------- requests
const LEAD = /^(?:(?:okay|ok|so|and|but|alright|all right|right|now|then|yeah|yes|um+|uh+|well|actually|also|maybe|just|sweet|cool|great|hey|hi|perfect|good|nice|fine|thanks|thank you)[,.!\s]+)*/;
const IMPERATIVE = /^(go|show|open|put|bring|focus|close|move|make|create|write|draw|add|remove|delete|archive|turn|mute|unmute|start|stop|pause|resume|end|present|walk|explain|tell|give|read|review|highlight|flag|switch|zoom|scroll|next|back|summari[sz]e|reflect|ask|find|search|look|check|fix|take|keep|send|share|play|repeat|try|use|change|update|set|record|note|draft|build|do|run|test|speak|talk|say|continue|skip|hide|split|compare|assign|pick|choose|list|plan|prepare|propose|add)\b/;
const CUES = [
  /\b(can|could|would|will|won't)\s+(you|we|u|someone|somebody|anyone|y'all)\b/,
  /\byou (could|should|can|have to|need to|must) /,
  /\bplease\b/,
  /\bi(?:'d| would)\s+(?:really )?(?:like|love|want)\b/,
  /\bi (?:really )?(?:want|need) /,
  /\blet'?s\b/,
  /\bmake sure\b/,
  /\bgo ahead\b/,
  /\bwhy (?:don't|doesn't|isn't|aren't|can't|didn't|haven't|hasn't|won't) /,
];
/** The request rule (declared in docs/scorecard-baseline.md): a human turn that asks something of the room. A turn is a
 *  request when it carries a request cue ("can you", "could we", "please", "I'd like", "I want", "let's", "why don't
 *  you", "make sure"), opens with an imperative verb (after "okay, so" and a vocative name), or is a question with
 *  "you" in it. Thinking aloud, statements and wishes ("it would be nice to...") are not requests. */
export function isRequest(text, R = { callNames: [] }) {
  let t = norm(text).replace(/[“”"]/g, '');
  if (!t) return false;
  const n = words(t).length;
  for (const c of CUES) if (c.test(t)) return true;
  if (/\?\s*$/.test(t) && /\byou\b/.test(t)) return true;
  // B191 (16 Dec, Test 2): a question to the room with no "you" ("What's the first one?", "Is that the bubbles?",
  // "Is that correct?") asks the room too: a sentence ending in "?" that opens with a question word or an auxiliary
  // (after lead-ins and a vocative). "I think that is the one, right?" opens with neither: thinking aloud.
  const QOPEN = /^(?:what|what's|whats|where|where's|wheres|which|who|who's|whose|when|why|how|how's|is|isn't|are|aren't|was|were|does|doesn't|do|did|can|could|would|will|should|has|have|shall)\b/;
  const lead = (x) => { let y = x; for (let i = 0; i < 3; i++) { y = y.replace(LEAD, ''); const nm = R.callNames.flatMap((c) => c.names).filter(Boolean).find((w) => y.startsWith(`${w},`) || y.startsWith(`${w} `)); if (nm) y = y.slice(nm.length).replace(/^[,.!\s]+/, ''); else break; } return y; };
  if (t.split(/(?<=[.!?])\s+/).some((x) => /\?\s*$/.test(x) && QOPEN.test(lead(x.trim())))) return true;
  const names = R.callNames.flatMap((c) => c.names).filter(Boolean).sort((a, b) => b.length - a.length);
  // "can Neon tell me...", "could Claude...": a modal asking a named member
  if (names.some((nm) => new RegExp(`\\b(can|could|would|will) ${nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t))) return true;
  // strip lead-ins and a vocative ("Alpha, next")
  for (let i = 0; i < 3; i++) {
    t = t.replace(LEAD, '');
    const nm = names.find((x) => t.startsWith(`${x},`) || t.startsWith(`${x} `));
    if (nm) t = t.slice(nm.length).replace(/^[,.!\s]+/, ''); else break;
  }
  if (IMPERATIVE.test(t) && (n >= 2 || /^(next|back|stop|continue|pause|resume)\b/.test(t))) return true;
  return false;
}

/** Who a turn names (first match), by name or alias, word-bounded */
export function namedIn(text, R) {
  const t = ` ${norm(text).replace(/[^a-z0-9' ]+/g, ' ')} `;
  let best = null;
  for (const c of R.callNames) for (const nm of c.names) {
    const i = t.indexOf(` ${nm.replace(/[^a-z0-9' ]+/g, ' ')} `);
    if (i >= 0 && (best == null || i < best.i)) best = { id: c.id, i };
  }
  return best?.id || null;
}

const STOP = new Set('the a an and or but so to of in on at for with from this that these those it its is are was were be been being i you we he she they me my your our his her their them us do does did can could would will should have has had not no yes yeah okay ok just like really please about what which who how why when where there here then than also maybe some any all more most very much one two now going gonna want need get got make let lets thing things kind sort actually'.split(' '));
const content = (s) => new Set(words(norm(s).replace(/[^a-z0-9' ]+/g, ' ')).filter((w) => w.length >= 3 && !STOP.has(w)));
const jaccard = (a, b) => { if (!a.size || !b.size) return 0; let k = 0; for (const x of a) if (b.has(x)) k++; return k / (a.size + b.size - k); };
const REPEAT_MARK = /\b(again|still|i'?m (?:still )?waiting|i am (?:still )?waiting|i (?:already )?(?:said|asked)|i ask(?:ed)? you|as i said|did you (?:hear|get) (?:me|that)|are you there|can'?t hear you|cannot hear you|nothing(?:'s| is)? happening|not working|i don'?t hear)\b/;
// B191: an ask to change the view has a verb of moving it; a remark about the captions ("improving the caption") is not
// one, so the human toggling them while he talks about them is no manual fix (16 Dec 21:10:16)
const VIEW_ASK = /\b(show|open|put (?:up|on)|bring up|pull up|focus|go (?:back )?to|switch|close|hide|turn (?:on|off)|turn (?:the |my |your )?[a-z]+(?: [a-z]+)? (?:on|off)|(?:next|previous) (?:slide|page|step|frame|tab|one)|back to|slide \w+|scroll|zoom|full ?screen|split|mute|unmute)\b|^(?:\W*\w+,\s*)?(?:next|previous|back)\b/;
const HUMAN_VIEW = /^(view\.|ui\.|artifact\.(open|focus|show)|settings\.|captions|stage)/;
// B209 (17 Dec, Test 3, 07:55:09 UTC): the human muting and unmuting counted as fixing a request by hand, and so did
// opening the chat to type in it (view.focus chat). Neither does what an agent was asked to do: they are his own controls
const MUTE_KEYS = new Set(['mute', 'muted', 'hold', 'held', 'expected_rev', 'reason']);
function ownControl(e) {
  if (e?.tag !== 'ACTION') return false;
  const a = e.data?.action || ''; const args = e.data?.args || {};
  if (a === 'view.focus') return String(args.target || '').toLowerCase() === 'chat';
  if (a === 'ui.set') { const k = Object.keys(args); return k.length > 0 && k.some((x) => x !== 'expected_rev' && x !== 'reason') && k.every((x) => MUTE_KEYS.has(x)); }
  return false;
}
/** The human's own control, never a manual fix: the action itself, or the LAYOUT/UI line it made (same moment) */
export function notAFix(e, ev) {
  if (ownControl(e)) return true;
  if (e?.tag === 'ACTION') return false;
  const t = T(e);
  return ev.some((x) => x.src === e.src && Math.abs(T(x) - t) <= 50 && ownControl(x));
}

/** Human turns (spoken segments merged when they run together, typed chat), oldest first */
export function humanTurns(events, R) {
  const vadStart = new Map(); const vadStop = new Map();
  for (const e of events) if (e.tag === 'VAD' && e.src === R.human) {
    const id = e.data?.item_id; if (!id) continue;
    if (/started/.test(e.text)) vadStart.set(id, T(e)); else if (/stopped/.test(e.text)) vadStop.set(id, T(e));
  }
  const turns = [];
  for (const e of events) {
    if (e.src !== R.human) continue;
    if (e.tag === 'STT') {
      const text = String(e.data?.text ?? e.text ?? '').trim(); if (!text) continue;
      const id = e.data?.item_id || null;
      const end = Math.min(vadStop.get(id) ?? T(e), T(e));
      const start = Math.min(vadStart.get(id) ?? end, end);
      const prev = turns.at(-1);
      if (prev && prev.via === 'voice' && start - prev.end < MERGE_GAP_MS) { prev.text += ` ${text}`; prev.end = end; prev.items.push(id); prev.seqs.push(e.seq); prev.sttAt = T(e); continue; }
      turns.push({ via: 'voice', text, start, end, sttAt: T(e), items: [id], seqs: [e.seq] });
    } else if (e.tag === 'CHAT') {
      const text = String(e.data?.msg?.text ?? '').trim(); if (!text || e.data?.msg?.private) continue;
      turns.push({ via: 'chat', text, start: T(e), end: T(e), sttAt: T(e), items: [e.data?.msg?.id || null], seqs: [e.seq], task: e.data?.task || null, job: e.data?.job || null });
    }
  }
  return turns;
}

/** First events after a request: the acknowledgement, the right agent's response, the dead air, repeats, manual fixes */
export function requests(S, R) {
  const ev = S.events;
  const turns = humanTurns(ev, R);
  const unheard = unheardOf(ev, R);
  const sounds = soundIntervals(ev, R, unheard);
  const firstTask = new Map(); // task id -> its first TASK event
  for (const e of ev) if (e.tag === 'TASK' && e.data?.task?.id && !firstTask.has(e.data.task.id)) firstTask.set(e.data.task.id, e);
  const lastTask = new Map(); // task id -> last known state (tasks.jsonl, else events)
  for (const t of S.tasksLog || []) if (t?.id) lastTask.set(t.id, t);
  for (const e of ev) if (e.tag === 'TASK' && e.data?.task?.id && !(S.tasksLog || []).length) lastTask.set(e.data.task.id, e.data.task);
  const humanSpeechStarts = ev.filter((e) => e.tag === 'VAD' && e.src === R.human && /started/.test(e.text)).map(T);
  const vis = ev.map((e) => ({ e, k: unheard.has(e) ? null : visibleKind(e, R), t: T(e) })).filter((x) => x.k);
  const reqs = [];
  turns.forEach((u, i) => {
    if (!isRequest(u.text, R)) return;
    const next = turns.slice(i + 1).find((x) => x.start > u.end);
    const r = { at: new Date(u.end).toISOString(), via: u.via, end: u.end, seqs: u.seqs, named: namedIn(u.text, R) };
    // the right agent: a task that names this turn (task.turn, B28), else one made just after it, else a floor grant,
    // else the agent named in the words, else the host
    const refs = new Set(u.items.filter(Boolean).map((id) => `stt:${id}`));
    const linkEnd = Math.min(u.end + LINK_MS, next ? next.end : Infinity);
    let task = [...firstTask.values()].find((e) => refs.size && refs.has(e.data.task.turn?.ref));
    let how = task ? 'task.turn' : null;
    if (!task) {
      task = [...firstTask.values()].find((e) => !e.data.task.turn && T(e) >= u.start && T(e) <= linkEnd && [R.human, R.host].includes(e.data.task.from) && !e.data.task.bench && !e.data.merged);
      if (task) how = 'task (timing)';
    }
    const floor = !task && ev.find((e) => e.tag === 'FLOOR' && e.data?.kind === 'granted' && T(e) >= u.end - 500 && T(e) <= linkEnd && e.data.to);
    r.target = task?.data.task.to || (floor ? floor.data.to : null) || (r.named && r.named !== R.host ? r.named : null) || R.host;
    r.how = how || (floor ? 'floor' : r.named && r.named !== R.host ? 'named' : 'host');
    if (task) { r.task = task.data.task.id; r.task_status = lastTask.get(r.task)?.status || task.data.task.status; }
    // acknowledgement: anything the human sees or hears after he stops
    const cap = u.end + RESPONSE_WINDOW_MS;
    const ack = vis.find((x) => x.t >= u.end && x.t <= cap);
    r.ack_ms = ack ? ack.t - u.end : null;
    r.ack_by = ack ? `${ack.e.tag}${ack.e.src ? ` ${ack.e.src}` : ''}` : null;
    // the right agent's first sound or screen change
    const resp = ev.find((e) => { const t = T(e); return t >= u.end && t <= cap && !unheard.has(e) && byAgent(e, r.target, R); });
    r.dispatch_ms = resp ? T(resp) - u.end : null;
    r.dispatch_by = resp ? resp.tag : null;
    const heard = ev.find((e) => { const t = T(e); return t >= u.end && t <= cap && !unheard.has(e) && byAgent(e, r.target, R) && visibleKind(e, R) === 'sound'; });
    r.sound_ms = heard ? T(heard) - u.end : null; // its first sound only (the iteration log's hand counts measured this)
    // dead air: the longest stretch with nothing seen or heard, from the end of the request to the right agent's
    // response (or the human speaking again, or DEAD_AIR_CAP_MS)
    const nextSpeech = humanSpeechStarts.find((t) => t > u.end + 300) ?? Infinity;
    const until = Math.min(resp ? T(resp) : u.end + DEAD_AIR_CAP_MS, nextSpeech, next ? next.start : Infinity, u.end + RESPONSE_WINDOW_MS);
    r.dead_ms = longestGap(u.end, until, vis.map((x) => x.t), sounds);
    // repeats: a later turn that asks the same again, or says it is still waiting, before an answer came
    for (const w of turns.slice(i + 1)) {
      if (w.start - u.end > REPEAT_MS) break;
      // (B191: or the same verb on the same thing, "open up the whiteboard" in "I ask you to open up the whiteboard")
      const same = (jaccard(content(u.text), content(w.text)) >= 0.5 && content(w.text).size >= 2) || (w.start - u.end <= SAME_ASK_MS && !!sameAsk(u.text, w.text, { names: R.callNames.flatMap((c) => c.names) }));
      const nm = namedIn(w.text, R);
      const waiting = REPEAT_MARK.test(norm(w.text)) && (!nm || nm === r.target) && (!resp || T(resp) > w.start);
      if (same || waiting) { r.repeated = { after_s: r1((w.start - u.end) / 1000), why: same ? 'same words' : 'still waiting' }; w.repeatOf = r; break; }
    }
    // manual fix: a view the human asked for, then made himself before any agent changed the view
    if (VIEW_ASK.test(norm(u.text))) {
      const mine = ev.find((e) => T(e) > u.end && T(e) - u.end <= MANUAL_FIX_MS && (!next || T(e) < next.start) && e.src === R.human && ((e.tag === 'ACTION' && HUMAN_VIEW.test(e.data?.action || '')) || e.tag === 'LAYOUT' || e.tag === 'SETTINGS') && !notAFix(e, ev));
      const theirs = mine && ev.find((e) => T(e) > u.end && T(e) < T(mine) && e.src !== R.human && (e.tag === 'LAYOUT' || (e.tag === 'ACTION' && /^view\./.test(e.data?.action || ''))));
      if (mine && !theirs) r.manual_fix = { after_s: r1((T(mine) - u.end) / 1000), what: e2what(mine) };
    }
    u.req = r;
    reqs.push(r);
  });
  for (const u of turns) if (u.repeatOf && u.req) u.req.is_repeat = true; // asked again: not a new request
  for (const r of reqs) {
    const taskOk = !r.task || ['delivered', 'accepted', 'working'].includes(r.task_status);
    r.met = r.dispatch_ms != null && !r.repeated && !r.manual_fix && taskOk;
  }
  return { turns: turns.length, list: reqs };
}
const e2what = (e) => (e.tag === 'ACTION' ? e.data?.action : e.tag.toLowerCase());

/** Did this event come from (or visibly start the work of) this agent? */
export function byAgent(e, id, R) {
  if (!id) return false;
  if (id === R.host) {
    if (e.src !== R.host) return false;
    if (e.tag === 'RT') return /^audio started/.test(e.text || '');
    // (S24 B328: and the host's UI, MODE, PAGE and TIME budget changes, which show on the clock and the screen)
    return e.tag === 'CLIP' ? e.data?.status === 'started' : ['LAYOUT', 'SAY', 'CHAT', 'AGENDA', 'SETTINGS', 'CAPTIONS', 'FILE', 'UI', 'MODE', 'PAGE', 'TIME'].includes(e.tag) || (e.tag === 'ACTION' && VISIBLE_ACTION.test(e.data?.action || ''));
  }
  if (e.tag === 'JOB+') return e.data?.agent === id && e.data?.runtime !== 'media';
  if (e.tag === 'TASK') { const t = e.data?.task; return t?.to === id && e.src !== R.human && e.src !== R.host && ['accepted', 'working', 'delivered'].includes(t.status); }
  if (e.src !== id) return false;
  if (e.tag === 'CLIP') return e.data?.status === 'started';
  return visibleKind(e, R) != null;
}

/** Longest stretch in [a, b] with no visible point and no sound playing */
export function longestGap(a, b, points, sounds) {
  if (!(b > a)) return 0;
  const cover = sounds.filter(([s, e]) => e >= a && s <= b).map(([s, e]) => [Math.max(a, s), Math.min(b, e)]);
  for (const p of points) if (p >= a && p <= b) cover.push([p, p]);
  cover.sort((x, y) => x[0] - y[0]);
  let at = a; let best = 0;
  for (const [s, e] of cover) { if (s > at) best = Math.max(best, s - at); at = Math.max(at, e); }
  return Math.max(best, b - at);
}

// ---------------------------------------------------------------- smooth
export function hostReplies(S, R) {
  const done = S.events.filter((e) => e.tag === 'RT' && e.src === R.host && /^response\.done/.test(e.text || ''));
  const preempted = new Map();
  for (const e of S.events) if (e.tag === 'PREEMPT' && e.data?.response_id) preempted.set(e.data.response_id, e.data.why || 'room');
  const cancelled = done.filter((e) => (e.data?.status || e.text.split(' ')[1]) === 'cancelled');
  const byRoom = cancelled.filter((e) => preempted.has(e.data?.response_id));
  const talkedOver = cancelled.length - byRoom.length;
  return { replies: done.length, cancelled: cancelled.length, preempted_by_room: byRoom.length, talked_over: talkedOver, rate: done.length ? talkedOver / done.length : null };
}

export function filler(S, R) {
  const said = S.events.filter((e) => e.tag === 'SAY' && e.src === R.host).map((e) => String(e.data?.text ?? e.text ?? ''));
  const heard = said.filter((t) => fillerOpener(t)).length;
  const caught = S.events.filter((e) => e.tag === 'PREEMPT' && (e.data?.why === 'filler' || /opened with filler/.test(e.text || ''))).length;
  return { host_lines: said.length, heard, caught };
}

// ---------------------------------------------------------------- productive
/** Spoken lines that belonged in chat: the speech guard's own rule (server/speech.mjs speechShape, contract B58):
 *  a list, a table, a link, code, or long (over about 150 words, 900 characters) */
export function chatWorthy(text) {
  const sh = speechShape(text);
  return sh.ok ? [] : sh.reasons;
}

export function spokenLines(S, R) {
  const lines = [];
  for (const e of S.events) {
    if (e.tag === 'SAY' && e.src === R.host) lines.push({ by: e.src, text: String(e.data?.text ?? e.text ?? '') });
    else if (e.tag === 'VOICE' && e.src !== R.human) lines.push({ by: e.src, text: String(e.text ?? '') });
  }
  const flagged = lines.map((l) => ({ ...l, why: chatWorthy(l.text) })).filter((l) => l.why.length);
  const by = {};
  for (const l of flagged) { const k = R.names.get(l.by) || l.by; by[k] ??= { lines: 0 }; by[k].lines++; for (const w of l.why) by[k][w] = (by[k][w] || 0) + 1; }
  // lines the speech guard moved to the chat (said as sentences instead): caught, not counted against the room
  const diverted = S.events.filter((e) => e.tag === 'CHAT' && e.data?.diverted).length;
  return { spoken: lines.length, belonged_in_chat: flagged.length, diverted_by_guard: diverted, by };
}

/** Work intervals per agent: background jobs, tasks it holds, and its own non-idle status */
export function workIntervals(S, R) {
  const iv = new Map(); const add = (id, s, e) => { if (!id || !(e >= s)) return; (iv.get(id) || iv.set(id, []).get(id)).push([s, e]); };
  const endAt = S.events.length ? T(S.events.at(-1)) : 0;
  const jobs = new Map();
  for (const e of S.events) {
    if (e.tag === 'JOB+' && e.data?.job && e.data.runtime !== 'media') jobs.set(e.data.job, { agent: e.data.agent, at: T(e) });
    else if ((e.tag === 'JOB=' || e.tag === 'JOB!') && jobs.has(e.data?.job)) { const j = jobs.get(e.data.job); add(j.agent, j.at, T(e)); jobs.delete(e.data.job); }
  }
  for (const j of jobs.values()) add(j.agent, j.at, endAt);
  const tasks = new Map();
  for (const e of S.events) {
    const t = e.tag === 'TASK' && e.data?.task; if (!t?.id) continue;
    const open = ['accepted', 'working'].includes(t.status);
    if (open && !tasks.has(t.id)) tasks.set(t.id, { agent: t.to, at: T(e) });
    else if (!open && tasks.has(t.id)) { const x = tasks.get(t.id); add(x.agent, x.at, T(e)); tasks.delete(t.id); }
  }
  for (const x of tasks.values()) add(x.agent, x.at, endAt);
  const status = new Map();
  for (const e of S.events) {
    if (e.tag !== 'STATUS' || !R.agents.includes(e.src)) continue;
    const st = e.data?.state || ''; const busy = st && !/^(idle|done|waiting|ready|offline|away)$/.test(st);
    const was = status.get(e.src);
    if (was != null) { add(e.src, was, Math.min(T(e), was + END_WINDOW_MS)); status.delete(e.src); }
    if (busy) status.set(e.src, T(e));
  }
  for (const [id, at] of status) add(id, at, Math.min(endAt, at + END_WINDOW_MS));
  return iv;
}

export function parallel(S, R) {
  const iv = workIntervals(S, R);
  const speech = []; const open = new Map();
  for (const e of S.events) if (e.tag === 'VAD' && e.src === R.human && e.data?.item_id) {
    if (/started/.test(e.text)) open.set(e.data.item_id, T(e));
    else if (open.has(e.data.item_id)) { speech.push([open.get(e.data.item_id), T(e)]); open.delete(e.data.item_id); }
  }
  // sweep: how many distinct agents work at each moment of the human's speech
  const marks = [];
  for (const [id, list] of iv) for (const [s, e] of merge(list)) { marks.push([s, 1, id]); marks.push([e, -1, id]); }
  marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const countAt = (t) => { let k = 0; for (const [id, list] of iv) if (merge(list).some(([s, e]) => s <= t && t < e)) k++; return k; };
  let speechMs = 0; let busy1 = 0; let busy2 = 0; let peakTalking = 0;
  for (const [s, e] of speech) {
    const cuts = [s, e, ...marks.map((m) => m[0]).filter((t) => t > s && t < e)].sort((a, b) => a - b);
    for (let i = 0; i < cuts.length - 1; i++) {
      const k = countAt(cuts[i]); const d = cuts[i + 1] - cuts[i];
      speechMs += d; if (k >= 1) busy1 += d; if (k >= 2) busy2 += d; peakTalking = Math.max(peakTalking, k);
    }
  }
  let k = 0; let peak = 0; for (const m of marks) { k += m[1]; peak = Math.max(peak, k); }
  return { agents_with_work: iv.size, peak_any_time: peak, peak_while_human_talks: peakTalking, human_speech_s: r1(speechMs / 1000),
    share_2plus_when_working: busy1 ? r2(busy2 / busy1) : null, share_any_working: speechMs ? r2(busy1 / speechMs) : null };
}
const merge = (list) => { const s = [...list].sort((a, b) => a[0] - b[0]); const out = []; for (const x of s) { const l = out.at(-1); if (l && x[0] <= l[1]) l[1] = Math.max(l[1], x[1]); else out.push([...x]); } return out; };

export function deliverables(S, R, span) {
  const written = new Map(); // name -> last write ts by a non-human
  for (const e of S.events) {
    if (e.src === R.human) continue;
    let name = null;
    if (e.tag === 'FILE') name = e.data?.artifact?.name || (e.data?.path ? path.basename(e.data.path) : String(e.text || '').split(' ')[0]);
    else if (e.tag === 'ACTION' && e.data?.action === 'artifact.write') name = e.data?.args?.name || null;
    if (!name || /\.url$/.test(name)) continue; // a .url tab moving is navigation, not a deliverable
    written.set(name, T(e));
  }
  const end = span.end ?? 0;
  const atEnd = [...written].filter(([, t]) => t >= end - END_WINDOW_MS).map(([n]) => n);
  return { written: written.size, at_end: atEnd.length, names_at_end: atEnd };
}

/** Agenda items: the AGENDA snapshots, OUTCOME lines (agenda.close, contract v1.9: decision, next steps, parked,
 *  confirmed, time on the item) and the TIME budget (meeting.budget: budget_min, shares per item). Per-item rows. */
const CLOSED = ['done', 'closed'];
const DROPPED = ['dropped', 'skipped', 'parked'];
const hasOutcome = (o) => !!(o && (String(o.decision || '').trim() || (o.next_steps || []).length || String(o.outcome || '').trim()));
export function agenda(S, R, reqList, cost, span = {}) {
  const earlier = (e) => S.events.length && e.seq < S.events[0].seq;
  const ag = S.events.filter((e) => e.tag === 'AGENDA' && Array.isArray(e.data?.items));
  const last = ag.at(-1) || S.allEvents.filter((e) => e.tag === 'AGENDA' && Array.isArray(e.data?.items) && earlier(e)).at(-1);
  const outs = S.events.filter((e) => e.tag === 'OUTCOME' && e.data?.item != null);
  const budgetEv = [...S.allEvents.filter((e) => earlier(e)), ...S.events].filter((e) => e.tag === 'TIME' && e.data?.kind === 'budget').at(-1);
  if (!last && !outs.length && !budgetEv) return null;
  const items = last ? last.data.items : [...new Set(outs.map((e) => e.data.item))].map((id) => ({ id, status: 'done' }));
  const shares = budgetEv?.data?.shares || {};
  const live = new Map(); const closed = new Map();
  for (const e of ag) {
    const it = e.data.item; if (!it?.id) continue;
    if (['now', 'live'].includes(it.status) && !live.has(it.id)) live.set(it.id, T(e));
    if (CLOSED.includes(it.status) || DROPPED.includes(it.status)) closed.set(it.id, T(e));
  }
  const outOf = new Map(); // item -> { outcome, parked, confirmed, ms, at }
  for (const e of outs) {
    const k = String(e.data.item); const was = outOf.get(k) || {};
    if (e.data.deliverable) continue;
    outOf.set(k, { outcome: e.data.outcome || was.outcome, parked: e.data.parked ?? was.parked, confirmed: !!(e.data.confirmed || e.data.outcome?.confirmed || was.confirmed), ms: e.data.ms ?? was.ms, at: T(e) });
  }
  const rows = items.map((it) => {
    const o = outOf.get(String(it.id));
    const s = live.get(it.id) ?? null;
    const e = o?.at ?? closed.get(it.id) ?? (s != null && ['now', 'live'].includes(it.status) ? span.end ?? null : null);
    const share = Number(shares[it.id] ?? it.budget_min ?? it.planned_min);
    const mins = o?.ms != null ? o.ms / 60000 : s != null && e != null ? (e - s) / 60000 : null;
    const reqs = s != null ? reqList.filter((r) => r.end >= s && r.end <= (e ?? Infinity)).length : null;
    const status = o ? (o.parked ? 'parked' : 'done') : it.status;
    return { id: it.id, status, outcome: o ? hasOutcome(o.outcome) : !!String(it.outcome || '').trim(), confirmed: o ? o.confirmed : null,
      minutes: r1(mins), budget_min: Number.isFinite(share) && share > 0 ? share : null,
      over_budget: Number.isFinite(share) && share > 0 && mins != null ? mins > share : null, requests: reqs, usd: s != null && cost ? r4(cost.between(s, e ?? Infinity)) : null };
  });
  const done = rows.filter((x) => CLOSED.includes(x.status));
  const budget = Number(budgetEv?.data?.budget_min) || null;
  return { items: rows.length, closed_with_outcome: done.filter((x) => x.outcome).length, closed: done.length,
    dropped: rows.filter((x) => DROPPED.includes(x.status)).length, confirmed: rows.filter((x) => x.confirmed).length,
    budget_min: budget, over_budget_items: rows.filter((x) => x.over_budget).length,
    session_over_budget: budget && span.hours ? span.hours * 60 > budget : null, outcomes_md: outs.some((e) => e.data.deliverable), rows };
}

// ---------------------------------------------------------------- cost
/** Spend from usage.jsonl (the usage ledger) when the folder has one; otherwise from the room's own events: the host's
 *  response.done, the thin host's THIN lines, captions, transcription, and each background job (Claude Code jobs from
 *  their raw stream in jobs/<id>.jsonl). Each record: { t, agent, component, usd|null, in, cached, cache_write, out } */
export function costRecords(S, R) {
  const recs = [];
  if (S.usage) {
    // the same window as the call being scored (a folder's ledger covers every run in it)
    const from = S.events.length ? T(S.events[0]) : -Infinity; const to = S.events.length ? T(S.events.at(-1)) : Infinity;
    for (const u of S.usage) {
      const t = Date.parse(u.ts); if (!(t >= from && t <= to)) continue;
      recs.push({ t, agent: u.agent || u.component || '?', sub: !!u.sub, component: u.component || '?', usd: Number.isFinite(u.cost_usd) ? u.cost_usd : null, basis: u.cost_basis || null,
        billing: billingOf(u), work: workOf(u), service: SERVICES[serviceOf(u)],
        in: u.input_uncached || 0, cached: u.input_cached || 0, cache_write: u.cache_write || 0, out: u.output || 0, source: 'usage.jsonl' }); // the ledger's input_uncached and output already include their audio parts
    }
    return { source: 'usage.jsonl', recs };
  }
  const seenJobs = new Set();
  for (const e of S.events) {
    const t = T(e); const d = e.data || {};
    if (e.tag === 'RT' && /^response\.done/.test(e.text || '') && d.usage) {
      const u = d.usage; const cached = u.input_token_details?.cached_tokens || 0;
      recs.push({ t, agent: e.src, component: e.src === R.host ? 'host' : 'voice', usd: Number(d.cost_usd) || 0, in: (u.input_tokens || 0) - cached, cached, cache_write: 0, out: u.output_tokens || 0 });
    } else if (e.tag === 'RT' && d.captions) recs.push({ t, agent: 'captions', component: 'captions', usd: Number(d.cost_usd) || 0, in: 0, cached: 0, cache_write: 0, out: 0, seconds: d.seconds || 0 });
    else if (e.tag === 'STT' && e.src === R.human && d.cost_usd != null) recs.push({ t, agent: 'transcription', component: 'transcription', usd: Number(d.cost_usd) || 0, in: 0, cached: 0, cache_write: 0, out: 0 });
    else if (e.tag === 'THIN') {
      const u = d.usage || {};
      recs.push({ t, agent: `thin (${d.mode || 'shadow'})`, component: 'thin', usd: Number(d.cost_usd) || 0, in: (u.input || 0) - (u.cached || 0), cached: u.cached || 0, cache_write: 0, out: (u.output || 0) + (u.thinking || 0) });
    } else if (e.tag === 'KEEP') {
      const u = d.usage || {};
      recs.push({ t, agent: 'agenda keeper', component: 'keeper', usd: Number(d.cost_usd) || 0, in: (u.input || 0) - (u.cached || 0), cached: u.cached || 0, cache_write: 0, out: u.output || 0 });
    } else if ((e.tag === 'JOB=' || e.tag === 'JOB!') && d.job && !seenJobs.has(d.job)) {
      seenJobs.add(d.job);
      const agent = d.agent || e.src;
      const raw = d.runtime === 'media' ? null : S.jobFile(d.job);
      const res = raw?.filter((m) => m.type === 'result').at(-1);
      if (res && Number.isFinite(res.total_cost_usd)) {
        const u = res.usage || {};
        recs.push({ t, agent, component: `job:${d.runtime || '?'}`, usd: res.total_cost_usd, basis: 'API list price (Claude Code result)', in: u.input_tokens || 0, cached: u.cache_read_input_tokens || 0, cache_write: u.cache_creation_input_tokens || 0, out: u.output_tokens || 0 });
      } else {
        const u = d.usage || (res?.usage && Number.isFinite(res.usage.input) ? res.usage : null);
        if (u || d.runtime !== 'media') recs.push({ t, agent, component: `job:${d.runtime || '?'}`, usd: null, in: Math.max(0, (u?.input || 0) - (u?.cached || 0)), cached: u?.cached || 0, cache_write: 0, out: (u?.output || 0) + (u?.thinking || 0) });
      }
    } else if (e.tag === 'VISION' && d.usage) {
      const u = d.usage;
      recs.push({ t, agent: 'vision', component: 'vision', usd: null, in: u.input_tokens || u.prompt_tokens || 0, cached: 0, cache_write: 0, out: u.output_tokens || u.completion_tokens || 0 });
    }
  }
  // B52: who pays. Keyed services are paid; a job on a subscription CLI (claude-code, codex, antigravity) is plan-included
  const bill = S.config?.usage?.billing || {};
  for (const r of recs) {
    const rt = /^job:(.*)$/.exec(r.component)?.[1];
    const b = bill[r.agent] || (rt ? bill[rt] : null);
    r.billing = b === 'api' || b === 'paid' ? 'paid' : b === 'subscription' || b === 'plan' ? 'plan' : rt && PLAN_RUNTIMES.includes(rt) ? 'plan' : 'paid';
    r.work = 'meeting';
    r.service = { host: SERVICES.voice, voice: SERVICES.voice, transcription: SERVICES.transcription, captions: SERVICES.captions, thin: SERVICES.thin }[r.component] || SERVICES.other;
  }
  return { source: 'events', recs };
}

export function cost(S, R, span) {
  const { source, recs } = costRecords(S, R);
  const hours = span.hours;
  const sum = (xs, k) => xs.reduce((a, r) => a + (r[k] || 0), 0);
  const priced = recs.filter((r) => r.usd != null);
  const total = sum(priced, 'usd');
  // B52: the cost that counts is what API keys pay for the meeting; plan agents are tokens; build work is apart
  const meeting = recs.filter((r) => r.work !== 'build');
  const paid = meeting.filter((r) => r.billing !== 'plan');
  const paidTotal = sum(paid.filter((r) => r.usd != null), 'usd');
  const toks = (xs) => ({ input: sum(xs, 'in') + sum(xs, 'cache_write'), input_cached: sum(xs, 'cached'), output: sum(xs, 'out'), list_usd: r4(sum(xs.filter((r) => r.usd != null), 'usd')),
    cached_share: sum(xs, 'in') + sum(xs, 'cached') + sum(xs, 'cache_write') ? r2(sum(xs, 'cached') / (sum(xs, 'in') + sum(xs, 'cached') + sum(xs, 'cache_write'))) : null });
  const plan = meeting.filter((r) => r.billing === 'plan');
  const build = recs.filter((r) => r.work === 'build');
  const planByAgent = {};
  for (const r of plan) { const k = `${R.names.get(r.agent) || r.agent}${r.sub ? ' subagents' : ''}`; (planByAgent[k] ||= []).push(r); }
  const group = (key, from = recs) => {
    const m = new Map();
    for (const r of from) { const k = r[key]; const g = m.get(k) || { usd: 0, unpriced: 0, calls: 0, in: 0, cached: 0, cache_write: 0, out: 0 }; g.calls++; if (r.usd == null) g.unpriced++; else g.usd += r.usd; g.in += r.in; g.cached += r.cached; g.cache_write += r.cache_write; g.out += r.out; m.set(k, g); }
    return Object.fromEntries([...m].map(([k, g]) => [key === 'agent' ? (R.names.get(k) || k) : k, {
      usd: r4(g.usd), usd_per_hour: hours ? r2(g.usd / hours) : null, calls: g.calls, unpriced_calls: g.unpriced,
      input_uncached: g.in, input_cached: g.cached, cache_write: g.cache_write, output: g.out,
      cached_share: g.in + g.cached + g.cache_write ? r2(g.cached / (g.in + g.cached + g.cache_write)) : null }]));
  };
  const components = new Set(recs.map((r) => r.component));
  const notMeasured = [];
  const has = (re) => [...components].some((c) => re.test(c));
  if (!has(/^tts$/)) notMeasured.push({ what: 'agent voices (TTS)', needs: 'a usage record per clip (component tts: characters in, audio seconds out, cost_usd), from the usage ledger' });
  if (!has(/^session$/)) notMeasured.push({ what: 'live sessions: the director and attached agents (Claude Code, Codex)', needs: 'their own token use, harvested from the session transcripts into usage.jsonl (component session)' });
  if (!has(/^report$/) && S.config?.participants?.some?.((p) => p.remote)) notMeasured.push({ what: 'remote agents', needs: 'an agent self-report (component report) into usage.jsonl' });
  const unpriced = recs.filter((r) => r.usd == null);
  if (unpriced.length) notMeasured.push({ what: `${unpriced.length} calls with tokens but no price (${[...new Set(unpriced.map((r) => r.component))].join(', ')})`, needs: 'a price for that engine or model in the usage ledger (plan-billed engines report tokens only)', paid: unpriced.some((r) => r.billing !== 'plan') });
  // what is missing from the PAID number (TTS, a keyed call with no price); plan sessions never change it
  for (const x of notMeasured) if (x.paid === undefined) x.paid = /TTS|remote/.test(x.what);
  return {
    source,
    paid_usd: r4(paidTotal), paid_usd_per_hour: hours ? r2(paidTotal / hours) : null, paid_usd_per_day_at_8h: hours ? r2((paidTotal / hours) * 8) : null,
    by_service: group('service', paid),
    plan: { ...toks(plan), by_agent: Object.fromEntries(Object.entries(planByAgent).map(([k, xs]) => [k, toks(xs)]).sort((a, b) => b[1].input + b[1].input_cached - a[1].input - a[1].input_cached)) },
    build: { calls: build.length, ...toks(build) },
    total_usd: r4(total), usd_per_hour: hours ? r2(total / hours) : null, call_hours: r2(hours),
    usd_per_day_at_8h: hours ? r2((total / hours) * 8) : null,
    by_agent: group('agent'), by_component: group('component'), not_measured: notMeasured,
    between: (a, b) => paid.filter((r) => r.usd != null && r.t >= a && r.t <= b).reduce((x, r) => x + r.usd, 0),
  };
}

/** Tokens a listening agent spends per hour just to follow the room: only from usage records tagged as following */
export function followTokens(S, R, span) {
  if (!S.usage) return null;
  const recs = S.usage.filter((u) => /follow|listen|wake/.test(`${u.item || ''} ${u.component || ''}`));
  if (!recs.length || !span.hours) return null;
  const by = {};
  for (const u of recs) { const k = R.names.get(u.agent) || u.agent || '?'; by[k] = (by[k] || 0) + (u.input_uncached || 0) + (u.input_cached || 0) + (u.cache_write || 0) + (u.output || 0); }
  return Object.fromEntries(Object.entries(by).map(([k, v]) => [k, Math.round(v / span.hours)]));
}

// ---------------------------------------------------------------- the call's span
export function callSpan(S, R) {
  const speech = S.events.filter((e) => (e.tag === 'VAD' && e.src === R.human && /started/.test(e.text)) || (e.tag === 'STT' && e.src === R.human)
    || (e.tag === 'RT' && e.src === R.host && /^audio started/.test(e.text || '')) || (e.tag === 'CLIP' && e.data?.status === 'started'));
  if (!speech.length) return { start: null, end: null, hours: 0 };
  const start = T(speech[0]);
  const endEv = S.events.find((e) => e.tag === 'END' && T(e) >= start);
  const lastSpeech = T(speech.at(-1));
  const end = endEv ? Math.min(T(endEv), Math.max(lastSpeech, T(endEv))) : lastSpeech;
  return { start, end, hours: Math.max(0, end - start) / 3.6e6 };
}

/** B51 (10 Dec): time from the human's ask to the first slide of the walkthrough that answers it. A walkthrough's ask
 *  is the last request routed to its presenter before it started (within FIRST_SLIDE_MS, each ask counted once); its
 *  first slide is the presenter's first stage change (LAYOUT or DIRECTIVE) from the start. A continued walkthrough
 *  (same deck, B43) is not a new one. */
const FIRST_SLIDE_MS = 15 * 60_000;
export function firstSlides(S, R, reqList) {
  const used = new Set(); const rows = [];
  for (const e of S.events) {
    if (e.tag !== 'WALK' || !/ started \(/.test(e.text || '')) continue;
    const at = T(e);
    const ask = reqList.filter((r) => r.target === e.src && r.end <= at && at - r.end <= FIRST_SLIDE_MS && !used.has(r)).at(-1);
    if (!ask) continue;
    used.add(ask);
    const shown = S.events.find((x) => x.src === e.src && (x.tag === 'LAYOUT' || x.tag === 'DIRECTIVE') && T(x) >= at);
    rows.push({ by: e.src, walkthrough: e.data?.walkthrough || null, ask_at: new Date(ask.end).toISOString(), first_slide_s: shown ? r1((T(shown) - ask.end) / 1000) : null });
  }
  const xs = rows.map((x) => x.first_slide_s).filter((x) => x != null);
  return { walkthroughs: rows.length, median_s: median(xs), longest_s: xs.length ? Math.max(...xs) : null, within: xs.filter((x) => x <= TARGETS.first_slide_s).length, rows };
}

// ---------------------------------------------------------------- what the human lived through (B130, 12 Dec)
// The website call scored 20/21 met while the human's experience was poor: agents talked over them, a "back" took 10 s
// and another never moved the canvas, two asks to Codex reached nobody, Maple said nothing for over 3 minutes. These five
// measure that, from events.jsonl alone.
export const TALK_OVER_MS = 500; // an agent's clip still playing this long after his words start talks over him
export const STOP_MS = 500; // speech still going this long after "stop" did not stop
export const ROUTE_MS = 10_000; // a named ask gets that agent's task within this
export const SILENT_MS = 60_000; // an agent holding an open task says nothing for longer than this
export const NAV_ANSWER_MS = 60_000; // a navigation request is watched this long for the canvas to answer
export const MOVE_LAND_MS = 10_000; // a tour move lands on the canvas within this (the drive's 8 s, plus 1 s fallback)

/** His spoken segments with words in them: [{ start, end, text, item }] (VAD start to VAD stop, else the STT time).
 *  A line the app took for an agent's own voice heard back (`unsure`) is not his. */
export function wordSegments(events, R) {
  const vs = new Map(); const ve = new Map();
  for (const e of events) if (e.tag === 'VAD' && e.src === R.human && e.data?.item_id) (/started/.test(e.text) ? vs : ve).set(e.data.item_id, T(e));
  const out = [];
  for (const e of events) {
    if (e.tag !== 'STT' || e.src !== R.human || e.data?.unsure) continue;
    const text = String(e.data?.text ?? e.text ?? '').trim(); if (!text) continue;
    const id = e.data?.item_id || null; const end = ve.get(id) ?? T(e);
    out.push({ start: Math.min(vs.get(id) ?? end, end), end, text, item: id, sttAt: T(e) });
  }
  return out;
}

/** Agent and director clips (never the host's): [{ by, url, start, end, status }]; a clip with no end on record is left out */
export function agentClips(events, R, { host = false } = {}) {
  const open = new Map(); const out = [];
  for (const e of events) {
    if (e.tag !== 'CLIP' || !e.data?.url || e.src === R.human || (!host && e.src === R.host)) continue;
    const st = e.data.status || e.text;
    if (st === 'started') open.set(e.data.url, { by: e.src, url: e.data.url, start: T(e) });
    else if (open.has(e.data.url)) { out.push({ ...open.get(e.data.url), end: T(e), status: st }); open.delete(e.data.url); }
  }
  return out;
}

/** Agent talk-over: a clip still playing more than TALK_OVER_MS after his words start (count, longest). B235 (Test 5,
 *  13:49:15): the 15.1 s "longest" was the human's "Yeah." along with Claude, which the room rightly let play on (its turn
 *  dropped, no words to answer: the duck lifted), measured to the clip's own end. A sound the room dropped as no speech (a
 *  turn with verdict drop) is no talk-over. */
export function talkOver(S, R) {
  const dropped = new Set(S.events.filter((e) => e.src === R.human && e.data?.turn_end && e.data?.verdict === 'drop' && e.data?.item_id).map((e) => e.data.item_id));
  const segs = wordSegments(S.events, R).filter((s) => !s.item || !dropped.has(s.item));
  const rows = [];
  // S21 B298: a clip held silent where it stood (the app's hold on his voice) stopped being heard at the hold
  const holds = S.events.filter((e) => e.tag === 'RT' && e.data?.duck === 'hold' && e.data?.who).map((e) => ({ who: e.data.who, at: T(e) }));
  for (const c of agentClips(S.events, R)) {
    const seg = segs.find((s) => s.end > c.start && s.start < c.end);
    if (!seg) continue;
    const from = Math.max(seg.start, c.start);
    const held = holds.find((h) => h.who === c.by && h.at >= from && h.at <= c.end)?.at;
    const over = (held ?? c.end) - from;
    if (over > TALK_OVER_MS) rows.push({ by: R.names.get(c.by) || c.by, at: new Date(from).toISOString(), over_s: r1(over / 1000), ended: c.status });
  }
  const by = {}; for (const r of rows) by[r.by] = (by[r.by] || 0) + 1;
  return { count: rows.length, longest_s: rows.length ? Math.max(...rows.map((r) => r.over_s)) : null, by, rows };
}

/** "stop" said as a command (B124: stop, stop it, quiet, enough), not "it doesn't stop" or "I'm going to stop here" */
const STOP_LEAD = /^(?:(?:okay|ok|so|and|but|alright|all right|right|now|hey|hi|hello|there|yes|yeah|no|please|guys|everyone|everybody)\b[\s,.!]*)+/;
const STOP_SAID = /^(?:(?:can|could|would|will) (?:you|everyone|you all|you guys) (?:please )?)?(?:please )?(?:stop|quiet|be quiet|enough|shush|hush|silence|shut up)(?:[\s,!.]+(?:stop|it|talking|speaking|now|please|there|everyone|all of you|guys))*\W*$/;
const STOP_WORD = /\b(?:stop|quiet|enough|shush|hush|silence|shut up)\b/;
export function stopCommand(text, R = { callNames: [] }) {
  const names = R.callNames.flatMap((c) => c.names).filter(Boolean);
  let off = 0;
  for (const raw of String(text || '').split(/(?<=[.!?])\s+/)) {
    let s = norm(raw).replace(/[“”"]/g, '');
    for (let i = 0; i < 3; i++) { s = s.replace(STOP_LEAD, ''); const nm = names.find((x) => s.startsWith(`${x},`) || s.startsWith(`${x} `)); if (nm) s = s.slice(nm.length).replace(/^[,.!\s]+/, ''); else break; }
    if (STOP_SAID.test(s)) { const m = STOP_WORD.exec(norm(raw)); return { at: off + (m ? m.index : 0) }; }
    off += raw.length + 1;
  }
  return null;
}

/** A stop that did not stop: speech (any clip, the host's audio) still going more than STOP_MS after "stop". The clock
 *  starts when the word reached the room (B135), not when he began to speak: the cut that held it (B124 "the agent
 *  speaking is cut by: "Stop""), else a live caption that held it (PARTIAL), else the room's own stop on his final words
 *  (turn_stop). With none of those on record, its place in the words (characters) estimates when it was said, moved past
 *  a cut whose own words do not have it yet (the room cut the clip before he got to "stop"). */
export function stops(S, R) {
  const ev = S.events;
  const speech = agentClips(ev, R, { host: true }).map((c) => ({ by: c.by, start: c.start, end: c.end }));
  let open = null;
  for (const e of ev) if (e.tag === 'RT' && e.src === R.host) {
    if (/^audio started/.test(e.text || '')) open = open ?? T(e);
    else if (/^audio stopped/.test(e.text || '') && open != null) { speech.push({ by: R.host, start: open, end: T(e) }); open = null; }
  } else if (e.tag === 'BARGE' && e.src === R.host && /audio cleared/.test(e.text || '') && open != null) { speech.push({ by: R.host, start: open, end: T(e) }); open = null; } // cut off (realtime.mjs)
  const cuts = ev.filter((e) => e.tag === 'RT' && e.src === R.human && /cut by: /.test(e.text || ''))
    .map((e) => ({ t: T(e), item: e.data?.item_id || null, words: norm(e.data?.said ?? /cut by: "?(.*?)"?$/.exec(e.text)?.[1] ?? '') }));
  const captions = ev.filter((e) => e.tag === 'PARTIAL' && e.src === R.human && e.data?.item_id).map((e) => ({ t: T(e), item: e.data.item_id, words: norm(e.data?.text ?? e.text) }));
  const roomStops = ev.filter((e) => e.tag === 'RT' && e.src === R.human && e.data?.turn_stop && e.data?.item_id).map((e) => ({ t: T(e), item: e.data.item_id }));
  const said = [];
  for (const s of wordSegments(ev, R)) {
    const c = stopCommand(s.text, R); if (!c) continue;
    const mine = (k) => (k.item ? k.item === s.item : k.t >= s.start && k.t <= s.end);
    const held = cuts.find((k) => mine(k) && STOP_WORD.test(k.words));
    const cap = !held && captions.find((k) => k.item === s.item && STOP_WORD.test(k.words));
    const room = !held && !cap && roomStops.find((k) => k.item === s.item);
    let t; let from;
    if (held) { t = held.t; from = 'cut'; } else if (cap) { t = cap.t; from = 'caption'; } else if (room) { t = room.t; from = 'room stop'; } else {
      t = s.start + (s.end - s.start) * (c.at / Math.max(1, s.text.length)); from = 'estimate';
      for (const k of cuts) if (mine(k)) t = Math.max(t, k.t); // cut before he got to the word: it came after
    }
    said.push({ at: t, via: 'voice', from, item: s.item });
  }
  // review: a stop the room confirmed (turn_stop) whose words this grammar does not read ("hang on"), or with no final
  // transcript at all (a caption-only stop, scheduler.ts transcriptFailed): counted once per item, timed by its cut
  const counted = new Set(said.map((x) => x.item).filter(Boolean));
  for (const k of roomStops) {
    if (counted.has(k.item)) continue;
    counted.add(k.item);
    const cut = cuts.find((c) => c.item === k.item);
    said.push({ at: cut ? Math.min(cut.t, k.t) : k.t, via: 'voice', from: cut ? 'cut' : 'room stop', item: k.item });
  }
  for (const e of ev) if (e.tag === 'CHAT' && e.src === R.human && !e.data?.msg?.private && stopCommand(e.data?.msg?.text, R)) said.push({ at: T(e), via: 'chat', from: 'chat' });
  const rows = said.map((x) => {
    const going = speech.filter((sp) => sp.start < x.at && sp.end - x.at > STOP_MS);
    const over = going.length ? Math.max(...going.map((sp) => sp.end - x.at)) : 0;
    return { at: new Date(x.at).toISOString(), via: x.via, from: x.from, stopped: !going.length, ...(going.length ? { over_s: r1(over / 1000), by: [...new Set(going.map((sp) => R.names.get(sp.by) || sp.by))] } : {}) };
  });
  const failed = rows.filter((r) => !r.stopped);
  return { said: rows.length, failed: failed.length, longest_s: failed.length ? Math.max(...failed.map((r) => r.over_s)) : null, rows };
}

/** Navigation in a tour (B127): a request to move ("back", "next", "go to ...") to the canvas answering it. A request
 *  is the tour's own control grammar (server/walkthrough.mjs parseControl: "Alpha, next", "go to slide 3"), or a sentence
 *  asking to move (go back, go to the pricing page, back to the lodge page), never a negated or descriptive one ("I'm not
 *  asking you to go to the next page", "what did you mean on the previous slide?"). */
const NAV_MOVE = /\b(?:go|going|come|move|take (?:me|us)|bring (?:me|us)|jump|skip|head|step|flip|switch|show (?:me|us))\s+(?:(?:back|forward|ahead)\b|(?:on\s+)?to\s+(?:the\s+)?(?:(?:previous|next|last|prior|first|following)\b|(?:[a-z0-9']+\s+){0,2}(?:slide|page|step|screen|frame|tab)s?\b))/;
const NAV_BARE = /^(?:back|next|previous|forward)\b/;
const NEGATED = /\b(?:not|never|don'?t|do not|didn'?t|no need to|without)\b/;
const NAV_OPS = new Set(['next', 'back', 'goto', 'resume']);
const sentencesOf = (t) => String(t || '').split(/(?<=[.!?])\s+/).filter((x) => /[a-z0-9]/i.test(x));
export function isNavigation(text, R = { callNames: [] }) {
  const names = R.callNames.flatMap((c) => c.names).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const raw of sentencesOf(text)) {
    if (NAV_OPS.has(parseControl(raw, { names })?.op)) return true;
    let t = norm(raw).replace(/[“”"]/g, '');
    for (let i = 0; i < 3; i++) { t = t.replace(LEAD, '').replace(/^please[,\s]+/, ''); const nm = names.find((x) => t.startsWith(`${x},`) || t.startsWith(`${x} `)); if (nm) t = t.slice(nm.length).replace(/^[,.!\s]+/, ''); else break; }
    const m = NAV_MOVE.exec(t);
    if (m && !NEGATED.test(t.slice(0, m.index))) return true;
    if (NAV_BARE.test(t)) return true;
  }
  return false;
}
const NOT_A_MOVE = new Set(['state', 'elements', 'prepare', 'ui']); // reads (server/canvas.mjs), a warm-up, the UI alone
/** The canvas answering a move: a drive that landed on screen (not a read, a warm-up or the UI alone), or an older
 *  room's walkthrough step put on the stage */
export function canvasMove(e, R) {
  if (e.src === R.human) return false;
  if (e.tag === 'CANVAS') {
    if (e.data?.ok !== true || e.data?.visible === false) return false;
    const ops = (/: (.*?) ->/.exec(e.text || '')?.[1] || '').split(/,\s*/).map((x) => x.trim().split(/\s+/)[0]).filter(Boolean);
    return ops.some((o) => !NOT_A_MOVE.has(o));
  }
  return e.tag === 'LAYOUT' && !/^proposed/.test(e.text || '') && /walkthrough, step \d+/.test(`${e.data?.reason || ''} ${e.text || ''}`);
}
/** Walkthroughs running: [{ id, by, start, end }], one interval per run: a continued walkthrough keeps its id
 *  (server/walkthrough.mjs, B43), so it opens again after it ended */
export function tours(events) {
  const out = []; const cur = new Map();
  for (const e of events) {
    if (e.tag !== 'WALK' || !e.data?.walkthrough) continue;
    const id = e.data.walkthrough; const t = T(e);
    const terminal = ['stopped', 'done', 'ended', 'finished'].includes(e.data.status);
    let iv = cur.get(id);
    if (!iv && !terminal) { iv = { id, by: e.src, start: t, end: Infinity }; cur.set(id, iv); out.push(iv); }
    if (iv && terminal) { iv.end = t; cur.delete(id); }
  }
  return out;
}
/** The refs a task records for this turn (task.turn.ref): stt:<item> spoken, chat:<message> typed */
const refsOf = (u) => new Set(u.items.filter(Boolean).map((id) => `${u.via === 'chat' ? 'chat' : 'stt'}:${id}`));
const TOUR_MOVES = new Set(['back', 'next', 'goto', 'previous', 'prev', 'jump']);
/** B127 rooms log how each move ended, on its own WALK line: "next on screen (step 3 of 4), 295 ms" (landed true) or
 *  "next did not land (...): the canvas did not move" (landed false). A move given up because the tour paused, stopped,
 *  ended or was continued before it landed was not the canvas failing. */
const moveOutcome = (e) => e.tag === 'WALK' && typeof e.data?.landed === 'boolean';
const SUPERSEDED = /paused before it landed|the walkthrough (?:ended|stopped|was continued)|another move came first/;
export function navigation(S, R) {
  const ev = S.events;
  const ts = tours(ev);
  const inTour = (t) => ts.some((x) => x.start <= t && t <= x.end);
  // the canvas answering: a drive that landed (CANVAS), or the tour's own "on screen" line (a page shown by its address
  // logs no drive)
  const moves = ev.filter((e) => canvasMove(e, R) || (moveOutcome(e) && e.data.landed === true && !/nothing to show/.test(e.text || ''))).map((e) => ({ t: T(e), by: e.src }));
  const reqs = humanTurns(ev, R).filter((u) => isNavigation(u.text, R) && (inTour(u.end) || inTour(u.start)));
  const rows = reqs.map((u, i) => {
    const until = Math.min(u.end + NAV_ANSWER_MS, reqs[i + 1]?.start ?? Infinity);
    const hit = moves.find((m) => m.t >= u.start && m.t <= until);
    return { at: new Date(u.end).toISOString(), via: u.via, seqs: u.seqs, landed_s: hit ? r1(Math.max(0, hit.t - u.end) / 1000) : null };
  });
  // moves that never reached the canvas: a tour's back, next or go to whose own outcome line says it did not land (B127),
  // or, with no outcome line (rooms before 15 Dec), no canvas answer from its presenter before its next move (or
  // MOVE_LAND_MS); and a navigation request's task delivered with no canvas answer (and no tour move) since the request
  const unlanded = [];
  const ops = ev.filter((e) => e.tag === 'WALK' && TOUR_MOVES.has(e.data?.op) && !moveOutcome(e));
  ops.forEach((e, i) => {
    const t = T(e); const next = ops[i + 1] ? T(ops[i + 1]) : Infinity;
    const out = ev.find((x) => moveOutcome(x) && x.data.op === e.data.op && x.data.walkthrough === e.data.walkthrough && T(x) >= t && T(x) <= next);
    if (out) {
      if (out.data.landed === false && !SUPERSEDED.test(out.data.why || out.text || '')) unlanded.push({ at: out.ts, by: R.names.get(e.src) || e.src, what: `tour ${e.data.op}`, why: out.data.why || null });
      return;
    }
    const until = Math.min(t + MOVE_LAND_MS, next);
    if (!moves.some((m) => m.by === e.src && m.t >= t && m.t < until)) unlanded.push({ at: e.ts, by: R.names.get(e.src) || e.src, what: `tour ${e.data.op}` });
  });
  // a turn can hold more than his move ("Stop. I'm eating. Now back, next slide"): only the segments that ask to move
  // link a task to the move
  const segText = new Map(wordSegments(ev, R).map((x) => [x.item, x.text]));
  for (const u of reqs) {
    // review: a move said across two segments ("Could you go to the" / "pricing page?") keeps them all
    const navItems = u.via === 'voice' ? u.items.filter((id) => !segText.has(id) || isNavigation(segText.get(id), R)) : u.items;
    const refs = refsOf({ ...u, items: navItems.length ? navItems : u.items });
    const done = ev.find((e) => e.tag === 'TASK' && e.data?.task?.status === 'delivered' && (refs.has(e.data.task.turn?.ref) || (u.task && e.data.task.id === u.task)) && T(e) >= u.start);
    if (!done) continue;
    const d = T(done);
    if (ops.some((o) => T(o) >= u.start && T(o) <= d)) continue; // the tour's move: counted above
    if (!moves.some((m) => m.t >= u.start && m.t <= d + 2000)) unlanded.push({ at: done.ts, by: R.names.get(done.data.task.to) || done.data.task.to, what: `task ${done.data.task.id} delivered` });
  }
  const xs = rows.map((r) => r.landed_s).filter((x) => x != null);
  return { requests: rows.length, median_s: median(xs), longest_s: xs.length ? Math.max(...xs) : null, within_1s: xs.filter((x) => x <= 1).length,
    no_answer: rows.length - xs.length, not_landed: unlanded.length, rows, unlanded };
}

/** The agent is talked about, not asked ("while Codex was speaking"): its name followed by a verb in the past or "is" */
const ABOUT = /^\s+(?:was|is|were|has|had|did|does|doesn't|didn't|isn't|wasn't|said|says|just|already|kept|keeps)\b/;
function spokenAbout(sentence, id, R) {
  const t = ` ${norm(sentence).replace(/[^a-z0-9' ]+/g, ' ')} `;
  const names = R.callNames.find((c) => c.id === id)?.names || [];
  return names.some((nm) => { const i = t.indexOf(` ${nm} `); return i >= 0 && ABOUT.test(t.slice(i + nm.length + 1)); });
}

/** Routing misses (B125): a spoken segment (or a typed line) that names an agent and asks it for something, with no
 *  task for that agent from the segment's start to ROUTE_MS after the end of the turn it belongs to. Its task: a new one
 *  (first seen then), one linked to this turn (task.turn, or the task or job a typed line records), his words joining an
 *  open one, a job, the floor handed to it by someone else, or the director's own line or status. A routine update to
 *  work it already had is not. A walkthrough control said to the presenter ("Alpha, next") is the room's to play (it
 *  counts under navigation). Segments, not whole turns: one long turn can hold two asks, the second one missed. */
export function routingMisses(S, R) {
  const ev = S.events;
  const turns = humanTurns(ev, R);
  const units = [...wordSegments(ev, R).map((s) => ({ ...s, via: 'voice' })),
    ...turns.filter((u) => u.via === 'chat').map((u) => ({ start: u.start, end: u.end, text: u.text, item: u.items[0], via: 'chat', task: u.task, job: u.job }))].sort((a, b) => a.start - b.start);
  const director = R.participants.find((p) => p.mode === 'director' || p.role === 'director')?.id;
  const firstSeen = new Map(); const taskTo = new Map(); const jobTo = new Map();
  for (const e of ev) {
    if (e.tag === 'TASK' && e.data?.task?.id) { if (!firstSeen.has(e.data.task.id)) firstSeen.set(e.data.task.id, T(e)); taskTo.set(e.data.task.id, e.data.task.to); }
    if (e.tag === 'JOB+' && e.data?.job) jobTo.set(e.data.job, e.data.agent);
  }
  const running = tours(ev);
  const rows = []; let asks = 0;
  for (const u of units) {
    let who = null; let off = 0; let at = 0;
    for (const s of u.text.split(/(?<=[.!?])\s+/)) {
      const id = namedIn(s, R);
      if (id && id !== R.host && R.agents.includes(id) && isRequest(s, R) && !spokenAbout(s, id, R)) { who = id; at = off; break; }
      off += s.length + 1;
    }
    if (!who) continue;
    const names = R.callNames.find((c) => c.id === who)?.names || [];
    if (running.some((x) => x.by === who && x.start <= u.end && u.start <= x.end) && parseControl(u.text, { names })) continue; // the tour's own control
    asks++;
    if ((u.task && (taskTo.get(u.task) ?? who) === who) || (u.job && (jobTo.get(u.job) ?? who) === who)) continue; // the typed line's own link
    // in a long segment the ask is placed by its place in the words: work routed before he got to it is not its task
    const from = u.start + (u.end - u.start) * (at / Math.max(1, u.text.length));
    const turn = turns.find((x) => x.items.includes(u.item)) || u;
    const until = Math.max(u.end, turn.end) + ROUTE_MS;
    const refs = refsOf({ ...u, items: turn.items || [u.item] });
    const forWho = (e) => {
      if (e.tag === 'TASK') { const k = e.data?.task; return k?.to === who && ['queued', 'accepted', 'working'].includes(k.status)
        && (firstSeen.get(k.id) >= from || refs.has(k.turn?.ref) || !!e.data?.merged || / went on\b/.test(e.text || '')); }
      if (e.tag === 'JOB+') return e.data?.agent === who;
      if (e.tag === 'FLOOR') return e.data?.kind === 'granted' && e.data?.to === who && e.data?.by !== who; // handed to it, not taken for its own line
      return who === director && e.src === who && ['VOICE', 'CHAT', 'STATUS'].includes(e.tag) && !e.data?.ack; // the director takes a named ask from the feed itself
    };
    if (ev.some((e) => { const t = T(e); return t >= from && t <= until && forWho(e); })) continue;
    const late = ev.find((e) => T(e) > until && forWho(e));
    rows.push({ at: new Date(u.end).toISOString(), to: R.names.get(who) || who, via: u.via, later_s: late ? r1((T(late) - u.end) / 1000) : null, later_by: late ? R.names.get(late.src) || late.src : null });
  }
  return { named_asks: asks, missed: rows.length, rows };
}

/** Silent agent time (B129): an agent holding an open task (queued, accepted, working) says, chats, shows doing or
 *  delivers nothing for more than SILENT_MS. A status the room set for it (a holding line's "looking into it") is not
 *  the agent's own word. */
export function silentAgents(S, R) {
  const ev = S.events;
  // open work is watched to the call's END; with none, to now during a live call (--live), else to the last event
  const endEv = ev.find((e) => e.tag === 'END'); const lastT = ev.length ? T(ev.at(-1)) : 0;
  const end = endEv ? T(endEv) : S.live ? Math.max(Date.now(), lastT) : lastT;
  const jobAgent = new Map(); for (const e of ev) if (e.tag === 'JOB+' && e.data?.job) jobAgent.set(e.data.job, e.data.agent);
  const ownerOf = (src) => (/^job:/.test(src || '') ? jobAgent.get(src.slice(4)) : src);
  const holding = ev.filter((e) => e.tag === 'HOLDING').map((e) => ({ t: T(e), to: e.data?.to }));
  const roomSet = (e) => e.data?.via === 'holding' || holding.some((h) => h.to === e.src && Math.abs(h.t - T(e)) < 50);
  const open = new Map(); // agent -> [[s, e]]
  const live = new Map(); // task id -> { agent, at }
  for (const e of ev) {
    const t = e.tag === 'TASK' && e.data?.task; if (!t?.id || !t.to) continue;
    const isOpen = ['queued', 'accepted', 'working'].includes(t.status);
    if (isOpen && !live.has(t.id)) live.set(t.id, { agent: t.to, at: T(e) });
    else if (!isOpen && live.has(t.id)) { const x = live.get(t.id); (open.get(x.agent) || open.set(x.agent, []).get(x.agent)).push([x.at, T(e)]); live.delete(t.id); }
  }
  for (const x of live.values()) (open.get(x.agent) || open.set(x.agent, []).get(x.agent)).push([x.at, end]);
  // the room's automatic acknowledgements ("On it.", server/acknowledgements.mjs) speak in the agent's voice: not its word
  const ackUrls = new Set(ev.filter((e) => e.tag === 'VOICE' && e.data?.ack && e.data?.url).map((e) => e.data.url));
  const signs = new Map();
  for (const e of ev) {
    if ((e.tag === 'VOICE' && e.data?.ack) || (e.tag === 'CLIP' && ackUrls.has(e.data?.url))) continue;
    const who = e.tag === 'TASK' ? (['delivered', 'failed', 'declined'].includes(e.data?.task?.status) ? e.data.task.to : null)
      : e.tag === 'JOB=' || e.tag === 'JOB!' ? e.data?.agent || e.src
      : ['VOICE', 'SAY', 'CHAT', 'FILE'].includes(e.tag) || (e.tag === 'CLIP' && e.data?.status === 'started') ? ownerOf(e.src)
      : e.tag === 'STATUS' && !roomSet(e) ? e.src : null;
    if (who) (signs.get(who) || signs.set(who, []).get(who)).push(T(e));
  }
  const rows = [];
  for (const [agent, list] of open) {
    if (!R.agents.includes(agent)) continue;
    const mine = signs.get(agent) || [];
    for (const [s, e] of merge(list)) {
      let at = s;
      for (const p of [...mine.filter((x) => x > s && x < e), e]) {
        if (p - at > SILENT_MS) rows.push({ agent: R.names.get(agent) || agent, from: new Date(at).toISOString(), silent_s: r1((p - at) / 1000) });
        at = Math.max(at, p);
      }
    }
  }
  rows.sort((a, b) => b.silent_s - a.silent_s);
  return { count: rows.length, longest_s: rows.length ? rows[0].silent_s : null, total_s: r1(rows.reduce((a, r) => a + r.silent_s, 0)), rows };
}

// ---------------------------------------------------------------- the scorecard
const NM = (needs) => ({ value: null, verdict: 'grey', not_measured: needs });

export function scorecard(S) {
  const R = rosterOf(S.config);
  const span = callSpan(S, R);
  const rq = requests(S, R);
  const own = rq.list.filter((r) => !r.is_repeat);
  const acks = own.map((r) => r.ack_ms).filter((x) => x != null);
  const disp = own.map((r) => r.dispatch_ms).filter((x) => x != null);
  const dead = own.filter((r) => r.dead_ms > TARGETS.dead_air_s * 1000);
  const hr = hostReplies(S, R);
  const fl = filler(S, R);
  const sp = spokenLines(S, R);
  const par = parallel(S, R);
  const del = deliverables(S, R, span);
  const cs = cost(S, R, span);
  const ag = agenda(S, R, rq.list, cs, span);
  const follow = followTokens(S, R, span);
  const fs1 = firstSlides(S, R, own);
  const errors = S.events.filter((e) => e.tag === 'ERROR').length;
  const over = talkOver(S, R); const nav = navigation(S, R); const route = routingMisses(S, R); const silent = silentAgents(S, R); const stop = stops(S, R);
  // A median hides the tail: a latency metric is green only when 90% of requests are in target, amber from 60%.
  const shareVerdict = (xs, n, targetMs) => (!n ? 'grey' : ((s) => (s >= 0.9 ? 'green' : s >= 0.6 ? 'amber' : 'red'))(xs.filter((x) => x <= targetMs).length / n));
  const met = own.filter((r) => r.met).length;
  const fixes = own.filter((r) => r.repeated || r.manual_fix);
  const metrics = [
    { pillar: 'Speed', id: 'ack', metric: 'Request to visible acknowledgement (voice or screen)', target: '1 s or less',
      value: own.length ? { median_s: r1(median(acks) / 1000), p90_s: r1(pct(acks, 90) / 1000), within: acks.filter((x) => x <= 1000).length, of: own.length, none: own.length - acks.length } : null,
      verdict: own.length ? shareVerdict(acks, own.length, TARGETS.ack_s * 1000) : 'grey', ...(own.length ? {} : { note: 'no requests' }) },
    { pillar: 'Speed', id: 'dispatch', metric: "Request to the right agent's first sound or screen change", target: '5 s or less',
      value: own.length ? { median_s: r1(median(disp) / 1000), p90_s: r1(pct(disp, 90) / 1000), within: disp.filter((x) => x <= 5000).length, of: own.length, never: own.length - disp.length,
        first_sound_median_s: r1(median(own.map((r) => r.sound_ms).filter((x) => x != null)) / 1000) } : null,
      verdict: own.length ? shareVerdict(disp, own.length, TARGETS.dispatch_s * 1000) : 'grey' },
    { pillar: 'Speed', id: 'dead_air', metric: 'Dead air after a request with nothing seen or heard', target: 'none over 3 s',
      value: { over_3s: dead.length, of: own.length, longest_s: r1(Math.max(0, ...own.map((r) => r.dead_ms)) / 1000), total_excess_s: r1(dead.reduce((a, r) => a + r.dead_ms - 3000, 0) / 1000) },
      verdict: dead.length ? 'red' : own.length ? 'green' : 'grey' },
    { pillar: 'Speed', id: 'first_slide', metric: 'Ask to the first slide of a walkthrough shown (B51)', target: '2 min or less',
      value: fs1.walkthroughs ? { median_s: fs1.median_s, longest_s: fs1.longest_s, within: fs1.within, of: fs1.walkthroughs } : null,
      verdict: fs1.walkthroughs ? (fs1.within === fs1.walkthroughs ? 'green' : fs1.within ? 'amber' : 'red') : 'grey', ...(fs1.walkthroughs ? {} : { note: 'no walkthrough answered an ask' }) },
    { pillar: 'Speed', id: 'navigation', metric: 'Tour navigation: a request to move ("back", "next", "go to") to the canvas answer (B127)', target: '1 s or less, every move lands',
      value: nav.requests || nav.not_landed ? { median_s: nav.median_s, longest_s: nav.longest_s, within: nav.within_1s, of: nav.requests, no_answer: nav.no_answer, not_landed: nav.not_landed } : null,
      verdict: !nav.requests && !nav.not_landed ? 'grey' : nav.not_landed || nav.no_answer ? 'red' : shareVerdict(nav.rows.map((r) => r.landed_s * 1000), nav.requests, 1000),
      ...(nav.requests || nav.not_landed ? {} : { note: 'no navigation request in a tour' }) },
    { pillar: 'Speed', id: 'silent_agents', metric: 'Agents silent while holding an open task (no say, chat, doing or deliver) (B129)', target: 'none over 60 s',
      value: { over_60s: silent.count, longest_s: silent.longest_s, total_s: silent.total_s }, verdict: silent.count ? 'red' : 'green' },
    { pillar: 'Smooth', id: 'talk_over', metric: 'Agent clips still playing 0.5 s after the human starts talking (B124)', target: 'none',
      value: { count: over.count, longest_s: over.longest_s, by: over.by }, verdict: over.count ? 'red' : 'green' },
    { pillar: 'Smooth', id: 'stop', metric: 'A stop that did not stop: speech going on 0.5 s after "stop" (B124)', target: 'none',
      value: stop.said ? { failed: stop.failed, said: stop.said, longest_s: stop.longest_s } : null, verdict: stop.said ? (stop.failed ? 'red' : 'green') : 'grey', ...(stop.said ? {} : { note: 'nobody said stop' }) },
    { pillar: 'Smooth', id: 'cancelled', metric: 'Host replies cancelled (talked over)', target: 'under 10%',
      value: { talked_over: hr.talked_over, replies: hr.replies, rate: r2(hr.rate), cancelled_all: hr.cancelled, preempted_by_room: hr.preempted_by_room },
      verdict: hr.rate == null ? 'grey' : hr.rate < TARGETS.cancelled_rate ? 'green' : hr.rate < 0.2 ? 'amber' : 'red' },
    { pillar: 'Smooth', id: 'filler', metric: 'Host filler lines heard (B14 openers)', target: 'none',
      value: { heard: fl.heard, host_lines: fl.host_lines, caught_by_guard: fl.caught }, verdict: fl.host_lines ? (fl.heard ? 'red' : 'green') : 'grey',
      note: 'recap lines are not measured: needs a judge label per host line (a FILLER verdict event)' },
    { pillar: 'Quality', id: 'met', metric: 'Human requests met (asked, done, not repeated, not fixed by hand)', target: '95% or more',
      value: own.length ? { met, of: own.length, rate: r2(met / own.length) } : null,
      verdict: own.length ? (met / own.length >= TARGETS.met_rate ? 'green' : met / own.length >= 0.8 ? 'amber' : 'red') : 'grey',
      note: '"confirmed by the human" is not measured: needs a confirm event (the human accepting a delivered task)' },
    { pillar: 'Quality', id: 'repeats', metric: 'Requests that needed repeating or a manual fix', target: 'none',
      value: { repeated: own.filter((r) => r.repeated).length, manual_fix: own.filter((r) => r.manual_fix).length, of: own.length }, verdict: own.length ? (fixes.length ? 'red' : 'green') : 'grey' },
    { pillar: 'Quality', id: 'routing', metric: 'Asks to a named agent with no task for it within 10 s (B125)', target: 'none',
      value: route.named_asks ? { missed: route.missed, of: route.named_asks } : null, verdict: route.named_asks ? (route.missed ? 'red' : 'green') : 'grey', ...(route.named_asks ? {} : { note: 'no ask named an agent' }) },
    { pillar: 'Quality', id: 'bugs', metric: 'UI or artifact bugs seen', target: 'none',
      ...(S.events.some((e) => e.tag === 'BUG') || S.events.some((e) => (e.ts || '') >= '2026-12-10T12:00:00Z')
        ? { value: { app_errors: S.events.filter((e) => e.tag === 'BUG').length, server_errors: errors }, verdict: S.events.some((e) => e.tag === 'BUG') ? 'red' : 'green', note: 'app errors are self-reported (client.error, v1.12); visual bugs the human sees still need his flag' }
        : NM(`needs a BUG event: the app reporting its own errors (client.error, contract v1.12, rooms after 10 Dec) or the human flagging one; server ERROR events in the window: ${errors}`)) },
    { pillar: 'Productive', id: 'agenda', metric: 'Agenda items closed with an outcome, in the time budget', target: 'all, or consciously dropped',
      ...(ag ? { value: { closed_with_outcome: ag.closed_with_outcome, closed: ag.closed, dropped: ag.dropped, items: ag.items, confirmed: ag.confirmed,
        budget_min: ag.budget_min, over_budget_items: ag.over_budget_items, session_over_budget: ag.session_over_budget },
        verdict: ag.closed_with_outcome + ag.dropped >= ag.items && !ag.over_budget_items && !ag.session_over_budget ? 'green' : ag.closed_with_outcome ? 'amber' : 'red',
        ...(ag.budget_min || ag.rows.some((x) => x.budget_min != null) ? {} : { note: 'time budget not measured: no meeting.budget in this room (a TIME budget line, contract v1.9)' }) } : { value: null, verdict: 'grey', note: 'no agenda in this room' }) },
    { pillar: 'Productive', id: 'deliverables', metric: 'Deliverables written at the end (last 10 min of the call)', target: 'always',
      value: { at_end: del.at_end, written_in_window: del.written }, verdict: del.at_end ? 'green' : 'red' },
    { pillar: 'Productive', id: 'parallel', metric: 'Agents working in parallel while the human talks', target: 'at least 2 when there is work',
      value: { peak_while_talking: par.peak_while_human_talks, peak_any_time: par.peak_any_time, share_2plus_when_working: par.share_2plus_when_working },
      verdict: par.share_any_working ? (par.peak_while_human_talks >= TARGETS.parallel ? 'green' : 'red') : 'grey', ...(par.share_any_working ? {} : { note: 'no agent work while the human talked' }) },
    { pillar: 'Productive', id: 'chat_lines', metric: 'Spoken lines that belonged in chat (speechShape: list, table, link, code, long)', target: 'none',
      value: { belonged_in_chat: sp.belonged_in_chat, spoken: sp.spoken, diverted_by_guard: sp.diverted_by_guard, by: sp.by }, verdict: sp.spoken ? (sp.belonged_in_chat ? 'red' : 'green') : 'grey' },
    { pillar: 'Cost', id: 'spend', metric: 'Paid spend per hour (API keys, the meeting)', target: 'under $10 an hour, then $20 a day',
      value: { paid_usd: cs.paid_usd, usd_per_hour: cs.paid_usd_per_hour, usd_per_day_at_8h: cs.paid_usd_per_day_at_8h, call_hours: cs.call_hours, source: cs.source,
        plan_tokens: { input: cs.plan.input, input_cached: cs.plan.input_cached, output: cs.plan.output, list_usd: cs.plan.list_usd },
        build_tokens: cs.build.calls ? { input: cs.build.input, input_cached: cs.build.input_cached, output: cs.build.output, list_usd: cs.build.list_usd } : null },
      verdict: ((paidGaps) => cs.paid_usd_per_hour == null ? 'grey' : paidGaps.length ? (cs.paid_usd_per_hour < TARGETS.usd_per_hour ? 'amber' : 'red') : cs.paid_usd_per_hour < TARGETS.usd_per_hour ? 'green' : 'red')(cs.not_measured.filter((x) => x.paid)),
      note: [cs.not_measured.length ? `partial: not measured ${cs.not_measured.map((x) => x.what).join('; ')}` : '', 'agents on plans are reported as tokens (plan_tokens), not spend; build work outside the meeting is apart (build_tokens)'].filter(Boolean).join('. ') },
    { pillar: 'Cost', id: 'follow', metric: 'Tokens each listening agent spends per hour to follow the room', target: 'tracked, then cut',
      ...(follow ? { value: follow, verdict: 'amber', note: 'tracked' } : NM('needs usage records tagged as following (usage.jsonl item "follow" or "wake", the wake-ups of docs/specs/agent-listening-and-portability.md): the agent-side token use of reading the feed and transcript, apart from its work')) },
  ];
  return {
    session: path.basename(S.dir), window: S.window || null, events: S.events.length,
    first_event: S.events[0]?.ts || null, last_event: S.events.at(-1)?.ts || null,
    call: { start: span.start ? new Date(span.start).toISOString() : null, end: span.end ? new Date(span.end).toISOString() : null, minutes: r1(span.hours * 60) },
    metrics,
    detail: {
      requests: rq.list.map(({ end, seqs, ...r }) => ({ ...r, ack_ms: r.ack_ms, dispatch_ms: r.dispatch_ms, dead_ms: r.dead_ms, seqs })),
      human_turns: rq.turns, host_replies: hr, parallel: par, deliverables: del, agenda: ag,
      cost: { ...cs, between: undefined }, server_errors: errors,
      host_latency: hostLatency(S, R),
      first_slides: fs1.rows,
      talk_over: over.rows, navigation: { requests: nav.rows.map(({ seqs, ...r }) => r), not_landed: nav.unlanded }, routing_misses: route.rows, silent_agents: silent.rows, stops: stop.rows,
    },
  };
}

/** Supporting number for the iteration log (B135): the end of his turn to the host's first heard reply to that turn.
 *  A reply is tied to the turn: the first response the host starts within REPLY_TIE_MS of his turn ending (his speech
 *  stopping, or the room taking the turn, whichever is later), before he speaks again. The tie carries on to the
 *  response that continues it within CHAIN_MS, before he speaks again: after its tool call returned, after the room
 *  muted its filler opener and asked again, or after the room replaced it to use a steer. A turn's latency is its first
 *  tied audio nobody muted. Lines the host says on its own (a floor given back, "Claude isn't responding", a steered
 *  answer long after) are unsolicited, and a turn whose every reply the room muted or stopped (PREEMPT) was not
 *  answered aloud: both are counted apart, never as latency. */
export const REPLY_TIE_MS = 3000;
const CHAIN_MS = 1500;
const TOOL_MS = 30_000; // review: the host's tools run after its response is done; a continuation is timed from the last one's end
export function hostLatency(S, R) {
  const resp = new Map(); // response id -> { tied: his speech end, audio, preempt }
  let turn = null; // his last finished turn, not yet answered: { end, taken, item }
  // cur: the response whose audio is still to come (kept past response.done: audio may start after it, scheduler.ts);
  // chain: { t, tied } the tied response that just ended, was replaced, or whose tool just finished; lastDone: the tied
  // response that ended, whose tools may still be running (each finished tool, a host TOOL line, restarts the chain)
  let cur = null; let chain = null; let lastDone = null;
  for (const e of S.events) {
    const t = T(e);
    if (e.src === R.human && e.tag === 'VAD') {
      if (/stopped/.test(e.text)) turn = { end: t, taken: t, item: e.data?.item_id || null };
      else if (/started/.test(e.text)) { if (turn && t - turn.end > 300) turn = null; chain = null; lastDone = null; } // he speaks again
    } else if (e.src === R.human && e.tag === 'RT' && e.data?.turn_end) {
      if (e.data.verdict === 'drop') turn = null;
      else if (turn && (!e.data.item_id || !turn.item || e.data.item_id === turn.item)) turn.taken = Math.max(turn.taken, t);
    } else if (e.src !== R.host) continue;
    else if (e.tag === 'RT' && /^response\.created/.test(e.text || '')) {
      let tied = null;
      if (turn && t - Math.max(turn.end, turn.taken) <= REPLY_TIE_MS) { tied = turn.end; turn = null; }
      else if (chain && t - chain.t <= CHAIN_MS) tied = chain.tied;
      chain = null; lastDone = null;
      cur = e.data?.response_id || `r${e.seq}`;
      resp.set(cur, { tied, audio: null, preempt: null });
    } else if (e.tag === 'RT' && /^audio started/.test(e.text || '')) {
      const r = cur && resp.get(cur); if (r && r.audio == null) r.audio = t;
    } else if (e.tag === 'PREEMPT' && e.data?.response_id) {
      const r = resp.get(e.data.response_id); if (!r) continue;
      if (r.preempt == null) r.preempt = t;
      if (e.data.why === 'steer' && r.tied != null) chain = { t, tied: r.tied };
    } else if (e.tag === 'RT' && /^response\.done/.test(e.text || '')) {
      const r = resp.get(e.data?.response_id);
      if (r?.tied != null) { chain = { t, tied: r.tied }; lastDone = { t, tied: r.tied }; }
    } else if (e.tag === 'TOOL' && lastDone && t - lastDone.t <= TOOL_MS) {
      chain = { t, tied: lastDone.tied }; // the tool finished: its continuation comes now
    }
  }
  const turns = new Map(); let unsolicited = 0;
  for (const r of resp.values()) {
    if (r.tied == null) { if (r.audio != null) unsolicited++; continue; }
    if (r.audio == null && r.preempt == null) continue; // a silent response (a tool call): no reply either way
    const x = turns.get(r.tied) || turns.set(r.tied, { heard: null }).get(r.tied);
    if (r.audio == null) continue; // stopped before its first audio (the room's preempt): muted, unless another is heard
    if (r.preempt != null && r.preempt <= r.audio + 500) continue; // stopped before or as it began: not heard
    if (x.heard == null || r.audio < x.heard) x.heard = r.audio;
  }
  const ms = []; let muted = 0; const rows = [];
  for (const [end, x] of turns) {
    if (x.heard == null) { muted++; rows.push({ at: new Date(end).toISOString(), heard_s: null }); } else { ms.push(x.heard - end); rows.push({ at: new Date(end).toISOString(), heard_s: r2((x.heard - end) / 1000) }); }
  }
  return { n: ms.length, median_s: ms.length ? r2(median(ms) / 1000) : null, p90_s: ms.length ? r2(pct(ms, 90) / 1000) : null,
    longest_s: ms.length ? r2(Math.max(...ms) / 1000) : null, unsolicited, muted, rows };
}

// ---------------------------------------------------------------- printing
const tokS = (x) => (x >= 1e6 ? `${(x / 1e6).toFixed(1)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : String(Math.round(x || 0)));
const show = (m) => {
  if (m.not_measured) return 'not measured';
  const v = m.value; if (v == null) return '-';
  switch (m.id) {
    case 'first_slide': return `median ${v.median_s ?? '-'} s, longest ${v.longest_s ?? '-'} s, ${v.within}/${v.of} walkthroughs in target`;
    case 'ack': case 'dispatch': return `median ${v.median_s ?? '-'} s, p90 ${v.p90_s ?? '-'} s, ${v.within}/${v.of} in target${v.never ? `, ${v.never} never` : v.none ? `, ${v.none} none` : ''}${v.first_sound_median_s != null ? `; first sound median ${v.first_sound_median_s} s` : ''}`;
    case 'dead_air': return `${v.over_3s}/${v.of} requests, longest ${v.longest_s} s`;
    case 'cancelled': return `${v.talked_over}/${v.replies} (${v.rate == null ? '-' : Math.round(v.rate * 100)}%)${v.preempted_by_room ? `, ${v.preempted_by_room} more stopped by the room` : ''}`;
    case 'filler': return `${v.heard} of ${v.host_lines} host lines${v.caught_by_guard ? `, ${v.caught_by_guard} caught by the guard` : ''}`;
    case 'met': return `${v.met}/${v.of} (${Math.round(v.rate * 100)}%)`;
    case 'repeats': return `${v.repeated} repeated, ${v.manual_fix} fixed by hand, of ${v.of}`;
    case 'agenda': return `${v.closed_with_outcome}/${v.items} closed with an outcome${v.dropped ? `, ${v.dropped} dropped` : ''}${v.confirmed ? `, ${v.confirmed} confirmed` : ''}${v.budget_min ? `; budget ${v.budget_min} min${v.session_over_budget ? ' (over)' : ''}` : ''}${v.over_budget_items ? `, ${v.over_budget_items} items over their share` : ''}`;
    case 'deliverables': return `${v.at_end} at the end (${v.written_in_window} written)`;
    case 'parallel': return `peak ${v.peak_while_talking} while talking (${v.peak_any_time} any time)${v.share_2plus_when_working != null ? `, 2+ for ${Math.round(v.share_2plus_when_working * 100)}% of busy talk` : ''}`;
    case 'chat_lines': return `${v.belonged_in_chat} of ${v.spoken} spoken lines${v.diverted_by_guard ? `, ${v.diverted_by_guard} moved to chat by the guard` : ''}`;
    case 'spend': return `paid $${v.paid_usd}, $${v.usd_per_hour ?? '-'}/h over ${v.call_hours} h; plan agents ${tokS(v.plan_tokens.input)} in, ${tokS(v.plan_tokens.input_cached)} cached, ${tokS(v.plan_tokens.output)} out (list $${v.plan_tokens.list_usd}, in plan)${v.build_tokens ? `; build work ${tokS(v.build_tokens.input + v.build_tokens.input_cached)} in, ${tokS(v.build_tokens.output)} out (list $${v.build_tokens.list_usd})` : ''}`;
    case 'navigation': return `${v.of} requests: median ${v.median_s ?? '-'} s, longest ${v.longest_s ?? '-'} s, ${v.within}/${v.of} in 1 s${v.no_answer ? `, ${v.no_answer} never answered by the canvas` : ''}; ${plural(v.not_landed, 'move', 'moves')} that never reached the canvas`;
    case 'silent_agents': return `${plural(v.over_60s, 'stretch', 'stretches')} over 60 s${v.longest_s != null ? `, longest ${v.longest_s} s, ${v.total_s} s in all` : ''}`;
    case 'talk_over': return `${v.count}${v.longest_s != null ? `, longest ${v.longest_s} s` : ''}${Object.keys(v.by).length ? ` (${Object.entries(v.by).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}`;
    case 'stop': return `${v.failed} of ${plural(v.said, 'stop', 'stops')} did not stop${v.longest_s != null ? `, longest ${v.longest_s} s on` : ''}`;
    case 'routing': return `${v.missed} of ${v.of} named asks`;
    case 'follow': return Object.entries(v).map(([k, x]) => `${k} ${x}/h`).join(', ');
    default: return JSON.stringify(v);
  }
};
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const COLOR = { green: '\x1b[32m', amber: '\x1b[33m', red: '\x1b[31m', grey: '\x1b[90m' };

export function render(card, { md = false, tty = false } = {}) {
  const out = [];
  const head = `${card.session}${card.window ? ` [${card.window.from ?? 'start'} .. ${card.window.to ?? 'end'}]` : ''}: call ${card.call.minutes ?? 0} min, ${card.events} events`;
  out.push(md ? `### ${head}` : head);
  for (const pillar of [...new Set(card.metrics.map((m) => m.pillar))]) {
    const ms = card.metrics.filter((m) => m.pillar === pillar);
    if (md) {
      out.push('', `**${pillar}**`, '', '| Metric | Value | Target | Verdict |', '|---|---|---|---|');
      for (const m of ms) out.push(`| ${m.metric} | ${show(m).replace(/\|/g, '/')} | ${m.target} | ${m.verdict} |`);
      for (const m of ms) if (m.not_measured || m.note) out.push(`- ${m.metric}: ${m.not_measured ? `not measured: ${m.not_measured}` : m.note}`);
    } else {
      out.push('', pillar);
      for (const m of ms) {
        const v = tty ? `${COLOR[m.verdict]}${m.verdict.padEnd(5)}\x1b[0m` : m.verdict.padEnd(5);
        out.push(`  ${v} ${m.metric}: ${show(m)}  (target ${m.target})${m.not_measured ? `\n        ${m.not_measured}` : ''}`);
      }
    }
  }
  const hl = card.detail.host_latency;
  if (hl && (hl.n || hl.unsolicited || hl.muted)) {
    const line = `Host reply latency (supporting, B135): ${hl.n ? `median ${hl.median_s} s, p90 ${hl.p90_s} s, longest ${hl.longest_s} s over ${plural(hl.n, 'reply', 'replies')} to his turn` : 'no reply to his turn heard'}${hl.unsolicited || hl.muted ? `; left out: ${[hl.unsolicited ? plural(hl.unsolicited, 'unsolicited line', 'unsolicited lines') : '', hl.muted ? plural(hl.muted, 'turn whose reply the room muted or stopped', 'turns whose reply the room muted or stopped') : ''].filter(Boolean).join(', ')}` : ''}`;
    out.push('', md ? `- ${line}` : line);
  }
  const c = card.detail.cost;
  const services = Object.entries(c.by_service || {});
  const planAgents = Object.entries(c.plan?.by_agent || {});
  if (services.length || planAgents.length) {
    // B52: paid by key first (per service), then agents on plans as tokens; build work outside the meeting apart
    out.push('', md ? '**Paid (API keys), per service**' : 'Paid (API keys), per service', ...(md ? ['', '| Service | $ | $/h | Calls |', '|---|---|---|---|'] : []));
    for (const [k, g] of services.sort((a, b) => b[1].usd - a[1].usd)) {
      const usd = g.unpriced_calls === g.calls ? 'not priced' : `$${g.usd}${g.unpriced_calls ? ` (+${g.unpriced_calls} not priced)` : ''}`;
      out.push(md ? `| ${k} | ${usd} | ${g.usd_per_hour == null ? '-' : `$${g.usd_per_hour}`} | ${g.calls} |` : `  ${k.padEnd(22)} ${usd.padEnd(12)} ${String(g.calls).padStart(4)} calls`);
    }
    if (planAgents.length) {
      out.push('', md ? '**Agents on plans (tokens; list price is an equivalent, included in the plan)**' : 'Agents on plans (tokens; list-price equivalent, included in plan)', ...(md ? ['', '| Agent | Input | Cached input | Output | Cached share | List-price equivalent |', '|---|---|---|---|---|---|'] : []));
      for (const [k, g] of planAgents) {
        const cs = g.cached_share == null ? '-' : `${Math.round(g.cached_share * 100)}%`;
        out.push(md ? `| ${k} | ${tokS(g.input)} | ${tokS(g.input_cached)} | ${tokS(g.output)} | ${cs} | $${g.list_usd} |` : `  ${k.padEnd(20)} in ${tokS(g.input).padStart(7)}  cached ${tokS(g.input_cached).padStart(7)}  out ${tokS(g.output).padStart(7)}  (${cs} cached, list $${g.list_usd})`);
      }
    }
    if (c.build?.calls) out.push('', `${md ? '**Build work (outside the meeting)**: ' : 'Build work (outside the meeting): '}${tokS(c.build.input + c.build.input_cached)} in (${c.build.cached_share == null ? '-' : `${Math.round(c.build.cached_share * 100)}%`} cached), ${tokS(c.build.output)} out, list-price equivalent $${c.build.list_usd}`);
    for (const n of c.not_measured) out.push(`${md ? '- ' : '  '}not measured: ${n.what}: needs ${n.needs}`);
  }
  const ag = card.detail.agenda;
  if (ag && ag.rows.some((r) => r.minutes != null)) {
    out.push('', md ? '**Agenda items**' : 'Agenda items', ...(md ? ['', '| Item | Status | Outcome | Minutes | Budget | Requests | $ |', '|---|---|---|---|---|---|---|'] : []));
    for (const r of ag.rows) {
      const cells = [r.id, r.status, r.outcome ? `yes${r.confirmed ? ', confirmed' : ''}` : 'no', r.minutes ?? '-', `${r.budget_min ?? '-'}${r.over_budget ? ' (over)' : ''}`, r.requests ?? '-', r.usd ?? '-'];
      out.push(md ? `| ${cells.join(' | ')} |` : `  ${cells.join('  ')}`);
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- command line
function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') && !['md', 'json', 'live', 'all'].includes(k) ? argv[++i] : true; o[k] = v; } else o._.push(a);
  }
  return o;
}

export function run(dir, o = {}) {
  let win = (o.from != null || o.to != null) ? { from: o.from, to: o.to } : null;
  // one folder can hold several calls (runs, as the usage ledger splits them): score the latest by default,
  // --run N for another, --all for the whole folder; so events, requests and spend all cover the same call
  if (!win && !o.all) {
    const runs = runsOf(readJsonl(path.join(dir, 'events.jsonl')).filter((e) => e && e.ts), { live: !!o.live });
    const r = o.run != null ? runs.find((x) => x.n === Number(o.run)) : runs.at(-1);
    if (o.run != null && !r) throw new Error(`no run ${o.run}: this folder has ${runs.length}`);
    // from the previous call's end (this call's setup counts), to this call's end plus a minute (its END, late usage)
    const prev = r ? runs.find((x) => x.n === r.n - 1) : null;
    if (r && runs.length > 1) win = { from: prev ? new Date(prev.end + 1).toISOString() : undefined, to: r.n === runs.length ? undefined : new Date(r.end + 60000).toISOString(), run: r.n, runs: runs.length };
  }
  const S = loadSession(dir, win || {}); S.window = win; S.live = !!o.live;
  return scorecard(S);
}

/** --live: re-read every `every` seconds; an unreadable moment (a half-written line, the file not there yet) never stops it */
export function live(dir, o, write = (s) => process.stdout.write(s)) {
  const every = Math.max(0.05, Number(o.every) || 30) * 1000;
  let size = -1;
  const tick = () => {
    let now = -1; try { now = fs.statSync(path.join(dir, 'events.jsonl')).size; } catch { /* not there yet */ }
    let text;
    try {
      if (now < 0) text = `waiting for ${path.join(dir, 'events.jsonl')}`;
      else { const card = run(dir, o); text = o.json ? JSON.stringify(card) : render(card, { md: !!o.md, tty: process.stdout.isTTY }); }
    } catch (e) { text = `scorecard: ${e.message} (retrying in ${every / 1000} s)`; }
    const stamp = `${new Date().toISOString().slice(11, 19)}Z${now === size ? ' (no new events)' : ''}`;
    size = now;
    write(`${process.stdout.isTTY && !o.json ? '\x1b[2J\x1b[H' : ''}${o.json ? '' : `-- live scorecard ${stamp}, every ${every / 1000} s --\n`}${text}\n`);
  };
  tick();
  const timer = setInterval(tick, every);
  return () => clearInterval(timer);
}

function main() {
  const o = args(process.argv.slice(2));
  const dir = o._[0];
  if (!dir) { console.log('usage: node scripts/scorecard.mjs <session-dir> [--md] [--json] [--live] [--every s] [--from seq|iso] [--to seq|iso] [--run N | --all]'); process.exit(1); }
  const abs = path.resolve(dir);
  if (o.live) { const stop = live(abs, o); process.on('SIGINT', () => { stop(); process.exit(0); }); return; }
  const card = run(abs, o);
  if (o.json) console.log(JSON.stringify(card, null, 2));
  else console.log(render(card, { md: !!o.md, tty: process.stdout.isTTY }));
}

if (import.meta.url === `file://${process.argv[1]}`) main();

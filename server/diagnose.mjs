import fs from 'node:fs';
import path from 'node:path';

// B181 (16 Dec, Test 2): the room's known failure shapes, found by code, not by a director reading logs. In the test
// call: "you should 100% be relying on a script ... programmatic, with code and not with LLM". One detector library,
// two uses:
//   - offline: `node scripts/diagnose.mjs <session dir>` (or `conn-live diagnose [dir]`) reads events.jsonl and prints
//     every hit, one line each;
//   - live: the server feeds every event it emits through the same detectors (startDiagnose) and logs each hit as one
//     FLAG line (data.diagnose = its code), which `conn-live watch --quiet` already passes to the director.
//
// Each detector has a short code and one line of plain text:
//   false-barge    a barge (the human's VAD start) cleared the voice's audio, and the turn it opened had no words (B173)
//   dropped-ask    a turn with several asks ended under B143 ("the screen changed ... says nothing more") after fewer
//                  tool calls than asks (B172). Heuristic, see countAsks
//   chime-barge    a written line (an agent's or the director's chat, which chimes) came within 3 s before a barge, and
//                  that barge produced no words (B210: a barge with a transcript was the human really speaking)
//   floor-held     a floor given to an agent or the director still held FLOOR_HELD_MS after its last line ended (B178);
//                  never while the holder runs a walkthrough (a tour holds the floor between its pages by design)
//   agenda-early   an agenda item closed before it ever was the item on now, or while an item listed before it never
//                  started (B179: the keeper closed "3. Wrap" before item 1 began)
//   repeat-ask     the human asked for the same thing again within REPEAT_MS (same verb, same object)
//   floor-unused   a floor handed to an agent or the director came back unused (no line within its first-line window,
//                  or not used within 8 s): his question waited for nobody (B185)
//   steer-parked   a steer that asks for an action now went in as silent context (respond "no") and did not replace a
//                  reply: it waits for the voice's next reply (B186)
//   agent-idle     the director has an open goal (swarm.goal) and an agent has had no open task for more than IDLE_MS:
//                  no agent idles while the goal is open (B254); once per idle stretch
//
// The detectors are incremental and pure: push(event) and tick(ms) return the hits they find, nothing else. Offline
// and live run the very same code; only the clock differs (the events' own timestamps offline, a timer live).

export const FLOOR_HELD_MS = 20_000;
export const CHIME_MS = 3_000;
export const REPEAT_MS = 30_000;
export const BARGE_CLEAR_MS = 1_000; // the voice's "audio cleared" after the human's barge
export const BARGE_EMPTY_MS = 8_000; // the empty transcript of the turn the barge opened
export const ASK_WINDOW_MS = 20_000; // a turn's reply (its tools, its B143 end) comes within this
export const CHIME_WAIT_MS = 60_000; // a chime barge whose turn never ends in the log is dropped after this, unjudged
export const IDLE_MS = 30_000; // B254: an agent with no open task this long, while a goal is open

export const CODES = {
  'false-barge': 'B173',
  'dropped-ask': 'B172',
  'chime-barge': 'B173',
  'floor-held': 'B178',
  'agenda-early': 'B179',
  'repeat-ask': 'B172',
  'floor-unused': 'B185',
  'steer-parked': 'B186',
  'agent-idle': 'B254',
};

/* ------------------------------------------------------------------ asks in a turn (a heuristic) */

// Verbs a human uses to ask the room for something. An occurrence counts as an ask only at a clause start: the turn's
// start, after punctuation, "and", "but", "then", "or", "so", "you" ("can you open"), "you can/could/would/will"
// ("you can close"), "let's"; fillers in between are skipped ("and then please open"). Limits, known and accepted:
// - it counts verbs, not intents: "take it away and walk me through it" is two asks, "help me introduce X" one;
// - an ask phrased without one of these verbs ("dark mode, please", "I want to see usage") is not counted, and one
//   after "to" ("I ask you to open X") is not either, so it undercounts rather than over;
// - a question ("what's on the agenda?") is not an ask here; a verb used as a noun at a clause start ("Close call.")
//   is counted;
// - a reply's tool calls are counted, not matched to the asks: one tool that does two things hides a dropped part.
const VERBS = new Set(('open close show hide turn switch set make put add remove delete start stop go move bring take walk help explain '
  + 'tell give read write draw zoom pull change create send post run check find search introduce summarize summarise scroll expand '
  + 'collapse mute unmute play pause resume skip enable disable display present clear reset undo redo pin unpin focus').split(' '));
const SKIP = new Set('please also now just then guys quickly first next finally maybe all kindly again actually'.split(' '));
const BOUND = new Set(["and", "but", "or", "so", "you", "let's", "lets", "okay", "ok"]);
const MODAL = new Set(['can', 'could', 'would', 'will']);
const STOP = new Set(('the a an to of in on up it its this that these those me my i we us our you your can could would will please and or but '
  + 'for with from at by as is are was were be been so then now just also too again here there what what\'s whats which who how '
  + 'okay ok all guys some any one ones thing things way back out over off into onto down').split(' '));

/** lowercase words and the punctuation between them, apostrophes kept in words */
export function tokens(text) {
  return String(text || '').toLowerCase().replace(/[’‘]/g, "'").match(/[\p{L}\p{N}']+|[.,;:?!]/gu) || [];
}
const punct = (t) => /^[.,;:?!]$/.test(t);

/** The asks in a turn: each counted verb, in order (see the limits above). */
export function asksOf(text, verbs = VERBS) {
  const t = tokens(text); const out = [];
  for (let i = 0; i < t.length; i++) {
    if (!verbs.has(t[i])) continue;
    let j = i - 1;
    while (j >= 0 && SKIP.has(t[j])) j--;
    const start = j < 0 || punct(t[j]) || BOUND.has(t[j]) || (MODAL.has(t[j]) && t[j - 1] === 'you');
    if (start) out.push(t[i]);
  }
  return out;
}
export const countAsks = (text) => asksOf(text).length;
// S25 B336 (21 Dec, 15:53:40): "Close the everything, or actually put us in focus view." is one ask: he took the first
// back. A self-correction ("or actually", "actually", "I mean", "no wait", "rather") drops the asks said before it.
const CORRECTION = /\b(?:or actually|actually|i mean|no wait|no,? wait|or rather|rather|scratch that|instead)\b/gi;
/** the asks of a turn, a self-correction counted as its last part only */
export function afterCorrection(text) {
  const t = String(text || '');
  let cut = -1;
  for (const m of t.matchAll(CORRECTION)) if (asksOf(t.slice(m.index)).length) cut = m.index;
  return cut > 0 ? t.slice(cut) : t;
}
export const asksOfTurn = (text) => asksOf(afterCorrection(text));
// S25 B336: the changes a host tool call made, as the app counts them (app/src/lib/voice/logic.ts callEffects): a room
// dial call with the floor and recording is two of his asks ("move the floor to panel and turn on recording")
const OPERATIONS = {
  set_view: [['artifact', 'focus'], ['highlight'], ['beside'], ['panel', 'telemetry'], ['preset'], ['close']],
  set_ui: [['captions', 'captions_mode'], ['mute'], ['hold'], ['theme'], ['clock'], ['archive'], ['unarchive'], ['flag']],
  set_time_budget: [['minutes', 'add'], ['shares']],
  set_room_mode: [['floor', 'mode'], ['recording']],
};
// S25 review P3 (diagnose.mjs:116): set_view close "all" (the chat and the board) counted as one effect, a false
// dropped-ask. The regions a close names, as the app counts them (logic.ts closedRegions): all is the panel and the stage,
// a list or "panel, stage" each, and the split goes with the stage (never two)
export function closedRegions(close) {
  const list = (Array.isArray(close) ? close : String(close).split(/\s*,\s*|\s+and\s+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const set = new Set(list.flatMap((c) => (c === 'all' ? ['panel', 'stage'] : [c])));
  if (set.has('stage')) set.delete('beside');
  return Math.max(1, set.size);
}
export function toolEffects(name, args) {
  const ops = OPERATIONS[name]; if (!ops || !args || typeof args !== 'object') return 1;
  const set = (k) => args[k] !== undefined && args[k] !== null && args[k] !== '';
  const closed = name === 'set_view' && set('close') ? closedRegions(args.close) : 1;
  return Math.max(1, ops.filter((g) => g.some(set)).length + Math.max(0, closed - 1));
}

// B186 (16 Dec 21:13:49 and 21:19:17 UTC): "Finish Sam's last ask now ...: set the theme to dark, then open the chat
// panel" and "post one short line in chat now" went in with respond "no": silent context, parked until the voice's next
// reply (one ran later with narration, one never). A steer that asks the voice to do something now is an action steer.
// Deferred or conditional ones ("when Planner is done, introduce yourself", "wait for X, then move on") and prohibitions
// ("never say", "say nothing") are not: they stay silent context.
const STEER_VERBS = new Set([...VERBS, 'finish', 'ask', 'hand', 'mark', 'record', 'end', 'do', 'call', 'note', 'confirm', 'answer']);
const DEFER = /\b(?:when|once|if|after|until|unless|before|wait|waiting|later|next time|from now on|whenever)\b/i;
// (review: a prohibition is no action, with every verb coordinated in its clause: "Do not say anything.", "Do nothing.",
// "Never ask questions or open the chat.")
const NEGATED = /\b(?:never|not|don'?t|doesn'?t|won'?t|no|nothing|nobody|no one|none|neither|nor|avoid|refrain)\b/i;
/** Does this steer ask the voice for an action now? -> the verbs it asks for ([] when none). A sentence that defers or
 *  makes it conditional counts for nothing; within a sentence, each clause (between , ; :) with a negation is left out. */
export function actionSteer(text) {
  return String(text || '').split(/(?<=[.;!?])\s+/).filter((x) => !DEFER.test(x))
    .flatMap((x) => x.split(/\s*[,;:]\s*|\s+(?:—|-)\s+/)).filter((c) => !NEGATED.test(c)).flatMap((c) => asksOf(c, STEER_VERBS));
}

const DIRS = new Set(['on', 'off', 'up', 'down']);
/** Every verb with its object words (up to the next clause), wherever it stands: what a repeat is matched on. */
export function phrasesOf(text, { names = [] } = {}) {
  const t = tokens(text); const out = []; const skipNames = new Set(names.map((n) => String(n).toLowerCase()));
  for (let i = 0; i < t.length; i++) {
    if (!VERBS.has(t[i])) continue;
    const obj = []; const dir = [];
    for (let k = i + 1; k < t.length && k < i + 8; k++) {
      if (punct(t[k]) || ['and', 'but', 'or', 'then'].includes(t[k]) || VERBS.has(t[k])) break;
      if (DIRS.has(t[k])) dir.push(t[k]); // (review: on/off, up/down are the command's direction, kept)
      else if (!STOP.has(t[k]) && !SKIP.has(t[k]) && !skipNames.has(t[k]) && t[k].length >= 3) obj.push(t[k]);
    }
    if (obj.length) out.push({ verb: t[i], obj, dir });
  }
  return out;
}
/** Is `later` the same ask as one in `earlier`: the same verb on the same thing (its object words shared, as many as the
 *  shorter object has, up to two: "turn the UI light mode" and "turn the app dark mode" share only "mode")? */
export function sameAsk(earlier, later, opts = {}) {
  const a = phrasesOf(earlier, opts); const b = phrasesOf(later, opts);
  for (const x of b) for (const y of a) {
    if (x.verb !== y.verb) continue;
    if (x.dir.length && y.dir.length && !x.dir.some((d) => y.dir.includes(d) || (d === 'up' && y.dir.includes('on')) || (d === 'on' && y.dir.includes('up')))) continue; // "turn on" is not "turn off"
    const shared = x.obj.filter((w) => y.obj.includes(w));
    if (shared.length && shared.length >= Math.min(2, x.obj.length, y.obj.length)) return { verb: x.verb, obj: shared };
  }
  return null;
}

/* ------------------------------------------------------------------ the detectors */

const ms = (ts) => (typeof ts === 'number' ? ts : Date.parse(ts));
const pad = (n) => String(n).padStart(2, '0');
/** local wall-clock time of an event (the room's own machine: the human's local time in the feed) */
export function clock(t) { const d = new Date(ms(t)); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
const quote = (s, n = 70) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > n ? `"${x.slice(0, n - 1)}..."` : `"${x}"`; };

/**
 * A detector over a room's events. opts: human (id, default 'human'), host (the voice's id, default 'voice'),
 * nameOf (id -> name), names (participant names and aliases, left out of repeat matching), seed (the agenda now:
 * [{ id, status }], so a live run knows what was on before it started).
 *   push(event) -> hits; tick(ms) -> hits (the time-based ones: floor-held). A hit: { code, bug, seq, ts, text, data }.
 */
export function createDetector({ human = 'human', host = 'voice', nameOf = (id) => id, names = [], seed = null, visited = [], agents = [], director = 'director', idleMs = IDLE_MS } = {}) {
  const hits = [];
  const hit = (code, e, text, data = {}) => { const h = { code, bug: CODES[code], seq: e?.seq ?? null, ts: e?.ts ?? null, text, data }; hits.push(h); return h; };
  const nm = (id) => nameOf(id) || id;
  // false-barge
  let barge = null; // { at, seq, ts, item, cleared }
  // dropped-ask
  let ask = null; // { at, seq, ts, text, asks, tools, done }
  // S25 B336 (21 Dec, 15:41:05, 15:41:25, 15:53:54): a Gemini host calls its tools on his audio, before his transcript
  // lands: the calls made since his turn was taken count for it (cleared when a turn is taken, or a transcript lands)
  let early = []; // [{ tool, effects }]
  // chime-barge
  const chats = []; // [{ at, src, seq }]
  // B210: barges right after a chat line, each judged once its own turn says whether it had words (review: several may be
  // pending at once, each kept by its turn's item id) { at, seq, ts, item, c, stopped }
  const chimes = [];
  const chimeHit = (x, why) => {
    chimes.splice(chimes.indexOf(x), 1);
    return hit('chime-barge', { seq: x.seq, ts: x.ts }, `chime near barge at ${clock(x.ts)}: ${nm(x.c.src)}'s chat line came ${((x.at - x.c.at) / 1000).toFixed(1)} s before the barge, and the barge had no words (${why})`, { chat_seq: x.c.seq, gap_ms: x.at - x.c.at, item_id: x.item });
  };
  // the candidate a turn's event is about: by its item id, else the latest one with no id yet (or the latest)
  const chimeOf = (item) => (item ? chimes.find((x) => x.item === item) || chimes.findLast((x) => !x.item) : chimes.at(-1)) || null;
  const chimesDue = (now) => {
    const out = [];
    for (const x of [...chimes]) {
      if (x.stopped && now - x.stopped > BARGE_EMPTY_MS) out.push(chimeHit(x, 'no transcript came'));
      else if (!x.stopped && now - x.at > CHIME_WAIT_MS) chimes.splice(chimes.indexOf(x), 1); // no end of that turn in sight: unknown, never a guess
    }
    return out;
  };
  const hasWords = (t) => /[\p{L}\p{N}]/u.test(String(t ?? '').replace(/^\(partial[^)]*\)\s*/, '')); // (review: any script)
  // floor-held
  let floor = null; // { who, since, lineEnd, playing, flagged }
  const touring = new Map(); // presenter -> its walkthrough's status: a tour holds the floor between its pages, by design
  // agenda-early
  const been = new Set(); const status = new Map(); let order = []; const reported = new Set(); // B249: never-started items flagged once
  for (const x of seed || []) { status.set(x.id, x.status); if (x.status === 'now') been.add(x.id); }
  if (seed) order = seed.map((x) => x.id);
  for (const id of visited) been.add(id); // items that were on before a restart (the live room's history)
  // repeat-ask
  const turns = []; // [{ at, seq, ts, text }]
  // steer-parked
  let steer = null; // { at, seq, ts, text, acts, by }
  let lastAsk = null; // the human's latest turn (floor-unused quotes it)
  // B291: each agent's latest tour line (a CLIP of its own that started while its walkthrough ran), and when it was last
  // handed the floor: tour lines after the hand, or after the question it quotes, used the floor
  const tourLine = new Map(); const handed = new Map(); let askedAt = -Infinity;
  // agent-idle (B254): the director's open goals, each agent's open tasks, and since when it has had none
  const roster = () => (typeof agents === 'function' ? agents() : agents).filter((id) => id && id !== director && id !== host && id !== human);
  const goals = new Map(); // id -> opened at
  const open = new Map(); // agent -> Set of its open task ids
  const free = new Map(); // agent -> since when it has had no open task (its last task's end, or first seen)
  const idleFlagged = new Set();
  const OPEN_TASK = new Set(['queued', 'accepted', 'working']);

  function push(e) {
    const out = [];
    if (!e?.tag || e.tag === 'FLAG') return out;
    const at = ms(e.ts); const d = e.data || {};
    const add = (h) => { if (h) out.push(h); };

    // ---- false-barge and chime-barge: the human's barge
    // B210 (17 Dec, Test 3, 08:56:49): the human really spoke ("Now do it.") 0.6 s after a director chat line and it was flagged.
    // A chime barge is flagged only once its turn is known to have had no words: an empty transcript, or no transcript
    // BARGE_EMPTY_MS after the speech stopped. Any words from him in that turn (a transcript or a partial) clear it.
    for (const h of chimesDue(at)) add(h);
    if (e.tag === 'BARGE' && e.src === human) {
      barge = { at, seq: e.seq, ts: e.ts, item: null, cleared: false };
      const near = chats.filter((c) => at - c.at >= 0 && at - c.at <= CHIME_MS);
      if (near.length) chimes.push({ at, seq: e.seq, ts: e.ts, item: null, c: near.at(-1), stopped: null });
    }
    if (e.tag === 'VAD' && e.src === human && barge && !barge.item && /started/.test(e.text || '') && Math.abs(at - barge.at) <= 200) barge.item = d.item_id || null;
    if (chimes.length && e.src === human) {
      const item = d.item_id || null;
      if (e.tag === 'VAD' && /started/.test(e.text || '')) { const x = chimes.findLast((c) => !c.item && Math.abs(at - c.at) <= 200); if (x) x.item = item; }
      else {
        const x = chimeOf(item);
        if (!x) { /* not a chime turn */ } else if (e.tag === 'VAD' && /stopped/.test(e.text || '')) { if (!x.stopped) x.stopped = at; }
        else if ((e.tag === 'STT' || e.tag === 'PARTIAL') && hasWords(d.text ?? e.text)) chimes.splice(chimes.indexOf(x), 1); // words: he really spoke
        else if (e.tag === 'RT' && (d.empty_transcript || (d.verdict === 'drop' && /no words/.test(d.why || e.text || '')))) add(chimeHit(x, 'the turn transcribed as nothing'));
      }
    }
    if (e.tag === 'BARGE' && e.src === host && barge && /audio cleared/.test(e.text || '') && at - barge.at >= 0 && at - barge.at <= BARGE_CLEAR_MS) barge.cleared = true;
    if (e.tag === 'RT' && e.src === human && barge && (d.empty_transcript || (d.verdict === 'drop' && /no words/.test(d.why || e.text || '')))) {
      const sameItem = !barge.item || !d.item_id || barge.item === d.item_id;
      if (barge.cleared && sameItem && at - barge.at <= BARGE_EMPTY_MS) {
        add(hit('false-barge', { seq: barge.seq, ts: barge.ts }, `false barge at ${clock(barge.ts)}: a sound with no words cleared ${nm(host)}'s audio (the turn transcribed as nothing)`, { item_id: barge.item, empty_seq: e.seq }));
        barge = null;
      }
    }
    if (barge && at - barge.at > BARGE_EMPTY_MS) barge = null;

    // ---- chats that chime
    if (e.tag === 'CHAT' && e.src !== human && e.src !== 'system') { chats.push({ at, src: e.src, seq: e.seq }); while (chats.length && at - chats[0].at > CHIME_MS * 4) chats.shift(); }

    // ---- the human's turns: dropped-ask, repeat-ask
    if (e.tag === 'RT' && e.src === human && d.turn_end) { // a turn taken: its reply's tools follow (its own, not the last ask's)
      early = [];
      if (ask && d.item_id && ask.item && d.item_id !== ask.item) ask.sealed = true;
    }
    if (e.tag === 'STT' && e.src === human && !d.unsure) {
      const text = typeof d.text === 'string' ? d.text : e.text;
      const asks = asksOfTurn(text);
      ask = { at, seq: e.seq, ts: e.ts, item: d.item_id || null, text, asks, tools: early.map((x) => x.tool), effects: early.reduce((n, x) => n + x.effects, 0), done: false };
      early = [];
      for (const p of turns) {
        if (at - p.at > REPEAT_MS) continue;
        const same = sameAsk(p.text, text, { names });
        if (same) { add(hit('repeat-ask', e, `repeated ask at ${clock(e.ts)}: "${same.verb} ${same.obj.join(' ')}" again, ${Math.round((at - p.at) / 1000)} s after ${clock(p.ts)}: ${quote(text)}`, { first_seq: p.seq, verb: same.verb, obj: same.obj })); break; }
      }
      turns.push({ at, seq: e.seq, ts: e.ts, text: afterCorrection(text) }); // (S25 B336: what he took back is not asked again)
      lastAsk = { text, at };
      while (turns.length && at - turns[0].at > REPEAT_MS) turns.shift();
    }
    if (e.tag === 'TOOL' && e.src === host) {
      const tool = d.tool || d.action || String(e.text || '').split(' ')[0]; const effects = toolEffects(d.tool, d.args);
      if (ask && !ask.done && !ask.sealed && at - ask.at <= ASK_WINDOW_MS) { ask.tools.push(tool); ask.effects += effects; } else early.push({ tool, effects });
    }
    if (e.tag === 'RT' && e.src === host && d.quiet === 'view' && ask && !ask.done && (!d.item_id || !ask.item || d.item_id === ask.item) && at - ask.at <= ASK_WINDOW_MS) {
      ask.done = true;
      if (ask.asks.length >= 2 && ask.effects < ask.asks.length) {
        add(hit('dropped-ask', { seq: ask.seq, ts: ask.ts }, `dropped ask part at ${clock(ask.ts)}: ${ask.asks.length} asks (${ask.asks.join(', ')}), ${ask.tools.length} tool call${ask.tools.length === 1 ? '' : 's'} (${ask.tools.join(', ') || 'none'}), then B143 ended the turn: ${quote(ask.text)}`, { asks: ask.asks, tools: ask.tools, b143_seq: e.seq }));
      }
    }

    // ---- floor-unused
    if (e.tag === 'FLOOR' && d.kind === 'granted' && d.to) handed.set(d.to, at);
    if (e.tag === 'CLIP' && d.status === 'started' && touring.has(e.src)) tourLine.set(e.src, at);
    // B291 (17 Dec, Test 9, 20:37:17): Conn handed Alpha the floor for "All right, let's restart from here." after Alpha had
    // replayed slide 16 and played its tour to the end: its walkthrough steps answered it, so the floor was used
    // (review P3: his latest ask, spoken or in the chat: a tour line before a new chat question answers nothing of it)
    if (e.tag === 'CHAT' && (e.src === human || d.msg?.who === human) && (d.msg?.text || e.text)) askedAt = at;
    const toured = (who) => {
      const asked = Math.max(lastAsk?.at ?? -Infinity, askedAt);
      return tourLine.has(who) && tourLine.get(who) >= Math.min(handed.get(who) ?? Infinity, asked === -Infinity ? Infinity : asked);
    };
    if (e.tag === 'FLOOR' && d.kind === 'released' && /did not start speaking|not used within/.test(d.why || e.text || '') && !toured(d.from || e.src)) {
      const who = d.from || e.src;
      add(hit('floor-unused', e, `floor came back unused at ${clock(e.ts)}: ${nm(who)} was handed it and ${/not used/.test(d.why || e.text) ? 'did not use it' : 'never started speaking'}${lastAsk ? `; the question: ${quote(lastAsk.text)}` : ''}`, { who, why: d.why || null }));
    }

    // ---- steer-parked
    if (e.tag === 'STEER' && e.src !== 'system' && !d.auto && (d.respond || 'no') === 'no') {
      const acts = actionSteer(d.text ?? String(e.text || '').replace(/^\[\w+\]\s*/, ''));
      steer = acts.length ? { at, seq: e.seq, ts: e.ts, text: d.text ?? e.text, acts, by: e.src } : null;
    }
    if (e.tag === 'RT' && d.steer && !d.whisper && steer && at - steer.at <= 5_000) {
      if (d.how !== 'preempted') add(hit('steer-parked', { seq: steer.seq, ts: steer.ts }, `steer parked at ${clock(steer.ts)}: ${nm(steer.by)}'s steer asks for an action (${steer.acts.join(', ')}) but went in as silent context (respond no, ${d.how}): ${quote(steer.text)}`, { acts: steer.acts, how: d.how }));
      steer = null;
    }

    // ---- agent-idle (B254)
    if (e.tag === 'GOAL' && d.goal?.id) { if (d.goal.status === 'open') { if (!goals.has(d.goal.id)) goals.set(d.goal.id, at); } else goals.delete(d.goal.id); }
    if (e.tag === 'TASK' && d.task?.id && d.task.to) {
      const t = d.task; const set = open.get(t.to) || new Set();
      if (OPEN_TASK.has(t.status)) { set.add(t.id); idleFlagged.delete(t.to); } else if (set.delete(t.id) && !set.size) free.set(t.to, at);
      open.set(t.to, set);
    }

    // ---- floor-held
    if (e.tag === 'FLOOR') {
      const holder = d.state && 'holder' in d.state ? d.state.holder : d.kind === 'granted' ? d.to : d.kind === 'released' ? null : floor?.who ?? null;
      if (!holder) floor = null;
      else if (!floor || floor.who !== holder || d.kind === 'granted') floor = floor?.who === holder && d.kind === 'granted' ? { ...floor, flagged: false } : { who: holder, since: at, lineEnd: null, playing: false, flagged: false };
    }
    if (e.tag === 'WALK' && d.status) { if (['done', 'stopped', 'ended', 'failed'].includes(d.status)) touring.delete(e.src); else touring.set(e.src, d.status); }
    if (e.tag === 'CLIP' && floor && e.src === floor.who) {
      if (d.status === 'started') { floor.playing = true; floor.lineEnd = null; floor.flagged = false; }
      else if (d.status === 'played' || d.status === 'cut' || d.status === 'dropped') { floor.playing = false; floor.lineEnd = at; }
    }

    // ---- agenda-early
    if (e.tag === 'AGENDA' && Array.isArray(d.items)) {
      const it = d.item;
      const before = it ? status.get(it.id) : undefined;
      if (it && it.status === 'done' && before !== 'done') {
        const list = d.items;
        const idx = list.findIndex((x) => x.id === it.id);
        // B249 (17 Dec, Test 5: 6 hits, 4 of them noise): a close by the human or the director is deliberate (the end-of-call
        // sweep of items the room never set to now), and an item that never started is reported once, not at every later
        // close. The keeper's and the host's closes are the ones that can run ahead of the room.
        const auto = (e.src === 'system' && d.via === 'keeper') || e.src === host;
        const skipped = auto ? list.slice(0, Math.max(0, idx)).filter((x) => !been.has(x.id) && x.status !== 'done' && x.status !== 'parked' && x.status !== 'now' && !reported.has(x.id)) : [];
        const never = auto && !been.has(it.id) && before !== 'now';
        for (const x of skipped) reported.add(x.id);
        if (never || skipped.length) {
          const why = never ? 'it was never the item on now' : `${skipped.map((x) => `${x.id}. ${x.title || x.text}`).join(', ')} never started`;
          add(hit('agenda-early', e, `early agenda close at ${clock(e.ts)}: ${nm(e.src === 'system' && d.via === 'keeper' ? 'the agenda keeper' : e.src)} closed ${it.id}. ${it.title || it.text}, but ${why}`, { item: it.id, via: d.via || null, never, skipped: skipped.map((x) => x.id) }));
        }
      }
      order = d.items.map((x) => x.id);
      for (const x of d.items) { status.set(x.id, x.status); if (x.status === 'now') been.add(x.id); }
    }
    return out;
  }

  function tick(now) {
    const out = [];
    out.push(...chimesDue(now));
    if (goals.size) {
      const since = Math.min(...goals.values());
      for (const id of roster()) {
        if (open.get(id)?.size || idleFlagged.has(id)) continue;
        const from = Math.max(since, free.get(id) ?? since);
        if (now - from < idleMs) continue;
        idleFlagged.add(id);
        out.push(hit('agent-idle', { seq: null, ts: new Date(now).toISOString() }, `agent idle at ${clock(now)}: ${nm(id)} has had no task for ${Math.round((now - from) / 1000)} s while the goal is open: hand it a slice (an industry, an angle, a file), a review of another agent's work, or a vote`, { who: id, idle_ms: now - from, goals: [...goals.keys()] }));
      }
    }
    if (floor && floor.lineEnd && !floor.playing && !floor.flagged && !touring.has(floor.who) && now - floor.lineEnd >= FLOOR_HELD_MS) {
      floor.flagged = true;
      const t = floor.lineEnd + FLOOR_HELD_MS;
      out.push(hit('floor-held', { seq: null, ts: new Date(t).toISOString() }, `floor held at ${clock(t)}: ${nm(floor.who)} still holds the floor ${Math.round((now - floor.lineEnd) / 1000)} s after its line ended at ${clock(floor.lineEnd)}`, { who: floor.who, line_end: new Date(floor.lineEnd).toISOString() }));
    }
    return out;
  }

  return { push, tick, hits: () => hits.slice(), get order() { return order; } };
}

/** Every hit in a list of events, in order (the offline run). */
// (review: the time a hold is judged at is what the log saw, never invented: a floor still held when the log ends counts
// only up to its last event, or up to `until` (ms) when the caller knows the time, a live room's now)
export function diagnose(events, { until = null, ...opts } = {}) {
  const det = createDetector(opts);
  const out = [];
  let last = null;
  for (const e of events) {
    const at = ms(e?.ts);
    if (Number.isFinite(at)) { out.push(...det.tick(at)); last = at; }
    out.push(...det.push(e));
  }
  const end = Number.isFinite(until) ? until : last;
  if (end !== null) out.push(...det.tick(end));
  return out;
}

/** One printed line per hit. */
export const hitLine = (h) => `${h.ts ? clock(h.ts) : '--:--:--'} ${h.code.padEnd(12)} ${h.text}${h.bug ? ` (${h.bug})` : ''}`;

/** The detector's options from a room's config (participants: ids, names, aliases). */
export function optsFromConfig(config = {}) {
  const ps = Array.isArray(config.participants) ? config.participants : [];
  const human = ps.find((p) => p.kind === 'human')?.id || 'human';
  const voices = ps.filter((p) => p.kind === 'voice');
  const host = (voices.find((p) => p.role === 'host' || p.host) || voices[0])?.id || 'voice';
  const names = ps.flatMap((p) => [p.name, p.id, ...(Array.isArray(p.aliases) ? p.aliases : [])]).filter(Boolean);
  const nameOf = (id) => ps.find((p) => p.id === id)?.name || id;
  const director = ps.find((p) => p.kind === 'agent' && p.mode === 'director')?.id || 'director';
  const agents = ps.filter((p) => p.kind === 'agent' && p.mode !== 'director' && !p.paused).map((p) => p.id); // B254: who can take a slice
  return { human, host, names, nameOf, director, agents };
}

/* ------------------------------------------------------------------ live: one FLAG line per hit */

export const DIAGNOSE_TICK_MS = 2_000;

/** Run the detectors on every event the room emits; each hit is one FLAG event (src "system", data.diagnose = its code),
 *  which `conn-live watch --quiet` passes to the director. Off with config `diagnose: { live: false }`. */
export function startDiagnose(ctx, { tickMs = DIAGNOSE_TICK_MS } = {}) {
  if (ctx.config?.diagnose?.live === false) return { stop() {}, detector: null };
  const opts = optsFromConfig(ctx.config);
  let seed = null; try { seed = ctx.agenda?.list?.().map((x) => ({ id: x.id, status: x.status, title: x.title, text: x.text })) || null; } catch { /* no agenda */ }
  // (review: after a restart, the items that were on before it, from the room's event history: no historical flag)
  const visited = (ctx.bus?.recent || []).filter((e) => e.tag === 'AGENDA').flatMap((e) => (e.data?.items || []).filter((x) => x.status === 'now').map((x) => x.id));
  // (B254: the roster as it is now, so an agent added or removed during the call counts as such)
  const det = createDetector({ ...opts, nameOf: (id) => ctx.nameOf?.(id) || opts.nameOf(id), seed, visited, agents: () => optsFromConfig(ctx.config).agents, idleMs: ctx.idleMs ?? IDLE_MS });
  const flag = (h) => {
    try { ctx.bus.emit('system', 'FLAG', `diagnose ${h.code}: ${h.text}${h.bug ? ` (${h.bug})` : ''}`, { data: { diagnose: h.code, bug: h.bug, at: h.ts, seq: h.seq, ...h.data } }); } catch { /* a closed bus */ }
  };
  // (a hit is logged after the event that found it, never inside its emit)
  ctx.bus.onEmit((e) => { if (e?.tag === 'FLAG') return; const found = det.push(e); if (found.length) setImmediate(() => found.forEach(flag)); });
  const timer = setInterval(() => { for (const h of det.tick(Date.now())) flag(h); }, tickMs);
  timer.unref?.();
  return { stop() { clearInterval(timer); }, detector: det };
}

/* ------------------------------------------------------------------ offline: a session folder (scripts/diagnose.mjs, conn-live diagnose) */

/** The events of a session folder (torn lines skipped). */
export function readEvents(dir) {
  return fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}
/** The room's config (participants), when the folder has one: the raw JSON is enough here. */
export function readConfig(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')); } catch { return {}; }
}
/** Diagnose a session folder: { hits, counts }. */
export function diagnoseDir(dir, { codes = null } = {}) {
  const hits = diagnose(readEvents(dir), optsFromConfig(readConfig(dir))).filter((h) => !codes || codes.includes(h.code));
  const counts = Object.fromEntries(Object.keys(CODES).map((c) => [c, hits.filter((h) => h.code === c).length]));
  return { hits, counts };
}
/** The CLI: <session-dir> [--json] [--code a,b]. Returns the exit code. */
export function main(argv = process.argv.slice(2), out = process.stdout) {
  const ci = argv.indexOf('--code');
  const codes = ci >= 0 && argv[ci + 1] ? argv[ci + 1].split(',') : null;
  const dir = argv.find((a, i) => !a.startsWith('--') && !(ci >= 0 && i === ci + 1));
  if (!dir) { out.write('usage: node scripts/diagnose.mjs <session-dir> [--json] [--code false-barge,dropped-ask]\n'); return 2; }
  const abs = path.resolve(dir);
  if (!fs.existsSync(path.join(abs, 'events.jsonl'))) { out.write(`no events.jsonl in ${abs}\n`); return 2; }
  const { hits, counts } = diagnoseDir(abs, { codes });
  if (argv.includes('--json')) { out.write(`${JSON.stringify({ dir: abs, counts, hits }, null, 2)}\n`); return 0; }
  if (!hits.length) out.write('no known failure shapes found\n');
  for (const h of hits) out.write(`${hitLine(h)}\n`);
  const sum = Object.entries(counts).filter(([, n]) => n).map(([c, n]) => `${c} ${n}`).join(', ');
  if (hits.length) out.write(`${hits.length} hit${hits.length === 1 ? '' : 's'}: ${sum}\n`);
  return 0;
}

// B273 (17 Dec, Test 7): room modes. The human, 18:15:01: "when we are recording something we should not be asking for the
// agent panel ... when we're working together the agent panel is very interesting"; 18:16:00, the mode "can change
// through time during the session".
//
// B286 (17 Dec, Test 8, 20:18:47 to 20:19:54): the director set "working" because Codex was cast, though the human said they
// were introducing the deck to colleagues; the seam after slide 8 fired, Codex cut in, the human stopped the take ("with
// the presentation there is no panel, no blind votes"). The model, after it: two dials, each switchable at any time.
//
// 1. The floor policy (who may speak without being asked):
//    - presentation: the presenter alone; everyone else is quiet. The human may cut in, ask things and pull another agent in:
//      that agent answers, then the presenter goes on. No panel, no votes. Rooms where an agent presents start here.
//    - panel: a presentation with active participation: agents bring prepared, vote-picked points at the seams
//      (server/panel.mjs: a pre-read before each seam, a blind vote, the one or two winners speak).
//    - working: an open, collaborative session: agents contribute when useful. No panel seams.
// 2. Recording, on or off, independent of the floor. On: nothing interrupts the presenter: no agents, no Conn, no room
//    nudges ("Shall I continue?"). Only the human stops or redirects it; agents' points wait for the end.
//
// The dials start from config.json (`floor`, `recording`); with no `floor` the room's purpose decides (its brief or agenda
// says an agent presents: presentation; else working). The old single `mode` is still read and set: "working" is floor
// panel, recording off; "recording" is floor presentation, recording on. room.mode switches either dial: the human (the
// top bar), the director or Conn. They live in state.json (a restart keeps them), are pushed to the app ('room-mode')
// and named in the feed (MODE). His words switch them too, on his turn (roomOnWords): "I'm recording" turns recording
// on; "no panel", "this is a presentation" set the floor to presentation; and Conn is told to do the same.
import { member, host } from './config.mjs';
import { tellHost, tryGrant } from './floor.mjs';

export const ROOM_MODES = Object.freeze(['working', 'recording']); // the old single mode, still accepted
export const FLOORS = Object.freeze(['presentation', 'panel', 'working']);
const LEGACY = Object.freeze({ working: { floor: 'panel', recording: false }, recording: { floor: 'presentation', recording: true } });

/** The floor policy now: room.mode's, else config.json's (`floor`, else its old `mode`), else the room's purpose, else working */
export function floorOf(ctx) {
  const st = ctx.state || {}; const c = ctx.config || {};
  if (FLOORS.includes(st.floor)) return st.floor;
  if (ROOM_MODES.includes(st.mode)) return LEGACY[st.mode].floor; // (a state.json from before the dials)
  if (FLOORS.includes(c.floor)) return c.floor;
  if (ROOM_MODES.includes(c.mode)) return LEGACY[c.mode].floor;
  return FLOORS.includes(ctx.purposeFloor) ? ctx.purposeFloor : 'working';
}
/** Recording now: room.mode's, else config.json's (`recording`, else its old `mode`), else off */
export function recordingOn(ctx) {
  const st = ctx.state || {}; const c = ctx.config || {};
  if (typeof st.recording === 'boolean') return st.recording;
  if (ROOM_MODES.includes(st.mode)) return LEGACY[st.mode].recording;
  if (typeof c.recording === 'boolean') return c.recording;
  if (ROOM_MODES.includes(c.mode)) return LEGACY[c.mode].recording;
  return false;
}
/** The old single mode, for what still reads it: "recording" when the presenter is alone (a presentation, or recording on) */
export const modeOf = (ctx) => (recordingOn(ctx) || floorOf(ctx) === 'presentation' ? 'recording' : 'working');
export const recording = (ctx) => recordingOn(ctx);
/** The panel runs only on floor panel, and never while recording */
export const panelOn = (ctx) => floorOf(ctx) === 'panel' && !recordingOn(ctx);
/** The presenter alone: every other agent's line waits for the end unless the human asked it (floor presentation, or recording) */
export const presenterAlone = (ctx) => recordingOn(ctx) || floorOf(ctx) === 'presentation';
/** Why the panel is off now, in words */
export const panelOffWhy = (ctx) => (recordingOn(ctx) ? 'the room is recording' : floorOf(ctx) === 'presentation' ? 'the room is a presentation (no panel)' : floorOf(ctx) === 'working' ? 'the room is a working session (no panel)' : 'no panel');

// B286: a brief or an agenda that says an agent presents ("Alpha presents", "the presentation", "a demo", "walks Sam
// through"). The brief's own "Mode:" line is the director's note, not the purpose: left out.
// (S20 review P2: an affirmative presentation, never an incidental "present" or a "not a presentation")
const PRESENTS = /\b(?:presents|demos (?:its|the|a|their|our)|presenting (?:its|the|a|an|their|our|his|her|this)|present (?:its|the|their|our|his|her|this|a|an) (?:\w+ )?(?:deck|slides|work|demo|walkthrough|tour|findings|results|plan|design|prototype|case|proposal)|(?:a|the|this|its|their|our) (?:presentation|demo|walkthrough|keynote)|walks? (?:\w+ ){0,2}through)\b/i;
const PRESENTS_NOT = /\b(?:not|no|never|isn'?t|without)\s+(?:\w+\s+){0,2}(?:a |the )?(?:presentation|demo|walkthrough|keynote|present\w*)\b/i;
/** B286: the floor a room starts on when config.json sets none: presentation when its brief or agenda says an agent
 *  presents, else null (working) */
export function purposeFloor(brief = '', agenda = '') {
  const text = [brief, agenda].map((t) => String(t || '').split('\n').filter((l) => !/^\s*(?:[-*]\s*)?(?:mode|floor)\s*:/i.test(l)).join('\n')).join('\n');
  return text.split(/(?<=[.!?;\n])\s*/).some((x) => PRESENTS.test(x) && !PRESENTS_NOT.test(x)) ? 'presentation' : null;
}
/** S20 review (P2): the room's purpose changed (its agenda): a floor that changes with it is pushed and acted on, as a switch */
export function setPurposeFloor(ctx, floor) {
  const before = modeState(ctx);
  ctx.purposeFloor = floor;
  const after = modeState(ctx);
  if (before.floor === after.floor && before.recording === after.recording) return false;
  ctx.bus.emit('system', 'MODE', `the room's purpose changed: the floor is ${after.floor} (from its brief and agenda; no floor was set)`, { data: { floor: after.floor, recording: after.recording, was_floor: before.floor, purpose: true } });
  ctx.bus.push('room-mode', { ...after, was: before.mode });
  ctx.memory?.refresh?.('mode');
  if (!panelOn(ctx)) ctx.panel?.retireAll?.(panelOffWhy(ctx));
  if (!presenterAlone(ctx)) setImmediate(() => tryGrant(ctx));
  return true;
}
/** What the app and the status show */
export const modeState = (ctx) => ({ mode: modeOf(ctx), floor: floorOf(ctx), recording: recordingOn(ctx), by: ctx.state?.mode_by || null, since: ctx.state?.mode_since || null });
/** "Presentation · Rec", as the top bar says it */
export const describeRoom = ({ floor, recording: rec }) => `${floor[0].toUpperCase()}${floor.slice(1)}${rec ? ' · Rec' : ''}`;
const FLOOR_SAYS = {
  presentation: 'the presenter alone; the others speak only when the human asks them, then the presenter goes on; no panel, no votes',
  panel: 'a presentation with the panel: pre-reads before each seam, a blind vote, the winners speak',
  working: 'an open session: agents contribute when useful',
};

const FLOOR_SHORT = { presentation: 'the presenter alone', panel: 'agents\' points at the pauses', working: 'an open session' };
// S23 review P3 (room-mode.mjs:94): "panel floor (agents' points at the pauses), recording (nothing interrupts the
// presenter)" promised points the server silences while recording. As the clock pop-up says it (app room-mode.ts:
// "Recording: the agents wait until it stops"), a floor that lets agents in says they wait while recording.
const dialsText = ({ floor, recording: rec }) => `${floor} floor (${rec && floor !== 'presentation' ? 'the agents wait until recording stops' : FLOOR_SHORT[floor]}), ${rec ? 'recording (nothing interrupts the presenter)' : 'not recording'}`;
/** S23 B306: the room's status in the host's "Right now": the two dials, byte-stable until one changes (the time is the
 *  meeting's own line) */
export const ROOM_LINE = '- The room: ';
export const roomLine = (ctx) => `${ROOM_LINE}${dialsText(modeState(ctx))}. The clock pop-up shows it (set_ui clock).`;
/** S23 B306: the room's status now, in words (the dials and the clock), for an answer when the human asks */
export const statusLine = (ctx) => `${dialsText(modeState(ctx))}; ${ctx.meeting?.status?.().line || 'no time budget'}`;

/** room.mode { floor?, recording?, mode? }: switch either dial (mode: the old single value). -> { ok, floor, recording,
 *  mode, changed, was } */
export function setRoom(ctx, { floor, recording: rec, mode } = {}, by, { reason = null } = {}) {
  if (mode !== undefined && mode !== null && !ROOM_MODES.includes(mode)) throw Object.assign(new Error(`mode must be one of ${ROOM_MODES.join(', ')}`), { status: 400 });
  if (floor !== undefined && floor !== null && !FLOORS.includes(floor)) throw Object.assign(new Error(`floor must be one of ${FLOORS.join(', ')}`), { status: 400 });
  if (rec !== undefined && rec !== null && typeof rec !== 'boolean') throw Object.assign(new Error('recording must be true or false'), { status: 400 });
  const old = { floor: floorOf(ctx), recording: recordingOn(ctx), mode: modeOf(ctx) };
  const next = { floor: floor ?? (mode ? LEGACY[mode].floor : old.floor), recording: rec ?? (mode ? LEGACY[mode].recording : old.recording) };
  if (!mode && floor == null && rec == null) throw Object.assign(new Error('room.mode: floor (presentation, panel, working), recording (true or false), or mode'), { status: 400 });
  const was = old.mode;
  if (next.floor === old.floor && next.recording === old.recording) {
    // (S20 review P2: an explicit choice is kept even when it changes nothing now: a later agenda edit never overrides it)
    const keep = {};
    if ((floor != null || mode) && ctx.state.floor !== next.floor) keep.floor = next.floor;
    if ((rec != null || mode) && ctx.state.recording !== next.recording) keep.recording = next.recording;
    if (Object.keys(keep).length) { Object.assign(ctx.state, keep, { mode: was, mode_by: by || null }); ctx.saveState?.(); }
    return { ok: true, ...next, mode: was, changed: false, was };
  }
  const nowMode = next.recording || next.floor === 'presentation' ? 'recording' : 'working';
  Object.assign(ctx.state, { floor: next.floor, recording: next.recording, mode: nowMode, mode_by: by || null, mode_since: new Date(ctx.now ? ctx.now() : Date.now()).toISOString() });
  ctx.saveState?.();
  const who = ctx.nameOf?.(by) || by || 'the room';
  const human = ctx.names?.human || 'the human';
  const label = mode && floor == null && rec == null ? mode : describeRoom(next);
  const parts = [];
  if (next.floor !== old.floor) parts.push(`floor ${next.floor}: ${FLOOR_SAYS[next.floor]}`);
  if (next.recording !== old.recording) parts.push(next.recording ? 'recording on: nothing interrupts the presenter, no agents, no host, no nudges; only the human stops or redirects it' : 'recording off');
  ctx.bus.emit(by || 'system', 'MODE', `${who} set the room to ${label}${reason ? ` (${reason})` : ''}: ${parts.join('; ')}`, { data: { mode: nowMode, floor: next.floor, recording: next.recording, was, was_floor: old.floor, was_recording: old.recording, by: by || null, reason } });
  ctx.bus.push('room-mode', { ...modeState(ctx), was });
  ctx.memory?.refresh?.('mode'); // S23 B306: the host's "Right now" carries the dials
  // the host knows (one fact, never a line to say)
  try {
    tellHost(ctx, next.recording
      ? `[MODE ${describeRoom(next)}] ${who} turned recording on: nothing interrupts the presenter. Say nothing during the presentation unless ${human} speaks to you by name.`
      : next.floor === 'presentation'
        ? `[MODE ${describeRoom(next)}] ${who} set the floor to presentation: the presenter speaks alone, no panel. Stay silent unless ${human} speaks to you by name.`
        : `[MODE ${describeRoom(next)}] ${who} set the floor to ${next.floor}: ${FLOOR_SAYS[next.floor]}.`, 'no');
  } catch { /* a full inject queue: the dials still hold */ }
  // the panel stops on the spot when it is off now; lines held for the presenter are free to go when it is not alone
  if (!panelOn(ctx)) ctx.panel?.retireAll?.(panelOffWhy(ctx));
  if (!presenterAlone(ctx)) setImmediate(() => tryGrant(ctx));
  return { ok: true, ...next, mode: nowMode, changed: true, was };
}
/** The old single switch: "working" (floor panel, recording off) or "recording" (presentation, recording on). -> { ok, mode, changed, was } */
export function setMode(ctx, mode, by, opts = {}) {
  if (!ROOM_MODES.includes(mode)) throw Object.assign(new Error(`mode must be one of ${ROOM_MODES.join(', ')}`), { status: 400 });
  const r = setRoom(ctx, { mode }, by, opts);
  return { ok: true, mode: r.mode, floor: r.floor, recording: r.recording, changed: r.changed, was: r.was };
}

// B286 (Test 8): the human's words for the dials. 20:14:29 "I'm gonna introduce the presentation to my colleagues"; 20:18:52 "Hey
// guys, no panel please. This is a presentation. Keep going."; 20:19:24 "with the presentation, there is no panel, there
// is no blind votes". Never a question ("is this a presentation?") or a no ("this is not a presentation").
const PRESENTATION_ASK = [
  /\bno (?:more )?(?:panel|panels|blind votes?|votes?)\b/i,
  /\b(?:this|it)(?:'s| is| will be)? (?:a|the|just a|only a|only the) (?:presentation|demo)\b/i,
  /\b(?:i'?m|i am|we'?re|we are|i'?ll be|we'?ll be|gonna be) (?:presenting|demoing)\b/i,
  /\b(?:present(?:ing)?|show(?:ing)?|introduc(?:e|ing)) (?:\w+ ){0,4}(?:to|for) (?:my |our |the )?(?:colleagues|team|teammates|board|investors|clients?|others|everyone)\b/i,
  /\b(?:introduce|introducing) the (?:presentation|deck|demo)\b/i,
  /\b(?:presentation mode|present(?:ing)? alone)\b/i,
];
const RECORD_ASK = [
  /\b(?:i'?m|i am|we'?re|we are|i'?ll be|we'?ll be|gonna be|going to be|i'?m going to be) recording\b/i,
  /\b(?:record(?:ing)? (?:this|it|the (?:presentation|deck|demo|walkthrough|tour|session)))\b/i,
  /\b(?:recording mode|start(?:ing)? (?:the )?recording|recording is on|turn (?:the )?recording on|turn on (?:the )?recording|switch (?:the )?recording on|hit record)\b/i,
];
// (S20 review P2: "turn the recording off" is an off, checked first; never an on)
const RECORD_OFF = /\b(?:(?:turn|switch|shut|put)\s+(?:the\s+)?recording\s+off|(?:turn|switch|shut)\s+off\s+(?:the\s+)?recording|stop(?:ping)?\s+(?:the\s+)?recording|end\s+(?:the\s+)?recording|recording\s+off|no\s+(?:more\s+)?recording|(?:we'?re|we are|i'?m|i am)\s+(?:not|done|no longer)\s+recording|not\s+recording\s+(?:any ?more|now))\b/i;
const WORDS_NOT = /\b(?:not|isn'?t|no need|don'?t|do not|never|stop)\s+(?:\w+\s+){0,2}(?:a |the )?(?:presentation|record\w*|present\w*|demo\w*)\b|\?\s*$/i;
// S24 B322 (21 Dec, 13:09:08 "And now to paddle.", 13:16:09 "let's close the paddle then"): the recognizer wrote
// "panel" as "paddle". The floor's words are in every recognizer's vocabulary now (FLOOR_WORDS, realtime.mjs roomVocab),
// and where the room parses his words for the dials, a "paddle" is the panel (nobody asks a voice room for a paddle).
export const FLOOR_WORDS = Object.freeze(['panel', 'presentation', 'working', 'recording']);
export const PANEL_HEARD = /\bpaddles?\b/gi;
/** "now to paddle" -> "now to panel": the floor words as the recognizer mishears them, put back */
export const heardFloor = (text) => String(text || '').replace(PANEL_HEARD, (w) => (/s$/i.test(w) ? 'panels' : 'panel'));
const sentences = (text) => heardFloor(text).replace(/[‘’]/g, "'").split(/(?<=[.!?;])\s+/);
/** B286: his turn says it is a presentation ("no panel", "this is a presentation") -> true */
export const asksPresentation = (text) => sentences(text).some((s) => !WORDS_NOT.test(s) && PRESENTATION_ASK.some((re) => re.test(s)));
/** B286: his turn says recording should stop ("turn the recording off", "stop recording") -> true */
export const asksRecordingOff = (text) => sentences(text).some((s) => RECORD_OFF.test(s));
/** B286: his turn says he is recording ("I'm recording this", "we're recording") -> true */
export const asksRecordingOn = (text) => sentences(text).some((s) => !RECORD_OFF.test(s) && !WORDS_NOT.test(s) && RECORD_ASK.some((re) => re.test(s)));
/** Either dial: words about the room's mode, the room's to act on (never a task for the presenter) */
export const asksRecording = (text) => asksPresentation(text) || asksRecordingOn(text) || asksRecordingOff(text);
/** S20 review (P2): his turn without its words about the dials, clause by clause: "No panel please, make the price
 *  bigger." -> "make the price bigger." (a request in the same turn is still his) */
export const withoutRoomWords = (text) => String(text || '').split(/(?<=[.!?;,])\s+/).filter((c) => !asksRecording(c)).join(' ').replace(/^[\s,;]+/, '').trim();
// (S24 B322: "And now to paddle.", "move it to panel now": the floor named as where to go, at the end of a sentence)
const PANEL_TO = /\b(?:to|on) (?:the )?panel(?: floor| mode)?(?:,? (?:now|please|then))*\s*(?:[.!]|$)/im;
/** The voice's words for the dials -> { floor?, recording? }, or null */
export function roomFromWords(text) {
  const t = heardFloor(text);
  const out = {};
  if (asksRecordingOff(t)) out.recording = false;
  else if (asksRecordingOn(t)) out.recording = true;
  if (asksPresentation(t)) out.floor = 'presentation';
  else if (/\b(?:working session|work(?:ing)? together|collaborat\w*)\b/i.test(t)) out.floor = 'working';
  else if (PANEL_IN.test(t) || PANEL_TO.test(t)) out.floor = 'panel';
  return Object.keys(out).length ? out : null;
}
/** The old single mode from words -> "recording", "working" or null */
export function modeFromWords(text) {
  text = heardFloor(text);
  const r = roomFromWords(text);
  if (r?.recording || r?.floor === 'presentation' || /\b(?:record(?:ing)?|presentation mode|present(?:ing)? alone)\b/i.test(String(text || ''))) return 'recording';
  if (r?.floor || /\b(?:work(?:ing)?|panel|together|collaborat\w*)\b/i.test(String(text || ''))) return 'working';
  return null;
}
/** B286: his own turn sets the dials it names (recording on; the floor to presentation), at once. -> changed */
// S24 review 20 (room-mode.mjs:194-220): "And now to paddle." parsed as the panel floor in roomFromWords, but his own turn
// (this path) never set it. His words go through the same normaliser (heardFloor), and an affirmative move to the panel
// floor ("now to panel", "let the panel in"; never a question or a no) sets it as a presentation does.
const PANEL_IN = /\b(?:let the panel in|panel on|with the panel|panel session)\b/i;
// (his own words are read stricter than the host's: "add this to the panel." or "put the chart on the panel" is no floor)
const PANEL_END = String.raw`(?:\s+(?:mode|floor|session))?(?:,?\s+(?:now|please|then))*\s*(?:[.!]|$)`;
const PANEL_SWITCH = new RegExp(String.raw`\b(?:move|switch|go|change|set|put|turn|get)\b(?:\s+(?:it|us|this|things|everything|the (?:room|floor|mode)|over|now|back|please))*\s+(?:to|into|onto|on)\s+(?:the\s+)?panel${PANEL_END}|^(?:\s*(?:and|okay|ok|so|now|then|right|back|con|conn)\b[\s,]*)*(?:back\s+)?to\s+(?:the\s+)?panel${PANEL_END}|\blet the panel in\b|\bpanel floor\b`, 'i');
const NOT_PANEL = /\b(?:not|no|don'?t|do not|never|isn'?t)\b/i;
/** S24 review 20: his turn moves the floor to the panel, affirmatively ("And now to paddle.", "move it to panel now") */
export const asksPanelFloor = (text) => sentences(text).some((s) => !/\?\s*$/.test(s.trim()) && !NOT_PANEL.test(s) && PANEL_SWITCH.test(s.trim()));
export function roomOnWords(ctx, text) {
  text = heardFloor(text);
  const want = {};
  if (asksRecordingOff(text)) { if (recordingOn(ctx)) want.recording = false; }
  else if (asksRecordingOn(text) && !recordingOn(ctx)) want.recording = true;
  if (asksPresentation(text) && floorOf(ctx) !== 'presentation') want.floor = 'presentation';
  else if (!asksPresentation(text) && asksPanelFloor(text) && floorOf(ctx) !== 'panel') want.floor = 'panel';
  if (!Object.keys(want).length) return false;
  try { return setRoom(ctx, want, ctx.humanId || 'human', { reason: `${ctx.names?.human || 'the human'} said so` }).changed; } catch { return false; }
}
export const recordOnWords = roomOnWords; // (the name the first cut of B286 used)

/** Who may switch it: the human, the director, the host voice (Conn), and (S23, 21 Dec test: "all the agents can ...
 *  open the actual dropdown, change the floor settings, and manage all of it, as agents need to be first-class
 *  citizens") every agent in the room. Not a second voice (review P2), not an unknown caller. */
export function maySetMode(ctx, by) {
  if (!by) return false;
  const p = member(ctx.config, by);
  return by === ctx.humanId || by === ctx.directorId || p?.kind === 'human' || p?.kind === 'agent' || (p?.kind === 'voice' && by === host(ctx.config)?.id);
}

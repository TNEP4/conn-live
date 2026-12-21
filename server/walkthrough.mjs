// The walkthrough player: a tour, a deck, a demo, played by the ROOM, not by the agent's next model turn.
//
// 9 Dec test, during Alpha's slide tour: "the Alpha agent is not really listening or acting in real time, there is
// quite a delay". Every slide change went speech, STT, the director, a message to Alpha's session, its next model
// turn, room.say, TTS: 30 to 60 s for "go back to slide five". Now the agent hands the whole tour over once (the room
// block's `steps`, or walkthrough.start from a live session) and the room plays it: every line is rendered to audio up
// front, each step shows its frame, waits for it to paint, plays its line and waits for the clip. The human's spoken
// controls (next, back, repeat, go to slide N, pause, continue, stop) are handled here with no model round trip; the
// stage has prev / pause / next buttons. A question goes to the agent as a task and the tour waits for it.
//
// The floor: a walkthrough holds the stick for its whole run (the host is gated, so it never answers "next"), and
// gives it back when it ends. The human naming the host takes the floor back, which pauses the tour.
import { nextAnswer, holdFloor, waitClip, finishFloor, forgetClips, callsHost, touchFloor, agentsNamed, canHoldFloor, toRoom, releaseFloor, permitVoice, asksSomething, isQuiet } from './floor.mjs';
import { recordingOn, asksRecording, withoutRoomWords } from './room-mode.mjs';
import { oneLine } from './bus.mjs';
import { stripTags } from './speech.mjs';
import { slideRef } from './deck.mjs';
import { frameOfDrive, fallbackUrl, describeSteps, checkSteps, WHEEL_MS } from './canvas.mjs';

export const PRESENTER_MS = 120_000; // B54: how long after a walkthrough "go back", "the latest ones" still mean its presenter
const DEICTIC = /\b(go back|the latest|the last ones?|those|these|that one|that again|the slides?|the deck|the frames?|the screens?)\b/i;
export const PAINT_MS = 1500; // a frame shown by its address paints before its line starts (skill/director/voiceover.md)
// B107: a step that drives the canvas ({ drive: [...steps], say }) speaks once the canvas answers that it is on screen,
// with no flat wait. The command's own timeout, and the room's timer about a second past it (server/canvas.mjs): then
// the step is shown by its address, as before, and the tour goes on.
export const TOUR_DRIVE_MS = 8000;
export const PANEL_HANDOFF = 'Over to the panel.'; // B273: the presenter's one line at a seam with winners
export const HELD_MS = 20_000; // the human typing on the canvas: the step waits this long at most for his words to be sent
// B136 (Marver 0.47.1): a canvas that sends `visibility` is waited on until it is in sight before a line is spoken over
// it, this long at most (then the line plays, as before); the first page's warm-up is awaited this long at most
export const VISIBLE_WAIT_MS = 15_000;
export const WARM_WAIT_MS = 4000;
export const OPS = ['next', 'back', 'repeat', 'goto', 'pause', 'resume', 'stop', 'device', 'pace'];
export const MAX_GAP_S = 30; // B147: the most a tour at pace auto waits after a step's line (gap_s)
const MOVES = new Set(['next', 'back', 'repeat', 'goto', 'resume', 'device']); // a control that puts a page on screen
const FORCED = new Set(['back', 'goto', 'device']); // sent again even when the tour put that page there itself
const READ_STEPS = new Set(['state', 'elements']); // reads go alone in their command (canvas.mjs checkSteps)
const HARD_HOLD = new Set(['pause', 'stop', 'back', 'goto', 'device', 'hand']); // B155: his own hold, kept after an answer
// B288 (17 Dec, Test 9, 20:28:52): slide 16's line was sent and never started (the app dropped it while Conn's voice
// was being renewed); the tour sat silent 23 s until the human said "You're stuck". A step's line that has not started this
// long after it was sent is sent again once (or rendered again, when its audio broke), with a feed line
export const STEP_START_MS = 3000;
// how long walkthrough.control waits for a move's own outcome: a command's timeout and the room's second, twice (the
// off-stage retry), his typing held up to HELD_MS, and the address's paint (review r1: past it, "still on its way")
export const LANDING_MS = 2 * (TOUR_DRIVE_MS + 1000) + 20_000 + PAINT_MS + 5000;
export const CANVAS_READY_MS = 12_000; // B148: how long step 1 waits for its canvas to say ready
export const PHONE_DEVICE = 'mobile'; // B160: the device a phone screen plays at when its step names none
export const UI_GRACE_MS = 3000; // B160: after an agent stops its own tour, how long a new tour of its own may take over the hidden UI
// B271 (17 Dec, Test 7, 18:04:04: "you were not in sync with the scroll, you were like one scroll late"): a scroll
// answers ok with no `settled` (Marver 0.48.1 settles only play, next, back and go), so the room reads the canvas's
// state until the view stops moving, at most this long, before the step's line
export const SCROLL_SETTLE_MS = 1500;
export const SCROLL_POLL_MS = 120;
// B272 (18:08:41 to 18:10:06, 85 s; "that was a weird stop"): a paused or waiting tour nobody speaks over for this
// long says one short line, once per pause
export const NUDGE_MS = 5000;
export const NUDGE_LINE = 'Shall I continue?';
export const NAV_CONFIRM_MS = 3000; // B269 review: how long the presenter's task waits to say whether the room's goto landed
export const MAX_STEPS = 60; // a walkthrough grows by insert (B45, B51): 12 steps a call, this many in all

// B43 (10 Dec ~10:09): the bar read "Alpha deck, slides 3 to 11 · 4 / 9", step numbers of a restarted run. A step on a
// Marver deck frame (`#/f/<deck>/<NN>-<slug>`) carries the deck's own slide number, so the bar says "slide 6 of 11".
const FRAME = /#\/f\/([^/?#]+)\/0*(\d+)[^/?#]*$/;
export function frameOf(show) {
  const s = slideRef(show); if (s) return { deck: s.name, slide: s.slide }; // B87: a deck the room made, "deck.html#3"
  const m = String((typeof show === 'string' ? show : show?.url) || '').match(FRAME);
  return m ? { deck: decodeURIComponent(m[1]), slide: Number(m[2]) } : null;
}
/** B127: what a frame's name says of its size when the canvas's files cannot be read: 'own' (a phone or tablet frame),
 *  'slide' (a deck's numbered slide), or null */
export function guessKind(frame) {
  const f = String(frame || '').toLowerCase(); const last = f.slice(f.lastIndexOf('/') + 1);
  if (/(?:^|[-_/])(?:mobile|phone|iphone|android|tablet|ipad|watch)(?:$|[-_])/.test(f)) return 'own';
  if (/^0*\d+[a-z]?(?:[-_.]|$)/.test(last)) return 'slide';
  return null;
}
/** The deck slide a step shows: by its address, or by the frame its drive plays (B107) */
export const frameOfStep = (s) => frameOf(s?.show) || frameOfDrive(s?.drive);

// ---------- the human's spoken controls ----------
const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, last: -1 };
const num = (w) => (/^\d+$/.test(w) ? Number(w) : NUM[w] ?? null);
// B127 (12 Dec, 15:42:21): "Please go back to the previous screen." became a question for the presenter (about 10 s,
// then nothing moved). Polite and long forms are the tour's own controls too: "go back one page", "previous", "next
// page", "go to the lodge page", "show me step 3", "can you go back to the previous slide, Planner". A turn is still a
// control only as a whole (at most eight words once the courtesy is gone), or as one sentence of a turn whose other
// sentences are short remarks ("I'm still stuck on this page"), never a request ("and make the price bigger").
const FILLER = /^(?:(?:ok(?:ay)?|sorry|oh|yes|yeah|yep|yup|sure|alright|all right|right|great|good|cool|nice|got it|perfect|thanks|thank you|so|and|but|um+|uh+|hmm+|please|now|then|just|maybe|actually|let'?s|lets|let us|can you|could you|would you|will you|can we|could we|shall we|we can|you can|i want to|i'?d like to|i would like to|i want you to|i need you to|i need to|we need to)\s+)+/;
// B270 (17 Dec, Test 7, 17:54:55): "Go back to slide eight when you're ready." became a task: the courtesy at its end
const TAIL = /(?:\s+(?:please|thanks|thank you|now|then|for me|for us|when(?:ever)? you'?re ready|when(?:ever)? you are ready|if you can|if you don'?t mind))+$/;
const UNIT = '(?:slide|step|page|frame|stop|screen|view|one)';
const VERB = '(?:go|jump|skip|move|step|take me|take us|bring me|bring us|get me|get us|show(?: me| us)?|bring up|open|switch|head)';
const RULES = [
  // B270 (17 Dec, Test 7, 18:05:48): "Sorry, can you go back to the slide, please?" (on a prototype screen after its
  // slide) became a task to Alpha (17 s, two failed gotos): the slide the bar shows, by the room
  [/^(?:(?:go|come|get|jump|move|take me|take us|bring me|bring us)\s+)?back\s+(?:up\s+)?to\s+(?:the|that|this|our)\s+(?:slide|deck)$/, 'slide'],
  // B269 (17:54:20, "go back to slide eight, start from slide eight again"): a restart from a slide is a goto that
  // presents it again, never steps inserted
  // (B289, T9 20:29:24: "restart from five" has no unit; a numbered title near the slide may be what it means)
  [new RegExp(`^(?:(?:re)?start|continue|carry on|go on|resume|pick (?:it )?up|play)(?: (?:it|again|over))? (?:again )?(?:from|at) (?:the )?(?:${UNIT} )?(\\w+)(?: again| over)?$`), 'restart'],
  [new RegExp(`^(?:(?:go|jump|skip|move|take me|take us|back|go back|show(?: me| us)?|bring up|open)\\s+)*(?:to\\s+)?(?:the\\s+)?${UNIT}\\s+(\\w+)$`), 'goto'],
  [new RegExp(`^(?:(?:go|jump|skip|go back|back)\\s+)?to\\s+the\\s+(\\w+)\\s+${UNIT}$`), 'goto'],
  [new RegExp(`^(?:${VERB}\\s+)?(?:back\\s+)?(?:to\\s+)?(?:the\\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last)\\s+${UNIT}$`), 'goto'],
  // (B131, 15 Dec 08:13:32: "now move back up to the next slide" is a next)
  [new RegExp(`^(?:next(?:\\s+${UNIT})?|go forward|forward|move on|(?:go |move |step )?forward(?: one| a ${UNIT}| one ${UNIT})?|(?:go |move )?on to the next(?:\\s+${UNIT})?|(?:${VERB}\\s+)?(?:back up\\s+|up\\s+)?(?:on\\s+)?(?:to\\s+)?the next(?:\\s+${UNIT})?|skip(?:\\s+(?:it|this|this ${UNIT}))?|${VERB}\\s+(?:to\\s+)?next(?:\\s+${UNIT})?)$`), 'next'],
  [new RegExp(`^(?:back|go back|back one|one back|go back one|go back a ${UNIT}|back a ${UNIT}|last ${UNIT}`
    + `|(?:${VERB}\\s+)?back(?:\\s+(?:one|a|by one|one more))?(?:\\s+${UNIT})?(?:\\s+to\\s+(?:the\\s+)?(?:previous|last|prior|earlier|other)(?:\\s+${UNIT})?)?`
    + `|(?:${VERB}\\s+)?(?:to\\s+)?(?:the\\s+)?(?:previous|prior)(?:\\s+${UNIT})?`
    + `|(?:${VERB}\\s+)?(?:back\\s+)?(?:to\\s+)?the\\s+${UNIT}\\s+before(?:\\s+(?:that|this|this one))?)$`), 'back'],
  [/^(?:repeat(?: that| it| this| the last bit)?|again|say (?:that|it) again|one more time|come again|what did you say|can you repeat(?: that| it)?|(?:sorry )?(?:i )?missed that)$/, 'repeat'],
  [/^(?:pause(?: (?:here|there|it|this|for (?:a|one) (?:sec|second|moment|minute)))?|wait|hold on|hang on|hold it|stop there|stop here|stop|one (?:sec|second|moment|minute)|give me a (?:sec|second|moment|minute)|just a (?:sec|second|moment)|let me think|wait a (?:sec|second|moment|minute)|stay (?:here|there|on (?:this|that) (?:page|screen|slide|one)))$/, 'pause'],
  // (B147, 15 Dec 12:18:26: "All right, now, Planner, take it away."; B155, 14:53:42: "Back to you, Alpha.")
  // (B270, 17:57:16: "Please continue from where you stopped."; 17:56:25: "you can continue from where you are now")
  [/^(?:(?:continue|carry on|go on|resume|keep going|pick (?:it )?up|go ahead)(?: from)? (?:where (?:you|we) (?:stopped|left off|were|are(?: now)?|paused)|here|there|this (?:slide|page|point|one)|that (?:slide|page|point|one))(?: now)?)$/, 'resume'],
  // (B282: a staged tour starts on "start", "begin", "start the presentation", "you can start")
  // (S25 B334, 15:51:46 and 15:51:48: "You can go ahead and present now, Codex", "But you can keep talking, Codex.")
  [/^(?:resume|continue|go|go on|go ahead|carry on|keep going|keep talking|keep presenting|play|start again|unpause|you can continue|please continue|ready|i'?m ready|let'?s go|let'?s continue|take it away|over to you|(?:and )?back to you|(?:it'?s )?your turn(?: again)?|the floor is yours|go for it|(?:you can |let'?s )?(?:start|begin)|(?:continue|resume|go on with|carry on with|start|begin) the (?:tour|walkthrough|presentation|slides|deck|demo)|go ahead and (?:present|continue|carry on|keep going|talk|go on)(?: (?:it|with it))?|go ahead with (?:it|the (?:tour|walkthrough|presentation|demo|slides)))$/, 'resume'],
  [/^(?:stop the (?:tour|walkthrough|presentation|slides|deck|demo)|end the (?:tour|walkthrough|presentation|slides|deck|demo)|that'?s enough(?: for now)?|we'?re done(?: here)?|i'?m done|exit(?: the (?:tour|slides))?|close the (?:tour|slides|deck))$/, 'stop'],
  // B127: Marver's Fill Window, or a device the canvas has, for this page and the pages after it
  [/^(?:(?:show|play|put|switch|change|make|set|view|see|open)(?: it| this| that| the page| me| us)?\s+(?:to\s+|in\s+|at\s+|on\s+|as\s+)?)?(?:the\s+)?(fill(?:ed)?(?: the)? window|full window|fill|(?:mobile|phone|tablet|laptop|desktop|monitor))(?:\s+(?:view|mode|size|device|width))?$/, 'device'],
  // B127: a page by its name: "go to the lodge page", "show me the transfer screen" (resolved against the tour's own pages)
  [new RegExp(`^(?:${VERB}|go back|back|come back)\\s+(?:to\\s+)?(?:the\\s+)?([\\p{L}\\p{N}' ]{2,40}?)\\s+(?:page|screen|slide|frame|view)$`, 'u'), 'name'],
];
const DEVICE = { fill: 'fill', 'fill window': 'fill', 'filled window': 'fill', 'fill the window': 'fill', 'filled the window': 'fill', 'full window': 'fill', phone: 'mobile' };
// a request in the rest of a turn: the turn is the presenter's to answer, not a control
const REQUEST = /\?|\b(?:can|could|would|will) (?:you|we)\b|\bplease\b|\b(?:i|we)(?:'d| would)? (?:want|like|need)\b|\b(?:make|change|add|remove|delete|close|fix|hide|update|rename|move|put|write|keep|use|try|set|turn|tell|explain|why|how|what)\b/i;
const NAME_STOP = new Set('back to go me us this that these those it the a an my your our their his her same other whole entire current next previous last first new old right left top bottom main home one'.split(' '));
function norm(text, names) {
  let t = String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const strip = () => {
    for (const n of names.filter(Boolean)) {
      const e = String(n).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp(`^(?:hey |ok(?:ay)? )?${e}\\b\\s*`), '').replace(new RegExp(`\\s*\\b${e}$`), ''); // "Planner, back" and "back, Planner"
    }
  };
  strip();
  t = t.replace(/\bplease\b/g, ' ').replace(/\s+/g, ' ').trim();
  // (B147: "All right, now, Planner, take it away": the name after the lead-in goes too)
  for (let k = 0; k < 3; k++) { t = t.replace(FILLER, '').replace(TAIL, '').trim(); strip(); }
  return t;
}
/** Only courtesy and names: "Okay.", "Planner,", "then" */
const courtesyOnly = (text, names) => !`${norm(text, names)} `.replace(FILLER, '').replace(/^(?:then|please|thanks|thank you|for me|for us)\s+/, '').trim();
// B147 (15 Dec 12:14:01): "Okay, Claude, stop again." became a task: a control said again ("stop again", "next again")
const AGAIN_OPS = new Set(['pause', 'stop', 'next', 'back', 'resume']);
function parseOne(text, names) {
  const t = norm(text, names);
  if (!t || t.split(' ').length > 8) return null;
  const c = parseRule(t);
  if (c || !/ again$/.test(t)) return c;
  const once = parseRule(t.replace(/ again$/, ''));
  return once && AGAIN_OPS.has(once.op) ? once : null;
}
function parseRule(t) {
  for (const [re, op] of RULES) {
    const m = t.match(re);
    if (!m) continue;
    if (op === 'device') return { op, device: DEVICE[m[1]] || m[1] };
    if (op === 'name') {
      const words = m[1].split(' ').filter((w) => w && !NAME_STOP.has(w));
      if (!words.length) continue;
      return { op: 'goto', name: words.join(' ') };
    }
    if (op === 'slide') return { op: 'back', to: 'slide' };
    if (op === 'restart') { const k = num(m[1]); if (k === null || k < 1) continue; return { op: 'goto', n: k, present: true }; }
    if (op !== 'goto') return { op };
    const n = num(m[1]);
    if (n === null) continue;
    if (n === -1 && /\bback\b/.test(t)) return { op: 'back' }; // "go back to the last page": the one before
    return { op: 'goto', n };
  }
  return null;
}
// B155 (15 Dec 15:02:26): "Alpha, can you please move on to the next session and please close. Can you, like, understand
// what's going on? I think that Alpha got distracted ... But my ask for Alpha is to continue to the next slide." became a
// task (Alpha and the director then both moved it on). A sentence of a longer turn that plainly asks to go on to the next
// page is the next control: a request-like lead or none before the move, nothing that says no, when, if or why, and
// nothing after it but courtesy
const MOVE_ON = /\b(?:move on|move|go on|go|continue|carry on|proceed|skip ahead|advance|jump)\s+(?:on\s+)?(?:to|with)\s+(?:the\s+)?next\s+(?:slide|page|screen|frame|step|one|section|session)\b/;
const MOVE_ON_NO = /\b(?:don'?t|do not|not|never|no|before|after|when|whenever|once|until|unless|if|why|did|didn'?t|have|has|were|was|should we|shall we)\b/;
const MOVE_ON_LEAD = /^(?:(?:but|and|so|ok(?:ay)?|now|then|just|maybe|actually)\s+)*(?:(?:can|could|would|will) you(?: please)?|please|i (?:want|need|'d like|would like) (?:you )?to|my ask(?: for [\p{L}\p{N}']+)? is (?:to|that you)|let'?s|you can|you should|(?:just )?go ahead and)?(?:\s+(?:please|just|now))*$/u;
const MOVE_ON_TAIL = /^(?:(?:please|now|right now|then|thanks|thank you|for (?:me|us)|ok(?:ay)?)(?:\s+|$))*$/;
function moveOnAsk(sentence, names) {
  let t = String(sentence || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  for (const n of names.filter(Boolean)) t = t.replace(new RegExp(`^(?:hey |ok(?:ay)? )?${String(n).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b\\s*`), '');
  const m = t.match(MOVE_ON);
  if (!m) return null;
  const lead = t.slice(0, m.index).trim(); let tail = t.slice(m.index + m[0].length).trim();
  for (const n of names.filter(Boolean)) tail = tail.replace(new RegExp(`\\b${String(n).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), ' ').trim();
  // review (Codex): nothing after the move but courtesy ("..., wait", "..., no, go back", "once I finish", "in a minute"
  // are his own words after it: the clause parser and its last-word rule have them)
  if (MOVE_ON_NO.test(lead) || !MOVE_ON_LEAD.test(lead) || !MOVE_ON_TAIL.test(tail)) return null;
  return { op: 'next' };
}

/**
 * A short turn that steers the tour -> { op, n?, name?, device?, rest?, asks? } or null. `names`: who might be addressed
 * ("Alpha, next", "back, Alpha"). Whole-turn matches (at most about eight words), so a sentence that merely contains
 * "next" is not a control; or a control sentence, or a control clause between commas, among short remarks (B127, B131:
 * "Okay, Planner, move to the next slide then, to the next section of the website from there"; "I just scrolled up, but
 * you can continue, Planner."). Several controls in one turn: the last is his word ("Now back, now move back up to the
 * next slide"). What else he said is `rest` (names and courtesy alone are nothing), `asks` when it asks for something.
 * A `name` goto is a page named in words: the player resolves it against its steps, else it is not a control.
 */
export function parseControl(text, { names = [] } = {}) {
  const whole = parseOne(text, names);
  if (whole) return whole;
  const sentences = String(text || '').split(/(?<=[.!?;])\s+/).map((x) => x.trim()).filter((x) => /\p{L}/u.test(x));
  const hits = []; const rest = []; let bySentence = false;
  let clear = false;
  for (const s of sentences) {
    const c = parseOne(s, names);
    if (c) { hits.push(c); bySentence = true; continue; }
    const on = moveOnAsk(s, names);
    if (on) { hits.push(on); bySentence = true; clear = true; continue; }
    const clauses = s.split(/,\s*/).map((x) => x.trim()).filter((x) => /\p{L}/u.test(x));
    // (review: "compare mobile, tablet, and desktop" is a list: a device by itself is a control only as a sentence)
    const found = clauses.length > 1 ? clauses.map((x) => parseOne(x, names)).map((h) => (h?.op === 'device' ? null : h)) : [];
    if (!found.some(Boolean)) { rest.push(s); continue; }
    hits.push(...found.filter(Boolean));
    const left = clauses.filter((_, i) => !found[i]).filter((x) => !courtesyOnly(x, names)).join(', ');
    if (left) rest.push(left);
  }
  if (!hits.length) return null;
  // review r1 (the coordinator): a turn that is mostly something else is not a control (B155: a plain "move on to the
  // next slide" among more words is still his ask)
  if (rest.length > (clear ? 6 : 3) || rest.join(' ').split(/\s+/).length > (clear ? 80 : 40)) return null;
  const said = rest.filter((x) => !courtesyOnly(x, names)); // "Okay." or "Planner." alone says nothing
  // "Wait, who decides in this room?": a "wait" leading a question in the same sentence is how he asks; the question
  // itself holds the tour, and the whole turn is routed as one
  if (!bySentence && hits.every((h) => h.op === 'pause') && said.some((x) => asksAboutPage(x))) return null;
  return { ...hits.at(-1), ...(said.length ? { rest: said.map((x) => (/[.!?;:]$/.test(x) ? x : `${x}.`)).join(' ') } : {}), ...(said.some((x) => REQUEST.test(x)) ? { asks: true } : {}) };
}
// B87: a deck is up and its maker offered to present it: "go ahead", "yes please", "present it", "walk me through it"
// (every word one of these, and one that says go: "go ahead and change slide two" is something else)
const OFFER_WORDS = new Set("ok okay yes yeah yep yup sure alright all right great good cool nice perfect awesome please thanks thank you and then now so let's lets go ahead for it do start begin play hear see ready i'm im can could would present show walk take talk me us through them the this that your deck slides presentation to i like love".split(' '));
const OFFER_GO = /\b(yes|yeah|yep|yup|sure|go|start|begin|play|present|walk|hear|ready|show|take me|talk me|do it)\b/;
export const OFFER_MS = 10 * 60_000;
/** Does this short turn take the offer? names: the presenter's, which may come first ("Alpha, go ahead"). */
export function takesOffer(text, names = []) {
  if (asksStage(text)) return false; // B282: "get it ready" is a stage, never a start
  let t = String(text || '').toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  for (const n of names.filter(Boolean)) t = t.replace(new RegExp(`\\b${String(n).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), ' ').replace(/\s+/g, ' ').trim();
  return !!t && t.split(' ').length <= 12 && OFFER_GO.test(t) && t.split(' ').every((w) => OFFER_WORDS.has(w));
}
// B42 (10 Dec 10:07:54): "continue autonomously and fully through the slide deck, one slide at a time". A turn that
// asks the tour to run on its own sets pace auto and plays on, whatever its length.
// B147 (15 Dec 12:20:25, 12:20:40): "Okay, continue the tour please without me." and "I want you to be autonomous. Doing it,
// full walkthrough and talk through it. And maybe pause for a few seconds after each frame" were tasks. Without him, on
// its own, autonomous, a full walkthrough count; said no to ("don't continue on your own") or asked ("...without me?") not.
const ON_ITS_OWN = /\b(?:autonomous(?:ly)?|on (?:your|its|their) own|by (?:yourself|itself)|without (?:me|us)|all the way|without (?:stopping|waiting|pausing)|don'?t (?:stop|wait)|straight through|fully through|(?:a |the )?full (?:walkthrough|tour|run)|through the (?:whole|entire|rest of the) (?:deck|slides|walkthrough|tour))\b/i;
const GO_ON = /\b(?:continue|keep going|go on|carry on|go through|run through|play|present|walk (?:me |us )?through|talk (?:me |us )?through|take it away)\b/i;
const PACE_NO = /\b(?:don'?t|do not|never|not)\s+(?:want you to\s+|need you to\s+)?(?:be\s+)?(?:continue|keep going|go on|carry on|go through|run through|play|present|walk|talk|autonomous)/i;
export const asksAutoPace = (text) => { const t = String(text || '').replace(/[‘’]/g, "'"); return ON_ITS_OWN.test(t) && GO_ON.test(t) && !PACE_NO.test(t) && !/\?\s*$/.test(t.trim()); };
// B147: "pause a few seconds after each frame", "wait 5 seconds between slides", "a beat after each": the tour plays on its
// own and waits that long after each step's line (gap_s) -> seconds, or null
const GAP = /\b(?:pause|wait|stop|break|hold|give (?:me|us))\b[^.?!]{0,24}?\b(?:(few|couple(?: of)?)|(\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten))\s+(?:more\s+)?(?:seconds?|secs?)\b[^.?!]{0,30}?\b(?:after|between)\s+(?:each|every|the|slides|frames|pages|steps)\b/i;
const BEAT = /\b(?:a beat|a moment|a second)\s+(?:after|between)\s+(?:each|every)\b/i;
const GAP_NO = /\b(?:don'?t|do not|never|no need to|stop)\s+(?:\w+\s+){0,2}?(?:pause|wait|stopping|break|hold|give)/i;
export function gapOf(text) {
  const t = String(text || '').replace(/[‘’]/g, "'");
  if (/\?\s*$/.test(t.trim()) || QUESTION.test(t.trim()) || GAP_NO.test(t)) return null; // (review: asked, or said no to)
  const m = t.match(GAP);
  if (m) { const n = m[1] ? (/few/i.test(m[1]) ? 3 : 2) : num(String(m[2]).toLowerCase()) ?? Number(m[2]); return Number.isFinite(n) ? Math.max(0, Math.min(MAX_GAP_S, n)) : null; }
  return BEAT.test(t) ? 2 : null;
}
const QUESTION = /^(?:what|why|how|when|where|who|whom|whose|which|can|could|would|will|should|is|are|was|were|do|does|did|have|has|isn'?t|aren'?t|don'?t|doesn'?t|wait,? (?:what|why|how))\b/i;
export const isQuestion = (text) => { const t = String(text || '').trim(); return t.split(/\s+/).length >= 3 && (/\?\s*$/.test(t) || QUESTION.test(t)); };
// B16 (10 Dec 06:57): Neon's first line was issued at 25.06 while the human was mid-sentence (speech 16.98 to 26.57), his
// question then paused the tour, the clip was dropped unheard, and resume issued the same line again. A line now waits
// for the human's turn to end (speech stopped and its transcript in, so a question pauses the tour first), and a line
// replayed because nobody heard it is re-issued as audio only: no second "said aloud" copy for the voices.
export const TRANSCRIPT_WAIT_MS = 2000; // after speech stops, how long the tour waits for that turn's transcript
export function humanMidTurn(ctx, now = Date.now()) {
  if (ctx.humanTalkingAt && now - ctx.humanTalkingAt < 15_000) return true; // HUMAN_TALK_MS in floor.mjs
  const t = ctx.turns;
  return !!(t?.speechStoppedAt && now - t.speechStoppedAt < TRANSCRIPT_WAIT_MS && !(t.last && t.last.at >= t.speechStoppedAt));
}
const words = (t) => String(t || '').trim().split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;

// B131: what the presenter of a paused tour still answers when he names nobody: a question or a request about what is on
// screen ("What did we forget here?", "Tell me what happens next.", "needs to have at least one more picture", "we need
// to keep the main price per night"). A remark ("I need to actually think about that.", "I'm eating.", "I just scrolled
// up"), thanks and praise ("Very well done. I like it.", "Thank you, please."), and feedback for the room are context.
// (B155, 16:06:04: "Maybe can you take it from the top ... section by section" played on: a lead "maybe" hid the ask)
const COURTESY = /^(?:(?:ok(?:ay)?|yes|yeah|yep|no|so|well|and|but|then|now|also|hey|great|perfect|cool|good|nice|sweet|awesome|sure|right|alright|all right|thanks|thank you|sorry|actually|please|maybe|perhaps|like|just|um+|uh+|hmm+|wow)\b[\s,.!]*)+/i;
const WANTS = /\b(?:should|ought to|needs to|has to|must|(?:we|you) (?:really |just |also )?(?:need|have) to|(?:i|we) (?:really |just |actually |also )?(?:want(?:ed)?|need(?:ed)?|asked for|'d like|would like|'d love|would love)\b(?! to (?:\w+ly )?(?:think|eat|go|leave|step|grab|interrupt|look|check|say))|would be (?:better|nicer|good|great))/i;
const SELF = /^(?:i(?:'m| am| was| just)\b|i (?:need|have|want) to (?:\w+ly )?(?:think|eat|go|leave|step|grab|look|check|say)\b|(?:i (?:think|guess|mean|like|love|see|agree)|let me)\b)/i;
// a question about the call itself, not the page: the host's
export const ABOUT_CALL = /\b(?:(?:this|the) (?:call|meeting|app)|the (?:agenda|timer|captions|chat|orbs?)|(?:the )?test list|(?:the )?checklist|my (?:laptop|computer|mic|microphone))\b/i;
export function asksAboutPage(text) {
  return String(text || '').split(/(?<=[.!?])\s+/).some((s) => {
    const x = s.trim().replace(COURTESY, '');
    if (words(x) < 2 || ABOUT_CALL.test(x)) return false;
    if (/\?\s*$/.test(x) || QUESTION.test(x) || WANTS.test(x)) return true;
    return !SELF.test(x) && asksSomething(x);
  });
}

// B269 (17 Dec, Test 7, 17:54:53): "Stop. This is not my request." The presenter withdraws what it did
export const REJECTS = /\b(?:(?:this|that|it)(?:'s| is| was)? not (?:my (?:request|ask)|what i (?:asked|wanted|meant|said|asked for))|(?:that'?s|this is) not what i (?:asked|wanted|meant|said)|i (?:did not|didn'?t) ask (?:you )?(?:for|to do) (?:that|this|it)|i never asked (?:for )?(?:that|this))\b/i;
// B269: a back or restart to a slide inside a longer turn ("..., so go back to slide eight, start from slide eight
// again, and ...") -> the slide number, or null (not when he says not to)
// (review P2: an actual request, never a mention: "What happens if I go back to slide 2?", "why you are going back to
// slide three" move nothing; the imperative only, nothing before it in its sentence that asks, supposes or reports)
const NAV_IN = /\b(?:go back|come back|jump back|return|(?:re)?start(?: again)?|continue|pick (?:it )?up)\s+(?:again\s+)?(?:to|from|at)\s+(?:the\s+)?slide\s+([a-z]+|\d+)\b/i;
const NAV_NOT = /\b(?:if|when|whenever|why|what|how|whether|explain|tell me|did|didn'?t|don'?t|do not|never|not|no need|instead|are you|were you|you were|you are|you're|was|were|should|shall|before|after|until|unless|maybe|might|could we|would it)\b/i;
const NAV_ASK = /^(?:(?:so|and|then|now|okay|ok|please|just|like|but|also|alpha|um|uh|i think)\b[\s,]*)*(?:(?:can|could|would|will) you(?: please)?|please|i'?d (?:love|like) (?:you )?to|i (?:want|need) you to|let'?s|you can|you should|just)?[\s,]*(?:(?:like|please|just|now)\b[\s,]*)*$/i;
export function navIn(text) {
  const t = String(text || '').replace(/[‘’]/g, "'");
  for (const sentence of t.split(/(?<=[.!?;])\s+/)) {
    const m = sentence.match(NAV_IN);
    if (!m) continue;
    const before = sentence.slice(0, m.index);
    if (NAV_NOT.test(before)) continue;
    // a question is a request only when it is a polite one ("Can you go back to slide 3?"); the words before the move
    // are a lead that asks for it, or nothing
    if (/\?\s*$/.test(sentence) && !/\b(?:can|could|would|will) you\b/i.test(before)) continue;
    if (!NAV_ASK.test(before.replace(/[^\p{L}\p{N}' ,]+/gu, ' ').trim())) continue;
    const n = num(m[1].toLowerCase());
    if (Number.isInteger(n) && n > 0) return n;
  }
  return null;
}

// B282 (17 Dec, Test 8, 20:14:29 to 20:15:18): "Alpha could already get the slide deck set up at the start so we have a
// good starting screen" started the whole tour on pace auto, narrated over the human's intro. Set up, get ready, a starting
// screen, stand by: the first page on screen, silent, and the tour waits for his go (walkthrough.start stage: true).
// (S20 review P2: about the deck, never "set up a meeting"; a "don't set it up" or a "don't start" counts as said)
const DECK_OBJ = "(?:it|that|this|them|everything|(?:the |your |our )?(?:slide )?(?:deck|slides|presentation|walkthrough|tour|demo|cover|canvas)|the first (?:slide|page|screen))";
const STAGE_ASK = new RegExp(`\\b(?:set(?:ting)? ${DECK_OBJ}(?: \\w+){0,2} up|set(?:ting)? up ${DECK_OBJ}|${DECK_OBJ} (?:\\w+ )?set up|get(?:ting)? ${DECK_OBJ}(?: \\w+){0,2} ready|have ${DECK_OBJ}(?: \\w+){0,2} (?:ready|up)|(?:a |the |good |nice )*start(?:ing)? (?:screen|page|slide|frame)|stand ?by|standing by|on standby|(?:cue|queue|load) (?:up )?${DECK_OBJ}(?: up)?)\\b`, 'i');
const STAGE_NOT = /\b(?:don'?t|do not|never|no need to|not)\s+(?:\w+\s+){0,2}(?:set|get|have|cue|queue|load|stand)\b/i;
const STAGE_GO = /\b(?:start (?:the |your )?(?:presentation|tour|walkthrough|deck|demo|presenting)|begin (?:the |your )?(?:presentation|tour|walkthrough)|present (?:it|now)|go ahead and present|take it away|walk (?:me|us) through (?:it|the deck) now)\b/i;
const GO_NOT = /\b(?:don'?t|do not|never|not yet|no need to|without)\s+(?:\w+\s+){0,2}(?:start|begin|present|go ahead|take it away|walk)\b/i;
/** B282: his words ask the presenter to stage its deck (first page on screen, silent, waiting), not to start it */
export function asksStage(text) {
  const parts = String(text || '').replace(/[‘’]/g, "'").split(/(?<=[.!?;])\s+/);
  const stage = parts.some((x) => STAGE_ASK.test(x) && !STAGE_NOT.test(x));
  const go = parts.some((x) => STAGE_GO.test(x) && !GO_NOT.test(x));
  return stage && !go;
}
// B289 (17 Dec, Test 9, 20:29:24): "restart from slide five" on slide 16 ("Swing five: founding families") went to slide
// 5. A page whose title (its own, else the lead of its line) is a label and a number: "Swing five", "Part 2", "Big swing
// nine, from today's review" -> that number, else null. Never "Slide 3" or "Step 2" (those are positions)
const TITLE_NUM = new RegExp(`^(?:the\\s+)?(?:big\\s+)?([\\p{L}]{3,})\\s+(?:number\\s+|no\\.?\\s+)?(\\d+|${Object.keys(NUM).filter((k) => k !== 'last').join('|')})$`, 'iu');
const NOT_LABEL = new Set(['slide', 'step', 'page', 'frame', 'screen', 'view', 'the', 'and', 'all', 'only', 'just', 'these', 'those', 'top', 'first', 'last', 'next']);
export function titleNumber(step) {
  const raw = String(step?.title || step?.show?.title || stripTags(String(step?.say || ''))).trim();
  const lead = raw.split(/[:.!?;,]|\s[-\u2013\u2014]\s/)[0].trim().toLowerCase();
  if (!lead || lead.split(/\s+/).length > 4) return null;
  const m = lead.match(TITLE_NUM);
  if (!m || NOT_LABEL.has(m[1]) || NUM[m[1]] !== undefined) return null;
  const n = num(m[2]);
  return Number.isInteger(n) && n > 0 ? n : null;
}
// B287 (17 Dec, Test 8, 20:19:09): "Understood, no panel. I will present straight through. Shall I continue?" cut slide 9.
// (S20 review P2: only whole acknowledgement phrases: "Yes, the contract expires on June 30." is an answer, queued)
const ACK_PHRASE = /^(?:(?:understood|got it|noted|okay|ok|sure|of course|right|will do|no problem|certainly|absolutely|alright|all right|yes|yep|great|thanks|thank you|perfect)(?: (?:nic|no panel|no panel then|then))?|no panel(?: then)?|(?:i will|i'll|i'm going to|let me) (?:present|continue|go on|carry on|keep going)(?: straight through| without (?:the )?panel| now| from here)?|(?:continuing|carrying on|going on)(?: now)?|shall i (?:continue|go on|carry on)|(?:okay|ok|sure|right|yes|understood),? (?:continuing|carrying on|here we go))$/;
const ackSentences = (say) => stripTags(String(say || '')).toLowerCase().replace(/[‘’]/g, "'").split(/(?<=[.!?])\s+/).map((x) => x.replace(/[^\p{L}\p{N}' ]+/gu, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
/** B287: an insert that is only an acknowledgement (no page, every sentence one of the phrases above) */
export const ackOnly = (plan) => (plan || []).length > 0 && plan.every((x) => !x.show && !x.drive && x.say && ackSentences(x.say).length > 0 && ackSentences(x.say).every((t) => ACK_PHRASE.test(t)));
export const GO_ON_MS = 60_000; // B287: how long his "keep going" keeps an acknowledgement off a playing line

const YES_WORDS = new Set('yes yeah yep yup sure ok okay please go ahead do it yes alright all right sounds good great perfect'.split(' '));
/** B272: a bare yes ("Yes.", "Yeah, go ahead.", "Sure, Alpha.") */
export function saysYes(text, names = []) {
  let t = String(text || '').toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ');
  for (const n of names.filter(Boolean)) t = t.replace(new RegExp(`\\b${String(n).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), ' ');
  const ws = t.split(/\s+/).filter(Boolean);
  return ws.length > 0 && ws.length <= 5 && ws.every((x) => YES_WORDS.has(x)) && /\b(?:yes|yeah|yep|yup|sure|ok|okay|go|please|alright|right)\b/.test(ws.join(' '));
}

// ---------- the player ----------
/**
 * deps: render(by, text) -> url (TTS; B66: its first bytes are in, the rest may still be coming), broken(url) -> that
 * audio failed partway (a line not said yet is rendered again), clone(url) -> a fresh url for the same audio (a clip has one
 * fate, so a replayed line needs its own), issue(by, text, url) (VOICE, the app's say, the voices' context copy),
 * show(by, show, { asked, reason }) -> { ok }.
 */
export function createWalkthrough(ctx, deps) {
  let cur = null; let last = null; let seq = 0; let offered = null; let answerSeq = 0; let insertSeq = 0; const idlers = [];
  let seamSeq = 0; // B273 review (P1): every panel step gets its own seam id, stable across inserts and continuations
  const paintMs = () => ctx.paintMs ?? PAINT_MS;
  const nameOf = (id) => ctx.nameOf?.(id) || id;
  const label = (s) => (typeof s === 'string' ? s : s?.url ? s.url : null);
  // B43: the deck's own position: the slide of this step (or of the last deck step before an inserted answer), of the
  // deck's count (walkthrough.start `slides`, else the highest slide seen)
  const slideAt = (w, i) => { for (let j = Math.min(i, w.steps.length - 1); j >= 0; j--) if (w.steps[j].slide) return w.steps[j].slide; return null; };
  const slidesOf = (w) => Math.max(w.slides || 0, ...w.steps.map((s) => s.slide || 0)) || null;
  const view = (w) => {
    if (!w) return w;
    const i = Math.min(w.at, w.steps.length - 1); const slide = slideAt(w, i);
    return { id: w.id, by: w.by, at: w.at, n: w.steps.length, status: w.status, pace: w.pace, ...(w.gap ? { gap_s: w.gap } : {}), ...(w.held ? { held: true } : {}), ...(w.device ? { device: w.device } : {}), ...(w.title ? { title: w.title } : {}), ...(w.why ? { why: w.why } : {}),
      ...(w.deck ? { deck: w.deck } : {}), ...(w.stage ? { staged: true } : {}), ...(slide ? { slide, slides: slidesOf(w) } : {}), ...(w.steps[i]?.inserted ? { inserted: true } : {}),
      step: { show: label(w.steps[i]?.show), say: w.steps[i]?.say ? stripTags(w.steps[i].say) : null, ...(w.steps[i]?.drive ? { drive: describeSteps(w.steps[i].drive) } : {}) } };
  };
  const where = (w) => { const v = view(w); return v.slide ? `slide ${v.slide} of ${v.slides}` : `step ${w.at + 1} of ${w.steps.length}`; };
  // B273: what the panel reads of a tour (its steps' lines, pages and seams; where it is now)
  const tourInfo = (w) => ({ id: w.id, by: w.by, at: w.at, gap: w.gap || 0, title: w.title || null, steps: w.steps.map((s) => ({ say: s.say ? stripTags(s.say) : null, slide: s.slide ?? null, show: label(s.show) || (s.drive ? frameOfDrive(s.drive)?.frame || null : null), ...(s.panel ? { panel: true, seam: s.seam } : {}) })) });
  const stepped = (w) => { try { deps.onStep?.(tourInfo(w)); } catch (e) { ctx.bus.emit('system', 'ERROR', `panel: ${e.message}`); } };
  /** B273: the panel seam after step i. The panel prepared and voted during the lead time (server/panel.mjs), so the
   *  winners are known (or, with votes still missing, known within 5 s). None: the presenter just goes on. Some: the
   *  presenter says "Over to the panel." (rendered ahead), the tour waits ("the panel") with the floor given back, and
   *  the winners speak at once, in order. His next, continue or any move ends the seam there and then. */
  async function seamAt(w, i, seam) {
    const g = w.gen;
    const moved = () => g !== w.gen || cur !== w || ended(w);
    const ready = await Promise.race([Promise.resolve(deps.seamReady ? deps.seamReady(tourInfo(w), i, seam, { aborted: moved }) : { winners: [] }).catch((e) => { emit(w, `the panel seam failed: ${e.message}`); return null; }), w.wake.then(() => null)]);
    if (moved()) return false;
    if (!ready?.winners?.length) { emit(w, `panel seam ${seam} after ${where(w)}: nothing cleared the bar, it goes on`, { op: 'seam', seam, winners: 0 }); return true; }
    // the presenter hands over in one short line, its clip made ahead
    w.handoff ??= Promise.resolve(deps.render(w.by, PANEL_HANDOFF)).catch(() => null);
    let url = await Promise.race([w.handoff, w.wake.then(() => undefined)]);
    if (moved()) return false;
    if (url && w.handoffUsed) url = await deps.clone(url).catch(() => null);
    if (url) {
      w.handoffUsed = true;
      (w.urls ??= new Set()).add(url); // (B290: its lines are over when the tour ends)
      deps.issue(w.by, PANEL_HANDOFF, url);
      await Promise.race([waitClip(ctx, url, ctx.clipWaitMs), w.wake]);
      if (moved()) return false;
    }
    w.status = 'waiting'; w.why = 'the panel'; push(w);
    emit(w, `panel seam ${seam} after ${where(w)}: over to the panel`, { op: 'seam', seam, step: i + 1, winners: ready.winners.length });
    if (ctx.floor?.to === w.by) releaseFloor(ctx, 'a panel seam');
    await Promise.race([Promise.resolve(deps.seam(tourInfo(w), i, seam, { aborted: moved })).catch((e) => emit(w, `the panel seam failed: ${e.message}`)), w.wake]);
    if (moved()) return false;
    if (w.status === 'waiting' && w.why === 'the panel') { w.status = 'playing'; w.why = null; push(w); }
    emit(w, `panel seam ${seam} done: the tour goes on`, { op: 'seam-done', seam, step: i + 1 });
    return true;
  }
  // a step keeps its deck slide number when it shows a frame of the walkthrough's deck
  const stepOf = (w, s, extra = {}) => { const f = frameOfStep(s); return { ...s, ...(f && f.deck === w.deck ? { slide: f.slide } : {}), ...(s.panel && !s.seam ? { seam: `${w.id}#${++seamSeq}` } : {}), ...extra }; };
  const clipOf = (w, s) => (s.say ? Promise.resolve().then(() => deps.render(w.by, s.say)).catch((e) => { emit(w, `could not render "${oneLine(s.say, 40)}": ${e.message}`); return null; }) : null);
  /** Replace one step's line (B48: trimmed against an answer; "" shows the step silently) */
  function setSay(w, i, say) {
    const { say: _old, ...rest } = w.steps[i];
    w.steps[i] = say ? { ...rest, say: String(say) } : rest;
    w.clips[i] = clipOf(w, w.steps[i]); w.played.delete(i); w.heard.delete(i); w.issued.delete(i);
  }
  const push = (w, extra = {}) => ctx.bus.push('walkthrough', { walkthrough: view(w), ...extra });
  const emit = (w, text, data = {}) => ctx.bus.emit(w.by, 'WALK', `${nameOf(w.by)}'s walkthrough ${w.id}: ${text}`, { data: { walkthrough: w.id, at: w.at, n: w.steps.length, status: w.status, ...data } });
  const ended = (w) => w.status === 'done' || w.status === 'stopped';
  const saidFull = (st) => !!st?.say && st.saidFull === st.say; // (S21 B294: its current line was said to its end)
  const poke = (w) => { w.gen += 1; const r = w.wakeR; w.wake = new Promise((res) => { w.wakeR = res; }); r?.(); };
  const answersOf = (w) => w.steps.find((s) => s.answers)?.answers || null;
  const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
  // a clip the human heard any of: its audio started (a CLIP started, played or cut for its url)
  const heard = (url) => (ctx.bus.recent || []).some((e) => e.tag === 'CLIP' && e.data?.url === url && e.data.status !== 'dropped');
  // B288: the app said anything at all about a clip (it has it: started, or a fate)
  const clipSeen = (url) => (ctx.bus.recent || []).some((e) => e.tag === 'CLIP' && e.data?.url === url);

  /** Start a walkthrough as agent `by`: plan [{ show?, say? }], pace 'auto' (each step follows the last) or 'wait'
   *  (after each step the tour waits for the human: next, a button, or a question). Replaces the agent's own running one.
   *  B43: the same agent starting again on the same deck (or `continues`) continues that walkthrough: same id, same
   *  title, the deck's slide numbers. `slides`: how many slides the deck has (some may still be in the making, B51). */
  function start(by, plan, { pace = 'auto', gap = null, asked = true, why = null, title = null, slides = null, continues = null, task = null, canvas = null, stage = false } = {}) {
    const deck = plan.map((s) => frameOfStep(s)?.deck).find(Boolean) || null;
    const prev = continues || [cur, last].find((x) => x && x.by === by && deck && x.deck === deck) || null;
    // B160 (16:06:52, 16:07:07): a tour replaced by a new one (or stopped by its own agent just before a new one) never
    // gives the UI back: the new tour holds what it hid, and its end gives it back
    // (review: a tour its agent stopped a moment ago may not have wound down yet: it is the one taken over too)
    const old = cur && !cur.released && (!ended(cur) || cur.by === by) ? cur : last && last.by === by && last.uiTimer ? last : null;
    if (cur && !ended(cur)) { if (cur === prev) cur.continued = true; stopNow(cur, cur === prev ? 'continued' : `replaced by a new walkthrough from ${nameOf(by)}`); }
    const w = { id: prev ? prev.id : `w${++seq}`, by, at: 0, status: 'starting', pace: pace === 'wait' || prev?.held ? 'wait' : 'auto', asked, // review r1: a held page stays held
      why: prev?.why || why, title: prev?.title || title, deck: deck || prev?.deck || null, slides: Math.max(prev?.slides || 0, slides || 0) || null,
      gen: 0, played: new Set(), heard: new Set(), quietStep: null, issued: new Map(), playing: null, cancelling: null,
      drives: new Set(prev?.drives || []), uiHidden: prev?.uiHidden || null, uiBack: !!prev?.uiBack, handEpoch: 0, landed: null, landedEpoch: 0, // B107: the canvas tabs it drove, the UI it hid
      device: prev?.device || null, person: prev?.person || null, held: !!prev?.held, heldFrom: prev?.held ? prev.heldFrom || (pace === 'wait' ? null : 'auto') : null, holdKind: prev?.held ? prev.holdKind ?? null : null, move: null, to: by, // B127 (review: and why he held it)
      gap: gap ?? prev?.gap ?? 0, task: task || prev?.task || null, canvas, urls: new Set(prev?.urls || []), // B290 review: a continuation takes over the lines still out (its end retires them)
      // B282: staged: step 1's page on screen with no line, at pace wait; his go (or the presenter's resume) presents
      // step 1 with its line at the pace asked for. Nobody's addressee meanwhile: his intro is his own
      stage: stage ? { pace: pace === 'wait' ? 'wait' : 'auto', shown: false } : null };
    if (stage) { w.pace = 'wait'; w.to = null; } // B147: seconds after each line at pace auto; B148: the task it answers, the canvas it waits for: the device for desktop pages; his hold, and the pace before it; B131: he is talking to the presenter
    // a tour he asked for is an answer he waits for (B88): an "okay" while it waits for the floor does not lose it
    const first = plan.findIndex((s) => s.say); const id = plan.some((s) => s.answers) ? null : nextAnswer(ctx, by);
    if (old && old !== w) {
      if (old.uiTimer) { clearTimeout(old.uiTimer); old.uiTimer = null; }
      w.uiHidden = w.uiHidden || old.uiHidden || null; old.uiHidden = null; old.replacedBy = w;
    }
    w.steps = plan.map((s, i) => stepOf(w, i === first && id ? { ...s, answers: id } : s));
    w.wake = new Promise((res) => { w.wakeR = res; });
    // every line rendered at once, up front: no TTS wait between steps
    w.clips = w.steps.map((s) => clipOf(w, s));
    cur = w;
    warmFirst(w);
    if (stage) emit(w, `staged (${plan.length} step${plan.length === 1 ? '' : 's'}${title ? `: ${title}` : ''}): step 1's page goes on screen in silence and it waits for ${human()}'s go`, { op: 'stage' });
    else if (prev) emit(w, `continued from ${where(w)} (${plan.length} step${plan.length === 1 ? '' : 's'}, ${w.pace === 'wait' ? 'waits for you after each' : 'plays through'})`, { op: 'continue' });
    else {
      emit(w, `started (${plan.length} step${plan.length === 1 ? '' : 's'}, ${w.pace === 'wait' ? 'waits for you after each' : 'plays through'})${title ? `: ${title}` : ''}`, { op: 'start' });
      // B132: only a long walkthrough gets a bench (bench.mjs benchSkip: steps, or about four minutes of speech)
      ctx.bench?.invite?.(by, { key: w.id, title: w.title || w.why || '', steps: w.steps.length, words: w.steps.reduce((n, st) => n + stripTags(String(st.say || '')).split(/\s+/).filter(Boolean).length, 0) }).catch(() => {});
    }
    w.done = run(w).catch((e) => { ctx.bus.emit('system', 'ERROR', `walkthrough ${w.id}: ${e.message}`); w.status = 'stopped'; }).then(() => finish(w));
    return { id: w.id, done: w.done, state: view(w) };
  }

  async function run(w) {
    const staging = () => !!w.stage && !w.stage.shown; // B282: the silent first page needs no floor
    if (staging()) { if (w.status === 'starting') { w.status = 'playing'; push(w); } }
    else if (!(await holdFloor(ctx, w.by, w.why || 'a walkthrough', { waitMs: ctx.floorWaitMs, answers: answersOf(w) }))) {
      // B146 (15 Dec 12:08:08): the human's question paused Planner's tour while it waited for the floor, the request left the
      // queue with his turn, and the tour stopped. A paused (or waiting) tour stays paused: it asks again when he goes on
      if (w.status === 'paused' || w.status === 'waiting') emit(w, `the floor is busy: it stays paused on step ${w.at + 1} until ${human()} goes on`, { busy: true });
      else if (!ended(w)) {
        w.status = 'stopped'; w.why = 'the floor stayed busy';
        const lines = w.steps.map((s) => s.say).filter(Boolean);
        if (lines.length) ctx.chatPost({ who: w.by, via: 'chat', text: `${stripTags(lines.join(' '))}\n\n_(not said aloud: the floor stayed busy)_` });
        return;
      } else return;
    } else if (w.status === 'starting') { w.status = 'playing'; push(w); } // (a pause or a stop meanwhile stands)
    // B148 (15 Dec 12:06:43): "step 1: the canvas did not land it (no-canvas)": the tour started while its canvas tab was
    // still empty and off the stage. walkthrough.start puts the canvas on the stage alone; step 1 waits for it to say
    // ready (bounded: then it plays as before, by address if it must)
    if (w.canvas && deps.canvasReady && deps.canvasInfo?.(w.canvas)?.status !== 'ready') {
      const t0 = Date.now(); const ms = ctx.canvasReadyMs ?? CANVAS_READY_MS;
      const ok = await Promise.race([deps.canvasReady(w.canvas, ms), w.wake.then(() => null)]);
      if (ok !== null) emit(w, ok ? `its canvas ${w.canvas} is ready (${Date.now() - t0} ms)` : `its canvas ${w.canvas} not ready after ${Math.round(ms / 1000)} s: step 1 goes anyway`, { canvas: w.canvas, ready: !!ok });
      if (ok) warmFirst(w); // (its warm-up before had no canvas to go to)
    }
    // B136: the first page's warm-up (Marver 0.47.1's prepare answers once it is loaded) is awaited, bounded, so the first
    // play lands at once instead of over a loading frame
    if (w.warming) { await Promise.race([w.warming, w.wake, sleep(ctx.warmWaitMs ?? WARM_WAIT_MS)]); w.warming = null; }
    while (cur === w && !ended(w)) {
      if (!ctx.live()) { w.status = 'stopped'; w.why = 'the room ended'; break; }
      if (w.status === 'paused' || w.status === 'waiting') { touchFloor(ctx, w.by); await held(w); continue; }
      w.pausedAt = null; w.nudgedAt = null; // (playing again: the next pause is a new one, B272; a yes is for its own pause)
      if (ctx.floor?.to !== w.by && !staging()) {
        const g0 = w.gen;
        const got = await holdFloor(ctx, w.by, w.why || 'a walkthrough', { waitMs: ctx.floorWaitMs, answers: answersOf(w) });
        // review P1: a stop, a pause or a move while it waited for the floor stands: never a line after a stop
        if (cur !== w || ended(w)) break;
        if (!got) { if (w.status === 'playing') pauseNow(w, 'the floor is busy'); continue; }
        if (g0 !== w.gen || w.status !== 'playing') continue;
      }
      const g = w.gen; const i = w.at; const s = w.steps[i];
      // B273 review (P2): however it got here (on its own, next, resume, goto), entering a step schedules the panel
      if (w.entered !== `${i}:${s?.seam || ''}`) { w.entered = `${i}:${s?.seam || ''}`; stepped(w); }
      (w.visited ??= new Set()).add(i); // (B269 review: what was shown stays, wherever the cursor goes after)
      const moved = () => g !== w.gen || cur !== w;
      // B127: a move (back, goto, ...) puts its page on screen again, whatever the canvas shows now; a step that shows
      // nothing of its own (an inserted answer) shows the page it belongs to, the last one before it
      const jump = w.move && !w.move.done && w.move.gen === g ? w.move : null;
      const v = s.drive || s.show ? s : jump ? visualAt(w, i)?.step || null : null;
      let r = 'none';
      if (v?.drive) {
        // review r1: a back, goto or device change replays the page itself (its frame), never a relative command
        const forced = !!jump && FORCED.has(jump.op);
        const cmd = forced ? replayOf(w, v, jump.op) : null;
        if (forced && !cmd.steps) { w.lastError = { code: 'no-frame', message: cmd.why }; r = 'fallback'; }
        else r = await driveStep(w, i, v, moved, { force: forced, steps: cmd?.steps, onShown: () => jump && landedMove(w, jump, 'address') });
        if (moved()) continue;
      } else if (v?.show) {
        const sh = await deps.show(w.by, v.show, { asked: w.asked, reason: `${nameOf(w.by)}'s walkthrough, step ${i + 1}` }).catch((e) => { emit(w, `step ${i + 1} show failed: ${e.message}`); return { ok: false, error: e.message }; });
        if (moved()) continue;
        r = sh?.ok === false || sh?.applied === false ? 'fallback' : 'address';
        if (r === 'fallback') w.lastError = { code: 'show', message: String(sh?.error || 'the show was refused') };
        else v.shownKey = `show:${label(v.show)}`;
      }
      if (jump) {
        landedMove(w, jump, r);
        // review r1: a move that did not land is never narrated, and the tour stays where the canvas really is: the
        // same words again retry the same move
        if (!jump.result?.landed) {
          if (w.status !== 'paused') pauseNow(w, `the canvas did not move (${jump.result?.why || 'not shown'})`, { held: true });
          w.at = jump.from; push(w); continue;
        }
        // B156: back and goto land on a page already presented in silence, and wait there
        // (review: a line he heard, not one only issued: a dropped clip is presented again)
        if (jump.silent && r !== 'none' && (!s.say || w.heard.has(i))) {
          w.status = 'waiting'; w.why = null;
          // S21 B294 (19 Dec 16:46:57 to 16:47:12): a goto to the cover, whose line he had cut, landed in silence and "Go
          // for it" went on to slide 2: the cover line was never said. A page landed in silence whose line he never heard
          // to its end is presented with its line on his go (resume); one he heard in full goes on as before (B156)
          // (S21 review P2: what was said to its end belongs to the step and its line, not to a position: inserts, removals
          // and a new line move or reset it with the step)
          w.quietStep = s.say && !saidFull(s) ? s : null; push(w);
          emit(w, `on step ${i + 1} in silence: waits for ${human()} (${w.quietStep ? 'continue says its line, which was cut; next goes on' : 'next, continue, or "say that again"'})`, { silent: jump.op, ...(w.quietStep ? { unsaid: true } : {}) }); // (no op: the move's own outcome is its record)
          continue;
        }
      } else if (r === 'paused') continue;
      // B282: staged: the first page is on screen, no line; the tour waits for his go with the floor free
      if (staging()) {
        // (S20 review P2: only a page that landed is staged; one that did not waits to be tried again, and says so)
        if (r === 'fallback') {
          pauseNow(w, `the staged page did not land (${w.lastError?.code || 'not shown'}): say start or continue to try again`);
          continue;
        }
        w.stage.shown = true; w.stage.at = i;
        if (w.stage.go) { // (S20 review P2: his go came while the page was still landing: it presents now)
          w.pace = w.stage.pace; w.stage = null; w.to = w.by;
          emit(w, `the go came while the page landed: presents ${where(w)} with its line, pace ${w.pace}`, { op: 'pace', pace: w.pace, staged: false });
          if (ctx.floor?.to !== w.by) continue; // (the floor first: the loop takes it, then says this step's line)
        } else {
          w.status = 'waiting'; w.why = 'staged'; push(w);
          emit(w, r === 'none' && !v ? `staged on ${where(w)}: it has no page of its own; waits for ${human()}'s go` : `staged on ${where(w)}: on screen, silent; waits for ${human()}'s go`, { op: 'staged', page: r !== 'none' || !!v });
          if (ctx.floor?.to === w.by) releaseFloor(ctx, 'a staged walkthrough waits for the go');
          continue;
        }
      }
      // (S20 review P2: an answer said before the go is not said again after it)
      if (s.preStart && !w.stage && w.played.has(i) && !jump) {
        if (i >= w.steps.length - 1) { w.status = 'done'; break; }
        w.at = i + 1; push(w); continue;
      }
      if (v?.show && s.say) { await Promise.race([sleep(paintMs()), w.wake]); if (moved()) continue; }
      if (s.say) {
        let url = await Promise.race([w.clips[i], w.wake.then(() => undefined)]);
        if (moved()) continue;
        if (url && deps.broken?.(url)) { emit(w, `step ${i + 1}: its audio broke off, rendering it again`); url = null; }
        if (url && w.played.has(i)) url = await deps.clone(url).catch(() => null); // a replay: its own clip
        if (!url) url = await deps.render(w.by, s.say).catch(() => null);
        if (moved()) continue;
        // never start a line into the human's sentence: their turn may pause the tour (B16)
        while (!moved() && humanMidTurn(ctx)) await Promise.race([sleep(100), w.wake]);
        if (moved()) continue;
        if (url) {
          const prev = w.issued.get(i);
          const again = !!prev && !heard(prev); // the same line, never heard: audio again, not a second "said aloud"
          w.played.add(i); w.issued.set(i, url); w.playing = url; (w.urls ??= new Set()).add(url); push(w);
          // B287 with B288: a cut line nobody heard, said again by its copy, is the same utterance (retry_of), its old clip retired
          const redo = s.replayUrl && !heard(s.replayUrl) ? s.replayUrl : null;
          if (redo) { forgetClips(ctx, [redo]); s.replayUrl = null; }
          // (S21 review P2: `step` tells the app this is the tour's own line, a presentation step, never held on his voice)
          deps.issue(w.by, s.say, url, { step: true, ...(again || redo ? { again: true } : {}), ...(redo ? { retry_of: redo } : {}), ...(s.answers ? { answers: s.answers } : {}) });
          prepareNext(w, i);
          const woken = w.wake.then(() => 'control');
          let waiting = waitClip(ctx, url, ctx.clipWaitMs);
          let fate = await Promise.race([waiting, woken, sleep(ctx.stepStartMs ?? STEP_START_MS).then(() => 'check')]);
          if (fate === 'check') {
            // B288: its line has not started: sent again once (the same clip: a tab that has it queued never plays it
            // twice), or rendered again when its audio broke. Not while he is talking: the app holds lines for him
            if (!moved() && !clipSeen(url) && !humanMidTurn(ctx)) {
              const broke = !!deps.broken?.(url);
              // (review: a stop or a move during a slow render goes at once; he may have begun talking meanwhile)
              const next = broke ? await Promise.race([Promise.resolve(deps.render(w.by, s.say)).catch(() => null), woken.then(() => null)]) : url;
              if (!moved() && next && !humanMidTurn(ctx)) {
                emit(w, `step ${i + 1}: its line had not started ${Math.round((ctx.stepStartMs ?? STEP_START_MS) / 100) / 10} s after it was sent: ${broke ? 'rendered again' : 'sent again'}, once (B288)`, { late: true, step: i + 1, again: next === url ? 'sent' : 'rendered' });
                if (next !== url) {
                  // a new clip of the same line: the record keeps one utterance (retry_of), the old clip is retired
                  const old = url; forgetClips(ctx, [old]); url = next; w.issued.set(i, url); w.playing = url; w.urls.add(url); push(w); waiting = waitClip(ctx, url, ctx.clipWaitMs);
                  deps.issue(w.by, s.say, url, { step: true, again: true, retry_of: old, ...(s.answers ? { answers: s.answers } : {}) });
                } else deps.issue(w.by, s.say, url, { step: true, resend: true, ...(s.answers ? { answers: s.answers } : {}) }); // the app's say only: no second VOICE
              }
            }
            fate = moved() ? 'control' : await Promise.race([waiting, woken]);
          }
          w.playing = null;
          // B156 review: what he heard (played, or cut while he talked over it; any other fate by the clip's own record)
          if (fate === 'played' || fate === 'cut' || (fate !== 'dropped' && heard(url))) w.heard.add(i);
          if (fate === 'played') { s.saidFull = s.say; if (s.origin) s.origin.saidFull = s.origin.say; } // (S21 B294: said to its end; a B287 copy said in full says its original too)
          if (moved() || fate === 'control') continue;
          // the human talked over it (900 ms of speech cuts a clip): the tour stops on this step and listens
          if (fate === 'cut' && deps.broken?.(url)) { pauseNow(w, 'the line\'s audio broke off'); continue; }
          if (fate === 'cut') { pauseNow(w, `${ctx.names?.human || 'the human'} cut in`, { held: true }); w.holdKind = 'cut'; continue; }
          if (fate === 'dropped') { pauseNow(w, 'the line was not played'); continue; }
        } else emit(w, `step ${i + 1}: no audio, skipped its line`);
      }
      if (moved()) continue;
      // B273: a panel seam after this step (working mode, a panel in the room): the winners speak before the tour goes on
      if (w.steps[i]?.panel && deps.seam && !(w.seamed ??= new Set()).has(w.steps[i].seam) && deps.seamWanted?.(w.by) !== false) {
        w.seamed.add(w.steps[i].seam);
        if (!(await seamAt(w, i, w.steps[i].seam))) continue;
        if (moved()) continue;
      }
      if (i >= w.steps.length - 1) { w.status = 'done'; break; }
      // B155 (15:01:12 to 15:02:26, it waited 70 s): the answer to his question is said; a tour that played on its own
      // plays on after it, unless he held the page himself (a stop, a back, a page, a device)
      if (s.answerEnd) {
        delete s.answerEnd;
        if (w.pace === 'wait' && w.held && w.heldFrom === 'auto' && !HARD_HOLD.has(w.holdKind)) {
          w.held = false; w.pace = 'auto'; w.heldFrom = null;
          emit(w, 'pace auto again: the answer is said, the tour plays on', { op: 'pace', pace: 'auto', after: 'answer' });
        }
      }
      // review: an answer of several lines is one answer: its lines follow each other, whatever the pace
      const inAnswer = !!s.answerPart && w.steps[i + 1]?.answerPart === s.answerPart;
      if (w.pace === 'wait' && !inAnswer) { w.status = 'waiting'; w.why = null; push(w); continue; }
      // B147: "pause a few seconds after each frame": a beat for him to react before the next page
      if (w.gap > 0 && s.say && !inAnswer) {
        w.gapping = true; // (review: a reload in the beat never says this step again: the next step sends its page)
        await Promise.race([sleep(w.gap * 1000), w.wake]); w.gapping = false;
        if (moved()) continue;
        if (w.pace === 'wait') { w.status = 'waiting'; w.why = null; push(w); continue; } // (switched to wait in the beat)
      }
      // B155 (16:08:29, "Stop here."): the tour's own next step never starts into his sentence (a scroll sent as he spoke
      // landed after his stop paused the tour). It waits on this page, the cursor too (review: a "next" or a question
      // in it is about the page he sees); a move he asks for goes at once
      while (!moved() && humanMidTurn(ctx)) await Promise.race([sleep(100), w.wake]);
      if (moved()) continue;
      if (i >= w.steps.length - 1) { w.status = 'done'; break; } // (review P2: steps removed during the beat)
      w.at = i + 1; push(w);
    }
  }
  // ---------- B107: a step that drives the canvas ----------
  const tabOf = (s) => (typeof s.show === 'string' ? s.show : s.show?.tab) || undefined;
  const human = () => ctx.names?.human || 'the human';
  /** B136: what the canvas says it sends besides answers (Marver's ready.events): feature-tested, never by version */
  const canvasHas = (tab, ev) => !!deps.canvasInfo?.(tab)?.events?.includes(ev);
  /** B160 (15 Dec test: the canvas UI and the comment pins hidden by default, by the room): the first page a tour
   *  drives on a canvas that has the `ui` step goes with `ui all:false` before it, unless he brought the UI back in this
   *  tour or the step sets the UI itself. Review: once per canvas document (a reload shows the UI again: hidden anew);
   *  a read is no page (it never uses up the hide); the hide is owned as soon as it is sent (a re-plan before its
   *  answer still takes it over) -> { steps, hide } */
  function hideFirst(w, steps, tab) {
    const has = deps.canvasInfo?.(tab)?.steps; const key = tab || '?';
    w.uiChecked ??= new Set();
    if (w.uiChecked.has(key) || !Array.isArray(has) || !has.length) return { steps, hide: false }; // (not ready yet: its next page asks again)
    if (!steps.length || steps.every((x) => READ_STEPS.has(x.do))) return { steps, hide: false };
    w.uiChecked.add(key);
    if (w.uiHidden === key || w.uiBack || w.person || steps.some((x) => x.do === 'ui') || !has.includes('ui')) return { steps, hide: false };
    if (typeof w.uiHidden === 'string' && w.uiHidden !== key) restoreUi(w); // (a canvas left behind gets its UI back)
    w.uiHidden = tab || true;
    return { steps, hide: true };
  }
  /** The tour that holds what a replaced tour hid (B160): the one that replaced it, while it runs */
  const heir = (w) => { let h = w; for (let k = 0; k < 20 && h.replacedBy; k++) h = h.replacedBy; return h; };
  /** The steps as sent: once the human brought the UI back, the tour never hides it again */
  const stepsFor = (w, steps) => (!w.uiBack ? steps : steps.map((x) => (x.do === 'ui' && x.all === false ? (({ all: _a, ...rest }) => rest)(x) : x)).filter((x) => x.do !== 'ui' || Object.keys(x).length > 1));
  /** What an answer says about the UI the tour hid. Only the steps it applied count (`done`), and the state it reports:
   *  a hide that landed before a later step failed is still a hide to give back (review r1) */
  function noteUi(w, steps, a, tab) {
    if (!a) return;
    const applied = a.ok ? steps : steps.slice(0, Math.max(0, Number(a.done) || 0));
    const set = applied.filter((x) => x.do === 'ui' && x.all !== undefined).map((x) => x.all).pop();
    const all = a.state?.ui?.all;
    if (set === false || (all === false && steps.some((x) => x.do === 'ui' && x.all === false))) w.uiHidden = tab || w.uiHidden || true;
    else if (set === true) w.uiHidden = null;
    // a canvas older than 0.47.1 says nothing when he brings the UI back: inferred from its state (0.47.1 sends `ui`)
    else if (w.uiHidden && all === true && !canvasHas(tab, 'ui')) { w.uiHidden = null; w.uiBack = true; emit(w, `${human()} brought the canvas UI back: the tour keeps it`); }
  }
  /** The address a step not driven is shown at, on the canvas pinned for that step (review r1: never another one's) */
  const addressOf = (s, pin) => {
    if (s.show && typeof s.show === 'object') return s.show;
    const url = fallbackUrl(s.drive, pin?.url);
    return url ? { url, tab: pin.id } : typeof s.show === 'string' ? s.show : null;
  };
  /** -> 'address' (shown by its address), 'fallback' (not shown: nothing to show, not asked, or the show failed), 'moved' */
  async function byAddress(w, i, s, pin, a, moved, onShown = null) {
    const show = addressOf(s, pin);
    w.lastError = a.error || null;
    emit(w, `step ${i + 1}: the canvas did not land it (${a.error?.code || 'failed'}${a.error?.message ? `: ${oneLine(a.error.message, 100)}` : ''}), ${show ? (w.asked ? 'shown by its address' : 'its address offered (not asked to see it)') : 'nothing to show by address'}`, { fallback: true, code: a.error?.code || null });
    if (!show) return 'fallback';
    const r = await deps.show(w.by, show, { asked: w.asked, reason: `${nameOf(w.by)}'s walkthrough, step ${i + 1}` }).catch((e) => { emit(w, `step ${i + 1} show failed: ${e.message}`); return { ok: false }; });
    if (moved()) return 'moved';
    const shown = w.asked && r?.ok !== false && r?.applied !== false;
    if (shown) { s.shownKey = `show:${typeof show === 'string' ? show : show.url}`; onShown?.(); } // on screen now: a move waiting on it is done (the paint wait is the line's)
    if (s.say) { await Promise.race([sleep(paintMs()), w.wake]); if (moved()) return 'moved'; }
    return shown ? 'address' : 'fallback';
  }
  /** B127: a desktop page plays at Fill Window (`device: "fill"`) unless the step names a device; a phone or tablet frame,
   *  and a slide, keep their own size; a device named in the tour (a step, the agent's own drive, his "fill window")
   *  sticks for the later pages that name none. */
  function withDevice(w, steps, pin) {
    const tab = pin?.id;
    const st = deps.canvasInfo?.(tab)?.state || null;
    // B136: a canvas that sends `ui` keeps the device in use when a play names none (Marver 0.47.1)
    const sticky = canvasHas(tab, 'ui');
    const out = steps.map((x) => {
      if (x?.do !== 'play') return x;
      if (w.device && w.deviceAt === w.at) return { ...x, device: w.device }; // chosen on this very page (his "fill window")
      // B136: he picked his own device or brought the UI back (`ui {by: "person"}`): the tour never changes his device
      // again (only his own ask, above, does)
      if (w.person) return x.device ? (({ device: _d, ...rest }) => rest)(x) : x;
      if (x.device) { w.device = x.device; w.deviceAt = null; return x; }
      if (typeof x.frame !== 'string') return x;
      const kind = x.as === 'slides' ? 'slide' : deps.frameKind?.(pin?.url, x.frame) ?? guessKind(x.frame);
      // B160: a phone screen (its frame's viewport, one the canvas marks phone) is shown in a phone: device mobile, never
      // its own tall viewport shrunk to the window ("it should be in a proper phone frame")
      // (review: the canvas's phone mark decides, whatever its width heuristic says; frameInfo excludes slides)
      if (x.as !== 'slides' && deps.framePhone?.(pin?.url, x.frame)) return { ...x, device: PHONE_DEVICE };
      if (kind === 'own' || kind === 'slide') {
        // review: a canvas that keeps the device would play a phone frame or a slide at the Fill Window the page before
        // chose: a phone frame names its own viewport, else (a slide, a viewport not known) the play starts from the
        // canvas (an exit first), where Marver takes the frame's own
        if (!sticky) return x;
        const own = kind === 'own' ? deps.frameViewport?.(pin?.url, x.frame) || null : null;
        return own ? { ...x, device: own } : { ...x, ownSize: true };
      }
      if (kind === 'desktop' || w.device || x.as === 'prototype' || x.as === 'focus') return { ...x, device: w.device || 'fill' };
      return x; // not known: Marver's own choice
    });
    // review: the device and the mode are followed through the command (an exit, an open or a reset leaves play; each play
    // sets them), so a play is sent without its device only when the canvas is in play at that very device right then;
    // a play that wants its own size goes from the canvas
    let dev = st?.device ?? null; let inPlay = !!st?.mode && st.mode !== 'canvas'; const res = [];
    for (const x of out) {
      if (x?.do === 'exit' || x?.do === 'open' || x?.do === 'reset') { inPlay = false; dev = null; res.push(x); continue; }
      if (x?.do !== 'play') { res.push(x); continue; }
      if (x.ownSize) {
        const { ownSize: _o, ...rest } = x;
        if (inPlay && dev && dev !== 'slide') res.push({ do: 'exit' });
        res.push(rest); inPlay = true; dev = null; continue; // its own size: not known here
      }
      if (sticky && x.device && inPlay && dev === x.device && !(w.deviceAt === w.at && w.device)) { const { device: _d, ...rest } = x; res.push(rest); }
      else res.push(x);
      dev = x.device ?? (sticky && inPlay ? dev : null); inPlay = true;
    }
    return res;
  }
  /** -> 'shown' (on screen: speak now), 'address' or 'fallback' (see byAddress), 'paused', or 'moved' (a control came).
   *  force (B127, a back or goto): sent again even if the tour already put it there, unless it clicks or types */
  async function driveStep(w, i, s, moved, { force = false, steps: replay = null, onShown = null } = {}) {
    // the canvas is pinned for the whole step, retries and fallback included (review r1)
    const pin = deps.canvasOf?.(tabOf(s)) || null; const tab = pin?.id || tabOf(s);
    // a background answer nobody asked to see never moves his canvas: its step is offered by address, as any show (review r1)
    if (!w.asked) return byAddress(w, i, s, pin, { error: { code: 'not-asked', message: 'not asked to see it' } }, moved, onShown);
    // already on screen and not moved since (a line paused by his question, then resumed): never sent twice (review r1:
    // a `next`, a click or a type would happen again); a forced replay is absolute (replayOf), so it may go again
    if (w.landed === s && w.landedEpoch === w.handEpoch && !force) {
      // review: landed but never seen (a pause came while it waited for sight): the wait goes on before its line
      if (w.landedVisible === false && (await sight(w, i, tab, moved)) === 'moved') return 'moved';
      // (B271 review: a scroll that landed while the tour was paused still settles before its line)
      if (s.scrollPending && (await scrollRest(w, i, { resumed: true }, tab, moved, s)) === 'moved') return 'moved';
      return 'shown';
    }
    // B155 review: this step's own move is still on its way (sent, then his pause, now his continue): its answer is
    // awaited, never the move sent a second time
    const pm = w.pendingMove;
    if (pm && pm.s === s && pm.a === undefined && !force) {
      const a0 = await Promise.race([pm.p, w.wake.then(() => null)]);
      if (moved()) return 'moved';
      if (a0?.ok) {
        if (a0.tab) w.drives.add(a0.tab);
        w.landed = s; w.landedEpoch = w.handEpoch; w.landedVisible = a0.visible !== false; noteShown(s, pm.steps, a0.state);
        if (w.landedVisible === false && (await sight(w, i, a0.tab || tab, moved)) === 'moved') return 'moved';
        if (typeof a0.settled === 'boolean') s.scrollPending = false;
        else if (s.scrollPending && (await scrollRest(w, i, a0, a0.tab || tab, moved, s)) === 'moved') return 'moved';
        return 'shown';
      }
    }
    const first = hideFirst(w, stepsFor(w, replay || s.drive), tab);
    let steps = withDevice(w, first.steps, pin);
    if (first.hide) { const both = [{ do: 'ui', all: false }, ...steps]; if (checkSteps(both).length) first.alone = true; else steps = both; }
    const alive = () => !moved();
    const send = (st, { probe = false } = {}) => {
      const p = Promise.resolve().then(() => deps.drive(w.by, st, { tab, timeout: TOUR_DRIVE_MS, alive })).catch((e) => ({ ok: false, error: { code: 'failed', message: e.message } }));
      // an answer that comes after the tour moved on or ended still says what it did to the UI (review r1); a tour that
      // replaced this one gives it back at its own end (B160)
      p.then((a) => { const h = heir(w); noteUi(h, st, a, a?.tab || tab); if (h.released && !h.uiTimer) restoreUi(h); });
      // B155: a move that was already on its way when he paused the tour landed anyway: it is that step's page now, so
      // his "continue" says the line on it and never sends the move a second time (a scroll twice). Only the step's own
      // move counts (review: never a state read, nor the UI alone)
      if (!probe) {
        const mv = { s, i, p, steps: st, a: undefined }; w.pendingMove = mv;
        if (st.some((x) => x.do === 'scroll')) s.scrollPending = true; // B271: settled (or let go) before its line
        p.then((a) => {
          mv.a = a ?? null;
          if (w.pendingMove === mv) w.pendingMove = null;
          if (a?.ok && cur === w && w.at === i && (w.status === 'paused' || w.status === 'waiting') && w.landed !== s) {
            w.landed = s; w.landedEpoch = w.handEpoch; w.landedVisible = a.visible !== false; noteShown(s, st, a.state);
            emit(w, `step ${i + 1}: a move on its way when the tour paused landed: it stays this step's page`, { late: true });
          }
        });
      }
      return Promise.race([p, w.wake.then(() => null)]);
    };
    // B160 review: a hide that cannot go in the page's own command (12 steps at most, a read alone) goes just before it
    if (first.alone) { const h = await send([{ do: 'ui', all: false }], { probe: true }); if (moved() || !h) return 'moved'; }
    let a = steps.length ? await send(steps) : { ok: true, visible: true };
    if (moved() || !a || a.error?.code === 'cancelled') return 'moved';
    if (a.error?.code === 'off-stage' && pin) { // ready, but not the canvas he sees: brought on stage (a show, same rules), then once more
      const r = await deps.show(w.by, pin.id, { asked: w.asked, reason: `${nameOf(w.by)}'s walkthrough, step ${i + 1}` }).catch(() => null);
      if (moved()) return 'moved';
      if (r?.ok && r.applied !== false) { a = await send(steps); if (moved() || !a || a.error?.code === 'cancelled') return 'moved'; }
    }
    // B127: a device the canvas does not have: the tour forgets it and plays the page at its own size; that answer then
    // goes through the same rules as any (his typing, his hand, the address) (review r1)
    if (a.error?.code === 'bad' && /device/i.test(a.error?.message || '') && steps.some((x) => x.do === 'play' && x.device)) {
      emit(w, `step ${i + 1}: ${a.error.message}; ${w.device ? `device ${w.device} dropped` : 'played at its own size'}`, { device: null });
      w.device = null; w.deviceAt = null;
      steps = steps.map((x) => (x.do === 'play' && x.device ? (({ device: _d, ...rest }) => rest)(x) : x));
      a = await send(steps); if (moved() || !a || a.error?.code === 'cancelled') return 'moved';
    }
    // B131: his scroll interrupted the move: once his wheel has settled, what had not landed goes again, the tour neither
    // paused nor cut. Only what names its page (a play, go or open of a frame): a step already applied (`done`) is
    // never sent twice, and a relative one (next, a click, typing) is not guessed at: that pauses, as his hand does.
    // The steps from here on are what is left (review: the answer to the retry goes through his typing and his hand
    // as any answer does)
    const left = steps.slice(Math.max(0, Number(a.error?.done ?? a.done) || 0));
    if (a.error?.code === 'interrupted' && a.error.input === 'wheel' && left.length && left.some(ABSOLUTE) && left.every((x) => ABSOLUTE(x) || x.do === 'ui')) {
      await Promise.race([sleep(ctx.wheelMs ?? WHEEL_MS), w.wake]); if (moved()) return 'moved';
      steps = left;
      a = await send(steps); if (moved() || !a || a.error?.code === 'cancelled') return 'moved';
    }
    if (a.error?.code === 'held') { // words not sent, or a capture
      emit(w, `step ${i + 1}: ${human()} is typing on the canvas, the step waits`, { held: true });
      const end = Date.now() + (ctx.heldMs ?? HELD_MS);
      if (canvasHas(tab, 'held') && deps.canvasUntil) {
        // B136: the canvas says when it is free (`held {held: null}`): wait for that, then send once more
        const free = await Promise.race([deps.canvasUntil(tab, 'free', ctx.heldMs ?? HELD_MS), w.wake.then(() => null)]);
        if (moved() || free === null) return 'moved';
        if (free) { a = await send(steps); if (moved() || !a) return 'moved'; }
      } else {
        // an older canvas: read its state about once a second, never resend in a loop
        while (Date.now() < end) {
          await Promise.race([sleep(ctx.heldPollMs ?? 1000), w.wake]); if (moved()) return 'moved';
          const r = await send([{ do: 'state' }], { probe: true }); if (moved() || !r) return 'moved';
          if (r.ok && !r.state?.held) { a = await send(steps); if (moved() || !a) return 'moved'; break; }
          if (!r.ok) break;
        }
      }
      if (a.error?.code === 'held') { w.lastError = a.error; pauseNow(w, `${human()} is typing on the canvas`, { held: true }); return 'paused'; }
    }
    if (a.ok) {
      if (a.tab) w.drives.add(a.tab);
      w.landed = s; w.landedEpoch = w.handEpoch; w.landedMs = a.ms ?? null; w.landedVisible = a.visible !== false;
      noteShown(s, steps, a.state);
      // B193: a canvas that settles (Marver 0.48) answered once the slide was still; false: its settle wait ran out first
      // (at most 4 s, never past the command's timeout less 250 ms: a slow load uses some of it)
      if (a.settled === false) emit(w, `step ${i + 1}: not still when the canvas's settle wait ran out: the line plays`, { settled: false });
      // B271: a scroll carries no settled: the line waits for the view to stop moving
      if (typeof a.settled === 'boolean') s.scrollPending = false;
      else if (steps.some((x) => x.do === 'scroll') && (await scrollRest(w, i, a, a.tab || tab, moved, s)) === 'moved') return 'moved';
      if (a.visible === false && canvasHas(a.tab || tab, 'visibility') && deps.canvasUntil) {
        if ((await sight(w, i, a.tab || tab, moved)) === 'moved') return 'moved';
      } else if (a.visible === false) emit(w, `step ${i + 1}: on the canvas, not in sight (the room's page is behind another window, or something covers the canvas)`, { visible: false });
      return 'shown';
    }
    // his own input: never show anything over it (review r1)
    if (a.error?.code === 'interrupted' || a.error?.code === 'hand') { if (a.tab) w.drives.add(a.tab); w.lastError = a.error; pauseNow(w, `${human()} moved the canvas`, { held: true }); return 'paused'; }
    // not driven (an older Marver, a refusal, no answer in time, a frame it could not show): the address, as before
    return byAddress(w, i, s, pin, a, moved, onShown);
  }
  /** B271: after a scroll, read the canvas's state (its `view`: where it is scrolled to, and how tall) until two reads
   *  agree, the scroll's own answer the first; at most SCROLL_SETTLE_MS, then the line plays as before. A canvas whose
   *  state cannot be read (an older Marver, no view) plays at once. -> true (landed), false (not known or still
   *  moving), 'moved' (a control came) */
  async function scrollRest(w, i, a, tab, moved, s = w.steps[i]) {
    const r0 = await scrollSettle(w, i, a, tab, moved);
    if (r0 !== 'moved' && s) s.scrollPending = false; // (review: a pause in the middle keeps it pending for the resume)
    return r0;
  }
  async function scrollSettle(w, i, a, tab, moved) {
    const key = (st) => (st?.view && Number.isFinite(st.view.top) ? `${Math.round(st.view.top)}|${st.view.height ?? ''}` : null);
    if (!deps.drive) return false;
    const t0 = Date.now(); const cap = ctx.scrollSettleMs ?? SCROLL_SETTLE_MS; let reads = 0;
    const left = () => cap - (Date.now() - t0);
    const DEADLINE = Symbol('deadline');
    // (review P2: the cap holds through every read too: a slow canvas never keeps the line past it)
    const read = async () => {
      const ms = left(); if (ms <= 0) return DEADLINE;
      const r = await Promise.race([Promise.resolve().then(() => deps.drive(w.by, [{ do: 'state' }], { tab, timeout: Math.max(100, Math.min(1000, Math.round(ms))), quiet: true, alive: () => !moved() })).catch(() => null), w.wake.then(() => null), sleep(ms).then(() => DEADLINE)]);
      return r;
    };
    let prev = key(a?.state);
    if (prev === null && !a?.resumed) return false; // a canvas with no view (older than 0.48): the line plays at once
    if (prev === null) { // a scroll that landed while the tour was paused: its view now is the first read
      const r = await read(); if (moved()) return 'moved';
      if (r === DEADLINE) return false;
      prev = r?.ok ? key(r.state) : null;
    }
    if (prev === null) return false;
    while (left() > 0) {
      await Promise.race([sleep(Math.min(ctx.scrollPollMs ?? SCROLL_POLL_MS, Math.max(0, left()))), w.wake]); if (moved()) return 'moved';
      const r = await read();
      if (moved()) return 'moved';
      if (r === DEADLINE) break;
      reads += 1;
      const k = r?.ok ? key(r.state) : null;
      if (k === null) return false;
      if (k === prev) {
        if (reads > 1) emit(w, `step ${i + 1}: the scroll landed after ${Date.now() - t0} ms more: now its line`, { scroll: 'landed', ms: Date.now() - t0 });
        return true;
      }
      prev = k;
    }
    emit(w, `step ${i + 1}: the scroll was still moving after ${cap} ms: the line plays`, { scroll: 'moving', ms: cap });
    return false;
  }
  /** B272: when the room last heard anyone (a line, a clip, his speech or words), or now while someone speaks */
  function lastSound() {
    if (ctx.humanTalkingAt || humanMidTurn(ctx)) return Date.now();
    let t = Math.max(ctx.lastHuman?.at || 0, 0);
    const rec = ctx.bus.recent || [];
    for (let k = rec.length - 1, seen = 0; k >= 0 && seen < 400; k--, seen++) {
      const e = rec[k];
      if (!['VOICE', 'SAY', 'CLIP', 'STT', 'VAD'].includes(e.tag)) continue;
      const at = e.at ?? Date.parse(e.ts || '');
      if (!Number.isFinite(at)) continue;
      // a clip that started and has no fate yet is still playing (bounded: a lost fate never blocks for long)
      if (e.tag === 'CLIP' && e.data?.status === 'started' && Date.now() - at < 30_000 && !rec.slice(k + 1).some((x) => x.tag === 'CLIP' && x.data?.url === e.data.url)) return Date.now();
      if (e.tag === 'VAD' && /started/.test(e.text || '') && Date.now() - at < 15_000 && !rec.slice(k + 1).some((x) => x.tag === 'VAD')) return Date.now();
      t = Math.max(t, at); break;
    }
    return t;
  }
  /** B272: a paused or waiting tour waits for him; if nobody speaks for NUDGE_MS, the presenter says one short line, once
   *  per pause: "Shall I continue?". Not while someone else holds the floor, he is talking, a clip plays, or his ask to
   *  the presenter made in this pause is still open (its answer is the acknowledgement; once said, the tour waits
   *  again, and that wait is the pause the line is for) */
  async function held(w) {
    const wake = w.wake; // (a poke resolves this one: never wait on the next)
    const ms = ctx.nudgeMs ?? NUDGE_MS;
    if (!w.pausedAt) { w.pausedAt = Date.now(); w.nudged = false; w.nudgedAt = null; }
    if (w.nudged || !(ms > 0) || !deps.render || !deps.issue) return wake;
    const g = w.gen;
    const still = () => cur === w && w.gen === g && (w.status === 'paused' || w.status === 'waiting') && !w.nudged;
    const made = new Map(); // text -> its clip, rendered once
    while (still()) {
      // (review P1: every condition again on every turn of the wait, and once more just before the clip goes out)
      if (!nudgeAllowed(w)) { await Promise.race([wake, sleep(500)]); continue; }
      const quiet = Date.now() - Math.max(w.pausedAt, lastSound());
      if (quiet < ms) { await Promise.race([wake, sleep(Math.min(ms - quiet + 20, 1000))]); continue; }
      // he said something in this pause that nobody answered: it is acknowledged first
      const spoke = (ctx.lastHuman?.at || 0) > w.pausedAt && !(ctx.bus.recent || []).some((e) => e.tag === 'VOICE' && e.src === w.by && (e.at ?? Date.parse(e.ts || '')) > ctx.lastHuman.at);
      const text = spoke ? `Noted. ${NUDGE_LINE}` : NUDGE_LINE;
      // (review P1: a move, a resume or a stop during the render goes at once)
      if (!made.has(text)) made.set(text, Promise.resolve().then(() => deps.render(w.by, text)).catch(() => null));
      const url = await Promise.race([made.get(text), wake.then(() => null)]);
      if (!still()) break;
      if (!url) { made.delete(text); await Promise.race([wake, sleep(1000)]); continue; }
      if (!nudgeAllowed(w) || Date.now() - Math.max(w.pausedAt, lastSound()) < ms - 50) continue; // (not said: the wait goes on)
      w.nudged = true; w.nudgedAt = Date.now(); w.nudgeUrl = url;
      emit(w, `waits on step ${w.at + 1} after ${Math.round((Date.now() - w.pausedAt) / 1000)} s of quiet: "${text}" (once per pause)`, { nudge: true });
      (w.urls ??= new Set()).add(url); // (B290)
      deps.issue(w.by, text, url, { nudge: true });
      // (review P2: tracked until its clip's fate, so a move or a stop cancels it like any line of the tour)
      Promise.resolve(waitClip(ctx, url, ctx.clipWaitMs)).then(() => { if (w.nudgeUrl === url) w.nudgeUrl = null; }).catch(() => {});
      break;
    }
    return wake;
  }
  /** B272: may the presenter say "Shall I continue?" now: not in quiet mode nor while recording (B286: no room nudges
   *  while recording; a presentation that is not recorded still asks), not while someone else holds the floor or anyone is speaking (the host's realtime voice
   *  too), and not while his ask to the presenter made in this pause is open */
  function nudgeAllowed(w) {
    if (isQuiet(ctx) || recording()) return false;
    if (w.why === 'staged' || w.stage) return false; // (B282: a staged deck waits in silence for his go)
    if (w.why === 'the panel') return false; // (B273: at a panel seam the panel has the floor, nobody asks to go on)
    if (ctx.floor?.to && ctx.floor.to !== w.by) return false;
    if (ctx.rtState?.speaking || ctx.humanTalkingAt || humanMidTurn(ctx)) return false;
    return !openAsk(w);
  }
  const recording = () => recordingOn(ctx); // (B286: recording on, nothing interrupts the presenter, no nudge; a presentation alone still asks)
  /** his ask to the presenter, made since this pause began, still open */
  const openAsk = (w) => (ctx.tasks?.list?.({ open: true }) || []).some((x) => x.to === w.by && x.from === ctx.humanId && Date.parse(x.created || 0) >= w.pausedAt - 2000);
  /** B136: the step is on the canvas but out of sight: its line waits for `visibility {visible: true}`, at most
   *  VISIBLE_WAIT_MS (then it plays, as before). -> 'moved' when a control or a reload came meanwhile, else true/false */
  async function sight(w, i, tab, moved) {
    if (!canvasHas(tab, 'visibility') || !deps.canvasUntil) { w.landedVisible = true; return true; }
    if (deps.canvasInfo?.(tab)?.visible !== false) { w.landedVisible = true; return true; } // in sight meanwhile
    emit(w, `step ${i + 1}: on the canvas, not in sight: the line waits until it is`, { visible: false, waits: true });
    const seen = await Promise.race([deps.canvasUntil(tab, 'visible', ctx.visibleWaitMs ?? VISIBLE_WAIT_MS), w.wake.then(() => null)]);
    if (moved() || seen === null) return 'moved';
    w.landedVisible = true; // seen, or waited out: either way its line plays now
    emit(w, seen ? `step ${i + 1}: in sight again` : `step ${i + 1}: still not in sight after ${Math.round((ctx.visibleWaitMs ?? VISIBLE_WAIT_MS) / 1000)} s: the line plays`, { visible: !!seen });
    return seen;
  }
  /** While a line plays, the next slide warms up (Marver's prepare: nothing moves, nothing is superseded) */
  function prepareNext(w, i) {
    const s = w.steps[i]; const n = w.steps[i + 1];
    if (!s?.drive || !n?.drive || !deps.drive || n.drive.some((x) => x.do === 'prepare')) return;
    const f = n.drive.find((x) => x.do === 'play' && typeof x.frame === 'string')?.frame;
    if (!f) return;
    const tab = deps.canvasOf?.(tabOf(n))?.id || tabOf(n);
    Promise.resolve().then(() => deps.drive(w.by, [{ do: 'prepare', frame: f }], { tab, timeout: 4000, quiet: true, alive: () => cur === w && !ended(w) })).catch(() => {});
  }
  /** B107: the first slide warms up at once, while the floor is still busy (the host's opening line): prepare needs no
   *  floor, moves nothing and supersedes nothing, so the first play then lands at once */
  function warmFirst(w) {
    const s = w.steps.find((x) => x.drive);
    const f = s?.drive.find((x) => x.do === 'play' && typeof x.frame === 'string')?.frame;
    if (!f || !deps.drive || s.drive.some((x) => x.do === 'prepare')) return;
    const tab = deps.canvasOf?.(tabOf(s))?.id || tabOf(s);
    // B136: a prepare alone answers once its frame is loaded, warm true, or at once warm false (Marver 0.47.1); an older
    // canvas answers at once with no `warm`
    w.warming = Promise.resolve().then(() => deps.drive(w.by, [{ do: 'prepare', frame: f }], { tab, timeout: 4000, quiet: true, alive: () => cur === w && !ended(w) })).then((a) => {
      if (typeof a?.warm === 'boolean') emit(w, a.warm ? `first page warm (${f}, ${a.ms ?? '?'} ms)` : `first page could not be warmed (${f}): it loads as it plays`, { warm: a.warm });
      return a;
    }).catch(() => null);
  }
  /** The human's own move on a canvas the tour drives (Marver's `hand`): the tour pauses at once, the line playing
   *  stops, and it waits for them ("continue"). Once they bring the UI back, the tour never hides it again. */
  function onCanvasHand(tab, kind, state) {
    const w = cur;
    if (!w || ended(w) || !w.drives.has(tab)) return;
    if (w.uiHidden && state?.ui?.all === true && !canvasHas(tab, 'ui')) { w.uiHidden = null; w.uiBack = true; } // 0.47.0: inferred
    // B131 (15 Dec 08:11:56, 08:14:17): a scroll paused the tour and cut its line ("I just scrolled up, but you can
    // continue, Planner. I didn't mean to interrupt you"). A wheel is him reading the page: the canvas holds the agent's
    // moves for a moment (canvas.mjs, WHEEL_MS), the voice and the tour go on. A press, a key, Esc or his voice still stop it.
    if (kind === 'wheel') return;
    w.handEpoch = (w.handEpoch || 0) + 1; // what is on screen is his now: a resumed step shows its slide again
    w.holdKind = 'hand'; // B155 review: his hand holds the page, also on a tour already paused (an answer never releases it)
    // B136: Escape in play, or while the tour hid the UI (Marver 0.47.1 `hand {kind: "esc"}`): he wants out. The tour
    // stops, and Marver has given the UI back itself
    if (kind === 'esc') { w.uiHidden = null; w.uiBack = true; stopNow(w, `${human()} pressed Escape on the canvas`); push(w); return; }
    if (w.status !== 'playing' && w.status !== 'starting') return;
    // the room's rule: the human wins at once (the line playing stops, as when he talks over it); "continue" goes on
    control('pause', { by: ctx.humanId }); w.why = `${human()} moved the canvas (${kind})`; push(w);
  }
  /** B136: Marver 0.47.1's `ui {by: "person"}`: he brought back what the tour hid, or picked a device himself (the
   *  device menu, a digit key). For the rest of this tour it never hides the UI again nor changes his device (unless he
   *  asks); `state.device` is the device he has. */
  function onCanvasUi(tab, state) {
    const w = cur;
    if (!w || ended(w) || (w.drives.size && !w.drives.has(tab))) return;
    // review: a device picked with a digit key leaves the UI as it was: what the tour hid is still given back at its end
    if (state?.ui?.all === true) w.uiHidden = null;
    w.uiBack = true;
    w.person = { device: state?.device ?? null };
    w.device = null; w.deviceAt = null;
    emit(w, `${human()} brought the UI back or chose a device${state?.device ? ` (${state.device})` : ''}: the tour keeps both for the rest of it`, { ui: 'person', device: state?.device ?? null });
    push(w);
  }
  /** B136: the canvas loaded again (Marver's `reloading`, or a new document): what was on screen is not known now, so a
   *  step the tour had landed is sent again when it plays */
  function onCanvasReload(tab) {
    const w = cur;
    if (!w || ended(w) || (w.drives.size && !w.drives.has(tab))) return;
    w.handEpoch = (w.handEpoch || 0) + 1;
    // B160 review: a new document shows its UI again: the next page this tour sends there hides it anew
    w.uiChecked?.delete(tab || '?'); if (w.uiHidden === tab) w.uiHidden = null;
    // review: a step still on its way to being said (driving, waiting for sight) is the old document's: it is woken and
    // played again, its page sent to the new document before any line. A line already playing goes on; the next step
    // sends its page anew.
    if ((w.status === 'playing' || w.status === 'starting') && !w.playing && !w.gapping) {
      const m = w.move; const g = w.gen;
      emit(w, `step ${w.at + 1}: the canvas loaded again, its page is sent again before the line`, { reload: true });
      poke(w);
      if (m && !m.done && m.gen === g) m.gen = w.gen; // a move on its way stays the one this replay settles
    }
  }
  /** The tour ended with the canvas UI hidden: it comes back */
  function restoreUi(w) {
    if (!w.uiHidden || !deps.drive) return;
    const tab = typeof w.uiHidden === 'string' ? w.uiHidden : undefined; w.uiHidden = null;
    Promise.resolve().then(() => deps.drive(w.by, [{ do: 'ui', all: true }], { tab, timeout: 3000 })).catch(() => {});
  }

  function finish(w) {
    if (w.released) return;
    w.released = true; w.endedAt = Date.now();
    if (w.continued) return; // its continuation holds the floor and the bar
    if (!ended(w)) w.status = 'stopped';
    settleMove(w, { landed: false, superseded: true, why: 'the walkthrough ended' });
    // B160: its agent stopped it itself: a new tour of its own may follow at once (a re-plan), so the UI comes back only
    // if none does (UI_GRACE_MS); a replaced tour gave what it hid to the new one
    if (w.uiHidden && w.status === 'stopped' && w.stoppedBy === w.by && !w.replacedBy) {
      w.uiTimer = setTimeout(() => { w.uiTimer = null; restoreUi(w); }, ctx.uiGraceMs ?? UI_GRACE_MS); w.uiTimer.unref?.();
    } else restoreUi(w);
    emit(w, w.status === 'done' ? 'done' : `stopped${w.why ? ` (${w.why})` : ''}`);
    try { deps.onEnd?.(tourInfo(w)); } catch (e) { ctx.bus.emit('system', 'ERROR', `panel: ${e.message}`); } // B273 review (P2): its seams' pre-reads are retired
    // B290 (17 Dec, Test 9, 20:35:04 to 20:37:04): Alpha held the floor 2 min after its tour was done, waiting on the fate
    // of slide 16's line, which never came (B288). A tour that ended has no line left to wait for: the floor goes back now
    forgetClips(ctx, w.urls || []); // (review: retired from live playback too, whoever holds the floor now)
    if (ctx.floor?.to === w.by) finishFloor(ctx, w.status === 'done' ? 'its walkthrough is done' : 'its walkthrough stopped');
    // B148 (15 Dec 12:22:23 to 12:29:44): Planner's tour ended and t22, the ask it answered, stayed open 7 minutes, so its
    // orb read "Sam asked for yo..." while it was idle. The task its walkthrough answered closes with it (a new tour of the
    // same agent takes it over instead)
    if (w.task && !(cur && cur !== w && cur.by === w.by && !ended(cur))) {
      Promise.resolve().then(() => ctx.tasks?.closeHeld?.(w.by, w.status === 'done' ? 'gave its walkthrough' : `stopped its walkthrough (${w.why || 'stopped'})`, w.task)).catch((e) => ctx.bus.emit('system', 'ERROR', `closing ${w.task}: ${e.message}`));
    } else if (w.task && cur && cur !== w && cur.by === w.by) cur.task ??= w.task;
    if (cur === w) { cur = null; last = w; }
    if (!cur) for (const done of idlers.splice(0)) setImmediate(done);
    push(w);
  }
  function cancelClip(w) {
    if (w.playing) { w.cancelling = w.playing; push(w, { cancel: w.playing }); }
    if (w.nudgeUrl) { const u = w.nudgeUrl; w.nudgeUrl = null; push(w, { cancel: u }); } // B272 review: its "Shall I continue?"
  }
  /** held: the human stopped it (his voice, his hand, his typing): the page stays until he says next or continue (B127) */
  function pauseNow(w, why, { held = false } = {}) {
    if (held) holdPace(w, why);
    w.status = 'paused'; w.why = why; push(w); emit(w, `paused at step ${w.at + 1} (${why})`);
    if (w.move && !w.move.done && w.move.gen === w.gen) landedMove(w, w.move, 'paused'); // a move that never got its page on screen
  }
  function stopNow(w, why) { cancelClip(w); w.status = 'stopped'; w.why = why; settleMove(w, { landed: false, superseded: true, why: `the walkthrough ${why === 'continued' ? 'was continued' : 'stopped'}` }); poke(w); }

  // ---------- B127: the page he asked for stays, and a move is only done once it is on screen ----------
  const hasVisual = (s) => !!(s?.drive || s?.show);
  const RELATIVE = new Set(['next', 'back', 'pan', 'click', 'type']);
  const isRelative = (x) => RELATIVE.has(x?.do) || (x?.do === 'scroll' && x.by !== undefined) || (x?.do === 'zoom' && typeof x.to === 'number');
  const ABSOLUTE = (x) => ((x?.do === 'play' || x?.do === 'open' || x?.do === 'go') && (typeof x.frame === 'string' || x.n !== undefined || x.label !== undefined || x.board || x.scene));
  /** Review r1: what a step showed, from the canvas's own answer (its frame and slide), else the frame its command
   *  names; a step reached by a relative command (next, a click) has no frame of its own until the canvas said one */
  function noteShown(s, steps, state) {
    const f = state?.frame || steps.find((x) => x.do === 'play' && typeof x.frame === 'string')?.frame || null;
    if (f) { s.shownFrame = f; s.shownAs = ['slides', 'prototype', 'focus'].includes(state?.mode) ? state.mode : steps.find((x) => x.do === 'play' && x.as)?.as || s.shownAs || null; }
    s.shownKey = f ? `frame:${f}#${state?.slide?.label ?? state?.slide?.n ?? ''}` : (s.drive || []).every((x) => !isRelative(x)) ? `cmd:${JSON.stringify((s.drive || []).filter(ABSOLUTE))}` : null;
  }
  /** The page a step shows, as an identity: what the canvas said it showed, else its absolute command, else unknown */
  const visualKey = (s) => s?.shownKey || (s?.show ? `show:${label(s.show)}` : (s?.drive || []).length && (s.drive || []).every((x) => !isRelative(x)) ? `cmd:${JSON.stringify(s.drive.filter(ABSOLUTE))}` : null);
  /** The command that puts step `s`'s page back on screen for a back, goto or device change (review r1: never a `next`
   *  again): its own when it is absolute, else a play of the frame the canvas said it showed. -> { steps } or { why } */
  function replayOf(w, s, op) {
    const own = s.drive || [];
    const play = own.find((x) => x.do === 'play' && typeof x.frame === 'string');
    if (op === 'device') { // only a play takes a device: the page on screen, played again at it
      const frame = play?.frame || s.shownFrame;
      if (!frame) return { why: 'this page has no frame the room knows: it cannot be played at another device' };
      const as = play?.as || s.shownAs;
      return { steps: [{ do: 'play', frame, ...(as ? { as } : {}) }] };
    }
    if (own.length && own.some(ABSOLUTE) && !own.some(isRelative)) return { steps: own };
    if (s.shownFrame) return { steps: [{ do: 'play', frame: s.shownFrame, ...(s.shownAs ? { as: s.shownAs } : {}) }] };
    return { why: 'this page was reached by a relative step (next, a click) and the canvas never said its frame' };
  }
  /** The page step i shows: its own, else the last one before it (an inserted answer says something about that page) */
  function visualAt(w, i) { for (let j = Math.min(i, w.steps.length - 1); j >= 0; j--) if (hasVisual(w.steps[j])) return { j, step: w.steps[j] }; return null; }
  /** "back" is the previous screen: the step before that shows something else (an answer with no page of its own, or
   *  one that shows the same page again, is skipped); none: the step before, as ever */
  function backFrom(w, i) {
    const here = visualKey(visualAt(w, i)?.step);
    for (let j = i - 1; j >= 0; j--) { const k = visualKey(w.steps[j]); if (hasVisual(w.steps[j]) && (k === null || here === null || k !== here)) return j; }
    return Math.max(0, i - 1);
  }
  /** A page's own name: the frame its step plays, else its address */
  function pageName(s) {
    const f = (s?.drive || []).find((x) => (x.do === 'play' || x.do === 'open') && typeof x.frame === 'string')?.frame || frameOfDrive(s?.drive)?.frame;
    if (f) return f;
    const u = typeof s?.show === 'string' ? s.show : s?.show?.url;
    return u ? String(u).replace(/^.*#\/f\//, '') : null;
  }
  /** B270: what a goto can reach, for its error: the deck's slide numbers (as ranges) and the pages by name */
  function targets(w) {
    const pages = w.steps.filter((s) => hasVisual(s) && !s.inserted);
    const nums = [...new Set(pages.map((s) => s.slide).filter(Boolean))].sort((a, b) => a - b);
    const runs = []; for (const k of nums) { const r = runs.at(-1); if (r && k === r[1] + 1) r[1] = k; else runs.push([k, k]); }
    const slides = runs.map(([a, b]) => (a === b ? `${a}` : `${a} to ${b}`)).join(', ');
    const names = [...new Set(pages.map(pageName).filter(Boolean))];
    const shown = names.slice(0, 24).join(', ') + (names.length > 24 ? `, and ${names.length - 24} more` : '');
    return `${slides ? `(slides ${slides}). n is the deck's own slide number.` : `(steps 1 to ${w.steps.length}).`}${names.length ? ` Its pages by name: ${shown} (name takes one of these, or words from it).` : ''}`;
  }
  /** B270: "go back to the slide": the step that shows the slide the bar reads (a prototype screen after it goes back to
   *  it); on that slide itself, the screen before */
  function slideStep(w, i) {
    const here = visualAt(w, i)?.j ?? i;
    for (let j = Math.min(i, w.steps.length - 1); j >= 0; j--) {
      const s = w.steps[j];
      if (s.slide && hasVisual(s) && !s.inserted) return j < here ? j : backFrom(w, i);
    }
    return backFrom(w, i);
  }
  /** B289: the page numbered n among the deck's numbered titles ("Swing five"), when he is at or near them (the page on
   *  screen is one, or one is within two pages of it); several: the one closest to where he is. -> a step, or null */
  function titledStep(w, n) {
    const pages = w.steps.map((s, j) => ({ s, j })).filter(({ s }) => hasVisual(s) && !s.inserted);
    const titled = pages.map((p, k) => ({ ...p, k, num: titleNumber(p.s) })).filter((p) => p.num !== null);
    if (!titled.length) return null;
    const here = visualAt(w, w.at)?.j ?? w.at;
    let pos = pages.findIndex((p) => p.j >= here); if (pos < 0) pos = pages.length - 1;
    if (pages[pos] && pages[pos].j > here && pos > 0) pos -= 1; // (on a step between pages: the page it shows)
    if (!titled.some((p) => Math.abs(p.k - pos) <= 2)) return null;
    const hits = titled.filter((p) => p.num === n);
    if (!hits.length) return null;
    return hits.sort((a, b) => Math.abs(a.k - pos) - Math.abs(b.k - pos) || a.j - b.j)[0].j; // (S20 review P3: by pages, as near is)
  }
  /** "go to the lodge page": the tour's own page whose frame, title or address says it, else the first whose line does */
  function stepByName(w, name) {
    const stem = (x) => x.replace(/'s$/, '').replace(/(?:ies)$/, 'y').replace(/(?<=[a-z]{3})s$/, '');
    // B270 (18:05:55): Alpha's goto name "na-deck/18-swing-seen" found nothing: a frame's own name is a page's name too
    const exact = String(name || '').trim().toLowerCase();
    const own = w.steps.findIndex((s) => hasVisual(s) && !s.inserted && pageName(s)?.toLowerCase() === exact);
    if (own >= 0) return own;
    const want = exact.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}']+/u).filter(Boolean).map((x) => stem(NUM[x] ? String(NUM[x]) : x));
    if (!want.length) return -1;
    const toks = (t) => new Set(String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem));
    const has = (set) => want.every((x) => set.has(x));
    const pages = w.steps.map((s, j) => ({ s, j })).filter(({ s }) => hasVisual(s) && !s.inserted);
    const label = ({ s }) => [frameOfDrive(s.drive)?.frame, ...(s.drive || []).map((x) => x.frame || x.board || x.scene || ''), typeof s.show === 'string' ? s.show : s.show?.url, s.show?.title, s.title].filter(Boolean).join(' ').replace(/^0*\d+[a-z]?[-_]/, ' ');
    const strong = pages.find((p) => has(toks(label(p))));
    if (strong) return strong.j;
    const weak = pages.find((p) => has(toks(p.s.say)));
    return weak ? weak.j : -1;
  }
  /** The pace becomes wait (the tour stays on this page until he says next or continue); his "continue" gives back the
   *  pace it had */
  function holdPace(w, why) {
    // review r1: the hold is its own fact, kept whatever the pace was (a tour started at wait is held as well)
    if (w.held) return;
    w.held = true;
    if (w.pace !== 'wait') { w.heldFrom = w.pace; w.pace = 'wait'; }
    emit(w, `pace wait: stays on this page until ${human()} says next or continue (${why})`, { op: 'pace', pace: 'wait' });
  }
  function settleMove(w, result) { const m = w.move; if (m && !m.done) m.finish(result); }
  /** A move starts: it is done once its page is on screen (landedMove), never before */
  function expectMove(w, op, by, from) {
    settleMove(w, { landed: false, superseded: true, quiet: true, why: 'another move came first' });
    let resolve; const p = new Promise((r) => { resolve = r; });
    const m = { op, by, at: w.at, from, gen: null, t0: Date.now(), p, done: false, result: null };
    m.finish = (result) => {
      if (m.done) return; m.done = true; m.result = { op, at: m.at + 1, ...result, ms: Date.now() - m.t0 };
      resolve(m.result);
      if (result.quiet) return;
      const where2 = where(w);
      if (result.landed) emit(w, `${op} ${result.shows === null ? `(${where2}, nothing to show)` : `on screen (${where2}${result.how === 'address' ? ', by its address' : ''})`}, ${m.result.ms} ms${m.by ? ` (${nameOf(m.by)})` : ''}`, { op, landed: true, ms: m.result.ms, how: result.how || null });
      else {
        emit(w, `${op} did not land (${result.why || 'unknown'}): the canvas did not move${m.by ? ` (${nameOf(m.by)})` : ''}`, { op, landed: false, why: result.why || null, code: result.code || null });
        if (m.by === ctx.humanId && !result.superseded) ctx.chatPost?.({ who: 'system', via: 'chat', text: `The canvas did not move (${result.why || 'no answer'}): still on the page before. Say it again, or move it yourself.` });
      }
    };
    w.move = m;
    return m;
  }
  /** What the step's page did: 'shown' and 'address' landed; 'none' (a tour with nothing to show) is done as it is */
  function landedMove(w, m, r, err = null) {
    if (!m || m.done) return;
    if (r === 'shown') m.finish({ landed: true, how: 'drive', visible: w.landedVisible !== false });
    else if (r === 'address') m.finish({ landed: true, how: 'address' });
    else if (r === 'none') m.finish({ landed: true, shows: null });
    else {
      const e = err || w.lastError;
      m.finish({ landed: false, code: e?.code || null, why: r === 'paused' ? w.why || 'paused' : e ? `${e.code || 'failed'}${e.message ? `: ${oneLine(e.message, 100)}` : ''}` : 'not shown' });
    }
  }

  /** A control from the human (spoken or a stage button) or the agent: { op, n? } -> the new state, or null (none running).
   *  `say` (B48): the line of the step it lands on, replaced before it plays ("" shows it silently). */
  function control(op, { n, name, device, pace, gap, by = null, say, room = false, to = null, present = false, titled = false } = {}) {
    const w = cur;
    if (!w || ended(w)) return null;
    if (!OPS.includes(op)) throw Object.assign(new Error(`op must be one of ${OPS.join(', ')}`), { status: 400 });
    const N = w.steps.length;
    const play = (at) => { w.at = Math.max(0, Math.min(N - 1, at)); w.status = 'playing'; w.why = null; w.quietStep = null; };
    const was = w.status; const from = w.at;
    const isHuman = !!by && by === ctx.humanId;
    if (isHuman && !room) w.to = w.by; // B131: his control, spoken or a stage button, is said to the tour
    const who = by ? nameOf(by) : 'someone';
    // B127, review r1: the page a goto asks for is found before anything changes (pace, clip, position): a page that is
    // not there is no move at all
    let target = null;
    if (op === 'goto') {
      if (name) {
        target = stepByName(w, name);
        if (target < 0) throw Object.assign(new Error(`no page called "${name}" in this walkthrough ${targets(w)}`), { status: 400 });
      } else if (titled && Number.isInteger(n) && n > 0 && (target = titledStep(w, n)) !== null) {
        // B289: his "slide five" among numbered titles ("Swing five") is that title, the one nearest where he is
        emit(w, `"${n}" read as the numbered title "${oneLine(stripTags(String(w.steps[target].title || w.steps[target].say || '')).split(/[:.!?;,]/)[0], 40)}" (step ${target + 1}), the one nearest step ${w.at + 1}`, { titled: n, step: target + 1 });
      } else {
        const deck = w.steps.map((s) => s.slide).filter(Boolean);
        if (deck.length && n !== -1) { // B43: "go to slide 6" is the deck's slide 6
          target = w.steps.findIndex((s) => s.slide === n && !s.inserted);
          if (target < 0) throw Object.assign(new Error(`slide ${n} is not in this walkthrough ${targets(w)}`), { status: 400 });
        } else {
          if (!Number.isInteger(n) || n === 0 || n > N || n < -1) throw Object.assign(new Error(`there are ${N} steps: go to 1 to ${N} ${targets(w)}`), { status: 400 });
          target = n === -1 ? N - 1 : n - 1;
        }
      }
    }
    if (w.stage && MOVES.has(op) && op !== 'resume') { w.pace = w.stage.pace; w.stage = null; } // (B282: a move ends the stage)
    // (S20 review P2: his go while the staged page is still landing is kept: it presents once the page is on screen)
    if (op === 'resume' && w.stage && !w.stage.shown && (was === 'playing' || was === 'starting')) {
      w.stage.go = true; emit(w, `the go${by ? ` (${who})` : ''}: kept until the staged page is on screen`, { op: 'resume', staged: true }); return view(w);
    }
    if (op === 'device' && (typeof device !== 'string' || !/^[\w-]{2,40}$/.test(device))) throw Object.assign(new Error('device: "fill" (Fill Window) or a device the canvas has (mobile, laptop ...)'), { status: 400 });
    // B155: what he last did to the tour (the room's own pause while someone answers is not his): a stop, a back, a page
    // or a device he chose keeps the page his after an answer; anything else lets an auto tour play on after it
    if (isHuman && !room && op !== 'pace') w.holdKind = HARD_HOLD.has(op) && !(op === 'goto' && present) ? op : null;
    // B147: the pace changes while it runs ("continue on your own, a few seconds after each"): auto plays through (a page
    // he held is let go), wait stays after each step; gap_s, the beat after each line at auto. Waiting between steps, auto
    // moves on now; a pause stays a pause
    if (op === 'pace') {
      if (pace !== 'auto' && pace !== 'wait') throw Object.assign(new Error('pace: "auto" or "wait"'), { status: 400 });
      if (gap !== undefined && gap !== null && !(Number.isFinite(gap) && gap >= 0 && gap <= MAX_GAP_S)) throw Object.assign(new Error(`gap_s: 0 to ${MAX_GAP_S} seconds`), { status: 400 });
      if (gap !== undefined && gap !== null) w.gap = gap;
      if (pace === 'auto') { w.held = false; w.heldFrom = null; }
      else if (w.held) w.heldFrom = null; // (review: his resume of a held page keeps the wait asked for)
      w.pace = pace;
      emit(w, `pace ${pace}${pace === 'auto' && w.gap ? `, ${w.gap} s after each step` : ''}${by ? ` (${who})` : ''}`, { op: 'pace', pace, gap_s: w.gap || 0 });
      if (pace === 'auto' && was === 'waiting') return control('resume', { by });
      push(w);
      return view(w);
    }
    if (op === 'pause') {
      holdPace(w, `${who} paused it`);
      if (was === 'paused') return view(w);
      // review r1: a move still on its way is settled now (it will never be told apart from the pause)
      settleMove(w, { landed: false, superseded: true, why: 'paused before it landed' });
      cancelClip(w); w.status = 'paused'; w.why = by ? `${who} paused it` : 'paused';
    }
    else if (op === 'stop') { w.stoppedBy = by; stopNow(w, by ? `${who} stopped it` : 'stopped'); return view(w); }
    else if (op === 'resume' && w.stage?.shown && (was === 'waiting' || was === 'paused')) {
      // B282: the go: the staged step presented now, with its line, at the pace the tour was staged for (S20 review P2:
      // from a pause too, and the staged step itself, never an answer said before the go)
      const at = w.stage.at ?? w.at;
      w.pace = w.stage.pace; w.stage = null; w.held = false; w.heldFrom = null; w.to = w.by;
      cancelClip(w); play(at);
      emit(w, `the go${by ? ` (${who})` : ''}: presents ${where(w)} with its line, pace ${w.pace}`, { op: 'pace', pace: w.pace, staged: false });
    }
    else if (op === 'resume') {
      // his "continue" gives back the pace it had before he held it; an agent's resume does not (15:42:05: Planner paused
      // its own tour, resumed it, and it played on past the page he was reading)
      if (isHuman && w.held) { w.held = false; if (w.heldFrom) { w.pace = w.heldFrom; w.heldFrom = null; } emit(w, `pace ${w.pace} again (${human()} said continue)`, { op: 'pace', pace: w.pace }); }
      if (was === 'playing' || was === 'starting') return view(w);
      // B127: the page he holds is his: an agent's resume never moves on past it (it may finish its line on it)
      const quiet = !!w.quietStep && w.steps[w.at] === w.quietStep;
      if (was === 'waiting' && !isHuman && w.held && !quiet) { emit(w, `resume (${who}): stays on this page until ${human()} says next or continue`, { op: 'resume', held: true }); return view(w); }
      cancelClip(w);
      // S21 B294: a page landed in silence whose line was cut: the go presents it, with its line
      if (was === 'waiting' && quiet) { play(w.at); emit(w, `${where(w)} landed in silence and its line was never heard to its end: the go presents it with its line`, { present: true }); }
      else if (was === 'waiting') { if (w.at >= N - 1) { w.status = 'done'; poke(w); return view(w); } play(w.at + 1); } else play(w.at); // paused mid-line: that line again
    } else {
      cancelClip(w);
      if (op === 'next') { if (w.at >= N - 1) { w.status = 'done'; poke(w); return view(w); } play(w.at + 1); }
      else if (op === 'back') { holdPace(w, `${who} went back${to === 'slide' ? ' to the slide' : ''}`); play(to === 'slide' ? slideStep(w, w.at) : backFrom(w, w.at)); }
      else if (op === 'repeat') play(w.at);
      else if (op === 'device') { holdPace(w, `${who} chose a device`); w.device = device; play(w.at); w.deviceAt = w.at; }
      else if (op === 'goto' && present) {
        // B269: "start from slide eight again": the slide is presented again and the tour goes on at its pace
        // (review P1: its playing history stays, so every line said again gets a fresh clip URL; not silent: present)
        if (w.held) { w.held = false; if (w.heldFrom) { w.pace = w.heldFrom; w.heldFrom = null; } }
        play(target);
      } else if (op === 'goto') { holdPace(w, `${who} chose a page`); play(target); }
    }
    if (say !== undefined && w.status === 'playing') setSay(w, w.at, say);
    const m = MOVES.has(op) && w.status === 'playing' ? expectMove(w, op, by, from) : null;
    // B156 (14:55:22, the human: "I just asked to go back. I didn't ask to present again"): a back or a goto lands on its page in
    // silence and waits there; a line already said plays again only on "say that again" (repeat) or as the answer to his
    // question. A page not heard yet is presented; a `say` given with the move is said
    if (m && (op === 'back' || op === 'goto') && say === undefined && !present) m.silent = true;
    emit(w, `${op}${op === 'goto' ? ` ${where(w)}${present ? ', presented again' : ''}` : op === 'back' && to === 'slide' ? ` to the slide (${where(w)})` : op === 'device' ? ` ${device}` : ''}${by ? ` (${who})` : ''}`, { op, ...(to ? { to } : {}), ...(present ? { present: true } : {}) });
    poke(w); if (m) m.gen = w.gen;
    push(w);
    return view(w);
  }
  /** B127: the answer to the last move, the player's own (review r1: one outcome for the player and the action): once
   *  its page is on screen or could not be put there, { landed: true | false, ms, why?, ... }; still on its way after `ms`
   *  (a canvas taking its whole timeout, his typing held for up to 20 s), { landed: null, pending: true }; null when no
   *  move is pending. */
  function landing(ms = LANDING_MS) {
    const m = cur?.move || last?.move;
    if (!m) return Promise.resolve(null);
    if (m.done) return Promise.resolve(m.result);
    let timer; // (not unref'd: the caller waits on it, bounded)
    return Promise.race([m.p, new Promise((r) => { timer = setTimeout(() => r({ op: m.op, landed: null, pending: true, why: `still on its way after ${Math.round(ms / 1000)} s`, ms }), ms); })]).finally(() => clearTimeout(timer));
  }
  /** B127: a device the agent chose with its own canvas.drive during the tour sticks for the pages after */
  function noteDevice(tab, steps, by) {
    const w = cur;
    if (!w || ended(w) || w.person || (by && by !== w.by) || (tab && w.drives.size && !w.drives.has(tab))) return; // B136: his device stays his
    const d = (Array.isArray(steps) ? steps : []).filter((x) => x?.do === 'play' && typeof x.device === 'string').map((x) => x.device).pop();
    if (d && d !== w.device) { w.device = d; emit(w, `device ${d} for the pages after (${nameOf(by || w.by)} chose it)`, { device: d }); }
  }

  /** Add steps to the agent's walkthrough while it runs (B45, B51). at 'end' (default): appended, for slides that finish
   *  while it plays; 'next': after the current step; 'now': after the current step and played at once (an answer to
   *  the human's question: the tour carries on after it). `thenSay` (B48): the line of the step after the inserted
   *  ones, trimmed against the answer. Its walkthrough already ended: the steps continue it. -> the state, or null. */
  function insert(by, plan, { at = 'end', thenSay } = {}) {
    const w = cur && !ended(cur) && cur.by === by ? cur : null;
    // B287 (Test 8, 20:19:09): his instruction already said keep going, and the presenter's acknowledgement was inserted
    // at now over slide 9's playing line. Such an insert never cuts the line: an acknowledgement is dropped; anything
    // else waits for the line to end (at "next")
    const cutting = !!w && at === 'now' && !!w.playing && w.status === 'playing';
    if (cutting && w.goOn && Date.now() - w.goOn < (ctx.goOnMs ?? GO_ON_MS)) {
      if (ackOnly(plan)) {
        emit(w, `an acknowledgement dropped: ${human()} already said to go on, and step ${w.at + 1}'s line plays ("${oneLine(stripTags(plan.map((x) => x.say).join(' ')), 60)}")`, { op: 'insert', dropped: 'ack' });
        return { ...view(w), dropped: 'ack' };
      }
      at = 'queued';
    }
    if (!w) {
      if (last?.by !== by) return null;
      const st = start(by, plan, { pace: last.pace, asked: last.asked, continues: last }).state;
      // (B269 review: a continuation is an insert too: undo_insert takes it back)
      const c = cur; const id = ++insertSeq;
      if (c && c.by === by) { for (const x of c.steps) x.insertId = id; (c.inserts ??= []).push({ id, at, n: plan.length, t: Date.now() }); }
      return st;
    }
    // B287: a line an insert at "now" cuts is said again after it: a copy of it follows the inserted steps, part of the
    // same insert (S20 review P3: counted in the walkthrough's size)
    const cut = at === 'now' && !!w.playing && w.status === 'playing' && w.steps[w.at]?.say ? w.at : null;
    if (w.steps.length + plan.length + (cut !== null ? 1 : 0) > MAX_STEPS) throw Object.assign(new Error(`a walkthrough holds at most ${MAX_STEPS} steps`), { status: 400 });
    const pos = at === 'end' ? w.steps.length : Math.min(w.at + 1, w.steps.length);
    const queued = at === 'queued'; if (queued) at = 'next';
    // B269: every insert is remembered, so walkthrough.undo_insert (or remove inserted "last") can take it back
    const insertId = ++insertSeq;
    const add = plan.map((s) => stepOf(w, s, at === 'end' ? { insertId } : { inserted: true, insertId }));
    if (cut !== null) {
      // (S20 review P2: an answer that showed a page of its own puts the cut step's page back first, by its absolute
      // address or frame, never a relative click again; B288 review: a line never heard is the same utterance again)
      const copy = { say: w.steps[cut].say, inserted: true, insertId, replays: cut, replayUrl: w.issued.get(cut) || w.playing || null };
      Object.defineProperty(copy, 'origin', { value: w.steps[cut] }); // (S21 review P2: the line it says again, kept off the wire)
      if (add.some(hasVisual)) {
        const v = visualAt(w, cut)?.step;
        if (v?.show) copy.show = v.show;
        else if (v?.drive) { const back = replayOf(w, v, 'goto'); if (back.steps) copy.drive = back.steps; }
      }
      add.push(copy);
    }
    if (w.stage) for (const x of add) x.preStart = true; // (S20 review P2: an answer before the go is not the deck)
    const k = add.length;
    (w.inserts ??= []).push({ id: insertId, at, n: k, t: Date.now() });
    // B155: an answer that only speaks (no page of its own): after it, an auto tour plays on. An answer that shows a page
    // (he asked to see something) stays on it until he says next or continue (B127, 15:43:51)
    if ((at === 'now' || queued) && k && !add.some((s) => (s.drive || s.show) && s.replays === undefined)) { const id = ++answerSeq; for (const x of add) x.answerPart = id; add[k - 1].answerEnd = true; }
    w.steps.splice(pos, 0, ...add);
    // (B287: the line said again reuses its clip, a fresh url for it)
    w.clips.splice(pos, 0, ...add.map((s) => (s.replays !== undefined ? Promise.resolve(w.clips[s.replays]).then((u) => (u ? deps.clone(u) : null)).catch(() => null).then((u) => u || clipOf(w, s)) : clipOf(w, s))));
    w.played = new Set([...w.played].map((i) => (i >= pos ? i + k : i)));
    w.heard = new Set([...w.heard].map((i) => (i >= pos ? i + k : i)));
    w.issued = new Map([...w.issued].map(([i, u]) => [i >= pos ? i + k : i, u]));
    w.visited = new Set([...(w.visited || [])].map((i) => (i >= pos ? i + k : i)));
    if (thenSay !== undefined && w.steps[pos + k]) setSay(w, pos + k, thenSay);
    emit(w, `${k} step${k === 1 ? '' : 's'} added ${at === 'end' ? 'at the end' : `after step ${pos}`}${at === 'now' ? ', playing now' : ''}${cut !== null ? `; step ${cut + 1}'s line, cut by it, is said again after it` : ''}${queued ? `: after the line playing now (${human()} already said to go on)` : ''}`, { op: 'insert', inserted: k, ...(cut !== null ? { replay: cut + 1 } : {}), ...(queued ? { queued: true } : {}) });
    if (at === 'now') { cancelClip(w); w.at = pos; w.status = 'playing'; w.why = null; poke(w); }
    push(w);
    return queued ? { ...view(w), queued: true } : view(w);
  }

  /** B269 (17 Dec, Test 7, 17:54:53 to 17:55:15): asked to restart from slide 8, Alpha's re-plan queued steps he never
   *  asked for, and "Stop. This is not my request." could not take them back. Remove steps from the agent's own running
   *  walkthrough: `from` (1-based: that step and every one after it), `steps` (1-based numbers), or `inserted` ("last":
   *  the steps of its last walkthrough.insert, what walkthrough.undo_insert does; "all": every inserted step). Only
   *  steps still ahead go (an inserted answer on screen too: the tour then waits on its page); one already played is
   *  history, and a "back" uses it. -> the state, or null (no tour of its own) */
  function remove(by, { from = null, steps: list = null, inserted = null } = {}) {
    const w = cur && !ended(cur) && cur.by === by ? cur : null;
    if (!w) return null;
    const N = w.steps.length; const at = w.at; const bad = (m) => Object.assign(new Error(m), { status: 400 });
    let idx; let what;
    if (inserted === 'last' || inserted === 'all') {
      const ids = inserted === 'last' ? [w.inserts?.at(-1)?.id].filter(Boolean) : (w.inserts || []).map((x) => x.id);
      if (!ids.length) throw bad('nothing was inserted in this walkthrough: nothing to take back');
      idx = w.steps.map((s, j) => (ids.includes(s.insertId) ? j : -1)).filter((j) => j >= 0);
      what = inserted === 'last' ? 'its last insert' : 'every inserted step';
    } else if (from !== null && from !== undefined) {
      if (!Number.isInteger(from) || from < 1 || from > N) throw bad(`from_step: 1 to ${N}`);
      idx = Array.from({ length: N - from + 1 }, (_, k) => from - 1 + k); what = `step ${from} on`;
    } else if (Array.isArray(list) && list.length) {
      const wrong = list.filter((x) => !Number.isInteger(x) || x < 1 || x > N);
      if (wrong.length) throw bad(`steps: numbers from 1 to ${N} (not ${wrong.join(', ')})`);
      idx = [...new Set(list.map((x) => x - 1))].sort((a, b) => a - b); what = `step${idx.length === 1 ? '' : 's'} ${idx.map((j) => j + 1).join(', ')}`;
    } else throw bad('remove: from_step, steps, or inserted "last"');
    // what is still ahead, and an inserted answer on screen; a step already played stays
    // (review: a step shown before, even one the cursor went back past, is played: never removed)
    const played = idx.filter((j) => j < at || (j > at && (w.played.has(j) || w.visited?.has(j))) || (j === at && !w.steps[j].inserted && !w.steps[j].insertId));
    if (played.length && played.length === idx.length) throw bad(`step${played.length === 1 ? '' : 's'} ${played.map((j) => j + 1).join(', ')} already played (the tour is on step ${at + 1}): only steps still ahead, or an inserted one on screen, can go`);
    const gone = new Set(idx.filter((j) => !played.includes(j)));
    const here = gone.has(at);
    const showedOwn = here && hasVisual(w.steps[at]); // the answer on screen had a page of its own
    if (here) cancelClip(w);
    const keep = w.steps.map((_, j) => j).filter((j) => !gone.has(j));
    const map = new Map(keep.map((j, k) => [j, k]));
    w.steps = keep.map((j) => w.steps[j]); w.clips = keep.map((j) => w.clips[j]);
    w.played = new Set([...w.played].filter((j) => map.has(j)).map((j) => map.get(j)));
    w.heard = new Set([...w.heard].filter((j) => map.has(j)).map((j) => map.get(j)));
    w.issued = new Map([...w.issued].filter(([j]) => map.has(j)).map(([j, u]) => [map.get(j), u]));
    w.visited = new Set([...(w.visited || [])].filter((j) => map.has(j)).map((j) => map.get(j)));
    const left = new Set(w.steps.map((s) => s.insertId).filter(Boolean));
    w.inserts = (w.inserts || []).filter((x) => left.has(x.id));
    emit(w, `${gone.size} step${gone.size === 1 ? '' : 's'} removed (${what}${played.length ? `; ${played.length} already played kept` : ''}): ${w.steps.length} left`, { op: 'remove', removed: gone.size });
    if (!w.steps.length) { stopNow(w, `${nameOf(by)} removed every step`); push(w); return view(w); }
    if (here) {
      // the answer on screen is gone: the tour waits on the page it belonged to; one that showed a page of its own puts
      // that page back first, the room's own back, in silence (review P2: the stage and the bar agree)
      const back = Math.max(0, Math.min(w.steps.length - 1, keep.filter((j) => j < at).length - 1));
      holdPace(w, `${nameOf(by)} took back what it added`);
      if (showedOwn && visualAt(w, back)) {
        w.at = back; w.status = 'playing'; w.why = null;
        const m = expectMove(w, 'back', by, back); m.silent = true;
        poke(w); m.gen = w.gen;
      } else { w.at = back; w.status = 'waiting'; w.why = null; poke(w); }
    } else if (w.at >= w.steps.length) w.at = w.steps.length - 1;
    push(w);
    return view(w);
  }

  // ---------- B131: whose turn it is while a tour runs ----------
  // S10 (15 Dec, 08:04 to 08:17 UTC): the paused-tour claim came back in a new form after each of three fixes (B126,
  // B127, B129): "And FYI, Claude, ..." then its next sentence, "what's going on? ... the actual status?", "Stop. I'm
  // eating.", "Very well done. I like it." all became tasks for the presenter. Its claim is now the narrowest: the
  // presenter receives (a) navigation (the room runs it itself), (b) a turn that names it, and (c) a question or a request
  // about the page on screen that names nobody, while the human was last talking to it. Everything else goes the normal
  // way: a name anywhere in the turn is that one's, "what's going on?" is answered from the busy agent's status before
  // anything else, a call to the room (or a question about the call itself) is the host's, a remark is context.
  // `w.to`: whom the human last addressed during this tour (the presenter when it starts, and after each control).
  const member = (id) => (ctx.config.participants || []).find((p) => p.id === id);
  const voiced = (id) => { const p = member(id); return canHoldFloor(ctx, p) && !p.paused ? p : null; };
  /** The tour waits for him while someone else answers: a playing tour pauses, a paused one is held */
  const holdFor = (w, why) => {
    const to = w.to; // (review: the room's own pause is no control of his: whom he now talks to stays)
    if (w.status === 'playing' || w.status === 'starting') control('pause', { by: ctx.humanId, room: true }); else holdPace(w, why);
    w.to = to;
  };
  /** The host answers: the presenter's held floor goes back for now (the tour takes it again when it resumes) */
  function toHost(w, why) {
    w.to = null;
    holdFor(w, why);
    if (ctx.floor) releaseFloor(ctx, why); // the presenter's held floor, or the agent's he spoke to before (as naming the host does)
    permitVoice(ctx, why, { answer: true });
    return null;
  }
  /** A named agent, or the one he was talking to, takes the floor (B57; its task comes from the named-turn path) */
  function toAgent(w, p, why) {
    w.to = p.id;
    holdFor(w, why);
    emit(w, `${human()} asked for ${p.name}: the floor goes to ${p.name}`, { to: p.id });
    ctx.steeredTurn = { to: p.id, turnAt: ctx.lastHuman?.at || 0 }; // its floor task is this turn's own, never an older ask's twin (B120)
    ctx.handFloor?.(p.id, why); // (no "walkthrough" in it: that word invites a bench)
    return 'routed';
  }
  /** B129, before any tour routing: "what's going on?" about the agent named, else the one he was talking to, else the
   *  presenter, while it is at work: the room answers from its status, no task, the tour as it is */
  function progress(w, text) {
    if (!ctx.holding?.progress) return false;
    const named = agentsNamed(ctx, text);
    const who = named.length ? (named.length === 1 ? named : []) : [w.to, w.by];
    const hit = [...new Set(who.filter(Boolean))].find((id) => ctx.holding.progress(text, id));
    if (hit && named.length === 1) w.to = hit; // ("Mango, any update?": he is talking to Mango now)
    return !!hit;
  }

  /** A human turn while a walkthrough runs: 'control' (a control, or a progress answer: consumed here), 'task' (the
   *  presenter's: it pauses or holds the tour and goes to it as a task), 'routed' (another agent's: the floor is handed
   *  to it), 'joins' (the rest of the ask of the agent he was talking to: realtime.mjs joins it), or null (the host's, or
   *  context). */
  function onHuman(text) {
    const w = cur;
    if (!w || ended(w)) return takeOffer(text) || afterPresenting(text);
    const agent = member(w.by);
    // review (Codex): a turn that names the host or another agent is said to them, never the tour's control ("Claude,
    // can you repeat that?", "Claude, go ahead", "Pause. Mango, check the dates.", the director's misheard "Cloud, ..."):
    // it is routed whole (route holds the tour)
    const direct = ctx.addressOf?.(text)?.to;
    const toOther = callsHost(ctx, text) || agentsNamed(ctx, text).some((id) => id !== w.by) || (!!direct && direct !== w.by);
    // B42, B147: "continue on your own", "continue the tour without me", "pause a few seconds after each frame": it plays
    // through from here (with that beat after each line); never when said to someone else
    const gap = toOther ? null : gapOf(text);
    if (!toOther && (asksAutoPace(text) || gap !== null)) {
      w.pace = 'auto'; w.held = false; w.heldFrom = null; w.to = w.by; if (gap !== null) w.gap = gap;
      emit(w, `pace auto${w.gap ? `, ${w.gap} s after each step` : ''} (asked to play on its own)`, { op: 'pace', pace: 'auto', gap_s: w.gap || 0 });
      if (w.status === 'playing' || w.status === 'starting') push(w); else control('resume', { by: ctx.humanId });
      return 'control';
    }
    // B272: his "yes" to the presenter's "Shall I continue?" goes on; only his very next turn, in the same pause, to
    // the presenter (review P2: a later "yes", or one said to someone else, is not this answer)
    const yesFor = w.nudgedAt; w.nudgedAt = null;
    if (!toOther && yesFor && w.pausedAt && yesFor >= w.pausedAt && Date.now() - yesFor < 30_000 && (w.status === 'paused' || w.status === 'waiting') && saysYes(text, [agent?.name, ...(agent?.aliases || [])])) {
      control('resume', { by: ctx.humanId }); w.to = w.by; return 'control';
    }
    // S20 review (P2): words about the room's dials are the room's (floor.mjs onHumanTurn set them): a turn of only those is
    // consumed here, never a task for the presenter; a request beside them is routed without them
    if (!toOther && asksRecording(text)) {
      const left = withoutRoomWords(text);
      if (!left || courtesyOnly(left, [agent?.name, ...(agent?.aliases || [])])) { emit(w, `${human()}: "${oneLine(text, 100)}": the room's mode, set by the room, nobody's task`, { mode: true, context: true }); return 'control'; }
      if (!parseControl(text, { names: [agent?.name, ...(agent?.aliases || [])] })) text = left;
    }
    const c = toOther ? null : parseControl(text, { names: [agent?.name, ...(agent?.aliases || [])] });
    // a progress question first (B129), unless the turn is also a move ("Stop. What's going on?": the stop, then the
    // question is answered from the status)
    if (!c && progress(w, text)) return 'control';
    // B127: a page named in words is a control only when the tour has that page ("go to the lodge page")
    if (c && c.op === 'goto' && c.name && stepByName(w, c.name) < 0) { if (progress(w, text)) return 'control'; } // (not a page of the tour)
    else if (c) {
      try { control(c.op, { n: c.n, name: c.name, device: c.device, by: ctx.humanId, to: c.to || null, present: !!c.present, titled: c.op === 'goto' && !c.name }); } catch (e) { emit(w, `control "${oneLine(text, 60)}": ${e.message}`); }
      w.to = w.by; // (also when the control was refused: he was talking to the tour)
      if (c.rest) alongside(w, c);
      return 'control';
    }
    return route(w, text);
  }

  /** S25 B334 (21 Dec, 15:51:46): "And Claude, did you understand ...? You can go ahead and present now, Codex, but that
   *  was just also a message for Claude" paused Codex's tour (his question to Claude held it), and his "But you can keep
   *  talking, Codex." two seconds later became a question for Codex. A clause in a sentence that names the presenter and
   *  tells it to go on (a resume control, not said no to) is his word to the tour: the turn's ask to someone else does not
   *  hold it. */
  // S25 review P2 (walkthrough.mjs:1667): "Claude, go ahead, but Codex, wait" resumed Codex's paused tour: the "go ahead"
  // was Claude's. Each control clause is bound to whom it is said to: the name it follows ("Claude, go ahead"), else the
  // name right after it ("go ahead and present now, Codex"); only one said to the presenter counts, and a hold said to the
  // presenter anywhere in the turn ("Codex, wait") wins: the tour stays held.
  function carriesOn(w, text) {
    const agent = member(w.by);
    const names = [agent?.name, ...(agent?.aliases || [])].filter(Boolean);
    if (!names.length) return false;
    const esc = (n) => String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const everyone = (ctx.config.participants || []).filter((p) => p.kind !== 'human').flatMap((p) => [p.name, ...(p.aliases || [])].filter(Boolean).map((n) => ({ n, id: p.id })));
    const bare = (c) => { const x = String(c).replace(/^\W*(?:(?:and|but|so|ok(?:ay)?|hey|now|then)\s+)*/i, '').replace(/[\s.!?:]+$/, '').trim(); return everyone.find((e) => new RegExp(`^@?${esc(e.n)}$`, 'iu').test(x))?.id || null; };
    const HOLDS = /\b(?:don'?t|do not|never|not yet|wait|hold on|hold off|stop|pause|stand by)\b/i;
    let goes = false;
    for (const sentence of String(text || '').split(/(?<=[.!?;])\s+/)) {
      const cl = sentence.split(/\s*,\s*|\s+but\s+/i).map((x) => x.trim()).filter((x) => /\p{L}/u.test(x));
      let lead = null; // the name a clause follows, in this sentence
      cl.forEach((c, i) => {
        const v = bare(c);
        if (v) { lead = v; return; }
        // a name inside the clause itself is its addressee; else the name it follows, else the one right after it
        const inner = everyone.find((e) => new RegExp(`^\\W*(?:(?:and|but|so|ok(?:ay)?|hey|now|then)\\s+)*@?${esc(e.n)}(?![\\p{L}\\p{N}])`, 'iu').test(c))?.id;
        const to = inner || lead || (i + 1 < cl.length ? bare(cl[i + 1]) : null);
        if (to !== w.by) return;
        if (HOLDS.test(c) || ['pause', 'stop'].includes(parseControl(c, { names })?.op)) { goes = null; return; }
        if (goes !== null && parseControl(c, { names })?.op === 'resume') goes = true;
      });
    }
    return goes === true;
  }
  /** B334: the tour goes on (or on again) while someone else answers his ask */
  function playOn(w, why) {
    w.to = w.by;
    if (w.status === 'paused' || w.status === 'waiting') { try { control('resume', { by: ctx.humanId }); } catch (e) { emit(w, `resume: ${e.message}`); } }
    emit(w, `${why}: its task; the tour plays on (${human()} told ${nameOf(w.by)} to carry on)`, { playsOn: true });
    return 'routed';
  }

  /** Who a turn that is not a control is for */
  function route(w, text) {
    // B269: "This is not my request." to the presenter: it withdraws what it did (presenterTask says how)
    if (w.to === w.by && REJECTS.test(text) && !callsHost(ctx, text) && !agentsNamed(ctx, text).some((id) => id !== w.by)) return presenterTask(w, text);
    if (callsHost(ctx, text)) { w.to = null; holdFor(w, `${human()} spoke to the host`); return null; } // floor.mjs gives the host the floor back
    // a name anywhere in the turn, after a lead-in too ("And FYI, Claude, ..."): that one's. A request to one agent wins
    // (B125: "I'd like Mango to compare it with what Orchard did" is Mango's); one with no voice of its own gets its task
    // from the turn itself (realtime.mjs, the named-turn path)
    const req = ctx.addressOf?.(text)?.to || null;
    // S25 B333: several agents, each asked for its own part: a task each (realtime.mjs fanOut), not the tour's
    const each = ctx.askedEach?.(text) || null;
    if (each) {
      const who = each.map((x) => nameOf(x.to)).join(', ');
      if (carriesOn(w, text)) return playOn(w, `${human()} asked ${who}`);
      w.to = each.find((x) => x.to !== w.by)?.to || w.to; holdFor(w, `${human()} asked ${who}`);
      if (ctx.floor?.to === w.by) releaseFloor(ctx, `${human()} asked ${who}`);
      emit(w, `${human()} asked ${who}, each for its part: their tasks, not the tour's`, { to: each.map((x) => x.to) });
      return 'routed';
    }
    // (review: "Can Orchard and Mango compare notes?" asks both: the host coordinates, B125)
    if (!req && (ctx.askedAll?.(text)?.length || 0) > 1) return toHost(w, `${human()} asked several agents`);
    const others = req ? (req === w.by ? [] : [req]) : agentsNamed(ctx, text).filter((id) => id !== w.by);
    if (others.length === 1) {
      // a request to it is its task by the named-turn path (realtime.mjs, humanChat): one task, its answer takes the
      // floor the paused presenter gives back now; a turn that only names it hands it the floor (B57)
      if (req) {
        if (carriesOn(w, text)) return playOn(w, `${human()} asked ${nameOf(req)}`); // S25 B334
        w.to = req; holdFor(w, `${human()} asked ${nameOf(req)}`);
        if (ctx.floor?.to === w.by) releaseFloor(ctx, `${human()} asked ${nameOf(req)}`);
        emit(w, `${human()} asked ${nameOf(req)} for something: its task, not the tour's`, { to: req });
        return 'routed';
      }
      const p = voiced(others[0]);
      return p ? toAgent(w, p, `${human()} asked for ${p.name}`) : toHost(w, `${human()} spoke of ${nameOf(others[0])}`); // no voice of its own: the host relays
    }
    if (others.length > 1) return toHost(w, `${human()} spoke to several agents`); // the host coordinates (B125)
    if (req === w.by || agentsNamed(ctx, text).includes(w.by)) return presenterTask(w, text); // (b) he named the presenter
    // names nobody: a call to the room, or a question about the call itself, is the host's (B126)
    if (toRoom(text) || (ABOUT_CALL.test(text) && asksSomething(text))) return toHost(w, `${human()} spoke to the room`);
    if (w.to === w.by) return asksAboutPage(text) ? presenterTask(w, text) : null; // (c), else a remark: context, nobody's task
    // he was talking to someone else: the rest of its ask joins it ('joins': realtime.mjs goOn, only then), a question or
    // request hands that agent the floor, anything else is context
    // (review: a question is a new ask, its own task; only words that ask nothing go on with the last one)
    const asks = asksSomething(text);
    if (!asks && w.to && ctx.tasks?.continues?.(text)?.to === w.to) return 'joins';
    if (!asks) return null;
    const p = w.to ? voiced(w.to) : null;
    return p ? toAgent(w, p, `${human()} went on with ${p.name}`) : toHost(w, `${human()} spoke to the host`);
  }

  /** (b), (c): the presenter's own. A question holds the page: the answer is played, then the tour waits (B127) */
  function presenterTask(w, text, { hold = true } = {}) {
    w.to = w.by;
    if (hold) holdFor(w, `${human()} asked something`);
    // B269 (17:54:20): "go back to slide eight, start from slide eight again" inside his feedback: the room goes back
    // itself (in silence, the page held), so an answer never lets the tour play on past it; the presenter answers there.
    // (review P1: said with a control the room already made, that control is the move: nothing else moves or pauses)
    const nav = hold ? navIn(text) : null; let went = null; let landed = Promise.resolve(null);
    if (nav) {
      try { control('goto', { n: nav, by: ctx.humanId, titled: true }); went = view(w).slide || nav; landed = landing(ctx.navConfirmMs ?? NAV_CONFIRM_MS); } catch (e) { emit(w, `"${oneLine(text, 50)}": ${e.message}`); }
      w.to = w.by;
    }
    const rejects = REJECTS.test(text);
    // the human's own "Alpha, ..." becomes a task on the named-turn path (realtime.mjs), with his words alone. One that
    // carries what the tour knows (a move the room made for it, a rejection) is made here, once, and the turn is
    // consumed so that path makes none (review P2)
    const addressed = ctx.addressOf?.(text)?.to === w.by;
    if (addressed && !went && !rejects) return 'task';
    landed.then((m) => {
      const step = w.steps[w.at]; const next = w.steps[w.at + 1]; const v = view(w);
      // (review P2: what the room did with the move is said as it is: on screen, on its way, or not moved)
      const moved = !went ? '' : m?.landed ? `\nThe room already went back to slide ${went}, as he asked, and holds it: answer there in one line, then wait. To present it again with new lines, walkthrough.control {"op": "resume", "say": "<the slide's new line>"} on his go, or re-plan once from slide ${went} (walkthrough.start continues this walkthrough); never walkthrough.insert pages to restart.`
        : m && m.landed === false ? `\nThe room tried to go back to slide ${went}, as he asked, and the canvas did not move (${m.why || 'no answer'}): walkthrough.control {"op": "goto", "n": ${went}}, then answer there in one line. Never walkthrough.insert pages to restart.`
          : `\nThe room is taking the tour back to slide ${went}, as he asked (its WALK line says when it is on screen): answer there in one line, then wait. Never walkthrough.insert pages to restart.`;
      // B45, B48 (10 Dec): Alpha stopped the tour to answer, answered in two clips, then the resumed slide said it again
      const ask = `${ctx.names?.human || 'The human'} said, during your walkthrough (step ${w.at + 1} of ${w.steps.length}${v.slide ? `, slide ${v.slide} of ${v.slides}` : ''}${step?.show ? `, showing ${label(step.show)}` : ''}): "${oneLine(text, 600)}"\n`
        + 'The walkthrough is paused on this step: never stop or restart it. Answer once, in one clip of one to three spoken sentences, '
        + `with walkthrough.insert {"at": "now", "steps": [{"say": "<your answer>"}]} (add a "show" when a new slide answers it better)${next?.say ? `, and "then_say": the next step's line without what your answer covered` : ''}. `
        + `The room plays your answer; then a tour that was playing on its own plays on by itself (unless ${ctx.names?.human || 'the human'} held the page: a stop, a back, a page), else it stays on this page until ${ctx.names?.human || 'the human'} says next or continue: never go on past it yourself (no next, no resume). A move ${ctx.names?.human || 'the human'} asks for (back, a page, a device) is walkthrough.control (back, goto with n, or device), which answers once the page is on screen. A back or a restart never inserts: no steps he did not ask for. A read-only job: your room block (say, or steps with a new slide) is played the same way.`
        + moved
        + (rejects ? `\nHe rejected what you just did: withdraw it now (walkthrough.undo_insert takes back your last insert; walkthrough.remove {"from_step": N} or {"steps": [...]} the rest), say in one line that it is withdrawn, then do what he asked.` : '')
        + (next?.say ? `\nThe next step's line now: "${oneLine(next.say, 400)}"` : '');
    // B59: titled (a card never quotes the human back), and the human's words passed as `said`: a fragment seconds
    // later joins this task instead of making another (tasks.mjs)
      return ctx.tasks?.create({ to: w.by, ask, title: `Question at step ${w.at + 1}`, said: oneLine(text, 600), expects: { kind: 'other' }, context: { walkthrough: w.id, step: w.at + 1 } }, ctx.humanId)
        .then((r) => emit(w, `${ctx.names?.human || 'the human'} ${r.routed === 'merged' ? 'went on to' : 'asked'} ${nameOf(w.by)}: ${r.task.id}`, { task: r.task.id }));
    }).catch((e) => ctx.bus.emit('system', 'ERROR', `walkthrough question: ${e.message}`));
    return addressed ? 'control' : 'task';
  }

  /** What he said along with a control ("Go back. And make the price bigger.", "Stop. I'm eating."), the move already
   *  made: a question or request about the page is the presenter's; anything else is context (B131: "I'm eating" became
   *  a task) */
  function alongside(w, c) {
    // (a turn naming another agent is never a control: onHuman routes it whole)
    if (progress(w, c.rest)) return;
    if (REJECTS.test(c.rest)) { presenterTask(w, c.rest, { hold: false }); return; } // B269: "Stop. This is not my request." (the control stands)
    // B287: "Keep going." with it: he already said to go on, so nothing in it is answered over the line now playing
    const goOn = c.op === 'resume' || c.op === 'next';
    if (goOn) w.goOn = Date.now();
    // B286 (Test 8, 20:18:52, "Hey guys, no panel please. This is a presentation. Keep going."): words about the room's
    // dials are the room's (floor.mjs onHumanTurn already set them), never a task for the presenter
    const rest = withoutRoomWords(c.rest); // (S20 review P2: clause by clause: a request beside it is kept)
    if (rest !== String(c.rest).trim() && (!rest || courtesyOnly(rest, [nameOf(w.by)]) || !asksAboutPage(rest))) {
      return void emit(w, `${human()} also said: "${oneLine(c.rest, 120)}": the room's mode, set by the room, nobody's task`, { rest: c.rest, context: true, mode: true });
    }
    if (!asksAboutPage(rest)) {
      return void emit(w, `${human()} also said: "${oneLine(c.rest, 120)}": context, nobody's task`, { rest: c.rest, context: true });
    }
    const v = view(w); const n = ctx.names?.human || 'The human';
    const ask = `${n} said, during your walkthrough, with a "${c.op}" the room has already done (now step ${w.at + 1} of ${w.steps.length}${v.slide ? `, slide ${v.slide} of ${v.slides}` : ''}): "${oneLine(rest, 400)}"\n`
      + (goOn
        ? `He already said to go on, and the tour plays on: do what he asks silently. No acknowledgement aloud ("Understood", "Shall I continue?"): drop it. Never walkthrough.insert at "now" over the line playing; a real answer he needs goes in with walkthrough.insert {"at": "next", ...}, after it.`
        : 'It asks for something: do it, or answer it in one clip with walkthrough.insert {"at": "now", "steps": [{"say": "..."}]}. '
          + `The tour stays on this page until ${n} says next or continue: never move it on yourself.`);
    if (!goOn) holdPace(w, `${human()} asked something with "${c.op}"`); // (review: the page it lands on waits for the answer; B287: never when he said go on)
    emit(w, `${human()} also said: "${oneLine(c.rest, 120)}": a task for ${nameOf(w.by)}`, { rest: c.rest });
    ctx.tasks?.create({ to: w.by, ask, title: `Said with "${c.op}" at step ${w.at + 1}`, said: oneLine(rest, 600), expects: { kind: 'other' }, context: { walkthrough: w.id, step: w.at + 1 } }, ctx.humanId)
      .catch((e) => ctx.bus.emit('system', 'ERROR', `walkthrough remark: ${e.message}`));
  }
  /** B87: a deck its maker can present: kept until he takes it up, for OFFER_MS. Nothing is rendered or said yet. */
  function offer(by, plan, { title = null, slides = null, answers = null } = {}) { offered = { by, plan, title, slides, answers, at: Date.now() }; }
  /** He called that answer off: it is not offered any more */
  const takeBack = (id) => { if (offered && id && offered.answers === id) offered = null; };
  /** He takes it: a short yes while its maker was the last one to speak, or a plain "present it" naming it or nobody. */
  function takeOffer(text) {
    const o = offered; if (!o || Date.now() - o.at > OFFER_MS) return null;
    const p = (ctx.config.participants || []).find((x) => x.id === o.by);
    if (!canHoldFloor(ctx, p) || p.paused || callsHost(ctx, text) || agentsNamed(ctx, text).some((id) => id !== o.by)) return null;
    // B282: "get it ready", "set it up", "a good starting screen": the offered deck is staged, never started
    if (asksStage(text) && !agentsNamed(ctx, text).some((id) => id !== o.by)) {
      offered = null;
      start(o.by, o.plan, { title: o.title, slides: o.slides, why: o.title || `${p.name}'s slides`, stage: true });
      return 'control';
    }
    if (!takesOffer(text, [p.name, ...(p.aliases || [])])) return null;
    // the last one who really said something: an "Alright." of the host's between the offer and his yes is not it (11 Dec)
    const lastVoice = [...(ctx.bus.recent || [])].reverse().find((e) => ((e.tag === 'VOICE' && !e.data?.ack) || e.tag === 'SAY') && (words(e.text) > 3 || /\?\s*$/.test(String(e.text || '').trim())));
    if (lastVoice && lastVoice.src !== o.by && !/\b(present|slides?|deck|presentation|walk|through)\b/i.test(text) && !agentsNamed(ctx, text).length) return null; // a yes to somebody else
    offered = null;
    start(o.by, o.plan, { title: o.title, slides: o.slides, why: o.title || `${p.name}'s slides` });
    return 'control';
  }

  /** B54 (10:33:50, "Could we go back to the latest ones you shared?"): just after a walkthrough, "go back", "the
   *  latest ones", "that slide" mean its presenter, not the host (a bare "you" may well be the host). Within PRESENTER_MS of its end, while the presenter is still the
   *  last voice heard and the turn names nobody, the floor goes to the presenter by rule. */
  function afterPresenting(text) {
    const w = last;
    if (!w?.endedAt || Date.now() - w.endedAt > PRESENTER_MS || !DEICTIC.test(String(text || ''))) return null;
    if (callsHost(ctx, text) || agentsNamed(ctx, text).length || ctx.tasks?.continues?.(text)) return null; // the rest of an ask joins its task
    const lastVoice = [...(ctx.bus.recent || [])].reverse().find((e) => e.tag === 'VOICE' || e.tag === 'SAY');
    if (lastVoice && lastVoice.src !== w.by) return null;
    const p = (ctx.config.participants || []).find((x) => x.id === w.by);
    if (!canHoldFloor(ctx, p) || p.paused || ctx.floor?.to === w.by) return null;
    ctx.bus.emit(w.by, 'WALK', `${nameOf(w.by)} presented last: ${ctx.names?.human || 'the human'}'s "${oneLine(text, 60)}" goes to ${nameOf(w.by)}`, { data: { walkthrough: w.id, to: w.by, presenter: true } });
    ctx.handFloor?.(w.by, `${ctx.names?.human || 'the human'} is asking ${nameOf(w.by)} about what it just showed`);
    return 'routed';
  }

  /** Resolves once nobody is presenting */
  const idle = () => new Promise((r) => { if (cur && !ended(cur)) idlers.push(r); else r(); });
  /** B155 review: his explicit hold of a tour that is already still (a stop after his voice cut the line): recorded, so
   *  an answer never lets it play on; nothing else changes */
  function holdHis(kind = 'pause') { const w = cur; if (!w || ended(w)) return; w.holdKind = kind; holdPace(w, `${human()} said stop`); }
  return { onCanvasHand, onCanvasUi, onCanvasReload, holdHis, start, offer, takeBack, offered: (by) => !!offered && offered.by === by, idle, control, landing, noteDevice, insert, remove, undoInsert: (by) => remove(by, { inserted: 'last' }), onHuman, addressee: () => (cur && !ended(cur) ? cur.to : undefined), state: () => view(cur) || null, last: () => view(last), owns: (url) => !!cur && !ended(cur) && !!cur.urls?.has(url), running: () => !!cur && !ended(cur), stop: (why) => { if (cur) stopNow(cur, why || 'stopped'); } };
}

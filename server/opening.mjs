// How the host opens a call (B115, B116; the test call of 12 Dec). Conn's first line was a question from the middle
// of the agenda ("What feels off about the timing right now?..."). A call opens as people open one: hello and who is
// here, what we are working on and why, then the agenda, which Conn shows in its drawer, talks over and checks with the
// human, and closes once it is agreed; then the work. A first-time user is first offered a short tour they try (and
// can skip). Which one: the director's plan (room.opening, set before the human joins), else the local history
// (server/history.mjs): no call before this room on this machine is a first call.
import { directorAway } from './presence.mjs';
import { sessionOffline } from './floor.mjs';

export const OPENING_PLANS = ['first', 'returning'];

/** { plan, note, by, calls_before }: the director's plan if it set one, else the history's (decided here, locally). */
export function openingPlan(ctx) {
  const set = ctx.state?.opening || null;
  const count = ctx.historyBefore?.count || 0;
  const plan = OPENING_PLANS.includes(set?.plan) ? set.plan : count ? 'returning' : 'first';
  return { plan, note: set?.note || '', by: set?.plan ? 'director' : 'history', calls_before: count };
}

const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || '');
/** The whole cast besides the human and the host, by name, the director first, and where each one is: `here`, `joining`
 *  (an attached session not live yet, a remote agent not connected) or `away` (a director the room counts as away, a
 *  paused agent, a paused remote one). A job agent the room runs on demand is always here; a revoked remote agent is not in the cast. */
export function castOf(ctx) {
  const where = (p) => (p.paused || p.remote?.status === 'paused' || ((p.mode === 'director' || p.id === ctx.directorId) && directorAway(ctx)) ? 'away'
    : (p.remote && ctx.agents?.connected && !ctx.agents.connected(p.id)) || sessionOffline(ctx, p) ? 'joining' : 'here');
  const P = (ctx.config?.participants || []).filter((p) => p.kind !== 'human' && p.id !== hostId(ctx) && p.remote?.status !== 'revoked' && p.name);
  return [...P.filter((p) => p.mode === 'director'), ...P.filter((p) => p.mode !== 'director')]
    .map((p) => ({ id: p.id, name: p.mode === 'director' ? `${p.name} (the director)` : p.name, where: where(p) }));
}
/** Who is here now, by name, the director first: "Claude (the director), Planner and Codex". */
export function whoIsHere(ctx) {
  return list(castOf(ctx).filter((c) => c.where === 'here').map((c) => c.name));
}
/** B168 (16 Dec, the quick test): the opening named "Claude the director and Codex" and left Alpha out, whose session had
 *  not joined yet. The opening names the whole cast and says who is not here yet: "Claude (the director) and Codex;
 *  Alpha is joining". Nobody absent is ever said to be here. */
export function castLine(ctx) {
  const c = castOf(ctx);
  const group = (w, word) => { const n = c.filter((x) => x.where === w).map((x) => x.name); return n.length ? `${list(n)} ${n.length > 1 ? 'are' : 'is'} ${word}` : ''; };
  return [list(c.filter((x) => x.where === 'here').map((x) => x.name)), group('joining', 'joining'), group('away', 'away')].filter(Boolean).join('; ');
}

/** B168: no roles question in a short call (a time budget under 15 minutes) or once the agenda is agreed (the host
 *  closed its drawer, or an item is done): the work is already set, so "who plays presenter, critic..." is noise. */
export const CAST_MIN_BUDGET = 15;
/** The room's time budget in minutes, or 0 for none. A budget cleared in the call (null) stays cleared: the config's
 *  default only while none was ever set (undefined). */
export function budgetMin(ctx) {
  const set = ctx.state?.meeting?.budget_min;
  const budget = Number(set === undefined ? ctx.config?.meeting?.budget_min : set);
  return budget > 0 ? budget : 0;
}
export function castWanted(ctx) {
  const budget = budgetMin(ctx);
  if (budget && budget < CAST_MIN_BUDGET) return false;
  return !ctx.agendaAgreed && !(ctx.agenda?.list?.() || []).some((it) => it.status === 'done');
}
const hostId = (ctx) => { const v = (ctx.config?.participants || []).filter((p) => p.kind === 'voice'); return (v.find((p) => p.role === 'host' || p.host) || v[0])?.id; };

/** The brief's first sentence of real context (after any frontmatter and headings), markdown stripped, or '' */
export function briefLead(brief) {
  const body = String(brief || '').replace(/\r\n?/g, '\n').replace(/^\uFEFF?---\n[\s\S]*?\n---[ \t]*(?:\n|$)/, '')
    .split('\n').filter((l) => !/^\s*#{1,6}\s/.test(l)).join('\n'); // headings dropped line by line: the prose under one stays
  const para = body.split(/\n\s*\n/).map((x) => x.trim()).find((x) => x && !/^(>|[-*+] |\d+[.)] |\||```)/.test(x));
  if (!para) return '';
  const plain = para.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim();
  const first = /^.*?[.!?](?=\s|$)/.exec(plain)?.[0] || plain;
  return first.length > 240 ? `${first.slice(0, 237).trimEnd()}...` : first;
}

/** The host's "# Your opening" section: only for a call that has not started (no resume block), conversational host.
 *  It goes to the realtime provider: it carries the plan's guidance, the director's note, who is here and the brief's
 *  first line (both already in the instructions), nothing from the history. */
/** B184 (16 Dec, Test 2): Conn's opening ran 22 s in a 5-minute room (who is on the roster, four goals from the brief,
 *  the three agenda items, a question). A room this short or shorter opens in one or two short sentences. */
export const SHORT_ROOM_MIN = 10;
export const shortRoom = (ctx) => { const b = budgetMin(ctx); return b > 0 && b <= SHORT_ROOM_MIN; };
/** The short opening's minutes (0: the full opening): frozen when the host is minted (realtime.mjs, with openingFrozen),
 *  so a budget changed in the call never rewrites the cached instructions; a preview before then follows the budget. */
export const openingShortOf = (ctx) => ctx.openingShort ?? (shortRoom(ctx) ? budgetMin(ctx) : 0);

export function openingSection(ctx, { brief = '' } = {}) {
  const human = ctx.names.human; const director = ctx.names.director;
  const p = openingPlan(ctx);
  const here = castLine(ctx); const lead = briefLead(brief);
  const notAll = castOf(ctx).some((c) => c.where !== 'here');
  const who = `1. Hello, and who is here, by name, in one short line${here ? `: ${here}` : ` (just you and ${human})`}.${notAll ? ' Name everyone listed; whoever is joining or away is not here yet: say so, never that they are here.' : ''}`;
  const short = openingShortOf(ctx); // B184 review: frozen at mint, never by a preview
  if (short) {
    const steps = [
      '# Your opening (your first words start the call)',
      '',
      `This room is short (${short} minutes): the whole opening is one or two short sentences, under 10 seconds, in one reply. Never a question from the agenda or the brief, never the brief's list of goals, never the agenda items read out.`,
      `${who} Names only, no roles or roster talk.`,
      `2. What we are testing or working on, in a few words${lead ? ` (the brief opens: "${lead}"; take its point, not its detail)` : ''}.`,
      `3. The first move: call show_agenda({ open: true }) with no words before it (the items are on screen: never read them), and end on the first item, for example "start with <its short name>?". Once ${human} agrees, call show_agenda({ open: false }) and start the first item. No agenda yet: ask what ${human} wants from the call.`,
      `The shape: "Hi ${human}, <who> here. We're <what, in a few words>; start with <first item>?"`,
      `If ${human}'s first words only check the line ("can you hear me?"), answer in a few words and give this opening in the same reply.`,
    ];
    // a first call in a short room: no tour, the time is the work's (the director may still ask for one)
    if (p.plan === 'first') steps.push('', `This is ${human}'s first call with Conn Live, but the room is short: no tour.`);
    if (p.note) steps.push('', `${director}'s note for this opening (it wins where it differs): ${p.note}`);
    return steps.join('\n');
  }
  const steps = [
    '# Your opening (your first words start the call)',
    '',
    `Open the way a person opens a call, never from the middle. Your first line is never a question from the agenda, the brief or the playbook, nor any question about the work ("What feels off about...?"): those come once the agenda is agreed.`,
    // B130 (12 Dec, a planning room): Conn opened with "we've got the room set for your project work ... help you
    // think clearly about the next decision": nobody named, a generic purpose
    who,
    `2. What we are working on and why: the topic and the big picture, before any detail. One or two sentences of real context from the brief (the project, what this call is for), never a generic purpose ("help you think clearly about the next decision").${lead ? ` The brief opens: "${lead}"` : ''}`,
    `3. The agenda: call show_agenda({ open: true }) with no words before it, name the items in one sentence (their short names, never their questions), and ask if that is the right plan. Apply what ${human} changes with the agenda tools. Once ${human} agrees, call show_agenda({ open: false }) and start the first item. No agenda yet: ask what ${human} wants from the call.`,
    `Each step is a sentence or two, then wait for ${human}. Never recite the brief.`,
    // B132 (15 Dec, a planning room): "Can you hear me all right?" got "Yes, I can hear you clearly..." and the opening
    // waited until the human asked "What's the topic?"
    `If ${human}'s first words only check the line ("can you hear me?"), answer in a few words and go straight on with your opening in the same reply: who is here, what we are working on, then the agenda. Never wait to be asked what the call is about.`,
  ];
  if (p.plan === 'first') {
    steps.push('', `This is ${human}'s first call with Conn Live. After step 1, offer a short tour ${human} can skip, in one line: "First time here: a three-minute tour, or skip it and start?" Skip: go on with step 2. Yes: three to five minutes, one thing at a time, each something ${human} tries, never a lecture:`,
      '- What this is: a fast conversation that ends somewhere, to brainstorm, work, think, ideate and converge.',
      `- The agents do everything on the screen: views, Markdown docs, web pages, Marver canvases (specs, wireframes, designs, slide decks), the whiteboard. Invite one try: "Ask ${director} to put three ideas on the whiteboard."`,
      '- Anyone can be spoken to by name, and cut off any time.',
      'A short question after each; then step 2.');
  } else {
    // only the guidance leaves the machine: never another session's name, topic, date or count (B117 is local-only)
    steps.push('', `${human} has used Conn Live before: no tour, go straight in.`);
  }
  if (p.note) steps.push('', `${director}'s note for this opening (it wins where it differs): ${p.note}`);
  return steps.join('\n');
}

// B132 (15 Dec, a planning room): after the mic check the host stopped and waited for "What's the topic?". A hearing
// check before the opening has been given is followed by the opening, unprompted: the host is steered once to answer it
// in a few words and go straight on (a reply nobody heard yet is redone with the steer; one already heard is followed by
// the opening as its next reply).
// one sentence that only checks the line ("Hi, can you hear me all right?", "Is my mic working?", "Testing, one, two.")
const HEARING_CORE = String.raw`(?:(?:can|could|do) (?:you|y'all|everyone|everybody|you guys|you all) hear me|(?:am i|is my (?:voice|audio|mic(?:rophone)?)) (?:coming through|audible|working|ok(?:ay)?)|is (?:this|the|my) (?:mic(?:rophone)?|audio|sound) (?:on|working|ok(?:ay)?)|(?:mic(?:rophone)?|sound|audio) check|testing(?: (?:one|1))?(?: (?:two|2))?(?: (?:three|3))?)`;
const HEARING_SENTENCE = new RegExp(String.raw`^(?:(?:hi|hey|hello|okay|ok|so|um+|uh+|right|alright|all right|morning|good morning|guys|there|everyone|conn|con|khan|kon)\s+)*${HEARING_CORE}(?:\s+(?:all ?right|ok(?:ay)?|well|fine|clearly|now|there|properly|guys|everyone))*$`, 'i');
const NOISE_SENTENCE = /^(?:(?:hi|hey|hello|okay|ok|so|um+|uh+|right|alright|all right|morning|good morning|guys|there|everyone|yes|yeah)\s*)+$/i;
const plain = (t) => String(t || '').replace(/[‘’]/g, "'").toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
/** B132 review: the turn only checks the line: every sentence is a hearing check or a greeting, and at least one checks */
export function hearingCheck(text) {
  const sentences = String(text || '').split(/(?<=[.!?])\s+/).map(plain).filter(Boolean);
  return sentences.some((x) => HEARING_SENTENCE.test(x)) && sentences.every((x) => HEARING_SENTENCE.test(x) || NOISE_SENTENCE.test(x));
}
export const OPENING_TURNS = 2; // a hearing check later than his second turn is not the call's start
export const OPENING_STEER = 'That was a hearing check. Answer it in a few words ("Yes, loud and clear.") and go straight on with your opening in the same reply: who is here, what we are working on, then the agenda. Do not wait to be asked what the call is about.';
/** Called with each finished human turn: steers the host into its opening after a hearing check at the start of the
 *  call. Only for a host whose instructions carry the opening now (`ctx.openingLive`: a conversational host minted with
 *  no resume block; never a router, a thin host or a rejoined one), once, and only for a turn that checks the line and
 *  nothing else, spoken to nobody else (`addressed`: the turn's own recipient, if any). true: the steer went out. */
export function openingAfterCheck(ctx, text, { addressed = null } = {}) {
  if (ctx.openingDone || !ctx.openingLive || ctx.hostThin) return false;
  // the host already said a real opening line before he checked the line, and it was heard (a muted reply was not)
  const h = hostId(ctx); const unheard = ctx.rtState?.preempted;
  if ((ctx.bus.recent || []).some((e) => e.tag === 'SAY' && e.src === h && !(e.data?.response_id && unheard?.has?.(e.data.response_id)) && String(e.text || '').split(/\s+/).filter(Boolean).length >= 15)) { ctx.openingDone = true; return false; }
  ctx.openingTurns = (ctx.openingTurns || 0) + 1;
  if (ctx.openingTurns > OPENING_TURNS) { ctx.openingDone = true; return false; }
  if (addressed && addressed !== h) return false;
  const others = (ctx.config?.participants || []).filter((p) => p.kind !== 'human' && p.id !== h).flatMap((p) => [p.name, ...(p.aliases || [])]).filter(Boolean);
  if (others.some((n) => new RegExp(`\\b${String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text))) return false; // "Claude, can you hear me?" is Claude's
  if (!hearingCheck(text)) return false;
  ctx.openingDone = true;
  ctx.bus.emit('system', 'STEER', `[now] ${OPENING_STEER}`, { data: { text: OPENING_STEER, respond: 'now', opening: true } });
  try { ctx.inject?.(ctx.sysItem(`[DIRECTOR] ${OPENING_STEER}\n(Private steering. Act on it; never read it out or mention a director.)`), 'now', { steer: true, route: true }); } catch { /* a full inject queue */ }
  return true;
}

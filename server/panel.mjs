// B273 (17 Dec, Test 7): the panel protocol, in working mode. The human, 18:00:30: "maybe it gives the pre read a few minutes
// before, so agents are ready to speak up concisely, one after the other, and have interesting things to say and show,
// coming prepared with research, white board or taking over the marver canvas to show something they drafted"; 18:12:
// "we don't want to have all the agents always be saying stuff. Maybe if one or two have a very good point, or a
// consensus from the agents in the room, then it does make sense for them to speak up ... blind votes".
//
// A presenter marks panel seams in its walkthrough ("panel": true on the step the panel speaks after); the walkthrough
// gives each one a seam id of its own, stable across inserts and continuations. Everything slow happens during the lead
// time, so a seam costs no silence (review of fix/s19-panel: up to a minute of waiting at the seam was too long live):
// 1. The pre-read: about panel.lead_s (120 s) before the seam, every panel agent gets a silent task: the slides since the
//    last seam (shown) and up to this one (coming), and the ask to prepare ONE point, optionally with a draft to show (a
//    board section, an artifact, a canvas frame). It answers with a room block "panel", kept here and sealed: nothing of
//    it reaches the feed, the board or the files before it wins.
// 2. The blind vote, still before the seam: once every point is in (or panel.vote_s before the seam), the unfinished
//    pre-reads are cancelled and a blind vote opens among the panel on the points, in random order, plus "go on". A
//    point's score is the mean of the OTHER voters' scores (its own voter's only when nobody else scored it); it wins
//    at panel.bar (7 of 10) and above "go on". Its winners' lines are rendered ahead.
// 3. At the seam: votes still missing get at most panel.arrive_wait_s (5 s), then it is decided with what is in. No
//    winner: the presenter just goes on. Winners: the presenter says "Over to the panel.", and the first winner speaks
//    at once, showing its draft first; the next, then the tour plays on.
// B285 (17 Dec, Test 8, 20:17:13 to 20:17:28): a panel of one voted on its own point (Codex, 9 against 3). With fewer
// than 2 panelists there is no vote: the one point is checked against a fixed bar by a simple scorer (soloCheck, code,
// no model and no director round trip, so the seam still costs no silence). It passes when it is a real point (a
// line to say, a point of at least 4 words, a line of 6 to 45 words) and NEW: at least SOLO_NEW (half) of its content
// words are not in the slides' own lines since the last seam. Else the presenter goes on.
// Recording mode retires every seam on the spot (room-mode.mjs); so does the tour ending, or moving past a seam.
// The panel: every job agent with a voice but the presenter and the director, run by the room's jobs (an agent attached
// to a live session cannot hand in a sealed point, so it is left out); config panel.agents narrows it.
import { member } from './config.mjs';
import { oneLine } from './bus.mjs';
import { stripTags } from './speech.mjs';
import { panelOn, panelOffWhy } from './room-mode.mjs';
import { holdFloor, releaseFloor, waitClip } from './floor.mjs';

export const PANEL_DEFAULTS = Object.freeze({ enabled: true, lead_s: 120, vote_s: 30, arrive_wait_s: 5, top: 2, bar: 7 });
export const PASS_ITEM = 'Nothing worth the floor: go on';
export const WORDS_PER_S = 2.5; // a spoken line's pace, for the time to a seam
export const STEP_S = 1.5; // a page turn and its paint, per step
export const MIN_PREP_MS = 10_000; // a pre-read always gets at least this long before its vote
export const DELIVERED_GRACE_MS = 5_000; // a pre-read delivered this long ago with no point registered has none
export const SOLO_NEW = 0.5; // B285: a lone panelist's point is said only when at least this share of its words is new
const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const OPEN = ['queued', 'accepted', 'working'];

export const panelConfig = (ctx) => ({ ...PANEL_DEFAULTS, ...(ctx.config?.panel || {}) });

/** The panel for a tour by `presenter`: every job agent with a voice of its own, but the presenter and the director,
 *  run by the room's jobs (not attached to a live session, not remote, paused or revoked); panel.agents narrows it */
export function panelMembers(ctx, presenter) {
  const only = ctx.config?.panel?.agents;
  return (ctx.config?.participants || []).filter((p) => p.kind === 'agent' && p.id !== presenter && p.id !== ctx.directorId && p.mode === 'job' && p.attached !== true
    && !p.remote && !p.paused && !p.revoked && p.speak_aloud !== false && !!p.voice && (!Array.isArray(only) || only.includes(p.id))).map((p) => p.id);
}

/** The seams of a tour: the indexes of its steps marked panel */
export const seamsOf = (steps) => (steps || []).map((s, i) => (s?.panel ? i : -1)).filter((i) => i >= 0);

/** Seconds from the start of step `from` to the end of step `to` (its words at WORDS_PER_S, the beat after each line,
 *  STEP_S for each page) */
export function secondsBetween(steps, from, to, gap = 0) {
  let s = 0;
  for (let i = Math.max(0, from); i <= to && i < steps.length; i++) {
    const words = stripTags(String(steps[i]?.say || '')).split(/\s+/).filter(Boolean).length;
    s += words / WORDS_PER_S + STEP_S + (steps[i]?.say ? gap : 0);
  }
  return Math.round(s);
}

const slideName = (s, i) => (s?.slide ? `slide ${s.slide}` : `step ${i + 1}`);
/** The pre-read for the seam after step `seam`: the slides since the last seam (shown) and up to this one (coming) */
export function preReadText(tour, seam, { presenter = 'the presenter', human = 'the human', inS = null } = {}) {
  const steps = tour.steps || [];
  const prev = seamsOf(steps).filter((i) => i < seam).at(-1);
  const from = prev === undefined ? 0 : prev + 1;
  const lines = [];
  for (let i = from; i <= seam && i < steps.length; i++) {
    const s = steps[i];
    const said = s?.say ? oneLine(stripTags(s.say), 260) : '(no line)';
    lines.push(`- ${slideName(s, i)}${s?.show ? ` (${oneLine(String(s.show), 60)})` : ''}, ${i <= tour.at ? 'shown' : 'coming'}: "${said}"`);
  }
  const when = inS === null ? 'soon' : inS < 60 ? `in about ${Math.max(5, inS)} s` : `in about ${Math.round(inS / 60)} min`;
  const block = JSON.stringify({ panel: { point: 'the point in at most 12 words', say: '[thoughtfully] What you will say at the pause, two sentences at most.' } });
  return [`Panel pre-read. ${presenter}'s walkthrough${tour.title ? ` "${oneLine(tour.title, 80)}"` : ''} pauses for the panel after ${slideName(steps[seam], seam)}, ${when}. The slides since the last pause, and the coming ones:`,
    ...lines, '',
    `Prepare ONE point for that pause: the single most useful thing you could add for ${human} (a risk, a gap, a sharper option, a fact that changes the picture), new to what the slides already say. Do your research now, quickly: the panel votes on the points before the pause. Optionally prepare something to show with it: a board section (the block's "section"), or a draft as an artifact (the block's "artifact"); it is drawn or written only if your point wins. Do not speak and post nothing now.`,
    `Answer with a room block, and nothing else in it: \`\`\`room\n${block}\n\`\`\` The panel votes blind on every point; only the one or two best are said at the pause, in order, each showing what it made. Nothing worth the floor: {"panel":{"point":"none"}}.`].join('\n');
}

/** The winners of a seam's vote: each point scored by the mean of the other voters' scores (its own voter's only when
 *  nobody else scored it); it wins at `bar` or more and above "go on". Compared unrounded; the score shown is rounded.
 *  -> [{ who, item, score }], best first, at most `top` */
export function pickWinners(ballots, cands, { bar = 7, top = 2, pass = PASS_ITEM } = {}) {
  const all = Object.entries(ballots || {});
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const passMean = mean(all.map(([, b]) => b.scores?.[pass]).filter((x) => typeof x === 'number')) ?? 0;
  const scored = cands.map((c, k) => {
    const others = all.filter(([w]) => w !== c.who).map(([, b]) => b.scores?.[c.item]).filter((x) => typeof x === 'number');
    const own = ballots?.[c.who]?.scores?.[c.item];
    return { who: c.who, item: c.item, raw: others.length ? mean(others) : typeof own === 'number' ? own : null, k };
  });
  return scored.filter((x) => x.raw !== null && x.raw >= bar && x.raw > passMean)
    .sort((a, b) => b.raw - a.raw || a.k - b.k).slice(0, Math.max(0, top)).map(({ who, item, raw }) => ({ who, item, score: Math.round(raw * 10) / 10 }));
}

// B285: the words that carry meaning (four letters or more, not the commonest function words)
const STOP = new Set('that this with from have they them their there what when where which while will would could should about into your just than then also only even more most some such very been were does doing make made like much many over under after before because every other these those being here need needs want wants'.split(' '));
const contentWords = (t) => [...new Set((stripTags(String(t || '')).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{N}]{4,}/gu) || []).filter((w) => !STOP.has(w)).map((w) => w.replace(/(?<=[a-z]{3})(?:ing|ed|es|s)$/, '')))];
/** B285: a lone panelist's point against the fixed bar: a real point, said briefly, and new to the slides since the
 *  last seam (`seen`: their lines). -> { pass, score (0 to 10, the share of new words), why } */
export function soloCheck(cand, seen = '') {
  if (!cand || cand.none || !String(cand.say || '').trim()) return { pass: false, score: 0, why: 'no point to say' };
  const point = String(cand.point || '').split(/\s+/).filter(Boolean).length;
  const said = stripTags(String(cand.say)).split(/\s+/).filter(Boolean).length;
  if (point < 4) return { pass: false, score: 0, why: 'the point is not specific (under 4 words)' };
  if (said < 6 || said > 45) return { pass: false, score: 0, why: `its line is ${said < 6 ? 'too short' : 'too long'} (${said} words; 6 to 45)` };
  const mine = contentWords(`${cand.point} ${cand.say}`); const known = new Set(contentWords(seen));
  if (!mine.length) return { pass: false, score: 0, why: 'nothing in it' };
  const fresh = mine.filter((w) => !known.has(w)).length / mine.length;
  const score = Math.round(fresh * 100) / 10;
  return fresh >= SOLO_NEW ? { pass: true, score, why: null } : { pass: false, score, why: `mostly what the slides already say (${Math.round(fresh * 100)}% new)` };
}

const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
const shuffled = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/** The room's panel. deps.speak(who, cand, seam, aborted) says a winner's point, deps.render(who, text) makes its clip
 *  ahead (tests stand them in) */
export function createPanel(ctx, deps = {}) {
  const seams = new Map(); // seam id -> its state
  const nameOf = (id) => ctx.nameOf?.(id) || id;
  const cfg = () => panelConfig(ctx);
  const on = () => cfg().enabled !== false && panelOn(ctx); // (B286: floor panel, recording off)
  const poll = () => sleep(ctx.panelPollMs ?? 150);
  const emit = (text, data = {}) => ctx.bus.emit('system', 'PANEL', text, { data: { panel: true, ...data } });
  const label = (st) => (st.slide ? `slide ${st.slide}` : `step ${st.step + 1}`);
  const live = (st) => !['done', 'retired'].includes(st.status);

  /** Is there a panel for this tour now? (working mode, the protocol on, at least one member) */
  const wanted = (presenter) => on() && panelMembers(ctx, presenter).length > 0;

  async function cancelTask(tid, why) {
    const t = tid && ctx.tasks?.get?.(tid);
    if (!t || !OPEN.includes(t.status)) return;
    const { cancelTask: cancel } = await import('./actions.mjs');
    await cancel(ctx, tid, why, ctx.directorId).catch((e) => ctx.bus.emit('system', 'ERROR', `panel: ${tid}: ${e.message}`));
  }
  /** Its unfinished pre-reads end: no more points are taken (a ballot never waits behind one in its agent's queue) */
  const cancelPrep = (st, why) => Promise.all(st.members.filter((id) => !st.cands.has(id)).map((id) => cancelTask(st.tasks[id], why)));

  /** A seam that can no longer be reached (the tour ended or moved past it, the room is recording): its work stops */
  function retire(st, why) {
    if (!live(st)) return;
    st.status = 'retired'; st.why = why;
    void cancelPrep(st, `the panel pause after ${label(st)} is off: ${why}`);
    if (st.vote) { const v = ctx.swarm?.votes?.get(st.vote); if (v?.status === 'open') void ctx.swarm.voteClose({ id: v.id }, ctx.directorId || st.by).catch(() => {}); }
    emit(`${st.key}: the pause after ${label(st)} is off (${why})`, { seam: st.key, retired: why });
  }
  const retireAll = (why, pred = () => true) => { for (const st of seams.values()) if (live(st) && pred(st)) retire(st, why); };

  async function sendPreRead(tour, i, inS = null) {
    const key = tour.steps[i]?.seam || `${tour.id}#${i + 1}`;
    if (seams.has(key)) return seams.get(key);
    const members = panelMembers(ctx, tour.by);
    const now = Date.now();
    // (B285: what the slides since the last seam say, for a lone panelist's point)
    const prevSeam = seamsOf(tour.steps).filter((j) => j < i).at(-1);
    const seen = tour.steps.slice(prevSeam === undefined ? 0 : prevSeam + 1, i + 1).map((x) => x?.say || '').join(' ');
    const st = { key, tour: tour.id, by: tour.by, step: i, slide: tour.steps[i]?.slide ?? null, members, tasks: {}, cands: new Map(), none: new Set(), status: 'prep', sent: now,
      eta: now + (inS ?? 0) * 1000, arrived: null, winners: null, seen };
    seams.set(key, st);
    if (!members.length) { st.status = 'done'; st.winners = []; return st; }
    const ask = preReadText(tour, i, { presenter: nameOf(tour.by), human: ctx.names?.human || 'the human', inS });
    const from = ctx.directorId || tour.by;
    // (review P2) dispatch is tracked: the seam never reads "no task yet" as "nothing to wait for"
    st.dispatched = Promise.all(members.map(async (id) => {
      try {
        const r = await ctx.tasks.create({ to: id, ask, title: `Panel pre-read: the pause after ${slideName(tour.steps[i], i)}`, expects: { kind: 'other' }, context: { panel: key } }, from);
        st.tasks[id] = r.task.id;
        if (!live(st)) await cancelTask(r.task.id, 'the panel pause is off'); // (retired while it was being created)
      } catch (e) { st.none.add(id); ctx.bus.emit('system', 'ERROR', `panel pre-read for ${nameOf(id)}: ${e.message}`); }
    }));
    emit(`${key}: pre-read sent to ${members.map(nameOf).join(', ')} for the pause after ${slideName(tour.steps[i], i)} of ${nameOf(tour.by)}'s walkthrough${inS !== null ? ` (about ${inS} s ahead)` : ''}`, { seam: key, members, step: i + 1, in_s: inS });
    st.driving = drive(st).catch((e) => { ctx.bus.emit('system', 'ERROR', `${key}: ${e.message}`); if (live(st) && !st.winners) { st.winners = []; st.status = 'decided'; } });
    return st;
  }

  // every member has its point in, said it has none, or its pre-read ended without one
  const settled = (st) => st.members.every((id) => {
    if (st.cands.has(id) || st.none.has(id)) return true;
    const t = ctx.tasks?.get?.(st.tasks[id]);
    if (!t) return false;
    if (t.status === 'failed' || t.status === 'cancelled') return true;
    return t.status === 'delivered' && Date.now() - Date.parse(t.updated || t.created || 0) > (ctx.panelDeliveredGraceMs ?? DELIVERED_GRACE_MS);
  });
  const arriveMs = () => ctx.panelArriveMs ?? cfg().arrive_wait_s * 1000;

  /** The seam's lead time: the points, then the blind vote, then the winners' clips; all before the seam if it can */
  async function drive(st) {
    await st.dispatched;
    const voteMs = ctx.panelVoteMs ?? cfg().vote_s * 1000;
    const prepEnd = Math.max(st.sent + (ctx.panelMinPrepMs ?? MIN_PREP_MS), st.eta - voteMs);
    while (live(st) && !settled(st) && Date.now() < prepEnd && !st.arrived) { if (!on()) { retire(st, panelOffWhy(ctx)); return; } await poll(); }
    if (!live(st)) return;
    st.status = 'vote';
    await cancelPrep(st, `the panel votes on the points now: the pause after ${label(st)}`); // (review P2)
    const cands = [...st.cands.values()].filter((c) => !c.none && c.say);
    if (!cands.length) return decide(st, [], 'no point prepared');
    const seen = new Map();
    for (const c of cands) { let item = oneLine(c.point, 76); const n = (seen.get(norm(item)) || 0) + 1; seen.set(norm(item), n); if (n > 1) item = `${oneLine(c.point, 70)} (${n})`; c.item = item; }
    st.cands_list = cands;
    // B285: a panel of one never votes on its own point: the fixed bar decides
    if (st.members.length < 2) {
      const c = cands[0]; const r = soloCheck(c, st.seen);
      emit(`${st.key}: one panelist, no vote: ${nameOf(c.who)}'s point ${r.pass ? `clears the bar (${r.score} of 10 new)` : `does not (${r.why})`}`, { seam: st.key, solo: true, pass: r.pass, score: r.score });
      return decide(st, r.pass ? [{ who: c.who, item: c.item, score: r.score }] : [], r.pass ? null : r.why);
    }
    let v;
    try {
      // (review P1) in random order: an item's place never says whose it is
      const r = await ctx.swarm.voteOpen({ items: [...shuffled(cands.map((c) => c.item)), PASS_ITEM], voters: st.members.filter((id) => member(ctx.config, id)), blind: true, title: `Panel, ${label(st)}`, criteria: `worth the floor right now: new, specific, it matters to ${ctx.names?.human || 'the human'}`, scale: 10, board: false, panel: st.key }, ctx.directorId || st.by);
      v = ctx.swarm.votes.get(r.vote); st.vote = r.vote;
    } catch (e) { ctx.bus.emit('system', 'ERROR', `${st.key} vote: ${e.message}`); return decide(st, [], 'the vote could not open'); }
    const v0 = Date.now();
    while (live(st) && v.status === 'open') {
      if (!on()) { retire(st, panelOffWhy(ctx)); return; }
      if (st.arrived ? Date.now() - st.arrived >= arriveMs() : Date.now() - v0 >= voteMs) break; // at the seam: 5 s at most, then what is in
      await poll();
    }
    if (!live(st)) return;
    if (v.status === 'open') await ctx.swarm.voteClose({ id: v.id }, ctx.directorId || st.by).catch(() => {});
    return decide(st, pickWinners(v.ballots, cands, { bar: cfg().bar, top: cfg().top }), null);
  }
  function decide(st, winners, why) {
    if (!live(st)) return;
    st.winners = winners; st.status = 'decided';
    const render = deps.render || ((who, text) => import('./actions.mjs').then(({ renderLine }) => renderLine(ctx, who, text, { early: true })));
    for (const w of winners) { const c = st.cands.get(w.who); if (c && !c.clip) c.clip = Promise.resolve(render(w.who, c.say)).catch(() => null); } // spoken at once at the seam
    const cands = st.cands_list || [];
    emit(`${st.key}: ${winners.length ? `${winners.map((w) => `${nameOf(w.who)} (${w.score})`).join(', then ')} ${winners.length > 1 ? 'speak' : 'speaks'} at the pause` : `nothing reached ${cfg().bar} of 10${why ? ` (${why})` : ''}: the presenter goes on`}${cands.length > winners.length ? `; ${cands.length - winners.length} other point${cands.length - winners.length > 1 ? 's' : ''} not this time` : ''}`, { seam: st.key, vote: st.vote || null, winners });
  }

  /** After each step the tour enters: seams it can no longer reach are retired; the next one's pre-read goes out once
   *  it is within panel.lead_s */
  function onStep(tour) {
    if (!tour) return;
    const ids = new Set(tour.steps.map((s) => s.seam).filter(Boolean));
    const at = new Map(tour.steps.map((s, i) => [s.seam, i]));
    retireAll('the tour moved past it', (st) => st.tour === tour.id && (!ids.has(st.key) || at.get(st.key) < tour.at));
    if (!wanted(tour.by)) { if (!on()) retireAll(panelOffWhy(ctx)); return; }
    const lead = cfg().lead_s;
    for (const i of seamsOf(tour.steps)) {
      if (i < tour.at) continue;
      const key = tour.steps[i].seam || `${tour.id}#${i + 1}`;
      if (seams.has(key)) break; // this one is under way: the next goes out after it
      const inS = secondsBetween(tour.steps, tour.at, i, tour.gap || 0);
      if (inS <= lead) void sendPreRead(tour, i, inS).catch((e) => ctx.bus.emit('system', 'ERROR', `panel pre-read: ${e.message}`));
      break;
    }
  }
  /** The tour ended (done, stopped or replaced): its seams are off */
  const onEnd = (tour) => tour && retireAll('the walkthrough ended', (st) => st.tour === tour.id);

  /** A panel point from a room block (the answer to a pre-read). Sealed: nothing of it reaches the feed. -> { ok, seam } */
  function candidate(who, d, taskId = null) {
    const t = taskId ? ctx.tasks?.get?.(taskId) : null;
    const key = t?.context?.panel || [...seams.values()].reverse().find((x) => x.status === 'prep' && x.members.includes(who))?.key;
    const st = key && seams.get(key);
    if (!st) return { ok: false, why: 'no panel pause is waiting for a point' };
    if (!st.members.includes(who)) return { ok: false, why: 'not on this panel' };
    if (st.status !== 'prep') return { ok: false, why: 'the points are closed for this pause' };
    st.cands.set(who, { who, point: oneLine(d.point, 160), ...(d.none ? { none: true } : {}), ...(d.say ? { say: d.say } : {}), ...(d.show ? { show: d.show } : {}), ...(d.draft ? { draft: d.draft } : {}) });
    emit(`${st.key}: a panel point is in (${st.cands.size} of ${st.members.length}, sealed until the vote)`, { seam: st.key, in: st.cands.size, of: st.members.length });
    return { ok: true, seam: st.key };
  }
  /** A pre-read answered with no point (its block had no "panel"): nothing to wait for from that agent */
  function noPoint(taskId) {
    const t = ctx.tasks?.get?.(taskId); const st = t?.context?.panel && seams.get(t.context.panel);
    if (st) st.none.add(t.to);
  }

  /** At the seam: the winners, waiting at most panel.arrive_wait_s for votes still missing. -> { winners } */
  async function seamReady(tour, i, seamId, { aborted = () => false } = {}) {
    const st = seams.get(seamId || tour.steps[i]?.seam || `${tour.id}#${i + 1}`);
    if (!st) return { winners: [], why: 'no pre-read' };
    if (!wanted(tour.by)) { retire(st, !on() ? panelOffWhy(ctx) : 'no panel'); return { winners: [], why: st.why }; }
    if (!st.arrived) st.arrived = Date.now();
    const until = Date.now() + arriveMs() + 1000;
    while (live(st) && st.status !== 'decided' && Date.now() < until && !aborted()) await poll();
    if (st.status !== 'decided') { retire(st, aborted() ? 'the tour moved on' : 'not decided in time'); return { winners: [] }; }
    return { winners: st.winners || [] };
  }

  /** The winners speak, in order, each showing its draft first. Stops the moment the tour moves or the room records */
  async function seam(tour, i, seamId, { aborted = () => false } = {}) {
    const st = seams.get(seamId || tour.steps[i]?.seam || `${tour.id}#${i + 1}`);
    if (!st || st.status !== 'decided') return { winners: [] };
    st.status = 'speaking';
    const off = () => aborted() || !on() || st.status !== 'speaking';
    const spoke = [];
    for (const w of st.winners) {
      if (off()) break;
      await (deps.speak || speakPoint)(w.who, st.cands.get(w.who), st, off).catch((e) => ctx.bus.emit('system', 'ERROR', `${st.key}: ${nameOf(w.who)}'s point: ${e.message}`));
      spoke.push(w.who);
    }
    if (!off()) st.status = 'done'; else retire(st, !on() ? panelOffWhy(ctx) : 'the tour moved on');
    return { winners: st.winners, spoke };
  }

  /** A winner says its point: its draft drawn or written and shown first (sealed until now), then its line, its clip made
   *  ahead. Never an answer to anything else it owes (no task, no answer id); stops when `off()` */
  async function speakPoint(who, c, st, off) {
    if (!c || off()) return;
    const { doAction } = await import('./actions.mjs');
    const call = { by: who, channel: 'room', panel: true };
    const why = `${nameOf(who)}'s panel point`;
    if (c.draft?.section) await doAction(ctx, 'board.section', { ...c.draft.section, focus: true, reason: why }, call).catch((e) => ctx.bus.emit('system', 'ERROR', `${st.key}: ${nameOf(who)}'s section: ${e.message}`));
    else if (c.draft?.artifact) {
      const a = c.draft.artifact;
      const r = await doAction(ctx, 'artifact.write', { name: a.name, content: a.content, base_version: a.base_version ?? 0, ...(a.title ? { title: a.title } : {}), reason: why }, call).catch((e) => ({ error: e.message }));
      if (!r?.error && !off()) await doAction(ctx, 'artifact.open', { name: r.artifact?.id || a.name, reason: why }, call).catch(() => {});
    } else if (c.show && !off()) {
      const { show } = await import('./directives.mjs');
      await show(ctx, who, c.show, { asked: true, reason: why }).catch(() => {});
    }
    if (off()) return;
    const got = await holdFloor(ctx, who, why, { waitMs: ctx.floorWaitMs ?? 10_000, cancelled: off });
    if (!got) return;
    try {
      const { issueLine, renderLine, cloneLine } = await import('./actions.mjs');
      let url = await (c.clip || renderLine(ctx, who, c.say, { early: true })).catch?.(() => null);
      if (url && c.issued) url = await cloneLine(ctx, url).catch(() => null);
      if (!url || off()) return;
      c.issued = true;
      issueLine(ctx, who, c.say, url, {});
      await Promise.race([waitClip(ctx, url, ctx.clipWaitMs), (async () => { while (!off()) await poll(); })()]);
    } finally { if (ctx.floor?.to === who) releaseFloor(ctx, 'its panel point is said'); }
  }

  const list = () => [...seams.values()].map((st) => ({ key: st.key, status: st.status, members: st.members, in: st.cands.size, ...(st.vote ? { vote: st.vote } : {}), ...(st.winners ? { winners: st.winners } : {}) }));
  return { wanted, onStep, onEnd, sendPreRead, candidate, noPoint, seamReady, seam, retireAll, list, get seams() { return seams; } };
}

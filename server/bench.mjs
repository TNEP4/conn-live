// Proactive bench (skill/director/room.md "Keep the bench busy", skill/agent/SKILL.md section 0):
// when a walkthrough or presentation starts, invite each other idle named agent once, in the background (not aloud),
// to propose in one plain line what it could work on meanwhile. B41 (10 Dec test: "what was this? It should be
// automatic") made a proposal start on arrival; B278 (17 Dec, Test 7) reverses the default: a proposal waits on the card
// with its Accept button until the human says yes (config bench.auto_accept: true brings back the start on arrival, where
// the card only says who is doing what with a small Stop per agent). Either way the work is a quiet background task whose result lands at the next seam, never
// over the presenter, and its cards show the proposal, never the prompt the agent was sent.
import { host } from './config.mjs';
import { oneLine, headline } from './bus.mjs';
import { err } from './store.mjs';
import { parseCast } from './memory.mjs';
import { cannotAnswer } from './limits.mjs';
import { presenterAlone } from './room-mode.mjs';

// B132 (15 Dec, a planning room): bench work started during the director's 2-minute recap ("type-checking and building
// Lodge 7"). Never during the director's own recap, and never a build or a deploy. B141 (15 Dec test, on B132 having
// turned the bench off: "why would we want to do that? the whole point is to multitask / parallelize work"): the bench is
// on unless a room says bench.enabled: false, any presentation gets one, and work starts on arrival with a Stop (B41);
// bench.offer_s > 0 puts a "Not now" window before it starts.
export const PRESENTATION_WHY = /\b(present|presentation|walkthrough|walk through|tour|deck|demo|slides)\b/i;
const DEDUPE_MS = 60_000;
/** B283 (17 Dec, Test 8, 20:15:04): t2 "Codex: ideas for while Alpha presents" came from here: the walkthrough's start
 *  invited the idle agents, in Conn's name, though nobody asked for it, during a presentation the human was introducing to
 *  colleagues. The rule, now firm: Conn never creates a task nobody asked for, and while the presenter is alone
 *  (floor presentation, or recording) never at all unless he asks. So the bench (B141's default on) is opt-in: a room
 *  that wants it says bench.enabled: true, and even then a presentation or a recording gets none. */
export const benchOn = (config) => config?.bench?.enabled === true;
/** B278 (17 Dec, Test 7: Neon's proposal became t6 and ran while Alpha presented, though nobody said yes): bench work
 *  starts only on the human's yes (the card's Accept, or his spoken yes relayed by bench.accept). A room that wants the
 *  old B41 behaviour (work starts on arrival) says bench.auto_accept: true. */
export const benchAuto = (config) => config?.bench?.auto_accept === true;
export const BENCH_MIN_STEPS = 6;
export const WORDS_PER_S = 2.3; // spoken pace (floor.mjs uses the same)
export const BENCH_MIN_WORDS = Math.round(4 * 60 * WORDS_PER_S); // about four minutes of speech
export const OFFER_S = 0; // B141: starts at once (B41); a room's bench.offer_s gives a "Not now" window first
const offerMs = (config) => 1000 * (Number.isFinite(config?.bench?.offer_s) ? Math.max(0, config.bench.offer_s) : OFFER_S);
const RECAP = /\b(recap|summary|where we are|status|progress|readout|check-?in|so far|update)\b/i;
/** B132: work that changes what runs or what is live is never bench work */
export const BENCH_BUILD = /\b(build(?:s|ing)?|rebuild\w*|deploy\w*|publish\w*|ship(?:s|ping)?|releas\w*|push(?:es|ing)?|merg\w*|commit\w*|type-?check\w*|compil\w*|migrat\w*|go(?:es|ing)? live|install\w*|upgrad\w*)\b/i;
const wordsOf = (t) => String(t || '').split(/\s+/).filter(Boolean).length;
/** Why this presentation gets no bench (null: it may). `steps`: the walkthrough's steps; `words`: its spoken words. */
export function benchSkip(ctx, presenterId, { steps = 0, words = 0, title = '' } = {}) {
  if (!benchOn(ctx.config)) return 'off (opt-in: bench.enabled is not true)';
  if (presenterAlone(ctx)) return 'the presenter alone (a presentation, or recording): no bench (B283)';
  // B141: any presentation gets a bench; a room can still ask for a minimum (bench.min_steps)
  const min = Number(ctx.config?.bench?.min_steps) || 0;
  if (min && !(steps >= min || words >= BENCH_MIN_WORDS)) return `a short presentation (${steps} steps, about ${Math.round(words / WORDS_PER_S / 60 * 10) / 10} min of speech)`;
  const director = presenterId === ctx.directorId || (ctx.config.participants || []).find((p) => p.id === presenterId)?.mode === 'director';
  if (director && RECAP.test(title)) return "the director's own recap";
  return null;
}
/** The plan's spoken words (walkthrough steps' say) */
export const planWords = (plan = []) => plan.reduce((n, s) => n + wordsOf(s?.say), 0);
const ING = /^[a-z]+ing\b/i;
/** the proposal as the second half of "Neon is ...": "I'm reviewing X." -> "reviewing X"; null when it does not read so */
export function doingPhrase(text) {
  const t = String(text || '').trim().replace(/^(i'?m|i am|i will be|i'll be)\s+/i, '').replace(/[.!]+$/, '');
  return ING.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : null;
}
const capital = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
// B65 (10 Dec round 4: 9 proposals in 44 min, j3 = j4, j8 = j9): the same idea twice is one proposal
const words = (t) => new Set((String(t || '').toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []));
export function sameProposal(a, b) {
  const x = words(a); const y = words(b);
  if (!x.size || !y.size) return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  let common = 0; for (const w of x) if (y.has(w)) common += 1;
  return common / Math.min(x.size, y.size) >= 0.6;
}

/** Named agents (excluding the director and the presenter) that are currently idle. */
export function idleAgents(ctx, presenterId) {
  const openTasks = ctx.tasks?.list?.({ open: true }) || [];
  const activeJobs = (ctx.jobs?.list?.() || []).filter((j) => j.status === 'running' || j.status === 'queued');
  return (ctx.config.participants || []).filter((p) => {
    if (p.kind !== 'agent' || p.mode === 'director' || p.id === presenterId || p.paused || cannotAnswer(ctx, p.id)) return false;
    if (p.remote) {
      if (p.remote.status !== 'active' || !ctx.agents?.connected?.(p.id)) return false;
    }
    // an engine the room does not allow would only fail the invite (9 Dec e2e: Neon's bench task failed)
    // B8: an attached agent whose live session is offline would only queue a proposal nobody makes
    if (!p.remote && p.attached === true && ctx.tasks?.sessionLive && !ctx.tasks.sessionLive(p.id)) return false;
    if (!p.remote && p.runtime && Array.isArray(ctx.config.runtimes_allowed) && !ctx.config.runtimes_allowed.includes(p.runtime)) return false;
    if (ctx.floor?.to === p.id) return false;
    if (openTasks.some((t) => t.to === p.id || t.owner === p.id)) return false;
    if (activeJobs.some((j) => j.agent === p.id)) return false;
    return true;
  });
}

export function createBench(ctx) {
  // B278: who may say yes for the human: the human, the host voice (relaying his spoken yes), a real director. Review:
  // never ctx.directorId as such (with no director configured it falls back to the first agent), never a panel voice
  const acceptor = (by) => {
    if (!by || by === ctx.humanId) return true;
    const p = (ctx.config.participants || []).find((x) => x.id === by);
    if (!p) return false;
    return p.kind === 'human' || (p.kind === 'agent' && p.mode === 'director') || (p.kind === 'voice' && by === host(ctx.config)?.id);
  };
  const rounds = new Map(); // bench id -> { id, presenter, title, at, invited: Set, proposals: Map, msgId }
  const lastByPresenter = new Map(); // presenter id -> { id, at }
  let seq = 0;

  async function castOf() {
    if (ctx.memory?.cast) return ctx.memory.cast();
    if (ctx.memory?.read) return parseCast(await ctx.memory.read(), ctx.config.participants);
    return { hasCast: false, entries: [], byId: new Map() };
  }

  /** Invite every idle named agent once for this presentation, silently in the background. */
  async function invite(presenterId, { key, title = '', steps = 0, words = 0 } = {}) {
    if (!ctx.live?.() || !ctx.tasks?.create) return null;
    const skip = benchSkip(ctx, presenterId, { steps, words, title });
    if (skip) { ctx.bus.emit('system', 'CHAT', `bench: no bench while ${ctx.nameOf(presenterId)} presents: ${skip}`, { data: { bench: null, skipped: skip } }); return null; }
    const now = ctx.now ? ctx.now() : Date.now();
    if (key && rounds.has(key)) return rounds.get(key);
    const prev = lastByPresenter.get(presenterId);
    if (prev && now - prev.at < DEDUPE_MS && rounds.has(prev.id)) return rounds.get(prev.id);
    // B65: an agent whose earlier proposal still waits for an answer is not asked for another
    const idle = idleAgents(ctx, presenterId).filter((p) => !openProposal(p.id));
    if (!idle.length) return null;

    const id = key || `b${++seq}`;
    const round = { id, presenter: presenterId, title: String(title || '').trim(), at: now, invited: new Set(), proposals: new Map(), msgId: `bench-${id}` };
    rounds.set(id, round);
    lastByPresenter.set(presenterId, { id, at: now });
    if (rounds.size > 40) rounds.delete(rounds.keys().next().value);

    const cast = await castOf();
    const presenterName = ctx.nameOf(presenterId);
    const humanName = ctx.names?.human || 'the human';
    // B283: the room's invite (a room that opted in), never Conn's: from the director when there is one
    const director = (ctx.config.participants || []).find((x) => x.id === ctx.directorId && x.mode === 'director');
    const inviter = director?.id || host(ctx.config)?.id || ctx.humanId;

    for (const p of idle) {
      round.invited.add(p.id);
      const myPart = cast.byId.get(p.id);
      const role = myPart || p.role || '';
      const auto = benchAuto(ctx.config);
      // B41 (10 Dec test, 10:19: "Agents should be proactive within their role and figure out productive ways to contribute")
      const ask = `${presenterName} just started presenting${round.title ? ` ("${round.title}")` : ''}. You are idle while ${humanName} takes it in.\n`
        + (auto
          ? `Be proactive within your role${role ? ` (${role})` : ''}: decide on your own one concrete, productive thing to do in the background meanwhile, the work ${humanName} will want next (for example a follow-up deck, a redesign sketch, or research for the next decision). Nobody approves it. Say what it is in ONE short plain-text line (no markdown, no room block, nothing aloud).\n`
          : `In ONE short plain-text line (no markdown, no room block, nothing aloud), propose one concrete thing you could work on in the background meanwhile that will be useful next${role ? ` (your part is: ${role})` : ''}: for example a follow-up deck, a redesign sketch, or research for the next decision.\n`)
        + `Look, read, review, research or sketch only: never a build, a deploy, a publish, or anything that changes the code or what is live.\n`
        + `Start the line with a verb ending in -ing, under 12 words, as it would read after "${p.name} is": for example "reviewing the three V1 frames for item 2".\n`
        + (auto
          ? `Only name it in this reply: the room shows your line to ${humanName} as an offer he can decline, and starts the work on its own unless he does, as a new task. Do not speak aloud.`
          : `Do not start the work yet and do not speak aloud: wait for ${humanName} to accept.`);
      await ctx.tasks.create({ to: p.id, ask, title: `Ideas for while ${presenterName} presents`, expects: { kind: 'other' }, bench: { id, presenter: presenterId } }, inviter)
        .catch((e) => ctx.bus.emit('system', 'ERROR', `bench invite for ${p.name}: ${e.message}`));
    }
    return { id, presenter: presenterId, invited: [...round.invited] };
  }

  const allProposals = (agentId) => [...rounds.values()].flatMap((r) => [...r.proposals.values()].filter((x) => x.agent === agentId).map((x) => ({ ...x, round: r.id })));
  const openProposal = (agentId) => allProposals(agentId).find((x) => !x.accepted && !x.state) || null; // a declined offer waits for nothing

  // one line per agent: "**Neon** is reviewing ..." once it works, its proposal while it waits for an Accept
  function lineOf(x) {
    const who = `**${ctx.nameOf(x.agent)}**`;
    if (!x.accepted && x.state === 'declined') return `- ${who}: ${x.text} (not now)`;
    if (!x.accepted && x.state === 'lapsed') return `- ${who}: ${x.text} (not started: the presentation ended)`;
    if (!x.accepted && x.state === 'withdrawn') return `- ${who}: ${x.text} (not started: ${ctx.names?.human || 'the human'} needed ${ctx.nameOf(x.agent)})`;
    if (!x.accepted && x.state === 'failed') return `- ${who}: ${x.text} (could not start)`;
    if (!x.accepted && x.offered) { const d = doingPhrase(x.text); return `- ${who} ${d ? `could be ${d}` : `offers: ${x.text}`}; it starts in ${Math.round(x.offered / 1000)} s unless you say not now`; }
    if (!x.accepted) return `- ${who}: ${x.text}`;
    const doing = doingPhrase(x.text);
    const verb = { stopped: 'stopped', cancelled: 'stopped', delivered: 'finished', failed: 'could not finish' }[x.state];
    if (doing) return `- ${who} ${verb || 'is'} ${doing}`; // "Neon is reviewing ...", then "Neon finished reviewing ..."
    return `- ${who}: ${x.text}${verb ? ` (${verb})` : ''}`;
  }

  function renderCard(round) {
    const items = [...round.proposals.values()];
    if (!items.length) return null;
    const waiting = items.filter((x) => !x.accepted && !x.state);
    const actions = [];
    for (const x of items) {
      if (!x.accepted && x.state) continue; // declined, or lapsed: nothing to press
      // B132: an offer he can decline before it starts
      if (!x.accepted && x.offered) actions.push({ id: `stop-${x.agent}`, label: `Not now ${ctx.nameOf(x.agent)}`, action: 'bench.stop', args: { bench: round.id, agent: x.agent }, quiet: true });
      else if (!x.accepted) actions.push({ id: `accept-${x.agent}`, label: `Accept ${ctx.nameOf(x.agent)}`, action: 'bench.accept', args: { bench: round.id, agent: x.agent } });
      // a small Stop while it works (B41); none once it landed, failed or was stopped
      else if (!x.state) actions.push({ id: `stop-${x.agent}`, label: `Stop ${ctx.nameOf(x.agent)}`, action: 'bench.stop', args: { bench: round.id, agent: x.agent }, quiet: true });
      else if (x.state === 'stopped' || x.state === 'cancelled') actions.push({ id: `stop-${x.agent}`, label: `Stop ${ctx.nameOf(x.agent)}`, action: 'bench.stop', args: { bench: round.id, agent: x.agent }, quiet: true, done: true });
    }
    const acceptable = waiting.filter((x) => !x.offered);
    if (acceptable.length > 1) actions.push({ id: 'accept-all', label: `Accept all ${acceptable.length}`, action: 'bench.accept', args: { bench: round.id } });
    const presenting = `${ctx.nameOf(round.presenter)} presents${round.title ? ` (${round.title})` : ''}`;
    const text = waiting.length
      ? `**While ${presenting}**, the bench can work in the background:\n\n${items.map(lineOf).join('\n')}`
      : `In the background while ${presenting}:\n\n${items.map(lineOf).join('\n')}`;
    const msg = ctx.chatPost({ id: round.msgId, who: 'system', via: 'chat', text, ...(actions.length ? { actions } : {}) }, { persist: false });
    ctx.bus.emit('system', 'CHAT', `bench (${round.id}): ${items.map((x) => `${ctx.nameOf(x.agent)}${x.accepted ? (x.state ? ` ${x.state}` : ' working') : ' proposes'}: ${x.text}`).join(' | ')}`, { data: { msg, bench: round.id } });
    return msg;
  }

  /** Called when a bench proposal task is delivered: folds the agent's one-line offer into the shared card and, with
   *  bench.auto_accept: true (B278: off by default), starts the work right away. */
  function recordProposal(benchId, agentId, rawText, taskId) {
    const round = rounds.get(benchId);
    if (!round) return null;
    const clean = oneLine(String(rawText || '').replace(/^[-*•#\s]+/, '').replace(/[*_`]/g, ''), 240).trim();
    if (!clean) return null;
    const prev = round.proposals.get(agentId);
    if (prev?.accepted) return { bench: round.id, agent: agentId, proposal: prev.text }; // already at work on the first one
    // B65: the same idea as an earlier proposal of this agent (any round) is dropped, not shown or started again
    const twin = allProposals(agentId).find((x) => x.taskId !== taskId && sameProposal(x.text, clean));
    if (twin) {
      ctx.bus.emit('system', 'CHAT', `bench (${round.id}): ${ctx.nameOf(agentId)} repeated an earlier proposal (${twin.round}), dropped: ${clean}`, { data: { bench: round.id, repeat: twin.round } });
      return { bench: round.id, agent: agentId, proposal: clean, repeat: twin.round };
    }
    // B132: a build, a deploy or a publish is never bench work: dropped, never shown or started
    if (BENCH_BUILD.test(clean)) {
      ctx.bus.emit('system', 'CHAT', `bench (${round.id}): ${ctx.nameOf(agentId)} proposed a build or a deploy, dropped: ${clean}`, { data: { bench: round.id, dropped: 'build' } });
      return { bench: round.id, agent: agentId, proposal: clean, dropped: 'build' };
    }
    const wait = benchAuto(ctx.config) ? offerMs(ctx.config) : 0;
    const x = { agent: agentId, text: clean, taskId, accepted: false, workTaskId: null, state: null, ...(wait ? { offered: wait } : {}) };
    round.proposals.set(agentId, x);
    const name = ctx.nameOf(agentId);
    const presenter = ctx.nameOf(round.presenter);
    // B132 review: the work only starts while its own walkthrough (round.id) runs and the agent is still free; anything
    // that fails on the way (a full inject queue throws at once) settles the offer instead of escaping a timer
    const touring = () => !ctx.walk || (!!ctx.walk.running?.() && (ctx.walk.state?.()?.id ?? round.id) === round.id);
    const free = () => idleAgents(ctx, round.presenter).some((p) => p.id === agentId);
    const begin = () => {
      if (!touring()) { x.state = 'lapsed'; renderCard(round); return null; }
      if (!free()) { x.state = 'withdrawn'; renderCard(round); return null; }
      try {
        const doing = doingPhrase(clean);
        try { ctx.inject?.(ctx.sysItem(`[BENCH] ${name} ${doing ? `is ${doing}` : `is working on "${clean}"`} in the background while ${presenter} presents; it started on its own and lands as a chat card. Nothing to accept or announce: stay silent while the presentation runs.`), 'no'); } catch { /* a full inject queue: the work still starts */ }
        return accept({ bench: round.id, agent: agentId }, host(ctx.config)?.id || ctx.humanId, { auto: true })
          .catch((e) => { ctx.bus.emit('system', 'ERROR', `bench work for ${name}: ${e.message}`); if (!x.accepted) x.state = 'failed'; renderCard(round); });
      } catch (e) { ctx.bus.emit('system', 'ERROR', `bench work for ${name}: ${e.message}`); x.accepted = false; x.state = 'failed'; renderCard(round); return null; }
    };
    if (benchAuto(ctx.config) && !wait) return { bench: round.id, agent: agentId, proposal: clean, auto: true, started: begin() };
    if (benchAuto(ctx.config)) {
      // B132: shown first as an offer he can decline; it starts on its own after `wait`, if he did not, its walkthrough
      // still runs and the agent is still free
      if (!touring()) { x.state = 'lapsed'; renderCard(round); return { bench: round.id, agent: agentId, proposal: clean, lapsed: true }; }
      const msg = renderCard(round);
      try { ctx.inject?.(ctx.sysItem(`[BENCH] ${name} offers to work in the background while ${presenter} presents: "${clean}". It shows as a one-line offer ${ctx.names?.human || 'the human'} can decline, and starts on its own in ${Math.round(wait / 1000)} s otherwise. Nothing to announce: stay silent while the presentation runs.`), 'no'); } catch { /* a full inject queue: the card still shows */ }
      x.timer = setTimeout(() => {
        x.timer = null;
        try { if (!x.accepted && !x.state && ctx.live?.()) begin(); } catch (e) { ctx.bus.emit('system', 'ERROR', `bench offer for ${name}: ${e.message}`); }
      }, wait);
      x.timer.unref?.();
      return { bench: round.id, agent: agentId, proposal: clean, auto: true, offered: wait, msg };
    }
    const msg = renderCard(round);
    ctx.inject?.(ctx.sysItem(`[BENCH] ${name} offered to work in the background while ${presenter} presents: "${clean}". Shown as a chat card for ${ctx.names?.human || 'the human'} to accept; stay silent while the presentation runs. Start it only if ${ctx.names?.human || 'the human'} says yes to it, never on your own: accept_bench_work { bench: "${round.id}", agent: "${agentId}" }.`), 'no');
    return { bench: round.id, agent: agentId, proposal: clean, msg };
  }

  /** Accepts one proposal (by agent id) or all open proposals on the card: each becomes a quiet background task. */
  async function accept({ bench, agent }, by, { auto = false } = {}) {
    const round = rounds.get(bench);
    if (!round) throw err(404, `no bench proposal "${bench}"`);
    // B278: the human's yes starts bench work. The human, or the host voice or the director relaying it, may accept;
    // a named agent may not start its own (or another agent's) proposal
    if (!auto && !acceptor(by)) throw err(403, `only ${ctx.names?.human || 'the human'} starts bench work (the card's Accept, or his yes relayed by the host or the director): ${ctx.nameOf(by)} cannot accept it`);
    let targets;
    if (agent) {
      const one = round.proposals.get(agent);
      if (!one) throw err(404, `no bench proposal from "${agent}" in "${bench}"`);
      targets = [one];
    } else {
      targets = [...round.proposals.values()];
    }
    const started = [];
    const presenterName = ctx.nameOf(round.presenter);
    const humanName = ctx.names?.human || 'the human';
    for (const x of targets) {
      if (x.accepted || (!agent && x.state)) continue; // "Accept all" leaves what he declined alone
      clearTimeout(x.timer); x.timer = null;
      x.accepted = true; x.state = null;
      const ask = `${auto ? 'You proposed this bench work and the room started it' : `${humanName} accepted your bench proposal`} while ${presenterName} presents${round.title ? ` (${round.title})` : ''}: "${x.text}"\n`
        + `Work on this in the background now. Do not speak aloud or interrupt ${presenterName} while they hold the floor; land your result as a concise card in the chat (or a doc if appropriate) for the next seam.`;
      try {
        // the title is what every card shows (B41): the proposal, never this ask
        const r = await ctx.tasks.create({ to: x.agent, ask, title: capital(headline(x.text)), expects: { kind: 'other' }, context: { bench: round.id } }, by);
        x.workTaskId = r.task.id;
        // B132 review: "Not now" (or Stop) pressed while the task was being made: it is stopped the moment it exists
        if (x.state === 'stopped') { await ctx.tasks.stop?.(r.task.id, { note: 'stopped before it started' }, by)?.catch?.(() => {}); continue; }
        started.push({ agent: x.agent, task: r.task.id, proposal: x.text });
      } catch (e) { x.accepted = false; renderCard(round); throw e; }
    }
    renderCard(round);
    return { ok: true, bench: round.id, started };
  }

  /** B41: stop one agent's bench work (or all of it on the card): its task is stopped (tasks.stop) and its job killed. */
  async function stop({ bench, agent }, by) {
    const round = rounds.get(bench);
    if (!round) throw err(404, `no bench work "${bench}"`);
    const targets = agent ? [round.proposals.get(agent)].filter(Boolean) : [...round.proposals.values()];
    if (agent && !targets.length) throw err(404, `no bench work from "${agent}" in "${bench}"`);
    const stopped = [];
    for (const x of targets) {
      // B132: an offer not started yet is declined: it never starts
      if (!x.accepted && !x.state) { x.state = 'declined'; clearTimeout(x.timer); x.timer = null; stopped.push({ agent: x.agent, task: null, declined: true }); continue; }
      if (!x.accepted || x.state) continue;
      x.state = 'stopped';
      if (x.workTaskId) await ctx.tasks.stop?.(x.workTaskId, { note: `${ctx.nameOf(by)} stopped the bench work` }, by);
      stopped.push({ agent: x.agent, task: x.workTaskId });
    }
    renderCard(round);
    return { ok: true, bench: round.id, stopped };
  }

  /** The human's ask or a floor hand-off goes to this agent: its unasked bench work gives way. A named
   *  agent runs one job at a time (its spec.memory key, jobs.mjs), so the ask would wait behind the bench job. */
  function yieldTo(agentId) {
    // B132 review: an offer of this agent's not started yet is withdrawn: his ask comes first
    for (const round of rounds.values()) {
      const x = round.proposals.get(agentId);
      if (x && !x.accepted && !x.state) { x.state = 'withdrawn'; clearTimeout(x.timer); x.timer = null; renderCard(round); }
    }
    for (const t of ctx.tasks?.list?.({ open: true }) || []) {
      const job = String(t.owner || '').startsWith('job:') ? ctx.jobs?.get?.(t.owner.slice(4)) : null;
      if (t.to !== agentId || !(t.bench || t.context?.bench) || !job?.spec?.memory) continue;
      ctx.tasks.stop(t.id, { note: `bench work stopped: ${ctx.names?.human || 'the human'} needs ${ctx.nameOf(agentId)} now` }, agentId)
        .catch((e) => ctx.bus.emit('system', 'ERROR', `bench work for ${ctx.nameOf(agentId)}: ${e.message}`));
    }
  }

  /** B41: the work task landed, failed or was cancelled: its line says so and its Stop goes. */
  function settled(t) {
    const round = rounds.get(t?.context?.bench);
    if (!round) return;
    const x = [...round.proposals.values()].find((y) => y.workTaskId === t.id);
    if (!x || x.state === 'stopped') return;
    x.state = t.status;
    renderCard(round);
  }

  const list = () => [...rounds.values()].map((r) => ({ id: r.id, presenter: r.presenter, title: r.title, invited: [...r.invited], proposals: [...r.proposals.values()].map(({ timer, ...x }) => x) }));

  return { invite, recordProposal, accept, stop, yieldTo, settled, list };
}

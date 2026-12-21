#!/usr/bin/env node
// Conn Live server: one session folder, one server (locked), bound to 127.0.0.1.
//   node server/index.mjs <session-dir> [--port 4477] [--tailnet] [--tailnet-port 443]
// With the tailnet on, a second loopback listener takes what `tailscale serve` forwards (contract v1.3).
import './legacy-env.mjs';
import { castOf } from './orb-colors.mjs';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { RUNTIME_DIR, openaiKey, human, directorIdOf, listenError, host as hostOf, purposeMissing } from './config.mjs';
import { createAgents } from './agents.mjs';
import { createSession } from './session.mjs';
import { createMemory } from './memory.mjs';
import { createTasks } from './tasks.mjs';
import { createAgentMemory, agentJob, landResult, namedAgent } from './named-agents.mjs';
import { taskPrompt } from './actions.mjs';
import { answerPlan, playDirectives, askedToSee, spokenLines, show as showDirective, standInAnswer } from './directives.mjs';
import { directorPresence, watchPresence, stopPresence, agentSessions, attachedPresence } from './presence.mjs';
import { createWalkthrough } from './walkthrough.mjs';
import { createCanvas } from './canvas.mjs';
import { frameKind, frameViewport, framePhone, screenContext } from './canvas-frames.mjs';
import { allowCanvases } from './canvas-allow.mjs';
import { createHolding } from './holding.mjs';
import { brokenClip } from './clips.mjs';
import { createBench } from './bench.mjs';
import { parseDirectives } from './directives.mjs';
import { requestOf, askedAll, askedEach } from './tasks.mjs';
import { createAgenda } from './agenda.mjs';
import { createMeeting } from './meeting.mjs';
import { createArtifacts } from './artifacts.mjs';
import { createComments } from './comments.mjs';
import { createPages } from './pages.mjs';
import { createView } from './view.mjs';
import { createJobs } from './jobs.mjs';
import { createResearch } from './research.mjs';
import { createReader } from './attachments.mjs';
import { createRealtimeLogger, createCaptionsMeter } from './realtime.mjs';
import { createHandler } from './http.mjs';
import { rgBin } from './files.mjs';
import { createDevices } from './devices.mjs';
import { startTailnet } from './tailnet.mjs';
import { closeFloor, releaseFloor, tellHost } from './floor.mjs';
import { createThinRoom } from './thin-room.mjs';
import { createAgendaKeeper } from './agenda-keeper.mjs';
import { startDiagnose } from './diagnose.mjs';
import { createSwarm } from './swarm.mjs';
import { createPanel } from './panel.mjs';
import { modeState, purposeFloor, setPurposeFloor } from './room-mode.mjs';
import { createScreen } from './screen.mjs';
import { createSettingsLog } from './settings-log.mjs';
import { createUsageMeter } from './usage-room.mjs';
import { createLeases } from './leases.mjs';
import { createAcknowledgements } from './acknowledgements.mjs';
import { qrSvg, qrText } from './qr.mjs';
import { historyBefore, syncHistory } from './history.mjs';
import { openingPlan } from './opening.mjs';

export const runtimeFile = () => path.join(RUNTIME_DIR, 'current.json');

// clock: { now() -> ms } (tests inject one; the human-wins window, proposals and timestamps read it)
// agentsListen: "tailscale" or an IP for the agent-only listener (overrides remote.listen; contract v1.3)
// tailnet: { https_port? } to serve the room to the tailnet (else config.json `tailnet.enabled`); false = never
export async function startServer({ dir, port, quiet = false, clock, agentsListen = process.env.CONN_LIVE_AGENTS_LISTEN || undefined, tailnet } = {}) {
  if (agentsListen !== undefined && listenError(agentsListen)) throw new Error(`--agents-listen: ${listenError(agentsListen).replace('remote.listen ', '')}`);
  const overrides = port ? { port: Number(port) } : process.env.CONN_LIVE_SERVER_PORT ? { port: Number(process.env.CONN_LIVE_SERVER_PORT) } : {};
  const ctx = await createSession(dir, { overrides, ...(clock ? { now: () => clock.now() } : {}) });
  ctx.port = ctx.config.port;
  const token = crypto.randomBytes(24).toString('hex');
  let server; let remoteServer;
  try {
    ctx.humanId = human(ctx.config).id;
    // who the CLI/MCP acts for by default: the director, else the first roster agent (null: no agent in the roster)
    ctx.directorId = directorIdOf(ctx.config);
    ctx.tts = new Set(); // AbortControllers of speech being synthesised (room.end aborts them)
    ctx.agenda = await createAgenda(ctx);
    ctx.artifacts = createArtifacts(ctx);
    ctx.usage = createUsageMeter(ctx); // the usage ledger (contract v1.11)
    ctx.leases = createLeases(ctx); // one writer per file (v1.5)
    ctx.memory = createMemory(ctx);
    ctx.meeting = createMeeting(ctx); ctx.meeting.agendaChanged(); ctx.meeting.start(); // the time budget and outcomes (contract v1.9)
    ctx.bus.tap((type, p) => { if (type === 'artifact' && p.artifact) ctx.memory.noteDelivery(p.artifact); });
    ctx.pages = createPages(ctx); // B99: pages, their parts and controls by name
    await ctx.artifacts.scan();
    ctx.comments = createComments(ctx);
    ctx.view = await createView(ctx, { artifacts: ctx.artifacts });
    await ctx.finishMigration(); // agenda.md and view.json now hold what state.json used to
    ctx.jobs = await createJobs(ctx);
    // remote agents join the roster before tasks load (their open tasks go back to their queues on a restart)
    ctx.agents = await createAgents(ctx);
    const reloadConfig = ctx.reload;
    // B259: every participant's orb colour, as the app paints it, in state.json for agents and the director
    const syncCast = () => { const cast = castOf(ctx.config); if (JSON.stringify(cast) !== JSON.stringify(ctx.state.cast)) { ctx.state.cast = cast; ctx.saveState(); } };
    ctx.reload = async () => { await reloadConfig(); ctx.agents.attach(); syncCast(); if (ctx.live()) void ctx.acks?.warm(); };
    syncCast();
    ctx.bus.tap((type) => { if (type === 'config') syncCast(); }); // (S18 review P3) a remote agent joining changes the roster without a reload
    ctx.research = await createResearch(ctx);
    ctx.reader = createReader(ctx); await ctx.reader.load(); // images the human shares are read (v1.2)
    ctx.agentMemory = await createAgentMemory(ctx); // named agents' conversations in this room (engines.json)
    // a task to a named agent runs on its own engine, as it, and its answer lands in the room as it (contract v1.3);
    // anything else falls back to the room's brain
    const startJob = (t, onDone) => {
      const p = namedAgent(ctx, t.to);
      // the director's stand-in (B7, B9): its room block is parsed and stripped here; the room plays it as the director
      if (!p) return ctx.jobs.start({ runtime: ctx.config.brain.runtime, model: ctx.config.brain.model, tools: ctx.config.brain.allowed_tools, by: t.from, agent: t.to, task: t.title || t.ask, taskId: t.id, ...(t.title ? { title: t.title } : {}), prompt: taskPrompt(ctx, t),
        onDone: (j, ok) => (ok && ctx.live() && t.to === ctx.directorId ? onDone(j, ok, standInAnswer(ctx, t, j.result)) : onDone(j, ok)) });
      const ctxLines = [t.context?.artifact && `It concerns the artifact artifacts/${t.context.artifact}.`, t.context?.part && `It is about its part "${t.context.part}".`, t.context?.quote && `The passage in question: "${t.context.quote}"`, t.screen?.line].filter(Boolean).join(' ');
      // (S20 review P1: a private task's own words, never its public placeholder; its job is private too)
      const spec = agentJob(ctx, p, { ask: `${t.private ? ctx.tasks?.askOf?.(t) ?? t.ask : t.ask}${ctxLines ? `\n\n${ctxLines}` : ''}`, by: t.from, task: t,
        onDone: (j, ok) => {
          if (!ok || !ctx.live()) return onDone(j, ok);
          if (t.bench) return onDone(j, ok, { summary: parseDirectives(j.result).text.trim(), aloud: false });
          landResult(ctx, p, t, j.result, j.spec.pen).then((x) => {
            // what the room will play for it (its room block; a floor hand-off always speaks): decided before the
            // delivery, so the host voice is told the agent says it itself and does not relay it too
            const plan = t.private ? null : answerPlan(ctx, p.id, x, { floor: !!t.floor });
            onDone(j, ok, { ...x, plan, aloud: !!p.voice && p.speak_aloud !== false && spokenLines(plan).length > 0 });
          }, (e) => { ctx.bus.emit('system', 'ERROR', `${p.name}'s doc: ${e.message}`); onDone(j, ok); });
        } });
      if (t.bench) spec.silent = true;
      if (t.private) { delete spec.pen; Object.assign(spec, { private: true, thread: t.private.thread, to: t.private.to }); }
      return ctx.jobs.start(spec);
    };
    // after a named agent's task is delivered: its room block, played as it (directives.mjs). Never for a private task.
    ctx.playAnswer = (t, landed) => {
      if (t?.to === ctx.directorId && landed?.standin) return playStandIn(t, landed);
      const p = namedAgent(ctx, t?.to);
      if (!p || t.private || !landed?.plan || !ctx.live()) return null;
      // B131: a job of an agent whose own live session is here is its stand-in: it never resumes or moves that agent's tour
      return playDirectives(ctx, p.id, landed.plan, { asked: !!t.floor || !!landed.plan.asked || askedToSee(ctx, t.ask), floor: !!t.floor && ctx.floor?.to === p.id, why: `${p.name} answers ${t.id}`, answers: t.id, standin: !!ctx.tasks?.attached?.(p.id), stage: !!t.floor?.stage })
        .catch((e) => ctx.bus.emit('system', 'ERROR', `${p.name}'s room block: ${e.message}`));
    };
    // the director's stand-in, after its task is delivered (B7, B9): a floor task speaks in the director's voice (the
    // floor is taken now: it was never handed to the absent director), anything else only shows or highlights
    const playStandIn = (t, landed) => {
      const d = ctx.directorId;
      if (t.private || !landed?.plan || !ctx.live()) return null;
      return playDirectives(ctx, d, landed.plan, { asked: !!t.floor || askedToSee(ctx, t.ask), floor: !!t.floor, why: `${ctx.nameOf(d)}'s stand-in answers ${t.id}`, answers: t.id })
        .catch((e) => ctx.bus.emit('system', 'ERROR', `${ctx.nameOf(d)}'s stand-in: ${e.message}`));
    };
    ctx.tasks = await createTasks(ctx, { startJob });
    watchPresence(ctx); // B7: the director's presence reaches the app, the host's context and the feed
    ctx.addressOf = (text) => requestOf(ctx, text); // B125: a request to one named agent anywhere in the turn
    ctx.askedAll = (text) => askedAll(ctx, text); // B131 review: a joint request (several agents asked to act) is the host's
    ctx.askedEach = (text) => askedEach(ctx, text); // S25 B333: several agents, each asked for its own part: a task each
    // the room-side player for walkthroughs (a tour, a deck): lines rendered up front, controls handled without a model
    const { renderLine, cloneLine, issueLine, prerenderHostLine, doAction } = await import('./actions.mjs');
    // B54, B57: the room hands the floor by rule (a turn naming another agent mid-walkthrough, "you" after a
    // presentation), the same path as the host's hand_floor, in the host's name
    ctx.handFloor = (to, why) => doAction(ctx, 'floor.hand', { to, ...(why ? { why } : {}) }, { by: hostOf(ctx.config).id, channel: 'room' })
      .then((r) => { // declined (its session offline, its model at the limit): nobody reads this note, so the host gets it, and the floor
        if (r?.ok === false && r.note) { if (!r.held) releaseFloor(ctx, 'the hand-off was declined'); tellHost(ctx, `[FLOOR] ${r.note}`, r.held ? 'no' : 'now'); } // (B273: held by a recording, the presenter keeps its floor)
        return r;
      })
      .catch((e) => { ctx.bus.emit('system', 'ERROR', `hand the floor to ${to}: ${e.message}`); return null; });
    // B44, B55, B132: one short holding line in the host's voice (the agent's own doing note, or nothing) when an agent owns the turn and nobody has spoken for 5 s
    // (B124: a stop while it was being made ends it, as speakAloud does for any line)
    ctx.holding = createHolding(ctx, { say: async (by, text) => { const stopped = ctx.stoppedAt || 0; const url = await cloneLine(ctx, await prerenderHostLine(ctx, text)); ctx.requireLive(); if ((ctx.stoppedAt || 0) !== stopped) return; issueLine(ctx, by, text, url, { ack: true, holding: true }); } });
    ctx.acks = createAcknowledgements(ctx, {
      render: (by, text, options) => renderLine(ctx, by, text, options),
      clone: (url) => cloneLine(ctx, url),
      issue: (by, text, url, options) => issueLine(ctx, by, text, url, options),
    });
    // B107: the canvas on stage, moved by postMessage (Marver 0.47 drive) instead of by its address
    ctx.canvas = createCanvas(ctx, clock ? { now: () => clock.now() } : {});
    ctx.walk = createWalkthrough(ctx, {
      render: (by, text) => renderLine(ctx, by, text, { early: true }),
      broken: (url) => brokenClip(ctx, url),
      clone: (url) => cloneLine(ctx, url),
      issue: (by, text, url, opts) => issueLine(ctx, by, text, url, opts),
      show: (by, s, o) => showDirective(ctx, by, s, o),
      drive: (by, steps, o) => ctx.canvas.drive(steps, { ...o, by }),
      canvasOf: (tab) => ctx.canvas.candidate(tab),
      frameKind: (url, frame) => frameKind(ctx, url, frame), // B127: a desktop page plays at Fill Window
      frameViewport: (url, frame) => frameViewport(ctx, url, frame), // B136: a phone frame's own size, named on a canvas that keeps the device
      framePhone: (url, frame) => framePhone(ctx, url, frame), // B160: a phone screen plays at device mobile
      canvasInfo: (tab) => ctx.canvas.info(tab), // B136: what the canvas sends (ready.events), its last state
      canvasUntil: (tab, kind, ms) => ctx.canvas.until(tab, kind, ms), // B136: in sight again, free again
      canvasReady: (tab, ms) => ctx.canvas.readyWithin(tab, ms), // B148: step 1 waits for its canvas
      // B273: the panel protocol (server/panel.mjs): a pre-read before each seam, the vote and the winners at it
      seamReady: (tour, i, seam, o) => ctx.panel.seamReady(tour, i, seam, o),
      seam: (tour, i, seam, o) => ctx.panel.seam(tour, i, seam, o),
      seamWanted: (by) => !!ctx.panel?.wanted(by),
      onStep: (tour) => ctx.panel?.onStep(tour),
      onEnd: (tour) => ctx.panel?.onEnd(tour),
    });
    ctx.screenContext = (o) => screenContext(ctx, o); // B128: an ask about the screen carries its frame and a screenshot
    ctx.bench = createBench(ctx);
    ctx.swarm = createSwarm(ctx); // B254: the shared ledger, blind vote rounds and the director's open goals
    ctx.panel = createPanel(ctx); // B273: pre-reads, panel points, the seams' blind votes and their winners
    ctx.picks = new Map(); // card id -> its current pick (derived from the cards, replaced on every pick)
    for (const a of ctx.artifacts.list().filter((x) => /\.choices\.json$/.test(x.id))) {
      try { const c = await ctx.store.readJson(`artifacts/${a.id}`); ctx.picks.set(c.id, { card: c.id, title: c.title, options: (c.picked || []).map((id) => c.options.find((o) => o.id === id)?.title).filter(Boolean) }); } catch { /* skip */ }
    }
    if (ctx.state.status === 'ending') { ctx.state.status = 'ended'; ctx.saveState(); }
    // B117: the local history. The calls before this room are counted once, at start (the host's opening reads it,
    // B116); the director's Claude Code session comes from the environment it started the room in (or a watch ping);
    // this room's line is written when the call starts and kept up to date on every lifecycle change ('room' pushes)
    ctx.serverStartedAt = Date.now(); // a running stretch older than this was left open by a server that died
    try { ctx.historyBefore = historyBefore(ctx.dir); } catch (e) { ctx.historyBefore = { count: 0, last: null }; ctx.bus.emit('system', 'ERROR', `history: ${e.message}`); }
    // the director's session is the call's only once it directs a live call: an ended room inspected from another
    // Claude Code session keeps who directed it
    ctx.pendingDirectorSession = process.env.CONN_LIVE_DIRECTOR_SESSION || process.env.CLAUDE_CODE_SESSION_ID || null;
    ctx.directorSessionSeen = (id) => {
      if (!id) return;
      if (ctx.live() && ctx.state.call_started_at && !ctx.state.ended) { if (id !== ctx.state.director_session) { ctx.state.director_session = id; ctx.saveState(); syncHistory(ctx); } }
      else ctx.pendingDirectorSession = id;
    };
    ctx.onHostJoin = () => { // a join starts (or resumes) the counted stretch, and makes a waiting director session the call's
      if (ctx.pendingDirectorSession && ctx.pendingDirectorSession !== ctx.state.director_session) { ctx.state.director_session = ctx.pendingDirectorSession; ctx.saveState(); }
      ctx.pendingDirectorSession = null;
      syncHistory(ctx, { event: 'join' });
    };
    ctx.bus.tap((type) => { if (type === 'room') syncHistory(ctx); });
    ctx.historyTimer = setInterval(() => { if (ctx.live() && ctx.state.call_started_at) syncHistory(ctx); }, 60_000); // a crash loses a minute at most
    ctx.historyTimer.unref?.();
    const rtLog = createRealtimeLogger(ctx);
    ctx.thinHost = createThinRoom(ctx); // v1.8: the thin host, in shadow beside Conn or live as the host
    ctx.agendaKeeper = createAgendaKeeper(ctx); // v1.15 (B37): the agenda follows the room's consensus
    ctx.diagnose = startDiagnose(ctx); // B181: known failure shapes, found by code, one FLAG line each for the director's watch
    // B265: a room with no purpose was cast from another room's roster (Test 6: Alpha in a naming room): say so at once
    // (S18 review P2: said again when a director's watch attaches, since the watch tails the feed from its end)
    ctx.purposeFlag = () => ctx.store.readText('brief.md').catch(() => '').then((b) => {
      if (ctx.config.purpose || !purposeMissing(b)) return false;
      ctx.bus.emit('system', 'FLAG', 'room has no purpose: write the Purpose line of brief.md (what this room is for, what it should leave behind) and cast the agents for it, never from another room (B265)', { data: { diagnose: 'no-purpose', bug: 'B265' } });
      return true;
    });
    ctx.purposeFlag().catch(() => {});
    // B286: a room whose config.json sets no floor starts on presentation when its brief or agenda says an agent presents
    // (re-read when the agenda changes; room.mode, and config.json's floor or mode, always win: room-mode.mjs floorOf)
    const purpose = () => ctx.store.readText('brief.md').catch(() => '').then((b) => { setPurposeFloor(ctx, purposeFloor(b, ctx.agenda?.text?.() || '')); }); // (S20 review P2: a change is pushed)
    ctx.purposeFloor = purposeFloor(await ctx.store.readText('brief.md').catch(() => ''), ctx.agenda?.text?.() || ''); // (at start: nothing to push yet)
    ctx.bus.tap((type) => { if (type === 'agenda') purpose().catch(() => {}); });
    ctx.screen = createScreen(ctx); // B80: the voices know what is on screen right now
    ctx.settingsLog = createSettingsLog(ctx); // B97: what agents change in the settings, told once, undone in a click
    ctx.captionsMeter = createCaptionsMeter(ctx);
    ctx.status = () => ({
      title: ctx.config.title, dir: ctx.dir, session: ctx.session, port: ctx.port, status: ctx.state.status, mode: modeState(ctx), panel: ctx.panel?.list() || [], ended: ctx.state.ended || null, room: ctx.room(), control: { tab: ctx.control?.owner() || null },
      connected: rtLog.rt.connected && ctx.bus.clients.size > 0 && Date.now() - rtLog.rt.lastEventAt < 5 * 60e3, clients: ctx.bus.clients.size,
      participants: ctx.config.participants.map(({ id, kind, name, role, mode, runtime }) => ({ id, kind, name, role, mode, runtime })),
      cast: castOf(ctx.config).map(({ id, name, color, initial }) => ({ id, name, color, initial })), // B259: each orb's colour, as the app paints it
      history: { calls_before: ctx.historyBefore.count }, opening: openingPlan(ctx), // B116, B117 (the lines themselves: history.list, director only)
      agenda: ctx.agenda.list(), agenda_rev: ctx.agenda.rev(), time: ctx.meeting.status(), jobs: ctx.jobs.list(), presence: ctx.jobs.presence(), director: directorPresence(ctx), sessions: agentSessions(ctx), attached: attachedPresence(ctx), view: ctx.view.get(),
      artifacts: ctx.artifacts.list().map((a) => `${a.id} v${a.version}`), research: ctx.research.list(), usage: ctx.state.counters,
      agents: ctx.agents.listing().agents.map(({ id, name, runtime, status, connected, working, last_seen }) => ({ id, name, runtime, status, connected, working, last_seen })),
      last_events: ctx.bus.recent.slice(-15).map((e) => ({ seq: e.seq, ts: e.ts, src: e.src, tag: e.tag, text: e.text.slice(0, 300) })),
    });
    ctx.artifacts.watch();
    ctx.devices = createDevices(ctx, clock ? { now: () => clock.now() } : {});
    // a pairing link for a phone (contract v1.3): the URL carries the one-time secret in its fragment
    ctx.pairLink = () => {
      if (!ctx.remote) return null;
      const p = ctx.devices.pair();
      const link = `${ctx.remote.url}pair#p=${p.secret}`;
      return { url: link, code: p.code, expires_at: p.expires_at, svg: qrSvg(link, { title: 'Pairing code for this room' }) };
    };
    const handler = createHandler(ctx, { rtLog, token });
    const clientError = (_e, sock) => { try { sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* gone */ } };
    server = http.createServer(handler);
    server.on('clientError', clientError);
    await new Promise((resolve, reject) => {
      server.once('error', (e) => reject(Object.assign(new Error(e.code === 'EADDRINUSE' ? `Port ${ctx.port} is in use. Pass --port <n> or set "port" in config.json.` : e.message), { code: e.code })));
      server.listen(ctx.port, '127.0.0.1', resolve);
    });
    await ctx.agents.listen({ override: agentsListen });
    // the tailnet: at start (--tailnet, tailnet.enabled), or later without a restart (agents.listen, contract v1.5)
    // one lifecycle at a time (review v1.5, 8): an "off" that arrives while a start is pending waits for it, then stops
    // it, so the room is never left on the tailnet after "off" has returned
    let tnChain = Promise.resolve();
    const tnSerial = (fn) => { const r = tnChain.then(fn, fn); tnChain = r.catch(() => {}); return r; };
    ctx.tailnetOn = (tn = {}) => tnSerial(() => tailnetOnNow(tn));
    ctx.tailnetOff = () => tnSerial(() => tailnetOffNow());
    ctx.tailnetIdle = () => tnChain;
    const tailnetOnNow = async (tn = {}) => {
      if (ctx.tailnet) return ctx.remote;
      // the tailnet listener: loopback too, on a port of its own; only `tailscale serve` is pointed at it
      const rs = http.createServer(handler.remote);
      rs.on('clientError', clientError);
      await new Promise((resolve, reject) => { rs.once('error', reject); rs.listen(0, '127.0.0.1', resolve); });
      remoteServer = rs; ctx.remotePort = rs.address().port;
      try {
        ctx.tailnet = await startTailnet({ httpsPort: Number(tn.https_port ?? ctx.config.tailnet?.https_port ?? 443), targetPort: ctx.remotePort,
          onLost: (why) => ctx.bus.emit('system', 'ERROR', `tailnet: tailscale serve stopped${why ? ` (${why})` : ''}; phones cannot reach the room until it is restarted with --tailnet`) });
      } catch (e) { remoteServer = null; await new Promise((r) => { rs.close(() => r()); rs.closeAllConnections?.(); }); throw e; }
      ctx.remote = { host: ctx.tailnet.host, origin: ctx.tailnet.origin, url: ctx.tailnet.url };
      return ctx.remote;
    };
    const tailnetOffNow = async () => {
      if (!ctx.tailnet) return null;
      const t = await ctx.tailnet.stop().catch((e) => ({ clean: false, error: e.message, off: '' }));
      ctx.tailnet = null; ctx.remote = null;
      const rs = remoteServer; remoteServer = null;
      if (rs) await new Promise((r) => { rs.close(() => r()); rs.closeAllConnections?.(); });
      return t;
    };
    const tn = tailnet === false ? null : tailnet || (ctx.config.tailnet?.enabled ? {} : null);
    if (tn) await ctx.tailnetOn(tn);
  } catch (e) {
    // wake agent long-polls and drop open connections (SSE streams, keep-alives) first, or close() waits on them forever
    await ctx.agents?.close().catch(() => {});
    for (const srv of [remoteServer, server]) { try { srv?.closeAllConnections?.(); } catch { /* best effort */ } }
    await new Promise((r) => (remoteServer?.listening ? remoteServer.close(() => r()) : r()));
    await new Promise((r) => (server?.listening ? server.close(() => r()) : r()));
    clearInterval(ctx.historyTimer);
    ctx.devices?.close(); ctx.artifacts?.close(); ctx.memory?.stop(); await ctx.jobs?.shutdown(); ctx.store.unlock(); throw e;
  }

  const runtime = { port: ctx.port, dir: ctx.dir, session: ctx.session, pid: process.pid, token, started: new Date().toISOString(), ...(ctx.remote ? { tailnet: ctx.remote.url } : {}) };
  try {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true, mode: 0o700 });
    const tmp = `${runtimeFile()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(runtime, null, 2), { mode: 0o600 }); fs.renameSync(tmp, runtimeFile());
    // per-session runtime file, so the CLI can target a room by port or folder when several run
    fs.writeFileSync(path.join(RUNTIME_DIR, `port-${ctx.port}.json`), JSON.stringify(runtime, null, 2), { mode: 0o600 });
  } catch { /* the CLI then needs CONN_LIVE_TOKEN */ }

  const rg = rgBin(); const key = openaiKey() ? 'found' : 'MISSING';
  if (ctx.live()) void ctx.acks.warm();
  ctx.bus.emit('system', 'CONNECT', `server ready on http://localhost:${ctx.port} (ripgrep ${rg ? 'found' : 'missing'}, OpenAI key ${key})${ctx.remote ? `; on the tailnet at ${ctx.remote.url}` : ''}`, { data: { port: ctx.port, dir: ctx.dir, ...(ctx.remote ? { tailnet: ctx.remote.url } : {}) } });
  if (!quiet) {
    console.log(`conn-live ready: http://localhost:${ctx.port}`);
    console.log(`  session  ${ctx.dir}  (${ctx.state.status})`);
    console.log(`  search   ${rg ? 'ripgrep' : 'ripgrep missing (search_files off)'}; roots: ${ctx.config.search_roots.join(', ') || '(none)'}`);
    console.log(`  key      OpenAI ${key}`);
    const ag = ctx.agents.listing();
    console.log(`  agents   ${ctx.config.scope} room; remote agents reach ${ag.endpoints.map((e) => `${e.url} (${e.reach})`).join(', ')}${ag.listen_error ? `\n  agents   WARNING ${ag.listen_error}` : ''}`);
    if (ctx.remote) {
      const p = ctx.pairLink();
      console.log(`  tailnet  ${ctx.remote.url}  (your tailnet only, through tailscale serve; never the public internet)`);
      console.log('  phone    scan with the phone camera to join (works once, for 5 minutes; "Join from phone" in the room makes a new one):\n');
      console.log(qrText(p.url, { color: !!process.stdout.isTTY }).replace(/^/gm, '    '));
      console.log(`\n           or open ${ctx.remote.url} on the phone and type ${p.code}`);
    }
  }
  { const le = ctx.agents.listing().listen_error; if (le) ctx.bus.emit('system', 'ERROR', le); }

  let closing = null;
  const close = () => (closing ||= (async () => {
    // the tailnet goes first: no phone reaches a room that is shutting down, and the serve mapping is gone before we exit
    await ctx.tailnetIdle?.(); // a start still pending (agents.listen) lands first, so it is stopped here too
    if (ctx.tailnet) {
      const t = await ctx.tailnet.stop().catch((e) => ({ clean: false, error: e.message, off: '' }));
      ctx.tailnetStopped = t;
      if (!quiet) {
        if (t.clean) console.log('tailnet: tailscale serve mapping removed; serve status is back to what it was before the room started');
        else console.error(`tailnet: tailscale serve status is not what it was before the room started${t.error ? ` (${t.error})` : ''}. Check it with: tailscale serve status${t.off ? `; remove a leftover mapping with: ${t.off}` : ''}`);
      }
    }
    await new Promise((r) => (remoteServer ? (remoteServer.close(r), remoteServer.closeAllConnections?.()) : r()));
    ctx.devices.close();
    ctx.canvas?.close();
    clearTimeout(ctx.endTimer);
    ctx.meeting?.stop();
    closeFloor(ctx); // no floor timer fires after the room closes
    stopPresence(ctx);
    ctx.diagnose?.stop();
    ctx.agendaKeeper?.stop?.(); ctx.settingsLog?.stop(); ctx.screen?.stop();
    await ctx.agendaKeeper?.idle().catch(() => {});
    await ctx.thinHost?.close().catch(() => {}); // a brain with a process (the claude CLI) goes with the room
    ctx.acks?.stop(); ctx.holding?.stop();
    ctx.memory?.stop(); // B159 review: no status lapse fires after the room closes
    ctx.reader?.stop();
    ctx.artifacts.close();
    for (const ac of ctx.tts) ac.abort();
    await ctx.agents.close(); // open long-polls answer, the agent listener closes
    await ctx.jobs.shutdown();
    await ctx.pages?.close(); // a page half written is kept, and says so
    await ctx.artifacts.flush(); // a board's open editing burst is kept
    ctx.bus.closeAll();
    await new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
    await ctx.saveStateNow().catch(() => {});
    clearInterval(ctx.historyTimer);
    syncHistory(ctx, { event: 'close' }); // B117: a call the server stops mid-way says so, with its minutes
    await ctx.record?.flush(); // the last lines said before shutdown reach transcript.md
    await ctx.store.flush();
    for (const f of [runtimeFile(), path.join(RUNTIME_DIR, `port-${ctx.port}.json`)]) {
      try { if (JSON.parse(fs.readFileSync(f, 'utf8')).pid === process.pid) fs.unlinkSync(f); } catch { /* none */ }
    }
    ctx.store.unlock();
  })());
  return { server, ctx, token, close };
}

// Run in the foreground until a signal arrives
export async function runForeground(opts) {
  const s = await startServer(opts);
  // B107: this room's page may drive local Marver canvases, hands included (12 Dec test: agents may "fully drive
  // things"). Only a real start, never a test room; in the background, the room is already up
  allowCanvases(s.ctx).catch((e) => s.ctx.bus.emit('system', 'CANVAS', `allowing canvases: ${e.message}`));
  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { if (stopping) process.exit(1); stopping = true; s.close().finally(() => process.exit(0)); });
  return s;
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--port'); const t = argv.indexOf('--tailnet-port');
  const dir = argv.find((a, j) => !a.startsWith('--') && argv[j - 1] !== '--port' && argv[j - 1] !== '--tailnet-port');
  if (!dir) { console.error('usage: node server/index.mjs <session-dir> [--port 4477] [--tailnet] [--tailnet-port 443]'); process.exit(1); }
  const tailnet = argv.includes('--tailnet') || t >= 0 ? (t >= 0 ? { https_port: Number(argv[t + 1]) } : {}) : undefined;
  runForeground({ dir, port: i >= 0 ? argv[i + 1] : undefined, tailnet }).catch((e) => { console.error(e.message); process.exit(1); });
}

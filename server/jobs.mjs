// Background jobs: a read-only runtime child per job, or in-process media work (image generation), all under one
// scheduler: at most 3 running and 10 queued. Steps stream onto the bus and onto a chat message; the caller's onDone
// decides what the room hears. Timeouts escalate SIGTERM -> SIGKILL. Shutdown stops admission, waits for jobs that
// are between admission and spawn (they recheck cancellation right before spawning), then kills every child.
import './legacy-env.mjs';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import fs from 'node:fs';
import path from 'node:path';
import { adapter, stepTag, jobEnv, resolveMcpServers, writeMcpConfig, agentMcpEnv, makeScratch, dropScratch, signalGroup, stageDirs } from './runtimes.mjs';
import { createHash } from 'node:crypto';
import { err } from './store.mjs';
import { headline } from './bus.mjs';
import { writeRefusal, liveWriteRoots, PAGE_MARK } from './named-agents.mjs';
import { realish, insideAny } from './leases.mjs';
import { limitOf, setLimit, clearLimit, jobModel } from './limits.mjs';
import { humanAsk } from './chat-answer.mjs';
import { parseDirectives, repeatsChat } from './directives.mjs';

export const MAX_RUNNING = 3;
export const MAX_QUEUED = 10;
// B99: a page is on the stage, not in the chat or the feed: there, the answer is the words before it
const withoutPage = (t) => { const i = String(t).search(PAGE_MARK); return i < 0 ? t : `${t.slice(0, i).trim() || 'A page'}\n\n(the page is on the stage)`; };
const KILL_GRACE_MS = 3000;

export async function createJobs(ctx) {
  const { bus, store } = ctx;
  const jobs = new Map();
  const queue = [];
  const starting = new Set(); // run() promises between admission and spawn
  let closing = false;
  let seq = (await store.list('jobs')).reduce((m, f) => Math.max(m, Number((f.match(/^j(\d+)\.jsonl$/) || [])[1] || 0)), 0);

  const running = () => [...jobs.values()].filter((j) => j.status === 'running');
  // one job per named agent at a time (its conversation memory): a follow-up waits for the previous turn
  const keyOf = (j) => j.spec.memory?.key || null;
  const keyBusy = (j) => !!keyOf(j) && running().some((r) => r !== j && keyOf(r) === keyOf(j));
  const launchable = () => { const i = queue.findIndex((j) => !keyBusy(j)); return i >= 0 ? queue.splice(i, 1)[0] : null; };
  function presence() {
    const r = running(); const last = r[r.length - 1];
    const agents = {};
    for (const j of [...r, ...queue]) { const a = (agents[j.agent] ||= { state: 'busy', jobs: 0 }); a.jobs += 1; a.activity = j.steps.at(-1)?.label || `working on: ${j.task.slice(0, 80)}`; }
    return { director: r.length ? 'busy' : 'idle', jobs: r.length, queued: queue.length, agents, ...(last ? { activity: agents[last.agent].activity } : {}) };
  }
  const pushPresence = () => bus.push('presence', presence());
  const cwdOf = () => (fs.existsSync(ctx.config.brain.cwd || '') ? ctx.config.brain.cwd : ctx.dir);

  // start({ task, prompt, runtime, model, tools, by, agent, label, memory?: { key, get(), set(id), clear() }, onStart, onDone }) or
  // start({ task, work(signal) -> result, by, agent, label, onDone }) for media -> job id (queued or running)
  function start(spec) {
    if (closing) throw err(503, 'the server is shutting down');
    ctx.requireLive();
    // the queue cap holds whatever makes a job wait (no free slot, or its agent busy with an earlier turn)
    if (queue.length >= MAX_QUEUED && (running().length >= MAX_RUNNING || (spec.memory?.key && running().some((r) => keyOf(r) === spec.memory.key)))) throw err(429, `too many background jobs (${MAX_RUNNING} running, ${MAX_QUEUED} queued); wait for one to finish`);
    const media = typeof spec.work === 'function';
    const a = media ? null : adapter(ctx, spec.runtime); // gate before queueing
    const mcp = a?.mcp ? resolveMcpServers(ctx.config.brain.mcp_servers, cwdOf()) : null; // unknown names fail admission
    const id = media ? `img${++seq}` : `j${++seq}`;
    const job = { id, task: spec.task, by: spec.by, agent: spec.agent || ctx.directorId || 'system', runtime: media ? 'media' : spec.runtime, status: 'queued', steps: [], result: '',
      queuedAt: Date.now(), parent: bus.turn.id, pt0: bus.turn.t0, spec, mcp };
    jobs.set(id, job);
    ctx.state.counters.jobs += 1; ctx.saveState();
    // a private ask (the card's Privately): its words and its answer stay off the feed, the record and the chat card
    bus.emit(spec.by, 'JOB+', `${id} [${job.runtime}${job.agent !== ctx.directorId ? ` as ${job.agent}` : ''}${spec.memory?.get?.() ? ', resuming' : ''}] ${spec.private ? '(a private ask)' : spec.label || spec.task}`, { span: { id: `job-${id}`, parent: job.parent, start: Date.now() - job.pt0 }, data: { job: id, task: spec.private ? '(private)' : spec.task, by: spec.by, agent: job.agent, runtime: job.runtime, ...(spec.named ? { named: true } : {}), ...(spec.taskId ? { task_id: spec.taskId } : {}) } });
    postChat(job);
    if (running().length < MAX_RUNNING && !keyBusy(job)) launch(job); else { queue.push(job); pushPresence(); }
    return id;
  }
  function launch(job) {
    const p = run(job).catch((e) => finish(job, `failed: ${e.message}`, false));
    starting.add(p); p.finally(() => starting.delete(p));
  }

  function postChat(job, persist = false) {
    if (job.runtime === 'media' || job.spec.silent) return null;
    // B230 (Test 5, 13:47:29): a private ask's card is a thinking state while it works (the app draws it); done, its
    // answer takes the card's place (the asker's onDone posts it under the same id, server/actions.mjs privateAnswer),
    // so nothing is posted here: no "Answered privately." above the answer
    if (job.spec.private) {
      if (job.status === 'done') return null;
      return ctx.chatPost({ id: `job-${job.id}`, who: job.agent, via: 'chat', private: true, ...(job.spec.thread ? { thread: job.spec.thread, to: job.spec.to } : {}), text: job.status === 'running' || job.status === 'queued' ? 'Working on a private ask.' : `Private ask ${job.status}.`, job: job.id, status: job.status, steps: [] }, { persist });
    }
    // B41: a card shows the task's title or a one-line headline of it, never the prompt the agent was sent (the feed has it)
    // B205 review: a named agent's direct ask (no task): its card shows the answer without its room block, and none at all
    // when the block's chat lines are the answer (they post themselves, each its own message)
    if (job.status === 'done' && !job.spec.taskId && job.spec.named) {
      const parsed = parseDirectives(job.result); const lines = parsed.directives?.chat || [];
      const body = lines.length && repeatsChat(parsed.text, lines) ? '' : withoutPage(parsed.text);
      if (!String(body || '').trim()) return ctx.chatPost({ id: `job-${job.id}`, who: job.agent, via: 'chat', text: '', job: job.id, status: job.status, gone: true }, { persist });
      return ctx.chatPost({ id: `job-${job.id}`, who: job.agent, via: 'chat', text: body, job: job.id, status: job.status, steps: job.steps.map(({ label, state }) => ({ label, state })), ...(humanAsk(ctx, job.spec.by) ? { asked: 'human' } : {}) }, { persist });
    }
    const what = job.spec.title ? headline(job.spec.title, 120) : headline(job.task);
    const text = job.status === 'queued' ? `Queued: ${what}` : job.status === 'running' ? (job.spec.title ? what : `Working on: ${what}`)
      : job.status === 'done' ? (job.spec.taskId ? `Done: ${what}` : withoutPage(job.result)) : job.status === 'cancelled' ? `Stopped: ${what}`
        : `Job ${job.id} ${job.status}${job.spec.sealed ? '' : `: ${job.result}`}`; // a task's answer is its own message (a sealed ballot's never)
    // B200: the card of an ask the human made (chat or speech) is marked: the app shows it without its tool rows
    // B201: a task's "Done: ..." is a placeholder: the delivery replaces it with the answer, at the answer's post time
    const placeholder = job.status === 'done' && !!job.spec.taskId;
    return ctx.chatPost({ id: `job-${job.id}`, who: job.agent, via: 'chat', text, job: job.id, status: job.status, steps: job.steps.map(({ label, state }) => ({ label, state })), ...(humanAsk(ctx, job.spec.by) ? { asked: 'human' } : {}), ...(placeholder ? { placeholder: true } : {}) }, { persist });
  }

  async function runWork(job) {
    job.abort = new AbortController(); pushPresence();
    try { finish(job, String((await job.spec.work(job.abort.signal)) ?? ''), true); } catch (e) { finish(job, job.cancelled ? 'cancelled' : e.message, false, job.cancelled ? 'cancelled' : 'failed'); }
  }

  async function run(job) {
    job.status = 'running'; job.t0 = Date.now();
    if (job.spec.work) return runWork(job);
    const a = adapter(ctx, job.runtime);
    let logKey = `jobs/${job.id}.jsonl`;
    for (;;) { try { await store.create(logKey); break; } catch (e) { if (e.status !== 409) { finish(job, `cannot open job log: ${e.message}`, false); return; } jobs.delete(job.id); job.id = `j${++seq}`; jobs.set(job.id, job); logKey = `jobs/${job.id}.jsonl`; } }
    if (job.cancelled || closing) { finish(job, 'cancelled', false, 'cancelled'); return; } // recheck right before spawn
    postChat(job); pushPresence();
    // an engine may check (and pin) what the job would run on before it spawns (hermes: never Grok / xAI)
    let pinned = null;
    try { pinned = a.preflight ? await a.preflight(job.spec) : null; } catch (e) { finish(job, e.message, false); return; }
    if (job.cancelled || closing) { finish(job, 'cancelled', false, 'cancelled'); return; }
    const who = (ctx.config.participants || []).find((p) => p.id === job.spec.agent);
    job.model = jobModel(ctx, who, job.spec.model || pinned?.model); // B40: a limited agent's jobs run on its fallback_model
    // the agent's own effort, else the brain's: low by default, so a live room is not kept waiting on long thinking
    job.effort = job.spec.effort || (ctx.config.participants || []).find((p) => p.id === job.spec.agent)?.effort || ctx.config.brain.effort || 'low';
    try { job.spec.onStart?.(job); } catch { /* best effort */ }
    spawnOnce(job, a, logKey, job.spec.memory?.get?.() || null);
  }

  const mcpWarned = new Set();
  function agentMcpFor(a, s, agent) {
    const p = s.named && a.agentMcp ? (ctx.config.participants || []).find((x) => x.id === agent) : null;
    // B261: the adapter's own servers (antigravity: fetch) come first, unless the agent's config turns them off (fetch: false)
    const list = p ? [...new Set([...(p.fetch === false ? [] : a.defaultMcp || []), ...(Array.isArray(p.mcp) ? p.mcp : [])])] : [];
    if (!list.length) return { names: [], env: {} };
    const r = agentMcpEnv(list);
    for (const n of r.missing) {
      if (mcpWarned.has(`${agent}:${n}`)) continue; mcpWarned.add(`${agent}:${n}`);
      bus.emit('system', 'ERROR', `${p.name || agent}: MCP server "${n}" has no key (set ${n.toUpperCase()}_API_KEY or add it to ~/.claude.json mcpServers.${n}.env); running without it`);
    }
    return r;
  }

  // one child for the job; an engine that could not resume a stale conversation is run once more, fresh
  function spawnOnce(job, a, logKey, resume) {
    const s = job.spec; const b = ctx.config.brain;
    const dirs = [ctx.dir, ...ctx.config.search_roots, ...ctx.config.memory_roots].filter((d) => fs.existsSync(d));
    const cwd = cwdOf();
    let child;
    try {
      const mcpFile = (job.mcpFile ||= writeMcpConfig(job.mcp)); job.cleanup = mcpFile?.cleanup;
      const state = a.memory ? path.join(ctx.dir, '.engines', a.id) : undefined; // the engine's own data, per room
      // B142: a folder of its own to write in (codex: its working folder), kept across a re-run, deleted when the job ends
      if (a.scratch && !job.scratch) { job.scratch = makeScratch(job.id); try { job.scratchReal = fs.realpathSync(job.scratch); } catch { /* no staged writes */ } }
      // v1.5: a named agent with a write grant, on an engine that asks before each write: its stdin carries lease replies
      // (cut down to the grant as it stands at launch: a revoke while the job was queued reaches it, review v1.5, 2)
      // B280: an engine that stages its writes (codex) holds a grant too; its stdin stays closed (no lease replies)
      job.write = (a.writes || a.stages) && s.named && Array.isArray(s.write) ? liveWriteRoots(ctx, job.agent, s.write) : [];
      // v1.13: a named agent's allowlisted MCP servers (keys travel in the env, never argv; no key: it runs without)
      const am = agentMcpFor(a, s, job.agent);
      child = spawn(a.bin(), a.args({ prompt: s.prompt, cwd, dirs, model: job.model, effort: job.effort, tools: s.tools || b.allowed_tools, mcpConfig: mcpFile?.file, permissionMode: b.permission_mode, resume, state, write: job.write, mcp: am.names, partial: !!s.pen, scratch: job.scratch, roots: ctx.config.search_roots.filter((d) => fs.existsSync(d)) }),
        { cwd, env: jobEnv({ CONN_LIVE_JOB: job.id, ...am.env }), stdio: [a.writes && job.write.length ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
      child.stdin?.on('error', () => {}); // the engine may exit before a reply lands
    } catch (e) { finish(job, `could not start ${job.runtime}: ${e.message}`, false); return; }
    job.child = child;
    const dec = new StringDecoder('utf8');
    let buf = ''; let errTxt = ''; let text = ''; let result = null; let ok = false; let failure = null; let stale = false;
    const markLast = (state) => { const st = job.steps.at(-1); if (st && st.state === 'running') st.state = state; };
    const handle = (line) => {
      if (!line.trim()) return;
      let m; try { m = JSON.parse(line); } catch { return; }
      for (const o of a.parse(m, { resume, scratch: job.scratch, write: job.write })) {
        if (o.kind === 'step') {
          // B278 review: a sub-agent's step carries its brief; a private ask or a sealed ballot keeps it to itself
          if ((s.private || s.sealed) && /subagent/i.test(String(o.tool || ''))) o.label = 'sub-agent: (a private brief)';
          markLast('done'); job.steps.push({ label: o.label, state: o.failed ? 'failed' : o.done ? 'done' : 'running', tool: o.tool });
          bus.emit('tool', stepTag(o.tool), `${job.id} ${o.label}`, { span: { id: `job-${job.id}-s${job.steps.length}`, parent: `job-${job.id}`, start: Date.now() - job.pt0 }, data: { job: job.id, tool: o.tool, ...(o.failed ? { refused: true } : {}) } });
          postChat(job); pushPresence();
        } else if (o.kind === 'text') text = o.text;
        else if (o.kind === 'partial') { if (o.end) s.pen?.stop(); else s.pen?.text(o.text); }
        else if (o.kind === 'delta') { text += o.text; s.pen?.text(o.text); }
        else if (o.kind === 'session') { if (o.id) job.session = o.id; }
        else if (o.kind === 'usage') addUsage(job, o.usage);
        else if (o.kind === 'result') { result = o.text ?? text; ok = o.ok; }
        else if (o.kind === 'error') { failure = o.text; stale = !!o.stale; if (o.kill || /file change/.test(o.text)) { job.violation = true; kill(job, 'SIGKILL'); } }
        else if (o.kind === 'lease') leaseReply(job, child, o).catch(() => {});
        else if (o.kind === 'wrote') wrote(job, o.path);
        else if (o.kind === 'staged') for (const p of o.paths || []) stage(job, p);
      }
    };
    child.stdout.on('data', (d) => {
      if (!s.pen) store.append(logKey, d).catch(() => {});
      buf += dec.write(d); let i; let kept = '';
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (s.pen && !line.startsWith('{"type":"stream_event"')) kept += `${line}\n`; handle(line); }
      if (kept) store.append(logKey, kept).catch(() => {}); // the answer as it is typed stays out of the job's log: it comes whole at the end
    });
    child.stdout.on('error', () => {});
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { errTxt = (errTxt + d).slice(-10000); });
    child.stderr.on('error', () => {});
    const timeoutMs = Number(b.timeout_s || 240) * 1000;
    clearTimeout(job.timer);
    job.timer = setTimeout(() => { job.timedOut = true; kill(job, 'SIGTERM'); }, Math.max(1000, timeoutMs - (Date.now() - job.t0)));
    child.on('error', (e) => { failure = `could not run ${job.runtime}: ${e.message}`; });
    child.on('close', (code) => {
      clearTimeout(job.killTimer);
      { const tail = buf + dec.end(); if (s.pen && tail.trim()) store.append(logKey, tail).catch(() => {}); handle(tail); } // the last record may have no newline
      // B280: what it staged and the room has not put in place yet (a shell write, the last patch) lands before the job ends
      // B280 review: only a job that succeeded: a stopped, timed-out or failed one may have left a half-written file
      if (a.stages && job.write?.length && job.scratch && !job.violation && !job.cancelled && !job.timedOut && !failure && ok) { stageSweep(job).catch(() => {}).finally(() => settle(code)); return; }
      settle(code);
    });
    const settle = (code) => {
      const out = String(result ?? text ?? '').trim();
      if (stale && resume && !job.cancelled && !job.timedOut && !closing && ctx.live()) { // the stored conversation is gone: once more, fresh
        s.memory?.clear?.(); job.session = null;
        job.steps.push({ label: 'the earlier conversation was not found; starting a new one', state: 'done', tool: 'note' }); postChat(job);
        spawnOnce(job, a, logKey, null); return;
      }
      clearTimeout(job.timer);
      if (job.session && !job.violation) { try { s.memory?.set?.(job.session); } catch { /* best effort */ } }
      // B40: a usage or rate limit is a room fact (the orb, the host's Right now); with a fallback_model the job runs
      // once more on it
      const limit = !job.cancelled && !job.timedOut && (failure || !ok || !out) ? limitOf(`${failure || ''}\n${out}\n${errTxt}`) : null;
      if (limit) {
        const l = setLimit(ctx, job.agent, { ...limit, source: job.runtime, job: job.id });
        if (l.fallback_model && job.model !== l.fallback_model && !closing && ctx.live()) {
          job.model = l.fallback_model;
          job.steps.push({ label: `model limit: running again on ${l.fallback_model}`, state: 'done', tool: 'note' }); postChat(job);
          spawnOnce(job, a, logKey, resume); return;
        }
      }
      if (job.cancelled) finish(job, 'cancelled', false, 'cancelled');
      else if (job.timedOut) finish(job, `timed out after ${timeoutMs / 1000}s${out ? `; partial: ${out.slice(0, 300)}` : ''}`, false);
      else if (failure || !ok || !out) finish(job, failure || out || `(no result; exit ${code}) ${errTxt.trim().slice(-400)}`, false);
      else finish(job, out, true);
    };
  }

  // B280: a staged write (codex). Its staging folder maps to a granted folder (runtimes.mjs stageDirs); the room checks
  // the target as it checks an Antigravity write (inside the grant as it stands now, never the room's data or a dot
  // folder, never a symlink), takes the lease for the agent, and writes the file itself (temp file, then rename). One at
  // a time per job, in the order they landed; a file staged again is applied again only if its bytes changed.
  function stage(job, staged) {
    job.staging = (job.staging || Promise.resolve()).then(() => applyStaged(job, staged)).catch((e) => bus.emit('system', 'ERROR', `${job.id} staged write: ${e.message}`));
    return job.staging;
  }
  // B280 review: the scratch folder is the room's (made by makeScratch, its real path taken then); everything inside it
  // is the engine's and is trusted only after a check: no symlink anywhere from the scratch folder down to the file
  const stopped = (job) => job.finished || job.cancelled || job.timedOut || job.violation;
  function stagedFile(job, staged) {
    const base = job.scratchReal; if (!base) return null;
    let p = path.resolve(String(staged || ''));
    if (job.scratch && insideAny(p, [job.scratch]) && !insideAny(p, [base])) p = path.join(base, path.relative(job.scratch, p));
    const map = stageDirs(base, job.write).find((m) => insideAny(p, [m.dir]) && p !== m.dir);
    if (!map) return null;
    // each step from the scratch folder down: a real folder, then a plain file (a symlinked staging folder or file is never read)
    const steps = path.relative(base, p).split(path.sep);
    let cur = base;
    for (let i = 0; i < steps.length; i++) {
      cur = path.join(cur, steps[i]);
      let st; try { st = fs.lstatSync(cur); } catch { return null; }
      if (st.isSymbolicLink() || (i < steps.length - 1 ? !st.isDirectory() : !st.isFile())) return null;
    }
    return { map, file: p, rel: path.relative(map.dir, p) };
  }
  async function applyStaged(job, staged) {
    if (stopped(job)) return;
    const f = stagedFile(job, staged);
    if (!f) return;
    let bytes; try { bytes = fs.readFileSync(f.file); } catch { return; }
    const target = path.join(f.map.root, f.rel);
    const sum = createHash('sha1').update(bytes).digest('hex');
    const applied = (job.applied ||= new Map());
    if (applied.get(f.file) === sum) return;
    applied.set(f.file, sum);
    const refusal = () => {
      if (stopped(job)) return 'this job was stopped, so nothing it staged is put in place';
      // B280 review: never a hidden folder or file in the granted folder (.git, .env, .versions), whatever the root
      if (f.rel.split(path.sep).some((x) => x.startsWith('.'))) return `${f.rel} is hidden (a dot folder or file): never written`;
      try { if (fs.lstatSync(target).isSymbolicLink()) return `${f.rel} is a symlink: never written through`; } catch { /* a new file */ }
      const roots = liveWriteRoots(ctx, job.agent, job.write);
      return !roots.length ? `${ctx.nameOf(job.agent)} may no longer write files (its write grant was taken back)` : writeRefusal(ctx, roots, target);
    };
    let why = refusal();
    if (!why) { try { await ctx.leases.claim(target, job.agent, { job: job.id, valid: refusal }); } catch (e) { why = e.message; } }
    if (!why) why = refusal(); // stopped while the claim waited
    const shown = ctx.leases?.shown?.(path.join(realish(path.dirname(target)), path.basename(target))) || target; // (a link by its own name)
    if (why) {
      job.steps.push({ label: `refused ${shown}: ${why}`, state: 'failed', tool: 'file_change' });
      bus.emit(job.agent, 'FILE', `${job.id} refused ${shown}: ${why}`, { data: { job: job.id, path: target, refused: true } });
      postChat(job); pushPresence();
      return;
    }
    // B280 review: a replaced file keeps its permission bits; a new one is 0644
    let mode = 0o644; try { mode = fs.statSync(target).mode & 0o7777; } catch { /* a new file */ }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.fermi-${process.pid}-${Date.now()}.tmp`);
    fs.writeFileSync(tmp, bytes, { flag: 'wx', mode });
    try { fs.chmodSync(tmp, mode); fs.renameSync(tmp, target); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    job.steps.push({ label: `wrote ${shown}`, state: 'done', tool: 'file_change' });
    wrote(job, target);
  }
  // every file under the staging folders, once more (a write the engine made with its shell never came as a file_change).
  // Only folders reached without a symlink (Dirent never follows one); stagedFile checks each file again.
  async function stageSweep(job) {
    await job.staging;
    if (stopped(job)) return;
    const files = [];
    const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; } for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) files.push(p); } };
    for (const m of stageDirs(job.scratchReal, job.write)) {
      let ok = true; let cur = job.scratchReal;
      for (const x of path.relative(job.scratchReal, m.dir).split(path.sep)) { cur = path.join(cur, x); try { const st = fs.lstatSync(cur); if (st.isSymbolicLink() || !st.isDirectory()) ok = false; } catch { ok = false; } if (!ok) break; }
      if (ok) walk(m.dir);
    }
    for (const f of files) await stage(job, f);
  }

  // v1.5: the engine asks whether it may write a file now. The server's own check (inside the grant, never the room's
  // data, never a symlink), then a lease for the agent (refused when someone else holds the file); the answer goes back
  // on the engine's stdin. No grant: always no.
  // The grant is read again on every ask (review v1.5, 2): a revoked or narrowed grant refuses the next write of a job
  // that is already running.
  async function leaseReply(job, child, o) {
    const refusal = () => {
      if (job.finished || job.child !== child) return 'this job has ended';
      const roots = job.write?.length ? liveWriteRoots(ctx, job.agent, job.write) : [];
      return !job.write?.length ? 'this job may not write' : !roots.length ? `${ctx.nameOf(job.agent)} may no longer write files (its write grant was taken back)` : writeRefusal(ctx, roots, o.path);
    };
    let why = refusal();
    // the grant and the job are checked again inside the claim, after any wait behind a save (re-review v1.5, P1 and P2)
    if (!why) { try { await ctx.leases.claim(o.path, job.agent, { job: job.id, valid: refusal }); } catch (e) { why = e.message; } }
    if (!why && job.finished) { try { ctx.leases.releaseJob(job.id); } catch { /* best effort */ } why = 'this job has ended'; }
    try { child.stdin?.write(`${JSON.stringify({ type: 'lease_reply', id: o.id, ok: !why, ...(why ? { reason: why } : {}) })}\n`); } catch { /* gone */ }
  }
  // a write landed: a FILE event as the agent, and an artifact on the stage is refreshed (a new version, as the agent)
  function wrote(job, p) {
    if (!p) return;
    const abs = realish(path.resolve(ctx.dir, p)); const art = realish(path.join(ctx.dir, 'artifacts'));
    if (!insideAny(abs, job.write || [])) return; // never claimed: the bridge would have ended the job
    if (path.dirname(abs) === art) {
      ctx.artifacts.check(path.basename(abs), job.agent, { reason: `${ctx.nameOf(job.agent)} edited it (${job.id})`, data: { by_agent: job.agent, job: job.id } })
        .catch((e) => bus.emit('system', 'ERROR', `${job.id} wrote ${path.basename(abs)}: ${e.message}`));
    } else {
      bus.emit(job.agent, 'FILE', `${ctx.leases.shown(abs)} written by ${ctx.nameOf(job.agent)}`, { data: { path: abs, by_agent: job.agent, job: job.id } });
      bus.push('file', { path: abs, by: job.agent, job: job.id });
    }
  }

  // engine tokens (no price is claimed for engines billed by a plan or an unknown provider): per runtime in the counters
  function addUsage(job, u = {}) {
    const n = (x) => (Number.isFinite(x) ? x : 0);
    const add = { input: n(u.input), output: n(u.output), thinking: n(u.thinking), cached: n(u.cached) };
    job.usage = { ...add };
    const c = ((ctx.state.counters.engines ||= {})[job.runtime] ||= { jobs: 0, input: 0, output: 0, thinking: 0, cached: 0 });
    c.jobs += 1; for (const k of Object.keys(add)) c[k] += add[k];
    ctx.saveState();
  }

  function kill(job, sig) {
    job.abort?.abort();
    const c = job.child; if (!c || c.exitCode !== null || c.signalCode !== null) return;
    const send = (s) => signalGroup(c, s); // B281: one guarded path for a group signal (runtimes.mjs)
    send(sig);
    if (sig !== 'SIGKILL') job.killTimer = setTimeout(() => send('SIGKILL'), KILL_GRACE_MS);
  }

  function finish(job, out, ok, status = ok ? 'done' : 'failed') {
    if (job.finished) return; job.finished = true;
    job.status = status; job.result = out; job.ms = Date.now() - (job.t0 || job.queuedAt); job.child = null;
    try { job.cleanup?.(); } catch { /* temp dir already gone */ }
    dropScratch(job.scratch);
    try { ctx.leases?.releaseJob(job.id); } catch { /* best effort */ }
    const st = job.steps.at(-1); if (st && st.state === 'running') st.state = ok ? 'done' : 'failed';
    const dur = `${(job.ms / 1000).toFixed(1)}s`;
    if (ok && job.runtime !== 'media') clearLimit(ctx, job.agent, `${job.id} finished`);
    // carried on the event, so the job's chat message survives a restart. A task's "Done: <the ask>" card is not written
    // to chat.md (B167): the task's delivery replaces it with the answer, which is the line chat.md keeps
    const msg = postChat(job, !(status === 'done' && job.spec.taskId));
    // (S18 review P1: a blind ballot's answer is sealed: its scores and reasoning reach the room only with the tally)
    const secret = !!job.spec.private || !!job.spec.sealed;
    bus.emit(job.agent, ok ? 'JOB=' : 'JOB!', `${job.id} ${status} in ${dur}: ${job.spec.sealed ? '(a sealed ballot: shown with the tally)' : secret ? '(a private answer, shown to the human only)' : withoutPage(out)}`, { dur, span: { id: `job-${job.id}`, parent: job.parent, start: (job.t0 || job.queuedAt) - job.pt0, end: Date.now() - job.pt0 },
      data: { job: job.id, task: secret ? '(private)' : job.task, status, result: secret ? '' : withoutPage(out), runtime: job.runtime, agent: job.agent, steps: job.steps.map((x) => x.label), ...(job.spec.taskId ? { task_id: job.spec.taskId } : {}),
        ...(job.spec.named ? { named: true } : {}), ...(job.usage ? { usage: job.usage } : {}), ...(job.violation ? { violation: true } : {}), ...(msg ? { msg } : {}) } });
    try { job.spec.onDone?.(job, ok); } catch (e) { bus.emit('system', 'ERROR', `job ${job.id} delivery: ${e.message}`); }
    if (!ctx.live() || closing) { const next = queue.shift(); if (next) finish(next, 'cancelled', false, 'cancelled'); }
    else for (let next; running().length < MAX_RUNNING && (next = launchable());) launch(next);
    pushPresence();
  }

  // End and shutdown: drop the queue, stop the running work
  function cancelAll({ running: alsoRunning = true } = {}) {
    for (const j of queue.splice(0)) finish(j, 'cancelled: the room ended', false, 'cancelled');
    if (alsoRunning) for (const j of running()) { j.cancelled = true; kill(j, 'SIGTERM'); }
    pushPresence();
  }
  // one job, stopped: its agent's live session took the task over (9 Dec), so the stand-in must not answer too
  function cancel(id) {
    const j = jobs.get(id);
    if (!j || j.finished) return false;
    const q = queue.indexOf(j);
    if (q >= 0) { queue.splice(q, 1); finish(j, 'cancelled: taken over', false, 'cancelled'); return true; }
    j.cancelled = true; kill(j, 'SIGTERM');
    return true;
  }
  const closed = (j) => new Promise((r) => { if (!j.child || j.child.exitCode !== null || j.child.signalCode !== null) r(); else j.child.once('close', r); });
  const grace = () => new Promise((r) => setTimeout(r, KILL_GRACE_MS + 500).unref?.());
  async function shutdown() {
    closing = true;
    cancelAll();
    await Promise.race([Promise.all([...starting]), grace()]); // nothing spawns after this point
    for (const j of running()) { j.cancelled = true; kill(j, 'SIGTERM'); }
    await Promise.race([Promise.all(running().map(closed)), grace()]);
    for (const j of running()) kill(j, 'SIGKILL');
  }

  const list = () => [...jobs.values()].map(({ id, task, by, agent, runtime, status, ms, steps, result, spec }) =>
    ({ id, task, by, agent, runtime, status, ms, steps: steps.map((s) => s.label), result: result && !spec?.private && !spec?.sealed ? result.slice(0, 400) : undefined }));
  const get = (id) => jobs.get(id);

  return { start, list, get, presence, pushPresence, running, cancel, cancelAll, shutdown };
}

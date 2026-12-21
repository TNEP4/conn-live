#!/usr/bin/env node
// Offline: build the host's (or a voice's) realtime instructions for a session folder and print the size of each
// section (about 4 characters per token), the stable prefix and the total. Never touches the folder: it is copied to
// a scratch directory first (the session modules write state.json, transcript.md and tasks.jsonl when they load).
//   node scripts/instructions-budget.mjs <session-dir> [--participant <voice id>] [--mode router|conversational] [--json] [--print]
// The resume block is included as a renewed session would carry it (the room already started).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const src = argv.find((a, i) => !a.startsWith('--') && !['--participant', '--mode'].includes(argv[i - 1]));
if (!src) { console.error('usage: node scripts/instructions-budget.mjs <session-dir> [--participant <id>] [--json] [--print]'); process.exit(2); }

// the runtime dir (current.json) must never point the CLI at this scratch copy
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'fermi-budget-'));
process.env.CONN_LIVE_HOME = path.join(scratch, 'home');
const dir = path.join(scratch, 'room');
fs.cpSync(path.resolve(src), dir, { recursive: true, filter: (f) => !/\/(audio|\.engines)(\/|$)|\.conn-live\.lock$/.test(f) });

const { createSession } = await import('../server/session.mjs');
const { human, director, host, member } = await import('../server/config.mjs');
const { createAgenda } = await import('../server/agenda.mjs');
const { createArtifacts } = await import('../server/artifacts.mjs');
const { createLeases } = await import('../server/leases.mjs');
const { createMemory } = await import('../server/memory.mjs');
const { createView } = await import('../server/view.mjs');
const { createJobs } = await import('../server/jobs.mjs');
const { createAgents } = await import('../server/agents.mjs');
const { createReader } = await import('../server/attachments.mjs');
const { createTasks } = await import('../server/tasks.mjs');
const realtime = await import('../server/realtime.mjs');
const { instructions, sectionsOf, tokensOf } = realtime;
const { voiceTools } = await import('../server/actions.mjs');

// the same modules the server wires (server/index.mjs), minus the listeners and the job runner
const ctx = await createSession(dir);
let out;
try {
  ctx.humanId = human(ctx.config).id;
  ctx.directorId = (director(ctx.config) || ctx.config.participants.find((p) => p.kind === 'agent'))?.id || null;
  ctx.agenda = await createAgenda(ctx);
  ctx.artifacts = createArtifacts(ctx);
  ctx.leases = createLeases(ctx);
  ctx.memory = createMemory(ctx);
  await ctx.artifacts.scan();
  ctx.view = await createView(ctx, { artifacts: ctx.artifacts });
  ctx.jobs = await createJobs(ctx);
  ctx.agents = await createAgents(ctx);
  ctx.reader = createReader(ctx); await ctx.reader.load();
  ctx.tasks = await createTasks(ctx, { startJob: () => { throw new Error('offline: no jobs'); } });
  const v = opt('--participant') ? member(ctx.config, opt('--participant')) : host(ctx.config);
  if (!v || v.kind !== 'voice') throw new Error(`"${opt('--participant')}" is not a voice participant`);
  if (opt('--mode')) ctx.config.host = { ...(ctx.config.host || {}), mode: opt('--mode') };
  // as a renewed session sees it (the room already started): the resume block frozen at its mint
  const resume = realtime.resumeContext ? await realtime.resumeContext(ctx) : undefined;
  const text = await instructions(ctx, v, { resume });
  // the parts as built (fittedParts, v1.7), the persona split into its own headings; else the text's headings
  const sections = realtime.fittedParts
    ? (await realtime.fittedParts(ctx, v, { resume })).flatMap((p) => (p.name === 'persona'
      ? sectionsOf(p.text).map((s) => ({ ...s, name: `persona: ${s.name}`, volatile: false }))
      : [{ name: p.name, chars: p.text.length, tokens: tokensOf(p.text), volatile: p.volatile }]))
    : sectionsOf(text);
  const tools = voiceTools(ctx, v.id);
  const mode = realtime.hostMode ? (v.id === host(ctx.config).id ? realtime.hostMode(ctx.config) : 'panel') : 'conversational';
  out = { session: path.resolve(src), participant: v.id, mode, chars: text.length, tokens: tokensOf(text), sections,
    max_output_tokens: realtime.maxOutputOf?.(ctx.config, v) ?? 'inf', tools: { count: tools.length, tokens: tokensOf(JSON.stringify(tools)) }, text };
} finally {
  ctx.memory?.stop(); ctx.reader?.stop?.(); ctx.artifacts?.close?.();
  await ctx.agents?.close?.().catch(() => {}); await ctx.jobs?.shutdown?.().catch(() => {});
  await ctx.store.flush?.().catch(() => {}); ctx.store.unlock();
  fs.rmSync(scratch, { recursive: true, force: true });
}

if (flag('--json')) { const { text, ...rest } = out; console.log(JSON.stringify(rest, null, 2)); }
else {
  console.log(`${out.session}\n${out.participant} (${out.mode}): ${out.tokens} tokens (${out.chars} chars, ~4 chars/token)\n`);
  const w = Math.max(...out.sections.map((s) => s.name.length), 8);
  let at = 0;
  for (const s of out.sections) { at += s.tokens; console.log(`${s.name.padEnd(w)}  ${String(s.tokens).padStart(6)}  ${String(Math.round((100 * s.tokens) / out.tokens)).padStart(3)}%  ${String(at).padStart(6)} cum${s.volatile ? '  volatile' : ''}`); }
  const top = [...out.sections].sort((a, b) => b.tokens - a.tokens).slice(0, 5);
  console.log(`\nbiggest: ${top.map((s) => `${s.name} ${s.tokens}`).join(', ')}`);
  const firstVolatile = out.sections.findIndex((s) => s.volatile);
  const prefix = out.sections.slice(0, firstVolatile < 0 ? out.sections.length : firstVolatile).reduce((n, s) => n + s.tokens, 0);
  console.log(`stable prefix before the first volatile section: ${prefix} tokens`);
  console.log(`tool definitions (count as instructions for truncation): ${out.tools.count} tools, ${out.tools.tokens} tokens`);
  console.log(`max_output_tokens: ${out.max_output_tokens}`);
}
if (flag('--print')) console.log(`\n----- instructions -----\n${out.text}`);
process.exit(0);

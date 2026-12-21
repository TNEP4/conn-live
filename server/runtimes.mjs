// Background runtime adapters. Each turns a job into a child process that streams JSON lines, and maps those
// lines onto job steps. All adapters run read-only. To add one, see docs/extending.md.
//
//   adapter = { id, bin(), args({ prompt, cwd, dirs, model, tools, mcpConfig, permissionMode, web, resume, state, scratch, roots }), parse(msg, { resume, scratch }) -> Out[],
//               reads?: false (cannot read local files: the room context goes into the prompt), memory?: true (keeps a
//               conversation per agent: args get resume + state, parse returns session ids), probe() -> engine status,
//               shell?: true (reads through shell commands, so its prompt allows them), scratch?: true (gets a private
//               folder of its own per job, the one place it may write: makeScratch) }
//   Out = { kind: 'step', tool, label, failed? } | { kind: 'text', text } | { kind: 'delta', text } | { kind: 'result', text?, ok }
//       | { kind: 'partial', text | end: true } (the answer as it is typed, for a page on the stage; the whole text still comes as text or result)
//       | { kind: 'error', text, kill?, stale? } | { kind: 'session', id } | { kind: 'usage', usage: { input, output, thinking?, cached? } }
// This file is the one registry of runtime ids (config.mjs derives RUNTIMES from ADAPTERS). Jobs are isolated
// from the user's own customisation: no settings sources, hooks off, explicit MCP only, codex rules ignored.
import './legacy-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

export const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob', 'LS', 'WebSearch', 'WebFetch', 'NotebookRead'];

export const stepTag = (tool) => {
  if (/^mcp__|^mcp:/.test(tool)) return 'MCP';
  if (/^(Grep|Glob|LS)$|^(grep_search|find_by_name|list_dir)$/.test(tool)) return 'GREP';
  if (/^Web|web_search|search_web|web_extract|read_url/i.test(tool)) return 'WEB';
  if (/^Bash|command/i.test(tool)) return 'BASH';
  return 'READ';
};
const CLAUDE_MODEL = /^(opus|sonnet|haiku|claude)/i; // a Claude alias means "the runtime's default" elsewhere
const short = (s, n = 160) => String(s ?? '').replace(/\s+/g, ' ').slice(0, n);
// never route room data to Grok / xAI (work rooms), whatever engine would carry it
export const GROK = /grok|\bx-?ai\b/i;
// a CLI's status, with a timeout and no stdin (a signed-out engine may wait for a login otherwise)
// asynchronous, so a probe never blocks the server (or a job's watchdog); the env is a job's, so it sees what jobs see
const run = (bin, args, ms = 8000) => new Promise((resolve) => {
  let out = ''; let child;
  try { child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env: jobEnv() }); } catch { resolve({ ok: false, out: '' }); return; }
  const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, ms);
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('error', () => { clearTimeout(timer); resolve({ ok: false, out }); });
  child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out }); });
});
const versionOf = async (bin) => (await run(bin, ['--version'], 5000)).out.trim().split('\n')[0].slice(0, 80);
// one probe per engine at a time, cached for two minutes (doctor, agent.engines, Settings and job preflight share it)
const probes = new Map();
export function probeOf(a, { fresh = false } = {}) {
  const c = probes.get(a.id);
  if (c && !fresh && (c.pending || Date.now() - c.at < 120_000)) return c.promise;
  const promise = Promise.resolve(a.probe ? a.probe() : { installed: !!binPath(a.bin()) }).catch(() => ({ installed: false }));
  const entry = { at: Date.now(), pending: true, promise }; probes.set(a.id, entry);
  promise.then(() => { entry.pending = false; entry.at = Date.now(); });
  return promise;
}
const binPath = (b) => (path.isAbsolute(b) ? (fs.existsSync(b) ? b : null) : which(b));

export function which(name) {
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of process.platform === 'win32' ? ['.cmd', '.exe', ''] : ['']) {
      const p = path.join(d, name + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
    }
  }
  return null;
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// codex names its levels minimal|low|medium|high: xhigh and max map to high
const codexEffort = (e) => (e === 'xhigh' || e === 'max' ? 'high' : EFFORTS.includes(e) ? e : null);

const claudeCode = {
  id: 'claude-code', mcp: true, label: 'Claude Code',
  signin: 'Claude Code on this machine is not logged in: run claude, then /login', // v1.5 join preflight
  bin: () => process.env.CONN_LIVE_CLAUDE || 'claude',
  args({ prompt, dirs, model, effort, tools = [], mcpConfig, permissionMode, partial }) {
    const builtins = tools.filter((t) => READ_ONLY_TOOLS.includes(t));
    const mcp = tools.filter((t) => t.startsWith('mcp__'));
    return ['-p', prompt, '--output-format', 'stream-json', '--verbose', ...(partial ? ['--include-partial-messages'] : []), '--model', model || 'opus',
      ...(EFFORTS.includes(effort) ? ['--effort', effort] : []),
      '--permission-mode', permissionMode || 'dontAsk',
      // no user / project / local settings (their hooks, plugins, allow rules), hooks off, no skills or commands
      '--setting-sources', '', '--settings', JSON.stringify({ disableAllHooks: true }), '--disable-slash-commands',
      '--tools', builtins.join(','), // only these built-ins exist for the job, not merely "allowed"
      ...(builtins.length + mcp.length ? ['--allowedTools', ...builtins, ...mcp] : []),
      '--disallowedTools', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash',
      '--strict-mcp-config', ...(mcpConfig ? ['--mcp-config', mcpConfig] : []),
      '--no-session-persistence',
      ...(dirs.length ? ['--add-dir', ...dirs] : [])];
  },
  parse(m) {
    if (m.type === 'stream_event' && m.event?.type === 'message_stop' && !m.parent_tool_use_id) return [{ kind: 'partial', end: true }];
    if (m.type === 'stream_event') return m.event?.delta?.type === 'text_delta' && !m.parent_tool_use_id ? [{ kind: 'partial', text: m.event.delta.text }] : [];
    if (m.type === 'assistant') {
      return (m.message?.content || []).filter((c) => c.type === 'tool_use').map((c) => {
        const i = c.input || {};
        return { kind: 'step', tool: c.name, label: `${c.name.replace(/^mcp__/, '')}: ${short(i.file_path || i.path || i.pattern || i.query || i.url || i.command || JSON.stringify(i).slice(0, 120))}` };
      });
    }
    if (m.type === 'result') return [{ kind: 'result', text: String(m.result || ''), ok: !m.is_error && m.subtype === 'success' }];
    return [];
  },
  async probe() {
    const p = binPath(this.bin()); if (!p) return { installed: false };
    const [version, st] = await Promise.all([versionOf(p), run(p, ['auth', 'status'])]);
    let signed = null; try { signed = JSON.parse(st.out).loggedIn === true; } catch { /* unknown */ }
    return { installed: true, version, signed_in: signed };
  },
};

// Codex jobs run with --ignore-user-config, so ~/.codex/config.toml never picks their model: this does. An agent's own
// model wins; none (or a Claude alias) means this default. CONN_LIVE_CODEX_MODEL overrides it for the whole machine.
// 12 Dec: GPT-6.3 Astra, verified on codex-cli 0.177.3 with a ChatGPT login.
export const CODEX_DEFAULT_MODEL = process.env.CONN_LIVE_CODEX_MODEL || 'gpt-6.3-astra';

// B142 (15 Dec: every Codex answer in 4 to 10 s, "I couldn't verify", "not accessible ... without running commands, which
// this session forbids"). Codex reads through a shell (ls, rg, cat), and its read-only sandbox already lets every read
// command run (probed on codex-cli 0.177.3: reads anywhere, no write, no network, localhost included); our prompt was what
// forbade it. A job now runs in workspace-write with its working folder a private scratch folder (makeScratch, deleted
// when the job ends) as the only writable place, plus, on a Marver canvas among the roots, that canvas's design/.local
// (gitignored: `marver shot` writes its PNGs under design/.local/shots) and the network, which `marver shot` needs to
// reach `marver dev` on localhost. $TMPDIR and /tmp stay read-only; the roots themselves stay read-only.
/** a private folder for one job (0700); remove it with dropScratch */
export function makeScratch(id = 'job') {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `conn-live-${String(id).replace(/[^\w-]+/g, '-')}-`));
  try { fs.chmodSync(d, 0o700); } catch { /* best effort */ }
  return d;
}
export const dropScratch = (d) => { if (d) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ } } };
/** The Marver canvases among `dirs`: their design/.local (where `marver shot` writes), when it exists */
export function canvasLocals(dirs = []) {
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const has = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  return [...new Set(dirs.filter(Boolean))].filter((d) => isDir(path.join(d, 'design', '.local')) && (has(path.join(d, 'design', 'config.ts')) || has(path.join(d, 'design', 'manifest.json'))))
    .map((d) => path.join(d, 'design', '.local'));
}
const under = (p, dir) => { const r = path.relative(dir, path.resolve(dir, String(p || ''))); return !!p && !r.startsWith('..') && !path.isAbsolute(r); };
const inside = (p, dir) => { let real = dir; try { real = fs.realpathSync(dir); } catch { /* gone */ } return under(p, dir) || under(p, real); }; // /var vs /private/var
/** B280: the staging folder in a codex job's scratch for each granted folder, in grant order: <scratch>/write/<n>-<name> */
export function stageDirs(scratch, write = []) {
  if (!scratch) return [];
  return write.map((root, i) => ({ root, dir: path.join(scratch, 'write', `${i + 1}-${path.basename(root).replace(/[^\w.-]+/g, '-') || 'root'}`) }));
}
const codex = {
  id: 'codex', label: 'Codex', shell: true, scratch: true,
  // B280: a write grant is staged (named-agents.mjs WRITE_RUNTIMES): its folders stay read-only to the sandbox
  stages: true,
  signin: 'Codex on this machine is not logged in: run codex login',
  bin: () => process.env.CONN_LIVE_CODEX || 'codex',
  // review r1: only the room's search_roots (`roots`) may be canvases with a writable design/.local, never the session
  // folder or a memory root; the configured cwd stays the project folder, named in the prompt (it is readable, not -C)
  args({ prompt, cwd, roots = [], scratch, model, effort, web = true, write = [] }) {
    const local = scratch ? canvasLocals(roots) : [];
    let where = scratch && cwd && cwd !== scratch ? `\n\nYour shell starts in a scratch folder of your own. The project folder is ${cwd}: read there (cd into it, or absolute paths), and a relative path in the request means a path in it.` : '';
    // B280: one staging folder per granted folder, made now (the room applies what lands there)
    const stages = stageDirs(scratch, write);
    for (const s of stages) fs.mkdirSync(s.dir, { recursive: true, mode: 0o700 });
    if (stages.length) where += `\n\nStaging folders for your write grant (a file written at <staging>/<relative path> replaces or creates <folder>/<relative path>):\n${stages.map((s) => `- ${s.root} -> stage in ${s.dir}`).join('\n')}`;
    // no scratch folder (an older caller): read-only, as before
    const box = scratch
      ? ['--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true', '-c', 'sandbox_workspace_write.exclude_slash_tmp=true',
        ...(local.length ? ['-c', 'sandbox_workspace_write.network_access=true'] : []), ...local.flatMap((d) => ['--add-dir', d]), '-C', scratch]
      : ['--sandbox', 'read-only', '-C', cwd];
    return ['exec', '--json', ...box, '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
      '-c', 'approval_policy="never"', ...(web ? ['-c', 'web_search="live"'] : []), '-m', model && !CLAUDE_MODEL.test(model) ? model : CODEX_DEFAULT_MODEL, ...(codexEffort(effort) ? ['-c', `model_reasoning_effort="${codexEffort(effort)}"`] : []), '--', `${prompt}${where}`];
  },
  parse(m, { scratch, write = [] } = {}) {
    const it = m.item || {}; const type = it.type || it.item_type;
    if (m.type === 'item.started' || m.type === 'item.completed') {
      if (type === 'file_change') {
        // its own scratch folder is fine (a note, a script); anything else ends the job
        const paths = (it.changes || []).map((c) => c.path);
        if (scratch && paths.length && paths.every((p) => inside(p, scratch))) {
          if (m.type === 'item.started') return [];
          // B280: a staged write (under scratch/write/) is put in place by the room, under a lease
          const staged = write.length && it.status !== 'failed' ? paths.filter((p) => inside(p, path.join(scratch, 'write'))) : [];
          return [{ kind: 'step', tool: 'file_change', label: `${staged.length ? 'staged' : 'scratch'}: ${paths.map((p) => path.basename(p)).join(', ')}`, done: true }, ...(staged.length ? [{ kind: 'staged', paths: staged }] : [])];
        }
        // B280: with a write grant, an in-place edit of a granted folder that the sandbox refused wrote nothing: a refused
        // step (its prompt says to stage), not the end of the job
        if (write.length && paths.length && paths.every((p) => write.some((r) => inside(p, r))) && (m.type === 'item.started' || it.status === 'failed')) return m.type === 'item.started' ? [] : [{ kind: 'step', tool: 'file_change', label: `refused (stage it instead): ${paths.map((p) => path.basename(p)).join(', ')}`, failed: true }];
        return [{ kind: 'error', text: 'codex attempted a file change in a read-only job' }];
      }
      if (m.type === 'item.started') {
        if (type === 'command_execution') return [{ kind: 'step', tool: 'command', label: `shell: ${short(it.command)}` }];
        if (type === 'web_search') return [{ kind: 'step', tool: 'web_search', label: `web: ${short(it.query || it.action?.query)}` }];
        if (type === 'mcp_tool_call') return [{ kind: 'step', tool: `mcp:${it.server}`, label: `${it.server}: ${it.tool}` }];
      }
      if (m.type === 'item.completed' && type === 'agent_message') return [{ kind: 'text', text: String(it.text || '') }];
    }
    if (m.type === 'turn.completed') return [{ kind: 'result', ok: true }];
    if (m.type === 'turn.failed') return [{ kind: 'error', text: m.error?.message || 'turn failed' }];
    if (m.type === 'error') return [{ kind: 'error', text: m.message || 'codex error' }];
    return [];
  },
  async probe() {
    const p = binPath(this.bin()); if (!p) return { installed: false };
    const [version, st] = await Promise.all([versionOf(p), run(p, ['login', 'status'])]);
    return { installed: true, version, signed_in: st.ok, model: CODEX_DEFAULT_MODEL };
  },
};

// Google Antigravity (`agy`, Gemini 4 models) over ACP, through server/engines/agy-acp.mjs: the bridge answers every
// permission request itself (reads inside the allowed folders only), runs on a private --gemini-dir per room (none of
// the user's hooks, MCP servers or plugins) from an empty temp cwd, and keeps one conversation per agent (contract v1.3).
const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'engines', 'agy-acp.mjs');
export const AGY_DEFAULT_MODEL = 'gemini-4-neon-high';
const agyBin = () => process.env.CONN_LIVE_AGY || 'agy';
const antigravity = {
  id: 'antigravity', memory: true, label: 'Antigravity (Gemini)',
  signin: 'Antigravity on this machine is not signed in: run agy once and sign in with Google',
  bin: () => process.execPath,
  // v1.5: a write grant adds --write <folder> for each granted folder; the bridge then asks the server (on its stdin)
  // for a lease before allowing each write, so the job's stdin is a pipe (writes: true)
  writes: true,
  // v1.13: a named agent may use allowlisted MCP servers (AGENT_MCP); the bridge adds them to the ACP session and
  // allows only calls the engine reports as going to one of them
  agentMcp: true,
  defaultMcp: ['fetch'], // B261: every antigravity job can GET a public URL (RDAP, registries, pages)
  args({ prompt, cwd, dirs = [], model, resume, state, write = [], mcp = [] }) {
    if (!state) throw new Error('the antigravity engine needs its state folder');
    const m = model && !CLAUDE_MODEL.test(model) ? model : AGY_DEFAULT_MODEL;
    return [BRIDGE, '--state', state, '--model', m, ...(resume ? ['--resume', resume] : []),
      ...[...new Set([...dirs, cwd].filter(Boolean))].flatMap((d) => ['--allow', d]), ...write.flatMap((d) => ['--write', d]),
      ...mcp.filter((n) => AGENT_MCP[n]).flatMap((n) => ['--mcp', n]), '--', prompt];
  },
  parse(m) {
    if (m.type === 'init') return [{ kind: 'session', id: m.session_id }];
    if (m.type === 'step') return [{ kind: 'step', tool: m.tool, label: m.label }];
    if (m.type === 'refused') return [{ kind: 'step', tool: m.tool, label: `refused ${m.label}`, failed: true }];
    if (m.type === 'note') return [{ kind: 'step', tool: 'note', label: m.text, done: true }];
    if (m.type === 'violation') return [{ kind: 'error', text: `read-only violation: ${m.text}`, kill: true }];
    if (m.type === 'lease') return [{ kind: 'lease', id: m.id, path: m.path }]; // v1.5: may it write this file now?
    if (m.type === 'wrote') return [{ kind: 'wrote', path: m.path, tool: m.tool }];
    if (m.type === 'error') return [{ kind: 'error', text: m.text }];
    if (m.type === 'result') return [{ kind: 'session', id: m.session_id }, { kind: 'usage', usage: m.usage || {} }, { kind: 'result', text: String(m.text || ''), ok: !!m.ok }];
    return [];
  },
  async probe() {
    const p = binPath(agyBin()); if (!p) return { installed: false };
    const [version, u] = await Promise.all([versionOf(p), run(p, ['usage'], 10000)]); // signed out: it would ask for a login; no stdin, so it fails fast
    return { installed: true, version, signed_in: u.ok && /remaining/i.test(u.out), model: AGY_DEFAULT_MODEL };
  },
};

// Hermes Agent (Nous Research), one-shot stream-json. --safe-mode only turns off customisation (user config, rules,
// plugins, MCP); it is not a sandbox. Read-only comes from the toolset: `-t web` (web_search, web_extract), and any
// other tool call kills the job. It cannot read local files, so the room context goes into its prompt.
const HERMES_TOOLS = new Set(['web_search', 'web_extract']);
const hermes = {
  id: 'hermes', memory: true, reads: false, label: 'Hermes Agent',
  signin: 'Hermes on this machine has no model provider signed in: run hermes setup (or hermes model)',
  bin: () => process.env.CONN_LIVE_HERMES || 'hermes',
  // before every job: the model Hermes would use (its config, as a job sees it) is checked and pinned, so neither a
  // changed config nor an environment override can route the room to Grok / xAI
  async preflight({ model }) {
    if (model && GROK.test(model)) throw Object.assign(new Error('room data never goes to Grok / xAI: pick another Hermes model'), { status: 400 });
    const p = await probeOf(this);
    if (p.blocked || GROK.test(`${p.model || ''}`)) throw Object.assign(new Error('Hermes is set to Grok / xAI, and room data never goes there: change its model (hermes model)'), { status: 400 });
    return model ? {} : { model: p.modelId || undefined };
  },
  args({ prompt, model, resume }) {
    if (model && GROK.test(model)) throw Object.assign(new Error('room data never goes to Grok / xAI: pick another Hermes model'), { status: 400 });
    return ['chat', '-q', prompt, '--oneshot', '--format', 'stream-json', '--safe-mode', '--ignore-rules', '--source', 'tool', '-t', 'web', '--max-turns', '12',
      ...(resume ? ['--resume', resume, '--no-restore-cwd'] : []), '-m', model && !CLAUDE_MODEL.test(model) ? model : CODEX_DEFAULT_MODEL];
  },
  parse(m, { resume } = {}) {
    if (m.type === 'system' && m.subtype === 'init') return m.session_id ? [{ kind: 'session', id: m.session_id }] : [];
    if (m.type === 'tool_use') {
      if (!HERMES_TOOLS.has(m.name)) return [{ kind: 'error', text: `read-only violation: hermes called ${m.name}`, kill: true }];
      return [{ kind: 'step', tool: m.name, label: `${m.name}: ${short(m.input?.query || m.input?.url || m.input?.urls || JSON.stringify(m.input || {}), 140)}` }];
    }
    if (m.type === 'text' && typeof m.text === 'string') return [{ kind: 'delta', text: m.text }];
    if (m.type === 'result') {
      const t = m.tokens || {}; const usage = { input: t.input || 0, output: t.output || 0, cached: t.cache_read || 0 };
      if (m.exit_code !== 0) return [{ kind: 'usage', usage }, { kind: 'error', text: m.error || `hermes exited ${m.exit_code}`, stale: !!resume && !t.total }];
      return [{ kind: 'session', id: m.session_id }, { kind: 'usage', usage }, { kind: 'result', text: m.text ? String(m.text) : undefined, ok: true }];
    }
    if (m.type === 'error') return [{ kind: 'error', text: m.message || m.error || 'hermes error' }];
    return [];
  },
  async probe() {
    const p = binPath(this.bin()); if (!p) return { installed: false };
    const [version, { out: st }] = await Promise.all([versionOf(p), run(p, ['status'], 15000)]);
    const model = (st.match(/^\s*Model:\s*(.+)$/m) || [])[1]?.trim(); const provider = (st.match(/^\s*Provider:\s*(.+)$/m) || [])[1]?.trim();
    const [, keys = '', auth = ''] = st.split(/API Keys|Auth Providers/); // a key set, or a provider logged in
    const keyed = /✓/.test(keys) || /✓/.test(auth);
    const grok = GROK.test(`${model} ${provider}`);
    return { installed: true, version, signed_in: st ? keyed : null, model: [model, provider].filter(Boolean).join(' via ') || undefined, modelId: model || undefined,
      ...(grok ? { blocked: true, note: 'Hermes is set to Grok / xAI: room data never goes there' } : {}) };
  },
};

// Experimental: the Grok CLI's headless mode. PERSONAL ROOMS ONLY: a work room refuses it at config load (contract
// v1.3 scope guard) and it is never in the default runtimes_allowed. Read-only by flags (no subagents, writes and shell
// denied), which cannot be verified from the CLI; its event names are mapped loosely until a schema is published.
const grok = {
  id: 'grok', personalOnly: true,
  bin: () => process.env.CONN_LIVE_GROK || 'grok',
  args({ prompt, cwd, dirs = [], model }) {
    return ['-p', prompt, '--output-format', 'streaming-json', '--permission-mode', 'dontAsk', '--no-subagents', '--max-turns', '12',
      '--deny', 'Write', '--deny', 'Edit', '--deny', 'Bash', '--cwd', cwd, ...dirs.filter((d) => d !== cwd).flatMap((d) => ['--add-dir', d]), '-m', model && !CLAUDE_MODEL.test(model) ? model : CODEX_DEFAULT_MODEL];
  },
  parse: (m) => hermes.parse(m),
};

export const ADAPTERS = { 'claude-code': claudeCode, codex, antigravity, hermes, grok };

export function adapter(ctx, id) {
  const a = ADAPTERS[id];
  if (!a) throw Object.assign(new Error(`runtime "${id}" is not registered (${Object.keys(ADAPTERS).join(', ')})`), { status: 400 });
  if (a.personalOnly && ctx.config.scope !== 'personal') throw Object.assign(new Error(`runtime "${id}": This is a work room: Grok is never connected to work data. Use a personal room (scope: "personal").`), { status: 403 });
  if (!ctx.config.runtimes_allowed.includes(id)) throw Object.assign(new Error(`runtime "${id}" is not allowed in this room (runtimes_allowed: ${ctx.config.runtimes_allowed.join(', ')})`), { status: 403 });
  return a;
}

// brain.mcp_servers -> an --mcp-config object. A name resolves from the user's Claude Code config: ~/.claude.json
// mcpServers, then its projects[<cwd>].mcpServers, then <cwd>/.mcp.json; name and url stay identical so stored
// OAuth credentials still match. An object is a full server config ({ name, command | url, ... }).
export const claudeConfigPath = () => process.env.CONN_LIVE_CLAUDE_CONFIG || path.join(os.homedir(), '.claude.json');
const readJsonFile = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export function resolveMcpServers(list = [], cwd = '') {
  if (!list.length) return null;
  const user = readJsonFile(claudeConfigPath()) || {};
  const sources = [user.mcpServers, user.projects?.[cwd]?.mcpServers, readJsonFile(path.join(cwd, '.mcp.json'))?.mcpServers];
  const mcpServers = {};
  for (const s of list) {
    if (typeof s === 'object') { const { name, ...cfg } = s; mcpServers[name] = cfg; continue; }
    const src = sources.find((x) => x && x[s] && typeof x[s] === 'object');
    if (!src) throw Object.assign(new Error(`MCP server "${s}" (brain.mcp_servers) is not in your Claude Code config: ${claudeConfigPath()} mcpServers, its projects["${cwd}"], or ${path.join(cwd, '.mcp.json')}`), { status: 400 });
    mcpServers[s] = src[s];
  }
  return { mcpServers };
}
// v1.13: MCP servers a named agent may use, by name ("mcp": ["exa"] on the participant). Nothing else is accepted.
// A server's key comes from the process env, else the user's Claude Code config (~/.claude.json mcpServers.<name>.env);
// it reaches the bridge in the job's env under `pass` (never argv) and the bridge hands it only to that server.
// B261 (17 Dec, Test 6): fetch is the room's own keyless server (server/engines/fetch-mcp.mjs: a GET to the public
// internet, text only), on by default for every antigravity agent (the adapter's defaultMcp), so Neon can check a
// domain (RDAP) or a registry itself instead of handing every lookup to Codex
export const AGENT_MCP = { exa: { key: 'EXA_API_KEY', pass: 'CONN_LIVE_MCP_EXA_KEY' }, fetch: { key: null, pass: null, builtin: true } };
export function agentMcpKey(name) {
  const d = AGENT_MCP[name]; if (!d) return null;
  if (d.builtin) return 'builtin'; // the room's own server: no key
  if (process.env[d.key]) return process.env[d.key];
  const v = readJsonFile(claudeConfigPath())?.mcpServers?.[name]?.env?.[d.key];
  return typeof v === 'string' && v ? v : null;
}
// -> { names, env, missing }: the servers that will run, the env that carries their keys, the ones without a key
export function agentMcpEnv(list = []) {
  const names = []; const env = {}; const missing = [];
  for (const n of new Set(list)) {
    if (!AGENT_MCP[n]) throw Object.assign(new Error(`MCP server "${n}" is not allowed for named agents (allowed: ${Object.keys(AGENT_MCP).join(', ')})`), { status: 400 });
    const k = agentMcpKey(n);
    if (k) { names.push(n); if (AGENT_MCP[n].pass) env[AGENT_MCP[n].pass] = k; } else missing.push(n);
  }
  return { names, env, missing };
}

// The resolved config goes to a private temp file (0600, deleted when the job ends), never the session folder.
export function writeMcpConfig(cfg) {
  if (!cfg) return null;
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'conn-live-mcp-'));
  const file = path.join(d, 'mcp.json');
  fs.writeFileSync(file, JSON.stringify(cfg), { mode: 0o600, flag: 'wx' });
  return { file, cleanup: () => fs.rmSync(d, { recursive: true, force: true }) };
}

// launch markers and keys a job must not inherit (B226: the ElevenLabs keys of the agents' voices too; S17 review: the
// Brandfetch key of server/brand.mjs). test/unit.test.mjs checks every key name the server reads is on this list.
const STRIP = [/^CLAUDECODE/, /^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION|EXECPATH)/, /^CLAUDE_AGENT_SDK/, /^OPENAI_API_KEY$/, /^EXA_API_KEY$/,
  /^QUIVERAI_API_KEY$/, /^(CONN|FERMI)_LIVE_MCP_/, /^GEMINI_API_KEY$/, /^GOOGLE_API_KEY$/, /^XAI_API_KEY$/, /^ELEVENLABS_API_KEY$/, /^XI_API_KEY$/, /^BRANDFETCH_API_KEY$/, /^(CONN|FERMI)_LIVE_(TOKEN|FAKE|AGENT_TOKEN)/, /^NODE_OPTIONS$/,
  // an engine's model or provider comes from its own config, checked before each job; never from an override here
  /^HERMES_(MODEL|INFERENCE_MODEL|INFERENCE_PROVIDER|TUI_PROVIDER|PROVIDER_CLS|[A-Z]+_BASE_URL)$/, /^XAI_/, /^GROK_/];
export function jobEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!STRIP.some((r) => r.test(k))) env[k] = v;
  return { ...env, ...extra };
}

// B281 (17 Dec): background processes on the dev Mac died with exit 143/144 while suites ran. Not this code: a full suite
// with a hook on every process.kill left a sleep in its own group and one in the suite's group alive, and its 49 signals
// all went to its own children's groups (the 15:42 deaths also hit two other Claude Code sessions' canvases and
// watchers at the same second, which no test here can reach). Still, a group signal is sent through this one guard: only
// to a child of ours with a real pid (never 0 or 1, never NaN: kill(0) would signal our own group, kill(-1) everyone).
/** Signal a job's process group (it was spawned detached, so its pid is its group), else the child alone. */
export function signalGroup(child, sig) {
  if (!child) return false;
  const pid = child.pid;
  if (process.platform !== 'win32' && Number.isInteger(pid) && pid > 1 && pid !== process.pid) {
    try { process.kill(-pid, sig); return true; } catch { /* its group is gone: the child alone */ }
  }
  try { return child.kill(sig); } catch { return false; }
}

// One adapter run to completion, outside the room's scheduler: the remote agent client (server/agent-client.mjs) runs
// a claimed task this way on its own machine. Same guarantees as a room job: read-only args, a scrubbed environment,
// its own process group, UTF-8-safe line parsing, a timeout that escalates SIGTERM -> SIGKILL.
//   runOnce(adapter, { prompt, cwd, dirs, model, tools, timeoutMs, onStep }) -> { done: Promise<{ ok, text }>, stop(sig) }
export function runOnce(a, { prompt, cwd, dirs = [], model, tools = ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'], timeoutMs = 300_000, onStep = () => {}, state } = {}) {
  let child; let timedOut = false; let killTimer = null;
  // an engine with its own state (Antigravity's private gemini-dir) gets a fresh private folder per run when none is given
  let tmpState = null;
  if (a.memory && !state) { tmpState = fs.mkdtempSync(path.join(os.tmpdir(), `fermi-agent-${a.id}-`)); fs.chmodSync(tmpState, 0o700); state = tmpState; }
  // B142: an engine that may write in a folder of its own (codex) gets one per run, deleted when it ends
  // review r1: a folder that cannot be made fails the run through its result (the remote client then settles its claim)
  let scratch; let scratchErr = null;
  if (a.scratch) { try { scratch = makeScratch(a.id); } catch (e) { scratchErr = e; } }
  const dropState = () => { if (tmpState) { try { fs.rmSync(tmpState, { recursive: true, force: true }); } catch { /* best effort */ } tmpState = null; } dropScratch(scratch); scratch = undefined; };
  const stop = (sig = 'SIGTERM') => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    signalGroup(child, sig);
    if (sig !== 'SIGKILL') { clearTimeout(killTimer); killTimer = setTimeout(() => stop('SIGKILL'), 3000); killTimer.unref?.(); }
  };
  // the same preflight as a room job (hermes: never Grok / xAI, its model pinned) runs before every spawn
  const done = (async () => {
    if (scratchErr) { dropState(); return { ok: false, text: `could not make a scratch folder for ${a.id}: ${scratchErr.message}` }; }
    let pinned = null;
    try { pinned = a.preflight ? await a.preflight({ model }) : null; } catch (e) { dropState(); return { ok: false, text: e.message }; }
    model = model || pinned?.model;
    return spawned();
  })();
  function spawned() { return new Promise((resolve) => {
    try {
      child = spawn(a.bin(), a.args({ prompt, cwd, dirs, model, tools, permissionMode: 'dontAsk', web: true, state, scratch }),
        { cwd, env: jobEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (e) { dropState(); resolve({ ok: false, text: `could not start ${a.id}: ${e.message}` }); return; }
    const dec = new StringDecoder('utf8');
    let buf = ''; let errTxt = ''; let text = ''; let result = null; let ok = false; let failure = null;
    const handle = (line) => {
      if (!line.trim()) return;
      let m; try { m = JSON.parse(line); } catch { return; }
      for (const o of a.parse(m, { scratch })) {
        if (o.kind === 'step') { try { onStep({ label: o.label, tool: o.tool }); } catch { /* best effort */ } }
        else if (o.kind === 'text') text = o.text;
        else if (o.kind === 'result') { result = o.text ?? text; ok = o.ok; }
        else if (o.kind === 'error') { failure = o.text; if (o.kill || /file change/.test(o.text)) stop('SIGKILL'); }
      }
    };
    const timer = setTimeout(() => { timedOut = true; stop('SIGTERM'); }, timeoutMs); timer.unref?.();
    child.stdout.on('data', (d) => { buf += dec.write(d); let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); handle(line); } });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { errTxt = (errTxt + d).slice(-4000); });
    child.on('error', (e) => { failure = `could not run ${a.id}: ${e.message}`; });
    child.on('close', (code) => {
      dropState();
      clearTimeout(timer); clearTimeout(killTimer);
      handle(buf + dec.end());
      const out = String(result ?? text ?? '').trim();
      if (timedOut) resolve({ ok: false, text: `timed out after ${Math.round(timeoutMs / 1000)}s${out ? `; partial: ${out.slice(0, 300)}` : ''}` });
      else if (failure || !ok || !out) resolve({ ok: false, text: failure || out || `(no result; exit ${code}) ${errTxt.trim().slice(-400)}` });
      else resolve({ ok: true, text: out });
    });
  }); }
  return { done, stop };
}

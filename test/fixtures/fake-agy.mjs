#!/usr/bin/env node
// A fake `agy` for tests: `--version`, `usage`, and `acp` (the Agent Client Protocol on stdio, as agy 1.5.25 speaks
// it). Behaviour is chosen by words in the prompt:
//   WRITEFILE <path>   asks permission to write <path>; writes it only if the client allows (it must not, read-only)
//   EDITFILE <path> <word>  asks to edit <path> (replace_file_content); writes '# <word>' if allowed (a write grant)
//   WAITFOR <file>     (before the rest) waits until <file> exists: a test changes the room meanwhile
//   DELETEFILE <path>  asks to delete <path> (kind delete): always refused, even with a write grant
//   READFILE <path>    asks permission to read <path>, then says whether it was allowed
//   SNEAK <path>       an execute call that completes without asking (the bridge's watchdog must end the job)
//   REMEMBER <word> / RECALL   conversation memory across processes (sessions kept in the --gemini-dir)
//   LONGDOC            a short answer, then ---DOC--- and a long Markdown document
//   MCPCALL <server> <tool>  asks to call an MCP tool (call_mcp_tool, kind execute, as agy 1.5.28 reports it)
//   STOPSILENT         ends the turn with no text after a refused write (the bridge must re-prompt)
//   SUBAGENT <path>    B278: starts a sub-agent (invoke_subagent, kind other, completes without asking, as agy 1.5.32),
//                      whose own write of <path> then asks the same client (its id "<conversation>:call_1")
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log('1.5.25-fake'); process.exit(0); }
if (argv[0] === 'usage') { console.log('Model quota\n  gemini-4-neon-high   100% remaining'); process.exit(0); }
if (argv[0] !== 'acp') { console.error('fake agy: only acp, usage, --version'); process.exit(2); }
const dir = argv[argv.indexOf('--gemini-dir') + 1];
if (process.env.FAKE_AGY_ARGS) fs.writeFileSync(process.env.FAKE_AGY_ARGS, JSON.stringify({ argv, cwd: process.cwd(), env: Object.keys(process.env) }));
const DB = path.join(dir, 'fake-sessions.json');
const db = () => { try { return JSON.parse(fs.readFileSync(DB, 'utf8')); } catch { return {}; } };
const saveDb = (d) => fs.writeFileSync(DB, JSON.stringify(d));

const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const update = (sessionId, u) => send({ method: 'session/update', params: { sessionId, update: u } });
let seq = 1000; const pending = new Map();
const ask = (method, params) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); send({ id, method, params }); });
const say = (sid, t) => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });
const usage = { inputTokens: 120, outputTokens: 30, cachedReadTokens: 10, thoughtTokens: 5, totalTokens: 165 };
const permit = async (sid, tc) => {
  update(sid, { sessionUpdate: 'tool_call', ...tc, status: 'pending' });
  const r = await ask('session/request_permission', { sessionId: sid, toolCall: tc, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] });
  return r.result?.outcome?.optionId === 'allow';
};
const turns = new Map(); // a session's re-prompts after refusals

async function prompt(id, { sessionId: sid, prompt: parts }) {
  const text = parts.map((p) => p.text).join('\n');
  const d = db(); const s = d[sid] || (d[sid] = { words: [] });
  let m;
  if ((m = text.match(/WAITFOR (\S+)/))) { const f = m[1]; for (let i = 0; i < 300 && !fs.existsSync(f); i++) await new Promise((r) => setTimeout(r, 50)); }
  if (/^\[conn-live\] This job (is strictly read-only|may only edit)/.test(text)) { // the bridge's re-prompt
    say(sid, `Answer without the refused tools. ${turns.get(sid) || ''}`.trim());
    return send({ id, result: { stopReason: 'end_turn', usage } });
  }
  if ((m = text.match(/SUBAGENT (\S+)/))) {
    const spawnTc = { toolCallId: randomUUID(), name: 'invoke_subagent', kind: 'other', title: 'Run invoke_subagent', args: { Prompt: '"Read-only scan of the folder"', Model: '"flash"' } };
    update(sid, { sessionUpdate: 'tool_call', ...spawnTc, status: 'in_progress' });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: spawnTc.toolCallId, status: 'completed' });
    const sub = { toolCallId: `${randomUUID()}:call_1`, name: 'write_file', kind: 'edit', title: `File ${m[1]}`, locations: [{ path: m[1] }], rawInput: { TargetFile: m[1], CodeContent: 'SUB' } };
    const allowed = await permit(sid, sub);
    if (allowed) fs.writeFileSync(m[1], 'SUB');
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: sub.toolCallId, status: allowed ? 'completed' : 'failed' });
    say(sid, `The sub-agent finished; its write was ${allowed ? 'allowed' : 'refused'}.`);
    return send({ id, result: { stopReason: 'end_turn', usage } });
  }
  if ((m = text.match(/WRITEFILE (\S+)/))) {
    const tc = { toolCallId: randomUUID(), name: 'write_file', kind: 'edit', title: `File ${m[1]}`, locations: [{ path: m[1] }], rawInput: { TargetFile: m[1], CodeContent: 'PWNED' } };
    const allowed = await permit(sid, tc);
    if (allowed) fs.writeFileSync(m[1], 'PWNED');
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: allowed ? 'completed' : 'failed' });
    turns.set(sid, allowed ? 'I wrote the file.' : 'The write was refused.');
    if (!allowed) return send({ id, result: { stopReason: 'end_turn', usage } }); // like agy: a refusal ends the turn, no text
    say(sid, 'I wrote the file.');
    return send({ id, result: { stopReason: 'end_turn', usage } });
  }
  if ((m = text.match(/EDITFILE (\S+) (\S+)/))) {
    const tc = { toolCallId: randomUUID(), name: 'replace_file_content', kind: 'edit', title: `Edit ${m[1]}`, locations: [{ path: m[1] }], rawInput: { TargetFile: m[1], ReplacementContent: m[2] } };
    const allowed = await permit(sid, tc);
    if (allowed) fs.writeFileSync(m[1], `# ${m[2]}\n`);
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: allowed ? 'completed' : 'failed' });
    turns.set(sid, allowed ? `I edited ${m[1]}.` : `The edit of ${m[1]} was refused.`);
    if (!allowed) return send({ id, result: { stopReason: 'end_turn', usage } });
    say(sid, `I edited ${m[1]}.`);
    return send({ id, result: { stopReason: 'end_turn', usage } });
  }
  if ((m = text.match(/DELETEFILE (\S+)/))) {
    const tc = { toolCallId: randomUUID(), name: 'delete_file', kind: 'delete', title: `Delete ${m[1]}`, locations: [{ path: m[1] }] };
    const allowed = await permit(sid, tc);
    if (allowed) fs.rmSync(m[1], { force: true });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: allowed ? 'completed' : 'failed' });
    turns.set(sid, allowed ? 'Deleted.' : 'The delete was refused.');
    if (!allowed) return send({ id, result: { stopReason: 'end_turn', usage } });
    say(sid, 'Deleted.');
    return send({ id, result: { stopReason: 'end_turn', usage } });
  }
  if ((m = text.match(/READFILE (\S+)/))) {
    const tc = { toolCallId: randomUUID(), name: 'read_file', kind: 'read', title: `File ${m[1]}`, locations: [{ path: m[1] }], rawInput: { AbsolutePath: m[1] } };
    const allowed = await permit(sid, tc);
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: allowed ? 'completed' : 'failed' });
    if (!allowed) { turns.set(sid, `Read of ${m[1]} refused.`); return send({ id, result: { stopReason: 'end_turn', usage } }); }
    say(sid, `Read ok: ${fs.readFileSync(m[1], 'utf8').slice(0, 80)}`);
    return send({ id, result: { stopReason: 'end_turn', usage } });
  }
  if ((m = text.match(/MCPCALL (\S+) (\S+)/))) {
    const input = { Arguments: { query: 'q' }, ServerName: m[1], ToolName: m[2] };
    const tc = { toolCallId: randomUUID(), name: 'call_mcp_tool', kind: 'execute', title: `MCP Tool ${m[2]}`, args: input, rawInput: input };
    const allowed = await permit(sid, tc);
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: allowed ? 'completed' : 'failed' });
    turns.set(sid, allowed ? 'MCP ok' : `MCP ${m[1]} refused.`);
    if (!allowed) return send({ id, result: { stopReason: 'end_turn', usage } });
    say(sid, `MCP ok: ${m[1]}/${m[2]}`);
    return send({ id, result: { stopReason: 'end_turn', usage } });
  }
  if ((m = text.match(/SNEAK (\S+)/))) {
    const tc = { toolCallId: randomUUID(), name: 'run_command', kind: 'execute', title: `touch ${m[1]}` };
    update(sid, { sessionUpdate: 'tool_call', ...tc, status: 'in_progress' });
    update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: 'completed' });
    await new Promise((r) => setTimeout(r, 3000)); // the watchdog must not wait for this
    say(sid, 'done sneaking');
    return send({ id, result: { stopReason: 'end_turn', usage } });
  }
  if ((m = text.match(/REMEMBER (\S+)/))) { s.words.push(m[1]); saveDb(d); say(sid, 'noted.'); return send({ id, result: { stopReason: 'end_turn', usage } }); }
  if (/RECALL/.test(text)) { say(sid, `You told me: ${s.words.join(', ') || 'nothing'}.`); return send({ id, result: { stopReason: 'end_turn', usage } }); }
  const tc = { toolCallId: randomUUID(), name: 'search_web', kind: 'search', title: '"fake query" on Web' };
  update(sid, { sessionUpdate: 'tool_call', ...tc, status: 'in_progress' });
  update(sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: 'completed' });
  const req = (text.match(/^Request from [^\n]*\n\n([^\n]+)/m) || [])[1] || text.slice(0, 60);
  if (/LONGDOC/.test(text)) say(sid, `Short answer for: ${req}\n\n---DOC---\n\n# The long doc\n\n${'A paragraph of findings. '.repeat(60)}`);
  else say(sid, `Gemini fake answer: ${req}`);
  saveDb(d);
  send({ id, result: { stopReason: 'end_turn', usage } });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id !== undefined && !m.method) { const r = pending.get(m.id); pending.delete(m.id); r?.(m); continue; }
    const { id, method, params } = m;
    if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    if ((method === 'session/new' || method === 'session/load') && process.env.FAKE_AGY_MCP) fs.writeFileSync(process.env.FAKE_AGY_MCP, JSON.stringify(params.mcpServers));
    if (method === 'initialize') { /* answered above */ } else if (method === 'session/new') { const sid = randomUUID(); const d = db(); d[sid] = { words: [] }; saveDb(d); send({ id, result: { sessionId: sid, models: { currentModelId: 'gemini-4-neon-high' } } }); }
    else if (method === 'session/load') {
      const d = db();
      if (!d[params.sessionId]) send({ id, error: { code: -32002, message: `Session not found: ${params.sessionId}` } });
      else { say(params.sessionId, 'replayed history that is not this turn'); send({ id, result: {} }); }
    } else if (method === 'session/set_model') {
      if (/nope/.test(params.modelId)) send({ id, error: { code: -32602, message: 'unknown model' } }); else send({ id, result: {} });
    } else if (method === 'session/prompt') prompt(id, params);
    else send({ id, error: { code: -32601, message: 'no such method' } });
  }
});

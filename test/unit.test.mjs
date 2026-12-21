// Unit tests: pure functions and provider adapters with a mocked fetch. No network, no server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, ACTIONS, voiceTools, voiceAction, toolName, fromToolName } from '../server/actions.mjs';
import { normalizeLayout, mergePatch, diff, preset } from '../server/view.mjs';
import { parseAgenda, formatAgenda } from '../server/agenda.mjs';
import { parseVerdict, norm } from '../server/research.mjs';
import { migrate, validate, buildConfig, defaults, idOf } from '../server/config.mjs';
import { ADAPTERS, adapter, jobEnv, resolveMcpServers, writeMcpConfig } from '../server/runtimes.mjs';
import { tailscaleAddress } from '../server/agents.mjs';
import { createFileStore, readOnlyRoot } from '../server/store.mjs';
import { costOf } from '../server/realtime.mjs';
import { kindOf, validName, isLocalUrl, diffText } from '../server/artifacts.mjs';
import { locate, nearest } from '../server/comments.mjs';
import * as providers from '../server/providers.mjs';

test('schema validator: required, types, enums, unknown fields', () => {
  const s = ACTIONS.find((a) => a.name === 'agenda.set_item').schema;
  assert.deepEqual(check(s, { item: 1, status: 'done', outcome: 'x' }), []);
  assert.match(check(s, {}).join(), /item is required/);
  assert.match(check(s, { item: 'one' }).join(), /integer/);
  assert.match(check(s, { item: 1, status: 'open' }).join(), /one of/);
  assert.match(check(s, { item: 1, bogus: true }).join(), /not a known field/);
  assert.match(check(ACTIONS.find((a) => a.name === 'choices.show').schema, { title: 't', options: [{ title: 'a' }] }).join(), /at least 2/);
});

test('every action has a schema of type object, a description and a known who', () => {
  for (const a of ACTIONS) {
    assert.equal(a.schema.type, 'object', a.name);
    assert.ok(a.description.length > 10, a.name);
    assert.ok(a.who.length && a.who.every((w) => ['human', 'voice', 'agent'].includes(w)), a.name);
    assert.equal(fromToolName(toolName(a.name)), a.name);
  }
});

test('voice tools are generated from the registry; hand_floor is host-only', () => {
  const ctx = { config: buildConfig('/tmp/x', { participants: [...defaults().participants, { id: 'panel', kind: 'voice', name: 'Ada' }] }).config };
  const hostNames = voiceTools(ctx, 'voice').map((t) => t.name).sort();
  for (const n of ['set_agenda_item', 'add_agenda_item', 'quick_search', 'show_choices', 'offer_pause', 'ask_agent', 'set_view', 'hand_floor',
    'ask_director', 'message_director', 'search_files', 'read_file', 'record_note', 'post_to_chat', 'end_session', 'generate_image']) assert.ok(hostNames.includes(n), n);
  assert.ok(!hostNames.includes('set_layout'));
  assert.ok(!voiceTools(ctx, 'panel').some((t) => t.name === 'hand_floor'));
  assert.deepEqual(voiceAction('ask_director').spec.map({ task: 'x' }), { question: 'x' });
  for (const t of voiceTools(ctx, 'voice')) assert.equal(t.parameters.type, 'object');
});

test('layout normalizer: one full region, talk when empty, explicit mini survives', () => {
  assert.deepEqual(normalizeLayout({ orb: 'mini', stage: 'open', panel: 'hidden' }, { orb: 'side', stage: 'open', panel: 'hidden' }), { orb: 'mini', stage: 'open', panel: 'hidden' });
  assert.deepEqual(normalizeLayout({ orb: 'mini', stage: 'open', panel: 'hidden' }, { orb: 'mini', stage: 'full', panel: 'hidden' }), { orb: 'side', stage: 'open', panel: 'hidden' });
  assert.deepEqual(normalizeLayout({ orb: 'full', stage: 'open', panel: 'hidden' }), { orb: 'side', stage: 'open', panel: 'hidden' });
  assert.deepEqual(normalizeLayout({ orb: 'side', stage: 'full', panel: 'full' }, undefined, { panel: 'full' }), { orb: 'mini', stage: 'hidden', panel: 'full' });
  assert.deepEqual(normalizeLayout({ orb: 'side', stage: 'hidden', panel: 'hidden' }), { orb: 'full', stage: 'hidden', panel: 'hidden' });
  assert.deepEqual(preset('work', { orb: 'mini', stage: 'hidden', panel: 'full' }), { orb: 'side', stage: 'open', panel: 'open' });
  assert.throws(() => preset('nope', {}), /unknown preset/);
});

test('merge patch and diff are inverse', () => {
  const a = { layout: { orb: 'full', stage: 'hidden' }, x: 1, gone: 2 };
  const b = { layout: { orb: 'side', stage: 'hidden' }, x: 1, y: 3 };
  assert.deepEqual(mergePatch(a, diff(a, b)), b);
});

test('agenda: ids preserved, statuses, outcomes, legacy statuses migrate', () => {
  const items = parseAgenda('1. [now] Pricing\n3. [done] Who\n   - outcome: founders\n4. Later', { 4: 'live' });
  assert.deepEqual(items.map((i) => [i.id, i.status, i.outcome]), [[1, 'now', ''], [3, 'done', 'founders'], [4, 'now', '']]);
  assert.deepEqual(parseAgenda(formatAgenda(items)), items);
  assert.equal(parseAgenda('2. [open] x')[0].status, 'next');
});

test('research verdict parsing and question normalization', () => {
  const p = parseVerdict('VERDICT: changes\nDELTA: it is 42\nBody text. Sources: https://a.example/x, https://b.example/y');
  assert.equal(p.verdict, 'changes'); assert.equal(p.delta, 'it is 42'); assert.equal(p.sources.length, 2);
  assert.equal(parseVerdict('VERDICT: nothing new').verdict, 'nothing-new');
  assert.equal(parseVerdict('no verdict here').verdict, null);
  assert.equal(norm('  What IS the GDP, of France? '), 'what is the gdp of france');
});

test('config: old roster migrates, validation catches bad rosters and write-capable tools', () => {
  const m = migrate({ participants: { human: { name: 'Ana' }, voice: { name: 'V' }, director: { name: 'D' } } });
  assert.equal(m.schema, 1); assert.deepEqual(m.participants.map((p) => [p.id, p.name]), [['human', 'Ana'], ['voice', 'V'], ['director', 'D']]);
  const ok = buildConfig('/tmp/x', {}).config;
  assert.deepEqual(validate(ok), []);
  assert.equal(ok.participants[0].name, 'You'); assert.equal(ok.participants[1].name, 'Conn'); assert.deepEqual(ok.participants[1].aliases, ['Con', 'Khan', 'Kon', 'live agent', 'the live agent']); assert.equal(ok.participants[2].name, 'Claude');
  assert.throws(() => buildConfig('/tmp/x', { participants: [{ id: 'v', kind: 'voice', name: 'V' }] }), /exactly one human/);
  assert.throws(() => buildConfig('/tmp/x', { participants: [{ id: 'h', kind: 'human', name: 'H' }, { id: 'a', kind: 'voice', name: 'A', role: 'host' }, { id: 'b', kind: 'voice', name: 'B', role: 'host' }] }), /one voice can be the host/);
  assert.throws(() => buildConfig('/tmp/x', { brain: { allowed_tools: ['Read', 'Bash'] } }), /Bash not allowed/);
  assert.throws(() => buildConfig('/tmp/x', { participants: [...defaults().participants, { id: 'x', kind: 'agent', name: 'X', runtime: 'nope' }] }), /not a registered adapter/);
  // contract v1.3: remote agents are minted, never declared in config.json
  assert.throws(() => buildConfig('/tmp/x', { participants: [...defaults().participants, { id: 'x', kind: 'agent', name: 'X', runtime: 'remote' }] }), /minted in Settings > Agents/);
  assert.equal(idOf(ok, 'voice'), 'voice'); assert.equal(idOf(ok, 'nobody'), null);
});

test('config precedence: defaults -> playbook -> session -> overrides', () => {
  const c1 = buildConfig('/tmp/x', { playbook: 'interview' }).config;
  assert.equal(c1.outputs.notes, 'answers.md'); // from the playbook front matter
  const c2 = buildConfig('/tmp/x', { playbook: 'interview', outputs: { notes: 'mine.md' }, port: 4500 }, { port: 4599 }).config;
  assert.equal(c2.outputs.notes, 'mine.md'); assert.equal(c2.port, 4599);
});

test('runtime adapters build read-only invocations and parse their streams', () => {
  const c = ADAPTERS['claude-code'].args({ prompt: 'p', dirs: ['/d'], tools: ['Read', 'mcp__x__y'], model: 'opus' });
  assert.equal(c[c.indexOf('--tools') + 1], 'Read');
  assert.ok(c.includes('--strict-mcp-config') && c.includes('Bash') && c.includes('--no-session-persistence'));
  // isolated from the user's own setup: no settings sources, hooks off, no slash commands, explicit MCP only
  assert.equal(c[c.indexOf('--setting-sources') + 1], '');
  assert.deepEqual(JSON.parse(c[c.indexOf('--settings') + 1]), { disableAllHooks: true });
  assert.ok(c.includes('--disable-slash-commands') && !c.includes('--mcp-config'));
  const m = ADAPTERS['claude-code'].args({ prompt: 'p', dirs: [], tools: [], mcpConfig: '/tmp/m.json' });
  assert.equal(m[m.indexOf('--mcp-config') + 1], '/tmp/m.json');
  const x = ADAPTERS.codex.args({ prompt: 'p', cwd: '/d' });
  assert.equal(x[x.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(x.includes('--ignore-user-config') && x.includes('--ignore-rules') && x.includes('--ephemeral') && x.includes('approval_policy="never"'));
  assert.equal(ADAPTERS.codex.parse({ type: 'item.completed', item: { type: 'file_change' } })[0].kind, 'error');
  assert.equal(ADAPTERS['claude-code'].parse({ type: 'result', subtype: 'success', result: 'r' })[0].ok, true);
  // grok: registered for personal rooms only, never in the default list, read-only flags
  assert.equal(ADAPTERS.grok.personalOnly, true);
  const g = ADAPTERS.grok.args({ prompt: 'p', cwd: '/d', dirs: ['/d', '/e'] });
  assert.ok(g.includes('--no-subagents') && g.includes('dontAsk') && g.includes('--add-dir') && g.filter((x) => x === '--deny').length === 3);
  assert.ok(!defaults().runtimes_allowed.includes('grok'));
});

test('scope guard (contract v1.3): a work room never reaches Grok, locally or remotely; a personal room may', () => {
  const work = buildConfig('/tmp/x', {}).config;
  assert.equal(work.scope, 'work');
  assert.deepEqual(work.remote.runtimes_allowed, ['claude-code', 'codex']);
  for (const raw of [{ runtimes_allowed: ['claude-code', 'grok'] }, { brain: { runtime: 'grok' }, runtimes_allowed: ['grok'] }, { remote: { runtimes_allowed: ['codex', 'grok'] } },
    { brain: { model: 'grok-4' } }, { participants: [...defaults().participants, { id: 'g', kind: 'agent', name: 'G', runtime: 'claude-code', model: 'grok-code-fast' }] }]) {
    assert.throws(() => buildConfig('/tmp/x', raw), /work room: Grok is never connected to work data/, JSON.stringify(raw));
  }
  const personal = buildConfig('/tmp/x', { scope: 'personal', runtimes_allowed: ['claude-code', 'grok'], remote: { runtimes_allowed: ['grok'] } }).config;
  assert.deepEqual(personal.runtimes_allowed, ['claude-code', 'grok']);
  assert.throws(() => buildConfig('/tmp/x', { scope: 'public' }), /scope must be one of work, personal/);
  // the adapter gate refuses grok in a work room even if a config slipped it through
  assert.throws(() => adapter({ config: { ...work, runtimes_allowed: ['grok'] } }, 'grok'), (e) => e.status === 403 && /Grok is never connected/.test(e.message));
  assert.equal(adapter({ config: personal }, 'grok').id, 'grok');
  // the agent listener: one interface, never a wildcard
  for (const listen of ['0.0.0.0', '::', 'everywhere']) assert.throws(() => buildConfig('/tmp/x', { remote: { listen } }), /remote.listen/);
  assert.equal(buildConfig('/tmp/x', { remote: { listen: 'tailscale' } }).config.remote.listen, 'tailscale');
  assert.equal(buildConfig('/tmp/x', { remote: { listen: '100.108.91.46', port: 4495 } }).config.remote.port, 4495);
  assert.equal(tailscaleAddress({ lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }], en0: [{ family: 'IPv4', address: '192.168.1.4' }], utun4: [{ family: 'IPv4', address: '100.108.91.46' }] }), '100.108.91.46');
  assert.equal(tailscaleAddress({ en0: [{ family: 'IPv4', address: '100.200.1.1' }] }), null); // outside 100.64.0.0/10
});

test('job env strips launch markers and unrelated keys', () => {
  process.env.CLAUDECODE = '1'; process.env.OPENAI_API_KEY = 'sk-x'; process.env.KEEP_ME = 'y';
  const env = jobEnv({ A: 'b' });
  assert.equal(env.CLAUDECODE, undefined); assert.equal(env.OPENAI_API_KEY, undefined); assert.equal(env.KEEP_ME, 'y'); assert.equal(env.A, 'b');
  delete process.env.CLAUDECODE; delete process.env.OPENAI_API_KEY; delete process.env.KEEP_ME;
  // B226: the speech keys too (an agent with a shell never reads the room's credentials)
  process.env.ELEVENLABS_API_KEY = 'el-x'; process.env.XI_API_KEY = 'xi-x'; process.env.GEMINI_API_KEY = 'g-x'; process.env.CONN_LIVE_TOKEN = 't'; process.env.NODE_OPTIONS = '--x';
  const e2 = jobEnv();
  assert.equal(e2.CONN_LIVE_TOKEN, undefined); assert.equal(e2.NODE_OPTIONS, undefined); delete process.env.CONN_LIVE_TOKEN; delete process.env.NODE_OPTIONS;
  assert.equal(e2.ELEVENLABS_API_KEY, undefined); assert.equal(e2.XI_API_KEY, undefined); assert.equal(e2.GEMINI_API_KEY, undefined);
  delete process.env.ELEVENLABS_API_KEY; delete process.env.XI_API_KEY; delete process.env.GEMINI_API_KEY;
});

test('S17 review: every provider key the server reads is stripped from a job\'s env', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server');
  const keys = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.mjs'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/(?:process\.env\.|secret\(')([A-Z0-9_]*(?:API_KEY|_TOKEN|_SECRET))\b/g)) keys.add(m[1]);
  }
  assert.ok(keys.has('BRANDFETCH_API_KEY') && keys.has('OPENAI_API_KEY'), [...keys].join(' '));
  for (const k of keys) process.env[k] = 'x';
  const env = jobEnv();
  for (const k of keys) { assert.equal(env[k], undefined, `${k} reaches background jobs`); delete process.env[k]; }
});

test('realtime cost: text output at $24 / 1M', () => {
  assert.equal(costOf({ output_tokens: 1e6, output_token_details: { text_tokens: 1e6 } }, 'gpt-realtime-2.1').cost, 24);
});

test('doc diff and quote anchors', () => {
  const d = diffText('A one.\n\nB two three.\n\nC.', 'A one.\n\nB two four.\n\nD is a different block entirely.');
  assert.deepEqual(d.blocks.map((b) => b.op), ['same', 'change', 'del', 'add']);
  assert.equal(d.added, 2); assert.equal(d.removed, 2);
  assert.deepEqual(diffText('same', 'same').blocks, [{ op: 'same', text: 'same' }]);
  const md = 'The **cat** sat.\n\nThe cat sat on [the mat](http://x).\n\nThe cat sat.';
  assert.equal(locate(md, { quote: 'cat sat on the mat' }) > 0, true); // markup and link targets ignored
  assert.equal(locate(md, { quote: 'The cat sat', prefix: 'the mat ' }), locate(md, { quote: 'The cat sat', prefix: 'mat.' })); // prefix picks the repeat
  assert.ok(locate(md, { quote: 'The cat sat', prefix: 'mat' }) > locate(md, { quote: 'The cat sat' }));
  assert.equal(locate(md, { quote: 'a dog' }), -1);
  assert.equal(nearest('Intro.\n\n- The Q6 credit line was approved by the board.\n- Other.', 'the Q6 credit line'), 'The Q6 credit line was approved by the board.');
  assert.equal(nearest('Nothing related.', 'credit line'), null);
});

test('artifact kinds and names', () => {
  assert.equal(kindOf('x.url', 'http://localhost:5173/'), 'app');
  assert.equal(kindOf('x.url', 'https://example.com'), 'url');
  assert.equal(kindOf('a.png'), 'image'); assert.equal(kindOf('b.excalidraw'), 'board');
  assert.ok(isLocalUrl('http://127.0.0.1:3000')); assert.ok(!isLocalUrl('http://evil.example'));
  assert.equal(validName('résumé.md'), 'résumé.md');
  for (const bad of ['../x', 'a/b', '.hidden', 'x\u0000y', '', 'f.tmp']) assert.equal(validName(bad), null, bad);
});

test('providers: gemini image adapter (mocked fetch)', async () => {
  let seen;
  providers._setFetch(async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hi' }, { inlineData: { mimeType: 'image/png', data: Buffer.from('PNG').toString('base64') } }] } }] }), { status: 200 }); });
  process.env.GEMINI_API_KEY = 'g-test';
  try {
    assert.equal(providers.imageProvider({ provider: 'auto' }), 'gemini');
    const r = await providers.generateImage({ prompt: 'a bicycle', aspect: 'landscape', cfg: { provider: 'auto', gemini_model: 'gemini-3.1-flash-image' } });
    assert.equal(r.provider, 'gemini'); assert.equal(r.bytes.toString(), 'PNG'); assert.equal(r.ext, 'png');
    assert.match(seen.url, /models\/gemini-3\.1-flash-image:generateContent$/);
    assert.equal(seen.init.headers['x-goog-api-key'], 'g-test');
    const body = JSON.parse(seen.init.body);
    assert.deepEqual(body.generationConfig.responseModalities, ['IMAGE']); assert.equal(body.generationConfig.imageConfig.aspectRatio, '16:9');
    providers._setFetch(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'no' }] } }], promptFeedback: { blockReason: 'SAFETY' } }), { status: 200 }));
    await assert.rejects(providers.generateImage({ prompt: 'x', cfg: { provider: 'gemini' } }), /SAFETY/);
  } finally { delete process.env.GEMINI_API_KEY; providers._setFetch(null); }
  process.env.CONN_LIVE_NO_KEYCHAIN = '1';
  assert.equal(providers.imageProvider({ provider: 'auto' }), 'openai');
});

test('providers: OpenAI web search response parsing (mocked fetch)', async () => {
  process.env.OPENAI_API_KEY = 'sk-test';
  providers._setFetch(async (url, init) => {
    assert.match(url, /\/v1\/responses$/); const b = JSON.parse(init.body);
    assert.equal(b.tools[0].type, 'web_search');
    return new Response(JSON.stringify({ output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: 'Paris is the capital.', annotations: [{ type: 'url_citation', url: 'https://a.example', title: 'A' }] }] }] }), { status: 200 });
  });
  try {
    const r = await providers.quickSearch({ provider: 'openai', query: 'capital of France' });
    assert.equal(r.answer, 'Paris is the capital.'); assert.deepEqual(r.sources, [{ title: 'A', url: 'https://a.example' }]);
    providers._setFetch(async () => new Response('{"error":{"message":"nope"}}', { status: 401 }));
    await assert.rejects(providers.quickSearch({ query: 'x' }), /failed \(401\): nope/);
  } finally { delete process.env.OPENAI_API_KEY; providers._setFetch(null); }
});

const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `conn-live-${p}-`));

test('config: strict types, MCP servers by name or object, server-wide prefixes only when read-only', () => {
  const cfg = buildConfig('/tmp/x', {}).config;
  assert.deepEqual(validate(cfg), []);
  assert.match(validate({ ...cfg, illustrate: { ...cfg.illustrate, enabled: 'false' } }).join(), /illustrate.enabled must be a boolean/);
  assert.match(validate({ ...cfg, port: '4590' }).join(), /port must be an integer/);
  assert.match(validate({ ...cfg, brain: { ...cfg.brain, allowed_tools: ['mcp__mail'] } }).join(), /mcp__mail not allowed/);
  assert.deepEqual(validate({ ...cfg, brain: { ...cfg.brain, allowed_tools: ['mcp__gb'], read_only_servers: ['gb'] } }), []);
  assert.deepEqual(validate({ ...cfg, brain: { ...cfg.brain, allowed_tools: ['mcp__mail__search'], mcp_servers: ['granola', { name: 'x', command: 'x-mcp' }] } }), []);
  assert.match(validate({ ...cfg, brain: { ...cfg.brain, mcp_servers: [{ name: 'x' }] } }).join(), /mcp_servers/);
  assert.match(validate({ ...cfg, brain: { ...cfg.brain, mcp_config: '/x.json' } }).join(), /replaced by brain.mcp_servers/);
});

test('config and session shape for live captions', async () => {
  const cfg = buildConfig('/tmp/x', {}).config;
  assert.equal(cfg.transcription.live_captions, true); assert.equal(cfg.transcription.captions_model, 'gpt-live-transcribe');
  assert.match(validate({ ...cfg, transcription: { ...cfg.transcription, live_captions: 'yes' } }).join(), /transcription.live_captions must be a boolean/);
  assert.match(validate({ ...cfg, transcription: { ...cfg.transcription, captions_model: 4 } }).join(), /transcription.captions_model must be a string/);
  assert.match(validate({ ...cfg, transcription: { ...cfg.transcription, captions_model: 'gpt-transcribe' } }).join(), /only transcribes after a turn ends/);
  const { captionsSession } = await import('../server/realtime.mjs');
  const live = captionsSession({ ...cfg.transcription, vocab: ['Excalidraw', 'a<b>', 'two\nlines'] });
  assert.equal(live.commit, 'client');
  assert.deepEqual(live.session.audio.input.transcription, { model: 'gpt-live-transcribe', prompt: 'Vocabulary: Excalidraw', keywords: ['Excalidraw'] });
  assert.equal(live.session.type, 'transcription'); assert.equal(live.session.audio.input.turn_detection, null);
  const vad = captionsSession({ captions_model: 'gpt-4o-transcribe', vocab: [] });
  assert.equal(vad.commit, 'server'); assert.equal(vad.session.audio.input.turn_detection.silence_duration_ms, 400);
  assert.deepEqual(captionsSession({ captions_model: 'gpt-realtime-whisper', vocab: ['X'] }).session.audio.input.transcription, { model: 'gpt-realtime-whisper', delay: 'low' });
});

test('MCP servers resolve by name from the Claude Code config into a private temp file', () => {
  const d = tmpDir('mcp'); const cwd = path.join(d, 'proj'); fs.mkdirSync(cwd);
  const cfgFile = path.join(d, 'claude.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ mcpServers: { granola: { type: 'http', url: 'https://mcp.example/granola' } },
    projects: { [cwd]: { mcpServers: { gbrain: { command: 'gbrain', args: ['mcp'], env: { TOKEN: 'secret' } } } } } }));
  fs.writeFileSync(path.join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { calepin: { type: 'http', url: 'https://mcp.example/calepin' } } }));
  const prev = process.env.CONN_LIVE_CLAUDE_CONFIG; process.env.CONN_LIVE_CLAUDE_CONFIG = cfgFile;
  try {
    assert.equal(resolveMcpServers([], cwd), null);
    const r = resolveMcpServers(['granola', 'gbrain', 'calepin', { name: 'inline', command: 'inline-mcp' }], cwd);
    assert.deepEqual(r.mcpServers.granola, { type: 'http', url: 'https://mcp.example/granola' }); // name and url unchanged (OAuth keys)
    assert.equal(r.mcpServers.gbrain.env.TOKEN, 'secret');
    assert.equal(r.mcpServers.calepin.url, 'https://mcp.example/calepin');
    assert.deepEqual(r.mcpServers.inline, { command: 'inline-mcp' });
    assert.throws(() => resolveMcpServers(['nope'], cwd), (e) => e.status === 400 && /"nope".*not in your Claude Code config/.test(e.message));
    const f = writeMcpConfig(r);
    assert.equal(fs.statSync(f.file).mode & 0o777, 0o600);
    assert.ok(f.file.startsWith(fs.realpathSync(os.tmpdir())) || f.file.startsWith(os.tmpdir()));
    assert.deepEqual(JSON.parse(fs.readFileSync(f.file, 'utf8')), r);
    f.cleanup(); assert.ok(!fs.existsSync(path.dirname(f.file)));
  } finally { if (prev === undefined) delete process.env.CONN_LIVE_CLAUDE_CONFIG; else process.env.CONN_LIVE_CLAUDE_CONFIG = prev; fs.rmSync(d, { recursive: true, force: true }); }
});

test('store: serial transactions, strict records, symlinks refused at every level, read-only roots', async () => {
  const d = tmpDir('store'); const out = tmpDir('outside');
  try {
    const st = createFileStore(d);
    // 50 overlapping read-modify-writes on one key lose nothing
    await st.writeJson('n.json', { n: 0 });
    await Promise.all(Array.from({ length: 50 }, () => st.serial('n.json', async () => { const c = await st.readJson('n.json'); await st.writeJson('n.json', { n: c.n + 1 }, { held: true }); })));
    assert.equal((await st.readJson('n.json')).n, 50);
    // a failed fn leaves the queue usable
    await assert.rejects(st.serial('n.json', async () => { throw new Error('boom'); }), /boom/);
    assert.equal((await st.readJson('n.json')).n, 50);
    fs.writeFileSync(path.join(d, 'empty.json'), ''); fs.writeFileSync(path.join(d, 'bad.json'), '{');
    await assert.rejects(st.readJson('empty.json'), (e) => e.status === 500);
    await assert.rejects(st.readJson('bad.json'), (e) => e.status === 500);
    await assert.rejects(st.readJson('n.json', { max: 4 }), (e) => e.status === 413);
    assert.equal(await st.readJson('missing.json'), null);
    fs.writeFileSync(path.join(out, 'secret.txt'), 'top secret');
    fs.symlinkSync(out, path.join(d, 'artifacts', 'sub'));
    await assert.rejects(st.read('artifacts/sub/secret.txt'), (e) => e.status === 403);
    await assert.rejects(st.write('artifacts/sub/new.txt', 'x'), (e) => e.status === 403);
    assert.ok(!fs.existsSync(path.join(out, 'new.txt')));
    await assert.rejects(st.read('../x'), (e) => e.status === 400);
    const ro = readOnlyRoot(d);
    await assert.rejects(ro.readJson('artifacts/sub/secret.txt'), (e) => e.status === 403);
    assert.equal(readOnlyRoot(path.join(d, 'no-such-dir')), null);
    // a symlinked data folder refuses the whole session
    const d2 = tmpDir('store2'); fs.symlinkSync(out, path.join(d2, 'jobs'));
    assert.throws(() => createFileStore(d2), /symlink/);
    fs.rmSync(d2, { recursive: true, force: true });
  } finally { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(out, { recursive: true, force: true }); }
});

test('store lock: published whole, a live owner refuses, a dead owner is recovered', () => {
  const d = tmpDir('lock');
  try {
    const a = createFileStore(d);
    a.lock({ pid: process.pid, port: 1, started: 'a' });
    assert.throws(() => createFileStore(d).lock({ pid: process.pid, port: 2, started: 'b' }), /already open/);
    a.unlock();
    // a stale lock from a dead process (and a torn one) is broken and replaced
    fs.writeFileSync(path.join(d, '.conn-live.lock'), JSON.stringify({ pid: 2 ** 22 + 12345, port: 9, started: 'old' }));
    const b = createFileStore(d); b.lock({ pid: process.pid, port: 3, started: 'c' });
    assert.equal(JSON.parse(fs.readFileSync(path.join(d, '.conn-live.lock'), 'utf8')).port, 3);
    b.unlock(); assert.ok(!fs.existsSync(path.join(d, '.conn-live.lock')));
    fs.writeFileSync(path.join(d, '.conn-live.lock'), '{"pid":');
    const c = createFileStore(d); c.lock({ pid: process.pid, port: 4, started: 'd' }); c.unlock();
    assert.deepEqual(fs.readdirSync(d).filter((f) => f.includes('.lock')), []); // no temp or break files left
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('providers: image downloads stop at the size cap whatever Content-Length says', async () => {
  let pulled = 0;
  const body = new ReadableStream({ pull(c) { pulled += 1; c.enqueue(new Uint8Array(1024 * 1024)); } });
  assert.equal(await providers.readCapped(new Response(body), 3 * 1024 * 1024), null);
  assert.ok(pulled <= 5, `stopped early (${pulled} chunks)`);
  assert.equal((await providers.readCapped(new Response(new Uint8Array(10)), 100)).length, 10);
});

// ---------- app voice logic (app/src/lib/voice/logic.ts: pure, imported as TypeScript) ----------
const { mayRespond, mayPlayClip, Inbox } = await import('../app/src/lib/voice/logic.ts');

test('scheduler eligibility: in-flight items and tool batches block; pause and End gate', () => {
  const open = { open: true, injecting: false, tools: false };
  const active = { room: 'active', paused: false };
  assert.equal(mayRespond('tool', false, open, active), true);
  assert.equal(mayRespond('tool', false, { ...open, tools: true }, active), false, 'a tool batch is still running');
  assert.equal(mayRespond('now', false, { ...open, injecting: true }, active), false, 'context not acknowledged yet');
  assert.equal(mayRespond('now', false, { ...open, open: false }, active), false);
  assert.equal(mayRespond('now', false, undefined, active), false);
  assert.equal(mayRespond('nudge', true, open, { room: 'active', paused: true }), false, 'unsolicited waits out a pause');
  assert.equal(mayRespond('grant', false, open, { room: 'active', paused: true }), true);
  assert.equal(mayRespond('now', false, open, { room: 'ending', paused: false }), false);
  assert.equal(mayRespond('goodbye', false, open, { room: 'ending', paused: false }), true);
  assert.equal(mayRespond('goodbye', false, open, { room: 'ended', paused: false }), false);
  assert.equal(mayPlayClip(active), true);
  assert.equal(mayPlayClip({ room: 'active', paused: true }), false, 'director clips obey a pause');
  assert.equal(mayPlayClip({ room: 'ending', paused: false }), false);
  assert.equal(mayPlayClip({ room: 'ended', paused: false }), false);
});

test('inject delivery: an explicit recipient waits for its own session, never the host', () => {
  const box = new Inbox();
  box.announce({ id: 'm1', item: {}, to: 'panel', respond: 'now' });
  box.announce({ id: 'm2', item: {}, to: 'host' });
  assert.deepEqual(box.due(['host'], 'host').map((d) => `${d.msg.id}>${d.to}`), ['m2>host']);
  assert.deepEqual(box.due(['host', 'panel'], 'host').map((d) => `${d.msg.id}>${d.to}`), ['m1>panel', 'm2>host']);
  assert.equal(Inbox.responder({ id: 'm1', item: {}, to: 'panel' }, 'host'), 'panel');
  assert.equal(Inbox.responder({ id: 'x', item: {}, to: 'all' }, 'host'), 'host');
  // "all": every connected voice, each acknowledging for itself
  box.announce({ id: 'm3', item: {}, to: 'all' });
  assert.deepEqual(box.due(['host', 'panel'], 'host').filter((d) => d.msg.id === 'm3').map((d) => d.to), ['host', 'panel']);
  assert.equal(box.settle('m3', 'host', 'ok').result, 'first');
  assert.equal(box.settle('m3', 'host', 'ok').result, 'dup');
  assert.deepEqual(box.due(['host', 'panel'], 'host').filter((d) => d.msg.id === 'm3').map((d) => d.to), ['panel']);
});

test('inject delivery: only ok counts; failures retry, then give up until the voice reopens', () => {
  const box = new Inbox();
  box.announce({ id: 'm1', item: {}, to: 'host' });
  assert.equal(box.settle('m1', 'host', 'timeout').result, 'retry');
  assert.equal(box.due(['host'], 'host').length, 1, 'a timed-out item is due again');
  assert.equal(box.settle('m1', 'host', 'rejected').result, 'retry');
  assert.equal(box.settle('m1', 'host', 'timeout').result, 'gave_up');
  assert.equal(box.due(['host'], 'host').length, 0);
  box.opened('host');
  assert.equal(box.due(['host'], 'host').length, 1, 'a reconnected session gets fresh tries');
  assert.equal(box.settle('m1', 'host', 'ok').result, 'first');
  assert.equal(box.size, 0, 'a single-recipient message is done once acknowledged');
  assert.equal(box.settle('m1', 'host', 'ok'), null);
});

test('inject delivery: a snapshot reconciles with the server pending list', () => {
  const box = new Inbox();
  box.announce({ id: 'a', item: {}, to: 'host' });
  box.announce({ id: 'b', item: {}, to: 'all' });
  box.settle('a', 'host', 'rejected');
  // the server no longer lists b (acknowledged); a is still pending; c was missed during the outage
  box.reconcile([{ id: 'a', item: {}, to: 'host', waiting: ['host'] }, { id: 'c', item: {}, to: 'all', waiting: ['host', 'panel'] }]);
  assert.deepEqual(box.due(['host', 'panel', 'extra'], 'host').map((d) => `${d.msg.id}>${d.to}`), ['a>host', 'c>host', 'c>panel']);
  box.settle('c', 'host', 'ok');
  box.settle('c', 'panel', 'ok');
  assert.deepEqual(box.due(['host', 'panel'], 'host').map((d) => d.msg.id), ['a']);
});

test('direct address: "Claude, ..." routes the rest verbatim; mentions mid-sentence do not', async () => {
  const { directAddress } = await import('../server/tasks.mjs');
  const ctx = { directorId: 'director', config: { participants: [{ id: 'director', kind: 'agent', name: 'Claude' }] } };
  assert.equal(directAddress(ctx, 'Claude, rewrite Q8 as two skills.'), 'rewrite Q8 as two skills.');
  assert.equal(directAddress(ctx, 'Okay cloud: find the Brian quote'), 'find the Brian quote');
  assert.equal(directAddress(ctx, 'I think Claude should rewrite it'), null);
  assert.equal(directAddress(ctx, 'Claude.'), null);
  assert.equal(directAddress(ctx, 'Cloud-based storage is cheaper'), null);
  assert.equal(directAddress(ctx, 'Claude-ish answers are fine'), null);
});

test('direct address by name: any agent, its aliases, the longest name wins; mid-sentence mentions never route', async () => {
  const { addressOf } = await import('../server/tasks.mjs');
  const ctx = { directorId: 'director', config: { participants: [{ id: 'director', kind: 'agent', name: 'Claude', mode: 'director' },
    { id: 'gemini', kind: 'agent', name: 'Gemini', mode: 'job', aliases: ['Jemini'] }, { id: 'hermes', kind: 'agent', name: 'Hermes', mode: 'job' },
    { id: 'voice', kind: 'voice', name: 'Vox' }] } };
  assert.deepEqual(addressOf(ctx, 'Gemini, dig into the GPU prices.'), { to: 'gemini', ask: 'dig into the GPU prices.' });
  assert.deepEqual(addressOf(ctx, 'hey jemini: what about Y and Z?'), { to: 'gemini', ask: 'what about Y and Z?' });
  assert.deepEqual(addressOf(ctx, 'Hermes. Check the launch date please'), { to: 'hermes', ask: 'Check the launch date please' });
  assert.deepEqual(addressOf(ctx, 'Claude code, look at the tests'), { to: 'director', ask: 'look at the tests' });
  assert.equal(addressOf(ctx, 'I think Gemini should look'), null);
  assert.equal(addressOf(ctx, 'Gemini.'), null);
  assert.equal(addressOf(ctx, 'Vox, tell me a joke please'), null); // voices are not addressed this way
  assert.equal(addressOf(ctx, 'Geminis are twins, aren\'t they'), null);
});

test('engines: antigravity and hermes adapters (args, parse, read-only kills, no Grok)', async () => {
  const { ADAPTERS } = await import('../server/runtimes.mjs');
  const agy = ADAPTERS.antigravity; const h = ADAPTERS.hermes;
  const a = agy.args({ prompt: 'p', cwd: '/c', dirs: ['/s', '/c'], resume: 'abc', state: '/st' });
  assert.ok(a[0].endsWith('agy-acp.mjs')); assert.deepEqual(a.slice(1, 7), ['--state', '/st', '--model', 'gemini-4-neon-high', '--resume', 'abc']);
  assert.deepEqual(a.filter((x, i) => a[i - 1] === '--allow'), ['/s', '/c']); assert.deepEqual(a.slice(-2), ['--', 'p']);
  assert.throws(() => agy.args({ prompt: 'p' }), /state folder/);
  assert.deepEqual(agy.parse({ type: 'violation', text: 'x' })[0], { kind: 'error', text: 'read-only violation: x', kill: true });
  assert.deepEqual(agy.parse({ type: 'result', ok: true, text: 'hi', session_id: 's', usage: { input: 1 } }).map((o) => o.kind), ['session', 'usage', 'result']);
  const ha = h.args({ prompt: 'q', resume: 'S1', model: 'z-ai/glm-5.2' });
  for (const f of ['--safe-mode', '--ignore-rules', '--oneshot', '--no-restore-cwd']) assert.ok(ha.includes(f), f);
  assert.equal(ha[ha.indexOf('-t') + 1], 'web'); assert.equal(ha[ha.indexOf('--resume') + 1], 'S1');
  assert.throws(() => h.args({ prompt: 'q', model: 'x-ai/grok-5' }), /Grok/);
  assert.equal(h.parse({ type: 'tool_use', name: 'terminal', input: {} })[0].kill, true);
  assert.equal(h.parse({ type: 'tool_use', name: 'write_file', input: {} })[0].kill, true);
  assert.equal(h.parse({ type: 'tool_use', name: 'web_search', input: { query: 'x' } })[0].kind, 'step');
  assert.deepEqual(h.parse({ type: 'text', text: 'ab' }), [{ kind: 'delta', text: 'ab' }]);
  assert.equal(h.parse({ type: 'result', exit_code: 1, tokens: { total: 0 }, error: 'init failed' }, { resume: 'S1' }).at(-1).stale, true);
  assert.equal(h.parse({ type: 'result', exit_code: 1, tokens: { total: 5 }, error: 'boom' }, { resume: 'S1' }).at(-1).stale, false);
  assert.equal(h.reads, false); assert.ok(h.memory && agy.memory);
});

test('hold: nothing starts but a goodbye, and no director clip plays', () => {
  const open = { open: true, injecting: false, tools: false };
  const held = { room: 'active', paused: false, held: true };
  for (const kind of ['greet', 'nudge', 'reply', 'now', 'tool', 'grant']) assert.equal(mayRespond(kind, false, open, held), false, kind);
  assert.equal(mayRespond('goodbye', false, open, held), true);
  assert.equal(mayPlayClip(held), false);
  assert.equal(mayRespond('now', false, open, { room: 'active', paused: false, held: false }), true);
});

// ---------- B35: captions fade once their speaker stops (app/src/lib/caption-fade.ts) ----------
const { captionSettled, CAPTION_HOLD_MS, PREVIOUS_HOLD_MS } = await import('../app/src/lib/caption-fade.ts');

test('captions: a line settles when its speaker stops, never while they talk or the voice still plays', () => {
  const o = { human: 'human', humanTalking: false, speaking: false };
  assert.equal(captionSettled(undefined, o), false);
  assert.equal(captionSettled({ who: 'human', done: false }, o), false); // still being transcribed
  assert.equal(captionSettled({ who: 'human', done: true }, o), true);
  assert.equal(captionSettled({ who: 'human', done: true }, { ...o, humanTalking: true }), false); // he speaks again: back at once
  assert.equal(captionSettled({ who: 'voice', done: true }, { ...o, speaking: true }), false); // transcript done, audio still playing
  assert.equal(captionSettled({ who: 'voice', done: true }, o), true);
  assert.equal(captionSettled({ who: 'voice', done: true }, { ...o, humanTalking: true }), true); // an agent line does not come back when the human talks
  assert.ok(PREVIOUS_HOLD_MS < CAPTION_HOLD_MS && CAPTION_HOLD_MS >= 4000 && CAPTION_HOLD_MS <= 6000);
});

test('B33: the Contents rail is pinned to the stage edge, the page pads off it only while it shows', () => {
  const doc = fs.readFileSync(new URL('../app/src/components/doc.tsx', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../app/src/styles.css', import.meta.url), 'utf8');
  // the rail is a child of the full-width frame, before the centred page (not inside it)
  assert.match(doc, /"doc-frame relative"[\s\S]{0,400}<ContentsRail[\s\S]{0,200}"doc-page relative mx-auto/);
  assert.match(doc, /data-contents-rail="" className="absolute inset-y-0 left-6 /);
  assert.match(css, /\.doc-frame:has\(> \[data-contents-rail\]\) \{ padding-left: calc\(1\.5rem \+ 180px\); \}/);
  assert.doesNotMatch(css, /\.doc-page:has\(> \[data-contents-rail\]\)/); // B6's offset is gone with the rail out of the page
});

// ---------- live captions: which caption-session words belong to which human turn (app/src/lib/voice/interim.ts) ----------
const { Interim, LOOKBACK_MS } = await import('../app/src/lib/voice/interim.ts');

test('live captions: deltas fill the open turn, stray words are dropped, a stopped turn takes no new item', () => {
  const c = new Interim();
  assert.equal(c.delta('c1', ' echo', 0), null); // nobody is talking: nothing to paint
  assert.deepEqual(c.start('t1', 5000), { turn: 't1', text: '' }); // stray words long before the turn stay out
  assert.deepEqual(c.delta('c1', ' Which', 5300), { turn: 't1', text: 'Which' });
  assert.deepEqual(c.delta('c1', ' market', 5500), { turn: 't1', text: 'Which market' });
  c.stop(6000);
  assert.deepEqual(c.delta('c1', '?', 6100), { turn: 't1', text: 'Which market?' }); // a late word of its own item
  assert.equal(c.delta('c2', ' next', 6200), null); // a new item after speech stopped is the next turn's
  assert.deepEqual(c.completed('c1', 'echo Which market?', 6300), { turn: 't1', text: 'Which market?' }); // keeps the stray word out
  c.done('t1');
  assert.equal(c.turnId, null); assert.ok(c.idle(6400));
  // words heard just before the host's speech_started belong to the new turn
  const r = c.start('t2', 6200 + LOOKBACK_MS - 1);
  assert.deepEqual(r, { turn: 't2', text: 'next' });
  assert.ok(!c.idle(7300));
  c.stop(7300);
  assert.ok(!c.idle(8000)); assert.ok(c.idle(7300 + 10_001)); // a turn whose final never came stops blocking commits
});

test('live captions: server-VAD segments join one turn, with a grace after speech stops', () => {
  const c = new Interim(1500);
  c.start('t1', 0);
  c.delta('s1', 'One two.', 900); c.delta('s2', ' Three', 1800);
  assert.equal(c.text(), 'One two. Three');
  c.stop(2000);
  assert.deepEqual(c.delta('s3', 'four.', 3000), { turn: 't1', text: 'One two. Three four.' });
  assert.equal(c.delta('s4', 'later', 3600), null);
});


test('record: speech where it was said, scraps dropped, cut-offs marked, turns merged, docs collapsed, agenda as chapters', async () => {
  const { createRecord } = await import('../server/record.mjs');
  const names = { nic: 'Nic', fermi: 'Fermi', claude: 'Claude' };
  const kinds = { nic: 'human', fermi: 'voice', claude: 'agent' };
  const r = createRecord({ title: 'T', nameOf: (id) => names[id] || id, kindOf: (id) => kinds[id] || 'system' });
  let seq = 0; const T0 = Date.parse('2026-12-07T13:00:00Z');
  const ev = (s, src, tag, text, data) => r.add({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, data });
  ev(0, 'nic', 'VAD', 'speech started', { item_id: 'i1' });
  ev(1, 'fermi', 'RT', 'response.created', { response_id: 'r0' });
  ev(2, 'nic', 'BARGE', 'response cancelled', { response_id: 'r0' });
  ev(2, 'fermi', 'SAY', 'Quick one from', { item_id: 'o0', response_id: 'r0', text: 'Quick one from' }); // an unheard scrap
  ev(4, 'nic', 'STT', 'Hey.', { item_id: 'i1', text: 'Hey.' }); // arrives late, sits at 0 s
  ev(5, 'nic', 'VAD', 'speech started', { item_id: 'i2' });
  ev(6, 'nic', 'STT', 'This is Nick.', { item_id: 'i2', text: 'This is Nick.' });
  ev(7, 'fermi', 'RT', 'response.created', { response_id: 'r1' });
  ev(9, 'fermi', 'SAY', 'Hello Nic, let us start with the first question now', { item_id: 'o1', response_id: 'r1', text: 'Hello Nic, let us start with the first question now' });
  ev(10, 'fermi', 'BARGE', 'response cancelled', { response_id: 'r1' });
  ev(11, 'nic', 'FIX', '', { item_id: 'i2', original: 'This is Nick.', text: 'This is Nic.' });
  ev(12, 'claude', 'AGENDA', '1 now', { item: { id: 1, text: 'Approach', status: 'now' }, items: [{ id: 1 }] });
  ev(13, 'claude', 'FILE', 'a.md v1', { artifact: { id: 'a.md', version: 1, writer: 'claude' } });
  ev(40, 'claude', 'FILE', 'a.md v2', { artifact: { id: 'a.md', version: 2, writer: 'claude' } });
  ev(41, 'fermi', 'FILE', 'c1.choices.json v1', { artifact: { id: 'c1.choices.json', version: 1, writer: 'fermi' } });
  ev(42, 'nic', 'CHAT', 'Nic: see this', { msg: { id: 'c1', who: 'nic', text: 'see this', via: 'chat', time: new Date(T0 + 42000).toISOString(), attachments: [{ name: 'q.png' }] } });
  ev(42, 'nic', 'ATTACH', 'q.png', { name: 'q.png' });
  ev(43, 'claude', 'STEER', '[when_idle] stay quiet', { text: 'Stay quiet while he reads.' });
  const ls = r.list();
  const lines = ls.map(r.line);
  assert.ok(!lines.some((l) => l.includes('Quick one from')), 'a cut-off scrap nobody heard is dropped');
  assert.match(lines[0], /^\d\d:\d\d:\d\d Nic: Hey\. This is Nic\. \(corrected\)$/, 'late STT sits where it started; one speaker merges; the fix applies');
  assert.match(lines[1], /Fermi: Hello Nic, .* \(cut off\)$/);
  assert.match(lines[2], /== 1\. Approach · 1 min ==/);
  assert.match(lines[3], /· Claude wrote a\.md \(v1 to v2\)$/, 'a run of versions is one line');
  assert.ok(!lines.some((l) => l.includes('choices.json')));
  assert.match(lines[4], /Nic \(chat\): see this \[attached: q\.png\]$/);
  assert.equal(lines.filter((l) => l.includes('q.png')).length, 1, 'an attachment shown in its chat line is not repeated');
  assert.match(lines[5], /· Claude to the voice: Stay quiet while he reads\.$/);
  const md = r.markdown();
  assert.match(md, /^<!-- conn-live record/); assert.match(md, /· Nic, Fermi, Claude\n/); assert.match(md, /\n## 1\. Approach · 1 min\n/);
  assert.ok(r.list().filter((e) => e.kind === 'speech' && e.chapter === 1).length >= 1, 'entries know their chapter');
  // a reply cut while playing (its text had finished) is marked; one that played out is not
  ev(60, 'fermi', 'RT', 'response.created', { response_id: 'r2' });
  ev(61, 'fermi', 'SAY', 'This reply played all the way to the end', { item_id: 'o2', response_id: 'r2', text: 'This reply played all the way to the end' });
  ev(63, 'fermi', 'RT', 'audio stopped');
  ev(64, 'fermi', 'BARGE', 'audio cleared');
  ev(70, 'fermi', 'RT', 'response.created', { response_id: 'r3' });
  ev(71, 'fermi', 'SAY', 'And this one was stopped while it was still playing aloud', { item_id: 'o3', response_id: 'r3', text: 'And this one was stopped while it was still playing aloud' });
  ev(72, 'fermi', 'BARGE', 'audio cleared');
  const tail = r.list().map(r.line).slice(-2);
  assert.doesNotMatch(tail[0], /cut off/); assert.match(tail[1], /still playing aloud \(cut off\)$/);
  // a line a follower already saw that becomes an unheard scrap is withdrawn, not silently dropped
  const before = r.rev;
  ev(80, 'fermi', 'RT', 'response.created', { response_id: 'r4' });
  ev(81, 'fermi', 'SAY', 'Okay then', { item_id: 'o4', response_id: 'r4', text: 'Okay then' });
  const seen = r.atoms(before).find((e) => e.id === 's:o4'); assert.ok(seen && !seen.removed);
  const mid = r.rev;
  ev(81, 'nic', 'BARGE', 'response cancelled', { response_id: 'r4' });
  assert.equal(r.atoms(mid).find((e) => e.id === 's:o4')?.removed, true);
  // followers: each utterance once, then again only if it changes
  const a1 = r.atoms(0); const at = r.rev;
  ev(50, 'nic', 'FIX', '', { item_id: 'i1', original: 'Hey.', text: 'Hi.' });
  assert.deepEqual(r.atoms(at).map((e) => e.id), ['s:i1']); assert.ok(a1.length > 5);
  // a long room stays fast: 20k doc writes
  const big = createRecord({}); const t1 = Date.now();
  for (let k = 0; k < 20000; k++) big.add({ seq: k + 1, ts: new Date(T0 + k * 1000).toISOString(), src: 'claude', tag: 'FILE', text: '', data: { artifact: { id: `d${k % 50}.md`, version: k, writer: 'claude' } } });
  big.markdown(); assert.ok(Date.now() - t1 < 1500, `20k events in ${Date.now() - t1} ms`);
});

test('clean verbatim and recognizer vocabulary', async () => {
  const { cleanVerbatim } = await import('../server/record.mjs');
  assert.equal(cleanVerbatim('So, like, we need to, like, make sure um the the answer is, you know, sharp.'), 'So we need to make sure the answer is sharp.');
  assert.equal(cleanVerbatim('I like this one.'), 'I like this one.', 'a meaningful "like" stays');
  assert.equal(cleanVerbatim('I, I think it is good.'), 'I think it is good.');
  const { vocabOf, captionsSession } = await import('../server/realtime.mjs');
  const ctx = { config: { participants: [{ name: 'Nic' }, { name: 'Fermi' }, { name: 'Claude' }], transcription: { vocab: ['Globex', 'nic', 'Gizmo'] } } };
  assert.deepEqual(vocabOf(ctx), ['Nic', 'Fermi', 'Claude', 'Globex', 'Gizmo']);
  assert.deepEqual(captionsSession({ captions_model: 'gpt-live-transcribe', vocab: ['Gizmo'] }, ['Nic']).session.audio.input.transcription.keywords, ['Nic', 'Gizmo']);
});

test('record chapters: closed by done or parked, outcomes by item, doc runs never cross a chapter', async () => {
  const { createRecord } = await import('../server/record.mjs');
  const r = createRecord({ kindOf: (id) => ({ nic: 'human', fermi: 'voice', claude: 'agent' })[id] || 'system' });
  let seq = 0; const T0 = Date.parse('2026-12-07T13:00:00Z');
  const ev = (s, src, tag, text, data) => r.add({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, data });
  const ag = (s, id, status, outcome) => ev(s, 'claude', 'AGENDA', `${id} ${status}`, { item: { id, text: `Item ${id}`, status, outcome }, items: [{ id: 1 }, { id: 2 }] });
  const say = (s, who, text) => { ev(s, who, 'VAD', 'speech started', { item_id: `i${s}` }); ev(s, who, who === 'nic' ? 'STT' : 'SAY', text, { item_id: `i${s}`, text }); };
  ag(0, 1, 'now');
  say(5, 'nic', 'First answer');
  ev(10, 'claude', 'FILE', 'a.md v1', { artifact: { id: 'a.md', version: 1, writer: 'claude' } });
  ag(2, 1, 'now'); // set again while current: still one chapter
  ag(60, 1, 'parked');
  say(100, 'nic', 'Between items');
  ag(180, 2, 'now');
  ev(185, 'claude', 'FILE', 'a.md v2', { artifact: { id: 'a.md', version: 2, writer: 'claude' } }); // same doc, new chapter: its own line
  say(190, 'nic', 'Second answer');
  ag(200, 1, 'done', 'Settled later'); // done while item 2 is current
  ag(300, 2, 'done', 'Two done');
  const ls = r.list();
  const sec = (n) => ls.find((e) => e.kind === 'section' && e.n === n);
  assert.equal(ls.filter((e) => e.kind === 'section' && e.n === 1).length, 1);
  assert.equal(sec(1).dur, 60_000, 'parking closes the chapter');
  assert.equal(sec(1).outcome, 'Settled later', 'an outcome finds its own item');
  assert.equal(sec(2).dur, 120_000); assert.equal(sec(2).outcome, 'Two done');
  assert.equal(ls.find((e) => e.text === 'Between items').chapter, null, 'between items belongs to no chapter');
  assert.equal(ls.find((e) => e.text === 'Second answer').chapter, 2);
  assert.equal(ls.filter((e) => e.file === 'a.md').length, 2, 'a doc run does not cross a chapter');
  assert.ok(r.atoms(0).some((e) => e.text === 'First answer' && e.chapter === 1), 'per-utterance reads carry chapters too');
});

test('clean verbatim leaves meaning alone', async () => {
  const { cleanVerbatim } = await import('../server/record.mjs');
  for (const t of ['I had had enough.', 'He said that that was fine.', 'Code 4 4 1.', 'She said "um" twice.', 'Er ist um 8 Uhr da.', 'Like, Inc. is a company.', 'It is very very good.'])
    assert.equal(cleanVerbatim(t), t, t);
  assert.equal(cleanVerbatim('So, we ship. So, we win.'), 'We ship. We win.');
});

test('director target (dogfood #23): explicit port/dir, the folder you are in, the binding, else only one room; never a silent fallback', async () => {
  const { resolveTarget, writeBinding, bindingOf } = await import('../server/target.mjs');
  const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fl-target-')));
  const home = path.join(T, 'home'); fs.mkdirSync(home);
  const real = path.join(T, 'real'); const test1 = path.join(T, 'scratch', 'test1'); const work = path.join(T, 'vault');
  for (const d of [real, test1, work]) fs.mkdirSync(d, { recursive: true });
  const room = (port, dir, started) => fs.writeFileSync(path.join(home, `port-${port}.json`), JSON.stringify({ port, dir, pid: process.pid, token: `tok${port}`, started }));
  const up = new Set([4477, 4492]);
  const probeFn = async (r) => up.has(r.port);
  const go = (o = {}) => resolveTarget({ runtimeDir: home, cwd: work, env: {}, probeFn, ...o });
  room(4477, real, '2026-12-07T13:00:00Z'); room(4492, test1, '2026-12-07T14:10:00Z');
  // two rooms, nothing says which: refuse, and say how to choose
  await assert.rejects(go(), (e) => /2 conn-live rooms are running/.test(e.message) && /--dir/.test(e.message) && e.message.includes(real) && e.message.includes(test1));
  // explicit port, env port, explicit dir
  assert.equal((await go({ port: 4492 })).dir, test1);
  assert.equal((await go({ env: { CONN_LIVE_PORT: '4477' } })).token, 'tok4477');
  assert.equal((await go({ dir: real })).port, 4477);
  await assert.rejects(go({ port: 4493 }), /No conn-live room is running on port 4493/);
  // the dev command: a port and token from the environment with no runtime file
  assert.equal((await go({ env: { CONN_LIVE_PORT: '4999', CONN_LIVE_TOKEN: 'devtok' } })).token, 'devtok');
  // inside a session folder
  assert.equal((await go({ cwd: path.join(test1) })).port, 4492);
  // bound: the binding wins over "the most recent room"
  writeBinding(home, work, real);
  assert.equal(bindingOf(home, work).dir, real);
  const t = await go();
  assert.equal(t.port, 4477); assert.match(t.why, /bound/);
  // the bound room dies: refuse loudly, never hit the test room (the #23 401)
  up.delete(4477);
  await assert.rejects(go(), (e) => /bound to the room/.test(e.message) && /Not switching/.test(e.message) && e.message.includes(test1));
  // inside a session folder whose room does not answer: refuse, never the other live room (Codex r1 #1)
  await assert.rejects(go({ cwd: path.join(real, 'artifacts') }), (e) => /is not answering/.test(e.message) && /Not switching/.test(e.message));
  // a port answering for another folder (reused) is not that room
  await assert.rejects(go({ dir: real }), /No conn-live room is serving/);
  writeBinding(home, work, null);
  assert.equal((await go()).port, 4492, 'unbound: the only live room');
  up.clear();
  await assert.rejects(go(), /No conn-live room is running/);
  assert.equal(fs.statSync(path.join(home, 'bindings.json')).mode & 0o777, 0o600);
  fs.rmSync(T, { recursive: true, force: true });
});

test('view helpers: what a layout change hides, and the artifact a free text names', async () => {
  const { hiddenBy, namedIn } = await import('../server/view.mjs');
  assert.deepEqual(hiddenBy({ orb: 'side', stage: 'open', panel: 'open' }, { orb: 'mini', stage: 'full', panel: 'hidden' }), ['panel']);
  assert.deepEqual(hiddenBy({ orb: 'side', stage: 'open', panel: 'hidden' }, { orb: 'side', stage: 'open', panel: 'open' }), []);
  assert.deepEqual(hiddenBy({ orb: 'mini', stage: 'full', panel: 'hidden' }, { orb: 'full', stage: 'hidden', panel: 'hidden' }), ['stage']);
  const all = [{ id: 'q1-approach.md' }, { id: 'examples-map.md' }, { id: 'q1-approach.md.bak' }];
  assert.deepEqual(namedIn(all, 'q1-approach.md:The principle'), { artifact: all[0], rest: 'The principle' });
  assert.equal(namedIn(all, 'Opening the examples-map.md to align').artifact.id, 'examples-map.md');
  assert.equal(namedIn(all, 'nothing named'), null);
  assert.equal(namedIn(all, undefined), null);
});

test('image reading: request shape (vision, strict JSON schema, detail high), parsing, refusals; question matching', async () => {
  const { sameQuestion, freshQuestions, inlineImage } = await import('../server/attachments.mjs');
  const fakeEnv = process.env.CONN_LIVE_FAKE_PROVIDERS; delete process.env.CONN_LIVE_FAKE_PROVIDERS;
  process.env.OPENAI_API_KEY = 'sk-test';
  let seen;
  try {
    providers._setFetch(async (url, init) => { seen = { url, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ model: 'gpt-6-luna', status: 'completed', usage: { input_tokens: 735, output_tokens: 339 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ kind: 'questions', title: 'Review', summary: 'A form.', text: 'Q1?\nQ2?', questions: ['Q1?', ' ', 'Q2?'] }) }] }] }), { status: 200 }); });
    const r = await providers.readImage({ bytes: Buffer.from('PNG'), mime: 'image/png', model: 'gpt-6-luna' });
    assert.equal(seen.url, 'https://api.openai.com/v1/responses');
    assert.equal(seen.body.model, 'gpt-6-luna');
    const img = seen.body.input[0].content.find((c) => c.type === 'input_image');
    assert.equal(img.detail, 'high'); assert.match(img.image_url, /^data:image\/png;base64,/);
    assert.equal(seen.body.text.format.type, 'json_schema'); assert.equal(seen.body.text.format.strict, true);
    assert.deepEqual(r.questions, ['Q1?', 'Q2?']); assert.equal(r.kind, 'questions'); assert.equal(r.usage.input_tokens, 735);
    providers._setFetch(async () => new Response(JSON.stringify({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }), { status: 200 }));
    await assert.rejects(providers.readImage({ bytes: Buffer.from('PNG'), mime: 'image/png' }), /no JSON \(incomplete: max_output_tokens\)/);
  } finally { providers._setFetch(null); delete process.env.OPENAI_API_KEY; if (fakeEnv) process.env.CONN_LIVE_FAKE_PROVIDERS = fakeEnv; }
  // overlapping screenshots and the agenda repeat questions in slightly different words
  assert.ok(sameQuestion('Output: what did you deliver this half?', 'output - What did you deliver this half'));
  assert.ok(sameQuestion('Output: what did you deliver this half', 'Output: What did you deliver this half? How well did it work for the client?'), 'one contains the other');
  assert.ok(!sameQuestion('What skill will you build?', 'What did you deliver this half?'));
  assert.ok(!sameQuestion('What went well with the client?', 'What went well with the team?'), 'parallel questions on a form stay apart');
  assert.ok(!sameQuestion('Skill?', 'Which skill matters most to the client this half?'));
  assert.deepEqual(freshQuestions(['A one?', 'B two?', 'a ONE', 'C three?'], ['c three']), ['A one?', 'B two?']);
  // the picture for the voice: a small PNG goes as is; past the cap it is not sent raw
  const small = await inlineImage(Buffer.alloc(1000), 'x.png', 180000);
  assert.equal(small.mime, 'image/png');
  assert.equal(await inlineImage(Buffer.alloc(200000), 'big.png', 180000), null); // not a real image: sips fails, nothing inlined
  assert.match(validate({ ...defaults(), attachments: { ...defaults().attachments, agenda: 'always' } }).join(), /attachments\.agenda must be one of auto, propose, off/);
});

// ---------- unsaved doc drafts survive a reload (app/src/lib/drafts.ts, contract v1.2 gaps 1) ----------
const { createDrafts, draftKey, hashText, MAX_AGE_MS } = await import('../app/src/lib/drafts.ts');
const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, m };
};

test('drafts: kept per room and doc with their base, restored after a reload, cleared on save or discard', () => {
  const ls = memStorage(); let t = Date.parse('2026-12-07T14:32:00Z');
  const a = createDrafts(ls, () => t);
  const orig = hashText('# Plan\n\nv7 text\n');
  assert.ok(a.save('/rooms/h2', 'plan.md', { base: 7, text: '# Plan\n\nmy edit\n', orig }));
  a.save('/rooms/other', 'plan.md', { base: 2, text: 'elsewhere', orig: hashText('x') });
  // a fresh page (a new module instance over the same storage) finds it, with its base and time
  const b = createDrafts(ls, () => t + 60_000);
  const d = b.load('/rooms/h2', 'plan.md');
  assert.deepEqual({ base: d.base, text: d.text, at: d.at }, { base: 7, text: '# Plan\n\nmy edit\n', at: t });
  assert.equal(b.load('/rooms/h2', 'other.md'), null);
  assert.equal(b.load('/rooms/other', 'plan.md').text, 'elsewhere'); // rooms never see each other's drafts
  b.clear('/rooms/h2', 'plan.md'); // saved or discarded
  assert.equal(b.load('/rooms/h2', 'plan.md'), null);
  // a draft that changes nothing (text equals its base) is not restored, and is dropped
  b.save('/rooms/h2', 'same.md', { base: 3, text: 'unchanged', orig: hashText('unchanged') });
  assert.equal(b.load('/rooms/h2', 'same.md'), null); assert.equal(ls.getItem(draftKey('/rooms/h2', 'same.md')), null);
  // torn or foreign records are ignored; old ones are pruned
  ls.setItem(draftKey('/rooms/h2', 'torn.md'), '{"v":1,');
  assert.equal(b.load('/rooms/h2', 'torn.md'), null);
  ls.setItem(draftKey('/rooms/h2', 'moved.md'), JSON.stringify({ v: 1, room: '/rooms/x', id: 'moved.md', base: 1, text: 'a', orig: 'b', at: t }));
  assert.equal(b.load('/rooms/h2', 'moved.md'), null);
  t += MAX_AGE_MS + 1;
  assert.equal(createDrafts(ls, () => t).prune(), 3); // the other room's, the torn one, the foreign one
  assert.equal([...ls.m.keys()].filter((k) => k.startsWith('conn-live:draft:')).length, 0);
  // no storage (private mode, quota): best effort, never throws
  const none = createDrafts(null);
  assert.equal(none.save('r', 'x', { base: 1, text: 'a', orig: 'b' }), false); assert.equal(none.load('r', 'x'), null);
  const full = createDrafts({ ...memStorage(), setItem: () => { throw new Error('QuotaExceededError'); } });
  assert.equal(full.save('r', 'x', { base: 1, text: 'a', orig: 'b' }), false);
  assert.notEqual(hashText('ab'), hashText('ba'));
  // two tabs: a stale tab's Cancel clears only the revision it wrote, never a newer one another tab stored
  const ls2 = memStorage(); const tabA = createDrafts(ls2); const tabB = createDrafts(ls2);
  const revA = tabA.save('r', 'plan.md', { base: 1, text: 'A typed', orig: hashText('base') });
  const fromA = tabB.load('r', 'plan.md'); assert.equal(fromA.rev, revA); // B took control and restored A's draft
  const revB = tabB.save('r', 'plan.md', { base: 1, text: 'A typed, B went on', orig: hashText('base') });
  assert.ok(revB && revB !== revA);
  tabA.clear('r', 'plan.md', revA); // A pressed Cancel on its stale editor
  assert.equal(tabB.load('r', 'plan.md').text, 'A typed, B went on');
  tabA.clear('r', 'plan.md', null); // a tab that never stored one drops nothing
  assert.ok(tabB.load('r', 'plan.md'));
  tabB.clear('r', 'plan.md', revB); // B saved
  assert.equal(tabB.load('r', 'plan.md'), null);
});

// ---------- the live caption relay's throttle (app/src/lib/voice/relay-logic.ts, contract v1.2 gaps 3) ----------
const { CaptionRelay } = await import('../app/src/lib/voice/relay-logic.ts');

test('caption relay: the newest text at most every 250 ms, nothing unchanged, one end per relayed turn', () => {
  let t = 0; const timers = []; const sent = [];
  const clock = { now: () => t, set: (fn, ms) => { const x = { fn, at: t + ms }; timers.push(x); return x; }, clear: (x) => { const i = timers.indexOf(x); if (i >= 0) timers.splice(i, 1); } };
  const run = (to) => { t = to; for (const x of [...timers].sort((a, b) => a.at - b.at)) if (x.at <= t) { timers.splice(timers.indexOf(x), 1); x.fn(); } };
  const r = new CaptionRelay((f) => sent.push(f), clock, 250);
  r.observe([{ id: 'a', text: '', done: false }]); // no words yet: nothing to send
  assert.equal(timers.length, 0);
  r.observe([{ id: 'a', text: '', interim: 'Which', done: false }]);
  run(0); assert.deepEqual(sent, [{ turn: 'a', text: 'Which' }]); // the first words go at once
  t = 50; r.observe([{ id: 'a', text: '', interim: 'Which mar', done: false }]);
  t = 120; r.observe([{ id: 'a', text: '', interim: 'Which market', done: false }]);
  run(200); assert.equal(sent.length, 1); // throttled
  run(250); assert.deepEqual(sent.at(-1), { turn: 'a', text: 'Which market' }); // the newest wins
  t = 600; r.observe([{ id: 'a', text: '', interim: 'Which market ', done: false }]); // same text once trimmed
  assert.equal(timers.length, 0);
  // the host's own transcript (text) counts when there is no interim; the turn closing sends one end
  t = 700; r.observe([{ id: 'a', text: 'Which market first?', interim: '', done: false }]);
  run(700); assert.equal(sent.at(-1).text, 'Which market first?');
  r.observe([{ id: 'a', text: 'Which market first?', done: true }]);
  r.observe([{ id: 'a', text: 'Which market first?', done: true }]);
  assert.deepEqual(sent.filter((f) => f.end), [{ turn: 'a', text: 'Which market first?', end: true }]);
  // a turn that closes before its first frame went out sends nothing at all
  t = 2000; r.observe([{ id: 'b', text: '', interim: 'Short', done: false }]);
  r.observe([{ id: 'b', text: 'Short.', done: true }]);
  run(3000); assert.ok(!sent.some((f) => f.turn === 'b'));
  // reset (the call went down): pending words are dropped
  t = 4000; r.observe([{ id: 'c', text: '', interim: 'gone', done: false }]); r.reset(); run(5000);
  assert.ok(!sent.some((f) => f.turn === 'c'));
});
// ---------- v1.2 integration fixes (docs/reviews/codex-v1.2-integration.md) ----------
const { ObserverCaptions } = await import('../app/src/lib/voice/relay-logic.ts');
const logicMod = await import('../app/src/lib/voice/logic.ts');

test('observer captions: a reply a steer pre-empted is withdrawn, in either order, and never comes back', () => {
  const o = new ObserverCaptions();
  const say = (seq, resp, text, item = `it_${seq}`) => ({ tag: 'SAY', src: 'voice', seq, text, data: { item_id: item, response_id: resp, text } });
  // PREEMPT first, then the obsolete reply's final transcript: nothing is shown
  assert.deepEqual(o.event({ tag: 'PREEMPT', src: 'voice', seq: 1, data: { response_id: 'r1', why: 'steer' } }), []);
  assert.deepEqual(o.event(say(2, 'r1', 'Three ways to see this one.')), []);
  assert.deepEqual(o.event(say(3, 'r1', 'Three ways to see this one.', 'it_again')), [], 'later transcripts of that response too');
  // SAY first (it beat the PREEMPT over the wire): withdrawn when the PREEMPT lands
  assert.deepEqual(o.event(say(4, 'r2', 'An answer nobody heard.')), [{ op: 'set', id: 'it_4', who: 'voice', text: 'An answer nobody heard.' }]);
  assert.deepEqual(o.event({ tag: 'PREEMPT', src: 'voice', seq: 5, data: { response_id: 'r2' } }), [{ op: 'remove', id: 'it_4' }]);
  // the replacement reply and the human are captioned; the audio-cleared PREEMPT names no response and does nothing
  assert.deepEqual(o.event(say(6, 'r3', 'The deadline is Friday.')), [{ op: 'set', id: 'it_6', who: 'voice', text: 'The deadline is Friday.' }]);
  assert.deepEqual(o.event({ tag: 'PREEMPT', src: 'voice', seq: 7, data: { audio: true } }), []);
  assert.deepEqual(o.event({ tag: 'STT', src: 'human', seq: 8, data: { item_id: 'h1', text: 'Okay.' } }), [{ op: 'set', id: 'h1', who: 'human', text: 'Okay.' }]);
});

test('observer captions: an aloud line shows when its clip starts playing, with its speaker; cut marks it, dropped withdraws it', () => {
  const o = new ObserverCaptions();
  const id = (url) => ObserverCaptions.clipId(url);
  const clip = (seq, url, status, extra = {}) => ({ tag: 'CLIP', src: 'director', seq, text: status, data: { url, status, ...extra } });
  // VOICE alone is not playback
  assert.deepEqual(o.event({ tag: 'VOICE', src: 'director', seq: 1, text: 'One correction.', data: { url: '/audio/a.mp3' } }), []);
  assert.deepEqual(o.event(clip(2, '/audio/a.mp3', 'started', { text: 'One correction.' })), [{ op: 'set', id: id('/audio/a.mp3'), who: 'director', text: 'One correction.' }]);
  assert.ok(id('/audio/a.mp3').startsWith('say-'), 'shown with the aloud tag');
  assert.deepEqual(o.event(clip(3, '/audio/a.mp3', 'cut', { heard_ms: 900 })), [{ op: 'cut', id: id('/audio/a.mp3') }]);
  assert.deepEqual(o.event(clip(4, '/audio/a.mp3', 'played')), [], 'one fate');
  // a roster agent speaking: its own identity
  assert.deepEqual(o.event({ ...clip(5, '/audio/b.mp3', 'started', { text: 'From the skeptic.' }), src: 'skeptic' }), [{ op: 'set', id: id('/audio/b.mp3'), who: 'skeptic', text: 'From the skeptic.' }]);
  assert.deepEqual(o.event(clip(6, '/audio/b.mp3', 'played')), []);
  // started then dropped (under 0.3 s heard): withdrawn
  o.event(clip(7, '/audio/c.mp3', 'started', { text: 'Barely.' }));
  assert.deepEqual(o.event(clip(8, '/audio/c.mp3', 'dropped')), [{ op: 'remove', id: id('/audio/c.mp3') }]);
  // a fate that overtook its start: the late start shows nothing
  o.event(clip(9, '/audio/d.mp3', 'dropped'));
  assert.deepEqual(o.event(clip(10, '/audio/d.mp3', 'started', { text: 'Too late.' })), []);
  assert.deepEqual(o.event(clip(11, '/audio/e.mp3', 'cut')), [], 'a cut with no start shown changes nothing');
});

test('observer captions: corrections apply even to replayed events and in a tab that took control; new lines only when live', () => {
  const o = new ObserverCaptions();
  const url = '/audio/h.mp3'; const id = ObserverCaptions.clipId(url);
  // shown while watching
  assert.deepEqual(o.event({ tag: 'CLIP', src: 'director', seq: 1, data: { url, status: 'started', text: 'Heads up.' } }), [{ op: 'set', id, who: 'director', text: 'Heads up.' }]);
  assert.deepEqual(o.event({ tag: 'SAY', src: 'voice', seq: 2, data: { item_id: 'it_x', response_id: 'rx', text: 'Early words.' } }), [{ op: 'set', id: 'it_x', who: 'voice', text: 'Early words.' }]);
  // then this tab takes control (or the events come back in a replay after an SSE outage): not live
  assert.deepEqual(o.event({ tag: 'CLIP', src: 'director', seq: 3, data: { url, status: 'cut', heard_ms: 500 } }, false), [{ op: 'cut', id }], 'the outgoing tab\'s late cut still marks it');
  assert.deepEqual(o.event({ tag: 'PREEMPT', src: 'voice', seq: 4, data: { response_id: 'rx' } }, false), [{ op: 'remove', id: 'it_x' }]);
  // nothing new is shown when not live, but what it teaches still holds once live again
  assert.deepEqual(o.event({ tag: 'CLIP', src: 'director', seq: 5, data: { url: '/audio/i.mp3', status: 'started', text: 'Old.' } }, false), []);
  assert.deepEqual(o.event({ tag: 'PREEMPT', src: 'voice', seq: 6, data: { response_id: 'ry' } }, false), []);
  assert.deepEqual(o.event({ tag: 'SAY', src: 'voice', seq: 7, data: { item_id: 'it_y', response_id: 'ry', text: 'Never heard.' } }), []);
});

test('director clips held at teardown or handover: the playing one is cut (or dropped if its audio never started), queued ones dropped', () => {
  const { clipFates } = logicMod;
  assert.deepEqual(clipFates({ url: '/audio/p.mp3', started: true, at: 1000 }, [{ url: '/audio/q.mp3' }], 2400), [
    { url: '/audio/p.mp3', status: 'cut', heard_ms: 1400 }, { url: '/audio/q.mp3', status: 'dropped', heard_ms: 0 }]);
  assert.deepEqual(clipFates({ url: '/audio/p.mp3', started: false, at: 1000 }, [], 2400), [{ url: '/audio/p.mp3', status: 'dropped', heard_ms: 0 }]);
  assert.deepEqual(clipFates(null, [], 0), []);
});

// ---------- v1.2 voice (contract "v1.2 voice") ----------
const { ResponseTrack, preemptable, absorbedBy, heldBack, holdMs, PREEMPT_MS, HOLD_MAX_MS } = await import('../app/src/lib/voice/logic.ts');

test('active response: a cancel only ever names a live response, once; a pending create is cancelled when it exists (dogfood #2)', () => {
  const r = new ResponseTrack();
  assert.equal(r.cancel(), null, 'nothing active, nothing pending: no cancel at all');
  r.requested('rc_1');
  assert.equal(r.busy, true);
  assert.equal(r.cancel(900), null, 'pending: the cancel waits for the response to exist');
  assert.deepEqual(r.created('resp_1', 1000), { type: 'response.cancel', response_id: 'resp_1' }, 'sent the moment it exists');
  assert.equal(r.cancel(), null, 'never twice');
  r.done('resp_1');
  assert.equal(r.active, null); assert.equal(r.cancel(), null, 'never after response.done');
  // the server's own auto-response (no create of ours), then a late done for an older id changes nothing
  assert.equal(r.created('resp_2', 2000), null);
  r.done('resp_old'); assert.equal(r.active.id, 'resp_2');
  assert.deepEqual(r.cancel(), { type: 'response.cancel', response_id: 'resp_2' });
  r.done('resp_2');
  // a refused create: nothing pending, no cancel queued for the next response
  r.requested('rc_2'); r.cancel(2900);
  assert.equal(r.failed('rc_other'), false); assert.equal(r.failed('rc_2'), true); assert.equal(r.busy, false);
  assert.equal(r.created('resp_3', 3000), null, 'the old cancel does not hit an unrelated response');
  r.done('resp_3');
  r.requested('rc_3'); r.cancel(10_000);
  assert.equal(r.created('resp_4', 10_000 + 5000), null, 'a stale cancel never hits a response that came much later');
  // a hold or steer that lands between our create and response.created applies once the response exists
  r.done('resp_4');
  assert.equal(r.defer('hold', 20_000), false, 'nothing pending: nothing to defer');
  r.requested('rc_4'); assert.equal(r.defer('hold', 20_000), true);
  r.created('resp_5', 20_300); assert.equal(r.takeDeferred(20_300), 'hold'); assert.equal(r.takeDeferred(20_300), null, 'once');
  r.requested('rc_5'); r.defer('steer', 30_000); r.created('resp_6', 33_000); assert.equal(r.takeDeferred(33_000), null, 'stale');
});

test('pre-emption: only a reply nobody heard (no audio, no tool call, young) is replaced', () => {
  const r = new ResponseTrack();
  r.created('resp_1', 1000);
  assert.equal(preemptable(r.active, 1500), true);
  assert.equal(preemptable(r.active, 1000 + PREEMPT_MS + 1), false, 'too old: something is wrong, leave it');
  r.output('audio'); assert.equal(preemptable(r.active, 1500), false, 'the human is hearing it');
  r.created('resp_2', 2000); r.output('tool'); assert.equal(preemptable(r.active, 2100), false, 'a tool call is never thrown away');
  r.created('resp_3', 3000); r.cancel(); assert.equal(preemptable(r.active, 3100), false, 'already cancelled');
  assert.equal(preemptable(null, 0), false);
});

test('absorb and hold: a response answers the steer requests acked before it; a hold keeps the host back, at most 5 s', () => {
  const q = [
    { session: 'v', kind: 'now', reason: 'steer', at: 100 }, // a steer acked while the human talked
    { session: 'v', kind: 'nudge', at: 120 },
    { session: 'v', kind: 'now', reason: 'preempt', at: 130 },
    { session: 'v', kind: 'now', at: 140 }, // the human pressed Done: never absorbed
    { session: 'v', kind: 'tool', at: 150 },
    { session: 'v', kind: 'now', reason: 'steer', at: 300 }, // acked after the response started: it still speaks
    { session: 'w', kind: 'now', reason: 'steer', at: 100 }, // another voice
  ];
  assert.deepEqual(q.filter((r) => !absorbedBy(r, 'v', 200)).map((r) => `${r.session}:${r.kind}:${r.reason || ''}:${r.at}`), ['v:now::140', 'v:tool::150', 'v:now:steer:300', 'w:now:steer:100']);
  assert.equal(heldBack('reply', true, true), true);
  assert.equal(heldBack('now', true, true), true);
  assert.equal(heldBack('tool', true, true), false, 'a tool continuation finishes');
  assert.equal(heldBack('goodbye', true, true), false);
  assert.equal(heldBack('grant', false, true), false, 'only the host is held');
  assert.equal(heldBack('reply', true, false), false);
  assert.equal(holdMs(undefined), 3000); assert.equal(holdMs(60000), HOLD_MAX_MS); assert.equal(holdMs(10), 500);
});

test('choices guard: their ask or being stuck opens it, a trailing fragment never does, else two turns or a stated goal', async () => {
  const { choicesAllowed } = await import('../server/actions.mjs');
  const now = Date.now();
  const at = (text, onTopic) => choicesAllowed({ turns: { onTopic, last: text ? { text, at: now - 1000 } : null } }, now).why;
  assert.equal(at(null, 0), 'listen');
  assert.equal(at('So in my head this is feedback where I self-assess, well,', 1), 'mid-thought');
  assert.equal(at('and then the other thing is that', 3), 'mid-thought');
  assert.equal(at('My scope grew this half.', 1), 'listen');
  assert.equal(at('My scope grew this half.', 2), 'heard');
  assert.equal(at('I want to pick the moment with the most leverage.', 1), 'goal');
  assert.equal(at('Can you show me a few options?', 0), 'asked');
  assert.equal(at("I'm stuck.", 0), 'asked');
  assert.equal(at('Give me three ways of framing it', 0), 'asked');
  assert.equal(choicesAllowed({ turns: { onTopic: 0, last: { text: 'options please', at: now - 200_000 } } }, now).why, 'listen', 'an old ask does not count');
  assert.equal(choicesAllowed({ turns: { onTopic: 0, askUsed: now - 1000, last: { text: 'options please', at: now - 1000 } } }, now).why, 'listen', 'an ask already answered with a card does not open the next topic');
  assert.equal(choicesAllowed({ config: { transcription: { enabled: false } }, turns: { onTopic: 0, last: null } }, now).ok, true, 'transcription off: the server cannot judge, the persona rule guards');
});

test('record: a pre-empted reply is left out; the director aloud is marked, cut off, or left out when it never played', async () => {
  const { createRecord } = await import('../server/record.mjs');
  const names = { nic: 'Nic', fermi: 'Fermi', claude: 'Claude' };
  const r = createRecord({ nameOf: (id) => names[id] || id, kindOf: (id) => ({ nic: 'human', fermi: 'voice' })[id] || 'agent' });
  let seq = 0; const T0 = Date.parse('2026-12-07T13:00:00Z');
  const ev = (s, src, tag, text, data) => r.add({ seq: ++seq, ts: new Date(T0 + s * 1000).toISOString(), src, tag, text, data });
  ev(0, 'nic', 'STT', 'Where do we start?', { item_id: 'i1', text: 'Where do we start?' });
  ev(1, 'fermi', 'RT', 'response.created', { response_id: 'r1' });
  ev(1.2, 'fermi', 'PREEMPT', 'redone', { response_id: 'r1', why: 'steer' });
  ev(1.3, 'fermi', 'SAY', 'Here are three ways to frame the whole thing', { item_id: 'o1', response_id: 'r1', text: 'Here are three ways to frame the whole thing' });
  ev(2, 'fermi', 'RT', 'response.created', { response_id: 'r2' });
  ev(3, 'fermi', 'SAY', 'Start with Q3, it is due Friday.', { item_id: 'o2', response_id: 'r2', text: 'Start with Q3, it is due Friday.' });
  ev(10, 'claude', 'VOICE', 'Small correction: the deadline moved to Monday.', { url: '/audio/say-1.mp3' });
  ev(12, 'claude', 'CLIP', 'cut off after 1.5 s', { url: '/audio/say-1.mp3', status: 'cut' });
  ev(13, 'claude', 'CLIP', 'not played', { url: '/audio/say-2.mp3', status: 'dropped' }); // the fate can come first
  ev(14, 'claude', 'VOICE', 'This one never played.', { url: '/audio/say-2.mp3' });
  ev(15, 'claude', 'VOICE', 'Played in full.', { url: '/audio/say-3.mp3' });
  ev(16, 'claude', 'CLIP', 'played', { url: '/audio/say-3.mp3', status: 'played' });
  const text = r.list().map(r.line).join('\n');
  assert.doesNotMatch(text, /three ways/);
  assert.match(text, /Fermi: Start with Q3, it is due Friday\./);
  assert.match(text, /Claude \(aloud\): Small correction: the deadline moved to Monday\. \(cut off\)/);
  assert.doesNotMatch(text, /never played/);
  assert.match(text, /Claude \(aloud\): Played in full\.$/m);
  ev(17, 'claude', 'CLIP', 'picked up again', { url: '/audio/say-1.mp3', status: 'started', resumed: true }); // a noise had cut it (B93)
  assert.doesNotMatch(r.list().map(r.line).join('\n'), /cut off/, 'no longer marked');
});

test('v1.3 integration: a remote agent is never a named (local) agent; a remote antigravity run gets a private state folder', async () => {
  const { isNamed } = await import('../server/named-agents.mjs');
  assert.equal(isNamed({ id: 'gemini', kind: 'agent', runtime: 'antigravity' }), true);
  assert.equal(isNamed({ id: 'scout', kind: 'agent', remote: { runtime: 'antigravity', status: 'active' } }), false, 'remote agents run on their own machine');
  assert.equal(isNamed({ id: 'claude', kind: 'agent', mode: 'director' }), false);
  const { runOnce } = await import('../server/runtimes.mjs');
  let seen = null;
  const fake = { id: 'fakemem', memory: true, bin: () => process.execPath, args: ({ state }) => { seen = state; return ['-e', 'console.log(JSON.stringify({ type: "violation" }))']; },
    parse: (m) => (m.type === 'violation' ? [{ kind: 'error', text: 'read-only violation: wrote a file', kill: true }] : []) };
  const r = await runOnce(fake, { prompt: 'x', cwd: os.tmpdir(), timeoutMs: 10_000 }).done;
  assert.ok(seen && seen.includes('fermi-agent-fakemem-'), 'a state folder was given');
  assert.equal(fs.existsSync(seen), false, 'and removed after the run');
  assert.equal(r.ok, false); assert.match(r.text, /read-only violation/);
});

test('v1.3 integration: runOnce runs the engine preflight first (remote Hermes never reaches Grok) and pins its model', async () => {
  const { runOnce } = await import('../server/runtimes.mjs');
  let spawned = false;
  const refuse = { id: 'fakepre', bin: () => process.execPath, preflight: async () => { throw new Error('Hermes is set to Grok / xAI'); },
    args: () => { spawned = true; return ['-e', '']; }, parse: () => [] };
  const r = await runOnce(refuse, { prompt: 'x', cwd: os.tmpdir(), timeoutMs: 5000 }).done;
  assert.equal(r.ok, false); assert.match(r.text, /Grok/); assert.equal(spawned, false, 'never spawned');
  let seenModel = null;
  const pin = { id: 'fakepin', bin: () => process.execPath, preflight: async () => ({ model: 'pinned-model' }),
    args: ({ model }) => { seenModel = model; return ['-e', 'console.log(JSON.stringify({ t: "r" }))']; }, parse: (m) => (m.t === 'r' ? [{ kind: 'result', text: 'fine', ok: true }] : []) };
  const ok = await runOnce(pin, { prompt: 'x', cwd: os.tmpdir(), timeoutMs: 5000 }).done;
  assert.equal(ok.ok, true); assert.equal(seenModel, 'pinned-model');
});

// ---------- v1.4 floor: the 13:39 deck room replayed on the app's clip queue (app/src/lib/voice/logic.ts) ----------
const { coalesceClip, takeClip, STALE_CLIP_MS, gateOf, QUIET_GATE } = await import('../app/src/lib/voice/logic.ts');
test('explicit replacement keeps only the latest line; the gate follows the stick and quiet mode', () => {
  // three Gizmo lines arrive at :04, :07 and :14 while the voice talks until :23 (the deck room played all three, 30 s)
  const T = (s) => Date.UTC(2026, 11, 8, 12, 39, s);
  const line = (s, n) => ({ id: `c${n}`, url: `/audio/say-${n}.mp3`, text: `line ${n}`, who: 'gizmo', at: T(s) });
  let q = []; const dropped = [];
  for (const [s, n] of [[4, 1], [7, 2], [14, 3]]) { const r = coalesceClip(q, line(s, n), true); q = r.queue; if (r.replaced) dropped.push(...[].concat(r.replaced).map((c) => c.id)); }
  assert.deepEqual(q.map((c) => c.id), ['c3'], 'one waiting line per agent: the newest');
  assert.deepEqual(dropped, ['c1', 'c2'], 'the older lines are reported dropped (replaced)');
  const took = takeClip(q, T(23));
  assert.equal(took.clip?.id, 'c3'); assert.deepEqual(took.stale, []);
  // another speaker's line is not coalesced with Gizmo's
  assert.equal(coalesceClip([line(4, 1)], { ...line(5, 9), who: 'director' }).queue.length, 2);
  // a lone line that waited past the limit is not played
  const old = takeClip([line(4, 1)], T(4) + STALE_CLIP_MS + 1);
  assert.equal(old.clip, null); assert.deepEqual(old.stale.map((c) => c.id), ['c1']);
  // the gate: a holder or a request blocks the voice; quiet blocks it unless a permit runs
  const f = (o) => ({ holder: null, requests: [], quiet: false, ...o });
  assert.equal(gateOf(f({ holder: 'gizmo' }), 0, 1), 'gizmo');
  assert.equal(gateOf(f({ requests: ['director'] }), 0, 1), 'director');
  assert.equal(gateOf(f({ quiet: true }), 0, 1), QUIET_GATE);
  assert.equal(gateOf(f({ quiet: true }), 10, 5), null, 'named or a delivery asked for: it may answer');
  assert.equal(gateOf(f({ quiet: true, holder: 'gizmo' }), 10, 5), 'gizmo', 'a permit never beats the stick');
  assert.equal(gateOf(f({}), 0, 1), null);
});

// ---------- v1.5 links open inside Conn (app/src/lib/link-rules.ts: pure, imported as TypeScript) ----------
const LR = await import('../app/src/lib/link-rules.ts');

test('link rules: which links open in Conn on a plain click, which ask, which are browser-only', () => {
  const base = 'http://127.0.0.1:4520/'; const origins = ['http://127.0.0.1:4520', 'https://mac.tail1234.ts.net'];
  const k = (u) => LR.kindIn(u, base, origins);
  assert.equal(k('/artifacts/memo.md'), 'artifact');
  assert.equal(k('https://mac.tail1234.ts.net/artifacts/board.excalidraw'), 'artifact');
  assert.equal(LR.artifactIn('/artifacts/q1%20plan.md', base, origins), 'q1 plan.md');
  assert.equal(k('http://localhost:5173/'), 'local');
  assert.equal(k('http://127.0.0.1:9000/x'), 'local');
  assert.equal(k('http://[::1]:3000/'), 'local');
  assert.equal(k('https://other.tail1234.ts.net/'), 'tailnet');
  assert.equal(k('http://127.0.0.1:4520/api/status'), 'local');
  assert.equal(k('https://example.com/a'), 'external');
  assert.equal(k('mailto:a@b.c'), 'other');
  assert.equal(k('javascript:alert(1)'), 'other');
  assert.ok(LR.knownUnframable('https://docs.google.com/document/d/1'));
  assert.ok(LR.knownUnframable('https://x.com/a/status/1'));
  assert.ok(!LR.knownUnframable('https://example.com/'));
  assert.ok(!LR.knownUnframable('https://notgoogle.com/'));
  assert.ok(LR.STAGE_MARK.test('stage') && LR.STAGE_MARK.test('Conn') && !LR.STAGE_MARK.test('a stage'));
});

test('link rules: a typed address in the stage address bar', () => {
  assert.equal(LR.normalizeTyped('localhost:4807'), 'http://localhost:4807/');
  assert.equal(LR.normalizeTyped('127.0.0.1:3000/app#x'), 'http://127.0.0.1:3000/app#x');
  assert.equal(LR.normalizeTyped('example.com/docs'), 'https://example.com/docs');
  assert.equal(LR.normalizeTyped('  https://a.b/c  '), 'https://a.b/c');
  assert.equal(LR.normalizeTyped('http://localhost'), 'http://localhost/');
  assert.equal(LR.normalizeTyped('not an address'), null);
  assert.equal(LR.normalizeTyped('word'), null);
  assert.equal(LR.normalizeTyped('ftp://x.y/'), null);
  assert.equal(LR.normalizeTyped(''), null);
});

// ---------- v1.5 crew orbs: live states from real events (app/src/lib/crew.ts) ----------
const crewMod = await import('../app/src/lib/crew.ts');

test('v1.5 crew states: each orb wears what the agent is really doing', () => {
  const { crewStates, parseStep, stepState } = crewMod;
  const now = Date.parse('2026-12-08T12:00:30Z');
  const iso = (s) => new Date(now - s * 1000).toISOString();
  const members = [{ id: 'director', director: true }, { id: 'gemini' }, { id: 'gizmo' }, { id: 'hermes' }, { id: 'scout', remote: true }, { id: 'quiet' }];
  const events = [
    { seq: 1, ts: iso(40), src: 'director', tag: 'JOB+', text: 'j1', data: { job: 'j1', agent: 'gemini', runtime: 'antigravity' } },
    { seq: 2, ts: iso(2), src: 'tool', tag: 'READ', text: 'j1 read_file: gizmo-ads-smb/context/decisions.md', data: { job: 'j1', tool: 'read_file' } },
    { seq: 3, ts: iso(30), src: 'voice', tag: 'JOB+', text: 'j2', data: { job: 'j2', agent: 'gizmo', runtime: 'claude-code' } },
    { seq: 4, ts: iso(1), src: 'tool', tag: 'READ', text: 'j2 Edit: design/scenes/project-status/02-answer.tsx', data: { job: 'j2', tool: 'Edit' } },
    { seq: 5, ts: iso(20), src: 'hermes', tag: 'ASK', text: 'Hermes to Nic, on brief.md "x": which market?', data: { to: 'human' } },
  ];
  const tasks = [{ id: 't6', from: 'human', to: 'gizmo', ask: 'slide 06, the Stripe line', status: 'working', created: iso(41), context: { artifact: 'deck.url' } }];
  const s = crewStates({ members, events, tasks, agents: [{ id: 'scout', name: 'Scout', runtime: 'codex', scope: [], status: 'active', connected: false }], speakingId: 'director', talking: true, stageTab: 'deck.url', artifacts: [], now });
  assert.equal(s.get('director').state, 'speaking', 'its clip is playing (v1.4 floor)');
  assert.equal(s.get('gemini').state, 'reading'); assert.equal(s.get('gemini').note, 'Reading decisions.md');
  assert.equal(s.get('gizmo').state, 'writing'); assert.equal(s.get('gizmo').note, 'Writing 02-answer.tsx');
  assert.equal(s.get('gizmo').onStage, true, 'its open task names the artifact on the stage: a thread');
  assert.equal(s.get('gemini').onStage, false);
  assert.equal(s.get('gizmo').task.id, 't6');
  assert.equal(s.get('hermes').state, 'waiting', 'an ask to the human: needs you'); assert.match(s.get('hermes').note, /which market/);
  assert.equal(s.get('scout').state, 'offline', 'a remote agent not connected');
  assert.equal(s.get('quiet').state, 'idle', 'no room-wide listening: an unaddressed agent stays idle while someone talks (9 Dec)');
  // a TASK to an agent that has not started: taking a task; then delivered for 4 s; then idle
  const t2 = [{ id: 't7', from: 'voice', to: 'quiet', ask: 'check the count', status: 'queued', created: iso(1) }];
  assert.equal(crewStates({ members, events: [], tasks: t2, now }).get('quiet').state, 'handoff');
  const d = [{ id: 't7', from: 'voice', to: 'quiet', ask: 'check the count', status: 'delivered', created: iso(30), updated: iso(2) }];
  assert.equal(crewStates({ members, events: [], tasks: d, now }).get('quiet').state, 'delivered');
  assert.equal(crewStates({ members, events: [], tasks: d, now: now + 5000 }).get('quiet').state, 'idle');
  assert.equal(crewStates({ members, events: [], tasks: d, now: now + 5000 }).get('quiet').last.id, 't7');
  // the human answering clears "needs you"; a stale step no longer counts; a refused or failed task needs you
  const answered = [...events, { seq: 9, ts: iso(5), src: 'human', tag: 'STT', text: 'Europe' }];
  assert.notEqual(crewStates({ members, events: answered, tasks: [], now }).get('hermes').state, 'waiting');
  assert.equal(crewStates({ members, events, tasks: [], now: now + 30_000 }).get('gemini').state, 'thinking', 'its job is still open, no fresh step');
  const f = [{ id: 't8', from: 'human', to: 'quiet', ask: 'x', status: 'failed', note: 'engine signed out', created: iso(9), updated: iso(3) }];
  assert.equal(crewStates({ members, events: [], tasks: f, now }).get('quiet').state, 'waiting');
  // a remote agent: paused, lease lost, working with a step
  const ra = (x) => [{ id: 'scout', name: 'Scout', runtime: 'codex', scope: [], status: 'active', connected: true, ...x }];
  assert.equal(crewStates({ members, events: [], tasks: [], agents: ra({ status: 'paused' }), now }).get('scout').note, 'Paused');
  const lostEv = [{ seq: 1, ts: iso(3), src: 'scout', tag: 'AGENT', text: 'lease lost', data: { agent: 'scout', event: 'lease_lost' } }];
  assert.equal(crewStates({ members, events: lostEv, tasks: [], agents: ra({}), now }).get('scout').state, 'offline');
  assert.equal(crewStates({ members, events: [], tasks: [], agents: ra({ working: { task: 't9', ask: 'web', step: 'WebSearch: gizmo ads' } }), now }).get('scout').state, 'reading');
  // the director's own status line
  assert.equal(crewStates({ members, events: [], tasks: [], director: { state: 'writing', note: 'Q9' }, now }).get('director').state, 'writing');
  assert.deepEqual(parseStep('j1 read_file: a/b.md'), { tool: 'read_file', target: 'a/b.md' });
  assert.equal(stepState('Grep', '/x/y').note, 'Searching y');
  assert.equal(stepState('write_file', 'deck/02.tsx').state, 'writing');
});

test('v1.5 crew orbit slots: up to ten, never top or bottom centre', () => {
  const { orbitSlots } = crewMod;
  assert.deepEqual(orbitSlots(3), [-150, -30, 30]);
  assert.equal(orbitSlots(20).length, 10);
  for (const a of orbitSlots(10)) assert.ok(a !== -90 && a !== 90);
});

// ---------- v1.5 branding (server/brand.mjs, CON-3) ----------
const brand = await import('../server/brand.mjs');

test('v1.5 avatars: img:<file> only names a file in assets/, never a path; logos are the shipped marks', () => {
  const { avatarOk } = brand;
  for (const ok of ['initial', 'orb', 'glyph:G', 'glyph:Ab', 'logo:hermes', 'logo:gemini', 'img:sam.jpg', 'img:gizmo-1a2b3c4d.svg', 'img:Logo_2.PNG']) assert.ok(avatarOk(ok), ok);
  for (const bad of ['img:../x.svg', 'img:/etc/x.png', 'img:a/b.png', 'img:.hidden.png', 'img:x.exe', 'img:x.svg?y', 'img:https://e.com/a.png', 'img:..png', 'logo:acme', 'glyph:abc', '', 'img:%2e%2e.png', 'img:x\\y.png']) assert.ok(!avatarOk(bad), bad);
});

test('v1.5 brand lookup: built-in marks first, then a logo in the room repos with its colour, Brandfetch only with a key', async () => {
  const { builtinBrand, findLocalLogo, svgColor, lookupBrand, cacheImage, normalizeAvatar, brandfetch } = brand;
  assert.equal(builtinBrand('Hermes').avatar, 'logo:hermes'); assert.equal(builtinBrand('Gemini').color, '#4E82EE');
  assert.equal(builtinBrand('Gemini (critic)').avatar, 'logo:gemini'); assert.equal(builtinBrand('hermes-ops', 'x').avatar, 'logo:hermes');
  assert.equal(builtinBrand('Scout'), null);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fl-brand-'));
  const repo = path.join(tmp, 'acme-app'); fs.mkdirSync(path.join(repo, 'design', 'deep', 'shots'), { recursive: true }); fs.mkdirSync(path.join(repo, 'node_modules', 'acme'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'design', 'logo.svg'), '<svg><path fill="#FF3366" d="M0 0"/><path fill="#ffffff" d="M1 1"/><path fill="#FF3366" d="M2 2"/></svg>');
  fs.writeFileSync(path.join(repo, 'design', 'deep', 'shots', 'acme-logo.png'), 'png');
  fs.writeFileSync(path.join(repo, 'node_modules', 'acme', 'logo.svg'), '<svg/>');
  assert.equal(findLocalLogo([repo], 'Acme'), path.join(repo, 'design', 'logo.svg'), 'the shortest path wins; node_modules skipped');
  assert.equal(findLocalLogo([path.join(tmp)], 'Zeta'), null);
  assert.equal(svgColor('<svg fill="#000"><path fill="#FCB316"/></svg>'), '#FCB316');
  assert.equal(svgColor('<svg><path fill="#777777"/></svg>'), null);
  const files = new Map();
  const ctx = { config: { search_roots: [repo] }, store: { write: async (k, v) => { files.set(k, Buffer.from(v)); } } };
  const found = await lookupBrand(ctx, { name: 'Acme', id: 'acme' }, { key: '' });
  assert.match(found.avatar, /^img:acme-[0-9a-f]{8}\.svg$/); assert.equal(found.color, '#FF3366'); assert.match(found.source, /^local: /);
  assert.ok(files.has(`assets/${found.avatar.slice(4)}`), 'copied into the room assets/');
  // no key: Brandfetch is never called
  let called = 0;
  const fake = async (u) => { called++; return new Response('{}', { status: 404 }); };
  assert.equal(await lookupBrand({ ...ctx, config: {} }, { name: 'Zeta' }, { key: '', fetchImpl: fake }), null); assert.equal(called, 0);
  assert.equal(await brandfetch('Zeta', '', fake), null);
  // with a key: the icon is fetched once and cached, the accent colour kept
  const bf = async (u) => {
    called++;
    if (String(u).startsWith('https://api.brandfetch.io/v2/brands/zeta.com')) return Response.json({ logos: [{ type: 'logo', formats: [{ format: 'png', src: 'https://cdn.test/logo.png' }] }, { type: 'icon', formats: [{ format: 'svg', src: 'https://cdn.test/icon.svg' }] }], colors: [{ type: 'accent', hex: '#123456' }] });
    if (String(u) === 'https://cdn.test/icon.svg') return new Response('<svg><circle r="1"/></svg>', { headers: { 'content-type': 'image/svg+xml' } });
    return new Response('no', { status: 404 });
  };
  const web = await lookupBrand({ ...ctx, config: {} }, { name: 'Zeta' }, { key: 'k', fetchImpl: bf });
  assert.match(web.avatar, /^img:zeta-[0-9a-f]{8}\.svg$/); assert.equal(web.color, '#123456'); assert.equal(web.source, 'brandfetch');
  assert.equal(await lookupBrand({ ...ctx, config: {} }, { name: 'Zeta' }, { key: 'k', fetchImpl: bf, web: false }), null, 'web: false never leaves the machine');
  // URLs: https only, image types only, no script in an SVG, 512 KB at most
  await assert.rejects(cacheImage(ctx, 'http://cdn.test/a.png', 'x', bf), /https/);
  await assert.rejects(cacheImage(ctx, 'https://cdn.test/a.html', 'x', async () => new Response('<html>', { headers: { 'content-type': 'text/html' } })), /not an SVG, PNG/);
  await assert.rejects(cacheImage(ctx, 'https://cdn.test/e.svg', 'x', async () => new Response('<svg onload="alert(1)"/>', { headers: { 'content-type': 'image/svg+xml' } })), /script/);
  await assert.rejects(cacheImage(ctx, 'https://cdn.test/big.png', 'x', async () => new Response(Buffer.alloc(600 * 1024), { headers: { 'content-type': 'image/png' } })), /512 KB/);
  assert.match(await normalizeAvatar(ctx, 'img:https://cdn.test/icon.svg', 'Delos', bf), /^img:delos-[0-9a-f]{8}\.svg$/);
  assert.equal(await normalizeAvatar(ctx, 'img:nic.jpg', 'Nic'), 'img:nic.jpg');
  assert.equal(await normalizeAvatar(ctx, undefined, 'x'), undefined);
  await assert.rejects(normalizeAvatar(ctx, 'img:../../etc/passwd', 'x'), /avatar must be/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------- review v1.5 fixes: floor deadlines (#5), the host gate on join (#4), failed jobs on the orbs (#11) ----------
const floorMod = await import('../server/floor.mjs');

test('review v1.5 #5: a pending request wakes the floor at its deadlines, with no other event', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setImmediate', 'Date'], now: Date.UTC(2026, 11, 8, 14, 0, 0) });
  const { requestFloor, onHumanSpeech, voiceGated, closeFloor, HUMAN_TALK_MS, REQUEST_STALE_MS } = floorMod;
  const events = [];
  const mk = () => ({
    config: { participants: [{ id: 'human', kind: 'human', name: 'Nic' }, { id: 'voice', kind: 'voice', role: 'host', name: 'Conn' }, { id: 'gizmo', kind: 'agent', name: 'Gizmo', voice: 'x' }] },
    state: { counters: {} }, directorId: null, live: () => true,
    bus: { emit: (src, tag, text, o) => events.push({ src, tag, text, kind: o?.data?.kind }), push: () => {} },
  });
  // a speech_started that never got its stop: the request waits, then the floor wakes when the speech is no longer believed
  const ctx = mk();
  onHumanSpeech(ctx, true);
  requestFloor(ctx, 'gizmo', { why: 'slide 06' });
  assert.equal(ctx.floor ?? null, null, 'the human is talking: queued');
  assert.ok(voiceGated(ctx));
  t.mock.timers.tick(HUMAN_TALK_MS + 5);
  assert.equal(ctx.floor?.to, 'gizmo', 'granted at the speech-staleness deadline, with no new event');
  closeFloor(ctx);
  // a request that can never be granted (the room is not live) expires at 30 s and stops gating the host
  const c2 = mk(); c2.live = () => false;
  requestFloor(c2, 'gizmo', { why: 'x' });
  assert.ok(voiceGated(c2), 'a waiting request gates the host');
  t.mock.timers.tick(REQUEST_STALE_MS + 5);
  assert.equal(c2.floorRequests.length, 0, 'dropped at its expiry deadline');
  assert.ok(!voiceGated(c2), 'the host is no longer gated');
  assert.ok(events.some((e) => e.kind === 'withdrawn' && /waited too long/.test(e.text)));
  // closing the room clears every floor timer: nothing fires after
  const c3 = mk(); c3.live = () => false;
  requestFloor(c3, 'gizmo', {});
  closeFloor(c3);
  t.mock.timers.tick(REQUEST_STALE_MS + 5);
  assert.equal(c3.floorRequests.length, 1, 'no wakeup after close');
});

const { hostJoinPlan } = await import('../app/src/lib/voice/logic.ts');
test('review v1.5 #4: a host opening takes its gate from the floor as last heard, never a stale one', () => {
  const f = (o) => ({ holder: null, requests: [], quiet: false, ...o });
  // this tab gave control away while quiet, saw quiet lifted as an observer, then rejoined: open, and it greets
  assert.deepEqual(hostJoinPlan(f({ quiet: false }), 0, 10), { gate: null, greet: true });
  // a first join onto a quiet room (the snapshot arrived before the tab joined): gated, no greeting
  assert.deepEqual(hostJoinPlan(f({ quiet: true }), 0, 10), { gate: QUIET_GATE, greet: false });
  // an agent holds the stick, or asked for it: gated on that agent
  assert.deepEqual(hostJoinPlan(f({ holder: 'gizmo' }), 0, 10), { gate: 'gizmo', greet: false });
  assert.deepEqual(hostJoinPlan(f({ requests: ['director'] }), 0, 10), { gate: 'director', greet: false });
  // quiet with a permit still running: it may answer
  assert.equal(hostJoinPlan(f({ quiet: true }), 20, 10).gate, null);
  // the scheduler forgets its gate on reset, and syncFloor sets it from the plan (source check: the scheduler needs a browser)
  const src = fs.readFileSync(new URL('../app/src/lib/voice/scheduler.ts', import.meta.url), 'utf8');
  const reset = src.slice(src.indexOf('export function reset('), src.indexOf('/** Ask for a response'));
  assert.match(reset, /heldBy = null/, 'reset clears the held gate');
  assert.match(src, /export function syncFloor\(gate: string \| null\)/);
  const idx = fs.readFileSync(new URL('../app/src/lib/voice/index.ts', import.meta.url), 'utf8');
  const open = idx.slice(idx.indexOf('function onEvent(s: VoiceSession'), idx.indexOf('case "fermi.settled"'));
  assert.ok(open.indexOf('scheduler.syncFloor(join.gate)') > -1 && open.indexOf('scheduler.syncFloor(join.gate)') < open.indexOf('scheduler.onEvent(s, ev)'), 'reconciled before the scheduler pumps');
  assert.match(open, /if \(!renewed && join\?\.greet\)/, 'a gated host does not greet');
});

test('review v1.5 #11: a failed or cancelled job leaves the orb, never stuck thinking', () => {
  const { crewStates } = crewMod;
  const now = Date.parse('2026-12-08T12:00:30Z');
  const iso = (s) => new Date(now - s * 1000).toISOString();
  const members = [{ id: 'gemini' }, { id: 'gizmo' }, { id: 'hermes' }];
  const start = (job, agent, s) => ({ seq: 1, ts: iso(s), src: 'voice', tag: 'JOB+', text: job, data: { job, agent } });
  const step = (job, s) => ({ seq: 2, ts: iso(s), src: 'tool', tag: 'READ', text: `${job} Edit: deck/02.tsx`, data: { job, tool: 'Edit' } });
  const events = [
    start('j1', 'gemini', 40), step('j1', 3), { seq: 3, ts: iso(2), src: 'gemini', tag: 'JOB!', text: 'j1 failed in 38s: engine signed out', data: { job: 'j1', agent: 'gemini', status: 'failed' } },
    start('j2', 'gizmo', 40), step('j2', 3), { seq: 4, ts: iso(2), src: 'gizmo', tag: 'JOB!', text: 'j2 cancelled in 38s', data: { job: 'j2', agent: 'gizmo', status: 'cancelled' } },
    start('j3', 'hermes', 40),
  ];
  const s = crewStates({ members, events, tasks: [], now });
  assert.equal(s.get('gemini').state, 'waiting', 'a failure needs the human'); assert.match(s.get('gemini').note, /j1 failed/);
  assert.equal(s.get('gizmo').state, 'idle', 'a cancel goes back to idle: no running step, no thinking');
  assert.equal(s.get('hermes').state, 'thinking', 'a job still open is still thinking');
  // the human answering clears the failure; later, still not thinking
  const later = [...events, { seq: 9, ts: iso(1), src: 'human', tag: 'STT', text: 'ok' }];
  assert.equal(crewStates({ members, events: later, tasks: [], now: now + 60_000 }).get('gemini').state, 'idle');
});

// ---------- 9 Dec Alpha room: a calmer host (patience, bounded context, room vocabulary, the late gate) ----------
test('host patience: low is default (800 ms, B46), medium and high answer at once, patience_ms overrides', async () => {
  const { patienceOf, PATIENCE_MS } = await import('../server/realtime.mjs');
  assert.equal(PATIENCE_MS.low, 800);
  assert.equal(patienceOf({}), 800, 'low is the default eagerness (B46)');
  assert.equal(patienceOf({ eagerness: 'low' }), 800);
  assert.equal(patienceOf({ eagerness: 'medium' }), 0);
  assert.equal(patienceOf({ eagerness: 'high' }), 0);
  assert.equal(patienceOf({ eagerness: 'high', patience_ms: 400 }), 400);
  assert.equal(patienceOf({ patience_ms: 0 }), 0, 'zero turns it off');
  assert.equal(patienceOf({ patience_ms: 99999 }), 3000, 'capped');
});

test('bounded conversation: retention-ratio truncation with a post-instructions budget', async () => {
  const { truncationOf } = await import('../server/realtime.mjs');
  assert.deepEqual(truncationOf({}), { type: 'retention_ratio', retention_ratio: 0.8, token_limits: { post_instructions: 8000 } });
  assert.equal(truncationOf({ context_tokens: 12000 }).token_limits.post_instructions, 12000);
  assert.equal(truncationOf({ context_tokens: 10 }).token_limits.post_instructions, 2000, 'never below a floor');
});

test('room terms: proper nouns from the title and brief reach the recognizer, sentence openers and common words do not', async () => {
  const { roomTerms } = await import('../server/realtime.mjs');
  const brief = 'Nic is designing the new Acme Community app. The design lives on the Marver canvas.\n- Eliot wants 10 products; the Marver board has 42 screens.\nToday is the new design. Yanel narrows it.';
  const t = roomTerms('Acme Academy: new design build', brief);
  assert.ok(t.includes('Marver'), 'seen twice mid-sentence');
  assert.ok(t.includes('Acme Academy') && t.includes('Acme'), 'title terms count');
  assert.ok(!t.includes('Today') && !t.includes('The'), 'common words and openers stay out');
  assert.ok(!t.includes('Yanel'), 'a single mention is not enough');
});

test('owesAnswer: a turn that ended after the last reply, with the human silent, still needs an answer', async () => {
  const { owesAnswer } = await import('../app/src/lib/voice/logic.ts');
  assert.equal(owesAnswer(2000, 1000, false), true, 'the 9 Dec stall: named while quiet, gate opened after the turn ended');
  assert.equal(owesAnswer(2000, 3000, false), false, 'already answered');
  assert.equal(owesAnswer(2000, 1000, true), false, 'they are talking again');
  assert.equal(owesAnswer(0, 0, false), false, 'no turn yet');
});

// ---- 9 Dec Alpha room UI fixes (track B)
const { cleanChatText } = await import('../app/src/lib/text.ts');
const { readable, contrast } = await import('../app/src/lib/contrast.ts');
const { mdTitle, urlLabel } = await import('../server/artifacts.mjs');
test('chat text: no repeat of the author name, no raw task id', () => {
  assert.equal(cleanChatText('Alpha here: heard you, Nic.', 'Alpha'), 'Heard you, Nic.');
  assert.equal(cleanChatText('Alpha: heard the board request', 'Alpha'), 'Heard the board request');
  assert.equal(cleanChatText('**t5** private ask test', 'Claude'), 'private ask test');
  assert.equal(cleanChatText('Alphabet soup', 'Alpha'), 'Alphabet soup');
  assert.equal(cleanChatText('Alpha', 'Alpha'), 'Alpha');
});
test('readable(): participant colours as text clear 4.5:1 on both themes, good ones unchanged', () => {
  for (const c of ['#0000ef', '#D97757', '#4E82EE', '#ffd400', '#5655D0']) {
    assert.ok(contrast(readable(c, true), '#111113') >= 4.5, c);
    assert.ok(contrast(readable(c, false), '#ffffff') >= 4.5, c);
  }
  assert.equal(readable('#D97757', true), '#D97757');
  assert.equal(readable('var(--director)', true), 'var(--director)');
});
test('tab names: a doc by its first heading, a URL by its last path or hash segment', () => {
  assert.equal(mdTitle('# Nic asked **Neon** to look\n\nbody'), 'Nic asked Neon to look');
  assert.equal(mdTitle('```\n# not this\n```\n## This one'), 'This one');
  assert.equal(mdTitle('no heading'), null);
  assert.equal(urlLabel('http://localhost:4805/#/b/new-design'), 'New design');
  assert.equal(urlLabel('https://example.com/'), 'example.com');
});

// ---------- split view on the stage: the app's optimistic rules match the server's (app/src/lib/split.ts) ----------
const { splitAfterFocus, splitWith, splitPanes } = await import('../app/src/lib/split.ts');

test('split view: focus keeps the split, focusing the right-hand artifact swaps, a beside never equals the tab', () => {
  const s = { tab: 'memo.md', highlight: 'Options', beside: 'board.excalidraw' };
  assert.deepEqual(splitAfterFocus(s, 'notes.md'), { tab: 'notes.md', highlight: null, beside: 'board.excalidraw' });
  assert.deepEqual(splitAfterFocus(s, 'board.excalidraw'), { tab: 'board.excalidraw', highlight: null, beside: 'memo.md' });
  assert.deepEqual(splitAfterFocus({ tab: 'memo.md', beside: null }, 'memo.md'), { tab: 'memo.md', highlight: null, beside: null });
  assert.equal(splitWith(s, null).beside, null);
  assert.equal(splitWith(s, 'notes.md').beside, 'notes.md');
  assert.equal(splitWith(s, 'memo.md').beside, null);
  assert.deepEqual(splitWith({ tab: null, beside: null }, 'notes.md'), { tab: 'notes.md', beside: null });
});

test('split view: the panes drawn, a gone or duplicate beside is no split, a missing tab falls back', () => {
  const ids = ['memo.md', 'board.excalidraw', 'notes.md'];
  assert.deepEqual(splitPanes({ tab: 'memo.md', beside: 'notes.md' }, ids), { left: 'memo.md', right: 'notes.md' });
  assert.deepEqual(splitPanes({ tab: 'memo.md', beside: 'gone.md' }, ids), { left: 'memo.md', right: null });
  assert.deepEqual(splitPanes({ tab: 'memo.md', beside: 'memo.md' }, ids), { left: 'memo.md', right: null });
  assert.deepEqual(splitPanes({ tab: 'gone.md', beside: 'notes.md' }, ids, 'board.excalidraw'), { left: 'board.excalidraw', right: 'notes.md' });
  assert.deepEqual(splitPanes({ tab: null, beside: null }, []), { left: null, right: null });
});

// ---------- B17: an agent's answer that replaces its progress card toasts (app/src/lib/notify-logic.ts) ----------
const { answerArrived, previewOf } = await import('../app/src/lib/notify-logic.ts');

test('B17: an answer that replaces a job or task card in place counts as new; progress and plain edits do not', () => {
  assert.equal(answerArrived(undefined, { id: 'c1', text: 'hi' }), true, 'a message never seen');
  // a named agent's job card becomes its task answer (same id, the job field gone)
  assert.equal(answerArrived({ id: 'job-j5', job: 'j5', status: 'running', text: 'Working on: x' }, { id: 'job-j5', status: 'done', text: '**t17** x\n\nYes, I have web search.' }), true);
  // a remote agent's task card: running, then done or failed
  assert.equal(answerArrived({ id: 'task-t3', status: 'running', text: 'Working on: y' }, { id: 'task-t3', status: 'done', text: 'the answer' }), true);
  assert.equal(answerArrived({ id: 'task-t3', status: 'running', text: 'Working on: y' }, { id: 'task-t3', status: 'failed', text: '**t3** failed: offline' }), true);
  // still progress: a step added, the job's own "Done:" line
  assert.equal(answerArrived({ id: 'job-j5', job: 'j5', status: 'running', text: 'Working on: x' }, { id: 'job-j5', job: 'j5', status: 'running', text: 'Working on: x' }), false);
  assert.equal(answerArrived({ id: 'job-j5', job: 'j5', status: 'running', text: 'Working on: x' }, { id: 'job-j5', job: 'j5', status: 'done', text: 'Done: x' }), false);
  // an answer edited again (a later improvement) does not chime twice
  assert.equal(answerArrived({ id: 'task-t3', status: 'done', text: 'a' }, { id: 'task-t3', status: 'done', text: 'b' }), false);
  assert.equal(answerArrived({ id: 'task-t3', status: 'running' }, { id: 'task-t3', status: 'done', text: '  ' }), false, 'an empty answer is not one');
});

test('B17: the toast previews a task answer, not the ask it repeats', () => {
  assert.equal(previewOf('**t17** Nic just said: "can Neon tell me"\n\nYes, I have **web search**.'), 'Yes, I have web search.');
  assert.equal(previewOf('# Plain\n\nmessage'), 'Plain message');
  assert.equal(previewOf('x'.repeat(200)).length, 110);
});

// ---------- v1.13: named agents may use allowlisted MCP servers (exa), on antigravity only ----------
test('v1.13 agent MCP: config allowlist, adapter args, key from env or ~/.claude.json, never argv', async () => {
  const { agentMcpEnv, AGENT_MCP } = await import('../server/runtimes.mjs');
  const cfg = buildConfig('/tmp/x', {}).config;
  const neon = { id: 'neon', kind: 'agent', name: 'Neon', mode: 'job', runtime: 'antigravity', mcp: ['exa'] };
  assert.deepEqual(validate({ ...cfg, participants: [...cfg.participants, neon] }), []);
  assert.match(validate({ ...cfg, participants: [...cfg.participants, { ...neon, mcp: ['github'] }] }).join(), /"github" is not an allowed MCP server \(allowed: exa, fetch\)/);
  assert.match(validate({ ...cfg, participants: [...cfg.participants, { ...neon, runtime: 'hermes' }] }).join(), /runtime "hermes" cannot use allowlisted MCP servers/);
  assert.match(validate({ ...cfg, participants: [...cfg.participants, { ...neon, mcp: 'exa' }] }).join(), /mcp must be an array of strings/);
  assert.deepEqual(Object.keys(AGENT_MCP), ['exa', 'fetch']); // S18 B261: fetch, the room's own keyless server
  const a = ADAPTERS.antigravity.args({ prompt: 'p', cwd: '/c', state: '/st', mcp: ['exa', 'github'] });
  assert.deepEqual(a.filter((x, i) => a[i - 1] === '--mcp'), ['exa'], 'only allowlisted names reach the bridge');
  assert.ok(!ADAPTERS.antigravity.args({ prompt: 'p', cwd: '/c', state: '/st' }).includes('--mcp'));
  // the key: process env first, else the user's Claude Code config; never in argv; a missing key is reported, not thrown
  const d = tmpDir('mcpkey'); const conf = path.join(d, 'claude.json');
  fs.writeFileSync(conf, JSON.stringify({ mcpServers: { exa: { type: 'stdio', command: 'npx', args: ['-y', 'exa-mcp-server'], env: { EXA_API_KEY: 'from-file' } } } }));
  const saved = { c: process.env.CONN_LIVE_CLAUDE_CONFIG, k: process.env.EXA_API_KEY };
  try {
    process.env.CONN_LIVE_CLAUDE_CONFIG = conf; delete process.env.EXA_API_KEY;
    assert.deepEqual(agentMcpEnv(['exa']), { names: ['exa'], env: { CONN_LIVE_MCP_EXA_KEY: 'from-file' }, missing: [] });
    process.env.EXA_API_KEY = 'from-env';
    assert.equal(agentMcpEnv(['exa']).env.CONN_LIVE_MCP_EXA_KEY, 'from-env');
    delete process.env.EXA_API_KEY; fs.writeFileSync(conf, '{}');
    assert.deepEqual(agentMcpEnv(['exa']), { names: [], env: {}, missing: ['exa'] });
    assert.throws(() => agentMcpEnv(['github']), /not allowed for named agents/);
    // a stray key in the server's own env never reaches a job; only the one the job runner adds for the agent
    process.env.CONN_LIVE_MCP_EXA_KEY = 'stray';
    assert.equal(jobEnv().CONN_LIVE_MCP_EXA_KEY, undefined);
    assert.equal(jobEnv({ CONN_LIVE_MCP_EXA_KEY: 'k' }).CONN_LIVE_MCP_EXA_KEY, 'k');
  } finally {
    delete process.env.CONN_LIVE_MCP_EXA_KEY;
    if (saved.c === undefined) delete process.env.CONN_LIVE_CLAUDE_CONFIG; else process.env.CONN_LIVE_CLAUDE_CONFIG = saved.c;
    if (saved.k === undefined) delete process.env.EXA_API_KEY; else process.env.EXA_API_KEY = saved.k;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

test('v1.13 agent MCP: the agy bridge passes exa to ACP, allows only exa tool calls, keeps the key out of agy', async () => {
  const { spawn } = await import('node:child_process');
  const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const bridge = path.join(ROOT, 'server/engines/agy-acp.mjs');
  const d = fs.realpathSync(tmpDir('agymcp'));
  const run = (args, prompt, extra = {}) => new Promise((resolve) => {
    const c = spawn(process.execPath, [bridge, '--state', path.join(d, 'eng'), '--allow', d, ...args, '--', prompt], {
      env: { ...process.env, CONN_LIVE_AGY: path.join(ROOT, 'test/fixtures/fake-agy.mjs'), FAKE_AGY_MCP: path.join(d, 'mcp.json'), FAKE_AGY_ARGS: path.join(d, 'args.json'), ...extra } });
    let o = ''; c.stdout.on('data', (x) => { o += x; });
    c.on('close', (code) => resolve({ code, lines: o.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) }));
  });
  try {
    const key = { CONN_LIVE_MCP_EXA_KEY: 'test-key-123' };
    let r = await run(['--mcp', 'exa'], 'MCPCALL exa web_search_exa', key);
    assert.equal(r.code, 0);
    assert.equal(r.lines.at(-1).text, 'MCP ok: exa/web_search_exa');
    assert.ok(r.lines.some((l) => l.type === 'step' && l.tool === 'mcp:exa' && l.label === 'exa: web_search_exa'));
    assert.ok(!r.lines.some((l) => l.type === 'violation' || l.type === 'refused'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'mcp.json'), 'utf8')), [{ name: 'exa', command: 'npx', args: ['-y', 'exa-mcp-server'], env: [{ name: 'EXA_API_KEY', value: 'test-key-123' }] }]);
    const seen = JSON.parse(fs.readFileSync(path.join(d, 'args.json'), 'utf8'));
    assert.ok(!seen.env.includes('CONN_LIVE_MCP_EXA_KEY'), 'agy itself never sees the key'); assert.ok(!seen.argv.join(' ').includes('test-key-123'));
    const settings = JSON.parse(fs.readFileSync(path.join(d, 'eng', 'antigravity-cli', 'settings.json'), 'utf8'));
    assert.ok(settings.permissions.deny.includes('mcp(*)'), 'the engine-side backstop stays');
    // a tool of any other MCP server is still refused, even with exa on
    r = await run(['--mcp', 'exa'], 'MCPCALL github create_issue', key);
    assert.ok(r.lines.some((l) => l.type === 'refused' && l.tool === 'call_mcp_tool'));
    assert.match(r.lines.at(-1).text, /Answer without the refused tools/);
    // without the opt-in, exa is refused too, and no server is offered
    r = await run([], 'MCPCALL exa web_search_exa', key);
    assert.ok(r.lines.some((l) => l.type === 'refused'));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, 'mcp.json'), 'utf8')), []);
    // opted in without a key: runs without it, says so
    r = await run(['--mcp', 'exa'], 'MCPCALL exa web_search_exa');
    assert.ok(r.lines.some((l) => l.type === 'note' && /no key/.test(l.text)));
    assert.ok(r.lines.some((l) => l.type === 'refused'));
    // a name outside the allowlist ends the job before agy starts
    r = await run(['--mcp', 'github'], 'hi', key);
    assert.equal(r.code, 2); assert.match(r.lines[0].text, /"github" is not allowed/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

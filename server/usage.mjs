// The usage ledger (contract v1.11): every token the room spent, one record per call or turn, in <session>/usage.jsonl.
// Harvested from what the room already writes (events.jsonl, jobs/<id>.jsonl, audio/) and from the transcripts of the
// live coding-agent sessions attached to it (~/.claude/projects, ~/.codex/sessions), plus what remote agents report
// (usage.report -> USAGE events). Idempotent: every record has a stable id; a harvest merges by id, so re-running
// never counts anything twice, and a record that grew (a turn still streaming) is replaced, never added again.
//
// Record: { id, ts, run, agent, component, provider, model, item, input_uncached, input_cached, cache_write, output,
//           audio_in, audio_out, seconds?, cost_usd, cost_basis, tools, errors, retries?, ms?, status?, sub?, estimated?, source }
//   component: host | thin | keeper | captions | tts | job | session | report
//   input_uncached + input_cached + cache_write = all input tokens; output includes reasoning; audio_* are parts of them
//   cost_basis: "api" (an API key pays) or "api-equivalent on subscription" (a flat plan pays; shown at list price)
//   billing (B52): "paid" (real money, an API key) or "plan" (included in a subscription CLI plan: claude-code, codex,
//     antigravity), from cost_basis; work (B52): "meeting" (the room's own work) or "build" (product work done outside
//     the meeting during the call, e.g. the director's builder subagents fixing backlog items in worktrees). See workFor.
//
// Runs: one room session folder holds several calls. A run starts when a tab takes control (CONNECT "controlling tab")
// and ends at END (or now / the last event while it is open). Transcript turns count only inside a run (plus a minute).
import './legacy-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { costOfTokens, ttsCost, ttsProvider } from './prices.mjs';

export const COMPONENTS = ['host', 'thin', 'keeper', 'captions', 'tts', 'job', 'session', 'report'];
export const SUBSCRIPTION = 'api-equivalent on subscription';
export const PLAN_RUNTIMES = ['claude-code', 'codex', 'antigravity']; // subscription CLIs: their tokens are plan-included
// config usage.billing values: "api" | "subscription" (also "paid" | "plan" and the long basis name)
const basisOf = (v) => (v === 'subscription' || v === 'plan' || v === SUBSCRIPTION ? SUBSCRIPTION : v === 'api' || v === 'paid' ? 'api' : null);
const GRACE_MS = 60_000; // transcript turns this long after END still belong to the run (the last reply in flight)
// S23 B313: the meters that flush as the call ends (the last captions meter, a reply's usage) land a few ms after END
const METER_GRACE_MS = 5_000;
const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const ms = (ts) => (typeof ts === 'number' ? ts : Date.parse(ts));
const iso = (t) => new Date(t).toISOString();
const round6 = (x) => Math.round(x * 1e6) / 1e6;

// ---------------------------------------------------------------- inputs

function readJsonl(file) {
  let txt; try { txt = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const l of txt.split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch { /* a torn last line */ } }
  return out;
}
const readJson = (file, dflt) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return dflt; } };
const participants = (config) => (Array.isArray(config?.participants) ? config.participants : []);
const memberOf = (config, id) => participants(config).find((p) => p.id === id);
const hostOf = (config) => participants(config).find((p) => p.kind === 'voice' && (p.role === 'host' || !p.role)) || participants(config).find((p) => p.kind === 'voice');
const directorOf = (config) => participants(config).find((p) => p.mode === 'director' || p.role === 'director')?.id || 'director';

/** The calls in this folder: [{ n, start, end, open }] (ms). */
export function runsOf(events, { live = false, now = Date.now() } = {}) {
  const runs = []; let cur = null;
  for (const e of events) {
    const t = ms(e.ts); if (!Number.isFinite(t)) continue;
    if (!cur && ((e.tag === 'CONNECT' && /^controlling tab/.test(e.text || '')) || e.tag === 'STT')) cur = { start: t };
    else if (cur && e.tag === 'END') { cur.end = t; runs.push(cur); cur = null; }
  }
  if (cur) { cur.open = true; cur.end = live ? now : ms(events.at(-1)?.ts) || now; runs.push(cur); }
  return runs.map((r, i) => ({ n: i + 1, ...r }));
}
// S23 review: exact membership first, then the grace of the latest call begun by t (so a meter after END is never
// charged to an earlier call once the next one has begun: grace is capped at the next call's start)
const runAt = (runs, t, grace = 0) => {
  let last = null;
  for (const r of runs) { if (r.start > t) break; last = r; }
  return last && t <= last.end + grace ? last.n : null;
};

/** The agenda over time: [{ t, item }] where item is the id that is "now" from t on (null: none). */
export function itemsOf(events) {
  const marks = []; const names = {};
  for (const e of events) {
    if (e.tag !== 'AGENDA' || !Array.isArray(e.data?.items)) continue;
    for (const it of e.data.items) names[it.id] = it.text || it.q || '';
    const now = e.data.items.find((it) => it.status === 'now' || it.status === 'live');
    marks.push({ t: ms(e.ts), item: now ? now.id : null });
  }
  return { marks, names };
}
const itemAt = (marks, t) => { let cur = null; for (const m of marks) { if (m.t > t) break; cur = m.item; } return cur; };

// ---------------------------------------------------------------- records from the room's own events

const base = (o) => ({ input_uncached: 0, input_cached: 0, cache_write: 0, output: 0, audio_in: 0, audio_out: 0, tools: {}, errors: [], ...o });
const addTool = (tools, name) => { if (name) tools[name] = (tools[name] || 0) + 1; };

function fromEvents(events, config) {
  const recs = []; const host = hostOf(config);
  const tr = config?.transcription || {};
  for (const e of events) {
    const d = e.data || {}; const ts = e.ts;
    if (e.tag === 'RT' && d.usage && d.response_id !== undefined) { // a realtime reply (response.done)
      const u = d.usage; const inD = u.input_token_details || {}; const outD = u.output_token_details || {};
      const cached = n(inD.cached_tokens); const model = d.model || memberOf(config, e.src)?.model || host?.model || 'gpt-realtime'; // B213: the model recorded with the reply
      const r = base({ id: `rt:${d.response_id || e.seq}`, ts, agent: e.src, component: 'host', provider: /^gemini/i.test(model) ? 'google' : 'openai', model, // B213
        input_uncached: Math.max(0, n(u.input_tokens) - cached), input_cached: cached, output: n(u.output_tokens),
        audio_in: Math.max(0, n(inD.audio_tokens) - n(inD.cached_tokens_details?.audio_tokens)), audio_out: n(outD.audio_tokens),
        cost_basis: 'api', source: `events.jsonl#${e.seq} RT response.done`, status: d.status });
      r.cost_usd = typeof d.cost_usd === 'number' ? round6(d.cost_usd) : costOfTokens(model, r);
      recs.push(r);
    } else if (e.tag === 'RT' && d.captions && (d.seconds || d.tokens)) { // the live captions meter
      recs.push(base({ id: `cap:${e.seq}`, ts, agent: 'system', component: 'captions', provider: 'openai', model: d.model || tr.captions_model || 'gpt-live-transcribe',
        input_uncached: n(d.tokens), seconds: n(d.seconds), cost_usd: round6(n(d.cost_usd)), cost_basis: 'api', source: `events.jsonl#${e.seq} RT captions` }));
    } else if (e.tag === 'RT' && d.tts) { // a line rendered to speech (contract v1.11)
      const model = d.model || 'gpt-4o-mini-tts'; // B226: ElevenLabs bills characters (chars), the others tokens
      recs.push(base({ id: `tts:${e.seq}`, ts, agent: e.src, component: 'tts', provider: d.provider || ttsProvider(model), model,
        input_uncached: ttsProvider(model) === 'elevenlabs' ? 0 : n(d.input_tokens), ...(d.chars != null ? { chars: n(d.chars) } : {}), seconds: n(d.seconds), cost_usd: round6(n(d.cost_usd)), cost_basis: 'api', source: `events.jsonl#${e.seq} RT tts` }));
    } else if ((e.tag === 'STT' || (e.tag === 'RT' && d.stt)) && d.usage && typeof d.cost_usd === 'number') { // the host session's input transcription
      // (S23 review: RT stt is a billed turn with no transcript: Gemini hybrid ears with transcription off, or a turn
      // transcribed as nothing or stray; usage only, never its words)
      const u = d.usage;
      recs.push(base({ id: `stt:${d.item_id || e.seq}`, ts, agent: 'system', component: 'captions', provider: 'openai', model: d.model || tr.model || 'gpt-transcribe',
        input_uncached: n(u.input_tokens), output: n(u.output_tokens), seconds: u.type === 'duration' ? n(u.seconds) : 0,
        cost_usd: round6(d.cost_usd), cost_basis: 'api', source: `events.jsonl#${e.seq} STT transcription` }));
    } else if (e.tag === 'THIN' && (d.usage || typeof d.cost_usd === 'number')) { // the thin host's decision
      const u = d.usage || {}; const cached = n(u.cached);
      const model = String(d.brain || config?.host?.thin_brain || '').replace(/^openai\d*:/, '');
      recs.push(base({ id: `thin:${e.seq}`, ts, agent: host?.id || 'voice', component: 'thin', provider: 'openai', model,
        input_uncached: Math.max(0, n(u.input) - cached), input_cached: cached, output: n(u.output), ms: n(d.ms) || undefined,
        errors: d.error ? [String(d.error).slice(0, 160)] : [], cost_usd: round6(n(d.cost_usd)), cost_basis: 'api',
        source: `events.jsonl#${e.seq} THIN ${d.mode || ''}`.trim() }));
    } else if (e.tag === 'KEEP' && (d.usage || typeof d.cost_usd === 'number')) { // the agenda keeper's decision (v1.15)
      const u = d.usage || {}; const cached = n(u.cached);
      recs.push(base({ id: `keep:${e.seq}`, ts, agent: 'system', component: 'keeper', provider: 'openai', model: String(d.model || config?.meeting?.agenda_model || 'gpt-6-luna'),
        input_uncached: Math.max(0, n(u.input) - cached), input_cached: cached, output: n(u.output), ms: n(d.ms) || undefined,
        errors: d.error ? [String(d.error).slice(0, 160)] : [], cost_usd: round6(n(d.cost_usd)), cost_basis: 'api', source: `events.jsonl#${e.seq} KEEP` }));
    } else if (e.tag === 'VISION' && d.usage && !d.failed) { // an attached image read by a model
      const u = d.usage; const cached = n(u.input_tokens_details?.cached_tokens); const write = n(u.input_tokens_details?.cache_write_tokens);
      const model = config?.attachments?.model || 'gpt-6-luna';
      const r = base({ id: `vision:${e.seq}`, ts, agent: 'system', component: 'job', provider: 'openai', model,
        input_uncached: Math.max(0, n(u.input_tokens) - cached - write), input_cached: cached, cache_write: write, output: n(u.output_tokens),
        cost_basis: 'api', source: `events.jsonl#${e.seq} VISION ${d.name || ''}`.trim() });
      r.cost_usd = costOfTokens(model, r); recs.push(r);
    } else if (e.tag === 'USAGE' && d.report) { // a remote agent's own report (usage.report)
      const rp = d.report;
      const r = base({ id: `report:${e.seq}`, ts, agent: e.src, component: 'report', provider: rp.provider || 'unknown', model: rp.model || 'unknown',
        item: rp.item ?? undefined, input_uncached: n(rp.input), input_cached: n(rp.cached_input), cache_write: n(rp.cache_write), output: n(rp.output),
        tools: rp.tools && typeof rp.tools === 'object' ? { ...rp.tools } : {}, errors: Array.isArray(rp.errors) ? rp.errors.map((x) => String(x).slice(0, 200)) : [],
        cost_basis: rp.cost_basis || 'api', source: `events.jsonl#${e.seq} usage.report${rp.note ? `: ${String(rp.note).slice(0, 120)}` : ''}` });
      r.cost_usd = typeof rp.cost_usd === 'number' ? round6(rp.cost_usd) : costOfTokens(r.model, r);
      recs.push(r);
    }
  }
  return recs;
}

// ---------------------------------------------------------------- jobs (jobs/<id>.jsonl, the engine's raw stream)

/** One job stream -> its usage records (one per model), tools and errors. Exported for tests. */
export function parseJobStream(lines, { runtime = '', model: hinted = '' } = {}) {
  const tools = {}; const errors = []; let retries = 0; let model = hinted; let result = null; const msgs = new Map(); const seenTool = new Set();
  let usage = null; let gem = null;
  for (const m of lines) {
    if (m.type === 'system' && m.subtype === 'init' && m.model) model = m.model;
    else if (m.type === 'init' && m.model) model = m.model; // antigravity
    else if (m.type === 'system' && m.subtype === 'api_error') retries += 1;
    else if (m.type === 'assistant' && m.message) {
      const id = m.message.id || `${msgs.size}`;
      if (m.message.usage) msgs.set(id, { usage: m.message.usage, model: m.message.model });
      for (const c of m.message.content || []) if (c.type === 'tool_use' && !seenTool.has(c.id)) { seenTool.add(c.id); addTool(tools, c.name); }
    } else if (m.type === 'user' && m.message) {
      for (const c of Array.isArray(m.message.content) ? m.message.content : []) if (c.type === 'tool_result' && c.is_error) errors.push(`tool error: ${String(typeof c.content === 'string' ? c.content : JSON.stringify(c.content)).slice(0, 140)}`);
    } else if (m.type === 'result') {
      result = m;
      if (m.usage && 'input' in m.usage) gem = m.usage; // antigravity: { input, output, thinking, cached }
      if (m.tokens) gem = { input: m.tokens.input, output: m.tokens.output, cached: m.tokens.cache_read }; // hermes, grok
      if (m.is_error || m.subtype && m.subtype !== 'success' || m.ok === false) errors.push(`result: ${String(m.result || m.text || m.subtype || m.stop || 'failed').slice(0, 140)}`);
    } else if (m.type === 'step' && m.tool) addTool(tools, m.tool); // antigravity
    else if ((m.type === 'item.started') && m.item) { // codex exec --json
      const it = m.item; const t = it.type || it.item_type;
      if (t === 'command_execution') addTool(tools, 'shell'); else if (t === 'web_search') addTool(tools, 'web_search'); else if (t === 'mcp_tool_call') addTool(tools, `mcp__${it.server}__${it.tool}`);
    } else if (m.type === 'turn.completed' && m.usage) usage = { ...(usage || {}), codex: [...(usage?.codex || []), m.usage] };
    else if (m.type === 'turn.failed' || m.type === 'error') errors.push(`error: ${String(m.error?.message || m.message || 'failed').slice(0, 140)}`);
  }
  const out = [];
  if (result?.modelUsage && Object.keys(result.modelUsage).length) { // claude-code: per model, with Claude Code's own list cost
    for (const [mdl, u] of Object.entries(result.modelUsage)) {
      out.push({ model: mdl, input_uncached: n(u.inputTokens), input_cached: n(u.cacheReadInputTokens), cache_write: n(u.cacheCreationInputTokens),
        cache_write_1h: n(u.cacheCreationEphemeral1hInputTokens), output: n(u.outputTokens), cost_usd: typeof u.costUSD === 'number' ? round6(u.costUSD) : null });
    }
  } else if (result?.usage && 'cache_read_input_tokens' in result.usage) {
    const u = result.usage;
    out.push({ model, input_uncached: n(u.input_tokens), input_cached: n(u.cache_read_input_tokens), cache_write: n(u.cache_creation_input_tokens),
      cache_write_1h: n(u.cache_creation?.ephemeral_1h_input_tokens), output: n(u.output_tokens), cost_usd: typeof result.total_cost_usd === 'number' ? round6(result.total_cost_usd) : null });
  } else if (gem) { // input excludes the cached part (cached can exceed it); output includes thinking
    out.push({ model, input_uncached: n(gem.input), input_cached: n(gem.cached), cache_write: 0, output: n(gem.output), cost_usd: null });
  } else if (usage?.codex) { // input_tokens include the cached ones
    const s = usage.codex.reduce((a, u) => ({ i: a.i + n(u.input_tokens), c: a.c + n(u.cached_input_tokens), o: a.o + n(u.output_tokens) }), { i: 0, c: 0, o: 0 });
    out.push({ model, input_uncached: Math.max(0, s.i - s.c), input_cached: s.c, cache_write: 0, output: s.o, cost_usd: null });
  } else if (msgs.size) { // claude-code with no result line (killed): the assistant turns, the last usage of each message
    const by = {};
    for (const { usage: u, model: mdl } of msgs.values()) {
      const k = mdl || model; const a = (by[k] ||= { model: k, input_uncached: 0, input_cached: 0, cache_write: 0, cache_write_1h: 0, output: 0, cost_usd: null });
      a.input_uncached += n(u.input_tokens); a.input_cached += n(u.cache_read_input_tokens); a.cache_write += n(u.cache_creation_input_tokens);
      a.cache_write_1h += n(u.cache_creation?.ephemeral_1h_input_tokens); a.output += n(u.output_tokens);
    }
    out.push(...Object.values(by));
  }
  return { usages: out, tools, errors, retries, model, ms: n(result?.duration_ms) || undefined, runtime };
}

function fromJobs(dir, events, config, { live }) {
  const recs = []; const starts = {}; const ends = {};
  for (const e of events) {
    if (e.tag === 'JOB+' && e.data?.job) starts[e.data.job] = e;
    if ((e.tag === 'JOB=' || e.tag === 'JOB!') && e.data?.job) ends[e.data.job] = e;
  }
  const billing = config?.usage?.billing || {};
  for (const [id, s] of Object.entries(starts)) {
    const end = ends[id];
    if (!end && live) continue; // still running: counted when it ends (the next harvest)
    const runtime = s.data.runtime || end?.data?.runtime || '';
    if (runtime === 'media') continue; // image reading: VISION carries its usage
    const agent = s.data.agent || end?.data?.agent || 'director';
    const p = memberOf(config, agent);
    const parsed = parseJobStream(readJsonl(path.join(dir, 'jobs', `${id}.jsonl`)), { runtime, model: p?.model || config?.brain?.model || '' });
    let usages = parsed.usages;
    if (!usages.length && end?.data?.usage) { const u = end.data.usage; usages = [{ model: parsed.model, input_uncached: n(u.input), input_cached: n(u.cached), cache_write: 0, output: n(u.output), cost_usd: null }]; }
    if (!usages.length) usages = [{ model: parsed.model, input_uncached: 0, input_cached: 0, cache_write: 0, output: 0, cost_usd: null }];
    const provider = /^claude|opus|sonnet|haiku|fable/.test(usages[0].model) ? 'anthropic' : /gemini/.test(usages[0].model) ? 'google' : runtime === 'codex' ? 'openai' : runtime || 'unknown';
    const basis = basisOf(billing[agent]) || basisOf(billing[runtime]) || (PLAN_RUNTIMES.includes(runtime) ? SUBSCRIPTION : 'api');
    const errors = [...parsed.errors];
    if (end?.tag === 'JOB!' && !errors.some((x) => x.startsWith('result'))) errors.push(`failed: ${String(end.data?.result || end.text || '').slice(0, 140)}`);
    usages.forEach((u, i) => {
      const r = base({ id: `job:${id}${i ? `:${u.model}` : ''}`, ts: s.ts, agent, component: 'job', provider, model: u.model || 'unknown',
        input_uncached: u.input_uncached, input_cached: u.input_cached, cache_write: u.cache_write, output: u.output,
        tools: i ? {} : parsed.tools, errors: i ? [] : errors, retries: i ? 0 : parsed.retries, ms: end ? (n(end.span?.end) - n(end.span?.start)) || undefined : undefined,
        status: end ? end.data?.status || (end.tag === 'JOB=' ? 'done' : 'failed') : 'unfinished', cost_basis: basis, source: `jobs/${id}.jsonl (${runtime})` });
      r.cost_usd = u.cost_usd ?? costOfTokens(r.model, { ...r, cache_write_1h: u.cache_write_1h });
      recs.push(r);
    });
  }
  return recs;
}

// ---------------------------------------------------------------- speech: estimated from audio/ when no tts events exist

function ttsFromAudio(dir, events, config) {
  const audio = path.join(dir, 'audio'); let files; try { files = fs.readdirSync(audio).filter((f) => /\.mp3$/.test(f)); } catch { return []; }
  const byUrl = {}; for (const e of events) if (e.tag === 'VOICE' && e.data?.url) byUrl[path.basename(e.data.url)] = e;
  const groups = new Map(); // identical bytes = one render (a clone is a copy, never billed again)
  for (const f of files) {
    let st; let buf; try { st = fs.statSync(path.join(audio, f)); buf = fs.readFileSync(path.join(audio, f)); } catch { continue; }
    const key = `${buf.length}:${buf.subarray(0, 4096).toString('base64')}:${buf.subarray(-4096).toString('base64')}`;
    const g = groups.get(key) || { files: [], bytes: buf.length, mtime: st.mtimeMs }; g.files.push(f); g.mtime = Math.min(g.mtime, st.mtimeMs); groups.set(key, g);
  }
  const recs = [];
  for (const g of groups.values()) {
    const ev = g.files.map((f) => byUrl[f]).find(Boolean);
    const seconds = (g.bytes * 8) / 128000; // every provider's clip is 128 kbps mp3 (OpenAI measured; ElevenLabs and Gemini asked for, B226)
    const text = String(ev?.text || ''); const model = memberOf(config, ev?.src)?.tts_model || 'gpt-4o-mini-tts';
    // B226: the VOICE text has no audio tags, so an ElevenLabs line is priced a little under what was billed
    const c = ttsCost(model, { chars: text.length, seconds, at: ev?.ts || g.mtime });
    recs.push(base({ id: `tts-file:${g.files.sort()[0]}`, ts: ev?.ts || iso(g.mtime), agent: ev?.src || 'system', component: 'tts', provider: ttsProvider(model), model,
      input_uncached: c.input_tokens || 0, ...(c.chars != null ? { chars: c.chars } : {}), seconds: Math.round(seconds * 10) / 10, cost_usd: round6(c.usd),
      cost_basis: 'api', estimated: true, source: `audio/${g.files.sort()[0]}${g.files.length > 1 ? ` (+${g.files.length - 1} copies)` : ''}` }));
  }
  return recs;
}

// ---------------------------------------------------------------- live coding-agent sessions (transcripts on this machine)

const mentions = (input, dir) => { const s = typeof input === 'string' ? input : JSON.stringify(input || ''); return s.includes('conn-live') || s.includes('fermi-live') || (dir && s.includes(dir)); };
// who a conn-live command acted as: --as <id> / CONN_LIVE_AS=<id>, else '' (the director's own commands carry none)
const asOf = (input) => { const s = typeof input === 'string' ? input : JSON.stringify(input || ''); return (s.match(/--as[ =]+([A-Za-z0-9_-]+)/) || s.match(/(?:CONN|FERMI)_LIVE_AS=([A-Za-z0-9_-]+)/) || [])[1] || ''; };
const vote = (votes, id) => { votes[id] = (votes[id] || 0) + 1; };
const winner = (votes, ids, director) => {
  const tally = {};
  for (const [id, v] of Object.entries(votes || {})) { const w = id && ids.has(id) ? id : director; tally[w] = (tally[w] || 0) + v; }
  return Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0] || director;
};

function listJsonl(root, sinceMs, depth = 3) {
  const out = [];
  const walk = (d, k) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (k > 0) walk(p, k - 1); } else if (e.name.endsWith('.jsonl')) { try { const st = fs.statSync(p); if (st.mtimeMs >= sinceMs) out.push({ file: p, size: st.size }); } catch { /* gone */ } }
    }
  };
  walk(root, depth);
  return out;
}

// the complete lines of a file from a byte offset that pass keep(line) -> { lines, end } (end: just past the last newline;
// a torn last line is left for the next read)
async function linesFrom(file, offset, keep = () => true) {
  const lines = []; let end = offset; let rest = Buffer.alloc(0);
  for await (const chunk of fs.createReadStream(file, { start: offset })) {
    let buf = rest.length ? Buffer.concat([rest, chunk]) : chunk; let i;
    let from = 0;
    while ((i = buf.indexOf(10, from)) !== -1) {
      const line = buf.toString('utf8', from, i);
      if (keep(line)) lines.push(line);
      end += i - from + 1; from = i + 1;
    }
    rest = buf.subarray(from);
  }
  return { lines, end };
}
const CLAUDE_KEEP = (l) => l.includes('"type":"assistant"') || l.includes('"is_error":true') || l.includes('"api_error"');

/** Claude Code transcripts: assistant turns inside a run, by message id (the last usage of each wins). */
function claudeTurns(lines, { file, runs, dir }) {
  const turns = new Map(); const toolMsg = {}; let inRoom = false; const votes = {}; let retries = 0;
  for (const l of lines) {
    if (!l || !(l.includes('"type":"assistant"') || l.includes('"is_error":true') || l.includes('"api_error"'))) continue;
    let m; try { m = JSON.parse(l); } catch { continue; }
    const t = ms(m.timestamp); if (!Number.isFinite(t) || runAt(runs, t, GRACE_MS) === null) continue;
    if (m.type === 'system' && m.subtype === 'api_error') { retries += 1; continue; }
    if (m.type === 'assistant' && m.message?.usage) {
      const id = m.message.id || m.uuid;
      const cur = turns.get(id) || { id, ts: m.timestamp, model: m.message.model, tools: {}, errors: [], seen: new Set(), sub: !!m.isSidechain };
      cur.usage = m.message.usage; cur.model = m.message.model || cur.model;
      for (const c of m.message.content || []) if (c.type === 'tool_use' && !cur.seen.has(c.id)) {
        cur.seen.add(c.id); addTool(cur.tools, c.name); toolMsg[c.id] = id;
        if (mentions(c.input, dir)) { inRoom = true; vote(votes, asOf(c.input)); }
      }
      turns.set(id, cur);
    } else if (m.type === 'user' && Array.isArray(m.message?.content)) {
      for (const c of m.message.content) if (c.type === 'tool_result' && c.is_error && turns.get(toolMsg[c.tool_use_id])) turns.get(toolMsg[c.tool_use_id]).errors.push(String(typeof c.content === 'string' ? c.content : JSON.stringify(c.content)).slice(0, 140));
    }
  }
  return { turns: [...turns.values()], inRoom, votes, retries };
}

/** Codex sessions: token_count events inside a run (each a model call), function calls as tools. */
function codexTurns(lines, { runs, dir }) {
  const turns = []; let model = ''; let inRoom = false; const votes = {}; let lastTotal = -1; let tools = {}; let errors = []; let cwd = '';
  for (const l of lines) {
    if (!l) continue;
    let m; try { m = JSON.parse(l); } catch { continue; }
    const p = m.payload || {};
    if (m.type === 'session_meta') cwd = p.cwd || '';
    if (m.type === 'turn_context' && p.model) model = p.model;
    const t = ms(m.timestamp); if (!Number.isFinite(t) || runAt(runs, t, GRACE_MS) === null) continue;
    if (m.type === 'response_item' && /call$/.test(p.type || '') && p.name) {
      addTool(tools, p.name);
      if (mentions(p.arguments ?? p.input, dir)) { inRoom = true; vote(votes, asOf(p.arguments ?? p.input)); }
    } else if (m.type === 'event_msg' && p.type === 'token_count' && p.info?.last_token_usage) {
      const total = n(p.info.total_token_usage?.total_tokens); if (total === lastTotal) continue; lastTotal = total;
      const u = p.info.last_token_usage;
      turns.push({ id: `${m.timestamp}:${total}`, ts: m.timestamp, model, input_uncached: Math.max(0, n(u.input_tokens) - n(u.cached_input_tokens)), input_cached: n(u.cached_input_tokens),
        cache_write: n(u.cache_write_input_tokens), output: n(u.output_tokens), tools, errors });
      tools = {}; errors = [];
    } else if (m.type === 'event_msg' && /error/.test(p.type || '')) errors.push(String(p.message || p.type).slice(0, 140));
  }
  return { turns, inRoom, votes, cwd };
}

/** The live sessions' records; cursor state lets a later harvest read only what is new. */
async function fromTranscripts(dir, config, runs, { home, claudeRoot, codexRoot, cursor }) {
  if (!runs.length) return [];
  const since = Math.min(...runs.map((r) => r.start)) - 60_000;
  const map = config?.usage?.transcripts || {}; // { participantId: "<folder, file or cwd>" }
  const mapped = (file, cwd) => Object.entries(map).find(([, p]) => { const x = String(p).replace(/^~(?=$|\/)/, home); return file.startsWith(x) || (cwd && path.resolve(cwd) === path.resolve(x)); })?.[0] || null;
  const director = directorOf(config); const ids = new Set(participants(config).map((p) => p.id));
  const recs = []; const files = cursor.files ||= {};
  const sources = [
    ...listJsonl(claudeRoot, since, 3).map((f) => ({ ...f, kind: 'claude' })),
    ...listJsonl(codexRoot, since, 4).map((f) => ({ ...f, kind: 'codex' })),
  ];
  for (const f of sources) {
    const st = (files[f.file] ||= { offset: 0, pending: [] });
    if (st.offset > f.size) Object.assign(st, { offset: 0, pending: [] }); // rewritten: read again (ids keep it single)
    if (st.offset === f.size) continue;
    const { lines, end } = await linesFrom(f.file, st.offset, f.kind === 'claude' ? CLAUDE_KEEP : undefined);
    st.offset = end;
    const got = f.kind === 'claude' ? claudeTurns(lines, { file: f.file, runs, dir }) : codexTurns(lines, { runs, dir });
    if (got.cwd) st.cwd = got.cwd;
    if (got.inRoom) st.inRoom = true;
    for (const [k, v] of Object.entries(got.votes || {})) (st.votes ||= {})[k] = (st.votes[k] || 0) + v;
    const parent = f.kind === 'claude' && /\/subagents\//.test(f.file) ? path.join(path.dirname(path.dirname(f.file)) + '.jsonl') : null;
    for (const t of got.turns) {
      const r = f.kind === 'claude'
        ? base({ id: `cc:${path.basename(f.file, '.jsonl')}:${t.id}`, ts: t.ts, component: 'session', provider: 'anthropic', model: t.model || 'unknown',
          input_uncached: n(t.usage.input_tokens), input_cached: n(t.usage.cache_read_input_tokens), cache_write: n(t.usage.cache_creation_input_tokens),
          output: n(t.usage.output_tokens), tools: t.tools, errors: t.errors, cache_write_1h: n(t.usage.cache_creation?.ephemeral_1h_input_tokens),
          ...(parent ? { sub: path.basename(f.file, '.jsonl') } : {}), source: f.file })
        : base({ id: `codex:${path.basename(f.file, '.jsonl')}:${t.id}`, ts: t.ts, component: 'session', provider: 'openai', model: t.model || 'unknown',
          input_uncached: t.input_uncached, input_cached: t.input_cached, cache_write: t.cache_write, output: t.output, tools: t.tools, errors: t.errors, source: f.file });
      st.pending.push(r);
    }
    if (got.retries && st.pending.length) st.pending.at(-1).retries = (st.pending.at(-1).retries || 0) + got.retries;
  }
  // decide who each file is, then release its turns: mapped by config, else it acted in this room (conn-live, the folder)
  for (const [file, st] of Object.entries(files)) {
    if (!st.pending?.length) continue;
    const parentFile = /\/subagents\//.test(file) ? path.dirname(path.dirname(file)) + '.jsonl' : null;
    const parentSt = parentFile ? files[parentFile] : null;
    // a subagent is its parent session's spend (marked sub); a session is whom its conn-live commands acted as, most often
    const who = parentFile ? (mapped(parentFile, null) || (parentSt?.inRoom ? winner(parentSt.votes, ids, director) : null))
      : (mapped(file, st.cwd) || (st.inRoom ? winner(st.votes, ids, director) : null));
    if (!who) continue; // not (yet) known to be in this room: held in the cursor, released if it acts later
    const bill = config?.usage?.billing || {};
    const basis = basisOf(bill[who]) || basisOf(bill[file.includes('/.codex/') ? 'codex' : 'claude-code']) || SUBSCRIPTION;
    for (const r of st.pending.splice(0)) {
      r.agent = who; r.cost_basis = basis;
      r.cost_usd = costOfTokens(r.model, r); delete r.cache_write_1h;
      recs.push(r);
    }
  }
  // keep the cursor small: held turns older than every run window are dropped
  const last = Math.max(...runs.map((r) => r.end)) + GRACE_MS;
  for (const st of Object.values(files)) st.pending = (st.pending || []).filter((r) => ms(r.ts) <= last).slice(-5000);
  return recs;
}

// ---------------------------------------------------------------- who pays, and whose work (B52)

export const PAID = 'paid'; export const PLAN = 'plan';
/** paid: an API key pays real money; plan: included in a subscription CLI plan (shown at list price, never as spend) */
export const billingOf = (r) => (r.billing === PAID || r.billing === PLAN ? r.billing : !r.cost_basis || r.cost_basis === 'api' ? PAID : PLAN);
/** meeting: the room's own work; build: product work outside the meeting (the director's builder subagents) */
export const workOf = (r) => (r.work === 'build' ? 'build' : 'meeting');

// The explicit marker: a line in a session's or subagent's first prompt, e.g. "[conn-live work: build]"
export const WORK_MARK = /\[(?:(?:conn|fermi)-live\s+)?work:\s*(build|meeting)\s*\]/i;
// The default for a subagent with no marker: its brief sends it to a worktree, or to fix a backlog item (B12, B52 ...)
const BUILD_HINT = /\bworktree\b|\bbacklog\b[^\n]{0,200}?\bB\d{1,3}\b|\bB\d{1,3}\b[^\n]{0,200}?\bbacklog\b/i;

/** The first user prompt of a transcript (its first 512 KB), '' when unreadable */
function firstPrompt(file) {
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return ''; }
  try {
    const buf = Buffer.alloc(512 * 1024); const len = fs.readSync(fd, buf, 0, buf.length, 0);
    for (const l of buf.toString('utf8', 0, len).split('\n')) {
      if (!l.includes('"type":"user"')) continue;
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (m.type !== 'user' || !m.message) continue;
      const c = m.message.content;
      const txt = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x) => x.type === 'text').map((x) => x.text).join('\n') : '';
      if (txt) return txt.slice(0, 20000);
    }
    return '';
  } finally { fs.closeSync(fd); }
}

/** What a transcript says about its own work: { work, why, desc? }, cached per file once its prompt is readable */
function transcriptWork(file, cache, memo) {
  if (cache[file]) return cache[file];
  if (memo.has(file)) return memo.get(file);
  const sub = /\/subagents\//.test(file);
  const desc = sub ? String(readJson(file.replace(/\.jsonl$/, '.meta.json'), {})?.description || '').slice(0, 100) : '';
  const prompt = firstPrompt(file);
  const m = prompt.match(WORK_MARK);
  const out = m ? { work: m[1].toLowerCase(), why: 'marker in its prompt' }
    : sub && BUILD_HINT.test(prompt) ? { work: 'build', why: 'a worktree or backlog fix in its prompt' }
      : { work: 'meeting', why: 'default' };
  if (desc) out.desc = desc;
  if (prompt) cache[file] = out; else memo.set(file, out); // unreadable yet (or a Codex rollout): asked again next harvest
  return out;
}

/** A record's work. In order: config usage.work { "<pattern>": "build" | "meeting" } (a case-insensitive substring of the
 *  subagent's id or description, the job id or the source path; usage.tag sets it), the transcript's marker, the
 *  subagent default (a worktree or backlog fix in its brief), else meeting. Exported for tests. */
export function workFor(r, config, cache = {}, memo = new Map()) {
  const t = r.component === 'session' && r.source && !/^events|^jobs\//.test(r.source) ? transcriptWork(r.source, cache, memo) : null;
  const desc = t?.desc || r.desc || '';
  const hay = [r.sub, desc, r.source, r.id].filter(Boolean).join('\n').toLowerCase();
  for (const [pat, w] of Object.entries(config?.usage?.work || {})) {
    if (pat && (w === 'build' || w === 'meeting') && hay.includes(String(pat).toLowerCase())) return { work: w, why: `usage.work "${pat}"`, desc };
  }
  return t ? { ...t, desc } : { work: 'meeting', why: 'default', desc };
}

/** Stamp billing, work (and a subagent's description) on a record; true when anything changed */
function stamp(r, config, cache, memo) {
  const before = `${r.billing}|${r.work}|${r.work_why}|${r.desc}`;
  r.billing = billingOf({ cost_basis: r.cost_basis });
  const w = workFor(r, config, cache, memo);
  r.work = w.work;
  if (w.work === 'build') r.work_why = w.why; else delete r.work_why;
  if (w.desc && r.sub) r.desc = w.desc;
  return before !== `${r.billing}|${r.work}|${r.work_why}|${r.desc}`;
}

// ---------------------------------------------------------------- harvest and the ledger file

/** A record's call and agenda item, by its time (shared by the harvest and the live merge) */
function place(r, runs, marks) {
  const t = ms(r.ts);
  r.run = runAt(runs, t, r.component === 'job' || r.component === 'session' ? GRACE_MS : METER_GRACE_MS);
  if (r.item === undefined || r.item === null) r.item = itemAt(marks, t);
  for (const k of Object.keys(r)) if (r[k] === undefined) delete r[k];
  return r;
}

/** S23 B313: the records the room's own events give, placed and stamped like the harvest's (first of a duplicate id
 *  wins, as there). Cheap: no transcripts, no job streams. usage.summary merges these over the ledger, so what an API
 *  key pays is current at every read, not one harvest behind (the voice, captions, transcription, the helper, the
 *  keeper, the agents' voices and image reads all come from events; only a job run on an API key waits for its stream). */
export function liveRecords(events, config, { runs = runsOf(events), marks = itemsOf(events).marks } = {}) {
  const seen = new Set(); const out = []; const cache = {}; const memo = new Map();
  for (const r of fromEvents(events, config)) {
    if (seen.has(r.id)) continue; seen.add(r.id);
    stamp(r, config, cache, memo); out.push(place(r, runs, marks));
  }
  return out;
}
/** The ledger with newer records over it, by id (a record that grew replaces the old one, never adds to it) */
export function mergeRecords(ledger, fresh) {
  const byId = new Map(ledger.map((r) => [r.id, r]));
  for (const r of fresh) {
    const prev = byId.get(r.id); // the harvest may know the item from agenda.md when no AGENDA event says it
    byId.set(r.id, prev && (r.item ?? null) === null && prev.item != null ? { ...r, item: prev.item } : r);
  }
  return [...byId.values()].sort((a, b) => ms(a.ts) - ms(b.ts) || (a.id < b.id ? -1 : 1));
}

/** Harvest every source into the ledger (out/usage.jsonl), merging by id. -> { records, added, changed, runs, items, notes } */
export async function harvest(dir, { out = dir, live = false, now = Date.now(), home = os.homedir(),
  claudeRoot = process.env.CONN_LIVE_CLAUDE_PROJECTS || path.join(home, '.claude', 'projects'),
  codexRoot = process.env.CONN_LIVE_CODEX_SESSIONS || path.join(home, '.codex', 'sessions'), transcripts = true } = {}) {
  dir = path.resolve(dir); out = path.resolve(out);
  const config = readJson(path.join(dir, 'config.json'), {});
  const events = readJsonl(path.join(dir, 'events.jsonl'));
  const runs = runsOf(events, { live, now });
  const { marks, names } = itemsOf(events);
  // an agenda that never changed in this folder has no AGENDA event: agenda.md says which item is on
  if (!marks.length) {
    let txt = ''; try { txt = fs.readFileSync(path.join(dir, 'agenda.md'), 'utf8'); } catch { /* no agenda */ }
    for (const l of txt.split(/\r?\n/)) {
      const m = l.match(/^\s*(\d+)[.)]\s+(?:\[(\w+)\]\s+)?(.+?)\s*$/); if (!m) continue;
      names[m[1]] = m[3];
      if (!marks.length && (m[2] === 'now' || m[2] === 'live')) marks.push({ t: 0, item: Number(m[1]) });
    }
  }
  const cursorFile = path.join(out, '.usage-cursor.json');
  const cursor = readJson(cursorFile, {});
  const fresh = [...fromEvents(events, config), ...fromJobs(dir, events, config, { live })];
  if (!fresh.some((r) => r.component === 'tts' && !r.estimated)) fresh.push(...ttsFromAudio(dir, events, config));
  if (transcripts) fresh.push(...await fromTranscripts(dir, config, runs, { home, claudeRoot, codexRoot, cursor }));
  const workCache = (cursor.work ||= {}); const memo = new Map();
  for (const r of fresh) stamp(r, config, workCache, memo);
  const seen = new Set(); let dupes = 0;
  const unique = fresh.filter((r) => { if (seen.has(r.id)) { dupes += 1; return false; } seen.add(r.id); return true; });
  fresh.length = 0; fresh.push(...unique);
  for (const r of fresh) place(r, runs, marks);
  // merge with what the ledger already holds (a source that is gone later keeps its records)
  const file = path.join(out, 'usage.jsonl');
  const old = readJsonl(file);
  const byId = new Map(old.map((r) => [r.id, r]));
  let added = 0; let changed = 0;
  for (const r of fresh) {
    const prev = byId.get(r.id);
    if (!prev) { added += 1; byId.set(r.id, r); } else if (JSON.stringify(prev) !== JSON.stringify(r)) { changed += 1; byId.set(r.id, r); }
  }
  // records from an older harvest (before B52, or before a usage.work tag): stamped again in place
  for (const r of byId.values()) if (stamp(r, config, workCache, memo)) changed += 1;
  const records = [...byId.values()].sort((a, b) => ms(a.ts) - ms(b.ts) || (a.id < b.id ? -1 : 1));
  fs.mkdirSync(out, { recursive: true });
  if (added || changed || !fs.existsSync(file)) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, records.map((r) => JSON.stringify(r)).join('\n') + (records.length ? '\n' : ''));
    fs.renameSync(tmp, file);
  }
  if (transcripts) { const tmp = `${cursorFile}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(cursor)); fs.renameSync(tmp, cursorFile); }
  const notes = notCovered(events, records);
  if (dupes) notes.push(`${dupes} usage reports arrived twice for the same call (a realtime response.done relayed twice): counted once here; the room's live counter counted them twice`);
  return { records, added, changed, runs, items: names, notes };
}

/** What the ledger cannot price or see, said plainly (never guessed). */
function notCovered(events, records) {
  const notes = [];
  const unpriced = [...new Set(records.filter((r) => r.cost_usd === null || r.cost_usd === undefined).map((r) => r.model))];
  if (unpriced.length) notes.push(`no price for ${unpriced.join(', ')}: tokens kept, cost left out`);
  if (records.some((r) => r.estimated)) notes.push('speech (TTS) estimated from the audio files (128 kbps, text/4 tokens): this room predates TTS logging');
  const search = events.filter((e) => e.tag === 'TOOL' && /quick_search|web_search|search_web/.test(e.text || '')).length;
  if (search) notes.push(`${search} quick web searches by the voice (OpenAI web search) not metered`);
  const images = events.filter((e) => e.tag === 'FILE' && /generated|image/i.test(e.text || '') && /openai|gemini/i.test(JSON.stringify(e.data || {}))).length;
  if (images) notes.push(`${images} generated images not metered`);
  return notes;
}

export const readLedger = (dirOrFile) => readJsonl(dirOrFile.endsWith('.jsonl') ? dirOrFile : path.join(dirOrFile, 'usage.jsonl'));

// ---------------------------------------------------------------- summaries

const zero = () => ({ calls: 0, input_uncached: 0, input_cached: 0, cache_write: 0, output: 0, audio_in: 0, audio_out: 0, seconds: 0, cost_usd: 0, paid_usd: 0, unpriced: 0 });
function add(a, r) {
  a.calls += 1; for (const k of ['input_uncached', 'input_cached', 'cache_write', 'output', 'audio_in', 'audio_out', 'seconds']) a[k] += n(r[k]);
  if (typeof r.cost_usd === 'number') { a.cost_usd += r.cost_usd; if (billingOf(r) === PAID) a.paid_usd += r.cost_usd; } else a.unpriced += 1;
  return a;
}
const finish = (a) => {
  const input = a.input_uncached + a.input_cached + a.cache_write;
  return { ...a, cost_usd: round6(a.cost_usd), paid_usd: round6(a.paid_usd), input, cached_share: input ? Math.round((a.input_cached / input) * 1000) / 1000 : 0 };
};
const group = (recs, key) => { const g = {}; for (const r of recs) add(g[key(r)] ||= zero(), r); return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, finish(v)]).sort((a, b) => b[1].cost_usd - a[1].cost_usd)); };

// The paid services, in the order the panel and the report list them (B52)
export const SERVICES = { voice: 'Live voice model', transcription: 'Transcription', captions: 'Captions', speech: 'Speech (agent voices)', thin: 'Thin host', other: 'Other keyed calls' };
/** Which paid service a record is: the realtime host, the host's input transcription, live captions, TTS, the thin host, or other */
export function serviceOf(r) {
  if (r.component === 'host') return 'voice';
  if (r.component === 'captions') return String(r.id || '').startsWith('stt:') ? 'transcription' : 'captions';
  if (r.component === 'tts') return 'speech';
  if (r.component === 'thin') return 'thin';
  return 'other';
}

/** Totals over the ledger, optionally one run, one item or a time range. hours: the runs' wall time in scope.
 *  B52: paid (meeting work an API key pays for, by service), plan (meeting work on subscription plans, by agent: tokens,
 *  the $ is a list-price equivalent), build (work outside the meeting, any billing). total stays the blended list total. */
export function summarize(records, { runs = [], items = {}, run = null, item, from, to, names = {} } = {}) {
  let recs = records;
  if (run !== null && run !== undefined) recs = recs.filter((r) => r.run === run);
  if (from) recs = recs.filter((r) => ms(r.ts) >= ms(from));
  if (to) recs = recs.filter((r) => ms(r.ts) <= ms(to));
  const scoped = item === undefined ? recs : recs.filter((r) => String(r.item ?? 'none') === String(item ?? 'none'));
  const inRuns = runs.filter((r) => run === null || run === undefined || r.n === run);
  const hours = inRuns.reduce((h, r) => h + (r.end - r.start) / 3.6e6, 0);
  const agentKey = (r) => `${r.agent}${r.sub ? ' (subagents)' : ''}`;
  const total = finish(scoped.reduce(add, zero()));
  const perHour = (x) => (hours ? round6(x / hours) : null);
  const paidRecs = scoped.filter((r) => billingOf(r) === PAID && workOf(r) === 'meeting');
  const planRecs = scoped.filter((r) => billingOf(r) === PLAN && workOf(r) === 'meeting');
  const buildRecs = scoped.filter((r) => workOf(r) === 'build');
  const paidTotal = finish(paidRecs.reduce(add, zero()));
  const byService = group(paidRecs, serviceOf);
  const services = Object.fromEntries(Object.keys(SERVICES).filter((k) => byService[k]).map((k) => [k, { ...byService[k], label: SERVICES[k], models: [...new Set(paidRecs.filter((r) => serviceOf(r) === k).map((r) => r.model))] }]));
  const buildTotal = finish(buildRecs.reduce(add, zero()));
  const tools = {}; const mcp = {}; const errors = []; let retries = 0;
  for (const r of scoped) {
    for (const [k, v] of Object.entries(r.tools || {})) { tools[k] = (tools[k] || 0) + v; if (/^mcp__|^mcp:/.test(k)) mcp[k] = (mcp[k] || 0) + v; }
    for (const e of r.errors || []) errors.push({ ts: r.ts, agent: agentKey(r), component: r.component, error: e, source: r.source });
    retries += n(r.retries);
  }
  const jobs = scoped.filter((r) => r.component === 'job' && r.ms).sort((a, b) => b.ms - a.ms).slice(0, 5)
    .map((r) => ({ id: r.id.replace(/^job:/, ''), agent: r.agent, model: r.model, ms: r.ms, cost_usd: r.cost_usd, status: r.status }));
  const byItem = group(recs.filter((r) => workOf(r) === 'meeting'), (r) => String(r.item ?? 'none'));
  return {
    total, hours: Math.round(hours * 1000) / 1000, per_hour: perHour(total.cost_usd),
    paid: { ...paidTotal, per_hour: perHour(paidTotal.cost_usd), by_service: services },
    plan: { ...finish(planRecs.reduce(add, zero())), by_agent: group(planRecs, agentKey) },
    build: { ...buildTotal, by_agent: group(buildRecs, agentKey), by_task: group(buildRecs, (r) => r.desc || r.sub || agentKey(r)) },
    runs: inRuns.map((r) => ({ ...r, start: iso(r.start), end: iso(r.end) })),
    by_agent: group(scoped, (r) => agentKey(r)), by_component: group(scoped, (r) => r.component), by_model: group(scoped, (r) => r.model),
    by_basis: group(scoped, (r) => r.cost_basis || 'api'), by_billing: group(scoped, billingOf), by_work: group(scoped, workOf),
    by_item: Object.fromEntries(Object.entries(byItem).map(([k, v]) => [k, { ...v, title: k === 'none' ? 'No agenda item' : items[k] || `Item ${k}` }])),
    by_run: group(records, (r) => String(r.run ?? 'outside')),
    audit: { tools: Object.fromEntries(Object.entries(tools).sort((a, b) => b[1] - a[1])), mcp: Object.fromEntries(Object.entries(mcp).sort((a, b) => b[1] - a[1])),
      errors: errors.slice(-50), error_count: errors.length, retries, slowest_jobs: jobs },
    names,
  };
}

export const usd = (x) => (x === null || x === undefined ? '-' : `$${x < 0.1 && x > 0 ? x.toFixed(4) : x.toFixed(2)}`);
export const tok = (x) => (x >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}k` : String(Math.round(x)));
const pct = (x) => `${Math.round(x * 100)}%`;
const row = (k, a) => `| ${k} | ${tok(a.input_uncached)} | ${tok(a.input_cached)} | ${tok(a.cache_write)} | ${tok(a.output)} | ${pct(a.cached_share)} | ${usd(a.cost_usd)}${a.unpriced ? ` (+${a.unpriced} unpriced)` : ''} |`;
const HEAD = '| | Uncached in | Cached in | Cache write | Output | Cached share | List cost |\n|---|---|---|---|---|---|---|';
const TOK_HEAD = '| | Input | Cached input | Output | Cached share | List-price equivalent (included in plan) |\n|---|---|---|---|---|---|';
const tokRow = (k, a) => `| ${k} | ${tok(a.input_uncached + a.cache_write)} | ${tok(a.input_cached)} | ${tok(a.output)} | ${pct(a.cached_share)} | ${usd(a.cost_usd)}${a.unpriced ? ` (+${a.unpriced} unpriced)` : ''} |`;
/** "Alpha subagents (fable)" from a by_agent key "fable (subagents)" */
const agentLabel = (s, k) => { const [id, sub] = k.split(' '); return s.names?.[id] ? `${s.names[id]}${sub ? ' subagents' : ''} (${id})` : k; };

/** The report (B52 order): paid by API key first, by service; agents on plans as tokens; build work apart; then the
 *  blended detail (per agent, component, agenda item, model) and the audit. */
export function toMarkdown(s, { title = 'Usage', notes = [] } = {}) {
  const L = [];
  const t = s.total; const p = s.paid; const pl = s.plan; const b = s.build;
  L.push(`# ${title}`, '');
  const mins = s.hours ? `${(s.hours * 60).toFixed(0)} min` : 'no timed run';
  L.push(`## Paid (API keys)`, '');
  L.push(`**${usd(p.cost_usd)}** in ${mins}${p.per_hour !== null ? `, **${usd(p.per_hour)}/hour**` : ''}: what API keys actually paid for the meeting.`, '');
  const sv = Object.entries(p.by_service);
  if (sv.length) { L.push('| Service | Models | Cost |', '|---|---|---|'); for (const [, a] of sv) L.push(`| ${a.label} | ${a.models.join(', ')} | ${usd(a.cost_usd)} |`); L.push(''); }
  L.push('## Agents on plans', '');
  L.push(`Claude Code, Codex and Antigravity on a subscription: tokens, not spend. Input ${tok(pl.input)} (${pct(pl.cached_share)} cached), output ${tok(pl.output)}; list-price equivalent ${usd(pl.cost_usd)}, included in plan.`, '');
  if (Object.keys(pl.by_agent).length) L.push(TOK_HEAD, ...Object.entries(pl.by_agent).map(([k, a]) => tokRow(agentLabel(s, k), a)), '');
  if (b.calls) {
    L.push('## Build work (outside the meeting)', '');
    L.push(`Product work done during the call (the director's builder subagents, fixing backlog items in worktrees): input ${tok(b.input)} (${pct(b.cached_share)} cached), output ${tok(b.output)}; list-price equivalent ${usd(b.cost_usd)}${b.paid_usd ? `, of which ${usd(b.paid_usd)} paid by key` : ', included in plan'}.`, '');
    L.push(TOK_HEAD, ...Object.entries(b.by_task).map(([k, a]) => tokRow(k.replace(/\|/g, '/'), a)), '');
  }
  L.push('## Details', '');
  L.push(`Blended list-price total, everything above: ${usd(t.cost_usd)}${s.per_hour !== null ? ` (${usd(s.per_hour)}/hour)` : ''}. Input ${tok(t.input)} tokens, ${pct(t.cached_share)} cached; output ${tok(t.output)}. ${t.calls} calls.`, '');
  if (s.runs.length > 1) { L.push('### Runs', '', HEAD); for (const r of s.runs) { const a = s.by_run[String(r.n)]; if (a) L.push(row(`Run ${r.n}: ${r.start.slice(0, 16).replace('T', ' ')} to ${r.end.slice(11, 16)} UTC`, a)); } L.push(''); }
  L.push('### By agent', '', HEAD, ...Object.entries(s.by_agent).map(([k, a]) => row(agentLabel(s, k), a)), '');
  L.push('### By component', '', HEAD, ...Object.entries(s.by_component).map(([k, a]) => row(k, a)), '');
  L.push('### By agenda item (meeting work)', '', HEAD, ...Object.entries(s.by_item).map(([k, a]) => row(k === 'none' ? a.title : `${k}. ${a.title.slice(0, 60)}`, a)), '');
  L.push('### By model', '', HEAD, ...Object.entries(s.by_model).map(([k, a]) => row(k, a)), '');
  L.push('## Audit', '');
  const tl = Object.entries(s.audit.tools);
  L.push(`Tool calls: ${tl.length ? tl.slice(0, 25).map(([k, v]) => `${k} ${v}`).join(', ') : 'none'}.`, '');
  const ml = Object.entries(s.audit.mcp);
  L.push(`MCP tools: ${ml.length ? ml.map(([k, v]) => `${k} ${v}`).join(', ') : 'none'}.`, '');
  L.push(`Errors: ${s.audit.error_count}. Retries: ${s.audit.retries}.`, '');
  for (const e of s.audit.errors.slice(-15)) L.push(`- ${e.ts.slice(11, 19)} ${e.agent} (${e.component}): ${e.error.replace(/\s+/g, ' ')}`);
  if (s.audit.errors.length) L.push('');
  if (s.audit.slowest_jobs.length) { L.push('Slowest jobs:', ''); for (const j of s.audit.slowest_jobs) L.push(`- ${j.id} ${j.agent} ${j.model}: ${(j.ms / 1000).toFixed(1)} s, ${usd(j.cost_usd)}, ${j.status}`); L.push(''); }
  if (notes.length) { L.push('## Not covered', '', ...notes.map((x) => `- ${x}`), ''); }
  return L.join('\n');
}

/** One quiet line for the feed at an item's close (B52: paid first, plan agents as tokens):
 *  "Item 2 (Hiring): paid $0.41 (voice $0.30, captions $0.05); plan agents 1.2M in, 92% cached, 30.0k out" */
export function itemLine(s, item, title) {
  const p = s.paid; const pl = s.plan;
  const SHORT = { voice: 'voice', transcription: 'transcription', captions: 'captions', speech: 'speech', thin: 'thin host', other: 'other' };
  const parts = Object.entries(p.by_service).filter(([, v]) => v.cost_usd >= 0.005).sort((x, y) => y[1].cost_usd - x[1].cost_usd).slice(0, 3).map(([k, v]) => `${SHORT[k] || k} ${usd(v.cost_usd)}`);
  const head = item === undefined || item === null || item === 'none' ? 'No agenda item' : `Item ${item}${title ? ` (${String(title).slice(0, 40)})` : ''}`;
  return `${head}: paid ${usd(p.cost_usd)}${parts.length ? ` (${parts.join(', ')})` : ''}${pl.calls ? `; plan agents ${tok(pl.input)} in, ${pct(pl.cached_share)} cached, ${tok(pl.output)} out` : ''}`;
}
/** the ledger's records from a room's events (tests) */
export const recordsFromEvents = (events, config) => fromEvents(events, config);

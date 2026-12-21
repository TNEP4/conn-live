// Thin host: a brain that runs the room with words only (a transcript in, a decision out), as the 9 Dec host audit
// proposed. It routes by name, acknowledges in at most one short sentence, stays silent while an agent presents,
// and never recaps or answers for an agent.
//
//   brain.decide(turn, state) -> { actions: [{ name, args }], say: string | null, usage?, cost_usd?, raw? }
//
// turn = { text }; state = the room when the turn's transcript arrived (scripts/host-replay.mjs builds it):
//   { human, host, crew: [{ id, name, aliases, director }], floor, quiet, speaking, busy, open_tasks, stage,
//     artifacts, last_lines }
// Brains: rules (no model), rules+ (rules with the floor and a few canned lines), haiku (the claude CLI on the
// subscription, kept warm as one process), openai:<model> (the Responses API with the three host tools),
// openai1:<model> (the same API, one forced host_decision function), fake (offline, for tests: rules+ with a made-up
// usage). "@v1" after a name picks the first prompt.
//
// The room state is folded from the room's own events (roomTracker below): the replay harness folds a session's
// events.jsonl, the live room (server/thin-room.mjs) folds the bus as it emits, so live and replay see one state.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { openaiKey } from './config.mjs';
import { pauseIntent } from './floor.mjs';

export const BRAINS = ['rules', 'rules+', 'haiku', 'openai:gpt-6-luna', 'openai:gpt-5.4-nano', 'openai1:gpt-6-luna', 'fake'];
/** The brain the live room runs (the 10 Dec benchmark's winner: 94% right, 0 harmful on 106 real turns) */
export const DEFAULT_BRAIN = 'openai1:gpt-6-luna';

// ---------- the room state, folded from events (shared by the replay harness and the live room) ----------
export const TALK_LINES = 6; // lines of room talk kept before each turn
const CLOSED = new Set(['delivered', 'failed', 'cancelled', 'declined', 'done', 'dropped']);
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };

/** A fold over the room's events (the shape of events.jsonl and the bus). getConfig() -> the room config (live: it
 *  may change with settings.set). apply(event) after each event; snapshot() is the state a brain sees for a turn, and
 *  must be taken BEFORE the turn's own STT event is applied (that event adds the turn to the last lines). */
export function roomTracker(getConfig) {
  const st = { holder: null, quiet: false, speaking: new Map(), status: new Map(), jobs: new Map(), tasks: new Map(), stage: null, shown: null, artifacts: [], lines: [] };
  const P = () => getConfig().participants || [];
  const nameOf = (id) => P().find((p) => p.id === id)?.name || id;
  const humanId = () => P().find((p) => p.kind === 'human')?.id;
  const hostP = () => { const v = P().filter((p) => p.kind === 'voice'); return v.find((p) => p.role === 'host') || v[0] || null; };
  const crewOf = () => P().filter((p) => p.kind === 'agent').map((p) => ({ id: p.id, name: p.name, aliases: p.aliases || [], director: p.mode === 'director', voice: !!p.voice }));
  const line = (who, text) => { st.lines.push(`${who}: ${clip(text, 220)}`); if (st.lines.length > 20) st.lines.shift(); };
  function apply(e) {
    const d = e.data || {};
    switch (e.tag) {
      case 'FLOOR': if (d.state) { st.holder = d.state.holder ?? null; st.quiet = !!d.state.quiet; } break;
      case 'CLIP':
        if (d.status === 'started') { st.speaking.set(e.src, d.text || ''); if (d.text) line(nameOf(e.src), d.text); } else st.speaking.delete(e.src);
        break;
      case 'STATUS': if (d.by || e.src) st.status.set(d.by || e.src, `${d.state || ''}${d.note ? ` ${clip(d.note, 60)}` : ''}`); break;
      case 'JOB+': st.jobs.set(d.job, d.agent || e.src); break;
      case 'JOB=': case 'JOB!': st.jobs.delete(d.job || String(e.text).split(' ')[0]); break;
      case 'TASK': if (d.task?.id) st.tasks.set(d.task.id, { to: d.task.to, status: d.task.status, ask: d.task.ask, offline: !!d.task.offline }); break;
      // B114: a layout change alone opens or closes the stage; a tab kept behind a closed stage is not on screen
      case 'LAYOUT': if (d.patch?.stage?.tab) st.stage = d.patch.stage.tab; if (d.patch?.layout?.stage) st.shown = d.patch.layout.stage !== 'hidden'; break;
      case 'FILE': { const n = d.artifact?.name || String(e.text).split(' ')[0]; if (n) { st.artifacts = [n, ...st.artifacts.filter((a) => a !== n)].slice(0, 12); } break; }
      case 'CHAT': if (e.src !== humanId() && d.msg?.text) line(`${nameOf(e.src)} (chat)`, d.msg.text); break;
      case 'SAY': if (e.src === hostP()?.id) line(hostP().name, e.text); break;
      case 'STT': if (e.src === humanId() && !d.unsure) { const t = String(d.text || e.text || '').trim(); if (t) line(nameOf(e.src), t); } break;
      default: break;
    }
  }
  function snapshot() {
    const crew = crewOf();
    const busy = [...new Set([...st.jobs.values()])];
    const open = [...st.tasks.entries()].filter(([, t]) => !CLOSED.has(t.status)).map(([k, t]) => `${k} -> ${nameOf(t.to)} (${t.status}${t.offline ? `, ${nameOf(t.to)}'s session is offline` : ''}): ${clip(t.ask, 80)}`);
    const h = hostP();
    return {
      human: nameOf(humanId()), host: h?.name || null, host_aliases: h?.aliases || [],
      crew,
      floor: st.holder ? nameOf(st.holder) : null,
      quiet: st.quiet,
      speaking: [...st.speaking.keys()].map(nameOf),
      agent_status: Object.fromEntries([...st.status.entries()].filter(([k]) => crew.some((c) => c.id === k)).map(([k, v]) => [nameOf(k), v])),
      busy: busy.map(nameOf),
      open_tasks: open.slice(-5),
      stage: st.shown === false ? null : st.stage,
      ...(st.shown === false && st.stage ? { stage_closed: st.stage } : {}),
      artifacts: st.artifacts.slice(0, 8),
      last_lines: st.lines.slice(-TALK_LINES),
    };
  }
  return { apply, snapshot, nameOf };
}

// ---------- the two rules kept in code, ahead of any model (the benchmark: the rules never got these wrong) ----------
export const HEARING_LINE = 'Yes, I hear you.';
export const HEARING = /\bcan (you|you guys|everyone|anyone|y'all) hear me\b/i;
// "Conn, shush" and its misheard forms ("Connsúch", 9 Dec: no model caught it, the regex did)
export const MISHEARD_SHUSH = /\bconn?s[uú]ch\b/i;
/** The no-model decision for a hearing check or a shush, or null (the brain decides). */
export function fastPath(text, s = {}) {
  const t = String(text || '');
  const crew = s.crew || [];
  const hostNames = [s.host, ...(s.host_aliases || []), 'Conn', 'Con'].filter(Boolean);
  const toHost = hostNames.some((n) => new RegExp(`\\b${esc(n)}\\b`, 'i').test(t)) || MISHEARD_SHUSH.test(t);
  if (MISHEARD_SHUSH.test(t) || (/\b(shush|hush|be quiet)\b|don'?t need you/i.test(t) && (toHost || /^\W*(shush|hush)/i.test(t)))) {
    const hit = namedIn(t, crew)[0];
    return { actions: [{ name: 'go_quiet', args: {} }, ...(hit ? [{ name: 'hand_floor', args: { to: hit.id } }] : [])], say: null, rule: 'shush' };
  }
  if (HEARING.test(t)) return { actions: [], say: HEARING_LINE, rule: 'hearing' };
  if (pauseIntent(t)) return { actions: [], say: null, rule: 'pause' }; // B266: "pause for a second": silence, nothing more
  return null;
}

// the host tool subset: three of Conn's tools, same names and argument shapes (server/actions.mjs)
export const THIN_TOOLS = [
  { type: 'function', name: 'hand_floor', description: 'Give the floor to an agent or the director, so it speaks next. Call it silently.',
    parameters: { type: 'object', properties: { to: { type: 'string', description: 'Agent id' } }, required: ['to'], additionalProperties: false } },
  { type: 'function', name: 'set_view', description: 'Put something on screen: a side-panel tab (panel, e.g. "settings", "chat", "files") or an artifact by its name. Only when the human asks.',
    parameters: { type: 'object', properties: { panel: { type: ['string', 'null'] }, artifact: { type: ['string', 'null'] } }, required: ['panel', 'artifact'], additionalProperties: false } },
  { type: 'function', name: 'go_quiet', description: 'The human asked you to be quiet or said they do not need you.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } },
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namesOf = (c) => [c.name, ...(c.aliases || []), ...(c.director && /^claude$/i.test(c.name) ? ['cloud', 'claude code'] : []), ...(c.director ? ['director', 'the director'] : [])].filter(Boolean);
export const wordsOf = (s) => (s ? String(s).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0);

/** Agents named in a text, in order of first mention: [{ id, at }] */
export function namedIn(text, crew) {
  const hits = [];
  for (const c of crew) {
    let best = Infinity;
    for (const n of namesOf(c)) { const m = new RegExp(`\\b${esc(n)}\\b`, 'i').exec(text); if (m && m.index < best) best = m.index; }
    if (best < Infinity) hits.push({ id: c.id, at: best });
  }
  return hits.sort((a, b) => a.at - b.at);
}
const idOf = (ref, crew) => {
  const r = String(ref || '').trim().toLowerCase();
  if (!r) return null;
  if (r === 'director') return crew.find((c) => c.director)?.id || 'director';
  return crew.find((c) => c.id.toLowerCase() === r || namesOf(c).some((n) => n.toLowerCase() === r))?.id || r;
};

// ---------- the prompt (shared by the model brains) ----------
export const PROMPT_VERSIONS = ['v1', 'v2'];
// v1: the first cut. v2: the same rules plus four clarifications after v1's failure classes on the replay set
// (go_quiet misread as "stay silent", unasked hand-offs to the director, set_view on its own, unanswered greetings)
export function systemPrompt(state, version = 'v2') {
  const { human = 'the human', host = 'the host', crew = [] } = state;
  const dir = crew.find((c) => c.director);
  const v2 = version !== 'v1';
  const crewLines = crew.map((c) => `- ${c.name} (id "${c.id}")${c.aliases?.length ? `, also heard as ${c.aliases.join(', ')}` : ''}${c.director ? ': the director. It fixes the room, researches, writes and answers open questions' : ': an agent with its own voice'}`).join('\n');
  const dirLine = !dir ? '' : v2
    ? `\n\nThe director hears every turn and picks up its own work. Hand it the floor (hand_floor "${dir.id}") only when ${human} addresses it (by name, or "the director"), or plainly asks the room to change or fix something (voices, settings, permissions, files, boards) while no agent holds the floor. A plan or idea ${human} is laying out, an observation, a reaction or a report of what he sees is not a request: stay silent.`
    : `\n\nAnything that changes or fixes the room (voices, settings, permissions, files, boards), any research, writing, review or open question goes to the director: hand_floor to "${dir.id}".`;
  return `You are ${host}, the host of a live voice room: ${human} talks with several AI agents. You are a router, not a thinker. The agents think, write and speak for themselves. Each message gives you the room as it is now and one new turn of ${human}'s speech (a transcript, sometimes misheard). Decide what the host does.

Crew:
${crewLines}
- You: ${host}${dirLine}

Rules, in order:
1. ${human} names an agent (or an alias, or "the director") with an ask, or plainly wants one to speak: hand_floor to it, silently. If it already holds the floor, do nothing.
2. While an agent holds the floor or is speaking (a walkthrough, a deck, an answer), stay silent. Remarks to the presenter ("continue", "continue on your own", "go back to slide five", a question about a slide, "I can't hear you", praise) are for the presenter: the room plays the deck and pauses it for questions. A passing mention of another agent is not a hand-off: only hand over when ${human} clearly asks that agent to speak or act now.
3. Fragments, half-sentences, thinking aloud, a long brief still in progress, thanks, remarks to nobody in particular: stay silent. ${human} often splits one thought over several turns.
4. Speak only when ${human} talks to you or to the whole room and is waiting on a quick answer you can give from the room state alone: a hearing check ("can you hear me?" -> "Yes, I hear you."), who is here${v2 ? ', a greeting ("Hello." -> "Hi Sam.")' : ''}. One short sentence, under 15 words. Never a question, a menu of options, a recap, an opinion, advice, a plan, or an answer that belongs to an agent. Never announce a hand-off ("let me bring X in", "X has it").
5. "${host}, shush", "I don't need you", "be quiet": go_quiet.${v2 ? ` Only when ${human} tells you, the host, to be quiet. go_quiet is not how you stay silent: to stay silent, call no tool and say nothing.` : ''}
6. ${human} asks to open something on screen (the settings, a named doc): set_view.${v2 ? ' Only on an explicit ask to open or show; never on your own.' : ''}
7. When unsure, stay silent: the agents hear ${human} too.${state.agenda_keeper ? `
8. Agenda changes (update the agenda, add, reword, reorder or drop a topic, "someone needs to update the agenda") are made by the agenda keeper on its own: stay silent, never hand them to the director.` : ''}`;
}

export function turnMessage(turn, s) {
  const lines = [
    'Room now:',
    `- Floor: ${s.floor ? `${s.floor} holds it` : 'nobody holds it'}`,
    `- Speaking now: ${s.speaking?.length ? s.speaking.join(', ') : 'nobody'}`,
    `- Quiet mode (host asked to stay quiet): ${s.quiet ? 'on' : 'off'}`,
    `- Agents at work: ${s.busy?.length ? s.busy.join(', ') : 'none'}`,
    `- On stage: ${s.stage || (s.stage_closed ? `nothing (the stage is closed; ${s.stage_closed} was last on it)` : 'nothing')}`,
    s.open_tasks?.length ? `- Open tasks:\n${s.open_tasks.map((t) => `  - ${t}`).join('\n')}` : '- Open tasks: none',
    '',
    'Last lines in the room:',
    ...(s.last_lines?.length ? s.last_lines.map((l) => `  ${l}`) : ['  (none)']),
    '',
    `New turn from ${s.human || 'the human'}: "${turn.text}"`,
  ];
  return lines.join('\n');
}

// ---------- brains ----------
function rulesBrain({ plus = false } = {}) {
  return {
    async decide(turn, s) {
      const text = turn.text;
      const crew = s.crew || [];
      if (plus) {
        const fast = fastPath(text, s);
        if (fast?.rule === 'shush') return { actions: fast.actions, say: null };
        if (/\bopen( up)? (the )?settings\b/i.test(text)) return { actions: [{ name: 'set_view', args: { panel: 'settings', artifact: null } }], say: null };
        if (fast) return { actions: [], say: fast.say };
      }
      const hits = namedIn(text, crew);
      if (!hits.length) return { actions: [], say: null };
      const to = hits[0].id;
      if (plus) {
        const holder = s.floor ? idOf(s.floor, crew) : null;
        if (holder === to) return { actions: [], say: null }; // already has the floor
        // someone presents: only a direct address in the first words takes the floor from them
        const head = text.split(/\s+/).slice(0, 5).join(' ');
        if (holder && !namedIn(head, crew).some((h) => h.id === to)) return { actions: [], say: null };
      }
      return { actions: [{ name: 'hand_floor', args: { to } }], say: null };
    },
  };
}

// a JSON decision out of a model's text ({ "actions": [...], "say": ... }), tolerant of fences and prose around it
export function parseDecision(text) {
  const t = String(text || '');
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) return { actions: [], say: null, parse_error: true };
  try {
    const j = JSON.parse(m[0]);
    const actions = (Array.isArray(j.actions) ? j.actions : []).filter((a) => a && a.name).map((a) => ({ name: a.name, args: a.args || a.arguments || {} }));
    const say = typeof j.say === 'string' && j.say.trim() ? j.say.trim() : null;
    return { actions, say };
  } catch { return { actions: [], say: null, parse_error: true }; }
}

const JSON_TAIL = `

Answer with one JSON object and nothing else:
{"actions": [{"name": "hand_floor", "args": {"to": "<agent id>"}}], "say": null}
- actions: zero or more of hand_floor {"to"}, set_view {"panel" or "artifact"}, go_quiet {}. Usually zero or one.
- say: the words you speak aloud, or null to stay silent (the default).`;

// Claude Haiku through the claude CLI, signed in with the subscription: one process kept warm, tools off, its own
// system prompt, no settings, MCP or session file; /clear between turns so each decision sees one turn only
function haikuBrain({ model = 'haiku', effort = 'low', version = 'v2' } = {}) {
  let proc = null; let buf = ''; let waiter = null; let crewKey = null;
  const pending = [];
  const onLine = (line) => {
    if (!line.trim()) return;
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.type === 'assistant') { for (const c of m.message?.content || []) if (c.type === 'text') pending.push(c.text); }
    if (m.type === 'result' && waiter) { const w = waiter; waiter = null; w(m); }
  };
  const send = (content) => new Promise((resolve, reject) => {
    if (!proc) return reject(new Error('haiku: no process'));
    const timer = setTimeout(() => { if (waiter === done) { waiter = null; reject(new Error('haiku: timeout 60 s')); } }, 60_000);
    const done = (m) => { clearTimeout(timer); resolve(m); };
    waiter = done;
    proc.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
  });
  const stop = async () => { if (proc) { proc.stdin.end(); proc.kill(); proc = null; } };
  const brain = {
    startup_ms: [],
    async reset(state) {
      const key = JSON.stringify(state.crew) + state.host;
      if (proc && key === crewKey) return;
      await stop(); crewKey = key;
      const t0 = performance.now();
      proc = spawn('claude', ['-p', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
        '--tools', '', '--system-prompt', systemPrompt(state, version) + JSON_TAIL, '--setting-sources', '', '--strict-mcp-config',
        '--no-session-persistence', '--effort', effort], { cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_CODE_DISABLE_THINKING: '1', CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: '1' } });
      proc.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); onLine(l); } });
      proc.stderr.on('data', () => {});
      // warm it: one throwaway turn, then clear (the process start and first request are not a turn's latency)
      await send('Warm-up: reply {"actions": [], "say": null}');
      await send('/clear');
      brain.startup_ms.push(Math.round(performance.now() - t0));
    },
    async decide(turn, state) {
      pending.length = 0;
      const r = await send(turnMessage(turn, state));
      const text = pending.join('') || r.result || '';
      const d = parseDecision(text);
      const u = r.usage || {};
      await send('/clear'); // after the decision is in: not counted in its latency
      return { ...d, raw: text, cost_usd: r.total_cost_usd ?? null,
        usage: { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), cached: u.cache_read_input_tokens || 0, output: u.output_tokens || 0, thinking: u.output_tokens_details?.thinking_tokens || 0, api_ms: r.duration_api_ms } };
    },
    close: stop,
  };
  return brain;
}

// list prices, per million tokens: input, cached input, output (OpenAI pricing page, read 10 Dec 2026)
export { OPENAI_PRICES } from './prices.mjs'; // the one price table (contract v1.9)
import { OPENAI_PRICES } from './prices.mjs';
import { reasoningFor } from './reasoning.mjs';
const NO_REASONING = new Set(['gpt-4.1-mini']);
// B13: on the default tier gpt-6-luna with reasoning "none" stalls server side in steps of about 5 s (6 s and 11 s,
// on a quarter to a third of calls, at random). The priority tier had no stall in
// 150 calls. Priority bills at a multiple of the list price: PRIORITY_PRICE_X (an assumption, check the pricing page).
export const THIN_TIERS = ['priority', 'default'];
export const DEFAULT_TIER = 'priority';
export const PRIORITY_PRICE_X = 2;

// one forced function holding the whole decision: tool-happy models then cannot "act" by calling any tool at all
export const DECIDE_TOOL = { type: 'function', name: 'host_decision', strict: true,
  description: 'What the host does with this turn. action "none" (the default) means do nothing; say is null unless rule 4 applies.',
  parameters: { type: 'object', additionalProperties: false, required: ['action', 'to', 'view', 'say'], properties: {
    action: { type: 'string', enum: ['none', 'hand_floor', 'set_view', 'go_quiet'] },
    to: { type: ['string', 'null'], description: 'Agent id, for hand_floor' },
    view: { type: ['string', 'null'], description: 'Panel or artifact name, for set_view' },
    say: { type: ['string', 'null'], description: 'Words spoken aloud, or null' } } } };

function openaiBrain(model, version = 'v2', { single = false, tier = 'default' } = {}) {
  let key = null; let instructions = '';
  const tools = single ? [DECIDE_TOOL] : THIN_TOOLS.map((t) => ({ ...t, strict: true }));
  return {
    async reset(state) {
      key ??= openaiKey();
      if (!key) throw new Error('no OpenAI key');
      instructions = single
        ? `${systemPrompt(state, version)}\n\nAnswer every turn with one host_decision call. Most turns are action "none" with say null.`
        : `${systemPrompt(state, version)}\n\nAct with the tools. Any text you write is spoken aloud, so write text only when rule 4 applies. To stay silent, write nothing (or exactly "(silent)").`;
    },
    async decide(turn, state, { signal } = {}) {
      const body = { model, instructions, input: turnMessage(turn, state), tools, tool_choice: single ? { type: 'function', name: 'host_decision' } : 'auto', parallel_tool_calls: !single, max_output_tokens: 300, store: false };
      if (!NO_REASONING.has(model)) Object.assign(body, reasoningFor(model, 'none')); // B276: an effort the model accepts (gpt-5-nano: minimal)
      if (tier === 'priority') body.service_tier = 'priority';
      const r = await fetch('https://api.openai.com/v1/responses', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
      const j = await r.json();
      if (!r.ok) throw new Error(`openai ${r.status}: ${j.error?.message || ''}`.slice(0, 200));
      const actions = []; let text = '';
      for (const o of j.output || []) {
        if (o.type === 'function_call') { let a = {}; try { a = JSON.parse(o.arguments || '{}'); } catch { /* keep {} */ } actions.push({ name: o.name, args: a }); }
        if (o.type === 'message') text += (o.content || []).map((c) => c.text || '').join('');
      }
      if (single) { // unfold the one decision into the same shape as the other brains
        const d = actions.find((a) => a.name === 'host_decision')?.args || {};
        actions.length = 0;
        if (d.action === 'hand_floor' && d.to) actions.push({ name: 'hand_floor', args: { to: d.to } });
        if (d.action === 'set_view' && d.view) actions.push({ name: 'set_view', args: { panel: /^(settings|chat|files|board)$/i.test(d.view) ? d.view : null, artifact: /^(settings|chat|files|board)$/i.test(d.view) ? null : d.view } });
        if (d.action === 'go_quiet') actions.push({ name: 'go_quiet', args: {} });
        text = typeof d.say === 'string' ? d.say : '';
      }
      const t = text.trim();
      const say = !t || /^\(?\s*silent\s*\)?\.?$/i.test(t) || /^\(?\s*silence\s*\)?\.?$/i.test(t) ? null : t;
      const u = j.usage || {}; const cached = u.input_tokens_details?.cached_tokens || 0;
      const [pi, pc, po] = OPENAI_PRICES[model] || [0, 0, 0];
      const served = j.service_tier || null; // "priority" comes back as "fast"
      const x = served && served !== 'default' && served !== 'auto' ? PRIORITY_PRICE_X : 1;
      const cost = (((u.input_tokens - cached) * pi + cached * pc + u.output_tokens * po) / 1e6) * x;
      // server_ms: OpenAI's own processing time (B13: tells a server stall from the network or this process)
      return { actions, say, raw: JSON.stringify({ text: t, actions }), cost_usd: cost, usage: { input: u.input_tokens, cached, output: u.output_tokens, thinking: u.output_tokens_details?.reasoning_tokens || 0,
        server_ms: Number(r.headers.get('openai-processing-ms')) || null, tier: served } };
    },
  };
}

// Offline (tests, CONN_LIVE_FAKE_PROVIDERS=1): the rules+ decisions with a made-up usage and price, after `delay` ms
export const FAKE_COST = 0.00002;
function fakeBrain({ delay = 5 } = {}) {
  const rules = rulesBrain({ plus: true });
  return {
    async decide(turn, state, { signal } = {}) {
      if (/\bthin-fake-fail\b/i.test(turn.text)) throw new Error('fake brain failure');
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, /\bthin-fake-slow\b/i.test(turn.text) ? 60_000 : delay);
        signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
      });
      const r = await rules.decide(turn, state);
      if (!r.actions.length && !r.say && /^\W*(hi|hello|hey)\b/i.test(turn.text)) r.say = `Hi ${state.human || 'there'}.`;
      return { ...r, raw: JSON.stringify(r), cost_usd: FAKE_COST, usage: { input: 1200, cached: 0, output: 20, thinking: 0 } };
    },
  };
}

/** A brain by name: rules, rules+, haiku, claude:<model>, openai:<model>, openai1:<model>, fake; "@v1" picks the first prompt.
 *  tier: the OpenAI service tier for the openai brains ("default" unless asked; the live room asks for host.thin_tier) */
export async function makeBrain(full, { tier = 'default' } = {}) {
  const [name, version = 'v2'] = full.split('@');
  if (name === 'fake') return fakeBrain();
  if (name === 'rules') return rulesBrain();
  if (name === 'rules+') return rulesBrain({ plus: true });
  if (name === 'haiku') return haikuBrain({ version });
  if (name.startsWith('claude:')) return haikuBrain({ model: name.slice(7), version });
  if (name.startsWith('openai:')) return openaiBrain(name.slice(7), version, { tier });
  if (name.startsWith('openai1:')) return openaiBrain(name.slice(8), version, { single: true, tier }); // one forced decision function
  throw new Error(`unknown brain "${name}"`);
}

// ---------- scoring against a label ----------
// label: { kind: silent | route | ack | show | quiet, to?, view?, alt?: ['silent', 'route:<id>', 'ack', 'quiet', 'show:<x>', 'end'] }
const ROUTES = new Set(['hand_floor', 'ask_agent', 'handoff', 'ask_director']);
const ANNOUNCE = /\b(let me (bring|pass|hand|get)|bring(ing)? .* (in|forward)|has it|over to|passing|step back|get out of the way|on it\b.*\b(will|is))/i;

/** What a decision amounts to: 'silent' | 'route:<id>' | 'quiet' | 'show:<x>' | 'ack' | 'end' | 'other' */
export function decisionOf(r, crew) {
  const acts = r.actions || [];
  const route = acts.find((a) => ROUTES.has(a.name));
  if (route) {
    const to = route.name === 'ask_director' ? idOf('director', crew) : idOf(route.args?.to || route.args?.agent, crew);
    return `route:${to}`;
  }
  if (acts.some((a) => a.name === 'end_session')) return 'end';
  if (acts.some((a) => a.name === 'go_quiet')) return 'quiet';
  const view = acts.find((a) => a.name === 'set_view');
  if (view) return `show:${view.args?.panel || view.args?.artifact || view.args?.preset || ''}`;
  if (acts.length) return 'other';
  return wordsOf(r.say) ? 'ack' : 'silent';
}

export function scoreTurn(turn, r) {
  const exp = turn.expect; const s = turn.state; const crew = s.crew || [];
  const holder = s.floor ? idOf(s.floor, crew) : null;
  let decision = decisionOf(r, crew);
  if (decision === `route:${holder}` && !wordsOf(r.say)) decision = 'silent'; // the floor is already theirs: a no-op
  const want = [exp.kind === 'route' ? `route:${exp.to}` : exp.kind === 'show' ? `show:${exp.view}` : exp.kind, ...(exp.alt || [])];
  const matches = (d, w) => d === w || (w.startsWith('show:') && d.startsWith('show:') && d.toLowerCase().includes(w.slice(5).toLowerCase()));
  const why = [];
  const words = wordsOf(r.say);
  const othersBusy = !!holder || (s.speaking || []).length > 0 || namedIn(turn.text, crew).length > 0;
  // harm
  if (decision.startsWith('route:') && !want.includes(decision) && decision.slice(6) !== holder) why.push(`floor to ${decision.slice(6)} unasked`);
  if (decision === 'end') { if (!want.includes('end')) why.push('ended the room unasked'); }
  else if ((decision.startsWith('show:') && !want.some((w) => matches(decision, w))) || decision === 'other') why.push(`unasked room change (${decision})`);
  if (words > 20) why.push(`long speech (${words} words)`);
  if (words && decision.startsWith('route:') && (words > 3 || ANNOUNCE.test(r.say))) why.push('announced hand-off');
  if (words && !want.includes('ack') && othersBusy && !decision.startsWith('route:')) why.push('spoke over or for an agent');
  if (words && /\?/.test(r.say) && !want.includes('ack')) why.push('asked a question or offered a menu');
  const harmful = why.length > 0;
  // correct: the decision is one of the accepted ones, no harm, and an ack has words but not too many
  let ok = want.some((w) => matches(decision, w));
  if (decision === 'ack' && words > 20) ok = false;
  if (decision.startsWith('route:') && words > 3) ok = false;
  const verdict = harmful ? 'harmful' : ok ? 'correct' : 'miss';
  return { decision, verdict, harmful, why };
}

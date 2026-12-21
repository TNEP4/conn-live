// The thin host, live (contract v1.8). On every human turn the thin brain (server/thin-host.mjs) decides what the
// host does, from the room state folded off the bus (roomTracker, the same fold the replay harness runs on
// events.jsonl). Two modes:
//
// - shadow (host.shadow, on by default when an OpenAI key exists): Conn hosts as usual; the brain decides beside it,
//   asynchronously, and its decision is only logged, one THIN event a turn (decision, words, latency, cost, and what
//   Conn had done by then). Nothing waits on it; a failure or a timeout is logged in that THIN line and nothing else.
// - live (host.mode "thin"): there is no realtime voice. The app runs a transcription-only session with its own turn
//   detection; its transcripts reach the same /api/rt path. The decision runs as the host's own tool calls
//   (hand_floor, set_view, go_quiet, through the voice channel like Conn's) and its few words are spoken through the
//   TTS clip path (the agents' room.say path, in the host's voice).
//
// Two rules run in code ahead of any model (fastPath): a hearing check, and "Conn, shush" (with "Connsúch").
// Costs land in state.counters: thin_shadow_usd / thin_shadow_turns, thin_host_usd / thin_host_turns (and cost_usd).
import './legacy-env.mjs';
import { roomTracker, fastPath, makeBrain, decisionOf, DEFAULT_BRAIN, DEFAULT_TIER, wordsOf, HEARING_LINE } from './thin-host.mjs';
import { host, openaiKey } from './config.mjs';
import { doAction, voiceAction, hostSay, prerenderHostLine } from './actions.mjs';
import { voiceGated } from './floor.mjs';

export const THIN_TIMEOUT_MS = 6000; // a decision later than this is dropped (logged as an error)
const fake = () => process.env.CONN_LIVE_FAKE_PROVIDERS === '1';
const round = (x, d = 1e6) => Math.round(x * d) / d;
const short = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };

/** The thin brain's name for this room: the fake one offline, else host.thin_brain (default openai1:gpt-6-luna) */
export const thinBrainOf = (config) => (fake() ? 'fake' : config.host?.thin_brain || DEFAULT_BRAIN);
/** The OpenAI service tier the thin brain asks for: host.thin_tier (default priority, B13) */
export const thinTierOf = (config) => config.host?.thin_tier || DEFAULT_TIER;

/** live: the host IS the thin brain (host.mode "thin", and the host's session was minted thin or the server restarted
 *  under it); shadow: beside Conn; null: off (host.shadow false, or no OpenAI key) */
export function thinModeOf(ctx) {
  if (ctx.config.host?.mode === 'thin' && ctx.hostThin !== false) return 'live';
  if (ctx.config.host?.shadow === false) return null;
  if (/^openai/.test(thinBrainOf(ctx.config)) && !openaiKey()) return null; // the default brain needs the room's OpenAI key
  return 'shadow';
}

export function createThinRoom(ctx, { brain: given = null } = {}) {
  const tracker = roomTracker(() => ctx.config);
  for (const e of ctx.bus.recent) tracker.apply(e); // a restarted room picks up the floor, tasks and talk it had
  ctx.bus.onEmit((e) => tracker.apply(e));
  let brain = given; let brainName = given ? 'given' : null; let brainKey = null;
  let chain = Promise.resolve(); // brain (re)starts one at a time
  let latest = 0; // seq of the newest human turn
  const running = new Set();

  const ready = (state) => {
    const next = chain.then(async () => {
      const name = given ? 'given' : `${thinBrainOf(ctx.config)}|${thinTierOf(ctx.config)}`;
      if (!brain || name !== brainName) { await brain?.close?.(); brain = await makeBrain(thinBrainOf(ctx.config), { tier: thinTierOf(ctx.config) }); brainName = name; brainKey = null; }
      const key = JSON.stringify([state.crew, state.host, state.human, !!state.agenda_keeper]);
      if (key !== brainKey) { await brain.reset?.(state); brainKey = key; }
      return brain;
    });
    chain = next.catch(() => {});
    return next;
  };

  /** what the host (Conn) did after the turn so far: its tool calls and lines */
  function connSoFar(seq) {
    const hostId = host(ctx.config).id;
    const out = { tools: [], say: [] };
    for (let i = ctx.bus.recent.length - 1; i >= 0; i--) {
      const e = ctx.bus.recent[i];
      if (e.seq <= seq) break;
      if (e.src !== hostId) continue;
      if (e.tag === 'TOOL') out.tools.unshift(`${e.data?.tool || ''} ${JSON.stringify(e.data?.args || {})}`.slice(0, 120));
      if (e.tag === 'SAY') out.say.unshift(short(e.text, 160));
    }
    return out;
  }

  // the host's own tool call, exactly as the app relays Conn's (/api/tool): the voice channel, the host's id
  async function hostTool(name, args) {
    const v = voiceAction(name);
    ctx.state.counters.tools += 1; ctx.saveState();
    return doAction(ctx, v.action.name, v.spec.map ? v.spec.map(args) : args, { channel: 'voice', by: host(ctx.config).id, tool: name, reason: args?.reason || 'thin host' });
  }

  async function act(r, turn) {
    const done = [];
    for (const a of r.actions || []) {
      try {
        let args = {};
        if (a.name === 'hand_floor') args = { to: String(a.args?.to || '') };
        else if (a.name === 'set_view') args = { ...(a.args?.artifact ? { artifact: a.args.artifact } : {}), ...(a.args?.panel ? { panel: a.args.panel } : {}), reason: `${ctx.names.human} asked` };
        else if (a.name !== 'go_quiet') { done.push(`${a.name}: not a thin-host action`); continue; }
        const out = await hostTool(a.name, args);
        done.push(`${a.name}: ${out?.ok === false ? `refused (${short(out.note, 80)})` : 'done'}`);
      } catch (e) { done.push(`${a.name}: error (${short(e.message, 100)})`); }
    }
    if (r.say) {
      // never over the human's next turn, an agent with the floor, a waiting request, or quiet mode (unless named)
      if (latest > turn.seq) done.push('say: dropped (a newer turn)');
      else if (voiceGated(ctx)) done.push('say: held (the floor is not the host\'s)');
      else { done.push('say: spoken'); hostSay(ctx, r.say).catch((e) => ctx.bus.emit('system', 'ERROR', `thin host line: ${e.message}`)); }
    }
    return done;
  }

  async function run(mode, turn) {
    const t0 = performance.now();
    let r; let error = null;
    const fast = fastPath(turn.text, turn.state);
    if (fast) r = fast;
    else {
      const ac = new AbortController(); const limit = ctx.thinTimeoutMs ?? THIN_TIMEOUT_MS;
      const timer = setTimeout(() => ac.abort(), limit); timer.unref?.();
      try {
        const b = await ready(turn.state);
        r = await Promise.race([b.decide({ text: turn.text }, turn.state, { signal: ac.signal }),
          new Promise((_, reject) => ac.signal.addEventListener('abort', () => reject(new Error(`no decision in ${limit / 1000} s`)), { once: true }))]);
      } catch (e) { error = short(e.message || e, 200); r = { actions: [], say: null }; } finally { clearTimeout(timer); }
    }
    const ms = Math.round(performance.now() - t0);
    const cost = Number(r.cost_usd) || 0;
    const c = ctx.state.counters; const k = mode === 'live' ? 'thin_host' : 'thin_shadow';
    c[`${k}_turns`] = (c[`${k}_turns`] || 0) + 1;
    if (cost) { c[`${k}_usd`] = round((c[`${k}_usd`] || 0) + cost); c.cost_usd = round(c.cost_usd + cost, 1e5); }
    ctx.saveState();
    const decision = error ? 'error' : decisionOf(r, turn.state.crew || []);
    const executed = mode === 'live' && !error && ctx.live() ? await act(r, turn) : null;
    const conn = mode === 'shadow' ? connSoFar(turn.seq) : null;
    const what = error ? `error: ${error}` : `${decision}${r.say ? ` say "${short(r.say, 120)}"` : ''}`;
    const tail = mode === 'live' ? (executed?.length ? ` | ${executed.join('; ')}` : '')
      : ` | Conn so far: ${[...conn.tools, ...conn.say.map((s) => `"${short(s, 60)}"`)].join(' | ') || 'nothing'}`;
    const brainShown = r.rule ? `rule:${r.rule}` : brainName === 'given' ? 'given' : thinBrainOf(ctx.config);
    ctx.bus.emit(mode === 'live' ? host(ctx.config).id : 'system', 'THIN', `${mode}: ${what} | ${ms} ms${cost ? ` ~$${cost.toFixed(5)}` : ''} (${brainShown})${tail}`, {
      dur: `${ms}ms`,
      data: { mode, turn: { item_id: turn.item_id || null, seq: turn.seq, text: short(turn.text, 300) }, brain: brainShown, rule: r.rule || null,
        decision, actions: r.actions || [], say: r.say || null, words: wordsOf(r.say), ms, cost_usd: round(cost), usage: r.usage || null, error,
        ...(executed ? { executed } : {}), ...(conn ? { conn } : {}), totals: { [`${k}_usd`]: c[`${k}_usd`] || 0, [`${k}_turns`]: c[`${k}_turns`], cost_usd: c.cost_usd } },
    });
    return { mode, decision, r, ms, error, executed };
  }

  return {
    /** the state a brain sees for the turn about to be emitted (call before its STT event) */
    snapshot: () => ({ ...tracker.snapshot(), agenda_keeper: !!ctx.agendaKeeper?.on() }), // v1.15: agenda asks are the keeper's
    /** a completed human transcript: { text, item_id, seq, state }. Fire and forget; resolves when the THIN line is out. */
    onTurn(turn) {
      const mode = thinModeOf(ctx);
      if (!mode || !ctx.live() || !String(turn.text || '').trim()) return null;
      latest = Math.max(latest, turn.seq || 0);
      const p = run(mode, turn).catch((e) => { ctx.bus.emit('system', 'ERROR', `thin host: ${e.message}`); return null; });
      running.add(p); p.finally(() => running.delete(p));
      return p;
    },
    idle: () => Promise.all([...running]),
    /** B124: a turn that asks nothing new came (a consumed stop): a decision still running for an older turn says nothing */
    supersede: (seq) => { latest = Math.max(latest, seq || 0); },
    /** render the rule lines ahead (thin mode): the hearing check plays at once */
    prerender: () => { prerenderHostLine(ctx, HEARING_LINE).catch((e) => ctx.bus.emit('system', 'ERROR', `thin host: the hearing line was not rendered ahead: ${e.message}`)); },
    mode: () => thinModeOf(ctx),
    brainName: () => (given ? 'given' : thinBrainOf(ctx.config)),
    close: async () => { await Promise.all([...running]).catch(() => {}); await brain?.close?.(); },
  };
}

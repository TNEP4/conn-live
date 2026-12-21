#!/usr/bin/env node
// Host replay: an offline bench for thin-host brains (the 9 Dec host audit asked whether a cheap text model, or no
// model at all, can do what Conn does well: route by name, acknowledge in a few words, stay silent while an agent
// presents, never recap or answer for an agent).
//
//   node scripts/host-replay.mjs extract <session-dir>... --labels <labels.json> --out <turns.jsonl>
//   node scripts/host-replay.mjs dump <turns.jsonl>                       (one line a turn, for labelling)
//   node scripts/host-replay.mjs run <turns.jsonl> --brain <name> --out <results.jsonl> [--limit n]
//   node scripts/host-replay.mjs score <results.jsonl>... [--turns <turns.jsonl>] [--turns-per-hour n] [--md]
//   node scripts/host-replay.mjs shadow <session-dir> [--labels <labels.json>] [--md] [--all] [--json]
//       (after a live room: the THIN lines it logged, paired with what Conn did on the same turns; contract v1.8)
//
// Brains: rules, rules+, haiku (the claude CLI, kept warm), openai:<model> (Responses API, function tools).
// A replay set holds a session's words: write it outside the repo (the session folder), never commit it.
import fs from 'node:fs';
import path from 'node:path';
import { BRAINS, makeBrain, scoreTurn, wordsOf, roomTracker, decisionOf } from '../server/thin-host.mjs';

const ACTUAL_WINDOW_MS = 45_000; // Conn's reaction to a turn: its tool calls and lines up to the next turn, or this

const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };
// events.jsonl stores UTC; the sessions ran in Paris (CET, UTC + 1)
const local = (ts) => new Date(Date.parse(ts) + 3600_000).toISOString().slice(11, 19);

/** Every human turn of a session, with the room as it stood when the turn's transcript arrived. The state comes from
 *  roomTracker (server/thin-host.mjs), the same fold the live room runs on its bus. */
export function extract(dir, labels = {}) {
  const session = path.basename(dir);
  const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  const P = config.participants;
  const humanId = P.find((p) => p.kind === 'human')?.id;
  const hostP = P.find((p) => p.kind === 'voice');
  const events = readJsonl(path.join(dir, 'events.jsonl'));
  const tracker = roomTracker(() => config);
  const vadStop = new Map(); // item_id -> ts
  const turns = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i]; const d = e.data || {};
    if (e.tag === 'VAD' && e.src === humanId && /stopped/.test(e.text)) vadStop.set(d.item_id, e.ts);
    const text = e.tag === 'STT' && e.src === humanId ? String(d.text || e.text || '').trim() : '';
    if (!text) { tracker.apply(e); continue; }
    const state = tracker.snapshot(); // before the turn's own STT joins the last lines
    tracker.apply(e);
    const id = `${session}:${d.item_id || e.seq}`;
    turns.push({
      id, session, seq: e.seq, item_id: d.item_id || null, time: local(e.ts), ts: e.ts,
      vad_stop_ts: vadStop.get(d.item_id) || null,
      text,
      state,
      conn_actual: connActual(events, i, { humanId, hostId: hostP?.id }),
      ...(labels[id] ? { expect: labels[id] } : {}),
    });
  }
  return turns;
}

/** What came after a human turn: the host's tool calls and lines, and the room's own routing (a named address becomes
 *  a task), up to the next human turn or ACTUAL_WINDOW_MS */
export function connActual(events, i, { humanId, hostId }) {
  const t0 = Date.parse(events[i].ts);
  const actual = { tools: [], say: [], room_task: null };
  for (let j = i + 1; j < events.length; j++) {
    const f = events[j]; const dt = Date.parse(f.ts) - t0;
    if (dt > ACTUAL_WINDOW_MS || (f.tag === 'STT' && f.src === humanId)) break;
    if (f.src === hostId && f.tag === 'TOOL') actual.tools.push(`${f.data?.tool || ''} ${JSON.stringify(f.data?.args || {})}`.slice(0, 160));
    if (f.src === hostId && (f.tag === 'SAY' || f.tag === 'VOICE')) actual.say.push(clip(f.text, 200));
    if (f.src === humanId && f.tag === 'TASK' && dt < 3000 && !actual.room_task) actual.room_task = { to: f.data?.task?.to, ask: clip(f.data?.task?.ask, 120) };
  }
  return actual;
}

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; (o[k] = o[k] === undefined ? v : [].concat(o[k], v)); } else o._.push(a);
  }
  return o;
}

const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

async function runBrain(turnsFile, brainName, out, limit) {
  const turns = readJsonl(turnsFile).filter((t) => t.expect && !t.expect.skip).slice(0, limit || Infinity);
  const brain = await makeBrain(brainName);
  const w = fs.createWriteStream(out);
  let prevSession = null;
  try {
    for (const t of turns) {
      if (t.session !== prevSession) { await brain.reset?.(t.state); prevSession = t.session; }
      const t1 = performance.now();
      let r; let error = null;
      try { r = await brain.decide(t, t.state); } catch (e) { error = String(e.message || e); r = { actions: [], say: null }; }
      const ms = Math.round(performance.now() - t1);
      const score = scoreTurn(t, r);
      const row = { id: t.id, session: t.session, time: t.time, text: clip(t.text, 200), expect: t.expect, brain: brainName, out: { actions: r.actions, say: r.say }, ms, usage: r.usage || null, cost_usd: r.cost_usd ?? null, raw: r.raw ? clip(r.raw, 400) : undefined, error, ...score };
      w.write(`${JSON.stringify(row)}\n`);
      process.stderr.write(`${score.verdict === 'correct' ? '.' : score.harmful ? 'H' : 'x'}`);
    }
  } finally { await brain.close?.(); w.end(); process.stderr.write(`\n${brain.startup_ms?.length ? `process start and warm-up (not in any turn's latency): ${brain.startup_ms.join(', ')} ms\n` : ''}`); }
}

function score(files, { perHour, md, turns }) {
  const rows = files.flatMap(readJsonl);
  if (turns) { // re-score from the saved decisions (after a scorer change), with the labels in the turns file
    const byId = new Map(readJsonl(turns).map((t) => [t.id, t]));
    for (const r of rows) { const t = byId.get(r.id); if (t?.expect) Object.assign(r, { expect: t.expect }, scoreTurn(t, r.out)); }
  }
  const by = new Map();
  for (const r of rows) { if (!by.has(r.brain)) by.set(r.brain, []); by.get(r.brain).push(r); }
  const out = [];
  for (const [brain, rs] of by) {
    const n = rs.length;
    const correct = rs.filter((r) => r.verdict === 'correct').length;
    const harmful = rs.filter((r) => r.harmful).length;
    const words = rs.reduce((a, r) => a + wordsOf(r.out.say), 0);
    const spoke = rs.filter((r) => wordsOf(r.out.say) > 0).length;
    const ms = rs.filter((r) => !r.error).map((r) => r.ms);
    const cost = rs.reduce((a, r) => a + (r.cost_usd || 0), 0);
    const errors = rs.filter((r) => r.error).length;
    const routeRows = rs.filter((r) => r.expect.kind === 'route');
    const routeOk = routeRows.filter((r) => r.verdict === 'correct').length;
    const silentRows = rs.filter((r) => r.expect.kind === 'silent');
    const silentOk = silentRows.filter((r) => r.verdict === 'correct').length;
    out.push({ brain, n, accuracy: correct / n, harmful, harmful_rate: harmful / n, route: `${routeOk}/${routeRows.length}`, silent: `${silentOk}/${silentRows.length}`, words, spoke, p50: pct(ms, 50), p95: pct(ms, 95), cost_per_turn: cost / n, cost_per_hour: perHour ? (cost / n) * perHour : null, errors });
  }
  if (!md) { console.log(JSON.stringify(out, null, 2)); return out; }
  console.log('| Brain | Accuracy | Harmful | Routes right | Silent when it should be | Words spoken (turns with speech) | p50 | p95 | $ per hour |');
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const o of out) console.log(`| ${o.brain} | ${(o.accuracy * 100).toFixed(0)}% (${Math.round(o.accuracy * o.n)}/${o.n}) | ${o.harmful} (${(o.harmful_rate * 100).toFixed(0)}%) | ${o.route} | ${o.silent} | ${o.words} (${o.spoke}) | ${o.p50 == null ? '-' : `${o.p50} ms`} | ${o.p95 == null ? '-' : `${o.p95} ms`} | ${o.cost_per_hour == null ? '-' : `$${o.cost_per_hour.toFixed(3)}`} |`);
  return out;
}

// ---------- shadow: the live room's THIN decisions beside what Conn did (contract v1.8) ----------
/** Conn's reaction to a turn (conn_actual) as a decision: { actions, say }, the shape decisionOf reads */
export function connDecision(actual) {
  const actions = (actual?.tools || []).map((t) => {
    const i = t.indexOf(' ');
    const name = i < 0 ? t : t.slice(0, i);
    let a = {}; try { a = JSON.parse(t.slice(i + 1)); } catch { /* clipped */ }
    return { name, args: a };
  }).filter((a) => ['hand_floor', 'ask_agent', 'handoff', 'ask_director', 'go_quiet', 'set_view', 'end_session'].includes(a.name));
  return { actions, say: (actual?.say || []).join(' ') || null };
}

/** Every human turn of a session with its THIN decision (if any) and Conn's actual reaction, plus the totals */
export function shadowReport(dir, labels = {}) {
  const turns = extract(dir, labels);
  const events = readJsonl(path.join(dir, 'events.jsonl'));
  const thin = new Map();
  for (const e of events) if (e.tag === 'THIN' && e.data?.turn) thin.set(e.data.turn.item_id || `seq:${e.data.turn.seq}`, e);
  const rows = turns.map((t) => {
    const th = thin.get(t.item_id || `seq:${t.seq}`) || thin.get(`seq:${t.seq}`);
    const crew = t.state.crew || [];
    const holder = t.state.floor ? crew.find((c) => c.name === t.state.floor)?.id : null;
    const norm = (d) => (d === `route:${holder}` ? 'silent' : d); // handing the floor to its holder changes nothing
    const conn = connDecision(t.conn_actual);
    const connD = norm(decisionOf(conn, crew));
    const thinD = th ? (th.data.error ? 'error' : norm(th.data.decision)) : null;
    const row = { time: t.time, seq: t.seq, text: t.text, floor: t.state.floor, thin: th ? { mode: th.data.mode, decision: thinD, say: th.data.say, ms: th.data.ms, cost_usd: th.data.cost_usd, brain: th.data.brain, error: th.data.error, executed: th.data.executed } : null,
      conn: { decision: connD, tools: t.conn_actual.tools, say: t.conn_actual.say, words: wordsOf(conn.say), room_task: t.conn_actual.room_task },
      // live rows: the thin brain WAS the host, so there is no Conn to agree with (what it did is thin.executed)
      agree: th && th.data.mode === 'shadow' ? thinD === connD : null };
    if (t.expect && th) { row.label = t.expect; row.thin_score = scoreTurn(t, { actions: th.data.actions || [], say: th.data.say }).verdict; row.conn_score = scoreTurn(t, conn).verdict; }
    return row;
  });
  const withThin = rows.filter((r) => r.thin);
  const ms = withThin.filter((r) => !r.thin.error).map((r) => r.thin.ms);
  const cost = withThin.reduce((a, r) => a + (r.thin.cost_usd || 0), 0);
  const span = events.length ? (Date.parse(events.at(-1).ts) - Date.parse(events[0].ts)) / 3600e3 : 0;
  const count = (xs) => xs.reduce((m, x) => { const k = String(x).split(':')[0]; m[k] = (m[k] || 0) + 1; return m; }, {});
  const labelled = rows.filter((r) => r.thin_score);
  const shadow = withThin.filter((r) => r.thin.mode === 'shadow');
  const totals = {
    turns: rows.length, thin_lines: withThin.length, missing: rows.length - withThin.length, errors: withThin.filter((r) => r.thin.error).length,
    modes: count(withThin.map((r) => r.thin.mode)),
    shadow_lines: shadow.length, agree: shadow.filter((r) => r.agree).length, agree_rate: shadow.length ? shadow.filter((r) => r.agree).length / shadow.length : null,
    thin_decisions: count(withThin.map((r) => r.thin.decision)), conn_decisions: count(shadow.map((r) => r.conn.decision)),
    thin_words: withThin.reduce((a, r) => a + wordsOf(r.thin.say), 0), thin_spoke: withThin.filter((r) => wordsOf(r.thin.say)).length,
    conn_words: shadow.reduce((a, r) => a + r.conn.words, 0), conn_spoke: shadow.filter((r) => r.conn.words).length,
    p50_ms: pct(ms, 50), p95_ms: pct(ms, 95), thin_usd: Math.round(cost * 1e5) / 1e5,
    thin_usd_per_hour: span > 0.05 ? Math.round((cost / span) * 1e4) / 1e4 : null, hours: Math.round(span * 100) / 100,
    ...(labelled.length ? { labelled: labelled.length, thin_correct: labelled.filter((r) => r.thin_score === 'correct').length, thin_harmful: labelled.filter((r) => r.thin_score === 'harmful').length,
      conn_correct: labelled.filter((r) => r.conn_score === 'correct').length, conn_harmful: labelled.filter((r) => r.conn_score === 'harmful').length } : {}),
  };
  return { rows, totals };
}

function printShadow({ rows, totals }, { md = false, all = false } = {}) {
  const t = totals;
  const fmt = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ') || '-';
  const lines = [
    `Turns ${t.turns}, THIN lines ${t.thin_lines} (${fmt(t.modes)}), missing ${t.missing}, errors ${t.errors}`,
    `Agree with Conn (shadow turns): ${t.agree} of ${t.shadow_lines}${t.agree_rate == null ? '' : ` (${Math.round(t.agree_rate * 100)}%)`}`,
    `Thin decided: ${fmt(t.thin_decisions)}`,
    `Conn did (shadow turns): ${fmt(t.conn_decisions)}`,
    `Words spoken: thin ${t.thin_words} (${t.thin_spoke} turns), Conn ${t.conn_words} (${t.conn_spoke} shadow turns)`,
    `Decision latency: p50 ${t.p50_ms ?? '-'} ms, p95 ${t.p95_ms ?? '-'} ms; thin cost $${t.thin_usd}${t.thin_usd_per_hour == null ? '' : ` ($${t.thin_usd_per_hour} an hour over ${t.hours} h)`}`,
    ...(t.labelled ? [`Against the labels (${t.labelled} turns): thin ${t.thin_correct} right, ${t.thin_harmful} harmful; Conn ${t.conn_correct} right, ${t.conn_harmful} harmful`] : []),
  ];
  console.log(md ? lines.map((l) => `- ${l}`).join('\n') : lines.join('\n'));
  const shown = rows.filter((r) => r.thin && (all || r.agree === false || r.thin.error));
  if (!shown.length) return;
  console.log(md ? `\n| Time | Human said | Floor | Thin | ms | Conn did | Agree |\n|---|---|---|---|---|---|---|` : `\n${all ? 'Every turn' : 'Where they differ'}:`);
  for (const r of shown) {
    const thin = r.thin.error ? `error: ${r.thin.error}` : `${r.thin.decision}${r.thin.say ? ` "${clip(r.thin.say, 60)}"` : ''}`;
    const conn = r.thin.mode === 'live' ? `(thin host) ${(r.thin.executed || []).join('; ') || 'nothing'}`
      : `${r.conn.decision}${r.conn.tools.length ? ` [${r.conn.tools.map((x) => clip(x, 50)).join('; ')}]` : ''}${r.conn.say.length ? ` "${clip(r.conn.say.join(' '), 70)}"` : ''}`;
    const said = clip(r.text, 70).replace(/\|/g, '/');
    const agree = r.agree === null ? '-' : r.agree ? 'yes' : 'no';
    if (md) console.log(`| ${r.time} | ${said} | ${r.floor || '-'} | ${thin.replace(/\|/g, '/')} | ${r.thin.ms} | ${conn.replace(/\|/g, '/')} | ${agree} |`);
    else console.log(`${r.time} ${r.agree === null ? '-' : r.agree ? '=' : 'x'} [floor ${r.floor || '-'}] "${said}"\n      thin: ${thin} (${r.thin.ms} ms)\n      conn: ${conn}`);
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const o = args(rest);
  if (cmd === 'extract') {
    const labels = o.labels ? JSON.parse(fs.readFileSync(o.labels, 'utf8')).labels || {} : {};
    const all = o._.flatMap((d) => extract(path.resolve(d), labels));
    const text = all.map((t) => JSON.stringify(t)).join('\n') + '\n';
    if (o.out) fs.writeFileSync(o.out, text); else process.stdout.write(text);
    const labelled = all.filter((t) => t.expect).length;
    process.stderr.write(`${all.length} turns, ${labelled} labelled\n`);
  } else if (cmd === 'dump') {
    for (const t of readJsonl(o._[0])) {
      const s = t.state; const a = t.conn_actual;
      console.log(`${t.id.split(':')[1]} ${t.time} [floor ${s.floor || '-'}${s.quiet ? ' QUIET' : ''}${s.speaking.length ? ` speaking ${s.speaking}` : ''}${s.busy.length ? ` busy ${s.busy}` : ''} stage ${s.stage || '-'}] NIC: ${clip(t.text, 260)}\n    CONN: ${a.tools.map((x) => clip(x, 70)).join(' | ') || '-'} || ${a.say.map((x) => clip(x, 110)).join(' / ') || '-'}${a.room_task ? ` || ROOM->${a.room_task.to}` : ''}${t.expect ? `\n    LABEL: ${JSON.stringify(t.expect)}` : ''}`);
    }
  } else if (cmd === 'run') {
    await runBrain(o._[0], o.brain, o.out, o.limit ? Number(o.limit) : 0);
  } else if (cmd === 'score') {
    score(o._, { perHour: o['turns-per-hour'] ? Number(o['turns-per-hour']) : null, md: !!o.md, turns: o.turns });
  } else if (cmd === 'shadow') {
    const labels = o.labels ? JSON.parse(fs.readFileSync(o.labels, 'utf8')).labels || {} : {};
    const rep = shadowReport(path.resolve(o._[0]), labels);
    if (o.json) console.log(JSON.stringify(rep, null, 2)); else printShadow(rep, { md: !!o.md, all: !!o.all });
  } else {
    console.log(`usage: host-replay.mjs extract|dump|run|score|shadow ...\nbrains: ${BRAINS.join(', ')}, openai:<model>`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });

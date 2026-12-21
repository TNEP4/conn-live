#!/usr/bin/env node
// The agenda keeper on replayed turns (contract v1.15, B36/B37/B92). Two ways, both read only:
//
//   node scripts/agenda-replay.mjs [--brain gpt-6.1-terra|fake] [--runs N] [--json]
//     each case in test/fixtures/agenda-replay.json (made-up words: the agenda and the room's last lines when a human
//     turn arrived) goes through a keeper brain; the decision is checked against the accepted ones and the code's own
//     rules (refusal())
//   node scripts/agenda-replay.mjs --session <session folder> [--brain <model>] [--until HH:MM] [--json]
//     a whole recorded room (its events.jsonl), turn by turn, with the agenda kept by the keeper ALONE: the agenda
//     starts as the room opened with it, every change somebody else made during the call is ignored, and what the
//     keeper does is printed on the room's own clock. Nothing is written in the session.
//
// The default brain is the live one (openai:gpt-6.1-terra, the room's OpenAI key). npm test runs the cases and a small
// session on the fake brain (test/agenda-keeper.test.mjs); this script is the check on the real model.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeKeeper, refusal, roomLog, worthAsking, normalise, decisionOf, KEEPER_MAX_OPEN, KEEPER_LANDED_MS, DEFAULT_KEEPER_MODEL } from '../server/agenda-keeper.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FIXTURE = path.join(ROOT, 'test/fixtures/agenda-replay.json');
export const loadFixture = (f = FIXTURE) => JSON.parse(fs.readFileSync(f, 'utf8'));

const one = (d, a) => d.op === a.op && (a.item === undefined || d.item === a.item) && (a.asked === undefined || d.asked === a.asked) && (a.status === undefined || d.status === a.status);
// an accepted answer is one change, or a list of changes in order
const matches = (changes, a) => { const want = Array.isArray(a) ? a : a.op === 'none' ? [] : [a]; return want.length === changes.length && want.every((w, i) => one(changes[i], w)); };

/** One case through a brain: { id, decision (its first change), changes, ok, refused, ms, cost_usd } */
export async function replayCase(brain, fx, c) {
  const agenda = (c.agenda || fx.agenda).map((x) => ({ ...x, human: !!x.human }));
  const input = { human: fx.human, agenda, max: c.max || KEEPER_MAX_OPEN, lines: c.lines || [] };
  const t0 = performance.now();
  const d = await brain.decide({ text: c.turn }, input);
  const ms = Math.round(performance.now() - t0);
  const { changes } = decisionOf(d);
  // rate limits off: one turn alone
  const refused = changes.map((x) => refusal({ ...x, asked: true }, { agenda, max: input.max, sources: [...input.lines, c.turn] })).find(Boolean) || null;
  const first = changes[0] || { ...normalise({}), reason: d.reason };
  return { id: c.id, decision: { op: first.op, item: first.item, text: first.text, status: first.status, outcome: first.outcome, asked: first.asked, reason: first.reason }, changes, ok: c.accept.some((a) => matches(changes, a)), refused, ms, cost_usd: d.cost_usd || 0, usage: d.usage || null };
}

/** A whole session through a brain -> { turns, asked, steps: [{ at, turn, changes: [{ ...change, result }], ms, cost }], agenda } */
export async function replaySession(brain, events, config, { until = null, agenda: start = null, onStep = null } = {}) {
  const P = config.participants || [];
  const kindOf = (id) => P.find((p) => p.id === id)?.kind || null;
  const nameOf = (id) => P.find((p) => p.id === id)?.name || id;
  const human = nameOf(P.find((p) => p.kind === 'human')?.id || 'human');
  const max = config.meeting?.agenda_max || KEEPER_MAX_OPEN;
  // the agenda the room opened with: the last one on the record before he spoke, else the first one there is
  const talk = events.findIndex((e) => e.tag === 'STT' && kindOf(e.src) === 'human');
  const has = (e) => e.tag === 'AGENDA' && e.data?.items;
  const first = events.slice(0, Math.max(0, talk)).findLast(has) || events.find(has);
  const agenda = (start || (first?.data.items || []).filter((x) => first.src !== 'system' || x.id !== first.data.item?.id)).map((x) => ({ id: x.id, text: x.text, status: 'next', outcome: '' }));
  const log = roomLog({ nameOf, kindOf });
  const mine = new Set(); const left = new Map(); let lastChange = -Infinity; let lastStart = -Infinity; let pending = null;
  const out = { turns: 0, asked: 0, steps: [], agenda };
  async function judge(text, at, lines) {
    out.asked += 1; pending = null;
    const input = { human, agenda: agenda.map((x) => ({ ...x })), max, lines };
    const t0 = performance.now();
    const d = await brain.decide({ text }, input);
    const step = { at: new Date(at).toISOString(), turn: text, reason: d.reason, ms: Math.round(performance.now() - t0), cost_usd: d.cost_usd || 0, changes: [] };
    const rules = { max, mine, sinceChange: at - lastChange, sinceStart: at - lastStart, left: new Map([...left].map(([k, v]) => [k, at - v])), sources: [...lines, text] };
    for (const x of decisionOf(d).changes) {
      const why = refusal(x, { ...rules, agenda });
      step.changes.push({ ...x, result: why ? `skipped: ${why}` : 'done' });
      if (why) continue;
      if (x.op === 'start') lastStart = at; else if (!['close', 'reopen'].includes(x.op)) lastChange = at;
      const now = agenda.find((i) => i.status === 'now'); const it = agenda.find((i) => i.id === x.item);
      if (x.op === 'add') agenda.push({ id: Math.max(0, ...agenda.map((i) => i.id)) + 1, text: x.text, status: x.status || 'next', outcome: '' });
      if (x.op === 'reword') it.text = x.text;
      if (x.op === 'park') it.status = 'parked';
      if (x.op === 'close') { Object.assign(it, { status: 'done', outcome: x.outcome }); mine.add(it.id); }
      if (['start', 'reopen'].includes(x.op)) it.status = 'now';
      const on = x.op === 'add' ? (x.status === 'now' ? agenda.at(-1) : now) : agenda.findLast((i) => i.status === 'now' && i !== now) || agenda.find((i) => i.status === 'now');
      if (now && on !== now) { if (now.status === 'now') now.status = 'next'; left.set(now.id, at); }
      log.apply({ ts: step.at, tag: 'AGENDA', src: 'system', text: `${x.op} ${it?.id ?? agenda.at(-1).id}: ${(it || agenda.at(-1)).text}${x.outcome ? ` -> ${x.outcome}` : ''}` });
    }
    out.steps.push(step); onStep?.(step, agenda);
  }
  for (const e of events) {
    const at = Date.parse(e.ts);
    if (until && at > until) break;
    if (pending && at >= pending) await judge('', pending, log.tail(pending));
    if (e.tag === 'AGENDA') continue; // only the keeper's own
    const text = e.tag === 'STT' && kindOf(e.src) === 'human' ? String(e.data?.text || e.text || '').trim() : '';
    if (text) {
      out.turns += 1;
      const lines = log.tail(at);
      log.apply(e);
      if (worthAsking(text, lines, human)) await judge(text, at, lines);
      continue;
    }
    log.apply(e);
    const t = e.tag === 'TASK' ? e.data?.task : null;
    if (t?.status === 'delivered' && !t.private && !t.bench && !t.context?.bench && ['human', 'voice'].includes(kindOf(t.from))) pending = at + KEEPER_LANDED_MS;
  }
  return out;
}

const hm = (iso) => new Date(iso).toTimeString().slice(0, 8);
const cut = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 3)}...` : String(s));

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, dflt) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : dflt; };
  const brainName = opt('--brain', DEFAULT_KEEPER_MODEL); const runs = Number(opt('--runs', 1)) || 1;
  const brain = makeKeeper(brainName);
  const dir = opt('--session', null);
  if (dir) {
    const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    const u = opt('--until', null);
    const until = u ? new Date(events.find((e) => e.tag === 'STT')?.ts || events[0].ts).setHours(...u.split(':').map(Number), 0, 0) : null;
    const show = (s) => { for (const x of s.changes) console.log(`${hm(s.at)} ${x.result === 'done' ? x.op.toUpperCase().padEnd(6) : `(${x.op})`.padEnd(6)} ${x.item ?? ''} ${x.outcome || x.text || ''}${x.asked ? ' (asked)' : ''}${x.result === 'done' ? '' : ` | ${x.result}`} | ${s.turn ? cut(x.reason, 100) : `work landed: ${cut(x.reason, 90)}`}`); };
    const r = await replaySession(brain, events, config, { until, onStep: args.includes('--json') ? null : show });
    if (args.includes('--json')) { console.log(JSON.stringify(r, null, 2)); return; }
    const all = r.steps.flatMap((s) => s.changes); const done = all.filter((x) => x.result === 'done');
    const ms = r.steps.map((s) => s.ms).sort((a, b) => a - b);
    console.log(`\n${r.turns} turns, ${r.asked} model calls, ${done.length} changes made (${all.length - done.length} refused by the rules); median ${ms[Math.floor(ms.length / 2)]} ms; ~$${r.steps.reduce((n, s) => n + s.cost_usd, 0).toFixed(4)}\n`);
    for (const x of r.agenda) console.log(`${x.id}. [${x.status}] ${x.text}${x.outcome ? `\n     -> ${x.outcome}` : ''}`);
    return;
  }
  const fx = loadFixture();
  const out = [];
  for (let r = 0; r < runs; r++) for (const c of fx.cases) out.push({ run: r + 1, ...(await replayCase(brain, fx, c)) });
  if (args.includes('--json')) { console.log(JSON.stringify(out, null, 2)); return; }
  for (const o of out) {
    const said = o.changes.map((d) => `${d.op}${d.item ? ` ${d.item}` : ''}${d.status ? ` [${d.status}]` : ''}${d.asked ? ' (asked)' : ''}${d.outcome || d.text ? ` "${d.outcome || d.text}"` : ''}`).join(' + ') || 'none';
    console.log(`${o.ok ? 'PASS' : 'FAIL'} ${o.id.padEnd(24)} ${said}${o.refused ? ` | code refuses: ${o.refused}` : ''} | ${o.ms} ms ~$${o.cost_usd.toFixed(5)} | ${o.decision.reason}`);
  }
  const pass = out.filter((o) => o.ok).length; const cost = out.reduce((n, o) => n + o.cost_usd, 0);
  const ms = out.map((o) => o.ms).sort((a, b) => a - b);
  const tok = out.reduce((n, o) => n + (o.usage?.input || 0), 0) / out.length;
  const none = (id) => fx.cases.find((c) => c.id === id).accept.every((a) => a.op === 'none');
  console.log(`\n${pass}/${out.length} accepted on ${brainName}; harmful (a change where none was right): ${out.filter((o) => !o.ok && o.changes.length && none(o.id)).length}; ` +
    `median ${ms[Math.floor(ms.length / 2)]} ms, max ${ms.at(-1)} ms; ~$${(cost / out.length).toFixed(6)} a call (${Math.round(tok)} input tokens)`);
  if (pass < out.length) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e.message); process.exit(1); });

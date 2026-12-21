// Meeting discipline (the design notes; 10 Dec test: "keep the time, clear agenda, invest the time
// properly ... very clear outcomes or next steps in clean deliverables"). Three things a good human meeting has and the
// room did not:
// 1. A time budget for the session, and a plan per agenda item: planned share, time spent, the item on now.
// 2. A sense of time in the room: one compact, byte-stable line in the host's "Right now" (clock times only, so the
//    realtime prompt cache holds), a silent [TIME] context item every few minutes, and a nudge at a few thresholds
//    (half time, ten minutes left, wrap-up, the end, an item past its share) that the host turns into one line at the
//    next natural pause. The director sees the same as TIME lines in the feed and `time` in room.status.
// 3. Outcomes: an item closes with a decision, next steps and owners (agenda.close); the outcome is read back in one
//    line and the human confirms or corrects it; at room.end (and on request) outcomes.md is written: decisions, next
//    steps with owners, artifacts made, open questions, time spent against plan. Spend is not here: the usage ledger
//    gets a silent usage.snapshot at each close, and its own report and Telemetry show it.
//
// State lives in state.json `meeting` { budget_min, set_by, set_at, shares, spent, now, nudged, outcomes }.
import { err } from './store.mjs';
import { oneLine } from './bus.mjs';
import { isQuiet, humanTalking } from './floor.mjs';

export const OUTCOMES_FILE = 'outcomes.md';
export const TICK_MS = 15_000;
export const QUIET_TICK_MIN = 5; // a silent [TIME] item for the host this often (minutes), so "how long left?" has an answer
export const BUDGET_MAX = 480;
export const LINE_GATE_MS = 2 * 60_000; // B120 (c): an agent's line out this long no longer holds a nudge
export const NUDGE_WAIT_MS = 3 * 60_000; // a nudge waits this long for the floor to be free, then lands as context only
// B240 (17 Dec, Test 5, 13:51:48): the over-time nudge landed a second after the human asked "what about Codex now?": Conn
// answered him with "We're at time. Wrap up now, or take ten more minutes?", then said it again. A nudge waits while he
// talks and this long after his last words: his answer comes first, then the nudge, once
export const NUDGE_AFTER_HUMAN_MS = 10_000;
export const NUDGE_SAID_MS = 30_000; // B188: a nudge asked aloud is said by the host within this, or it was swallowed
/** B188: the words that show a nudge of this kind was said aloud */
export const nudgeWords = (kind) => (String(kind).startsWith('over:') ? /\b(?:past the time|over (?:time|the plan|its time)|keep (?:digging|going)|move on)\b/i
  : kind === 'half' ? /\bhalf[- ]?(?:time|way)\b/i : kind === 'end' ? /\b(?:at time|out of time|time'?s up|ten more minutes|budget is used)\b/i
    : /\b(?:minutes? left|wrap(?:ping)? up|time to wrap)\b/i);
const MIN = 60_000;

const pad = (n) => String(n).padStart(2, '0');
const clock = (ms) => { const t = new Date(ms); return Number.isNaN(t.getTime()) ? '?' : `${pad(t.getHours())}:${pad(t.getMinutes())}`; };
const mins = (ms) => Math.max(0, Math.round(ms / MIN));
const words = (n) => (['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][n] ?? String(n));
const short = (s, n = 48) => { const t = oneLine(s, 400); return t.length > n ? `${t.slice(0, n - 3).trimEnd()}...` : t; };
const label = (it) => `${it.id}. ${short(it.text.split(':')[0], 40)}`;
const cleanStep = (s) => ({ step: oneLine(s.step ?? s.what ?? '', 300), ...(s.owner ? { owner: oneLine(s.owner, 60) } : {}), ...(s.due ? { due: oneLine(s.due, 40) } : {}) });

/** One line for an outcome: what the agenda and a read-back say. */
export function outcomeLine(o) {
  if (!o) return '';
  const next = (o.next_steps || []).filter((s) => s.step).map((s) => `${s.step}${s.owner ? ` (${s.owner}${s.due ? `, ${s.due}` : ''})` : ''}`);
  const parts = [o.decision && `Decision: ${o.decision}`, next.length && `Next: ${next.join('; ')}`, !o.decision && !next.length && o.outcome, o.open_question && `Open: ${o.open_question}`].filter(Boolean);
  return oneLine(parts.join('. ').replace(/\.\./g, '.'), 600);
}

// ---------- B64 (10 Dec round 4): decisions made in the chat, and items that hold two questions ----------
// "Decision: mobile first" (the director, in the chat) and Neon's recommendation for Ben never reached outcomes.md,
// which only read agenda closes. A labelled line in the chat, from anyone, is harvested: "Decision:" is decided;
// "Recommendation:" (or "I recommend ...", "My take ...:") from an agent is proposed. "Correction:" after its own
// author's decision replaces it.
const LABEL = /(?:^|[.!?]\s+)(decision|decided|correction|recommendation|my recommendation|recommended|proposal|my take(?: for [^:]{1,40})?)\s*:\s*(.+)$/i;
const I_RECOMMEND = /(?:^|[.!?]\s+)(I (?:would |strongly )?recommend\b.+)$/i;
const plain = (s) => String(s || '').replace(/\*\*|__|`/g, '').replace(/^\s*(?:[-*>]|\d+\.)\s+/, '').replace(/^_+|_+$/g, '').trim();
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** chat messages -> [{ kind: 'decided' | 'proposed', who, at, text, corrected? }], oldest first, deduped */
export function harvestDecisions(msgs, { isAgent = () => false, since = 0 } = {}) {
  const out = [];
  for (const m of msgs || []) {
    if (!m || m.private || !m.text || (since && Date.parse(m.time || 0) < since)) continue;
    for (const raw of String(m.text).split('\n')) {
      const line = plain(raw);
      let kind = null; let text = '';
      const l = line.match(LABEL);
      if (l) {
        const label = l[1].toLowerCase(); text = l[2];
        if (label === 'decision' || label === 'decided') kind = 'decided';
        else if (label === 'correction') {
          const mine = [...out].reverse().find((x) => x.kind === 'decided' && x.who === m.who);
          if (mine) { Object.assign(mine, { text: oneLine(text, 300), at: m.time, corrected: true }); }
          continue;
        } else if (isAgent(m.who)) kind = 'proposed';
      } else {
        const r = line.match(I_RECOMMEND);
        if (r && isAgent(m.who)) { kind = 'proposed'; text = r[1]; }
      }
      text = oneLine(text, 300).replace(/^["']|["']$/g, '');
      if (!kind || text.split(/\s+/).length < 2) continue;
      if (out.some((x) => norm(x.text) === norm(text))) continue;
      out.push({ kind, who: m.who, at: m.time, text });
    }
  }
  return out;
}

const STOP = new Set(['what', 'that', 'this', 'with', 'from', 'then', 'them', 'they', 'their', 'there', 'about', 'which', 'when', 'where', 'looks', 'like', 'today', 'answer', 'question', 'should', 'would', 'could', 'into', 'have', 'does', 'make', 'whether', 'how', 'and', 'the', 'for', 'our', 'out']);
/** An agenda item's questions: "X, then Y" (or "X? Y?") is two; most items are one. */
export function itemQuestions(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const parts = t.split(/(?:[,;:]\s*|\s+)(?:and\s+)?then\s+|\?\s+(?=\S)/i).map((x) => x.trim().replace(/[?.]+$/, '')).filter((x) => x.split(' ').length >= 2);
  return parts.length > 1 ? parts : [t];
}
const keyWords = (s) => (String(s).match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) || []).filter((w) => (w.length >= 4 || /^\p{Lu}/u.test(w)) && w.length >= 3 && !STOP.has(w.toLowerCase())).map((w) => w.toLowerCase().slice(0, 5));
/** The parts of an item the outcome text does not touch (no key word in common), when it touches at least one. */
export function unansweredParts(itemText, outcomeText) {
  const parts = itemQuestions(itemText);
  if (parts.length < 2) return [];
  const said = norm(outcomeText).split(' ').map((w) => w.slice(0, 5));
  const has = (p) => keyWords(p).some((k) => said.includes(k));
  const miss = parts.filter((p) => !has(p));
  return miss.length && miss.length < parts.length ? miss : [];
}

/** B183 (16 Dec, Test 2): config.json's meeting.budget_min went from 10 to 5 before a restart, and the clock still said
 *  "of 10": the budget was taken from the config only on a room's very first start, then kept in state.json for good.
 *  Now the config is the source of truth for what it last said: on every start, a config budget that differs from the
 *  one it gave last time (st.config_budget; for an older state, the budget the config set) replaces the room's; a
 *  budget set in the room (the voice, the human, the director) survives a restart while the config is unchanged. */
export function configBudget(ctx, st) {
  const raw = ctx.config.meeting?.budget_min;
  const cfg = Number.isInteger(raw) && raw > 0 ? Math.min(BUDGET_MAX, raw) : null;
  const last = st.config_budget !== undefined ? st.config_budget : st.set_by === 'config' ? st.budget_min ?? null : undefined;
  const fresh = st.budget_min === undefined;
  const changed = last === undefined ? false : last !== cfg; // (an older room set in the room, never by the config: kept)
  st.config_budget = cfg;
  // (review: the config's budget removed or set to 0: a clock the config set stops; one set in the room stays)
  if (!cfg && changed && last && st.set_by === 'config' && st.budget_min === last) {
    Object.assign(st, { budget_min: null, set_by: 'config', set_at: new Date(ctx.now()).toISOString(), shares: {} });
    ctx.saveState?.();
    return true;
  }
  if (!cfg || !(fresh || changed) || st.budget_min === cfg) return false;
  const was = st.budget_min || 0;
  Object.assign(st, { budget_min: cfg, set_by: 'config', set_at: new Date(ctx.now()).toISOString() });
  if (cfg > was) for (const k of ['half', 'ten', 'wrap', 'end']) delete st.nudged?.[k]; // a later end re-arms the nudges ahead
  ctx.saveState?.();
  return true;
}

export function createMeeting(ctx) {
  const st = (ctx.state.meeting ||= {});
  st.shares ||= {}; st.spent ||= {}; st.nudged ||= {}; st.outcomes ||= {};
  configBudget(ctx, st);
  let timer = null; let pending = null; let lastQuiet = 0;
  const now = () => ctx.now();
  // this call's clock: from the join that started it (a reopened room starts a new call), else the room's first start
  const startedMs = () => { const v = ctx.state.call_started_at || ctx.state.started_at; return v ? Date.parse(v) : null; };
  const endMs = () => (ctx.state.ended ? Date.parse(ctx.state.ended) : now());
  const items = () => ctx.agenda?.list?.() || [];
  const save = () => ctx.saveState?.();
  const host = () => ctx.config.participants.find((p) => p.kind === 'voice' && (p.host || p.role === 'host')) || ctx.config.participants.find((p) => p.kind === 'voice');

  // ---------- the clock ----------
  const elapsed = (t = endMs()) => { const s = startedMs(); return s ? Math.max(0, t - s) : 0; };
  // time on an item: what was banked, plus the run since it became `now` (never before the human joined)
  const spentOf = (id, t = endMs()) => {
    let ms = st.spent[id] || 0;
    const s = startedMs();
    if (s && st.now?.id === String(id)) ms += Math.max(0, t - Math.max(st.now.since, s));
    return ms;
  };
  // planned minutes per item: an explicit share, else an equal split of what the explicit shares leave (parked items
  // get no plan). Stable while the budget and the agenda do not change, so the line built from it is byte-stable.
  const planned = () => {
    const out = {};
    if (!st.budget_min) return out;
    const list = items().filter((it) => it.status !== 'parked');
    const fixed = list.filter((it) => st.shares[it.id] > 0);
    const rest = list.filter((it) => !(st.shares[it.id] > 0));
    const left = Math.max(0, st.budget_min - fixed.reduce((n, it) => n + st.shares[it.id], 0));
    for (const it of fixed) out[it.id] = st.shares[it.id];
    for (const it of rest) out[it.id] = Math.max(1, Math.round(left / rest.length));
    return out;
  };

  /** The state the app ticks from (SSE `meeting`, the snapshot) and room.status reads. */
  function snapshot() {
    const plan = planned();
    return {
      budget_min: st.budget_min || null, set_by: st.set_by || null, started_at: ctx.state.call_started_at || ctx.state.started_at || null, ended_at: ctx.state.ended || null,
      now: st.now ? { id: st.now.id, since: new Date(Math.max(st.now.since, startedMs() || st.now.since)).toISOString() } : null,
      items: items().map((it) => ({ id: it.id, planned_min: plan[it.id] ?? null, spent_ms: spentOf(it.id, st.now?.id === String(it.id) ? Math.max(st.now.since, startedMs() || 0) : endMs()) })),
      outcomes: Object.fromEntries(Object.entries(st.outcomes).map(([k, o]) => [k, { ...o, line: outcomeLine(o) }])),
    };
  }
  /** For room.status and the director: where the time stands now, in one line. */
  function status(t = now()) {
    const plan = planned();
    const e = elapsed(Math.min(t, endMs()));
    const cur = items().find((it) => it.status === 'now');
    const open = items().filter((it) => it.status === 'now' || it.status === 'next');
    const parts = [];
    if (st.budget_min) {
      const left = st.budget_min * MIN - e;
      parts.push(startedMs() ? `${left >= 0 ? `${mins(left)} min left` : `${mins(-left)} min over`} of ${st.budget_min} (${mins(e)} spent)` : `${st.budget_min} min budget, not started`);
    } else parts.push(startedMs() ? `${mins(e)} min in, no budget set` : 'no budget set, not started');
    if (cur) parts.push(`on ${label(cur)} ${mins(spentOf(cur.id, t))}${plan[cur.id] ? `/${plan[cur.id]}` : ''} min`);
    if (open.length) parts.push(`${open.length} open`);
    return { line: parts.join('; '), budget_min: st.budget_min || null, elapsed_min: mins(e), left_min: st.budget_min ? Math.round((st.budget_min * MIN - e) / MIN) : null, now: cur?.id ?? null, open: open.map((it) => it.id) };
  }

  /** The host's "Right now" line: clock times only (no "12 min left"), so it is byte-identical until something changes. */
  function line() {
    const s = startedMs();
    if (!st.budget_min && !st.now) return '';
    const plan = planned();
    const cur = items().find((it) => it.status === 'now');
    const after = items().filter((it) => it.status === 'next').slice(0, 4);
    const b = st.budget_min ? (s ? `Time: ${st.budget_min} min budget, ${clock(s)} to ${clock(s + st.budget_min * MIN)}.` : `Time: ${st.budget_min} min budget, from when ${ctx.names.human} joins.`) : 'Time: no budget set.';
    const c = cur ? ` On ${label(cur)}${st.now?.id === String(cur.id) && s ? ` since ${clock(Math.max(st.now.since, s))}` : ''}${plan[cur.id] ? `, planned ${plan[cur.id]} min` : ''}.` : '';
    const n = after.length ? ` Next: ${after.map((it) => `${label(it)}${plan[it.id] ? ` (${plan[it.id]} min)` : ''}`).join(', ')}.` : '';
    return `- ${b}${c}${n} [TIME] items tell you the clock; never announce time unprompted except on a [TIME] nudge, and never inside an answer to a question.`;
  }

  // ---------- B219: an over-time note whose item is no longer current is dropped ----------
  // 17 Dec, Test 4, 12:15:55: "Actions has run 2 min against a plan of 2" was asked aloud; at 12:15:57 Conn closed Actions
  // and opened item 3, and at 12:16:02 it still said "We've hit the time limit for actions. Keep digging or move on?".
  // When the item stops being now, a nudge about it not yet said is dropped: one still waiting for the floor is never
  // delivered, one the host has is withdrawn by a context line (it lands before the reply to the tool call that closed
  // the item), and a thin host's clip not yet played is cancelled.
  const overNotes = new Map(); // item id -> { kind, what, url }
  function retractOver(id) {
    const kind = `over:${id}`;
    const it = items().find((x) => String(x.id) === String(id));
    const name = it ? label(it) : `item ${id}`;
    const now_ = it?.status === 'done' ? 'closed' : it?.status === 'parked' ? 'parked' : 'no longer the current item';
    if (pending?.kind === kind) {
      pending = null;
      ctx.bus.emit('system', 'TIME', `${name} ${now_}: its time note was dropped before it was said (B219)`, { data: { kind, dropped: true, stale: true } });
      return;
    }
    const n = overNotes.get(id);
    if (!n) return;
    const a = awaiting.get(kind);
    const withdraw = () => {
      if (overNotes.get(id) !== n) return;
      overNotes.delete(id);
      n.retracted = true;
      const w = awaiting.get(kind);
      if (w) { w.done = true; clearTimeout(w.timer); clearTimeout(w.candidate?.timer); awaiting.delete(kind); }
      ctx.bus.emit('system', 'TIME', `${n.what}: dropped, ${name} is ${now_} (B219)`, { data: { kind, dropped: true, stale: true } });
      if (n.url) cancelNudgeClip(n.url);
      if (!ctx.hostThin) {
        try { ctx.inject(ctx.sysItem(`[TIME] ${clock(now())}: ${name} is ${now_}, so the time note about it no longer applies. Say nothing about its time.`), 'no'); } catch { /* no voice */ }
      }
    };
    // a reply that matched it is only a candidate until its PREEMPT window passes: if that reply turns out unheard
    // (drop), the note is withdrawn then (review of B219)
    if (a?.candidate) { a.withdraw = withdraw; return; }
    withdraw();
  }
  function cancelNudgeClip(url) { try { ctx.bus.push('walkthrough', { walkthrough: ctx.walk?.state?.() || null, cancel: url }); } catch { /* no app */ } }

  // ---------- the agenda moves: bank the time of the item that stops being now ----------
  function agendaChanged() {
    const cur = items().find((it) => it.status === 'now');
    const id = cur ? String(cur.id) : null;
    if ((st.now?.id ?? null) === id) return;
    const t = now();
    if (st.now) retractOver(st.now.id); // B219: a time note about the item that stops being now no longer applies
    if (st.now) st.spent[st.now.id] = spentOf(st.now.id, t);
    st.now = id ? { id, since: t } : null;
    save();
    push();
  }
  const push = () => { ctx.bus.push('meeting', snapshot()); ctx.memory?.refresh?.('time'); };

  // ---------- the budget ----------
  function setBudget({ minutes, add, shares } = {}, by) {
    if (minutes === undefined && add === undefined && !shares) throw err(400, 'give minutes (the total), add (minutes more, or fewer when negative) or shares');
    const was = st.budget_min || 0;
    let next = minutes !== undefined ? minutes : was + (add || 0);
    if (minutes === 0) next = 0;
    if (!Number.isFinite(next) || next < 0 || next > BUDGET_MAX) throw err(400, `the budget must be 0 to ${BUDGET_MAX} minutes`);
    if (add !== undefined && !was && minutes === undefined) throw err(400, 'no budget yet: set one with minutes');
    for (const s of shares || []) {
      const it = ctx.agenda.find(s.item);
      if (s.minutes > 0) st.shares[it.id] = Math.round(s.minutes); else delete st.shares[it.id];
    }
    st.budget_min = Math.round(next) || null;
    Object.assign(st, { set_by: by, set_at: new Date(now()).toISOString() });
    // thresholds already passed stay passed; moving the end later re-arms the ones now ahead
    if (st.budget_min > was) for (const k of ['half', 'ten', 'wrap', 'end']) delete st.nudged[k];
    if (!st.budget_min) st.shares = {};
    save();
    const s = status();
    ctx.bus.emit(by, 'TIME', st.budget_min ? `budget ${was && was !== st.budget_min ? `${was} -> ` : ''}${st.budget_min} min: ${s.line}` : 'no time budget', { data: { kind: 'budget', budget_min: st.budget_min, was: was || null, shares: { ...st.shares }, by } });
    push();
    sweep({ silent: true });
    return { ok: true, budget_min: st.budget_min, planned: planned(), time: s.line, note: 'Say nothing about it unless asked; the clock is on screen.' };
  }

  // ---------- nudges ----------
  // which thresholds the clock has crossed: half time, ten minutes left (a quarter of a short budget), the wrap-up
  // (the last tenth, at least 3 min), the end; and the current item past its planned share
  function due(t = now()) {
    if (!st.budget_min || !startedMs() || !ctx.live?.()) return [];
    const B = st.budget_min * MIN; const e = elapsed(t); const left = B - e;
    const out = [];
    const ten = Math.min(10, Math.round(st.budget_min / 4)) * MIN;
    const wrap = Math.max(3 * MIN, Math.round(B / 10));
    if (left <= 0) out.push('end');
    else if (left <= wrap) out.push('wrap');
    else if (left <= ten && ten > wrap) out.push('ten');
    else if (e >= B / 2 && st.budget_min >= 20) out.push('half');
    const cur = items().find((it) => it.status === 'now');
    const plan = planned();
    if (cur && plan[cur.id] >= 2 && spentOf(cur.id, t) > plan[cur.id] * MIN && !st.nudged[`over:${cur.id}`]) out.push(`over:${cur.id}`);
    return out.filter((k) => !st.nudged[k]);
  }
  const ORDER = ['end', 'wrap', 'ten', 'half'];
  function compose(kind, t = now()) {
    const s = status(t); const h = ctx.names.human;
    const open = items().filter((it) => it.status === 'now' || it.status === 'next');
    const cur = items().find((it) => it.status === 'now');
    const plan = planned();
    const left = s.left_min;
    const openTxt = open.length ? `${words(open.length)} item${open.length === 1 ? '' : 's'} open` : 'the agenda is done';
    const curName = cur ? short(cur.text.split(':')[0], 30).toLowerCase() : '';
    let say; let what;
    if (kind.startsWith('over:')) {
      what = `${label(cur)} has run ${mins(spentOf(cur.id, t))} min against a plan of ${plan[cur.id]}`;
      say = `We're past the time for ${curName}. Keep digging or move on?`;
    } else if (kind === 'half') { what = `half time: ${left} min left, ${openTxt}`; say = `Half time, ${openTxt}.${cur ? ` Still on ${curName}.` : ''}`; } else if (kind === 'ten') { what = `${left} min left, ${openTxt}`; say = `${words(left)[0].toUpperCase()}${words(left).slice(1)} minutes left, ${openTxt}${cur ? `: dig into ${curName} or move on?` : '.'}`; } else if (kind === 'wrap') { what = `${left} min left: time to wrap up`; say = `${left} minutes left. Shall we wrap up: outcomes and next steps?`; } else { what = `the budget is used up (${st.budget_min} min)`; say = `We're at time. Wrap up now, or take ten more minutes?`; }
    return { what, say, line: s.line, h, cur };
  }
  // gated: an agent holds the floor or presents, or a request waits; the host waits for a free floor (at most
  // NUDGE_WAIT_MS), then the nudge lands as context only. Quiet: context only, at once.
  // B120 (c), 12 Dec 09:20:17: the half-time notice landed while Claude's answer was being made, and Conn wove it into
  // the answer to that question. It also waits while a line of the director or an agent is queued for the floor, being
  // rendered, or sent and not yet played.
  // (a clip whose fate never came, a tab gone: it stops counting after LINE_GATE_MS, the length of a long line and its wait)
  const linesWaiting = (t = Date.now()) => (ctx.floorRequests?.length || 0) > 0 || (ctx.sayChains?.size || 0) > 0
    || [...(ctx.liveClips?.values() || [])].some((l) => t - (l.at || 0) < LINE_GATE_MS);
  const humanWaits = (t = Date.now()) => humanTalking(ctx, t) || (!!ctx.lastHuman?.at && t - ctx.lastHuman.at < NUDGE_AFTER_HUMAN_MS);
  const gated = () => !!ctx.floor || linesWaiting() || humanWaits() || !!(ctx.walk?.state?.() && !['done', 'stopped'].includes(ctx.walk.state().status));
  function deliver(kind, { silent = false } = {}) {
    const c = compose(kind);
    const quiet = isQuiet(ctx);
    const speak = !silent && !quiet && ctx.config.meeting?.nudges !== false;
    // B188 (16 Dec 21:18:22): the over-time nudge was logged spoken: true, but another reply (muted) took it and it was
    // never said. It is asked now (asked: true, spoken: false); a later TIME line says whether the host said it
    ctx.bus.emit('system', 'TIME', `${c.what} (${c.line})${speak ? '' : ' (context only)'}`, { data: { kind, ...status(), say: c.say, spoken: false, asked: speak } });
    if (speak && !ctx.hostThin) awaitSaid(kind, c.what);
    const over = kind.startsWith('over:') ? kind.slice(5) : null;
    const note = speak && over ? { kind, what: c.what, url: null, retracted: false } : null;
    if (note) overNotes.set(over, note);
    // B219: the item may close before the host gets to the line (17 Dec 12:16:02: said 5 s after Conn closed it)
    const stale = over ? ` If ${c.cur ? label(c.cur) : 'that item'} is no longer the current item by then, say nothing about its time.` : '';
    const text = speak
      ? `[TIME] ${clock(now())}: ${c.what}. At the next natural pause (never over ${c.h}, never while someone else holds the floor), say ONE line on its own, for example: "${c.say}" Never inside an answer to a question, yours or anyone's. Then follow ${c.h}'s call: dig in (keep the item), move on (close_item with its outcome, next: true), or drop it (park it). Do not repeat the time after that.${stale}`
      : `[TIME] ${clock(now())}: ${c.what}. Context only: say nothing about it unless ${c.h} asks.`;
    try {
      // (B188 review: a thin host says it as a clip: its playback is what says whether it was said)
      if (ctx.hostThin && speak) {
        // B219: a close while it renders withdraws it before it is issued (cancelled); one after, by its url
        void import('./actions.mjs').then((m) => (ctx.hostSayFn || m.hostSay)(ctx, c.say, note ? { cancelled: () => note.retracted } : {})).then(async (r) => {
          if (note && r?.url) {
            note.url = r.url;
            if (note.retracted) cancelNudgeClip(r.url); // withdrawn just as it was issued
          }
          if (note?.retracted) return; // its fate was reported once, when it was withdrawn
          const { waitClip } = await import('./floor.mjs');
          const fate = r?.url ? await waitClip(ctx, r.url, ctx.nudgeSaidMs ?? NUDGE_SAID_MS) : 'none';
          if (note?.retracted) return; // (review: cancelled while it waited: not "swallowed" as well)
          saidResult(kind, c.what, fate === 'played');
        }).catch((e) => ctx.bus.emit('system', 'ERROR', `time nudge: ${e.message}`));
      }
      else ctx.inject(ctx.sysItem(text), speak ? 'when_idle' : 'no');
    } catch (e) { ctx.bus.emit('system', 'ERROR', `time nudge: ${e.message}`); }
  }
  // B188: was the nudge said? The host's own SAY lines within NUDGE_SAID_MS, matched by the nudge's words. Review: each
  // nudge is followed on its own (a half-time and an overrun can overlap); a SAY of a reply that was muted or replaced
  // before anyone heard it (rtState.preempted, or a PREEMPT for its response that comes after the transcript) is not it.
  const awaiting = new Map(); // kind -> { kind, what, re, timer, candidate }
  const CONFIRM_MS = 1_500; // a PREEMPT for the matching reply may land this long after its transcript
  function saidResult(kind, what, said) {
    // said: nothing left to withdraw. Not said by the deadline: the request may still be pending (a controller back
    // after a drop), so it stays withdrawable until its item stops being now (review of B219)
    if (said && kind.startsWith('over:') && overNotes.get(kind.slice(5))?.kind === kind) overNotes.delete(kind.slice(5));
    ctx.bus.emit('system', 'TIME', said ? `${what}: said` : `${what}: asked aloud, never said (another reply took it, or it was muted)`,
      { data: { kind, said, spoken: said, ...(said ? {} : { swallowed: true }) } });
  }
  function settle(a, said) { if (a.done) return; a.done = true; clearTimeout(a.timer); clearTimeout(a.candidate?.timer); if (awaiting.get(a.kind) === a) awaiting.delete(a.kind); saidResult(a.kind, a.what, said); }
  function awaitSaid(kind, what) {
    const prev = awaiting.get(kind); if (prev) settle(prev, false); // the same kind again: the earlier one was not said
    const a = { kind, what, re: nudgeWords(kind), timer: null, candidate: null, deadline: Date.now() + (ctx.nudgeSaidMs ?? NUDGE_SAID_MS) };
    a.timer = setTimeout(() => { if (awaiting.get(kind) === a && !a.candidate) settle(a, false); }, ctx.nudgeSaidMs ?? NUDGE_SAID_MS);
    a.timer.unref?.();
    awaiting.set(kind, a);
  }
  // a matching reply turned out unheard: not said; past the deadline that is the end of it
  function drop(a) {
    clearTimeout(a.candidate?.timer); a.candidate = null;
    if (a.withdraw) { const w = a.withdraw; a.withdraw = null; return w(); } // B219 review: its item closed meanwhile
    if (Date.now() >= a.deadline) setImmediate(() => settle(a, false));
  }
  const unheard = (rid) => !!rid && !!ctx.rtState?.preempted?.has?.(rid);
  ctx.bus.onEmit?.((e) => {
    if (!awaiting.size) return;
    if (e.tag === 'PREEMPT' && e.data?.response_id) { for (const a of [...awaiting.values()]) if (a.candidate?.rid === e.data.response_id) drop(a); return; }
    if (e.tag !== 'SAY' || e.src !== host()?.id) return;
    const text = String(e.data?.text ?? e.text ?? ''); const rid = e.data?.response_id || null;
    if (unheard(rid)) return;
    for (const a of awaiting.values()) {
      if (a.candidate || !a.re.test(text)) continue;
      const c = { rid, timer: null };
      c.timer = setTimeout(() => { if (a.candidate !== c) return; if (!unheard(rid)) setImmediate(() => settle(a, true)); else drop(a); }, ctx.nudgeConfirmMs ?? CONFIRM_MS);
      c.timer.unref?.();
      a.candidate = c;
    }
  });
  /** Look at the clock: deliver the most urgent nudge due (one at a time), and the quiet tick. */
  function sweep({ silent = false, t = now() } = {}) {
    const ks = due(t);
    if (ks.length) {
      // only the most urgent clock threshold is said; the ones it covers are marked done with it
      const clockK = ORDER.find((k) => ks.includes(k));
      const pick = clockK || ks[0];
      for (const k of ks) if (k === pick || (clockK && ORDER.indexOf(k) > ORDER.indexOf(clockK)) || (clockK && k.startsWith('over:') && clockK !== 'half')) st.nudged[k] = new Date(t).toISOString();
      save();
      if (silent) { deliver(pick, { silent: true }); return pick; }
      pending = { kind: pick, since: t };
    }
    if (pending && (!gated() || t - pending.since > NUDGE_WAIT_MS)) {
      const p = pending; pending = null;
      deliver(p.kind, { silent: gated() });
      lastQuiet = t;
      return p.kind;
    }
    if (st.budget_min && startedMs() && ctx.live?.() && !ctx.hostThin && t - lastQuiet >= QUIET_TICK_MIN * MIN) {
      if (lastQuiet) { try { ctx.inject(ctx.sysItem(`[TIME] ${clock(t)}: ${status(t).line}. Context only.`), 'no'); } catch { /* no voice */ } }
      lastQuiet = t;
    }
    return null;
  }

  // ---------- outcomes ----------
  /**
   * Close an agenda item with its outcome, or confirm one (only item + confirmed). The human's own close is confirmed;
   * anyone else's is read back by the host in one line and confirmed (or corrected) by the human.
   */
  async function close(a, by, { kind } = {}) {
    const it = ctx.agenda.find(a.item);
    const id = String(it.id);
    const wasDone = it.status === 'done'; // S24 review 13: a correction of a closed item
    const onlyConfirm = a.confirmed !== undefined && [a.decision, a.next_steps, a.outcome, a.open_question, a.park].every((v) => v === undefined);
    if (onlyConfirm) {
      const o = st.outcomes[id];
      if (!o) throw err(404, `item ${id} has no outcome to confirm: close it first`);
      o.confirmed = a.confirmed !== false; o.confirmed_by = by; o.confirmed_at = new Date(now()).toISOString(); save();
      ctx.bus.emit(by, 'OUTCOME', `${label(it)} ${o.confirmed ? 'confirmed' : 'not confirmed'}: ${outcomeLine(o)}`, { data: { item: id, outcome: o, confirmed: o.confirmed } });
      push();
      return { ok: true, item: id, confirmed: o.confirmed, note: o.confirmed ? 'Confirmed. Say nothing more about it.' : 'Ask what to fix, then close_item again with the fix.' };
    }
    const o = {
      ...(a.decision ? { decision: oneLine(a.decision, 400) } : {}),
      ...(a.next_steps?.length ? { next_steps: a.next_steps.map(cleanStep).filter((s) => s.step) } : {}),
      ...(a.outcome ? { outcome: oneLine(a.outcome, 400) } : {}),
      ...(a.open_question ? { open_question: oneLine(a.open_question, 300) } : {}),
      by, at: new Date(now()).toISOString(), confirmed: kind === 'human' || a.confirmed === true,
    };
    // B64: an item that holds two questions ("X, then Y") closed with only one answered keeps the other open
    const missed = a.park || a.open_question ? [] : unansweredParts(it.text, [o.decision, o.outcome, ...(o.next_steps || []).map((x) => x.step)].filter(Boolean).join(' '));
    if (missed.length) Object.assign(o, { open_question: oneLine(missed.map((q) => `${q}?`).join(' '), 300), unanswered: true });
    const one = outcomeLine(o);
    if (!one && !a.park) throw err(400, 'an outcome needs a decision, next_steps or a one-line outcome (or park: true to set the item aside)');
    const t = now();
    st.outcomes[id] = o;
    // the usage ledger: who worked on this item and what it cost, taken now, silently (meeting discipline, point 3)
    await usageAt(id);
    save();
    const r = await ctx.agenda.setItem({ item: it.id, status: a.park ? 'parked' : 'done', ...(one ? { outcome: one } : {}) }, by);
    let nx = null;
    // (S24 review 13: a correction of an item already closed never moves the agenda past the item on now)
    if (a.next && !(wasDone && a.next === true && items().some((x) => x.status === 'now'))) {
      const target = a.next === true ? items().find((x) => x.status === 'next') : ctx.agenda.find(a.next);
      if (target && target.status !== 'done') { await ctx.agenda.setItem({ item: target.id, status: 'now' }, by); nx = target; }
    }
    ctx.bus.emit(by, 'OUTCOME', `${label(it)} ${a.park ? 'parked' : 'closed'}${o.confirmed ? ' (confirmed)' : ''}: ${one || '(no outcome)'}`, { data: { item: id, outcome: o, parked: !!a.park, next: nx?.id ?? null, ms: spentOf(id, t) } });
    push();
    const readBack = one ? `${short(it.text.split(':')[0], 40)}: ${one}. Right?` : '';
    const hostId = host()?.id;
    if (!o.confirmed && one && by !== hostId && kind !== 'human') {
      try { ctx.inject(ctx.sysItem(`[OUTCOME] ${ctx.nameOf(by)} closed ${label(it)}: ${one}. At the next natural pause, read it back to ${ctx.names.human} in one line ("${readBack}") and wait: a yes is close_item({ item: ${it.id}, confirmed: true }); a fix is close_item again with the fix.`), 'when_idle'); } catch { /* no voice */ }
    }
    const asks = missed.length ? { unanswered: missed, ask: `${label(it)} also asked "${missed.join('", "')}": that is not in this outcome, so it stays an open question. If it was answered, close_item again with the answer in the decision.` } : {};
    return {
      ok: true, item: id, status: a.park ? 'parked' : 'done', outcome: one, confirmed: o.confirmed, next: nx ? `${nx.id}. ${nx.text}` : r.next, agenda: r.agenda, ...asks,
      ...(o.confirmed || !one ? { note: 'Recorded. Say nothing more about it.' } : kind === 'voice' ? { read_back: readBack, note: `Read it back now in one line ("${readBack}") and wait for a yes or a fix. Yes: close_item({ item: ${it.id}, confirmed: true }). A fix: close_item again with it.` } : { note: `${ctx.names.voice} reads it back to ${ctx.names.human} at the next pause.` }),
    };
  }
  /** B92: an item the agenda keeper closed. Its outcome is on the record as not confirmed, with no read-back aloud: it is
   *  on screen, and the human reopens or corrects it in a word. */
  function noteOutcome(id, outcome, by) {
    st.outcomes[id] = { outcome: oneLine(outcome, 400), by, at: new Date(now()).toISOString(), confirmed: false, auto: true };
    save();
    void usageAt(String(id));
    push();
  }
  // usage.snapshot (server/usage.mjs, the usage ledger) when the room has it: silent, nothing said, posted or shown here
  // B180 (16 Dec 22:12:25): it ran as an action by the director (the keeper is nobody's participant), so the feed read
  // "director USAGE ... / ACTION usage.snapshot" and the human took the director for someone hand-editing the numbers. The room
  // takes it itself: one USAGE line by "system", no ACTION line, whoever closed the item.
  async function usageAt(item) {
    try {
      if (typeof ctx.usage?.snapshot !== 'function') return; // HOOK: the usage ledger (server/usage.mjs) is not in this build
      await ctx.usage.snapshot({ item: Number(item) || item, by: 'system' });
    } catch (e) { ctx.bus.emit('system', 'ERROR', `usage at item close: ${e.message}`); }
  }

  // ---------- the deliverable ----------
  async function deliverable({ reason = 'asked', by } = {}) {
    const t = now();
    const md = await render(t, reason);
    const a = await ctx.artifacts.write(OUTCOMES_FILE, md, by || ctx.directorId || ctx.humanId, { reason: reason === 'end' ? 'the room ended' : 'outcomes written' });
    const art = ctx.artifacts.find?.(OUTCOMES_FILE) || a;
    ctx.bus.emit(by || 'system', 'OUTCOME', `${OUTCOMES_FILE} v${art?.version ?? '?'} written (${reason})`, { data: { deliverable: OUTCOMES_FILE, version: art?.version, reason } });
    return { ok: true, artifact: OUTCOMES_FILE, version: art?.version, note: `${OUTCOMES_FILE} is on the stage. Say one line at most ("The outcomes are on screen.").` };
  }
  async function render(t, reason) {
    const list = items(); const plan = planned();
    const s = startedMs(); const e = elapsed(Math.min(t, endMs()));
    const name = (id) => ctx.nameOf(id);
    const date = new Date(s || t);
    const L = [`# Outcomes: ${ctx.config.title}`, ''];
    L.push(`${date.toDateString()}${s ? `, ${clock(s)} to ${clock(Math.min(t, endMs()))}` : ''}. ${mins(e)} min${st.budget_min ? ` of a ${st.budget_min} min budget` : ''}. ${reason === 'end' ? 'Written when the room ended.' : `Written at ${clock(t)}, while the room ran.`}`, '');
    const decided = list.filter((it) => st.outcomes[it.id]?.decision || (it.status === 'done' && (st.outcomes[it.id] || it.outcome)));
    L.push('## Decisions', '');
    const since = Date.parse(ctx.state.started || 0) || 0;
    const isAgent = (id) => ctx.config.participants.find((p) => p.id === id)?.kind === 'agent';
    const said = harvestDecisions(ctx.chatList?.() || [], { isAgent, since }).filter((x) => !decided.some((it) => { const d = norm(st.outcomes[it.id]?.decision || st.outcomes[it.id]?.outcome || ''); return d && (d.includes(norm(x.text)) || norm(x.text).includes(d)); }));
    const chatDecided = said.filter((x) => x.kind === 'decided');
    const proposed = said.filter((x) => x.kind === 'proposed');
    const when = (x) => `${name(x.who)}${x.at ? `, ${clock(Date.parse(x.at))}` : ''}`;
    if (!decided.length && !chatDecided.length) L.push('None recorded.');
    for (const it of decided) {
      const o = st.outcomes[it.id];
      const what = o?.decision || o?.outcome || it.outcome || '(closed with no outcome)';
      L.push(`- **${it.id}. ${it.text}**: ${what}${o ? (o.confirmed ? '' : ' _(not confirmed)_') : ''}`);
    }
    for (const x of chatDecided) L.push(`- ✅ Decided in the room (${when(x)}): ${x.text}${x.corrected ? ' _(corrected)_' : ''}`);
    if (proposed.length) {
      L.push('', '## Proposed, not yet decided', '');
      for (const x of proposed) L.push(`- 💡 ${when(x)}: ${x.text}`);
    }
    const steps = list.flatMap((it) => (st.outcomes[it.id]?.next_steps || []).map((x) => ({ ...x, from: it })));
    L.push('', '## Next steps', '');
    if (!steps.length) L.push('None recorded.');
    else {
      L.push('| Next step | Owner | When | From |', '|---|---|---|---|');
      for (const x of steps) L.push(`| ${x.step.replace(/\|/g, '/')} | ${x.owner || '**no owner**'} | ${x.due || ''} | ${x.from.id}. ${short(x.from.text, 50)} |`);
    }
    const made = (ctx.artifacts.list?.() || []).filter((a) => a.id !== OUTCOMES_FILE && !/\.choices\.json$/i.test(a.id) && Date.parse(a.at || 0) >= since);
    L.push('', '## Artifacts made', '');
    if (!made.length) L.push('None.');
    for (const a of made) L.push(`- ${a.title && a.title !== a.id ? `${a.title} (${a.id})` : a.id}, v${a.version}${a.writer ? `, ${name(a.writer)}` : ''}${a.url && /^https?:/.test(a.url) ? `: ${a.url}` : ''}`);
    const open = [
      // "- 3. x" would render as a nested numbered list: the item ref is bold, as in Decisions
      ...list.filter((it) => it.status === 'now' || it.status === 'next').map((it) => `**${it.id}. ${it.text}**: not closed`),
      ...list.filter((it) => it.status === 'parked').map((it) => `**${it.id}. ${it.text}**: parked`),
      ...list.filter((it) => st.outcomes[it.id]?.open_question).map((it) => `${st.outcomes[it.id].open_question} (from ${it.id})`),
      ...list.filter((it) => st.outcomes[it.id] && !st.outcomes[it.id].confirmed && it.status === 'done').map((it) => `Confirm the outcome of ${it.id}. ${short(it.text, 50)}`),
      ...steps.filter((x) => !x.owner).map((x) => `Who owns "${short(x.step, 60)}"?`),
    ];
    L.push('', '## Open questions', '');
    if (!open.length) L.push('None.');
    for (const o of open) L.push(`- ${o}`);
    const STATUS_LABEL = { done: '✅ Done', now: '⚙️ Doing now', next: '➡️ Next', parked: '⏸️ Parked' }; // 10 Dec round 4 (B61)
    L.push('', '## Time against plan', '', '| Item | Planned | Spent | Status |', '|---|---|---|---|');
    let tp = 0; let ts = 0;
    for (const it of list) {
      const sp = spentOf(it.id, Math.min(t, endMs())); ts += sp; tp += plan[it.id] || 0;
      const over = plan[it.id] && sp > (plan[it.id] + 1) * MIN; // a minute of slack
      L.push(`| ${it.id}. ${short(it.text, 60)} | ${plan[it.id] ? `${plan[it.id]} min` : '-'} | ${mins(sp)} min${over ? ' (over)' : ''} | ${STATUS_LABEL[it.status] || it.status} |`);
    }
    const other = Math.max(0, e - ts);
    if (other >= MIN) L.push(`| Between items | - | ${mins(other)} min | |`);
    L.push(`| **Total** | ${st.budget_min ? `${st.budget_min} min` : '-'} | ${mins(e)} min | |`);
    // spend lives in Telemetry and the usage report, never here (10 Dec test): one pointer at most
    const report = (ctx.artifacts.list?.() || []).find((x) => /^usage[-_.]?report/i.test(x.id));
    if (report) L.push('', `Spend per agent and item: ${report.id}.`);
    return `${L.join('\n')}\n`;
  }

  const start = () => { clearInterval(timer); timer = setInterval(() => { try { sweep(); } catch (e) { ctx.bus.emit('system', 'ERROR', `meeting clock: ${e.message}`); } }, TICK_MS); timer.unref?.(); };
  const stop = () => { clearInterval(timer); timer = null; for (const a of awaiting.values()) { clearTimeout(a.timer); clearTimeout(a.candidate?.timer); } awaiting.clear(); };
  const freeze = () => { if (st.now) { st.spent[st.now.id] = spentOf(st.now.id); st.now = { id: st.now.id, since: endMs() }; save(); } };

  return { snapshot, status, line, agendaChanged, setBudget, close, noteOutcome, deliverable, render, sweep, due, start, stop, freeze, planned, spentOf, state: () => st };
}

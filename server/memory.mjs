// One head for the room (docs/design/united-front.md). The voice and the director are one agent at two speeds; what
// keeps them one is shared context, never steering:
// - room.md: the room memory the director keeps (facts the voice may use, what not to say, the open question).
// - the director's status (idle, reading, writing <doc>, delivered <doc> vN) and its latest whisper (newest wins).
// - the last artifact an agent delivered.
// All of it rides in the voice's instructions (session.update on change, debounced; a whisper at once), so it is context, not a turn:
// it never makes the voice speak. Background jobs read the same memory, so they cannot contradict it (dogfood #36).
import { screenLine } from './screen.mjs';
import { mutedLine } from './ui.mjs';
import { roomLine } from './room-mode.mjs';
import { limitLines } from './limits.mjs';
import { directorAway, awayFloor } from './presence.mjs';
import { err } from './store.mjs';
import { flagLines } from './flags.mjs';
import { ARCHIVED_SHOWN } from './archive.mjs';

export const MEMORY_FILE = 'room.md';
export const MEMORY_MAX = 24000;
// what of it the voice carries in its instructions (about 800 tokens); jobs read it whole
export const MEMORY_VOICE_MAX = 3200;
const ARTIFACTS_SHOWN = 10;
export const STATUS_STALE_S = 90; // B159: a busy status with no action and no open task lapses to idle after this long
export const DIRECTOR_STATES = ['idle', 'reading', 'thinking', 'writing', 'delivered', 'away'];
const REFRESH_MS = 300;

const CAST_HEAD = /^##\s+(?:cast|parts|roles)\s*$/im;
const cleanName = (s) => String(s || '').replace(/^[-*•]\s+/, '').replace(/[*_`]/g, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
const matchParticipant = (who, participants = []) => {
  const k = cleanName(who).toLowerCase();
  if (!k) return null;
  return participants.find((p) => p.id?.toLowerCase() === k)
    || participants.find((p) => String(p.name || '').toLowerCase() === k)
    || participants.find((p) => (p.aliases || []).some((a) => String(a).toLowerCase() === k))
    || null;
};

// several parts for one participant join as "presenter, builder": deduped case-insensitively, first-seen order kept (B12)
export const joinParts = (...parts) => {
  const out = []; const seen = new Set();
  for (const p of parts) for (const bit of String(p || '').split(/\s*,\s*/)) {
    const t = bit.replace(/\s+/g, ' ').trim();
    if (t && !seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); }
  }
  return out.join(', ');
};

/** Parse the ## Cast (or ## Parts / ## Roles) section of room.md into participant parts. */
export function parseCast(text = '', participants = []) {
  const m = String(text || '').match(CAST_HEAD);
  if (!m) return { hasCast: false, entries: [], byId: new Map() };
  const after = String(text).slice(m.index + m[0].length);
  const next = after.search(/\n##\s+/);
  const section = (next >= 0 ? after.slice(0, next) : after).trim();
  const entries = [];
  const byId = new Map();
  for (const raw of section.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const kv = line.replace(/^[-*•]\s+/, '').match(/^([^:]+?)\s*:\s*(.+)$/) || line.replace(/^[-*•]\s+/, '').match(/^(.+?)\s+-\s+(.+)$/);
    if (!kv) continue;
    const who = cleanName(kv[1]); const part = kv[2].trim();
    if (!who || !part) continue;
    const p = matchParticipant(who, participants);
    const id = p?.id || null;
    const name = p?.name || who;
    const prev = entries.findIndex((e) => (id ? e.id === id : e.name.toLowerCase() === name.toLowerCase()));
    if (prev >= 0) entries[prev] = { ...entries[prev], part: joinParts(entries[prev].part, part) };
    else entries.push({ id, name, part });
    if (id) byId.set(id, entries[prev >= 0 ? prev : entries.length - 1].part);
  }
  return { hasCast: entries.length > 0, entries, byId };
}

/** Upsert the ## Cast section inside room.md, preserving every other section. */
export function upsertCast(text = '', parts = [], participants = []) {
  const seen = new Map();
  for (const item of parts) {
    const who = cleanName(item?.who);
    const part = String(item?.part || '').replace(/\s+/g, ' ').trim();
    if (!who || !part) continue;
    const p = matchParticipant(who, participants);
    const key = p?.id || who.toLowerCase();
    const prev = seen.get(key);
    seen.set(key, prev ? { ...prev, part: joinParts(prev.part, part) } : { id: p?.id || null, name: p?.name || who, part });
  }
  const block = `## Cast\n\n${[...seen.values()].map((e) => `- ${e.name}: ${e.part}`).join('\n')}`;
  const src = String(text || '');
  const m = src.match(CAST_HEAD);
  if (!m) return src.trim() ? `${src.trimEnd()}\n\n${block}\n` : `${block}\n`;
  const start = m.index;
  const after = src.slice(start + m[0].length);
  const next = after.search(/\n##\s+/);
  const end = next >= 0 ? start + m[0].length + next : src.length;
  const before = src.slice(0, start).trimEnd();
  const tail = src.slice(end).trimStart();
  return `${[before, block, tail].filter(Boolean).join('\n\n')}\n`;
}

// a local clock time (HH:MM): the same text from one refresh to the next, unlike "12 s ago"
const clock = (iso) => { const t = new Date(iso); return Number.isNaN(t.getTime()) ? '?' : `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };

export function createMemory(ctx) {
  const st = (ctx.state.memory ||= { version: 0, by: null, at: null });
  let director = ctx.state.director_status || { state: 'idle', note: '', at: null };
  let whisper = ctx.state.whisper || null; // { text, at }
  let delivered = ctx.state.last_delivery || null; // { artifact, version, by, at }
  let timer = null;

  // the voices refetch their instructions once things settle (one session.update per burst)
  // a whisper is a steer: it goes at once (contract v1.2), and covers anything still waiting in the debounce
  const refresh = (why, { now = false } = {}) => {
    clearTimeout(timer);
    if (now) { timer = null; ctx.bus.push('context', { why, version: st.version }); return; }
    timer = setTimeout(() => { timer = null; ctx.bus.push('context', { why, version: st.version }); }, REFRESH_MS);
    timer.unref?.();
  };

  async function read() {
    return (await ctx.store.readText(MEMORY_FILE)) || '';
  }

  async function set(text, by, { base } = {}) {
    const body = String(text ?? '');
    if (body.length > MEMORY_MAX) throw err(413, `room memory is capped at ${MEMORY_MAX} characters (got ${body.length}); keep it to what the voice needs`);
    return ctx.store.serial(MEMORY_FILE, async () => {
      if (base !== undefined && base !== st.version) throw err(409, `room memory is at v${st.version}, not v${base}: read it again and retry`);
      await ctx.store.write(MEMORY_FILE, body.endsWith('\n') || !body ? body : `${body}\n`, { held: true });
      Object.assign(st, { version: st.version + 1, by, at: new Date(ctx.now()).toISOString() });
      await ctx.saveStateNow(); // the version is durable before anyone is told it exists
      ctx.bus.emit(by, 'MEMORY', `room memory v${st.version} (${body.length} chars)`, { data: { version: st.version } });
      ctx.bus.push('memory', { memory: { ...st } });
      refresh('memory');
      return { version: st.version, chars: body.length };
    });
  }

  async function cast() {
    return parseCast(await read(), ctx.config.participants);
  }

  async function setCast(parts, by) {
    if (!Array.isArray(parts) || !parts.length) throw err(400, 'parts must list at least one participant and their part');
    return ctx.store.serial(MEMORY_FILE, async () => {
      const cur = await read();
      const body = upsertCast(cur, parts, ctx.config.participants);
      if (body.length > MEMORY_MAX) throw err(413, `room memory is capped at ${MEMORY_MAX} characters (got ${body.length})`);
      const parsed = parseCast(body, ctx.config.participants);
      if (!parsed.hasCast) throw err(400, 'parts must include non-empty who and part values');
      await ctx.store.write(MEMORY_FILE, body, { held: true });
      Object.assign(st, { version: st.version + 1, by, at: new Date(ctx.now()).toISOString() });
      await ctx.saveStateNow();
      const summary = parsed.entries.map((e) => `${e.name}: ${e.part}`).join(', ');
      ctx.bus.emit(by, 'MEMORY', `cast v${st.version}: ${summary}`, { data: { version: st.version, cast: parsed.entries } });
      ctx.bus.push('memory', { memory: { ...st } });
      refresh('memory');
      return { version: st.version, cast: parsed.entries };
    });
  }

  // B159 (15 Dec 16:23:41, "clean up your states, I can see Alpha and Claude thinking"): a busy status set by hand (or by
  // the room) goes back to idle once it has stood STATUS_STALE_MS with no action from that agent, no open task of its and
  // no job of its running. Any of those keeps it, and it is looked at again later.
  const staleTimers = new Map();
  let staleStopped = false; // the server closed: nothing is armed again
  const staleMs = () => ctx.statusStaleMs ?? (Number(ctx.config.tasks?.status_stale_s) || STATUS_STALE_S) * 1000;
  const statusOf = (id) => (id === ctx.directorId || !id ? director : statuses[id]);
  function armStale(by, entry, wait = staleMs()) {
    clearTimeout(staleTimers.get(by)); staleTimers.delete(by);
    if (staleStopped || !['reading', 'thinking', 'writing'].includes(entry.state) || !(staleMs() > 0)) return;
    const timer = setTimeout(() => {
      staleTimers.delete(by);
      if (statusOf(by) !== entry) return; // a newer status replaced it
      if (!ctx.live?.()) return armStale(by, entry); // ended for now: looked at again, so a reopened room still lapses it
      if (!ctx.tasks?.list) return armStale(by, entry, 1000); // (review) startup: tasks not restored yet, so an open task is not yet visible; look again
      const acted = ctx.actedAt?.get(by) || 0;
      const since = Math.max(Date.parse(entry.at) || 0, acted);
      const busy = (ctx.tasks?.list?.({ open: true }) || []).some((t) => t.to === by && !t.bench && !t.context?.bench)
        || (ctx.jobs?.running?.() || []).some((j) => (j.agent || (j.by === by ? by : null)) === by);
      const left = since + staleMs() - Date.now();
      if (busy || left > 50) return armStale(by, entry, busy ? staleMs() : left);
      try { setDirector({ state: 'idle', via: 'room' }, by); } catch { /* best effort */ }
      ctx.bus.emit('system', 'STATUS', `${ctx.nameOf?.(by) || by}'s "${entry.state}" status lapsed: no action and no open task for ${Math.round(staleMs() / 1000)} s (B159)`, { data: { lapsed: true, id: by, was: entry.state } });
    }, Math.max(10, wait));
    timer.unref?.();
    staleTimers.set(by, timer);
  }
  // every agent's own status (9 Dec: Alpha's "delivered three boards" showed on Claude's orb): keyed by who set it
  const statuses = (ctx.state.agent_status ||= {});
  // (review) a busy status restored from state.json after a restart lapses on its own time, like one set now
  for (const [id, e] of [[ctx.directorId, director], ...Object.entries(statuses)]) if (e?.at) armStale(id, e, Math.max(0, Date.parse(e.at) + staleMs() - Date.now()));
  // via 'holding': the room set it for the agent (holding.mjs), so the record tells it from the agent's own word (B129)
  function setDirector({ state, note = '', via = null }, by) {
    if (!DIRECTOR_STATES.includes(state)) throw err(400, `state must be one of ${DIRECTOR_STATES.join(', ')}`);
    const entry = { state, note: String(note).slice(0, 300), at: new Date(ctx.now()).toISOString(), by, ...(via === 'holding' || via === 'room' ? { via } : {}) }; // B159: 'room', an idle the room set (a closed task, a lapse)
    armStale(by, entry);
    if (by && by !== ctx.directorId) {
      statuses[by] = entry; ctx.saveState();
      ctx.bus.emit(by, 'STATUS', `${ctx.nameOf(by)}: ${state}${entry.note ? ` ${entry.note}` : ''}`, { data: entry });
      ctx.bus.push('agent-status', { id: by, status: entry });
      return entry;
    }
    director = entry;
    ctx.state.director_status = director; ctx.saveState();
    ctx.bus.emit(by, 'STATUS', `${ctx.nameOf(by)}: ${state}${director.note ? ` ${director.note}` : ''}`, { data: director });
    ctx.bus.push('director', { status: director });
    refresh('director');
    return director;
  }

  function setWhisper(text, by) {
    const t = String(text || '').trim().slice(0, 2000);
    whisper = t ? { text: t, at: new Date(ctx.now()).toISOString(), by } : null;
    ctx.state.whisper = whisper; ctx.saveState();
    ctx.bus.emit(by, 'WHISPER', t || '(cleared)');
    refresh('whisper', { now: true });
    return { ok: true, silent: true };
  }

  // an agent's artifact write is a delivery: the voice learns of it from context and the UI shows it
  function noteDelivery(a) {
    if (!a?.id || !a.writer || a.writing || a.writer === ctx.humanId) return;
    if (ctx.config.participants.find((p) => p.id === a.writer)?.kind !== 'agent') return;
    delivered = { artifact: a.id, version: a.version, by: a.writer, at: new Date(ctx.now()).toISOString() };
    ctx.state.last_delivery = delivered; ctx.saveState();
    if (a.writer === ctx.directorId) {
      director = { state: 'delivered', note: `${a.id} v${a.version}`, at: delivered.at, by: a.writer };
      ctx.state.director_status = director;
      ctx.bus.push('director', { status: director });
    }
    refresh('delivery');
  }

  // The context every voice and every job reads, in parts, so the voice's instructions can put the most volatile last
  // (server/realtime.mjs). Times are clock times, never "12 s ago": an unchanged room gives byte-identical text, so a
  // refresh does not bust the realtime prompt cache. The voice carries at most MEMORY_VOICE_MAX of the memory; jobs all.
  async function parts({ forJob = false } = {}) {
    let body = (await read()).trim();
    const d = ctx.names.director;
    const out = { memory: '', tasks: '', now: '' };
    if (body && !forJob && body.length > MEMORY_VOICE_MAX) {
      const nl = body.lastIndexOf('\n', MEMORY_VOICE_MAX);
      const keep = nl > MEMORY_VOICE_MAX / 2 ? nl : MEMORY_VOICE_MAX;
      body = `${body.slice(0, keep).trimEnd()}\n\n(${body.length - keep} more characters in room.md; ask ${d} if you need them)`;
    }
    if (body) out.memory = `# Room memory (kept by ${d}; the truth about this session)\n\n${body}`;
    else if (!forJob) out.memory = `# Room memory\n\n(empty: ${d} has not written one yet; rely on the brief, the docs on screen and what ${ctx.names.human} says)`;
    if (forJob) return out;
    const now_ = [];
    // B7: the derived presence, not only a status the director set itself (it was "watching and backing you up" while away)
    if (directorAway(ctx)) now_.push(`- ${d} (the director) is away (${ctx.directorSeen ? `last acted ${clock(new Date(ctx.directorSeen).toISOString())}` : 'it has not acted in this room yet'}): it is not following the room. ${awayFloor(ctx) === 'decline' ? `A hand_floor to it is refused: say in one line that ${d} is away, and offer someone else.` : `A hand_floor to it goes to its stand-in, which answers in ${d}'s voice.`}`);
    if (director.at) now_.push(`- ${d} is ${director.state === 'delivered' ? 'done with' : director.state}${director.note ? `: ${director.note}` : ''} (since ${clock(director.at)}).${director.state === 'writing' ? ` Do not re-ask what ${d} is writing; let ${ctx.names.human} keep going.` : ''}`);
    if (delivered) now_.push(`- Last delivered: ${delivered.artifact} v${delivered.version} by ${ctx.nameOf(delivered.by)} (at ${clock(delivered.at)}). If ${ctx.names.human} has not seen it yet, say so once, in one line.`);
    if (whisper) now_.push(`- Note from ${d} (newest wins, never read it out): ${whisper.text}`);
    const v = ctx.view?.get?.();
    // B80: what he really sees; with the stage closed, its tab is not on screen
    if (v?.stage?.tab) now_.push(v.layout?.stage === 'hidden' ? `- On screen: ${screenLine(ctx)}.` : `- On screen: ${v.stage.tab}${v.stage.highlight ? ` (highlighted: "${v.stage.highlight}")` : ''}.`);
    const w = ctx.walk?.state?.();
    if (w && w.status !== 'done' && w.status !== 'stopped') now_.push(`- ${ctx.nameOf(w.by)} is presenting a walkthrough right now (step ${w.at + 1} of ${w.n}): stay silent unless ${ctx.names.human} calls you by name.`);
    else if (ctx.floor?.to) now_.push(`- ${ctx.nameOf(ctx.floor.to)} holds the floor right now: stay silent unless ${ctx.names.human} calls you by name.`);
    { const m = mutedLine(ctx, clock); if (m) now_.push(m); } // B50
    now_.push(...limitLines(ctx, clock)); // B40
    now_.push(...flagLines(ctx));
    { const t = ctx.meeting?.line?.(); if (t) now_.push(t); } // the session clock, clock times only (server/meeting.mjs)
    const all = ctx.artifacts?.list?.() || [];
    const names = all.filter((a) => !a.archived).map((a) => a.id).filter((n) => !/\.choices\.json$/i.test(n));
    if (names.length) now_.push(`- Artifacts (open one with set_view artifact="<name>"; newest last${names.length > ARTIFACTS_SHOWN ? `; ${names.length - ARTIFACTS_SHOWN} older not listed` : ''}): ${names.slice(-ARTIFACTS_SHOWN).join(', ')}.`);
    // v1.10: archived ones are off the tab bar; named (a few) so a voice can bring one back
    const arch = all.filter((a) => a.archived).map((a) => a.id);
    if (arch.length) now_.push(`- Archived (off the tab bar; set_ui unarchive="<name>" brings one back): ${arch.slice(-ARCHIVED_SHOWN).join(', ')}${arch.length > ARCHIVED_SHOWN ? ` and ${arch.length - ARCHIVED_SHOWN} more` : ''}.`);
    // S23 B306: the room's status (the dials), so the host can say it when asked; last, so a busy room's cap drops it
    // before the artifacts (the clock pop-up's answer says it again)
    now_.push(roomLine(ctx));
    if (now_.length) out.now = `# Right now\n\n${now_.join('\n')}`;
    out.tasks = ctx.tasks?.summary?.() || '';
    return out;
  }
  async function block({ forJob = false } = {}) {
    const p = await parts({ forJob });
    return [p.memory, p.tasks, p.now].filter(Boolean).join('\n\n');
  }

  // text and version read under the same lock as writes, so a base_version taken from it is never stale
  const snapshot = () => ctx.store.serial(MEMORY_FILE, async () => ({ text: await read(), ...st, director, whisper, delivered }));

  return { snapshot, read, set, cast, setCast, setDirector, setWhisper, noteDelivery, block, parts, refresh, info: () => ({ ...st, director, whisper, delivered, statuses }), stop: () => { clearTimeout(timer); staleStopped = true; for (const x of staleTimers.values()) clearTimeout(x); staleTimers.clear(); } };
}

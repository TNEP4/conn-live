// The session: config, store, bus, state.json (operational data + lifecycle), chat, transcript, notes and the
// voice inject queue. Persistence goes through the store; the folder is the truth. Every read-modify-write runs
// inside store.serial(key) and changes memory only after the write succeeded.
import { loadConfig, names, host as hostOf, member } from './config.mjs';
import { createFileStore, err } from './store.mjs';
import { createBus, hms, headline } from './bus.mjs';
import { createRecord, RECORD_MARK, LEGACY_RECORD_MARK } from './record.mjs';
import { isQuiet, permitVoice } from './floor.mjs';
import { answerSettles } from './chat-answer.mjs';
import { sessionStamp } from './target.mjs';
import { redactData } from './keys-redact.mjs';

export const COUNTERS = { responses: 0, input_tokens: 0, output_tokens: 0, audio_in_tokens: 0, audio_out_tokens: 0,
  text_in_tokens: 0, text_out_tokens: 0, cached_tokens: 0, cost_usd: 0, tools: 0, jobs: 0, chat: 0,
  captions_seconds: 0, captions_usd: 0, transcription_seconds: 0, transcription_usd: 0,
  thin_shadow_usd: 0, thin_shadow_turns: 0, thin_host_usd: 0, thin_host_turns: 0 }; // v1.8: the thin host, in shadow and live
export const INJECT_MAX = 500; // unacknowledged voice messages are never evicted; past this, new ones are refused

export async function createSession(dirArg, { overrides = {}, store, now = () => Date.now() } = {}) {
  store ||= createFileStore(dirArg);
  const { config, playbook } = loadConfig(store.dir, overrides, await store.readText('config.json'));
  // one server per folder: take the lock before writing anything
  store.lock({ pid: process.pid, port: config.port, started: new Date().toISOString() });
  try { return await open(store, { config, playbook, overrides, now }); } catch (e) { store.unlock(); throw e; }
}

async function open(store, { config, playbook, overrides, now }) {
  const dir = store.dir;
  const ctx = { dir, store, config, playbook, names: names(config), now, session: sessionStamp(dir) }; // B292: the stamp an attached agent's calls carry
  ctx.reload = async () => { const r = loadConfig(dir, overrides, await store.readText('config.json')); Object.assign(ctx, { config: r.config, playbook: r.playbook, names: names(r.config) }); };
  const iso = () => new Date(now()).toISOString();

  // transcript.md is now built from events.jsonl (server/record.mjs); a hand- or append-written one is kept aside, once
  const oldTr = await store.readText('transcript.md');
  if (oldTr && !oldTr.startsWith(RECORD_MARK) && !oldTr.startsWith(LEGACY_RECORD_MARK) && oldTr.split('\n').length > 3 && !(await store.stat('transcript.legacy.md'))) await store.write('transcript.legacy.md', oldTr);
  for (const [f, t] of [['chat.md', 'chat'], [config.outputs.notes, 'notes']]) {
    if (!(await store.stat(f))) await store.write(f, `# ${config.title} - ${t}\n\n`);
  }

  // ---------- state.json (operational only; presentation lives in view.json) ----------
  const state = (await store.readJson('state.json')) || {};
  state.started ||= iso();
  if (state.ended && !state.status) state.status = 'ended'; // pre-v1 shape
  state.status ||= 'active';
  state.counters = { ...COUNTERS, ...(state.counters || {}) };
  state.artifacts ||= {};
  if (state.ui?.held) state.ui.held = false; // v1.10: a pause (hold) lives in a tab; it never outlives the server
  if (state.ui?.clock) state.ui.clock = false; // S23 B306: so does the clock's pop-up
  ctx.state = state;
  // pre-v1 keys move to view.json / agenda.md; they leave state.json only once their new homes are written
  ctx.legacy = { agenda: state.agenda, layout: state.layout, captions: state.captions };
  ctx.finishMigration = async () => {
    if (!['agenda', 'layout', 'captions'].some((k) => k in state)) return;
    delete state.layout; delete state.captions; delete state.agenda;
    await ctx.saveStateNow();
  };
  let saveTimer = null;
  ctx.saveStateNow = async () => { clearTimeout(saveTimer); saveTimer = null; await store.writeJson('state.json', state); };
  ctx.saveState = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; ctx.saveStateNow().catch((e) => ctx.bus.emit('system', 'ERROR', `state.json not saved: ${e.message}`)); }, 100);
  };
  // change lifecycle fields and persist them, or roll back and throw
  ctx.setState = async (patch) => {
    const prev = Object.fromEntries(Object.keys(patch).map((k) => [k, state[k]]));
    const apply = (p) => { for (const [k, v] of Object.entries(p)) { if (v === undefined) delete state[k]; else state[k] = v; } };
    apply(patch);
    try { await ctx.saveStateNow(); } catch (e) { apply(prev); throw e; }
  };
  ctx.live = () => state.status === 'active';
  ctx.requireLive = () => { if (!ctx.live()) throw err(409, `the room has ${state.status === 'ending' ? 'ended' : state.status}`); };
  // started_at here is this call's start (the app's call timer); first_started_at the room's first call
  ctx.room = () => ({ status: state.status, started_at: state.call_started_at || state.started_at || null, first_started_at: state.started_at || null, ended_at: state.ended || null });
  // the room timer starts when the human first joins the call (the first realtime session), and survives reloads
  // started_at: the room's first call (kept: resume context, history). call_started_at: this call; room.reopen clears it
  ctx.markStarted = async () => { if (state.started_at && state.call_started_at) return; const now = iso(); await ctx.setState({ ...(state.started_at ? {} : { started_at: now }), call_started_at: now }); ctx.bus.push('room', ctx.room()); if (ctx.meeting) { ctx.bus.push('meeting', ctx.meeting.snapshot()); ctx.memory?.refresh?.('time'); } };

  // S24 review (2): a log written before this redaction (or with a key it missed) is redacted as it is read back: the
  // chat list, the record and the reconnect replay are all built from it
  const prior = (await store.events.load()).map((e) => redactData(e));
  const bus = createBus({ store, prior });
  ctx.bus = bus;

  // ---------- voice injects: ids, kept until every recipient voice acknowledges them ----------
  const pending = new Map(); // id -> { msg, waiting: Set<voice id> }
  ctx.joined = new Set(); // voices with a realtime session minted under the current controller
  let injectSeq = 0;
  // solicited: the human is waiting on this (a result they asked for): it is answered even past the unprompted budget
  // steer: a director steer; the app may redo a reply nobody heard yet with it, and it never adds a second answer
  // route (B120): the room's own routing steer: it may redo a reply nobody heard yet, but never ends a director's room.hold
  ctx.inject = (item, respond = 'no', { to, solicited = false, steer = false, route = false } = {}) => {
    if (!ctx.live()) { bus.emit('system', 'RT', `not injected (room ${state.status}): ${item.content?.[0]?.text?.slice(0, 120) || ''}`); return null; }
    const target = to || hostOf(ctx.config).id;
    if (target !== 'all' && member(ctx.config, target)?.kind !== 'voice') throw err(400, `"${target}" is not a voice in this room`);
    if (pending.size >= INJECT_MAX) throw err(503, `${INJECT_MAX} messages are waiting for the voice to acknowledge them; is the controlling tab connected?`);
    // before the human has joined, nothing is waiting on an answer: results are context, never an opener (dogfood #1)
    if (!state.started_at && respond !== 'no' && item.role === 'system') {
      respond = 'no';
      const c = item.content?.[0];
      if (c?.text) item = { ...item, content: [{ ...c, text: `${c.text}\n(This arrived before the call started. Do not open with it; bring it up only if it becomes relevant.)` }, ...item.content.slice(1)] };
    }
    // v1.8: a thin host has no realtime session to read an inject: nothing waits on it (other voices still get theirs)
    const hostId = hostOf(ctx.config).id;
    const waiting = new Set(target === 'all' ? [hostId, ...ctx.joined] : [target]);
    if (ctx.hostThin) waiting.delete(hostId);
    if (!waiting.size) return null;
    const id = `fl_${now().toString(36)}_${++injectSeq}`;
    const msg = { id, item: { ...item, id }, respond, to: target, ...(solicited ? { solicited: true } : {}), ...(steer ? { steer: true } : {}), ...(steer && route ? { route: true } : {}) };
    pending.set(id, { msg, waiting });
    // v1.4: a result the human asked for lets a quiet voice speak (the app requests that reply itself)
    if (solicited && respond !== 'no' && isQuiet(ctx)) permitVoice(ctx, 'a result the human asked for');
    bus.push('inject', msg);
    return id;
  };
  // the human's turns on the current agenda item (contract v1.2): the voice's choices card waits until it has heard them
  ctx.turns = {
    topicAt: 0, onTopic: 0, last: null, speechStoppedAt: 0, askUsed: 0,
    human(text) { this.onTopic += 1; this.last = { text: String(text || ''), at: Date.now() }; },
    topic() { this.topicAt = Date.now(); this.onTopic = 0; },
  };
  ctx.ackInject = (id, voice) => {
    const p = pending.get(id); if (!p) return false;
    p.waiting.delete(voice); if (!p.waiting.size) pending.delete(id);
    return true;
  };
  ctx.pendingInjects = () => [...pending.values()].map((p) => ({ ...p.msg, waiting: [...p.waiting] }));
  ctx.dropInjects = () => pending.clear();
  ctx.sysItem = (text) => ({ type: 'message', role: 'system', content: [{ type: 'input_text', text }] });
  ctx.userItem = (text, extra = []) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }, ...extra] });

  // ---------- chat (rebuilt from events: every final message rides on an event's data.msg) ----------
  const chat = new Map();
  // B201: a card that becomes its answer goes to its post time (the end), not where its work started
  const put = (m) => { if (answerSettles(chat.get(m.id), m)) chat.delete(m.id); chat.set(m.id, m); };
  const finished = new Set(prior.filter((e) => e.tag === 'JOB=' || e.tag === 'JOB!').map((e) => e.data?.job));
  for (const e of prior) {
    if (e.data?.msg?.id) { if (e.data.msg.gone) chat.delete(e.data.msg.id); else put(e.data.msg); } // B59: a withdrawn card
    else if (e.tag === 'JOB+' && e.data?.job && !finished.has(e.data.job) && e.data.runtime !== 'media') {
      chat.set(`job-${e.data.job}`, { id: `job-${e.data.job}`, who: e.data.agent || 'system', time: e.ts, via: 'chat', job: e.data.job, status: 'failed', steps: [], text: `Job ${e.data.job} was interrupted (the server restarted): ${headline(e.data.task || '')}` });
    }
  }
  let chatSeq = chat.size;
  ctx.chatList = () => [...chat.values()];
  ctx.nameOf = (id) => ctx.config.participants.find((p) => p.id === id)?.name || id;
  // upsert a chat message (`who` is a participant id or "system"); persist appends the final text to chat.md
  ctx.chatPost = (msg, { persist = true } = {}) => {
    // S24 review (2): a key-shaped string never reaches the chat list (snapshots), a stream or chat.md
    const m = redactData({ time: iso(), ...msg, id: msg.id || `c${++chatSeq}-${now().toString(36)}` });
    // B59: gone withdraws a card (a job card whose task carried nothing for the human): the app drops it
    if (m.gone) chat.delete(m.id); else put(m);
    bus.push('chat', { msg: m });
    if (persist && !m.private && !m.gone) { // a private message or answer never reaches chat.md (the agents and the record read it)
      const att = (m.attachments || []).map((a) => `\n- attachment: [${a.name}](attachments/${encodeURIComponent(a.name)})`).join('');
      store.append('chat.md', `**${hms()} ${ctx.nameOf(m.who)}${m.via === 'voice' ? ' (voice)' : m.spoken ? ' (said aloud)' : ''}:** ${m.text}${att}\n\n`).catch((e) => bus.emit('system', 'ERROR', `chat.md: ${e.message}`));
    }
    return m;
  };

  // ---------- the record: transcript.md, rebuilt from the events (speech, chat, docs, agenda, tasks, jobs, steering) ----------
  const record = createRecord({ title: config.title, nameOf: (id) => ctx.nameOf(id), kindOf: (id) => member(ctx.config, id)?.kind || 'system' });
  for (const e of prior) record.add(e);
  let writeTimer = null; let written = -1;
  const waiters = new Set();
  const flushRecord = () => store.serial('transcript.md', async () => {
    clearTimeout(writeTimer); writeTimer = null;
    if (written === record.rev) return;
    const at = record.rev;
    await store.write('transcript.md', record.markdown(), { held: true });
    written = at;
  }).catch((e) => console.error(`transcript.md: ${e.message}`));
  bus.onEmit((ev) => {
    const before = record.rev;
    record.add(ev);
    if (record.rev === before) return;
    for (const w of waiters) w();
    bus.push('record', { rev: record.rev });
    if (ev.tag === 'END') flushRecord();
    else if (!writeTimer) writeTimer = setTimeout(flushRecord, 1000);
  });
  ctx.record = Object.assign(record, {
    flush: flushRecord,
    /** resolves once the record moves past `after`, or after `ms` */
    wait: (after, ms) => new Promise((resolve) => {
      if (record.rev > after || ms <= 0) return resolve();
      const done = () => { clearTimeout(t); waiters.delete(done); resolve(); };
      const t = setTimeout(done, ms);
      waiters.add(done);
    }),
  });
  flushRecord();
  // speech lands in the record through its STT/SAY event; these keep the old call sites' contract
  ctx.transcribe = (name, text) => ({ time: hms(), name, text });
  ctx.correct = async (itemId) => ({ original: itemId ? record.get(itemId)?.text ?? null : null });

  // ---------- notes ----------
  ctx.upsertNote = (heading, body) => store.serial(ctx.config.outputs.notes, async () => {
    const f = ctx.config.outputs.notes;
    const txt = (await store.readText(f)) || `# ${ctx.config.title} - notes\n\n`;
    const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const ls = txt.split('\n');
    const start = ls.findIndex((l) => l.startsWith('## ') && norm(l.slice(3)) === norm(heading));
    const block = [`## ${heading}`, '', String(body).trim(), ''];
    if (start < 0) { await store.write(f, txt.replace(/\n*$/, '\n\n') + block.join('\n') + '\n', { held: true }); return 'added'; }
    let end = ls.findIndex((l, i) => i > start && l.startsWith('## '));
    if (end < 0) end = ls.length;
    ls.splice(start, end - start, ...block);
    await store.write(f, ls.join('\n').replace(/\n*$/, '\n'), { held: true });
    return 'updated';
  });

  return ctx;
}

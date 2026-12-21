// The bus: every event goes to the store (events.jsonl + feed.log) and to the app over SSE.
// SSE reconnect: the client passes ?since=<seq> (or Last-Event-ID); it gets a snapshot, then the missed events.
import { redactSecrets, redactData } from './keys-redact.mjs';
export const hms = (d = new Date()) => d.toTimeString().slice(0, 8);
export const oneLine = (s, max = 1000) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// B41 (10 Dec): what a card shows for a task or a job, never the prompt an agent was sent: the first line, cut at a
// sentence end or a word boundary within max characters (the full text stays in the feed and the task record)
export function headline(s, max = 100) {
  const first = String(s ?? '').split(/\n/).map((l) => l.replace(/^[\s>#*_-]+/, '').replace(/\s+/g, ' ').trim()).find(Boolean) || '';
  if (first.length <= max) return first;
  const sentence = first.slice(0, max).match(/^(.{20,}?[.?!])(?=\s)/);
  if (sentence) return sentence[1];
  const cut = first.slice(0, max - 3);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:]+$/, '')}...`;
}
export const feedLine = (ev) => `${hms(new Date(ev.ts))} ${String(ev.tag).padEnd(7)} ${ev.src}: ${oneLine(ev.text)}`;
// B153 (15 Dec 15:07:20): a watching agent read a 124-second turn cut at 1,000 characters and its hand-off cut at 300.
// What `conn-live watch` prints: the feed line, with the human's own words whole (a turn, an ask made of them, the words
// that joined one), up to a cap far above minutes of speech
export const WATCH_MAX = 20_000;
export function watchLine(ev) {
  const d = ev.data || {}; const task = d.task;
  let text = String(ev.text ?? '');
  const line = (x) => `${hms(new Date(ev.ts))} ${String(ev.tag).padEnd(7)} ${ev.src}: ${oneLine(x, WATCH_MAX * 2)}`;
  // (review: the event's text is cut at 4,000 characters when emitted: his words come from the payload, any note before
  // them, "(most likely an agent's own line ...)", from the text)
  if (ev.tag === 'STT' && typeof d.text === 'string') {
    const at = d.text ? text.indexOf(oneLine(d.text, 60)) : -1;
    return line(`${at > 0 ? text.slice(0, at) : ''}${oneLine(d.text, WATCH_MAX)}`);
  }
  if (ev.tag === 'STT') return line(text);
  if (ev.tag === 'TASK' && task?.ask && !task.private) {
    // (review: the emitted text drops a space the 300-character preview may end with)
    const cut = oneLine(task.ask, 300).trimEnd();
    if (cut.length < oneLine(task.ask, WATCH_MAX).length && text.includes(cut)) text = text.replace(cut, () => oneLine(task.ask, WATCH_MAX));
    const last = task.said?.at?.(-1);
    if (last && text.includes(`"${oneLine(last, 200)}"`)) text = text.replace(`"${oneLine(last, 200)}"`, () => `"${oneLine(last, WATCH_MAX)}"`);
    return line(text);
  }
  return feedLine(ev);
}

/** S20 review (P1): who may see a private chat message on a stream: the human's app (any stream not from the CLI), the
 *  director's watch (a CLI stream that names no agent), the agent that wrote it and the agents it was sent to; never
 *  another agent's own stream */
export const seesPrivate = (c, m) => !m?.private || !c?.fermiCli || !c.fermiAgent || c.fermiAgent === m.who || (Array.isArray(m.to) && m.to.includes(c.fermiAgent));
export function createBus({ store, prior = [] }) {
  const clients = new Set();
  const recent = prior.slice(-5000);
  let seq = prior.reduce((m, e) => Math.max(m, e.seq || 0), 0);
  const turn = { n: 0, id: 'turn-0', t0: Date.now() };

  const frame = (type, payload, id) => `${id ? `id: ${id}\n` : ''}data: ${JSON.stringify({ type, ...payload })}\n\n`;
  const taps = []; // server-side listeners on pushes (e.g. the room memory hears artifact deliveries)
  function push(type, payload = {}) {
    for (const t of taps) { try { t(type, payload); } catch (e) { console.error(`bus tap: ${e.message}`); } }
    // S24 review (2): what a stream carries is redacted like an event (a chat card, an inject with the human's words)
    const s = frame(type, redactData(payload));
    const priv = type === 'chat' && payload?.msg?.private ? payload.msg : null; // (S20 review P1: a private thread)
    for (const c of clients) { if (priv && !seesPrivate(c, priv)) continue; try { c.write(s); } catch { clients.delete(c); } }
  }

  const emitTaps = []; // called with every event, after it is logged
  // emit(src, tag, text, { dur, span, data })
  function emit(src, tag, text, extra = {}) {
    // docs/keys.md: a key-shaped string never reaches events.jsonl, feed.log or a stream (server/keys-redact.mjs)
    const ev = { seq: ++seq, ts: new Date().toISOString(), src, tag, text: redactSecrets(oneLine(text, 4000)) };
    if (extra.dur) ev.dur = extra.dur;
    if (extra.span) ev.span = extra.span;
    if (extra.data !== undefined) ev.data = redactData(extra.data);
    store.events.append(ev, feedLine(ev)).catch((e) => console.error(`events: ${e.message}`));
    recent.push(ev); if (recent.length > 6000) recent.splice(0, recent.length - 5000);
    for (const fn of emitTaps) { try { fn(ev); } catch (e) { console.error(`emit tap: ${e.message}`); } }
    const s = frame('event', { ev }, ev.seq);
    // a long turn's partial words (PARTIAL) are the director's: an agent's own stream does not carry them
    for (const c of clients) { if (tag === 'PARTIAL' && c.fermiAgent) continue; try { c.write(s); } catch { clients.delete(c); } }
    return ev;
  }

  function newTurn() { turn.n += 1; turn.id = `turn-${turn.n}`; turn.t0 = Date.now(); return turn.id; }
  const span = (id, parent = turn.id, t0 = turn.t0) => ({ id, parent, start: Date.now() - t0 });

  // snapshot() is built synchronously with the subscription, so nothing can fall between them
  // tab: the app's tab id (the controller lease is free once its tab has no open stream)
  function addClient(req, res, since, snapshot, tab = null) {
    res.fermiTab = tab;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': connected\n\n');
    const snap = redactData(snapshot(res)); // (S20 review P1: its chat filtered for this stream; S24 review 2: redacted)
    const from = Number.isFinite(since) ? since : null;
    const oldest = recent[0]?.seq ?? seq + 1;
    const gap = from !== null && from < oldest - 1;
    res.write(frame('snapshot', { ...snap, seq, since: from, ...(gap ? { events_reset: true } : {}) }, seq || undefined));
    // the replay: events from before this version (or a prior run's log) are redacted again on their way out
    if (from !== null) for (const ev of (gap ? recent.slice(-1000) : recent.filter((e) => e.seq > from)).filter((e) => e.tag !== 'PARTIAL' || !res.fermiAgent)) res.write(frame('event', { ev: redactData(ev) }, ev.seq));
    clients.add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* closed */ } }, 20000);
    const done = () => { clearInterval(ping); if (clients.delete(res) && tab && !hasTab(tab)) api.onTabGone?.(tab); };
    res.on('close', done); res.on('error', done); req.on('error', done);
  }
  const closeAll = () => { for (const c of clients) { try { c.end(); } catch { /* closed */ } } clients.clear(); };

  const hasTab = (tab) => !!tab && [...clients].some((c) => c.fermiTab === tab);
  const api = { emit, push, tap: (fn) => taps.push(fn), onEmit: (fn) => emitTaps.push(fn), addClient, closeAll, clients, hasTab, onTabGone: null, recent, newTurn, span, turn, get seq() { return seq; } };
  return api;
}

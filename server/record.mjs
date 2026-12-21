// The record: one clean, chronological account of a room, built by code from events.jsonl (the raw evidence).
// Speech from every voice and the human, the chat, and what agents did (docs written, agenda moves, tasks, background
// jobs, the director's steering) merge into one timeline that people and agents read instead of the raw feed.
// - Pure: createRecord(opts).add(ev) for every event, in order; the same events always give the same record, so a
//   restart, a correction or an offline re-render (`conn-live transcript <dir>`) all agree.
// - Speech sits at the moment it started (the human's VAD start, the voice's response start), not when its text
//   arrived, so a late transcript lands where it was said.
// - A reply cut off by the human is marked; a cut-off scrap of a few words is dropped (nobody heard it).
// - Corrections (FIX) rewrite the line in place and say so.
// - A reworded agenda item (AGENDA with data.reworded) is one note: "Agenda: reworded 3. old => new".
// - A reply the app stopped before anyone heard it (PREEMPT) is left out; the director's aloud line (VOICE) is marked
//   cut off when the human spoke over it, and left out when it never played (CLIP).
// - Every entry carries `rev`, the seq of the last event that changed it: readers follow with since(rev).

import { stripTags } from './speech.mjs';

export const RECORD_MARK = '<!-- conn-live record: built from events.jsonl. Do not edit: it is rebuilt; fix a misheard line in the app (room.correct). -->';
export const LEGACY_RECORD_MARK = '<!-- fermi-live record:'; // the earlier name's mark: still a record, rebuilt in place

const TIME = (t) => new Date(t).toTimeString().slice(0, 8);
const clip = (s, n) => { const t = String(s ?? '').trim(); return t.length > n ? `${t.slice(0, n - 3).trimEnd()}...` : t; };
const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;
export const mins = (ms) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 60_000))} min` : `${Math.round(ms / 60_000)} min`);
const FILLER = [
  [/\b(?:uh+|erm+|hmm+|mm-hmm)\b[,.]?\s*/gi, ''], // hesitation sounds that are never words
  [/\bum+(?:[,.]\s*|\s+(?=(?:uh|um|the|a|I|we|so|and|like)\b))/gi, ''], // "um" only where it is plainly a hesitation
  [/,\s*(?:like|you know|I mean|kind of|sort of)\s*,\s*/gi, ' '], // ", like," as filler between commas
  [/(^|[.!?]\s+)(?:[Ss]o|[Ll]ike|[Oo]kay,? so),\s*([a-z])/g, (m, a, c) => a + c.toUpperCase()], // "So, we..." opening a sentence
  [/\b(I|the|a|an|we|it|and|to|of|in|you|my|this|is|they)(?:,?\s+\1\b)+/gi, '$1'], // stutters on short function words only
  [/\s+,/g, ','], [/,{2,}/g, ','], [/\s{2,}/g, ' '],
];
/** Clean verbatim for reading: hesitations, comma-bounded fillers and stutters out; the words that carry meaning stay. */
export function cleanVerbatim(text) {
  let t = String(text || '');
  for (const [re, by] of FILLER) t = t.replace(re, by);
  t = t.replace(/^,\s*/, '').trim();
  return t && t !== String(text || '').trim() ? t[0].toUpperCase() + t.slice(1) : t;
}
const MERGE_GAP_MS = 45_000;
const COLLAPSE_MS = 120_000;
const SCRAP_WORDS = 5;

/**
 * @param {{ nameOf?: (id: string) => string, kindOf?: (id: string) => string, title?: string }} opts
 *   kindOf returns 'human' | 'voice' | 'agent' | 'system' for a participant id.
 */
export function createRecord({ nameOf = (id) => id, kindOf = () => 'agent', title = 'Room' } = {}) {
  const entries = new Map(); // id -> entry
  const vadStart = new Map(); // item_id -> ms
  const respStart = new Map(); // response_id -> ms
  const cancelled = new Set(); // response_id
  const sayByResp = new Map(); // response_id -> entry id
  const unheardResp = new Set(); // response_id the app stopped before any audio (PREEMPT)
  const aloudByUrl = new Map(); // clip url -> entry id of the director's aloud line
  const clipFate = new Map(); // clip url -> 'cut' | 'dropped' (a CLIP can arrive before or after its VOICE)
  const agenda = new Map(); // agenda id -> { n, text }
  const fileRuns = new Map(); // fileKey -> entry id of the open run
  let curItem = null; // the agenda item that is `now` (in arrival order)
  const playing = new Map(); // voice id -> entry id of its last reply still playing
  let cache = null; // { rev, list }
  let rev = 0;
  const people = new Set();

  const put = (e, seq) => {
    const prev = entries.get(e.id);
    const next = { ...prev, ...e, rev: seq };
    entries.set(e.id, next);
    rev = Math.max(rev, seq);
    return next;
  };
  const note = (ev, id, text, extra = {}) => (ev.src && ev.src !== 'system' && ev.src !== 'tool' && people.add(ev.src), put({ id, kind: 'note', t: Date.parse(ev.ts), who: ev.src, text, ...extra }, ev.seq));

  function add(ev) {
    if (!ev || !ev.tag) return;
    const t = Date.parse(ev.ts) || 0;
    const d = ev.data || {};
    switch (ev.tag) {
      case 'VAD': if (ev.text === 'speech started' && d.item_id) vadStart.set(d.item_id, t); break;
      case 'RT':
        if (ev.text === 'audio stopped') playing.delete(ev.src); // the reply played out
        if (ev.text === 'response.created' && d.response_id) respStart.set(d.response_id, t);
        break;
      case 'BARGE':
        if (ev.text === 'audio cleared' && playing.has(ev.src)) { // cut while playing (the text had already finished)
          const id = playing.get(ev.src); playing.delete(ev.src);
          if (entries.has(id)) put({ id, cut: true }, ev.seq);
        }
        if (d.response_id) {
          cancelled.add(d.response_id);
          const id = sayByResp.get(d.response_id);
          if (id && entries.has(id)) put({ id, cut: true }, ev.seq);
        }
        break;
      case 'STT': case 'SAY': {
        const text = String(d.text ?? ev.text ?? '').trim();
        if (!text) break;
        const human = ev.tag === 'STT';
        const start = human ? (vadStart.get(d.item_id) ?? t) : (respStart.get(d.response_id) ?? t);
        const id = `s:${d.item_id || ev.seq}`;
        if (!human && d.response_id) sayByResp.set(d.response_id, id);
        if (!human) playing.set(ev.src, id);
        people.add(ev.src);
        put({ id, kind: 'speech', t: Math.min(start, t), who: ev.src, text, via: 'voice', item: d.item_id, cut: !human && cancelled.has(d.response_id), ...(d.unsure ? { unsure: true } : {}), ...(!human && unheardResp.has(d.response_id) ? { unheard: true } : {}) }, ev.seq);
        break;
      }
      case 'PREEMPT': {
        if (!d.response_id) break;
        unheardResp.add(d.response_id);
        const id = sayByResp.get(d.response_id);
        if (id && entries.has(id)) put({ id, unheard: true }, ev.seq);
        break;
      }
      case 'VOICE': { // the director said something aloud (TTS)
        if (!d.url) break;
        // B288 review: the same line rendered again because its first clip never started: still one utterance
        if (d.retry_of && aloudByUrl.has(d.retry_of)) { aloudByUrl.set(d.url, aloudByUrl.get(d.retry_of)); break; }
        people.add(ev.src);
        const id = `v:${ev.seq}`;
        aloudByUrl.set(d.url, id);
        const fate = clipFate.get(d.url);
        put({ id, kind: 'speech', t, who: ev.src, text: String(ev.text || '').trim(), via: 'aloud', ...(fate === 'cut' ? { cut: true } : fate === 'dropped' ? { unheard: true } : {}) }, ev.seq);
        break;
      }
      case 'CLIP': {
        if (d.url && d.resumed) { // a noise had cut it: it was picked up again (B93)
          clipFate.delete(d.url); const id = aloudByUrl.get(d.url);
          if (id && entries.has(id)) put({ id, cut: false }, ev.seq);
          break;
        }
        if (!d.url || (d.status !== 'cut' && d.status !== 'dropped')) break;
        clipFate.set(d.url, d.status);
        const id = aloudByUrl.get(d.url);
        if (id && entries.has(id)) put({ id, ...(d.status === 'cut' ? { cut: true } : { unheard: true }) }, ev.seq);
        break;
      }
      case 'FIX': {
        const id = d.item_id && `s:${d.item_id}`;
        if (id && entries.has(id)) { const e = entries.get(id); put({ id, text: d.text, original: e.original ?? e.text }, ev.seq); }
        else note(ev, `fix:${ev.seq}`, `Correction: ${d.original ? `"${d.original}" should read ` : ''}"${d.text}"`);
        break;
      }
      case 'CHAT': {
        const m = d.msg; if (!m?.text && !m?.attachments?.length) break;
        if (m.job) break; // a job's chat card; JOB= carries the result
        if (m.spoken) break; // B59: a quiet copy of words said aloud: the VOICE line is the record
        people.add(m.who);
        put({ id: `c:${m.id || ev.seq}`, kind: 'speech', t: Date.parse(m.time) || t, who: m.who, text: String(m.text || '').trim(), via: 'chat', attachments: (m.attachments || []).map((a) => a.name) }, ev.seq);
        break;
      }
      case 'ATTACH': note(ev, `a:${d.name}`, `${nameOf(ev.src)} attached ${d.name}`, { attach: d.name }); break;
      case 'VISION': if (!d.done) note(ev, `vis:${ev.seq}`, String(ev.text || '').replace(/ \(one click to add, or agenda\.add_items\)/, '').replace(/; refine the wording.*$/, '')); break; // what an image said and what the room did with it
      case 'AGENDA': {
        const it = d.item; if (!it) break;
        // the human removed it from the dropdown: one note, and it is no longer the current item
        if (d.removed) { note(ev, `ag-:${it.id}:${ev.seq}`, `Agenda: removed ${agenda.get(it.id)?.n ?? it.id}. ${clip(it.text, 140)}`, { agendaId: it.id, group: 'agenda-edit' }); if (curItem === it.id) curItem = null; break; }
        const n = (d.items || []).findIndex((x) => x.id === it.id) + 1 || it.id;
        agenda.set(it.id, { n, text: it.text });
        // a reworded item (agenda.set_item text): one note; a text-only edit changes nothing else
        if (typeof d.reworded === 'string' && d.reworded !== it.text) note(ev, `ag~t:${it.id}:${ev.seq}`, `Agenda: reworded ${n}. ${clip(d.reworded, 100)} => ${clip(it.text, 140)}`, { agendaId: it.id, group: 'agenda-edit' });
        if (d.text_only) break;
        if (Array.isArray(d.added) && d.added.length > 1) {
          for (const x of d.added) agenda.set(x.id, { n: (d.items || []).findIndex((y) => y.id === x.id) + 1 || x.id, text: x.text });
          note(ev, `ag+:${it.id}`, `Agenda: added ${d.added.map((x) => `${agenda.get(x.id).n}. ${clip(x.text, 80)}`).join(' / ')}`, { group: 'agenda-add' });
        } else if (/^added /.test(ev.text)) note(ev, `ag+:${it.id}`, `Agenda: added ${n}. ${clip(it.text, 140)}`, { group: 'agenda-add' });
        else if (it.status === 'now' && curItem === it.id) { /* already the current item: same chapter */ }
        else if (it.status === 'now') put({ id: `sec:${it.id}:${ev.seq}`, kind: 'section', t, who: ev.src, n, agendaId: it.id, text: `${n}. ${clip(it.text, 120)}` }, ev.seq);
        else if (it.status === 'done') note(ev, `ag=:${it.id}:${ev.seq}`, `Done with ${n}${it.outcome ? `: ${clip(it.outcome, 300)}` : ''}`, { agendaId: it.id, outcome: it.outcome || '', closes: true });
        else if (it.status === 'parked') note(ev, `ag~:${it.id}:${ev.seq}`, `Parked ${n}. ${clip(it.text, 100)}`, { agendaId: it.id, closes: true });
        if (it.status === 'now') curItem = it.id; else if (curItem === it.id) curItem = null;
        break;
      }
      case 'FILE': case 'DRAW': {
        const a = d.artifact; if (!a || /\.choices\.json$/.test(a.id)) break;
        const who = a.writer || ev.src;
        // a run of versions of one doc by one writer is one line: "Claude wrote answers.md (v3 to v7)"
        const key = `f:${a.id}:${who}`;
        const run = entries.get(fileRuns.get(key));
        if (run && t - run.tLast < COLLAPSE_MS && run.during === curItem) put({ id: run.id, vTo: a.version, tLast: t }, ev.seq);
        else { const id = `${key}:${ev.seq}`; fileRuns.set(key, id); put({ id, kind: 'note', t, who, fileKey: key, file: a.id, vFrom: a.version, vTo: a.version, tLast: t, during: curItem, text: '' }, ev.seq); }
        break;
      }
      case 'CHOICE': note(ev, `ch:${ev.seq}`, `${nameOf(ev.src)} picked "${d.title || d.option}"${/"([^"]+)"/.test(ev.text) ? ` for "${ev.text.match(/"([^"]+)"/)[1]}"` : ''}`); break;
      case 'STEER': if (d.text) note(ev, `st:${ev.seq}`, `${nameOf(ev.src)} to the voice: ${clip(d.text, 600)}`, { aside: true }); break;
      case 'WHISPER': note(ev, `wh:${ev.seq}`, `${nameOf(ev.src)} whispered: ${clip(ev.text, 600)}`, { aside: true }); break;
      case 'TO-DIRECTOR': note(ev, `td:${ev.seq}`, `${nameOf(ev.src)} to the director: ${clip(d.text || ev.text, 600)}`, { aside: true }); break;
      // a named agent's job is that agent's work ("Gemini started on ..."); its task answer is already its chat line
      case 'JOB+': note(ev, `j:${d.job}`, d.named ? `${nameOf(d.agent)} started on ${d.task_id ? `${d.task_id}: ` : ''}${clip(d.task || ev.text, 300)}` : `Background job ${d.job} started: ${clip(d.task || ev.text, 300)}`); break;
      case 'JOB=': case 'JOB!': {
        const ok = ev.tag === 'JOB=';
        const who = d.named ? nameOf(d.agent) : `Background job ${d.job}`;
        // B226 review: an answer's room block may carry its speech tags ({"say": "[warmly] ..."}): the record has its words only
        const text = ok ? (d.named && d.task_id ? `${who} answered ${d.task_id}` : `${who} answered: ${clip(stripTags(d.result || ev.text), 1200)}`) : `${who} failed: ${clip(stripTags(d.result || ev.text), 300)}`;
        note(ev, `j=:${d.job}`, text);
        break;
      }
      case 'TASK': {
        const m = ev.text.match(/^(t\d+)\s+(.*)$/s);
        if (m) note(ev, `t:${m[1]}:${ev.seq}`, `Task ${m[1]} ${clip(m[2], 400)}`, { task: m[1] });
        break;
      }
      case 'ASK': case 'COMMENT': note(ev, `cm:${ev.seq}`, clip(ev.text, 600)); break;
      case 'END': note(ev, 'end', `Room ended${d.summary ? `. Summary: ${clip(d.summary, 2000)}` : ''}`); break;
      case 'REOPEN': note(ev, 'reopen', 'Room reopened'); break;
      case 'FLAG': if (!d.diagnose) note(ev, `fl:${ev.seq}`, clip(ev.text, 300)); break; // B181: a diagnose hit is the director's, not the record's
      case 'ARCHIVE': case 'UI': note(ev, `ui:${ev.seq}`, clip(ev.text, 300)); break; // v1.10
      default: break;
    }
  }

  const fileText = (e) => `${nameOf(e.who)} ${e.vFrom === 1 && e.vTo === 1 ? 'created' : 'wrote'} ${e.file} (${e.vFrom === e.vTo ? `v${e.vTo}` : `v${e.vFrom} to v${e.vTo}`})`;

  const scrap = (e) => e.unheard || (e.kind === 'speech' && e.via === 'voice' && e.cut && words(e.text) < SCRAP_WORDS);
  /** Unmerged entries changed after `after`, in the order they changed (for followers: each line once, sent again if it
   *  changes; one that became an unheard scrap comes back with `removed: true` so a follower can withdraw it). */
  function atoms(after = 0) {
    return [...entries.values()].filter((e) => e.rev > after)
      .map((e) => (scrap(e) ? { ...e, removed: true } : e.fileKey ? { ...e, text: fileText(e) } : e))
      .map((e) => ({ ...e, chapter: chapters().of.get(e.id) ?? null, ...(e.kind === 'section' ? chapters().heads.get(e.id) : {}) })).sort((a, b) => a.rev - b.rev);
  }

  /** Chapters, from the agenda's own transitions in time order: an item's chapter runs from its `now` until it is done,
   *  parked or another item becomes `now`; speech outside any open item has no chapter. Returns entry id -> chapter n,
   *  and for each heading its duration and outcome. Cached per rev. */
  let chapCache = null;
  function chapters() {
    if (chapCache?.rev === rev) return chapCache;
    const byT = [...entries.values()].filter((e) => !scrap(e)).sort((a, b) => a.t - b.t || a.rev - b.rev);
    const of = new Map(); const heads = new Map(); // heading id -> { dur, outcome }
    let open = null; // { id, n, agendaId, t }
    const close = (at) => { if (open) { heads.get(open.id).dur = Math.max(0, at - open.t); open = null; } };
    for (const e of byT) {
      if (e.kind === 'section') { close(e.t); open = { id: e.id, n: e.n, agendaId: e.agendaId, t: e.t }; heads.set(e.id, { dur: 0 }); }
      of.set(e.id, open ? open.n : null);
      if (e.closes) {
        // the outcome belongs to that item's latest heading, whichever is open now
        const head = [...heads.keys()].reverse().find((h) => entries.get(h)?.agendaId === e.agendaId);
        if (head && e.outcome) heads.get(head).outcome = e.outcome;
        if (open && open.agendaId === e.agendaId) close(e.t);
      }
    }
    if (open) close(Math.max(...byT.map((e) => e.tLast || e.tEnd || e.t)));
    chapCache = { rev, of, heads };
    return chapCache;
  }

  /** Entries in time order, merged for reading: one speaker's consecutive lines in one medium become one turn. */
  function list() {
    if (cache?.rev === rev) return cache.list;
    const chatAttached = new Set([...entries.values()].flatMap((e) => e.attachments || []));
    const raw = [...entries.values()]
      .filter((e) => !scrap(e)) // unheard scraps
      .filter((e) => !(e.attach && chatAttached.has(e.attach)))
      .map((e) => (e.fileKey ? { ...e, text: fileText(e) } : e))
      .sort((a, b) => a.t - b.t || a.rev - b.rev);
    const out = [];
    for (const e of raw) {
      const p = out[out.length - 1];
      if (p && e.kind === 'speech' && p.kind === 'speech' && p.who === e.who && p.via === e.via && !p.unsure === !e.unsure && !p.cut && e.t - (p.tEnd || p.t) < MERGE_GAP_MS) {
        p.parts.push(e.text); p.cut = e.cut; p.tEnd = e.t; p.rev = Math.max(p.rev, e.rev); p.ids.push(e.id);
        if (e.attachments?.length) p.attachments = [...(p.attachments || []), ...e.attachments];
        if (e.original) p.original ||= e.original;
      } else if (p && e.group && p.group === e.group) {
        p.parts.push(e.text); p.rev = Math.max(p.rev, e.rev); p.ids.push(e.id);
      } else out.push({ ...e, ids: [e.id], parts: [e.text] });
      if (e.kind === 'speech') { const q = out[out.length - 1]; (q.items ||= []).push({ item: e.item, text: e.text, original: e.original }); }
    }
    for (const e of out) { e.text = e.parts.join(e.group ? '\n' : ' '); delete e.parts; }
    // chapters: every entry knows its agenda item; a chapter heading knows how long it ran and how it ended
    const ch = chapters();
    for (const e of out) {
      e.chapter = ch.of.get(e.id) ?? null;
      if (e.kind === 'section') Object.assign(e, ch.heads.get(e.id) || {});
    }
    cache = { rev, list: out };
    return out;
  }

  /** One entry as one plain line, for terminals and agents. */
  const line = (e) => {
    const at = TIME(e.t);
    if (e.kind === 'section') return `${at} == ${e.text}${e.dur > 30_000 ? ` · ${mins(e.dur)}` : ''} ==`;
    if (e.kind === 'note') return `${at} · ${e.text.replace(/\s*\n+\s*/g, ' / ')}`;
    const att = e.attachments?.length ? ` [attached: ${e.attachments.join(', ')}]` : '';
    return `${at} ${nameOf(e.who)}${e.via === 'chat' ? ' (chat)' : e.via === 'aloud' ? ' (aloud)' : ''}: ${e.text.replace(/\s*\n+\s*/g, ' ')}${e.cut ? ' (cut off)' : ''}${e.original ? ' (corrected)' : ''}${att}`;
  };

  function markdown({ clean = false } = {}) {
    const ls = clean ? list().map((e) => (e.kind === 'speech' ? { ...e, text: cleanVerbatim(e.text) } : e)) : list();
    const ts = ls.map((e) => e.t).filter(Boolean);
    const [first, last] = ts.length ? [Math.min(...ts), Math.max(...ts.concat(ls.map((e) => e.tEnd || 0)))] : [0, 0];
    const span = first ? `${new Date(first).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · ${TIME(first).slice(0, 5)} to ${TIME(last).slice(0, 5)}` : '';
    const order = { human: 0, voice: 1, agent: 2 };
    const who = [...people].filter((p) => p && p !== 'system' && kindOf(p) !== 'system')
      .sort((a, b) => (order[kindOf(a)] ?? 3) - (order[kindOf(b)] ?? 3)).map(nameOf).join(', ');
    const head = [RECORD_MARK, `# ${title}`, '', [span, who].filter(Boolean).join(' · '), ''];
    const body = ls.map((e) => {
      const at = TIME(e.t);
      if (e.kind === 'section') return `## ${e.text}${e.dur > 30_000 ? ` · ${mins(e.dur)}` : ''}`;
      if (e.kind === 'note') return e.text.split('\n').map((l, i) => `> ${i ? '' : `${at} · `}${l}`).join('  \n');
      const att = (e.attachments || []).map((n) => `\n- attached: [${n}](attachments/${encodeURIComponent(n)})`).join('');
      return `**${at} ${nameOf(e.who)}${e.via === 'chat' ? ' (chat)' : e.via === 'aloud' ? ' (aloud)' : ''}:** ${e.text}${e.cut ? ' _(cut off)_' : ''}${e.original ? ' _(corrected)_' : ''}${att}`;
    });
    return `${head.join('\n')}\n${body.join('\n\n')}\n`;
  }

  return {
    add,
    list,
    line,
    markdown,
    /** merged entries changed after `after` (a rev), oldest first */
    atoms,
    get: (itemId) => entries.get(`s:${itemId}`),
    get rev() { return rev; },
  };
}

// B97 (11 Dec test: "the goal is for the agent to do all the hard work"): agents run the settings on their own, and the
// human is told neatly. Every setting an agent changes is kept with what it was; changes made together are one batch, summed up in
// one chat line with an Undo ("Claude changed 2 settings: turn taking from Low to Medium, ..."); and the app shows a small
// badge on the settings icon until he has looked. Nothing is said aloud and the host voice is not told: it does not
// manage settings. State: state.json `settings_log` { list: [{ id, batch, by, at, path, label, from, to, applies, undone? }], seen }.
import { err } from './store.mjs';

export const BATCH_MS = 6_000; // changes this close together are one line
export const BATCH_MAX_MS = 30_000; // ... but he never waits longer than this to be told
const KEEP = 60;

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const get = (o, path) => path.reduce((x, k) => (Array.isArray(x) ? x.find((y) => y?.id === k) : x?.[k]), o);

// the settings panel's own words (app/src/components/settings.tsx), then the room's
const NAMES = {
  title: 'the room\'s title', playbook: 'the playbook', layout: 'the first layout', search_roots: 'the folders agents may read', memory_roots: 'the memory folders', director_chat_jobs: 'answers in the chat when the director is away',
  'transcription.enabled': 'transcription', 'transcription.model': 'the transcription model', 'transcription.live_captions': 'live captions', 'transcription.captions_model': 'the captions model', 'transcription.vocab': 'the words to listen for',
  'brain.model': 'the research model', 'brain.allowed_tools': 'the research tools', 'brain.effort': 'the research effort', 'host.mode': 'the host mode', 'host.shadow': 'the thin host shadow',
  'meeting.budget_min': 'the time budget', 'meeting.nudges': 'time reminders', 'meeting.agenda_follow': 'the agenda keeping itself', 'meeting.agenda_model': 'the agenda helper\'s model', 'meeting.agenda_max': 'open agenda items at most',
  'meeting.speech_guard': 'lists kept out of speech', 'room.ack': 'quick acknowledgements', 'room.unmute_by': 'who can unmute you',
};
const FIELDS = { name: 'name', voice: 'voice', model: 'model', eagerness: 'turn taking', patience_ms: 'the pause before it answers', context_tokens: 'how much of the talk it keeps', speak_aloud: 'speaking aloud', tts_model: 'speech model', tts_instructions: 'speaking style', tts_tag: 'default speaking tag', voice_hint: 'voice hint', effort: 'effort', attached: 'live session', paused: 'paused' };
const human = (k) => k.replace(/[_.]+/g, ' ');
/** A setting's name as he would say it: "turn taking", "Claude's voice", "live captions" */
export function labelOf(path, nameOf = (id) => id, hostId = null) {
  if (path[0] === 'participants') {
    const f = FIELDS[path[2]] || human(path[2] || '');
    return path[2] === 'eagerness' && path[1] === hostId ? f : `${nameOf(path[1])}'s ${f.replace(/^the /, '')}`;
  }
  return NAMES[path.join('.')] || human(path.join(' '));
}
const word = (v) => {
  if (v === undefined || v === null || v === '') return 'not set';
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  if (Array.isArray(v)) return v.length ? `${v.length} item${v.length === 1 ? '' : 's'}` : 'none';
  if (isObj(v)) return 'changed';
  const s = String(v).replace(/\s+/g, ' ');
  return s.length > 40 ? `${s.slice(0, 37)}...` : /^(low|medium|high|auto|max|xhigh)$/.test(s) ? s[0].toUpperCase() + s.slice(1) : s;
};
/** One change in words: "turn taking from Low to Medium", "live captions off" */
export function sayChange(c) {
  if (typeof c.to === 'boolean') return `${c.label} ${word(c.to)}`;
  if (Array.isArray(c.to) || isObj(c.to) || String(c.to ?? '').length > 40 || /[.!?]$/.test(String(c.to ?? ''))) return c.label; // a list, a paragraph: its name is enough
  return c.from === undefined || c.from === null || c.from === '' ? `${c.label} to ${word(c.to)}` : `${c.label} from ${word(c.from)} to ${word(c.to)}`;
}
/** The one line for a batch */
export function batchLine(name, list) {
  const n = list.length;
  const later = list.some((c) => c.applies === 'next_session');
  return `${name} changed ${n === 1 ? 'a setting' : `${n} settings`}: ${list.slice(0, 5).map(sayChange).join(', ')}${n > 5 ? `, and ${n - 5} more` : ''}.${later ? ' It takes effect the next time you join.' : ''}`;
}

export function createSettingsLog(ctx) {
  const st = (ctx.state.settings_log ||= { list: [], seen: 0 });
  st.list ||= []; st.seen ||= 0;
  let seq = st.list.reduce((m, c) => Math.max(m, c.id), 0);
  const revs = (st.revs ||= {}); // setting -> how many times anybody wrote it: a later choice is seen even when the value is the same again
  const keyOf = (path) => path.join('.');
  /** Every write of a setting, by anyone (applySettings) */
  // (an agent writing the value it already had chose nothing new; the human doing so did)
  const touch = (applied, patch, { human = true, before, after } = {}) => { for (const p of pathsOf(applied, patch)) if (human || !same(get(before, p), get(after, p))) revs[keyOf(p)] = (revs[keyOf(p)] || 0) + 1; ctx.saveState?.(); };
  const open = new Map(); // agent -> { batch, since, timer, msg }
  const live = (c) => !c.undone;
  const unseen = () => st.list.filter((c) => c.id > st.seen && live(c)).length;
  const snapshot = () => ({ unseen: unseen(), recent: st.list.slice(-12).reverse().map((c) => ({ ...c, text: sayChange(c), who: ctx.nameOf(c.by) })) });
  const push = () => { ctx.saveState?.(); ctx.bus.push('settings_log', { settings_log: snapshot() }); };

  /** The leaves a patch changes: [path] (participants by id, one level into a section) */
  function pathsOf(applied, patch) {
    const out = [];
    for (const k of applied) {
      if (/^participants\./.test(k)) { const [, id, ...f] = k.split('.'); out.push(['participants', id, f.join('.')]); } else if (isObj(patch[k])) for (const f of Object.keys(patch[k])) out.push([k, f]);
      else if (k in patch) out.push([k]);
    }
    return out;
  }
  /** After an agent's settings.set: before and after are the room's config around it. */
  function record(by, patch, applied, { before, after, applies }) {
    const b = open.get(by) || { batch: `s${Date.now().toString(36)}${++seq}`, since: Date.now() };
    const hostId = ctx.config.participants.find((p) => p.kind === 'voice' && p.role === 'host')?.id || ctx.config.participants.find((p) => p.kind === 'voice')?.id;
    let n = 0;
    for (const path of pathsOf(applied, patch)) {
      const from = get(before, path); const to = get(after, path);
      if (same(from, to)) continue;
      const prior = st.list.find((c) => c.batch === b.batch && live(c) && keyOf(c.path) === keyOf(path) && c.rev === (revs[keyOf(path)] || 0) - 1); // (nobody else wrote it in between)
      if (prior) { if (same(prior.from, to)) st.list.splice(st.list.indexOf(prior), 1); else Object.assign(prior, { to, rev: revs[keyOf(path)] || 0, at: new Date(ctx.now()).toISOString() }); n += 1; continue; } // the same setting again: one change
      st.list.push({ id: ++seq, batch: b.batch, by, at: new Date(ctx.now()).toISOString(), path, label: labelOf(path, ctx.nameOf, hostId), ...(from === undefined ? {} : { from }), to, applies, rev: revs[keyOf(path)] || 0, base: (revs[keyOf(path)] || 1) - 1 });
      n += 1;
    }
    if (!n) return;
    if (st.list.length > KEEP) st.list.splice(0, st.list.length - KEEP);
    push();
    clearTimeout(b.timer); open.set(by, b);
    b.timer = setTimeout(() => tell(by), Math.max(0, Math.min(ctx.settingsBatchMs ?? BATCH_MS, b.since + BATCH_MAX_MS - Date.now())));
    b.timer.unref?.();
  }
  function tell(by) {
    const b = open.get(by); if (!b) return;
    clearTimeout(b.timer); open.delete(by);
    const list = st.list.filter((c) => c.batch === b.batch && live(c));
    if (!list.length || ctx.live?.() === false) return;
    const text = batchLine(ctx.nameOf(by), list);
    const msg = ctx.chatPost({ id: `settings-${b.batch}`, who: 'system', via: 'chat', text, actions: [{ id: 'undo', label: 'Undo', action: 'settings.undo', args: { batch: b.batch }, quiet: true }] });
    ctx.bus.emit('system', 'CHAT', `system: ${text}`, { data: { msg } });
  }

  /** Put a batch (or the last one, or one change) back as it was. A setting changed again since is left alone. */
  async function undo({ batch, id } = {}, call, apply) {
    const want = id ? st.list.filter((c) => c.id === id) : st.list.filter((c) => c.batch === (batch || st.list.findLast(live)?.batch));
    const list = want.filter(live);
    if (!want.length) throw err(404, 'no such settings change');
    if (!list.length) return { ok: true, undone: [], note: 'Already undone.' };
    const moved = list.filter((c) => !same(get(ctx.config, c.path), c.to) || (c.rev ?? 0) !== (revs[keyOf(c.path)] || 0));
    const back = list.filter((c) => !moved.includes(c));
    const patch = {};
    for (const c of back) {
      if (c.path[0] === 'participants') { const ps = (patch.participants ||= []); let p = ps.find((x) => x.id === c.path[1]); if (!p) ps.push(p = { id: c.path[1] }); p[c.path[2]] = c.from ?? null; } else if (c.path.length === 1) patch[c.path[0]] = c.from; else (patch[c.path[0]] ||= {})[c.path[1]] = c.from ?? null;
    }
    if (back.length) await apply(patch);
    // the change before it, by an agent and with nobody's in between, is the one in force again: it can be undone in its turn
    for (const c of back) { const p = st.list.findLast((x) => x !== c && live(x) && x.id < c.id && keyOf(x.path) === keyOf(c.path) && same(x.to, c.from)); if (p && p.rev === c.base && !back.includes(p)) p.rev = revs[keyOf(c.path)] || 0; }
    for (const c of list) c.undone = new Date(ctx.now()).toISOString();
    for (const b of new Set(list.map((c) => c.batch))) {
      const m = ctx.chatList?.().find((x) => x.id === `settings-${b}`);
      if (m && !st.list.some((c) => c.batch === b && live(c))) { const msg = ctx.chatPost({ ...m, text: `${m.text.replace(/ _\(.*\)_$/, '')} _(undone${moved.length ? ', except what changed since' : ''})_`, actions: [] }, { persist: false }); ctx.bus.emit('system', 'CHAT', `system: ${msg.text}`, { data: { msg } }); }
    }
    push();
    return { ok: true, undone: back.map(sayChange), ...(moved.length ? { kept: moved.map((c) => c.label), note: 'What changed again since was left as it is.' } : {}) };
  }
  /** He opened the settings: the badge goes. */
  function see() { const last = st.list.at(-1)?.id || 0; if (st.seen < last) { st.seen = last; push(); } return snapshot(); }
  return { record, touch, undo, see, snapshot, tell, stop: () => { for (const b of open.values()) clearTimeout(b.timer); open.clear(); } };
}

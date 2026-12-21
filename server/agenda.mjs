// The one topic model: agenda.md, written only by the server (decision 1): agenda actions are the only path, each
// revision-checked (expected_rev, 409 when stale) and committed in one transaction. Stable ids ("1.", "2." are
// preserved), statuses now|next|parked|done, and a one-line outcome under each item. B53 (contract "B53 agenda titles"): an item may
// carry a short title and a detail (the dropdown shows one line of each); without them the title comes from the text.
//
//   1. [now] Pricing
//      - title: Pricing
//      - detail: per seat or per agent hour
//   2. [done] Who is it for
//      - outcome: solo founders first
import { err } from './store.mjs';
import { freshQuestions, sameQuestion } from './attachments.mjs';

export const STATUSES = ['now', 'next', 'parked', 'done'];
const LEGACY = { open: 'next', live: 'now' };

export function parseAgenda(txt, legacy = {}) {
  const items = [];
  for (const line of String(txt || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)[.)]\s+(?:\[(\w+)\]\s+)?(.+?)\s*$/);
    if (m) {
      const id = Number(m[1]);
      const st = m[2] ? (LEGACY[m[2]] || m[2]) : (LEGACY[legacy?.[id]] || legacy?.[id] || 'next');
      items.push({ id, text: m[3], status: STATUSES.includes(st) ? st : 'next', outcome: '' });
      continue;
    }
    const o = line.match(/^\s+[-*]\s+(outcome|title|detail):\s*(.+?)\s*$/i);
    if (o && items.length) items[items.length - 1][o[1].toLowerCase()] = o[2];
  }
  return items;
}
const sub = (k, v) => (v ? `\n   - ${k}: ${v}` : '');
export const formatAgenda = (items) => `${items.map((it) => `${it.id}. [${it.status}] ${it.text}${sub('title', it.title)}${sub('detail', it.detail)}${sub('outcome', it.outcome)}`).join('\n')}\n`;

/** B53: what the dropdown shows of an item when nobody gave it a title: a short text is its own title; "Head: the rest"
 *  splits at the colon; a long one is cut at a word near TITLE_MAX and the whole text becomes the detail. */
export const TITLE_MAX = 48;
export function titleOf(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= TITLE_MAX) return { title: t, detail: '' };
  const head = t.match(/^([^:]{2,48}):\s+(.+)$/);
  if (head) return { title: head[1].trim(), detail: head[2].charAt(0).toUpperCase() + head[2].slice(1) };
  const cut = t.slice(0, TITLE_MAX - 3);
  const sp = cut.lastIndexOf(' ');
  return { title: `${(sp > 20 ? cut.slice(0, sp) : cut).replace(/[\s,;:.-]+$/, '')}...`, detail: t };
}
/** An item's title and detail as shown: the given ones, else derived; a given title with no detail keeps the text as it. */
export function labelsOf(it) {
  if (!it.title) { const d = titleOf(it.text); return { title: d.title, detail: it.detail || d.detail }; }
  return { title: it.title, detail: it.detail || (it.text !== it.title ? it.text : '') };
}
const oneLine = (v, max) => String(v).replace(/\s+/g, ' ').trim().slice(0, max);

export async function createAgenda(ctx) {
  const { store } = ctx;
  let items = parseAgenda(await store.readText('agenda.md'), ctx.legacy?.agenda);
  // a pre-v1 state.json carried the statuses: they reach agenda.md before state.json lets go of them
  if (ctx.legacy?.agenda && items.length) await store.write('agenda.md', formatAgenda(items));
  let rev = Number.isInteger(ctx.state.agenda_rev) ? ctx.state.agenda_rev : 0;
  // the wire shape carries the v1 aliases (n, q) so older clients keep working
  // B53: title and detail always on the wire (given, or derived from the text)
  const list = () => items.map((it) => ({ ...it, ...labelsOf(it), n: it.id, q: it.text }));
  const text = () => (items.length
    ? items.map((it) => `${it.id}. [${it.status}] ${it.text}${it.outcome ? ` -> ${it.outcome}` : ''}`).join('\n')
    : `(No agenda yet. Agree the questions with ${ctx.names.human} and add them with add_agenda_item.)`);
  const find = (ref, from = items) => {
    const n = Number(String(ref).replace(/^\D+/, ''));
    const it = from.find((x) => x.id === n) || from.find((x) => x.text.toLowerCase() === String(ref).toLowerCase());
    if (!it) throw err(404, `no agenda item ${ref} (items: ${from.map((x) => x.id).join(', ') || 'none'})`);
    return it;
  };

  // edit(next) changes a copy and returns { line, out }; the copy is written, then it becomes the agenda
  // meta (contract v1.15, the agenda keeper): { via, reason, turn, msg, inject } ride on the AGENDA event; inject
  // replaces the line the voices get (the keeper tells the host not to announce it); inject false: no line (one decision
  // of several changes tells them once, with the last)
  const commit = (by, expected_rev, edit, meta = {}) => store.serial('agenda.md', async () => {
    if (expected_rev !== undefined && expected_rev !== rev) throw Object.assign(err(409, `stale agenda: rev is ${rev}, you sent ${expected_rev}`), { body: { items: list(), rev } });
    const next = items.map((x) => ({ ...x }));
    const res = edit(next);
    if (!res) return { agenda: text(), rev }; // nothing to change
    const { line, out } = res;
    await store.write('agenda.md', formatAgenda(next), { held: true });
    items = next; rev += 1; ctx.state.agenda_rev = rev; ctx.saveState();
    ctx.meeting?.agendaChanged(); // the time on the item that stops being now is banked (server/meeting.mjs)
    const { inject: injectLine, respond = 'no', ...extra } = meta; // respond 'now' (S24 B317): the host says one line about it
    ctx.bus.emit(by, 'AGENDA', line, { data: { item: out.item, ...(out.added ? { added: out.added } : {}), ...(out.reworded !== undefined ? { reworded: out.reworded } : {}), ...(out.text_only ? { text_only: true } : {}), ...(out.removed ? { removed: true } : {}), items: list(), rev, ...extra } });
    ctx.bus.push('agenda', { items: list(), by, rev });
    // every voice hears the new agenda, except the voice that made the change (its tool output carries it)
    if (injectLine !== false && ctx.config.participants.find((p) => p.id === by)?.kind !== 'voice') {
      try { ctx.inject(ctx.sysItem(injectLine ? `${injectLine}\n${text()}` : `[AGENDA] ${ctx.nameOf(by)} updated the agenda:\n${text()}`), respond, respond === 'no' ? { to: 'all' } : {}); } catch (e) { ctx.bus.emit('system', 'ERROR', `agenda inject: ${e.message}`); }
    }
    return { ...out, agenda: text(), rev };
  });

  // text: reword the item (the human or an agent refining questions read from an image); the record notes the change
  const setItem = ({ item, status, outcome, text: wording, title, detail, expected_rev }, by, meta) => commit(by, expected_rev, (next) => {
    const it = find(item, next);
    const was = it.text;
    const reworded = wording === undefined ? '' : String(wording).replace(/\s+/g, ' ').trim();
    if (wording !== undefined && !reworded) throw err(400, 'text must not be empty');
    const textOnly = status === undefined && outcome === undefined;
    const labels = title !== undefined || detail !== undefined;
    if (textOnly && !labels && (!reworded || reworded === was)) return null; // nothing to change
    if (status === 'now' && it.status !== 'now') ctx.turns?.topic(); // a new question: nothing heard on it yet
    if (status === 'now') for (const x of next) if (x.status === 'now' && x !== it) x.status = 'next';
    if (status) it.status = status;
    if (outcome !== undefined) it.outcome = String(outcome).replace(/\s+/g, ' ').trim();
    if (reworded) it.text = reworded;
    const changed = it.text !== was;
    // a new wording drops the old title and detail (they would not match it): what was not given is derived again
    if (changed) { delete it.title; delete it.detail; }
    if (title !== undefined) it.title = oneLine(title, TITLE_MAX * 2);
    if (detail !== undefined) it.detail = oneLine(detail, 400);
    const nx = next.find((x) => x.status === 'next');
    const line = textOnly && !changed ? `${it.id} titled: ${it.title || it.text}` : textOnly ? `${it.id} reworded: ${was} => ${it.text}` : `${it.id} ${it.status}: ${it.text}${it.outcome ? ` -> ${it.outcome}` : ''}${changed ? ` (was: ${was})` : ''}`;
    return { line, out: { item: { ...it }, next: nx ? `${nx.id}. ${nx.text}` : null, ...(changed ? { reworded: was } : {}), ...(textOnly ? { text_only: true } : {}) } };
  }, meta);
  // fresh: an item already open on the agenda in other words is not added again (no write; { duplicate: id })
  const addItem = async ({ text: t, status = 'next', title, detail, expected_rev, fresh = false }, by, meta) => {
    let duplicate = null;
    const r = await commit(by, expected_rev, (next) => {
      const clean = String(t).replace(/\s+/g, ' ').trim();
      const same = fresh ? next.find((x) => x.status !== 'done' && sameQuestion(x.text, clean)) : null;
      if (same) { duplicate = same.id; return null; }
      return addOne(next, clean, status, { title, detail });
    }, meta);
    return duplicate ? { ...r, duplicate, item: { ...find(duplicate) } } : r;
  };
  // ids are never reused: a removed item's id stays retired (its time and outcome in meeting.mjs are keyed by it)
  const topId = (next) => next.reduce((m, x) => Math.max(m, x.id), Number(ctx.state.agenda_max_id) || 0);
  const addOne = (next, clean, status, { title, detail } = {}) => {
    const it = { id: topId(next) + 1, text: clean, status, outcome: '' };
    if (title) it.title = oneLine(title, TITLE_MAX * 2);
    if (detail) it.detail = oneLine(detail, 400);
    if (status === 'now') { for (const x of next) if (x.status === 'now') x.status = 'next'; ctx.turns?.topic(); }
    next.push(it);
    return { line: `added ${it.id} [${it.status}]: ${it.text}`, out: { item: { ...it } } };
  };
  // several items in one change (one AGENDA event, one inject): a batch of questions read from screenshots
  // fresh: drop items already on the agenda (or repeated in the list), checked inside the transaction so two
  // concurrent adds of the same question land once; nothing left -> no write, { added: [] }
  const addItems = async ({ items: all, status = 'next', expected_rev, fresh = false }, by) => {
    let skipped = [];
    const r = await commit(by, expected_rev, (next) => {
      const texts = fresh ? freshQuestions(all, next.map((x) => x.text)) : all;
      skipped = all.filter((q) => !texts.includes(q));
      return texts.length ? addEdit(next, texts, status) : null;
    });
    return { added: [], ...r, skipped };
  };
  const addEdit = (next, texts, status) => {
    let id = topId(next);
    const added = texts.map((t) => ({ id: ++id, text: String(t).replace(/\s+/g, ' ').trim(), status, outcome: '' }));
    next.push(...added);
    const span = added.length > 1 ? `${added[0].id}-${added.at(-1).id}` : `${added[0].id}`;
    return { line: `added ${span} [${status}]: ${added.map((x) => x.text).join(' | ')}`, out: { item: { ...added[0] }, added: added.map((x) => ({ ...x })) } };
  };
  // the human removes an item from the dropdown (agents propose it to the human instead); the room hears it like any
  // agenda change. Its id is retired, so a later item never inherits its time or outcome
  const removeItem = ({ item, expected_rev }, by, meta) => commit(by, expected_rev, (next) => {
    const it = find(item, next);
    next.splice(next.indexOf(it), 1);
    ctx.state.agenda_max_id = Math.max(Number(ctx.state.agenda_max_id) || 0, it.id);
    return { line: `removed ${it.id}: ${it.text}`, out: { item: { ...it }, removed: true } };
  }, meta);
  return { list, text, setItem, addItem, addItems, removeItem, find, rev: () => rev };
}

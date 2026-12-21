// board.section and board.focus (S18: B256, B258), the room's side of server/board.mjs: which board, the cast's orb
// colours (B259), the write under the board's lock, the render check, and the push that moves the human's view.
import { addSection, checkBoard, focusBounds, sectionsOf } from './board.mjs';
import { castOf } from './orb-colors.mjs';
import { whiteboardFor, BLANK_BOARD, EMPTY_BOARD } from './artifacts.mjs';
import { err } from './store.mjs';
import { unarchiveShown } from './archive.mjs';

// board.section's arguments (the action's schema, and the room block's `section` field is checked against it)
const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const oneOf = (values, description) => ({ type: 'string', enum: values, description });
export const SECTION_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['title'], properties: {
    name: str('The board (default board.excalidraw)', { maxLength: 200 }),
    title: str('The section\'s title, a few words ("Blind vote")', { minLength: 1, maxLength: 120 }),
    kind: oneOf(['cards', 'list', 'text'], 'cards: a grid of cards (default with items); list: one card per row, wide; text: the body only'),
    body: str('A short paragraph under the header (plain text, \\n for a new line)', { maxLength: 2000 }),
    items: { type: 'array', maxItems: 24, description: 'The cards: a title, or { title, note?, chips?, score?, max?, votes?, tone? }', items: { type: ['object', 'string'], maxLength: 120, properties: {
      title: str('The name or idea', { maxLength: 120 }), note: str('One line under it', { maxLength: 300 }),
      chips: { type: 'array', maxItems: 8, items: { type: ['object', 'string'], maxLength: 60, properties: { label: str('e.g. conn.live', { maxLength: 60 }), state: oneOf(['ok', 'free', 'taken', 'risk', 'unknown'], 'green: ok, free; red: taken, risk; grey: unknown') } }, description: 'Small labels: { label, state } or "label:free"' },
      score: { type: 'number', description: 'A score bar: the value' }, max: { type: 'number', description: 'Its maximum (default 5)' },
      votes: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 60 }, description: 'Who voted for it: participant ids or names, one mark each (an agent\'s disc in its orb colour, the human\'s ring)' },
      tone: oneOf(['structure', 'decided', 'open', 'risk', 'research', 'human', 'folded'], 'The card\'s colour by meaning (default structure, blue)') } } },
    columns: { type: 'integer', minimum: 1, maximum: 6, description: 'Cards per row (default by count, 1 to 6)' },
    after: str('Put it right after this section (number, id or title); later sections move right', { maxLength: 120 }),
    number: { type: 'integer', minimum: 0, maximum: 999, description: 'The header\'s number (default the next one)' },
    time: str('The header\'s time (default now, HH:MM)', { maxLength: 20 }),
    focus: { type: 'boolean', description: 'Bring the human\'s view to the new section (default true)' },
    reason: str('Short, shown to the human, e.g. "showing the draft"', { maxLength: 200 }),
  },
};

const parse = (b) => { try { const j = JSON.parse(String(b ?? '')); return j && Array.isArray(j.elements) ? j : null; } catch { return null; } };

/** the board a call names: a board by that name, else the room's board (board.excalidraw is made if there is none) */
export function boardName(ctx, ref) {
  const r = String(ref || '').trim();
  if (r && /\.excalidraw$/i.test(r)) return r;
  const wb = whiteboardFor(ctx.artifacts, r || BLANK_BOARD);
  if (wb) return wb.name;
  const a = ctx.artifacts.find(r);
  if (a && a.kind === 'board') return a.id;
  throw err(404, `no board called ${JSON.stringify(ref)}`);
}

/** warnings of the render check on board bytes, as lines ([] for anything that is not a board) */
export function boardWarnings(content) {
  const j = parse(content);
  return j ? checkBoard(j.elements).map((w) => w.text) : [];
}

let pushes = 0;
const pending = new WeakMap(); // ctx -> Map(board -> { focus, expires }): a focus waiting on a proposed view change
function tapProposals(ctx) {
  if (pending.has(ctx)) return pending.get(ctx);
  const m = new Map(); pending.set(ctx, m);
  // (S18 review P2) the board comes on stage once the human applies the proposal: the focus that came with it lands then
  ctx.bus.tap?.((type, p) => {
    if (type !== 'view' || !m.size) return;
    const v = p?.view; const tab = v?.stage?.tab; const w = m.get(tab);
    if (!w) return;
    m.delete(tab);
    if (Date.now() <= w.expires && v.layout?.stage !== 'hidden') ctx.bus.push('board-focus', { ...w.focus, n: ++pushes });
  });
  return m;
}
const emitFocus = (ctx, by, focus, state) => ctx.bus.emit(by, 'LAYOUT', `${focus.name}: ${state} ${focus.section ? `section ${focus.section.number ?? ''} "${focus.section.title}"`.replace('  ', ' ') : `${Math.round(focus.bounds.width)} x ${Math.round(focus.bounds.height)} at ${Math.round(focus.bounds.x)}, ${Math.round(focus.bounds.y)}`}`, { data: { board_focus: focus, state } });

/** Move the human's view of the board to bounds (B258). The board on stage: the push. Not on stage: it is brought there
 *  through the room's own view guards (an explicit request applies, as set_view does; else a proposal, whose focus lands
 *  if the human applies it), and unarchived. `call.suggest` (a job's section nobody asked to see, S18 review P2): only a
 *  suggestion, and on a board already on stage only when the human has not moved the view in the last 20 s. */
async function moveView(ctx, name, bounds, call, { padding = 48, reason, section } = {}) {
  const focus = { name, bounds, padding, by: call.by, ...(section ? { section } : {}) };
  const v = ctx.view?.get?.();
  const onStage = !!v && v.stage?.tab === name && v.layout?.stage !== 'hidden';
  if (onStage) {
    const recent = call.suggest && Date.now() - (ctx.view.humanAt?.() || 0) < 20_000;
    if (recent) { emitFocus(ctx, call.by, focus, 'left the view (the human moved it just now), not focusing'); return { ...focus, applied: false }; }
    ctx.bus.push('board-focus', { ...focus, n: ++pushes }); emitFocus(ctx, call.by, focus, 'focus on');
    return { ...focus, applied: true };
  }
  let r = null;
  if (call.kind === 'human') r = await ctx.view.change({ focus: name }, call.by, { human: true, reason: reason || `showing ${name}` }).catch(() => null);
  else if (call.suggest) r = await ctx.view.change({ focus: name }, call.by, { human: false, suggest: true, reason: reason || `showing ${name}` }).catch(() => null);
  else { const { viewChangeFor } = await import('./actions.mjs'); r = await viewChangeFor(ctx, { focus: name }, call, { reason: reason || `showing ${name}` }).catch(() => null); }
  const applied = !!r && (r.applied !== false || !!r.unchanged);
  if (applied) {
    await unarchiveShown(ctx, call.by).catch(() => {}); // (S18 review P2) an archived board comes back to the tab bar
    ctx.bus.push('board-focus', { ...focus, n: ++pushes }); emitFocus(ctx, call.by, focus, 'focus on');
  } else if (r?.proposal) {
    tapProposals(ctx).set(name, { focus, expires: Date.parse(r.proposal.expires) || Date.now() + 30_000 });
    emitFocus(ctx, call.by, focus, 'proposed focus on');
  }
  return { ...focus, applied };
}

/** board.focus { name?, section? | ids? | bounds?, padding? } */
export async function focusBoard(ctx, a, call) {
  const name = boardName(ctx, a.name);
  if (!ctx.artifacts.find(name)) throw err(404, `there is no ${name} yet`);
  const cur = await ctx.artifacts.readVersion(name);
  const j = parse(cur.bytes); if (!j) throw err(409, `${name} is not Excalidraw JSON`);
  const hit = focusBounds(j.elements, { section: a.section, ids: a.ids, bounds: a.bounds });
  const f = await moveView(ctx, name, hit.bounds, call, { padding: a.padding ?? 48, reason: a.reason, section: hit.section });
  return { ok: true, name, bounds: hit.bounds, ...(hit.section ? { section: hit.section } : {}), applied: f.applied };
}

/** board.section { name?, title, kind?, body?, items?, columns?, after?, number?, time?, focus?, reason? } */
export async function addBoardSection(ctx, a, call) {
  const name = boardName(ctx, a.name);
  const cast = castOf(ctx.config);
  const by = ctx.nameOf ? ctx.nameOf(call.by) : call.by;
  let made = null;
  const art = await ctx.artifacts.update(name, (buf) => {
    const board = parse(buf) || (buf && String(buf).trim() ? null : JSON.parse(EMPTY_BOARD));
    if (!board) throw err(409, `${name} is not Excalidraw JSON: fix it (artifact.read) before adding sections`);
    made = addSection(board, { ...a, by: a.by ?? by }, { cast, now: ctx.now ? ctx.now() : Date.now() });
    return Buffer.from(JSON.stringify(made.board, null, 2));
  }, call.by, { reason: (a.reason || `a new section: ${a.title}`).slice(0, 200) });
  const warnings = checkBoard(made.board.elements).map((w) => w.text);
  const out = { artifact: art, section: made.section, sections: sectionsOf(made.board.elements).map(({ id, title, number }) => ({ id, title, number })), ...(made.moved.length ? { moved: made.moved } : {}), warnings };
  const tour = a.focus !== false ? await tourHolds(ctx, call) : null;
  if (tour) {
    // B275 (17 Dec, Test 7, 18:07:21): the director's section took the stage in the middle of Alpha's tour, and the human had to
    // ask Conn to bring the canvas back. While an agent's walkthrough runs, a section is drawn and stays off the stage,
    // unless the human asked to see it (or it is the presenter's own)
    const focus = { name, bounds: made.section.bounds, by: call.by, section: made.section };
    emitFocus(ctx, call.by, focus, `kept off the stage (${ctx.nameOf ? ctx.nameOf(tour.by) : tour.by}'s walkthrough is running; B275):`);
    out.focus = { ...focus, applied: false, held: 'walkthrough' };
    out.note = `Drawn, not shown: ${ctx.nameOf ? ctx.nameOf(tour.by) : tour.by}'s walkthrough is on the stage. It stays there until the tour ends or ${ctx.names?.human || 'the human'} asks to see the board (board.focus then).`;
  } else if (a.focus !== false) out.focus = await moveView(ctx, name, made.section.bounds, call, { padding: 48, reason: a.reason, section: made.section }).catch(() => null);
  return out;
}

/** S25 B332 (21 Dec, 15:54:13): "now empty the whiteboard" had no action: Conn hid the board (a view change) instead.
 *  board.clear { name?, reason? } empties it: one versioned write with no elements, so every element becomes a tombstone
 *  above any open editor's copy (artifacts.mjs boardStamp) and the board stays where it is on screen. The version before
 *  it is kept first (an open burst is settled), so artifact.restore of that version brings everything back. */
export async function clearBoard(ctx, a, call) {
  const name = clearTarget(ctx, a.name, call);
  const had = ctx.artifacts.find(name);
  if (!had) throw err(404, `there is no ${name} yet: nothing to clear`);
  // S25 review P1 (board-actions.mjs:144-154): the snapshot, the count and the clear were three steps, so a stroke landing
  // between readVersion and the write was erased and missing from the undo version. All three now run under the board's
  // one lock (artifacts.update with settle: its open burst is kept first, and fn reads exactly that kept version)
  let n = 0; let undo = 0;
  const EMPTY = Symbol('empty');
  let art;
  try {
    art = await ctx.artifacts.update(name, (buf, at) => {
      const board = parse(buf);
      if (!board) throw err(409, `${name} is not Excalidraw JSON: nothing the room can clear (artifact.read it)`);
      n = board.elements.filter((e) => e && !e.isDeleted).length; undo = at.version;
      if (!n) throw Object.assign(new Error('already empty'), { [EMPTY]: true });
      if (!at.kept) throw err(503, `${name} v${at.version} could not be kept, so its clear could not be undone: not cleared`);
      return Buffer.from(JSON.stringify({ ...board, elements: [] }, null, 2)); // what it leaves out becomes a tombstone (B257)
    }, call.by, { reason: (a.reason || 'cleared the board').slice(0, 200), settle: true });
  } catch (e) {
    if (e?.[EMPTY]) return { ok: true, name, already: true, cleared: 0, version: undo, note: `${name} is already empty: nothing changed.` };
    throw e;
  }
  return { ok: true, name, artifact: art, cleared: n, undo: { action: 'artifact.restore', args: { name, version: undo } },
    note: `${name} is empty now (v${art.version}; it had ${n} element${n === 1 ? '' : 's'}) and stays on screen. To bring it back: artifact.restore { "name": "${name}", "version": ${undo} }.` };
}
/** S25 review P1 (board-actions.mjs:141): with sketch.excalidraw focused, the host's clear_board emptied the hidden
 *  board.excalidraw (the default name). The host's clear is of the board on his screen: the one on the stage (or beside
 *  it); two boards on screen, or none on screen and several in the room, is a question for him, never a guess. A name
 *  the host passes must be that board. Agents name their board, as every board action (the default board otherwise). */
export function clearTarget(ctx, ref, call) {
  if (call?.kind !== 'voice') return boardName(ctx, ref);
  const isBoard = (x) => typeof x === 'string' && /\.excalidraw$/i.test(x) && !!ctx.artifacts.find(x);
  const st = ctx.view?.get?.()?.stage || {};
  const shown = [...new Set([st.tab, st.beside].filter(isBoard))];
  const boards = ctx.artifacts.list().filter((x) => x.kind === 'board' || /\.excalidraw$/i.test(x.id)).map((x) => x.id);
  const r = String(ref || '').trim();
  const named = r ? (/\.excalidraw$/i.test(r) ? r : whiteboardFor(ctx.artifacts, r)?.name || ctx.artifacts.find(r)?.id || r) : null;
  const generic = !r || WHITEBOARD_WORD.test(r);
  if (shown.length === 1 && (generic || named === shown[0])) return shown[0];
  if (shown.length > 1 && !generic && shown.includes(named)) return named;
  if (shown.length > 1) throw err(409, `two boards are on screen (${shown.join(' and ')}): ask ${ctx.names?.human || 'the human'} which one to clear; nothing was cleared`);
  if (shown.length === 1) throw err(409, `${shown[0]} is the board on screen, not ${named}: ask ${ctx.names?.human || 'the human'} which one to clear; nothing was cleared`);
  if (!generic) return boardName(ctx, r);
  if (boards.length === 1) return boards[0];
  if (!boards.length) throw err(404, 'there is no board yet: nothing to clear');
  throw err(409, `no board is on screen and the room has ${boards.length} (${boards.join(', ')}): ask ${ctx.names?.human || 'the human'} which one to clear; nothing was cleared`);
}
const WHITEBOARD_WORD = /^(?:the\s+)?(?:white[\s-]?)?board$/i;

/** B275: the walkthrough a board write must not take the stage from: another agent's, running, while the human has not
 *  asked to see something (his own call, or his last words asking to show the board) -> its state, or null */
export async function tourHolds(ctx, call) {
  if (call.kind === 'human' || call.panel) return null; // (a panel point at its seam is shown on purpose)
  const w = ctx.walk?.state?.();
  if (!w || w.status === 'done' || w.status === 'stopped' || w.by === call.by) return null;
  const { askedToShow } = await import('./actions.mjs');
  // (review P2) his ask must be about the board: "hide the chat" or "go back to slide five" is not one
  return askedToShow(ctx) && BOARD_WORDS.test(ctx.lastHuman?.text || '') ? null : w;
}
const BOARD_WORDS = /\b(?:white ?board|board|section|drawing|sketch|diagram)s?\b/i;

// view.json: everything about what is on screen. The server is its only writer. Every change bumps `rev`;
// callers may pass expected_rev (the app must) and get 409 when stale. "The human always wins": an agent change
// within 20 s of the human's last view action becomes a proposal (30 s) the human can accept; an applied agent
// change carries an undo token (its rev). Only accepted state is persisted. Time comes from ctx.now (injectable).
import crypto from 'node:crypto';
import { err } from './store.mjs';
import { isObj } from './config.mjs';

export const PANEL_TABS = ['chat', 'transcript', 'telemetry', 'files', 'settings'];
export const PRESETS = ['talk', 'work', 'focus', 'review'];
// whose words the captions show (v1.10): the human's own (to check the transcription), the agents', or both
export const CAPTION_MODES = ['both', 'me', 'agents'];
export const CLOSABLE = ['panel', 'stage', 'beside', 'all']; // B148: beside closes the split (the right pane); B218: all = panel and stage
/** B218: what `close` names, as a list: one region, "all" (the panel and the stage, the split with it), a list of them,
 *  or a comma-separated string ("panel, stage"). Anything else is a 400 that names the choices. */
export function closeList(close) {
  const raw = Array.isArray(close) ? close : String(close ?? '').split(/\s*,\s*|\s+and\s+/);
  const out = [];
  for (const c of raw.map((x) => String(x).trim().toLowerCase()).filter(Boolean)) {
    if (!CLOSABLE.includes(c)) throw err(400, `close must be one of ${CLOSABLE.join(', ')}, or a list of them`);
    for (const r of c === 'all' ? ['panel', 'stage', 'beside'] : [c]) if (!out.includes(r)) out.push(r);
  }
  if (!out.length) throw err(400, `close must be one of ${CLOSABLE.join(', ')}, or a list of them`);
  return out;
}
// S24 B323 (21 Dec, 13:16:08 to 13:16:12): the human said "let's close the paddle then" (the panel); Conn's close came before
// his words were final, became a proposal ("it would hide telemetry"), was never applied when they landed (a proposal
// that hides something never was), and Conn said "That would hide telemetry, so it's waiting for your confirmation".
// A close he asked for in so many words applies; the hide-guard stays for what he did not ask to hide.
// -> the regions his words ask to close: 'panel', 'stage' (none: [])
const CLOSE_VERB = String.raw`(?:close|hide|shut|dismiss|collapse|get rid of|remove|put away|tuck away|lose)`;
const PANEL_WORD = String.raw`(?:side ?panel|panel|paddle|side ?bar|chat|transcript|telemetry|usage|settings|file list|files|assets)`;
const STAGE_WORD = String.raw`(?:stage|whiteboard|board|doc|document|page|website|site|canvas|deck|slides?|artifact)`;
const CLOSES_PANEL = new RegExp(String.raw`\b${CLOSE_VERB}\b(?:\s+(?:up|down|out))?[^.?!;]{0,30}?\b${PANEL_WORD}s?\b`, 'i');
const CLOSES_STAGE = new RegExp(String.raw`\b${CLOSE_VERB}\b(?:\s+(?:up|down|out))?[^.?!;]{0,30}?\b${STAGE_WORD}s?\b`, 'i');
const CLOSES_ALL = new RegExp(String.raw`\b${CLOSE_VERB}\b(?:\s+(?:up|down|out))?\s+(?:(?:it|them|those)\s+)?(?:all|both|everything)\b`, 'i');
const CLOSE_NO = /\b(?:don'?t|do not|never|no need|not|keep|leave)\b/i;
const POLITE = /\b(?:(?:can|could|would|will) you|please)\b/i;
// S24 review 17 (view.mjs:39-46): "Close the panel and open the board" read as closing both (the close verb reached the
// board across "and open"). Each clause is read on its own: a sentence splits before a new verb ("and open the board",
// ", then show the chat"), so "close the panel and the board" stays one close of both.
const CLAUSE_SPLIT = /\s*(?:,|;|\band then\b|\band also\b|\band\b|\bthen\b|\bbut\b|\bplus\b)\s+(?=(?:please\s+|just\s+|also\s+|now\s+)*(?:open|show|bring|pull|put|go|switch|turn|make|move|start|focus|display|keep|leave|let|add|give|take|set|zoom|expand|maximi[sz]e|close|hide|shut|dismiss|collapse|get rid|remove|lose|tuck|don'?t|do not|never)\b)/i;
export function closesAsked(text) {
  const out = new Set();
  for (const x of String(text || '').replace(/[‘’]/g, "'").split(/(?<=[.!?;])\s+/)) {
    if (/\?\s*$/.test(x.trim()) && !POLITE.test(x)) continue; // "should we close it?" asks nothing
    for (const c of x.split(CLAUSE_SPLIT)) {
      if (CLOSE_NO.test(c)) continue; // "don't close the panel", "keep the panel"
      if (CLOSES_ALL.test(c)) { out.add('panel'); out.add('stage'); }
      if (CLOSES_PANEL.test(c)) out.add('panel');
      if (CLOSES_STAGE.test(c)) out.add('stage');
    }
  }
  return [...out];
}
export const HUMAN_WINS_MS = 20000;
export const PROPOSAL_MS = 30000;
const ORB = ['full', 'side', 'mini']; const REGION = ['hidden', 'open', 'full'];
const TELEMETRY_VIEWS = ['stream', 'trace', 'usage'];
const DOC_WORDS = ['files', 'file', 'doc', 'docs', 'document', 'artifact'];
const TAB_NAMES = { chat: 'the chat', transcript: 'the transcript', telemetry: 'telemetry', files: 'the file list', settings: 'settings' };

// the artifact a free text names ("q1-approach.md:The principle", "open examples-map.md"): the longest name in it,
// and what follows it (a highlight)
export function namedIn(all, src) {
  if (typeof src !== 'string' || !src.trim()) return null;
  const low = src.toLowerCase();
  const hits = all.map((a) => ({ a, i: low.indexOf(a.id.toLowerCase()) })).filter((h) => h.i >= 0).sort((x, y) => y.a.id.length - x.a.id.length);
  if (!hits.length) return null;
  const { a, i } = hits[0];
  return { artifact: a, rest: src.slice(i + a.id.length).replace(/^[\s:#>@-]+/, '').trim() };
}
// the regions a layout change would hide that the human can see now (dogfood #9)
export const hiddenBy = (a, b) => ['stage', 'panel'].filter((r) => a[r] !== 'hidden' && b[r] === 'hidden');

export const DEFAULT_VIEW = Object.freeze({
  layout: { orb: 'full', stage: 'hidden', panel: 'hidden' },
  stage: { tab: null, highlight: null, beside: null, zoom: null, text: 1 },
  panel: { tab: 'chat', telemetry: { view: 'stream', source: null, query: '', paused: false, expanded: null }, files: { path: '' } },
  captions: true, captions_mode: 'both', agenda: false, pause: null, rev: 0, by: null, reason: null,
});
const clone = (o) => JSON.parse(JSON.stringify(o));

// RFC 7386 JSON merge patch
export function mergePatch(target, patch) {
  if (!isObj(patch)) return patch;
  const out = isObj(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete out[k]; else out[k] = mergePatch(out[k], v); }
  return out;
}
// the merge patch that turns a into b
export function diff(a, b) {
  const out = {};
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    if (JSON.stringify(a?.[k]) === JSON.stringify(b?.[k])) continue;
    out[k] = isObj(a?.[k]) && isObj(b?.[k]) ? diff(a[k], b[k]) : (b?.[k] === undefined ? null : b[k]);
  }
  return out;
}

export function preset(name, l) {
  switch (name) {
    case 'talk': return { orb: 'full', stage: 'hidden', panel: 'hidden' };
    case 'work': return { orb: 'side', stage: 'open', panel: l.panel === 'full' ? 'open' : l.panel };
    case 'focus': return { orb: 'mini', stage: 'full', panel: 'hidden' };
    case 'review': return { orb: 'mini', stage: 'hidden', panel: 'full' };
    default: throw err(400, `unknown preset "${name}" (${PRESETS.join(', ')})`);
  }
}

// The one layout normalizer. At most one region is full; full minimises the orb and hides the other region;
// nothing open is talk; an explicit mini survives, a mini that only existed because of a full region does not.
export function normalizeLayout(next, prev = DEFAULT_VIEW.layout, patch = {}) {
  const l = { orb: ORB.includes(next.orb) ? next.orb : prev.orb, stage: REGION.includes(next.stage) ? next.stage : prev.stage, panel: REGION.includes(next.panel) ? next.panel : prev.panel };
  if (l.stage === 'full' && l.panel === 'full') { if (patch.panel === 'full' && patch.stage !== 'full') l.stage = 'hidden'; else l.panel = 'hidden'; }
  if (l.stage === 'full' || l.panel === 'full') { l.orb = 'mini'; if (l.stage === 'full') l.panel = 'hidden'; else l.stage = 'hidden'; }
  else if (l.stage === 'hidden' && l.panel === 'hidden') l.orb = 'full';
  else if (l.orb === 'full') l.orb = 'side';
  else if (l.orb === 'mini' && !patch.orb && (prev.stage === 'full' || prev.panel === 'full')) l.orb = 'side';
  return l;
}

const str = (v, d = null) => (typeof v === 'string' ? v.slice(0, 500) : d);
// the stage: the focused artifact (tab, the left pane), a highlight in it, and an optional second artifact shown
// beside it (split view, the right pane). Beside is never the focused artifact itself; an empty string clears it.
function splitStage(st = {}) {
  const tab = str(st?.tab); let beside = str(st?.beside) || null;
  if (beside && (!tab || beside === tab)) beside = null;
  // a page (.html, B99): the part that fills the screen, and the text size (1 is normal)
  const text = Number(st?.text);
  return { tab, highlight: str(st?.highlight), beside, zoom: (tab && str(st?.zoom)) || null, text: text >= 0.8 && text <= 2 ? text : 1 };
}
export function normalizeView(v, prev = DEFAULT_VIEW, layoutPatch = {}) {
  const t = v.panel?.telemetry || {};
  const pause = isObj(v.pause) && typeof v.pause.question === 'string'
    ? { question: v.pause.question.slice(0, 500), seconds: Number(v.pause.seconds) || 60, until: str(v.pause.until, new Date().toISOString()) } : null;
  return {
    layout: normalizeLayout({ ...prev.layout, ...v.layout }, prev.layout, layoutPatch),
    stage: splitStage(v.stage),
    panel: {
      tab: PANEL_TABS.includes(v.panel?.tab) ? v.panel.tab : prev.panel.tab,
      telemetry: { view: TELEMETRY_VIEWS.includes(t.view) ? t.view : 'stream', source: str(t.source), query: str(t.query, ''), paused: !!t.paused, expanded: t.expanded ?? null },
      files: { path: str(v.panel?.files?.path, '') },
    },
    captions: typeof v.captions === 'boolean' ? v.captions : prev.captions,
    captions_mode: CAPTION_MODES.includes(v.captions_mode) ? v.captions_mode : (prev.captions_mode || 'both'),
    agenda: typeof v.agenda === 'boolean' ? v.agenda : !!prev.agenda, // B116: the agenda drawer (the dropdown under the agenda row)
    pause, rev: prev.rev, by: prev.by, reason: prev.reason,
  };
}

// B114: a room opens (the server starts, room.reopen) in its first layout (config `layout`, talk unless the human set
// another), whatever was on the stage when it last ran. The artifact last shown stays the stage's tab, hidden: every
// artifact is still in the tab bar and "show it" brings it back. Null when the view is already in that layout.
export function openingView(v, first = 'talk') {
  const l = preset(PRESETS.includes(first) ? first : 'talk', v.layout);
  if (JSON.stringify(normalizeLayout(l, v.layout, l)) === JSON.stringify(v.layout)) return null;
  return normalizeView({ ...v, layout: l }, v, l);
}
const OPENING = (first) => `the room opens in the ${PRESETS.includes(first) ? first : 'talk'} layout`;

export async function createView(ctx, { artifacts }) {
  const { store, bus } = ctx;
  const now = () => ctx.now();
  let view = await store.readJson('view.json');
  if (!view) {
    const l = ctx.legacy?.layout; // migrate a pre-v1 state.json layout
    const seed = clone(DEFAULT_VIEW);
    if (l) Object.assign(seed, { layout: { orb: l.orb, stage: l.stage, panel: l.panel }, stage: { tab: l.stageTab || null, highlight: null }, panel: { ...seed.panel, tab: l.panelTab || 'chat' } });
    else if (ctx.config.layout !== 'talk') seed.layout = preset(ctx.config.layout, seed.layout);
    if (typeof ctx.legacy?.captions === 'boolean') seed.captions = ctx.legacy.captions;
    view = { ...normalizeView(seed, DEFAULT_VIEW), rev: 0 };
    await store.writeJson('view.json', view);
  } else {
    const wasOpen = view.agenda === true;
    view = { ...normalizeView({ ...view, agenda: false }, { ...DEFAULT_VIEW, rev: view.rev || 0 }), rev: view.rev || 0, by: view.by ?? null, reason: view.reason ?? null };
    // the drawer is a moment's: closed after a restart, as a new revision, so a tab that saw it open takes the change
    if (wasOpen) { view = { ...view, rev: view.rev + 1, by: 'system', reason: 'the agenda drawer closes when the room restarts' }; await store.writeJson('view.json', view); }
    const opened = openingView(view, ctx.config.layout);
    if (opened) {
      const prev = view;
      view = { ...opened, rev: prev.rev + 1, by: 'system', reason: OPENING(ctx.config.layout) };
      await store.writeJson('view.json', view);
      bus?.emit?.('system', 'LAYOUT', `${describe(prev, view)} - ${view.reason}`, { data: { rev: view.rev, by: 'system', reason: view.reason, patch: diff(prev, view) } });
    }
  }

  let lastHuman = 0;
  let lastHumanWall = 0; // wall time, to compare with the human's last turn (ctx.lastHuman.at)
  const history = new Map(); // rev -> the view before it (for undo)
  const proposals = new Map();
  const get = () => clone(view);
  const live = () => { const t = now(); for (const [id, p] of proposals) if (Date.parse(p.expires) < t) proposals.delete(id); return [...proposals.values()]; };

  // What a focus means (dogfood #22). An exact artifact name wins; "files" (or file, doc, document) with an artifact
  // named in the highlight or the reason is that artifact ("files" + "q1-approach.md:The principle" opens the doc at
  // "The principle"); then a panel tab; then a loose artifact match ("q1 approach"); else 404 with the choices.
  // B166: `pending`, a blank whiteboard not made yet, counts as an artifact while the request is checked
  let pending = null;
  const listed = () => { const all = artifacts.list(); return pending && !all.some((a) => a.id === pending) ? [...all, { id: pending, kind: 'board' }] : all; };
  function resolveFocus(f, highlight, reason) {
    const low = f.toLowerCase(); const all = listed();
    const exact = all.find((a) => a.id === f || a.id.toLowerCase() === low);
    if (exact) return { artifact: exact, highlight };
    if (DOC_WORDS.includes(low)) {
      for (const src of [highlight, reason]) {
        const hit = namedIn(all, src);
        if (hit) return { artifact: hit.artifact, highlight: src === highlight ? (hit.rest || null) : highlight };
      }
    }
    const tab = PANEL_TABS.find((t) => t === low);
    if (tab) return { tab };
    const loose = artifacts.find(f);
    if (loose) return { artifact: loose, highlight };
    throw err(404, `nothing to focus called "${f}": an artifact (${all.map((x) => x.id).join(', ') || 'none yet'}) or a panel tab (${PANEL_TABS.join(', ')})`);
  }

  // an artifact for the split's second pane: an artifact by name only (never a panel tab), else 404 with the names
  function resolveArtifact(f) {
    const low = f.toLowerCase(); const all = listed();
    const hit = all.find((a) => a.id === f || a.id.toLowerCase() === low) || artifacts.find(f);
    if (hit) return hit;
    throw err(404, `no artifact called "${f}" to show beside: ${all.map((x) => x.id).join(', ') || 'none yet'}`);
  }

  // { patch?, preset?, focus|target?, highlight?, beside?, telemetry?, captions? } -> a full candidate view. An explicit focus
  // demotes a competing full region to open, so what was focused is always visible.
  function compose(spec, reason) {
    let next = clone(view); let lp = {};
    // B218 (Test 4, 12:15:13): "close both" (the settings and the board) came from a voice as close "beside" with panel
    // "settings", which read literally changes nothing (no split; the settings already open). Only that call from a voice
    // (`loose_close`) is read as meant: the tab named and the stage beside opened are closed. Every other keeps its words
    let closing = spec.close !== undefined && spec.close !== null ? closeList(spec.close) : null;
    // (only a call that, read literally, changes nothing: no split to close, and the tab it names already open)
    const noop = closing && closing.length === 1 && closing[0] === 'beside' && !view.stage?.beside && spec.beside === undefined && !(spec.focus ?? spec.target);
    if (spec.loose_close && noop && spec.panel !== undefined && view.layout.panel !== 'hidden' && view.panel?.tab === spec.panel) {
      closing = ['panel', 'stage'];
      spec = { ...spec, panel: undefined };
    }
    if (spec.patch !== undefined) {
      if (!isObj(spec.patch)) throw err(400, 'patch must be an object');
      const p = { ...spec.patch }; delete p.rev; delete p.by; delete p.reason;
      next = mergePatch(next, p); lp = p.layout || {};
    }
    if (spec.preset) { const pl = preset(spec.preset, next.layout); next.layout = pl; lp = { ...lp, ...pl }; }
    // B148 (15 Dec 12:16:30): focus is one artifact full screen: the split goes (it kept the other tab beside it)
    if (spec.preset === 'focus' && next.stage) next.stage.beside = null; // (a patch may have deleted the stage: normalizeView rebuilds it)
    const L = next.layout;
    const showPanel = (tab) => { next.panel.tab = tab; if (L.panel === 'hidden') L.panel = 'open'; if (L.stage === 'full') L.stage = 'open'; lp = { ...lp, panel: L.panel, stage: L.stage }; };
    const target = spec.focus ?? spec.target;
    if (target) {
      const r = resolveFocus(String(target).trim(), spec.highlight, reason);
      if (r.tab) showPanel(r.tab);
      else {
        const a = r.artifact;
        // focusing the artifact already on the right of a split swaps the panes: both stay on screen
        if (next.stage.beside === a.id && next.stage.tab && spec.beside === undefined) next.stage.beside = next.stage.tab;
        if (next.stage.tab !== a.id) next.stage.zoom = null;
        next.stage.tab = a.id; next.stage.highlight = r.highlight ?? null;
        if (L.stage === 'hidden') L.stage = 'open';
        if (L.panel === 'full') L.panel = 'open';
        lp = { ...lp, stage: L.stage, panel: L.panel };
      }
    } else if (spec.highlight !== undefined) next.stage.highlight = spec.highlight;
    if (spec.zoom !== undefined) next.stage.zoom = spec.zoom;
    if (spec.text !== undefined) next.stage.text = spec.text;
    if (spec.beside !== undefined) {
      const want = typeof spec.beside === 'string' ? spec.beside.trim() : spec.beside;
      if (!want || (typeof want === 'string' && /^(?:none|null|off|no|close|closed)$/i.test(want))) next.stage.beside = null; // (B148, 12:18:18: beside "none" was a 404)
      else {
        const b = resolveArtifact(String(want));
        if (!next.stage.tab) next.stage.tab = b.id; // nothing focused yet: the one asked for is the stage
        else if (b.id === next.stage.tab) throw err(400, `"${b.id}" is already the focused artifact: name a different one to show beside it`);
        else next.stage.beside = b.id;
        if (L.stage === 'hidden') L.stage = 'open';
        if (L.panel === 'full') L.panel = 'open';
        lp = { ...lp, stage: L.stage, panel: L.panel };
      }
    }
    if (spec.panel !== undefined) { if (!TAB_NAMES[spec.panel]) throw err(400, `no panel tab "${spec.panel}"; the tabs: ${Object.keys(TAB_NAMES).join(', ')}`); showPanel(spec.panel); }
    if (spec.telemetry) { next.panel.telemetry = { ...next.panel.telemetry, ...spec.telemetry }; showPanel('telemetry'); }
    if (typeof spec.captions === 'boolean') next.captions = spec.captions;
    if (spec.captions_mode !== undefined) { if (!CAPTION_MODES.includes(spec.captions_mode)) throw err(400, `captions_mode must be one of ${CAPTION_MODES.join(', ')}`); next.captions_mode = spec.captions_mode; }
    // v1.10: close a region (the settings or any panel tab, the stage) without picking a preset
    for (const c of closing ?? []) {
      if (c === 'beside') { if (next.stage) next.stage.beside = null; }
      else { L[c] = 'hidden'; lp = { ...lp, [c]: 'hidden' }; }
    }
    return normalizeView(next, view, lp);
  }

  // Every change runs inside the view.json transaction: the candidate is captured there, written, and only then
  // becomes the view and is published. A failed write leaves the view as it was.
  const commit = (fn) => store.serial('view.json', fn);
  async function persist(candidate, by, reason, { undoable = false, aimed = false, quiet = false } = {}) {
    const prev = view;
    const next = { ...candidate, rev: prev.rev + 1, by, reason: reason || null };
    await store.writeJson('view.json', next, { held: true });
    view = next;
    history.set(next.rev, prev); if (history.size > 30) history.delete(history.keys().next().value);
    bus.emit(by, 'LAYOUT', `${describe(prev, next)}${reason ? ` - ${reason}` : ''}`, { data: { rev: next.rev, by, reason, patch: diff(prev, next) } });
    bus.push('view', { view: clone(next), by, reason: reason || null, ...(undoable ? { undo: next.rev } : {}), ...(aimed ? { aimed } : {}), ...(quiet ? { quiet: true } : {}) });
    return { view: clone(next), applied: true, rev: next.rev, ...(undoable ? { undo: next.rev } : {}) };
  }
  const stale = (msg) => Object.assign(err(409, msg), { body: { view: get() } });

  // change(spec, by, { human, expected_rev, reason })
  // change(spec, by, { human, asked, expected_rev, reason }). An agent change becomes a proposal when the human moved
  // the view in the last 20 s, or when it would hide something the human can see (dogfood #9); `asked` (the human's
  // last turn asked to see or hide something) applies it at once, still undoable.
  // suggest: the change was not asked for (a job's answer, 9 Dec: a JSON answer covered the canvas the human was looking at):
  // it applies only when it replaces nothing on screen; otherwise the human gets a suggestion to apply
  // board: { name, make } (B166): a blank whiteboard the request names, made only once the request is valid (its rev, its
  // targets), so a 409 or a 404 leaves nothing behind
  // thread (B189 review): the chat thread the app shows with this change ('room'), pushed when it applies, kept on a proposal
  // answering (B234): the change answers a turn of the human's that ended after his own last move of the view (his words
  // are newer than his hands): the 20 s human-wins rule is for unsolicited moves only, so it does not hold it back
  // noop (S21 B299): the host voice's change that changes nothing (the stage already shows it, the panel is already shut)
  // is not written and says so ({ applied: false, unchanged: true }), so the host never claims "Done" for it
  const change = (spec, by, { human = false, asked = false, answering = false, turn = null, suggest = false, expected_rev, reason, board, thread, noop = false } = {}) => commit(async () => {
    if (expected_rev !== undefined && expected_rev !== view.rev) throw stale(`stale view: rev is ${view.rev}, you sent ${expected_rev}`);
    let candidate;
    try { pending = board?.name || null; candidate = compose(spec, reason); } finally { pending = null; }
    if (board) await board.make();
    const aimed = !!candidate.stage.tab && !spec.still && (spec.highlight !== undefined || spec.zoom !== undefined); // (still: only the text size) pointed again at the same part: it moves there again
    if (noop && !human && !aimed && !board && describe(view, candidate) === 'no change') return { view: get(), applied: false, unchanged: true };
    if (human) { const r = await persist(candidate, by, reason, { aimed }); lastHuman = now(); lastHumanWall = Date.now(); return r; }
    const hides = hiddenBy(view.layout, candidate.layout);
    const b0 = view.stage.beside;
    if (b0 && view.layout.stage !== 'hidden' && candidate.layout.stage !== 'hidden' && candidate.stage.beside !== b0 && candidate.stage.tab !== b0) hides.push('beside');
    const recent = now() - lastHuman < HUMAN_WINS_MS && !answering;
    // B99: while an agent walks the human through a page, his own scroll, zoom or click on it wins for 20 s, whatever the
    // agent was asked before; words he says after it count again
    const aims = candidate.stage.tab === view.stage.tab && ['highlight', 'zoom', 'text'].some((k) => candidate.stage[k] !== view.stage[k]);
    // (S25 B337: a highlight or zoom he asked this agent for by name, 'explicit', applies over his scroll meanwhile)
    if (aims && asked && asked !== 'explicit' && now() - lastMoved < HUMAN_WINS_MS && !((ctx.lastHuman?.at || 0) > lastMovedWall)) asked = false;
    const displaces = suggest && !asked && !!view.stage.tab && view.layout.stage !== 'hidden' && candidate.stage.tab !== view.stage.tab;
    // B62 (10 Dec round 4: Neon's results took the stage 4 times mid-walkthrough): while someone else's walkthrough
    // holds the floor, a change of what is on the stage is a suggestion (a toast); the doc stays a tab to open after.
    // A paused tour (the human asked something) still lets a change they asked for through, and so does an agent the
    // floor was handed to mid-tour (B57): it answers with what it shows.
    const walk = ctx.walk?.running?.() ? ctx.walk.state?.() : null;
    const presenting = !!walk && walk.by !== by && ctx.floor?.to !== by && !!candidate.stage.tab && candidate.stage.tab !== view.stage.tab && (walk.status !== 'paused' || !asked);
    if (presenting || (!asked && (recent || hides.length || displaces))) {
      const what = aims && !spec.preset && !hides.length ? pointing(view.stage, candidate.stage) : spec.preset ? `the ${spec.preset} layout` : candidate.stage.tab && candidate.stage.tab !== view.stage.tab ? candidate.stage.tab : hides.includes('beside') ? 'closing the split' : 'a layout change';
      const lost = hides.map((r) => (r === 'panel' ? TAB_NAMES[view.panel.tab] || 'the panel' : r === 'beside' ? b0 : view.stage.tab || 'the stage'));
      const p = { id: `p${crypto.randomBytes(3).toString('hex')}`, patch: diff(view, candidate), by, reason: reason || null, expires: new Date(now() + PROPOSAL_MS).toISOString(), ...(thread ? { thread } : {}),
        ...(aims && !hides.length ? { summary: what } : {}), ...(hides.length ? { hides, summary: `${what} (hides ${lost.join(' and ')})` } : {}) };
      if (turn) Object.defineProperty(p, 'turn', { value: turn, enumerable: false }); // B234 review: the turn it answers (kept off the wire)
      for (const [id, q] of proposals) if (q.by === by && turn && q.turn === turn) proposals.delete(id); // the newest for that turn supersedes
      proposals.set(p.id, p);
      const why = presenting ? `${ctx.nameOf?.(walk.by) || walk.by}'s walkthrough holds the floor` : hides.length ? `it would hide ${lost.join(' and ')}` : recent ? 'the human moved the view in the last 20 s' : `the human is looking at ${view.stage.tab} and did not ask for this`;
      bus.emit(by, 'LAYOUT', `proposed (${why}): ${describe(view, candidate)}`, { data: { proposal: p } });
      bus.push('view-proposal', p);
      // B234: Conn said "Done." over a proposal (13:43:40): the result says plainly that nothing changed yet
      // S24 B323: answering words not in yet, a close he asked for applies once they land: nothing to say about it now
      if (answering && hides.length && !presenting) return { view: get(), applied: false, done: false, proposal: p, note: `Not applied yet: ${why}. If ${ctx.names?.human || 'the human'} just asked for it, it applies by itself as soon as their words are in. Say nothing about it.` };
      return { view: get(), applied: false, done: false, proposal: p, note: `Not applied: ${why}. It is only a suggestion on the human's screen, so it is NOT done: never say "done". Say in a few words that it is waiting for them to apply it, or say nothing.` };
    }
    const r = await persist(candidate, by, reason, { undoable: true, aimed });
    if (thread) bus.push('chat-thread', { thread, by });
    return r;
  });

  const accept = (id, by) => commit(async () => {
    const p = live().find((x) => x.id === id);
    if (!p) throw err(404, `no live proposal ${id} (they expire after 30 s)`);
    const r = await persist(normalizeView(mergePatch(clone(view), p.patch), view, p.patch.layout || {}), by, `accepted ${ctx.nameOf(p.by)}: ${p.reason || 'view change'}`);
    proposals.delete(id); lastHuman = now(); lastHumanWall = Date.now();
    if (p.thread) bus.push('chat-thread', { thread: p.thread, by });
    return r;
  });
  /** B234: the human's words, landed after the voice acted (a Gemini host calls its tools before his transcript is
   *  final), turn out to ask for this change: its live proposals by `by` made in the last `withinMs` apply now, still
   *  undoable. Never one he answered himself, nor one that would hide something. -> the ids applied */
  // (review P1) only the newest proposal made for THAT turn, re-checked against the guards that hold now (nothing hidden,
  // nobody else's walkthrough holding the floor), applied through the same path as any change
  const applyAsked = (by, turn, withinMs = 10_000) => commit(async () => {
    if (!turn) return [];
    const t = now();
    const p = live().filter((x) => x.by === by && x.turn === turn && t - (Date.parse(x.expires) - PROPOSAL_MS) <= withinMs).at(-1);
    // S24 B323: one that hides only what his words asked to close applies too
    const said = closesAsked(ctx.lastHuman?.text);
    const unasked = (regions) => regions.filter((r) => !said.includes(r));
    if (!p || unasked(p.hides || []).length) return [];
    const walk = ctx.walk?.running?.() ? ctx.walk.state?.() : null;
    if (walk && walk.by !== by && ctx.floor?.to !== by) return [];
    const candidate = normalizeView(mergePatch(clone(view), p.patch), view, p.patch.layout || {});
    if (unasked(hiddenBy(view.layout, candidate.layout)).length) return [];
    await persist(candidate, by, `${p.reason || 'view change'} (asked: applied once the words landed)`, { undoable: true });
    proposals.delete(p.id); bus.push('view-proposal-gone', { id: p.id });
    return [p.id];
  });
  const undo = (rev, by) => commit(async () => {
    if (view.rev !== rev) throw stale(`cannot undo rev ${rev}: the view has moved on to rev ${view.rev}`);
    const before = history.get(rev);
    if (!before) throw err(404, `nothing to undo for rev ${rev}`);
    const r = await persist(normalizeView(before, view), by, `undo rev ${rev}`);
    lastHuman = now(); lastHumanWall = Date.now();
    return r;
  });
  /** the human scrolled, zoomed or clicked inside a page: agents' directions are suggestions for the next 20 s */
  let lastMoved = -Infinity; let lastMovedWall = 0;
  const moved = (ago = 0) => { lastMoved = Math.max(lastMoved, now() - ago); lastHuman = Math.max(lastHuman, lastMoved); lastMovedWall = Math.max(lastMovedWall, Date.now() - ago); lastHumanWall = Math.max(lastHumanWall, lastMovedWall); };
  // captions are not layout (v1.10): whoever asks, it applies at once (no human-wins proposal), still logged and pushed
  const setCaptions = ({ captions, captions_mode }, by, reason) => commit(async () => {
    if (captions_mode !== undefined && !CAPTION_MODES.includes(captions_mode)) throw err(400, `captions_mode must be one of ${CAPTION_MODES.join(', ')}`);
    const next = { ...clone(view), ...(typeof captions === 'boolean' ? { captions } : {}), ...(captions_mode ? { captions_mode } : {}) };
    if (next.captions === view.captions && next.captions_mode === view.captions_mode) return { view: get(), applied: false, unchanged: true };
    return persist(normalizeView(next, view), by, reason);
  });
  // an artifact leaving the tab bar (archived, v1.10) leaves the stage too: the other pane, else the newest other
  // artifact still in the bar, takes its place; with none left the stage closes. Not a proposal: it was asked for.
  const dropArtifact = (name, by, reason, stillShown = () => true) => commit(async () => {
    const st = view.stage;
    if (st.tab !== name && st.beside !== name) return { view: get(), applied: false, unchanged: true };
    const next = clone(view);
    if (st.beside === name) next.stage.beside = null;
    else {
      const other = st.beside || [...artifacts.list()].sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).find((a) => a.id !== name && stillShown(a))?.id || null;
      next.stage = { tab: other, highlight: null, beside: null };
      if (!other) next.layout.stage = 'hidden';
    }
    return persist(normalizeView(next, view, next.layout.stage === 'hidden' ? { stage: 'hidden' } : {}), by, reason);
  });
  // B114: room.reopen starts a new call in the first layout, like a start: the system's doing, shown with no toast or Undo
  const reopened = () => commit(async () => {
    const opened = openingView(view, ctx.config.layout);
    return opened ? persist(opened, 'system', OPENING(ctx.config.layout), { quiet: true }) : { view: get(), applied: false, unchanged: true };
  });
  // B116: the agenda drawer is opened to go over the agenda together and closed once it is agreed. Like the captions it
  // is not layout: whoever asks, it applies at once (the host's opening must not become a suggestion), logged and pushed
  const setAgenda = (open, by, reason) => commit(async () => {
    if (!!open === !!view.agenda) return { view: get(), applied: false, unchanged: true };
    return persist(normalizeView({ ...clone(view), agenda: !!open }, view), by, reason);
  });
  // pause is conversation flow, not layout: it bypasses the human-wins rule
  const setPause = (pause, by, reason) => commit(async () => (!pause && !view.pause ? { view: get(), applied: false, unchanged: true } : persist(normalizeView({ ...clone(view), pause }, view), by, reason)));

  return { get, change, applyAsked, moved, accept, undo, setPause, setCaptions, setAgenda, dropArtifact, reopened, proposals: live, humanAt: () => lastHumanWall };
}

/** an agent's direction inside a page, in words */
function pointing(a, b) {
  if (b.zoom !== a.zoom) return b.zoom ? `zoom into ${b.zoom}` : 'zoom back out';
  if (b.text !== a.text) return b.text > a.text ? 'make the text bigger' : 'make the text smaller';
  return b.highlight ? `point at ${b.highlight}` : 'clear the highlight';
}
function describe(a, b) {
  const l = b.layout; const parts = [];
  if (JSON.stringify(a.layout) !== JSON.stringify(l)) parts.push(`orb ${l.orb}, stage ${l.stage}, panel ${l.panel}`);
  if (a.stage.tab !== b.stage.tab || a.stage.highlight !== b.stage.highlight) parts.push(`stage ${b.stage.tab || '-'}${b.stage.highlight ? ` @ ${b.stage.highlight}` : ''}`);
  if ((a.stage.zoom || null) !== (b.stage.zoom || null)) parts.push(b.stage.zoom ? `zoomed into ${b.stage.zoom}` : 'zoomed out');
  if ((a.stage.text || 1) !== (b.stage.text || 1)) parts.push(`text size ${b.stage.text}`);
  if ((a.stage.beside || null) !== (b.stage.beside || null)) parts.push(b.stage.beside ? `beside ${b.stage.beside}` : 'split closed');
  if (JSON.stringify(a.panel) !== JSON.stringify(b.panel)) parts.push(`panel ${b.panel.tab}`);
  if (a.captions !== b.captions) parts.push(`captions ${b.captions ? 'on' : 'off'}`);
  if ((a.captions_mode || 'both') !== (b.captions_mode || 'both')) parts.push(`captions show ${b.captions_mode === 'me' ? 'only the human' : b.captions_mode === 'agents' ? 'only the agents' : 'everyone'}`);
  if (!!a.agenda !== !!b.agenda) parts.push(`agenda drawer ${b.agenda ? 'open' : 'closed'}`);
  if (JSON.stringify(a.pause) !== JSON.stringify(b.pause)) parts.push(b.pause ? `pause: ${b.pause.question}` : 'pause over');
  return parts.join('; ') || 'no change';
}

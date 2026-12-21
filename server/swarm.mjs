// B254 (17 Dec, Test 6, naming Conn Live): the room support for a director that runs the swarm. The human, 16:01 to 16:07:
// "the whole point of this product is that we could spread out the work ... the director, the swarm daddy ...
// orchestrate all of this, which you haven't done at all during this call". The director worked alone and serially; the
// names lived in three files (naming-ledger.md, naming-ledger-codex.md, naming-ledger-neon.md) merged by hand, and two
// blind votes were tallied by hand on the board. The playbook is skill/director/swarm.md; this module is what the room
// gives it:
//
// - a ledger artifact (ledger.append): one shared table every agent appends to. Rows merge on a key column (the name),
//   each row records who proposed it (first proposer first), and the table is sorted by its score column. Agents append
//   through their room block's "ledger" field; the director through the action. The rows live in ledgers/<stem>.json in
//   the session folder; the artifact (a markdown table) is rendered from them on every append.
// - a vote round (vote.open, vote.cast, vote.close): items, voters, blind by default. vote.open sends each job agent its
//   ballot as a task (it answers with a room block "vote" field); a ballot is never shown while the round is blind; once
//   every voter cast (or vote.close) the tally posts to the chat, goes into the ledger's score column when the round
//   names a ledger, and goes to the board helper (board.section) when the room has one.
// - open goals (swarm.goal): the director restates the human's intent in one line; while a goal is open the live
//   diagnose flags an agent idle for more than 30 s (agent-idle, server/diagnose.mjs) on the director's watch.
import { member } from './config.mjs';
import { castOf } from './orb-colors.mjs';
import { oneLine } from './bus.mjs';
import { err } from './store.mjs';

export const LEDGER_LIMITS = Object.freeze({ rows: 100, columns: 12, cell: 300, total: 500, name: 120, bytes: 3_000_000 }); // bytes: under the store's 4 MiB read limit (review P2)
export const VOTE_LIMITS = Object.freeze({ items: 40, voters: 12, scale: 100 });

// ---------------------------------------------------------------- the ledger (pure parts)
const clean = (v) => oneLine(String(v ?? '').replace(/\|/g, '/'), LEDGER_LIMITS.cell);
const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
/** A ledger's artifact name: a plain file name, `.md` added when it has no extension; null when it is not one */
export function ledgerName(name) {
  const n = String(name || '').trim();
  if (!n || n.length > LEDGER_LIMITS.name || /[\\/\0-\x1f]|^\./.test(n)) return null;
  const withExt = /\.[a-z0-9]+$/i.test(n) ? n : `${n}.md`;
  return /\.md$/i.test(withExt) ? withExt : null;
}
/** The score column of a ledger: one named score (or votes, rating, points), else none */
export const scoreColumn = (columns) => columns.find((c) => /^(?:score|total|votes?|rating|points)$/i.test(String(c).trim())) || null;
const num = (v) => { const m = /-?\d+(?:\.\d+)?/.exec(String(v ?? '')); return m ? Number(m[0]) : null; };
/** Rows checked against the limits -> { rows, problems } (each row an object of column -> value) */
export function checkRows(rows, { columns = [] } = {}) {
  const problems = [];
  if (!Array.isArray(rows) || !rows.length) return { rows: [], problems: ['rows must be a list of 1 or more objects'] };
  if (rows.length > LEDGER_LIMITS.rows) problems.push(`rows takes at most ${LEDGER_LIMITS.rows} rows at a time`);
  const out = [];
  rows.forEach((r, i) => {
    if (Array.isArray(r) && columns.length) r = Object.fromEntries(columns.map((c, k) => [c, r[k]]).filter(([, v]) => v !== undefined));
    if (!r || typeof r !== 'object' || Array.isArray(r)) { problems.push(`rows[${i}] must be an object (column: value)`); return; }
    const keys = Object.keys(r).filter((k) => String(k).trim());
    if (!keys.length) { problems.push(`rows[${i}] is empty`); return; }
    if (keys.length > LEDGER_LIMITS.columns) { problems.push(`rows[${i}] has more than ${LEDGER_LIMITS.columns} columns`); return; }
    out.push(Object.fromEntries(keys.map((k) => [clean(k), clean(r[k])])));
  });
  return { rows: out, problems };
}
/** Merge rows into a ledger (pure). A row whose key cell matches one already there (case and spacing aside) updates it:
 *  each non-empty cell but the key wins, and its proposer is added after the first. -> { ledger, added, merged } */
export function mergeRows(ledger, rows, { by, columns = [], key = null } = {}) {
  const L = { columns: [...(ledger?.columns || [])], key: ledger?.key || null, rows: (ledger?.rows || []).map((r) => ({ cells: { ...r.cells }, by: [...r.by], n: r.n })), seq: ledger?.seq || 0,
    ...(ledger?.title ? { title: ledger.title } : {}), ...(ledger?.version ? { version: ledger.version } : {}) }; // (review P3: its title stays)
  for (const c of [...columns.map(clean), ...rows.flatMap((r) => Object.keys(r))]) if (c && !L.columns.some((x) => norm(x) === norm(c))) L.columns.push(c);
  if (!L.key) L.key = (key && L.columns.find((c) => norm(c) === norm(key))) || L.columns[0];
  const col = (c) => L.columns.find((x) => norm(x) === norm(c)) || c;
  let added = 0; let merged = 0;
  for (const r of rows) {
    const cells = Object.fromEntries(Object.entries(r).map(([k, v]) => [col(k), v]));
    const k = norm(cells[L.key]);
    if (!k) continue; // a row with no key cell cannot be merged or found again
    const had = L.rows.find((x) => norm(x.cells[L.key]) === k);
    if (had) {
      for (const [c, v] of Object.entries(cells)) if (v !== '' && c !== L.key) had.cells[c] = v; // (the first proposer's spelling of the key stays)
      if (by && !had.by.includes(by)) had.by.push(by);
      merged += 1;
    } else {
      L.rows.push({ cells, by: by ? [by] : [], n: ++L.seq });
      added += 1;
    }
  }
  if (L.rows.length > LEDGER_LIMITS.total) throw err(413, `the ledger would hold ${L.rows.length} rows (max ${LEDGER_LIMITS.total})`);
  return { ledger: L, added, merged };
}
/** Rows by score (highest first), unscored after, each group in the order proposed */
export function sortedRows(L) {
  const sc = scoreColumn(L.columns);
  return [...L.rows].sort((a, b) => {
    const x = sc ? num(a.cells[sc]) : null; const y = sc ? num(b.cells[sc]) : null;
    if (x !== null && y !== null && x !== y) return y - x;
    if ((x === null) !== (y === null)) return x === null ? 1 : -1;
    return a.n - b.n;
  });
}
/** The ledger as a markdown table: a rank, its columns, then who proposed each row */
export function renderLedger(L, { title, nameOf = (id) => id } = {}) {
  const rows = sortedRows(L);
  const head = ['#', ...L.columns, 'Proposed by'];
  const line = (cells) => `| ${cells.join(' | ')} |`;
  const sc = scoreColumn(L.columns);
  return [`# ${title || 'Ledger'}`, '',
    `_${rows.length} row${rows.length === 1 ? '' : 's'}, merged on ${L.key}${sc ? `, sorted by ${sc}` : ''}. Kept by the room: append with ledger.append (or a room block's "ledger"), never by editing this file._`, '',
    line(head), line(head.map(() => '---')),
    ...rows.map((r, i) => line([String(i + 1), ...L.columns.map((c) => r.cells[c] ?? ''), r.by.map(nameOf).join(', ')])), ''].join('\n');
}

// ---------------------------------------------------------------- votes (pure parts)
/** A ballot's scores matched to the round's items (case and spacing aside) -> { scores, problems } */
export function checkScores(items, scores, scale = 10) {
  const problems = [];
  if (!scores || typeof scores !== 'object' || Array.isArray(scores)) return { scores: {}, problems: ['scores must be an object: { "<item>": <score> }'] };
  const out = {};
  for (const [k, v] of Object.entries(scores)) {
    const item = items.find((x) => norm(x) === norm(k));
    if (!item) { problems.push(`"${oneLine(k, 60)}" is not an item of this vote (${items.join(', ')})`); continue; }
    const n = typeof v === 'number' ? v : num(v);
    if (n === null || !Number.isFinite(n) || n < 0 || n > scale) { problems.push(`${item}: the score must be a number from 0 to ${scale}`); continue; }
    out[item] = n;
  }
  if (!Object.keys(out).length && !problems.length) problems.push('no scores');
  return { scores: out, problems };
}
/** The tally of a round: per item, total, mean (of the voters who scored it), its scores by voter; best first */
export function tally(v) {
  const rows = v.items.map((item) => {
    const by = Object.fromEntries(Object.entries(v.ballots).filter(([, b]) => b.scores[item] !== undefined).map(([who, b]) => [who, b.scores[item]]));
    const s = Object.values(by);
    const total = s.reduce((a, b) => a + b, 0);
    return { item, total, mean: s.length ? Math.round((total / s.length) * 10) / 10 : null, n: s.length, by };
  });
  return rows.sort((a, b) => (b.mean ?? -1) - (a.mean ?? -1) || b.total - a.total || v.items.indexOf(a.item) - v.items.indexOf(b.item));
}
const initial = (name) => String(name || '?').trim().slice(0, 2);
/** The tally as one chat message */
export function tallyText(v, rows, nameOf = (id) => id, markOf = (id) => initial(nameOf(id))) {
  const cast = Object.keys(v.ballots);
  const missing = v.voters.filter((x) => !cast.includes(x));
  return [`**Vote ${v.id}${v.title ? `: ${v.title}` : ''}** (${v.blind ? 'blind, ' : ''}${cast.length} of ${v.voters.length} voted${missing.length ? `; no ballot from ${missing.map(nameOf).join(', ')}` : ''})`, '',
    ...rows.map((r, i) => `${i + 1}. **${r.item}** ${r.mean === null ? 'no scores' : `${r.mean} avg, ${r.total} total`}${r.n ? ` (${Object.entries(r.by).map(([w, s]) => `${markOf(w)} ${s}`).join(', ')})` : ''}`),
    ...(Object.values(v.ballots).some((b) => b.note) ? ['', ...Object.entries(v.ballots).filter(([, b]) => b.note).map(([w, b]) => `_${nameOf(w)}: ${oneLine(b.note, 200)}_`)] : [])].join('\n');
}
/** The ballot a job agent is sent: rate every item, answer with a room block "vote" only */
export function ballotAsk(v, nameOf = (id) => id) {
  const example = JSON.stringify({ vote: { id: v.id, scores: Object.fromEntries(v.items.slice(0, 2).map((x, i) => [x, i ? 6 : 8])) } });
  return `${v.blind ? 'Blind vote' : 'Vote'} ${v.id}${v.title ? ` (${v.title})` : ''}: rate EVERY item from 1 to ${v.scale}${v.criteria ? `, weighing ${v.criteria}` : ''}. Items: ${v.items.join(', ')}.${v.blind ? ' Do not look for anyone else\'s scores and do not consider who proposed an item.' : ''} Answer with one short line of reasoning (it is shown with the tally, never before) and a room block whose only field is "vote", every item scored: \`\`\`room\n${example}\n\`\`\` No say, no chat, no file.${v.opener ? ` (Opened by ${nameOf(v.opener)}.)` : ''}`;
}

// ---------------------------------------------------------------- the room's swarm state
export function createSwarm(ctx) {
  const ledgers = new Map(); // artifact name -> ledger
  const votes = new Map(); // v1 -> round
  const goals = new Map(); // g1 -> goal
  let vseq = 0; let gseq = 0;
  const nameOf = (id) => ctx.nameOf?.(id) || id;
  // the board's voter marks (orb-colors.mjs castOf): unique in the room, "Ni" and "Ne" when Nina and Neon would both be N
  const markOf = (id) => castOf(ctx.config).find((c) => c.id === id)?.initial || initial(nameOf(id));
  const keyOf = (name) => `ledgers/${name.replace(/\.md$/i, '')}.json`;

  // (review P2) a missing file is no ledger yet; a ledger that cannot be read is an error, never a fresh empty one
  async function load(name) {
    if (ledgers.has(name)) return ledgers.get(name);
    const saved = await ctx.store.readJson(keyOf(name));
    if (saved && !Array.isArray(saved.rows)) throw err(500, `${keyOf(name)} is not a ledger: fix or remove it before appending`);
    if (saved) ledgers.set(name, saved);
    return saved || null;
  }
  // S18 review (P1): one commit for both writes. The artifact is written first, conflict-safe: a new ledger never takes
  // the name of a document that exists (create-only, base 0), and a later append is based on the version the ledger last
  // rendered, so an edit made outside it is never overwritten (409). Only once that write has landed does the ledger's
  // state (its JSON and the room's copy) move on: a refused append (a lease, a conflict) leaves the ledger as it was.
  async function commit(file, before, L, writer, reason) {
    L.title ||= file.replace(/\.md$/i, '').replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
    const cur = ctx.artifacts.find(file);
    if (cur && !before) throw err(409, `${file} already exists and is not a ledger: pick another name (a ledger never writes over a document)`);
    if (cur && before?.version && cur.version !== before.version) throw err(409, `${file} was edited outside the ledger (v${cur.version}, the ledger wrote v${before.version}): nothing appended; use another ledger name, or restore v${before.version}`);
    const json = `${JSON.stringify({ ...L, version: (cur?.version || 0) + 1 }, null, 2)}\n`;
    if (Buffer.byteLength(json) > LEDGER_LIMITS.bytes) throw err(413, `the ledger would be over ${Math.round(LEDGER_LIMITS.bytes / 1e6)} MB: start a second ledger`);
    const art = await ctx.artifacts.write(file, renderLedger(L, { title: L.title, nameOf }), writer, { base: cur ? cur.version : 0, reason });
    const done = { ...L, version: art?.version ?? (cur?.version || 0) + 1 };
    ledgers.set(file, done);
    await ctx.store.write(keyOf(file), `${JSON.stringify(done, null, 2)}\n`);
    return { L: done, art };
  }

  /** ledger.append: merge rows (by their key column), record who proposed them, render the sorted table */
  async function ledgerAppend({ name, rows, columns = [], key = null, title = null, open = false }, by) {
    const file = ledgerName(name);
    if (!file) throw err(400, `ledger name must be a plain .md file name, e.g. naming-ledger.md (got ${JSON.stringify(name)})`);
    if (columns.length > LEDGER_LIMITS.columns) throw err(400, `columns takes at most ${LEDGER_LIMITS.columns}`);
    const checked = checkRows(rows, { columns });
    if (checked.problems.length) throw Object.assign(err(400, `ledger rows: ${checked.problems.slice(0, 4).join('; ')}`), { body: { problems: checked.problems } });
    return ctx.store.serial(`ledger:${file}`, async () => {
      const before = await load(file);
      const merged0 = mergeRows(before, checked.rows, { by, columns, key });
      if (title) merged0.ledger.title = oneLine(title, 120);
      const { L, art } = await commit(file, before, merged0.ledger, by, `${nameOf(by)}: ${merged0.added} added, ${merged0.merged} merged`);
      const { added, merged } = merged0;
      ctx.bus.emit(by, 'LEDGER', `${file}: ${nameOf(by)} added ${added}, merged ${merged} (${L.rows.length} rows)`, { data: { ledger: file, by, added, merged, rows: L.rows.length, version: art?.version } });
      if (open) await ctx.view?.change?.({ focus: file }, by, { human: false, suggest: true, reason: `${nameOf(by)}: the ledger` }).catch(() => {});
      const top = sortedRows(L).slice(0, 5).map((r) => r.cells[L.key]);
      return { ok: true, ledger: file, version: art?.version ?? null, added, merged, rows: L.rows.length, key: L.key, columns: L.columns, top };
    });
  }
  /** A tally into a ledger (review P2): its own key and score columns (Score, Votes, Rating or Points), read from the
   *  ledger as saved; who proposed each row is left as it was (the poster is only the artifact's writer) */
  async function ledgerTally(name, rows, writer) {
    const file = ledgerName(name);
    return ctx.store.serial(`ledger:${file}`, async () => {
      const before = await load(file);
      const keyCol = before?.key || 'Name';
      const sc = (before && scoreColumn(before.columns)) || 'Score';
      const votesCol = (before?.columns || []).find((c) => /^votes$/i.test(c) && c !== sc) || (sc === 'Votes' ? 'Ballots' : 'Votes');
      const rowsIn = rows.filter((r) => r.n).map((r) => ({ [keyCol]: r.item, [sc]: String(r.mean), [votesCol]: Object.entries(r.by).map(([w, x]) => `${markOf(w)} ${x}`).join(' ') }));
      if (!rowsIn.length) return null;
      const { ledger: L } = mergeRows(before, rowsIn, { by: null, columns: before ? [] : [keyCol, sc, votesCol], key: keyCol });
      const { art } = await commit(file, before, L, writer, `the tally of a vote: ${rowsIn.length} scored`);
      return art;
    });
  }
  const ledgerRows = (name) => { const L = ledgers.get(ledgerName(name)); return L ? sortedRows(L) : []; };

  /** vote.open: a round; its ballots go to the job agents among the voters as tasks */
  async function voteOpen({ items, voters, blind = true, title = null, criteria = null, scale = 10, ledger = null, dispatch = true, board = true, panel = null }, by) {
    const list = [...new Map((items || []).map((x) => [norm(x), oneLine(String(x), 80)])).values()].filter(Boolean);
    if (list.length < 2 || list.length > VOTE_LIMITS.items) throw err(400, `a vote takes 2 to ${VOTE_LIMITS.items} different items`);
    const who = [...new Set(voters || [])];
    if (!who.length || who.length > VOTE_LIMITS.voters) throw err(400, `a vote takes 1 to ${VOTE_LIMITS.voters} voters`);
    for (const id of who) {
      const p = member(ctx.config, id);
      if (!p || (p.kind !== 'agent' && p.kind !== 'human')) throw err(400, `"${id}" cannot vote: voters are agents in this room or the human`);
      // (review P2) a remote agent has no way to cast: its results lose their room block and vote.cast is not open to it
      if (p.remote) throw err(400, `${p.name || id} is a remote agent and cannot cast a ballot: leave it out of the vote`);
    }
    if (ledger && !ledgerName(ledger)) throw err(400, 'ledger must be a plain .md file name');
    const v = { id: `v${++vseq}`, title: title ? oneLine(title, 120) : null, criteria: criteria ? oneLine(criteria, 200) : null, items: list, voters: who, blind: blind !== false, scale: Math.min(Math.max(Number(scale) || 10, 2), VOTE_LIMITS.scale), ledger: ledger ? ledgerName(ledger) : null, opener: by, status: 'open', ballots: {}, tasks: {}, opened: new Date().toISOString(), board: board !== false, ...(panel ? { panel } : {}) }; // (B273: a panel seam's vote stays off the board)
    votes.set(v.id, v);
    ctx.bus.emit(by, 'VOTE', `${v.id} opened by ${nameOf(by)}: ${v.blind ? 'blind, ' : ''}${list.length} items, voters ${who.map(nameOf).join(', ')}`, { data: { vote: v.id, status: 'open', items: list, voters: who, blind: v.blind } });
    if (dispatch && ctx.tasks) {
      for (const id of who) {
        const p = member(ctx.config, id);
        if (id === by || p?.kind !== 'agent' || id === ctx.directorId || p.mode !== 'job') continue; // the director and live sessions cast with vote.cast
        try { const r = await ctx.tasks.create({ to: id, ask: ballotAsk(v, nameOf), title: `Vote ${v.id}: score ${list.length} items`, expects: { kind: 'other' }, context: { vote: v.id } }, by); v.tasks[id] = r.task.id; }
        catch (e) { ctx.bus.emit('system', 'ERROR', `${v.id} ballot for ${nameOf(id)}: ${e.message}`); }
      }
    }
    return { ok: true, vote: v.id, items: list, voters: who, blind: v.blind, ballots: v.tasks, note: `${v.id} is open. Job agents got their ballot as a task; the others cast with vote.cast {"id":"${v.id}","voter":"<id>","scores":{...}}. The tally posts when every voter has cast, or on vote.close.` };
  }

  /** vote.cast: one voter's ballot (agents cast only as themselves; the director may cast the human's) */
  async function voteCast({ id = null, voter = null, scores, note = null, complete = false }, by) {
    const v = id ? votes.get(id) : [...votes.values()].reverse().find((x) => x.status === 'open' && x.voters.includes(voter || by));
    if (!v) throw err(404, id ? `no vote "${id}"` : 'no open vote for this voter');
    const who = voter || by;
    if (v.status !== 'open') throw err(409, `${v.id} is already closed`);
    if (!v.voters.includes(who)) throw err(403, `${nameOf(who)} is not a voter of ${v.id} (${v.voters.map(nameOf).join(', ')})`);
    const human = member(ctx.config, who)?.kind === 'human';
    if (who !== by && !(by === ctx.directorId && human)) throw err(403, `${nameOf(by)} cannot cast ${nameOf(who)}'s vote (only the director, for the human)`);
    const c = checkScores(v.items, scores, v.scale);
    // (review P2) a score out of range or for no item is refused, never skipped; a job's ballot (complete) scores every item
    const missing = complete ? v.items.filter((x) => c.scores[x] === undefined) : [];
    if (c.problems.length || !Object.keys(c.scores).length || missing.length) throw Object.assign(err(400, `ballot not counted: ${[...c.problems, ...(missing.length ? [`no score for ${missing.join(', ')}`] : [])].slice(0, 4).join('; ') || 'no scores'}`), { body: { problems: c.problems, missing } });
    v.ballots[who] = { scores: c.scores, at: new Date().toISOString(), ...(note ? { note: oneLine(note, 300) } : {}) };
    const left = v.voters.filter((x) => !v.ballots[x]);
    ctx.bus.emit(who, 'VOTE', `${v.id}: ${nameOf(who)} voted${v.blind ? '' : ` (${Object.entries(c.scores).map(([k, s]) => `${k} ${s}`).join(', ')})`}; ${left.length ? `waiting for ${left.map(nameOf).join(', ')}` : 'every voter has cast'}`, { data: { vote: v.id, status: 'cast', voter: who, ...(v.blind ? {} : { scores: c.scores }), left } });
    // (review P2) a voter that also had a ballot task (a job agent's live session casting itself): that task is settled
    const tid = v.tasks[who]; const t = tid && ctx.tasks?.get?.(tid);
    if (t && t.context?.vote === v.id && ['queued', 'accepted', 'working'].includes(t.status)) await ctx.tasks.deliver(tid, { summary: '' }, who).catch((e) => ctx.bus.emit('system', 'ERROR', `${v.id}: settling ${tid}: ${e.message}`));
    const out = { ok: true, vote: v.id, voter: who, counted: Object.keys(c.scores).length, waiting: left };
    if (!left.length) out.tally = await close(v, 'every voter has cast');
    return out;
  }

  async function close(v, why) {
    if (v.status !== 'open') return v.result;
    v.status = 'closed'; v.closed = new Date().toISOString();
    const rows = tally(v);
    v.result = rows;
    const text = tallyText(v, rows, nameOf, markOf);
    const poster = member(ctx.config, v.opener)?.kind === 'agent' ? v.opener : ctx.directorId || v.opener;
    try {
      const msg = ctx.chatPost({ who: poster, via: 'chat', text });
      ctx.bus.emit(poster, 'CHAT', `${nameOf(poster)}: ${oneLine(text, 300)}`, { data: { msg, vote: v.id } });
    } catch (e) { ctx.bus.emit('system', 'ERROR', `${v.id} tally to the chat: ${e.message}`); }
    ctx.bus.emit(poster, 'VOTE', `${v.id} closed (${why}): ${rows.slice(0, 3).map((r) => `${r.item} ${r.mean ?? '-'}`).join(', ')}`, { data: { vote: v.id, status: 'closed', tally: rows } });
    // (review P1, P2) only this round's own ballot tasks, and with the cancel path's cleanup (its card withdrawn, its lines dropped)
    const { cancelTask } = await import('./actions.mjs');
    for (const [voter, tid] of Object.entries(v.tasks)) {
      const t = ctx.tasks?.get?.(tid);
      if (!v.ballots[voter] && t?.context?.vote === v.id && ['queued', 'accepted', 'working'].includes(t.status)) await cancelTask(ctx, tid, `${v.id} closed without its ballot`, ctx.directorId).catch((e) => ctx.bus.emit('system', 'ERROR', `${v.id}: ${tid}: ${e.message}`));
    }
    if (v.ledger) await ledgerTally(v.ledger, rows, poster).catch((e) => ctx.bus.emit('system', 'ERROR', `${v.id} tally to ${v.ledger}: ${e.message}`));
    if (v.board !== false) await toBoard(ctx, v, rows, poster, markOf).catch((e) => ctx.bus.emit('system', 'ERROR', `${v.id} tally to the board: ${e.message}`));
    return rows;
  }
  async function voteClose({ id }, by) {
    const v = votes.get(id);
    if (!v) throw err(404, `no vote "${id}"`);
    if (v.status !== 'open') return { ok: true, vote: v.id, unchanged: true, tally: v.result };
    return { ok: true, vote: v.id, tally: await close(v, `closed by ${nameOf(by)}`) };
  }
  const voteList = () => [...votes.values()].map((v) => ({ id: v.id, title: v.title, status: v.status, items: v.items, voters: v.voters, cast: Object.keys(v.ballots), ...(v.status === 'closed' || !v.blind ? { tally: v.result || tally(v) } : {}) }));

  /** swarm.goal: the director's one-line restatement of the human's intent; done: true closes it */
  function goal({ intent = null, id = null, done = false }, by) {
    if (done || id) {
      const g = id ? goals.get(id) : [...goals.values()].reverse().find((x) => x.status === 'open');
      if (!g) throw err(404, id ? `no goal "${id}"` : 'no open goal');
      if (done) { g.status = 'done'; g.closed = new Date().toISOString(); }
      if (intent) g.text = oneLine(intent, 300);
      ctx.bus.emit(by, 'GOAL', `${g.id} ${g.status === 'done' ? 'done' : 'restated'}: ${g.text}`, { data: { goal: { ...g } } });
      return { ok: true, goal: { ...g } };
    }
    if (!intent || !String(intent).trim()) throw err(400, 'intent: the human\'s goal in one line');
    const g = { id: `g${++gseq}`, text: oneLine(intent, 300), status: 'open', by, opened: new Date().toISOString() };
    goals.set(g.id, g);
    ctx.bus.emit(by, 'GOAL', `${g.id} open: ${g.text}`, { data: { goal: { ...g } } });
    return { ok: true, goal: { ...g }, note: 'While it is open, an agent idle for more than 30 s is flagged on your watch (agent-idle): keep every agent on a slice until it is done (swarm.goal {"id":"' + g.id + '","done":true}).' };
  }
  const goalList = () => [...goals.values()].map((g) => ({ ...g }));

  /** a ballot from a job's room block: its text is the ballot's note, shown with the tally */
  const ballotFromBlock = (who, d, note) => voteCast({ id: d.id || null, scores: d.scores, note, complete: true }, who);
  return { ledgerAppend, ledgerRows, voteOpen, voteCast, voteClose, voteList, goal, goalList, ballotFromBlock, get votes() { return votes; } };
}

/** The tally on the board (S18, with fix/s18-board): one board.section of cards, best first. Each card shows the mean as
 *  a score bar on the round's scale, every voter's score in the note under the board's own voter marks ("Ni", "Ne"), and
 *  a vote circle (the voter's orb colour) for each voter whose top score it got: who picked it. The leader is "decided". */
export function tallySection(v, rows, markOf = (id) => id) {
  const top = Object.fromEntries(Object.entries(v.ballots).map(([w, b]) => [w, Math.max(...Object.values(b.scores))]));
  const cast = Object.keys(v.ballots).length;
  return {
    title: `Vote ${v.id}${v.title ? `: ${v.title}` : ''}`.slice(0, 120), kind: 'cards',
    body: `${v.blind ? 'Blind. ' : ''}${cast} of ${v.voters.length} voted, 1 to ${v.scale}${v.criteria ? `, on ${v.criteria}` : ''}. A circle: that voter's top pick.`.slice(0, 2000),
    items: rows.slice(0, 24).map((r, i) => ({
      title: r.item.slice(0, 120),
      ...(r.mean !== null ? { score: r.mean, max: v.scale } : {}),
      note: (r.n ? `${r.mean} avg: ${Object.entries(r.by).map(([w, x]) => `${markOf(w)} ${x}`).join(', ')}` : 'no scores').slice(0, 300),
      votes: Object.entries(r.by).filter(([w, x]) => x === top[w]).map(([w]) => w).slice(0, 12),
      ...(i === 0 && r.n ? { tone: 'decided' } : {}),
    })),
    reason: `the tally of ${v.id}`,
  };
}
async function toBoard(ctx, v, rows, by, markOf) {
  const { REGISTRY, doAction } = await import('./actions.mjs');
  if (!REGISTRY.get('board.section')) return false;
  await doAction(ctx, 'board.section', tallySection(v, rows, markOf), { by, channel: 'room' });
  return true;
}

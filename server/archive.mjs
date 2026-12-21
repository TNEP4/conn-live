// Archive (v1.10, 10 Dec test: the human or their agents need to be able to archive an artifact so it leaves the artifact
// bar). An archived artifact leaves the tab bar and the voices' artifact list; its file, its versions and its
// comments stay, artifact.list still returns it (archived: true), and it comes back with on: false or by being opened.
// State: ctx.state.archived (state.json), name -> { by, at }. An artifact removed from disk takes its entry with it.
import { err } from './store.mjs';

export const ARCHIVED_SHOWN = 5; // the voices see at most this many archived names (so they can bring one back)

/** The archived artifacts that still exist, newest first: [{ name, by, at }]. */
export function archivedOf(ctx) {
  const all = new Set((ctx.artifacts?.list?.() || []).map((a) => a.id));
  return Object.entries(ctx.state?.archived || {}).filter(([n]) => all.has(n)).map(([name, v]) => ({ name, ...v }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
export const isArchived = (ctx, name) => !!ctx.state?.archived?.[name];

/** Archive (on) or bring back (off) an artifact. The stage lets go of an archived artifact. Returns { name, archived, changed }. */
export async function setArchived(ctx, ref, on, by, reason) {
  const a = ctx.artifacts.find(ref);
  if (!a) throw err(404, `no artifact "${ref}" (artifacts: ${(ctx.artifacts.list() || []).map((x) => x.id).join(', ') || 'none yet'})`);
  const map = (ctx.state.archived ||= {});
  const had = !!map[a.id];
  if (on === had) return { name: a.id, archived: had, changed: false, list: archivedOf(ctx) };
  if (on) map[a.id] = { by, at: new Date().toISOString() };
  else delete map[a.id];
  ctx.saveState();
  const who = ctx.nameOf(by);
  ctx.bus.push('artifact', { artifact: ctx.artifacts.view(a.id) });
  ctx.bus.push('archived', { archived: archivedOf(ctx), name: a.id, on: !!on, by });
  ctx.bus.emit(by, 'ARCHIVE', on ? `${who} archived ${a.id}${reason ? `: ${reason}` : ''}` : `${who} brought back ${a.id} from the archive`, { data: { name: a.id, on: !!on, by } });
  if (on) await ctx.view.dropArtifact(a.id, by, `archived ${a.id}`, (x) => !isArchived(ctx, x.id));
  ctx.memory?.refresh?.('archive');
  return { name: a.id, archived: !!on, changed: true, list: archivedOf(ctx) };
}

/** After a view change: anything now on the stage comes out of the archive (opening an archived artifact restores it). */
export async function unarchiveShown(ctx, by) {
  const st = ctx.view.get().stage; const out = [];
  for (const n of [st.tab, st.beside]) if (n && isArchived(ctx, n) && ctx.view.get().layout.stage !== 'hidden') { await setArchived(ctx, n, false, by); out.push(n); }
  return out;
}

// FYI flags (B10, the 10 Dec test room: "It would be nice to have a way to flag an artifact FYI"). A flag points the
// room at an artifact without asking anyone for anything: no task, no speech, no stage change. It serves both sides:
// the human sees a flag glyph on the tab (a reminder), and every voice and job reads one silent context line.
// State: ctx.state.flags (state.json, so a reload keeps them), newest first, at most FLAGS_MAX.
import { err } from './store.mjs';

export const FLAGS_MAX = 5;

const clock = (iso) => { const t = new Date(iso); return Number.isNaN(t.getTime()) ? '?' : `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };
const exists = (ctx, name) => (ctx.artifacts?.list?.() || []).some((a) => a.id === name);

/** The live flags: an artifact removed since takes its flag with it. */
export const flagsOf = (ctx) => (ctx.state?.flags || []).filter((f) => exists(ctx, f.name));

/** A flagged artifact's display name: its title when it has one, else its file name. */
export function flagTitle(ctx, name) {
  const a = (ctx.artifacts?.list?.() || []).find((x) => x.id === name);
  return a?.title && a.title !== name ? `"${a.title}" (${name})` : name;
}

/** Flag (on) or unflag an artifact. Returns { flags, changed }. */
export function setFlag(ctx, ref, on, by, note) {
  const a = ctx.artifacts.find(ref);
  if (!a) throw err(404, `no artifact "${ref}"`);
  const before = flagsOf(ctx);
  const had = before.some((f) => f.name === a.id);
  const rest = before.filter((f) => f.name !== a.id);
  const next = on ? [{ name: a.id, by, at: new Date().toISOString(), ...(note ? { note } : {}) }, ...rest].slice(0, FLAGS_MAX) : rest;
  ctx.state.flags = next; ctx.saveState();
  const changed = on || had;
  if (changed) {
    const who = ctx.nameOf(by);
    ctx.bus.push('flags', { flags: next });
    ctx.bus.emit(by, 'FLAG', on ? `${who} flagged ${a.id} FYI${note ? `: ${note}` : ''}` : `${who} removed the FYI flag on ${a.id}`, { data: { name: a.id, on: !!on, by, ...(note ? { note } : {}) } });
    ctx.memory?.refresh?.('flag');
  }
  return { flags: next, changed };
}

/** The voices' "Right now" lines: one per flag, clock times only (byte-identical from one refresh to the next). */
export const flagLines = (ctx) => flagsOf(ctx).map((f) => `- ${ctx.nameOf(f.by)} flagged ${flagTitle(ctx, f.name)} FYI at ${clock(f.at)}${f.note ? ` ("${f.note}")` : ''}: background for everyone, use it when it is relevant. Never bring the flag up or act on it yourself; if asked what was flagged, say it.`);

/** For a job's prompt: one line naming the flagged artifacts ('' when none). */
export function flagJobLine(ctx) {
  const fs_ = flagsOf(ctx);
  if (!fs_.length) return '';
  return `Flagged FYI (background the room should know; do not mention the flag unless asked): ${fs_.map((f) => `artifacts/${f.name} by ${ctx.nameOf(f.by)}${f.note ? ` ("${f.note}")` : ''}`).join('; ')}.`;
}

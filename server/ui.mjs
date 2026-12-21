// The human's own controls, reachable by every participant (v1.10, agent-native parity; 10 Dec test: "I should be able
// to ask my live agent to turn on the captions, mute me, open the settings, or open up a specific artifact").
// One action, ui.set, covers what is not layout: captions and whose words they show, the human's microphone, the
// room's pause (hold), the theme, cutting whoever speaks, the archive and FYI flags, and (S23 B306) the clock's pop-up,
// the room's status. The view (what is on screen) stays view.set.
//
// The mic and the hold live in the controlling tab (the browser owns the microphone), so the server records the state
// (state.json `ui`) and pushes SSE `ui` { mute?, hold?, theme?, stop?, by, reason }; that tab obeys. The human's own
// clicks report through the same action, so agents read the truth with ui.get.
//
// Privacy: anyone may mute the human; unmuting (and resuming a hold, which gives the mic back) is the human's, unless
// their setting `room.unmute_by` allows more: "host" (default) lets the host voice do it right after the human asked
// for it (a turn in the last 60 s that asks: typed, since a muted mic hears nothing); "agents" lets any voice or agent;
// "human" lets nobody but the human.
import { stopSpeaking, onHold } from './floor.mjs';
import { err } from './store.mjs';
import { host } from './config.mjs';
import { CAPTION_MODES } from './view.mjs';
import { setArchived, archivedOf } from './archive.mjs';
import { setFlag } from './flags.mjs';
import { statusLine } from './room-mode.mjs';

export const THEMES = ['system', 'light', 'dark'];
export const UNMUTE_BY = ['host', 'agents', 'human'];
export const UNMUTE_ASK_MS = 60_000;
// the human's last turn asked for their mic back (or the room back): "unmute me", "turn my mic on", "resume", "I'm back"
const UNMUTE_ASK = /\b(un-?mute|un-?pause|resume|mic(rophone)?\b[^.?!]{0,20}\b(on|back)|turn (my|the) mic|let me (talk|speak)|i'?m back|we'?re back|carry on|continue)\b/i;

export const unmuteRule = (ctx) => (UNMUTE_BY.includes(ctx.config.room?.unmute_by) ? ctx.config.room.unmute_by : 'host');

/** May this caller give the human their microphone back? Throws 403 with the reason when not. */
export function checkUnmute(ctx, call, what = 'unmute') {
  if (call.kind === 'human') return;
  const rule = unmuteRule(ctx); const n = ctx.names.human;
  if (rule === 'agents') return;
  if (rule === 'human') throw err(403, `only ${n} can ${what} (their setting room.unmute_by is "human"); ask them to do it`);
  if (call.by !== host(ctx.config).id) throw err(403, `only ${n} or the host voice can ${what} (room.unmute_by is "host"); ask ${n}`);
  const h = ctx.lastHuman;
  if (!h || Date.now() - h.at > UNMUTE_ASK_MS || !UNMUTE_ASK.test(h.text)) throw err(403, `the host can ${what} only right after ${n} asks for it (room.unmute_by is "host")`);
}

/** B50: one context line while the human is muted (the host's Right now, every job's prompt), else '' */
export function mutedLine(ctx, clock = (iso) => iso.slice(11, 16)) {
  const u = ctx.state?.ui;
  if (!u?.muted) return '';
  const n = ctx.names.human;
  return `- ${n} is muted, listening${u.muted_at ? ` (since ${clock(u.muted_at)})` : ''}: ${n} hears everything but cannot answer aloud. Keep going (a presenter carries on); put any question for ${n} in the chat, never wait on a spoken reply.`;
}

/** What the human's controls are now: the view's captions plus the tab-held state. */
export function uiOf(ctx) {
  const v = ctx.view.get(); const u = ctx.state.ui || {};
  return { captions: v.captions, captions_mode: v.captions_mode || 'both', muted: !!u.muted, held: !!u.held, clock: !!u.clock, theme: THEMES.includes(u.theme) ? u.theme : null, unmute_by: unmuteRule(ctx) };
}

const sayMode = (m) => (m === 'me' ? 'only the human' : m === 'agents' ? 'only the agents' : 'everyone');

export async function setUi(ctx, a, call) {
  const by = call.by; const reason = a.reason || call.reason || null; const done = [];
  if (a.mute === false) checkUnmute(ctx, call, 'unmute');
  if (a.hold === false) checkUnmute(ctx, call, 'resume the room');
  if (a.captions !== undefined || a.captions_mode !== undefined) {
    if (a.captions_mode !== undefined && !CAPTION_MODES.includes(a.captions_mode)) throw err(400, `captions_mode must be one of ${CAPTION_MODES.join(', ')}`);
    // asking for a mode means wanting to see captions: they come on with it
    const r = await ctx.view.setCaptions({ captions: a.captions ?? (a.captions_mode ? true : undefined), captions_mode: a.captions_mode }, by, reason);
    if (r.applied !== false) done.push(a.captions === false ? 'captions off' : `captions on (${sayMode(ctx.view.get().captions_mode)})`);
  }
  const u = (ctx.state.ui ||= {}); const push = {};
  if (a.mute !== undefined && !!u.muted !== a.mute) {
    u.muted = a.mute; u.muted_at = a.mute ? new Date().toISOString() : null; push.mute = a.mute;
    done.push(a.mute ? `muted ${ctx.names.human}` : `unmuted ${ctx.names.human}`);
    // B50: the human's own mute is a room fact too (the agents waited on a reply that could not come)
    if (call.kind === 'human') ctx.bus.emit(by, 'UI', a.mute ? `${ctx.names.human} is muted, listening` : `${ctx.names.human} unmuted: can answer aloud again`, { data: { mute: a.mute, by, human: true } });
    ctx.memory?.refresh?.('mute', { now: true });
  }
  if (a.hold !== undefined && !!u.held !== a.hold) { u.held = a.hold; onHold(ctx, a.hold); push.hold = a.hold; done.push(a.hold ? 'paused the room' : 'resumed the room'); }
  if (a.theme !== undefined && u.theme !== a.theme) { u.theme = a.theme; push.theme = a.theme; done.push(`theme ${a.theme}`); }
  // S23 B306 (21 Dec test: "make sure all the agents can interact with this: open the actual dropdown"): the clock's pop-up, the
  // room's status, opened or closed by anyone; every tab follows, and the human's own click reports here too
  if (a.clock !== undefined && !!u.clock !== a.clock) { u.clock = a.clock; push.clock = a.clock; done.push(a.clock ? 'opened the clock' : 'closed the clock'); }
  if (a.stop) { stopSpeaking(ctx); push.stop = true; done.push('stopped the speech'); }
  if (Object.keys(push).length) {
    ctx.saveState();
    ctx.bus.push('ui', { ...push, by, reason, ui: uiOf(ctx) });
  }
  for (const [ref, on] of [[a.flag, true], [a.unflag, false]]) {
    if (!ref) continue;
    const r = setFlag(ctx, ref, on, by);
    if (r.changed) done.push(`${on ? 'flagged' : 'unflagged'} ${ctx.artifacts.find(ref)?.id || ref} FYI`);
  }
  for (const [ref, on] of [[a.archive, true], [a.unarchive, false]]) {
    if (!ref) continue;
    const r = await setArchived(ctx, ref, on, by, reason);
    if (r.changed) done.push(`${on ? 'archived' : 'brought back'} ${r.name}`);
  }
  if (done.length && call.kind !== 'human') ctx.bus.emit(by, 'UI', `${ctx.nameOf(by)} ${done.join(', ')}${reason ? ` - ${reason}` : ''}`, { data: { ...a, by } });
  const tab = ctx.control?.owner?.() || null;
  // S21 B299: the host asked for what already was (dark theme in dark, captions off when off): nothing was done, and it
  // never says "Done" for it
  const asked = ['captions', 'captions_mode', 'mute', 'hold', 'theme', 'clock', 'archive', 'unarchive', 'flag', 'unflag'].filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== '');
  // S23 B306: whoever opens the clock reads the room's status with it (floor, recording, time), to say it when asked
  const room = a.clock !== undefined ? { room: statusLine(ctx) } : {};
  const status = a.clock === true ? ` The room now: ${room.room}. If ${ctx.names.human} asked about the room, its status or the time, say that in one short sentence instead.` : '';
  if (call.kind === 'voice' && !done.length && asked.length && !a.stop) {
    return { ui: uiOf(ctx), archived: archivedOf(ctx), ...room, changed: [], applied: false, unchanged: true, already: true,
      note: `Nothing changed: it already was as asked (${asked.map((k) => `${k} ${JSON.stringify(a[k])}`).join(', ')}). If ${ctx.names.human} asked for it, say so in a few words ("It's already like that."); never "Done".${status}` };
  }
  return { ui: uiOf(ctx), archived: archivedOf(ctx), ...room, changed: done, ...(push.mute !== undefined || push.hold !== undefined ? { applies: tab ? 'in the controlling tab now' : 'when the human next opens the room' } : {}),
    ...(call.kind === 'voice' && done.length ? { note: `Done. Confirm in two or three words at most.${status}` } : {}) };
}

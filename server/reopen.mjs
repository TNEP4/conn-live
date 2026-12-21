import { closeFloor, floorState } from './floor.mjs';
import { syncHistory } from './history.mjs';

/** Shared by the action and the offline CLI, under the same lifecycle lock as End. */
export const reopenRoom = (ctx, by) => ctx.store.serial('lifecycle', async () => {
  if (ctx.live()) return { ok: true, status: 'active', note: 'already active' };
  // B114: the new call opens in the first layout (talk), whatever was on the stage. First, so a failed write leaves the
  // room ended and the reopen can be tried again; the reset is the system's (no Undo), the reopen the caller's.
  await ctx.view?.reopened?.();
  await ctx.setState({ status: 'active', ended: undefined, call_started_at: undefined }); // the next join starts this call's clock
  clearTimeout(ctx.endTimer); ctx.endTimer = null;
  ctx.endIntentAt = 0;
  ctx.acks?.stop();
  closeFloor(ctx);
  ctx.floor = null; ctx.floorRequests = []; ctx.floorClosed = false;
  ctx.humanTalkingAt = 0;
  ctx.bus.emit(by, 'REOPEN', 'session reopened; history kept');
  ctx.bus.push('floor', { kind: 'released', state: floorState(ctx) });
  ctx.bus.push('room', ctx.room());
  if (!ctx.serverStartedAt) syncHistory(ctx); // offline (conn-live reopen <folder>): no server listens for the push, B117
  void ctx.acks?.warm();
  return { ok: true, status: 'active' };
});

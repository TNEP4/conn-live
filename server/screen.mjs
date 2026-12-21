// B80 (11 Dec): Conn said the test list was "on the screen" when the human had just hidden the stage. Two causes: the host's
// "On screen" line named the stage's tab even with the stage closed, and no change of the view ever reached it before its
// next context refresh. Now one function says what he really sees, and a change is told to the voices as it happens: one
// quiet [SCREEN] item when his flipping around settles (SETTLE_MS), and at the latest when he starts or stops talking, so
// the reply that follows knows it.
export const SETTLE_MS = 500;

/** What the human sees, in a few words (no highlight: a presenter's slides would be a message each) */
export function screenLine(ctx) {
  let v; try { v = ctx.view?.get?.(); } catch { return ''; }
  if (!v?.layout) return '';
  const tab = v.stage?.tab;
  const panel = v.layout.panel !== 'hidden' ? v.panel?.tab || null : null;
  const side = panel ? `, the ${panel} panel beside it` : '';
  if (v.layout.stage === 'hidden') return `${panel ? `the ${panel} panel and the agents` : 'only the agents (Talk view)'}: no artifact is visible${tab ? ` (${tab} is the last one that was open; set_view shows it)` : ''}`;
  if (!tab) return `an empty stage${side}`;
  return `${tab}${v.stage.beside ? ` with ${v.stage.beside} beside it` : ''}${side}`;
}

export function createScreen(ctx) {
  let told = null; let timer = null; let duringReply = false;
  function flush() {
    clearTimeout(timer); timer = null;
    if (ctx.live?.() === false || ctx.hostThin || ctx.walk?.running?.()) return; // a walkthrough: the presenter's, told when it is over
    const line = screenLine(ctx);
    if (!line || line === told) { duringReply = false; return; }
    const first = told === null; told = line;
    if (first) { duringReply = false; return; } // its instructions say how the room opened
    const h = ctx.names?.human || 'the human';
    const late = duringReply ? ` ${h} changed it while you were speaking: if you just said something is on the screen that is not, do not repeat it.` : '';
    duringReply = false;
    try { ctx.inject(ctx.sysItem(`[SCREEN] ${h} sees now: ${line}.${late} Context only: do not comment on it.`), 'no', { to: 'all' }); } catch { /* a full inject queue: the next refresh has it */ }
  }
  ctx.bus.onEmit((e) => {
    if (e.tag === 'LAYOUT' && !e.data?.proposal) {
      if (ctx.rtState?.speaking || ctx.rtState?.responding) duringReply = true;
      ctx.memory?.refresh?.('screen', { now: true }); // and the note the next reply reads last says it at once (B104): it was half a second behind
      clearTimeout(timer); timer = setTimeout(flush, ctx.screenSettleMs ?? SETTLE_MS); timer.unref?.();
    } else if (timer && e.tag === 'VAD') flush(); // he starts or stops talking: the reply must know
    else if (e.tag === 'WALK' && (e.data?.status === 'done' || e.data?.status === 'stopped')) { clearTimeout(timer); timer = setTimeout(flush, 100); timer.unref?.(); }
  });
  told = screenLine(ctx) || null;
  return { flush, stop: () => clearTimeout(timer), told: () => told };
}

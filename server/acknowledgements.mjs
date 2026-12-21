// Prepared audio, never a model round trip on the human's turn. A late acknowledgement adds dead air of its own.
import crypto from 'node:crypto';
import { cannotAnswer } from './limits.mjs';
import { floorFree, floorState, giveFloor } from './floor.mjs';
import { ttsModelOf, ttsVoice } from './providers.mjs';
import { castRoom, castVoiceOf } from './voice-match.mjs';

export const ACK_LINES = ['On it.', 'Give me a second.', "I'll take a look."];
export const ACK_MS = 1000;

export function createAcknowledgements(ctx, { render, clone, issue }) {
  const cache = new Map(); const seen = new Set(); const positions = new Map();
  let generation = 0;
  const enabled = (p) => ctx.config.room?.ack !== false && p?.kind === 'agent' && !!p.voice && p.speak_aloud !== false && !p.revoked;
  // B226 review: what the line will really sound like: the model it resolves to (the default, a key fallback), the voice
  // that model gets (an agent's cast voice), its style, default tag and the room's respellings
  const signature = (p) => { const m = ttsModelOf(p.tts_model); return JSON.stringify([m, ttsVoice(m, castVoiceOf(ctx, p, m), [p.id, p.name]), p.tts_instructions || '', p.tts_tag || '', ctx.config.tts_pronounce || []]); };
  const ready = (p, text) => {
    const key = `${signature(p)}:${text}`;
    if (!cache.has(key)) {
      const name = `ack-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 24)}.mp3`;
      const work = (async () => await ctx.store.stat(`audio/${name}`) ? `/audio/${name}` : render(p.id, text, { name }))();
      cache.set(key, work);
      work.catch(() => { if (cache.get(key) === work) cache.delete(key); });
    }
    return cache.get(key);
  };
  // (B226: the room is cast first: room start, a reload, an agent joining, a reopen all come through here)
  const warm = () => { try { castRoom(ctx); } catch (e) { ctx.bus?.emit?.('system', 'ERROR', `voice casting: ${e.message}`); } return warmAll(); };
  const warmAll = () => Promise.allSettled(ctx.config.participants.filter(enabled).flatMap((p) => ACK_LINES.map((text) => ready(p, text))));
  const free = () => floorFree(ctx) && !ctx.rtState?.speaking && !floorState(ctx).requests.length && !ctx.sayChains?.size && !ctx.view?.get().pause;

  function acknowledge(task, turn, humanTurn = ctx.lastHuman) {
    const p = ctx.config.participants.find((x) => x.id === task.to);
    // B15 (10 Dec, Alpha said "On it." to a task nobody took): an agent whose session is offline never acknowledges (the
    // host says it is offline instead), and the line plays only once someone has the task (accepted or working)
    if (!turn || seen.has(turn) || task.private || task.offline || !enabled(p) || !ctx.live() || cannotAnswer(ctx, p.id)) return; // at its model limit: no "On it." (B40)
    seen.add(turn); if (seen.size > 1000) seen.delete(seen.values().next().value);
    const index = positions.get(p.id) || 0;
    positions.set(p.id, (index + 1) % ACK_LINES.length);
    const text = ACK_LINES[index]; const voice = signature(p); const epoch = generation;
    const deadline = Date.now() + ACK_MS;
    const valid = () => generation === epoch && ctx.lastHuman === humanTurn && Date.now() < deadline && enabled(p) && signature(p) === voice
      && ctx.config.participants.includes(p) && ['queued', 'accepted', 'working'].includes(task.status) && free();
    const taken = () => task.status === 'accepted' || task.status === 'working';
    if (!valid()) return;
    (async () => {
      let timer;
      try {
        const url = await Promise.race([ready(p, text), new Promise((resolve) => { timer = setTimeout(() => resolve(null), ACK_MS); timer.unref?.(); })]);
        if (!url || !valid()) return;
        const copy = await clone(url);
        while (!taken()) { if (!valid()) return; await new Promise((r) => { const w = setTimeout(r, 25); w.unref?.(); }); }
        if (!valid()) return;
        if (giveFloor(ctx, p.id, { by: p.id, auto: true, why: 'acknowledging the human' }) === false) return; // (B273: recording)
        issue(p.id, text, copy, { ack: true });
      } catch (e) {
        if (ctx.live() && generation === epoch) ctx.bus.emit('system', 'ERROR', `acknowledgement for ${p.name}: ${e.message}`);
      } finally { clearTimeout(timer); }
    })();
  }
  return { warm, acknowledge, stop: () => { generation += 1; } };
}

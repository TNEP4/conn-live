// Capability facts (contract v1.5): when what someone in the room can do changes (an agent added or removed, a write
// grant, a voice given, quiet mode, the agent door opened), the realtime voices get one short [ROOM] fact at once, as
// silent context. They refresh their instructions at the next settle anyway; the fact stops a stale claim in between
// ("Gemini can't edit", "Globex only chats"). Never spoken on its own (respond "no").
export function capabilityFact(ctx, text) {
  if (!text || !ctx.live?.()) return null;
  try {
    const id = ctx.inject(ctx.sysItem(`[ROOM] ${text}`), 'no', { to: 'all' });
    ctx.bus.emit('system', 'FACT', text, { data: { fact: text } });
    return id;
  } catch { return null; } // a full inject queue: the next instructions refresh carries it
}

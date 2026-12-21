// Review S14 (B176): a mention token shows its agent's tag (the name the roster has now), and the message it is sent in
// must name the same agent, or the server routes it to someone else or no one (a token pasted from another room keeps
// its old label). Pure, so the tests import it.

export type Named = { id: string; name: string; kind?: string };

/** the name a mention token stands for: the roster's name for its id, else the label it came with */
export function mentionName(id: string, label: string, roster: Named[]): string {
  return roster.find((m) => m.id === id && m.kind !== "human")?.name ?? label;
}

/** the composer's value as the text that is sent: a mention is "@" and the name it shows */
export function serializeTokens(value: (string | { type: string; value?: unknown; label: string })[], roster: Named[]): string {
  return value
    .map((seg) => (typeof seg === "string" ? seg : seg.type === "mention" ? `@${mentionName(String(seg.value), seg.label, roster)}` : seg.label))
    .join("")
    .trim();
}

// Unsaved doc edits that survive a reload (contract v1.2 gaps, 1). Pure: storage is passed in, so the logic is
// unit-tested in test/unit.test.mjs. One record per room and doc; the base version travels inside the record.

export type DocDraft = { v: 1; room: string; id: string; base: number; text: string; orig: string; at: number; rev: string };
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "conn-live:draft:";
export const MAX_AGE_MS = 14 * 24 * 3600_000;

export const draftKey = (room: string, id: string) => `${PREFIX}${encodeURIComponent(room)}:${encodeURIComponent(id)}`;

/** a short, stable fingerprint of a text (FNV-1a over UTF-16 units, plus the length) */
export function hashText(t: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193);
  return `${(h >>> 0).toString(36)}.${t.length}`;
}

function parse(raw: string | null, room: string, id: string): DocDraft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as DocDraft;
    if (d?.v !== 1 || d.room !== room || d.id !== id || !Number.isInteger(d.base) || typeof d.text !== "string" || typeof d.orig !== "string") return null;
    return d;
  } catch {
    return null;
  }
}

export function createDrafts(store: Storage | null | undefined, now: () => number = Date.now) {
  const safe = <T>(fn: () => T, fallback: T): T => {
    try {
      return store ? fn() : fallback;
    } catch {
      return fallback; // private mode, quota: drafts are best effort
    }
  };
  return {
    /** the stored draft for this doc, or null (and a draft that changes nothing is dropped) */
    load(room: string, id: string): DocDraft | null {
      const k = draftKey(room, id);
      const d = safe(() => parse(store!.getItem(k), room, id), null);
      if (d && hashText(d.text) === d.orig) {
        safe(() => store!.removeItem(k), undefined);
        return null;
      }
      return d;
    },
    /** stores the draft; returns its revision (false when storage failed) */
    save(room: string, id: string, draft: { base: number; text: string; orig: string }): string | false {
      const d: DocDraft = { v: 1, room, id, base: draft.base, text: draft.text, orig: draft.orig, at: now(), rev: Math.random().toString(36).slice(2, 10) };
      return safe<string | false>(() => (store!.setItem(draftKey(room, id), JSON.stringify(d)), d.rev), false);
    },
    /** drop the stored draft. With rev: only if it is still that revision (another tab may have stored a newer one);
     * rev null: this tab never stored or loaded one, nothing to drop */
    clear(room: string, id: string, rev?: string | null) {
      if (rev === null) return;
      const k = draftKey(room, id);
      safe(() => {
        if (rev !== undefined) {
          const cur = parse(store!.getItem(k), room, id);
          if (cur && cur.rev !== rev) return;
        }
        store!.removeItem(k);
      }, undefined);
    },
    /** drop drafts older than MAX_AGE_MS (any room); returns how many went */
    prune(): number {
      return safe(() => {
        const old: string[] = [];
        for (let i = 0; i < store!.length; i++) {
          const k = store!.key(i);
          if (!k?.startsWith(PREFIX)) continue;
          try {
            const d = JSON.parse(store!.getItem(k) || "null");
            if (!d || typeof d.at !== "number" || now() - d.at > MAX_AGE_MS) old.push(k);
          } catch {
            old.push(k);
          }
        }
        old.forEach((k) => store!.removeItem(k));
        return old.length;
      }, 0);
    },
  };
}

/** "14:32" today, else "3 Dec, 14:32" */
export function fmtDraftTime(at: number, now = Date.now()) {
  const d = new Date(at);
  const hm = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return new Date(now).toDateString() === d.toDateString() ? hm : `${d.toLocaleDateString([], { day: "numeric", month: "short" })}, ${hm}`;
}

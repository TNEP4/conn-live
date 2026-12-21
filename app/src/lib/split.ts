// Split view on the stage (9 Dec test): the focused artifact on the left (stage.tab), a second one on the right
// (stage.beside). The pure rules, mirrored from server/view.mjs so the app's optimistic view matches the server's:
// focusing the right-hand artifact swaps the panes, a beside equal to the focused artifact is no split, and asking for
// a beside with nothing focused makes it the stage. Pure: unit-tested from test/unit.test.mjs.

export type Stage = { tab?: string | null; highlight?: string | null; beside?: string | null; zoom?: string | null; text?: number };

export function splitAfterFocus(stage: Stage, target: string): Stage {
  const beside = stage.beside && stage.beside === target ? (stage.tab ?? null) : (stage.beside ?? null);
  return { ...stage, tab: target, highlight: null, ...(stage.zoom && stage.tab !== target ? { zoom: null } : {}), beside: beside && beside !== target ? beside : null };
}

export function splitWith(stage: Stage, beside: string | null): Stage {
  if (!beside) return { ...stage, beside: null };
  if (!stage.tab) return { ...stage, tab: beside, beside: null };
  return { ...stage, beside: beside === stage.tab ? null : beside };
}

/** What the stage shows: the left and right artifact ids, given the artifacts on it (a beside that is gone is no split). */
export function splitPanes(stage: Stage, ids: string[], fallback?: string | null): { left: string | null; right: string | null } {
  const left = stage.tab && ids.includes(stage.tab) ? stage.tab : (fallback ?? ids[ids.length - 1] ?? null);
  const right = stage.beside && stage.beside !== left && ids.includes(stage.beside) ? stage.beside : null;
  return { left, right };
}

// What has just left a list stays in it for the moment it takes to leave, in the place it had, so nothing around it is
// re-inserted and a leaving thing can turn round (an agent that drops out and comes straight back). Pure.
export type Kept<T> = { item: T; gone: boolean };

export function keepLeaving<T>(before: Kept<T>[], list: T[], id: (x: T) => string): Kept<T>[] {
  const now = new Set(list.map(id));
  const out: Kept<T>[] = list.map((item) => ({ item, gone: false }));
  before.forEach((k, i) => {
    if (now.has(id(k.item))) return;
    const left = before.slice(0, i).reverse().map((b) => out.findIndex((o) => id(o.item) === id(b.item))).find((at) => at >= 0) ?? -1;
    out.splice(left + 1, 0, { item: k.item, gone: true });
  });
  return out;
}

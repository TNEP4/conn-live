// Small text tidies for what people read (9 Dec Alpha room). Pure, no imports: unit-tested directly.

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A chat line as shown under its author's name: drops a repeat of that name at the start ("Alpha: ...",
 * "Alpha here: ..." under "Alpha") and the raw task id a delivery opens with ("**t5** ..."). People read the
 * ask, never the id.
 */
export function cleanChatText(text: string, name?: string): string {
  let s = text.replace(/^\*\*t\d+\*\*\s+/, "");
  if (name) {
    const re = new RegExp(`^(?:\\*\\*)?${esc(name)}(?:\\*\\*)?(?:\\s*:|\\s+here\\b\\s*[:,.!-]?)\\s*`, "i");
    const m = re.exec(s);
    if (m && s.length > m[0].length) {
      s = s.slice(m[0].length);
      s = s.charAt(0).toUpperCase() + s.slice(1);
    }
  }
  return s;
}

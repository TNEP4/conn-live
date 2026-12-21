// A participant's colour as TEXT, readable on the current theme (9 Dec: #0000ef on near-black). Orbs and fills keep
// the raw colour; anything that writes words in a participant colour goes through ink(). A known look (Claude, Alpha,
// Neon, Conn) has its own drawn text colour, the one under its orb.
import { useStore } from "./store";
import { readable } from "./contrast";
import { textOfHue } from "./orb-look";

export function useInk() {
  const dark = useStore((s) => s.dark);
  return (color: string | undefined) => (color && textOfHue(color, dark)) ?? readable(color, dark);
}

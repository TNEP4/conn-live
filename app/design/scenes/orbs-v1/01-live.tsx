import { useEffect, useState } from "react";
import { Call, MINUTE } from "./_shared";

export const meta = { title: "Live: the minute, playing", viewport: "monitor", description: "The four moments of the minute, playing in a loop, 6 seconds each. Direction B with Conn as a pearl. This one shows how a state melts into the next." };
export default function Frame() {
  const [i, set] = useState(0);
  useEffect(() => { document.documentElement.classList.add("dark"); const t = setInterval(() => set((n) => (n + 1) % MINUTE.length), 6000); return () => clearInterval(t); }, []);
  return <div className="dark relative h-screen w-screen overflow-hidden bg-[#08090c] text-foreground antialiased"><Call look="lit" moment={MINUTE[i]} pearl /></div>;
}

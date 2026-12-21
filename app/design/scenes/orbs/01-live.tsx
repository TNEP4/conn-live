import { useEffect, useState } from "react";
import { Call, MINUTE } from "./_shared";

export const meta = { title: "Live: a minute in the room", viewport: "monitor", description: "Four moments in a loop, 6 seconds each: you speak, Conn passes it on, Alpha speaks while the others work, Neon needs you." };
export default function Frame() {
  const [i, set] = useState(0);
  useEffect(() => { document.documentElement.classList.add("dark"); const t = setInterval(() => set((n) => (n + 1) % MINUTE.length), 6000); return () => clearInterval(t); }, []);
  return <div className="dark relative h-screen w-screen overflow-hidden bg-[#08090c] text-foreground antialiased"><Call moment={MINUTE[i]} /></div>;
}

import { useEffect, useState } from "react";
import type { TabState } from "@/lib/conn-mark";
import { ORB } from "@/lib/orb-look";
import { Tab } from "./_kit";

export const meta = { title: "The tab icon, in every state", viewport: "laptop", description: "The icon of the browser tab as the room changes, at the sizes a browser shows, in dark and light tab bars. B121: an agent speaking turns the whole tab orb into its own, inside and ring, and it glides back to Conn's blue." };
const S: { name: string; how: string; state: TabState }[] = [
  { name: "At rest", how: "The whole ball", state: { doing: "rest" } },
  { name: "Hearing you", how: "Green, like the orb", state: { doing: "hearing" } },
  { name: "Conn speaks", how: "A ring that beats", state: { doing: "speaking", voice: ORB.conn.hue } },
  { name: "Claude speaks", how: "Its own orb, ring and all", state: { doing: "speaking", voice: ORB.claude.hue } },
  { name: "Alpha speaks", how: "Its own orb", state: { doing: "speaking", voice: ORB.claude.hue } },
  { name: "Neon speaks", how: "Its own orb", state: { doing: "speaking", voice: ORB.gemini.hue } },
  { name: "Any agent speaks", how: "Its colour, as glass", state: { doing: "speaking", voice: "#1FA37A" } },
  { name: "Thinking", how: "A light goes round", state: { doing: "thinking" } },
  { name: "An agent needs you", how: "An amber dot", state: { doing: "rest", needs: true } },
  { name: "Speaking, and one needs you", how: "Its orb, the dot", state: { doing: "speaking", voice: ORB.gemini.hue, needs: true } },
  { name: "Paused or ended", how: "Grey", state: { doing: "away" } },
];
const TOUR = [0, 1, 7, 2, 0, 3, 0, 4, 5, 0, 6, 8, 9, 10];
function Bar({ light, state }: { light?: boolean; state: TabState }) {
  const on = light ? "bg-white text-[#1f2126]" : "bg-[#3b3d42] text-white";
  return (
    <div className={`flex h-[46px] items-end gap-1 rounded-t-xl px-3 ${light ? "bg-[#dee1e6] text-[#45484f]" : "bg-[#1f2023] text-white/70"}`}>
      <span className="flex h-[36px] w-[150px] items-center gap-2 px-3 text-[12.5px]"><span className="size-4 rounded-[4px] bg-current opacity-30" />Inbox</span>
      <span className={`flex h-[38px] w-[220px] items-center gap-2 rounded-t-lg px-3 text-[12.5px] ${on}`}><Tab state={state} />Pricing page - Conn Live</span>
      <span className="flex h-[36px] w-[150px] items-center gap-2 px-3 text-[12.5px]"><span className="size-4 rounded-full bg-current opacity-30" />Calendar</span>
    </div>
  );
}
export default function Frame() {
  const [i, next] = useState(0);
  useEffect(() => { const t = setTimeout(() => next((i + 1) % TOUR.length), 2000); return () => clearTimeout(t); }, [i]);
  const live = S[TOUR[i]];
  return (
    <div className="h-screen w-screen overflow-auto bg-[#0c0d10] text-white antialiased"><div className="min-w-[1280px] px-10 py-11">
      <h1 className="text-[32px] font-semibold tracking-tight">The tab icon, in every state</h1>
      <p className="mt-2 text-[16px] text-white/65">It follows the orb, also while you are in another tab.</p>
      <div className="mt-8 grid grid-cols-[84px_repeat(11,1fr)] items-center gap-y-1 text-center">
        <span />{S.map((s) => <div key={s.name}><p className="text-[14px] font-semibold leading-tight">{s.name}</p><p className="mt-1 text-[12.5px] leading-tight text-white/60">{s.how}</p></div>)}
        {[false, true].map((light) => [16, 32, 64].map((size) => (
          <div key={`${light}${size}`} className="contents">
            <span className="text-left text-[14px] tabular-nums text-white/60">{size === 64 ? "Enlarged" : `${size} px`}</span>
            {S.map((s, j) => <div key={s.name} className={`grid place-items-center ${light ? "bg-[#dee1e6]" : "bg-[#1f2023]"} ${size === 16 ? `h-[54px] ${j === 0 ? "rounded-tl-xl" : j === S.length - 1 ? "rounded-tr-xl" : ""} mt-4` : size === 32 ? "h-[58px]" : `h-[92px] ${j === 0 ? "rounded-bl-xl" : j === S.length - 1 ? "rounded-br-xl" : ""}`}`}><Tab state={s.state} size={size} px={size === 64 ? 128 : size * 2} /></div>)}
          </div>
        )))}
      </div>
      <div className="mt-9 flex items-end gap-8">
        <Bar state={live.state} /><Bar light state={live.state} />
        <p className="pb-2.5 text-[17px]"><span className="text-white/60">Now: </span>{live.name}</p>
      </div>
    </div></div>
  );
}

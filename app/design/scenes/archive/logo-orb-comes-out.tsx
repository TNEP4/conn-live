import { useEffect, useState } from "react";
import { LivingOrb } from "@/components/living-orb";
import { reduced } from "@/lib/motion";
import { Logo, Pick, type Choice } from "../logo/_live";

export const meta = { title: "Logo idea: the orb comes out of the logo", viewport: "laptop", description: "Retired 11 Dec: Nic keeps the orbs as they are." };

const STEPS: [string, string, number][] = [
  ["The room is closed", "Conn rests in the logo", 2600],
  ["You join", "It comes out to meet you", 2200],
  ["Conn speaks", "The logo keeps its place", 3600],
  ["The call ends", "It goes home", 3000],
];
const BALL = 230, HOME = { x: 52, y: 46, k: (36 * 0.6) / BALL }, OUT = { x: 720, y: 430, k: 1 };
export default function Frame() {
  const [choice, pick] = useState<Choice>("wakes"), [i, next] = useState(0);
  useEffect(() => { const t = setTimeout(() => next((i + 1) % STEPS.length), STEPS[i][2]); return () => clearTimeout(t); }, [i]);
  const out = i === 1 || i === 2, at = out ? OUT : HOME;
  return (
    <div className="dark relative h-screen w-screen overflow-hidden bg-[#08090c] text-white antialiased">
      <header className="absolute inset-x-0 top-0 flex h-[92px] items-center gap-3 pl-[34px]">
        <Logo choice={choice} awake={out} size={24} zoom={1.5} />
        <span className="text-[22px] tracking-tight"><b className="font-semibold">Conn</b> <span className="text-white/55">Live</span></span>
      </header>
      <div className="absolute left-0 top-0" style={{ width: BALL, height: BALL, transformOrigin: "0 0", transform: `translate(${at.x - (BALL * at.k) / 2}px, ${at.y - (BALL * at.k) / 2}px) scale(${at.k})`, opacity: out ? 1 : 0, transition: reduced() ? "none" : out ? "transform 900ms cubic-bezier(.22,.9,.24,1), opacity 160ms" : "transform 800ms cubic-bezier(.5,0,.2,1), opacity 180ms 640ms" }}>
        <LivingOrb who="conn" doing={i === 2 ? "speaking" : i === 1 ? "listening" : "rest"} size={BALL} />
      </div>
      <div className="absolute inset-x-0 top-[664px] text-center"><p className="text-[28px] font-semibold tracking-tight">{STEPS[i][0]}</p><p className="mt-1.5 text-[18px] text-white/65">{STEPS[i][1]}</p></div>
      <div className="absolute inset-x-0 bottom-9 flex justify-center"><Pick now={choice} pick={pick} /></div>
    </div>
  );
}

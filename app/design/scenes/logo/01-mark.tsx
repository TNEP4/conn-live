import type { MarkStyle } from "@/lib/conn-mark";
import { Mark } from "./_kit";

export const meta = { title: "The logo in the top bar", viewport: "laptop", description: "Three versions of the mark beside the name, at real size and enlarged, on dark and on light. 3 is in the app." };
const V: { n: MarkStyle; name: string; why: string }[] = [
  { n: 1, name: "Calm rings", why: "Conn at rest, in grey, with two of its lines. They breathe very slowly." },
  { n: 2, name: "Two orbits", why: "The same orb with the two paths it has while it thinks. More of a symbol, but busier beside a title." },
  { n: 3, name: "In colour", why: "Conn's own pale blue with one line. Closest to the big orb, and you can tell it is Conn anywhere. Your choice, and what the app shows now." },
];
const Name = ({ light }: { light?: boolean }) => <span className="text-[15px] tracking-tight"><b className="font-semibold">Conn</b> <span className={light ? "text-black/50" : "text-white/55"}>Live</span></span>;
export default () => (
  <div className="h-screen w-screen bg-[#0c0d10] px-14 py-12 text-white antialiased">
    <h1 className="text-[32px] font-semibold tracking-tight">The logo in the top bar</h1>
    <p className="mt-2 text-[16px] text-white/65">At real size in the bar, then enlarged. They all move, very gently.</p>
    <div className="mt-9 space-y-6">
      {V.map((v) => (
        <div key={v.n} className="grid grid-cols-[44px_1fr_1fr_330px] items-center gap-6">
          <span className={`grid size-11 place-items-center rounded-full text-[20px] font-semibold ${v.n === 3 ? "bg-white text-black" : "bg-white/10"}`}>{v.n}</span>
          {[false, true].map((light) => (
            <div key={String(light)} className={`flex h-[200px] items-center justify-between rounded-2xl px-8 ${light ? "bg-white text-[#14161c]" : "border border-white/10 bg-[#08090c]"}`}>
              <span className="flex items-center gap-2"><Mark style={v.n} light={light} /><Name light={light} /></span>
              <Mark style={v.n} light={light} zoom={6} />
            </div>
          ))}
          <div><p className="text-[19px] font-semibold">{v.name}</p><p className="mt-1.5 text-[15px] leading-relaxed text-white/70">{v.why}</p></div>
        </div>
      ))}
    </div>
  </div>
);

import type { ReactNode } from "react";
import { Logo, type Choice } from "./_live";

export const meta = { title: "Away from the room", viewport: "laptop", description: "Where the big orb is not there to help: an invitation, a shared document, a notification. Examples, not built." };

const Word = ({ light, size = 15 }: { light?: boolean; size?: number }) => <span className="tracking-tight" style={{ fontSize: size }}><b className="font-semibold">Conn</b> <span className={light ? "text-black/55" : "text-white/60"}>Live</span></span>;
const Cell = ({ light, children }: { light?: boolean; children: ReactNode }) => <div className={`relative h-[256px] overflow-hidden rounded-2xl ${light ? "bg-white text-[#14161c]" : "border border-white/10 bg-[#08090c]"}`}>{children}</div>;
const ROWS: [Choice, string, string][] = [["calm", "1", "Grey"], ["colour", "3", "In colour"]];
export default () => (
  <div className="h-screen w-screen bg-[#0c0d10] px-14 py-11 text-white antialiased">
    <h1 className="text-[32px] font-semibold tracking-tight">Away from the room</h1>
    <p className="mt-2 text-[16px] text-white/65">Here the big orb is not on screen, so the logo has to be Conn by itself.</p>
    <div className="mt-8 grid grid-cols-[92px_repeat(3,1fr)] gap-x-5 gap-y-5">
      <span />{["An invitation", "A shared document", "A notification, during a call"].map((h) => <p key={h} className="text-[16px] font-semibold">{h}</p>)}
      {ROWS.map(([c, tag, name]) => (
        <div key={c} className="contents">
          <div className="self-center"><p className="text-[30px] font-semibold">{tag}</p><p className="text-[15px] text-white/65">{name}</p></div>
          <Cell><div className="grid h-full place-items-center"><div className="flex flex-col items-center gap-2"><Logo choice={c} zoom={4} /><Word size={21} /><p className="text-[14px] text-white/65">Nic is waiting for you in a room</p></div></div></Cell>
          <Cell light><div className="flex items-center gap-2 border-b border-black/10 px-5 py-3.5"><Logo choice={c} light /><Word light /></div><div className="px-5 pt-5"><p className="text-[18px] font-semibold">Pricing page</p><p className="mt-1.5 text-[14px] leading-relaxed text-black/70">The yearly price comes first. The trial stays at fourteen days, with no card.</p></div></Cell>
          <Cell><div className="absolute inset-0 bg-gradient-to-br from-[#31405f] to-[#6b4a63]" /><div className="absolute inset-x-5 top-6 flex items-center gap-3 rounded-2xl bg-[#1d1f26]/90 p-3.5"><Logo choice={c} zoom={1.75} /><div><p className="text-[14px] font-semibold">Alpha needs you</p><p className="text-[14px] text-white/75">Which price goes first?</p></div></div></Cell>
        </div>
      ))}
    </div>
    <p className="mt-7 text-[17px] text-white/75"><b className="font-semibold text-white">1 + 3</b> follows the rule everywhere: grey when Conn is away, in colour when Conn is in a call. So grey on the document, in colour on the other two.</p>
  </div>
);

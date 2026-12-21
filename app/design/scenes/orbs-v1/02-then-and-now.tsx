import { Crop, Page } from "./_shared";
import first from "../../assets/orbs/first-version-8-dec.png";
import today from "../../assets/orbs/today-10-dec.png";

export const meta = { title: "The first version, today, and B", viewport: "monitor", description: "The first crew orbs (8 Dec), what ships today, and direction B with the pearl Conn." };
export default () => (
  <Page title="The first version, today, and the new one">
    <div className="mt-12 grid grid-cols-3 gap-7">
      <div>
        <p className="mb-4 text-[20px] font-semibold">First version, 8 December</p>
        <div className="h-[600px] overflow-hidden rounded-[18px] bg-[#0c0e13]"><img src={first} alt="The first crew orbs" className="size-full object-cover" /></div>
        <p className="mt-5 text-[17px] leading-snug text-foreground/65">Warm and alive. But each orb glowed about as much as the next, so it was hard to see who mattered.</p>
      </div>
      <div>
        <p className="mb-4 text-[20px] font-semibold">Today</p>
        <div className="relative h-[600px] overflow-hidden rounded-[18px] bg-[#08090c]"><img src={today} alt="Today's dotted orbs" className="absolute inset-0 size-full object-contain" /></div>
        <p className="mt-5 text-[17px] leading-snug text-foreground/65">Calm. But the logos sit in a corner badge, the dots look cold, and Conn's letter is the loudest thing on screen.</p>
      </div>
      <div>
        <p className="mb-4 text-[20px] font-semibold">New, direction B</p>
        <Crop width={568} height={600} scale={0.36} top={-328} look="lit" pearl />
        <p className="mt-5 text-[17px] leading-snug text-foreground/65">The glass and the rings are back, the logo is in the middle, and brightness says who to look at.</p>
      </div>
    </div>
  </Page>
);

// The orbs of this board ARE the app's (11 Dec): what moves here moves in the room.
// The boards also show two made-up agents, Alpha and Neon: they wear the looks any agent gets from its colour (Alpha)
// and from its engine (Neon, on Gemini), so a board can say who="alpha" where the app would pass a look.
import { LabelledOrb as AppLabelledOrb, LivingOrb as AppLivingOrb, type LivingOrbProps } from "@/components/living-orb";
import { LOOK, lookOf, type Look, type OrbWho as AppWho } from "@/lib/orb-look";

export * from "@/components/living-orb";
export { ORB } from "@/lib/orb-look";

const DEMO = { alpha: lookOf("letter:A", "#3F62FF"), neon: LOOK.gemini } as const;
export type OrbWho = AppWho | keyof typeof DEMO;
const look = <T extends OrbWho | Look | undefined>(w: T) => (typeof w === "string" && w in DEMO ? DEMO[w as keyof typeof DEMO] : w) as AppWho | Look;

type Props = Omit<LivingOrbProps, "who" | "tint"> & { who: OrbWho | Look; tint?: OrbWho | Look };
export const LivingOrb = ({ who, tint, ...o }: Props) => <AppLivingOrb {...o} who={look(who)} tint={tint === undefined ? undefined : look(tint)} />;

type LabelledProps = Parameters<typeof AppLabelledOrb>[0];
const NAME: Record<keyof typeof DEMO, string> = { alpha: "Alpha", neon: "Neon" };
export const LabelledOrb = ({ who, tint, ...o }: Omit<LabelledProps, "who" | "tint"> & { who: OrbWho; tint?: OrbWho }) => (
  <AppLabelledOrb {...o} who={look(who)} tint={tint === undefined ? undefined : look(tint)} name={o.name ?? NAME[who as keyof typeof DEMO]} />
);

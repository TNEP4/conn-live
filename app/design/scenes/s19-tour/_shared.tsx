// what the three frames share: Test 7 at 17:57, Alpha waiting on slide 7 of 23, Neon working on a panel note
import { task, doing } from "../../harness/room";

export const TOUR = { id: "w2", by: "alpha", at: 6, n: 41, slide: 7, slides: 23, deck: "na-deck", status: "waiting" as const, pace: "wait" as const, title: "Non-Alpha parents - the walkthrough" };
export const BUSY = {
  floorHolder: "alpha",
  walkthrough: TOUR,
  agentStatus: { neon: doing("thinking", "where parents hesitate before sharing") },
  tasks: [task({ id: "t4", to: "neon", ask: "Panel prep: where parents might hesitate before sharing a referral link" })],
};
/** the pointer over the stage (CSS :hover cannot be set from a script): what it reveals, revealed */
export const Hovered = () => <style>{`[data-reveal="hover"] { opacity: 1 !important; }`}</style>;

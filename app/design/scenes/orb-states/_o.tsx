// The default room screen: the real app, orbs only (no stage, no panel), in one state.
import { Room, says, doing, task, type RoomProps } from "../../harness/room";
import type { RoomDials } from "@/lib/room-mode";

export { says, doing, task };
export const W: RoomDials = { floor: "working", recording: false };
export const P: RoomDials = { floor: "presentation", recording: false };
export const PR: RoomDials = { floor: "presentation", recording: true };
export const PN: RoomDials = { floor: "panel", recording: false };

export function O({ dials = W, state, ...p }: RoomProps & { dials?: RoomDials }) {
  const s = (typeof state === "function" ? undefined : state) || {};
  return <Room orb="full" stage="hidden" panel="hidden" {...p} state={{ roomMode: dials, ...s }} />;
}

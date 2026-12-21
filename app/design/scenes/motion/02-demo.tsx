import { Room } from "../../harness/room";
import { useDemo } from "./_play";

export const meta = { title: "A short tour, on its own", viewport: "laptop-tall", description: "Every kind of move in forty seconds, with a line that says what you see. It starts again by itself." };

export default function Frame() {
  const now = useDemo(true);
  return (
    <div className="h-dvh overflow-hidden bg-background text-foreground [&_.h-dvh]:!h-[900px]">
      <Room loose />
      <div className="relative z-[100] grid h-[calc(100dvh-900px)] place-items-center border-t-2 border-foreground/15 bg-muted/40 text-[21px] font-medium">{now || "Starting"}</div>
    </div>
  );
}

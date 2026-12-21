import { O } from "./_o";

export const meta = { title: "Ready (before Join)", viewport: "laptop", description: "The room is open, nobody has joined; the mic is off." };

export default () => <O conn="ready" state={{ startedAt: undefined, control: "free" }} />;

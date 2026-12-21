import { Room } from "../../harness/room";

export const meta = { title: "The microphone is blocked", viewport: "laptop" };

export default () => <Room conn="ready" state={{ connError: "The browser blocked the microphone. Allow it in the address bar, then press Join.", startedAt: undefined }} />;

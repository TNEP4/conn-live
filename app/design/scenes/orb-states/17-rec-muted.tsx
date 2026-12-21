import { O, PR } from "./_o";

export const meta = { title: "Recording, muted", viewport: "laptop", description: "Recording on, Nic muted." };

export default () => <O dials={PR} state={{ muted: true, speakingId: "alpha", directorTalking: true, agentBusy: true, floorHolder: "alpha" }} />;

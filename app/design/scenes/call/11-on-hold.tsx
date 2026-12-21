import { Room, doing } from "../../harness/room";

export const meta = { title: "On hold", viewport: "laptop", description: "Pause: nobody speaks and the microphone is off. Agents keep working." };

export default () => <Room state={{ held: true, directorStatus: doing("writing", "the plan descriptions") }} />;

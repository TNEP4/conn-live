import { Room, says } from "../../harness/room";

export const meta = { title: "B227: the caption alone, its speaker larger", viewport: "laptop", description: "Test 5, 13:43:06: no line above the current caption any more. The speaker's orb and name are larger (30 px, 16 px type) with more air under them, so the caption area reads as one balanced block." };

export default () => <Room state={{ speakingId: "director", directorTalking: true, agentBusy: true, floorHolder: "director", turns: [says("human", "In terms of the model and then the names for each.", true), says("director", "Here is the cast. Conn runs on Gemini Live One. I speak as Elio, Alpha as the British storyteller.")] }} />;

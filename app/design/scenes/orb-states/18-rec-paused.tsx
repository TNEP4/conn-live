import { O, PR } from "./_o";

export const meta = { title: "Recording, paused", viewport: "laptop", description: "Recording on, the room on hold." };

export default () => <O dials={PR} state={{ held: true, floorHolder: "alpha" }} />;

import { O, P } from "./_o";

export const meta = { title: "Presentation, paused", viewport: "laptop", description: "The presentation is on hold." };

export default () => <O dials={P} state={{ held: true, floorHolder: "alpha" }} />;

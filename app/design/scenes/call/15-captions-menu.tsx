import { Room } from "../../harness/room";

export const meta = { title: "Whose captions show", viewport: "laptop", description: "Right-click Captions: everyone, just you, or just the agents." };

export default () => <Room then={(ui) => ui.menu("[data-captions-menu] button, [data-captions-menu]")} />;

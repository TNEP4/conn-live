import { Room } from "../../harness/room";

export const meta = { title: "Mention someone", viewport: "laptop", description: "Type @ to hand something to one of them." };

export default () => <Room panel="open" panelTab="chat" then={(ui) => ui.keys("[aria-label='Message']", "@")} />;

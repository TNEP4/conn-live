import { Room } from "../../harness/room";

export const meta = { title: "Call and chat", viewport: "laptop", description: "The call with the chat beside it." };

export default () => <Room panel="open" panelTab="chat" />;

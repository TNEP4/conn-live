import { Room } from "../../harness/room";

export const meta = { title: "Phone: the chat", viewport: "mobile" };

export default () => <Room then={(ui) => ui.click(/^Chat/)} />;

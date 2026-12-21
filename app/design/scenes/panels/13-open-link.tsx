import { Room } from "../../harness/room";
import { promptLink } from "@/lib/links";

export const meta = { title: "Opening a link", viewport: "laptop", description: "A link from the chat asks where to open." };

export default () => <Room panel="open" panelTab="chat" then={async () => { promptLink("https://en.wikipedia.org/wiki/Pricing", "Pricing, Wikipedia"); }} />;

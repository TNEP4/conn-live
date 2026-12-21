import { Room, says } from "../../harness/room";

export const meta = { title: "You are speaking", viewport: "laptop", description: "Your words appear while you talk. The crew listens." };

export default () => <Room state={{ humanTalking: true, turns: [{ ...says("human", ""), interim: "What if the page opened on the yearly price, and the monthly one was a small" }] }} />;

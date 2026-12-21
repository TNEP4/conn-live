import { O, says } from "./_o";

export const meta = { title: "You are speaking", viewport: "laptop", description: "Nic talks; the room listens." };

export default () => <O state={{ humanTalking: true, turns: [says("human", "Can we put the yearly price first?")] }} />;

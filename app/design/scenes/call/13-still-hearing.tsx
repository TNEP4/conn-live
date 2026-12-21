import { Room, says } from "../../harness/room";

export const meta = { title: "Still hearing you", viewport: "laptop", description: "After fifteen seconds of open speech, Done lets you end your turn by hand." };

export default () => <Room timers={{ 15000: 30 }} state={{ humanTalking: true, turns: [{ ...says("human", ""), interim: "and then the other thing is that people on the team plan would want to" }] }} />;

import { O, says } from "./_m";

export const meta = { title: "Still hearing you today", viewport: "laptop", description: "Before. After 15 s of your voice: a line under Conn, \"Still hearing you\", and a Done button." };

export default () => <O timers={{ 15000: 30 }} state={{ humanTalking: true, turns: [{ ...says("human", ""), interim: "and then the other thing is that people on the team plan would want to" }] }} />;

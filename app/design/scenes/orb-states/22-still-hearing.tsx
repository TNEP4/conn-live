import { O, says } from "./_o";

export const meta = { title: "Still hearing you: Done", viewport: "laptop", description: "S22: after 15 s of your voice, a Done at the end of your words." };

export default () => <O timers={{ 15000: 30 }} state={{ humanTalking: true, turns: [{ ...says("human", ""), interim: "and then the other thing is that people on the team plan would want to" }] }} />;

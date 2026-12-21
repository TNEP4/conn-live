import { Room } from "../../harness/room";

export const meta = { title: "B195: a burst from one agent is one still bubble", viewport: "laptop", description: "Seven lines from Neon in under two seconds, pushed as the server pushes them: the first stays where it was placed, the rest count as +6 (all in the chat, where its click goes). No unread dot on the orb and no count on the chat's buttons (B199)." };

const LINES = ["Three plans read best on the pricing page.", "Pro sits in the middle.", "Yearly first.", "The trial stays at 14 days.", "No card at sign-up.", "Team gets its own row.", "That is all seven."];
const now = Date.now();

export default () => <Room pushes={LINES.map((text, i) => ({ id: `burst-${i}`, who: "neon", via: "chat", time: new Date(now + i * 250).toISOString(), text }))} />;

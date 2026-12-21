import { Room } from "../../harness/room";
import { openSoon } from "./_open";

export const meta = { title: "B233: the speech models, three makers", viewport: "panel-scroll", description: "The director's speech model: Gemini, ElevenLabs and OpenAI side by side, each with its maker's mark; the voice under it wears its avatar." };

export default () => <Room orb="mini" panel="full" panelTab="settings" state={() => (openSoon(/^OpenAI mini TTS/), {})} />;

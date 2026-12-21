import { Room } from "../../harness/room";
import { openSoon } from "./_open";

export const meta = { title: "B233: each model with its maker's mark", viewport: "panel-tall", description: "Test 5, 14:04:48: every model picker shows the maker's real mark beside each model: OpenAI, Google Gemini, ElevenLabs (and Claude for the research model). The closed field wears it too." };

export default () => (
  <Room
    orb="mini"
    panel="full"
    panelTab="settings"
    state={() => (openSoon(/^gpt-realtime-2\.1$/), {})}
  />
);

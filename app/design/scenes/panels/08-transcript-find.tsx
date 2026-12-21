import { Room } from "../../harness/room";

export const meta = { title: "Find in the transcript", viewport: "laptop", description: "Search, clean up the hesitations, copy, download." };

export default () => <Room panel="open" panelTab="transcript" then={async (ui) => { await ui.wait(300); await ui.type("[aria-label='Find in transcript']", "yearly"); }} />;

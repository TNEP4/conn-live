import { Room } from "../../harness/room";

export const meta = { title: "Add an agent from another machine", viewport: "panel-scroll", description: "Name it, pick what it runs and what it may read." };

export default () => <Room orb="mini" panel="full" panelTab="settings" then={async (ui) => { await ui.wait(400); await ui.click(/^(Add|Connect)/); }} />;

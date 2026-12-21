import { setState } from "@/lib/store";
import { O } from "./_o";

export const meta = { title: "The clock, opened by Conn", viewport: "laptop", description: "S23 B306: anyone opens the clock (ui.set clock); panel while recording says the agents wait." };

export default () => <O dials={{ floor: "panel", recording: true }} then={async () => setState({ clockOpen: true })} />;

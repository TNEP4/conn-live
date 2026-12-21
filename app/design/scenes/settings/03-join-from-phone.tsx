import { Room } from "../../harness/room";

export const meta = { title: "Join from your phone", viewport: "laptop", description: "Scan the code, or type it. Valid for five minutes." };

export default () => <Room tailnet state={{ joinPhoneOpen: true }} />;

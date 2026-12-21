import { Room } from "../../harness/room";

export const meta = { title: "Conn is quiet", viewport: "laptop", description: "Conn listens and speaks only when you name it." };

export default () => <Room state={{ quiet: true }} />;

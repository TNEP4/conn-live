// Self-host Excalidraw's fonts (except the 12 MB CJK Xiaolai set, which falls back to the CDN)
// so the board renders offline. Runs before dev and build; output is public/fonts (gitignored).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = path.join(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
const dst = path.join(root, "public/fonts");
if (!fs.existsSync(src)) process.exit(0);
fs.mkdirSync(dst, { recursive: true });
for (const family of fs.readdirSync(src)) {
  if (family === "Xiaolai") continue;
  fs.cpSync(path.join(src, family), path.join(dst, family), { recursive: true });
}

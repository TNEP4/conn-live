// The app's still icons, drawn by the orb's own code (B103): Conn speaking, on the room's dark ground. Run it when the orb
// changes: `npm --prefix app run icons`. It writes public/icon.svg, icon-192, icon-512, apple-touch-icon, and the icon a
// tab shows before the app is there (index.html). The living tab icon is src/components/conn-mark.tsx.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(path.join(APP, "..", "package.json"))("playwright-core");
const cache = path.join(os.homedir(), "Library/Caches/ms-playwright");
const newest = () => fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse().map((d) => path.join(cache, d, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")).find((f) => fs.existsSync(f));

const entry = path.join(APP, "src/icons-entry.ts");
const out = await build({
  root: APP, configFile: path.join(APP, "vite.config.ts"), logLevel: "warn",
  plugins: [{ name: "icons", resolveId: (id) => (id === entry ? id : null), load: (id) => (id === entry ? `import { OrbSim } from "@/components/living-orb"; import { LOOK } from "@/lib/orb-look"; import { tabGlass } from "@/lib/conn-mark"; Object.assign(globalThis, { OrbSim, LOOK, tabGlass });` : null) }],
  build: { write: false, minify: false, lib: { entry, formats: ["iife"], name: "icons" } },
});
const code = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk").code;

const browser = await chromium.launch({ executablePath: process.env.CHROME || newest() });
const page = await browser.newPage();
await page.setContent("<canvas></canvas>");
await page.evaluate(() => { globalThis.process = { env: { NODE_ENV: "production" } }; });
await page.addScriptTag({ content: code });
const { png, lines, wob, paint, glass } = await page.evaluate(() => {
  const BG = "#0c0c10";
  // Conn speaking, at a moment when its rings are open: the orb at its most itself
  const sim = new OrbSim({ who: LOOK.conn, doing: "speaking", light: false, mark: false, rest: "lines", away: "seat" }, 5);
  sim.hear = () => 0.24;
  for (let i = 0; i < 600; i++) sim.step(1 / 60);
  sim.sounds = []; // whole rings only: a still has no sound on its way
  for (let i = 0; i < 4; i++) sim.now[`l${i}.w`] *= 2.4; // on a home screen the orb is a centimetre wide: bolder lines
  const draw = (S, share, ground) => {
    const cv = document.createElement("canvas"), g = cv.getContext("2d"), orb = document.createElement("canvas");
    cv.width = cv.height = orb.width = orb.height = S;
    sim.draw(orb.getContext("2d"), S, S * share, 1);
    if (ground) { g.fillStyle = BG; g.fillRect(0, 0, S, S); }
    g.drawImage(orb, 0, 0);
    return cv.toDataURL("image/png");
  };
  // round masks cut a tenth off each side: the rings stay inside it
  const png = { "icon-192.png": draw(192, 0.27, true), "icon-512.png": draw(512, 0.27, true), "apple-touch-icon.png": draw(180, 0.29, true) };
  const lines = [0, 1, 2, 3].map((i) => Object.fromEntries(["r", "amp", "a", "w"].map((k) => [k, sim.now[`l${i}.${k}`]])));
  return { png, lines, wob: sim.wob, paint: LOOK.conn.paint, glass: tabGlass() };
});
await browser.close();
const bytes = (url) => Buffer.from(url.split(",")[1], "base64");
for (const [name, url] of Object.entries(png)) fs.writeFileSync(path.join(APP, "public", name), bytes(url));

// the same orb as shapes: its glass, the light its far edge gives back, and its four lines, by the same formula
const n1 = (x) => Math.round(x * 10) / 10;
const ball = (R, stops, alt) => `<defs><radialGradient id="b" gradientUnits="userSpaceOnUse" cx="256" cy="256" r="${n1(R * 1.02)}" fx="${n1(256 - R * 0.32)}" fy="${n1(256 - R * 0.4)}">${stops.map((c, i) => `<stop offset="${[0, 0.36, 0.74, 1][i]}" stop-color="${c}"/>`).join("")}</radialGradient><radialGradient id="e" gradientUnits="userSpaceOnUse" cx="${n1(256 + R * 0.3)}" cy="${n1(256 + R * 0.82)}" r="${n1(R * 0.8)}"><stop offset="0" stop-color="${alt}" stop-opacity=".7"/><stop offset="1" stop-color="${alt}" stop-opacity="0"/></radialGradient></defs><circle cx="256" cy="256" r="${n1(R)}" fill="url(#b)"/><circle cx="256" cy="256" r="${n1(R)}" fill="url(#e)"/>`;
const R = 512 * 0.27;
const rings = lines.map((l, i) => {
  const f = i % 3, pts = Array.from({ length: 72 }, (_, j) => {
    const th = (j / 72) * Math.PI * 2, w = Math.sin(th * (3 + f) + wob * (1.45 + f * 0.22)) * 0.6 + Math.sin(th * (5 + f) - wob * (2.3 - f * 0.3)) * 0.4, q = R * l.r * (1 + l.amp * w);
    return `${n1(256 + Math.cos(th) * q)} ${n1(256 + Math.sin(th) * q)}`;
  });
  return `<path d="M${pts.join("L")}Z" fill="none" stroke="${paint.hue}" stroke-opacity="${Math.round(l.a * 100) / 100}" stroke-width="${n1(R * 0.015 * l.w)}" stroke-linejoin="round"/>`;
}).join("");
fs.writeFileSync(path.join(APP, "public/icon.svg"), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#0c0c10"/>${ball(R, glass.stops, glass.alt)}${rings}</svg>\n`);
const tab = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${ball(512 * 0.46, glass.stops, glass.alt)}</svg>`)}`;
const html = path.join(APP, "index.html");
fs.writeFileSync(html, fs.readFileSync(html, "utf8").replace(/<link rel="icon"[^>]*>/, `<link rel="icon" href="${tab}" />`));
console.log(Object.keys(png).join(", "), "icon.svg, index.html");

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

// The Conn Live server serves app/dist at "/". In dev, Vite proxies the server's routes.
const target = `http://localhost:${process.env.CONN_LIVE_PORT || 4477}`;
const proxy = Object.fromEntries(["/api", "/artifacts", "/attachments", "/audio"].map((p) => [p, { target, changeOrigin: true }]));
// `conn-live dev` passes the session token; the dev page carries it like the page the server serves (dev only,
// so a build never bakes a token in)
const token = process.env.CONN_LIVE_TOKEN;
const injectToken: Plugin = {
  name: "conn-live-token",
  apply: "serve",
  transformIndexHtml: (html) =>
    token && /^[\w-]+$/.test(token) ? html.replace("</head>", `<meta name="conn-live-token" content="${token}"><script>window.__CONN_LIVE__={token:${JSON.stringify(token)}}</script></head>`) : html,
};

export default defineConfig({
  base: "/",
  plugins: [react(), tailwindcss(), injectToken],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { proxy },
  preview: { proxy },
  build: { outDir: "dist", emptyOutDir: true, chunkSizeWarningLimit: 4000 },
});

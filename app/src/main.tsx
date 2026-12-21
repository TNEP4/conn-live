import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./App";
import { boot } from "./lib/live";

// a rebuild while this tab is open: lazy chunks (board, diagrams, Markdown) from the old build are gone, so
// reload once instead of failing (the room state comes back from the server)
addEventListener("vite:preloadError", () => {
  if (sessionStorage.getItem("conn-live:reloaded") === "1") return;
  sessionStorage.setItem("conn-live:reloaded", "1");
  location.reload();
});
addEventListener("load", () => setTimeout(() => sessionStorage.removeItem("conn-live:reloaded"), 10000));

void boot();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The app reports its own errors to the room (client.error -> a BUG event), so the scorecard can count UI bugs.
// One report per distinct message, at most 30 per tab.
const reported = new Set<string>();
function reportError(kind: "error" | "rejection", message: string, source?: string) {
  const key = `${kind}:${message}`;
  if (!message || reported.has(key) || reported.size >= 30) return;
  reported.add(key);
  import("./lib/api").then(({ doAction }) => doAction("client.error", { kind, message: message.slice(0, 500), ...(source ? { source: source.slice(0, 200) } : {}) })).catch(() => {});
}
addEventListener("error", (e) => {
  // a failed resource load (img/script) has no message; the preload reload above handles lost chunks
  if (!(e instanceof ErrorEvent) || !e.message) return;
  reportError("error", e.message, e.filename ? `${e.filename.split("/").pop()}:${e.lineno}` : undefined);
});
addEventListener("unhandledrejection", (e) => {
  const r = e.reason as { message?: string } | string | undefined;
  reportError("rejection", typeof r === "string" ? r : r?.message || String(r));
});

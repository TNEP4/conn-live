// marver config - OPTIONAL. Delete this file and everything still works on defaults.
// Theme lives in design/theme.css (it imports your app's real stylesheet) - not here.
// Sharp edges (native Node TS import): erasable syntax only (no enums/namespaces),
// relative imports need extensions, tsconfig paths are ignored here.
export default {
  // The canvas's name for people - the app's tab and Home card, the sidebar, the published
  // gate. Write the product's real name ("TMS Broker", not "tms-broker").
  name: "Conn Live",
  // Its logo: the product's real mark, a repo-relative SVG, PNG or ICO. Unset, the first of
  // design/logo.svg|png, public/logo.svg|png, public/favicon.svg|png|ico; else Marver's mark.
  logo: "design/logo.svg",
  mode: "studio",
  // One sentence on what this product is and for whom. It lands in design/manifest.json
  // as the project's description - the first thing a new agent session reads.
  description: "Conn Live: a voice-first room where one person works with a live host and several agents. These frames run the real app.",
  // Device widths for frames and the Devices view. Rename, retune, add your own, or uncomment tv.
  // Each may carry a label (40 characters) and an icon: a glyph - mobile, tablet, laptop, monitor,
  // tv, watch, desktop, ereader; "-landscape" turns it - or a repo-relative .svg (paths and shapes
  // only, 32 KB). Without them both come from the name: "ipad-landscape" shows as "iPad landscape".
  viewports: {
    mobile: { width: 390, height: 844 },
    tablet: { width: 768, height: 1024 },
    laptop: { width: 1440, height: 900 },
    monitor: { width: 1920, height: 1080 },
    // the app at laptop size with a strip of buttons under it
    "laptop-tall": { width: 1440, height: 1010, label: "Laptop and buttons", icon: "laptop" },
    // a whole settings page at once, for review
    "panel-scroll": { width: 900, height: 2560, label: "Panel, full scroll", icon: "laptop" },
    "panel-tall": { width: 900, height: 1180, label: "Panel", icon: "laptop" },
    "phone-scroll": { width: 390, height: 2740, label: "Phone, full scroll", icon: "mobile" },
    // tv: { width: 3840, height: 2160 },
    // "ipad-landscape": { width: 1180, height: 820, label: "iPad landscape", icon: "tablet-landscape" },
  },
  themes: ["light", "dark"],
  // A port of its own. Without one, `marver dev` takes a free slot (localhost:4805-4824),
  // usually the same one next time - `npx marver ls` lists the canvases running and their links.
  // port: 5300,
  // Canvas zoom feel: 1 = default, 1.2 = 20% faster, 0.8 = 20% slower.
  // zoomSpeed: 1,
  // Live Jam - tag @marver in a canvas comment and this agent picks the job up, edits the
  // real frame, and replies in the thread. Detected at init; change the agent if it named
  // the wrong tool, raise concurrency for more frames at once, `jam: false` to turn it off.
  jam: { agent: "claude", concurrency: 6 },
  // Publishing (`marver build` + `marver serve`): gate identity + branding footer.
  // The gate wears name and logo above; share.name / share.logo still work beneath them.
  // branding is the small "Powered by Marver.design" line under the gate. Marver is
  // free, and that line is how it spreads - we'd love it if you leave it on, but it
  // is yours to remove, no strings: share: { branding: false }.
  // share: { name: "My App", logo: "design/logo.svg", branding: true },
}

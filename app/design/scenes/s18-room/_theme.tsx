// the frame's theme, as the canvas sets it (data-theme or color-scheme on <html>), for frames that draw outside <Room>
import { useEffect, useState } from "react";

const isDark = () => {
  const r = document.documentElement;
  const t = r.dataset.theme || r.style.colorScheme;
  return t ? t.includes("dark") : matchMedia("(prefers-color-scheme: dark)").matches;
};
export function useFrameDark() {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const o = new MutationObserver(() => setDark(isDark()));
    o.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
    return () => o.disconnect();
  }, []);
  return dark;
}

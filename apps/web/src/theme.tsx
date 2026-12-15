import { useState } from "react";
import { Moon, Sun } from "lucide-react";

export type Theme = "dark" | "light";
const KEY = "heapstash.theme";

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function setTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(KEY, theme); } catch { /* storage unavailable: choice lasts for this page only */ }
}

export function ThemeToggle({ withLabel = false }: { withLabel?: boolean }) {
  const [theme, set] = useState<Theme>(currentTheme);
  const next: Theme = theme === "dark" ? "light" : "dark";
  const label = `Switch to ${next} theme`;
  const Icon = theme === "dark" ? Sun : Moon;
  return (
    <button type="button" className={withLabel ? "btn btn-quiet btn-block left" : "icon-btn"} aria-label={label} title={label}
      onClick={() => { setTheme(next); set(next); }}>
      <Icon size={16} aria-hidden />{withLabel && <span aria-hidden>{theme === "dark" ? "Light theme" : "Dark theme"}</span>}
    </button>
  );
}

/** Theme preference: dark | light | system. Stored in localStorage. */
import { readStorage, writeStorage } from "./safeStorage";

export type ThemeMode = "dark" | "light" | "system";

const KEY = "kin_theme";

export function getThemeMode(): ThemeMode {
  const v = readStorage("local", KEY);
  return v === "light" || v === "dark" || v === "system" ? v : "dark";
}

export function applyTheme(mode: ThemeMode): void {
  const root = document.documentElement;
  const light =
    mode === "light" ||
    (mode === "system" && window.matchMedia("(prefers-color-scheme: light)").matches);
  root.classList.toggle("light", light);
  root.classList.toggle("dark", !light);
  root.setAttribute("data-theme", light ? "light" : "dark");
  applyThemeColor();
}

/** `--kin-page` -> the `theme-color` meta. No-ops outside a browser document. */
function applyThemeColor(): void {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const page = getComputedStyle(document.documentElement).getPropertyValue("--kin-page").trim();
  if (page) meta.setAttribute("content", page);
}

export function setThemeMode(mode: ThemeMode): void {
  writeStorage("local", KEY, mode);
  applyTheme(mode);
}

/** Call once at boot. */
export function initTheme(): void {
  applyTheme(getThemeMode());
  // Keep system theme in sync without full remount flicker.
  try {
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => {
      if (getThemeMode() === "system") applyTheme("system");
    };
    mq.addEventListener("change", onChange);
  } catch {
    // ignore
  }
}

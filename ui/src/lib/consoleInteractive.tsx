import { useEffect } from "react";

export function markConsoleInteractive(): void {
  try {
    window.kinDesktop?.markConsoleInteractive?.();
  } catch {
    // A measurement is a courtesy; the console never depends on it.
  }
}

export function ConsoleReady(): null {
  useEffect(() => {
    markConsoleInteractive();
  }, []);
  return null;
}

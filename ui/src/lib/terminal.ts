export const MIN_TERMINAL_HEIGHT = 180;
export const DEFAULT_TERMINAL_HEIGHT = 320;
export const MAX_TERMINAL_VIEWPORT_RATIO = 0.7;

export function maxTerminalHeight(viewportHeight: number): number {
  return Math.max(MIN_TERMINAL_HEIGHT, Math.floor(viewportHeight * MAX_TERMINAL_VIEWPORT_RATIO));
}

export function clampTerminalHeight(height: number, viewportHeight: number): number {
  return Math.max(MIN_TERMINAL_HEIGHT, Math.min(height, maxTerminalHeight(viewportHeight)));
}

export function isTerminalToggle(e: KeyboardEvent): boolean {
  if (e.repeat) return false;
  return e.ctrlKey && !e.metaKey && e.code === "Backquote";
}

export function parseTerminalHeight(storedValue: string | null, viewportHeight: number): number {
  if (!storedValue) {
    return clampTerminalHeight(DEFAULT_TERMINAL_HEIGHT, viewportHeight);
  }

  const parsed = Number(storedValue);
  if (!Number.isFinite(parsed)) {
    return clampTerminalHeight(DEFAULT_TERMINAL_HEIGHT, viewportHeight);
  }
  return clampTerminalHeight(parsed, viewportHeight);
}

export function contextCwd(selectedTaskCwd: string | undefined, draftCwd: string): string {
  if (selectedTaskCwd) return selectedTaskCwd;
  return draftCwd;
}

export function localTerminalCwd(
  task: { cwd?: string; executing_device_id?: string } | null | undefined,
  runsElsewhere: boolean,
  draftCwd: string,
): string {
  return contextCwd(runsElsewhere ? undefined : task?.cwd, draftCwd);
}

/** A route-derived cwd supersedes a folder chosen only for the terminal panel. */
export function effectiveTerminalCwd(routeCwd: string, panelOverride: string | null): string {
  return routeCwd || panelOverride || "";
}

export function terminalSocketURL(
  protocol: string,
  host: string,
  sessionId: string,
  token: string,
): string {
  const wsProtocol = protocol === "https:" ? "wss:" : "ws:";
  const encodedSessionId = encodeURIComponent(sessionId);
  const encodedToken = encodeURIComponent(token);
  return `${wsProtocol}//${host}/api/terminal/sessions/${encodedSessionId}/ws?token=${encodedToken}`;
}

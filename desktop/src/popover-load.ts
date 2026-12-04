export type PopoverLoadState = {
  /** `webContents.getURL()`: the live page's URL, after its own replaceState. */
  currentURL: string;
  /** True once the last load reached `did-finish-load`. */
  loaded: boolean;
  /** The token the last load was started with; null when none was. */
  loadedToken: string | null;
  /** The token the daemon has now. */
  token: string | null;
};

export function popoverNeedsLoad(
  trayURL: string,
  state: PopoverLoadState,
): boolean {
  if (!state.loaded) return true;
  if (!sameRoute(state.currentURL, trayURL)) return true;
  return (state.loadedToken ?? null) !== (state.token ?? null);
}

export function sameRoute(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    return (
      left.origin === right.origin &&
      trimTrailingSlash(left.pathname) === trimTrailingSlash(right.pathname)
    );
  } catch {
    return false;
  }
}

function trimTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

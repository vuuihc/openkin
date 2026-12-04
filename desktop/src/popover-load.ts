export type PopoverLoadState = {
  currentURL: string;
  loaded: boolean;
  loadedToken: string | null;
  token: string | null;
};

export function popoverNeedsLoad(trayURL: string, state: PopoverLoadState): boolean {
  return !state.loaded || !sameRoute(state.currentURL, trayURL) || (state.loadedToken ?? null) !== (state.token ?? null);
}

export function sameRoute(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.origin === right.origin && trimSlash(left.pathname) === trimSlash(right.pathname);
  } catch {
    return false;
  }
}

const trimSlash = (path: string) => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);

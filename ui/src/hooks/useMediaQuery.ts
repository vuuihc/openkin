import { useCallback, useSyncExternalStore } from "react";

export function useMediaQuery(query: string, fallback: boolean): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return () => {};
      }
      const media = window.matchMedia(query);
      if (media.addEventListener) media.addEventListener("change", onChange);
      else media.addListener?.(onChange);
      return () => {
        if (media.removeEventListener) media.removeEventListener("change", onChange);
        else media.removeListener?.(onChange);
      };
    },
    [query],
  );
  const getSnapshot = useCallback(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return fallback;
    }
    return window.matchMedia(query).matches;
  }, [query, fallback]);
  return useSyncExternalStore(subscribe, getSnapshot, () => fallback);
}

export function useCoarsePointer(): boolean {
  return useMediaQuery("(pointer: coarse)", false);
}

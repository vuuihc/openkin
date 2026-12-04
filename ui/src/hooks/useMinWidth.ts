import { useMediaQuery } from "./useMediaQuery";

export function useMinWidth(px: number, fallback = true): boolean {
  return useMediaQuery(`(min-width: ${px}px)`, fallback);
}

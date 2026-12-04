import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";

export function useFindSeed(active: boolean): string | undefined {
  const [params, setParams] = useSearchParams();
  const raw = active ? params.get("find") : null;
  const seed = raw && raw.trim() ? raw : undefined;

  useEffect(() => {
    if (!seed) return;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("find");
        return next;
      },
      { replace: true },
    );
  }, [seed, setParams]);

  return seed;
}

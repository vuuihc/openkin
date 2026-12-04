import { useEffect, useState } from "react";
import { previewRoutine } from "../api/client";

/** How long the form waits after an edit before asking the daemon. */
const ROUTINE_PREVIEW_DELAY_MS = 250;

export function useRoutinePreview(
  payload: string,
  fetchPreview: (recurrence: string) => Promise<{ next_due_at: number }> = previewRoutine,
  delayMs: number = ROUTINE_PREVIEW_DELAY_MS,
): number | null {
  const [nextDueAt, setNextDueAt] = useState<number | null>(null);

  useEffect(() => {
    if (!payload) {
      setNextDueAt(null);
      return;
    }
    setNextDueAt(null);
    let live = true;
    const timer = setTimeout(() => {
      fetchPreview(payload)
        .then((p) => {
          if (live) setNextDueAt(p.next_due_at);
        })
        .catch(() => {
          if (live) setNextDueAt(null);
        });
    }, delayMs);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [payload, fetchPreview, delayMs]);

  return nextDueAt;
}

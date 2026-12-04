import { useCallback, useRef, useState } from "react";
import { decideApproval } from "../api/client";
import { liveResources } from "../api/liveResources";
import { useT } from "../i18n/react";
import { clearDeliveredNotification } from "../lib/nativePush";
import { useAppStore } from "../store/appStore";

export type PendingDecision = "approved" | "denied";

export function useApprovalDecision(fallbackKey = "needsYou.decisionFailed") {
  const tr = useT();
  const pushToast = useAppStore((s) => s.pushToast);
  const [busy, setBusy] = useState<Record<string, PendingDecision>>({});
  const inFlight = useRef<Set<string>>(new Set());

  const decide = useCallback(
    async (id: string, decision: PendingDecision) => {
      if (inFlight.current.has(id)) return null;
      inFlight.current.add(id);
      setBusy((b) => ({ ...b, [id]: decision }));
      try {
        const updated = await decideApproval(id, decision);
        liveResources.applyMessage({ kind: "approval_update", data: updated });
        clearDeliveredNotification("approval", id);
        return updated;
      } catch (e) {
        pushToast(e instanceof Error ? e.message : tr(fallbackKey), "error");
        void liveResources.refreshPending();
        return null;
      } finally {
        inFlight.current.delete(id);
        setBusy((b) => {
          const next = { ...b };
          delete next[id];
          return next;
        });
      }
    },
    [fallbackKey, pushToast, tr],
  );

  return { busy, decide };
}

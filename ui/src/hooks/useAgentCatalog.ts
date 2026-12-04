import { useCallback, useEffect, useRef, useState } from "react";
import { listAgents, type AgentInfo } from "../api/client";
import { useAppStore } from "../store/appStore";

export function useAgentCatalog(): {
  /** The agents this console can offer, as last read. */
  catalog: AgentInfo[];
  /** Re-read the catalog after an import finished (or one happened elsewhere). */
  refresh: () => Promise<void>;
} {
  const wsStatus = useAppStore((s) => s.wsStatus);
  const [catalog, setCatalog] = useState<AgentInfo[]>([]);
  const request = useRef(0);
  const inFlight = useRef(false);
  const queued = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlight.current) {
      queued.current = true;
      return;
    }
    inFlight.current = true;
    try {
      const seq = ++request.current;
      try {
        const next = await listAgents();
        if (seq === request.current) setCatalog(next);
      } catch {
      }
    } finally {
      inFlight.current = false;
      if (queued.current) {
        queued.current = false;
        void refresh();
      }
    }
  }, []);

  useEffect(() => {
    if (wsStatus === "disconnected") return;
    void refresh();
    const onChange = () => void refresh();
    window.addEventListener("kin:agent-sessions-changed", onChange);
    return () => window.removeEventListener("kin:agent-sessions-changed", onChange);
  }, [refresh, wsStatus]);

  return { catalog, refresh };
}

import { useEffect, useState } from "react";
import { getSettings } from "../api/client";
import { AGENT_ROLES_CHANGED_EVENT, parseAgentRoles, type AgentRole } from "../lib/agentRoles";

export function useAgentRoles(): AgentRole[] | null {
  const [roles, setRoles] = useState<AgentRole[] | null>(null);

  useEffect(() => {
    let live = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      getSettings()
        .then((settings) => {
          if (live && mine === seq) setRoles(parseAgentRoles(settings.agent_roles));
        })
        .catch(() => undefined);
    };
    load();
    window.addEventListener(AGENT_ROLES_CHANGED_EVENT, load);
    return () => {
      live = false;
      window.removeEventListener(AGENT_ROLES_CHANGED_EVENT, load);
    };
  }, []);

  return roles;
}

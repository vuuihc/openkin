import type { AgentInfo } from "../api/client";
import { agentFamily, collapseAgentVariants } from "./agentFamilies";

/** UI presentation state for the full agent catalog. */
export type AgentCatalogState =
  "native" | "generic" | "verifying" | "not_installed" | "unavailable";

export const CATALOG_LIMIT = 10;

/** True when the agent declares Kin-native approval/tool capabilities. */
export function isNativeAgent(a: AgentInfo): boolean {
  const caps = a.capabilities ?? [];
  return (
    caps.includes("approvals") ||
    caps.includes("tools") ||
    caps.includes("orchestrate") ||
    a.kind === "builtin" ||
    a.id === "kin"
  );
}

/** Classify an agent for four-state catalog rendering. */
export function agentCatalogState(a: AgentInfo): AgentCatalogState {
  if (a.available) {
    return isNativeAgent(a) ? "native" : "generic";
  }
  if (a.installed) {
    const reason = (a.reason ?? "").toLowerCase();
    if (
      reason.includes("verification") ||
      reason.includes("verifying") ||
      reason.includes("smoke test")
    ) {
      return "verifying";
    }
    return "unavailable";
  }
  return "not_installed";
}

export type DiscoveredStatus = "notInCatalog" | "notConnected";

export function discoveredStatus(a: AgentInfo): DiscoveredStatus {
  return a.installed && a.available ? "notInCatalog" : "notConnected";
}

/** Agents that can host/run a task right now. */
export function runnableAgents(agents: AgentInfo[]): AgentInfo[] {
  return agents.filter((a) => a.available);
}

/** Sort catalog: runnable first, then installed, then name; the default leads. */
export function sortAgentCatalog(agents: AgentInfo[]): AgentInfo[] {
  return [...agents].sort((a, b) => {
    if (a.default !== b.default) return a.default ? -1 : 1;
    const score = (x: AgentInfo) => {
      if (x.available) return 0;
      if (x.installed) return 1;
      return 2;
    };
    const d = score(a) - score(b);
    if (d !== 0) return d;
    return a.name.localeCompare(b.name);
  });
}

function isCatalogProduct(a: AgentInfo, laddersPresent: boolean): boolean {
  if (a.kind === "builtin" || a.id === "kin") return true;
  return laddersPresent ? a.permission_modes !== undefined : a.available;
}

export function catalogProducts(agents: AgentInfo[]): AgentInfo[] {
  const laddersPresent = agents.some((a) => a.permission_modes !== undefined);
  return agents.filter((a) => isCatalogProduct(a, laddersPresent));
}

export function seedCatalogFamilies(agents: AgentInfo[], limit = CATALOG_LIMIT): string[] {
  return sortAgentCatalog(collapseAgentVariants(catalogProducts(agents)))
    .slice(0, limit)
    .map((a) => agentFamily(a.id, a.family));
}

export type AgentCatalogPlan = {
  /** Connected products, one family each, in the order the console stored them. */
  connected: AgentInfo[];
  /** Installed products that are not connected: what "查看" offers to add. */
  discovered: AgentInfo[];
  /** True when no further product fits. */
  full: boolean;
  missing: string[];
};

export function planAgentCatalog(
  agents: AgentInfo[],
  connectedFamilies: readonly string[],
  limit = CATALOG_LIMIT,
): AgentCatalogPlan {
  const laddersPresent = agents.some((a) => a.permission_modes !== undefined);
  const byFamily = new Map<string, AgentInfo[]>();
  for (const agent of agents) {
    const family = agentFamily(agent.id, agent.family);
    const rows = byFamily.get(family);
    if (rows) rows.push(agent);
    else byFamily.set(family, [agent]);
  }

  const requested: string[] = [];
  for (const raw of connectedFamilies) {
    const family = agentFamily(raw);
    if (family && !requested.includes(family)) requested.push(family);
  }

  const kept = requested.slice(0, limit);
  const connected: AgentInfo[] = [];
  const missing: string[] = requested.slice(limit);
  for (const family of kept) {
    const best = collapseAgentVariants(byFamily.get(family) ?? [])[0];
    if (best) connected.push(best);
    else missing.push(family);
  }

  const connectedSet = new Set(requested);
  const discovered: AgentInfo[] = [];
  for (const [family, rows] of byFamily) {
    if (connectedSet.has(family)) continue;
    const best = collapseAgentVariants(rows)[0];
    if (!best) continue;
    if (!best.installed || !isCatalogProduct(best, laddersPresent)) continue;
    discovered.push(best);
  }
  discovered.sort((a, b) => a.name.localeCompare(b.name));

  return { connected, discovered, full: requested.length >= limit, missing };
}

/** Open an external install URL in a new browser tab. */
export function openInstallURL(url: string | undefined): void {
  if (!url) return;
  try {
    window.open(url, "_blank", "noopener,noreferrer");
  } catch {
    // ignore
  }
}

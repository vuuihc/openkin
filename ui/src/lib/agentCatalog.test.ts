import { describe, expect, it } from "vitest";
import type { AgentInfo } from "../api/client";
import {
  agentCatalogState,
  CATALOG_LIMIT,
  catalogProducts,
  discoveredStatus,
  isNativeAgent,
  planAgentCatalog,
  runnableAgents,
  seedCatalogFamilies,
  sortAgentCatalog,
} from "./agentCatalog";

const agent = (p: Partial<AgentInfo> & Pick<AgentInfo, "id" | "name">): AgentInfo => ({
  installed: false,
  available: false,
  default: false,
  model_list_source: "none",
  model_list_status: "unavailable",
  ...p,
});
const product = (p: Partial<AgentInfo> & Pick<AgentInfo, "id" | "name">): AgentInfo =>
  agent({ installed: true, permission_modes: ["default"], ...p });

describe("agentCatalogState & discoveredStatus", () => {
  it.each([
    [agent({ id: "claude-code", name: "Claude Code", available: true, installed: true, capabilities: ["run", "approvals", "tools"] }), "native", true],
    [agent({ id: "gemini-cli", name: "Gemini CLI", available: true, installed: true, kind: "cli", capabilities: ["run"] }), "generic", false],
    [agent({ id: "pi", name: "Pi", installed: true, reason: "detected; awaiting Kin maintainer smoke test before enabling" }), "verifying", false],
    [agent({ id: "cursor", name: "Cursor", install_url: "https://cursor.com" }), "not_installed", false],
  ])("classifies %o -> %s", (a, state, native) => {
    expect(agentCatalogState(a)).toBe(state);
    expect(isNativeAgent(a)).toBe(native);
  });

  it("reports discoveredStatus for runnable vs unrunnable agents", () => {
    expect(discoveredStatus(agent({ id: "claude-code", name: "Claude Code", installed: true, available: true }))).toBe("notInCatalog");
    expect(discoveredStatus(agent({ id: "claude-code", name: "Claude Code", installed: true }))).toBe("notConnected");
    expect(discoveredStatus(agent({ id: "claude-code", name: "Claude Code" }))).toBe("notConnected");
  });
});

describe("catalogProducts, seedCatalogFamilies, planAgentCatalog & sorting", () => {
  it("separates hostable products from sightings and seeds one family per product up to CATALOG_LIMIT", () => {
    const cursor = agent({ id: "cursor", name: "Cursor", installed: true, reason: "no CLI" });
    expect(
      catalogProducts([
        product({ id: "claude-code", name: "Claude Code", available: true }),
        cursor,
      ]).map((a) => a.id),
    ).toEqual(["claude-code"]);

    // Legacy fallback when daemon predates permission_modes ladder
    expect(
      catalogProducts([
        agent({ id: "claude-code", name: "Claude Code", installed: true, available: true }),
        agent({ id: "gemini-cli", name: "Gemini CLI", installed: true, reason: "smoke failed" }),
        agent({ id: "cursor", name: "Cursor", installed: true }),
      ]).map((a) => a.id),
    ).toEqual(["claude-code"]);

    const seeded = seedCatalogFamilies([
      product({ id: "claude-code", name: "Claude Code", available: true }),
      product({ id: "claude-acp", name: "Claude Code (ACP)", available: true }),
      product({ id: "agent-0", name: "Agent 0" }),
      cursor,
    ]);
    expect(seeded).toEqual(["claude", "agent-0"]);

    const twelve = Array.from({ length: 12 }, (_, i) => product({ id: `agent-${i}`, name: `Agent ${i}` }));
    expect(seedCatalogFamilies(twelve)).toHaveLength(CATALOG_LIMIT);
  });

  it("plans connected, discovered, missing slots and enforces CATALOG_LIMIT", () => {
    const plan = planAgentCatalog(
      [
        product({ id: "codex", name: "Codex", available: true }),
        product({ id: "claude-code", name: "Claude Code", available: true }),
        product({ id: "gemini-cli", name: "Gemini CLI", available: true }),
        agent({ id: "cursor", name: "Cursor", installed: true }),
        product({ id: "goose", name: "Goose", installed: false, available: false }),
      ],
      ["claude", "codex"],
      CATALOG_LIMIT,
    );
    expect(plan.connected.map((a) => a.id)).toEqual(["claude-code", "codex"]);
    expect(plan.discovered.map((a) => a.id)).toEqual(["gemini-cli"]);
    expect(plan.full).toBe(false);
    expect(plan.missing).toEqual([]);

    for (const count of [9, 10]) {
      const list = Array.from({ length: count }, (_, i) => product({ id: `agent-${i}`, name: `Agent ${i}`, available: true }));
      const capped = planAgentCatalog(list, [...list.map((a) => a.id), "vanished"], CATALOG_LIMIT);
      expect(capped.connected).toHaveLength(count);
      expect(capped.full).toBe(true);
      expect(capped.missing).toEqual(["vanished"]);
    }
  });

  it("filters runnableAgents and sorts default > runnable > verifying > not_installed", () => {
    const list = [
      agent({ id: "cursor", name: "Cursor", installed: false }),
      agent({ id: "gemini-cli", name: "Gemini", available: true, installed: true }),
      agent({ id: "pi", name: "Pi", installed: true, reason: "awaiting smoke test" }),
      agent({ id: "claude-code", name: "Claude Code", default: true }),
    ];
    expect(runnableAgents(list).map((a) => a.id)).toEqual(["gemini-cli"]);
    expect(sortAgentCatalog(list).map((a) => a.id)).toEqual(["claude-code", "gemini-cli", "pi", "cursor"]);
  });
});

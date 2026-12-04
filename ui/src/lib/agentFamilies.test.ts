import { describe, expect, it } from "vitest";
import { agentFamily, agentTransport, collapseAgentVariants } from "./agentFamilies";

describe("agentFamilies", () => {
  it.each([
    ["claude-code", undefined, "claude"],
    ["claude-acp", undefined, "claude"],
    ["codex-acp", undefined, "codex"],
    ["pi-acp", undefined, "pi"],
    ["gemini", undefined, "gemini"],
    ["whatever", "Named", "named"],
  ])("agentFamily(%s, %s) -> %s", (id, explicit, want) => {
    expect(agentFamily(id, explicit)).toBe(want);
  });

  it.each([
    ["claude-acp", undefined, undefined, "acp"],
    ["claude-code", undefined, "cli", "native"],
    ["gemini", undefined, "cli", "cli"],
    ["kin", undefined, "builtin", "native"],
    ["x", "acp", undefined, "acp"],
  ] as const)("agentTransport(%s) -> %s", (id, explicit, kind, want) => {
    expect(agentTransport(id, explicit, kind)).toBe(want);
  });

  it("collapses variants per family preferring available, then installed, then native transport", () => {
    expect(collapseAgentVariants([{ id: "claude-acp", available: true }, { id: "claude-code", available: true }, { id: "codex", available: true }]).map((a) => a.id)).toEqual([
      "claude-code",
      "codex",
    ]);
    expect(collapseAgentVariants([{ id: "claude-code", available: false }, { id: "claude-acp", available: true }]).map((a) => a.id)).toEqual([
      "claude-acp",
    ]);
    expect(
      collapseAgentVariants([{ id: "claude-code", available: false, installed: false }, { id: "claude-acp", available: false, installed: true }]).map(
        (a) => a.id,
      ),
    ).toEqual(["claude-acp"]);
    const distinct = [{ id: "codex", available: true }, { id: "grok", available: true }, { id: "gemini", available: false }];
    expect(collapseAgentVariants(distinct)).toEqual(distinct);
  });
});

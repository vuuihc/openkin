import { describe, expect, it } from "vitest";
import { agentAvatarMeta, parseAgentDirective } from "./agentMention";

const AGENTS = ["kin", "claude-code", "codex", "grok"];

describe("agentMention", () => {
  it("parses valid mentions/aliases/models and ignores unknown agents or path-like prefixes", () => {
    const dir = parseAgentDirective("@codex fix the tests", AGENTS);
    expect(dir.agent).toBe("codex");
    expect(dir.steps.map((s) => s.instruction)).toEqual(["fix the tests"]);

    expect(parseAgentDirective("@claude review", AGENTS).agent).toBe("claude-code");
    expect(parseAgentDirective("@codex, please fix", AGENTS).agent).toBe("codex");
    expect(parseAgentDirective("ask @codex.", AGENTS).agent).toBe("codex");
    expect(parseAgentDirective("@codex[gpt-5] fix", AGENTS).steps[0]!.model).toBe("gpt-5");
    expect(parseAgentDirective("@someone look at this", AGENTS)).toMatchObject({ steps: [], prompt: "@someone look at this" });

    for (const p of ["@claude-code/notes.md x", "@codex/main.go x", "@kin/api/handler.go x", "@codex.go x", "@grok[1].txt"]) {
      const plan = parseAgentDirective(p, AGENTS);
      expect([plan.steps, plan.multi], p).toEqual([[], false]);
    }
  });

  it("assigns brand blue to kin and monochrome chrome to external agents", () => {
    expect(agentAvatarMeta("kin").className).toContain("bg-kin-blue");
    for (const id of ["claude-code", "codex", "droid", "workbuddy", "trae", "doubao", "zcode", "custom-agent"]) {
      const cls = agentAvatarMeta(id).className;
      expect(cls).not.toContain("bg-kin-agent-");
      expect(cls).toContain("bg-[var(--kin-fill-strong)]");
      expect(cls).toContain("text-kin-secondary");
    }
  });
});

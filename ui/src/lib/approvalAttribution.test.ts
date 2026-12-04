import { describe, expect, it } from "vitest";
import { approvalViaLabel, formatApprovalAttribution } from "./approvalAttribution";

const tr = (key: string, vars?: Record<string, string | number>) => {
  if (key === "needsYou.fromWorker") return `From worker ${vars?.agent}`;
  if (key === "needsYou.step") return `step ${vars?.n}`;
  if (key === "needsYou.execution") return `execution ${vars?.id}`;
  return key;
};

const viaTr = (key: string, vars?: Record<string, string | number>) => {
  if (key === "approval.viaMcp") return `Decided via ${vars?.client}`;
  if (key === "approval.viaOther") return `Decided via ${vars?.via}`;
  const table: Record<string, string> = {
    "approval.decidedFallback": "Decided",
    "approval.viaWeb": "Decided online",
    "approval.viaTimeout": "Decided by timeout",
    "approval.viaInterrupt": "Denied when the run stopped",
    "approval.viaDisconnected": "Decided when the device disconnected",
    "approval.viaA2A": "Decided through an agent connection",
    "approval.viaPhone": "Decided on a paired phone",
    "approval.viaMcpUnknown": "Decided via an MCP client",
  };
  return table[key] ?? key;
};

describe("formatApprovalAttribution", () => {
  it("formats worker attribution with step and short execution id, falling back to host task", () => {
    const worker = formatApprovalAttribution(
      { execution_agent: "codex", execution_step: 2, execution_id: "01EXECLONGID0000000001", task_agent: "kin", task_title: "Investigate" },
      tr,
    );
    expect(worker).toContain("From worker codex");
    expect(worker).toContain("step 2");
    expect(worker).toContain("execution 01EXECLO…");
    expect(worker).toContain("Investigate");

    expect(formatApprovalAttribution({ task_agent: "claude-code", task_title: "Legacy" }, tr)).toBe("claude-code · Legacy");
    expect(
      formatApprovalAttribution(
        { execution_agent: "claude-code", execution_step: 0, execution_id: "01HOSTEXEC000000000001", task_agent: "claude-code", task_title: "T" },
        tr,
      ),
    ).toBe("claude-code · T");
  });
});

describe("approvalViaLabel", () => {
  it.each([
    ["web", "Decided online"],
    ["timeout", "Decided by timeout"],
    ["interrupt", "Denied when the run stopped"],
    ["device_disconnected", "Decided when the device disconnected"],
    ["a2a", "Decided through an agent connection"],
    ["mcp:Claude Desktop", "Decided via Claude Desktop"],
    ["mcp:", "Decided via an MCP client"],
    ["mcp", "Decided via an MCP client"],
    ["ios:node-7f3a", "Decided on a paired phone"],
    ["ios", "Decided on a paired phone"],
    ["future-client", "Decided via future-client"],
    ["", "Decided"],
    ["   ", "Decided"],
  ])("approvalViaLabel(%j) -> %s", (via, want) => {
    expect(approvalViaLabel(via, viaTr)).toBe(want);
  });
});

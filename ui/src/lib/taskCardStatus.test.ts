import { describe, expect, it } from "vitest";
import { taskCardStatusView } from "./taskCardStatus";

describe("taskCardStatusView", () => {
  it.each([
    ["running", false, { tone: "running", labelKey: "task.statusRunning", animated: true }],
    ["queued", false, { tone: "running", labelKey: "task.statusQueued", animated: true }],
    ["retrying", false, { tone: "running", labelKey: "task.statusRetrying", animated: true }],
    ["waiting_approval", false, { tone: "approval", labelKey: "task.statusWaitingApproval", animated: false }],
    ["waiting_input", false, { tone: "approval", labelKey: "task.statusWaitingInput", animated: false }],
    ["succeeded", false, { tone: "completed", labelKey: "task.statusCompleted" }],
    ["failed", false, { tone: "failed", labelKey: "task.statusFailed" }],
    ["canceled", false, { tone: "canceled", labelKey: "task.statusCanceled", dotClass: "bg-kin-muted", iconClass: "text-kin-muted" }],
    ["running", true, { tone: "stale", labelKey: "task.statusLastSeen", animated: false }],
  ] as const)("maps %s (degraded=%s)", (status, degraded, want) => {
    expect(taskCardStatusView(status, degraded)).toMatchObject(want);
  });
});

import { describe, expect, it } from "vitest";
import type { Approval } from "../api/client";
import { floatingApprovals } from "./floatingApprovals";

const approval = (id: string, task_id: string): Approval =>
  ({ id, task_id, kind: "tool", payload: {}, decision: "pending", created_at: 1 }) as Approval;
const waiting = [approval("a1", "task-1"), approval("a2", "task-2"), approval("a3", "task-1")];

describe("floatingApprovals", () => {
  it("excludes only visibleTaskId, suppresses on inbox, and does not mutate input", () => {
    const input = [...waiting];
    expect(floatingApprovals(input, { visibleTaskId: null }).map((a) => a.id)).toEqual(["a1", "a2", "a3"]);
    expect(floatingApprovals(input, { visibleTaskId: "task-1" }).map((a) => a.id)).toEqual(["a2"]);
    expect(floatingApprovals(input, { visibleTaskId: "task-9" })).toHaveLength(3);
    expect(floatingApprovals(input, { visibleTaskId: null, onInbox: true })).toEqual([]);
    expect(floatingApprovals(input, { visibleTaskId: "task-9", onInbox: true })).toEqual([]);
    expect(input).toHaveLength(3);
  });
});

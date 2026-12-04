import { describe, expect, it } from "vitest";
import type { Approval, UserQuestion } from "../api/client";
import { pendingCountsByTask } from "./pendingCounts";

const approval = (id: string, task_id: string): Approval =>
  ({ id, task_id, kind: "tool", payload: {}, decision: "pending", created_at: 1 }) as Approval;
const question = (id: string, task_id: string): UserQuestion =>
  ({ id, task_id, payload: {}, status: "pending", created_at: 1 }) as unknown as UserQuestion;

describe("pendingCountsByTask", () => {
  it("groups approval/question counts per non-empty task id", () => {
    const counts = pendingCountsByTask({
      approvals: [approval("a1", "task-1"), approval("a2", "task-2"), approval("a3", "task-1"), approval("a4", "")],
      questions: [question("q1", "task-1")],
    });
    expect(counts.get("task-1")).toEqual({ approvals: 2, questions: 1, total: 3 });
    expect(counts.get("task-2")).toEqual({ approvals: 1, questions: 0, total: 1 });
    expect(counts.size).toBe(2);
    expect(pendingCountsByTask({ approvals: [], questions: [] }).size).toBe(0);
  });
});

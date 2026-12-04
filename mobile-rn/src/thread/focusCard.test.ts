import { describe, expect, it } from "@jest/globals";
import type { ApprovalEntry, PendingEntry, QuestionEntry } from "../approvals/approvalsModel";
import { createFocusClaims, leadWith, revealFor } from "./focusCard";

const approvalEntry = (id: string, pending = true, createdAt = 1): ApprovalEntry => ({
  key: `approval:${id}`,
  kind: "approval",
  id,
  createdAt,
  approval: {
    id, task_id: "task-1", kind: "tool_use",
    payload: { tool_name: "Bash", input: { command: `run ${id}` } },
    decision: pending ? "pending" : "approved", created_at: createdAt,
  },
  phase: pending ? "idle" : "resolved",
  pending,
});

const questionEntry = (id: string, pending = true, createdAt = 1): QuestionEntry => ({
  key: `question:${id}`,
  kind: "question",
  id,
  createdAt,
  question: {
    id, task_id: "task-1", payload: { question: `Proceed with ${id}?`, options: [] },
    status: pending ? "pending" : "answered", created_at: createdAt,
  },
  phase: pending ? "idle" : "resolved",
  pending,
});

const ids = (items: PendingEntry[]) => items.map((i) => i.key);

describe("KIN-MOBILE-001 §6 focus card", () => {
  it("KIN-MOBILE-001 §6: matches only pending cards across approvals and questions", () => {
    const items = [approvalEntry("a1", false), approvalEntry("a2"), questionEntry("q1")];
    expect(revealFor(items, "a2")?.key).toBe("approval:a2");
    expect(revealFor(items, "q1")?.key).toBe("question:q1");
    expect(revealFor(items, "a1")).toBeNull();
    expect(revealFor(items, "missing")).toBeNull();
    expect(revealFor(items, "")).toBeNull();
  });

  it("KIN-MOBILE-001 §6: leads with the focused card and keeps leadWith stable", () => {
    const a1 = approvalEntry("a1", true, 3);
    const a2 = approvalEntry("a2", true, 2);
    const q1 = questionEntry("q1");

    const reveal = revealFor([a1, a2, q1], "a2");
    expect(reveal?.index).toBe(1);
    expect(ids(reveal!.items)).toEqual(["approval:a2", "approval:a1", "question:q1"]);
    expect(ids(revealFor([a1, a2, q1], "a1")!.items)).toEqual(["approval:a1", "approval:a2", "question:q1"]);
    expect(ids(leadWith([a1, a2, q1], "question:q1"))).toEqual(["question:q1", "approval:a1", "approval:a2"]);

    const kept = [a1, a2];
    expect(leadWith(kept, "approval:gone")).toBe(kept);
  });

  it("KIN-MOBILE-001 §6: claims each (taskId, focus) pair once", () => {
    const claims = createFocusClaims();
    expect(claims.claim("task-1", "a1")).toBe(true);
    expect(claims.claim("task-1", "a1")).toBe(false);
    expect(claims.claim("task-2", "a1")).toBe(true);
    expect(claims.claim("task-1", "a2")).toBe(true);
  });
});

import { describe, expect, it } from "@jest/globals";
import type {
  ApprovalEntry,
  PendingEntry,
  QuestionEntry,
} from "../approvals/approvalsModel";
import { createFocusClaims, leadWith, revealFor } from "./focusCard";

/**
 * KIN-MOBILE-001 §6 离开再回来 / §8 — `?focus=<id>` picks the waiting card.
 *
 * A push names the record's bare id; the dock addresses entries by
 * `approval:<id>` / `question:<id>`. These cases pin the translation, the
 * order the named card takes, what an unknown or already-decided id does, and
 * the once-per-(task, id) claim the screen spends. The reader move itself is
 * pinned in `src/screens/Conversation.focusCard.test.tsx`.
 */

const TASK = "task-1";

function approvalEntry(
  id: string,
  pending = true,
  createdAt = 1,
): ApprovalEntry {
  return {
    key: `approval:${id}`,
    kind: "approval",
    id,
    createdAt,
    approval: {
      id,
      task_id: TASK,
      kind: "tool_use",
      payload: { tool_name: "Bash", input: { command: `run ${id}` } },
      decision: pending ? "pending" : "approved",
      created_at: createdAt,
    },
    phase: pending ? "idle" : "resolved",
    pending,
  };
}

function questionEntry(
  id: string,
  pending = true,
  createdAt = 1,
): QuestionEntry {
  return {
    key: `question:${id}`,
    kind: "question",
    id,
    createdAt,
    question: {
      id,
      task_id: TASK,
      payload: { question: `Proceed with ${id}?`, options: [] },
      status: pending ? "pending" : "answered",
      created_at: createdAt,
    },
    phase: pending ? "idle" : "resolved",
    pending,
  };
}

function ids(items: PendingEntry[]): string[] {
  return items.map((item) => item.key);
}

describe("KIN-MOBILE-001 §6 focus card", () => {
  it("KIN-MOBILE-001 §6: the focus id picks the waiting card it names across approvals and questions", () => {
    const a1 = approvalEntry("a1");
    const q1 = questionEntry("q1");
    const items = [a1, q1];

    // The link carries the bare record id; the dock key carries a prefix.
    expect(revealFor(items, "a1")?.key).toBe("approval:a1");
    expect(revealFor(items, "q1")?.key).toBe("question:q1");
    // An id nothing is waiting on is not a reveal.
    expect(revealFor(items, "missing")).toBeNull();
    expect(revealFor(items, "")).toBeNull();
  });

  it("KIN-MOBILE-001 §6: an already-decided or unknown focus id reveals nothing and says nothing", () => {
    const decided = approvalEntry("a1", false);
    const waiting = approvalEntry("a2");
    const items = [decided, waiting];

    // The handled entry still draws its own result line, but naming it is not
    // a reason to move anybody: nothing is waiting there.
    expect(revealFor(items, "a1")).toBeNull();
    expect(revealFor(items, "unknown")).toBeNull();

    // Only the pending card is a reveal target.
    expect(revealFor(items, "a2")?.key).toBe("approval:a2");
  });

  it("KIN-MOBILE-001 §6: the reveal order leads with the named card and leaves the rest in order", () => {
    const a1 = approvalEntry("a1", true, 3);
    const a2 = approvalEntry("a2", true, 2);
    const q1 = questionEntry("q1");

    const reveal = revealFor([a1, a2, q1], "a2");
    expect(reveal).not.toBeNull();
    expect(reveal!.index).toBe(1);
    expect(ids(reveal!.items)).toEqual([
      "approval:a2",
      "approval:a1",
      "question:q1",
    ]);

    // A named card that already leads is left exactly where it was.
    expect(ids(revealFor([a1, a2, q1], "a1")!.items)).toEqual([
      "approval:a1",
      "approval:a2",
      "question:q1",
    ]);

    // The later re-reads keep the same head without re-deriving the match.
    expect(ids(leadWith([a1, a2, q1], "question:q1"))).toEqual([
      "question:q1",
      "approval:a1",
      "approval:a2",
    ]);
    // A key the list no longer carries changes nothing.
    const kept = [a1, a2];
    expect(leadWith(kept, "approval:gone")).toBe(kept);
  });

  it("KIN-MOBILE-001 §6: the same focus id is consumed once per (taskId, focus)", () => {
    const claims = createFocusClaims();

    expect(claims.claim("task-1", "a1")).toBe(true);
    // A repaint, a streamed event or a later pending read asks again with the
    // same pair: the reader must not move a second time.
    expect(claims.claim("task-1", "a1")).toBe(false);

    // A different conversation or a different card is a new claim.
    expect(claims.claim("task-2", "a1")).toBe(true);
    expect(claims.claim("task-1", "a2")).toBe(true);
  });
});

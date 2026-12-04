import { describe, expect, it } from "vitest";
import type { Approval, TaskEvent } from "../api/client";
import {
  anchoredPendingIds,
  decidedApprovalsFromEvents,
  mergeDecidedApprovals,
  orderPending,
  type PendingEntry,
} from "./needsYou";

const entry = (id: string, seq: number | null, kind: PendingEntry["kind"] = "approval"): PendingEntry => ({
  kind,
  id,
  seq,
});

const ev = (type: string, seq: number, payload: Record<string, unknown>, ts = 1_700_000_000_000): TaskEvent =>
  ({ task_id: "task-1", event_epoch: 0, seq, ts, type, payload }) as TaskEvent;

const asked = ev("approval_requested", 1, {
  approval_id: "a1",
  kind: "tool",
  payload: { tool: "Bash", input: { command: "rm -rf build" } },
});
const answered = ev("approval_decided", 2, {
  approval_id: "a1",
  decision: "approved",
  decided_via: "web",
  decided_at: 1_700_000_005_000,
});
const approved = (over: Partial<Approval> = {}): Approval =>
  ({
    id: "a1",
    task_id: "task-1",
    kind: "tool",
    payload: { tool: "Bash", input: { command: "rm -rf build" } },
    decision: "approved",
    created_at: 1_700_000_000_000,
    decided_via: "web",
    decided_at: 1_700_000_005_000,
    ...over,
  }) as Approval;

describe("orderPending & anchoredPendingIds", () => {
  it("orders approvals and questions by transcript seq with unanchored entries trailing", () => {
    expect(orderPending([entry("c", 40), entry("a", 12), entry("b", 30)]).map((e) => e.id)).toEqual(["a", "b", "c"]);
    expect(orderPending([entry("later", 50), entry("o1", null), entry("o2", null)]).map((e) => e.id)).toEqual(["later", "o1", "o2"]);
    expect(orderPending([entry("q2", 20, "question"), entry("a1", 5), entry("a2", 11)]).map((e) => e.id)).toEqual(["a1", "a2", "q2"]);
    expect(orderPending([])).toEqual([]);
    expect([...anchoredPendingIds([entry("in-window", 7), entry("scrolled-out", null)])]).toEqual(["in-window"]);
  });
});

describe("decided approvals from events", () => {
  it("reconstructs decided approvals, ignores orphan/unknown decisions, and merges local state", () => {
    expect(decidedApprovalsFromEvents([asked, answered])).toEqual([
      {
        id: "a1",
        task_id: "task-1",
        kind: "tool",
        payload: { tool: "Bash", input: { command: "rm -rf build" } },
        decision: "approved",
        decided_via: "web",
        decided_at: 1_700_000_005_000,
        created_at: 1_700_000_000_000,
      },
    ]);
    expect(decidedApprovalsFromEvents([answered])).toEqual([]);
    expect(decidedApprovalsFromEvents([asked, ev("approval_decided", 2, { approval_id: "a1", decision: "maybe" })])).toEqual([]);

    const local = approved({ decided_at: 1_700_000_009_999 });
    expect(mergeDecidedApprovals([], { a1: local }, [asked, answered])).toEqual([local]);
    expect(mergeDecidedApprovals([approved()], { a1: approved() }, [asked, answered])).toEqual([]);

    const a2Req = ev("approval_requested", 3, { approval_id: "a2", kind: "tool", payload: { tool: "Read" } }, 1_700_000_002_000);
    const a2Dec = ev("approval_decided", 4, { approval_id: "a2", decision: "denied", decided_via: "timeout" }, 1_700_000_003_000);
    const cards = mergeDecidedApprovals([], {}, [asked, answered, a2Req, a2Dec]);
    expect(cards.map((c) => c.id)).toEqual(["a1", "a2"]);
    expect(cards[1]!.decided_at).toBe(1_700_000_003_000);
  });
});

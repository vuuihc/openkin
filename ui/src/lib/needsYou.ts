import type { Approval, TaskEvent } from "../api/client";

export type PendingRef = { kind: "approval" | "question"; id: string };

/** One card waiting on the user, and where in the conversation it was asked. */
export type PendingEntry = {
  kind: PendingRef["kind"];
  id: string;
  /** Seq of the event that asked, when it is still in the loaded window. */
  seq: number | null;
};

export function orderPending<T extends PendingEntry>(entries: T[]): T[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const left = a.entry.seq;
      const right = b.entry.seq;
      if (left === null && right === null) return a.index - b.index;
      if (left === null) return 1;
      if (right === null) return -1;
      return left - right;
    })
    .map(({ entry }) => entry);
}

/** The cards that have a place in the conversation, keyed for the stream. */
export function anchoredPendingIds<T extends PendingEntry>(entries: T[]): Set<string> {
  const anchored = new Set<string>();
  for (const entry of entries) {
    if (entry.seq !== null) anchored.add(entry.id);
  }
  return anchored;
}

type ApprovalEvent = { event: TaskEvent; payload: Record<string, unknown> };

function approvalEvents(events: TaskEvent[]): {
  requested: Map<string, ApprovalEvent>;
  decided: Map<string, ApprovalEvent>;
} {
  const requested = new Map<string, ApprovalEvent>();
  const decided = new Map<string, ApprovalEvent>();
  for (const event of events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const id = typeof payload.approval_id === "string" ? payload.approval_id : "";
    if (!id) continue;
    if (event.type === "approval_requested") requested.set(id, { event, payload });
    else if (event.type === "approval_decided") decided.set(id, { event, payload });
  }
  return { requested, decided };
}

function decisionOf(value: unknown): Approval["decision"] | null {
  return value === "approved" || value === "denied" || value === "expired"
    ? (value as Approval["decision"])
    : null;
}

export function decidedApprovalsFromEvents(events: TaskEvent[]): Approval[] {
  const { requested, decided } = approvalEvents(events);
  const out: Approval[] = [];
  for (const [id, answer] of decided) {
    const ask = requested.get(id);
    if (!ask) continue;
    const decision = decisionOf(answer.payload.decision);
    if (!decision) continue;
    const decidedAt = Number(answer.payload.decided_at);
    const via = answer.payload.decided_via;
    out.push({
      id,
      task_id: ask.event.task_id,
      kind: typeof ask.payload.kind === "string" ? ask.payload.kind : "",
      payload: ask.payload.payload ?? {},
      decision,
      created_at: Number.isFinite(Number(ask.event.ts)) ? Number(ask.event.ts) : 0,
      ...(typeof via === "string" && via ? { decided_via: via } : {}),
      decided_at:
        Number.isFinite(decidedAt) && decidedAt > 0
          ? decidedAt
          : Number(answer.event.ts) || undefined,
    });
  }
  return out;
}

export function mergeDecidedApprovals(
  live: readonly Approval[],
  retained: Record<string, Approval>,
  events: TaskEvent[],
): Approval[] {
  const byId = new Map<string, Approval>();
  for (const approval of decidedApprovalsFromEvents(events)) byId.set(approval.id, approval);
  for (const [id, approval] of Object.entries(retained)) byId.set(id, approval);
  const liveIds = new Set(live.map((approval) => approval.id));
  return [...byId.values()]
    .filter((approval) => approval.decision !== "pending" && !liveIds.has(approval.id))
    .sort((a, b) => a.created_at - b.created_at);
}

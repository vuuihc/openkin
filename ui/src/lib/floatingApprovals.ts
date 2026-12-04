
import type { Approval } from "../api/client";

export type FloatingContext = {
  /** The conversation on screen, which renders its own approvals inline. */
  visibleTaskId: string | null;
  /** The inbox is on screen; it already lists every waiting approval. */
  onInbox?: boolean;
};

export function floatingApprovals(
  approvals: Approval[],
  ctx: FloatingContext,
): Approval[] {
  if (ctx.onInbox) return [];
  if (!ctx.visibleTaskId) return approvals;
  return approvals.filter((approval) => approval.task_id !== ctx.visibleTaskId);
}

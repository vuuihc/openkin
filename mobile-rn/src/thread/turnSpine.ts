
import type { Turn } from "../../../ui/src/components/chat/transcriptProjection";

export type SpineTone = "running" | "done" | "failed" | "approval";

export type SpineContext = {
  /** Index of the live agent turn, or -1 when a newer turn is waiting for it. */
  lastAgentIndex: number;
  /** The thread's own running flag (`ThreadState.running`). */
  running: boolean;
  /** Whether the newest round ended in a failure or a stop. */
  failed: boolean;
  /** Whether this task has an approval or question still pending. */
  awaitingApproval: boolean;
  /** The catalogue sentence a stop leaves inside its agent turn. */
  stoppedNote: string;
};

/** The tone one turn's spine paints, or null when it carries no spine. */
export function spineFor(
  turn: Turn,
  index: number,
  ctx: SpineContext,
): SpineTone | null {
  if (turn.kind !== "agent") return null;
  if (
    turn.items.some(
      (item) =>
        item.kind === "error" ||
        (item.kind === "meta" && item.label === ctx.stoppedNote),
    )
  ) {
    return "failed";
  }
  if (index === ctx.lastAgentIndex) {
    if (ctx.awaitingApproval) return "approval";
    if (ctx.running) return "running";
    if (ctx.failed) return "failed";
  }
  return "done";
}

export function lastAgentTurnIndex(turns: Turn[]): number {
  const last = turns.length - 1;
  return turns[last]?.kind === "agent" ? last : -1;
}

export function roundEndedUncleanly(
  turns: Turn[],
  stoppedNote: string,
): boolean {
  const last = turns[turns.length - 1];
  if (last === undefined || last.kind !== "agent") return false;
  return last.items.some(
    (item) =>
      item.kind === "error" ||
      (item.kind === "meta" && item.label === stoppedNote),
  );
}

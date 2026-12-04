import { useState } from "react";
import { useT } from "../../i18n/react";
import { formatTokenCount } from "../../lib/usage";
import ToolStepRow from "../chat/ToolStepRow";
import { WORKER_STATUS_UNPLANNED, type WorkerRow } from "./workerActivity";

function statusKey(status: string): string {
  switch (status) {
    case "planned":
      return "task.workerStatusPlanned";
    case "running":
      return "task.workerStatusRunning";
    case "succeeded":
      return "task.workerStatusSucceeded";
    case "failed":
      return "task.workerStatusFailed";
    case "canceled":
      return "task.workerStatusCanceled";
    case WORKER_STATUS_UNPLANNED:
      return "task.workerStatusUnplanned";
    default:
      return "task.workerStatusUnknown";
  }
}

export default function WorkerTimeline({
  rows,
  onOpenPath,
  canOpenPath,
  onStop,
  stoppingKey = null,
}: {
  rows: WorkerRow[];
  onOpenPath?: (path: string) => void;
  /** Whether the checkout can open a path; absent means every path can. */
  canOpenPath?: (path: string) => boolean;
  onStop?: (row: WorkerRow) => void;
  /** The row whose stop request is in flight, so its button can say so. */
  stoppingKey?: string | null;
}) {
  const tr = useT();
  const [pinned, setPinned] = useState<string | null | undefined>(undefined);
  const [openStep, setOpenStep] = useState<string | null>(null);
  if (rows.length === 0) return null;

  const live = rows.find(
    (row) => row.status === "running" || row.status === WORKER_STATUS_UNPLANNED,
  );
  const liveKey = live ? `${live.executionId}-${live.stepIndex}` : null;
  const activeKey = pinned === undefined ? liveKey : pinned;

  return (
    <section
      aria-label={tr("task.workerTimeline")}
      className="mx-auto mb-5 w-full max-w-conversation px-4 sm:px-7"
    >
      <div className="rounded-lg border border-[var(--kin-hairline)] bg-kin-fill px-3 py-3">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-body font-semibold text-[var(--kin-text)]">
            {tr("task.workerTimeline")}
          </h2>
          <span className="text-caption text-kin-muted">
            {tr("task.workerStepCount", { n: rows.length })}
          </span>
        </div>
        <ol className="grid gap-1.5">
          {rows.map((row) => {
            const key = `${row.executionId}-${row.stepIndex}`;
            const expanded = activeKey === key;
            const hidden = Math.max(0, row.total - row.activity.length);
            return (
              <li key={key} className="rounded-md px-2 py-1.5 hover:bg-kin-fill">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPinned(expanded ? null : key)}
                    aria-expanded={expanded}
                    className="grid min-w-0 flex-1 grid-cols-[24px_minmax(0,1fr)] items-center gap-2 text-left text-body"
                  >
                    <span className="text-center font-mono text-caption text-kin-muted">
                      {row.stepIndex + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium text-[var(--kin-text)]">
                          {row.agent || tr("task.workerUnnamed")}
                        </span>
                        {row.access && (
                          <span className="shrink-0 text-micro uppercase tracking-label text-kin-muted">
                            {row.access === "write"
                              ? tr("task.workerAccessWrite")
                              : tr("task.workerAccessRead")}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-caption text-kin-muted">
                        {row.role ?? tr("task.workerUnplanned")}
                        {row.resultSummary ? ` · ${row.resultSummary}` : ""}
                      </div>
                    </div>
                  </button>
                  <span className="flex shrink-0 items-center gap-2 text-caption text-kin-muted">
                    {row.total > 0 && tr("task.workerActivity", { n: row.total })}
                    {row.tokensKnown && (
                      <span className="tabular-nums">
                        {tr("task.workerTokens", {
                          n: formatTokenCount(row.tokensIn + row.tokensOut),
                        })}
                      </span>
                    )}
                    <span className="tabular-nums">{tr(statusKey(row.status))}</span>
                    {onStop && row.status === "running" && (
                      <button
                        type="button"
                        onClick={() => onStop(row)}
                        disabled={stoppingKey !== null}
                        className="min-h-11 rounded-lg border border-[var(--kin-hairline)] px-2.5 text-strong text-kin-secondary outline-none hover:bg-[var(--kin-fill-strong)] hover:text-kin-text focus-visible:ring-2 focus-visible:ring-kin-focus-ring disabled:opacity-50"
                      >
                        {stoppingKey === key ? tr("task.workerStopping") : tr("task.workerStop")}
                      </button>
                    )}
                  </span>
                </div>

                {expanded && (
                  <div className="mt-1 divide-y divide-[var(--kin-hairline)] border-t border-[var(--kin-hairline)]">
                    {row.activity.map((tool, idx) => (
                      <ToolStepRow
                        key={tool.key}
                        tool={tool}
                        index={hidden + idx + 1}
                        open={openStep === tool.key}
                        onToggle={() => setOpenStep((cur) => (cur === tool.key ? null : tool.key))}
                        onOpenPath={onOpenPath}
                        canOpenPath={canOpenPath}
                      />
                    ))}
                    {hidden > 0 && (
                      <p className="px-3 py-1.5 text-caption text-kin-muted">
                        {tr("task.workerActivityMore", { n: hidden })}
                      </p>
                    )}
                    {row.error && (
                      <p className="px-3 py-1.5 text-caption text-kin-red-ink">{row.error}</p>
                    )}
                    {row.total === 0 && !row.error && (
                      <p className="px-3 py-1.5 text-caption text-kin-muted">
                        {tr("task.workerNoActivity")}
                      </p>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = readFileSync(join(UI, "src/components/sessions/SessionList.tsx"), "utf8");
const ROW = readFileSync(join(UI, "src/components/sessions/SessionRow.tsx"), "utf8");

const count = (needle: string) => SOURCE.split(needle).length - 1;

describe("the phone list's waiting count", () => {
  it("reads the pending list the floating card reads, once", () => {
    expect(count("usePendingResources()")).toBe(1);
    expect(SOURCE).toContain("pendingCountsByTask(pending.data)");
  });

  it("hands the per-task counts down to the rows", () => {
    expect(count("pendingByTask={pendingByTask}")).toBe(1);
    expect(SOURCE).toContain(
      "pending={row.task ? (pendingByTask.get(row.task.id) ?? EMPTY_PENDING) : EMPTY_PENDING}",
    );
  });

  it("says the count in the row's metadata line and name", () => {
    expect(ROW).toContain(
      'tr("sessions.statusPendingCount", { count: String(pending.approvals) })',
    );
    expect(ROW).toContain(
      'tr("sessions.statusPendingQuestions", { count: String(pending.questions) })',
    );
    expect(ROW).toContain('tr("sessions.pendingApprovals", { count: String(pending.total) })');
    expect(ROW).toContain("data-session-status");
    expect(ROW).toContain("` · ${status}`");
    expect(ROW).toContain("const label = [row.title, agent, at, status");
  });
});

import { describe, expect, it } from "vitest";
import source from "./TaskDetailPage.tsx?raw";
import panelsSource from "../components/task/TaskPanels.tsx?raw";
import dockSource from "../components/task/TaskComposerDock.tsx?raw";

describe("TaskDetailPage session rail breakpoints", () => {
  it("keeps usage in the composer footer until the side rail appears, and off the transcript", () => {
    const railClasses = panelsSource.match(
      /<aside\s+className="([^"]+)"\s+aria-label=\{tr\("task\.sessionRail"\)\}/,
    )?.[1];

    // The rail is the only usage card at 1600+, and it does not exist below.
    expect(railClasses?.split(/\s+/)).toContain("hidden");
    expect(railClasses).toContain("min-[1600px]:flex");

    expect(source).not.toContain("TaskUsageSummary");
    expect(source).not.toContain("min-[1600px]:hidden");

    expect(dockSource).toContain("const rail = useMinWidth(1600);");
    const footerStart = dockSource.indexOf("{!rail && !usageLoading && usage ? (");
    expect(footerStart).toBeGreaterThan(-1);
    const footer = dockSource.slice(footerStart, dockSource.indexOf(") : null}", footerStart));
    expect(footer).toContain("<TaskUsageSummary");
    expect(footer).toContain('variant="phone"');

    // The dock can only draw it because the page hands it the usage.
    const dock = source.slice(source.indexOf("<TaskComposerDock"));
    const dockProps = dock.slice(0, dock.indexOf("/>"));
    expect(dockProps).toContain("usage={usage}");
    expect(dockProps).toContain("usageLoading={usageLoading}");
  });

  it("keeps retry generations isolated when the response is uncertain", () => {
    expect(source).toContain("lastObservedEventSeq.current = 0");
    expect(source).toContain("!retryAccepted && err instanceof ApiError");
    expect(source).toContain("const restored = liveResources.restoreTaskEvents(eventReset)");
    expect(source).toContain("if (!restored) void liveResources.refreshTask(task.id, true)");
  });

  it("edits a queued message by withdrawing it first, into an empty composer", () => {
    expect(source).toContain("onEditQueued={onEditQueued}");
    expect(source).toContain("onUnqueue={onWithdrawQueued}");

    const start = source.indexOf("const onEditQueued");
    expect(start).toBeGreaterThan(-1);
    const edit = source.slice(start, source.indexOf("// What the composer's @ menu", start));

    expect(edit.indexOf("canRefillComposer({")).toBeGreaterThan(-1);
    expect(edit.indexOf("canRefillComposer({")).toBeLessThan(edit.indexOf("startEdit({"));
    expect(edit.match(/canRefillComposer\(\{/g)).toHaveLength(2);
    expect(edit).toContain("editStillRunning(editStartedAtRef.current, Date.now())");
    expect(edit).toContain(
      "if (editStartedAtRef.current === startedAt) editStartedAtRef.current = 0;",
    );

    expect(edit).toMatch(/case "withdrawn":\s*refillComposer\(\);/);
    expect(source.match(/refillComposer\(\);/g)).toHaveLength(1);
  });

  it("moves the caret into the composer a refill lands in", () => {
    expect(source).toContain(
      "focusSignal={refill.taskID === task.id ? refill.n : wide && enteredFromSend ? 1 : 0}",
    );
    expect(source).toContain("setRefill((prev) => ({ taskID: id, n: prev.n + 1 }))");
  });

  it("does not clear a draft that a send did not start from", () => {
    expect(source).toContain("const submittedDraft = draftPromptRef.current");
    expect(source).toContain("if (draftPromptRef.current === submittedDraft) {");
    expect(source).toContain(
      "(failure as SubmitFailure).keepComposer = draftPromptRef.current !== submittedDraft;",
    );
  });

  it("stops one worker by its plan identity and refreshes the panel", () => {
    expect(source).toContain("cancelWorkerStep(task.id, row.executionId, row.stepIndex)");
    expect(source).toContain("void listWorkerSteps(task.id)");
    expect(source).toContain("if (taskIdRef.current === task.id) setWorkerSteps(steps);");
    // A 409 is the step having settled, not a failure worth a toast.
    expect(source).toContain("err instanceof ApiError && err.status === 409");
    // One stop in flight at a time, and no stop offered on a settled task.
    expect(source).toContain("if (!task || workerStoppingKey) return;");
    expect(source).toContain("stoppingKey={workerStoppingKey}");
    expect(source).toContain("onStop={isTerminal(task.status) ? undefined : onStopWorker}");
  });

  it("keeps the answer in place and rebuilds answers the stream remembers", () => {
    expect(source).toContain("const [decidedApprovals, setDecidedApprovals]");
    expect(source).toMatch(/setDecidedApprovals\(\(prev\) => \{[\s\S]*?\[id\]: updated/);
    expect(source).toContain("mergeDecidedApprovals(approvals, decidedApprovals, events)");
    expect(source).toContain("decided: true");
  });
});

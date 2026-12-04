// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { t } from "../../i18n";
import { shortPath } from "../../lib/paths";
import type { ToolStep } from "../chat/transcriptProjection";
import type { WorkerRow } from "./workerActivity";
import WorkerTimeline from "./WorkerTimeline";

const row = (patch: Partial<WorkerRow> = {}): WorkerRow => ({
  executionId: "turn-1", stepIndex: 0, agent: "claude", role: "research", access: "read", status: "running",
  attempt: 1, activity: [], total: 0, tokensIn: 0, tokensOut: 0, tokensKnown: false, unplanned: false, ...patch,
});

describe("WorkerTimeline", () => {
  it("stops a running worker without collapsing its row, hides stop when settled/unhandled, and marks stopping busy", () => {
    const onStop = vi.fn();
    const { rerender } = render(<WorkerTimeline rows={[row()]} onStop={onStop} />);
    const stop = screen.getByRole("button", { name: t("task.workerStop") });
    const expand = screen.getByRole("button", { expanded: true });
    fireEvent.click(stop);
    expect(onStop.mock.calls[0]![0]).toMatchObject({ executionId: "turn-1", stepIndex: 0 });
    expect(expand.getAttribute("aria-expanded")).toBe("true");

    rerender(<WorkerTimeline rows={[row(), row({ stepIndex: 1 })]} onStop={onStop} stoppingKey="turn-1-0" />);
    expect((screen.getByRole("button", { name: t("task.workerStopping") }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: t("task.workerStop") }) as HTMLButtonElement).disabled).toBe(true);

    rerender(<WorkerTimeline rows={[row({ status: "succeeded" }), row({ stepIndex: 1, status: "canceled" })]} onStop={onStop} />);
    expect(screen.queryByRole("button", { name: t("task.workerStop") })).toBeNull();
    rerender(<WorkerTimeline rows={[row()]} />);
    expect(screen.queryByRole("button", { name: t("task.workerStop") })).toBeNull();
  });

  it("applies canOpenPath to tool file chips and formats known token totals", () => {
    const tool = (key: string, path: string): ToolStep => ({
      kind: "tool", key, speaker: "kin", name: "edit", summary: path, status: "done", input: { path, old_string: "a", new_string: "b" }, output: "applied",
    });
    render(
      <WorkerTimeline
        rows={[
          row({ total: 2, activity: [tool("a", "/work/a.ts"), tool("b", "/elsewhere/b.ts")], tokensIn: 1200, tokensOut: 300, tokensKnown: true }),
          row({ stepIndex: 1, tokensIn: 50, tokensOut: 0, tokensKnown: true }),
          row({ stepIndex: 2, tokensKnown: false }),
        ]}
        onOpenPath={vi.fn()}
        canOpenPath={(p) => p.startsWith("/work/")}
      />,
    );
    expect(screen.getByRole("button", { name: shortPath("/work/a.ts", 28) })).toBeTruthy();
    expect(screen.queryByRole("button", { name: shortPath("/elsewhere/b.ts", 28) })).toBeNull();
    const outside = screen.getByText(t("workspace.outsideWorkspace"));
    expect(outside.tagName).not.toBe("BUTTON");
    expect(outside.getAttribute("title")).toBe("/elsewhere/b.ts");
    expect(screen.getByText(t("task.workerTokens", { n: "1.5k" }))).toBeTruthy();
    expect(screen.getByText(t("task.workerTokens", { n: "50" }))).toBeTruthy();
    expect(screen.queryByText(t("task.workerTokens", { n: "0" }))).toBeNull();
  });
});

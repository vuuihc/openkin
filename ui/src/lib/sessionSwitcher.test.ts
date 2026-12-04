import { describe, expect, it } from "vitest";
import type { Task } from "../api/client";
import { switcherStatus, tabMark, waitingTaskIds } from "./sessionSwitcher";

const task = (status: Task["status"]): Task =>
  ({ id: "a", title: "Task", agent: "kin", cwd: "/work/a", prompt: "", status, tokens_in: 0, tokens_out: 0, created_at: 0, event_epoch: 0 }) as Task;

describe("sessionSwitcher", () => {
  it.each([
    ["running", false, true, "waiting", "waiting"],
    ["succeeded", false, true, "waiting", "waiting"],
    ["failed", false, true, "waiting", "waiting"],
    ["waiting_approval", false, false, "waiting", "waiting"],
    ["waiting_input", false, false, "waiting", "waiting"],
    ["running", true, false, "running", null],
    ["queued", true, false, "running", null],
    ["running", false, false, "running", null],
    ["failed", false, false, "failed", "failed"],
    ["failed", true, false, "failed", "failed"],
    ["succeeded", false, false, "unread", "unread"],
    ["succeeded", true, false, "idle", null],
    ["canceled", false, false, "idle", null],
  ] as const)("status=%s viewed=%s waiting=%s -> switcher=%s tab=%s", (status, viewed, waiting, wantSwitcher, wantTab) => {
    const t = task(status);
    expect(switcherStatus(t, viewed, waiting)).toBe(wantSwitcher);
    expect(tabMark(t, viewed, waiting)).toBe(wantTab);
  });

  it("tabMark handles out-of-page undefined tasks and waitingTaskIds unions approvals + questions", () => {
    expect(tabMark(undefined, false, true)).toBe("waiting");
    expect(tabMark(undefined, false, false)).toBeNull();
    expect([...waitingTaskIds([{ task_id: "a" }, { task_id: "b" }], [{ task_id: "b" }, { task_id: "c" }])].sort()).toEqual([
      "a",
      "b",
      "c",
    ]);
  });
});

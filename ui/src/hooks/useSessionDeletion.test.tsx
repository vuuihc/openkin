// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { t } from "../i18n";
import { useAppStore } from "../store/appStore";

const client = vi.hoisted(() => ({ deleteTask: vi.fn() }));
const resources = vi.hoisted(() => ({ applyMessage: vi.fn() }));
const scroll = vi.hoisted(() => ({ clearSessionScroll: vi.fn() }));
const drafts = vi.hoisted(() => ({ clearFollowUpDraft: vi.fn() }));

vi.mock("../api/client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api/client")>()), ...client }));
vi.mock("../api/liveResources", () => ({ liveResources: resources }));
vi.mock("../lib/sessionScroll", () => scroll);
vi.mock("../lib/followUpDraft", () => drafts);

import { useSessionDeletion } from "./useSessionDeletion";

beforeEach(() => {
  client.deleteTask.mockReset().mockResolvedValue(undefined);
  resources.applyMessage.mockReset();
  scroll.clearSessionScroll.mockReset();
  drafts.clearFollowUpDraft.mockReset();
  useAppStore.setState({ pushToast: vi.fn() });
});
afterEach(() => vi.restoreAllMocks());

async function run<T>(confirmed: boolean, fn: (hook: ReturnType<typeof useSessionDeletion>) => Promise<T>) {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(confirmed);
  const { result } = renderHook(() => useSessionDeletion());
  let out!: T;
  await act(async () => { out = await fn(result.current); });
  return { out, confirm, toast: vi.mocked(useAppStore.getState().pushToast) };
}

describe("useSessionDeletion", () => {
  it("handles deleteOne confirmation, cleanup, decline, and daemon error", async () => {
    const ok = await run(true, (h) => h.deleteOne({ id: "task-1", title: "Nightly build" }));
    expect(ok.confirm).toHaveBeenCalledWith(expect.stringContaining("Nightly build"));
    expect(client.deleteTask).toHaveBeenCalledWith("task-1");
    expect(resources.applyMessage).toHaveBeenCalledWith({ kind: "task_deleted", data: { id: "task-1" } });
    expect(scroll.clearSessionScroll).toHaveBeenCalledWith("task-1");
    expect(drafts.clearFollowUpDraft).toHaveBeenCalledWith("task-1");
    expect(ok.toast).toHaveBeenCalledWith(t("task.deleted"), "info");
    expect(ok.out).toBe(true);

    resources.applyMessage.mockReset();
    const declined = await run(false, (h) => h.deleteOne({ id: "task-1", title: "Keep me" }));
    expect(declined.out).toBe(false);
    expect(resources.applyMessage).not.toHaveBeenCalled();

    client.deleteTask.mockRejectedValueOnce(new Error("task is running"));
    const failed = await run(true, (h) => h.deleteOne({ id: "task-1", title: "Busy" }));
    expect(failed.out).toBe(false);
    expect(resources.applyMessage).not.toHaveBeenCalled();
    expect(failed.toast).toHaveBeenCalledWith("task is running", "error");
  });

  it("handles deleteMany across empty, declined, full, partial, and total failure", async () => {
    const empty = await run(true, (h) => h.deleteMany([]));
    expect(empty.out).toEqual({ deleted: 0, failed: [] });
    expect(empty.confirm).not.toHaveBeenCalled();

    const declined = await run(false, (h) => h.deleteMany(["task-1"]));
    expect(declined.out).toBeNull();
    expect(client.deleteTask).not.toHaveBeenCalled();

    const full = await run(true, (h) => h.deleteMany(["task-1", "task-2"]));
    expect(full.confirm).toHaveBeenCalledWith(t("sessions.deleteSelectedConfirm", { count: "2" }));
    expect(full.toast).toHaveBeenCalledWith(t("sessions.deletedCount", { count: "2" }), "info");
    expect(full.out).toEqual({ deleted: 2, failed: [] });

    resources.applyMessage.mockReset();
    scroll.clearSessionScroll.mockReset();
    drafts.clearFollowUpDraft.mockReset();
    client.deleteTask.mockImplementation((id: string) => (id === "task-2" ? Promise.reject(new Error("task-2 is running")) : Promise.resolve(undefined)));
    const partial = await run(true, (h) => h.deleteMany(["task-1", "task-2"]));
    expect(resources.applyMessage).toHaveBeenCalledTimes(1);
    expect(resources.applyMessage).toHaveBeenCalledWith({ kind: "task_deleted", data: { id: "task-1" } });
    expect([scroll.clearSessionScroll, drafts.clearFollowUpDraft].every((fn) => fn.mock.calls.length === 1)).toBe(true);
    expect(partial.toast).toHaveBeenCalledWith(t("sessions.deletedCount", { count: "1" }), "info");
    expect(partial.toast).toHaveBeenCalledWith("task-2 is running", "error");
    expect(partial.out).toEqual({ deleted: 1, failed: ["task-2"] });

    resources.applyMessage.mockReset();
    client.deleteTask.mockRejectedValue(new Error("offline"));
    const allFailed = await run(true, (h) => h.deleteMany(["task-1", "task-2"]));
    expect(resources.applyMessage).not.toHaveBeenCalled();
    expect(allFailed.toast).not.toHaveBeenCalledWith(t("sessions.deletedCount", { count: "0" }), "info");
    expect(allFailed.toast).toHaveBeenCalledWith(t("sessions.deleteFailedCount", { count: "2", error: "offline" }), "error");
    expect(allFailed.out).toEqual({ deleted: 0, failed: ["task-1", "task-2"] });
  });
});

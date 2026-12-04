// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Approval } from "../api/client";
import { setLocale } from "../i18n";
import { useAppStore } from "../store/appStore";

const client = vi.hoisted(() => ({ decideApproval: vi.fn() }));
const resources = vi.hoisted(() => ({ applyMessage: vi.fn(), refreshPending: vi.fn() }));

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  ...client,
}));
vi.mock("../api/liveResources", () => ({ liveResources: resources }));

import { useApprovalDecision } from "./useApprovalDecision";

const approval = (decision: Approval["decision"]): Approval => ({
  id: "a1", task_id: "task-1", kind: "tool", payload: {}, decision, created_at: 1,
});

describe("useApprovalDecision", () => {
  beforeEach(() => {
    setLocale("en");
    client.decideApproval.mockReset();
    resources.applyMessage.mockReset();
    resources.refreshPending.mockReset();
  });

  it("tracks busy state, deduplicates concurrent calls, and updates shared resources", async () => {
    let answer!: (v: Approval) => void;
    client.decideApproval.mockReturnValue(new Promise<Approval>((r) => { answer = r; }));
    const { result } = renderHook(() => useApprovalDecision());

    let pending!: Promise<Approval | null>;
    await act(async () => {
      pending = result.current.decide("a1", "approved");
      await result.current.decide("a1", "approved");
    });
    expect(client.decideApproval).toHaveBeenCalledTimes(1);
    expect(client.decideApproval).toHaveBeenCalledWith("a1", "approved");
    await waitFor(() => expect(result.current.busy).toEqual({ a1: "approved" }));

    const updated = approval("approved");
    await act(async () => {
      answer(updated);
      await pending;
    });
    expect(result.current.busy).toEqual({});
    expect(resources.applyMessage).toHaveBeenCalledWith({ kind: "approval_update", data: updated });
    expect(resources.refreshPending).not.toHaveBeenCalled();
  });

  it("shows Error message or translated fallback and refreshes pending on failure", async () => {
    const pushToast = vi.fn();
    useAppStore.setState({ pushToast });
    const { result } = renderHook(() => useApprovalDecision());

    client.decideApproval.mockRejectedValueOnce("offline");
    await act(async () => { await result.current.decide("a1", "denied"); });
    expect(pushToast).toHaveBeenCalledWith("Decision failed", "error");
    expect(pushToast).not.toHaveBeenCalledWith("needsYou.decisionFailed", "error");

    client.decideApproval.mockRejectedValueOnce(new Error("daemon said no"));
    await act(async () => { await result.current.decide("a1", "denied"); });
    expect(pushToast).toHaveBeenCalledWith("daemon said no", "error");
    expect(resources.refreshPending).toHaveBeenCalledTimes(2);
    expect(resources.applyMessage).not.toHaveBeenCalled();
    expect(result.current.busy).toEqual({});
  });
});

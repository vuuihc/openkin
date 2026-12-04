// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRoutinePreview } from "./useRoutinePreview";

type Preview = { next_due_at: number };
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("useRoutinePreview", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("debounces edits and resolves preview", async () => {
    const fetchPreview = vi.fn().mockResolvedValue({ next_due_at: 111 });
    const { result, rerender } = renderHook(
      ({ payload }: { payload: string }) => useRoutinePreview(payload, fetchPreview, 250),
      { initialProps: { payload: "a" } },
    );
    expect(fetchPreview).not.toHaveBeenCalled();
    rerender({ payload: "b" });
    await tick(249);
    expect(fetchPreview).not.toHaveBeenCalled();
    await tick(1);
    expect(fetchPreview).toHaveBeenCalledWith("b");
    expect(result.current).toBe(111);
  });

  it("clears stale preview immediately on change and drops out-of-order responses", async () => {
    let resolveFirst!: (v: Preview) => void;
    let resolveSecond!: (v: Preview) => void;
    const fetchPreview = vi.fn()
      .mockImplementationOnce(() => new Promise<Preview>((r) => { resolveFirst = r; }))
      .mockImplementationOnce(() => new Promise<Preview>((r) => { resolveSecond = r; }));

    const { result, rerender } = renderHook(
      ({ payload }: { payload: string }) => useRoutinePreview(payload, fetchPreview, 0),
      { initialProps: { payload: "old" } },
    );
    await tick();
    rerender({ payload: "new" });
    expect(result.current).toBeNull();
    await tick();
    expect(result.current).toBeNull();

    await act(async () => { resolveSecond({ next_due_at: 222 }); await Promise.resolve(); });
    expect(result.current).toBe(222);
    await act(async () => { resolveFirst({ next_due_at: 111 }); await Promise.resolve(); });
    expect(result.current).toBe(222);
  });

  it("clears when payload empties and stays null when request fails", async () => {
    const fetchPreview = vi.fn().mockResolvedValueOnce({ next_due_at: 111 }).mockRejectedValueOnce(new Error("offline"));
    const { result, rerender } = renderHook(
      ({ payload }: { payload: string }) => useRoutinePreview(payload, fetchPreview, 0),
      { initialProps: { payload: "rule" } },
    );
    await tick();
    expect(result.current).toBe(111);
    rerender({ payload: "" });
    await act(async () => {});
    expect(result.current).toBeNull();
    expect(fetchPreview).toHaveBeenCalledTimes(1);

    rerender({ payload: "bad" });
    await tick();
    expect(result.current).toBeNull();
  });
});

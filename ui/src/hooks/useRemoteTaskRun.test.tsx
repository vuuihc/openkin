// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, TaskEvent } from "../api/client";
import { getMachineTask, listMachineTaskEvents } from "../api/client";
import { useRemoteTaskRun } from "./useRemoteTaskRun";

vi.mock("../api/client", () => ({
  getMachineTask: vi.fn(),
  listMachineTaskEvents: vi.fn(),
  isTerminal: (s: string) => s === "succeeded" || s === "failed" || s === "canceled",
}));

const mockedTask = vi.mocked(getMachineTask);
const mockedEvents = vi.mocked(listMachineTaskEvents);
const task = (status: string, id = "t-1"): Task => ({ id, status, title: "Morning review" } as Task);
const events = (...seqs: number[]): TaskEvent[] => seqs.map((seq) => ({ seq, type: "message", payload: {} }) as TaskEvent);
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("useRemoteTaskRun", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockedTask.mockReset();
    mockedEvents.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("polls running remote tasks incrementally and stops once terminal", async () => {
    mockedTask.mockResolvedValueOnce(task("running")).mockResolvedValueOnce(task("succeeded"));
    mockedEvents.mockResolvedValueOnce(events(1, 2)).mockResolvedValueOnce(events(3));
    const { result } = renderHook(() => useRemoteTaskRun("node-1", "t-1"));

    await tick();
    expect(mockedTask).toHaveBeenCalledWith("node-1", "t-1");
    expect(result.current.task?.status).toBe("running");
    expect(result.current.events.map((e) => e.seq)).toEqual([1, 2]);

    await tick(3000);
    expect(mockedEvents).toHaveBeenLastCalledWith("node-1", "t-1", 2, 50);
    expect(result.current.task?.status).toBe("succeeded");
    expect(result.current.events.map((e) => e.seq)).toEqual([1, 2, 3]);

    await tick(10_000);
    expect(mockedTask).toHaveBeenCalledTimes(2);
  });

  it("preserves prior state when a poll fails and recovers on retry", async () => {
    mockedTask.mockResolvedValueOnce(task("running")).mockResolvedValueOnce(task("succeeded")).mockResolvedValueOnce(task("succeeded"));
    mockedEvents.mockResolvedValueOnce(events(1)).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(events(2));
    const { result } = renderHook(() => useRemoteTaskRun("node-1", "t-1"));

    await tick();
    expect(result.current.loaded).toBe(true);
    await tick(3000);
    expect(result.current.error).toBeInstanceOf(Error);
    expect(result.current.task?.status).toBe("running");
    expect(result.current.events.map((e) => e.seq)).toEqual([1]);

    await tick(5000);
    expect(result.current.task?.status).toBe("succeeded");
    expect(result.current.error).toBeNull();
  });

  it("drains remaining event pages after task reaches terminal and stays idle without device", async () => {
    mockedTask.mockResolvedValueOnce(task("succeeded"));
    mockedEvents.mockResolvedValueOnce(events(...Array.from({ length: 50 }, (_, i) => i + 1))).mockResolvedValueOnce(events(51));
    const { result } = renderHook(() => useRemoteTaskRun("node-1", "t-1"));
    await tick();
    expect(mockedEvents).toHaveBeenNthCalledWith(1, "node-1", "t-1", 0, 50);
    expect(mockedEvents).toHaveBeenNthCalledWith(2, "node-1", "t-1", 50, 50);
    expect(result.current.events.map((e) => e.seq)).toEqual(Array.from({ length: 51 }, (_, i) => i + 1));

    mockedTask.mockReset();
    mockedEvents.mockReset();
    renderHook(() => useRemoteTaskRun("", "t-1"));
    await tick(10_000);
    expect(mockedTask).not.toHaveBeenCalled();
    expect(mockedEvents).not.toHaveBeenCalled();
  });
});

// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { importsInFlight, useAgentSessionImport } from "./useAgentSessionImport";
import { refreshMachines } from "./useMachines";
import { importAgentSessions, type AgentSessionImportResult } from "../api/client";
import type { Machine } from "../lib/devices";

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  importAgentSessions: vi.fn(),
}));
vi.mock("./useMachines", () => ({ refreshMachines: vi.fn() }));

const machine = (id: string, label: string, isSelf: boolean): Machine => ({
  id, label, isSelf, online: true, roots: [], agents: [],
});
const answered = (imported: number): AgentSessionImportResult => ({
  imported,
  providers: imported > 0 ? { codex: imported } : {},
});

beforeEach(() => {
  expect(importsInFlight()).toBe(false);
  vi.mocked(refreshMachines).mockResolvedValue([machine("desktop-hub", "hub", true), machine("desktop-laptop", "laptop", false)]);
  vi.mocked(importAgentSessions).mockReset();
});

describe("useAgentSessionImport", () => {
  it("tracks shared importing state across surfaces and aggregates counts", async () => {
    let resolve!: (v: AgentSessionImportResult) => void;
    vi.mocked(importAgentSessions).mockReturnValue(new Promise((r) => { resolve = r; }));

    const { result } = renderHook(() => ({ sidebar: useAgentSessionImport(), settings: useAgentSessionImport() }));
    expect(result.current.sidebar.importing).toBe(false);

    let started!: Promise<AgentSessionImportResult>;
    act(() => { started = result.current.sidebar.importEveryMachine(); });
    expect(importsInFlight()).toBe(true);
    await waitFor(() => expect(result.current.settings.importing).toBe(true));
    expect(result.current.sidebar.importing).toBe(true);

    resolve(answered(2));
    await act(async () => { await started; });
    expect(await started).toEqual({ imported: 4, providers: { codex: 4 }, truncated: false });
    expect(result.current.sidebar.importing).toBe(false);
    expect(result.current.settings.importing).toBe(false);
    expect(importsInFlight()).toBe(false);
  });

  it("collects per-machine errors and clears flag when machine lookup fails", async () => {
    vi.mocked(importAgentSessions).mockRejectedValue(new Error("machine is not connected"));
    const { result } = renderHook(() => useAgentSessionImport());
    let out!: AgentSessionImportResult;
    await act(async () => { out = await result.current.importEveryMachine(); });
    expect(out.imported).toBe(0);
    expect(Object.keys(out.errors ?? {})).toHaveLength(2);
    expect(importsInFlight()).toBe(false);

    vi.mocked(refreshMachines).mockRejectedValueOnce(new Error("hub is not connected"));
    let started!: Promise<AgentSessionImportResult>;
    act(() => { started = result.current.importEveryMachine(); });
    expect(importsInFlight()).toBe(true);
    const rejected = expect(started).rejects.toThrow("hub is not connected");
    await act(async () => { await rejected; });
    expect(importsInFlight()).toBe(false);
    expect(result.current.importing).toBe(false);
  });

  it("targets only this machine when provider names are passed", async () => {
    vi.mocked(importAgentSessions).mockResolvedValue(answered(1));
    const { result } = renderHook(() => useAgentSessionImport());
    await act(async () => { await result.current.importEveryMachine(["codex"]); });
    expect(vi.mocked(importAgentSessions).mock.calls).toEqual([[["codex"], ""]]);

    vi.mocked(importAgentSessions).mockClear();
    await act(async () => { await result.current.importEveryMachine(); });
    expect(vi.mocked(importAgentSessions).mock.calls).toEqual([[undefined, ""], [undefined, "desktop-laptop"]]);
  });
});

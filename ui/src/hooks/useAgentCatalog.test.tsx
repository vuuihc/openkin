// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  getSettings,
  importAgentSessions,
  listAgents,
  type AgentInfo,
  type AgentSessionImportResult,
  type Settings,
} from "../api/client";
import { useAppStore } from "../store/appStore";
import { refreshMachines } from "./useMachines";
import { useAgentCatalog } from "./useAgentCatalog";
import { useAgentSessionImport } from "./useAgentSessionImport";
import type { Machine } from "../lib/devices";

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  listAgents: vi.fn(),
  importAgentSessions: vi.fn(),
  getSettings: vi.fn(),
}));
vi.mock("./useMachines", () => ({ refreshMachines: vi.fn() }));

const here: Machine = { id: "desktop-hub", label: "hub", isSelf: true, online: true, roots: [], agents: [] };
const catalog = [{ id: "codex", name: "Codex", installed: true, available: true }] as unknown as AgentInfo[];
const legacyEnabled = { "agent_sessions.auto_import_mode": "enabled" } as unknown as Settings;

beforeEach(() => {
  useAppStore.getState().setWSStatus("connected");
  vi.mocked(refreshMachines).mockReset().mockResolvedValue([here]);
  vi.mocked(listAgents).mockReset().mockResolvedValue(catalog);
  vi.mocked(importAgentSessions).mockReset().mockResolvedValue({ imported: 1, providers: { codex: 1 } });
  vi.mocked(getSettings).mockReset().mockResolvedValue(legacyEnabled);
});

describe("useAgentCatalog", () => {
  it("does not auto-import on startup or 30s ticks even with legacy enabled setting", async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useAgentCatalog());
      await act(async () => { await Promise.resolve(); });
      expect(listAgents).toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      expect(importAgentSessions).not.toHaveBeenCalled();
      expect(getSettings).not.toHaveBeenCalled();
      expect(result.current.catalog).toEqual(catalog);
    } finally {
      vi.useRealTimers();
    }
  });

  it("imports on demand, refreshes catalog on event, and retains catalog if refresh fails", async () => {
    const { result } = renderHook(() => ({ catalog: useAgentCatalog(), importer: useAgentSessionImport() }));
    await waitFor(() => expect(result.current.catalog.catalog).toEqual(catalog));
    const readsBefore = vi.mocked(listAgents).mock.calls.length;

    let answer!: AgentSessionImportResult;
    await act(async () => { answer = await result.current.importer.importEveryMachine(); });
    expect(answer.imported).toBe(1);
    expect(importAgentSessions).toHaveBeenCalledTimes(1);
    expect(getSettings).not.toHaveBeenCalled();

    act(() => { window.dispatchEvent(new CustomEvent("kin:agent-sessions-changed")); });
    await waitFor(() => expect(vi.mocked(listAgents).mock.calls.length).toBe(readsBefore + 1));

    vi.mocked(listAgents).mockRejectedValueOnce(new Error("offline"));
    await act(async () => { await result.current.catalog.refresh(); });
    expect(result.current.catalog.catalog).toEqual(catalog);
  });
});

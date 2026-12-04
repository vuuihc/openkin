// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { AgentInfo, MachineInfo } from "../api/client";

const client = vi.hoisted(() => ({
  serverVersion: vi.fn(),
  listMachines: vi.fn(),
  listAgents: vi.fn(),
}));

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  ...client,
}));

const { refreshMachines, resetMachinesCache, useMachines } = await import("./useMachines");

const machine = (id: string, label: string): MachineInfo => ({ id, label, reachability: "online", agents: [] });

beforeEach(() => {
  resetMachinesCache();
  client.serverVersion.mockResolvedValue({ desktop_id: "desktop-hub", desktop_name: "hub" });
  client.listMachines.mockResolvedValue([]);
  client.listAgents.mockResolvedValue([] as AgentInfo[]);
});

afterEach(() => {
  vi.clearAllMocks();
  resetMachinesCache();
});

describe("useMachines", () => {
  it("does not read the machine list until enabled", async () => {
    const { rerender } = renderHook(({ enabled }: { enabled: boolean }) => useMachines({ enabled }), {
      initialProps: { enabled: false },
    });
    expect(client.serverVersion).not.toHaveBeenCalled();
    expect(client.listMachines).not.toHaveBeenCalled();
    expect(client.listAgents).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await waitFor(() => expect(client.listMachines).toHaveBeenCalledTimes(1));
  });

  it("refreshes live machines, falls back to self on error, and carries local agents", async () => {
    client.listMachines.mockResolvedValueOnce([machine("d-2", "laptop")]);
    expect((await refreshMachines()).map((e) => e.id)).toEqual(["desktop-hub", "d-2"]);

    client.listMachines.mockResolvedValueOnce([machine("d-2", "laptop"), machine("d-3", "studio")]);
    expect((await refreshMachines()).map((e) => e.id)).toEqual(["desktop-hub", "d-2", "d-3"]);
    expect(client.listMachines).toHaveBeenCalledTimes(2);

    client.listMachines.mockRejectedValueOnce(new Error("offline"));
    expect((await refreshMachines()).map((e) => e.id)).toEqual(["desktop-hub"]);

    client.listAgents.mockResolvedValueOnce([{ id: "claude-code", name: "Claude Code", installed: true, available: true }] as AgentInfo[]);
    const here = (await refreshMachines()).find((e) => e.isSelf);
    expect(here?.agents.map((a) => a.id)).toEqual(["claude-code"]);
  });
});

// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_ROLES_CHANGED_EVENT } from "../lib/agentRoles";

const client = vi.hoisted(() => ({ getSettings: vi.fn() }));
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  ...client,
}));

const { useAgentRoles } = await import("./useAgentRoles");
const stored = (roles: unknown) => ({ agent_roles: JSON.stringify(roles) });

beforeEach(() => {
  client.getSettings.mockResolvedValue(stored([{ id: "review", name: "Review", prompt: "Be strict." }]));
});
afterEach(() => vi.clearAllMocks());

describe("useAgentRoles", () => {
  it("loads roles on mount, reloads on change event, and stops on unmount", async () => {
    const { result, unmount } = renderHook(() => useAgentRoles());
    await waitFor(() => expect(result.current?.map((r) => r.id)).toEqual(["review"]));
    expect(client.getSettings).toHaveBeenCalledTimes(1);

    client.getSettings.mockResolvedValueOnce(
      stored([{ id: "review", name: "Review", prompt: "Be strict." }, { id: "commit", name: "Commit", prompt: "Imperative." }]),
    );
    act(() => { window.dispatchEvent(new Event(AGENT_ROLES_CHANGED_EVENT)); });
    await waitFor(() => expect(result.current?.map((r) => r.id)).toEqual(["review", "commit"]));

    unmount();
    window.dispatchEvent(new Event(AGENT_ROLES_CHANGED_EVENT));
    expect(client.getSettings).toHaveBeenCalledTimes(2);
  });

  it("stays null while pending or when initial read fails", async () => {
    client.getSettings.mockReturnValueOnce(new Promise(() => {}));
    expect(renderHook(() => useAgentRoles()).result.current).toBeNull();

    client.getSettings.mockRejectedValueOnce(new Error("offline"));
    const { result } = renderHook(() => useAgentRoles());
    await act(async () => { await Promise.resolve(); });
    expect(result.current).toBeNull();
  });

  it("keeps the newest answer on overlap and preserves previous list on reload error", async () => {
    let resolveSlow!: (v: { agent_roles: string }) => void;
    client.getSettings.mockReturnValueOnce(new Promise((r) => { resolveSlow = r; }));
    const { result } = renderHook(() => useAgentRoles());

    client.getSettings.mockResolvedValueOnce(stored([{ id: "fresh", name: "Fresh", prompt: "New." }]));
    act(() => { window.dispatchEvent(new Event(AGENT_ROLES_CHANGED_EVENT)); });
    await waitFor(() => expect(result.current?.map((r) => r.id)).toEqual(["fresh"]));

    await act(async () => {
      resolveSlow(stored([{ id: "stale", name: "Stale", prompt: "Old." }]));
      await Promise.resolve();
    });
    expect(result.current?.map((r) => r.id)).toEqual(["fresh"]);

    client.getSettings.mockRejectedValueOnce(new Error("offline"));
    act(() => { window.dispatchEvent(new Event(AGENT_ROLES_CHANGED_EVENT)); });
    await waitFor(() => expect(client.getSettings).toHaveBeenCalledTimes(3));
    expect(result.current?.map((r) => r.id)).toEqual(["fresh"]);
  });
});

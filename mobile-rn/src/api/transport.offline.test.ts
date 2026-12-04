import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { apiFetch, NETWORK_PROBE_TIMEOUT_MS } from "./transport";

jest.mock("expo-network", () => ({
  getNetworkStateAsync: async () => ({ isConnected: false }),
}));

const ORIGIN = "https://kin.example.com";
const PATH = "/api/tasks";
const failingFetch = () => jest.fn(async () => { throw new TypeError("Network request failed"); }) as unknown as typeof fetch;
const repliedFetch = (status: number) =>
  jest.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => ({}) })) as unknown as typeof fetch;

afterEach(() => { jest.useRealTimers(); });

describe("R-rn-offline-cause transport reasons", () => {
  it.each([
    { label: "injected offline probe -> offline", probe: jest.fn(async () => ({ isConnected: false })), reason: "offline", calls: 1 },
    { label: "injected online probe -> unreachable", probe: jest.fn(async () => ({ isConnected: true })), reason: "unreachable", calls: 1 },
    { label: "default expo-network probe -> offline", probe: undefined, reason: "offline", calls: 0 },
    { label: "throwing probe -> unreachable", probe: jest.fn(async () => { throw new Error("expo-network unavailable"); }), reason: "unreachable", calls: 1 },
  ])("R-rn-offline-cause: $label", async ({ probe, reason, calls }) => {
    const result = await apiFetch(ORIGIN, PATH, { fetchImpl: failingFetch(), ...(probe ? { networkProbe: probe } : {}) });
    expect(result).toEqual({ ok: false, status: null, reason });
    if (probe) expect(probe).toHaveBeenCalledTimes(calls);
  });

  it.each([
    [401, "expired"],
    [503, "unreachable"],
  ] as const)("R-rn-offline-cause: HTTP %i skips network probe and reports %s", async (status, reason) => {
    const probe = jest.fn(async () => ({ isConnected: false }));
    expect(await apiFetch(ORIGIN, PATH, { fetchImpl: repliedFetch(status), networkProbe: probe })).toMatchObject({
      ok: false, status, reason,
    });
    expect(probe).not.toHaveBeenCalled();
  });

  it("R-rn-offline-cause: a probe that never answers cannot hang the caller", async () => {
    jest.useFakeTimers();
    const settled = jest.fn();
    void apiFetch(ORIGIN, PATH, {
      fetchImpl: failingFetch(),
      networkProbe: jest.fn(() => new Promise<never>(() => undefined)),
      networkProbeTimeoutMs: 20,
    }).then(settled);

    expect(settled).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(21);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(NETWORK_PROBE_TIMEOUT_MS).toBeGreaterThan(20);
    jest.clearAllTimers();
  });
});
